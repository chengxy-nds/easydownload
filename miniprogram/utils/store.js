'use strict';
/**
 * 当前解析结果共享 store：首页解析成功后放进来，结果页读它。
 * 不用页面参数传大对象（解析结果含图片列表，超长参数不可靠）；
 * 结果页每次打开都重新读 store，不靠页面栈传值。
 * B 站直链带签名约 25 分钟过期，结果页打开时按同一规则重新解析（见结果页）。
 */
let current = null;
let currentVia = '';
let clearInput = false;

module.exports = {
  setCurrentResult(data, via) {
    current = data || null;
    currentVia = via || '';
  },
  getCurrentResult() {
    return current;
  },
  getCurrentVia() {
    return currentVia;
  },
  clearCurrentResult() {
    current = null;
    currentVia = '';
  },
  /** 结果页“← 重新解析”回首页时，要求首页清空输入框。 */
  requestClearInput() {
    clearInput = true;
  },
  consumeClearInput() {
    const v = clearInput;
    clearInput = false;
    return v;
  },
};
