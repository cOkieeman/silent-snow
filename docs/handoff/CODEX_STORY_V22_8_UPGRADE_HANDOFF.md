# Codex 协作交接单：升级故事基线至 `v22.8` + 解除引擎对剧本演出的多余硬编码约束（方案 A）

- **目标**：
  1. 将引擎与契约默认故事基线从 `v22.0` 升级至只读目录 `哀鸿·雪落无声_v22.8/`，保持现有 `v19.0 / v20.0 / v22.0` SQLite 存档与加密存档包无损兼容；
  2. **按用户明确的「方案 A」要求给 Writer 引擎松绑**：如今 `00_开团与主持手册.md` 与 `01_人物.md` 已全本常驻上下文，请精简/移除 `writer.ts` 中替剧本微操具体场景、可能与 `v22.8` 新剧情打架的冗余硬编码指引，让引擎退回**只守底线（不代玩家做决定/转场、不透私记/未来、纯中文 JSON、立绘/CG/掷骰与时间记账）**，演出节奏与细节充分交还给 `v22.8` 原稿本身。
- **分工边界（遵循 `AGENTS.md`）**：
  - Codex 仅修改 `packages/contracts/`、`packages/engine/`、`tests/`（不碰 `frontend/` 与任何只读原稿目录）。
  - 前端组将在 Codex 通过全部测试与夹具检查后，同步切换 `frontend/` 内所有 `v22.0 → v22.8` 路径与打包脚本，并发布新客户端版本。

---

## 一、`v22.0` → `v22.8` 只读原稿精确指纹核对

全部 10 个文件中，仅 `00_开团与主持手册.md` 与 `01_人物.md` 有内容变动，`02_原作文本.md` 与 `CG/01.png`–`CG/07.png` 字节完全一致：

| 相对路径 | `v22.0` 字节 | `v22.8` 字节 | 状态 | `v22.8` SHA-256 |
|---|---:|---:|---|---|
| `00_开团与主持手册.md` | 176,929 | **198,046** | **CHANGED** | `a7e4c1af284db12b93ae85a150ecfee5c7012a13d00004732bf9bb57dd012160` |
| `01_人物.md` | 105,493 | **105,178** | **CHANGED** | `3f2173c899fafaa35f566702307426162dc6bb7553164cfcec617c821befba2e` |
| `02_原作文本.md` | 7,146,449 | 7,146,449 | UNCHANGED | `e14915d0e263ce80f50800ffbe81dd2e97daac95ba79760be9bcef5cb20b58e2` |
| `CG/01.png` | 2,843,206 | 2,843,206 | UNCHANGED | `e482b8b2ced8ae3b9e44e53aac860ca62d2fd893b38d127d88f8b8b62c935c7d` |
| `CG/02.png` | 2,824,588 | 2,824,588 | UNCHANGED | `b28c1b2616ffa667afd0d068b2082f90c5648eb51d5f170104f842d0eb66cfd3` |
| `CG/03.png` | 2,596,057 | 2,596,057 | UNCHANGED | `e131e1ff5c9214e9f0b45933934a7d4029cfd4b8b5069ce0f796387fa38d9a9f` |
| `CG/04.png` | 3,161,127 | 3,161,127 | UNCHANGED | `be8b93011266b6cf219f9a5db38096688fb38a9cbf2d4ebf554f7bf4d63a72a3` |
| `CG/05.png` | 2,291,812 | 2,291,812 | UNCHANGED | `95b09d3bbc7c9b06895bb79863dc5879e28d8c2f0f9f0f5c581eaa43f8db4e6` |
| `CG/06.png` | 3,328,758 | 3,328,758 | UNCHANGED | `71cab91250dad45ac8f942f60409b661088c6b3be631373b762e05467402d149` |
| `CG/07.png` | 3,677,298 | 3,677,298 | UNCHANGED | `5ca7683627a4b1839c013576e9348c936b0de850d715354eca31227071c193af` |

