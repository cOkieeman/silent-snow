# 《哀鸿·雪落无声》v26.5 客户端接入记录

2026-12-16 · 本地分支 `codex/story-v26-5` · 客户端 0.9.4 · SQLite 迁移 013

## 0.9.4 真实模型复查

GLM-5.3 会把报分接在回忆末尾，也可能把几句主持词写在一起。阅读器只在有换声提示或报出总分的回合拆分显示，保留原文和逐段进度。桌面和手机视口回读同一份真实冰窟存档，12 处主持文字单独排印。正文用宋体或黑体时主持优先用楷体，正文用楷体时主持改用黑体。此处只涉及排版，没有新增语音合成。

Windows 便携版和 Android 正式签名包均已在本地生成。使用两端成品中的引擎、内置配置和文稿先后续玩同一测试档。[模型回复、旧档迁移及验包记录](../../tests/VERIFICATION.md)

## 稿件与入口

默认读取仓库的 `哀鸿·雪落无声_v26.5/`。00、01、03 采用 12 月 16 日的修订稿，04 沿用[七条校订](../story-releases/v25.1/世界书校订.md)。直接用下载的 ZIP 覆盖会丢掉这些校订。旧库与导入包由引擎迁移。编剧自定义稿仍然优先，切换官方稿请先导出自己的修改。

下列路径相对 `frontend/`。

| 入口 | 实际行为 |
| --- | --- |
| `electron-builder.json`、`electron/main.mjs` | 文稿目录打包到 `story-v26-5`。加载时优先找该目录，再找同版中文目录，保留旧版兼容路径。 |
| `server/storyOverrideLoader.mjs`、`server/localEngineHostCore.mjs` | Electron、Vite 本地引擎和独立编剧预览共用 `resolveOfficialStoryRoot`。切换构建后要重启宿主。 |
| `scripts/stage-android-story.mjs`、`scripts/stage-ios-story.mjs` | 在 Capacitor 同步后，将 00 至 04 复制到客户端的 `public/xueluo-story`。CG 和王府图不在文稿目录内分发。 |
| `src/api/mockAdapter.ts`、`src/api/mockFixtures.ts`、`src/platform/diagnosticLog.ts` | 演示快照、导出和诊断默认值使用公开契约的 `STORY_VERSION`，演示开场与引擎逐段一致。 |
| `src/settings/WriterWorkbenchPanel.tsx`、`src/platform/writerWorkbench.ts` | 工作台区分官方稿与当前修改。浏览器预览通过编剧编辑接口导出 00、01，原生移动端读取本地生效稿。该导出操作仅接受 00 与 01，02 原作不参与。03、04 仍走各自的编辑接口。 |
| `public/media/v0.1/manifest.demo.json`、`scripts/build-starter-worldbook.py`、`scripts/build-all-in-one-zip.py` | 同步故事版本和原文检索路径。源码目录列表补齐 v24.5、v25.1、v26.5。以文件清单模拟打包确认 v26.5 的 16 个文件都在内，未生成发布包。 |

## 接入阶段的离线界面实测

Chrome 与 Playwright 加载 Vite 生产构建，使用独立 SQLite 库和回环地址的离线主持夹具。桌面视口 1366 × 850，手机视口 390 × 844。

- **开局**　桌面选「从永定门开始」，手机选「读完整导语」后点「开始正篇」。两种入口均显示「桌前那汉子」并停在偷听选择处。
- **冰窟**　分别从测试存档提交过湖行动。68 段顺序及文字与主持手册逐段一致，包含 4 段人物对白，加值 23。两端都能滚动至最后一句，未出现额外掷骰按钮。什刹海冰面取现有渡口图的远岸部分，未新增美术。另两种变体由[引擎测试](../../tests/scenarios/banquet-ice.test.ts)覆盖。
- **续读**　向上回看，点「回到当前段落」，刷新后「继续阅读」。修复前手机距离底部 206 像素，末句脱离视口。`NovelReader.tsx` 在点击时取消旧的延迟保存并写入末段。复测桌面、手机距底部均为 0 像素。
- **工作台**　设置页和编剧工作台均显示 v26.5，世界书启用 17/17。修复前，预览导出 00 和 01 各得到 2,377 字节的首页 HTML。修复后，00、01、03、04 分别为 245,374、133,822、14,414、26,146 字节，均与仓库稿逐字节一致。导入临时修改的 01 后能原样导出，恢复官方稿后再导出四份仍一致。
- **页面与构建**　两种视口均显示游戏标题与正文，无白屏、Vite 错误覆盖层或横向溢出。Chrome 首次交互前限制自动播放，交互后显示配乐。构建提示字体留待运行时解析及主包体积超过 500 kB，两档字体在浏览器中均已加载。

[平台与导出测试](../../tests/narrative/worldbook-platforms.test.mjs)核对 Electron 资源过滤、移动端临时目录复制结果、编辑覆盖与 02 导出限制。此阶段使用浏览器和独立测试库，未操作玩家正式存档。

## 复查命令

从仓库根目录运行。

```powershell
npm.cmd run typecheck
npm.cmd run check:fixtures
npm.cmd test
npm.cmd --prefix frontend run typecheck
npm.cmd --prefix frontend run check:public-boundary
npm.cmd --prefix frontend run build
npm.cmd --prefix frontend run build:engine
npm.cmd --prefix frontend run build:engine:mobile
```

[版本档案](../story-releases/v26.5/diff-from-v25.1.md) · [完整验证记录](../../tests/VERIFICATION.md)
