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
      throw new Error('unexpected intl mock url: ' + u);
    },
    platform: 'web',
  });

  // 微信视频号校验
  check('detectPlatform 识别微信视频号域名', intlCore.detectPlatform('https://channels.weixin.qq.com/platform/post/123') === 'channels');
  const chRes = await intlCore.parseNote('https://finder.video.qq.com/251/20302/stodownload?encfilekey=abc');
  check('微信视频号诚实返回 channels_unsupported', chRes.ok === false && chRes.errorCode === 'channels_unsupported', JSON.stringify(chRes));
  {
    const rCh = createMockRes();
    await parseHandler({ method: 'POST', body: { input: 'https://channels.weixin.qq.com/platform/post/123' } }, rCh);
    check('api/parse 对视频号返回 200 + channels_unsupported', rCh._result().statusCode === 200 && rCh._result().jsonBody.errorCode === 'channels_unsupported');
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

  console.log('---');
  console.log('通过 ' + passes + ' 项，失败 ' + failures + ' 项');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error('单测出错：', e);
  process.exit(2);
});

