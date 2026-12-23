# Codex 派单：接入《哀鸿·雪落无声》v28.2 剧本基线、15 张 CG 契约与联手过湖细化

## 0. 背景与目录红线
- 只读原稿 `哀鸿·雪落无声_v28.2/`（共 54 个文件，来自 `哀鸿·雪落无声_v28.2.zip`，SHA-256 `a75fdc3c1a91dcc770f86d15826e3af11308826c097ac5f848212adc404ec266`）已落地至仓库根目录，旧目录 `哀鸿·雪落无声_v28.1/` 已移除（仍保留于 Git 历史）。
- **严禁跨组抢写**：前端组正并行更新 `frontend/`、`scripts/`、`docs/story-releases/`、`AGENTS.md` 与 `README.md`。你**严禁修改 `frontend/`、`scripts/`、`哀鸿·雪落无声_v28.2/`、`.local-data/`、`frontend/release/`、`README.md`、`AGENTS.md`** 下任何文件。你仅修改 `packages/contracts/`、`packages/engine/`、`tests/`，并在完成后输出验收报告 `docs/handoff/CODEX_V28_2_STORY_UPGRADE_VERIFICATION.md`（报告中须附 `v28.2` 运行时 manifest SHA-256 指纹供文档归档）。
- **严禁修改只读原稿**：`哀鸿·雪落无声_v28.2/` 绝对只读。
- **禁止 `git commit` / `git push` / 打包 exe 或 apk**。
- **客户端版本号保持 `0.9.7` 不变**，仅升级剧本基线 `v28.1` → `v28.2`。

---

## 任务 1：`packages/contracts/` 升级至 `v28.2` 并扩展 15 张 CG 契约
1. `packages/contracts/src/public.ts`：
   - 将 `STORY_VERSION` 升级为 `"v28.2"`。
   - 检查公开边界校验与文档注释（如 `packages/contracts/README.md`），确认新增 `cg_13`–`cg_15` 不违反任何公开投影规则。
2. `packages/contracts/src/internal.ts`：
   - 将 `PresentationSuggestionSchema` 的 `kind` 枚举扩展至 `"cg13" | "cg14" | "cg15"`（共 `cg01`–`cg15`）。
   - 为 `cg13`、`cg14`、`cg15` 扩展清晰且向后兼容的 `observed` 枚举值（不删除或破坏已有 `cg01`–`cg12` 枚举值）。
3. 重新生成公开与内部夹具（运行 `node packages/contracts/scripts/generate-public-fixtures.mjs`），确保 `npm.cmd run check:fixtures` 与 `npm.cmd run test:contracts` 全绿。

---

## 任务 2：`packages/engine/migrations/` 新增迁移 `016-story-v28-2.ts`
1. 参照 `packages/engine/migrations/015-story-v28-1.ts` 新增 `016-story-v28-2.ts` 并注册到迁移序列，将 `xl_campaigns`、`xl_operations` 中的 `story_version` 平滑升级为 `'v28.2'`（保留 rowid、历史正文、既有 CG 曝光与分支状态）。
2. 在 `packages/engine/src/retrieval/manifest.ts` 的 `legacyStoryReleases` 中保留 `v19.0`–`v27.0` 并新增：
   `"v28.1": "3cf72a6e06b1da7e4eb22fb7441a18b77095007bbab235ccaf1df16f54662b71"`，
   确保所有历史存档（含 `v28.1`）与加密存档包均可无损迁移与导入至 `v28.2`。

---

## 任务 3：`packages/engine/src/retrieval/` 接入 `v28.2` 清单与规则锚点
1. `packages/engine/src/retrieval/manifest.ts`：
   - 按 `哀鸿·雪落无声_v28.2/` 实际文件逐项更新 `sourceInventory`（从 44 份扩至 47 份：新增 `CG/13.png`、`CG/14.png`、`CG/15.png`，并更新全部变动文件含 `CG/04.png` 与 12 份文本/JSON/PY 的精确 `size` 与 `sha256`）。
   - 核对 `ruleSources` 中所有 `path`、`anchor`、`title` 在 `哀鸿·雪落无声_v28.2/` 下均可命中（检查新增锚点如 `详本/16.md#sick-reunion` 等如有引用请对齐）。
2. `packages/engine/src/retrieval/load-manifest.ts` / `index.ts` & `packages/engine/README.md`：
   - 确认 `索引/装载.json` 的 `"version": "28.2"`、28 组 `stages`、6 组 `endings` 与 `on_demand`（含 `CG/01.png`–`CG/15.png`）解析与校验全部通过。

---

## 任务 4：`packages/engine/src/domain/scene-illustrations.ts` 与联手过湖规则对齐 `v28.2`
请严格依据 `哀鸿·雪落无声_v28.2/常驻/7_存档与插图.md`、`03_编剧补充规则.md`、`详本/赴宴前.md`、`详本/14.md`、`详本/15.md`、`详本/16.md` 更新 CG 规则与过湖引导：

1. **更新已有 CG 条目**：
   - `cg04`：实测尺寸已变更为 **`1344×896`**（原 `1672×941`），文案微调为「知宥借乔装合情入府，在王府院里遇见翩翩」。
   - `cg11`（`1024×1024`）：触发时机按 `v28.2` 调整为 **「十五夜知宥亲见翩翩献舞，隔湖也算。登台只给文字；曲终，见她走下木台，当轮末尾展示。只见登台、只听见乐声或中途离开都不出图。」**
