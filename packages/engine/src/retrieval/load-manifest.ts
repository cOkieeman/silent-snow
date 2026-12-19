import { z } from "zod";
import { charactersPath, manualPath } from "./manifest.js";

export const loadManifestPath = "索引/装载.json";
export const supplementRulesPath = "03_编剧补充规则.md";
export const worldbookPath = "04_原文世界书.json";

// These names go to both filesystem and URL-backed loaders. Only literal, relative
// paths with forward slashes are portable between the two.
function isStoryPath(path: string) {
  return !/[\\:%?#<>"|*\u0000-\u001f\u007f]/u.test(path) &&
    path.split("/").every(part => part.length > 0 && part.trim() === part && !part.endsWith("."));
}

export function isBookPath(path: string) {
  return path.endsWith(".md") && isStoryPath(path);
}

const residentRoots = [manualPath, charactersPath, supplementRulesPath];
const residentBook = z.string().refine(path =>
  residentRoots.includes(path) || (path.startsWith("常驻/") && isBookPath(path)));
const stageBook = z.string().refine(path => /^(详本|简本)\//u.test(path) && isBookPath(path));
const endingBooks = z.array(z.string().refine(path => path.startsWith("后日谈/") && isBookPath(path)));
const stageKey = z.string().refine(key => {
  if (!/^1[0-6]\/(?:9|1[0-5])$/u.test(key)) return false;
  const [stage, closed] = key.split("/").map(Number);
  return closed! < stage!;
});

const loadManifestSchema = z.object({
  version: z.string().regex(/^27\.\d+$/u),
  entry: z.literal(manualPath),
  encoding: z.literal("utf-8"),
  guide: z.string().min(1),
  resident: z.array(residentBook).length(10).refine(paths =>
    new Set(paths).size === paths.length && residentRoots.every(path => paths.includes(path))),
  // Exactly 28 valid combinations exist, so a missing key cannot be
  // compensated for by a different (invalid) stage/closed pair.
  stages: z.record(stageKey, z.array(stageBook).min(1)).refine(rows => Object.keys(rows).length === 28),
  endings: z.object({
    未定: endingBooks, BE: endingBooks, NE: endingBooks, 无名: endingBooks, HE: endingBooks, PE: endingBooks,
  }).strict(),
  on_demand: z.array(z.string().refine(isStoryPath)),
  checks: z.record(z.string().min(1), stageKey),
}).strict();

export type LoadManifest = z.infer<typeof loadManifestSchema>;

export function parseLoadManifest(text: string): LoadManifest {
  try {
    return loadManifestSchema.parse(JSON.parse(text));
  } catch {
    // Never echo private paths or manuscript fragments from parser diagnostics.
    throw new Error("INVALID_STORY_SOURCE");
  }
}
