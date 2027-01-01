// tools/pages-build.mjs
// ============================================================
// 构建步骤（npm run build）—— 1.1.0 起产出 dist/（压缩后的可部署产物）
// ------------------------------------------------------------
// 之前：static/ 原样上传，JS 459 KB + CSS 173 KB 全是未压缩源码。
// 现在：
//   1) 校验 static/ 是完整的前端源（入口、管理页、不外泄 functions/）；
//   2) 复制 static/ → dist/，其中 .js 用 oxc-minify、.css 用 lightningcss 压缩
//      （不打包、不改文件名、不重命名顶层全局标识符 —— 项目仍是多 script 标签 +
//      全局函数的写法，顶层 mangle 会直接拆掉跨文件调用，所以只压缩函数内局部名）；
//      已压缩的 *.min.js（marked / purify / echarts）原样复制，不重复处理；
//   3) 打印压缩前后的字节数与运行环境；
//   4) 部署上传 dist/（见 .github/workflows/deploy.yml）。
// 源目录 static/ 保持可读、可调试；本地 `npm run dev` 仍直接服务 static/。
//
// 注意：D1 迁移不在这里执行。迁移由 .github/workflows/deploy.yml 在构建之前
// 单独执行（wrangler d1 migrations apply），账本由 Wrangler 托管。
// ============================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { minifySync } from 'oxc-minify';
import { transform as cssMinify } from 'lightningcss';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'static');
const DIST_DIR = path.join(ROOT, 'dist');

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    return pkg.version || '(unknown)';
  } catch (e) {
    return '(unknown)';
  }
}

function fail(message) {
  console.error(`\n[build] ✗ ${message}\n`);
  process.exit(1);
}

// ---------- 1. 源目录自检（与旧版一致） ----------
if (!fs.existsSync(SRC_DIR)) {
  fail('缺少 static/ 目录：它是前端源码，构建产物 dist/ 由它生成，不能删除。');
}

const indexHtml = path.join(SRC_DIR, 'index.html');
if (!fs.existsSync(indexHtml)) {
  fail(`找不到静态入口 ${indexHtml}。请确认仓库完整。`);
}

for (const required of ['studio.html', 'account.html', 'role.html', path.join('admin', 'admin.html'), path.join('js', 'app.js'), path.join('js', 'changelog.js')]) {
  if (!fs.existsSync(path.join(SRC_DIR, required))) {
    fail(`缺少静态资源 static/${required}`);
  }
}

// 安全兜底：历史上 static/functions 曾被误放成根目录 functions/ 的副本，
// 一旦再次出现，Pages 会把服务端源码当静态资源公开。这里直接让构建失败。
if (fs.existsSync(path.join(SRC_DIR, 'functions'))) {
  fail(
    'static/functions 不允许存在：根目录 functions/ 会被 Wrangler 打包成 Pages Functions，' +
    '而 static/functions 只会被当作静态资源公开。请删除该目录。'
  );
}

// ---------- 2. 复制 + 压缩到 dist/ ----------
// 每次全量重建：避免残留旧文件（同名 hash 变化时尤其重要）。
// 不用 fs.rmSync(dir)：部分沙箱 / 安全策略会把整目录删除重定向到回收站而失败；
// 逐文件 unlink + 逐目录 rmdir 在任何环境都可靠，也避免误删符号链接指向的外部内容。
function emptyDir(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      emptyDir(abs);
      fs.rmdirSync(abs);
    } else {
      fs.unlinkSync(abs);
    }
  }
}
if (fs.existsSync(DIST_DIR)) emptyDir(DIST_DIR);
else fs.mkdirSync(DIST_DIR, { recursive: true });

// 压缩目标：只压自己写的源码。*.min.js 已经是压缩产物（marked / purify / echarts），跳过。
function kindOf(relPath) {
  const base = path.basename(relPath);
  // docs/ 是 VitePress 的构建产物（ESM、本身已压缩），原样复制不重复处理
  if (relPath === 'docs' || relPath.startsWith('docs/')) return 'copy';
  // vendor/ 是第三方原样资源（Font Awesome 样式与字体等），不参与压缩/改写
  if (relPath === 'vendor' || relPath.startsWith('vendor/') || relPath.includes('/vendor/')) return 'copy';
  if (/\.min\.js$/i.test(base)) return 'copy';
  if (/\.js$/i.test(base)) return 'js';
  if (/\.css$/i.test(base)) return 'css';
  return 'copy';
}

