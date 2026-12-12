import { PendingDecisionSchema } from "@xueluo/contracts";
import type { PendingDecision, Specialty } from "@xueluo/contracts";
import type { DecisionProposal } from "@xueluo/contracts/internal";

export const GATE_RULE = "00§5.1";
export const TEACHING_DISCLOSURE = "这是原稿预设成功的偷听教学代掷。";
export function makeDecision(id: string, turn: string, proposal: DecisionProposal, specialty: Specialty | null): PendingDecision {
  const teaching = proposal.kind === "gate_eavesdropping";
  const relevant = teaching ? "cunning" : proposal.specialty_key;
  const bonus = specialty !== null && specialty === relevant ? 2 : 0;
  return PendingDecisionSchema.parse({
    decision_id: id, turn_id: turn, status: "proposed", action_summary: proposal.action_summary,
    difficulty_dc: teaching ? 10 : proposal.difficulty_dc, specialty_key: relevant, bonus,
    success_stakes: proposal.success_stakes,
    failure_stakes: proposal.failure_stakes,
    allow_gm_roll: true, allow_player_self_roll: true, rule_ref: teaching ? GATE_RULE : "00§2.2—2.4",
    roll_source: null, raw_roll: null, total: null, succeeded: null,
  });
}

export function lockRoll(decision: PendingDecision, reported?: number): PendingDecision {
  if (decision.raw_roll !== null) return decision;
  const scripted = reported === undefined && decision.rule_ref === GATE_RULE;
  const raw = reported ?? (scripted ? 14 + roll(5) : 1 + roll(20));
  const total = raw + decision.bonus;
  return PendingDecisionSchema.parse({
    ...decision, status: "rolled_locked", raw_roll: raw, total, succeeded: total >= decision.difficulty_dc,
    roll_source: reported !== undefined ? "player_self_report" : scripted ? "tutorial_scripted" : "standard_random",
    ...(scripted ? { source_disclosure: TEACHING_DISCLOSURE } : {}),
  });
}

function roll(sides: number): number {
  const span = 2 ** 32;
  const maximum = span - span % sides;
  const seed = new Uint32Array(1);
  do globalThis.crypto.getRandomValues(seed); while (seed[0]! >= maximum);
  return seed[0]! % sides;
}

export function drawFateRoll(): number { return 1 + roll(20); }

/** 00§2.5 classification for inputs already established by the story. */
export function fateRollEligible(facts: {
  symptomsEstablished: boolean; actuallyDeparted: boolean; unresolvedMortalRisk: boolean;
  sufficientCare: boolean; previouslyRolled: boolean;
}): boolean {
  return facts.symptomsEstablished && facts.actuallyDeparted && facts.unresolvedMortalRisk &&
    !facts.sufficientCare && !facts.previouslyRolled;
}
export function resolveFateRoll(raw: number): "survives" | "dies" {
  if (!Number.isInteger(raw) || raw < 1 || raw > 20) throw new RangeError("Invalid d20");
  return raw >= 11 ? "survives" : "dies";
}
