import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

function runSync(args: string[], status = 0) {
  const result = spawnSync(process.execPath, ["scripts/sync-from-script.mjs", ...args, "--no-fetch", "--json"], {
    encoding: "utf8", windowsHide: true,
  });
  expect(result.status, result.stderr).toBe(status);
  return JSON.parse(result.stdout);
}

it("validates the modular release recursively, retaining the single-book reader and comparing the actual opening", () => {
  const current = runSync(["validate", "--source", "dir:哀鸿·雪落无声_v27.0"]);
  expect(current.validation.files).toHaveLength(46);
  expect(current.validation.files).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: "详本/15.md" }), expect.objectContaining({ path: "简本/15.md" }),
    expect.objectContaining({ path: "王府图/玩家用/豫王府平面图_初入前院.png" }),
  ]));
  const legacy = runSync(["validate", "--source", "dir:哀鸿·雪落无声_v26.5"]);
  expect(legacy.validation.ok).toBe(true);
  const diff = runSync(["diff", "--from", "v26.5", "--to", "v27.0"]);
  expect(diff.gateOpeningChanged).toBe(false);
  expect(diff.changedFiles).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: "索引/装载.json", status: "added" }),
    expect.objectContaining({ path: "详本/10.md", status: "added" }),
  ]));
}, 15_000);

it("rejects malformed manifests, missing modules, wrong-book anchors and broken internal links", async () => {
  const root = await mkdtemp(join(tmpdir(), "xueluo-sync-"));
  try {
    await cp("哀鸿·雪落无声_v27.0", root, { recursive: true });
    const manifest = join(root, "索引/装载.json");
    const doc = JSON.parse(await readFile(manifest, "utf8"));
    doc.stages["10/9"].push("../other.md");
    doc.stages["16/15"].push("简本/15.md");
    delete doc.stages["14/13"];
    doc.stages["14/14"] = ["详本/14.md"];
    await writeFile(manifest, "\uFEFF" + JSON.stringify(doc));
    await rm(join(root, "简本/10.md"));
    const banquet = join(root, "详本/15.md");
    await writeFile(banquet, (await readFile(banquet, "utf8")).replace('id="dance-15"', 'id="dance-missing"'));
    const opening = join(root, "详本/10.md");
    await writeFile(opening, (await readFile(opening, "utf8")).replace("> 顺治六年", "> 修改开场，顺治六年") +
      "\n[断链](../简本/15.md#missing)\n");
    const { validation, diff } = runSync(["validate", "--source", "dir:" + root], 1);
    expect(validation.ok).toBe(false);
    for (const part of ["../other.md", "16/15 文件重复", "14/13", "简本/10.md", "详本/15.md 缺少运行锚点或标题: dance-15",
      "详本/10.md 引用失效: ../简本/15.md#missing"]) {
      expect(validation.errors).toContainEqual(expect.stringContaining(part));
    }
    expect(diff.gateOpeningChanged).toBe(true);
    expect(diff.bookChanges["详本/10.md"].modified).toContain("第一段 队伍里 (#gate-opening)");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);
