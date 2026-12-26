// tools/snapshot.mjs
// ============================================================
// 本地快照（防误删）
// ------------------------------------------------------------
// 背景：全量版工作区没有 git 历史，一旦某个命令清空了 static（例如把
// VitePress 的 --outDir 指到 static，构建前会清空输出目录），文件就找不回来。
//
// 这个脚本把「前端 + 手册源」复制一份到 snapshots/<时间戳>/，出事后直接拷回：
//   snapshots/2026-11-21T09-30-00/static/...
//   snapshots/2026-11-21T09-30-00/docs-src/...
//
// 用法：npm run snapshot
// 注意：snapshots/ 已在 .gitignore 中，不会被提交；每份约 3 MB。
// ============================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SNAP_ROOT = path.join(ROOT, 'snapshots');

const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
const outDir = path.join(SNAP_ROOT, stamp);

const EXCLUDES = new Set(['node_modules', 'cache', 'dist', '.wrangler']);

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  let count = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (EXCLUDES.has(entry.name)) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      count += copyDir(from, to);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
      count += 1;
    }
  }
  return count;
}

function dirSize(dir) {
  let bytes = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch (e) {
      continue;
    }
    for (const e of entries) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) {
        try { bytes += fs.statSync(p).size; } catch (err) { /* 忽略 */ }
      }
    }
  }
  return bytes;
}

const staticDir = path.join(ROOT, 'static');
const docsDir = path.join(ROOT, 'docs-src');

if (!fs.existsSync(staticDir)) {
  console.error('[snapshot] ✗ 找不到 static/，没有可快照的内容');
  process.exit(1);
}
if (!fs.existsSync(path.join(staticDir, 'index.html'))) {
  console.error('[snapshot] ⚠ static/index.html 不存在——当前 static 可能已经被清空，快照价值有限。');
}

const staticCount = copyDir(staticDir, path.join(outDir, 'static'));
const docsCount = fs.existsSync(docsDir) ? copyDir(docsDir, path.join(outDir, 'docs-src')) : 0;
const sizeMb = (dirSize(outDir) / 1024 / 1024).toFixed(2);

console.log(`[snapshot] 已创建：${path.relative(ROOT, outDir)}`);
console.log(`[snapshot]   static/    ${staticCount} 个文件`);
console.log(`[snapshot]   docs-src/  ${docsCount} 个文件`);
console.log(`[snapshot]   合计 ${sizeMb} MB（snapshots/ 已被 .gitignore 忽略）`);
console.log('[snapshot] 恢复方式：把 snapshots/<时间戳>/static 整个拷回项目根目录');
