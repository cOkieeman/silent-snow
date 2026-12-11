import type { NarrativeProposal, StoryContext, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { wineReunionAvailable } from "./banquet-wine.js";
import { canReconcile, endingFor, shouldRollFate, unresolvedDepartureRisk } from "./ending.js";

export const endingEvidenceInstructions = [
  "实际终局事实逐项提案。evidence 用简短中文概括本轮已经发生、玩家能够确认的事实。打算、许诺、猜测和未送达的消息不能充作证据。",
  "pianpian_health_observed 记实际病情（ill_at_risk、risk_resolved 或 dead）和 evidence。出城时病死风险未决，不可自行写定生死或解除风险。实际照护已经保住性命时不能再判她死于此病；若已证实死于其他缘故，dead 同时填 death_cause 为 other。",
  "正式放行可提 permission_obtained。实际离府提 pianpian_left_estate（together 说明知宥是否确实随她离府）；真正离京提 pianpian_departed（via 为 gate、boat 或 other，together 说明知宥是否确实随她离京）。两条均需 evidence。私逃需要已经谈妥，且是当事人自己的选择，同时用 passage_fact 引用 facts 中已经成立的可行通路。若本轮才办成通路，先记 player_observed 再提离府。",
  "实际收到多铎的确切消息提 duoduo_outcome_known（outcome 为 alive_confirmed、illness、by_zhiyou 或 other_death，附 evidence）。病故应由本局日历先记实。知宥本人确已死亡可提 zhiyou_died，附 evidence。",
  "实已到了此线终点或两人确有安全相聚机会时可提 ending_opportunity（safe_reunion 布尔值及 evidence）。她当面谈及旧事可提 reconciliation_spoken，即使尚未谈完。note 只记她实际说出的内容。若仍有问题等玩家回答，使用 npc_question_pending 与 settled:false；双方确已谈定才用 settled:true。",
  "命运骰、结局分类与宣布由引擎处理；只写眼前事实，不提前透露命运点数、几率或替两人决定余生。",
].join("\n");

const estate = new Set(["prince_residence", "prince_residence_doorway", "courtyard", "courtyard_outer_wall"]);

function requireState(condition: boolean): asserts condition {
  if (!condition) throw new Error("Story outcome lacks established state");
}

export class ReconciliationProposalError extends Error {
  constructor(readonly reason: "unavailable" | "missing_speaker" | "not_started") {
    super(reason);
  }
}

export function normalizePendingReconciliation(proposal: NarrativeProposal): NarrativeProposal {
  if (proposal.response_point.type !== "npc_question_pending" ||
      !proposal.events.some(event => event.type === "reconciliation_spoken" && event.settled)) return proposal;
  return { ...proposal, events: proposal.events.map(event =>
    event.type === "reconciliation_spoken" && event.settled ? { ...event, settled: false } : event) };
}

// Validate each event against the state established by all preceding approved events.
// Evidence describes the event for logging. It does not infer an outcome or a player action.
export function approvesEndingEvent(event: WorldEvent, state: WorldState, ctx: StoryContext, proposal: NarrativeProposal): boolean {
  const end = endingFor(state);
  const playerAction = ctx.command.command_type === "player_action";
  const canMovePlayer = playerAction && end.zhiyou_alive && ctx.decision?.succeeded !== false;
  const atFace = state.visibility === "face_to_face" && state.identity_known;
  const inEstate = estate.has(state.location);

  switch (event.type) {
    case "permission_obtained":
      requireState(inEstate && state.relationships === "agreed" && !end.left_estate && !wineReunionAvailable(state));
      return true;
    case "pianpian_cared_for":
      requireState(end.health !== "dead" && !ctx.fate && !shouldRollFate(ctx.state) && ctx.decision?.succeeded !== false);
      return true;
    case "pianpian_health_observed":
      requireState(end.health !== "dead" && !ctx.fate && !unresolvedDepartureRisk(state));
      if (event.health === "dead" && (end.care_received || end.health === "care_secured" || end.health === "risk_resolved")) {
        requireState(event.death_cause === "other");
      }
      if (event.health === "ill_at_risk") requireState(end.health === "no_symptoms");
      if (event.health === "risk_resolved") requireState(end.health === "ill_at_risk" || end.health === "care_secured");
      return true;
    case "pianpian_left_estate": {
      const passage = event.passage_fact;
      const canLeave = state.relationships === "permitted" ||
        (state.relationships === "agreed" && passage !== undefined && state.facts.includes(passage));
      requireState(!end.left_estate && end.health !== "dead" && state.identity_known &&
        canLeave);
      if (event.together === true) requireState(canMovePlayer && inEstate && atFace);
      if (event.together === undefined && state.visibility === "face_to_face") requireState(canMovePlayer);
      return true;
    }
    case "pianpian_departed":
      requireState(end.left_estate && end.departed_via === null && end.health !== "dead");
      if (event.together) requireState(canMovePlayer && state.identity_known);
      return true;
    case "zhiyou_died":
      requireState(end.zhiyou_alive);
      return true;
    case "duoduo_outcome_known": {
      if (state.banquet_wine?.joint_deaths) {
        requireState(event.outcome === "other_death" && !end.duoduo_news_known);
        return true;
      }
      requireState(end.duoduo === "unknown" || end.duoduo === "alive_confirmed");
      const recordedIllnessDeath = state.calendar?.milestones.doduo_illness_death !== undefined;
      if (recordedIllnessDeath || event.outcome === "illness") requireState(recordedIllnessDeath && event.outcome === "illness");
      if (event.outcome === "by_zhiyou") requireState(playerAction && end.zhiyou_alive && ctx.decision?.succeeded !== false);
      return true;
    }
    case "ending_opportunity":
      requireState(end.health !== "dead");
      if (event.safe_reunion) requireState(end.left_estate && end.zhiyou_alive && atFace);
      else requireState(inEstate || (playerAction && end.departed_via !== null));
      return true;
    case "reconciliation_spoken":
      if (!canReconcile(end) || !atFace || !playerAction) throw new ReconciliationProposalError("unavailable");
      if (!proposal.blocks.some(block => block.kind === "dialogue" && block.speaker === "pianpian" && block.text.trim())) {
        throw new ReconciliationProposalError("missing_speaker");
      }
      if (event.settled && end.reconciliation !== "in_progress") throw new ReconciliationProposalError("not_started");
      return true;
    default:
      return false;
  }
}
