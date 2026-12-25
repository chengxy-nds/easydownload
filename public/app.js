'use strict';
/* Super 下载前端：解析 → 轻质感分块展示 → 直接下载 / 浏览器本地拼装 ZIP。 */

const $ = (id) => document.getElementById(id);
const inputEl = $('input'), parseBtn = $('parseBtn'), pasteBtn = $('pasteBtn'), clearBtn = $('clearBtn');
const parseBtnLabel = $('parseBtnLabel');
const clearInlineBtn = $('clearInlineBtn');

/* 清理粘贴来的链接：有些平台复制出来的 URL 会带全角标点、HTML 实体或不可见字符，
   直接显示/解析会乱码。粘贴时就地清理，用户在输入框里看到的就是干净链接。 */
function cleanPastedText(s) {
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

/* ---------- 输入框星光边框：StarBorder，只在电脑端且空闲无内容时生效 ---------- */
let syncSearchStarBorder = () => {};
(function initSearchStarBorder() {
  var row = document.getElementById('searchBarRow');
  if (!row || typeof window.createStarBorder !== 'function') return;
  // 电脑端才有：宽屏 + 能悬停。手机上输入框是另外一套布局，不套这个。
  var desktop = window.matchMedia('(min-width: 860px) and (hover: hover)');
  var destroy = null;
  function apply() {
    // 获焦或已有输入内容时停止星光转动，清空且失焦后再恢复
    var focused = document.activeElement === inputEl;
    var hasContent = !!(inputEl && inputEl.value.trim().length > 0);
    if (desktop.matches && !destroy && !focused && !hasContent) {
      destroy = window.createStarBorder(row, {
        color: '#059669',
        trailColor: '#059669',
        duration: 5,
        direction: 'clockwise',
        stars: 1,
        trailLength: 0.3,
        thickness: 1.5,
        radius: 16,
        glow: 0.6,
        sparkle: false,
        hover: 'lap',
        clickPulse: true,
        theme: 'light'
      });
    } else if ((!desktop.matches || focused || hasContent) && destroy) {
      destroy();
      destroy = null;
    }
  }
  syncSearchStarBorder = apply;
  apply();
  if (desktop.addEventListener) desktop.addEventListener('change', apply);
  if (inputEl) {
    inputEl.addEventListener('focus', apply);
    inputEl.addEventListener('blur', apply);
    inputEl.addEventListener('input', apply);
  }
})();

/* ---------- 立即解析按钮的镜面光效：SpecularButton，桌面 + 手机都生效 ---------- */
(function initParseSpecular() {
  if (!parseBtn || typeof window.createSpecularButton !== 'function') return;
  window.createSpecularButton(parseBtn, {
    radius: 999, // 胶囊按钮：取半高，钳制到 17
    lineColor: '#ffffff',
    baseColor: '#ffffff',
    intensity: 1,
    idleIntensity: 0.35,
    shineSize: 10,
    shineFade: 34,
    thickness: 1.2,
    glow: 1,
    speed: 0.35,
    followMouse: true,
    proximity: 250,
    autoAnimate: true // 光一直沿着边慢慢转，鼠标靠近时跟过去并变亮
  });
})();
const toastEl = $('toast'), toastSpinnerEl = $('toastSpinner'), loadingMaskEl = $('loadingMask'), toastText = $('toastText'), toastBar = $('toastBar'), toastFill = $('toastFill');
const lightboxEl = $('lightbox'), lightboxImg = $('lightboxImg'), lightboxCaption = $('lightboxCaption');
const resultStackEl = $('result'), copySecEl = $('copySection'), copyQuickBtn = $('copyQuickBtn'), dlTxtBtn = $('dlTxtBtn');
const infoToolsEl = copySecEl.querySelector('.info-tools');
const videoActionsEl = $('videoBlock').querySelector('.video-actions'), imageActionsEl = $('imageActions');

let current = null;
let toastTimer = null;
let historyFilter = 'all';
// 上一次自动粘贴进输入框的剪贴板内容：同一条链接不再重复自动贴
let lastAutoPasted = '';

/* ---------- 响应式路由（桌面端双栏同屏，移动端三页切换） ---------- */
const views = { home: $('view-home'), result: $('view-result'), history: $('view-history') };
const tabs = { home: $('tab-home'), history: $('tab-history') };
const resultEmptyEl = $('resultEmpty');
const homeFooterEl = $('homeFooter');
const platformStripEl = $('platformStrip');
const desktopMQ = window.matchMedia('(min-width: 860px)');
const isDesktop = () => desktopMQ.matches;
const mobileMQ = window.matchMedia('(max-width: 560px)');
const isMobileViewport = () => mobileMQ.matches;

function currentRoute() {
  const h = location.hash || '#/';
  if (h === '#/history' || h.indexOf('#/history') === 0) return 'history';
  if (h === '#/result' || h.indexOf('#/result') === 0) return 'result';
  return 'home';
}

/* 桌面端空状态：第一次进来（没历史、没结果）只留一个大输入框；
   解析过一次后，才显示历史栏和结果区 */
function syncDesktopEmptyState() {
  if (!isDesktop()) return;
  const hasHistory = loadHistory().length > 0;
  const hasResult = !!current;
  views.history.hidden = !hasHistory;
  views.result.hidden = !hasResult;
  // 有历史但没选中结果时，显示空结果占位（点历史可打开）；都没就全藏，只留输入框
  resultEmptyEl.hidden = hasResult || !hasHistory;
  const pageEl = document.querySelector('.page');
  if (pageEl) pageEl.classList.toggle('is-empty', !hasHistory && !hasResult);
}

function showView(name) {
  if (isDesktop()) {
    views.home.hidden = false;
    syncDesktopEmptyState();
    homeFooterEl.hidden = false;
    if (platformStripEl) platformStripEl.hidden = false;
    return;
  }
  Object.keys(views).forEach((k) => { views[k].hidden = k !== name; });
  resultEmptyEl.hidden = true;
  homeFooterEl.hidden = name !== 'home';
  // 平台图标只在首页有意义，历史/结果页藏起来
  if (platformStripEl) platformStripEl.hidden = name !== 'home';
  tabs.home.classList.toggle('active', name === 'home' || name === 'result');
  tabs.history.classList.toggle('active', name === 'history');
  window.scrollTo({ top: 0 });
}

function go(name) {
  if (isDesktop()) {
    showView(name);
    return;
  }
  const hash = name === 'home' ? '#/' : '#/' + name;
  if (location.hash !== hash) location.hash = hash;
  showView(name);
}

const CURRENT_KEY = 'super-download-current-result';
function saveCurrent(data) {
  try { sessionStorage.setItem(CURRENT_KEY, JSON.stringify(Object.assign({}, data, { savedAt: Date.now() }))); } catch { }
}

function clearCurrentResult() {
  current = null;
  resetComments();
  try { sessionStorage.removeItem(CURRENT_KEY); } catch { }
  const player = $('videoPlayer');
  if (player) {
    player.pause();
    player.removeAttribute('src');
    player.removeAttribute('poster');
    player.load();
  }
  if (!lightboxEl.hidden) closeLightbox();
  syncActiveHistory();
  showView(currentRoute());
}

function restoreResult(allowBiliReparse) {
  let raw = null;
  try { raw = sessionStorage.getItem(CURRENT_KEY); } catch { }
  if (!raw) return false;
  let data = null;
  try { data = JSON.parse(raw); } catch { return false; }
  if (!data || !data.noteId) return false;
  if (data.platform === 'bilibili' && data.sourceUrl) {
    if (!allowBiliReparse) return false;
    inputEl.value = data.sourceUrl;
    doParse();
    return 'reparsing';
  }
  render(data);
  return true;
}

function route() {
  const name = currentRoute();
  if (isDesktop()) {
    renderHistory();
    if (!current) {
      const restored = restoreResult(name === 'result');
      if (restored === 'reparsing') {
        showView(name);
        return;
      }
    }
    showView(name);
    return;
  }
  if (name === 'result' && !current) {
    const restored = restoreResult(true);
    if (restored === 'reparsing') return;
    if (!restored) { go('home'); return; }
  }
  if (name === 'history') renderHistory();
  if (name === 'home') renderHomeWidgets();
  showView(name);
}
window.addEventListener('hashchange', route);
if (desktopMQ.addEventListener) {
  desktopMQ.addEventListener('change', () => {
    renderHistory();
    renderHomeWidgets();
    showView(currentRoute());
  });
}

/* ---------- 通用工具 ---------- */
const PLATFORM_META = {
  xiaohongshu: { name: '小红书', icon: 'picon-1' },
  douyin: { name: '抖音', icon: 'picon-2' },
  kuaishou: { name: '快手', icon: 'picon-3' },
  bilibili: { name: '哔哩哔哩', icon: 'picon-4' },
  weibo: { name: '微博', icon: 'picon-5' },
  x: { name: 'X', icon: 'picon-6' },
  instagram: { name: 'Instagram', icon: 'picon-7' },
  reddit: { name: 'Reddit', icon: 'picon-8' },
  tiktok: { name: 'TikTok', icon: 'picon-9' },
  pipixia: { name: '皮皮虾', icon: 'picon-10' },
  toutiao: { name: '今日头条', icon: 'picon-11' },
  jianying: { name: '剪映', icon: 'picon-12' },
  haokan: { name: '好看视频', icon: 'picon-13' },
  weishi: { name: '微视', icon: 'picon-14' },
  zuiyou: { name: '最右', icon: 'picon-15' },
  pipigx: { name: '皮皮搞笑', icon: 'picon-16' },
  cctv: { name: '央视', icon: 'picon-17' },
  yangshipin: { name: '央视频', icon: 'picon-18' },
  lishipin: { name: '梨视频', icon: 'picon-19' },
  pindao: { name: '腾讯频道', icon: 'picon-20' },
  oasis: { name: '绿洲', icon: 'picon-21' },
  meipai: { name: '美拍', icon: 'picon-22' },
  peiyinxiu: { name: '配音秀', icon: 'picon-23' },
  kuaiying: { name: '快影', icon: 'picon-24' },
  channels: { name: '视频号', icon: 'picon-25' },
  hongguo: { name: '红果短剧', icon: 'picon-26' },
};

function platformMeta(p) {
  return PLATFORM_META[p === 'twitter' ? 'x' : p] || PLATFORM_META.xiaohongshu;
}

function createPlatformIcon(platform, extraClass) {
  const pm = platformMeta(platform);
  const el = document.createElement('span');
  el.className = `picon ${extraClass ? extraClass + ' ' : ''}${pm.icon}`;
  el.setAttribute('aria-hidden', 'true');
  return el;
}

const PLATFORM_HOST_RULES = [
  ['xiaohongshu', ['xiaohongshu.com', 'rednote.com', 'xhslink.cn', 'xhslink.com']],
  ['douyin', ['douyin.com', 'iesdouyin.com']],
  ['kuaishou', ['kuaishou.com', 'chenzhongtech.com', 'gifshow.com']],
  ['bilibili', ['b23.tv', 'bilibili.com']],
  ['x', ['x.com', 'twitter.com', 't.co']],
  ['instagram', ['instagram.com', 'instagr.am']],
  ['reddit', ['reddit.com', 'redd.it']],
  ['tiktok', ['tiktok.com']],
  ['pipixia', ['pipix.com']],
  ['toutiao', ['toutiao.com']],
  ['jianying', ['ulikecam.com']],
  ['haokan', ['haokan.baidu.com']],
  ['weishi', ['h5.weishi.qq.com', 'm.weishi.qq.com']],
  ['zuiyou', ['izuiyou.com']],
  ['pipigx', ['ippzone.com']],
  ['cctv', ['tv.cctv.com', 'news.cctv.com', 'cctv.com']],
  ['yangshipin', ['yangshipin.cn']],
  ['lishipin', ['pearvideo.com']],
  ['pindao', ['pd.qq.com']],
  ['oasis', ['m.oasis.weibo.cn']],
  ['meipai', ['meipai.com']],
  ['peiyinxiu', ['peiyinxiu.com']],
  ['kuaiying', ['share.kwaiying.com']],
  ['channels', ['channels.weixin.qq.com', 'weixin.qq.com']],
  ['hongguo', ['novelquickapp.com', 'hongguoduanju.com']],
  ['weibo', ['weibo.com', 'weibo.cn', 't.cn']],
];

function detectPlatformInText(text) {
  const urls = String(text || '').match(/(?:https?:\/\/|[a-z0-9-]+\.[a-z]{2,}\/)[^\s"'<>，。；！？、）】》]*/gi) || [];
  for (let i = 0; i < urls.length; i++) {
    const m = urls[i].match(/^(?:https?:\/\/)?([^\/?#\s:]+)/i);
    if (!m) continue;
    const host = m[1].toLowerCase();
    for (let j = 0; j < PLATFORM_HOST_RULES.length; j++) {
      const [plat, suffixes] = PLATFORM_HOST_RULES[j];
      if (suffixes.some((s) => host === s || host.endsWith('.' + s))) return plat;
    }
  }
  return null;
}

const inputPlatformWrapEl = $('platformCopyBtn');
const inputLinkIconEl = $('toolbarLinkIcon');
const inputPlatformBadgeEl = $('toolbarPlatformBadge');
const inputPlatformInlineEl = $('inputPlatformBadge');

function syncParseBtn() {
  // 解析中别动（is-loading 时按钮由 doParse 管）；平时没输入内容就灰掉禁用
  if (parseBtn.classList.contains('is-loading')) return;
  parseBtn.disabled = inputEl.value.trim().length === 0;
}

function updateInputPlatform() {
  // 清空图标只有输入有内容时才显示（桌面端一体式输入框）
  const barRow = document.querySelector('.search-bar-row');
  if (barRow) barRow.classList.toggle('has-content', inputEl.value.trim().length > 0);
  syncSearchStarBorder();
  syncParseBtn();
  const plat = detectPlatformInText(inputEl.value);
  if (!plat) {
    inputPlatformWrapEl.classList.remove('is-detected');
    inputLinkIconEl.hidden = false;
    inputLinkIconEl.style.display = '';
    inputPlatformBadgeEl.hidden = true;
    inputPlatformBadgeEl.style.display = 'none';
    inputPlatformBadgeEl.className = 'picon picon-input';
    inputPlatformWrapEl.removeAttribute('title');
    if (inputPlatformInlineEl) {
      inputPlatformInlineEl.hidden = true;
      inputPlatformInlineEl.className = 'picon input-platform-icon';
    }
    return;
  }
  const pm = platformMeta(plat);
  inputPlatformWrapEl.classList.add('is-detected');
  inputLinkIconEl.hidden = true;
  inputLinkIconEl.style.display = 'none';
  inputPlatformBadgeEl.className = `picon picon-input ${pm.icon}`;
  inputPlatformBadgeEl.hidden = false;
  inputPlatformBadgeEl.style.display = '';
  inputPlatformWrapEl.title = `已识别：${pm.name}`;
  if (inputPlatformInlineEl) {
    inputPlatformInlineEl.className = `picon input-platform-icon ${pm.icon}`;
    inputPlatformInlineEl.hidden = false;
  }
}

function fmtSize(n) {
  if (!n && n !== 0) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

function fmtRelativeTime(ts) {
  const diff = Math.max(0, Date.now() - (Number(ts) || 0));
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function fmtDuration(sec) {
  const s = Number(sec) || 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(r).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function extOf(url, fallback) {
  const m = String(url || '').match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i);
  return m ? '.' + m[1].toLowerCase() : fallback;
}

function imageFilename(img) {
  return `super-${String(img.index + 1).padStart(2, '0')}${extOf(img.originalUrl || img.url, '.jpg')}`;
}

function showToast(text, opts = {}) {
  clearTimeout(toastTimer);
  const loading = !!opts.loading;
  toastSpinnerEl.hidden = !loading;
  toastEl.classList.toggle('has-spinner', loading);
  loadingMaskEl.hidden = !opts.mask;
  toastText.textContent = text;
  toastBar.hidden = !opts.progress;
  if (opts.progress) toastFill.style.width = (opts.progress * 100).toFixed(0) + '%';
  toastEl.hidden = false;
  if (opts.ms) toastTimer = setTimeout(hideToast, opts.ms);
}

function showLoading(text) {
  showToast(text || '加载中…', { loading: true, mask: true });
}

function hideLoading() {
  if (!toastSpinnerEl.hidden || !loadingMaskEl.hidden) hideToast();
}

function setToastProgress(done, total, text) {
  clearTimeout(toastTimer);
  toastSpinnerEl.hidden = true;
  toastEl.classList.remove('has-spinner');
  loadingMaskEl.hidden = true;
  toastText.textContent = text || `正在处理第 ${done} / ${total}`;
  toastBar.hidden = false;
  toastFill.style.width = (total ? (done / total) * 100 : 0).toFixed(0) + '%';
  toastEl.hidden = false;
}

function hideToast() {
  clearTimeout(toastTimer);
  toastSpinnerEl.hidden = true;
  toastEl.classList.remove('has-spinner');
  loadingMaskEl.hidden = true;
  toastEl.hidden = true;
}

/* 视频号直链 CDN（finder.video.qq.com）和头像（wx.qlogo.cn）不校验 Referer、
   且回 Access-Control-Allow-Origin: *，浏览器可以直接 fetch。
   千万别再套 /api/file：手机在国内、Vercel 在美东，套代理等于文件先绕地球大半圈
   再回来，大文件直接卡死在“下载中”。直连失败时 fetchAsBlob 会自动退回代理。 */
const DIRECT_FETCH_HOSTS = ['finder.video.qq.com', 'wx.qlogo.cn'];
function isDirectFetchUrl(url) {
  try {
    return DIRECT_FETCH_HOSTS.includes(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function fileUrl(url, filename, mode) {
  // 视频号加密视频的解密代理地址本身就是本站接口，别再套一层 /api/file
  if (String(url || '').indexOf('/api/channels-file') !== -1) {
    return url +
      (filename ? `&filename=${encodeURIComponent(filename)}` : '') +
      (mode ? `&mode=${encodeURIComponent(mode)}` : '');
  }
  // 视频号直链浏览器直连（见上），文件名由 Blob 下载时在本地定，不需要代理补头
  if (isDirectFetchUrl(url)) return url;
  return `/api/file?url=${encodeURIComponent(url)}` +
    (filename ? `&filename=${encodeURIComponent(filename)}` : '') +
    (mode ? `&mode=${encodeURIComponent(mode)}` : '');
}

/* 国内不挂 VPN 打不开的 CDN（X/Instagram/Reddit/TikTok）：预览别直连，直连会被墙挡住，
   而 video 的 onerror 在被墙时经常不触发，代理兜底永远等不到，只能直接走代理 */
const BLOCKED_IN_CN_SUFFIXES = [
  'twimg.com', 'x.com', 'twitter.com',
  'cdninstagram.com', 'instagram.com', 'fbcdn.net',
  'redd.it', 'redditmedia.com', 'redditstatic.com', 'reddit.com',
  'tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com',
];
function needsProxy(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return BLOCKED_IN_CN_SUFFIXES.some((s) => host === s || host.endsWith('.' + s));
  } catch {
    return false;
  }
}

function makeActionSvg(kind) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const append = (tag, attrs) => {
    const el = document.createElementNS(ns, tag);
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
    svg.appendChild(el);
  };
  if (kind === 'download') {
    append('path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' });
    append('polyline', { points: '7 10 12 15 17 10' });
    append('line', { x1: '12', y1: '15', x2: '12', y2: '3' });
  } else if (kind === 'copy') {
    append('rect', { width: '13', height: '13', x: '9', y: '9', rx: '2', ry: '2' });
    append('path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' });
  } else if (kind === 'check') {
    append('polyline', { points: '20 6 9 17 4 12' });
  }
  return svg;
}

async function fetchBlobWithFallback({ url, fallbackUrl, filename, fallbackName, mode = '', timeoutMs = 25000 }) {
  try {
    const blob = await fetchAsBlob(fileUrl(url, filename, mode), timeoutMs);
    return { blob, filename };
  } catch (err) {
    if (fallbackUrl) {
      const name = fallbackName || filename;
      const blob = await fetchAsBlob(fileUrl(fallbackUrl, name, mode), timeoutMs);
      return { blob, filename: name };
    }
    throw err;
  }
}

async function imageBlobToPng(blob) {
  if (blob.type === 'image/png') return blob;
  const canvas = document.createElement('canvas');
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(blob);
    try {
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      canvas.getContext('2d').drawImage(bmp, 0, 0);
    } finally {
      if (bmp.close) bmp.close();
    }
  } else {
    const objUrl = URL.createObjectURL(blob);
    try {
      const im = await new Promise((resolve, reject) => {
        const node = new Image();
        node.onload = () => resolve(node);
        node.onerror = () => reject(new Error('图片解码失败'));
        node.src = objUrl;
      });
      canvas.width = im.naturalWidth || im.width;
      canvas.height = im.naturalHeight || im.height;
      canvas.getContext('2d').drawImage(im, 0, 0);
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }
  const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!png) throw new Error('图片转码失败');
  return png;
}

async function copyImageToClipboard(img, btn) {
  if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem !== 'function') {
    showToast('当前浏览器不支持一键复制图片，请点击看大图后长按或右键复制', { ms: 3600 });
    return;
  }
  const primaryUrl = img.originalUrl || img.url;
  const hasFallback = !!(img.originalUrl && img.url && img.originalUrl !== img.url);
  const loadPng = async () => {
    const { blob } = await fetchBlobWithFallback({
      url: primaryUrl,
      fallbackUrl: hasFallback ? img.url : '',
      filename: imageFilename(img),
      fallbackName: hasFallback ? `super-${String(img.index + 1).padStart(2, '0')}${extOf(img.url, '.jpg')}` : '',
      mode: 'inline',
      timeoutMs: 25000,
    });
    return imageBlobToPng(blob);
  };

  btn.disabled = true;
  showToast('正在复制图片…', { loading: true });
  try {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': loadPng() })]);
    } catch (firstErr) {
      if (firstErr && firstErr.name === 'NotAllowedError') throw firstErr;
      const png = await loadPng();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    }
    btn.classList.add('is-copied');
    btn.replaceChildren(makeActionSvg('check'));
    showToast('图片已复制到剪贴板', { ms: 2000 });
    setTimeout(() => {
      if (!btn.isConnected) return;
      btn.classList.remove('is-copied');
      btn.replaceChildren(makeActionSvg('copy'));
    }, 1600);
  } catch (e) {
    showToast(`复制图片失败：${(e && e.message) || '请重试'}`, { ms: 3600 });
  } finally {
    btn.disabled = false;
  }
}

function triggerBlobDownload(blob, filename) {
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 60000);
}

async function fetchAsBlobOnce(url, timeoutMs, onProgress) {
  const ctrl = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => ctrl.abort(), timeoutMs) : 0;
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) {
      let reason = `服务器返回 ${res.status}`;
      try {
        const j = await res.json();
        if (j && j.error) reason = j.error;
      } catch { }
      throw new Error(reason);
    }
    let blob;
    const total = Number(res.headers.get('content-length')) || 0;
    if (onProgress && total > 0 && res.body && typeof res.body.getReader === 'function') {
      // 边读边报进度，大文件不再闷头等到超时
      const reader = res.body.getReader();
      const chunks = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        onProgress(received, total);
      }
      blob = new Blob(chunks, { type: res.headers.get('content-type') || '' });
    } else {
      blob = await res.blob();
    }
    if (!blob || blob.size === 0) throw new Error('文件是空的，下载失败');
    return blob;
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('文件拉取超时');
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchAsBlob(url, timeoutMs = 55000, onProgress) {
  try {
    return await fetchAsBlobOnce(url, timeoutMs, onProgress);
  } catch (e) {
    // 视频号直链直连失败（跨域策略变了/网络问题）时退回本站代理再试一次，
    // 慢一点也比直接报错强；代理地址本身失败就不再套娃
    if (isDirectFetchUrl(url)) {
      return fetchAsBlobOnce(`/api/file?url=${encodeURIComponent(url)}`, timeoutMs, onProgress);
    }
    throw e;
  }
}

function supportsFileShare() {
  try {
    if (typeof navigator === 'undefined' || !navigator.share || !navigator.canShare) return false;
    const isMobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    if (!isMobileUa) return false;
    // 注意：不要用空文件测 canShare——iOS 上空文件会返回 false，导致分享永远走不到；
    // 真正的 canShare 判断交给 tryShareFile，用实际文件测
    return true;
  } catch {
    return false;
  }
}

/* 按扩展名兜底 MIME：代理偶尔不回 Content-Type 时，File 没 type 会导致 iOS canShare 判 false */
function mimeForFilename(filename) {
  const ext = (filename.split('.').pop() || '').toLowerCase();
  if (ext === 'mp4' || ext === 'm4v') return 'video/mp4';
  if (ext === 'mov') return 'video/quicktime';
  if (ext === 'webm') return 'video/webm';
  if (ext === 'm4a') return 'audio/mp4';
  if (ext === 'mp3') return 'audio/mpeg';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  return '';
}

async function tryShareFile(blob, filename) {
  try {
    if (!supportsFileShare()) return false;
    const file = new File([blob], filename, { type: blob.type || mimeForFilename(filename) });
    if (!navigator.canShare({ files: [file] })) return false;
    await navigator.share({ files: [file] });
    return true;
  } catch (e) {
    if (e && e.name === 'AbortError') return true;
    return false;
  }
}

async function downloadBlob(url, filename, opts) {
  const blob = await fetchAsBlob(url, 55000, opts && opts.onProgress);
  if (!opts || opts.share !== false) {
    if (await tryShareFile(blob, filename)) return { size: blob.size, via: 'share' };
  }
  triggerBlobDownload(blob, filename);
  return { size: blob.size, via: 'download' };
}

/* 已有 Blob 时的保存：先试系统分享（手机上唯一可靠的多文件出口），不行再走直接下载 */
async function shareOrDownloadBlob(blob, filename) {
  if (await tryShareFile(blob, filename)) return { size: blob.size, via: 'share' };
  triggerBlobDownload(blob, filename);
  return { size: blob.size, via: 'download' };
}

async function saveOne(url, filename) {
  showToast(`正在准备 ${filename}…`, { loading: true });
  // 大文件拉取时在 toast 上报百分比，别让人对着“正在准备”干等
  let lastPct = -1;
  const onProgress = (received, total) => {
    if (!total || total < 2 * 1024 * 1024) return;
    const pct = Math.min(99, Math.floor((received / total) * 100));
    if (pct === lastPct) return;
    lastPct = pct;
    showToast(`正在下载 ${filename}… ${pct}%`, { loading: true });
  };
  try {
    const r = await downloadBlob(url, filename, { onProgress });
    showToast(r.via === 'share' ? '已分享' : `已开始下载 ${filename}（${fmtSize(r.size)}）`, { ms: 3500 });
    return { ok: true, size: r.size };
  } catch (e) {
    showToast(`下载失败：${filename}，${e.message}`, { ms: 5000 });
    return { ok: false, error: e.message };
  }
}

/* ---------- 浏览器本地无压缩 ZIP 构建器 ---------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32Bytes(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBlob(entries) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const e of entries) {
    const nameBytes = enc.encode(e.filename);
    const crc = crc32Bytes(e.data);
    const local = new Uint8Array(30);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(12, 0x21, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, e.data.length, true);
    lv.setUint32(22, e.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    localParts.push(local, nameBytes, e.data);

    const central = new Uint8Array(46);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(14, 0x21, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, e.data.length, true);
    cv.setUint32(24, e.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + e.data.length;
  }
  let centralSize = 0;
  for (const p of centralParts) centralSize += p.length;
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return new Blob([...localParts, ...centralParts, end], { type: 'application/zip' });
}

function cleanHtmlText(s) {
  if (typeof s !== 'string' || !/<[a-z!/]/i.test(s)) return String(s || '');
  const pre = s
    .replace(/<img\b[^>]*\balt=["']([^"']+)["'][^>]*>/gi, '$1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/<[a-z!/][^>]*$/i, '');
  const tmp = document.createElement('textarea');
  tmp.innerHTML = pre;
  return tmp.value.replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function sanitizeExportBaseName(raw, maxLen = 30) {
  const cleaned = String(raw || '')
    .replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  return Array.from(cleaned).slice(0, maxLen).join('').replace(/[.\s]+$/g, '');
}

function zipFilenameOf(data) {
  const { titleStr, bodyText } = normalizedTextOf(data);
  const tagFallback = data && Array.isArray(data.tags) ? data.tags.filter(Boolean).map((t) => '#' + t).join(' ') : '';
  const base = sanitizeExportBaseName(titleStr || bodyText || tagFallback, 30);
  return (base || 'super-download') + '.zip';
}

function normalizedTextOf(data) {
  if (!data) return { titleStr: '', bodyText: '' };
  const rawBody = String(data.body || '');
  const rawTitle = String(data.title || '');
  const bodyText = cleanHtmlText(rawBody).trim();
  const titleStr = (/<[a-z!/]/i.test(rawTitle) && bodyText ? bodyText.slice(0, 60) : cleanHtmlText(rawTitle)).trim();
  return { titleStr, bodyText };
}

function copyTextOf(data) {
  if (!data) return '';
  const { titleStr, bodyText: bodyStr } = normalizedTextOf(data);
  const includeTitle = !!titleStr && (!bodyStr || (bodyStr !== titleStr && bodyStr.indexOf(titleStr) !== 0));
  return [includeTitle ? titleStr : '', bodyStr, (data.tags || []).map((t) => '#' + t).join(' ')].filter(Boolean).join('\n');
}

function copyCurrentText() {
  if (!current) return;
  navigator.clipboard.writeText(copyTextOf(current)).then(
    () => showToast('文案已复制', { ms: 1800 }),
    () => showToast('复制失败，请长按文案手动复制', { ms: 2600 })
  );
}

/* ---------- 灯箱（支持滚轮/双指/双击缩放、拖拽查看、左右切图） ---------- */
let lightboxList = [];
let lightboxIdx = 0;
const LB_MIN_SCALE = 1;
const LB_MAX_SCALE = 4;
const lbZoom = { scale: 1, x: 0, y: 0 };
let lbAnimTimer = null;
let lbSuppressBackdropClick = false;

function lightboxSrcOf(img) {
  return img.originalUrl || img.url;
}

function clampLightboxPan(scale, x, y) {
  if (scale <= 1) return { x: 0, y: 0 };
  const baseW = lightboxImg.offsetWidth || 0;
  const baseH = lightboxImg.offsetHeight || 0;
  const sw = baseW * scale;
  const sh = baseH * scale;
  const maxX = sw > window.innerWidth ? (sw - window.innerWidth) / 2 + 24 : 0;
  const maxY = sh > window.innerHeight ? (sh - window.innerHeight) / 2 + 24 : 0;
  return {
    x: Math.max(-maxX, Math.min(maxX, x)),
    y: Math.max(-maxY, Math.min(maxY, y)),
  };
}

function applyLightboxTransform(animate) {
  clearTimeout(lbAnimTimer);
  lightboxImg.classList.toggle('is-animating', !!animate);
  lightboxImg.classList.toggle('is-zoomed', lbZoom.scale > 1.01);
  lightboxImg.style.transform = lbZoom.scale === 1 && lbZoom.x === 0 && lbZoom.y === 0
    ? ''
    : `translate3d(${lbZoom.x.toFixed(1)}px, ${lbZoom.y.toFixed(1)}px, 0) scale(${lbZoom.scale.toFixed(3)})`;
  if (animate) {
    lbAnimTimer = setTimeout(() => lightboxImg.classList.remove('is-animating'), 190);
  }
}

function resetLightboxZoom(animate = false) {
  lbZoom.scale = 1;
  lbZoom.x = 0;
  lbZoom.y = 0;
  lightboxImg.classList.remove('is-dragging');
  applyLightboxTransform(animate);
}

function applyAnchoredZoom(nextScale, anchorX, anchorY, oldScale, oldX, oldY, shiftX = 0, shiftY = 0, animate = false) {
  const clampedScale = Math.max(LB_MIN_SCALE, Math.min(LB_MAX_SCALE, nextScale));
  if (clampedScale <= 1.02) {
    resetLightboxZoom(animate);
    return;
  }
  const rect = lightboxImg.getBoundingClientRect();
  const baseCx = rect.left + rect.width / 2 - lbZoom.x;
  const baseCy = rect.top + rect.height / 2 - lbZoom.y;
  const ox = anchorX - baseCx;
  const oy = anchorY - baseCy;
  const ratio = clampedScale / oldScale;
  const pan = clampLightboxPan(
    clampedScale,
    ox - (ox - oldX) * ratio + shiftX,
    oy - (oy - oldY) * ratio + shiftY
  );
  lbZoom.scale = clampedScale;
  lbZoom.x = pan.x;
  lbZoom.y = pan.y;
  applyLightboxTransform(animate);
}

function zoomLightboxAt(nextScale, clientX, clientY, animate = false) {
  applyAnchoredZoom(nextScale, clientX, clientY, lbZoom.scale, lbZoom.x, lbZoom.y, 0, 0, animate);
}

function showLightboxImage(idx) {
  if (!lightboxList.length) return;
  resetLightboxZoom(false);
  // 到头/到尾就停住，不循环（和相册翻到头的手感一致）
  lightboxIdx = Math.max(0, Math.min(lightboxList.length - 1, idx));
  const img = lightboxList[lightboxIdx];
  const dimText = img.width && img.height ? `${img.width}×${img.height}` : '';
  lightboxImg.dataset.proxied = '';
  lightboxImg.onerror = () => {
    if (lightboxImg.dataset.proxied) return;
    lightboxImg.dataset.proxied = '1';
    lightboxImg.src = fileUrl(img.url, '', 'inline');
  };
  lightboxImg.src = lightboxSrcOf(img);
  lightboxCaption.textContent = `第 ${lightboxIdx + 1} / ${lightboxList.length} 张` + (dimText ? ` · ${dimText}` : '');
  const multi = lightboxList.length > 1;
  $('lightboxPrev').hidden = !multi;
  $('lightboxNext').hidden = !multi;
  $('lightboxPrev').disabled = lightboxIdx === 0;
  $('lightboxNext').disabled = lightboxIdx === lightboxList.length - 1;
  $('lightboxDownload').hidden = false;
}

function openLightbox(src, caption, list, index) {
  resetLightboxZoom(false);
  // 兼容旧调用：只传了 src/caption 时，按单张处理
  if (Array.isArray(list) && list.length) {
    lightboxList = list;
    lightboxIdx = typeof index === 'number' ? index : 0;
    showLightboxImage(lightboxIdx);
  } else {
    lightboxList = [];
    lightboxIdx = 0;
    lightboxImg.dataset.proxied = '';
    lightboxImg.onerror = null;
    lightboxImg.src = src;
    lightboxCaption.textContent = caption || '';
    $('lightboxPrev').hidden = true;
    $('lightboxNext').hidden = true;
    $('lightboxDownload').hidden = true;
  }
  lightboxEl.hidden = false;
}
function closeLightbox() {
  lightboxEl.hidden = true;
  resetLightboxZoom(false);
  lightboxImg.removeAttribute('src');
  lightboxList = [];
  lightboxIdx = 0;
}
$('lightboxClose').addEventListener('click', closeLightbox);
$('lightboxPrev').addEventListener('click', (e) => { e.stopPropagation(); showLightboxImage(lightboxIdx - 1); });
$('lightboxNext').addEventListener('click', (e) => { e.stopPropagation(); showLightboxImage(lightboxIdx + 1); });
$('lightboxDownload').addEventListener('click', (e) => {
  e.stopPropagation();
  const img = lightboxList[lightboxIdx];
  if (!img) return;
  const src = lightboxImg.dataset.proxied ? fileUrl(img.url, '', 'inline') : lightboxSrcOf(img);
  saveOne(fileUrl(src, imageFilename(img)), imageFilename(img));
});
lightboxEl.addEventListener('click', (e) => {
  if (lbSuppressBackdropClick) {
    lbSuppressBackdropClick = false;
    return;
  }
  if (e.target === lightboxEl) closeLightbox();
});
document.addEventListener('keydown', (e) => {
  if (lightboxEl.hidden) return;
  if (e.key === 'Escape') closeLightbox();
  if (e.key === 'ArrowLeft') showLightboxImage(lightboxIdx - 1);
  if (e.key === 'ArrowRight') showLightboxImage(lightboxIdx + 1);
});

// 桌面端：滚轮缩放 + 双击放大/还原 + 放大后拖拽平移
lightboxEl.addEventListener('wheel', (e) => {
  if (lightboxEl.hidden) return;
  e.preventDefault();
  const factor = Math.max(0.75, Math.min(1.35, Math.exp(-e.deltaY * 0.0022)));
  zoomLightboxAt(lbZoom.scale * factor, e.clientX, e.clientY, false);
}, { passive: false });

lightboxImg.addEventListener('dblclick', (e) => {
  e.preventDefault();
  if (lbZoom.scale > 1.05) resetLightboxZoom(true);
  else zoomLightboxAt(2.2, e.clientX, e.clientY, true);
});

let lbMouseDrag = null;
lightboxImg.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || lbZoom.scale <= 1.01) return;
  e.preventDefault();
  lbMouseDrag = {
    startX: e.clientX,
    startY: e.clientY,
    origX: lbZoom.x,
    origY: lbZoom.y,
    moved: false,
  };
  lightboxImg.classList.add('is-dragging');
});
window.addEventListener('mousemove', (e) => {
  if (!lbMouseDrag) return;
  const dx = e.clientX - lbMouseDrag.startX;
  const dy = e.clientY - lbMouseDrag.startY;
  if (Math.abs(dx) > 3 || Math.abs(dy) > 3) lbMouseDrag.moved = true;
  const pan = clampLightboxPan(lbZoom.scale, lbMouseDrag.origX + dx, lbMouseDrag.origY + dy);
  lbZoom.x = pan.x;
  lbZoom.y = pan.y;
  applyLightboxTransform(false);
});
window.addEventListener('mouseup', () => {
  if (!lbMouseDrag) return;
  if (lbMouseDrag.moved) {
    lbSuppressBackdropClick = true;
    setTimeout(() => { lbSuppressBackdropClick = false; }, 60);
  }
  lbMouseDrag = null;
  lightboxImg.classList.remove('is-dragging');
});

