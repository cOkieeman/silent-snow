import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { MansionEvent, NarrativeProposal, StoryContext, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { canFastForward } from "../../packages/engine/src/domain/fast-forward.js";
import { insideMainMansion, observedAppearance } from "../../packages/engine/src/domain/mansion.js";
import { unlockedPlayerMaps } from "../../packages/engine/src/domain/player-maps.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { openingState, reduceEvent, reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { makeDecision, lockRoll } from "../../packages/engine/src/domain/rules.js";
import { missingWallDiscovery } from "../../packages/engine/src/narrative/extraction-check.js";

function scene(location: WorldState["location"] = "prince_residence", label = "主府前院", day = 12): WorldState {
  const base = openingState();
  return { ...base, intro_pending: false, gate_queue: false, location, scene: { ...base.scene, location_label: label },
    calendar: { ...calendarFor(base), clock: storyMoment(2, day, 14) } };
}
function context(state: WorldState, text: string): StoryContext {
  return { story_version: STORY_VERSION, campaign_id: "game", branch_id: "branch", turn_id: "turn", generation_attempt_id: "attempt",
    state_version: 0, session_revision: 0, state, history: [], command: { campaign_id: "game", branch_id: "branch", operation_id: "op",
      expected_state_version: 0, expected_session_revision: 0, command_type: "player_action", payload: { text } } };
}
function play(ctx: StoryContext, text: string, ...events: WorldEvent[]) {
  const proposal: NarrativeProposal = { blocks: [{ kind: "narration", text }], response_point: { type: "free_action" }, sources: [], events };
  return reduceEvents(ctx.state, approveNarrative(ctx, proposal).events);
}
const walk = (location: WorldState["location"], location_label: string): WorldEvent => ({ type: "scene_moved", method: "travel", location, location_label });
const atDoor = (mansion_side: "inside" | "outside"): WorldEvent => ({
  type: "scene_moved", method: "travel", location: "prince_residence_doorway", location_label: "府门槛", mansion_side,
});
const west = scene("courtyard_outer_wall", "主府西侧外墙南段");
const loose = "墙上有一道细裂缝，缝边的砖已经松得歪了，看着一推就会塌。";
const found = { type: "wall_discovered" } as const;

it("accounts for a completed brick removal, never an imagined or refused opening", () => {
  const state = play(context(west, "我察看西墙。"), loose, found);
  const act = "我不推门，伸手把那块松砖抽出来";
  const result = "砖出来了。墙上留下一个一砖宽的豁口。";
  expect(play(context(state, act), result).calendar?.wall.opened_at).toBeDefined();
  for (const text of ["一推就能掉。", "如果砖出来了，墙上就会留下一个一砖宽的豁口。", "你想起昨日砖出来了。", "你没能把松砖抽出来。"])
    expect(play(context(state, act), text).calendar?.wall.opened_at).toBeUndefined();
  for (const refusal of ["别踹墙", "莫掰砖", "先不抽砖"]) expect(() => play(context(state, refusal), result)).toThrow();
});

it("recognizes an observed seated game both when extracted and when omitted", () => {
  const state = scene("prince_residence", "主府西路小院");
  state.identity_known = true;
  const ctx = context(state, "我来见翩翩。");
  const prose = "穿藕色袄子的侍女正俯身去捏棋子——在你眼里，那是个青灰色的蛙妖。她对面的女子穿家常的靛青比甲，是翩翩的脸，和记忆里一样的人形。那粒棋子才轻轻搁回棋盒里。";
  const event = { type: "mansion_day_visit", scene: "chess" } as const;
  for (const events of [[], [event]]) expect(play(ctx, prose, ...events).mansion?.day_visits).toHaveLength(1);
  expect(() => play(ctx, prose.replace("是翩翩的脸", "是陌生女子的脸"), event)).toThrow();
  expect(play(ctx, "她对面坐着个十五六岁的丫头。翩翩捏着棋子，在指节上敲了两下，还没落。正房里只剩翩翩一个人坐在棋盘前。").mansion?.day_visits).toHaveLength(1);
});

it("accepts a gatekeeper repeating the actual address, not a bystander's promise", () => {
  const ctx = context(scene("prince_residence_doorway", "主府门外"), "我住在瑞和客店，请通报。");
  const proposal = draft("门房探出头。", { type: "mansion_gate_report", participant: "zhiyou", address: "瑞和客店", word: "求见" });
  proposal.blocks.push({ kind: "dialogue", speaker: "门房", text: "瑞和客店，我记住了。" });
  expect(approveNarrative(ctx, proposal).events).toContainEqual(proposal.events[0]);
  proposal.blocks[1]!.speaker = "车夫";
  expect(() => approveNarrative(ctx, proposal)).toThrow();
  const writing = "门房听完，点了点头。他从台阶边的小几上取过一本簿子，蘸了蘸笔，一边写一边念：「方知宥，扬州人，非亲非眷，自称故交。回话送瑞和客店。」写完，他把簿子合上。";
  expect(play(ctx, writing, report("瑞和客店")).mansion?.gate_reports?.[0]?.address).toBe("瑞和客店");
});

it("distinguishes the observed front-court crossing from an intention or another yard", () => {
  const room = scene("prince_residence", "主府西偏厅");
  const ctx = context(room, "我跨步走进前院，站在院子正中。");
  const arrival = "你从廊下跨出去，靴底踏上扫开一半的石地。院子正中风大些，积雪只在墙根留着一线白，你站定的地方，青石被扫帚划出一道道湿痕。";
  expect(play(ctx, arrival).mansion?.front_courtyard_seen).toBe(true);
  expect(play(ctx, "你停在廊下，遥望院子正中。").mansion?.front_courtyard_seen).toBeUndefined();
  expect(play(context(room, "我留在西偏厅。"), arrival).mansion?.front_courtyard_seen).toBeUndefined();
  expect(play(ctx, arrival.replace("院子正中", "后院正中")).mansion?.front_courtyard_seen).toBeUndefined();
});

it("recognizes the audible chess stone on the board only with the window and speaker evidence", () => {
  const ctx = context(scene("prince_residence", "主府西路小院"), "我白日专程来见翩翩。");
  const observation = "你顺着廊下走近，窗纸上印着两个人影，隔着纸都能听清里头棋子落枰的轻响。";
  const proposal = draft(observation);
  proposal.blocks.push({ kind: "dialogue", speaker: "春杏", text: "姑娘，这里你方才就想下了吧？" });
  expect(approveNarrative(ctx, proposal).events).toContainEqual({ type: "mansion_day_visit", scene: "chess" });
  expect(play(ctx, observation).mansion?.day_visits).toBeUndefined();
});

function draft(text: string, ...events: WorldEvent[]): NarrativeProposal {
  return { blocks: [{ kind: "narration", text }], response_point: { type: "free_action" }, sources: [], events };
}

it.each([
  ["昨日落的雪已经化了，你看见王府西墙南段有一道裂缝。", true],
  ["你记得昨日在西墙南段见过一道裂缝。", false],
  ["听说昨日西墙南段裂了一道缝。", false],
  ["听说昨日落的雪已经化了，你看见王府西墙南段有一道裂缝。", false],
  ["昨日门前还积着雪，你此刻亲眼看到王府西墙南段有一道裂缝。", true],
  ["昨日到了府门，你看见西墙南段有一道裂缝。", false],
  ["回忆起从前墙根的裂缝。", false],
] as const)("checks current sight consistently: %s", (text, current) => {
  const ctx = context(west, "我察看西墙。");
  expect(Boolean(missingWallDiscovery(draft(text), ctx))).toBe(current);
  if (current) expect(play(ctx, text, found).calendar?.wall.discovered_place).toBe("west_wall_south");
  else expect(() => play(ctx, text, found)).toThrow("Invalid calendar");
});

it("uses the same on-site observation for extraction and wall approval", () => {
  const ctx = context(west, "我看看墙面。");
  const sight = "你看见墙上有一道细缝。";
  expect(missingWallDiscovery(draft(sight), ctx)).toBeDefined();
  expect(play(ctx, sight, found).calendar?.wall.discovered_place).toBe("west_wall_south");
  for (const prose of ["门子道：『西墙南段的砖松动了。』", "门房说：「西墙上有一道缝。」", "门子说：“西墙有细缝。”",
    "门子道：「管事说『别碰』，西墙南段有一道缝。」", "西墙南段完好无损。对面东墙上有一道裂缝。"]) {
    expect(missingWallDiscovery(draft(prose), ctx)).toBeUndefined();
    expect(() => play(ctx, prose, found)).toThrow("Invalid calendar");
  }
});

it("does not turn a refusal plus a falling brick into the player's choice", () => {
  const known = play(context(west, "我仔细看。"), loose, found);
  for (const action of ["别踹那块砖。", "莫掰，转身走。", "别抽那块砖。", "不砸墙。", "先不推这块砖。", "我先不抽这块松砖，只摸了一下。", "我抽出松砖，别动这块砖。"]) {
    expect(() => play(context(known, action), "一块墙砖应声落地。", { type: "wall_opened" })).toThrow("player's choice");
    expect(known.calendar?.wall.opened_at).toBeUndefined();
  }
  expect(play(context(known, "我踹那块砖。"), "一块墙砖应声落地。").calendar?.wall.opened_at).toBeDefined();
  expect(play(context(known, "我不推门，伸手抽出松砖。"), "松砖应声落地。").calendar?.wall.opened_at).toBeDefined();
});

it("resolves compass directions against the relocated courtyard entity", () => {
  const state = scene("courtyard_outer_wall", "独立偏院外墙");
  state.calendar!.wall = { site: "courtyard", discovered_at: null };
  const ctx = context(state, "我察看墙根。");
  const prose = "西墙南段有一道裂缝。";
  expect(missingWallDiscovery(draft(prose), ctx)).toBeDefined();
  const discovered = play(ctx, prose, found);
  expect(discovered.calendar?.wall.discovered_place).toBe("separate_courtyard_wall");
  expect(unlockedPlayerMaps(discovered)).toEqual([]);
  expect(() => play(ctx, prose, { ...found, place: "west_wall_south" })).toThrow("Invalid calendar");
});

it("carries both threshold perspectives through a neutral doorway move", () => {
  const neutral = walk("prince_residence_doorway", "门边");
  const inside = { ...scene(), mansion: { current_talk_start: 0 } };
  const stay = play(context(inside, "我走到门边。"), "你停在门边。", neutral);
  expect(stay.mansion?.current_talk_start).toBe(0);
  expect(observedAppearance(stay, "haicheng")).toBe("black_bear");
  const outside = play(context(stay, "我出去。"), "你跨出府门。", neutral);
  expect(outside.mansion?.current_talk_start).toBeUndefined();
  const wait = play(context(outside, "我挪到门边的柱旁。"), "你仍在门边。", walk("prince_residence_doorway", "门边柱旁"));
  expect(observedAppearance(wait, "haicheng")).toBe("human");
  expect(observedAppearance(play(context(wait, "我进去。"), "你跨进府门。", neutral), "haicheng")).toBe("black_bear");
});

it("binds Han exceptions and Haicheng's species to the described person", () => {
  const ctx = context({ ...scene(), identity_known: true }, "我看着他们。");
  for (const prose of ["翩翩身旁的侍女仍是人形。", "翩翩看向太监，太监依旧是人的模样。", "海成是一只蛇妖。"]) {
    expect(() => play(ctx, prose)).toThrow("observer");
  }
  for (const prose of ["汉人侍女依旧是人形。", "海成是一头黑熊。", "海成捧着茶碗，侍女替他掀起帘子。"]) expect(() => play(ctx, prose)).not.toThrow();
});

const exchange = { type: "mansion_private_talk", beat: "exchange", summary: "答话" } as const;
const approaching = { ...exchange, beat: "guard_approaches" } as const;
const guardsBack = { type: "mansion_guards_returned" } as const;
const contact = (): WorldState => ({ ...scene("prince_residence", "主府西路小院"), visibility: "face_to_face", identity_known: true });

it("keeps the empty mansion unguarded after a summons until the actual joint return", () => {
  const state = contact();
  const night = storyMoment(2, 15, 21);
  state.calendar!.clock = night;
  state.calendar!.milestones = { pianpian_danced: night, pianpian_summons_sent: night };
  state.mansion = { current_talk_start: 0, private_talk: [0, 1].map(() => ({ beat: "exchange", summary: "问答", at: night })) };
  const ctx = context(state, "我听着。");
  for (const prose of ["护卫明日才回府。", "王爷尚未回府。", "护卫随王爷明日才回府。", "若护卫随王爷回府，便会换岗。"]) expect(() => play(ctx, prose, guardsBack)).toThrow("Invalid calendar");
  expect(() => play(ctx, "廊外守卫的靴声渐近。", approaching)).toThrow("Invalid calendar");
  expect(play(ctx, "护卫随王爷进府当差。", guardsBack).mansion?.guards_returned_at).toEqual(night);
});

it("treats an unannounced night knock as an anonymous question, not a visit or exchange", () => {
  const state = contact();
  state.visibility = "behind_wall";
  state.calendar!.clock = storyMoment(2, 12, 23);
  const ctx = context(state, "我叩门。");
  const prose = "屋里的人问：「谁？」";
  expect(play(ctx, prose).mansion?.day_visits).toBeUndefined();
  expect(() => play(ctx, prose, exchange)).toThrow("Invalid calendar");
  expect(() => play(ctx, prose, { type: "mansion_day_visit", scene: "chess" })).toThrow("Invalid calendar");
  expect(() => play(ctx, "她问：「知宥，是你吗？」")).toThrow("night visitor");
});

const gate = () => scene("prince_residence_doorway", "主府门外");
const report = (address: string): MansionEvent => ({ type: "mansion_gate_report", participant: "zhiyou", address, word: "求见" });
it("requires an address disclosed in this audience and rejects a refused report", () => {
  const ctx = context(gate(), "我只报姓名。");
  ctx.history.push({ kind: "player_action", text: "我去火德观买香。", seq: 1, block_id: "old", turn_id: "old", candidate_id: "old" });
  expect(() => play(ctx, "门房记下你的姓名。", report("火德观"))).toThrow("Invalid calendar");
  expect(() => play(context(gate(), "我去火德观买香。"), "门房记下你的姓名。", report("火德观"))).toThrow("Invalid calendar");
  expect(() => play(ctx, "门房撵走老林头，今日不再替他通报。", { type: "mansion_gate_report", participant: "laolintou", word: "求见" })).toThrow("Invalid calendar");
});

it("keeps a relayed message pending through a poster and separates two dispatches", () => {
  const send = (state: WorldState, address: string, word: string) => {
    const named = play(context(state, `请去${address}回话。`), "门房应下，替你捎话。", report(address));
    return play(context(named, "我听着。"), "管事托春杏去一趟。", { type: "mansion_message", outcome: "entrusted", word });
  };
  const first = send(gate(), "瑞和客店", "台前相见");
  const relay = play(context(first, "我托掌柜代收。"), "春杏托掌柜转交口信。", { type: "mansion_message", outcome: "intermediary", word: "台前相见" });
  const receipt = { type: "mansion_message", outcome: "delivered", word: "台前相见" } as const;
  expect(() => play(context(relay, "我看告示。"), "墙上贴着鸣玉园告示。", receipt)).toThrow("Invalid calendar");
  expect(relay.mansion?.messages?.at(-1)?.outcome).toBe("intermediary");
  const second = send(relay, "火德观", "桥边碰面");
  const ctx = context(second, "我问掌柜。");
  const prose = "掌柜当面向你转达口信。";
  expect(() => play(ctx, prose, { ...receipt, word: "桥边碰面" })).toThrow("Invalid calendar");
  expect(play(ctx, prose, receipt).mansion?.messages?.at(-1)).toMatchObject({ report_index: 0, word: "台前相见" });
});

it("pairs the messenger's first-person commission and direct quotation only at the disclosed address", () => {
  const atGate = play(context(gate(), "请去瑞和客店回话。"), "门房应下，替你捎话。", report("瑞和客店"));
  const state = { ...atGate, location: "city_street" as const, scene: { ...atGate.scene, location_label: "瑞和客店大堂" } };
  const ctx = context(state, "我在客店听她捎的原话。");
  const intro = "方公子，我叫春杏，在林侧福晋跟前伺候。她听说您来了，叫我来给您捎句话。";
  const word = "我们侧福晋说，二月十四鸣玉园有一出《荆轲刺秦王》。";
  for (const explicit of [false, true]) {
    const proposal = draft("丫鬟走近了，端端正正福了一礼。");
    proposal.blocks.push({ kind: "dialogue", speaker: "春杏", text: intro }, { kind: "dialogue", speaker: "春杏", text: explicit ? word : `「${word}」` });
    if (explicit) proposal.events.push({ type: "mansion_message", outcome: "delivered", word });
    expect(reduceEvents(state, approveNarrative(ctx, proposal).events).mansion?.messages?.map(item => [item.outcome, item.report_index, item.word])).toEqual([["entrusted", 0, word], ["delivered", 0, word]]);
    const wrong = context({ ...state, scene: { ...state.scene, location_label: "火德观" } }, "我听她说。");
    if (explicit) expect(() => approveNarrative(wrong, proposal)).toThrow();
    else expect(approveNarrative(wrong, proposal).events.some(event => event.type === "mansion_message")).toBe(false);
  }
});

it("distinguishes protecting a teacup from a witnessed attack on the prince", () => {
  const ctx = context(scene(), "我看看海成。");
  const start = { type: "mansion_chase_started", kind: "assassination" } as const;
  expect(() => play(ctx, "海成护住茶碗，护卫喝住了你。", start)).toThrow("Invalid calendar");
  expect(play(context(scene(), "我挥刀刺向多铎。"), "你一刀刺向多铎，护卫喝住了你。", start).mansion?.chase?.kind).toBe("assassination");
});

it("requires an effective obstacle solution, not elapsed time, in either chase", () => {
  for (const kind of ["private_meeting", "assassination"] as const) {
    const ctx = context(pursuit(kind), "我推倒货架。");
    expect(() => play(ctx, "过了一更。", plan)).toThrow("Invalid calendar");
    expect(play(ctx, "门里追上来的那个狼妖收不住脚，一头撞进翻倒的架子。声音隔着倒架和门洞，已经追不上你的脚步。", plan).mansion?.chase?.rounds).toBe(1);
    expect(play(ctx, "货架拦住追兵。", plan).mansion?.chase).toMatchObject({ rounds: 1, status: kind === "private_meeting" ? "escaped" : "active" });
  }
});

it("counts the pair's exchanges and a guard's approach, not bystanders or the player's steps", () => {
  const ctx = context(contact(), "我低声问她。");
  const other = draft("春杏对门房交代。", exchange);
  other.blocks.push({ kind: "dialogue", text: "你去回话。", speaker: "春杏" });
  expect(() => approveNarrative(ctx, other)).toThrow("Invalid calendar");
  const talking = play(context(play(ctx, "翩翩低声答你。", exchange), "我又问她。"), "她低声答了你。", exchange);
  expect(talking.mansion?.private_talk).toHaveLength(2);
  expect(() => play(context(talking, "我停步。"), "你的脚步停了。", approaching)).toThrow("Invalid calendar");
  expect(play(context(talking, "我听着。"), "廊外守卫的靴声渐近。", approaching).mansion?.private_talk?.at(-1)?.beat).toBe("guard_approaches");
});

it("uses the observer's present side on every entry and after a night in a different room", () => {
  let now = reduceEvent(west, atDoor("inside"));
  for (const step of [walk("prince_residence", "后寝北屋"), { type: "story_time_advanced", minutes: 1000 } as const,
    walk("prince_residence_grooming", "主府梳妆处")]) {
    now = reduceEvent(now, step);
    expect(observedAppearance(now, "household")).toBe("beast");
    expect(observedAppearance(now, "haicheng")).toBe("black_bear");
    for (const han of ["pianpian", "laolintou", "known_han"] as const) expect(observedAppearance(now, han)).toBe("human");
  }
  now = reduceEvent(now, atDoor("outside"));
  expect(insideMainMansion(now)).toBe(false);
  expect(observedAppearance(now, "haicheng")).toBe("human");
  now = reduceEvent(now, atDoor("inside"));
  expect(observedAppearance(now, "haicheng")).toBe("black_bear");
  for (const stop of [scene("city_street", "什刹海夜宴"), scene("courtyard", "另址独立偏院")]) {
    expect(observedAppearance(stop, "household")).toBe("human");
  }
  expect(() => play(context(now, "我看过去。"), "老林头化作黑熊。")).toThrow("observer");
  expect(() => play(context(west, "我看过去。"), "海成变成黑熊。")).toThrow("observer");
  expect(() => play(context(west, "我看过去。"), "你想起海成变成黑熊的模样。")).not.toThrow();
  const doorway = { type: "scene_moved", method: "travel", location: "prince_residence_doorway", location_label: "主府门槛边" } as const;
  const outside = play(context(west, "我在门外看看。"), "你站在府门外，海成站在南门内侧。", doorway);
  expect(outside.mansion!.doorway_side).toBe("outside");
  expect(observedAppearance(outside, "haicheng")).toBe("human");
  const inside = play(context(outside, "我跨过门槛。"), "你站在府门内侧，海成刚往门外走。", doorway);
  expect(inside.mansion!.doorway_side).toBe("inside");
  expect(observedAppearance(inside, "haicheng")).toBe("black_bear");
  expect(() => play(context(west, "我在门外看看。"), "你站在府门外，海成站在南门内侧。",
    { ...doorway, mansion_side: "inside" })).toThrow("Invalid calendar");
});

it("applies the observer's mansion perspective to Chunxing and an unnamed attendant across room changes", () => {
  const hall = scene("prince_residence", "主府西偏厅");
  const garden = walk("prince_residence", "主府西路小院");
  const observed = "廊下立着个青衣侍女，手里捏着一截细竹。她在你眼里仍是人的模样，眉眼寻常，正盯着廊前看。";
  expect(() => play(context(hall, "我走进小院。"), observed, garden)).toThrow("observer");
  expect(() => play(context(hall, "我看看春杏。"), "春杏在你眼里仍是人形。")).toThrow("observer");
  for (const allowed of ["春杏手里握着细竹计拍。", "廊下站着个蛇妖侍女，她手上仍握着那根细竹。",
    "你想起在街上见春杏时，她仍是人的模样。", "这名汉人侍女在你眼里仍是人形。",
    "老林头在你眼里仍是人形。", "侍女在旁边替她计拍。林翩翩在你眼里仍是人的模样。"]) {
    expect(() => play(context(hall, "我看看院中人。"), allowed, garden)).not.toThrow();
  }
  expect(() => play(context(west, "我留在府外。"), observed)).not.toThrow();
  expect(() => play(context(hall, "我到府外看看。"), "你走出府门。春杏在你眼里又是人的模样。",
    walk("city_street", "主府门外街道"))).not.toThrow();
  expect(() => play(context(west, "我进府。"), "你跨进府门。" + observed, garden)).toThrow("observer");
});

it("rejects a falsely reported daytime scene when only hearsay or someone else's game was established", () => {
  const ctx = context(scene("prince_residence", "主府西路小院"), "我专程来见翩翩。");
  const event = { type: "mansion_day_visit", scene: "chess" } as const;
  for (const text of ["案上搁着一只蒙尘的棋盘。", "门房告诉你林翩翩正在同春杏下棋。", "你看见门房和车夫正在下棋。林翩翩在旁边看棋。"]) {
    expect(() => play(ctx, text, event)).toThrow("Invalid calendar");
  }
});

it("records the actual GLM courtyard rehearsal from Pianpian's repeated sequence and the bamboo keeping time", () => {
  const prose = "翩翩穿着家常的藕色袄裙，正从树下往廊前走，一步一步，脚下的分寸极稳。廊柱边立着个青衣的侍女，你看见的是一条竖起半截身子的青蛇，两臂间夹着一截细竹，随着她的步子轻轻敲在柱上。走到末一步，竹声停了。翩翩站在廊前，正要再从头走一遍。";
  const ctx = context(scene("prince_residence", "主府西路小院"), "我专程来见林翩翩。");
  expect(play(ctx, prose).mansion?.day_visits?.[0]?.scene).toBe("dance");
  for (const ordinary of ["翩翩从树下往廊前走。春杏用竹竿敲了敲门。",
    "翩翩站在廊前。春杏敲着细竹，叫人进屋。", "院中两个孩子从树下往廊前走，一遍又一遍，春杏随着他们的步子敲竹。"]) {
    expect(play(ctx, ordinary).mansion?.day_visits).toBeUndefined();
  }
});

it("attributes a first sight immediately, including looking then leaving, and only opens on a later chosen physical act", () => {
  const sight = play(context(west, "我在墙边看看，随后回客店。"), loose + "你转回街上。", found, walk("city_street", "城内客店"));
  expect(sight.calendar!.wall).toEqual({ site: "main_residence", discovered_place: "west_wall_south", discovered_at: west.calendar!.clock });
  const back = reduceEvent(sight, walk("courtyard_outer_wall", west.scene.location_label));
  const push = { type: "wall_opened" } as const;
  expect(() => play(context(back, "我只看一眼。"), "砖应声落地。", push)).toThrow("player's choice");
  expect(() => play(context(back, "我推开松砖。"), loose, push)).toThrow("Invalid calendar");
  expect(play(context(back, "我推开松砖。"), "墙砖应声落地，露出缺口。", push).calendar!.wall.opened_at).toEqual(west.calendar!.clock);
  expect(play(context(back, "我推开松砖。"), "墙砖应声落地，露出缺口。").calendar!.wall.opened_at).toEqual(west.calendar!.clock);
  expect(() => play(context(back, "如果已经能通过，我就钻进去。"), "你推开松砖，露出缺口。")).toThrow("player's choice");
  expect(() => play(context(sight, "我推开松砖。"), "墙砖应声落地，露出缺口。", push)).toThrow("Invalid calendar");
  const street = scene("city_street", "东城马市");
  expect(() => play(context(street, "我绕市场走。"), loose, found)).toThrow("Invalid calendar");
  expect(() => play(context(west, "我听闲谈。"), "听说墙上有道裂缝。", found)).toThrow("Invalid calendar");
  for (const wrongSide of ["主府北侧外墙", "主府西墙北段", "王府东侧外墙"]) {
    expect(() => play(context(scene("courtyard_outer_wall", wrongSide), "我查看墙身。"), loose, found)).toThrow("Invalid calendar");
    expect(() => play(context(west, "我查看墙身。"), "你在" + wrongSide + "看见一道裂缝。", found)).toThrow("Invalid calendar");
  }
  expect(play(context(scene("city_street", "主府西墙南段的夹巷"), "我看墙边。"), loose, found)
    .calendar!.wall.discovered_place).toBe("west_wall_south");
});

it("keeps an opened crack distinct from front courtyard arrival and from visits to the rear quarters", () => {
  const opened = play(context(west, "我推开松砖。"), loose + "你推开松砖，留下缺口。", found);
  expect(opened.calendar!.wall.opened_at).toBeDefined();
  for (const destination of [walk("prince_residence_grooming", "梳妆处"), walk("prince_residence", "后寝东厢"),
    { type: "scene_moved", location: "prince_residence", method: "residence_disguise", location_label: "西偏厅" } as const]) {
    const inRoom = play(context(opened, "我寻到这间屋子。"), "你到了屋门旁。", destination);
    expect(inRoom.mansion?.front_courtyard_seen).toBeUndefined();
    expect(() => play(context(inRoom, "我遥望南边。"), "你向南远望前院。", { type: "mansion_front_entered" })).toThrow("Invalid calendar");
  }
  const front = play(context(west, "我跟着门房进前院。"), "你跨进前院。", walk("prince_residence", "王府前院"));
  expect(front.mansion?.front_courtyard_seen).toBe(true);
});

it.each(["dance", "chess"] as const)("allows either first daytime visit, requires a new visit for the other scene (%s)", first => {
  const start = scene("prince_residence", "树下的小院");
  const description = { dance: "你看见她在树下练舞。", chess: "窗里传来棋子落下的响声。" };
  const other = first === "dance" ? "chess" : "dance";
  const visit = (scene: "dance" | "chess"): MansionEvent => ({ type: "mansion_day_visit", scene });
  const once = play(context(start, "我专程来见她。"), description[first], visit(first));
  expect(() => play(context(once, "我继续看看。"), description[other], visit(other))).toThrow("Invalid calendar");
  const back = reduceEvents(once, [atDoor("outside"), walk("prince_residence", "小院窗边")]);
  expect(() => play(context(back, "我来看看她。"), description[first], visit(first))).toThrow("Invalid calendar");
  const repeated = first === "dance" ? "你亲眼看见林翩翩正在练舞。" : "你亲眼看见林翩翩正在下棋。";
  expect(() => play(context(back, "我再来拜访林翩翩。"), repeated)).toThrow("second ordinary visit");
  expect(play(context(back, "我又来了。"), description[other], visit(other)).mansion!.day_visits!.map(item => item.scene)).toEqual([first, other]);
  expect(() => play(context(scene("prince_residence", "小院", 15), "我来访。"), description[first], visit(first))).toThrow("Invalid calendar");
});

it("requires genuine exchanges before a guard approaches and an actual return in the unguarded mansion", () => {
  let now: WorldState = { ...scene("prince_residence", "主府小院", 15), visibility: "face_to_face", identity_known: true };
  now.calendar!.milestones.pianpian_danced = storyMoment(2, 15, 18);
  now.calendar!.clock = storyMoment(2, 15, 21);
  const exchange = { type: "mansion_private_talk", beat: "exchange", summary: "问清归程" } as const;
  const guard = { ...exchange, beat: "guard_approaches", summary: "脚步近了" } as const;
  const talk = (state: WorldState, ...events: WorldEvent[]) => play(context(state, "我同她说了两句。"), "她低声问起了路上的人，门外传来脚步。", ...events);
  expect(() => talk(now, guard)).toThrow("Invalid calendar");
  expect(() => talk(now, exchange, exchange)).toThrow("Invalid calendar");
  now = talk(talk(now, exchange), exchange);
  expect(() => talk(now, guard)).toThrow("Invalid calendar");
  now = play(context(now, "我看看门边。"), "王爷和护卫回了府。", { type: "mansion_guards_returned" });
  expect(talk(now, guard).mansion!.private_talk?.map(b => b.beat)).toEqual(["exchange", "exchange", "guard_approaches"]);
});

it("links each dispatch to an address actually given at the gate, preserving failed and relay deliveries", () => {
  const gate = scene("prince_residence_doorway", "主府门外");
  const names = play(context(gate, "我在旁听。"), "老林头报了火德观，门房应下，替他捎话。",
    { type: "mansion_gate_report", participant: "laolintou", word: "问候", address: "火德观" });
  const report = { type: "mansion_gate_report", participant: "zhiyou", word: "求见", address: "瑞和客店" } as const;
  const word = "先前提过的客人已经到了";
  const message = (outcome: "entrusted" | "missed" | "intermediary" | "delivered"): MansionEvent => ({ type: "mansion_message", outcome, word });
  expect(() => play(context(names, "报我的姓名。"), "门房应下，替你捎话。", report)).toThrow("Invalid calendar");
  const reported = play(context(names, "请去瑞和客店回话。"), "门房接下去处，答应替你捎话。", report);
  expect(() => play(context(reported, "我等待。"), "她带来口信。", message("delivered"))).toThrow("Invalid calendar");
  const pending = play(context(reported, "我在门口看看。"), "管事托春杏去一趟。", message("entrusted"));
  expect(() => play(context(pending, "我等待。"), "她向你捎来口信。", message("delivered"))).toThrow("Invalid calendar");
  const missed = play(context(pending, "我稍候。"), "春杏在客店扑空。", message("missed"));
  expect(missed.mansion!.messages!.at(-1)).toMatchObject({ outcome: "missed", report_index: 1 });
  const relay = play(context(pending, "我此前托掌柜代收。"), "春杏托掌柜转交口信。", message("intermediary"));
  const received = play(context(relay, "我问掌柜。"), "掌柜捎来一句话。", message("delivered"));
  expect(received.mansion!.messages!.at(-1)).toMatchObject({ outcome: "delivered", report_index: 1, word });
});

function pursuit(kind: "assassination" | "private_meeting") {
  const text = kind === "assassination" ? "刀刺向王爷，海成护住主家，守卫呼喝着追来。" : "守卫撞见了你，喝问着追来。";
  return play(context(scene(), "我回应眼前的事。"), text, { type: "mansion_chase_started", kind });
}
function roll(state: WorldState, success: boolean, ...steps: WorldEvent[]) {
  const ctx = context(state, "我继续跑。");
  ctx.decision = lockRoll(makeDecision("obstacle", ctx.turn_id, { kind: "ordinary", difficulty_dc: 10, specialty_key: null,
    action_summary: "跑过正在合拢的门", success_stakes: "甩开追守", failure_stakes: "追守逼近" }, null), success ? 15 : 3);
  return play(ctx, success ? "你越过阻拦。" : "追兵逼得更近。", ...steps);
}
const plan = { type: "mansion_chase_step", via: "plan", success: true } as const;
const planWorks = "你推倒竹架，守卫被竹架挡住。";
const pushRack = (state: WorldState) => play(context(state, "我推倒竹架挡住守卫。"), planWorks, plan);
it("starts private pursuit at zero, escapes on any one success, and captures only after three failed attempts", () => {
  const chase = pursuit("private_meeting");
  expect(canFastForward(chase)).toBe(false);
  expect(chase.mansion?.chase).toMatchObject({ rounds: 0, status: "active" });
  const missed = roll(roll(chase, false), false);
  expect(missed.mansion?.chase).toMatchObject({ rounds: 2, status: "active" });
  expect(roll(missed, false).mansion!.chase).toMatchObject({ rounds: 3, status: "caught" });
  expect(pushRack(missed).mansion!.chase).toMatchObject({ rounds: 3, status: "escaped" });
  expect(roll(chase, true).mansion!.chase).toMatchObject({ rounds: 1, status: "escaped" });
});
it("resolves assassination pursuit one obstacle at a time using the player's plan or locked dice", () => {
  const chase = pursuit("assassination");
  const two = roll(pushRack(chase), true);
  expect(two.mansion?.chase).toMatchObject({ rounds: 2, status: "active" });
  expect(roll(two, false).mansion!.chase).toMatchObject({ rounds: 3, status: "caught" });
  expect(pushRack(two).mansion!.chase).toMatchObject({ rounds: 3, status: "escaped" });
  expect(roll(chase, false).mansion!.chase).toMatchObject({ rounds: 1, status: "caught" });
});
it("rejects fabricated pursuit outcomes, duplicate steps, intent alone, or resolving an obstacle through background narration", () => {
  const chase = pursuit("private_meeting");
  const fake = { type: "mansion_chase_step", via: "roll", success: true } as const;
  expect(() => play(context(chase, "我跑。"), "你越过阻拦。", fake)).toThrow("Invalid calendar");
  expect(() => roll(chase, false, fake)).toThrow("Invalid calendar");
  expect(() => play(context(chase, "我继续跑。"), planWorks, plan)).toThrow("Invalid calendar");
  expect(() => play(context(chase, "我推倒竹架。"), "竹架没动。", plan)).toThrow("Invalid calendar");
  expect(() => play(context(chase, "我推倒竹架挡住去路。"), planWorks, plan, plan)).toThrow("Invalid calendar");
  expect(() => play(context(chase, "我往外走。"), "你踏出府门。", atDoor("outside"))).toThrow("Invalid calendar");
  expect(() => play(context(scene(), "我想去找多铎。"), "你想要等他出现再行刺。", { type: "mansion_chase_started", kind: "assassination" })).toThrow("Invalid calendar");
  const ctx = context(chase, "");
  ctx.command = { ...ctx.command, command_type: "continue_narration", payload: {} };
  expect(() => play(ctx, planWorks, plan)).toThrow("Invalid calendar");
});
