'use strict';
/* Super 下载前端：解析 → 展示 → 直接下载（真正的下载链接，不用分享面板）。 */

const $ = (id) => document.getElementById(id);
const inputEl = $('input'), parseBtn = $('parseBtn'), pasteBtn = $('pasteBtn'), clearBtn = $('clearBtn');
const parseMsg = $('parseMsg');
const toastEl = $('toast'), toastText = $('toastText'), toastBar = $('toastBar'), toastFill = $('toastFill');

let current = null; // 当前解析结果
let toastTimer = null;

/* ---------- 三页路由（#/ 首页、#/result 结果页、#/history 历史页） ---------- */
const views = { home: $('view-home'), result: $('view-result'), history: $('view-history') };
const tabs = { home: $('tab-home'), history: $('tab-history') };
function currentRoute() {
  const h = location.hash || '#/';
  if (h === '#/history' || h.indexOf('#/history') === 0) return 'history';
  if (h === '#/result' || h.indexOf('#/result') === 0) return 'result';
  return 'home';
}
function showView(name) {
  Object.keys(views).forEach((k) => { views[k].hidden = k !== name; });
  tabs.home.classList.toggle('active', name === 'home' || name === 'result');
  tabs.history.classList.toggle('active', name === 'history');
  window.scrollTo({ top: 0 });
}
function go(name) {
  const hash = name === 'home' ? '#/' : '#/' + name;
  if (location.hash !== hash) location.hash = hash;
  showView(name); // hash 没变时 hashchange 不触发，也要切过去
}

/* 当前结果放 sessionStorage：刷新结果页不丢结果。B 站直链带签名、有效期短，
 * 恢复时重新解析拿新直链，其他平台直接用缓存结果。 */
const CURRENT_KEY = 'super-download-current-result';
function saveCurrent(data) {
  try { sessionStorage.setItem(CURRENT_KEY, JSON.stringify(Object.assign({}, data, { savedAt: Date.now() }))); } catch {}
}
function restoreResult() {
  let raw = null;
  try { raw = sessionStorage.getItem(CURRENT_KEY); } catch {}
  if (!raw) return false;
  let data = null;
  try { data = JSON.parse(raw); } catch { return false; }
  if (!data || !data.noteId) return false;
  if (data.platform === 'bilibili' && data.sourceUrl) {
    inputEl.value = data.sourceUrl;
    doParse(); // 成功后 doParse 自己切到结果页
    return 'reparsing';
  }
  render(data);
  return true;
}
function route() {
  const name = currentRoute();
  if (name === 'result' && !current) {
    const restored = restoreResult();
    if (restored === 'reparsing') return; // 重新解析中，等它成功后切页
    if (!restored) { go('home'); return; }
  }
  if (name === 'history') renderHistory();
  showView(name);
}
window.addEventListener('hashchange', route);

