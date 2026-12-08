import type { StoryContext } from "@xueluo/contracts/internal";
import { possibleIllustrations } from "../domain/scene-illustrations.js";

export function illustrationsForRequest(ctx: StoryContext, exposed: ReadonlySet<string>) {
  if (ctx.command.command_type === "ooc_question") return [];
  const allowArrival = ctx.command.command_type === "player_action" && ctx.decision?.succeeded !== false;
  return possibleIllustrations(ctx.state, exposed, allowArrival);
}
