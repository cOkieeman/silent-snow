import { afterEach, beforeEach, expect, it } from "vitest";
import type { HostChange, NarrativeProposal } from "@xueluo/contracts/internal";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { createDevelopmentGameRuntime } from "../../packages/engine/src/index.js";
import { loadBranch, loadCandidate } from "../../packages/engine/src/runtime/projection.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let db: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { db = await createSqliteSandbox(); });
afterEach(async () => { await db.dispose(); });

const opening = "你和林翩翩在街边商量往后碰头的地方。";
function appointment(place: string) {
  return {
    location_label: place, visibility: "face_to_face", identified: true,
    notes: ["递信人只在" + place + "外等候"],
    facts: ["碰头处定在" + place],
    memories: [{ npc: "pianpian", shared: true, fact: "两人说好在" + place + "相见" }],
  } satisfies HostChange;
}
const a = appointment("石桥");
const b = appointment("茶室");
const publicRecord = (fact: string) => ({ facts: [fact], memories: [{ npc: "pianpian", fact, shared: true }] });
const records = [{ ...a, minutes: 60 }, { ...b, minutes: 28 * 60 }, { ...a, minutes: 6 * 60 }];

type Prompt = {
  主持记录: { notes: string[]; 待办事项?: string[] };
  知宥已知事实: string[];
  前情纪要: string[];
  幕后人物记忆: { 她已听到或见到: string[] };
  近期经过: unknown[];
};

function expectOrder(prompt: Prompt, earlier: typeof a, latest: typeof a) {
  function ordered(field: string, values: string[], first: string, last: string) {
    expect.soft(values, field).toContainEqual(expect.stringContaining(first));
    expect.soft(values.at(-1), field).toEqual(expect.stringContaining(last));
  }
  ordered("主持私记", prompt.主持记录.notes, earlier.notes[0]!, latest.notes[0]!);
  ordered("知宥已知事实", prompt.知宥已知事实, earlier.facts[0]!, latest.facts[0]!);
  const heard = earlier.memories[0]!.fact;
  const current = latest.memories[0]!.fact;
  ordered("前情纪要", prompt.前情纪要, heard, current);
  ordered("翩翩所知", prompt.幕后人物记忆.她已听到或见到, heard, current);
}

const narration = (text: string) => [{ kind: "narration" as const, text }];
async function session() {
  const secrets = memorySecrets();
  let sqlite = db.open();
  const prompts: string[] = [];
  const replies: unknown[] = [];
  const http = { async request(req: HttpRequest) {
    prompts.push(JSON.parse(req.body!).messages[1].content);
    if (!replies.length) throw new Error("Unexpected extra model request");
    return { status: 200, headers: {}, text: JSON.stringify({ choices: [
      { finish_reason: "stop", message: { content: JSON.stringify(replies.shift()) } },
    ] }) };
  } };
  const start = () => createDevelopmentGameRuntime({ sqlite, http, secrets, storySource });
  let game = await start();
  await game.saveModelConfig({ provider: "openai_compatible", model: "test", base_url: "https://example.test",
    api_key: "synthetic-test-only" });
  let snapshot = await game.createCustomCheckpointCampaign({
    month: 2, day: 12, time_of_day: "上午", location: "city_street", location_label: "街边",
    visibility: "face_to_face", identity_known: true, relationships: "none", opening_premise: opening,
  });
  const cid = snapshot.campaign_id;
  async function saved() {
    return new SqliteRepository(sqlite).transaction(async tx => {
      const branch = await loadBranch(tx, cid, snapshot.branch_id);
      const changes: HostChange[] = [];
      for (const id of branch.history) {
        const candidate = await loadCandidate(tx, cid, id);
        for (const event of candidate.events) {
          if (event.type !== "host_recorded") continue;
          const { notes, facts, memories } = event.change;
          if (notes?.length || facts?.length || memories?.length) changes.push(event.change);
        }
      }
      return { state: branch.state, changes };
    });
  }
  async function reopen() {
    const before = await saved();
    await sqlite.close();
    sqlite = db.open();
    game = await start();
    expect(await game.getPlayerState(cid)).toEqual(snapshot);
    expect(await saved()).toEqual(before);
  }
  async function turn(text: string, blocks: NarrativeProposal["blocks"], change?: HostChange, repair?: string) {
    const index = prompts.length;
    replies.push({ blocks, ruling: change && { ...change, suggested_actions: [] } });
    if (repair) replies.push({ blocks: narration(repair), ruling: { suggested_actions: [] } });
    const sent = await submit(game, snapshot, {
      command_type: change ? "player_action" : "ooc_question", payload: { text },
    });
    const result = await waitTurn(game, cid, sent.turn_id!, t => t.phase === "failed" || t.phase === "committed");
    expect(result.phase).toBe("committed");
    expect(prompts).toHaveLength(index + (repair ? 2 : 1));
    snapshot = await game.getPlayerState(cid);
    if (repair) {
      expect(snapshot.latest_blocks.at(-1)?.text).toBe(repair);
      const trace = await game.getLastTurnTrace(cid);
      expect(trace?.repair_attempts?.some(step => step.reason.includes("Private narrative material"))).toBe(true);
    }
    return { turn: sent.turn_id!, prompt: JSON.parse(prompts[index]!) as Prompt };
  }
  async function backTo(turn_id: string) {
    const branch = snapshot.branch_id;
    snapshot = (await submit(game, snapshot, { command_type: "backtrack_to_turn", payload: { turn_id } })).snapshot;
    expect(snapshot.branch_id).not.toBe(branch);
  }
  const recall = async () => (await turn("往后咱们在哪儿碰头？", narration("她指了指手中的字条。"), {})).prompt;
  async function checkExport() {
    const novel = await game.exportNovelMarkdown(cid, snapshot.branch_id);
    expect(novel + JSON.stringify(snapshot)).not.toMatch(/【待办·|【已结·|递信人只在|轮末记/u);
    expect(await game.importSaveArchive(await game.exportSaveArchive(cid))).toMatchObject({ ok: true });
  }
  return { saved, turn, backTo, reopen, recall, checkExport };
}

