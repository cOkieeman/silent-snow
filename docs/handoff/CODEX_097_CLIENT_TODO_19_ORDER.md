# 《哀鸿·雪落无声》0.9.7 客户端待办 19 项整体改造派单

日期：2026-12-21  
派单方：主架构审查侧（Soda）  
执行方：Codex（负责 `packages/contracts/`、`packages/engine/`、`tests/`）  
前置基线：`0.9.6`（`592af66` + `9a24004`，剧本 `v27.0`）  
需求来源：`c:\Users\Administrator\Downloads\雪落无声_v27.0_给Soda的客户端待办_20261221.md`（以下已将全部 19 项要点、源码约束与避坑边界完整内联，本单自给自足）

---

## 一、工作边界与不可违背的红线

1. **执行目录（绝对路径）**：`e:\个人开发项目\跑团开发`
2. **允许修改的范围**：仅限 `packages/contracts/`、`packages/engine/`、`tests/`，以及完成后写入验收报告 `docs/handoff/CODEX_097_CLIENT_TODO_19_VERIFICATION.md`。
3. **严禁修改的范围**：
   - `frontend/`（本单不改前端，仅可运行 `npm --prefix frontend run typecheck` 与 `check:public-boundary` 做只读核验）；
   - `哀鸿·雪落无声_v27.0/` 只读原稿目录；
   - `.local-data/` 既有用户存档与 `frontend/release/` 既有安装包；
   - **本单不打包 `.exe` / `.apk`**，不执行 `git push`，不改系统设置，不读取或输出任何 API Key。
4. **存档与事件回放零破坏**：
   - `WorldStateSchema`、`HostChangeSchema`、`WorldEventSchema` 只做向后兼容的可选扩展；
   - 历史存档中的 `inventory`、`items_given`、`items_received`、`closed_day`、`appointments`、`calendar` 等字段及其 reducer 回放逻辑必须 100% 保留，确保 `host-replay.test.ts`、`long-archive.test.ts`、`story-v20-migration.test.ts`、`fixtures.test.ts` 全部通过。
5. **公开投影与隐私边界零泄漏**：
   - 凡新增内部契约/线级字段（如 `sleep`、`authorization_quote`、`at_date`、`question_from_block`、`key_items`、`arsenic`、`fan`、`exchanges` 等），必须同步加入：
     1. `packages/engine/src/domain/narrative.ts` 的 `internalTerms`；
     2. `packages/engine/src/narrative/diagnostics.ts` 的 `fields` 诊断白名单。
   - 两人托第三人转交且尚未送达的 `exchanges`（`stage === "entrusted"`）内容，必须纳入 `assertVisible` 隐私隔离（同未送达的 `dispatches`），未送达前严禁泄露进正文、推荐行动或复核器。
6. **局部修复硬刹车（防循环与防误放）**：
   - 确定性本地微修必须“唯一解释、零猜测、只改副本、保留审计日志、随后重跑全量校验”；
   - 轻量局部补核（Targeted Repair）每轮**最多触发 1 次**（占用 writer 第 2 槽），若补核返回 `{"rewrite":true}`、格式异常或合并后复验失败，第 3 槽必须留给干净的整稿重写；
   - `ContentRejection`（内容安全拦截）与 `ooc_question` 永不走局部修复。
7. **停机与测试约束**：
   - 离线全量测试全绿为硬门禁；若执行轻量真模型定向验证，总计 **≤ 12 轮、≤ 30 次 API 请求、最多 1 次修错重跑**，严禁长时间循环刷绿。

---

## 二、模块 A：局部修复管线、诊断白名单与高优防卡死（覆盖 #01、#04、#08、#09、#11、#12、#19）

### A1. `parseWriterDraft` 确定性本地微修管线与严格顺序（#04-1、#12、#01、#06例一、#09、#14、#13）
文件：`packages/engine/src/narrative/model-output.ts`、`packages/engine/src/narrative/writer.ts`、`packages/engine/src/narrative/index.ts`

**必须严格按以下先后顺序执行（避免块号偏移与冲突覆盖）**：
1. **词法解码 + 单最外层右括号补全（#04-1）**：
   - **严禁破坏 `tests/narrative/model-output.test.ts`（L108、L133 对默认 `decodeModelOutput` 拦截缺尾 `}` 报 `kind="truncated"` 的断言）**。
   - 在 `decodeModelOutput` 增加可选参数 `{ allowOuterBraceClosure?: boolean }`，**仅**在 `parseWriterDraft` 的 `mode !== "ooc"` 路径开启。
   - 触发补全的 4 条硬前提（缺一不可）：
     1. 不在未闭合字符串内且无悬空转义；
     2. 词法扫描括号栈在 EOF 恰好只剩 1 层未闭合外层对象 `['{']`；
     3. EOF 前最后一个非空白字符为 `}`（确认 `ruling` 等内层对象已完整闭合，杜绝把 `{"blocks":[...]` 截断误当纯正文送进旧版 extractor！）；
     4. 末尾补一个 `}` 后可正常 `JSON.parse`，且根对象同时包含 `blocks` 数组与 `ruling` 对象。
   - 命中时通过 `onRepair` 记录 `"missing_closing_brace"`。
