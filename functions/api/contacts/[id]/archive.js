// functions/api/contacts/[id]/archive.js
// 角色归档 / 恢复 / 彻底删除（第 29 项）
// PUT    /api/contacts/:id/archive?restore=1  -> 从归档区恢复
// PUT    /api/contacts/:id/archive            -> 归档（与 DELETE /api/contacts/:id 等价）
// DELETE /api/contacts/:id/archive?purge=1    -> 彻底删除（级联清理聊天记录/记忆/KV）
// 认证由 /api/_middleware.js 统一处理（data.userId）

import { json, getUserId, CHAT_CACHE_PREFIX, deleteMemoryVectors } from '../../../_lib.js';

export async function onRequestPut({ request, env, data, params }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const { id } = params;
  const url = new URL(request.url);
  const restore = url.searchParams.get('restore') === '1';

  const contact = await env.DB.prepare(
    'SELECT id, contact_id FROM contacts WHERE id = ? AND user_id = ?'
  ).bind(id, userId).first();
  if (!contact) return json({ error: '联系人不存在' }, 404);

  await env.DB.prepare('UPDATE contacts SET archived = ? WHERE id = ? AND user_id = ?')
    .bind(restore ? 0 : 1, id, userId).run();

  return json({ success: true, archived: !restore, contact_id: contact.contact_id });
}

// 彻底删除（不可恢复）：级联清理 chat_history / messages / memories / commitments 与 KV
export async function onRequestDelete({ request, env, data, params }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const url = new URL(request.url);
  if (url.searchParams.get('purge') !== '1') {
    return json({ error: '彻底删除需要 purge=1（普通删除请用 DELETE /api/contacts/:id 归档）' }, 400);
  }

  try {
    const { id } = params;
    const contact = await env.DB.prepare(
      'SELECT id, contact_id FROM contacts WHERE id = ? AND user_id = ?'
    ).bind(id, userId).first();
    if (!contact) return json({ error: '联系人不存在' }, 404);

    const cid = contact.contact_id;

    // 先取出该联系人的记忆 id（用于清理 Vectorize 向量）
    let memIds = [];
    try {
      const rows = await env.DB.prepare(
        'SELECT id FROM memories WHERE user_id = ? AND contact_id = ?'
      ).bind(userId, cid).all();
      memIds = (rows.results || []).map((r) => r.id);
    } catch (e) { /* 忽略 */ }

    // 级联删除改为单次 batch 事务（修复 P1-4）：
    // 原实现 4 条 DELETE 各自 try/catch，中途失败会留下「联系人还在但消息没了」的半删状态，
    // 且漏掉 favorites / reactions / message_edits 关联表（留下孤儿数据）。
    // 顺序：先清关联表（子查询依赖 chat_history 仍存在）→ 业务数据 → 最后删联系人本体。
    // 任一条失败整个 batch 回滚并返回 500，不会出现部分删除。
    try {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM favorites WHERE user_id = ? AND contact_id = ?')
          .bind(userId, cid),
        env.DB.prepare(
          `DELETE FROM reactions WHERE user_id = ? AND message_id IN (
             SELECT id FROM chat_history WHERE user_id = ? AND contact_id = ?)`
        ).bind(userId, userId, cid),
        env.DB.prepare(
          `DELETE FROM message_edits WHERE message_id IN (
             SELECT id FROM chat_history WHERE user_id = ? AND contact_id = ?)`
        ).bind(userId, cid),
        env.DB.prepare('DELETE FROM chat_history WHERE user_id = ? AND contact_id = ?')
          .bind(userId, cid),
        env.DB.prepare('DELETE FROM messages WHERE user_id = ? AND contact_id = ?')
          .bind(userId, cid),
        env.DB.prepare('DELETE FROM memories WHERE user_id = ? AND contact_id = ?')
          .bind(userId, cid),
        env.DB.prepare('DELETE FROM commitments WHERE user_id = ? AND contact_id = ?')
          .bind(userId, cid),
        env.DB.prepare('DELETE FROM contacts WHERE id = ? AND user_id = ?')
          .bind(id, userId),
      ]);
    } catch (e) {
      console.error('彻底删除联系人失败（事务已回滚）:', e.message);
      return json({ error: '删除失败，数据已回滚' }, 500);
    }

    // 清理 KV（失败不影响删除结果）；角色设定 key 带 userId，避免误删其他用户的同名角色
    try { await env.CHAT_HISTORY.delete(`${CHAT_CACHE_PREFIX}${userId}_${cid}`); } catch (e) {}
    try { await env.PROMPTS_KV.delete(`prompt_${userId}_${cid}`); } catch (e) {}
    try { await env.PROMPTS_KV.delete(`meta_${userId}_${cid}`); } catch (e) {}
    try { await env.PROMPTS_KV.delete(`mem_state_${userId}_${cid}`); } catch (e) {}

    // 清理向量（第 7 项，未绑定 Vectorize 时自动跳过）
    try { await deleteMemoryVectors(env, memIds); } catch (e) {}

    return json({ success: true, purged: true });
  } catch (err) {
    console.error('DELETE /api/contacts/:id/archive 错误:', err);
    return json({ error: '服务器错误' }, 500);
  }
}
