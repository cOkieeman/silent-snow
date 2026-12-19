import { describe, expect, it, vi } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { decodeModelOutput, ModelOutputSyntaxError } from "../../packages/engine/src/narrative/model-output.js";
import { InvalidProposal } from "../../packages/engine/src/domain/narrative.js";
import { retryableRejection, writerCorrection } from "../../packages/engine/src/narrative/retry-feedback.js";
import { parseWriterDraft, WriterOutputError } from "../../packages/engine/src/narrative/writer.js";

const gate = internalFixtures.S01;
const ctx: StoryContext = {
  campaign_id: "gate", branch_id: "first", turn_id: "exam", generation_attempt_id: "attempt", state_version: 0,
  session_revision: 0, story_version: STORY_VERSION, state: gate.initial_state, history: [],
  command: { ...gate.commands[0]!, command_type: "player_action", payload: { text: "我抬头看。" } },
};
const blocks = [{ kind: "narration", text: "纸签上有两个字。" }];

function rejection(wire: string, context = ctx) {
  try {
    const command = context.command.command_type;
    parseWriterDraft(wire, command === "fast_forward" ? "wait" : command === "ooc_question" ? "ooc" : "story");
  } catch (error) {
    if (!(error instanceof WriterOutputError)) throw error;
    return retryableRejection(error, context)!;
  }
  throw new Error("Expected a writer rejection");
}

describe("format-only repair", () => {
  it.each(["free_action", "continue_allowed"])("accepts only explicit nulls for unused question fields on %s", type => {
    const response_point = { type, question: null, asker_display_name: null };
    const wire = (point: unknown) => JSON.stringify({ blocks, ruling: { response_point: point } });
    const report = vi.fn();
    const parsed = parseWriterDraft(wire(response_point), "story", report);
    expect(parsed.ruling?.response_point).toEqual({ type });
    expect(report.mock.calls).toEqual([["empty_question_slots"]]);
    for (const extra of [{ unknown: null }, { question: "" }, { question: "是谁？" },
      { asker_display_name: "掌柜" }, { type: "npc_question_pending" }]) {
      expect(() => parseWriterDraft(wire({ ...response_point, ...extra }))).toThrow(WriterOutputError);
    }
  });

  it("keeps each fact, note and valid escape intact and reports only distinct successful repairs", () => {
    const ruling = {
      facts: ['纸签上写着"榆钱"。', '掌柜只说了"请"'], notes: ['留意"纸签"。\r\n\\n', '已记下"榆钱"。'],
    };
    const valid = JSON.stringify({ blocks, ruling });
    const report = vi.fn();
    expect(decodeModelOutput(valid, false, report)).toEqual({ blocks, ruling });
    expect(report).not.toHaveBeenCalled();
    const wire = valid.replaceAll('\\"', '"').replace("\\r\\n", "\r\n").replace("]}}", ",],},}");
    expect(decodeModelOutput(wire, false, report)).toEqual({ blocks, ruling });
    expect(report.mock.calls).toEqual([["unescaped_quote"], ["raw_line_break"], ["trailing_comma"]]);
    expect(parseWriterDraft(wire, "story").ruling).toEqual(ruling);
  });

  it("handles the host's existing single-string shorthand for facts and notes", () => {
    const text = '纸签上写着"榆钱"。';
    const wire = JSON.stringify({ blocks, ruling: { facts: text, notes: text } }).replaceAll('\\"', '"');
    expect(parseWriterDraft(wire, "story").ruling).toEqual({ facts: [text], notes: [text] });
  });

  it.each([
    '{"facts":["甲"，"乙"]}',
    '{"facts":["甲"、 "乙"]}',
    '{"notes":["甲"；"乙"]}',
    '{"notes":["甲","纸签上写着"榆钱。"]}',
    '{"notes":["甲"],"unknown":["纸签上写着"榆钱"。"]}',
    '{"notes":[["纸签上写着"榆钱"。"]]}',
    '{"facts":["纸签上写着"榆钱"。",]',
    '{"facts":["纸签上写着"榆钱"。",]} {"notes":[]}',
  ])("rejects ambiguous or incomplete input without reporting a local success %#", wire => {
    const report = vi.fn();
    expect(() => decodeModelOutput(wire, false, report)).toThrow(ModelOutputSyntaxError);
    expect(report).not.toHaveBeenCalled();
  });
});

