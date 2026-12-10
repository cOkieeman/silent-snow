import type { PlayerMapAssetId } from "@xueluo/contracts";
import type { WorldState } from "@xueluo/contracts/internal";

export function unlockedPlayerMaps(state: WorldState): PlayerMapAssetId[] {
  const maps: PlayerMapAssetId[] = [];
  if (state.mansion?.front_courtyard_seen) maps.push("map_mansion_courtyard");
  const wall = state.calendar?.wall;
  if (wall?.site === "main_residence" && wall.discovered_at) maps.push("map_mansion_perimeter");
  return maps;
}
