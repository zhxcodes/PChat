// functions/api/ai/history.js
// GET /api/ai/history?contact=kayoko&page=1
// 返回 AI 对话历史（分页）。
// 首页优先 KV 热缓存（含完整性校验），翻页回源 D1；
// 读取逻辑统一走 _lib.js 的 loadChatHistory/loadChatHistoryPage，
// 与 stream.js 保持完全一致的缓存口径（KV→D1、去重、回填）。

import { json, getUserId, loadChatHistory, loadChatHistoryPage, countChatHistory, CHAT_CACHE_PREFIX } from '../../_lib.js';

const PAGE_SIZE = 30;
// R-11：Cloudflare D1 单条 SQL 最多绑定 100 个参数。删除语句中参数最多的两条是
// chat_history / message_edits：userId + contact + N 个 id = N + 2，
// 因此单次最多只能传 98 个；取 90 留出余量（前端清理面板同步按 90 条分批）。
const MAX_DELETE_IDS = 90;

// DELETE /api/ai/history?contact=kayoko&ids=1,2,3
// 删除指定 id 的聊天记录（含更晚的由前端勾选），删除后使 KV 缓存失效
export async function onRequestDelete({ request, env, data }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const url = new URL(request.url);
  const contact = url.searchParams.get('contact') || '';
  const idsParam = url.searchParams.get('ids') || '';
  if (!contact) return json({ error: '缺少 contact 参数' }, 400);

  const ids = idsParam.split(',').map(s => parseInt(s.trim(), 10)).filter(n => Number.isInteger(n) && n > 0);
  if (ids.length === 0) return json({ error: '缺少 ids 参数' }, 400);
  if (ids.length > MAX_DELETE_IDS) return json({ error: `一次最多删除 ${MAX_DELETE_IDS} 条` }, 400);

  // F-09：删除聊天记录时同步清理 favorites / reactions / message_edits，
  // 否则收藏列表、表情回应与编辑历史会留下孤儿数据（收藏里出现空内容的「已删除」条目）。
  // 单 batch 事务：任一语句失败整体回滚，不会出现删了一半的记录。
  const placeholders = ids.map(() => '?').join(', ');
  let deleted = 0;
  try {
    const results = await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM favorites WHERE user_id = ? AND message_id IN (${placeholders})`
      ).bind(userId, ...ids),
      env.DB.prepare(
        `DELETE FROM reactions WHERE user_id = ? AND message_id IN (${placeholders})`
      ).bind(userId, ...ids),
      env.DB.prepare(
        `DELETE FROM message_edits WHERE message_id IN (
           SELECT id FROM chat_history WHERE user_id = ? AND contact_id = ? AND id IN (${placeholders})
         )`
      ).bind(userId, contact, ...ids),
      env.DB.prepare(
        `DELETE FROM chat_history WHERE user_id = ? AND contact_id = ? AND id IN (${placeholders})`
      ).bind(userId, contact, ...ids),
    ]);
    const last = results[results.length - 1];
    deleted = (last && last.meta && last.meta.changes) || 0;
  } catch (e) {
    console.error('删除聊天记录失败（事务已回滚）:', e.message);
    return json({ error: '删除失败，数据已回滚' }, 500);
  }

  // 使 KV 缓存失效，下次读取自动回源
  try {
    await env.CHAT_HISTORY.delete(`${CHAT_CACHE_PREFIX}${userId}_${contact}`);
  } catch (e) { console.warn('失效历史缓存失败:', e.message); }

  // 注意：不要重置自增序列（会导致新消息 id 回退、记忆提取的 maxId-lastId 失真）
  return json({ success: true, deleted });
}

export async function onRequestGet({ request, env, data }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  try {
    const url = new URL(request.url);
    const contact = url.searchParams.get('contact') || 'kayoko';
    const page = Math.max(1, parseInt(url.searchParams.get('page')) || 1);

    const totalMessages = await countChatHistory(env, userId, contact);
    const totalPages = Math.max(1, Math.ceil(totalMessages / PAGE_SIZE));

    let messages;
    let fromCache = false;
    if (page === 1) {
      const loaded = await loadChatHistory(env, userId, contact);
      messages = loaded.messages;
      fromCache = loaded.fromCache;
    } else {
      messages = await loadChatHistoryPage(env, userId, contact, page, PAGE_SIZE);
    }

    return json({
      messages,
      currentPage: page,
      totalPages,
      totalMessages,
      hasMore: page < totalPages,
      fromCache,
    });
  } catch (err) {
    console.error('GET /api/ai/history 错误:', err);
    return json({ error: '服务器错误' }, 500);
  }
}
