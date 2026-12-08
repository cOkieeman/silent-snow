import { PendingDecisionSchema } from "@xueluo/contracts";
import type { PendingDecision, PlayerCommand, Specialty } from "@xueluo/contracts";
import type { DecisionProposal, WorldState } from "@xueluo/contracts/internal";

export const GATE_RULE = "00§5.1";
export const TEACHING_DISCLOSURE = "这是原稿预设成功的偷听教学代掷。";
export function canEavesdrop(state: WorldState, command: PlayerCommand): boolean {
  if (state.location !== "yongding_gate" || !state.gate_queue || state.gate_tutorial_used || command.command_type !== "player_action") return false;
  const { text } = command.payload;
  const declined = /^(?:如果|假如|要是|若是)|(?:不|放弃|没打算)(?:去|再|想|要)?(?:偷听|窃听|细听|听清|听听|侧耳|竖起耳)/u;
  const speakingNpc = /听[^，。！？；]{0,8}(?:守卫|官差|门卒|兵丁|看院人)/u;
  const overhear = /偷听|窃听/u;
  const listen = /听|侧耳|竖起耳/u;
  const queueGroup = /前[面边方头](?:那)?(?:两个人|两个|两人|两位|那俩)|高个[^，。！？；]{0,12}矮个|队[中里](?:的)?(?:两个人|两人)/u;
  const attentive = /细听|听仔细|听清楚|听个分明|侧耳|竖起耳|屏息[^，。！？；]{0,6}听/u;
  const queueTalk = /(?:他们|前面|前边|前方|前头|俩人|那俩|两人|两个人|两位|队中人|队里的人)[^，。！？；]{0,12}(?:说|聊|谈|议论|嘀咕|嘟囔|担心什么|怕什么)/u;
  return !declined.test(text.trim()) && !speakingNpc.test(text) &&
    (overhear.test(text) || (listen.test(text) && queueTalk.test(text)) || (attentive.test(text) && queueGroup.test(text)));
}

export function gateRisk(state: WorldState, command: PlayerCommand): "conceal_fever" | "flee_guard" | undefined {
  if (state.location !== "yongding_gate" || !state.gate_queue || command.command_type !== "player_action") return;
  const { text } = command.payload;
  if (/^(?:如果|若|要是)|(?:不想|不打算|并未|没有|放弃)(?:再|去)?(?:抹|用雪|蒙混|逃|拔腿)/u.test(text.trim())) return;
  if (/雪/u.test(text) && /抹|敷/u.test(text) && /额头|额上/u.test(text) &&
      /蒙混|瞒过|骗过|摸不出.{0,8}(?:热|烧)/u.test(text)) return "conceal_fever";
  if (/(?:守卫|官差|兵丁).{0,12}(?:拦|抓|阻)/u.test(text) && /拔腿|脱身|逃跑|逃走|逃出/u.test(text)) return "flee_guard";
}

export function usefulOrdinaryRoll(proposal: DecisionProposal, specialty: Specialty | null): boolean {
  const bonus = specialty && specialty === proposal.specialty_key ? 2 : 0;
  const maximum = specialty === null && proposal.specialty_key ? 22 : 20 + bonus;
  return proposal.difficulty_dc > 1 + bonus && proposal.difficulty_dc <= maximum;
}

export function makeDecision(id: string, turn: string, proposal: DecisionProposal, specialty: Specialty | null): PendingDecision {
  const teaching = proposal.kind === "gate_eavesdropping";
  const relevant = teaching ? "cunning" : proposal.specialty_key;
  const bonus = specialty !== null && specialty === relevant ? 2 : 0;
  return PendingDecisionSchema.parse({
    decision_id: id, turn_id: turn, status: "proposed", action_summary: teaching ? "细听队伍中两人的谈话" : proposal.action_summary,
    difficulty_dc: teaching ? 10 : proposal.difficulty_dc, specialty_key: relevant, bonus,
    success_stakes: teaching ? "听清前面两人压低声音说的话。" : proposal.success_stakes,
    failure_stakes: teaching ? "仍只听到人声，没听清谈话内容。" : proposal.failure_stakes,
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
