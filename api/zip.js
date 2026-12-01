'use strict';
/**
 * POST /api/zip  { files: [{ url, filename }] }
 * 服务端把多张原图（可含 Live 视频）打包成一个 ZIP（存储方式，不压缩，
 * 零依赖，纯 Node 实现 CRC32 + ZIP 结构），一次下载。
 */

const MAX_FILES = 40;
const MAX_TOTAL_BYTES = 150 * 1024 * 1024;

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
  // 快手：视频 kwimgs.com / kwaicdn.com，封面/头像/音频 yximgs.com（2026-12-01 沙箱实测）
  'kwimgs.com',
  'kwaicdn.com',
  'yximgs.com',
];

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function hostAllowed(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_SUFFIXES.some((s) => host === s || host.endsWith('.' + s));
  } catch {
    return false;
  }
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const dosTime = 0;
  const dosDate = 0x21;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.filename, 'utf8');
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(0, 8); // 存储方式
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, e.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(e.data.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + e.data.length;
  }
  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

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
  const files = Array.isArray(body.files) ? body.files : [];
  if (!files.length) return res.status(400).json({ ok: false, error: '没有要打包的文件。' });
  if (files.length > MAX_FILES) {
    return res.status(400).json({ ok: false, error: `一次最多打包 ${MAX_FILES} 个文件。` });
  }

  const entries = [];
  let total = 0;
  const failed = [];
  for (const f of files) {
    const url = String(f.url || '');
    const filename = String(f.filename || 'file').replace(/[\\/:*?"<>|]/g, '_');
    if (!hostAllowed(url)) {
      failed.push(filename);
      continue;
    }
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      const referer = /kuaishou|kwimgs|kwaicdn|yximgs/.test(url)
        ? 'https://www.kuaishou.com/'
        : /douyin|bytecdn|pstatp|snssdk|iesdouyin|douyinvod|zjcdn/.test(url)
          ? 'https://www.douyin.com/'
          : 'https://www.xiaohongshu.com/';
      const r = await fetch(url, {
        signal: ctrl.signal,
        headers: { 'User-Agent': MOBILE_UA, Referer: referer },
      }).finally(() => clearTimeout(timer));
      if (!r.ok) {
        failed.push(filename);
        continue;
      }
      const buf = Buffer.from(await r.arrayBuffer());
      total += buf.length;
      if (total > MAX_TOTAL_BYTES) {
        return res.status(400).json({ ok: false, error: '文件总体积超过 150 MB，打包不了，请分批下载。' });
      }
      entries.push({ filename, data: buf });
    } catch {
      failed.push(filename);
    }
  }
  if (!entries.length) {
    return res.status(502).json({ ok: false, error: '所有文件都下载失败，打包不了，请重试一次。' });
  }
  const zip = buildZip(entries);
  const name = String(body.zipName || 'super-download.zip').replace(/[\\/:*?"<>|]/g, '_');
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Length', zip.length);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`
  );
  if (failed.length) res.setHeader('X-Zip-Failed', encodeURIComponent(failed.join(',')));
  return res.status(200).send(zip);
};