describe("writer retry feedback", () => {
  it("lists only writer-facing ruling keys and explains where a flag and an answer belong", () => {
    const bad = { blocks, ruling: { minutes: 2, "DO-NOT-LOG": "private-value" } };
    const result = rejection(JSON.stringify(bad));
    expect(result.reason).toBe("writer schema: $.ruling=unrecognized_keys");
    for (const key of ["minutes", "gate_wine", "gate_queue", "story_flags", "response_point", "decision"]) {
      expect(result.correction).toContain(key);
    }
    expect(result.correction).toContain("response_point.type");
    expect(result.correction).toContain("story_flags 数组");
    expect(JSON.stringify(result)).not.toMatch(/DO-NOT-LOG|private-value|episode_recap|suggested_actions|reflection_notes/u);
  });

  it.each([
    { kind: "dialogue", speaker: "guard", text: "private-value", "DO-NOT-LOG": 1 },
    { kind: "narration", text: "private-value", speaker: "guard" },
    { kind: "DO-NOT-LOG", text: "private-value" },
  ])("shows both strict block shapes for invalid fields or kinds %#", block => {
    const result = rejection(JSON.stringify({ blocks: [...blocks, block], ruling: { minutes: 2 } }));
    expect(result.reason).toContain("$.blocks[1]");
    expect(result.correction).toContain('{"kind":"narration","text":');
    expect(result.correction).toContain('{"kind":"dialogue","text":');
    expect(result.correction).toContain("speaker");
    expect(JSON.stringify(result)).not.toMatch(/DO-NOT-LOG|private-value|gate_wine/u);
  });

  it("never proposes story blocks or host fields when repairing an OOC extra field", () => {
    const result = rejection(JSON.stringify({ blocks: [{ kind: "ooc_answer", text: "答复", extra: 1 }] }), {
      ...ctx, command: { ...ctx.command, command_type: "ooc_question", payload: { text: "是哪一日？" } },
    });
    expect(result.correction).toContain("ooc_answer");
    expect(result.correction).not.toMatch(/"dialogue"|"narration"|ruling|裁定/u);
  });

  it("explains misplaced response fields and blank memories without copying unknown keys", () => {
    const result = rejection(JSON.stringify({ blocks, ruling: {
      response_point: { type: "free_action", "DO-NOT-LOG": false },
      memories: [{ npc: "pianpian", fact: "" }],
    } }));
    expect(result.correction).toContain("只有 npc_question_pending");
    expect(result.correction).toContain("没有新记忆则填空数组");
    expect(JSON.stringify(result)).not.toContain("DO-NOT-LOG");
  });

  it.each([
    ["", "empty_document", "没有给出 JSON"],
    ["DO-NOT-LOG", "non_json_prose", "去掉前言"],
    ['{"blocks":[{"text":"DO-NOT-LOG"}', "truncated", "重新给出完整对象"],
    ['{"text":"DO-NOT-LOG"}{}', "trailing_content", "只给一份对象"],
    ['{"text":"DO-NOT-LOG"还没熄灭。"}', "unescaped_quote", "「……」"],
    ['{"notes":[1,],"blocks":foo}', "trailing_comma", "尾逗号"],
    ['{"text":"DO-NOT-LOG\\q"}', "invalid_escape", "转义"],
    ['{"blocks":[] "ruling":{}}', "invalid_separator", "半角逗号"],
    ['{"blocks":}', "invalid_syntax", "完整闭合"],
  ])("identifies %s as %s without echoing the answer", (wire, kind, hint) => {
    const result = rejection(wire);
    expect(result.reason).toContain("kind=" + kind);
    expect(result.correction).toContain(hint);
    expect(JSON.stringify(result)).not.toContain("DO-NOT-LOG");
  });

  it("retains only numeric length and offset alongside the syntax category", () => {
    const input = '{"text":"DO-NOT-LOG" "notes":[]}';
    const error = new ModelOutputSyntaxError(input, new SyntaxError("DO-NOT-LOG at position 0"));
    expect(error).toMatchObject({ length: input.length, offset: 0 });
    expect(error.message).toContain("offset=0");
    expect(JSON.stringify(error) + error.message).not.toContain("DO-NOT-LOG");
  });

  it("keeps OOC and waiting prompts scoped to the command even on truncation", () => {
    const ooc = rejection('{"blocks":', { ...ctx, command: {
      ...ctx.command, command_type: "ooc_question", payload: { text: "我刚才看到什么？" },
    } });
    expect(ooc.correction).toContain("ooc_answer");
    expect(ooc.correction).not.toMatch(/ruling|裁定/u);
    const wait = rejection('{"blocks":', { ...ctx, command: {
      ...ctx.command, command_type: "fast_forward", payload: { minutes: 3 },
    } });
    expect(wait.correction).toContain("ruling.minutes");
    expect(wait.correction).toContain("重新给出完整对象");
  });

  it("identifies rejected fields and gives safe field-specific instructions", () => {
    const result = rejection(JSON.stringify({
      blocks, ruling: { "DO-NOT-LOG": true, location: "DO-NOT-LOG", notes: [{ fact: "DO-NOT-LOG" }] },
    }));
    expect(result.correction).toContain("$.ruling.location=");
    expect(result.correction).toContain("location_label");
    expect(result.correction).toContain("多余字段");
    expect(result.correction).toContain("字符串数组");
    expect(JSON.stringify(result)).not.toContain("DO-NOT-LOG");
  });

  it.each(["player", "方知宥", "我"])("requires a fresh ruling for a line attributed to %s", speaker => {
    const wire = JSON.stringify({
      blocks: [...blocks, { kind: "dialogue", speaker, text: "我跟你走。" }],
      ruling: { facts: ["DO-NOT-LOG"] },
    });
    for (const context of [ctx, { ...ctx, command: {
      ...ctx.command, command_type: "fast_forward" as const, payload: { minutes: 3 },
    } }]) {
      const result = rejection(wire, context);
      expect(result.reason).toContain("$.blocks[1].speaker=invalid_enum_value");
      expect(result.correction).toContain("可见或可闻的 NPC 对白");
      expect(result.correction).toContain("禁止替玩家作答");
      expect(result.correction).toContain("撤销代玩家作主引起的后果");
      const feedback = writerCorrection(new InvalidProposal("Narrator spoke for the player"), context);
      if (context.command.command_type === "player_action") {
        expect(result.correction).toContain("日常小事可用旁白带过");
        expect(feedback).toContain("日常小事可用旁白带过");
        expect(result.correction).toBe(feedback + "请修正 " + result.reason + "。");
      } else {
        expect(result.correction).toContain("禁止替玩家作答、决定或行动");
        expect(feedback).not.toContain("日常小事");
      }
      expect(result.correction).not.toContain("保留本轮裁定");
      expect(JSON.stringify(result)).not.toMatch(/我跟你走|DO-NOT-LOG/u);
    }
  });
});

it.each([
  ["dispatches", { id: "msg", kind: "gate", stage: "delivered" }, "id、kind、stage、place、summary"],
  ["appointments", { id: "meet", stage: "met", note: "两人见面" }, "id、stage、note、at"],
] as const)("names the safe fields of %s without echoing arbitrary keys", (field, shape, keys) => {
  const hint = rejection(JSON.stringify({ blocks, ruling: { [field]: [{ ...shape, forbiddenKey: "untrustedData" }] } }));
  expect(hint.reason).toContain("ruling." + field + "[0]");
  expect(hint.correction).toContain(keys);
  expect(JSON.stringify(hint)).not.toMatch(/forbiddenKey|untrustedData/u);
});
