# Codex 派单计划书：《哀鸿·雪落无声》v27.0 模块化剧本整包接入与双轴装卸适配

> **日期**：2026-12-19　｜　**目标剧本基线**：`v26.5` → **`v27.0`**（保持兼容 `v19.0`–`v26.5` 历史存档与加密存档包）
> **来件位置**：
> - 剧本整包：`c:\Users\Administrator\Downloads\哀鸿·雪落无声_v27.0.zip`（46 个文件）
> - 编剧改动说明：`c:\Users\Administrator\Downloads\雪落无声_给Soda的改动说明_v26.6至v27.0.md`
> **协作分工**：主核心大脑出方案与终验 → **Codex 负责引擎/契约/迁移/测试实现与验收** → 前端组按附录 B 同步打包脚本与展示面板。

---

## 0. 前置动作与不可违背的红线

1. **前置建议（保护基线）**：开始实施 `v27.0` 前，确认已将刚刚全量验收通过（1,505 项）的 `v26.5` V2 工作区提交或留好清晰基线，避免新旧两波改动混在一起难以回溯。
2. **目录所有权红线（严格遵守 `AGENTS.md`）**：
   - **Codex 允许修改**：`packages/contracts/`、`packages/engine/`、`tests/`、`scripts/sync-from-script.mjs`、`docs/story-releases/`、`docs/handoff/`，以及新建只读原稿目录 `哀鸿·雪落无声_v27.0/`。
   - **严禁修改**：`frontend/`（全部前端改动已拆分至**附录 B** 交前端组）、全部既有历史原稿目录（`哀鸿·雪落无声_v19.0/` 至 `哀鸿·雪落无声_v26.5/`）、`.local-data/` 下的既有玩家存档。
3. **只升版本迁移、不新增 SQLite 表**：
   - 沿用 `013-story-v26-5.ts` 既定范式新增 `014-story-v27-0.ts`（更新 `xl_campaigns` 版本约束并登记 `v26.5` 至 `legacyStoryReleases`）。
   - 新增的睡眠收束进度 `closed_day` 直接存入 `WorldStateSchema.host` JSON 快照，**不新增 SQLite 表**，天然支持事务原子提交、分支回溯与加密存档往返。
4. **完整保留 V2 防遗忘与缓存骨架（绝不回退）**：
   - 16 轮整轮滑动窗口（`recent-history.ts`）
   - 分日情节纪要 + 翩翩心境 + 全部确定性护栏（`memory-compaction.ts` + `compaction-evidence.ts`）
   - 离线 `bge-small-zh-v1.5` 零共享字语义召回（`evidence-recall.ts` + `semantic-recall.ts`）
   - 三段锁死前缀缓存结构（`writer.ts` + `providers/index.ts`）
   - 事件跟踪、多铎起病日 D0 推算与献舞视角隔离（`event-tracking.ts`、`event-review.ts`、`perspective.ts`）
5. **公开边界铁律**：`PlayerSnapshot` 与 `GameRuntimePort` 严禁泄漏 `索引/装载.json`、子目录文件名（`常驻/`、`详本/`、`简本/`、`后日谈/`）、`stage/closed` 内部标识、私记、事件检查或 `02_原作文本.md` 全文。
6. **严禁抢跑编剧未定稿规则**：编剧明确提醒，旧待办 01「知宥，快走呀！」之后拉着她同逃的额外超难判定细则**尚未写入 `v27.0` 正式包**，仍维持去留未明等玩家决定，**禁止按讨论稿硬编码**。

---

## 1. 模块一：原稿只读落盘、版本迁移与多文件检索索引

### 1.1 原稿解包与版本档案登记
1. 将 `c:\Users\Administrator\Downloads\哀鸿·雪落无声_v27.0.zip` 按 UTF-8 原样解包至仓库根目录只读文件夹 **`哀鸿·雪落无声_v27.0/`**（共 46 个文件，保留全部中文相对路径；特别注意 `详本/15.md` 与 `简本/15.md` 分属不同子目录，严禁按文件名扁平合并）。
2. 将 `雪落无声_给Soda的改动说明_v26.6至v27.0.md` 归档至 `docs/story-releases/v27.0/changelog.md`，并在 `docs/story-releases/registry.json` 登记 `v27.0`（`base_version: "v26.5"`, `migration: "014"`, `file_count: 46`）。
3. 更新契约版本与夹具：
   - `packages/contracts/src/public.ts`：`STORY_VERSION = "v27.0"`，将 `"v26.5"` 加入 `LEGACY_STORY_VERSIONS`。
   - 更新 `packages/contracts/src/fixtures/internal.json` 并运行 `node packages/contracts/scripts/generate-public-fixtures.mjs`。