2. **解析 `ruling.response_point.question_from_block`（#14，必须在 #13 删块前执行！）**：详见模块 B2。
3. **确定性无损本地微修（仅改对象副本，逐项通过 `onRepair` 留痕）**：
   - **#12 / #01 错层 `presentation`**：仅当根对象键集合 `⊆ {blocks, ruling, presentation}`（`wait` 模式可含 `waited_minutes`）、`ruling` 为对象且 `ruling` **不含** `presentation`、且顶层 `presentation` 经规范化后符合 `PresentationSuggestionSchema` 数组（含 `[]`）时，移入 `ruling.presentation` 并删除顶层键，记 `"hoisted_presentation"`。若顶层与 `ruling` 同时存在 `presentation`，**严禁覆盖**，交由 schema 正常报错。
   - **#06 例一（B-91）重复 `ruling.waited_minutes`**：仅在 `mode === "wait"` 且 `ruling.waited_minutes` 为非负整数时，若 `ruling.minutes === undefined` 则移为 `ruling.minutes`，若 `ruling.minutes === ruling.waited_minutes` 则删去冗余的 `ruling.waited_minutes` 并记 `"deduped_waited_minutes"`；若二者数值不等则保留原报错。
   - **#09 已收束十五日后的越界 `closed_day`**：`parseWriterDraft` 增加可选分支上下文参数（如 `{ stage?: number; closedDay?: number }`，兼容现有 4 参调用）。仅当 `mode === "story"`、`stage === 16`、`closedDay >= 15` 且 `ruling.closed_day` 为大于 15 的整数时，删除冗余 `ruling.closed_day` 并记 `"omitted_completed_closed_day"`，保留真实 `ruling.minutes` 与其余裁决。**若 `closedDay < 15`（如 A-85 的 `16/14`），绝不可静默改成 15 或直接删除！**
4. **首次 `safeParse`**。
5. **单一 `player` 署名去重重验（#13）**：详见模块 B1。
6. **后续全量校验**（`trimWriterSignoff` → `trimOrphanDialogueQuote` → `hostProposal` → `validateProposal` → `approveNarrative` → `reviewNarrativeBoundaries` → `projectBlocks`）。

### A2. 双人过湖第三险拦截（#04-2）
文件：`packages/engine/src/domain/narrative.ts`（`validateIceRescue`）、`packages/engine/src/narrative/retry-feedback.ts`

1. 当 `change?.ice_rescue === true` 时：在原有校验（仅一次、免骰、无 `ending`/`request_fate`、`face_to_face` + `identified`、`free_action`、加值序列 `3,2,2,3,10` 或 `3,2,2,3,3,10` 及唯一 `加值合计`）基础上，**增加位置校验**：禁止在救援当轮直接切离冰面或上岸（`location` 不得离开 `qianhai_shore`，若填写 `location_label` 仍须留在冰面，不能跳到岸边）。
2. 当 `!change?.ice_rescue` 时：保留原有“已演加值却漏标 `ice_rescue`”拦截；**新增防漏演拦截**：
   - 触发条件（全部满足，兼顾旧工作台档 `W_IceBare` 无需新存档字段）：
     - `!state.host?.ice_rescue`；
     - `command.command_type === "player_action"` 且非 `decision`/`fate`；
     - 当前在联手双人过湖冰面：`state.location === "qianhai_shore"`、`state.visibility === "face_to_face"`、`state.identity_known === true`、`state.scene.location_label` 位于冰面（如含 `冰面|冰上|湖面|湖心`）、日期在二月十五夜至十六晨；
     - 玩家本轮**未**要求折返/改道/退回原岸（排除 `折返|退回|原路|回宴|回台|绕岸|改道|不上冰|下冰回`）；
     - 而本轮提案试图**离开冰面或上岸**：`change?.location` 离开 `qianhai_shore`，或 `change?.location_label` 变为非冰面（如 `什刹海前海岸边`），或旁白写明两人已踏上/走上/上了对岸（排除否定句如 `还没上岸|尚未上岸|离岸还有`）。
   - 满足以上条件时抛出 `InvalidProposal("Ice rescue skipped before landing")`，并在 `retry-feedback.ts` 中清晰提示：联手双人过湖尚未演完第三险，不得直接上岸；继续过湖须在本轮一气演完落水相救并停在冰面相拥，记 `ruling.ice_rescue: true`。
   - **必须放行**：独行过湖、折返/改道、已救援（`host.ice_rescue === true`）后的次轮上岸、仍在冰面的普通过渡回合（如 `banquet-ice.test.ts` L114）。

### A3. 永定门守卫登场归属修复（#08）
文件：`packages/engine/src/narrative/continuity-review.ts`（`checkAttribution`）、`packages/engine/src/narrative/perspective.ts`

1. 向 `checkAttribution(ctx, blocks, ruling)` 传入 `proposal.ruling`。
2. 当 `blocks` 含 `speaker === "guard"` 且 `ctx.state.location !== "yongding_gate"` 时，满足以下任一即视为有依据：
   - `ruling?.location === "yongding_gate"` 或 `/永定门|城门/u.test(ruling?.location_label ?? "")`；
   - 原有守卫词表命中 `surround`；
   - **本轮实际到城门排队受查**：玩家输入（剔除 `明[日天早晨]|后[日天]|以后|打算|准备|回头` 等将来/打算子句后）明确表达去/回/到永定门排队、入城或查验，**且** `blocks` 正文写到了城门查验过程（如 `永定门|门洞|入城|进城|排队|查验|盘问|当差的|当值的|探.{0,3}额|放行`）。
3. **反向防漏**：若知宥留在客店/骡马店仅随口提到「明早去永定门」或「听说永定门查得严」，却凭空冒出 `speaker: "guard"`，必须继续拦截 `context boundary: ungrounded role`。

