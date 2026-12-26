-- 20261205000000_rate_limits.sql
-- ============================================================
-- 原子限流计数器（安全修复 P1-4）
-- ------------------------------------------------------------
-- 背景：原先限流用 KV 的 get → +1 → put 三步实现，非原子：
--       并发请求会同时读到同一个旧值，导致「30 次并发全部通过」。
--       改为 D1 单条条件 UPSERT（见 functions/_lib.js 的 rateLimitHit），
--       SQLite 写入串行化，计数天然准确。
--
-- 表设计：固定窗口计数。bucket 是限流维度（如 login_ip_1.2.3.4、ai_u_12），
--        window_start 是窗口起点（epoch 毫秒，对齐到窗口长度）。
--        窗口过期时无需清理：UPSERT 直接把 count 重置为 1 并改写 window_start，
--        过期行由下方清理语句定期回收即可。
-- ============================================================

CREATE TABLE IF NOT EXISTS rate_limits (
    bucket       TEXT PRIMARY KEY,          -- 限流维度（IP / 用户 / 系统 Key 等）
    window_start INTEGER NOT NULL,          -- 当前窗口起点（epoch ms）
    count        INTEGER NOT NULL DEFAULT 0,-- 窗口内已计数
    updated_at   INTEGER NOT NULL           -- 最近一次写入（epoch ms，用于清理）
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_updated ON rate_limits(updated_at);
