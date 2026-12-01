'use strict';
/* Super 下载前端：解析 → 展示 → 直接下载（真正的下载链接，不用分享面板）。 */

const $ = (id) => document.getElementById(id);
const inputEl = $('input'), parseBtn = $('parseBtn'), pasteBtn = $('pasteBtn');
const parseMsg = $('parseMsg'), resultEl = $('result');
const toastEl = $('toast'), toastText = $('toastText'), toastBar = $('toastBar'), toastFill = $('toastFill');

let current = null; // 当前解析结果
let toastTimer = null;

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
 * 真正下载一个文件：先经 /api/file 取回文件（能拿到真实大小、失败能拿到原因），
 * 再用 Blob + a[download] 触发浏览器下载。成功提示文件名和大小，失败提示原因。
 */
async function downloadBlob(url, filename) {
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
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
  return blob.size;
}

async function saveOne(url, filename) {
  showToast(`正在准备 ${filename}…`);
  try {
    const size = await downloadBlob(url, filename);
    showToast(`已开始下载 ${filename}（${fmtSize(size)}），请到“文件”App → 下载项查看`, { ms: 3500 });
    return { ok: true, size };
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
  return p === 'douyin' ? '抖音' : p === 'kuaishou' ? '快手' : p === 'bilibili' ? '哔哩哔哩' : p === 'weibo' ? '微博' : '小红书';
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
  resultEl.hidden = false;
  parseMsg.hidden = true;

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
  if (data.coverUrl) {
    mkBtn('下载封面', 'ghost', () => saveOne(fileUrl({ url: data.coverUrl }, 'cover' + extOf(data.coverUrl, '.jpg')), 'cover' + extOf(data.coverUrl, '.jpg')));
  }
  mkBtn('复制文案', 'ghost', async () => {
    const text = [data.title, data.body, (data.tags || []).map((t) => '#' + t).join(' ')].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      showToast('文案已复制', { ms: 2000 });
    } catch {
      showToast('复制失败，请手动长按文案复制', { ms: 3000 });
    }
  });
  mkBtn('下载文案 .txt', 'ghost', async () => {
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
    showToast(`已开始下载 文案.txt（${fmtSize(blob.size)}），请到“文件”App → 下载项查看`, { ms: 3500 });
  });
  if (data.images && data.images.length) {
    mkBtn('全部下载', 'primary', downloadAll);
    mkBtn('打包 ZIP', 'primary', downloadZip);
  }

  const vb = $('videoBlock');
  const hasVideo = !!(data.video && data.video.url);
  // 有视频直链，或有视频提示（直链有效期 / 只有 DASH 分轨）时都显示视频区。
  const showVideoBlock = hasVideo || !!data.videoNote;
  vb.hidden = !showVideoBlock;
  if (showVideoBlock) {
    const player = $('videoPlayer');
    player.style.display = hasVideo ? '' : 'none';
    if (hasVideo) {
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
    if (data.duration) metaBits.push(`时长 ${fmtDuration(data.duration)}`);
    if (data.parts && data.parts.length > 1) metaBits.push(`共 ${data.parts.length} 个分 P`);
    videoMeta.hidden = !metaBits.length;
    videoMeta.textContent = metaBits.join(' · ');
    // 直链有效期 / DASH 提示
    const videoNoteEl = $('videoNote');
    videoNoteEl.hidden = !data.videoNote;
    videoNoteEl.textContent = data.videoNote || '';
  }

  $('imgCount').textContent = data.images && data.images.length
    ? `图片 ${data.images.length} 张（原图 ${(data.images.filter((i) => i.quality === 'original').length)} · 预览图 ${(data.images.filter((i) => i.quality !== 'original').length)}）`
    : '图片 0 张';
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
    pic.src = img.originalUrl || img.url;
    pic.alt = `第 ${img.index + 1} 张`;
    pic.addEventListener('error', () => {
      if (pic.src !== `/api/file?url=${encodeURIComponent(img.url)}&mode=inline`) {
        pic.src = `/api/file?url=${encodeURIComponent(img.url)}&mode=inline`;
      }
    });
    card.appendChild(pic);

    const meta = document.createElement('div');
    meta.className = 'meta';
    const badge = document.createElement('i');
    badge.className = 'badge ' + (img.quality === 'original' ? 'original' : 'preview');
    badge.textContent = img.quality === 'original' ? '原图' : '预览图';
    const size = document.createElement('span');
    size.className = 'size';
    const liveLabel = data.platform === 'douyin' ? '动图' : 'LIVE';
    size.textContent = `${img.index + 1} / ${data.images.length}` +
      (img.width && img.height ? ` · ${img.width}×${img.height}` : '') +
      (img.liveVideoUrl ? ` · ${liveLabel}` : '');
    meta.appendChild(badge);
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
      await downloadBlob(fileUrl({ url: src }, imageFilename(img)), imageFilename(img));
      okCount++;
    } catch {
      failCount++;
    }
    setToastProgress(i + 1, imgs.length, `正在下载第 ${i + 1} 张 / 共 ${imgs.length} 张`);
    if (i < imgs.length - 1) await new Promise((r) => setTimeout(r, 600));
  }
  const msg = failCount === 0
    ? `下载完成：${okCount} 张全部已开始下载，请到“文件”App → 下载项查看`
    : `下载完成：成功 ${okCount} 张，失败 ${failCount} 张，失败的请点单张“保存”重试`;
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
  showToast(`正在打包 ${files.length} 个文件…`);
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
    showToast(`已开始下载 super-download.zip（${fmtSize(blob.size)}），请到“文件”App → 下载项查看`, { ms: 3500 });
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
    parseMsg.textContent = '请先粘贴小红书、抖音、快手、哔哩哔哩或微博的链接。';
    return;
  }
  parseBtn.disabled = true;
  parseBtn.textContent = '解析中…';
  parseMsg.hidden = false;
  parseMsg.className = 'msg ok';
  parseMsg.textContent = '正在解析，请稍等…';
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
    let okText;
    if (data.platform === 'bilibili') {
      okText = `解析成功：视频${data.video && data.video.qualityLabel ? ' · ' + data.video.qualityLabel : ''}${data.parts && data.parts.length > 1 ? `，共 ${data.parts.length} 个分 P` : ''}`;
    } else {
      const imgTotal = data.images ? data.images.length : 0;
      const origTotal = data.images ? data.images.filter((i) => i.quality === 'original').length : 0;
      okText = `解析成功：${imgTotal} 张图${data.video ? ' + 视频' : ''}，原图 ${origTotal} 张`;
    }
    parseMsg.textContent = okText;
    saveHistory(data);
  } catch (e) {
    parseMsg.className = 'msg';
    parseMsg.textContent = '网络出了点问题，请检查网络后重试一次。';
  } finally {
    parseBtn.disabled = false;
    parseBtn.textContent = '解析';
  }
}

parseBtn.addEventListener('click', doParse);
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
    showToast('浏览器不允许直接读取剪贴板，请手动粘贴', { ms: 3000 });
  }
});

// ---------- 历史（默认收起） ----------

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
  $('historyLabel').textContent = `解析历史 · ${list.length} 条`;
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
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      render(h.data);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    box.appendChild(item);
  });
}
$('historyToggle').addEventListener('click', () => {
  const list = $('historyList');
  const open = list.hidden;
  list.hidden = !open;
  $('historyToggle').classList.toggle('open', open);
  $('historyToggle').setAttribute('aria-expanded', String(open));
});
renderHistory();
