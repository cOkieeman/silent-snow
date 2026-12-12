import type { SceneMeta } from '../contracts/public';

export function sceneTimeLabel(scene: Pick<SceneMeta, 'traditional_time' | 'time_of_day'>) {
  return scene.traditional_time?.trim() || scene.time_of_day;
}

export const FAST_FORWARD_OPTIONS = [
  { minutes: 15, label: '一刻钟' },
  { minutes: 60, label: '半个时辰' },
  { minutes: 120, label: '一个时辰' },
  { minutes: 240, label: '两个时辰' }
] as const;

export const HOURS = Array.from({ length: 24 }, (_, hour) => {
  const branch = '子丑寅卯辰巳午未申酉戌亥'[Math.floor((hour + 1) / 2) % 12];
  return branch + (hour % 2 ? '初' : '正');
});
export const QUARTERS = ['', '一刻', '二刻', '三刻'] as const;

function validMinute(value: number | undefined): value is number {
  return value !== undefined && Number.isInteger(value) && value >= 0 && value < 1440;
}

// Compute only the player's waiting limit. The engine owns the actual elapsed time.
export function waitUntilTime(now: number | undefined, target: number) {
  if (!validMinute(now) || !validMinute(target) || target % 15 !== 0) return;
  const tomorrow = target <= now;
  const label = HOURS[Math.floor(target / 60)] + QUARTERS[(target % 60) / 15];
  return { minutes: target - now + (tomorrow ? 1440 : 0), until: (tomorrow ? '次日' : '今日') + label };
}

export function waitUntilDawn(now: number | undefined) {
  if (!validMinute(now)) return;
  return { minutes: 1440 + 360 - now, until: '次日卯正' };
}
