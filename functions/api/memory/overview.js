// functions/api/memory/overview.js
// GET /api/memory/overview?contact=xxx -> 角色工作台「记忆星云」只读聚合
// ------------------------------------------------------------
// 返回：
//   - contact: 角色个人信息（display_name / avatar / mood / intimacy / intimacy_stage 等）
//   - memories: 结算后的记忆点数组（不含正文全文，只带前 80 字摘要 + gist）
//   - stats: 总数 / 鲜活 / 衰减中 / 濒临遗忘 / 已遗忘
//   - today: 本次结算使用的北京时间日期键
// 读取前按 _lib.settleMemoryRows 惰性结算到当天（与聊天检索 / 详情读取同一套公式）。
// 所有 SQL 参数绑定；按 user_id + contact_id 过滤。

import { json, getUserId, LIMITS, requireFeature, settleMemoryRows, intimacyStage } from '../../_lib.js';
import { beijingDateKey, classifyClarity } from '../../_memory-decay.js';

export async function onRequestGet({ request, env, data }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const denied = await requireFeature(env, 'memory_enabled');
  if (denied) return denied;

  const url = new URL(request.url);
  const contact = (url.searchParams.get('contact') || '').slice(0, LIMITS.contact);
  if (!contact) return json({ error: '缺少 contact 参数' }, 400);

  const today = beijingDateKey();

  const contactRow = await env.DB.prepare(
    `SELECT contact_id, display_name, avatar, mood, mood_updated_at, intimacy
       FROM contacts WHERE user_id = ? AND contact_id = ?`
  ).bind(userId, contact).first();
  if (!contactRow) return json({ error: '角色不存在' }, 404);

  // 不选正文全文，只取前 80 字摘要
  const rows = await env.DB.prepare(
    `SELECT id, substr(content, 1, 80) AS summary, created_at, last_accessed_at,
            importance, stability, clarity, detail_clarity, access_count, reinforcement_count,
            pinned, forgotten_at, last_decayed_at, emotion, emotion_score, gist
       FROM memories
      WHERE user_id = ? AND contact_id = ?
      ORDER BY id ASC`
  ).bind(userId, contact).all();

  // 惰性结算到当天（会按需写回 clarity / detail_clarity / last_decayed_at / forgotten_at）
  const settled = await settleMemoryRows(env, userId, contact, rows.results || [], today);

  const stats = { total: 0, fresh: 0, fading: 0, critical: 0, forgotten: 0 };
  const memories = settled.map((r) => {
    const level = classifyClarity(r.clarity, r.forgotten_at);
    stats.total += 1;
    if (stats[level] !== undefined) stats[level] += 1;
    return {
      id: r.id,
      created_at: r.created_at,
      last_accessed_at: r.last_accessed_at || null,
      last_decayed_at: r.last_decayed_at || null,
      importance: Number(r.importance),
      stability: Number(r.stability),
      clarity: Number(r.clarity),
      detail_clarity: Number(r.detail_clarity),
      access_count: Number(r.access_count) || 0,
      reinforcement_count: Number(r.reinforcement_count) || 0,
      pinned: Number(r.pinned) ? 1 : 0,
      forgotten_at: r.forgotten_at || null,
      emotion: r.emotion || null,
      emotion_score: r.emotion_score === null || r.emotion_score === undefined ? null : Number(r.emotion_score),
      gist: r.gist || '',
      summary: r.summary || '',
      clarity_level: level,
    };
  });

  const intimacy = Number(contactRow.intimacy) || 0;
  return json({
    contact: {
      contact_id: contactRow.contact_id,
      display_name: contactRow.display_name || contactRow.contact_id,
      avatar: contactRow.avatar || null,
      mood: contactRow.mood || null,
      mood_updated_at: contactRow.mood_updated_at || null,
      intimacy,
      intimacy_stage: intimacyStage(intimacy),
    },
    memories,
    stats,
    today,
  });
}
