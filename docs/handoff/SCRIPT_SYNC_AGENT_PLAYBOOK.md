# 《哀鸿 · 雪落无声》剧本归档、对比与引擎适配规范

> **维护模式变更（自 v24.5 起）**：不再要求编剧维护 `script` 分支或使用交稿台。编剧只负责交付本地 `.zip` 与改动清单 `.md`，由开发侧统一通过 `scripts/sync-from-script.mjs`（`validate` / `apply --source zip:... --changelog ...` / `diff --from ... --to ...`）完成只读归档、补丁保存、版本对比与引擎迁移。版本总账与历史补丁见 `docs/story-releases/INDEX.md`。下文保留的 `script` 分支说明仅作历史参考。

---

## 一、仓库分支职责与红线（不可违背）

| 分支 | 用途 | 保护规则 | 严禁动作 |
|---|---|---|---|
| `script` | **编剧唯一交稿入口**（孤立分支，含 `00`–`04` 与 `CG/01–07.png`；十个运行时指纹文件与额外地图素材分开登记交接） | 禁止删除与强推（依仓库策略与协同约定保护） | 严禁直接将 `script` 分支 `git merge` 到 `main`（会破坏源码目录） |
| `main` | 主代码与发布基线分支 | 禁止直推/强推/删除，**只接受 PR 合并**（Free 私库靠流程约定遵守） | 严禁 Agent 自行合并 PR（始终留给仓库 Owner 审阅后点击 Merge） |
| `feat/mac-ios` | Apple 多端构建同步触发分支 | 禁止非 Owner 直推/强推/删除 | 不积累独立功能，只随 `main` 同步（注意私库 macOS runner 为 10x 分钟扣费） |

**绝对红线**：
1. **严禁污染用户当前本地工作区**：巡检与适配**必须从 `origin/main` 创建干净的独立工作区 / `git worktree`**（不要在主目录有未提交修改时切换分支或提交无关文件）。
2. **分支命名规范（强制追溯）**：每次适配必须创建新分支：
   `story-sync/<YYYYMMDD>-<新故事版本号>`（例如 `story-sync/20261209-v23.4`）。
3. **每次剧本更新均递增版本号与迁移链**：
   - 新建只读原稿目录 `哀鸿·雪落无声_<vXX.X>/`，**严禁修改或删改任何已发布的旧版目录（`v19.0`–当前旧版）**；
   - 新增 SQLite 迁移 `packages/engine/migrations/<NNN>-story-<vXX-X>.ts`，保证老玩家本地库与口令加密存档包无损升级。
4. **严格遵守 `AGENTS.md` 与零泄漏边界**：绝不提交密钥、`.sqlite` 存档、`.exe`/`.apk`/`.zip` 二进制产物。

---

## 二、标准巡检与适配六步流程

### 第 1 步：巡检 `script` 分支与待审 PR
```powershell
node ./scripts/sync-from-script.mjs patrol --json
```
1. 检查是否有状态为 `OPEN` 且目标分支为 `script` 的 PR（`gh pr list --base script --state open`）：
   - **情况 A（静态体检未通过 / 疑似截断或删锚点）**：不要合入 `script`！在 PR 下用中文评论指出具体报错行与修复方式（使用 `gh pr comment`），等待编剧/GPT 修正。
   - **情况 B（`validate-script.yml` 绿灯且本地 `validate --source pr:<编号>` 通过）**：确认只修改了 `00`–`04` 或 `CG/`、未删改 `.github/` 工作流且 `02_原作文本.md` 未异常缩水后，将其合入 `script` 分支（`gh pr merge <编号> --merge` 或 `--squash`）。
2. 若当前没有新 PR，对比 `origin/script` 与当前 `main` 基线目录：
   - 若 `hasChanges === false`，直接结束本次巡检（无需建分支或开 PR）。

### 第 2 步：在干净隔离工作区按「日期 + 剧本版本」拉出分支
```powershell
git fetch origin main script
git worktree add -B story-sync/<YYYYMMDD>-<nextVersion> <clean-worktree-dir> origin/main
```
- **工作区依赖隔离注意**：若在新建的 `git worktree` 中执行 `typecheck` / `vitest`，必须在该 worktree 内安装依赖（`npm ci` / `cd frontend && npm ci`），**切勿把根目录的 `node_modules/@xueluo/*` 联接到主仓库**，否则 `@xueluo/contracts` 会读到主工作区的旧 `STORY_VERSION`。
- *(若同日同一版本已存在未合并旧 PR，先检查旧 PR 是否继续补充或关闭替代后再建新分支。)*

### 第 3 步：执行确定性脚本同步脚手架
在干净工作区根目录运行：
```powershell
node ./scripts/sync-from-script.mjs apply --source origin/script --next-version <nextVersion> --date <YYYYMMDD> --report-out .local-data/sync-report.md
```
脚本会自动完成：
- 按精确字节拷贝 `00`–`04` 与 `CG/01–07.png` 到 `哀鸿·雪落无声_<nextVersion>/`（保留 `.gitattributes` `-text` 保护）；
- 更新 `packages/contracts/src/public.ts`、`internal.json`、重新生成 `public.json`；
- 计算 10 个核心运行时文件的 `size` 与 `sha256`，把旧版哈希归档入 `legacyStoryReleases`，更新 `packages/engine/src/retrieval/manifest.ts`（注：新增的额外地图素材如 `王府图/` 未进入自动同步清单，须专项交接并区分玩家图与主持图去向）；
- 生成新 SQLite 迁移 `packages/engine/migrations/<NNN>-story-<slug>.ts` 并接入 `packages/engine/src/storage/index.ts`；
- 更新 `tests/narrative/sources.test.ts`、`tests/storage/story-v20-migration.test.ts`、`frontend/` 版本引用并重跑 `build-starter-worldbook.py`。

