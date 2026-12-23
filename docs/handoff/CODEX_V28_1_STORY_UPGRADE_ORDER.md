# Codex 派单：接入《哀鸿·雪落无声》v28.1 剧本基线与 12 张 CG 引擎支持

## 0. 背景与目录红线
- 只读原稿 `哀鸿·雪落无声_v28.1/`（共 51 个文件，来自 `哀鸿·雪落无声_v28.1.zip`，SHA-256 `8aae4c078d821fd7ee02a9ffc42453728a868bbbff0c96b63afe44d83bdb46ef`）已落地至仓库根目录，旧目录 `哀鸿·雪落无声_v27.0/` 已从 `main` 清理（仍保留于 Git 历史）。
- **严禁跨组抢写**：前端组正并行更新 `frontend/`、`scripts/`、`docs/story-releases/` 与 `AGENTS.md`，你**严禁修改 `frontend/`、`scripts/`、`哀鸿·雪落无声_v28.1/`、`.local-data/`、`frontend/release/`** 下任何文件。你仅修改 `packages/contracts/`、`packages/engine/`、`tests/`，并在完成后输出验收报告 `docs/handoff/CODEX_V28_1_STORY_UPGRADE_VERIFICATION.md`（报告中须附 `v28.1` 运行时 manifest SHA-256 指纹供文档归档）。
- **严禁修改只读原稿**：`哀鸿·雪落无声_v28.1/` 绝对只读。
- **禁止 `git commit` / `git push` / 打包 exe 或 apk**。

---

## 任务 1：`packages/contracts/` 升级至 `v28.1` 并扩展 12 张 CG 契约
1. `packages/contracts/src/public.ts`：
   - 将 `STORY_VERSION` 升级为 `"v28.1"`。
   - 检查公开边界校验（如 `cg_06` 等可视化约束），确认新增 `cg_08`–`cg_12` 不违反任何公开投影规则；注意 `cg_08` 按剧本 `常驻/7_存档与插图.md` **允许隔墙讲述时出图**（画面给玩家看，知宥只知自己听见/看见的部分），`cg_11` **允许隔湖登台时出图**，不要误将它们套用 `cg_06` 的 `face_to_face` 硬限！
2. `packages/contracts/src/internal.ts`：
   - 将 `PresentationSuggestionSchema` 的 `kind` 枚举从 `cg01`–`cg07` 扩展为 `"pianpian_expression" | "cg01" | "cg02" | "cg03" | "cg04" | "cg05" | "cg06" | "cg07" | "cg08" | "cg09" | "cg10" | "cg11" | "cg12"`。
   - 同步扩展 `observed` 枚举（或按原有模式为 `cg08`–`cg12` 定义清晰的公开/内部枚举值，绝不破坏已有 `cg01`–`cg07` 枚举值向后兼容）。
3. 重新生成公开与内部夹具（运行 `node packages/contracts/scripts/generate-public-fixtures.mjs`），保证 `npm.cmd run check:fixtures` 与 `npm.cmd run test:contracts` 全绿。

---

## 任务 2：`packages/engine/migrations/` 新增迁移 `015-story-v28-1.ts`
1. 参照 `packages/engine/migrations/014-story-v27-0.ts` 新增 `015-story-v28-1.ts`（并注册到迁移序列），将 `xl_campaigns`、`xl_operations` 中 `story_version` 平滑升级为 `'v28.1'`（保留 rowid、历史正文、既有 CG 曝光与分支状态）。
2. 在 `packages/engine/src/retrieval/manifest.ts` 的 `legacyStoryReleases` 中保留 `v19.0`–`v26.5` 并新增 `"v27.0": "1961a3372acfb3cfdca05ae6d62e7ff60276c86208f2ef3a526771be547ea731"`，确保所有历史存档（含 `v27.0`）与加密存档包均可无损迁移和导入至 `v28.1`。

---

## 任务 3：`packages/engine/src/retrieval/` 接入 `v28.1` 清单、校验与规则锚点
1. `packages/engine/src/retrieval/manifest.ts`：
   - 按 `哀鸿·雪落无声_v28.1/` 实际文件逐项更新 `sourceInventory`（从 39 份扩至 44 份：新增 `CG/08.png`–`CG/12.png`，更新全部变动文件的精确 `size` 与 `sha256`）。
   - 逐项核对 `ruleSources` 中所有 `path`、`anchor`、`title` 在 `哀鸿·雪落无声_v28.1/` 下均可命中（如原稿中有新增锚点或标题微调，同步对齐）。
2. `packages/engine/src/retrieval/load-manifest.ts` / `index.ts`：
   - 确认 `索引/装载.json` 的 `"version": "28.1"`、28 组 `stages`、6 组 `endings`（`无名` 现已包含 `后日谈/二周目.md`）与 `on_demand`（含 `CG/01.png`–`CG/12.png`）解析与校验全部通过。
   - 核对 `isGateOpening()` 与 `gateNarration()` 读取 `哀鸿·雪落无声_v28.1/详本/10.md`（二十七岁开场）准确无误，并保持兼容 v19–v27 历史开场。
