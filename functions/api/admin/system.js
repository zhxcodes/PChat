// functions/api/admin/system.js
// GET /api/admin/system —— 系统初始化状态（只返回布尔值，绝不返回密钥内容）
// 供 admin.html 的「系统初始化」卡片展示：主密钥 / 管理员环境变量 / 系统 Key / 功能开关。
//
// GET /api/admin/system?probe=1 —— 额外执行「运行时探测」：
//   1) bindings：逐个探测 D1 / KV×2 / Vectorize / Workers AI / Analytics Engine 的
//      绑定与可用性（KV 用临时测试键写入→读取→删除，Vectorize 用 describe，
//      Workers AI 用一次嵌入调用验证，Analytics Engine 只验证绑定（只写不读））；
//   2) features：全部功能开关的开 / 关 + 运行时就绪度（例如开了人机验证但没配密钥 → 不可用）。
//   探测耗时数百毫秒（含一次嵌入调用），所以仅在显式请求 probe=1 时执行，页面首屏仍走快速接口。
// 权限：/api/admin/* 由中间件强制要求管理员，这里再做一次防御性校验。

import {
  json,
  getAppSettings,
  isSettingEnabled,
  hasSecretMasterKey,
  getTurnstileState,
  requireAdminRole,
  EMBED_MODEL,
} from '../../_lib.js';

export async function onRequestGet({ env, data, request }) {
  const denied = requireAdminRole(data);
  if (denied) return denied;

  const settings = await getAppSettings(env);
  const retention = Number(settings.login_log_retention_days);
  // 第 9 项：Turnstile 状态（只返回布尔值 / 开关，绝不返回密钥内容）
  const turnstile = await getTurnstileState(env, settings);

  const payload = {
    secret_master_key_configured: hasSecretMasterKey(env),
    admin_env_configured: !!(env.ADMIN_USERNAME && env.ADMIN_PASSWORD),
    system_api_key_configured: !!env.DEEPSEEK_API_KEY,
    user_api_key_enabled: isSettingEnabled(settings, 'user_api_key_enabled'),
    system_api_key_enabled: isSettingEnabled(settings, 'system_api_key_enabled'),
    allow_register: isSettingEnabled(settings, 'allow_register'),
    invite_required: isSettingEnabled(settings, 'invite_required'),
    allowed_origins_configured: !!(env.ALLOWED_ORIGINS && String(env.ALLOWED_ORIGINS).trim()),
    login_log_retention_days: Number.isFinite(retention) && retention > 0 ? Math.floor(retention) : 30,
    turnstile_site_key_configured: !!turnstile.siteKey,
    turnstile_secret_configured: turnstile.secretConfigured,
    turnstile_keys_configured: turnstile.keysConfigured,
    turnstile_enabled: turnstile.enabled,
    turnstile_active: turnstile.active,
  };

  // ?probe=1：运行时探测（绑定 + 开关就绪度）。探测失败不影响基础状态返回。
  const url = new URL(request.url);
  if (url.searchParams.get('probe') === '1') {
    const [bindings, features] = await Promise.all([
      probeBindings(env),
      probeFeatures(env, settings, turnstile),
    ]);
    payload.bindings = bindings;
    payload.features = features;
    payload.probe_at = new Date().toISOString();
  }

  return json(payload);
}

// ---------- 运行时绑定探测 ----------
// 探测结果：{ bound, ok, optional, detail }
//   bound = wrangler.toml 里是否绑定了该资源；ok = 运行时是否真的可用；
//   optional = 缺了它站点是否仍可降级运行（KV/D1 必需，其余可降级）。

async function probeD1(env) {
  const bound = !!(env.DB && typeof env.DB.prepare === 'function');
  if (!bound) {
    return { bound: false, ok: false, optional: false, detail: '未绑定 D1（wrangler.toml 需要 [[d1_databases]] binding = "DB"），站点无法工作' };
  }
  try {
    await env.DB.prepare('SELECT 1 AS ok').first();
    return { bound: true, ok: true, optional: false, detail: '查询正常' };
  } catch (e) {
    return { bound: true, ok: false, optional: false, detail: '查询失败：' + (e.message || e) };
  }
}

