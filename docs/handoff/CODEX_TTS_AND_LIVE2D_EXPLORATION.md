# Codex 探索任务单：TTS（语音合成）与 Live2D（动态立绘）技术可行性调研

> **任务性质**：纯技术探索与架构可行性调研（**Exploratory Spike / Research Only**）  
> **核心原则**：**近期未验证稳定前，绝不接入生产主线**。严禁在本任务中修改业务源码、契约、数据库迁移、依赖锁文件或发行构建脚本。  
> **制定日期**：2026-12-09｜**参照基线**：`v0.8.8` / 契约 `0.3.0` / 故事 `v23.4`（Local-First v0.2）

---

## 一、背景与硬性前提（请先核实代码现状）

《哀鸿 · 雪落无声》是一款**单故事、Local-First（无自建中心后端服务器）、玩家自备密钥（BYOK）**的清初历史向互动叙事游戏，现已覆盖四端运行环境：
1. **Windows Electron 便携版**（`frontend/electron/main.mjs`，`app://` 自定义协议、`safeStorage`、`node:sqlite`）
2. **macOS Electron（`arm64` / `x64`）**（`.dmg` / `.zip`）
3. **Android Capacitor 6 APK**（`frontend/android/variables.gradle`：`minSdkVersion = 22`、`targetSdkVersion = 34`、`CapacitorHttp`、`@capacitor-community/sqlite`）
4. **iOS Capacitor 6（`16.4+` WKWebView）**（与 Android 共用 `frontend/src/platform/capacitorNativeHost.ts`；因 WKWebView/Safari 不支持 OGG Vorbis，音频需走 `.m4a` 或原生兼容格式）

### 本项目不可妥协的红线（新能力必须顺应，不能反向破坏）
- **可见性与防剧透硬锁（R14 / R15 / R16）**：
  - `behind_wall`（隔墙）、`unknown_voice`（未辨身份声源）、`offstage`（不在场）**绝对禁止**显示现场立绘或泄漏身份；`CharacterStage.tsx` 在离开 `face_to_face` 时会立即卸载立绘（零退场残影）。
  - 声音同理：`unknown_voice` 阶段绝不能通过固定角色音色提前向玩家剧透“门外/墙后就是林翩翩”。
  - 不允许因外部语音或渲染错误阻塞核心阅读、存档事务或回合提交（断网/超时/WebGL 异常必须可无感降级回纯文 + 静态立绘）。
- **设计系统与阅读优先（`DESIGN.md`）**：
  - 宣纸书卷连续阅读为主，绝不做成二次元直播间或聊天气泡；
  - 戏台为深墨松青底（`#15231B`），立绘发丝/衣缘/金钗需防融边与黑边；
  - 必须完整尊重系统 `prefers-reduced-motion` 与应用内「减弱动效」开关；
  - 移动端需适配「三态可拉动宣纸书卷（`balanced` / `reading` / `gaze`）」与前后台切换挂起/恢复。
- **保密与开源仓库合规**：
  - 本仓库托管于公开仓库，严禁提交密钥；第三方 SDK 许可（尤其是 Live2D Cubism SDK 闭源核心库分发条款）必须单独做合规审查。

---

## 二、允许与禁止范围（严格遵守 `AGENTS.md`）

- **可读取范围（只读审计）**：
  - 契约与端口：`packages/contracts/src/public.ts`、`packages/contracts/src/internal.ts`、`packages/contracts/src/ports.ts`
  - 引擎侧：`packages/engine/src/domain/presentation.ts`、`packages/engine/src/domain/stage.ts`、`packages/engine/src/narrative/writer.ts`、`packages/engine/src/providers/index.ts`
  - 前端与宿主侧：`frontend/package.json`、`frontend/electron/main.mjs`、`frontend/capacitor.config.ts`、`frontend/src/platform/capacitorNativeHost.ts`、`frontend/src/presentation/audioEngine.ts`、`frontend/src/presentation/AudioBar.tsx`、`frontend/src/presentation/CharacterStage.tsx`、`frontend/src/presentation/director.ts`、`frontend/src/reader/StoryBlockRow.tsx`、`frontend/src/reader/NovelReader.tsx`、`frontend/public/media/v0.1/manifest.demo.json`
  - 规范文档：`AGENTS.md`、`PRODUCT.md`、`DESIGN.md`、`docs/tasks/06_P_资源接入约定.md`、`docs/tasks/08_场景样例与验收矩阵.md`、`docs/handoff/MAC_AND_IOS_BUILD_GUIDE.md`
