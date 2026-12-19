# Codex 派单计划书：按时间轴分幕挂载、前缀缓存锁死与事件/召回架构收敛（v2）

> **日期**：2026-12-18　｜　**目标剧本基线**：`v26.5`（兼容 `v19.0`–`v25.1` 历史档）　｜　**协作角色**：主核心大脑出方案与终验 → Codex 负责实现与自测
>
> **工作区红线（严格遵守 `AGENTS.md` 与 `PRODUCT.md`）**：
> - **Codex 允许修改**：`packages/contracts/`、`packages/engine/`、`tests/`、`docs/handoff/`（验收记录）
> - **严禁修改**：`frontend/`（见文末附录，交前端组另行对齐）、`哀鸿·雪落无声_v26.5/` 及全部历史原稿目录、数据库表结构（不新增 SQLite 表）
> - **公开投影底线**：`PlayerSnapshot` 与 `GameRuntimePort` 严禁泄漏任何分幕包名、私记、事件状态、原稿路径或内部校验信息

---

## 0. 不可妥协的架构铁律

在任何减负或优化中，以下五条底线**绝对不允许让步**：

1. **`01_人物.md`（49,295 字，含完整 Reflection 一至十一节与全部附件）永远全文常驻、一字不拆**，绝不为省字数损伤林翩翩的完整心理底色与连贯性。
2. **编剧强制常驻清单全部 11 项（共 35,196 字，含 `00` 第一章、第二章、§3.1–3.3、第四章、第六章、第七章前段、§8.1 存档记录要求，以及 `01` 全部四项附件）永远全文常驻、一字不删**（依据：[00_主持手册拆分表_v26.5.md](00_主持手册拆分表_v26.5.md#L5-L28)）。
3. **前缀缓存（KV Cache）锁死优先于挖洞省字**：`system` 前半段必须是整局逐字节不变的「静态不变核」，所有按时间进退的动态场景包**只能追加在不变核之后**，严禁在 `00` 中间挖洞、严禁在 `01` 之前动态增删文本、严禁 `npc_question_pending` 时全量恢复已退场段落。
4. **编剧工作台热改稿与剧本升级不能连坐破坏引擎逻辑**：手册分幕按 `<a id="...">` 锚点与 Markdown 标题切分，不再绑定 `01` SHA-256 或硬编码行号；若某版改稿导致锚点缺失，**仅手册切片回退为全本，事件跟踪、日历核对与献舞防剧透必须照常运行**。
5. **绝不因隐藏私记膨胀把玩家单机存档锁死**，绝不引入额外审核 AI 调用。

---

## 1. 现状诊断摘要（本次要彻底解决的 7 类问题）

经主核心大脑通读全部改动与代码审查，上一轮 `v26.5` 动态上下文落地虽守住了公开边界与存档父链校验（`validateParentChains`、`recent-history.ts` 整轮保留非常优秀，继续保留），但存在以下必须根治的结构性问题：

| 级别 | 问题 | 当前代码位置 |
| --- | --- | --- |
| **P0** | `system` 排布为 `00(可变) → 01(不变)`，且 `manual-review.ts` 的 `hold` 在每次 `npc_question_pending` 时把除 `intro` 外 20 段全部塞回 `00` 中间，真机跑团将频繁击穿 ~80K tokens 前缀缓存并反挤近期对话 | `manual-review.ts:81-88`, `writer.ts:216-222` |
| **P0** | `event-tracking.ts:438` 在 `!selected.verified` 时直接返回空 `checks: []`、`guidance: []`，且 `manual-review.ts:64` 校验了根本不切片的 `01` SHA-256；编剧工作台改一个字或换行符变化即连坐瘫痪事件跟踪与献舞防剧透 | `event-tracking.ts:437-438`, `manual-review.ts:47-64`, `dynamic-context.ts:58` |
| **P0** | 宣称按时间卸载但实际**未按时间进退**：对未来不延后加载（初十塞入十五夜宴/十八偏院/结局定稿）；对过去也不按时间退场，必须靠模型手写 21 个 `【已结·场景名】`，且 `automatic` 卸载与 `witnessedRelays` 大量依赖新版 `host_recorded` 永远不写的旧字段（`first_entry`/`banquet_wine`/`mansion`），导致真实新局断层与僵尸段永不卸载 | `event-tracking.ts:216-256, 295, 405-424, 456-506`, `host.ts:20-73` |
| **P0** | `matterBudget: "all"` 无上限叠加 `narrative/index.ts:152` 超 180k 硬拒发，长局未结私记堆积可导致玩家存档永久死锁 | `dynamic-context.ts:108`, `private-journal.ts:41-52`, `narrative/index.ts:152-157` |
| **P1** | 面向《纸上留雪》单局过拟合的中文正则过重，真实游玩高误杀（`心想` 抓永久私作、`memories` 须原字含诗句、`unsupported remembered reply`、`party.test(delivery)` 扫私记、`一见。` 后禁尾句、`at(-3)+at(-1)` 拼词）；GLM 末次重写率高达 24% | `perspective.ts:47-48, 111-112, 181-189`, `event-tracking.ts:510-528`, `automatic-evidence.ts:241` |
| **P1** | 新旧两套召回（`semanticMatches` + `recallEvidence`）并存冲突；`automatic-evidence.ts` 漏掉偏院隔墙（`behind_wall`）、跨旁白轮问其他 NPC、同轮多物品交接、无引号提问误撞 `privateAction`；`evidence-recall.ts` 缺 BGE 向量缓存 | `context-builder.ts:257-272`, `automatic-evidence.ts:152-183, 238`, `evidence-recall.ts:154-161` |
| **P1** | `dynamic-context.ts:165-174` 把 `labelRecords`（最多 2,400 字）抢在 `近期经过` 和 `旧事原文` 之前分配，造成优先级倒置；线上每轮白跑一遍 `fullWriter()` 二分序列化 + `ooc_question` 全量拉取 0 轮至今 events | `dynamic-context.ts:165-182`, `context-builder.ts:183-297`, `jobs.ts:233-245` |

---

## 2. 模块一：按时间轴分幕挂载与前缀缓存重排

### 2.1 `system` 消息的唯一合法结构与多 Provider 缓存断点（锁死 KV Cache）

修改 `packages/engine/src/narrative/writer.ts` 与 `packages/engine/src/providers/index.ts`，正戏 `system` 必须严格按以下三层顺序拼接：

```text
[Block 1 · 静态不变核（带 Anthropic cache_control 断点 1）]
  #1 系统契约（writerRules + hostProtocol + writerWaitFormat，瘦身去重）
  #2 01_人物.md（100% 完整原文，49,295 字，零切片、零截断）
  #3 00_开团与主持手册.md · 常驻核心（约 47,291 字，含编剧 7 项含 §8.1 + 跨幕总表与小尾巴）
──────────────────── ↑ 以上 ~100k 字（~71K tokens）整局逐字节不变，跨幕也 100% 锁死缓存 ↑ ────────────────────
[Block 2 · 当前活跃幕段（带 Anthropic cache_control 断点 2）]
  #4a 当前时段场景台本（按时间轴挂载的 T1 / T1b / T2 / T3 / T4 / T5 / T6 子集，按固定顺序拼接）
[Block 3 · 临时粘性召回（不挂 cache_control，有召回时才附尾）]
  #4b 临时召回的已退场往期幕段（Sticky 3 轮，追加在活跃幕段之后，不击穿 Block 1 与 Block 2 缓存）
```

- **多 Provider 适配（`providers/index.ts:274,302` 必改，修掉 Anthropic 跨幕缓存击穿）**：
  - 扩展 `models.generate` / `ask` 的 `system` 参数兼容 `string | { stable: string; active?: string; recalled?: string }`（传入普通 `string` 时行为与现状逐字节一致，保证现有 `providers.test.ts:127` 100% 兼容）。
  - **Anthropic（`cacheSystem === true`）**：若为结构化三段，拆分为最多 3 个 `system` 文本块——`stable` 与 `active` 各自加 `cache_control: { type: "ephemeral" }`（Anthropic 支持最多 4 个缓存断点），`recalled` 不加断点。**效果**：同幕连轮 Block 1 + Block 2 全命中；跨幕切换（如 T1→T2→T3）或临时粘性召回往期幕段时，**~99K 的 Block 1 不变核依然 100% 命中 Anthropic 缓存**，不再全量重算；若代理拒绝数组 `system`，仍走现有 `plainSystemOnly` 降级为纯拼接字符串。
  - **OpenAI 兼容 / Gemini**：直接按 `[stable, active, recalled].filter(Boolean).join("\n\n")` 发送，字节前缀天然锁死自动前缀缓存。
  - `TurnSourceTrace.raw_system` 与 180k 长度统计仍按拼接全串记录。
- **绝对禁止**：把动态删减的段落插在 `#2` 或 `#3` 中间；严禁因为 `npc_question_pending` / `decision` / `fate` 触发全量重装已退场段落（移除 `manual-review.ts` 中的全局 `hold` 逻辑）。
- **`03_编剧补充规则.md`** 继续留在 `user` 尾部（紧贴 `本轮输入` 前），保持编剧改 `03` 时 100% 命中 `system` 前缀缓存。

### 2.2 `00_开团与主持手册.md` 的 100% 无损切分表（按锚点/标题定位，不写死行号）

新建统一分幕解析器（可替换/重构 `packages/engine/src/narrative/manual-review.ts` 为 `manual-packs.ts`），**通过稳定的 `<a id="...">` 锚点、Markdown 标题和两个稳定段首标记切分 `00`**，禁止依赖文件字节长度或 `01` 的 SHA-256。以下 `v26.5` 行号仅用于对照校验（合计 94,233 字，零遗漏、零重叠）：

#### A. 移除的纯网页目录冗余（1 块，6,774 字）
- **`TOC`（`v26.5` L1–141，`6,774` 字）**：从文件开头至 `# 哀鸿：雪落无声`（`<a id="manual"></a>`）之前。注：`fixedIntro()` 依然由 `retrieval/index.ts` 直接从原稿 `#fixed-intro` 读取，不受影响。

#### B. 永久常驻核心 `CORE_00`（原稿合计 `47,291` 字，按原序拼接，逐字节稳定）
包含编剧全部 7 项强制常驻内容 + 全剧总表与全部跨日“小尾巴”：
1. `L142–760`（`22,900` 字）：`<a id="manual"></a>` 起至 `## 5.1 永定门排队` 前 —— 第零章、第一章、第二章、第三章 §3.1–3.8（含默认时间主表/保证相遇表/偏院追查总表）、第四章全人物档案、第五章章题。
2. `L799–802`（`166` 字）：`放弃或失手，记作没听到` 起至 `<a id="gate-wine"></a>` 前 —— 偷听错过后的替代消息源。*(渲染进 `CORE_00` 时在段前补 1 行极简上下文标题 `### 5.1 补充口径：城中病家与出痘比例`，避免无标题孤句紧接在 `# 第五章` 之下；原稿文本本身逐字保留。)*
3. `L845–862`（`1,073` 字）：`**放行后。**` 起至 `## 5.1c 主动退队与城外一两日` 前 —— 客店补闻、宴讯追问与药铺。*(段前补 1 行 `### 5.1 后续：进城投店、打听宴酒与生药铺`。)*
4. `L915–922`（`355` 字）：`### 水关与城门人情` 起至 `## 5.2a 被送出城以后` 前 —— 旧水关出入城通用规则（自带 `###` 标题）。
5. `L997–1032`（`996` 字）：`<a id="mutual-glance"></a>` 起至 `<a id="fan-12"></a>` 前 —— 异地初认、团扇与跟随（自带 `###` 标题）。
6. `L1085–1114`（`1,359` 字）：`<a id="theatre-farewell"></a>` 起至 `## 5.5 老林头的初遇与十五以后` 前 —— 散戏后再约与临别回话。*(段前补 1 行 `### 5.4 后续：散场问去处、约见与春杏捎话`。)*
7. `L1129–1295`（`7,256` 字）：`### 火德观与二月十三的法事` 起至 `<a id="palace-house"></a>` 前 —— 火德观法事返乡、§5.6 调查线索、§5.7 一～七（府门/捎话/兽视/裂缝/赴约通用规则）。
8. `L1860–1877`（`810` 字）：`<a id="banquet-after"></a>` 起至 `## 5.9 偏院中的照护、看管与离开` 前 —— 离席后两份确讯、赴约与次日接人（自带 `###` 标题）。
9. `L2209–2399`（`7,403` 字）：`## 5.10 离城与后续安顿` 起至 `<a id="he-again"></a>` 前 —— 离城、香囊、第六章人物决定、第七章 7.1–7.4 前段结局原则。
10. `L2538–2650`（`4,973` 字）：`# 第八章 存档与查阅` 至文末 —— **§8.1 存档记录要求（编剧强制全文）**、§8.2、插图规则。

#### C. 7 个按时间轴进退的场景包（合计 `40,168` 字，按需挂载在 `#4`）

| 包 ID | 原稿范围（按锚点/标题起止） | `v26.5` 参考行号 | 字数 | **默认时间窗（含跨日快进区间 `[now, end]` 重叠）** | **例外留守条件（严格基于真实 `LocationSchema` 与现代状态，满足任一即保留）** | **被动追问回挂（Sticky 3 轮附尾 `#4b`）** |
| --- | --- | --- | ---: | --- | --- | --- |
| **`T1`** | 5.1 排队与查验 + 5.1c + 5.2（不含水关）+ 5.2a + 5.2b + 5.3a 前段 + 5.3b 取扇 | L761–798, 803–844, 863–914, 923–964, 985–996, 1033–1048 | 6,502 | 二月初十 0:00 ～ 二月十二 23:59（**进入十三日 0:00 自动退场**） | ① `gate_queue === true` 或 `location` 属于 `{"yongding_gate","road","reception_shelter","pox_temple","pox_temple_laundry","observation_ward","lumberyard"}`；② `scene.location_label` 匹配 `/木料行\|柴棚\|槐树胡同\|痘神庙\|旧场院\|棚户/u`；③ `calendar.inspection_result != null`（注意：不再依赖已废弃的 `calendar.first_entry`） | 追问永定门/酒车/老王/顾福/木料行/取扇原话 |
| **`T1b`** | `## 5.3 首次真正睡眠（记忆恢复）` 至 `## 5.3a` 前 | L965–984 | 1,199 | 二月初十起 | **未完成首梦前一直留守**；一旦满足任一即自动退场：① `story_flags` 含 `"first_dream_done"`；② 兼容旧档：`calendar.milestones.player_first_sleep` 已落盘且（`now` 晚于入睡时刻 ≥ 30 分钟且非梦中追问轮，或已有旧式 `【已结·扬州首梦】`） | 追问扬州旧梦 |
| **`T2`** | `## 5.4 衣饰铺与戏院`（至 `#theatre-farewell` 前）+ `## 5.5 老林头`（至 `### 火德观` 前） | L1049–1084, 1115–1128 | 2,237 | **二月十一 0:00 进场 ～ 二月十四 23:59（进入十五日 0:00 自动退场）** | `location` 属于 `{"theater","clothing_shop"}` | 追问鸣玉园唱戏/荆轲/衣饰铺/老林头门外初遇 |
| **`T3`** | `<a id="palace-house"></a>` 至 `<a id="banquet-15"></a>` 前（主府日常、主府小院探病、宴酒联手、追逐、被扣、解围） | L1296–1495 | 8,376 | **二月十一 12:00 进场 ～ 二月十七 23:59（进入十八日 0:00 自动退场；依据 `00` L1884 十六/十七日翩翩仍在主府小院，十八日上午才迁偏院）** | `location` 属于 `{"prince_residence","prince_residence_doorway","prince_residence_grooming"}`，或处于追逐/被扣状态，或存在未结联手/危局 | 追问主府布局/小院/联手/厨库/胡旺/危局 |
| **`T4`** | `<a id="banquet-15"></a>` 至 `<a id="banquet-after"></a>` 前（备宴、献舞、曲终、席变、离席、双人过湖） | L1496–1859 | 9,751 | **二月十四 18:00 进场 ～ 二月十六 23:59**（若已进入十六日且 `story_flags` 含 `"dance_done"` 且不在湖岸/宴区，可于十六日提前退场，因 `#banquet-after` 已在 `CORE_00`） | `location` 属于 `{"qianhai_banquet","qianhai_shore"}`，或献舞/过湖尚未完成 | 追问夜宴/献舞/舞步/冰窟过湖 |
| **`T5`** | `## 5.9 偏院中的照护、看管与离开` 至 `## 5.10` 前 | L1878–2208 | 9,809 | **二月十六 0:00 进场 ～ 终局** | 若已确认两王同夜身亡（`story_flags` 含 `"joint_deaths"` 或旧字段 `banquet_wine.joint_deaths`）且 `location` 不属于 `{"courtyard","courtyard_outer_wall"}`，**不挂载 `T5`**；反之提前进入 `courtyard` / `courtyard_outer_wall` 时提前挂载 | 追问偏院/墙缝/递帖/提讯/病案追查 |
| **`T6`** | `<a id="he-again"></a>` 至 `# 第八章` 前（HE 二周目提示、PE 扬州马车与桂林定稿） | L2400–2537 | 2,294 | **仅状态挂载**：`state.ending?.outcome` 已存在，或 `ending?.left_estate === true`，或 `location === "outside_beijing"` | — | — |

### 2.3 降级、解耦与 SillyTavern 粘性保持规则（Sticky）
- **无状态 3 轮粘性保持（借鉴 SillyTavern Lorebook `Sticky`）**：
  - 无论是 `04_原文世界书.json` 还是被玩家追问临时挂回的过去场景包（如已退场的 `T1`），触发扫描窗口从“仅当前 1 轮”放宽为 **当前输入 + 最近 2 轮已采纳正戏（共 3 轮无状态推导，支持回溯不串分支）**。
  - 效果：玩家连续 2–3 轮追问同一桩旧事时，就算第 2 轮改用代词（如“那赶车人长什么样？”），对应资料包仍稳定粘滞在尾部，**既不断档又不反复抖动缓存**；话题自然切走 3 轮后自动卸载。
- **切分降级解耦（修掉 P0-2）**：
  - 切分时动态验证每个包起止锚点/标题是否存在且严格有序。
  - 若因编剧大幅改稿导致任意锚点找不到：**仅把 `00` 回退为完整原文（`context_mode: "full_document"`，`omitted_packs: []`），绝不跳过事件跟踪（`trackEvents`）、日历提醒、代收放行或献舞插叙隔离**。
- `chapterRefs` 随实际加载的包过滤（未加载包的子标题不进入 `chapterRefs`）。
- 删除 `manual-review.ts` 中对 `charactersPath` 的 SHA-256 校验，以及 `event-tracking.ts` 中 21 个 `【已结·场景名】` 提示与解析逻辑（保留只读兼容：旧档若已有 `【已结·扬州首梦】` 可作为 `first_dream_done` 兼容信号）。

---

## 3. 模块二：预算治理、健康对话窗口与防死锁（修掉 P0-4 与 P1-3）

修改 `packages/engine/src/narrative/dynamic-context.ts`、`context-builder.ts`、`private-journal.ts`、`narrative/index.ts`：

### 3.1 近期对话采用「健康软窗口」，不再硬塞满 180k
- 保留 `recent-history.ts` 的**整轮保留机制**（永远以完整 `candidate_id` 回合为单位进退，绝不截断半轮，过滤 `ooc_*` / `intro_fixed` / `system_notice` / `decision_proposal`）。
- 设定正戏默认近期窗口软上限：**最多保留最近 `16` 个完整回合且不超过 `20,000` 序列化字符**（其中最近 `4` 个完整回合为硬保护底线；若某单轮异常超长导致 4 轮超 20,000 字，允许按可用预算保底放下尽可能多的完整最新回合）。
- 硬天花板仍保留 `maxNarrativePromptCharacters = 180_000` 兜底，但正常情况下每轮总长将稳定落在 **~125k–145k 字符（~90K–104K tokens）**，远离 128K 临界区。

### 3.2 严格的预算装配顺序（彻底解决优先级倒置与死锁）
从 `180,000` 硬上限中依次扣除，**严格遵循以下优先级**：
1. **必载层**：`system`（不变核 + 当前时段场景包）+ `03` 编剧补充 + `本轮输入` + `当前场景` + `尚待答复的问题` + `已定判定/命运骰` + `本轮事件核对` + `核心记忆与基础状态`。
2. **活跃待办层（防永久死锁！）**：
   - 取消 `matterBudget: "all"` 的无上限裸灌。
   - **优先保证结构化活跃事项**（未结 `dispatches` + `appointments`），体积极小（通常 < 600 字）。
   - 对于旧式 `【待办·...】` 文本待办：保留在 `notes` 9,000 字窗口之外的未结项，但设安全上限 **`4,000` 字符（优先保留最新未结项）**；若遇极端超限（连必载层 + 4 轮保护都放不下），按以下顺序渐进降级并记入 `repair_attempts` 告警，**绝不轻易直接 brick 玩家存档**：
     1. 缩减可选 `turnExcerpts`（世界书/02 摘录）
     2. 缩减 `old 待办` 额外回捞配额（最低退到 `1,200` → `0`，但保留最新结构化 `dispatches`/`appointments`）
     3. 省略可选 `omitContinuityHints`
     4. 仅保留可完整容纳的最新连续回合（至少 1 轮，极端巨轮才允许 0 历史但保留 `本轮输入`）
     5. 只有连 **不含历史、不含可选摘录的纯必载核** 自身仍超过 `180,000` 时，才在发网前拒绝并报错。
3. **近期完整对话层**：按软上限（`16` 轮 / `20,000` 字）与剩余空间取较小值，装入连续完整回合。
4. **远期原话证据层（`旧事原文`）**：最多 `3` 组，软预算 `5,000` 字符；严格在 `近期经过` 之后装入，不挤掉软窗口内已选定的完整回合（仅去重重叠块）。
5. **记录时间戳前缀（`labelRecords`）**：**挪回最后一步！** 仅用剩余预算（最多 `2,400` 字）为已选记录补充日期/跨日标注，**绝不允许再抢在 `近期经过` 和 `旧事原文` 之前吞预算**。

### 3.3 清理线上活体 `fullWriter` 与计数偏差
- **线上正式路径（`buildStoryContext`）不再调用 `fullWriter()`**！直接单次完成动态组装，彻底消除每轮 5–10 次 180KB JSON 序列化与 `JSON.parse(writer.user)` 浪费。`buildFullStoryContext` 仅作为离线回归/对照测试工具保留。
- 修复 `trace.history_omitted`（[context-builder.ts](file:///e:/个人开发项目/跑团开发/packages/engine/src/narrative/context-builder.ts#L277)）与 `history` segment 的 `truncated`（[writer.ts](file:///e:/个人开发项目/跑团开发/packages/engine/src/narrative/writer.ts#L312)）：分母只计**可进入近期经过的正戏块总数**，不再把 `intro_fixed` / `ooc_*` 算成被截断的历史。
- `JobRunner.claim()`（[jobs.ts](file:///e:/个人开发项目/跑团开发/packages/engine/src/runtime/jobs.ts#L233)）对 `ooc_question` 改为轻量查询（只读近期公开块与玩家事实所需的最少历史，不再全量拉取并双重 Zod 解析从第 0 轮至今的全部 events）。

---

## 4. 模块三：极简结构化事件状态（终结私记暗语与新旧断层）

### 4.1 契约扩展（`packages/contracts/src/internal.ts`，纯新增可选字段，零破坏）

1. 在 `HostChangeSchema` 新增三个极简可选字段：
   ```ts
   story_flags: z.array(z.enum([
     "gate_settled",       // 初十永定门排队与查验已落定
     "first_dream_done",   // 首次真正入睡之梦已醒（或明示跳梦结束）
     "theatre_done",       // 十四鸣玉园场内已散场或确认错过
     "dance_done",         // 十五夜献舞已演完或确认无观舞机会
     "joint_deaths",       // 联手宴酒成事，两王同夜身亡（原线病案不再启动）
   ])).max(8).optional(),

   dispatches: z.array(z.strictObject({
     id: z.string().regex(/^[\p{Script=Han}a-zA-Z0-9_:-]{1,24}$/u),
     kind: z.enum(["gate", "theatre"]),
     stage: z.enum([
       "name_only", "reported", "thinking", "entrusted",
       "intermediary", "delivered", "missed", "cancelled",
     ]),
     place: z.string().min(1).max(64).optional(),    // 原报去处 / 留话客店
     summary: z.string().min(1).max(240).optional(), // 简明所托大意或代收原话
   })).max(8).optional(),

   appointments: z.array(z.strictObject({
     id: z.string().regex(/^[\p{Script=Han}a-zA-Z0-9_:-]{1,24}$/u),
     stage: z.enum(["agreed", "cancelled", "met"]),
     at: StoryMomentSchema.optional(),               // 仅精确时辰填；模糊时段省略
     note: z.string().min(1).max(240),               // 约定原话、地点与发起人
   })).max(8).optional(),
   ```
2. 在 `WorldStateSchema.host` 中新增对应持久化投影（全部 `.optional()`，完全兼容旧存档）：
   ```ts
   story_flags: z.array(StoryFlagSchema).max(16).optional(),
   dispatches: z.array(StoredDispatchSchema).max(32).optional(),     // 含 since_clock / updated_clock
   appointments: z.array(StoredAppointmentSchema).max(32).optional(), // 含 updated_clock
   ```
3. **`domain/host.ts` (`recordHostChange`) 原子合并、上限淘汰与 `modelRuling` 边界**：
   - `story_flags`：幂等去重追加（上限 `16`）。
   - `dispatches`：按 `id` 归并更新；同一 `id` 已进入终态（`delivered` / `missed` / `cancelled`）后禁止倒退；首次出现 `reported` 时锁定 `address_clock`（留址时辰），用于准确判断十一、十二日白天留址的当日下午回话窗口。**防长局超限崩溃**：条数超过 `32` 时优先淘汰最旧的终态记录（`delivered` / `missed` / `cancelled`），仍超限时保留最新 32 条，保证 `WorldStateSchema.parse` 永不因数组超限抛错。
   - `appointments`：按 `id` 归并更新，改约直接覆盖同 `id` 的 `at` 与 `note`；条数超过 `32` 时优先淘汰最旧的非 `agreed` 项，再保留最新 32 条。
   - **`writer.ts:404-408` (`modelRuling`) 判定轮空数组清理（关键防炸点！）**：`domain/narrative.ts:220` (`checkDecision`) 在提出 `decision` 时要求 `proposal.ruling` 为空对象（`Object.keys(proposal.ruling ?? {}).length === 0`）；模型经常在判定轮顺手吐出 `story_flags: []`、`dispatches: []`、`appointments: []`、`reflection_notes: []`。必须将这四个新字段（以及空字符串 `reflection_note`）一并加入 `writer.ts:405` 的判定轮空字段剔除表，且在 `modelRuling` 入口剔除模型意外臆造的 `episode_recap`（仅引擎压栈模块可写入 `episode_recap`）。
   - **公开隔离（`domain/narrative.ts`）**：
     - `internalTerms` 同步加入 `"story_flags"`, `"dispatches"`, `"appointments"`, `"episode_recaps"`, `"episode_recap"`, `"reflection_note"`, `"reflection_notes"`, `"分日情节纪要"`, `"active_packs"`, `"omitted_packs"`。
     - 所有 `host.dispatches` 中 `stage !== "delivered"` 且 `summary.length >= 6`、且未出现在 `shared` / `known` 中的 `summary`，与旧版 `mansion.messages` 一样纳入 `assertVisible` 的 `undisclosed` 隐私保护（注：玩家自己发出、已写在 `playerWords` / `history` 中的口信受 `!known.includes(value)` 自然豁免，NPC 侧未送达回话严防外泄），并在实际当面转告送达（`stage: "delivered"`）时统一走 `witnessedRelays` 放行！

### 4.2 向后兼容与瘦身 `privateInstructions`
- `event-tracking.ts` 与 `event-review.ts` 读取事件来源优先级：**`state.host.dispatches / appointments / story_flags`（新版结构化） + 只读兼容旧档 `state.mansion / state.banquet_wine / state.calendar` 与旧式 `【待办·府门传话/散戏再约/约见】`**。
- **彻底删除** `privateInstructions` 里 10 余条冗长、易错的中文管道符模板说教（如 `短名用「府门传话」加中文序号，内容用「仅留名」或「已留址」加｜...`、`可用场景名为...`、`四段分记【已结·舞忆一】...`），只在 `hostProtocol` 用 3 行简明说明 `story_flags` / `dispatches` / `appointments` 三个字段，大幅减轻模型认知负担与 JSON 出错率。

---

## 5. 模块四：校验层大瘦身与去过拟合（修掉 P1-1）

重构 `packages/engine/src/narrative/perspective.ts` 与 `event-tracking.ts`：

### 5.1 必须删除或降级为软提示的过拟合脆性规则
以下规则在真实自由跑团中误杀风险极高，**全部移除硬拒稿**：
1. **删除 `perspective.ts` 中 `privateWorks` 对 `心想/心里/暗想/默念` 的抓取**（L47–48）及由此衍生的单私作校验（L194–218）—— 避免玩家任意心理独白锁死后续正常对白，也避免模型未逐字抄诗进 `memories` 时陷入 3 稿死循环。*(仅保留对明确书写/绘画且明确藏匿物件的温和写作提示，不再做脆性子串硬拒稿。)*
2. **删除 `perspective.ts` 中 `unsupported remembered reply`（L181–189）与 `misdated reply`（L176–180）硬拒稿** —— 改由准确的 `旧事原文` + 距今跨日标注让模型自然说对，不误杀正常转述与扬州前史。
3. **删除 `perspective.ts` 中针对「折纸船不动画纸」的硬编码提示（L135–137）**与 `dynamic-context.ts:165` 的「对账/清账」特判。
4. **删除 `event-tracking.ts:checkRetelling` 中对 `party.test(delivery)` 扫描私记的拦截（L515）及 L525「见面词后禁止同一对话块带任何尾句」的过严拦截** —— 仅保留对**明确代收原话（`intermediary`）不得混入原稿示例“当年江南听过”**的保护。

### 5.2 必须保留并加固的 5 条普适零误杀硬红线
1. **公开投影与视野隔离**（已有 `domain/narrative.ts`）：未辨声源不泄真名、隔墙不写脸部神态、私记与未送达口信不外泄。
2. **锁骰、时间单调递增与快进上限**（已有）：绝不重抽锁骰、不超快进授权。
3. **献舞四段仅玩家往事隔离（加固！）**：
   - 不再依赖模型是否自觉写 `【已结·舞忆一/二/三/四】`！
   - 直接从 `ctx.history` 识别献舞四段插叙（匹配 `00` `#dance-15` 块引用段时，**先统一规范化中英文引号 `“”「」『』`**，解决 `“好春杏...”` 改用直角引号漏检的问题），自动给对应历史块贴 `范围: "演出往事，仅玩家看到"` 并将未曾由翩翩转述/知宥亲历的四段纳入拦截，防止写进 `知宥已知事实` 或 `shared: true` 记忆。
4. **精确约见时辰不静默越过**：
   - 统一读取结构化 `appointments`（及旧档精确时间待办），若本轮 `elapsedMinutes` 跨过 `at` 且未在 `appointments` 更新进展（`met` / `cancelled` / 改约新 `at`），明确打回要求停在决定点或更新进展。
5. **跨日受托口信核对 & 代收原话放行**：
   - 受托口信（十一/十二白天留址或十四夜散戏再约）在跨日时若仍停在 `entrusted` 且未更新为 `intermediary` / `delivered` / `missed` / `cancelled`，提醒模型更新进展。
   - 掌柜/店小二/门房在原报地点当面转告且同步记为 `delivered` 时，新旧两套代收（`host.dispatches` 与旧 `mansion.messages`）均自动放行 `assertVisible`。

> **边界统一要求**：将上述第 3–5 条精简后的普适校验封装为独立的纯函数 `reviewNarrativeBoundaries(ctx, proposal, manualText)`，在 `createModelNarrator` 与可注入的验证路径中保持口径一致，且不再绑定 `manual.verified`。

---

## 6. 模块五：融合 MemGPT / Generative Agents × SillyTavern 的三层防遗忘记忆引擎

> **重要背景发现**：审查 [domain/host.ts](../../packages/engine/src/domain/host.ts#L20-L73) 发现，现代 `host_recorded` 新局中 `HostChangeSchema` 没有写 `state.reflection` 的入口，导致 [writer.ts:234](../../packages/engine/src/narrative/writer.ts#L234) 每轮都在传空的 `她的心境: []`！本次将 **Stanford Generative Agents 的定期人物反思** 与 **SillyTavern 的 Append-Only 分章回忆卡片（MemoryBooks）** 合并在一趟轻量调用里，**一举同时解决「16 轮外金鱼记忆」与「林翩翩长程心境空置」两大问题**，且**不新增任何本地大模型或 Reranker 安装包**（零 APK 膨胀）。

### 6.1 两大成熟体系的融合映射

| 记忆层 | 业界原型 | 落到《雪落无声》的具体机制 | 解决的遗忘类型 |
| --- | --- | --- | --- |
| **L1 · Core Memory（核心工作内存）** | **MemGPT / Letta**（常驻 RAM + 原地覆写槽位） | `system` 不变核（`01` 全本 + `00` 骨架）+ `WorldState.host` 的结构化 `story_flags` / `dispatches` / `appointments` + `inventory` / `calendar` | 硬约定、改约覆写、在途口信、道具归属、病程节点 **100% 永不遗忘** |
| **L2a · Append-Only 分章回忆卡片** | **SillyTavern MemoryBooks / Rolling Summary** | 每滑出 16 轮窗口满 **8 轮**（或跨日 ≥ 4 轮）固化 1 张不可变卡片（含日期、轮次区间、`shared`、`zhiyou_only`、1–2 句原话金句锚点），**绝不反复覆写整本旧摘要**（防多代复印失真），注入在 `近期经过` 紧前面 | **根治“玩家不提关键词时，忘记 20 轮前共同经历脉络”的金鱼记忆** |
| **L2b · 定期人物心境反思** | **Stanford Generative Agents Periodic Reflection** | **搭车 L2a 同一趟轻量 `extractor` 调用（0 额外请求！）**，同步生成 1 条林翩翩阶段心境沉淀写入 `state.reflection`（写清她此刻信到了哪里、哪句原话触动/刺痛了她、仍悬着什么疑问——**绝不打好感分**），直接激活 `她的心境` 槽位 | 长局情感演进与心理连贯性不断裂，避免 40 轮后人物退回初始态度 |
| **L3 · 三维加权混合档案检索** | **Stanford 三维检索打分 + SillyTavern Vector RAG + 混合 RRF** | 合并新旧两套召回为唯一 `旧事原文` 管线；榨干已打包的 24MB `bge-small-zh-v1.5`（全池缓存 + BM25 混合 RRF + 重要性加权 + 3–5 轮邻接扩展），取消 `overlap >= 2` 与 10 条硬门槛 | 几十轮后纯换词文学隐喻也能精准捞回原话与语境 |
| **L4（可选试验口）· 主动翻档** | **MemGPT `archival_memory_search`** | 默认关闭、仅在对比试验中可开启：仅当自动检索为空且模型显式返回 `{ recall_query }` 时，本地 10ms 跑一次混合检索补回已获准原话再出稿（每轮至多 1 次） | 用对照实测验证在已有 L1–L3 后是否还有边际收益，再决定正式版留不留 |

### 6.2 L2a 分章回忆卡片 + L2b 定期心境反思实现规范（严格事件溯源、100% 兼容存档校验）

> **事务与存档重放红线（必读 `storage/archive.ts:266,285,337,386` 与 `runtime/jobs.ts:389`）**：
> - **严禁在回合提交后异步直接改写 `branch.state` 或写入 `candidate_id: null` 事件！** 否则 `archive.ts` 导出/导入校验必报 `Branch snapshot differs from its checkpoint and facts` 或 `Story records require an adopted candidate`。
> - **严禁在 `decision_preview` 回合附带任何 `ruling` / `events`！** 否则触发 `checkDecision` (`Unexpected decision`) 与 `Preview changes saved facts`。

1. **存储、归约与防超限（不新增 SQLite 表、不新增 `WorldEvent` 类型）**：
   - 在 `packages/contracts/src/internal.ts` 中新增 `EpisodeRecapSchema`：
     ```ts
     const EpisodeRecapSchema = z.strictObject({
       from_turn: z.number().int().positive(),
       to_turn: z.number().int().positive(),
       lunar_date: z.string().min(1).max(32),
       shared: z.string().min(1).max(260),                  // 两人共同经历与关键转折（仅据公开正文）
       zhiyou_only: z.string().min(1).max(160).optional(),  // 知宥独行所见（明确标注翩翩未知）
       anchors: z.array(z.string().min(1).max(60)).max(2).optional(), // 1-2 句原话金句锚点
     });
     ```
   - 在 `HostChangeSchema` 新增两个可选字段：`episode_recap: EpisodeRecapSchema.optional()` 与 `reflection_notes: z.array(z.string().min(10).max(240)).max(4).optional()`（`modelRuling` 同时兼容单条 `reflection_note` 归一化为数组，并屏蔽 writer 直接输出 `episode_recap`）。
   - 在 `WorldStateSchema.host` 新增 `episode_recaps: z.array(EpisodeRecapSchema).max(32).optional()`（`state.reflection` 复用已有 `stringList` 上限 1,000）。
   - **`domain/host.ts` (`recordHostChange`) 确定性合并**：
     - 收到 `change.episode_recap`：按 `(from_turn, to_turn)` 幂等去重追加进 `next.host.episode_recaps`；若条数超过 `32`（超长 300+ 轮马拉松局），确定性保留**最早 2 张开局定调卡 + 最新 30 张**，确保 `WorldStateSchema.parse` 永不溢出。
     - 收到 `change.reflection_notes`：去重追加进 `next.reflection`（`slice(-1000)`）。
   - **事件溯源闭环**：因为 `episode_recap` 与 `reflection_notes` 完全走现有的 `{ type: "host_recorded", change }` 原子落盘进该轮 `candidate.events`，`replaySavedCandidate(parent, events, result_state)`、`archive.ts` 导出/导入、`backtrack_to_turn` 回溯、`fork` 分支、`edit_fact` 与 `regenerate_latest` **天然 100% 确定性一致**，回溯到 `from_turn` 之前时卡片与反思自动消失、绝不跨分支串记忆！
2. **执行时机与双轨生成（新建纯模块 `packages/engine/src/narrative/memory-compaction.ts`，由 `createModelNarrator.propose()` 编排）**：
   - **纯度与隔离**：`buildStoryContext()` 保持纯函数且**绝不修改入参 `ctx`**（可接收可选参数 `pendingCompaction` 做浅拷贝叠加预览），保证所有固定叙事器（`createFixedNarrator`）与单元测试零副作用。
   - **触发条件**：仅在 `createModelNarrator.propose()` 的 `player_action` / `continue_narration` / `decision_result` 回合开始前检查一次（`ooc_question`、`fast_forward`、`ctx.fact_edit` 与 `writer` 重试轮均跳过，同一 `propose()` 内缓存 `pendingCompaction` 绝不重复调用）：
     - 统计当前分支已采纳正戏中「位于 `近期经过` 16 轮窗口之外、且 `turn_index > last_recap.to_turn`」的未归档回合数；达到 **8 轮**（或发生农历跨日且 ≥ 4 轮）时触发压缩该批回合。
   - **轨道 A（轻量 `extractor` 合并调用，限时 12s，失败不阻断）**：
     - 输入**仅**发送这批 4–8 轮的已采纳公开 `StoryBlock`（已剔除献舞仅玩家插叙与 OOC）+ 对应轮已确认的 `facts` / 与翩翩交互标记（仅 ~1–2K tokens，**严禁带 `00`/`01` 全本，严禁传入 `host.notes` 私记与未送达 `dispatches`**）。
     - 一次输出 `{ shared, zhiyou_only?, anchors?, pianpian_reflection? }`，经 `outputRule` 与 `reservedPhrases` 校验无误后采纳：
       - `episode_recap` **仅记录公开已演剧情与事实**，绝不纳入 `assertVisible` 禁止子串表；
       - **`pianpian_reflection` 防误杀规范（必守 `domain/narrative.ts:101,112`）**：因为 `state.reflection` 会被 `assertVisible` 与 `canShowSuggestedAction` 做**子串黑名单匹配**，提示词与校验必须要求 `pianpian_reflection` 使用**第三人称主持分析口吻（≥ 10 字，如 `【心境·二月十四】她听过他这番话后，嘴上虽仍拿话挡着，心里已松动了先前的打算。`），严禁写入短对话原句（如「我喜欢你」）**，既严防心理私记泄露又绝不误杀后续正常对白！
   - **轨道 B（离线/超时/校验失败时的纯程序确定性兜底）**：
     - 若轨道 A 不可用、超时（12s）或未过安全校验，程序直接从该批回合的 `history_moments.records` 提取去重后的高权重里程碑、公开事实、道具与关系变化拼成确定性卡片（不生成 `reflection_notes`），绝不阻塞玩家出稿。
   - **落盘挂载点**：在 `createModelNarrator.propose()` 拿到通过校验的 `proposal` 后、提交最终 `approve(proposal)` 前，**仅当 `!proposal.decision`** 时将 `pendingCompaction` 合并进 `proposal.ruling`（附 `episode_recap` 与 `reflection_notes`）；若本轮产出 `decision`（预览态），本轮不挂，留待骰后 `decision_result` 或下个普通回合自然落盘。
3. **提示词位置（借鉴 SillyTavern 精确深度注入）**：
   - `分日情节纪要` 放在 `user` 中 **`近期经过` 紧前面**（展示上限 `3,600` 字，含最早 2 张开局定调卡 + 最新卡片；单条分列 `共同经过` / `仅知宥亲历（翩翩未知）` / `原话锚点`，明确提示「仅知宥亲历的内容翩翩并不知情，除非后续已在共同经过或近期经过中当面告知」）；
   - `她的心境`（`state.reflection`）保留在 `幕后人物记忆` 中；
   - `03_编剧补充规则` 保持在 `本轮输入` 紧前面（Depth 1 黄金注意力区）。

### 6.3 L3 三维加权混合原话检索（BM25 + 全池缓存 BGE + Importance RRF）

梳理整合 `evidence-recall.ts` / `automatic-evidence.ts`（`旧事原文`）与旧版 `progress.ts` / `semantic-recall.ts`（`主持记录摘记`）：

1. **打破当前 BGE 的两道人工枷锁 + 引入三维打分 + 移动端冷启动护栏**：
   - **移除 [evidence-recall.ts:144](../../packages/engine/src/narrative/evidence-recall.ts#L144) 的 `overlap >= Math.min(cue.keys.size, 2)` 硬门槛与 `slice(0, 10)` 粗排截断**：此前玩家一旦用文学隐喻完全换词（共享汉字 < 2 个），候选句直接被判 0 分，BGE 根本看不到！
   - **启用全池向量缓存 + 冷启动增量上限（榨干已打包的 24MB `bge-small-zh-v1.5` 并防 Android APK 超时）**：
     - 将 `WeakMap<RecallEncoder, Map<string, Float32Array>>`（上限 2,000 条 LRU）接入 `evidence-recall.ts`，按已获准证据块的 `block_id + text hash` 缓存 512 维单位向量（若 `revise_expression` 修改过正文，`text hash` 自动失效重算）。
     - 使用真实端口方法 `RecallEncoder.encode(texts, signal)`：每轮仅对 **本轮 query + 至多 `24` 条未缓存候选块（按 BM25 + 重要性 + 近度优先）** 调用一次 `encoder.encode`；已缓存块全部参与内存纯点积扫遍（几百条点积 < 2ms）。这样即便在 Android 手机端冷启动重载 100 轮旧档，首轮也在 < 1s 内完成不触碰 1,800ms 超时，2–3 轮后全池自然预热完毕；若 `encode` 超时或异常，**无感降级为 BM25 + 已命中缓存的 BGE 分数**，绝不报错也绝不丢弃 BM25 命中。
   - **BM25 + BGE 混合 RRF + 重要性/时序微调（Stanford 检索公式轻量化版）**：
     - **字词/BM25 路**：专名、引语、物品名、N-gram 字词匹配排名；
     - **BGE 语义路**：全池已获准对话块余弦相似度排名（保留有效下限如 `>= 0.60` 与歧义弃权，防强拉无关闲聊）；
     - **Importance 重要性加权（无模型开销、纯结构信号）**：属于物品交接（`matterId: "item/..."`）、约定变更（`exchange` / `appointments`）、未答提问（`question/...`）或 `episode_recaps.anchors` 命中块的候选，给予温和加权（如 `× 1.15`），让高价值承诺/关键原话在同分时压过“随口喝茶”；
     - 两路经 **RRF（`1 / (60 + rank)`）** 融合取 Top-3 组（每组按原逻辑扩展 3–5 轮邻接对话，软预算 5,000 字）。
   - **新旧召回零冲突共存策略（保护旧档与 32 个现有回归测试）**：
     - 现代正戏局（`ctx.earlier_witnesses` 为空，或相关事实已被 `旧事原文` 召回）：**完全跳过 `progress.ts` / `semanticMatches` 与 `主持记录摘记`**，零重复调用、零字段重叠。
     - 仅当 `ctx.earlier_witnesses?.length > 0` 且未被 `旧事原文` 覆盖时（旧版无完整历史块的检查点档及 `beta-context.test.ts` / `semantic-recall.test.ts`），继续保留 `主持记录摘记` 兜底（且直接在动态预算后计算，不再先跑废弃的 `fullWriter()`）。
2. **补齐 4 个核心玩法召回盲区（`automatic-evidence.ts`）**：
   - **开放偏院隔墙（`behind_wall`）**：只要 `ctx.state.identity_known && (visibility === "face_to_face" || visibility === "behind_wall")`，未点名他人时即允许为 `pianpian` 召回共同见闻原话。
   - **开放非翩翩 NPC 跨旁白轮对话**：不再要求该 NPC 必须在 `ctx.history.at(-1)` 刚说过话；只要玩家明确向其发问/提及（如“我问掌柜/老林头/春杏……”）且 `Object.hasOwn(ctx.state.knowledge, npc)`，即允许召回该 NPC 与知宥的共同见闻原话。
   - **支持同轮多件物品交接**：移除 `if (changed.length === 1)` 限制，改为遍历 `for (const item of changed)` 分别建立 `matterId: "item/" + item` 索引。
   - **修复无引号提问误撞 `privateAction`**：把 `写下/纸上` 等可能作为追问对象的词移出无引号拦截，只有真正明确的内心独白（`心里想/暗想/默念/心底/只在脑中` 且无 `问/说/告诉/记得`）才跳过召回。
3. **清除召回过拟合补丁**：
   - 删除 `automatic-evidence.ts:241` 的 `name.at(-3) + name.at(-1)` 拆词黑魔法，改为通用的 **2–4 字后缀/核心词切片**（不针对单个道具写死下标）。

---

## 7. 文件级改动清单与建议实施顺序

请 Codex 按以下 5 个里程碑顺序推进，每步自测通过后再进下一步：

1. **Step 1 · 契约与归约器**
   - 修改 `packages/contracts/src/internal.ts`（`HostChangeSchema` & `WorldStateSchema.host` 增加 `story_flags` / `dispatches` / `appointments` / `episode_recap(s)` / `reflection_notes`；同步 `TurnSourceTrace` 增加可选 `active_packs?: string[]`、`omitted_packs?: string[]`、`static_core_characters?: number`）。
   - 修改 `packages/engine/src/domain/host.ts`、`packages/engine/src/domain/narrative.ts`（合并归约、数组上限淘汰防长局溢出、隐私保护、新增内部词黑名单、支持新旧两套 `witnessedRelays`）。
   - 运行 `node packages/contracts/scripts/generate-public-fixtures.mjs --check` 确认公开契约零污染。
2. **Step 2 · 锚点分幕与多 Provider 缓存锁死**
   - 重构 `packages/engine/src/narrative/manual-review.ts`（按锚点/标题切分 `CORE_00` + `T1/T1b/T2/T3/T4/T5/T6`，给 3 处无标题跨日小尾巴补极简标题，删全局 `hold` 与 `01` SHA-256 锁，锚点异常仅回退 `00` 全文）。
   - 修改 `packages/engine/src/narrative/writer.ts` 与 `packages/engine/src/providers/index.ts`（重排 `system` 为 Block 1 不变核 + Block 2 活跃幕段 + Block 3 粘性召回，支持 Anthropic 双断点 `cache_control` 跨幕命中；更新 `modelRuling` 判定轮空数组清理与 `hostProtocol` 简洁说明）。
3. **Step 3 · 事件跟踪与校验层大瘦身**
   - 重构 `packages/engine/src/narrative/event-tracking.ts` & `event-review.ts`（优先读结构化 `story_flags`/`dispatches`/`appointments`，只读兼容旧档，删除 21 个场景名暗语模板与 `checkRetelling` 过拟合规则）。
   - 大幅瘦身 `packages/engine/src/narrative/perspective.ts`（移除脆性正则，强化献舞 `intercuts` 直接正文锚定 + 引号规范化）。
4. **Step 4 · 预算治理、L2 记忆压栈、L3 混合召回与性能清理**
   - 新增 `packages/engine/src/narrative/memory-compaction.ts`，并接入 `packages/engine/src/narrative/index.ts`（`createModelNarrator.propose()` 非判定轮原子附带 `episode_recap` + `reflection_notes`，轨道 A 12s 限时 + 轨道 B 确定性兜底）。
   - 重构 `packages/engine/src/narrative/dynamic-context.ts` & `context-builder.ts`（移除线上 `fullWriter()`、确保不修改入参 `ctx`、实施 16 轮/20k 软窗口、`labelRecords` 移至最后、待办保护上限与渐进降级防 180k 死锁、修 `history_omitted` 计数、兼容 `earlier_witnesses`）。
   - 优化 `packages/engine/src/narrative/automatic-evidence.ts` & `evidence-recall.ts`（全池缓存 BGE + 24 块冷启动增量上限 + BM25/Importance RRF、补齐 4 个盲区、去 `at(-3)+at(-1)` 过拟合）。
   - 优化 `packages/engine/src/runtime/jobs.ts`（`ooc_question` 轻量查询，不拉全史 events）。
5. **Step 5 · 自动化测试迁移、新增与最小必要实测**
   - **明确需要迁移为 v2 预期的 3 处旧断言**（切勿为了兼容旧版坏行为而倒退设计）：
     - `tests/narrative/manual-tracking.test.ts:126-127`：原断言“改 1 字就返回 `verified: false` 且清空 `checks/guidance`” → 改为验证锚点切片成功、且破坏锚点时仅手册回退全本而 `checks/guidance` 依然正常生效。
     - `tests/narrative/dynamic-context.test.ts:42,63,80-82`：原断言 `omitted_sections` 为 `["intro","theatre"]`、改 1 字回退全本、以及 20 条长待办抛出 `GENERATION_FAILED` → 改为验证 v2 分幕包 ID、锚点缺失才回退、以及长待办软上限降级后正常出稿（`<= 180,000`）不死锁。
     - `tests/narrative/sources.test.ts:229`：原断言 `omitted_sections` 为 `["intro"]` → 更新为对应时刻的 v2 分幕包 ID。
   - **必须保持 100% 原样绿灯不得破坏的既有测试集**：`providers.test.ts`、`beta-context.test.ts`、`semantic-recall.test.ts`、`archive` 导出/导入与全套 S01–S04 / R01–R28 测试。
   - 记录结构化验收报告至 `docs/handoff/CODEX_TIME_PHASED_V2_VERIFICATION.md`（供主核心大脑验收）。

---

## 8. Codex 自测清单 & 主核心大脑终验矩阵

Codex 交付前必须全部跑通以下验证，并在验收报告里如实贴出观测数据（**先全离线跑透，最后仅做小规模代表性真模型抽测，严禁大批量盲跑烧 token**）：

### A. 自动化离线必过项（全部必须 100% 绿灯）
1. **静态与边界**：
   - `node node_modules/typescript/bin/tsc --noEmit --pretty false` 零报错
   - `node packages/contracts/scripts/generate-public-fixtures.mjs --check` 通过
   - `git diff --check` 无空白错误；`frontend/` 与 `哀鸿·雪落无声_v26.5/` **零改动**
2. **无损分幕与编剧强制清单守护测试**：
   - 断言 `01_人物.md`（49,295 字含全部 Reflection）在所有时间点、所有场景中**逐字节 100% 出现于 `system` 前半段**。
   - 断言编剧 11 项清单（含 `§8.1`）在所有时间点**逐字节 100% 出现于不变核**。
   - 断言原始切片 `TOC + CORE_00(去3行补标) + T1 + T1b + T2 + T3 + T4 + T5 + T6` 拼接字节数严格等于 `00` 全文（零丢字、零重叠）。
3. **前缀 KV Cache 与 Anthropic 双断点测试（核心 P0 验收！）**：
   - 同一幕内连续两轮（一轮 `free_action`，下一轮 **`npc_question_pending`**），断言 **`raw_system` 100% 逐字节相等**（`raw_system_1 === raw_system_2`）！
   - 跨幕切换时（例如初十二 → 十四、十四 → 十六），断言前 `static_core_characters`（`#1 契约 + #2 01全本 + #3 CORE_00`，~100k 字）**100% 逐字节相等**，仅末尾 `#4` 变化！
   - 在 `providers.test.ts` 新增断言：Anthropic 三段式 `system` 发出带双 `cache_control` 断点的数组（Block 1 不变核 + Block 2 活跃幕段带断点，Block 3 粘性召回不带断点），代理拒绝时仍降级为纯串。
4. **按时间进退与跨日例外测试**：
   - 初十开局：仅挂 `T1 + T1b`，**不挂** `T2/T3/T4/T5/T6`（总字符明显低于 135k）。
   - 进入十三日且已离庙进城、首梦已醒：`T1` 与 `T1b` 自动退场（**无需模型手写任何 `【已结·...】`**）；若十三日仍在 `road` / `lumberyard` 养病或首梦仍未醒，对应包自动留守。
   - 十四日白天：`T2 + T3` 在场，`T4/T5/T6` 不在场；十四日傍晚进入 `T4`；十六日/十七日 `T3` 仍留守（覆盖主府小院探病），`T5` 进场（但若 `story_flags` 含 `joint_deaths` 且不在偏院则跳过 `T5`）；十八日 `T3` 自动退场仅留 `T5`。
   - 跨日快进（如十三日等至十五日）：自动挂载区间途径的 `T2/T3/T4`，且不静默越过精确 `appointments`。
5. **编剧工作台热改稿解耦测试（核心 P0 验收！）**：
   - 随意修改 `01_人物.md` 几个字 → 仍正常分幕挂载（`context_mode: "segmented"`），事件跟踪与献舞防护 100% 正常。
   - 破坏 `00` 某个锚点 → 仅 `00` 回退全本（`context_mode: "full_document"`），**事件核对（`checks`）、精确约见拦截、代收放行、献舞插叙隔离依然 100% 正常运行**！
6. **防存档死锁与预算优先级测试（核心 P0 验收！）**：
   - 往 `host.notes` 注入 30 条超长（每条 2,500 字）未结 `【待办·...】` → 触发可控降级告警，**仍能正常构造 `<= 180,000` 字符的合法请求，不发生永久死锁**！
   - 验证在空间有限时，优先装满 `近期经过`（至软上限）与 `旧事原文`，最后才给剩余空间贴 `labelRecords` 时间戳。
7. **结构化事件 & 新旧兼容 & 去误杀测试**：
   - 新局通过 `dispatches` 完成「府门留址 → 春杏受托 → 掌柜代收 → 掌柜当面转告 `delivered`」全流程，含 SQLite 落盘重开、回溯分叉、存档导出导入，均 100% 一致；未送达前 `assertVisible` 严防外泄，送达当轮正常放行。
   - 回归验证此前会导致误杀的反例全部**不再误杀**：① 玩家独处输入 `我心想：「明日午正去看看」` 后翩翩正常提及「明日午正」；② 玩家展示诗句后模型在 `memories` 记概括句；③ 春杏传话「请您今晚戌初到柳桥边一见。方公子，您看方便么？」；④ 私记中写「春杏见无旁人便转告」。
   - 验证献舞四段往事防越权在**模型未写 `舞忆一二三四` 标签**、且使用直角引号 `「好春杏……」` 时依然精准触发拦截。
8. **融合防遗忘（MemGPT/Generative Agents × SillyTavern）与混合召回测试**：
   - **Sticky 粘性保持（SillyTavern Lorebook）**：初十四已退场 `T1`，玩家第 1 轮追问「酒车」→ 挂回 `T1`；第 2 轮仅问「那赶车人当时神色如何？」（未再提酒车）→ `T1` 仍稳定粘滞且 `raw_system` 两轮逐字节一致；切话题 3 轮后自动卸回。
   - **L2a + L2b 不可变分章回忆卡片 & 定期心境反思（MemoryBooks + Generative Agents）**：长局超过 24 轮（前 8 轮滑出 16 轮窗口）→ 同一趟轻量调用同时生成第 1 张 `episode_recap`（含原话 `anchors`）并更新 `state.reflection`（验证 `她的心境` 在新局不再永远为空 `[]`！）；验证该轮 **SQLite 导出/导入（`archive.ts` `validateSnapshots` + `replaySavedCandidate`）100% 通过**，验证 `decision_preview` 轮不挂 `episode_recap`、回溯至第 8 轮前时卡片与反思随分支撤回、`reflection_notes` 采用主持分析口吻不误杀正常对白，且超过 32 张卡片 / 32 条 `dispatches` 时平滑淘汰不触发 Zod 溢出；离线降级轨道 B 同步验证通过。
   - **L3 零字面重合隐喻召回 + Importance 加权 + 移动端冷启动护栏**：旧对话含「裁缝铺的剪子……蚕吃叶子」，玩家用**零/单字重合的纯换词**追问 → 绕过原 `overlap >= 2` 枷锁，经全池缓存 BGE + BM25 RRF 精准召回原话，且二次查询命中向量缓存；高重要性承诺块与普通闲聊块竞争时优先排前；单轮未缓存块超 50 条时严格限幅编码 `<= 24` 条且超时优雅降级到 BM25 不报错。
   - 偏院隔墙（`behind_wall`）向翩翩追问旧话 → 成功召回 `旧事原文`。
   - 上一轮纯旁白后向掌柜/老林头问旧事 → 成功召回对应 NPC 共同见闻。
   - 同轮寄放两件物品 → 两件均可被后续提问召回。
   - 无引号追问「我问翩翩还记得我在纸上写下的那句话吗」→ 不被 `privateAction` 误丢弃。
9. **三份旧测试档回归与 A/B 记忆对照（`SNOW_REVIEW_PAPER=all`）**：
   - 177 轮全部通过、0 越界、0 公开泄漏，并统计新架构下每轮总字符均值/峰值、`近期经过` 完整轮次分布，以及开启 L2a/L2b 卡片+反思 vs 关闭 L2 在第 43 / 52 / 60 轮的记忆保真对比。

### B. 真实模型小规模抽验（建议 ≤ 8 轮，严控成本）
仅在离线全部 100% 绿灯后，用真实模型跑 **6–8 个高代表性场景**（如：初十新局开场+提问轮验证真实 `cached_input_tokens` 命中率、十四散戏后第二趟口信、掌柜代收转告、十三跨夜快进、十五献舞后追问学舞、偏院隔墙追问旧事），重点记录：
- 单轮总字符与 `input_tokens` / `cached_input_tokens`（验证真实体积下降与连续命中）
- 重写率（目标显著低于上一版的 24%）
- 公开正文可读性与角色扮演自然度（零 OOC、零暗语泄漏）

---

## 9. 附录：前端组后续小单（Codex 严禁修改 `frontend/`）

后端重构验收通过后，由前端组做 2 处极小文案对齐：
1. [frontend/src/play/WriterPromptViewport.tsx](../../frontend/src/play/WriterPromptViewport.tsx#L198) 与 [L497](../../frontend/src/play/WriterPromptViewport.tsx#L497)：将 `context_mode === 'segmented'` 渲染为「分幕挂载」（而非当前的「兼容摘要」/「编辑态」）。
2. 在「Prompt 实时视窗」顶部展示 `trace.active_packs` / `trace.omitted_packs` 与 `static_core_characters`，让编剧一眼看清本轮加载了哪几幕台本与静态缓存核体量。
