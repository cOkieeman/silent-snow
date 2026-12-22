# 《哀鸿·雪落无声》0.9.7 客户端 19 项离线验收

2026-12-21 · 基线 9a24004 · v27.0

A–D 共 19 项已落地。默认并行两次分别有 4 项和 1 项超时。降低并发后全量 2089 通过、15 跳过、0 失败，未调整超时阈值。仅离线，真实模型 0 轮、0 次请求。

## 逐项对照

下表的 T 指新增的 `tests/narrative/client-todo-097.test.ts`。实现文件以 `packages/engine/src/` 下文件名标识，契约位于 `packages/contracts/src/`。

|编号|落实结果|主要文件|离线覆盖|
|---|---|---|---|
|01|错层演出只在无冲突时移入，单次调用保留 1440 分钟、次日 08:08 和约见|writer.ts|T|
|02|支持 proposed 日期精度、旧约日期回退和当前分支 met 校验|internal.ts、event-tracking.ts、prompt-instructions.ts|T、manual-tracking.test.ts|
|03|原线预排与实发分存，补核缺项，暂停和双亡跳过，实际起病才推 D+n|calendar.ts、event-tracking.ts、targeted-repair.ts|T、onset-v27.test.ts|
|04|仅非场外主笔在四项条件满足时补最外层括号，双人第三险前拦截上岸|model-output.ts、writer.ts、domain/narrative.ts、retry-feedback.ts|T、model-output.test.ts、banquet-ice.test.ts|
|05|城外会合同车核对 PE，补公告保留问话与后日谈|writer.ts、targeted-repair.ts|T|
|06|等候时长一致才去重，旁白终态与时钟偏差超过两小时拦截|writer.ts、perspective.ts|T|
|07|香囊代收、保管、未松手、实际交付按日历时刻记录|host.ts、fact-validity.ts|T|
|08|核对本轮城门行程、正文和地点裁定，排除将来计划|continuity-review.ts、perspective.ts|T|
|09|诊断白名单与上限提示，仅 16/15 省略越界收束日|diagnostics.ts、retry-feedback.ts、writer.ts、narrative/index.ts|T|
|10|sleep 仅在 HostTurnSchema，核对授权、首梦、时长、醒点后推算收束日，事件剥离睡眠字段|internal.ts、sleep-closure.ts、domain/narrative.ts|T、storage/sleep-closure.test.ts|
|11|跨过约时有见面依据才补核同 ID，保留旧时地和提议人|event-tracking.ts、targeted-repair.ts|T|
|12|沿用地点补核，统一第二槽，补丁重读和复验，失败回第三槽重写，记录修复过程|narrative/index.ts、targeted-repair.ts|T、providers.test.ts|
|13|逐字核对玩家发言与动作先后，拒绝内心、转述和改词|writer.ts|T、providers.test.ts|
|14|先解析原稿块号，后删玩家回声，允许问后等候，拦问旁人与代答|writer.ts、continuity-review.ts|T、continuity-review.test.ts|
|15|放行对白夹动作，维持整段动作署名检查|continuity-review.ts|continuity-review.test.ts|
|16|陈述后等待可自由行动，真问句和征询仍须待答|continuity-review.ts|T、continuity-review.test.ts|
|17|关键物件与双方交接分账，未达字条隔离，旧物品事件继续回放|internal.ts、host.ts、domain/narrative.ts、writer.ts、dynamic-context.ts、fact-validity.ts、continuity-review.ts|T、item-format.test.ts、inventory-identity.test.ts、host-replay.test.ts|
|18|复核传入当面发言和动作，过滤私语与内心，独立提取端不带明示片段|continuity-review.ts、narrative/index.ts|T、continuity-review.test.ts|
|19|确认说话时接触，区分隔门、当面和同轮分别，不自动推定相认|targeted-repair.ts、prompt-instructions.ts、narrative/index.ts|T|

## 0.9.7 审查收口

以下六项回归集中在 `tests/narrative/client-todo-097.test.ts`，沿用离线模型替身和现有夹具。

1. `narrative/index.ts` 与 `targeted-repair.ts` 保存首稿纠错，主动起病与结局补核保存补核原因。第 2 槽要求重写或返回无效对象时，直接断言第 3 槽用户提示含林翩翩缺席发言的原始纠错。成功补核仅调用两次。
2. `domain/sleep-closure.ts` 在不增加收日进度时允许晨间提问，仍检查授权、时长、跨夜、快进、指定醒时与正文矛盾。首梦待完成且本轮完成时允许续睡。覆盖二月二十、未完成首梦、枕着胳膊、裹紧旧袄、这／那一觉和旁人入睡。
3. `narrative/writer.ts` 引用对白先用 writerSpeaker 校验说话人，去空白后限 1–4096 字。覆盖中文玩家别名、英文变体、空白与合法 NPC 引用。
4. `narrative/continuity-review.ts` 先查前序问句，再判断末段是否征询。前问后陈仍待答，A-39 分辩与 B-49 捎话类陈述放行。
5. `narrative/event-tracking.ts` 旧约见备注识别初十并换算为 10。三月初九拦截，初十放行。
6. `domain/narrative.ts` 移除 fan、via 子串。fantasy、trivia 放行，保留的十个内部字段仍拦截。

