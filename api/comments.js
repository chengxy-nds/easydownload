'use strict';
/**
 * GET /api/comments
 * 评论分页入口（Vercel Serverless Function）：薄适配层，按 platform 分发。
 * - 抖音（默认）：?aweme_id=<纯数字>&cursor=<非负整数>
 * - 红果：?platform=hongguo&series_id=<纯数字>&group_id=<series_id 或 v1_...>
 *   &scope=series|episode&cursor=<offset>
 * - 今日头条 / 皮皮虾：?platform=toutiao|pipixia&note_id=<纯数字>&cursor=<offset>
 *   楼中楼加 &replies_for=<一级评论 id>（cursor 同样是 offset）
 * - 好看视频：?platform=haokan&note_id=<vid>&cursor=<下一页 pn，0=第一页>
 * - 央视频：?platform=yangshipin&note_id=<vid>&cursor=<pageContext 游标>
 * - 腾讯频道：?platform=pindao&feed_id=<B_...X60>&guild_number=<频道号>
 *   &poster_user_id=<发帖人 id，可空>&cursor=<attchInfo 游标>
 * - B站（热门 3 条 + 楼中楼翻页）：?platform=bilibili&note_id=<BV 号>
 *   &aid=<可空，缺了服务端现换>&cursor=<楼中楼 pn>&replies_for=<一级评论 id>
 * - 微博（前 20 条）：?platform=weibo&note_id=<帖子数字 id>&cursor=<下一页，1|2>
 * - 最右（15 热评）/ 绿洲（3 精彩）/ 美拍（3 热评）：
 *   ?platform=zuiyou|oasis|meipai&note_id=<数字 id>&cursor=0
 * 拉取逻辑在 core/parse-core.js（fetch*Comments，ttwid 走现有注册/缓存机制，
 * 见 api/_transport.js 的 core 单例）；本文件只做路由、入参透传与状态码：
 * 参数不对 400，接口拉不到 200 + comments_unavailable（与 api/parse 的失败
 * 口径一致，前端按 ok 字段判断，不假成功）。cursor 是不透明值，原样回传。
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
  if (!query.platform && !query.aweme_id && !query.series_id && req.url) {
    try {
      query = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
    } catch (e) {
      query = {};
    }
  }

  let result;
  switch (query.platform) {
    case undefined:
    case '':
    case 'douyin':
      result = await core.fetchDouyinComments(query.aweme_id, query.cursor);
      break;
    case 'hongguo':
      result = await core.fetchHongguoComments(query.series_id, query.group_id, query.scope, query.cursor);
      break;
    case 'toutiao':
      result = await core.fetchToutiaoComments(query.note_id, query.cursor, query.replies_for);
      break;
    case 'pipixia':
      result = await core.fetchPipixiaComments(query.note_id, query.cursor, query.replies_for);
      break;
    case 'haokan':
      result = await core.fetchHaokanComments(query.note_id, query.cursor);
      break;
    case 'yangshipin':
      result = await core.fetchYangshipinComments(query.note_id, query.cursor);
      break;
    case 'pindao':
      result = await core.fetchPindaoComments(
        query.feed_id,
        query.guild_number,
        query.poster_user_id,
        query.cursor
      );
      break;
    case 'bilibili':
      result = await core.fetchBilibiliComments(
        query.note_id,
        query.cursor,
        query.replies_for,
        query.aid
      );
      break;
    case 'weibo':
      result = await core.fetchWeiboComments(query.note_id, query.cursor);
      break;
    case 'zuiyou':
      result = await core.fetchZuiyouComments(query.note_id, query.cursor);
      break;
    case 'oasis':
      result = await core.fetchOasisComments(query.note_id, query.cursor);
      break;
    case 'meipai':
      result = await core.fetchMeipaiComments(query.note_id, query.cursor);
      break;
    default:
      result = { ok: false, errorCode: 'bad_params', error: '评论参数不对：不支持的平台。' };
      break;
  }
  if (!result.ok && result.errorCode === 'bad_params') {
    return res.status(400).json(result);
  }
  return res.status(200).json(result);
};
