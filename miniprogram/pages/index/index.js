'use strict';
/* Super 下载 · 小程序版首页：解析入口 + 最近解析预览。 */
const parse = require('../../utils/parse.js');
const store = require('../../utils/store.js');
const toast = require('../../utils/toast.js');
const history = require('../../utils/history.js');

function detectInputPlatform(text) {
  const urls = String(text || '').match(/(?:https?:\/\/|[a-z0-9-]+\.[a-z]{2,}\/)[^\s"'<>，。；！？、）】》]*/gi) || [];
  for (let i = 0; i < urls.length; i++) {
    const plat = parse.detectPlatform(urls[i]);
    if (plat && plat !== 'channels') {
      return { icon: history.platformMeta(plat).icon };
    }
  }
  return null;
}

const IndexPage = Object.assign({}, toast, {
  data: {
    input: '',
    inputPlatform: null,
    inputFocus: false,
    parsing: false,
    recentList: [],
    toast: { show: false, text: '', progress: -1 },
  },

  setInputText(value, extra) {
    this.setData(Object.assign({
      input: value,
      inputPlatform: detectInputPlatform(value),
    }, extra || {}));
  },

  onLoad() {
    this.syncRecent();
  },

  onShow() {
    this.flushPendingSave();
    if (this._navigatingResult) {
      this._navigatingResult = false;
      if (this.data.parsing) this.setData({ parsing: false });
    }
    if (!this.data.parsing) this.hideLoading();
    if (store.consumeClearInput()) this.setInputText('');
    this.syncRecent();
  },

  onHide() {
    this.flushPendingSave();
    if (this._navigatingResult) {
      this._navigatingResult = false;
      if (this.data.parsing) this.setData({ parsing: false });
    }
  },

  flushPendingSave() {
    if (!this._pendingSaveData) return;
    const data = this._pendingSaveData;
    this._pendingSaveData = null;
    history.saveHistory(data);
  },

  onUnload() {
    this.flushPendingSave();
    this.clearToastTimer();
    this.hideLoading();
  },

  syncRecent() {
    const list = history.loadHistory();
    const recent = list.slice(0, 2).map(history.mapEntryItem);
    this.setData({ recentList: recent });
    const tabBar = this.getTabBar();
    if (tabBar) tabBar.setData({ selected: 0, historyCount: list.length });
  },

  onRecentThumbError(e) {
    const idx = e.currentTarget.dataset && e.currentTarget.dataset.index;
    if (typeof idx !== 'number') return;
    this.setData({ ['recentList[' + idx + '].thumbFailed']: true });
  },

  onGoHistory() {
    wx.switchTab({ url: '/pages/history/history' });
  },

  onOpenRecent(e) {
    const idx = e.currentTarget.dataset.index;
    const item = this.data.recentList[idx];
    if (!item || !item.data) return;
    store.setCurrentResult(item.data, '', { fromHistory: true });
    wx.navigateTo({ url: '/pages/result/result' });
  },

  onInput(e) {
    this.setInputText(e.detail.value);
  },

  /* 获焦自动粘贴（学手机 H5）：输入框为空时，读剪贴板里的链接自动贴上；
     同一条链接只自动贴一次，换了新链接才再贴；读不到或没链接时静默跳过。 */
  onInputFocus() {
    if ((this.data.input || '').trim().length > 0) return;
    wx.getClipboardData({
      success: (res) => {
        const text = res.data || '';
        if (text && text !== this._lastAutoPasted && /https?:\/\//i.test(text)) {
          this._lastAutoPasted = text;
          this.setInputText(text);
        }
      },
      fail: () => { /* 静默跳过，不打扰 */ },
    });
  },

  /* 框内 ×：只清输入框本身（不碰结果、不弹提示），点完继续留在输入框，和手机 H5 一致 */
  onClearInputOnly() {
    this.setInputText('', { inputFocus: true });
  },

  onInputBlur() {
    this.setData({ inputFocus: false });
  },

  async onParse() {
    if (this.data.parsing) return;
    const value = (this.data.input || '').trim();
    if (!value) {
      this.showToast('请先粘贴链接', { ms: 2000 });
      return;
    }
    this.setData({ parsing: true });
    this.showLoading('正在解析…');
    let navigating = false;
    try {
      const out = await parse.parseWithFallback(value);
      if (!out.result.ok) {
        this.hideLoading();
        this.showToast(out.result.error || '解析失败，请重试一次', { ms: 3200 });
        return;
      }
      const data = out.result;
      store.setCurrentResult(data, out.via, { fromHistory: false });
      this._pendingSaveData = data;
      this._navigatingResult = true;
      navigating = true;
      wx.navigateTo({
        url: '/pages/result/result',
        success: () => {
          store.requestClearInput();
        },
        fail: () => {
          this._pendingSaveData = null;
          this._navigatingResult = false;
          this.hideLoading();
          this.setData({ parsing: false });
          this.showToast('打开结果页失败，请重试', { ms: 2600 });
        },
      });
    } catch (e) {
      navigating = false;
      this._pendingSaveData = null;
      this._navigatingResult = false;
      this.hideLoading();
      this.showToast('解析失败：' + (e.message || '未知错误'), { ms: 3200 });
    } finally {
      if (!navigating) {
        this._navigatingResult = false;
        this.hideLoading();
        this.setData({ parsing: false });
      }
    }
  },
});

Page(IndexPage);
