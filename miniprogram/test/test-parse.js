'use strict';
/**
 * 小程序版解析核心单测：node test/test-parse.js
 *
 * 用 mock wx 加载 utils/parse.js，跑合成数据用例：
 * 抖音图文、动图 url_list 与 opaque vid 两种、视频帖、小红书 imageList、
 * 图片文件头尺寸解析、\u002F 转义、快手三种链接形态 / 转义 JSON / 反爬 JSON / 图集不支持、
 * 哔哩哔哩 b23.tv 短链识别 / BV 提取 / view 返回解析 / 多 P cid / playurl 单文件 MP4 取流 /
 * 匿名画质上限处理（按实际返回写，不写死）、微博三种链接形态 / bid→mid 换算 /
 * mblog 解析（文案/作者/pics/video 优先级链）/ 长文 / 转发帖 / >9 图重调 /
 * 访客 302 时的明确处理 / 418 退避。
 * 最后用真实链接调一次 Vercel 兜底接口，只记录结果（沙箱是机房 IP，
 * 调用失败是已知现象，不作为通过/失败判定）。
 */

let failures = 0;
let passes = 0;

function check(name, cond, extra) {
  if (cond) {
    passes++;
    console.log('PASS  ' + name);
  } else {
    failures++;
    console.log('FAIL  ' + name + (extra ? '  ' + extra : ''));
  }
}

// ---------- 合成图片文件头 ----------

function jpegHeader(width, height) {
  const bytes = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10];
  for (let i = 0; i < 14; i++) bytes.push(0x00);
  bytes.push(
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff
  );
  for (let i = 0; i < 8; i++) bytes.push(0x00);
  return new Uint8Array(bytes);
}

function pngHeader(width, height) {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
  b[16] = (width >> 24) & 0xff; b[17] = (width >> 16) & 0xff;
  b[18] = (width >> 8) & 0xff; b[19] = width & 0xff;
  b[20] = (height >> 24) & 0xff; b[21] = (height >> 16) & 0xff;
  b[22] = (height >> 8) & 0xff; b[23] = height & 0xff;
  return b;
}

function webpHeader(width, height) {
  const b = new Uint8Array(30);
  const ascii = (s, o) => {
    for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i);
  };
  ascii('RIFF', 0);
  ascii('WEBP', 8);
  ascii('VP8X', 12);
  const w = width - 1;
  const h = height - 1;
  b[24] = w & 0xff; b[25] = (w >> 8) & 0xff; b[26] = (w >> 16) & 0xff;
  b[27] = h & 0xff; b[28] = (h >> 8) & 0xff; b[29] = (h >> 16) & 0xff;
  return b;
}

// ---------- 合成页面数据 ----------

const DOUYIN_ROUTER = {
  a: {
    item_list: [
      {
        aweme_id: '7712788265308584522',
        desc: '是落叶说秋天真好看。#秋日银杏 #秋天',
        author: {
          nickname: '呆呆颠',
          uid: '12345',
          avatar_thumb: { url_list: ['https://avatar.example.com/d.jpg'] },
        },
        images: [
          {
            url_list: ['https://douyinpic.example.com/1760x3011.webp'],
            width: 1760,
            height: 3011,
          },
        ],
        music: { play_url: { url_list: ['https://music.example.com/bgm.mp3'] } },
        create_time: 1760000000,
      },
    ],
  },
};
const DOUYIN_NOTE_HTML =
  '<html><body><!--' +
  'x'.repeat(2500) +
  '--><script>window._ROUTER_DATA = ' +
  JSON.stringify(DOUYIN_ROUTER) +
  '</script></body></html>';

const VIDEO_DETAIL = {
  aweme_id: '7000000000000000001',
  desc: '测试视频 #测试',
  author: {
    nickname: '测试作者',
    uid: 'u9',
    avatar_thumb: { url_list: ['https://avatar.example.com/v.jpg'] },
  },
  video: {
    play_addr: { url_list: ['https://aweme.snssdk.com/aweme/v1/playwm/?video_id=vid001'] },
    cover: { url_list: ['https://cover.example.com/c.jpg'] },
  },
  music: { play_url: { url_list: ['https://music.example.com/m.mp3'] } },
  images: [],
  create_time: 1760000000,
};

const DOUYIN_VIDEO_HTML =
  '<html><body><!--' +
  'x'.repeat(2500) +
  '--><script>window.RENDER_DATA = ' +
  JSON.stringify({ x: { aweme_detail: VIDEO_DETAIL } }) +
  '</script></body></html>';
// 重试用例的图文：同一份 router 数据，只换 aweme_id。
const DOUYIN_ROUTER_RETRY = JSON.parse(
  JSON.stringify(DOUYIN_ROUTER).replace(/7712788265308584522/g, '7712788265308584523')
);
const DOUYIN_NOTE_HTML_RETRY = DOUYIN_NOTE_HTML.replace(/7712788265308584522/g, '7712788265308584523');

const XHS_STATE = {
  note: {
    noteDetailMap: {
      '6b03cb56000000002a02843b': {
        note: {
          title: '圣诞 Live 图测试',
          desc: '测试文案',
          tagList: [{ name: '圣诞' }, { name: '北京' }],
          user: { nickname: '会玩儿', avatar: 'https://avatar.example.com/a.jpg', userId: 'u1' },
          cover: { urlDefault: 'https://sns-webpic-qc.xhscdn.com/cover.jpg!nd_dft_wlteh_jpg_3' },
          imageList: [
            {
              urlDefault: 'https://sns-webpic-qc.xhscdn.com/202611280001/aaa.jpg!nd_dft_wlteh_jpg_3',
              width: 3406,
              height: 4541,
              infoList: [
                {
                  url: 'https://sns-webpic-qc.xhscdn.com/202611280001/aaa.jpg!nd_dft_wlteh_jpg_3',
                  width: 3406,
                  height: 4541,
                },
              ],
              livePhoto: { videoUrl: 'https://sns-video-v28.xhscdn.com/live1.mp4' },
            },
            {
              urlDefault: 'https://sns-webpic-qc.xhscdn.com/202611280001/bbb.jpg!nd_dft_wlteh_jpg_3',
              width: 1080,
              height: 1440,
              infoList: [
                {
                  url: 'https://sns-webpic-qc.xhscdn.com/202611280001/bbb.jpg!nd_dft_wlteh_jpg_3',
                  width: 1080,
                  height: 1440,
                },
              ],
            },
          ],
          video: null,
        },
      },
    },
  },
};
const XHS_HTML =
  '<html><head></head><body><script>window.__INITIAL_STATE__ = ' +
  JSON.stringify(XHS_STATE) +
  '</script></body></html>';

// ---------- 快手合成数据（字段名与取值来自 2026-12-01 沙箱实测的真实分享页） ----------

const KS_INNER = {
  mainMvUrls: [
    {
      cdn: 'tymov2.a.kwimgs.com',
      url: 'https://tymov2.a.kwimgs.com/upic/2024/12/29/22/test_b.mp4?clientCacheKey=3xgqdzu8cnrpmqq_b.mp4&tt=b&di=5751e507&bp=10000',
    },
  ],
  coverUrls: [
    {
      cdn: 'p2.a.yximgs.com',
      url: 'https://p2.a.yximgs.com/upic/2024/12/29/22/test.jpg?clientCacheKey=3xgqdzu8cnrpmqq.jpg&di=5751e507&bp=10000',
    },
  ],
  audioUrls: [{ cdn: 'tx2.a.yximgs.com', url: 'https://tx2.a.yximgs.com/bs2/ost/test.m4a' }],
  caption: '哥哥我会魔法一人就能变成两 #为自己代言',
  userName: '秀妍日记',
  userId: 3795214411,
  photoType: 'VIDEO',
};
// ---------- 皮皮虾（URL 编码的内嵌 JSON；2026-12-04 实测形态） ----------
const PPX_INNER = {
  sessionConfig: { groupId: '7608926756656912678', itemId: '7608926756656912678' },
  ppxItemDetail: {
    item: {
      item_id: 7608926756656912678,
      item_id_str: '7608926756656912678',
      item_type: 2,
      content: '敢想，敢干，敢认',
      author: {
        name: '周杰抡',
        id: 93500227621,
        avatar: { url_list: [{ url: 'https://p3-ppx-sign.byteimg.com/tos-cn-i-8gu37r9deh/avatar123~tplv-f3gpralwbh-noop-v4:200:200:q60.jpeg' }] },
      },
      cover: { url_list: [{ url: 'https://p6-ppx-sign.byteimg.com/tos-cn-p-0076/cover123~tplv-f3gpralwbh-noop-v4:588:540:q80.jpeg' }] },
      video: {
        video_id: 'v0304cg10000d6c5cvnog65o7b2pev5g',
        text: '敢想，敢干，敢认',
        duration: 30.734,
        video_width: 772,
        video_height: 708,
        cover_image: { url_list: [{ url: 'https://p6-ppx-sign.byteimg.com/tos-cn-p-0076/cover123~tplv-f3gpralwbh-noop-v4:588:540:q80.jpeg' }] },
        video_download: { url_list: [{ url: 'https://v26-cdn-tos.ppxvod.com/test123/video/tos/cn/tos-cn-ve-0076/test.mp4?a=1319&mime_type=video_mp4' }] },
        video_high: null,
        video_mid: null,
        video_low: null,
        video_fallback: null,
      },
      stats: { like_count: 19120, comment_count: 331, share_count: 418 },
      // 神评论里同一 video_id 的 video 对象带 video_high（干净流）；
      // 主作品 video 对象里 video_high 为 null——解析必须在整段 JSON 里按 video_id 找，
      // 不能只读主作品的 video 字段。
      comments: [
        {
          item: {
            video: {
              video_id: 'v0304cg10000d6c5cvnog65o7b2pev5g',
              video_download: { url_list: [] },
              video_high: { url_list: [{ url: 'https://v3-cdn-tos.ppxvod.com/f983a056c748357a2922cd30dd19cc9e/6b11a262/video/tos/cn/tos-cn-ve-0076/high.mp4?a=1319&mime_type=video_mp4' }] },
              video_mid: null,
              video_low: null,
              video_fallback: { url_list: [] },
            },
          },
        },
      ],
    },
  },
};
// 真实作品页形态：整段 JSON 经 URL 编码后放在一个 <script> 里（以 %7B 开头）。
const PPX_HTML =
  '<html><head><script>' + encodeURIComponent(JSON.stringify(PPX_INNER)) + '</script></head><body></body></html>';
// 只有 video_download、没有任何 video_high 的作品（兜底用）。
const PPX_DL_ONLY_INNER = {
  ppxItemDetail: {
    item: {
      item_id: 7608926756656912678,
      item_type: 2,
      content: '敢想，敢干，敢认',
      author: { name: '周杰抡', id: 93500227621, avatar: { url_list: [] } },
      cover: { url_list: [] },
      video: {
        video_id: 'v0304cg10000d6c5cvnog65o7b2pev5g',
        text: '敢想，敢干，敢认',
        video_download: { url_list: [{ url: 'https://v26-cdn-tos.ppxvod.com/test123/video/tos/cn/tos-cn-ve-0076/test.mp4?a=1319&mime_type=video_mp4' }] },
        video_high: null,
        video_mid: null,
        video_low: null,
        video_fallback: null,
      },
    },
  },
};
const PPX_DL_ONLY_HTML =
  '<html><head><script>' + encodeURIComponent(JSON.stringify(PPX_DL_ONLY_INNER)) + '</script></head><body></body></html>';
// 无视频流的图文/文字作品（video_download 缺失）。
const PPX_NO_VIDEO_INNER = {
  ppxItemDetail: {
    item: {
      item_id: 1234567890123456789,
      item_type: 1,
      content: '一张图文',
      author: { name: '图文作者', id: 111 },
      cover: { url_list: [{ url: 'https://p6-ppx-sign.byteimg.com/cover.jpg' }] },
      video: null,
    },
  },
};
const PPX_NO_VIDEO_HTML =
  '<html><head><script>' + encodeURIComponent(JSON.stringify(PPX_NO_VIDEO_INNER)) + '</script></head><body></body></html>';

// ---------- 今日头条（RENDER_DATA 的 URL 编码 JSON；2026-12-04 实测形态） ----------
const TT_INNER = {
  sessionConfig: { groupId: '7711944642048148022', itemId: '7711944642048148022' },
  articleInfo: {
    gid: '7711944642048148022',
    title: '甲亢哥很有意思',
    videoId: 'v03d16g10004dc359h7og65ophehfgh0',
    videoDuration: 18,
    posterUrl: 'https://p3-sign.toutiaoimg.com/tos-cn-i-e874c6/cover123~tplv-tt-large.image',
    mediaUser: {
      screenName: '你好同志',
      id: 3476000886762900,
      avatarUrl: 'https://sf6-cdn-tos.toutiaostatic.com/img/user-avatar/avatar123~300x300.image',
    },
    playAuthTokenV2: Buffer.from(JSON.stringify({ GetPlayInfoToken: 'Action=GetPlayInfo&Version=2019-03-15&video_id=v03d16g10004dc359h7og65ophehfgh0' })).toString('base64'),
  },
};
const TT_HTML =
  '<html><head><script id="RENDER_DATA" type="application/json">' + encodeURIComponent(JSON.stringify(TT_INNER)) + '</script></head><body></body></html>';
// 无视频的文章（videoId 缺失）。
const TT_NO_VIDEO_INNER = {
  articleInfo: {
    gid: '7711944642048148022',
    title: '一篇图文',
    mediaUser: { screenName: '图文作者', id: 111 },
    posterUrl: 'https://p3-sign.toutiaoimg.com/cover.jpg',
  },
};
const TT_NO_VIDEO_HTML =
  '<html><head><script id="RENDER_DATA" type="application/json">' + encodeURIComponent(JSON.stringify(TT_NO_VIDEO_INNER)) + '</script></head><body></body></html>';
// vod 接口返回的 PlayInfoList（实测形态：720p 与 480p，Logo 为空=干净）。
const TT_PLAYINFO = [
  { Definition: '480p', Format: 'mp4', Codec: 'h264', Width: 480, Height: 480, Size: 1027219, Logo: '', MainPlayUrl: 'https://v5-tt.toutiaovod.com/480/test.mp4', BackupPlayUrl: '' },
  { Definition: '720p', Format: 'mp4', Codec: 'h264', Width: 720, Height: 720, Size: 1935735, Logo: '', MainPlayUrl: 'https://v5-tt.toutiaovod.com/720/test.mp4', BackupPlayUrl: '' },
  { Definition: '1080p', Format: 'hls', Codec: 'h264', Width: 1080, Height: 1080, Size: 3000000, Logo: '', MainPlayUrl: 'https://v5-tt.toutiaovod.com/1080/test.m3u8', BackupPlayUrl: '' },
];
const TT_PLAYINFO_XIGUA = [
  { Definition: '720p', Format: 'mp4', Codec: 'h264', Width: 720, Height: 720, Size: 2000000, Logo: 'xigua', MainPlayUrl: 'https://v5-tt.toutiaovod.com/720/xigua.mp4', BackupPlayUrl: '' },
];

// 未转义的内嵌 JSON（实测分享页就是这种形态）。
const KS_HTML_PLAIN =
  '<html><body><script>window.__DATA__ = ' + JSON.stringify(KS_INNER) + ';</script></body></html>';
// 转义过的内嵌 JSON 字符串：整段 JSON 被包成一个 JS 字符串，\" \\/ 都转义过。
const KS_HTML_ESCAPED =
  '<html><body><script>window.__DATA__ = ' +
  JSON.stringify(JSON.stringify(KS_INNER)) +
  ';</script></body></html>';
// PC 页反爬 JSON：63 字节，无媒体数据（2026-09-23 实测结论）。
const KS_BLOCKED_JSON = '{"result":0,"error_msg":"request blocked by anti-spider check"}';
// 图集：有文案和 photoType=PHOTO，但无 mainMvUrls、无图片字段。
const KS_ALBUM_HTML =
  '<html><body><script>window.__DATA__ = ' +
  JSON.stringify({ caption: '一组好看的图集 #日常', userName: '图集作者', userId: 123, photoType: 'PHOTO' }) +
  ';</script></body></html>';

// ---------- 哔哩哔哩合成数据（字段与取值来自 2026-12-01 沙箱实测的真实视频） ----------

// 何同学 2P 视频 BV13v411v7Zo：view 接口返回（标题、UP 主、封面、分 P cid）。
const BILI_VIEW_2P = {
  code: 0,
  message: '0',
  ttl: 1,
  data: {
    bvid: 'BV13v411v7Zo',
    aid: 123456789,
    title: '【何同学】整理自己的生活（P2附库克采访）',
    desc: '整理自己的生活，P2 是和苹果 CEO 库克的采访。',
    pic: 'http://i2.hdslb.com/bfs/archive/c1fc748d3e30811ff2f0d4f2d7a77fb562966.jpg',
    duration: 1663,
    owner: { mid: 258726804, name: '老师好我叫何同学', face: 'https://i2.hdslb.com/bfs/face/abc123.jpg' },
    pages: [
      { cid: 299328303, page: 1, part: '整理自己的生活', duration: 568 },
      { cid: 299329375, page: 2, part: '和苹果CEO库克的采访', duration: 1095 },
    ],
  },
};
// 单 P 视频 BV1toVL64ENg（无语了，这傻大橘）：view 接口返回。
const BILI_VIEW_1P = {
  code: 0,
  message: '0',
  ttl: 1,
  data: {
    bvid: 'BV1toVL64ENg',
    aid: 987654321,
    title: '无语了，这傻大橘，不想养就说啊！',
    desc: '听到叫声还以为是啥事，原来是被傻大橘给压住了。',
    pic: 'http://i0.hdslb.com/bfs/archive/bab1d0c5f2b013a797008304e68c664644cf1748.jpg',
    duration: 26,
    owner: { mid: 326909087, name: '孤行天下影相随', face: 'https://i2.hdslb.com/bfs/face/xyz789.jpg' },
    pages: [{ cid: 38728761659, page: 1, part: '无语了，这傻大橘，不想养就说啊！', duration: 26 }],
  },
};
// 视频页 __INITIAL_STATE__（与 BILI_VIEW_2P 同一份 videoData，用于页面兜底）。
const BILI_STATE_2P = { videoData: BILI_VIEW_2P.data };
const BILI_PAGE_HTML_2P =
  '<html><head></head><body><!--' +
  'x'.repeat(2500) +
  '--><script>window.__INITIAL_STATE__ = ' +
  JSON.stringify(BILI_STATE_2P) +
  '</script></body></html>';
// view 接口被拦时的返回（沙箱实测 3/3 都是这个）。
const BILI_VIEW_412 = { code: -412, message: 'request was banned', ttl: 1 };
const BILI_VIEW_400 = { code: -400, message: '请求错误', ttl: 1 };
const BILI_VIEW_404 = { code: -404, message: '啥都木有', ttl: 1 };
// buvid3 用例：故障链接 BV1dhyrzME9J（b23.tv/EetHvFl，2026-12-02 沙箱实测）：
// 标题“多 动 症 4.0（宋老虎番外篇）”，UP 主 岩罗Crv，1 个分 P，cid 44063850757，约 184 秒。
const BILI_VIEW_FAULT = {
  code: 0,
  message: '0',
  ttl: 1,
  data: {
    bvid: 'BV1dhyrzME9J',
    title: '多 动 症 4.0（宋老虎番外篇）',
    duration: 184,
    owner: { name: '岩罗Crv', face: '' },
    pages: [{ cid: 44063850757, page: 1, part: '多 动 症 4.0（宋老虎番外篇）', duration: 184 }],
  },
};
// b23.tv/EetHvFl 短链请求的真实返回（2026-12-02 沙箱实测）：视频页回 412，页里没有 BV 号。
// 手机直连拿不到 finalUrl，所以短链解不出 BV（见 bili_shortlink_unresolved 用例）；
// 网页端靠 finalUrl 能解（见下面的 webCore 用例）。
const BILI_SHORT_412_HTML =
  '<!DOCTYPE html>\n<html lang="zh-cn">\n<head>\n<meta http-equiv="Content-Type" content="text/html; charset=utf-8">\n<title>412</title>\n</head>\n<body><h1>412 Precondition Failed</h1></body></html>';