// 手机端：双指捏合缩放 + 放大后单指拖拽 + 双击放大 + 未放大时左右滑动切图
let lbTouchSwipeX = null;
let lbTouchPan = null;
let lbPinch = null;
let lbLastTap = null;
lightboxEl.addEventListener('touchstart', (e) => {
  if (e.touches.length === 2) {
    lbTouchSwipeX = null;
    lbTouchPan = null;
    const [t1, t2] = e.touches;
    lbPinch = {
      dist: Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY) || 1,
      midX: (t1.clientX + t2.clientX) / 2,
      midY: (t1.clientY + t2.clientY) / 2,
      startScale: lbZoom.scale,
      startX: lbZoom.x,
      startY: lbZoom.y,
    };
  } else if (e.touches.length === 1) {
    lbPinch = null;
    const t = e.touches[0];
    if (lbZoom.scale > 1.01) {
      lbTouchPan = {
        startX: t.clientX,
        startY: t.clientY,
        origX: lbZoom.x,
        origY: lbZoom.y,
        moved: false,
      };
      lbTouchSwipeX = null;
    } else {
      lbTouchPan = null;
      lbTouchSwipeX = { x: t.clientX, y: t.clientY, target: e.target };
    }
  }
}, { passive: true });
lightboxEl.addEventListener('touchmove', (e) => {
  if (e.touches.length === 2 && lbPinch) {
    e.preventDefault();
    const [t1, t2] = e.touches;
    const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY) || 1;
    const midX = (t1.clientX + t2.clientX) / 2;
    const midY = (t1.clientY + t2.clientY) / 2;
    const nextScale = lbPinch.startScale * (dist / lbPinch.dist);
    applyAnchoredZoom(
      nextScale,
      lbPinch.midX,
      lbPinch.midY,
      lbPinch.startScale,
      lbPinch.startX,
      lbPinch.startY,
      midX - lbPinch.midX,
      midY - lbPinch.midY,
      false
    );
  } else if (e.touches.length === 1 && lbTouchPan) {
    e.preventDefault();
    const t = e.touches[0];
    const dx = t.clientX - lbTouchPan.startX;
    const dy = t.clientY - lbTouchPan.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) lbTouchPan.moved = true;
    const pan = clampLightboxPan(lbZoom.scale, lbTouchPan.origX + dx, lbTouchPan.origY + dy);
    lbZoom.x = pan.x;
    lbZoom.y = pan.y;
    applyLightboxTransform(false);
  }
}, { passive: false });
lightboxEl.addEventListener('touchend', (e) => {
  if (lbPinch) {
    if (e.touches.length < 2) {
      lbPinch = null;
      if (lbZoom.scale <= 1.02) resetLightboxZoom(true);
    }
    return;
  }
  if (lbTouchPan) {
    const moved = lbTouchPan.moved;
    lbTouchPan = null;
    if (moved) {
      lbSuppressBackdropClick = true;
      setTimeout(() => { lbSuppressBackdropClick = false; }, 60);
      return;
    }
  }
  const t = e.changedTouches[0];
  if (e.touches.length === 0 && t && e.target === lightboxImg) {
    const moved = lbTouchSwipeX ? Math.hypot(t.clientX - lbTouchSwipeX.x, t.clientY - lbTouchSwipeX.y) : 0;
    if (moved < 12) {
      const now = Date.now();
      if (lbLastTap && now - lbLastTap.t < 280 && Math.hypot(t.clientX - lbLastTap.x, t.clientY - lbLastTap.y) < 32) {
        lbLastTap = null;
        e.preventDefault();
        if (lbZoom.scale > 1.05) resetLightboxZoom(true);
        else zoomLightboxAt(2.2, t.clientX, t.clientY, true);
        lbTouchSwipeX = null;
        return;
      }
      lbLastTap = { t: now, x: t.clientX, y: t.clientY };
    }
  }
  if (lbTouchSwipeX && lbZoom.scale <= 1.01 && t) {
    const dx = t.clientX - lbTouchSwipeX.x;
    const dy = t.clientY - lbTouchSwipeX.y;
    lbTouchSwipeX = null;
    if (Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) showLightboxImage(lightboxIdx + 1);
      else showLightboxImage(lightboxIdx - 1);
    }
  } else {
    lbTouchSwipeX = null;
  }
}, { passive: false });

