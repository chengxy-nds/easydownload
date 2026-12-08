'use strict';
/**
 * POST /api/parse  { input: string }
 * 网页端解析入口（Vercel Serverless Function）：薄适配层。
 * 解析逻辑在 core/parse-core.js（唯一事实来源）；本文件只做三件事：
 * 1) 把 fetch 包成 core 要的 wx 形 request（注入约定见 core 头部）；
 * 2) 把内存 Map 包成 storage（ttwid / buvid3 缓存在进程内存里，不写文件）；
 * 3) 把 core 的解析函数挂到 Vercel 的 handler 上（路由、入参、返回体与原来一致）。
 * 改解析逻辑请改 core/parse-core.js，然后跑 node scripts/sync-core.js 同步。
 * 注意：小红书 / 抖音 / 快手会对机房 IP 返回 404 / 空壳页 / 反爬页，解析失败时如实返回原因，
 * 不编造内容。B 站 view 接口可能 -412（buvid3 处理，见 core）；微博先跑访客会话再调 show。
 */
const { createParseCore } = require('./core/parse-core');

const FETCH_TIMEOUT_MS = 15000;

/**
 * fetch → wx 形 request，返回 { statusCode, data, header, cookies, finalUrl }。
 * dataType 'json' 时先读文本再 JSON.parse（解析失败就当文本返回）；
 * responseType 'arraybuffer' 时返回 ArrayBuffer；
 * redirect 'manual' 时不跟随跳转（微博 show 看 302 用）。
 * 超时或网络失败时 reject 一个 Error（core 不区分 AbortError，只认失败）。
 */
async function fetchRequest(opts) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout || FETCH_TIMEOUT_MS);
  const headers = Object.assign({}, opts.header || {});
  let body;
  if (opts.data !== undefined && opts.data !== null) {
    body = typeof opts.data === 'string' ? opts.data : JSON.stringify(opts.data);
  }
  let res;
  try {
    res = await fetch(opts.url, {
      method: opts.method || 'GET',
      headers,
      body,
      signal: ctrl.signal,
      redirect: opts.redirect || 'follow',
    });
  } catch (e) {
    clearTimeout(timer);
    throw new Error(e && e.name === 'AbortError' ? '请求超时' : (e && e.message) || '网络请求失败');
  }
  clearTimeout(timer);
  const header = {};
  res.headers.forEach((v, k) => {
    header[k] = v;
  });
  let cookies = [];
  try {
    if (typeof res.headers.getSetCookie === 'function') {
      cookies = res.headers.getSetCookie();
    }
  } catch (e) {
    // 忽略
  }
  if (!cookies.length) {
    const sc = res.headers.get('set-cookie');
    if (sc) cookies = [sc];
  }
  const out = { statusCode: res.status, header, cookies, finalUrl: res.url || undefined };
  if (opts.responseType === 'arraybuffer') {
    out.data = await res.arrayBuffer();
  } else if (opts.dataType === 'json') {
    const t = await res.text();
    try {
      out.data = JSON.parse(t);
    } catch (e) {
      out.data = t;
    }
  } else {
    out.data = await res.text();
  }
  return out;
}

// 内存 storage：ttwid / buvid3 只放进程内存，不写文件、不持久化。
const memStore = new Map();
const storage = {
  get: (k) => (memStore.has(k) ? memStore.get(k) : null),
  set: (k, v) => {
    memStore.set(k, v);
  },
  remove: (k) => {
    memStore.delete(k);
  },
};

const core = createParseCore({ request: fetchRequest, storage, platform: 'web' });

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: '仅支持 POST。' });

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }
  const input = String((body && body.input) || '').trim();
  // 剪映模板：共享核心跑不了浏览器，服务端用真实浏览器打开分享页，
  // 让页面自己的 byted_acrawler SDK 签名后拦截 multi_get_templates 响应。
  // 懒加载浏览器模块，普通解析不付 Chromium 冷启动。
  if (/ulikecam\.com/i.test(input)) {
    try {
      const { parseJianyingTemplate } = require('./lib/jianying-browser');
      const result = await parseJianyingTemplate(input);
      return res.status(200).json(result);
    } catch (e) {
      return res.status(200).json({
        ok: false,
        errorCode: 'jianying_error',
        error: '剪映模板解析失败：' + ((e && e.message) || '未知错误') + '，请重试一次。',
      });
    }
  }
  // 央视频：视频地址要页面自己的播放器实时生成 cKey，服务端用真实浏览器
  // 打开分享页，拦截 playvinfo 响应拿 MP4 地址（与剪映浏览器通道同一路子）。
  if (/yangshipin\.cn/i.test(input)) {
    try {
      const { parseYangshipinVideo } = require('./lib/yangshipin-browser');
      const result = await parseYangshipinVideo(input);
      return res.status(200).json(result);
    } catch (e) {
      return res.status(200).json({
        ok: false,
        errorCode: 'yangshipin_error',
        error: '央视频解析失败：' + ((e && e.message) || '未知错误') + '，请重试一次。',
      });
    }
  }
  const result = await core.parseNote(input);
  if (!result.ok && (result.errorCode === 'bad_input' || result.errorCode === 'bad_link')) {
    return res.status(400).json(result);
  }
  return res.status(200).json(result);
};