function fmtSize(n) {
  if (!n && n !== 0) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

function showToast(text, opts = {}) {
  clearTimeout(toastTimer);
  toastText.textContent = text;
  toastBar.hidden = !opts.progress;
  if (opts.progress) toastFill.style.width = (opts.progress * 100).toFixed(0) + '%';
  toastEl.hidden = false;
  if (opts.ms) toastTimer = setTimeout(hideToast, opts.ms);
}
function setToastProgress(done, total, text) {
  toastText.textContent = text || `正在下载第 ${done} 张 / 共 ${total} 张`;
  toastBar.hidden = false;
  toastFill.style.width = ((done / total) * 100).toFixed(0) + '%';
  toastEl.hidden = false;
}
function hideToast() {
  clearTimeout(toastTimer);
  toastEl.hidden = true;
}

function fileUrl(item, filename) {
  return `/api/file?url=${encodeURIComponent(item.url)}&filename=${encodeURIComponent(filename)}`;
}

/**
 * 系统分享页存文件：返回 true 表示已打开分享页（用户在里面选了去向）；false 表示不支持或分享失败，走 a[download] 兜底。
 * 用户关掉分享页算已处理，不再弹下载；其他错（比如点下载后取文件太久、手势过期）回 false 走兜底。
 * 只在触屏设备上用：桌面上 a[download] 直接进下载文件夹，不用分享页。
 */
function supportsFileShare() {
  try {
    if (typeof navigator === 'undefined' || !navigator.share || !navigator.canShare) return false;
    const isTouch = 'ontouchstart' in window || (typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 0);
    if (!isTouch) return false;
    return navigator.canShare({ files: [new File([], 'test.mp4', { type: 'video/mp4' })] });
  } catch {
    return false;
  }
}

async function tryShareFile(blob, filename) {
  try {
    if (!supportsFileShare()) return false;
    const file = new File([blob], filename, { type: blob.type || '' });
    if (!navigator.canShare({ files: [file] })) return false;
    await navigator.share({ files: [file] });
    return true;
  } catch (e) {
    // AbortError = 用户关了分享页，不再弹下载；其他错回 false 走兜底。
    if (e && e.name === 'AbortError') return true;
    return false;
  }
}

/**
 * 真正下载一个文件：先经 /api/file 取回文件（能拿到真实大小、失败能拿到原因），
 * 单个文件保存时优先走系统分享页（iOS 上选“存储视频/图像”直接进相册，不用再去“文件”里找），
 * 不支持或分享失败时再用 Blob + a[download] 触发浏览器下载。批量下载不走分享页
 * （每张都弹一次分享页没法用），只走 a[download]。返回 { size, via }，via 是 share 或 download。
 */
async function downloadBlob(url, filename, opts) {
  const res = await fetch(url);
  if (!res.ok) {
    let reason = `服务器返回 ${res.status}`;
    try {
      const j = await res.json();
      if (j && j.error) reason = j.error;
    } catch { /* 文本错误时保留状态码 */ }
    throw new Error(reason);
  }
  const blob = await res.blob();
  if (!blob || blob.size === 0) throw new Error('文件是空的，下载失败');
  if (!opts || opts.share !== false) {
    if (await tryShareFile(blob, filename)) return { size: blob.size, via: 'share' };
  }
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
  return { size: blob.size, via: 'download' };
}

async function saveOne(url, filename) {
  showToast(`正在准备 ${filename}…`);
  try {
    const r = await downloadBlob(url, filename);
    showToast(r.via === 'share' ? '已分享' : `已开始下载 ${filename}（${fmtSize(r.size)}）`, { ms: 3500 });
    return { ok: true, size: r.size };
  } catch (e) {
    showToast(`下载失败：${filename}，${e.message}`, { ms: 5000 });
    return { ok: false, error: e.message };
  }
}

function extOf(url, fallback) {
  const m = String(url).match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i);
  return m ? '.' + m[1].toLowerCase() : fallback;
}

function imageFilename(img) {
  const ext = extOf(img.originalUrl || img.url, '.jpg');
  return `super-${String(img.index + 1).padStart(2, '0')}${ext}`;
}

