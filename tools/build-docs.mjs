// tools/build-docs.mjs
// ============================================================
// 文档构建 / 预览启动器（本次新增）
// ------------------------------------------------------------
// 背景：站内的使用手册由 VitePress 构建，产物必须放到 static/docs/ 才会随
// 站点一起发布。以前这一步是手工做的（在 docs-src 里 build，再手动拷到
// static/docs），很容易出现「改了 docs-src 但线上还是旧文档」。
//
// 用法：
//   npm run docs:build   → 构建 docs-src，并把产物整份同步到 static/docs/
//   npm run docs:dev     → 本地热更新预览（默认 http://127.0.0.1:5174）
//
// 注意：
//   - static/docs/ 是产物目录，不要手改，下次构建会被整份覆盖。
//   - base 固定为 /docs/（docs-src/.vitepress/config.mjs），换挂载路径要同步改。
//   - 构建失败时直接退出，不会去动 static/docs/（避免把线上文档清空）。
// ============================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs-src');
const DIST_DIR = path.join(DOCS_DIR, '.vitepress', 'dist');
const OUT_DIR = path.join(ROOT, 'static', 'docs');
const VITEPRESS_BIN = path.join(DOCS_DIR, 'node_modules', 'vitepress', 'bin', 'vitepress.js');
const PORT = process.env.DOCS_PORT || '5174';

const mode = process.argv[2] === 'dev' ? 'dev' : 'build';

function fail(message) {
  console.error(`[docs] ${message}`);
  process.exit(1);
}

if (!fs.existsSync(VITEPRESS_BIN)) {
  fail('找不到 docs-src/node_modules/vitepress，请先在 docs-src 目录执行 npm install');
}

// ---------- 预览 ----------
if (mode === 'dev') {
  console.log(`[docs] 启动预览：http://127.0.0.1:${PORT}`);
  const child = spawn(process.execPath, [VITEPRESS_BIN, 'dev', '.', '--port', PORT], {
    cwd: DOCS_DIR,
    stdio: 'inherit',
  });
  child.on('exit', (code) => process.exit(code || 0));
  process.on('SIGINT', () => { try { child.kill('SIGINT'); } catch (e) {} process.exit(0); });
  process.on('SIGTERM', () => { try { child.kill('SIGTERM'); } catch (e) {} process.exit(0); });
} else {
  build();
}

// ---------- 构建 + 同步 ----------
function build() {
  console.log('[docs] 构建 docs-src …');
  const res = spawnSync(process.execPath, [VITEPRESS_BIN, 'build', '.'], {
    cwd: DOCS_DIR,
    stdio: 'inherit',
  });

  if (res.status !== 0) {
    fail(`构建失败（退出码 ${res.status}），static/docs/ 未改动`);
  }

  // 产物自检：缺 index.html 或 hashmap.json 说明构建没真正成功
  for (const name of ['index.html', 'hashmap.json']) {
    if (!fs.existsSync(path.join(DIST_DIR, name))) {
      fail(`构建产物缺少 ${name}，static/docs/ 未改动`);
    }
  }

  // 目标路径守卫：只允许覆盖 <项目根>/static/docs
  const resolvedOut = path.resolve(OUT_DIR);
  if (!resolvedOut.startsWith(path.resolve(ROOT) + path.sep) || path.basename(resolvedOut) !== 'docs') {
    fail(`目标路径异常，已中止：${resolvedOut}`);
  }

  const oldCount = countFiles(OUT_DIR);
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.cpSync(DIST_DIR, OUT_DIR, { recursive: true });

  const newCount = countFiles(OUT_DIR);
  console.log(`[docs] 已同步到 static/docs/：${oldCount} → ${newCount} 个文件`);
  console.log('[docs] 上线还需先运行 npm run build，再部署 dist/（开源仓库由 push 到 main 的 Actions 完成）');
}

function countFiles(dir) {
  let n = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) { continue; }
    for (const e of entries) {
      if (e.isDirectory()) stack.push(path.join(cur, e.name));
      else n += 1;
    }
  }
  return n;
}
