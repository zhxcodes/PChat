// functions/_ai-configs.js
// ============================================================
// 用户 AI 配置（user_ai_configs）共享校验与脱敏工具（1.2.0）
// ------------------------------------------------------------
// 每组配置绑定一个 API 地址；API Key 加密后只存在该配置行上（key_ciphertext），
// 因此「Key 绑定 API 地址」是数据层约束，而不是靠前端约定。
// 任何接口返回都只给 hasKey 布尔值，绝不返回密文或明文。
// ============================================================

export const AI_CONFIG_ID_RE = /^cfg_[a-zA-Z0-9]{8,48}$/;
export const AI_CONFIG_MAX = 20;
export const AI_NAME_MAX = 60;
export const AI_MODEL_MAX = 100;
export const AI_BASE_MAX = 500;
export const AI_KEY_MIN = 8;
export const AI_KEY_MAX = 512;
export const DEFAULT_AI_MODEL_NAME = 'deepseek-flash';

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const MODEL_RE = /^[A-Za-z0-9._:/-]{1,100}$/;

// 生成新的配置 id（crypto.randomUUID 不可用时退回 getRandomValues）
export function newConfigId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return 'cfg_' + crypto.randomUUID().replace(/-/g, '');
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return 'cfg_' + hex;
}

export function isValidConfigId(raw) {
  return AI_CONFIG_ID_RE.test(String(raw === null || raw === undefined ? '' : raw).trim());
}

// 校验并规范化 API 地址：仅 http/https、无账号密码、无查询串/锚点，去掉末尾斜杠
export function validateApiBase(raw) {
  const s = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!s) return { error: '请先填写 API 地址' };
  if (s.length > AI_BASE_MAX) return { error: `API 地址过长（最多 ${AI_BASE_MAX} 字符）` };
  if (CONTROL_CHARS_RE.test(s)) return { error: 'API 地址包含非法字符' };
  let u;
  try {
    u = new URL(s);
  } catch (e) {
    return { error: 'API 地址格式不正确（需以 http:// 或 https:// 开头）' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { error: 'API 地址只支持 http:// 或 https://' };
  }
  if (u.username || u.password) return { error: 'API 地址不能包含账号或密码' };
  if (u.search || u.hash) return { error: 'API 地址不能带查询参数或锚点' };
  return { value: s.replace(/\/+$/, '') };
}

// 配置名称：留空时用 API 地址的主机名兜底
export function validateConfigName(raw, apiBase) {
  let s = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!s) {
    try { s = new URL(apiBase).hostname.slice(0, AI_NAME_MAX); } catch (e) { s = ''; }
  }
  if (!s) s = '默认配置';
  if (s.length > AI_NAME_MAX) return { error: `配置名称最多 ${AI_NAME_MAX} 个字符` };
  if (CONTROL_CHARS_RE.test(s)) return { error: '配置名称包含非法字符' };
  return { value: s };
}

export function validateModelName(raw) {
  const s = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!s) return { value: DEFAULT_AI_MODEL_NAME };
  if (s.length > AI_MODEL_MAX) return { error: `模型名最多 ${AI_MODEL_MAX} 个字符` };
  if (!MODEL_RE.test(s)) return { error: '模型名包含不支持的字符（仅字母、数字、. _ : / -）' };
  return { value: s };
}

export function validateApiKey(raw) {
  const s = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!s) return { error: '请输入 API Key' };
  if (s.length < AI_KEY_MIN || s.length > AI_KEY_MAX) {
    return { error: `API Key 长度需为 ${AI_KEY_MIN}~${AI_KEY_MAX} 个字符` };
  }
  if (CONTROL_CHARS_RE.test(s)) return { error: 'API Key 包含非法字符' };
  return { value: s };
}

// 对外输出：绝不包含 key_ciphertext
export function publicAiConfig(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    apiBase: row.api_base,
    model: row.model || DEFAULT_AI_MODEL_NAME,
    hasKey: !!row.key_ciphertext,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}
