import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { MansionEvent, NarrativeProposal, StoryContext, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { canFastForward } from "../../packages/engine/src/domain/fast-forward.js";
import { insideMainMansion, observedAppearance } from "../../packages/engine/src/domain/mansion.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { openingState, reduceEvent, reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { makeDecision, lockRoll } from "../../packages/engine/src/domain/rules.js";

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
  for (const text of ["门房告诉你林翩翩正在同春杏下棋。", "你看见门房和车夫正在下棋。林翩翩在旁边看棋。"]) {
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
