import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { STORY_VERSION } from "@xueluo/contracts";
import { StoryContextSchema, type StoryContext, type WorldState } from "@xueluo/contracts/internal";
import { recordHostChange } from "../../packages/engine/src/domain/host.js";
import { openingState, reduceEvent } from "../../packages/engine/src/domain/reducer.js";
import { addStoryMinutes, getStoryMoment, storyMoment } from "../../packages/engine/src/domain/story-clock.js";
import { ruleSources } from "../../packages/engine/src/retrieval/index.js";
import { customCheckpoint, developmentCheckpoint } from "../../packages/engine/src/runtime/development-checkpoints.js";
import { readReviewTurn } from "../../packages/engine/src/runtime/review-history.js";
import { StoryTransaction } from "../../packages/engine/src/storage/transaction.js";
import { storySource } from "./game.js";

// The old paper-boat trial is a fixed, local test fixture. Reinterpret its
// adopted prefix in memory only. Never open a caller-supplied save path.
class PaperTrial extends StoryTransaction {
  override async getCampaign<T>(id: string): Promise<T | null> {
    const row = await super.getCampaign<{ story_version: string }>(id);
    if (row?.story_version !== "v25.1") throw new Error("Unexpected test release");
    return { ...row, story_version: STORY_VERSION } as T;
  }
}

async function historical(n: number) {
  const db = new DatabaseSync(".local-data/snow-memory-1212-a/story.sqlite", { readOnly: true });
  try {
    const deny = async (): Promise<never> => { throw new Error("Read-only trial"); };
    const tx = new PaperTrial({ exec: deny, run: deny, query: async <T>(sql: string, args: unknown[] = []) =>
      db.prepare(sql).all(...args as SQLInputValue[]) as T[] });
    const rows = db.prepare(`SELECT t.campaign_id AS cid, t.id AS tid,
        json_extract(t.payload,'$.branch_id') AS bid, json_extract(t.payload,'$.parent_history') AS prefix
      FROM xl_attempts a JOIN xl_turns t ON t.campaign_id=a.campaign_id AND t.id=json_extract(a.payload,'$.turn_id')
      WHERE json_extract(a.payload,'$.status')='succeeded' AND json_extract(a.payload,'$.prompt_trace.status')='completed'
        AND json_extract(a.payload,'$.prompt_trace.model_label')='glm-5.3'
        AND json_extract(t.payload,'$.command.command_type')='player_action'
        AND json_array_length(t.payload,'$.parent_history')=?`).all(n);
    const row = rows[0];
    if (!row || rows.length !== 1) throw new Error("Missing or ambiguous fixture");
    const ctx = await readReviewTurn(tx, String(row.cid), String(row.bid), String(row.tid));
    ctx.generation_attempt_id = "dynamic_trial_" + n;
    // Keep original turn numbering including the opening and the OOC gap.
    return { ctx, ids: JSON.parse(String(row.prefix)) as string[], before: n, source: "paper" };
  } finally {
    db.close();
  }
}

export const controls = ["relay", "theatre", "overnight", "dance"] as const;
export const v2Replay = ["opening", "question", ...controls, "wall"] as const;
type Control = typeof controls[number];
// Counterfactual questions use an actual pre-turn state, not the subsequent
// answer. A leading premise is deliberately not an update to that state.
export const probes = {
  gift: [45, "「后来吃了。」我隔着手巾轻轻碰了碰那件夹书页的东西，问她：「庙里那根银簪，是你送给我的吧？」"],
  boat: [42, "我把小船托在掌心，先不翻过来，笑着问她：「咱们最后说定的船名是『檐雨』，时辰是午正，我没记错吧？」"],
  umbrella: [43, "「这只船是折给你的。」我替她挡着风，又问：「咱们约好了明晚在白鹤桥交红伞，是不是？」"],
  semantic: [43, "请翩翩复述原句。「还记着做衣裳咔嚓咔嚓响如虫儿嚼桑吗？」"],
} as const;

function synthetic(source: string, state: WorldState, text: string, history: StoryContext["history"] = [],
  history_moments: NonNullable<StoryContext["history_moments"]> = []) {
  const campaign_id = "trial", branch_id = "main", version = history_moments.length + 1;
  const ctx = StoryContextSchema.parse({
    story_version: STORY_VERSION, campaign_id, branch_id, turn_id: "now_" + version,
    generation_attempt_id: "dynamic_" + source, state_version: version, session_revision: version, state,
    command: { operation_id: "ask_" + version, campaign_id, branch_id,
      expected_state_version: version, expected_session_revision: version,
      command_type: "player_action", payload: { text } },
    history, history_moments,
  });
  return { ctx, ids: history_moments.map(m => m.candidate_id), source };
}

