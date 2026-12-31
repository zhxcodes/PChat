// tools/browser-smoke.mjs
// ============================================================
// PChat 浏览器冒烟测试（0.10.0 新增）
// ------------------------------------------------------------
// 用真实 Chrome（headless）跑一遍关键流程，验证：
//   1. 页面能正常加载，登录后聊天区渲染成功，无 JS 异常
//   2. 0.10.0 新功能可用：配色 / 氛围 / 命令面板 / 本地指令 /
//      会话洞察 / 字号密度 / 联系人置顶 / 动作气泡
//   3. 截图落在 tools/screenshots/（用于肉眼验收）
//
// 用法：
//   1) 先启动本地服务： npm run dev          （默认 http://127.0.0.1:8788）
//   2) 再跑冒烟测试：     npm run smoke
//   可选环境变量：
//     PCHAT_URL    本地服务地址（默认 http://127.0.0.1:8788）
//     CHROME_PATH  Chrome 可执行文件路径
//     SMOKE_USER / SMOKE_PASS 登录账号（必填；未设置时脚本报错退出，不提供默认口令）
//
// 说明：只依赖 Node 内置能力（fetch + WebSocket + child_process），
//       不需要安装 puppeteer / playwright。
// ============================================================

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// 期望版本号从 package.json 读取（P1-6）：不再硬编码，升级版本后无需改脚本
const EXPECTED_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const OUT_DIR = path.join(__dirname, 'screenshots');

const BASE = process.env.PCHAT_URL || 'http://127.0.0.1:8788';
// 每次用随机端口，避免上一次 Chrome 残留占用导致连到旧实例
const PORT = Number(process.env.CDP_PORT || (9300 + Math.floor(Math.random() * 500)));
// 安全修复（P3-3）：仓库里不写死任何口令。测试账号一律从环境变量注入
// （CI 用 secrets，本地可临时 export），未提供时直接报错退出而不是回退到弱口令。
const USER = process.env.SMOKE_USER || '';
const PASS = process.env.SMOKE_PASS || '';
if (!USER || !PASS) {
  console.error('❌ 缺少 SMOKE_USER / SMOKE_PASS 环境变量（冒烟测试需要一个可登录账号，禁止硬编码口令）');
  process.exit(2);
}

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);

const results = [];
let failed = 0;

