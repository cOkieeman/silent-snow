import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";

// These six official files are checked at release time. The hot-loaded writer
// rules and the author's private working maps are not dependencies of save import.
const additionalFiles = [
  ["03_编剧补充规则.md", 10311, "fd08b7e34f44b92f622bc6b79102ffd3239339ba6f4556964da43a187e42b323"],
  ["04_原文世界书.json", 24833, "cd92ca1d2dc0b7fc4f28d17cf30534f9cae317d9f15a2b9c330912981c4cba4d"],
  ["王府图/主持用/豫王府平面图_主持全图.png", 480731, "3c86ea536b9eb369ba2ad4292764a1ab80ce31e96db8e9d0cd7c46dbdfd44608"],
  ["王府图/主持用/豫王府平面图_按需显图.html", 297538, "085e510f07e25b6a6ce4d1b45fbd0300a599df4f5a571079351d3cb24d508cf0"],
  ["王府图/玩家用/豫王府平面图_初入前院.png", 257337, "b947024e68d190de8b932bbac622419e28d8d1106c4d42bf7b97fe629731f98f"],
  ["王府图/玩家用/豫王府平面图_绕府所见.png", 219061, "bee80ee7fea0dd467623e44730a4005c3f257e6d60d27c2c8ed82f9688166e54"],
] as const;
const source = new URL(`../../哀鸿·雪落无声_${STORY_VERSION}/`, import.meta.url);

it.each(additionalFiles)("matches the publisher's original bytes for %s", async (path, size, sha256) => {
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
