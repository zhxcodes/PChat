-- ============================================================
-- 历史迁移 002：多用户安全架构 Phase 1（用户角色/状态 + 安全与审计表）
-- ⚠️ 已归档：只用于「0.10 之前的老库」手工升级，不参与自动迁移、不写 d1_migrations。
--    原因：以 ALTER TABLE 开头，全新空库会失败；全新库请用
--    migrations/20261120000000_baseline.sql。说明见 legacy/README.md。
-- ============================================================
-- 适用：已有数据库（含已执行过 001_batch1.sql 的库）。
-- 执行（只执行一次；D1 不支持 ADD COLUMN IF NOT EXISTS）：
--   远程：node node_modules/wrangler/bin/wrangler.js d1 execute PersonalChat --remote --file migrations/legacy/002_security_and_audit.sql
--   本地：node node_modules/wrangler/bin/wrangler.js d1 execute PersonalChat --local  --file migrations/legacy/002_security_and_audit.sql
--
-- 幂等性说明：本文件里的 ALTER TABLE 只能执行一次（重复执行会报
--   "duplicate column name: role"）。若不确定是否执行过，先查：
--   node node_modules/wrangler/bin/wrangler.js d1 execute PersonalChat --remote \
--     --command "PRAGMA table_info(users)"
--   已存在 role / status 列则跳过前两条 ALTER，其余 CREATE 语句可重复执行。
--
-- 全新部署无需执行本文件：基线迁移 / schema.sql 已包含全部字段与表。
-- ============================================================

-- ---------- 002-1. users：角色与状态（多用户权限的最小基石） ----------
-- role：'user'（普通用户）/ 'admin'（管理员）；存量账号一律先降为普通用户。
-- status：'active'（正常）/ 'disabled'（停用）/ 'banned'（封禁）。
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user';
ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active';

CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, status);

-- ---------- 002-2. 存量管理员认领 ----------
-- 旧版项目只有一个 admin 账号，升级后需要保留其管理能力（否则升级后无人能进后台）。
-- ⚠️ 该账号极可能仍在使用默认密码 admin123：迁移完成后请立即修改密码。
--    如需先停用该账号，把下面语句改成 role = 'user', status = 'disabled'。
UPDATE users SET role = 'admin' WHERE username = 'admin';

-- 可选（有锁定风险，按需手工执行）：让默认密码立即失效。
-- 执行后该账号无法登录，直到通过 Phase 2 的「重置密码 / 首个管理员」流程重新设置哈希。
-- UPDATE users SET password_hash = 'disabled' WHERE username = 'admin';

-- ---------- 002-3. 应用级配置表 ----------
-- 默认值集中维护在 functions/_lib.js 的 DEFAULT_APP_SETTINGS，本表无需预置数据。
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- ---------- 002-4. 用户级密钥表（AES-GCM 密文） ----------
CREATE TABLE IF NOT EXISTS user_secrets (
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, name),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- ---------- 002-5. 用户用量表（按天累计 token） ----------
CREATE TABLE IF NOT EXISTS user_usage (
    user_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    tokens_used INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, date),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_user_usage_date ON user_usage(date);

-- ---------- 002-6. 邀请码表 ----------
CREATE TABLE IF NOT EXISTS invite_codes (
    code TEXT PRIMARY KEY,
    created_by INTEGER,
    used_by INTEGER,
    expires_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (used_by) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_invite_codes_used_by ON invite_codes(used_by);

-- ---------- 002-7. 登录日志表（审计，不加外键以保留历史） ----------
CREATE TABLE IF NOT EXISTS login_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    ip TEXT,
    user_agent TEXT,
    status TEXT NOT NULL,
    reason TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_login_logs_created_at ON login_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_logs_user ON login_logs(user_id, created_at DESC);

-- ---------- 002-8. 管理员操作审计表（不加外键以保留历史） ----------
CREATE TABLE IF NOT EXISTS admin_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER NOT NULL,
    action TEXT NOT NULL,
    target TEXT,
    ip TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_admin_logs_created_at ON admin_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_logs_admin ON admin_logs(admin_id, id);
