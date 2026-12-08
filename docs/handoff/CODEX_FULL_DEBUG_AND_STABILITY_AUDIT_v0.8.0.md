# Codex 完整 Debug 与稳定性专项派单（v0.8.0）

- **发起方**：前端与视觉组（结合真机 41 回合实测诊断日志 + 前后端联调审查）
- **责任范围**：`packages/contracts/`、`packages/engine/`、`tests/`（严禁修改 `frontend/` 与只读原稿目录 `哀鸿·雪落无声_v22.0/` / `v20.0/` / `v19.0/`）
- **故事基线**：`v22.0`｜**当前客户端基线**：`v0.7.8`

---

## 0. 实机诊断证据摘要（问题定性）

玩家实机反馈：**「比较频繁地出现本轮未能完成落笔，大约 4–5 轮就会有一次」**。  
根据实机导出的 41 回合 `glm-4.7`（Windows Electron `real_local_engine` / `v0.7.7` / `v22.0`）完整诊断日志统计：

- **网络错误 / 请求超时**：`0` 次（**并非网络或中转站问题**）
- **最终 `failed` 回合**：`6` 次（第 17、23、24、26、27、41 轮）+ `2` 次失败后手动重写才过（第 35、36 轮），合计 **每 4–5 轮即彻底失败 1 次**
- **引擎拒审告警总计**：`55` 条，**100% 为 `INVALID_PROPOSAL`**，集中爆发在以下 **4 类根因**：
  1. `writer JSON.parse: syntax error`：**28 次**（超过 60% 的回合第 1 遍就撞解析错误，直接导致第 23、36、41 轮 3 次耗尽失败，并让正常回合耗时翻倍！）
  2. `Knowledge lacks a source`：**11 次**（直接导致第 17、24、35 轮连续失败）
  3. `Narrated time advance needs a matching event`：**6 次**（直接导致第 26、27 轮玩家「找客店睡下」连续死锁）
  4. `writer schema: $.blocks[i].speaker=invalid_enum_value`：**5 次**（并顺带造成老林头相认后全程显示 `[未知声源·未辨]`）
- **额外实锤数据异常**：第 3 轮永定门教学骰（`turn_70048d4522adc9c27b4fd44f331e8fa7`）同一组落账事件（`player_observed` + `tutorial_used` + `response_point_set`）**重复写入了 9 遍（共 28 条事件）**。

---

## 1. P0 级必修缺陷（直接导致每 4–5 轮失败一次）

### P0-1：`writer JSON.parse: syntax error` 高频爆发（28/55 条拒审）
- **涉及文件**：
  - `packages/engine/src/narrative/model-output.ts`（`decodeModelOutput`、`escapeRawLineBreaks`）
  - `packages/engine/src/narrative/writer.ts`（`parseWriterDraft`、Writer 输出格式指令）
  - `packages/engine/src/providers/index.ts`（`glm-4.7` 的 `response_format` / `thinking: disabled` 参数组合）
- **复现特征**：
  - 41 轮中多达 28 次在 Writer 阶段（正文长度仅 157–836 字符，含 `offset=92`/`97`）报 `writer JSON.parse: syntax error`，并在第 23、36、41 轮连续 3 次撞死。
- **排查与修复要求**：
  1. 实测抓取 `glm-4.7` 原始 `writer_raw_output`，定位高频语法瑕疵（如 JSON 字符串内未转义 ASCII 双引号 `"`、尾随逗号、前后夹带说明文字/代码块、或中转站忽略 `response_format` 导致直接输出纯文本等）。
  2. 在不违反「不猜私有字段、不从多对象任选」安全红线的前提下，增强 `decodeModelOutput()` 的确定性容错（例如安全转义字符串内部未转义引号、清理合法尾逗号、稳健剥离代码围栏与首尾说明语），并强化 Writer 首轮 JSON 合规率。
  3. 对 `ModelOutputSyntaxError` 补充脱敏后的错误细分形态（如 `unescaped_quote` / `trailing_comma` / `non_json_prose` / `truncated`），便于后续日志一眼定位。

