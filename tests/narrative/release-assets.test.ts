import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { LEGACY_STORY_VERSIONS, STORY_VERSION } from "@xueluo/contracts";
import { sourceInventory } from "../../packages/engine/src/retrieval/manifest.js";

// Editor assets and the optional index tool stay outside the save fingerprint.
const additionalFiles = [
  ["03_编剧补充规则.md", 8077, "aed6ba34760598f8ed7ef3c34c5db42a0d51e46d93b88547ca5aae69624067d6"],
  ["04_原文世界书.json", 25010, "7cd702cb9a92c226507514b7cce5a5e20eea2dc08e32b4e1ac597c11ce2bfbec"],
  ["索引/装载.py", 3736, "2587591cfe901e833f73c261e58c0519d78b8e155fb4680ce4d2541af8ecf3ec"],
  ["王府图/主持用/豫王府平面图_主持全图.png", 480731, "3c86ea536b9eb369ba2ad4292764a1ab80ce31e96db8e9d0cd7c46dbdfd44608"],
  ["王府图/主持用/豫王府平面图_按需显图.html", 297538, "085e510f07e25b6a6ce4d1b45fbd0300a599df4f5a571079351d3cb24d508cf0"],
  ["王府图/玩家用/豫王府平面图_初入前院.png", 257337, "b947024e68d190de8b932bbac622419e28d8d1106c4d42bf7b97fe629731f98f"],
  ["王府图/玩家用/豫王府平面图_绕府所见.png", 219061, "bee80ee7fea0dd467623e44730a4005c3f257e6d60d27c2c8ed82f9688166e54"],
] as const;
const source = new URL(`../../哀鸿·雪落无声_${STORY_VERSION}/`, import.meta.url);

it("accounts for every nested release file exactly once and matches the registered save fingerprint", async () => {
  const root = fileURLToPath(source);
  const files = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"));
  const paths = [...sourceInventory.map(entry => entry.path), ...additionalFiles.map(([path]) => path)];
  expect(paths.sort()).toEqual(files.sort());
  const registry = JSON.parse(await readFile(new URL("../../docs/story-releases/registry.json", import.meta.url), "utf8")) as {
    releases: { version: string }[];
  };
  const inventory = sourceInventory.map(({ path, size, sha256 }) => [path, size, sha256]);
  expect(registry.releases.filter(row => row.version === STORY_VERSION)).toEqual([expect.objectContaining({
    base_version: LEGACY_STORY_VERSIONS.at(-1), directory: `哀鸿·雪落无声_${STORY_VERSION}`, file_count: files.length,
    manifest_sha256: createHash("sha256").update(JSON.stringify(inventory)).digest("hex"),
  })]);
});

it.each(additionalFiles)("matches the approved story baseline for %s", async (path, size, sha256) => {
  const bytes = await readFile(new URL(path, source));
  expect(bytes.length).toBe(size);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(sha256);
});

it("registers the two player map drawings under neutral IDs", async () => {
  const publicRoot = new URL("../../frontend/public/", import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("media/v0.1/manifest.demo.json", publicRoot), "utf8")) as {
    assets: Record<string, { asset_id: string; kind: string; url: string }>;
  };
  const maps = Object.values(manifest.assets).filter(asset => asset.kind === "map");
  expect(maps.map(map => map.asset_id).sort()).toEqual(["map_mansion_courtyard", "map_mansion_perimeter"]);
  for (const [assetId, drawing] of [["map_mansion_courtyard", "初入前院"], ["map_mansion_perimeter", "绕府所见"]] as const) {
    const asset = manifest.assets[assetId]!;
    expect(asset.url).toBe(`./media/v0.1/${assetId}.png`);
    const [registered, original] = await Promise.all([
      readFile(new URL(asset.url, publicRoot)), readFile(new URL(`王府图/玩家用/豫王府平面图_${drawing}.png`, source)),
    ]);
    expect(registered.equals(original)).toBe(true);
  }
});
