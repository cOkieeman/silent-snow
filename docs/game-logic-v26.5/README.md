# 《哀鸿·雪落无声》全游戏逻辑树

v26.5 剧本 · 0.9.4 工作区 · 2026 年 12 月 18 日 · **编剧与开发资料，含完整剧透**

[打开交互图](index.html)　[PDF 图册](雪落无声_v26.5_游戏逻辑图册.pdf)　[流程图源文](流程图.md)　[核对说明](维护说明.md)

本图按当前工作区归纳，包括尚未提交的动态上下文改动。15 章，63 组，281 个细项，34 张图。树按问题归类，阅读顺序不代表通关顺序。每条链接指向仓库中的文件，行号对应此版本。

**玩家** 选择行动或回应　**主持** 依据剧本和情境裁量　**程序** 由客户端或引擎处理　**协作** 主持提议，程序核对或由玩家落实　**兼容** 旧资料、测试或兼容路径。

- **总览**　[一局怎样走到结尾](#ch-overview)
- **玩家与画面**　[开卷与续读](#ch-entry) · [行记与玩家选择](#ch-play) · [戏台、画卷与声音](#ch-stage)
- **故事与人物**　[永定门到鸣玉园](#ch-journey) · [花朝夜宴与偏院追查](#ch-banquet) · [人物、心境与承诺](#ch-people) · [离京、生还与五类结局](#ch-end)
- **回合与记录**　[回合与恢复](#ch-turn) · [判定与锁骰](#ch-dice) · [时钟与未结事件](#ch-clock) · [存档、改稿与回溯](#ch-save)
- **主持与记忆**　[主持出稿与复核](#ch-host) · [手册与每轮空间](#ch-context) · [证据召回与知情边界](#ch-memory)

[指令、接口、状态与手册分段](#lookup)

<a id="ch-overview"></a>

## 00　一局怎样走到结尾

玩家决定方知宥做什么。主持依据剧本和各人所知提出后果，程序校验、记账并把下一次选择交回玩家。

[一局的主循环](流程图.md#map-loop)　[故事的主要分岔](流程图.md#map-story)

### 从哪儿开始看

<a id="n-overview-open"></a>

- **00.1.1　开局、续读或迁档**　玩家
  - 新局可先读导语，或直接到永定门。已有进度可继续活动路线，亦可导入完整备份成立新局。设备保存进度和读文位置。需要主持写下一轮时，由本机调用已配置的模型。
  - [index.ts L43–116](../../packages/engine/src/runtime/index.ts#L43-L116) · [commands.ts L105–139](../../packages/engine/src/runtime/commands.ts#L105-L139) · [useGameSession.ts L603–637](../../frontend/src/session/useGameSession.ts#L603-L637) · [index.ts L121–136](../../packages/engine/src/runtime/index.ts#L121-L136) · [index.ts L168–182](../../packages/engine/src/runtime/index.ts#L168-L182) · [index.ts L253–259](../../packages/engine/src/runtime/index.ts#L253-L259)

<a id="n-overview-intent"></a>

- **00.1.2　读完后由谁接话**　玩家
  - 人物等答时自己回应，允许续写时可让主持再写一拍。场外提问不代替答复。普通判定选好本事后可撤回，本事保留。命运骰只选掷法，已有锁骰就沿用。翻阅旧卷或画卷不会推进剧情。
  - [projection.ts L88–128](../../packages/engine/src/runtime/projection.ts#L88-L128) · [narrative.ts L319–333](../../packages/engine/src/domain/narrative.ts#L319-L333) · [fate.ts L15–23](../../packages/engine/src/runtime/fate.ts#L15-L23) · [commands.ts L119–169](../../packages/engine/src/runtime/commands.ts#L119-L169)

<a id="n-overview-world"></a>

- **00.1.3　三条线一起向前**　协作
  - 同一刻分别看知宥做了什么、翩翩及其他人知道什么、城里正在发生什么。人不在戏园也可能后来收到口信，人未听到消息就不能据此作决定。行动改变前提，后续要重新判断。
  - [00_开团与主持手册.md L540–572](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L540-L572) · [event-review.ts L105–179](../../packages/engine/src/narrative/event-review.ts#L105-L179) · [host.ts L51–66](../../packages/engine/src/domain/host.ts#L51-L66)

<a id="n-overview-loop"></a>

- **00.1.4　每轮交回一个可接的位置**　程序
  - 只有尚无锁骰的玩家行动能新提普通判定，锁定后按结果续写。首份获批结果落档后，正戏若需命运骰，另建一轮待办。失败保留恢复点，已采纳后的重写先供比较。
  - [jobs.ts L320–346](../../packages/engine/src/runtime/jobs.ts#L320-L346) · [jobs.ts L380–459](../../packages/engine/src/runtime/jobs.ts#L380-L459) · [narrative.ts L216–222](../../packages/engine/src/domain/narrative.ts#L216-L222) · [fate.ts L24–47](../../packages/engine/src/runtime/fate.ts#L24-L47) · [projection.ts L100–128](../../packages/engine/src/runtime/projection.ts#L100-L128)

### 看剧本时分清三种条件

<a id="n-overview-openplot"></a>

- **00.2.1　可错过的场景**　主持
  - 从二月初十排队写起。查验、候诊、相遇、入府、看戏和夜宴各有前提。时间过去，现场可能错过，但早先的约、身体代价和待传的消息能跨场景留下。图中的分支只代表有条件的机会。
  - [00_开团与主持手册.md L545–572](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L545-L572) · [event-tracking.ts L195–257](../../packages/engine/src/narrative/event-tracking.ts#L195-L257)

<a id="n-overview-cross"></a>

- **00.2.2　十五夜之后看哪些事实**　协作
  - 先看席间是否生变、原行动有没有真正完成、当事人各在何处。原线可能出现病案，联手线要等两份确讯，独自行动有另外的反应。哪条路都要核实能不能离开、有没有实际照护。
  - [00_开团与主持手册.md L1621–1669](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1621-L1669) · [00_开团与主持手册.md L1862–1890](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1862-L1890) · [00_开团与主持手册.md L2248–2252](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2248-L2252)

<a id="n-overview-close"></a>

- **00.2.3　结团、和解与后日谈**　主持
  - 死亡先判。仍能改变局面先交回合，其他结局按既成事实顺序核对。结团宣布后，未说开的事可以等到安全独处再谈。PE 留给玩家两次回答，HE 到后日谈完才附重开邀请。
  - [00_开团与主持手册.md L2346–2364](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2346-L2364) · [00_开团与主持手册.md L2384–2404](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2384-L2404) · [jobs.ts L329–368](../../packages/engine/src/runtime/jobs.ts#L329-L368) · [00_开团与主持手册.md L2440–2446](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2440-L2446) · [writer.ts L125–131](../../packages/engine/src/narrative/writer.ts#L125-L131)

### 本图怎么区分责任

<a id="n-overview-author"></a>

- **00.3.1　剧本条件由谁判断**　主持
  - 原稿写明人物意愿、事件前提和结局顺序。主持需结合这局已发生的事决定如何演。反思编号帮助理解人物，没有自动累加的好感分。主持可以提出事实变化，不能跳过本局的审批与提交。
  - [00_开团与主持手册.md L2285–2341](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2285-L2341) · [narrative.ts L298–334](../../packages/engine/src/domain/narrative.ts#L298-L334)

<a id="n-overview-engine"></a>

- **00.3.2　程序实际把关的地方**　程序
  - 核验命令、版本、执行资格、有效历史和公开边界，执行锁骰、事务、日历运算与部分规则冲突检查。通过结构和文字检查仍不能证明每一句叙述都符合人物本意。
  - [commands.ts L46–96](../../packages/engine/src/runtime/commands.ts#L46-L96) · [narrative.ts L265–296](../../packages/engine/src/domain/narrative.ts#L265-L296) · [动态上下文验收_v26.5.md L48–62](../../tests/%E5%8A%A8%E6%80%81%E4%B8%8A%E4%B8%8B%E6%96%87%E9%AA%8C%E6%94%B6_v26.5.md#L48-L62)

<a id="n-overview-edge"></a>

- **00.3.3　界面和规则的差异**　协作
  - 重点对照首次选本事前的取消、快进入口、历史修文、画卷条件、身份未明时的差分和老存档命运骰。可用命令、界面按钮、手册要求和程序硬性检查各有范围，相关节点逐一注明。
  - [projection.ts L100–127](../../packages/engine/src/runtime/projection.ts#L100-L127) · [scene-illustrations.ts L36–55](../../packages/engine/src/domain/scene-illustrations.ts#L36-L55) · [ending.ts L21–30](../../packages/engine/src/domain/ending.ts#L21-L30)

<a id="n-overview-dev"></a>

- **00.3.4　诊断与兼容用途**　兼容
  - 编剧检查点和请求追踪用于排查主持行为。离线复核从目标轮之前的采纳历史恢复请求材料，不能看到该题之后的结局。旧事件回放、公开演示夹具与正式实时主持各有入口。
  - [review-history.ts L21–49](../../packages/engine/src/runtime/review-history.ts#L21-L49) · [index.ts L28–40](../../packages/engine/src/narrative/index.ts#L28-L40) · [host.ts L75–98](../../packages/engine/src/domain/host.ts#L75-L98)

<a id="ch-entry"></a>

## 01　开卷与续读

先识别本地引擎，再决定读哪一局。开篇在设备上读取，正式主持按配置连接模型。

[启动到读到第一段](流程图.md#map-start)　[从线路到模型请求](流程图.md#map-model)

### 启动与运行模式

<a id="n-entry-probe"></a>

- **01.1.1　探测宿主与资源**　程序
  - 启动时同时取公开资源表并检查引擎。原生移动端先创建嵌入的运行时，桌面询问本机桥接，浏览器访问本地开发宿主。资源表首次失败会在切页时重试。
  - [useGameSession.ts L441–474](../../frontend/src/session/useGameSession.ts#L441-L474) · [localEngineAdapter.ts L1182–1217](../../frontend/src/api/localEngineAdapter.ts#L1182-L1217)

<a id="n-entry-local"></a>

- **01.1.2　连接本地引擎**　程序
  - 宿主可用且偏好为本地时，客户端经适配器取公开状态。桌面和原生移动端注入 SQLite、网络、密钥存储、剧本读取和召回接口。存档在本机，模型请求按所选线路发出。
  - [useGameSession.ts L452–458](../../frontend/src/session/useGameSession.ts#L452-L458) · [main.mjs L585–614](../../frontend/electron/main.mjs#L585-L614) · [capacitorNativeHost.ts L809–846](../../frontend/src/platform/capacitorNativeHost.ts#L809-L846)

<a id="n-entry-demo"></a>

- **01.1.3　转入离线演示**　兼容
  - 宿主不可用或曾选演示时使用公开夹具，按预设场景回放。设置里的更多调试选项能模拟断线、冲突，也能在宿主可用时切回本地。切换会重新读取对应的存档列表和模型状态。
  - [adapter.ts L5–42](../../frontend/src/api/adapter.ts#L5-L42) · [useGameSession.ts L583–601](../../frontend/src/session/useGameSession.ts#L583-L601) · [SettingsView.tsx L1566–1638](../../frontend/src/settings/SettingsView.tsx#L1566-L1638)

<a id="n-entry-bootstrap"></a>

- **01.1.4　预读最近一局**　程序
  - 先清理上次的正文与演出，再并行读取存档列表、模型设置及内置线路。列表有记录时预读第一局的活动分支、历史和公开待办，停在卷首。已有画卷指令标为历史，避免刚启动便开幕。
  - [useGameSession.ts L398–439](../../frontend/src/session/useGameSession.ts#L398-L439) · [director.ts L176–187](../../frontend/src/presentation/director.ts#L176-L187)

### 主持线路与密钥

<a id="n-entry-model"></a>

- **01.2.1　内置体验或自选线路**　玩家
  - 安装包提供内置线路时，未设密钥可自动启用默认项，有多个配置时可手动切换。自定义线路支持 OpenAI 兼容、Gemini 和 Anthropic 协议。开篇可离线读，模型接手时要有可用线路。
  - [SettingsView.tsx L586–645](../../frontend/src/settings/SettingsView.tsx#L586-L645) · [SettingsView.tsx L780–799](../../frontend/src/settings/SettingsView.tsx#L780-L799) · [main.mjs L605–615](../../frontend/electron/main.mjs#L605-L615) · [TitleView.tsx L186–195](../../frontend/src/shell/TitleView.tsx#L186-L195)

<a id="n-entry-configure"></a>

- **01.2.2　测试并保存模型**　玩家
  - 选择预设或填写地址和模型名，可拉取、筛选模型并测试连通性，再保存配置。主模型之外可指定提取模型和独立地址。真实适配器把超时限定在 15 至 180 秒，连接失败可从提示返回设置。
  - [SettingsView.tsx L216–267](../../frontend/src/settings/SettingsView.tsx#L216-L267) · [SettingsView.tsx L1018–1037](../../frontend/src/settings/SettingsView.tsx#L1018-L1037) · [localEngineAdapter.ts L961–1010](../../frontend/src/api/localEngineAdapter.ts#L961-L1010) · [ConflictBanner.tsx L20–51](../../frontend/src/play/ConflictBanner.tsx#L20-L51)

<a id="n-entry-secret"></a>

- **01.2.3　区分线路记录与密钥**　程序
  - 设置页最多保留八条近期主线路摘要，保存后清空两个密钥输入框。主密钥留空沿用已有设置，也可显式清除。清空提取接口地址时同步清除其独立密钥。公开配置只回传密钥存在状态和提示。
  - [SettingsView.tsx L254–286](../../frontend/src/settings/SettingsView.tsx#L254-L286) · [localEngineAdapter.ts L981–1024](../../frontend/src/api/localEngineAdapter.ts#L981-L1024) · [public.ts L214–251](../../packages/contracts/src/public.ts#L214-L251)

### 卷首的四个去向

<a id="n-entry-title"></a>

- **01.3.1　打开卷首**　玩家
  - 无进度时主按钮从永定门开始。有进度时显示公开时地，主按钮改为继续阅读。副菜单提供新游戏、读档、画廊与回顾、设置。普通存档列表按更新时间排序，并按标题过滤开发检查点。
  - [TitleView.tsx L77–126](../../frontend/src/shell/TitleView.tsx#L77-L126) · [TitleView.tsx L145–239](../../frontend/src/shell/TitleView.tsx#L145-L239)

<a id="n-entry-new"></a>

- **01.3.2　另开一局**　玩家
  - 新游戏创建独立存档。选从永定门开始时，适配器先建局，再用新局的两个版本号提交跳过导语。成功后读入固定开场，正文停在玩家可以自由行动的位置，旧局保留。
  - [TitleView.tsx L182–203](../../frontend/src/shell/TitleView.tsx#L182-L203) · [localEngineAdapter.ts L612–637](../../frontend/src/api/localEngineAdapter.ts#L612-L637) · [commands.ts L111–118](../../packages/engine/src/runtime/commands.ts#L111-L118) · [useGameSession.ts L618–646](../../frontend/src/session/useGameSession.ts#L618-L646)

<a id="n-entry-intro"></a>

- **01.3.3　读导语与开局前问答**　玩家
  - 选读完整导语后可先问规则。此时输入框把单独的“开始”识别为确认，其余文字都送场外提问。点击“开始正篇”也能进场。确认成功清掉旧草稿并切回行动，防止把问话带进剧情。
  - [composerRules.ts L26–29](../../frontend/src/play/composerRules.ts#L26-L29) · [NovelReader.tsx L792–805](../../frontend/src/reader/NovelReader.tsx#L792-L805) · [useGameSession.ts L735–741](../../frontend/src/session/useGameSession.ts#L735-L741) · [useGameSession.ts L789–801](../../frontend/src/session/useGameSession.ts#L789-L801)

<a id="n-entry-resume"></a>

- **01.3.4　继续阅读或指定存档**　玩家
  - 有当前快照时直接回行记，也可从存档列表选另一局。显式读档会刷新活动分支、待办和全段公开历史，补送该局未发出的画卷回执。存档列表另有改名与确认删除，切换不会合并两局。
  - [TitleView.tsx L88–126](../../frontend/src/shell/TitleView.tsx#L88-L126) · [TitleView.tsx L353–452](../../frontend/src/shell/TitleView.tsx#L353-L452) · [useGameSession.ts L603–616](../../frontend/src/session/useGameSession.ts#L603-L616) · [localEngineAdapter.ts L665–686](../../frontend/src/api/localEngineAdapter.ts#L665-L686)

### 带走进度与排查问题

<a id="n-entry-archive"></a>

- **01.4.1　迁移完整存档**　玩家
  - 设置中可导出当前局的 JSON 存档包，可选迁档口令。导入时解析文件并将口令交给引擎校验，成功后自动载入返回的新局编号。迁档与小说导出用途不同，接着游玩要用完整存档。
  - [SettingsView.tsx L1390–1447](../../frontend/src/settings/SettingsView.tsx#L1390-L1447) · [useGameSession.ts L1245–1260](../../frontend/src/session/useGameSession.ts#L1245-L1260) · [useGameSession.ts L1326–1345](../../frontend/src/session/useGameSession.ts#L1326-L1345)

<a id="n-entry-diagnose"></a>

- **01.4.2　导出诊断记录**　玩家
  - 设置页可生成 Markdown 或 JSON 诊断报告。报告合并平台、线路状态、公开进度、正文和宿主可提供的诊断信息，敏感字段会过滤。记录可能包含玩家输入和剧透，分享前先检查内容。
  - [SettingsView.tsx L1455–1494](../../frontend/src/settings/SettingsView.tsx#L1455-L1494) · [useGameSession.ts L1261–1310](../../frontend/src/session/useGameSession.ts#L1261-L1310) · [diagnosticLog.ts L160–193](../../frontend/src/platform/diagnosticLog.ts#L160-L193)

<a id="ch-play"></a>

## 02　行记与玩家选择

阅读器和输入栏跟随当前分支的公开快照。人物等你回答、判定待确认和生成中各有不同的操作。

[行记中的每次选择](流程图.md#map-play)　[阅读以外能做什么](流程图.md#map-tools)　[编剧检查与故障定位](流程图.md#map-workbench)

### 双端共用一段正文

<a id="n-play-desktop"></a>

- **02.1.1　桌面阅读与快捷键**　玩家
  - 非原生移动环境宽度达到 900 像素时进入桌面壳。戏台和行记并排，能收起戏台。非编辑状态可按 H 净看画面，Esc 打开游玩菜单，从里面切换存档或调整阅读偏好。
  - [App.tsx L12–30](../../frontend/src/App.tsx#L12-L30) · [DesktopShell.tsx L127–175](../../frontend/src/shell/DesktopShell.tsx#L127-L175) · [DesktopShell.tsx L514–555](../../frontend/src/shell/DesktopShell.tsx#L514-L555) · [DesktopShell.tsx L716–763](../../frontend/src/shell/DesktopShell.tsx#L716-L763)

<a id="n-play-mobile"></a>

- **02.1.2　手机阅读与净屏**　玩家
  - 原生 Android、iOS 以及不足 900 像素的浏览器使用手机壳。全屏戏台上叠放行记，可展开长文或隐去界面。打字时点击戏台先收键盘。安卓返回键优先处理已打开的浮层，再逐步退回卷首。
  - [App.tsx L12–30](../../frontend/src/App.tsx#L12-L30) · [MobileShell.tsx L64–132](../../frontend/src/shell/MobileShell.tsx#L64-L132) · [MobileShell.tsx L273–325](../../frontend/src/shell/MobileShell.tsx#L273-L325)

<a id="n-play-reader"></a>

- **02.1.3　读新文或回看旧文**　程序
  - 公开历史按页接回，串成连续正文。新轮可逐段显字或直接显示。回看时保留当前位置，有新内容可主动跳回当前段落。字号、行距改变时按原段落和视口内的相对位置校正。
  - [localEngineAdapter.ts L665–686](../../frontend/src/api/localEngineAdapter.ts#L665-L686) · [NovelReader.tsx L220–257](../../frontend/src/reader/NovelReader.tsx#L220-L257) · [NovelReader.tsx L339–353](../../frontend/src/reader/NovelReader.tsx#L339-L353) · [NovelReader.tsx L887–903](../../frontend/src/reader/NovelReader.tsx#L887-L903)

<a id="n-play-cursor"></a>

- **02.1.4　保存读到的段落**　程序
  - 滚动停下约 450 毫秒后记录正在看的正文块，接近底部时记末块。读档按设备和分支恢复。当前客户端传入的块内偏移为零，重新开游戏能回到段落，未细到同一个字。
  - [NovelReader.tsx L425–456](../../frontend/src/reader/NovelReader.tsx#L425-L456) · [NovelReader.tsx L536–560](../../frontend/src/reader/NovelReader.tsx#L536-L560) · [useGameSession.ts L1171–1183](../../frontend/src/session/useGameSession.ts#L1171-L1183) · [index.ts L232–248](../../packages/engine/src/runtime/index.ts#L232-L248)

<a id="n-play-status"></a>

- **02.1.5　查近况与调整阅读**　玩家
  - 打开方知宥近况可查公开时地、本事、当前分支和已收画卷数，再进入回顾。设置可切换纸墨主题、界面缩放、字体、字号、行距、显字方式、转场和动效偏好。这里不展示人物私记。
  - [StatusDrawer.tsx L79–142](../../frontend/src/play/StatusDrawer.tsx#L79-L142) · [SettingsView.tsx L1046–1138](../../frontend/src/settings/SettingsView.tsx#L1046-L1138) · [SettingsView.tsx L1141–1269](../../frontend/src/settings/SettingsView.tsx#L1141-L1269)

### 行动、问答与推进

<a id="n-play-action"></a>

- **02.2.1　写下行动或对白**　玩家
  - 输入想做的事或要说的话，提交时去掉首尾空白。草稿按局和分支分开保存在本机。已发送的文字可以先显示在等候区，命令受理后才清空输入框，世界变化要等主持结果正式入档。
  - [useGameSession.ts L257–303](../../frontend/src/session/useGameSession.ts#L257-L303) · [useGameSession.ts L789–825](../../frontend/src/session/useGameSession.ts#L789-L825) · [NovelReader.tsx L701–728](../../frontend/src/reader/NovelReader.tsx#L701-L728) · [useGameSession.ts L338–372](../../frontend/src/session/useGameSession.ts#L338-L372)

<a id="n-play-quick"></a>

- **02.2.2　采用推荐行动**　玩家
  - 有行动权限时，优先使用当前公开快照里的建议，去空去重后最多展示三条。点选就直接发送该行动，也可以自由输入。导语、选本事、掷骰和后记等阶段不展示，编剧模式另有场景建议。
  - [composerRules.ts L135–166](../../frontend/src/play/composerRules.ts#L135-L166) · [DesktopShell.tsx L621–640](../../frontend/src/shell/DesktopShell.tsx#L621-L640) · [MobileShell.tsx L399–419](../../frontend/src/shell/MobileShell.tsx#L399-L419) · [useGameSession.ts L827–850](../../frontend/src/session/useGameSession.ts#L827-L850)

<a id="n-play-ooc"></a>

- **02.2.3　向主持场外提问**　协作
  - 切至场外可问规则或已经公开的情况。引擎只接受场外回答，禁止夹带判定、事件和演出，保留原来的回应点。若场内人物在等答复，问完仍由玩家决定怎样回应，不增加故事时间。
  - [useGameSession.ts L789–825](../../frontend/src/session/useGameSession.ts#L789-L825) · [narrative.ts L309–326](../../packages/engine/src/domain/narrative.ts#L309-L326) · [projection.ts L55–65](../../packages/engine/src/runtime/projection.ts#L55-L65)

<a id="n-play-answer"></a>

- **02.2.4　人物在等答复**　玩家
  - 主持留下明确的问题后，输入行动或答话来回应，也能先问场外。界面收起继续推进与快进，不能用空白续写代替选择。显示发问者时采用公开信息，无法确认身份时保留未知称谓。
  - [localEngineAdapter.ts L225–270](../../frontend/src/api/localEngineAdapter.ts#L225-L270) · [localEngineAdapter.ts L291–305](../../frontend/src/api/localEngineAdapter.ts#L291-L305) · [composerRules.ts L37–59](../../frontend/src/play/composerRules.ts#L37-L59) · [projection.ts L87–96](../../packages/engine/src/runtime/projection.ts#L87-L96)

<a id="n-play-skip"></a>

- **02.2.5　继续或授权快进**　玩家
  - 能继续时才提供续写。快进按钮还要求引擎允许快进。预设半个时辰、两个时辰、至次日分别提交 60、240、720 分钟，也能指定目标。实际落点以送回的时地和新待办为准。
  - [composerRules.ts L9–13](../../frontend/src/play/composerRules.ts#L9-L13) · [composerRules.ts L37–59](../../frontend/src/play/composerRules.ts#L37-L59) · [PlayComposer.tsx L288–376](../../frontend/src/play/PlayComposer.tsx#L288-L376) · [useGameSession.ts L965–993](../../frontend/src/session/useGameSession.ts#L965-L993)

<a id="n-play-skip-limit"></a>

- **02.2.6　快进入口的限制**　兼容
  - 引擎在自由行动点也能授权快进，但两端界面还要求可继续，所以有时只能自己写等候行动。自定义快进收到参数无效错误时，适配器会换操作编号，改发遇问话或变故即停的等候行动。
  - [fast-forward.ts L16–27](../../packages/engine/src/domain/fast-forward.ts#L16-L27) · [projection.ts L88–126](../../packages/engine/src/runtime/projection.ts#L88-L126) · [composerRules.ts L37–59](../../frontend/src/play/composerRules.ts#L37-L59) · [localEngineAdapter.ts L739–775](../../frontend/src/api/localEngineAdapter.ts#L739-L775)

### 检定与终章

<a id="n-play-specialty"></a>

- **02.3.1　首次检定再选本事**　玩家
  - 首次行动需要判定时才选四年里练成的本事。选项写作、社交、体术、奸诈分别对应近况里的笔墨、应酬、体魄、机变。名称有差异，底层仍是同四个选项，适用时加两点。
  - [SpecialtyPicker.tsx L15–43](../../frontend/src/reader/SpecialtyPicker.tsx#L15-L43) · [mockFixtures.ts L28–53](../../frontend/src/api/mockFixtures.ts#L28-L53) · [StatusDrawer.tsx L15–20](../../frontend/src/play/StatusDrawer.tsx#L15-L20) · [commands.ts L119–135](../../packages/engine/src/runtime/commands.ts#L119-L135)

<a id="n-play-cancel-limit"></a>

- **02.3.2　选择前撤回的限制**　兼容
  - 选本事页面有“暂不尝试”，但当前正式快照在这一阶段尚未提供判定编号，取消命令又要求已进入判定确认。按代码这条撤回路径接不通。选定本事后可在普通判定笺上换办法。
  - [SpecialtyPicker.tsx L44–49](../../frontend/src/reader/SpecialtyPicker.tsx#L44-L49) · [DesktopShell.tsx L600–608](../../frontend/src/shell/DesktopShell.tsx#L600-L608) · [projection.ts L163–175](../../packages/engine/src/runtime/projection.ts#L163-L175) · [commands.ts L139–152](../../packages/engine/src/runtime/commands.ts#L139-L152)

<a id="n-play-check"></a>

- **02.3.3　确认判定或换办法**　玩家
  - 普通判定笺列出难度、加值和成败后果。可选主持代掷、自行掷骰后报 1 至 20 点，或在落骰前换办法。教学代掷单独标明。锁定后按同一判定继续结算，界面不生成新骰值。
  - [CheckSlip.tsx L153–226](../../frontend/src/reader/CheckSlip.tsx#L153-L226) · [CheckSlip.tsx L230–302](../../frontend/src/reader/CheckSlip.tsx#L230-L302) · [commands.ts L136–166](../../packages/engine/src/runtime/commands.ts#L136-L166)

<a id="n-play-fate"></a>

- **02.3.4　单独处理命运骰**　玩家
  - 快照带命运待办且没有选本事或普通判定时，阅读器切到专用骰笺。可由主持代掷或自行报点，界面没有普通判定的换办法按钮。完成这次处理后再按引擎返回的状态续读。
  - [NovelReader.tsx L829–838](../../frontend/src/reader/NovelReader.tsx#L829-L838) · [FateSlip.tsx L108–177](../../frontend/src/reader/FateSlip.tsx#L108-L177) · [composerRules.ts L77–90](../../frontend/src/play/composerRules.ts#L77-L90)

<a id="n-play-end"></a>

- **02.3.5　终章与续读后记**　协作
  - 结局出现后，行记标出结果和当前阶段。人物还有话等答时仍由玩家回应。后记阶段若获继续权限，点专门的“续读后记”按钮。完结后不再接受新场内行动，可从旧卷回溯另走一条线。
  - [NovelReader.tsx L35–51](../../frontend/src/reader/NovelReader.tsx#L35-L51) · [NovelReader.tsx L840–865](../../frontend/src/reader/NovelReader.tsx#L840-L865) · [composerRules.ts L92–106](../../frontend/src/play/composerRules.ts#L92-L106) · [projection.ts L88–96](../../packages/engine/src/runtime/projection.ts#L88-L96)

### 生成中断与重新选择

<a id="n-play-waiting"></a>

- **02.4.1　等待主持或停止**　程序
  - 双端通过同一会话发送命令，带上局、分支、操作编号和两个版本号。受理后跟踪当前轮，按通知显示写作、提取或修复，生成中另有每 1.5 秒一次的查询。停止也要等引擎确认结果。
  - [useGameSession.ts L649–693](../../frontend/src/session/useGameSession.ts#L649-L693) · [useGameSession.ts L476–515](../../frontend/src/session/useGameSession.ts#L476-L515) · [useGameSession.ts L345–372](../../frontend/src/session/useGameSession.ts#L345-L372) · [NovelReader.tsx L720–728](../../frontend/src/reader/NovelReader.tsx#L720-L728)

<a id="n-play-recover"></a>

- **02.4.2　同步、重试或重发**　玩家
  - 版本冲突时同步并保留草稿，线路问题可转设置。同局同分支有可重传命令时复用操作编号。已失败或停止的轮次可按权限重试或恢复文字改写，锁骰后只允许沿原结果接着结算。
  - [ConflictBanner.tsx L20–55](../../frontend/src/play/ConflictBanner.tsx#L20-L55) · [useGameSession.ts L1114–1140](../../frontend/src/session/useGameSession.ts#L1114-L1140) · [NovelReader.tsx L730–790](../../frontend/src/reader/NovelReader.tsx#L730-L790) · [composerRules.ts L81–90](../../frontend/src/play/composerRules.ts#L81-L90)

<a id="n-play-rewrite"></a>

- **02.4.3　复制、重写与选稿**　玩家
  - 正文轮末可复制本轮内容。最新一轮获准重生成时才提供重写。若当前轮有多份候选，可点选未采用的版本。引擎接受后刷新正文、待办及演出，未选中的稿件不会据此播放新画卷。
  - [NovelReader.tsx L355–405](../../frontend/src/reader/NovelReader.tsx#L355-L405) · [StoryBlockRow.tsx L342–371](../../frontend/src/reader/StoryBlockRow.tsx#L342-L371) · [NovelReader.tsx L867–885](../../frontend/src/reader/NovelReader.tsx#L867-L885) · [useGameSession.ts L735–754](../../frontend/src/session/useGameSession.ts#L735-L754)

<a id="n-play-backtrack"></a>

- **02.4.4　从正文回溯再写**　玩家
  - 选中一轮并确认回溯后，保留该轮和之前的内容，从这里另开分支。若有后一轮的玩家行动，阅读器会把那句填回新分支的输入框，留给玩家修改。旧路线仍可在回顾里查看。
  - [NovelReader.tsx L393–403](../../frontend/src/reader/NovelReader.tsx#L393-L403) · [StoryBlockRow.tsx L371–404](../../frontend/src/reader/StoryBlockRow.tsx#L371-L404) · [useGameSession.ts L996–1019](../../frontend/src/session/useGameSession.ts#L996-L1019)

<a id="n-play-edit-limit"></a>

- **02.4.5　直接修文的入口边界**　兼容
  - 契约和会话保留事实改写、措辞修订两种命令。当前普通阅读器接出的操作是复制、重写和回溯，另有候选切换。想改变较早的行动时，可从上一轮回溯，改掉带回的草稿再发送。
  - [useGameSession.ts L1022–1056](../../frontend/src/session/useGameSession.ts#L1022-L1056) · [localEngineAdapter.ts L453–462](../../frontend/src/api/localEngineAdapter.ts#L453-L462) · [StoryBlockRow.tsx L342–404](../../frontend/src/reader/StoryBlockRow.tsx#L342-L404) · [DesktopShell.tsx L597–618](../../frontend/src/shell/DesktopShell.tsx#L597-L618)

### 旧卷、地图与编剧模式

<a id="n-play-history"></a>

- **02.5.1　预览或激活分支**　玩家
  - 旧卷按父子关系组织分支。预览只取对应分支的历史，正式切换要另发激活命令，成功后回行记。旧卷也能选轮次回溯。导出小说取得当前活动分支的公开 Markdown 文稿。
  - [HistoryArchiveView.tsx L39–80](../../frontend/src/history/HistoryArchiveView.tsx#L39-L80) · [HistoryArchiveView.tsx L269–306](../../frontend/src/history/HistoryArchiveView.tsx#L269-L306) · [HistoryArchiveView.tsx L551–577](../../frontend/src/history/HistoryArchiveView.tsx#L551-L577) · [useGameSession.ts L1256–1259](../../frontend/src/session/useGameSession.ts#L1256-L1259)

<a id="n-play-footprints"></a>

- **02.5.2　从北京足迹找旧事**　玩家
  - 回顾把已加载的行动、对白、旁白按轮汇总，按场景标记读取日期和地点。可搜关键字、切换新旧顺序或点足迹筛选。选地标只改变回顾列表，普通游玩不会把知宥送到地图上的地点。
  - [HistoryArchiveView.tsx L112–180](../../frontend/src/history/HistoryArchiveView.tsx#L112-L180) · [HistoryArchiveView.tsx L182–248](../../frontend/src/history/HistoryArchiveView.tsx#L182-L248) · [HistoryArchiveView.tsx L686–726](../../frontend/src/history/HistoryArchiveView.tsx#L686-L726)

<a id="n-play-map"></a>

- **02.5.3　王府地图何时可看**　程序
  - 院内图可由看过前院解锁，外围图可由发现主府墙口解锁。主持状态也能授予对应地图。两张图按当前分支的状态投影，与整局已见画卷分开计算。打开地图不触发画卷曝光。
  - [player-maps.ts L4–12](../../packages/engine/src/domain/player-maps.ts#L4-L12) · [projection.ts L172–177](../../packages/engine/src/runtime/projection.ts#L172-L177) · [App.tsx L37–59](../../frontend/src/App.tsx#L37-L59) · [HistoryArchiveView.tsx L484–515](../../frontend/src/history/HistoryArchiveView.tsx#L484-L515)

<a id="n-play-writer"></a>

- **02.5.4　开启编剧工作台**　兼容
  - 设置可主动开启编剧模式，出现快捷条、剧本编辑和全画卷预览。可导入覆盖文件、恢复官方版本，桌面支持整套导出 00、01、03、04。编剧预览未解锁的插图不会记作本局真实经历。
  - [SettingsView.tsx L1540–1564](../../frontend/src/settings/SettingsView.tsx#L1540-L1564) · [WriterWorkbenchPanel.tsx L98–171](../../frontend/src/settings/WriterWorkbenchPanel.tsx#L98-L171) · [WriterWorkbenchPanel.tsx L454–511](../../frontend/src/settings/WriterWorkbenchPanel.tsx#L454-L511) · [cgCatalog.ts L104–125](../../frontend/src/history/cgCatalog.ts#L104-L125)

<a id="n-play-sandbox"></a>

- **02.5.5　从检查点另开测试**　兼容
  - 编剧可选预制检查点，或指定日期、时地、可见性、关系与前情另建沙盒。北京足迹中的编剧跳转也会创建独立局。这些入口用于复现局面，不代表正式路线会依次走过各检查点。
  - [WriterWorkbenchPanel.tsx L173–201](../../frontend/src/settings/WriterWorkbenchPanel.tsx#L173-L201) · [HistoryArchiveView.tsx L308–321](../../frontend/src/history/HistoryArchiveView.tsx#L308-L321) · [localEngineAdapter.ts L587–610](../../frontend/src/api/localEngineAdapter.ts#L587-L610)

<a id="n-play-trace"></a>

- **02.5.6　查看主持请求与回稿**　兼容
  - 编剧视窗按宿主提供的记录查看提示词片段、回稿、用量和修复尝试，支持筛选、导出、退回和重写。缺少完整记录时会用有限信息补出展示片段，不能把这种视图当成实际发送的完整请求。
  - [WriterPromptViewport.tsx L108–145](../../frontend/src/play/WriterPromptViewport.tsx#L108-L145) · [WriterPromptViewport.tsx L186–236](../../frontend/src/play/WriterPromptViewport.tsx#L186-L236) · [WriterPromptViewport.tsx L293–360](../../frontend/src/play/WriterPromptViewport.tsx#L293-L360) · [WriterPromptViewport.tsx L380–411](../../frontend/src/play/WriterPromptViewport.tsx#L380-L411)

<a id="ch-stage"></a>

## 03　戏台、画卷与声音

世界状态决定角色能看见什么。正文提交、读到画面、确认展示是三个不同的时点。

[一段正文怎样带出演出](流程图.md#map-stage)　[从插图候选到记为已见](流程图.md#map-art)

### 从公开现场到戏台

<a id="n-stage-visibility"></a>

- **03.1.1　判断视线与身份**　程序
  - 引擎按活动分支投影当面、隔墙、离场或未知声源。只有当面且已识别时才下发翩翩的现场差分。客户端遇到隔墙和未知声源时撤下立绘、改用闻声提示，对白保留未辨身份标记。
  - [stage.ts L12–26](../../packages/engine/src/domain/stage.ts#L12-L26) · [projection.ts L153–160](../../packages/engine/src/runtime/projection.ts#L153-L160) · [CharacterStage.tsx L389–408](../../frontend/src/presentation/CharacterStage.tsx#L389-L408) · [StoryBlockRow.tsx L265–279](../../frontend/src/reader/StoryBlockRow.tsx#L265-L279)

<a id="n-stage-face"></a>

- **03.1.2　切换人物差分**　协作
  - 主持可建议翩翩的外显表情，引擎只取首个有效的 1 至 15 号整数。公开舞台状态会合并上一表情和新指令，客户端预解码再切图。人物舞台跟随公开快照更新，画卷另有阅读进度检查。
  - [presentation.ts L22–36](../../packages/engine/src/domain/presentation.ts#L22-L36) · [stage.ts L12–25](../../packages/engine/src/domain/stage.ts#L12-L25) · [CharacterStage.tsx L189–245](../../frontend/src/presentation/CharacterStage.tsx#L189-L245) · [DesktopShell.tsx L519–534](../../frontend/src/shell/DesktopShell.tsx#L519-L534)

<a id="n-stage-fallback"></a>

- **03.1.3　当面缺图时的边界**　兼容
  - 客户端当面模式若拿不到新立绘编号，会尝试同一路线的上一帧，再退到默认表情。它在这里仅检查是否当面。若出现当面但身份尚未确认的特殊状态，不能单靠返回空编号保证画面隐藏。
  - [localEngineAdapter.ts L277–289](../../frontend/src/api/localEngineAdapter.ts#L277-L289) · [CharacterStage.tsx L189–208](../../frontend/src/presentation/CharacterStage.tsx#L189-L208) · [CharacterStage.tsx L338–363](../../frontend/src/presentation/CharacterStage.tsx#L338-L363)

<a id="n-stage-background"></a>

- **03.1.4　按现场选择背景**　程序
  - 优先显示引擎给出的背景资源。没有匹配资源时，按公开地点名称选择城门、痘神庙、偏院、王府、街市或渡口等背景。前海冰面与渡口复用素材但取景不同，单在对白中谈起江南不会切景。
  - [stage.ts L4–10](../../packages/engine/src/domain/stage.ts#L4-L10) · [CharacterStage.tsx L57–105](../../frontend/src/presentation/CharacterStage.tsx#L57-L105) · [CharacterStage.tsx L146–169](../../frontend/src/presentation/CharacterStage.tsx#L146-L169)

<a id="n-stage-scene"></a>

- **03.1.5　换日、移步与风雪**　程序
  - 按公开时辰调整晨昏色调，室内收雪，二月十三至十五的室外加强雪势。游玩中同局换日或地点变化时可出现转场帘。动画取决于显示偏好，只表现已经落定的时地，不推进游戏时钟。
  - [CharacterStage.tsx L107–125](../../frontend/src/presentation/CharacterStage.tsx#L107-L125) · [SceneTransitionCurtain.tsx L56–109](../../frontend/src/presentation/SceneTransitionCurtain.tsx#L56-L109) · [App.tsx L87–100](../../frontend/src/App.tsx#L87-L100)

### 七幅画卷的剧情依据

<a id="n-stage-temple"></a>

- **03.2.1　庙中相望与礼拜**　主持
  - 第一幅对应二月十一后殿衣架旁抬眼相望。第二、三幅对应十一或十二礼拜，远处见背影，近处见侧脸。按本轮知宥实际驻足的视角取一幅。换轮后确有新的所见，才可能用另一幅。
  - [00_开团与主持手册.md L2636–2638](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2636-L2638) · [00_开团与主持手册.md L2644–2646](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2644-L2646) · [scene-illustrations.ts L4–10](../../packages/engine/src/domain/scene-illustrations.ts#L4-L10)

<a id="n-stage-mansion"></a>

- **03.2.2　乔装、理妆与去留**　主持
  - 第四幅是十三或十四乔装入府后在人群中望见翩翩。第五幅是十五傍晚亲眼见她准备献舞。第六幅按手册需在王府或偏院门边，当面看到她尚未决定去留、正伤心思量。隔门听声和读信均不满足。
  - [00_开团与主持手册.md L2639–2641](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2639-L2641) · [scene-illustrations.ts L11–16](../../packages/engine/src/domain/scene-illustrations.ts#L11-L16)

<a id="n-stage-afterword"></a>

- **03.2.3　共同离京后的生活**　主持
  - 第七幅要等两人共同离京、结局已定，后日谈实际写到仍在一处的城外生活。承诺同行、备船或遥想江南都不足以出图。十五夜席间相望留给文字，与庙中的第一幅分开处理。
  - [00_开团与主持手册.md L2642–2646](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2642-L2646) · [scene-illustrations.ts L31–41](../../packages/engine/src/domain/scene-illustrations.ts#L31-L41)

<a id="n-stage-cg"></a>

- **03.2.4　批准本轮画卷**　协作
  - 主持按实际所见选图，程序再过滤已见、导语、场外、可见性和部分阶段冲突。旧格式一次提多幅时保留最后一幅合格图，绑定末个正文块。具体日期、动作及心境仍需主持按手册判断。
  - [presentation.ts L6–25](../../packages/engine/src/domain/presentation.ts#L6-L25) · [presentation.ts L37–45](../../packages/engine/src/domain/presentation.ts#L37-L45) · [scene-illustrations.ts L36–54](../../packages/engine/src/domain/scene-illustrations.ts#L36-L54)

### 从批准到已见

<a id="n-stage-queue"></a>

- **03.3.1　排队、预载与取消**　程序
  - 正式提交后取当前局和分支的未见画卷。导演按指令编号去重，可提前预载，同一时间只开一幕。切局或切支会取消旧队列并重置声音。读档时已有的演出记为历史，避免翻阅旧文时强制重播。
  - [useGameSession.ts L371–380](../../frontend/src/session/useGameSession.ts#L371-L380) · [director.ts L123–157](../../frontend/src/presentation/director.ts#L123-L157) · [director.ts L176–220](../../frontend/src/presentation/director.ts#L176-L220)

<a id="n-stage-anchor"></a>

- **03.3.2　等玩家读到锚点**　程序
  - 页面须在前台、行记可见，玩家没有回看旧文。若给定正文锚点，须已挂载、已揭示且正在视口内。兼容没有显式锚点的回合指令时，检查本轮正文是否揭完以及末段是否可见或已读至底。
  - [director.ts L82–119](../../frontend/src/presentation/director.ts#L82-L119) · [director.ts L160–174](../../frontend/src/presentation/director.ts#L160-L174) · [director.ts L222–228](../../frontend/src/presentation/director.ts#L222-L228)

<a id="n-stage-exposure"></a>

- **03.3.3　画面入屏才报已见**　程序
  - 图像加载完成、画框稳定、页面可见且透明度至少六成时才尝试上报。常规观察器要求至少半幅入屏，回到前台另有一次检查。画廊查看没有正式演出指令，预载或查看缩略图也不会自动记为已见。
  - [CgCurtain.tsx L146–185](../../frontend/src/presentation/CgCurtain.tsx#L146-L185) · [director.ts L230–240](../../frontend/src/presentation/director.ts#L230-L240)

<a id="n-stage-dismiss"></a>

- **03.3.4　提前合卷或加载失败**　玩家
  - 确认展示前合卷只记本机跳过该条指令，不伪造曝光。加载失败时也不发回执。关闭当前画面后再检查队列中的下一幅，已经正式提交的正文和玩家待办不依赖图片加载成功。
  - [director.ts L30–49](../../frontend/src/presentation/director.ts#L30-L49) · [director.ts L242–257](../../frontend/src/presentation/director.ts#L242-L257) · [CgCurtain.tsx L256–282](../../frontend/src/presentation/CgCurtain.tsx#L256-L282)

<a id="n-stage-receipt"></a>

- **03.3.5　保存与补送回执**　程序
  - 回执发送失败时尝试暂存本机，显式加载该局时再补送。引擎只认可曾被采纳的候选所含画卷指令，按局记录对应图片。换分支、回溯或同局重述沿用已见集合，新游戏另算。
  - [useGameSession.ts L1142–1167](../../frontend/src/session/useGameSession.ts#L1142-L1167) · [useGameSession.ts L305–329](../../frontend/src/session/useGameSession.ts#L305-L329) · [useGameSession.ts L603–614](../../frontend/src/session/useGameSession.ts#L603-L614) · [index.ts L211–231](../../packages/engine/src/runtime/index.ts#L211-L231) · [00_开团与主持手册.md L2648–2648](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2648-L2648)

<a id="n-stage-gallery"></a>

- **03.3.6　回顾画卷与返回现场**　玩家
  - 普通画廊按本局已见列表浏览。只有仍能匹配画卷指令及其正文锚点时才可提取当时片段、回溯到该轮。正式历史适配器通常只带正文，已见画卷也被快照过滤，因此有图未必能跳回原轮。
  - [cgCatalog.ts L104–153](../../frontend/src/history/cgCatalog.ts#L104-L153) · [CgCurtain.tsx L357–385](../../frontend/src/presentation/CgCurtain.tsx#L357-L385) · [localEngineAdapter.ts L665–686](../../frontend/src/api/localEngineAdapter.ts#L665-L686) · [projection.ts L153–160](../../packages/engine/src/runtime/projection.ts#L153-L160)

### 声音与阅读提示

<a id="n-stage-music"></a>

- **03.4.1　选择当前配乐**　程序
  - 明确指定且有资源的曲目优先。否则先看终章和城外地点，再查公开正文里翩翩答应同行的表述，随后按偏院等室内地点或默认雪景选曲。这是界面的配乐判断，不能用听到的曲子证明承诺成立。
  - [AudioBar.tsx L27–60](../../frontend/src/presentation/AudioBar.tsx#L27-L60) · [AudioBar.tsx L62–102](../../frontend/src/presentation/AudioBar.tsx#L62-L102) · [localEngineAdapter.ts L277–289](../../frontend/src/api/localEngineAdapter.ts#L277-L289)

<a id="n-stage-audio"></a>

- **03.4.2　播放、环境声与静音**　玩家
  - 音乐、环境声和短音效分开控制。环境声优先响应指令，缺省按室内外切炉火或风声。同曲避免重启，单次音效按指令去重。可调总音量及分轨、暂停或静音，播放受限时仍可读文。
  - [AudioBar.tsx L136–189](../../frontend/src/presentation/AudioBar.tsx#L136-L189) · [audioEngine.ts L333–360](../../frontend/src/presentation/audioEngine.ts#L333-L360) · [audioEngine.ts L417–443](../../frontend/src/presentation/audioEngine.ts#L417-L443) · [audioEngine.ts L537–586](../../frontend/src/presentation/audioEngine.ts#L537-L586)

<a id="n-stage-host"></a>

- **03.4.3　区分主持说明与正文**　程序
  - 阅读器在同一稿的旁白中识别主持人提示、加值和掷骰说明，连续的引语可沿用主持口吻，回到普通叙述时结束。这里处理的是已输出文字的排版，旧档也能显示，不会据此再发起检定。
  - [hostVoice.ts L3–43](../../frontend/src/reader/hostVoice.ts#L3-L43) · [StoryBlockRow.tsx L233–264](../../frontend/src/reader/StoryBlockRow.tsx#L233-L264)

<a id="ch-journey"></a>

## 04　永定门到鸣玉园

初十至十四的相遇有几条来路。先看知宥在哪里、身体怎样，再看他赶得上哪场约。

[永定门与进城](流程图.md#map-gate)　[相遇、入府与约见](流程图.md#map-visit)　[改意、合作与追逐](流程图.md#map-plan)

### 初十 · 排队与去留

<a id="n-gate"></a>

- **04.1.1　永定门前的第一问**　玩家
  - 读完导语确认，或跳过导语，正戏都从初十傍晚排队开始。方知宥初到北京，发热无疹。矮个压低声音时，先听玩家决定是否偷听、继续排队、退队或另想办法。
  - [00_开团与主持手册.md L13–17](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L13-L17) · [00_开团与主持手册.md L549–550](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L549-L550) · [00_开团与主持手册.md L761–789](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L761-L789)

<a id="n-eavesdrop"></a>

- **04.1.2　偷听与第一次车卡**　协作
  - 第一次真要判定时才选写作、社交、体术、奸诈其一。此处难度 10，仅奸诈加 2。首次代掷示范取 14 至 18 点，自掷按报点结算。听漏的病家闲谈以后可另问，与快马无关。
  - [00_开团与主持手册.md L162–185](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L162-L185) · [00_开团与主持手册.md L789–801](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L789-L801) · [00_开团与主持手册.md L815–815](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L815-L815) · [rules.ts L7–30](../../packages/engine/src/domain/rules.ts#L7-L30)

<a id="n-retreat"></a>

- **04.1.3　主动退队养病**　玩家
  - 受查前主动退队在城外休养，定为寻常发热，后来换住处也沿用。十一醒来还有选择。获准快进才到十二傍晚退烧，此时仍在城外，永定门还开，可再受查。
  - [00_开团与主持手册.md L664–670](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L664-L670) · [00_开团与主持手册.md L863–873](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L863-L873) · [03_编剧补充规则.md L19–19](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L19-L19)

<a id="n-city-entry"></a>

- **04.1.4　轮到知宥受查**　主持
  - 守卫先等本人回答姓名、来处，再查病相。见疹拒绝入城，发热无疹送庙，二者皆无放行。叫他站到一旁时要等他行动。放行后去哪里投宿仍由玩家选。
  - [00_开团与主持手册.md L518–524](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L518-L524) · [00_开团与主持手册.md L813–821](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L813-L821) · [00_开团与主持手册.md L841–845](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L841-L845)

<a id="n-wine-rider"></a>

- **04.1.5　快马、酒车与宴讯**　协作
  - 留置后实际站定才接快马，获准进城则同轮接。快马只来一次，车上酒坛只带出通常宴讯。错过可问赶车人或掌柜。见瓶、认瓶、听清宴客与把消息告诉翩翩分别记。
  - [00_开团与主持手册.md L835–853](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L835-L853) · [03_编剧补充规则.md L17–17](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L17-L17) · [narrative.ts L277–280](../../packages/engine/src/domain/narrative.ts#L277-L280)

<a id="n-dream"></a>

- **04.1.6　首次睡实才有扬州梦**　主持
  - 不论身在城里城外，首梦跟着首次真正睡着的时点走。梦醒才记起方院、香囊、守夜与相别。迟睡也可先见人，只觉熟悉。翩翩须听见或看见相应言行才知道他记起了。
  - [00_开团与主持手册.md L676–678](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L676-L678) · [00_开团与主持手册.md L965–983](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L965-L983) · [00_开团与主持手册.md L1019–1021](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1019-L1021) · [event-tracking.ts L274–276](../../packages/engine/src/narrative/event-tracking.ts#L274-L276)

### 十一至十二 · 留观、转送与再入城

<a id="n-temple"></a>

- **04.2.1　痘神庙后殿留观**　主持
  - 入庙先交代晨检见疹会转送。每天早上只查在场者一次。初十入庙的默认病线，十一晨检尚无疹，白天才发现变化。告诉知宥再留一夜的后果，给他介入的机会。
  - [00_开团与主持手册.md L881–905](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L881-L905) · [03_编剧补充规则.md L21–23](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L21-L23) · [event-tracking.ts L277–285](../../packages/engine/src/narrative/event-tracking.ts#L277-L285)

<a id="n-transfer"></a>

- **04.2.2　见疹后去旧场院**　玩家
  - 十二早仍在后殿且晨检见疹才转送。离城后交接前留一次介入机会。到了旧场院可求医、筹水饭、另寻遮蔽。能离开场院，重新入城仍要面对当次查验。
  - [00_开团与主持手册.md L901–905](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L901-L905) · [00_开团与主持手册.md L923–931](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L923-L931)

<a id="n-return-city"></a>

- **04.2.3　顾福的家信与便车**　玩家
  - 须确经转送且十二下午仍在旧场院附近。顾福为家信搭话，主动提出捎他回城。应允便到城里交回合，疹与转送记录保留。问路还可得旧水关线索，能否通过另看。
  - [00_开团与主持手册.md L915–921](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L915-L921) · [00_开团与主持手册.md L933–943](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L933-L943) · [event-tracking.ts L288–290](../../packages/engine/src/narrative/event-tracking.ts#L288-L290)

<a id="n-late-entry"></a>

- **04.2.4　等到退痘才进城**　玩家
  - 若一直在城外，确认后可快进到退痘，仍由玩家决定动身。原线可在多铎起病日到其后第七天之间接入。城内事务照走，往后从当日知情人查起，错过的初遇不重演。
  - [00_开团与主持手册.md L945–949](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L945-L949) · [00_开团与主持手册.md L1160–1165](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1160-L1165)

<a id="n-lodging"></a>

- **04.2.5　客店、火德观、木料行**　玩家
  - 客店只记实问实答，火德观可商量借歇。病中可打听木料行后场，两夜共六十文，水饭另算，五日后要腾地方。租到屋仍要看体力，托信、出行和续住各自商量。
  - [00_开团与主持手册.md L530–534](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L530-L534) · [00_开团与主持手册.md L911–913](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L911-L913) · [00_开团与主持手册.md L951–963](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L951-L963)

### 十一至十四 · 相遇机会与线索

<a id="n-first-meet"></a>

- **04.3.1　后殿那一眼**　玩家
  - 十一在后殿先决定起不起身，走动听见响动后再决定是否循声。梦醒后亲见她抬脸才接完整相认。留在铺上、只远望或未睡实，按实际所见续演。异地近前也可相认。
  - [00_开团与主持手册.md L985–1023](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L985-L1023) · [03_编剧补充规则.md L23–23](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L23-L23)

<a id="n-fan"></a>

- **04.3.2　落扇、跟随与取扇**　玩家
  - 她匆匆离去掉了团扇时，先让玩家选拾、看、跟或归还。十二取扇要查失物去向、晨检结果与昨日约定。知宥若已被送走，翩翩来庙也会扑空。来过的消息要传到才知道。
  - [00_开团与主持手册.md L1025–1045](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1025-L1045) · [03_编剧补充规则.md L25–25](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L25-L25) · [event-tracking.ts L286–287](../../packages/engine/src/narrative/event-tracking.ts#L286-L287)

<a id="n-shops"></a>

- **04.3.3　前殿礼拜与衣饰铺**　玩家
  - 十一、十二趁她在庙，可从前殿望见礼拜。十一、十二或十四去衣服店、饰品店，病中也可在铺外候见。保证的是照面机会，走近、认出、搭话与私谈仍取决于现场。
  - [00_开团与主持手册.md L583–601](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L583-L601) · [00_开团与主持手册.md L909–909](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L909-L909) · [00_开团与主持手册.md L1049–1051](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1049-L1051)

<a id="n-street-clues"></a>

- **04.3.4　查案、刊书与物件**　玩家
  - 书铺、药铺、客店和街面都能结识经手人。听见宴讯后，还要从舞衣经手人、乐工或翩翩本人等查献舞，私召另查。刊书随意，物件取得、花费与去向依实际行动记录。
  - [00_开团与主持手册.md L650–662](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L650-L662) · [00_开团与主持手册.md L855–861](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L855-L861) · [00_开团与主持手册.md L1148–1166](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1148-L1166)

<a id="n-father"></a>

- **04.3.5　府门遇老林头**　玩家
  - 十一或十二白日头回到王府旁，有机会在门房撵人时搭话。同一局门外初遇只演一次。错过还可去火德观或法事碰见他。他能谈听过的旧俗，翩翩的打算留待本人说。
  - [00_开团与主持手册.md L1115–1135](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1115-L1135) · [00_开团与主持手册.md L1143–1145](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1143-L1145) · [03_编剧补充规则.md L33–37](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L33-L37)

<a id="n-ritual"></a>

- **04.3.6　火德观法事入府**　玩家
  - 法事通常十三白日，顺延到十四则父女照面也随之移后。向带队道人商量分工，可争取随行，只在获准处办差。父亲执意开口，翩翩最多冷淡回一句，知宥不在场要另听转述。
  - [00_开团与主持手册.md L561–562](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L561-L562) · [00_开团与主持手册.md L1131–1135](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1131-L1135) · [00_开团与主持手册.md L1226–1238](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1226-L1238)

### 府门与主府 · 从递话到探访

<a id="n-gate-message"></a>

- **04.4.1　春杏第一趟捎话**　协作
  - 方知宥以旧识报名，门房谢绝面见、主动问回话处，口头通报免骰。十一、十二白天留址，当日下午春杏去该处邀看戏。晚报要看回府和路程。代收后须知宥听到才算送达。
  - [00_开团与主持手册.md L1186–1216](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1186-L1216) · [03_编剧补充规则.md L33–33](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L33-L33)

<a id="n-palace"></a>

- **04.4.2　进府与探望**　玩家
  - 十一午后至十五赴宴前，已入主府专程求见要留照面机会。普通白日头两趟练舞、下棋交替，法事、看戏、备宴、卧病及离府优先。私谈告一段落才听见守卫，再看办法。
  - [00_开团与主持手册.md L590–590](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L590-L590) · [00_开团与主持手册.md L1298–1323](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1298-L1323) · [03_编剧补充规则.md L45–45](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L45-L45)

<a id="n-crack"></a>

- **04.4.3　全局只有一道墙缝**　主持
  - 开局在主府，绕查当前有缝的院墙就交代松砖、可容一人并停下。发现、推开、实际通过分开记。翩翩真正迁入偏院时才查，已发现便留在主府，未发现才随迁。
  - [00_开团与主持手册.md L1218–1224](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1218-L1224) · [03_编剧补充规则.md L35–35](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L35-L35)

<a id="n-seek-prince"></a>

- **04.4.4　找多铎与海成**　玩家
  - 十八日前多铎仍在府，专程去找可免骰到他所在的房门。通常白日在外书房、平夜在后寝，海成守门。到门口后怎么接近、能否见到另判。赴宴时按实际去向换场。
  - [00_开团与主持手册.md L560–560](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L560-L560) · [00_开团与主持手册.md L1323–1331](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1323-L1331) · [03_编剧补充规则.md L45–45](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L45-L45)

<a id="n-palace-letters"></a>

- **04.4.5　递帖与私信**　主持
  - 先看谁接信、何时转手、权限和内容。问安帖可约明日问进展，送到婆子手里仍须等交接。翩翩经人转信只写肯让经手人读到的话，私下未尽之言留到下次。
  - [00_开团与主持手册.md L1252–1260](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1252-L1260) · [00_开团与主持手册.md L1272–1282](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1272-L1282)

### 十三日落至十四夜 · 改意与再约

<a id="n-cost"></a>

- **04.5.1　日落前后的身体代价**　主持
  - 十一取得旧衣只算准备。原线十三日落才付代价，此前有效阻止或暂缓便按未付续演。此后仍可改十五的决定，已付代价保留，十四夜低热、十五带热赴宴、十六显疹卧床。
  - [00_开团与主持手册.md L536–538](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L536-L538) · [00_开团与主持手册.md L562–563](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L562-L563) · [00_开团与主持手册.md L696–704](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L696-L704)

<a id="n-theatre"></a>

- **04.5.2　鸣玉园看戏**　玩家
  - 十四去看《荆轲刺秦王》或等到散戏，就有机会见她。可从孩子报戏或春杏捎话得知。两人流露私谈意愿时春杏会找由头离开，若留看则见秦舞阳胆怯一折。
  - [00_开团与主持手册.md L592–592](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L592-L592) · [00_开团与主持手册.md L1055–1087](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1055-L1087) · [03_编剧补充规则.md L39–39](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L39-L39)

<a id="n-farewell"></a>

- **04.5.3　散戏与春杏第二趟**　主持
  - 只谈来意可问归期，旧事已明可约当晚。若由她先问爱意、知宥答爱她、缘由未明且未再约，回府想过才可能另遣春杏邀约。已有约照旧，承诺看舞和约见分开记。
  - [00_开团与主持手册.md L1087–1113](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1087-L1113) · [03_编剧补充规则.md L41–41](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L41-L41) · [event-tracking.ts L291–294](../../packages/engine/src/narrative/event-tracking.ts#L291-L294)

<a id="n-alliance"></a>

- **04.5.4　两人商量联手**　玩家
  - 知宥须当面提起专供那瓶酒。执意相助时翩翩先劝回，等他答后才谈胡旺。若他介意或轻薄她，联手终止，本局 PE 关闭。真要合作，双方各自承诺、时地与去处都要说妥。
  - [00_开团与主持手册.md L1333–1349](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1333-L1349) · [01_人物.md L705–746](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L705-L746) · [03_编剧补充规则.md L51–51](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L51-L51)

<a id="n-wine"></a>

- **04.5.5　厨库院的实际结果**　主持
  - 约在十三或十四夜，两方分工都实际完成才记宴酒事成。未谈妥、被发现、临时变更或席前受阻，依已办到的事续演。十五才谈已过这两夜，可以另提办法。准备成功后还要等席间结果。
  - [00_开团与主持手册.md L1343–1349](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1343-L1349) · [00_开团与主持手册.md L1353–1377](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1353-L1377)

### 偏离原线 · 追逐与解围

<a id="n-chase"></a>

- **04.6.1　两种王府追逐**　协作
  - 擅入或私会败露另起普通追逐，三回内一次办法奏效或掷成即脱身，连败才被拿住。府内行刺事发则须连续过三关，任一关失手即被拿。每关给玩家行动。前海夜宴另判。
  - [00_开团与主持手册.md L1381–1390](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1381-L1390) · [03_编剧补充规则.md L47–47](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L47-L47)

<a id="n-captured"></a>

- **04.6.2　扣问与扬州旧客**　主持
  - 被扣仍可回答、候问或等人。翩翩确知他被抓且活着便设法相救。若夜闯只为见她，且旧识和说辞对得上，管事可能愿私下了结，打出府便恢复自由。另有实据则依案续演。
  - [00_开团与主持手册.md L1394–1420](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1394-L1420) · [00_开团与主持手册.md L2203–2207](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2203-L2207)

<a id="n-death"></a>

- **04.6.3　知宥，快走呀**　玩家
  - 当面行刺失手、多铎还活着、翩翩亲见且来得及救，才有这一问。等玩家决定，走就接实际行动，执意留下才接《死于乱刀》并当轮结团。她不在眼前或人已被押走，接扣问。
  - [00_开团与主持手册.md L1424–1438](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1424-L1438) · [00_开团与主持手册.md L1553–1557](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1553-L1557) · [03_编剧补充规则.md L49–49](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L49-L49)

<a id="ch-banquet"></a>

## 05　花朝夜宴与偏院追查

十五夜从知宥当时的去处开场。宴酒引起席变后，原线的私召和病案追查不再照排，已付出的身体代价仍在。

[十五夜宴的两条后路](流程图.md#map-night)　[双人过湖与两份确讯](流程图.md#map-ice)　[偏院与原线病案](流程图.md#map-illness)

### 十五日 · 到岸、入场与观看

<a id="n-feast"></a>

- **05.1.1　清场、梳妆与候场**　玩家
  - 清晨雪止，前海岸上搭台，午后试乐。趁翩翩出府前，可在主府看她梳妆、商量见面或劝她收手。候场后可托人捎话。只答应献舞仍可放弃宴后的行动。
  - [00_开团与主持手册.md L1504–1516](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1504-L1516)

<a id="n-feast-entry"></a>

- **05.1.2　岸上、对岸或湖面入席**　玩家
  - 知宥没有宾席。可不去，隔湖观舞，依约办差，或在岸上争取街道入场机会。主动选冰面入场，先说明落水风险，失败从落水后交还行动。此处与散场过湖分别处理。
  - [00_开团与主持手册.md L1547–1551](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1547-L1551) · [03_编剧补充规则.md L59–59](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L59-L59)

<a id="n-dance"></a>

- **05.1.3　笛响前先停一轮**　主持
  - 能看见登台才接献舞。笛响前交还行动，选择留下且无变故才连演全舞和四段往事，曲终再停。中途改做他事便跟着玩家走。往事给玩家看，知宥只记亲历或听说过的部分。
  - [00_开团与主持手册.md L216–220](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L216-L220) · [00_开团与主持手册.md L1561–1567](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1561-L1567) · [03_编剧补充规则.md L57–57](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L57-L57)

<a id="n-song-end"></a>

- **05.1.4　曲终先兑现约定**　协作
  - 约曲终见，在回席前留出见面与行动时间。约散席见则等候，已在一起就接当前情境。只答应看舞、隔湖望见或没有相约，都不能自动算成约见。
  - [00_开团与主持手册.md L1286–1294](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1286-L1294) · [00_开团与主持手册.md L1621–1627](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1621-L1627)

<a id="n-solo"></a>

- **05.1.5　席间独自行动与离开**　协作
  - 场内对多铎动手只判一次，另对多尔衮的行动临场判断。失手时按眼前条件接解围或扣问。已动手后单人撤离，走冰面直接脱身，走街道另判一次。多铎死后还要核对各自去向。
  - [00_开团与主持手册.md L1553–1557](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1553-L1557) · [03_编剧补充规则.md L59–59](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L59-L59)

### 回席以后 · 两种走向

<a id="n-summons"></a>

- **05.2.1　原线空府与私召**　主持
  - 原线将散时近岸仍能叫住她。她先回府、多铎尚在送客，门锁但主府无人守卫，可趁此相见。候召、收到传召、决定赴召、行动完成分别核实，提前离开或收手会改写后续。
  - [00_开团与主持手册.md L594–594](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L594-L594) · [00_开团与主持手册.md L1178–1180](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1178-L1180) · [00_开团与主持手册.md L1629–1635](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1629-L1635)

<a id="n-feast-change"></a>

- **05.2.2　联手席变与海成留客**　主持
  - 按手册，专供宴酒临开席到岸，舞毕回席才开。联手计划实际奏效，两王席间发病，海成请旨留客。正常送客、候召及私召取消，当场只知急病，另等各自死讯。
  - [00_开团与主持手册.md L1369–1377](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1369-L1377) · [00_开团与主持手册.md L1508–1508](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1508-L1508) · [00_开团与主持手册.md L1627–1645](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1627-L1645)

<a id="n-reunion"></a>

- **05.2.3　同岸、隔湖与未赴宴**　玩家
  - 宴区内隔着人群对上眼便会合，免骰。已并肩就续眼前。同岸区外留给玩家呼唤的机会，隔湖只见她张望，未赴宴则等消息传来。约在别处要到约定时辰再判断。
  - [00_开团与主持手册.md L1645–1669](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1645-L1669)

<a id="n-street-exit"></a>

- **05.2.4　相扶走正路**　协作
  - 席变后两人会合，可留下谈话或选路。刑部尚书未到，给出合理理由坚持走正路，只判一次难度 7。成功按所请人数放行，失败仅暂留，仍可另想办法。尚书到场即可免骰离席。
  - [00_开团与主持手册.md L1673–1689](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1673-L1689) · [03_编剧补充规则.md L61–61](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L61-L61)

### 相扶过湖 · 只在两人选择这条路时

<a id="n-ice"></a>

- **05.3.1　前两险各留一回合**　玩家
  - 联手线席间会合，两人决定从台后冰面相扶离开才接三险。先遇薄冰裂开，再按她是否带热换第二险。各给一轮，办法奏效免骰。听两人是否继续，既有搀扶不重复。
  - [00_开团与主持手册.md L1693–1697](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1693-L1697) · [03_编剧补充规则.md L63–63](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L63-L63)

<a id="n-ice-rescue"></a>

- **05.3.2　第三险必救，停在冰上**　协作
  - 仍决定继续，知宥落水，翩翩必能拉他上冰。难度二十是免掷演出，可取她确知的本局小事，末项加十。程序核对加值序列、合计、当面与一次性。无声相拥即停，还没上岸。
  - [00_开团与主持手册.md L1699–1701](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1699-L1701) · [00_开团与主持手册.md L1843–1856](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1843-L1856) · [narrative.ts L234–262](../../packages/engine/src/domain/narrative.ts#L234-L262)

<a id="n-news"></a>

- **05.3.3　上岸与两份确讯**　主持
  - 先等知宥回应，再接上岸。联手线两王当夜各自死在府中，次晨才明病因。每人接到两份死讯的时刻各记，席上见病不能替代确讯。宫中忙于应变，此线不另起原线追查。
  - [00_开团与主持手册.md L1373–1377](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1373-L1377) · [00_开团与主持手册.md L1862–1870](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1862-L1870)

<a id="n-next-day"></a>

- **05.3.4　昨夜未见，次日接人**　玩家
  - 若席变后未见，春杏陪她回主府，次日知宥来时她仍在，才接这次会面。双方愿走，府门给个理由便放行，免骰。她已外出找人就接错身。原线十六日赴约另看病况与门规。
  - [00_开团与主持手册.md L1872–1888](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1872-L1888) · [03_编剧补充规则.md L59–59](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L59-L59)

### 十六至十八 · 去向、照料与信物

<a id="n-sick"></a>

- **05.4.1　报病与初诊**　主持
  - 先核实她是否已病、此时何在。原线十六上午春杏报病，此后到迁院前府医初诊，十六、十七仍在主府。已出府则跟落脚处续演。赴约与探视要依真实体力和行程落实。
  - [00_开团与主持手册.md L569–572](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L569-L572) · [00_开团与主持手册.md L1882–1898](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1882-L1898) · [event-tracking.ts L296–298](../../packages/engine/src/narrative/event-tracking.ts#L296-L298)

<a id="n-sachet"></a>

- **05.4.2　十七日香囊交给谁**　主持
  - 未约同行才斟酌是否留信物，亲交知宥、托父转交、暂存或自留各有条件。扑空照记，可待后来改意。已约同行便无须再交，旧嘱要等经手人听到才改变，给父亲盘缠另记。
  - [00_开团与主持手册.md L2262–2283](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2262-L2283) · [event-tracking.ts L299–301](../../packages/engine/src/narrative/event-tracking.ts#L299-L301)

<a id="n-annex"></a>

- **05.4.3　迁入独立偏院**　主持
  - 原线十八上午才迁院，婆子照料、春杏留主府，墙缝归属此时核对。未得地址先找经手人问。供给、备用钥匙的见闻、初诊与后续复诊各有来源，同日调医也不能补造复诊。
  - [00_开团与主持手册.md L1161–1165](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1161-L1165) · [00_开团与主持手册.md L1224–1224](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1224-L1224) · [00_开团与主持手册.md L1884–1904](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1884-L1904) · [event-tracking.ts L302–304](../../packages/engine/src/narrative/event-tracking.ts#L302-L304)

<a id="n-wall"></a>

- **05.4.4　隔墙、递帖与约见**　玩家
  - 送货男通常每天辰时一趟，回帖到谁手里要逐次确认。隔墙交谈看位置和声息，与有无缝分开。传短纸须有未挡住的缝和接手人，推开后才可通行。本人到院门还要看体力。
  - [00_开团与主持手册.md L1943–1959](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1943-L1959) · [00_开团与主持手册.md L1968–1977](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1968-L1977) · [00_开团与主持手册.md L1997–2007](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1997-L2007)

<a id="n-nursing"></a>

- **05.4.5　请医、探望与留夜**　玩家
  - 付钱求诊、得到许可、实际照料分别记。托人照顾要等人真做了才结清相应病险。进内院和留夜须有明确许可。遭拒仍能另请医者、求人照护或换路，已经做成的算数。
  - [00_开团与主持手册.md L2009–2019](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2009-L2019) · [00_开团与主持手册.md L2031–2035](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2031-L2035)

### 原线病案 · 多铎实际起病日为 D0

<a id="n-d0"></a>

- **05.5.1　D0 调走府医**　协作
  - 原线按前情在二月十八至廿五选定起病日，程序防止已选日被改写。实际起病才按农历顺推核对提醒。府医调去看多铎，偏院可能失护。旧档沿原记录，翩翩何时得知另记。
  - [00_开团与主持手册.md L542–544](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L542-L544) · [00_开团与主持手册.md L581–581](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L581-L581) · [00_开团与主持手册.md L624–628](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L624-L628) · [narrative.ts L274–276](../../packages/engine/src/domain/narrative.ts#L274-L276) · [event-tracking.ts L305–325](../../packages/engine/src/narrative/event-tracking.ts#L305-L325)

<a id="n-report"></a>

- **05.5.2　D＋1 发报与 D＋4 得报**　主持
  - 管事先问经手人，D＋1 傍晚甯古里带病讯与附报启程，D＋4 到军前。多尔衮回师，另遣快使先传回令。王府仍在等，病讯、附报、回令各自有送到的时刻。
  - [00_开团与主持手册.md L629–630](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L629-L630) · [00_开团与主持手册.md L636–638](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L636-L638) · [event-tracking.ts L314–325](../../packages/engine/src/narrative/event-tracking.ts#L314-L325)

<a id="n-order"></a>

- **05.5.3　D＋7 交接与 D＋8 执行**　主持
  - 第七日午后管事接令，傍晚偏院交接保命候问、催诊和守门。第八日当值者才逐次复核许可。照料要等人到，已完成的探访保留。翩翩察觉受查时转 R4.4，春杏另受提讯。
  - [00_开团与主持手册.md L631–632](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L631-L632) · [00_开团与主持手册.md L1910–1914](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1910-L1914) · [00_开团与主持手册.md L2021–2027](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2021-L2027) · [event-tracking.ts L314–325](../../packages/engine/src/narrative/event-tracking.ts#L314-L325)

<a id="n-inquiry"></a>

- **05.5.4　D＋10 假供与封缝**　主持
  - 原线春杏受迫供称翩翩知病赴召，假供只影响调查者判断。受命人拿到供词才问翩翩，再加强看管。裂缝若在偏院，柜子搬妥才封住，不能再递纸，能否听见另判。
  - [00_开团与主持手册.md L638–638](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L638-L638) · [00_开团与主持手册.md L1916–1918](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1916-L1918) · [00_开团与主持手册.md L2053–2059](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2053-L2059) · [event-tracking.ts L314–325](../../packages/engine/src/narrative/event-tracking.ts#L314-L325)

<a id="n-intervene"></a>

- **05.5.5　知宥介入的四个入口**　玩家
  - 他可提供亲历线索、引荐真实证人、协助仍愿呈请的老林头，或托受命人求见多尔衮。转呈、获答、面见与采信分开。问到他就等玩家回答，有可能被扣，失约后还可接寻人。
  - [00_开团与主持手册.md L2163–2207](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2163-L2207)

<a id="n-verdict"></a>

- **05.5.6　D＋12 后复核与裁决**　主持
  - 多铎病亡，多尔衮傍晚入京临丧，复核与裁处时间随本局。受命人报事实与疑点，多尔衮可认定谋害、疑重而秘密处死，或接受有据解释消解嫌疑。放人须另议，照护也要另查。
  - [00_开团与主持手册.md L633–646](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L633-L646) · [00_开团与主持手册.md L2061–2088](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2061-L2088) · [00_开团与主持手册.md L2092–2159](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2092-L2159) · [event-tracking.ts L314–325](../../packages/engine/src/narrative/event-tracking.ts#L314-L325)

### 七幅插图 · 接本轮亲眼所见

<a id="n-art-temple"></a>

- **05.6.1　CG01–03 庙中三景**　协作
  - 十一后殿衣架旁抬眼相望对应 01。十一或十二前殿礼拜，望见背影对应 02，走近看清侧脸对应 03。同轮只选落笔时最贴切的一幅，以后真换视角再看另一幅。十五席间相望用文字。
  - [00_开团与主持手册.md L2632–2638](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2632-L2638) · [00_开团与主持手册.md L2644–2648](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2644-L2648) · [scene-illustrations.ts L4–10](../../packages/engine/src/domain/scene-illustrations.ts#L4-L10)

<a id="n-art-mansion"></a>

- **05.6.2　CG04–05 府中所见**　主持
  - 十三或十四乔装为有合理差事的人入府、在人群中望见她，对应 04。十五傍晚身在府中，亲见翩翩为献舞梳妆才对应 05。日期与具体情境需由主持结合本轮正文判断。
  - [00_开团与主持手册.md L2639–2640](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2639-L2640) · [scene-illustrations.ts L11–14](../../packages/engine/src/domain/scene-illustrations.ts#L11-L14) · [scene-illustrations.ts L36–54](../../packages/engine/src/domain/scene-illustrations.ts#L36-L54)

<a id="n-art-door"></a>

- **05.6.3　CG06 · 门边去留未决**　协作
  - 手册限定王府或偏院门边，当面看清她的脸、正伤心思量要不要走。程序排除身份未明和隔墙，但候选描述也包含静坐、默然对望，门边与未决心境仍需主持按手册核对。
  - [00_开团与主持手册.md L2641–2641](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2641-L2641) · [scene-illustrations.ts L15–16](../../packages/engine/src/domain/scene-illustrations.ts#L15-L16) · [scene-illustrations.ts L44–50](../../packages/engine/src/domain/scene-illustrations.ts#L44-L50)

<a id="n-art-journey"></a>

- **05.6.4　CG07 · 城外相守**　协作
  - 须两人已经共同离京，后日谈里仍在一处。程序要求已记结局、共同在一起，且处于后日谈或完成阶段。谈到江南、约好同行或筹备出城不触发。整局展示记录随回溯保留。
  - [00_开团与主持手册.md L2642–2648](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2642-L2648) · [00_开团与主持手册.md L2398–2398](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2398-L2398) · [scene-illustrations.ts L31–49](../../packages/engine/src/domain/scene-illustrations.ts#L31-L49)

<a id="ch-people"></a>

## 06　人物、心境与承诺

Reflection 的编号供主持查当下心事。一句话能同时触动几处，已听懂的回答、已答应的事和仍想问的话要带到下一场。

[相认、心意与同行](流程图.md#map-people)　[同一句同行，处境不同](流程图.md#map-reflect)

### 各人知道的事与能做的事

<a id="n-zhiyou"></a>

- **06.1.1　方知宥的眼前与旧事**　玩家
  - 二十五岁，独自赴京，《狮驼国》上半部已成，是否求刊听玩家。初次睡实后才恢复相关往事。发热、发疹会影响体力、出入和住处，本场不会因此病死，其他危险照常。
  - [00_开团与主持手册.md L650–678](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L650-L678)

<a id="n-beast-view"></a>

- **06.1.2　主府兽视与前海群妖**　主持
  - 身在主府，满人和身份未明的府人显兽相，踏回街面即恢复人形。另址偏院、平日什刹海如常。十五夜只要望见夜宴就见群妖，隔湖这边街坊仍如常，身份按知宥所知。
  - [00_开团与主持手册.md L680–684](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L680-L684) · [03_编剧补充规则.md L43–43](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L43-L43) · [03_编剧补充规则.md L57–57](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L57-L57)

<a id="n-pianpian"></a>

- **06.1.3　林翩翩自己的打算**　主持
  - 二十七岁的林悔儿已是侧福晋。分别四年，她不知知宥的确切下落，仍喜欢他，又难信他也喜欢自己。她想为扬州、也为让人真正敬重她做一件大事，仍盼有一天活着回乡。
  - [00_开团与主持手册.md L686–700](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L686-L700) · [01_人物.md L20–32](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L20-L32)

<a id="n-knowledge"></a>

- **06.1.4　说给谁听，谁能知道**　协作
  - 主持分记事实、知宥所知、各人所知和误会。程序按人物保存采纳的记忆。私下念头、另一处发生的事和玩家看过的往事，须经亲见、亲闻或转述，才能成为对方可用的消息。
  - [00_开团与主持手册.md L216–224](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L216-L224) · [03_编剧补充规则.md L5–9](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L5-L9) · [prompt-instructions.ts L24–25](../../packages/engine/src/narrative/prompt-instructions.ts#L24-L25) · [host.ts L57–66](../../packages/engine/src/domain/host.ts#L57-L66)

<a id="n-boundaries"></a>

- **06.1.5　亲近、拒绝与越界**　主持
  - 按此刻意愿、关系和场合判断亲近。接受帮忙和同意接触分开。手册规定明确侵犯时停止展开，首次简短叫停并允许离开或拒绝，再次发生则结束本局，结局仍按事实核对。
  - [00_开团与主持手册.md L284–288](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L284-L288)

<a id="n-scope"></a>

- **06.1.6　愿意、许可、做到哪步**　主持
  - 先问这人听见了什么、正忙什么、为何肯帮、谁有权准许。临工、送物、诊看和留夜各有范围。有人改主意要记下缘由，已经获准并完成的事继续有效。
  - [00_开团与主持手册.md L2287–2310](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2287-L2310) · [00_开团与主持手册.md L2332–2340](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2332-L2340) · [01_人物.md L901–941](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L901-L941)

### 重逢与心意 · 分开记下答案

<a id="n-r0"></a>

- **06.2.1　R0 听见名字与相认**　主持
  - 门上报来姓名，她先知道他还活着。真正照面才演相认。后殿初望停给玩家，无行动再留一轮才转身。她第一次当面听清「悔儿」才接名字的旧忆，重访从上次进展继续。
  - [01_人物.md L118–126](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L118-L126) · [00_开团与主持手册.md L1017–1023](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1017-L1023)

<a id="n-r05"></a>

- **06.2.2　R0.5 为什么来北京**　玩家
  - 她想知道是偶遇还是专程来找。只说来刻书，可先当偶遇。说来找她，会再问缘故。答过的来意留着，提到回忆和爱意才分别接 R1 与 R2，先回应最牵动她的那部分。
  - [01_人物.md L130–136](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L130-L136)

<a id="n-r1"></a>

- **06.2.3　R1 记起了什么**　玩家
  - 只说全想起来，先问想起什么。亲口说起当年照顾、冷遇还未回答，完整问「那你还记得你是怎样待我的吗？」停给玩家。已解释过的就接他的回答，梦醒和道歉都不能代替谅解。
  - [01_人物.md L140–164](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L140-L164) · [00_开团与主持手册.md L2287–2289](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2287-L2289)

<a id="n-r2"></a>

- **06.2.4　R2 如今的爱意与缘由**　玩家
  - 先表明如今的爱或婚意，就能谈理由。只后悔当年，先问如今。若由她先问情意，他答明后，缘由留到下一场私谈。她听到了什么、信了什么、还想问什么分别记，R1 可另谈。
  - [01_人物.md L184–204](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L184-L204) · [01_人物.md L224–244](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L224-L244) · [03_编剧补充规则.md L27–31](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L27-L31)

<a id="n-r3"></a>

- **06.2.5　R3 是否还照原计划走**　玩家
  - 知宥提出能打动她的理由，她可以收手，也可能劝他同行动。答应想一晚只算考虑。即便已经付出身体代价，行动未完成仍可改。原行动完成或她确知多铎已死，这个问题才无需再议。
  - [01_人物.md L338–348](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L338-L348) · [01_人物.md L366–380](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L366-L380) · [00_开团与主持手册.md L2314–2318](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2314-L2318)

### 常规线同行 · R4 已合并 R5

<a id="n-r4"></a>

- **06.3.1　先查旧约，再听她所知**　主持
  - 已约同行，换日读档仍沿用。未定时按她当下的消息选 R4.1 至 R4.4。行动前要先谈清 R1、R2，病中原则相同。想活、想得人帮忙都可以更早说，联手另有例外。
  - [01_人物.md L384–405](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L384-L405) · [00_开团与主持手册.md L2320–2322](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2320-L2322)

<a id="n-r41"></a>

- **06.3.2　R4.1 原行动尚可改变**　玩家
  - 她若听懂当年在二十四桥的自己就值得敬重，R6 和 R3 可以一并落定。已邀同行才接「我跟你走」，隔窗也能亲口答。若没提同行，给两人坐一坐的时间。
  - [01_人物.md L394–394](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L394-L394) · [01_人物.md L471–503](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L471-L503)

<a id="n-r42"></a>

- **06.3.3　R4.2 已行动，仍在等**　主持
  - 尚无可信病讯，也没察觉府里查到自己。她会分辨无人提起和亲见多铎无恙。彼此谈明后愿应邀，哪怕今晚就走。可先离开再打听，已经约定的行期仍有效。
  - [01_人物.md L395–399](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L395-L399) · [01_人物.md L511–547](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L511-L547)

<a id="n-r43"></a>

- **06.3.4　R4.3 得到可信病讯**　主持
  - 行动已做，可信病讯传到且还没察觉受查。她终于能为自己高兴，也更舍不得死。商量去路时，真听过备用钥匙的事才可能想起。此时只知病讯，死讯另等。
  - [01_人物.md L396–399](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L396-L399) · [01_人物.md L551–561](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L551-L561) · [01_人物.md L585–589](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L585-L589) · [01_人物.md L611–613](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L611-L613)

<a id="n-r44"></a>

- **06.3.5　R4.4 察觉自己已被查**　主持
  - 她察觉看管收紧便转到这里，即使尚未听说多铎病了。晚到的病讯也在此承接。自估生机渺茫、仍想活和既有承诺可以并存。提讯内容及春杏遭遇另看是否传来。
  - [01_人物.md L397–401](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L397-L401) · [01_人物.md L593–599](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L593-L599) · [00_开团与主持手册.md L1912–1918](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1912-L1918)

### 其他牵挂 · 可与主谈话交织

<a id="n-r6"></a>

- **06.4.1　R6 她怎样看自己**　主持
  - 她想做成一件让人真心敬她的事。可能因知宥的实答释怀，也可能在听说多铎生病后为自己骄傲，却愈发舍不得死。收手、病情、案情与她如何看自己要分别续写。
  - [01_人物.md L603–619](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L603-L619)

<a id="n-r7"></a>

- **06.4.2　R7 临别才肯答的话**　主持
  - 先前确实问过过得好不好、幸福或开心，她当时避答，已经道别并转身，才回头按原问题和所指日子回答。邀约在道别前，没问、已经说开或未分别都略去。
  - [01_人物.md L623–629](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L623-L629) · [00_开团与主持手册.md L1099–1099](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1099-L1099)

<a id="n-r8"></a>

- **06.4.3　R8 知宥独自成事**　主持
  - 多铎之死由知宥独自促成。先看翩翩有没有听到死讯，再看是否知道是他、是否确知他平安。她亲眼看见他就不补等候。未见则按手里的住处或回话线索找人。
  - [01_人物.md L633–649](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L633-L649) · [03_编剧补充规则.md L65–65](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L65-L65)

<a id="n-r-pe"></a>

- **06.4.4　联手后她先开口**　主持
  - 以她确知两王都已身亡的那一刻记录 R2，分开则重逢后先同喜。当时 R2 未完，可跳过常规 R1、R2、R4，由她主动表白再听回答。已谈明就接旧约，最后是否达成 PE 另判。
  - [01_人物.md L750–768](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L750-L768) · [01_人物.md L806–808](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L806-L808) · [03_编剧补充规则.md L65–65](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L65-L65)

<a id="n-carry-talk"></a>

- **06.4.5　说到半句，换场再接**　主持
  - 记她实际听到什么、哪句改变了心意、还有哪一句等知宥答。重见先核对中间得到的新消息，再从那处接下去。若她渐渐能期待往后的日子，也让她主动提主意、表达喜欢或不满。
  - [01_人物.md L794–818](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L794-L818) · [01_人物.md L1004–1063](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L1004-L1063)

### 约定与失约 · 先听到，再应下

<a id="n-appointment"></a>

- **06.5.1　约的是哪一次见面**　协作
  - 看舞、曲终相见、散席再见、十六日接人、联手与同行分开核对。听到并答应的才算约定。嘱她别等时，她反问「你肯走么？」应留一轮，「好呀」不能记作同意独自走。
  - [00_开团与主持手册.md L1286–1294](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1286-L1294) · [01_人物.md L855–873](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L855-L873)

<a id="n-missed"></a>

- **06.5.2　等不到人怎么办**　主持
  - 先核约定时地。仅约看舞、口信未到或时辰未至不算失约。确实未到，她有力气又知住处就找，只知留话处先问。扑空可留京边等边找。确知被捕且活着才转营救。
  - [01_人物.md L871–887](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L871-L887) · [00_开团与主持手册.md L1292–1294](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1292-L1294)

<a id="n-maid"></a>

- **06.5.3　春杏知道多少，要不要带她**　玩家
  - 春杏认人依先前见闻，捎话只知受托内容。出走默认两人私议。若她已知此事或翩翩想带她走，先问知宥，听完再看是否邀请、春杏愿不愿意和实际是否同行。
  - [00_开团与主持手册.md L741–741](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L741-L741) · [01_人物.md L407–407](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L407-L407) · [03_编剧补充规则.md L67–67](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L67-L67)

<a id="n-father-aid"></a>

- **06.5.4　老林头的帮忙与返乡**　主持
  - 他要相信是女儿本意，且留下更险或他能让她少受苦，风险和体力也容许，才肯明知帮她出走。可只应一件事。拿到盘缠便准备返乡，晚走另须有事、有用且担得起。
  - [01_人物.md L1184–1212](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L1184-L1212)

### 府中与城中 · 各管一段

<a id="n-staff"></a>

- **06.6.1　门房、管事与海成**　主持
  - 门房管来客和传话，管事管人手、供给与请示，海成随多铎守门、赴宴，按亲见回答。管事可调派仆役或请医，内宅和留夜仍需明许，受命查问与最终裁决另有其人。
  - [00_开团与主持手册.md L738–746](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L738-L746) · [00_开团与主持手册.md L2011–2017](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2011-L2017) · [00_开团与主持手册.md L2074–2080](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2074-L2080)

<a id="n-annex-staff"></a>

- **06.6.2　婆子、送货人、医者与看守**　主持
  - 婆子守钥匙，照料有疏漏。送货人按趟交接，医者依亲诊和所听交代见解，看守按接令后的实际安排核查。各自只知经手事务，担心问责时也可能选择催办或上报。
  - [00_开团与主持手册.md L747–750](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L747-L750) · [00_开团与主持手册.md L1900–1904](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1900-L1904) · [00_开团与主持手册.md L2023–2029](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2023-L2029)

<a id="n-city-staff"></a>

- **06.6.3　城中经手人与过路人**　主持
  - 老王知道城南人情，看院人只见晨检与自己当班的事。城门、寺庙、王府、客店各本簿独立。商贩顾买卖，雇工顾报酬和风险，受托时只承担肯应下的那一步。
  - [00_开团与主持手册.md L290–312](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L290-L312) · [00_开团与主持手册.md L743–744](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L743-L744) · [00_开团与主持手册.md L751–757](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L751-L757)

<a id="ch-end"></a>

## 07　离京、生还与五类结局

知宥一死立即收束。其余先给玩家解决去向、会合与生存风险的机会。事实齐备时按结局表从上往下取首个相符项。

[从离府到安顿](流程图.md#map-leave)　[五种结局如何区分](流程图.md#map-endings)　[结团不等于立即停笔](流程图.md#map-after)

### 离府与离京 · 每一步分开落定

<a id="n-release"></a>

- **07.1.1　正式请准离府**　玩家
  - 原线多铎仍在须他点头，病亡后通常先解谋害之嫌，再由有权者决定放人和交领。呈请、送达、听取、获答、批准分开。眼下不可能获准时，可只争取递达或查问程序。
  - [00_开团与主持手册.md L2140–2159](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2140-L2159) · [00_开团与主持手册.md L2223–2236](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2223-L2236)

<a id="n-escape"></a>

- **07.1.2　另谋出路与城里落脚**　玩家
  - 不经正式准许也可设法脱离控制。要看意愿、体力、实际出院、衣着身份、盘缠、帮手和住处。府里发现人不见、消息传到守门人各有时点，城门通常出宽入严。
  - [00_开团与主持手册.md L528–534](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L528-L534) · [00_开团与主持手册.md L2031–2035](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2031-L2035) · [00_开团与主持手册.md L2211–2221](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2211-L2221)

<a id="n-departure"></a>

- **07.1.3　分头或共同离京**　玩家
  - 过城门、船已启行或确以别法离开北京才算，门边折返仍在城内。分头出城且事先有约，须赴约后确已结伴才算共同离京。各自上路就分记，不能替两人安排重逢。
  - [00_开团与主持手册.md L2238–2244](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2238-L2244) · [00_开团与主持手册.md L2360–2360](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2360-L2360)

<a id="n-pursuit"></a>

- **07.1.4　河开与城外追踪**　主持
  - 二月下旬河冰渐松，船期、人手、钱和陆路看本局。已有查访人要继续记谁派来、查到什么、是否有人跟到城外。雇主、其他经手人的见闻和留下的线索仍可能起作用。
  - [00_开团与主持手册.md L236–236](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L236-L236) · [00_开团与主持手册.md L617–621](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L617-L621) · [00_开团与主持手册.md L2217–2221](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2217-L2221)

### 逃离后初次安顿 · 只判翩翩的病险

<a id="n-care"></a>

- **07.2.1　有无真正照料过她**　主持
  - 出城前后喂水、替她安排歇息处、为病弱的她承重，或所托之人实际照料过，都能化解病死风险。只答应、只牵手或她在冰上救知宥另记。无风险或已化解直接兑现。
  - [00_开团与主持手册.md L462–476](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L462-L476) · [00_开团与主持手册.md L2248–2252](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2248-L2252) · [03_编剧补充规则.md L69–69](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L69-L69)

<a id="n-care-window"></a>

- **07.2.2　尚未照护先留一回合**　玩家
  - 首次安顿时仍有病死危险且从未照护，先写她的情形与能做的事，给玩家一次回应。分开时查能否亲办或托到人，不凭空重逢。回应后仍有风险且从未照护，才用命运骰。
  - [00_开团与主持手册.md L464–476](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L464-L476) · [00_开团与主持手册.md L2250–2250](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2250-L2250)

<a id="n-fate"></a>

- **07.2.3　命运骰与同局锁定**　协作
  - 正式流程由主持判断适用并请求。程序提供代掷或自报 d20，整局同一标识，回溯也沿用已锁结果。无加值，1 至 10 亡，11 至 20 生。概率仅供主持，公开只提示看运气。
  - [00_开团与主持手册.md L466–480](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L466-L480) · [ending.ts L21–27](../../packages/engine/src/domain/ending.ts#L21-L27) · [fate.ts L23–77](../../packages/engine/src/runtime/fate.ts#L23-L77) · [rules.ts L51–54](../../packages/engine/src/domain/rules.ts#L51-L54)

<a id="n-wait-end"></a>

- **07.2.4　尚未落定就继续**　玩家
  - 只要还能赴约、找人或改变去向就留回合。原行动已做但多铎生死未明，安顿后推进到确讯再判。没到场、失约、被扣、已离席或说愿同行都不足以认定终局。
  - [00_开团与主持手册.md L2348–2350](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2348-L2350) · [00_开团与主持手册.md L2384–2386](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2384-L2386)

<a id="n-check-end"></a>

- **07.2.5　主持判事实，程序记结局**　协作
  - 有死亡先查死亡，其他事实齐备当轮报结局与一句缘由。表外依实情收住，内部 OTHER 不另起公开结局名。主持按手册分类，程序拒绝冲突结果并记录阶段，没有逐项代判表中条件。
  - [00_开团与主持手册.md L2348–2364](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2348-L2364) · [00_开团与主持手册.md L2384–2386](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2384-L2386) · [prompt-instructions.ts L30–30](../../packages/engine/src/narrative/prompt-instructions.ts#L30-L30) · [narrative.ts L281–287](../../packages/engine/src/domain/narrative.ts#L281-L287) · [host.ts L67–71](../../packages/engine/src/domain/host.ts#L67-L71)

### 结局表 · 由上至下取首项

<a id="n-be"></a>

- **07.3.1　BE · 任一人死亡**　主持
  - 方知宥死亡即结团，从他最后的感受收住，翩翩的处境写到他所知。《死于乱刀》演完不再追加结尾。他仍活着而翩翩死亡，给他听到死讯时回应的机会。
  - [00_开团与主持手册.md L2348–2354](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2348-L2354) · [00_开团与主持手册.md L2384–2384](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2384-L2384)

<a id="n-ne"></a>

- **07.3.2　NE · 她活着，未逃离**　主持
  - 两人仍活着，翩翩的去向已经确定，最终未脱离王府控制并离开北京，交代留下或分别的经过。若仍可以改变去留，先交回合让玩家继续。
  - [00_开团与主持手册.md L2350–2355](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2350-L2355) · [00_开团与主持手册.md L2360–2360](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2360-L2360)

<a id="n-pe"></a>

- **07.3.3　PE · 联手后共同离京**　主持
  - 两人确实联手，使多铎与多尔衮同夜身亡，两人共同离京并都生还，四项同立才进历史尾声。没生病也能达成。只有口头约定、各自独立成事或两王异夜身亡，改查下一项。
  - [00_开团与主持手册.md L2356–2364](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2356-L2364) · [03_编剧补充规则.md L71–71](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L71-L71)

<a id="n-he"></a>

- **07.3.4　HE · 两人活着逃出北京**　主持
  - 未满足 PE，多铎已死，知宥和翩翩都活着逃出北京即可。知宥独自促成多铎之死也适用。最终各走各路仍算，不从结局推定双方相爱、和解或日后一定再见。
  - [00_开团与主持手册.md L2357–2364](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2357-L2364) · [01_人物.md L826–826](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L826-L826)

<a id="n-unnamed"></a>

- **07.3.5　无名 · 她脱身，多铎仍活**　主持
  - 知宥仍活着，翩翩逃离且生还，多铎还活着且影响结局的事情已了。未出现症状就按眼前平安收束。免去多铎病亡引起的调查，府中失踪与本局留下的线索仍按实情处理。
  - [00_开团与主持手册.md L2358–2364](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2358-L2364) · [00_开团与主持手册.md L2366–2372](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2366-L2372)

### 宣布结团与后日谈

<a id="n-consequence"></a>

- **07.4.1　只写本局实际代价**　主持
  - 身体变化、旧怨、改名、债务、失物、分离或未报之仇，确有其事才写。手稿是否在、是否仍能写书、能否回乡等均接本局选择，不给已经化解的事添一笔永久后果。
  - [00_开团与主持手册.md L2364–2364](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2364-L2364) · [00_开团与主持手册.md L2374–2378](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2374-L2378)

<a id="n-reconcile"></a>

- **07.4.2　融化坚冰与和解**　玩家
  - 离府后、刚出城，若安全独处，可以先谈。到结团后双方仍能相见、愿意见面且还有未说开的话，转到安全场景让翩翩起头，等玩家答。说过的承诺照旧，无须重演。
  - [00_开团与主持手册.md L2388–2392](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2388-L2392) · [01_人物.md L822–846](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L822-L846)

<a id="n-epilogue"></a>

- **07.4.3　HE 与无名的来日**　协作
  - 相聚便接两人真正想过的生活，分开只写知宥最后所知。仅 HE 在最后答复结束、阶段进入完成时，程序附上原稿二周目邀请，是否重开由玩家决定。无名按本局收住。
  - [00_开团与主持手册.md L2394–2404](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2394-L2404) · [01_人物.md L814–818](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/01_%E4%BA%BA%E7%89%A9.md#L814-L818) · [jobs.ts L333–335](../../packages/engine/src/runtime/jobs.ts#L333-L335) · [jobs.ts L353–367](../../packages/engine/src/runtime/jobs.ts#L353-L367)

<a id="n-pe-epilogue"></a>

- **07.4.4　PE 马车问答与桂林报捷**　协作
  - 退烧后或平安上路的安静午后，在马车上聊扬州。问还记得么、他们会聊些什么，各停一次。玩家答完再继续到桂林。主持依刊印情况选原文，程序载入对应版本，书稿另有去向可另写。
  - [00_开团与主持手册.md L2440–2446](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2440-L2446) · [00_开团与主持手册.md L2492–2496](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2492-L2496) · [00_开团与主持手册.md L2526–2536](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2526-L2536) · [writer.ts L120–132](../../packages/engine/src/narrative/writer.ts#L120-L132) · [jobs.ts L327–332](../../packages/engine/src/runtime/jobs.ts#L327-L332) · [jobs.ts L345–352](../../packages/engine/src/runtime/jobs.ts#L345-L352)

<a id="ch-turn"></a>

## 08　回合与恢复

一次操作先核对存档，再进入即时处理或主持队列。玩家看到的正文、正在处理的任务、停下来等谁答复，各有独立记录。

[一条命令怎样落档](流程图.md#map-turn)　[停止、失败与重启](流程图.md#map-recover)

### 先确认这次操作能否执行

<a id="n-turn-in"></a>

- **08.1.1　校验指令和文字**　程序
  - 引擎接受 18 类操作。先核对格式和所属游戏，行动与改稿等文字各限 4,096 个 UTF-16 代码单元。新请求通过编号和版本核对后，行动、场外提问、快进条件及改稿还要经过内容检查。
  - [public.ts L95–126](../../packages/contracts/src/public.ts#L95-L126) · [public.ts L6–10](../../packages/contracts/src/public.ts#L6-L10) · [commands.ts L47–76](../../packages/engine/src/runtime/commands.ts#L47-L76) · [content-guard.ts L39–49](../../packages/engine/src/domain/content-guard.ts#L39-L49)

<a id="n-turn-id"></a>

- **08.1.2　识别重复提交**　程序
  - 同一局按操作编号核对请求指纹。内容相同就取回原受理结果，只有对应任务仍在原队列时才补调度。内容不同则报冲突。数据库已提交却没收到确认时，也先查回执。
  - [commands.ts L39–63](../../packages/engine/src/runtime/commands.ts#L39-L63) · [commands.ts L83–101](../../packages/engine/src/runtime/commands.ts#L83-L101)

<a id="n-turn-versions"></a>

- **08.1.3　核对路线和两个版本**　程序
  - 操作必须属于当前路线。路线的状态版本记录世界变化，整局的会话版本还能识别排队、改稿、切线等操作。版本不符要重新同步。若停止请求指向当前历史中已落定的回合，直接返回现状。
  - [commands.ts L63–82](../../packages/engine/src/runtime/commands.ts#L63-L82) · [transitions.ts L80–92](../../packages/engine/src/runtime/transitions.ts#L80-L92)

<a id="n-turn-allowed"></a>

- **08.1.4　谁来接下一句**　程序
  - 程序根据待处理回合和回应点列出可用命令。人物在等答复时，玩家要亲自行动。尚在确认判定时先处理骰子。已完结的故事仍可场外提问或查看历史，不能继续推演。
  - [projection.ts L74–127](../../packages/engine/src/runtime/projection.ts#L74-L127) · [public.ts L12–16](../../packages/contracts/src/public.ts#L12-L16)

### 四种进入故事的方式

<a id="n-turn-intro"></a>

- **08.2.1　进入永定门**　玩家
  - 新局先保存固定导语。确认和跳过都会写入同一段城门正文，解除导语状态。若直接输入第一步行动，程序先自动补上城门入场，再将行动交给主持。
  - [index.ts L121–136](../../packages/engine/src/runtime/index.ts#L121-L136) · [commands.ts L111–118](../../packages/engine/src/runtime/commands.ts#L111-L118) · [commands.ts L178–194](../../packages/engine/src/runtime/commands.ts#L178-L194)

<a id="n-turn-action"></a>

- **08.2.2　亲自行动或让主持继续**　玩家
  - 自由输入代表方知宥这一步的授权。通常只有主持留下允许继续的回应点，才可不填行动直接续写。旧档无主持记录且处于宣告结局或后日谈阶段时，也兼容直接续写。
  - [projection.ts L83–97](../../packages/engine/src/runtime/projection.ts#L83-L97) · [commands.ts L178–194](../../packages/engine/src/runtime/commands.ts#L178-L194)

<a id="n-turn-aside"></a>

- **08.2.3　场外问答保留原问题**　协作
  - 场外问题也会形成可读记录。主持只能交场外回答，不能带出判定、演出或世界变化。系统沿用原回应点，人物刚才的提问仍等玩家答复，故事时钟停在原处。
  - [narrative.ts L310–326](../../packages/engine/src/domain/narrative.ts#L310-L326) · [projection.ts L55–65](../../packages/engine/src/runtime/projection.ts#L55-L65) · [narrative.ts L425–429](../../packages/engine/src/domain/narrative.ts#L425-L429)

<a id="n-turn-skip"></a>

- **08.2.4　只在授权范围内等候**　协作
  - 快进要求没有待处理回合，且处于自由行动或可继续状态。上限取请求分钟、七天、年末剩余时间中的最小值。中途遇事可提前停，不能借等候代玩家移步、交物或作答。
  - [commands.ts L171–177](../../packages/engine/src/runtime/commands.ts#L171-L177) · [fast-forward.ts L4–27](../../packages/engine/src/domain/fast-forward.ts#L4-L27) · [narrative.ts L291–296](../../packages/engine/src/domain/narrative.ts#L291-L296) · [narrative.ts L374–386](../../packages/engine/src/domain/narrative.ts#L374-L386) · [fast-forward-boundary.ts L35–44](../../packages/engine/src/domain/fast-forward-boundary.ts#L35-L44)

### 交给主持，再核对提交权

<a id="n-turn-queue"></a>

- **08.3.1　受理并排队**　程序
  - 新回合记下开始时的状态、已采纳历史和回应点。排队时增加会话版本，绑定待处理轮与当时的双版本，写入任务和通知。事务成功后才启动生成，受理回执并不表示正文已经写完。
  - [transitions.ts L21–27](../../packages/engine/src/runtime/transitions.ts#L21-L27) · [transitions.ts L80–92](../../packages/engine/src/runtime/transitions.ts#L80-L92) · [commands.ts L77–99](../../packages/engine/src/runtime/commands.ts#L77-L99)

<a id="n-turn-claim"></a>

- **08.3.2　领取本次执行令牌**　程序
  - 开工前复查当前路线、待处理轮、任务状态和双版本。领取成功后分配独立的尝试编号与令牌，按该轮开始前的采纳链整理证据。锁过骰时一并带上既定结果。
  - [jobs.ts L192–224](../../packages/engine/src/runtime/jobs.ts#L192-L224) · [jobs.ts L225–276](../../packages/engine/src/runtime/jobs.ts#L225-L276)

<a id="n-turn-check"></a>

- **08.3.3　检验主持交来的提案**　协作
  - 主持交正文、回应点和裁定。程序检查结构、身份、知情范围、时间及越权行为。提议判定就先停下等待玩家。无判定则试算事件和可见正文，失败稿不能成为本局事实。
  - [jobs.ts L318–344](../../packages/engine/src/runtime/jobs.ts#L318-L344) · [narrative.ts L299–333](../../packages/engine/src/domain/narrative.ts#L299-L333) · [narrative.ts L334–419](../../packages/engine/src/domain/narrative.ts#L334-L419)

<a id="n-turn-events"></a>

- **08.3.4　逐项更新世界记录**　程序
  - 同一回合先碰面后分别，可分两步记录。时间、位置、现场可见性、里程碑、物品、人物所知和结局，按获准的变更依次更新。程序另记回应点、教学使用与命运结果。
  - [narrative.ts L184–204](../../packages/engine/src/domain/narrative.ts#L184-L204) · [host.ts L19–73](../../packages/engine/src/domain/host.ts#L19-L73) · [reducer.ts L28–35](../../packages/engine/src/domain/reducer.ts#L28-L35) · [narrative.ts L387–415](../../packages/engine/src/domain/narrative.ts#L387-L415)

<a id="n-turn-commit"></a>

- **08.3.5　整轮一起落库**　程序
  - 提交前再次验证任务令牌、双版本、当前路线和尝试状态。首份有效结果连同正文、事件、世界状态、回应点、任务结果与通知一起提交。已采纳回合的重写只增候选，不替换当前路线。
  - [jobs.ts L284–297](../../packages/engine/src/runtime/jobs.ts#L284-L297) · [jobs.ts L419–460](../../packages/engine/src/runtime/jobs.ts#L419-L460) · [jobs.ts L472–479](../../packages/engine/src/runtime/jobs.ts#L472-L479) · [jobs.ts L512–520](../../packages/engine/src/runtime/jobs.ts#L512-L520)

<a id="n-turn-view"></a>

- **08.3.6　取公开快照**　程序
  - 优先展示待处理轮，已选本事后才显示普通判定预览。快照还列出公开时地、可用命令、舞台、已解锁地图和曝光记录。有待处理轮时暂停下发新演出，内部记录留在引擎。
  - [projection.ts L143–179](../../packages/engine/src/runtime/projection.ts#L143-L179)

### 通知、停止与故障恢复

<a id="n-turn-notify"></a>

- **08.4.1　断流后从游标补读**　程序
  - 状态、提交、切线及 CG 曝光通知按游标持久保存。订阅期间会定时查新，也能从旧游标补读。写作、提取、修复等临时进度只作提示，断流后可查快照和单轮详情。
  - [jobs.ts L101–157](../../packages/engine/src/runtime/jobs.ts#L101-L157) · [transaction.ts L177–189](../../packages/engine/src/storage/transaction.ts#L177-L189) · [transaction.ts L203–206](../../packages/engine/src/storage/transaction.ts#L203-L206) · [public.ts L198–204](../../packages/contracts/src/public.ts#L198-L204)

<a id="n-turn-stop"></a>

- **08.4.2　停止与提交谁先完成**　程序
  - 停止先落库就撤销任务令牌并取消请求，迟到的结果失去写入权。首次生成会停在待恢复轮，重写则回到已有采纳稿。若提交抢先完成，随后停止也不会撤销正文。
  - [commands.ts L64–68](../../packages/engine/src/runtime/commands.ts#L64-L68) · [commands.ts L196–200](../../packages/engine/src/runtime/commands.ts#L196-L200) · [commands.ts L291–299](../../packages/engine/src/runtime/commands.ts#L291-L299) · [transitions.ts L94–107](../../packages/engine/src/runtime/transitions.ts#L94-L107) · [jobs.ts L284–297](../../packages/engine/src/runtime/jobs.ts#L284-L297)

<a id="n-turn-fail"></a>

- **08.4.3　失败时保存可恢复状态**　程序
  - 模型连接、无效提案及生成故障会返回不同错误。首次写作失败时保留待处理轮和已锁结果，已有正文的重写失败时保留旧稿。提交确认丢失后，已失效的令牌不能再把成功改成失败。
  - [jobs.ts L462–469](../../packages/engine/src/runtime/jobs.ts#L462-L469) · [jobs.ts L481–509](../../packages/engine/src/runtime/jobs.ts#L481-L509) · [projection.ts L16–34](../../packages/engine/src/runtime/projection.ts#L16-L34)

<a id="n-turn-retry"></a>

- **08.4.4　重试原轮或换行动**　玩家
  - 本路线最新的行动、问答、续写或快进可重新生成。未完成的回合需先失败或停止，已锁普通骰及命运骰沿用原结果。无判定的失败轮可以换行动，失败的场外提问也可换题。
  - [commands.ts L178–188](../../packages/engine/src/runtime/commands.ts#L178-L188) · [commands.ts L201–208](../../packages/engine/src/runtime/commands.ts#L201-L208) · [projection.ts L74–85](../../packages/engine/src/runtime/projection.ts#L74-L85)

<a id="n-turn-restart"></a>

- **08.4.5　重启时找回未完任务**　程序
  - 启动或导入后检查当前路线的待处理轮。仍有本地执行者持有相同令牌时跳过。无人持有的运行中任务先撤销旧令牌，转入待恢复，再和原排队任务一起调度。已失败或已停止的回合等玩家操作。
  - [index.ts L113–119](../../packages/engine/src/runtime/index.ts#L113-L119) · [index.ts L253–260](../../packages/engine/src/runtime/index.ts#L253-L260) · [jobs.ts L168–190](../../packages/engine/src/runtime/jobs.ts#L168-L190)

<a id="ch-dice"></a>

## 09　判定与锁骰

先看这一步有没有悬念，再讲清成败后果。程序保管骰值，主持兑现结果。永定门教学、双人冰面和命运骰各有独立规则。

[普通判定与教学骰](流程图.md#map-roll)　[命运骰与免掷例外](流程图.md#map-fate)

### 什么时候真正掷骰

<a id="n-dice-trigger"></a>

- **09.1.1　判断有没有必要掷**　主持
  - 日常且结果确定的事直接做到，办不到则讲清原因。只有结果未定且成败改变后续时才提出判定。准备充分可以消除障碍，条件不变沿用原判，换办法或补足条件才另判。
  - [00_开团与主持手册.md L390–406](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L390-L406) · [00_开团与主持手册.md L442–454](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L442-L454)

<a id="n-dice-difficulty"></a>

- **09.1.2　难度与可行性**　协作
  - 手册给出的参考难度从 5 到 20，超过 20 应说明办不到或让玩家改善条件。当前提示和数据契约接受 2 至 22 的整数。因此是否应掷、能否降低难度仍依赖主持判断。
  - [00_开团与主持手册.md L423–448](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L423-L448) · [prompt-instructions.ts L29–30](../../packages/engine/src/narrative/prompt-instructions.ts#L29-L30) · [internal.ts L104–108](../../packages/contracts/src/internal.ts#L104-L108)

<a id="n-dice-preview"></a>

- **09.1.3　先停在结果之前**　程序
  - 普通提骰只接受玩家行动，不能夹带其他裁定、世界事件或已有骰的第二次判定。程序暂存预览正文和判定编号，预览没有结果状态，也不会产生演出或入选历史。
  - [narrative.ts L216–232](../../packages/engine/src/domain/narrative.ts#L216-L232) · [jobs.ts L381–397](../../packages/engine/src/runtime/jobs.ts#L381-L397)

<a id="n-dice-setup"></a>

- **09.1.4　第一次需要时选本事**　玩家
  - 第一次实际要判定才选四年经历，写作、社交、体术、奸诈四选一。程序单独记下选择，再重算当前判定。匹配这一步所用本事才加 2，其余裸掷，取消本次行动仍保留已选本事。
  - [00_开团与主持手册.md L338–353](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L338-L353) · [commands.ts L119–135](../../packages/engine/src/runtime/commands.ts#L119-L135) · [rules.ts L7–19](../../packages/engine/src/domain/rules.ts#L7-L19) · [commands.ts L278–289](../../packages/engine/src/runtime/commands.ts#L278-L289)

### 玩家确认与普通判定

<a id="n-dice-choice"></a>

- **09.2.1　看完风险再选择**　玩家
  - 确认前可看到行动范围、难度、本事加值、成功收益和失败后果。骰源、原点、总数和成败都为空。玩家可让主持代掷、自掷报点或取消，普通提案阶段还可直接换行动。
  - [public.ts L43–58](../../packages/contracts/src/public.ts#L43-L58) · [projection.ts L100–109](../../packages/engine/src/runtime/projection.ts#L100-L109) · [commands.ts L178–188](../../packages/engine/src/runtime/commands.ts#L178-L188)

<a id="n-dice-cancel"></a>

- **09.2.2　撤回未掷的行动**　玩家
  - 普通判定只要仍在确认阶段且没有点数，包括已选自掷但尚未报点，都能取消。系统终止该轮、清除待处理标记，回到原回应点，预览中的行动不会生效。
  - [commands.ts L136–162](../../packages/engine/src/runtime/commands.ts#L136-L162) · [commands.ts L278–289](../../packages/engine/src/runtime/commands.ts#L278-L289)

<a id="n-dice-self"></a>

- **09.2.3　玩家自己报点**　玩家
  - 可先选择自掷再报一个 1 至 20 的整数，也可直接提交点数。进入等待自掷后不能改让主持代掷。程序记录自报来源，按实际点数加适用本事结算，教学自掷同样可能失败。
  - [public.ts L113–116](../../packages/contracts/src/public.ts#L113-L116) · [commands.ts L153–168](../../packages/engine/src/runtime/commands.ts#L153-L168) · [rules.ts L21–30](../../packages/engine/src/domain/rules.ts#L21-L30)

<a id="n-dice-gm"></a>

- **09.2.4　程序代掷普通骰**　程序
  - 代掷由本地程序产生 1 至 20 的点数。原点加适用加值达到难度就成功，否则失败。普通骰的自然 1 和 20 没有独立特效，主持不能在成功后补加新代价。
  - [rules.ts L21–39](../../packages/engine/src/domain/rules.ts#L21-L39) · [00_开团与主持手册.md L361–365](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L361-L365) · [00_开团与主持手册.md L382–386](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L382-L386)

<a id="n-dice-lock"></a>

- **09.2.5　先保存骰值再生成**　程序
  - 核对判定和回合编号后，在同一短事务内写入骰源、原点、总数、成败及后续任务。提交后才生成结果正文。再次确认已掷判定会被拒绝，断线、停止及重试都沿用该次结果。
  - [commands.ts L136–169](../../packages/engine/src/runtime/commands.ts#L136-L169) · [commands.ts L96–99](../../packages/engine/src/runtime/commands.ts#L96-L99) · [commands.ts L201–208](../../packages/engine/src/runtime/commands.ts#L201-L208) · [jobs.ts L265–274](../../packages/engine/src/runtime/jobs.ts#L265-L274)

<a id="n-dice-result"></a>

- **09.2.6　兑现预告的结果**　协作
  - 主持沿用锁定的成败及后果写下变化，程序在玩家行动后插入算式和判定快照。整轮成功入库才标记结算完成。若叙事失败，保留骰值，重新生成结果正文。
  - [prompt-instructions.ts L29–30](../../packages/engine/src/narrative/prompt-instructions.ts#L29-L30) · [narrative.ts L423–435](../../packages/engine/src/domain/narrative.ts#L423-L435) · [jobs.ts L441–459](../../packages/engine/src/runtime/jobs.ts#L441-L459) · [jobs.ts L481–507](../../packages/engine/src/runtime/jobs.ts#L481-L507)

### 两个容易误读的特例

<a id="n-dice-teach"></a>

- **09.3.1　永定门偷听教学**　协作
  - 仍在永定门队伍、首次按教学偷听才可用这个例外。难度固定 10，仅奸诈加 2。教学代掷取 14 至 18，公开说明预设成功。玩家自掷照实算，结算后记下教学已用。
  - [00_开团与主持手册.md L790–793](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L790-L793) · [narrative.ts L223–227](../../packages/engine/src/domain/narrative.ts#L223-L227) · [rules.ts L5–30](../../packages/engine/src/domain/rules.ts#L5-L30) · [narrative.ts L387–388](../../packages/engine/src/domain/narrative.ts#L387-L388)

<a id="n-dice-ice"></a>

- **09.3.2　双人过湖第三险免掷**　协作
  - 相扶离席走正路与走冰面分别处理。冰面三险均免骰，前两险留给玩家，第三险救人必成。程序核对相认当面、单次演出及加值顺序，合计 20 或 23，停在冰上交还行动权，不改变本事。
  - [00_开团与主持手册.md L396–402](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L396-L402) · [narrative.ts L234–263](../../packages/engine/src/domain/narrative.ts#L234-L263) · [writer.ts L137–143](../../packages/engine/src/narrative/writer.ts#L137-L143)

### 命运骰只判翩翩的病死风险

<a id="n-dice-fate"></a>

- **09.4.1　初次安顿先留一回合**　主持
  - 逃离后仍有病死风险且尚未照料，先给玩家一回合。亲自照护过或受托人确实照护过就结清风险，口头承诺不足。玩家回应后仍有风险且从未照护，主持才提交命运骰请求。
  - [00_开团与主持手册.md L456–476](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L456-L476) · [prompt-instructions.ts L29–31](../../packages/engine/src/narrative/prompt-instructions.ts#L29-L31)

<a id="n-dice-fate-choice"></a>

- **09.4.2　单独等玩家掷命运骰**　协作
  - 有主持记录时，程序依主持明确请求进入命运判定，检查重复请求和结局冲突。公开只提示“这一下，看运气。”玩家可代掷或自报，没有普通取消入口，仍可回溯或切换路线。
  - [ending.ts L21–27](../../packages/engine/src/domain/ending.ts#L21-L27) · [narrative.ts L281–286](../../packages/engine/src/domain/narrative.ts#L281-L286) · [fate.ts L8–48](../../packages/engine/src/runtime/fate.ts#L8-L48)

<a id="n-dice-fate-lock"></a>

- **09.4.3　整局共用一个结果**　程序
  - 命运骰无加值，1 至 10 病亡，11 至 20 生还。程序先查整局旧骰，跨路线再次到达同一判定也沿用。主持只收到生还与否，结算时记下结果并清除请求，不能重复掷。
  - [fate.ts L50–77](../../packages/engine/src/runtime/fate.ts#L50-L77) · [transaction.ts L191–195](../../packages/engine/src/storage/transaction.ts#L191-L195) · [rules.ts L51–54](../../packages/engine/src/domain/rules.ts#L51-L54) · [jobs.ts L271–274](../../packages/engine/src/runtime/jobs.ts#L271-L274) · [reducer.ts L30–35](../../packages/engine/src/domain/reducer.ts#L30-L35)

<a id="n-dice-fate-legacy"></a>

- **09.4.4　恢复旧档中的命运选择**　兼容
  - 缺少主持记录的旧检查点，才由旧状态核对已患病、离府并真正离京、风险和照护等条件。旧照护窗口已用或没有该字段时，可恢复应有的命运选择。
  - [ending.ts L12–27](../../packages/engine/src/domain/ending.ts#L12-L27) · [rules.ts L43–50](../../packages/engine/src/domain/rules.ts#L43-L50)

<a id="ch-clock"></a>

## 10　时钟与未结事件

日历给出核对时机。能否赴约、消息传到谁手里、哪条线仍成立，要逐项看本局的结果。

[一件待办怎样跨场景](流程图.md#map-event)　[日期与相对日](流程图.md#map-calendar)

### 时间从哪里来

<a id="n-clock-now"></a>

- **10.1.1　取本局农历时刻**　程序
  - 以存档里的顺治六年农历日和当日分钟为准，按月长跨日、跨月。旧档缺少日历时从场景日期、时段和累计分钟换算。现实等待、切后台、翻旧文都不会推动这个时钟。
  - [story-clock.ts L50–98](../../packages/engine/src/domain/story-clock.ts#L50-L98) · [host.ts L19–25](../../packages/engine/src/domain/host.ts#L19-L25)

<a id="n-clock-range"></a>

- **10.1.2　这轮向前看多远**　程序
  - 行动通常预看 120 分钟。提到过夜、翌日可看 24 小时，后天可看 48 小时。继续只核对当下，快进按获准预算。这些范围用于准备提醒，实际经过时间仍由获批提案给出。
  - [event-tracking.ts L330–338](../../packages/engine/src/narrative/event-tracking.ts#L330-L338) · [event-review.ts L90–101](../../packages/engine/src/narrative/event-review.ts#L90-L101)

<a id="n-clock-fast"></a>

- **10.1.3　能够等到什么时候**　协作
  - 引擎只在自由行动或可继续、无导语和命运骰待办、未终章时开放快进。取授权分钟、10,080 分钟与本年末剩余量中的最小值。遇到要玩家表态的新情况必须停，等待不授权入睡、移动或交物。
  - [fast-forward.ts L4–27](../../packages/engine/src/domain/fast-forward.ts#L4-L27) · [narrative.ts L291–296](../../packages/engine/src/domain/narrative.ts#L291-L296) · [narrative.ts L374–386](../../packages/engine/src/domain/narrative.ts#L374-L386)

<a id="n-clock-appt"></a>

- **10.1.4　精确约定与宽泛时段**　协作
  - 时钟只收名称以「约见」开头、已约且有详情的精确待办，如「【待办·约见一】已约｜2-14 14:07｜戏园门口」。也认地支初正与可选刻数。只说下午或散戏后，照录原话，不代填整点。
  - [event-tracking.ts L92–99](../../packages/engine/src/narrative/event-tracking.ts#L92-L99) · [event-tracking.ts L116–127](../../packages/engine/src/narrative/event-tracking.ts#L116-L127) · [event-review.ts L141–147](../../packages/engine/src/narrative/event-review.ts#L141-L147) · [event-tracking.ts L362–364](../../packages/engine/src/narrative/event-tracking.ts#L362-L364)

### 同一件事怎样跟到结果

<a id="n-clock-note"></a>

- **10.2.1　待办以稳定名称续写**　主持
  - 实际托出、改约或办结才写进本轮提案。每条用【待办·事项名】或【已结·事项名】并跟上内容，后续沿用同名。名称仅支持 1 至 24 个汉字、英数、下划线或短横线，一条混写两项不识别。
  - [private-journal.ts L1–18](../../packages/engine/src/narrative/private-journal.ts#L1-L18)

<a id="n-clock-revise"></a>

- **10.2.2　只取本分支最后一次更新**　程序
  - 按已采纳记录核对日期和同名更新，反复改回旧约也以末次为准。私记快照到 1,000 条后，只有确认它与父链末尾逐条相同，才为本次请求补回更早的未结项与特定结果。
  - [event-tracking.ts L23–89](../../packages/engine/src/narrative/event-tracking.ts#L23-L89) · [host.ts L23–34](../../packages/engine/src/domain/host.ts#L23-L34)

<a id="n-clock-gate"></a>

- **10.2.3　府门留址与派人**　协作
  - 仅报名还要另查下落。十一、十二日白天实际留址，才检查当日下午这趟差事。留址、禀到、受托、走到原报处和找到本人分步追踪，玩家转场不会使差事消失。
  - [event-review.ts L159–187](../../packages/engine/src/narrative/event-review.ts#L159-L187) · [event-tracking.ts L144–165](../../packages/engine/src/narrative/event-tracking.ts#L144-L165)

<a id="n-clock-theatre"></a>

- **10.2.4　散戏后的另一趟**　主持
  - 十四日散场先看已有约和私谈停处。翩翩回府独处后仍想问，才可能托春杏再约。当夜过后只核查原先有没有这趟差事。它与府门传话各有自己的名字和结果。
  - [event-tracking.ts L291–294](../../packages/engine/src/narrative/event-tracking.ts#L291-L294) · [event-review.ts L163–177](../../packages/engine/src/narrative/event-review.ts#L163-L177) · [00_开团与主持手册.md L1095–1113](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1095-L1113)

<a id="n-clock-relay"></a>

- **10.2.5　托出、代收与本人听见**　协作
  - 代收保留待办。核对经手人、当次口信、实际转述和同名送达记录，送到、扑空或取消才可按各自结果收尾。知宥听到邀请后，答不答应依然由玩家决定。
  - [event-tracking.ts L456–533](../../packages/engine/src/narrative/event-tracking.ts#L456-L533) · [event-tracking.ts L541–550](../../packages/engine/src/narrative/event-tracking.ts#L541-L550)

### 日期到了查什么

<a id="n-clock-list"></a>

- **10.3.1　把机会按时刻排好**　程序
  - 检查首次睡实、留观晨检、取扇、顾福、十三日落、十四散戏与十五登台。已有中断就从停处核对，人在别处也要看能否实际得知。日历提醒本身不会生成一段已发生的故事。
  - [event-tracking.ts L262–295](../../packages/engine/src/narrative/event-tracking.ts#L262-L295) · [event-review.ts L105–158](../../packages/engine/src/narrative/event-review.ts#L105-L158)

<a id="n-clock-onset"></a>

- **10.3.2　用实际起病日推算**　协作
  - 十六报病、十七香囊、十八迁院分别查前提。预选二月十八至廿五某日不等于已起病。多铎真正起病才按 D0 推进。两王同夜身亡后，旧记录可令程序跳过病案，新裁定仍需主持按实情排除。
  - [event-tracking.ts L295–326](../../packages/engine/src/narrative/event-tracking.ts#L295-L326) · [narrative.ts L274–276](../../packages/engine/src/domain/narrative.ts#L274-L276) · [host.ts L20–72](../../packages/engine/src/domain/host.ts#L20-L72)

<a id="n-clock-offset"></a>

- **10.3.3　病案逐站核对**　程序
  - D0 调医，D＋1 查发报，＋4 查回令，＋7 查接令交接，＋8 查门规与受讯，＋10 查供词、问话和墙缝，＋12 查病亡与复核。程序按窗口提示，消息能否到达和措施是否落实另记。
  - [event-tracking.ts L314–327](../../packages/engine/src/narrative/event-tracking.ts#L314-L327) · [00_开团与主持手册.md L628–646](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L628-L646)

<a id="n-clock-guard"></a>

- **10.3.4　提案会不会跨过约定**　程序
  - 行动、快进按获准范围内的实际分钟复核，拦截无更新就越过约时或特定已托口信跨日。续写的核查窗口为零，若正文推进时间，这道检查无法兜住越约。锁骰、命运骰、已有结局另有例外。
  - [perspective.ts L159–171](../../packages/engine/src/narrative/perspective.ts#L159-L171) · [event-tracking.ts L534–579](../../packages/engine/src/narrative/event-tracking.ts#L534-L579) · [event-review.ts L90–101](../../packages/engine/src/narrative/event-review.ts#L90-L101) · [narrative.ts L354–386](../../packages/engine/src/domain/narrative.ts#L354-L386)

<a id="n-clock-apply"></a>

- **10.3.5　何时成为下一轮的事实**　程序
  - 通过审批并采纳后，按分钟推进，记录里程碑、所在、人物所知、物品和私记。时钟及当轮发生的改变进入同一结果。重写预览或失败不会提前兑现下一场。
  - [host.ts L19–72](../../packages/engine/src/domain/host.ts#L19-L72) · [jobs.ts L422–453](../../packages/engine/src/runtime/jobs.ts#L422-L453)

<a id="ch-save"></a>

## 11　存档、改稿与回溯

一局能有多条路线，一轮能有多份候选。当前路线的已采纳版本决定故事，命运骰和 CG 曝光则跟随整局。

[从哪一刻分出新路线](流程图.md#map-branch)　[备份、恢复与小说](流程图.md#map-archive)

### 本机如何记住这一局

<a id="n-save-migrate"></a>

- **11.1.1　打开本地数据库**　程序
  - 引擎启动时检查 SQLite 外键与迁移记录，按顺序升级到第 13 版，核对登记过的剧本内容指纹。数据库版本过新、迁移断档或内容版本不符时停止初始化。
  - [index.ts L41–73](../../packages/engine/src/storage/index.ts#L41-L73) · [index.ts L141–163](../../packages/engine/src/storage/index.ts#L141-L163) · [index.ts L78–83](../../packages/engine/src/runtime/index.ts#L78-L83)

<a id="n-save-new"></a>

- **11.1.2　新建与命名**　玩家
  - 新局分配独立游戏编号和首条路线，从二月初十傍晚的永定门外开始，初始未选本事。局列表按最近活动排序，改名更新标题与活动时间，不改变故事事实。
  - [transitions.ts L9–19](../../packages/engine/src/runtime/transitions.ts#L9-L19) · [reducer.ts L10–18](../../packages/engine/src/domain/reducer.ts#L10-L18) · [index.ts L121–155](../../packages/engine/src/runtime/index.ts#L121-L155) · [transaction.ts L44–48](../../packages/engine/src/storage/transaction.ts#L44-L48)

<a id="n-save-history"></a>

- **11.1.3　读历史与看单轮**　程序
  - 历史按指定路线的已采纳候选依次还原，默认每页 40 段，最多 200 段。旧游标找不到时提示同步。单轮详情另列有效结果稿、当前采用标记、任务进度、回应点及错误。
  - [index.ts L184–207](../../packages/engine/src/runtime/index.ts#L184-L207) · [index.ts L277–281](../../packages/engine/src/runtime/index.ts#L277-L281) · [projection.ts L181–199](../../packages/engine/src/runtime/projection.ts#L181-L199)

<a id="n-save-delete"></a>

- **11.1.4　删除整局的范围**　程序
  - 删除按游戏编号在事务中清除本局路线、回合、候选、判定、通知与曝光等记录。提交后再中止相关运行中请求。其他局、模型设置与剧本登记保留，已不存在的局返回未删除。
  - [index.ts L156–167](../../packages/engine/src/runtime/index.ts#L156-L167) · [transaction.ts L50–58](../../packages/engine/src/storage/transaction.ts#L50-L58)

### 沿用当前路线还是另开一条

<a id="n-save-preview"></a>

- **11.2.1　重写只添备选稿**　程序
  - 已采纳的最新轮重写时，从那一轮开始前的状态和历史重新生成。有效新稿作为未采用候选保存，不改变旧正文、事实或回应点，也不能在已提交的回合另开判定。
  - [jobs.ts L264–274](../../packages/engine/src/runtime/jobs.ts#L264-L274) · [jobs.ts L321–326](../../packages/engine/src/runtime/jobs.ts#L321-L326) · [jobs.ts L436–459](../../packages/engine/src/runtime/jobs.ts#L436-L459)

<a id="n-save-adopt"></a>

- **11.2.2　采纳本路线最新稿**　玩家
  - 无待处理轮时才能更换结果稿。若这一轮是本路线自己的末轮，程序从轮前状态重放新稿事件，连同历史、回应点和阅读位置一起切换。重复选中现稿不产生额外变化。
  - [commands.ts L234–272](../../packages/engine/src/runtime/commands.ts#L234-L272) · [commands.ts L323–342](../../packages/engine/src/runtime/commands.ts#L323-L342) · [transitions.ts L42–55](../../packages/engine/src/runtime/transitions.ts#L42-L55)

<a id="n-save-fork"></a>

- **11.2.3　回到指定轮之后**　玩家
  - 回溯在目标轮结束处另开路线，保留到该轮为止的采纳历史。若改采已有后续或继承自别线的候选，也另开路线。程序重放并核对结果，继承仍在这条历史上的修订，原线后续保留。
  - [commands.ts L226–258](../../packages/engine/src/runtime/commands.ts#L226-L258) · [commands.ts L301–320](../../packages/engine/src/runtime/commands.ts#L301-L320) · [archive.ts L57–71](../../packages/engine/src/storage/archive.ts#L57-L71) · [expression.ts L8–13](../../packages/engine/src/runtime/expression.ts#L8-L13)

<a id="n-save-switch"></a>

- **11.2.4　切换已有路线**　玩家
  - 换线时先停止旧线正在生成的任务，切换活动路线并递增整局会话版本。目标路线保有自己的时间、物品、人物知识及待处理轮，再核对是否须恢复命运选择，最后发出换线通知。
  - [commands.ts L209–215](../../packages/engine/src/runtime/commands.ts#L209-L215) · [commands.ts L291–299](../../packages/engine/src/runtime/commands.ts#L291-L299) · [commands.ts L344–352](../../packages/engine/src/runtime/commands.ts#L344-L352) · [fate.ts L23–48](../../packages/engine/src/runtime/fate.ts#L23-L48)

### 改文字和改行动的影响

<a id="n-save-polish"></a>

- **11.3.1　润色原有叙述或对白**　玩家
  - 无待处理轮时，可在本路线已采纳的叙述或对白中调整等价标点、空格、换行等。程序检查词句等价及指定原句，单独保存修订并校正阅读位置。更新会话版本，保留世界事实。
  - [commands.ts L216–224](../../packages/engine/src/runtime/commands.ts#L216-L224) · [expression.ts L15–46](../../packages/engine/src/runtime/expression.ts#L15-L46) · [expression.ts L11–53](../../packages/engine/src/domain/expression.ts#L11-L53)

<a id="n-save-edit"></a>

- **11.3.2　重写玩家原来的行动**　玩家
  - 改事实只接受已采纳的玩家行动，须能对应原始输入，命运判定轮除外。程序从目标回合之前另开路线，以新文字重新排队，保留当时已经选定的本事，原路线和旧稿都在。
  - [commands.ts L216–225](../../packages/engine/src/runtime/commands.ts#L216-L225) · [fact-edit.ts L11–58](../../packages/engine/src/runtime/fact-edit.ts#L11-L58)

<a id="n-save-replay"></a>

- **11.3.3　改过行动还用原骰吗**　程序
  - 若新稿再次提骰，程序比对行动摘要、两种后果、种类、难度、本事及加值，新稿带夜宴判定信息时也核对该项。匹配且旧骰已锁就沿用结果，否则新判定等玩家确认。
  - [fact-edit.ts L41–55](../../packages/engine/src/runtime/fact-edit.ts#L41-L55) · [jobs.ts L398–417](../../packages/engine/src/runtime/jobs.ts#L398-L417)

### 哪些记录会跨线保留

<a id="n-save-cursor"></a>

- **11.4.1　阅读位置按设备和路线记**　程序
  - 阅读位置按设备与路线分别保存。程序只接受本路线可读段落中的有效字符位置。切换末轮候选时尽量移到对应段落，超出新文本长度会收回段末。阅读本身不推进时间。
  - [index.ts L169–182](../../packages/engine/src/runtime/index.ts#L169-L182) · [index.ts L232–249](../../packages/engine/src/runtime/index.ts#L232-L249) · [commands.ts L323–336](../../packages/engine/src/runtime/commands.ts#L323-L336)

<a id="n-save-cg"></a>

- **11.4.2　整局共用 CG 曝光**　程序
  - 收到 CG 演出回执后，程序核对该提示是否来自曾采纳的稿件，符合才登记曝光。相同资源在同一局只记一次。回溯、切线和整局备份都保留曝光记录，单纯生成未采用候选不会让图片被算作看过。
  - [index.ts L211–231](../../packages/engine/src/runtime/index.ts#L211-L231) · [transaction.ts L208–216](../../packages/engine/src/storage/transaction.ts#L208-L216) · [projection.ts L151–161](../../packages/engine/src/runtime/projection.ts#L151-L161) · [index.ts L181–196](../../packages/engine/src/storage/index.ts#L181-L196)

### 完整备份与公开小说

<a id="n-save-export"></a>

- **11.5.1　打包整局并加密**　程序
  - 整局备份含所有路线、候选、事实和内部进度，排除生成诊断和提示词追踪，模型密钥另存。引擎支持设备密钥或独立口令，跨设备用口令。以 AES-GCM 加密并附 SHA-256 校验。
  - [index.ts L170–196](../../packages/engine/src/storage/index.ts#L170-L196) · [records.ts L18–33](../../packages/engine/src/storage/records.ts#L18-L33) · [save-archive.ts L35–65](../../packages/engine/src/runtime/save-archive.ts#L35-L65) · [public.ts L272–290](../../packages/contracts/src/public.ts#L272-L290)

<a id="n-save-pack"></a>

- **11.5.2　大存档如何缩小**　程序
  - 优先保留原始格式。超出空间时，先压缩每轮历史中重复的编号前缀，仍过大再尝试 gzip。即使压缩后也超限，或缺少所需能力，就报告备份容量不足，本机进度仍可继续。
  - [archive-codec.ts L87–117](../../packages/engine/src/runtime/archive-codec.ts#L87-L117) · [public.ts L206–209](../../packages/contracts/src/public.ts#L206-L209) · [index.ts L85–97](../../packages/engine/src/runtime/index.ts#L85-L97)

<a id="n-save-check"></a>

- **11.5.3　核验备份与旧版本**　程序
  - 导入核对封装、校验和、解锁方式和剧本指纹。已登记旧版另做版本转换。还会检查路线、回合、候选重放、快照、阅读位置、通知顺序和任务记录，任一步不通过即拒绝导入。
  - [save-archive.ts L67–78](../../packages/engine/src/runtime/save-archive.ts#L67-L78) · [public.ts L3–5](../../packages/contracts/src/public.ts#L3-L5) · [index.ts L199–231](../../packages/engine/src/storage/index.ts#L199-L231) · [archive.ts L447–494](../../packages/engine/src/storage/archive.ts#L447-L494)

<a id="n-save-import"></a>

- **11.5.4　另建一局恢复**　程序
  - 通过验证后以新游戏编号重映射数据，在独立事务中写入各表并恢复通知和 CG 曝光。失败时不会覆盖原局。提交完成后另行恢复符合条件的未结任务，恢复卡住也不撤销已导入的局。
  - [index.ts L231–253](../../packages/engine/src/storage/index.ts#L231-L253) · [index.ts L253–260](../../packages/engine/src/runtime/index.ts#L253-L260) · [jobs.ts L168–190](../../packages/engine/src/runtime/jobs.ts#L168-L190)

<a id="n-save-novel"></a>

- **11.5.5　只导出一条线的小说**　玩家
  - 小说导出取指定路线当前显示的公开文本，仅保留叙述、对白、转场和结尾，附局名及可见说话人。省去玩家操作、场外问答、骰子明细和主持私记，所得 Markdown 只供阅读。
  - [index.ts L261–268](../../packages/engine/src/runtime/index.ts#L261-L268) · [index.ts L277–285](../../packages/engine/src/runtime/index.ts#L277-L285)

<a id="ch-host"></a>

## 12　主持出稿与复核

主模型书写这一轮并给出裁定。程序把正文、事实、权限和演出分开核对，只有合格结果才走向判定或提交。

[正式主持与辅助](流程图.md#map-host)　[一次出稿可能发几个请求](流程图.md#map-repair)

### 同一个入口，三种语境

<a id="n-host-parent"></a>

- **12.1.1　从该轮开始前重建**　程序
  - 用本轮命令和父状态读取已采纳正文、修订、当时接触方式、已知事实及待答问题。重写从同一父状态开始。数据库里即使保留了别的候选，它也不能变成本次历史。
  - [jobs.ts L226–274](../../packages/engine/src/runtime/jobs.ts#L226-L274)

<a id="n-host-mode"></a>

- **12.1.2　行动、等待或场外**　程序
  - 玩家行动和继续按正戏写。快进另给等待上限及中止条件。场外只答玩家的问题。待结算判定或命运骰携带已锁结果，沿用原来授权，不借机再开一骰。
  - [index.ts L107–115](../../packages/engine/src/narrative/index.ts#L107-L115) · [writer.ts L275–288](../../packages/engine/src/narrative/writer.ts#L275-L288) · [narrative.ts L218–231](../../packages/engine/src/domain/narrative.ts#L218-L231)

<a id="n-host-aside"></a>

- **12.1.3　场外只答眼下能核实的**　协作
  - 按问题取判定、经历、来京等必要资料，带当前公开场景、知宥已知和近期正戏。不会装入整本人物与主持私记。提案只能含场外答复，原回应点保留，时间和世界事件不变。
  - [context-builder.ts L80–100](../../packages/engine/src/narrative/context-builder.ts#L80-L100) · [writer.ts L201–214](../../packages/engine/src/narrative/writer.ts#L201-L214) · [narrative.ts L319–326](../../packages/engine/src/domain/narrative.ts#L319-L326)

<a id="n-host-send"></a>

- **12.1.4　直连所选模型**　程序
  - 主辅可分开，未另配辅助时沿用主模型。首次输出预算 8,192 tokens，服务报告截断会丢弃残稿，以 16,384 再试一次。瞬时错误最多退避重试两次，另有参数兼容重发，三次出稿不等于三次 HTTP。
  - [index.ts L121–134](../../packages/engine/src/providers/index.ts#L121-L134) · [index.ts L278–305](../../packages/engine/src/providers/index.ts#L278-L305) · [index.ts L512–530](../../packages/engine/src/providers/index.ts#L512-L530) · [index.ts L307–376](../../packages/engine/src/providers/index.ts#L307-L376)

### 正文怎样变成提案

<a id="n-host-draft"></a>

- **12.2.1　主持交出正文与裁定**　主持
  - 主持决定人物行为、合理后果和停笔位置，提出时间、场景、事实、私记和回应点等改变。遇到需要玩家掷骰的行动只提出判定。程序解析结构，不能让主持代写玩家回答或代掷真实骰值。
  - [writer.ts L395–480](../../packages/engine/src/narrative/writer.ts#L395-L480) · [proposal-extractor.ts L113–150](../../packages/engine/src/narrative/proposal-extractor.ts#L113-L150) · [narrative.ts L307–334](../../packages/engine/src/domain/narrative.ts#L307-L334)

<a id="n-host-primary"></a>

- **12.2.2　有裁定的正式路径**　程序
  - 从当前正文与裁定构造提案，先完成内容、知情与运行时检查。无判定、命运骰及终章等排除条件时，若缺行动建议，可进入辅助步骤。已有充分信息就直接返回。
  - [index.ts L188–195](../../packages/engine/src/narrative/index.ts#L188-L195) · [index.ts L227–236](../../packages/engine/src/narrative/index.ts#L227-L236)

<a id="n-host-extra"></a>

- **12.2.3　可选建议和串词修整**　协作
  - 可选辅助只收到本轮正文块及必要的英文串词，收不到裁定、旧轮私记或剧本。建议和译词要复核，失败可保留已获批的原稿。建议只是可选行动，点选并提交才有后续。
  - [index.ts L236–258](../../packages/engine/src/narrative/index.ts#L236-L258)

<a id="n-host-legacy"></a>

- **12.2.4　旧格式只返回正文块**　兼容
  - 缺少裁定时转入结构提取，给出本轮正文、有限场景、命令、判定和可用出处。提取结果仍须审批。译词可疑可退回原句重验。这条路径和可选的行动建议用途不同。
  - [context-builder.ts L301–314](../../packages/engine/src/narrative/context-builder.ts#L301-L314) · [index.ts L260–287](../../packages/engine/src/narrative/index.ts#L260-L287)

<a id="n-host-check"></a>

- **12.2.5　复核提案与公开文字**　程序
  - 检查内容边界、角色知情、身份视野、待办更新、回应点、时间和状态结构。场外与判定预告不得写入世界结果。以父状态试算事件，之后才能批准相应的正文与演出。
  - [index.ts L188–194](../../packages/engine/src/narrative/index.ts#L188-L194) · [narrative.ts L298–416](../../packages/engine/src/domain/narrative.ts#L298-L416) · [jobs.ts L320–346](../../packages/engine/src/runtime/jobs.ts#L320-L346)

### 失败与收束

<a id="n-host-repair"></a>

- **12.3.1　能纠正的退回对应步骤**　程序
  - 主持最多三次，含首稿。首次背景编号问题可用第二次局部确认，失败留第三次完整重写。兼容提取每稿最多三次，换新稿重置提取次数。内容拦截只允许一次纠正，不能换理由再取一次。
  - [index.ts L41–46](../../packages/engine/src/narrative/index.ts#L41-L46) · [index.ts L198–211](../../packages/engine/src/narrative/index.ts#L198-L211) · [index.ts L296–344](../../packages/engine/src/narrative/index.ts#L296-L344)

<a id="n-host-abort"></a>

- **12.3.2　何时不再生成**　程序
  - 超出必载预算或任务失去提交权时终止。不可重试的错误直接上报，达到次数上限则记录失败。模型答复即使已返回，也只有当前任务持有提交资格时才能落档。
  - [index.ts L148–161](../../packages/engine/src/narrative/index.ts#L148-L161) · [index.ts L296–335](../../packages/engine/src/narrative/index.ts#L296-L335) · [jobs.ts L366–383](../../packages/engine/src/runtime/jobs.ts#L366-L383)

<a id="n-host-finale"></a>

- **12.3.3　作者定稿的两个入口**　协作
  - 符合要求的 PE 历史尾声可由主持申请原文，程序取回并重新审查，提到桂林时同步场景。HE 是后日谈真正进入完成阶段时再附原稿邀请。期间有玩家待答就要先停。
  - [jobs.ts L321–367](../../packages/engine/src/runtime/jobs.ts#L321-L367) · [narrative.ts L405–415](../../packages/engine/src/domain/narrative.ts#L405-L415)

<a id="n-host-trace"></a>

- **12.3.4　记录实际请求与修复**　程序
  - 开启内部追踪时，每个任务尝试保留最新主持请求、来源、修正与可用的累计用量，写出前做脱敏。不会逐次保存全部 HTTP 原包。玩家快照独立投影，诊断信息不能修改世界。
  - [index.ts L76–106](../../packages/engine/src/narrative/index.ts#L76-L106) · [index.ts L140–180](../../packages/engine/src/narrative/index.ts#L140-L180) · [jobs.ts L371–384](../../packages/engine/src/runtime/jobs.ts#L371-L384) · [index.ts L105–113](../../packages/engine/src/runtime/index.ts#L105-L113)

<a id="ch-context"></a>

## 13　手册与每轮空间

原稿保存在本地。每次只组装这一轮需要发送的材料，按实际长度保留完整回合，重试时再算一次。

[哪些材料进入这一轮](流程图.md#map-context)　[哪段手册能暂退](流程图.md#map-manual)

### 每轮先分清资料用途

<a id="n-ctx-mode"></a>

- **13.1.1　哪类请求使用分段**　程序
  - 正戏开始后，行动、继续和快进进入动态组装，重写随原命令走。当前编辑事实会转成新线的行动，旧上下文带 fact_edit 标记时例外。导语待确认时按全本准备，场外有单独路径。
  - [context-builder.ts L71–100](../../packages/engine/src/narrative/context-builder.ts#L71-L100) · [context-builder.ts L265–297](../../packages/engine/src/narrative/context-builder.ts#L265-L297) · [fact-edit.ts L43–55](../../packages/engine/src/runtime/fact-edit.ts#L43-L55) · [jobs.ts L265–274](../../packages/engine/src/runtime/jobs.ts#L265-L274)

<a id="n-ctx-baseline"></a>

- **13.1.2　先算全本能留下多少轮**　程序
  - 从父状态生成全本对照，计算真实消息长度和能容纳的完整历史轮数，再进入分段组装。系统契约、00 手册和 01 人物构成主要材料，人物全文含 Reflection 规则共 49,295 字符。
  - [context-builder.ts L154–193](../../packages/engine/src/narrative/context-builder.ts#L154-L193) · [dynamic-context.ts L48–68](../../packages/engine/src/narrative/dynamic-context.ts#L48-L68) · [动态上下文验收_v26.5.md L5–15](../../tests/%E5%8A%A8%E6%80%81%E4%B8%8A%E4%B8%8B%E6%96%87%E9%AA%8C%E6%94%B6_v26.5.md#L5-L15)

<a id="n-ctx-extra"></a>

- **13.1.3　编剧补充看本版内容**　程序
  - 03 若有分阶段标题，取全局与适用的一段，主持可指定下一轮阶段。v26.5 当前文件只有全局段。它服务正戏，不把未来阶段当成已发生的事件。
  - [supplement-scope.ts L21–71](../../packages/engine/src/narrative/supplement-scope.ts#L21-L71) · [03_编剧补充规则.md L1–5](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/03_%E7%BC%96%E5%89%A7%E8%A1%A5%E5%85%85%E8%A7%84%E5%88%99.md#L1-L5) · [host.ts L35–38](../../packages/engine/src/domain/host.ts#L35-L38)

<a id="n-ctx-lore"></a>

- **13.1.4　世界书与原作查考**　程序
  - 04 仅在正戏按玩家文字或最近对白命中启用条目，最多 3 条，合计 2,400 字符。明确问原作考据时可按编号或词查 02，按条摘录并排除重复。整本原作不会随每轮发送。
  - [context-builder.ts L101–132](../../packages/engine/src/narrative/context-builder.ts#L101-L132)

<a id="n-ctx-current"></a>

- **13.1.5　本局状态与当前任务**　程序
  - 保留当前输入、时地、在场与身份、关系、物品、里程碑、知情、主持记录、已有待答和未结事项。已有骰值就带结果与约定后果。等待带上限，插图只有当前可选范围。
  - [writer.ts L247–310](../../packages/engine/src/narrative/writer.ts#L247-L310)

### 允许暂退的 21 段

<a id="n-ctx-verify"></a>

- **13.2.1　先确认行号能否使用**　程序
  - 核对 v26.5 的 00、01 字节数与 SHA-256。无法验证就保留全本，跳过分段提醒和依赖名单的献舞插叙检查。一般待办和整轮预算仍在。00 共 94,233 字符，常驻 64,964，21 个候选段合计 29,269。
  - [manual-review.ts L7–32](../../packages/engine/src/narrative/manual-review.ts#L7-L32) · [manual-review.ts L47–68](../../packages/engine/src/narrative/manual-review.ts#L47-L68) · [dynamic-context.ts L53–59](../../packages/engine/src/narrative/dynamic-context.ts#L53-L59) · [动态上下文验收_v26.5.md L7–10](../../tests/%E5%8A%A8%E6%80%81%E4%B8%8A%E4%B8%8B%E6%96%87%E9%AA%8C%E6%94%B6_v26.5.md#L7-L10) · [event-tracking.ts L428–445](../../packages/engine/src/narrative/event-tracking.ts#L428-L445) · [perspective.ts L219–238](../../packages/engine/src/narrative/perspective.ts#L219-L238)

<a id="n-ctx-early"></a>

- **13.2.2　导语、城门和初遇**　程序
  - 前十段为开团导语、城门排队、城门查验、城外休养、入庙留观、场院转送、木料行短租、扬州首梦、后殿翻衣和取扇。首梦需确认确曾首睡并梦醒。只过了一晚不能删除。
  - [manual-review.ts L10–20](../../packages/engine/src/narrative/manual-review.ts#L10-L20) · [event-tracking.ts L216–255](../../packages/engine/src/narrative/event-tracking.ts#L216-L255)

<a id="n-ctx-late"></a>

- **13.2.3　京城、夜宴与偏院**　程序
  - 后十一段为衣饰铺、鸣玉园场内、老林头门外初遇、联手约定、危局定稿、夜宴现场、献舞、离席、双人过湖、偏院联络和病案追查。场内唱段可退，散场后可能出现的新约仍有专门规则。
  - [manual-review.ts L21–32](../../packages/engine/src/narrative/manual-review.ts#L21-L32) · [event-tracking.ts L171–194](../../packages/engine/src/narrative/event-tracking.ts#L171-L194) · [event-tracking.ts L291–294](../../packages/engine/src/narrative/event-tracking.ts#L291-L294)

<a id="n-ctx-hold"></a>

- **13.2.4　什么时候必须留**　程序
  - 先看所在、同名待办与可靠的进度。没证据就保留。导语已过可单独卸载，其他段在待答、待确认或已锁判定等状态下保留。日期只能限制最早结项，实际结束、错过或明确里程碑才可释放。
  - [manual-review.ts L80–117](../../packages/engine/src/narrative/manual-review.ts#L80-L117) · [event-tracking.ts L216–257](../../packages/engine/src/narrative/event-tracking.ts#L216-L257)

<a id="n-ctx-back"></a>

- **13.2.5　回头问时调回原文**　程序
  - 当前输入、待答、判定动作、未结事项可能命中一段原文。继续或追问时也看上一段实际交流。调回不重开任务、不赋予角色新记忆。比如散戏后追问荆轲，戏园段可重新装入。
  - [event-tracking.ts L195–211](../../packages/engine/src/narrative/event-tracking.ts#L195-L211) · [manual-review.ts L83–113](../../packages/engine/src/narrative/manual-review.ts#L83-L113) · [动态上下文验收_v26.5.md L31–39](../../tests/%E5%8A%A8%E6%80%81%E4%B8%8A%E4%B8%8B%E6%96%87%E9%AA%8C%E6%94%B6_v26.5.md#L31-L39)

### 按空间保留整轮

<a id="n-ctx-fit"></a>

- **13.3.1　先给近期原文留位**　程序
  - 以采纳候选为单位，从最新往前取连续的完整正戏。场外、固定导语、判定预告和系统通知不占保护名额。目标保护最近四轮以及全本对照能留下的整轮，不再固定限制 20 轮或 10,000 字符。
  - [recent-history.ts L1–74](../../packages/engine/src/narrative/recent-history.ts#L1-L74) · [dynamic-context.ts L62–68](../../packages/engine/src/narrative/dynamic-context.ts#L62-L68) · [dynamic-context.ts L102–125](../../packages/engine/src/narrative/dynamic-context.ts#L102-L125)

<a id="n-ctx-tight"></a>

- **13.3.2　单轮过长如何退让**　程序
  - 先去掉可选摘录和能省下空间的辅助提示，再取可容纳的最长连续后缀，必要时可能为零轮。记录保护缺口，不截取半句，不跳过最新长轮去补更旧的轮。恢复全本以不损失整轮为条件。
  - [dynamic-context.ts L113–159](../../packages/engine/src/narrative/dynamic-context.ts#L113-L159)

<a id="n-ctx-evidence"></a>

- **13.3.3　旧事和整轮一起计价**　程序
  - 对出处标注和旧事按发送字段实际长度核算，证据整组取舍，已经出现在近期原文的部分去重。剩余空间再向前扩展历史，最后试放能容纳的进度摘记。不会为了塞一条摘要就拆开近期回合。
  - [dynamic-context.ts L160–213](../../packages/engine/src/narrative/dynamic-context.ts#L160-L213)

<a id="n-ctx-cap"></a>

- **13.3.4　发出前最后一道检查**　程序
  - 主持 system 与 user 两条消息按 JavaScript UTF-16 长度合计，包含字段和内部转义，最多 180,000。必载仍溢出时本次主持请求不发出，输入保留。外层 HTTP 字节、分词量和输出上限各自计量。
  - [index.ts L140–157](../../packages/engine/src/narrative/index.ts#L140-L157) · [动态上下文验收_v26.5.md L15–22](../../tests/%E5%8A%A8%E6%80%81%E4%B8%8A%E4%B8%8B%E6%96%87%E9%AA%8C%E6%94%B6_v26.5.md#L15-L22)

<a id="n-ctx-retry"></a>

- **13.3.5　重写要再算一次**　程序
  - 同一次生成内的纠错重写复用证据检索结果，带入改稿要求，重新计算可用整轮和引用。上一稿未获批就不进入历史。玩家主动重试或另写一稿会开启新任务，重新组装和检索。
  - [context-builder.ts L273–298](../../packages/engine/src/narrative/context-builder.ts#L273-L298) · [index.ts L122–151](../../packages/engine/src/narrative/index.ts#L122-L151) · [index.ts L328–344](../../packages/engine/src/narrative/index.ts#L328-L344) · [dynamic-context.ts L45–73](../../packages/engine/src/narrative/dynamic-context.ts#L45-L73) · [commands.ts L201–207](../../packages/engine/src/runtime/commands.ts#L201-L207) · [jobs.ts L339–342](../../packages/engine/src/runtime/jobs.ts#L339-L342) · [index.ts L75–84](../../packages/engine/src/narrative/index.ts#L75-L84)

<a id="ch-memory"></a>

## 14　证据召回与知情边界

先确定哪条历史有效、这句话说给谁，再决定是否取回原文。没有足够证据时，允许这一轮什么都不补。

[一句旧话如何被找回](流程图.md#map-memory)　[为什么玩家看过，角色却不知道](流程图.md#map-audience)

### 记在哪，带多少

<a id="n-mem-chain"></a>

- **14.1.1　先定父链与轮次**　程序
  - SQLite 留存已采纳正文与事件。当前分支的父历史决定可用前缀，按候选、轮次、时间和修订取当时有效内容。把上轮曾经见面又离开的情形也记下。现场、未选候选、平行分支不能相互代替。
  - [jobs.ts L226–274](../../packages/engine/src/runtime/jobs.ts#L226-L274) · [memory-order.ts L1–38](../../packages/engine/src/narrative/memory-order.ts#L1-L38) · [progress.ts L7–20](../../packages/engine/src/narrative/progress.ts#L7-L20)

<a id="n-mem-record"></a>

- **14.1.2　谁知道什么分开存**　协作
  - 主持提交知宥事实、各人物所知和是否共同见闻。程序分开记录，人物想法和未传到的消息进私记。01 的 Reflection 是人物判断规则，本局的心境与经历会继续变化，不能把整章当作角色已经知道的事。
  - [host.ts L51–66](../../packages/engine/src/domain/host.ts#L51-L66) · [writer.ts L224–265](../../packages/engine/src/narrative/writer.ts#L224-L265) · [memory-review.ts L8–42](../../packages/engine/src/narrative/memory-review.ts#L8-L42)

<a id="n-mem-size"></a>

- **14.1.3　每类记录各有窗口**　程序
  - 整条取近期记录。知宥事实 4,800，前情共有 3,200，翩翩见闻 3,500，守卫 1,400，其他人物合计 2,400，主持近记 9,000 字符，未结另补。旧心境字段取 2,200，现行主持主要在私记里记心境。
  - [writer.ts L196–203](../../packages/engine/src/narrative/writer.ts#L196-L203) · [writer.ts L224–246](../../packages/engine/src/narrative/writer.ts#L224-L246) · [progress.ts L21–36](../../packages/engine/src/narrative/progress.ts#L21-L36) · [private-journal.ts L39–54](../../packages/engine/src/narrative/private-journal.ts#L39-L54) · [host.ts L23–35](../../packages/engine/src/domain/host.ts#L23-L35)

<a id="n-mem-progress"></a>

- **14.1.4　共同旧事的简短摘记**　程序
  - 玩家行动时须当面且已相认，才查双方共有的旧事。避免覆盖近期更正，语义检索另排除约定。共同旧事若已有语义命中，就不再对原话做向量检索。摘记最多两条，序列化后共 480 字符以内。
  - [context-builder.ts L148–154](../../packages/engine/src/narrative/context-builder.ts#L148-L154) · [context-builder.ts L256–272](../../packages/engine/src/narrative/context-builder.ts#L256-L272) · [semantic-recall.ts L106–148](../../packages/engine/src/narrative/semantic-recall.ts#L106-L148) · [dynamic-context.ts L202–211](../../packages/engine/src/narrative/dynamic-context.ts#L202-L211) · [progress.ts L88–133](../../packages/engine/src/narrative/progress.ts#L88-L133)

### 原话怎样取回

<a id="n-mem-audience"></a>

- **14.2.1　先确定听者**　程序
  - 自动找原话面向普通玩家行动，需有较早的历史可补。先识别当前对话对象，核对当时的实际听者和共同见闻。纯内心活动、未展示的文字、听者不明或已有锁骰时不靠相似度猜人。
  - [automatic-evidence.ts L144–202](../../packages/engine/src/narrative/automatic-evidence.ts#L144-L202) · [dynamic-context.ts L64–73](../../packages/engine/src/narrative/dynamic-context.ts#L64-L73)

<a id="n-mem-span"></a>

- **14.2.2　截到有凭据的那句话**　程序
  - 同一轮向多人说话，按称呼和说话范围只取相关片段。候选、文本范围、见证者和采纳时间都要匹配。相互矛盾的标签、被隔离的原句及关联的整组旧事不得借邻近对白混入。
  - [automatic-evidence.ts L36–108](../../packages/engine/src/narrative/automatic-evidence.ts#L36-L108) · [evidence-recall.ts L64–104](../../packages/engine/src/narrative/evidence-recall.ts#L64-L104) · [dynamic-context.ts L68–73](../../packages/engine/src/narrative/dynamic-context.ts#L68-L73)

<a id="n-mem-match"></a>

- **14.2.3　交接、约定、待答各自匹配**　程序
  - 交付查物品和见闻，问题取当时问句。正式流程先按原句或关键词找候选，事项编号用来关联约定和修订。底层检索还支持显式传入事项编号直接查找。
  - [automatic-evidence.ts L202–299](../../packages/engine/src/narrative/automatic-evidence.ts#L202-L299) · [evidence-recall.ts L203–225](../../packages/engine/src/narrative/evidence-recall.ts#L203-L225) · [dynamic-context.ts L66–73](../../packages/engine/src/narrative/dynamic-context.ts#L66-L73)

<a id="n-mem-bge"></a>

- **14.2.4　本地向量只用于排序**　程序
  - 原话没有直接命中才尝试本地 BGE。最多 10 个候选，512 维，限时 1,800 毫秒。首选至少 0.67，且领先次选超过 0.055。无模型、超时或太接近就不取。约定与成组交流不走这条语义兜底。
  - [evidence-recall.ts L105–173](../../packages/engine/src/narrative/evidence-recall.ts#L105-L173) · [bge.mjs L4–41](../../frontend/recall/bge.mjs#L4-L41) · [main.mjs L592–602](../../frontend/electron/main.mjs#L592-L602) · [capacitorNativeHost.ts L822–833](../../frontend/src/platform/capacitorNativeHost.ts#L822-L833)

<a id="n-mem-expand"></a>

- **14.2.5　按原始会话扩展**　程序
  - 自动取普通话题最多连续 3 轮，底层也支持指定 5 轮。成组往返与事项修订允许间隔，选中的不同轮次超过 5 个就整组放弃。修订连同起初、命中和最新版本一起看，不用旧约覆盖新约。
  - [evidence-recall.ts L175–200](../../packages/engine/src/narrative/evidence-recall.ts#L175-L200) · [automatic-evidence.ts L218–299](../../packages/engine/src/narrative/automatic-evidence.ts#L218-L299)

<a id="n-mem-pack"></a>

- **14.2.6　只收原文且允许空结果**　程序
  - 初筛最多 3 组、5,000 字符。排除近期已有的段落，最终按请求中的真实成本整组取舍，标出轮次、日期与见证者。没有另一个生成模型给记忆续写原因或替角色确认事实。
  - [evidence-recall.ts L202–243](../../packages/engine/src/narrative/evidence-recall.ts#L202-L243) · [dynamic-context.ts L80–97](../../packages/engine/src/narrative/dynamic-context.ts#L80-L97) · [dynamic-context.ts L179–202](../../packages/engine/src/narrative/dynamic-context.ts#L179-L202)

### 发出前与返回后都要隔离

<a id="n-mem-dance"></a>

- **14.3.1　玩家看过，知宥未必知道**　协作
  - 十五献舞里的四段往事按段登记。仅玩家看过的演出不能转成知宥的回忆。只有本局真正亲历或听闻并有对应事实，才按相应范围使用。询问舞蹈也不会自动让角色知道往事。
  - [event-tracking.ts L128–143](../../packages/engine/src/narrative/event-tracking.ts#L128-L143) · [event-review.ts L149–156](../../packages/engine/src/narrative/event-review.ts#L149-L156) · [perspective.ts L213–237](../../packages/engine/src/narrative/perspective.ts#L213-L237)

<a id="n-mem-work"></a>

- **14.3.2　纸上的字和纸本身分开**　程序
  - 作画、藏起、看见一角、展开、读出、交到对方手上是不同的证据。先标注未展示的私作、已知冲突和旧错句。回查时复核新对白、事实和共享记录，不能给旧错句补造听说途径。
  - [perspective.ts L18–61](../../packages/engine/src/narrative/perspective.ts#L18-L61) · [perspective.ts L134–235](../../packages/engine/src/narrative/perspective.ts#L134-L235)

<a id="n-mem-guard"></a>

- **14.3.3　给模型也要复核结果**　程序
  - 提案通过时再查新事实、转述、人物身份、隔墙不可见的神态、建议和待答。公开提案与私记分离。自然语言检查仍可能漏掉隐喻、新称谓和未明确的说话对象，缺证据时保留未知。
  - [narrative.ts L334–353](../../packages/engine/src/domain/narrative.ts#L334-L353) · [narrative.ts L393–416](../../packages/engine/src/domain/narrative.ts#L393-L416) · [动态上下文验收_v26.5.md L48–62](../../tests/%E5%8A%A8%E6%80%81%E4%B8%8A%E4%B8%8B%E6%96%87%E9%AA%8C%E6%94%B6_v26.5.md#L48-L62)

<a id="lookup"></a>

## 指令、接口、状态与手册分段

公开类型以 [public.ts L1–294](../../packages/contracts/src/public.ts#L1-L294) 为准。声明过的状态不一定在当前版本实际停留。按钮还受客户端条件限制。

### 玩家命令

- confirm_intro → [读导语与开局前问答](#n-entry-intro)
- skip_intro → [另开一局](#n-entry-new)
- select_specialty → [第一次需要时选本事](#n-dice-setup)
- player_action → [亲自行动或让主持继续](#n-turn-action)
- ooc_question → [场外问答保留原问题](#n-turn-aside)
- confirm_decision_gm_roll → [程序代掷普通骰](#n-dice-gm)
- choose_player_self_roll → [玩家自己报点](#n-dice-self)
- submit_player_roll → [先保存骰值再生成](#n-dice-lock)
- cancel_decision → [撤回未掷的行动](#n-dice-cancel)
- stop_generation → [停止与提交谁先完成](#n-turn-stop)
- continue_narration → [亲自行动或让主持继续](#n-turn-action)
- regenerate_latest → [重试原轮或换行动](#n-turn-retry)
- adopt_candidate → [采纳本路线最新稿](#n-save-adopt)
- backtrack_to_turn → [回到指定轮之后](#n-save-fork)
- activate_branch → [切换已有路线](#n-save-switch)
- fast_forward → [只在授权范围内等候](#n-turn-skip)
- edit_fact → [重写玩家原来的行动](#n-save-edit)
- revise_expression → [润色原有叙述或对白](#n-save-polish)

### 引擎接口

- listCampaigns → [打开卷首](#n-entry-title)
- renameCampaign → [新建与命名](#n-save-new)
- deleteCampaign → [删除整局的范围](#n-save-delete)
- createCampaign → [另开一局](#n-entry-new)
- getPlayerState → [取公开快照](#n-turn-view)
- getHistory → [读历史与看单轮](#n-save-history)
- getTurn → [重写只添备选稿](#n-save-preview)
- listBranches → [预览或激活分支](#n-play-history)
- submitCommand → [校验指令和文字](#n-turn-in)
- subscribeEvents → [断流后从游标补读](#n-turn-notify)
- recordCgExposure → [保存与补送回执](#n-stage-receipt)
- saveReadingCursor → [阅读位置按设备和路线记](#n-save-cursor)
- exportSaveArchive → [打包整局并加密](#n-save-export)
- importSaveArchive → [另建一局恢复](#n-save-import)
- exportNovelMarkdown → [只导出一条线的小说](#n-save-novel)
- getModelConfig → [内置体验或自选线路](#n-entry-model)
- saveModelConfig → [区分线路记录与密钥](#n-entry-secret)
- testModelConnection → [测试并保存模型](#n-entry-configure)

### 公开状态及枚举

- **回合阶段**　accepted、generating、needs_character_setup、awaiting_decision_confirmation、decision_locked_pending_narration、committed、failed、stopped
- **生成任务**　queued、running、succeeded、failed、cancelled、needs_recovery
- **判定状态**　proposed、confirmed、awaiting_player_roll、rolled_locked、resolved、cancelled_before_confirm
- **回应点**　free_action、npc_question_pending、decision_confirmation、continue_allowed、ended_or_epilogue
- **可见性**　face_to_face、behind_wall、offstage、unknown_voice
- **本事**　writing、social、physique、cunning
- **正文块类型**　intro_fixed、scene_break、narration、dialogue、player_action、ooc_question、ooc_answer、decision_proposal、decision_result、system_notice、ending
- **演出通道**　background、character_stage、cg、bgm、ambience、sfx
- **演出动作**　show、update、hide、play、stop
- **返回错误**　STATE_CONFLICT、TURN_IN_PROGRESS、DECISION_ALREADY_RESOLVED、INVALID_PROPOSAL、GENERATION_FAILED、FORBIDDEN、UNSUPPORTED_OPERATION、IDEMPOTENCY_PAYLOAD_MISMATCH、MODEL_NOT_CONFIGURED、MODEL_NETWORK_ERROR、INVALID_INPUT、NOT_FOUND、INVALID_ARCHIVE、STORAGE_ERROR

### 可按条件卸载的手册原文

其余手册原文与《01_人物》全文在常规正戏中保留。每个候选段落需满足各自的卸载条件。

| 段落 | 原稿 | 字符 |
| --- | --- | ---: |
| 开团导语 | [00_开团与主持手册.md L7–36](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L7-L36) | 1218 |
| 城门排队 | [00_开团与主持手册.md L761–798](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L761-L798) | 994 |
| 城门查验 | [00_开团与主持手册.md L803–844](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L803-L844) | 1099 |
| 城外休养 | [00_开团与主持手册.md L863–874](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L863-L874) | 471 |
| 入庙留观 | [00_开团与主持手册.md L875–914](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L875-L914) | 1215 |
| 场院转送 | [00_开团与主持手册.md L923–950](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L923-L950) | 1096 |
| 木料行短租 | [00_开团与主持手册.md L951–964](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L951-L964) | 675 |
| 扬州首梦 | [00_开团与主持手册.md L965–984](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L965-L984) | 1199 |
| 后殿翻衣 | [00_开团与主持手册.md L985–996](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L985-L996) | 369 |
| 取扇 | [00_开团与主持手册.md L1033–1048](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1033-L1048) | 583 |
| 衣饰铺 | [00_开团与主持手册.md L1049–1052](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1049-L1052) | 143 |
| 鸣玉园场内 | [00_开团与主持手册.md L1053–1084](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1053-L1084) | 1617 |
| 老林头门外初遇 | [00_开团与主持手册.md L1115–1128](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1115-L1128) | 477 |
| 联手约定 | [00_开团与主持手册.md L1331–1378](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1331-L1378) | 3511 |
| 危局定稿 | [00_开团与主持手册.md L1436–1495](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1436-L1495) | 736 |
| 夜宴现场 | [00_开团与主持手册.md L1496–1558](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1496-L1558) | 2744 |
| 献舞 | [00_开团与主持手册.md L1559–1618](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1559-L1618) | 1554 |
| 离席 | [00_开团与主持手册.md L1671–1690](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1671-L1690) | 512 |
| 双人过湖 | [00_开团与主持手册.md L1691–1859](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1691-L1859) | 3107 |
| 偏院联络 | [00_开团与主持手册.md L1920–2008](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L1920-L2008) | 2026 |
| 病案追查 | [00_开团与主持手册.md L2037–2208](../../%E5%93%80%E9%B8%BF%C2%B7%E9%9B%AA%E8%90%BD%E6%97%A0%E5%A3%B0_v26.5/00_%E5%BC%80%E5%9B%A2%E4%B8%8E%E4%B8%BB%E6%8C%81%E6%89%8B%E5%86%8C.md#L2037-L2208) | 3923 |