function platformName(p) {
  return p === 'douyin' ? '抖音' : p === 'kuaishou' ? '快手' : p === 'bilibili' ? '哔哩哔哩' : p === 'weibo' ? '微博' : p === 'x' ? 'X' : '小红书';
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

function render(data) {
  current = data;
  saveCurrent(data);
  parseMsg.hidden = true;

  // 结果页顶部：状态标签 + 平台 + 大号关键数字
  $('resultPlatform').textContent = platformName(data.platform);
  const imgTotal = data.images ? data.images.length : 0;
  const origTotal = data.images ? data.images.filter((i) => i.quality === 'original').length : 0;
  const hasVideo = !!(data.video && data.video.url);
  const stat = $('resultStat');
  if (imgTotal > 0) {
    stat.hidden = false;
    $('statNum').textContent = String(imgTotal);
    // 原图计数只对小红书有意义（只有它做高清原图探测）；其他平台不显示“原图 0 张”。
    $('statLabel').textContent = `张图片${data.platform === 'xiaohongshu' ? ` · 原图 ${origTotal} 张` : ''}${hasVideo ? ' · 含视频' : ''}`;
  } else if (hasVideo) {
    stat.hidden = false;
    $('statNum').textContent = '1';
    $('statLabel').textContent = `个视频${data.video.qualityLabel ? ' · ' + data.video.qualityLabel : ''}`;
  } else {
    stat.hidden = true;
  }

  const author = $('author');
  author.innerHTML = '';
  if (data.author && data.author.avatar) {
    const img = document.createElement('img');
    img.src = data.author.avatar;
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    author.appendChild(img);
  }
  const name = document.createElement('span');
  name.textContent = (data.author && data.author.name ? data.author.name : '未知作者');
  author.appendChild(name);
  // 平台标识：微信绿小标签（文字即可，不画 logo）
  const platformTag = document.createElement('span');
  platformTag.className = 'platform-tag';
  platformTag.textContent = platformName(data.platform);
  author.appendChild(platformTag);

  $('title').textContent = data.title || '（无标题）';
  $('body').textContent = data.body || '';
  const tags = $('tags');
  tags.innerHTML = '';
  (data.tags || []).forEach((t) => {
    const s = document.createElement('span');
    s.textContent = '#' + t;
    tags.appendChild(s);
  });

  const actions = $('topActions');
  actions.innerHTML = '';
  const mkBtn = (label, cls, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn ' + cls;
    b.textContent = label;
    b.addEventListener('click', onClick);
    actions.appendChild(b);
    return b;
  };
  // 动作行统一小尺寸：全部下载 / 打包 ZIP 和其它按钮一样大，全部下载仍保留绿色；
  // 手机上只留最常用的：打包 ZIP 和下载文案 .txt 隐藏（网页端保留）。
  if (data.images && data.images.length) {
    mkBtn('全部下载', 'primary small', downloadAll);
    mkBtn('打包 ZIP', 'primary small hide-mobile', downloadZip);
  }
  if (data.coverUrl) {
    mkBtn('下载封面', 'ghost small', () => saveOne(fileUrl({ url: data.coverUrl }, 'cover' + extOf(data.coverUrl, '.jpg')), 'cover' + extOf(data.coverUrl, '.jpg')));
  }
  mkBtn('复制文案', 'ghost small', async () => {
    const text = [data.title, data.body, (data.tags || []).map((t) => '#' + t).join(' ')].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      showToast('文案已复制', { ms: 2000 });
    } catch {
      showToast('复制失败，长按文案复制', { ms: 3000 });
    }
  });
  mkBtn('下载文案 .txt', 'ghost small hide-mobile', async () => {
    const text = [data.title, data.body, (data.tags || []).map((t) => '#' + t).join(' ')].filter(Boolean).join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = '文案.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
    showToast(`已开始下载 文案.txt（${fmtSize(blob.size)}）`, { ms: 3500 });
  });

  const vb = $('videoBlock');
  // 有视频直链，或有视频提示（直链有效期 / 只有 DASH 分轨）时都显示视频区。
  // hasVideo 已在 render 顶部（结果页大号数字）声明过，这里复用。
  const showVideoBlock = hasVideo || !!data.videoNote;
  vb.hidden = !showVideoBlock;
  if (showVideoBlock) {
    const player = $('videoPlayer');
    player.style.display = hasVideo ? '' : 'none';
    if (hasVideo) {
      // 视频直连失败（比如 X 的 video.twimg.com 在国内打不开）时，走 /api/file 服务器中转再试一次。
      // 先挂 error 兜底再设 src（和图片一样的顺序），只重试一次。
      const proxySrc = `/api/file?url=${encodeURIComponent(data.video.url)}&mode=inline`;
      const proxyPoster =
        data.video.coverUrl || data.coverUrl
          ? `/api/file?url=${encodeURIComponent(data.video.coverUrl || data.coverUrl)}&mode=inline`
          : '';
      player.onerror = () => {
        if (player.src.indexOf('/api/file?url=') === -1) {
          player.src = proxySrc;
          if (proxyPoster) player.poster = proxyPoster;
        }
      };
      player.src = data.video.url;
      player.poster = data.video.coverUrl || data.coverUrl || '';
    } else {
      player.removeAttribute('src');
      player.load();
    }
    const dlBtn = $('dlVideoBtn');
    dlBtn.style.display = hasVideo ? '' : 'none';
    if (hasVideo) {
      const partNo = data.part && data.part.page > 1 ? `-p${data.part.page}` : '';
      const vName = `video${partNo}.mp4`;
      dlBtn.onclick = () => saveOne(fileUrl({ url: data.video.url }, vName), vName);
    }
    // 手机上能走系统分享页时，提示点“存储视频”直接进相册。
    $('videoShareHint').hidden = !(hasVideo && supportsFileShare());
    const audioBtn = $('dlAudioBtn');
    const audioNote = $('audioNote');
    if (data.audioUrl) {
      audioBtn.hidden = false;
      audioNote.hidden = true;
      audioBtn.onclick = () => saveOne(fileUrl({ url: data.audioUrl }, 'audio.m4a'), 'audio.m4a');
    } else {
      audioBtn.hidden = true;
      audioNote.hidden = !data.audioNote;
      audioNote.textContent = data.audioNote || '';
    }
    // B 站分 P 选择器：换分 P 就按 ?p=N 重新解析。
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
        doParse();
      };
    } else {
      partsRow.hidden = true;
    }
    // 清晰度 / 时长 / 分 P 数
    const videoMeta = $('videoMeta');
    const metaBits = [];
    if (hasVideo && data.video.qualityLabel) metaBits.push(data.video.qualityLabel);
    if (data.duration) metaBits.push(fmtDuration(data.duration));
    if (data.parts && data.parts.length > 1) metaBits.push(`${data.parts.length} 个分 P`);
    videoMeta.hidden = !metaBits.length;
    videoMeta.textContent = metaBits.join(' · ');
    // 直链有效期 / DASH 提示
    const videoNoteEl = $('videoNote');
    videoNoteEl.hidden = !data.videoNote;
    videoNoteEl.textContent = data.videoNote || '';
  }

  $('imgCount').textContent = data.images && data.images.length
    ? data.platform === 'xiaohongshu'
      ? `图片 ${data.images.length} 张（原图 ${(data.images.filter((i) => i.quality === 'original').length)} · 预览图 ${(data.images.filter((i) => i.quality !== 'original').length)}）`
      : `图片 ${data.images.length} 张`
    : '图片 0 张';
  // 原图/预览图图例只对小红书有意义；其他平台的图片就是平台原尺寸。
  $('imgLegend').hidden = data.platform !== 'xiaohongshu';
  const imageNoteEl = $('imageNote');
  imageNoteEl.hidden = !data.imageNote;
  imageNoteEl.textContent = data.imageNote || '';
  const grid = $('grid');
  grid.innerHTML = '';
  (data.images || []).forEach((img) => {
    const card = document.createElement('div');
    card.className = 'card';
    const pic = document.createElement('img');
    pic.loading = 'lazy';
    pic.referrerPolicy = 'no-referrer';
    pic.alt = `第 ${img.index + 1} 张`;
    // 先挂 error 兜底再设 src：直连失败快的时候，事件可能在监听挂上之前就触发，
    // 那样就永远走不到 /api/file 兜底，图会一直空白。
    pic.addEventListener('error', () => {
      if (pic.src !== `/api/file?url=${encodeURIComponent(img.url)}&mode=inline`) {
        pic.src = `/api/file?url=${encodeURIComponent(img.url)}&mode=inline`;
      }
    });
    pic.src = img.originalUrl || img.url;
    card.appendChild(pic);

    const meta = document.createElement('div');
    meta.className = 'meta';
    // 原图/预览图徽标只对小红书有意义；其他平台的图片就是平台原尺寸，不贴徽标。
    if (data.platform === 'xiaohongshu') {
      const badge = document.createElement('i');
      badge.className = 'badge ' + (img.quality === 'original' ? 'original' : 'preview');
      badge.textContent = img.quality === 'original' ? '原图' : '预览图';
      meta.appendChild(badge);
    }
    const size = document.createElement('span');
    size.className = 'size';
    const liveLabel = data.platform === 'douyin' ? '动图' : 'LIVE';
    size.textContent = `${img.index + 1} / ${data.images.length}` +
      (img.width && img.height ? ` · ${img.width}×${img.height}` : '') +
      (img.liveVideoUrl ? ` · ${liveLabel}` : '');
    meta.appendChild(size);
    card.appendChild(meta);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'save';
    saveBtn.textContent = '保存';
    saveBtn.addEventListener('click', () => {
      const src = img.originalUrl || img.url;
      saveOne(fileUrl({ url: src }, imageFilename(img)), imageFilename(img));
    });
    card.appendChild(saveBtn);

    if (img.liveVideoUrl) {
      const liveBtn = document.createElement('button');
      liveBtn.type = 'button';
      liveBtn.className = 'save live';
      liveBtn.textContent = data.platform === 'douyin' ? '下载动图视频' : '保存 Live 视频';
      const liveName = data.platform === 'douyin'
        ? `super-motion-${String(img.index + 1).padStart(2, '0')}.mp4`
        : `super-live-${String(img.index + 1).padStart(2, '0')}.mp4`;
      liveBtn.addEventListener('click', () => {
        saveOne(fileUrl({ url: img.liveVideoUrl }, liveName), liveName);
      });
      card.appendChild(liveBtn);
    }
    grid.appendChild(card);
  });
  // 只有一张图时通栏展示（.grid.single），多图时双列网格。
  grid.classList.toggle('single', (data.images || []).length === 1);
}

