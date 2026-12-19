import { expect, it } from "vitest";
import type { PlayerSnapshot } from "@xueluo/contracts";
import type { HostChange, NarrativeProposal } from "@xueluo/contracts/internal";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { storyMoment } from "../../packages/engine/src/domain/story-clock.js";
import { createDevelopmentGameRuntime } from "../../packages/engine/src/index.js";
import { loadBranch, loadCandidate } from "../../packages/engine/src/runtime/projection.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

type Dispatch = NonNullable<HostChange["dispatches"]>[number];
const place = "瑞和客店";
const summary = "二月十四鸣玉园有戏，您也去瞧瞧吧";
const privateNote = "春杏受托带话出府";
const receipt = "府门回信甲";
const dispatch = (stage: Dispatch["stage"], change: HostChange = {}): HostChange => ({
  ...change, dispatches: [{ id: receipt, kind: "gate", stage,
    ...(stage === "reported" && { place }), ...(stage === "entrusted" && { summary }) }],
});
const draft = (text: string, change: HostChange, speaker?: NarrativeProposal["blocks"][number]["speaker"]) => ({
  blocks: [speaker ? { kind: "dialogue", speaker, text } : { kind: "narration", text }],
  ruling: { ...change, suggested_actions: [] },
});
const relay = draft("方公子，来人托我转告，" + summary + "。", dispatch("delivered", { facts: [summary] }), "掌柜");

