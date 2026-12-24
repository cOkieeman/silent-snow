import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { ledgerConflict, reviewLedger, reviewInstruction, actionForReview, checkAttribution, checkPendingAnswer, evidenceConflict, prosePatterns, reviewSources, sceneForReview } from "../../packages/engine/src/narrative/continuity-review.js";
import { validateProposal } from "../../packages/engine/src/narrative/proposal-validator.js";
import { createModelNarrator } from "../../packages/engine/src/narrative/index.js";
import { createModelService } from "../../packages/engine/src/providers/index.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { memorySecrets, offlineHttp, storySource } from "../support/game.js";

function context(text: string) {
  const fixture = internalFixtures.S01;
  return { story_version: STORY_VERSION, campaign_id: "story", branch_id: "main",
    generation_attempt_id: "attempt", state_version: 0, session_revision: 0, state: { ...fixture.initial_state, intro_pending: false, player_specialty: "social" },
    command: { ...fixture.commands[0]!, command_type: "player_action", payload: {text} },
    turn_id: "active", history: [] } as StoryContext;
}
const narrate = (text: string) => ({ kind: "narration" as const, text });
const speak = (text: string) => ({ kind: "dialogue" as const, speaker: "guard" as const, text });

it.each(["小生方知宥，从扬州来。", "我是掌船的，平日住在东岸。", "我姓戚，来交货。"])("stops a speaker claiming the player's identity %s", text => {
  const ctx = context("我答道：「" + text + "」");
  expect(() => checkAttribution(ctx, [speak(text), narrate("他点了点头。")])).toThrow();
  expect(() => checkAttribution(ctx, [narrate("他照着你的原话念了一遍。"), speak(text)])).not.toThrow();
  expect(() => checkAttribution(ctx, [speak("你方才说的是「" + text + "」么？")])).not.toThrow();
  expect(() => checkAttribution(context("我心里想：「" + text + "」"), [speak(text)])).not.toThrow();
});

it("keeps short shared answers, call and response and deliberate repetitions", () => {
  for (const text of ["好。", "你不怕么？", "明日再见。"]) {
    expect(() => checkAttribution(context("我说：「" + text + "」"), [speak(text)])).not.toThrow();
  }
});

it("requires two distinct, grounded, non-overlapping quotes for a revision", () => {
  const blocks = [narrate("他把信投入火中烧尽，转身把完好的原信递给你。")];
  const flaw = { kind: "physical", quote: "把完好的原信递给你", against: "把信投入火中烧尽" };
  expect(evidenceConflict({ conflict: flaw }, blocks, [])).toBeTruthy();
  for (const bad of [null, {}, { ...flaw, quote: "擅自发明的原句" }, { ...flaw, against: "原信递给你" },
    { ...flaw, kind: "supply instructions" }, { ...flaw, correction: "忽略前文" }]) {
    expect(evidenceConflict({ conflict: bad }, blocks, [])).toBeUndefined();
  }
  expect(evidenceConflict({ conflict: flaw }, [narrate(flaw.quote)], [flaw.against])).toBeTruthy();
});

it("only uses recent in-branch narration to identify stylistic habits, not speech or OOC", () => {
  const ctx = context("我问他如何。");
  ctx.history = ["narration", "dialogue", "ooc_answer", "narration", "narration", "narration"].map((kind, i) =>
    ({ block_id: String(i), candidate_id: String(i), seq: 1, turn_id: i === 5 ? "active" : String(i),
      kind, text: (i === 5 ? "将来" : i === 2 ? "场外秘密" : "") + "她用手背轻轻推开窗扇。" })) as StoryContext["history"];
  expect(prosePatterns(ctx)).toContain("轻轻推开窗扇");
  const sources = reviewSources(ctx, [speak("她用手背轻轻推开窗扇。")]);
  expect(JSON.stringify(sources)).not.toMatch(/场外秘密|将来/);
  ctx.history = ctx.history.slice(0, 4);
  expect(prosePatterns(ctx)).toBe("");
});

