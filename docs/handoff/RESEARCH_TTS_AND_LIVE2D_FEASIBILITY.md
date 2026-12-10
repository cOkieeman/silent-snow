# 《哀鸿·雪落无声》TTS 与 Live2D 四端可行性调研

2026-12-09 · Local-First v0.2 · 工作树 `main@7501c01` · 客户端 0.8.8 / 契约 0.3.0 / 故事 v23.4

**主线维持连续阅读与静态立绘。** 若批准一次独立试验，优先验证**已确认身份的重点角色单句点读**。桌面先用一种云端 BYOK 协议，同时用系统中文声线作听感和延迟对照，再过两种移动宿主。Live2D 暂缓立项。当前可交付的立绘是完成度较高的静态差分，决定是否值得重制的第一份证据，应是美术认可的一组分层原画及绑定样片。

本次只读核对源码、公共夹具、素材及现有发行文件元数据，并查阅厂商与平台文档。下文分别标出实际文件大小、估算和拟定门槛。未调用语音服务，未下载模型或 SDK，未生成动态样片，未运行构建或实机负载测试。四端支持表示有相应宿主或技术路径，实机结果均待测。

## 1. 现状核实

| 已读来源（仓库相对路径） | 对本项目的直接约束 |
|---|---|
| `AGENTS.md`、`PRODUCT.md`、`DESIGN.md`、`docs/handoff/CODEX_LOCAL_ENGINE_ALIGNMENT_v0.2.md`、`docs/handoff/CODEX_TTS_AND_LIVE2D_EXPLORATION.md` | 本地事务是世界事实的唯一来源；演出消费公开投影。产品、协作约定和旧交接单保留了 v19/v20 故事表述，本次按当前常量与实际打包资源 v23.4 审计。设计要求深墨松青 `#15231B`、长文优先、减弱动效及 PC/PE 两种布局。 |
| `docs/tasks/06_P_资源接入约定.md` §§1–5、`docs/tasks/08_场景样例与验收矩阵.md` §§3–6 | 稳定资源 ID 与批准时点分开，公共 manifest 只放加载所需资料。S03 明确区分“隔墙认得声音”和“未知声源”。预载、点读、眨眼均无 CG 曝光含义。 |
| `packages/contracts/src/public.ts` L17–25、39–44、66–97、170–197、259–285 | `StoryBlock` 带回合、候选、块 ID；`speaker` 可省。已确认者的 `speaker_id` 可省，未确认者只公开“未知声源”。`PresentationCue` 仅有 background、character_stage、cg、bgm、ambience、sfx 六类，受局、分支、版本、块锚点与可见性校验。公开接口含 `exportSaveArchive`，没有语音合成或 Live2D 渲染指令。 |
| `packages/contracts/src/internal.ts` L19–29、56–82；`packages/engine/src/narrative/writer.ts` L23–57、263–281；`packages/engine/src/domain/narrative.ts` L145–153 | `PublicNpcRoleSchema` 定义在 **internal** 中，老林头属于该枚举，林翩翩另用 `pianpian`。Writer 允许缺省说话者，当前块无情绪/语音字段。投影给林和守卫稳定 ID，部分已知配角只有公开称谓。前端只能使用该块的公开身份，不取 Writer 草稿、Extractor、待答提问人推断或 Reflection。 |
| `packages/engine/src/domain/presentation.ts` L6–45；`packages/engine/src/domain/stage.ts` L12–25 | 最后一个正文块作 cue 锚点，当面且身份已知才批准白名单差分；场外、导语等另有拦截。舞台快照可沿用已获准的 active_stage，非当面投影角色为 null。CG 是独立的回合末批准及曝光流程。 |
| `packages/contracts/src/ports.ts` L12–33；`packages/engine/src/providers/index.ts` L76–109、227–238、327–360、398–456 | `HttpTransport.request` 只回状态、headers、text；`StorySourceLoader.readBytes?` 读本地故事资源，不能代替网络传输。模型服务按 writer/extractor、端点管理凭证，对文本响应解析 JSON，并有正文长度、重试与诊断策略。直接将音频塞给该服务会碰到解析、限长及重复计费问题。 |
| `frontend/src/reader/StoryBlockRow.tsx` L52–61、113、137–188、319–328；`frontend/src/reader/NovelReader.tsx` L143–208、264–292；`frontend/src/presentation/director.ts` L81–115、146–157、189–215 | `formatDialogueLine` 对已有引号或起始括号保留原文，否则外包「」。逐字速度是 `max(54, 字符数/2.6)`，长块约 2.6 秒显完，点击可立即显完。Reader 分别报告已显、可见、读历史、所在路由。导演实际排队的是 CG show；当前 routeKey 只有局与分支，同支换候选不会触发换路清理。 |
| `frontend/src/presentation/audioEngine.ts` L34–139、350–435、453–496、508–589、769–807；`frontend/src/presentation/AudioBar.tsx` L35–100、145–188 | 两个循环轨有独立 `requestSeq`；SFX 单次播放；文件播放用 HTMLAudio，合成底音另走 Web Audio。栏位传三轨增益和总静音；后台暂停、前台恢复循环，换路仅清 SFX 去重、停 SFX 和清理淡出轨。AudioBar 的选曲可参考公开正文；该启发式不适合识别说话者。 |
| `frontend/src/presentation/CharacterStage.tsx` L38–55、177–241、325–360；`frontend/public/media/v0.1/manifest.demo.json` L2–214 | 15 张 `char_pianpian_exp_01…15` WebP，均为 967×2160、焦点 (0.53, 0.17)、版本 `winter-sumptuous-v0.6.0`，文件合计 **3,769,170 B（3.59 MiB）**。舞台预解码、双缓冲淡入，进入当面后还预热最多 6 张。离开当面，外层条件同次渲染摘掉两层图。当面时预览可覆盖正式资源；ID 为空时还会回退到同路上次立绘或常态 01；这是动态层必须另设授权检查的边界。预解码 helper 在失败时也 resolve，不能用它证明模型已成功出首帧。 |
| `frontend/src/shell/MobileShell.tsx` L53–60、267–282、315–360；`frontend/src/shell/DesktopShell.tsx` L514–533；`frontend/src/presentation/SnowCanvas.tsx` L25–45、66–100；`frontend/src/design/motion.ts` L96–129 | 设计中的 balanced/reading/gaze 在移动实现中分别由默认布局、长文展开/键盘让位、`hideUi` 等组合表达，舞台可常驻 DOM。雪景是 2D Canvas、20/42 粒、DPR 上限 2；hidden 时跳过绘制但仍排 RAF。现有偏好允许“完整动效”覆盖系统减弱，新动态层需显式检查系统与应用任一减弱信号。 |