- **禁止改动的文件/目录**：
  - **严禁**修改 `packages/`、`frontend/src/`、`frontend/package.json`、`package.json`、`package-lock.json`、`tests/`、`哀鸿·雪落无声_v*/` 及任何构建/发版脚本。
  - **严禁**安装新 npm 依赖或改动本地配置。
- **唯一允许产出的文件**：
  - 调研报告：`docs/handoff/RESEARCH_TTS_AND_LIVE2D_FEASIBILITY.md`
  - （如需运行只读测量/探针脚本，用完清理或仅保留结果数据在报告中，不留临时脚本在仓库根目录。）

---

## 三、探索主题 A：TTS（语音合成）深度调研

请围绕“**历史叙事游戏的听感、成本、四端可用性与延迟**”展开评估，禁止只停留在概念介绍：

### A1. 业务作用域与剧本适配核查
1. **朗读范围划分**：对比以下三种模式的技术复杂度与体验收益：
   - **仅重点角色对白**（如 `kind === "dialogue"` 且 `speaker.identity_confirmed === true` 的林翩翩 / 老林头等 `PublicNpcRoleSchema` 角色）；
   - **全对白 + 未知声源占位策略**（当 `identity_confirmed === false` 时如何处理，防止声线剧透 R15）；
   - **兼顾旁白**（第二人称「你」叙事的朗读违和感与费用/延迟放大倍数评估）。
2. **清初古风文本前处理风险**：
   - 核查 `StoryBlockRow.tsx` 的 `formatDialogueLine`（「」引号包裹）与长句节奏；
   - 梳理人名/地名/古词多音字与误读高发点（如「方知宥」「痘神庙」「顺治」「多铎」「咯吱」等），评估正则词典替换 / SSML / 提示词控制停顿与气口的可行性；
   - 评估情感/语气标签是否需要由后台解析器（Extractor）轻量附带，或完全仅凭上下文语义合成。

### A2. 技术路线对比（覆盖 4 端 + Local-First）
必须对以下 3 类路线逐一核查**跨端真实限制、音频格式、延迟、体积、成本**：
1. **云端 BYOK TTS API（延续当前大模型 BYOK 模式）**：
   - 调研主流接口协议：OpenAI `/v1/audio/speech` 兼容格式、MiniMax Speech、Fish Audio / CosyVoice / 火山 / 智谱 / ElevenLabs 等；
   - **核心技术断点核查**：
     - 当前 `packages/contracts/src/ports.ts` 的 `HttpTransport.request()` 仅返回 `{ status, headers, text: string }`，且 `frontend/src/platform/capacitorNativeHost.ts` 中 `CapacitorHttp.request` 写死了 `responseType: 'text'`；
     - 评估四端接收二进制音频（`ArrayBuffer` / Base64 / Chunked Streaming / MediaSource）与播放格式兼容性（重点：iOS WKWebView 对 MP3 / AAC `.m4a` / WAV / OGG Opus 的原生解码支持差异，参考 `audioEngine.ts` 现有 `.ogg → .m4a` 机制）；
     - 评估密钥继续走 `SecretStore` 与日志脱敏、以及玩家需要同时配置 LLM + TTS 两套密钥的上手门槛。
2. **端侧本地 / 系统内置 TTS（零边际费用、可离线）**：
   - **浏览器 / WebView `window.speechSynthesis`**：逐端核查 Windows Electron、macOS Electron、Android Chrome WebView（特别是国内常见 ROM 缺失 Google TTS / 无内置中文高拟真语音的现实问题）、iOS WKWebView 的支持度与音色上限；
   - **端侧离线轻量神经 TTS（ONNX / WASM / 原生插件，如 Sherpa-ONNX / Piper / Kokoro 等）**：量化评估模型体积对包体（当前 APK ~46 MiB、EXE ~107 MiB）的影响、Android 中低端机（`minSdk 22` 起）内存占用与首字延迟（TTFA）、以及仅靠纯文本在本地能否发出贴合古风人物的语气（避免机器腔破坏沉浸感）。
