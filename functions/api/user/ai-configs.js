// functions/api/user/ai-configs.js
// ============================================================
// 用户的 AI API 地址配置（多组，1.2.0）
// ------------------------------------------------------------
// GET  /api/user/ai-configs  -> { configs: [...], legacyKeyConfigured }
// POST /api/user/ai-configs  -> { config }（新建：名称 + API 地址 + 模型，Key 单独绑定）
//
// 设计：
// - 先保存 API 地址（本接口），再到 PATCH /api/user/ai-configs/:id 绑定该地址的 Key；
// - 每人最多 AI_CONFIG_MAX 条；
// - 返回体永远不包含 Key 的密文或明文，只给 hasKey；
// - 旧版未绑定地址的单 Key（user_secrets 的 deepseek_api_key）继续读取，
//   并在 GET 里用 legacyKeyConfigured 提示，可迁移到任一配置（见 [id].js）。
// ============================================================

import { json, getUserId } from '../../_lib.js';
import {
  AI_CONFIG_MAX,
  newConfigId,
  validateApiBase,
  validateConfigName,
  validateModelName,
  publicAiConfig,
} from '../../_ai-configs.js';

export async function onRequestGet({ env, data }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  let rows = [];
  try {
    const res = await env.DB.prepare(
      'SELECT id, name, api_base, model, key_ciphertext, created_at, updated_at FROM user_ai_configs WHERE user_id = ? ORDER BY created_at ASC, id ASC'
    ).bind(userId).all();
    rows = res.results || [];
  } catch (e) {
    // 未执行迁移时表不存在：返回空列表，前端仍可展示旧版单一配置
    console.warn('读取用户 AI 配置失败（可能尚未迁移 user_ai_configs）:', e.message);
    rows = [];
  }

  let legacyKeyConfigured = false;
  try {
    const legacy = await env.DB.prepare(
      "SELECT 1 AS configured FROM user_secrets WHERE user_id = ? AND name = 'deepseek_api_key' LIMIT 1"
    ).bind(userId).first();
    legacyKeyConfigured = !!legacy;
  } catch (e) { legacyKeyConfigured = false; }

  return json({ configs: rows.map(publicAiConfig), legacyKeyConfigured });
}

export async function onRequestPost({ request, env, data }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ error: '请求体不是有效的 JSON' }, 400);
  }

  // 必须先在请求里给出 API 地址（Key 只能在地址已保存后绑定到该配置）
  const base = validateApiBase(body && body.apiBase);
  if (base.error) return json({ error: base.error }, 400);
  const name = validateConfigName(body && body.name, base.value);
  if (name.error) return json({ error: name.error }, 400);
  const model = validateModelName(body && body.model);
  if (model.error) return json({ error: model.error }, 400);

  let count = 0;
  try {
    const row = await env.DB.prepare('SELECT COUNT(*) AS c FROM user_ai_configs WHERE user_id = ?')
      .bind(userId).first();
    count = Number(row && row.c) || 0;
  } catch (e) {
    return json({ error: '服务端尚未执行 AI 配置数据迁移，请先应用 migrations' }, 503);
  }
  if (count >= AI_CONFIG_MAX) {
    return json({ error: `最多保存 ${AI_CONFIG_MAX} 个 API 地址，请先删除不用的配置` }, 400);
  }

  const id = newConfigId();
  const now = new Date().toISOString();
  try {
    const created = await env.DB.prepare(
      `INSERT INTO user_ai_configs (id, user_id, name, api_base, model, key_ciphertext, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
       RETURNING id, name, api_base, model, key_ciphertext, created_at, updated_at`
    ).bind(id, userId, name.value, base.value, model.value, now, now).first();
    return json({ config: publicAiConfig(created) }, 201);
  } catch (e) {
    console.error('保存用户 AI 配置失败:', e.message);
    return json({ error: '保存 API 地址失败' }, 500);
  }
}
