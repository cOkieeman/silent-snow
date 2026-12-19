import { expect, it } from "vitest";
import { hostVoiceLines } from "../../frontend/src/reader/hostVoice.js";
import { createStoryIndex, ruleSources } from "../../packages/engine/src/retrieval/index.js";
import { storySource } from "../support/game.js";

function row(block_id: string, text: string, candidate_id = "current") {
  return { kind: "narration" as const, text, block_id, candidate_id };
}

it("uses the host face for the two calls and bonuses, leaving memories and dialogue alone", async () => {
  const { path, anchor } = ruleSources.banquetIce;
  const chapter = (await createStoryIndex(storySource).section(path, anchor)).text;
  const lines = chapter.split(/\r?\n/u).filter(line => line.startsWith("> ")).map(line => line.slice(2).replace(/\*\*/gu, ""));
  const blocks = lines.map((line, i) => ({
    ...row(String(i), line),
    kind: i >= lines.indexOf("「知宥！」") && i < lines.lastIndexOf("主持人") && line.startsWith("「")
      ? "dialogue" as const : "narration" as const,
  }));
  const voices = hostVoiceLines(blocks);
  expect(blocks.filter(b => voices.has(b.block_id)).map(b => b.text)).toEqual([
    "主持人", "「你掉进了冰窟窿里。要从这里上来，得掷一颗二十面骰。」", "「难度二十。」",
    "主持人", "「现在算加值。」", "+3。", "+2。", "+2。", "+3。", "+3。", "+10。",
    "「你的加值合计 23。」", "「把骰子收起来吧。」", "「你已经成功了。」",
  ]);
});

it("keeps a markerless announcement local to the right lines and candidate", () => {
  const result = hostVoiceLines([
    row("old", "「难度二十。」", "old"),
    row("call", "「难度二十。」\n\n雪停了。\n「还记得吗？」"),
    row("sum", "＋10。\r\n「你的加值合计 **20**。」\r\n「好。」\r\n风轻了。"),
    { ...row("player", "主持人：稍等。"), kind: "player_action" },
  ]);
  expect(result).toEqual(new Map([["call", new Set([0])], ["sum", new Set([0, 1, 2])]]));
});