3. **桌面伴生本地服务端模式（可选补充）**：如 Windows/macOS 连接玩家本机运行的 GPT-SoVITS / Fish Speech / CosyVoice HTTP 服务（说明移动端不适用边界）。

### A3. 与现有阅读流与音频系统的整合评估
- **四声道协同**：在 `audioEngine.ts` 现有 `bgm` / `ambience` / `sfx` 基础上新增 `voice` 通道时：
  - BGM / 环境音自动闪避（Ducking）与恢复策略；
  - `visibilitychange` 退后台、切分支（`resetForRouteChange`）、回溯、重新生成（`regenerate_latest`）、点击快进/跳过显文时的语音即时中止与防串音（参考 `requestSeq` 机制）；
  - 逐字显文（`StoryBlockRow.tsx` 当前约 54 字/秒）与 TTS 语速不同步时的体验处理（异步跟播 vs 点击单句朗读 vs 自动连播可开关）。
- **缓存与隐私边界**：回合内/跨回溯的临时音频缓存策略（内存 LRU vs 设备本地缓存），**严禁**写入 SQLite 存档导出包（`exportSaveArchive`）。

---

## 四、探索主题 B：Live2D（动态立绘）深度调研

请围绕“**美术资产现实可行性、跨端 WebGL 稳定性、授权合规与舞台规则适配**”展开评估：

### B1. 现有立绘基线与美术工程壁垒核查
1. 现状确认：`frontend/public/media/v0.1/manifest.demo.json` 中现有 15 张 `967×2160` 静态 WebP（`char_pianpian_exp_01`–`15`，版本号 `winter-sumptuous-v0.6.0`），由 `PresentationCue` 驱动在 `CharacterStage.tsx` 双缓冲淡入切换。
2. **最核心现实约束**：Live2D 无法直接由 15 张扁平化成图 WebP 生成，需要完整图层拆分的 PSD + Live2D Cubism Editor 骨骼/网格/物理/表情绑定（`.moc3` + `.model3.json` + `.physics3.json` + `.exp3.json`）。
3. 对比三条演进路线：
   - **路线 1：标准 Live2D Cubism（WebGL）**（如 Cubism 4/5 Core + `pixi-live2d-display` 或自研轻量 WebGL2 封装）；
   - **路线 2：Spine 2D / 轻量骨骼动画方案**；
   - **路线 3：非 Live2D 的渐进式微动方案（基于现有 WebP 或极简 3~5 层拆件的 Canvas/Shader 呼吸、衣摆微风、眨眼/局部换脸贴片叠加）**。
   对三条路线在**美术制作门槛、返工成本、自然度（清初古装宽袖长袍物理穿模风险）、包体积增量**上做诚实对比。

### B2. 法务与开源仓库授权核查（关键阻断项检查）
- 核查 **Live2D Cubism SDK（`live2dcubismcore` 等专有二进制与 SDK 协议）** 的分发条款：
  - 免费版 / 独立开发者版收入门槛与署名要求；
  - 本仓库为 **GitHub 公开仓库（`cOkieeman/silent-snow`）**，评估 SDK 二进制文件是否允许直接提交进公开 Git 仓库、以及 Electron/APK/IPA 发布时的合规处理方式。

### B3. 四端 WebGL / 性能 / 视觉与生命周期风险
1. **跨端 WebGL 稳定性**：
   - Android WebView（含低中端机型 GPU 差异、`minSdk 22` 环境）与 iOS WKWebView（iOS 16.4+）同时存在 `SnowCanvas`（2D Canvas 雪景）与 Live2D WebGL 上下文时的资源竞争、内存占用、耗电发热与 **`webglcontextlost` 恢复机制**；
   - Electron `app://` 自定义协议加载 `.moc3` 二进制及多张 2K/4K 纹理图集的跨域/流式加载兼容性；
   - Safari / WKWebView 上纹理尺寸上限与 **Premultiplied Alpha（预乘透明）导致暗底白边/灰边** 问题（《雪落无声》为 `#15231B` 深墨松青暗底，白边会极其明显）。
