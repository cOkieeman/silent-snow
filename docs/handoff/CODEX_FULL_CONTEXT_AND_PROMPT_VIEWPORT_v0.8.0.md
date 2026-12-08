# Codex 派单：彻底移除 00/01 分段切片 + 确定性全本常驻 + 编剧 Prompt 实时视窗支持（v0.8.0）

> 责任边界遵守 `AGENTS.md`：
> - **Codex 负责**：`packages/contracts/`、`packages/engine/`、`tests/`
> - **前端组负责**：`frontend/`（编剧编辑模式右侧实时 Prompt 彩色视窗、后退/重 Roll/导出注入、放宽 `storyOverrideLoader.mjs` 锚点锁）

---

## 1. 背景与核心问题

经过实测验证，现有的「`00_开团与主持手册.md` + `01_人物.md` 按关键词/地点拆片注入」存在三个不可接受的缺陷：
1. **黑盒不可观测**：编剧或开发在某一章节说了一句话后，很难确定这一轮究竟命中了哪几条正则、注入了哪几段原稿、有没有被截断。
2. **不同 AI 模型表现严重分裂**：文学向输入常含蓄表达，一旦漏中 `ref-r1 / r2 / r4` 正则，强模型靠前文硬圆、中弱模型直接 OOC/失忆，与直接全本喂给 AI 效果差距极大。
3. **每轮 System 前缀变动导致 Prompt Caching 失效**。

经实测原稿真实体量：
- `00_开团与主持手册.md`：64,274 字（约 4.6 万 tokens）
- `01_人物.md`（含 Reflection 全十一节）：36,991 字（约 2.7 万 tokens）
- **两者全文合并仅 ~10.1 万字（~7.3 万 tokens）**，128K/200K/1M 主流模型全部原生吃得下。
- 唯有 `02_原作文本.md`（402 万字，~290 万 tokens）必须继续保持按需检索。

---

## 2. Codex 需落地的 4 项核心改动

### 2.1 彻底移除 `00` / `01` 的分段切片与字数截断（改为确定性全本常驻）

涉及文件：`packages/engine/src/retrieval/`、`packages/engine/src/narrative/writer.ts`、`packages/engine/src/narrative/index.ts`

1. **写作器（Writer）静态 `system` 前缀固定包含完整原文（零切片、零截断）**：
   - `#1` `writerRules` + `writerWaitFormat`（系统输出与视角契约）
   - `#2` **`00_开团与主持手册.md` 完整全文**（不按地点/关键词裁剪，不设 `max` 截断）
   - `#3` **`01_人物.md` 完整全文**（含完整 Reflection 一至十一节，不按正则裁剪，不设 `max` 截断）
   - **逐字节稳定**：只要 `00` / `01` 未热重载，每轮 `system` 字符串完全一致，确保最大化命中 Prompt Cache。
   - **重要顺序优化**：`03_编剧补充规则.md` **不要放在 `system` 中**，而是放在 `user` 尾部（`#8`，紧贴 `#9 本轮玩家输入` 之前）：
     1. 编剧高频修改 `03` 调教语气时，**100% 不击穿前面 7.3 万 tokens（`00 + 01`）的静态缓存**；
     2. 处于长上下文注意力最强的尾部黄金区，编剧规则服从度更高。
2. **动态 `user` 尾段严格按 `#4 ~ #9` 确定性顺序组装**：
   - `#4` `原著考据摘录`（`02_原作文本.md` 按需检索，仅触发时出现，标记 `lore_excerpt`）
   - `#5` `状态与人物记忆`（已成立关系、前情纪要、知宥已知事实、幕后人物记忆）
   - `#6` `近期经过`（最近对话流）
   - `#7` `当前场景与硬边界`（精确日期/时辰/地点/当面或隔墙视野 + 瘦身后的硬约束：删除与原稿重复或冲突的文风说教，只保留时间上限、视角防剧透、未授权不代玩家决定等硬锁）
   - `#8` **`03_编剧补充规则.md` 完整全文**（若存在，零截断，标记 `supplement`）
   - `#9` `本轮输入`（玩家原话，标记 `player_input`）
   - 彻底移除针对 `00`/`01` 的关键词正则切片（`story-guidance.ts` / `scene-chapters.ts` 中拼进 `user.相关原稿` 与 `本轮参考` 的旧逻辑）。
   - **放宽总字符预算上限（对齐确认）**：将 `packages/engine/src/narrative/index.ts` 的 `maxNarrativePromptCharacters` 从 `96_000` 上调至 **`180_000`**（约 13 万 tokens，完整容纳 101,265 字的 `00+01` 全本及动态尾段），`maxSupplementCharacters` 上调至 **`16_000`**；超预算时只裁剪较早的 `history` 与按需 `lore_excerpt`，**严禁截断或拦下 `00`、`01`、`03` 与 `player_input`**。