4. 更新迁移与历史指纹：
   - `packages/engine/src/retrieval/manifest.ts`：
     - `legacyStoryReleases` 追加 `"v26.5": "4814e97b7f68132ab29ff1e2a59da1a34855185bc6291295062d0019aa12297d"`。
     - `sourceInventory` 扩展覆盖 `v27.0` 全部运行文本文件（`00_开团与主持手册.md`、`01_人物.md`、`02_原作文本.md`、`索引/装载.json`、`常驻/*.md` 7 份、`详本/*.md` 9 份、`简本/*.md` 8 份、`后日谈/*.md` 3 份、`索引/按事件查阅.md`）与 `CG/01.png`–`07.png`（不纳入 `03_编剧补充规则.md`、`04_原文世界书.json` 保持可热编辑约定，也不纳入 `索引/装载.py` 与主持 HTML 地图）。
   - 新增 `packages/engine/migrations/014-story-v27-0.ts`（参照 `013-story-v26-5.ts`，升级 `xl_campaigns` CHECK 至 `'v27.0'`，同步 `xl_operations` 快照 `story_version`），并在 `packages/engine/src/storage/index.ts` 将 `latestMigration` 升至 `14`。
   - 更新 `tests/narrative/release-assets.test.ts` 中 `03_编剧补充规则.md` 与 `04_原文世界书.json` 的新版本校验引脚。
5. 同步升级 `scripts/sync-from-script.mjs`，使其识别含 `索引/装载.json` 的 `v27.0+` 模块化目录结构（递归校验子目录文件与锚点），避免后续 `v27.1+` 同步脚本失效。

### 1.2 多文件 `StoryIndex` 与重映射（⚠️ 警惕 `00` 中的兼容空锚点！）

> [!WARNING]
> **极易踩坑点（已逐文件实查核实）**：
> 在 `v27.0` 中，`00_开团与主持手册.md`（4,751 字）为了兼容旧链接，自身仍保留了 `npc-evidence`、`gate-visits`、`theatre-14`、`fan-12`、`banquet-15`、`dance-15`、`endings`、`banquet-pe-epilogue` 等**目录跳转空锚点**，而正文已经搬入 `常驻/*.md`、`详本/*.md` 与 `后日谈/*.md`！
> 若直接去 `00` 里查这些锚点，会命中空壳跳转行而非真实台本。

**必须做的检索层改造**（`packages/engine/src/retrieval/index.ts` + `manifest.ts`）：
1. **支持按相对路径加载并缓存任意分册 Markdown**：
   - 放宽 `index.section(path, headingOrAnchor)` / `index.fullBook(path)` / `index.fullBookWithRefs(path)`，不再写死只能传 `manualPath | charactersPath`，支持任意包内相对路径（做路径防越界校验，保持 UTF-8 且剥离可选 UTF-8 BOM）。
2. **新增 `index.loadManifest()`**：
   - 读取并 Zod 严格校验 `索引/装载.json`：
     - `version`: 字符串 `"27.0"`（兼容 `"27."` 族）
     - `resident`: `string[]`（10 份）
     - `stages`: `Record<string, string[]>`（28 个 `"${stage}/${closed}"` 键）
     - `endings`: `Record<"未定" | "BE" | "NE" | "无名" | "HE" | "PE", string[]>`
     - `on_demand`: `string[]`
   - 若读不到 `索引/装载.json`（历史 `v19.0–v26.5` 测试源或旧包覆盖），返回 `null`，自动走旧单文件 `00` 兼容路径。
