'use strict';
/* Super 下载 · 小程序版结果页：媒体置顶（视频/图片主角），作者与去重文案沉底。 */
const parse = require('../../utils/parse.js');
const copytxt = require('../../utils/copytxt.js');
const store = require('../../utils/store.js');
const toast = require('../../utils/toast.js');
const history = require('../../utils/history.js');

function fmtSize(n) {
  if (!n && n !== 0) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

function extOf(url, fallback) {
  const m = String(url || '').match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i);
  return m ? '.' + m[1].toLowerCase() : fallback;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function fmtDuration(sec) {
  const s = Number(sec) || 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(r).padStart(2, '0');
  return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
}

function videoMetaTextOf(data) {
  if (!data) return '';
  const bits = [];
  if (data.video && data.video.qualityLabel && data.video.qualityLabel !== 'HD') {
    bits.push(data.video.qualityLabel);
  }
  if (data.duration) bits.push(fmtDuration(data.duration));
  return bits.join(' · ');
}

function partNamesOf(data) {
  if (!data || !data.parts) return [];
  return data.parts.map(
    (p) => 'P' + p.page + ' · ' + (p.part || '第 ' + p.page + 'P') + '（' + fmtDuration(p.duration) + '）'
  );
}

const { PROXIED_PLATFORMS, normalizeMediaUrl } = parse;

function displayDataOf(data) {
  if (!data) return data;
  const forceProxy = !!PROXIED_PLATFORMS[data.platform];
  const d = Object.assign({}, data);
  const rawBody = typeof d.body === 'string' ? d.body : '';
  const rawTitle = typeof d.title === 'string' ? d.title : '';
  const bodyHasHtml = /<[a-z!/]/i.test(rawBody);
  const titleHasHtml = /<[a-z!/]/i.test(rawTitle);
  if (bodyHasHtml) d.body = parse.stripWeiboHtml(rawBody);
  if (titleHasHtml) {
    // 旧缓存里被 60 字截断的半截 HTML 标题直接改用清洗后的正文前缀，避免残留孤立符号
    d.title = d.body ? d.body.slice(0, 60) : parse.stripWeiboHtml(rawTitle);
  }
  if (d.video && d.video.url) {
    d.video = Object.assign({}, d.video, { url: normalizeMediaUrl(d.video.url, forceProxy) });
    if (d.video.coverUrl) d.video.coverUrl = normalizeMediaUrl(d.video.coverUrl, forceProxy);
  }
  if (d.coverUrl) d.coverUrl = normalizeMediaUrl(d.coverUrl, forceProxy);
  if (d.audioUrl) d.audioUrl = normalizeMediaUrl(d.audioUrl, forceProxy);
  if (d.author && d.author.avatar) {
    d.author = Object.assign({}, d.author, { avatar: normalizeMediaUrl(d.author.avatar, forceProxy) });
  }
  if (Array.isArray(d.images)) {
    d.images = d.images.map((img) => {
      const o = Object.assign({}, img);
      if (o.url) o.url = normalizeMediaUrl(o.url, forceProxy);
      if (o.originalUrl) o.originalUrl = normalizeMediaUrl(o.originalUrl, forceProxy);
      if (o.liveVideoUrl) o.liveVideoUrl = normalizeMediaUrl(o.liveVideoUrl, forceProxy);
      return o;
    });
  }
  return d;
}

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

const ResultPage = Object.assign({}, toast, {
  data: {
    result: null,
    platformIcon: '',
    imgCountText: '',
    origPctText: '',
    origPct: 0,
    showImages: false,
    showVideoCover: false,
    showQuality: false,
    showTitle: false,
    hasCopyText: false,
    canExpandCopy: false,
    copyExpanded: false,
    showInfoCard: false,
    hasLive: false,
    partNames: [],
    selectedPartIndex: 0,
    videoMetaText: '',
    viaNote: '',
    toast: { show: false, text: '', progress: -1 },
  },

  onLoad() {
    this._pageReady = false;
    this._firstRendered = false;
    this._pageUnloaded = false;
    const data = store.getCurrentResult();
    if (!data) {
      this._firstRendered = true;
      return;
    }
    this.renderResult(data, store.getCurrentVia(), () => {
      this._firstRendered = true;
      this.finishEntryLoading();
    });
    if (store.shouldReparseBilibili()) this.reparseBilibili(data.sourceUrl);
  },

  onReady() {
    this._pageReady = true;
    this.finishEntryLoading();
  },

  finishEntryLoading() {
    if (!this._pageReady || !this._firstRendered || this._pageUnloaded) return;
    const hide = () => {
      if (!this._pageUnloaded) this.hideLoading();
    };
    if (typeof wx !== 'undefined' && typeof wx.nextTick === 'function') {
      wx.nextTick(hide);
    } else {
      setTimeout(hide, 16);
    }
  },

  onUnload() {
    this._pageUnloaded = true;
    this.clearToastTimer();
    this.hideLoading();
  },

  renderResult(data, via, onDone) {
    const imgs = Array.isArray(data.images) ? data.images : [];
    const coverOnly = isCoverOnlyImages(data, imgs);
    const displayImgs = coverOnly ? [] : imgs;
    const originalCount = displayImgs.filter((i) => i.quality === 'original').length;
    const pm = history.platformMeta(data.platform);
    const displayResult = displayDataOf(data);
    const titleStr = String(displayResult.title || '').trim();
    const bodyStr = String(displayResult.body || '').trim();
    const hasTags = Array.isArray(data.tags) && data.tags.length > 0;
    const hasAuthor = !!(data.author && (data.author.name || data.author.avatar));
    // 快手/抖音/微博等平台的 title 是 body 前 60 字截断，避免同一段文案重复展示两次
    const showTitle = !!titleStr && (!bodyStr || (bodyStr !== titleStr && bodyStr.indexOf(titleStr) !== 0));
    const hasCopyText = showTitle || !!bodyStr || hasTags;
    const bodyLines = bodyStr ? bodyStr.split(/\r?\n/) : [];
    const canExpandCopy = bodyStr.length > 52 || bodyLines.length > 2 || hasTags;
    const isXhsImgs = data.platform === 'xiaohongshu' && displayImgs.length > 0;
    const origPct = isXhsImgs ? Math.round((originalCount / displayImgs.length) * 100) : 0;
    if (coverOnly) {
      const bestCover = (imgs[0] && (imgs[0].originalUrl || imgs[0].url)) || data.coverUrl;
      if (bestCover) displayResult.coverUrl = normalizeMediaUrl(bestCover, !!PROXIED_PLATFORMS[data.platform]);
      displayResult.images = [];
    }
    const showVideoCover = !!(displayResult.coverUrl && !displayImgs.length);

    const payload = {
      result: displayResult,
      platformIcon: pm.icon,
      imgCountText: displayImgs.length ? displayImgs.length + ' 张图片' : '',
      origPctText: isXhsImgs ? '原图 ' + originalCount + '/' + displayImgs.length : '',
      origPct,
      showImages: displayImgs.length > 0 || !!data.imageNote,
      showVideoCover,
      showQuality: isXhsImgs,
      showTitle,
      hasCopyText,
      canExpandCopy,
      copyExpanded: false,
      showInfoCard: hasAuthor || hasCopyText,
      hasLive: displayImgs.some((i) => i.liveVideoUrl),
      partNames: partNamesOf(data),
      selectedPartIndex: data.part ? data.part.page - 1 : 0,
      videoMetaText: videoMetaTextOf(data),
      viaNote: via === 'vercel' ? '已自动切换服务器解析' : '',
    };
    if (typeof onDone === 'function') {
      this.setData(payload, onDone);
    } else {
      this.setData(payload);
    }
  },

  async reparseBilibili(url) {
    try {
      const out = await parse.parseWithFallback(url);
      if (out.result && out.result.ok) {
        const data = out.result;
        store.setCurrentResult(data, out.via, { fromHistory: false });
        history.saveHistory(data);
        this.renderResult(data, out.via);
      }
    } catch (e) { }
  },

  async onPickPart(e) {
    const idx = Number((e.detail && e.detail.value) || 0) || 0;
    const data = this.data.result;
    if (!data || !data.parts || !data.parts[idx]) return;
    const part = data.parts[idx];
    const url = 'https://www.bilibili.com/video/' + data.noteId + '?p=' + part.page;
    this.setData({ selectedPartIndex: idx });
    this.showLoading('切换 P' + part.page + '…');
    try {
      const out = await parse.parseWithFallback(url);
      if (out.result && out.result.ok) {
        const next = out.result;
        store.setCurrentResult(next, out.via, { fromHistory: false });
        history.saveHistory(next);
        await new Promise((resolve) => this.renderResult(next, out.via, resolve));
      } else {
        this.showToast(out.result.error || '切换分 P 失败，请重试', { ms: 3000 });
      }
    } catch (err) {
      this.hideLoading();
      this.showToast('解析失败：' + (err.message || '未知错误'), { ms: 3000 });
    } finally {
      this.hideLoading();
    }
  },

  onBack() {
    store.requestClearInput();
    wx.switchTab({ url: '/pages/index/index' });
  },

  // ---------- 保存到相册 ----------

  ensurePhotoAuth() {
    return new Promise((resolve) => {
      wx.getSetting({
        success: (res) => {
          const auth = res.authSetting && res.authSetting['scope.writePhotosAlbum'];
          if (auth) return resolve(true);
          wx.authorize({
            scope: 'scope.writePhotosAlbum',
            success: () => resolve(true),
            fail: () => {
              wx.showModal({
                title: '需要相册权限',
                content: '保存到相册需要授权。点“去设置”打开权限，再回来点保存。',
                confirmText: '去设置',
                success: (m) => {
                  if (m.confirm) {
                    wx.openSetting({
                      success: (s) => resolve(!!(s.authSetting && s.authSetting['scope.writePhotosAlbum'])),
                      fail: () => resolve(false),
                    });
                  } else {
                    resolve(false);
                  }
                },
                fail: () => resolve(false),
              });
            },
          });
        },
        fail: () => resolve(false),
      });
    });
  },

  downloadFile(url) {
    return new Promise((resolve, reject) => {
      wx.downloadFile({
        url,
        timeout: 120000,
        success: (res) => {
          if (res.statusCode === 200 && res.tempFilePath) resolve(res.tempFilePath);
          else reject(new Error('服务器返回 ' + res.statusCode));
        },
        fail: (err) => reject(new Error((err && err.errMsg) || '下载失败')),
      });
    });
  },

  fileSize(filePath) {
    return new Promise((resolve) => {
      try {
        const fsm = wx.getFileSystemManager && wx.getFileSystemManager();
        if (fsm && typeof fsm.getFileInfo === 'function') {
          fsm.getFileInfo({
            filePath,
            success: (r) => resolve(r.size || 0),
            fail: () => resolve(0),
          });
          return;
        }
      } catch (e) { }
      if (typeof wx.getFileInfo === 'function') {
        wx.getFileInfo({
          filePath,
          success: (r) => resolve(r.size || 0),
          fail: () => resolve(0),
        });
      } else {
        resolve(0);
      }
    });
  },

  async saveToAlbum(url, filename, kind) {
    const okAuth = await this.ensurePhotoAuth();
    if (!okAuth) {
      this.showToast('没有相册权限，已取消', { ms: 2600 });
      return { ok: false, error: '没有相册权限' };
    }
    this.showLoading('正在下载…');
    try {
      const tmp = await this.downloadFile(url);
      const size = await this.fileSize(tmp);
      if (kind === 'video') {
        await new Promise((resolve, reject) => {
          wx.saveVideoToPhotosAlbum({
            filePath: tmp,
            success: resolve,
            fail: (err) => reject(new Error((err && err.errMsg) || '保存失败')),
          });
        });
      } else {
        await new Promise((resolve, reject) => {
          wx.saveImageToPhotosAlbum({
            filePath: tmp,
            success: resolve,
            fail: (err) => reject(new Error((err && err.errMsg) || '保存失败')),
          });
        });
      }
      this.hideLoading();
      this.showToast('已存相册：' + filename + (size ? '（' + fmtSize(size) + '）' : ''), { ms: 3000 });
      return { ok: true, size };
    } catch (err) {
      this.hideLoading();
      this.showToast('保存失败：' + (err.message || '未知原因'), { ms: 4000 });
      return { ok: false, error: err.message };
    } finally {
      this.hideLoading();
    }
  },

  imageFilename(img) {
    const ext = extOf(img.originalUrl || img.url, '.jpg');
    return 'super-' + pad2(img.index + 1) + ext;
  },

  async downloadTempImage(img) {
    const primary = img.originalUrl || img.url;
    try {
      return await this.downloadFile(primary);
    } catch (err) {
      if (img.originalUrl && img.url && img.url !== primary) {
        return await this.downloadFile(img.url);
      }
      throw err;
    }
  },

  onSaveImage(e) {
    const idx = e.currentTarget.dataset.index;
    const img = this.data.result.images[idx];
    this.saveToAlbum(img.originalUrl || img.url, this.imageFilename(img), 'image');
  },

  async onShareImage(e) {
    const idx = e.currentTarget.dataset.index;
    const imgs = (this.data.result && this.data.result.images) || [];
    const img = imgs[idx];
    if (!img || (!img.originalUrl && !img.url)) return;
    if (typeof wx.showShareImageMenu !== 'function') {
      this.showToast('当前微信版本过低，请点开大图长按发送', { ms: 2600 });
      return;
    }
    this.showLoading('正在准备图片…');
    try {
      const filePath = await this.downloadTempImage(img);
      this.hideLoading();
      if (this._pageUnloaded) return;
      await new Promise((resolve, reject) => {
        wx.showShareImageMenu({
          path: filePath,
          success: resolve,
          fail: reject,
        });
      });
    } catch (err) {
      this.hideLoading();
      const msg = (err && err.errMsg) || (err && err.message) || '';
      if (msg.indexOf('cancel') !== -1) return;
      this.showToast('打开转发面板失败，可点大图长按发送', { ms: 2800 });
    } finally {
      this.hideLoading();
    }
  },

  onSaveLive(e) {
    const idx = e.currentTarget.dataset.index;
    const img = this.data.result.images[idx];
    const isDouyin = this.data.result.platform === 'douyin';
    const name = isDouyin
      ? 'super-motion-' + pad2(img.index + 1) + '.mp4'
      : 'super-live-' + pad2(img.index + 1) + '.mp4';
    this.saveToAlbum(img.liveVideoUrl, name, 'video');
  },

  onSaveCover() {
    const url = this.data.result.coverUrl;
    if (!url) return;
    this.saveToAlbum(url, 'cover' + extOf(url, '.jpg'), 'image');
  },

  onSaveVideo() {
    const video = this.data.result.video;
    if (!video || !video.url) return;
    const data = this.data.result;
    const partNo = data.part && data.part.page > 1 ? '-p' + data.part.page : '';
    this.saveToAlbum(video.url, 'video' + partNo + '.mp4', 'video');
  },

  async onSaveAudio() {
    const url = this.data.result.audioUrl;
    if (!url) return;
    this.showLoading('正在下载…');
    try {
      const tmp = await this.downloadFile(url);
      const size = await this.fileSize(tmp);
      const fsm = wx.getFileSystemManager();
      const targetPath = wx.env.USER_DATA_PATH + '/audio.m4a';
      const saved = await new Promise((resolve, reject) => {
        fsm.saveFile({
          tempFilePath: tmp,
          filePath: targetPath,
          success: (r) => resolve(r.savedFilePath || targetPath),
          fail: (err) => reject(new Error((err && err.errMsg) || '保存失败')),
        });
      });
      this.hideLoading();
      this.showToast('音频已保存：audio.m4a（' + fmtSize(size) + '）', { ms: 3500 });
      return { ok: true, savedFilePath: saved, size };
    } catch (err) {
      this.hideLoading();
      this.showToast('保存失败：' + (err.message || '未知原因'), { ms: 4000 });
      return { ok: false, error: err.message };
    } finally {
      this.hideLoading();
    }
  },

  async onDownloadAll() {
    const imgs = (this.data.result && this.data.result.images) || [];
    if (!imgs.length) return;
    const okAuth = await this.ensurePhotoAuth();
    if (!okAuth) {
      this.showToast('没有相册权限，已取消', { ms: 2600 });
      return;
    }
    let okCount = 0;
    let failCount = 0;
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      this.setToastProgress(i, imgs.length, '正在保存第 ' + (i + 1) + ' / ' + imgs.length + ' 张');
      try {
        const tmp = await this.downloadFile(img.originalUrl || img.url);
        await new Promise((resolve, reject) => {
          wx.saveImageToPhotosAlbum({
            filePath: tmp,
            success: resolve,
            fail: (err) => reject(new Error((err && err.errMsg) || '保存失败')),
          });
        });
        okCount++;
      } catch (e) {
        failCount++;
      }
      this.setToastProgress(i + 1, imgs.length, '正在保存第 ' + (i + 1) + ' / ' + imgs.length + ' 张');
      if (i < imgs.length - 1) await new Promise((r) => setTimeout(r, 500));
    }
    const hasLive = imgs.some((im) => im.liveVideoUrl);
    const msg =
      failCount === 0
        ? '已存相册 ' + okCount + ' 张' + (hasLive ? '，动图/视频请单张保存' : '')
        : '成功 ' + okCount + ' 张，失败 ' + failCount + ' 张';
    this.showToast(msg, { ms: 3500 });
  },

  onToggleCopy() {
    if (!this.data.canExpandCopy) return;
    this.setData({ copyExpanded: !this.data.copyExpanded });
  },

  onCopyText() {
    const data = this.data.result;
    if (!data) return;
    const titleStr = String(data.title || '').trim();
    const bodyStr = String(data.body || '').trim();
    const includeTitle = !!titleStr && (!bodyStr || (bodyStr !== titleStr && bodyStr.indexOf(titleStr) !== 0));
    const text = [includeTitle ? titleStr : '', bodyStr, (data.tags || []).map((t) => '#' + t).join(' ')]
      .filter(Boolean)
      .join('\n');
    wx.setClipboardData({
      data: text,
      fail: () => this.showToast('复制失败，请长按文案复制', { ms: 2600 }),
    });
  },

  /** 按钮按手机规则隐藏，方法保留供按需启用。 */
  async onSaveCopyTxt() {
    const data = this.data.result;
    if (!data) return;
    this.showToast('正在准备文案…');
    try {
      const r = await copytxt.saveCopyTxt(wx, data);
      this.showToast('文案已保存：' + r.filename + '（' + fmtSize(r.size) + '）', { ms: 3500 });
      return { ok: true, filename: r.filename, size: r.size };
    } catch (err) {
      this.showToast('保存失败：' + (err.message || '未知原因'), { ms: 4000 });
      return { ok: false, error: err.message };
    }
  },

  onPreviewImage(e) {
    const idx = e.currentTarget.dataset.index;
    const imgs = this.data.result.images || [];
    // 预览优先用轻量预览图秒开，避免多 MB 原图或防盗链节点导致一直转圈；点“保存”仍下原图
    const urls = imgs.map((im) => im.url || im.originalUrl).filter(Boolean);
    const current = imgs[idx] && (imgs[idx].url || imgs[idx].originalUrl);
    if (!current) return;
    wx.previewImage({
      current,
      urls,
      fail: () => this.showToast('图片预览加载失败，可直接点保存', { ms: 2600 }),
    });
  },
});

Page(ResultPage);
