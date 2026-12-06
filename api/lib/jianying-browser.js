'use strict';
/**
 * 剪映模板解析（浏览器通道）：在 Vercel Serverless 里跑一个真实浏览器，
 * 打开 lv.ulikecam.com 的模板分享页，让页面自己的 byted_acrawler SDK
 * 去签 multi_get_templates 接口，拦截该接口的响应拿到 video_url / cover_url。
 *
 * 不实现 byted_acrawler 签名、不逆向 JSVM——只让页面自己的代码跑，
 * 再读取它拿到的数据（和 Douyin_TikTok_Download_API 的 browser-rpc、
 * MediaCrawler 的 Playwright bridge 同一模式）。
 *
 * Chromium 用 @sparticuz/chromium-min：包体只有 72K，不占部署体积；
 * 首次冷启动时从 GitHub Releases 下载 chromium pack（74MB）解压到 /tmp，
 * 之后同容器复用 /tmp/chromium，不再下载。Vercel maxDuration 60s。
 *
 * 注意：@sparticuz/chromium-min 是纯 ESM 包，Vercel 的 CommonJS 函数里
 * 不能 require() 它，必须在函数内动态 import()（2026-12-06 线上实测
 * require 报错 "require() of ES Module ... not supported"）。
 */

const CHROMIUM_PACK_URL = 'https://github.com/Sparticuz/chromium/releases/download/v158.0.0/chromium-v158.0.0-pack.x64.tar';
const MULTI_GET_TEMPLATES = 'multi_get_templates';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const PAGE_TIMEOUT_MS = 45000;

function extractTemplateId(shareUrl) {
  try {
    const u = new URL(String(shareUrl || ''));
    return u.searchParams.get('template_id') || '';
  } catch (_) {
    const m = String(shareUrl || '').match(/template_id=(\d+)/);
    return m ? m[1] : '';
  }
}

// 和 core/parse-core.js 的 cleanUrlText / extractUrls 同一套清理逻辑
// （浏览器通道不经过 core，这里自带一份）。
function cleanUrlText(s) {
  if (typeof s !== 'string') return s;
  return s
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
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

// 用户常从剪映 App 粘贴整段分享文字（文案 + 链接），先提出干净的分享链接。
function extractShareUrl(input) {
  const cleaned = cleanUrlText(String(input || ''));
  const found = cleaned.match(/https?:\/\/[^\s"'<>）】。、，；！]+/g) || [];
  const hit = found.find((u) => /ulikecam\.com/i.test(u));
  if (hit) return hit.replace(/[.,;!?]+$/, '');
  return cleaned.trim();
}

function pickTemplate(data, templateId) {
  const list = (data && data.data && Array.isArray(data.data.templates)) ? data.data.templates : [];
  if (!list.length) return null;
  if (templateId) {
    const hit = list.find((t) => String(t.web_id || t.id || '') === String(templateId));
    if (hit) return hit;
  }
  return list[0];
}

function toResult(tpl, templateId, shareUrl) {
  const author = tpl.author || {};
  const aweme = author.aweme_info || {};
  const videoUrl = tpl.video_url || '';
  const coverUrl = tpl.cover_url || '';
  const title = tpl.title || tpl.short_title || '';
  const tags = [];
  if (title) {
    const m = title.match(/#([^\s#]+)/g);
    if (m) m.forEach((h) => tags.push(h.slice(1)));
  }
  return {
    ok: true,
    platform: 'jianying',
    noteType: 'video',
    noteId: String(templateId || tpl.web_id || tpl.id || ''),
    sourceUrl: shareUrl || '',
    title: title.slice(0, 60) || (author.name ? author.name + ' 的剪映模板' : '剪映模板'),
    author: {
      name: author.name || aweme.name || '',
      avatar: author.avatar_url || aweme.avatar_url || '',
      id: String(author.uid || aweme.uid || ''),
    },
    body: title,
    tags,
    coverUrl: coverUrl || null,
    images: [],
    video: videoUrl ? {
      url: videoUrl,
      coverUrl: coverUrl || null,
      qualityLabel: 'HD',
    } : null,
    duration: Math.round(Number(tpl.duration || 0) / 1000) || 0,
    audioUrl: (tpl.music_info && tpl.music_info.play_url) || null,
    audioNote: null,
    videoNote: null,
    imageNote: null,
  };
}

/**
 * 用浏览器打开剪映模板分享页，拦截 multi_get_templates 响应并解析。
 * 返回标准解析结果；失败返回 {ok:false, errorCode, error}。
 */
async function parseJianyingTemplate(shareUrl) {
  // 先提出干净的分享链接：用户粘贴的常是整段分享文字（文案 + 链接），
  // 直接拿整段文字当 URL 去 page.goto 会报 "Cannot navigate to invalid URL"。
  const cleanUrl = extractShareUrl(shareUrl);
  const templateId = extractTemplateId(cleanUrl);
  if (!templateId) {
    return { ok: false, errorCode: 'bad_link', error: '没认出剪映模板链接，请粘贴 App 里复制的完整分享链接。' };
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
    let captured = null;
    let capturedStatus = 0;
    page.on('response', async (res) => {
      try {
        const url = res.url();
        if (!url.includes(MULTI_GET_TEMPLATES)) return;
        capturedStatus = res.status();
        if (captured) return;
        captured = await res.text();
      } catch (_) { /* ignore */ }
    });
    await page.goto(cleanUrl, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS });
    // 等接口返回（页面是 SPA，接口在 JS 跑起来后才发）
    const t0 = Date.now();
    while (!captured && Date.now() - t0 < 25000) {
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!captured) {
      return { ok: false, errorCode: 'jianying_timeout', error: '剪映模板页加载超时，没拿到模板数据，请重试一次。' };
    }
    let data = null;
    try {
      data = JSON.parse(captured);
    } catch (_) {
      return { ok: false, errorCode: 'jianying_bad_response', error: '剪映接口返回异常，请重试一次。' };
    }
    if (String(data.ret) !== '0') {
      return { ok: false, errorCode: 'jianying_api_error', error: '剪映接口返回异常（' + (data.errmsg || data.ret) + '），请重试一次。' };
    }
    const tpl = pickTemplate(data, templateId);
    if (!tpl || !tpl.video_url) {
      return { ok: false, errorCode: 'jianying_no_video', error: '这个剪映模板没有拿到视频地址，请重试一次。' };
    }
    return toResult(tpl, templateId, cleanUrl);
  } catch (e) {
    const msg = (e && e.message) || '未知错误';
    if (/invalid URL/i.test(msg)) {
      return { ok: false, errorCode: 'bad_link', error: '没认出剪映分享链接，请粘贴 App 里复制的完整分享链接。' };
    }
    if (/timeout/i.test(msg)) {
      return { ok: false, errorCode: 'jianying_timeout', error: '剪映模板页加载超时，请重试一次。' };
    }
    return { ok: false, errorCode: 'jianying_error', error: '剪映模板解析失败：' + msg + '，请重试一次。' };
  } finally {
    if (browser) {
      try { await browser.close(); } catch (_) { /* ignore */ }
    }
  }
}

module.exports = { parseJianyingTemplate, extractTemplateId, extractShareUrl, CHROMIUM_PACK_URL };