3. **保留 `02_原作文本.md` 按需检索**：
   - 仅在 OOC 问答或显式需要考据原著扬州旧事时检索 `02_原作文本.md`，命中摘录作为独立字段写入 `user` 尾段，并在 Trace 中如实标记为 `lore_excerpt`。
4. **保持状态抽取器（Extractor）轻量（关键成本控制！）**：
   - `extractor` 仅负责从刚生成的正文 `blocks` 抽取状态增量/表情/CG 候选，**不要**把 7.3 万 tokens 的 `00 + 01` 全本塞给 `extractor`，避免单轮输入成本翻倍。
5. **不破坏既有硬状态机与公开边界**：
   - 日期/时刻/地点/视野（`face_to_face` / `behind_wall` / `unknown_voice` / `offstage`）、掷骰判定、双版本乐观锁、CG 曝光回执、公开投影隔离（R01–R28）行为保持不变。

---

### 2.2 Provider 层开启 Prompt Caching 支持

涉及文件：`packages/engine/src/providers/index.ts`

1. **Anthropic 线路**：将静态 `system` 块（**仅包含 `#1 系统契约 + #2 00 全文 + #3 01 全文`，不含 `03`**）作为带 `cache_control: { type: "ephemeral" }` 的结构化 system block 发送（或兼容现有字符串格式时在 provider 内部封装为 `[{ type: "text", text: system, cache_control: { type: "ephemeral" } }]`）。`03_编剧补充规则.md` 统一留在 `user` 尾部 `#8`，确保编剧改 `03` 时 100% 继续命中 `00 + 01` 的静态缓存前缀。
2. **OpenAI 兼容 & Gemini 线路**：保持 `system` 内容逐字节不变以稳定命中自动前缀缓存。
3. **采集 Token 用量回传**：如 provider 响应体包含 `usage`（含 `prompt_tokens` / `input_tokens`、`cache_read_input_tokens` / `prompt_tokens_details.cached_tokens`、`completion_tokens` / `output_tokens`），透传回叙事结果，供 `TurnSourceTrace` 展示真实缓存命中情况。

---

### 2.3 扩展 `TurnSourceTrace`（严格仅限 `DevelopmentGameRuntime`，绝不进公开 `PlayerSnapshot`）

涉及文件：`packages/engine/src/runtime/development-checkpoints.ts`、`packages/engine/src/runtime/index.ts`、`packages/engine/src/narrative/index.ts`、`packages/engine/src/narrative/writer.ts`

保持 `GameRuntimePort` 与 `PlayerSnapshot` **100% 公开隔离不变**。仅扩展 `DevelopmentGameRuntime.getLastTurnTrace(campaignId)` 返回的 `TurnSourceTrace` 结构（向下兼容已有字段 `turn_id`、`sources`、`history_omitted`）：

```ts
export type PromptSegmentKind =
  | 'system_rules'  // 系统契约与输出格式
  | 'manual'        // 00_开团与主持手册.md（前端标紫）
  | 'characters'    // 01_人物.md（前端标蓝）
  | 'supplement'    // 03_编剧补充规则.md（前端标绿/琥珀）
  | 'lore_excerpt'  // 02_原作文本.md 按需检索（前端标青，仅触发时出现）
  | 'scene_state'   // 当前场景、已成立关系、前情纪要、知宥已知事实、幕后人物记忆、硬边界注意处
  | 'history'       // 近期经过对话流
  | 'player_input'; // 本轮玩家输入（前端标红）

export interface PromptSegment {
  id: string;
  kind: PromptSegmentKind;
  label: string;         // 中文可读标题，如 "00_开团与主持手册.md（全本常驻）"
  role: 'system' | 'user';
  characters: number;
  est_tokens: number;
  text: string;          // 实际发给模型的原样文本，零二次改写
  truncated: boolean;
}

export interface TurnPromptUsage {
  input_tokens?: number;
  cached_input_tokens?: number;
  output_tokens?: number;
}

export interface TurnRepairAttempt {
  attempt: number;
  stage: 'writing' | 'extracting' | 'validating';
  reason: string;
  correction?: string;
  raw_output?: string;
}

export interface TurnSourceTrace {
  turn_id: string | null;
  branch_id?: string;
  status?: 'generating' | 'completed' | 'failed';
  context_mode?: 'full_document';
  created_at?: string;
  model_label?: string;
  sources: { ref: string; characters: number; truncated: boolean }[];
  history_omitted: number;
  total_characters?: number;
  est_total_tokens?: number;
  usage?: TurnPromptUsage | null;
  segments?: PromptSegment[];
  raw_system?: string;
  raw_user?: string;
  /** 本轮模型原始输出与最终回复（用于编剧一键导出排障，不再靠口述反推） */
  writer_raw_output?: string | null;
  extractor_raw_output?: string | null;
  assistant_blocks?: Array<{ kind: string; text: string; speaker?: string }>;
  /** 本轮所有校验/复核打回及告警记录（即使整轮失败也必须落盘到 trace） */
  repair_attempts?: TurnRepairAttempt[];
  error_message?: string | null;
}
```

