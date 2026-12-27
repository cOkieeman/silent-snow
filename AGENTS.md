# AGENTS.md — 《哀鸿·雪落无声》协同开发总约定（Local-First v0.2）

本仓库服务单故事 AI 互动叙事游戏《哀鸿·雪落无声》（当前默认故事基线 `v28.2`，`main` 分支仅保留现役 `哀鸿·雪落无声_v28.2/` 只读目录，历史版本 `v19.0`–`v28.1` 归档于独立 `script` 分支与 `script-v*` 标签及 Git 历史；**Local-First 本地优先架构**）。
开工前阅读 `PRODUCT.md` 和 `DESIGN.md`。部署采用 `v0.2` 本地优先架构，不再搭建独立 Python FastAPI 服务器。
维护者在本地开工前还须查阅 `docs/handoff/CODEX_LOCAL_ENGINE_ALIGNMENT_v0.2.md` 和 `docs/tasks/` 中对应工作线的规则与验收矩阵。任务书、内部交接和验收报告仅在本地维护。

## 1. 工作区与目录所有权（严禁跨组抢写）

| 目录 | 责任方 | 职责说明 |
|---|---|---|
| `frontend/` | 前端与视觉组（直面用户侧） | React + TS + Vite + Capacitor(Android APK) 客户端、Design System、PE/PC 双壳、演出调度、API 配置页、公共夹具回放与引擎接入适配 |
| `packages/contracts/` | Codex（C 组） | 公共/内部严格 TypeScript 契约、Zod 运行时校验 Schema、S01–S04 公开与内部夹具、公开边界负向检查脚本 |
| `packages/engine/src/storage/`、`packages/engine/migrations/` | Codex（D 组） | 可移植本地 SQLite 表结构、版本迁移、事务仓储、原子提交、分支恢复、整局 CG 曝光、完整存档包导入导出 |
| `packages/engine/src/domain/`、`packages/engine/src/runtime/` | Codex（B 组） | 领域规则、唯一事件 reducer、双版本乐观锁、执行令牌与取消竞态、普通骰/教学脚本骰/命运骰、公开投影器 |
| `packages/engine/src/narrative/`、`packages/engine/src/providers/`、`packages/engine/src/retrieval/`、`content/` | Codex（N 组） | `v28.2` 原稿只读登记与索引、StoryContext 组装、OpenAI 兼容/Gemini/Anthropic 本地直连适配器、`NarrativeProposal` 解析与语义检查 |
| `tests/` | Codex（Q 组） | 契约隔离测试、真实 SQLite 确定性联调、故障注入（中断/重启/重复操作/取消竞态）、S01–S04 与 R01–R28 验证记录 |
| `哀鸿·雪落无声_v28.2/`（`script` 分支与 Git 历史归档 `v19.0`–`v28.1`） | 只读原稿 | **严禁修改、重命名或写入任何副产物**；剧本整理与编剧定稿归口 `script` 分支（标签 `script-v23.3`–`script-v28.2`），版本档案与差异补丁统一归档于 `docs/story-releases/` |

## 2. 不可违背的协同红线

1. **严禁跨组抢写文件**：Codex 不修改 `frontend/`；前端组不修改 `packages/engine/`。公共接口变更必须通过 `packages/contracts/` 变更记录与双方核对。
2. **零服务器依赖的平台驱动端口**：`packages/engine/` 不直接绑死 Node `fs`、浏览器 `fetch` 或特定 SQLite 驱动，必须通过 `SqliteDriver`、`HttpTransport`、`SecretStore`、`StorySourceLoader` 四个端口注入，保证同一套代码无缝运行于 Vitest(Node)、PC 桌面端与 Capacitor Android APK。
3. **严禁公开投影泄漏**：`packages/contracts` 导出的公开类型与 `GameRuntimePort` 返回值中，绝不允许出现主持私记、Reflection 内部态、未来事件表、私密 CG 触发条件、API Key 或 `02_原作文本.md` 全文。
4. **前端 Mock 守则**：前端 Mock 仅按脚本回放公开夹具，不实现独立骰子 RNG、世界时间或状态机；接入 Codex 真实本地引擎时只切换 `frontend/src/api/adapter.ts`。
5. **临时素材标识**：Demo 立绘与背景原件只读留在原目录，中性 ID 技术副本存于 `frontend/public/media/`。