**版本清单哈希（`SHA-256(JSON.stringify(sourceInventory.map(f => [f.path, f.size, f.sha256])))`）**：
- `v22.0`（归档入 `legacyStoryReleases["v22.0"]`）：`1ec42bb0ebb9e203ee8d27340f2d4f6fe1ec536df481d21215a0067505b4faa7`
- `v22.8`（新基线预期值）：`58b6f168bca181f9d4bc6564e68d6c5ef3e95da65d2fca40d644ea041ec8b16d`

**现有索引锚点与标题校验**：
- `ruleSources` 及 OOC 查询使用的全部 14 个锚点/标题在 `v22.8` 中全部存在。
- `v22.8` 新增锚点与小节：`#temple-night`（`留观期间的夜里`）、`#theatre-14`（`二月十四　戏院`）、`#gate-visits`（扩写 `一、到府门和绕墙`，替代旧 `八、接人或等人`）、`#banquet-15`（`天亮到开席`）、`#dance-15`（`登台与献舞`、`曲终、将散与回府`）。

---

## 二、需要 Codex 完成的 4 项任务

### 1. 契约、清单与 SQLite 迁移 `007`（比照 `006-story-v22.ts`）
- `packages/contracts/src/public.ts`：`STORY_VERSION = "v22.8"`；同步更新 `packages/contracts/src/fixtures/public.json`、`internal.json` 及 `packages/contracts/README.md`。
- `packages/engine/src/retrieval/manifest.ts`：
  - `storyVersion = "v22.8"`；
  - `legacyStoryReleases` 增加 `"v22.0": "1ec42bb0ebb9e203ee8d27340f2d4f6fe1ec536df481d21215a0067505b4faa7"`；
  - 更新 `sourceInventory` 中 `00_开团与主持手册.md` 与 `01_人物.md` 的 `size` 和 `sha256`。
- `packages/engine/migrations/007-story-v22-8.ts` & `packages/engine/src/storage/index.ts`：
  - 新增迁移 `007`（`latestMigration = 7`）：校验 `v22.0` 历史发布哈希后，将旧 `v22.0` 的 `xl_campaigns`、`xl_operations` 无损迁至 `v22.8`；保持 `v19.0 / v20.0 / v22.0` 加密存档包导入兼容。

### 2. 同步 `v22.8` 逐字开场正文 `gateOpening`（并兼容迁移旧档）
`00_开团与主持手册.md` `### 第一段 队伍里` 有两处变动，请同步更新 `packages/engine/src/retrieval/index.ts` 中的 `gateOpening`：
- 第 6 段改为：
  > 门洞里支着一张桌子。当差的问过姓名、来处，伸手探了探那人的额头，挥手让他过去。轮到下一人，那只手才贴上额头，就把人叫到桌旁等着。前头的高个子踮脚看了看：「近来进城怎么查得这样严？」矮个子凑到他跟前，回话时声音压得很低，隔着风，你听不清。
- 第 7 段改为：
  > 你要不要凑近一点偷听？
- 同步核查 `packages/engine/src/narrative/writer.ts:102`（`block.text === gateOpening`），确保从 `v22.0` 迁移而来的旧档（第 1 块仍是 `v22.0` 开场文本）续玩时不会误判为尚未交付开场。

### 3. 对齐 `v22.8` 新规则到日历与后台提取（避免误拒合法新剧情）
1. **D0 动态日期规则（§3.4）**：
   - `v22.8` 原文：`D0 是本局多铎实际起病之日，由主持人按本局进展决定，最晚为二月二十五（含当日）。`
   - 请更新 `packages/engine/src/domain/calendar.ts` 第 72 行（原 `doduo_onset: { fixed: storyMoment(3, 6, 8) }`）及城外病愈入城 `D0 至 D+7` 等关联校验，使其允许在二月十六至二月二十五期间动态触发 `doduo_onset`（并以二月二十五为默认/最晚到期日），后续 `D+1～D+12` 顺延；不再锁死在三月初六。
   - 同步更新 `packages/engine/src/narrative/index.ts` 第 74 行 `currentWriterStage` 的 `W09_INQUIRY_TIGHTENED` 判断：改为优先依据 `calendar.milestones`（如 `courtyard_rules_enforced` / `inquiry_order_received` / `courtyard_notified` / `doduo_onset` + 8 天），而非写死 `month === 3 && day >= 19`。
