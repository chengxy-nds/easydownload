'use strict';
/**
 * Super 下载 · 共用解析核心（core/parse-core.js）——唯一事实来源。
 *
 * 小红书 / 抖音 / 快手 / 哔哩哔哩 / 微博 解析、ttwid 注册、buvid3 注册、
 * 高清原图探测、报错文案，都在这里一份。网页端（api/parse.js）和小程序端
 * （miniprogram/utils/parse.js）都只是薄适配层：注入 transport + storage，
 * 再把这里的解析函数挂到各自的入口上。
 *
 * 能力（与原来两端一致，实测记录见各端 README）：
 * - 小红书：读页面 __INITIAL_STATE__ 的 noteDetailMap，取 imageList 原图与
 *   video.media.stream 视频地址；图片逐张去 ci / sns-img-bd / sns-img-al
 *   探测高清原图，实测像素与声明尺寸完全一致才算原图，否则标“预览图（1080）”。
 * - 抖音：短链跟随跳转后读页面 RENDER_DATA / __INIT_PROPS__ 或详情接口，
 *   play_addr 的 playwm 转 play 得到无水印原地址；图文走 share/note 通道，
 *   读 _ROUTER_DATA，按 aweme_id 匹配作品；动图每张图的 video.play_addr
 *   提取成无水印 mp4（liveVideoUrl）；ttwid 注册后带 Cookie 抓干净分享页
 *   https://www.iesdouyin.com/share/note/<id>/ 或 /share/video/<id>/，
 *   空数据时重注册一次再试；详情接口要 a_bogus 签名，不实现，只作最后兜底。
 *   评论：fetchDouyinComments 走网页版评论接口（ttwid + 占位 a_bogus，
 *   2026-12-25 实测可分页，一级评论约 500 条封顶，楼中楼内容拉不到）。
 * - 快手：短链跟随跳转后读移动分享页 m.gifshow.com/fw/photo/<id> 的内嵌 JSON，
 *   mainMvUrls[0].url 是无水印 mp4，caption 是文案，userName 是作者，
 *   coverUrls[0].url 是封面，audioUrls[0].url 是背景音乐 m4a；图集无官方字段名，
 *   通用抓取不到就明确报“该作品图片暂不支持”；反爬短 JSON 明确报 blocked。
 * - 哔哩哔哩：BV 号是作品 id；元信息优先调 view 接口（带 buvid3 游客 Cookie；
 *   -400 有限次重试，空数据 / -412 重注册一次再试，网络失败重试一次，仍失败
 *   走页面兜底），被拦时改读视频页 __INITIAL_STATE__.videoData；取流用
 *   platform=html5&high_quality=1 取单文件 MP4（不做 DASH 合并）；分 P 可选
 *   （默认第 1 个）；匿名清晰度按视频而定，结果里写实际返回的清晰度；
 *   直链有效期短，现解析现下载。
 * - 微博：先访客会话 POST visitor.passport.weibo.cn/visitor/genvisitor2 取
 *   SUB/SUBP 设 Cookie，再调 m.weibo.cn/statuses/show 取文案（raw_text 优先）、
 *   作者、九宫格 pics[].large.url（pic_num>9 重调取全量）、长文补调
 *   statuses/extend、视频按 mp4_720p_mp4 → stream_url_hd → mp4_hd_mp4 →
 *   stream_url → mp4_ld_mp4 取 ≤720p，转发帖递归；高清另跑 weibo.com 访客流程
 *   + ajax/statuses/show 的 playback_list，只在更清晰时替换。遇 418 退避重试，
 *   访客 Cookie 过期重跑 genvisitor，不用写死的旧 Cookie。音频没有单独取法
 *   （在视频文件里）；原图以 pics[].large.url 为准。
 * - 失败时如实返回原因，不编造内容。
 *
 * 平台无关：不用 fetch / wx.request / Buffer / new URL / AbortController，
 * 只用注入的 request + Uint8Array。图片头解析是手写实现。
 *
 * 注入约定 createParseCore({ request, storage, platform })：
 * - request(opts) → Promise<{ statusCode, data, header, cookies, finalUrl }>
 *   opts = { url, method, header, data, dataType, responseType, timeout, redirect }
 *   dataType 'text' → data 是字符串；'json' → data 是解析后的对象；
 *   responseType 'arraybuffer' → data 是 ArrayBuffer；
 *   header 是普通对象；cookies 是 Set-Cookie 字符串数组（没有就 [] 或缺省）；
 *   finalUrl 是跟随跳转后的最终地址（transport 知道时给，不知道就缺省）；
 *   redirect 'manual' 时不跟随跳转（网页端 fetch 支持；小程序端 wx.request
 *   忽略该项，自动跟随）。失败时 reject 一个 Error。
 * - storage = { get(key), set(key, value), remove(key) }，可缺省（缺省时只用内存）。
 *   网页端传内存 Map 版，小程序端传 wx.get/set/removeStorageSync 版。
 * - platform = 'web' | 'miniprogram'，只用来区分个别平台专属的报错文案。
 *
 * token 只进注入的 storage / 内存，绝不写进任何文件或仓库。
 *
 * 同步规则：改了本文件后，必须跑 node scripts/sync-core.js，把副本同步到
 * api/core/（Vercel）和 miniprogram/utils/core/（小程序）再推。两边运行环境
 * 只能读自己目录下的文件，所以 core/ 是源、两处副本是构建产物，不要直接改副本。
 */

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const FETCH_TIMEOUT_MS = 15000;
const PROBE_TIMEOUT_MS = 5000;
const PROBE_BUDGET_MS = 18000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PLATFORM_HOSTS = {
  weibo: ['weibo.com', 'weibo.cn', 't.cn'],
  kuaishou: ['kuaishou.com', 'chenzhongtech.com', 'gifshow.com'],
  pipixia: ['pipix.com'],
  toutiao: ['toutiao.com'],
  haokan: ['haokan.baidu.com'],
  weishi: ['h5.weishi.qq.com', 'm.weishi.qq.com'],
  zuiyou: ['izuiyou.com'],
  pipigx: ['ippzone.com'],
  cctv: ['tv.cctv.com', 'news.cctv.com', 'cctv.com'],
  yangshipin: ['yangshipin.cn'],
  lishipin: ['pearvideo.com'],
  pindao: ['pd.qq.com'],
  oasis: ['m.oasis.weibo.cn'],
  meipai: ['meipai.com'],
  peiyinxiu: ['peiyinxiu.com'],
  kuaiying: ['share.kwaiying.com'],
  bilibili: ['b23.tv', 'bilibili.com'],
  douyin: ['douyin.com', 'iesdouyin.com'],
  xiaohongshu: ['xiaohongshu.com', 'rednote.com', 'xhslink.cn', 'xhslink.com'],
  x: ['x.com', 'twitter.com', 't.co'],
  instagram: ['instagram.com', 'instagr.am'],
  reddit: ['reddit.com', 'redd.it'],
  tiktok: ['tiktok.com'],
  channels: ['channels.weixin.qq.com', 'finder.video.qq.com'],
  jianying: ['ulikecam.com'],
  hongguo: ['novelquickapp.com', 'hongguoduanju.com'],
};

function extractHost(url) {
  const m = String(url || '').trim().match(/^(?:https?:\/\/)?([^\/?#\s]+)/i);
  if (!m) return '';
  const host = m[1].replace(/:\d+$/, '').toLowerCase();
  return host.indexOf('.') !== -1 ? host : '';
}

function hostMatches(url, suffixes) {
  const host = extractHost(url);
  if (!host) return false;
  for (let i = 0; i < suffixes.length; i++) {
    const s = suffixes[i];
    if (host === s || host.endsWith('.' + s)) return true;
  }
  return false;
}

function createParseCore(deps) {
  if (!deps || typeof deps.request !== 'function') {
    throw new Error('createParseCore: 需要注入 request');
  }
  const request = deps.request;
  const storage = deps.storage || null;
  const platform = deps.platform || 'web';

  /** 通用匿名凭证缓存（storage 优先 + 内存兜底 + TTL 过期自动刷新）。 */
  function createTokenCache(opts) {
    let mem = null;
    function normalize(raw) {
      if (!raw) return null;
      if (typeof raw === 'object' && typeof raw.value === 'string') {
        return { value: raw.value, savedAt: Number(raw.savedAt) || 0 };
      }
      if (typeof raw === 'string') {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed.value === 'string') {
            return { value: parsed.value, savedAt: Number(parsed.savedAt) || 0 };
          }
        } catch (e) {
          // 非 JSON 字符串按裸 token 处理
        }
        return { value: raw, savedAt: 0 };
      }
      return null;
    }
    function read() {
      if (storage && typeof storage.get === 'function') {
        try {
          const raw = storage.get(opts.key);
          if (raw) return normalize(raw);
        } catch (e) {
          // 读存储失败走内存兜底
        }
      }
      return mem;
    }
    function write(value) {
      const entry = { value, savedAt: Date.now() };
      mem = entry;
      if (storage && typeof storage.set === 'function') {
        try {
          storage.set(opts.key, entry);
        } catch (e) {
          // 写存储失败保留内存副本
        }
      }
    }
    function clear() {
      mem = null;
      if (storage && typeof storage.remove === 'function') {
        try {
          storage.remove(opts.key);
        } catch (e) {
          // 忽略
        }
      }
    }
    async function register() {
      const val = await opts.register();
      if (!val || !opts.isValid(val)) return null;
      write(val);
      return val;
    }
    async function get(forceRefresh) {
      if (!forceRefresh) {
        const entry = read();
        if (entry && opts.isValid(entry.value) && Date.now() - entry.savedAt < opts.ttlMs) {
          return entry.value;
        }
      }
      return await register();
    }
    return { get, register, clear };
  }

function defaultHeaders(referer) {
  return {
    // 注意：微信可能改写 User-Agent，以真机实际发出的为准；关键是请求从手机网络发出。
    'User-Agent': MOBILE_UA,
    Accept:
      'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    Referer: referer || 'https://www.xiaohongshu.com/',
    'Cache-Control': 'no-cache',
  };
}

/** 小红书设备标识 webId（UUID v4）。小红书靠它认设备：没有 webId 的请求只拿到空壳页。 */
function makeWebId() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** 小红书请求头：比默认头多带 webId Cookie + 浏览器指纹头，尽量像真实浏览器。 */
function xhsHeaders(referer, webId) {
  const h = defaultHeaders(referer);
  h.Cookie = 'webId=' + (webId || makeWebId());
  h['Sec-Fetch-Dest'] = 'document';
  h['Sec-Fetch-Mode'] = 'navigate';
  h['Sec-Fetch-Site'] = 'none';
  h['Sec-Fetch-User'] = '?1';
  h['Upgrade-Insecure-Requests'] = '1';
  return h;
}

/** GET 文本（页面 HTML），返回 { status, text, finalUrl, cookies }。headers 传了就用传的，否则用默认头。redirect 传 'manual' 时不跟随跳转（网页端 fetch；小程序端忽略）。 */
async function getText(url, referer, timeoutMs, headers, redirect) {
  const res = await request({
    url,
    method: 'GET',
    header: headers || defaultHeaders(referer),
    dataType: 'text',
    timeout: timeoutMs || FETCH_TIMEOUT_MS,
    redirect: redirect || undefined,
  });
  return {
    status: res.statusCode,
    text: typeof res.data === 'string' ? res.data : '',
    finalUrl: res.finalUrl || null,
    cookies: res.cookies || null,
  };
}

/** GET JSON，返回 { status, data, finalUrl, cookies }。 */
async function getJson(url, headers, timeoutMs) {
  const res = await request({
    url,
    method: 'GET',
    header: headers || {},
    dataType: 'json',
    timeout: timeoutMs || FETCH_TIMEOUT_MS,
  });
  return { status: res.statusCode, data: res.data, finalUrl: res.finalUrl || null, cookies: res.cookies || null };
}

/** POST JSON，返回 { status, data, finalUrl, cookies }。 */
async function postJson(url, data, timeoutMs, headers) {
  const res = await request({
    url,
    method: 'POST',
    header: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
    data,
    dataType: 'json',
    timeout: timeoutMs || 60000,
  });
  return { status: res.statusCode, data: res.data, finalUrl: res.finalUrl || null, cookies: res.cookies || null };
}

/** GET 前 192KB 二进制（Range 限流），返回 { status, bytes: Uint8Array, contentType, finalUrl }。 */
async function getBuffer(url, headers, timeoutMs) {
  const res = await request({
    url,
    method: 'GET',
    header: headers || {},
    responseType: 'arraybuffer',
    timeout: timeoutMs || 8000,
  });
  const raw = res.data;
  let u8 = null;
  if (raw instanceof Uint8Array) u8 = raw;
  else if (raw && typeof raw === 'object' && typeof raw.byteLength === 'number') {
    u8 = new Uint8Array(raw);
  }
  if (!u8) return null;
  if (u8.length > 196608) u8 = u8.slice(0, 196608);
  const h = res.header || {};
  return {
    status: res.statusCode,
    bytes: u8,
    contentType: h['Content-Type'] || h['content-type'] || '',
    finalUrl: res.finalUrl || null,
  };
}

/** 清理粘贴来的链接：有些平台（微信/小红书等）复制出来的 URL 会带全角标点、HTML 实体或不可见字符，
    直接拿去解析会乱码或认不出。先把全角转半角、实体解开、不可见字符去掉，再提取链接。 */
function cleanUrlText(s) {
  if (typeof s !== 'string') return s;
  return s
    .replace(/[‌​‌‍⁠﻿ ]/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/：/g, ':')
    .replace(/／/g, '/')
    .replace(/？/g, '?')
    .replace(/＆/g, '&')
    .replace(/＝/g, '=')
    .replace(/％/g, '%')
    .replace(/＃/g, '#')
    .replace(/＋/g, '+');
}

function extractUrls(text) {
  const cleaned = cleanUrlText(String(text || ''));
  const found = cleaned.match(/https?:\/\/[^\s"'<>）】。、，；！]+/g) || [];
  return found.map((u) => u.replace(/[.,;!?]+$/, ''));
}

/** 将 JS 对象字面量中字符串外的裸 undefined 替换为 null，供 JSON.parse 使用。 */
function sanitizeJsUndefined(raw) {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === 'u' && raw.slice(i, i + 9) === 'undefined') {
      const prev = i > 0 ? raw[i - 1] : '';
      const next = raw[i + 9] || '';
      if (!/[A-Za-z0-9_$]/.test(prev) && !/[A-Za-z0-9_$]/.test(next)) {
        out += 'null';
        i += 8;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

/** 在 HTML 里找到 marker 后用大括号配对取出完整 JSON（兼容小红书 __INITIAL_STATE__ 中的裸 undefined）。 */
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
        const slice = html.slice(brace, i + 1);
        try {
          return JSON.parse(slice);
        } catch (e) {
          try {
            return JSON.parse(sanitizeJsUndefined(slice));
          } catch (e2) {
            return null;
          }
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
function deepFind(obj, pred, seen) {
  seen = seen || new Set();
  if (!obj || typeof obj !== 'object' || seen.has(obj)) return undefined;
  seen.add(obj);
  if (pred(obj)) return obj;
  const values = Object.values(obj);
  for (let i = 0; i < values.length; i++) {
    const r = deepFind(values[i], pred, seen);
    if (r !== undefined) return r;
  }
  return undefined;
}

function collectStrings(obj, out, seen) {
  out = out || [];
  seen = seen || new Set();
  if (!obj || typeof obj !== 'object' || seen.has(obj)) return out;
  seen.add(obj);
  const values = Object.values(obj);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v === 'string') out.push(v);
    else if (typeof v === 'object') collectStrings(v, out, seen);
  }
  return out;
}

// ---------- 图片尺寸解析（只读文件头，不下载整图；纯 Uint8Array 运算） ----------

function u16be(b, o) {
  return (b[o] << 8) | b[o + 1];
}
function u32be(b, o) {
  return (((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]) >>> 0;
}
function u16le(b, o) {
  return b[o] | (b[o + 1] << 8);
}
function u32le(b, o) {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | ((b[o + 3] << 24) >>> 0)) >>> 0;
}

function parseImageSize(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf || []);
  if (!b || b.length < 24) return null;
  // JPEG
  if (b[0] === 0xff && b[1] === 0xd8) {
    let off = 2;
    while (off + 9 < b.length) {
      if (b[off] !== 0xff) break;
      const marker = b[off + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const h = u16be(b, off + 5);
        const w = u16be(b, off + 7);
        if (w > 0 && h > 0) return { width: w, height: h, format: 'jpeg' };
        return null;
      }
      const len = u16be(b, off + 2);
      if (len < 2) break;
      off += 2 + len;
    }
    return null;
  }
  // PNG
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { width: u32be(b, 16), height: u32be(b, 20), format: 'png' };
  }
  // WebP
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    const chunk = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (chunk === 'VP8X' && b.length >= 30) {
      return {
        width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)),
        height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)),
        format: 'webp',
      };
    }
    if (chunk === 'VP8 ' && b.length >= 30) {
      return {
        width: u16le(b, 26) & 0x3fff,
        height: u16le(b, 28) & 0x3fff,
        format: 'webp',
      };
    }
    if (chunk === 'VP8L' && b.length >= 25 && b[20] === 0x2f) {
      const bits = u32le(b, 21);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
        format: 'webp',
      };
    }
  }
  return null;
}

function isImageBytes(buf, contentType) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf || []);
  if (!b || b.length < 4) return false;
  const jpeg = b[0] === 0xff && b[1] === 0xd8;
  const png = b[0] === 0x89 && b[1] === 0x50;
  const webp =
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
  if (jpeg || png || webp) return true;
  if (contentType && contentType.indexOf('image/') === 0) return true;
  return false;
}

const HD_HOSTS = ['ci.xiaohongshu.com', 'sns-img-bd.xhscdn.com', 'sns-img-al.xhscdn.com'];

function rawKeyFromUrl(url) {
  try {
    const s = String(url).split('?')[0].split('#')[0];
    const parts = s.split('/').filter(Boolean);
    let last = parts[parts.length - 1] || '';
    last = last.split('!')[0];
    return last;
  } catch (e) {
    return '';
  }
}

