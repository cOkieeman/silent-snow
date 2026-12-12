import { expect, it } from "vitest";
import { FAST_FORWARD_OPTIONS, sceneTimeLabel, waitUntilDawn, waitUntilTime } from "../../frontend/src/play/storyTime.ts";
import { storyMinuteForLabel, traditionalTime } from "../../packages/engine/src/domain/story-clock.ts";

it("uses the same 96 quarter marks in the engine, workbench, and both clients", () => {
  const labels = new Set();
  for (let minute = 0; minute < 1440; minute++) {
    const label = traditionalTime(minute);
    labels.add(label);
    const mark = minute - minute % 15;
    expect(storyMinuteForLabel(label)).toBe(mark);
    expect(waitUntilTime(minute, mark)).toEqual({ minutes: 1440 + mark - minute, until: "次日" + label });
  }
  expect(labels.size).toBe(96);
  expect([0, 360, 629, 630, 644, 645, 659, 660, 720, 1380, 1439].map(traditionalTime))
    .toEqual(["子正", "卯正", "巳正一刻", "巳正二刻", "巳正二刻", "巳正三刻", "巳正三刻", "午初", "午正", "子初", "子初三刻"]);
  expect(storyMinuteForLabel("午正四刻")).toBeUndefined();
  expect(storyMinuteForLabel("午时")).toBeUndefined();
});

it("uses the exact minute to wait and never guesses tomorrow from a broad time of day", () => {
  expect(FAST_FORWARD_OPTIONS.map(item => item.minutes)).toEqual([15, 60, 120, 240]);
  expect(waitUntilDawn(480)).toEqual({ minutes: 1320, until: "次日卯正" });
  expect(waitUntilDawn(0)).toEqual({ minutes: 1800, until: "次日卯正" });
  expect(waitUntilDawn(1439)).toEqual({ minutes: 361, until: "次日卯正" });
  expect(waitUntilTime(632, 660)).toEqual({ minutes: 28, until: "今日午初" });
  expect(waitUntilTime(632, 630)).toEqual({ minutes: 1438, until: "次日巳正二刻" });
  expect(waitUntilTime(1439, 0)).toEqual({ minutes: 1, until: "次日子正" });
  expect(waitUntilTime(10, 7)).toBeUndefined();
  for (const missing of [undefined, -1, 1440, 0.5, NaN]) {
    expect(waitUntilTime(missing, 0)).toBeUndefined();
    expect(waitUntilDawn(missing)).toBeUndefined();
  }
  expect(sceneTimeLabel({ time_of_day: "上午" })).toBe("上午");
  expect(sceneTimeLabel({ time_of_day: "上午", traditional_time: "巳正二刻" })).toBe("巳正二刻");
});
