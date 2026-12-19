import { expect, it } from "vitest";
import { perspective } from "../../packages/engine/src/narrative/perspective.js";
import { planRecentHistory } from "../../packages/engine/src/narrative/recent-history.js";
import { dynamicTrial } from "../support/dynamic-replay.js";
import { continuityContext, continuityTrials } from "../support/continuity-trials.js";

const base = continuityTrials.find(t => t.name === "W04")!;
function request(input: string) {
  return continuityContext({ ...base, input, turns: [] });
}

it("places the original quoted line before both later disclosures in the adopted history", async () => {
  const { ctx, ids } = await dynamicTrial("51");
  const scope = perspective(ctx, "");
  const source = ctx.history.find(b => b.candidate_id === ids[48] && b.kind === "dialogue" && b.text.includes("「"))!;
  expect(scope.labels.get(source.block_id)).toContain("追溯来由止于此句");
  expect(scope.excluded.has(source.block_id)).toBe(false);
  expect(scope.instructions.join("")).not.toContain(/「([^」]+)」/u.exec(source.text)![1]!);
  const plan = planRecentHistory(ctx, 20000, 16, 4, scope.labels);
  const marked = plan.history.find(b => b.范围?.includes("追问的原话"));
  expect(marked?.内容).toBe(source.text);
  expect(marked?.说话者).toBe(source.speaker!.display_name);
  for (const i of [49, 50]) {
    const next = ctx.history.find(b => b.candidate_id === ids[i] && b.kind === "player_action")!;
    expect(scope.labels.get(next.block_id)).toContain("原话之后");
  }
  expect(scope.instructions.join("")).toContain("遮挡面");
});

it("distinguishes showing only a corner, full disclosure and a reported solo experience", async () => {
  const prompts: string[] = [];
  for (const name of ["50", "52", "53"]) prompts.push(perspective((await dynamicTrial(name)).ctx, "").instructions.join(""));
  expect(prompts[0]).toContain("遮挡面");
  expect(prompts[1]).not.toContain("遮挡面");
  expect(prompts[2]).toContain("独处");
  expect(prompts[2]).not.toContain("遮挡面");
});

it("marks a same-turn boundary without copying a source or consulting a future branch", () => {
  const ctx = request("我问掌柜：「你刚才唱的那句，是谁教你的？」");
  const add = (text: string, speaker = false) => ctx.history.push({
    text, seq: ctx.history.length, candidate_id: "source", turn_id: "source", block_id: "b" + ctx.history.length,
    kind: speaker ? "dialogue" : "narration",
    ...(speaker && { speaker: { display_name: "掌柜", identity_confirmed: true as const } }),
  });
  add("堂前一阵风。");
  add("我只会唱那句「万壑千山随我去」。", true);
  add("你这才把乐谱交给他。");
  add("我还会唱这句「天涯倦客」。", true);
  ctx.history[3]!.turn_id = ctx.turn_id;
  ctx.history_moments!.push({ candidate_id: "source", visibility: "face_to_face", clock: ctx.state.calendar!.clock });
  const scoped = perspective(ctx, "");
  expect(scoped.labels.get("b1")).toContain("原话");
  expect(scoped.labels.get("b2")).toContain("原话之后");
  expect(scoped.labels.has("b0") || scoped.labels.has("b3")).toBe(false);
  expect(scoped.instructions.join("")).not.toContain("万壑");
  ctx.history[3]!.turn_id = "source";
  expect(perspective(ctx, "").labels.size).toBe(0);
  ctx.history_moments![0]!.visibility = "offstage";
  ctx.history.pop();
  expect(perspective(ctx, "").labels.size).toBe(0);
});

it.each([
  ["我只掀开匣盖一条缝，里层还盖着。", true],
  ["我只展开一角，想了想又全部摊开。", false],
  ["我问她：「要不要只展示一点？」", false],
  ["我打算只揭开小窗。", false],
  ["我只让她决定去留。", false],
])("respects what was actually shown in %s", (text, limited) => {
  expect(perspective(request(text), "").instructions.join("").includes("遮挡面")).toBe(limited);
});
