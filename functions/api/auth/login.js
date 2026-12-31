// functions/api/auth/login.js
// ============================================================
// 登录（多用户安全架构 Phase 2）
// ------------------------------------------------------------
// - 环境变量管理员：username === env.ADMIN_USERNAME 时只认 env.ADMIN_PASSWORD
//   （明文比对，恒定时间实现，不走密码哈希）；首次登录自动建号：
//   password_hash = 'ENV_ADMIN_PROTECTED'、role = 'admin'。
//   同名账号只有已带受管占位哈希时才可修正为管理员；普通账号占用该名字会拒绝登录，
//   不会覆盖密码或静默提权。
// - 普通用户：PBKDF2 校验（旧无盐 SHA-256 登录后自动升级）；
//   命中 'ENV_ADMIN_PROTECTED' 占位账号一律拒绝，账号 status != 'active' 拒绝。
// - 暴力破解防护（双层，优先 D1 原子计数；旧库回退 KV 近似计数，存储异常时拒绝）：
//   1) IP 维度：同一 IP 15 分钟内最多 10 次；
//   2) 账号维度：同一 username 15 分钟内连续失败 5 次即锁定（返回 429），
//      成功登录后清空该账号计数，防止攻击者用代理池绕过 IP 限流。
// - 登录审计：成功 / 失败 / 拦截写入 login_logs（表缺失或写入失败时静默降级）。
// ============================================================

import {
  json,
  createPBKDF2Hash,
  verifyPassword,
  verifyTurnstile,
  getTurnstileState,
  writeEvent,
  getClientIp,
  logLoginAttempt,
  constantTimeEqual,
  rateLimitHit,
  rateLimitPeek,
  rateLimitReset,
  ENV_ADMIN_PROTECTED_HASH,
} from '../../_lib.js';

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 分钟
const RATE_LIMIT_MAX = 10;                   // 单 IP 最大尝试次数
const USER_FAIL_WINDOW_MS = 15 * 60 * 1000;  // 单账号失败统计窗口：15 分钟
const USER_FAIL_MAX = 5;                     // 单账号窗口内最大失败次数
const PASSWORD_MAX = 128;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 会话 7 天

// 登录限流维度键（安全修复 P1-4）。
// 关键点：没有真实 IP 时**绝不使用共享键**（旧实现会共用 rl_login_unknown，
// 让所有匿名来源互相锁死）。优先 CF-Connecting-IP，其次按 cf-ray 区分，两者都没有就拒绝。
function loginIpBucket(request, env) {
  const ip = getClientIp(request, env);
  if (ip) return `login_ip_${ip}`;
  const ray = String(request.headers.get('cf-ray') || '').trim();
  if (ray) return `login_ray_${ray.split('-')[0].slice(0, 40)}`;
  return '';
}

// 账号维度键（去首尾空白 + 小写，避免 "Admin" / "admin " 各占一个计数器绕过限制）
function userFailBucket(username) {
  const norm = String(username == null ? '' : username).trim().toLowerCase().slice(0, 100);
  return `login_user_${norm}`;
}

// ---------- 登录审计（旁路能力，失败不影响登录） ----------
async function logLogin(env, request, entry) {
  await logLoginAttempt(env, {
    userId: entry && entry.userId,
    status: entry && entry.status,
    reason: entry && entry.reason,
    ip: getClientIp(request, env),
    userAgent: request.headers.get('User-Agent') || '',
  });
}

// 环境变量管理员用户名（去首尾空白；未配置时为空串）
function envAdminUsername(env) {
  return (env && env.ADMIN_USERNAME) ? String(env.ADMIN_USERNAME).trim() : '';
}

// 环境变量管理员是否已完整配置（用户名或密码缺一不可）
function envAdminConfigured(env) {
  return !!envAdminUsername(env) && !!(env && env.ADMIN_PASSWORD);
}

// 确保环境变量管理员在 users 表中有对应账号（role = admin、状态正常、密码哈希为占位值）。
// 安全修复（P1-1）：已存在同名账号时**不再静默认领并提权**。
// 只有当该账号确实由本机制创建（password_hash 为 ENV_ADMIN_PROTECTED_HASH 占位值）时，
// 才把它修正为 role=admin / status=active；否则说明该名字先被普通用户注册/改名占用，
// 直接报错拒绝登录，交由运维人工处理，避免「抢注管理员用户名即提权」。
class EnvAdminConflictError extends Error {
  constructor(message) {
    super(message);
    this.code = 'ENV_ADMIN_CONFLICT';
  }
}

