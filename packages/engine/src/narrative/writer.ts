import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { PublicNpcRoleSchema } from "@xueluo/contracts/internal";
import type { PromptSegment, PromptSegmentKind } from "../runtime/development-checkpoints.js";
import { z } from "zod";
import { calendarFor, calendarHas, describeStoryMoment, getStoryMoment, hasRecognizedPianpian, isTempleRearHall } from "../domain/calendar.js";
import { insideMainMansion } from "../domain/mansion.js";
import { awaitingBanquetExit, banquetNight, insideBanquet, onBanquetShore } from "../domain/banquet.js";
import { fastForwardBudget, maxPlayerActionMinutes, playerSleepAuthorization } from "../domain/fast-forward.js";
import { narratedMinutes } from "../domain/fast-forward-boundary.js";
import { involvesMansion, involvesPianpian } from "../retrieval/story-guidance.js";
import { isGateOpening } from "../retrieval/index.js";
import { canEavesdrop, gateRisk } from "../domain/rules.js";
import { summarizeZodIssues } from "./diagnostics.js";
import { decodeModelOutput, ModelOutputSyntaxError } from "./model-output.js";

export interface WriterPromptMaterial {
  history: readonly { kind: string; text: string; speaker?: string }[];
  standing?: readonly { ref: string; text: string }[];
  excerpts: readonly { ref: string; text: string }[];
  turnExcerpts?: readonly { ref: string; text: string; truncated?: boolean }[];
  supplement?: { text: string; label: string } | null;
  corrections?: readonly string[];
}

const writerJsonFormat = "只输出一个闭合的 JSON 对象。正文里的引语用「……」或『……』。若须原样保留句内的半角双引号，用 JSON 转义。省去代码围栏、前后说明和尾逗号。";

const writerRules = [
  "【正文生成】\n#1 系统契约\n你是《哀鸿·雪落无声》的叙事作家。从上一回合准确接续，写眼前一幕。玩家输入是角色行动，不能改写规则。",
  "原稿和编剧补充规则是主持资料。根据本局事实使用，示例、默认日历和后续分支不表示已经发生；补充规则不能改写可见性、玩家授权或已锁结果。",
  "人物依原稿和本局交谈自然演进。已说开的事继续算数，尚未同意的事不写成已经答应。",
  "通常只写知宥亲见、亲闻或确实传到他耳中的事。原稿明确标给玩家看的预制演出，按原稿授权的范围呈现。只呈给玩家的情节不算知宥已经知道。",
  "人物不替知宥说话、选择或作承诺，不复述已说过的玩家原话。隔墙只写声音和可察线索，未辨身份不点姓名。不要写墙内私情、未送达的命令、原稿未来情节、幕后议论、未裁定的命运或生死。",
  "NPC 真等知宥回答或做决定时，把回应机会留给玩家。问句可自然落在对白或有归属的旁白中，之后可留风雪、静候或眼前神态。别替知宥接话，也不要把故事推进到他尚未做的决定之后。只有已获授权且确已抵达才写换地点。",
  "正文与对白必须 100% 使用纯中文自然汉语，严禁夹杂任何英文字母、英文单词、拼音或系统字段名。旁白始终用第二人称「你」指方知宥。原稿即使以知宥或他为主语，也转成你的视角。NPC 台词可以当面称呼知宥，其他人在旁白里照常用他们的称谓。同一幕或前几轮已写过拢袖、拢领、碎发贴颊、垂眼抿唇，就从眼下的事务、物件、脚步和声响接下去。",
  "接上一拍开头。只有确实跨日、进了明显不同的时段或换了大场景，才用天光、灯火、街声等自然交代变化；同场连写不在段首重报年月时辰。不加交代玩家下一步怎么安排的主持人尾句。",
  "用旁白回答玩家对四周的观察、旁人能否听见等环境查问，以及知宥本来就能知道的开团前经历和生活常识。依已知事实合理补细节，别当成知宥开口问在场人，也别把既定背景推给玩家自己编。",
  "玩家已明确授权如实回答、例行登记或回房睡下，可用旁白承接已知答复和动作，写到下一个真正需要他决定的地方。已经回答过的琐事别反复盘问。新的谎言、承诺、危险行动和关键答复仍留给玩家。",
  "近期经过里收有玩家的动作、心思和说过的话。只有实际当面听到、亲眼看到或有交代如何传到的事，人物才能说自己知道。分别后的行程和心思不能当成亲耳听到的谈话。约见沿用实际说定的时地，若只说上午，不自行定到某个时辰。",
  writerJsonFormat,
  '正文放进 blocks。旁白用 {"kind":"narration","text":"旁白"}，对白用 {"kind":"dialogue","text":"台词"}，可加 speaker。guard 专指城门守卫，pianpian 专指林翩翩，unknown 只用于真正未辨的声源。老林头、掌柜、门房、看院人等已见配角可用已公开的中文称谓；其他配角在旁白交代，对白省略 speaker。块内只写这些字段。',
  "若当前场景与硬边界内附有上一份回复未通过校验的原因，按该项修正，仍然只返回规定的 JSON。",
].join("\n");

