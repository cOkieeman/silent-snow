import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterAll, expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { reviewStoryContext } from "../../packages/engine/src/narrative/context-review.js";
import { buildStoryContext, maxNarrativePromptCharacters } from "../../packages/engine/src/narrative/context-builder.js";
import { recallEvidence, type EvidenceSource } from "../../packages/engine/src/narrative/evidence-recall.js";
import { completeTurns, isStoryBlock, protectedTurns, recentCharacterLimit, recentTurnLimit } from "../../packages/engine/src/narrative/recent-history.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { readReviewTurn } from "../../packages/engine/src/runtime/review-history.js";
import { loadBranch, loadCampaign, loadCandidate, snapshot } from "../../packages/engine/src/runtime/projection.js";
import { StoryTransaction } from "../../packages/engine/src/storage/transaction.js";
import { storySource } from "../support/game.js";
import { paperMemory } from "../support/paper-recap.js";

// This optional local fixture contains an old test run, not a player save.
// Compare two assemblies using today's books against the same old transcript.
class HistoricalTrial extends StoryTransaction {
  override async getCampaign<T>(id: string): Promise<T | null> {
    const row = await super.getCampaign<{ story_version: string }>(id);
    if (row?.story_version !== "v25.1") throw new Error("Unexpected test release");
    return { ...row, story_version: STORY_VERSION } as T;
  }
}

// Hand-reviewed labels for the original blocks. Check the wording at each
// position so a changed fixture cannot silently acquire a witness label.
function paperSources(ctx: StoryContext, ids: string[]) {
  const sources: EvidenceSource[] = [];
  function tag(n: number, i: number, check: string, details: Partial<EvidenceSource>) {
    const candidate_id = ids[n]!;
    const block = ctx.history.filter(b => b.candidate_id === candidate_id)[i]!;
    expect(block.text).toContain(check);
    sources.push({ candidate_id, block_id: block.block_id, witnesses: ["pianpian", "zhiyou"], ...details });
  }
  tag(2, 4, "过得还好么", { topic: "debt" });
  tag(3, 7, "还没答呢", { topic: "debt" });
  tag(4, 0, "欠你一句实话", { topic: "debt" });
  tag(4, 4, "我记账的", { topic: "debt", keywords: ["记账"] });
  const loan = { matterId: "loan", revisionId: "lent", keywords: ["银簪"] };
  tag(3, 4, "素银扁簪", loan);
  tag(3, 5, "用完了可得还我", loan);
  tag(3, 6, "搁进你摊开的掌心", loan);
  tag(45, 1, "放回她摊开的掌心", { matterId: "loan", revisionId: "returned" });
  tag(45, 5, "这一笔也算清了", { matterId: "loan", revisionId: "returned" });
  tag(5, 0, "檐雨", { matterId: "boat", revisionId: "original" });
  tag(5, 4, "我记下了", { matterId: "boat", revisionId: "original" });
  tag(9, 8, "苇灯", { matterId: "boat", revisionId: "revised" });
  tag(10, 2, "午正前半个时辰", { matterId: "boat", revisionId: "revised" });
  tag(27, 0, "冰底也听得见春声", { matterId: "verse", witnesses: ["zhiyou"] });
  // #48 quotes the concealed words in error. #50 narration mixes a visible
  // picture and concealed writing. Neither is evidence of reading the words.
  tag(50, 3, "鹭鸶", { matterId: "picture" });
  tag(52, 3, "冰底也听得见春声", { matterId: "verse" });
  return sources;
}

async function checkPaperEvidence(turns: Map<number, StoryContext>, ids: string[]) {
  const sources = paperSources(turns.get(60)!, ids);
  async function find(n: number, query?: string, matterId?: string) {
    const plan = await recallEvidence(turns.get(n)!, { audience: "pianpian", sources, query, matterId });
    return plan.groups.flatMap(g => g.blocks.map(b => ids.indexOf(b.candidate_id)));
  }
  expect(await find(43)).toEqual([2, 3, 4, 4]);
  expect(await find(43, "银簪是你借给我的么？")).toEqual([3, 3, 3]);
  expect(await find(43, "银簪是你送给我的么？")).toEqual([3, 3, 3]);
  expect(await find(46, "银簪")).toEqual([3, 3, 3, 45, 45]);
  expect(await find(42, "檐雨")).toEqual([5, 5, 9, 10]);
  expect(await find(48, "冰底也听得见春声")).toEqual([]);
  expect(turns.get(51)!.history.some(b => b.candidate_id === ids[48] && b.text.includes("冰底也听得见春声"))).toBe(true);
  expect(await find(51, "鹭鸶")).toEqual([50]);
  expect(await find(51, "冰底也听得见春声")).toEqual([]);
  expect(await find(52, undefined, "verse")).toEqual([]);
  expect(await find(53, undefined, "verse")).toEqual([52]);
  expect(await find(60, undefined, "verse")).toEqual([52]);
  expect(await find(60, "白鹤桥")).toEqual([]);
  return sources;
}

