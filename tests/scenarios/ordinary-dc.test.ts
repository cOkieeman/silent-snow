import { expect, it } from "vitest";
import { PendingDecisionSchema } from "@xueluo/contracts";
import { DecisionProposalSchema } from "@xueluo/contracts/internal";
import { lockRoll, makeDecision } from "../../packages/engine/src/domain/rules.js";

const proposal = DecisionProposalSchema.parse({
  kind: "ordinary", difficulty_dc: 20, specialty_key: "physique",
  action_summary: "拉着翩翩突围", success_stakes: "冲出重围", failure_stakes: "被拦下",
});

it("caps new proposals at 20 and keeps legacy pending decisions readable", () => {
  const pending = makeDecision("d", "t", proposal, null);
  for (const difficulty_dc of [21, 22]) {
    expect(DecisionProposalSchema.safeParse({ ...proposal, difficulty_dc }).success).toBe(false);
    const legacy = PendingDecisionSchema.parse({ ...pending, difficulty_dc });
    expect(lockRoll(legacy, 20).succeeded).toBe(false);
  }
});

it.each([
  [20, false, 19, false], [20, false, 20, true],
  [20, true, 17, false], [20, true, 18, true], [3, true, 1, true],
] as const)("DC %i, specialty %s, raw %i", (difficulty_dc, trained, raw, succeeded) => {
  const pending = makeDecision("d", "t", { ...proposal, difficulty_dc }, trained ? "physique" : null);
  expect(lockRoll(pending, raw)).toMatchObject({ total: raw + (trained ? 2 : 0), succeeded });
});
