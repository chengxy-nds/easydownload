'use strict';
/**
 * 微信视频号解析（服务端专用，cookie 绝不下发客户端）。
 *
 * 两条路线（Xin 2026-12-25 定：代理优先、元宝兜底）：
 * 1. 免费代理 api.aiys.net：GET /api/wxsph?url=<分享链接>，返回 finder.video.qq.com
 *    直链（H.264，未加密时 X-encflag:0），约 24h 有效。代理背后是运营方自己的
 *    元宝账号，可能随时失效；不返回 decode_key，加密视频（X-encflag:1）走兜底。
 * 2. 元宝 cookie 兜底（env YUANBAO_COOKIE，未配置则跳过）：元宝解析接口换
 *    token+eid，再调视频号 get_feed_info 拿 videoUrl + decodeKey；
 *    decodeKey!=0 时视频前 128KiB 是 ISAAC64 加密，video.url 改写成
 *    /api/channels-file 解密代理地址（见 api/channels-file.js）。
 */

const CHANNELS_REFERER = 'https://channels.weixin.qq.com/';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PUBLIC_BASE = 'https://easydownload.xiaofucode.com';

/** 从粘贴文案里抽视频号分享链接；认 weixin.qq.com/sph/<id> 与 channels 域名链接。 */
function extractChannelsShareUrl(input) {
  const text = String(input || '');
  const sph = text.match(/https?:\/\/weixin\.qq\.com\/sph\/([A-Za-z0-9_-]+)/i);
  if (sph) return 'https://weixin.qq.com/sph/' + sph[1];
  const ch = text.match(/https?:\/\/channels\.weixin\.qq\.com\/[^\s"'<>，。；！？、）】》]*/i);
  if (ch) return ch[0];
  return '';
}

function isChannelsInput(input) {
  return !!extractChannelsShareUrl(input);
}

async function fetchWithTimeout(fetchImpl, url, opts, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 20000);
  try {
    return await fetchImpl(url, Object.assign({}, opts, { signal: ctrl.signal }));
  } finally {
    clearTimeout(timer);
  }
}

function cleanText(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function buildResult(fields) {
  const body = String(fields.body || '').trim();
  return {
    ok: true,
    platform: 'channels',
    noteType: fields.images && fields.images.length && !fields.videoUrl ? 'image' : 'video',
    noteId: fields.noteId || '',
    sourceUrl: fields.sourceUrl,
    title: cleanText(body).slice(0, 60),
    author: {
      name: fields.authorName || '',
      avatar: fields.authorAvatar || '',
      id: fields.authorId || '',
    },
    body,
    tags: [],
    coverUrl: fields.coverUrl || '',
    images: fields.images || [],
    video: fields.videoUrl
      ? {
          url: fields.videoUrl,
          coverUrl: fields.coverUrl || '',
          qualityLabel: fields.qualityLabel || '',
          size: Number(fields.size) || 0,
        }
      : null,
    audioUrl: '',
    duration: Number(fields.duration) || 0,
    videoNote: fields.videoNote || '',
  };
}

/** 探一下直链是否加密：Range 取头 16 字节看 X-encflag / ftyp。探不到不拦（按未加密处理）。 */
async function probeEncrypted(fetchImpl, videoUrl) {
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      videoUrl,
      { headers: { 'User-Agent': DESKTOP_UA, Referer: CHANNELS_REFERER, Range: 'bytes=0-15' } },
      10000
    );
    const enc = res.headers && res.headers.get ? res.headers.get('x-encflag') : '';
    if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
    return String(enc || '') === '1';
  } catch {
    return false;
  }
}

