'use strict';
/**
 * 当前解析结果共享 store：首页解析成功后放进来，结果页读它。
 * 区分新鲜解析与历史缓存，避免刚解析完 B 站进结果页立刻二次重解析。
 */
const BILI_STALE_MS = 20 * 60 * 1000;

let current = null;
let currentVia = '';
let currentSavedAt = 0;
let currentFromHistory = false;
let clearInput = false;

module.exports = {
  setCurrentResult(data, via, opts) {
    const o = opts || {};
    current = data || null;
    currentVia = via || '';
    currentFromHistory = !!o.fromHistory;
    currentSavedAt = typeof o.savedAt === 'number' ? o.savedAt : Date.now();
  },
  getCurrentResult() {
    return current;
  },
  getCurrentVia() {
    return currentVia;
  },
  /** 仅从历史页打开或距上次解析超过 20 分钟时，才在后台刷新 B 站直链。 */
  shouldReparseBilibili() {
    if (!current || current.platform !== 'bilibili' || !current.sourceUrl) return false;
    if (currentFromHistory) return true;
    return Date.now() - currentSavedAt > BILI_STALE_MS;
  },
  clearCurrentResult() {
    current = null;
    currentVia = '';
    currentSavedAt = 0;
    currentFromHistory = false;
  },
  requestClearInput() {
    clearInput = true;
  },
  consumeClearInput() {
    const v = clearInput;
    clearInput = false;
    return v;
  },
};
