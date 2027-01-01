// functions/_memory-store.js
// ============================================================
// 角色记忆的数据库 / 向量编排（1.2.0）
// ------------------------------------------------------------
// 纯公式在 _memory-decay.js；本文件负责：
//   - 新提取记忆的写入（初始化遗忘曲线字段 + 向量 + 干扰抑制）
//   - 惰性按日结算（settleMemoryRows）
//   - 语义命中 recall（每记忆每北京日最多计 1 次）与注入内容选择
//   - 用户确认加固（reinforce）
//   - 新记忆写入后的干扰抑制（倒摄抑制）
// 单独成文件是为了避免把新逻辑继续堆进已 1600+ 行的 _lib.js；
// _lib.js 只做 import / re-export，保持既有调用方路径不变。
// ============================================================

import { hasVectorize, embedTexts, upsertMemoryVector, searchMemoryIds } from './_lib.js';
import {
  beijingDateKey,
  beijingDateTime,
  daysBetweenDateKeys,
  applyMemoryDecay,
  applyRecallGain,
  applyReinforcementGain,
  buildInitialMemoryFields,
  applyInterferencePenalty,
  pickInterferenceTargets,
  memoryPromptContent,
  isAffirmation,
  MEMORY_FORGET_THRESHOLD,
} from './_memory-decay.js';

export const MEMORY_ROW_COLUMNS = 'id, user_id, contact_id, content, source_start, source_end, emotion, emotion_score, created_at, importance, stability, clarity, detail_clarity, access_count, reinforcement_count, pinned, last_decayed_at, last_accessed_at, forgotten_at, gist';

