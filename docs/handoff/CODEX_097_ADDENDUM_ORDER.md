# Codex 第二批协同派单：v0.9.7 新增待办后端 4 项（2026-12-23）

## 0. 背景与目录红线
- 上一批 19 项待办 + 6 项复核补丁已完成并通过全量离线验证（未提交，保留在当前工作区）。
- 本次为 2026-12-23 新增待办中的**后端 / 引擎 4 项**（`10 补充`、`#20`、`#21` 引擎侧、`#25`）。
- **严禁跨组抢写**：前端组正并行修改 `frontend/`，你**严禁修改 `frontend/` 下任何文件**，仅修改 `packages/contracts/`、`packages/engine/`、`tests/`，并在完成后写出验收报告 `docs/handoff/CODEX_097_ADDENDUM_VERIFICATION.md`。
- **只读原稿红线**：严禁修改 `哀鸿·雪落无声_v27.0/`、`.local-data/`、`frontend/release/`。
- **禁止 git commit / git push / 打包 exe 或 apk**。

---

## 任务 1：`10 补充` — 「那我就歇到十四日吧。」三份退稿全退

### 复现事实
完整复现材料位于：`C:\Users\Administrator\.gemini\antigravity\brain\29b169d1-fddc-454b-9fed-18d455e552b8\scratch\todo_20261223\复现材料\10_歇到十四日_三份退稿.json`（二月十二日，玩家输入 `那我就歇到十四日吧。`，主写手连续三稿被以 `Missing narrated sleep or awakening for closed_day` / `Unauthorized sleep closure` 退回）。请先用只读方式读取该文件，将三份完整退稿纳入离线回归测试。

### 修改要求
1. **过夜授权识别（`packages/engine/src/domain/sleep-closure.ts`）**：
   - `requestsSleep()` 与 `requestedWakeTarget()` 统一支持「`歇到` / `歇至` + 明确更晚日期」（如 `那我就歇到十四日吧。`、`歇到二月十四`、`在客店歇到十四日再动身` 等）。
   - 必须结合当前故事日期比较（只有明确更晚的日期才算过夜/跨日休息授权；若未指明日期或为当天短歇如 `歇`、`歇一会儿`、`在门边歇歇脚`，**严禁**误判为过夜授权）。
   - 保留现有主语、否定、疑问与条件句过滤（如「别歇到十四日」「能否歇到十四日？」不构成授权）。
   - 若玩家只指定目标日期未指定具体时辰，则只校验日期目标，不强行要求精确分钟数。
   - 若玩家同时交代「有事/有人找就叫我/先停下」，而中途发生实际打断，允许停在打断时点（如十三日）而不报时长不符。
2. **正文睡醒证据与协议优先（`packages/engine/src/domain/sleep-closure.ts`）**：
   - 优先以新协议 `ruling.sleep`（`overnight_completed` 等）作为主判据；旧 `closed_day` / `witnessedSleep()` 作为兜底兼容。
   - 放宽 `witnessedSleep()` 对自然中文叙事的误杀：
     - 允许常见方式/程度修饰语承接省略主语（如 `踏踏实实地睡了一宿`、`这一夜倒睡得安稳`、`一睁眼`、`睁开眼睛` 等）；
     - 区分「听见/听着环境声音后自己睡着」（如 `听着院里的水声，不知不觉又睡着了`、`听着窗外风雪声渐渐睡去`）与「听见/看着别人睡着」（如 `听见她睡着了`、`看着伙计睡去`），不得因环境声感知误触发 `indirect`；
     - 严守防线：真正未经授权的跨夜睡眠、别人睡觉代替玩家睡觉、假寐/小睡/一夜未眠仍必须被拦截。
3. **退稿纠错文案拆分（`packages/engine/src/narrative/retry-feedback.ts`、`packages/engine/src/domain/sleep-closure.ts`）**：
   - 拆开「玩家已授权过夜但正文未交代入睡/醒来经过（`Missing narrated sleep or awakening for closed_day`）」与「确实未经授权过夜（`Unauthorized sleep closure`）」的纠错提示：
     - 前者应明确告知模型：玩家已授权本次休息，请通过 `ruling.sleep` 报告睡眠结果或在旁白中写明知宥实际入睡与醒来的经过（不要反过来指责未获授权）；
     - 后者明确提示：玩家未授权过夜，请停在玩家指定动作完成处，不要代为睡到次日。