/** 探测一张图的高清原图：候选地址必须真实存在、是图片、像素与声明尺寸完全一致。 */
async function probeOriginal(previewUrl, declaredW, declaredH) {
  const key = rawKeyFromUrl(previewUrl);
  if (!key) return null;
  const candidates = [];
  for (let i = 0; i < HD_HOSTS.length; i++) {
    candidates.push('https://' + HD_HOSTS[i] + '/' + key);
    candidates.push('https://' + HD_HOSTS[i] + '/notes_pre_post/' + key);
  }
  // 每次最多 3 路并行
  for (let i = 0; i < candidates.length; i += 3) {
    const batch = candidates.slice(i, i + 3);
    const results = await Promise.all(
      batch.map(async (url) => {
        try {
          const r = await getBuffer(
            url,
            {
              'User-Agent': MOBILE_UA,
              Referer: 'https://www.xiaohongshu.com/',
              Range: 'bytes=0-196607',
            },
            PROBE_TIMEOUT_MS
          );
          if (!r || (r.status !== 200 && r.status !== 206)) return null;
          const ct = (r.contentType || '').split(';')[0].trim();
          if (ct && ct.indexOf('image/') !== 0 && ct !== 'application/octet-stream') return null;
          if (!isImageBytes(r.bytes, ct)) return null;
          const size = parseImageSize(r.bytes);
          if (declaredW && declaredH) {
            if (!size || size.width !== declaredW || size.height !== declaredH) return null;
          } else if (!size) {
            return null;
          }
          return { url, width: size ? size.width : declaredW, height: size ? size.height : declaredH };
        } catch (e) {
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

function extractNoteIdFromHtml(html) {
  if (!html) return null;
  let m = html.match(/\/(?:explore|discovery\/item|notes)\/([0-9a-zA-Z]+)/);
  if (m) return m[1];
  m = html.match(/noteId["']?\s*[:=]\s*["']([0-9a-zA-Z]+)/);
  if (m) return m[1];
  return null;
}

function extractNoteIdFromUrl(url) {
  const m = String(url || '').match(/\/(?:explore|discovery\/item|notes)\/([0-9a-zA-Z]+)/) ||
    String(url || '').match(/noteId=([0-9a-zA-Z]+)/);
  return m ? m[1] : null;
}

function toHttpsUrl(u) {
  if (typeof u !== 'string' || !u) return u;
  return u.replace(/^http:\/\//i, 'https://');
}

function isNonEmptyXhsNote(note) {
  if (!note || typeof note !== 'object') return false;
  return !!(
    note.title ||
    note.desc ||
    (Array.isArray(note.imageList) && note.imageList.length) ||
    note.video
  );
}

function pickNoteFromState(state, noteId) {
  if (!state || typeof state !== 'object') return null;
  const map = state.note && state.note.noteDetailMap;
  if (map && typeof map === 'object') {
    if (noteId && map[noteId] && isNonEmptyXhsNote(map[noteId].note)) return map[noteId].note;
    const entries = Object.values(map);
    for (let i = 0; i < entries.length; i++) {
      if (entries[i] && isNonEmptyXhsNote(entries[i].note)) return entries[i].note;
    }
  }
  // 移动端 H5 SSR 页面把笔记直接放在 state.noteData.data.noteData
  const h5Note = state.noteData && state.noteData.data && state.noteData.data.noteData;
  if (isNonEmptyXhsNote(h5Note)) return h5Note;
  const preloadNote = state.noteData && state.noteData.normalNotePreloadData;
  if (isNonEmptyXhsNote(preloadNote)) return preloadNote;
  return null;
}

function findLiveVideoUrl(item) {
  if (item && item.stream && typeof item.stream === 'object') {
    const pick = (arr) => (Array.isArray(arr) && arr.length ? arr[0].masterUrl || arr[0].url : null);
    const direct = pick(item.stream.h264) || pick(item.stream.h265) || pick(item.stream.h266) || pick(item.stream.av1);
    if (direct) return toHttpsUrl(decodeEntities(direct));
  }
  const strings = collectStrings(item);
  for (let i = 0; i < strings.length; i++) {
    const s = strings[i];
    const m = s.match(/https?:\/\/[^\s"'\\]+sns-video[^\s"'\\]*\.mp4[^\s"'\\]*/);
    if (m) return toHttpsUrl(decodeEntities(m[0]));
    const m2 = s.match(/https?:\/\/sns-video-v\d+\.xhscdn\.com\/[^\s"'\\]+/);
    if (m2) return toHttpsUrl(decodeEntities(m2[0]));
  }
  return null;
}

function normalizeXhsImage(item, index) {
  const raw =
    item.urlDefault || item.url || item.urlPre || (item.infoList && item.infoList[0] && item.infoList[0].url) || '';
  const url = toHttpsUrl(decodeEntities(raw));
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

/** 纯函数：从 __INITIAL_STATE__ 里取出笔记基础数据（不含高清原图探测，供单测用）。 */
function extractXhsNote(state, noteId, sourceUrl) {
  const note = pickNoteFromState(state, noteId);
  if (!note) return null;
  const user = note.user || {};
  const images = (Array.isArray(note.imageList) ? note.imageList : []).map((it, i) =>
    normalizeXhsImage(it, i)
  );
  let video = null;
  const stream = note.video && note.video.media && note.video.media.stream;
  const pickStream = (arr) => (Array.isArray(arr) && arr.length ? arr[0].masterUrl || arr[0].url : null);
  let vUrl = stream ? pickStream(stream.h264) || pickStream(stream.h265) || pickStream(stream.h266) || pickStream(stream.av1) : null;
  if (!vUrl && note.video) {
    if (typeof note.video.url === 'string' && note.video.url) vUrl = note.video.url;
    else if (note.video.consumer && note.video.consumer.originVideoKey) {
      vUrl = 'https://sns-video-bd.xhscdn.com/' + String(note.video.consumer.originVideoKey).replace(/^\/+/, '');
    }
  }
  if (vUrl) {
    video = { url: toHttpsUrl(decodeEntities(vUrl)), coverUrl: images[0] ? images[0].url : null };
  }
  const cover =
    (note.cover && (note.cover.urlDefault || note.cover.url)) ||
    (images[0] ? images[0].originalUrl || images[0].url : null);
  return {
    ok: true,
    platform: 'xiaohongshu',
    noteType: video ? 'video' : 'image',
    noteId: noteId || note.noteId || note.id || '',
    sourceUrl: sourceUrl || '',
    title: note.title || '',
    author: {
      name: user.nickname || user.nickName || '',
      avatar: toHttpsUrl(decodeEntities(user.avatar || user.avatarUrl || '')),
      id: user.userId || user.id || '',
    },
    body: note.desc || '',
    tags: (Array.isArray(note.tagList) ? note.tagList : [])
      .map((t) => t.name || t.tagName || '')
      .filter(Boolean),
    coverUrl: cover ? toHttpsUrl(decodeEntities(cover)) : null,
    images,
    video,
    audioUrl: null,
    audioNote: video
      ? '音频在视频里，请直接下载视频。'
      : null,
  };
}

async function fetchXhsPage(url, webId) {
  try {
    const r = await getText(url, 'https://www.xiaohongshu.com/', undefined, xhsHeaders('https://www.xiaohongshu.com/', webId));
    return { status: r.status, html: r.status === 200 ? r.text : r.text, finalUrl: r.finalUrl || null };
  } catch (e) {
    return { status: 0, html: '', finalUrl: null, error: e.message };
  }
}

/** 小红书 feed API 兜底：页面 HTML 拿不到笔记数据时，直接问数据接口。
 *  POST https://edith.xiaohongshu.com/api/sns/web/v1/feed { source_note_id }
 *  成功时 data.items[0].note 就是笔记对象（和 noteDetailMap 里的一致）。
 *  机房 IP 下常回 406（需签名/风控），手机真实网络下可能通；拿不到就返回 null。 */
async function fetchXhsNoteViaFeed(noteId, webId) {
  if (!noteId) return null;
  try {
    const res = await postJson(
      'https://edith.xiaohongshu.com/api/sns/web/v1/feed',
      { source_note_id: noteId, image_formats: ['jpg', 'webp', 'avif'] },
      12000,
      {
        'User-Agent': MOBILE_UA,
        Referer: 'https://www.xiaohongshu.com/',
        Origin: 'https://www.xiaohongshu.com',
        Accept: 'application/json, text/plain, */*',
        Cookie: 'webId=' + (webId || makeWebId()),
      }
    );
    const items = res && res.data && res.data.data && res.data.data.items;
    const first = Array.isArray(items) && items[0];
    const note = first && (first.note || first);
    if (note && (note.note_id || note.id)) return note;
    return null;
  } catch (e) {
    return null;
  }
}

function queryParam(url, name) {
  const m = String(url || '').match(new RegExp('[?&]' + name + '=([^&#]*)'));
  return m ? decodeURIComponent(m[1]) : '';
}

async function parseXiaohongshu(inputUrl) {
  // 同一次解析共用一个 webId（设备标识），让服务器认作同一台设备。
  const webId = makeWebId();
  // 1) 直接请求输入链接：短链（xhslink.cn）会在请求层跟随跳转到最终笔记页。
  const first = await fetchXhsPage(inputUrl, webId);
  let html = first.status === 200 ? first.html : '';
  let state = html
    ? extractBalancedJson(html, '__INITIAL_STATE__') ||
      extractBalancedJson(html, '__INITIAL_SSR_STATE__')
    : null;
  const noteId =
    extractNoteIdFromHtml(html) ||
    (first.finalUrl ? extractNoteIdFromUrl(first.finalUrl) : null) ||
    extractNoteIdFromUrl(inputUrl);
  // 状态里有没有这篇笔记的数据（noteDetailMap）。机房 IP 常拿到“只有壳、没有笔记数据”
  // 的页：__INITIAL_STATE__ 在，但 noteDetailMap 缺失——这种情况也要换地址重试，
  // 不能只认“有状态就算成功”（2026-12-03 黄仁勋笔记实测：200 + 有壳 + 无数据）。
  const stateHasNote = (s, id) => !!pickNoteFromState(s, id);

  // 2) 没读到状态、或状态里没有这篇笔记时，用 noteId 换几个地址再试一次
  // （404 / 空壳页 / 有壳无数据都算失败，继续试）。
  if ((!state || !stateHasNote(state, noteId)) && noteId) {
    const token = queryParam(first.finalUrl, 'xsec_token') || queryParam(inputUrl, 'xsec_token');
    const source = queryParam(first.finalUrl, 'xsec_source') || queryParam(inputUrl, 'xsec_source');
    const qs = token
      ? '?xsec_token=' + encodeURIComponent(token) +
        (source ? '&xsec_source=' + encodeURIComponent(source) : '')
      : '';
    const attempts = [
      'https://www.xiaohongshu.com/explore/' + noteId + qs,
      'https://www.xiaohongshu.com/discovery/item/' + noteId + qs,
      'https://www.rednote.com/explore/' + noteId + qs,
      'https://www.rednote.com/discovery/item/' + noteId + qs,
    ];
    for (let i = 0; i < attempts.length; i++) {
      if (attempts[i] === inputUrl) continue;
      await sleep(600);
      const p = await fetchXhsPage(attempts[i], webId);
      if (p.status === 200 && p.html && p.html.length >= 2000) {
        const s =
          extractBalancedJson(p.html, '__INITIAL_STATE__') ||
          extractBalancedJson(p.html, '__INITIAL_SSR_STATE__');
        // 只接受带这篇笔记数据的状态；又一个“有壳无数据”的页不算成功，继续试下一个。
        if (s && stateHasNote(s, noteId)) {
          state = s;
          html = p.html;
          break;
        }
      }
    }
  }

  if (!state) {
    // 3) 页面通道没拿到数据时，改走 feed 数据接口（页面 JS 背后调的就是它）。
    //    接口常因签名/风控回 406，拿不到就如实报失败，不编数据。
    const feedNote = await fetchXhsNoteViaFeed(noteId, webId);
    if (feedNote) {
      state = { note: { noteDetailMap: { [noteId]: { note: feedNote } } } };
    } else {
      return {
        ok: false,
        errorCode: 'note_unavailable',
        error:
          '小红书没打开这篇笔记：可能已删除、私密、链接过期或被拦截。换个网络或稍后再试。',
      };
    }
  }
  let base = extractXhsNote(state, noteId, inputUrl);
  if (!base && noteId) {
    // 状态里没有这篇笔记时，也试一次 feed 接口。
    const feedNote = await fetchXhsNoteViaFeed(noteId, webId);
    if (feedNote) {
      base = extractXhsNote({ note: { noteDetailMap: { [noteId]: { note: feedNote } } } }, noteId, inputUrl);
    }
  }
  if (!base) {
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: '没读到这篇笔记，可能是已删除、私密或链接已过期。',
    };
  }

  // 逐张探测高清原图（3 路并行，分批，超过总预算时间提前停止避免拖垮整次请求）
  const images = base.images;
  const probeStart = Date.now();
  for (let i = 0; i < images.length; i += 3) {
    if (Date.now() - probeStart > PROBE_BUDGET_MS) break;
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
  if (images[0] && images[0].originalUrl && base.coverUrl === images[0].url) {
    base.coverUrl = images[0].originalUrl;
  }
  return base;
}

// ---------- 抖音 ----------

function normalizeDouyinUrl(u) {
  return String(u).replace('/playwm/', '/play/');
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
  return 'https://aweme.snssdk.com/aweme/v1/play/?video_id=' + encodeURIComponent(uri);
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
  const coverList =
    (video.cover && video.cover.url_list) ||
    (video.dynamic_cover && video.dynamic_cover.url_list) ||
    [];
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
    authorAvatar:
      author.avatar_thumb && author.avatar_thumb.url_list
        ? decodeEntities(author.avatar_thumb.url_list[0] || '')
        : '',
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
      for (let i = 0; i < o.length; i++) {
        const r = walk(o[i]);
        if (r) return r;
      }
      return null;
    }
    const list = o.item_list;
    if (Array.isArray(list) && list.length) {
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        if (!it || typeof it !== 'object') continue;
        if (String(it.aweme_id || it.id || '') === String(awemeId)) return it;
        if (!fallback && (Array.isArray(it.images) || typeof it.desc === 'string')) fallback = it;
      }
    }
    const values = Object.values(o);
    for (let i = 0; i < values.length; i++) {
      const r = walk(values[i]);
      if (r) return r;
    }
    return null;
  };
  return walk(data) || fallback;
}

/** 纯函数：从 _ROUTER_DATA 解析图文或视频帖（作者、文案、标签、图片/视频列表）。 */
function parseDouyinNoteData(data, awemeId, resolved) {
  const first = findNoteItem(data, awemeId);
  if (!first) return null;
  const n = awemeFromDetail(first);
  if (!n) return null;
  // 火山版等落地页 _ROUTER_DATA 可能只带 video.play_addr 占位却没有视频直链：
  // 返回 null 让调用方继续走视频路径（RENDER_DATA / videoInfoRes / ttwid），避免短路成纯文案。
  if (!n.images.length && first.video && first.video.play_addr && !n.videoUrl) return null;
  if (!n.images.length && !n.videoUrl && !n.desc) return null;
  return finishDouyin(n, awemeId, resolved);
}

/** 纯函数：从 RENDER_DATA / __INIT_PROPS__ 解析视频帖。 */
function parseDouyinVideoData(data, awemeId, resolved) {
  const detail = deepFind(data, (o) => o && o.aweme_detail && typeof o.aweme_detail === 'object');
  let found = detail ? detail.aweme_detail : deepFind(data, (o) => o && o.play_addr && o.author);
  // videoInfoRes 是 item_list 形态：条目直接挂 video.play_addr，没有 aweme_detail 键，
  // 上面的 deepFind 找不到；用 findNoteItem 按 aweme_id 找
  // （2026-12-03 火山版视频实测：干净分享页 videoInfoRes 里只有 item_list，没有 aweme_detail）。
  if (!found && awemeId) {
    const item = findNoteItem(data, awemeId);
    if (item && item.video && item.video.play_addr) found = item;
  }
  if (!found) return null;
  const n = awemeFromDetail(found);
  if (!n.videoUrl && !(n.images && n.images.length)) return null;
  return finishDouyin(n, awemeId, resolved);
}

function extractAwemeIdFromHtml(html) {
  if (!html) return null;
  let m = html.match(/"aweme_id"\s*:\s*"(\d+)"/) || html.match(/"aweme_id"\s*:\s*(\d+)/);
  if (m) return m[1];
  m = html.match(/\/(?:video|note)\/(\d+)/);
  if (m) return m[1];
  m = html.match(/aweme_id=(\d+)/);
  if (m) return m[1];
  return null;
}

function extractAwemeIdFromUrl(url) {
  const m = String(url || '').match(/\/(?:video|note)\/(\d+)/);
  return m ? m[1] : null;
}

// ---------- 抖音 ttwid ----------
// 2026-12-01 沙箱实测（呆呆颠图文 https://v.douyin.com/P8U6fPHgRn8/，aweme_id
// 7712788265308584522）：裸抓短链 200、75KB，_ROUTER_DATA 在但 videoInfoRes 出现 0 次；
// 带 ttwid cookie 抓干净分享页 https://www.iesdouyin.com/share/note/<id>/ 200、133KB，
// videoInfoRes 在，作者、文案、图片 url_list 全在。短链跳转落地的带跟踪参数地址即使带
// cookie 也拿不到 videoInfoRes，所以必须先由短链拿到 aweme_id 和类型，再抓干净地址。
// 详情接口（aweme/v1/web/aweme/detail）要 a_bogus 签名，不实现签名；ttwid + 分享页
// SSR 这条路不需要签名，详情接口只保留作最后兜底。
// 注意：postJson 丢响应头，拿不到 Set-Cookie，所以注册处直接用注入的 request 拿响应。
// 另注意：transport 的响应里，服务器返回的 cookie 在 res.cookies（字符串数组；
// 小程序里基础库 2.10.0+ 才有），res.header 里未必有 Set-Cookie——2026-12-02
// 模拟器上注册后仍 403，就是因为代码只读了 res.header。两处都要读，cookies 优先。

const TTWID_REGISTER_URL = 'https://ttwid.bytedance.com/ttwid/union/register/';
const TTWID_STORAGE_KEY = 'super_download_douyin_ttwid';
const TTWID_TTL_MS = 180 * 24 * 3600 * 1000;

/** ttwid 格式：1|<20-64 位随机>|<unix 时间戳>|<sha256>。 */
function isValidTtwid(value) {
  return typeof value === 'string' && /^1\|[^|]{20,64}\|\d+\|[0-9a-fA-F]{64}$/.test(value);
}

/**
 * 纯函数：从一条 Set-Cookie 值里取出 ttwid 并 URL-decode。
 * Set-Cookie 形如：ttwid=1%7C...%7C...%7C...; Max-Age=31536000; Path=/; ...
 * 找不到、解码失败或格式不对都返回 null，不编一个假 token。
 */
function parseTtwidFromSetCookie(setCookie) {
  const list = Array.isArray(setCookie) ? setCookie : [setCookie];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (typeof s !== 'string') continue;
    const m = s.match(/(?:^|[;,]\s*)ttwid=([^;,\s]+)/);
    if (!m) continue;
    let value = m[1];
    try {
      value = decodeURIComponent(value);
    } catch (e) {
      // 解码失败就用原值再校验一次，校验不过就返回 null。
    }
    if (isValidTtwid(value)) return value;
  }
  return null;
}

/** 从 transport 响应头对象里取 ttwid（Set-Cookie 可能是字符串或数组，键名大小写不定）。 */
function extractTtwidFromHeaders(headers) {
  const h = headers || {};
  const raw = h['Set-Cookie'] || h['set-cookie'] || h['SET-COOKIE'];
  if (raw === undefined) return null;
  return parseTtwidFromSetCookie(raw);
}

/**
 * 从一次 transport 完整响应里取 ttwid：先读 res.cookies（字符串数组），
 * 没有再读 res.header 里的 Set-Cookie。两处都没有返回 null，不编一个假 token。
 */
function extractTtwidFromResponse(res) {
  const r = res || {};
  if (Array.isArray(r.cookies) && r.cookies.length) {
    const v = parseTtwidFromSetCookie(r.cookies);
    if (v) return v;
  }
  return extractTtwidFromHeaders(r.header || {});
}

const ttwidCache = createTokenCache({
  key: TTWID_STORAGE_KEY,
  ttlMs: TTWID_TTL_MS,
  isValid: isValidTtwid,
  register: async () => {
    let res;
    try {
      res = await request({
        url: TTWID_REGISTER_URL,
        method: 'POST',
        header: { 'Content-Type': 'application/json' },
        data: {
          region: 'cn',
          aid: 1768,
          needFid: false,
          service: 'www.douyin.com',
          migrate_info: { ticket: '', source: 'node' },
          cbUrlProtocol: 'https',
          union: true,
        },
        dataType: 'json',
        timeout: 15000,
      });
    } catch (e) {
      return null;
    }
    if (!res || res.statusCode !== 200) return null;
    if (!res.data || res.data.status_code !== 0) return null;
    return extractTtwidFromResponse(res);
  },
});

const registerDouyinTtwid = () => ttwidCache.register();
const getDouyinTtwid = (forceRefresh) => ttwidCache.get(forceRefresh);
const clearDouyinTtwidCache = () => ttwidCache.clear();

/** 干净分享页地址：note 用 /share/note/<id>/，video 用 /share/video/<id>/。 */
function douyinShareUrl(awemeId, kind) {
  return 'https://www.iesdouyin.com/share/' + (kind === 'video' ? 'video' : 'note') + '/' + awemeId + '/';
}

/**
 * 判断作品是图文（note）还是视频（video），决定抓哪个干净地址。
 * 依次看：输入链接里的 /note/ 或 /video/、页面里的 /share/note/ 或 /share/video/、
 * _ROUTER_DATA 里匹配到的条目（有 images 就是图文，有 video.play_addr 就是视频）、
 * RENDER_DATA 里的 aweme_detail。都看不出来返回 null，调用方默认按 note 抓。
 */
function detectDouyinShareKind(inputUrl, html, awemeId, routerData, renderData) {
  const url = String(inputUrl || '');
  if (/\/note\//.test(url)) return 'note';
  if (/\/video\//.test(url)) return 'video';
  const h = String(html || '');
  if (h.indexOf('/share/note/') !== -1) return 'note';
  if (h.indexOf('/share/video/') !== -1) return 'video';
  if (routerData) {
    const item = findNoteItem(routerData, awemeId);
    if (item) {
      if (Array.isArray(item.images) && item.images.length) return 'note';
      if (item.video && item.video.play_addr) return 'video';
    }
  }
  if (renderData) {
    const detail = deepFind(renderData, (o) => o && o.aweme_detail && typeof o.aweme_detail === 'object');
    const found = detail ? detail.aweme_detail : deepFind(renderData, (o) => o && o.play_addr && o.author);
    if (found) {
      if (Array.isArray(found.images) && found.images.length) return 'note';
      if (found.video && found.video.play_addr) return 'video';
    }
  }
  if (/\/note\//.test(h)) return 'note';
  if (/\/video\//.test(h)) return 'video';
  return null;
}

/** 纯函数：从一份分享页 HTML 里试着解析出作品（_ROUTER_DATA / RENDER_DATA / videoInfoRes）。 */
function tryParseDouyinPageHtml(html, awemeId, resolved) {
  if (!html) return null;
  const routerData = extractBalancedJson(html, '_ROUTER_DATA');
  if (routerData) {
    const n = parseDouyinNoteData(routerData, awemeId, resolved);
    if (n) return n;
  }
  const renderData =
    extractBalancedJson(html, 'RENDER_DATA') || extractBalancedJson(html, '__INIT_PROPS__');
  if (renderData) {
    const n = parseDouyinVideoData(renderData, awemeId, resolved);
    if (n) return n;
  }
  // 干净分享页上 videoInfoRes 单独成段时也试一次（结构未知，复用上面两种解析）。
  const videoInfo = extractBalancedJson(html, 'videoInfoRes');
  if (videoInfo) {
    const n1 = parseDouyinNoteData(videoInfo, awemeId, resolved);
    if (n1) return n1;
    const n2 = parseDouyinVideoData(videoInfo, awemeId, resolved);
    if (n2) return n2;
  }
  return null;
}

/** 带 ttwid Cookie 抓一次干净分享页，拿到数据就返回解析结果，否则返回 null。 */
async function fetchDouyinSharePage(awemeId, kind, ttwid, resolved) {
  const url = douyinShareUrl(awemeId, kind);
  const headers = defaultHeaders('https://www.douyin.com/');
  // 注意：微信可能改写 / 忽略 Cookie 请求头，以真机实际发出的为准。
  headers.Cookie = 'ttwid=' + ttwid;
  try {
    const r = await getText(url, 'https://www.douyin.com/', FETCH_TIMEOUT_MS, headers);
    if (r.status !== 200) return null;
    return tryParseDouyinPageHtml(r.text, awemeId, resolved);
  } catch (e) {
    return null;
  }
}

// ---------- 抖音评论 ----------
// 2026-12-25 实测：网页版评论接口 aweme/v1/web/comment/list/ 只检查带没带
// a_bogus 参数、不校验对错，带上现有 ttwid 注册机制拿到的 cookie + 占位
// a_bogus 就能分页（has_more / cursor / total 都有），不用登录、不用 msToken；
// 缺 ttwid 或缺 a_bogus 都返回空 body。视频 7712476279149537481 翻到底
// 208 条一级（total 542，含楼中楼回复与折叠），图文 7712788265308584522
// 得 504 条（total 1050）——大评论区一级评论约 500 条封顶，这是接口上限。
// 楼中楼回复内容（comment/list/reply/）要真签名，拉不到，只给回复条数。

const DOUYIN_COMMENT_COUNT = 50;

/** 纯函数：把接口一条原始评论收成前端要的形状，字段缺失给空值不编造。 */
function normalizeDouyinComment(c) {
  if (!c || typeof c !== 'object') return null;
  const user = c.user && typeof c.user === 'object' ? c.user : {};
  const avatarList =
    user.avatar_thumb && Array.isArray(user.avatar_thumb.url_list)
      ? user.avatar_thumb.url_list
      : [];
  const images = (Array.isArray(c.image_list) ? c.image_list : [])
    .map((im) => {
      if (!im || typeof im !== 'object') return null;
      const lists = [
        im.url_list,
        im.origin_url && im.origin_url.url_list,
        im.crop_url && im.crop_url.url_list,
        im.thumb_url && im.thumb_url.url_list,
      ];
      for (let i = 0; i < lists.length; i++) {
        if (Array.isArray(lists[i]) && lists[i][0]) {
          return {
            url: decodeEntities(lists[i][0]),
            width: im.width || null,
            height: im.height || null,
          };
        }
      }
      return null;
    })
    .filter(Boolean);
  return {
    cid: String(c.cid || ''),
    text: typeof c.text === 'string' ? c.text : '',
    createTime: Number(c.create_time) || null,
    diggCount: Number(c.digg_count) || 0,
    replyCount: Number(c.reply_comment_total) || 0,
    ipLabel: typeof c.ip_label === 'string' ? c.ip_label : '',
    author: {
      name: user.nickname || '',
      avatar: avatarList[0] ? decodeEntities(avatarList[0]) : '',
      uniqueId: user.unique_id || '',
    },
    images,
  };
}

/**
 * 纯函数：解析评论接口返回。空 body（字符串/空）、status_code 非 0、
 * comments 不是数组都返回 null，调用方如实报错，不假成功。
 */
function parseDouyinCommentsData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (data.status_code !== undefined && data.status_code !== 0) return null;
  if (!Array.isArray(data.comments)) return null;
  return {
    comments: data.comments.map(normalizeDouyinComment).filter(Boolean),
    hasMore: !!data.has_more,
    cursor: Number(data.cursor) || 0,
    total: Number(data.total) || 0,
  };
}

/**
 * 拉一页抖音一级评论。awemeId 纯数字、cursor 非负整数才发请求；
 * ttwid 走现有注册/缓存，空 body 时重注册一个再试一次（与分享页同口径）。
 * 返回 { ok:true, awemeId, comments, hasMore, cursor, total }
 * 或 { ok:false, errorCode:'bad_params'|'comments_unavailable', error }。
 */
async function fetchDouyinComments(awemeId, cursor) {
  const id = String(awemeId === undefined || awemeId === null ? '' : awemeId).trim();
  const cur = cursor === undefined || cursor === null || cursor === '' ? 0 : Number(cursor);
  if (!/^\d+$/.test(id) || !Number.isInteger(cur) || cur < 0) {
    return {
      ok: false,
      errorCode: 'bad_params',
      error: '评论参数不对：作品 ID 要是纯数字，cursor 要是非负整数。',
    };
  }
  const url =
    'https://www.douyin.com/aweme/v1/web/comment/list/' +
    '?device_platform=webapp&aid=6383&channel=channel_pc_web' +
    '&aweme_id=' + id +
    '&cursor=' + cur +
    '&count=' + DOUYIN_COMMENT_COUNT +
    '&item_type=0&a_bogus=AAAA';
  const tryOnce = async (ttwid) => {
    if (!ttwid) return null;
    try {
      const r = await getJson(url, {
        'User-Agent': DESKTOP_UA,
        Referer: 'https://www.douyin.com/video/' + id,
        'Accept-Language': 'zh-CN,zh;q=0.9',
        Accept: 'application/json, text/plain, */*',
        Cookie: 'ttwid=' + ttwid,
      });
      if (r.status !== 200) return null;
      return parseDouyinCommentsData(r.data);
    } catch (e) {
      return null;
    }
  };
  let page = await tryOnce(await getDouyinTtwid(false));
  if (!page) {
    // 空 body 多半是 ttwid 失效：重注册一个再试，仍空就如实报错。
    page = await tryOnce(await getDouyinTtwid(true));
  }
  if (!page) {
    return {
      ok: false,
      errorCode: 'comments_unavailable',
      error: '抖音评论没拉到（接口返回空，可能是被拦截），稍后再试一次。',
    };
  }
  return {
    ok: true,
    awemeId: id,
    comments: page.comments,
    hasMore: page.hasMore,
    cursor: page.cursor,
    total: page.total,
  };
}

async function parseDouyin(inputUrl) {
  // 直接请求输入链接：短链会在请求层跟随跳转，返回最终页面 HTML。
  // 把每一步的状态码都记下来：以前失败都只回一句笼统的“没能读到”，
  // 真机上到底是短链 403、空壳页还是详情接口 403，根本分不出来，
  // 才要她再去翻网络面板。记下来后，报错里直接写明是哪一步、回了什么。
  let html = '';
  let firstStatus = null;
  let firstError = '';
  let firstFinalUrl = null;
  try {
    const r = await getText(inputUrl, 'https://www.douyin.com/', FETCH_TIMEOUT_MS);
    firstStatus = r.status;
    firstFinalUrl = r.finalUrl || null;
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
    firstError = (e && e.message) || '请求失败';
  }
  const awemeId =
    extractAwemeIdFromHtml(html) ||
    (firstFinalUrl ? extractAwemeIdFromUrl(firstFinalUrl) : null) ||
    extractAwemeIdFromUrl(inputUrl);

  let routerData = null;
  let renderData = null;
  if (html && html.length > 2000) {
    // 图文帖：_ROUTER_DATA；视频帖：RENDER_DATA / __INIT_PROPS__；干净分享页上
    // videoInfoRes 单独成段时也试一次。三种都试，哪个有数据算哪个。
    const n = tryParseDouyinPageHtml(html, awemeId, inputUrl);
    if (n) return n;
    routerData = extractBalancedJson(html, '_ROUTER_DATA');
    renderData =
      extractBalancedJson(html, 'RENDER_DATA') || extractBalancedJson(html, '__INIT_PROPS__');
  }

  // 干净分享页（ttwid + Cookie）：短链那步只回空壳页时走这里。先由短链拿到
  // aweme_id 和类型，再抓 https://www.iesdouyin.com/share/note/<id>/ 或
  // /share/video/<id>/。取不到数据时重注册一个 ttwid 再试一次；注册失败
  // （getDouyinTtwid 返回 null）就跳过这步，如实走下面的详情接口和分步报错。
  if (awemeId) {
    const kind = detectDouyinShareKind(inputUrl, html, awemeId, routerData, renderData) || 'note';
    const ttwid = await getDouyinTtwid(false);
    if (ttwid) {
      const hit = await fetchDouyinSharePage(awemeId, kind, ttwid, inputUrl);
      if (hit) return hit;
      const fresh = await getDouyinTtwid(true);
      if (fresh && fresh !== ttwid) {
        const hit2 = await fetchDouyinSharePage(awemeId, kind, fresh, inputUrl);
        if (hit2) return hit2;
      }
    }
  }

  // 再试官方详情接口（需要 aweme_id；要 a_bogus 签名，不实现签名，只作最后兜底）
  let detailStatus = null;
  if (awemeId) {
    try {
      const msToken = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      const r = await getJson(
        'https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=' + awemeId + '&msToken=' + msToken,
        {
          'User-Agent': DESKTOP_UA,
          Referer: 'https://www.douyin.com/video/' + awemeId,
          'Accept-Language': 'zh-CN,zh;q=0.9',
          Accept: 'application/json, text/plain, */*',
        }
      );
      detailStatus = r.status;
      if (r.status === 200 && r.data && r.data.aweme_detail) {
        const n = awemeFromDetail(r.data.aweme_detail);
        if (n.videoUrl || (n.images && n.images.length)) return finishDouyin(n, awemeId, inputUrl);
      }
    } catch (e) {
      // 详情接口失败也如实走到底部的分步报错，不在这里编内容。
    }
  }

  // 分步报错：哪一步回了什么就写什么，不再只给一句笼统的“没能读到”。
  // 空壳页 + 没拿到作品 ID 的老情况保持 note_unavailable，不动已有单测的预期。
  if (firstStatus === 403) {
    return {
      ok: false,
      errorCode: 'douyin_shortlink_403',
      error:
        '抖音短链那步直接回了 403，手机直连被抖音拦了' +
        (awemeId ? '，带 ttwid 的分享页和详情接口也没拿到数据' : '，还没走到详情接口那步') +
        '。换个网络或稍后再试；如果一直这样，把报错发我，我再改请求方式。',
    };
  }
  if (firstStatus !== null && firstStatus !== 200) {
    return {
      ok: false,
      errorCode: 'douyin_shortlink_http',
      error:
        '抖音短链那步回了 ' +
        firstStatus +
        (detailStatus !== null ? '，详情接口那步也没拿到数据' : '，还没走到详情接口那步') +
        '。换个网络或稍后再试。',
    };
  }
  if (firstStatus === null && firstError) {
    return {
      ok: false,
      errorCode: 'douyin_shortlink_fail',
      error:
        '抖音短链那步请求没发出去（' +
        firstError +
        '），还没走到详情接口那步。' +
        (platform === 'miniprogram'
          ? '如果是域名不在白名单里，先在小程序后台把域名加上。'
          : '换个网络或稍后再试。'),
    };
  }
  if (detailStatus === 403) {
    return {
      ok: false,
      errorCode: 'douyin_detail_403',
      error: '短链只回了 ' + html.length + ' 字的空壳页，详情接口那步又回了 403：抖音把两条路都拦了。换个网络或稍后再试。',
    };
  }
  if (detailStatus !== null && detailStatus !== 200) {
    return {
      ok: false,
      errorCode: 'douyin_detail_http',
      error: '短链只回了 ' + html.length + ' 字的空壳页，详情接口那步回了 ' + detailStatus + '。换个网络或稍后再试。',
    };
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error:
      '抖音没读到这条作品（短链回了 ' +
      html.length +
      ' 字的页面' +
      (awemeId ? '，详情接口也没给数据' : '，也没从链接里拿到作品 ID 去调详情接口') +
      '），链接可能失效或被拦截。换个网络或稍后再试。',
  };
}

function finishDouyin(n, awemeId, resolved) {
  // 图文帖：有图片列表就是图文，帖子自带的幻灯片视频地址不用，避免误标成视频。
  const isImage = Array.isArray(n.images) && n.images.length > 0;
  return {
    ok: true,
    platform: 'douyin',
    noteType: isImage ? 'image' : 'video',
    noteId: awemeId || '',
    sourceUrl: resolved || '',
    title: (n.desc || '').slice(0, 60),
    author: { name: n.authorName, avatar: n.authorAvatar, id: n.authorId },
    body: n.desc,
    tags: (n.desc.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: n.coverUrl || (isImage ? n.images[0].url : null),
    images: isImage ? n.images : [],
    video: !isImage && n.videoUrl ? { url: n.videoUrl, coverUrl: n.coverUrl } : null,
    audioUrl: n.audioUrl,
    audioNote: n.audioUrl ? null : '音乐在视频文件里。',
  };
}

// ---------- 快手 ----------

/**
 * 快手接法（2026-12-01 沙箱实测，公开作品；与独立站 api/parse.js 同步）：
 * - 分享短链 https://v.kuaishou.com/xxxxx 302 跳转到移动分享页
 *   https://<子域>.m.chenzhongtech.com/fw/photo/<id>（长视频是 /fw/long-video/<id>）；
 *   /f/ 长链跳转到 www.kuaishou.com/short-video/<id>；快手极速版链接最终也指向同一作品页。
 * - 作品数据在移动分享页 m.gifshow.com/fw/photo/<id> 的内嵌 JSON 里（实测约 166KB）：
 *   mainMvUrls[0].url 是无水印 mp4 直链，caption 是文案，userName 是作者，
 *   coverUrls[0].url 是封面，audioUrls[0].url 是背景音乐 m4a，photoType 区分视频/图集。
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
  return hostMatches(u, PLATFORM_HOSTS.kuaishou) || /\/fw\/(photo|long-video)\//.test(u);
}

function extractKuaishouIdFromUrl(url) {
  const m = String(url || '').match(KUAISHOU_ID_RE);
  return m ? m[1] : null;
}

/** 从分享页 HTML 里再找作品 id（短链跳转后的页面里一般有 fw/photo/<id> 或 clientCacheKey）。 */
function extractKuaishouIdFromHtml(html) {
  if (!html) return null;
  const s = String(html);
  let m = s.match(/(?:short-video|fw\/photo|fw\/long-video|long-video|photo)\/([A-Za-z0-9]+)/);
  if (m) return m[1];
  m = s.match(/clientCacheKey=([A-Za-z0-9]+)_/);
  if (m) return m[1];
  m = s.match(/photoId=([A-Za-z0-9]+)/);
  if (m) return m[1];
  return null;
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
  } catch (e) {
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

function ksEmptyResult() {
  return {
    blocked: false, found: false, videoUrl: null, caption: '', authorName: '',
    authorAvatar: '', authorId: '', coverUrl: null, audioUrl: null, photoType: '',
    images: [], imageNote: null, noMediaReason: null,
  };
}

/**
 * 纯函数：从移动分享页 HTML 里提取快手作品数据（与独立站 extractKuaishouData 同步）。
 * 返回 { blocked, found, videoUrl, caption, authorName, authorAvatar, authorId,
 *   coverUrl, audioUrl, photoType, images, imageNote, noMediaReason }。
 * found 为 false 时看 blocked（反爬页）与 noMediaReason（'images_unsupported' =
 * 有文案但无视频无图片，大概率是图集）。
 */
function extractKuaishouData(html) {
  if (!html) return ksEmptyResult();
  if (isKuaishouBlockedPage(html)) return Object.assign(ksEmptyResult(), { blocked: true });
  const candidates = [html, unescapeEmbeddedText(html)];
  let albumCandidate = null;
  for (let ci = 0; ci < candidates.length; ci++) {
    const text = candidates[ci];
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
      return Object.assign(ksEmptyResult(), {
        found: true, videoUrl, caption, authorName, authorAvatar,
        authorId, coverUrl, audioUrl, photoType, images: [],
      });
    }
    // 无视频：photoType 明确是 VIDEO 却无视频地址时不硬当成图集，留给下一候选/下一地址再试。
    if (/VIDEO/i.test(photoType)) continue;
    // 可能是图集，通用抓取图片。
    const generic = kuaishouGenericImages(text);
    if (generic.length) {
      return Object.assign(ksEmptyResult(), {
        found: true, caption, authorName, authorAvatar, authorId,
        coverUrl: coverUrl || generic[0], audioUrl, photoType,
        images: generic.map((url, i) => ({
          index: i, url, width: null, height: null,
          liveVideoUrl: null, quality: 'preview', originalUrl: null,
        })),
        imageNote: '图集可能不全，缺图请在快手 App 查看原作品。',
      });
    }
    if (caption || authorName) {
      albumCandidate = Object.assign(ksEmptyResult(), {
        caption, authorName, authorAvatar, authorId,
        coverUrl, audioUrl, photoType, noMediaReason: 'images_unsupported',
      });
    }
  }
  return albumCandidate || ksEmptyResult();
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
    audioNote: n.audioUrl ? null : '音乐在视频文件里。',
    imageNote: n.imageNote || null,
  };
}

function kuaishouBlockedResult() {
  return {
    ok: false,
    errorCode: 'blocked',
    error: '快手只返回了反爬验证页：作品仅登录可见，或被拦截。换个网络或稍后再试。',
  };
}

async function parseKuaishou(inputUrl) {
  // 1) 直接请求输入链接：短链会在请求层跟随跳转到移动分享页，直接解析返回的 HTML。
  let html = '';
  let firstFinalUrl = null;
  try {
    const r = await getText(inputUrl, 'https://www.kuaishou.com/');
    if (r.status === 200) html = r.text;
    firstFinalUrl = r.finalUrl || null;
  } catch (e) {
    html = '';
  }
  let data = html ? extractKuaishouData(html) : null;
  if (data && data.blocked) return kuaishouBlockedResult();
  if (data && data.found) {
    return finishKuaishou(data, extractKuaishouIdFromUrl(firstFinalUrl || inputUrl) || extractKuaishouIdFromHtml(html) || '', inputUrl);
  }
  let sawAlbum = !!(data && data.noMediaReason === 'images_unsupported');
  // 2) 用 id 再请求移动分享页 m.gifshow.com/fw/photo/<id>。
  const id = extractKuaishouIdFromUrl(firstFinalUrl || inputUrl) || extractKuaishouIdFromHtml(html);
  if (id) {
    try {
      const r2 = await getText('https://m.gifshow.com/fw/photo/' + id, 'https://www.kuaishou.com/');
      if (r2.status === 200 && r2.text) {
        const d2 = extractKuaishouData(r2.text);
        if (d2.blocked) return kuaishouBlockedResult();
        if (d2.found) return finishKuaishou(d2, id, inputUrl);
        if (d2.noMediaReason === 'images_unsupported') sawAlbum = true;
      }
    } catch (e) {
      // 分享页请求失败也如实走到底部的统一报错，不在这里编内容。
    }
  }
  if (!id) {
    return { ok: false, errorCode: 'bad_link', error: '没找到快手作品 ID，请粘贴 App 里复制的完整分享链接。' };
  }
  if (sawAlbum) {
    return { ok: false, errorCode: 'images_unsupported', error: '该作品图片暂不支持，请确认链接无误后重试。' };
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: '快手没读到这条作品，链接可能失效或被拦截，换个网络或稍后再试。',
  };
}

// ---------- 皮皮虾 ----------
// 皮皮虾（ByteDance 系短视频；与快手同类“取移动分享页、解内嵌 JSON”的做法）：
// - 分享短链 https://h5.pipix.com/s/<code> 302 跳转到 https://h5.pipix.com/ppx/item/<id>
//   （带 app_id 等参数）；直接粘贴长链也可以。作品 id 就是 ppx/item/ 后面的数字。
// - 作品页 HTML 里有一段 URL 编码的 JSON（<script> 内纯文本，以 %7B 开头），
//   decodeURIComponent 后是 { sessionConfig, ppxItemDetail, ... }；
//   主作品在 ppxItemDetail.item：文案在 content（video.text 同值），作者在 author，
//   封面在 cover.url_list[0].url（video.cover_image 同源）。
// - 视频流（2026-12-04 实测，同一 video_id）：主作品的 video 对象里只有
//   video_download 有地址（772×708，definition 4），video_high/mid/low/fallback 全是 null；
//   但同一 video_id 在评论/神评论的 video 对象里有 video_high（588×540，definition 3）。
//   关键区别：video_download 右下角带「皮皮虾 APP」角标水印（烧录进画面，0s 在左上角、
//   5s/15s 在右下角，是移动水印）；video_high 在 0s/5s/15s/30s 四帧里都没有水印，是干净流。
//   所以要优先取 video_high（干净，即使分辨率低一档），video_download 只当兜底。
//   主作品 video 对象里 video_high 常为 null，必须在整段 JSON 里按 video_id 找
//   （评论/神评论里同一 video_id 的 video 对象），不能只读主作品的 video 字段——
//   只读主作品就会误以为只有带水印的 video_download（2026-12-04 的教训）。
// - 图文/纯文字作品（无任何视频流）暂不支持，返回明确原因，不编内容。

function isPipixiaUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.pipixia);
}

function extractPipixiaItemIdFromUrl(url) {
  const m = String(url || '').match(/\/ppx\/item\/(\d+)/);
  return m ? m[1] : '';
}

/** 从作品页 HTML 里解出内嵌的 URL 编码 JSON（ppxItemDetail 所在的那一段）。 */
function extractPipixiaPageJson(html) {
  if (!html) return null;
  const re = /<script[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const body = (m[1] || '').trim();
    if (!body || body.length < 100) continue;
    if (body.slice(0, 3).toLowerCase() !== '%7b') continue;
    let decoded = null;
    try {
      decoded = decodeURIComponent(body);
    } catch (e) {
      continue;
    }
    if (!decoded || decoded.charCodeAt(0) !== 123) continue;
    try {
      const data = JSON.parse(decoded);
      if (data && data.ppxItemDetail && data.ppxItemDetail.item) return data;
    } catch (e) {
      // 不是 JSON，继续找下一段
    }
  }
  return null;
}

/** { url_list: [{ url }] } 取第一条；也兼容直接是字符串。 */
function ppxFirstUrl(obj) {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  const list = obj.url_list;
  if (Array.isArray(list) && list.length && list[0] && typeof list[0].url === 'string') return list[0].url;
  if (typeof obj.url === 'string') return obj.url;
  return '';
}

/**
 * 在整段页面 JSON 里按 video_id 找干净的播放流。
 * 主作品的 video 对象里 video_high 常为 null，但同一 video_id 在评论/神评论的
 * video 对象里往往有 video_high。按干净程度优先：video_high（已验证无水印）>
 * video_mid > video_low > video_fallback（均为播放流，推测干净，未逐个验证）>
 * video_download（带移动水印，只当兜底）。返回 { url, quality }，找不到返回 null。
 */
function findPipixiaVideoUrl(data, videoId) {
  if (!data || typeof data !== 'object' || !videoId) return null;
  const qualities = ['video_high', 'video_mid', 'video_low', 'video_fallback', 'video_download'];
  const found = {};
  const seen = new Set();
  function walk(node) {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) walk(node[i]);
      return;
    }
    // 形如 video 对象：带 video_id 且带若干质量字段。
    if (node.video_id === videoId) {
      for (let i = 0; i < qualities.length; i++) {
        const q = qualities[i];
        if (!found[q]) {
          const u = ppxFirstUrl(node[q]);
          if (u) found[q] = u;
        }
      }
    }
    const keys = Object.keys(node);
    for (let i = 0; i < keys.length; i++) walk(node[keys[i]]);
  }
  walk(data);
  for (let i = 0; i < qualities.length; i++) {
    const q = qualities[i];
    if (found[q]) return { url: found[q], quality: q };
  }
  return null;
}

function ppxEmptyResult() {
  return {
    found: false, videoUrl: null, caption: '', authorName: '',
    authorAvatar: '', authorId: '', coverUrl: null, noMediaReason: null,
  };
}

/** 纯函数：从作品页 HTML 提取皮皮虾作品数据。 */
function extractPipixiaData(html) {
  if (!html) return ppxEmptyResult();
  const data = extractPipixiaPageJson(html);
  if (!data) return ppxEmptyResult();
  const item = data.ppxItemDetail.item;
  if (!item || typeof item !== 'object') return ppxEmptyResult();
  const caption = (typeof item.content === 'string' && item.content)
    || (item.video && typeof item.video.text === 'string' ? item.video.text : '')
    || (item.share && typeof item.share.title === 'string' ? item.share.title : '');
  const author = item.author || {};
  const authorAvatar = ppxFirstUrl(author.avatar) || '';
  const coverUrl = ppxFirstUrl(item.cover) || ppxFirstUrl(item.video && item.video.cover_image) || null;
  const video = item.video || {};
  // 优先取干净的播放流（video_high 已验证无水印）；只在整段 JSON 里都找不到时
  // 才用主作品 video_download（带移动水印）兜底。
  const picked = findPipixiaVideoUrl(data, video.video_id || '');
  const videoUrl = (picked && picked.url) || ppxFirstUrl(video.video_download) || null;
  const videoQuality = (picked && picked.quality) || (videoUrl ? 'video_download' : '');
  if (!videoUrl) {
    // 无视频流：大概率是图文/纯文字作品，暂不支持。
    return Object.assign(ppxEmptyResult(), {
      caption, authorName: author.name || '', authorAvatar,
      authorId: author.id != null ? String(author.id) : '',
      coverUrl, noMediaReason: 'video_unsupported',
    });
  }
  return {
    found: true, videoUrl, videoQuality, caption,
    authorName: author.name || '', authorAvatar,
    authorId: author.id != null ? String(author.id) : '',
    coverUrl, noMediaReason: null,
  };
}

function finishPipixia(n, noteId, resolved) {
  return {
    ok: true,
    platform: 'pipixia',
    noteType: 'video',
    noteId: noteId || '',
    sourceUrl: resolved || '',
    title: (n.caption || '').slice(0, 60),
    author: { name: n.authorName, avatar: n.authorAvatar, id: n.authorId },
    body: n.caption,
    tags: (n.caption.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: n.coverUrl,
    images: [],
    video: n.videoUrl ? { url: n.videoUrl, coverUrl: n.coverUrl } : null,
    audioUrl: null,
    audioNote: '音乐在视频文件里。',
    imageNote: null,
  };
}

async function parsePipixia(inputUrl) {
  // 1) 直接请求输入链接：短链在请求层跟随跳转到作品页，直接解析返回的 HTML。
  let html = '';
  let firstFinalUrl = null;
  try {
    const r = await getText(inputUrl, 'https://h5.pipix.com/');
    if (r.status === 200) html = r.text;
    firstFinalUrl = r.finalUrl || null;
  } catch (e) {
    html = '';
  }
  let data = html ? extractPipixiaData(html) : null;
  if (data && data.found) {
    return finishPipixia(data, extractPipixiaItemIdFromUrl(firstFinalUrl || inputUrl) || '', inputUrl);
  }
  // 2) 用 id 再请求作品页 https://h5.pipix.com/ppx/item/<id>。
  const id = extractPipixiaItemIdFromUrl(firstFinalUrl || inputUrl);
  if (id) {
    try {
      const r2 = await getText('https://h5.pipix.com/ppx/item/' + id, 'https://h5.pipix.com/');
      if (r2.status === 200 && r2.text) {
        const d2 = extractPipixiaData(r2.text);
        if (d2.found) return finishPipixia(d2, id, inputUrl);
        if (d2.noMediaReason === 'video_unsupported') {
          return { ok: false, errorCode: 'video_unsupported', error: '该皮皮虾作品不是视频（图文/文字暂不支持），请换一条视频链接。' };
        }
      }
    } catch (e) {
      // 分享页请求失败也如实走到底部的统一报错，不在这里编内容。
    }
  }
  if (data && data.noMediaReason === 'video_unsupported') {
    return { ok: false, errorCode: 'video_unsupported', error: '该皮皮虾作品不是视频（图文/文字暂不支持），请换一条视频链接。' };
  }
  if (!id) {
    return { ok: false, errorCode: 'bad_link', error: '没找到皮皮虾作品 ID，请粘贴 App 里复制的完整分享链接。' };
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: '皮皮虾没读到这条作品，链接可能失效或被拦截，换个网络或稍后再试。',
  };
}

// ---------- 今日头条 ----------
// 今日头条（ByteDance 系；与皮皮虾同类“取移动分享页、解内嵌 URL 编码 JSON”的做法）：
// - 分享短链 https://m.toutiao.com/is/<code> 302 到 https://m.toutiao.com/video/<gid>/
//   （视频）或 /article/<gid>/（文章）；直接粘贴长链也可以。gid 就是作品 id。
// - 移动页 HTML 里有 <script id="RENDER_DATA" type="application/json">，内容是 URL 编码的
//   JSON（以 %7B 开头），decodeURIComponent 后顶层有 articleInfo：title、videoId、
//   videoDuration、posterUrl、mediaUser（screenName/id/avatarUrl）、playAuthTokenV2。
//   注意：桌面版 www.toutiao.com/article/<id> 返回 72KB 的 JS 反爬壳（_$jsvmprt），
//   没有数据——必须用移动端 m.toutiao.com（默认请求头就是移动 UA）。
// - 视频地址不在页面里，要拿 playAuthTokenV2（base64 的 JSON，含 GetPlayInfoToken，
//   已是预签名的 AWS4 查询串，~24h 有效）去调 GET https://vod.bytedanceapi.com/?<token>，
//   返回 Result.Data.PlayInfoList，每条有 Definition/Format/Codec/Size/Width/Height/
//   MainPlayUrl/BackupPlayUrl/Logo。取 Format=mp4 里 Definition 最高的；Logo 为 "" 表示
//   干净，为 "xigua" 表示带西瓜视频水印（转自西瓜的视频）——要把 Logo 记下来，别假装干净。
// - 2026-12-04 实测（甲亢哥视频 7711944642048148022）：720p MP4（720×720，1,935,735 字节，
//   h264+aac，18.55s），0s/5s/15s 三帧都干净，无平台水印；封面 posterUrl 可直接下载。
// - 图文/纯文章（无 videoId）暂不支持，返回明确原因，不编内容。

function isToutiaoUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.toutiao);
}

function extractToutiaoGidFromUrl(url) {
  const m = String(url || '').match(/\/(?:video|article)\/(\d+)/);
  return m ? m[1] : '';
}

/** 从移动页 HTML 里解出 RENDER_DATA 的 URL 编码 JSON（顶层含 articleInfo 的那一段）。 */
function extractToutiaoPageJson(html) {
  if (!html) return null;
  const re = /<script[^>]*id=["']RENDER_DATA["'][^>]*>([\s\S]*?)<\/script>/i;
  const m = re.exec(html);
  if (!m) return null;
  const body = (m[1] || '').trim();
  if (!body || body.slice(0, 3).toLowerCase() !== '%7b') return null;
  let decoded = null;
  try {
    decoded = decodeURIComponent(body);
  } catch (e) {
    return null;
  }
  if (!decoded || decoded.charCodeAt(0) !== 123) return null;
  try {
    const data = JSON.parse(decoded);
    if (data && data.articleInfo) return data;
  } catch (e) {
    // 不是 JSON
  }
  return null;
}

function toutiaoEmptyResult() {
  return {
    found: false, videoId: null, title: '', caption: '', authorName: '',
    authorAvatar: '', authorId: '', coverUrl: null, playToken: null,
    noMediaReason: null,
  };
}

/** 纯函数：从移动页 HTML 提取今日头条作品数据（不含视频流地址，流地址要另调 vod 接口）。 */
function extractToutiaoData(html) {
  if (!html) return toutiaoEmptyResult();
  const data = extractToutiaoPageJson(html);
  if (!data) return toutiaoEmptyResult();
  const a = data.articleInfo;
  if (!a || typeof a !== 'object') return toutiaoEmptyResult();
  const author = a.mediaUser || {};
  return {
    found: true,
    videoId: typeof a.videoId === 'string' && a.videoId ? a.videoId : null,
    title: typeof a.title === 'string' ? a.title : '',
    caption: typeof a.title === 'string' ? a.title : '',
    authorName: author.screenName || '',
    authorAvatar: typeof author.avatarUrl === 'string' ? author.avatarUrl : '',
    authorId: author.id != null ? String(author.id) : '',
    coverUrl: typeof a.posterUrl === 'string' && a.posterUrl ? a.posterUrl : null,
    playToken: typeof a.playAuthTokenV2 === 'string' && a.playAuthTokenV2 ? a.playAuthTokenV2 : null,
    noMediaReason: null,
  };
}

/** playAuthTokenV2 是 base64 的 JSON，解出里面的 GetPlayInfoToken（已预签名的查询串）。 */
function decodeToutiaoPlayToken(playAuthTokenV2) {
  if (!playAuthTokenV2) return '';
  try {
    const json = Buffer.from(playAuthTokenV2, 'base64').toString('utf8');
    const obj = JSON.parse(json);
    return typeof obj.GetPlayInfoToken === 'string' ? obj.GetPlayInfoToken : '';
  } catch (e) {
    return '';
  }
}

/** 从 PlayInfoList 里取 Format=mp4 中 Definition 最高的（"720p"→720）。返回 {url, logo, definition, width, height, size}。 */
function pickToutiaoBestMp4(playInfoList) {
  if (!Array.isArray(playInfoList)) return null;
  let best = null;
  let bestDef = -1;
  for (let i = 0; i < playInfoList.length; i++) {
    const e = playInfoList[i];
    if (!e || typeof e !== 'object') continue;
    if (String(e.Format || '').toLowerCase() !== 'mp4') continue;
    const def = parseInt(String(e.Definition || '').replace(/[^0-9]/g, ''), 10);
    if (isNaN(def)) continue;
    const url = (typeof e.MainPlayUrl === 'string' && e.MainPlayUrl)
      || (typeof e.BackupPlayUrl === 'string' && e.BackupPlayUrl) || '';
    if (!url) continue;
    if (def > bestDef) {
      bestDef = def;
      best = {
        url,
        logo: typeof e.Logo === 'string' ? e.Logo : '',
        definition: e.Definition || '',
        width: e.Width || 0,
        height: e.Height || 0,
        size: e.Size || 0,
      };
    }
  }
  return best;
}

function finishToutiao(n, noteId, resolved) {
  return {
    ok: true,
    platform: 'toutiao',
    noteType: 'video',
    noteId: noteId || '',
    sourceUrl: resolved || '',
    title: (n.caption || '').slice(0, 60),
    author: { name: n.authorName, avatar: n.authorAvatar, id: n.authorId },
    body: n.caption,
    tags: [],
    coverUrl: n.coverUrl,
    images: [],
    video: n.videoUrl ? { url: n.videoUrl, coverUrl: n.coverUrl, logo: n.videoLogo || '' } : null,
    audioUrl: null,
    audioNote: '音乐在视频文件里。',
    imageNote: null,
  };
}

async function parseToutiao(inputUrl) {
  // 1) 直接请求输入链接：短链在请求层跟随跳转到移动视频/文章页，直接解析返回的 HTML。
  let html = '';
  let firstFinalUrl = null;
  try {
    const r = await getText(inputUrl, 'https://m.toutiao.com/');
    if (r.status === 200) html = r.text;
    firstFinalUrl = r.finalUrl || null;
  } catch (e) {
    html = '';
  }
  let data = html ? extractToutiaoData(html) : null;
  // 2) 没拿到 articleInfo 时，用 gid 再请求一次移动视频页。
  const gid = extractToutiaoGidFromUrl(firstFinalUrl || inputUrl);
  if ((!data || !data.found) && gid) {
    try {
      const r2 = await getText('https://m.toutiao.com/video/' + gid + '/', 'https://m.toutiao.com/');
      if (r2.status === 200 && r2.text) {
        const d2 = extractToutiaoData(r2.text);
        if (d2.found) data = d2;
      }
    } catch (e) {
      // 请求失败也如实走到底部的统一报错，不在这里编内容。
    }
  }
  if (!data || !data.found) {
    if (!gid) {
      return { ok: false, errorCode: 'bad_link', error: '没找到今日头条作品 ID，请粘贴 App 里复制的完整分享链接。' };
    }
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: '今日头条没读到这条作品，链接可能失效或被拦截，换个网络或稍后再试。',
    };
  }
  if (!data.videoId) {
    return { ok: false, errorCode: 'video_unsupported', error: '这条今日头条不是视频（图文/文章暂不支持），请换一条视频链接。' };
  }
  // 3) 用 playAuthTokenV2 调 vod 接口拿播放地址。
  const token = decodeToutiaoPlayToken(data.playToken);
  if (!token) {
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: '今日头条没拿到视频播放凭证，换个网络或稍后再试。',
    };
  }
  try {
    const r3 = await getJson('https://vod.bytedanceapi.com/?' + token, {}, 20000);
    const list = r3 && r3.data && r3.data.Result && r3.data.Result.Data && r3.data.Result.Data.PlayInfoList;
    const best = pickToutiaoBestMp4(list);
    if (!best) {
      return {
        ok: false,
        errorCode: 'note_unavailable',
        error: '今日头条没拿到可下载的视频地址，换个网络或稍后再试。',
      };
    }
    return finishToutiao(
      Object.assign({}, data, { videoUrl: best.url, videoLogo: best.logo }),
      gid || '',
      inputUrl
    );
  } catch (e) {
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: '今日头条视频地址请求失败，换个网络或稍后再试。',
    };
  }
}

// ---------- 好看视频 / 微视 / 最右 / 皮皮搞笑 ----------
// 四个短视频平台（2026-12-08 实测，均可免费免登录服务端解析，均为直接 MP4）：
// - 好看视频：移动分享页嵌 window.__PRELOADED_STATE__，curVideoMeta.clarityUrl[]
//   按 key 取最高清晰度（1080p > sc > hd > sd），视频在 vd*.bdstatic.com，无水印，
//   地址 ~3h 有效。必须用移动 UA（桌面 UA 只返回 JS 壳）。
// - 微视：h5.weishi.qq.com/weishi/feed/<id>/wsfeed 302 到 m.weishi.qq.com/vise/share/，
//   页内 window.Vise.initState.feedsList[0]，videoSpecUrls 按分辨率取 haveWatermark=0
//   的最高项，兜底 videoUrl；视频在 v.weishi.qq.com，无水印，地址 ~12h 有效。
//   视频地址是 http:，统一升成 https:（小程序要求）。
// - 最右：h5.izuiyou.com/detail/<pid> 302 到 /hybrid/share/post?pid=<pid>，页内
//   window.APP_INITIAL_STATE.sharePost.postDetail.post.videos[<vid>].url；
//   视频在 web-v01.izuiyou.com，无水印，auth_key ~1h 有效。www 域名是 SPA 空壳，别直接解析。
// - 皮皮搞笑：与皮皮虾无关（深圳腾淘科技，与最右同后端）。分享页是 SPA 空壳，调
//   POST https://h5.ippzone.com/ppapi/share/fetch_content {pid, mid:null, type:'post'}，
//   取 data.post.videos[].url（干净），千万别取 .urlwm（带移动水印+片尾）。
//   作者名接口不返回，只有数字 mid。

function toHttps(u) {
  return typeof u === 'string' ? u.replace(/^http:\/\//i, 'https://') : u;
}

function isHaokanUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.haokan);
}

function extractHaokanVid(url) {
  const m = String(url || '').match(/[?&]vid=(\d{10,25})/);
  return m ? m[1] : '';
}

async function parseHaokan(inputUrl) {
  const vid = extractHaokanVid(inputUrl);
  if (!vid) {
    return { ok: false, errorCode: 'bad_link', error: '没找到好看视频作品 ID，请粘贴 App 里复制的完整分享链接。' };
  }
  let html = '';
  try {
    const r = await getText('https://haokan.baidu.com/v?vid=' + vid, 'https://haokan.baidu.com/');
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
  }
  if (!html) {
    return { ok: false, errorCode: 'note_unavailable', error: '好看视频没读到这条作品，链接可能失效或被拦截，换个网络或稍后再试。' };
  }
  const state = extractBalancedJson(html, 'window.__PRELOADED_STATE__');
  const meta = state && state.curVideoMeta;
  if (!meta || !Array.isArray(meta.clarityUrl) || !meta.clarityUrl.length) {
    return { ok: false, errorCode: 'video_unsupported', error: '该好看视频作品不是视频（图文/文章暂不支持），请换一条视频链接。' };
  }
  const rank = { '1080p': 3, sc: 2, hd: 1, sd: 0 };
  let best = null;
  for (const c of meta.clarityUrl) {
    if (!c || !c.url) continue;
    const r = rank[String(c.key || '').toLowerCase()];
    if (r === undefined) continue;
    if (!best || r > best._r) best = { url: c.url, _r: r };
  }
  if (!best || !best.url) {
    return { ok: false, errorCode: 'note_unavailable', error: '好看视频没拿到可下载的视频地址，请重试一次。' };
  }
  const videoUrl = decodeEntities(best.url);
  const title = meta.title || '';
  return {
    ok: true,
    platform: 'haokan',
    noteType: 'video',
    noteId: vid,
    sourceUrl: inputUrl,
    title: title.slice(0, 60),
    author: { name: meta.source_name || '', avatar: meta.avatar || '', id: '' },
    body: title,
    tags: (title.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: meta.poster || null,
    images: [],
    video: { url: videoUrl, coverUrl: meta.poster || null },
    audioUrl: null,
    audioNote: '音乐在视频文件里。',
    imageNote: null,
  };
}

function isWeishiUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.weishi);
}

function extractWeishiFeedId(url) {
  const s = String(url || '');
  let m = s.match(/weishi\/feed\/([^/?#]+)/);
  if (m) return m[1];
  m = s.match(/[?&]id=([^&#]+)/);
  return m ? m[1] : '';
}

async function parseWeishi(inputUrl) {
  const feedId = extractWeishiFeedId(inputUrl);
  if (!feedId) {
    return { ok: false, errorCode: 'bad_link', error: '没找到微视作品 ID，请粘贴 App 里复制的完整分享链接。' };
  }
  let html = '';
  try {
    const r = await getText(
      'https://h5.weishi.qq.com/weishi/feed/' + encodeURIComponent(feedId) + '/wsfeed?wxplay=1&id=' + encodeURIComponent(feedId),
      'https://h5.weishi.qq.com/'
    );
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
  }
  if (!html) {
    return { ok: false, errorCode: 'note_unavailable', error: '微视没读到这条作品，链接可能失效或被拦截，换个网络或稍后再试。' };
  }
  const state = extractBalancedJson(html, 'window.Vise.initState');
  const feeds = state && Array.isArray(state.feedsList) ? state.feedsList : [];
  if (!feeds.length) {
    return { ok: false, errorCode: 'note_unavailable', error: '微视没读到这条作品（可能已删除），换一条链接试试。' };
  }
  const f = feeds[0] || {};
  const specs = f.videoSpecUrls || {};
  let bestUrl = '';
  let bestArea = -1;
  for (const key of Object.keys(specs)) {
    const s = specs[key] || {};
    if (!s.url) continue;
    if (s.haveWatermark !== 0 && s.haveWatermark !== '0') continue;
    const area = (Number(s.width) || 0) * (Number(s.height) || 0);
    if (area > bestArea) {
      bestArea = area;
      bestUrl = s.url;
    }
  }
  const videoUrl = toHttps(decodeEntities(bestUrl || f.videoUrl || ''));
  if (!videoUrl) {
    return { ok: false, errorCode: 'video_unsupported', error: '该微视作品不是视频（图文暂不支持），请换一条视频链接。' };
  }
  const title = f.feedDesc || '';
  const poster = f.poster || {};
  return {
    ok: true,
    platform: 'weishi',
    noteType: 'video',
    noteId: feedId,
    sourceUrl: inputUrl,
    title: title.slice(0, 60),
    author: { name: poster.nick || '', avatar: poster.avatar || '', id: f.posterId ? String(f.posterId) : '' },
    body: title,
    tags: (title.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: f.videoCover || null,
    images: [],
    video: { url: videoUrl, coverUrl: f.videoCover || null },
    audioUrl: null,
    audioNote: '音乐在视频文件里。',
    imageNote: null,
  };
}

function isZuiyouUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.zuiyou);
}

function extractZuiyouPid(url) {
  const m = String(url || '').match(/detail\/(\d+)/);
  return m ? m[1] : '';
}

async function parseZuiyou(inputUrl) {
  const pid = extractZuiyouPid(inputUrl);
  if (!pid) {
    return { ok: false, errorCode: 'bad_link', error: '没找到最右作品 ID，请粘贴 App 里复制的完整分享链接。' };
  }
  let html = '';
  try {
    const r = await getText('https://h5.izuiyou.com/detail/' + pid, 'https://h5.izuiyou.com/');
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
  }
  if (!html) {
    return { ok: false, errorCode: 'note_unavailable', error: '最右没读到这条作品，链接可能失效或被拦截，换个网络或稍后再试。' };
  }
  const state = extractBalancedJson(html, 'window.APP_INITIAL_STATE');
  const post = state && state.sharePost && state.sharePost.postDetail && state.sharePost.postDetail.post;
  if (!post) {
    return { ok: false, errorCode: 'note_unavailable', error: '最右没读到这条作品（可能已删除），换一条链接试试。' };
  }
  const videos = post.videos || {};
  let videoUrl = '';
  for (const key of Object.keys(videos)) {
    const v = videos[key] || {};
    if (v.url) {
      videoUrl = v.url;
      break;
    }
  }
  if (!videoUrl) {
    return { ok: false, errorCode: 'video_unsupported', error: '该最右作品不是视频（图文/文字暂不支持），请换一条视频链接。' };
  }
  videoUrl = toHttps(decodeEntities(videoUrl));
  let coverUrl = null;
  const imgs = Array.isArray(post.imgs) ? post.imgs : [];
  for (const img of imgs) {
    if (img && img.video === 1 && img.urls) {
      coverUrl = (img.urls.origin && img.urls.origin.urls && img.urls.origin.urls[0])
        || (img.urls['540'] && img.urls['540'].urls && img.urls['540'].urls[0])
        || null;
      if (coverUrl) break;
    }
  }
  if (!coverUrl && imgs.length) {
    const img0 = imgs[0] || {};
    const urls = img0.urls || {};
    coverUrl = (urls.origin && urls.origin.urls && urls.origin.urls[0])
      || (urls['540'] && urls['540'].urls && urls['540'].urls[0])
      || null;
  }
  if (coverUrl) coverUrl = toHttps(decodeEntities(coverUrl));
  const title = post.content || '';
  const member = post.member || {};
  return {
    ok: true,
    platform: 'zuiyou',
    noteType: 'video',
    noteId: pid,
    sourceUrl: inputUrl,
    title: title.slice(0, 60),
    author: { name: member.name || '', avatar: '', id: member.id ? String(member.id) : '' },
    body: title,
    tags: (title.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: coverUrl,
    images: [],
    video: { url: videoUrl, coverUrl: coverUrl },
    audioUrl: null,
    audioNote: '音乐在视频文件里。',
    imageNote: null,
  };
}

function isPipigxUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.pipigx);
}

function extractPipigxPid(url) {
  const m = String(url || '').match(/\/pp\/post\/(\d+)/);
  return m ? m[1] : '';
}

async function parsePipigx(inputUrl) {
  const pid = extractPipigxPid(inputUrl);
  if (!pid) {
    return { ok: false, errorCode: 'bad_link', error: '没找到皮皮搞笑作品 ID，请粘贴 App 里复制的完整分享链接。' };
  }
  let res = null;
  try {
    res = await postJson(
      'https://h5.ippzone.com/ppapi/share/fetch_content',
      { pid: Number(pid), mid: null, type: 'post' },
      20000,
      { 'User-Agent': MOBILE_UA, Referer: 'https://h5.ippzone.com/' }
    );
  } catch (e) {
    res = null;
  }
  const data = res && res.data;
  if (!data || data.ret !== 1 || !data.data || !data.data.post) {
    return { ok: false, errorCode: 'note_unavailable', error: '皮皮搞笑没读到这条作品（可能已删除），换一条链接试试。' };
  }
  const post = data.data.post;
  const videos = post.videos || {};
  let videoUrl = '';
  let coverUrl = null;
  for (const key of Object.keys(videos)) {
    const v = videos[key] || {};
    // 只取 .url（干净）；.urlwm 带移动水印+片尾，千万别用。
    if (v.url) {
      videoUrl = v.url;
      if (Array.isArray(v.cover_urls) && v.cover_urls[0]) coverUrl = v.cover_urls[0];
      break;
    }
  }
  if (!videoUrl) {
    return { ok: false, errorCode: 'video_unsupported', error: '该皮皮搞笑作品不是视频（图文/文字暂不支持），请换一条视频链接。' };
  }
  videoUrl = toHttps(decodeEntities(videoUrl));
  if (coverUrl) coverUrl = toHttps(decodeEntities(coverUrl));
  const title = post.content || '';
  return {
    ok: true,
    platform: 'pipigx',
    noteType: 'video',
    noteId: pid,
    sourceUrl: inputUrl,
    title: title.slice(0, 60),
    author: { name: '', avatar: '', id: post.mid ? String(post.mid) : '' },
    body: title,
    tags: (title.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: coverUrl,
    images: [],
    video: { url: videoUrl, coverUrl: coverUrl },
    audioUrl: null,
    audioNote: '音乐在视频文件里。',
    imageNote: null,
  };
}

// ---------- 梨视频 ----------
// 梨视频（纯服务端抓取，无需登录/签名；站内 JS mainVideo.js v4.93 + yt-dlp 提取器双重确认）：
// - 分享页 https://www.pearvideo.com/video_<id>，页内只有标题/简介/封面，视频地址不在
//   初始 HTML 里（播放器运行时再调接口），所以视频地址必须调 videoStatus.jsp：
//   GET https://www.pearvideo.com/videoStatus.jsp?contId=<id>&mrd=<随机数>（Referer 带分享页）
//   → JSON { resultCode: "1", systemTime: "<时间戳>", videoInfo: { playSta, videos: {
//     hdflvUrl, sdflvUrl, hdUrl, sdUrl, srcUrl } } }。
// - srcUrl 是“假链”（文件名里嵌 systemTime 时间戳），真链 = srcUrl.replace(systemTime,
//   "cont-" + id)；其余 hd/sdUrl 直接可用。画质优先级：src > hd > sd > ld > hdflv > sdflv > ldflv
//  （src/hd/sd/ld 是 MP4，flv 系是 FLV，优先 MP4）。
// - 标题 <h1 class="video-tt"> 或 data-title；简介 div.summary 或 data-summary；封面
//   data-picurl 或 <img class="img" src="https://image*.pearvideo.com/cont/...jpg">。
// - 作者名页内没有明确字段，留空（同皮皮搞笑）。视频在 video.pearvideo.com，封面在
//   image*.pearvideo.com，均为直接文件，无需 Referer 校验（CDN 直连已验证 200 + MP4 魔数）。
// - 注意：www.pearvideo.com 会按 IP 拦截机房/代理出口（沙箱 curl/node/真浏览器均返回空响应），
//   但这是出口 IP 问题而非平台本身有登录墙；Vercel 与手机（住宅 IP）需上线后实测确认。

function isLishipinUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.lishipin);
}

function extractLishipinId(url) {
  const m = String(url || '').match(/(?:video_|detail_)(\d+)/);
  return m ? m[1] : '';
}

function lishipinPickVideoUrl(videos, systemTime, id) {
  if (!videos || typeof videos !== 'object') return '';
  const order = ['srcUrl', 'hdUrl', 'sdUrl', 'ldUrl', 'hdflvUrl', 'sdflvUrl', 'ldflvUrl'];
  for (const key of order) {
    let u = videos[key];
    if (!u || typeof u !== 'string') continue;
    u = u.trim();
    if (!u) continue;
    if (key === 'srcUrl' && systemTime) u = u.split(systemTime).join('cont-' + id);
    if (u.indexOf('//') === 0) u = 'https:' + u;
    if (/^https?:\/\//i.test(u)) return u;
  }
  return '';
}

function lishipinMetaFromHtml(html) {
  const meta = { title: '', summary: '', coverUrl: '', pageVideoUrl: '' };
  if (!html) return meta;
  let m = html.match(/<h1[^>]*class=(["'])video-tt\1[^>]*>([^<]+)/i);
  if (m) meta.title = m[2].trim();
  if (!meta.title) {
    m = html.match(/data-title=(["'])((?:(?!\1).)+)\1/i);
    if (m) meta.title = m[2].trim();
  }
  m = html.match(/<div[^>]*class=(["'])summary\1[^>]*>([^<]+)/i);
  if (m) meta.summary = m[2].trim();
  if (!meta.summary) {
    m = html.match(/data-summary=(["'])((?:(?!\1).)+)\1/i);
    if (m) meta.summary = m[2].trim();
  }
  m = html.match(/data-picurl=(["'])((?:(?!\1).)+)\1/i);
  if (m) meta.coverUrl = m[2].trim();
  if (!meta.coverUrl) {
    m = html.match(/<img[^>]*class=(["'])img\1[^>]*src=(["'])(https?:\/\/[^"']+)\2/i);
    if (m) meta.coverUrl = m[3].trim();
  }
  // 页内偶有直接嵌好的 *Url 变量（yt-dlp 的主路径），作为 videoStatus 的兜底。
  const varRe = /([a-zA-Z]+)Url\s*=\s*["']((?:https?:)?\/\/[^"']+)["']/g;
  let vm;
  const vars = {};
  while ((vm = varRe.exec(html)) !== null) {
    vars[vm[1]] = vm[2];
  }
  if (Object.keys(vars).length) {
    // 页内变量已是真链，不做 systemTime 替换（与 yt-dlp 一致）。
    meta.pageVideoUrl = lishipinPickVideoUrl(vars, '', '');
  }
  return meta;
}

async function parseLishipin(inputUrl) {
  const id = extractLishipinId(inputUrl);
  if (!id) {
    return { ok: false, errorCode: 'bad_link', error: '没找到梨视频作品 ID，请粘贴 App 里复制的完整分享链接。' };
  }
  const shareUrl = 'https://www.pearvideo.com/video_' + id;
  let html = '';
  try {
    const r = await getText(shareUrl, shareUrl);
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
  }
  const meta = lishipinMetaFromHtml(html);
  let videoUrl = '';
  // videoStatus 明确返回 resultCode 时：非 1 = 作品不可用（已删除），1 但无视频地址 = 非视频内容。
  let statusSaidUnavailable = false;
  try {
    const st = await getJson(
      'https://www.pearvideo.com/videoStatus.jsp?contId=' + id + '&mrd=' + Math.random(),
      { 'User-Agent': MOBILE_UA, Referer: shareUrl, Accept: 'application/json, */*', 'X-Requested-With': 'XMLHttpRequest' }
    );
    const data = st && st.data;
    if (data && String(data.resultCode) === '1' && data.videoInfo) {
      videoUrl = lishipinPickVideoUrl(data.videoInfo.videos, data.systemTime ? String(data.systemTime) : '', id);
    } else if (data && data.resultCode !== undefined && data.resultCode !== null) {
      statusSaidUnavailable = true;
    }
  } catch (e) {
    videoUrl = '';
  }
  if (!videoUrl) videoUrl = meta.pageVideoUrl;
  if (!videoUrl) {
    if (statusSaidUnavailable) {
      return { ok: false, errorCode: 'note_unavailable', error: '梨视频没读到这条作品（可能已删除），换一条链接试试。' };
    }
    if (!html) {
      return { ok: false, errorCode: 'note_unavailable', error: '梨视频没读到这条作品，链接可能失效或被拦截，换个网络或稍后再试。' };
    }
    return { ok: false, errorCode: 'video_unsupported', error: '该梨视频作品不是视频（图文暂不支持），请换一条视频链接。' };
  }
  videoUrl = toHttps(decodeEntities(videoUrl));
  const coverUrl = meta.coverUrl ? toHttps(decodeEntities(meta.coverUrl)) : null;
  const title = meta.title || '';
  const body = meta.summary || title;
  return {
    ok: true,
    platform: 'lishipin',
    noteType: 'video',
    noteId: id,
    sourceUrl: inputUrl,
    title: title.slice(0, 60),
    author: { name: '', avatar: '', id: '' },
    body: body,
    tags: (body.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: coverUrl,
    images: [],
    video: { url: videoUrl, coverUrl: coverUrl },
    audioUrl: null,
    audioNote: '音乐在视频文件里。',
    imageNote: null,
  };
}

// ---------- 腾讯频道 ----------
// 腾讯频道（原 QQ 频道，pd.qq.com；与微信视频号是不同产品）：
// - 分享页 https://pd.qq.com/g/<guild>/post/B_<32 hex>X60，纯服务端 GET，需浏览器 UA
//   （无 UA 返回 JS 空壳、无数据）。页内只有一块 application/ld+json（VideoObject），
//   直接取 video.contentUrl / thumbnailUrl / headline / author.name。
// - video.duration 是 ISO-8601，但数值是毫秒按秒格式化（PT31H7M17S = 112037ms = 112.0s），
//   所以解析出的秒数要再除以 1000 才是真实秒数。
// - 视频直链是 time-signed（dis_k/dis_t，与微视同款腾讯视频 infra），约半天有效，
//   29 天前的旧链已 403：解析完尽快用，别缓存。
// - 封面是尽力而为（个别帖子 thumbnailUrl 会 404，视频本身正常）；无 JSON-LD = 帖子
//   不存在/不公开 → note_unavailable；有 JSON-LD 但无 contentUrl = 图文帖 → video_unsupported。
// - 评论另走 pd.qq.com 的 noauth BFF（见 fetchPindaoComments）：要完整 feedId
//   （B_<hex>X60）+ 链接里的 guild_number，发帖人 tiny id 在 SSR 的转义 JSON 里
//   （str_tiny_id）；userId 实测可省略，guild_number 不能省。
// - 干净原片，无平台水印（上传者自带字幕除外）。

function isPindaoUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.pindao);
}

function extractPindaoPostId(url) {
  // 实测帖子 id 是 35 位 hex（不是文档里写的 32 位），按 B_<hex>X60 通配取。
  const m = String(url || '').match(/\/post\/B_([0-9a-fA-F]+)X60/i);
  return m ? m[1] : '';
}

/** 链接 /g/<guild_number>/post/... 里的频道号，评论接口 channelSign 要用。 */
function extractPindaoGuildNumber(url) {
  const m = String(url || '').match(/\/g\/([A-Za-z0-9_-]+)\/post\//i);
  return m ? m[1] : '';
}

/**
 * 发帖人 tiny id：SSR 的 __NUXT_DATA__ 里有一段转义 JSON，
 * poster.str_tiny_id / tiny_id 就在里面。只认带键名的匹配——feedId 本身
 * 也嵌着这串数字，裸搜数字会误判。取不到返回 ''（评论接口 userId 可省略）。
 */
function extractPindaoPosterUserId(html) {
  const s = String(html || '');
  let m = s.match(/str_tiny_id\\?"\s*:\s*\\?"(\d{5,25})\\?"/);
  if (m) return m[1];
  m = s.match(/\\?"tiny_id\\?"\s*:\s*(\d{5,25})\b/);
  return m ? m[1] : '';
}

/** PT31H7M17S 这类值实际是毫秒数按秒格式化：先按秒解析，再除以 1000 得真实秒数。 */
function parsePindaoDuration(iso) {
  if (!iso || typeof iso !== 'string') return 0;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/);
  if (!m) return 0;
  const total = Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
  return Math.round(total / 1000);
}

function pindaoJsonLd(html) {
  if (!html) return null;
  const m = html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try {
    const j = JSON.parse(m[1].trim());
    return j && typeof j === 'object' ? j : null;
  } catch (e) {
    return null;
  }
}

async function parsePindao(inputUrl) {
  const postId = extractPindaoPostId(inputUrl);
  if (!postId) {
    return { ok: false, errorCode: 'bad_link', error: '没找到腾讯频道帖子 ID，请粘贴 App 里复制的完整分享链接。' };
  }
  let html = '';
  try {
    const r = await getText(inputUrl, inputUrl);
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
  }
  const ld = pindaoJsonLd(html);
  if (!ld) {
    return { ok: false, errorCode: 'note_unavailable', error: '腾讯频道没读到这条帖子（可能已删除或不公开），换一条链接试试。' };
  }
  const video = ld.video && typeof ld.video === 'object' ? ld.video : null;
  const videoUrl = video && typeof video.contentUrl === 'string' ? video.contentUrl.trim() : '';
  if (!videoUrl) {
    return { ok: false, errorCode: 'video_unsupported', error: '该腾讯频道帖子不是视频（图文暂不支持），请换一条视频链接。' };
  }
  const title = (ld.headline || ld.text || '').trim();
  const author = ld.author && typeof ld.author === 'object' ? ld.author : {};
  const coverRaw = video.thumbnailUrl && typeof video.thumbnailUrl === 'string' ? video.thumbnailUrl.trim() : '';
  const coverUrl = coverRaw ? toHttps(decodeEntities(coverRaw)) : null;
  const posterUserId = extractPindaoPosterUserId(html);
  return {
    ok: true,
    platform: 'pindao',
    noteType: 'video',
    noteId: postId,
    sourceUrl: inputUrl,
    title: title.slice(0, 60),
    author: {
      name: author.name || '',
      avatar: author.image ? toHttps(decodeEntities(String(author.image))) : '',
      id: posterUserId,
    },
    // 评论接口要的参数，随结果一起存进历史，历史记录打开也能拉评论。
    pindao: {
      feedId: 'B_' + postId + 'X60',
      posterUserId,
      guildNumber: extractPindaoGuildNumber(inputUrl),
    },
    body: (ld.text || title).trim(),
    tags: ((ld.text || title).match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: coverUrl,
    images: [],
    video: { url: toHttps(decodeEntities(videoUrl)), coverUrl: coverUrl },
    audioUrl: null,
    audioNote: '音乐在视频文件里。',
    imageNote: null,
    videoNote: '视频链接有时效，请尽快下载。',
    duration: parsePindaoDuration(video.duration),
  };
}

// ---------- 绿洲 Oasis ----------
// 绿洲（微博的生活方式/图片分享 App，m.oasis.weibo.cn）：
// - 分享页 https://m.oasis.weibo.cn/v1/h5/share?sid=<16–19 位数字>，纯服务端 GET，
//   任意 UA（甚至无 UA）都返回完整 SSR HTML，无登录/签名/浏览器通道。
// - 视频在 <video src>（直接 MP4，单 720p，干净无水印），封面在 .video-cover 的
//   background-image（已是 orj1080 原图尺寸），标题 .status-title，作者 .nickname，
//   时长 .duration（"00:13" / "04:14"）。
// - 图文帖没有 <video>，图片在 #swiperContainer 的 <img src=".../nmw690/...">，
//   把 nmw690 换成 orj1080 就是 HD 原图（已验证 1080×1080）。
// - 两个坑：① CDN 拒 HEAD（403 deny by url auth），校验/下载要用 GET 或 Range GET；
//   ② 视频直链带 Expires + ssig，约 1 小时有效，解析完尽快用，别缓存。
// - 视频 URL 是 http  scheme，返回时统一升 https（小程序 downloadFile 要 https）。
// - 已删除帖子返回 200 + “内容已删除或不存在” → note_unavailable。

function isOasisUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.oasis);
}

function extractOasisSid(url) {
  const m = String(url || '').match(/[?&]sid=(\d{10,25})/);
  return m ? m[1] : '';
}

/** "00:13" / "04:14" → 秒数。 */
function oasisDurationSeconds(s) {
  if (!s) return 0;
  const parts = String(s).trim().split(':').map(Number);
  if (!parts.length || parts.some((n) => Number.isNaN(n))) return 0;
  let total = 0;
  for (const p of parts) total = total * 60 + p;
  return total;
}

/** 绿洲图片 nmw690 → orj1080（HD 原图）。 */
function oasisHdUrl(u) {
  return String(u || '').replace(/\/nmw690\//, '/orj1080/');
}

function oasisTextAfter(html, className) {
  if (!html) return '';
  const m = html.match(new RegExp('class=(["\'])' + className + '\\1[^>]*>([^<]+)', 'i'));
  return m ? m[2].trim() : '';
}

async function parseOasis(inputUrl) {
  const sid = extractOasisSid(inputUrl);
  if (!sid) {
    return { ok: false, errorCode: 'bad_link', error: '没找到绿洲帖子 ID，请粘贴 App 里复制的完整分享链接。' };
  }
  const shareUrl = 'https://m.oasis.weibo.cn/v1/h5/share?sid=' + sid;
  let html = '';
  try {
    const r = await getText(shareUrl, shareUrl);
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
  }
  if (!html) {
    return { ok: false, errorCode: 'note_unavailable', error: '绿洲没读到这条帖子，链接可能失效或被拦截，换个网络或稍后再试。' };
  }
  if (html.indexOf('内容已删除或不存在') !== -1) {
    return { ok: false, errorCode: 'note_unavailable', error: '绿洲这条帖子已删除或不存在，换一条链接试试。' };
  }
  const title = oasisTextAfter(html, 'status-title');
  const text = oasisTextAfter(html, 'status-text');
  const authorName = oasisTextAfter(html, 'nickname');
  let avatar = '';
  const avm = html.match(/<a[^>]*class=(["'])avatar\1[^>]*>[\s\S]*?<img[^>]*src=(["'])(https?:\/\/[^"']+)\2/i);
  if (avm) avatar = avm[3].split('&amp;').join('&');
  const duration = oasisDurationSeconds(oasisTextAfter(html, 'duration'));
  let coverUrl = null;
  const cm = html.match(/background-image:\s*url\((https?:\/\/[^)]+)\)/i);
  if (cm) coverUrl = toHttps(cm[1].trim().split('&amp;').join('&'));
  const vm = html.match(/<video[^>]*src=(["'])([^"']+)\1/i);
  const videoUrl = vm ? toHttps(vm[2].trim().split('&amp;').join('&')) : '';
  const body = text || title;
  if (videoUrl) {
    return {
      ok: true,
      platform: 'oasis',
      noteType: 'video',
      noteId: sid,
      sourceUrl: inputUrl,
      title: title.slice(0, 60),
      author: { name: authorName, avatar: avatar ? toHttps(decodeEntities(avatar)) : '', id: '' },
      body: body,
      tags: (body.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
      coverUrl: coverUrl,
      images: [],
      video: { url: videoUrl, coverUrl: coverUrl },
      audioUrl: null,
      audioNote: '音乐在视频文件里。',
      imageNote: null,
      videoNote: '视频链接约 1 小时有效，请尽快下载。',
      duration: duration,
    };
  }
  // 图文帖：收集 lz.sinaimg.cn 图片，nmw690 → orj1080 取 HD 原图。
  const seen = new Set();
  const images = [];
  const imgRe = /<img[^>]*src=(["'])(https:\/\/lz\.sinaimg\.cn\/[^"']+)\1/gi;
  let im;
  while ((im = imgRe.exec(html)) !== null) {
    const hd = oasisHdUrl(im[2].trim());
    if (!hd || seen.has(hd)) continue;
    seen.add(hd);
    images.push({ index: images.length, url: hd, width: null, height: null, liveVideoUrl: null, quality: 'original', originalUrl: hd });
  }
  if (images.length) {
    return {
      ok: true,
      platform: 'oasis',
      noteType: 'image',
      noteId: sid,
      sourceUrl: inputUrl,
      title: (text || '').slice(0, 60),
      author: { name: authorName, avatar: avatar ? toHttps(decodeEntities(avatar)) : '', id: '' },
      body: body,
      tags: (body.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
      coverUrl: images[0].url,
      images: images,
      video: null,
      audioUrl: null,
      audioNote: null,
      imageNote: null,
      duration: 0,
    };
  }
  return { ok: false, errorCode: 'video_unsupported', error: '该绿洲帖子没有视频或图片，请换一条链接。' };
}

// ---------- 美拍 Meipai ----------
// 美拍（meipai.com）：
// - 分享页 https://www.meipai.com/media/<数字 id>，必须用手机 UA（桌面页只有
//   “请打开美拍APP查看~”，没有数据）。页内嵌 "mediaInfo":{...} JSON，
//   用大括号配对取出：标题 caption_origin、作者 user.screen_name、
//   封面 cover_pic（去 !thumb480 后缀得 HD 原图）、时长 time（秒）、
//   视频 video（被混淆过的字符串，不是 URL）。
// - video 字段是 2017 年公开的 base64 加 junk 算法（见 meipaiDecodeVideo）：
//   前 4 字符是 hex，倒序后按 16 进制解析为 4 位十进制，前 2 位是前端 junk 的
//   位置/长度，后 2 位是尾部 junk；去掉 junk 后 base64 解码得 //mvvideo*.meitudata.com/….mp4。
//   junk 每次抓取随机，但解码结果稳定（同一视频两次抓取解出同一 URL）。
// - 解出的地址本身不带签名，HEAD 会 302 到 cracl.meitubase.com，再解析出带
//   k/t 参数的 mvvideoshare*.meitudata.com 签名地址（约 2 小时有效）。
//   工具存解出地址、下载/代理时跟随重定向解析，不缓存签名地址。
// - 干净原片，无平台水印。删除/不存在的 id 返回 HTTP 404 且无 mediaInfo → note_unavailable。

function isMeipaiUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.meipai);
}

function extractMeipaiId(url) {
  const m = String(url || '').match(/\/media\/(\d{6,25})/);
  return m ? m[1] : '';
}

/** 纯 JS base64 解码（Node/浏览器/小程序通用，不依赖 Buffer；解出的是 ASCII URL）。 */
function decodeBase64ToString(b64) {
  const clean = String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  let i = 0;
  while (i < clean.length) {
    const e1 = chars.indexOf(clean.charAt(i++));
    const e2 = chars.indexOf(clean.charAt(i++));
    const e3 = chars.indexOf(clean.charAt(i++));
    const e4 = chars.indexOf(clean.charAt(i++));
    if (e1 < 0 || e2 < 0) break;
    out += String.fromCharCode((e1 << 2) | (e2 >> 4));
    if (e3 >= 0) out += String.fromCharCode(((e2 & 15) << 4) | (e3 >> 2));
    if (e4 >= 0) out += String.fromCharCode(((e3 & 3) << 6) | e4);
  }
  return out;
}

/** 美拍 video 字段解混淆（2017 年公开算法，2026-12-08 实测仍有效）。 */
function meipaiDecodeVideo(encoded) {
  if (!encoded || typeof encoded !== 'string' || encoded.length < 5) return '';
  try {
    const hex = encoded.slice(0, 4).split('').reverse().join('');
    const dec = String(parseInt(hex, 16));
    const pre = dec.slice(0, 2).split('');
    const tail = dec.slice(2).split('');
    const substr = (p1, p2) => {
      const loc3 = p1.slice(0, Number(p2[0]));
      const loc4 = p1.slice(Number(p2[0]), Number(p2[0]) + Number(p2[1]));
      return loc3 + p1.slice(Number(p2[0])).replace(loc4, '');
    };
    const getPos = (p1, p2) => {
      p2[0] = String(p1.length - Number(p2[0]) - Number(p2[1]));
      return p2;
    };
    const str4 = substr(encoded.slice(4), pre);
    const cleaned = substr(str4, getPos(str4, tail));
    const url = decodeBase64ToString(cleaned).trim();
    return /^(\/\/|https?:\/\/)/.test(url) ? url : '';
  } catch (e) {
    return '';
  }
}

async function parseMeipai(inputUrl) {
  const id = extractMeipaiId(inputUrl);
  if (!id) {
    return { ok: false, errorCode: 'bad_link', error: '没找到美拍作品 ID，请粘贴 App 里复制的完整分享链接。' };
  }
  const shareUrl = 'https://www.meipai.com/media/' + id;
  let html = '';
  try {
    const r = await getText(shareUrl, shareUrl);
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
  }
  const mi = html ? extractBalancedJson(html, '"mediaInfo":') : null;
  if (!mi) {
    return { ok: false, errorCode: 'note_unavailable', error: '美拍没读到这条作品（可能已删除），换一条链接试试。' };
  }
  const decoded = meipaiDecodeVideo(mi.video || '');
  if (!decoded) {
    return { ok: false, errorCode: 'video_unsupported', error: '该美拍作品不是视频（图文暂不支持），请换一条视频链接。' };
  }
  // 解出的地址是协议相对形式（//mvvideo….meitudata.com/…），补 https:。
  const videoUrl = decoded.indexOf('//') === 0 ? 'https:' + decoded : toHttps(decoded);
  const title = (mi.caption_origin || mi.caption || '').trim();
  const user = mi.user && typeof mi.user === 'object' ? mi.user : {};
  let avatarUrl = '';
  if (typeof user.avatar === 'string' && user.avatar.trim()) {
    const a = user.avatar.trim();
    avatarUrl = a.indexOf('//') === 0 ? 'https:' + a : toHttps(a);
  }
  let coverUrl = null;
  if (typeof mi.cover_pic === 'string' && mi.cover_pic.trim()) {
    coverUrl = toHttps(mi.cover_pic.trim().replace(/!thumb\d+$/, ''));
  }
  return {
    ok: true,
    platform: 'meipai',
    noteType: 'video',
    noteId: id,
    sourceUrl: inputUrl,
    title: title.slice(0, 60),
    author: {
      name: user.screen_name || '',
      avatar: avatarUrl,
      id: user.id ? String(user.id) : '',
    },
    body: title,
    tags: (title.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: coverUrl,
    images: [],
    video: { url: videoUrl, coverUrl: coverUrl },
    audioUrl: null,
    audioNote: '音乐在视频文件里。',
    imageNote: null,
    videoNote: '视频链接有时效，请尽快下载。',
    duration: Math.round(Number(mi.time) || 0),
  };
}

// ---------- 配音秀 Peiyinxiu ----------
// 配音秀（peiyinxiu.com，配音 UGC App，杭州秀秀科技有限公司）：
// - 分享页 https://peiyinxiu.com/m/<数字 id>，必须用手机 UA（桌面模板缺字段）。
//   服务端渲染 HTML 里嵌着全部字段：标题 .filmName 的 data-title、作者
//   .athorName > span（注意类名拼写 athor，值带前导 @）、封面 filmimg:、
//   时长 videotime:'77'（秒）、视频 filmurl:（有时为空）、合并令牌 #wlui 的 data-code。
// - filmurl 为空时调合并接口（一次即可，不轮询）：
//   GET https://peiyinxiu.com/Home/GetFilmMergeStatus?code=<data-code 原样>
//   必须带 Referer（host 为 peiyinxiu.com；无 Referer 或外站 Referer →
//   {"code":100,"msg":"参数错误"}；垃圾 code → code 101；Origin 不能替代）。
//   成功 {"code":0,"videoUrl":"https://video7.peiyinxiu.com/download/<ts><hex>_<uid>.mp4"}。
//   同一作品每次渲染的 code 不同，但解析出的 videoUrl 相同。
// - 视频是 H.264 + 混音 AAC 配音的 MP4，单 720p，无 HLS；地址长期有效
//   （2026-01-13 生成的地址 11 个月后仍可用）。干净原片，无平台水印。
// - 字幕是播放器叠加的独立 .srt（GetFilmProfile 的 data.srt），不是烧录进
//   MP4 的——解析器只取视频，不调 GetFilmProfile。
// - 删除/不存在的 id 返回 HTTP 302 到 /Error → note_unavailable。

function isPeiyinxiuUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.peiyinxiu);
}

function extractPeiyinxiuId(url) {
  const m = String(url || '').match(/\/m\/(\d{6,25})/);
  return m ? m[1] : '';
}

async function parsePeiyinxiu(inputUrl) {
  const id = extractPeiyinxiuId(inputUrl);
  if (!id) {
    return { ok: false, errorCode: 'bad_link', error: '没找到配音秀作品 ID，请粘贴 App 里复制的完整分享链接。' };
  }
  const shareUrl = 'https://peiyinxiu.com/m/' + id;
  let html = '';
  try {
    const r = await getText(shareUrl, shareUrl);
    if (r.status === 200 && !(r.finalUrl && r.finalUrl.indexOf('/Error') !== -1)) html = r.text;
  } catch (e) {
    html = '';
  }
  const hasFilm = html && (html.indexOf('data-title=') !== -1 || html.indexOf('filmimg') !== -1 || html.indexOf('data-code=') !== -1);
  if (!hasFilm) {
    return { ok: false, errorCode: 'note_unavailable', error: '配音秀没读到这条作品（可能已删除），换一条链接试试。' };
  }
  const pick = (re) => {
    const m = html.match(re);
    return m ? m[m.length - 1] : '';
  };
  const title = (pick(/data-title=(["'])([^"']+)\1/) || '').trim();
  let authorName = (pick(/athorName[^>]*>[\s\S]*?<span[^>]*>([^<]+)/) || '').trim();
  authorName = authorName.replace(/^@/, '');
  const cover = pick(/filmimg\s*:\s*['"]([^'"]+)['"]/);
  const duration = Math.round(Number(pick(/videotime\s*:\s*['"](\d+)['"]/) || 0));
  let videoUrl = pick(/filmurl\s*:\s*['"]([^'"]*)['"]/) || '';
  if (!videoUrl) {
    // filmurl 为空时走合并接口（一次，不轮询）；code 是 #wlui 上已 URL 编码的 base64，原样拼进查询串。
    const code = pick(/id=(["'])wlui\1[^>]*data-code=(["'])([^"']+)\2/);
    if (code) {
      try {
        const r = await getJson(
          'https://peiyinxiu.com/Home/GetFilmMergeStatus?code=' + code,
          { 'User-Agent': MOBILE_UA, Referer: shareUrl, Accept: 'application/json, */*' }
        );
        if (r.status === 200 && r.data && r.data.code === 0 && typeof r.data.videoUrl === 'string') {
          videoUrl = r.data.videoUrl.trim();
        }
      } catch (e) {
        videoUrl = '';
      }
    }
  }
  if (!videoUrl) {
    return { ok: false, errorCode: 'video_unsupported', error: '该配音秀作品还没生成视频（或不是视频），请换一条视频链接。' };
  }
  const coverUrl = cover ? toHttps(cover.trim()) : null;
  return {
    ok: true,
    platform: 'peiyinxiu',
    noteType: 'video',
    noteId: id,
    sourceUrl: inputUrl,
    title: title.slice(0, 60),
    author: { name: authorName, avatar: '', id: '' },
    body: title,
    tags: [],
    coverUrl: coverUrl,
    images: [],
    video: { url: toHttps(videoUrl), coverUrl: coverUrl },
    audioUrl: null,
    audioNote: '配音在视频文件里。',
    imageNote: null,
    videoNote: null,
    duration: duration,
  };
}

// ---------- 快影 Kuaiying ----------
// 快影（share.kwaiying.com，快手官方剪辑 App，NOT 字节跳动/剪映）：
// - 分享页 https://share.kwaiying.com/share/template/index.html?id=<模板 id>[&userId=…]
//   （也接受 ?templateId=<id>），本身是 40 KB JS SPA 壳，没有视频数据——必须调 API。
// - 解析：GET https://api.kmovie.gifshow.com/rest/n/kmovie/app/resource/getTemplateById
//   ?templateId=<id>&timestamp=<ms>&nonce=<12 位随机>&sign=<md5 hex>，手机 UA 即可，
//   不需要 Origin/Referer/登录/cookie。
// - 签名（公开常数，无密钥交换）：SIGN_KEY = "yiuhjkbvhbjisjchgdnx38uejd"，
//   取每个字符码点的 hex（2 位）拼起来，去掉字母 a–f，取前 16 位数字 → a；
//   s = (a ^ now_ms) | a；sign = md5(String(nonce ^ s))。
//   a、now_ms、nonce 都超过 32 位，JS 的位运算会截断——用 BigInt 算（ES2020，
//   Node/现代浏览器/微信小程序都支持）。
// - 成功 result == 1 且有 resource；失败（bogus id）result == 11，
//   errorMsg "系统繁忙，请稍后重试"，无 resource → note_unavailable。
// - 字段：标题 resource.name、视频 resource.videoUrl（单版本）、描述
//   resource.templateBean.description、封面 resource.templateBean.coverUrl
//   （WebP；coverWebPUrl 是动态 .mp4.webp，不要用）、时长
//   resource.templateBean.videoDuration（毫秒）、作者 resource.user.nickName /
//   userId、头像 resource.user.iconUrlList[0]、音频 resource.music.url（两条
//   实测模板都是空 {}，只有 music.url 存在时才返回音频）。
// - videoUrlBackupUrls（v4/v5-ky.wsukwai.com）实测 404，不要用；只用主地址
//   ali-ky.video.yximgs.com。视频地址不带 token，视为长期有效。
// - 干净原片，无平台水印（6 帧检查过；API 里的 watermarkCode 只管用户用模板
//   导出自己的成片，不影响这里的演示视频）。
// - HEVC 限制（唯一真正限制）：演示视频是 H.265 MP4，720p，单版本，没有 H.264
//   版本。桌面 Chrome 的 H5 <video> 播不了 HEVC（和剪映干净原片一样）；
//   Safari/iOS 和小程序原生 <video> 能播；下载/存相册不受影响。
//   没有可用的 H.264 预览地址，所以 video.previewUrl 不设，用 videoNote 说明。

function isKuaiyingUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.kuaiying);
}

function extractKuaiyingId(url) {
  const m = String(url || '').match(/[?&](?:id|templateId)=(\d{1,25})/);
  return m ? m[1] : '';
}

/** 纯 JS MD5（RFC 1321），返回 32 位小写 hex。Node/浏览器/小程序通用。 */
function md5Hex(input) {
  function rl(n, c) { return (n << c) | (n >>> (32 - c)); }
  function add(x, y) {
    const l = (x & 0xffff) + (y & 0xffff);
    const m = (x >> 16) + (y >> 16) + (l >> 16);
    return (m << 16) | (l & 0xffff);
  }
  function f(x, y, z) { return (x & y) | (~x & z); }
  function g(x, y, z) { return (x & z) | (y & ~z); }
  function h(x, y, z) { return x ^ y ^ z; }
  function i2(x, y, z) { return y ^ (x | ~z); }
  const bytes = [];
  for (let n = 0; n < input.length; n++) {
    let code = input.charCodeAt(n);
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0xd800 || code >= 0xe000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else {
      n++;
      code = 0x10000 + (((code & 0x3ff) << 10) | (input.charCodeAt(n) & 0x3ff));
      bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let n = 0; n < 8; n++) bytes.push((bitLen / Math.pow(2, n * 8)) & 0xff);
  const K = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
  ];
  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let off = 0; off < bytes.length; off += 64) {
    const M = [];
    for (let n = 0; n < 16; n++) {
      M[n] = bytes[off + n * 4] | (bytes[off + n * 4 + 1] << 8) | (bytes[off + n * 4 + 2] << 16) | (bytes[off + n * 4 + 3] << 24);
    }
    let a = a0, b = b0, c = c0, d = d0;
    for (let n = 0; n < 64; n++) {
      let fn, gIdx;
      if (n < 16) { fn = f; gIdx = n; }
      else if (n < 32) { fn = g; gIdx = (5 * n + 1) % 16; }
      else if (n < 48) { fn = h; gIdx = (3 * n + 5) % 16; }
      else { fn = i2; gIdx = (7 * n) % 16; }
      const fVal = fn(b, c, d);
      const sum = add(add(add(a, fVal), K[n]), M[gIdx]);
      const newB = add(b, rl(sum, S[n]));
      a = d; d = c; c = b; b = newB;
    }
    a0 = add(a0, a); b0 = add(b0, b); c0 = add(c0, c); d0 = add(d0, d);
  }
  function hex(n) {
    let s = '';
    for (let i = 0; i < 4; i++) {
      s += ('0' + ((n >> (i * 8 + 4)) & 0x0f).toString(16)).slice(-1);
      s += ('0' + ((n >> (i * 8)) & 0x0f).toString(16)).slice(-1);
    }
    return s;
  }
  return hex(a0) + hex(b0) + hex(c0) + hex(d0);
}

/** 快影 API 签名：SIGN_KEY 是公开常数；返回 { timestamp, nonce, sign }。 */
function kuaiyingSignParams() {
  const SIGN_KEY = 'yiuhjkbvhbjisjchgdnx38uejd';
  const nowMs = Date.now();
  const nonce = Math.floor(100000000000 + Math.random() * 900000000000);
  const hexStr = SIGN_KEY.split('').map((c) => ('0' + c.charCodeAt(0).toString(16)).slice(-2)).join('');
  const digitsOnly = hexStr.replace(/[a-fA-F]/g, '').slice(0, 16);
  const a = BigInt(digitsOnly);
  const s = (a ^ BigInt(nowMs)) | a;
  const sign = md5Hex(String(BigInt(nonce) ^ s));
  return { timestamp: nowMs, nonce: nonce, sign: sign };
}

async function parseKuaiying(inputUrl) {
  const id = extractKuaiyingId(inputUrl);
  if (!id) {
    return { ok: false, errorCode: 'bad_link', error: '没找到快影模板 ID，请粘贴 App 里复制的完整分享链接。' };
  }
  const p = kuaiyingSignParams();
  const apiUrl =
    'https://api.kmovie.gifshow.com/rest/n/kmovie/app/resource/getTemplateById' +
    '?templateId=' + id + '&timestamp=' + p.timestamp + '&nonce=' + p.nonce + '&sign=' + p.sign;
  let data = null;
  try {
    const r = await getJson(apiUrl, { 'User-Agent': MOBILE_UA, Accept: 'application/json, */*' });
    if (r.status === 200 && r.data && typeof r.data === 'object') data = r.data;
  } catch (e) {
    data = null;
  }
  if (!data || data.result !== 1 || !data.resource || typeof data.resource !== 'object') {
    return { ok: false, errorCode: 'note_unavailable', error: '快影没读到这个模板（可能已删除），换一条链接试试。' };
  }
  const res = data.resource;
  if (!res.videoUrl || typeof res.videoUrl !== 'string') {
    return { ok: false, errorCode: 'video_unsupported', error: '该快影模板没有视频，请换一条视频模板链接。' };
  }
  const tb = res.templateBean && typeof res.templateBean === 'object' ? res.templateBean : {};
  const user = res.user && typeof res.user === 'object' ? res.user : {};
  const music = res.music && typeof res.music === 'object' ? res.music : {};
  const coverUrl = tb.coverUrl ? toHttps(String(tb.coverUrl)) : null;
  const avatarList = Array.isArray(user.iconUrlList) ? user.iconUrlList : [];
  const title = (res.name || '').trim();
  const desc = (tb.description || '').trim();
  return {
    ok: true,
    platform: 'kuaiying',
    noteType: 'video',
    noteId: id,
    sourceUrl: inputUrl,
    title: title.slice(0, 60),
    author: {
      name: user.nickName || '',
      avatar: avatarList.length && avatarList[0] ? toHttps(String(avatarList[0])) : '',
      id: user.userId ? String(user.userId) : '',
    },
    body: desc,
    tags: [],
    coverUrl: coverUrl,
    images: [],
    video: { url: toHttps(String(res.videoUrl)), coverUrl: coverUrl },
    audioUrl: music.url ? toHttps(String(music.url)) : null,
    audioNote: music.url ? null : '音频在视频文件里。',
    imageNote: null,
    videoNote: '该视频为 HEVC 编码，电脑浏览器可能无法预览；手机/小程序可直接播放，下载后任意播放器都能看。',
    duration: Math.round(Number(tb.videoDuration || 0) / 1000),
  };
}

// ---------- 红果短剧 / 红果漫剧 Hongguo ----------
// 红果（字节跳动免费短剧，真人剧与漫剧同一后端，2026-12-25 实测）：
// - 分享链接 novelquickapp.com/s/<code> 302 到 ug/pages/video-animation-share（漫剧）
//   或 video-list-share-ssr（真人剧），落地页 Modern.js router-data 的 pageData 里有
//   series_data（title/series_cover/series_intro/serial_count/play_url/video_meta/
//   category_list/actor_list）、chapter_order、chapter_ids。series_id 在跳转后
//   URL 的 video_id 参数里（小程序拿不到 finalUrl 时退回页内 "video_id":"<数字>"）。
//   play_url 是 30 秒 720p HEVC 试看（v3-share.qznovel.com 签名地址，现解析现下），
//   不是全集，绝不能标成全集。
// - 播放页 hongguoduanju.com/player/<seriesId>[/<videoId>] 与详情页
//   hongguoduanju.com/detail?series_id=<id> 是 SSR，数据在 JSON-LD @graph：
//   TVSeries（name/description/image/numberOfEpisodes/episode 前 5 集）、
//   TVEpisode（episodeNumber）、VideoObject（name/thumbnailUrl/duration/contentUrl）。
// - 第 1 集公开文件 hongguoduanju.com/video/public/<videoId>/360p.mp4 现在是
//   全长明文 360p H.264（短剧 207 秒、漫剧 144 秒实测），contentUrl 只在第 1 集
//   播放页出现。第 2/3 集同路径构造出来是 10.07 秒试看，第 4 集起 404——
//   构造试看地址前用 Range 请求验存在（HEAD 会骗人：回 200 带长度、GET 却 404）。
// - 评论：GET hongguoduanju.com/api/pc/comments?series_id=&group_id=&scope=series|episode
//   &offset=&count=20，免登录，20 条/页，has_more/next_offset 翻页；
//   series 作用域 group_id=series_id，episode 作用域 group_id=videoId（v1_...）。
//   各处报的评论总数不一致，显示接口返回的 total_count 即可，别写死。
// - 只用公开明文文件与公开评论接口；不碰受保护播放接口、不做解密。

function isHongguoUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.hongguo);
}

function hongguoPublicUrl(videoId) {
  return 'https://hongguoduanju.com/video/public/' + videoId + '/360p.mp4';
}

/** ISO8601 时长 PT3M27S → 秒数，解析不了给 0。 */
function hongguoDurationSeconds(iso) {
  const m = String(iso || '').match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/);
  if (!m) return 0;
  return Math.round((Number(m[1]) || 0) * 3600 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0));
}

/**
 * 纯函数：从分享落地页提取 Modern.js pageData。
 * 页内有多个 data-fn-args（mergeLoaderData / pageData / recommendations），
 * 只认第二个元素是 "pageData" 的那个；属性值是 HTML 转义过的 JSON。
 */
function extractHongguoPageData(html) {
  const text = String(html || '');
  const re = /data-fn-args="([^"]*)"/g;
  let m;
  while ((m = re.exec(text))) {
    const raw = m[1]
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr[1] === 'pageData' && arr[2] && typeof arr[2] === 'object') {
        return arr[2];
      }
    } catch (e) {
      // 不是 pageData 那个，继续找
    }
  }
  return null;
}

/** 纯函数：从播放/详情页提取 JSON-LD @graph 里的剧集/季/集/视频节点。 */
function extractHongguoJsonLd(html) {
  const text = String(html || '');
  const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(text))) {
    let data = null;
    try {
      data = JSON.parse(m[1]);
    } catch (e) {
      continue;
    }
    const graph = data && Array.isArray(data['@graph']) ? data['@graph'] : null;
    if (!graph) continue;
    const pick = (type) => graph.find((x) => x && x['@type'] === type) || null;
    return {
      series: pick('TVSeries'),
      season: pick('TVSeason'),
      episode: pick('TVEpisode'),
      video: pick('VideoObject'),
    };
  }
  return null;
}

function hongguoDesktopHeaders() {
  return {
    'User-Agent': DESKTOP_UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    Referer: 'https://hongguoduanju.com/',
  };
}

/** 拉播放页 JSON-LD（尽力而为，失败返回 null，调用方降级）。 */
async function fetchHongguoPlayerLd(seriesId, videoId) {
  const url =
    'https://hongguoduanju.com/player/' + seriesId + (videoId ? '/' + videoId : '');
  try {
    const r = await getText(url, 'https://hongguoduanju.com/', undefined, hongguoDesktopHeaders());
    if (r.status !== 200) return null;
    return extractHongguoJsonLd(r.text);
  } catch (e) {
    return null;
  }
}

/**
 * 验构造的公开试看文件在不在：Range GET 前 1KB。
 * 返回 true（在）/ false（404 确定不在）/ null（网络问题，不确定）。
 */
async function hongguoPublicExists(videoId) {
  try {
    const res = await request({
      url: hongguoPublicUrl(videoId),
      method: 'GET',
      header: {
        'User-Agent': DESKTOP_UA,
        Referer: 'https://hongguoduanju.com/',
        Range: 'bytes=0-1023',
      },
      responseType: 'arraybuffer',
      timeout: 8000,
    });
    if (res.statusCode === 200 || res.statusCode === 206) return true;
    if (res.statusCode === 404) return false;
    return null;
  } catch (e) {
    return null;
  }
}

/** 从 JSON-LD 里收剧名/简介/封面/集数/分类（漫剧 TVSeries 字段少，季节点补）。 */
function hongguoMetaFromLd(ld) {
  const series = (ld && ld.series) || {};
  const season = (ld && ld.season) || {};
  const video = (ld && ld.video) || {};
  const thumb = Array.isArray(video.thumbnailUrl) ? video.thumbnailUrl[0] : video.thumbnailUrl;
  return {
    title: String(series.name || season.name || '').trim(),
    intro: String(series.description || season.description || '').trim(),
    cover: thumb || series.image || season.image || '',
    episodeCount: Number(series.numberOfEpisodes) || 0,
    tags: Array.isArray(series.genre) ? series.genre.filter((t) => typeof t === 'string') : [],
    episodeList: Array.isArray(series.episode) ? series.episode : [],
  };
}

/** 组装红果结果。kind: full（第 1 集全长）/ preview30 / preview10 / none（无公开视频）。 */
function buildHongguoResult(opts) {
  const episode = opts.episode || 1;
  const count = opts.episodeCount || 0;
  let video = null;
  let videoNote = null;
  let duration = 0;
  if (opts.kind === 'full') {
    video = { url: opts.videoUrl, coverUrl: opts.coverUrl, qualityLabel: '360p' };
    duration = opts.duration || 0;
    videoNote =
      '第 1 集全长，360p' +
      (count > 1 ? '，全剧共 ' + count + ' 集。后面集数公开渠道只有试看，全集在红果 App 里看。' : '。');
  } else if (opts.kind === 'preview30') {
    video = { url: opts.videoUrl, coverUrl: opts.coverUrl, qualityLabel: '30 秒试看' };
    if (opts.previewUrl) video.previewUrl = opts.previewUrl;
    videoNote = opts.previewUrl
      ? '这是第 ' + episode + ' 集的试看，不是全集：在线播的是前 10 秒，下载下来是 30 秒。全集在红果 App 里看。'
      : '这是第 ' + episode + ' 集的 30 秒试看，不是全集。全集在红果 App 里看。试看是 HEVC 编码，电脑浏览器可能播不了，下载到手机能播。';
  } else if (opts.kind === 'preview10') {
    video = { url: opts.videoUrl, coverUrl: opts.coverUrl, qualityLabel: '10 秒试看' };
    videoNote = '这是第 ' + episode + ' 集的 10 秒试看，不是全集。全集在红果 App 里看。';
  } else {
    videoNote = '第 ' + episode + ' 集没有公开试看，全集在红果 App 里看。';
  }
  return {
    ok: true,
    platform: 'hongguo',
    noteType: 'video',
    noteId: opts.seriesId + (episode > 1 ? '-' + episode : ''),
    sourceUrl: opts.inputUrl,
    title: opts.title.slice(0, 60),
    author: { name: opts.authorName || '', avatar: '', id: '' },
    body: opts.intro || opts.title,
    tags: opts.tags || [],
    coverUrl: opts.coverUrl,
    images: [],
    video: video,
    audioUrl: null,
    audioNote: '音频在视频文件里。',
    imageNote: null,
    videoNote: videoNote,
    duration: duration,
    hongguo: {
      seriesId: opts.seriesId,
      episode: episode,
      episodeCount: count,
      kind: opts.kind,
      commentScope: opts.commentScope || 'series',
      commentGroupId: opts.commentGroupId || opts.seriesId,
    },
  };
}

async function parseHongguoShare(inputUrl) {
  let html = '';
  let finalUrl = '';
  try {
    const r = await getText(inputUrl, 'https://novelquickapp.com/');
    if (r.status === 200) html = r.text;
    finalUrl = r.finalUrl || '';
  } catch (e) {
    html = '';
  }
  const pageData = html ? extractHongguoPageData(html) : null;
  const sd = pageData && pageData.series_data && typeof pageData.series_data === 'object'
    ? pageData.series_data
    : null;
  if (!sd || !sd.title) {
    return { ok: false, errorCode: 'note_unavailable', error: '红果没读到这部剧（可能已下架），换一条链接试试。' };
  }
  let seriesId = '';
  // 漫剧分享跳转参数叫 video_id，真人剧叫 video_series_id
  const fm = String(finalUrl).match(/[?&](?:video_series_id|video_id)=(\d{10,25})/);
  if (fm) seriesId = fm[1];
  if (!seriesId) {
    const hm = html.match(/"(?:video_series_id|video_id)":"(\d{10,25})"/);
    if (hm) seriesId = hm[1];
  }
  const order = Number(pageData.chapter_order) || 1;
  const coverFallback = Array.isArray(sd.series_cover_fallback) ? sd.series_cover_fallback[0] : '';
  const coverUrl = toHttps(String(sd.series_cover || coverFallback || '')) || null;
  const actors = Array.isArray(sd.actor_list) ? sd.actor_list.filter(Boolean) : [];
  const base = {
    inputUrl: inputUrl,
    seriesId: seriesId,
    title: String(sd.title).trim(),
    intro: String(sd.series_intro || '').trim(),
    coverUrl: coverUrl,
    tags: Array.isArray(sd.category_list) ? sd.category_list.filter((t) => typeof t === 'string') : [],
    authorName: actors.join('、'),
    episode: order,
    episodeCount: Number(sd.serial_count) || 0,
    commentScope: 'series',
    commentGroupId: seriesId,
  };
  // 播放页拿第 1 集全长地址（分享的是第 1 集时直接给全长）和前 5 集 videoId
  const ld = seriesId ? await fetchHongguoPlayerLd(seriesId) : null;
  const contentUrl = ld && ld.video && typeof ld.video.contentUrl === 'string' ? ld.video.contentUrl : '';
  if (order === 1 && contentUrl) {
    return buildHongguoResult(Object.assign({}, base, {
      kind: 'full',
      videoUrl: toHttps(contentUrl),
      duration: hongguoDurationSeconds(ld.video.duration),
    }));
  }
  const playUrl = typeof sd.play_url === 'string' ? sd.play_url.trim() : '';
  if (playUrl) {
    // 分享集数在前 5 集内时，播放页集数表能给出 videoId，构造 10 秒 H.264 试看作在线预览，
    // 下载仍是 30 秒 HEVC（同剪映预览/下载分开的路子）
    let previewUrl = '';
    const meta = ld ? hongguoMetaFromLd(ld) : null;
    const epEntry = meta
      ? meta.episodeList.find((e) => e && Number(e.episodeNumber) === order)
      : null;
    const epVideoId = epEntry ? (String(epEntry.url || '').match(/\/(v1_[A-Za-z0-9_-]+)/) || [])[1] : '';
    if (epVideoId && order > 1 && (await hongguoPublicExists(epVideoId)) === true) {
      previewUrl = hongguoPublicUrl(epVideoId);
    }
    return buildHongguoResult(Object.assign({}, base, {
      kind: 'preview30',
      videoUrl: toHttps(playUrl),
      previewUrl: previewUrl,
    }));
  }
  if (contentUrl) {
    // 分享集数没试看地址时退回第 1 集全长，文案里说清不是分享的那一集
    const res = buildHongguoResult(Object.assign({}, base, {
      kind: 'full',
      episode: 1,
      videoUrl: toHttps(contentUrl),
      duration: hongguoDurationSeconds(ld.video.duration),
    }));
    res.videoNote = '分享的第 ' + order + ' 集没有公开试看，先给你第 1 集全长（360p）。全集在红果 App 里看。';
    return res;
  }
  return buildHongguoResult(Object.assign({}, base, { kind: 'none' }));
}

async function parseHongguoPlayer(inputUrl, seriesId, videoId) {
  const ld = await fetchHongguoPlayerLd(seriesId, videoId);
  const meta = ld ? hongguoMetaFromLd(ld) : null;
  if (!meta || !meta.title) {
    return { ok: false, errorCode: 'note_unavailable', error: '红果没读到这部剧（可能已下架），换一条链接试试。' };
  }
  const video = ld.video || {};
  let episode = Number(ld.episode && ld.episode.episodeNumber) || 0;
  if (!episode) {
    const nm = String(video.name || '').match(/第\s*(\d+)\s*集/);
    if (nm) episode = Number(nm[1]);
  }
  if (!episode && videoId) {
    const entry = meta.episodeList.find(
      (e) => e && String(e.url || '').indexOf('/' + videoId) !== -1
    );
    if (entry) episode = Number(entry.episodeNumber) || 0;
  }
  if (!episode) episode = videoId ? 0 : 1;
  const coverUrl = meta.cover ? toHttps(String(meta.cover)) : null;
  const contentUrl = typeof video.contentUrl === 'string' ? video.contentUrl : '';
  // 评论按集拉：videoId 从链接来，或从第 1 集 contentUrl 里抠
  let commentVideoId = videoId || '';
  if (!commentVideoId && contentUrl) {
    commentVideoId = (contentUrl.match(/\/(v1_[A-Za-z0-9_-]+)\//) || [])[1] || '';
  }
  const base = {
    inputUrl: inputUrl,
    seriesId: seriesId,
    title: meta.title,
    intro: meta.intro,
    coverUrl: coverUrl,
    tags: meta.tags,
    authorName: '',
    episode: episode || 1,
    episodeCount: meta.episodeCount,
    commentScope: commentVideoId ? 'episode' : 'series',
    commentGroupId: commentVideoId || seriesId,
  };
  if (contentUrl) {
    return buildHongguoResult(Object.assign({}, base, {
      kind: 'full',
      episode: 1,
      videoUrl: toHttps(contentUrl),
      duration: hongguoDurationSeconds(video.duration),
    }));
  }
  if (videoId) {
    const exists = await hongguoPublicExists(videoId);
    if (exists !== false) {
      return buildHongguoResult(Object.assign({}, base, {
        kind: 'preview10',
        videoUrl: hongguoPublicUrl(videoId),
      }));
    }
  }
  return buildHongguoResult(Object.assign({}, base, { kind: 'none' }));
}

async function parseHongguoDetail(inputUrl, seriesId) {
  let detailMeta = null;
  try {
    const r = await getText(
      'https://hongguoduanju.com/detail?series_id=' + seriesId,
      'https://hongguoduanju.com/',
      undefined,
      hongguoDesktopHeaders()
    );
    if (r.status === 200) {
      const ld = extractHongguoJsonLd(r.text);
      if (ld) detailMeta = hongguoMetaFromLd(ld);
    }
  } catch (e) {
    detailMeta = null;
  }
  const ld = await fetchHongguoPlayerLd(seriesId);
  const playerMeta = ld ? hongguoMetaFromLd(ld) : null;
  const meta = playerMeta && playerMeta.title ? playerMeta : detailMeta;
  if (!meta || !meta.title) {
    return { ok: false, errorCode: 'note_unavailable', error: '红果没读到这部剧（可能已下架），换一条链接试试。' };
  }
  const contentUrl = ld && ld.video && typeof ld.video.contentUrl === 'string' ? ld.video.contentUrl : '';
  // 封面优先播放页的无签名 byteimg，详情页封面是签名地址（会过期）
  const coverRaw = (playerMeta && playerMeta.cover) || meta.cover || '';
  const base = {
    inputUrl: inputUrl,
    seriesId: seriesId,
    title: meta.title,
    intro: meta.intro || (detailMeta && detailMeta.intro) || '',
    coverUrl: coverRaw ? toHttps(String(coverRaw)) : null,
    tags: meta.tags && meta.tags.length ? meta.tags : (detailMeta && detailMeta.tags) || [],
    authorName: '',
    episode: 1,
    episodeCount: meta.episodeCount || (detailMeta && detailMeta.episodeCount) || 0,
    commentScope: 'series',
    commentGroupId: seriesId,
  };
  if (contentUrl) {
    return buildHongguoResult(Object.assign({}, base, {
      kind: 'full',
      videoUrl: toHttps(contentUrl),
      duration: hongguoDurationSeconds(ld.video.duration),
    }));
  }
  const res = buildHongguoResult(Object.assign({}, base, { kind: 'none' }));
  res.videoNote = '这部剧暂时没拿到第 1 集公开全长，全集在红果 App 里看。';
  return res;
}

async function parseHongguo(inputUrl) {
  const url = String(inputUrl || '');
  if (hostMatches(url, ['novelquickapp.com'])) {
    return parseHongguoShare(inputUrl);
  }
  const playerMatch = url.match(/\/player\/(\d{10,25})(?:\/(v1_[A-Za-z0-9_-]+))?/);
  if (playerMatch) {
    return parseHongguoPlayer(inputUrl, playerMatch[1], playerMatch[2] || '');
  }
  const detailMatch = url.match(/[?&]series_id=(\d{10,25})/);
  if (detailMatch) {
    return parseHongguoDetail(inputUrl, detailMatch[1]);
  }
  return {
    ok: false,
    errorCode: 'bad_link',
    error: '没认出这个红果链接，请粘贴 App 里复制的分享链接，或播放页/详情页链接。',
  };
}

/** 纯函数：红果评论一条收成与抖音评论相同的形状，前端评论卡共用。 */
function normalizeHongguoComment(c) {
  if (!c || typeof c !== 'object') return null;
  return {
    cid: String(c.id || ''),
    text: typeof c.content === 'string' ? c.content : '',
    createTime: Number(c.create_time) || null,
    diggCount: Number(c.digg_count) || 0,
    replyCount: Number(c.reply_count) || 0,
    ipLabel: '',
    author: {
      name: typeof c.user_name === 'string' ? c.user_name : '',
      avatar: typeof c.user_avatar === 'string' ? toHttps(c.user_avatar) : '',
      uniqueId: '',
    },
    images: [],
  };
}

/** 纯函数：解析红果评论接口返回，形状不对返回 null，调用方如实报错。 */
function parseHongguoCommentsData(data) {
  if (!data || typeof data !== 'object' || data.isSuccess !== true) return null;
  const d = data.data;
  if (!d || typeof d !== 'object' || !Array.isArray(d.items)) return null;
  return {
    comments: d.items.map(normalizeHongguoComment).filter(Boolean),
    hasMore: !!d.has_more,
    cursor: Number(d.next_offset) || 0,
    total: Number(d.total_count) || 0,
  };
}

/**
 * 拉一页红果评论。scope=series 时 groupId=seriesId，scope=episode 时 groupId=videoId；
 * cursor 是 offset。返回形状与 fetchDouyinComments 一致。
 */
async function fetchHongguoComments(seriesId, groupId, scope, cursor) {
  const sid = String(seriesId === undefined || seriesId === null ? '' : seriesId).trim();
  const gid = String(groupId === undefined || groupId === null ? '' : groupId).trim();
  const sc = scope === 'episode' ? 'episode' : 'series';
  const cur = cursor === undefined || cursor === null || cursor === '' ? 0 : Number(cursor);
  if (!/^\d+$/.test(sid) || !/^(\d+|v1_[A-Za-z0-9_-]+)$/.test(gid) || !Number.isInteger(cur) || cur < 0) {
    return {
      ok: false,
      errorCode: 'bad_params',
      error: '评论参数不对：series_id 要是纯数字，cursor 要是非负整数。',
    };
  }
  const url =
    'https://hongguoduanju.com/api/pc/comments' +
    '?series_id=' + sid +
    '&group_id=' + gid +
    '&scope=' + sc +
    '&offset=' + cur +
    '&count=20';
  let page = null;
  try {
    const r = await getJson(url, {
      'User-Agent': DESKTOP_UA,
      Referer: 'https://hongguoduanju.com/',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Accept: 'application/json, text/plain, */*',
    });
    if (r.status === 200) page = parseHongguoCommentsData(r.data);
  } catch (e) {
    page = null;
  }
  if (!page) {
    return {
      ok: false,
      errorCode: 'comments_unavailable',
      error: '红果评论没拉到，稍后再试一次。',
    };
  }
  return {
    ok: true,
    platform: 'hongguo',
    seriesId: sid,
    comments: page.comments,
    hasMore: page.hasMore,
    cursor: page.cursor,
    total: page.total,
  };
}

// ---------- 头条 / 皮皮虾 / 好看 / 央视频 / 腾讯频道评论 ----------
// 2026-12-25 逐平台实测（免登录、免签名、服务端直连；Vercel IP 上线后复测）：
// - 今日头条 / 皮皮虾共用头条系 tab_comments（aid 13 / 1319，皮皮虾用 13
//   返回 0，必须换 1319），offset 翻页；reply_list 能拉楼中楼原文。
// - 好看视频 comment/get 用 vid 当 url_key（页面 comment_id 是假钥匙），
//   pn 翻页，reply_list 内嵌回复（chilc_rn 控制条数，拼写照抄上游）。
// - 央视频 comment.yangshipin.cn 纯 GET，pageContext 游标，只有回复数。
// - 腾讯频道 pd.qq.com noauth BFF，attchInfo 游标，vecReply 内嵌回复；
//   body 里别带 needInsertComment/render_sticker 布尔值（服务端解码报错），
//   userId 可省略，channelSign.guild_number 必填。
// 归一形状与抖音/红果一致，另加 replies（内嵌回复）与 replyToName；
// cursor 是不透明值（offset 数字或游标字符串），前端原样回传。

function commentBadParams(error) {
  return { ok: false, errorCode: 'bad_params', error };
}

function commentUnavailable(name) {
  return {
    ok: false,
    errorCode: 'comments_unavailable',
    error: name + '评论没拉到，稍后再试一次。',
  };
}

/** 评论正文清洗：去 HTML 标签、解实体（复用微博清洗）。 */
function commentText(v) {
  return typeof v === 'string' ? stripWeiboHtml(v) : '';
}

function commentNum(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** epoch 秒（个别接口给毫秒或字符串），归一成秒；拿不到给 null。 */
function commentTime(v) {
  let n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n > 100000000000) n = Math.floor(n / 1000);
  return Math.floor(n);
}

function commentAvatar(v) {
  return typeof v === 'string' && v ? toHttps(decodeEntities(v)) : '';
}

/**
 * 评论配图归一：各平台字段形状不一（字符串 / {url} / {url_list:[{url}]} /
 * {large_url} 等），防御式提取、去重，只留 http(s) 地址。
 */
function extractCommentImages() {
  const out = [];
  const seen = new Set();
  const push = (url, width, height) => {
    if (typeof url !== 'string' || !url) return;
    const u = toHttps(decodeEntities(url));
    if (!/^https?:\/\//i.test(u) || seen.has(u)) return;
    seen.add(u);
    out.push({ url: u, width: commentNum(width) || null, height: commentNum(height) || null });
  };
  const walk = (node, depth) => {
    if (!node || depth > 3) return;
    if (typeof node === 'string') {
      push(node);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((x) => walk(x, depth + 1));
      return;
    }
    if (typeof node !== 'object') return;
    const direct =
      node.url || node.large_url || node.origin_url || node.thumb_url || node.src || node.uri;
    if (typeof direct === 'string') push(direct, node.width, node.height);
    if (Array.isArray(node.url_list)) {
      node.url_list.forEach((x) => {
        if (typeof x === 'string') push(x, node.width, node.height);
        else if (x && typeof x === 'object') push(x.url, x.width || node.width, x.height || node.height);
      });
    }
    if (Array.isArray(node.images)) walk(node.images, depth + 1);
    if (Array.isArray(node.image_list)) walk(node.image_list, depth + 1);
  };
  for (let i = 0; i < arguments.length; i++) walk(arguments[i], 0);
  return out;
}

/** offset 型 cursor 校验：空 = 0，非负整数才合法，否则 null。 */
function parseCommentOffset(cursor) {
  if (cursor === undefined || cursor === null || cursor === '') return 0;
  const n = Number(cursor);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

function commentHeaders(referer) {
  return {
    'User-Agent': MOBILE_UA,
    Referer: referer,
    'Accept-Language': 'zh-CN,zh;q=0.9',
    Accept: 'application/json, text/plain, */*',
  };
}

// ----- 今日头条 / 皮皮虾（头条系 tab_comments + reply_list） -----

const TOUTIAO_FAMILY_COMMENTS = {
  toutiao: { aid: 13, name: '今日头条', referer: (gid) => 'https://m.toutiao.com/video/' + gid + '/' },
  pipixia: { aid: 1319, name: '皮皮虾', referer: () => 'https://h5.pipix.com/' },
};
const TOUTIAO_COMMENT_COUNT = 50;

/** 纯函数：头条系一条评论（顶层 data[].comment 与回复 data.data[] 两种形状）。 */
function normalizeToutiaoComment(c) {
  if (!c || typeof c !== 'object') return null;
  const user = c.user && typeof c.user === 'object' ? c.user : null;
  const replyTo = c.reply_to_comment && typeof c.reply_to_comment === 'object' ? c.reply_to_comment : null;
  const replyToUser = replyTo && replyTo.user && typeof replyTo.user === 'object' ? replyTo.user : null;
  const embedded = (Array.isArray(c.reply_list) ? c.reply_list : [])
    .map((r) => normalizeToutiaoComment(r && r.comment ? r.comment : r))
    .filter(Boolean);
  return {
    cid: String(c.id_str || c.id || ''),
    text: commentText(c.text || c.content || ''),
    createTime: commentTime(c.create_time),
    diggCount: commentNum(c.digg_count),
    replyCount: commentNum(c.reply_count),
    ipLabel: typeof c.publish_loc_info === 'string' ? c.publish_loc_info : '',
    author: {
      name: c.user_name || (user && (user.name || user.screen_name)) || '',
      avatar: commentAvatar(c.user_profile_image_url || (user && user.avatar_url) || ''),
      uniqueId: c.user_id != null ? String(c.user_id) : user && user.user_id != null ? String(user.user_id) : '',
    },
    images: extractCommentImages(
      c.large_image_list,
      c.thumb_image_list,
      c.multi_media && c.multi_media.images,
      c.multi_media && c.multi_media.image_list
    ),
    replies: embedded,
    replyToName:
      (replyTo && (replyTo.user_name || (replyToUser && (replyToUser.name || replyToUser.screen_name)))) || '',
  };
}

/** 纯函数：tab_comments 顶层评论页。形状不对返回 null；0 评论时 data 可能缺失。 */
function parseToutiaoCommentsData(data, offset) {
  if (!data || typeof data !== 'object') return null;
  if (data.err_no !== undefined && Number(data.err_no) !== 0) return null;
  if (!Array.isArray(data.data)) {
    if (data.total_number !== undefined && commentNum(data.total_number) === 0) {
      return { comments: [], hasMore: false, cursor: offset, total: 0 };
    }
    return null;
  }
  const comments = data.data
    .map((x) => normalizeToutiaoComment(x && x.comment ? x.comment : x))
    .filter(Boolean);
  const echoed = Number(data.offset);
  let cursor = Number.isFinite(echoed) && echoed > offset ? echoed : offset + comments.length;
  if (data.has_more && cursor <= offset) cursor = offset + TOUTIAO_COMMENT_COUNT;
  return {
    comments,
    hasMore: !!data.has_more && comments.length > 0,
    cursor,
    total: commentNum(data.total_number),
  };
}

/** 纯函数：reply_list 楼中楼页。形状不对返回 null；0 回复时 data.data 可能缺失。 */
function parseToutiaoRepliesData(data, offset) {
  const d = data && typeof data === 'object' ? data.data : null;
  if (!d || typeof d !== 'object') return null;
  if (data.err_no !== undefined && Number(data.err_no) !== 0) return null;
  if (!Array.isArray(d.data)) {
    if (d.total_count !== undefined && commentNum(d.total_count) === 0) {
      return { comments: [], hasMore: false, cursor: offset, total: 0 };
    }
    return null;
  }
  const comments = d.data.map(normalizeToutiaoComment).filter(Boolean);
  const echoed = Number(d.offset);
  let cursor = Number.isFinite(echoed) && echoed > offset ? echoed : offset + comments.length;
  if (d.has_more && cursor <= offset) cursor = offset + TOUTIAO_COMMENT_COUNT;
  return {
    comments,
    hasMore: !!d.has_more && comments.length > 0,
    cursor,
    total: commentNum(d.total_count),
  };
}

async function fetchToutiaoFamilyComments(platform, groupId, cursor, repliesFor) {
  const cfg = TOUTIAO_FAMILY_COMMENTS[platform];
  const gid = String(groupId == null ? '' : groupId).trim();
  const parentId = String(repliesFor == null ? '' : repliesFor).trim();
  const offset = parseCommentOffset(cursor);
  if (!cfg || !/^\d+$/.test(gid) || offset === null || (parentId && !/^\d+$/.test(parentId))) {
    return commentBadParams('评论参数不对：作品 ID 要是纯数字，cursor 要是非负整数。');
  }
  const url = parentId
    ? 'https://www.toutiao.com/2/comment/v2/reply_list/?id=' + parentId +
      '&tab_index=0&count=' + TOUTIAO_COMMENT_COUNT + '&offset=' + offset +
      '&aid=' + cfg.aid + '&stick_reply_id='
    : 'https://api.toutiaoapi.com/article/v4/tab_comments/?group_id=' + gid +
      '&tab_index=0&aid=' + cfg.aid + '&count=' + TOUTIAO_COMMENT_COUNT +
      '&offset=' + offset + '&avatar_use_awebp=true&enter_comment_id=';
  let page = null;
  try {
    const r = await getJson(url, commentHeaders(cfg.referer(gid)));
    if (r.status === 200) {
      page = parentId ? parseToutiaoRepliesData(r.data, offset) : parseToutiaoCommentsData(r.data, offset);
    }
  } catch (e) {
    page = null;
  }
  if (!page) return commentUnavailable(cfg.name);
  return {
    ok: true,
    platform,
    noteId: gid,
    repliesFor: parentId || undefined,
    comments: page.comments,
    hasMore: page.hasMore,
    cursor: page.cursor,
    total: page.total,
  };
}

function fetchToutiaoComments(groupId, cursor, repliesFor) {
  return fetchToutiaoFamilyComments('toutiao', groupId, cursor, repliesFor);
}

function fetchPipixiaComments(itemId, cursor, repliesFor) {
  return fetchToutiaoFamilyComments('pipixia', itemId, cursor, repliesFor);
}

// ----- 好看视频 -----

/** 纯函数：好看一条评论（含内嵌 reply_list，递归一层）。 */
function normalizeHaokanComment(c) {
  if (!c || typeof c !== 'object') return null;
  return {
    cid: String(c.reply_id || ''),
    text: commentText(c.content || ''),
    createTime: commentTime(c.create_time),
    diggCount: commentNum(c.like_count),
    replyCount: commentNum(c.reply_count),
    ipLabel: typeof c.area === 'string' ? c.area : '',
    author: {
      name: typeof c.uname === 'string' ? c.uname : '',
      avatar: commentAvatar(c.avatar || ''),
      uniqueId: c.third_id ? String(c.third_id) : c.user_id ? String(c.user_id) : '',
    },
    images: extractCommentImages(c.image_list),
    replies: (Array.isArray(c.reply_list) ? c.reply_list : [])
      .map(normalizeHaokanComment)
      .filter(Boolean),
    replyToName: typeof c.receiver_name === 'string' ? c.receiver_name : '',
  };
}

/** 纯函数：好看评论页。cursor 是下一页 pn；形状不对返回 null；0 评论时 list 可能缺失。 */
function parseHaokanCommentsData(data, pn) {
  if (!data || typeof data !== 'object' || Number(data.status) !== 0) return null;
  const d = data.data;
  if (!d || typeof d !== 'object') return null;
  if (!Array.isArray(d.list)) {
    if (d.comment_count !== undefined && commentNum(d.comment_count) === 0) {
      return { comments: [], hasMore: false, cursor: pn, total: 0 };
    }
    return null;
  }
  const comments = d.list.map(normalizeHaokanComment).filter(Boolean);
  return {
    comments,
    hasMore: !d.is_over && comments.length > 0,
    cursor: pn + 1,
    total: commentNum(d.comment_count),
  };
}

async function fetchHaokanComments(vid, cursor) {
  const id = String(vid == null ? '' : vid).trim();
  const cur = parseCommentOffset(cursor);
  if (!/^\d{10,25}$/.test(id) || cur === null) {
    return commentBadParams('评论参数不对：好看视频 ID 要是纯数字，cursor 要是非负整数。');
  }
  const pn = cur <= 1 ? 1 : cur;
  const url =
    'https://haokan.baidu.com/haokan/ui-web/comment/get?url_key=' + id +
    '&pn=' + pn + '&rn=20&type=0&chilc_rn=3';
  let page = null;
  try {
    const r = await getJson(url, commentHeaders('https://haokan.baidu.com/v?vid=' + id));
    if (r.status === 200) page = parseHaokanCommentsData(r.data, pn);
  } catch (e) {
    page = null;
  }
  if (!page) return commentUnavailable('好看视频');
  return {
    ok: true,
    platform: 'haokan',
    noteId: id,
    comments: page.comments,
    hasMore: page.hasMore,
    cursor: page.cursor,
    total: page.total,
  };
}

// ----- 央视频 -----

/** 纯函数：央视频一条评论（只有回复数，没有回复原文）。 */
function normalizeYangshipinComment(c) {
  if (!c || typeof c !== 'object') return null;
  const user = c.userinfo && typeof c.userinfo === 'object' ? c.userinfo : {};
  return {
    cid: String(c.commentId || ''),
    text: commentText(c.content || ''),
    createTime: commentTime(c.time),
    diggCount: commentNum(c.up),
    replyCount: commentNum(c.repnum),
    ipLabel: '',
    author: {
      name: typeof user.nickname === 'string' ? user.nickname : '',
      avatar: commentAvatar(user.headImgUrl || ''),
      uniqueId: user.vuid ? String(user.vuid) : '',
    },
    images: [],
    replies: [],
    replyToName: '',
  };
}

/**
 * 纯函数：央视频评论页。cursor 是 paging.pageContext；形状不对返回 null。
 * 0 评论时上游只回 errCode=0 + commentNum=0、不带 comments 数组（2026-12-25
 * 线上实测 k000082c063），这是成功空列表，不是拉取失败。
 */
function parseYangshipinCommentsData(data) {
  const d = data && typeof data === 'object' ? data.data : null;
  if (!d || typeof d !== 'object' || Number(d.errCode) !== 0) return null;
  if (!Array.isArray(d.comments)) {
    if (d.commentNum !== undefined && commentNum(d.commentNum) === 0) {
      return { comments: [], hasMore: false, cursor: '', total: 0 };
    }
    return null;
  }
  const paging = d.paging && typeof d.paging === 'object' ? d.paging : {};
  const cursor = typeof paging.pageContext === 'string' ? paging.pageContext : '';
  const comments = d.comments.map(normalizeYangshipinComment).filter(Boolean);
  return {
    comments,
    hasMore: Number(paging.hasNextPage) === 1 && !!cursor && comments.length > 0,
    cursor,
    total: commentNum(d.commentNum),
  };
}

async function fetchYangshipinComments(vid, cursor) {
  const id = String(vid == null ? '' : vid).trim();
  const cur = cursor == null ? '' : String(cursor).trim();
  if (!/^[A-Za-z0-9]{5,30}$/.test(id) || cur.length > 128 || !/^[A-Za-z0-9_-]*$/.test(cur)) {
    return commentBadParams('评论参数不对：央视频 ID 或 cursor 格式不对。');
  }
  const url =
    'https://comment.yangshipin.cn/web/video_comment_list?raw=1&pageContext=' +
    encodeURIComponent(cur) + '&vid=' + encodeURIComponent(id) +
    '&objectType=0&objectId=&targetId=1';
  let page = null;
  try {
    const r = await getJson(
      url,
      commentHeaders('https://m.yangshipin.cn/video?type=0&vid=' + id)
    );
    if (r.status === 200) page = parseYangshipinCommentsData(r.data);
  } catch (e) {
    page = null;
  }
  if (!page) return commentUnavailable('央视频');
  return {
    ok: true,
    platform: 'yangshipin',
    noteId: id,
    comments: page.comments,
    hasMore: page.hasMore,
    cursor: page.cursor,
    total: page.total,
  };
}

// ----- 腾讯频道 -----

/** richContents.contents 各段取可读文本拼起来（@、话题、表情占位等防御式）。 */
function pindaoRichText(rich) {
  const contents = rich && Array.isArray(rich.contents) ? rich.contents : [];
  const parts = [];
  const pick = (obj) => {
    if (!obj || typeof obj !== 'object') return '';
    return obj.text || obj.nick || obj.name || obj.title || obj.desc || '';
  };
  contents.forEach((seg) => {
    if (!seg || typeof seg !== 'object') return;
    const t =
      pick(seg.text_content) ||
      pick(seg.at_content) ||
      pick(seg.topic_content) ||
      pick(seg.emoji_content) ||
      pick(seg.url_content) ||
      pick(seg.channel_content) ||
      pick(seg.guild_content) ||
      pick(seg.group_content) ||
      pick(seg.icon_content);
    if (t) parts.push(String(t));
  });
  return commentText(parts.join(''));
}

function pindaoRichImages(c) {
  const rich = c.richContents && typeof c.richContents === 'object' ? c.richContents : {};
  const sticker =
    rich.sticker && rich.sticker.custom_face && typeof rich.sticker.custom_face === 'object'
      ? rich.sticker.custom_face
      : null;
  return extractCommentImages(
    c.images,
    rich.images,
    sticker && sticker.origin_image_url
      ? [{ url: sticker.origin_image_url, width: sticker.pic_width, height: sticker.pic_height }]
      : []
  );
}

/** 纯函数：腾讯频道一条评论（含 vecReply 内嵌回复，递归一层）。 */
function normalizePindaoComment(c) {
  if (!c || typeof c !== 'object') return null;
  const user = c.postUser && typeof c.postUser === 'object' ? c.postUser : {};
  const icon = user.icon && typeof user.icon === 'object' ? user.icon : {};
  const rich = c.richContents && typeof c.richContents === 'object' ? c.richContents : {};
  const images = pindaoRichImages(c);
  let text = pindaoRichText(rich);
  // 表情图已经作为配图展示，正文里的占位词就不用再念一遍。
  if (images.length) text = text.replace(/\[动画表情\]/g, '').trim();
  return {
    cid: String(c.id || ''),
    text,
    createTime: commentTime(c.createTime),
    diggCount: commentNum(c.likeInfo && c.likeInfo.count),
    replyCount: commentNum(c.replyCount),
    ipLabel:
      (typeof rich.ip_location_province === 'string' && rich.ip_location_province) ||
      (typeof c.ip_location_province === 'string' && c.ip_location_province) ||
      '',
    author: {
      name: typeof user.nick === 'string' ? user.nick : '',
      avatar: commentAvatar(icon.iconUrl || icon.iconUrl100 || icon.iconUrl640 || ''),
      uniqueId: user.uin ? String(user.uin) : '',
    },
    images,
    replies: (Array.isArray(c.vecReply) ? c.vecReply : [])
      .map(normalizePindaoComment)
      .filter(Boolean),
    replyToName: '',
  };
}

/** 纯函数：腾讯频道评论页。cursor 是 attchInfo；形状不对返回 null；0 评论时 vecComment 可能缺失。 */
function parsePindaoCommentsData(data) {
  if (!data || typeof data !== 'object' || Number(data.retcode) !== 0) return null;
  const d = data.data;
  if (!d || typeof d !== 'object') return null;
  if (!Array.isArray(d.vecComment)) {
    if (d.totalNum !== undefined && commentNum(d.totalNum) === 0) {
      return { comments: [], hasMore: false, cursor: '', total: 0 };
    }
    return null;
  }
  const comments = d.vecComment.map(normalizePindaoComment).filter(Boolean);
  const cursor = typeof d.attchInfo === 'string' ? d.attchInfo : '';
  return {
    comments,
    hasMore: Number(d.isFinish) !== 1 && !!cursor && comments.length > 0,
    cursor,
    total: commentNum(d.totalNum),
  };
}

async function fetchPindaoComments(feedId, guildNumber, posterUserId, cursor) {
  const fid = String(feedId == null ? '' : feedId).trim();
  const guild = String(guildNumber == null ? '' : guildNumber).trim();
  const poster = String(posterUserId == null ? '' : posterUserId).trim();
  const cur = cursor == null ? '' : String(cursor);
  if (
    !/^B_[0-9a-fA-F]+X60$/.test(fid) ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(guild) ||
    (poster && !/^\d{5,25}$/.test(poster)) ||
    cur.length > 4096
  ) {
    return commentBadParams('评论参数不对：腾讯频道帖子 ID 或频道号格式不对。');
  }
  const body = {
    feedId: fid,
    listNum: 20,
    from: 1,
    src: 0,
    attchInfo: cur,
    channelSign: { guild_number: guild },
    rankingType: 1,
    replyListNum: 3,
  };
  if (poster) body.userId = poster;
  let page = null;
  try {
    const r = await postJson(
      'https://pd.qq.com/bs/gotrpc/noauth/trpc.qchannel.commreader.ComReader/GetFeedComments',
      body,
      FETCH_TIMEOUT_MS,
      {
        'User-Agent': MOBILE_UA,
        Referer: 'https://pd.qq.com/g/' + guild + '/post/' + fid,
        'Accept-Language': 'zh-CN,zh;q=0.9',
        Accept: 'application/json, text/plain, */*',
        'X-QQ-Client-AppId': '537246381',
        'x-oidb': '{"uint32_command":"0x110d","uint32_service_type":15}',
      }
    );
    if (r.status === 200) page = parsePindaoCommentsData(r.data);
  } catch (e) {
    page = null;
  }
  if (!page) return commentUnavailable('腾讯频道');
  return {
    ok: true,
    platform: 'pindao',
    noteId: fid,
    comments: page.comments,
    hasMore: page.hasMore,
    cursor: page.cursor,
    total: page.total,
  };
}

// ---------- B站 / 微博 / 最右 / 绿洲 / 美拍评论（热评，诚实标注上限） ----------
// 2026-12-25 逐平台实测（免登录、免签名、服务端直连；Vercel IP 上线后复测）：
// - B站匿名顶层封顶热门 3 条（WBI 签名也不放宽），但这 3 条的楼中楼可全量翻页。
// - 微博自铸匿名访客 cookie 后只能看前 2 页（20 条），第 3 页起跳登录。
// - 最右只有 15 条热评（每条内嵌 2 条子回复），无分页。
// - 绿洲 / 美拍只有 SSR 内嵌的 3 条精彩/热门评论，无分页；评论接口现抓
//   分享页（不嵌进解析结果：历史记录只存 noteId 就能重拉，头像签名也不会过期）。
// 归一形状与抖音/第一批一致；total 拿不到时给 null（绿洲），前端不编总数。

// ----- 哔哩哔哩 -----

const BILIBILI_COMMENT_PAGE_SIZE = 20;

/** 纯函数：B站一条评论（含内嵌 replies，递归一层）。 */
function normalizeBilibiliComment(c, depth) {
  if (!c || typeof c !== 'object') return null;
  const member = c.member && typeof c.member === 'object' ? c.member : {};
  const content = c.content && typeof c.content === 'object' ? c.content : {};
  const pictures = Array.isArray(content.pictures) ? content.pictures : [];
  return {
    cid: String(c.rpid_str || c.rpid || ''),
    text: commentText(content.message || ''),
    createTime: commentTime(c.ctime),
    diggCount: commentNum(c.like),
    replyCount: commentNum(c.rcount),
    ipLabel: '',
    author: {
      name: typeof member.uname === 'string' ? member.uname : '',
      avatar: commentAvatar(member.avatar || ''),
      uniqueId: member.mid ? String(member.mid) : '',
    },
    images: extractCommentImages(
      pictures.map((p) =>
        p && typeof p === 'object'
          ? { url: p.img_src, width: p.img_width, height: p.img_height }
          : p
      )
    ),
    replies:
      depth > 0
        ? []
        : (Array.isArray(c.replies) ? c.replies : [])
            .map((r) => normalizeBilibiliComment(r, 1))
            .filter(Boolean),
    replyToName: '',
  };
}

/**
 * 纯函数：B站评论页。顶层匿名封顶 3 条、hasMore 恒 false（不假装能翻）；
 * 楼中楼按 page.count 判断翻页，replies 为 null 是翻到底的正常形状。
 */
function parseBilibiliCommentsData(data, pn, isReplies) {
  if (!data || typeof data !== 'object' || Number(data.code) !== 0) return null;
  const d = data.data;
  if (!d || typeof d !== 'object') return null;
  const list = Array.isArray(d.replies) ? d.replies : null;
  if (!list && d.replies !== null && d.replies !== undefined) return null;
  const comments = (list || []).map((c) => normalizeBilibiliComment(c, 0)).filter(Boolean);
  const page = d.page && typeof d.page === 'object' ? d.page : {};
  const total = commentNum(page.count);
  if (!isReplies) {
    return { comments, hasMore: false, cursor: 1, total };
  }
  return {
    comments,
    hasMore: comments.length > 0 && pn * BILIBILI_COMMENT_PAGE_SIZE < total,
    cursor: pn + 1,
    total,
  };
}

/** BV 号换 aid（评论 oid）：view 接口带 buvid3，被拦时重注册一次再试。 */
async function resolveBilibiliAid(bvid) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const buvid3 = await getBilibiliBuvid3(attempt > 0);
    const r = await getBilibiliJson(
      'https://api.bilibili.com/x/web-interface/view?bvid=' + bvid,
      FETCH_TIMEOUT_MS,
      buvid3,
      'https://www.bilibili.com/video/' + bvid
    );
    if (r.json && r.json.code === 0 && r.json.data && r.json.data.aid) {
      return String(r.json.data.aid);
    }
    if (r.json && (r.json.code === -404 || r.json.code === 62002)) return '';
  }
  return '';
}

async function fetchBilibiliComments(bvid, cursor, repliesFor, aidInput) {
  const bv = String(bvid == null ? '' : bvid).trim();
  const root = String(repliesFor == null ? '' : repliesFor).trim();
  let aid = String(aidInput == null ? '' : aidInput).trim();
  const cur = parseCommentOffset(cursor);
  if (
    !/^BV[0-9A-Za-z]{10}$/.test(bv) ||
    cur === null ||
    (root && !/^\d+$/.test(root)) ||
    (aid && !/^\d+$/.test(aid))
  ) {
    return commentBadParams('评论参数不对：B站 BV 号或 cursor 格式不对。');
  }
  if (!aid) {
    try {
      aid = await resolveBilibiliAid(bv);
    } catch (e) {
      aid = '';
    }
  }
  if (!aid) return commentUnavailable('B站');
  const pn = cur <= 1 ? 1 : cur;
  const url = root
    ? 'https://api.bilibili.com/x/v2/reply/reply?pn=' + pn +
      '&type=1&oid=' + aid + '&ps=' + BILIBILI_COMMENT_PAGE_SIZE + '&root=' + root
    : 'https://api.bilibili.com/x/v2/reply?pn=1&type=1&oid=' + aid +
      '&ps=' + BILIBILI_COMMENT_PAGE_SIZE + '&sort=1';
  let page = null;
  for (let attempt = 0; attempt < 2 && !page; attempt++) {
    try {
      const buvid3 = attempt > 0 ? await getBilibiliBuvid3(true) : undefined;
      const r = await getBilibiliJson(
        url,
        FETCH_TIMEOUT_MS,
        buvid3,
        'https://www.bilibili.com/video/' + bv
      );
      if (r.status === 200 && r.json) {
        page = parseBilibiliCommentsData(r.json, pn, !!root);
        // 被风控（412 / -412）时带新 buvid3 再试一次，其余失败如实报错。
        if (!page && r.status !== 412 && Number(r.json.code) !== -412) break;
      } else if (r.status !== 412) {
        break;
      }
    } catch (e) {
      page = null;
      break;
    }
  }
  if (!page) return commentUnavailable('B站');
  return {
    ok: true,
    platform: 'bilibili',
    noteId: bv,
    aid,
    repliesFor: root || undefined,
    comments: page.comments,
    hasMore: page.hasMore,
    cursor: page.cursor,
    total: page.total,
  };
}

// ----- 微博 -----

/** 纯函数：微博一条评论（扁平列表，reply_text 是被回复的原评论）。 */
function normalizeWeiboComment(c) {
  if (!c || typeof c !== 'object') return null;
  const user = c.user && typeof c.user === 'object' ? c.user : {};
  let text = commentText(c.text || '');
  const parentText = c.reply_id ? commentText(c.reply_text || '') : '';
  if (parentText && text.indexOf(parentText) === -1) {
    text = text ? text + '\n原评论：' + parentText : '原评论：' + parentText;
  }
  let createTime = null;
  if (typeof c.created_at === 'string' && c.created_at) {
    const t = Date.parse(c.created_at.replace(/-/g, '/'));
    if (Number.isFinite(t) && t > 0) createTime = Math.floor(t / 1000);
  }
  return {
    cid: c.id ? String(c.id) : '',
    text,
    createTime,
    diggCount: commentNum(c.like_counts),
    replyCount: 0,
    ipLabel:
      typeof c.source === 'string' ? c.source.replace(/^来自/, '').trim() : '',
    author: {
      name: typeof user.screen_name === 'string' ? user.screen_name : '',
      avatar: commentAvatar(user.profile_image_url || ''),
      uniqueId: user.id ? String(user.id) : '',
    },
    images: [],
    replies: [],
    replyToName: '',
  };
}

/** 纯函数：微博评论页。访客只能看前 2 页，hasMore 到第 2 页为止。 */
function parseWeiboCommentsData(data, page) {
  if (!data || typeof data !== 'object' || Number(data.ok) !== 1) return null;
  const d = data.data;
  if (!d || typeof d !== 'object' || !Array.isArray(d.data)) return null;
  const comments = d.data.map(normalizeWeiboComment).filter(Boolean);
  const total = commentNum(d.total_number);
  return {
    comments,
    hasMore: page < 2 && comments.length > 0 && page * 10 < total,
    cursor: page + 1,
    total,
  };
}

async function fetchWeiboCommentsOnce(statusId, page, cookie) {
  const headers = {
    'User-Agent': MOBILE_UA,
    Accept: 'application/json',
    Referer: 'https://m.weibo.cn/status/' + statusId,
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
  if (cookie) headers.Cookie = cookie;
  const r = await getText(
    'https://m.weibo.cn/api/comments/show?id=' + statusId + '&page=' + page,
    'https://m.weibo.cn/status/' + statusId,
    FETCH_TIMEOUT_MS,
    headers,
    'manual'
  );
  if (r.status !== 200) return null;
  return parseWeiboCommentsData(safeJsonParse(r.text), page);
}

/**
 * 拉一页微博评论：每次现铸匿名访客 cookie（不复用解析那份缓存，避免
 * 评论翻页把解析会话顶掉），失败再现铸一次重试。第 3 页起是登录墙，
 * 参数层直接拦住，不去撞。
 */
async function fetchWeiboComments(statusId, cursor) {
  const id = String(statusId == null ? '' : statusId).trim();
  const cur = parseCommentOffset(cursor);
  if (!/^\d{10,25}$/.test(id) || cur === null || cur > 2) {
    return commentBadParams('评论参数不对：微博帖子 ID 要是纯数字，cursor 只能到第 2 页。');
  }
  const page = cur <= 1 ? 1 : 2;
  let result = null;
  for (let attempt = 0; attempt < 2 && !result; attempt++) {
    try {
      const cookie = weiboVisitorCookie(await weiboGenVisitor2());
      if (!cookie) continue;
      result = await fetchWeiboCommentsOnce(id, page, cookie);
    } catch (e) {
      result = null;
    }
  }
  if (!result) return commentUnavailable('微博');
  return {
    ok: true,
    platform: 'weibo',
    noteId: id,
    comments: result.comments,
    hasMore: result.hasMore,
    cursor: result.cursor,
    total: result.total,
  };
}

// ----- 最右 -----

function zuiyouAvatarUrl(c) {
  const urls = c && c.avatar_urls && typeof c.avatar_urls === 'object' ? c.avatar_urls : {};
  const pick = (node) =>
    node && Array.isArray(node.urls) && typeof node.urls[0] === 'string' ? node.urls[0] : '';
  const got = pick(urls.aspect_low) || pick(urls.origin);
  if (got) return commentAvatar(got);
  if (c && /^\d+$/.test(String(c.avatar || ''))) {
    return 'https://tbfile.izuiyou.com/account/avatar/id/' + c.avatar + '/sz/228';
  }
  return '';
}

function zuiyouCommentImages(imgs) {
  const out = [];
  (Array.isArray(imgs) ? imgs : []).forEach((img) => {
    if (!img || typeof img !== 'object') return;
    const urls = img.urls && typeof img.urls === 'object' ? img.urls : {};
    const pick = (node) =>
      node && Array.isArray(node.urls) && typeof node.urls[0] === 'string' ? node.urls[0] : '';
    const url = pick(urls['540']) || pick(urls['360']);
    if (url) {
      out.push({
        url: toHttps(decodeEntities(url)),
        width: commentNum(img.w) || null,
        height: commentNum(img.h) || null,
      });
    }
  });
  return out;
}

/** 纯函数：最右一条热评（含内嵌 subreview 子回复）。 */
function normalizeZuiyouComment(c) {
  if (!c || typeof c !== 'object') return null;
  return {
    cid: c.id ? String(c.id) : '',
    text: commentText(c.review || ''),
    createTime: commentTime(c.ct || c.st),
    diggCount: commentNum(c.likes),
    replyCount: commentNum(c.subreviewcnt),
    ipLabel: '',
    author: {
      name: typeof c.mname === 'string' ? c.mname : '',
      avatar: zuiyouAvatarUrl(c),
      uniqueId: c.mid ? String(c.mid) : '',
    },
    images: zuiyouCommentImages(c.imgs),
    replies: (Array.isArray(c.subreview) ? c.subreview : [])
      .map((r) => {
        if (!r || typeof r !== 'object') return null;
        return {
          cid: r.id ? String(r.id) : '',
          text: commentText(r.review || ''),
          createTime: commentTime(r.ct || r.st),
          diggCount: commentNum(r.likes),
          replyCount: 0,
          ipLabel: '',
          author: {
            name: typeof r.mname === 'string' ? r.mname : '',
            avatar: zuiyouAvatarUrl(r),
            uniqueId: r.mid ? String(r.mid) : '',
          },
          images: zuiyouCommentImages(r.imgs),
          replies: [],
          replyToName: typeof r.sname === 'string' ? r.sname : '',
        };
      })
      .filter(Boolean),
    replyToName: '',
  };
}

/** 纯函数：最右 detail_h5 返回。只有热评、无分页，hasMore 恒 false。 */
function parseZuiyouCommentsData(data) {
  if (!data || typeof data !== 'object' || Number(data.ret) !== 1) return null;
  const d = data.data;
  if (!d || typeof d !== 'object' || !Array.isArray(d.hotreviews)) return null;
  const post = d.post && typeof d.post === 'object' ? d.post : {};
  return {
    comments: d.hotreviews.map(normalizeZuiyouComment).filter(Boolean),
    hasMore: false,
    cursor: 1,
    total: commentNum(post.reviews),
  };
}

async function fetchZuiyouComments(pid, cursor) {
  const id = String(pid == null ? '' : pid).trim();
  const cur = parseCommentOffset(cursor);
  if (!/^\d{5,25}$/.test(id) || cur === null) {
    return commentBadParams('评论参数不对：最右作品 ID 要是纯数字。');
  }
  let page = null;
  try {
    const r = await postJson(
      'https://h5.izuiyou.com/hybrid/api/post/detail_h5',
      { pid: Number(id), h_av: '100' },
      FETCH_TIMEOUT_MS,
      commentHeaders('https://h5.izuiyou.com/detail/' + id)
    );
    if (r.status === 200) page = parseZuiyouCommentsData(r.data);
  } catch (e) {
    page = null;
  }
  if (!page) return commentUnavailable('最右');
  return {
    ok: true,
    platform: 'zuiyou',
    noteId: id,
    comments: page.comments,
    hasMore: false,
    cursor: page.cursor,
    total: page.total,
  };
}

// ----- 绿洲 -----

/**
 * 纯函数：从绿洲分享页 SSR 里取精彩评论。页面在（有正文/精彩评论标题）
 * 但一条都没有 = 成功空列表；页面形状不对返回 null。总数上游不给，total=null。
 */
function parseOasisCommentsHtml(html) {
  if (typeof html !== 'string' || !html) return null;
  const comments = [];
  const re =
    /<div class="comment">\s*<img[^>]*src=["']([^"']+)["'][^>]*class=["']commenter-avator["'][^>]*>[\s\S]*?<div class="commenter">([\s\S]*?)<\/div>\s*<div class="commenter-text">([\s\S]*?)<span[^>]*data-time=["'](\d+)["'][^>]*class=["']comment-time["'][^>]*><\/span>[\s\S]*?<div[^>]*data-num=["'](\d+)["'][^>]*class=["']liked-num["'][^>]*>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    comments.push({
      cid: 'oasis-' + comments.length,
      text: commentText(m[3]),
      createTime: commentTime(Number(m[4])),
      diggCount: commentNum(m[5]),
      replyCount: 0,
      ipLabel: '',
      author: {
        name: commentText(m[2]),
        avatar: commentAvatar(m[1]),
        uniqueId: '',
      },
      images: [],
      replies: [],
      replyToName: '',
    });
  }
  if (!comments.length && html.indexOf('精彩评论') === -1 && html.indexOf('status-text') === -1) {
    return null;
  }
  return { comments, hasMore: false, cursor: 1, total: null };
}

async function fetchOasisComments(sid, cursor) {
  const id = String(sid == null ? '' : sid).trim();
  const cur = parseCommentOffset(cursor);
  if (!/^\d{10,25}$/.test(id) || cur === null) {
    return commentBadParams('评论参数不对：绿洲帖子 ID 要是纯数字。');
  }
  const shareUrl = 'https://m.oasis.weibo.cn/v1/h5/share?sid=' + id;
  let page = null;
  try {
    const r = await getText(shareUrl, shareUrl);
    if (r.status === 200 && r.text.indexOf('内容已删除或不存在') === -1) {
      page = parseOasisCommentsHtml(r.text);
    }
  } catch (e) {
    page = null;
  }
  if (!page) return commentUnavailable('绿洲');
  return {
    ok: true,
    platform: 'oasis',
    noteId: id,
    comments: page.comments,
    hasMore: false,
    cursor: page.cursor,
    total: page.total,
  };
}

// ----- 美拍 -----

/** 美拍评论时间 "19-08-01 16:29"（北京时间）→ epoch 秒。 */
function meipaiCommentTime(v) {
  const m = String(v || '').match(/^(\d{2})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
  if (!m) return commentTime(v);
  const t =
    Date.UTC(2000 + Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) -
    8 * 3600 * 1000;
  return Math.floor(t / 1000);
}

/** 纯函数：美拍一条热评。 */
function normalizeMeipaiComment(c) {
  if (!c || typeof c !== 'object') return null;
  const user = c.user && typeof c.user === 'object' ? c.user : {};
  return {
    cid: '',
    text: commentText(c.text || ''),
    createTime: meipaiCommentTime(c.time),
    diggCount: commentNum(c.count),
    replyCount: 0,
    ipLabel: '',
    author: {
      name: typeof user.screen_name === 'string' ? user.screen_name : '',
      avatar: commentAvatar(user.avatar || ''),
      uniqueId: user.id ? String(user.id) : '',
    },
    images: extractCommentImages(typeof c.image === 'string' && c.image ? [c.image] : []),
    replies: [],
    replyToName: '',
  };
}

/**
 * 纯函数：美拍分享页 PHPDATA。只有内嵌热评、无分页；
 * comment 缺失但总数为 0 = 成功空列表，总数 >0 却没 comment = 形状不对。
 */
function parseMeipaiCommentsData(phpData) {
  if (!phpData || typeof phpData !== 'object') return null;
  const mi = phpData.mediaInfo && typeof phpData.mediaInfo === 'object' ? phpData.mediaInfo : null;
  if (!mi) return null;
  const total = commentNum(mi.comments_count);
  if (!Array.isArray(phpData.comment)) {
    if (total === 0) return { comments: [], hasMore: false, cursor: 1, total: 0 };
    return null;
  }
  return {
    comments: phpData.comment.map(normalizeMeipaiComment).filter(Boolean),
    hasMore: false,
    cursor: 1,
    total,
  };
}

async function fetchMeipaiComments(mediaId, cursor) {
  const id = String(mediaId == null ? '' : mediaId).trim();
  const cur = parseCommentOffset(cursor);
  if (!/^\d{6,25}$/.test(id) || cur === null) {
    return commentBadParams('评论参数不对：美拍作品 ID 要是纯数字。');
  }
  const shareUrl = 'https://www.meipai.com/media/' + id;
  let page = null;
  try {
    const r = await getText(shareUrl, shareUrl);
    if (r.status === 200) {
      page = parseMeipaiCommentsData(extractBalancedJson(r.text, 'window.PHPDATA'));
    }
  } catch (e) {
    page = null;
  }
  if (!page) return commentUnavailable('美拍');
  return {
    ok: true,
    platform: 'meipai',
    noteId: id,
    comments: page.comments,
    hasMore: false,
    cursor: page.cursor,
    total: page.total,
  };
}

// ---------- 央视 CCTV ----------
// 央视（纯服务端抓取，无需登录/签名/浏览器）：
// - 分享页 tv.cctv.com/<yyyy>/<mm>/<dd>/VIDEO...shtml 或 news.cctv.com/.../ARTI...shtml，
//   页内取 32 位 guid（tv 页 `guid = "..."`，新闻文章页 `videoCenterId: "..."`）。
// - 再调播放器接口 GET https://vdn.apps.cntv.cn/api/getHttpVideoInfo.do?pid=<guid>，
//   返回 ack/title/image/play_channel/column/video.totalLength，MP4 在
//   video.chapters[] / chapters2[] / chapters3[] / chapters4[]（每档 {duration,image,url}），
//   取有非空 url 的最高档（chapters4 > chapters3 > chapters2 > chapters）。
// - 只有新闻联播及分段短片返回 MP4；焦点访谈等其他栏目同一接口 MP4 全空，只有 HLS
//   （manifest.hls_h5e_url，工具暂无 HLS 支持）——返回 video_unsupported 明说。
// - 长节目会拆成 N 段 MP4（如 30 分钟新闻联播 = 16 段 × 120 秒），工具目前单视频模型，
//   取第 1 段为 video.url 并把全部段列在 chapters 里 + videoNote 说明；短片单文件直接可用。
// - 画面自带央视台标（CCTV 13 新闻 / CCTV 央视网 com，播出母带烧录），不是可去水印，
//   别宣称“干净原片”。无作者字段，用栏目名（column）当作者。

function isCctvUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.cctv);
}

async function parseCctv(inputUrl) {
  let html = '';
  try {
    const r = await getText(inputUrl, 'https://tv.cctv.com/');
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
  }
  if (!html) {
    return { ok: false, errorCode: 'note_unavailable', error: '央视没读到这条作品，链接可能失效或被拦截，换个网络或稍后再试。' };
  }
  let m = html.match(/guid\s*=\s*"([0-9a-f]{32})"/i);
  let pid = m ? m[1] : '';
  if (!pid) {
    m = html.match(/videoCenterId:\s*"([0-9a-f]{32})"/i);
    pid = m ? m[1] : '';
  }
  if (!pid) {
    return { ok: false, errorCode: 'bad_link', error: '没找到央视视频 ID，请粘贴央视 App/网站里复制的完整分享链接。' };
  }
  let d = null;
  try {
    const r2 = await getJson('https://vdn.apps.cntv.cn/api/getHttpVideoInfo.do?pid=' + pid, {}, 20000);
    if (r2.status === 200 && r2.data && typeof r2.data === 'object') d = r2.data;
  } catch (e) {
    d = null;
  }
  if (!d || d.ack !== 'yes') {
    return { ok: false, errorCode: 'note_unavailable', error: '央视没读到这条作品，链接可能失效或被拦截，换个网络或稍后再试。' };
  }
  if (String(d.title || '') === 'MonitorTest') {
    return { ok: false, errorCode: 'note_unavailable', error: '央视没读到这条作品（链接可能失效），换一条链接试试。' };
  }
  const video = d.video || {};
  const tiers = ['chapters4', 'chapters3', 'chapters2', 'chapters'];
  let urls = [];
  let tierName = '';
  for (const t of tiers) {
    const list = Array.isArray(video[t]) ? video[t] : [];
    const got = list.map((c) => (c && c.url) || '').filter(Boolean);
    if (got.length) {
      urls = got;
      tierName = t;
      break;
    }
  }
  if (!urls.length) {
    return {
      ok: false,
      errorCode: 'video_unsupported',
      error: '这条央视视频只有 HLS 流（该栏目暂不支持 MP4 下载，新闻联播及分段短片支持），请换一条新闻联播链接。',
    };
  }
  const title = d.title || '';
  const authorName = d.column || d.play_channel || '';
  const coverUrl = d.image || null;
  const videoUrl = decodeEntities(urls[0]);
  const chapters = urls.map((u, i) => ({ index: i + 1, url: decodeEntities(u) }));
  const videoNote = urls.length > 1
    ? '本节目共 ' + urls.length + ' 段，每段约 2 分钟，当前为第 1 段（完整节目需分段下载）。'
    : null;
  return {
    ok: true,
    platform: 'cctv',
    noteType: 'video',
    noteId: pid,
    sourceUrl: inputUrl,
    title: title.slice(0, 60),
    author: { name: authorName, avatar: '', id: '' },
    body: title,
    tags: (title.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: coverUrl,
    images: [],
    video: { url: videoUrl, coverUrl: coverUrl, qualityLabel: 'HD' },
    chapters: chapters,
    chapterTier: tierName,
    audioUrl: null,
    audioNote: '音乐在视频文件里。',
    videoNote: videoNote,
    imageNote: null,
  };
}

// ---------- 央视频 Yangshipin ----------
// 央视频（点播视频直接 MP4 最高 1080p，但视频地址必须浏览器通道）：
// - 标题/封面/作者可纯抓取：m.yangshipin.cn/video?type=0&vid=<vid> 的
//   window.__STATE_video__.payloads.sharevideo（title/cover_pic/om_info.title）。
// - 视频地址来自 playvv.yangshipin.cn/playvinfo，需页面内混淆 JS 实时生成的
//   cKey 令牌（无 cKey 返回 em:14，旧 cKey 重放返回 em:200），服务端造不出，
//   只能在浏览器里让页面自己的播放器生成——与剪映浏览器通道同一路子。
//   共享核心跑不了浏览器，交给服务端 api/parse.js 的浏览器通道（api/lib/yangshipin-browser.js）。
// - 画面自带央视频角标（播出母带烧录），不是可去水印，别宣称“干净原片”。

function isYangshipinUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.yangshipin);
}

// ---------- 哔哩哔哩 ----------
// 哔哩哔哩（同一份逻辑，网页端与小程序端共用）：
// - 分享短链 https://b23.tv/xxxxx：网页端（fetch）跟随跳转能从 finalUrl 取 BV 号；
//   小程序直连上短链解不出来——wx.request 跟随跳转但不暴露最终地址，且跳转后的视频页
//   （带 buvid3 也一样）在机房 IP 上回 412、页里没有 BV 号（2026-12-02 沙箱实测，
//   桌面/手机 UA 都是 412）；短链只能靠服务端兜底（Vercel 的 fetch 能拿 finalUrl），
//   或让用户复制带 BV 号的长链。短链解不出 BV 时返回 bili_shortlink_unresolved，不编内容。
//   https://www.bilibili.com/video/BVxxxxxxxx，分 P 带 ?p=2。BV 号就是作品 id。
// - 元信息优先调 view 接口（带 buvid3 游客 Cookie；-400 有限次重试；
//   空数据 / -412 重注册一次再试，网络失败重试一次，仍失败走页面兜底）。
//   GET https://api.bilibili.com/x/web-interface/view?bvid=<BV>
// - buvid3（2026-12-02 沙箱实测）：无 Cookie 时 view 接口在机房 IP 上 3/3
//   返回 HTTP 412（HTML 报错页，3.4KB），带 Cookie: buvid3=<值> 后返回 HTTP 200、
//   code 0，含完整元数据；故障链接 b23.tv/EetHvFl（BV1dhyrzME9J，标题
//   “多 动 症 4.0（宋老虎番外篇）”，UP 主 岩罗Crv，1 个分 P，cid 44063850757，
//   约 184 秒）即用此法验证通过。buvid3 向
//   https://api.bilibili.com/x/frontend/finger/spi 注册（无需登录、无需签名），
//   取返回 data.b_3；缓存约 180 天（与 ttwid 同口径），注入的 storage 不可用时内存兜底。
//   注册失败或重注册后仍 -412 时如实走页面兜底 / bili_blocked，不编内容。
//   第一次带 Cookie 的请求曾出现一次 HTTP 000 超时，重试即成功，所以网络失败
//   也重试一次。取流 playurl 带不带 Cookie 都返回 code 0（本条视频匿名最高
//   720P），所以 buvid3 只加在 view 调用上，playurl 保持原样不动。
//   注意：小程序里 wx.request 的 Cookie 请求头是否被微信改写 / 忽略不确定，代码里照常发，
//   真机结果以用户实测为准。
// - 页面兜底：GET https://www.bilibili.com/video/<BV>，读
//   __INITIAL_STATE__.videoData（标题、简介、UP 主、封面、分 P cid）。
//   沙箱实测（2026-12-01）：view 接口在机房 IP 上 3/3 返回 -412，视频页 4/4
//   返回 200 且 videoData 完整；2026-12-02 起 view 改走 buvid3（见上），视频页
//   兜底不动；手机网络下哪条通以真机实测为准，两条路互补。
// - 取流：GET https://api.bilibili.com/x/player/playurl?bvid=<BV>&cid=<CID>
//   &qn=80&platform=html5&high_quality=1（不带 fnval=16），返回单文件
//   progressive MP4（data.durl，音画已合一），无需 ffmpeg 合并。
//   匿名清晰度按视频而定，不写死上限：实测 qn=80 请求下，两条返回 720P（qn=64）、
//   一条返回 1080P（qn=80），结果里如实写实际返回的清晰度。
// - 1080P+ / 大会员内容匿名拿不到：取流失败时明确报错，不编造。
// - 直链带签名、有效期短（约 25 分钟后可能失效），结果里写明“现解析现下载，不要久存”；
//   历史记录打开 B 站结果时重新解析，不直接用缓存的直链。
// - DASH 分轨（data.dash）不合并：小程序里没有 ffmpeg；只在取流返回 dash 时
//   如实标记 dashAvailable，并把其中带宽最大的音频轨当作 audioUrl（有就给，没有不强求）。
// - B 站图文 / 专栏不在视频解析路径内，这次不做。
// 注意：视频页 HTML 约几 MB，请求层拉全页在真机上的表现以实测为准；
// b23.tv 短链那次请求已经拿到最终视频页 HTML，直接复用，不再多请求一次。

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
  return BILI_QUALITY_LABELS[qn] || (qn ? qn + 'P' : '未知清晰度');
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

/** B 站封面 / 头像常是 http:// 开头，统一升级成 https。 */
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
    aid: v.aid ? String(v.aid) : '',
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
    videoNote: '直链约 25 分钟后失效，请尽快下载。',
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
      error: 'B 站没返回有效的视频信息（可能被拦截），换个网络或稍后再试。',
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
        error: 'B 站拦截了这次请求（-412），换个网络或稍后再试。',
      };
    }
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: 'B 站返回错误 ' + code + '：' + (viewJson.message || '未知错误') + '。',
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
      error: '没读到这条视频，可能是已删除或链接已过期。',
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
      error: 'B 站取流返回错误 ' + code + '：' + (playJson.message || '未知错误') + '。',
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
      dashAudioUrl: dashAudioUrl,
    };
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: '没有可直接下载的地址（1080P+ / 大会员内容需登录）。',
  };
}

function finishBilibili(base, stream) {
  const qualityNote =
    stream.quality && stream.quality < 80
      ? '匿名最高 ' + stream.qualityLabel + '；1080P+ / 大会员内容需登录。'
      : null;
  return Object.assign({}, base, {
    video: stream.videoUrl
      ? { url: stream.videoUrl, coverUrl: base.coverUrl, quality: stream.quality, qualityLabel: stream.qualityLabel }
      : null,
    audioUrl: stream.dashAudioUrl || null,
    audioNote: stream.dashAudioUrl
      ? null
      : '音频已在视频里，无需单独下载。',
    qualityNote: qualityNote,
    dashAvailable: !!stream.dashAvailable,
    videoNote:
      stream.dashAvailable && !stream.videoUrl
        ? '仅 DASH 分轨（音画分离），暂不支持合并，请在 B 站 App 观看。'
        : base.videoNote,
  });
}

function safeJsonParse(text) {
  if (!text || typeof text !== 'string') return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

/** 调 B 站 JSON 接口：只发 User-Agent；view 调用多发 Cookie: buvid3=<值>（playurl 不发）。
 * playurl 必须带 Referer: https://www.bilibili.com/video/<BV>——B 站取流接口查 Referer：
 * 不带 Referer 放行，带了非 B 站的 Referer 就回 403（2026-12-02 沙箱实测：Referer 为
 * localhost / example.com / devtools:// 都是 403，bilibili.com 根地址是 200）。
 * 模拟器里 Chrome 会自动给请求贴上自己的 Referer（且不让代码改），所以模拟器测不了
 * 取流这一步；真机上微信不贴网页 Referer，以真机实测为准。微信可能改写请求头，以真机为准。 */
async function getBilibiliJson(url, timeoutMs, buvid3, referer) {
  const headers = { 'User-Agent': BILIBILI_UA };
  if (referer) headers.Referer = referer;
  // 注意：微信可能改写 / 忽略 Cookie 请求头，以真机实际发出的为准。
  if (buvid3) headers.Cookie = 'buvid3=' + buvid3;
  let r;
  try {
    r = await getJson(url, headers, timeoutMs || FETCH_TIMEOUT_MS);
  } catch (e) {
    return { status: 0, json: null, error: (e && e.message) || 'network' };
  }
  const data = r.data;
  const json =
    typeof data === 'string' ? safeJsonParse(data) : data && typeof data === 'object' ? data : null;
  return { status: r.status, json: json };
}

// ---------- 哔哩哔哩 buvid3 ----------
// 与抖音 ttwid 同一套缓存写法（见上面 TTWID_*）：注入的 storage + 内存兜底，TTL 约 180 天。
// buvid3 是 B 站匿名游客凭证（不是登录态），只用来让 view 接口认出这是一次
// 正常游客访问；token 值只进注入的存储 / 内存，绝不写进任何文件或仓库。

const BUVID3_SPI_URL = 'https://api.bilibili.com/x/frontend/finger/spi';
const BUVID3_STORAGE_KEY = 'super_download_bilibili_buvid3';
const BUVID3_TTL_MS = 180 * 24 * 3600 * 1000;

/** buvid3 格式：UUID 形十六进制 + infoc 后缀，如 4CE0F791-…-…infoc。 */
function isValidBuvid3(value) {
  return (
    typeof value === 'string' &&
    /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12,24}infoc$/.test(value)
  );
}

const buvid3Cache = createTokenCache({
  key: BUVID3_STORAGE_KEY,
  ttlMs: BUVID3_TTL_MS,
  isValid: isValidBuvid3,
  register: async () => {
    let res;
    try {
      res = await request({
        url: BUVID3_SPI_URL,
        method: 'GET',
        header: { 'User-Agent': BILIBILI_UA },
        dataType: 'json',
        timeout: 15000,
      });
    } catch (e) {
      return null;
    }
    if (!res || res.statusCode !== 200) return null;
    if (!res.data || res.data.code !== 0) return null;
    return (res.data.data && res.data.data.b_3) || null;
  },
});

const registerBilibiliBuvid3 = () => buvid3Cache.register();
const getBilibiliBuvid3 = (forceRefresh) => buvid3Cache.get(forceRefresh);
const clearBilibiliBuvid3Cache = () => buvid3Cache.clear();

/**
 * 调 view 接口取元信息（带 buvid3 Cookie），返回 parseBilibiliViewData 的结果；
 * 失败时返回 null（调用方走页面兜底）。-404 / 62002 等明确错误直接返回，不再走
 * 页面兜底（与老逻辑一致）；-400 有限次重试；空数据或 -412 重注册一次 buvid3
 * 再试；网络失败重试一次；仍失败返回 null，不编内容。
 */
async function fetchBilibiliView(bvid, resolved, pageNo) {
  let buvid3 = await getBilibiliBuvid3(false);
  let reregistered = false; // 空数据 / -412 时重注册过一次
  let networkRetried = false; // 网络失败时重试过一次
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await getBilibiliJson(
      'https://api.bilibili.com/x/web-interface/view?bvid=' + bvid,
      FETCH_TIMEOUT_MS,
      buvid3
    );
    if (r.json && r.json.code === 0) {
      return parseBilibiliViewData(r.json, bvid, resolved, pageNo);
    }
    if (r.json && r.json.code === -400) {
      await sleep(600);
      continue;
    }
    // 网络失败（请求没发出去 / 超时）：重试一次，不重注册。
    if (r.status === 0 && !r.json) {
      if (!networkRetried) {
        networkRetried = true;
        await sleep(600);
        continue;
      }
      return null;
    }
    // 空数据或 -412：重注册一次 buvid3 再试；只重注册一次。
    if (!r.json || r.status === 412 || r.json.code === -412) {
      if (!reregistered) {
        reregistered = true;
        const fresh = await getBilibiliBuvid3(true);
        if (fresh && fresh !== buvid3) {
          buvid3 = fresh;
          await sleep(600);
          continue;
        }
      }
      return null;
    }
    // 其它明确错误（-404 / 62002 / 未知 code）：原样返回。
    return parseBilibiliViewData(r.json, bvid, resolved, pageNo);
  }
  return null;
}

async function parseBilibili(inputUrl) {
  let bvid = extractBvidFromUrl(inputUrl);
  let resolved = inputUrl;
  let prefetchedHtml = '';
  let shortFinalUrl = null;
  if (!bvid) {
    // 短链（b23.tv）里没有 BV 号：直接请求，请求层跟随跳转到最终视频页，从返回的 HTML 里找 BV 号。
    try {
      const r = await getText(inputUrl, null, FETCH_TIMEOUT_MS, { 'User-Agent': BILIBILI_UA });
      shortFinalUrl = r.finalUrl || null;
      // 最终地址本身就带 BV 号（b23.tv 跳转后的视频页 URL），哪怕页面返回 412 也能拿到；
      // HTML 只有 200 时才有，作补充。
      if (shortFinalUrl) bvid = extractBvidFromUrl(shortFinalUrl);
      if (r.status === 200 && r.text) {
        prefetchedHtml = r.text;
        bvid = bvid || extractBvidFromHtml(prefetchedHtml);
      }
    } catch (e) {
      // 跳转页请求失败也如实走到底部的报错，不在这里编内容。
    }
    if (!bvid) {
      if (/\/video\/av\d+/i.test(inputUrl)) {
        return {
          ok: false,
          errorCode: 'bad_link',
          error: '暂只支持 BV 号链接，av 号请在 B 站 App 里复制 BV 链接再粘贴。',
        };
      }
      // b23.tv 短链：手机直连解不出 BV 号——wx.request 跟随跳转但不暴露最终地址，
      // 且跳转后的视频页（带 buvid3 也一样）在机房 IP 上回 412、页里没有 BV 号
      // （2026-12-02 沙箱实测，桌面/手机 UA 都是 412）。短链只能靠服务端
      // （fetch 能拿 finalUrl）或让用户复制带 BV 号的长链；这里如实报错，不编 BV。
      if (/b23\.tv\//i.test(inputUrl)) {
        return {
          ok: false,
          errorCode: 'bili_shortlink_unresolved',
          error: '短链没读到 BV 号，请复制带 BV 号的完整链接再粘贴。',
        };
      }
      return {
        ok: false,
        errorCode: 'bad_link',
        error: '没找到 BV 号，请粘贴完整的 B 站视频分享链接。',
      };
    }
    resolved = shortFinalUrl || 'https://www.bilibili.com/video/' + bvid;
  }
  const pMatch =
    String(inputUrl).match(/[?&]p=(\d+)/) || String(resolved).match(/[?&]p=(\d+)/);
  const pageNo = pMatch ? parseInt(pMatch[1], 10) : 1;

  // 1) 元信息：先调 view 接口（带 buvid3 Cookie；-400 有限次重试；空数据 / -412
  //    重注册一次再试，网络失败重试一次；仍失败走页面兜底）。
  let base = await fetchBilibiliView(bvid, resolved, pageNo);

  // 2) view 接口被拦 / 失败：读视频页 __INITIAL_STATE__.videoData 兜底。
  //    b23.tv 短链那次请求已经拿到了最终视频页 HTML，直接复用，不再多请求一次。
  if (!base) {
    let html = prefetchedHtml;
    if (!html) {
      try {
        const r = await getText(
          'https://www.bilibili.com/video/' + bvid,
          null,
          20000,
          {
            'User-Agent': BILIBILI_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          }
        );
        if (r.status === 200) html = r.text;
      } catch (e) {
        html = '';
      }
    }
    if (html) {
      const state = extractBalancedJson(html, '__INITIAL_STATE__');
      if (state) base = parseBilibiliPageData(state, bvid, resolved, pageNo);
    }
  }
  if (!base) {
    return {
      ok: false,
      errorCode: 'bili_blocked',
      error:
        'B 站没返回这条视频的信息（可能被拦截或已删除），换个网络或稍后再试。',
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
  const qns = [80, 64];
  for (let qi = 0; qi < qns.length; qi++) {
    const qn = qns[qi];
    let r = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      r = await getBilibiliJson(
        'https://api.bilibili.com/x/player/playurl?bvid=' +
          bvid +
          '&cid=' +
          cid +
          '&qn=' +
          qn +
          '&platform=html5&high_quality=1',
        undefined,
        undefined,
        'https://www.bilibili.com/video/' + bvid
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

/** POST 表单（application/x-www-form-urlencoded），返回 { status, text }。 */
/** POST 表单，返回 { status, text, finalUrl, cookies }。 */
async function postFormText(url, body, headers, timeoutMs) {
  const baseHeaders = { 'Content-Type': 'application/x-www-form-urlencoded' };
  const h = Object.assign(baseHeaders, headers || {});
  const res = await request({
    url,
    method: 'POST',
    header: h,
    data: body,
    dataType: 'text',
    timeout: timeoutMs || 10000,
  });
  return {
    status: res.statusCode,
    text: typeof res.data === 'string' ? res.data : '',
    finalUrl: res.finalUrl || null,
    cookies: res.cookies || null,
  };
}

// ---------- 微博 ----------
// 微博（同一份逻辑，网页端与小程序端共用）：
// 访客会话 genvisitor2 → m.weibo.cn show（raw_text / pics[].large.url / 视频优先级链 /
// 长文 extend / 转发递归 / pic_num>9 重调）→ 有视频时再跑 weibo.com 访客流程 +
// ajax playback_list 取高清；418 退避重试，302 鉴权页重跑访客；不用写死 Cookie。
// 302 与短链：transport 传 redirect:'manual' 时能直接看到 302（网页端 fetch），自动跟随
// 跳转时从返回的鉴权页 HTML 判断；t.cn / mapp 短链从跳转后的最终 URL（finalUrl）或
// 页面 HTML 里找帖子 id，找不到时小程序端返回 redirect_unresolved 交上层兜底再试。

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
  return hostMatches(url, PLATFORM_HOSTS.weibo);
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

/** 清洗带标签的 HTML 文案：保留表情 alt、<br> 换行、去完整/截断标签、解实体。 */
function stripWeiboHtml(s) {
  if (typeof s !== 'string') return '';
  return decodeHtmlEntities(
    s
      .replace(/<img\b[^>]*\balt=["']([^"']+)["'][^>]*>/gi, '$1')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div)\s*>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/<[a-z!/][^>]*$/i, '')
  )
    .replace(/\u00a0/g, ' ')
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
    ownBody: ownBody,
    body: body,
    retweetTail: retweetTail,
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
      error: msg ? '微博返回：' + msg : '微博没有返回有效的帖子数据，请重试一次。',
    };
  }
  const mblog = showJson.data.mblog || showJson.data;
  if (!mblog || (typeof mblog.text !== 'string' && typeof mblog.raw_text !== 'string')) {
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: '没读到这条帖子，可能是已删除或链接已过期。',
    };
  }
  return { ok: true, mblog: parseWeiboMblog(mblog, 0) };
}

/** 纯函数：解析 m.weibo.cn/statuses/extend 返回，取 data.longTextContent 并清洗 HTML 标签。 */
function parseWeiboExtendData(extendJson) {
  if (!extendJson || typeof extendJson !== 'object') return null;
  const d = extendJson.data || {};
  const raw =
    (typeof d.longTextContent === 'string' && d.longTextContent) ||
    (typeof extendJson.longTextContent === 'string' && extendJson.longTextContent) ||
    '';
  if (!raw) return null;
  const cleaned = stripWeiboHtml(raw);
  return cleaned || null;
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
    label = best.height >= 1080 ? '1080P' : best.height >= 720 ? '720P' : best.height + 'P';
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
  return { sub: sub, subp: subp, tid: tid };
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
      ? '音频在视频里，请直接下载视频。'
      : null,
    videoNote:
      mainIsLow && opts.hdFailed
        ? '只拿到 ≤720P，高清请在微博 App 查看。'
        : null,
    imageNote: null,
  };
}

// ---------- 微博网络层 ----------

function weiboShowHeaders(cookie) {
  const h = {
    // 注意：微信可能改写 User-Agent、忽略 Cookie，以真机实际发出的为准；
    // 直连不通时走 Vercel 服务器兜底（见 parseWithFallback）。
    'User-Agent': MOBILE_UA,
    Accept: 'application/json',
    Referer: 'https://m.weibo.cn/',
    'MWeibo-Pwa': '1',
  };
  if (cookie) h.Cookie = cookie;
  return h;
}

const WEIBO_VISITOR_TTL_MS = 30 * 60 * 1000;
const isValidWeiboCookie = (v) => typeof v === 'string' && v.indexOf('SUB=') === 0 && v.length > 8;

/** 访客会话：POST genvisitor2，取 sub/subp。失败返回 null（不抛错）。 */
async function weiboGenVisitor2() {
  try {
    const r = await postFormText(
      'https://visitor.passport.weibo.cn/visitor/genvisitor2',
      'cb=visitor_gray_callback&tid=&from=weibo',
      { 'User-Agent': MOBILE_UA, Referer: 'https://m.weibo.cn/' },
      10000
    );
    return parseWeiboVisitorResponse(r.text);
  } catch (e) {
    return null;
  }
}

const weiboMobileVisitorCache = createTokenCache({
  key: 'super_download_weibo_m_visitor',
  ttlMs: WEIBO_VISITOR_TTL_MS,
  isValid: isValidWeiboCookie,
  register: async () => weiboVisitorCookie(await weiboGenVisitor2()),
});

const weiboWebVisitorCache = createTokenCache({
  key: 'super_download_weibo_web_visitor',
  ttlMs: WEIBO_VISITOR_TTL_MS,
  isValid: isValidWeiboCookie,
  register: async () => {
    let tid = null;
    try {
      const r = await postFormText(
        'https://passport.weibo.com/visitor/genvisitor',
        'cb=gen_callback',
        { 'User-Agent': DESKTOP_UA, Referer: 'https://weibo.com/' },
        10000
      );
      const v = parseWeiboVisitorResponse(r.text);
      tid = v && v.tid;
    } catch (e) {
      return null;
    }
    if (!tid) return null;
    try {
      const r = await getText(
        'https://passport.weibo.com/visitor/visitor?a=incarnate&cb=incarnate_callback&tid=' +
          encodeURIComponent(tid) +
          '&from=weibo',
        'https://weibo.com/',
        10000,
        { 'User-Agent': DESKTOP_UA, Referer: 'https://weibo.com/' }
      );
      if (r.status !== 200) return null;
      const v = parseWeiboVisitorResponse(r.text);
      if (v && v.sub) return weiboVisitorCookie(v);
      if (r.cookies) {
        const sub = extractCookieValue(r.cookies, 'SUB');
        const subp = extractCookieValue(r.cookies, 'SUBP');
        if (sub) return 'SUB=' + sub + (subp ? '; SUBP=' + subp : '');
      }
      return null;
    } catch (e) {
      return null;
    }
  },
});

function clearWeiboVisitorCache() {
  weiboMobileVisitorCache.clear();
  weiboWebVisitorCache.clear();
}

/**
 * 调一次 m.weibo.cn/statuses/show（transport 传 redirect:'manual' 时能直接看到
 * 302；自动跟随跳转时看不到 302，只能从返回的鉴权页 HTML 判断）。
 * 返回 { kind: 'ok', json } | { kind: 'visitor' }（鉴权页）|
 * { kind: 'blocked418' } | { kind: 'error', ... }。
 */
async function weiboShowOnce(mid, cookie) {
  let r;
  try {
    r = await getText(
      'https://m.weibo.cn/statuses/show?id=' + encodeURIComponent(mid),
      'https://m.weibo.cn/',
      FETCH_TIMEOUT_MS,
      weiboShowHeaders(cookie),
      'manual'
    );
  } catch (e) {
    return { kind: 'error', error: (e && e.message) || 'network' };
  }
  if (r.status === 418) return { kind: 'blocked418' };
  if (r.status === 301 || r.status === 302) return { kind: 'visitor' };
  if (r.status !== 200) return { kind: 'error', status: r.status };
  const json = safeJsonParse(r.text);
  if (!json) {
    if (/passport\.weibo\.cn\/visitor|visitor\.passport|login/i.test(r.text)) {
      return { kind: 'visitor' };
    }
    return { kind: 'error', error: 'show 接口没有返回 JSON' };
  }
  return { kind: 'ok', json: json };
}

/** 长文补调：GET statuses/extend，取 longTextContent；失败返回 null（不打断主流程）。 */
async function weiboExtendOnce(mid, cookie) {
  try {
    const r = await getText(
      'https://m.weibo.cn/statuses/extend?id=' + encodeURIComponent(mid),
      'https://m.weibo.cn/',
      FETCH_TIMEOUT_MS,
      weiboShowHeaders(cookie)
    );
    if (r.status !== 200) return null;
    return parseWeiboExtendData(safeJsonParse(r.text));
  } catch (e) {
    return null;
  }
}

/** 纯函数：从 Set-Cookie 字符串数组里取某个 cookie 的值（形如 NAME=值; Path=/; ...）。 */
function extractCookieValue(cookies, name) {
  const list = Array.isArray(cookies) ? cookies : [cookies];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (typeof s !== 'string') continue;
    const m = s.match(new RegExp('(?:^|;\\s*)' + name + '=([^;\\s]+)'));
    if (m) return m[1];
  }
  return null;
}

/**
 * 高清视频：weibo.com 访客会话（缓存 30 分钟，失效自动重刷一次）→
 * ajax/statuses/show 取 playback_list 最优 mp4。任何一步失败返回 null，
 * 主路线 ≤720p 视频照常用，不因此报错。
 */
async function weiboHdVideo(mid) {
  const fetchAjax = async (cookie) => {
    if (!cookie) return null;
    try {
      const r = await getText(
        'https://weibo.com/ajax/statuses/show?id=' + encodeURIComponent(mid),
        'https://weibo.com/',
        FETCH_TIMEOUT_MS,
        {
          'User-Agent': DESKTOP_UA,
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: 'https://weibo.com/',
          Cookie: cookie,
        }
      );
      if (r.status !== 200) return null;
      return parseWeiboAjaxData(safeJsonParse(r.text));
    } catch (e) {
      return null;
    }
  };
  const cookie = await weiboWebVisitorCache.get(false);
  const first = await fetchAjax(cookie);
  if (first) return first;
  const fresh = await weiboWebVisitorCache.get(true);
  if (fresh && fresh !== cookie) return await fetchAjax(fresh);
  return null;
}

async function parseWeiboById(found, resolvedUrl) {
  const mid =
    found.kind === 'mid' ? found.id : found.kind === 'bid' ? weiboBidToMid(found.id) : null;
  if (!mid) {
    return {
      ok: false,
      errorCode: 'bad_link',
      error: '没读懂微博帖子 ID，请粘贴 App 里复制的完整分享链接。',
    };
  }
  // 优先复用 30 分钟内有效访客会话；302（过期）/ 418 时强制刷新并退避重试，最多 4 次。
  let cookie = (await weiboMobileVisitorCache.get(false)) || '';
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
      cookie = (await weiboMobileVisitorCache.get(true)) || '';
      if (!cookie) break;
      continue;
    }
    if (r.kind === 'blocked418') {
      await sleep(backoffs[Math.min(attempt, backoffs.length - 1)]);
      cookie = (await weiboMobileVisitorCache.get(true)) || '';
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
          '微博访客鉴权没通过，请换个网络或稍后再试。',
      };
    }
    return {
      ok: false,
      errorCode: 'weibo_blocked',
      error:
        '微博没返回这条帖子的数据（可能 418 反爬或网络问题），换个网络或稍后再试。',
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
      n = Object.assign({}, n, { ownBody: longText, body: body, tags: extractWeiboTags(body) });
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
  return finishWeibo(n, mid, resolvedUrl, { hdFailed: hdFailed });
}

/**
 * fid 兜底：直接请求播放页（请求层自动跟随跳转），从返回的 HTML 里找帖子链接走
 * 主路线，找不到时找直链 mp4。
 */
async function parseWeiboFid(inputUrl, fid) {
  let html = '';
  try {
    const r = await getText(
      'https://video.weibo.com/show?fid=' + encodeURIComponent(fid),
      'https://video.weibo.com/',
      FETCH_TIMEOUT_MS
    );
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
  }
  if (!html) {
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: '这个微博视频链接没读到内容，请在微博 App 打开视频、复制帖子链接再粘贴。',
    };
  }
  const f2 = extractWeiboIdFromHtml(html);
  if (f2 && (f2.kind === 'bid' || f2.kind === 'mid')) return parseWeiboById(f2, inputUrl);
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
      inputUrl,
      { hdFailed: false }
    );
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: '这个微博视频链接里没找到可下载的视频，请在微博 App 打开视频、复制帖子链接再粘贴。',
  };
}

async function parseWeibo(inputUrl) {
  const found = extractWeiboIdFromUrl(inputUrl);
  if (!found) {
    return {
      ok: false,
      errorCode: 'bad_link',
      error: '没找到微博帖子 ID，请粘贴 App 里复制的完整分享链接。',
    };
  }
  if (found.kind === 'redirect') {
    // t.cn / mapp 短链：先拿跳转后的最终 URL（网页端 fetch 自动跟随，finalUrl 就是归一后的
    // 地址），再从返回的页面 HTML 里找帖子 id；两条都拿不到时，小程序端返回
    // redirect_unresolved 交上层兜底再试，网页端直接报 bad_link。
    let html = '';
    let finalUrl = null;
    try {
      const r = await getText(inputUrl, 'https://weibo.com/', FETCH_TIMEOUT_MS);
      if (r.status === 200) html = r.text;
      finalUrl = r.finalUrl || null;
    } catch (e) {
      html = '';
    }
    const redirectedPlatform = finalUrl ? detectPlatform(finalUrl) : null;
    if (redirectedPlatform && redirectedPlatform !== 'weibo') {
      return {
        ok: false,
        errorCode: 'bad_link',
        error: '该短链跳转后不是微博内容，请粘贴微博 App 里复制的分享链接。',
      };
    }
    let f2 = finalUrl ? extractWeiboIdFromUrl(finalUrl) : null;
    if (!f2 || f2.kind === 'redirect') f2 = extractWeiboIdFromHtml(html);
    if (!f2 || f2.kind === 'redirect') {
      if (platform === 'miniprogram') {
        return {
          ok: false,
          errorCode: 'redirect_unresolved',
          error: '短链跳转后的微博帖子 ID 没读到，请在微博 App 里复制帖子链接再粘贴；服务器解析会再试一次。',
        };
      }
      return {
        ok: false,
        errorCode: 'bad_link',
        error: '短链跳转后没认出微博帖子链接，请粘贴微博 App 里复制的完整分享链接。',
      };
    }
    if (f2.kind === 'fid') return parseWeiboFid(finalUrl || inputUrl, f2.id);
    return parseWeiboById(f2, finalUrl || inputUrl);
  }
  if (found.kind === 'fid') return parseWeiboFid(inputUrl, found.id);
  return parseWeiboById(found, inputUrl);
}

// ---------- 公共 HTML / 元标签提取 ----------

function decodeHtmlEntities(s) {
  if (typeof s !== 'string') return '';
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x2F;/gi, '/')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function extractMetaContent(html, prop) {
  if (!html) return '';
  const esc = prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m1 = html.match(new RegExp('<meta[^>]+(?:property|name)=["\']' + esc + '["\'][^>]+content=["\']([^"\']*)["\']', 'i'));
  if (m1) return decodeHtmlEntities(m1[1]);
  const m2 = html.match(new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]+(?:property|name)=["\']' + esc + '["\']', 'i'));
  return m2 ? decodeHtmlEntities(m2[1]) : '';
}

function extractScriptTagJson(html, id) {
  if (!html) return null;
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = html.match(new RegExp('<script[^>]*id=["\']' + esc + '["\'][^>]*>([\\s\\S]*?)<\\/script>', 'i'));
  return m ? safeJsonParse(m[1].trim()) : null;
}

function extractHashtags(text) {
  const out = [];
  const re = /#([^\s#@.,!?;:()\[\]{}]+)/g;
  let m;
  while ((m = re.exec(String(text || '')))) {
    if (out.indexOf(m[1]) === -1) out.push(m[1]);
  }
  return out;
}

function heightQualityLabel(h) {
  const n = Number(h) || 0;
  if (!n) return null;
  if (n >= 2160) return '4K';
  if (n >= 1080) return '1080P';
  if (n >= 720) return '720P';
  if (n >= 480) return '480P';
  return n + 'P';
}

// ---------- X（Twitter） ----------
// 优先级：1) 推文页 SSR RSC 数据（x.com/i/status/<id>，机房 IP 无 429、免登录）；
// 2) cdn.syndication.twimg.com 嵌入接口兜底；3) api.fxtwitter.com 兜底。

function isXUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.x);
}
const isTwitterUrl = isXUrl;

/** 从分享链接里取推文编号（x.com / twitter.com 的 /status/<id> 或 /statuses/<id>）。 */
function extractXStatusId(url) {
  const m = String(url || '').match(/\/status(?:es)?\/(\d{6,25})/);
  return m ? m[1] : null;
}
const extractTweetIdFromUrl = extractXStatusId;

/** 从一串 JSON 转义过的字符串体里解码（full_text 等字段用这个，防 \n / \uXXXX / \" 残留）。 */
function decodeXJsonString(body) {
  if (typeof body !== 'string') return '';
  try {
    return JSON.parse('"' + body + '"');
  } catch (e) {
    return unescapeEmbeddedText(body);
  }
}

/** X 视频变体里挑码率最高的 MP4（无水印直链）；只要 HLS 时返回 null。 */
function pickXBestMp4(variants) {
  const list = (Array.isArray(variants) ? variants : []).filter(
    (v) => v && v.content_type === 'video/mp4' && typeof v.url === 'string' && v.url
  );
  if (!list.length) return null;
  list.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
  return list[0];
}

/** 离主推文最近的作者：screen_name 所在的 user 对象（往前找，找不到取全页第一个）。 */
function extractXAuthor(text, fullTextIndex) {
  const out = { name: '', avatar: '', id: '' };
  let sm = null;
  const before = text.slice(0, fullTextIndex);
  const re = /"screen_name":"([^"]+)"/g;
  let mm;
  while ((mm = re.exec(before)) !== null) sm = mm;
  if (!sm) {
    const fm = text.match(/"screen_name":"([^"]+)"/);
    if (fm) sm = fm;
  }
  if (!sm) return out;
  const nameBefore = text.slice(Math.max(0, sm.index - 1500), sm.index);
  const nameRe = /"name":"((?:[^"\\]|\\.)*)"/g;
  let nm = null;
  let nm2;
  while ((nm2 = nameRe.exec(nameBefore)) !== null) nm = nm2;
  if (nm) out.name = decodeXJsonString(nm[1]);
  const idm = text.slice(sm.index, sm.index + 2000).match(/"rest_id":"(\d+)"/);
  if (idm) out.id = idm[1];
  const av = text.match(/https:\/\/pbs\.twimg\.com\/profile_images\/[^"\\\s]+/);
  if (av) out.avatar = av[0].replace('_normal', '_400x400');
  return out;
}

/** 从 keyIdx 处的 "[..." 开始括号配对取出 JSON 数组并解析；失败返回 null。 */
function extractJsonArrayAt(from, keyIdx) {
  const arrStart = from.indexOf('[', keyIdx);
  if (arrStart === -1) return null;
  let depth = 0;
  let end = -1;
  for (let i = arrStart; i < from.length; i++) {
    const ch = from[i];
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return null;
  const arr = safeJsonParse(from.slice(arrStart, end + 1));
  return Array.isArray(arr) ? arr : null;
}

/** 主推文 full_text 之后、推文 rest_id 之前第一个含 media_url_https 的媒体数组。 */
function extractXTweetMedia(text, fullTextIndex, statusId) {
  const restIdx = text.indexOf('"rest_id":"' + statusId + '"', fullTextIndex);
  const windowEnd = restIdx !== -1 ? restIdx : fullTextIndex + 12000;
  const from = text.slice(fullTextIndex, windowEnd);
  const keys = ['"media_entities2":[', '"media":['];
  for (let k = 0; k < keys.length; k++) {
    let searchFrom = 0;
    while (true) {
      const keyIdx = from.indexOf(keys[k], searchFrom);
      if (keyIdx === -1) break;
      const arr = extractJsonArrayAt(from, keyIdx);
      if (arr && arr.length && arr.some((o) => o && typeof o === 'object' && o.media_url_https)) return arr;
      searchFrom = keyIdx + keys[k].length;
    }
  }
  return [];
}

/** 纯函数：从 X 推文页 HTML 里抽推文（正文 / 作者 / 媒体）。拿不到推文数据返回 null。 */
function parseXTweetData(html, statusId) {
  if (!html || typeof html !== 'string') return null;
  const text = unescapeEmbeddedText(html);
  const fullRe = /"display_text_range":\[(\d+),(\d+)\],"full_text":"((?:[^"\\]|\\.)*)"/g;
  const fullMatches = [];
  let m;
  while ((m = fullRe.exec(text)) !== null) fullMatches.push(m);
  if (!fullMatches.length) {
    const plain = /"full_text":"((?:[^"\\]|\\.)*)"/.exec(text);
    if (!plain) return null;
    // end 用码点数（display_text_range 按 Unicode 码点计，见下）
    const entry = [plain[0], '0', String(Array.from(decodeXJsonString(plain[1])).length), plain[1]];
    entry.index = plain.index;
    fullMatches.push(entry);
  }
  let chosen = fullMatches[0];
  for (let i = 0; i < fullMatches.length; i++) {
    const after = text.slice(fullMatches[i].index, fullMatches[i].index + 8000);
    if (after.indexOf('"rest_id":"' + statusId + '"') !== -1) {
      chosen = fullMatches[i];
      break;
    }
  }
  const start = Number(chosen[1]) || 0;
  const end = Number(chosen[2]) || 0;
  let body = decodeXJsonString(chosen[3]);
  // display_text_range 按 Unicode 码点计（含 emoji），JS 的 slice/length 按 UTF-16 码元计，
  // 直接 slice 会把 emoji 从中间切断（2026-12-03 实测：[0,3] 切出 "🌲\ud83c"）。
  // 先按码点拆成数组再切，保证 emoji 完整。
  if (end > start) {
    const cps = Array.from(body);
    if (cps.length >= end) body = cps.slice(start, end).join('');
  }
  body = body
    .replace(/https?:\/\/t\.co\/[A-Za-z0-9]+/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
  const author = extractXAuthor(text, chosen.index);
  const media = extractXTweetMedia(text, chosen.index, statusId);
  const images = [];
  let video = null;
  for (let i = 0; i < media.length; i++) {
    const md = media[i];
    if (!md || typeof md !== 'object') continue;
    if (md.type === 'photo') {
      const u = String(md.media_url_https || '');
      if (!u) continue;
      images.push({
        index: images.length,
        url: u,
        width: md.original_info && md.original_info.width ? Number(md.original_info.width) : null,
        height: md.original_info && md.original_info.height ? Number(md.original_info.height) : null,
        liveVideoUrl: null,
        quality: 'original',
        originalUrl: u + ':orig',
      });
    } else if (md.type === 'video' || md.type === 'animated_gif') {
      if (video) continue;
      const best = pickXBestMp4(md.video_info && md.video_info.variants);
      if (!best) continue;
      const poster = String(md.media_url_https || '');
      const dur =
        md.video_info && md.video_info.duration_millis ? Math.round(Number(md.video_info.duration_millis) / 1000) : 0;
      const qm = String(best.url || '').match(/\/(\d+)x(\d+)\//);
      video = {
        url: best.url,
        coverUrl: poster || null,
        qualityLabel: qm ? qm[1] + '×' + qm[2] : 'MP4',
        duration: dur,
      };
    }
  }
  return { body, authorName: author.name, authorAvatar: author.avatar, authorId: author.id, images, video };
}

function finishX(t, statusId, sourceUrl) {
  const isImage = Array.isArray(t.images) && t.images.length > 0;
  const video = t.video || null;
  return {
    ok: true,
    platform: 'x',
    noteType: video ? 'video' : 'image',
    noteId: statusId || '',
    sourceUrl: sourceUrl || '',
    title: (t.body || '').slice(0, 60),
    author: { name: t.authorName || '', avatar: t.authorAvatar || '', id: t.authorId || '' },
    body: t.body || '',
    tags: (t.body.match(/#[^\s#]+/g) || []).map((x) => x.slice(1)),
    coverUrl: video ? video.coverUrl : isImage ? t.images[0].url : null,
    images: isImage ? t.images : [],
    video: video,
    audioUrl: null,
    audioNote: video ? '音频已在视频里，无需单独下载。' : null,
    imageNote: null,
    duration: video ? video.duration || 0 : 0,
  };
}

function twitterSyndicationToken(tweetId) {
  return ((Number(tweetId) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
}

function twitterOrigPhotoUrl(url) {
  const u = decodeEntities(String(url || ''));
  if (!u) return '';
  if (u.indexOf('pbs.twimg.com/media/') === -1) return u;
  if (/[?&]name=/.test(u)) return u.replace(/([?&]name=)[^&]+/, '$1orig');
  return u + (u.indexOf('?') === -1 ? '?name=orig' : '&name=orig');
}

function twitterBestMp4Variant(variants) {
  const best = pickXBestMp4(variants);
  if (!best) return null;
  const dim = best.url.match(/\/vid\/(?:avc1\/)?(\d+)x(\d+)\//);
  const height = dim ? Math.min(parseInt(dim[1], 10), parseInt(dim[2], 10)) : 0;
  return { url: decodeEntities(best.url), qualityLabel: heightQualityLabel(height) || 'HD', bitrate: best.bitrate || 0 };
}

function cleanTwitterBody(text, hasMedia) {
  const s = String(text || '').trim();
  if (!hasMedia) return s;
  return s.replace(/(?:\s*https:\/\/t\.co\/[A-Za-z0-9]+)+\s*$/, '').trim();
}

/** 纯函数：解析 X 嵌入接口 cdn.syndication.twimg.com/tweet-result 返回（兜底通道）。 */
function parseTwitterSyndicationData(json, tweetId, sourceUrl) {
  if (!json || typeof json !== 'object' || json.__typename === 'TweetTombstone') return null;
  if (!json.text && !Array.isArray(json.mediaDetails) && !Array.isArray(json.photos)) return null;
  const user = json.user || {};
  const details = Array.isArray(json.mediaDetails) ? json.mediaDetails : [];
  const images = [];
  let video = null;
  let duration = 0;

  const collectMedia = (list, photoFallback) => {
    for (let i = 0; i < list.length; i++) {
      const m = list[i] || {};
      if (m.type === 'photo' && m.media_url_https) {
        const orig = twitterOrigPhotoUrl(m.media_url_https);
        const info = m.original_info || {};
        images.push({
          index: images.length,
          url: orig,
          width: info.width || null,
          height: info.height || null,
          liveVideoUrl: null,
          quality: 'original',
          originalUrl: orig,
        });
      } else if ((m.type === 'video' || m.type === 'animated_gif') && m.video_info) {
        const best = twitterBestMp4Variant(m.video_info.variants);
        const cover = m.media_url_https ? decodeEntities(m.media_url_https) : null;
        if (best) {
          if (!video) {
            video = { url: best.url, coverUrl: cover, qualityLabel: best.qualityLabel };
            if (m.video_info.duration_millis) duration = Math.round(m.video_info.duration_millis / 1000);
          } else if (cover) {
            images.push({
              index: images.length,
              url: cover,
              width: (m.original_info && m.original_info.width) || null,
              height: (m.original_info && m.original_info.height) || null,
              liveVideoUrl: best.url,
              quality: 'original',
              originalUrl: cover,
            });
          }
        }
      }
    }
    if (!images.length && !video && Array.isArray(photoFallback)) {
      for (let i = 0; i < photoFallback.length; i++) {
        const p = photoFallback[i] || {};
        if (!p.url) continue;
        const orig = twitterOrigPhotoUrl(p.url);
        images.push({
          index: images.length,
          url: orig,
          width: p.width || null,
          height: p.height || null,
          liveVideoUrl: null,
          quality: 'original',
          originalUrl: orig,
        });
      }
    }
  };

  collectMedia(details, json.photos);
  if (!images.length && !video && json.quoted_tweet) {
    collectMedia(
      Array.isArray(json.quoted_tweet.mediaDetails) ? json.quoted_tweet.mediaDetails : [],
      json.quoted_tweet.photos
    );
  }

  const body = cleanTwitterBody(json.text, images.length > 0 || !!video);
  const avatar = user.profile_image_url_https
    ? decodeEntities(user.profile_image_url_https).replace('_normal.', '_400x400.')
    : '';
  const entityTags =
    json.entities && Array.isArray(json.entities.hashtags)
      ? json.entities.hashtags.map((h) => h.text).filter(Boolean)
      : [];
  const tags = entityTags.length ? entityTags : extractHashtags(body);

  return {
    ok: true,
    platform: 'x',
    noteType: video && !images.length ? 'video' : 'image',
    noteId: String(json.id_str || tweetId || ''),
    sourceUrl: sourceUrl || 'https://x.com/i/status/' + tweetId,
    title: body.slice(0, 60) || (user.name ? user.name + ' 的推文' : ''),
    author: {
      name: user.name || (user.screen_name ? '@' + user.screen_name : ''),
      avatar,
      id: String(user.id_str || user.screen_name || ''),
    },
    body,
    tags,
    coverUrl: (video && video.coverUrl) || (images[0] ? images[0].url : null),
    images,
    video,
    duration,
    audioUrl: null,
    audioNote: video ? '音频已在视频里，无需单独下载。' : null,
    videoNote: null,
    imageNote: null,
  };
}

/** 纯函数：解析 api.fxtwitter.com/status/<id> 公共兜底接口返回。 */
function parseFxTwitterData(json, tweetId, sourceUrl) {
  const tw = json && json.tweet;
  if (!tw || typeof tw !== 'object') return null;
  const author = tw.author || {};
  const media = tw.media || {};
  const photos = Array.isArray(media.photos) ? media.photos : [];
  const videos = Array.isArray(media.videos) ? media.videos : [];
  const images = photos
    .filter((p) => p && p.url)
    .map((p, i) => {
      const orig = twitterOrigPhotoUrl(p.url);
      return {
        index: i,
        url: orig,
        width: p.width || null,
        height: p.height || null,
        liveVideoUrl: null,
        quality: 'original',
        originalUrl: orig,
      };
    });
  let video = null;
  let duration = 0;
  if (videos.length && videos[0] && videos[0].url) {
    const v0 = videos[0];
    video = {
      url: decodeEntities(v0.url),
      coverUrl: v0.thumbnail_url ? decodeEntities(v0.thumbnail_url) : null,
      qualityLabel: heightQualityLabel(Math.min(v0.width || 0, v0.height || 0)) || 'HD',
    };
    duration = Math.round(Number(v0.duration) || 0);
  }
  const body = String(tw.text || '').trim();
  return {
    ok: true,
    platform: 'x',
    noteType: video && !images.length ? 'video' : 'image',
    noteId: String(tw.id || tweetId || ''),
    sourceUrl: sourceUrl || tw.url || 'https://x.com/i/status/' + tweetId,
    title: body.slice(0, 60) || (author.name ? author.name + ' 的推文' : ''),
    author: {
      name: author.name || (author.screen_name ? '@' + author.screen_name : ''),
      avatar: author.avatar_url ? decodeEntities(author.avatar_url) : '',
      id: String(author.id || author.screen_name || ''),
    },
    body,
    tags: extractHashtags(body),
    coverUrl: (video && video.coverUrl) || (images[0] ? images[0].url : null),
    images,
    video,
    duration,
    audioUrl: null,
    audioNote: video ? '音频已在视频里，无需单独下载。' : null,
    videoNote: null,
    imageNote: null,
  };
}

async function parseX(inputUrl) {
  let statusId = extractXStatusId(inputUrl);
  let resolved = inputUrl;
  if (!statusId && hostMatches(inputUrl, ['t.co'])) {
    try {
      const r = await getText(inputUrl, 'https://x.com/', FETCH_TIMEOUT_MS, { 'User-Agent': DESKTOP_UA });
      if (r.finalUrl) {
        resolved = r.finalUrl;
        statusId = extractXStatusId(r.finalUrl);
      }
      if (!statusId && r.text) {
        const m = r.text.match(/https?:\/\/(?:x|twitter)\.com\/[^\s"'<>]+\/status(?:es)?\/(\d{6,25})/i);
        if (m) {
          resolved = m[0];
          statusId = m[1];
        }
      }
    } catch (e) {
      // 忽略，下面统一报 bad_link
    }
  }
  if (!statusId) {
    return { ok: false, errorCode: 'bad_link', error: '没找到推文编号，请粘贴完整的 X 分享链接。' };
  }

  // 1) 主路径：推文页 SSR RSC 数据（机房 IP 稳定无 429）
  let rateLimited = false;
  try {
    const pageUrl = 'https://x.com/i/status/' + statusId;
    const r = await getText(pageUrl, 'https://x.com/', FETCH_TIMEOUT_MS, { 'User-Agent': DESKTOP_UA });
    if (r.status === 429) {
      rateLimited = true;
    } else if (r.status === 200 && r.text) {
      const data = parseXTweetData(r.text, statusId);
      if (data && (data.body || data.video || (data.images && data.images.length))) {
        return finishX(data, statusId, resolved);
      }
    }
  } catch (e) {
    // 进入兜底通道
  }

  // 2) 兜底 A：X 嵌入接口
  let syndicationResult = null;
  try {
    const token = twitterSyndicationToken(statusId);
    const r = await getJson(
      'https://cdn.syndication.twimg.com/tweet-result?id=' + statusId + '&lang=zh-cn&token=' + token,
      { 'User-Agent': DESKTOP_UA, Accept: 'application/json', Referer: 'https://platform.twitter.com/' },
      FETCH_TIMEOUT_MS
    );
    if (r.status === 200 && r.data && typeof r.data === 'object') {
      syndicationResult = parseTwitterSyndicationData(r.data, statusId, resolved);
    }
  } catch (e) {
    // 进入兜底 B
  }
  if (syndicationResult && (syndicationResult.images.length || syndicationResult.video)) {
    return syndicationResult;
  }

  // 3) 兜底 B：fxtwitter 公共接口
  try {
    const r2 = await getJson(
      'https://api.fxtwitter.com/status/' + statusId,
      { 'User-Agent': DESKTOP_UA, Accept: 'application/json' },
      FETCH_TIMEOUT_MS
    );
    if (r2.status === 200 && r2.data && typeof r2.data === 'object') {
      const fx = parseFxTwitterData(r2.data, statusId, resolved);
      if (fx) return fx;
    }
  } catch (e) {
    // 兜底失败时若 syndication 拿到了纯文本也如实返回
  }
  if (syndicationResult) return syndicationResult;

  if (rateLimited) {
    return { ok: false, errorCode: 'x_rate_limited', error: 'X 限流了，稍后再试。' };
  }
  return { ok: false, errorCode: 'x_unavailable', error: '这条推文读不到，可能是已删除、设为私密或需要登录。' };
}
const parseTwitter = parseX;

// ---------- Instagram ----------

function isInstagramUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.instagram);
}

function extractInstagramInfoFromUrl(url) {
  const m = String(url || '').match(/\/(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,30})/i);
  if (!m) return null;
  const rawKind = m[1].toLowerCase();
  return { kind: rawKind === 'reels' ? 'reel' : rawKind, shortcode: m[2] };
}

/** 纯函数：解析 Instagram GraphQL / embed gql_data 中的 shortcode_media / xdt_shortcode_media 节点。 */
function parseInstagramMediaNode(media, shortcode, sourceUrl) {
  if (!media || typeof media !== 'object') return null;
  const owner = media.owner || {};
  const capEdges = media.edge_media_to_caption && media.edge_media_to_caption.edges;
  const body =
    (Array.isArray(capEdges) && capEdges[0] && capEdges[0].node && capEdges[0].node.text) ||
    (media.caption && media.caption.text) ||
    '';

  const sidecar = media.edge_sidecar_to_children && media.edge_sidecar_to_children.edges;
  const images = [];
  let video = null;
  let duration = Math.round(Number(media.video_duration) || 0);

  if (Array.isArray(sidecar) && sidecar.length) {
    for (let i = 0; i < sidecar.length; i++) {
      const node = sidecar[i] && sidecar[i].node;
      if (!node) continue;
      const disp = node.display_url ? decodeEntities(node.display_url) : '';
      const vUrl = node.is_video && node.video_url ? decodeEntities(node.video_url) : null;
      if (!disp && !vUrl) continue;
      const dim = node.dimensions || {};
      images.push({
        index: images.length,
        url: disp || vUrl,
        width: dim.width || null,
        height: dim.height || null,
        liveVideoUrl: vUrl,
        quality: 'original',
        originalUrl: disp || null,
      });
    }
  } else if (media.is_video && media.video_url) {
    const dim = media.dimensions || {};
    video = {
      url: decodeEntities(media.video_url),
      coverUrl: media.display_url ? decodeEntities(media.display_url) : null,
      qualityLabel: heightQualityLabel(Math.min(dim.width || 0, dim.height || 0)) || 'HD',
    };
  } else if (media.display_url) {
    const u = decodeEntities(media.display_url);
    const dim = media.dimensions || {};
    images.push({
      index: 0,
      url: u,
      width: dim.width || null,
      height: dim.height || null,
      liveVideoUrl: null,
      quality: 'original',
      originalUrl: u,
    });
  }

  if (!images.length && !video) return null;
  return {
    ok: true,
    platform: 'instagram',
    noteType: video && !images.length ? 'video' : 'image',
    noteId: String(media.shortcode || shortcode || ''),
    sourceUrl: sourceUrl || 'https://www.instagram.com/p/' + shortcode + '/',
    title: body.slice(0, 60) || (owner.username ? '@' + owner.username + ' 的 Instagram' : ''),
    author: {
      name: owner.full_name || owner.username || '',
      avatar: owner.profile_pic_url ? decodeEntities(owner.profile_pic_url) : '',
      id: String(owner.id || owner.username || ''),
    },
    body,
    tags: extractHashtags(body),
    coverUrl: (video && video.coverUrl) || (images[0] ? images[0].url : null),
    images,
    video,
    duration,
    audioUrl: null,
    audioNote: video ? '音频已在视频里，请直接下载视频。' : null,
    videoNote: null,
    imageNote: null,
  };
}

/** 纯函数：解析 Instagram 官方公开嵌入页 /embed/captioned/ HTML。 */
function parseInstagramEmbedHtml(html, shortcode, sourceUrl) {
  if (!html) return null;
  const candidates = [html, unescapeEmbeddedText(html)];
  for (let i = 0; i < candidates.length; i++) {
    const text = candidates[i];
    const gql = extractBalancedJson(text, '"gql_data"');
    const media = (gql && gql.shortcode_media) || extractBalancedJson(text, '"shortcode_media"');
    if (media) {
      const parsed = parseInstagramMediaNode(media, shortcode, sourceUrl);
      if (parsed) return parsed;
    }
  }
  const imgM = html.match(/class="[^"]*EmbeddedMediaImage[^"]*"[^>]*src="([^"]+)"/i) ||
    html.match(/src="([^"]+)"[^>]*class="[^"]*EmbeddedMediaImage[^"]*"/i);
  const vidM = html.match(/<video[^>]*src="([^"]+)"/i);
  const userM = html.match(/class="[^"]*UsernameText[^"]*"[^>]*>([^<]+)</i);
  const capM = html.match(/class="[^"]*Caption[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
  const imgUrl = imgM ? decodeHtmlEntities(imgM[1]) : '';
  const vidUrl = vidM ? decodeHtmlEntities(vidM[1]) : '';
  if (!imgUrl && !vidUrl) return null;
  const body = capM ? stripWeiboHtml(capM[1]) : '';
  const authorName = userM ? decodeHtmlEntities(userM[1]).trim() : '';
  return {
    ok: true,
    platform: 'instagram',
    noteType: vidUrl ? 'video' : 'image',
    noteId: String(shortcode || ''),
    sourceUrl: sourceUrl || 'https://www.instagram.com/p/' + shortcode + '/',
    title: body.slice(0, 60) || (authorName ? '@' + authorName + ' 的 Instagram' : ''),
    author: { name: authorName, avatar: '', id: authorName },
    body,
    tags: extractHashtags(body),
    coverUrl: imgUrl || null,
    images: vidUrl
      ? []
      : [{ index: 0, url: imgUrl, width: null, height: null, liveVideoUrl: null, quality: 'original', originalUrl: imgUrl }],
    video: vidUrl ? { url: vidUrl, coverUrl: imgUrl || null, qualityLabel: 'HD' } : null,
    duration: 0,
    audioUrl: null,
    audioNote: vidUrl ? '音频已在视频里，请直接下载视频。' : null,
    videoNote: null,
    imageNote: null,
  };
}

const IG_CRAWLER_UA = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';

function pickIgBestImage(item) {
  const cands = item && item.image_versions2 && Array.isArray(item.image_versions2.candidates)
    ? item.image_versions2.candidates
    : [];
  let best = null;
  let bestArea = -1;
  for (let i = 0; i < cands.length; i++) {
    const c = cands[i];
    if (!c || !c.url) continue;
    const area = (Number(c.width) || 0) * (Number(c.height) || 0);
    if (area > bestArea) {
      bestArea = area;
      best = c;
    }
  }
  if (best) return { url: decodeEntities(best.url), width: best.width || null, height: best.height || null };
  if (item && item.display_uri) {
    return { url: decodeEntities(item.display_uri), width: item.original_width || null, height: item.original_height || null };
  }
  return null;
}

function pickIgBestVideo(versions) {
  if (!Array.isArray(versions) || !versions.length) return null;
  let best = null;
  let bestArea = -1;
  for (let i = 0; i < versions.length; i++) {
    const v = versions[i];
    if (!v || !v.url) continue;
    const area = (Number(v.width) || 0) * (Number(v.height) || 0);
    if (!best || area > bestArea) {
      bestArea = area;
      best = v;
    }
  }
  return best ? { url: decodeEntities(best.url), width: best.width || 0, height: best.height || 0 } : null;
}

/** 纯函数：解析 Instagram SSR 页面内嵌的 Polaris 媒体节点（video_versions / image_versions2 / carousel_media）。 */
function parseInstagramPolarisMedia(media, shortcode, sourceUrl) {
  if (!media || typeof media !== 'object') return null;
  const owner = media.user || {};
  const body = (media.caption && typeof media.caption.text === 'string' ? media.caption.text : '') || '';
  const carousel = Array.isArray(media.carousel_media) ? media.carousel_media : [];
  const images = [];
  let video = null;
  const duration = Math.round(Number(media.video_duration) || 0);

  if (carousel.length) {
    for (let i = 0; i < carousel.length; i++) {
      const slide = carousel[i];
      if (!slide || typeof slide !== 'object') continue;
      const img = pickIgBestImage(slide);
      const vid = pickIgBestVideo(slide.video_versions);
      if (!img && !vid) continue;
      images.push({
        index: images.length,
        url: (img && img.url) || vid.url,
        width: (img && img.width) || slide.original_width || null,
        height: (img && img.height) || slide.original_height || null,
        liveVideoUrl: vid ? vid.url : null,
        quality: 'original',
        originalUrl: img ? img.url : null,
      });
    }
  } else {
    const vid = pickIgBestVideo(media.video_versions);
    const img = pickIgBestImage(media);
    if (vid) {
      const minSide = Math.min(
        vid.width || media.original_width || 0,
        vid.height || media.original_height || 0
      );
      video = {
        url: vid.url,
        coverUrl: img ? img.url : null,
        qualityLabel: heightQualityLabel(minSide) || 'HD',
      };
    } else if (img) {
      images.push({
        index: 0,
        url: img.url,
        width: img.width || media.original_width || null,
        height: img.height || media.original_height || null,
        liveVideoUrl: null,
        quality: 'original',
        originalUrl: img.url,
      });
    }
  }

  if (!images.length && !video) return null;
  return {
    ok: true,
    platform: 'instagram',
    noteType: video && !images.length ? 'video' : 'image',
    noteId: String(media.code || shortcode || ''),
    sourceUrl: sourceUrl || 'https://www.instagram.com/p/' + shortcode + '/',
    title: body.slice(0, 60) || (owner.username ? '@' + owner.username + ' 的 Instagram' : ''),
    author: {
      name: owner.full_name || owner.username || '',
      avatar: owner.profile_pic_url ? decodeEntities(owner.profile_pic_url) : '',
      id: String(owner.pk || owner.id || owner.username || ''),
    },
    body,
    tags: extractHashtags(body),
    coverUrl: (video && video.coverUrl) || (images[0] ? images[0].url : null),
    images,
    video,
    duration,
    audioUrl: null,
    audioNote: video ? '音频已在视频里，请直接下载视频。' : null,
    videoNote: null,
    imageNote: null,
  };
}

function findInstagramPolarisMedia(obj, shortcode, depth) {
  if (!obj || typeof obj !== 'object' || depth > 25) return null;
  if (Array.isArray(obj)) {
    let fallback = null;
    for (let i = 0; i < obj.length; i++) {
      const hit = findInstagramPolarisMedia(obj[i], shortcode, depth + 1);
      if (hit) {
        if (!shortcode || hit.code === shortcode) return hit;
        if (!fallback) fallback = hit;
      }
    }
    return fallback;
  }
  const hasMedia =
    (Array.isArray(obj.video_versions) && obj.video_versions.length > 0) ||
    (Array.isArray(obj.carousel_media) && obj.carousel_media.length > 0) ||
    (obj.image_versions2 && Array.isArray(obj.image_versions2.candidates) && obj.image_versions2.candidates.length > 0);
  if (hasMedia && (obj.code || obj.pk || obj.media_type)) {
    return obj;
  }
  const keys = Object.keys(obj);
  let fallback = null;
  for (let i = 0; i < keys.length; i++) {
    const hit = findInstagramPolarisMedia(obj[keys[i]], shortcode, depth + 1);
    if (hit) {
      if (!shortcode || hit.code === shortcode) return hit;
      if (!fallback) fallback = hit;
    }
  }
  return fallback;
}

/** 纯函数：解析 Instagram 规范页 SSR <script type="application/json"> 中的 Polaris 媒体数据。 */
function parseInstagramSsrHtml(html, shortcode, sourceUrl) {
  if (!html) return null;
  const re = /<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const raw = m[1];
    if (!raw || (raw.indexOf('video_versions') === -1 && raw.indexOf('carousel_media') === -1 && raw.indexOf('image_versions2') === -1)) {
      continue;
    }
    const json = safeJsonParse(raw);
    if (!json) continue;
    const media = findInstagramPolarisMedia(json, shortcode, 0);
    if (media) {
      const parsed = parseInstagramPolarisMedia(media, shortcode, sourceUrl);
      if (parsed) return parsed;
    }
  }
  return null;
}

/** 纯函数：OpenGraph 兜底提取公开 Instagram 页面。 */
function parseInstagramOgHtml(html, shortcode, sourceUrl) {
  if (!html) return null;
  const ogVideo = extractMetaContent(html, 'og:video') || extractMetaContent(html, 'og:video:secure_url');
  const ogImage = extractMetaContent(html, 'og:image');
  if (!ogVideo && !ogImage) return null;
  const ogTitle = extractMetaContent(html, 'og:title');
  const ogDesc = extractMetaContent(html, 'og:description');
  const body = ogDesc || ogTitle || '';
  return {
    ok: true,
    platform: 'instagram',
    noteType: ogVideo ? 'video' : 'image',
    noteId: String(shortcode || ''),
    sourceUrl: sourceUrl || 'https://www.instagram.com/p/' + shortcode + '/',
    title: (ogTitle || body).slice(0, 60),
    author: { name: '', avatar: '', id: '' },
    body,
    tags: extractHashtags(body),
    coverUrl: ogImage || null,
    images: ogVideo
      ? []
      : [{ index: 0, url: ogImage, width: null, height: null, liveVideoUrl: null, quality: 'original', originalUrl: ogImage }],
    video: ogVideo ? { url: ogVideo, coverUrl: ogImage || null, qualityLabel: 'HD' } : null,
    duration: 0,
    audioUrl: null,
    audioNote: ogVideo ? '音频已在视频里，请直接下载视频。' : null,
    videoNote: null,
    imageNote: null,
  };
}

async function parseInstagram(inputUrl) {
  const info = extractInstagramInfoFromUrl(inputUrl);
  if (!info) {
    return {
      ok: false,
      errorCode: 'bad_link',
      error: '暂只支持 Instagram 公开帖子与 Reels 链接（含 /p/、/reel/ 或 /tv/），暂不支持私密账号与快拍。',
    };
  }
  const canonical = 'https://www.instagram.com/' + info.kind + '/' + info.shortcode + '/';
  let sawLoginWall = false;

  // 1) 规范页 SSR 抓取（使用爬虫 UA 获取完整内嵌 Polaris 媒体 JSON，含视频/图集/作者/文案）
  let ogFallback = null;
  try {
    const r0 = await getText(canonical, 'https://www.instagram.com/', FETCH_TIMEOUT_MS, {
      'User-Agent': IG_CRAWLER_UA,
      Accept: 'text/html,*/*;q=0.8',
    });
    if (r0.finalUrl && /\/accounts\/login/i.test(r0.finalUrl)) sawLoginWall = true;
    if (r0.status === 200 && r0.text) {
      const ssrHit = parseInstagramSsrHtml(r0.text, info.shortcode, canonical);
      if (ssrHit) return ssrHit;
      ogFallback = parseInstagramOgHtml(r0.text, info.shortcode, canonical);
      if (/\/accounts\/login|LoginForm/i.test(r0.text)) sawLoginWall = true;
    }
  } catch (e) {
    // 进入下一路
  }

  // 2) 官方公开嵌入页（免登录展示公开帖与轮播，使用爬虫 UA 避免 SPA 空壳）
  try {
    const r = await getText(
      canonical + 'embed/captioned/',
      'https://www.instagram.com/',
      FETCH_TIMEOUT_MS,
      { 'User-Agent': IG_CRAWLER_UA, Accept: 'text/html,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' }
    );
    if (r.status === 200 && r.text) {
      const hit = parseInstagramEmbedHtml(r.text, info.shortcode, canonical);
      if (hit) return hit;
    }
  } catch (e) {
    // 进入下一路
  }

  // 3) Instagram 公开 Web GraphQL 帖子查询
  try {
    const form =
      'variables=' +
      encodeURIComponent(JSON.stringify({ shortcode: info.shortcode })) +
      '&doc_id=8845758582119845';
    const r2 = await postFormText(
      'https://www.instagram.com/graphql/query',
      form,
      {
        'User-Agent': DESKTOP_UA,
        'X-IG-App-ID': '936619743392459',
        'X-FB-LSD': 'AVqbxe3J_YA',
        Referer: canonical,
      },
      FETCH_TIMEOUT_MS
    );
    if (r2.status === 200 && r2.text) {
      const json = safeJsonParse(r2.text);
      const media = json && json.data && (json.data.xdt_shortcode_media || json.data.shortcode_media);
      const hit = parseInstagramMediaNode(media, info.shortcode, canonical);
      if (hit) return hit;
    }
  } catch (e) {
    // 进入 OpenGraph 兜底
  }

  if (ogFallback) return ogFallback;

  if (sawLoginWall) {
    return {
      ok: false,
      errorCode: 'ig_login_required',
      error: 'Instagram 要求登录才能查看该帖子（可能为私密/年龄限制内容或机房 IP 被限），请确认帖子公开后重试。',
    };
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: '没读到这条 Instagram 帖子，可能是私密内容、已删除或被拦截，请稍后再试。',
  };
}

// ---------- Reddit ----------

function isRedditUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.reddit);
}