async function probeKV(env, binding) {
  const kv = env[binding];
  const bound = !!(kv && typeof kv.get === 'function' && typeof kv.put === 'function');
  if (!bound) {
    return { bound: false, ok: false, optional: false, detail: '未绑定 KV 命名空间 ' + binding + '（聊天热缓存 / 提示词将不可用）' };
  }
  const key = '__diag__' + Date.now().toString(36);
  try {
    await kv.put(key, 'ok', { expirationTtl: 60 });
    const v = await kv.get(key);
    try { await kv.delete(key); } catch (e) { /* 清理失败不影响判定 */ }
    if (v !== 'ok') {
      return { bound: true, ok: false, optional: false, detail: '写入后读取不到值（终态一致性异常）' };
    }
    return { bound: true, ok: true, optional: false, detail: '写入 → 读取 → 删除正常（测试键已清理）' };
  } catch (e) {
    return { bound: true, ok: false, optional: false, detail: '读写失败：' + (e.message || e) };
  }
}

async function probeVectorize(env) {
  const bound = !!(env.VECTORIZE && typeof env.VECTORIZE.query === 'function');
  if (!bound) {
    return {
      bound: false, ok: false, optional: true,
      detail: '未绑定 Vectorize：语义检索回退「最近 N 条」，相似记忆干扰抑制自动跳过（不影响其余功能）',
    };
  }
  try {
    // describe 是最便宜的探测：不产生向量计算，还能顺带报告维度与向量数
    if (typeof env.VECTORIZE.describe === 'function') {
      const info = await env.VECTORIZE.describe();
      const dims = info && (info.dimensions ?? (info.config && info.config.dimensions));
      const count = info && (info.vectorCount ?? (info.config && info.config.vectorCount));
      const parts = [];
      if (Number.isFinite(dims)) parts.push(dims + ' 维');
      if (Number.isFinite(count)) parts.push('已存 ' + count + ' 条向量');
      return { bound: true, ok: true, optional: true, detail: '索引可访问' + (parts.length ? '（' + parts.join(' · ') + '）' : '') };
    }
    // describe 不可用时退化为一次 512 维零向量查询（bge-small-zh-v1.5 = 512 维，只读）
    const res = await env.VECTORIZE.query(new Array(512).fill(0), { topK: 1 });
    return { bound: true, ok: true, optional: true, detail: '查询正常（返回 ' + ((res && res.matches) || []).length + ' 条匹配）' };
  } catch (e) {
    return { bound: true, ok: false, optional: true, detail: '探测失败：' + (e.message || e) };
  }
}

async function probeWorkersAI(env) {
  const bound = !!(env.AI && typeof env.AI.run === 'function');
  if (!bound) {
    return {
      bound: false, ok: false, optional: true,
      detail: '未绑定 Workers AI：角色心情标签会静默降级为默认值，记忆嵌入不可用（语义检索 / 干扰抑制跳过）',
    };
  }
  try {
    const out = await env.AI.run(EMBED_MODEL, { text: ['诊断测试'] });
    const vec = out && Array.isArray(out.data) && out.data[0];
    return {
      bound: true, ok: true, optional: true,
      detail: '嵌入模型可用（' + (Array.isArray(vec) ? vec.length + ' 维' : '已返回结果') + '）',
    };
  } catch (e) {
    return { bound: true, ok: false, optional: true, detail: '调用失败：' + (e.message || e) };
  }
}

function probeAnalytics(env) {
  const bound = !!(env.AE && typeof env.AE.writeDataPoint === 'function');
  if (!bound) {
    return {
      bound: false, ok: false, optional: true,
      detail: '未绑定 Analytics Engine：性能 / 用量埋点会被跳过（不影响业务功能）',
    };
  }
  // Analytics Engine 从 Worker 侧只能写不能读，绑定存在即可视为可用
  return { bound: true, ok: true, optional: true, detail: '绑定可用（埋点只写不读）' };
}

async function probeBindings(env) {
  const [d1, kv_chat_history, kv_prompts, vectorize, workers_ai, analytics_engine] = await Promise.all([
    probeD1(env),
    probeKV(env, 'CHAT_HISTORY'),
    probeKV(env, 'PROMPTS_KV'),
    probeVectorize(env),
    probeWorkersAI(env),
    Promise.resolve(probeAnalytics(env)),
  ]);
  return { d1, kv_chat_history, kv_prompts, vectorize, workers_ai, analytics_engine };
}

// ---------- 功能开关就绪度 ----------
// 每行：{ key, enabled, ready, note }（中文名 / 描述由前端 SETTING_LABELS 提供）

async function countValidInvites(env) {
  try {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM invite_codes WHERE used_by IS NULL AND (expires_at IS NULL OR expires_at > datetime('now'))"
    ).first();
    return Number(row && row.n) || 0;
  } catch (e) {
    return -1; // 查询失败时不计入判定
  }
}