// ---------- X ----------
// X 推文页 mock：按真实页面结构缩写——推文数据是转义后的 JSON（\" \/），头像在服务端直出的 <img> 里。
function xPageHtml(tweet, avatarUrl) {
  const escaped = JSON.stringify(tweet).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\//g, '\\/');
  return (
    '<!DOCTYPE html><html><head><title>X</title></head><body>' +
    '<img src="' +
    (avatarUrl || '') +
    '" />' +
    '<div id="root">' +
    escaped +
    '</div></body></html>'
  );
}

const X_VIDEO_TWEET = {
  user: {
    legacy: { name: '薯条🍟', screen_name: 'HwZqsy02' },
    profile_bio: { description: '探索ai' },
    profile_image_shape: 'Circle',
    rest_id: '2020142004420898819',
  },
  counts: { favorite_count: 16, quote_count: 0, reply_count: 16, retweet_count: 0 },
  details: {
    created_at_ms: 1795868778000,
    display_text_range: [0, 7],
    full_text: '这一幕太治愈了 https://t.co/seHPTrS5cq',
    hashtag_entities: [],
  },
  // 真实页面里 entities.media 是截断过的（只有 expanded_url，没有直链和 video_info），
  // 完整媒体对象在 media_entities2 里；解析必须跳过前者取后者。
  entities: { media: [{ expanded_url: 'https://x.com/HwZqsy02/status/2126653913348854135/video/1' }] },
  lang: 'zh',
  media_entities2: [
    {
      __typename: 'ApiMediaEntity',
      additional_media_info: { monetizable: false },
      expanded_url: 'https://x.com/HwZqsy02/status/2126653913348854135/video/1',
      ext_media_availability: { status: 'Available' },
      id_str: '2126653797334392832',
      indices: [8, 31],
      media_url_https: 'https://pbs.twimg.com/amplify_video_thumb/2126653797334392832/img/CyBwPaLsaJ1B-vmL.jpg',
      original_info: { height: 1920, width: 1080 },
      type: 'video',
      video_info: {
        duration_millis: 17711,
        variants: [
          {
            content_type: 'application/x-mpegURL',
            url: 'https://video.twimg.com/amplify_video/2126653797334392832/pl/_7Lm613jabymNk4S.m3u8?tag=29',
          },
          {
            bitrate: 632000,
            content_type: 'video/mp4',
            url: 'https://video.twimg.com/amplify_video/2126653797334392832/vid/avc1/320x568/yb_ij6q-oS7rvhcc.mp4?tag=29',
          },
          {
            bitrate: 10368000,
            content_type: 'video/mp4',
            url: 'https://video.twimg.com/amplify_video/2126653797334392832/vid/avc1/1080x1920/Qe6oMgrIBg_eg4IV.mp4?tag=29',
          },
        ],
      },
    },
  ],
  mention_entities: [],
  rest_id: '2126653913348854135',
  url_entities: [],
  views: { count: '1122' },
};
const X_VIDEO_HTML = xPageHtml(
  X_VIDEO_TWEET,
  'https://pbs.twimg.com/profile_images/2104501375929651200/RzduAm37_normal.png'
);

const X_PHOTO_TWEET = {
  user: {
    legacy: { name: '测试用户', screen_name: 'testuser' },
    rest_id: '1000000000000000001',
  },
  counts: { favorite_count: 3, quote_count: 0, reply_count: 1, retweet_count: 0 },
  details: {
    display_text_range: [0, 9],
    full_text: '两张风景照 #风景 https://t.co/xxxx123456',
    hashtag_entities: [{ text: '风景', indices: [10, 13] }],
  },
  entities: {
    media: [
      { expanded_url: 'https://x.com/testuser/status/2126653913348854136/photo/1' },
      { expanded_url: 'https://x.com/testuser/status/2126653913348854136/photo/2' },
    ],
  },
  media_entities2: [
    {
      media_url_https: 'https://pbs.twimg.com/media/AAA111.jpg',
      original_info: { height: 1200, width: 1800 },
      type: 'photo',
    },
    {
      media_url_https: 'https://pbs.twimg.com/media/BBB222.jpg',
      original_info: { height: 900, width: 1600 },
      type: 'photo',
    },
  ],
  mention_entities: [],
  rest_id: '2126653913348854136',
};
const X_PHOTO_HTML = xPageHtml(
  X_PHOTO_TWEET,
  'https://pbs.twimg.com/profile_images/1000000000000000001/Av_normal.png'
);

// X emoji 正文：真实推文（2026-12-03 用户链接，stillmomentss）。
// display_text_range 按 Unicode 码点计：正文 "🌲🌿🍃" 是 3 个 emoji = 3 个码点，
// 但 JS 字符串按 UTF-16 码元计是 6；直接 slice(0, 3) 会把第二个 emoji 从中间切断，
// 切出 "🌲\ud83c" 这种半个 emoji（回归用例，见 parseXTweetData 注释）。
const X_EMOJI_TWEET = {
  user: {
    legacy: { name: '🌴🍃', screen_name: 'stillmomentss' },
    rest_id: '2063847646419156992',
  },
  counts: { favorite_count: 5, quote_count: 0, reply_count: 2, retweet_count: 0 },
  details: {
    display_text_range: [0, 3],
    full_text: '🌲🌿🍃 https://t.co/rjiMkzImL4',
    hashtag_entities: [],
  },
  entities: { media: [{ expanded_url: 'https://x.com/stillmomentss/status/2128125008954401032/video/1' }] },
  media_entities2: [
    {
      media_url_https: 'https://pbs.twimg.com/amplify_video_thumb/2128123594756751360/img/QWYYzKgShXbkgpcR.jpg',
      original_info: { height: 1280, width: 720 },
      type: 'video',
      video_info: {
        duration_millis: 11000,
        variants: [
          {
            bitrate: 632000,
            content_type: 'video/mp4',
            url: 'https://video.twimg.com/amplify_video/2128123594756751360/vid/avc1/320x568/low.mp4?tag=29',
          },
          {
            bitrate: 2176000,
            content_type: 'video/mp4',
            url: 'https://video.twimg.com/amplify_video/2128123594756751360/vid/avc1/720x1280/iKUhtOSK51C3rCMl.mp4?tag=29',
          },
        ],
      },
    },
  ],
  rest_id: '2128125008954401032',
};
const X_EMOJI_HTML = xPageHtml(
  X_EMOJI_TWEET,
  'https://pbs.twimg.com/profile_images/2069730026824896512/CFqd9IyQ_normal.jpg'
);

const X_EMPTY_HTML =
  '<!DOCTYPE html><html><head><title>X</title></head><body><div>Something went wrong</div></body></html>';
// 网络失败重试用例：view 第 1 次请求失败、第 2 次成功。
const BILI_VIEW_NETFAIL = {
  code: 0,
  message: '0',
  ttl: 1,
  data: {
    bvid: 'BV1netfail01',
    title: '网络重试测试视频',
    duration: 60,
    owner: { name: '重试UP', face: '' },
    pages: [{ cid: 111111111, page: 1, part: '网络重试测试视频', duration: 60 }],
  },
};
// playurl：qn=80 请求、实际返回 720P（qn=64）的单文件 MP4，两条 durl 取 size 最大的。
const BILI_PLAYURL_64 = {
  code: 0,
  message: '0',
  ttl: 1,
  data: {
    quality: 64,
    format: 'mp4720',
    durl: [
      { order: 1, length: 25109, size: 4321253, url: 'https://upos-sz-mirrorcosov.bilivideo.com/upgcxcode/59/16/38728761659/38728761659-1-192.mp4?e=ig8euxZM2rNcNbRahbdVhwdlhWu' },
      { order: 2, length: 25109, size: 1000, url: 'https://upos-sz-mirrorcosov.bilivideo.com/upgcxcode/59/16/38728761659/38728761659-1-192-small.mp4?e=xxx' },
    ],
  },
};
// playurl：P2 的 cid，qn=80 请求、实际返回 1080P（qn=80）。
const BILI_PLAYURL_80 = {
  code: 0,
  message: '0',
  ttl: 1,
  data: {
    quality: 80,
    format: 'mp41080',
    durl: [
      { order: 1, length: 1095000, size: 99999999, url: 'https://upos-hz-mirrorakam.akamaized.net/upgcxcode/75/93/299329375/299329375-1-208.mp4?e=ig8euxZM2rNcNbRVhzdVh' },
    ],
  },
};
// playurl：只有 DASH 分轨（无 durl），音频轨按 bandwidth 最大挑。
const BILI_PLAYURL_DASH = {
  code: 0,
  message: '0',
  ttl: 1,
  data: {
    quality: 80,
    format: 'flv720',
    dash: {
      video: [
        { id: 80, baseUrl: 'https://upos-sz-mirrorcosov.bilivideo.com/upgcxcode/video80.m4s', bandwidth: 5000000 },
        { id: 64, baseUrl: 'https://upos-sz-mirrorcosov.bilivideo.com/upgcxcode/video64.m4s', bandwidth: 2000000 },
      ],
      audio: [
        { id: 30280, baseUrl: 'https://upos-sz-mirrorcosov.bilivideo.com/upgcxcode/audio30280.m4a', bandwidth: 320000 },
        { id: 30232, baseUrl: 'https://upos-sz-mirrorcosov.bilivideo.com/upgcxcode/audio30232.m4a', bandwidth: 128000 },
      ],
    },
  },
};

// ---------- 微博合成数据（字段与取值按任务给定的已验证规格构造） ----------

// 真实帖子 id（沙箱真链接探测用同一 id）；bid PnoNfF9Be 与该 mid 双向换算一致（已验证）。
const WB_MID_TEXT = '5155768539808352';
const WB_BID_TEXT = 'PnoNfF9Be';
const WB_MID_VIDEO = '5155768539808356';
const WB_MID_MANY = '5155768539808355';
const WB_MID_302 = '5155768539808353';
const WB_MID_418 = '5155768539808354';

function wbPic(i) {
  return {
    pid: 'pid' + i,
    url: 'https://wx1.sinaimg.cn/thumbnail/pid' + i + '.jpg',
    size: 'orj360',
    geo: { width: 360, height: 270 },
    large: {
      size: 'large',
      url: 'https://wx1.sinaimg.cn/large/pid' + i + '.jpg',
      geo: { width: '1320', height: '990' },
    },
  };
}
function wbPics(n) {
  const arr = [];
  for (let i = 1; i <= n; i++) arr.push(wbPic(i));
  return arr;
}

// 图文帖：raw_text 优先、3 张九宫格、话题 #公园# #散步。
const WB_SHOW_TEXT = {
  ok: 1,
  data: {
    id: WB_MID_TEXT,
    mid: WB_MID_TEXT,
    bid: WB_BID_TEXT,
    raw_text: '今天天气很好，去公园走了走 #公园 #散步',
    text: '今天天气很好，去公园走了走 <a href="#">#公园#</a> <a href="#">#散步#</a>',
    user: {
      id: 1234567890,
      idstr: '1234567890',
      screen_name: '测试博主',
      profile_image_url: 'https://tva1.sinaimg.cn/avatar.jpg',
      avatar_large: 'https://tva1.sinaimg.cn/avatar_large.jpg',
    },
    pics: wbPics(3),
    pic_num: 3,
    isLongText: false,
  },
};
// 视频帖：长文 + page_info 视频（media_info 只有低清键，urls 里有 720p 键）。
const WB_SHOW_VIDEO = {
  ok: 1,
  data: {
    id: WB_MID_VIDEO,
    mid: WB_MID_VIDEO,
    bid: 'PnoNfF9Bi',
    raw_text: '一段视频',
    text: '一段视频',
    user: { id: 1234567890, idstr: '1234567890', screen_name: '视频博主', profile_image_url: 'https://tva1.sinaimg.cn/avatar2.jpg' },
    pics: [],
    pic_num: 0,
    isLongText: true,
    page_info: {
      type: 'video',
      page_pic: { url: 'https://wx1.sinaimg.cn/large/cover1.jpg' },
      media_info: {
        mp4_ld_mp4: 'https://f.video.weibocdn.com/ld.mp4',
        stream_url: 'https://f.video.weibocdn.com/stream.mp4',
      },
      urls: { mp4_720p_mp4: 'https://f.video.weibocdn.com/720p.mp4' },
    },
  },
};
const WB_EXTEND_VIDEO = {
  ok: 1,
  data: { longTextContent: '一段视频，这是完整长文案，比截断的 raw_text 更长 #视频' },
};
// 高清 ajax：playback_list 里 720P / 1080P 两个 mp4 + 一个 m3u8（应被过滤掉）。
const WB_AJAX_VIDEO = {
  ok: 1,
  data: {
    id: WB_MID_VIDEO,
    mid: WB_MID_VIDEO,
    page_info: {
      type: 'video',
      media_info: {
        playback_list: [
          { mime: 'video/mp4', url: 'https://f.video.weibocdn.com/720p_hd.mp4', width: 1280, height: 720, bitrate: 2000000, quality: '720p' },
          { mime: 'video/mp4', url: 'https://f.video.weibocdn.com/1080p_hd.mp4', width: 1920, height: 1080, bitrate: 5000000, quality: '1080p' },
          { mime: 'application/x-mpegURL', url: 'https://f.video.weibocdn.com/list.m3u8', width: 1920, height: 1080, bitrate: 9000000 },
        ],
      },
    },
  },
};
// >9 图：第一次 show 只给 9 张（pic_num=12），第二次给全量 12 张。
const WB_SHOW_MANY_9 = {
  ok: 1,
  data: {
    id: WB_MID_MANY,
    mid: WB_MID_MANY,
    raw_text: '十二张图',
    text: '十二张图',
    user: { screen_name: '多图博主' },
    pics: wbPics(9),
    pic_num: 12,
    isLongText: false,
  },
};
const WB_SHOW_MANY_12 = {
  ok: 1,
  data: {
    id: WB_MID_MANY,
    mid: WB_MID_MANY,
    raw_text: '十二张图',
    text: '十二张图',
    user: { screen_name: '多图博主' },
    pics: wbPics(12),
    pic_num: 12,
    isLongText: false,
  },
};
// 302 / 418 后恢复的简单帖子。
function wbShowSimple(mid) {
  return {
    ok: 1,
    data: {
      id: mid,
      mid: mid,
      raw_text: '简单帖子',
      text: '简单帖子',
      user: { screen_name: '简单博主' },
      pics: [wbPic(1)],
      pic_num: 1,
      isLongText: false,
    },
  };
}
// 转发帖：自己无图无视频，原帖有图有视频。
const WB_SHOW_RETWEET = {
  ok: 1,
  data: {
    mid: '5155768539808357',
    raw_text: '转一个',
    text: '转一个',
    user: { screen_name: '转发者' },
    pics: [],
    pic_num: 0,
    isLongText: false,
    retweeted_status: {
      mid: '5155768539808358',
      raw_text: '原帖内容 #原帖',
      text: '原帖内容',
      user: { screen_name: '原作者' },
      pics: [wbPic(9)],
      pic_num: 1,
      isLongText: false,
      page_info: {
        type: 'video',
        media_info: { stream_url: 'https://f.video.weibocdn.com/rt.mp4' },
        urls: {},
      },
    },
  },
};
// pics 为空、只有 pic_infos 的帖子（large.url 补图）。
const WB_MINFO = {
  mid: '1',
  raw_text: 'x',
  user: { screen_name: 'a' },
  pics: [],
  pic_infos: {
    pidA: { large: { url: 'https://wx2.sinaimg.cn/large/pidA.jpg' } },
    pidB: { large: { url: 'https://wx2.sinaimg.cn/large/pidB.jpg' } },
  },
  pic_num: 2,
};
// 访客接口 JSONP 返回。
const WB_VISITOR_JSONP =
  'visitor_gray_callback({"retcode":20000000,"msg":"succ","data":{"sub":"_2A1234567890","subp":"0033abc-def","tid":""}})';
const WB_GEN_TID =
  'gen_callback({"retcode":20000000,"msg":"","data":{"tid":"TID123456","confidence":100}})';
const WB_INCARNATE =
  'incarnate_callback({"retcode":20000000,"msg":"","data":{"sub":"_2AHD123456","subp":"0033hd-xyz"}})';

// ---------- mock wx ----------

const weiboShowCalls = {};

// buvid3 单测用的 mock 状态：spi 注册次数、注册失败开关、view 请求记录（url + Cookie 头）、view 调用次数。
let buvid3SpiCalls = 0;
let buvid3SpiShouldFail = false;
const biliViewRequests = [];
let biliViewCalls = {};
const biliPlayurlRequests = [];

// ttwid 单测用的 mock 状态：注册次数、注册失败开关、分享页请求记录（url + Cookie 头）。
const mockStorage = {};
let ttwidRegisterCalls = 0;
let ttwidRegisterShouldFail = false;
let ttwidRegisterViaCookies = false;
const sharePageRequests = [];
let sharePageCalls = {};

