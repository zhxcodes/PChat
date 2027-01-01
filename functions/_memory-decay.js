// functions/_memory-decay.js
// ============================================================
// 角色记忆的「遗忘曲线」纯函数（1.2.0）
// ------------------------------------------------------------
// 这里只放不依赖 D1 / Vectorize / 网络的纯计算：
//   - 初始重要度 / 稳定度 / 鲜活度（提取或手动新增时赋值）
//   - 指数衰减（Ebbinghaus）与要点 / 细节分化
//   - 语义命中（recall）的间隔效应、再巩固与确定性重构
//   - 用户确认（reinforce）的加固
//   - 新记忆写入后的干扰抑制（倒摄抑制）惩罚与目标筛选
//   - clarity 分级 classifyClarity
// 数据库写入与 Vectorize 调用统一放在 _lib.js 的编排函数里；
// 前端只展示后端返回的 clarity / 分级，不自行重算。
// ============================================================

export const MEMORY_CLARITY_MIN = 0.05;
export const MEMORY_CLARITY_MAX = 1;
export const MEMORY_STABILITY_MAX = 0.95;
export const MEMORY_DECAY_FLOOR = 0.05;
export const MEMORY_FORGET_THRESHOLD = 0.10;
export const MEMORY_DETAIL_FOLD_THRESHOLD = 0.3;
export const MEMORY_INTERFERENCE_THRESHOLD = 0.80;
export const MEMORY_INTERFERENCE_LIMIT = 3;
export const MEMORY_IMPORTANCE_KEYWORDS = /记住|别忘|不要忘|牢记|永远|重要/;
export const MEMORY_AFFIRMATION = /(?:^|[^不没])(对(?:啊|呀|的)?|是的|没错|我记得|我之前说过)/;

export const CLARITY_LEVEL_LABELS = {
  fresh: '鲜活',
  fading: '衰减中',
  critical: '濒临遗忘',
  forgotten: '已遗忘',
};

export function clampNum(value, min, max, fallback = min) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// 北京时间（Asia/Shanghai，UTC+8）日期键 YYYY-MM-DD
export function beijingDateKey(date = new Date()) {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// 北京时间日期时间串 YYYY-MM-DD HH:mm:ss（用于 memory_access_log.created_at）
export function beijingDateTime(date = new Date()) {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

// 两个 YYYY-MM-DD 日期键之间的天数差（today - from）；非法输入返回 0
export function daysBetweenDateKeys(fromKey, toKey) {
  if (!fromKey || !toKey) return 0;
  const a = String(fromKey).slice(0, 10);
  const b = String(toKey).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b)) return 0;
  const ta = Date.parse(a + 'T00:00:00Z');
  const tb = Date.parse(b + 'T00:00:00Z');
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return 0;
  return Math.round((tb - ta) / (24 * 60 * 60 * 1000));
}

// 情绪强度安全归一到 [0,1]；null / 非数值按中性 0.4（禁止直接参与乘法）
export function normalizeEmotionScore(emotionScore) {
  if (emotionScore === null || emotionScore === undefined || emotionScore === '') return 0.4;
  const n = Number(emotionScore);
  if (!Number.isFinite(n)) return 0.4;
  return clampNum(n, 0, 1, 0.4);
}

export function hasImportanceKeyword(text) {
  return MEMORY_IMPORTANCE_KEYWORDS.test(String(text || ''));
}

// 初始重要度：0.30 + 0.55 * e，钳到 [0.30, 0.95]；关键词命中取 max(..., 0.90)
export function computeImportance(emotionScore, text = '') {
  const e = normalizeEmotionScore(emotionScore);
  let importance = clampNum(0.30 + 0.55 * e, 0.30, 0.95, 0.30);
  if (hasImportanceKeyword(text)) importance = Math.max(importance, 0.90);
  return importance;
}

// 初始稳定度（衰减阻抗）：0.15 + 0.25 * e + 0.60 * importance，钳到 [0, 0.95]；
// 关键词命中取 max(..., 0.92)
export function computeStability(emotionScore, importance, text = '') {
  const e = normalizeEmotionScore(emotionScore);
  const imp = clampNum(importance, 0, 1, 0.5);
  let stability = clampNum(0.15 + 0.25 * e + 0.60 * imp, 0, MEMORY_STABILITY_MAX, 0.15);
  if (hasImportanceKeyword(text)) stability = Math.max(stability, 0.92);
  return Math.min(MEMORY_STABILITY_MAX, stability);
}

export function fallbackGist(text) {
  return String(text || '').trim().slice(0, 60);
}