### 四端宿主与包体基线

| 宿主 | 已有链路与限制 |
|---|---|
| Windows | `frontend/package.json` L4–21、28–52 声明 Electron 35 系列；`frontend/electron-builder.json` L4–39 是 `asar:false`、Win x64 portable。已有 0.8.8 绿色便携 EXE **112,118,863 B / 106.92 MiB**。主进程 `node:sqlite`、原生 fetch，窗口 contextIsolation 开启、nodeIntegration 关闭。 |
| macOS | 同一 Electron 主进程，arm64/x64 分别配置 DMG、ZIP，原生组件需要两种架构。公开 Apple 指南说明 ad-hoc 签名与未签名 IPA 的限制。现有 release 目录可见 0.8.7 双架构 Mac 包，不能代替 0.8.8 的真机验收。 |
| Android | Capacitor 6 + native SQLite；`frontend/android/variables.gradle` L2–4 为 min 22、compile/target 34。API 下限不能证明 WebView 版本、中文 TTS 引擎、GPU 驱动可用。0.8.8 release APK **48,398,712 B / 46.16 MiB**。 |
| iOS | Capacitor 6 + WKWebView，与 Android 共用原生宿主。`frontend/scripts/sync-ios-version.mjs` L27–46 设 16.4；移动引擎的构建目标含 chrome100/safari16。当前目录可见 0.8.7 未签名 IPA，四端性能需使用各自实际安装环境重新取样。 |

配置与宿主依据另见 `frontend/capacitor.config.ts` L7–26（开启 CapacitorHttp、Android 禁混合内容）、`frontend/src/platform/capacitorNativeHost.ts` L221–305、651–668、`frontend/electron/main.mjs` L72–81、248–343、603–610、1144–1200，以及 `docs/handoff/MAC_AND_IOS_BUILD_GUIDE.md`。包体只取 `frontend/release/` 既有文件的字节数；该指南中的旧故事版本以当前契约和 manifest 校正。

## 2. TTS 专项评估

### 2.1 哪些文字可以读

| 模式 | 选择依据、听感收益与代价 |
|---|---|
| 重点角色点读（首选） | 仅取当前已采用、已显露、可见的公开 `dialogue`。必须 `identity_confirmed === true`；例如精确匹配林的公开 ID，老林头在无 ID 时按审定的完整公开称谓匹配。每一块独立判断。用户点哪句就读哪句，单请求、易撤销，适合先判断声线是否像人物。 |
| 全对白 | 还需处理已知配角、无说话者、身份矛盾和未辨声源。缺省跳过；若编剧批准，全游戏共用同一中性读者声，不带角色音色、性别提示、角色专用韵律或同角色缓存。隔墙**已经认声**的对白可沿用公开音色，画面仍无脸；`unknown_voice` 与块身份冲突时保守静音。仅被旁人提及不唤起该角色声音。 |
| 对白加旁白 | 第二人称“你”持续替玩家叙述，节奏明显慢于默读；需单独试听旁白声线，允许随时停止。扩大外发文本和计费，等待段数也更多。首期排除旁白、玩家输入、场外、骰点、系统提示和未采用候选；连续朗读须另行选择开启。 |

**量级有多大。** 只读统计 `packages/contracts/src/fixtures/public.json` 四组的 `expected.latest_blocks`，S02 已知对白 7 个 UTF-16 单位，S03 未知对白 6 个，S01 旁白 60 个。若给未知声源配中性朗读，三种模式合计为 **7 / 13 / 73**；旁白方案相对点读约 **10.4 倍**。这些是极短的协议夹具，无法外推玩家整局账单。实际应按每轮选中且未命中缓存的文本统计。固定语速下朗读时间近似随字数增长；首音延迟还取决于网络、断句与是否等完整响应。例如，假设每秒 4 个汉字，一段 80 字约读 20 秒，显文约 1.5 秒，两者无需锁步。

**送入语音的文本。** 用原始 `block.text`，剥离一对完整外层引号；保留句内引语、顿号、省略号与问句。以句末与气口分段，长句次分逗号；不把显示名、标签或 UI 包裹符读出来。词典做最长短语精确匹配，只改合成副本。例如“方知宥”的“宥”读 yòu、“多铎”的“铎”读 duó，“痘神庙”“顺治”按整词断开；“咯吱”等拟声词由编剧按场景定读法。对支持发音词典、SSML phoneme/break 的接口使用其明确支持的语法并转义文本；不支持时用标点或厂商允许的发音替换。语气提示可尝试“轻声问、句末稍停”等审定模板，只用本句公开内容。首期无需 Extractor 情绪字段；若盲听证明必要，再议可见、可省的演出标签和契约评审。

### 2.2 四条路线与四端

延迟栏是试验安排使用的**工程估算区间**，指短句从点击到首个可听音节（TTFA），含端侧解码；四端均无本项目实测数据。