function isCoverOnlyImages(data, imgs) {
  if (!data || !(data.video && data.video.url) || imgs.length !== 1) return false;
  const only = imgs[0];
  if (!only || only.liveVideoUrl) return false;
  const c1 = data.coverUrl || '';
  const c2 = (data.video && data.video.coverUrl) || '';
  if (!c1 && !c2) return data.platform === 'xiaohongshu';
  return (
    (!!c1 && (only.url === c1 || only.originalUrl === c1)) ||
    (!!c2 && (only.url === c2 || only.originalUrl === c2))
  );
}

/* ---------- 结果页渲染（媒体置顶，去噪去重） ---------- */
function render(data) {
  current = data;
  saveCurrent(data);

  const pm = platformMeta(data.platform);
  const rawImgs = Array.isArray(data.images) ? data.images : [];
  const coverOnly = isCoverOnlyImages(data, rawImgs);
  const imgs = coverOnly ? [] : rawImgs;
  const videoCoverUrl = (coverOnly && rawImgs[0] && (rawImgs[0].originalUrl || rawImgs[0].url)) || data.coverUrl || '';
  const origTotal = imgs.filter((i) => i.quality === 'original').length;
  const hasVideo = !!(data.video && data.video.url);

  const metaBits = [];
  if (hasVideo && data.video.qualityLabel && data.video.qualityLabel !== 'HD') metaBits.push(data.video.qualityLabel);
  if (data.duration) metaBits.push(fmtDuration(data.duration));
  if (hasVideo && data.video.size) metaBits.push(fmtSize(data.video.size));
  const platEl = $('resultPlatform');
  platEl.textContent = '';
  const iconSpan = createPlatformIcon(data.platform, metaBits.length ? 'picon-sm' : 'picon-nav');
  if (metaBits.length) {
    platEl.className = 'nav-platform';
    const metaSpan = document.createElement('span');
    metaSpan.className = 'nav-meta';
    metaSpan.textContent = metaBits.join(' · ');
    platEl.append(iconSpan, metaSpan);
  } else {
    platEl.className = 'nav-platform icon-only';
    platEl.appendChild(iconSpan);
  }

  const vb = $('videoBlock');
  const imgSec = $('imageSection');
  // 每次渲染前先将共享文案节点安全归位，避免被媒体区容器清空误删
  copySecEl.classList.remove('in-media');
  resultStackEl.appendChild(copySecEl);

  // 1. 视频主卡
  const showVideoBlock = hasVideo || !!data.videoNote;
  vb.hidden = !showVideoBlock;
  if (showVideoBlock) {
    const player = $('videoPlayer');
    player.style.display = hasVideo ? '' : 'none';
    player.dataset.proxied = '';
    player.onerror = null;
    if (hasVideo) {
      // 有 previewUrl（剪映干净原片是 HEVC，预览会卡）时播放器用 H.264 预览地址，
      // 下载仍用 data.video.url（干净地址）。
      const playUrl = (data.video.previewUrl || data.video.url);
      const posterUrl = data.video.coverUrl || data.coverUrl || '';
      player.onerror = () => {
        if (player.dataset.proxied) return;
        player.dataset.proxied = '1';
        player.src = fileUrl(playUrl, '', 'inline');
        if (posterUrl) player.poster = fileUrl(posterUrl, '', 'inline');
      };
      // X/Instagram/Reddit/TikTok 的 CDN 国内直连会被墙，直接走代理，免得播不出来
      if (needsProxy(playUrl)) {
        player.dataset.proxied = '1';
        player.src = fileUrl(playUrl, '', 'inline');
      } else {
        player.src = playUrl;
      }
      if (posterUrl) {
        player.poster = needsProxy(posterUrl) ? fileUrl(posterUrl, '', 'inline') : posterUrl;
      }
    } else {
      player.removeAttribute('src');
      player.load();
    }

    const dlBtn = $('dlVideoBtn');
    dlBtn.style.display = hasVideo ? '' : 'none';
    if (hasVideo) {
      const partNo = data.part && data.part.page > 1 ? `-p${data.part.page}` : '';
      const vName = `video${partNo}.mp4`;
      const vUrl = fileUrl(data.video.url, vName);
      // 手机上预取视频 Blob：iOS 要求 navigator.share 必须在点击手势里调用，
      // 点下载后再现场拉取（3.5MB 要几秒），手势早已过期，分享一定失败。
      // 结果一出来就后台预取，用户看一眼视频的工夫就取好了，点下载时直接拿现成的 Blob 调分享。
      // 用变量而不用 await promise：Blob 备好时不经过任何 await，分享调用留在点击手势里。
      // 按钮在预取完成前禁用并显示“准备中…”：点太早会走 Chrome 下载存到云盘，备好再点才能调起分享存相册。
      let videoBlob = null;
      let videoPrefetchFailed = false;
      let videoPrefetchPct = -1;
      if (supportsFileShare()) {
        const dlLabel = dlBtn.textContent;
        dlBtn.disabled = true;
        dlBtn.textContent = '准备中…';
        const enableDlBtn = () => { dlBtn.disabled = false; dlBtn.textContent = dlLabel; };
        // 预取超过 8 秒还没好也先恢复按钮，免得一直卡住
        const prefetchTimer = setTimeout(enableDlBtn, 8000);
        fetchAsBlob(vUrl, 55000, (received, total) => {
          if (!total) return;
          videoPrefetchPct = Math.min(99, Math.floor((received / total) * 100));
          // 按钮恢复可点后就别再改它的文案了，进度改在点击提示里说
          if (dlBtn.disabled) dlBtn.textContent = `准备中 ${videoPrefetchPct}%`;
        }).then((b) => {
          clearTimeout(prefetchTimer);
          videoBlob = b;
          enableDlBtn();
        }).catch(() => {
          clearTimeout(prefetchTimer);
          videoPrefetchFailed = true;
          enableDlBtn();
        });
      }
      dlBtn.onclick = async () => {
        // Blob 已备好：调系统分享
        if (videoBlob) {
          showToast(`正在准备 ${vName}…`, { loading: true });
          if (await tryShareFile(videoBlob, vName)) { showToast('已分享', { ms: 3500 }); return; }
          // 分享失败也不走 <a download>（Safari 弹文件框、Chrome 存到云盘），提示用户用播放器保存
          showToast('分享未成功，请点开视频，在播放器里点分享→存储视频', { ms: 5000 });
          return;
        }
        // Blob 还没备好：手机上不再开新标签页（Chrome 会当成下载存到云盘），只提示稍等
        if (supportsFileShare() && !videoPrefetchFailed) {
          showToast(
            videoPrefetchPct >= 0
              ? `视频还在准备，已拉取 ${videoPrefetchPct}%，请稍等再点下载`
              : '视频还在准备，请稍等再点下载',
            { ms: 3500 }
          );
          return;
        }
        // 预取失败或桌面端：走原来的下载流程
        saveOne(vUrl, vName);
      };
    }
    $('videoShareHint').hidden = !(hasVideo && supportsFileShare());

    const audioBtn = $('dlAudioBtn');
    if (data.audioUrl) {
      audioBtn.hidden = false;
      audioBtn.onclick = () => saveOne(fileUrl(data.audioUrl, 'audio.m4a'), 'audio.m4a');
    } else {
      audioBtn.hidden = true;
    }

    const coverBtn = $('dlVideoCoverBtn');
    const showCoverBtn = !!(videoCoverUrl && !imgs.length);
    if (showCoverBtn) {
      coverBtn.hidden = false;
      const cName = 'cover' + extOf(videoCoverUrl, '.jpg');
      coverBtn.onclick = () => saveOne(fileUrl(videoCoverUrl, cName), cName);
    } else {
      coverBtn.hidden = true;
    }

    vb.dataset.hasMediaActions = (hasVideo || data.audioUrl || showCoverBtn) ? '1' : '';
    if (videoActionsEl) videoActionsEl.hidden = !vb.dataset.hasMediaActions;

    const partsRow = $('partsRow');
    const partSelect = $('partSelect');
    if (data.platform === 'bilibili' && data.parts && data.parts.length > 1) {
      partsRow.hidden = false;
      partSelect.innerHTML = '';
      data.parts.forEach((p) => {
        const opt = document.createElement('option');
        opt.value = String(p.page);
        opt.textContent = `P${p.page} · ${p.part || `第 ${p.page}P`}（${fmtDuration(p.duration)}）`;
        if (data.part && p.page === data.part.page) opt.selected = true;
        partSelect.appendChild(opt);
      });
      partSelect.onchange = () => {
        inputEl.value = `https://www.bilibili.com/video/${data.noteId}?p=${partSelect.value}`;
        doParse('正在切换分 P…');
      };
    } else {
      partsRow.hidden = true;
    }

    const videoNoteEl = $('videoNote');
    videoNoteEl.hidden = !data.videoNote;
    videoNoteEl.textContent = data.videoNote || '';
  }

  // 2. 图片网格卡
  const showImageSection = imgs.length > 0 || !!data.imageNote;
  imgSec.hidden = !showImageSection;

  // 返回箭头和平台图标放进当前首张可见卡片的头部左侧（不悬在卡片外）
  const _backBtn = $('backBtn');
  const _platEl = $('resultPlatform');
  let _headTarget = null;
  if (showVideoBlock) _headTarget = vb.querySelector('.result-card-head');
  else if (showImageSection) _headTarget = imgSec.querySelector('.result-card-head');
  else _headTarget = $('copySection').querySelector('.info-head');
  if (_headTarget && _backBtn) {
    _headTarget.prepend(_backBtn);
    if (_platEl) _backBtn.after(_platEl);
  }
  imageActionsEl.innerHTML = '';
  imageActionsEl.hidden = true;
  imgSec.dataset.hasMediaActions = '';
  if (showImageSection) {
    const isXhs = data.platform === 'xiaohongshu' && imgs.length > 0;
    const allOrig = isXhs && origTotal === imgs.length;
    const partialOrig = isXhs && origTotal > 0 && origTotal < imgs.length;
    $('imgCount').textContent = !imgs.length ? '图片说明' : allOrig ? `${imgs.length} 张原图` : `${imgs.length} 张图片`;
    $('imgQualityPct').hidden = !partialOrig;
    $('imgQualityPct').textContent = partialOrig ? `原图 ${origTotal}/${imgs.length}` : '';
    $('qualityBarWrap').hidden = !partialOrig;
    if (partialOrig) $('qualityBarFill').style.width = Math.round((origTotal / imgs.length) * 100) + '%';

    const mkActionBtn = (label, cls, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.textContent = label;
      b.addEventListener('click', onClick);
      imageActionsEl.appendChild(b);
    };
    const isSingleImg = imgs.length === 1;
    if (imgs.length) {
      if (isSingleImg) {
        const only = imgs[0];
        const onlySrc = only.originalUrl || only.url;
        mkActionBtn('保存图片', 'btn-cta video-primary', () => saveOne(fileUrl(onlySrc, imageFilename(only)), imageFilename(only)));
        if (only.liveVideoUrl) {
          const liveLabel = data.platform === 'douyin' ? '动图' : data.platform === 'xiaohongshu' ? 'Live' : '视频';
          const liveName = data.platform === 'douyin' ? 'super-motion-01.mp4' : 'super-live-01.mp4';
          mkActionBtn(liveLabel, 'btn-soft video-side', () => saveOne(fileUrl(only.liveVideoUrl, liveName), liveName));
        }
      } else {
        mkActionBtn('全部下载', 'btn-cta video-primary', downloadAll);
        mkActionBtn('打包 ZIP', 'btn-soft video-side hide-mobile', downloadZip);
      }
      const coverDiffers = !isSingleImg || (data.coverUrl !== imgs[0].url && data.coverUrl !== imgs[0].originalUrl);
      if (data.coverUrl && !hasVideo && coverDiffers) {
        const coverName = 'cover' + extOf(data.coverUrl, '.jpg');
        mkActionBtn('封面', 'btn-soft video-side', () => saveOne(fileUrl(data.coverUrl, coverName), coverName));
      }
      imgSec.dataset.hasMediaActions = '1';
      imageActionsEl.hidden = false;
    }

    const imageNoteEl = $('imageNote');
    imageNoteEl.hidden = !data.imageNote;
    imageNoteEl.textContent = data.imageNote || '';

    const grid = $('grid');
    grid.innerHTML = '';
    imgs.forEach((img) => {
      const card = document.createElement('div');
      card.className = 'card';

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'thumb-wrap';
      const pic = document.createElement('img');
      pic.loading = 'lazy';
      pic.referrerPolicy = 'no-referrer';
      pic.alt = `第 ${img.index + 1} 张`;

      pic.addEventListener('error', () => {
        if (pic.dataset.proxied) return;
        pic.dataset.proxied = '1';
        pic.src = fileUrl(img.url, '', 'inline');
      });
      const displaySrc = img.originalUrl || img.url;
      pic.src = displaySrc;
      thumbWrap.appendChild(pic);

      const showOriginalBadge = data.platform === 'xiaohongshu' && img.quality === 'original';
      if (showOriginalBadge || img.liveVideoUrl) {
        const badges = document.createElement('div');
        badges.className = 'thumb-badges';
        if (showOriginalBadge) {
          const badge = document.createElement('i');
          badge.className = 'badge original';
          badge.textContent = '原图';
          badges.appendChild(badge);
        }
        if (img.liveVideoUrl) {
          const liveBadge = document.createElement('i');
          liveBadge.className = 'badge live';
          liveBadge.textContent = data.platform === 'douyin' ? '动图' : data.platform === 'xiaohongshu' ? 'Live' : '视频';
          badges.appendChild(liveBadge);
        }
        thumbWrap.appendChild(badges);
      }

      if (!isSingleImg) {
        const idxTag = document.createElement('span');
        idxTag.className = 'thumb-index';
        idxTag.textContent = `${img.index + 1}/${imgs.length}`;
        thumbWrap.appendChild(idxTag);
      }

      const dimText = img.width && img.height ? `${img.width}×${img.height}` : '';
      if (dimText) {
        const szTag = document.createElement('span');
        szTag.className = 'thumb-size';
        szTag.textContent = dimText;
        thumbWrap.appendChild(szTag);
      }
      thumbWrap.addEventListener('click', () => {
        openLightbox('', '', imgs, img.index);
      });
      card.appendChild(thumbWrap);

      const foot = document.createElement('div');
      foot.className = 'card-foot';

      const cardActions = document.createElement('div');
      cardActions.className = 'card-actions';

      if (!isSingleImg) {
        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'save save-icon';
        saveBtn.title = '下载图片';
        saveBtn.setAttribute('aria-label', '下载图片');
        saveBtn.appendChild(makeActionSvg('download'));
        saveBtn.addEventListener('click', () => {
          saveOne(fileUrl(displaySrc, imageFilename(img)), imageFilename(img));
        });
        cardActions.appendChild(saveBtn);
      }

      const copyImgBtn = document.createElement('button');
      copyImgBtn.type = 'button';
      copyImgBtn.className = 'save save-icon copy-img';
      copyImgBtn.title = '复制图片';
      copyImgBtn.setAttribute('aria-label', '复制图片');
      copyImgBtn.appendChild(makeActionSvg('copy'));
      copyImgBtn.addEventListener('click', () => {
        copyImageToClipboard(img, copyImgBtn);
      });
      cardActions.appendChild(copyImgBtn);

      if (!isSingleImg && img.liveVideoUrl) {
        const liveBtn = document.createElement('button');
        liveBtn.type = 'button';
        liveBtn.className = 'save live';
        liveBtn.textContent = data.platform === 'douyin' ? '动图' : data.platform === 'xiaohongshu' ? 'Live' : '视频';
        const liveName = data.platform === 'douyin'
          ? `super-motion-${String(img.index + 1).padStart(2, '0')}.mp4`
          : `super-live-${String(img.index + 1).padStart(2, '0')}.mp4`;
        liveBtn.addEventListener('click', () => {
          saveOne(fileUrl(img.liveVideoUrl, liveName), liveName);
        });
        cardActions.appendChild(liveBtn);
      }
      foot.appendChild(cardActions);
      card.appendChild(foot);
      grid.appendChild(card);
    });
    grid.classList.toggle('single', isSingleImg);
    grid.classList.toggle('multi', imgs.length >= 5);
  }

  // 3. 作者与文案（有视频或图片时直接嵌入媒体下方 + 按钮收口到底部一排；无媒体时独立成卡）
  const author = $('author');
  author.innerHTML = '';
  if (data.author && data.author.avatar) {
    const img = document.createElement('img');
    img.src = data.author.avatar;
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => { img.hidden = true; });
    author.appendChild(img);
  }
  const name = document.createElement('span');
  name.textContent = (data.author && data.author.name) || '未知作者';
  author.appendChild(name);

  const { titleStr, bodyText } = normalizedTextOf(data);
  const tagList = Array.isArray(data.tags) ? data.tags.filter(Boolean) : [];
  const showTitle = !!titleStr && (!bodyText || (bodyText !== titleStr && bodyText.indexOf(titleStr) !== 0));
  const hasAuthor = !!(data.author && (data.author.name || data.author.avatar));

  const hasCopyText = showTitle || !!bodyText || tagList.length > 0;
  const bodyLines = bodyText ? bodyText.split(/\r?\n/) : [];
  const canExpandCopy = bodyText.length > 52 || bodyLines.length > 2 || tagList.length > 0;

  if (infoToolsEl) infoToolsEl.hidden = !hasCopyText;
  copyQuickBtn.hidden = !hasCopyText;
  dlTxtBtn.hidden = !hasCopyText;
  copyQuickBtn.className = 'pill-action primary-soft';
  dlTxtBtn.className = 'pill-action hide-mobile';

  const hostCard = showVideoBlock ? vb : showImageSection ? imgSec : null;
  const hostActions = showVideoBlock ? videoActionsEl : showImageSection ? imageActionsEl : null;

  if (hostCard && hostActions) {
    copySecEl.classList.add('in-media');
    if (hostActions.parentNode === hostCard) {
      hostCard.insertBefore(copySecEl, hostActions);
    } else {
      hostCard.appendChild(copySecEl);
    }
    hostActions.hidden = !hostCard.dataset.hasMediaActions;
  }

  copySecEl.hidden = !hasAuthor && !hasCopyText;
  if (!copySecEl.hidden) {
    $('copyBody').hidden = !hasCopyText;
    $('title').hidden = !showTitle;
    $('title').textContent = showTitle ? titleStr : '';
    const bodyEl = $('body');
    bodyEl.hidden = !bodyText;
    bodyEl.textContent = bodyText;
    bodyEl.classList.toggle('clamped', canExpandCopy);
    const tags = $('tags');
    tags.innerHTML = '';
    tagList.forEach((t) => {
      const s = document.createElement('span');
      s.textContent = '#' + t;
      tags.appendChild(s);
    });
    tags.hidden = canExpandCopy;
    const toggleBtn = $('toggleCopyBtn');
    toggleBtn.hidden = !canExpandCopy;
    toggleBtn.textContent = '展开全文';
    toggleBtn.dataset.expanded = '';
  }

  if (isDesktop()) {
    views.result.hidden = false;
    resultEmptyEl.hidden = true;
    syncActiveHistory();
  }

  // 4. 评论区（抖音/红果/头条/皮皮虾/好看/央视频/腾讯频道；其他平台自动隐藏；
  // 历史记录恢复走同一个 render，ID 还在就能加载）
  setupComments(data);

  // 5. 提取字幕（只有带 https 视频直链的结果才显示按钮）
  setupTranscribe(data);
}