### A4. 诊断字段白名单与 `closed_day` 纠错提示（#09）
文件：`packages/engine/src/narrative/diagnostics.ts`、`packages/engine/src/narrative/retry-feedback.ts`、`packages/engine/src/narrative/writer.ts`

1. `diagnostics.ts` `fields` 集合补齐所有已声明但缺失的引擎字段：`closed_day`、`id`、`episode_recap`、`episode_recaps`、`reflection_notes`、`from_turn`、`to_turn`、`zhiyou_only`、`anchors`、`active_stage`，以及本单新增的 `sleep`、`authorization_quote`、`at_date`、`question_from_block`、`key_items`、`arsenic`、`fan`、`returned`、`status`、`exchanges`、`key_item`。未知模型任意键仍必须脱敏为 `[field]`。
2. `retry-feedback.ts` `writerSchemaCorrection`：命中 `$.ruling.closed_day`（特别是 `=too_big`）时，明确提示：`ruling.closed_day 仅用于二月分册收束进度（整数 10 至 15），不是日历日期；已收至十五请省略，实际经过时长仍填 ruling.minutes（或改用 ruling.sleep 报告本轮睡眠结果）。`
3. `writer.ts` `sceneGuidance`：读取 `closedDayFor(ctx.state)`——已收至 15 时明确告知本轮省略 `closed_day`，未收完时说明上限 15 并引导使用 `ruling.sleep`（见模块 C5）。

### A5. 泛化「保留原稿、局部补核」框架（#12、#01、#11、#19，并供 #03/#05 复用）
文件：`packages/engine/src/narrative/location-repair.ts`（可扩展或新建 `targeted-repair.ts` 并保留原导出兼容）、`packages/engine/src/narrative/event-tracking.ts`、`packages/engine/src/narrative/index.ts`、`packages/engine/src/narrative/prompt-instructions.ts`、`packages/engine/src/narrative/retry-feedback.ts`

1. **统一抽象 `TargetedRepair`**：
   - 将现有 `planLocationRepair` 泛化为 `TargetedRepair`（含 `kind`、`reason`、`system`、`user`、`apply(reply: string) => CandidateDraft`）。
   - 当 writer 第 1 稿失败且命中可局部补核错误时，**冻结该稿的 `blocks`、`minutes`、锁定骰值及其他已有效 `ruling` 字段**，仅向原主持发送极简争议数据，要求只返回对应补丁字段或 `{"rewrite":true}`；合并后**必须重跑完整的 `parseWriterDraft` + `approveNarrative` + `reviewNarrativeBoundaries` + `projectBlocks`**，通过才提交；否则进入第 3 槽完整重写。
   - 在 `viewport.repair_attempts` 中记录局部补核类型、修改字段与复核结果。
2. **#11 约见漏记局部补核（`appointment`）**：
   - `event-tracking.ts` `checkEventAdvance` 报跨过 `agreed` 约见时，返回精确细节（约会 `id`、旧状态、当前时刻、约定时刻、本稿 `appointments` 现状）。
   - 若玩家原话明确表达赴约且正文已写双方碰面交谈（排除仅到门口未见到人、仅等候未赴约、改约或取消），但 `ruling.appointments` 漏填该 `id`，触发 `appointment` 局部补核：仅提交玩家原话、旧约信息、相关正文块与当前 `appointments`，要求只返回 `{"appointments":[{"id":"...","stage":"met","note":"..."}]}`（或 `{"rewrite":true}`）。
   - 按 `id` 合并到候选稿 `ruling.appointments`（若补丁未覆写 `at`/`place`/`proposer`，从旧约补齐），重走全量校验（含 #02 日期校验）。
3. **#19 接触状态漏填局部补核（`contact`）**：
   - `prompt-instructions.ts` `hostProtocol` 补充 B-141 示例：明确说明同轮先与翩翩当面交谈后又分别时，轮末写 `"visibility":"offstage"`，同时写 `"earlier_contact":{"visibility":"face_to_face","identified":true}`（强调 `earlier_contact` 必须是对象，不能只填字符串）。
   - 当 `projectBlocks` 抛出 `InvalidProposal("Absent character speech")`（翩翩有对白但 `heard.visibility === "offstage"`）时，触发 `contact` 局部补核：仅提交先前接触、当前轮末接触与涉及翩翩的对白/相邻旁白，请原主持核对说话当时能否听见/看见她——只返回 `{"visibility":...,"identified":...}` 或 `{"earlier_contact":{...},"visibility":"offstage"}`，若是他人代传、隔门未辨声源或不应发声则返回 `{"rewrite":true}`。
   - 保留 `validateChange` 与 `projectBlocks` 全部检查：绝不凭对白署名自动改成 `face_to_face`/`identified: true`；隔门未辨仍走 `unknown_voice`，春杏代传仍须改说话人。

---

## 三、模块 B：气口、对白与复核松绑（覆盖 #13、#14、#15、#16、#18）

### B1. 玩家原话逐字重复去重升级（#13）
文件：`packages/engine/src/narrative/writer.ts`（`echoesSpokenLine`、`withoutPlayerEcho`）

1. 先提取玩家输入中的直接引语，规范化内引号后与 GM 重复对白逐字比对（保留否定词、称呼、承诺与标点，篡改“不走→走”或擅自加承诺必须拒绝）。
2. 放宽合法发声框架：
   - 说话动词扩充：`说|问|答|回|应|道|唤|喊|叫|招呼|叮嘱|嘱咐|劝|谢|答复|回应|告诉|解释|开口`；
   - 允许多逗号前置第一人称动作加发声动词（如 A-63 `我沿湖岸绕过去找她……轻声唤她：「……」`）；
   - 句首即直接引语时，允许后接任意第一人称后续动作（如 A-79 `「……」我握住她的手，问她还缺什么……`），不再局限于 `我把|我将`。