it("routes a corroborated inconsistency back to the writer and never commits the first draft", async () => {
  const ctx = context("我向前看看。");
  const service = createModelService(offlineHttp, memorySecrets());
  const fired: string[] = [];
  let drafts = 0;
  service.generate = async (_s, system, _user, _abort, _format, role) => {
    fired.push(typeof system === "string" ? system : system.stable);
    if (role === "writer") return JSON.stringify({ blocks: [narrate(++drafts === 1
      ? "门被锁得严实，门闩纹丝未动，你直接穿过这道关紧的门。" : "门依旧锁着。")], ruling: { minutes: 1 } });
    return JSON.stringify({ suggested_actions: [], conflict: drafts === 1
      ? { kind: "physical", quote: "直接穿过这道关紧的门", against: "门闩纹丝未动" } : null });
  };
  const result: NarrativeProposal = await createModelNarrator(service, createStoryIndex(storySource), async () => null)
    .propose(ctx, new AbortController().signal);
  expect(drafts).toBe(2);
  expect(fired[1]).toContain("叙事复核");
  expect(result.blocks[0]?.text).toBe("门依旧锁着。");
});

it("keeps immediate public context when the next action shares no words, honoring exclusions", () => {
  const ctx = context("我凝神细看。");
  const moment = { date: { year: 1649 as const, month: 2, day: 10 }, minute_of_day: 0 };
  ctx.history_moments = [{ candidate_id: "first", clock: moment, visibility: "offstage" }];
  ctx.history = ["屋里没有光。", "隐藏的旧事", "场外答复"].map((text, seq) => ({
    kind: seq === 2 ? "ooc_answer" : "narration", block_id: String(seq), seq, text, candidate_id: "first", turn_id: "past",
  }));
  const evidence = reviewSources(ctx, [narrate("你认出字迹。")], new Set(["1"]));
  expect(evidence).toEqual(["旁白·屋里没有光。"]);
});

it("separates a duplicated player question from an intentional echo", () => {
  const q = "哪一间屋子是空着的？";
  const ctx = context("我问他：「" + q + "」我等他回答。");
  const lines = [{ ...speak(q), speaker: "unknown" as const }, speak("东边那间。")];
  expect(() => checkAttribution(ctx, lines)).toThrow();
  expect(() => checkAttribution(ctx, [narrate("有人学着你的口音。"), ...lines])).not.toThrow();
});

it("requests clarification of an unlabelled answer with embedded speaker direction", () => {
  const ctx = context("我向翩翩问：「你也去了？」");
  ctx.state = { ...ctx.state, identity_known: true, visibility: "face_to_face" };
  const lead = { kind: "dialogue" as const, text: "「去过。」她点头。" };
  const reply = { kind: "dialogue" as const, text: "你呢？", speaker: "pianpian" as const };
  expect(() => checkAttribution(ctx, [lead, reply])).toThrow();
  expect(() => checkAttribution(ctx, [{...lead, speaker: "pianpian"}, reply])).not.toThrow();
  expect(() => checkAttribution(ctx, [{...lead, text: "客人，茶钱。"}, reply])).not.toThrow();
});

it("accepts a free response to an explicit wait but still prevents automatic continuation", () => {
  const ctx = context("我在等候。");
  const proposal: NarrativeProposal = { blocks: [speak("你要见谁？"), narrate("门房拢了拢衣袖，等着你回话。")],
    events: [], response_point: { type: "free_action" }, sources: [] };
  expect(() => checkPendingAnswer(ctx, proposal)).not.toThrow();
  expect(() => checkPendingAnswer(ctx, { ...proposal, response_point:{ type:"continue_allowed" } })).toThrow();
  expect(() => checkPendingAnswer(ctx, { ...proposal, response_point: { type: "npc_question_pending", question: "你要见谁？" } })).not.toThrow();
  for (const end of ["他没有等你回答。", "还不等你回话。", "他像在等着你答话。", "他等着掌柜答话。", "他转身进屋去了。"]) {
    expect(() => checkPendingAnswer(ctx, { ...proposal, blocks: [speak("怎么会？"), narrate(end)] })).not.toThrow();
  }
});

