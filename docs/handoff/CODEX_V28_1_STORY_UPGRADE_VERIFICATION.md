# 《哀鸿·雪落无声》v28.1 本地引擎验收

2026-12-23 · Windows · 仓库根目录 · 对应 `CODEX_V28_1_STORY_UPGRADE_ORDER.md`

**联调未通过。** 五条命令中四条通过，全量 Vitest 共 2164 项，2125 项通过、24 项失败、15 项跳过。未屏蔽、跳过或模拟替换跨组集成依赖。当前不能签收为全绿。

## 发布指纹

**v28.1 运行时 manifest SHA-256**

`3cf72a6e06b1da7e4eb22fb7441a18b77095007bbab235ccaf1df16f54662b71`

按 `sourceInventory` 既有顺序读取原稿字节，逐项计算大小和 SHA-256，取 `JSON.stringify(sourceInventory.map(s => [s.path, s.size, s.sha256]))` 的 UTF-8 字节再算 SHA-256。51 个原稿文件中，32 份文本和 12 张 PNG 构成运行时清单。其余 7 项由 `release-assets.test.ts` 独立核对。此值与派单中的 ZIP 摘要用途不同。

发布登记应使用 `version=v28.1`、`base_version=v27.0`、`directory=哀鸿·雪落无声_v28.1`、`file_count=51` 和上述 `manifest_sha256`。

## 五项执行记录

1. 公开故事版本、旧包版本集合、内部 kind 与 observed 已更新。公开编号限 cg_01–cg_12，曝光集合最多 12 个且不得重复。内部夹具更新后运行 `node packages/contracts/scripts/generate-public-fixtures.mjs` 生成公开夹具。对含私密描述、触发条件和证据的快照做拒绝测试。
2. 迁移 014 登记历史 v27.0 指纹 `1961a3372acfb3cfdca05ae6d62e7ff60276c86208f2ef3a526771be547ea731`。015 重建版本受限的 xl_campaigns 并更新 xl_operations 成功回执。测试覆盖 11 个已登记旧版本、故障回滚、外键、历史正文、分支、曝光、加密导入与伪造指纹，v27.0 用 rowid 73 验证原值保留。
3. 44 项原始字节与规则锚点、标题逐项验证。28 个阶段与 6 种结局的 168 组装载列表和原作 Python 选择结果比对。无名含来日与二周目，按需清单含全部 12 张 CG。详本开场和缺文备用开场均为二十七岁，保留旧版开场识别。突围追兵坠湖可免骰上岸，不记录知宥的 ice_rescue。新版提示内容增加，预算压力测试的合成手册从 155000 字调至 154000 字，180000 字上限与超限保留必需材料的断言不变。
4. 沿用主持提议和引擎终态审核。插图锚定末块，隐藏题名，实际展示后记录回执。CG06 保留当面已辨认硬限。CG07 仅 PE 同行后日谈，CG08 允许隔墙和未辨声源且优先，CG09 限主府练舞，CG10 限十四鸣玉园，CG11 允许隔湖亲见登台，CG12 限 HE 宣布轮共同出城，拦截分头出城再会合。沿用引擎二月十五 18 时夜宴分界。是否初次讲蝶、亲见登台、同车等语义由主持按内部候选说明提议，程序核对状态和明确冲突，未进行真人或外部模型实戏验收。
5. 测试保留既有 v27 文件名以兼容调用路径，现役原稿切到 v28.1。12 张图片分别读取 PNG 头核对宽高，并用 SQLite 运行时检查首次、重复曝光和公开投影。已核查 proposal-extractor 与 projection 的通用处理，无需复制 CG06 限制。

## 全量失败归因

| 依赖 | 实测现象 | 受影响测试 |
| --- | --- | --- |
| `frontend/shared/storyBooks.mjs` | 版本表达式仍仅接受 27.x，原版 28.1 清单被拒绝 | 工作台客户端、服务端、共享分册、世界书平台 |
| `scripts/sync-from-script.mjs` | 仅接受 27.x，正常清单被拒绝，损坏清单提前停止细项检查 | sync-from-script |
| `frontend/scripts/build-all-in-one-zip.py` | 源码包说明及目录仍为 v27.0，临时夹具报 Stale source archive README for client baseline v28.1 | v27-source-archive |
| `docs/story-releases/registry.json` | 未检索到 v28.1 条目 | release-assets |

上述依赖由并行组更新后需要重新运行全量命令。测试使用临时目录和占位文件检验 ZIP 脚本。未生成 EXE 或 APK，未提交、推送或写入禁改目录。工作区开始时已有 v27.0 原稿删除、v28.1 原稿和派单等未跟踪内容。清单只列本次负责的路径。

## 命令实测

