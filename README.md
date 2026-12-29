<div align="center">

# 哀鸿 · 雪落无声

<sub>Silent Snow　·　AI 互动叙事与轻跑团　·　剧本 v28.2</sub>

**顺治六年，早春。你叫方知宥，头一回来北京。**

你带着半部《狮驼国》，排在永定门外的雪里。<br>
扬州城破那年，你和林翩翩分别。算来已经四年。

[**下载游戏**](#下载与游玩须知) · [开局](#从永定门开始) · [见到翩翩](#在偏院见到翩翩) · [更新](#应用内更新) · [源码](#从源码运行与构建)

</div>

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="./docs/screenshots/06-cover.webp">
  <source media="(max-width: 640px)" srcset="./docs/screenshots/06-opening-phone.webp">
  <img src="./docs/screenshots/06-opening.webp" width="100%" alt="从雪落无声的封面读完导语，来到傍晚的永定门外。电脑左侧是城门，右侧是正文，手机上文字叠在雪景下方。">
</picture>

<p align="center"><sub>封面 → 开局导语 → 永定门外　·　宽屏左边是电脑，右边是手机</sub></p>

你来写方知宥的言行，AI 担任主持，讲述接下来发生的事。开篇可以离线读。想让故事跟着你的回答继续，公开版需要你自己的模型接口和 API Key。

## 写在内测这天

有人在玩了，真好。

做《雪落无声》的时候，我常常想，写到这里，方知宥会说什么？

今天忽然很想知道，你让他说了什么。

也许你在某个地方停了很久，最后只打了几个字。也许你随口说了一句话，故事就拐去了一个连我也没想过的地方。想到这里，我就有点想坐到你旁边看看。又怕你问我接下来该怎么选，我会忍不住多嘴。

谢谢你愿意花时间，来过一回方知宥的人生。

等你玩完了，要是有哪一段还惦记着，回来讲给我听听吧。

---

## 下载与游玩须知

**公开版 v0.9.9.5**　[本版更新说明与文件校验值](https://github.com/cOkieeman/silent-snow/releases/tag/v0.9.9.5-v28.2) · [全部发行版本](https://github.com/cOkieeman/silent-snow/releases)

按设备选一个文件就够了。**已有进度的玩家先备份**，打开要保留的那一局，在「设置 → 存档 → 导出存档」保存一份。使用内测自带线路的玩家请向发包人领取对应的升级包，直接换成下面的公开版会失去内置线路。

| 设备 | 直接下载 | 打开方式 |
| --- | --- | --- |
| Windows 64 位 | [便携版 EXE](https://github.com/cOkieeman/silent-snow/releases/download/v0.9.9.5-v28.2/Xueluo-0.9.9.5-Windows-x64.exe) | 关掉旧版，双击运行。首次启动需要一点时间。 |
| 安卓手机或平板 | [安装包 APK](https://github.com/cOkieeman/silent-snow/releases/download/v0.9.9.5-v28.2/Xueluo-0.9.9.5-Android.apk) | 已装过就选「更新」。若提示卸载，请先停下，保留旧版和数据。 |
| Mac · Apple 芯片 | [ARM64 ZIP（v0.9.9.3）](https://github.com/cOkieeman/silent-snow/releases/download/v0.9.9.3-v28.2/Xueluo-0.9.9.3-macOS-arm64.zip) | 本次未构建新版，解压后拖到「应用程序」。 |
| Mac · Intel 芯片 | [x64 ZIP（v0.9.9.3）](https://github.com/cOkieeman/silent-snow/releases/download/v0.9.9.3-v28.2/Xueluo-0.9.9.3-macOS-x64.zip) | 本次未构建新版，解压后拖到「应用程序」。 |
| iPhone 或 iPad | [未签名 IPA（v0.9.9.3）](https://github.com/cOkieeman/silent-snow/releases/download/v0.9.9.3-v28.2/Xueluo-0.9.9.3-iOS-unsigned.ipa) | 本次未构建新版。需自行签名安装，详见 [Apple 设备指南](./docs/handoff/MAC_AND_IOS_BUILD_GUIDE.md)。 |

Mac 版暂未经过 Apple 公证。本次公开版只构建 Windows 和 Android，macOS 与 iOS 的 v0.9.9.3 附件仍保留在发行页。Android 未在本机实机安装验证。

## 从永定门开始

点「开始新游戏」读导语，再点「开始正篇」。轻触正文，城门外的队伍一点点往前挪。前面两个人在说话，其中一个忽然压低了声音。

> 你要不要凑近一点偷听？

可以直接写「我装作系鞋带，蹲到他们旁边去听」。也可以问前面的人「劳驾，今儿进城怎么查得这样严？」或者什么也不问，把行囊往怀里拢一拢，等着轮到自己。

1. **接上 AI 主持。** 打开「设置 → AI 线路」，选择 OpenAI 兼容、Gemini 或 Claude（Anthropic），填入接口地址、API Key 和模型名。点「测试连接」，成功后点「保存」。辅助模型可以留空。
2. **写下你的行动。** 遇到需要掷骰的事，先看难度和成败后果，再决定要不要做。想换个办法，可以在确认前取消。
3. **随时停下来问。** 电脑点输入框旁的「⋯」，手机点「＋」，选「场外提问」。问清楚再回到剧情，故事里的时间会等你。

<details>
<summary>看夜间阅读、存档回溯和常见问题</summary>

- **阅读**　「设置 → 画面与阅读」里可以换宣纸或墨卷，调字号和行距。手机点「展卷」回看前文，电脑可以收起左边的人物戏台。
- **回溯**　想看看另一种选择会怎样，可以从之前的回合另开分支。再打开游戏，点「继续阅读」接着玩。换设备时，在新设备的「设置 → 存档」里导入备份，另行配置 AI 线路。
- **等不到下文**　发出行动后等了 30 秒还没有回应，先点「同步存档」看进度。这一步不会重发刚才那句话。已经确认的骰值会保留。
- **数据与费用**　存档和判定留在本机。互动时，设备会把你的输入和相关剧情上下文发给指定的模型服务商，费用按对方的规则结算。导出存档不包含 API Key。反馈问题时，请遮住密钥和私人对话。

[宣纸日间界面](./docs/screenshots/02-play-day-desktop.png) · [墨卷夜间界面](./docs/screenshots/03-play-dark-desktop.png) · [手机阅读界面](./docs/screenshots/05-play-mobile.png)

</details>

## 在偏院见到翩翩

隔着门听到她说话时，画面里只有那扇门。等方知宥走到她面前，才看得见她的神情。电脑上能看到她手里的扇子和垂到脚边的衣摆，手机上离她近一些。

**动态立绘 v09 · 合成预览**　她先抬眼，笑了一下。视线挪开时，嘴角还留着一点笑意，过了一会儿，眉心才透出担忧。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="./docs/screenshots/07-expressions.webp">
  <source media="(max-width: 640px)" srcset="./docs/screenshots/07-pianpian-v09-phone.webp">
  <img src="./docs/screenshots/07-pianpian-v09.webp" width="100%" alt="偏院门边的合成演示。林翩翩从平静到微笑，再露出担忧，视线和步摇随动作轻移。">
</picture>

上面的片段是 v09 的独立合成预览。现在，翩翩已在 v0.9.9.5 接入真实戏台。走近她后，表情和眼神跟随剧情切换，身体呼吸与步摇继续轻动，全程自动播放，不必点人物。减弱动效时会显示当前神情的静态立绘。隔门听声、身份不明或人物离场时不会露面。

<picture>
  <source media="(max-width: 640px)" srcset="./docs/screenshots/09-pianpian-live-phone.png">
  <img src="./docs/screenshots/09-pianpian-live-desktop.png" width="100%" alt="v0.9.9.5 游戏戏台内显示自动微动的林翩翩，左侧全身立绘与冬日室内相合，手机上可近看表情。">
</picture>

[游戏内预览](./docs/screenshots/09-pianpian-live-desktop.png) · [手机预览](./docs/screenshots/09-pianpian-live-phone.png) · [三种神情定格对照](./docs/screenshots/07-expressions.webp)

## 应用内更新

**v0.9.9.5 更新**　[公开版发行页与文件校验值](https://github.com/cOkieeman/silent-snow/releases/tag/v0.9.9.5-v28.2)提供 Windows、Android 完整包、Windows 增量更新和旧版离线升级补丁。带内置配置的内测文件不在公开发行页。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="./docs/screenshots/08-update-still.webp">
  <source media="(max-width: 640px)" srcset="./docs/screenshots/08-update-phone.webp">
  <img src="./docs/screenshots/08-update.webp" width="100%" alt="公开版更新弹窗依次展示版本公告、下载进度、文件校验、Windows 重启和安卓安装确认。">
</picture>

启动后，游戏在封面检查一次更新。点「稍后」可以直接进游戏，封面会留下新版入口。阅读途中不会自动弹窗，也可以去「设置 → 版本更新」手动检查。

- **Windows 便携版**　有匹配的增量补丁时优先下载补丁。校验通过后重启游戏，保留上一版程序。
- **安卓**　下载完整 APK，校验后由系统请你确认安装。
- **macOS**　通过弹窗打开官方发布页，自行下载。

## 从源码运行与构建

客户端使用 React、Vite、Electron 和 Capacitor。故事状态、时间、判定和分支由同一套 TypeScript 引擎处理，存档写入本机 SQLite。手机可以独立运行，无需另搭游戏服务器。

<details>
<summary>本地开发与离线测试</summary>

准备 Node.js 22.14 或以上版本和 npm。在仓库根目录安装依赖并运行检查。公开示例和离线测试无需 API Key。

```bash
npm ci
npm ci --prefix frontend
npm run typecheck
npm run test:contracts
npm run check:fixtures
npm test
```

`npm test` 先跑 Vitest，再用 Node.js 检查更新包、签名和升级流程。Windows 上还会用临时目录和模拟数据验证内测线路保留与启动失败回退。单独检查更新可以运行 `npm run test:updates`。

进入客户端目录启动浏览器开发环境。

```bash
cd frontend
npm run dev
```

| 目录 | 内容 |
| --- | --- |
| [frontend](./frontend/) | 桌面与移动端界面、人物演出、编剧工作台和平台打包脚本 |
| [packages/contracts](./packages/contracts/) | 类型契约、运行时校验、公开场景示例和内部测试数据 |
| [packages/engine](./packages/engine/) | 判定、模型直连、剧情检索、公开状态与 SQLite 存档迁移 |
| [tests](./tests/) | 存档恢复、分支、同步和异常中断等回归测试 |
| [scripts](./scripts/) | 资源准备、剧本校验与本地发布工具 |

编剧模式可以挂接本地剧本副本，在检查点验证改动。[查看编剧工作台](./docs/screenshots/04-writer-worldbook.png)时可能看到剧情资料。仓库中的 `哀鸿·雪落无声_v28.2/` 为只读原稿。

</details>

<details>
<summary>各平台构建命令</summary>

首次构建需要语义回查的版本时，在仓库根目录执行 `node scripts/prepare-recall-model.mjs`。以下命令在已安装依赖的 `frontend/` 目录执行，默认生成不带内置线路的包。

| 目标 | 命令 | 环境与说明 |
| --- | --- | --- |
| Windows | `npm run release:win` | Windows x64、PowerShell、.NET Framework 4.8 |
| Android | `npm run release:android` | JDK 17 与 Android SDK。默认生成调试包，正式版须按指南配置签名。 |
| macOS | `npm run release:mac` | 在 Mac 上打包 Apple 芯片和 Intel 两版 |
| iOS | `npm run release:ios` | macOS 与 Xcode，默认生成未签名 IPA |

[构建总览](./docs/handoff/BUILD_AND_RELEASE_GUIDE.md) · [Android 正式签名](./docs/handoff/ANDROID_APK_BUILD_GUIDE.md) · [macOS 与 iOS 构建](./docs/handoff/MAC_AND_IOS_BUILD_GUIDE.md) · [Apple 构建工作流](./.github/workflows/build-apple-platforms.yml)

</details>

[客户端版本记录](./CHANGELOG.md) · [剧本版本档案](./docs/story-releases/INDEX.md) · [v28.2 剧本改动](./docs/story-releases/v28.2/changelog.md)

---

本项目是基于《哀鸿：城破十日记》的非商业同人互动叙事实验，仅供学习、研究与同好交流。