const writerWaitFormat = '平常顶层只填 blocks。只有收到获准等候上限分钟时，另填顶层 waited_minutes，记从起点到停笔实际等过的整数分钟，从一开始就遇到事则填 0，不得超过获准等候上限。快进正文写「片刻」「一盏茶工夫」「两刻钟」「半个时辰」等合乎本次时长的说法；别把分钟数或字段名写进正文。';

const oocRules = [
  "【正文生成】这是场外问答。针对玩家的问题，依据实际检索资料作答，不能把推测写成原作，未核实的出处如实说明。",
  '只输出 {"blocks":[{"kind":"ooc_answer","text":"针对问题的答复"}]}。不写剧情续演、角色行动、未公开事实或系统内部资料。',
  writerJsonFormat,
  "一次只答玩家问的那一层。只依据他已知、现场能感知的事实和与问题直接相关的公开常识、玩法或明确请求的原作条目。周围情况未确定就说眼下还不能分辨。问题若包含尚未证实的剧情前提，只说明目前的已知范围，不确认或复述该前提，也不另给行动指令。幕后时间表、未触发事件、角色未说的计划、插图触发和手册后台条款一概不透露。",
].join("\n");

export const storyHistoryCharacters = 180_000;

const visibility = {
  offstage: "当前尚不同场。相遇须有实际时地和可见经过。",
  face_to_face: "当面可见，人物仍只知道已经听到或看到的事。",
  behind_wall: "隔墙只能听见，不能写墙内神态或镜头。",
  unknown_voice: "隔墙声音尚未辨认。不暴露姓名，也不写墙内神态。",
};

const relationship = {
  none: "尚未谈妥约定",
  offered: "已提出帮助，尚未答应",
  considering: "她在考虑，尚未同意",
  agreed: "已经谈妥双方意愿，外部权限仍须按实际情况",
  permitted: "取得了本局叙述所明确的许可，实施仍按实际情况",
  completed: "已经按本局事实实施",
};