3. 严守反例拦截：
   - `心想|心里|心中|默念|自言|没.{0,4}(?:说|开口|喊|唤)|不说|假如|如果|假设|倘若|要是|原话|听见|听到|回想|想起|转述|复述|重复|写信|写[下在]|咽[了回]|并未|才喊|才叫|才说|才唤` 仍返回 `false`；
   - **A-63 先后条件校验**：若引语前含 `等.{1,8}(?:看见|看到|望见|瞧见|转过头|回头|过来|停下|走近).{0,4}(?:便|就|再|才)`，须检查被删对白块**之前**的旁白（`blocks.slice(0, index)`）是否已交代对方看见/转头；若未看见便抢先开口，**不**静默去重放行。

### B2. 普通剧情支持 `question_from_block`（#14）
文件：`packages/engine/src/narrative/writer.ts`、`packages/engine/src/narrative/prompt-instructions.ts`、`packages/engine/src/narrative/continuity-review.ts`

1. 在 `parseWriterDraft` 中（`decodeModelOutput` 之后、首次 `safeParse` 与 #13 删块去重**之前**），支持 `ruling.response_point` 线级格式：
   `{"type":"npc_question_pending","question_from_block":N}`（可附 `asker_display_name`；`N` 为 1 起整数）。
2. 校验规则：
   - 键集仅限 `type`、`question_from_block`、`asker_display_name`（不得同时混填 `question` 与 `question_from_block`）；
   - `1 <= N <= blocks.length`，且 `blocks[N - 1]` 必须是 `kind === "dialogue"` 且 `speaker !== "player"`；
   - 按原稿 `blocks[N - 1].text.trim()`（限 4096 字）填入 `question`，删除 `question_from_block`；
   - **与快进的关键区别**：普通剧情**允许**问话块之后继续跟 1 块以上等候旁白（如 B-128 第 11 块「她说得很轻，眼睛却定定地望着你，等你从头讲」），绝不照搬快进的 `N === blocks.length` 硬限；
   - 越界、指向旁白、指向玩家块时抛出明确 `WriterOutputError`（附具体错误说明）。
3. 保留原有完整下游校验：`questionFor()` 按块说话人与公开身份规则推导 `asker_display_name`、`checkPendingAnswer()` 拦截问后代答（`invented response`）及问旁人、`assertVisible` 拦截未公开信息；旧式直接填 `question` 字符串的稿件与旧存档继续兼容。
4. 更新 `hostProtocol`：引导主笔在普通剧情等玩家答复时优先填 `{"type":"npc_question_pending","question_from_block":N}`，免去手抄台词丢省略号。

### B3. 取消对白夹动作强制退稿（#15）
文件：`packages/engine/src/narrative/continuity-review.ts`（`checkAttribution`）

- 移除 `context boundary: direction inside dialogue` 的 `throw ProposalRejection`（约 L96–L104）；
- **继续保留** `context boundary: action as speech`（整块无引号纯第三人称旁白）及后续所有归属/待答检查；
- 同步更新 `tests/narrative/continuity-review.test.ts` 中原有断言该条必抛错的用例，补充 B-143 第 1 稿、B-103 第 1 稿放行回归。

### B4. 人物说完等玩家反应时允许 `free_action`（#16）
文件：`packages/engine/src/narrative/continuity-review.ts`（`checkPendingAnswer`）

- 修正 `free_action` 下「等你说话/回话/答复」的无条件退稿（约 L286–L289）：
  - 在拦截 `outstanding reply` 前，必须确认末段面向知宥的对白（非 `addressesBystander`）确实包含**向知宥提出的未答问句**（含非反问 `[?？]`）或**明确的征询决定/同意措辞**（如 `可好|好不好|行不行|愿不愿|肯不肯|要不要|意下如何|怎么说|你怎么看|给个准话|你决定|请公子(?:示下|拿主意|定夺)`）；
  - 仅有陈述、分辩（A-39）、转述捎话（B-49）配「等你说话」时，允许保留 `free_action` 与原文；
  - 反例（如把 A-39 末句改为「知宥，你愿不愿意同我走？」仍填 `free_action`）必须继续拦截。

### B5. 复核人物记忆时补传玩家当面原话与动作（#18）
文件：`packages/engine/src/narrative/continuity-review.ts`（`actionForReview`、`reviewInstruction`）、`packages/engine/src/narrative/index.ts`

1. `actionForReview(ctx, blocks)` 接收当前 `blocks`：
   - **不再**用翩翩专属的 `ctx.state.visibility !== "face_to_face"` 拦截其他在场人物（如老林头、春杏、掌柜）；只要存在当场听者（`ctx.state.visibility !== "offstage"` 或 `blocks` 中有 NPC 对白或回复待答问题）即可提取当面发言；
   - 支持**纯裸引号当面答话**（A_Persuade-03：`「好。听你的……」`）以及**动作与对白混排**（B-56：`我双手接住香囊。「多谢您……」我低头……`），分段分别提取公开动作与当面发言；
   - 扩大可见物理动作词表（补入 `接住|接过|接下|收进|收在|收好|递给|交给|拿出|取出|点头|摇头|揖礼|拱手|行礼` 等），同时按子句严格过滤内心独白、未说出口、私语/悄悄话/耳语、转述与条件假设（反例：`我心里想`、`低声只告诉春杏`、`尚未接住香囊` 绝不送作公开依据）。