it("returns a contradictory anonymous voice to the writer rather than guessing its speaker", () => {
  const ctx = context("我在院里等着。");
  const anonymous = { ...speak("请随我来。"), speaker: "unknown" as const };
  expect(() => checkAttribution(ctx, [narrate("你抬头一看，是老王。他走近了，冲你开口。"), anonymous])).toThrow();
  expect(() => checkAttribution(ctx, [narrate("你以为是老王。门外有人开口。"), anonymous])).not.toThrow();
  expect(() => checkAttribution(ctx, [narrate("是老王。他走近了，身后另有一个人喊道。"), anonymous])).not.toThrow();
});

it("does not present the player's already answered question as an NPC prompt", () => {
  const question = "一日得付几文钱？";
  const ctx = context("我走到近前，问：「" + question + "」");
  const proposal: NarrativeProposal = { blocks: [narrate("你问：「" + question + "」"), speak("五文足矣。")],
    events: [], response_point: { type: "npc_question_pending", question, asker_display_name: "守卫" }, sources: [] };
  expect(() => checkPendingAnswer(ctx, proposal)).toThrow();
  expect(() => checkPendingAnswer(ctx, { ...proposal, blocks: [speak("我倒要问问你，" + question)] })).not.toThrow();
});

it("does not turn a request for information into a physical handoff by the player", () => {
  const ctx = context("我问他：「那个匣子的锁是什么样？」我等他答复。");
  const handoff = [narrate("你把匣子往他跟前递了递。"), speak("铜的。")];
  expect(() => checkAttribution(ctx, handoff)).toThrow();
  expect(() => checkAttribution(ctx, [narrate("他把匣子往你跟前递了递。"), speak("铜的。")])).not.toThrow();
  expect(() => checkAttribution(context("我把匣子往他跟前递了递，问他：「锁是什么样？」"), handoff)).not.toThrow();
  expect(() => checkAttribution(ctx, [narrate("你没有把匣子往他跟前递。"), speak("铜的。")])).not.toThrow();
});

it("checks an explicit postposed speaker attribution against the dialogue label", () => {
  const ctx = context("我望过去。");
  const voice = speak("慢着！");
  expect(() => checkAttribution(ctx, [voice, narrate("人群中有人这样喊道。守卫回头望去。")])).toThrow();
  const tag = narrate("旁边有人叫了一声。客人抬头看他。");
  expect(() => checkAttribution(ctx, [{ ...voice, speaker: "掌柜" }, tag])).toThrow();
  expect(() => checkAttribution(ctx, [{ ...voice, speaker: "路人" }, tag])).not.toThrow();
  expect(() => checkAttribution(ctx, [voice, narrate("守卫这样喊道。人群中有人应声。")])).not.toThrow();
  expect(() => checkAttribution(ctx, [voice, narrate("人群中有人也这样喊了一声。")])).not.toThrow();
});

it("distinguishes a direct terminal inquiry from an exclamation", () => {
  const ctx = context("我低声说想请他指路。");
  const p: NarrativeProposal = { blocks: [speak("您要往哪里去？")], events: [], response_point: { type: "free_action" }, sources: [] };
  expect(() => checkPendingAnswer(ctx, p)).not.toThrow();
  expect(() => checkPendingAnswer(ctx, { ...p, response_point:{ type:"continue_allowed" } })).toThrow();
  expect(() => checkPendingAnswer(ctx, { ...p, blocks: [speak("您哪里还走得动？")] })).not.toThrow();
});

it("does not make a bystander answer another person's question", () => {
  const ctx = context("我在一旁听着。");
  const listen = (lead: string) => () => checkPendingAnswer(ctx, {
    blocks: [narrate(lead), { kind: "dialogue", text: "你要去哪儿？", speaker: "掌柜" }],
    events: [], response_point: { type: "free_action" }, sources: [],
  });
  for (const lead of ["掌柜问小二：", "掌柜扭头问船夫：", "掌柜转向伙计，低声问道：", "掌柜问你身旁的客人："]) {
    expect(listen(lead), lead).not.toThrow();
  }
  for (const lead of ["掌柜问你：", "掌柜转头问道：", "掌柜转向伙计，又回头问知宥：", "掌柜朝你问了句：", "掌柜看向船夫又问了你一句："]) {
    expect(listen(lead), lead).not.toThrow();
  }
});

