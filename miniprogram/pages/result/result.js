'use strict';
/* Super 下载 · 小程序版结果页：只负责展示一条解析结果、下载保存。
 * 结果从 utils/store.js 读，不经页面参数传大对象。
 * B 站直链带签名约 25 分钟过期：打开结果页时重新解析拿新直链，其他平台直接用缓存结果。 */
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

/** 结果页大号数字：有图显示张数，无图显示 1 个视频（和网页版同一规则）。
 * 原图计数只对小红书有意义（只有它做高清原图探测）；其他平台的图片就是平台原尺寸，
 * 不显示“原图 0 张”（看着像解析失败）。 */
function statOf(data) {
  const imgs = (data && data.images) || [];
  const orig = imgs.filter((i) => i.quality === 'original').length;
  if (imgs.length) {
    const origPart = data.platform === 'xiaohongshu' ? ' · 原图 ' + orig + ' 张' : '';
    return {
      num: String(imgs.length),
      label: '张图片' + origPart + (data.video ? ' · 含视频' : ''),
    };
  }
  return {
    num: '1',
    label: '个视频' + (data.video && data.video.qualityLabel ? ' · ' + data.video.qualityLabel : ''),
  };
}

/** 视频清晰度 / 时长 / 分 P 数一行字（模板里不能调函数，先在 JS 里拼好）。 */
function videoMetaTextOf(data) {
  if (!data) return '';
  const bits = [];
  if (data.video && data.video.qualityLabel) bits.push(data.video.qualityLabel);
  if (data.duration) bits.push(fmtDuration(data.duration));
  if (data.parts && data.parts.length > 1) bits.push(data.parts.length + ' 个分 P');
  return bits.join(' · ');
}

/** B 站分 P 选择器的选项文字：P1 · 标题（09:28）。 */
function partNamesOf(data) {
  if (!data || !data.parts) return [];
  return data.parts.map(
    (p) => 'P' + p.page + ' · ' + (p.part || '第 ' + p.page + 'P') + '（' + fmtDuration(p.duration) + '）'
  );
}

/** X 的图片 / 视频在国内打不开（x.com、video.twimg.com、pbs.twimg.com 被墙），
 * 手机直连看不到、也下不下来；改走 Vercel 服务器中转（/api/file），手机只跟 Vercel 打交道，不用开 VPN。
 * 注意：wx.downloadFile 走中转地址时，vercel.app 也要在 downloadFile 白名单里（见 README §2）。
 * mode=inline：小程序里下载和预览都不看 Content-Disposition，inline 和 download 都能用。 */
const VERCEL_FILE_PROXY = 'https://super-download-three.vercel.app/api/file';
function proxiedMediaUrl(url) {
  return VERCEL_FILE_PROXY + '?url=' + encodeURIComponent(url) + '&mode=inline';
}

/** X 平台的结果在页面上显示 / 下载时，把媒体地址换成服务器中转地址；其他平台不动。
 * 只换显示用的副本，store / 历史里还是原始解析结果。 */
function displayDataOf(data) {
  if (!data || data.platform !== 'x') return data;
  const d = Object.assign({}, data);
  if (d.video && d.video.url) {
    d.video = Object.assign({}, d.video, { url: proxiedMediaUrl(d.video.url) });
    if (d.video.coverUrl) d.video.coverUrl = proxiedMediaUrl(d.video.coverUrl);
  }
  if (d.coverUrl) d.coverUrl = proxiedMediaUrl(d.coverUrl);
  if (d.author && d.author.avatar) d.author = Object.assign({}, d.author, { avatar: proxiedMediaUrl(d.author.avatar) });
  if (Array.isArray(d.images)) {
    d.images = d.images.map((img) => {
      const o = Object.assign({}, img);
      if (o.url) o.url = proxiedMediaUrl(o.url);
      if (o.originalUrl) o.originalUrl = proxiedMediaUrl(o.originalUrl);
      return o;
    });
  }
  return d;
}