async function playRevisions() {
  const run = await session();
  await run.turn("咱们就约在石桥吧。", narration("她折好一只纸燕，点头应下。"), records[0]!);
  expect((await run.saved()).state.calendar?.clock).toMatchObject({ date: { day: 12 }, minute_of_day: 10 * 60 });
  const tea = await run.turn("次日下午，我和她到茶室，商量改在此处。", narration("她把新约写在纸燕背面。"), records[1]!);
  const last = await run.turn("当晚回到石桥，我提议还是照旧。", narration("她将纸燕翻回正面，说定还在老地方。"), records[2]!);
  expectOrder(last.prompt, a, b);
  return { run, tea };
}

it("presents the repeated agreement last after reopening, without rewriting facts, memories or earlier turns", async () => {
  const { run, tea } = await playRevisions();
  await run.reopen();
  const original = await run.saved();
  expect(original.changes).toEqual(records);
  expect(original.state.calendar?.clock).toMatchObject({ date: { day: 13 }, minute_of_day: 20 * 60 });
  // Notes are an ordered log. The three knowledge lists retain their saved first-insertion order.
  expect(original.state.host?.notes).toEqual([...a.notes, ...b.notes, ...a.notes]);
  expect(original.state.facts).toEqual([opening, ...a.facts, ...b.facts]);
  const known = [a.memories[0]!.fact, b.memories[0]!.fact];
  expect(original.state.knowledge.pianpian).toEqual(known);
  expect(original.state.shared_knowledge).toEqual(known);
  const remembered = await run.recall();
  expectOrder(remembered, b, a);
  expect(remembered.主持记录.notes.map(note => note.replace(/^【[^】]*】/u, ""))).toEqual(original.state.host?.notes);
  expect(await run.saved()).toEqual(original);

  await run.backTo(tea.turn);
  await run.reopen();
  const fork = await run.saved();
  expect(fork.changes).toEqual(records.slice(0, 2));
  expect(fork.state.calendar?.clock).toMatchObject({ date: { day: 13 }, minute_of_day: 14 * 60 });
  const prompt = await run.recall();
  expectOrder(prompt, a, b);
  expect(JSON.stringify(prompt)).not.toContain("纸燕翻回正面");
  expect(await run.saved()).toEqual(fork);
});