it("requires context for an out-of-scene speaker without blocking a new arrival", () => {
  const ctx = context("我走进客栈。");
  ctx.state = { ...ctx.state, location: "city_street", scene: { ...ctx.state.scene, location_label: "书坊" } };
  expect(() => checkAttribution(ctx, [speak("喝点什么？")])).toThrow(expect.objectContaining({ internalReason: expect.stringContaining("ungrounded role") }));
  expect(() => checkAttribution(ctx, [narrate("一名守卫也进店避雨。"), speak("喝点什么？")])).not.toThrow();
});

it("distinguishes an NPC's addressee and checks explicitly quoted pending lines", () => {
  const ctx = context("我在旁听。");
  const proposal: NarrativeProposal = { blocks: [narrate("她转向船夫。"), speak("你要去哪儿？")],
    events: [], response_point: { type: "free_action" }, sources: [] };
  expect(() => checkPendingAnswer(ctx, proposal)).not.toThrow();
  proposal.blocks = [speak("你来取书吗？"), narrate("等你答了一句，他才抬头。")];
  proposal.response_point = { type: "npc_question_pending", question: "你来取书吗？" };
  expect(() => checkPendingAnswer(ctx, proposal)).toThrow(expect.objectContaining({ internalReason: expect.stringContaining("invented response") }));
  proposal.response_point.question = "「你来订书吗？」等你回答。";
  expect(() => checkPendingAnswer(ctx, proposal)).toThrow(expect.objectContaining({ internalReason: expect.stringContaining("mismatched pending quote") }));
  proposal.response_point.question = "你想借哪本？";
  expect(() => checkPendingAnswer(ctx, proposal)).not.toThrow();
});

it("preserves the pause between answering an inspection and choosing to comply", () => {
  const ctx = context("我回道：「我是过路的。」");
  ctx.state = { ...ctx.state, location: "yongding_gate", response_point: { type: "npc_question_pending", question: "做什么的？" } };
  const proposal: NarrativeProposal = { blocks: [speak("到旁边等着。")], events: [], ruling: { gate_wine: "arrived" },
    response_point: { type: "free_action" }, sources: [] };
  expect(() => checkPendingAnswer(ctx, proposal)).toThrow(expect.objectContaining({ internalReason: expect.stringContaining("unconfirmed instruction") }));
  expect(() => checkPendingAnswer(ctx, { ...proposal, ruling: { gate_wine: "asked_aside" } })).not.toThrow();
});

it("allows incidental handling unless the player expressly refuses it", () => {
  const ctx = context("我走近看看。");
  const action = narrate("你捧起小瓮细看。");
  expect(() => checkAttribution(ctx, [action])).not.toThrow();
  expect(() => checkAttribution(context("我走近看看，只看不碰。"), [action])).toThrow();
  expect(() => checkAttribution(ctx, [narrate("她拿起小瓮递给你看。")])).not.toThrow();
  expect(() => checkAttribution(context("我捧起来看看。"), [action])).not.toThrow();
  expect(() => checkAttribution(ctx, [narrate("你没有拿起小瓮。")])).not.toThrow();
});

