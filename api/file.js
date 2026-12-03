'use strict';
/**
 * GET /api/file?url=<encoded>&filename=<name>&mode=download|inline
 * 把小红书 / 抖音 / 快手 / 哔哩哔哩 / 微博 / X CDN 上的原文件经服务端转发回来。
 * mode=download（默认）：Content-Disposition: attachment，浏览器直接下载到本地。
 * mode=inline：仅用于页内预览图片，不触发下载。
 * 只允许已知平台的 CDN 域名，防止被当成任意代理。
 */

const ALLOWED_SUFFIXES = [
  'xhscdn.com',
  'rednotecdn.com',
  'xiaohongshu.com',
  'douyin.com',
  'douyincdn.com',
  'douyinpic.com',
  'douyinvod.com',
  'zjcdn.com',
  'bytecdn.cn',
  'pstatp.com',
  'snssdk.com',
  'iesdouyin.com',
  'toutiao.com',
  'zhihu.com',
  // 快手：视频 kwimgs.com / kwaicdn.com，封面/头像/音频 yximgs.com（2026-12-01 沙箱实测）
  'kwimgs.com',
  'kwaicdn.com',
  'yximgs.com',
  // 哔哩哔哩：视频直链 upos-* .bilivideo.com / *.akamaized.net，封面/头像 *.hdslb.com（2026-12-01 沙箱实测）
  'bilivideo.com',
  'bilivideo.cn',
  'hdslb.com',
  'bilibili.com',
  'akamaized.net',
  // 微博：图片 wx*.sinaimg.cn，视频 *.video.weibocdn.com，头像 tva*.sinaimg.cn
  'sinaimg.cn',
  'weibocdn.com',
  // X：视频 video.twimg.com，图片/封面/头像 pbs.twimg.com（2026-12-03 沙箱实测）
  'twimg.com',
];

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';

function hostAllowed(raw) {
  let host;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    host = u.hostname.toLowerCase();
  } catch {
    return false;
  }
  return ALLOWED_SUFFIXES.some((s) => host === s || host.endsWith('.' + s));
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
  n = n.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
  return n || 'file';
}

function contentTypeFor(url, upstream) {
  if (upstream) return upstream.split(';')[0].trim();
  if (/\.mp4($|\?)/i.test(url)) return 'video/mp4';
  if (/\.m4a($|\?)/i.test(url)) return 'audio/mp4';
  if (/\.mp3($|\?)/i.test(url)) return 'audio/mpeg';
  if (/\.png($|\?)/i.test(url)) return 'image/png';
  if (/\.webp($|\?)/i.test(url)) return 'image/webp';
  if (/\.jpe?g($|\?)/i.test(url)) return 'image/jpeg';
  return 'application/octet-stream';
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: '仅支持 GET。' });

  const rawUrl = String(req.query.url || '');
  const mode = String(req.query.mode || 'download');
  if (!rawUrl || !hostAllowed(rawUrl)) {
    return res.status(400).json({ ok: false, error: '这个文件地址不在支持的平台域名里，无法下载。' });
  }
  const filename = safeFilename(req.query.filename, rawUrl);
  const referer = /kuaishou|kwimgs|kwaicdn|yximgs/.test(rawUrl)
    ? 'https://www.kuaishou.com/'
    : /bilivideo|akamaized|hdslb|bilibili/.test(rawUrl)
      ? 'https://www.bilibili.com/'
      : /sinaimg|weibocdn|weibo/.test(rawUrl)
        ? 'https://weibo.com/'
        : /douyin|bytecdn|pstatp|snssdk|iesdouyin/.test(rawUrl)
          ? 'https://www.douyin.com/'
          : /twimg\.com/.test(rawUrl)
            ? 'https://x.com/'
            : 'https://www.xiaohongshu.com/';

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120000);
  try {
    const upstream = await fetch(rawUrl, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': MOBILE_UA,
        Referer: referer,
        Accept: '*/*',
      },
    });
    if (!upstream.ok || !upstream.body) {
      return res.status(502).json({
        ok: false,
        error: `源站返回 ${upstream.status}，文件暂时拿不到，可能是链接已过期，请重新解析一次。`,
      });
    }
    const ct = contentTypeFor(rawUrl, upstream.headers.get('content-type'));
    res.setHeader('Content-Type', ct);
    const len = upstream.headers.get('content-length');
    if (len) res.setHeader('Content-Length', len);
    if (mode === 'download') {
      const encoded = encodeURIComponent(filename).replace(/%20/g, '+');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename.replace(/"/g, '')}"; filename*=UTF-8''${encoded}`
      );
    }
    res.setHeader('Cache-Control', 'private, max-age=0');
    const reader = upstream.body.getReader();
    res.status(200);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(Buffer.from(value))) {
        await new Promise((r) => res.once('drain', r));
      }
    }
    res.end();
  } catch (e) {
    if (!res.headersSent) {
      res.status(502).json({
        ok: false,
        error: `下载文件时网络中断（${e && e.name === 'AbortError' ? '超时' : '连接失败'}），请重试一次。`,
      });
    } else {
      res.end();
    }
  } finally {
    clearTimeout(timer);
  }
};