/* ---------- 评论区 ---------- */
// 解析出作品后自动拉第一页，之后点「加载更多」按 cursor 翻页（cursor 是
// 后端给的不透明值：offset 数字或游标字符串，原样回传）。
// 抖音 total 含楼中楼回复，实际能加载的是一级评论，大评论区约 500 条封顶；
// 头条/皮皮虾能展开拉楼中楼原文，好看/腾讯频道展示接口内嵌的回复，
// 央视频只有回复数。B站热门 3 条（楼中楼可展开）、微博前 20 条、最右
// 15 热评、绿洲/美拍 3 条，卡片上标清上限。标题和「已加载」分开写，不承诺拉全。
const commentSectionEl = $('commentSection');
const commentTitleEl = $('commentTitle');
const commentMetaEl = $('commentMeta');
const commentListEl = $('commentList');
const commentStatusEl = $('commentStatus');
const commentMoreBtn = $('commentMoreBtn');
const commentCopyBtn = $('commentCopyBtn');
let commentState = null;
let commentSeq = 0;

function fmtCount(n) {
  const v = Number(n) || 0;
  if (v >= 10000) return (v / 10000).toFixed(1).replace(/\.0$/, '') + '万';
  return String(v);
}

function resetComments() {
  commentSeq++;
  commentState = null;
  commentSectionEl.hidden = true;
  commentListEl.innerHTML = '';
  commentStatusEl.hidden = true;
  commentMetaEl.hidden = true;
  commentMoreBtn.hidden = true;
  commentCopyBtn.hidden = true;
}