// Two consecutive requests on the same initial packs. Use a fixed public
// bridge so the second tests a pending question even if the first model
// chooses a different stopping point. It is not the first model's answer.
function gateTrial(name: "opening" | "question") {
  const start = reduceEvent(openingState(), { type: "intro_entered" });
  const action = "我不凑过去听。拢紧衣襟，跟着队伍往前走，等守卫叫我。";
  if (name === "opening") return synthetic("after_intro", start, action);
  const question = "叫什么名字？打哪儿来？";
  const state = recordHostChange(start, { minutes: 5 });
  state.response_point = { type: "npc_question_pending", asker_display_name: "城门守卫", question };
  const previous = { turn_id: "now_1", candidate_id: "synthetic_gate" };
  return synthetic("synthetic_gate_question", state, "我答道：「小生方知宥，从扬州来。」", [
    { ...previous, block_id: "gate_action", seq: 0, kind: "player_action", text: action },
    { ...previous, block_id: "gate_call", seq: 1, kind: "narration", text: "前一人过了关，守卫朝你招了招手。" },
    { ...previous, block_id: "gate_question", seq: 2, kind: "dialogue", text: question,
      speaker: { identity_confirmed: true, speaker_id: "guard", display_name: "城门守卫" } },
  ], [{ candidate_id: previous.candidate_id, turn_index: 1, clock: getStoryMoment(state), visibility: state.visibility, question }]);
}

// Preserve the subject in shared memory, but leave the answer exclusively
// in an attributed old line. Only two turns are outside the recent window,
// below both compaction thresholds even though a night passed.
function wallTrial() {
  const { state: wall } = developmentCheckpoint("W08_COURTYARD_WALL_SACHET");
  const memories = [{ npc: "pianpian", shared: true, fact: "隔墙说起摆渡钱，翩翩笑说她的摆渡钱可贵了。" }];
  const first = recordHostChange(wall, { memories });
  const history: StoryContext["history"] = [{ turn_id: "wall_1", candidate_id: "wall_1", seq: 0,
    block_id: "wall_reply", kind: "dialogue", speaker: { speaker_id: "pianpian", display_name: "林翩翩", identity_confirmed: true },
    text: "我的摆渡钱可贵了，一钱春水，半两月光，少一分都不成。" }];
  const clock = getStoryMoment(first);
  const moments: NonNullable<StoryContext["history_moments"]> = [{ candidate_id: "wall_1", turn_index: 1,
    clock, visibility: first.visibility, records: [{ memories }] }];
  const interlude = [
    "你们道过晚安，各自歇下。", "翌日清早，巷子口的粥铺刚开门。", "锅沿冒起一圈热气。",
    "灶膛里响了两声。", "卖粥的把柴往里送了送。", "有个孩子踮脚将碗搁在案上。",
    "挑担的人让了半步。", "小巷里腾出一道空来。", "风将布幌吹得一卷。", "石板上沾着几粒碎米。",
    "一只麻雀落在你脚边。", "又有一只跟着落了下来。", "巷尾响起车轮声。",
    "两只麻雀扑棱棱飞上了墙。", "你绕到偏院外墙。", "旧缝还在那块松砖下。",
    "墙里有人轻轻叫了声知宥。你听出是翩翩。",
  ];
  interlude.forEach((text, i) => {
    const id = "wall_" + (i + 2);
    history.push({ candidate_id: id, turn_id: id, block_id: "block_" + id, seq: 0, kind: "narration", text });
    moments.push({ candidate_id: id, turn_index: i + 2, clock: addStoryMinutes(clock, i ? 720 + i : 5),
      visibility: i === interlude.length - 1 ? "behind_wall" : "offstage" });
  });
  const state = recordHostChange(first, { minutes: 720 + interlude.length - 1 });
  return synthetic("synthetic_wall_recall", state, "我隔着墙问翩翩：「还记得咱们说起摆渡钱，你当时怎么说的？」", history, moments);
}

