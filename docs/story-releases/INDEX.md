# 《哀鸿·雪落无声》剧本版本档案与追溯总表

> **维护模式（自 v24.5 起生效）**：不再要求编剧维护仓库 `script` 分支或使用交稿台。编剧只需交付「剧本压缩包 `.zip` + 改动清单 `.md`」，由开发侧统一完成**只读原稿归档、逐文件与逐章节对比、补丁留存、引擎/迁移链同步与全量验收**。

## 1. 版本总账

| 版本 | 基线 | 归档日期 | 原稿目录（只读） | SQLite 迁移 | 运行时 10 文件指纹（前 12 位） | 编剧改动清单 | 差异报告与补丁 |
|---|---|---|---|---|---|---|---|
| `v19.0` | — | 历史基线 | `哀鸿·雪落无声_v19.0/` | `002` | `4290b18ea538` | — | 历史归档 |
| `v20.0` | `v19.0` | 历史基线 | `哀鸿·雪落无声_v20.0/` | `005` | `516762253a4c` | — | 历史归档 |
| `v22.0` | `v20.0` | 历史基线 | `哀鸿·雪落无声_v22.0/` | `006` | `c16b174aa72b` | — | 历史归档 |
| `v22.8` | `v22.0` | 历史基线 | `哀鸿·雪落无声_v22.8/` | `007` | `075dd581536f` | — | 历史归档 |
| `v23.3` | `v22.8` | 历史基线 | `哀鸿·雪落无声_v23.3/` | `008` | `30d5a64e1b89` | — | 历史归档 |
| `v23.4` | `v23.3` | 2026-12-09 | `哀鸿·雪落无声_v23.4/` | `009` | `30d5a64e1b89` | — | 历史归档 |
| `v24.1` | `v23.4` | 2026-12-10 | `哀鸿·雪落无声_v24.1/` | `010` | `3893611f5afe` | — | 历史归档 |
| `v24.5` | `v24.1` | 2026-12-11 | `哀鸿·雪落无声_v24.5/` | `011` | `c04a3d95a30e` | [changelog.md](v24.5/changelog.md) | [diff-from-v24.1.md](v24.5/diff-from-v24.1.md) · [patches/](v24.5/patches/) |
| **`v25.1`** | `v24.5` | 2026-12-12 | `哀鸿·雪落无声_v25.1/` | `012` | `8f29072dba8d` | [changelog.md](v25.1/changelog.md) | [diff-from-v24.5.md](v25.1/diff-from-v24.5.md) · [patches/](v25.1/patches/) |

机读总账见 [`registry.json`](registry.json)。

## 2. 后续收到编剧新稿的标准操作

1. **校验与预对比（只读，不改仓库）**：
   ```powershell
   node ./scripts/sync-from-script.mjs validate --source "zip:<压缩包路径>" --no-fetch
   ```
2. **一键归档、留存补丁并升级基线**：
   ```powershell
   node ./scripts/sync-from-script.mjs apply `
     --source "zip:<压缩包路径>" `
     --next-version vXX.X `
     --changelog "<改动清单.md 路径>" `
     --no-fetch
   ```
   脚本会自动完成：
   - 完整拷贝全部原稿与附带素材（含 `00`–`04`、`CG/`、`王府图/` 等）至只读目录 `哀鸿·雪落无声_<vXX.X>/`；
   - 保存编剧原始改动清单至 `docs/story-releases/<vXX.X>/changelog.md`；
   - 生成结构化章节对比报告 `docs/story-releases/<vXX.X>/diff-from-<旧版>.md` 及逐文件统一补丁 `docs/story-releases/<vXX.X>/patches/*.patch`；
   - 更新 `docs/story-releases/registry.json`、`packages/contracts/`、`packages/engine/src/retrieval/manifest.ts`、新增 SQLite 迁移与前端版本引用。
3. **任意两版随时对比（追溯用）**：
   ```powershell
   node ./scripts/sync-from-script.mjs diff --from v24.1 --to v24.5
   ```
4. **同步更新 `script` 纯剧本分支**（用隔离 `git worktree` 将最新版 `00`–`04`、`CG/`、`王府图/`、`最新改动清单.md` 与 `README.md` 同步推送至 `origin/script`，保持 https://github.com/cOkieeman/silent-snow/tree/script 与 `main` 同步）。
5. **按差异报告核对引擎规则与测试**：
   - 检查 `gateOpening`、`ruleSources`、`calendar.ts`、`turn-preset.ts`、`reducer.ts` 等规则同步；
   - 跑通 `npm.cmd run check:fixtures`、`npm.cmd run typecheck`、`npm.cmd test` 及 `frontend/` 检查。
