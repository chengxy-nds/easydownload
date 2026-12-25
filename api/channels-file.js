'use strict';
/**
 * GET /api/channels-file?url=<finder直链>&dk=<decodeKey>&filename=<name>&mode=download|inline
 * 微信视频号加密视频解密代理：CDN 上 MP4 前 131072 字节（128KiB）被 ISAAC64
 * 密钥流 XOR 加密，dk 是同一次 get_feed_info 响应里的 decodeKey。
 * 本接口边拉边解：前 128KiB XOR 还原，其余原样透传；支持 Range（播放器拖动）。
 * 只允许 finder.video.qq.com，防止被当开放代理。
 *
 * ISAAC64 实现说明（纯 JS BigInt，Bob Jenkins 参考算法）：
 * 种子放 randrsl[0]=decodeKey、flag=1 初始化；输出块逆序消费（randcnt 从 256
 * 递减）、每字大端字节序。已用公开回归向量验证：decodeKey=1233185028 时
 * 密钥流前 64 字节 = 59cd728cbf3e0f6c525f36b3079a51cd606cd7f9af2b30dccf6decb
 * cc7563fa14ffc4254d415520fc6bf0c68bb14b086b34d0cab535aa463c05a027ba8e7770。
 * （微信官方 WASM 的 reverse() 效果等价于这里的逆序消费+大端。）
 */
const { hostAllowed, safeFilename, contentDisposition } = require('./_cdn');

const ENC_LIMIT = 131072;
const MASK64 = (1n << 64n) - 1n;
const CHANNELS_REFERER = 'https://channels.weixin.qq.com/';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function isaacMix(s) {
  let [a, b, c, d, e, f, g, h] = s;
  a = (a - e) & MASK64; f ^= h >> 9n; h = (h + a) & MASK64;
  b = (b - f) & MASK64; g ^= (a << 9n) & MASK64; a = (a + b) & MASK64;
  c = (c - g) & MASK64; h ^= b >> 23n; b = (b + c) & MASK64;
  d = (d - h) & MASK64; a ^= (c << 15n) & MASK64; c = (c + d) & MASK64;
  e = (e - a) & MASK64; b ^= d >> 14n; d = (d + e) & MASK64;
  f = (f - b) & MASK64; c ^= (e << 20n) & MASK64; e = (e + f) & MASK64;
  g = (g - c) & MASK64; d ^= f >> 17n; f = (f + g) & MASK64;
  h = (h - d) & MASK64; e ^= (g << 14n) & MASK64; g = (g + h) & MASK64;
  return [a, b, c, d, e, f, g, h];
}

/** 生成 len 字节 ISAAC64 密钥流（decodeKey 为种子）。 */
function isaacKeystream(decodeKey, len) {
  const mm = new Array(256).fill(0n);
  const rsl = new Array(256).fill(0n);
  rsl[0] = BigInt(decodeKey) & MASK64;
  let aa = 0n;
  let bb = 0n;
  let cc = 0n;

  function isaacRound() {
    cc = (cc + 1n) & MASK64;
    let a = aa;
    let b = (bb + cc) & MASK64;
    const step = (mixVal, m, m2) => {
      const x = mm[m];
      a = (mixVal + mm[m2]) & MASK64;
      const y = (mm[Number((x >> 3n) & 255n)] + a + b) & MASK64;
      mm[m] = y;
      b = (mm[Number((y >> 11n) & 255n)] + x) & MASK64;
      rsl[m] = b;
    };
    for (let half = 0; half < 2; half++) {
      for (let i = 0; i < 128; i += 4) {
        const m = half * 128 + i;
        const m2 = ((half + 1) % 2) * 128 + i;
        step(~(a ^ ((a << 21n) & MASK64)) & MASK64, m, m2);
        step(a ^ (a >> 5n), m + 1, m2 + 1);
        step(a ^ ((a << 12n) & MASK64), m + 2, m2 + 2);
        step(a ^ (a >> 33n), m + 3, m2 + 3);
      }
    }
    aa = a;
    bb = b;
  }

  let s = new Array(8).fill(0x9e3779b97f4a7c13n);
  for (let i = 0; i < 4; i++) s = isaacMix(s);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < 256; i += 8) {
      for (let j = 0; j < 8; j++) s[j] = (s[j] + (pass === 0 ? rsl[i + j] : mm[i + j])) & MASK64;
      s = isaacMix(s);
      for (let j = 0; j < 8; j++) mm[i + j] = s[j];
    }
  }
  isaacRound();

  const out = Buffer.alloc(len);
  let pos = 0;
  let cnt = 256;
  while (pos < len) {
    if (cnt === 0) {
      isaacRound();
      cnt = 256;
    }
    cnt -= 1;
    let v = rsl[cnt];
    // 大端字节序
    for (let k = 7; k >= 0 && pos + k < len + 7; k--) {
      if (pos + (7 - k) < len) out[pos + (7 - k)] = Number((v >> BigInt(k * 8)) & 255n);
    }
    pos += 8;
  }
  return out;
}