// 新记忆（提取或手动新增）的一次性初始字段
// manual=true：importance 默认 0.75（关键词命中仍可提升到 0.90），emotion 缺失按 0.4
export function buildInitialMemoryFields(opts = {}) {
  const text = String(opts.text || '').trim();
  const emotionScore = opts.emotionScore;
  let importance;
  if (opts.manual) {
    importance = 0.75;
    if (hasImportanceKeyword(text)) importance = Math.max(importance, 0.90);
  } else {
    importance = computeImportance(emotionScore, text);
  }
  const stability = computeStability(emotionScore, importance, text);
  const gist = String(opts.gist || '').trim().slice(0, 120) || fallbackGist(text);
  const today = opts.today || beijingDateKey();
  return {
    importance,
    stability,
    clarity: 1.0,
    detail_clarity: 1.0,
    access_count: 0,
    reinforcement_count: 0,
    pinned: 0,
    last_decayed_at: today,
    last_accessed_at: null,
    forgotten_at: null,
    gist,
  };
}

// 衰减率 k = 0.08 * (1 - stability)^2 * (1 - 0.12 * min(access_count, 6))
// 先把 stability 钳到 [0, 0.95]，保证 k ∈ (0, 0.08]
export function decayRate(stability, accessCount = 0) {
  const s = clampNum(stability, 0, MEMORY_STABILITY_MAX, 0.4);
  const hits = Math.min(Math.max(Math.round(Number(accessCount) || 0), 0), 6);
  const k = 0.08 * Math.pow(1 - s, 2) * (1 - 0.12 * hits);
  return clampNum(k, 0.000001, 0.08, 0.000001);
}

// 细节衰减率 k_detail = min(0.25, 3 * k)
export function detailDecayRate(k) {
  const base = Number(k);
  if (!Number.isFinite(base) || base <= 0) return 0;
  return Math.min(0.25, 3 * base);
}

// 惰性按日结算（闭式 O(1)，不设 N 上限）
// - days <= 0：不衰减、不推进日期（返回原值）
// - pinned = 1：clarity / detail_clarity 不变，但 last_decayed_at 照常推进（避免解除钉住后补扣）
// - forgotten_at 非空：已归档不再结算
// 返回需要写回的记忆字段；是否写回由调用方判断（days > 0 且未归档）
export function applyMemoryDecay(row, days, today = null) {
  const src = row || {};
  const clarity0 = clampNum(src.clarity, MEMORY_CLARITY_MIN, 1, 1);
  const detail0 = clampNum(src.detail_clarity, MEMORY_CLARITY_MIN, 1, 1);
  const last = src.last_decayed_at || null;
  const n = Number(days);
  if (!Number.isFinite(n) || n <= 0) {
    return { clarity: clarity0, detail_clarity: detail0, last_decayed_at: last };
  }
  if (src.forgotten_at) {
    return { clarity: clarity0, detail_clarity: detail0, last_decayed_at: last };
  }
  if (Number(src.pinned) === 1) {
    return {
      clarity: clarity0,
      detail_clarity: detail0,
      last_decayed_at: today || last,
    };
  }
  const k = decayRate(src.stability, src.access_count);
  const kd = detailDecayRate(k);
  const clarity = MEMORY_DECAY_FLOOR + (clarity0 - MEMORY_DECAY_FLOOR) * Math.pow(1 - k, n);
  const detail = MEMORY_DECAY_FLOOR + (detail0 - MEMORY_DECAY_FLOOR) * Math.pow(1 - kd, n);
  return {
    clarity: clampNum(clarity, MEMORY_CLARITY_MIN, 1, MEMORY_CLARITY_MIN),
    detail_clarity: clampNum(detail, MEMORY_CLARITY_MIN, 1, MEMORY_CLARITY_MIN),
    last_decayed_at: today || last,
  };
}

// clarity 分级：>=0.7 鲜活；>=0.3 衰减中；>=0.1 濒临遗忘；<0.1 或已归档 = 已遗忘
export function classifyClarity(clarity, forgottenAt = null) {
  if (forgottenAt) return 'forgotten';
  const c = Number(clarity);
  if (!Number.isFinite(c) || c < 0.1) return 'forgotten';
  if (c >= 0.7) return 'fresh';
  if (c >= 0.3) return 'fading';
  return 'critical';
}

// 召回间隔：last_accessed_at 为空 → 0；否则距今天数，封顶 365
export function recallIntervalDays(lastAccessedAt, todayKey) {
  if (!lastAccessedAt) return 0;
  const days = daysBetweenDateKeys(lastAccessedAt, todayKey);
  if (!Number.isFinite(days) || days <= 0) return 0;
  return Math.min(days, 365);
}