const ResultPage = Object.assign({}, toast, {
  data: {
    result: null,
    platformText: '',
    statNum: '',
    statLabel: '',
    imgCountText: '',
    showQuality: false,
    hasLive: false,
    partNames: [],
    selectedPartIndex: 0,
    videoMetaText: '',
    viaNote: '',
    toast: { show: false, text: '', progress: -1 },
  },

  onLoad() {
    const data = store.getCurrentResult();
    if (!data) return;
    this.renderResult(data, store.getCurrentVia());
    // B 站直链带签名约 25 分钟过期：先显示缓存结果，再后台重新解析拿新直链；失败就留着缓存结果不动。
    if (data.platform === 'bilibili' && data.sourceUrl) this.reparseBilibili(data.sourceUrl);
  },

  onUnload() {
    this.clearToastTimer();
  },

  renderResult(data, via) {
    const imgs = data.images || [];
    const originalCount = imgs.filter((i) => i.quality === 'original').length;
    const stat = statOf(data);
    this.setData({
      // X 的媒体地址换成服务器中转（displayDataOf），显示和下载都走中转，不用开 VPN。
      result: displayDataOf(data),
      platformText: history.platformName(data.platform),
      statNum: stat.num,
      statLabel: stat.label,
      imgCountText: imgs.length
        ? data.platform === 'xiaohongshu'
          ? '图片 ' + imgs.length + ' 张（原图 ' + originalCount + ' · 预览图 ' + (imgs.length - originalCount) + '）'
          : '图片 ' + imgs.length + ' 张'
        : '图片 0 张',
      // 原图/预览图徽标只对小红书有意义；其他平台的图片就是平台原尺寸，不贴徽标。
      showQuality: data.platform === 'xiaohongshu',
      hasLive: imgs.some((i) => i.liveVideoUrl),
      partNames: partNamesOf(data),
      selectedPartIndex: data.part ? data.part.page - 1 : 0,
      videoMetaText: videoMetaTextOf(data),
      viaNote: via === 'vercel' ? '已改用服务器解析' : '',
    });
  },

  async reparseBilibili(url) {
    try {
      const out = await parse.parseWithFallback(url);
      if (out.result && out.result.ok) {
        const data = out.result;
        store.setCurrentResult(data, out.via);
        history.saveHistory(data);
        this.renderResult(data, out.via);
      }
    } catch (e) {
      // 重新解析失败就留着缓存结果，不打断查看。
    }
  },

  /** B 站换分 P：按 ?p=N 重新解析。 */
  async onPickPart(e) {
    const idx = Number((e.detail && e.detail.value) || 0) || 0;
    const data = this.data.result;
    if (!data || !data.parts || !data.parts[idx]) return;
    const part = data.parts[idx];
    const url = 'https://www.bilibili.com/video/' + data.noteId + '?p=' + part.page;
    this.setData({ selectedPartIndex: idx });
    try {
      const out = await parse.parseWithFallback(url);
      if (out.result && out.result.ok) {
        const next = out.result;
        store.setCurrentResult(next, out.via);
        history.saveHistory(next);
        this.renderResult(next, out.via);
      } else {
        this.showToast(out.result.error || '解析失败，请重试一次。', { ms: 3000 });
      }
    } catch (err) {
      this.showToast('解析失败：' + (err.message || '未知错误') + '，请重试一次。', { ms: 3000 });
    }
  },

  onBack() {
    store.requestClearInput();
    wx.switchTab({ url: '/pages/index/index' });
  },

  // ---------- 保存到相册 ----------

  /** 确保拿到相册授权；用户拒绝时给去设置的指引，绝不静默失败。 */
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
      wx.getFileInfo({
        filePath,
        success: (r) => resolve(r.size || 0),
        fail: () => resolve(0),
      });
    });
  },

  /** 下载一个文件并存进相册；每次保存都提示文件名和大小，失败写明原因。 */
  async saveToAlbum(url, filename, kind) {
    const okAuth = await this.ensurePhotoAuth();
    if (!okAuth) {
      this.showToast('没有相册权限，已取消', { ms: 3000 });
      return { ok: false, error: '没有相册权限' };
    }
    this.showToast('正在准备 ' + filename + '…');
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
      this.showToast('已存入相册：' + filename + (size ? '（' + fmtSize(size) + '）' : ''), { ms: 3500 });
      return { ok: true, size };
    } catch (err) {
      this.showToast('保存失败：' + filename + '，' + (err.message || '未知原因'), { ms: 5000 });
      return { ok: false, error: err.message };
    }
  },

  imageFilename(img) {
    const ext = extOf(img.originalUrl || img.url, '.jpg');
    return 'super-' + pad2(img.index + 1) + ext;
  },

  onSaveImage(e) {
    const idx = e.currentTarget.dataset.index;
    const img = this.data.result.images[idx];
    const src = img.originalUrl || img.url;
    this.saveToAlbum(src, this.imageFilename(img), 'image');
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

  /** 音频进不了相册：下载后存到小程序本地文件，并如实说明去向。 */
  async onSaveAudio() {
    const url = this.data.result.audioUrl;
    if (!url) return;
    this.showToast('正在准备 audio.m4a…');
    try {
      const tmp = await this.downloadFile(url);
      const size = await this.fileSize(tmp);
      const saved = await new Promise((resolve, reject) => {
        wx.saveFile({
          tempFilePath: tmp,
          filePath: wx.env.USER_DATA_PATH + '/audio.m4a',
          success: (r) => resolve(r.savedFilePath),
          fail: (err) => reject(new Error((err && err.errMsg) || '保存失败')),
        });
      });
      this.showToast('音频已保存：audio.m4a（' + fmtSize(size) + '），相册只存图片和视频', { ms: 4000 });
      return { ok: true, savedFilePath: saved, size };
    } catch (err) {
      this.showToast('保存失败：audio.m4a，' + (err.message || '未知原因'), { ms: 5000 });
      return { ok: false, error: err.message };
    }
  },

  /** 全部下载：只保存图片，逐张顺序存进相册，带进度提示，失败跳过并计数。 */
  async onDownloadAll() {
    const imgs = (this.data.result && this.data.result.images) || [];
    if (!imgs.length) return;
    const okAuth = await this.ensurePhotoAuth();
    if (!okAuth) {
      this.showToast('没有相册权限，已取消', { ms: 3000 });
      return;
    }
    let okCount = 0;
    let failCount = 0;
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      this.setToastProgress(i, imgs.length, '正在保存第 ' + (i + 1) + ' 张 / 共 ' + imgs.length + ' 张');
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
      this.setToastProgress(i + 1, imgs.length, '正在保存第 ' + (i + 1) + ' 张 / 共 ' + imgs.length + ' 张');
      if (i < imgs.length - 1) await new Promise((r) => setTimeout(r, 600));
    }
    const hasLive = imgs.some((im) => im.liveVideoUrl);
    const msg =
      failCount === 0
        ? '已存入相册 ' + okCount + ' 张' + (hasLive ? '；动图 / Live 请点单张' : '')
        : '成功 ' + okCount + ' 张，失败 ' + failCount + ' 张，点单张“保存”重试';
    this.showToast(msg, { ms: 4000 });
  },

  // ---------- 文案与预览 ----------

  onCopyText() {
    const data = this.data.result;
    if (!data) return;
    const text = [data.title, data.body, (data.tags || []).map((t) => '#' + t).join(' ')]
      .filter(Boolean)
      .join('\n');
    wx.setClipboardData({
      data: text,
      success: () => this.showToast('文案已复制', { ms: 2000 }),
      fail: () => this.showToast('复制失败，长按文案复制', { ms: 3000 }),
    });
  },

  /**
   * 保存文案 .txt：写到小程序本地文件后打开文档，用户在分享菜单里自行另存。
   * 按钮按手机规则隐藏（网页端保留），方法留着，需要时恢复一行 wxml 即可。
   */
  async onSaveCopyTxt() {
    const data = this.data.result;
    if (!data) return;
    this.showToast('正在准备文案…');
    try {
      const r = await copytxt.saveCopyTxt(wx, data);
      this.showToast('文案已保存：' + r.filename + '（' + fmtSize(r.size) + '），已打开文档', { ms: 4000 });
      return { ok: true, filename: r.filename, size: r.size };
    } catch (err) {
      this.showToast('保存失败：' + (err.message || '未知原因'), { ms: 5000 });
      return { ok: false, error: err.message };
    }
  },

  onPreviewImage(e) {
    const idx = e.currentTarget.dataset.index;
    const imgs = this.data.result.images || [];
    const urls = imgs.map((im) => im.originalUrl || im.url);
    if (!urls[idx]) return;
    wx.previewImage({ current: urls[idx], urls });
  },
});

Page(ResultPage);