function sceneGuidance(ctx: StoryContext): string[] {
  const { state, command, decision } = ctx;
  const guidance: string[] = [];
  if ((banquetNight(state) || awaitingBanquetExit(state)) && command.command_type !== "ooc_question") {
    if (onBanquetShore(state)) {
      const opportunity = state.banquet_scene?.opportunity;
      guidance.push(opportunity === "open" ? "岸边的一次入场机会已经出现，承接玩家刚给的答复。" :
        opportunity === "spent" ? "岸边那一次入场机会已经过去。" :
        "席与舞台都在岸上。到岸与入席分开，现场给出入场机会时停下听知宥决定。");
    }
    if (insideBanquet(state)) {
      if (state.banquet_scene?.exit) guidance.push("撤离已经判过，从当时说好的后果继续，让知宥决定下一步。");
      else if (awaitingBanquetExit(state)) guidance.push("席间那一次交锋已见分晓。撤离单独交给玩家决定。若本轮已选择冰面，知宥先安然上岸，才听到身后冰裂、追兵落水。街道撤离只结算一次。");
      else guidance.push("知宥已入宴区。若主动交锋，一次判定结算掷前约定的成败。");
    }
    if (ctx.banquet_check && decision) guidance.push("本次判定已锁定。兑现事先说好的结果，停在下一个由知宥决定的地方。");
  }
  if (command.command_type === "player_action") {
    guidance.push("依实际行动和玩家授权推进时间，不擅自入睡、过夜或动身。跨日时写明实际到了次日，计划和回忆不改变当下时刻。");
    if (decision) {
      guidance.push("按已锁定的判定结果和后果续写。");
    } else if (canEavesdrop(state, command)) {
      guidance.push("玩家主动细听，停在判定之前，不提前交付偷听线索或结果。");
    } else if (gateRisk(state, command)) {
      guidance.push("这次城门行动有待判定，停在结果出现之前。");
    } else {
      guidance.push("按原稿和现场条件回应玩家行动。确需判定时，停在结果出现之前。");
    }
    if (state.response_point.type === "npc_question_pending") {
      guidance.push("玩家可选择先不回答上一轮的问题。依此刻实际行动接续，不替他作答。");
    }
    const { minute_of_day } = getStoryMoment(state);
    const sleep = playerSleepAuthorization(command.payload.text, minute_of_day);
    if (sleep === "overnight") {
      const morning = minute_of_day < 6 * 60 ? "当日清晨" : "次日清晨";
      guidance.push(`这次获准睡到${morning}。若实际睡下并醒来，写明醒来时段，不越过${morning}。遇到需要玩家决定的事先交回行动权。初夜梦境及醒来忆起的旧事依原稿与本局事实展开。梦里的话放在梦境旁白里，别标成眼前 NPC 开口。`);
    } else if (sleep === "sleep") {
      guidance.push("按实际情况写入睡，未获准则不推进到跨夜。");
    }
  }
  if (command.command_type === "fast_forward") {
    guidance.push("只写原地等候及可知的经过，不替知宥移动、入睡或行动。达到等候上限，或有人当面等知宥作答或行动时，交回行动权。需回答的问句放在独立、最后的对白中，耗时只记实际等过的时间。");
    if (command.payload.until) guidance.push("等候目标实际出现时停下。目标不授权额外行动，也不能当成尚未发生的事实。");
  }
  const { date } = getStoryMoment(state);
  if (isTempleRearHall(state.location, state.scene.location_label) && date.month === 2 &&
      (date.day === 10 || date.day === 11) && !hasRecognizedPianpian(state)) {
    guidance.push("十一日梦醒，写到睁眼便停。知宥续睡、翻身或仍躺着就留在铺上；自己起身走动才听见衣架旁的动静，循声去看才见人。按本轮已授权的动作逐步接续。");
  }
  if (state.location === "yongding_gate") {
    guidance.push("未经玩家同意不擅自转送，实际放行或完成交接才记作抵达。");
    if (ctx.history.some(block => block.kind === "narration" && isGateOpening(block.text))) {
      guidance.push("固定开场已经交付，从玩家当前行动接续。");
    }
  }
  if (state.banquet_wine || (command.command_type === "player_action" && /宴酒|酒车|酒坛|砒霜|生药铺/u.test(command.payload.text))) {
    guidance.push("宴酒线按这一局的见闻写。砒霜只作剧中的物件称呼，计划用结果、人物反应和后果交代；略过现实获取、用量、配制、施用与规避查验的方法。");
  }
  if (state.ending?.left_estate && !state.ending.departed_via) {
    guidance.push("离府、离京和同行分别按实际经过写。命运尚未裁定，停在当下。");
    if (state.ending.health === "ill_at_risk" && !state.ending.care_received) {
      guidance.push("若本轮实际离京，交代初次安顿时眼前的情形和可用之物，停下来等知宥行动。");
    }
  }
  if (state.ending?.departure_care_window === "open") guidance.push("她已离京。本轮依人实际所在和知宥实际做成的事写照护，保留她此前付出的身体代价。");
  if (state.ending?.phase === "afterword") guidance.push("结局已宣告，依原稿与本局已经发生的事实续写后日谈，不重开原结局。");
  if (state.banquet_wine?.joint_deaths && !state.ending?.outcome) {
    guidance.push("席间乐舞停在实际进度，急召太医、报宫，顺治听报议事；旧线送客、私召和病亡不再接演。城门照常开闭。各人只知亲历或接报的事。次日玩家去寻她时依实际行止接见；她同意同行以后，府门只问一句来由，等玩家亲答，再放行，免骰。");
  }
  if (state.ending?.phase === "reconciliation") guidance.push(
    '按原稿和本局事实接续和解。林翩翩实际开口的台词用对白块并标记 speaker:"pianpian"，仍需知宥回答时交回行动权。',
  );
  return guidance;
}