## 最终命令实测

|命令|结果|
|---|---|
|npm.cmd run typecheck|tsc --noEmit 通过|
|npm.cmd run test:contracts|2 文件，39 通过|
|npm.cmd run check:fixtures|generate-public-fixtures.mjs --check 通过|
|npx.cmd vitest run client-todo-097 sleep-closure|2 文件，28 通过|
|npm.cmd test|2085 通过，15 跳过，4 超时，78.89 秒。content-guard-output 1 项、host-continuity 2 项、long-archive 1 项，退出码 1|
|npm.cmd test -- --maxWorkers=2 --minWorkers=1|104 文件通过，9 文件跳过。2089 通过，15 跳过，0 失败，56.43 秒|
|npm.cmd test（默认并行复跑）|2088 通过，15 跳过，content-guard-output 中拒绝等待用例超时，62.25 秒，退出码 1|
|npx.cmd vitest run tests/scenarios/content-guard-output.test.ts|25 通过，0 失败，3.70 秒|
|npm.cmd --prefix frontend run typecheck|前端 0.9.6，tsc --noEmit 通过|
|npm.cmd --prefix frontend run check:public-boundary|Public boundary check PASSED，0 private GM/source/key leaks found|
|git diff --check|通过，仅 Git 工作副本 LF/CRLF 转换提醒|

原有 model-output、onset-v27、host-replay、long-archive、story-v20-migration、fixtures 回归均通过，未修改这些测试。未迁移用户存档。

## 旧物品测试迁移

- inventory-identity、beta-context、writer 改验只读旧清单与新协议，历史编号解码、碰撞、分支和公开隔离断言保留。
- item-format 保留旧物品包装与事件回放，新增当票、银子、耗用和收付双方不可相同的断言。
- beta-continuity、host-continuity 改从历史编号函数构造旧输入或读取旧档背景，继续核对磁盘重开、物品数量与移交。
- continuity-review 不再将通用背包收付提交复核。新增 T 覆盖未达、交付、回溯、同 ID 重试、点心来源和香囊交接。

## 改动范围

以下统计包含原有工作区改动。未跟踪的 targeted-repair.ts、client-todo-097.test.ts 和本报告另计。

```text
 packages/contracts/src/calendar.ts                 |  4 +-
 packages/contracts/src/internal.ts                 | 29 ++++++-
 packages/engine/src/domain/calendar.ts             |  2 +-
 packages/engine/src/domain/host.ts                 | 21 ++++-
 packages/engine/src/domain/narrative.ts            | 69 +++++++++++++---
 packages/engine/src/domain/sleep-closure.ts        | 34 +++++---
 packages/engine/src/narrative/continuity-review.ts | 89 +++++++++++----------
 packages/engine/src/narrative/diagnostics.ts       |  1 +
 packages/engine/src/narrative/dynamic-context.ts   |  2 +-
 packages/engine/src/narrative/event-tracking.ts    | 31 +++++++-
 packages/engine/src/narrative/fact-validity.ts     |  8 +-
 packages/engine/src/narrative/index.ts             | 53 +++++++++---
 packages/engine/src/narrative/model-output.ts      | 31 ++++++--
 packages/engine/src/narrative/perspective.ts       | 36 ++++++++-
 .../engine/src/narrative/prompt-instructions.ts    | 37 +++++----
 packages/engine/src/narrative/retry-feedback.ts    |  2 +
 packages/engine/src/narrative/writer.ts            | 93 ++++++++++++++++------
 tests/narrative/beta-context.test.ts               |  8 +-
 tests/narrative/continuity-review.test.ts          | 14 ++--
 tests/narrative/inventory-identity.test.ts         | 22 ++---
 tests/narrative/item-format.test.ts                | 11 +++
 tests/narrative/manual-tracking.test.ts            |  2 +-
 tests/narrative/writer.test.ts                     |  2 +-
 tests/scenarios/beta-continuity.test.ts            | 17 ++--
 tests/scenarios/host-continuity.test.ts            |  4 +-
 25 files changed, 454 insertions(+), 168 deletions(-)
```

开工时未跟踪的派单文件和 output/ 原样保留。frontend/、哀鸿·雪落无声_v27.0/、.local-data/ 和既有安装包均未修改。未打包、未推送。

## 观察项

- 以派单与下载目录 Markdown 中的样本文字重建确定性用例，未逐份回放实录 ZIP，也未进行真实模型、客户端操作或设备验收。跳过项不计入通过数。
- 赴约、接触、正文时辰、起病和同行依据依赖中文语句匹配。省略主语、隐喻或多人交错场景仍可能漏判。补核仅允许原主持确认限定字段，格式错误或复验失败回到整稿重写。
- 保留历史存档与通用物品解码。未自动把旧背包推断为双方交接史。新交换表最多 64 条，超过上限优先移出已收或已拒记录，原事件仍保留。旧档不含结构化日期时，只回退识别明确日期和次日、明日。