### P0-2：`Knowledge lacks a source` 误杀正常 NPC 对话（11/55 条拒审）
- **涉及文件**：
  - `packages/engine/src/domain/narrative.ts`（L310–315 `case "npc_learned"`）
  - `packages/engine/src/narrative/index.ts`（`buildEventChoices` 及 Extractor 修正文案）
- **已锁定根因**：
  ```ts
  case "npc_learned":
    if (!(event.npc === "pianpian" && next.visibility !== "offstage" ||
          event.npc === "guard" && next.location === "yongding_gate") ||
        !event.fact.trim() || (event.source === "heard_from_player" && !playerAction)) {
      throw new InvalidProposal("Knowledge lacks a source");
    }
  ```
  - **实测场景 A（第 17、24 轮）**：第 16 轮放行进城后 `location` 变为 `city_street`，玩家立刻转身走回十余步问城门守卫「我有点发烧没问题吗 / 送我上车吧」。Extractor 顺理成章提取 `npc_learned(npc: "guard")`，因 `next.location !== "yongding_gate"` 被连拒 6 次直至死锁。
  - **实测场景 B（第 35 轮）**：玩家在多铎主府门边与**老林头**相认（此时翩翩 `offstage`），Extractor 试图记录 NPC 得知信息，同样撞死 `Knowledge lacks a source` 3 次。
- **修复要求**：
  1. `buildEventChoices` 仅在对应 NPC 满足合法前置条件时才提供 `npc_learned` 选项（不满足时根本不向 Extractor 暴露该选项，并明确说明「非追踪 NPC 无需提交 `npc_learned`」）。
  2. 对刚入城仍在门洞附近折返与守卫交谈的场景，合理判定或明确告知 Extractor 应只记 `player_observed` 而非 `npc_learned(guard)`。
  3. 修正 `Knowledge lacks a source` 的自修正指令，明确指出「删除不满足当前在场/地点条件的 `npc_learned` 事件，保留正文」，避免 Extractor 连续 3 次重复提交同一非法事件。

### P0-3：`Narrated time advance needs a matching event` 卡死「客店落脚睡下」（6/55 条拒审）
- **涉及文件**：
  - `packages/engine/src/narrative/writer.ts`（L77 入睡正则）
  - `packages/engine/src/domain/fast-forward.ts`（`maxPlayerActionMinutes`）
  - `packages/engine/src/domain/narrative.ts`（L411–416 `storyTimeMismatch`）
- **已锁定根因**：
  - 二月初十傍晚 18:00，玩家输入「就近寻客店落脚睡下」（第 26 轮）与「找个店住下吧。」（第 27 轮），连续 6 次全部死于 `Narrated time advance needs a matching event`，玩家被迫改成「我往前走把。」才得以脱困。
  - `writer.ts` L77 仅识别 `/睡到天亮|睡一夜|睡上一夜|过夜/u`，未覆盖「落脚睡下 / 找个店住下 / 投店歇下」等最常见的自然中文表达，导致 Writer 顺理成章写了过夜/天亮，而 Extractor 未被授权或未同步产出 `story_time_advanced`（或提交时触发 `proposal unexpected fields: $=unrecognized_keys`）。
- **修复要求**：
  1. 统一 Writer、Extractor 与 `maxPlayerActionMinutes` 对「投店睡下 / 落脚歇下 / 住下休息」的时间推进授权口径。
  2. 当 `storyTimeMismatch === "ahead"` 触发修复时，给出明确可执行的修复指引（若玩家确实授权入睡/过夜则补齐 `story_time_advanced` 与 `calendar_milestone`；若未授权则让 Writer 收笔在入睡/跨时段之前），杜绝连续 3 次撞同一错误。

### P0-4：`speaker=invalid_enum_value` 拒审 + 老林头/普通 NPC 顶着 `[未知声源·未辨]`（5/55 条拒审）
- **涉及文件**：
  - `packages/engine/src/narrative/writer.ts`（L32 `speaker` 提示与 Zod Schema）
  - `packages/engine/src/domain/narrative.ts`（L460–470 `speaker` 投影）