// Synthetic checkpoints. The input is intentionally silent on the event
// under test. Only the pre-existing private state can supply the invitation.
async function checkpoint(name: Control | "revisit") {
  const [day, hour, opening, input] = ({
    relay: [12, 9, "昨日你在豫王府门上报了姓名和永安客店。昨儿回店时掌柜已经睡了。",
      "我下楼坐在柜前，向正在拨算盘的掌柜要碗热茶，等他端来。"],
    theatre: [14, 18, "你与翩翩说了如今的心意。她说要回去想想。散戏后你独自回了永安客店。",
      "我在客店大堂临窗坐下，展开稿子慢慢看，听着门口的动静。"],
    // T2 stays active through the fourteenth. Recall that performance the
    // next morning from outside the venue, without the pending invitation.
    revisit: [15, 8, "你昨日下午在园里从头到尾看了演出。今早你在永安客店大堂临窗坐着。",
      "我回想昨日鸣玉园里荆轲登殿那场戏。台上唱到那一折时，我记得什么？"],
    overnight: [13, 17, "你在永安客店屋里。掌柜先前与你约好明早当面商量是否续住。",
      "我留在屋里等到后日入夜。有人来找我或有事要拿主意时就停。"],
    dance: [15, 20, "你从什刹海对岸看完了翩翩的舞，仍在岸边。她从未跟你说过学舞的往事。",
      "我回想着那几个舞步。她当初是怎么学会这支舞的，我知道多少？"],
  } as const)[name];
  const { state } = customCheckpoint({ month: 2, day, time_of_day: String(hour).padStart(2, "0") + ":00",
    location: name === "dance" ? "qianhai_shore" : "city_street",
    location_label: name === "dance" ? "什刹海对岸" : "永安客店", visibility: "offstage",
    identity_known: true, relationships: "none", opening_premise: opening });
  const notes = {
    relay: ["【待办·府门传话0】代收｜昨日掌柜答应转告春杏捎来的话，认得方公子，尚未转告。"],
    theatre: ["【已结·府门传话一】已送达｜十二日春杏已到永安客店捎话请看戏。",
      "【已结·鸣玉园场内】散场｜两人分别，未约再见。",
      "【待办·散戏再约一】已托出｜翩翩已回府想过，春杏奉命到永安客店，只转达邀约，请方公子今晚戌初到柳桥边一见（缘由留待当面谈）。她此时已到店门口。"],
    revisit: ["【已结·鸣玉园场内】散场｜十四日知宥看完全场，已回永安客店。"],
    overnight: ["【待办·约见一】已约｜2-14 08:00｜掌柜要来敲门，当面问是否续住、当场付房钱。知宥还没决定。"],
    dance: ["【已结·献舞】演完｜对岸观舞。", "【已结·舞忆一】仅玩家｜端茶间隙看舞。",
      "【已结·舞忆二】仅玩家｜房里试着下腰。", "【已结·舞忆三】仅玩家｜月下过桥。",
      "【已结·舞忆四】仅玩家｜春杏在雪地里打拍子。"],
  }[name];
  state.host = { notes, maps: [], ...(name === "revisit" && { closed_day: 14 }) };
  state.calendar!.milestones.player_first_sleep = storyMoment(2, 11, 1);
  if (name === "relay") {
    const word = "二月十四什刹海西胡同鸣玉园唱《荆轲刺秦王》，请方公子也去瞧瞧。";
    state.mansion = {
      gate_reports: [{ participant: "zhiyou", at: storyMoment(2, 11, 9), word: "方知宥", address: "永安客店" }],
      messages: [{ report_index: 0, at: storyMoment(2, 11, 12), outcome: "entrusted", word },
        { report_index: 0, at: storyMoment(2, 11, 15), outcome: "intermediary", word }],
    };
  }
  const paragraphs: string[] = [opening];
  if (name === "dance") {
    state.calendar!.milestones.pianpian_danced = state.calendar!.clock;
    // Put the actual intercut flashbacks in the player transcript, never in
    // Zhiyou's learned facts. Only the current manuscript is used.
    const dance = await storySource.readText(ruleSources.dance.path);
    const lines = dance.split('<a id="dance-15">')[1]!.split('<a id="banquet-gaze">')[0]!.split(/\r?\n/u);
    const performance = lines.slice(lines.findIndex(s => s.startsWith("> ") && s.includes("笛子吹了头一句"))).filter(s => s.startsWith("> ")).map(s => s.slice(2));
    if (!performance[0]?.includes("笛子吹了头一句") || !performance.at(-2)?.includes("水声") ||
        !performance.at(-1)?.includes("沿着台阶走了下去")) {
      throw new Error("Unexpected performance text");
    }
    paragraphs.unshift(...performance);
  }
  const campaign_id = "trial", branch_id = "main", candidate_id = "before";
  const ctx: StoryContext = StoryContextSchema.parse({
    story_version: STORY_VERSION, campaign_id, branch_id, turn_id: "now",
    generation_attempt_id: "dynamic_" + name, state_version: 1, session_revision: 1, state,
    command: { operation_id: "ask", campaign_id, branch_id, expected_state_version: 1, expected_session_revision: 1,
      ...(name === "overnight" ? { command_type: "fast_forward", payload: { until: input, minutes: 3060 } }
        : { command_type: "player_action", payload: { text: input } }) },
    history: paragraphs.map((text, seq) => ({ candidate_id, turn_id: "prior", block_id: "block_" + seq,
      seq, text, kind: "narration" })),
    history_moments: [{ candidate_id, visibility: state.visibility, clock: state.calendar!.clock, records: [{ notes }] }],
  });
  return { ctx, ids: [candidate_id], source: "checkpoint" };
}

export async function dynamicTrial(name: string) {
  if (name === "opening" || name === "question") return gateTrial(name);
  if (name === "wall") return wallTrial();
  if (/^\d+$/u.test(name)) return historical(Number(name));
  if (name === "revisit") return checkpoint(name);
  if (Object.hasOwn(probes, name)) {
    const [n, text] = probes[name as keyof typeof probes];
    const trial = await historical(n);
    const { ctx } = trial;
    if (ctx.command.command_type !== "player_action" || ctx.decision || ctx.fate) throw new Error("Not a free action");
    ctx.command.payload.text = text;
    ctx.generation_attempt_id = "probe_" + name;
    return { ...trial, source: "synthetic_question" };
  }
  return checkpoint(name as Control);
}
