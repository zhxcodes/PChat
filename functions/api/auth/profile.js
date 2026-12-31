// functions/api/auth/profile.js
// PUT /api/auth/profile  { current_password, username?, password?, avatar? }
// 修改当前用户的名称 / 密码 / 头像（头像支持 images/xxx.png 等路径）。
// 认证由 /api/_middleware.js 统一处理（data.userId）。

import { json, getUserId, createPBKDF2Hash, verifyPassword, constantTimeEqual, ENV_ADMIN_PROTECTED_HASH, LIMITS } from '../../_lib.js';

export async function onRequestPut({ request, env, data }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ error: '请求体不是有效的 JSON' }, 400);
  }

  const { current_password, username, password, avatar } = body;

  // 任何修改都需要验证当前密码
  if (!current_password || String(current_password).length > 128) {
    return json({ error: '请输入当前密码' }, 400);
  }

  const user = await env.DB.prepare(
    'SELECT id, username, password_hash, avatar FROM users WHERE id = ?'
  ).bind(userId).first();
  if (!user) return json({ error: '用户不存在' }, 401);

  // F-07：环境变量管理员账号（占位哈希）的登录密码来自 env.ADMIN_PASSWORD，
  // 不能拿占位哈希做 PBKDF2 校验（否则任何修改资料/头像都会被「当前密码错误」拒绝）。
  const isEnvAdmin = user.password_hash === ENV_ADMIN_PROTECTED_HASH;
  let valid = false;
  if (isEnvAdmin) {
    const adminPassword = (env && env.ADMIN_PASSWORD) ? String(env.ADMIN_PASSWORD) : '';
    valid = !!adminPassword && constantTimeEqual(String(current_password), adminPassword);
  } else {
    ({ valid } = await verifyPassword(String(current_password), user.password_hash));
  }
  if (!valid) return json({ error: '当前密码错误' }, 401);

  const updates = [];
  const values = [];

  if (username !== undefined && username !== user.username) {
    if (isEnvAdmin) {
      return json({ error: '环境变量管理员账号的用户名由 ADMIN_USERNAME 管理，不能在此修改' }, 400);
    }
    const name = String(username).trim();
    if (!name || name.length > LIMITS.display_name) {
      return json({ error: '用户名不合法' }, 400);
    }
    // 安全修复（P1-1）：禁止改名成环境变量管理员名（忽略大小写）。
    // 否则普通用户抢注该名字后，下次 ADMIN_USERNAME 登录时其账号会被认领并提权为 admin。
    const adminName = (env && env.ADMIN_USERNAME) ? String(env.ADMIN_USERNAME).trim() : '';
    if (adminName && name.toLowerCase() === adminName.toLowerCase()) {
      return json({ error: '该用户名不可用' }, 400);
    }
    const dup = await env.DB.prepare(
      'SELECT id FROM users WHERE username = ? AND id != ?'
    ).bind(name, userId).first();
    if (dup) return json({ error: '用户名已被占用' }, 400);
    updates.push('username = ?');
    values.push(name);
  }

  if (password !== undefined && String(password).length > 0) {
    if (isEnvAdmin) {
      return json({ error: '环境变量管理员密码由 ADMIN_PASSWORD 管理，不能在此修改' }, 400);
    }
    const pwd = String(password);
    // F-07：与注册接口统一为 8~128（原实现注册 8 位、资料修改 6 位，两处规则不一致）
    if (pwd.length < 8 || pwd.length > 128) {
      return json({ error: '新密码长度需在 8~128 之间' }, 400);
    }
    updates.push('password_hash = ?');
    values.push(await createPBKDF2Hash(pwd));
  }

  if (avatar !== undefined) {
    const av = String(avatar).trim();
    if (av.length > LIMITS.avatar) {
      return json({ error: '头像路径过长' }, 400);
    }
    updates.push('avatar = ?');
    values.push(av || null);
  }

  if (updates.length === 0) {
    return json({ error: '没有要修改的字段' }, 400);
  }

  values.push(userId);
  await env.DB.prepare(
    `UPDATE users SET ${updates.join(', ')} WHERE id = ?`
  ).bind(...values).run();

  const updated = await env.DB.prepare(
    'SELECT id, username, avatar FROM users WHERE id = ?'
  ).bind(userId).first();

  return json({ success: true, user: updated });
}
