import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { HostChange, NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { recordHostChange } from "../../packages/engine/src/domain/host.js";
import { factWindows, transferSources, validityBrief, validityConflict } from "../../packages/engine/src/narrative/fact-validity.js";
import { inventoryReferences } from "../../packages/engine/src/narrative/inventory-references.js";
import { recordedProgress } from "../../packages/engine/src/narrative/progress.js";

function context(): StoryContext {
  const { commands, initial_state } = internalFixtures.S01;
  return {
    story_version: STORY_VERSION, campaign_id: "c", branch_id: "b", turn_id: "active",
    generation_attempt_id: "a", state_version: 0, session_revision: 0, history: [], history_moments: [],
    command: { ...commands[0]!, command_type: "player_action", payload: { text: "我坐下来。" } },
    state: { ...initial_state, intro_pending: false, inventory: [],
      calendar: { ...calendarFor(initial_state), clock: storyMoment(2, 12, 8) } },
  };
}

function commit(ctx: StoryContext, change: HostChange, text = "檐下小雨。") {
  const n = ctx.history.length + 1;
  ctx.state = recordHostChange(ctx.state, change);
  ctx.history.push({ kind: "narration", text, seq: 1, turn_id: "t" + n, candidate_id: "c" + n, block_id: "b" + n });
  ctx.history_moments!.push({ candidate_id: "c" + n, turn_index: n, clock: ctx.state.calendar!.clock,
    visibility: "face_to_face", ...recordedProgress([{ type: "host_recorded", change }]) });
}

function proposal(text: string, ruling: HostChange = {}): NarrativeProposal {
  return { blocks: [{ kind: "narration", text }], ruling, events: [], sources: [], response_point: { type: "free_action" } };
}

it("closes and reopens custody in adoption order, even for simultaneous transfers and forks", () => {
  const ctx = context();
  const item = "蓝布包（借给知宥包书用）";
  commit(ctx, { items_received: [item] });
  const fork = structuredClone(ctx);
  commit(ctx, { items_given: [item] });
  expect(factWindows(ctx).items.get(item)).toMatchObject([
    { value: "held", from: { turn: 1 }, until: { turn: 2 } },
    { value: "given", from: { turn: 2 } },
  ]);
  expect(validityBrief(ctx)).toContain("已交出");
  expect(validityBrief(fork)).not.toContain("已交出");
  commit(ctx, { items_received: [item] });
  expect(factWindows(ctx).items.get(item)?.at(-1)).toMatchObject({ value: "held", from: { turn: 3 } });
  expect(validityConflict(ctx, proposal("你从怀里取出蓝布包。"))).toBeUndefined();
  expect(validityBrief(ctx)).toContain("现持有");
});

it("excludes unrelated, future, out-of-character and current candidates", () => {
  const ctx = context();
  for (const item of ["甲物", "乙物", "丙物", "丁物"]) commit(ctx, { items_given: [item] });
  ctx.history.shift();
  ctx.history_moments![1]!.clock = storyMoment(2, 13, 9);
  ctx.history[1]!.kind = "ooc_answer";
  ctx.history[2]!.turn_id = ctx.turn_id;
  expect(factWindows(ctx).items.size).toBe(0);
  expect(validityBrief(ctx)).toBe("");
});

it("distinguishes a returned bookmark from memories, hedged sensation, another owner and a new receipt", () => {
  const ctx = context();
  const item = "素帕一角（作书签，言明明日归还）";
  commit(ctx, { items_received: [item] });
  commit(ctx, { items_given: [item], memories: [{ npc: "pianpian", fact: "知宥如约归还了帕角，双手递还，她收下了。", shared: true }] },
    "你把稿页抚平，从页间取出那一角素帕。帕角压了一夜一晨，毛边伏帖了些，那枝浅浅的兰花倒比昨日更平整。你双手递过去。");
  expect(validityBrief(ctx)).toContain("素帕一角");
  expect(validityBrief(ctx)).toContain("帕角");
  expect(transferSources(ctx).join("")).toContain("毛边伏帖");
  for (const text of ["你从怀里取出帕角。", "你手中的素帕一角被雨打湿了。", "那帕角仍在你的怀里。"]) {
    expect(validityConflict(ctx, proposal(text))).toBeTruthy();
  }
  for (const text of ["你还记得你从怀里取出帕角的情形。", "你想，若你手中还有帕角就好了。", "你从怀里取出另一方帕角。",
    "她手中的帕角被雨打湿了。", "你已没有帕角。", "你听她说「你手中的帕角还我罢」。",
    "怀里那一小包还在，隔着衣裳摸得到那一截毛边。", "方才摸到的仿佛是帕沿，细看却只是纸页的折痕。"]) {
    expect(validityConflict(ctx, proposal(text))).toBeUndefined();
  }
  expect(validityConflict(ctx, proposal("她递回来。你把帕角收入袖中。", { items_received: [item] }))).toBeUndefined();
});

it.each(["红纸伞", "桃木梳", "青铜钥匙", "河岸图册"])("recognizes a concrete claim about %s across settings", item => {
  const ctx = context();
  commit(ctx, { items_given: [item] });
  expect(validityConflict(ctx, proposal("灯亮了，你从行囊里掏出" + item + "。"))).toBeTruthy();
  const draft = proposal("你从行囊里掏出" + item + "。");
  draft.events.push({ type: "item_transferred", item, action: "received" });
  expect(validityConflict(ctx, draft)).toBeUndefined();
});

it("rejects a receipt while the speaker is still withholding the named items", () => {
  const ctx = context();
  const items = ["缎面包袱", "木牌（寄存）"];
  commit(ctx, { items_given: items });
  const draft = proposal("店家把包袱连同木牌捧来，搁在案上，却不松手。", { items_received: items });
  draft.blocks.push({ kind: "dialogue", speaker: "店家", text: "验过凭据，我才交给您。" });
  draft.response_point = { type: "npc_question_pending", question: "验过凭据，我才交给您。" };
  expect(validityConflict(ctx, draft)).toContain("交接");
  expect(validityConflict(ctx, { ...draft, response_point: { type: "free_action" } })).toContain("交接");
  expect(validityConflict(ctx, { ...draft, ruling: {} })).toBeUndefined();
  expect(validityConflict(ctx, { ...draft, ruling: { items_received: ["茶盏"] } })).toBeUndefined();
  draft.blocks.push({ kind: "narration", text: "你出示了存单，他这才松手。你把两样东西都收好了。" });
  draft.response_point = { type: "free_action" };
  expect(validityConflict(ctx, draft)).toBeUndefined();
});

it("distinguishes explicitly incomplete handoffs from actual receipts and speculation", () => {
  const ctx = context();
  const draft = proposal("她把铜镜拿来了，却还没交给你。");
  draft.events.push({ type: "item_transferred", item: "铜镜", action: "received" });
  expect(validityConflict(ctx, draft)).toContain("交接");
  for (const text of ["你还没有接过铜镜。", "他把铜镜收了回去，没交给你。", "他还没把铜镜交给你，只把梳子递给你。"]) {
    expect(validityConflict(ctx, { ...draft, blocks: [{ kind: "narration", text }] }), text).toContain("交接");
  }
  for (const text of ["你接过铜镜，攥在掌心不肯松手。", "你想起昨夜他还没把铜镜交给你。",
    "她没有犹豫便把铜镜交给你。", "你没接过铜镜旁的梳子。", "她起初不肯把铜镜交给你。等过了账，你才接过铜镜。",
    "她笑道：「我什么时候说不肯把铜镜交给你了？」", "她把铜镜给了你，玉镯却没有交给你。",
    "他把铜镜还给你。你没有接过另外那只匣子。", "他把铜镜放在你面前。"]) {
    expect(validityConflict(ctx, { ...draft, blocks: [{ kind: "narration", text }] }), text).toBeUndefined();
  }
});

it("does not merge near duplicates or expose expired inventory keys", () => {
  const ctx = context();
  const pair = ["纸船（自折）", "纸船（店主所赠）"];
  commit(ctx, { items_received: pair });
  const keys = [...inventoryReferences(ctx.state.inventory)!.keys()];
  commit(ctx, { items_given: [pair[1]!] });
  const brief = validityBrief(ctx);
  expect(brief).toContain(keys[0]);
  expect(brief).not.toContain(keys[1]);
  expect(validityConflict(ctx, proposal("你从怀中取出纸船。"))).toBeUndefined();
  expect(brief).not.toContain(pair[0]);
  expect(validityBrief(ctx, false)).not.toContain(keys[0]);
});

it("does not block memories, newly received qualified objects, quoted speech or statements of absence", () => {
  const ctx = context();
  commit(ctx, { items_given: ["玉佩（旧物）"] });
  for (const text of ["你从包里取出玉佩的画像。", "你从包里取出玉佩的拓片。", "你拿着玉佩大小的石子。", "你手中的玉佩早就还了。", "你怀里的玉佩已经不见了。",
    "那枚玉佩只在你的回忆中。", "你想起去年，拿着玉佩等船。", "你手中的玉佩并非当日那一枚。",
    "你手中的玉佩只是画在纸上的影儿。", "你手中的玉佩不在了。", "你从书里读到「那枚玉佩仍在你手里。」"]) {
    expect(validityConflict(ctx, proposal(text))).toBeUndefined();
  }
  const incoming = "玉佩（新买）";
  expect(validityConflict(ctx, proposal("你手中的玉佩晶莹剔透。", { items_received: [incoming] }))).toBeUndefined();
  commit(ctx, { items_received: ["白玉佩"] });
  expect(validityConflict(ctx, proposal("你手中的玉佩晶莹剔透。"))).toBeUndefined();
});

it("does not copy existing base inventory or invent the beginning of a missing interval", () => {
  const ctx = context();
  ctx.state.inventory = ["黑色铜钱一串（正好四十文）"];
  expect(validityBrief(ctx)).toBe("");
  expect(factWindows(ctx).items.get(ctx.state.inventory[0]!)).toEqual([{ value: "held" }]);
});

it("follows reducer ordering for a return and re-borrow in one change", () => {
  const ctx = context();
  const item = "小册";
  commit(ctx, { items_received: [item] });
  commit(ctx, { items_given: [item], items_received: [item] }, "你交回小册。片刻又借了来。");
  expect(factWindows(ctx).items.get(item)?.at(-1)?.value).toBe("held");
  expect(transferSources(ctx)).toEqual([]);
  expect(validityConflict(ctx, proposal("你从怀里取出小册。"))).toBeUndefined();
});

it("backs the reviewer with only the release narration until the next receipt", () => {
  const ctx = context();
  const item = "短剑";
  commit(ctx, { items_given: [item], notes: ["内部私记"] }, "你递还短剑。剑鞘的裂痕还在。");
  commit(ctx, { items_given: ["梅花笺"] }, "风里有人说「交出梅花笺。」");
  for (let i = 0; i < 125; i++) commit(ctx, {});
  expect(transferSources(ctx)).toEqual(["交接时旁白·你递还短剑。剑鞘的裂痕还在。"]);
  expect(transferSources(ctx, new Set(["b1"]))).toEqual([]);
  commit(ctx, { items_received: [item] });
  expect(transferSources(ctx)).toEqual([]);
});

it("supersedes the old time by id, never converting a recollection into a live appointment", () => {
  const ctx = context();
  const first = { id: "private_id", note: "南井边会合", stage: "agreed" as const, at: storyMoment(2, 13, 7) };
  const next = { ...first, at: storyMoment(2, 13, 9) };
  commit(ctx, { appointments: [first] });
  commit(ctx, { appointments: [next] });
  const brief = validityBrief(ctx);
  expect(brief).not.toContain(first.id);
  expect(brief).toContain("辰初");
  expect(brief).toContain("巳初");
  expect(factWindows(ctx).appointments.get(first.id)?.[0]?.until?.turn).toBe(2);
  const stale = "你们仍约定辰初在南井边会合。";
  expect(validityConflict(ctx, proposal(stale))).toBeTruthy();
  expect(validityConflict(ctx, proposal("你们原先约定辰初在南井边会合。"))).toBeUndefined();
  expect(validityConflict(ctx, proposal("你们仍约定巳初在南井边会合。"))).toBeUndefined();
  expect(validityConflict(ctx, proposal(stale, { appointments: [first] }))).toBeUndefined();
  commit(ctx, { appointments: [{ ...next, stage: "met" }] });
  expect(validityBrief(ctx)).toContain("已赴约");
  expect(validityConflict(ctx, proposal("你们仍约定巳初在南井边会合。"))).toBeTruthy();
});

it("handles a dropped exact time, legacy checkpoints and a cancelled plan without disclosing identifiers", () => {
  const ctx = context();
  const old = { id: "secret", stage: "agreed" as const, at: storyMoment(2, 13, 9), note: "码头取书" };
  commit(ctx, { appointments: [old] });
  commit(ctx, { appointments: [{ ...old, at: undefined }] });
  expect(factWindows(ctx).appointments.get(old.id)?.at(-1)?.value.at).toBeUndefined();
  commit(ctx, { appointments: [{ ...old, stage: "cancelled" }] });
  ctx.history_moments = [];
  expect(validityBrief(ctx)).toContain("已取消");
  expect(validityBrief(ctx)).not.toContain("secret");
});

it("bounds complete facts and is pure on a long ledger", () => {
  const ctx = context();
  for (let i = 1; i < 100; i++) commit(ctx, { items_given: ["青石" + i] });
  const prior = structuredClone(ctx);
  const brief = validityBrief(ctx);
  expect(brief.length).toBeLessThanOrEqual(900);
  expect(brief).toContain("青石99");
  expect(ctx).toEqual(prior);
});

it("keeps proposal authors, places and actual acceptance in adoption order", () => {
  const ctx = context();
  const plan = { id: "hidden", stage: "proposed", proposer: "zhiyou", note: "去看灯", place: "南井" } as const;
  for (const version of [plan, { ...plan, proposer: "pianpian" }, { ...plan, place: "西市" },
    { ...plan, place: "西市", stage: "agreed" as const }]) commit(ctx, { appointments: [version] });
  const brief = validityBrief(ctx);
  expect(brief).toContain("第1轮单方提议，尚未应允 提议人：知宥 南井 去看灯 → 第2轮单方提议，尚未应允 提议人：翩翩 南井 去看灯");
  expect(brief).toContain("第3轮单方提议，尚未应允 提议人：知宥 西市 去看灯 → 第4轮现有约定 提议人：知宥 西市 去看灯");
  expect(brief).not.toContain(plan.id);
});
