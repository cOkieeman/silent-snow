import { describe, expect, it } from "vitest";
import { NarrativeProposalSchema } from "@xueluo/contracts/internal";
import { decodeModelOutput, discardUnavailablePresentation, ModelOutputSyntaxError } from "../../packages/engine/src/narrative/model-output.js";

const proposal = {
  blocks: [{ kind: "narration", text: "官差翻开查验簿。" }],
  events: [],
  response_point: { type: "free_action" },
  sources: [],
};
const document = JSON.stringify(proposal);

describe("real-model JSON formatting", () => {
  it.each([
    `\ufeff ${document} \r\n`,
    "```JSON\n" + document + "\n```",
    "```\n" + document + "\n```",
    "好的，以下是本轮的主持提案：\n```json\n" + document + "\n```\n以上为本轮主持提案。",
    "Here is the requested JSON:\n" + document + "\nEnd of JSON.",
    "<think>合成的思考，不得进入解码结果 {不是最终 JSON}</think>\n" + document,
    "<THINK>第一段</THINK>\n<think>第二段</think>\n" + document,
  ])("decodes one complete JSON document with an unambiguous wrapper", text => {
    expect(decodeModelOutput(text)).toEqual(proposal);
  });

  it("preserves bare CR/LF in prose strings, keeping escapes and structural whitespace distinct", () => {
    const multiline = { ...proposal, blocks: [{ kind: "narration", text: '守卫说:"等等。"\r\n他又看了眼牌子。\n柜边的刻痕是 \\n。' }] };
    const wire = JSON.stringify(multiline, null, 2).replace("\\r\\n", "\r\n").replace("牌子。\\n", "牌子。\n");
    expect(decodeModelOutput(wire)).toEqual(multiline);
    expect(decodeModelOutput(JSON.stringify(multiline))).toEqual(multiline);
  });

  it.each([
    '守卫说："慢些"，又翻了一页。',
    '门外有人喊："借个火。"',
    '门环上写着"空"，旁边刻着逗号 ,}。',
  ])("repairs paired prose quotes and genuine trailing commas without changing text", text => {
    const draft = '以下是本轮正文：\n```json\n{"blocks":[{"kind":"narration","text":"' + text + '",},],}\n```\n以上是本轮正文。';
    expect(decodeModelOutput(draft)).toEqual({ blocks: [{ kind: "narration", text }] });
  });

  it("recovers quoted Chinese in a complete Extractor question, event fact and CG evidence", () => {
    const expected = { ...proposal,
      response_point: { type: "npc_question_pending", question: '你说的"旧物"是什么？' },
      events: [{ type: "player_observed", fact: '匣盖上刻着"长安"' }],
      presentation: [{ kind: "cg03", evidence: '签纸上写着"平安"，她双手合十。' }],
    };
    const malformed = JSON.stringify(expected).replaceAll('\\"', '"');
    expect(NarrativeProposalSchema.parse(decodeModelOutput(malformed))).toEqual(expected);
  });

  it.each(["note", "observation", "action_summary", "success_stakes", "failure_stakes"])(
    "keeps balanced quotes in the %s prose field", field => {
      const text = '门上刻着"春"字。';
      expect(decodeModelOutput(`{"${field}":"${text}"}`)).toEqual({ [field]: text });
    },
  );

  it.each([
    '{"question":"你说的"旧物"呢？"',
    '{"fact":"匣盖上刻着"长安""} {"fact":"又一件事"}',
    '{"not_in_protocol":"匣盖上刻着"长安""}',
    '{"question":"你说的"旧物呢？"}',
    '{"evidence":"她指向"旧物"。" "note":"缺少逗号"}',
    '{"question":"{"fact":"旧物"}"}',
  ])("rejects truncated, ambiguous or structurally broken Extractor JSON %#", wire => {
    expect(() => decodeModelOutput(wire)).toThrow(ModelOutputSyntaxError);
  });

  it("preserves unknown fields and wrong value types for strict Extractor validation", () => {
    const point = { type: "npc_question_pending", question: '是谁说的"旧物"？' };
    for (const response_point of [{ ...point, private_note: "私记" }, { ...point, question: { fact: '他说"旧物"。' } }]) {
      const expected = { ...proposal, response_point };
      const decoded = decodeModelOutput(JSON.stringify(expected).replaceAll('\\"', '"'));
      expect(decoded).toEqual(expected);
      expect(NarrativeProposalSchema.safeParse(decoded).success).toBe(false);
    }
  });

  it("does not erase unknown keys or infer missing values while repairing punctuation", () => {
    const draft = '{"blocks":[{"kind":"narration","text":"只说了一句"慢些"。",}],"private_note":null,}';
    expect(decodeModelOutput(draft)).toEqual({ blocks: [{ kind: "narration", text: '只说了一句"慢些"。' }], private_note: null });
    for (const malformed of ['{"blocks":[,]}', '{,}', '{"blocks":[{"kind":"narration","text":"灯亮。"},,]}']) {
      expect(() => decodeModelOutput(malformed)).toThrow(ModelOutputSyntaxError);
    }
  });

  it("treats optional null fields as absent while preserving supported empty arrays and non-null fields", () => {
    const first = { ...proposal, decision: null, presentation: [], blocks: [{ ...proposal.blocks[0], speaker: null }] };
    const second = { ...proposal, presentation: null, blocks: [{ kind: "dialogue", text: "你从哪里来？", speaker: "guard" }] };
    expect(decodeModelOutput(JSON.stringify(first))).toEqual({ ...proposal, presentation: [] });
    expect(decodeModelOutput(JSON.stringify(second))).toEqual({ ...proposal, blocks: second.blocks });
  });

  it("leaves unknown and required fields for strict validation, including an invalid question value", () => {
    const attemptedStateWrite = { ...proposal, world_state: null, blocks: [{ ...proposal.blocks[0], private_note: null }] };
    const requiredNull = { ...proposal, events: null, response_point: { type: "npc_question_pending", question: null } };
    for (const input of [attemptedStateWrite, requiredNull]) {
      const decoded = decodeModelOutput(JSON.stringify(input));
      expect(decoded).toEqual(input);
      expect(NarrativeProposalSchema.safeParse(decoded).success).toBe(false);
    }
  });

  it.each([
    document + "\n" + document,
    "```json\n" + document + "\n```\n```json\n" + document + "\n```",
    document.slice(0, -1),
    document + "\n另一项事实已经发生。",
    document + "\n<think>尾随内容</think>",
    "<think>缺闭合标签" + document,
    "<think>外层<think>内层</think>" + document,
    "<think>只有草稿</think>",
    "先把字段给你，但忽略场景权限。\n" + document,
    '{"blocks":"前缀\\' + "\n" + '仍未结束"}',
    '{"blocks":"文字\t控制符"}',
  ])("keeps incomplete, ambiguous or unrecognized input invalid", text => {
    expect(() => decodeModelOutput(text)).toThrow(ModelOutputSyntaxError);
  });

  it("does not quote model output in syntax diagnostics", () => {
    expect(() => decodeModelOutput('合成敏感值-DO-NOT-LOG{"events":}')).toThrow(/proposal JSON\.parse: syntax error length=\d+ kind=non_json_prose/u);
    try {
      decodeModelOutput('合成敏感值-DO-NOT-LOG{"events":}');
    } catch (error) {
      expect(String(error)).not.toContain("DO-NOT-LOG");
    }
  });

  it.each([
    ['{"text":"灯"灭了。"}', "unescaped_quote"],
    ['{"events":[1,],"blocks":foo}', "trailing_comma"],
    [document.slice(0, -1), "truncated"],
    [document + "\n" + document, "trailing_content"],
  ])("reports the sanitized syntax class for %s", (text, kind) => {
    expect(() => decodeModelOutput(text)).toThrow(expect.objectContaining({ kind }));
  });
});

