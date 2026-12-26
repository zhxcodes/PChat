// functions/api/messages/stream.js
// GET /api/messages/stream?st=xxx&lastId=0
// SSE 实时推送新消息。EventSource 无法带 Authorization 头，因此用
// /api/auth/stream-token 签发的 60 秒单用途令牌（?st=）而不是长期会话 token（安全修复 P1-10）。
// 每 3 秒（带抖动）轮询一次 D1，推送 id 大于 lastId 的新消息，最长保持 25 秒后断开（浏览器自动重连）。
// 性能（P2-5）：间隔由 2 秒提高到 3 秒 + 抖动，单次连接 D1 读次数减少约 1/3。

import { json, getUserId } from '../../_lib.js';

// 轮询间隔：3 秒基线 + 0~1 秒抖动（避免多客户端同相位压 D1）
function pollDelay() {
  return 3000 + Math.floor(Math.random() * 1000);
}

export async function onRequestGet({ request, env, data }) {
  const userId = getUserId(data);
  if (!userId) return json({ error: '未登录' }, 401);

  const url = new URL(request.url);
  let lastId = parseInt(url.searchParams.get('lastId') || '0') || 0;

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (data) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        } catch (_) {}
      };

      const deadline = Date.now() + 25000;
      try {
        while (Date.now() < deadline) {
          const rows = await env.DB.prepare(
            `SELECT id, username, content, created_at, contact_type, contact_id
             FROM messages
             WHERE user_id = ? AND id > ?
             ORDER BY id ASC
             LIMIT 20`
          ).bind(userId, lastId).all();

          for (const msg of rows.results || []) {
            send(msg);
            if (msg.id > lastId) lastId = msg.id;
          }

          await new Promise((r) => setTimeout(r, pollDelay()));
        }
        try { controller.close(); } catch (_) {}
      } catch (err) {
        console.error('SSE 流错误:', err);
        try { controller.error(err); } catch (_) {}
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  });
}
