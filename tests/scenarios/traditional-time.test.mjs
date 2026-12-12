import { expect, it } from "vitest";
import { addStoryMinutes, describeTraditionalMoment, storyMinuteForLabel, storyMoment, traditionalTime } from "../../packages/engine/src/domain/story-clock.ts";

it("round-trips the narrator's 96 quarter marks for every story minute", () => {
  const labels = new Set();
  for (let minute = 0; minute < 1440; minute++) {
    const label = traditionalTime(minute);
    labels.add(label);
    const mark = minute - minute % 15;
    expect(storyMinuteForLabel(label)).toBe(mark);
  }
  expect(labels.size).toBe(96);
  expect([0, 360, 629, 630, 644, 645, 659, 660, 720, 1380, 1439].map(traditionalTime))
    .toEqual(["子正", "卯正", "巳正一刻", "巳正二刻", "巳正二刻", "巳正三刻", "巳正三刻", "午初", "午正", "子初", "子初三刻"]);
  expect(storyMinuteForLabel("午正四刻")).toBeUndefined();
  expect(storyMinuteForLabel("午时")).toBeUndefined();
});

it("keeps exact elapsed minutes behind the original client's coarser time labels", () => {
  const now = storyMoment(2, 12, 8);
  expect(describeTraditionalMoment(addStoryMinutes(now, 720))).toBe("顺治六年二月十二 戌正");
  expect(describeTraditionalMoment(addStoryMinutes(now, 1320))).toBe("顺治六年二月十三 卯正");
  const evening = storyMoment(2, 12, 23);
  expect(describeTraditionalMoment(addStoryMinutes(evening, 59))).toBe("顺治六年二月十二 子初三刻");
  expect(describeTraditionalMoment(addStoryMinutes(evening, 60))).toBe("顺治六年二月十三 子正");
  for (const invalid of [-1, 1440, 0.5, NaN]) {
    expect(() => traditionalTime(invalid)).toThrow(RangeError);
  }
});