async function ensureEnvAdminUser(env, username) {
  const selectSql = 'SELECT id, username, avatar, role, status, password_hash FROM users WHERE username = ?';
  const existing = await env.DB.prepare(selectSql).bind(username).first();

  if (existing) {
    if (existing.password_hash !== ENV_ADMIN_PROTECTED_HASH) {
      // 该账号是普通用户自己注册/改名得到的，绝不覆盖其密码、绝不提权
      console.error(`🚨 环境变量管理员用户名 ${username} 已被 uid=${existing.id} 的非受管账号占用，拒绝登录`);
      throw new EnvAdminConflictError(
        '管理员账号被非受管账号占用，请运维处理（改 ADMIN_USERNAME 或手动清理该账号）'
      );
    }
    if (existing.role !== 'admin' || existing.status !== 'active') {
      await env.DB.prepare(
        "UPDATE users SET role = 'admin', status = 'active' WHERE id = ?"
      ).bind(existing.id).run();
    }
    return {
      id: existing.id,
      username: existing.username,
      avatar: existing.avatar,
      role: 'admin',
      status: 'active',
    };
  }

  try {
    const ins = await env.DB.prepare(
      "INSERT INTO users (username, password_hash, role, status) VALUES (?, ?, 'admin', 'active')"
    ).bind(username, ENV_ADMIN_PROTECTED_HASH).run();
    return {
      id: ins && ins.meta ? ins.meta.last_row_id : null,
      username,
      avatar: null,
      role: 'admin',
      status: 'active',
    };
  } catch (e) {
    // 并发首登：另一个请求已经插入成功 → 重新读取
    const row = await env.DB.prepare(selectSql).bind(username).first();
    if (row) return row;
    throw e;
  }
}

// 生成新会话（沿用原逻辑：同一用户只保留一个有效 token）
async function createSession(env, userId) {
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();
  const token = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS)
    .toISOString().replace('T', ' ').slice(0, 19);
  await env.DB.prepare(
    'INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)'
  ).bind(token, userId, expiresAt).run();
  return token;
}

// 记一次失败：账号维度只在失败时计数（IP 维度在入口处已按每次尝试计数）
async function noteLoginFailure(env, failBucket) {
  await rateLimitHit(env, failBucket, USER_FAIL_MAX, USER_FAIL_WINDOW_MS);
}

// 登录成功（或密码正确但账号被停用）时清零两个维度，避免误伤正常用户
async function clearLoginCounters(env, ipBucket, failBucket) {
  await rateLimitReset(env, failBucket);
  await rateLimitReset(env, ipBucket);
}