3. **重映射 `ruleSources`、OOC 查阅与 `quotedPassage`（全量实查映射见附录 A）**：
   - `fixedIntro()`：继续读 `00_开团与主持手册.md#fixed-intro`（位置不变）。
   - `gateOpening`：正文在 `详本/10.md#gate-opening`（`第一段 队伍里` 逐字经实查与 `v26.5` 一致）。
   - `quotedPassage("banquet-pe-epilogue")`（PE 桂林尾声 `authored_passage`）：在 `v27.0` 中必须读 **`后日谈/PE.md#banquet-pe-epilogue`**（旧包回退 `00_开团与主持手册.md`），绝不能读 `00` 的空锚点！
   - OOC 查阅（`context-builder.ts:97-105`）：在 `v27.0` 中分别指向：
     - `2.2 一颗骰子，两种结果` → `常驻/1_主持与判定.md`
     - `0.3 车卡` → `常驻/1_主持与判定.md`
     - `4.1 方知宥` → `常驻/2_世界与人物.md`
     （无清单旧包回退 `00_开团与主持手册.md`）。
   - **修复 `perspective.ts` 献舞往事隔离（高危防漏！）**：
     - `perspective(ctx, danceManualText)` 需要从 `<a id="dance-15">` 到 `<a id="banquet-gaze">` 提取 4 段献舞回忆引文（`崇祯十六年` / `有一晚，客人散` / `她最喜欢的却是另一处舞步` / `北京前几日落了雪`）。
     - 在 `v27.0` 中这 4 段全部位于 **`详本/15.md`**，而非 `00_开团与主持手册.md`！`prepareDynamicWriter`（及一切调用 `perspective()` 处）在 `v27.0` 下必须传入 `详本/15.md` 全文（即使当天已卸载 `详本/15.md`，仍从只读源读取以识别历史中已演出过的献舞往事），**确保献舞防剧透/视角隔离 100% 有效**！
4. **`04_原文世界书.json` 索引刷新**：
   - `createStoryIndex` 的 `readByContent` 已按文件内容刷新，确认全链路不存在仅凭 `version === 1` 跳过刷新的缓存。

---

## 2. 模块二：按 `索引/装载.json` 组装三段锁死前缀（KV Cache 零击穿）

### 2.1 清单选择逻辑（新建 `packages/engine/src/narrative/manifest-packs.ts` 或在 `manual-review.ts` 中分流）

当 `index.loadManifest()` 返回有效的 `v27.0` 清单时，**停止使用 23 切点硬切 `00`**，改为完全按编剧清单驱动：

```ts
const stage = storyStageFor(ctx.state);      // 10..16（二月十六及以后含跨月统一 16）
const closed = closedDayFor(ctx.state, stage); // 9..15，严格满足 9 <= closed < stage
const endingKey = endingKeyFor(ctx.state);   // "未定" | "BE" | "NE" | "无名" | "HE" | "PE"
```

**文件分组与三段 `systemParts` 映射（锁死前缀缓存）**：

```text
[Block 1 · 静态不变核（Anthropic cache_control 断点 1，整局逐字节不变）]
  #1 系统契约（writerRules + hostProtocol + writerWaitFormat）
  #2 01_人物.md（100% 完整原文，49,709 字，零切片、含新增 #ref-1649 及全量 Reflection）
  #3 v27.0 常驻手册（resident 中剔除 01_人物.md 与 03_编剧补充规则.md 后的 8 份，按清单顺序拼接）：
       00_开团与主持手册.md
       常驻/1_主持与判定.md
       常驻/2_世界与人物.md
       常驻/3_城内外.md
       常驻/4_春杏捎话.md
       常驻/5_王府.md
       常驻/6_离京与结局.md
       常驻/7_存档与插图.md
     （合计 #2 + #3 = 101,463 字，与 v26.5 不变核 101,723 字几乎完全持平，整局逐字节固定！）
─────────────────── ↑ 以上跨幕/跨日/换本 100% 命中 Prefix Cache ↑ ───────────────────
[Block 2 · 当前阶段分册（Anthropic cache_control 断点 2，随 stage/closed/ending 切换）]
  #4a 当前阶段剧本（按 manifest.stages[`${stage}/${closed}`] + manifest.endings[endingKey] 顺序去重拼接，
      每份前加极简标记 `<!-- 相对路径 -->`，保留各册末尾「本段编剧补充」完整内容）
[Block 3 · 临时查阅（无 cache_control）]
  v27.0 模式下默认留空（不再重复挂回已换简本的整册详本；过往未见幕后由「简本/10..15」常驻兜底，
  本局实际原话由「近 16 轮原文 + 分日情节纪要 + 本机 BGE 语义召回」兜底）。
```