global.wx = {
  getStorageSync(key) {
    return mockStorage[key];
  },
  setStorageSync(key, value) {
    mockStorage[key] = value;
  },
  removeStorageSync(key) {
    delete mockStorage[key];
  },
  request(opts) {
    const url = opts.url || '';
    const done = (res) => setTimeout(() => opts.success && opts.success(res), 0);
    const fail = (msg) => setTimeout(() => opts.fail && opts.fail({ errMsg: msg }), 0);
    // 高清原图探测：arraybuffer 请求一律返回 3406×4541 的 JPEG 文件头。
    if (opts.responseType === 'arraybuffer') {
      done({
        statusCode: 200,
        data: jpegHeader(3406, 4541).buffer,
        header: { 'Content-Type': 'image/jpeg' },
      });
      return;
    }
    if (url.indexOf('v.douyin.com/P8U6fPHgRn8') !== -1) {
      done({ statusCode: 200, data: DOUYIN_NOTE_HTML, header: {} });
      return;
    }
    // ttwid 注册：每次调用返回不同的 token（第 1 次 A…、第 2 次 B…），供重试用例区分。
    if (url.indexOf('ttwid.bytedance.com/ttwid/union/register') !== -1) {
      ttwidRegisterCalls++;
      if (ttwidRegisterShouldFail) {
        done({ statusCode: 500, data: { status_code: 1, message: 'fail' }, header: {} });
        return;
      }
      const tag = ttwidRegisterCalls === 1 ? 'A' : 'B';
      const token = '1|' + tag.repeat(30) + '|1760000000|' + 'a'.repeat(64);
      if (ttwidRegisterViaCookies) {
        // 微信官方行为：cookie 在 res.cookies 数组里，header 里没有 Set-Cookie。
        done({
          statusCode: 200,
          data: { status_code: 0, message: 'union register success' },
          header: {},
          cookies: ['ttwid=' + encodeURIComponent(token) + '; Max-Age=31536000; Path=/'],
        });
        return;
      }
      done({
        statusCode: 200,
        data: { status_code: 0, message: 'union register success' },
        header: {
          'Set-Cookie':
            'ttwid=' + encodeURIComponent(token) + '; Max-Age=31536000; Path=/; Domain=.bytedance.com',
        },
      });
      return;
    }
    // 抖音干净分享页：记录每次请求的 url 和 Cookie 头；重试用例第 1 次回空页、第 2 次回整页。
    if (url.indexOf('www.iesdouyin.com/share/') !== -1) {
      sharePageRequests.push({
        url,
        cookie: (opts.header && (opts.header.Cookie || opts.header.cookie)) || '',
      });
      sharePageCalls[url] = (sharePageCalls[url] || 0) + 1;
      if (url.indexOf('/7712788265308584522/') !== -1) {
        done({ statusCode: 200, data: DOUYIN_NOTE_HTML, header: {} });
        return;
      }
      if (url.indexOf('/7712788265308584523/') !== -1) {
        if (sharePageCalls[url] === 1) {
          done({ statusCode: 200, data: '<html><body>empty shell</body></html>', header: {} });
        } else {
          done({ statusCode: 200, data: DOUYIN_NOTE_HTML_RETRY, header: {} });
        }
        return;
      }
      if (url.indexOf('/7000000000000000001/') !== -1) {
        done({ statusCode: 200, data: DOUYIN_VIDEO_HTML, header: {} });
        return;
      }
      done({ statusCode: 200, data: '<html><body>empty shell</body></html>', header: {} });
      return;
    }
    // ttwid 用例的短链：只回含 aweme_id 和类型信号的空壳页（<2000 字），首屏解析不到数据。
    if (url.indexOf('v.douyin.com/ttwidnote') !== -1) {
      done({
        statusCode: 200,
        data: '<html><body>{"aweme_id":"7712788265308584522"} https://www.iesdouyin.com/share/note/7712788265308584522/ </body></html>',
        header: {},
      });
      return;
    }
    if (url.indexOf('v.douyin.com/ttwidvideo') !== -1) {
      done({
        statusCode: 200,
        data: '<html><body>{"aweme_id":"7000000000000000001"} https://www.douyin.com/video/7000000000000000001 </body></html>',
        header: {},
      });
      return;
    }
    if (url.indexOf('v.douyin.com/ttwidretry') !== -1) {
      done({
        statusCode: 200,
        data: '<html><body>{"aweme_id":"7712788265308584523"} /share/note/7712788265308584523/ </body></html>',
        header: {},
      });
      return;
    }
    if (url.indexOf('v.douyin.com/ttwidregfail') !== -1) {
      done({
        statusCode: 200,
        data: '<html><body>{"aweme_id":"9990000000000000001"} /share/note/9990000000000000001/ </body></html>',
        header: {},
      });
      return;
    }
    // 抖音 403 分步报错：短链直接 403。
    if (url.indexOf('v.douyin.com/403test') !== -1) {
      done({ statusCode: 403, data: '', header: {} });
      return;
    }
    // 抖音 403 分步报错：短链只回空壳页（含作品 ID），详情接口再回 403。
    if (url.indexOf('v.douyin.com/empty403') !== -1) {
      done({
        statusCode: 200,
        data: '<html><head></head><body>{"aweme_id":"9990000000000000001"}</body></html>',
        header: {},
      });
      return;
    }
    if (url.indexOf('v.douyin.com/oW_HDMIMSPU') !== -1) {
      done({ statusCode: 200, data: '<html><head></head><body>empty</body></html>', header: {} });
      return;
    }
    if (url.indexOf('xhslink.cn') !== -1) {
      done({ statusCode: 200, data: XHS_HTML, header: {} });
      return;
    }
    // 快手：短链直接返回转义过的分享页（模拟请求层跟随 302 后的最终页面）。
    if (url.indexOf('v.kuaishou.com/KuPc5nPF') !== -1) {
      done({ statusCode: 200, data: KS_HTML_ESCAPED, header: {} });
      return;
    }
    // 快手：/f/ 长链直接返回未转义的分享页（模拟跳转后的最终页面）。
    if (url.indexOf('www.kuaishou.com/f/AbCdEfGh') !== -1) {
      done({ statusCode: 200, data: KS_HTML_PLAIN, header: {} });
      return;
    }
    // 快手：移动分享页 m.gifshow.com/fw/photo/<id>（短链第二次请求走这里）。
    if (url.indexOf('m.gifshow.com/fw/photo/3xgqdzu8cnrpmqq') !== -1) {
      done({ statusCode: 200, data: KS_HTML_PLAIN, header: {} });
      return;
    }
    // 快手：反爬页（63 字节 JSON）。
    if (url.indexOf('m.gifshow.com/fw/photo/blockedid') !== -1) {
      done({ statusCode: 200, data: KS_BLOCKED_JSON, header: {} });
      return;
    }
    // 快手：图集（短链与分享页都返回同一份图集页）。
    if (url.indexOf('short-video/albumid1') !== -1 || url.indexOf('m.gifshow.com/fw/photo/albumid1') !== -1) {
      done({ statusCode: 200, data: KS_ALBUM_HTML, header: {} });
      return;
    }
    // 哔哩哔哩：b23.tv 短链直接返回最终视频页（模拟请求层跟随跳转后的页面）。
    if (url.indexOf('b23.tv/xxxBili') !== -1) {
      done({ statusCode: 200, data: BILI_PAGE_HTML_2P, header: {} });
      return;
    }
    // 哔哩哔哩：故障链接 b23.tv/EetHvFl 短链的真实返回——视频页 412，页里没有 BV 号
    // （手机直连拿不到 finalUrl，所以短链解不出 BV，见 bili_shortlink_unresolved 用例）。
    if (url.indexOf('b23.tv/EetHvFl') !== -1) {
      done({ statusCode: 412, data: BILI_SHORT_412_HTML, header: {} });
      return;
    }
    // X：推文页（视频 / 图文 / 空页 / 429）。
    if (url.indexOf('x.com/i/status/2126653913348854135') !== -1) {
      done({ statusCode: 200, data: X_VIDEO_HTML, header: {} });
      return;
    }
    if (url.indexOf('x.com/i/status/2126653913348854136') !== -1) {
      done({ statusCode: 200, data: X_PHOTO_HTML, header: {} });
      return;
    }
    if (url.indexOf('x.com/i/status/2128125008954401032') !== -1) {
      done({ statusCode: 200, data: X_EMOJI_HTML, header: {} });
      return;
    }
    if (url.indexOf('x.com/i/status/2126653913348854137') !== -1) {
      done({ statusCode: 200, data: X_EMPTY_HTML, header: {} });
      return;
    }
    if (url.indexOf('x.com/i/status/2126653913348854138') !== -1) {
      done({ statusCode: 429, data: 'Rate limit exceeded', header: {} });
      return;
    }
    // buvid3 注册（spi）：每次调用返回不同的 b_3（第 1 次 A…、第 2 次 B…），供重试用例区分。
    if (url.indexOf('api.bilibili.com/x/frontend/finger/spi') !== -1) {
      buvid3SpiCalls++;
      if (buvid3SpiShouldFail) {
        done({ statusCode: 500, data: { code: -1, message: 'fail' }, header: {} });
        return;
      }
      const tag = buvid3SpiCalls === 1 ? 'A' : 'B';
      const token = '4CE0F791-' + tag.repeat(4) + '-4CE0-' + tag.repeat(4) + '-' + tag.repeat(12) + 'infoc';
      done({
        statusCode: 200,
        data: { code: 0, data: { b_3: token, b_4: '4CE0F791-' + tag.repeat(4) + 'infoc' }, message: 'ok' },
        header: {},
      });
      return;
    }
    // 哔哩哔哩：view 接口——记录每次请求的 url 和 Cookie 头；BV13v411v7Zo 被拦（-412），
    // 走页面兜底；BV1toVL64ENg 正常返回；BV1dhyrzME9J 无 Cookie 时 -412、有 buvid3 Cookie 时 200；
    // BV1netfail01 第 1 次请求失败、第 2 次成功。
    if (url.indexOf('api.bilibili.com/x/web-interface/view') !== -1) {
      biliViewRequests.push({
        url,
        cookie: (opts.header && (opts.header.Cookie || opts.header.cookie)) || '',
      });
      biliViewCalls[url] = (biliViewCalls[url] || 0) + 1;
      if (url.indexOf('BV13v411v7Zo') !== -1) {
        done({ statusCode: 412, data: BILI_VIEW_412, header: {} });
      } else if (url.indexOf('BV1toVL64ENg') !== -1) {
        done({ statusCode: 200, data: BILI_VIEW_1P, header: {} });
      } else if (url.indexOf('BV1dhyrzME9J') !== -1) {
        if (biliViewRequests[biliViewRequests.length - 1].cookie.indexOf('buvid3=') !== -1) {
          done({ statusCode: 200, data: BILI_VIEW_FAULT, header: {} });
        } else {
          done({ statusCode: 412, data: BILI_VIEW_412, header: {} });
        }
      } else if (url.indexOf('BV1netfail01') !== -1) {
        if (biliViewCalls[url] === 1) {
          fail('request:fail mocked network timeout');
        } else {
          done({ statusCode: 200, data: BILI_VIEW_NETFAIL, header: {} });
        }
      } else {
        fail('request:fail mocked unknown bvid');
      }
      return;
    }
    // 哔哩哔哩：取流——记录每次请求的 Referer（取流接口查 Referer，错了回 403）；P2 的 cid 返回 1080P，其余返回 720P。
    if (url.indexOf('api.bilibili.com/x/player/playurl') !== -1) {
      biliPlayurlRequests.push({
        url,
        referer: (opts.header && (opts.header.Referer || opts.header.referer)) || '',
      });
      if (url.indexOf('cid=299329375') !== -1) {
        done({ statusCode: 200, data: BILI_PLAYURL_80, header: {} });
      } else {
        done({ statusCode: 200, data: BILI_PLAYURL_64, header: {} });
      }
      return;
    }
    // 哔哩哔哩：视频页（页面兜底读 __INITIAL_STATE__）。
    if (url.indexOf('www.bilibili.com/video/BV13v411v7Zo') !== -1) {
      done({ statusCode: 200, data: BILI_PAGE_HTML_2P, header: {} });
      return;
    }
    // 微博：访客会话 genvisitor2（注意：要先于 genvisitor 判断，URL 里都含 genvisitor）。
    if (url.indexOf('visitor/genvisitor2') !== -1) {
      done({ statusCode: 200, data: WB_VISITOR_JSONP, header: {} });
      return;
    }
    // 微博高清：passport genvisitor 取 tid。
    if (url.indexOf('passport.weibo.com/visitor/genvisitor') !== -1) {
      done({ statusCode: 200, data: WB_GEN_TID, header: {} });
      return;
    }
    // 微博高清：incarnate 取 sub/subp。
    if (url.indexOf('visitor/visitor?a=incarnate') !== -1) {
      done({ statusCode: 200, data: WB_INCARNATE, header: {} });
      return;
    }
    // 微博高清：ajax show 取 playback_list。
    if (url.indexOf('weibo.com/ajax/statuses/show') !== -1) {
      done({ statusCode: 200, data: JSON.stringify(WB_AJAX_VIDEO), header: {} });
      return;
    }
    // 微博长文：extend 取 longTextContent。
    if (url.indexOf('m.weibo.cn/statuses/extend') !== -1) {
      done({ statusCode: 200, data: JSON.stringify(WB_EXTEND_VIDEO), header: {} });
      return;
    }
    // 微博主接口：按 mid 分流，第 1 次 302 / 418、第 2 次恢复；>9 图第 1 次 9 张、第 2 次 12 张。
    if (url.indexOf('m.weibo.cn/statuses/show') !== -1) {
      const key = url;
      weiboShowCalls[key] = (weiboShowCalls[key] || 0) + 1;
      const n = weiboShowCalls[key];
      if (url.indexOf('id=' + WB_MID_302) !== -1) {
        if (n === 1) done({ statusCode: 302, data: '', header: { location: 'https://passport.weibo.com/visitor/visitor' } });
        else done({ statusCode: 200, data: JSON.stringify(wbShowSimple(WB_MID_302)), header: {} });
        return;
      }
      if (url.indexOf('id=' + WB_MID_418) !== -1) {
        if (n === 1) done({ statusCode: 418, data: '418', header: {} });
        else done({ statusCode: 200, data: JSON.stringify(wbShowSimple(WB_MID_418)), header: {} });
        return;
      }
      if (url.indexOf('id=' + WB_MID_MANY) !== -1) {
        done({
          statusCode: 200,
          data: JSON.stringify(n === 1 ? WB_SHOW_MANY_9 : WB_SHOW_MANY_12),
          header: {},
        });
        return;
      }
      if (url.indexOf('id=' + WB_MID_VIDEO) !== -1) {
        done({ statusCode: 200, data: JSON.stringify(WB_SHOW_VIDEO), header: {} });
        return;
      }
      if (url.indexOf('id=' + WB_MID_TEXT) !== -1) {
        done({ statusCode: 200, data: JSON.stringify(WB_SHOW_TEXT), header: {} });
        return;
      }
      fail('request:fail mocked unknown weibo mid: ' + url);
      return;
    }
    // 微博短链：t.cn / mapp fx 跳转后的页面 HTML 里含帖子链接。
    if (url.indexOf('t.cn/') !== -1 || url.indexOf('mapp.api.weibo.cn/fx/') !== -1) {
      done({
        statusCode: 200,
        data: '<html><head><link rel="canonical" href="https://m.weibo.cn/status/' + WB_MID_TEXT + '"></head><body></body></html>',
        header: {},
      });
      return;
    }
    // 微博 fid 播放页：无帖子链接，只有直链 mp4（兜底）。
    if (url.indexOf('video.weibo.com/show?fid=') !== -1) {
      done({
        statusCode: 200,
        data: '<html><body><video src="https://f.video.weibocdn.com/fid720.mp4"></video></body></html>',
        header: {},
      });
      return;
    }
    if (url.indexOf('aweme/v1/web/aweme/detail') !== -1) {
      if (url.indexOf('aweme_id=9990000000000000001') !== -1) {
        done({ statusCode: 403, data: {}, header: {} });
        return;
      }
      done({ statusCode: 200, data: { aweme_detail: VIDEO_DETAIL }, header: {} });
      return;
    }
    if (url.indexOf('easydownload.xiaofucode.com') !== -1) {
      done({
        statusCode: 200,
        data: { ok: false, errorCode: 'note_unavailable', error: '模拟的服务器兜底失败' },
        header: {},
      });
      return;
    }
    fail('request:fail mocked unknown url: ' + url);
  },
};

const parse = require('../utils/parse.js');
const copytxt = require('../utils/copytxt.js');
const history = require('../utils/history.js');

