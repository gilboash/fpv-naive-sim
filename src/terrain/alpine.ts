/**
 * The long-range world: one 8 km square of mountains that repeats.
 *
 * Built from a layout, not from chance. A closed route winds through five kinds
 * of country (ice, pine forest and lakes, red canyon, volcano, golden larches)
 * and a valley is cut along it, so there is always a line to fly low; the
 * mountains either side are noise shaped by whichever country they stand in.
 * Then rain runs over it (droplet erosion), which is what makes a noise field
 * look like a mountain range, and last the liquids, snow and woods are laid on
 * by height and slope.
 *
 * Everything is worked out here at load, about a second, and kept.
 */

import { fbm, noise, rand, ridged } from './noise.ts';
import { Terrain, type Prop } from './heightfield.ts';
import { PIER_EVERY, PIER_RADIUS, RAIL_STEP, Railway, type RailKind, type RailPoint } from './railway.ts';

export const N = 1024;
export const CELL = 8;
const SIZE = N * CELL;
/** Lake level. Everything lower is under a flat surface. */
export const WATER = 40;

type P = readonly [north: number, east: number, floor: number, width: number];

/**
 * The route: north, east (0..8192), height of the valley floor there, and half
 * the width of its flat bottom. Below WATER the floor is a lake.
 */
export const ROUTE: readonly P[] = [
  [6700, 3500, 640, 45],
  [6830, 4500, 480, 60],
  [6250, 5500, 300, 70],
  [5400, 6100, 120, 90],
  [4650, 6700, 14, 130],
  [3700, 6800, 12, 170],
  [3000, 6300, 62, 75],
  [2300, 5900, 54, 62],
  [1650, 5300, 50, 66],
  [1100, 4500, 50, 66],
  [1200, 3700, 54, 64],
  [1700, 3150, 78, 80],
  [2700, 3200, 112, 110],
  [3700, 2600, 96, 80],
  [4650, 1550, 14, 140],
  [5500, 1300, 58, 80],
  [6250, 1700, 250, 60],
  [6750, 2500, 520, 60],
];

export const VOLCANO = { north: 2450, east: 1650, crater: 190, lake: 128, level: 690 };

/** Which country a spot belongs to: centre, reach. */
const LAND = {
  ice: [6900, 3600, 2300],
  pine: [4500, 6500, 2100],
  canyon: [1500, 5000, 1750],
  volcano: [2450, 1950, 1500],
  larch: [5000, 1500, 1500],
} as const;
type Land = keyof typeof LAND;
const LANDS = Object.keys(LAND) as Land[];

export interface Instance {
  north: number;
  east: number;
  up: number;
  /** Metres tall (trees) or across (rocks). */
  size: number;
  turn: number;
  /** 0 pine, 1 snowy pine, 2 golden larch, 3 burnt trunk, 4 grey rock, 5 red rock, 6 ice, 7 black rock. */
  type: number;
  tone: number;
}

/** A hut, square to north. */
export interface Hut {
  north: number;
  east: number;
  up: number;
  halfNorth: number;
  halfEast: number;
  snowy: boolean;
}

export interface World {
  terrain: Terrain;
  /** Ground height before the liquids were laid flat, less the liquid's level: + is dry. */
  waterDepth: Float32Array;
  /** + inside lava, metres from its edge, roughly. */
  lava: Float32Array;
  snow: Float32Array;
  woods: Float32Array;
  /** How much of the red canyon a spot is. */
  red: Float32Array;
  /** How much of the volcano. */
  ash: Float32Array;
  /** How much of the golden larch country. */
  gold: Float32Array;
  /** 0 in the mountains' shadow, 1 in the sun, with hollows darkened. */
  light: Float32Array;
  /** 1 where the water is ice, which can be landed on. */
  frozen: Float32Array;
  instances: Instance[];
  huts: Hut[];
}

const smooth = (a: number, b: number, v: number): number => {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
/** Shortest way from b to a on the repeating world. */
const wrapD = (d: number): number => d - Math.round(d / SIZE) * SIZE;

/** The route as many short pieces, closed, through a Catmull-Rom curve. */
function curve(points: readonly P[], per: number, closed: boolean): number[][] {
  const out: number[][] = [];
  const n = points.length;
  const at = (i: number): P => (closed ? points[((i % n) + n) % n]! : points[Math.max(0, Math.min(n - 1, i))]!);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const row: number[] = [];
      for (let c = 0; c < 4; c++) {
        const [a, b, d, e] = [at(i - 1)[c]!, at(i)[c]!, at(i + 1)[c]!, at(i + 2)[c]!];
        row.push(0.5 * (2 * b + (d - a) * t + (2 * a - 5 * b + 4 * d - e) * t * t + (3 * b - a - 3 * d + e) * t * t * t));
      }
      out.push(row);
    }
  }
  return out;
}

