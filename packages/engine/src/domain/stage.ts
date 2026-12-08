import type { PlayerStage, PresentationCue } from "@xueluo/contracts/public";
import type { WorldState } from "@xueluo/contracts/internal";

const backgrounds: Partial<Record<WorldState["location"], PlayerStage["background_asset_id"]>> = {
  yongding_gate: "bg_yongding_gate_dusk",
  courtyard: "bg_courtyard_interior_quiet",
  courtyard_outer_wall: "bg_courtyard_outer_wall",
  road: null,
  outside_beijing: null,
};

export function projectStage(state: WorldState, approved: readonly PresentationCue[]): PlayerStage {
  let character: string | null = null;
  if (state.visibility === "face_to_face" && state.identity_known) {
    character = state.active_stage ?? null;
    for (const cue of approved) {
      if (cue.channel !== "character_stage" || cue.visibility_mode !== "face_to_face") continue;
      character = cue.action === "show" || cue.action === "update" ? cue.asset_id : null;
    }
  }
  return {
    background_asset_id: backgrounds[state.location] ?? null,
    character_asset_id: character,
    visibility_mode: state.visibility,
  };
}
