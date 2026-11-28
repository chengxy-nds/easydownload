'use strict';
/**
 * POST /api/parse  { input: string }
 * 解析小红书 / 抖音笔记：标题、作者、文案、标签、封面、图片（探测高清原图）、
 * 视频（无水印原地址）、Live 视频、音频地址。
 * 注意：小红书 / 抖音会对机房 IP 返回 404 / 空壳页，解析失败时如实返回原因，
 * 不编造内容。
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
async function resolveUrl(url) {
  let current = url;
  for (let i = 0; i < 6; i++) {
    let res;
    try {
      res = await fetchWithTimeout(
        current,
        { method: 'GET', redirect: 'manual', headers: defaultHeaders() },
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

/** 图文帖通道：读 /note/ 分享页的 _ROUTER_DATA，解析作者、文案、标签和图片列表。 */
async function parseDouyinNotePage(awemeId, resolved) {
  let html = '';
  try {
    const res = await fetchWithTimeout(`https://www.douyin.com/note/${awemeId}`, {
      headers: { ...defaultHeaders('https://www.douyin.com/'), 'User-Agent': DESKTOP_UA },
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
  const images = (Array.isArray(first.images) ? first.images : [])
    .map((im, i) => douyinImageEntry(im, i))
    .filter(Boolean);
  if (!images.length && !first.desc) return null;
  const author = first.author || {};
  const music = first.music || {};
  const musicList = (music.play_url && music.play_url.url_list) || [];
  const n = {
    videoUrl: null,
    videoUrls: [],
    images,
    coverUrl: images[0] ? images[0].url : null,
    audioUrl: musicList[0] ? decodeEntities(musicList[0]) : null,
    authorName: author.nickname || '',
    authorAvatar:
      author.avatar_thumb && author.avatar_thumb.url_list
        ? decodeEntities(author.avatar_thumb.url_list[0] || '')
        : '',
    authorId: author.uid || author.short_id || '',
    desc: first.desc || '',
    createTime: first.create_time || null,
  };
  return finishDouyin(n, awemeId, resolved);
}

async function parseDouyin(inputUrl) {
  const resolved = await resolveUrl(inputUrl);
  const idMatch = resolved.match(/\/(?:video|note)\/(\d+)/);
  const awemeId = idMatch ? idMatch[1] : null;
  if (!awemeId) {
    return { ok: false, errorCode: 'bad_link', error: '没从链接里找到作品 ID，请粘贴完整的抖音分享链接。' };
  }

  // 0) 图文帖：短链会跳转到 /note/ 分享页，先走 share/note 通道（双遍重试防空壳页）
  if (/\/note\//.test(resolved)) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const note = await parseDouyinNotePage(awemeId, resolved);
      if (note) return note;
      await sleep(600);
    }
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
  if (!input) return res.status(400).json({ ok: false, errorCode: 'bad_input', error: '请先粘贴小红书或抖音的链接。' });

  const urls = extractUrls(input);
  const url = urls[0] || input;
  const isDouyin = /douyin\.com|iesdouyin|v\.douyin\.com/.test(url);
  const isXhs = /xiaohongshu\.com|rednote\.com|xhslink\.cn|xhslink\.com/.test(url);
  if (!isDouyin && !isXhs) {
    return res.status(400).json({
      ok: false,
      errorCode: 'bad_link',
      error: '没认出这是小红书或抖音的链接，请粘贴 App 里复制的完整分享链接。',
    });
  }
  try {
    const result = isDouyin ? await parseDouyin(url) : await parseXiaohongshu(url);
    return res.status(200).json(result);
  } catch (e) {
    return res.status(200).json({
      ok: false,
      errorCode: 'parse_error',
      error: `解析时出了点问题：${(e && e.message) || '未知错误'}，请重试一次。`,
    });
  }
};