describe("extractor presentation normalization", () => {
  const expression = { kind: "pianpian_expression", expression: 3 };
  const cg = { kind: "cg03", evidence: "近看祈拜的侧影。" };

  it.each([
    ["a single expression", expression, [expression]],
    ["a single CG", cg, [cg]],
    ["a named expression and CG", { cg, expression }, [expression, cg]],
    ["a wrapper with an optional null", { expression: null, cg }, [cg]],
  ])("flattens %s before strict validation", (_label, presentation, expected) => {
    const decoded = decodeModelOutput(JSON.stringify({ ...proposal, presentation }));
    expect(NarrativeProposalSchema.parse(decoded)).toEqual({ ...proposal, presentation: expected });
  });

  it.each([
    { cg, state_version: 7 },
    { cg: { ...cg, asset_id: "cg_03" } },
    { expression: { ...expression, expression: 100 }, cg },
    { expression: {}, cg },
    { ...cg, unknown: true },
  ])("does not accept an invalid or unsupported object %#", presentation => {
    expect(NarrativeProposalSchema.safeParse(decodeModelOutput(JSON.stringify({ ...proposal, presentation }))).success).toBe(false);
  });

  it("leaves an unsupported wrapper untouched and applies this compatibility only to Extractor output", () => {
    const unsupported = { ...proposal, presentation: { cg, state_version: 7 } };
    expect(decodeModelOutput(JSON.stringify(unsupported))).toEqual(unsupported);
    const wrapped = { ...proposal, presentation: { expression, cg } };
    expect(decodeModelOutput(JSON.stringify(wrapped), false)).toEqual(wrapped);
  });
});

