# migrations/legacy/ —— 历史增量（已移出迁移序列）

这里的两个文件是 `d1_migrations` 账本出现**之前**的历史迁移：

| 文件 | 内容 | 幂等性 |
|---|---|---|
| `001_batch1.sql` | 给 `memories` / `chat_history` / `contacts` 加列，建收藏、表情、承诺、编辑历史表 | ❌ 不可重复执行（`ALTER TABLE ADD COLUMN`） |
| `002_security_and_audit.sql` | 给 `users` 加 `role` / `status`，建 `app_settings`、`user_secrets`、`user_usage`、`invite_codes`、`login_logs`、`admin_logs` | ❌ 同上 |

## 为什么移到这里

wrangler 只会执行 `migrations/` **顶层**的 `*.sql`（glob 是 `*.sql`，不跨目录），
所以本目录里的文件不会进入迁移序列。

必须移走的原因：这两个文件以 `ALTER TABLE` 开头，在**全新空库**上会直接失败
（`no such table: memories`），而 1.0 起全新部署由
`migrations/20261120000000_baseline.sql` 一条基线建出完整结构。
如果它们留在顶层，每一台新 fork 的第一次自动迁移都会失败。

## 什么时候需要它们

只有当你的库**早于 0.10 版本**（`users` 表里没有 `role` / `status` 列）时才需要手工执行：

```bash
# 先确认：没有 role 列才需要往下做
npx wrangler d1 execute PersonalChat --remote --command "PRAGMA table_info(users)"

# 逐个执行（只执行一次，重复执行会报 duplicate column name）
npx wrangler d1 execute PersonalChat --remote --file migrations/legacy/001_batch1.sql
npx wrangler d1 execute PersonalChat --remote --file migrations/legacy/002_security_and_audit.sql

# 然后再走正常迁移流程，把账本补齐（基线对老库是空操作）
npx wrangler d1 migrations apply DB --remote --force
```

这些文件**不写账本**（它们是用 `d1 execute` 跑的），所以不要指望在 `d1_migrations` 里看到它们。
这也是为什么它们只作留档，不参与自动迁移。

## 不要把它们放回顶层

Wrangler 会按**文件名顺序**执行 `migrations/` 顶层的所有 `*.sql`；
把它们放回去，等于让每次全新部署都先跑一遍会失败的 `ALTER TABLE`。
历史文件的用途只有「老库手工升级」这一种。