/**
 * For every sample near a curve: distance to it and the curve's floor and width
 * there. Stamped outward from the curve, which touches only what is near it.
 */
function stamp(line: number[][], reach: number): { d: Float32Array; floor: Float32Array; width: Float32Array } {
  const d = new Float32Array(N * N).fill(1e9);
  const floor = new Float32Array(N * N);
  const width = new Float32Array(N * N);
  const R = Math.ceil(reach / CELL);
  for (const [n, e, f, w] of line as [number, number, number, number][]) {
    const ci = Math.round(n / CELL);
    const cj = Math.round(e / CELL);
    for (let i = -R; i <= R; i++) {
      for (let j = -R; j <= R; j++) {
        const dn = (ci + i) * CELL - n;
        const de = (cj + j) * CELL - e;
        const dist = Math.sqrt(dn * dn + de * de);
        if (dist > reach) continue;
        const k = ((ci + i) & (N - 1)) * N + ((cj + j) & (N - 1));
        if (dist < d[k]!) {
          d[k] = dist;
          floor[k] = f;
          width[k] = w;
        }
      }
    }
  }
  return { d, floor, width };
}

/** A smooth field worked out on every eighth sample and filled in between. */
function coarse(f: (x: number, y: number) => number): (i: number, j: number) => number {
  const C = N / 8;
  const g = new Float32Array(C * C);
  for (let i = 0; i < C; i++) for (let j = 0; j < C; j++) g[i * C + j] = f(i / C, j / C);
  return (i, j) => {
    const a = i >> 3;
    const b = j >> 3;
    const u = (i & 7) / 8;
    const v = (j & 7) / 8;
    const a1 = (a + 1) & (C - 1);
    const b1 = (b + 1) & (C - 1);
    return (g[a * C + b]! * (1 - u) + g[a1 * C + b]! * u) * (1 - v) + (g[a * C + b1]! * (1 - u) + g[a1 * C + b1]! * u) * v;
  };
}

/** Rain: droplets that pick up soil on the way down and drop it where they slow. */
function erode(h: Float32Array, drops: number, hard: (k: number) => number): void {
  const m = N - 1;
  const H = 1 / CELL; // work in cells, so slopes are slopes
  for (let i = 0; i < N * N; i++) h[i]! *= H;
  for (let d = 0; d < drops; d++) {
    let x = rand(d, 1, 901) * N;
    let y = rand(d, 2, 902) * N;
    let dx = 0;
    let dy = 0;
    let speed = 1;
    let water = 1;
    let soil = 0;
    for (let s = 0; s < 48; s++) {
      const i = Math.floor(x);
      const j = Math.floor(y);
      const u = x - i;
      const v = y - j;
      const k00 = (i & m) * N + (j & m);
      const k10 = ((i + 1) & m) * N + (j & m);
      const k01 = (i & m) * N + ((j + 1) & m);
      const k11 = ((i + 1) & m) * N + ((j + 1) & m);
      const h00 = h[k00]!;
      const h10 = h[k10]!;
      const h01 = h[k01]!;
      const h11 = h[k11]!;
      const gx = (h10 - h00) * (1 - v) + (h11 - h01) * v;
      const gy = (h01 - h00) * (1 - u) + (h11 - h10) * u;
      const here = h00 * (1 - u) * (1 - v) + h10 * u * (1 - v) + h01 * (1 - u) * v + h11 * u * v;
      dx = dx * 0.08 - gx * 0.92;
      dy = dy * 0.08 - gy * 0.92;
      const l = Math.sqrt(dx * dx + dy * dy);
      if (l < 1e-6) break;
      dx /= l;
      dy /= l;
      x += dx;
      y += dy;
      const i2 = Math.floor(x);
      const j2 = Math.floor(y);
      const u2 = x - i2;
      const v2 = y - j2;
      const there =
        h[(i2 & m) * N + (j2 & m)]! * (1 - u2) * (1 - v2) +
        h[((i2 + 1) & m) * N + (j2 & m)]! * u2 * (1 - v2) +
        h[(i2 & m) * N + ((j2 + 1) & m)]! * (1 - u2) * v2 +
        h[((i2 + 1) & m) * N + ((j2 + 1) & m)]! * u2 * v2;
      const dh = there - here;
      const cap = Math.max(-dh, 0.01) * speed * water * 4;
      let change: number;
      if (soil > cap || dh > 0) change = dh > 0 ? Math.min(dh, soil) : (soil - cap) * 0.3;
      else change = -Math.min((cap - soil) * 0.3 * hard(k00), -dh);
      soil -= change;
      h[k00]! += change * (1 - u) * (1 - v);
      h[k10]! += change * u * (1 - v);
      h[k01]! += change * (1 - u) * v;
      h[k11]! += change * u * v;
      speed = Math.sqrt(Math.max(0.01, speed * speed - dh * 4));
      water *= 0.985;
    }
  }
  for (let i = 0; i < N * N; i++) h[i]! *= CELL;
}