/** 对 buf（从文件偏移 offset 开始）做前 128KiB 范围内的 XOR 还原，就地修改。 */
function decryptChunk(buf, keystream, offset) {
  const end = Math.min(buf.length, ENC_LIMIT - offset);
  for (let i = 0; i < end; i++) buf[i] ^= keystream[offset + i];
  return buf;
}

async function handle(req, res, opts) {
  const o = opts || {};
  const fetchImpl = o.fetchImpl || fetch;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: '仅支持 GET。' });

  const rawUrl = String((req.query && req.query.url) || '');
  const dk = Number((req.query && req.query.dk) || 0);
  const mode = String((req.query && req.query.mode) || 'download');
  let host = '';
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    host = '';
  }
  if (!rawUrl || host !== 'finder.video.qq.com' || !hostAllowed(rawUrl) || !dk) {
    return res.status(400).json({ ok: false, error: '这个文件地址不在支持的平台域名里，无法下载。' });
  }
  const filename = safeFilename((req.query && req.query.filename) || 'channels.mp4', rawUrl);

  const range = req.headers && req.headers.range;
  const headers = { 'User-Agent': DESKTOP_UA, Referer: CHANNELS_REFERER, Accept: '*/*' };
  if (range) headers.Range = range;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 55000);
  if (typeof res.on === 'function') {
    res.on('close', () => {
      if (!res.writableEnded) ctrl.abort();
    });
  }
  try {
    const upstream = await fetchImpl(rawUrl, { headers, signal: ctrl.signal, redirect: 'manual' });
    if ((!upstream.ok && upstream.status !== 206) || !upstream.body) {
      return res.status(502).json({
        ok: false,
        error: '源站返回 ' + upstream.status + '，文件暂时拿不到，可能是链接已过期，请重新解析一次。',
      });
    }
    // 本次响应在文件中的起始偏移（Range 时从 content-range 读）
    let offset = 0;
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) {
      const m = contentRange.match(/bytes\s+(\d+)-/i);
      if (m) offset = Number(m[1]) || 0;
    }
    res.statusCode = upstream.status;
    res.setHeader('Content-Type', 'video/mp4');
    const len = upstream.headers.get('content-length');
    if (len) res.setHeader('Content-Length', len);
    if (contentRange) res.setHeader('Content-Range', contentRange);
    res.setHeader('Accept-Ranges', 'bytes');
    if (mode !== 'inline') res.setHeader('Content-Disposition', contentDisposition(filename));

    const keystream = offset < ENC_LIMIT ? isaacKeystream(dk, ENC_LIMIT) : null;
    let pos = offset;
    const reader = upstream.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let chunk = Buffer.from(value);
      if (keystream && pos < ENC_LIMIT) chunk = decryptChunk(chunk, keystream, pos);
      pos += chunk.length;
      const canContinue = res.write(chunk);
      if (canContinue === false && typeof res.once === 'function') {
        await new Promise((resolve) => res.once('drain', resolve));
      }
    }
    return res.end();
  } catch (e) {
    if (!res.headersSent) {
      return res.status(502).json({ ok: false, error: '下载失败，请重新解析一次再试。' });
    }
    return res.end();
  } finally {
    clearTimeout(timer);
  }
}

module.exports = function handler(req, res) {
  return handle(req, res);
};
module.exports._internals = { isaacKeystream, decryptChunk, handle, ENC_LIMIT };
