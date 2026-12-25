'use strict';
/**
 * Web Serverless API 公共 CDN 转发工具：
 * 统一维护九大平台域名白名单、按 hostname 精确匹配 Referer、
 * 安全重定向校验（防开放重定向 SSRF）与合规 Content-Disposition 编码。
 */

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';

const PLATFORM_CDN = [
  {
    referer: 'https://www.kuaishou.com/',
    suffixes: ['kuaishou.com', 'kwimgs.com', 'kwaicdn.com', 'yximgs.com'],
  },
  {
    referer: 'https://www.bilibili.com/',
    suffixes: ['bilivideo.com', 'bilivideo.cn', 'hdslb.com', 'bilibili.com', 'akamaized.net'],
  },
  {
    referer: 'https://weibo.com/',
    suffixes: ['sinaimg.cn', 'weibocdn.com'],
  },
  {
    referer: 'https://www.douyin.com/',
    suffixes: [
      'douyin.com',
      'douyincdn.com',
      'douyinpic.com',
      'douyinvod.com',
      'zjcdn.com',
      'bytecdn.com',
      'bytecdn.cn',
      'pstatp.com',
      'snssdk.com',
      'iesdouyin.com',
      'toutiao.com',
    ],
  },
  {
    referer: 'https://lv.ulikecam.com/',
    suffixes: ['vlabvod.com'],
  },
  {
    referer: 'https://www.xiaohongshu.com/',
    suffixes: ['xhscdn.com', 'rednotecdn.com', 'xiaohongshu.com'],
  },
  {
    referer: 'https://x.com/',
    suffixes: ['twimg.com', 'x.com', 'twitter.com'],
  },
  {
    referer: 'https://www.instagram.com/',
    suffixes: ['cdninstagram.com', 'fbcdn.net', 'instagram.com'],
  },
  {
    referer: 'https://www.reddit.com/',
    suffixes: ['redd.it', 'redditmedia.com', 'redditstatic.com', 'reddit.com'],
  },
  {
    referer: 'https://www.tiktok.com/',
    suffixes: [
      'tiktokcdn.com',
      'tiktokcdn-us.com',
      'tiktokcdn-eu.com',
      'tiktokv.com',
      'tiktok.com',
      'muscdn.com',
      'musical.ly',
      'ibytedtos.com',
      'byteoversea.com',
    ],
  },
  {
    referer: 'https://h5.pipix.com/',
    suffixes: ['ppxvod.com', 'byteimg.com'],
  },
  {
    referer: 'https://m.toutiao.com/',
    suffixes: ['toutiaovod.com', 'toutiaoimg.com'],
  },
  {
    // bdimg.com 是评论头像（himg.bdimg.com），直连失败时走中转兜底
    referer: 'https://haokan.baidu.com/',
    suffixes: ['bdstatic.com', 'baidu.com', 'bdimg.com'],
  },
  {
    referer: 'https://h5.weishi.qq.com/',
    suffixes: ['v.weishi.qq.com', 'xp.qpic.cn', 'qpic.cn'],
  },
  {
    referer: 'https://h5.izuiyou.com/',
    suffixes: ['izuiyou.com'],
  },
  {
    referer: 'https://h5.ippzone.com/',
    suffixes: ['szsttkj.com', 'ippzone.com'],
  },
  {
    referer: 'https://tv.cctv.com/',
    suffixes: ['cntv.cn', 'cctv.com', 'cctvpic.com', 'cntv.cdn20.com'],
  },
  {
    referer: 'https://m.yangshipin.cn/',
    suffixes: ['ysp.cctv.cn', 'yangshipin.cn'],
  },
  {
    referer: 'https://www.pearvideo.com/',
    suffixes: ['pearvideo.com'],
  },
  {
    // thirdqq.qlogo.cn 是评论头像，channelr.photo.store.qq.com 是评论表情图
    referer: 'https://pd.qq.com/',
    suffixes: [
      'qchannelvideo.photo.qq.com',
      'channel.qpic.cn',
      'channelgz.photo.store.qq.com',
      'channelr.photo.store.qq.com',
      'photo.qq.com',
      'thirdqq.qlogo.cn',
    ],
  },
  {
    referer: 'https://m.oasis.weibo.cn/',
    suffixes: ['oasis.video.weibocdn.com', 'aliproxy.video.weibocdn.com', 'lz.sinaimg.cn', 'sinaimg.cn'],
  },
  {
    referer: 'https://www.meipai.com/',
    suffixes: ['meitudata.com', 'meitubase.com'],
  },
  {
    referer: 'https://peiyinxiu.com/',
    suffixes: ['peiyinxiu.com'],
  },
  {
    referer: 'https://share.kwaiying.com/',
    suffixes: ['wsukwai.com'],
  },
  {
    // 微信视频号：视频/封面 finder.video.qq.com，头像 wx.qlogo.cn
    referer: 'https://channels.weixin.qq.com/',
    suffixes: ['finder.video.qq.com', 'wx.qlogo.cn'],
  },
  {
    // 红果短剧/漫剧：公开视频 hongguoduanju.com，30 秒试看 v3-share.qznovel.com，
    // 评论头像 p*-reading-sign.fqnovelpic.com；封面 byteimg.com 已在皮皮虾组放行
    referer: 'https://hongguoduanju.com/',
    suffixes: ['hongguoduanju.com', 'novelquickapp.com', 'qznovel.com', 'fqnovelpic.com'],
  },
];