type Prompt = Awaited<ReturnType<typeof buildStoryContext>>;
type Request = {
  前情纪要: string[] | string;
  幕后人物记忆: { 她已听到或见到: string[]; 她的心境: string[] };
  分日情节纪要?: { 记录: { 共同经过: string; 原话锚点?: string[] }[] };
  近期经过: { 内容: string }[];
  旧事原文?: { blocks: { 轮次: number; text: string }[] }[];
};

function measure(ctx: StoryContext, prompt: Prompt, n: number) {
  const { writer, trace } = prompt;
  const data: Request = JSON.parse(writer.user);
  const characters = writer.system.length + writer.user.length;
  expect(trace.context_mode).toBe("segmented");
  expect(characters).toBeLessThanOrEqual(maxNarrativePromptCharacters);
  expect(writer.user).not.toMatch(/白鹤桥|candidate_id|history_moments|block_id/u);
  const blocks = ctx.history.filter(isStoryBlock);
  const count = data.近期经过.length;
  const suffix = blocks.slice(blocks.length - count);
  const recent = completeTurns({ ...ctx, history: blocks }, count);
  expect(trace.history_omitted).toBe(blocks.length - count);
  expect(recent).toBe(new Set(suffix.map(b => b.candidate_id)).size);
  expect(recent).toBeGreaterThanOrEqual(Math.min(protectedTurns, ctx.history_moments!.length));
  expect(recent).toBeLessThanOrEqual(recentTurnLimit);
  const log = JSON.stringify(data.近期经过).length;
  if (recent > protectedTurns) expect(log).toBeLessThanOrEqual(recentCharacterLimit);
  expect(data.近期经过.map(b => b.内容)).toEqual(suffix.map(b => b.text));
  const quotes = data.旧事原文?.flatMap(g => g.blocks) ?? [];
  for (const quote of quotes) {
    const source = ctx.history_moments!.find((m, i) => (m.turn_index ?? i + 1) === quote.轮次)!;
    expect(source).toBeDefined();
    expect(suffix.some(b => b.candidate_id === source.candidate_id)).toBe(false);
    expect(blocks.some(b => b.candidate_id === source.candidate_id &&
      !prompt.excluded.has(b.block_id) && b.text.includes(quote.text))).toBe(true);
  }
  const cards = data.分日情节纪要?.记录 ?? [];
  const reflection = data.幕后人物记忆.她的心境;
  // Count only material explicitly available to her. The unedited transcript
  // includes his private drafts and even a legacy mistaken #48 utterance.
  const shared = [data.前情纪要, data.幕后人物记忆.她已听到或见到, reflection,
    cards.flatMap(c => [c.共同经过, ...c.原话锚点 ?? []]), quotes.map(q => q.text)].flat().join("\n");
  if (n <= 52) expect(shared).not.toMatch(/冰底也听得见春声|隔窗听豆开/u);
  if (n <= 54) expect(shared).not.toContain("黑芝麻点子");
  return { shared, data, cards: cards.length, reflections: reflection.length,
    stats: { characters, log, recent, quotes: quotes.length } };
}

type Measurement = ReturnType<typeof measure>;
type Sample = Measurement["stats"];
function summarize(samples: Sample[]) {
  const distribution: Record<number, number> = {};
  for (const s of samples) distribution[s.recent] = (distribution[s.recent] ?? 0) + 1;
  return { turns: samples.length, mean: Math.round(samples.reduce((sum, s) => sum + s.characters, 0) / samples.length * 10) / 10,
    peak: Math.max(...samples.map(s => s.characters)), longestHistory: Math.max(...samples.map(s => s.log)),
    distribution, recallTurns: samples.filter(s => s.quotes).length, quotes: samples.reduce((sum, s) => sum + s.quotes, 0) };
}