function extractRedditInfoFromUrl(url) {
  const u = String(url || '');
  let m = u.match(/\/comments\/([a-z0-9]{4,12})/i);
  if (m) return { kind: 'id', id: m[1] };
  m = u.match(/^https?:\/\/redd\.it\/([a-z0-9]{4,12})(?:[/?#]|$)/i);
  if (m) return { kind: 'id', id: m[1] };
  m = u.match(/\/r\/[^/]+\/s\/([A-Za-z0-9]+)/i);
  if (m) return { kind: 'share', id: m[1] };
  return null;
}

function redditAudioCandidatesFromVideo(videoUrl) {
  const base = String(videoUrl || '').split('?')[0].replace(/\/[^/]+$/, '');
  if (!base || base.indexOf('v.redd.it/') === -1) return [];
  return [
    base + '/CMAF_AUDIO_128.mp4',
    base + '/DASH_AUDIO_128.mp4',
    base + '/DASH_audio.mp4',
  ];
}

/** 纯函数：解析 Reddit 官方公开 JSON (/comments/<id>.json?raw_json=1)。 */
function parseRedditListingData(listing, postId, sourceUrl) {
  const first = Array.isArray(listing) ? listing[0] : listing;
  const child = first && first.data && Array.isArray(first.data.children) ? first.data.children[0] : null;
  const outer = child && child.data;
  if (!outer || typeof outer !== 'object') return null;

  const extractMediaFromPost = (p) => {
    const imgs = [];
    let vid = null;
    let dur = 0;
    let audioCandidates = [];

    // 1) 多图相册
    if (p.is_gallery && p.media_metadata && typeof p.media_metadata === 'object') {
      const items = (p.gallery_data && Array.isArray(p.gallery_data.items))
        ? p.gallery_data.items
        : Object.keys(p.media_metadata).map((k) => ({ media_id: k }));
      for (let i = 0; i < items.length; i++) {
        const meta = p.media_metadata[items[i].media_id];
        if (!meta || !meta.s) continue;
        const raw = meta.s.u || meta.s.gif || '';
        if (!raw) continue;
        const u = decodeHtmlEntities(raw);
        imgs.push({
          index: imgs.length,
          url: u,
          width: meta.s.x || null,
          height: meta.s.y || null,
          liveVideoUrl: null,
          quality: 'original',
          originalUrl: u,
        });
      }
    }

    // 2) Reddit 原生视频 (v.redd.it)
    const rvid =
      (p.secure_media && p.secure_media.reddit_video) ||
      (p.media && p.media.reddit_video) ||
      (p.preview && p.preview.reddit_video_preview) ||
      null;
    if (rvid && rvid.fallback_url) {
      const vUrl = decodeHtmlEntities(rvid.fallback_url);
      const prevImg =
        p.preview &&
        Array.isArray(p.preview.images) &&
        p.preview.images[0] &&
        p.preview.images[0].source &&
        p.preview.images[0].source.url;
      vid = {
        url: vUrl,
        coverUrl: prevImg ? decodeHtmlEntities(prevImg) : null,
        qualityLabel: heightQualityLabel(rvid.height) || 'HD',
      };
      dur = Math.round(Number(rvid.duration) || 0);
      if (rvid.has_audio !== false && !rvid.is_gif) {
        audioCandidates = redditAudioCandidatesFromVideo(vUrl);
      }
    }

    // 3) 单张图片
    if (!imgs.length && !vid) {
      const direct = decodeHtmlEntities(p.url_overridden_by_dest || p.url || '');
      const prevSrc =
        p.preview &&
        Array.isArray(p.preview.images) &&
        p.preview.images[0] &&
        p.preview.images[0].source;
      if (p.post_hint === 'image' || /\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/i.test(direct)) {
        imgs.push({
          index: 0,
          url: direct,
          width: (prevSrc && prevSrc.width) || null,
          height: (prevSrc && prevSrc.height) || null,
          liveVideoUrl: null,
          quality: 'original',
          originalUrl: direct,
        });
      } else if (prevSrc && prevSrc.url) {
        const u = decodeHtmlEntities(prevSrc.url);
        imgs.push({
          index: 0,
          url: u,
          width: prevSrc.width || null,
          height: prevSrc.height || null,
          liveVideoUrl: null,
          quality: 'original',
          originalUrl: u,
        });
      }
    }

    return { images: imgs, video: vid, duration: dur, audioCandidates };
  };

  let media = extractMediaFromPost(outer);
  if (!media.images.length && !media.video && Array.isArray(outer.crosspost_parent_list) && outer.crosspost_parent_list[0]) {
    media = extractMediaFromPost(outer.crosspost_parent_list[0]);
  }

  const tags = [];
  if (outer.subreddit) tags.push(outer.subreddit);
  if (outer.link_flair_text) tags.push(String(outer.link_flair_text).trim());

  const canonical = outer.permalink ? 'https://www.reddit.com' + outer.permalink : sourceUrl || '';
  return {
    ok: true,
    platform: 'reddit',
    noteType: media.video && !media.images.length ? 'video' : 'image',
    noteId: String(outer.id || postId || ''),
    sourceUrl: canonical,
    title: decodeHtmlEntities(outer.title || '').slice(0, 120),
    author: {
      name: outer.author ? 'u/' + outer.author : '',
      avatar: '',
      id: String(outer.author || ''),
    },
    body: decodeHtmlEntities(outer.selftext || '').trim(),
    tags,
    coverUrl: (media.video && media.video.coverUrl) || (media.images[0] ? media.images[0].url : null),
    images: media.images,
    video: media.video,
    duration: media.duration,
    audioUrl: null,
    audioNote: media.video ? '该视频无独立音轨或音频在视频内。' : null,
    videoNote: null,
    imageNote: null,
    _audioCandidates: media.audioCandidates,
  };
}

async function probeRedditAudio(candidates) {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const results = await Promise.all(
    candidates.map(async (url) => {
      try {
        const r = await getBuffer(
          url,
          { 'User-Agent': DESKTOP_UA, Referer: 'https://www.reddit.com/', Range: 'bytes=0-15' },
          4000
        );
        return r && (r.status === 200 || r.status === 206) ? url : null;
      } catch (e) {
        return null;
      }
    })
  );
  return results.find(Boolean) || null;
}

/**
 * Reddit 兜底：直连 JSON 被挡时走 freeapi.pro（免费、无 key）。
 * 返回 mediaInfo.videoUrl 是 rapidsave 下载链接，其中 video_url / audio_url
 * 参数即 v.redd.it 直链；标题与作者用 Reddit oEmbed 补（oEmbed 不挡机房 IP）。
 * 只返回能用的结果，否则返回 null 交上层报原错。
 */
async function parseRedditViaFreeApi(postUrl, postId) {
  let videoUrl = null;
  let audioUrl = null;
  try {
    const r = await getJson(
      'https://freeapi.pro/api/alldl?url=' + encodeURIComponent(postUrl),
      { 'User-Agent': DESKTOP_UA, Accept: 'application/json' },
      FETCH_TIMEOUT_MS
    );
    if (r.status === 200 && r.data && r.data.success && r.data.mediaInfo) {
      const vu = String(r.data.mediaInfo.videoUrl || '');
      const vm = vu.match(/[?&]video_url=([^&]+)/);
      const am = vu.match(/[?&]audio_url=([^&]+)/);
      if (vm) { try { videoUrl = decodeURIComponent(vm[1]); } catch (e) { videoUrl = vm[1]; } }
      if (am) { try { audioUrl = decodeURIComponent(am[1]); } catch (e) { audioUrl = am[1]; } }
      // 有的返回直接就是 v.redd.it 直链
      if (!videoUrl && /^https?:\/\/v\.redd\.it\//i.test(vu)) videoUrl = vu.split('?')[0];
      if (!audioUrl && r.data.mediaInfo.audioUrl) audioUrl = String(r.data.mediaInfo.audioUrl);
    }
  } catch (e) {
    // 兜底失败就返回 null
  }
  if (!videoUrl && !audioUrl) return null;

  let title = '';
  let authorName = '';
  try {
    const oe = await getJson(
      'https://www.reddit.com/oembed?url=' + encodeURIComponent(postUrl),
      { 'User-Agent': DESKTOP_UA, Accept: 'application/json' },
      FETCH_TIMEOUT_MS
    );
    if (oe.status === 200 && oe.data && typeof oe.data === 'object') {
      title = String(oe.data.title || '');
      authorName = String(oe.data.author_name || '');
    }
  } catch (e) {
    // 标题拿不到就空着
  }

  const video = videoUrl
    ? { url: videoUrl, coverUrl: null, qualityLabel: 'HD' }
    : null;
  return {
    ok: true,
    platform: 'reddit',
    noteType: video ? 'video' : 'image',
    noteId: String(postId || ''),
    sourceUrl: postUrl || '',
    title: decodeHtmlEntities(title).slice(0, 120),
    author: { name: authorName ? 'u/' + authorName : '', avatar: '', id: authorName },
    body: '',
    tags: [],
    coverUrl: null,
    images: [],
    video,
    duration: 0,
    audioUrl: audioUrl || null,
    audioNote: null,
    videoNote: audioUrl ? 'Reddit 视频音画分离，已提供独立视频与音频下载（暂不支持自动合并）。' : null,
    imageNote: null,
  };
}

async function parseReddit(inputUrl) {
  let info = extractRedditInfoFromUrl(inputUrl);
  let resolved = inputUrl;
  if (info && info.kind === 'share') {
    // 分享短链 /r/<sub>/s/<code> 本身不含帖子 ID，必须拿到跳转后的 /comments/<id>。
    // 优先用 redirect:'manual' 直接读 301/302 的 Location 头（不拉帖子页，最稳）；
    // 再用桌面/手机 UA 跟随跳转，从 finalUrl、canonical、og:url、正文里找 ID。
    try {
      const headRes = await request({
        url: inputUrl,
        method: 'GET',
        header: { 'User-Agent': DESKTOP_UA },
        dataType: 'text',
        timeout: FETCH_TIMEOUT_MS,
        redirect: 'manual',
      });
      const loc = (headRes.header && (headRes.header.location || headRes.header.Location)) || '';
      if (loc) {
        resolved = loc;
        const f0 = extractRedditInfoFromUrl(loc);
        if (f0 && f0.kind === 'id') info = f0;
      }
    } catch (e) {
      // 换跟随跳转再试
    }
    const shareUAs = [DESKTOP_UA, MOBILE_UA];
    for (let i = 0; i < shareUAs.length && info.kind !== 'id'; i++) {
      try {
        const r = await getText(inputUrl, 'https://www.reddit.com/', FETCH_TIMEOUT_MS, { 'User-Agent': shareUAs[i] });
        if (r.finalUrl) {
          resolved = r.finalUrl;
          const f2 = extractRedditInfoFromUrl(r.finalUrl);
          if (f2 && f2.kind === 'id') info = f2;
        }
        if (info.kind !== 'id' && r.text) {
          const m = r.text.match(/\/comments\/([a-z0-9]{4,12})/i)
            || r.text.match(/<link[^>]*rel=["']canonical["'][^>]*href=["']([^"']*\/comments\/[a-z0-9]{4,12}[^"']*)["']/i)
            || r.text.match(/property=["']og:url["'][^>]*content=["']([^"']*\/comments\/[a-z0-9]{4,12}[^"']*)["']/i);
          const idText = m ? (m[1] && m[1].indexOf('/comments/') !== -1 ? m[1] : m[0]) : '';
          const idMatch = idText ? idText.match(/\/comments\/([a-z0-9]{4,12})/i) : null;
          if (idMatch) info = { kind: 'id', id: idMatch[1] };
        }
      } catch (e) {
        // 换下一个 UA 再试
      }
    }
    if (info.kind !== 'id') {
      return {
        ok: false,
        errorCode: 'reddit_share_unresolved',
        error: 'Reddit 分享短链没跳转到帖子页（可能是网络被拦截），请在 Reddit App 里点分享、复制包含 /comments/ 的完整帖子链接再粘贴。',
      };
    }
  }
  if (!info || info.kind !== 'id') {
    return {
      ok: false,
      errorCode: 'bad_link',
      error: '没找到 Reddit 帖子 ID，请粘贴包含 /comments/ 或 redd.it/ 的完整帖子链接。',
    };
  }

  const endpoints = [
    'https://www.reddit.com/comments/' + info.id + '.json?raw_json=1',
    'https://old.reddit.com/comments/' + info.id + '.json?raw_json=1',
  ];
  let lastStatus = 0;
  let parsed = null;
  for (let i = 0; i < endpoints.length; i++) {
    try {
      const r = await getJson(
        endpoints[i],
        { 'User-Agent': DESKTOP_UA, Accept: 'application/json' },
        FETCH_TIMEOUT_MS
      );
      lastStatus = r.status;
      if (r.status === 200 && r.data && typeof r.data === 'object') {
        parsed = parseRedditListingData(r.data, info.id, resolved);
        if (parsed) break;
      }
    } catch (e) {
      // 尝试下一个端点
    }
  }

  if (!parsed) {
    // 直连 JSON 被 Reddit 挡（机房 IP 403）时，用免费第三方提取接口兜底。
    // freeapi.pro 不用 key，实测能解析 Reddit 帖子与分享短链，返回 rapidsave 链接，
    // 其中 video_url / audio_url 参数就是 v.redd.it 的直链。
    const via = await parseRedditViaFreeApi(resolved, info.id);
    if (via) return via;
    if (lastStatus === 403 || lastStatus === 429) {
      return {
        ok: false,
        errorCode: 'reddit_blocked',
        error: 'Reddit 拦截了本次请求（HTTP ' + lastStatus + '），机房 IP 偶尔会被限流，请稍后重试。',
      };
    }
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: '没读到这条 Reddit 帖子，可能已删除、所在社区为私密社区或网络受限。',
    };
  }

  const audioCandidates = parsed._audioCandidates || [];
  delete parsed._audioCandidates;
  if (parsed.video && audioCandidates.length) {
    const audioUrl = await probeRedditAudio(audioCandidates);
    if (audioUrl) {
      parsed.audioUrl = audioUrl;
      parsed.audioNote = null;
      parsed.videoNote = 'Reddit 视频音画分离，已提供独立视频与音频下载（暂不支持自动合并）。';
    }
  }
  return parsed;
}

// ---------- TikTok ----------

function isTikTokUrl(url) {
  return hostMatches(url, PLATFORM_HOSTS.tiktok);
}

function extractTikTokIdFromUrl(url) {
  const m = String(url || '').match(/\/(?:video|photo)\/(\d{8,24})/);
  return m ? m[1] : null;
}

function extractTikTokIdFromHtml(html) {
  if (!html) return null;
  let m = html.match(/\/(?:video|photo)\/(\d{8,24})/);
  if (m) return m[1];
  m = html.match(/"aweme_id"\s*:\s*"(\d{8,24})"/);
  if (m) return m[1];
  return null;
}

/** 纯函数：归一化 TikTok itemStruct（支持视频与图集轮播）。 */
function parseTikTokItemStruct(item, itemId, sourceUrl) {
  if (!item || typeof item !== 'object') return null;
  const author = item.author || {};
  const videoObj = item.video || {};
  const music = item.music || {};
  const imagePost = item.imagePost || null;

  const images = [];
  if (imagePost && Array.isArray(imagePost.images)) {
    for (let i = 0; i < imagePost.images.length; i++) {
      const im = imagePost.images[i] || {};
      const list = (im.imageURL && Array.isArray(im.imageURL.urlList)) ? im.imageURL.urlList : [];
      if (!list.length) continue;
      const u = decodeEntities(list[0]);
      images.push({
        index: images.length,
        url: u,
        width: im.imageWidth || null,
        height: im.imageHeight || null,
        liveVideoUrl: null,
        quality: 'original',
        originalUrl: u,
      });
    }
  }

  const rawVideoUrl = videoObj.playAddr || videoObj.downloadAddr || '';
  const coverUrl = videoObj.originCover || videoObj.cover || (images[0] ? images[0].url : null);
  const video = !images.length && rawVideoUrl
    ? {
        url: decodeEntities(rawVideoUrl),
        coverUrl: coverUrl ? decodeEntities(coverUrl) : null,
        qualityLabel: heightQualityLabel(videoObj.height) || 'HD',
      }
    : null;

  if (!images.length && !video) return null;

  const body = String(item.desc || '').trim();
  const challenges = Array.isArray(item.challenges)
    ? item.challenges.map((c) => c && c.title).filter(Boolean)
    : [];
  const tags = challenges.length ? challenges : extractHashtags(body);
  const audioUrl = music.playUrl ? decodeEntities(music.playUrl) : null;

  return {
    ok: true,
    platform: 'tiktok',
    noteType: video ? 'video' : 'image',
    noteId: String(item.id || itemId || ''),
    sourceUrl: sourceUrl || '',
    title: body.slice(0, 60) || (author.nickname ? author.nickname + ' 的 TikTok' : ''),
    author: {
      name: author.nickname || author.uniqueId || '',
      avatar: decodeEntities(author.avatarLarger || author.avatarMedium || author.avatarThumb || ''),
      id: String(author.id || author.uniqueId || ''),
    },
    body,
    tags,
    coverUrl: coverUrl ? decodeEntities(coverUrl) : null,
    images,
    video,
    duration: Math.round(Number(videoObj.duration) || 0),
    audioUrl,
    audioNote: audioUrl ? null : (video ? '音乐在视频文件里。' : null),
    videoNote: null,
    imageNote: null,
  };
}

/** 纯函数：从 TikTok 页面 HTML（__UNIVERSAL_DATA_FOR_REHYDRATION__ / SIGI_STATE）提取作品。 */
function parseTikTokHtml(html, itemId, sourceUrl) {
  if (!html) return null;
  const uni = extractScriptTagJson(html, '__UNIVERSAL_DATA_FOR_REHYDRATION__');
  if (uni && uni.__DEFAULT_SCOPE__) {
    const scope = uni.__DEFAULT_SCOPE__;
    const detail = scope['webapp.video-detail'] || scope['webapp.reflow.video.detail'];
    const struct = detail && detail.itemInfo && detail.itemInfo.itemStruct;
    if (struct) {
      const hit = parseTikTokItemStruct(struct, itemId, sourceUrl);
      if (hit) return hit;
    }
  }
  const sigi = extractScriptTagJson(html, 'SIGI_STATE');
  if (sigi && sigi.ItemModule && typeof sigi.ItemModule === 'object') {
    const struct = (itemId && sigi.ItemModule[itemId]) || Object.values(sigi.ItemModule)[0];
    if (struct) {
      const hit = parseTikTokItemStruct(struct, itemId, sourceUrl);
      if (hit) return hit;
    }
  }
  return null;
}

async function parseTikTok(inputUrl) {
  let html = '';
  let finalUrl = inputUrl;
  let firstStatus = 0;
  try {
    const r = await getText(inputUrl, 'https://www.tiktok.com/', FETCH_TIMEOUT_MS, {
      'User-Agent': DESKTOP_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    });
    firstStatus = r.status;
    if (r.finalUrl) finalUrl = r.finalUrl;
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
  }

  const itemId = extractTikTokIdFromUrl(finalUrl) || extractTikTokIdFromUrl(inputUrl) || extractTikTokIdFromHtml(html);
  if (html) {
    const hit = parseTikTokHtml(html, itemId, finalUrl);
    if (hit) return hit;
  }

  if (itemId) {
    const canonical = 'https://www.tiktok.com/@_/video/' + itemId;
    if (canonical !== finalUrl) {
      try {
        const r2 = await getText(canonical, 'https://www.tiktok.com/', FETCH_TIMEOUT_MS, {
          'User-Agent': DESKTOP_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        });
        if (r2.status === 200 && r2.text) {
          const hit = parseTikTokHtml(r2.text, itemId, r2.finalUrl || canonical);
          if (hit) return hit;
        }
      } catch (e) {
        // 继续兜底
      }
    }
  }

  if (!itemId) {
    return {
      ok: false,
      errorCode: 'bad_link',
      error: '没找到 TikTok 作品 ID，请粘贴 TikTok App 里复制的完整分享链接。',
    };
  }
  if (firstStatus === 403 || firstStatus === 429) {
    return {
      ok: false,
      errorCode: 'tiktok_blocked',
      error: 'TikTok 拦截了本次请求（HTTP ' + firstStatus + '），请换个网络或稍后再试。',
    };
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: '没读到这条 TikTok 作品，可能是私密内容、地区限制、已删除或触发人机验证。',
  };
}

// ---------- 微信视频号（服务端解析：免费代理优先、元宝 cookie 兜底） ----------

function isWeixinChannelsUrl(url) {
  const u = String(url || '');
  if (hostMatches(u, PLATFORM_HOSTS.channels)) return true;
  // 分享短链 weixin.qq.com/sph/<id>；只认 /sph/ 路径，别误伤 mp.weixin.qq.com 公众号
  return /^(?:https?:\/\/)?weixin\.qq\.com\/sph\/[A-Za-z0-9_-]+/i.test(u.trim());
}

// ---------- 入口 ----------

function detectPlatform(url) {
  const u = String(url || '');
  if (isWeixinChannelsUrl(u)) return 'channels';
  if (isOasisUrl(u)) return 'oasis'; // 先于微博：m.oasis.weibo.cn 以 weibo.cn 结尾，会被微博规则误认
  if (isMeipaiUrl(u)) return 'meipai';
  if (isPeiyinxiuUrl(u)) return 'peiyinxiu';
  if (isKuaiyingUrl(u)) return 'kuaiying';
  if (isWeiboUrl(u)) return 'weibo';
  if (isKuaishouUrl(u)) return 'kuaishou';
  if (isPipixiaUrl(u)) return 'pipixia';
  if (isToutiaoUrl(u)) return 'toutiao';
  if (isHaokanUrl(u)) return 'haokan';
  if (isWeishiUrl(u)) return 'weishi';
  if (isZuiyouUrl(u)) return 'zuiyou';
  if (isPipigxUrl(u)) return 'pipigx';
  if (isCctvUrl(u)) return 'cctv';
  if (isYangshipinUrl(u)) return 'yangshipin';
  if (isLishipinUrl(u)) return 'lishipin';
  if (isPindaoUrl(u)) return 'pindao';
  if (hostMatches(u, PLATFORM_HOSTS.bilibili)) return 'bilibili';
  if (hostMatches(u, PLATFORM_HOSTS.douyin)) return 'douyin';
  if (hostMatches(u, PLATFORM_HOSTS.xiaohongshu)) return 'xiaohongshu';
  if (isXUrl(u)) return 'x';
  if (isInstagramUrl(u)) return 'instagram';
  if (isRedditUrl(u)) return 'reddit';
  if (isTikTokUrl(u)) return 'tiktok';
  if (isHongguoUrl(u)) return 'hongguo';
  if (hostMatches(u, PLATFORM_HOSTS.jianying)) return 'jianying';
  return null;
}

/** 入口解析：先认平台，再按平台解析。失败如实返回原因。 */
async function parseNote(input) {
  const text = String(input || '').trim();
  if (!text) {
    return { ok: false, errorCode: 'bad_input', error: '请先粘贴链接。' };
  }
  const urls = extractUrls(text);
  const url = urls.find((u) => detectPlatform(u)) || urls[0] || text;
  const target = detectPlatform(url);
  if (!target) {
    return {
      ok: false,
      errorCode: 'bad_link',
      error: '没认出这个链接，请粘贴 App 里复制的完整分享链接。',
    };
  }
  if (target === 'channels') {
    // 视频号解析要走服务端（代理/元宝 cookie 不能下发客户端），
    // 共享核心只识别，小程序靠这个错误码走 Vercel 兜底。
    return {
      ok: false,
      errorCode: 'channels_needs_server',
      error: '视频号需要服务器解析，请通过网页版解析。',
    };
  }
  if (target === 'jianying') {
    // 剪映模板页是 JS 壳，数据接口要页面自己的 byted_acrawler SDK 签名；
    // 共享核心跑不了浏览器，交给服务端 api/parse.js 的浏览器通道。
    return {
      ok: false,
      errorCode: 'jianying_needs_server',
      error: '剪映模板需要服务端浏览器解析，请通过网页版解析。',
    };
  }
  if (target === 'yangshipin') {
    // 央视频视频地址要页面自己的播放器实时生成 cKey；
    // 共享核心跑不了浏览器，交给服务端 api/parse.js 的浏览器通道。
    return {
      ok: false,
      errorCode: 'yangshipin_needs_server',
      error: '央视频需要服务端浏览器解析，请通过网页版解析。',
    };
  }
  try {
    if (target === 'x') return await parseX(url);
    if (target === 'weibo') return await parseWeibo(url);
    if (target === 'kuaishou') return await parseKuaishou(url);
    if (target === 'pipixia') return await parsePipixia(url);
    if (target === 'toutiao') return await parseToutiao(url);
    if (target === 'haokan') return await parseHaokan(url);
    if (target === 'weishi') return await parseWeishi(url);
    if (target === 'zuiyou') return await parseZuiyou(url);
    if (target === 'pipigx') return await parsePipigx(url);
    if (target === 'cctv') return await parseCctv(url);
    if (target === 'lishipin') return await parseLishipin(url);
    if (target === 'pindao') return await parsePindao(url);
    if (target === 'oasis') return await parseOasis(url);
    if (target === 'meipai') return await parseMeipai(url);
    if (target === 'peiyinxiu') return await parsePeiyinxiu(url);
    if (target === 'kuaiying') return await parseKuaiying(url);
    if (target === 'bilibili') return await parseBilibili(url);
    if (target === 'douyin') return await parseDouyin(url);
    if (target === 'xiaohongshu') return await parseXiaohongshu(url);
    if (target === 'instagram') return await parseInstagram(url);
    if (target === 'reddit') return await parseReddit(url);
    if (target === 'hongguo') return await parseHongguo(url);
    return await parseTikTok(url);
  } catch (e) {
    return {
      ok: false,
      errorCode: 'parse_error',
      error: '解析时出了点问题：' + ((e && e.message) || '未知错误') + '，请重试一次。',
    };
  }
}

  return {
    parseNote,
    detectPlatform,
    clearWeiboVisitorCache,
    parseXiaohongshu,
    parseDouyin,
    parseKuaishou,
    parseBilibili,
    parseWeibo,
    parseX,
    parseTwitter,
    extractXStatusId,
    extractTweetIdFromUrl,
    parseXTweetData,
    finishX,
    pickXBestMp4,
    isXUrl,
    isTwitterUrl,
    twitterSyndicationToken,
    twitterOrigPhotoUrl,
    parseTwitterSyndicationData,
    parseFxTwitterData,
    parseInstagram,
    parseReddit,
    parseTikTok,
    isInstagramUrl,
    isRedditUrl,
    isTikTokUrl,
    isWeixinChannelsUrl,
    extractInstagramInfoFromUrl,
    parseInstagramMediaNode,
    parseInstagramPolarisMedia,
    parseInstagramSsrHtml,
    parseInstagramEmbedHtml,
    parseInstagramOgHtml,
    extractRedditInfoFromUrl,
    parseRedditListingData,
    parseRedditViaFreeApi,
    extractTikTokIdFromUrl,
    parseTikTokItemStruct,
    parseTikTokHtml,
    weiboBidToMid,
    isWeiboUrl,
    extractWeiboIdFromUrl,
    extractWeiboIdFromHtml,
    stripWeiboHtml,
    extractWeiboTags,
    weiboVideoFromPageInfo,
    parseWeiboMblog,
    parseWeiboShowData,
    parseWeiboExtendData,
    parseWeiboAjaxData,
    parseWeiboVisitorResponse,
    weiboVisitorCookie,
    weiboPickBetterVideo,
    weiboFindMp4InHtml,
    finishWeibo,
    extractBvidFromUrl,
    extractBvidFromHtml,
    parseBilibiliViewData,
    parseBilibiliPageData,
    parseBilibiliPlayurlData,
    bilibiliQualityLabel,
    pickBilibiliPart,
    buildBilibiliBase,
    finishBilibili,
    registerBilibiliBuvid3,
    getBilibiliBuvid3,
    clearBilibiliBuvid3Cache,
    isValidBuvid3,
    extractXhsNote,
    parseDouyinNoteData,
    parseDouyinVideoData,
    tryParseDouyinPageHtml,
    registerDouyinTtwid,
    getDouyinTtwid,
    clearDouyinTtwidCache,
    parseTtwidFromSetCookie,
    extractTtwidFromHeaders,
    extractTtwidFromResponse,
    isValidTtwid,
    douyinShareUrl,
    fetchDouyinComments,
    parseDouyinCommentsData,
    normalizeDouyinComment,
    detectDouyinShareKind,
    finishDouyin,
    finishKuaishou,
    extractKuaishouData,
    parsePipixia,
    finishPipixia,
    extractPipixiaData,
    extractPipixiaPageJson,
    extractPipixiaItemIdFromUrl,
    findPipixiaVideoUrl,
    isPipixiaUrl,
    parseToutiao,
    finishToutiao,
    extractToutiaoData,
    extractToutiaoPageJson,
    extractToutiaoGidFromUrl,
    decodeToutiaoPlayToken,
    pickToutiaoBestMp4,
    isToutiaoUrl,
    parseHaokan,
    isHaokanUrl,
    extractHaokanVid,
    parseWeishi,
    isWeishiUrl,
    extractWeishiFeedId,
    parseZuiyou,
    isZuiyouUrl,
    extractZuiyouPid,
    parsePipigx,
    isPipigxUrl,
    extractPipigxPid,
    parseCctv,
    isCctvUrl,
    parseLishipin,
    isLishipinUrl,
    extractLishipinId,
    parsePindao,
    isPindaoUrl,
    extractPindaoPostId,
    extractPindaoGuildNumber,
    extractPindaoPosterUserId,
    parsePindaoDuration,
    fetchToutiaoComments,
    fetchPipixiaComments,
    normalizeToutiaoComment,
    parseToutiaoCommentsData,
    parseToutiaoRepliesData,
    fetchHaokanComments,
    normalizeHaokanComment,
    parseHaokanCommentsData,
    fetchYangshipinComments,
    normalizeYangshipinComment,
    parseYangshipinCommentsData,
    fetchPindaoComments,
    normalizePindaoComment,
    parsePindaoCommentsData,
    fetchBilibiliComments,
    normalizeBilibiliComment,
    parseBilibiliCommentsData,
    fetchWeiboComments,
    normalizeWeiboComment,
    parseWeiboCommentsData,
    fetchZuiyouComments,
    normalizeZuiyouComment,
    parseZuiyouCommentsData,
    fetchOasisComments,
    parseOasisCommentsHtml,
    fetchMeipaiComments,
    normalizeMeipaiComment,
    parseMeipaiCommentsData,
    parseOasis,
    isOasisUrl,
    extractOasisSid,
    oasisDurationSeconds,
    oasisHdUrl,
    parseMeipai,
    isMeipaiUrl,
    extractMeipaiId,
    meipaiDecodeVideo,
    decodeBase64ToString,
    parsePeiyinxiu,
    isPeiyinxiuUrl,
    extractPeiyinxiuId,
    parseKuaiying,
    isKuaiyingUrl,
    extractKuaiyingId,
    kuaiyingSignParams,
    md5Hex,
    parseHongguo,
    isHongguoUrl,
    fetchHongguoComments,
    parseHongguoCommentsData,
    normalizeHongguoComment,
    extractHongguoPageData,
    extractHongguoJsonLd,
    hongguoDurationSeconds,
    isYangshipinUrl,
    extractKuaishouIdFromUrl,
    extractKuaishouIdFromHtml,
    unescapeEmbeddedText,
    isKuaishouBlockedPage,
    isKuaishouUrl,
    awemeFromDetail,
    douyinImageEntry,
    douyinMotionUrl,
    probeOriginal,
    extractBalancedJson,
    decodeEntities,
    extractUrls,
    parseImageSize,
    isImageBytes,
    rawKeyFromUrl,
    extractAwemeIdFromHtml,
    extractNoteIdFromHtml,
    getText,
    getJson,
    postJson,
    postFormText,
    getBuffer,
    extractCookieValue,
  };
}

module.exports = { createParseCore };