### 2.2 三个关键细节约束
1. **`03_编剧补充规则.md` 严禁重复注入**：
   - `v27.0` 的 `resident` 包含 `03_编剧补充规则.md`，但我们已有将 `03` 放入 `user` 尾部 `supplement` 槽位的机制（既不击穿 `system` 缓存，又支持编剧工作台热编辑）。
   - 因此 Block 1 跳过 `03_编剧补充规则.md`，`03` 统一走 `user` 侧 `supplement` 注入——**每轮恰好出现 1 次，逐字不漏、绝不重复**。
   - 若未来有 `03` 为空（编剧清空覆盖）则正常省略。
2. **HE `后日谈/二周目.md` 展示时机防剧透**：
   - 编剧明确规定：「HE 取来日和二周目提示。**HE 提示要等后日谈结束才展示。**」
   - 当 `ending.outcome === "HE"` 且 `ending.phase` 仍为 `"announced" | "reconciliation" | "afterword"`（后日谈尚未结束）时，只装入 `后日谈/来日.md` 并在规则提示中声明「后日谈结束后再展示二周目提示」；进入 `"finished"`（或最终收尾拍）时再装入 `后日谈/二周目.md`（或同装两份但由 `writer.ts` 明确硬约束未到收尾不得提前吐露二周目提示——**优先推荐按 phase 延迟装入 `后日谈/二周目.md`**，在结构上彻底杜绝提前剧透，同时离线测试单列校验 `endings["HE"]` 清单完整性）。
3. **追踪与诊断字段（仅内部/trace，严禁进公开投影）**：
   - `NarrativeTrace` 保持 `context_mode: "segmented"`；
   - `active_packs` 记录 `[`${stage}/${closed}`, ...selectedStageAndEndingFiles]`（如 `["15/14", "简本/10.md", ..., "详本/15.md", "详本/离席以后.md", "简本/偏院预告.md"]`）；
   - `omitted_packs` 记录本轮未装入的其他 `详本/*.md` / `简本/*.md` / `后日谈/*.md`；
   - `recalled_packs` 在 `v27.0` 下为 `[]`；
   - `static_core_characters` 记录 Block 1 的 `#2 + #3` 字符数（约 `101,463`，不含系统契约，口径与 `v26.5` 对齐）；
   - `chapterRefs` 仅汇总当前实际装入分册 + `01_人物.md` 的章节标题，不暴露未装入分册标题。
4. **旧包兼容**：当 `index.loadManifest()` 为 `null`（例如 `v19.0–v26.5` 历史测试夹具或旧版测试库）时，无缝回退到现有 `manual-review.ts` 的 23 切点逻辑，保证旧版回归用例继续通过。

---

## 3. 模块三：`stage / closed / ending` 双轴状态机与睡眠收束护栏

### 3.1 契约与状态扩展（零新增表）
在 `packages/contracts/src/internal.ts` 中：
- `HostChangeSchema`（`ruling`）新增可选字段：
  - `closed_day: z.number().int().min(9).max(15).optional()`
- `WorldStateSchema.host` 新增可选字段：
  - `closed_day: z.number().int().min(9).max(15).optional()`
- `recordHostChange`（`packages/engine/src/domain/host.ts`）：
  - 若 `change.closed_day !== undefined`，推进 `next.host.closed_day = Math.max(host.closed_day ?? 9, change.closed_day)`（但不得高于 `min(15, nextStage - 1)`）。

### 3.2 `stage`、`closed`、`ending` 的严格计算口径
1. **`stage`（到日即加载）**：
   - 取 `getStoryMoment(state).date`：
     - `month === 2`：`Math.min(16, Math.max(10, day))`
     - `month > 2`：`16`
   - 特别注意 **十五日与十六日加载边界**：十五日清晨清场前（即 `month === 2 && day === 15` 起）即换入 `详本/15.md` 与 `详本/离席以后.md`、撤 `简本/夜宴预告.md`；十六日（`day >= 16`）即换入 `详本/16.md`、撤 `简本/偏院预告.md`——**即使知宥通宵没睡也照换**！
