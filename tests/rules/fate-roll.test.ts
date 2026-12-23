import { describe, expect, it } from "vitest";

import { reportsFateRoll } from "../../packages/engine/src/domain/fate-disclosure.js";
import { fateRollEligible, resolveFateRoll } from "../../packages/engine/src/domain/rules.js";

describe("R26 fate die eligibility and bands", () => {
  const unresolved = {
    symptomsEstablished: true,
    actuallyDeparted: true,
    unresolvedMortalRisk: true,
    sufficientCare: false,
    previouslyRolled: false,
  };

  it("requires established illness, actual departure, unresolved risk, no adequate care, and no record", () => {
    expect(fateRollEligible(unresolved)).toBe(true);
    for (const alternative of [
      { symptomsEstablished: false },
      { actuallyDeparted: false },
      { unresolvedMortalRisk: false },
      { sufficientCare: true },
      { previouslyRolled: true },
    ]) {
      expect(fateRollEligible({ ...unresolved, ...alternative })).toBe(false);
    }
  });

  it.each([[1, "dies"], [10, "dies"], [11, "survives"], [20, "survives"]])(
    "classifies fixed d20 value %s as %s", (value, result) => {
      expect(resolveFateRoll(value)).toBe(result);
    },
  );

  it("rejects values outside the d20 range", () => {
    expect(() => resolveFateRoll(0)).toThrow(RangeError);
    expect(() => resolveFateRoll(21)).toThrow(RangeError);
    expect(() => resolveFateRoll(10.5)).toThrow(RangeError);
  });
});

describe("v28.2 NoCare-05 fate narration", () => {
  it.each([
    "命运骰掷出了15点，她活了下来。",
    "命运骰：\n**１１**",
    "骰面朝上的是十一点。",
    "骰子在碗里转了一圈，停在十五上。",
    "命运骰落定——十五。",
    "命运骰落地，十五点！",
    "你掷出了一个十一。",
    "你掷的是一点。",
    "命运骰（D20）→ 15",
    "命運骰的結果為拾壹點。",
    "这次掷了个十。",
    "你的点数是十一。",
    "掷骰结果：15",
    "d20 = 1。",
    "fate.raw_roll = 20",
    "十五点，她活了下来。",
    "15点。",
  ])("rejects any claimed roll in %s", text => {
    expect(reportsFateRoll(text)).toBe(true);
  });

  it.each([
    "二月十五，她活了下来。",
    "十一月十五日。",
    "午后十五点钟，她醒过来。",
    "她投了十一封信，信上写的是二月十五。",
    "十一点半，灯还亮着。",
    "她才有了一点力气，喝了两口药。",
    "一点，她说，只喝一点。",
    "她的病一点点退了。",
    "他把骰子收好，十五日出城。",
    "骰子停在十一月十五日那一页。",
    "骰子在碗里转了一圈。",
    "他捡起一颗二十面骰。",
    "命运骰用的是 d20。",
    "这一下，看运气。",
  ])("preserves ordinary narrative details in %s", text => {
    expect(reportsFateRoll(text)).toBe(false);
  });
});
