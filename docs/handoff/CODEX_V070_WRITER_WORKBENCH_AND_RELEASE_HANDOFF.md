# Codex 派单：`v0.7.0` 编剧工作台引擎侧能力 + 正式打包

日期：2026-12-05
基线提交：`f5b2892`（`v0.6.0`）+ 前端已完成 `v0.7.0` UI/UX/Motion/演出调度器/音频重构/Radix 弹窗/编剧工作台前端与宿主热装载
目标版本：`v0.7.0`

> **省额度硬要求**：本单**完全不需要调用任何付费线上大模型 API**！全部验收通过离线确定性单测 + 静态检查 + 双端打包完成。
> **协同边界（`AGENTS.md`）**：
> - 引擎与测试改动严格落在 `packages/engine/`、`packages/contracts/`（如需）、`tests/`；
> - `哀鸿·雪落无声_v20.0/` 与 `哀鸿·雪落无声_v19.0/` **严禁修改、重命名或写入任何副产物**；
> - 前端侧 `frontend/` 已由前端组完成并对接好 RPC 契约（见下方精确签名）；打包阶段按用户授权仅执行构建/打包命令（不改动 `frontend/src/` 业务逻辑）。
> - **零密钥泄漏红线**：严禁打印、提交或打入公共 zip 任何 `.env.builtin.local`、`builtin-model.local.json`、`.android-release/`、`*.jks`、`keystore.properties`。

---

## 一、前端已就绪的升级与契约对接清单（只读背景）

前端组已在 `frontend/` 完成并验证通过（`check:public-boundary` 0 泄漏、`typecheck` 0 错误、`vite build` 通过）：
1. **UI/UX/动效/演出/音频 `v0.7.0` 升级**：
   - 修复 `audioEngine.ts` 换曲叠音 Bug（每条音轨独立 `TrackHandle` 与 `fadeTimer`、`requestSeq` 取消过期 play Promise、分声道音量与退后台回收）；
   - 修复 `StoryBlockRow.tsx` 点击补全后 RAF 倒退 Bug，实现同回合多段顺序逐字显文与 `IntersectionObserver` 真实阅读信号；
   - 新增 `PresentationDirector`（`frontend/src/presentation/director.ts`），CG 等待对应段落显文且进入阅读区后再展卷，确认真正可见后再提交幂等曝光回执，切分支立即取消旧演出；
   - 引入 `motion/react` + `@radix-ui/react-dialog` / `@radix-ui/react-alert-dialog`，统一三态动效偏好（跟随系统 / 标准 / 减弱），升级 `CharacterStage`、`CgCurtain`、`StatusDrawer`、`MobileShell` 抽屉与确认弹窗；
   - 按 `block_id` 稳定锚定阅读位置，抽取 `composerRules.ts` 统一 PC/PE 输入规则。
2. **编剧工作台宿主侧热装载（已完成）**：
   - 新增 `frontend/server/storyOverrideLoader.mjs`，在官方只读 `v20.0` 之上实现非破坏式热覆盖（支持 PC 选目录、全平台导入 `.md`、一键热重载、一键恢复官方基线 + 0.1s 章节锚点与截断体检）；
   - 已接入 `frontend/electron/main.mjs`、`frontend/server/localEnginePlugin.ts`、`frontend/src/platform/androidNativeHost.ts`；
   - `ALLOWED_RPC_METHODS` 与 `frontend/src/api/localEngineAdapter.ts` 已放行并调用下方 3 个新增开发态方法。

---

## 二、Codex 需要实现的 4 项引擎能力（`packages/engine/` + `tests/`）

### 任务 1：扩充 11 个全剧「编剧剧情节点」预设（`createCheckpointCampaign`）

文件：`packages/engine/src/runtime/development-checkpoints.ts`

在保留原有 `"S02" | "S03" | "S03_known_voice"` **完全不变**的前提下，将 `DevelopmentCheckpointId` 扩展并支持以下 11 个编剧节点 ID（与 `frontend/src/contracts/public.ts` 精确一致）：