2. 精修 `reviewInstruction`（保持简短精炼，≤ 600 字）：
   - 明示“玩家先表态、对方随后劝改”属前后相继，不能拿对方后一句劝说当成否定玩家前一句表态的反证；
   - 引文只覆盖记忆条目的一部分时，不得据此否定另一部分在 `明示片段` 或 `blocks` 中已发生的事实。

---

## 四、模块 C：多铎起病日、约见日期、时钟、PE 结局与睡眠协议化（覆盖 #02、#03、#05、#06、#10）

### C1. 多铎起病日 D0 预排与实发落地（#03）
文件：`packages/engine/src/narrative/event-tracking.ts`、`packages/engine/src/narrative/prompt-instructions.ts`、`packages/engine/src/narrative/targeted-repair.ts`、`packages/engine/src/narrative/index.ts`

1. **严守现有不变量**（`tests/narrative/onset-v27.test.ts`）：
   - 预排 `host.onset_day` 与实际起病 `calendar.milestones.doduo_onset` 严格分存；
   - 仅实际 `doduo_onset` 才触发 D+0/1/4/7/8/10/12 提醒，`onset_day` 本身永不自动顺推后续日期（保留 `overlaps(day)` 行为）；
   - 联手双亡（`joint_deaths`）或原计划取消时跳过原线病案。
2. **补齐主动提醒与协议**：
   - `hostProtocol` 明示：原线十五夜赴召完成即记 `milestones: ["pianpian_original_action_completed"]` 并选定 `onset_day`（18–25）；实际起病当日记 `milestones: ["doduo_onset"]`（府中传开、知宥听闻、翩翩得讯分开记）。
   - `calendarChecks`：在二月十五夜 20:00 至二月十六末（或未记录 `pianpian_original_action_completed` 且未 `joint_deaths`、未 `planPaused` 时），提醒核实原线行动是否完成并登记 `pianpian_original_action_completed` 与 `onset_day`。
3. **漏填时 `onset` 局部补录**：
   - 当 `!joint_deaths` 且非 `ooc_question` 时，扫描本轮 `ruling.notes`（排除否定/假设/传闻/未起病词）：
     - 若未设 `onset_day` 且 `notes` 明写选定二月十八至廿五为起病日/D0 或确认十五夜原行动已完成却未填对应字段；或
     - 若未设 `doduo_onset`、`end >= 2/18` 且 `notes` 明写多铎已经起病/发病/染痘却漏填 `milestones: ["doduo_onset"]`；
   - 触发 `onset` 局部补核：冻结正文，仅提交相关 `notes` 与当前时钟/日历状态，请原主持返回缺失的 `onset_day` / `milestones`（+ 可选 `occurred_at`），或明确返回 `{"unchanged":true}`（若仅街谈/预排未实发/计划已取消）以防误拦。

### C2. 按本分支日期校验约见「已赴约」（#02）
文件：`packages/contracts/src/internal.ts`、`packages/engine/src/domain/host.ts`、`packages/engine/src/narrative/event-tracking.ts`、`packages/engine/src/narrative/prompt-instructions.ts`

1. `AppointmentSchema` 新增可选 `at_date: StoryDateSchema.optional()`（仅明确日期或模糊时段如「三月十三」「次日上午」时保留日期精度，不编造具体 `minute_of_day`）。
2. 更新 `hostProtocol` 与 `continuityInstructions`：只要给出明确日期/时辰，**即使处于 `stage: "proposed"` 也要填 `at` 或 `at_date`**；玩家直接说「次日辰时前往」时，`minutes` 必须覆盖等候与赶路。
3. 在 `checkEventAdvance` 中新增 `stage === "met"` 校验：
   - 对本轮每条 `stage === "met"` 的约见，查找本分支最新存储的同 `id` 约见（含 `proposed` 与 `agreed`），提取原定目标日期 `scheduledDate`（优先 `prior.at?.date ?? prior.at_date ?? entry.at?.date ?? entry.at_date`，旧档缺结构化日期时可回退解析 `prior.note` 中明确农历日或相对 `prior.updated_clock.date` 的「次日/明日」）；
   - 若按 `addStoryMinutes(now, elapsed)` 算出的 `end.date` **早于** `scheduledDate`，且玩家输入、`entry.note` 与正文均无明确提前会面或改约依据（如 `提前|改约|改到今|先去见|不等到`），拦截报错，指出约定日未到、要求同步校正 `minutes` 或撤回 `met`（若提前到场未见到人也不得记 `met`）。

### C3. 分头出城后会合结伴宣布 PE（#05）
文件：`packages/engine/src/narrative/writer.ts`、`packages/engine/src/narrative/targeted-repair.ts`、`packages/engine/src/narrative/index.ts`

1. 修复 `sceneGuidance`（`writer.ts` L171）：
   - 旧条件要求 `state.ending?.left_estate`（纯 host 模式下永远为 `false`）；
   - 改为当 `!state.ending?.outcome` 且 `jointDeaths`（`host.story_flags` 含 `joint_deaths` 或 `banquet_wine?.joint_deaths`）且处于城外（`location` 为 `outside_beijing`/`road` 或地名含 `城外|永定门外|官道`）时，即下发 PE 核对提示：明确分头出城再城外会合落实同车结伴也算共同离京，落实当轮即宣布 PE 并填 `ending: { outcome: "PE", phase: "afterword", together: true }`，车上仍有话要说勿填 `finished`，仅碰面未决定同行不提前报，各走各路仍按 HE。
