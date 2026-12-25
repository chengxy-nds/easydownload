'use strict';
/**
 * Web Serverless API + 共用核心回归单测（纯离线 Mock，不发起真实外网请求）
 * 用法：node test/test-api.js
 */
const cdn = require('../api/_cdn');
const parseHandler = require('../api/parse');
const fileHandler = require('../api/file');
const zipHandler = require('../api/zip');
const { createParseCore } = require('../core/parse-core');
const store = require('../miniprogram/utils/store');

let passes = 0;
let failures = 0;

function check(name, cond, extra) {
  if (cond) {
    passes++;
    console.log('PASS  ' + name);
  } else {
    failures++;
    console.log('FAIL  ' + name + (extra ? '  ' + extra : ''));
  }
}

function createMockRes() {
  const headers = {};
  const chunks = [];
  let statusCode = 200;
  let ended = false;
  let jsonBody = null;
  const res = {
    headersSent: false,
    setHeader(k, v) {
      // 模拟 Node http 模块对 header value 的合法字符校验（拒绝非 Latin-1 与控制符）
      const s = String(v);
      if (/[^\t\x20-\xff]/.test(s)) {
        const err = new TypeError(`Invalid character in header content ["${k}"]`);
        err.code = 'ERR_INVALID_CHAR';
        throw err;
      }
      headers[k.toLowerCase()] = s;
    },
    getHeader(k) {
      return headers[k.toLowerCase()];
    },
    status(code) {
      statusCode = code;
      return res;
    },
    json(obj) {
      res.headersSent = true;
      jsonBody = obj;
      ended = true;
      return res;
    },
    send(buf) {
      res.headersSent = true;
      chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf)));
      ended = true;
      return res;
    },
    write(buf) {
      res.headersSent = true;
      chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
      return true;
    },
    end() {
      res.headersSent = true;
      ended = true;
      return res;
    },
    once() {},
    _result() {
      return {
        statusCode,
        headers,
        jsonBody,
        body: Buffer.concat(chunks),
        ended,
      };
    },
  };
  return res;
}

function makeStreamResponse(status, bytes, hdrs) {
  const h = new Headers(hdrs || {});
  const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || '');
  let read = false;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: h,
    async arrayBuffer() {
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    },
    body: {
      getReader() {
        return {
          async read() {
            if (read) return { done: true, value: undefined };
            read = true;
            return { done: false, value: new Uint8Array(data) };
          },
        };
      },
    },
  };
}

function webpVp8lHeader(width, height) {
  const b = new Uint8Array(25);
  const ascii = (s, o) => {
    for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i);
  };
  ascii('RIFF', 0);
  ascii('WEBP', 8);
  ascii('VP8L', 12);
  b[20] = 0x2f;
  const bits = (((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)) >>> 0;
  b[21] = bits & 0xff;
  b[22] = (bits >>> 8) & 0xff;
  b[23] = (bits >>> 16) & 0xff;
  b[24] = (bits >>> 24) & 0xff;
  return b;
}

