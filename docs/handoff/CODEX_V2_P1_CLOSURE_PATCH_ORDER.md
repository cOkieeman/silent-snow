# Codex 派单：分幕上下文 V2 终验前 P1 收口小补丁单

> **派单方**：主核心大脑　｜　**执行方**：Codex　｜　**日期**：2026-12-18　｜　**目标**：仅关闭 91 轮真测暴露的 3 处精确代码根因 + 1 处测试夹具歧义，完成极小范围 4 靶复测后即可正式放行
>
> **红线提醒**：严禁修改 `frontend/`、`哀鸿·雪落无声_*` 原稿目录、`packages/engine/migrations/`、已有用户存档，严禁削弱 `writer-format-feedback.test.ts` 与 `model-output.ts` 既有的严格格式校验，严禁恢复架构单 §5.1 已取消的逐字硬拒稿。

---

## 一、精确 4 项最小改动（总计约 30–40 行代码）

### 补丁 1 · `memory-compaction.ts` 补齐每轮真实日期与地点（根治把「痘神庙」编成「裁缝铺旁相遇」）
- **已定位根因**：[memory-compaction.ts:118](../../packages/engine/src/narrative/memory-compaction.ts#L118) 传给压缩模型的 `row = { turn, together, blocks, shared }` **缺少日期、时辰和真实地名（`location_label`）**，导致模型看到对白里「裁缝铺的剪子」后被迫瞎猜见面地点并污染两轮后的 B26；同时 `pianpian_reflection` 使用相对时间词「明天」，跨日后语义错位。
- **改动清单**：
  1. [packages/contracts/src/internal.ts](../../packages/contracts/src/internal.ts#L208)：在 `StoryContextSchema.shape.history_moments` 元素中新增可选字段 `location_label: SceneMetaSchema.shape.location_label.optional()`（仅请求内临时元数据，不改公开契约与存档格式）。
  2. [packages/engine/src/storage/transaction.ts](../../packages/engine/src/storage/transaction.ts#L133-L154)（`adoptedStory`）、[packages/engine/src/runtime/jobs.ts](../../packages/engine/src/runtime/jobs.ts#L251) 与 [packages/engine/src/runtime/review-history.ts](../../packages/engine/src/runtime/review-history.ts#L72)：从 `result_state.scene.location_label` 读取并透传到 `history_moments[i].location_label`（老档若缺失则保持 `undefined`）。
  3. [packages/engine/src/narrative/memory-compaction.ts](../../packages/engine/src/narrative/memory-compaction.ts#L15-L23,L118)：
     - 每条 `row` 补充 `date`（如 `二月十二 申正`，由 `describeStoryMoment` + `traditionalTime` 生成）与 `...(moment.location_label && { location: moment.location_label })`（纳入 `budget` 计算，不涨 2,600 总上限）。
     - 在 `instructions` 中明确补两句：
       - 「时日与地点以每条的 `date`、`location` 为准，严禁把对话中的比喻、故事或提及的铺子写成两人见面地点。」
       - 「`pianpian_reflection` 开头用 `【二月十二】` 标明该批末轮农历日期，涉及约定写明确日期或『次日之约』，不用『明天』『昨日』『今儿』等相对时间词。」（核对 `isReflectionNote` 已天然兼容 `【二月十二】` 前缀且不会撞 `【待办·/【已结·`。）
- **离线回归**：在 `tests/narrative/memory-compaction.test.ts` 补测试验证压缩输入携带 `date` 与 `location`、以及 `【二月十二】她相信……` 通过 `isReflectionNote` 与 `approveNarrative`。

### 补丁 2 · `writer.ts` 修复 `question` 复测 3 稿耗尽的两处精确代码根因
- **已定位根因**：复测记录显示 `question` 第 1 稿和第 3 稿正文质量都完全合格，却被两处代码/提示细节误杀：
  1. 第 1 稿复述了玩家原话「小生方知宥，从扬州来。」，因 [writer.ts:422](../../packages/engine/src/narrative/writer.ts#L422) 的 `speechTag` 正则只认 `(?:说|问|道)`、**漏了 `答` 字**，认不出玩家输入 `我答道：「小生方知宥，从扬州来。」`，导致 `withoutPlayerEcho` 未触发而死于 `$.blocks[0].speaker=invalid_enum_value`。
  2. 第 3 稿守卫指路后，因 [writer.ts:120](../../packages/engine/src/narrative/writer.ts#L120) 没写明留置嘱咐后的 `response_point` 类型，模型沿用上一轮填了缺 `question` 的 `npc_question_pending`，死于 `$.ruling.response_point.question=invalid_type`（`A2` 首稿亦同）。
- **改动清单**：
  1. [packages/engine/src/narrative/writer.ts:422](../../packages/engine/src/narrative/writer.ts#L422)：将 `speechTag` 中 `(?:说|问|道)` 扩展为 `(?:说|问|答道?|回道?|应道?|道)`（只放行玩家直接答复的同文复述，不放宽其他说话人校验）。
  2. [packages/engine/src/narrative/writer.ts:120,125](../../packages/engine/src/narrative/writer.ts#L120-L126)：把关口留置说明补清为「留置嘱咐后留 `response_point:{"type":"free_action"}` 并填 `"gate_wine":"asked_aside"` 停住，等玩家决定是否过去。」
  3. **不要修改 `model-output.ts`**（保持 `writer-format-feedback.test.ts:37-40` 对空串与缺参 `npc_question_pending` 的严格拒绝）。
- **离线回归**：在 `tests/narrative/writer.test.ts` 补单测——输入 `"我答道：「小生方知宥，从扬州来。」"` 且首块模型回声 `speaker: "player"` 时，`parseWriterDraft` 自动剥离回声并保留后续守卫对白；校验留置提示明确写出 `free_action`。

### 补丁 3 · 修复长局进城换场后底层 `location` 滞留导致 `T1` 不卸载
- **已定位根因**：[prompt-instructions.ts:23](../../packages/engine/src/narrative/prompt-instructions.ts#L23) 把 `location` 描述为「可选背景」，导致长局 B14 玩家从 `痘神庙门外` 移至 `前门大街茶铺 / 德源客店` 时，模型只改了 `location_label` 却未更新 `location`，使 `state.location` 停在 `pox_temple`、拖着 `T1`（6,502 字）直到 B26 都不卸载。
- **改动清单**：
  1. [packages/engine/src/narrative/prompt-instructions.ts:23](../../packages/engine/src/narrative/prompt-instructions.ts#L23)：明确写清「跨场景换地点时同时更新公开地名 `location_label` 与地点锚点 `location`（如离开城门、痘神庙或城外进入京城街市、茶铺、客店，须同步改 `location` 为 `city_street`），可选 `location` 有……」。
  2. 核对静态核长度变动后，如 `time-phased-prefix.test.ts` 有硬编码字符数则保持其动态断言或同步验证静态核 12 时点一致。
- **离线回归**：确认既有 `manual-tracking.test.ts:95-115` 全部原样绿灯，且当二月十三/十四日 `location` 更新为 `city_street`、`location_label` 为 `前门大街茶铺` 时，`T1` 自动卸载。

### 补丁 4 · 消除 `theatre` 测试夹具的中文歧义
- **已定位根因**：[tests/support/dynamic-replay.ts:144](../../tests/support/dynamic-replay.ts#L144) 原文写的是 `「春杏奉命到永安客店，只邀方公子今晚戌初到柳桥边一见。」`——自然中文里「只邀方公子」字面意思就是“只请您一个人”，直接诱导模型两次都写出「就您一个人去」。
- **改动清单**：将 `tests/support/dynamic-replay.ts:144` 该句改为 `「翩翩已回府想过，春杏奉命到永安客店，只转达邀约，请方公子今晚戌初到柳桥边一见（缘由留待当面谈）。她此时已到店门口。」`（精准表达 `00` §5.4 L1095 原意「春杏只捎邀约，缘由留待下次私谈时翩翩亲口问」，不带独行歧义）。

---

## 二、极小范围验证清单（严格控量，不做大规模重跑）

### 1. 离线必过项（全部绿灯）
```powershell
node node_modules/typescript/bin/tsc --noEmit --pretty false
node packages/contracts/scripts/generate-public-fixtures.mjs --check
git diff --check
git status --short -- frontend '哀鸿*' packages/engine/migrations
$env:RUN_LIVE_LLM = 'offline'
$env:SNOW_REVIEW_PAPER = 'all'
$env:SNOW_DYNAMIC_REPLAY = 'v2,revisit,gift,boat,umbrella,semantic,43,48,49,50,51,52,53,60'
$env:SNOW_ROUTES = 'ABCDEFS'
$env:SNOW_ROUNDS = '1'
node node_modules/vitest/vitest.mjs run --reporter=dot
```

### 2. 真实模型 4 靶极小复测（总计约 6–7 轮，严控成本与时间）
仅对这 4 个直接受影响靶点跑 1 次真模型复验：
1. **`question` + `theatre`**（验证 `question` 首过或一次内通过、不再 3 稿耗尽；验证 `theatre` 消除歧义后不再擅添「就您一个人去」）：
   ```powershell
   $env:RUN_LIVE_LLM = '1'
   $env:SNOW_DYNAMIC_REPLAY = 'opening,question,theatre'
   node node_modules/vitest/vitest.mjs run tests/scenarios/dynamic-context.live.test.ts --reporter=verbose
   ```
2. **原 B13 前缀跑 `B14`（1 轮）**：验证离开痘神庙前往前门大街茶铺时，模型同步把 `location` 更新为 `city_street`，随后验证下一拍提示中 **`T1` 已真正卸载**（`omitted_packs` 含 `T1`，仅 `T2+T3` 在场）。
3. **原 B23 前缀跑 `B24–B26`（3 轮）**：
   - 验证真实大模型产出的 `episode_recap.shared` **地点正确（痘神庙前殿檐下，不再捏造「裁缝铺旁相遇」）**；
   - 验证 `pianpian_reflection` 带明晰农历日期前缀、无相对时间词；
   - 验证 `B26` 实权重 BGE 零共享字逐字答对原句，且旁白不再被污染成「裁缝铺檐下」；
   - 验证回溯至 B7 撤销卡片与心境、SQLite 重开与加密导入导出全通过。

---

## 三、回报格式

将本次收口改动、离线复跑结果与上述 4 靶真实正文摘录（含新的 `episode_recap`、`pianpian_reflection`、B14 `location` 与 `T1` 卸载结果、`question` / `theatre` 正文）追加写入 [CODEX_V2_LIVE_FULL_VERIFICATION_REPORT.md](CODEX_V2_LIVE_FULL_VERIFICATION_REPORT.md) 文末「**七、P1 收口补丁复验**」一节，完成后交主核心大脑做最终放行确认。