/** 全部下载：弹 toast，逐个顺序下载，下完关闭 toast。 */
async function downloadAll() {
  const imgs = (current && current.images) || [];
  if (!imgs.length) return;
  let okCount = 0;
  let failCount = 0;
  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i];
    setToastProgress(i, imgs.length, `正在下载第 ${i + 1} 张 / 共 ${imgs.length} 张`);
    const src = img.originalUrl || img.url;
    try {
      await downloadBlob(fileUrl({ url: src }, imageFilename(img)), imageFilename(img), { share: false });
      okCount++;
    } catch {
      failCount++;
    }
    setToastProgress(i + 1, imgs.length, `正在下载第 ${i + 1} 张 / 共 ${imgs.length} 张`);
    if (i < imgs.length - 1) await new Promise((r) => setTimeout(r, 600));
  }
  const msg = failCount === 0
    ? `已开始下载 ${okCount} 张`
    : `成功 ${okCount} 张，失败 ${failCount} 张，点单张“保存”重试`;
  showToast(msg, { progress: false, ms: 4000 });
}

/** 打包 ZIP：服务端打包一次下载。 */
async function downloadZip() {
  const imgs = (current && current.images) || [];
  if (!imgs.length) return;
  const files = [];
  imgs.forEach((img) => {
    files.push({ url: img.originalUrl || img.url, filename: imageFilename(img) });
    if (img.liveVideoUrl) {
      const prefix = current.platform === 'douyin' ? 'super-motion-' : 'super-live-';
      files.push({ url: img.liveVideoUrl, filename: `${prefix}${String(img.index + 1).padStart(2, '0')}.mp4` });
    }
  });
  showToast(`正在打包…`);
  try {
    const res = await fetch('/api/zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files, zipName: 'super-download.zip' }),
    });
    if (!res.ok) {
      let reason = `服务器返回 ${res.status}`;
      try {
        const j = await res.json();
        if (j && j.error) reason = j.error;
      } catch {}
      throw new Error(reason);
    }
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = 'super-download.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
    showToast(`已开始下载 super-download.zip（${fmtSize(blob.size)}）`, { ms: 3500 });
  } catch (e) {
    showToast(`打包下载失败：${e.message}`, { ms: 5000 });
  }
}

