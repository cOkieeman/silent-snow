import { expect, it } from "vitest";
import { privateJournal, matter } from "../../packages/engine/src/narrative/private-journal.js";
import { recentNotes } from "../../packages/engine/src/narrative/progress.js";
import { withoutRecordStamp } from "../../packages/engine/src/narrative/record-sources.js";

const bridge = "相约石桥东头";
const tea = "相约茶室门口";
const first = "【二月十二 辰正(8:00)轮末记·主持私记】";
const second = "【二月十二 巳正(10:00)轮末记·主持私记】";
const tomorrow = "【二月十三 辰正(8:00)轮末记·主持私记】";

it("preserves a return to the same place on the same day and only folds consecutive identical notes", () => {
  const raw = [bridge, tea, bridge, bridge, bridge, bridge + "。", bridge];
  const labels = raw.map((line, i) => (i < 4 ? first : second) + line);
  const { notes } = privateJournal(raw, raw, labels, 0);
  expect(notes).toEqual([first + bridge, first + tea, "【连续3条同文，末条】" + second + bridge,
    second + bridge + "。", second + bridge]);
  expect(withoutRecordStamp(notes[2]!)).toBe(bridge);
  expect(withoutRecordStamp("【连续3条同文，末条】这是一封原信")).toBe("【连续3条同文，末条】这是一封原信");
  expect(labels).toHaveLength(7);
  expect(raw).toHaveLength(7);
});

it("does not guess the day or fold across midnight, an undated record or a change of wording", () => {
  const raw = [bridge, bridge, bridge, bridge, "石桥东头相约"];
  const labels = [first + bridge, tomorrow + bridge, bridge, tomorrow + bridge, tomorrow + raw[4]];
  expect(privateJournal(raw, raw, labels, 0)).toEqual({ notes: labels });
  expect(privateJournal(raw, raw, raw, 0)).toEqual({ notes: raw });
});

it("only replaces records explicitly tied to one stable matter and permits reopening it", () => {
  const raw = ["【待办·会面】" + bridge, "【待办·还伞】石桥东头归还", "【待办·会面】" + tea,
    "【已结·会面】取消", "【待办·会面】" + bridge];
  const canceled = raw.slice(0, 4);
  expect(privateJournal(canceled, canceled, canceled, 0)).toEqual({
    notes: [raw[3]], 待办事项: [raw[1]],
  });
  expect(privateJournal(raw, raw, raw, 0)).toEqual({ notes: [], 待办事项: [raw[1], raw[4]] });
});

it("leaves embedded, empty and ambiguous markers intact", () => {
  const raw = ["我看见【待办·会面】的字样", "【待办·会面】  ", "【待办·】石桥",
    "【待办·会面】石桥【已结·还伞】已归还", "【待办·桥边 会面】石桥"];
  expect(raw.map(matter).every(value => !value)).toBe(true);
  expect(privateJournal(raw, raw, raw, 100)).toEqual({ notes: raw });
});

it("restores only whole, still-open older records using spare space and never revives a canceled promise", () => {
  const old = ["【待办·会面】" + bridge, "【待办·还伞】伞在茶室", "【待办·会面】" + tea];
  const padding = Array<string>(45).fill("风".repeat(200));
  const all = [...old, ...padding];
  const raw = recentNotes(all, 9000);
  expect(raw).toEqual(padding);
  expect(privateJournal(all, raw, raw, 8)).toEqual({ notes: raw });
  expect(privateJournal(all, raw, raw, 5000).待办事项).toEqual([old[1], old[2]]);
  const closed = [...all, "【已结·会面】取消"];
  const current = recentNotes(closed, 9000);
  expect(privateJournal(closed, current, current, 5000).待办事项).toEqual([old[1]]);
});

it("caps restored old matters independently of the remaining model budget", () => {
  const old = Array.from({ length: 30 }, (_, i) => "【待办·事" + i + "】" + "字".repeat(180));
  const result = privateJournal(old, [], [], 8000);
  expect(result.待办事项?.at(-1)).toBe(old.at(-1));
  expect(JSON.stringify(result).length).toBeGreaterThan(3800);
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(4000);
  expect(JSON.stringify(privateJournal(old, [], [], 1200)).length).toBeLessThanOrEqual(1200);
  expect(privateJournal(old, [], [], 0).待办事项).toBeUndefined();
});
