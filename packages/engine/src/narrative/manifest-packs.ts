import type { WorldState } from "@xueluo/contracts/internal";
import { closedDayFor, storyEndingFor, storyStageFor } from "../domain/story-stage.js";
import { charactersPath, ruleSources, supplementRulesPath, type LoadManifest, type StoryIndex } from "../retrieval/index.js";

export function selectManifestFiles(manifest: LoadManifest, key: string, ending: keyof LoadManifest["endings"]) {
  const stage = manifest.stages[key];
  if (!stage) throw new Error("INVALID_STORY_STAGE");
  return [...new Set([...manifest.resident, ...stage, ...manifest.endings[ending]])];
}

export async function loadManifestPacks(index: StoryIndex, manifest: LoadManifest, state: WorldState) {
  const stage = storyStageFor(state);
  const key = stage + "/" + closedDayFor(state, stage);
  const ending = storyEndingFor(state);
  // finished has no subsequent model turn. The runtime appends the invitation
  // from its own source when it commits that final beat.
  const activePaths = selectManifestFiles(manifest, key, ending).slice(manifest.resident.length)
    .filter(path => path !== ruleSources.heInvitation.path || state.ending?.phase === "finished");
  const resident = manifest.resident.filter(path => path !== charactersPath && path !== supplementRulesPath);
  const paths = [...resident, ...activePaths, charactersPath];
  const books = new Map(await Promise.all(paths.map(async path =>
    [path, await index.fullBookWithRefs(path)] as const)));
  const text = (path: string) => books.get(path)!.text;
  const core = resident.map(text).join("");
  const active = activePaths.map(path => "<!-- " + path + " -->\n" + text(path)).join("\n");
  const all = new Set([...Object.values(manifest.stages).flat(), ...Object.values(manifest.endings).flat()]);
  const packs = {
    verified: true, core, active, recalled: "", removed: 0, kept: core + "\n\n" + active,
    minimum: core.length + text(charactersPath).length, removedRanges: [] as [number, number][],
    activePacks: [key, ...activePaths], recalledPacks: [] as string[],
    omittedPacks: [...all].filter(path => !books.has(path)),
  };
  // An unloaded dance script is evidence for the local perspective filter only.
  const dancePath = ruleSources.dance.path;
  const danceText = books.get(dancePath)?.text ?? await index.fullBook(dancePath);
  return { packs, danceText, characters: text(charactersPath),
    chapterRefs: [...books.values()].flatMap(book => book.chapterRefs) };
}

export type ManifestSelection = Awaited<ReturnType<typeof loadManifestPacks>>;