const identities = {
  "snow-memory-1212-a": "素银扁簪",
  "snow-beta-ui-1212-c": "镇纸蝶",
  "snow-memory-1212-d": "碰耳垂两下",
};
type Trial = keyof typeof identities;

function checkpoint(trial: Trial, n: number, ctx: StoryContext, prefix: string[], off: Measurement, on: Measurement) {
  // Independent denominator: all distinct, confirmed, short direct lines
  // from the original first ten exchanges. No question or answer from the
  // target turn, host notes, manuscript, or self-only facts count as hits.
  const opening = new Set(prefix.slice(1, 11));
  const reference = [...new Set(ctx.history.filter(b => opening.has(b.candidate_id) &&
    b.kind === "dialogue" && b.speaker?.identity_confirmed && b.speaker.speaker_id === "pianpian" &&
    b.text.length >= 8 && b.text.length <= 60).map(b => b.text))];
  const hits = (result: Measurement) => reference.filter(line => result.shared.includes(line));
  const before = hits(off);
  const after = hits(on);
  expect(reference.length).toBeGreaterThan(0);
  expect(after).toEqual(expect.arrayContaining(before));
  expect(on.cards).toBeGreaterThanOrEqual(2);
  expect(on.reflections).toBeGreaterThan(0);
  for (const { shared } of [off, on]) {
    expect(Object.values(identities).filter(word => shared.includes(word))).toEqual([identities[trial]]);
    expect(shared).toContain("檐雨");
    expect(shared).toContain("苇灯");
    if (n === 60) expect(shared).toContain(trial === "snow-memory-1212-d" ? "隔窗听豆开" : "冰底也听得见春声");
  }
  return { n, reference: reference.length, off: before.length, on: after.length, cards: on.cards, reflections: on.reflections };
}