/** Slopes steeper than rock holds slump to the foot. Rounds off what the rain left spiky. */
function slump(h: Float32Array, maxDrop: number, passes: number): void {
  const m = N - 1;
  for (let p = 0; p < passes; p++) {
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const k = i * N + j;
        for (const k2 of [((i + 1) & m) * N + j, i * N + ((j + 1) & m)]) {
          const d = h[k]! - h[k2]!;
          const over = Math.abs(d) - maxDrop;
          if (over > 0) {
            const mv = Math.sign(d) * over * 0.25;
            h[k]! -= mv;
            h[k2]! += mv;
          }
        }
      }
    }
  }
}

/** Toward the sun: north, east, up. Low enough to throw long shadows. */
export const SUN: readonly [number, number, number] = (() => {
  const el = (36 * Math.PI) / 180;
  const az = (128 * Math.PI) / 180;
  return [Math.cos(az) * Math.cos(el), Math.sin(az) * Math.cos(el), Math.sin(el)];
})();

/** Sun and shade, by dragging each shadow down-sun one row at a time. */
function shade(h: Float32Array): Float32Array {
  const m = N - 1;
  const [sn, se, su] = SUN;
  const out = new Float32Array(N * N);
  // Walk along east or north, whichever the sun is nearer, away from it.
  const byEast = Math.abs(se) >= Math.abs(sn);
  const main = byEast ? se : sn;
  const side = byEast ? sn : se;
  const slip = side / Math.abs(main); // sideways cells per step toward the sun
  const drop = (su / Math.abs(main)) * CELL; // how far a shadow's top falls per step
  const step = main > 0 ? -1 : 1; // away from the sun
  const top = new Float32Array(N).fill(-1e9);
  const next = new Float32Array(N);
  let a = 0;
  for (let s = 0; s < N * 2; s++, a = (a + step) & m) {
    for (let b = 0; b < N; b++) {
      const from = b + slip;
      const f = Math.floor(from);
      const t = from - f;
      const above = top[f & m]! * (1 - t) + top[(f + 1) & m]! * t - drop;
      const k = byEast ? b * N + a : a * N + b;
      const here = h[k]!;
      if (s >= N) out[k] = 1 - smooth(-3, 14, above - here);
      next[b] = Math.max(here, above);
    }
    top.set(next);
  }
  return out;
}

/** A box blur that wraps, for finding hollows. */
function blur(src: Float32Array, r: number): Float32Array {
  const m = N - 1;
  const tmp = new Float32Array(N * N);
  const out = new Float32Array(N * N);
  const w = 1 / (2 * r + 1);
  for (let i = 0; i < N; i++) {
    let sum = 0;
    for (let j = -r; j <= r; j++) sum += src[i * N + (j & m)]!;
    for (let j = 0; j < N; j++) {
      tmp[i * N + j] = sum * w;
      sum += src[i * N + ((j + r + 1) & m)]! - src[i * N + ((j - r) & m)]!;
    }
  }
  for (let j = 0; j < N; j++) {
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += tmp[(i & m) * N + j]!;
    for (let i = 0; i < N; i++) {
      out[i * N + j] = sum * w;
      sum += tmp[((i + r + 1) & m) * N + j]! - tmp[((i - r) & m) * N + j]!;
    }
  }
  return out;
}