async function main() {
  console.log('--- 1. 核心回归：域名边界 / 多链挑选 / WebP VP8L / 微博访客缓存 ---');
  let genVisitorCalls = 0;
  const mem = new Map();
  const core = createParseCore({
    request: async (opts) => {
      const u = String(opts.url || '');
      if (u.indexOf('visitor/genvisitor2') !== -1) {
        genVisitorCalls++;
        return { statusCode: 200, data: 'visitor_gray_callback({"retcode":20000000,"data":{"sub":"_2AkCachedSub123","subp":"0033WrSX"}})', header: {}, cookies: [] };
      }
      if (u.indexOf('m.weibo.cn/statuses/show') !== -1) {
        return {
          statusCode: 200,
          data: JSON.stringify({
            ok: 1,
            data: {
              mid: '5155768539808352',
              raw_text: '缓存测试微博 #测试',
              user: { screen_name: '测试员', idstr: '1' },
              pics: [{ large: { url: 'https://wx1.sinaimg.cn/large/p1.jpg', geo: { width: '1000', height: '800' } } }],
            },
          }),
          header: {},
          cookies: [],
        };
      }
      throw new Error('unexpected request: ' + u);
    },
    storage: {
      get: (k) => mem.get(k),
      set: (k, v) => mem.set(k, v),
      remove: (k) => mem.delete(k),
    },
    platform: 'web',
  });

  check('isWeiboUrl 拒绝 short.cn（不因含 t.cn 误匹配）', core.isWeiboUrl('https://short.cn/abc') === false);
  check('isWeiboUrl 拒绝 test.cn', core.isWeiboUrl('https://test.cn/123') === false);
  check('isWeiboUrl 拒绝参数里带 t.cn 的抖音链接', core.isWeiboUrl('https://www.douyin.com/video/123?from=t.cn') === false);
  check('isWeiboUrl 正确识别 t.cn 短链', core.isWeiboUrl('https://t.cn/A6kXyZ') === true);
  check('detectPlatform 优先正确识别抖音而非微博', core.detectPlatform('https://www.douyin.com/video/123?from=t.cn') === 'douyin');
  check('detectPlatform 对未知域名返回 null', core.detectPlatform('https://short.cn/abc') === null);
  check('detectPlatform 识别皮皮虾短链', core.detectPlatform('https://h5.pipix.com/s/RhVZXrCD-Pc/') === 'pipixia');
  check('detectPlatform 识别皮皮虾作品长链', core.detectPlatform('https://h5.pipix.com/ppx/item/7608926756656912678?app_id=1319') === 'pipixia');
  check('isPipixiaUrl 拒绝抖音链接', core.isPipixiaUrl('https://v.douyin.com/P8U6fPHgRn8/') === false);
  check('皮皮虾长链取 item id', core.extractPipixiaItemIdFromUrl('https://h5.pipix.com/ppx/item/7608926756656912678?app_id=1319') === '7608926756656912678');
  check('皮皮虾 CDN 白名单放行 ppxvod', cdn.hostAllowed('https://v26-cdn-tos.ppxvod.com/x/test.mp4') === true);
  check('皮皮虾 CDN 白名单放行 byteimg', cdn.hostAllowed('https://p6-ppx-sign.byteimg.com/tos-cn-p-0076/x.jpeg') === true);
  check('皮皮虾 CDN Referer 是 h5.pipix.com', cdn.refererFor('https://v26-cdn-tos.ppxvod.com/x/test.mp4') === 'https://h5.pipix.com/');
  check('detectPlatform 识别今日头条短链', core.detectPlatform('https://m.toutiao.com/is/XBcQh92et8E/') === 'toutiao');
  check('detectPlatform 识别今日头条视频长链', core.detectPlatform('https://m.toutiao.com/video/7711944642048148022/') === 'toutiao');
  check('isToutiaoUrl 拒绝抖音链接', core.isToutiaoUrl('https://v.douyin.com/P8U6fPHgRn8/') === false);
  check('头条 video 长链取 gid', core.extractToutiaoGidFromUrl('https://m.toutiao.com/video/7711944642048148022/?app=news_article') === '7711944642048148022');
  check('头条 CDN 白名单放行 toutiaovod', cdn.hostAllowed('https://v5-tt.toutiaovod.com/x/test.mp4') === true);
  check('头条 CDN 白名单放行 toutiaoimg', cdn.hostAllowed('https://p3-sign.toutiaoimg.com/tos-cn-i-e874c6/x.jpeg') === true);
  check('头条 CDN Referer 是 m.toutiao.com', cdn.refererFor('https://v5-tt.toutiaovod.com/x/test.mp4') === 'https://m.toutiao.com/');

  const vp8l = core.parseImageSize(webpVp8lHeader(1920, 1080));
  check('parseImageSize 正确解析无损 WebP (VP8L) 宽高', !!vp8l && vp8l.width === 1920 && vp8l.height === 1080 && vp8l.format === 'webp', JSON.stringify(vp8l));

  const multiUrlRes = await core.parseNote('看看主页 https://example.com/intro 正文链接 https://m.weibo.cn/status/5155768539808352');
  check('多链接文案自动跳过无关域名并命中微博链接', !!multiUrlRes && multiUrlRes.ok === true && multiUrlRes.platform === 'weibo', JSON.stringify(multiUrlRes));
  const secondWb = await core.parseNote('https://m.weibo.cn/status/5155768539808352');
  check('微博访客会话复用 30 分钟缓存（连续 2 次解析只调 1 次 genvisitor2）', !!secondWb && secondWb.ok === true && genVisitorCalls === 1, 'calls=' + genVisitorCalls);

  console.log('--- 2. api/_cdn.js 白名单 / Referer / Header 编码 / 重定向防 SSRF ---');
  check('允许微博 sinaimg.cn', cdn.hostAllowed('https://wx1.sinaimg.cn/large/a.jpg') === true);
  check('允许微博 weibocdn.com', cdn.hostAllowed('https://f.video.weibocdn.com/a.mp4') === true);
  check('允许 B 站 bilivideo.com', cdn.hostAllowed('https://upos-sz-mirrorcos.bilivideo.com/a.mp4') === true);
  check('拒绝 http 非加密链接', cdn.hostAllowed('http://wx1.sinaimg.cn/large/a.jpg') === false);
  check('拒绝已清理的 zhihu.com', cdn.hostAllowed('https://www.zhihu.com/a.jpg') === false);
  check('拒绝伪造后缀域名 evil-sinaimg.cn', cdn.hostAllowed('https://evil-sinaimg.cn/a.jpg') === false);
  check('refererFor 按 hostname 判定（不被查询参数干扰）', cdn.refererFor('https://wx1.sinaimg.cn/large/a.jpg?src=douyin.com') === 'https://weibo.com/');
  check('refererFor 识别 B 站域名', cdn.refererFor('https://upos-sz.bilivideo.com/a.mp4') === 'https://www.bilibili.com/');

  const cd = cdn.contentDisposition('微博"九宫格\r\n测试.zip');
  check('contentDisposition 仅含合法 Latin-1 字符且无 CRLF', !/[^\t\x20-\xff]/.test(cd) && cd.indexOf('\r') === -1 && cd.indexOf('\n') === -1, cd);
  check('contentDisposition 保留 UTF-8 filename*', cd.indexOf("filename*=UTF-8''") !== -1, cd);

  // safeFetch 允许合法跳转、拦截非法重定向
  let hopCount = 0;
  const okRedirectRes = await cdn.safeFetch('https://wx1.sinaimg.cn/a.jpg', {
    fetchImpl: async (u) => {
      hopCount++;
      if (hopCount === 1) return makeStreamResponse(302, '', { location: 'https://wx2.sinaimg.cn/b.jpg' });
      return makeStreamResponse(200, 'img-bytes', { 'content-type': 'image/jpeg' });
    },
  });
  check('safeFetch 跟随白名单内 302 跳转成功', okRedirectRes.status === 200 && hopCount === 2);

  let ssrfBlocked = false;
  try {
    await cdn.safeFetch('https://www.douyin.com/open-redirect', {
      fetchImpl: async () => makeStreamResponse(302, '', { location: 'http://169.254.169.254/latest/meta-data/' }),
    });
  } catch (e) {
    ssrfBlocked = e && e.code === 'REDIRECT_BLOCKED';
  }
  check('safeFetch 拦截跳转到非白名单地址（防 SSRF）', ssrfBlocked);

  console.log('--- 3. api/parse.js 入口状态码校验 ---');
  {
    const res = createMockRes();
    await parseHandler({ method: 'GET' }, res);
    check('api/parse GET 返回 405', res._result().statusCode === 405);
  }
  {
    const res = createMockRes();
    await parseHandler({ method: 'POST', body: { input: '' } }, res);
    check('api/parse 空输入返回 400 bad_input', res._result().statusCode === 400 && res._result().jsonBody.errorCode === 'bad_input');
  }
  {
    const res = createMockRes();
    await parseHandler({ method: 'POST', body: { input: 'https://short.cn/abc' } }, res);
    check('api/parse 对 short.cn 返回 400 bad_link（不误路由至微博）', res._result().statusCode === 400 && res._result().jsonBody.errorCode === 'bad_link');
  }

  console.log('--- 4. api/file.js 转发、中文文件名、Range 透传、SSRF 拦截 ---');
  const origFetch = global.fetch;
  try {
    global.fetch = async (url, init) => {
      if (url.indexOf('ssrf-test') !== -1) {
        return makeStreamResponse(302, '', { location: 'https://evil.example.com/secret' });
      }
      if (init && init.headers && init.headers.Range === 'bytes=0-3') {
        return makeStreamResponse(206, Buffer.from('0123'), {
          'content-type': 'video/mp4',
          'content-length': '4',
          'content-range': 'bytes 0-3/100',
          'accept-ranges': 'bytes',
        });
      }
      return makeStreamResponse(200, Buffer.from('hello-weibo-img'), {
        'content-type': 'image/jpeg',
        'content-length': '15',
      });
    };

    const rBad = createMockRes();
    await fileHandler({ method: 'GET', query: { url: 'https://www.zhihu.com/a.jpg' } }, rBad);
    check('api/file 拒绝不在白名单的域名（400）', rBad._result().statusCode === 400);

    const rCn = createMockRes();
    await fileHandler({ method: 'GET', query: { url: 'https://wx1.sinaimg.cn/large/a.jpg', filename: '测试中文图.jpg', mode: 'download' } }, rCn);
    const rCnOut = rCn._result();
    check('api/file 支持微博域名与中文文件名不抛 ERR_INVALID_CHAR', rCnOut.statusCode === 200 && rCnOut.body.toString() === 'hello-weibo-img' && !!rCnOut.headers['content-disposition'], JSON.stringify(rCnOut.headers));

    const rRange = createMockRes();
    await fileHandler({ method: 'GET', query: { url: 'https://upos-sz.bilivideo.com/v.mp4', mode: 'inline' }, headers: { range: 'bytes=0-3' } }, rRange);
    const rRangeOut = rRange._result();
    check('api/file inline 模式支持 Range 透传并返回 206', rRangeOut.statusCode === 206 && rRangeOut.headers['content-range'] === 'bytes 0-3/100' && rRangeOut.body.toString() === '0123');

    const rSsrf = createMockRes();
    await fileHandler({ method: 'GET', query: { url: 'https://www.douyin.com/ssrf-test' } }, rSsrf);
    check('api/file 拦截开放重定向返回 400', rSsrf._result().statusCode === 400);

    console.log('--- 5. api/zip.js 微博/B站打包与中文 ZIP 名 ---');
    const rZip = createMockRes();
    await zipHandler({
      method: 'POST',
      body: {
        zipName: '微博九宫格.zip',
        files: [
          { url: 'https://wx1.sinaimg.cn/large/1.jpg', filename: 'super-01.jpg' },
          { url: 'https://i0.hdslb.com/bfs/archive/cover.jpg', filename: 'cover.jpg' },
        ],
      },
    }, rZip);
    const rZipOut = rZip._result();
    check('api/zip 成功打包微博 + B 站文件且返回有效 ZIP 魔数', rZipOut.statusCode === 200 && rZipOut.body.readUInt32LE(0) === 0x04034b50 && rZipOut.body.indexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])) !== -1);
    check('api/zip 支持中文 zipName 的 Content-Disposition', !!rZipOut.headers['content-disposition'] && rZipOut.headers['content-disposition'].indexOf("filename*=UTF-8''") !== -1);
  } finally {
    global.fetch = origFetch;
  }

  console.log('--- 6. 小程序 store.js B 站防重复解析逻辑 ---');
  store.setCurrentResult({ platform: 'bilibili', sourceUrl: 'https://www.bilibili.com/video/BV1toVL64ENg' }, 'direct', { fromHistory: false });
  check('刚解析完 B 站进结果页不触发二次重解析', store.shouldReparseBilibili() === false);
  store.setCurrentResult({ platform: 'bilibili', sourceUrl: 'https://www.bilibili.com/video/BV1toVL64ENg' }, '', { fromHistory: true });
  check('从历史记录打开 B 站触发重解析刷新直链', store.shouldReparseBilibili() === true);
  store.setCurrentResult({ platform: 'bilibili', sourceUrl: 'https://www.bilibili.com/video/BV1toVL64ENg' }, 'direct', { fromHistory: false, savedAt: Date.now() - 25 * 60 * 1000 });
  check('超过 20 分钟的 B 站缓存触发重解析', store.shouldReparseBilibili() === true);

  console.log('--- 7. 微信视频号显式不支持 + 海外 4 平台（X / Instagram / Reddit / TikTok） ---');
  check('CDN 允许 X / Instagram / Reddit / TikTok 域名',
    cdn.hostAllowed('https://pbs.twimg.com/media/a.jpg') &&
    cdn.hostAllowed('https://video.twimg.com/ext_tw_video/1/vid/720x1280/a.mp4') &&
    cdn.hostAllowed('https://scontent.cdninstagram.com/v/a.jpg') &&
    cdn.hostAllowed('https://i.redd.it/abc.png') &&
    cdn.hostAllowed('https://v.redd.it/xyz/DASH_720.mp4') &&
    cdn.hostAllowed('https://v16-webapp-prime.tiktokcdn.com/v.mp4')
  );
  check('CDN Referer 精准匹配海外四平台',
    cdn.refererFor('https://pbs.twimg.com/media/a.jpg') === 'https://x.com/' &&
    cdn.refererFor('https://scontent.cdninstagram.com/v/a.jpg') === 'https://www.instagram.com/' &&
    cdn.refererFor('https://v.redd.it/xyz/DASH_720.mp4') === 'https://www.reddit.com/' &&
    cdn.refererFor('https://v16-webapp-prime.tiktokcdn.com/v.mp4') === 'https://www.tiktok.com/'
  );

  // 红果 mock 页面（分享落地页 pageData / 播放页 JSON-LD）
  const hgSeriesId = '7690000000000000001';
  const hgShareHtml = (order) => {
    const pageData = {
      series_data: {
        title: '测试漫剧',
        play_url: 'https://v3-share.qznovel.com/abc/video/tos/preview.mp4?start=0&end=30',
        series_intro: '测试简介',
        series_cover: 'https://p9-novel-sign.byteimg.com/novel-pic/cover.webp?x-expires=1804042574',
        serial_count: 30,
        category_list: ['年代', '爽文'],
        actor_list: [],
        video_meta: { width: 1280, height: 720 },
      },
      chapter_order: order,
      chapter_ids: ['7690000000000000011', '7690000000000000012', '7690000000000000013'],
      used_chapter_id: '769000000000000001' + order,
    };
    const args = JSON.stringify(['video-animation-share_page', 'pageData', pageData])
      .replace(/"/g, '&quot;');
    return '<html><script async="" data-fn-name="r" data-fn-args="' + args + '"></script></html>';
  };
  const hgPlayerHtml = (epNum, withContent) => {
    const graph = [
      {
        '@type': 'TVSeries',
        name: '测试漫剧',
        description: '测试简介',
        image: 'https://p6-novel.byteimg.com/novel-pic/cover.jpg',
        numberOfEpisodes: 30,
        genre: ['年代'],
        episode: [1, 2, 3].map((n) => ({
          '@type': 'TVEpisode',
          episodeNumber: n,
          url: 'https://hongguoduanju.com/player/' + hgSeriesId + (n === 1 ? '' : '/v1_ep' + n + 'xxx'),
        })),
      },
      {
        '@type': 'VideoObject',
        name: '测试漫剧 第' + epNum + '集',
        thumbnailUrl: ['https://p6-novel.byteimg.com/novel-pic/cover.jpg'],
        ...(withContent
          ? {
              contentUrl: 'https://hongguoduanju.com/video/public/v1_ep1aaa/360p.mp4',
              duration: 'PT2M24S',
              width: 640,
              height: 360,
            }
          : {}),
      },
    ];
    if (epNum === 1) graph.push({ '@type': 'TVEpisode', episodeNumber: 1, name: '测试漫剧 第1集' });
    return '<html><script data-rh="true" type="application/ld+json">' +
      JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }) + '</script></html>';
  };

  // 构造离线 mock core 覆盖 X / IG / Reddit / TikTok / 视频号全流程
  const intlCore = createParseCore({
    request: async (opts) => {
      const u = String(opts.url || '');
      // X (Twitter)
      if (u.indexOf('cdn.syndication.twimg.com/tweet-result?id=1800000000000000001') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data: {
            id_str: '1800000000000000001',
            text: 'Launch day footage #Space https://t.co/xyz123',
            user: { name: 'RocketLab', screen_name: 'rocketlab', id_str: 'u1', profile_image_url_https: 'https://pbs.twimg.com/profile_images/1/a_normal.jpg' },
            mediaDetails: [
              {
                type: 'video',
                media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/1/img/cover.jpg',
                video_info: {
                  duration_millis: 45200,
                  variants: [
                    { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/a.m3u8' },
                    { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/vid/480x852/low.mp4' },
                    { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/vid/avc1/1080x1920/hd.mp4' },
                  ],
                },
              },
            ],
          },
        };
      }
      if (u.indexOf('cdn.syndication.twimg.com/tweet-result?id=1800000000000000002') !== -1) {
        return { statusCode: 404, header: {}, cookies: [], data: {} };
      }
      if (u.indexOf('api.fxtwitter.com/status/1800000000000000002') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data: {
            tweet: {
              id: '1800000000000000002',
              text: 'Photo set #Art',
              author: { name: 'Artist', screen_name: 'artist', avatar_url: 'https://pbs.twimg.com/a.jpg', id: 'u2' },
              media: {
                photos: [
                  { url: 'https://pbs.twimg.com/media/img1.jpg?format=jpg&name=large', width: 2048, height: 1536 },
                ],
              },
            },
          },
        };
      }
      // Instagram
      if (u.indexOf('instagram.com/p/CxCarousel1/embed/captioned/') !== -1) {
        const gql = {
          shortcode_media: {
            shortcode: 'CxCarousel1',
            owner: { username: 'ig_creator', full_name: 'IG Creator', profile_pic_url: 'https://scontent.cdninstagram.com/av.jpg', id: 'ig1' },
            edge_media_to_caption: { edges: [{ node: { text: 'Tokyo trip #Travel #Tokyo' } }] },
            edge_sidecar_to_children: {
              edges: [
                { node: { is_video: false, display_url: 'https://scontent.cdninstagram.com/p1.jpg', dimensions: { width: 1080, height: 1350 } } },
                { node: { is_video: true, display_url: 'https://scontent.cdninstagram.com/v2_cover.jpg', video_url: 'https://scontent.cdninstagram.com/v2.mp4', dimensions: { width: 1080, height: 1920 } } },
              ],
            },
          },
        };
        return { statusCode: 200, header: {}, cookies: [], data: '<script>window.__additionalDataLoaded("extra",{"gql_data":' + JSON.stringify(gql) + '});</script>' };
      }
      if (u.indexOf('instagram.com/reel/CxLoginWall/') !== -1) {
        return { statusCode: 200, finalUrl: 'https://www.instagram.com/accounts/login/', header: {}, cookies: [], data: '<html>LoginForm</html>' };
      }
      if (u.indexOf('instagram.com/graphql/query') !== -1) {
        return { statusCode: 401, header: {}, cookies: [], data: '{}' };
      }
      // Reddit
      if (u.indexOf('www.reddit.com/comments/rdgal1.json') !== -1) {
        return { statusCode: 403, header: {}, cookies: [], data: {} };
      }
      if (u.indexOf('old.reddit.com/comments/rdgal1.json') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data: [{
            data: {
              children: [{
                data: {
                  id: 'rdgal1',
                  title: 'Autumn Gallery',
                  author: 'photo_op',
                  subreddit: 'pics',
                  selftext: 'Shot on 35mm',
                  permalink: '/r/pics/comments/rdgal1/autumn_gallery/',
                  is_gallery: true,
                  gallery_data: { items: [{ media_id: 'm1' }, { media_id: 'm2' }] },
                  media_metadata: {
                    m1: { s: { u: 'https://i.redd.it/pic1.jpg?a=1&amp;b=2', x: 1600, y: 1200 } },
                    m2: { s: { u: 'https://i.redd.it/pic2.png', x: 1200, y: 1600 } },
                  },
                },
              }],
            },
          }],
        };
      }
      if (u.indexOf('www.reddit.com/comments/rdvid1.json') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data: [{
            data: {
              children: [{
                data: {
                  id: 'rdvid1',
                  title: 'Cat Jump',
                  author: 'catfan',
                  subreddit: 'cats',
                  permalink: '/r/cats/comments/rdvid1/cat_jump/',
                  is_video: true,
                  media: { reddit_video: { fallback_url: 'https://v.redd.it/cat99/DASH_720.mp4?source=fallback', height: 720, duration: 12, has_audio: true } },
                },
              }],
            },
          }],
        };
      }
      if (u === 'https://v.redd.it/cat99/CMAF_AUDIO_128.mp4') {
        return { statusCode: 206, header: { 'content-type': 'audio/mp4' }, data: new Uint8Array(16).buffer };
      }
      if (u.indexOf('v.redd.it/cat99/') !== -1) {
        return { statusCode: 403, header: {}, data: new Uint8Array(0).buffer };
      }
      // TikTok
      if (u.indexOf('vm.tiktok.com/ZMshort1/') !== -1) {
        const uni = {
          __DEFAULT_SCOPE__: {
            'webapp.video-detail': {
              itemInfo: {
                itemStruct: {
                  id: '7390000000000000001',
                  desc: 'Street food #Bangkok #Food',
                  author: { nickname: 'Foodie', uniqueId: 'foodie', id: 'tt1', avatarLarger: 'https://p16.tiktokcdn.com/av.jpg' },
                  video: { playAddr: 'https://v16-webapp-prime.tiktokcdn.com/v.mp4', originCover: 'https://p16.tiktokcdn.com/cover.jpg', duration: 28, height: 1080 },
                  music: { playUrl: 'https://sf16.muscdn.com/bgm.mp3' },
                },
              },
            },
          },
        };
        return {
          statusCode: 200,
          finalUrl: 'https://www.tiktok.com/@foodie/video/7390000000000000001',
          header: {},
          cookies: [],
          data: '<html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">' + JSON.stringify(uni) + '</script></html>',
        };
      }
      // 红果短剧/漫剧
      if (u.indexOf('novelquickapp.com/s/HGCOMIC1') !== -1) {
        return {
          statusCode: 200, header: {}, cookies: [],
          finalUrl: 'https://novelquickapp.com/hongguo/ug/pages/video-animation-share?video_id=' + hgSeriesId + '&vid=7690000000000000011',
          data: hgShareHtml(1),
        };
      }
      if (u.indexOf('novelquickapp.com/s/HGCOMIC3') !== -1) {
        return {
          statusCode: 200, header: {}, cookies: [],
          finalUrl: 'https://novelquickapp.com/hongguo/ug/pages/video-list-share-ssr?video_series_id=' + hgSeriesId + '&vid=7690000000000000013',
          data: hgShareHtml(3),
        };
      }
      if (u === 'https://hongguoduanju.com/player/' + hgSeriesId) {
        return { statusCode: 200, header: {}, cookies: [], data: hgPlayerHtml(1, true) };
      }
      if (u === 'https://hongguoduanju.com/player/' + hgSeriesId + '/v1_ep2xxx') {
        return { statusCode: 200, header: {}, cookies: [], data: hgPlayerHtml(2, false) };
      }
      if (u === 'https://hongguoduanju.com/player/' + hgSeriesId + '/v1_ep9zzz') {
        return { statusCode: 200, header: {}, cookies: [], data: hgPlayerHtml(9, false) };
      }
      if (u === 'https://hongguoduanju.com/player/7699999999999999999') {
        return { statusCode: 200, header: {}, cookies: [], data: '<html><body>not found</body></html>' };
      }
      if (u.indexOf('hongguoduanju.com/detail?series_id=' + hgSeriesId) !== -1) {
        return { statusCode: 200, header: {}, cookies: [], data: hgPlayerHtml(1, false) };
      }
      if (u.indexOf('hongguoduanju.com/video/public/v1_ep2xxx/360p.mp4') !== -1 ||
          u.indexOf('hongguoduanju.com/video/public/v1_ep3xxx/360p.mp4') !== -1) {
        return { statusCode: 206, header: { 'content-type': 'video/mp4' }, data: new Uint8Array(1024).buffer };
      }
      if (u.indexOf('hongguoduanju.com/video/public/v1_ep9zzz/360p.mp4') !== -1) {
        return { statusCode: 404, header: {}, data: new Uint8Array(0).buffer };
      }
      if (u.indexOf('hongguoduanju.com/api/pc/comments') !== -1) {
        const offset = Number((u.match(/[?&]offset=(\d+)/) || [])[1] || 0);
        const item = (n) => ({
          create_time: '1791394502', digg_count: String(100 + n), reply_count: '3',
          id: '769000000000000010' + n, content: '评论' + n,
          user_name: '用户' + n, user_avatar: 'http://p3-reading-sign.fqnovelpic.com/a' + n + '.jpeg',
        });
        return {
          statusCode: 200, header: {}, cookies: [],
          data: {
            isSuccess: true,
            data: offset === 0
              ? { total_count: '42', has_more: true, next_offset: 20, items: [item(1), item(2)] }
              : { total_count: '42', has_more: false, next_offset: 40, items: [item(3)] },
          },
        };
      }
      throw new Error('unexpected intl mock url: ' + u);
    },
    platform: 'web',
  });

  // 微信视频号校验（服务端解析：免费代理优先、元宝 cookie 兜底）
  check('detectPlatform 识别微信视频号域名', intlCore.detectPlatform('https://channels.weixin.qq.com/platform/post/123') === 'channels');
  check('detectPlatform 识别视频号分享短链 sph', intlCore.detectPlatform('https://weixin.qq.com/sph/ADEJYAlc7w') === 'channels');
  check('detectPlatform 不误伤公众号 mp.weixin.qq.com', intlCore.detectPlatform('https://mp.weixin.qq.com/s/abc123') !== 'channels');
  const chRes = await intlCore.parseNote('https://weixin.qq.com/sph/ADEJYAlc7w');
  check('共享核心对视频号返回 channels_needs_server（小程序走 Vercel 兜底）', chRes.ok === false && chRes.errorCode === 'channels_needs_server', JSON.stringify(chRes));
  {
    // api/parse 拦截视频号并走代理（stub 全局 fetch，不发真实请求）
    const realFetch = global.fetch;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.indexOf('api.aiys.net') !== -1) {
        return {
          ok: true, status: 200,
          headers: { get: () => null },
          json: async () => ({ code: 200, msg: '解析成功', data: {
            title: '标题文案', desc: '标题文案', cover: 'https://finder.video.qq.com/251/20304/stodownload?encfilekey=c',
            url: 'https://finder.video.qq.com/251/20302/stodownload?encfilekey=v', quality: '高清', duration: 30, size: 12345678,
            author: { name: '作者', id: '', avatar: 'https://wx.qlogo.cn/finderhead/x' }, images: [],
          } }),
        };
      }
      // probeEncrypted 的 Range 探测
      return { ok: true, status: 206, headers: { get: (k) => (k === 'x-encflag' ? '0' : null) }, body: null };
    };
    try {
      const rCh = createMockRes();
      await parseHandler({ method: 'POST', body: { input: 'https://weixin.qq.com/sph/ADEJYAlc7w' } }, rCh);
      const jb = rCh._result().jsonBody;
      check('api/parse 视频号代理解析成功', rCh._result().statusCode === 200 && jb.ok === true && jb.platform === 'channels' && jb.video.url.indexOf('finder.video.qq.com') !== -1 && jb.author.name === '作者', JSON.stringify(jb));
      check('视频号结果带文件大小 video.size（前端显示大小+下载进度用）', jb.video.size === 12345678, JSON.stringify(jb.video));
    } finally {
      global.fetch = realFetch;
    }
  }
  {
    // channels 模块：代理失败 -> 元宝兜底；加密 -> channels-file 解密代理地址；无 cookie 降级报错
    const { parseChannels } = require('../api/lib/channels');
    const jsonRes = (obj, status) => ({ ok: (status || 200) < 300, status: status || 200, headers: { get: () => null }, json: async () => obj });
    const yuanbaoFetch = (feedInfo) => async (url, opts) => {
      const u = String(url);
      if (u.indexOf('api.aiys.net') !== -1) return jsonRes({ code: 500, msg: '挂了' }, 500);
      if (u.indexOf('yuanbao.tencent.com') !== -1) {
        check('元宝兜底带 env cookie 且 body 含 type/scene', !!(opts && opts.headers && opts.headers.Cookie === 'hy_user=x; hy_token=y') && JSON.parse(opts.body).type === 'video_channel_url' && JSON.parse(opts.body).scene === 1);
        return jsonRes({ data: { playable_url: 'https://channels.weixin.qq.com/finder-preview/pages/feed?token=tok123&eid=eid456', wx_export_id: 'eid456' } });
      }
      if (u.indexOf('get_feed_info') !== -1) {
        const b = JSON.parse(opts.body);
        check('get_feed_info 带 generalToken+exportId', b.baseReq.generalToken === 'tok123' && b.exportId === 'eid456');
        return jsonRes({ data: { feedInfo } });
      }
      throw new Error('unexpected channels mock url: ' + u);
    };
    const plain = await parseChannels('https://weixin.qq.com/sph/ADEJYAlc7w', {
      fetchImpl: yuanbaoFetch({ videoUrl: 'https://finder.video.qq.com/251/20302/stodownload?encfilekey=v&token=t', decodeKey: 0, description: '兜底文案', nickname: '兜底作者' }),
      env: { YUANBAO_COOKIE: 'hy_user=x; hy_token=y' },
    });
    check('代理失败走元宝兜底拿到直链', plain.ok === true && plain.video.url.indexOf('encfilekey=v') !== -1 && plain.author.name === '兜底作者', JSON.stringify(plain));
    const enc = await parseChannels('https://weixin.qq.com/sph/ADEJYAlc7w', {
      fetchImpl: yuanbaoFetch({ videoUrl: 'https://finder.video.qq.com/251/20302/stodownload?encfilekey=v', decodeKey: 1233185028, description: '加密文案' }),
      env: { YUANBAO_COOKIE: 'hy_user=x; hy_token=y' },
    });
    check('加密视频改写成 channels-file 解密代理', enc.ok === true && enc.video.url.indexOf('/api/channels-file?url=') !== -1 && enc.video.url.indexOf('dk=1233185028') !== -1, JSON.stringify(enc));
    const noCookie = await parseChannels('https://weixin.qq.com/sph/ADEJYAlc7w', {
      fetchImpl: async () => jsonRes({ code: 500 }, 500),
      env: {},
    });
    check('代理挂且无 cookie 时如实报错不编造', noCookie.ok === false && noCookie.errorCode === 'channels_error', JSON.stringify(noCookie));
    const encNoCookie = await parseChannels('https://weixin.qq.com/sph/ADEJYAlc7w', {
      fetchImpl: async (url) => {
        if (String(url).indexOf('api.aiys.net') !== -1) {
          return jsonRes({ code: 200, data: { desc: 'x', url: 'https://finder.video.qq.com/251/20302/stodownload?encfilekey=v', author: {}, images: [] } });
        }
        return { ok: true, status: 206, headers: { get: (k) => (k === 'x-encflag' ? '1' : null) }, body: null };
      },
      env: {},
    });
    check('代理返回加密视频且无 cookie 时明确提示解不开', encNoCookie.ok === false && encNoCookie.errorCode === 'channels_encrypted', JSON.stringify(encNoCookie));
  }
  {
    // ISAAC64 回归向量 + channels-file 解密往返
    const cf = require('../api/channels-file')._internals;
    const ks = cf.isaacKeystream(1233185028, 131072);
    check('ISAAC64 密钥流命中公开回归向量', ks.slice(0, 64).toString('hex') === '59cd728cbf3e0f6c525f36b3079a51cd606cd7f9af2b30dccf6decbccc7563fa14ffc4254d415520fc6bf0c68bb14b086b34d0cab535aa463c05a027ba8e7770');
    const plainBuf = Buffer.alloc(200000, 7);
    plainBuf.write('ftypisom', 4, 'ascii');
    const cipher = Buffer.from(plainBuf);
    cf.decryptChunk(cipher, ks, 0); // XOR 自反：明文加密
    check('加密后文件头不再是 ftyp', cipher.slice(4, 12).toString('ascii') !== 'ftypisom');
    const rCf = createMockRes();
    await cf.handle(
      { method: 'GET', query: { url: 'https://finder.video.qq.com/251/20302/stodownload?encfilekey=v', dk: '1233185028', mode: 'inline' }, headers: {} },
      rCf,
      { fetchImpl: async () => ({
          ok: true, status: 200,
          headers: { get: (k) => (k === 'content-length' ? String(cipher.length) : null) },
          body: { getReader: () => { let sent = false; return { read: async () => { if (sent) return { done: true }; sent = true; return { done: false, value: new Uint8Array(cipher) }; } }; } },
        }) }
    );
    const outBuf = rCf._result().body;
    check('channels-file 解密还原明文（含 128KiB 后原样透传）', outBuf.equals(plainBuf), 'len=' + outBuf.length);
    const rBad = createMockRes();
    await cf.handle({ method: 'GET', query: { url: 'https://evil.example.com/x.mp4', dk: '1' }, headers: {} }, rBad, { fetchImpl: async () => { throw new Error('should not fetch'); } });
    check('channels-file 拒绝非 finder 域名', rBad._result().statusCode === 400);
  }

  // 红果短剧/漫剧校验（第 1 集全长 / 试看标注 / 评论翻页）
  check('detectPlatform 识别红果分享链接', intlCore.detectPlatform('https://novelquickapp.com/s/UAhHES30dGE/') === 'hongguo');
  check('detectPlatform 识别红果播放页', intlCore.detectPlatform('https://hongguoduanju.com/player/7707574881889553432') === 'hongguo');
  check('detectPlatform 识别红果详情页', intlCore.detectPlatform('https://hongguoduanju.com/detail?series_id=7707574881889553432') === 'hongguo');
  {
    const hgShare1 = await intlCore.parseNote('https://novelquickapp.com/s/HGCOMIC1/');
    check('红果分享第 1 集给全长 360p', hgShare1.ok === true && hgShare1.platform === 'hongguo' &&
      hgShare1.hongguo.kind === 'full' && hgShare1.video.url === 'https://hongguoduanju.com/video/public/v1_ep1aaa/360p.mp4' &&
      hgShare1.duration === 144 && hgShare1.hongguo.episodeCount === 30 &&
      hgShare1.videoNote.indexOf('第 1 集全长') !== -1, JSON.stringify(hgShare1));
    const hgShare3 = await intlCore.parseNote('https://novelquickapp.com/s/HGCOMIC3/');
    check('红果分享第 3 集只给 30 秒试看且标注清楚', hgShare3.ok === true &&
      hgShare3.hongguo.kind === 'preview30' && hgShare3.hongguo.episode === 3 &&
      hgShare3.video.url.indexOf('v3-share.qznovel.com') !== -1 &&
      hgShare3.video.previewUrl === 'https://hongguoduanju.com/video/public/v1_ep3xxx/360p.mp4' &&
      hgShare3.video.qualityLabel === '30 秒试看' &&
      hgShare3.videoNote.indexOf('不是全集') !== -1, JSON.stringify(hgShare3));
    const hgEp2 = await intlCore.parseNote('https://hongguoduanju.com/player/' + hgSeriesId + '/v1_ep2xxx');
    check('红果播放页第 2 集给 10 秒试看且标注清楚', hgEp2.ok === true &&
      hgEp2.hongguo.kind === 'preview10' && hgEp2.hongguo.episode === 2 &&
      hgEp2.video.url === 'https://hongguoduanju.com/video/public/v1_ep2xxx/360p.mp4' &&
      hgEp2.hongguo.commentScope === 'episode' && hgEp2.hongguo.commentGroupId === 'v1_ep2xxx' &&
      hgEp2.videoNote.indexOf('10 秒试看，不是全集') !== -1, JSON.stringify(hgEp2));
    const hgEp9 = await intlCore.parseNote('https://hongguoduanju.com/player/' + hgSeriesId + '/v1_ep9zzz');
    check('红果第 9 集无公开试看时如实说明不给假地址', hgEp9.ok === true &&
      hgEp9.hongguo.kind === 'none' && hgEp9.video === null &&
      hgEp9.videoNote.indexOf('没有公开试看') !== -1, JSON.stringify(hgEp9));
    const hgDetail = await intlCore.parseNote('https://hongguoduanju.com/detail?series_id=' + hgSeriesId);
    check('红果详情页给第 1 集全长', hgDetail.ok === true && hgDetail.hongguo.kind === 'full' &&
      hgDetail.hongguo.commentScope === 'series', JSON.stringify(hgDetail));
    const hgBogus = await intlCore.parseNote('https://hongguoduanju.com/player/7699999999999999999');
    check('红果不存在的剧如实报错', hgBogus.ok === false && hgBogus.errorCode === 'note_unavailable', JSON.stringify(hgBogus));

    const hgC1 = await intlCore.fetchHongguoComments(hgSeriesId, hgSeriesId, 'series', 0);
    check('红果评论第一页', hgC1.ok === true && hgC1.total === 42 && hgC1.hasMore === true &&
      hgC1.cursor === 20 && hgC1.comments.length === 2 &&
      hgC1.comments[0].author.name === '用户1' && hgC1.comments[0].diggCount === 101 &&
      hgC1.comments[0].author.avatar.indexOf('https://') === 0, JSON.stringify(hgC1));
    const hgC2 = await intlCore.fetchHongguoComments(hgSeriesId, hgSeriesId, 'series', hgC1.cursor);
    check('红果评论第二页翻到底', hgC2.ok === true && hgC2.hasMore === false && hgC2.comments.length === 1, JSON.stringify(hgC2));
    const hgCBad = await intlCore.fetchHongguoComments('abc', hgSeriesId, 'series', 0);
    check('红果评论参数不对不发请求', hgCBad.ok === false && hgCBad.errorCode === 'bad_params', JSON.stringify(hgCBad));

    const commentsHandler = require('../api/comments');
    const rBadParams = createMockRes();
    await commentsHandler({ method: 'GET', query: { platform: 'hongguo', series_id: 'abc', group_id: '1', scope: 'series', cursor: '0' } }, rBadParams);
    check('api/comments 红果参数不对返回 400', rBadParams._result().statusCode === 400, JSON.stringify(rBadParams._result()));

    check('cdn 放行红果公开视频/试看/评论头像域名',
      cdn.hostAllowed('https://hongguoduanju.com/video/public/v1_ep1aaa/360p.mp4') &&
      cdn.hostAllowed('https://v3-share.qznovel.com/abc/preview.mp4') &&
      cdn.hostAllowed('https://p3-reading-sign.fqnovelpic.com/a.jpeg') &&
      cdn.refererFor('https://hongguoduanju.com/video/public/v1_ep1aaa/360p.mp4') === 'https://hongguoduanju.com/');
  }

  // X (Twitter) 校验
  check('t.co 识别为 x 而非微博', intlCore.detectPlatform('https://t.co/AbCdEf') === 'x' && intlCore.isWeiboUrl('https://t.co/AbCdEf') === false);
  const twVid = await intlCore.parseNote('https://x.com/rocketlab/status/1800000000000000001');
  check('X 视频推文挑选最高码率 1080P MP4 并清理末尾 t.co', twVid.ok === true && twVid.platform === 'x' && twVid.video.url.indexOf('hd.mp4') !== -1 && twVid.video.qualityLabel === '1080P' && twVid.body === 'Launch day footage #Space', JSON.stringify(twVid));
  const twFx = await intlCore.parseNote('https://twitter.com/artist/status/1800000000000000002');
  check('X syndication 404 时自动降级 fxtwitter 且图片升级 name=orig', twFx.ok === true && twFx.images.length === 1 && twFx.images[0].url.indexOf('name=orig') !== -1, JSON.stringify(twFx));

  // Instagram 校验
  const igCar = await intlCore.parseNote('https://www.instagram.com/p/CxCarousel1/');
  check('Instagram 轮播混合图文（1 图 + 1 视频滑块）解析成功', igCar.ok === true && igCar.platform === 'instagram' && igCar.images.length === 2 && igCar.images[1].liveVideoUrl === 'https://scontent.cdninstagram.com/v2.mp4', JSON.stringify(igCar));
  const igLogin = await intlCore.parseNote('https://www.instagram.com/reel/CxLoginWall/');
  check('Instagram 遇登录墙诚实返回 ig_login_required', igLogin.ok === false && igLogin.errorCode === 'ig_login_required', JSON.stringify(igLogin));
  const igBad = await intlCore.parseNote('https://www.instagram.com/nasa/');
  check('Instagram 主页链接返回 bad_link', igBad.ok === false && igBad.errorCode === 'bad_link');
  const igSsrHtml = '<script type="application/json">{"require":[["ScheduledServerJS","handle",null,[{"media":{"code":"Dgc24DAhRGk","pk":"404334","media_type":2,"original_width":720,"original_height":1280,"user":{"username":"bloomiify__art","full_name":"Bloomify Art","pk":"399","profile_pic_url":"https://scontent.cdninstagram.com/av.jpg"},"caption":{"text":"DIY plaster #DIY"},"image_versions2":{"candidates":[{"width":540,"height":960,"url":"https://scontent.cdninstagram.com/cover.jpg"}]},"video_versions":[{"type":101,"url":"https://scontent.cdninstagram.com/reel.mp4"}]}}]]]}</script>';
  const igSsr = intlCore.parseInstagramSsrHtml(igSsrHtml, 'Dgc24DAhRGk', 'https://www.instagram.com/reel/Dgc24DAhRGk/');
  check('Instagram SSR Polaris JSON 正确提取 Reel 视频、封面、作者与标签', !!igSsr && igSsr.ok === true && igSsr.noteType === 'video' && igSsr.video.url === 'https://scontent.cdninstagram.com/reel.mp4' && igSsr.video.qualityLabel === '720P' && igSsr.author.name === 'Bloomify Art' && igSsr.tags[0] === 'DIY', JSON.stringify(igSsr));
  const wbLong = intlCore.parseWeiboExtendData({ data: { longTextContent: '【<a href="https://m.weibo.cn/search?q=1"><span class="surl-text">#测试话题#</span></a>】正文<br />第二行<span class="url-icon"><img alt="[微笑]" src="https://face.png"></span> <a href="https://video.weibo.com/show?fid=1"><span class="url-icon"><img src="https://icon.png"></span><span class="surl-text">某台微博视频</span></a>' } });
  check('微博长文 longTextContent 清洗 HTML 标签并保留换行与表情', wbLong === '【#测试话题#】正文\n第二行[微笑] 某台微博视频', JSON.stringify(wbLong));

  // Reddit 校验
  const rdGal = await intlCore.parseNote('https://www.reddit.com/r/pics/comments/rdgal1/autumn_gallery/');
  check('Reddit www 403 时回退 old.reddit.com 且解析 2 张图集（含实体还原）', rdGal.ok === true && rdGal.platform === 'reddit' && rdGal.images.length === 2 && rdGal.images[0].url === 'https://i.redd.it/pic1.jpg?a=1&b=2', JSON.stringify(rdGal));
  const rdVid = await intlCore.parseNote('https://redd.it/rdvid1');
  check('Reddit 视频探测到独立音轨并给出音画分离提示', rdVid.ok === true && rdVid.video.qualityLabel === '720P' && rdVid.audioUrl === 'https://v.redd.it/cat99/CMAF_AUDIO_128.mp4' && !!rdVid.videoNote, JSON.stringify(rdVid));

  // TikTok 校验
  const ttVid = await intlCore.parseNote('https://vm.tiktok.com/ZMshort1/');
  check('TikTok 短链跳转 + __UNIVERSAL_DATA_FOR_REHYDRATION__ 视频与 BGM 解析成功', ttVid.ok === true && ttVid.platform === 'tiktok' && ttVid.video.qualityLabel === '1080P' && ttVid.audioUrl === 'https://sf16.muscdn.com/bgm.mp3' && ttVid.duration === 28, JSON.stringify(ttVid));

  // 抖音 _ROUTER_DATA 视频帖回归校验（确保不把有 play_addr 的视频漏掉 video）
  const dyRouterVideo = intlCore.parseDouyinNoteData(
    {
      loaderData: {
        video_page: {
          videoInfoRes: {
            item_list: [{
              aweme_id: '7712476279149537481',
              desc: '厨师视频测试 #厨师',
              author: { nickname: '陈天睡大觉', uid: 'u1' },
              video: { play_addr: { url_list: ['https://aweme.snssdk.com/aweme/v1/playwm/?video_id=v123'] } },
              images: null,
            }],
          },
        },
      },
    },
    '7712476279149537481',
    'https://v.douyin.com/HuT9132ZQGI/'
  );
  check('抖音 _ROUTER_DATA 视频帖正确提取无水印 play 视频地址', !!dyRouterVideo && dyRouterVideo.ok === true && dyRouterVideo.noteType === 'video' && dyRouterVideo.video && dyRouterVideo.video.url === 'https://aweme.snssdk.com/aweme/v1/play/?video_id=v123', JSON.stringify(dyRouterVideo));

  // 小红书移动端 H5 SSR（含裸 undefined + state.noteData.data.noteData + http 链接升级 https）回归校验
  const xhsH5Html = '<script>window.__INITIAL_STATE__={"global":{"setsList":undefined},"noteData":{"data":{"noteData":{"noteId":"6b03cb56000000002a02843b","title":"北京圣诞季","desc":"保留字符串里的:undefined文案","user":{"nickName":"会玩儿","userId":"u9","avatar":"http://sns-avatar-qc.xhscdn.com/a.jpg"},"tagList":[{"name":"圣诞"}],"imageList":[{"url":"http://sns-webpic-qc.xhscdn.com/notes_pre_post/abc!h5_1080jpg","width":3406,"height":4541,"stream":{"h264":[{"masterUrl":"http://sns-video-v6.xhscdn.com/live.mp4?sign=1"}]}}]}}}}</script>';
  const xhsH5State = intlCore.extractBalancedJson(xhsH5Html, '__INITIAL_STATE__');
  const xhsH5Note = xhsH5State && intlCore.extractXhsNote(xhsH5State, '6b03cb56000000002a02843b', 'https://xhslink.cn/o/8qrcTwq4tpK');
  check(
    '小红书 __INITIAL_STATE__ 含裸 undefined 时成功解析且不破坏字符串内容',
    !!xhsH5Note && xhsH5Note.ok === true && xhsH5Note.title === '北京圣诞季' && xhsH5Note.body === '保留字符串里的:undefined文案',
    JSON.stringify(xhsH5Note)
  );
  check(
    '小红书移动端 noteData 路径提取图片/Live视频且 http 自动升 https',
    !!xhsH5Note &&
      xhsH5Note.images.length === 1 &&
      xhsH5Note.images[0].url === 'https://sns-webpic-qc.xhscdn.com/notes_pre_post/abc!h5_1080jpg' &&
      xhsH5Note.images[0].liveVideoUrl === 'https://sns-video-v6.xhscdn.com/live.mp4?sign=1' &&
      xhsH5Note.author.avatar === 'https://sns-avatar-qc.xhscdn.com/a.jpg',
    JSON.stringify(xhsH5Note && { images: xhsH5Note.images, author: xhsH5Note.author })
  );

  console.log('--- 8. 梨视频（mock videoStatus.jsp + 分享页，离线） ---');
  // 罐头数据按真实页面/接口结构写：分享页来自 Wayback 存档的 video_1001481
  //（h1.video-tt / div.summary / data-picurl / img.img），videoStatus 结构按站内
  // mainVideo.js v4.93 + yt-dlp 提取器（resultCode/systemTime/videoInfo.videos）。
  const lishipinCore = createParseCore({
    request: async (opts) => {
      const u = String(opts.url || '');
      if (u.indexOf('www.pearvideo.com/video_1001481') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data:
            '<h1 class="video-tt">给你介绍个年薪百万的工作：攀树</h1>' +
            '<div class="summary">西北大学宣布开设攀树课。什么？攀树就是爬树？这个年薪百万的职业表示不服！</div>' +
            '<div data-title="给你介绍个年薪百万的工作：攀树" data-summary="西北大学宣布开设攀树课。" data-picurl="https://image.pearvideo.com/cont/20160929/cont-1001481-10011696.jpg"></div>' +
            '<img class="img" src="https://image2.pearvideo.com/cont/20160929/cont-1001481-10011695.jpg" alt="给你介绍个年薪百万的工作：攀树">',
        };
      }
      if (u.indexOf('videoStatus.jsp?contId=1001481') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data: {
            resultCode: '1',
            systemTime: '1723456789012',
            videoInfo: {
              playSta: '1',
              videos: {
                srcUrl: 'https://video.pearvideo.com/mp4/adshort/20240808/1723456789012-10011696_adpkg-ad_hd.mp4',
                hdUrl: 'https://video.pearvideo.com/mp4/adshort/20240808/1723456789012-10011696_adpkg-ad_hd.mp4',
                sdUrl: 'https://video.pearvideo.com/mp4/adshort/20240808/1723456789012-10011696_adpkg-ad_sd.mp4',
              },
            },
          },
        };
      }
      if (u.indexOf('videoStatus.jsp?contId=1000000') !== -1) {
        return { statusCode: 200, header: {}, cookies: [], data: { resultCode: '0', systemTime: '1723456789012', videoInfo: null } };
      }
      if (u.indexOf('www.pearvideo.com/video_1000000') !== -1) {
        return { statusCode: 200, header: {}, cookies: [], data: '<h1 class="video-tt">已删除</h1>' };
      }
      throw new Error('unexpected request: ' + u);
    },
    storage: { get: () => undefined, set: () => {}, remove: () => {} },
    platform: 'web',
  });
  check('detectPlatform 识别梨视频 video_ 长链', lishipinCore.detectPlatform('https://www.pearvideo.com/video_1001481') === 'lishipin');
  check('梨视频长链取 id', lishipinCore.extractLishipinId('https://www.pearvideo.com/video_1001481?from=timeline') === '1001481');
  const lishipinRes = await lishipinCore.parseNote('https://www.pearvideo.com/video_1001481');
  check(
    '梨视频解析成功：标题/简介/封面取自分享页',
    !!lishipinRes && lishipinRes.ok === true && lishipinRes.platform === 'lishipin' && lishipinRes.noteId === '1001481' &&
      lishipinRes.title === '给你介绍个年薪百万的工作：攀树' &&
      lishipinRes.coverUrl === 'https://image.pearvideo.com/cont/20160929/cont-1001481-10011696.jpg',
    JSON.stringify(lishipinRes && { title: lishipinRes.title, coverUrl: lishipinRes.coverUrl, error: lishipinRes.error })
  );
  check(
    '梨视频 srcUrl 假链换成真链（systemTime → cont-id）',
    !!lishipinRes && lishipinRes.video && lishipinRes.video.url === 'https://video.pearvideo.com/mp4/adshort/20240808/cont-1001481-10011696_adpkg-ad_hd.mp4',
    JSON.stringify(lishipinRes && lishipinRes.video)
  );
  const lishipinGone = await lishipinCore.parseNote('https://www.pearvideo.com/video_1000000');
  check(
    '梨视频 videoStatus resultCode 非 1 时返回 note_unavailable',
    !!lishipinGone && lishipinGone.ok === false && lishipinGone.errorCode === 'note_unavailable',
    JSON.stringify(lishipinGone)
  );
  check('梨视频 CDN 白名单放行 video.pearvideo.com', cdn.hostAllowed('https://video.pearvideo.com/mp4/adshort/20240808/cont-1001481-10011696_adpkg-ad_hd.mp4') === true);
  check('梨视频 CDN 白名单放行 image.pearvideo.com 封面', cdn.hostAllowed('https://image.pearvideo.com/cont/20160929/cont-1001481-10011696.jpg') === true);
  check('梨视频 CDN Referer 是 www.pearvideo.com', cdn.refererFor('https://video.pearvideo.com/mp4/adshort/20240808/cont-1001481-10011696_adpkg-ad_hd.mp4') === 'https://www.pearvideo.com/');

  console.log('--- 9. 腾讯频道（mock 分享页 JSON-LD，离线） ---');
  // 罐头数据按真实 pd.qq.com 分享页结构写：application/ld+json（VideoObject），
  // duration 是毫秒按秒格式化的 ISO-8601（PT31H7M17S = 112037ms = 112s）。
  const pindaoCore = createParseCore({
    request: async (opts) => {
      const u = String(opts.url || '');
      if (u.indexOf('B_76271d6a084e06001441152208377611990X60') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data:
            '<html><head><script type="application/ld+json">{"@context":"https://schema.org","@type":"VideoObject",' +
            '"headline":"广州15馆2026毕业读者纪念视频","text":"广州15馆2026毕业读者纪念视频",' +
            '"author":{"@type":"Person","name":"频道用户_1377","image":"https://qqchannel-profile-1251316161.file.myqcloud.com/wxxcxdefault/100"},' +
            '"datePublished":"2026-06-01T00:00:00+08:00",' +
            '"video":{"contentUrl":"https://qchannelvideo.photo.qq.com/50154_0b53f2kmy6qblqaowsa4gzvowlwdzsvqccka.f104002.mp4?dis_k=5a21fedf5819b6cbfd2ed4fb098d4627&dis_t=1796719622",' +
            '"thumbnailUrl":"https://channelgz.photo.store.qq.com/psc?/channel/abc!/b=","width":720,"height":960,"duration":"PT31H7M17S"}}' +
            '</script><script id="__NUXT_DATA__" type="application/json">[["Reactive",1],{"poster":"{\\"nick\\":\\"频道用户_1377\\",\\"str_tiny_id\\":\\"144115220837761199\\",\\"tiny_id\\":144115220837761199}"}]</script></head><body></body></html>',
        };
      }
      if (u.indexOf('B_57acdd6a372002001441152190775601570X60') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data:
            '<html><head><script type="application/ld+json">{"@context":"https://schema.org","@type":"VideoObject",' +
            '"headline":"成功男人的背后是自己","text":"成功男人的背后是自己",' +
            '"author":{"@type":"Person","name":"小熊困了₀₇²³","image":"https://thirdqq.qlogo.cn/g?b=oidb"},' +
            '"video":{"contentUrl":"https://qchannelvideo.photo.qq.com/50154_0bc3ncabsmqbeqallug4hnvow2gddgtacjsa.f104002.mp4?dis_k=4c3bab716d3353a445c2c7845233ca23&dis_t=1796719629",' +
            '"thumbnailUrl":"https://channel.qpic.cn/psc?/channel/xyz!/b=","width":720,"height":1280,"duration":"PT8H40M31S"}}' +
            '</script></head><body></body></html>',
        };
      }
      if (u.indexOf('B_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaX60') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data:
            '<html><head><script type="application/ld+json">{"@context":"https://schema.org","@type":"VideoObject",' +
            '"headline":"一张图文帖","text":"一张图文帖","author":{"@type":"Person","name":"某人"}}' +
            '</script></head><body></body></html>',
        };
      }
      if (u.indexOf('B_00000000000000000000000000000000000X60') !== -1) {
        return { statusCode: 200, header: {}, cookies: [], data: '<html><head><title>404</title></head><body>页面不存在</body></html>' };
      }
      throw new Error('unexpected request: ' + u);
    },
    storage: { get: () => undefined, set: () => {}, remove: () => {} },
    platform: 'web',
  });
  check('detectPlatform 识别腾讯频道 pd.qq.com 长链', pindaoCore.detectPlatform('https://pd.qq.com/g/pd00101699/post/B_76271d6a084e06001441152208377611990X60') === 'pindao');
  check('腾讯频道长链取帖子 id（35 位 hex）', pindaoCore.extractPindaoPostId('https://pd.qq.com/g/pd00101699/post/B_76271d6a084e06001441152208377611990X60?subc=639926594') === '76271d6a084e06001441152208377611990');
  check('腾讯频道 duration 换算：PT31H7M17S → 112 秒', pindaoCore.parsePindaoDuration('PT31H7M17S') === 112);
  check('腾讯频道 duration 换算：PT8H40M31S → 31 秒', pindaoCore.parsePindaoDuration('PT8H40M31S') === 31);
  const pindaoRes = await pindaoCore.parseNote('https://pd.qq.com/g/pd00101699/post/B_76271d6a084e06001441152208377611990X60');
  check(
    '腾讯频道解析成功：标题/作者/时长/视频直链取自 JSON-LD',
    !!pindaoRes && pindaoRes.ok === true && pindaoRes.platform === 'pindao' && pindaoRes.noteId === '76271d6a084e06001441152208377611990' &&
      pindaoRes.title === '广州15馆2026毕业读者纪念视频' && pindaoRes.author.name === '频道用户_1377' && pindaoRes.duration === 112 &&
      pindaoRes.video && pindaoRes.video.url === 'https://qchannelvideo.photo.qq.com/50154_0b53f2kmy6qblqaowsa4gzvowlwdzsvqccka.f104002.mp4?dis_k=5a21fedf5819b6cbfd2ed4fb098d4627&dis_t=1796719622',
    JSON.stringify(pindaoRes && { title: pindaoRes.title, duration: pindaoRes.duration, video: pindaoRes.video, error: pindaoRes.error })
  );
  check(
    '腾讯频道结果带评论参数 feedId/guildNumber/posterUserId（历史打开也能拉评论）',
    !!pindaoRes && pindaoRes.pindao &&
      pindaoRes.pindao.feedId === 'B_76271d6a084e06001441152208377611990X60' &&
      pindaoRes.pindao.guildNumber === 'pd00101699' &&
      pindaoRes.pindao.posterUserId === '144115220837761199' &&
      pindaoRes.author.id === '144115220837761199',
    JSON.stringify(pindaoRes && pindaoRes.pindao)
  );
  const pindaoRes2 = await pindaoCore.parseNote('https://pd.qq.com/g/dtzvj7k00k/post/B_57acdd6a372002001441152190775601570X60');
  check(
    '腾讯频道第二条链接解析成功（时长 31 秒）',
    !!pindaoRes2 && pindaoRes2.ok === true && pindaoRes2.title === '成功男人的背后是自己' && pindaoRes2.duration === 31,
    JSON.stringify(pindaoRes2 && { title: pindaoRes2.title, duration: pindaoRes2.duration, error: pindaoRes2.error })
  );
  const pindaoText = await pindaoCore.parseNote('https://pd.qq.com/g/x/post/B_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaX60');
  check(
    '腾讯频道图文帖（无 contentUrl）返回 video_unsupported',
    !!pindaoText && pindaoText.ok === false && pindaoText.errorCode === 'video_unsupported',
    JSON.stringify(pindaoText)
  );
  const pindaoGone = await pindaoCore.parseNote('https://pd.qq.com/g/x/post/B_00000000000000000000000000000000000X60');
  check(
    '腾讯频道无 JSON-LD 时返回 note_unavailable',
    !!pindaoGone && pindaoGone.ok === false && pindaoGone.errorCode === 'note_unavailable',
    JSON.stringify(pindaoGone)
  );
  check('腾讯频道 CDN 白名单放行 qchannelvideo.photo.qq.com', cdn.hostAllowed('https://qchannelvideo.photo.qq.com/50154_0b53f2kmy6qblqaowsa4gzvowlwdzsvqccka.f104002.mp4?dis_k=x&dis_t=1') === true);
  check('腾讯频道 CDN 白名单放行 channel.qpic.cn 封面', cdn.hostAllowed('https://channel.qpic.cn/psc?/channel/xyz!/b=') === true);
  check('腾讯频道 CDN 白名单放行 channelgz.photo.store.qq.com 封面', cdn.hostAllowed('https://channelgz.photo.store.qq.com/psc?/channel/abc!/b=') === true);
  check('腾讯频道 CDN Referer 是 pd.qq.com', cdn.refererFor('https://qchannelvideo.photo.qq.com/50154_x.f104002.mp4?dis_k=x&dis_t=1') === 'https://pd.qq.com/');
  check('评论头像/表情图 CDN 放行（好看 bdimg / 腾讯 qlogo+表情图）',
    cdn.hostAllowed('https://himg.bdimg.com/sys/portrait/item/x.jpg') === true &&
    cdn.refererFor('https://himg.bdimg.com/sys/portrait/item/x.jpg') === 'https://haokan.baidu.com/' &&
    cdn.hostAllowed('https://thirdqq.qlogo.cn/g?b=oidb&k=x') === true &&
    cdn.hostAllowed('https://channelr.photo.store.qq.com/psc?/channel/x!/o') === true &&
    cdn.refererFor('https://thirdqq.qlogo.cn/g?b=oidb&k=x') === 'https://pd.qq.com/');

  console.log('--- 10. 绿洲（mock 分享页 SSR HTML，离线） ---');
  // 罐头数据按真实 m.oasis.weibo.cn 分享页结构写：<video src>（含 &amp; 实体）、
  // .video-cover 的 background-image、.status-title/.status-text/.nickname/.duration；
  // 图文帖用 lz.sinaimg.cn/nmw690 图片，解析时换成 orj1080。
  const oasisCore = createParseCore({
    request: async (opts) => {
      const u = String(opts.url || '');
      if (u.indexOf('sid=4497689997350015') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data:
            '<div class="status-title">是你们喜欢的腿精女孩吗[挤眼]</div>' +
            '<div class="status-text">三亚厦门婚纱摄影 旅拍婚纱照</div>' +
            '<a class="avatar"><img src="https://tvax3.sinaimg.cn/crop.0.0.1024.1024.180/abc.jpg?KID=imgbed,tva&amp;Expires=1796732480&amp;ssig=x"></a>' +
            '<div class="nickname">全球旅拍大叔</div>' +
            '<div class="duration">00:13</div>' +
            '<div class="video-cover" style="background-image:url(https://lz.sinaimg.cn/orj1080/d5eb53bfly3ge69n0ng0ej20k00zk4qp.jpg)"></div>' +
            '<video src="http://oasis.video.weibocdn.com/2hYBUMLDlx07CMjdGQJy01041200meBi0E012.mp4?label=mp4_720p&amp;template=720x1280.25.0&amp;trans_finger=142044c002bd970f772f3f95e1c75bf3&amp;ori=2&amp;Expires=1796723215&amp;ssig=6dMxhxG08s&amp;KID=unistore,video" class="video"></video>',
        };
      }
      if (u.indexOf('sid=4625979256866759') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data:
            '<div class="status-text">岁岁平安</div>' +
            '<div class="nickname">X玖少年团肖战DAYTOY</div>' +
            '<div id="swiperContainer"><img src="https://lz.sinaimg.cn/nmw690/6ade4348gy3gpjjhoh90zj20zk0zke1d.jpg"></div>',
        };
      }
      if (u.indexOf('sid=4567301141301563') !== -1) {
        return { statusCode: 200, header: {}, cookies: [], data: '<html><body>内容已删除或不存在，正在跳转至绿洲...</body></html>' };
      }
      throw new Error('unexpected request: ' + u);
    },
    storage: { get: () => undefined, set: () => {}, remove: () => {} },
    platform: 'web',
  });
  check('detectPlatform 识别绿洲 m.oasis.weibo.cn 长链', oasisCore.detectPlatform('https://m.oasis.weibo.cn/v1/h5/share?sid=4497689997350015') === 'oasis');
  check('绿洲链接不被误认成微博', oasisCore.detectPlatform('https://m.oasis.weibo.cn/v1/h5/share?sid=4497689997350015') !== 'weibo');
  check('绿洲长链取 sid', oasisCore.extractOasisSid('https://m.oasis.weibo.cn/v1/h5/share?sid=4497689997350015&luicode=10000011') === '4497689997350015');
  check('绿洲时长换算：00:13 → 13 秒', oasisCore.oasisDurationSeconds('00:13') === 13);
  check('绿洲时长换算：04:14 → 254 秒', oasisCore.oasisDurationSeconds('04:14') === 254);
  check('绿洲图片 nmw690 → orj1080', oasisCore.oasisHdUrl('https://lz.sinaimg.cn/nmw690/6ade4348gy3gpjjhoh90zj20zk0zke1d.jpg') === 'https://lz.sinaimg.cn/orj1080/6ade4348gy3gpjjhoh90zj20zk0zke1d.jpg');
  const oasisRes = await oasisCore.parseNote('https://m.oasis.weibo.cn/v1/h5/share?sid=4497689997350015');
  check(
    '绿洲视频解析成功：标题/作者/时长/视频直链取自 SSR 页，且 &amp; 已解开、http 已升 https',
    !!oasisRes && oasisRes.ok === true && oasisRes.platform === 'oasis' && oasisRes.noteType === 'video' && oasisRes.noteId === '4497689997350015' &&
      oasisRes.title === '是你们喜欢的腿精女孩吗[挤眼]' && oasisRes.author.name === '全球旅拍大叔' && oasisRes.duration === 13 &&
      oasisRes.video && oasisRes.video.url === 'https://oasis.video.weibocdn.com/2hYBUMLDlx07CMjdGQJy01041200meBi0E012.mp4?label=mp4_720p&template=720x1280.25.0&trans_finger=142044c002bd970f772f3f95e1c75bf3&ori=2&Expires=1796723215&ssig=6dMxhxG08s&KID=unistore,video' &&
      oasisRes.coverUrl === 'https://lz.sinaimg.cn/orj1080/d5eb53bfly3ge69n0ng0ej20k00zk4qp.jpg',
    JSON.stringify(oasisRes && { title: oasisRes.title, duration: oasisRes.duration, video: oasisRes.video, error: oasisRes.error })
  );
  const oasisPhoto = await oasisCore.parseNote('https://m.oasis.weibo.cn/v1/h5/share?sid=4625979256866759');
  check(
    '绿洲图文帖解析成功：图片换成 orj1080 原图',
    !!oasisPhoto && oasisPhoto.ok === true && oasisPhoto.platform === 'oasis' && oasisPhoto.noteType === 'image' &&
      oasisPhoto.images && oasisPhoto.images.length === 1 &&
      oasisPhoto.images[0].url === 'https://lz.sinaimg.cn/orj1080/6ade4348gy3gpjjhoh90zj20zk0zke1d.jpg',
    JSON.stringify(oasisPhoto && { noteType: oasisPhoto.noteType, images: oasisPhoto.images, error: oasisPhoto.error })
  );
  const oasisGone = await oasisCore.parseNote('https://m.oasis.weibo.cn/v1/h5/share?sid=4567301141301563');
  check(
    '绿洲已删除帖子返回 note_unavailable',
    !!oasisGone && oasisGone.ok === false && oasisGone.errorCode === 'note_unavailable',
    JSON.stringify(oasisGone)
  );
  check('绿洲 CDN 白名单放行 oasis.video.weibocdn.com', cdn.hostAllowed('https://oasis.video.weibocdn.com/2hYBUMLDlx07CMjdGQJy01041200meBi0E012.mp4?label=mp4_720p') === true);
  check('绿洲 CDN 白名单放行 aliproxy.video.weibocdn.com（302 落点）', cdn.hostAllowed('https://aliproxy.video.weibocdn.com/KbfSlGxLlx07HHSeGK2401041201QvKK0E012.mp4?label=mp4_720p') === true);
  check('绿洲 CDN 白名单放行 lz.sinaimg.cn 图片', cdn.hostAllowed('https://lz.sinaimg.cn/orj1080/6ade4348gy3gpjjhoh90zj20zk0zke1d.jpg') === true);
  check('绿洲 CDN Referer 是 m.oasis.weibo.cn', cdn.refererFor('https://oasis.video.weibocdn.com/2hYBUMLDlx07CMjdGQJy01041200meBi0E012.mp4?label=mp4_720p') === 'https://m.oasis.weibo.cn/');

  console.log('--- 11. 美拍（mock 分享页 mediaInfo + 解混淆，离线） ---');
  // 罐头数据按真实 www.meipai.com/media/<id> 手机页结构写：mediaInfo JSON，
  // video 字段是 2017 年公开算法混淆过的字符串（junk 每次抓取随机，两条是
  // 2026-12-08 实测抓到的真值，解出地址与调查结论一致）。
  const meipaiCore = createParseCore({
    request: async (opts) => {
      const u = String(opts.url || '');
      if (u.indexOf('/media/1132146237') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data:
            '<html><body><script>"mediaInfo":{"caption_origin":"感觉可以帮总监报名参加一下中国新说唱？@恋与川- @美拍小助手","caption":"感觉可以帮总监报名参加一下中国新说唱？","user":{"screen_name":"小助理甜筒","id":1624469873,"avatar":"https://maavatar1.meitudata.com/5f01abcd9c65d9164.jpg"},"cover_pic":"https://mvimg10.meitudata.com/5d42a22f6e652go5ul3q9s3817.jpg!thumb480","time":43,"video":"7761Ly9tdkn2DnPJnZpZGVvMTAubWVpdHVkYXRhLmNvbS81ZDQyYTIyZjVkMGE0c2I0anQwbHlrOTgyNV9IMjY0XzFfOGZkZGNiNjg5ZTc0ZDATubXA0"}</script></body></html>',
        };
      }
      if (u.indexOf('/media/986146807') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data:
            '<html><body><script>"mediaInfo":{"caption_origin":"#金泰猷##公演##舞蹈#20180413汝矣岛公演【BTS—best of me】","user":{"screen_name":"sweetie_you","id":1509402244,"avatar":"https://maavatar1.meitudata.com/59db3c34004ed6427.jpg"},"cover_pic":"https://mvimg10.meitudata.com/5ad1a6cd3b33d3031.jpg!thumb480","time":220,"video":"9551Ly9tdTHeGnZpZGVvMTAubWVpdHVkYXRhLmNvbS81YWQxYTU0NDg4NzkwOTc5X0gyNjRfMyAq6U45tcDQ="}</script></body></html>',
        };
      }
      if (u.indexOf('/media/999999999999999999') !== -1) {
        return { statusCode: 404, header: {}, cookies: [], data: '<html><head><title>出错啦</title></head><body>页面不存在</body></html>' };
      }
      throw new Error('unexpected request: ' + u);
    },
    storage: { get: () => undefined, set: () => {}, remove: () => {} },
    platform: 'web',
  });
  check('detectPlatform 识别美拍 meipai.com 长链', meipaiCore.detectPlatform('https://www.meipai.com/media/1132146237') === 'meipai');
  check('美拍长链取 id（10 位）', meipaiCore.extractMeipaiId('https://www.meipai.com/media/1132146237') === '1132146237');
  check('美拍长链取 id（19 位）', meipaiCore.extractMeipaiId('https://www.meipai.com/media/6731501866700535391') === '6731501866700535391');
  check(
    '美拍 video 解混淆：去 junk + base64 得 mvvideo 地址',
    meipaiCore.meipaiDecodeVideo('7761Ly9tdkn2DnPJnZpZGVvMTAubWVpdHVkYXRhLmNvbS81ZDQyYTIyZjVkMGE0c2I0anQwbHlrOTgyNV9IMjY0XzFfOGZkZGNiNjg5ZTc0ZDATubXA0') === '//mvvideo10.meitudata.com/5d42a22f5d0a4sb4jt0lyk9825_H264_1_8fddcb689e74d0.mp4'
  );
  check(
    '美拍 video 解混淆：第二条不同 junk 解出对应地址',
    meipaiCore.meipaiDecodeVideo('9551Ly9tdTHeGnZpZGVvMTAubWVpdHVkYXRhLmNvbS81YWQxYTU0NDg4NzkwOTc5X0gyNjRfMyAq6U45tcDQ=') === '//mvvideo10.meitudata.com/5ad1a54488790979_H264_3.mp4'
  );
  check('美拍解混淆：空/短串返回空', meipaiCore.meipaiDecodeVideo('') === '' && meipaiCore.meipaiDecodeVideo('abc') === '');
  const meipaiRes = await meipaiCore.parseNote('https://www.meipai.com/media/1132146237');
  check(
    '美拍解析成功：标题/作者/时长/视频直链取自 mediaInfo，封面去 !thumb480',
    !!meipaiRes && meipaiRes.ok === true && meipaiRes.platform === 'meipai' && meipaiRes.noteId === '1132146237' &&
      meipaiRes.title.indexOf('感觉可以帮总监报名参加一下中国新说唱') === 0 && meipaiRes.author.name === '小助理甜筒' && meipaiRes.duration === 43 &&
      meipaiRes.video && meipaiRes.video.url === 'https://mvvideo10.meitudata.com/5d42a22f5d0a4sb4jt0lyk9825_H264_1_8fddcb689e74d0.mp4' &&
      meipaiRes.coverUrl === 'https://mvimg10.meitudata.com/5d42a22f6e652go5ul3q9s3817.jpg',
    JSON.stringify(meipaiRes && { title: meipaiRes.title, duration: meipaiRes.duration, video: meipaiRes.video, coverUrl: meipaiRes.coverUrl, error: meipaiRes.error })
  );
  const meipaiRes2 = await meipaiCore.parseNote('https://www.meipai.com/media/986146807');
  check(
    '美拍第二条链接解析成功（时长 220 秒）',
    !!meipaiRes2 && meipaiRes2.ok === true && meipaiRes2.author.name === 'sweetie_you' && meipaiRes2.duration === 220 &&
      meipaiRes2.video && meipaiRes2.video.url === 'https://mvvideo10.meitudata.com/5ad1a54488790979_H264_3.mp4',
    JSON.stringify(meipaiRes2 && { author: meipaiRes2.author, duration: meipaiRes2.duration, video: meipaiRes2.video, error: meipaiRes2.error })
  );
  const meipaiGone = await meipaiCore.parseNote('https://www.meipai.com/media/999999999999999999');
  check(
    '美拍不存在的 id（404 无 mediaInfo）返回 note_unavailable',
    !!meipaiGone && meipaiGone.ok === false && meipaiGone.errorCode === 'note_unavailable',
    JSON.stringify(meipaiGone)
  );
  check('美拍 CDN 白名单放行 mvvideo10.meitudata.com', cdn.hostAllowed('https://mvvideo10.meitudata.com/5d42a22f5d0a4sb4jt0lyk9825_H264_1_8fddcb689e74d0.mp4') === true);
  check('美拍 CDN 白名单放行 mvvideoshare1.meitudata.com（签名地址）', cdn.hostAllowed('https://mvvideoshare1.meitudata.com/5d42a22f5d0a4sb4jt0lyk9825_H264_1_8fddcb689e74d0.mp4?k=x&t=y') === true);
  check('美拍 CDN 白名单放行 mvimg10.meitudata.com 封面', cdn.hostAllowed('https://mvimg10.meitudata.com/5d42a22f6e652go5ul3q9s3817.jpg') === true);
  check('美拍 CDN 白名单放行 cracl.meitubase.com 中转', cdn.hostAllowed('https://cracl.meitubase.com/resource/get_cdn_url?url=https://mvvideo10.meitudata.com/x.mp4') === true);
  check('美拍 CDN Referer 是 www.meipai.com', cdn.refererFor('https://mvvideo10.meitudata.com/5d42a22f5d0a4sb4jt0lyk9825_H264_1_8fddcb689e74d0.mp4') === 'https://www.meipai.com/');

  console.log('--- 12. 配音秀（mock 分享页 + 合并接口，离线） ---');
  // 罐头数据按真实 peiyinxiu.com/m/<id> 手机页结构写：data-title / .athorName /
  // filmimg: / videotime: / filmurl: / #wlui data-code。合并接口返回的 videoUrl
  // 用 2026-12-08 实测的真值。
  const pyxCore = createParseCore({
    request: async (opts) => {
      const u = String(opts.url || '');
      if (u.indexOf('/m/148898069') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data:
            '<html><body><div class="filmName" data-title="沉默杀手3官方预告片 英配"></div><div class="athorName"><span>@喜只狼狼</span></div><script>PlayByShowplay.play({filmimg:\'https://img7.peiyinxiu.com/202008232351dac488ba1ce10b58.jpg\',videotime:\'77\',filmurl:\'https://video7.peiyinxiu.com/download/2026120816473e34052b_159952515.mp4\'});</script><div id="wlui" data-code="uvRTyV8hXc%2bHZhRVuNK%2fll6B8Y0jYnPL%2fWYjWulUB%2bGHSiKU0%2by6JdKT3EDAZi8s%2f4zui1KxjyzlBUGEdgrgDg%3d%3d"></div></body></html>',
        };
      }
      if (u.indexOf('/m/140631778') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data:
            '<html><body><div class="filmName" data-title="我要做你的妻子"></div><div class="athorName"><span>@Serena藕花深处</span></div><script>PlayByShowplay.play({filmimg:\'https://img7.peiyinxiu.com/20200408130149d44f3b7ce89371.jpg\',videotime:\'149\',filmurl:\'\'});</script><div id="wlui" data-code="AqjarSVGl4rJjCmjTNZCwa141lCVZBGfowQuiRSULY6kPk9BPiLTRzZKj%2bTEST%3d%3d"></div></body></html>',
        };
      }
      if (u.indexOf('GetFilmMergeStatus') !== -1) {
        check(
          '配音秀合并接口带 Referer（host 为 peiyinxiu.com）',
          String((opts.header && opts.header.Referer) || '').indexOf('peiyinxiu.com') !== -1,
          JSON.stringify(opts.header)
        );
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data: { code: 0, videoUrl: 'https://video7.peiyinxiu.com/download/202601130442c6a47e4b_161394692.mp4' },
        };
      }
      if (u.indexOf('/m/99999999999') !== -1) {
        return { statusCode: 200, header: {}, cookies: [], data: '<html><body><h1>Error</h1><p>页面不存在</p></body></html>', finalUrl: 'https://peiyinxiu.com/Error' };
      }
      throw new Error('unexpected request: ' + u);
    },
    storage: { get: () => undefined, set: () => {}, remove: () => {} },
    platform: 'web',
  });
  check('detectPlatform 识别配音秀 peiyinxiu.com 长链', pyxCore.detectPlatform('https://peiyinxiu.com/m/148898069') === 'peiyinxiu');
  check('配音秀长链取 id', pyxCore.extractPeiyinxiuId('http://peiyinxiu.com/m/148898069') === '148898069');
  const pyxRes = await pyxCore.parseNote('http://peiyinxiu.com/m/148898069');
  check(
    '配音秀解析成功（filmurl 直取）：标题/作者去 @/时长/视频直链/封面',
    !!pyxRes && pyxRes.ok === true && pyxRes.platform === 'peiyinxiu' && pyxRes.noteId === '148898069' &&
      pyxRes.title === '沉默杀手3官方预告片 英配' && pyxRes.author.name === '喜只狼狼' && pyxRes.duration === 77 &&
      pyxRes.video && pyxRes.video.url === 'https://video7.peiyinxiu.com/download/2026120816473e34052b_159952515.mp4' &&
      pyxRes.coverUrl === 'https://img7.peiyinxiu.com/202008232351dac488ba1ce10b58.jpg',
    JSON.stringify(pyxRes && { title: pyxRes.title, author: pyxRes.author, duration: pyxRes.duration, video: pyxRes.video, coverUrl: pyxRes.coverUrl, error: pyxRes.error })
  );
  const pyxRes2 = await pyxCore.parseNote('http://peiyinxiu.com/m/140631778');
  check(
    '配音秀 filmurl 为空时走合并接口（带 Referer）拿到视频地址',
    !!pyxRes2 && pyxRes2.ok === true && pyxRes2.author.name === 'Serena藕花深处' && pyxRes2.duration === 149 &&
      pyxRes2.video && pyxRes2.video.url === 'https://video7.peiyinxiu.com/download/202601130442c6a47e4b_161394692.mp4',
    JSON.stringify(pyxRes2 && { author: pyxRes2.author, duration: pyxRes2.duration, video: pyxRes2.video, error: pyxRes2.error })
  );
  const pyxGone = await pyxCore.parseNote('https://peiyinxiu.com/m/99999999999');
  check(
    '配音秀不存在的 id（跳到 /Error、无作品字段）返回 note_unavailable',
    !!pyxGone && pyxGone.ok === false && pyxGone.errorCode === 'note_unavailable',
    JSON.stringify(pyxGone)
  );
  check('配音秀 CDN 白名单放行 video7.peiyinxiu.com', cdn.hostAllowed('https://video7.peiyinxiu.com/download/202601130442c6a47e4b_161394692.mp4') === true);
  check('配音秀 CDN 白名单放行 img7.peiyinxiu.com 封面', cdn.hostAllowed('https://img7.peiyinxiu.com/20200408130149d44f3b7ce89371.jpg') === true);
  check('配音秀 CDN Referer 是 peiyinxiu.com', cdn.refererFor('https://video7.peiyinxiu.com/download/202601130442c6a47e4b_161394692.mp4') === 'https://peiyinxiu.com/');

  console.log('--- 13. 快影（mock 模板 API，离线） ---');
  // 罐头数据按真实 getTemplateById 响应结构写（2026-12-08 实测真值）：
  // result==1 + resource；bogus id → result==11，无 resource。
  const kyCore = createParseCore({
    request: async (opts) => {
      const u = String(opts.url || '');
      if (u.indexOf('templateId=8467216') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data: {
            result: 1,
            resource: {
              id: 8467216,
              name: '复古氛围感',
              videoUrl: 'https://ali-ky.video.yximgs.com/mediacloud/suo/suo_video/7629df0d82f0a1e0-f32b6daa8af8c25a2c852bd4eaf6b888-mp4_265_turbo.mp4?urlModule=templateVideo',
              templateBean: {
                description: '幸福都是马赛克 唯有痛苦是高清',
                coverUrl: 'https://ali-ky.static.yximgs.com/kimg/mediacloud/suo/image/CjBfd1ByUHQ2MHBtNDZQSjhTcUR1eno4M1NzbmNmNEFoNDVoWXpQX2tVRUEwLmpwZWcQ_crXLw.webp?urlModule=templateCover',
                videoDuration: 27767,
              },
              user: { nickName: '影子yy.', userId: '702561542395651960', iconUrlList: ['https://p4-ky.wsukwai.com/mediacloud/suo/image/e1M4iDSkNC2LLlLM3OspvkkvjqJRf_e8gQYvtfQS6tA'] },
              music: {},
            },
          },
        };
      }
      if (u.indexOf('templateId=37069795') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data: {
            result: 1,
            resource: {
              id: 37069795,
              name: '鬼灭之刃',
              videoUrl: 'https://ali-ky.video.yximgs.com/mediacloud/suo/suo_video/77f6562952fed281-ed33a2d0e5f9a9464187472b417b50cf-mp4_265_turbo.mp4?urlModule=templateVideo',
              templateBean: {
                description: '导入一张黑色图片即可',
                coverUrl: 'https://ali-ky.static.yximgs.com/kimg/mediacloud/suo/image/CjBGRHpZUGFQMU5CNkgtVUZsSnRPS3doSTBVUTZnTVZmekdaRWJyWlA3LVdjLmpwZWcQ_crXLw.webp?urlModule=templateCover',
                videoDuration: 10300,
              },
              user: { nickName: '缘尽于此-', userId: '664843898673931655', iconUrlList: ['https://p5-ky.wsukwai.com/mediacloud/suo/image/-mKFYD5P2cd-A7o8826Y3rMURuFJ3oZZKoPtcTYKTfA'] },
              music: {},
            },
          },
        };
      }
      if (u.indexOf('templateId=999999999999') !== -1) {
        return { statusCode: 200, header: {}, cookies: [], data: { result: 11, errorMsg: '系统繁忙，请稍后重试' } };
      }
      throw new Error('unexpected request: ' + u);
    },
    storage: { get: () => undefined, set: () => {}, remove: () => {} },
    platform: 'web',
  });
  check('md5Hex：空串', kyCore.md5Hex('') === 'd41d8cd98f00b204e9800998ecf8427e');
  check('md5Hex：abc', kyCore.md5Hex('abc') === '900150983cd24fb0d6963f7d28e17f72');
  check('md5Hex：长句', kyCore.md5Hex('The quick brown fox jumps over the lazy dog') === '9e107d9d372bb6826bd81d3542a419d6');
  check('md5Hex：20 位数字', kyCore.md5Hex('12345678901234567890') === 'fd85e62d9beb45428771ec688418b271');
  const kySign = kyCore.kuaiyingSignParams();
  check(
    '快影签名参数：timestamp 毫秒、nonce 12 位、sign 32 位 hex',
    typeof kySign.timestamp === 'number' && kySign.timestamp > 1700000000000 &&
      String(kySign.nonce).length === 12 && /^[0-9a-f]{32}$/.test(kySign.sign),
    JSON.stringify(kySign)
  );
  check('detectPlatform 识别快影 share.kwaiying.com 长链', kyCore.detectPlatform('https://share.kwaiying.com/share/template/index.html?id=8467216&userId=702561542395651960') === 'kuaiying');
  check('快影长链取 id（带 userId）', kyCore.extractKuaiyingId('https://share.kwaiying.com/share/template/index.html?id=8467216&userId=702561542395651960') === '8467216');
  check('快影长链取 templateId 参数', kyCore.extractKuaiyingId('https://share.kwaiying.com/share/template/index.html?templateId=37069795') === '37069795');
  const kyRes = await kyCore.parseNote('https://share.kwaiying.com/share/template/index.html?id=8467216&userId=702561542395651960');
  check(
    '快影解析成功：标题/作者/时长（毫秒→秒）/视频直链/WebP 封面/HEVC 提示',
    !!kyRes && kyRes.ok === true && kyRes.platform === 'kuaiying' && kyRes.noteId === '8467216' &&
      kyRes.title === '复古氛围感' && kyRes.author.name === '影子yy.' && kyRes.author.id === '702561542395651960' && kyRes.duration === 28 &&
      kyRes.video && kyRes.video.url === 'https://ali-ky.video.yximgs.com/mediacloud/suo/suo_video/7629df0d82f0a1e0-f32b6daa8af8c25a2c852bd4eaf6b888-mp4_265_turbo.mp4?urlModule=templateVideo' &&
      kyRes.coverUrl && kyRes.coverUrl.indexOf('ali-ky.static.yximgs.com') !== -1 && kyRes.coverUrl.indexOf('.webp') !== -1 &&
      typeof kyRes.videoNote === 'string' && kyRes.videoNote.indexOf('HEVC') !== -1,
    JSON.stringify(kyRes && { title: kyRes.title, author: kyRes.author, duration: kyRes.duration, video: kyRes.video, coverUrl: kyRes.coverUrl, videoNote: kyRes.videoNote, error: kyRes.error })
  );
  const kyRes2 = await kyCore.parseNote('https://share.kwaiying.com/share/template/index.html?id=37069795');
  check(
    '快影第二条模板解析成功（时长 10 秒）',
    !!kyRes2 && kyRes2.ok === true && kyRes2.title === '鬼灭之刃' && kyRes2.author.name === '缘尽于此-' && kyRes2.duration === 10 &&
      kyRes2.video && kyRes2.video.url === 'https://ali-ky.video.yximgs.com/mediacloud/suo/suo_video/77f6562952fed281-ed33a2d0e5f9a9464187472b417b50cf-mp4_265_turbo.mp4?urlModule=templateVideo',
    JSON.stringify(kyRes2 && { title: kyRes2.title, author: kyRes2.author, duration: kyRes2.duration, video: kyRes2.video, error: kyRes2.error })
  );
  const kyGone = await kyCore.parseNote('https://share.kwaiying.com/share/template/index.html?id=999999999999');
  check(
    '快影不存在的模板（result==11）返回 note_unavailable',
    !!kyGone && kyGone.ok === false && kyGone.errorCode === 'note_unavailable',
    JSON.stringify(kyGone)
  );
  check('快影 CDN 白名单放行 ali-ky.video.yximgs.com', cdn.hostAllowed('https://ali-ky.video.yximgs.com/mediacloud/suo/suo_video/7629df0d82f0a1e0-f32b6daa8af8c25a2c852bd4eaf6b888-mp4_265_turbo.mp4?urlModule=templateVideo') === true);
  check('快影 CDN 白名单放行 ali-ky.static.yximgs.com 封面', cdn.hostAllowed('https://ali-ky.static.yximgs.com/kimg/mediacloud/suo/image/CjBfd1ByUHQ2MHBtNDZQSjhTcUR1eno4M1NzbmNmNEFoNDVoWXpQX2tVRUEwLmpwZWcQ_crXLw.webp?urlModule=templateCover') === true);
  check('快影 CDN 白名单放行 p4-ky.wsukwai.com 头像', cdn.hostAllowed('https://p4-ky.wsukwai.com/mediacloud/suo/image/e1M4iDSkNC2LLlLM3OspvkkvjqJRf_e8gQYvtfQS6tA') === true);
  check('快影 CDN 白名单放行 p5-ky.wsukwai.com 头像', cdn.hostAllowed('https://p5-ky.wsukwai.com/mediacloud/suo/image/-mKFYD5P2cd-A7o8826Y3rMURuFJ3oZZKoPtcTYKTfA') === true);
  check('快影 wsukwai.com 的 Referer 是 share.kwaiying.com', cdn.refererFor('https://p4-ky.wsukwai.com/mediacloud/suo/image/e1M4iDSkNC2LLlLM3OspvkkvjqJRf_e8gQYvtfQS6tA') === 'https://share.kwaiying.com/');

  console.log('--- 抖音评论（mock ttwid 注册 + 评论接口，离线） ---');
  const commentsHandler = require('../api/comments');
  const fakeTtwid = (tag) =>
    '1|' + (tag + 'x'.repeat(30)).slice(0, 30) + '|1798181931|' + 'a'.repeat(64);
  const commentReqs = [];
  let commentRegisterCalls = 0;
  let commentEmptyFirst = true;
  const commentCore = createParseCore({
    request: async (opts) => {
      const u = String(opts.url || '');
      if (u.indexOf('ttwid.bytedance.com/ttwid/union/register') !== -1) {
        commentRegisterCalls++;
        return {
          statusCode: 200,
          header: {},
          cookies: ['ttwid=' + encodeURIComponent(fakeTtwid(commentRegisterCalls === 1 ? 'A' : 'B')) + '; Path=/'],
          data: { status_code: 0 },
        };
      }
      if (u.indexOf('www.douyin.com/aweme/v1/web/comment/list/') !== -1) {
        commentReqs.push({ url: u, cookie: (opts.header && opts.header.Cookie) || '' });
        // 第一次故意回空 body，验证重注册 ttwid 后重试能拿到
        if (commentEmptyFirst) {
          commentEmptyFirst = false;
          return { statusCode: 200, header: {}, cookies: [], data: '' };
        }
        const cursor = Number((u.match(/cursor=(\d+)/) || [])[1] || 0);
        const mk = (cid, text) => ({
          cid,
          text,
          create_time: 1795746149,
          digg_count: 5857,
          reply_comment_total: 45,
          ip_label: '湖南',
          user: {
            nickname: '太古兔子',
            unique_id: 'taigu123',
            avatar_thumb: { url_list: ['https://p26.douyinpic.com/avatar.jpg'] },
          },
          image_list: [{ url_list: ['https://p26.douyinpic.com/comment.jpg'], width: 800, height: 600 }],
        });
        return {
          statusCode: 200,
          header: {},
          cookies: [],
          data:
            cursor === 0
              ? { status_code: 0, comments: [mk('111', '第一页评论')], has_more: 1, cursor: 50, total: 542 }
              : { status_code: 0, comments: [mk('222', '第二页评论')], has_more: 0, cursor: 100, total: 542 },
        };
      }
      throw new Error('unexpected request: ' + u);
    },
  });
  const cPage1 = await commentCore.fetchDouyinComments('7712476279149537481', 0);
  check(
    '抖音评论第一页：空 body 重注册 ttwid 后重试成功，字段归一化正确',
    cPage1.ok === true && cPage1.comments.length === 1 && cPage1.comments[0].cid === '111' &&
      cPage1.comments[0].author.name === '太古兔子' && cPage1.comments[0].diggCount === 5857 &&
      cPage1.comments[0].replyCount === 45 && cPage1.comments[0].ipLabel === '湖南' &&
      cPage1.comments[0].images[0].url === 'https://p26.douyinpic.com/comment.jpg' &&
      cPage1.hasMore === true && cPage1.cursor === 50 && cPage1.total === 542 &&
      commentRegisterCalls === 2,
    JSON.stringify(cPage1)
  );
  check(
    '抖音评论请求带占位 a_bogus 与 ttwid cookie',
    commentReqs.length === 2 &&
      commentReqs.every((r) => r.url.indexOf('a_bogus=AAAA') !== -1 && r.cookie.indexOf('ttwid=1|') === 0),
    JSON.stringify(commentReqs)
  );
  const cPage2 = await commentCore.fetchDouyinComments('7712476279149537481', cPage1.cursor);
  check(
    '抖音评论第二页 cursor 翻页拿到不同评论且 hasMore=false',
    cPage2.ok === true && cPage2.comments[0].cid === '222' && cPage2.hasMore === false,
    JSON.stringify(cPage2)
  );
  const reqCountBeforeBad = commentReqs.length;
  const cBad1 = await commentCore.fetchDouyinComments('abc', 0);
  const cBad2 = await commentCore.fetchDouyinComments('7712476279149537481', -1);
  const cBad3 = await commentCore.fetchDouyinComments('7712476279149537481', 1.5);
  check(
    '抖音评论参数校验：非数字 ID / 负 cursor / 小数 cursor 都报 bad_params 且不发请求',
    [cBad1, cBad2, cBad3].every((r) => r.ok === false && r.errorCode === 'bad_params') &&
      commentReqs.length === reqCountBeforeBad,
    JSON.stringify([cBad1, cBad2, cBad3])
  );
  const emptyCore = createParseCore({
    request: async (opts) => {
      const u = String(opts.url || '');
      if (u.indexOf('ttwid.bytedance.com') !== -1) {
        return {
          statusCode: 200,
          header: {},
          cookies: ['ttwid=' + encodeURIComponent(fakeTtwid('C')) + '; Path=/'],
          data: { status_code: 0 },
        };
      }
      return { statusCode: 200, header: {}, cookies: [], data: '' };
    },
  });
  const cEmpty = await emptyCore.fetchDouyinComments('7712476279149537481', 0);
  check(
    '抖音评论接口持续空 body 时报 comments_unavailable，不假成功',
    cEmpty.ok === false && cEmpty.errorCode === 'comments_unavailable',
    JSON.stringify(cEmpty)
  );
  check(
    'parseDouyinCommentsData 拒绝空 body 与非 0 status_code',
    commentCore.parseDouyinCommentsData('') === null &&
      commentCore.parseDouyinCommentsData(null) === null &&
      commentCore.parseDouyinCommentsData({ status_code: 5, comments: [] }) === null &&
      commentCore.parseDouyinCommentsData({ status_code: 0, comments: [] }).total === 0
  );
  check(
    '抖音解析结果带 noteId（aweme_id）供前端拉评论',
    dyRouterVideo.noteId === '7712476279149537481'
  );
  {
    const rBad = createMockRes();
    await commentsHandler({ method: 'GET', query: { aweme_id: 'abc', cursor: '0' } }, rBad);
    check(
      'api/comments 参数不对返回 400 + bad_params',
      rBad._result().statusCode === 400 && rBad._result().jsonBody.errorCode === 'bad_params',
      JSON.stringify(rBad._result().jsonBody)
    );
    const rMethod = createMockRes();
    await commentsHandler({ method: 'POST', query: {} }, rMethod);
    check('api/comments 非 GET 返回 405', rMethod._result().statusCode === 405);
  }

  console.log('--- 头条/皮皮虾/好看/央视频/腾讯频道评论（mock 接口，离线） ---');
  {
    const reqs = [];
    const ttComment = (id, text, extra) => Object.assign({
      id_str: id,
      text,
      create_time: 1795603478,
      digg_count: 496,
      reply_count: 52,
      publish_loc_info: '河北',
      user_name: '张院长',
      user_id: 4041434849612979,
      user_profile_image_url: 'https://p3-sign.toutiaoimg.com/avatar.jpg',
      large_image_list: [{ url: 'https://p3-sign.toutiaoimg.com/cmt.jpg', width: 800, height: 600 }],
      thumb_image_list: [],
      reply_list: [],
    }, extra || {});
    const multiCore = createParseCore({
      request: async (opts) => {
        const u = String(opts.url || '');
        reqs.push({ url: u, method: opts.method, header: opts.header || {}, data: opts.data });
        if (u.indexOf('api.toutiaoapi.com/article/v4/tab_comments/') !== -1) {
          const gid = (u.match(/group_id=(\d+)/) || [])[1];
          const aid = (u.match(/[?&]aid=(\d+)/) || [])[1];
          const offset = Number((u.match(/[?&]offset=(\d+)/) || [])[1] || 0);
          const isPpx = gid === '7608926756656912678';
          return {
            statusCode: 200, header: {}, cookies: [],
            data: {
              err_no: 0,
              total_number: isPpx ? 216 : 1360,
              has_more: offset === 0,
              offset: offset + 50,
              data: [{
                comment: ttComment(
                  offset === 0 ? '7712058197087142719' : '7712548829480370982',
                  offset === 0 ? '第一页<b>评论</b>' : '第二页评论',
                  isPpx ? { publish_loc_info: '', user_name: '带花刺的黄瓜', reply_count: 31 } : {}
                ),
              }],
            },
          };
        }
        if (u.indexOf('www.toutiao.com/2/comment/v2/reply_list/') !== -1) {
          const offset = Number((u.match(/[?&]offset=(\d+)/) || [])[1] || 0);
          return {
            statusCode: 200, header: {}, cookies: [],
            data: {
              err_no: 0,
              data: {
                total_count: 52,
                has_more: offset === 0,
                data: [{
                  id_str: offset === 0 ? '7712105602616722204' : '7712105602616722205',
                  content: offset === 0 ? '楼中楼回复' : '第二页回复',
                  create_time: 1795614519,
                  digg_count: 81,
                  publish_loc_info: '北京',
                  user: { name: 'AdiósBella', avatar_url: 'https://p3-sign.toutiaoimg.com/r.jpg', user_id: 123 },
                  large_image_list: [],
                  reply_to_comment: { user: { name: '张院长' } },
                }],
              },
            },
          };
        }
        if (u.indexOf('haokan.baidu.com/haokan/ui-web/comment/get') !== -1) {
          const pn = Number((u.match(/[?&]pn=(\d+)/) || [])[1] || 1);
          const mk = (id, text, extra) => Object.assign({
            reply_id: id,
            uname: 'longning3312',
            avatar: 'https://himg.bdimg.com/sys/portrait/item/x.jpg',
            content: text,
            like_count: '161',
            reply_count: '8',
            create_time: '1796994631',
            area: '福建',
            image_list: [{ url: 'https://pics1.baidu.com/cmt.jpg', width: 640, height: 480 }],
            reply_list: [{
              reply_id: id + 'r',
              uname: '占清逸4U',
              avatar: 'https://himg.bdimg.com/sys/portrait/item/y.jpg',
              content: '内嵌回复',
              like_count: '10',
              reply_count: '0',
              create_time: '1796993970',
              area: '山东',
              receiver_name: 'longning3312',
              image_list: null,
              reply_list: [],
            }],
          }, extra || {});
          return {
            statusCode: 200, header: {}, cookies: [],
            data: {
              status: 0,
              data: {
                comment_count: '67',
                is_over: pn >= 2,
                list: [mk(pn === 1 ? '1134020561904251808' : '1134082954604739406', pn === 1 ? '好看第一页' : '好看第二页')],
              },
            },
          };
        }
        if (u.indexOf('comment.yangshipin.cn/web/video_comment_list') !== -1) {
          if (u.indexOf('vid=k000082c063') !== -1) {
            // 线上实测的 0 评论形状：errCode=0 + commentNum=0，无 comments 数组。
            return {
              statusCode: 200, header: {}, cookies: [],
              data: { ret: 0, msg: 'ok.', data: { errCode: 0, errMsg: 'ok', paging: { hasNextPage: 0, layoutType: 0, hasPrePage: 0 }, targetId: '1009528370', commentNum: 0 } },
            };
          }
          const cursor = decodeURIComponent((u.match(/pageContext=([^&]*)/) || [])[1] || '');
          const first = !cursor;
          return {
            statusCode: 200, header: {}, cookies: [],
            data: {
              ret: 0,
              data: {
                errCode: 0,
                commentNum: 50,
                paging: { hasNextPage: first ? 1 : 0, pageContext: first ? '7163514381686920776' : '7163438172073298925' },
                comments: [{
                  commentId: first ? '7188928089695048700' : '7163495146135978952',
                  time: 1713974020,
                  content: first ? '央视频第一页' : '央视频第二页',
                  up: 3,
                  repnum: 2,
                  userinfo: { nickname: '茵茵tern', headImgUrl: 'https://pic.yangshipin.cn/headimg/x.jpg', vuid: 0 },
                }],
              },
            },
          };
        }
        if (u.indexOf('pd.qq.com/bs/gotrpc/noauth/') !== -1) {
          const body = opts.data || {};
          const first = !body.attchInfo;
          const mkPindao = (id, text, extra) => Object.assign({
            id,
            replyCount: 1,
            vecReply: [{
              id: id + '-reply',
              replyCount: 0,
              vecReply: [],
              likeInfo: { count: 2 },
              createTime: '1781321500',
              images: [],
              postUser: { nick: '回复者', icon: { iconUrl: 'https://thirdqq.qlogo.cn/g?b=oidb&k=r' } },
              richContents: {
                ip_location_province: '北京',
                images: [],
                contents: [{ text_content: { text: '内嵌回复' } }],
                sticker: null,
              },
            }],
            likeInfo: { count: 5 },
            createTime: '1781321438',
            images: [],
            postUser: { nick: '痛みを感じろ', icon: { iconUrl: 'https://thirdqq.qlogo.cn/g?b=oidb&k=x' } },
            richContents: {
              ip_location_province: '广东',
              images: [],
              contents: [{ text_content: { text } }, { text_content: { text: '[动画表情]' } }],
              sticker: {
                custom_face: {
                  origin_image_url: 'https://channelr.photo.store.qq.com/psc?/channel/x!/o',
                  pic_width: 240,
                  pic_height: 240,
                },
              },
            },
          }, extra || {});
          return {
            statusCode: 200, header: {}, cookies: [],
            data: {
              retcode: 0,
              data: {
                totalNum: 21,
                isFinish: first ? 0 : 1,
                attchInfo: first ? 'pageNum=2&feedCloud=&commentRankSys=%7B%22pn%22%3A0%7D' : 'pageNum=3',
                vecComment: first ? [mkPindao('c_abcX60', '嗨喽，是我，管理员')] : [],
              },
            },
          };
        }
        throw new Error('unexpected multi-comments mock url: ' + u);
      },
      platform: 'web',
    });

    const tt1 = await multiCore.fetchToutiaoComments('7711944642048148022', 0);
    check('头条评论第一页字段归一（IP/图片/HTML 清洗）',
      tt1.ok === true && tt1.total === 1360 && tt1.hasMore === true && tt1.cursor === 50 &&
      tt1.comments[0].author.name === '张院长' && tt1.comments[0].ipLabel === '河北' &&
      tt1.comments[0].text === '第一页评论' && tt1.comments[0].images[0].url.indexOf('toutiaoimg.com') !== -1,
      JSON.stringify(tt1));
    const tt2 = await multiCore.fetchToutiaoComments('7711944642048148022', tt1.cursor);
    check('头条评论第二页 offset 翻页',
      tt2.ok === true && tt2.comments[0].cid === '7712548829480370982' && tt2.hasMore === false,
      JSON.stringify(tt2));
    const ttR1 = await multiCore.fetchToutiaoComments('7711944642048148022', 0, '7712058197087142719');
    check('头条楼中楼回复原文可拉（作者/IP/回复对象）',
      ttR1.ok === true && ttR1.total === 52 && ttR1.hasMore === true &&
      ttR1.comments[0].text === '楼中楼回复' && ttR1.comments[0].author.name === 'AdiósBella' &&
      ttR1.comments[0].ipLabel === '北京' && ttR1.comments[0].replyToName === '张院长',
      JSON.stringify(ttR1));
    const ttR2 = await multiCore.fetchToutiaoComments('7711944642048148022', ttR1.cursor, '7712058197087142719');
    check('头条楼中楼第二页', ttR2.ok === true && ttR2.comments[0].text === '第二页回复' && ttR2.hasMore === false, JSON.stringify(ttR2));

    const ppx1 = await multiCore.fetchPipixiaComments('7608926756656912678', 0);
    const ppxReq = reqs.filter((r) => r.url.indexOf('group_id=7608926756656912678') !== -1).pop();
    check('皮皮虾评论走 aid=1319（aid=13 返回 0）',
      ppx1.ok === true && ppx1.total === 216 && ppxReq && ppxReq.url.indexOf('aid=1319') !== -1 &&
      ppx1.comments[0].ipLabel === '',
      JSON.stringify({ ppx1, url: ppxReq && ppxReq.url }));
    const ppxR = await multiCore.fetchPipixiaComments('7608926756656912678', 0, '7609279391511610162');
    const ppxRReq = reqs.filter((r) => r.url.indexOf('reply_list') !== -1).pop();
    check('皮皮虾楼中楼回复原文可拉且 aid=1319',
      ppxR.ok === true && ppxR.comments.length === 1 && ppxRReq.url.indexOf('aid=1319') !== -1,
      JSON.stringify(ppxR));

    const hk1 = await multiCore.fetchHaokanComments('13908611335223217477', 0);
    check('好看评论第一页（省份/图片/内嵌回复）',
      hk1.ok === true && hk1.total === 67 && hk1.hasMore === true && hk1.cursor === 2 &&
      hk1.comments[0].ipLabel === '福建' && hk1.comments[0].images.length === 1 &&
      hk1.comments[0].replies.length === 1 && hk1.comments[0].replies[0].text === '内嵌回复' &&
      hk1.comments[0].replies[0].replyToName === 'longning3312',
      JSON.stringify(hk1));
    const hk2 = await multiCore.fetchHaokanComments('13908611335223217477', hk1.cursor);
    check('好看评论第二页 pn 翻页到底',
      hk2.ok === true && hk2.comments[0].text === '好看第二页' && hk2.hasMore === false,
      JSON.stringify(hk2));

    const ys1 = await multiCore.fetchYangshipinComments('e000087we8m', '');
    check('央视频评论第一页 pageContext 游标',
      ys1.ok === true && ys1.total === 50 && ys1.hasMore === true &&
      ys1.cursor === '7163514381686920776' && ys1.comments[0].replyCount === 2 &&
      ys1.comments[0].author.avatar.indexOf('pic.yangshipin.cn') !== -1,
      JSON.stringify(ys1));
    const ys2 = await multiCore.fetchYangshipinComments('e000087we8m', ys1.cursor);
    check('央视频评论第二页游标翻页',
      ys2.ok === true && ys2.comments[0].text === '央视频第二页' && ys2.hasMore === false,
      JSON.stringify(ys2));
    const ys0 = await multiCore.fetchYangshipinComments('k000082c063', '');
    check('央视频 0 评论（无 comments 数组）是成功空列表，不报错',
      ys0.ok === true && ys0.total === 0 && ys0.comments.length === 0 && ys0.hasMore === false,
      JSON.stringify(ys0));
    check('第一批各平台 0 评论缺数组形状都按成功空列表处理',
      multiCore.parseToutiaoCommentsData({ err_no: 0, total_number: 0 }, 0).total === 0 &&
      multiCore.parseToutiaoRepliesData({ err_no: 0, data: { total_count: 0 } }, 0).total === 0 &&
      multiCore.parseHaokanCommentsData({ status: 0, data: { comment_count: 0 } }, 1).total === 0 &&
      multiCore.parsePindaoCommentsData({ retcode: 0, data: { totalNum: 0 } }).total === 0 &&
      multiCore.parseYangshipinCommentsData({ data: { errCode: 0, commentNum: 5 } }) === null);

    const pd1 = await multiCore.fetchPindaoComments(
      'B_76271d6a084e06001441152208377611990X60', 'pd00101699', '144115220837761199', ''
    );
    const pdReq = reqs.filter((r) => r.url.indexOf('GetFeedComments') !== -1).pop();
    check('腾讯频道评论第一页（IP/表情图/内嵌回复/占位词清理）',
      pd1.ok === true && pd1.total === 21 && pd1.hasMore === true &&
      pd1.comments[0].text === '嗨喽，是我，管理员' && pd1.comments[0].ipLabel === '广东' &&
      pd1.comments[0].images[0].url.indexOf('channelr.photo.store.qq.com') !== -1 &&
      pd1.comments[0].replies.length === 1 && pd1.comments[0].replies[0].text === '内嵌回复',
      JSON.stringify(pd1));
    check('腾讯频道评论请求头/body 口径（AppId/x-oidb/guild_number，无布尔字段）',
      !!pdReq && pdReq.header['X-QQ-Client-AppId'] === '537246381' &&
      String(pdReq.header['x-oidb']).indexOf('0x110d') !== -1 &&
      pdReq.data.channelSign.guild_number === 'pd00101699' &&
      pdReq.data.userId === '144115220837761199' &&
      !('needInsertComment' in pdReq.data) && !('render_sticker' in pdReq.data),
      JSON.stringify(pdReq && { header: pdReq.header, data: pdReq.data }));
    const pd2 = await multiCore.fetchPindaoComments(
      'B_76271d6a084e06001441152208377611990X60', 'pd00101699', '', pd1.cursor
    );
    const pdReq2 = reqs.filter((r) => r.url.indexOf('GetFeedComments') !== -1).pop();
    check('腾讯频道评论 attchInfo 翻页且 userId 可省略',
      pd2.ok === true && pd2.comments.length === 0 && pd2.hasMore === false &&
      pdReq2.data.attchInfo === pd1.cursor && !('userId' in pdReq2.data),
      JSON.stringify(pd2));

    const badCalls = [
      await multiCore.fetchToutiaoComments('abc', 0),
      await multiCore.fetchPipixiaComments('7608926756656912678', -1),
      await multiCore.fetchHaokanComments('abc', 0),
      await multiCore.fetchYangshipinComments('e000087we8m', 'bad cursor!'),
      await multiCore.fetchPindaoComments('B_xyz', 'pd00101699', '', ''),
      await multiCore.fetchPindaoComments('B_76271d6a084e06001441152208377611990X60', '', '', ''),
    ];
    check('五平台评论参数校验都报 bad_params',
      badCalls.every((r) => r.ok === false && r.errorCode === 'bad_params'),
      JSON.stringify(badCalls));
    check('五平台评论纯解析拒绝坏形状',
      multiCore.parseToutiaoCommentsData({ err_no: 1, data: [] }, 0) === null &&
      multiCore.parseToutiaoRepliesData({ data: {} }, 0) === null &&
      multiCore.parseHaokanCommentsData({ status: 1, data: { list: [] } }, 1) === null &&
      multiCore.parseYangshipinCommentsData({ data: { errCode: 1, comments: [] } }) === null &&
      multiCore.parsePindaoCommentsData({ retcode: 10000, data: {} }) === null);

    for (const q of [
      { platform: 'toutiao', note_id: 'abc', cursor: '0' },
      { platform: 'pipixia', note_id: 'abc', cursor: '0' },
      { platform: 'haokan', note_id: 'abc', cursor: '0' },
      { platform: 'yangshipin', note_id: 'bad id!', cursor: '' },
      { platform: 'pindao', feed_id: 'B_xyz', guild_number: 'pd00101699', cursor: '' },
      { platform: 'nope', note_id: '1', cursor: '0' },
    ]) {
      const r = createMockRes();
      await commentsHandler({ method: 'GET', query: q }, r);
      check('api/comments 分发参数校验 ' + q.platform,
        r._result().statusCode === 400 && r._result().jsonBody.errorCode === 'bad_params',
        JSON.stringify(r._result()));
    }
  }

  console.log('--- B站/微博/最右/绿洲/美拍热评（mock 接口，离线） ---');
  {
    const reqs = [];
    let weiboMintCount = 0;
    const biliComment = (rpid, text, extra) => Object.assign({
      rpid_str: rpid,
      ctime: 1795603478,
      like: 4680,
      rcount: 127,
      member: { mid: 12345, uname: '粉碎希望卿', avatar: 'https://i0.hdslb.com/bfs/face/x.jpg' },
      content: {
        message: text,
        pictures: [{ img_src: 'https://i0.hdslb.com/bfs/new_dyn/cmt.jpg', img_width: 800, img_height: 600 }],
      },
      replies: [{
        rpid_str: rpid + '1',
        ctime: 1795603500,
        like: 12,
        rcount: 0,
        member: { mid: 678, uname: '内嵌回复者', avatar: 'https://i0.hdslb.com/bfs/face/y.jpg' },
        content: { message: '内嵌楼中楼', pictures: [] },
        replies: null,
      }],
    }, extra || {});
    const hotCore = createParseCore({
      request: async (opts) => {
        const u = String(opts.url || '');
        reqs.push({ url: u, method: opts.method, header: opts.header || {}, data: opts.data });
        if (u.indexOf('api.bilibili.com/x/frontend/finger/spi') !== -1) {
          return {
            statusCode: 200, header: {}, cookies: [],
            data: { code: 0, data: { b_3: '4CE0F791-1234-5678-9ABC-DEF012345678infoc', b_4: '' } },
          };
        }
        if (u.indexOf('api.bilibili.com/x/web-interface/view') !== -1) {
          return {
            statusCode: 200, header: {}, cookies: [],
            data: { code: 0, data: { aid: 117677758616968, bvid: 'BV1dhyrzME9J' } },
          };
        }
        if (u.indexOf('api.bilibili.com/x/v2/reply/reply') !== -1) {
          const pn = Number((u.match(/[?&]pn=(\d+)/) || [])[1] || 1);
          return {
            statusCode: 200, header: {}, cookies: [],
            data: {
              code: 0,
              data: {
                page: { num: pn, size: 20, count: 127 },
                replies: pn <= 2
                  ? [biliComment('90000000000' + pn, '楼中楼第' + pn + '页', { rcount: 0, replies: null })]
                  : null,
              },
            },
          };
        }
        if (u.indexOf('api.bilibili.com/x/v2/reply?') !== -1) {
          return {
            statusCode: 200, header: {}, cookies: [],
            data: {
              code: 0,
              data: {
                page: { num: 1, size: 20, count: 4202, acount: 4202 },
                replies: [
                  biliComment('321906073025', '热门第一条'),
                  biliComment('321906073026', '热门第二条', { rcount: 3 }),
                  biliComment('321906073027', '热门第三条', { rcount: 0, replies: null }),
                ],
              },
            },
          };
        }
        if (u.indexOf('visitor.passport.weibo.cn/visitor/genvisitor2') !== -1) {
          weiboMintCount++;
          return {
            statusCode: 200, header: {}, cookies: [],
            data: 'visitor_gray_callback({"retcode":20000000,"data":{"sub":"SUBVAL' +
              weiboMintCount + '","subp":"SUBPVAL"}})',
          };
        }
        if (u.indexOf('m.weibo.cn/api/comments/show') !== -1) {
          const page = Number((u.match(/[?&]page=(\d+)/) || [])[1] || 1);
          const mkWb = (id, text) => ({
            id,
            created_at: '2025-10-18',
            source: '河南',
            text,
            like_counts: 7,
            reply_id: 5156077880480704,
            reply_text: '原帖评论<a href="https://m.weibo.cn/n/x">@某人</a>',
            user: {
              id: 8006307070,
              screen_name: '月月牙儿',
              profile_image_url: 'https://tvax2.sinaimg.cn/crop/x.jpg',
            },
          });
          return {
            statusCode: 200, header: {}, cookies: [],
            data: JSON.stringify({
              ok: 1,
              data: {
                total_number: 1435,
                max: 144,
                data: [mkWb(5223195898810500 + page, '微博第' + page + '页<a href="https://m.weibo.cn/n/y">@於下青</a> 评论')],
              },
            }),
          };
        }
        if (u.indexOf('h5.izuiyou.com/hybrid/api/post/detail_h5') !== -1) {
          const zySub = {
            id: 1190212158, mid: 111, mname: '韩金龙的小燕子', avatar: 2542292005,
            avatar_urls: { aspect_low: { urls: ['http://tbfile.izuiyou.com/account/avatar/id/2542292005/sz/228'] } },
            review: '笑死人不犯法？', likes: 51, sname: '保卫地球.', subreviewcnt: 0, subreview: [],
          };
          return {
            statusCode: 200, header: {}, cookies: [],
            data: {
              ret: 1,
              data: {
                post: { reviews: 3694 },
                hotreviews: [{
                  id: 1188242886, pid: 130327684, mid: 169123217, mname: '保卫地球.',
                  avatar: 2465397414,
                  avatar_urls: { aspect_low: { urls: ['http://bd-tbfile.izuiyou.com/account/avatar/id/2465397414/sz/228'] } },
                  review: '这个这个！', likes: 31020, subreviewcnt: 604, ct: 1562722034,
                  imgs: [{
                    id: 728317282, w: 512, h: 288,
                    urls: {
                      360: { urls: ['http://web-f01.izuiyou.com/img/frame/id/728317282?w=360'] },
                      540: { urls: ['http://web-f01.izuiyou.com/img/frame/id/728317282?w=540'] },
                      '540_heic': { urls: ['http://web-f01.izuiyou.com/img/frame_heic/id/728317282?w=540'] },
                    },
                  }],
                  subreview: [zySub],
                }],
              },
            },
          };
        }
        if (u.indexOf('m.oasis.weibo.cn/v1/h5/share') !== -1) {
          return {
            statusCode: 200, header: {}, cookies: [],
            data:
              '<div class="status-text">三亚婚纱摄影</div>' +
              '<div class="comments-title"><span>精彩评论</span></div><div class="comments">' +
              '<div class="comment"><img src="https://tvax2.sinaimg.cn/crop/x.jpg?KID=imgbed,tva&amp;Expires=1798210048" class="commenter-avator">' +
              '<div class="comment-info"><div class="commenter">晾衣架卫浴</div>' +
              '<div class="commenter-text">J<span data-time="1598017790000" class="comment-time"></span></div></div>' +
              '<div class="comment-liked"><img src="/static/image/like.png"><div data-num="9" class="liked-num"></div></div></div>' +
              '</div>',
          };
        }
        if (u.indexOf('www.meipai.com/media/') !== -1) {
          return {
            statusCode: 200, header: {}, cookies: [],
            data:
              '<script>window.PHPDATA = {"mediaInfo":{"id":"1132146237","comments_count":261},' +
              '"comment":[{"user":{"id":1654738917,"screen_name":"柠檬a.","avatar":"https://maavatar1.meitudata.com/x.jpg!thumb320"},' +
              '"count":78,"text":"<span class=\\"js-span-a\\">@栗子哥哥</span> ？？？",' +
              '"image":"http://mpcommentpic.zone1.meitudata.com/y.jpg!bthumbs1000","time":"19-08-01 16:29"}]};</script>',
          };
        }
        throw new Error('unexpected hot-comments mock url: ' + u);
      },
      platform: 'web',
    });

    const biliBase = hotCore.parseBilibiliViewData(
      { code: 0, data: { aid: 117677758616968, bvid: 'BV1dhyrzME9J', title: 't', owner: {}, pages: [{ page: 1, cid: 1 }] } },
      'BV1dhyrzME9J', '', 1
    );
    check('B站解析结果带 aid（评论 oid）',
      biliBase.ok === true && biliBase.aid === '117677758616968', JSON.stringify(biliBase));

    const bl1 = await hotCore.fetchBilibiliComments('BV1dhyrzME9J', 0, '', '');
    check('B站热门 3 条（aid 现换、总数、图片、内嵌楼中楼、不假装翻页）',
      bl1.ok === true && bl1.total === 4202 && bl1.comments.length === 3 &&
      bl1.hasMore === false && bl1.aid === '117677758616968' &&
      bl1.comments[0].author.name === '粉碎希望卿' && bl1.comments[0].replyCount === 127 &&
      bl1.comments[0].images[0].url.indexOf('hdslb.com') !== -1 &&
      bl1.comments[0].replies.length === 1 && bl1.comments[0].replies[0].text === '内嵌楼中楼',
      JSON.stringify(bl1));
    const blR1 = await hotCore.fetchBilibiliComments('BV1dhyrzME9J', 0, '321906073025', bl1.aid);
    const blR2 = await hotCore.fetchBilibiliComments('BV1dhyrzME9J', blR1.cursor, '321906073025', bl1.aid);
    check('B站楼中楼全量翻页（127 条，pn 推进）',
      blR1.ok === true && blR1.total === 127 && blR1.hasMore === true && blR1.cursor === 2 &&
      blR2.ok === true && blR2.comments[0].text === '楼中楼第2页' && blR2.hasMore === true,
      JSON.stringify({ blR1, blR2 }));
    check('B站楼中楼 replies=null 是翻到底不是报错',
      hotCore.parseBilibiliCommentsData(
        { code: 0, data: { page: { num: 2, size: 20, count: 19 }, replies: null } }, 2, true
      ).hasMore === false);

    const wb1 = await hotCore.fetchWeiboComments('5155768539808352', 0);
    const wbReq = reqs.filter((r) => r.url.indexOf('api/comments/show') !== -1).pop();
    check('微博评论第一页（现铸访客、IP、HTML 清洗、原评论上下文）',
      wb1.ok === true && wb1.total === 1435 && wb1.hasMore === true && wb1.cursor === 2 &&
      wb1.comments[0].ipLabel === '河南' && wb1.comments[0].text.indexOf('@於下青') !== -1 &&
      wb1.comments[0].text.indexOf('原评论：原帖评论@某人') !== -1 &&
      wb1.comments[0].createTime > 0 && weiboMintCount >= 1 &&
      String(wbReq.header.Cookie || '').indexOf('SUB=SUBVAL') === 0,
      JSON.stringify({ wb1, mint: weiboMintCount }));
    const wb2 = await hotCore.fetchWeiboComments('5155768539808352', wb1.cursor);
    check('微博评论第二页后封顶（第 3 页登录墙，不再翻）',
      wb2.ok === true && wb2.comments[0].text.indexOf('微博第2页') !== -1 && wb2.hasMore === false,
      JSON.stringify(wb2));

    const zy1 = await hotCore.fetchZuiyouComments('130327684', 0);
    check('最右热评（总数、头像、配图取 540、内嵌子回复）',
      zy1.ok === true && zy1.total === 3694 && zy1.hasMore === false &&
      zy1.comments[0].author.name === '保卫地球.' && zy1.comments[0].diggCount === 31020 &&
      zy1.comments[0].replyCount === 604 &&
      zy1.comments[0].author.avatar.indexOf('https://bd-tbfile.izuiyou.com/') === 0 &&
      zy1.comments[0].images.length === 1 && zy1.comments[0].images[0].url.indexOf('w=540') !== -1 &&
      zy1.comments[0].replies.length === 1 && zy1.comments[0].replies[0].replyToName === '保卫地球.',
      JSON.stringify(zy1));

    const oa1 = await hotCore.fetchOasisComments('4497689997350015', 0);
    check('绿洲精彩评论（SSR 现抓、总数不编造给 null）',
      oa1.ok === true && oa1.total === null && oa1.hasMore === false &&
      oa1.comments.length === 1 && oa1.comments[0].author.name === '晾衣架卫浴' &&
      oa1.comments[0].text === 'J' && oa1.comments[0].diggCount === 9 &&
      oa1.comments[0].author.avatar.indexOf('Expires=1798210048') !== -1 &&
      oa1.comments[0].createTime === 1598017790,
      JSON.stringify(oa1));

    const mp1 = await hotCore.fetchMeipaiComments('1132146237', 0);
    check('美拍热评（PHPDATA、总数、图片、HTML 清洗、时间）',
      mp1.ok === true && mp1.total === 261 && mp1.hasMore === false &&
      mp1.comments[0].author.name === '柠檬a.' && mp1.comments[0].diggCount === 78 &&
      mp1.comments[0].text.indexOf('@栗子哥哥') !== -1 &&
      mp1.comments[0].images[0].url.indexOf('https://mpcommentpic.zone1.meitudata.com/') === 0 &&
      mp1.comments[0].createTime === Math.floor(Date.UTC(2019, 7, 1, 16, 29) / 1000) - 8 * 3600,
      JSON.stringify(mp1));
    check('美拍 0 评论缺 comment 数组是成功空列表',
      hotCore.parseMeipaiCommentsData({ mediaInfo: { comments_count: 0 } }).total === 0 &&
      hotCore.parseMeipaiCommentsData({ mediaInfo: { comments_count: 5 } }) === null);

    const hotBadCalls = [
      await hotCore.fetchBilibiliComments('BVbad', 0, '', ''),
      await hotCore.fetchWeiboComments('abc', 0),
      await hotCore.fetchWeiboComments('5155768539808352', 3),
      await hotCore.fetchZuiyouComments('abc', 0),
      await hotCore.fetchOasisComments('abc', 0),
      await hotCore.fetchMeipaiComments('abc', 0),
    ];
    check('五平台热评参数校验都报 bad_params',
      hotBadCalls.every((r) => r.ok === false && r.errorCode === 'bad_params'),
      JSON.stringify(hotBadCalls));
    check('五平台热评纯解析拒绝坏形状',
      hotCore.parseBilibiliCommentsData({ code: -412, data: {} }, 1, false) === null &&
      hotCore.parseWeiboCommentsData({ ok: 0, data: {} }, 1) === null &&
      hotCore.parseZuiyouCommentsData({ ret: -1, data: {} }) === null &&
      hotCore.parseOasisCommentsHtml('<html>blocked</html>') === null &&
      hotCore.parseMeipaiCommentsData({}) === null);

    for (const q of [
      { platform: 'bilibili', note_id: 'BVbad', cursor: '0' },
      { platform: 'weibo', note_id: 'abc', cursor: '0' },
      { platform: 'zuiyou', note_id: 'abc', cursor: '0' },
      { platform: 'oasis', note_id: 'abc', cursor: '0' },
      { platform: 'meipai', note_id: 'abc', cursor: '0' },
    ]) {
      const r = createMockRes();
      await commentsHandler({ method: 'GET', query: q }, r);
      check('api/comments 分发参数校验 ' + q.platform,
        r._result().statusCode === 400 && r._result().jsonBody.errorCode === 'bad_params',
        JSON.stringify(r._result()));
    }
  }

  // ---------- 提取字幕 api/transcribe（硅基流动主 / Groq 备，mock fetch） ----------
  {
    const transcribeHandler = require('../api/transcribe');
    const realFetch = global.fetch;
    const realSfKey = process.env.SILICONFLOW_API_KEY;
    const realGroqKey = process.env.GROQ_API_KEY;
    const mkReq = (over) => Object.assign({
      method: 'POST',
      headers: { origin: 'https://easydownload.xiaofucode.com', 'x-forwarded-for': '1.2.3.4' },
      body: { url: 'https://v.douyin.com/video.mp4' },
      socket: { remoteAddress: '1.2.3.4' },
    }, over || {});
    const groqOk = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        text: ' 你好世界 第二句 ',
        duration: 12.5,
        segments: [
          { start: 0, end: 2.34, text: ' 你好世界 ' },
          { start: 2.34, end: 5, text: '第二句' },
          { start: 5, end: 6, text: '  ' },
        ],
      }),
      text: async () => '',
    });
    // 硅基流动通道的下载响应（视频直链）和转写响应
    const downloadOk = (bytes) => async () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k === 'content-type' ? 'video/mp4' : k === 'content-length' ? String(bytes || 1024) : null) },
      arrayBuffer: async () => new ArrayBuffer(bytes || 1024),
      text: async () => '',
    });
    const sfOk = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ text: '<|zh|><|HAPPY|>你好世界。这是第二句！还有第三句；完了…', duration: 9 }),
      text: async () => '',
    });
    const sfErr = (status) => async () => ({
      ok: false, status, json: async () => ({}), text: async () => 'upstream error',
    });
    try {
      // 硅基流动正常转写：下载直链 + multipart 上传 + 清洗标签 + 按标点切句、无时间戳
      process.env.SILICONFLOW_API_KEY = 'sf-test-key';
      delete process.env.GROQ_API_KEY;
      transcribeHandler._resetRateLimit();
      const sfCalls = [];
      global.fetch = async (u, opts) => {
        sfCalls.push({ u, opts });
        return String(u).includes('siliconflow') ? sfOk() : downloadOk()();
      };
      const rSf = createMockRes();
      await transcribeHandler(mkReq(), rSf);
      const sfBody = rSf._result().jsonBody;
      check(
        'api/transcribe 硅基流动转写：清洗 <|..|> 标签、按标点切句、start/end 为 null、provider 标记',
        rSf._result().statusCode === 200 && sfBody.ok === true && sfBody.provider === 'siliconflow' &&
          sfBody.text === '你好世界。这是第二句！还有第三句；完了…' &&
          sfBody.segments.length === 4 &&
          sfBody.segments[0].text === '你好世界。' && sfBody.segments[0].start === null &&
          sfBody.segments[3].text === '完了…' && sfBody.duration === 9,
        JSON.stringify(sfBody)
      );
      const sfUpload = sfCalls.find((c) => String(c.u).includes('siliconflow'));
      const sfFile = sfUpload && sfUpload.opts.body.get('file');
      check(
        'api/transcribe 硅基流动请求形态：.cn 域名 + Bearer + multipart file(video.mp4) + SenseVoiceSmall',
        sfCalls.length === 2 && sfCalls[0].u === 'https://v.douyin.com/video.mp4' &&
          sfUpload.u === 'https://api.siliconflow.cn/v1/audio/transcriptions' &&
          sfUpload.opts.headers.Authorization === 'Bearer sf-test-key' &&
          sfUpload.opts.body.get('model') === 'FunAudioLLM/SenseVoiceSmall' &&
          sfFile && sfFile.name === 'video.mp4' && sfFile.type === 'video/mp4' && sfFile.size === 1024,
        JSON.stringify(sfCalls.map((c) => c.u))
      );

      // 双通道优先级：两个 key 都有时走硅基流动，不调 Groq
      process.env.GROQ_API_KEY = 'groq-test-key';
      transcribeHandler._resetRateLimit();
      const bothCalls = [];
      global.fetch = async (u, opts) => {
        bothCalls.push(String(u));
        return String(u).includes('siliconflow') ? sfOk() : downloadOk()();
      };
      const rBoth = createMockRes();
      await transcribeHandler(mkReq(), rBoth);
      check(
        'api/transcribe 双 key 时优先硅基流动',
        rBoth._result().jsonBody.provider === 'siliconflow' &&
          !bothCalls.some((u) => u.includes('groq.com')),
        JSON.stringify(bothCalls)
      );

      // 硅基流动下载超限 / 下载失败
      delete process.env.GROQ_API_KEY;
      transcribeHandler._resetRateLimit();
      global.fetch = async (u) => (String(u).includes('siliconflow') ? sfOk() : downloadOk(60 * 1024 * 1024)());
      const rTooLarge = createMockRes();
      await transcribeHandler(mkReq(), rTooLarge);
      global.fetch = async () => { throw new Error('network down'); };
      const rDlFail = createMockRes();
      await transcribeHandler(mkReq(), rDlFail);
      check(
        'api/transcribe 硅基流动下载超 50MB 返回 transcribe_too_large，下载失败返回 transcribe_fetch_failed',
        rTooLarge._result().statusCode === 413 &&
          rTooLarge._result().jsonBody.errorCode === 'transcribe_too_large' &&
          rDlFail._result().jsonBody.errorCode === 'transcribe_fetch_failed',
        JSON.stringify([rTooLarge._result().jsonBody, rDlFail._result().jsonBody])
      );

      // 硅基流动错误映射：400 格式 / 401 key 或实名 / 429 额度
      transcribeHandler._resetRateLimit();
      const sfErrFetch = (status) => async (u) =>
        (String(u).includes('siliconflow') ? sfErr(status)() : downloadOk()());
      global.fetch = sfErrFetch(400);
      const rSf400 = createMockRes();
      await transcribeHandler(mkReq(), rSf400);
      global.fetch = sfErrFetch(401);
      const rSf401 = createMockRes();
      await transcribeHandler(mkReq(), rSf401);
      global.fetch = sfErrFetch(429);
      const rSf429 = createMockRes();
      await transcribeHandler(mkReq(), rSf429);
      check(
        'api/transcribe 硅基流动 400/401/429 映射 fetch_failed/not_configured/quota',
        rSf400._result().jsonBody.errorCode === 'transcribe_fetch_failed' &&
          rSf401._result().jsonBody.errorCode === 'transcribe_not_configured' &&
          rSf429._result().jsonBody.errorCode === 'transcribe_quota',
        JSON.stringify([rSf400._result().jsonBody, rSf401._result().jsonBody, rSf429._result().jsonBody])
      );

      // Groq 备用通道：只有 GROQ_API_KEY 时走 Groq，带时间戳
      delete process.env.SILICONFLOW_API_KEY;
      process.env.GROQ_API_KEY = 'test-key';
      transcribeHandler._resetRateLimit();
      let groqCall = null;
      global.fetch = async (u, opts) => { groqCall = { u, opts }; return groqOk(); };
      const rOk = createMockRes();
      await transcribeHandler(mkReq(), rOk);
      const okBody = rOk._result().jsonBody;
      check(
        'api/transcribe Groq 备用通道归一化（去空段、trim、duration、provider）',
        rOk._result().statusCode === 200 && okBody.ok === true && okBody.provider === 'groq' &&
          okBody.text === '你好世界 第二句' && okBody.duration === 12.5 &&
          okBody.segments.length === 2 && okBody.segments[0].text === '你好世界' &&
          okBody.segments[1].start === 2.34,
        JSON.stringify(okBody)
      );
      check(
        'api/transcribe 调 Groq 用 url 直链 + Bearer + verbose_json 分段时间戳',
        groqCall && groqCall.u === 'https://api.groq.com/openai/v1/audio/transcriptions' &&
          groqCall.opts.headers.Authorization === 'Bearer test-key' &&
          groqCall.opts.body.get('url') === 'https://v.douyin.com/video.mp4' &&
          groqCall.opts.body.get('model') === 'whisper-large-v3' &&
          groqCall.opts.body.get('language') === 'zh' &&
          groqCall.opts.body.get('response_format') === 'verbose_json' &&
          groqCall.opts.body.get('timestamp_granularities[]') === 'segment',
        groqCall ? String(groqCall.u) : 'no call'
      );

      // 两个 key 都没配：明确 not_configured，不发请求
      delete process.env.GROQ_API_KEY;
      transcribeHandler._resetRateLimit();
      let fetchCalls = 0;
      global.fetch = async () => { fetchCalls++; return groqOk(); };
      const rNoKey = createMockRes();
      await transcribeHandler(mkReq(), rNoKey);
      check(
        'api/transcribe 双 key 都没配返回 transcribe_not_configured 且不发请求',
        rNoKey._result().statusCode === 503 &&
          rNoKey._result().jsonBody.errorCode === 'transcribe_not_configured' && fetchCalls === 0,
        JSON.stringify(rNoKey._result().jsonBody)
      );

      // Origin 防护：无 origin / 外站 origin 都拒绝，本地放行（硅基流动通道）
      process.env.SILICONFLOW_API_KEY = 'sf-test-key';
      transcribeHandler._resetRateLimit();
      global.fetch = async (u) => (String(u).includes('siliconflow') ? sfOk() : downloadOk()());
      const rNoOrigin = createMockRes();
      await transcribeHandler(mkReq({ headers: { 'x-forwarded-for': '1.2.3.4' } }), rNoOrigin);
      const rForeign = createMockRes();
      await transcribeHandler(mkReq({
        headers: { origin: 'https://evil.example.com', 'x-forwarded-for': '1.2.3.4' },
      }), rForeign);
      const rLocal = createMockRes();
      await transcribeHandler(mkReq({
        headers: { referer: 'http://localhost:3000/', 'x-forwarded-for': '1.2.3.5' },
      }), rLocal);
      check(
        'api/transcribe 无/外站 Origin 返回 403 forbidden_origin，本地开发放行',
        rNoOrigin._result().statusCode === 403 &&
          rNoOrigin._result().jsonBody.errorCode === 'forbidden_origin' &&
          rForeign._result().statusCode === 403 &&
          rLocal._result().statusCode === 200,
        JSON.stringify([rNoOrigin._result(), rForeign._result(), rLocal._result().statusCode])
      );

      // 参数校验：http / 缺 url / 非 POST
      transcribeHandler._resetRateLimit();
      const rHttp = createMockRes();
      await transcribeHandler(mkReq({ body: { url: 'http://example.com/v.mp4' } }), rHttp);
      const rMissing = createMockRes();
      await transcribeHandler(mkReq({ body: {} }), rMissing);
      const rGet = createMockRes();
      await transcribeHandler(mkReq({ method: 'GET' }), rGet);
      check(
        'api/transcribe 参数校验：http/缺 url 返回 400 bad_params，非 POST 返回 405',
        rHttp._result().statusCode === 400 && rHttp._result().jsonBody.errorCode === 'bad_params' &&
          rMissing._result().statusCode === 400 && rGet._result().statusCode === 405,
        JSON.stringify([rHttp._result().jsonBody, rMissing._result().jsonBody, rGet._result().statusCode])
      );

      // IP 限流：同 IP 一小时 20 次，第 21 次 429 且不再下载/转写
      transcribeHandler._resetRateLimit();
      let okCalls = 0;
      global.fetch = async (u) => {
        okCalls++;
        return String(u).includes('siliconflow') ? sfOk() : downloadOk()();
      };
      let lastStatus = 0;
      for (let i = 0; i < 21; i++) {
        const r = createMockRes();
        await transcribeHandler(mkReq(), r);
        lastStatus = r._result().statusCode;
        if (i === 20) {
          check(
            'api/transcribe 同 IP 第 21 次返回 429 rate_limited 且不再调上游',
            lastStatus === 429 && r._result().jsonBody.errorCode === 'rate_limited' && okCalls === 40,
            JSON.stringify({ lastStatus, okCalls })
          );
        }
      }
    } finally {
      global.fetch = realFetch;
      if (realSfKey === undefined) delete process.env.SILICONFLOW_API_KEY;
      else process.env.SILICONFLOW_API_KEY = realSfKey;
      if (realGroqKey === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = realGroqKey;
      transcribeHandler._resetRateLimit();
    }
  }

  console.log('---');
  console.log('通过 ' + passes + ' 项，失败 ' + failures + ' 项');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error('单测出错：', e);
  process.exit(2);
});