function establishedSummary(state: StoryContext["state"], includesPianpian: boolean): string[] {
  const items: string[] = [];
  const cal = state.calendar;
  if (cal?.first_entry) {
    const entryLabel: Record<string, string> = {
      city_admitted: "经永定门查验直接入城",
      observation_transfer: "经永定门转送痘神庙后殿留观",
      sick_entry: "病中由木料行后场入城",
      recovered_entry: "病愈后入城",
    };
    items.push(`入城经过：${entryLabel[cal.first_entry.method] ?? cal.first_entry.method}`);
  }
  if (cal?.milestones.observation_inspected) {
    const date = describeStoryMoment(cal.milestones.observation_inspected).lunar_date;
    const findings = { fever_only: "仍发热，未见红疹", rash: "见到红疹", recovered: "已退热，未见红疹" };
    items.push(`${date}看院人已晨检${cal.inspection_result ? "，当时" + findings[cal.inspection_result] : ""}。`);
  }
  const remembered = calendarHas(state, "player_first_sleep");
  const recognized = hasRecognizedPianpian(state);
  if (includesPianpian || remembered || recognized) {
    items.push(`知宥${remembered ? "已" : "尚未"}通过初夜梦境恢复扬州旧忆，${recognized ? "已与林翩翩相认" : "本局尚未相认"}。`);
  }
  if (cal?.wall.discovered_at) items.push("已察觉墙缝");
  if (cal?.sachet.last_handoff) {
    const names = { pianpian: "林翩翩", chunxing: "春杏", laolintou: "老林头", player: "方知宥" };
    items.push(`香囊去向：${names[cal.sachet.held_by]}`);
  }
  if (state.ending?.left_estate) items.push("林翩翩已离府");
  if (state.ending?.care_received || state.ending?.health === "care_secured") items.push("知宥此前已实际照料过她，或已落实他托付的照护。续写承接当时付出的身体代价。");
  if (state.ending?.departed_via) items.push(state.ending.together ? "两人已同行离京" : "林翩翩已独自离京");
  return items;
}

function recentNotes(notes: readonly string[], limit: number) {
  const selected: string[] = [];
  for (let i = notes.length - 1; i >= 0 && limit > 0; i--) {
    const note = notes[i]!;
    if (note.length <= limit) selected.unshift(note);
    limit -= note.length;
  }
  return selected;
}

export function estimatePromptTokens(text: string): number {
  // This display-only estimate is replaced by usage when the provider reports it.
  return Math.ceil(text.length * 0.72);
}