2. 增加 `ending` 局部补核兜底：
   - 仅当 `!state.ending?.outcome`、`jointDeaths`、城外且当面、未提 `decision`/`request_fate`、`ruling.ending` 缺失，但 `ruling.notes`/`facts`/正文明确写到两人已同车离开北京/沿官道南行（排除尚未上车/各走各路）时，触发 `ending` 局部补核：请原主持确认并仅返回 `{"ending":{"outcome":"PE","phase":"afterword","together":true},"announcement":"..."}`（或 `{"unchanged":true}`），保留翩翩的问话与玩家答复机会，不重复公告。

### C4. 正文结束时辰与存档时钟一致性校验（#06）
文件：`packages/engine/src/narrative/continuity-review.ts`、`packages/engine/src/narrative/perspective.ts`

- 例一（B-91）已由模块 A1 去重 `ruling.waited_minutes` 解决。
- 新增高精度 `checkClockAlignment(ctx, proposal)`（在 `perspective.ts:guard()` 调用，覆盖普通行动与快进）：
  - 仅扫描剥除全部引号对白后的 `narration` 块，并剔除包含回忆/传闻/未来约定/条件假设标记的句子（`若|倘|如果|要是|打算|准备|约|等(?:到|至|着)|最迟|再来|再说|明日|明天|昨夜|昨晚|昨日|记得|想起|回忆|曾经|以前|仿佛|似乎|像|未到|还没到|尚早`）；
  - 识别正文终态明确到达的时间段锚点（如 `午时到了|日影落到.*正中|晌午到了` → 11:00–13:30；`掌灯时分|掌了灯|上了灯|华灯初上|晚饭后|入夜了|夜幕降临` → ≥ 17:30；`日影偏西|日落|黄昏|傍晚|暮色四合` → ≥ 16:30；`夜深了|三更|子时|夜半` → ≥ 21:00）；
  - 核算 `end = addStoryMinutes(now, elapsed)`，仅当 `end` 与终态锚点偏差超过 **120 分钟** 时拦截，报错给出本轮起点、推算终点与正文冲突锚点，要求对齐正文停点或同步校正 `minutes`（避免如 B-95 11:05 只加 30 分钟却写到掌灯吃晚饭，导致 B-98 重过下午）。

### C5. 睡眠协议化：GM 报睡眠结果，引擎算 `closed_day`（#10，协同 #09）
文件：`packages/contracts/src/internal.ts`、`packages/engine/src/domain/sleep-closure.ts`、`packages/engine/src/domain/narrative.ts`、`packages/engine/src/narrative/prompt-instructions.ts`、`packages/engine/src/narrative/writer.ts`、`packages/engine/src/narrative/proposal-extractor.ts`

1. **线级契约（不改持久化事件结构）**：
   - 在 `HostTurnSchema` 新增可选字段：
     ```ts
     sleep: z.strictObject({
       outcome: z.enum(["short_rest", "fell_asleep", "woke_midway", "overnight_completed"]),
       authorization_quote: z.string().trim().min(1).max(200).optional(),
     }).optional(),
     ```
   - 在 `domain/narrative.ts:changesFor()` 中**剥离 `sleep`**，绝不写入 `host_recorded` 持久化事件（旧存档零迁移）。
2. **协议与提示更新**：
   - `hostProtocol` 与 `sceneGuidance`：引导 GM 同轮用 `ruling.sleep` 报告知宥睡眠结果（如过夜醒来填 `{"outcome":"overnight_completed","authorization_quote":"一直睡到明早"}`），无需手算 `closed_day`，仍沿用 `minutes`、`player_first_sleep`、`first_dream_done`。
3. **核验与计算逻辑（`sleep-closure.ts` + `narrative.ts`）**：
   - `fast_forward` 若带任何 `sleep` 或 `closed_day`/`first_dream_done`/`player_first_sleep`，继续硬拦 `Waiting did not authorize sleep closure`。
   - **未授权过夜硬拦（C-34 保护）**：引擎仍以 `requestsSleep(command.payload.text)` 独立核对玩家原话（不轻信 `authorization_quote`，若提供须核验其确实出现在玩家输入中）。未授权时，无论 `sleep.outcome === "overnight_completed"` 还是原有 `witnessedSleep` 命中，一律拦截 `Unauthorized sleep closure`。
   - **已授权且 `sleep.outcome === "overnight_completed"`**：
     - 不再因旁白缺少单个「你」字退稿；改为检查**明确矛盾**：若旁白明确写知宥通宵/一夜未眠/合不上眼/守夜未睡（且后续未再入睡），或仅他人睡着知宥守夜，或 `minutes < 180` / 未跨夜（含子正后睡到卯正），或存在待答/待决/未完首梦，或偏离 `requestedWakeTarget` 且非中途惊醒，则拦截；
     - 校验通过后，由 `changesFor()` 自动计算 `computed = Math.min(15, stageForDate(end.date) - 1)`：若 `computed > closedDayFor(state)` 则写入 `change.closed_day = computed`；若已收至 15 则省略 `closed_day`（真实日历继续走）。
   - **兼容旧稿（未填 `sleep`、仅填 `closed_day`）**：保留原有 `closed_day` 路径，并微调 `witnessedSleep()` 使同一玩家主导段落内连续的「枕着包袱躺下」「不多时便睡实了」「这一觉睡得沉」（A-08、B-38，在 `requested === true` 且无他人插话/切换主语时）能正确识别，同时确保 `tests/storage/sleep-closure.test.ts` 与 A-10/A-11 两段睡眠、C-34 拦截全部通过。