/** The lava stream: out of the crater's lip, down the cone, into the lava field. */
const STREAM: readonly P[] = [
  [2560, 1760, 700, 12],
  [2680, 1930, 560, 12],
  [2640, 2130, 420, 14],
  [2780, 2330, 290, 18],
  [2720, 2520, 190, 26],
  [2520, 2680, 128, 55],
  [2230, 2790, 106, 105],
  [1930, 2780, 98, 90],
  [1720, 2620, 95, 50],
];

/** The canyon's river, down the outside of its floor so the railway has the inside. */
const RIVER: readonly P[] = [
  [2620, 6090, 34, 12], [2270, 5925, 26, 19], [1960, 5650, 24, 21], [1620, 5325, 22, 22], [1330, 4940, 22, 23],
  [1070, 4500, 21, 24], [1040, 4060, 22, 23], [1160, 3680, 25, 24], [1370, 3400, 32, 16],
];

/**
 * The railway: out of the tunnel high on a mountainside, over the head of the
 * pine valley on a viaduct, down the lake's far shore, through the canyon beside
 * the river, round the foot of the volcano, along the larch lake, and home under
 * the ice. North, east, height of the rails.
 */
const LINE: readonly (readonly [number, number, number])[] = [
  [5400, 5700, 166], [5230, 6130, 156], [4960, 6640, 142], [4480, 7010, 123], [3880, 7100, 102], [3280, 6880, 81],
  [2820, 6380, 68], [2370, 5850, 60], [1730, 5250, 57], [1190, 4500, 57], [1290, 3790, 62], [1720, 3390, 76],
  [2420, 3400, 100], [3150, 3180, 112], [3780, 2700, 97], [4260, 2100, 77], [4760, 1840, 63], [5260, 1740, 70],
  [5660, 2060, 88], [5730, 2900, 112], [5620, 4000, 140], [5480, 5000, 160],
];

/** Lay the line on the land: its height, where it is a bridge or a tunnel, and the ground graded to it. */
function layRailway(h: Float32Array): Railway {
  const m = N - 1;
  const raw = curve(LINE.map(([a, b, u]) => [a, b, u, 0] as P), 200, true);
  // Even steps along it.
  const pts: { north: number; east: number; up: number }[] = [];
  let need = 0;
  let total = 0;
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i]!;
    const b = raw[(i + 1) % raw.length]!;
    total += Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!);
  }
  const count = Math.round(total / RAIL_STEP);
  const step = total / count;
  let run = 0;
  for (let i = 0; i < raw.length && pts.length < count; i++) {
    const a = raw[i]!;
    const b = raw[(i + 1) % raw.length]!;
    const l = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!);
    while (need <= run + l && pts.length < count) {
      const t = (need - run) / l;
      pts.push({ north: a[0]! + (b[0]! - a[0]!) * t, east: a[1]! + (b[1]! - a[1]!) * t, up: a[2]! + (b[2]! - a[2]!) * t });
      need += step;
    }
    run += l;
  }
  const n = pts.length;
  const land = pts.map((p) => h[(Math.round(p.north / CELL) & m) * N + (Math.round(p.east / CELL) & m)]!);
  const kinds: RailKind[] = land.map((v, i) => (pts[i]!.up - Math.max(v, WATER) > 7 || v < WATER + 1 ? 'bridge' : v - pts[i]!.up > 30 ? 'tunnel' : 'ground'));
  // No bridges or tunnels a few metres long, nor gaps of the same between two.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) {
      if (kinds[i] === kinds[(i - 1 + n) % n]) continue;
      let j = i;
      while (kinds[j % n] === kinds[i] && j < i + 14) j++;
      if (j - i < 12) for (let k = i; k < j; k++) kinds[k % n] = kinds[(i - 1 + n) % n]!;
    }
  }
  const points: RailPoint[] = pts.map((p, i) => ({ ...p, kind: kinds[i]!, land: land[i]! }));

  // Cut and fill. Each sample answers to the nearest point of the line.
  const near = new Float32Array(N * N).fill(1e9);
  const which = new Int32Array(N * N).fill(-1);
  const R = 9;
  points.forEach((p, idx) => {
    const ci = Math.round(p.north / CELL);
    const cj = Math.round(p.east / CELL);
    for (let i = -R; i <= R; i++) {
      for (let j = -R; j <= R; j++) {
        const d = Math.hypot((ci + i) * CELL - p.north, (cj + j) * CELL - p.east);
        const k = ((ci + i) & m) * N + ((cj + j) & m);
        if (d < near[k]!) {
          near[k] = d;
          which[k] = idx;
        }
      }
    }
  });
  for (let k = 0; k < N * N; k++) {
    const i = which[k]!;
    if (i < 0) continue;
    const p = points[i]!;
    if (p.kind === 'tunnel') continue;
    // A sample is 8 m from the next, so the level strip is wide enough that no
    // triangle under the train leans on one outside it.
    const past = Math.max(0, near[k]! - 13);
    const bed = p.up - 0.45;
    h[k] = Math.min(h[k]!, p.kind === 'bridge' ? bed - 4 + past * 1.1 : bed + past * 1.1);
    if (p.kind === 'ground') h[k] = Math.max(h[k]!, bed - past * 0.62);
  }
  return new Railway(points);
}

