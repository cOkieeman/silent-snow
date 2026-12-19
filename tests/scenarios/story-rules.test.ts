import { afterEach, describe, expect, it } from "vitest";

import type { GameRuntimePort, PlayerSnapshot, Specialty } from "@xueluo/contracts";
import type { Narrator, NarrativeProposal, StoryContext, WorldState } from "@xueluo/contracts/internal";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { createFixedNarrator } from "../../packages/engine/src/narrative/index.js";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { memorySecrets, offlineHttp, storySource, submit, waitState, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

type Sandbox = Awaited<ReturnType<typeof createSqliteSandbox>>;
const sandboxes: Sandbox[] = [];
afterEach(async () => {
  await Promise.all(sandboxes.splice(0).map((sandbox) => sandbox.dispose()));
});

function fixed(...proposals: NarrativeProposal[]): Narrator {
  let index = 0;
  return createFixedNarrator(() => {
    const proposal = proposals[index];
    if (!proposal) {
      throw new Error("Fixed proposal was not scripted for this step");
    }
    index += 1;
    return structuredClone(proposal);
  });
}

async function boot(narrator: Narrator, checkpoint?: WorldState) {
  const sandbox = await createSqliteSandbox();
  sandboxes.push(sandbox);
  const sqlite = sandbox.open();
  const options = { sqlite, http: offlineHttp, secrets: memorySecrets(), storySource, narrator };
  const runtime = await createFixtureRuntime(options, checkpoint ?? openingState());
  const initial = await runtime.createCampaign({ title: "测试局" });
  return { runtime, initial, sqlite };
}

function pending(state: PlayerSnapshot) {
  if (!state.pending_decision) {
    throw new Error("Expected a pending decision");
  }
  return state.pending_decision;
}

function lastTurn(state: PlayerSnapshot) {
  if (!state.turn_id) {
    throw new Error("Expected a turn");
  }
  return state.turn_id;
}

const gate = internalFixtures.S01;
const court = internalFixtures.S02;
const wall = internalFixtures.S03;
const hearing = gate.proposals[0]!;
const outcome = (text: string): NarrativeProposal => ({
  blocks: [{ kind: "narration", text }], events: [],
  response_point: { type: "free_action" }, sources: ["00§5.1"],
});
const hearingText = "旗人十个里头要死八九个，汉人也要死三四个，城门这才加了一道查验。";

async function proposeHearing(runtime: GameRuntimePort, initial: PlayerSnapshot) {
  await submit(runtime, initial, { command_type: "player_action", payload: { text: "我侧耳，想细听前面两个人说什么。" } });
  return waitState(runtime, initial.campaign_id, (state) => state.turn_phase === "awaiting_decision_confirmation");
}

describe("S01 Yongding Gate entry and deterministic rolls", () => {
  it.each(["confirm_intro", "skip_intro"] as const)("lets %s leave a failed pre-game question without narrating an action", async (entry) => {
    const { runtime, initial } = await boot(fixed());
    const ask = await submit(runtime, initial, { command_type: "ooc_question", payload: { text: "怎么开始？" } });
    const failed = await waitState(runtime, initial.campaign_id, s => s.turn_phase === "failed");
    expect(failed.intro_pending).toBe(true);
    expect(failed.allowed_commands).toEqual(expect.arrayContaining([entry, "ooc_question", "regenerate_latest"]));
    const { snapshot } = await submit(runtime, failed, { command_type: entry, payload: {} });
    expect(snapshot.intro_pending).toBe(false);
    expect(snapshot.turn_phase).toBe("committed");
    expect(snapshot.latest_blocks.map(b => b.kind)).toEqual(["narration"]);
    expect(snapshot.latest_blocks[0]?.text).toContain("你要不要凑近一点偷听？");
    expect((await runtime.getTurn(initial.campaign_id, ask.turn_id!)).phase).toBe("failed");
    expect((await runtime.getPlayerState(initial.campaign_id)).turn_id).toBe(snapshot.turn_id);
  });

  it("can rephrase a failed question without entering the story", async () => {
    const good = { ...outcome(""), blocks: [{ kind: "ooc_answer", text: "可以直接写下想做的事。" }] } satisfies NarrativeProposal;
    let answer = false;
    const { runtime, initial } = await boot(createFixedNarrator(() => {
      if (!answer) throw new Error("offline");
      return good;
    }));
    await submit(runtime, initial, { command_type: "ooc_question", payload: { text: "提问" } });
    const failed = await waitState(runtime, initial.campaign_id, s => s.turn_phase === "failed");
    answer = true;
    const next = await submit(runtime, failed, { command_type: "ooc_question", payload: { text: "我如何行动？" } });
    const done = await waitState(runtime, initial.campaign_id, s => s.turn_phase === "committed" && s.turn_id === next.turn_id);
    expect(done.intro_pending).toBe(true);
    expect(done.latest_blocks.map(b => b.kind)).toEqual(["ooc_question", "ooc_answer"]);
  });

  it.each(["confirm_intro", "skip_intro"] as const)("opens from %s and stops ahead of the guard's check", async (entry) => {
    const { runtime, initial } = await boot(fixed());
    const intro = await createStoryIndex(storySource).fixedIntro();
    expect(initial.intro_pending).toBe(true);
    expect(initial.latest_blocks.find((block) => block.kind === "intro_fixed")?.text).toBe(intro);
    expect(initial.specialty).toBeNull();

    await submit(runtime, initial, { command_type: entry, payload: {} });
    const atGate = await waitState(runtime, initial.campaign_id, (state) => !state.intro_pending);
    const prose = atGate.latest_blocks.map((block) => block.text).join("\n");
    expect(atGate.pending_decision).toBeNull();
    expect(atGate.specialty).toBeNull();
    expect(atGate.scene_meta.location_label).toBe("永定门外");
    expect(prose).toContain("当差的问过桌前那汉子的姓名、来处，伸手探了探他的额头");
    expect(prose).toContain("隔着风，你听不清");
    expect(prose).toContain("你要不要凑近一点偷听？");
  });

  it("reads the actual gate passage when entering, rejecting private text before commit", async () => {
    const sandbox = await createSqliteSandbox();
    sandboxes.push(sandbox);
    let replacement = "详本/15.md";
    const runtime = await createFixtureRuntime({ sqlite: sandbox.open(), http: offlineHttp, secrets: memorySecrets(),
      narrator: fixed(), storySource: { readText: async path => {
        const text = await storySource.readText(path);
        return path === "详本/10.md" ? text.replace("永定门外落着小雪", replacement) : text;
      } } }, openingState());
    const start = await runtime.createCampaign({});
    const enter = () => submit(runtime, start, { command_type: "confirm_intro", payload: {} });
    await expect(enter()).rejects.toThrow();
    expect(await runtime.getPlayerState(start.campaign_id)).toEqual(start);
    replacement = "永定门外飘着细雪";
    const { snapshot } = await enter();
    expect(snapshot.latest_blocks.map(b => b.text).join("")).toContain(replacement);
  });

  it.each([true, false])("records the gate rider once across a save, held aside = %s", async held => {
    const contexts: StoryContext[] = [];
    const arrival: NarrativeProposal = {
      ...outcome((held ? "" : "守卫挥手放行。") + "一匹快马沿着长队直奔关前。"),
      ruling: { gate_wine: "arrived" },
    };
    const script: NarrativeProposal[] = [
      ...(held ? [{ ...outcome("守卫指了指桌旁，叫你先去等着。"), ruling: { gate_wine: "asked_aside" as const } }] : []),
      arrival, arrival,
    ];
    const { runtime, initial } = await boot({ async propose(ctx) { contexts.push(ctx); return script.shift()!; } }, gate.initial_state);
    let state = initial;
    const answer = async (text: string) => {
      const turn = await submit(runtime, state, { command_type: "player_action", payload: { text } });
      const detail = await waitTurn(runtime, state.campaign_id, turn.turn_id!, t => ["committed", "failed"].includes(t.phase));
      state = await runtime.getPlayerState(state.campaign_id);
      return detail;
    };
    expect((await answer("我如实回答姓名来处。")).phase).toBe("committed");
    if (held) {
      expect(JSON.stringify(state)).not.toMatch(/快马|asked_aside/u);
      expect((await answer("我依言站到桌旁。")).phase).toBe("committed");
      expect(contexts.at(-1)?.state.host?.gate_wine).toBe("asked_aside");
    }
    expect(state.latest_blocks.at(-1)?.text).toContain("一匹快马");
    expect(JSON.stringify(state)).not.toContain("gate_wine");
    const saved = await runtime.importSaveArchive(await runtime.exportSaveArchive(state.campaign_id));
    if (!saved.ok) throw new Error(saved.error.code);
    state = await runtime.getPlayerState(saved.campaign_id);
    expect((await answer("我再听听。")).error?.code).toBe("INVALID_PROPOSAL");
    expect(contexts.at(-1)?.state.host?.gate_wine).toBe("arrived");
  });

  it("enters from a direct action and honors quitting the queue", async () => {
    const leaving = {
      ...outcome("你退出队尾，向官道边走去。"),
      events: [{ type: "left_gate_queue" }],
    } satisfies NarrativeProposal;
    const { runtime, initial } = await boot(fixed(leaving, hearing));
    const exit = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我退队，从官道边走远。" } });
    await waitTurn(runtime, initial.campaign_id, exit.turn_id!, ({ phase }) => phase === "committed");
    const outside = await runtime.getPlayerState(initial.campaign_id);
    expect(outside.intro_pending).toBe(false);
    expect(outside.specialty).toBeNull();
    expect((await runtime.getHistory(initial.campaign_id, outside.branch_id)).blocks
      .some((block) => block.kind === "narration" && block.text.includes("门洞里支着一张桌子"))).toBe(true);
    const attempt = await submit(runtime, outside, {
      command_type: "player_action", payload: { text: "我想听清前面的两个人说什么。" },
    });
    const blocked = await waitTurn(runtime, initial.campaign_id, attempt.turn_id!, ({ phase }) => phase === "failed");
    expect(blocked.error?.code).toBe("INVALID_PROPOSAL");
    expect((await runtime.getPlayerState(initial.campaign_id)).pending_decision).toBeNull();
  });

  it("uses a standard random die for a non-tutorial decision", async () => {
    const ordinary = { ...hearing, decision: { ...hearing.decision!, kind: "ordinary", difficulty_dc: 13 } } satisfies NarrativeProposal;
    const { runtime, initial } = await boot(fixed(ordinary, outcome("眼前的事已有结果。")), { ...gate.initial_state, player_specialty: "cunning" });
    await submit(runtime, initial, { command_type: "player_action", payload: { text: "我向旁人打探城门还有多远。" } });
    const proposed = await waitState(runtime, initial.campaign_id, (state) => state.turn_phase === "awaiting_decision_confirmation");
    const decision = pending(proposed);
    await submit(runtime, proposed, { command_type: "confirm_decision_gm_roll", payload: { decision_id: decision.decision_id } });
    const turn = await waitTurn(runtime, initial.campaign_id, lastTurn(proposed), ({ phase }) => phase === "committed");
    expect(turn.decision).toMatchObject({ roll_source: "standard_random", rule_ref: "00§2.2—2.4" });
    expect(turn.decision?.source_disclosure).toBeUndefined();
    expect(turn.decision?.raw_roll).toBeGreaterThanOrEqual(1);
    expect(turn.decision?.raw_roll).toBeLessThanOrEqual(20);
  });

  it("keeps the independently chosen specialty across candidate switches, including after a save round trip", async () => {
    const first = outcome("雪落在前面那人的肩头。");
    const second = outcome("门洞里透出一线灯火。");
    const { runtime, initial, sqlite } = await boot(fixed(first, second, hearing, hearing, hearing), gate.initial_state);
    const cid = initial.campaign_id;
    const { turn_id } = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我站在队中，四下看看。" } });
    const observed = await waitState(runtime, cid, state => state.turn_id === turn_id && state.turn_phase === "committed");
    await submit(runtime, observed, { command_type: "regenerate_latest", payload: { turn_id: lastTurn(observed) } });
    const versions = await waitTurn(runtime, cid, lastTurn(observed), turn => turn.phase === "committed" && turn.candidates.length === 2);
    const original = versions.candidates.find(candidate => candidate.adopted)!;
    const alternate = versions.candidates.find(candidate => !candidate.adopted)!;

    async function selectThenCancel(from: PlayerSnapshot, specialty: Specialty) {
      await submit(runtime, from, {
        command_type: "player_action", payload: { text: "我侧耳，想细听前面两个人说什么。" },
      });
      const setup = await waitState(runtime, cid, state => state.turn_phase === "needs_character_setup");
      const selected = await submit(runtime, setup, { command_type: "select_specialty", payload: { specialty_key: specialty } });
      const cancelled = await submit(runtime, selected.snapshot, {
        command_type: "cancel_decision", payload: { decision_id: pending(selected.snapshot).decision_id },
      });
      expect(cancelled.snapshot.specialty).toBe(specialty);
      return cancelled.snapshot;
    }
    let current = await selectThenCancel(await runtime.getPlayerState(cid), "cunning");
    for (const candidate of [alternate, original, alternate]) {
      current = (await submit(runtime, current, { command_type: "adopt_candidate", payload: { candidate_id: candidate.candidate_id } })).snapshot;
      expect(current.branch_id).toBe(initial.branch_id);
      expect(current.latest_blocks).toEqual(candidate.blocks);
      expect(current.specialty).toBe("cunning");
    }
    expect(await sqlite.query("SELECT COUNT(*) AS n FROM xl_events WHERE campaign_id=? AND json_extract(payload, '$.event.type')='specialty_selected'", [cid]))
      .toEqual([{ n: 1 }]);

    const restored = await runtime.importSaveArchive(await runtime.exportSaveArchive(cid));
    if (!restored.ok) throw new Error(restored.error.code);
    const loaded = await runtime.getPlayerState(restored.campaign_id);
    expect(loaded.specialty).toBe("cunning");
    expect(loaded.latest_blocks).toEqual(alternate.blocks);
    const next = await proposeHearing(runtime, loaded);
    expect(pending(next).bonus).toBe(2);

    const earlier = await submit(runtime, current, { command_type: "backtrack_to_turn", payload: { turn_id: lastTurn(observed) } });
    expect(earlier.snapshot.branch_id).not.toBe(current.branch_id);
    expect(earlier.snapshot.specialty).toBeNull();
    const returned = await submit(runtime, earlier.snapshot, { command_type: "activate_branch", payload: { branch_id: current.branch_id } });
    expect(returned.snapshot.specialty).toBe("cunning");

    // The same turn can also be the head of a branch inherited through backtracking.
    const inherited = await submit(runtime, returned.snapshot, { command_type: "activate_branch", payload: { branch_id: earlier.snapshot.branch_id } });
    const stopped = await selectThenCancel(inherited.snapshot, "physique");
    const swapped = await submit(runtime, stopped, { command_type: "adopt_candidate", payload: { candidate_id: original.candidate_id } });
    expect(swapped.snapshot.specialty).toBe("physique");
    const copy = await runtime.importSaveArchive(await runtime.exportSaveArchive(cid));
    if (!copy.ok) throw new Error(copy.error.code);
    const fork = await runtime.getPlayerState(copy.campaign_id);
    expect(fork.specialty).toBe("physique");
    const parent = await submit(runtime, fork, { command_type: "activate_branch", payload: { branch_id: current.branch_id } });
    expect(parent.snapshot.specialty).toBe("cunning");
  });

  it("defers specialty selection to the first roll and discloses the original tutorial roll", async () => {
    const { runtime, initial } = await boot(fixed(hearing, outcome(hearingText)), gate.initial_state);
    await submit(runtime, initial, { command_type: "player_action", payload: { text: "我想细听前面两个人在说什么。" } });
    const setup = await waitState(runtime, initial.campaign_id, (state) => state.turn_phase === "needs_character_setup");
    expect(setup.specialty).toBeNull();
    expect(setup.pending_decision?.raw_roll ?? null).toBeNull();
    await submit(runtime, setup, { command_type: "select_specialty", payload: { specialty_key: "cunning" } });
    const proposed = await waitState(runtime, initial.campaign_id, (state) => state.turn_phase === "awaiting_decision_confirmation");

    expect(pending(proposed)).toMatchObject({
      roll_source: null, raw_roll: null, total: null, succeeded: null, difficulty_dc: 10, bonus: 2, rule_ref: "00§5.1",
    });
    const decision = pending(proposed).decision_id;
    await submit(runtime, proposed, { command_type: "confirm_decision_gm_roll", payload: { decision_id: decision } });
    const committed = await waitTurn(runtime, initial.campaign_id, lastTurn(proposed), ({ phase }) => phase === "committed");
    expect(committed.decision).toMatchObject({ decision_id: decision, roll_source: "tutorial_scripted", succeeded: true });
    expect(committed.decision?.raw_roll).toBeGreaterThanOrEqual(14);
    expect(committed.decision?.raw_roll).toBeLessThanOrEqual(18);
    expect(committed.decision?.source_disclosure).toMatch(/教程|演示|示范|预设/u);
    expect((await runtime.getPlayerState(initial.campaign_id)).response_point.type).toBe("free_action");
  });

  it.each([
    { raw: 9, specialty: "writing", bonus: 0, succeeds: false },
    { raw: 10, specialty: "writing", bonus: 0, succeeds: true },
    { raw: 8, specialty: "cunning", bonus: 2, succeeds: true },
  ] as const)("uses the reported d20 result $raw with bonus $bonus", async ({ raw, specialty, bonus, succeeds }) => {
    const calls: StoryContext[] = [];
    const { runtime, initial } = await boot(createFixedNarrator(ctx => {
      calls.push(ctx);
      if (!ctx.decision) return hearing;
      return outcome(ctx.decision.succeeded ? hearingText : "檐角的铃铛忽然响起来，你没听清后半句。");
    }), { ...gate.initial_state, player_specialty: specialty });
    const proposed = await proposeHearing(runtime, initial);
    const decision = pending(proposed).decision_id;
    await submit(runtime, proposed, { command_type: "choose_player_self_roll", payload: { decision_id: decision } });
    const reporting = await waitState(runtime, initial.campaign_id, (state) => state.pending_decision?.status === "awaiting_player_roll");
    expect(pending(reporting).raw_roll).toBeNull();
    await submit(runtime, reporting, { command_type: "submit_player_roll", payload: { decision_id: decision, raw_roll: raw } });
    const committed = await waitTurn(runtime, initial.campaign_id, lastTurn(proposed), ({ phase }) => phase === "committed");
    expect(committed.decision).toMatchObject({
      roll_source: "player_self_report", raw_roll: raw, bonus, total: raw + bonus, succeeded: succeeds,
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.decision).toMatchObject({ raw_roll: raw, bonus, total: raw + bonus, succeeded: succeeds });
    const visible = (await runtime.getPlayerState(initial.campaign_id)).latest_blocks.map((block) => block.text).join("\n");
    if (succeeds) {
      expect(visible).toContain("八九");
      expect(visible).toContain("三四");
      expect(visible).toContain("查验");
    } else {
      expect(visible).not.toMatch(/八九|三四/u);
      expect(visible).toContain("檐角的铃铛");
    }
  });

  it("cancels before a roll and declines the tutorial once the player leaves the queue", async () => {
    const leaving = { ...outcome("你从队尾向外走去，城门的声响渐远。"), events: [{ type: "left_gate_queue" }] } satisfies NarrativeProposal;
    const { runtime, initial } = await boot(fixed(hearing, leaving, hearing), { ...gate.initial_state, player_specialty: "cunning" });
    const proposed = await proposeHearing(runtime, initial);
    await submit(runtime, proposed, { command_type: "cancel_decision", payload: { decision_id: pending(proposed).decision_id } });
    const cancelled = await runtime.getTurn(initial.campaign_id, lastTurn(proposed));
    expect(cancelled.decision).toMatchObject({ status: "cancelled_before_confirm", raw_roll: null });
    const current = await runtime.getPlayerState(initial.campaign_id);
    const leave = await submit(runtime, current, { command_type: "player_action", payload: { text: "我退队，沿官道走远。" } });
    await waitTurn(runtime, initial.campaign_id, leave.turn_id!, ({ phase }) => phase === "committed");

    const moved = await runtime.getPlayerState(initial.campaign_id);
    const unreachable = await submit(runtime, moved, { command_type: "player_action", payload: { text: "在这里我侧耳细听两人说什么。" } });
    await waitTurn(runtime, initial.campaign_id, unreachable.turn_id!, ({ phase }) => phase === "failed" || phase === "committed");
    expect((await runtime.getPlayerState(initial.campaign_id)).pending_decision).toBeNull();
  });

  it.each([
    { raw: 1, specialty: "writing", bonus: 0, succeeds: false },
    { raw: 12, specialty: "writing", bonus: 0, succeeds: false },
    { raw: 13, specialty: "writing", bonus: 0, succeeds: true },
    { raw: 11, specialty: "cunning", bonus: 2, succeeds: true },
    { raw: 20, specialty: "writing", bonus: 0, succeeds: true },
  ] as const)("settles synthetic ordinary DC13 roll $raw without special 1/20 treatment", async ({ raw, specialty, bonus, succeeds }) => {
    const ordinary = { ...hearing, decision: { ...hearing.decision!, kind: "ordinary", difficulty_dc: 13 } } satisfies NarrativeProposal;
    const { runtime, initial } = await boot(fixed(ordinary, outcome("眼下情形已见分晓。")), { ...gate.initial_state, player_specialty: specialty });
    await submit(runtime, initial, { command_type: "player_action", payload: { text: "我斟酌措辞，试着说服对方。" } });
    const proposed = await waitState(runtime, initial.campaign_id, (state) => state.turn_phase === "awaiting_decision_confirmation");
    const decision_id = pending(proposed).decision_id;
    await submit(runtime, proposed, { command_type: "choose_player_self_roll", payload: { decision_id } });
    const reporting = await waitState(runtime, initial.campaign_id, (state) => state.pending_decision?.status === "awaiting_player_roll");
    await submit(runtime, reporting, { command_type: "submit_player_roll", payload: { decision_id, raw_roll: raw } });
    const committed = await waitTurn(runtime, initial.campaign_id, lastTurn(proposed), ({ phase }) => phase === "committed");
    expect(committed.decision).toMatchObject({ difficulty_dc: 13, total: raw + bonus, succeeded: succeeds, roll_source: "player_self_report" });
  });
});

describe("ordinary decision feasibility and candidate failures", () => {
  it.each([
    { dc: 22, specialty: "writing" },
    { dc: 2, specialty: "cunning" },
  ] as const)("honors the host's DC $dc and keeps confirmation even if the specialty makes the result certain", async ({ dc, specialty }) => {
    const forced = {
      ...hearing, decision: { ...hearing.decision!, kind: "ordinary", difficulty_dc: dc },
    } satisfies NarrativeProposal;
    const { runtime, initial, sqlite } = await boot(fixed(forced, outcome("守卫朝你点了点头。")), gate.initial_state);
    const request = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我向守卫打听城门的事。" } });
    const setup = await waitState(runtime, initial.campaign_id, s => s.turn_phase === "needs_character_setup");
    const chosen = await submit(runtime, setup, { command_type: "select_specialty", payload: { specialty_key: specialty } });
    const decision = pending(chosen.snapshot);
    expect(decision).toMatchObject({ difficulty_dc: dc, raw_roll: null, status: "proposed" });
    await submit(runtime, chosen.snapshot, { command_type: "submit_player_roll", payload: { decision_id: decision.decision_id, raw_roll: 10 } });
    const settled = await waitTurn(runtime, initial.campaign_id, request.turn_id!, t => t.phase === "committed");
    expect(settled.decision).toMatchObject({ difficulty_dc: dc, raw_roll: 10, succeeded: dc === 2 });
    expect(await sqlite.query("SELECT COUNT(*) AS quantity FROM xl_decisions WHERE campaign_id=?", [initial.campaign_id])).toEqual([{ quantity: 1 }]);
  });

  it("keeps the adopted text and die when a replacement attempts a second roll", async () => {
    const ordinary = {
      ...hearing, decision: { ...hearing.decision!, kind: "ordinary", difficulty_dc: 13 },
    } satisfies NarrativeProposal;
    const frozenText = "他在风里等到一句答复。";
    const { runtime, initial } = await boot(fixed(ordinary, outcome(frozenText), ordinary), {
      ...gate.initial_state, player_specialty: "cunning",
    });
    const first = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我向守卫打问城门。" } });
    const announced = await waitState(runtime, initial.campaign_id, (state) => state.turn_phase === "awaiting_decision_confirmation");
    const decisionId = pending(announced).decision_id;
    await submit(runtime, announced, { command_type: "confirm_decision_gm_roll", payload: { decision_id: decisionId } });
    const settled = await waitTurn(runtime, initial.campaign_id, first.turn_id!, ({ phase }) => phase === "committed");
    const adopted = await runtime.getPlayerState(initial.campaign_id);
    await submit(runtime, adopted, { command_type: "regenerate_latest", payload: { turn_id: first.turn_id! } });
    const failed = await waitTurn(runtime, initial.campaign_id, first.turn_id!, ({ job_status }) => job_status === "failed");
    const stillAdopted = await runtime.getPlayerState(initial.campaign_id);
    expect(failed.error?.code).toBe("INVALID_PROPOSAL");
    expect(failed.decision).toEqual(settled.decision);
    expect(failed.candidates.filter((candidate) => candidate.adopted)).toEqual(settled.candidates.filter((candidate) => candidate.adopted));
    expect(stillAdopted.latest_blocks).toEqual(adopted.latest_blocks);
    expect(stillAdopted.latest_blocks.some((block) => block.text === frozenText)).toBe(true);
    expect(stillAdopted.state_version).toBe(adopted.state_version);
  });
});

describe("S02–S03 narrative and presentation", () => {
  it("preserves a question and restores it on a branch without granting departure", async () => {
    const contexts: StoryContext[] = [];
    const scripted = fixed(court.proposals[0]!, outcome("她点了点头。"));
    const narrator: Narrator = {
      propose(context) {
        contexts.push(structuredClone(context));
        return scripted.propose(context);
      },
    };
    const { runtime, initial } = await boot(narrator, court.initial_state);
    const offer = await submit(runtime, initial, {
      command_type: "player_action", payload: { text: "如果你愿意，我可以先替你问清车马。" },
    });
    await waitTurn(runtime, initial.campaign_id, offer.turn_id!, ({ phase }) => phase === "committed");
    const awaiting = await runtime.getPlayerState(initial.campaign_id);
    expect(awaiting.response_point).toEqual({ ...court.expected_public.response_point, asker_display_name: "林翩翩" });
    expect(awaiting.cues.some((cue) => cue.channel === "character_stage")).toBe(true);
    expect(awaiting.cues.some((cue) => cue.channel === "cg")).toBe(false);

    const answer = await submit(runtime, awaiting, { command_type: "player_action", payload: { text: "我先问问价钱，等你答复。" } });
    await waitTurn(runtime, initial.campaign_id, answer.turn_id!, ({ phase }) => phase === "committed");
    expect(contexts[1]?.state).toMatchObject({ relationships: "considering", response_point: awaiting.response_point });

    const current = await runtime.getPlayerState(initial.campaign_id);
    await submit(runtime, current, { command_type: "backtrack_to_turn", payload: { turn_id: offer.turn_id! } });
    const back = await runtime.getPlayerState(initial.campaign_id);
    expect(back.branch_id).not.toBe(current.branch_id);
    expect(back.response_point).toEqual(awaiting.response_point);
    expect((await runtime.getHistory(initial.campaign_id, back.branch_id)).blocks.map((block) => block.text)).not.toContain("她点了点头。");
    expect((await runtime.getHistory(initial.campaign_id, current.branch_id)).blocks.map((block) => block.text)).toContain("她点了点头。");
  });

  it.each([
    { visibility: "unknown_voice", known: false, display: "未知声源" },
    { visibility: "behind_wall", known: true, display: "林翩翩" },
  ] as const)("projects only what the player perceives in $visibility", async ({ visibility, known, display }) => {
    const { runtime, initial } = await boot(fixed(wall.proposals[0]!), {
      ...wall.initial_state, visibility, identity_known: known,
      reflection: ["PRIVATE_REFLECTION_SENTINEL"],
    });
    const conversation = await submit(runtime, initial, {
      command_type: "player_action", payload: { text: "隔着门，我问说话的人是否想过将来去江南。" },
    });
    const turn = await waitTurn(runtime, initial.campaign_id, conversation.turn_id!, ({ phase }) => phase === "committed");
    const state = await runtime.getPlayerState(initial.campaign_id);
    expect(state.scene_meta).toEqual(initial.scene_meta);
    expect(state.cues.filter(({ channel }) => channel === "cg" || channel === "character_stage")).toHaveLength(0);
    const speaker = state.latest_blocks.find((block) => block.kind === "dialogue")?.speaker;
    expect(speaker).toMatchObject({ display_name: display, identity_confirmed: known });
    const observed = JSON.stringify([state, turn]);
    expect(observed).not.toContain("PRIVATE_REFLECTION_SENTINEL");
    if (!known) {
      expect(speaker).not.toHaveProperty("speaker_id");
      expect(observed).not.toMatch(/林翩翩|pianpian/iu);
    }
  });

  it("records exposure only after display, once per campaign and independently of branch", async () => {
    const cg = {
      ...court.proposals[0]!,
      blocks: [{ kind: "narration", text: "她垂眸沉思。" }, ...court.proposals[0]!.blocks],
      presentation: [{ kind: "cg06", observed: "low_and_thoughtful" }],
    } satisfies NarrativeProposal;
    const { runtime, initial, sqlite } = await boot(fixed(cg, cg), court.initial_state);
    const runtimeId = initial.campaign_id;
    const conversation = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我可以替你问清车马，我在门边等她回话。" } });
    await waitTurn(runtime, runtimeId, conversation.turn_id!, ({ phase }) => phase === "committed");
    const current = await runtime.getPlayerState(runtimeId);
    const cue = current.cues.find((item) => item.channel === "cg");
    expect(cue).toMatchObject({ asset_id: "cg_06", timing: "on_turn_end", once_per_campaign: true, media_meta: { label_hidden: true } });
    expect(await sqlite.query("SELECT asset_id FROM xl_exposures WHERE campaign_id=?", [runtimeId])).toEqual([]);
    expect(await runtime.recordCgExposure(runtimeId, { cue_id: cue!.cue_id })).toEqual({ recorded: true });
    expect(await runtime.recordCgExposure(runtimeId, { cue_id: cue!.cue_id })).toEqual({ recorded: false });
    const afterExposure = await runtime.getPlayerState(runtimeId);
    expect(afterExposure.state_version).toBe(current.state_version);
    expect(afterExposure.session_revision).toBe(current.session_revision);
    await submit(runtime, afterExposure, { command_type: "backtrack_to_turn", payload: { turn_id: conversation.turn_id! } });
    expect((await runtime.getPlayerState(runtimeId)).cues.some((item) => item.channel === "cg")).toBe(false);
    expect(await sqlite.query("SELECT asset_id FROM xl_exposures WHERE campaign_id=?", [runtimeId])).toEqual([{ asset_id: "cg_06" }]);
  });

  it.each(["forged specialty", "private narration"] as const)("rejects a %s proposal without committing it", async (invalidity) => {
    const marker = "PRIVATE_NPC_MEMORY_SENTINEL";
    const invalid = invalidity === "forged specialty"
      ? { ...court.proposals[0]!, events: [{ type: "specialty_selected", specialty: "writing" }] } satisfies NarrativeProposal
      : outcome(`旁白不应提及 ${marker}。`);
    const { runtime, initial } = await boot(fixed(invalid), { ...court.initial_state, reflection: [marker] });
    const request = await submit(runtime, initial, {
      command_type: "player_action", payload: { text: "如果你愿意，我可以先替你问清车马。" },
    });
    const failed = await waitTurn(runtime, initial.campaign_id, request.turn_id!, ({ phase }) => phase === "failed");
    expect(failed.error?.code).toBe("INVALID_PROPOSAL");
    expect(JSON.stringify([failed, await runtime.getPlayerState(initial.campaign_id)])).not.toContain(marker);
    expect((await runtime.getPlayerState(initial.campaign_id)).state_version).toBe(initial.state_version);
  });

  it.each([
    "常驻/1_主持与判定.md", "详本/10.md", "简本/15.md", "后日谈/PE.md", "索引/装载.json", "stage/closed", "16/14", "closed_day",
    "00_开团与主持手册.md", "01_人物.md", "03_编剧补充规则.md", "04_原文世界书.json",
    "王府图/主持用/", "王府图\\主持用\\", "豫王府平面图_主持全图.png", "豫王府平面图_按需显图.html",
    "source_refs", "event_choices", "fast_forward_limit_minutes", "departure_evidence",
    "reconciliation_spoken", "pianpian_expression", "context_mode", "est_total_tokens", "inspection_result",
  ])("keeps private source names and prompt fields out of OOC replies (%s)", async marker => {
    const reply: NarrativeProposal = { ...outcome(""), blocks: [{ kind: "ooc_answer", text: "请参阅 " + marker }] };
    const { runtime, initial } = await boot(fixed(reply), court.initial_state);
    const ask = await submit(runtime, initial, { command_type: "ooc_question", payload: { text: "这条规则怎么用？" } });
    const turn = await waitTurn(runtime, initial.campaign_id, ask.turn_id!, t => t.phase === "failed" || t.phase === "committed");
    expect(turn.error?.code).toBe("INVALID_PROPOSAL");
    expect(turn.candidates).toHaveLength(0);
    expect(JSON.stringify([turn, await runtime.getPlayerState(initial.campaign_id)])).not.toContain(marker);
  });

  it("answers out of character without advancing time, granting knowledge, or clearing the pending question", async () => {
    const reply = { ...outcome(""), blocks: [{ kind: "ooc_answer", text: "人物遇到风险时，按规则用 d20 判定。" }] } satisfies NarrativeProposal;
    const { runtime, initial } = await boot(fixed(court.proposals[0]!, reply), court.initial_state);
    const action = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我可以替你问清车马。" } });
    await waitTurn(runtime, initial.campaign_id, action.turn_id!, ({ phase }) => phase === "committed");
    const before = await runtime.getPlayerState(initial.campaign_id);
    const ask = await submit(runtime, before, { command_type: "ooc_question", payload: { text: "场外提问，骰子怎么用？" } });
    const answered = await waitTurn(runtime, initial.campaign_id, ask.turn_id!, ({ phase }) => phase === "committed");
    const after = await runtime.getPlayerState(initial.campaign_id);
    expect(after.state_version).toBe(before.state_version);
    expect(after.scene_meta).toEqual(before.scene_meta);
    expect(after.response_point).toEqual(before.response_point);
    expect(answered.candidates.flatMap((candidate) => candidate.blocks).some((block) => block.kind === "ooc_answer")).toBe(true);
  });

  it("does not adopt new prose or cue previews until the player chooses a candidate", async () => {
    const deferredReply = {
      ...outcome("我还没想好，你能等一等么？"),
      blocks: [
        { kind: "narration", text: "她垂眸沉思。" },
        { kind: "dialogue", speaker: "pianpian", text: "我还没想好，你能等一等么？" },
      ],
      response_point: { type: "npc_question_pending", question: "你能等一等么？" },
      presentation: [{ kind: "cg06", observed: "low_and_thoughtful" }],
    } satisfies NarrativeProposal;
    const { runtime, initial } = await boot(fixed(court.proposals[0]!, deferredReply), court.initial_state);
    const result = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我可以替你问清车马。" } });
    const turnId = result.turn_id!;
    await waitTurn(runtime, initial.campaign_id, turnId, ({ phase }) => phase === "committed");
    const before = await runtime.getPlayerState(initial.campaign_id);
    const readBlock = before.latest_blocks.at(-1)!;
    const deviceId = "reader-Q";
    await runtime.saveReadingCursor(initial.campaign_id, deviceId, {
      branch_id: before.branch_id, block_id: readBlock.block_id, block_offset: readBlock.text.length,
    });
    await submit(runtime, before, { command_type: "regenerate_latest", payload: { turn_id: turnId } });
    const previews = await waitTurn(runtime, initial.campaign_id, turnId, (turn) => turn.phase === "committed" && turn.candidates.length >= 2);
    const alternative = previews.candidates.find((candidate) => !candidate.adopted && candidate.blocks.some((block) => block.text.includes("你能等一等么")));
    expect(alternative).toBeDefined();
    const asBefore = await runtime.getPlayerState(initial.campaign_id);
    expect(asBefore.response_point).toEqual(before.response_point);
    expect(asBefore.cues.some((cue) => cue.channel === "cg")).toBe(false);
    await submit(runtime, asBefore, { command_type: "adopt_candidate", payload: { candidate_id: alternative!.candidate_id } });
    const adopted = await runtime.getPlayerState(initial.campaign_id, deviceId);
    expect(adopted.response_point).toEqual({ ...deferredReply.response_point, asker_display_name: "林翩翩" });
    const replacedReadBlock = adopted.latest_blocks[readBlock.seq]!;
    expect(replacedReadBlock.block_id).not.toBe(readBlock.block_id);
    expect(adopted.reading_cursor).toEqual({
      branch_id: adopted.branch_id, block_id: replacedReadBlock.block_id, block_offset: replacedReadBlock.text.length,
    });
    const bundle = await runtime.exportSaveArchive(initial.campaign_id);
    const restored = await runtime.importSaveArchive(bundle);
    if (!restored.ok) throw new Error(restored.error.code);
    expect((await runtime.getPlayerState(restored.campaign_id, deviceId)).reading_cursor).toEqual(adopted.reading_cursor);
    expect(adopted.cues.some((cue) => cue.channel === "cg")).toBe(true);
    expect(adopted.latest_blocks.some((block) => block.text.includes("你能等一等么"))).toBe(true);
  });
});