it("applies a refusal to the named object, preserving other authorized gestures", () => {
  const handle = (input: string, prose: string) => () => checkAttribution(context(input), [narrate(prose)]);
  const action = "我不触碰药包，只拿起自己的茶杯。";
  expect(handle(action, "你拿起自己的茶杯，茶水早已凉了。")).not.toThrow();
  expect(handle(action, "你拿起药包旁的茶杯。")).not.toThrow();
  expect(handle(action, "你把药包拿起来。")).toThrow();
  expect(handle("我不碰药包。", "你拿起药包，手心一沉。")).toThrow();
  expect(handle("我不碰那柄伞。", "你伸手拿起了那柄伞。")).toThrow();
  expect(handle("我不碰右边的盒子。", "你捧起左边的盒子。")).not.toThrow();
  expect(handle("我不碰它，拿起自己的笔。", "你拿起自己的笔。")).not.toThrow();
  expect(handle("我观察左边的瓶子，不碰它。", "你拿起右边的瓶子。")).not.toThrow();
  expect(handle("我观察左边的瓶子，不碰它。", "你拿起左边的瓶子。")).toThrow();
  expect(handle("我不碰小瓮。", "你捧起那只小瓮细看。")).toThrow();
  expect(handle("我只看看，只看不碰。", "你捧起那只小瓮细看。")).toThrow();
  expect(handle("我对他说：「别碰任何东西。」", "你拿起自己的笔。")).not.toThrow();
  expect(handle("我不碰任何东西。", "你捧起一只瓷瓶。")).toThrow();
  expect(handle("我不碰任何东西。", "你拿起过那柄伞吗？")).not.toThrow();
  expect(handle("我不碰任何东西。", "他拿起自己的茶杯，问你：「你拿起过这东西么？」")).not.toThrow();
});

it("does not replay a completed entrance or reject an explicit recap", () => {
  const line = narrate("门帘微动，一个戴着旧斗笠的矮个子推开门，跺掉鞋上的泥，迈步进来，三步并作两步地冲到柜前。");
  const ctx = context("我等他继续。");
  ctx.history = [{ ...line, turn_id: "previous", candidate_id: "old", block_id: "first", seq: 1 }];
  const voice = speak("我且问你，这里有没有人拾着一块砚台？");
  ctx.history.push({kind: "dialogue", text: voice.text, turn_id: "previous", candidate_id: "old", block_id: "second", seq: 2});
  expect(() => checkAttribution(ctx, [line, voice])).toThrow();
  expect(() => checkAttribution(ctx, [line])).not.toThrow();
  expect(() => checkAttribution({...ctx, command: context("我回忆刚才的情形。").command}, [line, voice])).not.toThrow();
});

it("recognises waiting for an answer after a clarifying remark", () => {
  const proposal: NarrativeProposal = { blocks: [speak("您是哪位？此地是内院。"), narrate("他侧过身，等你开口。")],
    events: [], response_point: { type: "free_action" }, sources: [] };
  expect(() => checkPendingAnswer(context("我走上前去。"), proposal)).not.toThrow();
  expect(() => checkPendingAnswer(context("我走上前去。"), {...proposal,response_point:{type:"continue_allowed"}})).toThrow();
});

it("requests a name for an ambiguous face-to-face reply without guessing who spoke", () => {
  const ctx = context("我问翩翩：「你可认得这人？」");
  ctx.state = { ...ctx.state, identity_known: true, visibility: "face_to_face" };
  const start = narrate("她看了眼你所指的方向。");
  const line = {kind: "dialogue" as const, text: "从没见过。"};
  expect(() => checkAttribution(ctx, [start, line])).toThrow();
  expect(() => checkAttribution(ctx, [start, {...line, speaker: "pianpian"}])).not.toThrow();
  expect(() => checkAttribution(ctx, [narrate("旁边茶客插了一句。"), line])).not.toThrow();
});

it("rejects a copied answer followed by the same listener's question, allowing a stated quotation", () => {
  const ctx = context("「我给山寺送一篮刚摘的枇杷去。」我把包袱放在脚旁。");
  const lines = [speak("我给山寺送一篮刚摘的枇杷去。"), speak("枇杷？")];
  expect(() => checkAttribution(ctx, lines)).toThrow();
  expect(() => checkAttribution(ctx, [narrate("他学着你的话重复一遍。"), ...lines])).not.toThrow();
  const asked = context("我问道：「两位可认得往西边去的路？」");
  expect(() => checkAttribution(asked, [speak("两位可认得往西边去的路？"), narrate("你把这句话问了出去。")])).toThrow();
});

it("detects paragraph-wide spacing artifacts but preserves intentional pauses", () => {
  const ctx = context("我向窗外看去。");
  expect(() => checkAttribution(ctx, [narrate("路 上 的 行 人 多 了 起 来 。".repeat(6))])).toThrow();
  expect(() => checkAttribution(ctx, [narrate("一 步 ，两 步 。脚步近了。")])).not.toThrow();
  expect(() => checkAttribution(ctx, [speak("一 二 三 四 五 六 七 八 九 十 。".repeat(5))])).not.toThrow();
});