// Use the regular new-game, provider parsing, validation and SQLite paths.
// Only the provider's JSON replies are synthetic. No direct writes or seeded
// legacy mansion messages can supply the dispatch or its address.
it("preserves gate reports, entrusted replies and actual delivery across restart, fork and save import", async () => {
  const db = await createSqliteSandbox();
  try {
    let sqlite = db.open();
    const secrets = memorySecrets();
    const replies: ReturnType<typeof draft>[] = [];
    const http = { async request(req: HttpRequest) {
      expect(req.url).toMatch(/^https:\/\/example\.test\//u);
      const reply = replies.shift();
      if (!reply) throw new Error("Unplanned model request");
      return { status: 200, headers: {}, text: JSON.stringify({ choices: [
        { finish_reason: "stop", message: { content: JSON.stringify(reply) } },
      ] }) };
    } };
    const open = () => createDevelopmentGameRuntime({ sqlite, secrets, storySource, http });
    let game = await open();
    await game.saveModelConfig({ provider: "openai_compatible", base_url: "https://example.test",
      model: "test", api_key: "synthetic-only" });
    const start = await game.createCampaign({});
    const cid = start.campaign_id;
    let current = (await submit(game, start, { command_type: "confirm_intro", payload: {} })).snapshot;
    async function read(snapshot: PlayerSnapshot) {
      return new SqliteRepository(sqlite).transaction(async tx => {
        const branch = await loadBranch(tx, snapshot.campaign_id, snapshot.branch_id);
        const stages: Dispatch["stage"][] = [];
        for (const id of branch.history) {
          const candidate = await loadCandidate(tx, snapshot.campaign_id, id);
          for (const event of candidate.events) {
            if (event.type === "host_recorded") stages.push(...event.change.dispatches?.map(d => d.stage) ?? []);
          }
        }
        return { state: branch.state, stages };
      });
    }
    async function act(text: string, ...drafts: ReturnType<typeof draft>[]) {
      replies.push(...drafts);
      const sent = await submit(game, current, { command_type: "player_action", payload: { text } });
      const turn = await waitTurn(game, cid, sent.turn_id!, t => t.phase === "committed" || t.phase === "failed");
      const trace = await game.getLastTurnTrace(cid);
      expect(turn.phase, JSON.stringify(trace?.repair_attempts?.map(s => s.reason))).toBe("committed");
      expect(replies).toHaveLength(0);
      current = await game.getPlayerState(cid);
      return trace;
    }
    async function publicText(s: PlayerSnapshot) {
      const history = await game.getHistory(s.campaign_id, s.branch_id);
      const turn = await game.getTurn(s.campaign_id, s.turn_id!);
      const novel = await game.exportNovelMarkdown(s.campaign_id, s.branch_id);
      const text = JSON.stringify([s, turn, history, novel]);
      expect(text).not.toContain(privateNote);
      expect(text).not.toContain(receipt);
      expect(text).not.toMatch(/dispatches|story_flags|address_clock|active_packs|episode_recaps/u);
      return text;
    }
    await act("我进城投店，次日上午到府门，报上姓名，留下瑞和客店的地址。",
      draft("门房点了点头，记下店名。", dispatch("reported", {
        minutes: 15 * 60, location: "prince_residence_doorway", location_label: "主府门前", story_flags: ["gate_settled"],
      })));
    await act("我到街上走走，午正再吃饭。", draft("街上的面摊已坐满了人。",
      dispatch("entrusted", { minutes: 3 * 60, location: "city_street", location_label: "面摊", notes: [privateNote] })));
    expect(await publicText(current)).not.toContain(summary);
    const delivery = await act("我在附近逛到午后。", draft("街边的灯笼还没点上。", dispatch("intermediary", { minutes: 120 })));
    expect(JSON.parse(delivery!.raw_user!).本轮事件核对).toContainEqual(
      expect.objectContaining({ kind: "delivery", stage: "entrusted", matter_id: receipt }));
    const waiting = current;
    const pending = await read(waiting);
    expect(pending.stages).toEqual(["reported", "entrusted", "intermediary"]);
    expect(pending.state.host?.dispatches).toEqual([{
      kind: "gate", id: receipt, stage: "intermediary", summary, place,
      since_clock: storyMoment(2, 11, 9), address_clock: storyMoment(2, 11, 9), updated_clock: storyMoment(2, 11, 14),
    }]);
    expect(await publicText(waiting)).not.toContain(summary);
    await sqlite.close();
    sqlite = db.open();
    game = await open();
    current = await game.getPlayerState(cid);
    expect(await read(current)).toEqual(pending);

    // The writer cannot publish the undelivered words or mark them known
    // by putting the private text into a proposed player fact.
    const rejected = await act("我回客店。", draft("你早就听说：" + summary + "。", { facts: [summary] }),
      draft("你跨进店堂，掌柜抬起头。", { minutes: 60, location_label: place + "大堂" }));
    expect(rejected?.repair_attempts?.some(step => step.reason.includes("Private narrative material"))).toBe(true);
    expect((await read(current)).state.facts).not.toContain(summary);
    expect(await publicText(current)).not.toContain(summary);
    const delivered = await act("我问掌柜，今日可有人找我？", relay);
    expect(JSON.parse(delivered!.raw_user!).本轮事件核对).toContainEqual(
      expect.objectContaining({ kind: "relay", stage: "intermediary", matter_id: receipt }));
    const original = current;
    const received = await read(original);
    expect(received.stages).toEqual([...pending.stages, "delivered"]);
    expect(received.state.facts).toContain(summary);
    expect(received.state.host?.dispatches).toEqual([{
      ...pending.state.host!.dispatches![0], stage: "delivered", updated_clock: storyMoment(2, 11, 15),
    }]);
    expect(await publicText(original)).toContain(summary);

    current = (await submit(game, original, { command_type: "backtrack_to_turn",
      payload: { turn_id: waiting.turn_id! } })).snapshot;
    expect(current.branch_id).not.toBe(original.branch_id);
    expect(await read(current)).toEqual(pending);
    await act("我继续往北走，不回客店。", draft("北边巷口有人支起了棚子。", { minutes: 20 }));
    const other = await read(current);
    expect(other.stages).toEqual(pending.stages);
    expect(await publicText(current)).not.toContain(summary);
    const copy = await game.importSaveArchive(await game.exportSaveArchive(cid));
    if (!copy.ok) throw new Error(copy.error.code);
    expect(copy.campaign_id).not.toBe(cid);
    const fork = await game.getPlayerState(copy.campaign_id);
    expect(await read(fork)).toEqual(other);
    expect(await publicText(fork)).not.toContain(summary);
    const restored = (await submit(game, fork, { command_type: "activate_branch",
      payload: { branch_id: original.branch_id } })).snapshot;
    expect(await read(restored)).toEqual(received);
    expect(await publicText(restored)).toContain(summary);
    expect(await read(current)).toEqual(other);
  } finally { await db.dispose(); }
});