3. 核对 `packages/engine/src/narrative/prompt-instructions.ts` / `writer.ts` / `context-builder.ts` / `narrative/index.ts` 等处：
   - 检查是否有任何写死 `v27.0`、`cg01..cg07` 或仅针对 `cg07` 的特殊分支（例如 `narrative/index.ts:330` 的 `allowsOffstageIllustration`、以及 `03_编剧补充规则.md` 中新写入的「知宥，快走呀！」双人突围不填 `ice_rescue` 等规则，确保引擎校验不与 `v28.1` 新规则冲突！）。

---

## 任务 4：`packages/engine/src/domain/scene-illustrations.ts` 接入 12 张 CG 规则与门控
请严格依据 `哀鸿·雪落无声_v28.1/常驻/7_存档与插图.md` 及各册详本的 CG 表配置 `illustrations` 与 `illustrationBlockReason()` / `possibleIllustrations()`：

| ID | 实测像素宽高 | 触发与门控规则（严格遵循 `v28.1` 原稿） |
|---|---|---|
| `cg01` | 1344×896 | 保持原有（痘神庙后殿拾衣初遇相望，前海夜宴期间禁出） |
| `cg02` | 928×1232 | 保持原有（痘神庙远望礼拜背影） |
| `cg03` | 928×1232 | 保持原有（痘神庙近看礼拜侧脸） |
| `cg04` | 1672×941 | 保持原有（乔装合情入府在人群中望见翩翩） |
| `cg05` | 1344×896 | 保持原有（十五傍晚主府亲见为献舞梳妆） |
| `cg06` | 1024×1536 | 保持原有（王府或偏院门边当面已相认，伤心思量去留；须 `face_to_face` 且 `identity_known`） |
| `cg07` | 1536×1024 | **收紧为仅 PE**（`ending.outcome === "PE"` 且 `ending.together` 且 `phase` 为 `afterword`/`finished`；进入 PE 后日谈后第一次写到两人在城外同行时展示，允许 `offstage`） |
| `cg08` | 1344×896 | 偏院首夜见蝶后，翩翩初次亲口向知宥讲起那只蝴蝶或当场指给他看。**注意：隔墙说给他听（`behind_wall` / `unknown_voice`）也算！** 允许 `face_to_face`、`behind_wall`、`unknown_voice`（仅 `offstage` 拦截；须已至偏院阶段或二月十六以后） |
| `cg09` | 928×1232 | 二月十三至十五赴宴前，知宥进主府亲眼见翩翩在雪中中庭练舞（须当面/可见，非隔墙、非离场） |
| `cg10` | 960×1200 | 二月十四鸣玉园，翩翩隔薄纱招手示意知宥过去，他望见这一招手（须可见，非隔墙、非离场） |
| `cg11` | 1024×1024 | 二月十五什刹海夜宴，知宥亲眼看见翩翩登台，**隔湖亦可**，笛响前停给玩家这轮末尾展示（须可见或前海夜宴场景，非隔墙；未见登台不补图） |
| `cg12` | 1089×1445 | **仅 HE**（`ending.outcome === "HE"` 且 `ending.together === true`），两人确实同乘一辆马车逃出北京，在宣布 HE 的当轮末尾展示（PE 后日谈马车、UNNAMED、分头出城均不触发；允许 `offstage` 与 `face_to_face`） |

请同步核查 `packages/engine/src/runtime/projection.ts`、`packages/engine/src/narrative/proposal-extractor.ts`、`packages/engine/src/narrative/index.ts` 与 `packages/engine/src/domain/narrative.ts` 中对 `cg07` / `offstage` / `visibility` 的联动检查，确保 `cg07`–`cg12` 全链路都能正确通过提议、校验、投影、只曝光一次（`xl_exposures`）与不泄漏私密触发条件。

---

## 任务 5：`tests/` 全面升级并补齐 `v28.1` 与 12 张 CG 回归测试
1. 更新所有指向 `哀鸿·雪落无声_v27.0` / `v27.0` 的测试，使其默认基于现役 `哀鸿·雪落无声_v28.1` 运行（注意：`tests/narrative/v27-source-archive.test.mjs`、`v27-workbench-client.test.ts`、`v27-workbench-server.test.mjs` 等也须同步更新至 `v28.1` 并确保通过）。
2. 在 `tests/storage/story-v20-migration.test.ts` 新增 `v27.0` → `v28.1` 的 SQLite 迁移与加密存档导入验证，并保留 `v19.0`–`v26.5` 历史升级验证全部通过。
3. 补齐 `cg07`（仅 PE 放行，HE 拦截）、`cg08`（偏院讲蝶含隔墙放行、`offstage` 拦截）、`cg09`（主府雪中练舞）、`cg10`（鸣玉园隔纱招手）、`cg11`（什刹海夜宴登台）、`cg12`（仅 HE 同乘马车放行，PE/UNNAMED/分头拦截）的完整单元测试与场景测试，以及公开边界负向测试（确保无任何私密 CG 触发条件泄漏到 `PlayerSnapshot`）。

---

## 验收与交付要求
完成后在仓库根目录运行并全部通过：
1. `npm.cmd run typecheck`
2. `npm.cmd run test:contracts`
3. `npm.cmd run check:fixtures`
4. `npm.cmd test -- --maxWorkers=2 --minWorkers=1`
5. `git diff --check`

将改动文件清单、`v28.1` 运行时 manifest SHA-256 指纹及实测命令输出写入 `docs/handoff/CODEX_V28_1_STORY_UPGRADE_VERIFICATION.md`。