以下保留各命令结果、Vitest 文件统计和失败用例名，省略重复堆栈、随机运行标识和实验性 SQLite 提示。

### `npm.cmd run typecheck` · 退出码 0

```text
> xueluo-local-engine@0.2.0 typecheck
> tsc --noEmit
```

### `npm.cmd run test:contracts` · 退出码 0

```text
> xueluo-local-engine@0.2.0 test:contracts
> vitest run tests/contracts


 RUN  v3.2.6 E:/个人开发项目/跑团开发

 ✓ tests/contracts/fixtures.test.ts (5 tests) 15ms
 ✓ tests/contracts/public-boundary.test.ts (34 tests) 26ms

 Test Files  2 passed (2)
      Tests  39 passed (39)
   Start at  12:52:56
   Duration  1.09s (transform 551ms, setup 0ms, collect 1.21s, tests 40ms, environment 0ms, prepare 301ms)
```

### `npm.cmd run check:fixtures` · 退出码 0

```text
> xueluo-local-engine@0.2.0 check:fixtures
> node packages/contracts/scripts/generate-public-fixtures.mjs --check
```

### `npm.cmd test -- --maxWorkers=2 --minWorkers=1` · 退出码 1

```text
> xueluo-local-engine@0.2.0 test
> vitest run --maxWorkers=2 --minWorkers=1
RUN  v3.2.6 E:/个人开发项目/跑团开发
❯ tests/narrative/sync-from-script.test.ts (2 tests | 2 failed) 451ms
× validates the modular release recursively, retaining the single-book reader and comparing the actual opening 199ms
× rejects malformed manifests, missing modules, wrong-book anchors and broken internal links 251ms
❯ tests/narrative/v27-workbench-server.test.mjs (19 tests | 9 failed) 362ms
× keeps legacy manual and folder overrides single-book while partial contemporary overlays use v28.1 223ms
× round-trips same-name books without replacing an existing export or adding private material 4ms
× retains the heading for the next scene when the preceding scene is edited 2ms
× keeps the previous Web mount after bad imports and accepts both qualified 15.md paths 15ms
× rolls back a failed export and keeps the original draft and config 4ms
× requires the quoted narration that the engine reads in 详本/10.md 3ms
× requires the quoted narration that the engine reads in 后日谈/PE.md 2ms
× requires the quoted narration that the engine reads in 后日谈/二周目.md 3ms
× keeps the last heading on its own line when the source has no trailing newline 1ms
❯ tests/narrative/v27-source-archive.test.mjs (1 test | 1 failed) 102ms
× keeps both v28.1 source archives complete, private-data free and intact on a missing book 101ms
❯ tests/narrative/worldbook-platforms.test.mjs (7 tests | 1 failed) 323ms
× includes the official 04 in Electron resources and keeps the editor, export and engine in sync 10ms
❯ tests/narrative/v27-shared-books.test.mjs (9 tests | 1 failed) 15ms
× uses the release catalog until workbench status arrives and identifies single-volume overrides 4ms
❯ tests/narrative/v27-workbench-client.test.ts (14 tests | 9 failed) 49ms
× v28.1 workbench imports > retains both same-named volumes, accepts the manifest and skips non-writer files without reading them 8ms
× v28.1 workbench imports > requires an explicit target when a bare name is ambiguous and rejects duplicate or empty selections 20ms
× native story checks > rejects damaged manifests, a missing volume, invalid worldbook and missing anchors without overwriting drafts 0ms
× native story checks > surfaces a storage quota error instead of announcing a save 2ms
× v28.1 volume editing and diagnostics > opens every official book including volumes with only a top-level heading 1ms
× v28.1 volume editing and diagnostics > keeps adjacent anchors intact through section and director-note saves 0ms
× v28.1 volume editing and diagnostics > keeps the heading separate when editing a file without a trailing line break 0ms
× v28.1 volume editing and diagnostics > refuses stale writes when another save finishes while the book is being read 0ms
× v28.1 volume editing and diagnostics > exports one volume with an unambiguous portable name and never reads disallowed names 1ms
❯ tests/narrative/release-assets.test.ts (9 tests | 1 failed) 13ms
× accounts for every nested release file exactly once and matches the registered save fingerprint 8ms
✓ tests/scenarios/memory-order.test.ts (13 tests) 4317ms
✓ tests/storage/story-v20-migration.test.ts (37 tests) 5262ms
✓ tests/narrative/sources.test.ts (71 tests) 5019ms
✓ tests/storage/long-archive.test.ts (3 tests) 17370ms
✓ tests/scenarios/playtest-r20.test.ts (61 tests) 3982ms
✓ tests/scenarios/writer-workbench.test.ts (39 tests) 5130ms
✓ tests/scenarios/content-guard-output.test.ts (25 tests) 3900ms
✓ tests/scenarios/story-rules.test.ts (57 tests) 2816ms
✓ tests/scenarios/mansion-v24.test.ts (12 tests) 2476ms
✓ tests/scenarios/ending-fate.test.ts (30 tests) 2696ms
✓ tests/scenarios/semantic-recall.test.ts (3 tests) 2436ms
✓ tests/scenarios/model-proposal-repair.test.ts (49 tests) 2791ms
✓ tests/scenarios/host-continuity.test.ts (6 tests) 2836ms
✓ tests/narrative/perspective.test.ts (8 tests) 334ms
✓ tests/scenarios/recovery.test.ts (18 tests) 1449ms
✓ tests/narrative/evidence-recall.test.ts (26 tests) 1694ms
✓ tests/narrative/automatic-evidence.test.ts (58 tests | 1 skipped) 1125ms
✓ tests/narrative/g2-illustrations.test.ts (38 tests) 1401ms
✓ tests/scenarios/attempt-diagnostics.test.ts (4 tests) 986ms
✓ tests/scenarios/fast-forward.test.ts (24 tests) 891ms
✓ tests/scenarios/edit-fact.test.ts (12 tests) 899ms
✓ tests/scenarios/ending-evidence.test.ts (15 tests) 1006ms
✓ tests/scenarios/display-checkpoints.test.ts (4 tests) 663ms
✓ tests/narrative/providers.test.ts (146 tests) 958ms
✓ tests/scenarios/host-ending.test.ts (16 tests) 830ms
✓ tests/scenarios/calendar.test.ts (17 tests) 834ms
✓ tests/scenarios/review-history.test.ts (8 tests) 808ms
✓ tests/scenarios/beta-continuity.test.ts (10 tests) 831ms
✓ tests/scenarios/memory-compaction-v2.test.ts (1 test) 678ms
✓ tests/scenarios/content-guard-recovery.test.ts (6 tests) 780ms
✓ tests/scenarios/calendar-inquiry.test.ts (17 tests) 716ms
✓ tests/storage/host-replay.test.ts (10 tests) 753ms
✓ tests/narrative/semantic-recall.test.ts (5 tests) 644ms
✓ tests/narrative/dynamic-context.test.ts (35 tests | 1 skipped) 655ms
✓ tests/narrative/beta-context.test.ts (17 tests) 822ms
✓ tests/scenarios/dispatch-v2.test.ts (1 test) 635ms
✓ tests/scenarios/content-guard-romance.test.ts (7 tests) 456ms
✓ tests/scenarios/ooc-history-v2.test.ts (1 test) 438ms
✓ tests/scenarios/guardian-reply.test.ts (8 tests) 492ms
✓ tests/scenarios/revise-expression.test.ts (8 tests) 609ms
✓ tests/scenarios/qianhai-banquet.test.ts (14 tests) 456ms
✓ tests/scenarios/ordinary-action-time.test.ts (10 tests) 407ms
✓ tests/scenarios/banquet-wine.test.ts (12 tests) 369ms
✓ tests/scenarios/story-v22-8.test.ts (7 tests) 474ms
✓ tests/narrative/time-phased-prefix.test.ts (6 tests) 410ms
✓ tests/narrative/player-agency.test.ts (4 tests) 339ms
✓ tests/narrative/context-review.test.ts (11 tests) 487ms
✓ tests/scenarios/banquet-ice.test.ts (7 tests) 379ms
✓ tests/scenarios/model-format-recovery.test.ts (4 tests) 525ms
✓ tests/scenarios/player-maps.test.ts (2 tests) 257ms
✓ tests/narrative/manifest-packs.test.ts (13 tests) 375ms
✓ tests/narrative/host-protocol.test.ts (22 tests) 300ms
✓ tests/narrative/onset-v27.test.ts (15 tests) 470ms
✓ tests/narrative/memory-compaction.test.ts (40 tests) 237ms
✓ tests/scenarios/content-guard-input.test.ts (4 tests) 141ms
✓ tests/storage/manage-campaigns.test.ts (2 tests) 128ms
✓ tests/storage/model-settings-recovery.test.ts (7 tests) 321ms
✓ tests/storage/sleep-closure.test.ts (1 test) 166ms
✓ tests/narrative/v2-events.test.ts (56 tests) 158ms
✓ tests/narrative/provider-response-events.test.ts (12 tests) 140ms
✓ tests/narrative/record-sources.test.ts (12 tests) 166ms
✓ tests/narrative/manual-tracking.test.ts (51 tests) 149ms
✓ tests/narrative/continuity-review.test.ts (40 tests) 115ms
✓ tests/narrative/client-todo-097.test.ts (27 tests) 106ms
✓ tests/narrative/calendar-preset.test.ts (11 tests) 120ms
✓ tests/storage/legacy-display-snapshot.test.ts (1 test) 109ms
✓ tests/narrative/story-stage.test.ts (181 tests) 94ms
✓ tests/narrative/witness-scope.test.ts (74 tests) 48ms
✓ tests/storage/story-repository.test.ts (3 tests) 331ms
✓ tests/narrative/recent-history.test.ts (7 tests) 51ms
✓ tests/storage/real-sqlite.test.ts (3 tests) 129ms
✓ tests/narrative/writer.test.ts (33 tests) 35ms
✓ tests/narrative/fact-validity.test.ts (18 tests) 32ms
✓ tests/rules/semantic-movement.test.ts (34 tests) 33ms
✓ tests/narrative/player-echo.test.ts (8 tests) 25ms
✓ tests/contracts/public-boundary.test.ts (34 tests) 29ms
✓ tests/rules/pending-question.test.ts (22 tests) 22ms
✓ tests/rules/host-contact.test.ts (16 tests) 19ms
✓ tests/rules/mansion-v24.test.ts (33 tests) 20ms
✓ tests/narrative/inventory-identity.test.ts (9 tests) 20ms
✓ tests/narrative/event-review.test.ts (16 tests) 20ms
✓ tests/narrative/item-format.test.ts (5 tests) 24ms
✓ tests/rules/calendar.test.ts (27 tests) 22ms
✓ tests/narrative/writer-format-feedback.test.ts (35 tests) 17ms
✓ tests/scenarios/traditional-time.test.mjs (2 tests) 17ms
✓ tests/contracts/fixtures.test.ts (5 tests) 9ms
✓ tests/narrative/model-output.test.ts (57 tests) 15ms
✓ tests/narrative/event-choices.test.ts (10 tests) 12ms
✓ tests/narrative/review-sources.test.ts (5 tests) 12ms
✓ tests/narrative/extraction-check.test.ts (8 tests) 11ms
✓ tests/narrative/content-guard.test.ts (59 tests) 7ms
✓ tests/narrative/departure-evidence.test.ts (16 tests) 6ms
✓ tests/narrative/private-journal.test.ts (6 tests) 6ms
✓ tests/rules/fate-roll.test.ts (37 tests) 4ms
✓ tests/narrative/host-voice.test.ts (2 tests) 5ms
✓ tests/scenarios/beta-composer.test.mjs (4 tests) 2ms
Test Files  7 failed | 97 passed | 9 skipped (113)
Tests  24 failed | 2125 passed | 15 skipped (2164)
Start at  12:52:58
Duration  64.83s (transform 1.70s, setup 0ms, collect 16.56s, tests 93.80s, environment 12ms, prepare 6.88s)
```

