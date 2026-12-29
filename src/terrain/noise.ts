/**
 * Noise that repeats exactly, for a world with no edge.
 *
 * Gradient noise on a lattice whose cell indices wrap at `period`, so the value
 * and the slope at one side of the world are those at the other.
 */

function hash(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

const GX = new Float64Array(64);
const GY = new Float64Array(64);
for (let i = 0; i < 64; i++) {
  GX[i] = Math.cos((i / 64) * Math.PI * 2);
  GY[i] = Math.sin((i / 64) * Math.PI * 2);
}

/** About -1..1. `x` and `y` are in lattice cells; the pattern repeats every `period` of them. */
export function noise(x: number, y: number, period: number, seed: number): number {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const tx = x - fx;
  const ty = y - fy;
  const x0 = ((fx % period) + period) % period;
  const y0 = ((fy % period) + period) % period;
  const x1 = x0 + 1 === period ? 0 : x0 + 1;
  const y1 = y0 + 1 === period ? 0 : y0 + 1;
  const g00 = hash(x0, y0, seed) & 63;
  const g10 = hash(x1, y0, seed) & 63;
  const g01 = hash(x0, y1, seed) & 63;
  const g11 = hash(x1, y1, seed) & 63;
  const a = GX[g00]! * tx + GY[g00]! * ty;
  const b = GX[g10]! * (tx - 1) + GY[g10]! * ty;
  const c = GX[g01]! * tx + GY[g01]! * (ty - 1);
  const d = GX[g11]! * (tx - 1) + GY[g11]! * (ty - 1);
  const u = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
  const v = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
  return (a + (b - a) * u + (c + (d - c) * u - (a + (b - a) * u)) * v) * 1.5;
}

/** A repeatable 0..1 from two integers. */
export function rand(ix: number, iy: number, seed: number): number {
  return hash(ix, iy, seed) / 4294967296;
}

/** Octaves of noise. `x`, `y` in 0..1 across the world; `base` is the first octave's cells. */
export function fbm(x: number, y: number, base: number, octaves: number, seed: number, gain = 0.5): number {
  let v = 0;
  let a = 1;
  let norm = 0;
  let p = base;
  for (let i = 0; i < octaves; i++) {
    v += a * noise(x * p, y * p, p, seed + i * 17);
    norm += a;
    a *= gain;
    p *= 2;
  }
  return v / norm;
}

/**
 * Mountain ridges, 0..1: creases where noise crosses zero, each octave biting
 * hardest on the ridges of the one before, so peaks are rough and valleys smooth.
 */
export function ridged(x: number, y: number, base: number, octaves: number, seed: number): number {
  let v = 0;
  let a = 0.5;
  let prev = 1;
  let p = base;
  for (let i = 0; i < octaves; i++) {
    let n = 1 - Math.abs(noise(x * p, y * p, p, seed + i * 31));
    n *= n;
    v += n * a * prev;
    prev = n;
    a *= 0.5;
    p *= 2;
  }
  return v;
}