---

## 五、模块 D：物品系统瘦身与香囊中间态（覆盖 #07、#17）

文件：`packages/contracts/src/internal.ts`、`packages/engine/src/domain/host.ts`、`packages/engine/src/domain/narrative.ts`、`packages/engine/src/narrative/prompt-instructions.ts`、`packages/engine/src/narrative/writer.ts`、`packages/engine/src/narrative/continuity-review.ts`、`packages/engine/src/narrative/fact-validity.ts`、`packages/engine/src/narrative/index.ts`

1. **新增结构化契约（全部可选，旧字段 `inventory` / `items_given` / `items_received` 保留供旧档回放）**：
   - `KeyItemsSchema`（挂在 `HostChangeSchema.key_items` 与 `WorldStateSchema.host.key_items`）：
     - `arsenic?: z.strictObject({ status: z.enum(["held", "partial", "depleted", "given_away", "none"]), note: z.string().min(1).max(200).optional() })`
     - `fan?: z.strictObject({ held_by: z.enum(["zhiyou", "pianpian", "other", "lost"]), returned: z.boolean().optional(), note: z.string().min(1).max(200).optional() })`
     - `sachet?: z.strictObject({ held_by: HolderSchema, intent: SachetIntentSchema, note: z.string().min(1).max(200).optional() })`
   - `PairExchangeSchema`（挂在 `HostChangeSchema.exchanges` 与 `WorldStateSchema.host.exchanges`，最多 64 条）：
     - `{ id: matterId, item: z.string().min(1).max(120), from: z.enum(["zhiyou", "pianpian"]), to: z.enum(["zhiyou", "pianpian"]), kind: z.enum(["gift", "lend", "entrust", "return", "handoff"]), stage: z.enum(["proposed", "entrusted", "received", "declined"]), via?: z.string().min(1).max(32), key_item?: z.enum(["arsenic", "fan", "sachet"]), note?: z.string().min(1).max(240) }`（`.refine(e => e.from !== e.to)`）
     - 持久化为 `StoredPairExchangeSchema = PairExchangeSchema.extend({ at: StoryMomentSchema, updated_clock: StoryMomentSchema })`（按 `id` 合并更新，保留原 `at` 及交接历史，不因物品用完/吃完/归还而抹掉来源）。
2. **#07 香囊中间态同步**：
   - 在 `domain/host.ts:recordHostChange()` 中，只要 `change.key_items?.sachet` 存在，即同步写入 `next.calendar.sachet = { held_by, intent, last_handoff: calendar.clock }`（不依赖 `items_received`）；
   - B-53 春杏交托老林头时记 `held_by: "laolintou", intent: "deliver_to_player"`；B-54 递到知宥跟前未松手时保持原状；B-57 知宥接下后更新为 `held_by: "player"`；若只是请老林头保管则记 `intent: "hold"`，不自动转交。
3. **未交付保护与隐私隔离**：
   - `fact-validity.ts` `unfinishedReceipt` 守护 `key_items.sachet.held_by === "player"` 与 `exchanges[].stage === "received"`：正文写明递出未松手（B-54）、仅展示或被婉拒时，拦截提前记为已收；
   - `domain/narrative.ts` `assertVisible`：对 `stage === "entrusted"` 的未送达 `exchanges[].note` 实施同未送达 `dispatches` 一致的隐私隔离，未送达前知宥不得获知字条内容，回溯到交付前不提前得知。
4. **退出通用背包逐笔记账与复核**：
   - `prompt-instructions.ts` 与 `writer.ts`：
     - 不再要求主笔对普通日常物品（住宿、饭菜、当铺买卖、银饰、盘缠、文书等）填 `items_given` / `items_received`，新回合不再下发 `物#XXXXXX` 编号对照表；
     - 在 `主持记录` 中改为透出 `关键物件`（`key_items` + 当前 `calendar.sachet`）与 `两人彼此经手之物`（`exchanges`）；若读取无 `key_items` 的历史旧档且 `state.inventory` 非空，仅作只读背景展示，不强迫编号核算。
   - `continuity-review.ts`（`reviewLedger` / `ledgerConflict`）：
     - 取消对通用 `items_given` / `items_received` 的强制 `ungrounded_item_transfer` 退稿（彻底消除 C-50/C-51/A-58 砒霜耗用被判“交接记反”及 B-140 银饰捆绑误删）；
     - 区分耗用（`arsenic.status = "depleted"`）与交接，仅在 `key_items` 或已公开 `exchanges` 出现明确事实时序/归属冲突时核对，不因普通物品整段重写。
5. **测试迁移**：
   - `tests/narrative/inventory-identity.test.ts`、`tests/narrative/item-format.test.ts` 等原断言旧版 `物#` 提示词协议的用例，重构为“历史存档回放兼容”+“新 `key_items` / `exchanges` 协议（含点心吃完仍记来源、托春杏带字条未送达保密、当铺耳坠 vs 当票交翩翩、砒霜耗用不误报、香囊三段交接 B-53/54/57）”回归套件。

---

## 六、19 项逐条验收对照表（全部须有离线确定性单测覆盖）

