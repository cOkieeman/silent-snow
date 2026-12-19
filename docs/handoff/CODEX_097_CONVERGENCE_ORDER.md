# 《哀鸿·雪落无声》0.9.7 叙事连续性架构收敛与减负改造单

日期：2026-12-19  
派单方：主架构审查侧  
执行方：Codex（`packages/contracts/`、`packages/engine/`、`tests/`）  
前置基线：`0.9.6` 本地私测包已封存保留；本次改造不覆盖 `0.9.5 / 0.9.6` 产物，**本单先不打包双端客户端**，完成代码、离线全绿与轻量定向实测后交回主架构验收。

---

## 一、本单核心目标与红线（防 5 小时无限修补循环）

`0.9.6` 的底层底座（SQLite 原子提交、分支隔离回溯、90%+ 稳定前缀 KV 缓存、BGE 无重字召回、公开投影零泄漏）已经成熟。  
当前真正需要收口的问题不是“漏洞不够堵”，而是**连续性护栏层已积累 11 个核心文件 / 4,780 行 / 437 条中文正则，以及每轮过重的动态提示词，正在稀释 DeepSeek Flash 的注意力并拉低可维护性**。

本单只做 **4 项高杠杆结构化升级与减负**，并执行严格停机红线：

1. **只减不增正则硬指标**：改动完成后，11 个核心叙事文件（`memory-compaction.ts`、`compaction-evidence.ts`、`automatic-evidence.ts`、`event-tracking.ts`、`fact-validity.ts`、`witness-scope.ts`、`continuity-review.ts`、`perspective.ts`、`dynamic-context.ts`、`evidence-recall.ts`、`writer.ts`）的正则总数必须 **净减少或持平（严禁净增加）**，并在验收报告里列改造前后实测对比。
2. **严禁跨组写文件**：不修改 `frontend/`、`哀鸿·雪落无声_*` 只读原稿目录、`.local-data/` 三份用户存档，以及 `frontend/release/` 既有安装包。
3. **严禁追杀“模型正常波动”（Stop-List）**：以下问题已由架构侧定性为 DeepSeek Flash 正常概率波动或创作宽容区，**严禁为它们新增正则、拦截器或特判提示**：
   - B25 戏中戏/嵌套故事里角色口语猜测的实体滑移（如“桌底下钻出来的”）；
   - B26 未污染长期记忆的轻微旁白措辞模糊（如“前日裁缝铺里的话”）；
   - I08 / B10 偶发轻度语病、B4“还没落闩”等词汇反用；
   - 49 不知情 NPC 随口合理脑补（只要不是旁白越权断言或泄露秘密）；
   - 51 多轮复杂因果倒置、B7 物件开合微状态漂移。
4. **严控实测时间与 Token 预算（硬刹车）**：**严禁重跑 103 轮或 67 轮全量实测**！真模型验证仅跑本单第六节指定的 **3 组极小定向探针（总计 ≤ 12 轮、≤ 30 次 API 请求、最多 1 轮修错重跑）**。若探针出现 Stop-List 中的模型波动，**如实记入观察项后立即停手交单，禁止反复刷绿**。

---

## 二、任务 1：结构化约定状态机升级（用账本替代自由文本改约猜测）

### 问题根因
目前 `AppointmentSchema`（`packages/contracts/src/internal.ts`）只有 `agreed | cancelled | met`，缺少“单方提议、尚未应允”的状态与提议人字段，导致大量「谁先提议、谁改口、谁还没答应」散落在自由文本 `memories[].fact` 里，既容易混淆“提议 vs 承诺”，又迫使压缩阶段写正则特判（`scheduleEvidence`）。

### 改造要求
1. **契约扩展（100% 向后兼容 `0.9.4 / 0.9.5 / 0.9.6` 旧档，无需 SQLite 迁移）**  
   文件：`packages/contracts/src/internal.ts`
   - `AppointmentSchema.stage` 扩展为：`z.enum(["proposed", "agreed", "cancelled", "met"])`。
   - 新增可选字段：
     - `proposer: z.string().min(1).max(32).optional()`（稳定标识或公开称谓，如 `zhiyou` / `pianpian` / 公开配角称谓）；
     - `place: z.string().min(1).max(64).optional()`（约定地点，可选）。
   - 确认公开边界（`packages/contracts/src/public.ts` 与 `check:public-boundary`）零泄漏。

