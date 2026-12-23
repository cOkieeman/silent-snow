# 《哀鸿·雪落无声》v28.2 剧本接入验收

运行时 manifest SHA-256 为 `051c8e1242fd555b086e63e8f863dcff4f55715b43560df151074cfbce7a7211`。

按 sourceInventory 顺序对每项取 [path, size, sha256]，使用 JSON.stringify 序列化后取 UTF-8 SHA-256。完整原稿 54 项，运行时清单含 32 份文本与 15 张 PNG。另有 03、04、装载.py 和 4 份王府图资源单独逐项核验。与旧版相比，运行清单中 10 份文本及 CG/04 发生变化，新增 CG/13–15，清单外 03 和装载.py 的登记也已更新。

## 五项结果

1. 公开版本切至 v28.2，历史版本增加 v28.1。编号和整局曝光上限均扩至 15。内部新增 secret_chess_game、embrace_on_ice、sickbed_visit，原枚举保留。更新内部夹具后执行 `node packages/contracts/scripts/generate-public-fixtures.mjs`。公开快照拒绝 observed、view、evidence、cg_conditions、ice_rescue 等私有字段。
2. SQLite 016 保留 rowid、分支、正文和曝光，更新活动档及成功操作回执。由 HEAD 旧清单 44 项独立复算 v28.1 指纹为 `3cf72a6e06b1da7e4eb22fb7441a18b77095007bbab235ccaf1df16f54662b71`。迁移套件 40 项通过，覆盖 12 个旧版本的数据库、加密包和错误指纹拒绝。
3. 47 项原稿逐字节核对，核验 ruleSources 的路径与标题或锚点，增加详本/16.md#sick-reunion。装载版本 28.2，28 阶段 × 6 结局与原稿 Python 选择器的 168 种组合一致，按需 CG 为 01–15。
4. CG04 改为 1344×896。CG11 登台停顿只给文字，亲见曲终下台后展示。CG13 允许隔窗听棋，保持知宥原有视角。CG14 仅十五夜前海当面联手救援相拥，追兵坠湖排除。CG15 十六日起随住处当面探病。核对提取、投影与可见性链路，非当面时提取器仍保留合法 CG 供领域层终审，无需放开 offstage。
5. 新增可见性、时地、曝光回执、跨版本存档与过湖测试。崴脚与冰缝两次停顿由主持指令引导，免掷由领域校验约束。答后救援校验难度、加值、收骰与相拥，成立时自动补 CG14。停顿顺序依赖主持遵循指令，未新增持久化阶段字段。CG 场景语义仍依赖模型提议和部分中文措辞校验。未接外部模型实玩。

## 根目录实测

```text
npm.cmd run typecheck
tsc --noEmit
exit 0

npm.cmd run test:contracts
Test Files  2 passed (2)
Tests  39 passed (39)
exit 0

npm.cmd run check:fixtures
node packages/contracts/scripts/generate-public-fixtures.mjs --check
exit 0

npm.cmd test -- --maxWorkers=2 --minWorkers=1
Test Files  1 failed | 104 passed | 9 skipped (114)
Tests  1 failed | 2174 passed | 15 skipped (2190)
Duration  60.80s
exit 1

git diff --check
exit 0
```

**验收未全绿。** 唯一失败为 `tests/narrative/release-assets.test.ts:32`。原稿文件清单比对通过，但 `docs/story-releases/registry.json` 按当前版本筛选返回空数组。该文件由并行文档组维护，本次未改动，也未跳过登记断言。待登记后须重跑全量测试。以下为该断言所需字段。

```json
{
  "version": "v28.2",
  "base_version": "v28.1",
  "directory": "哀鸿·雪落无声_v28.2",
  "file_count": 54,
  "manifest_sha256": "051c8e1242fd555b086e63e8f863dcff4f55715b43560df151074cfbce7a7211"
}
```

## 变更文件

客户端版本按派单保持 0.9.7。本次未修改前端、根目录脚本、原稿、本地数据、发布目录、README.md 或 AGENTS.md。两包 README 仍有旧版说明。未提交、推送或执行打包命令。

- `docs/handoff/CODEX_V28_2_STORY_UPGRADE_VERIFICATION.md`
- `packages/contracts/src/fixtures/internal.json`
- `packages/contracts/src/fixtures/public.json`
- `packages/contracts/src/internal.ts`
- `packages/contracts/src/public.ts`
- `packages/engine/migrations/016-story-v28-2.ts`
- `packages/engine/src/domain/banquet-wine.ts`
- `packages/engine/src/domain/narrative.ts`
- `packages/engine/src/domain/presentation.ts`
- `packages/engine/src/domain/scene-illustrations.ts`
- `packages/engine/src/narrative/prompt-instructions.ts`
- `packages/engine/src/narrative/retry-feedback.ts`
- `packages/engine/src/narrative/writer.ts`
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
- `tests/scenarios/story-v27.live.test.ts`
- `tests/storage/sleep-closure.test.ts`
- `tests/storage/story-v20-migration.test.ts`
- `tests/support/dynamic-replay.ts`
- `tests/support/game.ts`
