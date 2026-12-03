'use strict';
/* Super 下载 · 小程序版历史页：iOS 分段筛选（全部/图文/视频）+ 单字圆形徽章列表。 */
const store = require('../../utils/store.js');
const history = require('../../utils/history.js');
const parse = require('../../utils/parse.js');

function mapItem(h) {
  const pm = history.platformMeta(h.platform);
  const rel = history.fmtRelativeTime(h.time) || h.timeText || '';
  const bits = [pm.name, h.author, rel].filter(Boolean);
  const rawTitle = h.title || '';
  const cleanTitle = /<[a-z!/]/i.test(rawTitle)
    ? parse.stripWeiboHtml((h.data && h.data.body) || rawTitle).slice(0, 60)
    : rawTitle;
  return {
    key: history.historyKeyOf(h),
    renderKey: history.historyKeyOf(h) + ':' + (h.time || ''),
    mono: pm.mono,
    monoClass: pm.monoClass,
    title: cleanTitle || '（无标题）',
    metaText: bits.join(' · '),
    mediaType: history.itemMediaType(h),
    data: h.data,
  };
}

Page({
  data: {
    allCount: 0,
    filter: 'all',
    history: [],
  },

  onShow() {
    this.refreshList();
  },

  refreshList() {
    const raw = history.loadHistory();
    const mapped = raw.map(mapItem);
    const f = this.data.filter;
    const visible = f === 'all' ? mapped : mapped.filter((x) => x.mediaType === f);
    this.setData({ allCount: mapped.length, history: visible });
    const tabBar = this.getTabBar();
    if (tabBar) tabBar.setData({ selected: 1, historyCount: mapped.length });
  },

  onPickFilter(e) {
    const filter = (e.currentTarget.dataset && e.currentTarget.dataset.filter) || 'all';
    if (filter === this.data.filter) return;
    this.setData({ filter }, () => this.refreshList());
  },

  onGoHome() {
    wx.switchTab({ url: '/pages/index/index' });
  },

  onOpenHistory(e) {
    const idx = e.currentTarget.dataset.index;
    const h = this.data.history[idx];
    if (!h || !h.data) return;
    store.setCurrentResult(h.data, '', { fromHistory: true });
    wx.navigateTo({ url: '/pages/result/result' });
  },

  onDeleteHistory(e) {
    const targetKey = e.currentTarget.dataset.key;
    if (!targetKey) return;
    history.deleteHistoryByKey(targetKey);
    this.refreshList();
  },

  onClearHistory() {
    history.clearHistory();
    this.setData({ filter: 'all' }, () => this.refreshList());
  },
});
