'use strict';
/* Super 下载 · 小程序版首页：解析入口 + 最近解析预览。 */
const parse = require('../../utils/parse.js');
const store = require('../../utils/store.js');
const toast = require('../../utils/toast.js');
const history = require('../../utils/history.js');

const IndexPage = Object.assign({}, toast, {
  data: {
    input: '',
    parsing: false,
    recentList: [],
    toast: { show: false, text: '', progress: -1 },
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
    if (store.consumeClearInput()) this.setData({ input: '' });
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
    const recent = list.slice(0, 2).map((h) => {
      const pm = history.platformMeta(h.platform);
      const rel = history.fmtRelativeTime(h.time);
      const bits = [pm.name, h.author, rel].filter(Boolean);
      const rawTitle = h.title || '';
      const cleanTitle = /<[a-z!/]/i.test(rawTitle)
        ? parse.stripWeiboHtml((h.data && h.data.body) || rawTitle).slice(0, 60)
        : rawTitle;
      return {
        key: history.historyKeyOf(h) + ':' + (h.time || ''),
        icon: pm.icon,
        title: cleanTitle || '（无标题）',
        metaText: bits.join(' · '),
        data: h.data,
      };
    });
    this.setData({ recentList: recent });
    const tabBar = this.getTabBar();
    if (tabBar) tabBar.setData({ selected: 0, historyCount: list.length });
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
    this.setData({ input: e.detail.value });
  },

  onClear() {
    this.setData({ input: '' });
    store.clearCurrentResult();
    this.showToast('已清空', { ms: 1500 });
  },

  onPaste() {
    wx.getClipboardData({
      success: (res) => {
        if (res.data) {
          this.setData({ input: res.data });
          this.showToast('已粘贴', { ms: 1500 });
        } else {
          this.showToast('剪贴板是空的', { ms: 2000 });
        }
      },
      fail: () => {
        this.showToast('读取剪贴板失败，请手动粘贴', { ms: 2600 });
      },
    });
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