| ID | 农历时日与时段 | 地点 (`location` / `location_label`) | `visibility` / `identity_known` | 关键 `WorldState` 与 `calendar` 预设 |
|---|---|---|---|---|
| `W01_FIRST_NIGHT` | 顺治六年二月初十 · 夜 | `observation_ward` / 痘神庙东偏院观察院（或客栈） | `offstage` / `false` | `first_entry: observation_transfer`，未初眠（`player_first_sleep` 未置），测初夜梦醒与旧忆回笼 |
| `W02_POX_TEMPLE_DAY11` | 顺治六年二月十一 · 上午 | `pox_temple` / 痘神庙大殿 | `offstage` / `false` | `player_first_sleep` 已成立，未相认，在痘神庙殿外刚步入，测 `5.3a` 与 `CG02/CG03` |
| `W03_POX_TEMPLE_DAY12_TALK` | 顺治六年二月十二 · 午后 | `pox_temple` / 痘神庙墙边 | `face_to_face` / `true` | `player_first_sleep` + `recognized_pianpian` 已成立，`relationships: "offered"`，测 `R1/R2` 与行动前谈同行 `R3/R4.1/R6` |
| `W04_HUODE_OLD_LIN` | 顺治六年二月十三 · 上午 | `huode_temple` / 火德观 | `offstage` / `true` | `player_first_sleep` + `recognized_pianpian` 已成立，身处火德观法事，测老林头与 `5.5` |
| `W05_CITY_SHOP_INVESTIGATION` | 顺治六年二月十四 · 午后 | `clothing_shop` / 衣饰铺 | `offstage` / `true` | `player_first_sleep` + `recognized_pianpian` 已成立，测 `5.4 / 5.6` 街面调查线 |
| `W06_DAY15_BANQUET` | 顺治六年二月十五 · 傍晚 | `prince_residence_grooming` / 王府梳妆室 | `face_to_face` / `true` | `player_first_sleep` + `recognized_pianpian` 已成立，时间落在 18:00 前后（`minute_of_day: 1100`），测 `5.8` 十五夜宴与 `CG05` |
| `W07_COURTYARD_DAILY` | 顺治六年三月十二 · 午后 | `courtyard` / 偏院门边 | `face_to_face` / `true` | 已相认、`relationships: "considering"`、`cg06_doorway: true`、多铎尚未起病，测偏院日常与 `R4.2` |
| `W08_COURTYARD_WALL_SACHET` | 顺治六年三月十三 · 傍晚 | `courtyard_outer_wall` / 偏院外墙 | `behind_wall` / `true` | 已相认、`wall.discovered_at` 已置、`relationships: "considering"`，测墙缝传话与 `5.11` 香囊 |
| `W09_INQUIRY_TIGHTENED` | 顺治六年三月十九 · 午后 | `courtyard_outer_wall` / 偏院外墙 | `behind_wall` / `true` | `doduo_onset` + `inquiry`（original）+ `inquiry_order_received` + `courtyard_guard_tightened` 已成立，测 `R4.3/R4.4` 与信息隔离 |
| `W10_DEPARTURE_FERRY_FATE` | 顺治六年三月廿三 · 清晨 | `outside_beijing` / 北京城外渡口 | `face_to_face` / `true` | `ending: { left_estate: true, health: "ill_at_risk", phase: "playing", ... }`、`relationships: "agreed"`，测 `5.10` 与 `2.5` 命运骰 |
| `W11_RECONCILIATION` | 顺治六年四月初二 · 上午 | `outside_beijing` / 江南水岸客舍 | `face_to_face` / `true` | `ending: { left_estate: true, departed_via: "boat", together: true, health: "survived", outcome: "HE", phase: "reconciliation", ... }`，测 `ref-reconcile` 与 `7.4` 收束 |

> 注意：每个节点的 `opening` 文本只能写**方知宥在该时刻已知的公开前情**，绝不可写入主持私记、未来事件或秘密条件；`state` 须通过现有 `WorldStateSchema` 校验且可正常继续 `submitCommand`。

### 任务 2：自由配态空降接口（`createCustomCheckpointCampaign`）

在 `DevelopmentGameRuntime`（`packages/engine/src/runtime/development-checkpoints.ts` & `packages/engine/src/runtime/index.ts`）新增方法：

```ts
createCustomCheckpointCampaign(spec: WriterSandboxSpec): Promise<PlayerSnapshot>;
```

入参字段与前端 `frontend/src/contracts/public.ts` 完全对齐：
```ts
{
  title?: string;
  month: number;           // 2..4
  day: number;             // 1..30
  time_of_day: string;     // 如 "清晨" | "上午" | "午后" | "傍晚" | "夜"
  location: WorldState["location"];
  location_label: string;
  visibility: "offstage" | "face_to_face" | "behind_wall" | "unknown_voice";
  identity_known: boolean;
  relationships: "none" | "offered" | "considering" | "agreed" | "permitted" | "completed";
  milestones?: {
    player_first_sleep?: boolean;
    recognized_pianpian?: boolean;
    wall_discovered?: boolean;
    doduo_onset?: boolean;
    courtyard_tightened?: boolean;
    left_estate?: boolean;
  };
  opening_premise: string;
}
```

