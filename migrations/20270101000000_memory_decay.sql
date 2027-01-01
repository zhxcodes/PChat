-- 20270101000000_memory_decay.sql
-- 1.2.0 角色可视化记忆：遗忘曲线字段 + 纠错留档 + 访问日志
-- 说明：
--   - 只在 memories 表上新增列（带默认值，旧数据可直接读取），不改基线迁移；
--   - memory_access_log 是「命中节流 / 最近访问 / 审计」的权威记录，
--     memories.access_count / reinforcement_count 只是缓存计数。

ALTER TABLE memories ADD COLUMN importance REAL NOT NULL DEFAULT 0.5;
ALTER TABLE memories ADD COLUMN stability REAL NOT NULL DEFAULT 0.4;
ALTER TABLE memories ADD COLUMN clarity REAL NOT NULL DEFAULT 1.0;
ALTER TABLE memories ADD COLUMN access_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memories ADD COLUMN reinforcement_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memories ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memories ADD COLUMN last_decayed_at TEXT;
ALTER TABLE memories ADD COLUMN last_accessed_at TEXT;
ALTER TABLE memories ADD COLUMN forgotten_at TEXT;
ALTER TABLE memories ADD COLUMN gist TEXT;
ALTER TABLE memories ADD COLUMN detail_clarity REAL NOT NULL DEFAULT 1.0;

-- 旧记忆从迁移当天开始结算，避免 last_decayed_at 为空导致永不衰减
UPDATE memories SET last_decayed_at = date('now', '+8 hours') WHERE last_decayed_at IS NULL;
UPDATE memories SET gist = substr(content, 1, 60) WHERE gist IS NULL OR gist = '';

-- 纠错 / 再巩固留档
CREATE TABLE IF NOT EXISTS memory_edits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    memory_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    old_content TEXT NOT NULL,
    new_content TEXT NOT NULL,
    reason TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_memory_edits_memory ON memory_edits(memory_id, id);
CREATE INDEX IF NOT EXISTS idx_memory_edits_user ON memory_edits(user_id, memory_id);

-- 语义命中 / 用户确认日志（kind: recall / reinforce）
CREATE TABLE IF NOT EXISTS memory_access_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    memory_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    contact_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('recall', 'reinforce')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_memory_access_memory_kind_day ON memory_access_log(memory_id, kind, created_at);
CREATE INDEX IF NOT EXISTS idx_memory_access_user_contact ON memory_access_log(user_id, contact_id, created_at);