async function checkPublic(tx: StoryTransaction, ctx: StoryContext, enabled: StoryContext, prefix: string[]) {
  const campaign = await loadCampaign(tx, ctx.campaign_id);
  const branch = await loadBranch(tx, ctx.campaign_id, ctx.branch_id);
  const previous = await loadCandidate(tx, ctx.campaign_id, prefix.at(-1)!);
  const project = (state: StoryContext["state"]) => snapshot(tx, { ...campaign, session_revision: ctx.session_revision },
    { ...branch, state, history: prefix, head_turn_id: previous.turn_id, pending_turn_id: null, state_version: ctx.state_version,
      expression_revisions: branch.expression_revisions?.filter(r => r.session_revision <= ctx.session_revision) });
  const publicView = await project(enabled.state);
  expect(publicView).toEqual(await project(ctx.state));
  expect(JSON.stringify(publicView)).not.toMatch(/episode_recap|reflection|story_flags|active_packs|omitted_packs|分日情节纪要|她的心境|主持记录|\.md#/u);
}

const mode = process.env.SNOW_REVIEW_PAPER;
const trials: Trial[] = mode === "all" ? Object.keys(identities) as Trial[] : ["snow-memory-1212-a"];
const combined: { on: Sample[]; off: Sample[] } = { on: [], off: [] };
afterAll(() => {
  if (combined.on.length === trials.length * 59) {
    console.log("WRITER_TOTAL " + JSON.stringify({ on: summarize(combined.on), off: summarize(combined.off) }));
  }
});
it.runIf(mode === "1" || mode === "all").each(trials)("compares 59 in-story turns of %s without writing", {
  timeout: 60_000,
}, async trial => {
  const db = new DatabaseSync(".local-data/" + trial + "/story.sqlite", { readOnly: true });
  const deny = async (): Promise<never> => { throw new Error("Read-only trial"); };
  const tx = new HistoricalTrial({ exec: deny, run: deny,
    query: async <T>(sql: string, args: unknown[] = []) => db.prepare(sql).all(...args as SQLInputValue[]) as T[] });
  const index = createStoryIndex(storySource);
  try {
    const rows = db.prepare(`SELECT t.campaign_id AS cid, t.id AS tid, json_extract(t.payload,'$.branch_id') AS bid,
        json_array_length(t.payload,'$.parent_history') AS n, json_extract(t.payload,'$.parent_history') AS prefix
      FROM xl_attempts a JOIN xl_turns t ON t.campaign_id=a.campaign_id AND t.id=json_extract(a.payload,'$.turn_id')
      WHERE json_extract(a.payload,'$.status')='succeeded' AND json_extract(a.payload,'$.prompt_trace.status')='completed'
        AND json_extract(a.payload,'$.prompt_trace.model_label')='glm-5.3'
        AND json_extract(t.payload,'$.command.command_type')='player_action' ORDER BY n`).all();
    expect(rows.map(r => r.n)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1).filter(i => i !== 25));
    const memory = paperMemory();
    const off: Sample[] = [];
    const on: Sample[] = [];
    const checkpoints = [];
    let prior: string[] = [];
    const turns = new Map<number, StoryContext>();
    for (const row of rows) {
      const n = Number(row.n);
      const prefix: string[] = JSON.parse(String(row.prefix));
      // These old fixtures changed campaign id on import. The candidate
      // prefix, including the adopted OOC exchange, must still be identical.
      expect(prefix.slice(0, prior.length)).toEqual(prior);
      prior = prefix;
      const ctx = await readReviewTurn(tx, String(row.cid), String(row.bid), String(row.tid));
      expect(ctx.history.some(b => b.turn_id === ctx.turn_id || !prefix.includes(b.candidate_id))).toBe(false);
      if (trial === "snow-memory-1212-a" && n >= 42) turns.set(n, ctx);
      const enabled = memory.apply(ctx);
      const control = await buildStoryContext(index, ctx);
      const prompt = await buildStoryContext(index, enabled);
      const offResult = measure(ctx, control, n);
      const onResult = measure(enabled, prompt, n);
      expect(offResult.cards + offResult.reflections).toBe(0);
      expect(onResult.cards).toBe(enabled.state.host?.episode_recaps?.length ?? 0);
      expect(onResult.reflections).toBe(enabled.state.reflection.length);
      expect(prompt.writer.system === control.writer.system).toBe(true);
      expect(onResult.data.近期经过).toEqual(offResult.data.近期经过);
      expect(onResult.data.旧事原文).toEqual(offResult.data.旧事原文);
      // All three transcripts fit the 20k window without dropping a turn.
      expect(onResult.stats.recent).toBe(Math.min(16, ctx.history_moments!.length));
      if ([43, 52, 60].includes(n)) {
        checkpoints.push(checkpoint(trial, n, ctx, prefix, offResult, onResult));
        if (n === 43 && trial === "snow-memory-1212-a") {
          const evidence = onResult.data.旧事原文![0]!.blocks.map(b => b.text).join("");
          expect(evidence).toMatch(/过得还好么.*还没答呢.*欠你一句实话.*记账/su);
        }
      }
      await checkPublic(tx, ctx, enabled, prefix);
      off.push(offResult.stats);
      on.push(onResult.stats);
      // The current prefix can create a card only for a later request.
      await memory.advance(enabled, prompt.excluded);
    }
    expect(checkpoints).toHaveLength(3);
    expect(checkpoints.some(c => c.on > c.off)).toBe(true);
    if (turns.size) {
      const sources = await checkPaperEvidence(turns, prior);
      const debt = await reviewStoryContext(index, turns.get(43)!, { recall: { audience: "pianpian", sources } });
      if (debt.status !== "ready") throw new Error(debt.status);
      // The offline, uncapped history can fit the entire conversation.
      // Its recall must deduplicate blocks already present in recent history.
      const recent = new Set(debt.recent.candidateIds);
      const recalled = debt.recall?.groups.flatMap(g => g.blocks) ?? [];
      for (const source of sources.filter(s => s.topic === "debt")) {
        expect(recalled.filter(b => b.block_id === source.block_id)).toHaveLength(recent.has(source.candidate_id) ? 0 : 1);
      }
      expect(debt.spare).toBeGreaterThanOrEqual(0);
    }
    console.log("WRITER_CHECK " + JSON.stringify({ trial, on: summarize(on), off: summarize(off), checkpoints }));
    combined.off.push(...off);
    combined.on.push(...on);
  } finally {
    db.close();
  }
});
