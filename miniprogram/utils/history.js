'use strict';
/**
 * 解析历史（本地存储）：首页保存、历史页读 / 删 / 清空、结果页换分 P 后更新。
 * 历史页是 tabBar 页，角标在这里统一维护（自定义 tabBar，没有 wx.setTabBarBadge，见 updateHistoryBadge）。
 */
const HISTORY_KEY = 'super-download-history';
const HISTORY_MAX = 30;

function loadHistory() {
  try {
    const list = wx.getStorageSync(HISTORY_KEY);
    return Array.isArray(list) ? list : [];
  } catch (e) {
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
    timeText: new Date().toLocaleString(),
    data,
  });
  try {
    wx.setStorageSync(HISTORY_KEY, list.slice(0, HISTORY_MAX));
  } catch (e) {
    // 存储满了就只留最近 10 条再试一次，仍失败就跳过，不打断主流程。
    try {
      wx.setStorageSync(HISTORY_KEY, list.slice(0, 10));
    } catch (e2) {
      // 忽略
    }
  }
  return loadHistory();
}

function deleteHistory(index) {
  const next = loadHistory().filter((x, i) => i !== index);
  try {
    wx.setStorageSync(HISTORY_KEY, next);
  } catch (err) {
    // 忽略
  }
  return next;
}

function clearHistory() {
  try {
    wx.removeStorageSync(HISTORY_KEY);
  } catch (err) {
    // 忽略
  }
  return [];
}

/** 历史 tab 角标：自定义 tabBar 没有 wx.setTabBarBadge，改走当前 tab 页的 getTabBar().setData。 */
function updateHistoryBadge() {
  const n = loadHistory().length;
  try {
    const pages = getCurrentPages();
    const cur = pages[pages.length - 1];
    const tabBar = cur && cur.getTabBar && cur.getTabBar();
    if (tabBar) tabBar.setData({ historyCount: n });
  } catch (e) {
    // 非 tabBar 上下文里调用时忽略
  }
}

function platformName(p) {
  return p === 'douyin'
    ? '抖音'
    : p === 'kuaishou'
      ? '快手'
      : p === 'bilibili'
        ? '哔哩哔哩'
        : p === 'weibo'
          ? '微博'
          : p === 'x'
            ? 'X'
            : '小红书';
}

module.exports = {
  HISTORY_KEY,
  HISTORY_MAX,
  loadHistory,
  saveHistory,
  deleteHistory,
  clearHistory,
  updateHistoryBadge,
  platformName,
};