// 写入一条新提取的记忆（初始化遗忘曲线字段 + 向量 + 干扰抑制）
// 仍属同一次摘要调用，不额外请求 AI。
export async function insertExtractedMemory(env, userId, contact, result, slice, endId) {
  const today = beijingDateKey();
  const fields = buildInitialMemoryFields({
    text: result.memory,
    gist: result.gist,
    emotionScore: result.emotion_score,
    today,
  });
  const ins = await env.DB.prepare(
    `INSERT INTO memories
      (user_id, contact_id, content, source_start, source_end, emotion, emotion_score,
       importance, stability, clarity, detail_clarity, access_count, reinforcement_count, pinned,
       last_decayed_at, last_accessed_at, forgotten_at, gist)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    userId, contact, result.memory, slice[0].id, endId, result.emotion ?? null, result.emotion_score ?? null,
    fields.importance, fields.stability, fields.clarity, fields.detail_clarity, fields.access_count,
    fields.reinforcement_count, fields.pinned, fields.last_decayed_at, fields.last_accessed_at,
    fields.forgotten_at, fields.gist
  ).run();
  const newId = ins && ins.meta ? ins.meta.last_row_id : null;
  if (newId) {
    // 第 7 项：为新记忆写入向量（未绑定 Vectorize 时自动跳过）
    try { await upsertMemoryVector(env, userId, contact, newId, result.memory); } catch (e) { /* 忽略 */ }
    // 1.2.0 干扰抑制（倒摄抑制）：用新记忆的向量找相似旧记忆施加一次性惩罚
    try { await applyMemoryInterference(env, userId, contact, newId, result.memory); } catch (e) { /* 忽略 */ }
  }
  return newId;
}

// 把若干记忆行惰性结算到 today（北京时间日期键），返回更新后的行副本；
// 需要写回的行批量 UPDATE（D1 batch / 逐条 run 兜底）。
export async function settleMemoryRows(env, userId, contact, rows, today = beijingDateKey()) {
  const out = [];
  const stmts = [];
  for (const raw of Array.isArray(rows) ? rows : []) {
    if (!raw) continue;
    const row = { ...raw };
    const days = row.last_decayed_at ? daysBetweenDateKeys(row.last_decayed_at, today) : 0;
    if (days > 0 && !row.forgotten_at) {
      const next = applyMemoryDecay(row, days, today);
      let forgotten = row.forgotten_at || null;
      // 结算后 clarity < 0.10 自动归档
      if (!forgotten && next.clarity < MEMORY_FORGET_THRESHOLD) forgotten = today;
      row.clarity = next.clarity;
      row.detail_clarity = next.detail_clarity;
      row.last_decayed_at = next.last_decayed_at;
      row.forgotten_at = forgotten;
      try {
        stmts.push(env.DB.prepare(
          'UPDATE memories SET clarity = ?, detail_clarity = ?, last_decayed_at = ?, forgotten_at = ? WHERE id = ? AND user_id = ? AND contact_id = ?'
        ).bind(row.clarity, row.detail_clarity, row.last_decayed_at, row.forgotten_at, row.id, userId, contact));
      } catch (e) {
        console.warn('准备记忆结算写回失败（忽略）:', e.message);
      }
    }
    out.push(row);
  }
  if (stmts.length > 0) {
    try {
      if (typeof env.DB.batch === 'function') {
        await env.DB.batch(stmts);
      } else {
        for (const st of stmts) {
          if (st && typeof st.run === 'function') await st.run();
        }
      }
    } catch (e) {
      console.warn('记忆结算写回失败（忽略）:', e.message);
    }
  }
  return out;
}

// 单条记忆的语义命中（recall）：同记忆同北京日最多计 1 次（以 memory_access_log 为准）
async function recallOneMemory(env, userId, contact, row, today) {
  try {
    const logged = await env.DB.prepare(
      "SELECT 1 AS hit FROM memory_access_log WHERE memory_id = ? AND kind = 'recall' AND substr(created_at, 1, 10) = ? LIMIT 1"
    ).bind(row.id, today).first();
    if (logged && logged.hit) return { applied: false, row };
  } catch (e) {
    // 日志表尚未迁移 / 查询失败时按未命中继续，保证记忆仍可注入
    console.warn('读取记忆命中日志失败（按未命中继续）:', e.message);
  }
  try {
    const gain = applyRecallGain(row, today);
    await env.DB.prepare(
      `UPDATE memories SET content = ?, clarity = ?, detail_clarity = ?, stability = ?, access_count = ?,
        pinned = ?, last_decayed_at = ?, last_accessed_at = ?, gist = ?
       WHERE id = ? AND user_id = ? AND contact_id = ?`
    ).bind(
      gain.content, gain.clarity, gain.detail_clarity, gain.stability, gain.access_count,
      Number(row.pinned) || 0, gain.last_decayed_at, gain.last_accessed_at, row.gist ?? null,
      row.id, userId, contact
    ).run();
    await env.DB.prepare(
      "INSERT INTO memory_access_log (memory_id, user_id, contact_id, kind, created_at) VALUES (?, ?, ?, 'recall', ?)"
    ).bind(row.id, userId, contact, beijingDateTime()).run();
    if (gain.reconsolidated) {
      await env.DB.prepare(
        'INSERT INTO memory_edits (memory_id, user_id, old_content, new_content, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(
        row.id, userId, gain.reconsolidated.old_content, gain.reconsolidated.new_content,
        gain.reconsolidated.reason, new Date().toISOString()
      ).run();
      try { await upsertMemoryVector(env, userId, contact, row.id, gain.content); } catch (e) { /* 忽略 */ }
    }
    return { applied: true, row: { ...row, ...gain } };
  } catch (e) {
    console.warn('记忆召回增益写入失败（忽略）:', e.message);
    return { applied: false, row };
  }
}

// 用户再次提及 / 确认（识别：本轮语义命中 + 用户消息含肯定语；零 LLM）
export async function reinforceRecalledMemories(env, userId, contact, memories, userText) {
  try {
    if (!isAffirmation(userText) || !Array.isArray(memories) || memories.length === 0) return 0;
    const today = beijingDateKey();
    let count = 0;
    const seen = new Set();
    for (const m of memories) {
      if (!m || !m._recalled || m.forgotten_at) continue;
      const id = Number(m.id);
      if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      try {
        const gain = applyReinforcementGain(m, today);
        const res = await env.DB.prepare(
          'UPDATE memories SET reinforcement_count = ?, stability = ?, clarity = ?, last_decayed_at = ? WHERE id = ? AND user_id = ? AND contact_id = ? AND forgotten_at IS NULL'
        ).bind(gain.reinforcement_count, gain.stability, gain.clarity, gain.last_decayed_at, id, userId, contact).run();
        if (res && res.meta && res.meta.changes === 0) continue;
        await env.DB.prepare(
          "INSERT INTO memory_access_log (memory_id, user_id, contact_id, kind, created_at) VALUES (?, ?, ?, 'reinforce', ?)"
        ).bind(id, userId, contact, beijingDateTime()).run();
        Object.assign(m, gain);
        count += 1;
      } catch (e) {
        console.warn('记忆确认加固失败（忽略）:', e.message);
      }
    }
    return count;
  } catch (e) {
    console.warn('记忆确认加固异常（忽略）:', e.message);
    return 0;
  }
}

// 新记忆写入后的干扰抑制（倒摄抑制）：相似度 >= 0.80 的同联系人旧记忆至多 3 条，
// 一次性惩罚 clarity = max(0.05, clarity - 0.06 * similarity)；不改 last_decayed_at / last_accessed_at / access_count。
// Vectorize metadata 过滤不可用时回退 topK 后在内存按 metadata 二次过滤；D1 更新仍带 user_id + contact_id 兜底。
export async function applyMemoryInterference(env, userId, contact, newMemoryId, content) {
  try {
    if (!hasVectorize(env) || typeof env.VECTORIZE.query !== 'function') return 0;
    const vecs = await embedTexts(env, [String(content || '').slice(0, 1000)]);
    if (!vecs || !vecs[0]) return 0;
    let res = null;
    try {
      res = await env.VECTORIZE.query(vecs[0], {
        topK: 10,
        returnMetadata: true,
        filter: { userId: Number(userId), contactId: String(contact) },
      });
    } catch (e) {
      try {
        res = await env.VECTORIZE.query(vecs[0], { topK: 30, returnMetadata: true });
      } catch (e2) {
        return 0;
      }
    }
    const matches = (res && Array.isArray(res.matches) ? res.matches : []).filter((m) => {
      const md = m && m.metadata;
      if (!md) return true; // metadata 缺失时交给 D1 的 user_id + contact_id 条件兜底
      if (md.userId !== undefined && Number(md.userId) !== Number(userId)) return false;
      if (md.contactId !== undefined && String(md.contactId) !== String(contact)) return false;
      return true;
    });
    const targets = pickInterferenceTargets(matches, newMemoryId);
    let applied = 0;
    for (const t of targets) {
      try {
        const row = await env.DB.prepare(
          'SELECT clarity, forgotten_at FROM memories WHERE id = ? AND user_id = ? AND contact_id = ?'
        ).bind(t.id, userId, contact).first();
        if (!row || row.forgotten_at) continue;
        const nextClarity = applyInterferencePenalty(row.clarity, t.similarity);
        const upd = await env.DB.prepare(
          'UPDATE memories SET clarity = ? WHERE id = ? AND user_id = ? AND contact_id = ?'
        ).bind(nextClarity, t.id, userId, contact).run();
        if (upd && upd.meta && upd.meta.changes === 0) continue;
        applied += 1;
      } catch (e) {
        console.warn('干扰抑制单条写入失败（忽略）:', e.message);
      }
    }
    return applied;
  } catch (e) {
    console.warn('记忆干扰抑制失败（忽略）:', e.message);
    return 0;
  }
}

// 读取该联系人的最近记忆（注入系统提示词用，按时间正序）
// 第 7 项：绑定 Vectorize 时优先「语义检索」（用当前用户消息做 query）；
//         未绑定/检索失败时回退到"最近 N 条"。
// 1.2.0：语义命中先结算 + 计 recall（每记忆每北京日最多 1 次）；回退最近 N 条不计命中；
//       归档（forgotten_at 非空）的记忆不注入；注入正文按 detail_clarity >= 0.3 决定全文或 gist。
export async function loadRecentMemories(env, userId, contact, queryText = '') {
  // 与 _lib.js 的 MEMORY_READ_MAX 保持一致（此处写 15 避免与 _lib 循环依赖取值）
  const MEMORY_READ_MAX_LOCAL = 15;
  const today = beijingDateKey();
  const ids = await searchMemoryIds(env, userId, contact, queryText, MEMORY_READ_MAX_LOCAL);

  if (ids && ids.length > 0) {
    try {
      const placeholders = ids.map(() => '?').join(', ');
      const rows = await env.DB.prepare(
        `SELECT ${MEMORY_ROW_COLUMNS} FROM memories
         WHERE user_id = ? AND contact_id = ? AND id IN (${placeholders})`
      ).bind(userId, contact, ...ids).all();
      const byId = new Map((rows.results || []).map((r) => [r.id, r]));
      const orderedRaw = ids.map((i) => byId.get(i)).filter(Boolean);
      if (orderedRaw.length > 0) {
        const settled = await settleMemoryRows(env, userId, contact, orderedRaw, today);
        const active = settled.filter((r) => !r.forgotten_at);
        const out = [];
        for (const row of active) {
          const res = await recallOneMemory(env, userId, contact, row, today);
          out.push({ ...res.row, _recalled: true, _recallApplied: res.applied });
        }
        if (out.length > 0) {
          return out.map((r) => ({ ...r, content: memoryPromptContent(r) }));
        }
      }
    } catch (e) {
      console.warn('按向量 id 读取记忆失败（回退最近记忆）:', e.message);
    }
  }

  // 2) 回退：最近 N 条（不计 recall）
  try {
    const rows = await env.DB.prepare(
      `SELECT ${MEMORY_ROW_COLUMNS} FROM memories
       WHERE user_id = ? AND contact_id = ? ORDER BY id DESC LIMIT ?`
    ).bind(userId, contact, MEMORY_READ_MAX_LOCAL).all();
    const settled = await settleMemoryRows(env, userId, contact, rows.results || [], today);
    const active = settled.filter((r) => !r.forgotten_at).slice(-MEMORY_READ_MAX_LOCAL).reverse();
    return active.map((r) => ({ ...r, content: memoryPromptContent(r) }));
  } catch (e) {
    console.warn('读取记忆失败:', e.message);
    return [];
  }
}
