import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, matchesGlob, resolve } from "node:path";
import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import { validateWorldbook } from "../../scripts/validate-worldbook.mjs";
import {
  createOverlayStoryLoader, exportEditableStoryCopy, readWorldbook, WORLDBOOK_FILE,
} from "../../frontend/server/storyOverrideLoader.mjs";

const root = resolve("哀鸿·雪落无声_" + STORY_VERSION);
const filename = WORLDBOOK_FILE;
const official = await readFile(join(root, filename), "utf8");
const draft = { version: 1, entries: [
  { id: "draft", title: "仅供试戏", enabled: true, keywords: ["试戏"], content: "独立草稿。" },
] };

it("includes the official 04 in Electron resources and keeps the editor, export and engine in sync", async () => {
  const spec = JSON.parse(await readFile("frontend/electron-builder.json", "utf8"));
  const story = spec.extraResources.find(resource => resolve("frontend", resource.from) === root);
  expect(story.filter.some(pattern => !pattern.startsWith("!") && matchesGlob(filename, pattern))).toBe(true);
  expect(story.filter.some(pattern => pattern.startsWith("!") && matchesGlob(filename, pattern.slice(1)))).toBe(false);
  const dir = await mkdtemp(join(tmpdir(), "xueluo-wb-"));
  try {
    let config = { enabled: false };
    const loader = createOverlayStoryLoader(root, () => config);
    const check = async expected => {
      expect(JSON.parse(await loader.readText(filename))).toEqual(expected);
      expect(JSON.parse(Buffer.from(await loader.readBytes(filename)).toString())).toEqual(expected);
      expect(await readWorldbook(root, config)).toEqual(expected);
    };
    await check(JSON.parse(official));
    config = { enabled: true, mode: "files", files: { [filename]: JSON.stringify(draft) } };
    await check(draft);
    await exportEditableStoryCopy(root, dir, config);
    expect(JSON.parse(await readFile(join(dir, filename), "utf8"))).toEqual(draft);
    config = { enabled: true, mode: "folder", folderPath: dir };
    await check(draft);
    await writeFile(join(dir, filename), '{"version":1,"entries":[]}');
    await check({ version: 1, entries: [] });
    config.enabled = false;
    await check(JSON.parse(official));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each([
  ["android", "app/src/main/assets/public"],
  ["ios", "App/App/public"],
])("stages the exact 04 bytes on %s without the original novel or a generator", async (platform, target) => {
  const sandbox = await mkdtemp(join(tmpdir(), "xueluo-wb-stage-"));
  try {
    const manuscript = join(sandbox, "哀鸿·雪落无声_" + STORY_VERSION);
    const frontend = join(sandbox, "frontend");
    const script = "stage-" + platform + "-story.mjs";
    await mkdir(manuscript);
    await mkdir(join(frontend, "scripts"), { recursive: true });
    await mkdir(join(frontend, platform));
    await copyFile(join("frontend/scripts", script), join(frontend, "scripts", script));
    await writeFile(join(manuscript, filename), official);
    execFileSync(process.execPath, [join(frontend, "scripts", script)], { cwd: frontend });
    expect(await readFile(join(frontend, platform, target, "xueluo-story", filename), "utf8")).toBe(official);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

it("validates 04 without shortening text or silently accepting unusable entries", () => {
  expect(validateWorldbook(official).errors).toEqual([]);
  const check = (...entries) => validateWorldbook(JSON.stringify({ version: 1, entries }));
  const entry = draft.entries[0];
  expect(check({ ...entry, content: "文".repeat(2401) })).toMatchObject({ errors: [], warnings: [expect.stringContaining("2400")] });
  expect(check(entry, entry).errors.join()).toContain("重复 id");
  expect(check({ ...entry, keywords: [42], source_ref: 1 }).errors).toHaveLength(2);
  expect(validateWorldbook("{").errors).toHaveLength(1);
});
