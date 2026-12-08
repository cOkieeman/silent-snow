import { describe, expect, it } from "vitest";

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
