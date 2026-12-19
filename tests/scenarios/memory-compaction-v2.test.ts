import { expect, it } from "vitest";
import type { PlayerSnapshot } from "@xueluo/contracts";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { createGameRuntime } from "@xueluo/engine";
import { loadBranch, loadCandidate, loadTurn } from "../../packages/engine/src/runtime/projection.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { expectPromptRepair, memorySecrets, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const anchor = "这枚桃叶书签，你替我收着。";
const shared = "隔着墙，翩翩托知宥保管桃叶书签。";
const reflection = "【二月初十】她肯把珍藏的书签交给知宥，已相信他会好生保管，仍怕他追问来历。";
const privateNote = "春杏正在替她另寻一枚银簪";
const undelivered = "明日辰初到南巷找裱画师傅";
const aside = "这句场外答复不可成为往事。";
const draft = (text: string, minutes = 1) => ({
  blocks: [{ kind: "narration", text }], ruling: { minutes, suggested_actions: [] },
});

// Use the shipped narrator, including both provider requests and domain approval.
// The only substitute is the HTTP transport. Inspect the saved parent, preview
// and adopted candidate without modifying a snapshot or injecting any events.
it("commits one recap only with the resolved die, replays its save and isolates an earlier fork", async () => {
  const db = await createSqliteSandbox();
  try {
    let sqlite = db.open();
    const secrets = memorySecrets();
    const drafts: unknown[] = [];
    const requests: string[] = [];
    const extractions: { system: string; user: string }[] = [];
    const summaries = [
      { shared, anchors: [anchor], pianpian_reflection: "【二月初十】她虽将书签托付给他，仍拿不准他能否珍惜。" },
      { shared, anchors: [anchor], pianpian_reflection: reflection },
      { shared: "这条无效的摘要必须整张丢弃。", anchors: ["她从没说过这句话。"], pianpian_reflection: "我喜欢你" },
    ];
    const http = { async request(req: HttpRequest) {
      const { messages } = JSON.parse(req.body!) as { messages: { role: string; content: string }[] };
      const system = messages.find(m => m.role === "system")!.content;
      const user = messages.find(m => m.role === "user")!.content;
      let reply: unknown;
      if (system.startsWith("【分日整理】")) {
        extractions.push({ system, user });
        reply = summaries.shift();
      } else {
        requests.push(user);
        reply = drafts.shift();
        if (!reply) throw new Error("Unplanned model request");
      }
      return { status: 200, headers: {}, text: JSON.stringify({ choices: [
        { finish_reason: "stop", message: { content: JSON.stringify(reply) } },
      ] }) };
    } };
    const open = () => createGameRuntime({ sqlite, secrets, storySource, http });
    let game = await open();
    await game.saveModelConfig({ provider: "openai_compatible", base_url: "https://example.test",
      model: "test", api_key: "synthetic-only" });
    const start = await game.createCampaign({});
    let current = (await submit(game, start, { command_type: "confirm_intro", payload: {} })).snapshot;
    const readBranch = (snapshot: PlayerSnapshot) => new SqliteRepository(sqlite)
      .transaction(tx => loadBranch(tx, snapshot.campaign_id, snapshot.branch_id));
    async function finish(turnId: string, phase: "committed" | "needs_character_setup" = "committed") {
      const cid = current.campaign_id;
      const turn = await waitTurn(game, cid, turnId, t => t.phase === phase || t.phase === "failed");
      expect(turn.phase, JSON.stringify(turn.error)).toBe(phase);
      expect(drafts).toHaveLength(0);
      current = await game.getPlayerState(cid);
      return turn;
    }
    async function act(text: string, reply: unknown, phase?: "needs_character_setup") {
      drafts.push(reply);
      const sent = await submit(game, current, { command_type: "player_action", payload: { text } });
      return finish(sent.turn_id!, phase);
    }
    await act("我走到后墙，接住从缝里递来的桃叶。", {
      blocks: [{ kind: "dialogue", speaker: "pianpian", text: anchor }],
      ruling: { minutes: 5, location: "observation_ward", location_label: "后墙边",
        visibility: "behind_wall", identified: true, story_flags: ["gate_settled"],
        memories: [{ npc: "pianpian", fact: shared, shared: true }], notes: [privateNote],
        dispatches: [{ id: "口信甲", kind: "gate", stage: "intermediary", place: "客店", summary: undelivered }],
        suggested_actions: [] },
    });
    drafts.push({ blocks: [{ kind: "ooc_answer", text: aside }] });
    const ooc = await submit(game, current, { command_type: "ooc_question", payload: { text: "这是什么时辰？" } });
    await finish(ooc.turn_id!);
    let early = current;
    for (let i = 2; i <= 24; i++) {
      await act("我又抄下一行诗。", draft("第" + i + "行墨迹渐干。"));
      if (i === 6) early = current;
    }
    expect(extractions).toHaveLength(0);
    const before = await readBranch(current);
    expect(before.state.host?.episode_recaps).toBeUndefined();
    expect(before.state.reflection).toEqual([]);

    const preview = await act("我试着补齐缺了半句的诗。", {
      blocks: [{ kind: "narration", text: "最后半行空在那里，笔尖悬着。" }],
      ruling: { decision: { kind: "ordinary", action_summary: "补齐残句", difficulty_dc: 12, specialty_key: "writing",
        success_stakes: "补全缺字。", failure_stakes: "仍缺半句。" } },
    }, "needs_character_setup");
    const previewId = current.turn_id!;
    expect(preview.candidates).toEqual([]);
    expect(extractions).toHaveLength(1);
    const cid = current.campaign_id;
    await new SqliteRepository(sqlite).transaction(async tx => {
      const turn = await loadTurn(tx, cid, previewId);
      const row = await loadCandidate(tx, cid, turn.preview_id!);
      expect(row).toMatchObject({ kind: "decision_preview", events: [], result_state: null, ever_adopted: false });
    });
    expect((await readBranch(current)).state).toEqual(before.state);
    const selected = await submit(game, current, { command_type: "select_specialty", payload: { specialty_key: "writing" } });
    const decision_id = selected.snapshot.pending_decision!.decision_id;
    const count = requests.length;
    drafts.push(draft("纸上还有一处空白。", -1), draft("你补全了缺字。"));
    await submit(game, selected.snapshot, { command_type: "submit_player_roll", payload: { decision_id, raw_roll: 14 } });
    const settled = await finish(previewId);
    expect(settled.decision).toMatchObject({ status: "resolved", raw_roll: 14, succeeded: true });
    expect(requests).toHaveLength(count + 2);
    expectPromptRepair(requests[count]!, requests[count + 1]!);
    expect(JSON.parse(requests[count]!).已定判定).toMatchObject({ 骰值: 14, 结果: "成功" });
    // The preview and result are distinct proposals. Writer repair stays
    // within the latter and must not extract a third time.
    expect(extractions).toHaveLength(2);
    expect(extractions[1]).toEqual(extractions[0]);
    const batch = JSON.stringify(extractions[0]);
    expect(batch).toContain(anchor);
    expect(batch).not.toMatch(/00_开团与主持手册|01_人物|第9行墨迹|补齐残句/u);
    for (const secret of [privateNote, undelivered, aside]) expect(batch).not.toContain(secret);
    const committed = await readBranch(current);
    // Gate narration has ordinal 1 but no calendar, so the first dated action is 2.
    const card = { from_turn: 2, to_turn: 9, lunar_date: "二月初十", shared, anchors: [anchor] };
    expect(committed.state.host?.episode_recaps).toEqual([card]);
    expect(committed.state.reflection).toEqual([reflection]);
    const adopted = await new SqliteRepository(sqlite).transaction(tx => loadCandidate(tx, cid, committed.history.at(-1)!));
    expect(adopted.turn_id).toBe(previewId);
    expect(adopted.events.filter(e => e.type === "host_recorded" && e.change.episode_recap)).toEqual([
      { type: "host_recorded", change: expect.objectContaining({ episode_recap: card, reflection_notes: [reflection] }) },
    ]);
    expect(adopted.result_state).toEqual(committed.state);
    const exposed = JSON.stringify([current, settled, await game.getHistory(cid, current.branch_id),
      await game.exportNovelMarkdown(cid, current.branch_id)]);
    for (const secret of [reflection, privateNote, undelivered, "episode_recap", "reflection_notes"]) {
      expect(exposed).not.toContain(secret);
    }

    await sqlite.close();
    sqlite = db.open();
    game = await open();
    expect((await readBranch(await game.getPlayerState(cid))).state).toEqual(committed.state);
    const saved = await game.importSaveArchive(await game.exportSaveArchive(cid));
    if (!saved.ok) throw new Error(saved.error.code);
    expect(saved.campaign_id).not.toBe(cid);
    current = await game.getPlayerState(saved.campaign_id);
    expect((await readBranch(current)).state).toEqual(committed.state);
    await act("我收好笔。", draft("一滴墨落在砚沿。"));
    const writer = JSON.parse(requests.at(-1)!);
    expect(writer.分日情节纪要.记录).toMatchObject([{ 共同经过: shared, 原话锚点: [anchor] }]);
    expect(Object.keys(writer).indexOf("分日情节纪要") + 1).toBe(Object.keys(writer).indexOf("近期经过"));
    expect(writer.幕后人物记忆.她的心境).toEqual([reflection]);
    expect(JSON.stringify(writer.近期经过)).not.toContain(anchor);
    const original = current;
    // Branch from the same 24 turns. An invalid extraction must neither
    // block the turn nor copy the model's analysis from the other branch.
    current = (await submit(game, original, { command_type: "backtrack_to_turn",
      payload: { turn_id: before.head_turn_id! } })).snapshot;
    await act("我暂且不补这句诗。", draft("纸上仍空着半行。"));
    expect(extractions).toHaveLength(3);
    expect(extractions[2]).toEqual(extractions[0]);
    const fallback = await readBranch(current);
    expect(fallback.state.host?.episode_recaps).toEqual([card]);
    expect(fallback.state.reflection).toEqual([]);
    current = (await submit(game, current, { command_type: "backtrack_to_turn",
      payload: { turn_id: early.turn_id! } })).snapshot;
    expect(current.branch_id).not.toBe(original.branch_id);
    await act("我放下笔。", draft("窗台上摊开几张纸。"));
    const fork = await readBranch(current);
    expect(fork.state.host?.episode_recaps).toBeUndefined();
    expect(fork.state.reflection).toEqual([]);
    expect(JSON.parse(requests.at(-1)!)).not.toHaveProperty("分日情节纪要");
    expect(requests.at(-1)).not.toContain(reflection);
    expect(extractions).toHaveLength(3);
    expect(summaries).toHaveLength(0);
    expect((await readBranch(original)).state.host?.episode_recaps).toEqual([card]);
    expect((await readBranch(original)).state.reflection).toEqual([reflection]);
  } finally { await db.dispose(); }
}, 20_000);
