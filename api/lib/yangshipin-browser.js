'use strict';
/**
 * 央视频点播解析（浏览器通道）：在 Vercel Serverless 里跑一个真实浏览器，
 * 打开 m.yangshipin.cn 的视频分享页，让页面自己的播放器（@tencent/cctvfe-player）
 * 去生成 cKey 令牌并调 playvinfo 接口，拦截该接口的响应拿到 MP4 地址。
 *
 * 不实现 cKey 生成、不逆向混淆 JS——只让页面自己的代码跑，
 * 再读取它拿到的数据（和剪映的浏览器通道同一模式）。
 *
 * 视频地址：playvinfo 返回 vl.vi[0]，最终地址 = ul.ui[0].url + fn + '?vkey=' + fvkey。
 * 请求拦截把 defn=auto 改成 defn=fhd，拿到 1080P（默认 auto 只给 480P）。
 * 标题/封面/作者从页面 SSR 状态 window.__STATE_video__.payloads.sharevideo 取。
 *
 * Chromium 用 @sparticuz/chromium-min（与 jianying-browser.js 同款）：
 * 包体只有 72K，首次冷启动时从 GitHub Releases 下载 chromium pack（74MB）
 * 解压到 /tmp，之后同容器复用。Vercel maxDuration 60s。
 * 注意：@sparticuz/chromium-min 是纯 ESM 包，CommonJS 函数里必须动态 import()。
 *
 * 画面自带央视频角标（播出母带烧录），不是可去水印，别宣称“干净原片”。
 */

const CHROMIUM_PACK_URL = 'https://github.com/Sparticuz/chromium/releases/download/v158.0.0/chromium-v158.0.0-pack.x64.tar';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const PAGE_TIMEOUT_MS = 45000;

function extractVid(shareUrl) {
  try {
    const u = new URL(String(shareUrl || ''));
    const v = u.searchParams.get('vid') || '';
    if (/^[A-Za-z0-9]+$/.test(v)) return v;
  } catch (_) { /* fall through */ }
  const m = String(shareUrl || '').match(/vid=([A-Za-z0-9]+)/);
  return m ? m[1] : '';
}

function normalizeShareUrl(shareUrl) {
  const vid = extractVid(shareUrl);
  if (!vid) return '';
  return 'https://m.yangshipin.cn/video?type=0&vid=' + vid;
}

// 在 HTML 里找到 marker 后用大括号配对取出完整 JSON（与 core 的 extractBalancedJson 同款）。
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
        } catch (_) {
          return null;
        }
      }
    }
  }
  return null;
}

// 标题/封面/作者从分享页 SSR 状态取（纯抓取，PoC 已验证）：
// window.__STATE_video__.payloads.sharevideo（title/cover_pic/om_info.title）。
// 注意：别用浏览器里 page.evaluate 读 window.__STATE_video__——
// 实测该属性在浏览器里有时取到空值（脚本水合时机问题），直接解析 HTML 文本最稳。
async function fetchMeta(pageUrl) {
  try {
    const res = await fetch(pageUrl, { headers: { 'User-Agent': MOBILE_UA } });
    if (!res.ok) return null;
    const html = await res.text();
    const state = extractBalancedJson(html, 'window.__STATE_video__');
    const sv = state && state.payloads && state.payloads.sharevideo;
    return sv || null;
  } catch (_) {
    return null;
  }
}
function parseJsonp(body) {
  const s = String(body || '').trim();
  const start = s.indexOf('(');
  const end = s.lastIndexOf(')');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(s.slice(start + 1, end));
  } catch (_) {
    return null;
  }
}

