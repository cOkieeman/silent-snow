// Source time is in AE frames at 30 fps. Only the public stage cue can change the expression.
export const fps = 30;
export const cycle = 240;
export const blendFrames = 10;

export function clipId(expression) {
  if (!Number.isInteger(expression) || expression < 1 || expression > 15) {
    throw new RangeError('Unknown portrait expression');
  }
  // These two reactions occupy separate ranges of the same v09 take.
  return expression === 7 || expression === 10 ? 0 : expression;
}

export function mix(a, b, t) {
  return a + (b - a) * t;
}

export function interpolate(curve, frame) {
  const i = Math.floor(frame);
  const next = curve[Math.min(i + 1, curve.length - 1)];
  return curve[i].map((v, j) => mix(v, next[j], frame - i));
}

export function ease(t) {
  t = Math.max(0, Math.min(t, 1));
  return t * t * (3 - 2 * t);
}

function pose(frame, eyes = frame, mouth = frame) {
  return { frame, zones: [frame, eyes, eyes, mouth].map(Math.round) };
}

// Keep the mouth and brows settled. Replay just the glance and blink from the take.
function worriedIdle(elapsed) {
  const t = elapsed % 182;
  let eyes = 239;
  if (t >= 30 && t < 46) eyes = 170 + (t - 30) * 0.875;
  if (t >= 46 && t < 60) eyes = 184 + (t - 46) * 1.42;
  if (t >= 60 && t < 80) eyes = 204 + (t - 60) * 1.75;
  if (t >= 128 && t < 162) eyes = 227 + 9 * Math.cos((t - 128) * Math.PI / 17);
  return pose(239, eyes);
}

// Skip long neutral lead-ins, retaining the individual timing of each response.
const entry = [0, 120, 47, 15, 42, 32, 54, 0, 49, 43, 0, 48, 37, 57, 42, 45];

export function sample(expression, age, previous) {
  if (expression === 7) {
    const start = previous === 1 ? 40 : 64;
    const f = start + age * 1.18;
    if (f < 122) return pose(f);
    const t = (f - 122) % 184;
    // A held smile has its own eye movement. Frame 124 would cue concern.
    const eyes = t < 49 ? 122 - 48 * ease(t / 49) :
      t < 90 ? 74 + 48 * ease((t - 49) / 41) : 122;
    return pose(122, eyes);
  }
  if (expression === 10) {
    const start = previous === 7 ? 124 : 155;
    const f = start + age;
    if (f >= 239) return worriedIdle(f - 239);
    return pose(f);
  }
  const advance = (120 - entry[expression]) / 1.8;
  const f = age < advance ? entry[expression] + age * 1.8 : 120 + (age - advance) % cycle;
  // The rehearsal for "通常" also contained a smile. Only use the neutral mouth.
  return pose(f, f, expression === 1 ? 0 : f);
}