function generate(): World {
  const h = new Float32Array(N * N);
  const w: Record<Land, Float32Array> = {
    ice: new Float32Array(N * N), pine: new Float32Array(N * N), canyon: new Float32Array(N * N),
    volcano: new Float32Array(N * N), larch: new Float32Array(N * N),
  };
  const route = stamp(curve(ROUTE, 28, true), 1000);
  const river = stamp(curve(RIVER, 40, false), 130);
  const stream = stamp(curve(STREAM, 40, false), 160);

  // Bend the coordinates, or every ridge runs straight and every border is a circle.
  const warpN = coarse((x, y) => fbm(x, y, 4, 4, 11) * 0.04);
  const warpE = coarse((x, y) => fbm(x, y, 4, 4, 12) * 0.04);
  const rollAt = coarse((x, y) => fbm(x, y, 6, 4, 41) * 0.5 + 0.5);
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const k = i * N + j;
      const x = i / N;
      const y = j / N;
      const north = i * CELL;
      const east = j * CELL;
      const wx = warpN(i, j);
      const wy = warpE(i, j);

      let sum = 0;
      for (const l of LANDS) {
        const [cn, ce, r] = LAND[l];
        const dn = wrapD(north + wx * 9000 - cn);
        const de = wrapD(east + wy * 9000 - ce);
        const v = Math.exp(-((dn * dn + de * de) / (r * r)) * 2.6);
        const s = v * v;
        w[l][k] = s;
        sum += s;
      }
      for (const l of LANDS) w[l][k]! /= sum + 1e-12;
      // Ragged borders: each country's share is pushed about by its own noise.
      const [ice, pine, canyon, volcano, larch] = [w.ice[k]!, w.pine[k]!, w.canyon[k]!, w.volcano[k]!, w.larch[k]!];

      const r1 = ridged(x + wx, y + wy, 5, 7, 21);
      const roll = rollAt(i, j) + noise(x * 96, y * 96, 96, 45) * 0.03;
      // Big, broad mountains: the sharpness is left to the rain.
      const alp = r1 * (0.45 + 0.55 * smooth(0.15, 0.8, r1));
      let v =
        ice * (330 + alp * 900) +
        pine * (60 + alp * 760) +
        larch * (70 + alp * 700) +
        volcano * (92 + alp * 210 + roll * 60);

      // The canyon country is a tableland in steps, not a range.
      if (canyon > 0.001) {
        const mesa = 150 + roll * 210 + smooth(0.5, 0.75, r1) * 90;
        const t = mesa / 46;
        const fl = Math.floor(t);
        const stepped = (fl + smooth(0.55, 0.95, t - fl)) * 46;
        v += canyon * mix(mesa, stepped, 0.85);
      }

      // The volcano: a steep cone that flattens toward its foot.
      const vn = wrapD(north - VOLCANO.north);
      const ve = wrapD(east - VOLCANO.east);
      const vr = Math.sqrt(vn * vn + ve * ve) * (1 + noise(x * 32, y * 32, 32, 61) * 0.06);
      const gully = 1 - Math.abs(noise((Math.atan2(vn, ve) / Math.PI + 1) * 9, vr / 700, 18, 62)) * 0.22 * smooth(120, 500, vr);
      const cone = 820 * Math.exp(-Math.max(0, vr - VOLCANO.crater * 0.8) / 520) * gully;
      if (vr < 1900) v = Math.max(v, 90 + cone) * smooth(1900, 1500, vr) + v * (1 - smooth(1900, 1500, vr));
      if (vr < VOLCANO.crater * 1.25) {
        const bowl = VOLCANO.level - 25 + Math.pow(vr / VOLCANO.crater, 4) * 150;
        v = Math.min(v, Math.max(bowl, VOLCANO.level - 25));
      }

      // The valley along the route.
      const d = route.d[k]!;
      if (d < 1000) {
        const width = route.width[k]!;
        const wander = noise(x * 24, y * 24, 24, 71) * 40;
        // Cliffs close in on the canyon; elsewhere the sides sweep up.
        const reach = mix(720, 190, canyon);
        const t = smooth(width, width + reach, d + wander);
        const bed = route.floor[k]! + (roll - 0.5) * 24 + Math.pow(t, 1.4) * 20;
        v = mix(bed, v, Math.pow(t, mix(1.15, 0.7, canyon)));
      }
      h[k] = v;
    }
  }

  erode(h, 260_000, (k) => 1 - w.canyon[k]! * 0.75);
  slump(h, CELL * 1.45, 6);

  // The rain fills valley floors with what it washed down. Cut the lakes and the
  // canyon's river back to their beds.
  for (let k = 0; k < N * N; k++) {
    const d = route.d[k]!;
    const bed = route.floor[k]!;
    if (d > 400 || bed >= WATER) continue;
    const width = route.width[k]! * (0.75 + 0.5 * noise((k >> 10) / 20, (k & (N - 1)) / 20, 1024, 91) * 0.5);
    h[k] = Math.min(h[k]!, mix(bed, Math.max(bed, h[k]!), smooth(width * 0.55, width * 0.55 + 55, d)));
  }
  for (let k = 0; k < N * N; k++) {
    const d = river.d[k]!;
    if (d > 130) continue;
    const bed = river.floor[k]!;
    h[k] = Math.min(h[k]!, mix(bed, Math.max(bed, h[k]!), smooth(river.width[k]! - 4, river.width[k]! + 14, d)));
  }

  // The lava stream sits in a trench of its own, cut after the rain.
  const lava = new Float32Array(N * N);
  const vmask = (i: number, j: number): number => Math.hypot(wrapD(i * CELL - VOLCANO.north), wrapD(j * CELL - VOLCANO.east));
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const k = i * N + j;
      let edge = -60; // metres inside (+) or outside (-) the lava
      const d = stream.d[k]!;
      if (d < 160) {
        const width = stream.width[k]! * (1 + noise(i / 6, j / 6, 512, 81) * 0.3);
        const bed = stream.floor[k]!;
        h[k] = mix(bed, h[k]!, smooth(width, width + 70, d));
        // A low bank each side, as a real flow builds.
        h[k]! += 5 * Math.exp(-(((d - width - 10) / 7) ** 2));
        edge = Math.max(edge, width - d);
      }
      const vr = vmask(i, j);
      if (vr < VOLCANO.crater) {
        const e = VOLCANO.lake - vr + noise(i / 4, j / 4, 256, 82) * 10;
        edge = Math.max(edge, e);
        if (e > 0) h[k] = VOLCANO.level;
      }
      lava[k] = edge;
    }
  }

  // A shelf on the shoulder of the ice to take off from.
  const railway = layRailway(h);
  pad(h, START.north, START.east, 9, 14);

  const waterDepth = new Float32Array(N * N);
  const deadly = new Uint8Array(N * N);
  const snow = new Float32Array(N * N);
  const woods = new Float32Array(N * N);
  const ices = new Float32Array(N * N);
  const m = N - 1;
  for (let k = 0; k < N * N; k++) waterDepth[k] = h[k]! - WATER;
  for (let k = 0; k < N * N; k++) if (h[k]! < WATER) h[k] = WATER;

  const patchAt = coarse((x, y) => fbm(x, y, 16, 3, 51));
  const standAt = coarse((x, y) => fbm(x, y, 32, 2, 52));
  const wide = blur(blur(h, 6), 6);
  const near = blur(h, 2);
  const sun = shade(h);
  const light = new Float32Array(N * N);
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const k = i * N + j;
      const x = i / N;
      const y = j / N;
      const gn = (h[((i + 1) & m) * N + j]! - h[((i - 1) & m) * N + j]!) / (2 * CELL);
      const ge = (h[i * N + ((j + 1) & m)]! - h[i * N + ((j - 1) & m)]!) / (2 * CELL);
      const slope = Math.sqrt(gn * gn + ge * ge);
      const wet = waterDepth[k]! < 0;
      const ice = w.ice[k]!;
      const frozen = ice > 0.5;
      ices[k] = frozen ? 1 : 0;
      if ((wet && !frozen) || lava[k]! > 0) deadly[k] = 1;
      const patch = patchAt(i, j) + noise(x * 128, y * 128, 128, 53) * 0.25;
      // Snow: a line that drops as the country gets colder, thinner on steep and sunny faces.
      const line = 620 - ice * 640 + w.volcano[k]! * 900 + w.canyon[k]! * 900 + patch * 90;
      snow[k] = smooth(line - 45, line + 45, h[k]!) * smooth(1.25, 0.75, slope + patch * 0.2);
      // Woods: below the tree line, not on cliffs, in stands with clearings.
      const stand = standAt(i, j) + noise(x * 160, y * 160, 160, 54) * 0.3;
      const treeTop = 430 - ice * 120 + patch * 60;
      woods[k] = wet || lava[k]! > -14 ? 0
        : smooth(treeTop + 40, treeTop - 40, h[k]!) * smooth(0.95, 0.6, slope) * smooth(-0.22, 0.12, stand + 0.1) *
          Math.min(1, w.pine[k]! * 1.25 + w.larch[k]! * 1.15 + ice * 0.55) * smooth(1.5, 5, waterDepth[k]!);
      const hollow = Math.max(-1, Math.min(1, (h[k]! - wide[k]!) / 60)) * 0.16 + Math.max(-1, Math.min(1, (h[k]! - near[k]!) / 9)) * 0.14;
      light[k] = Math.max(0, Math.min(1, 0.3 + 0.7 * sun[k]! + hollow));
    }
  }

  const terrain = new Terrain({ n: N, cell: CELL, height: h, deadly });
  terrain.railway = railway;
  openTunnels(terrain, railway);
  // Huts: by the take-off, on both lakes, at the canyon's mouth and under the volcano.
  const huts: Hut[] = HUTS.map(([n, e]) => {
    const s = terrain.standingSpot(n, e, 12);
    const up = Math.max(...[-3, 3].flatMap((a) => [-4, 4].map((b) => terrain.heightAt(s.north + a, s.east + b))));
    const k = (Math.round(s.north / CELL) & (N - 1)) * N + (Math.round(s.east / CELL) & (N - 1));
    return { north: s.north, east: s.east, up, halfNorth: 2.6, halfEast: 3.6, snowy: snow[k]! > 0.4 };
  });
  for (const b of huts) {
    const side = { kind: 'box' as const, minNorth: b.north - b.halfNorth, maxNorth: b.north + b.halfNorth, minEast: b.east - b.halfEast, maxEast: b.east + b.halfEast };
    terrain.solids.push({ ...side, minUp: b.up - 4, maxUp: b.up + 2.7 });
    // The roof, near enough: a narrower block to the ridge.
    terrain.solids.push({ ...side, minNorth: b.north - 1.1, maxNorth: b.north + 1.1, minUp: b.up + 2.7, maxUp: b.up + 4.3 });
  }
  const instances = plant(terrain, { woods, snow, lava, waterDepth, w });
  const TREE = new Set([0, 1, 2, 3]);
  const props: Prop[] = instances.map((t) =>
    TREE.has(t.type)
      ? { north: t.north, east: t.east, up: t.up, height: t.size, radius: t.type === 3 ? 0.35 : t.size * 0.11 }
      : { north: t.north, east: t.east, up: t.up, height: t.size * 0.55, radius: t.size * 0.42 },
  );
  railway.points.forEach((pt, i) => {
    if (pt.kind !== 'bridge' || i % PIER_EVERY !== 0) return;
    const foot = terrain.heightAt(pt.north, pt.east) - 6;
    props.push({ north: pt.north, east: pt.east, up: foot, height: pt.up - 1.6 - foot, radius: PIER_RADIUS, post: true });
  });
  terrain.setProps(props);
  return { terrain, waterDepth, lava, snow, woods, red: w.canyon, ash: w.volcano, gold: w.larch, light, frozen: ices, instances, huts };
}

