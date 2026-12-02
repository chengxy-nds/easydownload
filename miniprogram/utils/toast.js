'use strict';
/**
 * 提示条混入：首页、结果页共用。
 * 用法：Page(Object.assign({}, require('../../utils/toast.js'), { ... }))，
 * 并在各自 onUnload 里调 this.clearToastTimer()。
 */
module.exports = {
  showToast(text, opts) {
    opts = opts || {};
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this.setData({
      toast: { show: true, text, progress: typeof opts.progress === 'number' ? opts.progress : -1 },
    });
    if (opts.ms) {
      this._toastTimer = setTimeout(() => {
        this.setData({ toast: { show: false, text: '', progress: -1 } });
      }, opts.ms);
    }
  },

  setToastProgress(done, total, text) {
    this.setData({
      toast: {
        show: true,
        text: text || '正在保存第 ' + done + ' 张 / 共 ' + total + ' 张',
        progress: total ? Math.round((done / total) * 100) : 0,
      },
    });
  },

  hideToast() {
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this.setData({ toast: { show: false, text: '', progress: -1 } });
  },

  clearToastTimer() {
    if (this._toastTimer) {
      clearTimeout(this._toastTimer);
      this._toastTimer = null;
    }
  },
};
