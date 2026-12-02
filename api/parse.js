'use strict';
/**
 * POST /api/parse  { input: string }
 * 解析小红书 / 抖音 / 快手笔记 / 哔哩哔哩视频 / 微博帖子：标题、作者、文案、标签、封面、图片（探测高清原图）、
 * 视频（无水印原地址）、Live 视频、音频地址。
 * 注意：小红书 / 抖音 / 快手会对机房 IP 返回 404 / 空壳页 / 反爬页，解析失败时如实返回原因，
 * 不编造内容。B 站见下面“哔哩哔哩”一段：view 接口可能 -412，改读视频页兜底。
 * 微博见下面“微博”一段：先跑访客会话（genvisitor2）再调 m.weibo.cn show，遇 418 退避重试；
 * 视频主路线 ≤720p，高清另跑 weibo.com 访客流程 + ajax playback_list。
 */

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const FETCH_TIMEOUT_MS = 15000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function defaultHeaders(referer) {
  return {
    'User-Agent': MOBILE_UA,
    Accept:
      'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    Referer: referer || 'https://www.xiaohongshu.com/',
    'Cache-Control': 'no-cache',
  };
}

/** 跟随短链跳转（手动读 Location，避免把 token 丢进奇怪的跳转）。 */
async function resolveUrl(url, headers) {
  let current = url;
  for (let i = 0; i < 6; i++) {
    let res;
    try {
      res = await fetchWithTimeout(
        current,
        { method: 'GET', redirect: 'manual', headers: headers || defaultHeaders() },
        10000
      );
    } catch {
      return current;
    }
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      current = new URL(loc, current).toString();
      continue;
    }
    return current;
  }
  return current;
}

function extractUrls(text) {
  const found = text.match(/https?:\/\/[^\s"'<>）】]+/g) || [];
  return found.map((u) => u.replace(/[.,;!?]+$/, ''));
}

/** 在 HTML 里找到 marker 后用大括号配对取出完整 JSON。 */
function extractBalancedJson(html, marker) {
  const start = html.indexOf(marker);
  if (start < 0) return null;
  const brace = html.indexOf('{', start);
  if (brace < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = brace; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(brace, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function decodeEntities(s) {
  if (typeof s !== 'string') return s;
  return s
    .replace(/\\u002F/g, '/')
    .replace(/\\\//g, '/')
    .replace(/\\u([\dA-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/** 深度查找：按谓词返回第一个匹配值。 */
function deepFind(obj, pred, seen = new Set()) {
  if (!obj || typeof obj !== 'object' || seen.has(obj)) return undefined;
  seen.add(obj);
  if (pred(obj)) return obj;
  for (const v of Object.values(obj)) {
    const r = deepFind(v, pred, seen);
    if (r !== undefined) return r;
  }
  return undefined;
}

function collectStrings(obj, out = [], seen = new Set()) {
  if (!obj || typeof obj !== 'object' || seen.has(obj)) return out;
  seen.add(obj);
  for (const v of Object.values(obj)) {
    if (typeof v === 'string') out.push(v);
    else if (typeof v === 'object') collectStrings(v, out, seen);
  }
  return out;
}

// ---------- 图片尺寸解析（只读文件头，不下载整图） ----------

function parseImageSize(buf) {
  if (!buf || buf.length < 24) return null;
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let off = 2;
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xff) break;
      const marker = buf[off + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const h = buf.readUInt16BE(off + 5);
        const w = buf.readUInt16BE(off + 7);
        if (w > 0 && h > 0) return { width: w, height: h, format: 'jpeg' };
        return null;
      }
      const len = buf.readUInt16BE(off + 2);
      if (len < 2) break;
      off += 2 + len;
    }
    return null;
  }
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), format: 'png' };
  }
  // WebP
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && buf.length >= 30) {
      return {
        width: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)),
        height: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)),
        format: 'webp',
      };
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      return {
        width: buf.readUInt16LE(26) & 0x3fff,
        height: buf.readUInt16LE(28) & 0x3fff,
        format: 'webp',
      };
    }
  }
  return null;
}

function isImageBytes(buf, contentType) {
  if (!buf || buf.length < 4) return false;
  const jpeg = buf[0] === 0xff && buf[1] === 0xd8;
  const png = buf[0] === 0x89 && buf[1] === 0x50;
  const webp =
    buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  if (jpeg || png || webp) return true;
  if (contentType && contentType.startsWith('image/')) return true;
  return false;
}