2. **`closed`（睡实入 log 才卸载，绝不按 `stage - 1` 自动推算）**：
   - 当前分支存在 `host.closed_day` 时直接读取并做安全钳位 `Math.min(host.closed_day, stage - 1, 15)`（至少 `9`）。
   - **旧存档兼容恢复（`host.closed_day === undefined`）**：遵循编剧「从最后可证的一天恢复，无法确认先留详本」原则：
     - 默认返回 `9`（保守留详本，绝不擅自补睡）；
     - 仅当存在明确可证的入睡收束证据时才上浮：例如 `stage >= 11` 且（`story_flags` 含 `"first_dream_done"`，或 `calendar.milestones.player_first_sleep` 存在且已处于其后至少次日清晨且无待决首梦），可安全推断至 `Math.min(15, stage - 1, provenSleepDay)`（其中 `provenSleepDay` 取明确已入睡的旧日，无法确认具体睡眠日期则最多仅推至 `10` 或保持 `9`）。
3. **`ending` 映射**：
   - `state.ending?.outcome`：
     - `null | undefined | "OTHER"` → `"未定"`
     - `"BE"` → `"BE"`
     - `"NE"` → `"NE"`
     - `"UNNAMED"` → `"无名"`
     - `"HE"` → `"HE"`
     - `"PE"` → `"PE"`

### 3.3 引擎级 `closed_day` 审批硬护栏（`proposal-validator.ts` / `domain/narrative.ts`）
在 `writer.ts` 的 `hostProtocol` 中向 GM 简明说明 `ruling.closed_day`（整数 `10..15`）：仅当知宥**实际睡实过夜、当日事实与变更已写入本轮、且无待答问题/未决判定/未完首梦**时才写，小睡、跨零点未睡、仅说「准备去睡」均省略该字段。

同时在引擎审批层设置**五道硬护栏**，防止模型乱填或错填 `closed_day`：
1. **区间与单调约束**：`closed_day` 必须满足 `closed_day >= currentClosed` 且 `closed_day <= Math.min(15, nextStage - 1)`；例如仍在二月初十（`nextStage === 10`）时写 `closed_day: 10` 必须打回！
2. **禁止 `fast_forward` 推进睡眠收束**：等候命令不授权入睡，若 `fast_forward` 企图写 `closed_day` 直接拒绝（与 `fast-forward-boundary.ts` 保持一致）。
3. **待决演出留守约束**：若本轮 `response_point.type !== "free_action"`（如仍停在 `npc_question_pending`）或存在待掷的 `decision` / `fate`，禁止推进 `closed_day`（保留详本，接妥再换）。
4. **首次真正睡眠（扬州首梦）硬门禁**：若尚未完成首次真正睡眠的扬州梦（既无 `first_dream_done` flag，本轮 `story_flags` 也未新设 `first_dream_done`，且无旧式已结首梦证据），禁止将 `closed_day` 推至 `>= 10`（确保 `详本/10.md#first-sleep` 在首梦真正完成前绝不卸载！）。
5. **防小睡/空口「准备去睡」误收束**：推进 `closed_day` 必须具备本轮实际跨夜/睡眠推进依据（例如日期跨过至 `closed_day` 之后，或本轮 `minutes >= 180` 且到达次日清晨/之后，或本轮同时记录了 `player_first_sleep` + `first_dream_done`）；且若本轮玩家输入仅表示「准备去睡/打算歇下」而正文未实际入睡醒来，不得推进 `closed_day`。

### 3.4 跨多日快进与并发/回溯原子性
- **快进跨多日**：保留现有 `event-tracking.ts` + `event-review.ts` 的沿途节点检查（十三日落、十三/十四法事、十五夜宴等），严禁只按终点日期倒推中间经过或跳过睡眠。
- **原子提交与回溯**：`closed_day` 随 `host_recorded` 与当日 `facts` / `memories` / `notes` / `items` 在同一 SQLite 事务中原子落盘；失败重试不重复发物品或推进 `closed_day`；回溯至任意历史回合（例如从 `16/15` 回溯至 `15/14`）时，引擎按目标分支快照重算 `stage/closed/ending`，自动撤下 `详本/16.md` 与已定结局、换回 `简本/偏院预告.md`。

---

## 4. 模块四：剧情口径与编剧第 5 节回归核对清单

Codex 在落地 `v27.0` 期间逐项核查并补齐离线回归（已有则确认在 `v27.0` 下继续全绿，缺漏则补单测）：

