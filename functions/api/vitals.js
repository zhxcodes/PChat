// functions/api/vitals.js
// POST /api/vitals —— 前端核心性能指标上报（1.1.0）
// ------------------------------------------------------------
// 来自 static/js/vitals.js 的 sendBeacon 采集：TTFB / FCP / LCP / CLS / INP。
// 设计取舍：
//   - 公共接口（在 PUBLIC_PATHS 里）：登录页还没登录也要能报，否则拿不到冷启动数据；
//   - 只接收「白名单指标名 + 有限范围的数字 + 固定枚举的页面分类」，
//     不接收 URL / 用户标识 / 任何自由文本，规避隐私与注入面；
//   - 写 Analytics Engine（writeEvent，blobs[0]=vital、detail='指标|页面'、doubles[0]=值），
//     不落 D1，不影响业务库容量。
// 导出 sanitizeVitals 供单测直接覆盖。

import { json, writeEvent, getClientIp, rateLimitHit } from '../_lib.js';

const METRIC_KEYS = ['ttfb', 'fcp', 'lcp', 'inp', 'cls', 'load'];
const MAX_MS = 600000;       // 毫秒类指标上限（10 分钟），超出视为脏数据丢弃
const MAX_CLS = 100;         // CLS 上限（正常远小于 1，100 已是纯脏数据）
const PAGE_RE = /^[a-z0-9_-]{1,24}$/;
const MAX_BODY_BYTES = 2048;       // 请求体上限（P1-2）：正常上报只含 6 个数字 + 枚举，远小于 2KB
const REPORT_RATE_MAX = 30;        // 单 IP 每分钟最多上报次数（P1-2）
const REPORT_RATE_WINDOW_MS = 60 * 1000;

// 把任意请求体收敛成 { page, metrics }；没有任何合法指标时返回 null
export function sanitizeVitals(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;

  let page = 'other';
  if (typeof payload.page === 'string' && PAGE_RE.test(payload.page)) page = payload.page;

  const metrics = {};
  const raw = (payload.metrics && typeof payload.metrics === 'object' && !Array.isArray(payload.metrics))
    ? payload.metrics : {};
  for (const key of METRIC_KEYS) {
    const v = Number(raw[key]);
    if (!Number.isFinite(v) || v < 0) continue;
    const cap = key === 'cls' ? MAX_CLS : MAX_MS;
    if (v > cap) continue;
    // 毫秒取整；CLS 保留 3 位小数（评分要求精度）
    metrics[key] = key === 'cls' ? Math.round(v * 1000) / 1000 : Math.round(v);
  }

  if (Object.keys(metrics).length === 0) return null;
  return { page, metrics };
}

export async function onRequestPost({ request, env }) {
  // 公开接口的体积上限（P1-2）：先看 Content-Length 粗判，再对实际读取的字节数精确拦截
  const declaredLen = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declaredLen) && declaredLen > MAX_BODY_BYTES) {
    return json({ error: '请求体过大' }, 413);
  }
  let raw;
  try {
    raw = await request.text();
  } catch (e) {
    return json({ error: '读取请求体失败' }, 400);
  }
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
    return json({ error: '请求体过大' }, 413);
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch (e) {
    return json({ error: '请求体不是有效的 JSON' }, 400);
  }

  const data = sanitizeVitals(body);
  if (!data) return json({ error: '无效的性能数据' }, 400);

  // 单 IP 频率限制（P1-2）：防止公开端点被刷量污染 Analytics Engine 监控数据。
  // 复用 D1 原子限流（表未迁移时自动退回 KV）；取不到 IP（本地/测试）时跳过，避免共享桶误伤。
  const ip = getClientIp(request, env) || String(request.headers.get('cf-ray') || '').split('-')[0].trim();
  if (ip) {
    const rl = await rateLimitHit(env, `vitals_${ip}`, REPORT_RATE_MAX, REPORT_RATE_WINDOW_MS);
    if (rl.limited) {
      return json(
        { error: '上报过于频繁，请稍后再试' },
        429,
        { 'Retry-After': String(rl.retryAfter || 60) }
      );
    }
  }

  for (const [metric, value] of Object.entries(data.metrics)) {
    writeEvent(env, {
      index: 'pchat_vitals',
      type: 'vital',
      detail: `${metric}|${data.page}`,
      value,
    });
  }
  return json({ ok: true });
}
