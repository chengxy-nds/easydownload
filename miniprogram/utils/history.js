'use strict';
/**
 * 解析历史（本地存储）+ 平台视觉元数据（首页、结果页、历史页共用）。
 */
const HISTORY_KEY = 'super-download-history';
const HISTORY_MAX = 30;
const parse = require('./parse.js');

const PLATFORM_META = {
  xiaohongshu: { name: '小红书', mono: '红', monoClass: 'mono-xiaohongshu', icon: 'picon-1' },
  douyin: { name: '抖音', mono: '抖', monoClass: 'mono-douyin', icon: 'picon-2' },
  kuaishou: { name: '快手', mono: '快', monoClass: 'mono-kuaishou', icon: 'picon-3' },
  bilibili: { name: '哔哩哔哩', mono: 'B', monoClass: 'mono-bilibili', icon: 'picon-4' },
  weibo: { name: '微博', mono: '微', monoClass: 'mono-weibo', icon: 'picon-5' },
  x: { name: 'X', mono: 'X', monoClass: 'mono-x', icon: 'picon-6' },
  instagram: { name: 'Instagram', mono: 'IG', monoClass: 'mono-instagram', icon: 'picon-7' },
  reddit: { name: 'Reddit', mono: 'R', monoClass: 'mono-reddit', icon: 'picon-8' },
  tiktok: { name: 'TikTok', mono: 'TT', monoClass: 'mono-tiktok', icon: 'picon-9' },
  pipixia: { name: '皮皮虾', mono: '皮', monoClass: 'mono-pipixia', icon: 'picon-10' },
  toutiao: { name: '今日头条', mono: '头', monoClass: 'mono-toutiao', icon: 'picon-11' },
  jianying: { name: '剪映', mono: '剪', monoClass: 'mono-jianying', icon: 'picon-12' },
  haokan: { name: '好看视频', mono: '好', monoClass: 'mono-haokan', icon: 'picon-13' },
  weishi: { name: '微视', mono: '微', monoClass: 'mono-weishi', icon: 'picon-14' },
  zuiyou: { name: '最右', mono: '最', monoClass: 'mono-zuiyou', icon: 'picon-15' },
  pipigx: { name: '皮皮搞笑', mono: '搞', monoClass: 'mono-pipigx', icon: 'picon-16' },
  cctv: { name: '央视', mono: '央', monoClass: 'mono-cctv', icon: 'picon-17' },
  yangshipin: { name: '央视频', mono: '央', monoClass: 'mono-yangshipin', icon: 'picon-18' },
  lishipin: { name: '梨视频', mono: '梨', monoClass: 'mono-lishipin', icon: 'picon-19' },
  pindao: { name: '腾讯频道', mono: '频', monoClass: 'mono-pindao', icon: 'picon-20' },
  oasis: { name: '绿洲', mono: '洲', monoClass: 'mono-oasis', icon: 'picon-21' },
  meipai: { name: '美拍', mono: '拍', monoClass: 'mono-meipai', icon: 'picon-22' },
  peiyinxiu: { name: '配音秀', mono: '配', monoClass: 'mono-peiyinxiu', icon: 'picon-23' },
  kuaiying: { name: '快影', mono: '快', monoClass: 'mono-kuaiying', icon: 'picon-24' },
  channels: { name: '视频号', mono: '视', monoClass: 'mono-channels', icon: 'picon-25' },
  hongguo: { name: '红果短剧', mono: '果', monoClass: 'mono-hongguo', icon: 'picon-26' },
};

function platformMeta(p) {
  const key = p === 'twitter' ? 'x' : p;
  return PLATFORM_META[key] || PLATFORM_META.xiaohongshu;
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
  if (d && d.noteType === 'video') return 'video';
  if (d && d.video && d.video.url) {
    const imgs = Array.isArray(d.images) ? d.images : [];
    if (!imgs.length || (d.platform === 'xiaohongshu' && imgs.length === 1)) return 'video';
  }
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

function mapEntryItem(h) {
  const pm = platformMeta(h.platform);
  const rel = fmtRelativeTime(h.time) || h.timeText || '';
  const bits = [pm.name, h.author, rel].filter(Boolean);
  const rawTitle = h.title || '';
  const cleanTitle = /<[a-z!/]/i.test(rawTitle)
    ? parse.stripWeiboHtml((h.data && h.data.body) || rawTitle).slice(0, 60)
    : rawTitle;
  return {
    key: historyKeyOf(h),
    renderKey: historyKeyOf(h) + ':' + (h.time || ''),
    icon: pm.icon,
    thumbUrl: parse.thumbUrlOf(h.data),
    thumbFailed: false,
    title: cleanTitle || '（无标题）',
    metaText: bits.join(' · '),
    mediaType: itemMediaType(h),
    data: h.data,
  };
}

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
  mapEntryItem,
};
