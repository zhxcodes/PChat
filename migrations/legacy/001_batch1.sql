-- ============================================================
-- 历史迁移 001：第一批（修 1~5 + 迁移 33）
-- ⚠️ 已归档：只用于「0.10 之前的老库」手工升级，不参与自动迁移、不写 d1_migrations。
--    原因：本文件是 ALTER TABLE 增量，在全新空库上会直接失败。全新库请用
--    migrations/20261120000000_baseline.sql（由 schema.sql 生成）。说明见 legacy/README.md。
-- 适用：已有数据库（D1 不支持 ALTER TABLE ADD COLUMN IF NOT EXISTS，
--       本文件为一次性迁移，不要重复执行）
-- 执行：
--   node node_modules/wrangler/bin/wrangler.js d1 execute PersonalChat --remote --file migrations/legacy/001_batch1.sql
--   （本地调试：把 --remote 换成 --local）
-- 全新部署无需执行本文件：基线迁移 / schema.sql 已包含全部字段与表。
-- ============================================================

-- ---------- 33-1. memories：情绪分析字段（第 17 项） ----------
ALTER TABLE memories ADD COLUMN emotion TEXT;
ALTER TABLE memories ADD COLUMN emotion_score REAL;

-- ---------- 33-2. chat_history：消息引用（第 21 项） ----------
ALTER TABLE chat_history ADD COLUMN reply_to INTEGER;

-- ---------- 33-3. contacts：心情 / 亲密度 / 归档（第 13、14、29 项） ----------
ALTER TABLE contacts ADD COLUMN mood TEXT;
ALTER TABLE contacts ADD COLUMN mood_updated_at DATETIME;
ALTER TABLE contacts ADD COLUMN intimacy INTEGER DEFAULT 0;
ALTER TABLE contacts ADD COLUMN archived INTEGER DEFAULT 0;

-- ---------- 33-4. 收藏表（第 23 项） ----------
CREATE TABLE IF NOT EXISTS favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    contact_id TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    note TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_favorites_user_contact ON favorites(user_id, contact_id);

-- ---------- 33-5. 表情反应表（第 24 项） ----------
CREATE TABLE IF NOT EXISTS reactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    emoji TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_reactions_message ON reactions(user_id, message_id);

-- ---------- 33-6. 待办/承诺表（第 18 项） ----------
CREATE TABLE IF NOT EXISTS commitments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    contact_id TEXT NOT NULL,
    content TEXT NOT NULL,
    due_at DATETIME,
    done INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_commitments_user_contact ON commitments(user_id, contact_id);

-- ---------- 33-7. 消息编辑历史表（第 25 项） ----------
CREATE TABLE IF NOT EXISTS message_edits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL,
    old_content TEXT,
    new_content TEXT,
    edited_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_message_edits_message ON message_edits(message_id);