| 编号 / 项目 | 核对要点 | 对应引擎位置 / 期望 |
|---|---|---|
| **人物与世界书回归** | ① `01_人物.md` 新增 `#ref-1649` 及 `R0–R8` / `PE` / `lin` 锚点可索引；② `04_原文世界书.json` 单提「白粥」「病榻」「旧委屈」**不**命中 `wb_porridge_grievance`，明确说「打翻了那碗白粥」/「打翻粥」命中。 | `tests/narrative/sources.test.ts`、`context-builder` 世界书单测 |
| **冰窟 68 段演出** | 核实 `详本/15.md#banquet-ice` 可定位，`maxStoryBlocks = 96` 覆盖 68 段不截断；确认联手线双人过湖第三险仍满足一轮写完、不生成 `ruling.decision`、不触发命运骰、不写常驻加值。 | `packages/contracts/src/internal.ts:183`、`tests/scenarios/banquet-ice.test.ts` |
| **多铎起病日 D0** | `stage` 在 16 封顶后，`calendar.milestones.doduo_onset` 仍按分支独立记档，区分预填 `onset_day` / 已确认 `doduo_onset` / 联手线 `joint_deaths` 不适用；跨月推算（如二月廿三 → D+1 廿四 → +4 廿七 → +7 二月三十 → +8 三月初一 → +10 初三 → +12 初五）准确，回溯确认前可另定。 | `event-review.ts`、`manual-tracking.test.ts` |
| **02 · 物品括注扣减** | 同件物品出账时带用途括注仍正确扣掉实际用尽的那件；未使用分支保留原件。 | `inventory-references.ts`、`tests/narrative/item-format.test.ts` |
| **03 · 命运骰报点与分界** | 锁定 `fate.raw_roll = 11` 时报点与原骰一致（不误报 15），只传生死时省去点数；重试不重掷；10 与 11 分界正确。 | `tests/rules/fate-roll.test.ts`、`tests/scenarios/ending-fate.test.ts` |
| **04 · 香囊交接** | 香囊实交后物品栏只有一只、`calendar.sachet.held_by === "player"` 且交接时间同步；暂存/未找到人不入玩家栏。 | `tests/rules/calendar.test.ts`、`tests/narrative/inventory-identity.test.ts` |
| **05 · 离京后读档前情** | 离京（`outside_beijing`）后和解延续城外处境，读档/加密导入后不写回王府，不丢前情。 | `tests/scenarios/ending-evidence.test.ts`、`tests/scenarios/host-ending.test.ts` |

---

## 5. 分阶段验收标准（交付时须附完整证据）

### 阶段 A：离线确定性全量验收（必须 0 失败，零 API 费用）
1. **清单 100% 逐项对照**：
   - 遍历 `索引/装载.json` 全部 **28 种 `stage/closed`** × **6 种 `ending`**，与 `索引/装载.py` 的输出逐项对齐（零重复、零缺失）；
   - 核实剧本纯文本长度与编剧基准完全一致：`10/9` = `126,316`、`15/14` = `127,234`、`16/14` = `139,123`、`16/15` = `124,060`、`16/9` = `150,543`（`resident` 10 份 = `104,408`）。
2. **关键切换与回溯单测（编剧第 5 节亲点必测）**：
   - `10/9 → 11/9`（初十通宵未睡）：清单不变，`详本/10.md` 含 `#first-sleep` 保留；
   - `10/9 → 11/10`（初十睡实完成首梦）：仅把 `详本/10.md` 换成 `简本/10.md`；
   - `14/13 → 15/13`（十四通宵跨十五）：撤 `简本/夜宴预告.md`，装 `详本/15.md` + `详本/离席以后.md`，保留 `详本/14.md`；
   - `15/14 → 16/14`（十五未睡跨十六）：仅把 `简本/偏院预告.md` 换成 `详本/16.md`，夜宴与赴宴前仍在；
   - `16/14 → 16/15`（十五睡实收束）：卸 `详本/15.md` 与 `详本/赴宴前.md`，装入 `简本/15.md`，保留 `详本/离席以后.md` 与 `详本/16.md`；
   - **真实 SQLite 回溯**：从 `16/15`（含已定结局）回溯到 `15/14`，验证 `详本/16.md` 与结局后日谈退场、恢复 `简本/偏院预告.md` 且原分支数据完好。