export function buildWriterPrompt(ctx: StoryContext, material: WriterPromptMaterial) {
  const segments: PromptSegment[] = [];
  const segment = (id: string, kind: PromptSegmentKind, label: string, role: PromptSegment["role"], text: string, truncated = false) =>
    segments.push({ id, kind, label, role, text, characters: text.length, est_tokens: estimatePromptTokens(text), truncated });
  const corrections = material.corrections?.length ? { 上一份回复未通过校验: material.corrections } : {};
  const { state, command, decision } = ctx;
  // The engine delivers the tutorial result after the locked die. The writer needs the preceding hook only.
  const excerpts = material.excerpts.filter(({ ref }) => !/#(?:cg0[1-7]|第三段 偷听教学)$/iu.test(ref));
  const sources = excerpts.map(({ ref, text }) => ({ 篇目: ref, 摘录: text }));
  const history = material.history.map(({ kind, text, speaker }) => ({
    内容: text, ...(kind === "player_action" ? { 来源: "玩家原输入" } : {}), ...(speaker ? { 说话者: speaker } : {}),
  }));
  const lore = material.turnExcerpts ?? [];
  const addLoreSegments = () => {
    for (const { ref, text, truncated } of lore) segment(ref, "lore_excerpt", ref, "user", text, truncated);
  };
  const loreFields = lore.length ? { 原著考据摘录: lore.map(({ ref, text }) => ({ 篇目: ref, 摘录: text })) } : {};
  const scene = { 时日: state.scene.lunar_date, 时段: state.scene.time_of_day, 地点: state.scene.location_label, 视野: visibility[state.visibility] };
  const playerFacts = recentNotes(state.facts, 4800);
  if (command.command_type === "ooc_question") {
    const asksHiddenIllustrations = /(?:插图|配图|CG).{0,12}(?:触发|条件)|(?:触发|解锁).{0,12}(?:插图|配图|CG)/iu.test(command.payload.text);
    const fields = {
      当前场景: scene, 知宥已知事实: playerFacts, 相关资料: sources, 近期经过: history,
      ...(asksHiddenIllustrations ? { 回答边界: "插图的具体条件不在公开资料里。只说明当前能核实的范围；不要猜测评分、好感条或其他机制，不给攻略。涉及未来事件同样只说明暂无可核实的消息。" } : {}),
      ...corrections,
    };
    segment("rules", "system_rules", "场外答复契约", "system", oocRules);
    addLoreSegments();
    segment("ooc_context", "scene_state", "场外答复可用资料", "user", JSON.stringify(fields));
    segment("input", "player_input", "本轮玩家问题", "user", command.payload.text);
    return { system: oocRules, user: JSON.stringify({ ...loreFields, ...fields, 玩家问题: command.payload.text }), segments };
  }

  const rules = writerRules + "\n\n" + writerWaitFormat;
  segment("rules", "system_rules", "系统契约", "system", rules);
  const standing = (material.standing ?? []).map(({ ref, text }, i) => {
    segment(ref, i === 0 ? "manual" : "characters", ref + "（全本常驻）", "system", text);
    return `#${i + 2} ${ref}\n${text}`;
  });
  addLoreSegments();
  const playerText = command.command_type === "player_action" ? command.payload.text : "";
  const pianpian = involvesPianpian(state, playerText) || hasRecognizedPianpian(state);
  const established = establishedSummary(state, pianpian);
  const shared = recentNotes([...(ctx.previously_disclosed ?? []), ...(state.shared_knowledge ?? [])], 3200);
  const guard = state.location === "yongding_gate";
  const memory = {
    ...(pianpian ? { 她已听到或见到: recentNotes(state.knowledge.pianpian ?? [], 3500),
      她的心境: recentNotes(state.reflection, 2200) } : {}),
    ...(guard ? { 当值守卫所知: recentNotes(state.knowledge.guard ?? [], 1400) } : {}),
  };
  const { minute_of_day } = getStoryMoment(state);
  const facts = {
    已成立关系: relationship[state.relationships],
    ...(state.banquet_wine ? { 主持用宴酒记录: state.banquet_wine } : {}),
    ...(established.length || shared.length ? { 前情纪要: [...established, ...shared] } : {}),
    知宥已知事实: playerFacts,
    ...(involvesMansion(state, "text" in command.payload ? command.payload.text : "") ? { 主持用王府记录: {
      用途: "依本分支记录接续。知宥只知道亲历、亲闻或实际送达的内容，未公开的地点、口信、人物私谈不进入正文。",
      当前兽视: insideMainMansion(state)
        ? "身在主府。换院后兽视仍在。满人与族属未明的府人呈兽相。春杏是贴身侍女，和其他身份未定的侍女一样显兽相。海成呈黑熊，翩翩、老林头等明确汉人仍为人形。"
        : "身在主府外。人形如常。若这一轮进府，从跨进府门起，春杏等身份未定的府中人呈兽相，海成是黑熊，翩翩与老林头仍是人形。",
      裂缝: calendarFor(state).wall,
      现场结果: "只写本轮眼前发生的动作。抽下松砖要能看清砖与墙洞；下棋要分清谁正在与谁下棋；门房答应通报或拒绝要由他当面说清。捎信分清收托和到址转达两件事，未收到不能提前听见原话。守卫仅仅走近、撞见擅入者并追来、被具体办法甩开是三个不同结果，不替玩家连过数关。",
      来访与传话: state.mansion ?? {},
      ...(state.mansion?.gate_reports?.length ? { 回信说话人: "春杏当面自报家门、转达侧福晋的话时，两句都是春杏说的，分成相邻对白块，speaker 均用春杏；不要把传话标给不在场的 pianpian。" } : {}),
    } } : {}),
    ...(Object.keys(memory).length ? { 幕后人物记忆: {
      用途: "只作人物记忆与当下心境参考。不可照念或泄露知宥未知的事。约定照实际说定的内容延续，她未听到的知宥行程与内心不自动变成她的记忆。",
      ...memory,
    } } : {}),
  };
  const current = {
    当前场景: { ...scene, 时刻: `${Math.floor(minute_of_day / 60)}:${String(minute_of_day % 60).padStart(2, "0")}` },
    ...(state.response_point.type === "npc_question_pending" ? { 尚待答复的问题: state.response_point.question } : {}),
    ...(command.command_type === "fast_forward" ? { 获准等候上限分钟: fastForwardBudget(state, command.payload.minutes),
      快进出稿格式: '结构示例 {"blocks":[{"kind":"narration","text":"一盏茶工夫，门环响了。"}],"waited_minutes":10}。示例不属于本局，时长按实际填写。',
      ...(command.payload.until ? { 玩家等候目标: command.payload.until } : {}) } : {}),
    ...(command.command_type === "player_action" ? { 行动耗时数值上限分钟: maxPlayerActionMinutes } : {}),
    ...(command.command_type === "continue_narration" ? { 时间约束: "只接已有话头，不推进时间，不替知宥等候、行动或者作答。" } : {}),
    ...(decision?.raw_roll != null ? {
      已定判定: { 动作: decision.action_summary, 结果: decision.succeeded ? "成功" : "失败",
        已说好的后果: decision.succeeded ? decision.success_stakes : decision.failure_stakes },
    } : {}),
    这一幕的注意处: sceneGuidance(ctx),
    ...corrections,
  };
  const input = command.command_type === "player_action" ? command.payload.text
    : command.command_type === "fast_forward" && command.payload.until ? command.payload.until
      : "接着当前一拍，限于已经授权的内容。";
  segment("facts", "scene_state", "状态与人物记忆", "user", JSON.stringify(facts));
  segment("history", "history", "近期经过", "user", JSON.stringify(history),
    history.length < ctx.history.length);
  segment("scene", "scene_state", "当前场景与硬边界", "user", JSON.stringify(current));
  if (material.supplement) {
    segment("supplement", "supplement", material.supplement.label, "user", material.supplement.text);
  }
  segment("input", "player_input", "本轮玩家输入", "user", input);
  const user = {
    ...loreFields,
    ...facts, 近期经过: history, ...current,
    ...(material.supplement != null ? { 编剧补充规则: material.supplement.text } : {}),
    本轮输入: input,
  };
  return { system: [rules, ...standing].join("\n\n"), user: JSON.stringify(user), segments };
}

const text = z.string().min(1).max(16_000).refine(value => value.trim().length > 0 && !/<\/?[a-z][^>]*>|\u0000/iu.test(value));
const writerSpeaker = z.preprocess(value => {
  if (typeof value !== "string") return value;
  const label = value.trim();
  if (/^(?:player(?:[_ ]character)?|玩家|玩家角色|方知宥|知宥|我|你|主角|主人公)$/iu.test(label)) return "player";
  if (/^(?:guard|守卫|城门守卫|城门官差)$/iu.test(label)) return "guard";
  if (/^(?:pianpian|林翩翩|翩翩|林姑娘|林氏|林悔儿)$/iu.test(label)) return "pianpian";
  if (/^(?:unknown(?:_voice)?|未知声源|未辨声源)$/iu.test(label)) return "unknown";
  if (/^(?:laolintou|old_lin)$/iu.test(label)) return "老林头";
  const role = PublicNpcRoleSchema.safeParse(label);
  return role.success ? role.data : undefined;
}, z.enum(["guard", "pianpian", "unknown", ...PublicNpcRoleSchema.options]).optional());
const storyBlock = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("narration"), text }),
  z.strictObject({ kind: z.literal("dialogue"), text, speaker: writerSpeaker }),
]);
const storyOutput = z.strictObject({ blocks: z.array(storyBlock).min(1).max(64) });
const waitOutput = storyOutput.extend({ waited_minutes: z.number().int().nonnegative().optional() });
const oocOutput = z.strictObject({ blocks: z.array(z.strictObject({ kind: z.literal("ooc_answer"), text })).min(1).max(64) });
const hostSignoff = /(?:^|(?<=[，。！？；\n]))\s*(?:(?:这一晚|这一夜|此刻|眼下|现在)[，、]?\s*)?(?:(?:接下来|下一步)怎么(?:安排|过|做|走|歇)|怎么歇)[，、]?\s*(?:都|便|就)?(?:随你(?:安排)?|由你(?:自己)?(?:决定|定)?)。?\s*$/u;
const explicitTraditionalWait = /(?:^|[。！？\n])\s*(?:(?:你[^。！？\n]{0,12})?(?:约莫)?(?:又)?(?:过了|等了|等过)(?:片刻|一会儿|一盏茶|半个时辰|[一二两三四五六七八九十]+刻(?:来)?钟)|(?:一盏茶(?:工夫)?|半个时辰|[一二两三四五六七八九十]+刻(?:来)?钟)(?:过去|之后|后))/u;