function toResult(meta, vi, vid, shareUrl) {
  const cdn = (vi.ul && vi.ul.ui && vi.ul.ui[0] && vi.ul.ui[0].url) || '';
  const videoUrl = cdn && vi.fn && vi.fvkey ? cdn + vi.fn + '?vkey=' + vi.fvkey : '';
  const title = (meta && meta.title) || '';
  const authorName = (meta && meta.om_info && meta.om_info.title) || '';
  const coverUrl = (meta && meta.cover_pic) || '';
  return {
    ok: true,
    platform: 'yangshipin',
    noteType: 'video',
    noteId: String(vid || (meta && meta.vid) || ''),
    sourceUrl: shareUrl || '',
    title: title.slice(0, 60) || '央视频',
    author: { name: authorName, avatar: '', id: '' },
    body: title,
    tags: (title.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: coverUrl || null,
    images: [],
    video: videoUrl ? {
      url: videoUrl,
      coverUrl: coverUrl || null,
      qualityLabel: 'HD',
    } : null,
    duration: Math.round(Number(vi.td || 0)) || 0,
    audioUrl: null,
    audioNote: '音乐在视频文件里。',
    videoNote: null,
    imageNote: null,
  };
}

/**
 * 用浏览器打开央视频分享页，拦截 playvinfo 响应并解析。
 * 返回标准解析结果；失败返回 {ok:false, errorCode, error}。
 */
async function parseYangshipinVideo(shareUrl) {
  const pageUrl = normalizeShareUrl(shareUrl);
  const vid = extractVid(shareUrl);
  if (!vid || !pageUrl) {
    return { ok: false, errorCode: 'bad_link', error: '没认出央视频链接，请粘贴 App 里复制的完整分享链接。' };
  }
  let browser = null;
  try {
    // ESM 包动态导入（见文件头注释），同时保持懒加载：普通解析不付成本。
    const chromium = (await import('@sparticuz/chromium-min')).default;
    const puppeteer = (await import('puppeteer-core')).default;
    const launchArgs = [...chromium.args, '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'];
    // 仅本地测试用：沙箱出口要走代理时设 JIANYING_PROXY=http://127.0.0.1:18080；
    // Vercel 上不设，直连。
    if (process.env.JIANYING_PROXY) {
      launchArgs.push('--proxy-server=' + process.env.JIANYING_PROXY, '--ignore-certificate-errors');
    }
    browser = await puppeteer.launch({
      args: launchArgs,
      defaultViewport: { width: 390, height: 844, isMobile: true, hasTouch: true },
      executablePath: await chromium.executablePath(CHROMIUM_PACK_URL),
      headless: true,
    });
    const page = await browser.newPage();
    await page.setUserAgent(MOBILE_UA);
    // 拦截 playvinfo 请求，把 defn=auto 改成 defn=fhd（拿 1080P）。
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      try {
        let url = req.url();
        if (/playvinfo/.test(url)) url = url.replace(/defn=auto/, 'defn=fhd');
        req.continue({ url });
      } catch (_) {
        try { req.continue(); } catch (_) { /* ignore */ }
      }
    });
    let playvinfoBody = null;
    page.on('response', async (res) => {
      try {
        const url = res.url();
        if (!/playvinfo/.test(url)) return;
        if (playvinfoBody) return;
        playvinfoBody = (await res.buffer()).toString('utf8');
      } catch (_) { /* ignore */ }
    });
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS });
    // 等 playvinfo 返回（播放器 JS 跑起来后才发请求，沙箱实测约 20-40 秒）
    const t0 = Date.now();
    while (!playvinfoBody && Date.now() - t0 < 40000) {
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!playvinfoBody) {
      return { ok: false, errorCode: 'yangshipin_timeout', error: '央视频页面加载超时，没拿到视频数据，请重试一次。' };
    }
    const data = parseJsonp(playvinfoBody);
    if (!data) {
      return { ok: false, errorCode: 'yangshipin_bad_response', error: '央视频接口返回异常，请重试一次。' };
    }
    if (data.s !== 'o') {
      return { ok: false, errorCode: 'yangshipin_api_error', error: '央视频接口返回异常（' + (data.em || data.s) + '），请重试一次。' };
    }
    const vi = data.vl && data.vl.vi && data.vl.vi[0];
    if (!vi || !vi.fn || !vi.fvkey || !vi.ul || !vi.ul.ui || !vi.ul.ui[0] || !vi.ul.ui[0].url) {
      return { ok: false, errorCode: 'yangshipin_no_video', error: '这个央视频没有拿到视频地址，请重试一次。' };
    }
    // 标题/封面/作者从分享页 SSR 状态取（纯抓取，不依赖浏览器水合时机）。
    const meta = await fetchMeta(pageUrl);
    return toResult(meta, vi, vid, pageUrl);
  } catch (e) {
    const msg = (e && e.message) || '未知错误';
    if (/invalid URL/i.test(msg)) {
      return { ok: false, errorCode: 'bad_link', error: '没认出央视频分享链接，请粘贴 App 里复制的完整分享链接。' };
    }
    if (/timeout/i.test(msg)) {
      return { ok: false, errorCode: 'yangshipin_timeout', error: '央视频页面加载超时，请重试一次。' };
    }
    return { ok: false, errorCode: 'yangshipin_error', error: '央视频解析失败：' + msg + '，请重试一次。' };
  } finally {
    if (browser) {
      try { await browser.close(); } catch (_) { /* ignore */ }
    }
  }
}

module.exports = { parseYangshipinVideo, extractVid, normalizeShareUrl, CHROMIUM_PACK_URL };