const HUTS: readonly (readonly [number, number])[] = [
  [6345, 4040], [4300, 6560], [3150, 6480], [2700, 6200], [2300, 3560], [5150, 1560], [4300, 1300], [5750, 5800],
];

/** Move each tunnel's mouth to where the line really comes out of the ground. */
function openTunnels(t: Terrain, r: Railway): void {
  const p = r.points;
  const n = p.length;
  for (const step of [1, -1]) {
    for (let i = 0; i < n; i++) {
      if (p[i]!.kind !== 'tunnel') continue;
      let j = (i + step + n) % n;
      while (p[j]!.kind !== 'tunnel' && t.heightAt(p[j]!.north, p[j]!.east) > p[j]!.up + 0.1) {
        p[j]!.kind = 'tunnel';
        j = (j + step + n) % n;
      }
    }
  }
  for (const q of p) if (q.kind === 'ground' && t.heightAt(q.north, q.east) < q.up - 2.5) q.kind = 'bridge';
}

/** Level a round shelf at the height of its middle, blended into the slope. */
function pad(h: Float32Array, north: number, east: number, flat: number, blend: number): number {
  const m = N - 1;
  const ci = Math.round(north / CELL);
  const cj = Math.round(east / CELL);
  const level = h[(ci & m) * N + (cj & m)]!;
  const R = Math.ceil((flat + blend) / CELL);
  for (let i = -R; i <= R; i++) {
    for (let j = -R; j <= R; j++) {
      const d = Math.hypot(i, j) * CELL;
      const k = ((ci + i) & m) * N + ((cj + j) & m);
      h[k] = mix(level, h[k]!, smooth(flat, flat + blend, d));
    }
  }
  return level;
}