// ---------- 解析 ----------

async function doParse() {
  const value = inputEl.value.trim();
  if (!value) {
    parseMsg.hidden = false;
    parseMsg.className = 'msg';
    parseMsg.textContent = '请先粘贴链接。';
    return;
  }
  parseBtn.disabled = true;
  parseBtn.textContent = '解析中…';
  parseMsg.hidden = false;
  parseMsg.className = 'msg ok';
  parseMsg.textContent = '正在解析…';
  try {
    const res = await fetch('/api/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: value }),
    });
    const data = await res.json();
    if (!data.ok) {
      parseMsg.className = 'msg';
      parseMsg.textContent = data.error || '解析失败，请重试一次。';
      return;
    }
    render(data);
    saveHistory(data);
    go('result'); // 解析成功自动跳到结果页
  } catch (e) {
    parseMsg.className = 'msg';
    parseMsg.textContent = '网络出了点问题，请检查网络后重试一次。';
  } finally {
    parseBtn.disabled = false;
    parseBtn.textContent = '解析';
  }
}

parseBtn.addEventListener('click', doParse);
clearBtn.addEventListener('click', () => {
  inputEl.value = '';
  parseMsg.hidden = true;
  inputEl.focus();
  showToast('已清空', { ms: 1500 });
});
$('backBtn').addEventListener('click', () => {
  inputEl.value = '';
  parseMsg.hidden = true;
  go('home');
  inputEl.focus();
});
pasteBtn.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      inputEl.value = text;
      showToast('已粘贴', { ms: 1500 });
    } else {
      showToast('剪贴板是空的', { ms: 2000 });
    }
  } catch {
    showToast('浏览器不允许读取剪贴板，请手动粘贴', { ms: 3000 });
  }
});

