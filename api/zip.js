'use strict';
/**
 * POST /api/zip  { files: [{ url, filename }], zipName?: string }
 * 服务端把多个白名单文件打包成一个无压缩 ZIP（纯 Node 实现 CRC32 + ZIP 结构）。
 * 注意：Vercel Serverless 响应体受平台上限约束，网页前端默认已在本地拼装 ZIP；
 * 本接口保留作服务端兼容能力，复用 api/_cdn.js 统一白名单与安全重定向校验。
 */
const { hostAllowed, safeFilename, contentDisposition, safeFetch } = require('./_cdn');

const MAX_FILES = 40;
const MAX_TOTAL_BYTES = 150 * 1024 * 1024;
const PER_FILE_TIMEOUT_MS = 25000;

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
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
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
  const files = Array.isArray(body && body.files) ? body.files : [];
  if (!files.length) return res.status(400).json({ ok: false, error: '没有要打包的文件。' });
  if (files.length > MAX_FILES) {
    return res.status(400).json({ ok: false, error: `一次最多打包 ${MAX_FILES} 个文件。` });
  }

  const entries = [];
  let total = 0;
  const failed = [];
  for (const f of files) {
    const url = String((f && f.url) || '');
    const filename = safeFilename(f && f.filename, url);
    if (!hostAllowed(url)) {
      failed.push(filename);
      continue;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PER_FILE_TIMEOUT_MS);
    try {
      const r = await safeFetch(url, { signal: ctrl.signal });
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
    } finally {
      clearTimeout(timer);
    }
  }
  if (!entries.length) {
    return res.status(502).json({ ok: false, error: '所有文件都下载失败，打包不了，请重试一次。' });
  }
  const zip = buildZip(entries);
  const name = safeFilename((body && body.zipName) || 'super-download.zip', '');
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Length', zip.length);
  res.setHeader('Content-Disposition', contentDisposition(name));
  if (failed.length) res.setHeader('X-Zip-Failed', encodeURIComponent(failed.join(',')));
  return res.status(200).send(zip);
};

module.exports.buildZip = buildZip;
module.exports.crc32 = crc32;
