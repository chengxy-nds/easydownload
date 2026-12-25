/**
 * Super 下载 · 小程序版解析入口（miniprogram/utils/parse.js）：薄适配层。
 * 解析逻辑在 core/parse-core.js（唯一事实来源，见 core 头部的注入约定）；
 * 本文件只做三件事：
 * 1) 把 wx.request 包成 core 要的 wx 形 request（注意：注册 ttwid / buvid3 时
 *    服务器返回的 cookie 在 res.cookies 里，res.header 里未必有 Set-Cookie，
 *    wx.request 原样返回即可，core 里两处都会读）；
 * 2) 把 wx.get/set/removeStorageSync 包成 storage（ttwid / buvid3 缓存约 180 天）；
 * 3) parseWithFallback / parseViaVercel（小程序专属：先手机直连，失败再调 Vercel 兜底）。
 * 改解析逻辑请改 core/parse-core.js，然后跑 node scripts/sync-core.js 同步。
 * 注意：wx.request 的 Cookie / User-Agent 可能被微信改写或忽略，直连结果以真机实测为准。
 */
const { createParseCore } = require('./core/parse-core');

const DEFAULT_VERCEL_PARSE_URL = 'https://easydownload.xiaofucode.com/api/parse';

function getVercelParseUrl() {
  try {
    if (typeof getApp === 'function') {
      const app = getApp();
      if (app && app.globalData && app.globalData.vercelParseUrl) {
        return app.globalData.vercelParseUrl;
      }
    }
  } catch (e) {
    // 非小程序运行环境（如 Node 单测）回退默认地址
  }
  return DEFAULT_VERCEL_PARSE_URL;
}
function getVercelFileUrl() {
  return getVercelParseUrl().replace(/\/api\/parse(?:\?.*)?$/, '/api/file');
}
const VERCEL_PARSE_URL = DEFAULT_VERCEL_PARSE_URL;

function getWx() {
  if (typeof wx !== 'undefined') return wx;
  if (typeof globalThis !== 'undefined' && globalThis.wx) return globalThis.wx;
  return null;
}

/** wx.request 的 Promise 封装（core 注入的 request）。 */
function wxRequestShim(opts) {
  return new Promise((resolve, reject) => {
    const w = getWx();
    if (!w || typeof w.request !== 'function') {
      reject(new Error('当前环境不支持网络请求'));
      return;
    }
    w.request({
      url: opts.url,
      method: opts.method || 'GET',
      data: opts.data,
      header: opts.header || {},
      dataType: opts.dataType,
      responseType: opts.responseType,
      timeout: opts.timeout || 15000,
      success: (res) => resolve(res),
      fail: (err) => reject(new Error((err && err.errMsg) || '网络请求失败')),
    });
  });
}

/** wx 存储的 storage 适配（core 的读写自带 try/catch，读不到走内存兜底）。 */
const wxStorage = {
  get: (k) => {
    const w = getWx();
    return w && typeof w.getStorageSync === 'function' ? w.getStorageSync(k) : null;
  },
  set: (k, v) => {
    const w = getWx();
    if (w && typeof w.setStorageSync === 'function') w.setStorageSync(k, v);
  },
  remove: (k) => {
    const w = getWx();
    if (w && typeof w.removeStorageSync === 'function') w.removeStorageSync(k);
  },
};

const core = createParseCore({ request: wxRequestShim, storage: wxStorage, platform: 'miniprogram' });

/** 服务器兜底：调 Vercel 的 /api/parse（同一份解析逻辑，跑在服务器上）。 */
async function parseViaVercel(input) {
  const res = await core.postJson(getVercelParseUrl(), { input }, 60000);
  if (res && res.data && typeof res.data === 'object') return res.data;
  return { ok: false, errorCode: 'fallback_error', error: '服务器解析没有返回有效结果。' };
}

/**
 * 完整解析：先手机直连，直连失败再调 Vercel 兜底。
 * 返回 { result, via }，via 是 'direct'（手机直连）/ 'vercel'（服务器兜底）/ 'none'（都失败）。
 */
async function parseWithFallback(input) {
  const direct = await core.parseNote(input);
  if (direct.ok) return { result: direct, via: 'direct' };
  if (direct.errorCode === 'bad_input') {
    return { result: direct, via: 'none', directError: direct.error };
  }
  let fb = null;
  try {
    fb = await parseViaVercel(input);
  } catch (e) {
    fb = null;
  }
  if (fb && fb.ok) return { result: fb, via: 'vercel', directError: direct.error };
  return { result: direct, via: 'none', directError: direct.error };
}

// 海外平台（X / Instagram / Reddit / TikTok）CDN 在国内受限且子域名多，统一走 Vercel /api/file 中转。
// 好看视频、皮皮搞笑的视频 CDN 子域名也不固定（vd*.bdstatic.com、video01/video03.szsttkj.com），
// 小程序白名单不支持通配符，同样走中转；微视、最右的 CDN 域名固定，直连即可。
// 红果封面在 p*-novel(-sign).byteimg.com 编号子域名上，媒体统一走中转免加下载白名单。
const PROXIED_PLATFORMS = { x: true, twitter: true, instagram: true, reddit: true, tiktok: true, haokan: true, pipigx: true, cctv: true, yangshipin: true, lishipin: true, pindao: true, oasis: true, meipai: true, peiyinxiu: true, channels: true, hongguo: true };

function normalizeMediaUrl(url, forceProxy) {
  if (!url || !/^https?:\/\//i.test(url)) return url;
  const httpsUrl = url.replace(/^http:\/\//i, 'https://');
  const base = getVercelFileUrl();
  if (httpsUrl.indexOf(base) === 0) return httpsUrl;
  // 视频号加密视频的解密代理地址本身就是本站接口，别再套一层 /api/file
  if (httpsUrl.indexOf('/api/channels-file') !== -1) return httpsUrl;
  // sns-img-al.xhscdn.com 校验 Referer，小程序直连/预览会 403，改走中转补 Referer
  const needsRefererProxy = /^https:\/\/sns-img-al\.xhscdn\.com\//i.test(httpsUrl);
  if (forceProxy || needsRefererProxy) {
    return base + '?url=' + encodeURIComponent(httpsUrl) + '&mode=inline';
  }
  return httpsUrl;
}

function thumbUrlOf(data) {
  if (!data) return '';
  const firstImg = data.images && data.images[0];
  const raw =
    (firstImg && firstImg.url && data.coverUrl === firstImg.originalUrl ? firstImg.url : '') ||
    data.coverUrl ||
    (firstImg && (firstImg.url || firstImg.originalUrl)) ||
    (data.video && data.video.coverUrl) ||
    '';
  if (!raw) return '';
  return normalizeMediaUrl(raw, !!PROXIED_PLATFORMS[data.platform]);
}

module.exports = Object.assign({ createParseCore }, core, {
  VERCEL_PARSE_URL,
  getVercelFileUrl,
  PROXIED_PLATFORMS,
  normalizeMediaUrl,
  thumbUrlOf,
  parseWithFallback,
  parseViaVercel,
});