// ---------- 历史（独立一页，点一条直接打开它的结果页） ----------

const HISTORY_KEY = 'super-download-history';
function loadHistory() {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
  } catch {
    return [];
  }
}
function saveHistory(data) {
  const list = loadHistory().filter((h) => h.noteId !== data.noteId);
  list.unshift({
    noteId: data.noteId,
    platform: data.platform,
    title: data.title || '（无标题）',
    author: (data.author && data.author.name) || '',
    time: Date.now(),
    data,
  });
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 30)));
  } catch {}
  renderHistory();
}
function renderHistory() {
  const list = loadHistory();
  $('historyEmpty').hidden = list.length > 0;
  const badge = $('historyBadge');
  badge.hidden = list.length === 0;
  badge.textContent = list.length > 99 ? '99+' : String(list.length);
  const box = $('historyList');
  box.innerHTML = '';
  list.forEach((h) => {
    const item = document.createElement('div');
    item.className = 'history-item';
    const left = document.createElement('div');
    const t = document.createElement('span');
    t.textContent = h.title;
    const s = document.createElement('small');
    s.textContent = `${platformName(h.platform)} · ${h.author} · ${new Date(h.time).toLocaleString()}`;
    left.appendChild(t);
    left.appendChild(s);
    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = '删除';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      const next = loadHistory().filter((x) => x.noteId !== h.noteId);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      renderHistory();
    });
    item.appendChild(left);
    item.appendChild(del);
    item.addEventListener('click', () => {
      // B 站直链带签名、有效期短：历史记录不直接用缓存结果，重新解析拿新直链。
      if (h.data && h.data.platform === 'bilibili' && h.data.sourceUrl) {
        inputEl.value = h.data.sourceUrl;
        doParse();
        return;
      }
      render(h.data);
      go('result');
    });
    box.appendChild(item);
  });
}
$('clearHistoryBtn').addEventListener('click', () => {
  try { localStorage.removeItem(HISTORY_KEY); } catch {}
  renderHistory();
  showToast('历史已清空', { ms: 2000 });
});
renderHistory();
route();