**关键实时性与失败必留痕要求**：
- 在 `writer` 组装完本次请求的 `system` + `user`、**发出 LLM 请求之前**，先立即写入一次 `trace`（`status: 'generating'`），这样前端在编剧按下发送的瞬间就能在「Prompt 视窗」里实时看到本轮注入；
- 每次发生校验打回/告警时，立刻追加到 `repair_attempts`；
- 无论本轮最终 **成功（`status: 'completed'`）还是报错失败（`status: 'failed'`）**，都必须把 `writer_raw_output`、`extractor_raw_output`、`assistant_blocks`、`repair_attempts`、`error_message` 完整留在 `trace` 中，确保编剧遇到任何宕机或出戏都能**一键导出完整“注入 + 回复 + 报错原因”黑匣子诊断包**发给程序！

---

## 2.4 根本架构修复：取消封闭式场景白名单阻断，支持无限自由度跑团（禁止打补丁式穷举）

**编剧实测暴露的深层架构问题**：
> 玩家翻墙潜入王府接近/进入翩翩里屋时，主持人卡在 `repairing`（「复核场景边界」）直至宕机。
> 根本原因不只是“漏了一条翻墙路线”，而是**企图用封闭的硬编码枚举白名单去穷举开放式跑团中玩家千万种自由行动**：
> - `packages/engine/src/domain/calendar.ts` 第 272–289 行 (`move`) 仅允许预设的少数 `method`（`residence_authorized` / `residence_disguise` / `courtyard_authorized`），任何自由潜入、翻墙、走偏门、进非预设房间都抛 `InvalidCalendarEvent`；
> - `packages/engine/src/domain/calendar.ts` 第 401–404 行 (`scene_contact`) 仅允许预设时间表与获准偏院成立 `face_to_face`，任何非预设潜入遇人都抛 `InvalidCalendarEvent`；
> - `packages/engine/src/narrative/index.ts` 捕获后不断把整轮打回 `repairing` 重写，最终耗尽重试直接宕机。

**必须从架构层根治（绝不靠“再补一个翻墙枚举”打补丁）**：

1. **硬拦截收窄为 4 条普适叙事红线（与具体场景/路线无关）**：
   - ① 不替玩家说话、行动或作承诺（`speaker !== "player"`，不伪造 `player_action`）；
   - ② 不篡改/重开已锁定的骰子点数与成败结果；
   - ③ 仅当**确实仍处于** `unknown_voice` / `behind_wall` 时，不泄露未辨认声源的姓名与墙内镜头（若玩家本轮确实翻墙/推门进入现场，视野可自然切为 `face_to_face`）；
   - ④ 输出合法纯文本 JSON，不泄露系统内部私记与未裁定结局剧透。

2. **地点与移动彻底解耦为「自由场景名 + 最近视觉背景锚点」**：
   - `LocationSchema`（17 个预设 ID）降级为**视觉背景与环境音映射锚点**（找最接近的预设背景，如王府里屋映射 `courtyard` 或 `prince_residence`），**不再作为禁止玩家前往新场景的硬围墙**；
   - 允许 `scene.location_label` 自由承接任意符合剧情的中文场景名（如「王府偏院里屋」「多铎主府柴房」「护城河冰面」「京城小茶馆」），不因“没预设过”拒收；
   - 玩家能否翻墙、潜入、贿赂进门、推门见人，**交给全本 `00_开团与主持手册.md` + 风险检定骰由 AI 主持人按常识裁决**，彻底移除 `calendar.ts` 对非预设入府/进院/见人路径的阻断式异常（`InvalidCalendarEvent` 仅保留给真正破坏数学/时间因果的非法值，如时间倒流、负分钟数）。