### `git diff --check` · 退出码 0

```text
未报告空白错误。Git 提示工作区 LF 将转换为 CRLF。
```

## 本次文件清单

- `docs/handoff/CODEX_V28_1_STORY_UPGRADE_VERIFICATION.md`
- `packages/contracts/README.md`
- `packages/contracts/src/fixtures/internal.json`
- `packages/contracts/src/fixtures/public.json`
- `packages/contracts/src/internal.ts`
- `packages/contracts/src/public.ts`
- `packages/engine/README.md`
- `packages/engine/migrations/015-story-v28-1.ts`
- `packages/engine/src/domain/narrative.ts`
- `packages/engine/src/domain/presentation.ts`
- `packages/engine/src/domain/scene-illustrations.ts`
- `packages/engine/src/narrative/index.ts`
- `packages/engine/src/narrative/prompt-instructions.ts`
- `packages/engine/src/narrative/writer.ts`
- `packages/engine/src/retrieval/index.ts`
- `packages/engine/src/retrieval/load-manifest.ts`
- `packages/engine/src/retrieval/manifest.ts`
- `packages/engine/src/storage/index.ts`
- `tests/contracts/public-boundary.test.ts`
- `tests/narrative/event-review.test.ts`
- `tests/narrative/g2-illustrations.test.ts`
- `tests/narrative/manifest-packs.test.ts`
- `tests/narrative/release-assets.test.ts`
- `tests/narrative/sources.test.ts`
- `tests/narrative/sync-from-script.test.ts`
- `tests/narrative/v27-shared-books.test.mjs`
- `tests/narrative/v27-source-archive.test.mjs`
- `tests/narrative/v27-workbench-client.test.ts`
- `tests/narrative/v27-workbench-server.test.mjs`
- `tests/narrative/worldbook-platforms.test.mjs`
- `tests/rules/fate-roll.test.ts`
- `tests/scenarios/banquet-ice.test.ts`
- `tests/scenarios/ending-fate.test.ts`
- `tests/scenarios/story-v27.live.test.ts`
- `tests/storage/sleep-closure.test.ts`
- `tests/storage/story-v20-migration.test.ts`