/** 只读前 192KB，足够读到 JPEG SOF。 */
async function readHead(res, maxBytes = 196608) {
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
      if (total >= maxBytes) {
        try {
          await reader.cancel();
        } catch {}
        break;
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

const HD_HOSTS = ['ci.xiaohongshu.com', 'sns-img-bd.xhscdn.com', 'sns-img-al.xhscdn.com'];

function rawKeyFromUrl(url) {
  try {
    const u = new URL(url);
    let last = u.pathname.split('/').filter(Boolean).pop() || '';
    last = last.split('!')[0].split('?')[0];
    return last;
  } catch {
    return '';
  }
}

/** 探测一张图的高清原图：候选地址必须真实存在、是图片、像素与声明尺寸完全一致。 */
async function probeOriginal(previewUrl, declaredW, declaredH) {
  const key = rawKeyFromUrl(previewUrl);
  if (!key) return null;
  const candidates = [];
  for (const host of HD_HOSTS) {
    candidates.push(`https://${host}/${key}`);
    candidates.push(`https://${host}/notes_pre_post/${key}`);
  }
  // 每次最多 3 路并行
  for (let i = 0; i < candidates.length; i += 3) {
    const batch = candidates.slice(i, i + 3);
    const results = await Promise.all(
      batch.map(async (url) => {
        try {
          const res = await fetchWithTimeout(
            url,
            {
              headers: {
                'User-Agent': MOBILE_UA,
                Referer: 'https://www.xiaohongshu.com/',
                Range: 'bytes=0-196607',
              },
            },
            8000
          );
          if (res.status !== 200 && res.status !== 206) return null;
          const ct = (res.headers.get('content-type') || '').split(';')[0].trim();
          if (ct && !ct.startsWith('image/') && ct !== 'application/octet-stream') return null;
          const head = await readHead(res);
          if (!isImageBytes(head, ct)) return null;
          const size = parseImageSize(head);
          if (declaredW && declaredH) {
            if (!size || size.width !== declaredW || size.height !== declaredH) return null;
          } else if (!size) {
            return null;
          }
          return { url, width: size ? size.width : declaredW, height: size ? size.height : declaredH };
        } catch {
          return null;
        }
      })
    );
    const hit = results.find(Boolean);
    if (hit) return hit;
  }
  return null;
}

// ---------- 小红书 ----------

function pickNoteFromState(state, noteId) {
  const map = state && state.note && state.note.noteDetailMap;
  if (!map) return null;
  if (noteId && map[noteId] && map[noteId].note) return map[noteId].note;
  const first = Object.values(map)[0];
  return first && first.note ? first.note : null;
}

function findLiveVideoUrl(item) {
  const strings = collectStrings(item);
  for (const s of strings) {
    const m = s.match(/https?:\/\/[^\s"'\\]+sns-video[^\s"'\\]*\.mp4[^\s"'\\]*/);
    if (m) return decodeEntities(m[0]);
    const m2 = s.match(/https?:\/\/sns-video-v\d+\.xhscdn\.com\/[^\s"'\\]+/);
    if (m2) return decodeEntities(m2[0]);
  }
  return null;
}

function normalizeXhsImage(item, index) {
  const raw =
    item.urlDefault || item.url || item.urlPre || (item.infoList && item.infoList[0] && item.infoList[0].url) || '';
  const url = decodeEntities(raw);
  const width = item.width || (item.infoList && item.infoList[0] && item.infoList[0].width) || null;
  const height = item.height || (item.infoList && item.infoList[0] && item.infoList[0].height) || null;
  return {
    index,
    url,
    width,
    height,
    liveVideoUrl: findLiveVideoUrl(item),
    quality: 'preview',
    originalUrl: null,
  };
}

async function parseXiaohongshu(inputUrl) {
  const resolved = await resolveUrl(inputUrl);
  const u = new URL(resolved);
  const idMatch =
    resolved.match(/\/(?:explore|discovery\/item|notes)\/([0-9a-zA-Z]+)/) ||
    resolved.match(/noteId=([0-9a-zA-Z]+)/);
  const noteId = idMatch ? idMatch[1] : null;
  if (!noteId) {
    return { ok: false, errorCode: 'bad_link', error: '没从链接里找到笔记 ID，请粘贴完整的小红书分享链接。' };
  }
  const token = u.searchParams.get('xsec_token') || '';
  const source = u.searchParams.get('xsec_source') || '';
  const qs = token ? `?xsec_token=${encodeURIComponent(token)}${source ? `&xsec_source=${encodeURIComponent(source)}` : ''}` : '';

  const attempts = [
    `https://www.xiaohongshu.com/explore/${noteId}${qs}`,
    `https://www.xiaohongshu.com/discovery/item/${noteId}${qs}`,
    `https://www.rednote.com/explore/${noteId}${qs}`,
    `https://www.rednote.com/discovery/item/${noteId}${qs}`,
  ];
  let lastStatus = null;
  let lastCode = null;
  for (const url of attempts) {
    let html = '';
    try {
      const res = await fetchWithTimeout(url, { headers: defaultHeaders('https://www.xiaohongshu.com/') });
      lastStatus = res.status;
      if (res.status === 404) {
        const text = await res.text().catch(() => '');
        const m = text.match(/-510001|300031/);
        lastCode = m ? m[0] : '404';
        await sleep(600);
        continue;
      }
      if (!res.ok) {
        await sleep(600);
        continue;
      }
      html = await res.text();
    } catch (e) {
      lastCode = e && e.name === 'AbortError' ? 'timeout' : 'network';
      await sleep(600);
      continue;
    }
    if (!html || html.length < 2000) {
      await sleep(600);
      continue;
    }
    const state =
      extractBalancedJson(html, '__INITIAL_STATE__') ||
      extractBalancedJson(html, '__INITIAL_SSR_STATE__');
    if (!state) {
      await sleep(400);
      continue;
    }
    const note = pickNoteFromState(state, noteId);
    if (!note) {
      return { ok: false, errorCode: 'note_unavailable', error: '页面打开了，但里面没有这篇笔记的数据，可能是笔记已删除、私密或链接已过期。' };
    }

    const user = note.user || {};
    const images = (Array.isArray(note.imageList) ? note.imageList : []).map((it, i) =>
      normalizeXhsImage(it, i)
    );
    // 逐张探测高清原图（3 路并行，分批）
    for (let i = 0; i < images.length; i += 3) {
      const batch = images.slice(i, i + 3);
      const found = await Promise.all(
        batch.map((img) => (img.url ? probeOriginal(img.url, img.width, img.height) : Promise.resolve(null)))
      );
      found.forEach((hit, j) => {
        if (hit) {
          batch[j].originalUrl = hit.url;
          batch[j].quality = 'original';
          batch[j].width = hit.width || batch[j].width;
          batch[j].height = hit.height || batch[j].height;
        }
      });
    }

    let video = null;
    const stream = note.video && note.video.media && note.video.media.stream;
    if (stream) {
      const pick = (arr) => (Array.isArray(arr) && arr.length ? arr[0].masterUrl || arr[0].url : null);
      const vUrl = pick(stream.h264) || pick(stream.h265) || pick(stream.h266) || null;
      if (vUrl) {
        video = { url: decodeEntities(vUrl), coverUrl: images[0] ? images[0].url : null };
      }
    }
    const cover =
      (note.cover && (note.cover.urlDefault || note.cover.url)) ||
      (images[0] ? images[0].originalUrl || images[0].url : null);

    return {
      ok: true,
      platform: 'xiaohongshu',
      noteId,
      sourceUrl: resolved,
      title: note.title || '',
      author: { name: user.nickname || user.nickName || '', avatar: decodeEntities(user.avatar || user.avatarUrl || ''), id: user.userId || user.id || '' },
      body: note.desc || '',
      tags: (Array.isArray(note.tagList) ? note.tagList : []).map((t) => t.name || t.tagName || '').filter(Boolean),
      coverUrl: cover ? decodeEntities(cover) : null,
      images,
      video,
      audioUrl: null,
      audioNote: video ? '视频本身带声音，独立音频需从视频中提取，本工具暂不提供在线提取，请直接下载视频。' : null,
    };
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: `小红书这次没能打开这篇笔记（最后状态：${lastStatus || lastCode || '网络异常'}）。可能原因：笔记已删除 / 私密 / 链接过期，或服务器 IP 被小红书临时拦截。换个网络或过一会儿再试一次。`,
  };
}

// ---------- 抖音 ----------
// ttwid（2026-12-01 沙箱实测）：抖音分享页 SSR 要带 ttwid Cookie 才能拿到数据，
// 否则机房 IP 只返回约 72KB 的 JSVM 反爬壳（无 _ROUTER_DATA / videoInfoRes）。
// 注册：POST https://ttwid.bytedance.com/ttwid/union/register/（见 registerTtwid），
// 成功后 Set-Cookie 里的 ttwid 取出来 URL-decode 再用，格式 1|<30位随机>|<unix时间戳>|<sha256>，
// Max-Age 约 1 年。只放内存缓存，不写文件、不持久化、不需要 key。
// 流程：短链跳转拿 aweme_id 和类型（note/video）→ 抓干净地址
// https://www.iesdouyin.com/share/note/<id>/ 或 /share/video/<id>/（移动 UA + Cookie:
// ttwid=<值>）→ 读 _ROUTER_DATA 里 videoInfoRes.item_list。短链跳转落地的带跟踪参数
// 地址即使带 Cookie 也拿不到数据，不要直接抓它。详情接口（aweme/v1/web/aweme/detail）
// 要 a_bogus 签名，不实现，只保留作最后兜底。

const TTWID_REGISTER_URL = 'https://ttwid.bytedance.com/ttwid/union/register/';
const TTWID_REGISTER_BODY = {
  region: 'cn',
  aid: 1768,
  needFid: false,
  service: 'www.douyin.com',
  migrate_info: { ticket: '', source: 'node' },
  cbUrlProtocol: 'https',
  union: true,
};
/** ttwid 只放内存，不写文件、不持久化。 */
let cachedTtwid = null;

/** 注册一个 ttwid：成功返回解码后的 token，失败返回 null（调用方按老流程走）。 */
async function registerTtwid() {
  try {
    const res = await fetchWithTimeout(
      TTWID_REGISTER_URL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(TTWID_REGISTER_BODY),
      },
      10000
    );
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    if (!json || json.status_code !== 0) return null;
    const setCookie =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : [res.headers.get('set-cookie') || ''];
    for (const c of setCookie) {
      const m = String(c || '').match(/(?:^|;\s*)ttwid=([^;]+)/);
      if (m && m[1]) return decodeURIComponent(m[1]);
    }
    return null;
  } catch {
    return null;
  }
}

/** 取 ttwid：有内存缓存直接用；forceRefresh=true 时重新注册一次（分享页没取到数据时用）。 */
async function getTtwid(forceRefresh = false) {
  if (!forceRefresh && cachedTtwid) return cachedTtwid;
  const t = await registerTtwid();
  if (t) cachedTtwid = t;
  return t;
}

function normalizeDouyinUrl(u) {
  return u.replace('/playwm/', '/play/');
}

/**
 * 抖音动图：图文里每张图自带的动态部分（images[i].video.play_addr），
 * 按帖子级视频同样的无水印规则提取，得到一段无水印短 mp4 地址。
 * - url_list 有地址：直接用，把 playwm 换成 play；
 * - uri 是不透明 vid：拼成规范的无水印播放地址。
 */
function douyinMotionUrl(video) {
  if (!video || typeof video !== 'object') return null;
  const playAddr = video.play_addr || {};
  const list = Array.isArray(playAddr.url_list) ? playAddr.url_list : [];
  if (list.length) return normalizeDouyinUrl(decodeEntities(list[0]));
  const uri = playAddr.uri || video.uri || '';
  if (!uri) return null;
  if (/^https?:\/\//.test(uri)) return normalizeDouyinUrl(decodeEntities(uri));
  return `https://aweme.snssdk.com/aweme/v1/play/?video_id=${encodeURIComponent(uri)}`;
}

/** 抖音图文里的一张图：静态原地址 + 可选的动图视频地址（liveVideoUrl）。 */
function douyinImageEntry(img, index) {
  if (!img || typeof img !== 'object') return null;
  const urlList =
    (Array.isArray(img.url_list) && img.url_list) ||
    (Array.isArray(img.download_url_list) && img.download_url_list) ||
    [];
  const url = urlList[0] ? decodeEntities(urlList[0]) : '';
  if (!url) return null;
  return {
    index,
    url,
    width: img.width || null,
    height: img.height || null,
    liveVideoUrl: douyinMotionUrl(img.video),
    quality: 'preview',
    originalUrl: null,
  };
}

function awemeFromDetail(detail) {
  if (!detail) return null;
  const video = detail.video || {};
  const playAddr = video.play_addr || {};
  const list = Array.isArray(playAddr.url_list) ? playAddr.url_list : [];
  const urlList = list.map((x) => normalizeDouyinUrl(decodeEntities(x))).filter(Boolean);
  const coverList = (video.cover && video.cover.url_list) || (video.dynamic_cover && video.dynamic_cover.url_list) || [];
  const music = detail.music || {};
  const musicList = (music.play_url && music.play_url.url_list) || [];
  const author = detail.author || {};
  // 图文帖：detail.images 是图片列表，每张图可能自带动图（video.play_addr）。
  const images = (Array.isArray(detail.images) ? detail.images : [])
    .map((im, i) => douyinImageEntry(im, i))
    .filter(Boolean);
  return {
    videoUrl: urlList[0] || null,
    videoUrls: urlList,
    images,
    coverUrl: coverList[0] ? decodeEntities(coverList[0]) : null,
    audioUrl: musicList[0] ? decodeEntities(musicList[0]) : null,
    authorName: author.nickname || '',
    authorAvatar: author.avatar_thumb && author.avatar_thumb.url_list ? decodeEntities(author.avatar_thumb.url_list[0] || '') : '',
    authorId: author.uid || author.short_id || '',
    desc: detail.desc || '',
    createTime: detail.create_time || null,
  };
}

/** 在 _ROUTER_DATA 里找目标作品：优先 aweme_id 完全一致的条目，否则取第一个带图/文案的条目。 */
function findNoteItem(data, awemeId) {
  let fallback = null;
  const seen = new Set();
  const walk = (o) => {
    if (!o || typeof o !== 'object' || seen.has(o)) return null;
    seen.add(o);
    if (Array.isArray(o)) {
      for (const v of o) {
        const r = walk(v);
        if (r) return r;
      }
      return null;
    }
    const list = o.item_list;
    if (Array.isArray(list) && list.length) {
      for (const it of list) {
        if (!it || typeof it !== 'object') continue;
        if (String(it.aweme_id || it.id || '') === String(awemeId)) return it;
        if (!fallback && (Array.isArray(it.images) || typeof it.desc === 'string')) fallback = it;
      }
    }
    for (const v of Object.values(o)) {
      const r = walk(v);
      if (r) return r;
    }
    return null;
  };
  return walk(data) || fallback;
}

/**
 * 抖音分享页通道：干净地址 https://www.iesdouyin.com/share/<note|video>/<id>/，
 * 必须带 ttwid Cookie + 移动 UA（桌面 UA 只返回 JSVM 反爬壳），读 _ROUTER_DATA 里
 * videoInfoRes.item_list，解析作者、文案、标签和图片/视频列表。取不到数据返回 null，
 * 调用方决定是否重注册再试。forceRefresh=true 时先重新注册一个 ttwid 再抓。
 */
async function parseDouyinSharePage(awemeId, kind, resolved, forceRefresh = false) {
  const ttwid = await getTtwid(forceRefresh);
  if (!ttwid) return null;
  let html = '';
  try {
    const res = await fetchWithTimeout(`https://www.iesdouyin.com/share/${kind}/${awemeId}/`, {
      headers: { ...defaultHeaders('https://www.douyin.com/'), Cookie: `ttwid=${ttwid}` },
    });
    if (!res.ok) return null;
    html = await res.text();
  } catch {
    return null;
  }
  if (!html || html.length < 2000) return null;
  const data = extractBalancedJson(html, '_ROUTER_DATA');
  if (!data) return null;
  const first = findNoteItem(data, awemeId);
  if (!first) return null;
  const n = awemeFromDetail(first);
  if (!n.videoUrl && !(n.images && n.images.length) && !n.desc) return null;
  return finishDouyin(n, awemeId, resolved);
}

async function parseDouyin(inputUrl) {
  const resolved = await resolveUrl(inputUrl);
  const idMatch = resolved.match(/\/(?:video|note)\/(\d+)/);
  const awemeId = idMatch ? idMatch[1] : null;
  if (!awemeId) {
    return { ok: false, errorCode: 'bad_link', error: '没从链接里找到作品 ID，请粘贴完整的抖音分享链接。' };
  }

  const kind = /\/note\//.test(resolved) ? 'note' : 'video';

  // 0) 干净分享页 + ttwid（移动 UA + Cookie: ttwid=<值>）：取不到数据时重注册一次再试。
  //    注册本身失败（getTtwid 返回 null）时直接落到下面老兜底，不编内容。
  for (let attempt = 0; attempt < 2; attempt++) {
    const share = await parseDouyinSharePage(awemeId, kind, resolved, attempt === 1);
    if (share) return share;
    await sleep(600);
  }

  // 1) 先试视频页内嵌数据
  try {
    const res = await fetchWithTimeout(`https://www.douyin.com/video/${awemeId}`, {
      headers: { ...defaultHeaders('https://www.douyin.com/'), 'User-Agent': DESKTOP_UA },
    });
    if (res.ok) {
      const html = await res.text();
      if (html && html.length > 2000) {
        const data =
          extractBalancedJson(html, 'RENDER_DATA') ||
          extractBalancedJson(html, '__INIT_PROPS__');
        const detail = deepFind(
          data,
          (o) => o && o.aweme_detail && typeof o.aweme_detail === 'object'
        );
        const found = detail ? detail.aweme_detail : deepFind(data, (o) => o && o.play_addr && o.author);
        if (found) {
          const n = awemeFromDetail(found);
          if (n.videoUrl || (n.images && n.images.length)) return finishDouyin(n, awemeId, resolved);
        }
      }
    }
  } catch {}

  // 2) 再试官方详情接口
  try {
    const msToken = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    const res = await fetchWithTimeout(
      `https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=${awemeId}&msToken=${msToken}`,
      {
        headers: {
          'User-Agent': DESKTOP_UA,
          Referer: `https://www.douyin.com/video/${awemeId}`,
          'Accept-Language': 'zh-CN,zh;q=0.9',
          Accept: 'application/json, text/plain, */*',
        },
      }
    );
    if (res.ok) {
      const json = await res.json().catch(() => null);
      const detail = json && json.aweme_detail;
      if (detail) {
        const n = awemeFromDetail(detail);
        if (n.videoUrl || (n.images && n.images.length)) return finishDouyin(n, awemeId, resolved);
      }
    }
  } catch {}

  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: '抖音这次没能读到这条作品的数据，可能是链接已失效，或抖音拦截了服务器访问。换个网络或过一会儿再试一次。',
  };
}

function finishDouyin(n, awemeId, resolved) {
  // 图文帖：有图片列表就是图文，帖子自带的幻灯片视频地址不用，避免误标成视频。
  const isImage = Array.isArray(n.images) && n.images.length > 0;
  return {
    ok: true,
    platform: 'douyin',
    noteType: isImage ? 'image' : 'video',
    noteId: awemeId,
    sourceUrl: resolved,
    title: (n.desc || '').slice(0, 60),
    author: { name: n.authorName, avatar: n.authorAvatar, id: n.authorId },
    body: n.desc,
    tags: (n.desc.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: n.coverUrl || (isImage ? n.images[0].url : null),
    images: isImage ? n.images : [],
    video: !isImage && n.videoUrl ? { url: n.videoUrl, coverUrl: n.coverUrl } : null,
    audioUrl: n.audioUrl,
    audioNote: n.audioUrl ? null : '这条作品没有提供独立的背景音乐地址，音乐在视频文件里。',
  };
}

// ---------- 快手 ----------

/**
 * 快手接法（2026-12-01 沙箱实测，公开作品）：
 * - 分享短链 https://v.kuaishou.com/xxxxx 302 跳转到移动分享页
 *   https://<子域>.m.chenzhongtech.com/fw/photo/<id>（长视频是 /fw/long-video/<id>）；
 *   /f/ 长链跳转到 www.kuaishou.com/short-video/<id>；快手极速版链接最终也指向同一作品页。
 * - 作品数据在移动分享页 m.gifshow.com/fw/photo/<id> 的内嵌 JSON 里（实测约 166KB）：
 *   mainMvUrls[0].url 是无水印 mp4 直链（HEAD 200 video/mp4），caption 是文案，
 *   userName 是作者，coverUrls[0].url 是封面（HEAD 200 image/jpeg），
 *   audioUrls[0].url 是背景音乐 m4a（HEAD 200 audio/mp4），photoType 区分视频/图集。
 * - 关键坑：移动 UA 访问 PC 页会直接返回反爬 JSON（2026-09-23 实测约 63 字节，无媒体数据），
 *   必须请求移动分享页，绝不要把 /fw/photo/<id> 重写成 /short-video/<id>；
 *   部分页面的内嵌 JSON 是转义过的字符串，要先解除转义再匹配。
 * - 图集：公开资料只证实可整组保存原图，没查到图集图片在页面里的字段名；
 *   先做通用图片抓取，抓不到就明确报“该作品图片暂不支持”，不编字段名。
 * - 清晰度：拿到的是平台下发给移动端的版本，不做转码。
 */

const KUAISHOU_ID_RE = /(?:short-video|fw\/photo|fw\/long-video|long-video|photo)\/([^?/#&]+)/;

function isKuaishouUrl(url) {
  const u = String(url || '');
  return /kuaishou\.com|chenzhongtech\.com|gifshow\.com/.test(u) || /\/fw\/(photo|long-video)\//.test(u);
}

function extractKuaishouIdFromUrl(url) {
  const m = String(url || '').match(KUAISHOU_ID_RE);
  return m ? m[1] : null;
}

/** 解除内嵌 JSON 字符串的转义：\" \\/ \uXXXX \\n 等。先处理 \\ 再处理 \"，避免把 \\" 误拆。 */
function unescapeEmbeddedText(s) {
  if (typeof s !== 'string') return s;
  return s
    .replace(/\\u([\dA-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\\\/g, '\\')
    .replace(/\\"/g, '"')
    .replace(/\\\//g, '/')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\r/g, '\r');
}

/** 短 JSON 且无媒体字段 = 反爬/验证页（2026-09-23 实测约 63 字节），不是作品页。 */
function isKuaishouBlockedPage(text) {
  if (!text) return false;
  const t = String(text).trim();
  if (t.length >= 1000) return false;
  if (t.charAt(0) !== '{') return false;
  return t.indexOf('mainMvUrls') === -1 && t.indexOf('photoId') === -1 && t.indexOf('caption') === -1;
}

/** "key":[{"cdn":"...","url":"https://..."}] 取第一条 url；退化成 "key":"https://..." 也取。 */
function kuaishouFirstUrl(text, key) {
  const arr = text.match(new RegExp('"' + key + '"\\s*:\\s*\\[\\s*\\{[^}]*?"url"\\s*:\\s*"([^"]+)"'));
  if (arr) return decodeEntities(arr[1]);
  const str = text.match(new RegExp('"' + key + '"\\s*:\\s*"([^"]+)"'));
  if (str) return decodeEntities(str[1]);
  return null;
}

function kuaishouFirstString(text, key) {
  const m = text.match(new RegExp('"' + key + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"'));
  if (!m) return null;
  try {
    return JSON.parse('"' + m[1] + '"');
  } catch {
    return decodeEntities(m[1]);
  }
}

/** 通用图片抓取（仅无视频时用）：页面里去重的图片地址，排除头像/logo/图标类。 */
function kuaishouGenericImages(text) {
  const seen = new Set();
  const out = [];
  const re = /https?:\/\/[^\s"'\\]+\.(?:jpg|jpeg|png|webp)(?:\?[^\s"'\\]*)?/g;
  let m;
  while ((m = re.exec(text))) {
    const u = decodeEntities(m[0]);
    if (seen.has(u)) continue;
    seen.add(u);
    if (/avatar|logo|icon|watermark/i.test(u)) continue;
    out.push(u);
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * 纯函数：从移动分享页 HTML 里提取快手作品数据。
 * 返回 { blocked, found, videoUrl, caption, authorName, authorAvatar, authorId,
 *   coverUrl, audioUrl, photoType, images, imageNote, noMediaReason }。
 * found 为 false 时看 blocked（反爬页）与 noMediaReason（'images_unsupported' =
 * 有文案但无视频无图片，大概率是图集）。
 */
function extractKuaishouData(html) {
  const empty = {
    blocked: false, found: false, videoUrl: null, caption: '', authorName: '',
    authorAvatar: '', authorId: '', coverUrl: null, audioUrl: null, photoType: '',
    images: [], imageNote: null, noMediaReason: null,
  };
  if (!html) return empty;
  if (isKuaishouBlockedPage(html)) return { ...empty, blocked: true };
  const candidates = [html, unescapeEmbeddedText(html)];
  let albumCandidate = null;
  for (const text of candidates) {
    const videoUrl = kuaishouFirstUrl(text, 'mainMvUrls');
    const caption = kuaishouFirstString(text, 'caption') || '';
    const authorName = kuaishouFirstString(text, 'userName') || kuaishouFirstString(text, 'artist') || '';
    const authorAvatar = kuaishouFirstUrl(text, 'avatarUrls') || '';
    const idMatch = text.match(/"userId"\s*:\s*(\d+)/);
    const authorId = idMatch ? idMatch[1] : '';
    const coverUrl = kuaishouFirstUrl(text, 'coverUrls');
    const audioUrl = kuaishouFirstUrl(text, 'audioUrls');
    const typeMatch = text.match(/"photoType"\s*:\s*"([^"]+)"/);
    const photoType = typeMatch ? typeMatch[1] : '';
    if (!videoUrl && !caption && !authorName) continue;
    // 有视频：图片不从页面通用抓取（那里面混着封面/头像/推荐图），只返回视频。
    if (videoUrl) {
      return {
        ...empty, found: true, videoUrl, caption, authorName, authorAvatar,
        authorId, coverUrl, audioUrl, photoType, images: [],
      };
    }
    // 无视频：photoType 明确是 VIDEO 却无视频地址时不硬当成图集，留给下一候选/下一地址再试。
    if (/VIDEO/i.test(photoType)) continue;
    // 可能是图集，通用抓取图片。
    const generic = kuaishouGenericImages(text);
    if (generic.length) {
      return {
        ...empty, found: true, caption, authorName, authorAvatar, authorId,
        coverUrl: coverUrl || generic[0], audioUrl, photoType,
        images: generic.map((url, i) => ({
          index: i, url, width: null, height: null,
          liveVideoUrl: null, quality: 'preview', originalUrl: null,
        })),
        imageNote: '图集图片为通用抓取，未确认到官方图集字段，可能不全；如缺图请在快手 App 内查看原作品。',
      };
    }
    if (caption || authorName) {
      albumCandidate = {
        ...empty, caption, authorName, authorAvatar, authorId,
        coverUrl, audioUrl, photoType, noMediaReason: 'images_unsupported',
      };
    }
  }
  return albumCandidate || empty;
}

function finishKuaishou(n, noteId, resolved) {
  const isImage = Array.isArray(n.images) && n.images.length > 0;
  return {
    ok: true,
    platform: 'kuaishou',
    noteType: isImage ? 'image' : 'video',
    noteId: noteId || '',
    sourceUrl: resolved || '',
    title: (n.caption || '').slice(0, 60),
    author: { name: n.authorName, avatar: n.authorAvatar, id: n.authorId },
    body: n.caption,
    tags: (n.caption.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: n.coverUrl || (isImage ? n.images[0].url : null),
    images: isImage ? n.images : [],
    video: !isImage && n.videoUrl ? { url: n.videoUrl, coverUrl: n.coverUrl } : null,
    audioUrl: n.audioUrl,
    audioNote: n.audioUrl ? null : '这条作品没有提供独立的背景音乐地址，音乐在视频文件里。',
    imageNote: n.imageNote || null,
  };
}

async function parseKuaishou(inputUrl) {
  const resolved = await resolveUrl(inputUrl);
  const id = extractKuaishouIdFromUrl(resolved) || extractKuaishouIdFromUrl(inputUrl);
  if (!id) {
    return { ok: false, errorCode: 'bad_link', error: '没从链接里找到快手作品 ID，请粘贴 App 里复制的完整快手分享链接（短链或作品页地址）。' };
  }
  // 先请求移动分享页 m.gifshow.com/fw/photo/<id>；失败再试跳转后的原始分享页。
  const attempts = ['https://m.gifshow.com/fw/photo/' + id];
  if (resolved !== attempts[0]) attempts.push(resolved);
  let sawAlbum = false;
  for (const url of attempts) {
    let html = '';
    try {
      const res = await fetchWithTimeout(url, { headers: defaultHeaders('https://www.kuaishou.com/') });
      if (!res.ok) continue;
      html = await res.text();
    } catch {
      continue;
    }
    if (!html) continue;
    const data = extractKuaishouData(html);
    if (data.blocked) {
      return { ok: false, errorCode: 'blocked', error: '快手这次只返回了反爬验证页，页面里没有作品数据。可能原因：作品仅登录可见 / 触发验证码 / 地区限制，或服务器 IP 被快手临时拦截。换个网络或过一会儿再试一次。' };
    }
    if (data.found) return finishKuaishou(data, id, resolved);
    if (data.noMediaReason === 'images_unsupported') sawAlbum = true;
  }
  if (sawAlbum) {
    return { ok: false, errorCode: 'images_unsupported', error: '该作品图片暂不支持：页面里没有找到这条图集作品的图片地址，视频作品请确认链接无误后重试。' };
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: '快手这次没能读到这条作品的数据，可能是链接已失效，或快手拦截了服务器访问。换个网络或过一会儿再试一次。如果这是一条图集作品，该作品图片暂不支持。',
  };
}

// ---------- 哔哩哔哩 ----------
// 接法（2026-12-01 沙箱实测）：
// - 分享短链 https://b23.tv/xxxxx 跟随跳转得 BV 号页面；长链
//   https://www.bilibili.com/video/BVxxxxxxxx，分 P 带 ?p=2。BV 号就是作品 id。
// - 元信息优先调 view 接口：GET https://api.bilibili.com/x/web-interface/view?bvid=<BV>，
//   必须带 buvid3 游客凭证 Cookie（见 registerBuvid3）：无 Cookie 时机房 IP 3/3 返回
//   HTTP 412（HTML 报错页），带 buvid3 后返回 HTTP 200、{"code":0} 含完整元数据。
//   buvid3 获取（无需登录、无需签名）：GET https://api.bilibili.com/x/frontend/finger/spi，
//   取 data.b_3 的值。只放内存缓存，不写文件、不持久化。
//   空数据 / -412 时重注册一次再试；网络失败重试一次；仍失败走页面兜底，
//   兜底也失败才报 bili_blocked，不编内容。
// - 页面兜底：GET https://www.bilibili.com/video/<BV>，读
//   __INITIAL_STATE__.videoData（标题、简介、UP 主、封面、分 P cid）。
// - 取流：GET https://api.bilibili.com/x/player/playurl?bvid=<BV>&cid=<CID>
//   &qn=80&platform=html5&high_quality=1（不带 fnval=16），返回单文件
//   progressive MP4（data.durl，音画已合一），无需 ffmpeg 合并。
//   匿名清晰度按视频而定，不写死上限：实测 qn=80 请求下，两条返回 720P（qn=64）、
//   一条返回 1080P（qn=80），结果里如实写实际返回的清晰度。
// - 1080P+ / 大会员内容匿名拿不到：取流失败时明确报错，不编造。
// - 直链带签名、有效期短（约 25 分钟后可能失效），结果里写明“现解析现下载，不要久存”；
//   历史记录打开 B 站结果时重新解析，不直接用缓存的直链。
// - DASH 分轨（data.dash）不合并：Vercel 运行时没有 ffmpeg；只在取流返回
//   dash 时如实标记 dashAvailable，并把其中带宽最大的音频轨当作 audioUrl（有就给，没有不强求）。
// - B 站图文 / 专栏不在视频解析路径内，这次不做。

const BILIBILI_UA = DESKTOP_UA;

const BILI_QUALITY_LABELS = {
  16: '360P 流畅',
  32: '480P 标清',
  64: '720P 高清',
  80: '1080P 全高清',
  112: '1080P+ 高码率',
  116: '1080P60 高帧率',
  120: '4K 超清',
  126: '杜比视界',
  127: '8K 超高清',
};

function bilibiliQualityLabel(qn) {
  return BILI_QUALITY_LABELS[qn] || (qn ? `${qn}P` : '未知清晰度');
}

function extractBvidFromUrl(url) {
  const m = String(url || '').match(/BV[0-9A-Za-z]{10}/);
  return m ? m[0] : null;
}

function extractBvidFromHtml(html) {
  if (!html) return null;
  const m =
    html.match(/\/video\/(BV[0-9A-Za-z]{10})/) ||
    html.match(/"bvid"\s*:\s*"(BV[0-9A-Za-z]{10})"/);
  return m ? m[1] : null;
}

/** B 站封面 / 头像常是 http:// 开头，统一升级成 https（/api/file 只接受 https）。 */
function normalizeBiliUrl(u) {
  if (typeof u !== 'string') return '';
  return u.replace(/^http:\/\//, 'https://');
}

function pickBilibiliPart(pages, pageNo) {
  const list = Array.isArray(pages) ? pages : [];
  if (!list.length) return null;
  const n = Number(pageNo) || 1;
  return list[Math.min(Math.max(n, 1), list.length) - 1] || list[0];
}

/** 纯函数：view 接口 / 视频页 videoData 的公共字段拼成基础结果（不含视频直链）。 */
function buildBilibiliBase(v, sourceUrl, pageNo) {
  const pages = (Array.isArray(v.pages) ? v.pages : []).map((p) => ({
    page: p.page || 0,
    cid: p.cid || 0,
    part: p.part || '',
    duration: p.duration || 0,
  }));
  const part = pickBilibiliPart(pages, pageNo);
  const owner = v.owner || {};
  return {
    ok: true,
    platform: 'bilibili',
    noteType: 'video',
    noteId: v.bvid || '',
    sourceUrl: sourceUrl || '',
    title: v.title || '',
    author: {
      name: owner.name || '',
      avatar: normalizeBiliUrl(owner.face || ''),
      id: owner.mid ? String(owner.mid) : '',
    },
    body: v.desc || '',
    tags: [],
    coverUrl: normalizeBiliUrl(v.pic || '') || null,
    images: [],
    video: null,
    audioUrl: null,
    audioNote: null,
    videoNote: '视频直链带签名、有效期较短（约 25 分钟后可能失效），请解析后尽快下载，不要久存。',
    qualityNote: null,
    duration: v.duration || 0,
    parts: pages,
    part: part || null,
    dashAvailable: false,
  };
}

/** 纯函数：解析 view 接口返回（code 0 才成；-400 标可重试，-412 标被拦）。 */
function parseBilibiliViewData(viewJson, bvid, sourceUrl, pageNo) {
  if (!viewJson || typeof viewJson !== 'object') {
    return {
      ok: false,
      errorCode: 'bili_blocked',
      error: 'B 站这次没有返回有效的视频信息（可能是请求被拦截），请换个网络或过一会儿再试。',
    };
  }
  if (viewJson.code !== 0 || !viewJson.data) {
    const code = viewJson.code;
    if (code === -400) {
      return { ok: false, errorCode: 'bili_retryable', error: 'B 站返回 -400（请求错误），可重试。' };
    }
    if (code === -404) {
      return {
        ok: false,
        errorCode: 'note_unavailable',
        error: '这个 BV 号在 B 站找不到对应的视频，可能是视频已删除或链接有误。',
      };
    }
    if (code === 62002) {
      return {
        ok: false,
        errorCode: 'note_unavailable',
        error: '这个视频在 B 站不可见（可能已下架或仅自己可见）。',
      };
    }
    if (code === -412) {
      return {
        ok: false,
        errorCode: 'bili_blocked',
        error: 'B 站拦截了这次请求（-412），请换个网络或过一会儿再试。',
      };
    }
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: `B 站返回错误 ${code}：${viewJson.message || '未知错误'}。`,
    };
  }
  return buildBilibiliBase(viewJson.data, sourceUrl, pageNo);
}

/** 纯函数：解析视频页 __INITIAL_STATE__ 里的 videoData。 */
function parseBilibiliPageData(state, bvid, sourceUrl, pageNo) {
  const vd = state && state.videoData;
  if (!vd || !vd.bvid) {
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: 'B 站页面打开了，但里面没有这条视频的数据，可能是视频已删除或链接已过期。',
    };
  }
  return buildBilibiliBase(vd, sourceUrl, pageNo);
}

/**
 * 纯函数：解析 playurl 返回。
 * - durl 有地址：取 size 最大的那条单文件 MP4；
 * - 只有 dash：videoUrl 为 null，dashAvailable 为 true，音频轨按 bandwidth 最大挑；
 * - 两者都没有：明确失败（多半是 1080P+ / 大会员内容，匿名拿不到）。
 */
function parseBilibiliPlayurlData(playJson) {
  if (!playJson || typeof playJson !== 'object') {
    return { ok: false, errorCode: 'bili_blocked', error: 'B 站没有返回有效的播放地址。' };
  }
  if (playJson.code !== 0 || !playJson.data) {
    const code = playJson.code;
    if (code === -400) {
      return { ok: false, errorCode: 'bili_retryable', error: 'B 站返回 -400（请求错误），可重试。' };
    }
    if (code === -404) {
      return {
        ok: false,
        errorCode: 'note_unavailable',
        error: 'B 站找不到这条视频的播放地址，可能是视频已删除。',
      };
    }
    if (code === -412) {
      return { ok: false, errorCode: 'bili_blocked', error: 'B 站拦截了这次请求（-412）。' };
    }
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: `B 站取流返回错误 ${code}：${playJson.message || '未知错误'}。`,
    };
  }
  const data = playJson.data;
  const durl = Array.isArray(data.durl) ? data.durl : [];
  if (durl.length) {
    const best = durl.slice().sort((a, b) => (b.size || 0) - (a.size || 0))[0];
    return {
      ok: true,
      videoUrl: best.url,
      quality: data.quality || 0,
      qualityLabel: bilibiliQualityLabel(data.quality),
      format: data.format || '',
      size: best.size || 0,
      dashAvailable: false,
      dashAudioUrl: null,
    };
  }
  const dash = data.dash || null;
  let dashAudioUrl = null;
  if (dash && Array.isArray(dash.audio) && dash.audio.length) {
    const bestAudio = dash.audio.slice().sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0];
    dashAudioUrl = bestAudio.baseUrl || bestAudio.base_url || null;
  }
  if (dash && Array.isArray(dash.video) && dash.video.length) {
    return {
      ok: true,
      videoUrl: null,
      quality: data.quality || 0,
      qualityLabel: bilibiliQualityLabel(data.quality),
      format: 'dash',
      size: 0,
      dashAvailable: true,
      dashAudioUrl,
    };
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: 'B 站没有给出这条视频可直接下载的地址（可能是 1080P+ / 大会员内容，需要登录后才能拿到）。',
  };
}

function finishBilibili(base, stream) {
  const qualityNote =
    stream.quality && stream.quality < 80
      ? `该视频匿名访问最高 ${stream.qualityLabel}（已按 1080P 请求，实际返回 ${stream.qualityLabel}）；1080P+ / 大会员内容需要登录 Cookie，匿名拿不到。`
      : null;
  return Object.assign({}, base, {
    video: stream.videoUrl
      ? { url: stream.videoUrl, coverUrl: base.coverUrl, quality: stream.quality, qualityLabel: stream.qualityLabel }
      : null,
    audioUrl: stream.dashAudioUrl || null,
    audioNote: stream.dashAudioUrl
      ? null
      : '音频已包含在视频文件里（单文件 MP4 音画已合一），无需单独下载。',
    qualityNote,
    dashAvailable: !!stream.dashAvailable,
    videoNote:
      stream.dashAvailable && !stream.videoUrl
        ? '这条视频只给了 DASH 分轨地址（音画分离），需要 ffmpeg 合并后才能播放，本工具暂不支持合并，请在 B 站 App 内观看。'
        : base.videoNote,
  });
}

const BILI_SPI_URL = 'https://api.bilibili.com/x/frontend/finger/spi';
/** buvid3 只放内存，不写文件、不持久化。 */
let cachedBuvid3 = null;

/** 注册一个 buvid3：GET finger/spi，取 data.b_3；失败返回 null（调用方按无 Cookie 走）。 */
async function registerBuvid3() {
  try {
    const res = await fetchWithTimeout(
      BILI_SPI_URL,
      { headers: { 'User-Agent': BILIBILI_UA } },
      10000
    );
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    const b3 = json && json.code === 0 && json.data && json.data.b_3;
    return typeof b3 === 'string' && b3 ? b3 : null;
  } catch {
    return null;
  }
}

/** 取 buvid3：有内存缓存直接用；forceRefresh=true 时重新注册一次（view 被拦 / 空数据时用）。 */
async function getBuvid3(forceRefresh = false) {
  if (!forceRefresh && cachedBuvid3) return cachedBuvid3;
  const b = await registerBuvid3();
  if (b) cachedBuvid3 = b;
  return b;
}

/** 调 B 站 JSON 接口：只发 User-Agent（不加 Referer）；extraHeaders 用于 view 的 buvid3 Cookie。非 JSON（如 412 错误页）返回 json: null。 */
async function fetchBilibiliJson(url, timeoutMs, extraHeaders) {
  try {
    const res = await fetchWithTimeout(
      url,
      { headers: Object.assign({ 'User-Agent': BILIBILI_UA }, extraHeaders || {}) },
      timeoutMs || FETCH_TIMEOUT_MS
    );
    const text = await res.text();
    try {
      return { status: res.status, json: JSON.parse(text) };
    } catch {
      return { status: res.status, json: null, text };
    }
  } catch (e) {
    return { status: 0, json: null, error: (e && e.message) || 'network' };
  }
}

/** view 接口调用：带 Cookie: buvid3=<值>；forceRefresh=true 时先重注册一次。 */
async function fetchBilibiliView(bvid, forceRefresh = false) {
  const buvid3 = await getBuvid3(forceRefresh);
  const headers = buvid3 ? { Cookie: `buvid3=${buvid3}` } : {};
  return fetchBilibiliJson(
    `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`,
    FETCH_TIMEOUT_MS,
    headers
  );
}

async function parseBilibili(inputUrl) {
  let bvid = extractBvidFromUrl(inputUrl);
  let resolved = inputUrl;
  if (!bvid) {
    // 短链（b23.tv）里没有 BV 号：跟随跳转再找（只发 User-Agent，不带小红书 Referer）。
    resolved = await resolveUrl(inputUrl, { 'User-Agent': BILIBILI_UA });
    bvid = extractBvidFromUrl(resolved);
    if (!bvid) {
      if (/\/video\/av\d+/i.test(inputUrl)) {
        return {
          ok: false,
          errorCode: 'bad_link',
          error: '暂只支持 BV 号链接，av 号请在 B 站 App 里复制 BV 链接再粘贴。',
        };
      }
      return {
        ok: false,
        errorCode: 'bad_link',
        error: '没从链接里找到 BV 号，请粘贴完整的 B 站视频分享链接（bilibili.com/video/BV… 或 b23.tv 短链）。',
      };
    }
  }
  const pMatch =
    String(inputUrl).match(/[?&]p=(\d+)/) || String(resolved).match(/[?&]p=(\d+)/);
  const pageNo = pMatch ? parseInt(pMatch[1], 10) : 1;

  // 1) 元信息：先调 view 接口（带 buvid3 Cookie）。
  //    空数据 / -412（HTTP 412 或 code -412）：重注册一次再试，仍失败走页面兜底；
  //    -400：短暂等待后重试；网络失败（status 0 / 无 JSON）：重试一次。
  let base = null;
  let refreshed = false; // buvid3 已重注册过一次
  let netRetried = false; // 网络失败已重试过一次
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetchBilibiliView(bvid, refreshed);
    if (r.json && r.json.code === 0) {
      base = parseBilibiliViewData(r.json, bvid, resolved, pageNo);
      break;
    }
    if (r.status === 412 || (r.json && r.json.code === -412)) {
      if (!refreshed) {
        refreshed = true;
        await sleep(600);
        continue;
      }
      break;
    }
    if (r.json && r.json.code === -400) {
      await sleep(600);
      continue;
    }
    if (r.json) {
      base = parseBilibiliViewData(r.json, bvid, resolved, pageNo);
      break;
    }
    if (!netRetried) {
      netRetried = true;
      await sleep(600);
      continue;
    }
    break;
  }

  // 2) view 接口被拦 / 失败：读视频页 __INITIAL_STATE__.videoData 兜底。
  if (!base) {
    try {
      const res = await fetchWithTimeout(
        `https://www.bilibili.com/video/${bvid}`,
        {
          headers: {
            'User-Agent': BILIBILI_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
        },
        20000
      );
      if (res.ok) {
        const html = await res.text();
        const state = extractBalancedJson(html, '__INITIAL_STATE__');
        if (state) base = parseBilibiliPageData(state, bvid, resolved, pageNo);
      }
    } catch {}
  }
  if (!base) {
    return {
      ok: false,
      errorCode: 'bili_blocked',
      error:
        'B 站这次没能返回这条视频的信息（view 接口被拦截且视频页也没读到）。可能原因：B 站拦截了服务器访问，或视频已删除。换个网络（手机网络成功率更高）或过一会儿再试一次。',
    };
  }
  if (!base.ok) return base;
  if (!base.part || !base.part.cid) {
    return { ok: false, errorCode: 'note_unavailable', error: '这条视频没有可播放的分 P 信息。' };
  }

  // 3) 取流：单文件 MP4 优先（platform=html5&high_quality=1，不带 fnval=16）。
  //    qn=80 拿不到可用直链时降到 qn=64 再试一次；-400 每档最多重试一次。
  const cid = base.part.cid;
  let stream = null;
  for (const qn of [80, 64]) {
    let r = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      r = await fetchBilibiliJson(
        `https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=${qn}&platform=html5&high_quality=1`
      );
      if (r.json && r.json.code === -400 && attempt === 0) {
        await sleep(600);
        continue;
      }
      break;
    }
    if (r && r.json) stream = parseBilibiliPlayurlData(r.json);
    else {
      stream = {
        ok: false,
        errorCode: 'bili_blocked',
        error: 'B 站取流接口没有返回有效结果，请重试一次。',
      };
    }
    if (stream.ok) break;
  }
  if (!stream.ok) return stream;
  return finishBilibili(base, stream);
}

// ---------- 微博 ----------
// 接法（任务给定的已验证规格，只写实际看到的内容）：
// - 链接形态：weibo.com/<uid>/<bid>、m.weibo.cn/status/<mid>、video.weibo.com/show?fid=、
//   mapp.api.weibo.cn/fx/*.html、t.cn（后两者先跟随跳转再归一）。
// - id：bid 是 base62 短码，转 mid 算法见 weiboBidToMid（字母表
//   0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ，从右每 4 字符
//   一组转十进制；除最左一组外每组补零到 7 位再拼接，最左一组不补零——补了会多出
//   前导零；已用真实帖子验证：bid PnoNfF9Be ↔ mid 5155768539808352，双向换算一致）。
//   mid 直接用；fid 直接用。
// - 主路线：先访客会话 POST https://visitor.passport.weibo.cn/visitor/genvisitor2
//   （body cb=visitor_gray_callback&tid=&from=weibo），解析返回里的 sub/subp 设为
//   .weibo.cn 域 Cookie；再 GET https://m.weibo.cn/statuses/show?id={mid} 取文案
//   mblog.raw_text（优先）或 mblog.text（去标签）、作者 user.screen_name、九宫格
//   pics[].large.url（pic_num>9 时重调 show 取全量 pics）；长文补调
//   GET https://m.weibo.cn/statuses/extend?id={id} 取 data.longTextContent；
//   视频 ≤720p：mblog.page_info.type=="video" 时按 mp4_720p_mp4 → stream_url_hd →
//   mp4_hd_mp4 → stream_url → mp4_ld_mp4 顺序，从 page_info.media_info /
//   page_info.urls 合并后取第一个命中的键；转发帖 mblog.retweeted_status 递归处理。
// - 高清视频：另跑 weibo.com 访客流程（POST passport.weibo.com/visitor/genvisitor
//   取 tid，再 GET visitor?a=incarnate… 取 sub/subp），调
//   GET https://weibo.com/ajax/statuses/show?id={mid}（Header Referer:
//   https://weibo.com/），取 page_info.media_info.playback_list[] 里
//   mime=="video/mp4" 的、按 (width,height,bitrate) 倒序第一条；只有比主路线更清晰
//   时才替换主路线视频。
// - 反爬：UA + Referer + MWeibo-Pwa: 1；遇 418 退避重试；访客 Cookie 过期重跑
//   genvisitor；不用任何写死的旧 Cookie。无 Cookie 时两个主接口都 302 到访客鉴权页，
//   这是预期行为不是封禁，要先跑访客会话再取数。
// - 音频单独取法不存在（视频 mp4 自带音轨），不承诺单独下载音频；原图以
//   pics[].large.url / pic_infos[].large.url 为准，pic_infos 有没有 original 键
//   未证实，不编造（large.url 是否等于真原图，需用户真机验证）。
// - video.weibo.com/show?fid= 只做兜底：先跟随跳转找帖子链接走主路线，找不到时
//   读播放页找直链 mp4；不把 2021 年写死 Cookie 的老解析器当主路线。

const WEIBO_BID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** bid（base62 短码）转 mid（数字串）。非法字符返回 null。 */
function weiboBidToMid(bid) {
  if (typeof bid !== 'string' || !/^[0-9A-Za-z]+$/.test(bid)) return null;
  const groups = [];
  let rest = bid;
  while (rest.length > 4) {
    groups.unshift(rest.slice(-4));
    rest = rest.slice(0, -4);
  }
  groups.unshift(rest);
  let mid = '';
  for (let i = 0; i < groups.length; i++) {
    let n = 0;
    for (let j = 0; j < groups[i].length; j++) {
      const v = WEIBO_BID_ALPHABET.indexOf(groups[i][j]);
      if (v < 0) return null;
      n = n * 62 + v;
    }
    mid += i === 0 ? String(n) : String(n).padStart(7, '0');
  }
  mid = mid.replace(/^0+(?=\d)/, '');
  return mid || null;
}

function isWeiboUrl(url) {
  const u = String(url || '');
  return /weibo\.com|weibo\.cn|mapp\.api\.weibo\.cn|t\.cn/.test(u);
}

/**
 * 从微博链接里提取 id：{ kind: 'bid'|'mid'|'fid'|'redirect', id }。
 * - weibo.com/<uid>/<bid> → bid；m.weibo.cn/status/<mid>（顺带支持 /detail/<mid>）→ mid；
 * - video.weibo.com/show?fid= → fid；t.cn / mapp.api.weibo.cn/fx/*.html → redirect（需先跳转归一）。
 * 其余返回 null。
 */
function extractWeiboIdFromUrl(url) {
  const u = String(url || '');
  let m = null;
  if (u.indexOf('video.weibo.com/show') !== -1) {
    m = u.match(/[?&]fid=([^&#]+)/);
  }
  if (m) return { kind: 'fid', id: decodeURIComponent(m[1]) };
  m = u.match(/m\.weibo\.cn\/(?:status|detail)\/(\d{6,})/);
  if (m) return { kind: 'mid', id: m[1] };
  m = u.match(/weibo\.com\/\d+\/([0-9A-Za-z]{4,})/);
  if (m) {
    if (/^(home|profile|u)$/i.test(m[1])) return null;
    return { kind: 'bid', id: m[1] };
  }
  if (/t\.cn\//.test(u) || /mapp\.api\.weibo\.cn\/fx\//.test(u)) return { kind: 'redirect', id: '' };
  return null;
}

/** 从页面 HTML 里找微博帖子 id（t.cn 跳转后的页面、fid 播放页用）。 */
function extractWeiboIdFromHtml(html) {
  if (!html) return null;
  const s = String(html);
  let m = s.match(/m\.weibo\.cn\/status\/(\d{6,})/);
  if (m) return { kind: 'mid', id: m[1] };
  m = s.match(/weibo\.com\/\d+\/([0-9A-Za-z]{4,})/);
  if (m) return { kind: 'bid', id: m[1] };
  m = s.match(/\/status\/(\d{6,})/);
  if (m) return { kind: 'mid', id: m[1] };
  return null;
}

/** mblog.text 是带标签的 HTML：<br> 换行、去标签、解实体。 */
function stripWeiboHtml(s) {
  if (typeof s !== 'string') return '';
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 微博话题是 #话题# 成对出现，也兼容末尾不成对的 #话题。 */
function extractWeiboTags(body) {
  const tags = [];
  const re = /#([^\s#]{1,30})#?/g;
  let m;
  while ((m = re.exec(String(body || '')))) {
    if (tags.indexOf(m[1]) === -1) tags.push(m[1]);
  }
  return tags;
}

const WEIBO_VIDEO_KEYS = [
  { key: 'mp4_720p_mp4', label: '720P', height: 720 },
  { key: 'stream_url_hd', label: '高清', height: null },
  { key: 'mp4_hd_mp4', label: '高清', height: null },
  { key: 'stream_url', label: '标清', height: null },
  { key: 'mp4_ld_mp4', label: '流畅', height: null },
];

/**
 * 纯函数：从 page_info 取 ≤720p 视频。type 必须是 video；按
 * mp4_720p_mp4 → stream_url_hd → mp4_hd_mp4 → stream_url → mp4_ld_mp4 顺序，
 * 从 media_info 与 urls 合并后取第一个命中的键。
 */
function weiboVideoFromPageInfo(pageInfo) {
  if (!pageInfo || typeof pageInfo !== 'object') return null;
  if (pageInfo.type !== 'video') return null;
  const merged = Object.assign({}, pageInfo.media_info || {}, pageInfo.urls || {});
  for (let i = 0; i < WEIBO_VIDEO_KEYS.length; i++) {
    const k = WEIBO_VIDEO_KEYS[i];
    const url = merged[k.key];
    if (typeof url === 'string' && url) {
      return { url: decodeEntities(url), qualityLabel: k.label, sourceKey: k.key, height: k.height };
    }
  }
  return null;
}

/**
 * 纯函数：把一条 mblog 归一化成中间结构。
 * 返回 { mid, bid, ownBody, body, retweetTail, authorName, authorAvatar, authorId,
 *   images, video, coverUrl, isLongText, picNum, retweeted, tags }。
 * 转发帖：正文 = 自己文案 + '\n\n转发 @原作者：原帖文案'，无图/无视频时用原帖的图/视频。
 * 原图以 pics[].large.url 为准（pics 为空时用 pic_infos[].large.url 补）；pic_infos
 * 有没有 original 键未证实，不编造，所以 large.url 直接标 original。实测补充
 * （2026-12-01 真帖 5155768539808352）：large.url 的尺寸段是 mw2000，但与同 pid 的
 * /large/ 地址字节完全一致（两张图 MD5 相同），即原图本身不超过 2000px 时
 * large.url 就是原图；超过 2000px 的图是否仍一致未验证。图片宽高取 large.geo
 * （字符串数字）或 geo。
 */
function weiboPicSize(p) {
  const g = (p.large && p.large.geo) || p.geo || null;
  if (!g) return { width: null, height: null };
  const w = parseInt(g.width, 10);
  const h = parseInt(g.height, 10);
  return { width: w > 0 ? w : null, height: h > 0 ? h : null };
}

function parseWeiboMblog(mblog, depth) {
  if (!mblog || typeof mblog !== 'object') return null;
  const ownBody =
    (typeof mblog.raw_text === 'string' && mblog.raw_text) || stripWeiboHtml(mblog.text || '');
  const user = mblog.user || {};
  const pics = Array.isArray(mblog.pics) ? mblog.pics : [];
  const images = [];
  for (let i = 0; i < pics.length; i++) {
    const p = pics[i] || {};
    const large = (p.large && p.large.url) || p.url || '';
    if (!large) continue;
    const u = decodeEntities(large);
    const sz = weiboPicSize(p);
    images.push({ index: images.length, url: u, width: sz.width, height: sz.height, liveVideoUrl: null, quality: 'original', originalUrl: u });
  }
  if (!images.length && mblog.pic_infos && typeof mblog.pic_infos === 'object') {
    const keys = Object.keys(mblog.pic_infos);
    for (let i = 0; i < keys.length; i++) {
      const info = mblog.pic_infos[keys[i]] || {};
      const large = (info.large && info.large.url) || '';
      if (!large) continue;
      const u = decodeEntities(large);
      const sz = weiboPicSize(info);
      images.push({ index: images.length, url: u, width: sz.width, height: sz.height, liveVideoUrl: null, quality: 'original', originalUrl: u });
    }
  }
  const video = weiboVideoFromPageInfo(mblog.page_info || null);
  const pagePic = mblog.page_info && mblog.page_info.page_pic && mblog.page_info.page_pic.url;
  let retweeted = null;
  if (mblog.retweeted_status && typeof mblog.retweeted_status === 'object' && (depth || 0) < 1) {
    retweeted = parseWeiboMblog(mblog.retweeted_status, (depth || 0) + 1);
  }
  let body = ownBody;
  let retweetTail = '';
  let allImages = images;
  let finalVideo = video;
  if (retweeted) {
    retweetTail = '转发 @' + (retweeted.authorName || '') + '：' + (retweeted.body || '');
    body = (body ? body + '\n\n' : '') + retweetTail;
    if (!allImages.length) allImages = retweeted.images;
    if (!finalVideo) finalVideo = retweeted.video;
  }
  return {
    mid: String(mblog.mid || mblog.id || ''),
    bid: mblog.bid || '',
    ownBody,
    body,
    retweetTail,
    authorName: user.screen_name || '',
    authorAvatar: decodeEntities(user.avatar_large || user.avatar_hd || user.profile_image_url || ''),
    authorId: user.idstr || (user.id != null ? String(user.id) : ''),
    images: allImages,
    video: finalVideo,
    coverUrl: pagePic ? decodeEntities(pagePic) : allImages[0] ? allImages[0].url : null,
    isLongText: !!mblog.isLongText,
    picNum: mblog.pic_num || allImages.length,
    retweeted: !!retweeted,
    tags: extractWeiboTags(body),
  };
}

/** 纯函数：解析 m.weibo.cn/statuses/show 返回（data 可能是 mblog 本体，也可能是 { mblog }）。 */
function parseWeiboShowData(showJson) {
  if (!showJson || typeof showJson !== 'object') {
    return { ok: false, errorCode: 'weibo_error', error: '微博没有返回有效的帖子数据。' };
  }
  if (showJson.ok !== 1 || !showJson.data) {
    const msg = showJson.msg || '';
    if (/不存在|已删除/.test(msg)) {
      return { ok: false, errorCode: 'note_unavailable', error: '这条微博不存在或已被删除。' };
    }
    return {
      ok: false,
      errorCode: 'weibo_error',
      error: msg ? `微博返回：${msg}` : '微博没有返回有效的帖子数据，请重试一次。',
    };
  }
  const mblog = showJson.data.mblog || showJson.data;
  if (!mblog || (typeof mblog.text !== 'string' && typeof mblog.raw_text !== 'string')) {
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: '微博页面打开了，但里面没有这条帖子的数据，可能是帖子已删除或链接已过期。',
    };
  }
  return { ok: true, mblog: parseWeiboMblog(mblog, 0) };
}

/** 纯函数：解析 m.weibo.cn/statuses/extend 返回，取 data.longTextContent。 */
function parseWeiboExtendData(extendJson) {
  if (!extendJson || typeof extendJson !== 'object') return null;
  const d = extendJson.data || {};
  if (typeof d.longTextContent === 'string' && d.longTextContent) return d.longTextContent;
  if (typeof extendJson.longTextContent === 'string' && extendJson.longTextContent) {
    return extendJson.longTextContent;
  }
  return null;
}

/**
 * 纯函数：解析 weibo.com/ajax/statuses/show 返回，取高清视频。
 * page_info.media_info.playback_list[] 里 mime=="video/mp4" 的，按
 * (width,height,bitrate) 倒序取第一条。
 */
function parseWeiboAjaxData(ajaxJson) {
  if (!ajaxJson || typeof ajaxJson !== 'object') return null;
  const data = ajaxJson.data || ajaxJson;
  const mblog = (data && data.mblog) || data;
  const mediaInfo = mblog && mblog.page_info && mblog.page_info.media_info;
  const list = mediaInfo && Array.isArray(mediaInfo.playback_list) ? mediaInfo.playback_list : [];
  const mp4s = list.filter((it) => it && it.mime === 'video/mp4' && typeof it.url === 'string' && it.url);
  if (!mp4s.length) return null;
  mp4s.sort(
    (a, b) =>
      (b.width || 0) - (a.width || 0) ||
      (b.height || 0) - (a.height || 0) ||
      (b.bitrate || 0) - (a.bitrate || 0)
  );
  const best = mp4s[0];
  let label = '高清';
  if (best.height) {
    label = best.height >= 1080 ? '1080P' : best.height >= 720 ? '720P' : `${best.height}P`;
  } else if (typeof best.quality === 'string' && /^\d+p$/i.test(best.quality)) {
    label = best.quality.toUpperCase();
  }
  return {
    url: decodeEntities(best.url),
    width: best.width || 0,
    height: best.height || 0,
    bitrate: best.bitrate || 0,
    qualityLabel: label,
  };
}

/**
 * 纯函数：解析访客接口返回（JSONP 或 JSON），取 sub / subp / tid。
 * genvisitor2 返回 data.sub + data.subp；passport genvisitor 返回 data.tid；
 * incarnate 返回 data.sub + data.subp。
 */
function parseWeiboVisitorResponse(text) {
  if (typeof text !== 'string' || !text) return null;
  const sub = (text.match(/"sub"\s*:\s*"([^"]+)"/) || [])[1] || null;
  const subp = (text.match(/"subp"\s*:\s*"([^"]+)"/) || [])[1] || null;
  const tid = (text.match(/"tid"\s*:\s*"([^"]+)"/) || [])[1] || null;
  if (!sub && !tid) return null;
  return { sub, subp, tid };
}

function weiboVisitorCookie(v) {
  if (!v || !v.sub) return '';
  return 'SUB=' + v.sub + (v.subp ? '; SUBP=' + v.subp : '');
}

/** 只有高清路线确实更清晰时才替换主路线视频。 */
function weiboPickBetterVideo(main, hd) {
  if (!hd || !hd.url) return main;
  if (!main || !main.url) {
    return { url: hd.url, qualityLabel: hd.qualityLabel, sourceKey: 'playback_list', height: hd.height || null };
  }
  const mainH = main.height || 0;
  const hdH = hd.height || 0;
  if (hdH && mainH && hdH > mainH) {
    return { url: hd.url, qualityLabel: hd.qualityLabel, sourceKey: 'playback_list', height: hdH };
  }
  if (hdH && !mainH && hdH >= 1080) {
    return { url: hd.url, qualityLabel: hd.qualityLabel, sourceKey: 'playback_list', height: hdH };
  }
  return main;
}

/** fid 兜底：播放页里找直链 mp4（优先含 720 / hd 的地址）。 */
function weiboFindMp4InHtml(html) {
  if (!html) return null;
  const text = decodeEntities(String(html));
  const found = text.match(/https?:\/\/[^\s"'\\]+\.mp4[^\s"'\\]*/g) || [];
  if (!found.length) return null;
  const preferred = found.find((u) => /720|hd/i.test(u));
  return preferred || found[0];
}

function finishWeibo(n, noteId, resolved, opts) {
  opts = opts || {};
  const isImage = Array.isArray(n.images) && n.images.length > 0;
  const hasVideo = !!(n.video && n.video.url);
  // 主路线只拿到 ≤720p 且高清线路没接通时，如实告诉用户（stream_url_hd / mp4_hd_mp4
  // 本身已是高清键，不在此列）。
  const mainIsLow =
    hasVideo &&
    (n.video.sourceKey === 'mp4_720p_mp4' ||
      n.video.sourceKey === 'stream_url' ||
      n.video.sourceKey === 'mp4_ld_mp4');
  return {
    ok: true,
    platform: 'weibo',
    noteType: hasVideo ? 'video' : 'image',
    noteId: noteId || '',
    sourceUrl: resolved || '',
    title: (n.body || '').slice(0, 60),
    author: { name: n.authorName, avatar: n.authorAvatar, id: n.authorId },
    body: n.body,
    tags: n.tags || [],
    coverUrl: n.coverUrl || (isImage ? n.images[0].url : null),
    images: n.images || [],
    video: hasVideo
      ? {
          url: n.video.url,
          coverUrl: n.coverUrl || null,
          quality: n.video.height || null,
          qualityLabel: n.video.qualityLabel || null,
        }
      : null,
    audioUrl: null,
    audioNote: hasVideo
      ? '视频本身带声音，独立音频需从视频中提取，本工具暂不提供在线提取，请直接下载视频。'
      : null,
    videoNote:
      mainIsLow && opts.hdFailed
        ? '本次只拿到 ≤720P 视频，微博高清线路未接通；高清请在微博 App 内查看。'
        : null,
    imageNote: null,
  };
}

// ---------- 微博网络层（独立站：Node fetch） ----------

function weiboShowHeaders(cookie) {
  const h = {
    'User-Agent': MOBILE_UA,
    Accept: 'application/json',
    Referer: 'https://m.weibo.cn/',
    'MWeibo-Pwa': '1',
  };
  if (cookie) h.Cookie = cookie;
  return h;
}

/** 访客会话：POST genvisitor2，取 sub/subp。失败返回 null（不抛错）。 */
async function weiboGenVisitor2() {
  try {
    const res = await fetchWithTimeout(
      'https://visitor.passport.weibo.cn/visitor/genvisitor2',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': MOBILE_UA,
          Referer: 'https://m.weibo.cn/',
        },
        body: 'cb=visitor_gray_callback&tid=&from=weibo',
      },
      10000
    );
    const text = await res.text();
    return parseWeiboVisitorResponse(text);
  } catch {
    return null;
  }
}

/**
 * 调一次 m.weibo.cn/statuses/show（redirect 手动挡，才能看到 302）。
 * 返回 { kind: 'ok', json } | { kind: 'visitor' }（302 / 鉴权页）|
 * { kind: 'blocked418' } | { kind: 'error', ... }。
 */
async function weiboShowOnce(mid, cookie) {
  let res;
  try {
    res = await fetchWithTimeout(
      `https://m.weibo.cn/statuses/show?id=${encodeURIComponent(mid)}`,
      { headers: weiboShowHeaders(cookie), redirect: 'manual' },
      15000
    );
  } catch (e) {
    return { kind: 'error', error: e && e.name === 'AbortError' ? 'timeout' : 'network' };
  }
  if (res.status === 418) return { kind: 'blocked418' };
  if (res.status === 301 || res.status === 302) return { kind: 'visitor' };
  if (!res.ok) return { kind: 'error', status: res.status };
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!json) {
    if (/passport\.weibo\.cn\/visitor|visitor\.passport|login/i.test(text)) return { kind: 'visitor' };
    return { kind: 'error', error: 'show 接口没有返回 JSON' };
  }
  return { kind: 'ok', json };
}

/** 长文补调：GET statuses/extend，取 longTextContent；失败返回 null（不打断主流程）。 */
async function weiboExtendOnce(mid, cookie) {
  try {
    const res = await fetchWithTimeout(
      `https://m.weibo.cn/statuses/extend?id=${encodeURIComponent(mid)}`,
      { headers: weiboShowHeaders(cookie), redirect: 'manual' },
      15000
    );
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    return parseWeiboExtendData(json);
  } catch {
    return null;
  }
}

/**
 * 高清视频：weibo.com 访客流程（genvisitor 取 tid → incarnate 取 sub/subp）→
 * ajax/statuses/show 取 playback_list 最优 mp4。任何一步失败返回 null，
 * 主路线 ≤720p 视频照常用，不因此报错。
 */
async function weiboHdVideo(mid) {
  let tid = null;
  try {
    const res = await fetchWithTimeout(
      'https://passport.weibo.com/visitor/genvisitor',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': DESKTOP_UA,
          Referer: 'https://weibo.com/',
        },
        body: 'cb=gen_callback',
      },
      10000
    );
    const v = parseWeiboVisitorResponse(await res.text());
    tid = v && v.tid;
  } catch {
    return null;
  }
  if (!tid) return null;
  let cookie = '';
  try {
    const res = await fetchWithTimeout(
      `https://passport.weibo.com/visitor/visitor?a=incarnate&cb=incarnate_callback&tid=${encodeURIComponent(tid)}&from=weibo`,
      { headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://weibo.com/' }, redirect: 'manual' },
      10000
    );
    const v = parseWeiboVisitorResponse(await res.text());
    if (v && v.sub) cookie = weiboVisitorCookie(v);
    if (!cookie) {
      const setCookies =
        typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      const joined = setCookies.join('; ');
      const sm = joined.match(/SUB=([^;]+)/);
      const pm = joined.match(/SUBP=([^;]+)/);
      if (sm) cookie = 'SUB=' + sm[1] + (pm ? '; SUBP=' + pm[1] : '');
    }
  } catch {
    return null;
  }
  if (!cookie) return null;
  try {
    const res = await fetchWithTimeout(
      `https://weibo.com/ajax/statuses/show?id=${encodeURIComponent(mid)}`,
      {
        headers: {
          'User-Agent': DESKTOP_UA,
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: 'https://weibo.com/',
          Cookie: cookie,
        },
        redirect: 'manual',
      },
      15000
    );
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    return parseWeiboAjaxData(json);
  } catch {
    return null;
  }
}

async function parseWeiboById(found, resolvedUrl) {
  const mid =
    found.kind === 'mid' ? found.id : found.kind === 'bid' ? weiboBidToMid(found.id) : null;
  if (!mid) {
    return {
      ok: false,
      errorCode: 'bad_link',
      error: '微博链接里的帖子 ID 看不懂，请粘贴微博 App 里复制的完整分享链接。',
    };
  }
  // 先跑访客会话再取数；302（访客过期）/ 418 时刷新访客、退避重试，最多 4 次。
  let visitor = await weiboGenVisitor2();
  let cookie = weiboVisitorCookie(visitor);
  let showJson = null;
  let lastKind = null;
  const backoffs = [600, 1500, 3000];
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await weiboShowOnce(mid, cookie);
    if (r.kind === 'ok') {
      showJson = r.json;
      break;
    }
    lastKind = r.kind;
    if (r.kind === 'visitor') {
      visitor = await weiboGenVisitor2();
      cookie = weiboVisitorCookie(visitor);
      if (!visitor) break;
      continue;
    }
    if (r.kind === 'blocked418') {
      await sleep(backoffs[Math.min(attempt, backoffs.length - 1)]);
      visitor = await weiboGenVisitor2();
      cookie = weiboVisitorCookie(visitor);
      continue;
    }
    break;
  }
  if (!showJson) {
    if (lastKind === 'visitor') {
      return {
        ok: false,
        errorCode: 'weibo_visitor',
        error:
          '微博访客鉴权没通过（无 Cookie 时接口会 302 到鉴权页）：访客会话没拿到可用的 SUB/SUBP，请换个网络或过一会儿再试一次。',
      };
    }
    return {
      ok: false,
      errorCode: 'weibo_blocked',
      error:
        '微博这次没能返回这条帖子的数据（可能是 418 反爬或网络问题），请换个网络或过一会儿再试一次。',
    };
  }
  const parsed = parseWeiboShowData(showJson);
  if (!parsed.ok) return parsed;
  let n = parsed.mblog;
  // pic_num>9 时重调 show 取全量 pics（只在第二次拿到更多图时替换）。
  if (n.picNum > 9 && n.images.length < n.picNum) {
    const r2 = await weiboShowOnce(mid, cookie);
    if (r2.kind === 'ok') {
      const p2 = parseWeiboShowData(r2.json);
      if (p2.ok && p2.mblog.images.length > n.images.length) {
        n = Object.assign({}, n, { images: p2.mblog.images, picNum: p2.mblog.picNum });
      }
    }
  }
  // 长文补调 extend（只换自己的正文部分，转发尾巴保留）。
  if (n.isLongText) {
    const longText = await weiboExtendOnce(mid, cookie);
    if (longText) {
      const body = n.retweetTail ? longText + '\n\n' + n.retweetTail : longText;
      n = Object.assign({}, n, { ownBody: longText, body, tags: extractWeiboTags(body) });
    }
  }
  // 有视频时跑高清路线；高清失败也不报错，主路线视频照常用。
  let hdFailed = false;
  if (n.video && n.video.url) {
    const hd = await weiboHdVideo(mid);
    if (hd) {
      const better = weiboPickBetterVideo(n.video, hd);
      if (better !== n.video) n = Object.assign({}, n, { video: better });
    } else {
      hdFailed = true;
    }
  }
  return finishWeibo(n, mid, resolvedUrl, { hdFailed });
}

/** fid 兜底：先跟随跳转找帖子链接走主路线，找不到时读播放页找直链 mp4。 */
async function parseWeiboFid(inputUrl, fid) {
  const resolved = await resolveUrl(inputUrl);
  const f = extractWeiboIdFromUrl(resolved);
  if (f && (f.kind === 'bid' || f.kind === 'mid')) return parseWeiboById(f, resolved);
  let html = '';
  try {
    const res = await fetchWithTimeout(
      `https://video.weibo.com/show?fid=${encodeURIComponent(fid)}`,
      { headers: defaultHeaders('https://video.weibo.com/') }
    );
    if (res.ok) html = await res.text();
  } catch {}
  if (!html) {
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: '这个微博视频链接（fid）没读到内容，请在微博 App 里打开该视频、复制帖子链接再粘贴。',
    };
  }
  const f2 = extractWeiboIdFromHtml(html);
  if (f2 && (f2.kind === 'bid' || f2.kind === 'mid')) return parseWeiboById(f2, resolved);
  const mp4 = weiboFindMp4InHtml(html);
  if (mp4) {
    return finishWeibo(
      {
        body: '',
        authorName: '',
        authorAvatar: '',
        authorId: '',
        images: [],
        video: { url: mp4, qualityLabel: null, sourceKey: 'fid_page', height: null },
        coverUrl: null,
        tags: [],
      },
      'fid:' + fid,
      resolved,
      { hdFailed: false }
    );
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: '这个微博视频链接（fid）里没找到可下载的视频地址，请在微博 App 里打开该视频、复制帖子链接再粘贴。',
  };
}

async function parseWeibo(inputUrl) {
  const found = extractWeiboIdFromUrl(inputUrl);
  if (!found) {
    return {
      ok: false,
      errorCode: 'bad_link',
      error: '没从链接里找到微博帖子 ID，请粘贴微博 App 里复制的完整分享链接。',
    };
  }
  if (found.kind === 'redirect') {
    const resolved = await resolveUrl(inputUrl);
    if (/douyin\.com|iesdouyin|xiaohongshu\.com|rednote\.com|kuaishou\.com|gifshow\.com|bilibili\.com|b23\.tv/.test(resolved)) {
      return {
        ok: false,
        errorCode: 'bad_link',
        error: '该短链跳转后不是微博内容，请粘贴微博 App 里复制的分享链接。',
      };
    }
    const f2 = extractWeiboIdFromUrl(resolved);
    if (!f2 || f2.kind === 'redirect') {
      return {
        ok: false,
        errorCode: 'bad_link',
        error: '短链跳转后没认出微博帖子链接，请粘贴微博 App 里复制的完整分享链接。',
      };
    }
    if (f2.kind === 'fid') return parseWeiboFid(resolved, f2.id);
    return parseWeiboById(f2, resolved);
  }
  if (found.kind === 'fid') return parseWeiboFid(inputUrl, found.id);
  return parseWeiboById(found, inputUrl);
}

// ---------- 入口 ----------

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: '仅支持 POST。' });

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }
  const input = String((body && body.input) || '').trim();
  if (!input) return res.status(400).json({ ok: false, errorCode: 'bad_input', error: '请先粘贴小红书、抖音、快手、哔哩哔哩或微博的链接。' });

  const urls = extractUrls(input);
  const url = urls[0] || input;
  const isKuaishou = isKuaishouUrl(url);
  const isDouyin = /douyin\.com|iesdouyin|v\.douyin\.com/.test(url);
  const isXhs = /xiaohongshu\.com|rednote\.com|xhslink\.cn|xhslink\.com/.test(url);
  const isBilibili = /b23\.tv|bilibili\.com/.test(url);
  const isWeibo = isWeiboUrl(url);
  if (!isDouyin && !isXhs && !isKuaishou && !isBilibili && !isWeibo) {
    return res.status(400).json({
      ok: false,
      errorCode: 'bad_link',
      error: '没认出这是小红书、抖音、快手、哔哩哔哩或微博的链接，请粘贴 App 里复制的完整分享链接。',
    });
  }
  try {
    const result = isWeibo
      ? await parseWeibo(url)
      : isKuaishou
        ? await parseKuaishou(url)
        : isBilibili
          ? await parseBilibili(url)
          : isDouyin
            ? await parseDouyin(url)
            : await parseXiaohongshu(url);
    return res.status(200).json(result);
  } catch (e) {
    return res.status(200).json({
      ok: false,
      errorCode: 'parse_error',
      error: `解析时出了点问题：${(e && e.message) || '未知错误'}，请重试一次。`,
    });
  }
};