export async function onRequestPost({ request, env }) {
  try {
    // ---------- IP 维度限流（D1 原子计数，安全修复 P1-4） ----------
    const ipBucket = loginIpBucket(request, env);
    if (!ipBucket) {
      // 既没有 CF-Connecting-IP 也没有 cf-ray：无法区分来源，拒绝而不是共用「unknown」键
      return json({ error: '无法识别请求来源' }, 400);
    }
    const ipRate = await rateLimitHit(env, ipBucket, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS);
    if (ipRate.limited) {
      return json(
        { error: '尝试过于频繁，请 15 分钟后再试' },
        429,
        { 'Retry-After': String(ipRate.retryAfter) }
      );
    }

    let username, password, turnstileToken;
    try {
      const body = await request.json();
      username = body.username;
      password = body.password;
      turnstileToken = typeof body.turnstile_token === 'string' ? body.turnstile_token : '';
    } catch (e) {
      return json({ error: '请求体不是有效的 JSON' }, 400);
    }

    if (!username || !password) {
      return json({ error: '请输入用户名和密码' }, 400);
    }
    if (String(username).length > 100 || String(password).length > PASSWORD_MAX) {
      return json({ error: '用户名或密码格式不正确' }, 400);
    }

    // ---------- 账号维度锁定检查（先于 Turnstile / 密码哈希，避免为已锁账号继续消耗算力） ----------
    const failBucket = userFailBucket(username);
    const failPeek = await rateLimitPeek(env, failBucket, USER_FAIL_WINDOW_MS);
    if (failPeek.count >= USER_FAIL_MAX) {
      await logLogin(env, request, { status: 'blocked', reason: 'user_rate_limited' });
      return json(
        { error: '该账号尝试过于频繁，请稍后再试' },
        429,
        { 'Retry-After': String(Math.ceil(USER_FAIL_WINDOW_MS / 1000)) }
      );
    }

    // Turnstile 人机验证（第 9 项）：TURNSTILE_SITE_KEY + TURNSTILE_SECRET 都配置，
    // 且管理页「功能开关」里的人机验证开关打开时才校验；否则自动跳过（保持可用）。
    const turnstile = await getTurnstileState(env);
    if (turnstile.active) {
      const tv = await verifyTurnstile(env, turnstileToken, getClientIp(request, env));
      if (!tv.ok) return json({ error: tv.error || '人机验证失败' }, 403);
    }

    // ---------- 环境变量管理员：只认 ADMIN_PASSWORD，不查哈希 ----------
    const adminUsername = envAdminUsername(env);
    if (envAdminConfigured(env) && String(username) === adminUsername) {
      if (!constantTimeEqual(String(password), String(env.ADMIN_PASSWORD))) {
        await noteLoginFailure(env, failBucket);
        await logLogin(env, request, { status: 'failed', reason: 'bad_admin_password' });
        return json({ error: '用户名或密码错误' }, 401);
      }

      const user = await ensureEnvAdminUser(env, adminUsername);
      if (!user || !user.id) {
        throw new Error('环境变量管理员账号创建失败（users.id 缺失）');
      }

      await clearLoginCounters(env, ipBucket, failBucket);
      const token = await createSession(env, user.id);
      await logLogin(env, request, { userId: user.id, status: 'success', reason: 'env_admin' });
      writeEvent(env, { type: 'login', userId: user.id, detail: user.username, value: 1 });

      return json({
        success: true,
        user: { id: user.id, username: user.username, avatar: user.avatar || null, role: 'admin' },
        token,
      });
    }

    // ---------- 普通用户 ----------
    const user = await env.DB.prepare(
      'SELECT id, username, avatar, password_hash, role, status FROM users WHERE username = ?'
    ).bind(username).first();

    if (!user) {
      await noteLoginFailure(env, failBucket);
      await logLogin(env, request, { status: 'failed', reason: 'user_not_found' });
      return json({ error: '用户名或密码错误' }, 401);
    }

    // 环境变量管理员的占位账号：永远不接受密码登录（即使有人猜中占位字符串）
    if (user.password_hash === ENV_ADMIN_PROTECTED_HASH) {
      await noteLoginFailure(env, failBucket);
      await logLogin(env, request, { userId: user.id, status: 'failed', reason: 'env_admin_protected' });
      return json({ error: '用户名或密码错误' }, 401);
    }

    const { valid, needsUpgrade } = await verifyPassword(password, user.password_hash);
    if (!valid) {
      await noteLoginFailure(env, failBucket);
      await logLogin(env, request, { userId: user.id, status: 'failed', reason: 'bad_password' });
      return json({ error: '用户名或密码错误' }, 401);
    }

    // 密码正确后才告知「已停用」，避免未认证请求被用来枚举账号状态
    if (user.status !== 'active') {
      await clearLoginCounters(env, ipBucket, failBucket);
      await logLogin(env, request, {
        userId: user.id,
        status: 'blocked',
        reason: `account_${String(user.status || 'unknown').slice(0, 32)}`,
      });
      return json({ error: '账号已被停用，请联系管理员' }, 403);
    }

    // 旧哈希 → 自动升级为 PBKDF2
    if (needsUpgrade) {
      try {
        const newHash = await createPBKDF2Hash(password);
        await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
          .bind(newHash, user.id).run();
      } catch (e) {
        console.error('密码哈希升级失败（不影响登录）:', e.message);
      }
    }

    await clearLoginCounters(env, ipBucket, failBucket);
    const token = await createSession(env, user.id);
    await logLogin(env, request, { userId: user.id, status: 'success', reason: '' });
    writeEvent(env, { type: 'login', userId: user.id, detail: user.username, value: 1 });

    return json({
      success: true,
      user: {
        id: user.id,
        username: user.username,
        avatar: user.avatar,
        role: user.role === 'admin' ? 'admin' : 'user',
      },
      token,
    });
  } catch (err) {
    if (err && err.code === 'ENV_ADMIN_CONFLICT') {
      await logLogin(env, request, { status: 'blocked', reason: 'env_admin_conflict' });
      return json({ error: err.message }, 500);
    }
    console.error('登录错误:', err);
    return json({ error: '服务器错误，请稍后重试' }, 500);
  }
}
