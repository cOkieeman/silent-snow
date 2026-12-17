# 《哀鸿 · 雪落无声》个人维护手册

项目由作者本人统一维护。从本地改稿、核对差异到决定何时发布，都在这里完成。日常工作无需交稿台、协作者令牌、分支巡检或同步剧本镜像。文件名沿用旧链接。

[编剧工作台](../编剧使用教程.md) · [版本总账](../story-releases/INDEX.md) · [验收记录](../../tests/VERIFICATION.md) · [构建指南](BUILD_AND_RELEASE_GUIDE.md)

## 先选这次要做的事

| 目的 | 操作 | 需要更新基线吗 |
| --- | --- | --- |
| 改一句对白、试文风 | 在工作台改草稿，用独立测试档复看同一回合 | 不需要 |
| 查旧版本 | 从总账打开原稿、改动说明和补丁，或执行下面的版本对比 | 不需要 |
| 把定稿带到下一版客户端 | 整理完整草稿，校验、归档、检查迁移并重建客户端 | 需要 |
| 只改客户端或引擎 | 更新对应的版本和测试，保留故事版本与原稿 | 视数据结构是否变化单独评估迁移 |

当前版本见 [项目首页](../../README.md)。核对时分别看 [客户端版本](../../frontend/package.json) 的 `version`、[故事版本](../../packages/contracts/src/public.ts) 的 `STORY_VERSION` 和 [数据库版本](../../packages/engine/src/storage/index.ts) 的 `latestMigration`。三者独立编号。

## 一、平时改稿

把当前完整原稿复制到未登记的独立草稿目录，再将工作台连接到草稿。仓库根目录内已登记的 `哀鸿·雪落无声_v…` 均为只读快照。无论只改几个字，都保留这些快照的原路径和原始内容。

工作台导出的「全套剧本」只有 `00`、`01`、`03`、`04` 四份可编辑文稿。用它们更新草稿里的对应文件，同时保留 `02_原作文本.md`、七张 CG、王府图等其他素材。核对每一项改动，不要把存档、密钥、诊断文件、备份或改动说明放进草稿目录。归档工具会复制该目录内的普通文件。

**世界书只认当版 `04_原文世界书.json`。** 以[七条校订记录](../story-releases/v25.1/世界书校订.md)为起点。需要找原文时，可以运行 `python -X utf8 ./frontend/scripts/build-starter-worldbook.py --range 61738 61842`，也可以用 `--keyword 泠音阁` 找首次命中附近的段落。工具只在终端打印候选摘录，会略过人物标签，采用前要对照 `02` 核对说话人。同步和构建都不会调用它。

校验会报告格式错误和重复编号，对同名词条、相同正文及超过单轮预算的内容给出提醒。程序保留原文。正式客户端随剧本一起打入 `04`，启用工作台的同名覆盖时优先读取整本草稿。

## 二、查旧稿与检查新稿

以下命令从仓库根目录在 PowerShell 运行。前两条可直接用现有版本验证工具，均不改仓库。

```powershell
node ./scripts/sync-from-script.mjs validate --source "dir:./哀鸿·雪落无声_v25.1" --no-fetch
node ./scripts/sync-from-script.mjs diff --from v24.5 --to v25.1
```

检查新稿时选择完整草稿目录或本地 ZIP，明确给出来源。以下示例用目录，压缩包则把 `dir:` 换成 `zip:` 并指向文件。

```powershell
$draft = Read-Host '完整草稿目录的路径'
$source = 'dir:' + (Resolve-Path -LiteralPath $draft -ErrorAction Stop).Path
node ./scripts/sync-from-script.mjs validate --source $source --no-fetch
if ($LASTEXITCODE -ne 0) { throw '请先修正校验报告中的错误' }
```

校验和差异报告只覆盖 `00` 到 `04` 与 `CG/01.png` 到 `CG/07.png` 共 12 个文件。运行时指纹只计 `00`、`01`、`02` 与七张 CG。地图等额外素材要单独核对。如果只改了地图，工具会判定没有可归档差异，此时先核对素材接入和打包规则，保留草稿，避免覆盖旧版。

## 三、定稿后再归档

只在准备切换默认故事时执行。先备份旧档并记录当前提交。保留工作区里未完成的其他改动，使用干净的本地工作区操作。脚本会改写契约、运行时指纹、迁移、测试和部分前端引用，执行前确认这些改动都在本次维护范围内。

沿用上一步验证过的 `$source`。在当前基线新建本地分支，便于检查与撤回。脚本默认拒绝在主分支直接套用变更。以下命令不推送、不发布。

```powershell
$state = git status --porcelain
if ($LASTEXITCODE -ne 0 -or $state) { throw '请先保留现有工作，换到干净的工作区' }
git rev-parse HEAD
$next = Read-Host '新故事版本号，例如 v25.2'
if ($next -notmatch '^v\d+\.\d+$' -or (Test-Path -LiteralPath "哀鸿·雪落无声_$next") -or (Test-Path -LiteralPath "docs/story-releases/$next")) { throw '请核对新版本号，避免覆盖旧稿' }
git switch -c "story-sync/$next"
if ($LASTEXITCODE -ne 0) { throw '本地分支创建失败，已停止' }
node ./scripts/sync-from-script.mjs apply --source $source --next-version $next --no-fetch
if ($LASTEXITCODE -ne 0) { throw '归档中断，检查已写入的文件后再处理' }
git status --short
git diff --stat
git diff --check
```

仅负责引擎时，在 `apply` 命令末尾加 `--engine-only`。此时脚本跳过 `frontend/` 的更新，平台测试仍检查真实客户端路径。交接后由前端组切换资源根目录并复跑这些检查。示例见 [v26.5 接入记录](FRONTEND_STORY_V26_5.md)。

有单独的改动说明时，可在 `apply` 命令末尾追加 `--changelog "改动说明.md"`。脚本生成版本目录、机器总账、差异报告与变更文本补丁。自行核对新文件和差异，再补写[版本总账](../story-releases/INDEX.md)、[更新记录](../../CHANGELOG.md)及受影响的教程。仅有换行差异的文件会沿用上一版字节。

## 四、验收与恢复

在根目录依次执行，任一项失败都先查清原因。没有改动的旧档也要保留一份升级前的独立备份。

```powershell
npm.cmd run check:fixtures
npm.cmd run typecheck
npm.cmd test
npm.cmd --prefix frontend run typecheck
npm.cmd --prefix frontend run check:public-boundary
```

- **剧本与客户端**。核对新开场、章节规则和地图显示。确认桌面与移动打包脚本实际引用新版本。源码压缩包可能省略原稿，恢复环境前先核对内容。
- **存档**。在独立目录导入旧档，确认待办、已选专长、已锁骰和分支。关闭重开后再导出、导入，检查正文和状态相符。
- **记录**。将离线测试、真实模型试戏和真机验证分开写进[验收记录](../../tests/VERIFICATION.md)，注明未测项。是否打包或发布由作者决定。
- **撤回试改**。工作台里先导出要保留的草稿，再恢复官方原稿。归档中断可能留下部分文件，先查看 `git status --short` 和 `git diff`。在新分支上保留现场，使用干净的旧基线继续工作，不覆盖同名原稿。
- **回到旧版本游玩**。使用匹配的旧客户端和升级前导出的存档副本，另选数据目录验证。不要让旧客户端直接打开已升级的数据库。已发布的故事若需恢复旧内容，按新版本重新归档，保留原有迁移顺序。
