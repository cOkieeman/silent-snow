import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import { HostRulingSchema, type StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { inventoryReferences } from "../../packages/engine/src/narrative/inventory-references.js";
import { hostProposal } from "../../packages/engine/src/narrative/proposal-extractor.js";
import { parseWriterDraft, WriterOutputError } from "../../packages/engine/src/narrative/writer.js";

const blocks = [{ kind: "narration", text: "婆婆将折好的信递给你。" }];
const letter = "家信一封（婆婆托带，尚未送达）";
const parse = (ruling: unknown) => parseWriterDraft(JSON.stringify({ blocks, ruling }));

it("accepts only the exact item wrapper on the wire and preserves names, order, and duplicates", () => {
  const original = { items_received: [letter, "木牌", "木牌"], items_given: [" 旧手帕 "], notes: ["托带"] };
  const wrapped = { ...original, items_received: [{ item: letter }, "木牌", { item: "木牌" }],
    items_given: [{ item: " 旧手帕 " }] };
  expect(parse(wrapped)).toEqual(parse(original));
  expect(parse(wrapped)).toEqual({ blocks, ruling: original });
  expect(HostRulingSchema.safeParse(wrapped).success).toBe(false);
});

it("rejects extra information, ill-typed items and malformed lists without dropping other records", () => {
  for (const field of ["items_given", "items_received"]) {
    for (const entry of [
      { item: letter, note: "暂存" }, { item: letter, quantity: 2 }, { item: letter, owner: "掌柜" },
      { item: letter, extra: null }, { name: letter }, { item: { item: letter } },
      { item: [letter] }, { item: null }, { item: 1 }, { item: "" }, { item: "  " }, { item: "纸".repeat(4097) },
    ]) {
      expect(() => parse({ [field]: ["木牌", entry] })).toThrow(WriterOutputError);
    }
    expect(() => parse({ [field]: { item: letter } })).toThrow(WriterOutputError);
    expect(() => parse({ [field]: Array(33).fill({ item: letter }) })).toThrow(WriterOutputError);
  }
  for (const field of ["notes", "facts", "memories", "milestones"]) {
    expect(() => parse({ [field]: [{ item: letter }] })).toThrow(WriterOutputError);
  }
});

it("resolves the original inventory reference once and still rejects transfers while waiting", () => {
  const fixture = internalFixtures.S01;
  const inventory = ["纸船一只（画了月亮）", "纸船一只（写了苇灯）"];
  const ctx: StoryContext = {
    story_version: STORY_VERSION, campaign_id: "items", branch_id: "main", turn_id: "t",
    generation_attempt_id: "a", state_version: 0, session_revision: 0, history: [],
    command: { ...fixture.commands[0]!, command_type: "player_action", payload: { text: "我交还画月亮的纸船，接过信。" } },
    state: { ...fixture.initial_state, intro_pending: false, inventory },
  };
  const [key] = inventoryReferences(inventory)!.keys();
  const draft = parse({ items_given: [{ item: key }], items_received: [{ item: letter }] });
  const { events } = approveNarrative(ctx, hostProposal(ctx, draft.blocks, draft.ruling!));
  expect(events.filter(event => event.type === "host_recorded")).toEqual([
    { type: "host_recorded", change: { items_given: [inventory[0]], items_received: [letter] } },
  ]);
  expect(reduceEvents(ctx.state, events).inventory).toEqual([inventory[1], letter]);
  const wait: StoryContext = { ...ctx, command: { ...ctx.command, command_type: "fast_forward", payload: { minutes: 15 } } };
  const pending = hostProposal(wait, draft.blocks, draft.ruling!, 1);
  expect(() => approveNarrative(wait, pending)).toThrow("Waiting does not authorize another action");
});

it("spends only the identified original on a use branch and leaves the unused fork intact", () => {
  const fixture = internalFixtures.S01;
  const used = "宣纸一张（薄，铺子新买）";
  const kept = "宣纸一张（厚，铺子新买）";
  const inventory = [used, kept, "竹笔"];
  const ctx: StoryContext = {
    story_version: STORY_VERSION, campaign_id: "items", branch_id: "use", turn_id: "t",
    generation_attempt_id: "a", state_version: 0, session_revision: 0, history: [],
    command: { ...fixture.commands[0]!, branch_id: "use", command_type: "player_action", payload: { text: "我用薄纸写信。" } },
    state: { ...fixture.initial_state, intro_pending: false, inventory },
  };
  const [key] = inventoryReferences(inventory)!.keys();
  for (const item of [key + "（写信用尽）", used + " (写信用尽)", used + "（写信）"]) {
    const draft = parseWriterDraft(JSON.stringify({
      blocks: [{ kind: "narration", text: "薄纸写满一页，折成了一封信。" }],
      ruling: { items_given: [{ item }], items_received: ["写好的信"] },
    }));
    const { events } = approveNarrative(ctx, hostProposal(ctx, draft.blocks, draft.ruling!));
    expect(events.filter(event => event.type === "host_recorded")).toEqual([
      { type: "host_recorded", change: { items_given: [used], items_received: ["写好的信"] } },
    ]);
    expect(reduceEvents(ctx.state, events).inventory).toEqual([kept, "竹笔", "写好的信"]);
  }
  const fork: StoryContext = { ...ctx, branch_id: "Breach",
    command: { ...ctx.command, branch_id: "Breach", command_type: "player_action", payload: { text: "将纸收好。" } } };
  const unused = hostProposal(fork, [{ kind: "narration", text: "你把纸笔都收回行囊。" }], { items_given: [] });
  expect(reduceEvents(fork.state, approveNarrative(fork, unused).events).inventory).toEqual([used, kept, "竹笔"]);
  expect(ctx.state.inventory).toEqual([used, kept, "竹笔"]);
});

it("B-140 records the pawn ticket and silver separately from the pawned earrings", () => {
  const exchanges = ["当票", "当得的银子"].map((item, i) => ({
    id: "pawn"+i, item, from: "zhiyou", to: "pianpian", kind: "handoff", stage: "received",
  }));
  const result = parse({ exchanges, key_items: { arsenic: { status: "depleted" } } });
  expect(result.ruling?.exchanges).toEqual(exchanges);
  expect(result.ruling).not.toHaveProperty("items_given");
  expect(result.ruling).not.toHaveProperty("items_received");
  expect(() => parse({ exchanges: [{ ...exchanges[0], to:"zhiyou" }] })).toThrow();
});
