import { expect, it } from "vitest";
import { maxStoryBlocks } from "@xueluo/contracts/internal";
import { parseWriterDraft, WriterOutputError } from "../../packages/engine/src/narrative/writer.js";

const ask = "你平日爱喝浓茶，还是淡茶？";
const action = `我把纸压在砚台旁边，给自己和她各倒了杯茶。「${ask}」`;
const lead = { kind: "narration", text: "你将茶杯递过去。" };
const echo = { kind: "dialogue", speaker: "方知宥", text: ask };
const reply = { kind: "dialogue", speaker: "林翩翩", text: "「淡些的。你呢？」" };
const ruling = { minutes: 2, response_point: { type: "npc_question_pending", question: "你呢？" } };
const pack = (blocks: unknown[]) => JSON.stringify({ blocks, ruling });
const parse = (input: string, blocks: unknown[]) => parseWriterDraft(pack(blocks), "story", undefined, input);

it("drops only an exact player echo, preserving all other blocks and the ruling", () => {
  const original = [lead, reply, lead, reply];
  const expected = parseWriterDraft(pack(original));
  for (const speaker of ["方知宥", "知宥", "player", "玩家"]) {
    for (const input of [action, "「" + ask + "」", "我问她：“" + ask + "”"]) {
      expect(parse(input, [lead, { ...echo, speaker }, reply, lead, reply])).toEqual(expected);
      expect(parse(input, [{ ...echo, speaker, text: "「" + ask + "」" }, ...original])).toEqual(expected);
    }
  }
  const repeatByHer = [lead, { ...reply, text: ask }, reply];
  expect(parse(action, repeatByHer)).toEqual(parseWriterDraft(pack(repeatByHer)));
});

it("recognizes a single spoken line framed by an addressed speech tag and a separate player action", () => {
  const expected = parseWriterDraft(pack([lead, reply]));
  for (const input of [
    "我问她：『" + ask + "』我拢上衣襟。",
    "我问翩翩：「" + ask + "」我等她亲口回答。",
    "我低声问掌柜：“" + ask + "”我在门外等着。",
    "我向柜前的伙计问道：「" + ask + "」我朝旁边让了一步。",
    "我对她说：「" + ask + "」我捧着自己的杯子。",
  ]) {
    expect(parse(input, [lead, echo, reply])).toEqual(expected);
    const repeated = { ...reply, text: ask };
    expect(parse(input, [lead, repeated, reply])).toEqual(parseWriterDraft(pack([lead, repeated, reply])));
  }
});

it("repairs a single stray outer delimiter on complete dialogue without rewriting its contents", () => {
  for (const text of ["我也爱喝。』", "「我也爱喝。", "我也爱喝。”", "我也爱喝。」"]) {
    const result = parseWriterDraft(pack([lead, { ...reply, text }, reply]));
    expect(result).toEqual(parseWriterDraft(pack([lead, { ...reply, text: "我也爱喝。" }, reply])));
  }
});

it("leaves paired, nested, cross-block, ambiguous and non-dialogue quotes untouched", () => {
  for (const lines of [
    ["「我也爱喝。」"], ["「他说『我不喝。』」"], ["「一盏。", "两盏。」"], ["「还要喝么？", "再喝一杯。」"],
    ["我也爱喝。」", "「再来一杯。"], ["没听清」"], ["她说「喝茶。」这一句。」"],
  ]) {
    const blocks = lines.map(text => ({ ...reply, text }));
    expect(parseWriterDraft(pack(blocks)).blocks.map(b => b.text)).toEqual(lines);
  }
  const narration = { ...lead, text: "你想起了那句话。」" };
  expect(parseWriterDraft(pack([narration])).blocks).toEqual([narration]);
  const answer = { blocks: [{ kind: "ooc_answer", text: "这句话。」" }] };
  expect(parseWriterDraft(JSON.stringify(answer), "ooc")).toEqual(answer);
});

it("keeps the boundaries of a quoted title inside the player's line", () => {
  const input = "我把废稿递给她看。「这张就叫‘檐声’吧。」随即把废稿收好。";
  const draft = (text: string) => parse(input, [lead, { ...echo, text }, reply]);
  for (const title of ["‘檐声’", "「檐声」", "'檐声'", "『檐声』"]) {
    expect(draft("这张就叫" + title + "吧。")).toEqual(parseWriterDraft(pack([lead, reply])));
  }
  for (const title of ["檐声", "‘檐声", "「檐声’", "「檐生」"]) {
    expect(() => draft("这张就叫" + title + "吧。")).toThrow(WriterOutputError);
  }
});

it("never matches a substring, paraphrase, changed punctuation, or a new commitment", () => {
  for (const text of [ask.slice(1), ask.replace("浓", "热"), ask.replace("？", "。"),
    "我明日娶你。" + ask, ask + "我愿意。", "你平日爱喝 浓茶，还是淡茶？"]) {
    expect(() => parse(action, [lead, { ...echo, text }, reply])).toThrow(WriterOutputError);
  }
  expect(() => parse("「我不愿意。」", [{ ...echo, text: "我愿意。" }, reply])).toThrow(WriterOutputError);
});

it("does not infer dialogue from a thought, letter, hypothetical, other speaker or ambiguous quote", () => {
  const player = { ...echo, text: "我愿意。" };
  for (const input of [
    "我对她说：「我愿意。」我请她重复一遍。", "我向他写信说：「我愿意。」我在家等他的回信。",
    "我愿意。", "她说：「我愿意。」", "我心里想：「我愿意。」", "信上写着「我愿意。」",
    "我听她说：「我愿意。」", "我听见她开口了。「我愿意。」", "我在心中说：「我愿意。」",
    "「我愿意。」我把话咽了回去。", "我把这句话写在纸上。「我愿意。」",
    "我差点说出「我愿意。」但忍住了。", "「我愿意。」这句话我没有说出口。", "如果我说：「我愿意。」",
    "我问自己：「我愿意。」我摇摇头。", "我问过她：「我愿意。」我只等一句回话。",
    "我向她说：「我愿意。」我终究没能说出口。", "我对她说：「我愿意。」我只是在心里演了一遍。",
    "我问掌柜：「我愿意。」那是他写给我的话。", "我答道：「我愿意。」我顿了顿。我还没开口。",
    "「我愿意。」我又说：「等等。」", "「我愿意。", "我看着她。「我愿意。”",
  ]) expect(() => parse(input, [player, reply])).toThrow(WriterOutputError);
});

it("cannot mask another invalid field, a second player line or a missing response", () => {
  for (const blocks of [
    [echo], [lead, echo], [echo, echo, reply], [reply, echo, reply],
    [{ ...echo, extra: true }, reply], [{ ...echo, kind: "narration" }, reply],
    [echo, { ...reply, other: "extra" }], [echo, ...Array(maxStoryBlocks).fill(reply)],
  ]) expect(() => parse(action, blocks)).toThrow(WriterOutputError);
  const invalid = JSON.stringify({ blocks: [echo, reply], ruling: { ...ruling, date: "二月十四" } });
  expect(() => parseWriterDraft(invalid, "story", undefined, action)).toThrow(WriterOutputError);
  const wire = pack([echo, reply]);
  expect(() => parseWriterDraft(wire)).toThrow(WriterOutputError);
  for (const mode of ["wait", "ooc"] as const) {
    expect(() => parseWriterDraft(wire, mode, undefined, action)).toThrow(WriterOutputError);
  }
});