| 路线 | Windows Electron | macOS Electron | Android Capacitor | iOS Capacitor | 延迟、包体与体验取舍 |
|---|---|---|---|---|---|
| 云端 BYOK | 主进程收 bytes，经窄 IPC 播放 | 同链路；另测钥匙串、首击授权 | 原生 HTTP 整段 Base64 跨桥 | 同桥，另验首击、声路中断和解码 | 规划 0.6–3 s，弱网可超过超时；无需模型随包，按字符/字节/时长等付费。古风表现可控但须盲听。断网或无 Key 跳回阅读。只给供应商当前准读文本与公开音色。 |
| 系统语音 | 探测已装中文 SAPI/系统语音在 Electron 中实际可枚举、可发声 | 单测两架构、系统中文音色及首次枚举 | **不能依赖 Android System WebView 的 Web Speech**；未来需单独原生 `TextToSpeech` 桥。国内 ROM 可能无可用中文引擎/离线语言包 | WKWebView 探测 Web Speech，可考虑原生 AVSpeechSynthesizer 兜底；声音取决于设备下载 | 已装本地音色热态暂估 0.1–1 s，冷启另计；应用不携权重，系统语言包另占空间。只允许本地声线才可称离线。没有中文则关闭此路线。适合作中性辅助朗读；系统声线不承诺同角色跨设备一致。 |
| 端侧神经 TTS | ONNX CPU/原生或 WASM 可试 | 原生需 arm64/x64，WASM 需核运行时性能 | 设备 ABI、RAM、温控、旧 WebView 的 WASM/SIMD/线程能力各异 | 原生运行时需签名，WASM 的内存、线程及中断在最低版本单测 | 冷启暂按 1–8 s 以上、热态 0.3–3 s、低端额外 RSS 100–350 MiB 规划，均待测。离线零按次费用，模型、词典、ABI 与声线许可另算。古词拟音和语气受模型/说话人限制；不能从文本凭空获得角色演技。 |
| 桌面伴生服务 | 玩家自行运行兼容的 GPT-SoVITS / Fish Speech / CosyVoice，在 loopback 调用 | 同理，查模型、CPU/Metal 支持及两架构 | 手机 localhost 指本手机 | 同左；连电脑另需网络、权限并持续开机 | 热态暂估 0.3–3 s，冷载可能数十秒。客户端几乎只增适配器，外部模型/运行时及 RAM、GPU、自行维护成本由桌面承担。声音取决于参考素材及使用权。服务掉线即静音，只做已有服务的可选连接。 |