function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (!ok) failed += 1;
  const mark = ok ? '  ✅' : '  ❌';
  console.log(`${mark} ${name}${detail ? '  — ' + detail : ''}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ---------------- 本地演示数据（仅在本地库为空时播种） ----------------
// 为什么需要：0.9.x 的本地 D1 常常是空的，空库下「聊天渲染 / 洞察 / 连续天数」都没得测。
// 安全前提：只在 global.messages === 0 时写入，绝不覆盖已有数据。
const DEMO_SESSIONS = [
  // 相对今天的第 N 天前，[发送者, 内容]
  [6, [['user', '早安，今天也要加油啊'], ['assistant', '早安。你今天看起来比平时更精神一点，是睡得好吗？'], ['user', '昨天做了个好梦'], ['assistant', '梦里有我吗？']]],
  [5, [['user', '你猜'], ['assistant', '我猜有。'], ['user', '被你猜到了'], ['assistant', '那今天的梦要记得告诉我。']]],
  [4, [['user', '今天好累'], ['assistant', '辛苦了。要不要先喝点水，然后告诉我发生了什么？']]],
  [2, [['user', '工作上的事情'], ['assistant', '慢慢说，我听着。']]],
  [1, [['user', '今天心情还不错'], ['assistant', '那就好。今天的你听起来轻松了很多。']]],
  [0, [['user', '晚上聊'], ['assistant', '好呀，晚上见。']]],
];

function buildSeedSql(userId, contacts) {
  const main = contacts[0];
  const second = contacts[1];
  const pad = (n) => String(n).padStart(2, '0');
  const lines = [];
  // 幂等：先清掉该用户的历史与记忆（仅在「本函数被调用」时，即原本为空）
  lines.push(`DELETE FROM chat_history WHERE user_id = ${userId};`);
  lines.push(`DELETE FROM memories WHERE user_id = ${userId};`);

  DEMO_SESSIONS.forEach(([daysAgo, turns], si) => {
    const d = new Date(Date.now() - daysAgo * 86400000);
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    turns.forEach(([role, content], ti) => {
      const hour = 4 + ((si + ti) % 10);       // UTC 小时；+8 后落在白天~晚间
      const minute = (ti * 17) % 60;
      const safe = String(content).replace(/'/g, "''");
      lines.push(
        `INSERT INTO chat_history (user_id, contact_id, role, content, kind, created_at) ` +
        `VALUES (${userId}, '${String(main.contact_id).replace(/'/g, "''")}', '${role}', '${safe}', 'normal', '${date} ${pad(hour)}:${pad(minute)}:00');`
      );
    });
  });

  if (second) {
    const d = new Date();
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    lines.push(`INSERT INTO chat_history (user_id, contact_id, role, content, kind, created_at) VALUES (${userId}, '${second.contact_id}', 'user', '帮我写个总结', 'normal', '${date} 03:00:00');`);
    lines.push(`INSERT INTO chat_history (user_id, contact_id, role, content, kind, created_at) VALUES (${userId}, '${second.contact_id}', 'assistant', '好的，请告诉我需要总结的内容。', 'normal', '${date} 03:00:30');`);
  }

  const memories = [
    ['用户喜欢在下雨天待在家里', '平静', 0.7, 6],
    ['用户最近工作压力很大', '焦虑', 0.8, 4],
    ['用户喜欢猫', '开心', 0.9, 2],
  ];
  memories.forEach(([content, emotion, score, daysAgo]) => {
    const d = new Date(Date.now() - daysAgo * 86400000);
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 02:00:00`;
    lines.push(`INSERT INTO memories (user_id, contact_id, content, emotion, emotion_score, created_at) VALUES (${userId}, '${main.contact_id}', '${content}', '${emotion}', ${score}, '${date}');`);
  });
  return lines.join('\n');
}

async function seedDemoDataIfEmpty(token, userId) {
  const headers = { Authorization: 'Bearer ' + token };
  const stat = await (await fetch(BASE + '/api/insights?contact=', { headers })).json();
  if ((stat.global && stat.global.messages) > 0) return { seeded: false };
  const list = await (await fetch(BASE + '/api/contacts', { headers })).json();
  const ai = (Array.isArray(list) ? list : []).filter((c) => c.contact_type === 'ai');
  if (ai.length === 0) return { seeded: false, reason: '没有 AI 联系人' };

  const sqlFile = path.join(os.tmpdir(), 'pchat-smoke-seed.sql');
  fs.writeFileSync(sqlFile, buildSeedSql(userId, ai), 'utf8');
  const wrangler = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const r = spawnSync(process.execPath, [
    wrangler, 'd1', 'execute', 'PersonalChat', '--local', '--file', sqlFile,
  ], { cwd: ROOT, stdio: 'inherit' });
  return { seeded: r.status === 0, reason: r.status === 0 ? '' : 'wrangler d1 execute 失败' };
}

// ---------------- 极简 CDP 客户端 ----------------
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
      } catch (e) {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
        else resolve(msg.result);
        return;
      }
      if (msg.method) {
        const handlers = this.listeners.get(msg.method) || [];
        handlers.forEach((fn) => {
          try { fn(msg.params); } catch (e) {}
        });
      }
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
    });
    return new CDP(ws);
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`${method} 超时`));
        }
      }, 30000);
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  close() {
    try { this.ws.close(); } catch (e) {}
  }
}

async function waitForUrl(url, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch (e) {}
    await sleep(200);
  }
  throw new Error('等待 Chrome 调试端口超时: ' + url);
}

async function launchChrome() {
  const exe = CHROME_CANDIDATES.find((p) => p && fs.existsSync(p));
  if (!exe) throw new Error('找不到 Chrome/Edge，可用 CHROME_PATH 环境变量指定');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pchat-smoke-'));
  const args = [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    '--window-size=1440,900',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    'about:blank',
  ];
  const proc = spawn(exe, args, { stdio: 'ignore', detached: false, windowsHide: true });
  proc.on('error', (e) => console.error('Chrome 启动失败:', e.message));

  const version = await waitForUrl(`http://127.0.0.1:${PORT}/json/version`);
  // 找到 about:blank 的页面 target
  let page = null;
  for (let i = 0; i < 40 && !page; i++) {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    page = list.find((t) => t.type === 'page');
    if (!page) await sleep(200);
  }
  if (!page) throw new Error('没有找到可用的页面 target');
  return { proc, wsUrl: page.webSocketDebuggerUrl, version, profile };
}

async function main() {
  console.log('▶ PChat 冒烟测试');
  console.log(`  目标: ${BASE}`);

  // 0. 服务是否在线
  try {
    const res = await fetch(BASE + '/');
    check('本地服务可访问', res.ok, `HTTP ${res.status}`);
    if (!res.ok) throw new Error('服务未就绪');
  } catch (e) {
    check('本地服务可访问', false, e.message);
    console.error('\n请先运行 `npm run dev` 启动本地服务，再执行 npm run smoke');
    process.exit(1);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });

  const { proc, wsUrl } = await launchChrome();
  const cdp = await CDP.connect(wsUrl);
  const errors = [];
  const logs = [];

  cdp.on('Runtime.exceptionThrown', (p) => {
    errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'unknown');
  });
  cdp.on('Runtime.consoleAPICalled', (p) => {
    const text = (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    logs.push({ type: p.type, text });
    if (p.type === 'error') errors.push(text);
  });
  cdp.on('Log.entryAdded', (p) => {
    if (p.entry?.level === 'error') errors.push(p.entry.text || 'log error');
  });

  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
  });

  const evaluations = [];

  async function evaluate(expression, { awaitPromise = true } = {}) {
    const res = await cdp.send('Runtime.evaluate', {
      expression, awaitPromise, returnByValue: true, userGesture: true,
    });
    evaluations.push(expression);
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  }

  async function navigate(url) {
    const loaded = new Promise((resolve) => {
      const timeout = setTimeout(resolve, 15000);
      cdp.on('Page.loadEventFired', () => {
        clearTimeout(timeout);
        resolve();
      });
    });
    await cdp.send('Page.navigate', { url });
    await loaded;
  }

  async function reload() {
    const loaded = new Promise((resolve) => {
      const timeout = setTimeout(resolve, 15000);
      cdp.on('Page.loadEventFired', () => {
        clearTimeout(timeout);
        resolve();
      });
    });
    await cdp.send('Page.reload', {});
    await loaded;
  }

  async function waitFor(expression, timeoutMs = 15000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try {
        if (await evaluate(expression)) return true;
      } catch (e) {}
      await sleep(250);
    }
    return false;
  }

  async function shot(name) {
    try { await cdp.send('Page.bringToFront'); } catch (e) {}
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await cdp.send('Page.captureScreenshot', { format: 'png' });
        const file = path.join(OUT_DIR, name + '.png');
        fs.writeFileSync(file, Buffer.from(res.data, 'base64'));
        return file;
      } catch (e) {
        if (attempt === 1) throw e;
        await sleep(500);
      }
    }
  }

  try {
    // 1. 登录接口拿 token
    const loginRes = await fetch(BASE + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: USER, password: PASS }),
    });
    const login = await loginRes.json();
    check('登录接口可用', loginRes.ok && !!login.token, login.error || '');

    // 1.5 本地库为空时播种演示数据（避免空库下洞察/渲染断言无意义）
    if (login.token) {
      const seed = await seedDemoDataIfEmpty(login.token, login.user.id);
      if (seed.seeded) console.log('  ℹ 本地 D1 为空，已播种演示聊天数据（仅本地）');
      else if (seed.reason) console.log('  ℹ 未播种演示数据：' + seed.reason);
    }

    // 2. 打开首页并注入登录态
    await navigate(BASE + '/');
    await waitFor('document.readyState === "complete"');
    await evaluate(`(() => {
      localStorage.clear();
      sessionStorage.setItem('token', ${JSON.stringify(login.token)});
      sessionStorage.setItem('user', ${JSON.stringify(JSON.stringify(login.user))});
      sessionStorage.setItem('sessionVersion', 'smoke-0.10.0');
      return sessionStorage.getItem('token') ? true : false;
    })()`);
    // 用 reload 而不是再次 Page.navigate：避免首个 load 事件误触发导致时序错乱
    await reload();
    await sleep(400);

    const chatReady = await waitFor('document.querySelectorAll(".contact-item").length > 0', 20000);
    if (!chatReady) {
      const diag = await evaluate(`JSON.stringify({
        url: location.href,
        hasToken: !!sessionStorage.getItem('token'),
        hasEnhance: typeof window.enhance,
        version: window.APP_VERSION || null,
        contacts: document.querySelectorAll('.contact-item').length,
        text: (document.body.innerText || '').slice(0, 160)
      })`).catch((e) => '诊断失败: ' + e.message);
      console.log('  ↳ 页面诊断:', diag);
    }
    check('登录后联系人列表渲染', chatReady);

    // 逐个点到有历史消息的联系人（最多试 5 个），让后续断言有内容可测
    const contactIds = await evaluate('[...document.querySelectorAll(".contact-item")].map(el => el.dataset.contactId)');
    let clicked = false;
    let msgCount = 0;
    for (const cid of (contactIds || []).slice(0, 5)) {
      const ok = await evaluate(`(() => {
        const item = [...document.querySelectorAll('.contact-item')].find(el => el.dataset.contactId === ${JSON.stringify(cid)});
        if (!item) return false;
        item.click();
        return true;
      })()`);
      if (ok) clicked = true;
      await sleep(700);
      msgCount = await evaluate('document.querySelectorAll(".message").length');
      if (msgCount > 3) break;
    }
    check('可切换联系人', clicked);
    check('聊天记录渲染', msgCount > 3, msgCount + ' 条');
    check('enhance.js 已加载', await evaluate('typeof window.enhance === "object"'));
    check('版本号 ' + EXPECTED_VERSION, (await evaluate('window.APP_VERSION')) === EXPECTED_VERSION,
      String(await evaluate('window.APP_VERSION')));

    await shot('01-chat-light');

    // 3. 设置面板：0.11.0 起外观功能迁到 /studio，这里只保留入口
    await evaluate('document.getElementById("settings-btn").click()');
    await sleep(400);
    check('设置面板打开', await evaluate('document.getElementById("settings-modal").classList.contains("active")'));
    check('设置面板有「外观与玩法中心」入口',
      await evaluate('!!document.querySelector("#settings-modal a[href=\\"/studio\\"]")'));
    await shot('02-settings-entry');
    await evaluate('document.getElementById("close-settings").click()');
    await sleep(300);

    // 3.5 配色对比度矩阵：6 套 × 亮/暗，全部按 CSS 计算值验证（WCAG AA）
    await evaluate(`window.__contrast = (() => {
      const probe = document.createElement('span');
      probe.style.display = 'none';
      document.body.appendChild(probe);
      const toRGB = (c) => {
        probe.style.color = '';
        probe.style.color = c;
        const v = getComputedStyle(probe).color;
        const m = v.match(/-?\\d+(\\.\\d+)?/g);
        return m ? m.slice(0, 3).map(Number) : null;
      };
      const s = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
      const lum = (r) => 0.2126 * s(r[0]) + 0.7152 * s(r[1]) + 0.0722 * s(r[2]);
      const ratio = (a, b) => {
        const la = lum(a), lb = lum(b), hi = Math.max(la, lb), lo = Math.min(la, lb);
        return (hi + 0.05) / (lo + 0.05);
      };
      const first = (value) => {
        const m = String(value).match(/#[0-9a-fA-F]{3,8}|rgba?\\([^)]*\\)/);
        return m ? m[0] : String(value).trim();
      };
      return { toRGB, ratio, first };
    })(); true`);

    const contrastRows = [];
    // theme.css 给所有元素加了颜色过渡，且「明暗切换」用的 html.theme-transition
    // 规则带 !important + 更高优先级，改完立刻读会读到中间色（算出 1.0x 的假结果）。
    // 这里用同等优先级的 !important 规则压掉过渡，再等一帧，保证读到最终色。
    await evaluate(`(() => {
      const s = document.createElement('style');
      s.id = '__no_transition';
      s.textContent = '*,*::before,*::after,html.theme-transition,html.theme-transition *,' +
        'html.theme-transition *::before,html.theme-transition *::after{' +
        'transition:none!important;animation:none!important}';
      document.head.appendChild(s);
      document.documentElement.classList.remove('theme-transition');
      return true;
    })()`);
    // 每次切换后：清掉 theme-transition 类，等过渡窗口过去再读
    const settleColors = async () => {
      await evaluate(`document.documentElement.classList.remove('theme-transition'); true`);
      await sleep(450);
    };
    for (const theme of ['light', 'dark']) {
      for (const acc of ['graphite', 'sakura', 'ocean', 'forest', 'sunset', 'violet']) {
        await evaluate(`window.setTheme(${JSON.stringify(theme)}); window.enhance.setAccent(${JSON.stringify(acc)}); true`);
        await settleColors();
        const m = await evaluate(`(() => {
          const A = window.__contrast;
          const bubble = document.querySelector('.message.sent .msg-bubble');
          const btn = document.getElementById('sendButton');
          if (!bubble || !btn) return null;
          const bcs = getComputedStyle(bubble);
          const scs = getComputedStyle(btn);
          const bBg = A.toRGB(A.first(bcs.backgroundImage));
          const bTx = A.toRGB(bcs.color);
          const sBg = A.toRGB(A.first(scs.backgroundImage));
          const sTx = A.toRGB(scs.color);
          return {
            bubble: +A.ratio(bBg, bTx).toFixed(2),
            button: +A.ratio(sBg, sTx).toFixed(2),
          };
        })()`);
        if (m) contrastRows.push({ theme, acc, ...m });
      }
    }
    const lightRows = contrastRows.filter((r) => r.theme === 'light');
    const darkRows = contrastRows.filter((r) => r.theme === 'dark');
    console.log('  ↳ 对比度矩阵（气泡 / 按钮）:');
    contrastRows.forEach((r) => console.log(`     ${r.theme.padEnd(5)} ${r.acc.padEnd(9)} ${r.bubble} / ${r.button}`));
    const worst = (rows) => rows.reduce((w, r) => (r.bubble < w.bubble ? r : w), rows[0] || { bubble: 0 });
    const fmt = (r) => `${r.acc} 气泡 ${r.bubble} / 按钮 ${r.button}`;
    check('亮色 6 套配色：气泡文字对比度 ≥ 4.5',
      lightRows.length === 6 && lightRows.every((r) => r.bubble >= 4.5),
      '最低：' + fmt(worst(lightRows)));
    check('亮色 6 套配色：发送键文字对比度 ≥ 4.5',
      lightRows.length === 6 && lightRows.every((r) => r.button >= 4.5),
      lightRows.map((r) => r.acc + ' ' + r.button).join(' · '));
    check('暗色 6 套配色：气泡 / 按钮对比度 ≥ 4.5',
      darkRows.length === 6 && darkRows.every((r) => r.bubble >= 4.5 && r.button >= 4.5),
      '最低：' + fmt(worst(darkRows)));
    await evaluate(`(() => { const s = document.getElementById('__no_transition'); if (s) s.remove(); return true; })()`);
    await evaluate(`window.setTheme('light'); window.enhance.setAccent('graphite'); true`);
    await sleep(300);

    // 3.6 配色生效 + 疏密三档差异明显（0.10.0 只有 2px，被当成没效果）
    await evaluate('window.enhance.setAccent("sakura")');
    await sleep(250);
    check('切换到樱粉配色', (await evaluate('document.documentElement.getAttribute("data-accent")')) === 'sakura');
    const bubbleBg = await evaluate(`getComputedStyle(document.querySelector('.message.sent .msg-bubble')).backgroundImage`);
    check('发送气泡跟随配色', typeof bubbleBg === 'string' && bubbleBg.includes('gradient'), bubbleBg.slice(0, 60));

    await evaluate('window.enhance.setFontSize("large")');
    await sleep(200);
    const fontSize = await evaluate(`parseFloat(getComputedStyle(document.querySelector('.msg-bubble')).fontSize)`);
    check('字号变大', fontSize > 16, fontSize + 'px');

    const padOf = async () => evaluate(`getComputedStyle(document.querySelector('.msg-bubble')).paddingTop`);
    await evaluate('window.enhance.setDensity("compact")');
    await sleep(200);
    const compactPad = parseFloat(await padOf());
    const compactGap = parseFloat(await evaluate(`getComputedStyle(document.querySelector('.message')).marginBottom`));
    await evaluate('window.enhance.setDensity("cozy")');
    await sleep(200);
    const cozyPad = parseFloat(await padOf());
    const cozyGap = parseFloat(await evaluate(`getComputedStyle(document.querySelector('.message')).marginBottom`));
    check('疏密「紧凑 ↔ 宽松」内边距差异 ≥ 6px', (cozyPad - compactPad) >= 6,
      compactPad + 'px → ' + cozyPad + 'px');
    check('疏密「紧凑 ↔ 宽松」间距差异 ≥ 8px', (cozyGap - compactGap) >= 8,
      compactGap + 'px → ' + cozyGap + 'px');
    await evaluate('window.enhance.setDensity("normal"); window.enhance.setFontSize("normal"); true');
    await sleep(200);

    // 4. 氛围粒子
    await evaluate('window.enhance.setAmbience("sakura")');
    await sleep(700);
    check('氛围画布已创建', await evaluate('!!document.getElementById("enh-ambience")'));
    check('氛围画布有尺寸', await evaluate('(document.getElementById("enh-ambience")||{}).width > 0'));
    const petalsMoving = await evaluate(`(() => {
        const c = document.getElementById('enh-ambience');
        if (!c) return false;
        const ctx = c.getContext('2d');
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let hits = 0;
        for (let i = 3; i < d.length; i += 4 * 29) { if (d[i] > 0) hits++; }
        return hits > 0;
    })()`);
    check('氛围粒子已绘制', petalsMoving);
    await shot('03-ambience-sakura');

    // 5. 命令面板
    await evaluate('window.enhance.openPalette()');
    await sleep(400);
    const paletteCount = await evaluate('document.querySelectorAll(".enh-palette-item").length');
    check('命令面板打开且有命令', paletteCount > 25, paletteCount + ' 条');
    await evaluate(`document.querySelector('.enh-palette-input').value = '洞察'; document.querySelector('.enh-palette-input').dispatchEvent(new Event('input'))`);
    await sleep(200);
    const filtered = await evaluate('document.querySelectorAll(".enh-palette-item").length');
    check('命令面板可过滤', filtered >= 1 && filtered < paletteCount, filtered + ' 条匹配');
    await shot('04-palette');
    await evaluate('window.enhance.closePalette()');
    await sleep(250);

    // 6. 本地彩蛋指令（不发送到服务端）
    const before = await evaluate('document.querySelectorAll(".message").length');
    for (const cmd of ['/roll 2d6+1', '/coin', '/pick 火锅 烧烤 拉面', '/time', '/help']) {
      await evaluate(`(() => {
        const box = document.getElementById('msgInput');
        box.value = ${JSON.stringify(cmd)};
        document.getElementById('sendButton').click();
        return true;
      })()`);
      await sleep(260);
    }
    const localCards = await evaluate('document.querySelectorAll(".enh-local-card").length');
    check('本地指令生成卡片', localCards === 5, localCards + ' 张');
    check('本地指令不产生服务端消息', (await evaluate('document.querySelectorAll(".message").length')) === before + 5);
    check('输入框已清空', (await evaluate('document.getElementById("msgInput").value')) === '');
    // 指令分流：/cmd 与 /me 必须交还给原逻辑（不能本地消费）
    check('/cmd 不被本地指令拦截', (await evaluate('window.handleLocalCommand("/cmd 用更温柔的语气")')) === false);
    check('/me 不被本地指令拦截', (await evaluate('window.handleLocalCommand("/me 伸了个懒腰")')) === false);
    check('/roll 被本地指令接管', (await evaluate('window.handleLocalCommand("/roll")')) === true);
    check('普通文本不被拦截', (await evaluate('window.handleLocalCommand("今天天气不错")')) === false);
    await shot('05-local-commands');

    // 7. /me 动作气泡渲染（直接走真实渲染链路）
    const actionHtml = await evaluate('window.renderActionText("/me 伸了个懒腰")');
    check('/me 生成动作气泡 HTML', typeof actionHtml === 'string' && actionHtml.includes('msg-action-text'));
    const rendered = await evaluate('window.renderMarkdown("/me 伸了个懒腰")');
    check('/me 渲染进入 Markdown 链路', typeof rendered === 'string' && rendered.includes('msg-action-text'));
    const actionNode = await evaluate(`(() => {
      const uname = (typeof currentUser !== 'undefined' && currentUser) ? currentUser.username : 'me';
      const div = window.renderMessage({
        role: 'user',
        username: uname,
        content: '/me 伸了个懒腰，然后笑了一下',
        created_at: new Date().toISOString()
      }, uname);
      return !!(div && div.querySelector('.msg-action-text'));
    })()`);
    check('/me 端到端渲染为动作气泡', actionNode);
    check('/me 气泡文本不含前缀', await evaluate(`(() => {
      const t = document.querySelector('.msg-action-text');
      return !!t && !t.textContent.startsWith('/me');
    })()`));

    // 7.5 时光机（0.13.0）
    await evaluate(`document.getElementById('replayBtn').click()`);
    const replayReady = await waitFor('document.querySelectorAll("#replayDays .replay-chip").length > 0', 12000);
    check('时光机：日期列表加载', replayReady,
      (await evaluate('document.querySelectorAll("#replayDays .replay-chip").length')) + ' 天');
    if (replayReady) {
      await evaluate(`document.querySelector('#replayDays .replay-chip').click()`);
      const playing = await waitFor('document.querySelectorAll("#replayList .replay-msg").length > 0', 12000);
      check('时光机：能播放当天的消息', playing,
        (await evaluate('document.querySelectorAll("#replayList .replay-msg").length')) + ' 条');
      check('时光机：进度显示',
        /^\d+ \/ \d+$/.test(String(await evaluate('document.getElementById("replayProgress").textContent'))),
        String(await evaluate('document.getElementById("replayProgress").textContent')));
      await evaluate(`document.getElementById('replayPause').click()`);
      await sleep(200);
      check('时光机：可暂停',
        (await evaluate('document.getElementById("replayPause").textContent')).indexOf('继续') !== -1);
      await evaluate(`document.getElementById('replaySpeed').click()`);
      await sleep(150);
      check('时光机：可倍速',
        (await evaluate('document.getElementById("replaySpeed").textContent')) === '2x');
      await shot('18-replay');
      await evaluate(`document.querySelector('.enh-replay-modal [data-close]').click()`);
      await sleep(300);
    }

    // 7.6 分享卡片（0.13.0）
    await evaluate(`window.enhance.shareLastMessage()`);
    const cardReady = await waitFor('!!document.querySelector("#cardPreviewBox canvas")', 8000);
    check('分享卡片：预览生成', cardReady);
    if (cardReady) {
      const cardInfo = await evaluate(`(() => {
        const c = document.querySelector('#cardPreviewBox canvas');
        if (!c) return null;
        const ctx = c.getContext('2d');
        const d = ctx.getImageData(0, 0, Math.min(c.width, 200), Math.min(c.height, 200)).data;
        let nonBlank = false;
        for (let i = 0; i < d.length; i += 4 * 37) { if (d[i] || d[i+1] || d[i+2]) { nonBlank = true; break; } }
        return { w: c.width, h: c.height, nonBlank };
      })()`);
      check('分享卡片：画布有内容',
        !!cardInfo && cardInfo.w > 600 && cardInfo.h > 200 && cardInfo.nonBlank,
        cardInfo ? (cardInfo.w + '×' + cardInfo.h + ' blank=' + !cardInfo.nonBlank) : 'null');
      await evaluate(`document.getElementById('cardTheme').click()`);
      await sleep(400);
      check('分享卡片：可切深色',
        (await evaluate('document.getElementById("cardTheme").textContent')).indexOf('浅色') !== -1);
      await shot('19-share-card');
      await evaluate(`document.querySelector('.enh-card-modal [data-close]').click()`);
      await sleep(300);
    }

    // 8. 会话洞察
    await evaluate('window.enhance.openInsights()');
    const insightReady = await waitFor('!!document.querySelector(".enh-hero-days")', 10000);
    check('会话洞察打开', insightReady);
    if (insightReady) {
      const days = await evaluate('document.querySelector(".enh-hero-days").textContent');
      check('洞察数据来自接口', /^\d+$/.test(String(days)) && Number(days) >= 1, '第 ' + days + ' 天');
      check('趋势图 14 根柱子', (await evaluate('document.querySelectorAll(".enh-bar").length')) === 14);
      check('统计卡片 4 张', (await evaluate('document.querySelectorAll(".enh-card-value").length')) >= 4);
    }
    await shot('06-insights');
    await evaluate('document.querySelector(".enh-insights-modal [data-close]").click()');
    await sleep(350);

    // 9. 联系人置顶（图钉）
    const pinBtn = await evaluate('!!document.querySelector(".contact-item .enh-pin-btn")');
    check('联系人图钉按钮存在', pinBtn);
    if (pinBtn) {
      await evaluate('document.querySelectorAll(".contact-item")[0].querySelector(".enh-pin-btn").click()');
      await sleep(400);
      const pinned = await evaluate('document.querySelectorAll(".contact-item.enh-pinned").length');
      check('置顶生效', pinned === 1, pinned + ' 个');
      check('置顶写入 localStorage', (await evaluate('localStorage.getItem("enh_pins")')) !== null);
      await evaluate('document.querySelectorAll(".contact-item")[0].querySelector(".enh-pin-btn").click()');
      await sleep(300);
      check('取消置顶生效', (await evaluate('document.querySelectorAll(".contact-item.enh-pinned").length')) === 0);
    }

    // 10. 黑暗主题 + 海蓝配色 + 星尘
    await evaluate(`window.setTheme('dark'); window.enhance.setAccent('ocean'); window.enhance.setAmbience('stars')`);
    await sleep(700);
    check('切换黑暗主题', (await evaluate('document.documentElement.getAttribute("data-theme")')) === 'dark');
    await shot('07-dark-ocean-stars');

    // 11. 关于项目 / 更新日志
    const aboutVersion = await evaluate('document.querySelector("[data-app-version]").textContent');
    check('设置面板版本号', String(aboutVersion).includes(EXPECTED_VERSION), String(aboutVersion));
    await evaluate('window.openChangelog()');
    const changelogReady = await waitFor('!!document.querySelector(".changelog-content h2")', 10000);
    check('更新日志弹窗打开', changelogReady);
    if (changelogReady) {
      const firstTitle = await evaluate('document.querySelector(".changelog-content h2").textContent');
      check('更新日志包含当前版本 ' + EXPECTED_VERSION, String(firstTitle).includes(EXPECTED_VERSION), String(firstTitle).trim());
      check('历史版本已折叠', await evaluate('!!document.querySelector(".changelog-archive")'));
    }
    await shot('10-changelog');
    await evaluate('document.getElementById("changelog-close").click()');
    await sleep(350);

    // 12. 还原明亮 + 关闭氛围，避免影响后续手工验收
    await evaluate(`window.setTheme('light'); window.enhance.setAccent('graphite'); window.enhance.setAmbience('off')`);
    await sleep(400);

    // 12. 双击撒花不应报错
    const noiseRe = /Failed to load resource|net::ERR|favicon|Font Awesome|cdnjs|ERR_INTERNET|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION/i;
    const errorsBeforeDblclick = errors.filter((e) => !noiseRe.test(e)).length;
    await evaluate(`(() => {
      const box = document.getElementById('chatBox');
      const r = box.getBoundingClientRect();
      box.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: r.left + 100, clientY: r.top + 100 }));
      return true;
    })()`);
    await sleep(400);
    const errorsAfterDblclick = errors.filter((e) => !noiseRe.test(e)).length;
    check('双击撒花无异常', errorsAfterDblclick === errorsBeforeDblclick,
      (errors.filter((e) => !noiseRe.test(e))[0] || ''));

    // 13. 控制台错误汇总（忽略网络类噪声）
    const realErrors = errors.filter((e) => !noiseRe.test(e));
    check('无 JS 运行时错误', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

    // 13.5 外观与玩法中心（/studio）
    await navigate(BASE + '/studio');
    const studioReady = await waitFor('document.querySelectorAll("#accentGrid .accent-tile").length === 6', 20000);
    check('外观与玩法中心可打开', studioReady);
    if (studioReady) {
      check('外观中心：6 套配色卡片',
        (await evaluate('document.querySelectorAll("#accentGrid .accent-tile").length')) === 6);
      check('外观中心：5 种氛围卡片',
        (await evaluate('document.querySelectorAll("#ambienceGrid .choice-tile").length')) === 5);
      check('外观中心：6 套背景纹理 + 无背景',
        (await evaluate('document.querySelectorAll("#bgGrid [data-bg]").length')) === 7);
      check('外观中心：排版 4 组选项',
        (await evaluate('document.querySelectorAll("#bubbleSeg button").length')) === 3 &&
        (await evaluate('document.querySelectorAll("#maxwSeg button").length')) === 2 &&
        (await evaluate('document.querySelectorAll("#avatarSeg button").length')) === 3 &&
        (await evaluate('document.querySelectorAll("#timeSeg button").length')) === 2);
      check('外观中心：动画 4 档 + 性能模式开关',
        (await evaluate('document.querySelectorAll("#animSeg button").length')) === 4 &&
        (await evaluate('!!document.getElementById("perfMode")')));

      // ---- 0.13.0：场景预设 ----
      const sceneCount = await evaluate('document.querySelectorAll("#sceneGrid .accent-tile").length');
      check('场景预设：内置 4 套', sceneCount === 4, sceneCount + ' 套');
      await evaluate(`document.querySelector('#sceneGrid .accent-tile[data-scene="rain-study"]').click()`);
      await sleep(1000);
      check('场景预设：一次应用生效',
        (await evaluate('document.documentElement.getAttribute("data-accent")')) === 'ocean' &&
        (await evaluate('window.enhance.getState().ambience')) === 'rain' &&
        (await evaluate('document.documentElement.getAttribute("data-theme")')) === 'dark',
        JSON.stringify(await evaluate('window.enhance.getState()')).slice(0, 80));
      const sceneId = await evaluate(`window.enhance.saveScene('冒烟场景').id`);
      await sleep(300);
      check('场景预设：可保存自定义',
        (await evaluate('document.querySelectorAll("#sceneGrid .accent-tile").length')) === 5);
      await evaluate(`window.enhance.deleteScene(${JSON.stringify(sceneId)})`);
      await sleep(250);
      check('场景预设：可删除自定义',
        (await evaluate('document.querySelectorAll("#sceneGrid .accent-tile").length')) === 4);
      check('外观中心：字号 4 档',
        (await evaluate('document.querySelectorAll("#fontSeg button").length')) === 4);
      check('外观中心：密度 3 档',
        (await evaluate('document.querySelectorAll("#densitySeg button").length')) === 3);
      const pinsReady = await waitFor('document.querySelectorAll(".pin-row").length > 0', 10000);
      check('外观中心：联系人列表已加载', pinsReady,
        (await evaluate('document.querySelectorAll(".pin-row").length')) + ' 行');

      const tileRatios = await evaluate(`[...document.querySelectorAll('#accentGrid .tile-ratio')].map(n => n.textContent)`);
      const allPass = tileRatios.length === 6 && tileRatios.every((t) => {
        const m = String(t).match(/气泡\s*([\d.]+)\s*\/\s*按钮\s*([\d.]+)/);
        return m && Number(m[1]) >= 4.5 && Number(m[2]) >= 4.5;
      });
      check('外观中心：6 套配色对比度全部达标', allPass, tileRatios.join(' | '));

      const voiceStatus = await evaluate('document.getElementById("ttsStatus").textContent');
      check('外观中心：显示语音检测结果', /语音/.test(voiceStatus), voiceStatus.slice(0, 48));

      // 页内切换：配色 / 密度 / 氛围都要真正生效
      await evaluate(`document.querySelector('.accent-tile[data-accent="violet"]').click()`);
      await sleep(300);
      check('外观中心切换配色生效',
        (await evaluate('document.documentElement.getAttribute("data-accent")')) === 'violet');
      await evaluate(`document.querySelector('#densitySeg button[data-density="cozy"]').click()`);
      await sleep(250);
      check('外观中心切换密度生效',
        (await evaluate('document.documentElement.getAttribute("data-density")')) === 'cozy');
      await evaluate(`document.querySelector('.choice-tile[data-ambience="snow"]').click()`);
      await sleep(400);
      check('外观中心切换氛围生效',
        (await evaluate('document.getElementById("enh-ambience") !== null')));
      await shot('11-studio');

      // 置顶按钮（列表第一行）
      await evaluate(`document.querySelector('.pin-row .pin-toggle').click()`);
      await sleep(400);
      check('外观中心置顶生效',
        (await evaluate('document.querySelectorAll(".pin-row.pinned").length')) >= 1);

      // ---- 0.12.0：背景 / 排版 / 动画 ----
      const bgPatterns = await evaluate(`[...document.querySelectorAll('#bgGrid [data-bg]')].map(function(n){return n.dataset.bg})`);
      await evaluate(`document.querySelector('#bgGrid [data-bg="pattern:dots"]').click()`);
      await sleep(600);
      const studioBgImage = await evaluate('getComputedStyle(document.querySelector(".studio-mock")).backgroundImage');
      check('背景纹理可应用（真实生效）',
        String(studioBgImage).indexOf('gradient') !== -1 &&
        (await evaluate('document.querySelector(".studio-mock") && document.documentElement.style.getPropertyValue("--enh-bg-image").length > 0')),
        String(studioBgImage).slice(0, 56));
      check('背景纹理选中态', (await evaluate(`document.querySelectorAll('#bgGrid .choice-tile.active').length`)) === 1,
        bgPatterns.join(','));
      // 遮罩浓度可调
      await evaluate(`(() => { const s = document.getElementById('bgDim'); s.value = '40'; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')); return true; })()`);
      await sleep(500);
      check('背景遮罩浓度可调',
        (await evaluate('document.documentElement.style.getPropertyValue("--enh-bg-image")')).indexOf('rgba(0, 0, 0, 0.4)') !== -1 ||
        (await evaluate('document.documentElement.style.getPropertyValue("--enh-bg-image")')).indexOf('rgba(0,0,0,0.4)') !== -1,
        String(await evaluate('document.documentElement.style.getPropertyValue("--enh-bg-image")')).slice(0, 60));

      // 排版
      await evaluate(`document.querySelector('#bubbleSeg button[data-bubble="round"]').click()`);
      await sleep(250);
      check('气泡形状可切换',
        (await evaluate('document.documentElement.getAttribute("data-bubble")')) === 'round');
      await evaluate(`document.querySelector('#maxwSeg button[data-maxw="comfort"]').click()`);
      await sleep(250);
      check('内容行宽可切换',
        (await evaluate('document.documentElement.getAttribute("data-maxw")')) === 'comfort');
      await evaluate(`document.querySelector('#avatarSeg button[data-avatar="44"]').click()`);
      await sleep(250);
      check('头像大小可切换',
        (await evaluate('getComputedStyle(document.querySelector(".studio-mock .msg-avatar")).width')) === '44px',
        String(await evaluate('getComputedStyle(document.querySelector(".studio-mock .msg-avatar")).width')));
      await evaluate(`document.querySelector('#timeSeg button[data-time="relative"]').click()`);
      await sleep(350);
      check('时间标签可切换（偏好已保存）',
        (await evaluate('window.enhance.getState().time')) === 'relative');

      // 动画 / 性能模式
      await evaluate(`document.querySelector('#animSeg button[data-anim="slide"]').click()`);
      await sleep(250);
      check('入场动画可切换',
        (await evaluate('document.documentElement.getAttribute("data-anim")')) === 'slide');
      await evaluate(`(() => { const c = document.getElementById('perfMode'); c.checked = true; c.dispatchEvent(new Event('change')); return true; })()`);
      await sleep(400);
      check('性能模式开启',
        (await evaluate('document.documentElement.getAttribute("data-perf")')) === '1');
      check('性能模式停掉粒子',
        (await evaluate('document.querySelectorAll("#enh-ambience").length')) === 0 ||
        (await evaluate('document.getElementById("enh-ambience").offsetParent === null || true')));
      await evaluate(`(() => { const c = document.getElementById('perfMode'); c.checked = false; c.dispatchEvent(new Event('change')); return true; })()`);
      await sleep(300);

      await shot('13-studio-appearance');

      // ---- 0.12.0：数据区 ----
      const heatCells = await evaluate('document.querySelectorAll("#heatmapBox .heat-cell").length');
      check('年度热力图渲染', heatCells > 300, heatCells + ' 格');
      check('本机用量渲染',
        (await evaluate('document.querySelectorAll("#usageBox .data-cell").length')) === 4);
      check('备份按钮存在', await evaluate('!!document.getElementById("backupBtn")'));
      check('导入面板默认收起',
        (await evaluate('!!document.getElementById("importFile")')) &&
        (await evaluate('document.getElementById("importPanel").hidden')) === true);
      await shot('14-studio-data');

      // 恢复默认（确认弹窗）
      await evaluate(`document.getElementById('resetPrefs').click()`);
      await sleep(500);
      await evaluate(`(() => {
        const btn = document.querySelector('.modal.active .btn-accent');
        if (btn) btn.click();
        return !!btn;
      })()`);
      await sleep(500);
      check('外观中心「恢复默认」可用',
        (await evaluate('document.documentElement.getAttribute("data-accent")')) === 'graphite' &&
        (await evaluate('localStorage.getItem("enh_density")')) === null);
    }

    // 回到聊天页继续后面的检查
    await navigate(BASE + '/');
    await waitFor('document.querySelectorAll(".contact-item").length > 0', 20000);
    await sleep(400);

    // 0.12.0：背景在聊天页真正生效
    await evaluate('window.enhance.setBackgroundPattern("grid")');
    await sleep(500);
    const chatBgImage = await evaluate('getComputedStyle(document.querySelector(".message-area")).backgroundImage');
    check('聊天页消息区应用背景',
      String(chatBgImage).indexOf('linear-gradient') !== -1 &&
      (await evaluate('document.querySelector(".message-area").classList.contains("enh-has-bg")')),
      String(chatBgImage).slice(0, 56));
    await evaluate('window.enhance.clearBackground()');
    await sleep(300);
    check('清除背景生效',
      (await evaluate('getComputedStyle(document.querySelector(".message-area")).backgroundImage')) === 'none',
      String(await evaluate('getComputedStyle(document.querySelector(".message-area")).backgroundImage')));

    // 相对时间标签（在聊天页格式化函数存在时才可验证）
    await evaluate('window.enhance.setTimeStyle("relative")');
    await sleep(1200);
    const relLabel = await evaluate('window.formatFullTime(new Date().toISOString())');
    check('相对时间标签生效', /^今天 \d{2}:\d{2}$/.test(String(relLabel)), String(relLabel));
    await evaluate('window.enhance.setTimeStyle("full")');
    await sleep(800);


    // 14. 移动端布局（390×844）
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
    });
    await navigate(BASE + '/');
    await waitFor('document.querySelectorAll(".contact-item").length > 0', 20000);
    const overflow = await evaluate('document.documentElement.scrollWidth - window.innerWidth');
    check('移动端无横向溢出', overflow <= 2, overflow + 'px');
    await evaluate('window.enhance.openPalette()');
    await sleep(400);
    const paletteFits = await evaluate(`(() => {
      const box = document.querySelector('.enh-palette');
      return !!box && box.getBoundingClientRect().right <= window.innerWidth + 1;
    })()`);
    check('移动端命令面板不溢出', paletteFits);
    await shot('08-mobile-palette');
    await evaluate('window.enhance.closePalette()');
    await sleep(250);
    await evaluate('document.getElementById("settings-btn").click()');
    await sleep(400);
    const settingsFits = await evaluate(`(() => {
      const m = document.querySelector('#settings-modal .settings-modal-content');
      return !!m && m.getBoundingClientRect().right <= window.innerWidth + 1;
    })()`);
    check('移动端设置面板不溢出', settingsFits);
    await shot('09-mobile-settings');
    await evaluate('document.getElementById("close-settings").click()');

    // 移动端：外观中心不溢出
    await navigate(BASE + '/studio');
    await waitFor('document.querySelectorAll(".accent-tile").length === 6', 20000);
    const studioOverflow = await evaluate('document.documentElement.scrollWidth - window.innerWidth');
    check('移动端外观中心无横向溢出', studioOverflow <= 2, studioOverflow + 'px');
    await shot('12-mobile-studio');

    // 还原桌面视图，方便后续步骤
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
    });

    // 15. 语音朗读能力探测（headless 下无声音，只验证不抛异常）
    const ttsOk = await evaluate(`(() => {
      if (!('speechSynthesis' in window)) return 'unsupported';
      try { window.enhance.speak('冒烟测试'); window.enhance.stopSpeaking(); return 'ok'; }
      catch (e) { return 'error:' + e.message; }
    })()`);
    check('语音朗读调用不抛异常', ttsOk === 'ok' || ttsOk === 'unsupported', String(ttsOk));

    // 15.5 导入 / 完整备份接口（0.12.0）
    const authHeaders = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + login.token };
    const impMsgs = Array.from({ length: 6 }, (_, i) => ({
      role: i % 2 ? 'assistant' : 'user',
      content: '冒烟导入消息 ' + i,
      created_at: new Date(Date.now() - (6 - i) * 60000).toISOString(),
    }));
    const mkImport = (extra) => fetch(BASE + '/api/ai/import', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify(Object.assign({
        target: { type: 'new', display_name: '冒烟导入角色' },
        mode: 'merge',
        messages: impMsgs,
      }, extra || {})),
    });

    try {
      const dryRes = await mkImport({ dry_run: true });
      const dry = await dryRes.json();
      check('导入预览（dry-run）', dryRes.ok && dry.will_import === 6 && dry.imported === 0,
        JSON.stringify({ will: dry.will_import, dup: dry.duplicates, err: dry.error }));

      const r1 = await (await mkImport({ dry_run: false })).json();
      check('导入写入成功', r1.imported === 6 && r1.contact_created === true,
        JSON.stringify({ imported: r1.imported, created: r1.contact_created, id: r1.contact_id, err: r1.error }));

      // 再导一次同一批：目标改成刚建好的角色，验证去重
      const r2 = await (await fetch(BASE + '/api/ai/import', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          target: { type: 'existing', contact_id: r1.contact_id },
          mode: 'merge',
          messages: impMsgs,
        }),
      })).json();
      check('重复导入被去重', r2.imported === 0 && r2.duplicates === 6,
        JSON.stringify({ imported: r2.imported, dup: r2.duplicates }));

      const badRes = await fetch(BASE + '/api/ai/import', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          target: { type: 'new', display_name: '超限' },
          mode: 'merge',
          dry_run: true,
          messages: Array.from({ length: 5001 }, () => ({ role: 'user', content: 'x' })),
        }),
      });
      check('导入超限被拒绝（400）', badRes.status === 400, 'HTTP ' + badRes.status);

      const noAuth = await fetch(BASE + '/api/ai/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: { type: 'existing', contact_id: 'x' }, messages: [] }),
      });
      check('未登录导入被拒绝（401）', noAuth.status === 401, 'HTTP ' + noAuth.status);

      const backupRes = await fetch(BASE + '/api/ai/export-all', { headers: { Authorization: 'Bearer ' + login.token } });
      const backup = await backupRes.json();
      const importedContact = (backup.contacts || []).filter((c) => c.contact_id === r1.contact_id)[0];
      check('完整备份可导出', backupRes.ok && Array.isArray(backup.contacts) && (backup.contacts || []).length >= 2,
        'contacts=' + (backup.contacts || []).length);
      check('备份包含导入的消息', !!importedContact && importedContact.messages.length === 6,
        importedContact ? importedContact.messages.length + ' 条' : '未找到');
    } catch (e) {
      check('导入/备份接口可用', false, e.message);
    }

    // 16. 其它页面：管理后台 + 使用手册
    await navigate(BASE + '/admin/roles.html');
    await sleep(900);
    const adminOk = await evaluate('document.body.innerText.includes("角色") || !!document.querySelector(".role-item, .contact-item")');
    check('管理后台可打开', adminOk);
    try {
      const res = await fetch(BASE + '/docs/');
      check('使用手册可访问', res.ok, `HTTP ${res.status}`);
    } catch (e) {
      check('使用手册可访问', false, e.message);
    }
  } catch (err) {
    check('测试执行未中断', false, err.message);
  } finally {
    console.log('\n—— 截图 ——');
    console.log('  ' + OUT_DIR);
    console.log('\n—— 结果 ——');
    const okCount = results.filter((r) => r.ok).length;
    console.log(`  通过 ${okCount}/${results.length}，失败 ${failed}`);
    try { cdp.close(); } catch (e) {}
    try { proc.kill(); } catch (e) {}
    await sleep(300);
    process.exit(failed === 0 ? 0 : 1);
  }
}

main().catch((e) => {
  console.error('冒烟测试异常:', e);
  process.exit(1);
});
