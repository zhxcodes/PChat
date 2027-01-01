// functions/api/memory/index.js
// GET    /api/memory?contact=xxx            -> 列出该联系人的全部记忆（含情绪标签）
// POST   /api/memory                        -> 手动新增一条记忆 { contact, content }
// DELETE /api/memory?contact=xxx&all=1      -> 清空该联系人的全部记忆
// 强制提炼：POST /api/memory/extract?contact=xxx（见同目录 extract.js）
// 认证由 /api/_middleware.js 统一处理（data.userId）

import { json, getUserId, LIMITS, deleteMemoryVectors, upsertMemoryVector, requireFeature, settleMemoryRows, applyMemoryInterference } from '../../_lib.js';
import { beijingDateKey, buildInitialMemoryFields } from '../../_memory-decay.js';

const MEMORY_LIST_COLUMNS = 'id, user_id, contact_id, content, source_start, source_end, emotion, emotion_score, created_at, importance, stability, clarity, detail_clarity, access_count, reinforcement_count, pinned, last_decayed_at, last_accessed_at, forgotten_at, gist';

export async function onRequestGet({ request, env, data }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const denied = await requireFeature(env, 'memory_enabled');
  if (denied) return denied;

  const url = new URL(request.url);
  const contact = (url.searchParams.get('contact') || '').slice(0, LIMITS.contact);
  if (!contact) return json({ error: '缺少 contact 参数' }, 400);

  const rows = await env.DB.prepare(
    `SELECT ${MEMORY_LIST_COLUMNS} FROM memories WHERE user_id = ? AND contact_id = ? ORDER BY id ASC`
  ).bind(userId, contact).all();
  // 1.2.0：读取前惰性结算到当天（与 overview / 聊天检索同一套公式）
  const settled = await settleMemoryRows(env, userId, contact, rows.results || [], beijingDateKey());
  return json({ memories: settled });
}

export async function onRequestPost({ request, env, data }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const denied = await requireFeature(env, 'memory_enabled');
  if (denied) return denied;

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ error: '请求体不是有效的 JSON' }, 400);
  }
  const contact = String(body.contact || '').slice(0, LIMITS.contact);
  const content = String(body.content || '').trim();
  if (!contact) return json({ error: '缺少 contact 参数' }, 400);
  if (!content) return json({ error: '记忆内容不能为空' }, 400);
  if (content.length > 2000) return json({ error: '记忆内容过长（最多 2000 字）' }, 400);

  // 1.2.0：手动新增一条记忆同样初始化遗忘曲线字段（importance 默认 0.75，clarity/detail=1）
  const fields = buildInitialMemoryFields({ text: content, today: beijingDateKey(), manual: true });
  const result = await env.DB.prepare(
    `INSERT INTO memories
      (user_id, contact_id, content, importance, stability, clarity, detail_clarity,
       access_count, reinforcement_count, pinned, last_decayed_at, last_accessed_at, forgotten_at, gist)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     RETURNING id, content, created_at, importance, stability, clarity, detail_clarity,
       access_count, reinforcement_count, pinned, last_decayed_at, last_accessed_at, forgotten_at, gist`
  ).bind(
    userId, contact, content, fields.importance, fields.stability, fields.clarity, fields.detail_clarity,
    fields.access_count, fields.reinforcement_count, fields.pinned, fields.last_decayed_at,
    fields.last_accessed_at, fields.forgotten_at, fields.gist
  ).first();

  // F-03：手动新增的记忆同样写入向量（未绑定 Vectorize 时内部自动跳过），
  // 否则绑定向量服务后手动添加的记忆不参与语义召回。
  if (result && result.id) {
    try {
      await upsertMemoryVector(env, userId, contact, result.id, result.content || content);
    } catch (e) { /* 向量失败不影响已入库的记忆 */ }
    // 1.2.0：干扰抑制（相似旧记忆一次性扣减 clarity；未绑定 Vectorize 自动跳过）
    try {
      await applyMemoryInterference(env, userId, contact, result.id, result.content || content);
    } catch (e) { /* 忽略 */ }
  }

  return json(result, 201);
}

export async function onRequestDelete({ request, env, data }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const denied = await requireFeature(env, 'memory_enabled');
  if (denied) return denied;

  const url = new URL(request.url);
  const contact = (url.searchParams.get('contact') || '').slice(0, LIMITS.contact);
  const all = url.searchParams.get('all') === '1';
  if (!contact) return json({ error: '缺少 contact 参数' }, 400);
  if (!all) return json({ error: '缺少 all 参数' }, 400);

  // 先取出待删除的 id（用于清理 Vectorize 向量），再删除
  let ids = [];
  try {
    const rows = await env.DB.prepare(
      'SELECT id FROM memories WHERE user_id = ? AND contact_id = ?'
    ).bind(userId, contact).all();
    ids = (rows.results || []).map((r) => r.id);
  } catch (e) { /* 忽略 */ }

  // 清理关联留档（表不存在时忽略，不影响记忆清理）
  try {
    await env.DB.prepare(
      'DELETE FROM memory_edits WHERE memory_id IN (SELECT id FROM memories WHERE user_id = ? AND contact_id = ?)'
    ).bind(userId, contact).run();
    await env.DB.prepare(
      'DELETE FROM memory_access_log WHERE user_id = ? AND contact_id = ?'
    ).bind(userId, contact).run();
  } catch (e) { /* 忽略 */ }

  const res = await env.DB.prepare('DELETE FROM memories WHERE user_id = ? AND contact_id = ?')
    .bind(userId, contact).run();

  try {
    await deleteMemoryVectors(env, ids);
  } catch (e) { /* 忽略 */ }

  return json({ success: true, deleted: res.meta.changes || 0 });
}