const ALLOWED_SUFFIXES = PLATFORM_CDN.reduce((acc, g) => acc.concat(g.suffixes), []);

function matchSuffix(host, suffixes) {
  return suffixes.some((s) => host === s || host.endsWith('.' + s));
}

function parseHttpsHost(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return '';
    return u.hostname.toLowerCase();
  } catch {
    return '';
  }
}

function hostAllowed(raw) {
  const host = parseHttpsHost(raw);
  if (!host) return false;
  return matchSuffix(host, ALLOWED_SUFFIXES);
}

function refererFor(raw) {
  const host = parseHttpsHost(raw);
  if (host) {
    // 取最长匹配的后缀分组（最具体者胜）：绿洲的 oasis.video.weibocdn.com /
    // lz.sinaimg.cn 不能被微博条目里更宽泛的 weibocdn.com / sinaimg.cn 抢走。
    let best = null;
    let bestLen = -1;
    for (const g of PLATFORM_CDN) {
      for (const s of g.suffixes) {
        if ((host === s || host.endsWith('.' + s)) && s.length > bestLen) {
          best = g;
          bestLen = s.length;
        }
      }
    }
    if (best) return best.referer;
  }
  return 'https://www.xiaohongshu.com/';
}

function safeFilename(name, url) {
  let n = String(name || '').trim();
  if (!n) {
    try {
      const u = new URL(url);
      n = u.pathname.split('/').filter(Boolean).pop() || 'file';
      n = n.split('!')[0].split('?')[0] || 'file';
    } catch {
      n = 'file';
    }
  }
  n = n.replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, '_').slice(0, 120);
  return n || 'file';
}

/** 生成兼容 Node HTTP Header（纯 ASCII）与 RFC 5987 UTF-8 的 Content-Disposition。 */
function contentDisposition(filename) {
  const clean = safeFilename(filename, '');
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_') || 'download';
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

/** 手动跟随最多 maxRedirects 跳重定向，每一跳均复查域名白名单。 */
async function safeFetch(rawUrl, opts = {}) {
  const fetchFn = opts.fetchImpl || fetch;
  const maxRedirects = typeof opts.maxRedirects === 'number' ? opts.maxRedirects : 5;
  let current = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!hostAllowed(current)) {
      const err = new Error('重定向目标不在支持的平台域名白名单内');
      err.code = 'REDIRECT_BLOCKED';
      throw err;
    }
    const headers = Object.assign(
      {
        'User-Agent': MOBILE_UA,
        Referer: refererFor(current),
        Accept: '*/*',
      },
      opts.headers || {}
    );
    const res = await fetchFn(current, {
      method: opts.method || 'GET',
      signal: opts.signal,
      headers,
      redirect: 'manual',
    });
    if (!REDIRECT_CODES.has(res.status)) return res;
    const loc = res.headers && res.headers.get('location');
    if (!loc) return res;
    try {
      current = new URL(loc, current).toString();
    } catch {
      const err = new Error('无效的重定向地址');
      err.code = 'REDIRECT_BLOCKED';
      throw err;
    }
  }
  const err = new Error('重定向次数过多');
  err.code = 'TOO_MANY_REDIRECTS';
  throw err;
}

module.exports = {
  MOBILE_UA,
  ALLOWED_SUFFIXES,
  hostAllowed,
  refererFor,
  safeFilename,
  contentDisposition,
  safeFetch,
};

