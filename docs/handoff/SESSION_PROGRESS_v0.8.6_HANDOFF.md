# 《哀鸿 · 雪落无声》开发进度与换窗交接总览（截至 `v0.8.6` · 2026-12-09）

> 本文件供新对话窗口快速接手上下文。**零密钥、零私密地址**，可安全留存于仓库文档中。

---

## 一、当前最新稳定基线

- **客户端版本**：**`v0.8.6`**（`frontend/package.json` = `0.8.6`，Android `versionCode = 806`）
- **默认故事基线**：**`v22.8`**（只读原稿目录 `哀鸿·雪落无声_v22.8/`）
  - 历史兼容：SQLite 迁移 `007-story-v22-8.ts` 已自动无损升级 `v19.0 / v20.0 / v22.0` 旧库，且兼容导入上述三版加密存档包。
- **自动化验证状态（最近一次全绿）**：
  - 根目录：`npm.cmd run check:fixtures` PASS、`npm.cmd run typecheck` PASS、`npm.cmd test` **39 个测试文件 / 674 条测试全绿**。
  - 前端目录：`npm.cmd run typecheck` PASS、`npm.cmd run check:public-boundary` PASS（0 私密字段/密钥泄漏）、Vite + Electron 引擎 + Android WebView 引擎全绿。
- **最新 `v0.8.6` 全部 5 份成品（均已通过 `testzip` 完整性与零泄漏校验）**：
  1. Windows 绿色便携版（95.33 MB）：`frontend/release/雪落无声_0.8.6_绿色便携版.exe`
  2. Android 正式签名版（36.18 MB，`versionCode 806`）：`frontend/release/雪落无声_0.8.6_Android_release.apk`
  3. Android 调试升级版（38.21 MB）：`frontend/release/雪落无声_0.8.6_Android_debug.apk`
  4. 完整发布与源码包（258.75 MB）：`雪落无声_v0.8.6_完整发布与源码包.zip`
  5. 纯源码包（88.44 MB，0 `.exe`/`.apk`、0 密钥/存档）：`雪落无声_v0.8.6_纯源码包.zip`

---

## 二、本阶段已完成的核心升级（`v0.7.8 → v0.8.6`）

### 1. 引擎稳定性与全本上下文重构（`v0.8.0 – v0.8.3`）
- 结合实测 41 轮内测诊断日志完成全链路排错（详见 `docs/handoff/CODEX_FULL_DEBUG_AND_STABILITY_AUDIT_v0.8.0.md`）。
- 引擎每轮全本常驻 `00_开团与主持手册.md` + `01_人物.md`，默认输出上限升至 `8192`（截断自动扩至 `16384`），默认超时 `90s`；对 `glm-5.*` 自动关闭 `thinking` 且跳过长文本容易出错的 `response_format: json_object`。
- 前端修复 6 处隐藏缺陷（开局 BGM 参数顺序、回溯分支预填被清空、SSE/轮询竞态、`dispatchCommand` 异常兜底、快进权限严格校验、失败恢复卡细化原因与 `改写重发` 暂存）、补齐尾声后记 `续读后记` 交互、修复移动端 `360×780` 隔门声纹遮挡正文问题，并通过 PC `1440×900` + Mobile `360×780` 真机浏览器 174 次交互验收（0 报错、0px 横向溢出）。

### 2. 剧本基线升级至 `v22.8` + 方案 A 演出松绑（`v0.8.4`）
- 详见交接单 `docs/handoff/CODEX_STORY_V22_8_UPGRADE_HANDOFF.md`（已由 Codex 执行并通过 666→674 测试）。
- `v22.8` 仅更新 `00_开团与主持手册.md`（+21.1 KB，新增 `#temple-night`、`#theatre-14`、`#gate-visits`、`#banquet-15`、`#dance-15`，开场文更新为「伸手探了探那人的额头 / 你要不要凑近一点偷听？」，D0 改为动态日期且最晚二月二十五）与 `01_人物.md`（`R0` 扩写、`R4.2` 精简），`02_原作文本.md` 与 7 张 CG 字节未变。
- **方案 A 演出松绑**：精简了 `packages/engine/src/narrative/writer.ts` 中替剧本微操具体场景的冗余硬编码指令（城门逐句查问、观察院微操、痘神庙强卡背影/侧脸镜头等），引擎退回只守通用底线（玩家主权、信息隔离、纯中文 JSON、时间/立绘/CG/掷骰记账），把演出充分交还给 `v22.8` 原稿。
- 前端全链路路径（Electron、Android staging、Vite dev、ZIP 打包、设置页、诊断日志、编剧工坊）已全部切至 `哀鸿·雪落无声_v22.8`。

### 3. 跨站独立后台解析（Cross-Endpoint Extractor）+ 6 条内置线路定型（`v0.8.5 – v0.8.6`）
- 详见交接单 `docs/handoff/CODEX_CROSS_ENDPOINT_EXTRACTOR_HANDOFF.md`（已由 Codex 执行并验绿）。
- 引擎与前端双端（Electron / Vite / Android APK / 自定义 API 高级参数）均支持**正文模型与后台解析模型跨站、跨协议、独立密钥混搭**，且 `diagnosticRedactor` 同时对主/解析双密钥脱敏。
- `frontend/server/builtinModelLoader.mjs` 新增 `XUELUO_BUILTIN_N_EXTRACTOR_FROM=1` 写法，可零密钥重复复用内置线路一（用户智谱 Coding Plan `glm-5.3`）作为高速、零边际成本的跨站后台解析器（实测 1.9s–3.7s/次）。