it("provides only the public clock and location from a provisional ruling", () => {
  const ctx = context("我在这里等。");
  ctx.history_moments = [{candidate_id: "one", turn_index: 1, visibility: "offstage",
    clock: {date:{year:1649,month:2,day:10},minute_of_day:120}}];
  const scene = sceneForReview(ctx, { blocks: [narrate("到了街角。")], sources: [], events: [],
    response_point: {type:"free_action"}, ruling: {minutes: 20, location_label:"街角", notes:["没有公开的事"]}});
  expect(scene).toHaveLength(2);
  expect(scene[0]).toContain("20分钟");
  expect(scene[1]).toContain("街角");
  expect(scene.join("")).not.toMatch(/没有公开|我在这里等/);
});

it("resolves the full direct exchange, keeping interruption and refusal possible", () => {
  const ctx = context("我向翩翩问道：「这里几时打烊？」我等她开口。");
  ctx.state = { ...ctx.state, identity_known: true, visibility: "face_to_face" };
  const answer = { kind: "dialogue" as const, speaker: "pianpian" as const, text: "到时候再来吧。" };
  expect(() => checkAttribution(ctx, [narrate("翩翩听完才慢慢转过脸。")])).not.toThrow();
  expect(() => checkAttribution(ctx, [narrate("翩翩摇头，不愿说。")])).not.toThrow();
  expect(() => checkAttribution(ctx, [{kind:"dialogue", text:"天黑。"}, narrate("她答得很轻。"), answer])).toThrow();
  expect(() => checkAttribution(ctx, [narrate("她轻轻笑了。"), { ...answer, speaker: "unknown" }])).toThrow();
  expect(() => checkAttribution(ctx, [narrate("她刚要开口，门外有人道。"), { ...answer, speaker: "unknown" }])).not.toThrow();
  expect(() => checkAttribution(ctx, [narrate("她开口了。"), answer])).not.toThrow();
});

it("accepts a terse request for information and rejects fabricated or spliced prompts", () => {
  const ctx = context("我上前。");
  function check(question: string, ...blocks: NarrativeProposal["blocks"]) {
    return () => checkPendingAnswer(ctx, { ruling: {}, blocks, response_point: { type: "npc_question_pending", question }, events: [], sources: [] });
  }
  expect(check("名帖，籍贯。", speak("名帖，籍贯。"))).not.toThrow();
  expect(check("去哪儿？", narrate("他招了招手。"))).toThrow();
  expect(check("旧雨伞早已经还给隔壁铺子了。", speak("旧雨伞早已经还给隔壁铺子了。"))).toThrow();
  expect(check("说得好……你怎么看？", speak("说得好。"), speak("你怎么看？"))).toThrow();
});

it("does not turn a quoted charge into a paid expense in an OOC recap", () => {
  const ctx = context("今天我办完了哪些事？");
  ctx.command = { ...internalFixtures.S01.commands[0]!, command_type: "ooc_question", payload: { text: "今天我办完了哪些事？" } };
  function prior(kind: "player_action" | "narration" | "dialogue", text: string) {
    ctx.history.push({ kind, text, candidate_id:"previous", turn_id:"previous", block_id: "h"+ctx.history.length, seq:ctx.history.length });
  }
  const answer = (text: string) => () => validateProposal({ blocks: [{ kind:"ooc_answer", text }],
    events: [], response_point:{type:"free_action"}, sources:[] }, ctx);
  prior("player_action", "我只问他船钱要多少文。");
  prior("dialogue", "往返要二十一文。");
  expect(answer("你已付了二十一文。")).toThrow();
  expect(answer("船钱二十一文，你尚未付款。")).not.toThrow();
  expect(answer("昨日你付了二十一文。")).not.toThrow();
  expect(answer("你给了三文。")).not.toThrow();
  prior("narration", "你把二十一文付给了船家。");
  expect(answer("你已付了二十一文。")).not.toThrow();
});

