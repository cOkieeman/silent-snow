import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { inventoryReferences } from "../../packages/engine/src/narrative/inventory-references.js";
import { hostProposal } from "../../packages/engine/src/narrative/proposal-extractor.js";
import { buildWriterPrompt, type WriterPromptMaterial } from "../../packages/engine/src/narrative/writer.js";

const blue = "纸船一只（船底画蓝花）";
const red = "纸船一只（船底画红花）";
const blocks = [{ kind: "narration" as const, text: "两只纸船一左一右。" }];
function context(inventory: string[], branch_id = "original"): StoryContext {
  const fixture = internalFixtures.S01;
  return { story_version: STORY_VERSION, campaign_id: "case", branch_id, turn_id: "t",
    generation_attempt_id: "a", state_version: 0, session_revision: 0, history: [],
    command: { ...fixture.commands[0]!, command_type: "player_action", payload: { text: "我看看桌面。" } },
    state: { ...fixture.initial_state, intro_pending: false, inventory } };
}

function prompt(ctx: StoryContext, options: Partial<WriterPromptMaterial> = {}) {
  return JSON.parse(buildWriterPrompt(ctx, { history: [], excerpts: [], ...options }).user);
}

it("uses one inventory with stable keys across reordered and divergent branches", () => {
  const ctx = context([blue, red]);
  const original = prompt(ctx);
  const [blueKey, redKey] = [...inventoryReferences(ctx.state.inventory)!.keys()] as [string, string];
  expect(original.本轮交出对照).toBeUndefined();
  expect(JSON.stringify(original).split(blue)).toHaveLength(2);
  const fork = context([red, "手帕", blue], "fork");
  expect(prompt(fork).主持记录.旧档只读背景).toEqual([red, "手帕", blue]);
  expect(hostProposal(fork, blocks, { items_given: [blueKey] }).ruling?.items_given).toEqual([blue]);
  fork.state.inventory = [red];
  expect(hostProposal(fork, blocks, { items_given: [blueKey] }).ruling?.items_given).toEqual([]);
  expect(ctx.state.inventory).toEqual([blue, red]);
  expect(hostProposal(ctx, blocks, { items_given: [blueKey] }).ruling?.items_given).toEqual([blue]);
});

it("falls back to complete literal names on duplicate keys, reserved-looking old names or hash collisions", () => {
  const a = "纸船（1408）", b = "纸船（2162）";
  const [same] = inventoryReferences([a])!.keys();
  expect(inventoryReferences([b])!.get(same!)).toBe(b);
  for (const items of [[a, b], [blue, blue], ["物#123456", blue]]) {
    const ctx = context(items);
    expect(prompt(ctx).主持记录.旧档只读背景).toEqual(items);
    expect(prompt(ctx).本轮存档核对).not.toMatch(/物件编号|items_given/u);
    expect(hostProposal(ctx, blocks, { items_given: [items[0]!] }).ruling?.items_given).toEqual([items[0]]);
  }
  const collision = context([a, b]);
  expect(hostProposal(collision, blocks, { items_given: [same!] }).ruling?.items_given).toEqual([]);
  expect(hostProposal(collision, blocks, { items_given: [same + "（用尽）"] }).ruling?.items_given).toEqual([]);
});

it("requires one complete current key or literal name before a single parenthetical use note", () => {
  const ctx = context([blue, red]);
  const [key, other] = inventoryReferences(ctx.state.inventory)!.keys();
  const given = (item: string) => hostProposal(ctx, blocks, { items_given: [item] }).ruling?.items_given;
  expect(given(key + " (已交还)")).toEqual([blue]);
  expect(given(red + "（送人）")).toEqual([red]);
  for (const bad of [key + "（归还", key + "（归还)", key + "（）", key + "( )", key + "（归还）后",
    key + "（" + other + "）", key + " 与 " + other + "（归还）", "交还" + key + "（归还）"]) {
    expect(given(bad)).toEqual([]);
  }
  for (const bad of ["纸船一只（归还）", blue + "（归还）（另借）", blue + "（归还）后", blue + "的残片（丢弃）"]) {
    expect(given(bad)).toEqual([bad]);
  }
  ctx.state.inventory = [red];
  expect(given(key + "（归还）")).toEqual([]);
  ctx.state.inventory = ["手帕", "手帕（蓝）"];
  expect(given("手帕（蓝）")).toEqual(["手帕（蓝）"]);
  ctx.state.inventory = ["手帕", "木牌"];
  expect(given("手帕（已交还）")).toEqual(["手帕"]);
  ctx.state.inventory = ["手帕", "手帕"];
  expect(given("手帕（已交还）")).toEqual(["手帕（已交还）"]);
});