it.each([
  { count: 8, window: "the writer prompt" },
  { count: 16, window: "the entire 180,000-character history window" },
])("keeps the latest agreement outside $window, ignoring an OOC counterproposal", async ({ count }) => {
  const { run } = await playRevisions();
  const before = await run.saved();
  const ooc = await run.turn("场外假设改到榆钱胡同呢？", [{ kind: "ooc_answer", text: "榆钱胡同只是一个假设。" }]);
  expect(ooc.prompt.知宥已知事实.slice(-2)).toEqual([...b.facts, ...a.facts]);
  expect(JSON.stringify(ooc.prompt)).not.toMatch(/主持记录|幕后人物记忆|递信人/u);
  expect(await run.saved()).toEqual(before);
  // Simulate a pathological turn larger than all available space. The next
  // short exchange must stay intact, without a fragment of the oversized one.
  const rain = narration("细雨打着窗纸。".repeat(2000))[0]!;
  const rainTurn = await run.turn("我坐下听雨。", Array.from({ length: count }, () => rain), {});
  expect(JSON.stringify(rainTurn.prompt)).not.toContain("榆钱胡同");
  const next = await run.turn("我还是听雨。", narration("细雨打着窗纸，渐渐小了。"), {});
  expect(next.prompt.近期经过).toEqual([]);
  await run.reopen();
  const prompt = await run.recall();
  const history = JSON.stringify(prompt.近期经过);
  expect(history).toContain("细雨打着窗纸，渐渐小了。");
  expect(history).not.toContain("我坐下听雨。");
  expect(history).not.toMatch(/纸燕|石桥|茶室/u);
  expect(JSON.stringify(prompt)).not.toContain("榆钱胡同");
  expectOrder(prompt, b, a);
  expect(await run.saved()).toEqual(before);
});

it("uses the last confirmation even when only it remains inside the raw history window", async () => {
  const run = await session();
  await run.turn("咱们先约在石桥。", narration("她点了头。"), a);
  await run.turn("改到茶室行不行？", narration("她答应了。"), b);
  const rain = narration("细雨打着窗纸。".repeat(2000))[0]!;
  await run.turn("我坐下听雨。", Array.from({ length: 16 }, () => rain), {});
  await run.turn("还是石桥吧。", narration("她应了声好。"), a);
  await run.reopen();
  expectOrder(await run.recall(), b, a);
  const ooc = await run.turn("最后约在哪？", [{ kind: "ooc_answer", text: "石桥。" }]);
  expect(ooc.prompt.知宥已知事实.slice(-2)).toEqual([...b.facts, ...a.facts]);
});

it("tracks an explicit matter across a return, an unrelated errand, settlement and a fork", async () => {
  const run = await session();
  const bridge = "【待办·会面】卯正到石桥东头";
  const tea = "【待办·会面】卯正到茶室门口";
  const errand = "【待办·还伞】石桥旁还伞";
  const done = "【已结·会面】两人已碰头";
  const note = (text: string) => expect.stringContaining(text);
  await run.turn("明儿就约在石桥。", narration("她点了下头。"), { notes: [bridge, errand] });
  const revised = await run.turn("改在茶室？", narration("她应了声好。"), { notes: [tea], minutes: 24 * 60 });
  await run.turn("我想还是老地方好。", narration("她点头答应。"), { notes: [bridge], minutes: 11 * 60 });
  await run.reopen();
  const current = await run.recall();
  expect(current.主持记录.待办事项).toEqual([note(errand), note(bridge)]);
  expect(current.主持记录.待办事项?.[1]).toContain("二月十三");
  expect(current.主持记录.notes).toEqual([]);
  expect(current.幕后人物记忆.她已听到或见到).toEqual([]);
  await run.turn("我赶去见她。", narration("她正倚着栏杆。"), { notes: [done] });
  expect((await run.recall()).主持记录).toMatchObject({ notes: [note(done)], 待办事项: [note(errand)] });
  expect((await run.saved()).state.host?.notes).toEqual([bridge, errand, tea, bridge, done]);
  await run.checkExport();
  await run.backTo(revised.turn);
  await run.reopen();
  expect((await run.recall()).主持记录).toMatchObject({ notes: [], 待办事项: [note(errand), note(tea)] });
});