| 编号 | 必测正例 | 必测反例 / 回归约束 |
|---|---|---|
| 01 | B-113 初稿错层 `presentation` 本地修复后沿用 `minutes=1440` 到十三日 08:08 | 同轮交接/约定不丢不重；顶层与 `ruling` 同时含 `presentation` 不覆盖 |
| 02 | B-111/113、B-117/119 `proposed` 带 `at`/`at_date`；次日赴约 `minutes` 不足时拦截 `met` | 提前到场未见到人不得记 `met`；双方确已提前见面/改约写明依据可放行；回溯不串分支 |
| 03 | B-38 补录 `pianpian_original_action_completed` + `onset_day=18`；B-61 补录 `doduo_onset`；D0=2/23 时 D+7=2/30、D+8=3/1 | `onset-v27.test.ts` 全绿（预排不顺推）；`joint_deaths` 跳过；街谈/未起病返回 `unchanged` |
| 04 | W_IceBare-02 三份缺尾 `}` 补齐通过；W_IceBare-03 漏演直接上岸被拦；20 与 23 合计均过且停冰面 | `model-output.test.ts` 默认截断报错仍过；`blocks`-only 截断不误补；独行/折返/改道/已救援放行 |
| 05 | W_Separated-03 城外上车结伴当轮提醒并产出 PE（保留问话与 `afterword`）；重开不重复公告 | W_Separated-02 刚碰面未上车不提前报 PE；W_Apart-02 各走各路保持 HE |
| 06 | B-91 重复 `ruling.waited_minutes` 本地去重保 3800 分钟；B-95 11:05 报 30 分钟却写到掌灯被拦 | 传话提前打断停在传话时刻；「掌灯再来」等未来约定/回忆/对白不误报 |
| 07 | B-53 老林头代收记 `laolintou`+`deliver_to_player`+`13:00`；B-54 未松手保持；B-57 接下记 `player`+`13:15` | B-54 复制/重开不进玩家持有；`intent="hold"` 不自动转交 |
| 08 | B-11/12/13 原输入「回/去永定门排队」+ 门洞/当差的/查验放行 `speaker:"guard"` | 留客店仅提「明早去永定门」仍拦截 `ungrounded role` |
| 09 | `closed_day` 不再脱敏为 `[field]`；`16/15`（B-42）越界自动忽略；纠错写明字段与上限 15 | `16/14`（A-85）不强行改 15；多余未知字段仍报错；真实日期可走到二十二日后 |
| 10 | A-08、B-38 原稿不补「你」通过睡眠校验并自动算出 `closed_day`（10 / 15） | C-34 未授权过夜继续拦截；`fast_forward` 继续拦截；「一夜未眠」拦截；A-10/A-11 两段睡眠通过 |
| 11 | B-47/48/49/50 漏记 `sick_visit_16` 触发 `appointment` 局部补核保正文与耗时 | 仅到门口未见到人/仅等候不自动记 `met`；独立待答与物品检查仍生效 |
| 12 | 错层 `presentation` 本地修复 0 额外调用；局部补核走 slot-2、留痕、失败回落 slot-3 | 两处 `presentation` 冲突不覆盖；`ContentRejection` 与 OOC 不走局部修；只入账一次 |
| 13 | A-79 句首引语+动作、A-63 已看见后轻声唤她均去重放行 | `我心里想`/`没说出口`/`若她看见我才喊`/`转述`/改词/A-63 未看见先开口均拦截 |
| 14 | C-29（第 11 块）、B-128（第 10 块+留第 11 块旁白）用 `question_from_block` 原样保留省略号通过 | 块号越界/指旁白/指玩家/问旁人/问后代答仍拦截；与 #13 同轮出现不偏移块号 |
| 15 | B-143 第 1 稿、B-103 第 1 稿对白夹动作不再触发 `direction inside dialogue` 退稿 | 纯第三人称无引号 `action as speech` 与独立待答/归属错误仍拦截 |
| 16 | A-39、B-49 无问句+「等你说话」允许 `free_action` | A-39 末句改真问句「你愿不愿意同我走？」+ `free_action` 仍拦截 |
| 17 | 砒霜耗用（C-50/51/A-58）不误报；B-140 当铺耳坠与交当票分清；点心吃完仍记来源；字条未送达保密 | 普通食宿/买卖不报账不退稿；重开/重试不重复交付；回溯不提前得知 |
| 18 | A_Persuade-03 裸引语、B-56 混合动作+对白（翩翩 `offstage`）正确送入 `actionForReview` | `我心里想`/低声只告春杏/未接住香囊不泄露给无关人物；不把劝改当反证 |
| 19 | A-31、C-57、B-141 `Absent character speech` 触发 `contact` 局部补核保留原戏与 `earlier_contact` | 春杏代传/隔门未辨/已离场凭空接话不得补成当面已认出 |

---

## 七、必过离线验证命令与交付物

### 必过命令（全部 0 失败）
```powershell
npm run typecheck
npm run test:contracts
npm run check:fixtures
npm test
npm --prefix frontend run typecheck
npm --prefix frontend run check:public-boundary
git diff --check
```
（说明：`npm test` 跑全量离线 Vitest，不含 `.live.test.ts`；若运行轻量真模型定向验证，须另注明所用模型、轮数与请求次数，且不超 ≤ 12 轮 / ≤ 30 次 POST 上限。）

### 交付报告
完成后将简洁验收报告写入 `docs/handoff/CODEX_097_CLIENT_TODO_19_VERIFICATION.md`，须包含：
1. **结果摘要与 01–19 逐项落实状态表**（标明对应修改文件与新增测试文件）；
2. **改动清单与 `git diff --stat`**（确认 `frontend/` 与 `哀鸿·雪落无声_v27.0/` 零改动）；
3. **验证命令与实际输出结果**（每条命令实测结果，以及旧物品测试迁移清单）；
4. **未完成项、观察项或需主架构拍板的残余风险**（如有则如实列出，不粉饰）。