/** Trees and rocks, on a jittered grid so the woods are even without rows. */
function plant(
  t: Terrain,
  f: { woods: Float32Array; snow: Float32Array; lava: Float32Array; waterDepth: Float32Array; w: Record<Land, Float32Array> },
): Instance[] {
  const out: Instance[] = [];
  const step = 11;
  const cells = Math.floor(SIZE / step);
  for (let a = 0; a < cells; a++) {
    for (let b = 0; b < cells; b++) {
      const north = ((a + 0.1 + rand(a, b, 1) * 0.8) / cells) * SIZE;
      const east = ((b + 0.1 + rand(a, b, 2) * 0.8) / cells) * SIZE;
      const k = (Math.round(north / CELL) & (N - 1)) * N + (Math.round(east / CELL) & (N - 1));
      if (Math.hypot(wrapD(north - START.north), wrapD(east - START.east)) < 22) continue;
      if (t.railway && t.railway.nearest(north, east, 9) >= 0) continue;
      const roll = rand(a, b, 3);
      const turn = rand(a, b, 4) * Math.PI * 2;
      const tone = rand(a, b, 5);
      const dens = f.woods[k]!;
      if (roll < dens * 0.92) {
        const size = (8 + rand(a, b, 6) * 11) * (0.7 + 0.3 * dens);
        const gold = f.w.larch[k]! > 0.35 + rand(a, b, 7) * 0.4;
        out.push({ north, east, up: t.heightAt(north, east) - 0.4, size, turn, tone, type: gold ? 2 : f.snow[k]! > 0.35 ? 1 : 0 });
        continue;
      }
      if (f.waterDepth[k]! < 0.5 || f.lava[k]! > -4) continue;
      const slope = t.steepness(north, east);
      if (slope > 42) continue;
      const ash = f.w.volcano[k]!;
      if (ash > 0.5 && roll > 0.985 && f.lava[k]! < -20 && t.heightAt(north, east) < 330) {
        out.push({ north, east, up: t.heightAt(north, east) - 0.3, size: 5 + tone * 7, turn, tone, type: 3 });
        continue;
      }
      if (roll > 0.972) {
        const size = 0.8 + Math.pow(rand(a, b, 8), 4) * 7;
        const type = f.w.canyon[k]! > 0.5 ? 5 : ash > 0.5 ? 7 : f.w.ice[k]! > 0.6 && f.snow[k]! > 0.6 ? 6 : 4;
        out.push({ north, east, up: t.heightAt(north, east) - size * 0.12, size, turn, tone, type });
      }
    }
  }
  return out;
}

/** Take-off: high on the ice, facing down the first valley. */
export const START = { north: 6320, east: 4080, yawDeg: 60 };

/** The valley's line, closely spaced: what the marked route follows (tools/range-route.ts). */
export const routeLine = (): number[][] => curve(ROUTE, 60, true);

let made: World | null = null;
/** Whether the world is there already, so asking for it costs nothing. */
export const alpineReady = (): boolean => made !== null;
/** The world, built the first time it is asked for. */
export function alpineWorld(): World {
  if (!made) made = generate();
  return made;
}