4. **原样回归测试**：
   - 把 `10_歇到十四日_三份退稿.json` 中的三份退稿正文与裁定原样作为离线用例验证通过，并补齐负向用例（裸 `歇一会儿`、别人睡着、`听见她睡着了`、未经授权跨夜）。

---

## 任务 2：`#20` — 无名结局（`UNNAMED`）与 `HE` 共用二周目提醒

### 复现事实
复现材料位于：`C:\Users\Administrator\.gemini\antigravity\brain\29b169d1-fddc-454b-9fed-18d455e552b8\scratch\todo_20261223\复现材料\20_无名结局_宣布时刻.json`（`{"outcome":"UNNAMED","phase":"announced","together":true}`）。

### 修改要求
1. **`packages/engine/src/runtime/jobs.ts`（L369–370 附近）**：
   - 将 `closingHE`（或重命名为语义更清晰的 `closingReopenInvitation` / `closingHE`）触发条件从仅 `resultState.ending?.outcome === "HE"` 扩展为 `resultState.ending?.outcome === "HE" || resultState.ending?.outcome === "UNNAMED"`。
   - 保留原有全部门控：`command.command_type !== "ooc_question"`、`claim.context.state.ending?.phase !== "finished"`、`resultState.ending.phase === "finished"`；**不要**额外叠加 `together` 或 `R6` 门槛。
   - 保留原有的只附加一次、超 `maxStoryBlocks` 合并逻辑及 `heInvitation()` 调用（编剧侧后续会自行修改只读原稿里的 `索引/装载.json` 与 `后日谈/二周目.md`）。
2. **`packages/engine/src/narrative/prompt-instructions.ts`（L38 附近）**：
   - `compactHostProtocol` 同步说明：`HE` 与 `UNNAMED` 后日谈结束前均不得提前展示二周目提示，等玩家答复时勿设 `finished`，后日谈演完即设 `finished`，由程序在 `finished` 时附重开邀请。
3. **`packages/engine/src/narrative/manual-review.ts`（L37 附近）**：
   - 核对 `he-again` 锚点边界 `nextHeading: "#### 只在 HE"`，确保编剧把标题调整为 `#### 只在 HE 与无名结局` 等前缀扩展写法时仍能正确切分（验证并补充单测）。
4. **离线测试**：
   - `UNNAMED` 在 `announced` / `afterword` 阶段不附加二周目提醒；
   - `UNNAMED` 首次进入 `finished`（无论 `together: true` 还是未设）时附加一次二周目提醒，后续重复/已 finished/OOC 不再附加；
   - `HE` 原有行为保持不变。

---

## 任务 3：`#21`（引擎侧）— 知宥年龄 25→27 岁兼容，防止 `isGateOpening()` 失效

### 根因
`packages/engine/src/retrieval/index.ts`（L242–289）中 `gateOpeningLeadV245` / `isGateOpening()` 硬编码了 `今年二十五岁`。当编剧把 `详本/10.md` 改成 `今年二十七岁` 后，`isGateOpening(block.text)` 会返回 `false`，导致 `packages/engine/src/narrative/writer.ts:199` 不再发出「固定开场已经交付」。

### 修改要求
1. **`packages/engine/src/retrieval/index.ts`**：
   - 让 `isGateOpening(text, loadedOpening?)` 同时支持：
     - 与当前装载的 `gateNarration()` 文本直接匹配（规范化首尾空白/换行后相等）；
     - 兼容 `今年二十五岁` 与 `今年二十七岁`（含 `gateOpening` / `gateOpeningV245` / `gateOpeningV24` / `gateOpeningV22` 及旧版 v19/v20 历史存档）；
     - 避免未来只改年龄或标点微调就失效（例如对固定开场特征段做稳健识别，同时不误判普通后续回合旁白）。