async function main() {
  console.log('--- 纯函数用例 ---');

  check('decodeEntities 把 \\u002F 解成 /', parse.decodeEntities('http:\\u002F\\u002Fa.jpg') === 'http://a.jpg');

  const stateHtml = '<script>window.__INITIAL_STATE__ = ' + JSON.stringify(XHS_STATE) + '</script>';
  const state = parse.extractBalancedJson(stateHtml, '__INITIAL_STATE__');
  check('extractBalancedJson 取出 __INITIAL_STATE__', !!state && !!state.note && !!state.note.noteDetailMap);

  const js = parse.parseImageSize(jpegHeader(1760, 3011));
  check('parseImageSize JPEG 1760×3011', !!js && js.width === 1760 && js.height === 3011, JSON.stringify(js));
  const ps = parse.parseImageSize(pngHeader(100, 200));
  check('parseImageSize PNG 100×200', !!ps && ps.width === 100 && ps.height === 200, JSON.stringify(ps));
  const ws = parse.parseImageSize(webpHeader(300, 400));
  check('parseImageSize WebP VP8X 300×400', !!ws && ws.width === 300 && ws.height === 400, JSON.stringify(ws));
  check(
    'parseImageSize 乱字节返回 null',
    parse.parseImageSize(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24])) === null
  );

  console.log('--- 抖音图文（纯数据） ---');
  const noteRes = parse.parseDouyinNoteData(DOUYIN_ROUTER, '7712788265308584522', 'https://www.douyin.com/note/7712788265308584522');
  check('抖音图文解析成功', !!noteRes && noteRes.ok === true, JSON.stringify(noteRes && noteRes.error));
  check('抖音图文 noteType=image', noteRes && noteRes.noteType === 'image');
  check('抖音图文 1 张图 1760×3011', noteRes && noteRes.images.length === 1 && noteRes.images[0].width === 1760 && noteRes.images[0].height === 3011);
  check('抖音图文静态图 liveVideoUrl 为 null', noteRes && noteRes.images[0].liveVideoUrl === null);
  check('抖音图文作者是呆呆颠', noteRes && noteRes.author.name === '呆呆颠');
  check('抖音图文标签含 秋日银杏', noteRes && noteRes.tags.indexOf('秋日银杏') !== -1, JSON.stringify(noteRes && noteRes.tags));
  check('抖音图文 video 为 null（不误标成视频）', noteRes && noteRes.video === null);
  check('抖音图文音频地址保留', noteRes && noteRes.audioUrl === 'https://music.example.com/bgm.mp3');

  console.log('--- 抖音动图 ---');
  const motion1 = parse.douyinMotionUrl({
    play_addr: { url_list: ['https://aweme.snssdk.com/aweme/v1/playwm/?video_id=abc&line=0'] },
  });
  check(
    '动图 url_list：playwm 转 play',
    motion1 === 'https://aweme.snssdk.com/aweme/v1/play/?video_id=abc&line=0',
    motion1
  );
  const motion2 = parse.douyinMotionUrl({ play_addr: { uri: 'v0300f3a0000c1234567890abcdef' } });
  check(
    '动图 opaque vid：拼成规范无水印地址',
    motion2 === 'https://aweme.snssdk.com/aweme/v1/play/?video_id=v0300f3a0000c1234567890abcdef',
    motion2
  );
  const motionEntry = parse.douyinImageEntry(
    {
      url_list: ['https://douyinpic.example.com/anim.webp'],
      width: 720,
      height: 1280,
      video: { play_addr: { uri: 'v0300f3a0000c1234567890abcdef' } },
    },
    0
  );
  check(
    '动图图片条目带 liveVideoUrl',
    !!motionEntry && motionEntry.liveVideoUrl === 'https://aweme.snssdk.com/aweme/v1/play/?video_id=v0300f3a0000c1234567890abcdef',
    JSON.stringify(motionEntry)
  );
  check('动图静态图 liveVideoUrl 为 null', parse.douyinMotionUrl(null) === null && parse.douyinMotionUrl({}) === null);

  console.log('--- 抖音视频帖（纯数据） ---');
  const videoRes = parse.parseDouyinVideoData({ x: { aweme_detail: VIDEO_DETAIL } }, '7000000000000000001', 'https://www.douyin.com/video/7000000000000000001');
  check('视频帖解析成功', !!videoRes && videoRes.ok === true, JSON.stringify(videoRes && videoRes.error));
  check('视频帖 noteType=video', videoRes && videoRes.noteType === 'video');
  check(
    '视频帖 videoUrl 已去 playwm',
    videoRes && videoRes.video && videoRes.video.url === 'https://aweme.snssdk.com/aweme/v1/play/?video_id=vid001',
    videoRes && videoRes.video && videoRes.video.url
  );
  check('视频帖音频地址保留', videoRes && videoRes.audioUrl === 'https://music.example.com/m.mp3');
  check('视频帖 images 为空', videoRes && videoRes.images.length === 0);
  check('视频帖 body 等于完整 desc（短文案）', videoRes && videoRes.body === '测试视频 #测试', videoRes && videoRes.body);

  // 长文案：标题只取前 60 字，正文保持完整，标签从文案抠出。
  const LONG_DESC = '文案正文' + '啊'.repeat(70) + ' #标签一 #标签二';
  const longVideoRes = parse.parseDouyinVideoData(
    { x: { aweme_detail: Object.assign({}, VIDEO_DETAIL, { desc: LONG_DESC }) } },
    '7000000000000000002',
    'https://www.douyin.com/video/7000000000000000002'
  );
  check('视频帖 body 等于完整 desc（长文案）', longVideoRes && longVideoRes.body === LONG_DESC);
  check(
    '视频帖 title 只取 desc 前 60 字',
    longVideoRes && longVideoRes.title === LONG_DESC.slice(0, 60),
    longVideoRes && longVideoRes.title
  );
  check(
    '视频帖 tags 从长文案抠出',
    longVideoRes &&
      longVideoRes.tags.length === 2 &&
      longVideoRes.tags[0] === '标签一' &&
      longVideoRes.tags[1] === '标签二',
    JSON.stringify(longVideoRes && longVideoRes.tags)
  );

  console.log('--- 小红书（纯数据） ---');
  const xhsBase = parse.extractXhsNote(XHS_STATE, '6b03cb56000000002a02843b', 'https://www.xiaohongshu.com/explore/6b03cb56000000002a02843b');
  check('小红书 state 解析成功', !!xhsBase && xhsBase.ok === true, JSON.stringify(xhsBase && xhsBase.error));
  check('小红书 2 张图', xhsBase && xhsBase.images.length === 2);
  check(
    '小红书 Live 图带 liveVideoUrl',
    xhsBase && xhsBase.images[0].liveVideoUrl === 'https://sns-video-v28.xhscdn.com/live1.mp4',
    xhsBase && xhsBase.images[0].liveVideoUrl
  );
  check('小红书静态图 liveVideoUrl 为 null', xhsBase && xhsBase.images[1].liveVideoUrl === null);
  check('小红书标签含 圣诞', xhsBase && xhsBase.tags.indexOf('圣诞') !== -1);
  check('小红书作者是会玩儿', xhsBase && xhsBase.author.name === '会玩儿');

  console.log('--- 快手（纯数据） ---');
  check('快手反爬 JSON 正好 63 字节', KS_BLOCKED_JSON.length === 63, '实际 ' + KS_BLOCKED_JSON.length);
  check('快手识别短链 v.kuaishou.com', parse.isKuaishouUrl('https://v.kuaishou.com/KuPc5nPF') === true);
  check('快手识别 /f/ 长链', parse.isKuaishouUrl('https://www.kuaishou.com/f/AbCdEfGh') === true);
  check('快手识别 short-video 长链', parse.isKuaishouUrl('https://www.kuaishou.com/short-video/5193494945927590140') === true);
  check('快手识别 fw/photo 分享页', parse.isKuaishouUrl('https://m.chenzhongtech.com/fw/photo/3xgqdzu8cnrpmqq') === true);
  check('抖音链接不认成快手', parse.isKuaishouUrl('https://v.douyin.com/P8U6fPHgRn8/') === false);
  check(
    '快手 short-video 长链取 id',
    parse.extractKuaishouIdFromUrl('https://www.kuaishou.com/short-video/5193494945927590140') === '5193494945927590140'
  );
  check(
    '快手短链跳转后的 fw/photo 取 id',
    parse.extractKuaishouIdFromUrl('https://v.m.chenzhongtech.com/fw/photo/3xgqdzu8cnrpmqq?cc=share_copylink&photoId=3xgqdzu8cnrpmqq') === '3xgqdzu8cnrpmqq'
  );
  check(
    '快手长视频 fw/long-video 取 id',
    parse.extractKuaishouIdFromUrl('https://kph8gvfz.m.chenzhongtech.com/fw/long-video/3xv3kqc6u2gih8i?cc=share_im') === '3xv3kqc6u2gih8i'
  );
  check('快手短链本身无 id（靠跳转）', parse.extractKuaishouIdFromUrl('https://v.kuaishou.com/KuPc5nPF') === null);
  check('快手 /f/ 长链本身无 id（靠跳转）', parse.extractKuaishouIdFromUrl('https://www.kuaishou.com/f/AbCdEfGh') === null);
  check(
    'unescapeEmbeddedText 解除 \\" \\/ \\uXXXX 转义',
    parse.unescapeEmbeddedText('https:\\/\\/a.com\\/x.mp4 \\u4e2d\\"') === 'https://a.com/x.mp4 中"',
    parse.unescapeEmbeddedText('https:\\/\\/a.com\\/x.mp4 \\u4e2d\\"')
  );
  check(
    '反爬短 JSON 判定为 blocked',
    parse.isKuaishouBlockedPage(KS_BLOCKED_JSON) === true
  );
  check(
    '正常作品页不判定为 blocked',
    parse.isKuaishouBlockedPage(KS_HTML_PLAIN) === false
  );

  const ksPlain = parse.extractKuaishouData(KS_HTML_PLAIN);
  check('快手未转义页解析成功', !!ksPlain && ksPlain.found === true, JSON.stringify(ksPlain && ksPlain.noMediaReason));
  check(
    '快手视频地址是 mainMvUrls 无水印 mp4',
    ksPlain && ksPlain.videoUrl === 'https://tymov2.a.kwimgs.com/upic/2024/12/29/22/test_b.mp4?clientCacheKey=3xgqdzu8cnrpmqq_b.mp4&tt=b&di=5751e507&bp=10000',
    ksPlain && ksPlain.videoUrl
  );
  check('快手文案取自 caption', ksPlain && ksPlain.caption === '哥哥我会魔法一人就能变成两 #为自己代言', ksPlain && ksPlain.caption);
  check('快手作者取自 userName', ksPlain && ksPlain.authorName === '秀妍日记', ksPlain && ksPlain.authorName);
  check('快手作者 id 取自 userId', ksPlain && ksPlain.authorId === '3795214411', ksPlain && ksPlain.authorId);
  check(
    '快手封面取自 coverUrls',
    ksPlain && ksPlain.coverUrl === 'https://p2.a.yximgs.com/upic/2024/12/29/22/test.jpg?clientCacheKey=3xgqdzu8cnrpmqq.jpg&di=5751e507&bp=10000',
    ksPlain && ksPlain.coverUrl
  );
  check('快手音频取自 audioUrls', ksPlain && ksPlain.audioUrl === 'https://tx2.a.yximgs.com/bs2/ost/test.m4a', ksPlain && ksPlain.audioUrl);
  check('快手 photoType=VIDEO', ksPlain && ksPlain.photoType === 'VIDEO');

  const ksEscaped = parse.extractKuaishouData(KS_HTML_ESCAPED);
  check('快手转义页解除转义后解析成功', !!ksEscaped && ksEscaped.found === true);
  check(
    '快手转义页视频地址与未转义页一致',
    ksEscaped && ksEscaped.videoUrl === ksPlain.videoUrl,
    ksEscaped && ksEscaped.videoUrl
  );
  check(
    '快手转义页文案与未转义页一致',
    ksEscaped && ksEscaped.caption === ksPlain.caption,
    ksEscaped && ksEscaped.caption
  );

  const ksFinished = parse.finishKuaishou(ksPlain, '3xgqdzu8cnrpmqq', 'https://m.gifshow.com/fw/photo/3xgqdzu8cnrpmqq');
  check('快手 finish 平台是 kuaishou', ksFinished && ksFinished.platform === 'kuaishou');
  check('快手 finish noteType=video', ksFinished && ksFinished.noteType === 'video');
  check('快手 finish video.url 是无水印地址', ksFinished && ksFinished.video && ksFinished.video.url === ksPlain.videoUrl);
  check('快手 finish 标签从文案抠出', ksFinished && ksFinished.tags.length === 1 && ksFinished.tags[0] === '为自己代言', JSON.stringify(ksFinished && ksFinished.tags));
  check('快手 finish 有音频时 audioNote 为 null', ksFinished && ksFinished.audioUrl === ksPlain.audioUrl && ksFinished.audioNote === null);

  const ksBlocked = parse.extractKuaishouData(KS_BLOCKED_JSON);
  check('快手反爬页 extract 标记 blocked', !!ksBlocked && ksBlocked.blocked === true && ksBlocked.found === false);
  const ksAlbum = parse.extractKuaishouData(KS_ALBUM_HTML);
  check(
    '快手图集无视频无图片时不编造、标记 images_unsupported',
    !!ksAlbum && ksAlbum.found === false && ksAlbum.noMediaReason === 'images_unsupported',
    JSON.stringify(ksAlbum)
  );

  console.log('--- 皮皮虾（纯数据） ---');
  check('皮皮虾识别短链 h5.pipix.com/s/', parse.isPipixiaUrl('https://h5.pipix.com/s/RhVZXrCD-Pc/') === true);
  check('皮皮虾识别作品长链 ppx/item/', parse.isPipixiaUrl('https://h5.pipix.com/ppx/item/7608926756656912678?app_id=1319') === true);
  check('抖音链接不认成皮皮虾', parse.isPipixiaUrl('https://v.douyin.com/P8U6fPHgRn8/') === false);
  check(
    '皮皮虾长链取 item id',
    parse.extractPipixiaItemIdFromUrl('https://h5.pipix.com/ppx/item/7608926756656912678?app_id=1319&app=super') === '7608926756656912678'
  );
  check('皮皮虾短链本身无 id（靠跳转）', parse.extractPipixiaItemIdFromUrl('https://h5.pipix.com/s/RhVZXrCD-Pc/') === '');
  const ppxPage = parse.extractPipixiaPageJson(PPX_HTML);
  check('皮皮虾 URL 编码 JSON 解出 ppxItemDetail', !!ppxPage && !!ppxPage.ppxItemDetail && !!ppxPage.ppxItemDetail.item);
  check('皮皮虾普通 HTML 解不出 JSON', parse.extractPipixiaPageJson('<html><body>hello</body></html>') === null);
  const ppx = parse.extractPipixiaData(PPX_HTML);
  check('皮皮虾作品页解析成功', !!ppx && ppx.found === true, JSON.stringify(ppx && ppx.noMediaReason));
  check(
    '皮皮虾优先取干净的 video_high（不在主作品里，在神评论的同 video_id 对象里）',
    ppx && ppx.videoUrl === 'https://v3-cdn-tos.ppxvod.com/f983a056c748357a2922cd30dd19cc9e/6b11a262/video/tos/cn/tos-cn-ve-0076/high.mp4?a=1319&mime_type=video_mp4',
    ppx && ppx.videoUrl
  );
  check('皮皮虾取到的流标注为 video_high', ppx && ppx.videoQuality === 'video_high', ppx && ppx.videoQuality);
  check(
    '皮皮虾整段 JSON 里找不到 video_high 时才用 video_download 兜底',
    parse.findPipixiaVideoUrl(PPX_NO_VIDEO_INNER, 'x') === null,
    JSON.stringify(parse.findPipixiaVideoUrl(PPX_NO_VIDEO_INNER, 'x'))
  );
  const ppxDlOnly = parse.extractPipixiaData(PPX_DL_ONLY_HTML);
  check(
    '皮皮虾无 video_high 时用主作品 video_download 兜底（带水印也比没有强）',
    !!ppxDlOnly && ppxDlOnly.found === true && ppxDlOnly.videoUrl === 'https://v26-cdn-tos.ppxvod.com/test123/video/tos/cn/tos-cn-ve-0076/test.mp4?a=1319&mime_type=video_mp4' && ppxDlOnly.videoQuality === 'video_download',
    ppxDlOnly && (ppxDlOnly.videoUrl + ' / ' + ppxDlOnly.videoQuality)
  );
  check('皮皮虾文案取自 content', ppx && ppx.caption === '敢想，敢干，敢认', ppx && ppx.caption);
  check('皮皮虾作者取自 author.name', ppx && ppx.authorName === '周杰抡', ppx && ppx.authorName);
  check('皮皮虾作者 id 取自 author.id', ppx && ppx.authorId === '93500227621', ppx && ppx.authorId);
  check(
    '皮皮虾封面取自 cover.url_list',
    ppx && ppx.coverUrl === 'https://p6-ppx-sign.byteimg.com/tos-cn-p-0076/cover123~tplv-f3gpralwbh-noop-v4:588:540:q80.jpeg',
    ppx && ppx.coverUrl
  );
  const ppxFinished = parse.finishPipixia(ppx, '7608926756656912678', 'https://h5.pipix.com/s/RhVZXrCD-Pc/');
  check('皮皮虾 finish 平台是 pipixia', ppxFinished && ppxFinished.platform === 'pipixia');
  check('皮皮虾 finish noteType=video', ppxFinished && ppxFinished.noteType === 'video');
  check('皮皮虾 finish video.url 是解析出的地址', ppxFinished && ppxFinished.video && ppxFinished.video.url === ppx.videoUrl);
  check('皮皮虾 finish 作者名正确', ppxFinished && ppxFinished.author && ppxFinished.author.name === '周杰抡');
  const ppxNoVideo = parse.extractPipixiaData(PPX_NO_VIDEO_HTML);
  check(
    '皮皮虾无视频作品不编造、标记 video_unsupported',
    !!ppxNoVideo && ppxNoVideo.found === false && ppxNoVideo.noMediaReason === 'video_unsupported',
    JSON.stringify(ppxNoVideo)
  );

  console.log('--- 今日头条（纯数据） ---');
  check('头条识别 m.toutiao.com 短链', parse.isToutiaoUrl('https://m.toutiao.com/is/XBcQh92et8E/') === true);
  check('头条识别 m.toutiao.com/video 长链', parse.isToutiaoUrl('https://m.toutiao.com/video/7711944642048148022/') === true);
  check('头条识别 www.toutiao.com/article 长链', parse.isToutiaoUrl('https://www.toutiao.com/article/7711944642048148022/') === true);
  check('抖音链接不认成头条', parse.isToutiaoUrl('https://v.douyin.com/P8U6fPHgRn8/') === false);
  check(
    '头条 video 长链取 gid',
    parse.extractToutiaoGidFromUrl('https://m.toutiao.com/video/7711944642048148022/?app=news_article') === '7711944642048148022'
  );
  check(
    '头条 article 长链取 gid',
    parse.extractToutiaoGidFromUrl('https://www.toutiao.com/article/7711944642048148022/') === '7711944642048148022'
  );
  check('头条短链本身无 gid（靠跳转）', parse.extractToutiaoGidFromUrl('https://m.toutiao.com/is/XBcQh92et8E/') === '');
  const ttPage = parse.extractToutiaoPageJson(TT_HTML);
  check('头条 RENDER_DATA 解出 articleInfo', !!ttPage && !!ttPage.articleInfo && ttPage.articleInfo.videoId === 'v03d16g10004dc359h7og65ophehfgh0');
  check('头条普通 HTML 解不出 JSON', parse.extractToutiaoPageJson('<html><body>hello</body></html>') === null);
  const tt = parse.extractToutiaoData(TT_HTML);
  check('头条作品页解析成功', !!tt && tt.found === true, JSON.stringify(tt && tt.noMediaReason));
  check('头条 videoId 取自 articleInfo', tt && tt.videoId === 'v03d16g10004dc359h7og65ophehfgh0', tt && tt.videoId);
  check('头条标题取自 title', tt && tt.title === '甲亢哥很有意思', tt && tt.title);
  check('头条作者取自 mediaUser.screenName', tt && tt.authorName === '你好同志', tt && tt.authorName);
  check('头条作者 id 取自 mediaUser.id', tt && tt.authorId === '3476000886762900', tt && tt.authorId);
  check(
    '头条封面取自 posterUrl',
    tt && tt.coverUrl === 'https://p3-sign.toutiaoimg.com/tos-cn-i-e874c6/cover123~tplv-tt-large.image',
    tt && tt.coverUrl
  );
  check('头条 playToken 取自 playAuthTokenV2', !!tt && !!tt.playToken);
  check(
    '头条 playToken base64 解出 GetPlayInfoToken',
    parse.decodeToutiaoPlayToken(tt.playToken) === 'Action=GetPlayInfo&Version=2019-03-15&video_id=v03d16g10004dc359h7og65ophehfgh0',
    parse.decodeToutiaoPlayToken(tt.playToken)
  );
  check('头条坏 token 解出空串', parse.decodeToutiaoPlayToken('!!!not-base64!!!') === '');
  const ttBest = parse.pickToutiaoBestMp4(TT_PLAYINFO);
  check('头条取 mp4 里 Definition 最高的 720p', !!ttBest && ttBest.url === 'https://v5-tt.toutiaovod.com/720/test.mp4' && ttBest.definition === '720p', ttBest && (ttBest.url + ' / ' + ttBest.definition));
  check('头条 1080p 的 hls 不参与 mp4 挑选', !!ttBest && ttBest.url.indexOf('.m3u8') === -1);
  check('头条干净视频 Logo 为空', !!ttBest && ttBest.logo === '', ttBest && JSON.stringify(ttBest.logo));
  const ttBestXigua = parse.pickToutiaoBestMp4(TT_PLAYINFO_XIGUA);
  check('头条西瓜来源视频 Logo 记为 xigua', !!ttBestXigua && ttBestXigua.logo === 'xigua', ttBestXigua && JSON.stringify(ttBestXigua.logo));
  check('头条空列表挑不出地址', parse.pickToutiaoBestMp4([]) === null);
  const ttFinished = parse.finishToutiao(Object.assign({}, tt, { videoUrl: ttBest.url, videoLogo: ttBest.logo }), '7711944642048148022', 'https://m.toutiao.com/is/XBcQh92et8E/');
  check('头条 finish 平台是 toutiao', ttFinished && ttFinished.platform === 'toutiao');
  check('头条 finish noteType=video', ttFinished && ttFinished.noteType === 'video');
  check('头条 finish video.url 是挑出的地址', ttFinished && ttFinished.video && ttFinished.video.url === ttBest.url);
  const ttNoVideo = parse.extractToutiaoData(TT_NO_VIDEO_HTML);
  check('头条无 videoId 时 videoId 为 null', !!ttNoVideo && ttNoVideo.found === true && ttNoVideo.videoId === null, JSON.stringify(ttNoVideo));

  console.log('--- Reddit（纯数据） ---');
  check('Reddit 识别 www.reddit.com', parse.isRedditUrl('https://www.reddit.com/r/nextfuckinglevel/comments/1ybqhi6/x/') === true);
  check('Reddit 识别 redd.it', parse.isRedditUrl('https://redd.it/1ybqhi6') === true);
  check('Reddit 识别分享短链 /r/<sub>/s/<code>', parse.isRedditUrl('https://www.reddit.com/r/nextfuckinglevel/s/y5YtxZETKt') === true);
  check('抖音链接不认成 Reddit', parse.isRedditUrl('https://v.douyin.com/P8U6fPHgRn8/') === false);
  const rdId = parse.extractRedditInfoFromUrl('https://www.reddit.com/r/nextfuckinglevel/comments/1ybqhi6/a_man_being_saved_from_crash_by_a_stranger_with_a/');
  check('Reddit /comments/ 长链取帖子 ID', !!rdId && rdId.kind === 'id' && rdId.id === '1ybqhi6', JSON.stringify(rdId));
  const rdShort = parse.extractRedditInfoFromUrl('https://redd.it/1ybqhi6');
  check('Reddit redd.it 短链取帖子 ID', !!rdShort && rdShort.kind === 'id' && rdShort.id === '1ybqhi6', JSON.stringify(rdShort));
  const rdShare = parse.extractRedditInfoFromUrl('https://www.reddit.com/r/nextfuckinglevel/s/y5YtxZETKt');
  check('Reddit 分享短链识别为 share（不含帖子 ID）', !!rdShare && rdShare.kind === 'share' && rdShare.id === 'y5YtxZETKt', JSON.stringify(rdShare));
  check('Reddit 普通链接取不到 ID', parse.extractRedditInfoFromUrl('https://www.reddit.com/r/nextfuckinglevel/') === null);
  check('Reddit detectPlatform 识别分享短链', parse.detectPlatform('https://www.reddit.com/r/nextfuckinglevel/s/y5YtxZETKt') === 'reddit');
  check('梨视频 detectPlatform 识别 video_ 长链', parse.detectPlatform('https://www.pearvideo.com/video_1001481') === 'lishipin');
  check('梨视频长链取 id', parse.extractLishipinId('https://www.pearvideo.com/video_1001481') === '1001481');
  check('腾讯频道 detectPlatform 识别 pd.qq.com 长链', parse.detectPlatform('https://pd.qq.com/g/pd00101699/post/B_76271d6a084e06001441152208377611990X60') === 'pindao');
  check('腾讯频道长链取帖子 id（35 位 hex）', parse.extractPindaoPostId('https://pd.qq.com/g/pd00101699/post/B_76271d6a084e06001441152208377611990X60?subc=639926594') === '76271d6a084e06001441152208377611990');
  check('腾讯频道 duration 换算：PT31H7M17S → 112 秒', parse.parsePindaoDuration('PT31H7M17S') === 112);
  check('腾讯频道评论参数提取 guild_number', parse.extractPindaoGuildNumber('https://pd.qq.com/g/pd00101699/post/B_76271d6a084e06001441152208377611990X60') === 'pd00101699');
  check('腾讯频道评论参数提取 SSR 发帖人 id',
    parse.extractPindaoPosterUserId('{"poster":"{\\"str_tiny_id\\":\\"144115220837761199\\"}"}') === '144115220837761199');
  {
    const pd = parse.parsePindaoCommentsData({
      retcode: 0,
      data: {
        totalNum: 1, isFinish: 1, attchInfo: 'pageNum=2',
        vecComment: [{
          id: 'c_abcX60', replyCount: 0, vecReply: [], likeInfo: { count: 1 },
          createTime: '1781321438', images: [],
          postUser: { nick: '管理员', icon: { iconUrl: 'https://thirdqq.qlogo.cn/g?b=oidb&k=x' } },
          richContents: {
            ip_location_province: '广东', images: [],
            contents: [{ text_content: { text: '嗨喽' } }], sticker: null,
          },
        }],
      },
    });
    check('小程序同步核心可解析腾讯频道评论',
      !!pd && pd.total === 1 && pd.hasMore === false && pd.comments[0].text === '嗨喽' && pd.comments[0].ipLabel === '广东',
      JSON.stringify(pd));
    const tt = parse.parseToutiaoCommentsData({
      err_no: 0, total_number: 1360, has_more: true, offset: 50,
      data: [{ comment: { id_str: '1', text: '好', user_name: '甲', publish_loc_info: '河北', digg_count: 3, reply_count: 2, create_time: 1795603478 } }],
    }, 0);
    check('小程序同步核心可解析头条评论',
      !!tt && tt.total === 1360 && tt.cursor === 50 && tt.comments[0].ipLabel === '河北',
      JSON.stringify(tt));
  }
  check('绿洲 detectPlatform 识别 m.oasis.weibo.cn 长链', parse.detectPlatform('https://m.oasis.weibo.cn/v1/h5/share?sid=4497689997350015') === 'oasis');
  check('绿洲链接不被误认成微博', parse.detectPlatform('https://m.oasis.weibo.cn/v1/h5/share?sid=4497689997350015') !== 'weibo');
  check('绿洲长链取 sid', parse.extractOasisSid('https://m.oasis.weibo.cn/v1/h5/share?sid=4497689997350015&luicode=10000011') === '4497689997350015');
  check('绿洲时长换算：04:14 → 254 秒', parse.oasisDurationSeconds('04:14') === 254);
  check('绿洲图片 nmw690 → orj1080', parse.oasisHdUrl('https://lz.sinaimg.cn/nmw690/6ade4348gy3gpjjhoh90zj20zk0zke1d.jpg') === 'https://lz.sinaimg.cn/orj1080/6ade4348gy3gpjjhoh90zj20zk0zke1d.jpg');
  check('美拍 detectPlatform 识别 meipai.com 长链', parse.detectPlatform('https://www.meipai.com/media/1132146237') === 'meipai');
  check('美拍长链取 id（10 位）', parse.extractMeipaiId('https://www.meipai.com/media/1132146237') === '1132146237');
  check('美拍长链取 id（19 位）', parse.extractMeipaiId('https://www.meipai.com/media/6731501866700535391') === '6731501866700535391');
  check(
    '美拍 video 解混淆：去 junk + base64 得 mvvideo 地址',
    parse.meipaiDecodeVideo('7761Ly9tdkn2DnPJnZpZGVvMTAubWVpdHVkYXRhLmNvbS81ZDQyYTIyZjVkMGE0c2I0anQwbHlrOTgyNV9IMjY0XzFfOGZkZGNiNjg5ZTc0ZDATubXA0') === '//mvvideo10.meitudata.com/5d42a22f5d0a4sb4jt0lyk9825_H264_1_8fddcb689e74d0.mp4'
  );
  check('配音秀 detectPlatform 识别 peiyinxiu.com 长链', parse.detectPlatform('https://peiyinxiu.com/m/148898069') === 'peiyinxiu');
  check('配音秀长链取 id', parse.extractPeiyinxiuId('http://peiyinxiu.com/m/148898069') === '148898069');
  check('配音秀长链取 id（https）', parse.extractPeiyinxiuId('https://peiyinxiu.com/m/140631778?from=share') === '140631778');
  check('md5Hex：空串', parse.md5Hex('') === 'd41d8cd98f00b204e9800998ecf8427e');
  check('md5Hex：abc', parse.md5Hex('abc') === '900150983cd24fb0d6963f7d28e17f72');
  check('md5Hex：长句', parse.md5Hex('The quick brown fox jumps over the lazy dog') === '9e107d9d372bb6826bd81d3542a419d6');
  check('快影 detectPlatform 识别 share.kwaiying.com 长链', parse.detectPlatform('https://share.kwaiying.com/share/template/index.html?id=8467216&userId=702561542395651960') === 'kuaiying');
  check('快影长链取 id（带 userId）', parse.extractKuaiyingId('https://share.kwaiying.com/share/template/index.html?id=8467216&userId=702561542395651960') === '8467216');
  check('快影长链取 templateId 参数', parse.extractKuaiyingId('https://share.kwaiying.com/share/template/index.html?templateId=37069795') === '37069795');
  check(
    '快影签名参数：timestamp 毫秒、nonce 12 位、sign 32 位 hex',
    (() => { const p = parse.kuaiyingSignParams(); return typeof p.timestamp === 'number' && p.timestamp > 1700000000000 && String(p.nonce).length === 12 && /^[0-9a-f]{32}$/.test(p.sign); })()
  );
  // freeapi 兜底：从 rapidsave 链接里取 video_url / audio_url 参数
  const rsLink = 'https://sd.rapidsave.com/download.php?permalink=https://reddit.com/r/SeenOnTheInternet/comments/1ya6pf0/nailed_it/&video_url=https://v.redd.it/eknrmkrhyy4i1/CMAF_360.mp4?source=fallback&audio_url=https://v.redd.it/eknrmkrhyy4i1/CMAF_AUDIO_128.mp4';
  const rsVm = rsLink.match(/[?&]video_url=([^&]+)/);
  const rsAm = rsLink.match(/[?&]audio_url=([^&]+)/);
  check('Reddit 兜底：rapidsave 链接取 video_url', !!rsVm && decodeURIComponent(rsVm[1]) === 'https://v.redd.it/eknrmkrhyy4i1/CMAF_360.mp4?source=fallback', rsVm ? decodeURIComponent(rsVm[1]) : 'null');
  check('Reddit 兜底：rapidsave 链接取 audio_url', !!rsAm && decodeURIComponent(rsAm[1]) === 'https://v.redd.it/eknrmkrhyy4i1/CMAF_AUDIO_128.mp4', rsAm ? decodeURIComponent(rsAm[1]) : 'null');
  check('Reddit 兜底：无 video_url 时不误取', 'https://example.com/x.mp4'.match(/[?&]video_url=([^&]+)/) === null);

  console.log('--- 哔哩哔哩（纯数据） ---');
  check('B 站长链提取 BV 号', parse.extractBvidFromUrl('https://www.bilibili.com/video/BV13v411v7Zo') === 'BV13v411v7Zo');
  check('B 站长链 ?p=2 也能提取 BV 号', parse.extractBvidFromUrl('https://www.bilibili.com/video/BV13v411v7Zo/?p=2') === 'BV13v411v7Zo');
  check(
    'B 站分享文案里提取 BV 号',
    parse.extractBvidFromUrl('【何同学】整理自己的生活 https://www.bilibili.com/video/BV13v411v7Zo') === 'BV13v411v7Zo'
  );
  check('b23.tv 短链本身无 BV 号（靠跳转）', parse.extractBvidFromUrl('https://b23.tv/xxxBili') === null);
  check('av 号链接提不到 BV 号', parse.extractBvidFromUrl('https://www.bilibili.com/video/av123456') === null);
  check('B 站页面 HTML 里提取 BV 号', parse.extractBvidFromHtml('<a href="/video/BV1toVL64ENg/">x</a>') === 'BV1toVL64ENg');
  check('B 站页面 "bvid" 字段提取 BV 号', parse.extractBvidFromHtml('{"bvid":"BV13v411v7Zo","aid":1}') === 'BV13v411v7Zo');
  check('B 站清晰度 64 是 720P 高清', parse.bilibiliQualityLabel(64) === '720P 高清');
  check('B 站清晰度 80 是 1080P 全高清', parse.bilibiliQualityLabel(80) === '1080P 全高清');
  check('B 站未知 qn 回落成数字 P', parse.bilibiliQualityLabel(999) === '999P');

  const bili2p = parse.parseBilibiliViewData(BILI_VIEW_2P, 'BV13v411v7Zo', 'https://www.bilibili.com/video/BV13v411v7Zo', 1);
  check('B 站 view 解析成功', !!bili2p && bili2p.ok === true, JSON.stringify(bili2p && bili2p.error));
  check('B 站 view 平台是 bilibili', bili2p && bili2p.platform === 'bilibili');
  check('B 站 view noteType=video', bili2p && bili2p.noteType === 'video');
  check('B 站 view 标题是何同学', bili2p && bili2p.title === '【何同学】整理自己的生活（P2附库克采访）', bili2p && bili2p.title);
  check('B 站 view UP 主是老师好我叫何同学', bili2p && bili2p.author.name === '老师好我叫何同学');
  check(
    'B 站 view 封面 http 升级成 https',
    bili2p && bili2p.coverUrl === 'https://i2.hdslb.com/bfs/archive/c1fc748d3e30811ff2f0d4f2d7a77fb562966.jpg',
    bili2p && bili2p.coverUrl
  );
  check('B 站 view 分 P 列表 2 个', bili2p && bili2p.parts.length === 2);
  check('B 站 view 默认选 P1', bili2p && bili2p.part.page === 1 && bili2p.part.cid === 299328303, JSON.stringify(bili2p && bili2p.part));
  check(
    'B 站 view 指定 ?p=2 选 P2',
    (() => {
      const r = parse.parseBilibiliViewData(BILI_VIEW_2P, 'BV13v411v7Zo', 'https://www.bilibili.com/video/BV13v411v7Zo', 2);
      return r && r.part.page === 2 && r.part.cid === 299329375;
    })()
  );
  check('B 站 pickPart 越界取最后一 P', parse.pickBilibiliPart(bili2p.parts, 99).page === 2);
  check('B 站 pickPart 第 0 页取第 1P', parse.pickBilibiliPart(bili2p.parts, 0).page === 1);
  check('B 站 view 总时长 1663 秒', bili2p && bili2p.duration === 1663);
  check('B 站 view 无图片、无标签', bili2p && bili2p.images.length === 0 && bili2p.tags.length === 0);
  check('B 站 view 直链有效期提示已写', bili2p && typeof bili2p.videoNote === 'string' && bili2p.videoNote.indexOf('25 分钟') !== -1);

  const bili412 = parse.parseBilibiliViewData(BILI_VIEW_412, 'BV13v411v7Zo', '', 1);
  check('B 站 view -412 标被拦 bili_blocked', !!bili412 && bili412.ok === false && bili412.errorCode === 'bili_blocked');
  const bili400 = parse.parseBilibiliViewData(BILI_VIEW_400, 'BV13v411v7Zo', '', 1);
  check('B 站 view -400 标可重试 bili_retryable', !!bili400 && bili400.ok === false && bili400.errorCode === 'bili_retryable');
  const bili404 = parse.parseBilibiliViewData(BILI_VIEW_404, 'BV13v411v7Zo', '', 1);
  check('B 站 view -404 标 note_unavailable', !!bili404 && bili404.ok === false && bili404.errorCode === 'note_unavailable');
  check('B 站 view 非 JSON 返回标被拦', parse.parseBilibiliViewData(null, 'BV13v411v7Zo', '', 1).errorCode === 'bili_blocked');

  const biliPage = parse.parseBilibiliPageData(BILI_STATE_2P, 'BV13v411v7Zo', 'https://www.bilibili.com/video/BV13v411v7Zo', 1);
  check('B 站页面兜底解析成功', !!biliPage && biliPage.ok === true && biliPage.title === '【何同学】整理自己的生活（P2附库克采访）');
  check('B 站页面兜底分 P 列表 2 个', biliPage && biliPage.parts.length === 2 && biliPage.parts[1].cid === 299329375);
  check('B 站页面无 videoData 时明确失败', parse.parseBilibiliPageData({}, 'BV13v411v7Zo', '', 1).ok === false);

  const biliStream64 = parse.parseBilibiliPlayurlData(BILI_PLAYURL_64);
  check('B 站 playurl 单文件 MP4 解析成功', !!biliStream64 && biliStream64.ok === true, JSON.stringify(biliStream64));
  check(
    'B 站 playurl 取 size 最大的 durl',
    biliStream64 && biliStream64.videoUrl === 'https://upos-sz-mirrorcosov.bilivideo.com/upgcxcode/59/16/38728761659/38728761659-1-192.mp4?e=ig8euxZM2rNcNbRahbdVhwdlhWu',
    biliStream64 && biliStream64.videoUrl
  );
  check('B 站 playurl 实际清晰度 720P（qn=64）', biliStream64 && biliStream64.quality === 64 && biliStream64.qualityLabel === '720P 高清');
  check('B 站 playurl 单文件不是 DASH', biliStream64 && biliStream64.dashAvailable === false);

  const biliStream80 = parse.parseBilibiliPlayurlData(BILI_PLAYURL_80);
  check('B 站 playurl P2 实际清晰度 1080P（qn=80）', biliStream80 && biliStream80.quality === 80 && biliStream80.qualityLabel === '1080P 全高清');

  const biliDash = parse.parseBilibiliPlayurlData(BILI_PLAYURL_DASH);
  check(
    'B 站 playurl 只有 DASH 时 videoUrl 为 null、dashAvailable 为 true',
    !!biliDash && biliDash.ok === true && biliDash.videoUrl === null && biliDash.dashAvailable === true
  );
  check(
    'B 站 DASH 音频按 bandwidth 最大挑',
    biliDash && biliDash.dashAudioUrl === 'https://upos-sz-mirrorcosov.bilivideo.com/upgcxcode/audio30280.m4a',
    biliDash && biliDash.dashAudioUrl
  );
  check('B 站 playurl 无 durl 无 dash 时明确失败', parse.parseBilibiliPlayurlData({ code: 0, data: { quality: 64 } }).ok === false);
  check('B 站 playurl -404 标 note_unavailable', parse.parseBilibiliPlayurlData(BILI_VIEW_404).errorCode === 'note_unavailable');

  const biliFin64 = parse.finishBilibili(bili2p, biliStream64);
  check('B 站 finish 视频地址是单文件 MP4', biliFin64 && biliFin64.video && biliFin64.video.url === biliStream64.videoUrl);
  check(
    'B 站 finish 720P 时 qualityNote 写明匿名上限',
    biliFin64 && typeof biliFin64.qualityNote === 'string' && biliFin64.qualityNote.indexOf('720P') !== -1,
    biliFin64 && biliFin64.qualityNote
  );
  check('B 站 finish 音频在视频里、无需单独下载', biliFin64 && biliFin64.audioUrl === null && biliFin64.audioNote.indexOf('音频已在视频里') !== -1);
  const biliFin80 = parse.finishBilibili(bili2p, biliStream80);
  check('B 站 finish 1080P 时 qualityNote 为 null', biliFin80 && biliFin80.qualityNote === null);
  const biliFinDash = parse.finishBilibili(bili2p, biliDash);
  check(
    'B 站 finish DASH 时 video 为 null、提示写明暂不支持合并',
    biliFinDash && biliFinDash.video === null && biliFinDash.videoNote.indexOf('DASH') !== -1 && biliFinDash.videoNote.indexOf('暂不支持合并') !== -1
  );
  check('B 站 finish DASH 时音频轨保留', biliFinDash && biliFinDash.audioUrl === biliDash.dashAudioUrl);

  console.log('--- 微博（纯数据） ---');
  check('微博 bid→mid：PnoNfF9Be → 5155768539808352', parse.weiboBidToMid('PnoNfF9Be') === '5155768539808352', parse.weiboBidToMid('PnoNfF9Be'));
  check('微博 bid→mid：PnoNfF9Bi → 5155768539808356', parse.weiboBidToMid('PnoNfF9Bi') === '5155768539808356', parse.weiboBidToMid('PnoNfF9Bi'));
  check('微博 bid→mid：单字符 1 → 1', parse.weiboBidToMid('1') === '1');
  check('微博 bid→mid：非法字符返回 null', parse.weiboBidToMid('Pno!') === null);
  check('微博 bid→mid：空串返回 null', parse.weiboBidToMid('') === null);
  check('微博识别 weibo.com 链接', parse.isWeiboUrl('https://weibo.com/1234567890/PnoNfF9Be') === true);
  check('微博识别 m.weibo.cn 链接', parse.isWeiboUrl('https://m.weibo.cn/status/5155768539808352') === true);
  check('微博识别 video.weibo.com 链接', parse.isWeiboUrl('https://video.weibo.com/show?fid=1034:abc123') === true);
  check('微博识别 t.cn 短链', parse.isWeiboUrl('https://t.cn/A6kXyZ123') === true);
  check('微博识别 mapp fx 链接', parse.isWeiboUrl('https://mapp.api.weibo.cn/fx/abc123.html') === true);
  check('抖音链接不认成微博', parse.isWeiboUrl('https://v.douyin.com/P8U6fPHgRn8/') === false);
  check(
    '微博 weibo.com/<uid>/<bid> 提取 bid',
    JSON.stringify(parse.extractWeiboIdFromUrl('https://weibo.com/1234567890/PnoNfF9Be')) === JSON.stringify({ kind: 'bid', id: 'PnoNfF9Be' }),
    JSON.stringify(parse.extractWeiboIdFromUrl('https://weibo.com/1234567890/PnoNfF9Be'))
  );
  check(
    '微博 m.weibo.cn/status/<mid> 提取 mid',
    JSON.stringify(parse.extractWeiboIdFromUrl('https://m.weibo.cn/status/5155768539808352')) === JSON.stringify({ kind: 'mid', id: '5155768539808352' })
  );
  check(
    '微博 video.weibo.com/show?fid= 提取 fid',
    JSON.stringify(parse.extractWeiboIdFromUrl('https://video.weibo.com/show?fid=1034:abc123')) === JSON.stringify({ kind: 'fid', id: '1034:abc123' })
  );
  check(
    '微博 t.cn 识别为 redirect（需跳转归一）',
    JSON.stringify(parse.extractWeiboIdFromUrl('https://t.cn/A6kXyZ123')) === JSON.stringify({ kind: 'redirect', id: '' })
  );
  check(
    '微博 mapp fx 识别为 redirect（需跳转归一）',
    JSON.stringify(parse.extractWeiboIdFromUrl('https://mapp.api.weibo.cn/fx/abc123.html')) === JSON.stringify({ kind: 'redirect', id: '' })
  );
  check('微博 weibo.com/<uid>/home 不认成帖子', parse.extractWeiboIdFromUrl('https://weibo.com/1234567890/home') === null);
  check('微博非微博链接返回 null', parse.extractWeiboIdFromUrl('https://www.baidu.com/s?wd=test') === null);
  check(
    '微博 stripWeiboHtml：<br> 换行、去标签、解实体',
    parse.stripWeiboHtml('第一行<br>第二行 &amp; &lt;tag&gt;') === '第一行\n第二行 & <tag>',
    parse.stripWeiboHtml('第一行<br>第二行 &amp; &lt;tag&gt;')
  );
  check(
    '微博 stripWeiboHtml：链接标签只留文字',
    parse.stripWeiboHtml('<a href="x">#话题#</a>内容') === '#话题#内容'
  );
  check(
    '微博话题提取 #公园# #散步',
    JSON.stringify(parse.extractWeiboTags('#公园# 去散步 #散步')) === JSON.stringify(['公园', '散步']),
    JSON.stringify(parse.extractWeiboTags('#公园# 去散步 #散步'))
  );
  check('微博无话题时标签为空', parse.extractWeiboTags('没有话题').length === 0);
  check('微博话题去重', parse.extractWeiboTags('#a #a#').length === 1);

  const wbVideoPriority = parse.weiboVideoFromPageInfo({
    type: 'video',
    media_info: { mp4_ld_mp4: 'https://f.video.weibocdn.com/ld.mp4', stream_url: 'https://f.video.weibocdn.com/stream.mp4' },
    urls: { mp4_720p_mp4: 'https://f.video.weibocdn.com/720p.mp4' },
  });
  check(
    '微博视频优先级：有 720p 键时先取 mp4_720p_mp4',
    !!wbVideoPriority && wbVideoPriority.url === 'https://f.video.weibocdn.com/720p.mp4' && wbVideoPriority.qualityLabel === '720P' && wbVideoPriority.sourceKey === 'mp4_720p_mp4',
    JSON.stringify(wbVideoPriority)
  );
  check(
    '微博视频优先级：只有 stream_url_hd 时取它、标高清',
    (() => {
      const v = parse.weiboVideoFromPageInfo({ type: 'video', media_info: { stream_url_hd: 'https://f.video.weibocdn.com/hd.mp4' }, urls: {} });
      return v && v.url === 'https://f.video.weibocdn.com/hd.mp4' && v.qualityLabel === '高清' && v.sourceKey === 'stream_url_hd';
    })()
  );
  check(
    '微博视频优先级：只有 mp4_hd_mp4 时取它、标高清',
    (() => {
      const v = parse.weiboVideoFromPageInfo({ type: 'video', media_info: { mp4_hd_mp4: 'https://f.video.weibocdn.com/hd2.mp4' } });
      return v && v.url === 'https://f.video.weibocdn.com/hd2.mp4' && v.qualityLabel === '高清';
    })()
  );
  check(
    '微博视频优先级：只有 stream_url 时取它、标标清',
    (() => {
      const v = parse.weiboVideoFromPageInfo({ type: 'video', media_info: { stream_url: 'https://f.video.weibocdn.com/s.mp4' } });
      return v && v.url === 'https://f.video.weibocdn.com/s.mp4' && v.qualityLabel === '标清';
    })()
  );
  check(
    '微博视频优先级：只有 mp4_ld_mp4 时取它、标流畅',
    (() => {
      const v = parse.weiboVideoFromPageInfo({ type: 'video', media_info: { mp4_ld_mp4: 'https://f.video.weibocdn.com/ld.mp4' } });
      return v && v.url === 'https://f.video.weibocdn.com/ld.mp4' && v.qualityLabel === '流畅';
    })()
  );
  check('微博视频优先级：type 不是 video 时返回 null', parse.weiboVideoFromPageInfo({ type: 'image', media_info: { stream_url: 'https://x.mp4' } }) === null);
  check('微博视频优先级：page_info 为空返回 null', parse.weiboVideoFromPageInfo(null) === null);

  const wbText = parse.parseWeiboShowData(WB_SHOW_TEXT);
  check('微博 show 解析成功', !!wbText && wbText.ok === true, JSON.stringify(wbText && wbText.error));
  check('微博 show 文案取 raw_text', wbText && wbText.mblog.body === '今天天气很好，去公园走了走 #公园 #散步', wbText && wbText.mblog.body);
  check('微博 show 作者是测试博主', wbText && wbText.mblog.authorName === '测试博主');
  check('微博 show 作者 id 取 idstr', wbText && wbText.mblog.authorId === '1234567890');
  check(
    '微博 show 九宫格 3 张、large.url、标 original、宽高取 large.geo',
    wbText &&
      wbText.mblog.images.length === 3 &&
      wbText.mblog.images[0].url === 'https://wx1.sinaimg.cn/large/pid1.jpg' &&
      wbText.mblog.images[0].quality === 'original' &&
      wbText.mblog.images[0].originalUrl === 'https://wx1.sinaimg.cn/large/pid1.jpg' &&
      wbText.mblog.images[0].width === 1320 &&
      wbText.mblog.images[0].height === 990,
    JSON.stringify(wbText && wbText.mblog.images[0])
  );
  check('微博 show 标签含 公园 与 散步', wbText && wbText.mblog.tags.indexOf('公园') !== -1 && wbText.mblog.tags.indexOf('散步') !== -1, JSON.stringify(wbText && wbText.mblog.tags));
  check('微博 show picNum=3、非长文', wbText && wbText.mblog.picNum === 3 && wbText.mblog.isLongText === false);
  check('微博 show 无视频时 video 为 null', wbText && wbText.mblog.video === null);

  const wbTextFallback = parse.parseWeiboShowData({
    ok: 1,
    data: { text: '带<a href="#">链接</a>的<br>文案', user: { screen_name: 'x' } },
  });
  check(
    '微博 show 无 raw_text 时用 text 去标签',
    wbTextFallback && wbTextFallback.mblog.body === '带链接的\n文案',
    wbTextFallback && wbTextFallback.mblog.body
  );
  const wbShowGone = parse.parseWeiboShowData({ ok: 0, msg: '微博不存在' });
  check('微博 show ok:0 且 msg 含不存在时标 note_unavailable', !!wbShowGone && wbShowGone.ok === false && wbShowGone.errorCode === 'note_unavailable');
  check('微博 show 非 JSON 返回标 weibo_error', parse.parseWeiboShowData(null).errorCode === 'weibo_error');
  check(
    '微博 show data 里无文案时明确失败',
    parse.parseWeiboShowData({ ok: 1, data: { user: {} } }).ok === false
  );

  const wbRetweet = parse.parseWeiboMblog(WB_SHOW_RETWEET.data, 0);
  check(
    '微博转发帖正文含自己文案 + 转发 @原作者：原帖文案',
    !!wbRetweet && wbRetweet.body === '转一个\n\n转发 @原作者：原帖内容 #原帖',
    wbRetweet && wbRetweet.body
  );
  check('微博转发帖作者是转发者', wbRetweet && wbRetweet.authorName === '转发者');
  check('微博转发帖无图时用原帖的图', wbRetweet && wbRetweet.images.length === 1 && wbRetweet.images[0].url === 'https://wx1.sinaimg.cn/large/pid9.jpg');
  check('微博转发帖无视频时用原帖的视频', wbRetweet && wbRetweet.video && wbRetweet.video.url === 'https://f.video.weibocdn.com/rt.mp4');
  check('微博转发帖 retweeted 为 true', wbRetweet && wbRetweet.retweeted === true);
  check('微博转发帖标签从合并后文案抠出', wbRetweet && wbRetweet.tags.indexOf('原帖') !== -1);

  const wbMinfo = parse.parseWeiboMblog(WB_MINFO, 0);
  check(
    '微博 pics 为空时用 pic_infos[].large.url 补图',
    !!wbMinfo && wbMinfo.images.length === 2 && wbMinfo.images[0].url === 'https://wx2.sinaimg.cn/large/pidA.jpg',
    JSON.stringify(wbMinfo && wbMinfo.images)
  );

  check('微博 extend 取 longTextContent', parse.parseWeiboExtendData(WB_EXTEND_VIDEO) === '一段视频，这是完整长文案，比截断的 raw_text 更长 #视频');
  check('微博 extend 无长文时返回 null', parse.parseWeiboExtendData({ ok: 1, data: {} }) === null);

  const wbAjax = parse.parseWeiboAjaxData(WB_AJAX_VIDEO);
  check(
    '微博 ajax 高清取 playback_list 里最大的 mp4（1080P）',
    !!wbAjax && wbAjax.url === 'https://f.video.weibocdn.com/1080p_hd.mp4' && wbAjax.qualityLabel === '1080P' && wbAjax.height === 1080,
    JSON.stringify(wbAjax)
  );
  check('微博 ajax 过滤掉 m3u8（只留 video/mp4）', !!wbAjax && wbAjax.url.indexOf('.m3u8') === -1);
  check('微博 ajax 无 playback_list 时返回 null', parse.parseWeiboAjaxData({ ok: 1, data: { page_info: { media_info: {} } } }) === null);
  check('微博 ajax 非 JSON 时返回 null', parse.parseWeiboAjaxData(null) === null);

  const wbVisitor = parse.parseWeiboVisitorResponse(WB_VISITOR_JSONP);
  check(
    '微博访客 JSONP 解析出 sub/subp',
    !!wbVisitor && wbVisitor.sub === '_2A1234567890' && wbVisitor.subp === '0033abc-def',
    JSON.stringify(wbVisitor)
  );
  const wbTid = parse.parseWeiboVisitorResponse(WB_GEN_TID);
  check('微博 genvisitor 解析出 tid', !!wbTid && wbTid.tid === 'TID123456', JSON.stringify(wbTid));
  check('微博访客返回垃圾时返回 null', parse.parseWeiboVisitorResponse('not json at all') === null);
  check('微博访客 Cookie 拼成 SUB=…; SUBP=…', parse.weiboVisitorCookie({ sub: 'S', subp: 'P' }) === 'SUB=S; SUBP=P');
  check('微博访客 Cookie 无 subp 时只有 SUB', parse.weiboVisitorCookie({ sub: 'S' }) === 'SUB=S');
  check('微博访客 Cookie 无 sub 时为空串', parse.weiboVisitorCookie(null) === '');

  const wbMain720 = { url: 'https://f.video.weibocdn.com/720p.mp4', qualityLabel: '720P', sourceKey: 'mp4_720p_mp4', height: 720 };
  const wbHd1080 = { url: 'https://f.video.weibocdn.com/1080p_hd.mp4', qualityLabel: '1080P', height: 1080 };
  const wbHd720 = { url: 'https://f.video.weibocdn.com/720p_hd.mp4', qualityLabel: '720P', height: 720 };
  check(
    '微博高清更清晰时替换主路线视频',
    parse.weiboPickBetterVideo(wbMain720, wbHd1080).url === 'https://f.video.weibocdn.com/1080p_hd.mp4'
  );
  check(
    '微博高清不高时保留主路线视频',
    parse.weiboPickBetterVideo(wbMain720, wbHd720).url === 'https://f.video.weibocdn.com/720p.mp4'
  );
  check(
    '微博主路线是 stream_url_hd（高度未知）且高清只有 720P 时保留主路线',
    parse.weiboPickBetterVideo({ url: 'https://x/hd.mp4', qualityLabel: '高清', sourceKey: 'stream_url_hd', height: null }, wbHd720).url === 'https://x/hd.mp4'
  );
  check(
    '微博主路线无视频时直接用高清',
    parse.weiboPickBetterVideo(null, wbHd1080).url === 'https://f.video.weibocdn.com/1080p_hd.mp4'
  );

  check(
    '微博 fid 兜底：播放页里优先取含 720 的 mp4',
    parse.weiboFindMp4InHtml('<video src="https://f.video.weibocdn.com/a.mp4"></video><a href="https://f.video.weibocdn.com/b720.mp4">x</a>') === 'https://f.video.weibocdn.com/b720.mp4'
  );
  check('微博 fid 兜底：无 mp4 时返回 null', parse.weiboFindMp4InHtml('<html>no video</html>') === null);

  const wbFinLow = parse.finishWeibo(
    { body: 'x', authorName: 'a', authorAvatar: '', authorId: '', images: [], video: wbMain720, coverUrl: null, tags: [] },
    '5155768539808356',
    'https://m.weibo.cn/status/5155768539808356',
    { hdFailed: true }
  );
  check('微博 finish 平台是 weibo、noteType=video', wbFinLow && wbFinLow.platform === 'weibo' && wbFinLow.noteType === 'video');
  check('微博 finish 视频带 qualityLabel 720P', wbFinLow && wbFinLow.video && wbFinLow.video.qualityLabel === '720P');
  check(
    '微博 finish 主路线 ≤720p 且高清失败时 videoNote 如实说明',
    wbFinLow && typeof wbFinLow.videoNote === 'string' && wbFinLow.videoNote.indexOf('≤720P') !== -1,
    wbFinLow && wbFinLow.videoNote
  );
  check('微博 finish 有视频时 audioNote 说明音频在视频里', wbFinLow && wbFinLow.audioUrl === null && wbFinLow.audioNote.indexOf('音频在视频里') !== -1);
  const wbFinHd = parse.finishWeibo(
    { body: 'x', authorName: 'a', authorAvatar: '', authorId: '', images: [], video: { url: 'https://x/hd.mp4', qualityLabel: '高清', sourceKey: 'stream_url_hd', height: null }, coverUrl: null, tags: [] },
    '1',
    '',
    { hdFailed: true }
  );
  check('微博 finish 主路线已是高清键时不写 ≤720P 提示', wbFinHd && wbFinHd.videoNote === null);

  console.log('--- 全流程（mock wx.request） ---');
  const douyinFlow = await parse.parseNote('https://v.douyin.com/P8U6fPHgRn8/');
  check(
    '全流程：呆呆颠图文短链直连解析成功',
    !!douyinFlow && douyinFlow.ok === true && douyinFlow.noteType === 'image' && douyinFlow.images.length === 1,
    JSON.stringify(douyinFlow && (douyinFlow.error || douyinFlow))
  );

  const douyin403Flow = await parse.parseNote('https://v.douyin.com/403test/');
  check(
    '分步报错：抖音短链回 403 时 errorCode=douyin_shortlink_403、报错写明是短链那步',
    !!douyin403Flow &&
      douyin403Flow.ok === false &&
      douyin403Flow.errorCode === 'douyin_shortlink_403' &&
      douyin403Flow.error.indexOf('短链那步直接回了 403') !== -1,
    JSON.stringify(douyin403Flow)
  );

  const douyinEmpty403Flow = await parse.parseNote('https://v.douyin.com/empty403/');
  check(
    '分步报错：短链空壳页 + 详情接口 403 时 errorCode=douyin_detail_403、报错写明两步',
    !!douyinEmpty403Flow &&
      douyinEmpty403Flow.ok === false &&
      douyinEmpty403Flow.errorCode === 'douyin_detail_403' &&
      douyinEmpty403Flow.error.indexOf('详情接口那步又回了 403') !== -1,
    JSON.stringify(douyinEmpty403Flow)
  );

  console.log('--- 抖音 ttwid ---');
  const TTWID_A = '1|' + 'A'.repeat(30) + '|1760000000|' + 'a'.repeat(64);
  const TTWID_B = '1|' + 'B'.repeat(30) + '|1760000000|' + 'a'.repeat(64);
  check(
    'ttwid 注册响应解析：Set-Cookie 字符串提取 + URL-decode',
    parse.parseTtwidFromSetCookie(
      'ttwid=' + encodeURIComponent(TTWID_A) + '; Max-Age=31536000; Path=/; Domain=.bytedance.com'
    ) === TTWID_A
  );
  check(
    'ttwid 注册响应解析：Set-Cookie 数组 + 小写键名也取得到',
    parse.extractTtwidFromHeaders({ 'set-cookie': ['session=x; Path=/', 'ttwid=' + encodeURIComponent(TTWID_B) + '; Path=/'] }) === TTWID_B
  );
  check(
    'ttwid 注册响应解析：没有 ttwid / 格式不对时返回 null',
    parse.parseTtwidFromSetCookie('session=abc; Path=/') === null &&
      parse.parseTtwidFromSetCookie('ttwid=not-a-token; Path=/') === null &&
      parse.parseTtwidFromSetCookie(null) === null
  );
  check(
    'ttwid 注册响应解析：res.cookies 数组里有 ttwid、header 为空时也取得到',
    parse.extractTtwidFromResponse({
      header: {},
      cookies: ['session=x; Path=/', 'ttwid=' + encodeURIComponent(TTWID_B) + '; Max-Age=31536000; Path=/'],
    }) === TTWID_B
  );
  check(
    'ttwid 注册响应解析：只有 header Set-Cookie 时仍取得到、两处都没有返回 null',
    parse.extractTtwidFromResponse({
      header: { 'Set-Cookie': 'ttwid=' + encodeURIComponent(TTWID_A) + '; Path=/' },
    }) === TTWID_A && parse.extractTtwidFromResponse({ header: {}, cookies: [] }) === null &&
      parse.extractTtwidFromResponse({}) === null
  );
  // 注册走 res.cookies 通道：header 里没有 Set-Cookie，注册仍成功。
  parse.clearDouyinTtwidCache();
  ttwidRegisterCalls = 0;
  ttwidRegisterViaCookies = true;
  const registeredViaCookies = await parse.registerDouyinTtwid();
  check(
    'ttwid 注册走 res.cookies 通道：header 无 Set-Cookie 时注册仍返回 token',
    registeredViaCookies === TTWID_A && ttwidRegisterCalls === 1,
    String(registeredViaCookies)
  );
  ttwidRegisterViaCookies = false;
  check(
    'ttwid 干净地址选择：note 用 /share/note/<id>/、video 用 /share/video/<id>/',
    parse.douyinShareUrl('7712788265308584522', 'note') === 'https://www.iesdouyin.com/share/note/7712788265308584522/' &&
      parse.douyinShareUrl('7000000000000000001', 'video') === 'https://www.iesdouyin.com/share/video/7000000000000000001/'
  );
  check(
    'ttwid 类型判断：链接 /video/、页面 /share/note/、router 图文、render 视频各走各的',
    parse.detectDouyinShareKind('https://www.douyin.com/video/7000000000000000001', '', '7000000000000000001', null, null) === 'video' &&
      parse.detectDouyinShareKind('https://v.douyin.com/xxx/', '<a href="/share/note/7712788265308584522/">x</a>', '7712788265308584522', null, null) === 'note' &&
      parse.detectDouyinShareKind('https://v.douyin.com/xxx/', '', '7712788265308584522', DOUYIN_ROUTER, null) === 'note' &&
      parse.detectDouyinShareKind('https://v.douyin.com/xxx/', '', '7000000000000000001', null, { x: { aweme_detail: VIDEO_DETAIL } }) === 'video' &&
      parse.detectDouyinShareKind('https://v.douyin.com/xxx/', '', '1', null, null) === null
  );

  // 注册 + 缓存：注册一次进 wx 存储，第二次取用缓存不再注册。
  parse.clearDouyinTtwidCache();
  ttwidRegisterCalls = 0;
  const registered = await parse.registerDouyinTtwid();
  check('ttwid 注册成功返回 token、注册只调一次', registered === TTWID_A && ttwidRegisterCalls === 1, registered);
  const cached = await parse.getDouyinTtwid(false);
  check('ttwid 缓存命中：第二次取不再注册', cached === TTWID_A && ttwidRegisterCalls === 1, String(cached));
  parse.clearDouyinTtwidCache();
  check('ttwid 清缓存后缓存失效、重新注册拿到新 token', (await parse.getDouyinTtwid(false)) === TTWID_B && ttwidRegisterCalls === 2);

  // 全流程：短链空壳页 → 注册 → 带 Cookie 抓干净 note 页 → 呆呆颠图文。
  parse.clearDouyinTtwidCache();
  ttwidRegisterCalls = 0;
  sharePageRequests.length = 0;
  const ttwidNoteFlow = await parse.parseNote('https://v.douyin.com/ttwidnote/');
  check(
    '全流程：ttwid 图文短链经干净分享页解析成功、作者是呆呆颠',
    !!ttwidNoteFlow && ttwidNoteFlow.ok === true && ttwidNoteFlow.noteType === 'image' && ttwidNoteFlow.author.name === '呆呆颠' && ttwidNoteFlow.images.length === 1,
    JSON.stringify(ttwidNoteFlow && (ttwidNoteFlow.error || ttwidNoteFlow))
  );
  check(
    '全流程：ttwid 图文抓的是干净 /share/note/ 地址、请求头带了 Cookie: ttwid=',
    sharePageRequests.length === 1 &&
      sharePageRequests[0].url === 'https://www.iesdouyin.com/share/note/7712788265308584522/' &&
      sharePageRequests[0].cookie === 'ttwid=' + TTWID_A,
    JSON.stringify(sharePageRequests)
  );
  check('全流程：ttwid 图文只注册一次', ttwidRegisterCalls === 1, '注册次数 ' + ttwidRegisterCalls);
  const ttwidNoteFlow2 = await parse.parseNote('https://v.douyin.com/ttwidnote/');
  check(
    '全流程：ttwid 缓存复用，第二次解析不再注册',
    !!ttwidNoteFlow2 && ttwidNoteFlow2.ok === true && ttwidRegisterCalls === 1,
    '注册次数 ' + ttwidRegisterCalls
  );

  // 全流程：视频短链空壳页 → 干净 /share/video/ 地址 → 视频帖、无水印地址。
  parse.clearDouyinTtwidCache();
  ttwidRegisterCalls = 0;
  sharePageRequests.length = 0;
  const ttwidVideoFlow = await parse.parseNote('https://v.douyin.com/ttwidvideo/');
  check(
    '全流程：ttwid 视频短链经干净 /share/video/ 页解析成功、video 地址是无水印 play',
    !!ttwidVideoFlow && ttwidVideoFlow.ok === true && ttwidVideoFlow.noteType === 'video' &&
      !!ttwidVideoFlow.video && ttwidVideoFlow.video.url === 'https://aweme.snssdk.com/aweme/v1/play/?video_id=vid001',
    JSON.stringify(ttwidVideoFlow && (ttwidVideoFlow.error || ttwidVideoFlow))
  );
  check(
    '全流程：ttwid 视频抓的是干净 /share/video/ 地址且带 Cookie',
    sharePageRequests.length === 1 &&
      sharePageRequests[0].url === 'https://www.iesdouyin.com/share/video/7000000000000000001/' &&
      sharePageRequests[0].cookie === 'ttwid=' + TTWID_A,
    JSON.stringify(sharePageRequests)
  );

  // 全流程：干净页第 1 次空数据 → 重注册一次（token 从 A 换成 B）再抓 → 成功。
  parse.clearDouyinTtwidCache();
  ttwidRegisterCalls = 0;
  sharePageRequests.length = 0;
  sharePageCalls = {};
  const ttwidRetryFlow = await parse.parseNote('https://v.douyin.com/ttwidretry/');
  check(
    '全流程：ttwid 空数据时重注册一次再试，最终解析成功',
    !!ttwidRetryFlow && ttwidRetryFlow.ok === true && ttwidRetryFlow.author.name === '呆呆颠',
    JSON.stringify(ttwidRetryFlow && (ttwidRetryFlow.error || ttwidRetryFlow))
  );
  check(
    '全流程：ttwid 空数据重试共注册 2 次、干净页抓了 2 次、第二次换了新 token',
    ttwidRegisterCalls === 2 &&
      sharePageRequests.length === 2 &&
      sharePageRequests[0].cookie === 'ttwid=' + TTWID_A &&
      sharePageRequests[1].cookie === 'ttwid=' + TTWID_B,
    JSON.stringify({ ttwidRegisterCalls, sharePageRequests })
  );

  // 全流程：注册失败 → 不抓干净页、不编内容，如实走老报错（详情接口 403）。
  parse.clearDouyinTtwidCache();
  ttwidRegisterCalls = 0;
  sharePageRequests.length = 0;
  ttwidRegisterShouldFail = true;
  const ttwidRegFailFlow = await parse.parseNote('https://v.douyin.com/ttwidregfail/');
  ttwidRegisterShouldFail = false;
  check(
    '全流程：ttwid 注册失败时走老报错 errorCode=douyin_detail_403、不编内容',
    !!ttwidRegFailFlow && ttwidRegFailFlow.ok === false && ttwidRegFailFlow.errorCode === 'douyin_detail_403',
    JSON.stringify(ttwidRegFailFlow)
  );
  check(
    '全流程：ttwid 注册失败时只注册 1 次、没去抓干净分享页',
    ttwidRegisterCalls === 1 && sharePageRequests.length === 0,
    JSON.stringify({ ttwidRegisterCalls, sharePageRequests })
  );
  parse.clearDouyinTtwidCache();

  const xhsFlow = await parse.parseNote('https://xhslink.cn/o/8qrcTwq4tpK');
  check('全流程：小红书短链直连解析成功', !!xhsFlow && xhsFlow.ok === true, JSON.stringify(xhsFlow && xhsFlow.error));
  check(
    '全流程：小红书第 1 张探测到原图（像素与声明一致）',
    xhsFlow && xhsFlow.images[0].quality === 'original' && !!xhsFlow.images[0].originalUrl,
    xhsFlow && JSON.stringify(xhsFlow.images[0])
  );
  check(
    '全流程：小红书第 2 张像素不符、标为预览图',
    xhsFlow && xhsFlow.images[1].quality === 'preview' && !xhsFlow.images[1].originalUrl,
    xhsFlow && JSON.stringify(xhsFlow.images[1])
  );

  console.log('--- 全流程：快手（mock wx.request） ---');
  const ksShortFlow = await parse.parseNote('https://v.kuaishou.com/KuPc5nPF');
  check(
    '全流程：快手短链直连解析成功（转义页）',
    !!ksShortFlow && ksShortFlow.ok === true && ksShortFlow.platform === 'kuaishou' && ksShortFlow.noteType === 'video',
    JSON.stringify(ksShortFlow && (ksShortFlow.error || ksShortFlow))
  );
  check(
    '全流程：快手短链视频地址是无水印 mp4',
    ksShortFlow && ksShortFlow.video && ksShortFlow.video.url.indexOf('tymov2.a.kwimgs.com') !== -1 && ksShortFlow.video.url.indexOf('.mp4') !== -1,
    ksShortFlow && ksShortFlow.video && ksShortFlow.video.url
  );
  check('全流程：快手短链作者是秀妍日记', ksShortFlow && ksShortFlow.author.name === '秀妍日记');
  check(
    '全流程：快手短链文案含 caption',
    ksShortFlow && ksShortFlow.body === '哥哥我会魔法一人就能变成两 #为自己代言',
    ksShortFlow && ksShortFlow.body
  );
  check(
    '全流程：快手短链封面与音频都拿到',
    ksShortFlow && !!ksShortFlow.coverUrl && ksShortFlow.coverUrl.indexOf('yximgs.com') !== -1 && ksShortFlow.audioUrl === 'https://tx2.a.yximgs.com/bs2/ost/test.m4a',
    JSON.stringify(ksShortFlow && { coverUrl: ksShortFlow.coverUrl, audioUrl: ksShortFlow.audioUrl })
  );

  const ksIdFlow = await parse.parseNote('https://www.kuaishou.com/short-video/3xgqdzu8cnrpmqq');
  check(
    '全流程：快手 short-video 链接经 m.gifshow.com 分享页解析成功',
    !!ksIdFlow && ksIdFlow.ok === true && ksIdFlow.platform === 'kuaishou' && ksIdFlow.video && !!ksIdFlow.video.url,
    JSON.stringify(ksIdFlow && (ksIdFlow.error || ksIdFlow))
  );

  const ksFLinkFlow = await parse.parseNote('https://www.kuaishou.com/f/AbCdEfGh');
  check(
    '全流程：快手 /f/ 长链直连解析成功',
    !!ksFLinkFlow && ksFLinkFlow.ok === true && ksFLinkFlow.platform === 'kuaishou' && ksFLinkFlow.noteType === 'video',
    JSON.stringify(ksFLinkFlow && (ksFLinkFlow.error || ksFLinkFlow))
  );

  const ksBlockedFlow = await parse.parseNote('https://m.gifshow.com/fw/photo/blockedid');
  check(
    '全流程：快手反爬页明确失败 errorCode=blocked',
    !!ksBlockedFlow && ksBlockedFlow.ok === false && ksBlockedFlow.errorCode === 'blocked',
    JSON.stringify(ksBlockedFlow)
  );

  const ksAlbumFlow = await parse.parseNote('https://www.kuaishou.com/short-video/albumid1');
  check(
    '全流程：快手图集明确提示“该作品图片暂不支持”',
    !!ksAlbumFlow && ksAlbumFlow.ok === false && ksAlbumFlow.errorCode === 'images_unsupported' && ksAlbumFlow.error.indexOf('该作品图片暂不支持') !== -1,
    JSON.stringify(ksAlbumFlow)
  );

  console.log('--- 全流程：哔哩哔哩（mock wx.request） ---');
  const biliFlow = await parse.parseNote('https://www.bilibili.com/video/BV13v411v7Zo');
  check(
    '全流程：B 站 view 被 -412 后走页面兜底解析成功',
    !!biliFlow && biliFlow.ok === true && biliFlow.platform === 'bilibili' && biliFlow.noteType === 'video',
    JSON.stringify(biliFlow && (biliFlow.error || biliFlow))
  );
  check(
    '全流程：B 站分 P 列表 2 个、默认 P1',
    biliFlow && biliFlow.parts.length === 2 && biliFlow.part.page === 1 && biliFlow.part.cid === 299328303,
    JSON.stringify(biliFlow && biliFlow.parts)
  );
  check(
    '全流程：B 站视频是单文件 MP4（bilivideo 直链）',
    biliFlow && biliFlow.video && biliFlow.video.url.indexOf('bilivideo.com') !== -1 && biliFlow.video.url.indexOf('.mp4') !== -1,
    biliFlow && biliFlow.video && biliFlow.video.url
  );
  check(
    '全流程：B 站匿名实际清晰度 720P',
    biliFlow && biliFlow.video && biliFlow.video.quality === 64 && biliFlow.video.qualityLabel === '720P 高清'
  );
  check(
    '全流程：B 站 UP 主与简介都拿到',
    biliFlow && biliFlow.author.name === '老师好我叫何同学' && biliFlow.body.indexOf('库克') !== -1,
    JSON.stringify(biliFlow && { author: biliFlow.author, body: biliFlow.body })
  );
  check('全流程：B 站封面是 https', biliFlow && biliFlow.coverUrl.indexOf('https://') === 0);

  const biliP2Flow = await parse.parseNote('https://www.bilibili.com/video/BV13v411v7Zo/?p=2');
  check(
    '全流程：B 站 ?p=2 选到 P2 且取到 P2 的流',
    !!biliP2Flow && biliP2Flow.ok === true && biliP2Flow.part.page === 2 && biliP2Flow.part.cid === 299329375 && !!biliP2Flow.video,
    JSON.stringify(biliP2Flow && (biliP2Flow.error || biliP2Flow.part))
  );
  check('全流程：B 站 P2 实际清晰度 1080P', biliP2Flow && biliP2Flow.video && biliP2Flow.video.quality === 80);

  const biliViewFlow = await parse.parseNote('https://www.bilibili.com/video/BV1toVL64ENg');
  check(
    '全流程：B 站 view 接口正常时直接走 view 解析成功',
    !!biliViewFlow && biliViewFlow.ok === true && biliViewFlow.title === '无语了，这傻大橘，不想养就说啊！' && biliViewFlow.author.name === '孤行天下影相随',
    JSON.stringify(biliViewFlow && (biliViewFlow.error || biliViewFlow))
  );

  const biliShortFlow = await parse.parseNote('https://b23.tv/xxxBili');
  check(
    '全流程：B 站 b23.tv 短链经跳转页解析成功',
    !!biliShortFlow && biliShortFlow.ok === true && biliShortFlow.platform === 'bilibili' && biliShortFlow.noteId === 'BV13v411v7Zo',
    JSON.stringify(biliShortFlow && (biliShortFlow.error || biliShortFlow))
  );

  const biliAvFlow = await parse.parseNote('https://www.bilibili.com/video/av123456');
  check('全流程：B 站 av 号链接返回 bad_link', !!biliAvFlow && biliAvFlow.ok === false && biliAvFlow.errorCode === 'bad_link');

  const biliBadFlow = await parse.parseNote('https://www.bilibili.com/video/BV1xxxxxxxxx');
  check(
    '全流程：B 站未知 BV 号明确失败 bili_blocked',
    !!biliBadFlow && biliBadFlow.ok === false && biliBadFlow.errorCode === 'bili_blocked',
    JSON.stringify(biliBadFlow)
  );

  console.log('--- 全流程：B 站 buvid3 ---');
  const BUVID3_A = '4CE0F791-AAAA-4CE0-AAAA-AAAAAAAAAAAAinfoc';
  const BUVID3_B = '4CE0F791-BBBB-4CE0-BBBB-BBBBBBBBBBBBinfoc';
  check(
    'buvid3 格式校验：UUID+infoc 通过、缺后缀/太短/非字符串不通过',
    parse.isValidBuvid3(BUVID3_A) === true &&
      parse.isValidBuvid3('4CE0F791-AAAA-4CE0-AAAA-AAAAAAAAAAAA') === false &&
      parse.isValidBuvid3('shortinfoc') === false &&
      parse.isValidBuvid3(null) === false
  );

  // 注册 + 缓存：注册一次进 wx 存储，第二次取用缓存不再注册。
  parse.clearBilibiliBuvid3Cache();
  buvid3SpiCalls = 0;
  const buvid3Registered = await parse.registerBilibiliBuvid3();
  check('buvid3 注册成功返回 b_3、注册只调一次', buvid3Registered === BUVID3_A && buvid3SpiCalls === 1, buvid3Registered);
  const buvid3Cached = await parse.getBilibiliBuvid3(false);
  check('buvid3 缓存命中：第二次取不再注册', buvid3Cached === BUVID3_A && buvid3SpiCalls === 1, String(buvid3Cached));
  parse.clearBilibiliBuvid3Cache();
  check('buvid3 清缓存后缓存失效、重新注册拿到新 token', (await parse.getBilibiliBuvid3(false)) === BUVID3_B && buvid3SpiCalls === 2);

  // 注册失败：返回 null，不编 token。
  parse.clearBilibiliBuvid3Cache();
  buvid3SpiCalls = 0;
  buvid3SpiShouldFail = true;
  const buvid3RegFail = await parse.registerBilibiliBuvid3();
  buvid3SpiShouldFail = false;
  check('buvid3 注册失败时返回 null', buvid3RegFail === null && buvid3SpiCalls === 1, JSON.stringify(buvid3RegFail));

  // 全流程：故障视频 BV1dhyrzME9J（长链，跳过短链解析）→ 注册 buvid3 → view 带 Cookie → 解析成功。
  parse.clearBilibiliBuvid3Cache();
  buvid3SpiCalls = 0;
  biliViewRequests.length = 0;
  biliViewCalls = {};
  biliPlayurlRequests.length = 0;
  const buvid3FaultFlow = await parse.parseNote('https://www.bilibili.com/video/BV1dhyrzME9J');
  check(
    '全流程：buvid3 故障链接经 view 带 Cookie 解析成功、标题与 UP 主正确',
    !!buvid3FaultFlow && buvid3FaultFlow.ok === true && buvid3FaultFlow.platform === 'bilibili' &&
      buvid3FaultFlow.title === '多 动 症 4.0（宋老虎番外篇）' && buvid3FaultFlow.author.name === '岩罗Crv',
    JSON.stringify(buvid3FaultFlow && (buvid3FaultFlow.error || buvid3FaultFlow))
  );
  check(
    '全流程：buvid3 故障链接分 P 1 个、cid 44063850757、时长约 184 秒',
    buvid3FaultFlow && buvid3FaultFlow.parts.length === 1 && buvid3FaultFlow.part.cid === 44063850757 && buvid3FaultFlow.duration === 184,
    JSON.stringify(buvid3FaultFlow && buvid3FaultFlow.parts)
  );
  check(
    '全流程：buvid3 故障链接匿名实际清晰度 720P',
    buvid3FaultFlow && buvid3FaultFlow.video && buvid3FaultFlow.video.quality === 64 && buvid3FaultFlow.video.qualityLabel === '720P 高清',
    JSON.stringify(buvid3FaultFlow && buvid3FaultFlow.video)
  );
  check(
    '全流程：buvid3 故障链接 view 请求带了 Cookie: buvid3=、只注册一次',
    biliViewRequests.length === 1 && biliViewRequests[0].cookie === 'buvid3=' + BUVID3_A && buvid3SpiCalls === 1,
    JSON.stringify({ biliViewRequests, buvid3SpiCalls })
  );
  check(
    '全流程：B 站取流请求带了 Referer: 视频页地址（取流接口查 Referer，错了回 403）',
    biliPlayurlRequests.length === 1 && biliPlayurlRequests[0].referer === 'https://www.bilibili.com/video/BV1dhyrzME9J',
    JSON.stringify(biliPlayurlRequests)
  );
  const buvid3FaultFlow2 = await parse.parseNote('https://www.bilibili.com/video/BV1dhyrzME9J');
  check(
    '全流程：buvid3 缓存复用，第二次解析不再注册',
    !!buvid3FaultFlow2 && buvid3FaultFlow2.ok === true && buvid3SpiCalls === 1,
    '注册次数 ' + buvid3SpiCalls
  );

  // 全流程：view -412 时重注册一次（token 从 A 换成 B）再试，仍 -412 后走页面兜底成功。
  parse.clearBilibiliBuvid3Cache();
  buvid3SpiCalls = 0;
  biliViewRequests.length = 0;
  biliViewCalls = {};
  const buvid3ReregFlow = await parse.parseNote('https://www.bilibili.com/video/BV13v411v7Zo');
  check(
    '全流程：buvid3 view -412 重注册一次后仍 -412、走页面兜底解析成功',
    !!buvid3ReregFlow && buvid3ReregFlow.ok === true && buvid3ReregFlow.title === '【何同学】整理自己的生活（P2附库克采访）',
    JSON.stringify(buvid3ReregFlow && (buvid3ReregFlow.error || buvid3ReregFlow))
  );
  check(
    '全流程：buvid3 view -412 时共注册 2 次、view 抓了 2 次、第二次换了新 token',
    buvid3SpiCalls === 2 &&
      biliViewRequests.length === 2 &&
      biliViewRequests[0].cookie === 'buvid3=' + BUVID3_A &&
      biliViewRequests[1].cookie === 'buvid3=' + BUVID3_B,
    JSON.stringify({ buvid3SpiCalls, biliViewRequests })
  );

  // 全流程：spi 注册失败 → view 不带 Cookie → -412 → 重注册也失败 → 页面兜底也无数据 → 老报错 bili_blocked。
  parse.clearBilibiliBuvid3Cache();
  buvid3SpiCalls = 0;
  biliViewRequests.length = 0;
  biliViewCalls = {};
  buvid3SpiShouldFail = true;
  const buvid3SpiFailFlow = await parse.parseNote('https://www.bilibili.com/video/BV1dhyrzME9J');
  buvid3SpiShouldFail = false;
  check(
    '全流程：buvid3 spi 失败时故障链接走老报错 errorCode=bili_blocked、不编内容',
    !!buvid3SpiFailFlow && buvid3SpiFailFlow.ok === false && buvid3SpiFailFlow.errorCode === 'bili_blocked',
    JSON.stringify(buvid3SpiFailFlow)
  );
  check(
    '全流程：buvid3 spi 失败时注册 2 次（首次 + -412 后重注册）、view 只调 1 次且不带 Cookie',
    buvid3SpiCalls === 2 && biliViewRequests.length === 1 && biliViewRequests[0].cookie === '',
    JSON.stringify({ buvid3SpiCalls, biliViewRequests })
  );
  parse.clearBilibiliBuvid3Cache();

  // 全流程：b23.tv 短链在手机直连上解不出 BV 号（mock 不给 finalUrl、短链页回 412 且无 BV），
  // 返回 bili_shortlink_unresolved，不编 BV、不调 view。
  parse.clearBilibiliBuvid3Cache();
  buvid3SpiCalls = 0;
  biliViewRequests.length = 0;
  const biliShortUnresolved = await parse.parseNote('https://b23.tv/EetHvFl');
  check(
    '全流程：B 站 b23.tv 短链手机直连解不出 BV 号、errorCode=bili_shortlink_unresolved',
    !!biliShortUnresolved && biliShortUnresolved.ok === false && biliShortUnresolved.errorCode === 'bili_shortlink_unresolved',
    JSON.stringify(biliShortUnresolved)
  );
  check(
    '全流程：B 站短链解不出 BV 时不调 view、不注册 buvid3',
    biliViewRequests.length === 0 && buvid3SpiCalls === 0,
    JSON.stringify({ biliViewRequests, buvid3SpiCalls })
  );

  // 全流程：同一条短链在网页端（请求层给 finalUrl）能解出 BV、走 view 解析成功。
  parse.clearBilibiliBuvid3Cache();
  buvid3SpiCalls = 0;
  const webCore = parse.createParseCore({
    request: (opts) =>
      new Promise((resolve, reject) => {
        global.wx.request({
          ...opts,
          success: (res) => {
            if (String(opts.url || '').indexOf('b23.tv/') !== -1) {
              res.finalUrl = 'https://www.bilibili.com/video/BV1dhyrzME9J';
            }
            resolve(res);
          },
          fail: (err) => reject(new Error((err && err.errMsg) || '网络请求失败')),
        });
      }),
    storage: {
      get: (k) => mockStorage[k],
      set: (k, v) => {
        mockStorage[k] = v;
      },
      remove: (k) => {
        delete mockStorage[k];
      },
    },
    platform: 'web',
  });
  const biliShortWeb = await webCore.parseNote('https://b23.tv/EetHvFl');
  check(
    '全流程：B 站 b23.tv 短链网页端（finalUrl）解出 BV、走 view 解析成功',
    !!biliShortWeb && biliShortWeb.ok === true && biliShortWeb.noteId === 'BV1dhyrzME9J' && biliShortWeb.title === '多 动 症 4.0（宋老虎番外篇）',
    JSON.stringify(biliShortWeb && (biliShortWeb.error || biliShortWeb))
  );

  // 全流程：view 网络失败重试一次后成功。
  parse.clearBilibiliBuvid3Cache();
  buvid3SpiCalls = 0;
  biliViewRequests.length = 0;
  biliViewCalls = {};
  const buvid3NetRetryFlow = await parse.parseNote('https://www.bilibili.com/video/BV1netfail01');
  check(
    '全流程：buvid3 view 网络失败重试一次后解析成功',
    !!buvid3NetRetryFlow && buvid3NetRetryFlow.ok === true && buvid3NetRetryFlow.title === '网络重试测试视频',
    JSON.stringify(buvid3NetRetryFlow && (buvid3NetRetryFlow.error || buvid3NetRetryFlow))
  );
  check(
    '全流程：buvid3 view 网络失败时只注册 1 次、view 调了 2 次',
    buvid3SpiCalls === 1 && biliViewRequests.length === 2,
    JSON.stringify({ buvid3SpiCalls, biliViewRequests })
  );
  parse.clearBilibiliBuvid3Cache();

  console.log('--- 全流程：微博（mock wx.request） ---');
  const wbTextFlow = await parse.parseNote('https://m.weibo.cn/status/5155768539808352');
  check(
    '全流程：微博图文直连解析成功',
    !!wbTextFlow && wbTextFlow.ok === true && wbTextFlow.platform === 'weibo' && wbTextFlow.noteType === 'image',
    JSON.stringify(wbTextFlow && (wbTextFlow.error || wbTextFlow))
  );
  check('全流程：微博图文作者是测试博主', wbTextFlow && wbTextFlow.author.name === '测试博主');
  check(
    '全流程：微博图文 3 张原图（large.url）',
    wbTextFlow && wbTextFlow.images.length === 3 && wbTextFlow.images.every((im) => im.quality === 'original' && im.url.indexOf('sinaimg.cn/large/') !== -1),
    JSON.stringify(wbTextFlow && wbTextFlow.images)
  );
  check(
    '全流程：微博图文文案与标签都拿到',
    wbTextFlow && wbTextFlow.body === '今天天气很好，去公园走了走 #公园 #散步' && wbTextFlow.tags.indexOf('公园') !== -1,
    JSON.stringify(wbTextFlow && { body: wbTextFlow.body, tags: wbTextFlow.tags })
  );
  check('全流程：微博图文封面是第 1 张原图', wbTextFlow && wbTextFlow.coverUrl === 'https://wx1.sinaimg.cn/large/pid1.jpg');
  check('全流程：微博图文无视频、无独立音频', wbTextFlow && wbTextFlow.video === null && wbTextFlow.audioUrl === null);

  const wbBidFlow = await parse.parseNote('https://weibo.com/1234567890/PnoNfF9Be');
  check(
    '全流程：微博 weibo.com/<uid>/<bid> 经 bid→mid 解析成功',
    !!wbBidFlow && wbBidFlow.ok === true && wbBidFlow.noteId === '5155768539808352' && wbBidFlow.author.name === '测试博主',
    JSON.stringify(wbBidFlow && (wbBidFlow.error || wbBidFlow))
  );

  const wbVideoFlow = await parse.parseNote('https://m.weibo.cn/status/5155768539808356');
  check(
    '全流程：微博视频帖解析成功',
    !!wbVideoFlow && wbVideoFlow.ok === true && wbVideoFlow.platform === 'weibo' && wbVideoFlow.noteType === 'video',
    JSON.stringify(wbVideoFlow && (wbVideoFlow.error || wbVideoFlow))
  );
  check(
    '全流程：微博视频主路线 720p 被高清 1080P 替换',
    wbVideoFlow && wbVideoFlow.video && wbVideoFlow.video.url === 'https://f.video.weibocdn.com/1080p_hd.mp4' && wbVideoFlow.video.qualityLabel === '1080P',
    JSON.stringify(wbVideoFlow && wbVideoFlow.video)
  );
  check(
    '全流程：微博视频长文已补 extend 全文',
    wbVideoFlow && wbVideoFlow.body === '一段视频，这是完整长文案，比截断的 raw_text 更长 #视频',
    wbVideoFlow && wbVideoFlow.body
  );
  check('全流程：微博视频封面是 page_pic', wbVideoFlow && wbVideoFlow.coverUrl === 'https://wx1.sinaimg.cn/large/cover1.jpg');
  check('全流程：微博视频高清拿到时不写 ≤720P 提示', wbVideoFlow && wbVideoFlow.videoNote === null);

  const wbManyFlow = await parse.parseNote('https://m.weibo.cn/status/5155768539808355');
  check(
    '全流程：微博 >9 图重调后拿到全量 12 张',
    !!wbManyFlow && wbManyFlow.ok === true && wbManyFlow.images.length === 12,
    JSON.stringify(wbManyFlow && (wbManyFlow.error || (wbManyFlow.images && wbManyFlow.images.length)))
  );

  const wb302Flow = await parse.parseNote('https://m.weibo.cn/status/5155768539808353');
  check(
    '全流程：微博第 1 次 show 302 后刷新访客重试成功',
    !!wb302Flow && wb302Flow.ok === true && wb302Flow.platform === 'weibo' && wb302Flow.author.name === '简单博主',
    JSON.stringify(wb302Flow && (wb302Flow.error || wb302Flow))
  );

  const wb418Flow = await parse.parseNote('https://m.weibo.cn/status/5155768539808354');
  check(
    '全流程：微博第 1 次 show 418 后退避重试成功',
    !!wb418Flow && wb418Flow.ok === true && wb418Flow.platform === 'weibo' && wb418Flow.author.name === '简单博主',
    JSON.stringify(wb418Flow && (wb418Flow.error || wb418Flow))
  );

  const wbTcnFlow = await parse.parseNote('https://t.cn/A6kXyZ123');
  check(
    '全流程：微博 t.cn 短链从跳转后页面找到帖子 id 并解析成功',
    !!wbTcnFlow && wbTcnFlow.ok === true && wbTcnFlow.noteId === '5155768539808352',
    JSON.stringify(wbTcnFlow && (wbTcnFlow.error || wbTcnFlow))
  );

  const wbMappFlow = await parse.parseNote('https://mapp.api.weibo.cn/fx/abc123.html');
  check(
    '全流程：微博 mapp fx 链接从跳转后页面找到帖子 id 并解析成功',
    !!wbMappFlow && wbMappFlow.ok === true && wbMappFlow.noteId === '5155768539808352',
    JSON.stringify(wbMappFlow && (wbMappFlow.error || wbMappFlow))
  );

  const wbFidFlow = await parse.parseNote('https://video.weibo.com/show?fid=1034:abc123');
  check(
    '全流程：微博 fid 播放页兜底拿到直链 mp4',
    !!wbFidFlow && wbFidFlow.ok === true && wbFidFlow.video && wbFidFlow.video.url === 'https://f.video.weibocdn.com/fid720.mp4',
    JSON.stringify(wbFidFlow && (wbFidFlow.error || wbFidFlow))
  );
  check('全流程：微博 fid 兜底 noteId 标 fid:', wbFidFlow && wbFidFlow.noteId === 'fid:1034:abc123');

  const wbBadFlow = await parse.parseNote('https://weibo.com/1234567890/home');
  check('全流程：微博用户主页链接返回 bad_link', !!wbBadFlow && wbBadFlow.ok === false && wbBadFlow.errorCode === 'bad_link');

  console.log('--- X ---');
  const xVideo = await parse.parseNote(
    'https://x.com/hwzqsy02/status/2126653913348854135?a=8uRWFZ7fmt9FaLh2Zfc&s=46'
  );
  check(
    'X 视频推文解析成功、平台 x、noteId 是推文编号',
    !!xVideo && xVideo.ok === true && xVideo.platform === 'x' && xVideo.noteId === '2126653913348854135',
    JSON.stringify(xVideo && { ok: xVideo.ok, platform: xVideo.platform, noteId: xVideo.noteId })
  );
  check(
    'X 视频取码率最高的 MP4 直链（1080x1920）、封面是 amplify_video_thumb',
    !!xVideo &&
      xVideo.video &&
      xVideo.video.url ===
        'https://video.twimg.com/amplify_video/2126653797334392832/vid/avc1/1080x1920/Qe6oMgrIBg_eg4IV.mp4?tag=29' &&
      xVideo.video.coverUrl ===
        'https://pbs.twimg.com/amplify_video_thumb/2126653797334392832/img/CyBwPaLsaJ1B-vmL.jpg',
    JSON.stringify(xVideo && xVideo.video)
  );
  check(
    'X 正文按 display_text_range 截取、t.co 链接已去掉',
    !!xVideo && xVideo.body === '这一幕太治愈了' && xVideo.title === '这一幕太治愈了',
    JSON.stringify(xVideo && { body: xVideo.body, title: xVideo.title })
  );
  const xEmoji = await parse.parseNote(
    'https://x.com/stillmomentss/status/2128125008954401032/video/1?a=tYq4mQfFvZPNpZ_UYps&s=46'
  );
  check(
    'X emoji 正文不被切断：display_text_range [0,3] 按码点切出完整 "🌲🌿🍃"',
    !!xEmoji && xEmoji.ok === true && xEmoji.body === '🌲🌿🍃' && xEmoji.title === '🌲🌿🍃',
    JSON.stringify(xEmoji && { ok: xEmoji.ok, body: xEmoji.body, title: xEmoji.title })
  );
  check(
    'X emoji 推文视频取最高码率 720x1280、时长 11 秒',
    !!xEmoji &&
      xEmoji.video &&
      xEmoji.video.url ===
        'https://video.twimg.com/amplify_video/2128123594756751360/vid/avc1/720x1280/iKUhtOSK51C3rCMl.mp4?tag=29' &&
      xEmoji.duration === 11,
    JSON.stringify(xEmoji && { video: xEmoji.video, duration: xEmoji.duration })
  );
  check(
    'X 作者是 薯条🍟 / HwZqsy02、头像是 _400x400',
    !!xVideo &&
      xVideo.author &&
      xVideo.author.name === '薯条🍟' &&
      xVideo.author.id === '2020142004420898819' &&
      xVideo.author.avatar === 'https://pbs.twimg.com/profile_images/2104501375929651200/RzduAm37_400x400.png',
    JSON.stringify(xVideo && xVideo.author)
  );
  check(
    'X 视频时长 18 秒（17711ms 四舍五入）、清晰度标签 1080×1920',
    !!xVideo && xVideo.duration === 18 && xVideo.video && xVideo.video.qualityLabel === '1080×1920',
    JSON.stringify(xVideo && { duration: xVideo.duration, qualityLabel: xVideo.video && xVideo.video.qualityLabel })
  );
  const xPhoto = await parse.parseNote('https://x.com/testuser/status/2126653913348854136');
  check(
    'X 图文推文 2 张图、原图地址带 :orig、尺寸取自 original_info',
    !!xPhoto &&
      xPhoto.ok === true &&
      xPhoto.noteType === 'image' &&
      xPhoto.images.length === 2 &&
      xPhoto.images[0].originalUrl === 'https://pbs.twimg.com/media/AAA111.jpg:orig' &&
      xPhoto.images[0].width === 1800 &&
      xPhoto.images[0].height === 1200,
    JSON.stringify(xPhoto && xPhoto.images)
  );
  check(
    'X 图文正文保留 #风景、tags 提取正确',
    !!xPhoto && xPhoto.body === '两张风景照 #风景' && JSON.stringify(xPhoto.tags) === JSON.stringify(['风景']),
    JSON.stringify(xPhoto && { body: xPhoto.body, tags: xPhoto.tags })
  );
  const xTwitter = await parse.parseNote('https://twitter.com/hwzqsy02/status/2126653913348854135');
  check(
    'twitter.com 链接也走 X 解析',
    !!xTwitter && xTwitter.ok === true && xTwitter.platform === 'x' && xTwitter.noteId === '2126653913348854135',
    JSON.stringify(xTwitter && { ok: xTwitter.ok, platform: xTwitter.platform })
  );
  const xEmpty = await parse.parseNote('https://x.com/testuser/status/2126653913348854137');
  check(
    'X 空页（无推文数据）返回 x_unavailable',
    !!xEmpty && xEmpty.ok === false && xEmpty.errorCode === 'x_unavailable',
    JSON.stringify(xEmpty)
  );
  const xRate = await parse.parseNote('https://x.com/testuser/status/2126653913348854138');
  check(
    'X 429 返回 x_rate_limited',
    !!xRate && xRate.ok === false && xRate.errorCode === 'x_rate_limited',
    JSON.stringify(xRate)
  );
  const xBad = await parse.parseNote('https://x.com/home');
  check(
    'X 无推文编号的链接返回 bad_link',
    !!xBad && xBad.ok === false && xBad.errorCode === 'bad_link',
    JSON.stringify(xBad)
  );

  const fbFlow = await parse.parseWithFallback('https://v.douyin.com/oW_HDMIMSPU/');
  check(
    '全流程：空壳页直连失败后走 Vercel 兜底，兜底也失败时如实返回直连错误',
    !!fbFlow && fbFlow.via === 'none' && fbFlow.result.ok === false && fbFlow.result.errorCode === 'note_unavailable',
    JSON.stringify(fbFlow)
  );

  // 微信视频号：核心只识别（channels_needs_server），小程序走 Vercel 兜底，媒体走中转
  check('视频号 sph 短链识别为 channels', parse.detectPlatform('https://weixin.qq.com/sph/ADEJYAlc7w') === 'channels');
  const chDirect = await parse.parseNote('https://weixin.qq.com/sph/ADEJYAlc7w');
  check('视频号直连返回 channels_needs_server 触发兜底', !!chDirect && chDirect.ok === false && chDirect.errorCode === 'channels_needs_server', JSON.stringify(chDirect));
  check('视频号媒体走 /api/file 中转', parse.PROXIED_PLATFORMS.channels === true && parse.normalizeMediaUrl('https://finder.video.qq.com/251/20302/stodownload?encfilekey=v', true).indexOf('/api/file?url=') !== -1);
  check('视频号解密代理地址不套第二层中转', parse.normalizeMediaUrl('https://easydownload.xiaofucode.com/api/channels-file?url=x&dk=1', true) === 'https://easydownload.xiaofucode.com/api/channels-file?url=x&dk=1');

  // 红果短剧/漫剧：核心识别分享/播放/详情三种链接，媒体走中转，历史元数据齐全
  check('红果分享链接识别为 hongguo', parse.detectPlatform('https://novelquickapp.com/s/UAhHES30dGE/') === 'hongguo');
  check('红果播放页识别为 hongguo', parse.detectPlatform('https://hongguoduanju.com/player/7707574881889553432') === 'hongguo');
  check('红果详情页识别为 hongguo', parse.detectPlatform('https://hongguoduanju.com/detail?series_id=7707574881889553432') === 'hongguo');
  check('红果媒体走 /api/file 中转', parse.PROXIED_PLATFORMS.hongguo === true && parse.normalizeMediaUrl('https://hongguoduanju.com/video/public/v1_ep1aaa/360p.mp4', true).indexOf('/api/file?url=') !== -1);
  check('红果历史元数据', history.platformMeta('hongguo').name === '红果短剧' && history.platformMeta('hongguo').icon === 'picon-26');

  const badLink = await parse.parseNote('https://www.baidu.com/s?wd=test');
  check('非小红书/抖音/快手/哔哩哔哩链接返回 bad_link', !!badLink && badLink.ok === false && badLink.errorCode === 'bad_link');
  const emptyInput = await parse.parseNote('   ');
  check('空输入返回 bad_input', !!emptyInput && emptyInput.ok === false && emptyInput.errorCode === 'bad_input');

  console.log('--- 保存文案 .txt ---');
  const copyFsCalls = { written: {}, opened: null };
  const mockWxCopy = {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getFileSystemManager() {
      return {
        writeFile(opts) {
          copyFsCalls.written[opts.filePath] = opts.data;
          setTimeout(() => opts.success && opts.success(), 0);
        },
      };
    },
    openDocument(opts) {
      copyFsCalls.opened = opts.filePath;
      setTimeout(() => opts.success && opts.success(), 0);
    },
  };
  const txtData = {
    title: '测试视频标题',
    body: '测试视频 #测试',
    tags: ['测试'],
    sourceUrl: 'https://www.douyin.com/video/7000000000000000001',
  };
  const saveRes = await copytxt.saveCopyTxt(mockWxCopy, txtData);
  check(
    '保存文案返回 ok 与文件名',
    !!saveRes && saveRes.ok === true && saveRes.filename === '测试视频标题.txt',
    JSON.stringify(saveRes)
  );
  check(
    '保存文案写入内容等于标题+正文+标签+原链接',
    copyFsCalls.written['wxfile://usr/测试视频标题.txt'] ===
      '测试视频标题\n测试视频 #测试\n#测试\nhttps://www.douyin.com/video/7000000000000000001',
    JSON.stringify(copyFsCalls.written)
  );
  check(
    '保存文案写完调用了 openDocument',
    copyFsCalls.opened === 'wxfile://usr/测试视频标题.txt',
    copyFsCalls.opened
  );
  check('空标题文件名是 文案.txt', copytxt.copyTxtFilename({ title: '' }) === '文案.txt');
  check(
    '文件名去掉非法字符并截断到 30 字',
    copytxt.copyTxtFilename({ title: 'a/b:c*d?e"f<g>h|i' + '长'.repeat(40) }) ===
      'abcdefghi' + '长'.repeat(21) + '.txt',
    copytxt.copyTxtFilename({ title: 'a/b:c*d?e"f<g>h|i' + '长'.repeat(40) })
  );
  check('拼文案内容缺项时跳过空项', copytxt.buildCopyTxt({}) === '');
  check(
    '拼文案内容只有正文时只写正文',
    copytxt.buildCopyTxt({ body: '只有正文' }) === '只有正文',
    copytxt.buildCopyTxt({ body: '只有正文' })
  );

  console.log('--- 实时调用：Vercel 兜底接口（真实链接，仅记录结果） ---');
  const link = 'https://v.douyin.com/oW_HDMIMSPU/';
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60000);
    const res = await fetch('https://easydownload.xiaofucode.com/api/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: link }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    const text = await res.text();
    console.log('INFO  Vercel 兜底返回 HTTP ' + res.status + '，正文前 500 字符：' + text.slice(0, 500));
    console.log('INFO  本次调用在沙箱机房 IP 下进行，结果只记录、不作为通过/失败判定。');
  } catch (e) {
    console.log('INFO  实时调用失败：' + (e && e.message ? e.message : e) + '（沙箱机房 IP 下的调用失败是已知现象，只记录，不作为判定）');
  }

  console.log('---');
  console.log('通过 ' + passes + ' 项，失败 ' + failures + ' 项');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error('单测本身出错：', e);
  process.exit(2);
});