2. **Reducer 与事件调度兼容**  
   文件：`packages/engine/src/domain/host.ts`、`packages/engine/src/narrative/event-review.ts`、`packages/engine/src/narrative/event-tracking.ts`
   - `host.ts`：`bounded(rows, row => row.stage !== "agreed" && row.stage !== "proposed")`，防止活跃提议被已结记录挤出 32 条上限。
   - `event-review.ts` & `event-tracking.ts`：
     - `stage === "proposed"` **不是已定约定**：`reviewEvents` 不为其生成 `choice: true` 的强制赴约提醒；`checkEventAdvance` 不因越过 `proposed.at` 阻断时间推进。
     - 仅 `stage === "agreed"` 维持现有赴约提醒与跨时拦截逻辑。
   - `writer.ts`（`L365` 附近）：向主持呈现 `appointments` 时，同时透出 `agreed` 与 `proposed`（过滤已关闭的 `met / cancelled`），字段标注清晰。

3. **双时态版本链透出提议与改约轨迹**  
   文件：`packages/engine/src/narrative/fact-validity.ts`、`packages/engine/src/narrative/prompt-instructions.ts`
   - `fact-validity.ts`：`stateWords` 补上 `proposed: "单方提议，尚未应允"`；`planText` 若有 `proposer` / `place` 则清晰展示（例如 `第5轮单方提议（提议人：知宥）二月十三 辰初 ... → 第6轮现有约定（提议人：知宥）二月十三 巳初 ...`）。
   - `prompt-instructions.ts`（`hostProtocol` L30 附近）：更新 `appointments` 说明，明确单方提出或改口未应允前填 `stage:"proposed"` 与 `proposer`，双方确认后沿用同 `id` 改为 `stage:"agreed"`。

4. **长期记忆压缩与账本解耦**  
   文件：`packages/engine/src/narrative/memory-compaction.ts`、`packages/engine/src/narrative/compaction-evidence.ts`
   - 当压缩批次中某轮已存在结构化 `appointments` 变更时，**优先以结构化 `appointments` 版本链为准**（不靠正则从自由文本猜改约），且不再粗暴清空整轮 `blocks` 导致同轮非日程对白丢失或心境跨轮嫁接（例如 `longFlash13memo` B24 的“借这句自嘲般的话应下相约”）。
   - 保留对旧档（无结构化 `appointments` 字段的历史存档）的最小兜底，但**严禁新增正则**；检查 `compaction-evidence.ts` 中可由结构化账本替代的冗余正则并清理。

---

## 三、任务 2：重构召回证据结构（`旧事原文` 显式字段）+ 精简动态提示词

### 问题根因
1. `dynamic-context.ts`（`L169-L188`）目前把真正的谈话地点埋在名为 `谈话时间` 的 140+ 字散文规则里，而 `blocks` 数组里没有显式 `谈话发生地点` 字段，导致模型扫读台词时把话题地名（如「裁缝铺」）误当成谈话发生地。
2. `continuityGuide`、`witnessBrief`、`validityBrief`、`sceneGuidance`、`perspective.instructions` 之间存在大量重复语义的负向禁令，单轮动态叮嘱膨胀明显。

### 改造要求
1. **结构化 `旧事原文` 证据卡片**  
   文件：`packages/engine/src/narrative/dynamic-context.ts`
   - 将 `proof()` 输出改为高信噪比结构化槽位，明确拆分：
     - `match`（`keyword` / `semantic` / `matter`）
     - `当时在场`（原 `当时共同见闻`）
     - `谈话发生时间`（如 `"顺治六年二月十二 申正二刻（距今跨2日）"`）
     - `谈话发生地点`（两端可确认同一公开地点时写实际地名，如 `"痘神庙前殿檐下"`；无法确认时写 `"未确认，勿借台词提及地名推定"`）
     - `引用说明`（精简为 ≤ 50 字的一句话，仅在需复述原话时附带）
     - `blocks`（保持原有精简字段）
   - 确保不引入内部 ID、私记或未见证片段，保持公开/权限边界不变。