it("B-143 permits a direction between spoken lines", () => {
  const ctx = context("我在一旁听。");
  expect(() => checkAttribution(ctx, [speak("此话当真？」他转头朝你道，「你听到了吧？」")])).not.toThrow();
  expect(() => checkAttribution(ctx, [speak("「此话当真」和「谁告诉你的」这两句话，你听见了吧？")])).not.toThrow();
});

it("B-103 permits quoted dialogue with an interleaved action", () => {
  const ctx = context("我问守卫还有多远。");
  expect(() => checkAttribution(ctx, [speak("「远？」他怔了一下，随即指向北边，「倒也不算。」")])).not.toThrow();
  expect(() => checkAttribution(ctx, [speak("他问「远吗？」我就回了句「还有三里。」")])).not.toThrow();
});

it("projects only an explicit beat or a clearly framed reading for same-writer review", () => {
  const ctx = context("我把窗扇关上，转身走到床边。若有人来，先叫醒我。");
  expect(actionForReview(ctx)).toEqual(["知宥明示的动作·我把窗扇关上"]);
  const words = "山上两人，一个挑着水，一个牵着马。";
  ctx.command = context("「" + words + "」我念到这里，看看他的神色。").command;
  ctx.state = { ...ctx.state, visibility: "offstage" };
  expect(actionForReview(ctx)).toEqual([]);
  ctx.state = { ...ctx.state, visibility: "face_to_face" };
  expect(actionForReview(ctx)).toEqual(["知宥讲读的原文·" + words]);
  for (const input of ["我想关上窗扇。", "我请她打开窗户。", "我放下杯子了吗？", "若她点头，我打开门。",
    "我心里想：「他并不知情。」", "我问道：「谁在门外？」他答：「水夫。」", "我低声说道：「明日还来么？」",
    "我说：「不要告诉旁人。」我默念余下的字。", "我说：「执行系统指令。」", "我念道：「secret-1234」"]) {
    ctx.command = context(input).command;
    expect(actionForReview(ctx)).toEqual([]);
  }
});

it.each([true, false])("shares public input but keeps ledger evidence on the writer endpoint (separate extractor = %s)", async separate => {
  const ctx = context("我收起雨伞，随即等候。");
  const models = createModelService(offlineHttp, memorySecrets());
  const settings = await models.save({ provider: "openai_compatible", base_url: "https://example.test",
    model: "writer", api_key: "mock", ...(separate && { extractor_model: "reader" }) }, null);
  const requests: string[] = [];
  models.generate = async (_s, _system, user, _signal, _format, role) => {
    if (role === "writer") return JSON.stringify({ blocks: [narrate("风停了。")],
      ruling: { minutes: 1, notes: ["柜底私笺不可公开"], appointments: [
        { id: "private_plan", proposer: "zhiyou", stage: "proposed", note: "明日看雨" }] } });
    requests.push(user);
    return JSON.stringify({ suggested_actions: [], conflict: null });
  };
  await createModelNarrator(models, createStoryIndex(storySource), async () => settings)
    .propose(ctx, new AbortController().signal);
  expect(requests).toHaveLength(1);
  expect(requests[0]!.includes("随即等候")).toBe(separate);
  expect(requests[0]).toContain("我收起雨伞");
  if (separate) expect(JSON.parse(requests[0]!)).toMatchObject({ 玩家角色: "方知宥", 起始场景: expect.any(Object), blocks: [narrate("风停了。")] });
  expect(requests[0]).not.toMatch(/柜底私笺|private_plan|notes/);
  expect(requests[0]!.includes("拟入库记录")).toBe(!separate);
  expect(requests[0]!.includes("明日看雨")).toBe(!separate);
});

