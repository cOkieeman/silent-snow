import { afterEach, beforeEach, expect, it } from "vitest";
import type { PlayerSnapshot } from "@xueluo/contracts";
import type { HostChange, NarrativeProposal, StoryContext, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { calendarFor, describeStoryMoment, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { loadBranch, loadCampaign } from "../../packages/engine/src/runtime/projection.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { commitDirect } from "../../packages/engine/src/runtime/transitions.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { command, memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let sandbox: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { sandbox = await createSqliteSandbox(); });
afterEach(async () => { await sandbox.dispose(); });

function seed(): WorldState {
  const start = openingState();
  const clock = storyMoment(2, 13, 22);
  return {
    ...start, intro_pending: false, gate_queue: false, location: "city_street", player_specialty: "writing",
    scene: { ...describeStoryMoment(clock), location_label: "主府外街" },
    calendar: { ...calendarFor(start), clock, milestones: { player_first_sleep: storyMoment(2, 11, 6) } },
  };
}

async function openSession(initial = seed()) {
  const sqlite = sandbox.open();
  const repo = new SqliteRepository(sqlite);
  const contexts: StoryContext[] = [];
  let draft: NarrativeProposal;
  const runtime = await createFixtureRuntime({
    sqlite, http: offlineHttp, secrets: memorySecrets(), storySource,
    narrator: { propose: async context => { contexts.push(context); return draft; } },
  }, initial);
  async function act(current: PlayerSnapshot, input: string, text: string, ruling: HostChange = {}) {
    draft = { blocks: [{ kind: "narration", text }], events: [], ruling, response_point: { type: "free_action" }, sources: [] };
    const result = await submit(runtime, current, { command_type: "player_action", payload: { text: input } });
    const turn = await waitTurn(runtime, current.campaign_id, result.turn_id!, t => t.phase === "committed" || t.phase === "failed");
    expect(turn.phase, JSON.stringify(turn.error)).toBe("committed");
    return runtime.getPlayerState(current.campaign_id);
  }
  async function state(snapshot: PlayerSnapshot) {
    return repo.transaction(async tx => (await loadBranch(tx, snapshot.campaign_id, snapshot.branch_id)).state);
  }
  async function legacy(current: PlayerSnapshot, text: string, events: WorldEvent[]) {
    const cid = current.campaign_id;
    await repo.transaction(async tx => {
      const campaign = await loadCampaign(tx, cid);
      const branch = await loadBranch(tx, cid, current.branch_id);
      const action = command(current, { command_type: "player_action", payload: { text: "我看看周围。" } });
      await commitDirect(tx, campaign, branch, action, "narration", text, events);
    });
    return runtime.getPlayerState(cid);
  }
  async function roundTrip(current: PlayerSnapshot) {
    const options = { passphrase: "mansion-roundtrip" };
    const archive = await runtime.exportSaveArchive(current.campaign_id, options);
    const imported = await runtime.importSaveArchive(archive, options);
    if (!imported.ok) throw Error(imported.error.code);
    expect(imported.campaign_id).not.toBe(current.campaign_id);
    return runtime.getPlayerState(imported.campaign_id);
  }
  return { sqlite, runtime, act, state, contexts, legacy, roundTrip };
}

const room: HostChange = { location: "prince_residence", location_label: "主府西路小院", visibility: "face_to_face", identified: true };
const leave: HostChange = { location: "city_street", location_label: "主府外街" };

it("round-trips two gate reports, a relay and a missed delivery without leaking the unseen message", async () => {
  let session = await openSession();
  const root = await session.runtime.createCampaign({});
  const first = "瑞和客店：托掌柜代转的第一封信";
  const second = "火德观：第二封交给春杏，知宥不知内容";
  const missed = "第二封没有送达";
  const delivered = "第一封已经收到";
  const gate = await session.act(root, "我向他提起住处。", "门房剔亮了灯，记下几笔。", {
    location: "prince_residence_doorway", location_label: "王府北角", notes: [first],
  });
  const again = await session.act(gate, "下回去观里寻我。", "他在另一页添上了字。", { notes: [second] });
  const wait = await session.act(again, "我再等等。", "院中灯影淡了下来。", { minutes: 120, notes: [missed] });
  const received = await session.act(wait, "我回客店。", "掌柜迎出来，说有人约你台前相见。", {
    ...leave, location_label: "瑞和客店", notes: [delivered], facts: ["有人约你台前相见"],
  });
  expect(session.contexts.at(-1)?.state.host?.notes).toEqual([first, second, missed]);
  expect((await session.state(received)).host?.notes).toEqual([first, second, missed, delivered]);
  expect((await session.state(received)).calendar?.clock).toEqual(storyMoment(2, 14, 0));
  await session.sqlite.close();
  session = await openSession();
  const loaded = await session.runtime.getPlayerState(root.campaign_id);
  const copy = await session.roundTrip(loaded);
  expect(await session.state(copy)).toEqual(await session.state(loaded));
  expect((await session.state(copy)).facts).toEqual(["有人约你台前相见"]);
  const history = await session.runtime.getHistory(copy.campaign_id, copy.branch_id);
  const turn = await session.runtime.getTurn(copy.campaign_id, copy.turn_id!);
  const novel = await session.runtime.exportNovelMarkdown(copy.campaign_id, copy.branch_id);
  for (const note of [first, second, missed, delivered]) expect(JSON.stringify([copy, history, turn, novel])).not.toContain(note);
});

it.each(["私会", "宴前意外"] as const)("records only the host's decision on a %s pursuit and keeps the fork independent", async label => {
  const session = await openSession();
  const root = await session.runtime.createCampaign({});
  const front = await session.act(root, "我进前院。", "你跨入前院。", { location: "prince_residence", location_label: "主府前院" });
  const notice = label + "追逐开始";
  const escaped = label + "追逐结束";
  const caught = label + "途中被拦";
  const chase = await session.act(front, "我回头望了一眼。", "远处的一点灯光渐渐近了。", { notes: [notice] });
  const final = await session.act(chase, "我向前走。", "灯影渐渐消失在街角。", { ...leave, notes: [escaped] });
  expect((await session.state(final)).host?.notes).toEqual([notice, escaped]);
  expect((await session.state(final)).mansion?.chase).toBeUndefined();
  const fork = await submit(session.runtime, final, { command_type: "backtrack_to_turn", payload: { turn_id: chase.turn_id! } });
  expect((await session.state(fork.snapshot)).host?.notes).toEqual([notice]);
  const other = await session.act(fork.snapshot, "我留在原地。", "一盏灯照亮了你脚下的石阶。", { notes: [caught] });
  expect(session.contexts.at(-1)?.state.host?.notes).toEqual([notice]);
  expect((await session.state(other)).host?.notes).toEqual([notice, caught]);
  const copy = await session.roundTrip(other);
  const restored = await submit(session.runtime, copy, { command_type: "activate_branch", payload: { branch_id: final.branch_id } });
  expect((await session.state(restored.snapshot)).host?.notes).toEqual([notice, escaped]);
  expect(restored.snapshot.scene_meta.location_label).toBe(leave.location_label);
  expect((await session.state(other)).host?.notes).toEqual([notice, caught]);
});

it("retains the host's selected contact and knowledge during a free-route arrival, overnight stay and return", async () => {
  let session = await openSession();
  const root = await session.runtime.createCampaign({});
  const contact = await session.act(root, "我走到窗前。", "窗纱卷起，林翩翩抬头认出了你。", {
    ...room, maps: ["map_mansion_courtyard"], notes: ["主人与她谈妥了借宿的事"],
  });
  expect(contact.stage.visibility_mode).toBe("face_to_face");
  const promise = "次日同去桥头看雪";
  const stayed = await session.act(contact, "明日同去桥头罢。", "她点点头，移开窗下那把旧椅子。", {
    memories: [{ npc: "pianpian", fact: promise, shared: true }],
  });
  const side = await session.act(stayed, "我随他去偏厅。", "檐下垂着灯。", { location_label: "西偏厅新客房" });
  expect(side.stage.visibility_mode).toBe("offstage");
  const dawn = await session.act(side, "我留在这里睡到天亮。", "天亮时，院里已有人扫雪。", { minutes: 480 });
  await session.sqlite.close();
  session = await openSession();
  const reloaded = await session.runtime.getPlayerState(dawn.campaign_id);
  expect(reloaded).toEqual(dawn);
  expect((await session.state(reloaded)).calendar?.clock).toEqual(storyMoment(2, 14, 6));
  const next = await session.act(reloaded, "我回到小院。", "林翩翩在窗前等你。", room);
  const previous = session.contexts.at(-1)!.state;
  expect(previous.knowledge.pianpian).toContain(promise);
  expect(previous.shared_knowledge).toContain(promise);
  expect(next.unlocked_map_asset_ids).toEqual(["map_mansion_courtyard"]);
  const fork = await submit(session.runtime, next, { command_type: "backtrack_to_turn", payload: { turn_id: contact.turn_id! } });
  expect((await session.state(fork.snapshot)).knowledge.pianpian).toBeUndefined();
  expect((await session.state(await session.roundTrip(fork.snapshot))).knowledge.pianpian).toBeUndefined();
});

it("records a custom patrol warning without counting obligatory lines of dialogue", async () => {
  const session = await openSession();
  const start = await session.runtime.createCampaign({});
  const signal = "已知夜巡靠近，尚未碰面";
  const now = await session.act(start, "我叩了叩窗。", "林翩翩才把窗推开一寸，廊下却传来靴声。", { ...room, notes: [signal] });
  expect((await session.state(now)).host?.notes).toEqual([signal]);
  expect((await session.state(now)).mansion).toBeUndefined();
  const quiet = await session.act(now, "我听听。", "靴声停在门外。");
  expect((await session.state(quiet)).host?.notes).toEqual([signal]);
});

it.each(["下棋", "练舞", "在院中写字"])("allows a night visit and a repeat of %s without inferring an extra visit", async activity => {
  const session = await openSession();
  const start = await session.runtime.createCampaign({});
  const text = "林翩翩正在" + activity + "。";
  const first = await session.act(start, "我去见她。", text, { ...room, notes: ["初见：" + activity] });
  const ongoing = await session.act(first, "我又看了一会。", text);
  expect((await session.state(ongoing)).host?.notes).toEqual(["初见：" + activity]);
  const street = await session.act(ongoing, "我回街上。", "你走出府门。", leave);
  const repeated = await session.act(street, "我又回来了。", text, { ...room, notes: ["再见：" + activity] });
  expect((await session.state(repeated)).host?.notes).toEqual(["初见：" + activity, "再见：" + activity]);
  expect((await session.state(repeated)).mansion?.day_visits).toBeUndefined();
});

it("does not infer a map or wall opening from the written scene, and restores the explicit unlock separately", async () => {
  const session = await openSession();
  const root = await session.runtime.createCampaign({});
  const sight = await session.act(root, "我向前走。", "你跨进前院，脚下是光滑的青砖。", {
    location: "prince_residence", location_label: "主府前院",
  });
  expect(sight.unlocked_map_asset_ids).toEqual([]);
  const doorway = await session.act(sight, "我看看墙。", "一道细缝旁的松砖落了下来。", { location_label: "东侧照壁" });
  expect((await session.state(doorway)).calendar?.wall.opened_at).toBeUndefined();
  expect(doorway.unlocked_map_asset_ids).toEqual([]);
  const known = await session.act(doorway, "我抬头看看。", "隔街的屋脊也尽收眼底。", {
    maps: ["map_mansion_perimeter"], notes: ["已看清府外周边"],
  });
  expect(known.unlocked_map_asset_ids).toEqual(["map_mansion_perimeter"]);
  const fork = await submit(session.runtime, known, { command_type: "backtrack_to_turn", payload: { turn_id: doorway.turn_id! } });
  expect(fork.snapshot.unlocked_map_asset_ids).toEqual([]);
});

it("opens a legacy encrypted wall save and can continue using only host notes", async () => {
  const session = await openSession();
  const root = await session.runtime.createCampaign({});
  const old = await session.legacy(root, "你仔细看过松砖。", [
    { type: "scene_moved", location: "courtyard_outer_wall", method: "travel", location_label: "主府西侧外墙南段" },
    { type: "wall_discovered", place: "west_wall_south" }, { type: "wall_opened" },
  ]);
  const wall = (await session.state(old)).calendar!.wall;
  expect(wall.opened_at).toBeDefined();
  const copy = await session.roundTrip(old);
  expect((await session.state(copy)).calendar?.wall).toEqual(wall);
  expect((await session.state(copy)).host).toBeUndefined();
  const next = await session.act(copy, "我随来人去。", "石阶上只余两行脚印。", {
    location: "prince_residence", location_label: "新辟便门", maps: ["map_mansion_courtyard"], notes: ["已进府"],
  });
  expect(next.unlocked_map_asset_ids).toEqual(["map_mansion_courtyard", "map_mansion_perimeter"]);
  const restored = await session.roundTrip(next);
  const state = await session.state(restored);
  expect(state.calendar?.wall).toEqual(wall);
  expect(state.host?.notes).toEqual(["已进府"]);
  expect(restored.unlocked_map_asset_ids).toEqual(next.unlocked_map_asset_ids);
});

it.each(["private_meeting", "assassination"] as const)("resumes an existing %s record without requiring the obsolete chase sequence", async kind => {
  const session = await openSession();
  const root = await session.runtime.createCampaign({});
  const old = await session.legacy(root, "院外一片喧哗。", [
    { type: "scene_moved", method: "residence_authorized", location: "prince_residence", location_label: "主府前院" },
    { type: "mansion_front_entered" }, { type: "mansion_chase_started", kind },
  ]);
  const copy = await session.roundTrip(old);
  const recorded = { kind, rounds: 0, status: "active" };
  expect((await session.state(copy)).mansion?.chase).toEqual(recorded);
  const current = await session.act(copy, "我同来人说明缘由。", "管事挥挥手，众人各自散了。", {
    ...leave, notes: ["这场误会已经说开，旧追逐结束"],
  });
  expect(session.contexts.at(-1)?.state.mansion?.chase).toEqual(recorded);
  expect(current.scene_meta.location_label).toBe("主府外街");
  expect(current.allowed_commands).toContain("fast_forward");
  const restored = await session.roundTrip(current);
  expect((await session.state(restored)).host?.notes).toContain("这场误会已经说开，旧追逐结束");
  const rewind = await submit(session.runtime, restored, { command_type: "backtrack_to_turn", payload: { turn_id: copy.turn_id! } });
  const prior = await session.state(rewind.snapshot);
  expect(prior.host).toBeUndefined();
  expect(prior.mansion?.chase).toEqual(recorded);
});
