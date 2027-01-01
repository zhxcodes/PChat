<div align="center">

# PChat

**自托管的 AI 角色对话站点 · Cloudflare Pages（Direct Upload）+ Functions · 数据留在自有 Cloudflare 账号**

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0)
[![Cloudflare Pages](https://img.shields.io/badge/Cloudflare-Pages-orange)](https://pages.cloudflare.com/)
[![Version](https://img.shields.io/badge/version-1.2.3-green)](update_log/1.X/1.2.md)

[文档](https://bypc.us.ci/docs/) · [部署指南](https://bypc.us.ci/docs/deploy) · [数据库与迁移](https://bypc.us.ci/docs/database) · [快速上手指南](https://bypc.us.ci/docs/getting-started)

</div>

PChat 为自托管的多用户 AI 角色对话站点，运行于 Cloudflare Pages 与 Functions。数据存储于自有 D1，缓存使用 KV，对话内容由 DeepSeek 或任意兼容 OpenAI 的接口生成。

从 **1.0** 起，部署与数据库升级统一由 GitHub Actions 编排：推送代码后依次「检查 Pages 项目 → 按配置应用 D1 迁移 → 构建 → Direct Upload 部署」。日常使用者不需要安装 Node.js、wrangler，也不需要执行任何 SQL。未配置 `D1_DATABASE_ID` 时会明确跳过迁移，因此首次部署前应核对该 Secret。

## 功能范围

- **导演词与安全词**：导演词仅对单轮生成生效，不进入聊天历史；消息命中安全词时中止角色扮演，并跳过记忆注入。
- **长期记忆与承诺追踪**：按记忆窗口自动提炼长期记忆并附带情绪标签；未完成的承诺持续注入系统提示词。绑定 Vectorize 时启用语义检索，未绑定时回退为最近记忆。
- **心情与亲密度**：每轮对话由 Workers AI 判定心情标签；亲密度按「刚认识 / 熟悉 / 亲近 / 亲密」映射后注入提示词。
- **对话重放与分享卡片**：按日期重播对话；分享卡片在浏览器本地由 Canvas 绘制为 PNG。
- **外观与玩法中心（`/studio`）**：配色、背景纹理、氛围粒子、场景预设、排版、朗读、命令面板，支持实时预览。
- **账户与偏好（`/account`）**：个人资料与密码、多组 API 地址与模型、绑定到地址的加密 API Key、消息接收模式、偏好与安全词、登录日志；独立分区读写与保存反馈。
- **角色工作台（`/role?contact=...`）与可视化记忆**：角色基础参数 / 人设安全 / 记忆星云；记忆按遗忘曲线惰性衰减、支持语义命中加固、用户确认、干扰抑制、归档恢复与修订历史。
- **多用户与安全**：PBKDF2 密码哈希、AES-GCM 加密用户 Key、CORS 白名单、数据按 `user_id` 隔离、登录审计与限流。

## 仓库内容

| 路径 | 内容 |
|---|---|
| `static/` | 前端源码与文档发布产物（登录页、聊天页、账户与偏好、角色工作台、外观中心、管理后台） |
| `functions/` | Pages Functions，全部 `/api/*` 接口；部署时由 Wrangler 自动打包 |
| `migrations/` | D1 迁移（冻结基线 + 增量），由 Actions 按配置执行并写入 `d1_migrations` 账本 |
| `.github/workflows/deploy.yml` | 部署入口：项目预检 → 按配置迁移 → 构建 → 部署 `dist/` |
| `package.json` | 构建、测试与开发脚本（`wrangler` 精确锁定 `4.166.0`） |
| `tools/` | 构建自检、本地开发辅助、文档构建、冒烟测试 |
| `wrangler.example.toml` | 配置模板（全部占位符，不含真实 ID） |
| `schema.sql` | 当前结构阅读参考，**不参与部署**，不用于初始化数据库 |

## 部署

> **顺序很重要**：先完成下面的「Cloudflare 侧一次性准备」，再配 GitHub 侧的两步。
> 只配 Secrets 就推代码，工作流会停在「确认 Pages 项目存在」并提示 `The Pages project "pchat" does not exist`（不会执行迁移）。

### 使用者需要做的两步（GitHub 侧）

1. 打开仓库的 **Actions** 页面，点击启用 workflows（fork 默认不运行任何工作流）。
2. **Settings → Secrets and variables → Actions → New repository secret**，添加：

| Secret | 必需 | 说明 |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | 是 | Cloudflare 账号 ID |
| `CLOUDFLARE_API_TOKEN` | 是 | 自定义 API Token：`Account → 开发人员平台 → Cloudflare Pages: Edit` 与 `D1: Edit` |
| `D1_DATABASE_ID` | 正式可用前必需 | D1 数据库 ID；建议首次部署即配齐。缺失时会跳过迁移，站点尚不能登录 |

可选 Variable：`PAGES_PROJECT_NAME`（默认 `pchat`），当 Cloudflare 里的 Pages 项目名不是 `pchat` 时需要设置。

### Cloudflare 侧（一次性准备）

1. **创建 Pages 项目（Direct Upload）**：Workers & Pages → Create → Pages → **Upload assets**，项目名默认用 `pchat`。
2. **创建 D1 数据库**：Storage & Databases → D1 → Create，名称建议 `PersonalChat`。
3. **创建两个 KV 命名空间**：`CHAT_HISTORY`、`PROMPTS_KV`。
4. **绑定到 Pages 项目**：Settings → Bindings，绑定名必须与代码一致：
   `DB`（D1）、`CHAT_HISTORY`（KV）、`PROMPTS_KV`（KV）；可选 `AI`、`VECTORIZE`、`AE`。
5. **运行期环境变量**：`DEEPSEEK_API_KEY`、`ADMIN_USERNAME`、`ADMIN_PASSWORD`（必需），
   使用用户自备 Key 时必须配置 `SECRET_MASTER_KEY`；可选 `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET` / `ALLOWED_ORIGINS` / `AI_GATEWAY_URL` / `CF_AIG_TOKEN` / `USE_SYSTEM_API_KEY` / `SYSTEM_KEY_RATE_LIMIT` / `AI_MOOD_MODEL`。完整说明见部署手册。

### 一次完成（推荐）与分阶段诊断

资源、绑定和运行期变量准备完成后，建议首次部署即配齐三个 Secret 并运行一次 Deploy：工作流会完成迁移、构建和发布，无需刻意先发布一个无法登录的站点。

如需分阶段排查，也可以先不配置 `D1_DATABASE_ID`：

| 阶段 | 配置与结果 | 验证边界 |
|---|---|---|
| 应用发布诊断 | 仅配置 Account ID + API Token；迁移步骤**跳过并警告**，应用仍构建并发布 | 只能确认 Pages 项目存在、构建和发布成功，不能证明 D1 / KV 绑定或登录可用 |
| 数据结构初始化 | 补上 `D1_DATABASE_ID` 后重新运行；基线与增量迁移按顺序执行 | 迁移成功后再验证管理员登录、角色创建与消息写入 |

> 若 `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` **任意一个缺失**，工作流会跳过 deploy 作业并以成功状态结束，不会执行迁移或部署。配置后应确认 Deploy 实际运行，不能仅根据“没有失败”判断已经上线。

> 用户侧的全部操作都在 GitHub 网页与 Cloudflare 控制台完成；不需要 Node.js、wrangler 或任何命令行。

## 迁移规则

- `migrations/` 是唯一事实来源；账本为 D1 中的 `d1_migrations`，由 Wrangler 自动创建与写入。
- **基线已冻结**：`20261120000000_baseline.sql` 不可修改；任何结构变更都新增 `YYYYMMDDHHMMSS_描述.sql`。
- 不要手工执行 SQL（包括 `schema.sql`、基线文件），也不要手工删改 `d1_migrations` 的行。
- 破坏性变更采用 expand-contract，分多次完成：先加列/加表，再回填/双写，最后在无回滚需求时删旧列。
- 详见 [migrations/README.md](migrations/README.md) 与 [数据库与迁移](https://bypc.us.ci/docs/database)。

## 本地开发（可选，普通使用者可跳过）

> 需要 Node.js **≥ 22.12.0**（当前锁定的 Wrangler 4.166.0 的最低版本要求）。日常部署不需要这一步。

```powershell
npm ci
# 首次运行会从 wrangler.example.toml 生成本地 wrangler.toml（已被 .gitignore 忽略）
npm run dev                  # 本地源码页面：http://127.0.0.1:8788
npm run dev:offline          # 断网 / 连不上 Cloudflare 时使用
npx wrangler d1 migrations apply DB --local     # 本地库建表
npm test                     # Vitest 单元测试与源码级接口契约测试
npm run build                # static/ → dist/（生产部署产物）
npm --prefix docs-src ci     # 仅在构建站内手册时需要
npm run docs:build           # 改完 docs-src/ 后重建 static/docs
```

## 技术栈

原生 HTML / CSS / JavaScript · Cloudflare Pages Functions · D1 · KV · DeepSeek API · 可选 Workers AI / Vectorize / Analytics Engine。

## 文档导航

完整手册：<https://bypc.us.ci/docs/>

| 主题 | 地址 |
|---|---|
| 部署指南（Actions + 控制台准备 + 上线检查） | <https://bypc.us.ci/docs/deploy> |
| 网页端部署（控制台准备，Direct Upload） | <https://bypc.us.ci/docs/deploy-web> |
| 数据库与迁移（账本、Time Travel、预览环境边界） | <https://bypc.us.ci/docs/database> |
| 命令行部署（开发者兜底） | <https://bypc.us.ci/docs/deploy-cli> |
| 交接与改造 | <https://bypc.us.ci/docs/customize> |
| 快速上手指南 | <https://bypc.us.ci/docs/getting-started> |
| 功能使用指南 | <https://bypc.us.ci/docs/playbook> |
| 快捷键 | <https://bypc.us.ci/docs/shortcuts> |
| 高级设置（导演词、提示词、记忆） | <https://bypc.us.ci/docs/advanced> |
| 角色参数设置 | <https://bypc.us.ci/docs/recommended> |
| 数据管理（导出、导入、备份） | <https://bypc.us.ci/docs/data> |
| 常见问题 | <https://bypc.us.ci/docs/faq> |

<details>
<summary>架构速览</summary>

- **前端**：原生 HTML / CSS / JavaScript 与多个全局 script，无模块打包步骤；`npm run build` 仅复制并压缩源码（`oxc-minify` / `lightningcss`）到 `dist/`，不改变资源名与顶层函数名。
- **后端**：`functions/api/*` 即路由；`api/_middleware.js` 统一处理认证、CORS 与管理员拦截。
- **数据**：D1 存储用户、联系人、聊天、记忆、用量与日志；KV 缓存聊天热记录、角色设定、记忆提炼进度与设置，并承担 SSE 一次性票据和 D1 限流不可用时的近似回退。
- **部署**：GitHub Actions 预检 Pages 项目，按配置执行 `wrangler d1 migrations apply`，运行 `npm run build` 后上传 `dist/`（Direct Upload）。
- **AI**：默认直连 `https://api.deepseek.com/v1` 的 `/chat/completions` 流式接口，也可通过 `AI_GATEWAY_URL` 使用需要可选 Bearer 鉴权的网关；用户可保存自备 Key。Workers AI、Vectorize、Analytics Engine 未绑定时对应功能降级或跳过。

</details>

## 相关链接

- Cloudflare 控制台：<https://dash.cloudflare.com/>
- API Token 权限说明：<https://developers.cloudflare.com/fundamentals/api/reference/permissions/>
- Pages Direct Upload + CI：<https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/>
- D1 迁移：<https://developers.cloudflare.com/d1/reference/migrations/>
- D1 Time Travel：<https://developers.cloudflare.com/d1/reference/time-travel/>
- DeepSeek 开放平台：<https://platform.deepseek.com/>

## 贡献

- 前端不引入模块打包或运行时编译，新增脚本以普通 `<script>` 引入；`npm run build` 会压缩 `static/` 下的自写 JS/CSS 到 `dist/`，改动后需验证压缩产物。
- 新增接口置于 `functions/api/` 对应目录，认证默认交由 `api/_middleware.js` 处理；公开接口必须显式登记并审查匿名访问风险。
- 修改表结构：在 `migrations/` 新增 `YYYYMMDDHHMMSS_描述.sql`（幂等优先，破坏性变更走 expand-contract），同时同步 `schema.sql`；不得修改已发布的基线或历史迁移。详细规则见 [migrations/README.md](migrations/README.md)。
- 新增设置项需同步 `_lib.DEFAULT_APP_SETTINGS`、`functions/api/admin/settings.js` 的白名单与 `static/admin/admin.js` 的 `SETTING_LABELS`；仅写入后两者之一不会被页面读写。
- 改动后至少运行 `npm test`，涉及前端或部署时再运行 `npm run build`，手册改动后运行 `npm run docs:build`。
- 不得将密钥、`.dev.vars`、`wrangler.toml`（含真实 ID）或个人数据提交至仓库。

## 许可证

本项目基于 [GPL-3.0](LICENSE) 开源。当前版本 v1.2.3，更新记录见 [update_log/1.X/1.2.md](update_log/1.X/1.2.md)（0.x 存档在 [update_log/0.X/](update_log/0.X/)）。