it("does not save stale internal keys as new items when a branch no longer holds them", () => {
  const [key] = inventoryReferences([blue])!.keys();
  const ctx = context([], "fork");
  const proposal = hostProposal(ctx, blocks, { items_given: [key!, "旧手帕"], items_received: [key!, "木牌"] });
  expect(proposal.ruling).toEqual({ items_given: ["旧手帕"], items_received: ["木牌"] });
});

it("keeps the written name of a newly borrowed lamp without minting copies from existing keys", () => {
  const ctx = context([blue]);
  const [current] = inventoryReferences(ctx.state.inventory)!.keys();
  const lamp = "小油灯一盏（泰来店借得，退房前当面归还，油钱已付）";
  const incoming = ["物#771204 " + lamp, current + " " + blue, current!, "物#177012", "物#771204 物#991122"];
  expect(hostProposal(ctx, blocks, { items_received: incoming }).ruling?.items_received).toEqual([lamp]);
  expect(prompt(ctx).本轮存档核对).toContain("exchanges");
});

it("retains every attempted handoff for the existing wait authorization check", () => {
  const ctx = context([blue]);
  ctx.command = { ...ctx.command, command_type: "fast_forward", payload: { minutes: 15 } };
  const [key] = inventoryReferences(ctx.state.inventory)!.keys();
  for (const item of [blue, key!, key + "（已还）", blue + "（已还）", key + "（已还"]) {
    const draft = hostProposal(ctx, blocks, { items_given: [item] }, 1);
    expect(() => approveNarrative(ctx, draft)).toThrow("Waiting does not authorize another action");
  }
});

it("keeps the previous short-name format and decoder only with the switch off", () => {
  const ctx = context([blue, red, "荷包"]);
  ctx.stable_item_refs = false;
  const old = prompt(ctx);
  expect(old.主持记录.旧档只读背景).toEqual(ctx.state.inventory);
  expect(old.本轮交出对照).toBeUndefined();
  expect(old.本轮存档核对).not.toContain("左侧短名");
  expect(hostProposal(ctx, blocks, { items_given: ["物2·纸船一只"] }).ruling?.items_given).toEqual([red]);
  expect(hostProposal(ctx, blocks, { items_given: ["物2·纸船一只（送人）"] }).ruling?.items_given).not.toContain(red);
  ctx.stable_item_refs = true;
  expect(hostProposal(ctx, blocks, { items_given: ["物2·纸船一只"] }).ruling?.items_given).not.toContain(red);
});

it("uses raw names for short inventories and both prompt-budget fallbacks", () => {
  const short = context(["木牌", "旧手帕"]);
  expect(prompt(short).主持记录.旧档只读背景).toEqual(short.state.inventory);
  const ctx = context([blue, red]);
  for (const opts of [{ omitContinuityHints: true }, { omitItemReferences: true }]) {
    const reduced = prompt(ctx, opts);
    expect(reduced.主持记录.旧档只读背景).toEqual(ctx.state.inventory);
    expect(reduced.本轮交出对照).toBeUndefined();
    expect(reduced.本轮存档核对 ?? "").not.toMatch(/物件编号|items_given/u);
  }
});

it("keeps an active key out of suggestions and visible text without touching other numbers", () => {
  const ctx = context([blue, red]);
  const [key] = inventoryReferences(ctx.state.inventory)!.keys();
  const draft = hostProposal(ctx, blocks, { items_given: [key!], suggested_actions: ["拿起" + key, "看看窗外"] });
  expect(approveNarrative(ctx, draft).suggested_actions).toEqual(["看看窗外"]);
  expect(() => approveNarrative(ctx, { ...draft, blocks: [{ kind: "narration", text: key + "在桌上。" }] })).toThrow();
  const text = "包裹上写着123456，账签上还有" + key + "7。";
  expect(approveNarrative(ctx, { ...draft, blocks: [{ kind: "narration", text }] }).proposal.blocks[0]!.text).toBe(text);
});