async function probeFeatures(env, settings, turnstile) {
  const d1 = await probeD1(env);
  const d1Ok = d1.ok;
  const masterOk = hasSecretMasterKey(env);
  const systemKeyOk = !!env.DEEPSEEK_API_KEY;
  const memoryOn = isSettingEnabled(settings, 'memory_enabled');
  const registerOn = isSettingEnabled(settings, 'allow_register');
  const inviteOn = isSettingEnabled(settings, 'invite_required');

  const rows = [
    {
      key: 'allow_register', enabled: registerOn, ready: true,
      note: '关闭时注册接口直接返回 403，站点为私有',
    },
    {
      key: 'invite_required', enabled: inviteOn, ready: true, note: '',
    },
    {
      key: 'turnstile_enabled',
      enabled: isSettingEnabled(settings, 'turnstile_enabled'),
      ready: turnstile.keysConfigured,
      note: turnstile.active
        ? '密钥齐备，验证已实际生效'
        : (turnstile.keysConfigured ? '密钥齐备，开关打开后生效' : '缺少 TURNSTILE_SITE_KEY / TURNSTILE_SECRET，开了也不生效'),
    },
    {
      key: 'user_api_key_enabled',
      enabled: isSettingEnabled(settings, 'user_api_key_enabled'),
      ready: masterOk,
      note: masterOk ? '用户 Key 加密保存依赖主密钥，主密钥已配置' : '主密钥 SECRET_MASTER_KEY 未配置：用户保存 Key 会失败',
    },
    {
      key: 'system_api_key_enabled',
      enabled: isSettingEnabled(settings, 'system_api_key_enabled'),
      ready: systemKeyOk,
      note: systemKeyOk
        ? '系统 Key 已配置（含每分钟限流）；管理员不受该开关限制，始终可用系统 Key'
        : 'env.DEEPSEEK_API_KEY 未配置：关闭后普通用户只能依赖自备 Key',
    },
    {
      key: 'memory_enabled', enabled: memoryOn, ready: d1Ok,
      note: d1Ok ? '记忆查看 / 编辑 / 注入的总闸' : 'D1 不可用，记忆功能无法工作',
    },
    {
      key: 'memory_extract_enabled',
      enabled: isSettingEnabled(settings, 'memory_extract_enabled'),
      ready: memoryOn && d1Ok,
      note: memoryOn
        ? '依赖聊天模型提炼（系统 Key 或用户自备 Key）；未绑定向量时干扰抑制自动跳过、检索回退最近 N 条'
        : '需先打开「记忆功能总开关」',
    },
    { key: 'favorites_enabled', enabled: isSettingEnabled(settings, 'favorites_enabled'), ready: d1Ok, note: '' },
    { key: 'reactions_enabled', enabled: isSettingEnabled(settings, 'reactions_enabled'), ready: d1Ok, note: '' },
    { key: 'commitments_enabled', enabled: isSettingEnabled(settings, 'commitments_enabled'), ready: d1Ok, note: '' },
    { key: 'insights_enabled', enabled: isSettingEnabled(settings, 'insights_enabled'), ready: d1Ok, note: '' },
    { key: 'stats_enabled', enabled: isSettingEnabled(settings, 'stats_enabled'), ready: d1Ok, note: '' },
    { key: 'replay_enabled', enabled: isSettingEnabled(settings, 'replay_enabled'), ready: d1Ok, note: '' },
    { key: 'search_enabled', enabled: isSettingEnabled(settings, 'search_enabled'), ready: d1Ok, note: '' },
    { key: 'export_enabled', enabled: isSettingEnabled(settings, 'export_enabled'), ready: d1Ok, note: '' },
    { key: 'import_enabled', enabled: isSettingEnabled(settings, 'import_enabled'), ready: d1Ok, note: '' },
  ];

  // 开放注册 + 必须邀请码，但一张有效邀请码都没有 → 新用户永远进不来，单独提示
  if (registerOn && inviteOn) {
    const n = await countValidInvites(env);
    const row = rows.find((r) => r.key === 'invite_required');
    if (n === 0) {
      row.ready = false;
      row.note = '开放注册 + 需要邀请码，但当前没有未使用且未过期的邀请码，新用户将无法注册';
    } else if (n > 0) {
      row.ready = true;
      row.note = '当前有 ' + n + ' 张有效邀请码（未使用且未过期）';
    } else {
      row.note = '邀请码数量查询失败，请到「邀请码管理」确认';
    }
  }

  return rows;
}