2. **新增 3 张 CG 规则与门控**：
   - `cg13`（实测 **`1344×896`**，下棋 / 隔窗听棋）：
     - 原稿条件（`详本/赴宴前.md` + `常驻/7_存档与插图.md`）：二月十三至十五赴宴前，知宥瞒着翩翩潜入主府（`prince_residence`），GM 安排她在下棋，写到这局棋、她还不知道他来了，第一次停给玩家时展示。**重要：若只隔窗听棋，画面给玩家看，知宥仍只知眼前人影和落子声、说话声**。
     - 门控：`month === 2 && day >= 13 && day <= 15`，且十五日 `minute_of_day < 18 * 60`，`location === "prince_residence"`；**允许 `face_to_face`、`behind_wall`、`unknown_voice`（仅 `offstage` 拦截，与 `cg08` 类似的可见性宽放！）**。
   - `cg14`（实测 **`1344×896`**，联手过湖冰上相拥）：
     - 原稿条件（`详本/15.md` + `03_编剧补充规则.md`）：**仅宴酒联手事成、席间会合后从台后相扶过湖**；翩翩已把知宥拉上冰，俯身紧紧抱住他，写完这一抱当轮末尾展示。**追兵坠湖不填 `ice_rescue`，不出 `CG/14`！**
     - 门控：二月十五夜（`month === 2 && day === 15 && minute_of_day >= 18 * 60`），位置在湖面/前海（`qianhai_shore` / `qianhai_banquet`），且满足联手过湖前提（`isJointIceCrossing(state)` 或 `ice_rescue` 已成立）；可见性须非 `behind_wall` / `unknown_voice` / `offstage`（须当面在冰上相拥）。
   - `cg15`（实测 **`960×1200`**，二月十六起探病见卧榻翩翩）：
     - 原稿条件（`详本/16.md`）：二月十六日起（`month > 2 || (month === 2 && day >= 16)`），知宥前去探病，亲眼见到卧在病榻上的翩翩，随她实际住处。**只听说她病了、托人问候或隔墙听见声音都不出图**。
     - 门控：须 `month > 2 || (month === 2 && day >= 16)`，且可见性仅允许 `face_to_face`（拦截 `behind_wall`、`unknown_voice`、`offstage`）。
3. **同步检查 `packages/engine/src/domain/banquet-wine.ts`、`domain/narrative.ts`、`narrative/prompt-instructions.ts`、`narrative/writer.ts`、`narrative/index.ts`、`runtime/projection.ts`、`narrative/proposal-extractor.ts`**：
   - 将联手过湖（`#banquet-ice`）的场景引导与硬指令对齐 `v28.2`：
     - 落水前固定停两次、全程免掷：**一、湖心翩翩崴脚停给知宥想办法；二、离岸前冰缝骤开问跳不跳再停；三、答后无论怎么选都顺着他的动作写到落水，同轮一气演完「难度二十」救援与收骰，停在冰上相拥，末尾附 `CG/14` 并记 `ice_rescue: true`**。
     - 同步确保追兵坠湖（突围走冰面）既不写 `ice_rescue: true` 也不允许出 `CG/14`。
   - 检查 `narrative/index.ts` 中任何按 `cgId` 判断 `allowsOffstageIllustration` 或 `behind_wall` 宽放的地方，确保 `cg13`（隔窗听棋）和 `cg14` / `cg15` 链路完全一致无冲突。

---

## 任务 5：`tests/` 全面升级并补齐 `v28.2` 与 15 张 CG 回归测试
1. 更新所有指向 `哀鸿·雪落无声_v28.1` / `v28.1` 的测试（含 `sources.test.ts`、`manifest-packs.test.ts`、`release-assets.test.ts`、`sync-from-script.test.ts`、`v27-shared-books.test.mjs`、`v27-source-archive.test.mjs`、`v27-workbench-client.test.ts`、`v27-workbench-server.test.mjs`、`public-boundary.test.ts` 等），使其基于现役 `哀鸿·雪落无声_v28.2` 全绿。
2. 在 `tests/storage/story-v20-migration.test.ts` 新增 `v28.1` → `v28.2` 的 SQLite 迁移与加密存档导入验证，并保留 `v19.0`–`v27.0` 历史升级验证全部通过。
3. 在 `tests/narrative/g2-illustrations.test.ts` 与 `tests/scenarios/banquet-ice.test.ts` 补齐：
   - `cg04` 新尺寸 `1344×896` 验证；
   - `cg11` 曲终下台描述与触发验证；
   - `cg13`（十三至十五赴宴前主府下棋，含 `behind_wall` / `unknown_voice` 隔窗听棋放行、`offstage` 与非主府/超时拦截）；
   - `cg14`（仅联手过湖冰上相拥放行；非联手线/突围追兵坠湖/隔墙/非十五夜均拦截）；
   - `cg15`（二月十六起 `face_to_face` 探病放行；二月十五及之前、隔墙/听闻/`offstage` 均拦截）；
   - 公开边界负向测试（确保无任何新增 CG 触发条件泄漏到 `PlayerSnapshot`）。

---

## 验收与交付要求
完成后在仓库根目录运行并全部通过：
1. `npm.cmd run typecheck`
2. `npm.cmd run test:contracts`
3. `npm.cmd run check:fixtures`
4. `npm.cmd test -- --maxWorkers=2 --minWorkers=1`
5. `git diff --check`

将改动文件清单、`v28.2` 运行时 manifest SHA-256 指纹及实测命令输出写入 `docs/handoff/CODEX_V28_2_STORY_UPGRADE_VERIFICATION.md`。
