import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import { HostChangeSchema, type HostChange, type NarrativeProposal, type StoryContext, type WorldEvent, type WorldState } from "@xueluo/contracts/internal";
import { calendarFor, describeStoryMoment, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { unlockedPlayerMaps } from "../../packages/engine/src/domain/player-maps.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { openingState, reduceEvent, reduceEvents } from "../../packages/engine/src/domain/reducer.js";

function scene(location: WorldState["location"] = "prince_residence", label = "主府前院"): WorldState {
  const base = openingState();
  const clock = storyMoment(2, 12, 14);
  return { ...base, intro_pending: false, gate_queue: false, location, scene: { ...describeStoryMoment(clock), location_label: label },
    calendar: { ...calendarFor(base), clock } };
}

function play(state: WorldState, action: string, text: string, ruling: HostChange = {}) {
  const ctx: StoryContext = {
    story_version: STORY_VERSION, campaign_id: "game", branch_id: "branch", turn_id: "turn", generation_attempt_id: "attempt",
    state_version: 0, session_revision: 0, state, history: [], command: { campaign_id: "game", branch_id: "branch", operation_id: "op",
      expected_state_version: 0, expected_session_revision: 0, command_type: "player_action", payload: { text: action } },
  };
  const proposal: NarrativeProposal = { blocks: [{ kind: "narration", text }], response_point: { type: "free_action" },
    sources: [], events: [], ruling };
  const plan = approveNarrative(ctx, proposal);
  expect(plan.proposal.blocks).toEqual(proposal.blocks);
  return reduceEvents(state, plan.events);
}

const west = scene("courtyard_outer_wall", "主府西侧外墙南段");
const hall = scene("prince_residence", "主府西偏厅");
const courtyard = { ...hall, visibility: "face_to_face", identity_known: true } as const;

it.each([
  ["砖缝", "你看见砖缝，一块松砖从墙头跌落。"],
  ["前院", "你迈过门槛的那一步，脚跟落在前院的石板上。"],
  ["下棋", "窗纸里透出两个人影。一粒棋子轻轻落下，春杏说「姑娘，这里你方才就想下了吧？」"],
  ["练舞", "翩翩从树下往廊前走，春杏替她数着拍子。走到末一步，又从头走了一遍。"],
  ["门房", "门房记下你的姓名，答应去瑞和客店回话。"],
  ["口信", "春杏托掌柜转交口信。掌柜转身就把话带到了。"],
  ["私谈", "她低声答你，廊外已经传来靴声。"],
  ["追逐", "侍卫举灯照见你，立刻追了上来。"],
])("does not manufacture a private milestone by matching the prose (%s)", (_label, text) => {
  const next = play(courtyard, "我站在原处听着。", text);
  expect(next.mansion).toBeUndefined();
  expect(next.host?.notes ?? []).toEqual([]);
  expect(next.calendar?.wall).toEqual(courtyard.calendar?.wall);
  expect(unlockedPlayerMaps(next)).toEqual([]);
});

it.each([
  ["守门人", "你站在府门外，海成站在南门内侧。"],
  ["侍女", "春杏在你眼里仍是人形。"],
  ["随从", "廊下立着个青衣侍女，眉眼寻常，正盯着廊前看。"],
  ["异象", "你想起海成变成黑熊时的模样。"],
  ["门内", "你和她停在门槛边，门外的车声听得越发清楚。"],
])("accepts the host's perspective without a second species or doorway ruling (%s)", (_label, text) => {
  const next = play(courtyard, "我望向门边。", text, { location: "prince_residence_doorway", location_label: "过厅门边", facts: [text] });
  expect(next.scene.location_label).toBe("过厅门边");
  expect(next.facts).toContain(text);
  expect(next.mansion?.doorway_side).toBeUndefined();
});

it.each(["府北照壁", "主府西墙南段", "西边小院", "门房递来的纸图"])(
  "projects the host-granted map independent of the original discovery route at %s", place => {
    const found = play(west, "我接过来看。", "几道朱线贴着纸边绕了一圈。", {
      location_label: place, maps: ["map_mansion_perimeter"], notes: ["已收下周边图纸"],
    });
    expect(unlockedPlayerMaps(found)).toEqual(["map_mansion_perimeter"]);
    expect(found.host?.notes).toEqual(["已收下周边图纸"]);
    expect(found.calendar?.wall.discovered_at).toBeNull();
    expect(unlockedPlayerMaps(play(found, "我收好。", "你将纸折起来。", { maps: ["map_mansion_perimeter"] })))
      .toEqual(["map_mansion_perimeter"]);
  });

it.each(["dice", "raw_roll", "session_revision", "player_specialty", "mansion", "active_stage", "identity_known"])(
  "does not let an unrestricted story note patch the protected %s field", key => {
    expect(HostChangeSchema.safeParse({ notes: ["前院所见"], [key]: true }).success).toBe(false);
  });

it("rejects invented map IDs even when supplied alongside a valid one", () => {
  expect(HostChangeSchema.safeParse({ maps: ["map_mansion_courtyard", "map_unknown"] }).success).toBe(false);
});

// Pre-host saves contain these typed events. They must replay without requiring the original narration.
it("replays a legacy wall opening and front courtyard as two independent unlocks", () => {
  const seen = reduceEvent(west, { type: "wall_discovered", place: "west_wall_south" });
  expect(seen.calendar?.wall.discovered_at).toEqual(west.calendar!.clock);
  expect(seen.calendar?.wall.opened_at).toBeUndefined();
  expect(unlockedPlayerMaps(seen)).toEqual(["map_mansion_perimeter"]);
  const opened = reduceEvent(seen, { type: "wall_opened" });
  expect(opened.calendar?.wall.opened_at).toEqual(west.calendar!.clock);
  const inside = reduceEvents(opened, [
    { type: "scene_moved", method: "travel", location: "prince_residence", location_label: "主府前院" },
    { type: "mansion_front_entered" },
  ]);
  expect(unlockedPlayerMaps(inside)).toEqual(["map_mansion_courtyard", "map_mansion_perimeter"]);
});

it("retains legacy ordered reports and the association between each visit and return address", () => {
  const gate = scene("prince_residence_doorway", "主府门外");
  const state = reduceEvents(gate, [
    { type: "mansion_gate_report", participant: "laolintou", word: "求见", address: "火德观" },
    { type: "mansion_gate_report", participant: "zhiyou", word: "求见", address: "瑞和客店" },
    { type: "mansion_message", outcome: "entrusted", word: "台前相见" },
    { type: "mansion_message", outcome: "intermediary", word: "台前相见" },
    { type: "mansion_gate_report", participant: "zhiyou", word: "留信", address: "桥边" },
    { type: "mansion_message", outcome: "entrusted", word: "午后来" },
    { type: "mansion_message", outcome: "missed", word: "午后来" },
    { type: "mansion_message", outcome: "delivered", word: "台前相见" },
  ]);
  expect(state.mansion!.gate_reports?.map(r => r.address)).toEqual(["火德观", "瑞和客店", "桥边"]);
  expect(state.mansion!.messages?.map(m => [m.report_index, m.outcome])).toEqual([
    [1, "entrusted"], [1, "intermediary"], [2, "entrusted"], [2, "missed"], [1, "delivered"],
  ]);
});

it.each(["chess", "dance"] as const)("retains old daytime visits, exchange order and doorway side after %s", first => {
  const second = first === "dance" ? "chess" : "dance";
  const visits = reduceEvents(courtyard, [
    { type: "mansion_day_visit", scene: first },
    { type: "scene_moved", method: "travel", location: "prince_residence_doorway", mansion_side: "outside" },
    { type: "scene_moved", method: "travel", location: "prince_residence", location_label: "小院窗边" },
    { type: "mansion_day_visit", scene: second },
    { type: "scene_contact", mode: "face_to_face", identified: true },
    { type: "mansion_private_talk", beat: "exchange", summary: "问候" },
    { type: "mansion_private_talk", beat: "exchange", summary: "答话" },
    { type: "mansion_private_talk", beat: "guard_approaches", summary: "守卫走近" },
    { type: "scene_moved", method: "travel", location: "prince_residence_doorway", mansion_side: "inside" },
  ]);
  expect(visits.mansion?.day_visits?.map(item => item.scene)).toEqual([first, second]);
  expect(visits.mansion?.private_talk?.map(item => item.summary)).toEqual(["问候", "答话", "守卫走近"]);
  expect(visits.mansion?.doorway_side).toBe("inside");
});

it.each([
  ["private_meeting", [true], "escaped"], ["private_meeting", [false, false, false], "caught"],
  ["assassination", [true, true, true], "escaped"], ["assassination", [true, false], "caught"],
] as const)("preserves the legacy pursuit record %s / %j", (kind, results, status) => {
  const events: WorldEvent[] = [{ type: "mansion_chase_started", kind }];
  for (const success of results) events.push({ type: "mansion_chase_step", via: "roll", success });
  const state = reduceEvents(hall, events);
  expect(state.mansion?.chase).toEqual({ kind, status, rounds: results.length });
});
