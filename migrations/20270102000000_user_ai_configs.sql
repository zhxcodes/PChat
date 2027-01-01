-- 用户多组 AI API 配置（1.2.0）
-- 每组配置 = 名称 + API 地址 + 模型 + 绑定到该地址的加密 API Key。
-- Key 仍用 SECRET_MASTER_KEY 派生密钥 AES-GCM 加密（与 user_secrets 同一套算法），
-- 只是从「每用户一个 Key」升级为「每用户多条配置，Key 绑定到具体 API 地址」。
CREATE TABLE IF NOT EXISTS user_ai_configs (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    api_base TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT 'deepseek-flash',
    key_ciphertext TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_user_ai_configs_user ON user_ai_configs(user_id);
