'use strict';
/**
 * 同步解析核心：core/ 是唯一事实来源。
 *
 * 网页端（Vercel）只能读仓库根目录下的文件，小程序端只能打包导入的文件夹，
 * 所以两边不能直接 require ../../core/，各要一份本地副本：
 *   core/*.js  →  api/core/            （网页端，Vercel 部署用）
 *   core/*.js  →  miniprogram/utils/core/（小程序端，开发者工具打包用）
 *
 * 用法：
 *   node scripts/sync-core.js          同步（复制并校验字节一致）
 *   node scripts/sync-core.js --check  只检查是否同步，不一致时退出码 1
 *
 * 改了 core/ 之后必须跑一遍同步再推；不要直接改两处副本。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const CORE_DIR = path.join(ROOT, 'core');
const TARGETS = [
  path.join(ROOT, 'api', 'core'),
  path.join(ROOT, 'miniprogram', 'utils', 'core'),
];

function sha1(file) {
  return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
}

function coreFiles() {
  return fs
    .readdirSync(CORE_DIR)
    .filter((f) => f.endsWith('.js'))
    .sort();
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const files = coreFiles();
  if (!files.length) {
    console.error('core/ 里没有 .js 文件');
    process.exit(1);
  }
  let outOfSync = 0;
  for (const target of TARGETS) {
    fs.mkdirSync(target, { recursive: true });
    for (const file of files) {
      const src = path.join(CORE_DIR, file);
      const dst = path.join(target, file);
      if (checkOnly) {
        const ok = fs.existsSync(dst) && sha1(src) === sha1(dst);
        if (!ok) {
          outOfSync++;
          console.log('不同步：' + path.relative(ROOT, dst));
        }
        continue;
      }
      fs.copyFileSync(src, dst);
      if (sha1(src) !== sha1(dst)) {
        console.error('复制后校验失败：' + path.relative(ROOT, dst));
        process.exit(1);
      }
      console.log('已同步：' + path.relative(ROOT, dst));
    }
  }
  if (checkOnly) {
    if (outOfSync) {
      console.log('不同步 ' + outOfSync + ' 处，请跑 node scripts/sync-core.js');
      process.exit(1);
    }
    console.log('同步正常：core/ 与两处副本一致（' + files.length + ' 个文件 × ' + TARGETS.length + ' 处）。');
    return;
  }
  console.log('同步完成：' + files.length + ' 个文件 × ' + TARGETS.length + ' 处。');
}

main();
