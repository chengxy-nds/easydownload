'use strict';
/**
 * GET /api/file?url=<encoded>&filename=<name>&mode=download|inline
 * 把小红书 / 抖音 / 快手 / 哔哩哔哩 / 微博 / X CDN 上的原文件经服务端转发回来。
 * mode=download（默认）：Content-Disposition: attachment，浏览器直接下载到本地。
 * mode=inline：页内预览图片 / 视频（支持 Range 透传）。
 */
const { hostAllowed, safeFilename, contentDisposition, safeFetch } = require('./_cdn');

const UPSTREAM_TIMEOUT_MS = 55000;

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
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: '仅支持 GET。' });

  const rawUrl = String((req.query && req.query.url) || '');
  const mode = String((req.query && req.query.mode) || 'download');
  if (!rawUrl || !hostAllowed(rawUrl)) {
    return res.status(400).json({ ok: false, error: '这个文件地址不在支持的平台域名里，无法下载。' });
  }
  const filename = safeFilename(req.query && req.query.filename, rawUrl);
  const extraHeaders = {};
  if (req.headers && req.headers.range) {
    extraHeaders.Range = req.headers.range;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPSTREAM_TIMEOUT_MS);
  if (typeof res.on === 'function') {
    res.on('close', () => {
      if (!res.writableEnded) ctrl.abort();
    });
  }
  try {
    const upstream = await safeFetch(rawUrl, { signal: ctrl.signal, headers: extraHeaders });
    if ((!upstream.ok && upstream.status !== 206) || !upstream.body) {
      return res.status(502).json({
        ok: false,
        error: `源站返回 ${upstream.status}，文件暂时拿不到，可能是链接已过期，请重新解析一次。`,
      });
    }
    const ct = contentTypeFor(rawUrl, upstream.headers.get('content-type'));
    res.setHeader('Content-Type', ct);
    const len = upstream.headers.get('content-length');
    if (len) res.setHeader('Content-Length', len);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);
    const acceptRanges = upstream.headers.get('accept-ranges');
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
    if (mode === 'download') {
      res.setHeader('Content-Disposition', contentDisposition(filename));
    }
    res.setHeader('Cache-Control', 'private, max-age=0');
    const reader = upstream.body.getReader();
    res.status(upstream.status === 206 ? 206 : 200);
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
      if (e && e.code === 'REDIRECT_BLOCKED') {
        return res.status(400).json({ ok: false, error: '文件跳转到了不支持的域名，已拦截下载。' });
      }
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