// 语义命中后的增益（调用前应已把该行结算到当天）
// - 间隔效应：stability += 0.04 * (1 - stability) * (0.5 + 0.5 * min(interval/30, 1))，封顶 0.95
// - 要点鲜活度：clarity += 0.15 * (1 - clarity)
// - 细节鲜活度：detail_clarity += 0.08 * (1 - detail_clarity)
// - 再巩固 / 重构：结算后、召回增益前 detail_clarity < 0.3 且 access_count >= 2（已想起至少两次），
//   用 gist 精简 content 并写 memory_edits(reason='reconsolidation')，detail_clarity = 0.3
export function applyRecallGain(row, today = null) {
  const src = row || {};
  const todayKey = today || beijingDateKey();
  const accessBefore = Math.max(0, Math.round(Number(src.access_count) || 0));
  const interval = recallIntervalDays(src.last_accessed_at, todayKey);
  const stability0 = clampNum(src.stability, 0, MEMORY_STABILITY_MAX, 0.4);
  const clarity0 = clampNum(src.clarity, MEMORY_CLARITY_MIN, 1, 1);
  const preDetail = clampNum(src.detail_clarity, MEMORY_CLARITY_MIN, 1, 1);

  const stability = Math.min(
    MEMORY_STABILITY_MAX,
    stability0 + 0.04 * (1 - stability0) * (0.5 + 0.5 * Math.min(interval / 30, 1))
  );
  const clarity = Math.min(1, clarity0 + 0.15 * (1 - clarity0));
  const detailGained = Math.min(1, preDetail + 0.08 * (1 - preDetail));

  const gist = String(src.gist || '').trim();
  let detailClarity = detailGained;
  let content = src.content;
  let reconsolidated = null;
  if (preDetail < MEMORY_DETAIL_FOLD_THRESHOLD && accessBefore >= 2 && gist) {
    // 确定性的再巩固重构：不引入随机数，保证单测可重复
    reconsolidated = {
      old_content: String(src.content || ''),
      new_content: gist,
      reason: 'reconsolidation',
    };
    content = gist;
    detailClarity = MEMORY_DETAIL_FOLD_THRESHOLD;
  }

  return {
    access_count: accessBefore + 1,
    last_accessed_at: todayKey,
    last_decayed_at: todayKey,
    stability,
    clarity,
    detail_clarity: detailClarity,
    content,
    gist: src.gist,
    interval_days: interval,
    reconsolidated,
  };
}

// 用户再次提及 / 确认（零 LLM）：较语义命中更直接的加固
export function applyReinforcementGain(row, today = null) {
  const src = row || {};
  const todayKey = today || beijingDateKey();
  const stability0 = clampNum(src.stability, 0, MEMORY_STABILITY_MAX, 0.4);
  const clarity0 = clampNum(src.clarity, MEMORY_CLARITY_MIN, 1, 1);
  return {
    reinforcement_count: Math.max(0, Math.round(Number(src.reinforcement_count) || 0)) + 1,
    stability: Math.min(MEMORY_STABILITY_MAX, stability0 + 0.02),
    clarity: Math.min(1, clarity0 + 0.15 * (1 - clarity0)),
    last_decayed_at: todayKey,
  };
}

// 判断用户消息是否包含肯定 / 确认语义
export function isAffirmation(text) {
  return MEMORY_AFFIRMATION.test(String(text || ''));
}

// 干扰抑制（倒摄抑制）：对相似旧记忆一次性惩罚 clarity = max(0.05, clarity - 0.06 * similarity)
export function applyInterferencePenalty(clarity, similarity) {
  const c = clampNum(clarity, MEMORY_CLARITY_MIN, 1, 1);
  const sim = clampNum(similarity, 0, 1, 0);
  return Math.max(MEMORY_DECAY_FLOOR, c - 0.06 * sim);
}

// 从 Vectorize 命中结果里挑出需要惩罚的旧记忆：相似度 >= 0.80、排除自身、至多 3 条（按相似度降序）
export function pickInterferenceTargets(matches, newMemoryId, opts = {}) {
  const threshold = opts.threshold === undefined ? MEMORY_INTERFERENCE_THRESHOLD : Number(opts.threshold);
  const limit = opts.limit === undefined ? MEMORY_INTERFERENCE_LIMIT : Number(opts.limit);
  const selfId = Number(newMemoryId);
  const seen = new Set();
  const out = [];
  for (const m of Array.isArray(matches) ? matches : []) {
    if (!m) continue;
    const id = Number(m.metadata && m.metadata.memoryId !== undefined ? m.metadata.memoryId : m.id);
    if (!Number.isInteger(id) || id <= 0 || id === selfId) continue;
    const score = Number(m.score);
    if (!Number.isFinite(score) || score < threshold) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, similarity: clampNum(score, 0, 1, 0) });
  }
  out.sort((a, b) => b.similarity - a.similarity);
  return limit > 0 ? out.slice(0, limit) : [];
}

// 注入系统提示词时使用的正文：
// detail_clarity >= 0.3 才注入正文全文，否则优先 gist（为空回退正文前 60 字）
export function memoryPromptContent(row) {
  const src = row || {};
  const detail = clampNum(src.detail_clarity, MEMORY_CLARITY_MIN, 1, 1);
  if (detail >= MEMORY_DETAIL_FOLD_THRESHOLD) return String(src.content || '');
  const gist = String(src.gist || '').trim();
  return gist || fallbackGist(src.content);
}

// 详情面板正文显示级别：>=0.3 全文；>=0.1 折叠（仍可展开）；<0.1 只显示要点
export function detailVisibility(detailClarity) {
  const d = clampNum(detailClarity, MEMORY_CLARITY_MIN, 1, 1);
  if (d >= MEMORY_DETAIL_FOLD_THRESHOLD) return 'full';
  if (d >= 0.1) return 'folded';
  return 'gist-only';
}