function setupComments(data) {
  resetComments();
  if (!data) return;
  const noteId = String(data.noteId || '');
  let cfg = null;
  if (data.platform === 'douyin' && /^\d+$/.test(noteId)) {
    cfg = {
      fetchPath: (cursor) =>
        `/api/comments?aweme_id=${encodeURIComponent(noteId)}&cursor=${encodeURIComponent(cursor)}`,
      userFallback: '抖音用户',
      totalSuffix: '（含回复）',
      loadedSuffix: '一级评论',
      initialCursor: 0,
    };
  } else if (data.platform === 'hongguo' && data.hongguo) {
    const hg = data.hongguo;
    if (/^\d+$/.test(String(hg.seriesId || '')) && hg.commentGroupId) {
      const seriesId = String(hg.seriesId);
      const groupId = String(hg.commentGroupId);
      const scope = hg.commentScope === 'episode' ? 'episode' : 'series';
      cfg = {
        fetchPath: (cursor) =>
          `/api/comments?platform=hongguo&series_id=${encodeURIComponent(seriesId)}` +
          `&group_id=${encodeURIComponent(groupId)}&scope=${scope}&cursor=${encodeURIComponent(cursor)}`,
        userFallback: '红果用户',
        totalSuffix: '',
        loadedSuffix: '评论',
        initialCursor: 0,
      };
    }
  } else if (
    (data.platform === 'toutiao' || data.platform === 'pipixia') &&
    /^\d+$/.test(noteId)
  ) {
    const platform = data.platform;
    cfg = {
      fetchPath: (cursor) =>
        `/api/comments?platform=${platform}&note_id=${encodeURIComponent(noteId)}` +
        `&cursor=${encodeURIComponent(cursor)}`,
      replyFetchPath: (cid, cursor) =>
        `/api/comments?platform=${platform}&note_id=${encodeURIComponent(noteId)}` +
        `&replies_for=${encodeURIComponent(cid)}&cursor=${encodeURIComponent(cursor)}`,
      userFallback: platform === 'toutiao' ? '头条用户' : '皮皮虾用户',
      totalSuffix: '',
      loadedSuffix: '一级评论',
      initialCursor: 0,
    };
  } else if (data.platform === 'haokan' && /^\d{10,25}$/.test(noteId)) {
    cfg = {
      fetchPath: (cursor) =>
        `/api/comments?platform=haokan&note_id=${encodeURIComponent(noteId)}` +
        `&cursor=${encodeURIComponent(cursor)}`,
      userFallback: '好看用户',
      totalSuffix: '',
      loadedSuffix: '一级评论',
      initialCursor: 0,
    };
  } else if (data.platform === 'yangshipin' && /^[A-Za-z0-9]{5,30}$/.test(noteId)) {
    cfg = {
      fetchPath: (cursor) =>
        `/api/comments?platform=yangshipin&note_id=${encodeURIComponent(noteId)}` +
        `&cursor=${encodeURIComponent(cursor)}`,
      userFallback: '央视频用户',
      totalSuffix: '',
      loadedSuffix: '一级评论',
      initialCursor: '',
    };
  } else if (data.platform === 'pindao') {
    // 新结果带 data.pindao；旧历史没有，就从 noteId + sourceUrl 补
    // （posterUserId 可空，评论接口不强制）。
    const pd = data.pindao || {};
    const src = String(data.sourceUrl || '');
    const srcMatch = src.match(/\/g\/([A-Za-z0-9_-]+)\/post\/(B_[0-9a-fA-F]+X60)/i);
    const feedId =
      pd.feedId || (srcMatch && srcMatch[2]) ||
      (/^[0-9a-fA-F]+$/.test(noteId) ? `B_${noteId}X60` : '');
    const guildNumber = pd.guildNumber || (srcMatch && srcMatch[1]) || '';
    const posterUserId = pd.posterUserId || (data.author && data.author.id) || '';
    if (/^B_[0-9a-fA-F]+X60$/.test(feedId) && guildNumber) {
      cfg = {
        fetchPath: (cursor) =>
          `/api/comments?platform=pindao&feed_id=${encodeURIComponent(feedId)}` +
          `&guild_number=${encodeURIComponent(guildNumber)}` +
          `&poster_user_id=${encodeURIComponent(posterUserId)}` +
          `&cursor=${encodeURIComponent(cursor)}`,
        userFallback: '频道用户',
        totalSuffix: '',
        loadedSuffix: '一级评论',
        initialCursor: '',
      };
    }
  } else if (data.platform === 'bilibili' && /^BV[0-9A-Za-z]{10}$/.test(noteId)) {
    // 匿名只能看热门 3 条，楼中楼可全量展开；aid 缺了服务端现换（旧历史也能拉）。
    const aid = /^\d+$/.test(String(data.aid || '')) ? String(data.aid) : '';
    const aidPart = aid ? `&aid=${encodeURIComponent(aid)}` : '';
    cfg = {
      fetchPath: (cursor) =>
        `/api/comments?platform=bilibili&note_id=${encodeURIComponent(noteId)}${aidPart}` +
        `&cursor=${encodeURIComponent(cursor)}`,
      replyFetchPath: (cid, cursor) =>
        `/api/comments?platform=bilibili&note_id=${encodeURIComponent(noteId)}${aidPart}` +
        `&replies_for=${encodeURIComponent(cid)}&cursor=${encodeURIComponent(cursor)}`,
      userFallback: 'B站用户',
      titleLabel: '热门评论',
      limitNote: '匿名只能看热门前 3 条，楼中楼可展开',
      endLabel: '后面要登录才能看',
      totalSuffix: '',
      loadedSuffix: '一级评论',
      initialCursor: 0,
    };
  } else if (data.platform === 'weibo' && /^\d{10,25}$/.test(noteId)) {
    cfg = {
      fetchPath: (cursor) =>
        `/api/comments?platform=weibo&note_id=${encodeURIComponent(noteId)}` +
        `&cursor=${encodeURIComponent(cursor)}`,
      userFallback: '微博用户',
      limitNote: '只能看前 20 条',
      endLabel: '后面要登录才能看',
      totalSuffix: '',
      loadedSuffix: '评论',
      initialCursor: 0,
    };
  } else if (data.platform === 'zuiyou' && /^\d{5,25}$/.test(noteId)) {
    cfg = {
      fetchPath: (cursor) =>
        `/api/comments?platform=zuiyou&note_id=${encodeURIComponent(noteId)}` +
        `&cursor=${encodeURIComponent(cursor)}`,
      userFallback: '最右用户',
      titleLabel: '热门评论',
      limitNote: '显示热门前 15 条',
      endLabel: '就这些了',
      totalSuffix: '',
      loadedSuffix: '一级评论',
      initialCursor: 0,
    };
  } else if (data.platform === 'oasis' && /^\d{10,25}$/.test(noteId)) {
    cfg = {
      fetchPath: (cursor) =>
        `/api/comments?platform=oasis&note_id=${encodeURIComponent(noteId)}` +
        `&cursor=${encodeURIComponent(cursor)}`,
      userFallback: '绿洲用户',
      titleLabel: '精彩评论',
      limitNote: '显示前 3 条',
      endLabel: '就这些了',
      totalSuffix: '',
      loadedSuffix: '评论',
      initialCursor: 0,
    };
  } else if (data.platform === 'meipai' && /^\d{6,25}$/.test(noteId)) {
    cfg = {
      fetchPath: (cursor) =>
        `/api/comments?platform=meipai&note_id=${encodeURIComponent(noteId)}` +
        `&cursor=${encodeURIComponent(cursor)}`,
      userFallback: '美拍用户',
      titleLabel: '热门评论',
      limitNote: '显示前 3 条',
      endLabel: '就这些了',
      totalSuffix: '',
      loadedSuffix: '评论',
      initialCursor: 0,
    };
  }
  if (!cfg) return;
  commentState = {
    seq: commentSeq,
    fetchPath: cfg.fetchPath,
    replyFetchPath: cfg.replyFetchPath || null,
    userFallback: cfg.userFallback,
    titleLabel: cfg.titleLabel || '评论',
    limitNote: cfg.limitNote || '',
    endLabel: cfg.endLabel || '没有更多了',
    totalSuffix: cfg.totalSuffix,
    loadedSuffix: cfg.loadedSuffix,
    cursor: cfg.initialCursor,
    hasMore: true,
    loading: false,
    loaded: [],
    seen: new Set(),
    total: null,
  };
  commentSectionEl.hidden = false;
  commentTitleEl.textContent = commentState.titleLabel;
  loadCommentsPage();
}

