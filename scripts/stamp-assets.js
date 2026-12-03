'use strict';
/**
 * 构建期静态资源版本号注入：为 public/index.html 中的 /styles.css、/app.js
 * 自动追加内容 SHA-256 前 8 位 ?v=<hash>，确保每次发版 URL 变更并穿透浏览器与 CDN 缓存。
 *
 * 用法：
 *   node scripts/stamp-assets.js            直接重写 public/index.html
 *   node scripts/stamp-assets.js --dry-run  仅校验匹配并打印目标 URL，不改写文件
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const HTML_PATH = path.join(PUBLIC_DIR, 'index.html');
const ASSETS = ['/styles.css', '/app.js'];

function shortHash(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 8);
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function main() {
  const dryRun = process.argv.includes('--dry-run');
  let html = fs.readFileSync(HTML_PATH, 'utf8');
  const stamped = [];

  for (const asset of ASSETS) {
    const filePath = path.join(PUBLIC_DIR, asset.slice(1));
    if (!fs.existsSync(filePath)) {
      throw new Error('缺少静态资源文件: ' + path.relative(ROOT, filePath));
    }
    const versioned = asset + '?v=' + shortHash(filePath);
    const re = new RegExp(escapeRegExp(asset) + '(?:\\?v=[a-f0-9]+)?(?=["\'])', 'g');
    let count = 0;
    html = html.replace(re, () => {
      count++;
      return versioned;
    });
    if (count === 0) {
      throw new Error('public/index.html 中未找到引用: ' + asset);
    }
    stamped.push(versioned);
  }

  if (!dryRun) {
    fs.writeFileSync(HTML_PATH, html, 'utf8');
  }
  console.log((dryRun ? '[dry-run] ' : '') + '资源指纹已生成：' + stamped.join(', '));
}

main();