2. **核查 `v22.8` 新增自由走法在 `calendar.ts` / `turn-preset.ts` 是否会被误拦**：
   - 二月十一/十二夜间从痘神庙观察院离院（`#temple-night`：夜间离院检定成功即已出庙）；
   - 二月十四戏院（`#theatre-14`：改京剧《荆轲刺秦王》、包间照面/春杏认人/帐前说话）；
   - 府门报名留去处后春杏当天来捎话（`#gate-visits`）；
   - 十五夜宴与回府候召（`#banquet-15`、`#dance-15`：十五夜翩翩先回主府、全府无人守卫，知宥可从现有裂缝进主府院内——请确认 `mayMeetPianpian`、`scene_contact` 与 `wall_discovered` 不会误拦此场景！）。
   - 检查代码与测试中所有引用旧文本（如「影子戏」「三月初六」「你就在他俩身后」）的位置并对齐。

### 4. 方案 A 核心：给 `writer.ts` 演出松绑，移除冗余的场景微操硬编码
既然 `00_开团与主持手册.md` 与 `01_人物.md` 已全本常驻提示词，请精简 `packages/engine/src/narrative/writer.ts` 中 `sceneGuidance()`（第 68–144 行）里**重复复述旧剧本、替剧本微操镜头或具体情节**的指令，让引擎只守通用底线、不干预剧本自由演出：
- **明确保留的引擎底线**（不可削弱）：
  - 纯中文、第二人称「你」、JSON 格式与 `blocks` / `waited_minutes` 协议；
  - 玩家主权（不替知宥作答/做决定/擅自转场/擅自入睡或过夜）；
  - 信息隔离与可见性底线（隔墙只写声音不写墙内镜头、未辨身份不点姓名、不剧透私记/未来事件/未裁定命运）；
  - 机械系统衔接（`fast_forward` 等候上限与不替移动、`npc_question_pending` 允许玩家改做别的事、待定风险/永定门偷听教学停在判定前、`reconciliation`/`afterword` 结局阶段边界）。
- **请精简/移除的场景级冗余微操**：
  - `writer.ts:73–75` & `96–98`（永定门具体病相描写与查问/板车逐句细则）：`v22.8` 手册 §5.1 已写清「探额」等细节，请去掉重复微操，只保留「未获同意不擅自转送/放行、未确认交付不算抵达」的边界；
  - `writer.ts:112–114`（观察院看院人微操）：`v22.8` §5.2 与 `#temple-night` 已写清，移除多余场景微操；
  - `writer.ts:122–124`（二月十一/十二痘神庙礼拜强制镜头调度：远望背影/走近侧脸/别抢写起身）：**移除**，让模型按 `00` 手册与玩家实际动作自然演出（CG03 仍由 Extractor 按实际正文画面判断是否触发）；
  - `writer.ts:115–121`（初夜梦境与相认长段说教）：精简为一句客观事实提示（例如仅基于状态告知「尚未恢复扬州旧忆 / 尚未相认」或「已恢复旧忆 / 已相认」，具体如何反应完全听 `01_人物.md` `#ref-r0`）；
  - `writer.ts:125–135`（偏院回令与调查具体细节说教）：精简为纯粹的可见性底线（只写知宥亲眼所见或确有传到的话，不偷看墙内供词或未送达命令），不再写死旧版柜子/盘问剧本台词。
- 若有现有单测直接断言上述被精简掉的具体场景提示词句子，请同步更新为对**引擎底线与 `v22.8` 行为**的断言（保持确定性行为与安全边界测试全部有效）。

---

## 三、验收标准

1. `npm test` 全部通过（含 `v22.8` 10 文件 SHA-256 校验、`v19.0 / v20.0 / v22.0` 旧库迁移至 `v22.8`、旧版加密存档包导入、`D0` 动态日期与 `v22.8` 新场景、`writer.ts` 精简后的回归测试）。
2. `npm run check:fixtures` 与 `npm run typecheck` 全部通过。
3. 完成后请列出你修改了哪些文件及关键调整点，前端组随后立即同步升级 `frontend/` 并打包发布。
