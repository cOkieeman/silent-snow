# Codex 收口派单：对齐编剧《v27.0 → v28.1 改动说明》的两项精准收紧

## 0. 背景与目录红线
- 编剧正式交付文档 `docs/story-releases/v28.1/changelog.md` 已归档。逐项对照后，12 张 CG、27 岁开场、HE/无名二周目提醒、迁移 015 均已对齐，唯余**两处后端收紧点**需补齐，使其 100% 契合编剧正式规范。
- 严禁修改 `frontend/`、`scripts/`、`docs/story-releases/`、`哀鸿·雪落无声_v28.1/`、`.local-data/`、`frontend/release/`。仅修改 `packages/contracts/`、`packages/engine/`、`tests/`。
- 禁止 `git commit` / `git push` / 打包 exe 或 apk。

---

## 任务 1：`difficulty_dc` 普通判定上限收紧为 20（保留旧档读取兼容）
依据改动说明第 21 行与第三节：
> 「普通判定的难度上限改为 20，难度 20 仍可掷，原骰 1 和 20 都按总点数结算。保留旧档读取能力。」
> 「真拉着翩翩往外冲：两人共掷一次体术 d20，固定难度 20，体术专长 +2。裸掷 19 败、20 成，体术专长原骰 17 败、18 成。」

### 修改要求
1. **`packages/contracts/src/internal.ts`**（`DecisionProposalSchema`）：
   - 将新提议的 `difficulty_dc` 上限从 `.max(22)` 收紧为 `.max(20)`（即 `z.number().int().min(2).max(20)`）。
2. **`packages/contracts/src/public.ts`**（`PendingDecisionSchema`）：
   - **保留** `.max(22)`（确保历史旧档中已存的 DC 21/22 仍可正常反序列化与回放！）。
3. **`packages/engine/src/narrative/prompt-instructions.ts`**（L37 附近）：
   - 将 `difficulty_dc（2–22 整数）` 改为 `difficulty_dc（2–20 整数）`。
4. **测试补齐**：
   - 验证新提议 `difficulty_dc: 20` 合法、`difficulty_dc: 21` 被拒绝；
   - 验证 `lockRoll()` 对 DC 20 裸掷 19 败 / 20 成，带专长 +2 时原骰 17 败 / 18 成，以及原骰 1 在低难度下若总点数达标仍按总点数结算、原骰 20 在总点数达标时成功；
   - 验证旧档含 DC 21/22 的 `PendingDecisionSchema` 仍可正常读取；
   - 如契约夹具受影响，运行 `node packages/contracts/scripts/generate-public-fixtures.mjs` 保证 `check:fixtures` 通过。

---

## 任务 2：收紧 `sceneGuidance` 与 `validateIceRescue` 的三险提示与门控
依据改动说明第 21 行与第三节：
> 「收紧三险提示，不能只凭人在前海或十五日两人当面就提示救援。」
> 「突围后选冰面：一名追兵坠湖，其余止步。两人免骰上岸，不演三险，不填 `ice_rescue`。」
> 「宴酒联手事成，席间会合，从台后相扶过湖：只有这条路线演三险。」

### 修改要求
1. **`packages/engine/src/narrative/writer.ts`**（`sceneGuidance`，L189–199 附近）：
   - 不再仅凭 `state.location === "qianhai_shore" || state.location === "qianhai_banquet" || (state.visibility === "face_to_face" && month === 2 && day === 15)` 就下发整段冰窟三险提示！
   - 将三险完整提示收紧到**确属宴酒联手路线且在十五夜/十六晨前海阶段**（例如：已具备宴酒联手状态——如 `state.banquet_wine` 已有实质联手进度或 `joint_deaths` 或 `state.host?.relationship` 已进入联手合作、且非行刺突围失败 `confrontation?.approach === "direct" && !confrontation.succeeded`、且处于前海 `qianhai_shore`/`qianhai_banquet` 阶段）；
   - 对非联手线但在前海/突围场景时，**不要**注入三险加值/落水救援指令（最多在确实涉及前海突围时保留简短禁填提示，避免诱导模型在普通观舞或突围逃亡时错演三险）。
2. **`packages/engine/src/domain/narrative.ts`**（`validateIceRescue`，L346–389 附近）：
   - 同步收紧 `Ice rescue skipped before landing` 拦截条件，避免在非宴酒联手路线（例如单人/双人普通突围走冰面或未联手普通走冰面）上岸时误报 `Ice rescue skipped before landing`；
   - 同时保留：真正的宴酒联手双人过湖未演三险直接上岸仍被拦截、已演三险漏写 `ice_rescue: true` 仍被拦截、突围追兵坠湖写 `ice_rescue: true` 仍被拦截。
3. **`packages/engine/src/retrieval/manifest.ts`**（可选顺查）：
   - 核查编剧新增的 5 个锚点（`常驻/4_春杏捎话.md#medicine-visit`、`#next-meeting`，`详本/15.md#banquet-breakout`，`详本/16.md#butterfly-night`，`01_人物.md#ref-butterfly`）在测试中均可被索引命中。
4. **测试补齐**：
   - 验证普通十五日白天两人当面（非宴酒联手）**不会**在 prompt 中注入三险救援提示；
   - 验证前海行刺突围（非宴酒联手）走冰面免骰上岸**不会**被 `validateIceRescue` 误报 `Ice rescue skipped before landing`，且误填 `ice_rescue: true` 仍会被拦；
   - 验证宴酒联手事成双人过湖正常触发三险提示、正常演完（20 / 23 两种合计）通过、跳过三险直接上岸仍被拦截。

---

## 验收要求
完成后运行以下 5 项并全部通过：
1. `npm.cmd run typecheck`
2. `npm.cmd run test:contracts`
3. `npm.cmd run check:fixtures`
4. `npm.cmd test -- --maxWorkers=2 --minWorkers=1`
5. `git diff --check`
