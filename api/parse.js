'use strict';
/**
 * POST /api/parse  { input: string }
 * 网页端解析入口（Vercel Serverless Function）：薄适配层。
 * 解析逻辑在 core/parse-core.js（唯一事实来源）；fetch transport、内存
 * storage 与 core 单例在 api/_transport.js（与 api/comments.js 共用），
 * 本文件只把 core 的解析函数挂到 Vercel 的 handler 上。
 * 改解析逻辑请改 core/parse-core.js，然后跑 node scripts/sync-core.js 同步。
 * 注意：小红书 / 抖音 / 快手会对机房 IP 返回 404 / 空壳页 / 反爬页，解析失败时如实返回原因，
 * 不编造内容。B 站 view 接口可能 -412（buvid3 处理，见 core）；微博先跑访客会话再调 show。
 */
const { core } = require('./_transport');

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
  // 微信视频号：免费代理优先、元宝 cookie 兜底，都只能在服务端跑
  // （cookie 不能下发客户端），共享核心只负责识别。
  if (/weixin\.qq\.com\/sph\/|channels\.weixin\.qq\.com\//i.test(input)) {
    try {
      const { parseChannels } = require('./lib/channels');
      const result = await parseChannels(input);
      return res.status(200).json(result);
    } catch (e) {
      return res.status(200).json({
        ok: false,
        errorCode: 'channels_error',
        error: '视频号解析失败，稍后再试一次。',
      });
    }
  }
  const result = await core.parseNote(input);
  if (!result.ok && (result.errorCode === 'bad_input' || result.errorCode === 'bad_link')) {
    return res.status(400).json(result);
  }
  return res.status(200).json(result);
};
