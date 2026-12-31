// functions/api/messages/long-poll.js
// GET /api/messages/long-poll?lastId=0
// 长轮询：有 id 大于 lastId 的新消息时立即返回该消息；
// 25 秒内无新消息则返回 { timeout: true }（前端随即发起下一次轮询）。
// 性能（P2-5）：轮询间隔从固定 1 秒改为「2 秒 + 随机抖动」，
// 单次长轮询的 D1 读次数由 25 次降到约 8~10 次；抖动还能避免多客户端同相位打到 D1。

import { json, getUserId } from '../../_lib.js';

// 轮询间隔：2 秒基线 + 0~1 秒抖动
function pollDelay() {
  return 2000 + Math.floor(Math.random() * 1000);
}

export async function onRequestGet({ request, env, data }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const url = new URL(request.url);
  // R-13：区分「游标是 0（已知联系人还没有消息，等待 id > 0 的新消息）」与
  // 「游标未知（没传 lastId）」。游标未知时不再从最旧消息开始逐个返回，
  // 而是返回该联系人当前最大 id 作为基准（init），前端据此锚定到「现在」。
  const lastIdParam = url.searchParams.get('lastId');
  const hasCursor = lastIdParam !== null && lastIdParam !== '';
  const lastId = parseInt(lastIdParam || '0', 10) || 0;
  // F-02：按联系人过滤（前端传入 contact_type/contact_id）。此前按用户取最小新 id，
  // 多联系人交替发消息时当前联系人的游标会被其它联系人的消息反复卡住/反复返回。
  const contactType = url.searchParams.get('contact_type') || '';
  const contactId = url.searchParams.get('contact_id') || '';
  const filterContact = !!(contactType && contactId);
  const contactWhere = filterContact ? ' AND contact_type = ? AND contact_id = ?' : '';
  const contactArgs = filterContact ? [contactType, contactId] : [];

  if (!hasCursor) {
    const maxRow = await env.DB.prepare(
      `SELECT COALESCE(MAX(id), 0) AS maxId FROM messages WHERE user_id = ?${contactWhere}`
    ).bind(userId, ...contactArgs).first();
    return json({ init: true, cursor: Number(maxRow && maxRow.maxId) || 0 });
  }

  const sql = `SELECT id, username, content, created_at, contact_type, contact_id
               FROM messages
               WHERE user_id = ? AND id > ?${contactWhere}
               ORDER BY id ASC LIMIT 1`;
  const args = [userId, lastId, ...contactArgs];

  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    const msg = await env.DB.prepare(sql).bind(...args).first();

    if (msg) return json(msg);
    await new Promise((r) => setTimeout(r, pollDelay()));
  }

  return json({ timeout: true });
}
