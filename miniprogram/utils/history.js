'use strict';
/**
 * 解析历史（本地存储）+ 平台视觉元数据（首页、结果页、历史页共用）。
 */
const HISTORY_KEY = 'super-download-history';
const HISTORY_MAX = 30;

const PLATFORM_META = {
  xiaohongshu: { name: '小红书', mono: '红', dot: 'pdot-xhs', monoClass: 'mono-xiaohongshu' },
  douyin: { name: '抖音', mono: '抖', dot: 'pdot-dy', monoClass: 'mono-douyin' },
  kuaishou: { name: '快手', mono: '快', dot: 'pdot-ks', monoClass: 'mono-kuaishou' },
  bilibili: { name: '哔哩哔哩', mono: 'B', dot: 'pdot-bili', monoClass: 'mono-bilibili' },
  weibo: { name: '微博', mono: '微', dot: 'pdot-wb', monoClass: 'mono-weibo' },
  twitter: { name: 'X', mono: 'X', dot: 'pdot-x', monoClass: 'mono-twitter' },
  instagram: { name: 'Instagram', mono: 'IG', dot: 'pdot-ig', monoClass: 'mono-instagram' },
  reddit: { name: 'Reddit', mono: 'R', dot: 'pdot-rd', monoClass: 'mono-reddit' },
  tiktok: { name: 'TikTok', mono: 'TT', dot: 'pdot-tt', monoClass: 'mono-tiktok' },
};

function platformMeta(p) {
  return PLATFORM_META[p] || PLATFORM_META.xiaohongshu;
}

function platformName(p) {
  return platformMeta(p).name;
}

function fmtRelativeTime(ts) {
  if (!ts) return '';
  const diff = Math.max(0, Date.now() - Number(ts));
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return min + ' 分钟前';
  const hr = Math.floor(min / 60);
  if (hr < 24) return hr + ' 小时前';
  const day = Math.floor(hr / 24);
  if (day < 7) return day + ' 天前';
  const d = new Date(ts);
  return (d.getMonth() + 1) + '/' + d.getDate();
}

function itemMediaType(h) {
  const d = h && h.data;
  if (d && d.video && d.video.url && !(d.images && d.images.length)) return 'video';
  if (d && d.noteType === 'video') return 'video';
  return 'image';
}

function loadHistory() {
  try {
    const list = wx.getStorageSync(HISTORY_KEY);
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function historyKeyOf(h) {
  return ((h && h.platform) || '') + ':' + ((h && h.noteId) || '');
}

function saveHistory(data) {
  const key = historyKeyOf(data);
  const list = loadHistory().filter((h) => historyKeyOf(h) !== key);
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
    try {
      wx.setStorageSync(HISTORY_KEY, list.slice(0, 10));
    } catch (e2) {
      // 忽略
    }
  }
  return loadHistory();
}

function deleteHistoryByKey(targetKey) {
  const next = loadHistory().filter((h) => historyKeyOf(h) !== targetKey);
  try {
    wx.setStorageSync(HISTORY_KEY, next);
  } catch (err) {
    // 忽略
  }
  return next;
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

<<<<<<< Updated upstream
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

=======
>>>>>>> Stashed changes
module.exports = {
  HISTORY_KEY,
  HISTORY_MAX,
  historyKeyOf,
  loadHistory,
  saveHistory,
  deleteHistory,
  deleteHistoryByKey,
  clearHistory,
  updateHistoryBadge,
  platformName,
  platformMeta,
  fmtRelativeTime,
  itemMediaType,
};