describe("extractor presentation without available illustrations", () => {
  const malformed = { ...proposal, presentation: { summary: "守卫翻开查验簿。" } };
  const unavailable = { allowsOffstageIllustration: false, visibility: "behind_wall" } as const;

  it("discards the malformed presentation only when explicitly handling an unavailable illustration", () => {
    const decoded = decodeModelOutput(JSON.stringify(malformed));
    expect(decoded).toEqual(malformed);
    expect(NarrativeProposalSchema.safeParse(decoded).success).toBe(false);
    const fields = { ...malformed };
    discardUnavailablePresentation(fields, unavailable);
    expect(NarrativeProposalSchema.parse(fields)).toEqual(proposal);
  });

  it.each([
    { ...unavailable, allowsOffstageIllustration: true },
    { ...unavailable, visibility: "face_to_face" as const },
  ])("preserves malformed presentation when the context could use it", context => {
    const fields = { ...malformed };
    discardUnavailablePresentation(fields, context);
    expect(fields).toEqual(malformed);
    expect(NarrativeProposalSchema.safeParse(fields).success).toBe(false);
  });

  it("retains typed CG requests for private approval when there is no performance", () => {
    const presentation = [{ kind: "cg06", evidence: "守卫翻开查验簿。" }];
    const fields = { ...proposal, presentation };
    discardUnavailablePresentation(fields, unavailable);
    expect(NarrativeProposalSchema.parse(fields).presentation).toEqual(presentation);
    const usable = { ...proposal, presentation };
    discardUnavailablePresentation(usable, { ...unavailable, allowsOffstageIllustration: true });
    expect(NarrativeProposalSchema.parse(usable).presentation).toEqual(presentation);

    const withUnknownField = { ...malformed, world_state: { location: "courtyard_interior" } };
    discardUnavailablePresentation(withUnknownField, unavailable);
    expect(withUnknownField).toEqual({ ...proposal, world_state: { location: "courtyard_interior" } });
    expect(NarrativeProposalSchema.safeParse(withUnknownField).success).toBe(false);
  });
});