const stats = { js: { before: 0, after: 0, n: 0 }, css: { before: 0, after: 0, n: 0 }, copied: 0, errors: [] };

async function walk(dir, rel = '') {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      fs.mkdirSync(path.join(DIST_DIR, relPath), { recursive: true });
      await walk(abs, relPath);
      continue;
    }
    const kind = kindOf(relPath);
    if (kind === 'copy') {
      fs.copyFileSync(abs, path.join(DIST_DIR, relPath));
      stats.copied += 1;
      continue;
    }
    const code = fs.readFileSync(abs, 'utf8');
    try {
      let outCode;
      if (kind === 'js') {
        // 关键安全约束：多文件共享顶层全局（renderContacts / showToast …），
        // 因此 module:false、compress.unused:false（不删"看似没用到"的顶层函数，
        // 它们可能被别的文件或 HTML 内联事件调用）、mangle 默认 toplevel:false（只改局部名）。
        const res = minifySync(relPath, code, {
          module: false,
          compress: { unused: false, dropDebugger: true, dropConsole: false },
          mangle: true,
          codegen: { removeWhitespace: true },
        });
        if (res.errors && res.errors.length > 0) {
          throw new Error(res.errors.map((e) => e.message || String(e)).join('; '));
        }
        outCode = res.code;
      } else {
        const res = cssMinify({ filename: relPath, code: Buffer.from(code, 'utf8'), minify: true });
        outCode = res.code.toString('utf8');
      }
      fs.writeFileSync(path.join(DIST_DIR, relPath), outCode, 'utf8');
      stats[kind].before += Buffer.byteLength(code, 'utf8');
      stats[kind].after += Buffer.byteLength(outCode, 'utf8');
      stats[kind].n += 1;
    } catch (e) {
      stats.errors.push(`${relPath}: ${e.message}`);
    }
  }
}

// walk 内用了 await，所以包一层：顶层 await（ESM 支持）
await walk(SRC_DIR);

if (stats.errors.length > 0) {
  fail(`压缩失败：\n  ${stats.errors.join('\n  ')}`);
}

// 产物自检：入口与关键脚本必须存在，否则宁可构建失败也别部署坏包
for (const required of ['index.html', 'studio.html', 'account.html', 'role.html', path.join('admin', 'admin.html'), path.join('js', 'app.js'), path.join('js', 'changelog.js')]) {
  if (!fs.existsSync(path.join(DIST_DIR, required))) {
    fail(`构建产物 dist/ 缺少 ${required}`);
  }
}

const kb = (n) => (n / 1024).toFixed(1) + ' KB';
const pct = (b, a) => (b > 0 ? ((1 - a / b) * 100).toFixed(1) + '%' : '0%');
let distBytes = 0;
(function sum(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) sum(abs);
    else distBytes += fs.statSync(abs).size;
  }
})(DIST_DIR);

// ---------- 3. 输出 ----------
console.log('[build] 源目录：static/  →  产物目录：dist/（部署上传 dist/）');
console.log(`[build] 版本：${readPackageVersion()}`);
console.log(`[build] JS  压缩：${stats.js.n} 个文件，${kb(stats.js.before)} → ${kb(stats.js.after)}（-${pct(stats.js.before, stats.js.after)}）`);
console.log(`[build] CSS 压缩：${stats.css.n} 个文件，${kb(stats.css.before)} → ${kb(stats.css.after)}（-${pct(stats.css.before, stats.css.after)}）`);
console.log(`[build] 原样复制：${stats.copied} 个文件（HTML / 图片 / 字体 / *.min.js / 文档 / Markdown）`);
console.log(`[build] dist/ 总大小：${kb(distBytes)}`);

const facts = [
  ['GITHUB_ACTIONS', process.env.GITHUB_ACTIONS],
  ['GITHUB_REF_NAME', process.env.GITHUB_REF_NAME],
  ['GITHUB_SHA', process.env.GITHUB_SHA],
].filter(([, value]) => value !== undefined && value !== '');

if (facts.length > 0) {
  console.log('[build] 运行环境：GitHub Actions');
  for (const [key, value] of facts) {
    console.log(`[build]   ${key}=${key === 'GITHUB_SHA' ? String(value).slice(0, 7) : value}`);
  }
} else {
  console.log('[build] 运行环境：本地');
}