it("keeps a private answer out of her recollection until told, without rejecting her own guess", async () => {
  const run = await session();
  const question = "翩翩问知宥小时候在哪里看灯，他答应下次再说";
  const answer = "小时候看的是家里的小油灯";
  const heard = (fact: string) => ({ npc: "pianpian", shared: true, fact });
  await run.turn("这桩旧事，下回再说吧。", narration("她应了声好。"), { memories: [heard(question)] });
  await run.turn("我独自回店。", narration("你回房坐下。"), { visibility: "offstage" });
  await run.turn("我想起小时候的灯。", narration("你靠着窗出神。"),
    { facts: [answer], notes: ["【待办·灯下旧事】翩翩还在等答复，知宥独自想起小油灯"] });
  const meet = await run.turn("我去桥上见她。", narration("她靠在石栏旁。"), { visibility: "face_to_face", identified: true });
  const before = await run.turn("你猜猜？", [{ kind: "dialogue", speaker: "pianpian", text: "我猜在家里，对不对？" }], {});
  expect(before.prompt.知宥已知事实.at(-1)).toContain(answer);
  expect(before.prompt.主持记录.待办事项?.[0]).toContain("小油灯");
  expect(before.prompt.幕后人物记忆.她已听到或见到).toEqual([expect.stringContaining(question)]);
  expect(JSON.stringify(before.prompt.前情纪要)).not.toContain("小油灯");
  await run.turn("是家里的小油灯。", narration("她听完笑了。"),
    { memories: [heard(answer)], notes: ["【已结·灯下旧事】知宥已亲口作答"] });
  const after = await run.recall();
  expect(after.幕后人物记忆.她已听到或见到.at(-1)).toContain(answer);
  expect(after.主持记录.待办事项).toBeUndefined();
  await run.backTo(meet.turn);
  await run.reopen();
  const fork = await run.recall();
  expect(fork.幕后人物记忆.她已听到或见到).toEqual([expect.stringContaining(question)]);
  expect(fork.主持记录.待办事项?.[0]).toContain("小油灯");
});

it("does not let a matter header turn an undisclosed private note into a public fact", async () => {
  const run = await session();
  const secret = "递信人已悄悄将暗号换成青燕";
  await run.turn("等信。", narration("门外没有动静。"), { notes: ["【待办·递信】" + secret] });
  await run.turn("我看了看她。", narration("她正望着街口。"), publicRecord(secret), "她把手里的纸燕收了起来。");
  expect((await run.saved()).state.facts).not.toContain(secret);
});

it.each(["earlier", "same turn"])("accepts a repeated public agreement despite an identical private note (%s)", async when => {
  const run = await session();
  const bridge = "两人相约在石桥东头见面";
  const tea = "两人相约在茶室门前见面";
  const first = publicRecord(bridge);
  const revised = { ...publicRecord(tea), notes: [when === "earlier" ? bridge : "【待办·会面】已换到茶室"] };
  const confirmed = when === "earlier" ? first : { ...first, notes: ["【待办·会面】" + bridge] };
  await run.turn("在石桥见，好不好？", narration("她朝东头点了点。"), first);
  await run.turn("咱们换成茶室吧。", narration("她在纸上改了几个字。"), revised);
  await run.reopen();
  // Only internal records repeat the earlier words. No verbatim quote in this turn's dialogue.
  await run.turn("还是照最早的约定吧。", narration("她答应了。"), confirmed);
  expect((await run.saved()).changes).toEqual([first, revised, confirmed]);
  expect((await run.recall()).知宥已知事实.at(-1)).toContain(bridge);
});

it("orders only the records reconfirmed for each person, even if they once knew identical words", async () => {
  const run = await session();
  const both = (fact: string) => ({ memories: [
    { npc: "pianpian", fact, shared: true }, { npc: "guard", fact, shared: true },
  ] });
  const bridge = "次日卯正约在石桥东头";
  const tea = "次日卯正改在茶室门口";
  await run.turn("在石桥见。", narration("两人都答应了。"), both(bridge));
  await run.turn("改在茶室吧。", narration("两人都点头。"), both(tea));
  await run.turn("我只告诉守卫，仍去石桥。", narration("他收好口信。"),
    { memories: [{ npc: "guard", fact: bridge, shared: true }] });
  const prompt = await run.recall();
  expect(prompt.幕后人物记忆.她已听到或见到.at(-1)).toContain(tea);
  expect(prompt.幕后人物记忆).toMatchObject({ 当值守卫所知: [expect.stringContaining(tea), expect.stringContaining(bridge)] });
});

it.each(["previous", "current", "current matter"])("rejects a first disclosure of a %s private note even if proposed as shared", async when => {
  const run = await session();
  const secret = "递信人已悄悄将暗号换成青燕";
  const prior = when === "previous" ? { notes: [secret] } : {};
  await run.turn("我在檐下等着。", narration("门外没有动静。"), prior);
  await run.reopen();
  const before = await run.saved();
  const disclosure = { ...publicRecord(secret), ...(when === "previous" ? {} : {
    notes: [when === "current" ? secret : "【待办·递信】" + secret],
  }) };
  await run.turn("我看了看她。", narration("她正望着街口。"), disclosure, "她把手里的纸燕收了起来。");
  expect(await run.saved()).toEqual(before);
});