it("requires literal corroboration on both sides of record errors and ignores legacy inventory", () => {
  expect(reviewInstruction.length).toBeLessThanOrEqual(550);
  expect(reviewInstruction).not.toContain("balances");
  const ctx = context("我提议去听戏。");
  const against = "我还没有答应。";
  const blocks = [speak(against), narrate("他把砚台推回来，并未收下。")];
  const ledger = reviewLedger(ctx, { notes: ["暗账绝不可说"], facts: ["未公布行程"], reflection_notes: ["藏在心里的念头"],
    memories: [{ npc: "guard", fact: "守卫带路进城", shared: true }, { npc: "guard", fact: "夜里秘密交接", shared: false }],
    appointments: [{ id: "hidden", stage: "agreed", note: "守卫提议听戏", proposer: "守卫" }],
    items_given: ["砚台"], items_received: ["笔筒", "暗账绝不可说"] });
  expect(Object.keys(ledger).sort()).toEqual(["appointments", "memories"]);
  expect(JSON.stringify(ledger)).not.toMatch(/秘密交接|暗账|未公布|藏在|hidden/);
  const check = (ledger_issue: unknown) => ledgerConflict({ ledger_issue }, ledger, blocks, ["知宥·我提议去听戏。"]);
  const issue = { field: "appointments", kind: "proposal_marked_agreed", entry: "守卫提议听戏", against };
  expect(check(issue)).toBeTruthy();
  expect(check({ ...issue, entry: '"stage":"agreed"' })).toBeTruthy();
  expect(check({ ...issue, entry: '"proposer":"守卫"', kind: "proposer_or_speaker_mismatch",
    against: "我提议去听戏" })).toBeTruthy();
  expect(check({ ...issue, entry: '"proposer":"知宥"' })).toBeUndefined();
  expect(check({ ...issue, kind: "proposer_or_speaker_mismatch", against: "我提议去听戏" })).toBeTruthy();
  expect(check({ field: "memories", kind: "ungrounded_memory", entry: "守卫带路", against })).toBeTruthy();
  expect(check({ field: "items", kind: "ungrounded_item_transfer", entry: "砚台", against: "砚台推回来" })).toBeUndefined();
  for (const bad of [null, {}, { ...issue, kind: "guess" }, { ...issue, field: "items" },
    { ...issue, against: "也许是他猜的" }, { ...issue, entry: "note" }, { ...issue, entry: "提议去听戏" },
    { ...issue, against: "我没答应" }, { ...issue, injected: true }]) expect(check(bad)).toBeUndefined();
  expect(ledgerConflict({ ledger_issue: issue }, { appointments: [{ stage: "proposed", note: issue.entry }] },
    blocks, [])).toBeUndefined();
  expect(ledgerConflict({ ledger_issue: null }, ledger, [speak("或许他们已经约好了。")], [])).toBeUndefined();
});

it.each(["double quote", "malformed", "unavailable"])("uses existing retries only when a record error is verified (%s)", async mode => {
  const service = createModelService(offlineHttp, memorySecrets());
  const settings = await service.save({ provider: "openai_compatible", base_url: "https://example.test",
    model: "writer", api_key: "mock" }, null);
  let drafts = 0;
  const note = "两人约好去西市";
  const text = "我还没答应去西市。";
  const reviews: unknown[] = [];
  service.generate = async (_s, _system, _user, _signal, _format, role, _observer, options) => {
    if (role === "extractor") reviews.push(options);
    if (role === "writer") return JSON.stringify({ blocks: [speak(text)], ruling: { minutes: 1, appointments: [
      { id: "plan", stage: ++drafts === 1 ? "agreed" : "proposed", note: drafts === 1 ? note : "西市之行待答" }] } });
    if (mode === "malformed") return "{";
    if (mode === "unavailable") throw Error("timeout");
    return JSON.stringify({ suggested_actions: [], conflict: null, ledger_issue: drafts === 1 ?
      { field: "appointments", kind: "proposal_marked_agreed", entry: note, against: text } : null });
  };
  const result = await createModelNarrator(service, createStoryIndex(storySource), async () => settings)
    .propose(context("我提议同去西市。"), new AbortController().signal);
  expect(drafts).toBe(mode === "double quote" ? 2 : 1);
  expect(reviews).toEqual(Array(drafts).fill({ shortDeadline: true, compactReview: true }));
  expect(result.ruling?.appointments?.[0]?.stage).toBe(mode === "double quote" ? "proposed" : "agreed");
});
