// functions/api/auth/stream-token.js
// GET /api/auth/stream-token —— 签发「60 秒单用途 SSE 令牌」（安全修复 P1-10）
// ------------------------------------------------------------
// 背景：浏览器 EventSource 不能自定义请求头，只能把凭证放进 URL，
// 而 URL 会进访问日志、Referer、浏览器历史 —— 长期会话 token 出现在那里等于泄露。
// 方案：用一次性的短期令牌替代。前端每次建立 SSE 连接前先来这里换一张 60 秒的票，
//       /api/_middleware.js 只接受 ?st= 形式的票，且只对 /api/messages/stream 生效。
// 认证由 /api/_middleware.js 统一处理（Bearer 头），本接口不接收 URL 凭证。

import { json, getUserId } from '../../_lib.js';

const STREAM_TOKEN_TTL = 60; // 秒
export const STREAM_TOKEN_PREFIX = 'stream_tok_';

export async function onRequestGet({ env, data }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const kv = env && env.PROMPTS_KV;
  if (!kv || typeof kv.put !== 'function') {
    return json({ error: '实时推送未配置存储' }, 503);
  }

  // 16 字节随机数（128 bit 熵），与会话 token 完全不同的命名空间
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

  await kv.put(`${STREAM_TOKEN_PREFIX}${token}`, String(userId), {
    expirationTtl: STREAM_TOKEN_TTL,
  });

  return json({ token, expires_in: STREAM_TOKEN_TTL });
}
