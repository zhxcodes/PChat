// functions/api/memory/[id].js
// GET    /api/memory/:id?contact=xxx -> 记忆详情（含完整正文与修订历史）+ 结算后的鲜活度
// PUT    /api/memory/:id             -> 编辑正文 / 钉住 / 重要度 / 稳定度 / 归档恢复
// DELETE /api/memory/:id             -> 删除一条记忆（同步清理向量与留档）
// 认证由 /api/_middleware.js 统一处理（data.userId）
// 所有写操作都带 user_id（+ contact_id，如传入）归属校验，防 IDOR。

import { json, getUserId, LIMITS, upsertMemoryVector, deleteMemoryVectors, requireFeature, settleMemoryRows } from '../../_lib.js';
import { beijingDateKey, clampNum, classifyClarity, detailVisibility } from '../../_memory-decay.js';

function parseMemoryId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function onRequestGet({ request, env, data, params }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const denied = await requireFeature(env, 'memory_enabled');
  if (denied) return denied;

  const id = parseMemoryId(params.id);
  if (!id) return json({ error: '记忆 id 不合法' }, 400);

  const url = new URL(request.url);
  const contact = (url.searchParams.get('contact') || '').slice(0, LIMITS.contact);
  const row = contact
    ? await env.DB.prepare('SELECT * FROM memories WHERE id = ? AND user_id = ? AND contact_id = ?')
        .bind(id, userId, contact).first()
    : await env.DB.prepare('SELECT * FROM memories WHERE id = ? AND user_id = ?')
        .bind(id, userId).first();
  if (!row) return json({ error: '记忆不存在' }, 404);

  // 读取前惰性结算到当天，详情面板看到的是最新 clarity
  const settled = await settleMemoryRows(env, userId, row.contact_id, [row], beijingDateKey());
  const memory = settled[0] || row;
  // 分级与详情可见级别由后端给出，前端只展示结果、不自行重算 clarity
  const detail = {
    ...memory,
    clarity_level: classifyClarity(memory.clarity, memory.forgotten_at),
    detail_visibility: detailVisibility(memory.detail_clarity),
  };

  let edits = [];
  try {
    const er = await env.DB.prepare(
      'SELECT id, old_content, new_content, reason, created_at FROM memory_edits WHERE memory_id = ? AND user_id = ? ORDER BY id DESC LIMIT 50'
    ).bind(id, userId).all();
    edits = er.results || [];
  } catch (e) { /* 表未迁移时忽略 */ }

  return json({ memory: detail, edits });
}

