'use strict';
/* Super 下载 · 小程序版历史页：tabBar 第二栏，点一条进它的结果页。 */
const store = require('../../utils/store.js');
const history = require('../../utils/history.js');

Page({
  data: {
    history: [],
  },

  onShow() {
    const list = history.loadHistory().map((h) => ({
      noteId: h.noteId,
      platform: h.platform,
      platformText: history.platformName(h.platform),
      title: h.title,
      author: h.author,
      timeText: h.timeText,
      data: h.data,
    }));
    this.setData({ history: list });
    // 自定义 tabBar 不自己记选中态，tab 页每次显示时同步一次选中态和历史条数。
    const tabBar = this.getTabBar();
    if (tabBar) tabBar.setData({ selected: 1, historyCount: list.length });
  },

  onOpenHistory(e) {
    const idx = e.currentTarget.dataset.index;
    const h = this.data.history[idx];
    if (!h || !h.data) return;
    // 结果页打开时 B 站会重新解析拿新直链，这里直接把缓存结果放进 store。
    store.setCurrentResult(h.data, '');
    wx.navigateTo({ url: '/pages/result/result' });
  },

  onDeleteHistory(e) {
    const idx = e.currentTarget.dataset.index;
    const next = history.deleteHistory(idx).map((h) => ({
      noteId: h.noteId,
      platform: h.platform,
      platformText: history.platformName(h.platform),
      title: h.title,
      author: h.author,
      timeText: h.timeText,
      data: h.data,
    }));
    this.setData({ history: next });
    history.updateHistoryBadge();
  },

  onClearHistory() {
    this.setData({ history: [] });
    history.clearHistory();
    history.updateHistoryBadge();
  },
});