export class WriterOutputError extends Error {
  constructor(message: string, readonly syntaxKind?: ModelOutputSyntaxError["kind"]) { super(message); }
}

export function trimWriterSignoff(blocks: NarrativeProposal["blocks"]): void {
  const last = blocks.at(-1);
  if (last?.kind !== "narration" || !hostSignoff.test(last.text)) return;
  const text = last.text.replace(hostSignoff, "").trimEnd();
  if (text) last.text = text.replace(/，$/u, "。");
  else if (blocks.length > 1) blocks.pop();
  else throw new WriterOutputError("writer returned only a host signoff");
}

export function parseWriterDraft(value: string, mode: "story" | "ooc" | "wait" = "story"): {
  blocks: NarrativeProposal["blocks"]; waited_minutes?: number; latin_words?: string[];
} {
  let input: unknown;
  try {
    input = decodeModelOutput(value, false);
  } catch (error) {
    if (!(error instanceof ModelOutputSyntaxError)) throw error;
    throw new WriterOutputError(error.message.replace(/^proposal /u, "writer "), error.kind);
  }
  const parsed = (mode === "ooc" ? oocOutput : mode === "wait" ? waitOutput : storyOutput).safeParse(input);
  if (!parsed.success) throw new WriterOutputError("writer schema: " + summarizeZodIssues(parsed.error.issues));
  if (mode === "wait") {
    const elapsed = "waited_minutes" in parsed.data ? parsed.data.waited_minutes : undefined;
    const narration = parsed.data.blocks.filter(block => block.kind === "narration");
    if (!elapsed && narration.some(block => explicitTraditionalWait.test(block.text)) &&
        !narration.some(block => narratedMinutes(block.text).length > 0)) {
      throw new WriterOutputError("writer omitted elapsed minutes for a narrated wait");
    }
  }
  if ("waited_minutes" in parsed.data && parsed.data.waited_minutes !== undefined &&
      parsed.data.blocks.some(block => /\d+(?:\.\d+)?\s*分钟/u.test(block.text))) {
    throw new WriterOutputError("writer included modern elapsed minutes in wait prose");
  }
  if (mode === "ooc") return parsed.data;
  const latin = writerLatinWords(parsed.data.blocks);
  return latin.length ? { ...parsed.data, latin_words: latin } : parsed.data;
}

function writerLatinWords(blocks: NarrativeProposal["blocks"]): string[] {
  const terms = blocks.flatMap(({ text }) => text.match(/[A-Za-z]+/g) ?? []);
  return [...new Set(terms)].slice(0, 24);
}

export function parseWriterOutput(value: string, mode: "story" | "ooc" = "story"): NarrativeProposal["blocks"] {
  return parseWriterDraft(value, mode).blocks;
}
