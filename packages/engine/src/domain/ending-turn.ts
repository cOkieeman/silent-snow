import type { ResponsePoint } from "@xueluo/contracts/public";
import type { EndingOutcome, NarrativeProposal, StoryContext, WorldEvent } from "@xueluo/contracts/internal";
import { canReconcile, classifyEnding, endingFor, shouldRollFate } from "./ending.js";
import { reduceEvent, reduceEvents } from "./reducer.js";

type Plan = { proposal:NarrativeProposal; events:WorldEvent[]; response:ResponsePoint; suggested_actions?: string[] };
const announcement: Record<EndingOutcome,string> = {
  BE:"《哀鸿：雪落无声》到这里结束了。翩翩没能活下来。此局为 BE。",
  NE:"《哀鸿：雪落无声》到这里结束了。翩翩仍然活着，这一局却没能逃离。此局为 NE。",
  HE:"《哀鸿：雪落无声》到这里结束了。翩翩活着出了北京，多铎已经病亡。恭喜你打出 HE，谢谢游玩。",
  PE:"《哀鸿：雪落无声》到这里结束了。翩翩活着离开北京，多铎由知宥亲手了结。恭喜你打出 PE，谢谢游玩。",
  UNNAMED:"《哀鸿：雪落无声》到这里结束了。翩翩活着逃出北京，多铎仍在人世。这是无名结局。",
  OTHER:"《哀鸿：雪落无声》到这里结束了。翩翩活着逃离，多铎的实际死因在原分类表之外。此局结局代号待定。",
};

export function finalizeEndingTurn(context: StoryContext, plan: Plan): Plan {
  if (context.command.command_type === "ooc_question" || plan.proposal.decision) return plan;
  const events = [...plan.events];
  const blocks = [...plan.proposal.blocks];
  let response = plan.response;
  if (context.fate) {
    events.push({type:"fate_resolved",survived:context.fate.survived});
  }
  const old = endingFor(context.state);
  let state = reduceEvents(context.state, events);
  // An explicit recorded transition preserves replay of pre-v25.1 departures, which went straight to the die.
  const careWindow = !old.departed_via && shouldRollFate(state) ? "open"
    : old.departure_care_window === "open" ? "spent" : null;
  if (careWindow) {
    const event = { type: "departure_care_window", status: careWindow } as const;
    events.push(event);
    state = reduceEvent(state, event);
    if (careWindow === "open") response = { type: "free_action" };
  }
  const next = endingFor(state);
  const outcome = classifyEnding(state);

  if (shouldRollFate(state)) {
    blocks.push({kind:"narration",text:"这一下，看运气。"});
  } else if (!old.outcome && outcome) {
    const winePerfectEnding = outcome === "PE" && state.banquet_wine?.joint_deaths;
    blocks.push({kind:"ending",text:winePerfectEnding
      ? "《哀鸿：雪落无声》到这里结束了。两王因宴酒同夜身亡，翩翩和知宥一同离京，活了下来。恭喜你打出 PE，谢谢游玩。"
      : announcement[outcome]});
    events.push({type:"ending_announced",outcome});
    if (canReconcile(next)) {
      const question = next.reconciliation_notes.length
        ? "上次没说完的那件事，你还愿意听我说么？"
        : "知宥，在府里时，我有些话没敢说。你这会儿可肯听么？";
      blocks.push(
        {kind:"narration",text:"后来两人总算在一处歇脚的住处坐定。门已掩上，谁也不必赶着去下一程。"},
        {kind:"dialogue",speaker:"pianpian",text:question},
      );
      events.push({type:"ending_phase_changed",phase:"reconciliation"});
      response = {type:"npc_question_pending",question};
    } else if (outcome === "BE" && next.zhiyou_alive) {
      response = {type:"free_action"};
    } else {
      events.push({type:"ending_phase_changed",phase:"afterword"});
      response = {type:"continue_allowed"};
    }
  } else if ((old.phase === "reconciliation" && next.reconciliation === "spoken") || old.phase === "announced") {
    events.push({type:"ending_phase_changed",phase:"afterword"});
    response = {type:"continue_allowed"};
  } else if (old.phase === "afterword") {
    events.push({type:"ending_phase_changed",phase:"finished"});
    response = {type:"ended_or_epilogue"};
  } else if (!next.zhiyou_alive && !outcome) {
    response = {type:"continue_allowed"};
  }
  if (response !== plan.response) events.push({type:"response_point_set",response_point:response});
  return { ...plan, events, response, proposal: { ...plan.proposal, blocks },
    ...(context.fate || shouldRollFate(state) || response.type === "ended_or_epilogue" ? { suggested_actions: undefined } : {}),
  };
}
