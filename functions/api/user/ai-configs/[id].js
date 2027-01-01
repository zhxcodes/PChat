// functions/api/user/ai-configs/[id].js
// ============================================================
// 单条 AI 配置：更新地址/名称/模型、绑定或清除该地址的 API Key、删除配置（1.2.0）
// ------------------------------------------------------------
// PATCH /api/user/ai-configs/:id
//   body 可含：name / apiBase / model / api_key / clear_key / adopt_legacy_key
//   - api_key 非空：加密后写入本配置（需管理员开启 user_api_key_enabled），
//     即「Key 绑定当前配置的 API 地址」；
//   - clear_key: true：只清除本配置的 Key；
//   - adopt_legacy_key: true：把旧版 user_secrets 里的单 Key 密文复制到本配置
//     （服务端内部搬运密文，不经过浏览器，不暴露明文）。
// DELETE /api/user/ai-configs/:id -> 删除配置及其绑定的 Key
// 全部按 (id, user_id) 双重限定，跨用户访问一律 404。
// ============================================================

import {
  json,
  getUserId,
  getAppSettings,
  isSettingEnabled,
  encryptSecret,
  USER_API_KEY_NAME,
} from '../../../_lib.js';
import {
  isValidConfigId,
  validateApiBase,
  validateConfigName,
  validateModelName,
  validateApiKey,
  publicAiConfig,
} from '../../../_ai-configs.js';

const SELECT_COLS = 'id, name, api_base, model, key_ciphertext, created_at, updated_at';

async function loadOwned(env, userId, id) {
  return env.DB.prepare(
    `SELECT ${SELECT_COLS} FROM user_ai_configs WHERE id = ? AND user_id = ?`
  ).bind(id, userId).first();
}

export async function onRequestPatch({ request, env, data, params }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);
  const id = String((params && params.id) || '').trim();
  if (!isValidConfigId(id)) return json({ error: '配置 id 不合法' }, 400);

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ error: '请求体不是有效的 JSON' }, 400);
  }
  if (!body || typeof body !== 'object') return json({ error: '请求体格式不正确' }, 400);

  let row;
  try {
    row = await loadOwned(env, userId, id);
  } catch (e) {
    return json({ error: '服务端尚未执行 AI 配置数据迁移，请先应用 migrations' }, 503);
  }
  if (!row) return json({ error: '配置不存在' }, 404);

  const sets = [];
  const vals = [];

  if (body.apiBase !== undefined) {
    const base = validateApiBase(body.apiBase);
    if (base.error) return json({ error: base.error }, 400);
    sets.push('api_base = ?');
    vals.push(base.value);
  }
  if (body.name !== undefined) {
    const effectiveBase = body.apiBase !== undefined ? String(body.apiBase) : row.api_base;
    const name = validateConfigName(body.name, effectiveBase);
    if (name.error) return json({ error: name.error }, 400);
    sets.push('name = ?');
    vals.push(name.value);
  }
  if (body.model !== undefined) {
    const model = validateModelName(body.model);
    if (model.error) return json({ error: model.error }, 400);
    sets.push('model = ?');
    vals.push(model.value);
  }

  if (body.api_key !== undefined && body.api_key !== null && String(body.api_key).trim() !== '') {
    const settings = await getAppSettings(env);
    if (!isSettingEnabled(settings, 'user_api_key_enabled')) {
      return json({ error: '自定义 API Key 功能已被管理员关闭' }, 403);
    }
    const key = validateApiKey(body.api_key);
    if (key.error) return json({ error: key.error }, 400);
    let cipher;
    try {
      cipher = await encryptSecret(env, key.value);
    } catch (e) {
      console.error('加密配置 API Key 失败:', e.message);
      return json({ error: '服务端未配置加密主密钥，暂时无法保存 API Key' }, 500);
    }
    sets.push('key_ciphertext = ?');
    vals.push(cipher);
  } else if (body.clear_key === true) {
    sets.push('key_ciphertext = NULL');
  } else if (body.adopt_legacy_key === true) {
    let legacy = null;
    try {
      legacy = await env.DB.prepare(
        'SELECT ciphertext FROM user_secrets WHERE user_id = ? AND name = ? LIMIT 1'
      ).bind(userId, USER_API_KEY_NAME).first();
    } catch (e) { legacy = null; }
    if (!legacy || !legacy.ciphertext) return json({ error: '没有可迁移的旧版 API Key' }, 404);
    sets.push('key_ciphertext = ?');
    vals.push(legacy.ciphertext);
  }

  if (!sets.length) return json({ error: '没有需要更新的字段' }, 400);

  sets.push('updated_at = ?');
  vals.push(new Date().toISOString());
  vals.push(id, userId);

  try {
    const updated = await env.DB.prepare(
      `UPDATE user_ai_configs SET ${sets.join(', ')} WHERE id = ? AND user_id = ? RETURNING ${SELECT_COLS}`
    ).bind(...vals).first();
    if (!updated) return json({ error: '配置不存在' }, 404);
    // 旧版单 Key 迁移成功后移除旧记录，避免界面上一直提示「旧版 Key 未绑定地址」
    if (body.adopt_legacy_key === true && body.api_key === undefined) {
      try {
        await env.DB.prepare('DELETE FROM user_secrets WHERE user_id = ? AND name = ?')
          .bind(userId, USER_API_KEY_NAME).run();
      } catch (e) { /* 忽略：旧行残留不影响功能 */ }
    }
    return json({ config: publicAiConfig(updated) });
  } catch (e) {
    console.error('更新用户 AI 配置失败:', e.message);
    return json({ error: '更新配置失败' }, 500);
  }
}

export async function onRequestDelete({ env, data, params }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);
  const id = String((params && params.id) || '').trim();
  if (!isValidConfigId(id)) return json({ error: '配置 id 不合法' }, 400);

  try {
    const res = await env.DB.prepare('DELETE FROM user_ai_configs WHERE id = ? AND user_id = ?')
      .bind(id, userId).run();
    if (!res || !res.meta || !res.meta.changes) return json({ error: '配置不存在' }, 404);
    return json({ success: true, id });
  } catch (e) {
    return json({ error: '服务端尚未执行 AI 配置数据迁移，请先应用 migrations' }, 503);
  }
}