function syncCommentHead() {
  const st = commentState;
  if (!st) return;
  commentTitleEl.textContent =
    st.total === null
      ? st.titleLabel
      : `${st.titleLabel} · 共 ${fmtCount(st.total)} 条${st.totalSuffix}`;
  const metaText = [
    st.limitNote,
    st.loaded.length ? `已加载 ${st.loaded.length} 条${st.loadedSuffix}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  commentMetaEl.hidden = !metaText;
  commentMetaEl.textContent = metaText;
  commentCopyBtn.hidden = !st.loaded.length;
}

function createCommentRow(c, isReply) {
  const row = document.createElement('div');
  row.className = 'comment-row' + (isReply ? ' comment-row-reply' : '');

  const avatarWrap = document.createElement('div');
  avatarWrap.className = 'comment-avatar';
  if (c.author && c.author.avatar) {
    const img = document.createElement('img');
    img.src = c.author.avatar;
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      if (img.dataset.proxied) { img.hidden = true; return; }
      img.dataset.proxied = '1';
      img.src = fileUrl(c.author.avatar, '', 'inline');
    });
    avatarWrap.appendChild(img);
  } else {
    const ph = document.createElement('span');
    const fallback = (commentState && commentState.userFallback) || '用户';
    ph.textContent = ((c.author && c.author.name) || fallback).slice(0, 1);
    avatarWrap.appendChild(ph);
  }
  row.appendChild(avatarWrap);

  const main = document.createElement('div');
  main.className = 'comment-main';

  const head = document.createElement('div');
  head.className = 'comment-head-line';
  const name = document.createElement('span');
  name.className = 'comment-name';
  name.textContent =
    (c.author && c.author.name) || (commentState && commentState.userFallback) || '用户';
  head.appendChild(name);
  const metaBits = [];
  if (c.ipLabel) metaBits.push(c.ipLabel);
  if (c.createTime) metaBits.push(fmtRelativeTime(c.createTime * 1000));
  if (metaBits.length) {
    const meta = document.createElement('span');
    meta.className = 'comment-sub';
    meta.textContent = metaBits.join(' · ');
    head.appendChild(meta);
  }
  main.appendChild(head);

  const text = document.createElement('p');
  text.className = 'comment-text';
  text.textContent = c.replyToName
    ? `回复 ${c.replyToName}：${c.text || ''}`
    : c.text || '';
  main.appendChild(text);

  const imgs = Array.isArray(c.images) ? c.images : [];
  if (imgs.length) {
    const imgRow = document.createElement('div');
    imgRow.className = 'comment-images';
    imgs.forEach((im, i) => {
      const pic = document.createElement('img');
      pic.src = im.url;
      pic.alt = '评论配图';
      pic.loading = 'lazy';
      pic.referrerPolicy = 'no-referrer';
      pic.addEventListener('error', () => {
        if (pic.dataset.proxied) { pic.hidden = true; return; }
        pic.dataset.proxied = '1';
        pic.src = fileUrl(im.url, '', 'inline');
      });
      pic.addEventListener('click', () => {
        openLightbox('', '', imgs.map((x, j) => ({ url: x.url, width: x.width, height: x.height, index: j })), i);
      });
      imgRow.appendChild(pic);
    });
    main.appendChild(imgRow);
  }

  // 回复：内嵌的（好看/腾讯频道）直接展示；头条/皮皮虾点开再拉楼中楼原文。
  const embeddedReplies = Array.isArray(c.replies) ? c.replies : [];
  if (!Array.isArray(c.loadedReplies)) c.loadedReplies = embeddedReplies.slice();
  const canFetchReplies =
    !isReply && !!(commentState && commentState.replyFetchPath) && !!c.cid;
  const canExpand =
    !isReply && c.replyCount > 0 && (embeddedReplies.length > 0 || canFetchReplies);

  const footBits = [];
  if (c.diggCount) footBits.push(`赞 ${fmtCount(c.diggCount)}`);
  if (c.replyCount && !canExpand) footBits.push(`${fmtCount(c.replyCount)} 条回复`);
  if (footBits.length || canExpand) {
    const foot = document.createElement('div');
    foot.className = 'comment-foot';
    if (footBits.length) {
      const footText = document.createElement('span');
      footText.textContent = footBits.join(' · ');
      foot.appendChild(footText);
    }
    if (canExpand) {
      if (footBits.length) foot.appendChild(document.createTextNode(' · '));
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'comment-reply-toggle';
      // 只有内嵌回复、拉不到更多时，标清实际能看到几条，不冒充全量。
      const expandLabel =
        !canFetchReplies && embeddedReplies.length < c.replyCount
          ? `展开回复（${embeddedReplies.length}/${fmtCount(c.replyCount)}）`
          : `展开 ${fmtCount(c.replyCount)} 条回复`;
      toggle.textContent = expandLabel;
      foot.appendChild(toggle);

      const repliesWrap = document.createElement('div');
      repliesWrap.className = 'comment-replies';
      repliesWrap.hidden = true;
      const repliesList = document.createElement('div');
      repliesWrap.appendChild(repliesList);
      const replyStatus = document.createElement('p');
      replyStatus.className = 'hint comment-reply-status';
      replyStatus.hidden = true;
      repliesWrap.appendChild(replyStatus);
      const replyMoreBtn = document.createElement('button');
      replyMoreBtn.type = 'button';
      replyMoreBtn.className = 'comment-reply-toggle comment-reply-more';
      replyMoreBtn.textContent = '加载更多回复';
      replyMoreBtn.hidden = true;
      repliesWrap.appendChild(replyMoreBtn);
      main.appendChild(foot);
      main.appendChild(repliesWrap);

      const seenReplies = new Set();
      c.loadedReplies.forEach((r) => {
        if (r && r.cid) seenReplies.add(r.cid);
        repliesList.appendChild(createCommentRow(r, true));
      });
      let expanded = false;
      let replyLoading = false;
      let replyCursor = 0;
      let replyHasMore = canFetchReplies && c.replyCount > c.loadedReplies.length;
      let replyFetched = false;

      const syncReplyMore = () => {
        replyMoreBtn.hidden = !(expanded && replyHasMore && !replyLoading);
      };
      const loadReplies = async () => {
        const st = commentState;
        if (!st || !st.replyFetchPath || replyLoading || !replyHasMore) return;
        replyLoading = true;
        replyStatus.hidden = false;
        replyStatus.textContent = c.loadedReplies.length ? '正在加载更多回复…' : '正在加载回复…';
        syncReplyMore();
        try {
          const res = await fetch(st.replyFetchPath(c.cid, replyCursor));
          const data = await res.json();
          if (!commentState || commentState.seq !== st.seq) return;
          if (!data || !data.ok) throw new Error((data && data.error) || '回复加载失败');
          replyFetched = true;
          const prevCursor = replyCursor;
          replyCursor = data.cursor !== undefined ? data.cursor : replyCursor;
          replyHasMore = !!data.hasMore && String(replyCursor) !== String(prevCursor);
          (Array.isArray(data.comments) ? data.comments : []).forEach((r) => {
            if (!r || (r.cid && seenReplies.has(r.cid))) return;
            if (r.cid) seenReplies.add(r.cid);
            c.loadedReplies.push(r);
            repliesList.appendChild(createCommentRow(r, true));
          });
          if (!c.loadedReplies.length) {
            replyStatus.hidden = false;
            replyStatus.textContent = '这条评论还没有回复。';
            replyHasMore = false;
          } else {
            replyStatus.hidden = true;
          }
        } catch (e) {
          if (!commentState || commentState.seq !== st.seq) return;
          replyStatus.hidden = false;
          replyStatus.textContent =
            (e && e.message ? e.message : '回复加载失败') + '，点下面按钮重试。';
          replyHasMore = true;
          replyMoreBtn.textContent = '重试';
        } finally {
          replyLoading = false;
          if (replyHasMore && replyMoreBtn.textContent !== '重试') {
            replyMoreBtn.textContent = '加载更多回复';
          }
          syncReplyMore();
        }
      };
      toggle.addEventListener('click', () => {
        expanded = !expanded;
        repliesWrap.hidden = !expanded;
        toggle.textContent = expanded ? '收起回复' : expandLabel;
        syncReplyMore();
        if (expanded && canFetchReplies && !replyFetched && !c.loadedReplies.length) {
          loadReplies();
        }
      });
      replyMoreBtn.addEventListener('click', () => {
        replyMoreBtn.textContent = '加载更多回复';
        loadReplies();
      });
    } else {
      main.appendChild(foot);
    }
  }

  row.appendChild(main);
  return row;
}

async function loadCommentsPage() {
  const st = commentState;
  if (!st || st.loading || !st.hasMore) return;
  st.loading = true;
  commentStatusEl.hidden = false;
  commentStatusEl.textContent = st.loaded.length ? '正在加载更多评论…' : '正在加载评论…';
  commentMoreBtn.hidden = true;
  try {
    const res = await fetch(st.fetchPath(st.cursor));
    const data = await res.json();
    if (!commentState || commentState.seq !== st.seq) return;
    if (!data || !data.ok) {
      throw new Error((data && data.error) || '评论加载失败');
    }
    st.total = data.total === null || data.total === undefined ? null : Number(data.total) || 0;
    const prevCursor = st.cursor;
    st.cursor = data.cursor !== undefined ? data.cursor : st.cursor;
    // cursor 没推进还说有更多就停，避免死循环翻同一页。
    st.hasMore = !!data.hasMore && String(st.cursor) !== String(prevCursor);
    // 热门排序翻页时会有重复条目，按 cid 去重后再上屏
    (Array.isArray(data.comments) ? data.comments : []).forEach((c) => {
      if (!c || (c.cid && st.seen.has(c.cid))) return;
      if (c.cid) st.seen.add(c.cid);
      st.loaded.push(c);
      commentListEl.appendChild(createCommentRow(c));
    });
    syncCommentHead();
    if (!st.loaded.length) {
      commentStatusEl.hidden = false;
      commentStatusEl.textContent = '这条作品还没有评论。';
      commentMoreBtn.hidden = true;
    } else if (st.hasMore) {
      commentStatusEl.hidden = true;
      commentMoreBtn.hidden = false;
      commentMoreBtn.disabled = false;
      commentMoreBtn.textContent = '加载更多';
    } else {
      commentStatusEl.hidden = true;
      commentMoreBtn.hidden = false;
      commentMoreBtn.disabled = true;
      commentMoreBtn.textContent = st.endLabel;
    }
  } catch (e) {
    if (!commentState || commentState.seq !== st.seq) return;
    commentStatusEl.hidden = false;
    commentStatusEl.textContent =
      (e && e.message ? e.message : '评论加载失败') + '，点下面按钮重试。';
    commentMoreBtn.hidden = false;
    commentMoreBtn.disabled = false;
    commentMoreBtn.textContent = '重试';
    st.hasMore = true;
  } finally {
    if (commentState && commentState.seq === st.seq) st.loading = false;
  }
}

commentMoreBtn.addEventListener('click', loadCommentsPage);
commentCopyBtn.addEventListener('click', () => {
  const st = commentState;
  if (!st || !st.loaded.length) return;
  const line = (c, prefix) =>
    `${prefix}${(c.author && c.author.name) || st.userFallback}：` +
    `${c.replyToName ? `回复 ${c.replyToName}：` : ''}${(c.text || '').replace(/\s*\n\s*/g, ' ')}`;
  const lines = [];
  st.loaded.forEach((c) => {
    lines.push(line(c, ''));
    const replies = Array.isArray(c.loadedReplies)
      ? c.loadedReplies
      : Array.isArray(c.replies)
        ? c.replies
        : [];
    replies.forEach((r) => lines.push(line(r, '  ↳ ')));
  });
  navigator.clipboard.writeText(lines.join('\n')).then(
    () => showToast(`已复制 ${lines.length} 条评论`, { ms: 1800 }),
    () => showToast('复制失败，请长按评论手动复制', { ms: 2600 })
  );
});

/* ---------- 提取字幕（硅基流动 SenseVoice 主 / Groq 备，经 /api/transcribe） ---------- */
// 点视频卡里的「提取字幕」才转写（烧免费额度，不自动跑）；
// 成功后字幕卡出现在评论区上方。硅基流动无时间戳：只显示文本段、复制全文、
// 下 .txt；Groq 通道带时间戳，额外可下 .srt。不编造时间戳。
const transcribeBtn = $('transcribeBtn');
const subtitleSectionEl = $('subtitleSection');
const subtitleMetaEl = $('subtitleMeta');
const subtitleListEl = $('subtitleList');
const subtitleStatusEl = $('subtitleStatus');
const subtitleCopyBtn = $('subtitleCopyBtn');
const subtitleSrtBtn = $('subtitleSrtBtn');
const subtitleTxtBtn = $('subtitleTxtBtn');
let subtitleState = null;
let subtitleSeq = 0;

function resetSubtitles() {
  subtitleSeq++;
  subtitleState = null;
  transcribeBtn.hidden = true;
  transcribeBtn.disabled = false;
  transcribeBtn.textContent = '提取字幕';
  subtitleSectionEl.hidden = true;
  subtitleListEl.innerHTML = '';
  subtitleMetaEl.hidden = true;
  subtitleStatusEl.hidden = true;
  subtitleCopyBtn.hidden = true;
  subtitleSrtBtn.hidden = true;
  subtitleTxtBtn.hidden = true;
}

function setupTranscribe(data) {
  resetSubtitles();
  const url = data && data.video && typeof data.video.url === 'string' ? data.video.url : '';
  if (!/^https:\/\//i.test(url)) return;
  subtitleState = { seq: subtitleSeq, url, loading: false, text: '', segments: [] };
  transcribeBtn.hidden = false;
}

function fmtSrtTime(sec) {
  const ms = Math.max(0, Math.round((Number(sec) || 0) * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  const p2 = (n) => String(n).padStart(2, '0');
  return `${p2(h)}:${p2(m)}:${p2(s)},${String(r).padStart(3, '0')}`;
}

function buildSrt(segments) {
  return segments
    .map((seg, i) => `${i + 1}\n${fmtSrtTime(seg.start)} --> ${fmtSrtTime(seg.end)}\n${seg.text}`)
    .join('\n\n') + '\n';
}

function subtitleFullText() {
  const st = subtitleState;
  if (!st) return '';
  if (st.segments.length) return st.segments.map((s) => s.text).join('\n');
  return st.text || '';
}

const TRANSCRIBE_ERROR_TEXT = {
  transcribe_not_configured: '字幕功能还没开通，过段时间再来试。',
  transcribe_quota: '今天的免费转写额度用完了，明天再试。',
  transcribe_fetch_failed: '这个视频拉不下来或格式不接受，重新解析再试，或换一条。',
  transcribe_too_large: '这个视频太大了（超过 50MB），转写不了。',
  rate_limited: '这一小时提取太多次了，过会儿再试。',
  forbidden_origin: '请在 EasyDownload 页面里使用提取字幕。',
};

async function runTranscribe() {
  const st = subtitleState;
  if (!st || st.loading) return;
  st.loading = true;
  transcribeBtn.disabled = true;
  transcribeBtn.textContent = '转写中…';
  subtitleSectionEl.hidden = false;
  subtitleListEl.innerHTML = '';
  subtitleMetaEl.hidden = true;
  subtitleCopyBtn.hidden = true;
  subtitleSrtBtn.hidden = true;
  subtitleTxtBtn.hidden = true;
  subtitleStatusEl.hidden = false;
  subtitleStatusEl.textContent = '正在转写，长视频要等一会儿…';
  try {
    const res = await fetch('/api/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: st.url }),
    });
    const data = await res.json().catch(() => null);
    if (!subtitleState || subtitleState.seq !== st.seq) return;
    if (!data || !data.ok) {
      const code = data && data.errorCode;
      throw new Error(TRANSCRIBE_ERROR_TEXT[code] || (data && data.error) || '转写失败了，稍后再试。');
    }
    st.text = data.text || '';
    st.provider = data.provider || '';
    st.segments = Array.isArray(data.segments) ? data.segments : [];
    st.hasTimestamps = st.segments.some((seg) => typeof seg.start === 'number');
    if (!st.segments.length && !st.text) {
      subtitleStatusEl.hidden = false;
      subtitleStatusEl.textContent = '没听清说话内容，这条视频可能没有人声。';
      return;
    }
    st.segments.forEach((seg) => {
      const row = document.createElement('div');
      row.className = 'subtitle-row';
      if (st.hasTimestamps && typeof seg.start === 'number') {
        const time = document.createElement('span');
        time.className = 'subtitle-time';
        time.textContent = fmtDuration(seg.start);
        row.appendChild(time);
      }
      const text = document.createElement('p');
      text.className = 'subtitle-text';
      text.textContent = seg.text;
      row.appendChild(text);
      subtitleListEl.appendChild(row);
    });
    if (!st.segments.length && st.text) {
      const p = document.createElement('p');
      p.className = 'subtitle-text subtitle-plain';
      p.textContent = st.text;
      subtitleListEl.appendChild(p);
    }
    subtitleMetaEl.hidden = false;
    subtitleMetaEl.textContent =
      `共 ${st.segments.length} 段` + (data.duration ? ` · 视频 ${fmtDuration(data.duration)}` : '') +
      (st.provider === 'siliconflow' ? ' · 硅基流动转写 · 无时间戳' : '') +
      ' · 机器转写，可能有个别错字或繁体';
    subtitleStatusEl.hidden = true;
    subtitleCopyBtn.hidden = false;
    subtitleSrtBtn.hidden = !(st.segments.length && st.hasTimestamps);
    subtitleTxtBtn.hidden = false;
    transcribeBtn.textContent = '重新提取';
  } catch (e) {
    if (!subtitleState || subtitleState.seq !== st.seq) return;
    subtitleStatusEl.hidden = false;
    subtitleStatusEl.textContent =
      (e && e.message ? e.message : '转写失败了，稍后再试。') + ' 点「提取字幕」可重试。';
    transcribeBtn.textContent = '提取字幕';
  } finally {
    if (subtitleState && subtitleState.seq === st.seq) {
      st.loading = false;
      transcribeBtn.disabled = false;
      if (transcribeBtn.textContent === '转写中…') transcribeBtn.textContent = '提取字幕';
    }
  }
}

transcribeBtn.addEventListener('click', runTranscribe);
subtitleCopyBtn.addEventListener('click', () => {
  const text = subtitleFullText();
  if (!text) return;
  navigator.clipboard.writeText(text).then(
    () => showToast('已复制字幕全文', { ms: 1800 }),
    () => showToast('复制失败，请长按字幕手动复制', { ms: 2600 })
  );
});
subtitleSrtBtn.addEventListener('click', () => {
  const st = subtitleState;
  if (!st || !st.segments.length || !st.hasTimestamps) return;
  const blob = new Blob([buildSrt(st.segments)], { type: 'text/plain;charset=utf-8' });
  triggerBlobDownload(blob, '字幕.srt');
  showToast('已下载 字幕.srt', { ms: 2200 });
});
subtitleTxtBtn.addEventListener('click', () => {
  const text = subtitleFullText();
  if (!text) return;
  const blob = new Blob([text + '\n'], { type: 'text/plain;charset=utf-8' });
  triggerBlobDownload(blob, '字幕.txt');
  showToast('已下载 字幕.txt', { ms: 2200 });
});

function toggleCopyBody() {
  const toggleBtn = $('toggleCopyBtn');
  if (toggleBtn.hidden) return;
  const expanded = toggleBtn.dataset.expanded === '1';
  const next = !expanded;
  toggleBtn.dataset.expanded = next ? '1' : '';
  toggleBtn.textContent = next ? '收起' : '展开全文';
  $('body').classList.toggle('clamped', !next);
  $('tags').hidden = !next;
}

$('toggleCopyBtn').addEventListener('click', toggleCopyBody);
$('copyQuickBtn').addEventListener('click', copyCurrentText);
$('dlTxtBtn').addEventListener('click', () => {
  if (!current) return;
  const blob = new Blob([copyTextOf(current)], { type: 'text/plain;charset=utf-8' });
  triggerBlobDownload(blob, '文案.txt');
  showToast(`已下载 文案.txt（${fmtSize(blob.size)}）`, { ms: 3000 });
});

/* ---------- 批量下载与本地 ZIP ---------- */
const ZIP_CONCURRENCY = 4;
const ZIP_FILE_TIMEOUT_MS = 25000;
let zipInFlight = false;

async function fetchZipEntry(task) {
  const { blob, filename } = await fetchBlobWithFallback({
    url: task.url,
    fallbackUrl: task.fallbackUrl,
    filename: task.filename,
    fallbackName: task.fallbackName,
    timeoutMs: ZIP_FILE_TIMEOUT_MS,
  });
  return { filename, data: new Uint8Array(await blob.arrayBuffer()) };
}

/* 把当前结果的所有图片（含 Live/动图视频）并发拉取并打成一个 ZIP，返回 { blob, failed, total, error } */
async function buildImagesZip() {
  const imgs = (current && current.images) || [];
  if (!imgs.length) return null;
  const files = [];
  imgs.forEach((img) => {
    const primaryUrl = img.originalUrl || img.url;
    const hasFallback = !!(img.originalUrl && img.url && img.originalUrl !== img.url);
    files.push({
      url: primaryUrl,
      filename: imageFilename(img),
      fallbackUrl: hasFallback ? img.url : '',
      fallbackName: hasFallback ? `super-${String(img.index + 1).padStart(2, '0')}${extOf(img.url, '.jpg')}` : '',
    });
    if (img.liveVideoUrl) {
      const prefix = current.platform === 'douyin' ? 'super-motion-' : 'super-live-';
      files.push({
        url: img.liveVideoUrl,
        filename: `${prefix}${String(img.index + 1).padStart(2, '0')}.mp4`,
        fallbackUrl: '',
        fallbackName: '',
      });
    }
  });

  const entries = new Array(files.length);
  let nextIdx = 0;
  let doneCount = 0;
  let failed = 0;
  let firstError = '';
  setToastProgress(0, files.length, `正在拉取文件 0 / ${files.length}…`);

  const workerCount = Math.min(ZIP_CONCURRENCY, files.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIdx < files.length) {
      const idx = nextIdx++;
      try {
        entries[idx] = await fetchZipEntry(files[idx]);
      } catch (e) {
        failed++;
        if (!firstError && e && e.message) firstError = e.message;
      } finally {
        doneCount++;
        setToastProgress(doneCount, files.length, `正在拉取文件 ${doneCount} / ${files.length}…`);
      }
    }
  });
  await Promise.all(workers);

  const validEntries = entries.filter(Boolean);
  if (!validEntries.length) return { blob: null, failed, total: files.length, error: firstError };
  setToastProgress(files.length, files.length, '正在生成 ZIP 压缩包…');
  await new Promise((r) => setTimeout(r, 16));
  return { blob: buildZipBlob(validEntries), failed, total: files.length, error: firstError };
}

async function exportImagesAsZip() {
  if (zipInFlight) {
    showToast('正在打包中，请稍候…', { ms: 1800 });
    return;
  }
  zipInFlight = true;
  try {
    const res = await buildImagesZip();
    if (!res || !res.blob) {
      const reason = res && res.error ? `（${res.error}）` : '';
      showToast(`打包失败${reason}，请重试一次`, { progress: false, ms: 5000 });
      return;
    }
    const zipName = zipFilenameOf(current);
    const r = await shareOrDownloadBlob(res.blob, zipName);
    const note = res.failed ? `（跳过 ${res.failed} 个失败文件）` : '';
    showToast(
      r.via === 'share'
        ? `已分享 ${zipName}（${fmtSize(r.size)}）${note}`
        : `已开始下载 ${zipName}（${fmtSize(r.size)}）${note}`,
      { progress: false, ms: 4000 }
    );
  } finally {
    zipInFlight = false;
  }
}

async function downloadAll() {
  const imgs = (current && current.images) || [];
  if (!imgs.length) return;
  // 手机端：iOS 会拦截程序化逐张下载（toast 在跑，实际一张都没落盘），
  // 改成先打一个 ZIP 再一次分享出去，点一次“存储到'文件'”就全拿到了。
  if (supportsFileShare()) {
    await exportImagesAsZip();
    return;
  }
  // 桌面端：逐张直接下载仍可用
  let okCount = 0;
  let failCount = 0;
  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i];
    setToastProgress(i, imgs.length, `正在下载第 ${i + 1} 张 / 共 ${imgs.length} 张`);
    const src = img.originalUrl || img.url;
    try {
      await downloadBlob(fileUrl(src, imageFilename(img)), imageFilename(img), { share: false });
      okCount++;
    } catch {
      failCount++;
    }
    setToastProgress(i + 1, imgs.length, `正在下载第 ${i + 1} 张 / 共 ${imgs.length} 张`);
    if (i < imgs.length - 1) await new Promise((r) => setTimeout(r, 500));
  }
  const msg = failCount === 0
    ? `已开始下载 ${okCount} 张图片`
    : `成功 ${okCount} 张，失败 ${failCount} 张，可点单张重试`;
  showToast(msg, { progress: false, ms: 4000 });
}

async function downloadZip() {
  await exportImagesAsZip();
}

function afterNextPaint() {
  return new Promise((resolve) => {
    if (document.hidden || typeof requestAnimationFrame !== 'function') return setTimeout(resolve, 16);
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
}

/* ---------- 解析 ---------- */
/* 梨视频浏览器端兜底：梨视频会按 IP 拦机房出口，Vercel 服务端去要经常是空响应，
   但用户自己的家庭网络不被拦。所以服务端返回 note_unavailable 时，改从浏览器直接
   调 videoStatus.jsp（与服务端同一套取链逻辑：srcUrl 里 systemTime 换成 cont-<id>）。
   跨域要过 CORS：先试 fetch，不行再试 JSONP（script 标签 + callback 参数），
   两个都不行就老实返回 null，走服务端原来的报错。标题/封面顺带从分享页取，取不到就
   用“梨视频”兜底，不阻塞视频地址本身。 */
function lishipinIdFromUrl(url) {
  const m = String(url || '').match(/(?:video_|detail_)(\d+)/);
  return m ? m[1] : '';
}
function lishipinPickVideoUrlClient(videos, systemTime, id) {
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
function lishipinStatusViaFetch(id) {
  const url = 'https://www.pearvideo.com/videoStatus.jsp?contId=' + id + '&mrd=' + Math.random();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fetch timeout')), 10000);
    // 梨视频接口认播放器 Ajax 上下文：必须带 X-Requested-With，且 Referer 要是分享页，
    // 否则直接访问会回 resultCode 5“文章已下线”。Referer 用 fetch 的 referrer 选项指定。
    fetch(url, {
      headers: { 'Accept': 'application/json, */*', 'X-Requested-With': 'XMLHttpRequest' },
      referrer: 'https://www.pearvideo.com/video_' + id,
    })
      .then((r) => r.json())
      .then((d) => { clearTimeout(timer); resolve(d); })
      .catch((e) => { clearTimeout(timer); reject(e); });
  });
}
function lishipinStatusViaJsonp(id) {
  return new Promise((resolve, reject) => {
    const cb = '__lishipinCb_' + Date.now() + '_' + Math.floor(Math.random() * 1e6);
    const timer = setTimeout(() => { cleanup(); reject(new Error('jsonp timeout')); }, 10000);
    function cleanup() {
      clearTimeout(timer);
      try { delete window[cb]; } catch (_) { window[cb] = undefined; }
      if (script.parentNode) script.parentNode.removeChild(script);
    }
    window[cb] = (d) => { cleanup(); resolve(d); };
    const script = document.createElement('script');
    script.src = 'https://www.pearvideo.com/videoStatus.jsp?contId=' + id + '&mrd=' + Math.random() + '&callback=' + cb;
    script.onerror = () => { cleanup(); reject(new Error('jsonp load error')); };
    document.head.appendChild(script);
  });
}
async function parseLishipinClientSide(inputUrl) {
  const id = lishipinIdFromUrl(inputUrl);
  if (!id) return null;
  let status = null;
  try {
    status = await lishipinStatusViaFetch(id);
  } catch (_) {
    try {
      status = await lishipinStatusViaJsonp(id);
    } catch (_) {
      return null;
    }
  }
  if (!status || String(status.resultCode) !== '1' || !status.videoInfo) return null;
  const videoUrl = lishipinPickVideoUrlClient(status.videoInfo.videos, status.systemTime ? String(status.systemTime) : '', id);
  if (!videoUrl) return null;
  let title = '梨视频';
  let coverUrl = '';
  try {
    const shareUrl = 'https://www.pearvideo.com/video_' + id;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(shareUrl, { signal: ctrl.signal });
    clearTimeout(t);
    const html = await r.text();
    const tm = html.match(/<h1[^>]*class="video-tt"[^>]*>([\s\S]*?)<\/h1>/i) || html.match(/data-title="([^"]+)"/);
    if (tm && tm[1]) title = tm[1].replace(/<[^>]+>/g, '').trim() || title;
    const cm = html.match(/data-picurl="([^"]+)"/) || html.match(/<img[^>]*class="img"[^>]*src="([^"]+)"/);
    if (cm && cm[1]) coverUrl = cm[1].indexOf('//') === 0 ? 'https:' + cm[1] : cm[1];
  } catch (_) {
    // 标题/封面取不到不阻塞，只用视频地址
  }
  return {
    ok: true,
    platform: 'lishipin',
    noteType: 'video',
    noteId: id,
    sourceUrl: inputUrl,
    title,
    author: { name: '', avatar: '', id: '' },
    body: title,
    tags: [],
    coverUrl,
    images: [],
    video: { url: videoUrl, coverUrl },
    audioUrl: null,
    audioNote: '音乐在视频文件里。',
    imageNote: null,
    videoNote: '视频链接有时效，请尽快下载。',
    duration: 0,
  };
}

async function doParse(loadingText) {
  if (parseBtn.disabled) return;
  // 发之前再清理一次（兜底：用户手动输入的链接也可能带全角/实体字符）
  inputEl.value = cleanPastedText(inputEl.value);
  updateInputPlatform();
  const value = inputEl.value.trim();
  if (!value) {
    showToast('请先粘贴链接', { ms: 2000 });
    return;
  }
  parseBtn.disabled = true;
  parseBtn.classList.add('is-loading');
  parseBtnLabel.textContent = '解析中…';
  showLoading(typeof loadingText === 'string' && loadingText ? loadingText : '正在解析…');
  let failedToast = false;
  try {
    const res = await fetch('/api/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: value }),
    });
    const data = await res.json();
    if (!data.ok) {
      // 梨视频：服务端被拦时改走浏览器端兜底（用户家庭网络不被拦）
      if (/pearvideo\.com/i.test(value) && lishipinIdFromUrl(value)) {
        showLoading('服务端被拦，改从浏览器直接解析…');
        const clientData = await parseLishipinClientSide(value);
        if (clientData) {
          render(clientData);
          saveHistory(clientData);
          if (isDesktop()) {
            views.result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          } else {
            go('result');
          }
          await afterNextPaint();
          return;
        }
      }
      failedToast = true;
      showToast(data.error || '解析失败，请重试一次', { ms: 3200 });
      return;
    }
    render(data);
    saveHistory(data);
    if (isDesktop()) {
      views.result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else {
      go('result');
    }
    await afterNextPaint();
  } catch {
    failedToast = true;
    showToast('网络出了点问题，请稍后重试', { ms: 3200 });
  } finally {
    if (!failedToast) hideLoading();
    parseBtn.classList.remove('is-loading');
    syncParseBtn();
    parseBtnLabel.textContent = '立即解析';
  }
}

parseBtn.addEventListener('click', doParse);
inputEl.addEventListener('input', updateInputPlatform);
// 粘贴长文案后滚回开头：光标在末尾会把输入框滚到底部，只剩半截尾巴，滚回开头才能看到标题和链接
inputEl.addEventListener('paste', () => {
  requestAnimationFrame(() => {
    inputEl.value = cleanPastedText(inputEl.value);
    inputEl.scrollTop = 0;
    updateInputPlatform();
  });
});
inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !parseBtn.disabled) {
    e.preventDefault();
    doParse();
  }
});
clearBtn.addEventListener('click', () => {
  inputEl.value = '';
  updateInputPlatform();
  clearCurrentResult();
  inputEl.focus();
  showToast('已清空', { ms: 1500 });
});
// 工具栏平台图标：点一下复制输入框里提取到的链接（有链接才有效）
const platformCopyBtn = $('platformCopyBtn');
if (platformCopyBtn) platformCopyBtn.addEventListener('click', async () => {
  const m = inputEl.value.match(/https?:\/\/[^\s]+/);
  const url = m ? m[0].replace(/[，。！？、；：）】」』]+$/, '') : '';
  if (!url) {
    showToast('输入框里没有链接', { ms: 2000 });
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    showToast('已复制链接', { ms: 2000 });
  } catch (_) {
    // 剪贴板写失败时兜底：选中输入框里的链接文本让用户手动复制
    inputEl.focus();
    inputEl.setSelectionRange(inputEl.value.indexOf(url), inputEl.value.indexOf(url) + url.length);
    showToast('已选中链接，请按 Ctrl+C 复制', { ms: 2500 });
  }
});
// 手机端框内 ×：只清输入框本身（不碰结果、不弹提示），点完继续留在输入框
if (clearInlineBtn) clearInlineBtn.addEventListener('click', () => {
  inputEl.value = '';
  updateInputPlatform();
  inputEl.focus();
});
$('backBtn').addEventListener('click', () => {
  inputEl.value = '';
  updateInputPlatform();
  go('home');
  inputEl.focus();
});
$('emptyGoHomeBtn').addEventListener('click', () => { go('home'); inputEl.focus(); });
$('recentMoreBtn').addEventListener('click', () => go('history'));

pasteBtn.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      lastAutoPasted = text;
      inputEl.value = cleanPastedText(text);
      updateInputPlatform();
      showToast('已粘贴', { ms: 1500 });
    } else {
      showToast('剪贴板是空的', { ms: 2000 });
    }
  } catch {
    // 浏览器没给剪贴板读取权限：把焦点放到输入框，用户直接按 Ctrl+V 就能贴
    inputEl.focus();
    showToast('浏览器不允许读取剪贴板，请在输入框按 Ctrl+V 粘贴', { ms: 3000 });
  }
});

/* 手机端：输入框获焦且为空时，自动粘贴剪贴板里的链接（少一次点粘贴的操作）。
   只贴含链接的文本；同一条链接只自动贴一次，换了新链接才再贴；
   拒绝授权或读不到时静默跳过，不打扰。 */
inputEl.addEventListener('focus', async () => {
  if (!isMobileViewport()) return;
  if (inputEl.value.trim().length > 0) return;
  if (!navigator.clipboard || !navigator.clipboard.readText) return;
  try {
    const text = await navigator.clipboard.readText();
    if (text && text !== lastAutoPasted && /https?:\/\//i.test(text)) {
      lastAutoPasted = text;
      inputEl.value = cleanPastedText(text);
      updateInputPlatform();
    }
  } catch {
    // 静默跳过
  }
});

/* ---------- 历史与首页最近记录 ---------- */
const HISTORY_KEY = 'super-download-history';

function historyKeyOf(h) {
  return (h.platform || '') + ':' + (h.noteId || '');
}

function itemMediaType(h) {
  const d = h && h.data;
  if (d && d.noteType === 'video') return 'video';
  if (d && d.video && d.video.url) {
    const imgs = Array.isArray(d.images) ? d.images : [];
    if (!imgs.length || isCoverOnlyImages(d, imgs)) return 'video';
  }
  return 'image';
}

function loadHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function openHistoryEntry(h) {
  if (!h || !h.data) return;
  if (h.data.platform === 'bilibili' && h.data.sourceUrl) {
    inputEl.value = h.data.sourceUrl;
    if (!isDesktop()) go('home');
    doParse();
    return;
  }
  render(h.data);
  if (isDesktop()) {
    views.result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } else {
    go('result');
  }
}

function saveHistory(data) {
  const key = historyKeyOf(data);
  const list = loadHistory().filter((h) => historyKeyOf(h) !== key);
  list.unshift({
    noteId: data.noteId,
    platform: data.platform,
    title: data.title || '（无标题）',
    author: (data.author && data.author.name) || '',
    time: Date.now(),
    data,
  });
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 30))); } catch { }
  renderHistory();
  renderHomeWidgets();
}

function createEntryRow(h, prefix, tailEl) {
  const pm = platformMeta(h.platform);
  const row = document.createElement('div');
  row.className = prefix === 'recent' ? 'recent-row' : 'history-item';

  // 缩略图：封面 > 首图 > 视频封面；拿不到就回落到平台图标。
  // 列表只用小图（url 预览版），不用高清原图（originalUrl），否则 48px 的小图也要下整张原图，打开太慢。
  const d = h.data || {};
  const firstImg = d.images && d.images[0];
  const thumbUrl =
    (firstImg && firstImg.url && d.coverUrl === firstImg.originalUrl ? firstImg.url : '') ||
    d.coverUrl ||
    (firstImg && (firstImg.url || firstImg.originalUrl)) ||
    (d.video && d.video.coverUrl) ||
    '';
  const thumb = document.createElement('div');
  thumb.className = prefix + '-thumb';
  if (thumbUrl) {
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.alt = '';
    img.src = fileUrl(thumbUrl, '', 'inline');
    const platBadge = createPlatformIcon(h.platform, 'history-thumb-badge');
    img.addEventListener('error', () => { thumb.replaceChildren(createPlatformIcon(h.platform, 'picon-list')); });
    thumb.appendChild(img);
    thumb.appendChild(platBadge);
  } else {
    thumb.appendChild(createPlatformIcon(h.platform, 'picon-list'));
  }

  const body = document.createElement('div');
  body.className = prefix === 'recent' ? 'recent-body' : 'history-main';
  const title = document.createElement('div');
  title.className = prefix + '-title';
  const rawRowTitle = h.title || '';
  const cleanRowTitle = /<[a-z!/]/i.test(rawRowTitle)
    ? cleanHtmlText((h.data && h.data.body) || rawRowTitle).slice(0, 60)
    : rawRowTitle;
  title.textContent = cleanRowTitle || '（无标题）';
  const meta = document.createElement('div');
  meta.className = prefix + '-meta';
  meta.textContent = [pm.name, h.author, fmtRelativeTime(h.time)].filter(Boolean).join(' · ');
  body.append(title, meta);

  row.append(thumb, body, tailEl);
  row.addEventListener('click', () => openHistoryEntry(h));
  return row;
}

function renderHomeWidgets() {
  const list = loadHistory();
  const count = list.length;
  const recentCard = $('recentCard');
  const recentList = $('recentList');
  if (!count) {
    recentCard.hidden = true;
    return;
  }

  recentCard.hidden = false;
  recentList.innerHTML = '';

  list.slice(0, 2).forEach((h) => {
    const arrow = document.createElement('span');
    arrow.className = 'recent-arrow';
    arrow.textContent = '›';
    recentList.appendChild(createEntryRow(h, 'recent', arrow));
  });
}

function syncActiveHistory() {
  const activeKey = current ? historyKeyOf(current) : '';
  document.querySelectorAll('#historyList .history-item').forEach((el) => {
    el.classList.toggle('active', !!activeKey && el.dataset.key === activeKey);
  });
}

function renderHistory() {
  const list = loadHistory();
  const hasAny = list.length > 0;
  const activeKey = current ? historyKeyOf(current) : '';

  const badge = $('historyBadge');
  badge.hidden = !hasAny;
  badge.textContent = list.length > 99 ? '99+' : String(list.length);
  $('clearHistoryBtn').hidden = !hasAny;
  $('historyFilterTrack').hidden = !hasAny;
  $('historySub').textContent = hasAny ? `共 ${list.length} 条` : '';

  const filtered = historyFilter === 'all' ? list : list.filter((h) => itemMediaType(h) === historyFilter);
  const showList = filtered.length > 0;
  $('historyEmpty').hidden = showList;
  $('historyList').hidden = !showList;

  if (!showList) {
    $('historyEmpty').querySelector('.empty-title').textContent = !hasAny
      ? '暂无记录'
      : historyFilter === 'video' ? '暂无视频' : '暂无图文';
    $('emptyGoHomeBtn').hidden = hasAny;
  }

  const box = $('historyList');
  box.innerHTML = '';
  filtered.forEach((h) => {
    const key = historyKeyOf(h);
    const srcUrl = (h.data && h.data.sourceUrl) || '';
    const tail = document.createElement('div');
    tail.className = 'history-actions';
    const mkBtn = (label, title, svg) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'history-act';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.innerHTML = svg;
      return b;
    };
    const copySvg = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
    const reparseSvg = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
    const delSvg = '<svg class="del-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';

    const copyBtn = mkBtn('copy', '复制链接', copySvg);
    copyBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!srcUrl) { showToast('这条记录没有链接', { ms: 1800 }); return; }
      try {
        await navigator.clipboard.writeText(srcUrl);
        showToast('已复制链接', { ms: 1500 });
      } catch {
        showToast('复制失败，请长按手动复制', { ms: 2200 });
      }
    });
    const reparseBtn = mkBtn('reparse', '重新解析', reparseSvg);
    reparseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!srcUrl) { showToast('这条记录没有链接', { ms: 1800 }); return; }
      inputEl.value = srcUrl;
      updateInputPlatform();
      if (!isDesktop()) go('home');
      doParse();
    });
    const del = mkBtn('del', '删除', delSvg);
    del.classList.add('history-del');
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      const targetKey = historyKeyOf(h);
      const next = loadHistory().filter((x) => historyKeyOf(x) !== targetKey);
      try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { }
      renderHistory();
      renderHomeWidgets();
    });
    tail.append(copyBtn, reparseBtn, del);

    const item = createEntryRow(h, 'history', tail);
    if (activeKey && key === activeKey) item.classList.add('active');
    item.dataset.key = key;
    box.appendChild(item);
  });
  syncDesktopEmptyState();
}

/* 历史筛选 GooeyNav（全部 / 图文 / 视频）：果冻小球切换，品牌绿药丸。
   没 WebGL2 时自动降级成普通滑动药丸。 */
var historyFilterNav = null;
function initHistoryFilterNav() {
  var track = $('historyFilterTrack');
  if (!track || historyFilterNav) return;
  if (typeof window.createGooeyNav !== 'function') return;
  historyFilterNav = window.createGooeyNav(track, {
    items: [
      { label: '全部', value: 'all' },
      { label: '图文', value: 'image' },
      { label: '视频', value: 'video' }
    ],
    initialActiveIndex: 0,
    color: '#059669',
    size: 'sm',
    frame: true,
    onChange: function (index, item) {
      historyFilter = item.value || 'all';
      renderHistory();
    }
  });
}
initHistoryFilterNav();

function setHistoryFilter(value) {
  historyFilter = value || 'all';
  if (historyFilterNav) {
    var idx = ['all', 'image', 'video'].indexOf(historyFilter);
    if (idx >= 0) historyFilterNav.setActive(idx);
  }
  renderHistory();
}

$('clearHistoryBtn').addEventListener('click', () => {
  try { localStorage.removeItem(HISTORY_KEY); } catch { }
  setHistoryFilter('all');
  // 清空历史时结果区域也一起清空
  clearCurrentResult();
  renderHomeWidgets();
  showToast('历史已清空', { ms: 2000 });
});

renderHomeWidgets();
renderHistory();
updateInputPlatform();
route();