**当前 `v0.8.6` 封入的 6 条内置体验线路（均已 `v22.8` 实机验证）**：
1. **默认**：`内置线路一 · GLM-5.3`（`glm-5.3`，99.3% 缓存命中，用户 Coding Plan 月费）
2. `内置线路二 · MiniMax-M4`（`MiniMax-M4`，99.4% 缓存命中 + 跨站 `glm-5.3` 解析）
3. `内置线路三 · Claude Opus 5`（按次 `25 ❀/次` 小站 `克-25-claude-opus-5` + 跨站 `glm-5.3` 解析，60 轮 ~¥15）
4. `内置线路四 · Gemini 4 Argon`（按次 `30 ❀/次` 小站 `X-30-gemini-4-argon-high-反重力ultra`，120s 超时 + 跨站 `glm-5.3` 解析，60 轮 ~¥18）
5. `内置线路五 · GLM-5.4`（`glm-5.4` + 跨站 `glm-5.3` 解析）
6. `内置线路六 · DeepSeek V4.1 Flash`（官方 `https://api.deepseek.com/v1` + 模型 ID `deepseek-flash` + 跨站 `glm-5.3` 解析；实测 ~7.6s/轮、99.1% 真官方缓存命中、60 轮约 ¥1–¥3）

---

## 三、重要实测避坑备忘（新窗口请直接沿用，勿重复踩坑）

1. **小站按次汇率**：用户小站为 `100 元 = 10,000 ❀`（`1 ❀ = ¥0.01`）。`克-25` = ¥0.25/次，`X-30` = ¥0.30/次。
2. **Gemini 4 选型**：`官逆-12-gemini-4-carbon` 与 `官逆-12-gemini-4-pro-argon` 短探活虽快，但在 2 万字+ 全上下文正戏下直接 90s 超时；只有 `X-30-gemini-4-argon-high-反重力ultra` 实测 0 重试一遍过并自然命中 `cg_03`。
3. **避坑第三方 Kiro 池**：实测某站 `claude-opus-5-5-kiro (0.2x)` 虽标“高缓存命中”，但连续 4 次实测 `cache_read_input_tokens` 全部为 `0`、Token 计数虚高 2.5 倍（17 万+）且每轮均按高价写缓存扣费、首轮还吐非 JSON 导致重试翻倍，已按用户要求移除。
4. **DeepSeek 官方模型名**：官方 `https://api.deepseek.com/v1/models` 返回的有效 ID 为 `deepseek-flash` 与 `deepseek-v4-pro`（传 `deepseek-v4.1-flash` 会报 400）。
5. **Token 与费用基准（`v22.8` 60 轮常规一局）**：总输入约 580 万–670 万 tokens（其中 450 万–510 万为可缓存固定剧本前缀），总输出约 3.2 万–12 万 tokens；只适合**按次计费站**或**真高缓存命中站**，避免无缓存按量站。

---

## 四、不可违背的协同与发版红线

1. **严格遵守 `AGENTS.md` 目录所有权**：
   - 前端组只改 `frontend/` 与 `docs/handoff/`；**严禁直接修改 `packages/`、`tests/`**（需要改引擎或契约时写交接单交给 Codex 执行）。
   - **只读原稿目录**（`哀鸿·雪落无声_v22.8/`、`v22.0/`、`v20.0/`、`v19.0/`）严禁修改、重命名或写入副产物。
2. **永久双 ZIP 发版规范**：从 `v0.8.2` 起，每次打包发版必须同时产出：
   - `雪落无声_v{ver}_完整发布与源码包.zip`
   - `雪落无声_v{ver}_纯源码包.zip`（0 `.exe`/`.apk`、0 密钥/私钥/个人存档，`testzip` 校验通过）
   - 已固化在 `frontend/scripts/build-all-in-one-zip.py`，自动执行。
3. **密钥零暴露**：严禁读取或向对话输出 `frontend/.env.builtin.local`、`frontend/electron/builtin-model.local.json`、`frontend/.android-release/*` 中的任何真实密钥、口令或私密中转地址。
4. **Windows PowerShell 5.1 环境**：执行 npm/npx 需用 `npm.cmd` / `npx.cmd`；命令串联用 `;` + `$LASTEXITCODE`（禁用 `&&` / `||`）。

---

## 五、后续可选待办（用户尚未发起，新窗口按需推进）

1. **「自定义 API 一键借用内置 GLM-5.3 解析」开关**：仅改 `frontend/` 宿主层（Electron / Vite / Android）与 `SettingsView.tsx`，让熟人玩家填自己 API 写正文时也能零密钥暴露地借用内置 Coding Plan `glm-5.3` 做后台解析（注意仅限内测包出现，零密钥公开包自动隐藏）。
2. **是否追加 DeepSeek 官方 `deepseek-v4-pro`（线路七）**：当前 Key 已确认支持 `deepseek-v4-pro`，按需可加。
3. **macOS / iOS 适配**：架构 90%+ 可复用；macOS 可补 `electron-builder.json` 的 `mac` 目标并经 GitHub Actions `macos-latest` 出 `.dmg`；iOS 需 Capacitor 6 通用化改造 + Apple Developer 账号（TestFlight）或自签方案。
4. **Git 整理与提交**：当前工作区自 `f5b2892`（`v0.6.0`）以来积累了 `v0.7.0 → v0.8.6` 的完整改动，若需做版本 commit 或推送 GitHub，建议核对 `.gitignore` 严格排除所有密钥、构建产物与 `.local-data` 后统一归档提交。