/** 路线 1：免费代理。失败抛错，交给兜底。 */
async function parseViaProxy(fetchImpl, shareUrl) {
  const api = 'https://api.aiys.net/api/wxsph?url=' + encodeURIComponent(shareUrl);
  const res = await fetchWithTimeout(fetchImpl, api, {
    headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error('代理返回 HTTP ' + res.status);
  const json = await res.json();
  const data = json && json.data;
  if (!json || Number(json.code) !== 200 || !data) {
    throw new Error('代理没解析出来' + (json && json.msg ? '（' + json.msg + '）' : ''));
  }
  const images = (Array.isArray(data.images) ? data.images : [])
    .map((im) => {
      const url = typeof im === 'string' ? im : im && (im.url || im.originalUrl);
      return url ? { url, originalUrl: url, quality: 'original' } : null;
    })
    .filter(Boolean);
  const videoUrl = typeof data.url === 'string' ? data.url : '';
  if (!videoUrl && !images.length) throw new Error('代理没返回视频地址');
  if (videoUrl) {
    let host = '';
    try {
      host = new URL(videoUrl).hostname.toLowerCase();
    } catch {
      throw new Error('代理返回的视频地址不对');
    }
    if (host !== 'finder.video.qq.com') throw new Error('代理返回的视频地址不对');
    if (await probeEncrypted(fetchImpl, videoUrl)) {
      const err = new Error('这条视频是加密的');
      err.code = 'CHANNELS_ENCRYPTED';
      throw err;
    }
  }
  const sphId = (shareUrl.match(/\/sph\/([A-Za-z0-9_-]+)/) || [])[1] || '';
  return buildResult({
    sourceUrl: shareUrl,
    noteId: sphId,
    body: data.desc || data.title || '',
    authorName: (data.author && data.author.name) || '',
    authorAvatar: (data.author && data.author.avatar) || '',
    authorId: (data.author && data.author.id) || '',
    coverUrl: data.cover || '',
    images,
    videoUrl,
    qualityLabel: data.quality || '',
    size: data.size,
    duration: data.duration,
    videoNote: videoUrl ? '直链约一天后过期，尽快保存。' : '',
  });
}

/** 路线 2：元宝 cookie 兜底。cookie 只从 env 读，绝不记录/回显。 */
async function parseViaYuanbao(fetchImpl, shareUrl, cookie, publicBase) {
  const res1 = await fetchWithTimeout(fetchImpl, 'https://yuanbao.tencent.com/api/weixin/get_parse_result', {
    method: 'POST',
    headers: {
      'User-Agent': DESKTOP_UA,
      'Content-Type': 'application/json',
      Referer: 'https://yuanbao.tencent.com/',
      Cookie: cookie,
    },
    body: JSON.stringify({ type: 'video_channel_url', url: shareUrl, scene: 1 }),
  });
  if (!res1.ok) throw new Error('元宝解析返回 HTTP ' + res1.status + '，cookie 可能过期了');
  const j1 = await res1.json();
  const d1 = (j1 && j1.data) || {};
  const playable = typeof d1.playable_url === 'string' ? d1.playable_url : '';
  let token = '';
  let eid = typeof d1.wx_export_id === 'string' ? d1.wx_export_id : '';
  try {
    const u = new URL(playable);
    token = u.searchParams.get('token') || '';
    eid = eid || u.searchParams.get('eid') || '';
  } catch {
    /* playable_url 不是完整 URL 时下面统一报错 */
  }
  if (!token || !eid) throw new Error('元宝没返回视频信息，cookie 可能过期了');

  const res2 = await fetchWithTimeout(
    fetchImpl,
    'https://channels.weixin.qq.com/finder-preview/api/feed/get_feed_info',
    {
      method: 'POST',
      headers: {
        'User-Agent': DESKTOP_UA,
        'Content-Type': 'application/json',
        Referer: CHANNELS_REFERER,
      },
      body: JSON.stringify({ baseReq: { generalToken: token }, exportId: eid }),
    }
  );
  if (!res2.ok) throw new Error('视频号接口返回 HTTP ' + res2.status);
  const j2 = await res2.json();
  const feed = (j2 && j2.data && j2.data.feedInfo) || {};
  const rawVideoUrl = typeof feed.videoUrl === 'string' ? feed.videoUrl : '';
  if (!rawVideoUrl) throw new Error('没拿到视频地址');
  const decodeKey = Number(feed.decodeKey) || 0;
  // 加密视频：直链前 128KiB 打不开，改走本站解密代理（dk 与直链同一次响应配对）
  const videoUrl =
    decodeKey !== 0
      ? publicBase +
        '/api/channels-file?url=' +
        encodeURIComponent(rawVideoUrl) +
        '&dk=' +
        encodeURIComponent(String(decodeKey))
      : rawVideoUrl;
  const sphId = (shareUrl.match(/\/sph\/([A-Za-z0-9_-]+)/) || [])[1] || '';
  return buildResult({
    sourceUrl: shareUrl,
    noteId: sphId,
    body: feed.description || feed.desc || feed.title || '',
    authorName: feed.nickname || feed.authorName || '',
    authorAvatar: feed.headUrl || feed.avatar || '',
    coverUrl: feed.coverUrl || feed.thumbUrl || '',
    videoUrl,
    size: feed.size || feed.videoSize,
    duration: feed.videoDuration || feed.duration,
    videoNote: '直链很快过期，尽快保存。',
  });
}

/**
 * 入口：代理优先，失败/加密再走元宝兜底（配了 YUANBAO_COOKIE 才走）。
 * 两条都不行时如实报错，不编造。
 */
async function parseChannels(input, opts) {
  const o = opts || {};
  const fetchImpl = o.fetchImpl || fetch;
  const env = o.env || process.env;
  const publicBase = o.publicBase || env.PUBLIC_BASE_URL || PUBLIC_BASE;
  const shareUrl = extractChannelsShareUrl(input);
  if (!shareUrl) {
    return { ok: false, errorCode: 'bad_link', error: '没认出这个视频号链接，请粘贴微信里复制的完整分享链接。' };
  }
  let proxyErr = null;
  try {
    return await parseViaProxy(fetchImpl, shareUrl);
  } catch (e) {
    proxyErr = e;
  }
  const cookie = String(env.YUANBAO_COOKIE || '').trim();
  if (cookie) {
    try {
      return await parseViaYuanbao(fetchImpl, shareUrl, cookie, publicBase);
    } catch (e) {
      return {
        ok: false,
        errorCode: 'channels_error',
        error: '视频号解析失败：' + ((e && e.message) || '未知错误') + '。请稍后再试。',
      };
    }
  }
  if (proxyErr && proxyErr.code === 'CHANNELS_ENCRYPTED') {
    return {
      ok: false,
      errorCode: 'channels_encrypted',
      error: '这条视频号是加密的，暂时解不开。换一条试试。',
    };
  }
  return {
    ok: false,
    errorCode: 'channels_error',
    error: '视频号解析失败，稍后再试一次。',
  };
}

module.exports = { parseChannels, extractChannelsShareUrl, isChannelsInput, CHANNELS_REFERER };