2. **`packages/engine/src/narrative/writer.ts`（L199 附近）**：
   - 判断历史中是否已交付固定开场时，将当前装载的开场文本（如可得）或增强后的 `isGateOpening` 纳入判断，确保 27 岁新版开场和 25 岁旧存档都能准确发出「固定开场已经交付」。
3. **离线测试**：
   - 覆盖 25 岁旧开场、27 岁新版开场、自定义装载 `gateNarration()`，以及普通永定门后续旁白（不应误判为固定开场）。

---

## 任务 4：`#25` — 推荐行动视角错位 + `{"text":"..."}` 对象数组被滤空 + 来源诊断

### 复现事实
复现材料位于：`C:\Users\Administrator\.gemini\antigravity\brain\29b169d1-fddc-454b-9fed-18d455e552b8\scratch\todo_20261223\复现材料\25_二月十四出城_建议格式.json`。模型返回的 `suggested_actions` 是 `[{"text":"..."}, {"text":"..."}, {"text":"..."}]`，被 `packages/engine/src/domain/narrative.ts` 的 `approveSuggestedActions()` 整批滤空为 `[]`。

### 修改要求
1. **格式兼容（`packages/engine/src/domain/narrative.ts` 的 `approveSuggestedActions`）**：
   - 允许数组元素为纯字符串，**或**仅含 `text` 字符串字段的对象（如 `{"text": "再仔细看看车外官道上的动静"}`），自动解包并 `.trim()` 后再走 `SuggestedActionSchema` 与 `canShowSuggestedAction` + `assertVisible` 校验。
   - 对非单键/空值/含非法字段的对象仍剔除并记录警告，不放宽隐私与剧透防线。
2. **视角与主客核对提示词（`packages/engine/src/narrative/prompt-instructions.ts`、`packages/engine/src/narrative/continuity-review.ts`）**：
   - 在 `suggestions` 常量及复核附带建议生成的指令中明确要求：
     - 必须以玩家角色「方知宥」的第一/第二人称行动视角给出建议；
     - 动笔前先核对当前谁在说话、谁生病、谁来探望、谁去哪儿，只依据此刻可见事实，严禁反客为主（不要替 NPC 说话或把别人做过的事安到知宥头上）；
     - 若没有真正贴合现场的方向，宁可少给或省略。
3. **排查独立 `extractor_model` / 辅助通道上下文（`packages/engine/src/narrative/index.ts`、`continuity-review.ts`、`proposal-extractor.ts`）**：
   - 检查单独配置辅助模型生成 `suggested_actions` 时，是否已拿到本轮玩家输入、主写手刚写出的完整正文 `blocks` 以及当前角色/场景上下文；若上下文缺失导致视角漂移，补齐必要公开上下文（严禁向公开界面泄漏任何私记）。
4. **诊断来源记录（`packages/engine/src/narrative/index.ts` / `diagnostics.ts` / `domain/narrative.ts`）**：
   - 在 `prompt_trace` 或诊断警告中记录本轮推荐行动的来源（例如主写手 `writer`、辅助模型 `auxiliary`、或为空 `none`）以及解包/过滤摘要（严禁泄漏到 `PlayerSnapshot` 公开字段）。
5. **离线测试**：
   - 把 `25_二月十四出城_建议格式.json` 中的原始 `suggested_actions` 原样跑过 `approveSuggestedActions` / 提议管线，验证 3 条有效建议均被保留且为纯字符串；
   - 补充对象数组含剧透/畸形项的过滤测试与诊断来源测试。

---

## 验收与交付要求
完成所有修改后，在 `e:\个人开发项目\跑团开发` 运行并全部通过：
1. `npm.cmd run typecheck`
2. `npm.cmd run test:contracts`
3. `npm.cmd run check:fixtures`
4. `npm.cmd test -- --maxWorkers=2 --minWorkers=1`
5. `git diff --check`

最后将改动文件清单、关键设计说明与实测命令结果写入 `docs/handoff/CODEX_097_ADDENDUM_VERIFICATION.md`。