3. **去重、缓存锁死与高危防回归单测**：
   - `03_编剧补充规则.md` 全提示恰好出现 **1 次**（`system` 中不重复，`user` 中完整存在）；
   - `systemParts.stable`（Block 1）从 `10/9` 到 `16/15` 全程 **SHA-256 逐字节一致**；
   - `perspective.ts` 在 `v27.0` 下对 4 段献舞回忆继续精准识别并拦截跨视角越界；
   - `quotedPassage("banquet-pe-epilogue")` 准确提取 `后日谈/PE.md` 桂林报捷原文；
   - `closed_day` 五道负向护栏单测全绿（小睡 / 跨零点未睡 / 待答 / 待判定 / 未完首梦 / `fast_forward` 均拒收）。
4. **旧档升级与资产保护**：
   - 验证 `v19.0–v26.5` SQLite 数据库与加密存档导入自动迁移至 `v27.0`（`migration014`），`PRAGMA foreign_key_check` 0 异常；
   - 三份既有用户存档主文件（`.local-data/snow-memory-1212-a`、`1212-c`、`1212-d`）SHA-256 逐一未变；
   - 禁区目录（`frontend/`、`哀鸿·雪落无声_v19.0`–`v26.5`）零改动。
5. **工程门禁**：
   - `node node_modules/typescript/bin/tsc --noEmit --pretty false` 退出码 `0`；
   - `node packages/contracts/scripts/generate-public-fixtures.mjs --check` 退出码 `0`；
   - `git diff --check` 退出码 `0`；
   - 全量离线 Vitest（`RUN_LIVE_LLM=offline`, `SNOW_REVIEW_PAPER=all`, 全部场景与路线）**0 失败**。

### 阶段 B：低成本真实模型定点冒烟（建议仅 5–6 轮 GLM-5.3，绝不重跑 67 轮）
离线全绿后，对真实 `GLM-5.3` 做以下 4 组定点联调并记录请求字符数、实际装载文件清单、缓存命中率与落盘结果（归档于 `docs/handoff/CODEX_STORY_V27_0_VERIFICATION.md`）：
1. **新局 `10/9` 开场 1 轮**：核对实际发出 `system` 为 Block 1（`01 + 常驻8册`）+ Block 2（`10/9` 8 份），`03` 在 `user` 仅出现 1 次，首稿合规。
2. **世界书回归 2 轮（或预览+实跑 1 轮）**：单提「白粥」不挂打翻粥词条；明确说「打翻了那碗白粥」精准挂载。
3. **`15/14 → 16/14 → 16/15` 切换与回溯至 `15/14`（2–3 轮）**：核对实际发送的剧本分册 diff、总字符数、缓存命中、以及回溯后 `详本/16.md` 退出并恢复 `简本/偏院预告.md`。
4. **旧 `v26.5` 快照迁移进 `v27.0` 续跑 1 轮**：确认平滑升级、保留前情、不擅自补睡。

---

## 附录 A：`v27.0` 关键锚点与 `ruleSources` 实查映射表

> 以下全部路径已直接从 `哀鸿·雪落无声_v27.0.zip` 逐文件核实，Codex 可直接照表迁移，避免误指 `00_开团与主持手册.md` 的目录空锚点：

