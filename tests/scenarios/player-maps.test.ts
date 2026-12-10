import { expect, it } from "vitest";
import type { NarrativeProposal } from "@xueluo/contracts/internal";
import type { PlayerSnapshot } from "@xueluo/contracts";
import { createGameRuntime } from "@xueluo/engine";
import { openingState, reduceEvent } from "../../packages/engine/src/domain/reducer.js";
import { calendarFor } from "../../packages/engine/src/domain/calendar.js";
import { unlockedPlayerMaps } from "../../packages/engine/src/domain/player-maps.js";
import { createFixedNarrator } from "../../packages/engine/src/narrative/index.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

it("projects only maps witnessed on the active route, including after a fork and archive restore", async () => {
  const sandbox = await createSqliteSandbox();
  try {
    const wall = reduceEvent({ ...openingState(), intro_pending: false }, {
      type: "scene_moved", method: "city_admitted", location: "city_street", location_label: "豫王府西侧外墙南段",
    });
    const responses: NarrativeProposal[] = [
      { blocks: [{ kind: "narration", text: "你在墙外停步，脚下的土路通向南边。" }], events: [],
        sources: [], response_point: { type: "free_action" } },
      { blocks: [{ kind: "narration", text: "你绕到西侧外墙南段，看见两块砖之间有一道裂缝。" }],
        events: [{ type: "wall_discovered", place: "west_wall_south" }], sources: [], response_point: { type: "free_action" } },
      { blocks: [{ kind: "narration", text: "门房点了头，你跨进府门，站在前院。" }],
        events: [{ type: "scene_moved", method: "residence_authorized", location: "prince_residence", location_label: "豫王府前院" }],
        sources: [], response_point: { type: "free_action" } },
    ];
    const options = { sqlite: sandbox.open(), storySource, http: offlineHttp, secrets: memorySecrets() };
    const rt = await createFixtureRuntime({ ...options, narrator: createFixedNarrator(() => {
      const response = responses.shift();
      if (!response) throw new Error("Unexpected narration");
      return response;
    }) }, wall);
    const initial = await rt.createCampaign({});
    const cid = initial.campaign_id;
    async function act(snap: PlayerSnapshot, text: string) {
      const { turn_id } = await submit(rt, snap, { command_type: "player_action", payload: { text } });
      const turn = await waitTurn(rt, cid, turn_id!, t => t.phase === "committed" || t.phase === "failed");
      expect(turn.error).toBeNull();
      return rt.getPlayerState(cid);
    }
    const before = await act(initial, "我在墙外站一会。");
    expect(before.unlocked_map_asset_ids).toEqual([]);
    const found = await act(before, "我绕到王府西侧外墙南段，看看砖缝。");
    expect(found.unlocked_map_asset_ids).toEqual(["map_mansion_perimeter"]);
    const inside = await act(found, "我回到正门，依门房的招呼跨进前院。");
    const both = ["map_mansion_courtyard", "map_mansion_perimeter"];
    expect(inside.unlocked_map_asset_ids).toEqual(both);
    const fork = await submit(rt, inside, { command_type: "backtrack_to_turn", payload: { turn_id: before.turn_id! } });
    expect(fork.snapshot.unlocked_map_asset_ids).toEqual([]);
    const archive = await rt.exportSaveArchive(cid, { passphrase: "map-roundtrip" });
    const reopened = await createGameRuntime({ ...options, sqlite: sandbox.open() });
    const imported = await reopened.importSaveArchive(archive, { passphrase: "map-roundtrip" });
    if (!imported.ok) throw new Error(imported.error.code);
    const restored = await reopened.getPlayerState(imported.campaign_id);
    expect(restored.unlocked_map_asset_ids).toEqual([]);
    const original = await submit(reopened, restored, { command_type: "activate_branch", payload: { branch_id: inside.branch_id } });
    expect(original.snapshot.unlocked_map_asset_ids).toEqual(both);
  } finally { await sandbox.dispose(); }
});

it("does not reveal a main-residence map for a crack discovered in the separate courtyard", () => {
  const state = openingState();
  const calendar = calendarFor(state);
  expect(unlockedPlayerMaps({ ...state, calendar: { ...calendar, wall: {
    site: "courtyard", discovered_at: calendar.clock,
  } } })).toEqual([]);
});