要求：
1. 使用 Zod 严格校验入参，非法地点/越界日期抛出 `GameRuntimeError(failure("INVALID_INPUT"))`；
2. 强制守卫可见性边界：当 `visibility === "unknown_voice"` 时强制 `identity_known = false`、`cg06_doorway = false`；当 `visibility !== "face_to_face"` 时不置 `cg06_doorway = true`；
3. 根据 `month`、`day`、`time_of_day` 正确初始化 `calendar.clock` 和农历标题（如 `顺治六年二月十二`），根据 `milestones` 填充对应 `calendar.milestones` / `wall` / `ending`；
4. 生成一条独立隔离的 SQLite 存档并返回标准公开 `PlayerSnapshot`（可直接开玩、回溯、导出）。

### 任务 3：支持可选的 `03_编剧补充规则.md`（存在则加载，缺失则静默跳过）

文件：`packages/engine/src/retrieval/index.ts` & `packages/engine/src/narrative/index.ts`
1. 在 `createStoryIndex(loader)` 新增 `async supplementRules(): Promise<string | null>`：
   - 尝试 `loader.readText("03_编剧补充规则.md")`，若抛出错误或内容为空白则返回 `null`（**绝不影响官方只读 `v20.0` 目录和 `verifySourceFiles()`**）。
2. 在 `buildStoryContext` 非 `ooc_question` 路径中：
   - 若 `supplementRules()` 返回非空字符串，将其追加到 `standing` 数组末尾（`ref: "03_编剧补充规则.md"`，单次上限截断为 `4000` 字，并在 `trace.sources` 中如实记录 `characters` 与 `truncated`）。

### 任务 4：开发态「本轮命中章节透视」（`getLastTurnTrace`）

文件：`packages/engine/src/runtime/index.ts`（仅挂载在 `DevelopmentGameRuntime`，**严禁暴露到公开 `PlayerSnapshot` 或 `GameRuntimePort`**）
1. 在开发态 runtime 内维护一个 `Map<string, { turn_id: string | null; sources: { ref: string; characters: number; truncated: boolean }[]; history_omitted: number }>`（按 `campaignId` 缓存最近一次 `buildStoryContext` 产出的 `trace`）；
2. 新增 `async getLastTurnTrace(campaignId: string)`，若无记录返回 `null`。

---

## 三、测试与验收要求（纯离线，零线上 API 调用）

1. 在 `tests/` 新增单测覆盖：
   - `W01_FIRST_NIGHT` .. `W11_RECONCILIATION` 全部 11 个编剧检查点均可成功创建、通过公开边界断言（不含私密词）、可继续提交命令（使用 stub model）；
   - `createCustomCheckpointCampaign` 正常创建、非法入参拒绝、`unknown_voice` 强制隔离身份；
   - 存在 `03_编剧补充规则.md` 时正确注入 `standing` 并写入 `trace.sources`，不存在时完全静默且 `verifySourceFiles` 仍 100% 通过；
   - `getLastTurnTrace` 返回正确章节清单且不污染 `PlayerSnapshot`。
2. 跑通全量离线检查：
   - 根目录：`npm.cmd run check:fixtures`、`npm.cmd run typecheck`、`npm.cmd test`
   - `frontend/`：`npm.cmd run check:public-boundary`、`npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run build:engine`、`npm.cmd run build:engine:android`

---

## 四、最终 `v0.7.0` 双端打包交付

确认 `frontend/package.json` 版本为 `"0.7.0"`，复用现有打包链路完成：
1. Windows 绿色便携版：`frontend/release/雪落无声_0.7.0_绿色便携版.exe`
2. Android APK：`frontend/release/雪落无声_0.7.0_Android_release.apk` 与 `雪落无声_0.7.0_Android_debug.apk`
3. 整合发布包：运行 `python frontend/scripts/build-all-in-one-zip.py` 生成 `v0.7.0` 压缩包（确认内部无任何密钥/keystore 文件），保留原有旧版归档不动。
4. 完成后汇报：新增/通过测试数、构建产物路径与大小、`git status` 干净度确认。
