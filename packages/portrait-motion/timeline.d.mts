export const fps: number;
export const cycle: number;
export const blendFrames: number;
export function clipId(expression: number): number;
export function mix(a: number, b: number, t: number): number;
export function interpolate(curve: number[][], frame: number): number[];
export function ease(t: number): number;
export function sample(expression: number, age: number, previous: number | null): {
  frame: number;
  zones: [number, number, number, number];
};