2. **舞台状态机与 UI 壳硬约束**：
   - **PE 手机端三态宣纸书卷**：在 `reading` 态书卷完全遮住戏台或 App 进入后台时，必须暂停 WebGL 渲染循环（停 Ticker / `RAF`）并控制显存，回到 `balanced`/`gaze` 时零黑屏恢复；
   - **R14/R15 瞬间退场**：离开 `face_to_face`（进入 `behind_wall` / `offstage` / `unknown_voice`）或切换存档分支时，画布必须零延时卸载或隐藏，反复切换 50 次不能出现 GPU Texture/Buffer 泄漏；
   - **减弱动效降级**：开启 `prefers-reduced-motion` 或应用内「减弱动效」后自动锁定静态姿势或无缝切回现有 WebP 立绘。
3. **如与 TTS 联动（口型同步）**：评估音频 RMS 振幅驱动 `ParamMouthOpenY` 在古装含蓄对白下的自然度风险（避免对白时嘴部高频机械大张大合像直播皮套人），以及未开启 TTS 时静态表情切换（`.exp3.json`）与现有 `pianpian_expression` 枚举（1–15）的映射设计。

---

## 五、交付标准与「稳定准入闸门（Go / No-Go Gate）」

请在 `docs/handoff/RESEARCH_TTS_AND_LIVE2D_FEASIBILITY.md` 中输出完整调研报告，必须包含以下章节：

1. **现状核实摘要**：基于代码实读列出当前 `PresentationCue`、`audioEngine.ts`、`CharacterStage.tsx`、`HttpTransport` / `CapacitorHttp` 与四端构建链路的真实制约点（标注文件路径）。
2. **TTS 专项评估矩阵**：对比「云端 BYOK API / 系统 `speechSynthesis` / 端侧神经 TTS / 桌面本地服务」四条路线在四端可用性、延迟、包体、费用、古风音质、断网降级、防剧透适配上的优劣；明确 `HttpTransport` 与 `audioEngine.ts` 未来若接入所需的最小架构改动点。
3. **Live2D 专项评估矩阵**：对比「Live2D Cubism / Spine / 现有 WebP 分层微动过渡」在美术依赖、授权许可风险、WebGL 稳定性（Android/iOS/Electron）、暗底边缘渲染、包体性能上的优劣。
4. **近期是否建议立项 & 优先级建议**：明确给出推荐排序（例如：是否建议先做轻量可控的点读式云端 BYOK TTS PoC、而 Live2D 因 PSD 资产与 Cubism 授权/移动端功耗问题暂缓或先走微动替代方案），并列出需要**用户/编剧/美术侧提前拍板的决策清单**。
5. **量化准入门槛（稳定才允许进入主线）**：分别定义 TTS 与 Live2D 在独立 Spike 分支中必须跨过的硬性稳定性指标（延迟、崩溃率、内存/包体增量上限、退后台恢复、R14/R15/R16/R23 零回退验证）。
6. **后续可选 Spike 方案草案（仅设计，不实施）**：如果未来用户批准立项，给出「独立分支 PoC 最小验证方案」的文件影响预估（精确到模块，严格遵守 `AGENTS.md` 目录分工）。

---

## 六、最终回报要求

完成文档编写后，在工作窗口按以下格式简要汇报：
- **结论摘要**（TTS 与 Live2D 各自的核心结论与推荐路线）；
- **关键阻断点与风险 Top 5**（区分技术卡点 / 美术卡点 / 商业与开源法务卡点）；
- **需用户拍板的决策项**；
- **改动清单**（仅允许新增 `docs/handoff/RESEARCH_TTS_AND_LIVE2D_FEASIBILITY.md`，并确认其余生产目录 `git status` 零新增改动）。