3. **状态抽取与日历同步分层落账规则（自由行动必须与存档一致，绝不撕裂下一轮视野）**：
   - 写作器生成的正文只要通过上述 4 条普适红线，**正文永远可以顺利提交给玩家**；
   - **A 类 · 空间与在场真相（必须随正文强制落账，禁止因旧路线白名单跳过）**：
     - `scene.location`（最近预设视觉背景锚点）与 `scene.location_label`（任意自由场景名）；
     - `scene.visibility`（`face_to_face` / `behind_wall` / `unknown_voice` / `offstage`）与 `active_stage`（人物在场与表情）；
     - 合法的时间推进（非倒流）、已锁定骰果、角色已知事实与记忆摘要。
     - 也就是说：**若正文写了「你翻墙进里屋当面见到了翩翩」，本轮存档必须直接更新为 `location_label: "王府偏院·里屋"`（锚点 `courtyard`/`prince_residence`）+ `visibility: "face_to_face"`**，取消 `calendar.ts` 中 `move()` 与 `scene_contact()` 对非预设路线的拒绝逻辑，保证下一轮视野和正文完全同步！
   - **B 类 · 旧剧本强前置日历里程碑（Best-Effort 软处理，仅记告警不回滚 A 类现场）**：
     - 仅当某条强前置日历里程碑事件（如依赖前置官线触发的特定里程碑）因玩家自由绕路而前提未满足时，在 `trace.repair_attempts` 记一条降级告警并跳过该条里程碑；**严禁因此打回重写正文、导致整轮宕机，或回滚 A 类的地点与视野落账**！

4. **回归单测覆盖**：
   - 覆盖多种非预设自由行动：① 翻墙潜入王府并进入翩翩里屋当面相见；② 前往未预设场景（如「多铎主府后院柴房」）；③ 模拟冲突枚举事件——全部要求 **0 无限复核、0 宕机、正文顺利提交、诊断 Trace 完整留痕**。

---

## 2.5 验收标准（Codex 自测项）

1. **全本零截断测试**：任意场景（含 W01–W11 及自由输入含蓄台词，不带“喜欢/带你走/香囊”等关键词）触发 writer 时，`trace.segments` 均包含完整的 `manual`（`00` 全文，`truncated: false`）和 `characters`（`01` 全文，`truncated: false`）；若有 `03_编剧补充规则.md`，必包含完整 `supplement`（`truncated: false`）。
2. **静态前缀稳定测试**：连续两轮不同输入的 writer 请求，`raw_system` 逐字节完全一致（`raw_system_turn1 === raw_system_turn2`），确保缓存命中。
3. **Extractor 轻量验证**：extractor 请求体积不包含 `00`/`01` 全文。
4. **热重载生效验证**：修改 `01_人物.md` 或 `03_编剧补充规则.md` 后下一轮请求，`segments` 中对应块立即体现最新修改文本。
5. **公开边界与全量回归**：`npm run check:fixtures`、`npm run typecheck`、`npx vitest run` 全部通过；`PlayerSnapshot` 与公开接口 0 泄漏任何私密文本或 `PromptSegment`。

---

## 3. 前端组配套计划（与 Codex 契约对齐，可并行落地）

前端严格只在 `developerMode === true`（编剧编辑模式）的测试游玩界面内提供 **「Prompt 实时视窗」**：
1. **实时彩色分块展示**：
   - 🟣 紫色：`00_开团与主持手册.md`（支持折叠/展开全文 + 句内搜索）
   - 🔵 蓝色：`01_人物.md`（自动提示并支持一键定位到刚刚在「单章实时编辑」改过的章节！）
   - 🟢 翠绿：`03_编剧补充规则.md`（编剧补充规则，默认展开可见）
   - 🔴 朱砂红：`本轮玩家输入`（默认展开高亮）
   - ⚪ 灰/青色：系统契约、当前场景与记忆、近期对话、及按需命中的 `02` 原作考据。
2. **仅限编辑模式的快捷闭环按钮**：
   - **↩ 后退一轮**（回溯到本轮之前，改稿后重发）
   - **↻ 重 Roll 本轮**（原输入立刻按最新稿重新生成）
   - **⬇ 导出本轮注入**（一键导出 `.md` 可读彩色分段报告或 `.json` 原始 `system + user` 全量快照）
3. **热重载体检同步放宽**：
   - `frontend/server/storyOverrideLoader.mjs` 在保留基本文档完整性检查的同时，不再因编剧增删/微调非核心子标题而误报阻断。
