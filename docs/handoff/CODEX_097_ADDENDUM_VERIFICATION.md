# 《哀鸿·雪落无声》0.9.7 第二批引擎验收

2026-12-23，Windows，仓库根目录 `E:\个人开发项目\跑团开发`。依据 `docs/handoff/CODEX_097_ADDENDUM_ORDER.md`。本次只做离线验证，未调用真实模型。

## 复现与结果

开工先读取派单指定的三份摘录。下列同名文件保存在 `tests/fixtures/addendum097/`，逐一核对 SHA-256 与外部原件相同。测试按相对路径读取，不依赖开发机上的外部目录。

- **10 补充** · `10_歇到十四日_三份退稿.json`。摘录没有完整存档，在已完成首梦的测试状态中重建二月十二日巳初二刻（第 581 分钟）、客房与已相认条件。直接解析三份 raw_output，原样传入 blocks 和 ruling，经 hostProposal、validateProposal、approveNarrative、事件归约，分别经过 2779、2719、2719 分钟，均到二月十四日（08:00、07:00、07:00）。三稿保留原 closed_day 13。
- `歇到/歇至` 按故事日历解析，省略月份时仅认当月未来日。日期目标覆盖整天，明确时辰才核对分钟。测试覆盖提前叫醒、未打断却提前醒、超期、同日、短歇、疑问、条件和否定。协议优先，旧稿按入睡和醒来证据核实，区分环境水声、风雪声与旁人入睡。假寐、小睡、一夜未眠和未授权过夜均有负例。校验和重试共用按原因区分的提示。
- **#20** · `20_无名结局_宣布时刻.json`。在 SQLite 离京场景重放输入、末三段和宣布裁定，另构造后日谈、结束与结束后场外问答。together 为 true 或省略时，announced、afterword 均无提醒，首次 finished 仅一份，结束后不能继续推进，OOC 无重复。保留 HE、原有段落上限合并和 heInvitation() 读取逻辑，不加 R6 条件。manual-review.ts 已使用 startsWith，新增扩展标题切分及全文拼回测试，无需修改该文件。
- **#21 引擎侧** · 上下文构建时取 gateNarration()，写手用规范化换行、首尾空白的装载原文比对。旧版固定开场按全文去标点和年龄差异，v19/v20 仍须同时匹配首尾。覆盖 25 岁、27 岁、自定义装载、历史版本、普通永定门旁白，验证是否发出“固定开场已经交付”。
- **#25** · `25_二月十四出城_建议格式.json`。三个原始对象全部保留为纯字符串。仅兼容单键 text 字符串对象，仍走内容防护、长度、去重、公开可见性和剧透检查。畸形与越界项保留过滤警告。主协议提取与复核提示要求先核实说话、疾病、探望与去向归属，再从方知宥视角写行动。
- 核对 proposal-extractor.ts 及调用方，旧式正文提取已有 command、场景和 blocks。独立建议请求原先只有正文及可选译词，现补玩家角色、通过公开检查的玩家输入、起始场景和可用的轮末地点。旧文与账本仍限原写手。诊断仅写 prompt_trace.suggestions，区分 writer、auxiliary、none，并记录 received、unwrapped、filtered。SQLite 实测 6 项输入、解包 3、过滤 4、公开 2，PlayerSnapshot 无诊断字段。

## 本轮文件

- `packages/engine/src/domain/` — sleep-closure.ts、narrative.ts、guard-proposal.ts
- `packages/engine/src/narrative/` — context-builder.ts、continuity-review.ts、index.ts、prompt-instructions.ts、proposal-validator.ts、retry-feedback.ts、writer.ts
- `packages/engine/src/retrieval/index.ts`
- `packages/engine/src/runtime/` — development-checkpoints.ts、jobs.ts
- `tests/narrative/` — context-review.test.ts、continuity-review.test.ts、host-protocol.test.ts、sources.test.ts、story-stage.test.ts、worldbook-platforms.test.mjs
- `tests/scenarios/` — ending-fate.test.ts、host-continuity.test.ts、writer-workbench.test.ts、beta-composer.test.mjs
- 上述三份 JSON 及本报告 `docs/handoff/CODEX_097_ADDENDUM_VERIFICATION.md`

## 验收过程

初始工作区已有上一批未提交修改。首轮检查发现复核提示超过 550 字、旧测试仍限定辅助通道只接收正文，已精简提示并核对公开字段及私记隔离。复现摘录中的展示时刻放入日历，避免将展示专用字段写入严格的 scene。结束后的 OOC 测试按协议省略裁定。

并行前端已调整演示年龄和快进入口。仅更新 tests 下两处联调预期。worldbook-platforms 对演示开场只允许指定的 25→27 岁替换，其余全文仍严格比对。派单四项之外，beta-composer 按 runtime/projection.ts 分别投影的命令检查快进，新增只有 continue_narration 而无 fast_forward 时不可快进的反例。未修改前端、原稿、.local-data、frontend/release，未提交、推送或打包。

## 最终验收

| 根目录命令 | 退出码 | 结果 |
| --- | --- | --- |
| `npm.cmd run typecheck` | 0 | TypeScript 无错误 |
| `npm.cmd run test:contracts` | 0 | 2 个文件，39 项通过 |
| `npm.cmd run check:fixtures` | 0 | 公开夹具一致 |
| `npm.cmd test -- --maxWorkers=2 --minWorkers=1` | 0 | 01:21:20 启动，60.21 秒。104 文件通过、9 跳过。2129 项通过、15 跳过、0 失败 |
| `git diff --check` | 0 | 无空白错误，Git 提示部分文件后续检出时会转换 LF/CRLF |

全测中 Node 提示 SQLite 实验特性。跳过项未计为通过。离线测试验证协议、请求内容、过滤与状态流转，未验证真实模型对新提示的遵循率。