export async function onRequestPut({ request, env, data, params }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const denied = await requireFeature(env, 'memory_enabled');
  if (denied) return denied;

  const id = parseMemoryId(params.id);
  if (!id) return json({ error: '记忆 id 不合法' }, 400);

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ error: '请求体不是有效的 JSON' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json({ error: '请求体格式不正确' }, 400);
  }

  // 归属校验：所有写操作都带 user_id；若传入 contact 则同时按 contact_id 过滤
  const contactFilter = body.contact !== undefined && body.contact !== null && body.contact !== ''
    ? String(body.contact).slice(0, LIMITS.contact) : '';
  const row = contactFilter
    ? await env.DB.prepare('SELECT * FROM memories WHERE id = ? AND user_id = ? AND contact_id = ?')
        .bind(id, userId, contactFilter).first()
    : await env.DB.prepare('SELECT * FROM memories WHERE id = ? AND user_id = ?')
        .bind(id, userId).first();
  if (!row) return json({ error: '记忆不存在' }, 404);

  const today = beijingDateKey();
  const updates = new Map();
  const setField = (col, val) => updates.set(col, val);

  let contentChanged = false;
  let editRecord = null;
  let vectorContent = null;
  const oldContent = String(row.content || '');

  // 编辑正文：重置 clarity = 1.0、detail_clarity = 1.0、last_decayed_at = 今天(北京)，并留档
  if (body.content !== undefined) {
    const content = String(body.content || '').trim();
    if (!content) return json({ error: '记忆内容不能为空' }, 400);
    if (content.length > 2000) return json({ error: '记忆内容过长（最多 2000 字）' }, 400);
    if (body.gist !== undefined) {
      const gist = String(body.gist || '').trim().slice(0, 120);
      setField('gist', gist || content.slice(0, 60));
    } else if (!row.gist) {
      setField('gist', content.slice(0, 60));
    }
    if (content !== oldContent) {
      contentChanged = true;
      setField('content', content);
      setField('clarity', 1.0);
      setField('detail_clarity', 1.0);
      setField('last_decayed_at', today);
      editRecord = {
        old_content: oldContent,
        new_content: content,
        reason: body.reason === undefined || body.reason === null ? null : String(body.reason).trim().slice(0, 200) || null,
      };
      vectorContent = content;
    }
  } else if (body.gist !== undefined) {
    // 只改要点（可选）
    const gist = String(body.gist || '').trim().slice(0, 120);
    setField('gist', gist || null);
  }

  // 钉住 / 解除钉住：解除时 last_decayed_at 置为今天（避免之后按旧日期一次性补扣）
  if (body.pinned !== undefined) {
    const pinned = Number(body.pinned) ? 1 : 0;
    setField('pinned', pinned);
    if (pinned === 0) setField('last_decayed_at', today);
  }

  // 编辑重要度 / 稳定度：只影响后续结算，不回改 clarity
  if (body.importance !== undefined) {
    const v = Number(body.importance);
    if (!Number.isFinite(v)) return json({ error: '重要度必须是数字' }, 400);
    setField('importance', clampNum(v, 0, 1, 0.5));
  }
  if (body.stability !== undefined) {
    const v = Number(body.stability);
    if (!Number.isFinite(v)) return json({ error: '稳定度必须是数字' }, 400);
    setField('stability', clampNum(v, 0, 0.95, 0.4));
  }

  // 归档 / 恢复（也接受 forgotten_at 直接写入或清除）
  let archiveMode = null;
  if (body.archived !== undefined) archiveMode = body.archived ? 'archive' : 'restore';
  else if (body.forgotten_at !== undefined) {
    archiveMode = (body.forgotten_at === null || body.forgotten_at === '' || body.forgotten_at === false)
      ? 'restore' : 'archive';
  }
  if (archiveMode === 'archive') {
    const rawDate = body.forgotten_at;
    const fdate = (typeof rawDate === 'string' && DATE_KEY_RE.test(rawDate)) ? rawDate : today;
    setField('forgotten_at', fdate);
  } else if (archiveMode === 'restore') {
    setField('forgotten_at', null);
    setField('clarity', 1.0);
    setField('detail_clarity', 1.0);
    setField('last_decayed_at', today);
  }

  if (updates.size === 0) return json({ error: '没有要更新的字段' }, 400);

  const cols = Array.from(updates.keys());
  const vals = cols.map((c) => updates.get(c));
  vals.push(id, userId, row.contact_id);
  const updated = await env.DB.prepare(
    `UPDATE memories SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ? AND user_id = ? AND contact_id = ? RETURNING *`
  ).bind(...vals).first();
  if (!updated) return json({ error: '记忆不存在' }, 404);

  // 编辑正文后写入 memory_edits 留档
  if (editRecord) {
    try {
      await env.DB.prepare(
        'INSERT INTO memory_edits (memory_id, user_id, old_content, new_content, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(id, userId, editRecord.old_content, editRecord.new_content, editRecord.reason, new Date().toISOString()).run();
    } catch (e) {
      console.warn('写入记忆修订历史失败（忽略）:', e.message);
    }
  }

  // 正文变化后同步更新向量
  if (vectorContent !== null) {
    try {
      await upsertMemoryVector(env, userId, updated.contact_id || row.contact_id, id, vectorContent);
    } catch (e) { /* 忽略 */ }
  }

  return json({ memory: updated, content_changed: contentChanged });
}

export async function onRequestDelete({ request, env, data, params }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const denied = await requireFeature(env, 'memory_enabled');
  if (denied) return denied;

  const id = parseMemoryId(params.id);
  if (!id) return json({ error: '记忆 id 不合法' }, 400);

  const url = new URL(request.url);
  const contact = (url.searchParams.get('contact') || '').slice(0, LIMITS.contact);
  const row = contact
    ? await env.DB.prepare('SELECT id, contact_id FROM memories WHERE id = ? AND user_id = ? AND contact_id = ?')
        .bind(id, userId, contact).first()
    : await env.DB.prepare('SELECT id, contact_id FROM memories WHERE id = ? AND user_id = ?')
        .bind(id, userId).first();
  if (!row) return json({ error: '记忆不存在' }, 404);

  // 清理留档 / 访问日志（表未迁移时忽略）
  try {
    await env.DB.prepare('DELETE FROM memory_edits WHERE memory_id = ? AND user_id = ?')
      .bind(id, userId).run();
    await env.DB.prepare('DELETE FROM memory_access_log WHERE memory_id = ? AND user_id = ? AND contact_id = ?')
      .bind(id, userId, row.contact_id).run();
  } catch (e) { /* 忽略 */ }

  const res = await env.DB.prepare('DELETE FROM memories WHERE id = ? AND user_id = ? AND contact_id = ?')
    .bind(id, userId, row.contact_id).run();
  if (!res.meta.changes) return json({ error: '记忆不存在' }, 404);

  // 同步删除向量
  try {
    await deleteMemoryVectors(env, [id]);
  } catch (e) { /* 忽略 */ }

  return json({ success: true });
}
