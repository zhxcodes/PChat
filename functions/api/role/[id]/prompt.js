// functions/api/role/[id]/prompt.js
// GET /api/role/:id/prompt   -> 读取角色提示词（KV）
// PUT /api/role/:id/prompt   -> 更新角色提示词（KV）
// 认证由 /api/_middleware.js 统一处理（data.userId）
// 注意：KV key 必须带 userId（prompt_${userId}_${id}），否则不同用户的同名 contact_id 会互相覆盖。

import { json, getUserId, LIMITS, normalizeContactId } from '../../../_lib.js';

export async function onRequestGet({ env, data, params }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  // 安全修复（P1-12）：id 直接拼进 KV key，必须先校验长度与字符集
  const id = normalizeContactId(params.id);
  if (!id) return json({ error: '角色 id 不合法' }, 400);

  const prompt = (await env.PROMPTS_KV.get(`prompt_${userId}_${id}`)) || '';
  return json({ prompt });
}

export async function onRequestPut({ request, env, data, params }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const id = normalizeContactId(params.id);
  if (!id) return json({ error: '角色 id 不合法' }, 400);

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ error: '请求体不是有效的 JSON' }, 400);
  }
  const prompt = body.prompt === undefined ? '' : String(body.prompt);
  if (prompt.length > LIMITS.prompt) {
    return json({ error: `提示词长度不能超过 ${LIMITS.prompt} 字符` }, 400);
  }

  await env.PROMPTS_KV.put(`prompt_${userId}_${id}`, prompt);
  return json({ success: true });
}