系统语音按 `getVoices()` 首次及 `voiceschanged` 后枚举中文，核 `localService`、首句 start/end/error 和飞机模式；Android 原生还需检查初始化、语言可用性和离线音色。系统发声通常取不到可分析的 PCM，也未必服从网页的增益，后台停声与音量需逐端实听。[Web Speech 兼容数据](https://github.com/mdn/browser-compat-data/blob/main/api/SpeechSynthesis.json) · [Android TextToSpeech](https://developer.android.com/reference/android/speech/tts/TextToSpeech) · [桌面伴生服务接口示例](https://github.com/RVC-Boss/GPT-SoVITS/blob/main/api_v2.py)

从公开文件清单看，Piper 中文 huayan medium 权重约 **60.3 MiB**（相当于现 APK 的 131%、EXE 的 56%；该音色模型卡标记数据许可 Unknown）；可用 sherpa-onnx 加载的中英 Melo 模型 int8 约 **51 MiB**、浮点约 **162.5 MiB**；Kokoro 社区 ONNX 导出的量化文件约 **82–88 MiB**、浮点约 **310.5 MiB**。这些数字仅指权重，安装包压缩率、运行时、词典、解码工作区及实际 RSS 另测。若要探索，采用按需独立模型包、明确删除入口与断网验收，通过许可筛选后再选型。[Piper 文件清单](https://huggingface.co/rhasspy/piper-voices/tree/main/zh/zh_CN/huayan/medium) · [模型卡](https://huggingface.co/rhasspy/piper-voices/blob/main/zh/zh_CN/huayan/medium/MODEL_CARD) · [Melo](https://huggingface.co/csukuangfj/vits-melo-tts-zh_en/tree/main) · [Kokoro](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/tree/main/onnx)

### 2.3 云端接口、传输与费用

| 供应商 | 请求与回应 | 本项目的选型影响 |
|---|---|---|
| OpenAI / 兼容实现 | Bearer + JSON `POST /v1/audio/speech`，默认 MP3 音频字节，可选 AAC/WAV/PCM 等；支持的 model、voice、instructions 随服务变化 | 首轮只验证一套固定端点、音色、模型与 MP3。兼容聊天的服务不一定开通语音。传统 tts-1 不支持 instructions。[接口](https://developers.openai.com/api/reference/resources/audio/subresources/speech/methods/create) |
| MiniMax Speech | `/v1/t2a_v2` 非流式可返回 JSON 内的 HEX 音频；有发音词典、停顿及流式选项 | HEX 约为原字节的 2 倍；现有文本传输理论可装小响应，仍须独立限长、解码，不能送 LLM JSON 解析器。[接口](https://platform.minimax.io/docs/api-reference/speech-t2a-http) |
| Fish Audio | `/v1/tts` 接受 JSON/MessagePack 等，按指定格式返回音频，可分块 | 核对音色引用和编码，首轮按整句接收；参考音频有单独权利与外发范围。[接口](https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech.md) |
| 阿里云 CosyVoice | DashScope WebSocket 发任务、续文本、结束任务，回二进制音频帧，区域和鉴权相配 | 当前端口是一次 HTTP 请求。若选 WSS，需有序帧、原生/主进程握手鉴权和主动关闭；浏览器 WS 不能任设鉴权头。[协议](https://www.alibabacloud.com/help/en/model-studio/cosyvoice-websocket-api) |
| 火山引擎 | V3 单向 HTTP 分块或 SSE，有资源 ID、鉴权和音色配对；支持 MP3、PCM、ogg_opus 等 | 按供应商事件边界解包；iOS 最低档优先 MP3，不能把 HTTP 数据块直接交给 Audio 元素。[接口](https://www.volcengine.com/docs/6561/1598757) |
| 智谱 GLM-TTS | `/api/paas/v4/audio/speech` 非流式可取 WAV；流式可回 SSE、Base64 PCM 及采样率 | WAV 整句可试，裸 PCM 需采样率、位宽和声道才能封装或送入 AudioBuffer。[接口](https://docs.bigmodel.cn/cn/guide/models/sound-and-video/glm-tts) |
| ElevenLabs | `/v1/text-to-speech/{voice_id}`、`xi-api-key`、可选 output_format，默认 MP3 44.1 kHz/128 kbps | 凭证头、voice ID、订阅可用格式均需单独适配，试听中文后再决定。[接口](https://elevenlabs.io/docs/api-reference/text-to-speech/convert) |

预算应按供应商**实际计费单位 × 未命中缓存的请求量**计算。例如 OpenAI tts-1 每百万计费字符 US$15，1,000 个计费字符约 US$0.015；MiniMax 国际同步 Turbo/HD 示例为 US$60/100 每百万计费字符。Fish s3-pro 示例为每百万 UTF-8 **字节** US$15，1,000 个三字节汉字约 US$0.045。模型、地区、套餐与用量口径应在立项时复核。点读前明确“这句话将发往所选服务并可能计费”，提供独立设置、预算/用量与删除 Key；不把 LLM Key 自动发送到 TTS 域名。无凭证可跳过整个语音设置。[OpenAI 价格](https://developers.openai.com/api/docs/models/tts-1) · [MiniMax 价格](https://platform.minimax.io/docs/pricing/overview) · [Fish 计量](https://docs.fish.audio/developer-guide/models-pricing/pricing-and-rate-limits.md)

**最小架构改动。** 保留现有 LLM 的文本 `request()`。独立演出服务使用窄的二进制能力，如 `requestAudio → {bytes, mime}` 加超时、取消和响应上限；C 组仅在跨宿主确需共享时于 `ports.ts` 定义可选并行接口。渲染层只提交本句的公开选项，不获取密钥或任意网络代理能力。桌面主进程保管凭证、核对配置的目的端，经受限 preload/IPC 返回字节；Electron 目前在 `main.mjs:342` 调的是 `res.text()`。移动宿主当前写死 `responseType:'text'`、默认 90 s，signal 只在 await 前后检查；将音频当 UTF-8 文本再转回字节会造成损坏。

Capacitor 6 原生 `arraybuffer/blob` 路线实际会把完整数据编码成 Base64 跨桥，长度至少为 `4×ceil(N/3)`，峰值还包含原始、字符串、解码与 PCM 副本。首期限制单次合成 ≤120 个字符（更长对白按气口分句）、音频文件字节 ≤2 MiB（Base64 编码前）、总时限 5 s；有 Content-Length 时及早拒绝，缺失或不可信时由原生读取上限终止。仅在 JS 解码前检查，不能保护原生进程。按 MIME、音频签名、真实解码三步识别 JSON 错误页或截断流。HTTP 在网络上分块不等于 JS 收到渐进音频；后续若做首包播放，应单独验证原生分帧、背压和物理取消。[Capacitor Android 6 实现](https://github.com/ionic-team/capacitor/blob/6.x/android/capacitor/src/main/java/com/getcapacitor/plugin/util/HttpRequestHandler.java) · [iOS 6 实现](https://github.com/ionic-team/capacitor/blob/6.x/ios/Capacitor/Capacitor/Plugins/HttpRequestHandler.swift)

四端先用 MP3；有容器与 codec 信息时可用 AAC-LC/MP4（.m4a），短 PCM WAV 可作兼容样本。ADTS AAC、裸 PCM、.m4a 不能只靠改扩展名互换。Electron/Android 也要测版本与解码器。iOS 16.4 不能把 Ogg/Vorbis 或 Ogg/Opus 当基线；WebKit 在 iOS 18.4 才加入这两种 Ogg 组合。iPhone 的 Managed Media Source 到 17.1 才引入，不用 MediaSource 做四端公共必需能力。现有 `audioEngine.ts:88–116` 的能力探测与 `.ogg → .m4a` 是选择打包好的伴生文件（磁盘核到 11 对），并不转码云端字节。点读手势内同步解锁 AudioContext；异步返回后以真机可听结果核验静音键、音频焦点、中断及蓝牙/扬声器。[WebKit 18.4](https://webkit.org/blog/16574/webkit-features-in-safari-18-4/) · [WebKit 17.1](https://webkit.org/blog/14735/webkit-features-in-safari-17-1/)

**密钥前置条件。** 桌面 `DesktopSecretStore.seal` 在 safeStorage 不可用或失败时可写 `enc:'plain'`；移动 `createMobileSecretStore` 在缺 SecureStoragePlugin 时回退 Preferences，包声明有 Preferences。接口名不能证明设备已启用安全存储。TTS 须区分会话使用和“记住”，仅在实际加密成功时持久化，按服务、端点与槽位隔离 Key，换域重新授权；不具备条件可用会话 Key 或系统本地声线。凭证只用于允许的 HTTPS 目的端，拒绝带凭证的跨源重定向；桌面 loopback 作为单独的显式本地配置。请求日志只记路由类别、耗时、状态和字节数，不记录完整 URL 参数、头、正文、音频、错误响应或私有上下文。使用合成假 Key 检验诊断、备份与导出。

### 2.4 与阅读、混音和缓存协同

1. **触发与停止。** 人声是本机一次性演出通道 `voice`，点读按钮只在完整呈现的合格块启用。可选异步跟播将来只排“已采用 + 当前可见 + 已显完 + 非读历史”的块；自动连播另有总开关，默认关。跳过显文立即结束本次语音/自动排队，手动点读事件与跳显事件分开。CG、下一段显文、玩家输入和提交永远不等音轨或系统的 end 事件。新增语音不会增加 `PresentationCue.channel`。
2. **失效。** 独立单调序号绑定局、分支、回合、候选、块、文本摘要与当前公开身份；相同缓存键的连续点击共用一个在途合成，只更新播放意图，不再次发单。请求返回、解码完成、调用 `play()`/`speak()` 之前以及在异步播放回调里逐次复查。换句、静音、切界面、锁屏、`backtrack_to_turn`、`regenerate_latest`、`adopt_candidate`、`activate_branch` 和切局先令序号失效，再停声、解绑和回收。原生能取消则撤请求；不能物理取消时丢弃迟到结果，不自动重试付费合成，限制并行在途请求。前台恢复只恢复原有循环轨与游标，旧人声不补播。
3. **混音。** 人声真正开始时 BGM 试降 9 dB、环境/合成风声降 6 dB，约 120 ms 渐变；说完、取消或失败约 300 ms 回到**当下**总音量与轨道设置，只允许最新播放令牌恢复增益。保留短 SFX 与主静音，连续点读无反复抽动或重启同曲。现有文件轨调 `HTMLAudioElement.volume`、合成底音调 GainNode，两路径都需测；iOS 若文件轨衰减不生效，试解锁后的同一 Web Audio 增益路径，仍不可控则暂停伴奏并从原位置恢复或禁用该组合。系统 TTS 单独测取消、音量和音频焦点。
4. **缓存。** 首期回合内进程内 LRU（编码音频 ≤8 MiB，单次仅留一份活动解码缓冲），键含路由、候选、块、文本和公开音色、模型、词典版本。切候选/回溯清理，不复用后来确认身份的旧句；逐条撤销 Blob URL、断开 AudioNode。设备磁盘缓存可节省二次点击流量，但会留存剧情、还要处理共享设备、过期、权限和系统备份，因此暂不采用。未来若批准，限应用私有可删除缓存、排除系统备份、按活动路由复核。两种模式均不得进入 SQLite、`exportSaveArchive`、小说导出或编剧诊断。

## 3. Live2D 专项评估

### 3.1 美术交付与替代方案

在 `frontend/public/media/` 的现有舞台素材中，未查到可直接加载的分层 PSD、.moc3、.model3.json、Spine 骨架。**美术是否另有原始分层文件仍待确认。** 扁平 WebP 没有眼睑下的眼球、发丝后的脸、宽袖下的手臂及衣片背面。15 张成图可供对齐表情、轮廓和画风；如果仍要由这些图起步，工作量在重绘遮挡区、人工拆件与绑定。

| 路线 | 美术、自然度与返工 | 四端渲染及边缘 | 包体估算与许可 |
|---|---|---|---|
| Cubism Web | 分件 PSD、遮挡补画、ArtMesh、变形器、参数/物理及表情；导出 .moc3、.model3.json、纹理，按需 .physics3.json、.exp3.json。脸部微表情上限较高，长发、金钗、袖袍、抬手互遮需逐姿校形。首次绑定和换母图返工最大。 | Win/mac 共用 WebGL，核两架构 GPU/软件渲染；Android 驱动、iOS 纹理与内存压力最大。Core + 官方 Framework 或经版本验证的 Pixi 包装。自写 WebGL2 渲染并不会省掉解析 .moc3 所需的 Core。核对贴图 alpha、裁切遮罩与首帧。 | 预算假设单角 **8–25 MiB**（Core/渲染器/压缩图集/模型合计），据真实导出再算；保留静图兜底。Core 专有，Web 框架与包装器许可需分开。 |
| Spine 2D | 同样需要补全分层；骨架、蒙皮权重、网格、图集与表情附件/动画。衣摆少量摆动可控，古装大幅转体易露出纸片关节；自然眼神和嘴形需要更多手工形变。换图通常需重绑或调权重。 | Electron/Android/iOS 可用相应 Web runtime；若使用 WebGL，失上下文、遮罩、PMA、雪景叠绘仍需四端验证；Canvas 路径另查网格/裁切能力与 CPU 消耗。 | 单角暂估 **4–18 MiB**；编辑器版本需与 runtime 匹配，编辑器及 Runtimes 商用条款共同决定分发资格。 |
| WebP 或少量分层微动 | 最低档沿用现有 15 个静态表情；若有审定的 3–5 层，只尝试发梢/衣边一处低幅位移，或人工对齐的眨眼贴片。扁平整图拉伸会让脸、金钗和衣襟一起变形，容易破坏人物观感。重作面部贴片时仍需美术逐帧把关。 | 静态/CSS/Canvas 2D 可复用四端现有合成，不需第二个 GL 上下文；若换 shader 则重回 GL 风险。带白底残边的贴片、错锚及插值重影需在实际深色戏台检查。 | 纯静态 **+0**，极简贴片/分层单角暂估 **0.2–4 MiB**。无 Cubism Core；仍须确认原画改编及成品分发权。仅在美术批准小样后再比较表现收益。 |

上述区间是为一名角色预留的**候选总增量**，没有实际导出样本。纹理压缩、图集数量、现有素材复用和架构均会改变结果。第三方 `pixi-live2d-display` 的公开说明列有 Cubism 2.1/4 Core，不能据此保证 Cubism 5 最新导出特性可用；选定 Editor 导出版本、Core、Pixi、渲染器及 Electron/WebView 后一起锁版。[Cubism 分件指南](https://docs.live2d.com/en/cubism-editor-manual/divide-the-material/) · [第三方包装器兼容说明](https://github.com/guansss/pixi-live2d-display) · [Spine Runtimes](https://esotericsoftware.com/spine-runtimes)

### 3.2 许可与公开仓库

- **开发、编辑与发行分别判断。** Live2D 允许接受专有及开放软件两套协议后免费验证 SDK。Editor FREE 的商用对象、功能限制与 SDK 发行资格分别审查。专有协议 §1.21–1.25、§2.2 将最近财年（无财年则过去一年）商业销售额**低于 1,000 万日元**的一般用户/小企业列为通常可适用豁免的范围；需考虑实际控制企业，不能只报本游戏营收。达到门槛或条件变化要重新核定。[SDK 发行分类](https://www.live2d.com/en/sdk/license/) · [专有协议](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html) · [Editor 许可与版本](https://www.live2d.com/en/cubism/comparison/)
- **本作有 AI 交互，需确认适用分类。** 发行方应向 Live2D 说明单故事、固定模型、无角色导入、BYOK 和各端收费方式，对照 Game / AI・Chatbot（Native）分类。开放无限模型组合或多作品门户等可能构成 Expandable Application，须预审及特殊发行协议，收入豁免不能直接套用。若须签约，官网要求提前办理，计划至少留一个月。[分类与时间](https://www.live2d.com/en/sdk/license/)
- **公开 Git 与成品的边界。** 专有协议 §1.15、§5 限定可再分发清单及成品条件；核所选 SDK 的 RedistributableFiles.txt、附件或书面许可，保留相关声明。官方 Web Samples 不附 Core。公开库 `cOkieeman/silent-snow` 只放自有适配、配置说明、允许公开的源文件及其原许可证；裸 Core、完整 SDK、下载镜像不提交到 Git、公共 npm/CDN 或公开 CI 缓存。若获得成品分发资格，四端由受控构建按固定版本与哈希注入允许原样嵌入的文件，逐个核 EXE、DMG/ZIP、APK、IPA 的文件清单及随附许可。Framework 的 Open Software License、Pixi 包装器许可、角色原画/建模/音色权各自留档。[专有协议 §5](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html) · [开放软件协议](https://www.live2d.com/eula/live2d-open-software-license-agreement_en.html) · [官方 Samples](https://github.com/Live2D/CubismWebSamples#live2d-cubism-core-for-web)
- **署名是可验收的交付项。** 官网所列折扣发行安排将启动/开始画面 Logo、商店介绍中的 Live2D 名称及作品登记等列为 mandatory，制作名单中的标识另列 voluntary；免费豁免者仍需核其适用条款。素材作者、样例模型另看个别标注。Spine 的试用版不授予 Editor 协议 §2 集成权；正式集成方取得相应许可并满足产品条件后，随成品附 Runtime 许可和版权声明，发行给玩家的条件与下游开发者修改运行库的条件不同。[标识指南](https://www.live2d.com/en/sdk/guidelines/) · [Live2D FAQ](https://help.live2d.com/en/sdk/sdk_005/) · [Spine Editor §2](https://en.esotericsoftware.com/spine-editor-license#s2) · [Runtime 协议](https://en.esotericsoftware.com/spine-runtimes-license)

### 3.3 舞台、显存与口型

**授权在渲染之前。** 仅在活动路由、当前已采用快照 `visibility_mode === 'face_to_face'` 且有已批准的非空角色 ID 时加载、显示模型。首次进入可用正式舞台快照，随后只接收合法变更。各 `char_pianpian_exp_NN` 映射美术同锚点的表情文件或附件，例如 06 疲惫、08 苦笑、15 自嘲；15 个编号可登记，当前引擎仅批准 **01/03/06/07/08/09/10/11/14/15**，其余 5 个不自行启用。无 TTS 时依获准 ID 切表情；缺表情则回对应获准 WebP。非当面、换支、空 ID 或权限撤回时同次同步隐藏两层脸与光晕，再释放资源；禁止退场淡出或复用旧路由的一帧。此处静态兜底也必须服从授权，尤其要覆盖 `face_to_face + null` 的现有默认图边界。

**桌面加载。** Electron 的 `app://` 注册了 standard/secure、fetch、CORS 和 stream。显式 MIME、Range/206 实现只识别所列音频；模型 JSON、.moc3 与图集走本地文件的 `net.fetch`。相对 URL 依 `.model3.json` 所在目录解析，保持同源、校验清单/hash/长度，再由 Core 解析字节。PoC 要在真正的 Electron 协议下验证路径转义、大小写、二进制一致、纹理加载失败与重载；Vite 开发页无法代替这项。只有加载器确实要求时才加定向 MIME/Range 支持，无需打开 Node 集成或放开跨源权限。

**移动负载。** 967×2160 的单张 RGBA8 全解码约 **7.97 MiB**；旧/新立绘、雪景、设备像素比和临时缓冲都会增加峰值。RGBA8 图集 2048² 为 **16 MiB**，4096² 为 **64 MiB**，完整 mip 链再加约 1/3，均未含遮罩 FBO、驱动及上传副本。Android API 22 与 iOS 16.4 都不保证特定可用显存。逐设备查询 `MAX_TEXTURE_SIZE` 和可用上下文；移动从单 2K、DPR≤1.5、30 fps 启动，不支持时选低分辨率或静图。脸部淡入与 GL 并行仅至首帧完成，随后释放多余缓冲；雪天和输入法打开时分别测帧时、进程内存、热态与能耗。[WebGL 参数](https://developer.mozilla.org/en-US/docs/Web/API/WebGLRenderingContext/getParameter)

**可见性与恢复。** 默认布局/赏人态且舞台露出才开 Ticker；长文完全覆盖、键盘遮满、PC 收起、CG 全屏或进入后台立即停 Ticker/RAF、物理与口型。仅用 IntersectionObserver 无法判断书卷在上层遮挡，需壳层显式传可见状态，并监听文档/原生前后台。长期隐藏/内存告警释放模型和图集。希望恢复时在 `webglcontextlost` 事件内同步调用 `preventDefault()`，停绘并显示本路由获准的 WebP；收到 `webglcontextrestored` 后重建 shader、buffer、texture、FBO、绑定与参数，首帧就绪再替换。若路由已失效，直接丢弃加载回调。反复丢失则该会话保持静态。系统减弱或应用减弱任一开启，立即停动态与口型，不自动开新上下文。[WebGL 恢复语义](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/webglcontextrestored_event)

**边缘与表演。** 在 `#15231B`、浅宣纸和棋盘格上检查发丝、金钗、袖边，覆盖手机胸像裁切和桌面全身构图。导出时填充透明边缘像素、图集留边；核对源纹理是直通还是预乘 alpha，以及上传 `UNPACK_PREMULTIPLY_ALPHA_WEBGL`、shader、blend 与 canvas 合成是否一致，避免重复预乘或白底污染。脸/簪固定锚点，审查长袖遮手、发饰遮脸、呼吸牵扯五官。[WebGL 像素上传](https://developer.mozilla.org/en-US/docs/Web/API/WebGLRenderingContext/pixelStorei)

口型不作为两个项目的共同依赖。以后只在当面、已确认**当前发声者就是画中人**且 TTS 正在可听播放时，从可取样的 voice PCM 取 RMS，做噪声门、平滑与小幅映射到 `ParamMouthOpenY`。可从上限 0.20–0.30、起落 60/150 ms 盲评；RMS 只表响度，不能区分音素，不能驱动成机械的大开大合。停声/换人归零；旁白、未知声、系统无法提供波形、TTS 关闭时均无嘴部驱动。任何样片须由美术和编剧共同确认自然度。

## 4. 立项顺序、阻断点与待定事项

**优先级。** ① 保持当前静态舞台，若获批准先做不含人物动画的单句点读试验；优先比较一个云端 MP3 服务与现成系统中文声线。② 点读通过四端、盲听和隐私验收后，再讨论全对白；旁白与自动连播各自决定。③ 动态人物先等授权分层稿和美术认可的静态对照；如确有改善意愿，再选一处贴片或一个人工绑定试样。④ 完整 Cubism、Spine、离线模型随包及 TTS 口型联动均暂缓。以上顺序仅供决策，本轮没有启动任一试验。

| 风险 Top 5 | 阻断条件与解除证据 |
|---|---|
| 1 · 技术 / 身份和舞台授权 | 未辨声线、旧候选晚播或空角色 ID 回退到林翩翩，都能提前揭示身份。须用 S02/S03 核声、逐帧核脸，并验证无失效音色请求。 |
| 2 · 技术 / 原生音频与密钥 | 两类宿主均为文本响应，移动跨桥缓冲与弱取消、桌面明文或移动 Preferences 回退并存。须有四端二进制解码、静音取消、密存失败和脱敏证据。 |
| 3 · 美术 / 角色质感 | 客户端只有扁平立绘。须有可用分层、遮挡补画、布料与头饰绑定、母图与样片权属，以及美术/编剧签收。 |
| 4 · 商业与开源法务 | Cubism Core 的公开源码仓与成品发行权不同，游戏/AI 分类、收入档、标识与模型改编权待核；Spine runtime 也有许可。须保留适用许可、成品清单或厂商书面确认。 |
| 5 · 技术 / 四端持续运行 | 手机雪景与 GL 同屏、WKWebView 音频/纹理、低端 ROM、macOS 双架构及锁屏恢复均缺本功能实测。须有最低档、无中文声线、无 GL 和热态完整回退记录。 |

| 谁决定 | 启动相应试验前要定的事 |
|---|---|
| 用户 / 产品 | 首期是否仅点读林翩翩、老林头；未知对白默认跳过还是允许通用朗读；云服务及区域、每局/每月预算、只在会话记 Key 是否可接受；哪些端可先供自愿试用。无网时始终能继续阅读。 |
| 编剧 | 审定角色的年代口吻、语速与气口、专名读音表；签收当面/隔墙已认/未辨三种声线样本；旁白第二人称及连续朗读是否有单独需求。 |
| 美术 / 作者 | 是否实际持有可改编分层 PSD 及授权；愿意重绘哪些遮挡面、谁负责绑定返修；用哪个静态表情作母版，能否接受微动、嘴型幅度和最小改善标准。 |
| 用户 / 权利主体 | 确认项目主体、销售额区间、发行方式与开源边界；选择成品内分发方案、Logo/商店标识与可用角色音色授权。许可或美术投入无法确定时，采用静态演出。 |

## 5. 主线准入门槛

以下都是**拟定阈值，当前通过项为零**。两个功能分别验收；一个通过不为另一个放行。每个拟启用的平台独立出结果，不能用四端平均数掩盖弱端；四端共同开放须四端全部通过。GL/系统声线不支持的设备单列“静态/文字回退通过”，不计入动态/语音成功样本。

**采样条件。** 记录 OS、Electron/WebView 版本、架构、设备 RAM/GPU、音色/模型/词典、网络与素材哈希。含 Windows x64 核显、Mac arm64 和 Intel x64、Android 最低档 API 22（含无中文引擎 ROM）及一台 4 GiB 中端、iOS 16.4 级真机及较新版 iPhone；最低档借不到就标未验证。对照同机器同路线的静态/关语音基线。冷态从进程未启动语音/纹理管线、无音频缓存起算，热态复用已初始化管线但仍使用未缓存的新句/素材。统计按设备和冷/热态拆开，报告 p50/p95 与失败数；失败、超时另计分母。以同版本对照产物测包体差，本任务不执行构建。

### 5.1 TTS

| 闸门 | 试验及通过条件 |
|---|---|
| TTFA、成功率 | 用户点击至外放或音频采样首次非静音音节；不以 HTTP 首字节代替。每设备正常网络（约 50 ms RTT、下行 ≥10 Mbps），20/60/120 字分别做冷、热各 30 次；以最慢一组验收。云热态 p50 ≤1.2 s、p95 ≤2.5 s，冷态 p95 ≤3.5 s；已装系统声线热态 p95 ≤0.8 s。正常网有效点读 ≥99%；另测 250 ms/1 Mbps、401、429、损坏媒体、断网，5 s 内释放等待，主文持续可操作。离线神经另案须热态 p95 ≤1.2 s、冷态 ≤3 s、飞机模式可用。 |
| 取消与混音 | 每设备至少 50 次快速交替点句、同支重生成/采用候选、换支回溯、快进/跳显、熄屏与回前台，包含先取消后到包。停止到无旧声 p95 ≤100 ms、最大 ≤200 ms；已失效响应新起播 **0** 次。主静音优先；恢复增益 ≤500 ms，同曲播放位置连续、系统中断后旧句不补播。 |
| 负载与稳定性 | 每设备 200 次请求/播放/取消及 30 分钟阅读，应用崩溃、WebView 重载、存档失败均 **0/200**；记录样本数，不据此承诺总体零崩溃。云/系统相对基线峰值内存 ≤32 MiB（桌面合计宿主/renderer），结束空闲 30 s 后 ≤5 MiB；主包各端增量 ≤2 MiB。离线路线单独要求基础包增量 ≤2 MiB、可选模型/运行时交付 ≤80 MiB、移动额外内存峰值 ≤160 MiB，否则维持实验。 |
| 历史听感、费用与隐私 | 至少 30 句含专名/古词、长短问句及停顿，3 名听者含编剧盲评；专名表正确 100%，可懂度与人物贴合度中位数各 ≥4/5，任何可辨身份的未知声线均失败。相同块连点/缓存回放不新增计费请求；达到预算上限或未同意外发时，云端请求数必须为 0；已同意外发但缺安全存储时，只允许用户选择会话凭证。用可检索的测试凭证/音频标记检查日志、系统回退存储和受控导出（含解包后归档），密钥/音频泄漏 **0**。 |
| 不影响主流程 | 故障注入时可立即继续阅读/输入，朗读事件导致的状态/会话版本、骰值、分支、世界时间、CG 回执变化 **0**。同一夹具禁声/有声的正式投影与存档逻辑内容相同，忽略导出加密的随机字节差异。 |

### 5.2 Live2D 或替代微动

| 闸门 | 试验及通过条件 |
|---|---|
| 首帧、帧时与包体 | 授权后先出当前静态，再替换已绘制首帧；20 次冷载和 50 次往返，动态首帧 p95 桌面 ≤500 ms、手机 ≤1 s；允许可见时空白/黑屏帧 **0**。雪景同开、含滚动/打字，连续测 10 分钟。30 fps 目标下移动帧间距 p95 ≤36 ms，桌面 60 fps 目标 p95 ≤20 ms；输入到回显 p95 相对静态增加 ≤16 ms。压缩包净增量每端 Cubism/Spine 单角 ≤12 MiB，贴片路线 ≤4 MiB。 |
| 显存与泄漏 | 每设备跑 50 次当面→隔墙/未知/不在场→当面并交替切支，另跑 30 分钟。相对静态峰值移动 PSS/footprint ≤80 MiB、桌面进程组 ≤120 MiB；已分配 GL 纹理/FBO/buffer 按尺寸记账，移动 ≤48 MiB。卸载后活跃模型/ticker 与自建 GL 对象 **0**，空闲 30 s 后进程增量 ≤8 MiB，后 25 次的稳态不持续上涨。 |
| 前后台、失上下文 | 每台各 50 次长文遮盖、赏人、锁屏恢复及换支，模拟 context lost/restored 各 20 次，另测真实锁屏与系统内存回收。完全遮挡/后台 100 ms 内停止主动排新 RAF；静置 30 s 人物层新增 draw call **0**。丢上下文立即回到授权静图，复原重建成功或稳定留在静态，错误旧帧/黑屏/未经批准模型复活 **0**。减弱动效在系统或应用任一打开时 1 帧内去动态，禁用期间零口型/物理。 |
| 热耗、稳定性与美术 | 同亮度、同电源状态、同场景，静态/动态各 30 分钟做 3 对；移动耗电差中位数 ≤3 个电量百分点/30 分钟，电量分辨率不足则用系统能耗计复核，无系统严重热警告或持续掉出帧时预算。每端至少 200 次场景/后台/资源异常操作，崩溃、WebView 回收后丢进度 **0/200**。暗底、浅底和棋盘格复查全部启用表情与两端裁切，白/灰边、露底、穿模、身份残影均 0 处；至少美术与编剧各一人认可相对静图的收益，否则保留静图。 |

**共同的故事与交互闸门。** 两项试验各自跑下列对照，全项要求零回退，并保留逐帧录像、音轨/事件时间线及脱敏计数。结论记录设备、样本、失败与复测，不将未执行项登记为通过。

| 验收项 | 正例、反例与观测点 |
|---|---|
| R14 现场可见性 | S02 当面可按已批 ID 演出；转 S03 隔墙/未知/不在场、当面空 ID、换支首帧，一帧脸/口型/残影都不能漏，CG06 不得因声画联动加载呈现。隔墙已认只可闻声。 |
| R15 身份保护 | S02 已确认、S03 已认隔墙/合成未知、无 speaker、互换候选分别检查音频、请求 voice ID、标签、可访问性文字与缓存命中。未知不发角色音色请求；回溯揭晓前仍按当时块身份。已认声者允许保留已知身份。 |
| R16 场景与音频 | 原地谈江南不换景，提到不在场人物不唤声/露脸，幕后情绪不改声线、音乐或色调，同曲不因点读和换表情重启。缺媒体、解码或 WebGL 失败时照常阅读、结算。 |
| R23 手机与 PC | 逐台实测中文 IME/键盘、长文和字号、滑动/手势、读历史及滚动位置、音频焦点、来电/锁屏/回收恢复；Mac/Win 再测键鼠、宽屏和收起舞台。用 S04 比对存档、待办和已锁骰，真实时间不推动故事。 |

## 6. 后续可选的独立 Spike（仅设计）

| 独立步骤 | 文件影响预估与责任 | 退出依据 |
|---|---|---|
| T1 · 隔离点读样片 | 若用户批准，可开独立分支 `codex/spike-tts-read-aloud`。前端组用 S02/S03 公开夹具做单句按钮（`frontend/src/reader/StoryBlockRow.tsx`、`NovelReader.tsx`），`frontend/src/presentation/voicePlayback.ts`（拟新增）串行调度，`audioEngine.ts`、`AudioBar.tsx` 混音，`frontend/src/session/useGameSession.ts` 接收路线与候选失效。先用无密钥假响应验证乱序返回、试听失败、缓存与静音，再经批准选一个 BYOK 服务。 | 先过身份、取消、故障降级与盲听；听感或收益不足即结束，不扩大范围。 |
| T2 · 真宿主短句 | 前端/宿主组在 `frontend/electron/main.mjs`、`frontend/electron/preload.cjs`、`frontend/src/platform/capacitorNativeHost.ts` 加定向音频兼容层。移动真网验收还需在读取响应时计数并截断，可由 Android 的 `frontend/android/app/src/main/java/cn/xueluowusheng/client/` 新增窄插件并在 `MainActivity.java` 注册，iOS 在 `frontend/scripts/ios/AppDelegate.template.swift` 的桥中注册对应实现。只改 TS 的整段 Base64 探针限于受控样本。`frontend/src/settings/SettingsView.tsx` 做可跳过配置。C 组只在跨宿主共用接口时维护 `packages/contracts/src/ports.ts` 及接口变更记录，并与前端核对；LLM 现有 `request()` 保持兼容。纯点读不需改 public/internal Schema、Writer、Extractor 或 SQLite。 | 四端证据、密存/会话策略、权属、费用、R 矩阵通过后，才另审是否纳入主线。离线推理及桌面伴生服务另案。 |
| L1 · 先验收资产 | 美术交付有权使用的分层稿、补画/绑定计划、常态与两个代表性差分的对照，编剧签收人物气质。确认意愿、发行许可后再考虑独立分支 `codex/spike-stage-motion`。优先用获授权的单个样件，公开技术 manifest 仅放中性 ID、版本及加载必需的属性。 | 无分层/改编权、自然度认可或可行许可路径，即维持现有静图。 |
| L2 · 隔离舞台 | 前端组在 `frontend/src/presentation/CharacterStage.tsx` 加授权门，`stageRenderer.ts`（同目录拟新增）管理初始化、首帧、丢上下文及释放；`SnowCanvas.tsx`、`frontend/src/shell/MobileShell.tsx`、`DesktopShell.tsx` 传可见状态，`frontend/src/contracts/assetManifest.ts` / `frontend/public/media/v0.1/manifest.demo.json` 只映射样件。先测一个 2K 图集、无口型、与 WebP 同锚点；Core 的私有取得与成品打包由有权发行方在另行批准后核查。 | 包体、权限变更首帧、性能/能耗、美术签收任一不达标，按该平台静态处理。 |
| Q · 回归与交接 | Q 组可从 `tests/contracts/public-boundary.test.ts`、`tests/scenarios/display-checkpoints.test.ts`、`tests/scenarios/recovery.test.ts` 扩展公开边界/舞台/恢复断言；前端组提供独立宿主的录屏、采样与混音日志。B/N 组核对 `domain/presentation.ts`、`domain/stage.ts` 与公开身份语义；只有发现契约缺口才走 C 组提案。D 组核导出隔离，无存储迁移需求。 | 分别提交“在哪些设备通过/失败/未测”、许可证明及批准结论，再独立决定两个功能的去留。 |

Git 核验使用 `git status --short --untracked-files=all` 对照开工基线。本次唯一新增路径为 `docs/handoff/RESEARCH_TTS_AND_LIVE2D_FEASIBILITY.md`。原有 5 个跟踪文件的 diff 摘要、5 个未跟踪文件（含任务单）的 SHA-256 均与开工时一致，生产目录没有本次新增改动。