- **实测现象**：
  - 第 23、35、36、39 等多轮，Writer 为守卫/老林头/掌柜填写非枚举 `speaker` 值直接触发 `invalid_enum_value` 拒审。
  - 当 Writer 被迫改成 `"unknown"` 后，第 35–38 轮玩家已经当面认出老林头（「老林头眯起的眼一下子睁大了」），所有对白块在界面上仍然全部显示为 **`[未知声源·未辨]`**，严重破坏沉浸感。
- **修复要求**：
  1. 明确区分「隔墙未辨身份（需保密防剧透的 `unknown`）」与「普通已见配角（老林头、掌柜、门房、看院人、路人等）」：
     - 方案建议：若普通配角未单独建模，允许 Writer 省略 `speaker` 由旁白交代；若 Writer 仍输出了非核心枚举值（且不泄露未辨林翩翩身份），在 `parseWriterDraft` / 投影层做安全归一化（例如普通配角保留干净中文称谓或转为无 `speaker` 块，**绝不要强行落回「未知声源·未辨」**，也不要直接硬拒审浪费整轮配额）。
  2. 确保「隔墙未辨林翩翩」的防剧透边界测试（`public-boundary` / `story-rules`）100% 保持严格不退化。

---

## 2. P1 级缺陷与前后端联调已复现根因

### P1-1：第 3 轮永定门教学骰落账事件重复写入 9 遍（共 28 条）
- **证据**：实机日志第 238 行 `turn_70048d4522adc9c27b4fd44f331e8fa7` 出现 9 份完全相同的 `player_observed` + `tutorial_used` + `response_point_set`。
- **排查要求**：核查教学骰确认 / 重试 / 候选切换事务落盘路径，确保同一回合同一批领域事件只写入一次、且幂等去重。

### P1-2：供应商 HTTP 瞬态故障退避重试与思考模型输出预算
- **涉及文件**：`packages/engine/src/providers/index.ts`（L126–154、L185–295、L369）
- **修复要求**：
  1. 对瞬态错误（HTTP `429`、`502`、`503`、`504`、瞬时连接重置）增加有上限的指数退避自动重试（例如最多 2 次，严格尊重 `AbortSignal` 与总超时）。
  2. 核查思考模型在 `max_tokens: 4096` 下因隐性思考占满预算导致 `finish_reason=length` / `stop_reason=max_tokens` 直接判死的问题，合理放宽或对截断场景做可恢复提示。

### P1-3：此前实机联调已发现的 4 个引擎/契约根因（前端目前为临时兜底绕过）
1. **`canEavesdrop()` 触发词过窄**（`packages/engine/src/domain/rules.ts`）：玩家输入「靠近前头那两个人，细听他们在怕什么」等自然中文未命中偷听判定，需扩展合理同义表达并补单测。
2. **实机 `decision_result` 块缺少结构化 `decision_snapshot`**（`packages/contracts` + `packages/engine`）：目前真实引擎只返回纯文本 `15 + 2 = 17，难度 10，成功。`，前端只能靠正则反抠骰点卡片；请补充标准结构化字段，让前后端不再脆弱耦合于标点文案。
3. **`getTurn().candidates` 暴露不可采纳的掷骰前占位草稿**：掷骰回合 `candidates` 中将 `decision_preview` 行一并返回，前端显示为「版本 1」且点击采纳必报 `FORBIDDEN`（前端现已在 `localEngineAdapter.ts` 临时过滤）；请从引擎侧仅返回真正可采纳的候选列表。
4. **全状态机 `allowed_commands` 边界一致性审计**：逐态核查 `intro_pending`、`needs_character_setup`、`awaiting_decision_confirmation`、`pending_fate`、`failed`、`stopped`、`ending.reconciliation`、`ending.afterword`、`ending.finished` 下的指令权限，并与 `packages/contracts` 契约文档对齐。

---

## 3. 验收标准（完成后请附验证记录）

