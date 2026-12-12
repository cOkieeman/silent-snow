import { PlayerMapAssetIdSchema, type PlayerMapAssetId } from "@xueluo/contracts";
import type { WorldState } from "@xueluo/contracts/internal";

export function unlockedPlayerMaps(state: WorldState): PlayerMapAssetId[] {
  const maps = new Set<PlayerMapAssetId>();
  if (state.mansion?.front_courtyard_seen) maps.add("map_mansion_courtyard");
  const wall = state.calendar?.wall;
  if (wall?.site === "main_residence" && wall.discovered_at) maps.add("map_mansion_perimeter");
  for (const map of state.host?.maps ?? []) maps.add(map);
  // Keep the pre-existing public order, including when two maps are granted in reverse order.
  return PlayerMapAssetIdSchema.options.filter(id => maps.has(id));
}
