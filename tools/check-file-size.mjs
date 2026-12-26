#!/usr/bin/env node
// tools/check-file-size.mjs —— 源文件体量守卫（P3-1 的配套措施）
// ------------------------------------------------------------
// 审查指出 app.js / enhance.js / features.js / chat.css 过大（无单测、难定位）。
// 完整拆分属于独立重构批次（需要浏览器回归），这里先加一道闸：
// 任何源文件超过阈值就失败，防止继续往超大文件里堆代码。
// 用法：npm run check:size            # 仅告警（默认，不阻断本地开发）
//       npm run check:size:strict     # 超限即失败（CI 用）
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const LIMIT = Number(process.env.MAX_FILE_LINES || 800);
const LIST = process.argv.includes('--list');
const STRICT = process.argv.includes('--strict');

// 只统计手写源码；生成物 / 第三方 / 文档产物不参与
const TARGETS = [
  { dir: 'functions', ext: ['.js'] },
  { dir: 'static/js', ext: ['.js'], ignore: ['marked.min.js', 'purify.min.js'] },
  { dir: 'static/css', ext: ['.css'] },
  { dir: 'static/admin', ext: ['.js'] },
  { dir: 'tools', ext: ['.mjs'] },
];

function walk(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else acc.push(full);
  }
  return acc;
}

const offenders = [];
const rows = [];

for (const t of TARGETS) {
  for (const file of walk(path.join(ROOT, t.dir))) {
    if (!t.ext.includes(path.extname(file))) continue;
    if ((t.ignore || []).includes(path.basename(file))) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n').length;
    rows.push({ file: path.relative(ROOT, file), lines });
    if (lines > LIMIT) offenders.push({ file: path.relative(ROOT, file), lines });
  }
}

if (LIST) {
  rows.sort((a, b) => b.lines - a.lines);
  for (const r of rows.slice(0, 20)) console.log(`${String(r.lines).padStart(6)}  ${r.file}`);
  console.log('');
}

if (offenders.length > 0) {
  const hint = '拆分建议见 PChat_AGENT_TASK.md 的 P3-1';
  if (STRICT) {
    console.error(`❌ 以下文件超过 ${LIMIT} 行（${hint}）：`);
    for (const o of offenders) console.error(`   ${o.lines} 行  ${o.file}`);
    process.exit(1);
  }
  console.warn(`⚠️  以下文件超过 ${LIMIT} 行（当前为告警模式，加 --strict 可阻断 CI）：`);
  for (const o of offenders) console.warn(`   ${o.lines} 行  ${o.file}`);
  console.warn(`   共 ${offenders.length} 个；新增代码请不要再堆进这些文件。`);
  process.exit(0);
}

console.log(`✅ 所有源文件均不超过 ${LIMIT} 行（共检查 ${rows.length} 个文件）`);