| 用途 / `ruleSources` 键 | `v26.5` 位置 | **`v27.0` 真实正文位置** | 锚点或标题 |
|---|---|---|---|
| `fixedIntro` | `00` | `00_开团与主持手册.md` | `#fixed-intro` |
| `gateOpening` | `00` | `详本/10.md` | `#gate-opening` / `第一段 队伍里` |
| `gateTutorial` | `00` | `详本/10.md` | `第三段 偷听教学` |
| `gateWine` | `00` | `详本/10.md` | `#gate-wine` |
| `firstSleep`（新增参考） | `00` | `详本/10.md` | `#first-sleep` |
| `ordinaryRoll` / OOC 判定 | `00` | `常驻/1_主持与判定.md` | `2.2 一颗骰子，两种结果` |
| OOC 车卡 | `00` | `常驻/1_主持与判定.md` | `0.3 车卡` |
| `npcEvidence` | `00` | `常驻/1_主持与判定.md` | `#npc-evidence` |
| OOC 知宥来历 | `00` | `常驻/2_世界与人物.md` | `4.1 方知宥` |
| `templeInspection` | `00` | `常驻/3_城内外.md` | `#temple-night` |
| `oldWaterGate` | `00` | `常驻/3_城内外.md` | `水关与城门人情` |
| `wakingOnDay11` | `00` | `详本/11.md` | `#face-eleven` / `5.3a 二月十一 那一眼` |
| `gufuHelp` | `00` | `详本/12.md` | `十二日下午遇见顾福` |
| `day12Fan` | `00` | `详本/12.md` | `#fan-12` |
| `mansionGateVisits` | `00` | `常驻/4_春杏捎话.md` | `#gate-visits` |
| `mingyuTheater` | `00` | `常驻/4_春杏捎话.md` / `详本/14.md` | `#theatre-14`（捎话）/ `#theatre-show`（场内） |
| `huodeRite` | `00` | `详本/14.md`（与 `详本/13.md` 引述） | `#ritual` |
| `mansionCourts` / `Visit` / `Prince` / `Chases` / `meetingPlan` | `00` | `常驻/5_王府.md` | `#palace-house`、`#palace-visit`、`#palace-prince`、`#palace-chase`、`#meeting-plan` |
| `banquetWineKitchen` | `00` | `详本/赴宴前.md` | `#banquet-wine-kitchen` |
| `banquetPlayer` / `dance-15` / `banquetGaze` / `banquetWineAftermath` / `banquetExit` / `banquetIce` | `00` | `详本/15.md` | `#banquet-player`、`#dance-15`、`#banquet-gaze`、`#banquet-wine-aftermath`、`#banquet-exit`、`#banquet-ice` |
| `banquetAfter` | `00` | `详本/离席以后.md` | `#banquet-after` |
| `banquetDeparture` / `permission` / `endings` | `00` | `常驻/6_离京与结局.md` | `#banquet-departure`、`6.2 人物意愿与外部可行性`、`#endings` |
| `cg` / `log` | `00` | `常驻/7_存档与插图.md` | `#cg`、`#log` |
| `heInvitation` | `00` | `后日谈/二周目.md` | `#he-again` |
| `peYangzhou` / `banquetWineEpilogue`（`quotedPassage`） | `00` | `后日谈/PE.md` | `#pe-yangzhou`、`#banquet-pe-epilogue` |
| `laolintou` / `reflection*` / `pause` | `01` | `01_人物.md` | `#lin`、`#reflection`、`#ref-1649`、`#ref-*`、`三、气口：在哪里把这一轮交给玩家` |

---

## 附录 B：前端组协同小单（`frontend/`，Codex 严禁修改）

待 Codex 侧完成 `v27.0` 引擎与 `哀鸿·雪落无声_v27.0/` 落盘后，前端组只需收口 3 处极小改动（普通游玩 UI/存档/演出/骰子/音画全部不动；移动端递归打包与中文路径分段编码已原生具备）：

1. **版本路径指向 `v27.0` 并重打引擎产物**：
   - `frontend/server/storyOverrideLoader.mjs`：`OFFICIAL_STORY_VERSION = 'v27.0'`。
   - `frontend/electron-builder.json`：`extraResources` 改为 `from: "../哀鸿·雪落无声_v27.0"`、`to: "story-v27-0"`，并在 `filter` 中补 `"!*.py"`。
   - `frontend/scripts/stage-android-story.mjs` 与 `frontend/scripts/stage-ios-story.mjs`：源目录改为 `哀鸿·雪落无声_v27.0`。
   - 重新构建 `dist-electron/engine.mjs` 与 `dist-android/android-engine.mjs`。
2. **编剧工作台热改稿校验器适配**（`frontend/server/storyOverrideLoader.mjs`）：
   - 将健康检查中的 `cg` 必查锚点从 `00_开团与主持手册.md` 迁至 `常驻/7_存档与插图.md`（仅留 `fixed-intro` 在 `00`），避免工作台误报缺锚点；同时校验 `索引/装载.json` 合法性。
   - 视编剧在线热改需要，将 `ALLOWED_OVERRIDE_FILES` 与 `exportEditableStoryCopy` 扩展支持 `常驻/*.md`、`详本/*.md`、`简本/*.md`、`后日谈/*.md` 相对路径。
3. **诊断/Prompt 面板文案对齐**（`frontend/src/play/WriterPromptViewport.tsx#L198`）：
   - 将 `context_mode === 'segmented'` 文案从「兼容摘要」改为「分幕挂载」，并在诊断头部展示 `active_packs`（含 `stage/closed` 与当前装载分册列表）、`omitted_packs` 及 `static_core_characters`，方便编剧与开发直观核对每轮实际发送给模型的剧本范围。
