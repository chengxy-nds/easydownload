'use strict';
/**
 * GET /api/comments?aweme_id=<纯数字>&cursor=<非负整数>
 * 抖音评论分页入口（Vercel Serverless Function）：薄适配层。
 * 拉取逻辑在 core/parse-core.js 的 fetchDouyinComments（ttwid 走现有
 * 注册/缓存机制，见 api/_transport.js 的 core 单例）；本文件只做路由、
 * 入参透传与状态码：参数不对 400，接口拉不到 200 + comments_unavailable
 * （与 api/parse 的失败口径一致，前端按 ok 字段判断，不假成功）。
 * 注意：抖音可能对机房 IP 返回空 body，拉不到时如实返回原因，不编造评论。
 */
const { core } = require('./_transport');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: '仅支持 GET。' });

  // Vercel 会把 query 解析成 req.query；本地直调 handler 时可能只有 url，两处都认。
  let query = req.query || {};
  if (!query.aweme_id && req.url) {
    try {
      query = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
    } catch (e) {
      query = {};
    }
  }
  const result = await core.fetchDouyinComments(query.aweme_id, query.cursor);
  if (!result.ok && result.errorCode === 'bad_params') {
    return res.status(400).json(result);
  }
  return res.status(200).json(result);
};
