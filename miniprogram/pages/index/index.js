'use strict';
/* Super 下载 · 小程序版首页：只负责解析入口，解析成功跳结果页。 */
const parse = require('../../utils/parse.js');
const store = require('../../utils/store.js');
const toast = require('../../utils/toast.js');
const history = require('../../utils/history.js');

const IndexPage = Object.assign({}, toast, {
  data: {
    input: '',
    parsing: false,
    parseMsg: '',
    parseMsgOk: false,
  },

  onLoad() {
    history.updateHistoryBadge();
  },

  onShow() {
    // 从结果页“← 重新解析”回来时，清空输入框。
    if (store.consumeClearInput()) this.setData({ input: '' });
    // 自定义 tabBar 不自己记选中态，tab 页每次显示时同步一次选中态和历史条数。
    const tabBar = this.getTabBar();
    if (tabBar) tabBar.setData({ selected: 0, historyCount: history.loadHistory().length });
  },

  onUnload() {
    this.clearToastTimer();
  },

  // ---------- 输入与解析 ----------

  onInput(e) {
    this.setData({ input: e.detail.value });
  },

  onClear() {
    this.setData({ input: '' });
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
        this.showToast('读取剪贴板失败，请手动粘贴', { ms: 3000 });
      },
    });
  },

  async onParse() {
    const value = (this.data.input || '').trim();
    if (!value) {
      this.setData({ parseMsg: '请先粘贴链接。', parseMsgOk: false });
      return;
    }
    // 解析中只看按钮上的“解析中…”（它已禁用），不再另起一行写“正在解析…”（多余，还会顶开布局）。
    this.setData({ parsing: true, parseMsg: '', parseMsgOk: true });
    try {
      const out = await parse.parseWithFallback(value);
      if (!out.result.ok) {
        this.setData({
          parseMsg: out.result.error || '解析失败，请重试一次。',
          parseMsgOk: false,
        });
        return;
      }
      const data = out.result;
      store.setCurrentResult(data, out.via);
      history.saveHistory(data);
      history.updateHistoryBadge();
      wx.navigateTo({ url: '/pages/result/result' });
    } catch (e) {
      this.setData({
        parseMsg: '解析失败：' + (e.message || '未知错误') + '，请重试一次。',
        parseMsgOk: false,
      });
    } finally {
      this.setData({ parsing: false });
    }
  },
});

Page(IndexPage);