### 第 4 步：审阅《剧本 Diff 诊断单》并做代码适配
仔细核对脚本输出的变更清单（特别是 `00_开团与主持手册.md` 与 `01_人物.md` 的章节差异）：
- **若仅文风、对白、`03_编剧补充规则.md` 或 `04_原文世界书.json` 变动**：通常无需额外改业务逻辑，直接进入第 5 步测试。
- **若涉及以下结构/规则变动，按 `CODEX_STORY_V22_8_UPGRADE_HANDOFF.md` 标准逐项对齐**：
  1. `### 第一段 队伍里` 改动 → 对齐 `packages/engine/src/retrieval/index.ts` 中的 `gateOpening`（并把旧版本开场纳入 `isGateOpening` 或历史常量以保旧档兼容）；
  2. 日期窗口、晨检/转送条件、地点或事件里程碑改动 → 对齐 `packages/contracts/src/internal.ts` / `calendar.ts`、`packages/engine/src/domain/calendar.ts`、`packages/engine/src/narrative/turn-preset.ts`、`packages/engine/src/narrative/index.ts`；
  3. 新增/改名必需锚点或 `01_人物.md` Reflection 小节 → 对齐 `manifest.ts` 的 `ruleSources`、`tests/narrative/sources.test.ts` 及 `.github/scripts/validate-script.mjs`（同步更新 `script` 分支校验清单）；
  4. 新增/更换 CG → 核对 `frontend/public/media/v0.1/` 与展示逻辑；
  5. 若遇到**剧本前后逻辑自相矛盾或删改了既有核心玩法**，**切勿强猜**：继续完成可确定部分（或标注阻塞项），在 PR 说明里用醒目清单请仓库 Owner 拍板。

### 第 5 步：运行全量离线门禁（全部绿灯才允许提 PR）
```powershell
npm.cmd run check:fixtures
npm.cmd run typecheck
npm.cmd test
Push-Location frontend
npm.cmd run typecheck
npm.cmd run check:public-boundary
Pop-Location
```
同时检查 `git status` 确保没有把临时报告（如 `.local-data/sync-report.md`）或调试产物纳入提交。

### 第 6 步：提交推送并创建 PR 到 `main`
```powershell
git add -A
git commit -m "feat(<nextVersion>): sync script branch and upgrade migration <NNN>"
git push -u origin story-sync/<YYYYMMDD>-<nextVersion>
gh pr create --base main --head story-sync/<YYYYMMDD>-<nextVersion> --title "feat(<nextVersion>): 同步剧本更新与引擎迁移（<YYYYMMDD>）" --body "<包含：编剧更新摘要、文件清单、代码适配点、全套测试实测结果、需 Owner 确认事项>"
```
最后清理临时 `git worktree`，等待仓库 Owner 在 GitHub 审核并点击 **Merge**。

---

## 三、常驻巡检任务 Prompt 模板（可直接用于 `/schedule` 或 Codex Automation）

```text
请巡检仓库 cOkieeman/silent-snow（工作目录 E:\个人开发项目\跑团开发）：
1. 阅读 docs/handoff/SCRIPT_SYNC_AGENT_PLAYBOOK.md 与 AGENTS.md，严格遵守分支与隔离规范（绝不在脏工作区操作，绝不自动合并 main）。
2. 在主目录只读运行 `node ./scripts/sync-from-script.mjs patrol --json` 检查是否有指向 `script` 的开放 PR 或 `origin/script` 未同步的新提交。
3. 若无待审 PR 且 `hasChanges === false`，简短汇报“无新剧本变更”并结束；若发现编剧提给 `script` 的 PR 且校验失败或异常删改，在 PR 下用中文留言说明问题并汇报。
4. 若 `script` PR 校验通过，先审阅后合入 `script`；接着从 `origin/main` 新建干净临时 git worktree（分支名必须为 `story-sync/<YYYYMMDD>-<新版本号>`），运行 `sync-from-script.mjs apply` 完成新版本目录、迁移链与夹具同步。
5. 对照 Diff 完成必要的引擎/前端/测试适配，跑通根目录 `check:fixtures`、`typecheck`、`npm test` 及前端 `typecheck`、`check:public-boundary`。
6. 全部通过后提交推送分支并调用 `gh pr create` 向 `main` 发起 PR，清理临时 worktree，并把 PR 链接与适配摘要汇报给我。
```

---

## 四、本地打包并上传 Release（Owner 合并后按需执行）

Windows / Android 统一由本机出包并按需上传到 Releases（目标仓库可见性以发布时实时查询结果为准，私人内置配置严禁发布至公开目标）：

```powershell
# 1) 零密钥纯净版（默认，0 内置 Key）：打 Windows .exe + Android Release APK 并发布到私有 Release
node ./scripts/local-release-upload.mjs

# 2) 若需顺便包含本机内置体验线路供协作者测试（仅限私库！脚本会自动校验仓库确实为 private）
node ./scripts/local-release-upload.mjs --with-builtin

# 3) 仅打特定端或先预览参数
node ./scripts/local-release-upload.mjs --targets win,android-debug --dry-run
```

