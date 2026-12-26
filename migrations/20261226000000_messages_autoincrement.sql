-- 20261226000000_messages_autoincrement.sql
-- ============================================================
-- messages.id 改为 AUTOINCREMENT（修复 P1-3）
-- ------------------------------------------------------------
-- 原表为 INTEGER PRIMARY KEY（不含 AUTOINCREMENT）：删除当前最大 id 的行后，
-- SQLite 会把该 id 再次分配给下一条消息。SSE / 长轮询均以 id > lastId 为游标，
-- 游标复用会导致新消息被漏推，或旧游标误把旧消息当新消息重复推送。
-- 做法：建新表 → 拷贝全部数据（保留原 id）→ 删旧表 → 改名 → 重建索引。
-- 说明：messages 没有其他表的外键引用，可直接重建；显式插入 id 会自动把
--       sqlite_sequence 推到当前最大 id，不会低于既有权游标。
-- ============================================================

DROP TABLE IF EXISTS messages_new;

CREATE TABLE messages_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    contact_type TEXT DEFAULT 'user',
    contact_id TEXT DEFAULT 'default',
    user_id INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);

INSERT INTO messages_new (id, username, content, created_at, contact_type, contact_id, user_id)
SELECT id, username, content, created_at, contact_type, contact_id, user_id FROM messages;

DROP TABLE messages;
ALTER TABLE messages_new RENAME TO messages;

CREATE INDEX IF NOT EXISTS idx_messages_user_contact ON messages(user_id, contact_type, contact_id);