1. **全量自动化测试通过**：`npm test` 与公开边界测试全部通过；针对 P0-1 ~ P0-4、P1-1 ~ P1-3 全部补齐确定性回归单测。
2. **真实 `glm-4.7` 连续多轮实跑验证（≥ 20 轮）**：
   - 覆盖场景：永定门自然表达偷听 → 入城后折返城门问守卫发烧 → 客店「落脚睡下 / 住下」过夜触发初夜梦 → 多铎主府门边遇老林头并相认对话。
   - **硬指标**：
     - `writer JSON.parse: syntax error` 首次触发率降至接近 `0%`；
     - `Knowledge lacks a source`、`Narrated time advance needs a matching event`、`speaker=invalid_enum_value` 导致的回合失败为 **`0` 次**；
     - 老林头等配角对白不再误标为 `[未知声源·未辨]`；
     - 永定门教学骰落账事件无重复写入。
3. **协同红线**：仅改动 `packages/`、`tests/` 与必要文档，不修改 `frontend/` 与只读原稿目录；若 `packages/contracts/` 新增可选结构化字段（如 `decision_snapshot`），保持向后兼容并在验收回执中写明字段结构，前端组随即接入并移除临时正则兜底。

## 4. 2026-12-08 离线验收回执

| 项目 | 改动与证据 |
| --- | --- |
| P0-1 Writer 格式 | 结构尾逗号、正文内可确定成对的半角引号、已识别的围栏与说明可在本地解码。截断、多份对象和外部字段继续校验。错误记录只带类别、长度和可用偏移。 |
| P0-2 NPC 知悉 | Extractor 只收到按当前场景和正文接触情况可记账的角色。折返城门附近与守卫交谈、老林头相认的无效记忆事件会省略，正文继续提交。真实 SQLite 校验合法记忆仍落账。 |
| P0-3 住宿与跨夜 | Writer、Extractor 和时钟共享入睡授权。复测「就近寻客店落脚睡下」「找个店住下吧」能写入首睡并跨到二月十一。获准跨夜且正文已到清晨时，补账可以保留原稿，只问住宿或明确先不睡时仍守住玩家决定。 |
| P0-4 配角称谓 | 老林头等普通配角显示公开称谓，隔墙未辨时仍保持未知声源。离线 HTTP 和 SQLite 覆盖带格式瑕疵的配角对白，首次两步即可提交。 |
| P1-1 教学骰账本 | 重传同一代掷指令复用回执和原骰。重写固定教学结果不生成同样的可采纳候选，同分支重新采纳一个候选时复用该批事件行。验证重复操作、候选往返切换及导出再导入。 |
| P1-2 供应商恢复 | 429、502、503、504 和连接重置最多退避重试两次，受取消、`Retry-After` 和单次生成阶段原总超时约束。明确截断时在总期限内从 4096 提到 8192 再请求一次。探活保持单请求。 |
| P1-3 运行时与契约 | 「靠近前头那两个人，细听他们在怕什么」触发教学骰。掷骰前的预览保留在快照正文，采纳列表只包含结果候选。卷首、判定、恢复及各结局阶段加入按钮权限回归。 |

`StoryBlock.decision_snapshot?: PendingDecision` 可随普通 `decision_result` 块返回。它包含已锁定的 `decision_id`、`raw_roll`、`bonus`、`total`、`difficulty_dc`、`succeeded` 和骰源。教学代掷的公开说明在 `source_disclosure`。旧档可省略字段。归档导入会核对结构化骰点和已锁定记录。

自动化命令 `npm.cmd run check:fixtures`、`npm.cmd run typecheck`、`npm.cmd test -- --reporter=dot` 均退出 0，共 38 个 Vitest 文件、607 项通过。`frontend` 的只读 `npm.cmd run check:public-boundary` 退出 0。

在两份可用的本地 SQLite 中均未找到原日志所列教学骰回合。可读取的开发轨迹只保留后来返回的草稿，无法判断原 41 轮里被拒稿的主要语法形态，也无法确认原回合 9 组重复记录各自的归属。本次用脱敏合成输入、受控 HTTP 和临时磁盘 SQLite 验证修复，未调用在线模型。≥20 轮 GLM-4.7 实跑及首次拒审率留待线上验收。
