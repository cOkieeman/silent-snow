import { describe, expect, it } from 'vitest';
import { clipId, cycle, sample } from '../packages/portrait-motion/timeline.mjs';

describe('Pianpian approved expression timeline', () => {
  it('accepts all and only the fifteen public expression IDs', () => {
    for (let id = 1; id <= 15; id++) expect(clipId(id)).toBe(id === 7 || id === 10 ? 0 : id);
    for (const id of [0, 16, -1, 1.1, NaN]) expect(() => clipId(id)).toThrow(RangeError);
  });

  it('keeps the default normally expression quiet while the eyes keep moving', () => {
    const results = [0, 20, 35, 55, 70, 120, 175, cycle + 35].map(age => sample(1, age, null));
    expect(results.every(item => item.zones[3] === 0)).toBe(true);
    expect(results.some(item => item.zones[1] !== 120)).toBe(true);
  });

  it('holds the authored smile without drifting into the worry take', () => {
    const results = Array.from({length: 400}, (_, i) => sample(7, i, 1));
    expect(Math.min(...results.map(item => item.zones[3]))).toBe(40);
    expect(Math.max(...results.map(item => item.zones[3]))).toBeLessThan(124);
    expect(results.slice(0, 90).some(item => item.zones[1] !== item.zones[0])).toBe(true);
  });

  it('uses the smile-to-worry reaction only when expression 10 arrives', () => {
    const result = Array.from({length: 240}, (_, i) => sample(10, i, 7));
    expect(result[0]!.zones[0]).toBe(124);
    expect(result.at(-1)?.zones[3]).toBe(239);
    expect(Math.min(...result.map(item => item.zones[1]))).toBe(124);
    expect(Math.min(...result.map(item => item.zones[3]))).toBe(124);
    expect(sample(10, 0, 1).zones[0]).toBe(155);
  });

  it('advances each of the fifteen cues without invalid atlas-frame indices', () => {
    const ids = new Set();
    for (let id = 1; id <= 15; id++) {
      for (let age = 0; age < 720; age += 7) {
        const result = sample(id, age, id - 1 || null);
        expect(result.zones.every(Number.isFinite)).toBe(true);
        expect(result.zones.every(n => n >= 0 && n < 361)).toBe(true);
        expect(result.zones.every(n => Number.isInteger(n))).toBe(true);
      }
      ids.add(id);
    }
    expect(ids.size).toBe(15);
  });
});