2. **动态提示词去重瘦身（目标：常规单轮动态提示总字数压缩 ≥ 30%）**  
   文件：`packages/engine/src/narrative/continuity-review.ts`（`continuityGuide`）、`packages/engine/src/narrative/witness-scope.ts`（`witnessBrief`）、`packages/engine/src/narrative/fact-validity.ts`（`validityBrief`）、`packages/engine/src/narrative/writer.ts`（`sceneGuidance`）、`packages/engine/src/narrative/perspective.ts`（`perspective`）
   - 合并上述 5 处中重复出现的同类规则（例如“未答邀约不算约定”“分开后私事不共享”“不替玩家做决定”“不把话题/猜测写成旧事实”目前在多处反复说 3–4 遍）。
   - **不动系统静态核前缀（`#1`–`#3`）的结构稳定性**，保证 KV Cache 命中率不下降。
   - **借本次瘦身顺手清理**：梳理 `continuity-review.ts` / `witness-scope.ts` / `perspective.ts` 中针对单一窄句式、维护成本高且易误伤文学表达的冗余正则，在保证核心硬不变量单测全部通过的前提下实现正则总数净下降。

---

## 四、任务 3：重定位辅助复核调用——从“同模型弱自审”转向“入库账实守门”

### 问题根因
`0.9.6` 实测证明：当前 `continuity-review` 跑了 97 次（每次 1,342 字复杂指令 + 2–5 秒延迟），仅有效拦截 4 次，漏掉了 13 个真实问题中的 11 个；更关键的是，[narrative/index.ts](file:///e:/个人开发项目/跑团开发/packages/engine/src/narrative/index.ts#L264-L271) 根本没把本轮准备落库的 `ruling.memories / appointments / items` 传给复核器，导致写错的记忆/约定直接进入 SQLite 污染后续几十轮。

### 改造要求
文件：`packages/engine/src/narrative/continuity-review.ts`、`packages/engine/src/narrative/index.ts`

1. **收紧辅助复核指令长度与职责**
   - 将 `reviewInstruction` 从当前 ~1,342 字压缩至 **≤ 550 字**；移除实测极少命中且高耗时的 `balances` 复杂数量明细 JSON 要求，保留精简版 `{"conflict":null,"ledger_issue":null,"suggested_actions":[]}`（兼容原有 `language_repairs`）。
   - 仅当 `sameWriter`（未配置独立 `extractor_model`）时，向辅助调用增传本轮待入库的结构化摘要 `拟入库记录`（**严格限传** `memories`、`appointments`、`items_given`、`items_received` 四项，**严禁传 `notes` 私记、剧本原文或未公开信息**）。独立 `extractor_model` 路径保持原安全隔离，不传历史与 `ruling`。

2. **新增「入库账实核对」（`ledger_issue`）**
   - 辅助模型比对 `blocks` + `明示片段` 与 `拟入库记录`，只抓 **4 类明确可核实的硬账实错误**：
     1. `proposer_or_speaker_mismatch`：提议人/说话人/动作归属写反（如知宥提议写成翩翩提议）；
     2. `proposal_marked_agreed`：正文里对方尚未应允的提议被记为 `appointments[].stage = "agreed"`；
     3. `ungrounded_memory`：`memories` 记入正文与玩家输入中根本未发生或当事方未见证的事实；
     4. `ungrounded_item_transfer`：`items_given / items_received` 与正文实际交接相反。
   - **双引文 / 可核验落地门禁**（沿用并扩展 `evidenceConflict` 思路）：
     - 返回 `ledger_issue` 必须指明 `field`（`memories` / `appointments` / `items`）、`entry`（待入库条目原文子串，须在 `拟入库记录` 中逐字存在）以及 `against`（与 `blocks` 或 `明示片段` 逐字匹配的冲突原句）。
     - 校验通过才触发 `ProposalRejection("context boundary: ledger mismatch", ...)` 走现有有界重写流程（**不增加重试上限，不增加额外模型调用次数**）。
     - 若辅助调用失败、超时或回包格式不合法，仍按现有降级策略放行，不阻塞正常出稿。

3. **保留精简版正文硬冲突复核（`conflict`）**
   - 仅保留最明确的硬矛盾（同轮前后自相矛盾、未在场泄露明确专名/数额、已交出物件复活），**明确写明不对戏中戏猜谜、角色主观猜测或轻微措辞报错**。

---

## 五、离线验收门禁（必过）

1. **新增 / 更新离线单元测试**（放在 `tests/narrative/`、`tests/domain/`）：
   - `AppointmentSchema` 新字段（`proposed`、`proposer`、`place`）与 `0.9.4 / 0.9.5 / 0.9.6` 旧档快照零破坏兼容性测试；
   - `proposed` 不阻塞 `checkEventAdvance`、不触发强制赴约提醒，`proposed → agreed` 版本链在 `fact-validity.ts` 正确输出；
   - `memory-compaction` 在存在结构化 `appointments` 变更时准确保留提议人/先后顺序、不丢同轮非日程对白、不引发心境嫁接；
   - `dynamic-context` `旧事原文` 显式输出 `谈话发生地点` 与 `谈话发生时间` 且无内部 ID 泄漏；
   - `continuity-review` `ledger_issue` 正反用例（主语反转、未应允记 `agreed`、无据记忆必须拦下；合理猜测、缺少逐字依据的误报必须忽略；独立 `extractor_model` 路径绝不收到 `拟入库记录`）。
2. **全量离线命令全绿**：
   - 全量 `vitest`（离线模式，0 失败）
   - 根工程与 `frontend/` TypeScript 类型检查（`tsc --noEmit`）
   - 公开边界扫描（`check:public-boundary`）与公开夹具核对
   - `git diff --check`
3. **量化减负指标核对**（写入验收报告）：
   - 11 个核心叙事文件改动前后的 **总行数** 与 **中文正则总数** 对比（正则总数必须 ≤ 437 且最好明显下降）；
   - 常规轮次（例如 B24 / B26）动态提示总字符数与 `reviewInstruction` 字符数改动前后对比。

---

## 六、真模型轻量定向验证（严格限额，严禁 Marathon 重跑）

仅在离线全绿后执行一次轻量真模型验证（DeepSeek Flash，与 `0.9.6` 同口径便于对比），**总预算硬上限：≤ 12 轮、≤ 30 次 API POST、最多 1 次修错重跑**：

| 探针组 | 轮数 | 验收目标 |
|---|---:|---|
| **P1 · 新局结构化改约全链路** | 3–4 轮 | 模拟「知宥提辰初 → 翩翩改议午后（未定）→ 知宥改议巳初 → 翩翩应允」并触发一次分日压缩：验证 `appointments` 走 `proposed → agreed`、`proposer` 准确、未定阶段不误记 `agreed`、压缩卡不错位且不嫁接心境。 |
| **P2 · 入库账实守门真测** | 2–3 轮 | 构造易写反主语 / 单方未答邀约场景：验证 `拟入库记录` 正常送审、不泄露私记、出现错账可被 `ledger_issue` 精准拦回、正常轮次无误杀。 |
| **P3 · B24–B26 隔离副本回归** | 3 轮 | 从既有 B23 隔离 SQLite 副本跑 B24–B26：验证 `旧事原文` 显式 `谈话发生地点` 生效、B26 0 重字 BGE 逐字复述继续命中、B7 分支回溯归零正常、加权 KV 缓存命中 ≥ 85%、单轮平均耗时较 `0.9.6` 不恶化。 |

**再次强调停机规则**：
- 以上 3 组探针技术门禁全过、结构化账本与账实核对验证成立即刻收尾交单；
- 若出现 Stop-List 里的轻度模型正文波动（如戏中戏口语说滑、偶发措辞略别扭），**直接如实记入观察项，绝不循环调词重跑**；
- **本单不打包 `.exe` / `.apk`**，等主架构审完报告与 diff 后再决定是否封板 `0.9.7`。

---

## 七、交付物清单

完成后在 `docs/handoff/CODEX_097_CONVERGENCE_VERIFICATION.md` 交付简洁验收报告（配套轻量 JSON 证据），必须包含：
1. 改动文件列表与 `git diff --stat`；
2. 减负量化对比表（11 文件行数/正则数前后对比、`reviewInstruction` 与动态提示字符前后对比、KV 缓存与单轮耗时对比）；
3. 离线全量测试结果 + 3 份既有用户存档 SHA-256 未变证明 + `0.9.5 / 0.9.6` 安装包未变证明；
4. 3 组定向真模型探针实测结果（含实际落盘的 `appointments` 版本链、压缩卡片、`旧事原文` 载荷样例、以及如有观察项的诚实记录）。
