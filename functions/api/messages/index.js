// functions/api/messages/index.js
// GET  /api/messages?contact_type=&contact_id=&since=
// POST /api/messages  { content, contact_type, contact_id }
// 普通（非 AI）消息的存储与查询。
// 安全：所有用户输入均通过 ? 占位符绑定（无 SQL 拼接）；内容长度受限。

import { json, getUserId, LIMITS, ALLOWED_CONTACT_TYPES } from '../../_lib.js';

export async function onRequestGet({ request, env, data }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const url = new URL(request.url);
  const contactType = url.searchParams.get('contact_type');
  const contactId = url.searchParams.get('contact_id');
  const since = url.searchParams.get('since');
  const sinceIdRaw = url.searchParams.get('since_id');
  const hasSinceId = sinceIdRaw !== null && sinceIdRaw !== '';
  const sinceId = parseInt(sinceIdRaw || '0', 10) || 0;
  const initOnly = url.searchParams.get('init') === '1';

  // 参数全部通过 ? 占位符绑定，杜绝 SQL 注入
  const contactWhere = ' WHERE user_id = ? AND contact_type = ? AND contact_id = ?';
  const contactParams = [userId, contactType || 'user', contactId || 'default'];

  // R-16：短轮询在游标未知时先取该联系人当前最大 id 作为基准（与长轮询 init 语义一致），
  // 避免把 0 当作已知游标传 since_id=0 而拉到该联系人最旧的 100 条。
  if (initOnly) {
    const row = await env.DB.prepare(
      `SELECT COALESCE(MAX(id), 0) AS maxId FROM messages${contactWhere}`
    ).bind(...contactParams).first();
    return json({ init: true, cursor: Number(row && row.maxId) || 0 });
  }

  let query = `
    SELECT id, username, content, created_at, contact_type, contact_id
    FROM messages${contactWhere}
  `;
  const params = [...contactParams];

  let ascending = false;
  if (hasSinceId) {
    // R-14：短轮询只用服务端消息 id 作为游标（AUTOINCREMENT 单调递增），
    // 不再依赖浏览器时钟 / created_at 字符串比较（客户端时钟偏快会永久漏消息）。
    query += ' AND id > ? ORDER BY id ASC LIMIT 100';
    params.push(Math.max(0, sinceId));
    ascending = true;
  } else if (since) {
    // 兼容旧客户端：仍支持 created_at + since_id 复合游标（升序返回，同一毫秒按 id 打破平局）
    query += ' AND (created_at > ? OR (created_at = ? AND id > ?)) ORDER BY created_at ASC, id ASC LIMIT 100';
    params.push(since, since, sinceId);
    ascending = true;
  } else {
    query += ' ORDER BY created_at DESC, id DESC LIMIT 100';
  }

  const rows = await env.DB.prepare(query).bind(...params).all();
  const list = rows.results || [];
  return json(ascending ? list : list.reverse());
}

export async function onRequestPost({ request, env, data }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  let payload;
  try {
    payload = await request.json();
  } catch (e) {
    return json({ error: '请求体不是有效的 JSON' }, 400);
  }
  const { content, contact_type, contact_id } = payload;

  if (typeof content !== 'string' || content.trim().length === 0) {
    return json({ error: '内容不能为空' }, 400);
  }
  if (content.trim().length > LIMITS.content) {
    return json({ error: `内容长度不能超过 ${LIMITS.content} 字符` }, 400);
  }

  const type = contact_type || 'user';
  if (!ALLOWED_CONTACT_TYPES.includes(type)) {
    return json({ error: 'contact_type 不合法' }, 400);
  }
  const cid = contact_id || 'default';
  if (String(cid).length > LIMITS.contactIdQuery) {
    return json({ error: 'contact_id 过长' }, 400);
  }

  const user = await env.DB.prepare('SELECT username FROM users WHERE id = ?')
    .bind(userId).first();
  if (!user) return json({ error: '用户不存在' }, 401);

  const nowISO = new Date().toISOString();
  const content2 = content.trim().slice(0, LIMITS.content);
  const cid2 = String(cid).slice(0, LIMITS.contactIdQuery);

  // 安全修复（P1-8）：主键交给数据库自增（AUTOINCREMENT），用 RETURNING 取回。
  // 原先用 Date.now() 当主键，同毫秒并发必然撞 UNIQUE；
  // 而长轮询 / SSE 又依赖 id 单调递增，自增序列正好满足。
  const inserted = await env.DB.prepare(`
    INSERT INTO messages (username, content, created_at, contact_type, contact_id, user_id)
    VALUES (?, ?, ?, ?, ?, ?)
    RETURNING id
  `).bind(user.username, content2, nowISO, type, cid2, userId).first();

  const msg = {
    id: inserted ? inserted.id : null,
    username: user.username,
    content: content2,
    created_at: nowISO,
    contact_type: type,
    contact_id: cid2,
    user_id: userId,
  };

  return json(msg, 201);
}
