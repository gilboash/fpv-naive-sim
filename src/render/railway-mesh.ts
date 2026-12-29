/**
 * The railway, its train and the huts, as triangles for terrain-view.ts.
 *
 * Position, normal, colour per vertex, nine floats, unindexed. Render space:
 * x east, y up, z minus north. The train's vehicles are in their own frames:
 * x right, y up from the rails, z backwards.
 */
import { archDrop, CARS, DECK_DEEP, DECK_HALF, PIER_EVERY, PIER_RADIUS, type Railway } from '../terrain/railway.ts';
import type { Terrain } from '../terrain/heightfield.ts';
import type { Hut } from '../terrain/alpine.ts';

type V3 = readonly [number, number, number];

class Tris {
  readonly data: number[] = [];
  get count(): number {
    return this.data.length / 9;
  }
  tri(a: V3, b: V3, c: V3, col: V3, out?: V3): void {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
    let n: [number, number, number] = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n) || 1;
    // Wound any way round; the caller says which way is out.
    const s = out && n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0 ? -1 / l : 1 / l;
    n = [n[0] * s, n[1] * s, n[2] * s];
    for (const p of [a, b, c]) this.data.push(p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2]);
  }
  quad(a: V3, b: V3, c: V3, d: V3, col: V3, out?: V3): void {
    this.tri(a, b, c, col, out);
    this.tri(a, c, d, col, out);
  }
  /** A box between two corners. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, col: V3): void {
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], col, [0, 0, z0 - z1]);
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], col, [0, 0, z1 - z0]);
    this.quad([x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1], col, [x0 - x1, 0, 0]);
    this.quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], col, [x1 - x0, 0, 0]);
    this.quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], col, [0, 1, 0]);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], col, [0, -1, 0]);
  }
  /** A drum lying along `axis`, from `from` to `to`. `r2` tapers it. */
  drum(axis: 'x' | 'y' | 'z', c: readonly [number, number], from: number, to: number, r: number, sides: number, col: V3, r2 = r): void {
    const at = (a: number, rad: number, t: number): V3 => {
      const p = c[0] + Math.cos(a) * rad;
      const q = c[1] + Math.sin(a) * rad;
      return axis === 'x' ? [t, p, q] : axis === 'y' ? [p, t, q] : [p, q, t];
    };
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      const b = ((i + 1) / sides) * Math.PI * 2;
      const m = (a + b) / 2;
      const o = at(m, 1, 0);
      const z = at(m, 0, 0);
      const out: V3 = [o[0] - z[0], o[1] - z[1], o[2] - z[2]];
      this.quad(at(a, r, from), at(b, r, from), at(b, r2, to), at(a, r2, to), col, out);
      const end = (t: number, rad: number, s: number): void => {
        const d: V3 = axis === 'x' ? [s, 0, 0] : axis === 'y' ? [0, s, 0] : [0, 0, s];
        this.tri(at(0, 0, t), at(a, rad, t), at(b, rad, t), col, d);
      };
      end(from, r, Math.sign(from - to));
      end(to, r2, Math.sign(to - from));
    }
  }
}

/** A stretch of line: all of it, and how much of the start is worth drawing far off. */
export interface Stretch {
  first: number;
  count: number;
  /** Without the sleepers, which are lost past a few hundred metres. */
  farCount: number;
  /** Middle and reach, first copy: north, east. */
  north: number;
  east: number;
  reach: number;
}

const STONE: V3 = [0.46, 0.42, 0.36];
const STONE_DARK: V3 = [0.36, 0.33, 0.285];
const BALLAST: V3 = [0.27, 0.25, 0.235];
const STEEL: V3 = [0.42, 0.40, 0.385];
const SLEEPER: V3 = [0.12, 0.085, 0.06];

export function buildLine(line: Railway, terrain: Terrain): { data: Float32Array; stretches: Stretch[] } {
  const t = new Tris();
  const pts = line.points;
  const N = pts.length;
  const stretches: Stretch[] = [];
  /** Point i, offset right by r and up by u. */
  const at = (i: number, r: number, u: number): V3 => {
    const p = pts[((i % N) + N) % N]!;
    const a = pts[(((i - 1) % N) + N) % N]!;
    const b = pts[(i + 1) % N]!;
    const l = Math.hypot(b.north - a.north, b.east - a.east) || 1;
    const fn = (b.north - a.north) / l;
    const fe = (b.east - a.east) / l;
    return [p.east + fn * r, p.up + u, -(p.north - fe * r)];
  };
  const lerp = (a: V3, b: V3, k: number): V3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
  const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const UP: V3 = [0, 1, 0];
  const DOWN: V3 = [0, -1, 0];
  /** A strip between two cross-section corners, from point i to the next. */
  const strip = (i: number, a: readonly [number, number], b: readonly [number, number], a2: readonly [number, number], b2: readonly [number, number], col: V3, out: V3): void =>
    t.quad(at(i, ...a), at(i, ...b), at(i + 1, ...b2), at(i + 1, ...a2), col, out);

  const PER = 48;
  for (let s = 0; s < N; s += PER) {
    const first = t.count;
    const end = Math.min(N, s + PER);
    for (let i = s; i < end; i++) {
      const p = pts[i]!;
      const next = pts[(i + 1) % N]!;
      if (p.kind === 'tunnel' && next.kind === 'tunnel') continue;
      const right = sub(at(i, 1, 0), at(i, 0, 0));
      const left: V3 = [-right[0], 0, -right[2]];
      for (const r of [-0.72, 0.72]) {
        strip(i, [r - 0.05, 0], [r + 0.05, 0], [r - 0.05, 0], [r + 0.05, 0], [0.60, 0.59, 0.57], UP);
        strip(i, [r - 0.05, 0], [r - 0.05, -0.17], [r - 0.05, 0], [r - 0.05, -0.17], STEEL, left);
        strip(i, [r + 0.05, 0], [r + 0.05, -0.17], [r + 0.05, 0], [r + 0.05, -0.17], STEEL, right);
      }
      if (p.kind === 'bridge' || next.kind === 'bridge') {
        const H = DECK_HALF;
        strip(i, [-H, -0.2], [H, -0.2], [-H, -0.2], [H, -0.2], BALLAST, UP);
        // Parapets.
        for (const [r, out] of [[-H, left], [H, right]] as const) {
          const inn = r - Math.sign(r) * 0.3;
          strip(i, [r, 0.35], [inn, 0.35], [r, 0.35], [inn, 0.35], STONE, UP);
          strip(i, [inn, 0.35], [inn, -0.2], [inn, 0.35], [inn, -0.2], STONE_DARK, [-out[0], 0, -out[2]]);
          // The side: down to the underside of the arch, which is lower by the pillars.
          strip(i, [r, 0.35], [r, -0.55], [r, 0.35], [r, -0.55], STONE, out);
          strip(i, [r, -0.55], [r, -DECK_DEEP - archDrop(i)], [r, -0.55], [r, -DECK_DEEP - archDrop(i + 1)], STONE_DARK, out);
        }
        strip(i, [-H, -DECK_DEEP - archDrop(i)], [H, -DECK_DEEP - archDrop(i)], [-H, -DECK_DEEP - archDrop(i + 1)], [H, -DECK_DEEP - archDrop(i + 1)], STONE_DARK, DOWN);
        if (i % PIER_EVERY === 0 && p.kind === 'bridge') {
          const foot = terrain.heightAt(p.north, p.east) - 6 - p.up;
          const top = -DECK_DEEP;
          const w = PIER_RADIUS * 0.8;
          const spread = 1 + Math.max(0, top - foot) * 0.006;
          const along = sub(at(i + 1, 0, 0), at(i, 0, 0));
          const f: V3 = [along[0] / 4, 0, along[2] / 4];
          const c = (r: number, k: number, u: number): V3 => {
            const q = at(i, r, u);
            return [q[0] + f[0] * k, q[1], q[2] + f[2] * k];
          };
          for (const k of [-1, 1]) {
            const o: V3 = [f[0] * k, 0, f[2] * k];
            t.quad(c(-H, k * w, top), c(H, k * w, top), c(H * spread, k * w * spread, foot), c(-H * spread, k * w * spread, foot), STONE, o);
          }
          for (const [k, o] of [[-1, left], [1, right]] as const) {
            t.quad(c(H * k, -w, top), c(H * k, w, top), c(H * k * spread, w * spread, foot), c(H * k * spread, -w * spread, foot), STONE_DARK, o);
          }
        }
      } else {
        strip(i, [-1.75, -0.14], [1.75, -0.14], [-1.75, -0.14], [1.75, -0.14], BALLAST, UP);
        strip(i, [-1.75, -0.14], [-3.1, -1.2], [-1.75, -0.14], [-3.1, -1.2], BALLAST, [left[0], 1, left[2]]);
        strip(i, [1.75, -0.14], [3.1, -1.2], [1.75, -0.14], [3.1, -1.2], BALLAST, [right[0], 1, right[2]]);
      }
      // A tunnel's mouth: a stone face with the dark behind it.
      if ((p.kind === 'tunnel') !== (next.kind === 'tunnel')) {
        const into = p.kind === 'tunnel' ? i : i + 1;
        const outward = p.kind === 'tunnel' ? 1 : -1;
        const d = sub(at(into + 1, 0, 0), at(into, 0, 0));
        const f: V3 = [(d[0] / 4) * outward, 0, (d[2] / 4) * outward];
        const c = (r: number, k: number, u: number): V3 => {
          const q = at(into, r, u);
          return [q[0] + f[0] * k, q[1], q[2] + f[2] * k];
        };
        // Stood out from the hillside, or the slope comes through the opening.
        const face = 6;
        const arch: [number, number][] = [[-2.5, -1.5], [-2.5, 3.6], [-1.9, 4.8], [-0.8, 5.5], [0.8, 5.5], [1.9, 4.8], [2.5, 3.6], [2.5, -1.5]];
        for (let a = 0; a + 1 < arch.length; a++) {
          const [r0, u0] = arch[a]!;
          const [r1, u1] = arch[a + 1]!;
          const o0: [number, number] = [Math.max(-6.5, Math.min(6.5, r0 * 2.9)), a === 0 ? -1.5 : 8];
          const o1: [number, number] = [Math.max(-6.5, Math.min(6.5, r1 * 2.9)), a === arch.length - 2 ? -1.5 : 8];
          t.quad(c(r0, face, u0), c(r1, face, u1), c(o1[0], face, o1[1]), c(o0[0], face, o0[1]), STONE, f);
          t.quad(c(r0, face, u0), c(r1, face, u1), c(r1, face - 1.4, u1), c(r0, face - 1.4, u0), STONE_DARK);
        }
        t.quad(c(-2.6, face - 1.3, -1.5), c(2.6, face - 1.3, -1.5), c(2.6, face - 1.3, 5.6), c(-2.6, face - 1.3, 5.6), [0.004, 0.004, 0.005], f);
        t.quad(c(-6.5, face, 8), c(6.5, face, 8), c(6.5, -6, 8), c(-6.5, -6, 8), STONE_DARK, UP);
        for (const r of [-6.5, 6.5]) t.quad(c(r, face, 8), c(r, -6, 8), c(r, -6, -1.5), c(r, face, -1.5), STONE_DARK);
      }
    }
    const far = t.count - first;
    for (let i = s; i < end; i++) {
      if (pts[i]!.kind === 'tunnel') continue;
      for (let k = 0; k < 5; k++) {
        const f = k / 5;
        const g = f + 0.055;
        const P = (r: number, u: number, q: number): V3 => lerp(at(i, r, u), at(i + 1, r, u), q);
        const h = -0.09;
        t.quad(P(-1.25, h, f), P(1.25, h, f), P(1.25, h, g), P(-1.25, h, g), SLEEPER, UP);
        for (const q of [f, g]) t.quad(P(-1.25, h, q), P(1.25, h, q), P(1.25, h - 0.12, q), P(-1.25, h - 0.12, q), SLEEPER);
      }
    }
    const mid = pts[Math.min(N - 1, s + PER / 2)]!;
    stretches.push({ first, count: t.count - first, farCount: far, north: mid.north, east: mid.east, reach: PER * 2 + 20 });
  }
  return { data: new Float32Array(t.data), stretches };
}

const BLACK: V3 = [0.035, 0.037, 0.04];
const RED: V3 = [0.50, 0.045, 0.03];
const CREAM: V3 = [0.72, 0.62, 0.42];
const BRASS: V3 = [0.72, 0.48, 0.13];
const IRON: V3 = [0.12, 0.12, 0.125];
const GLASS: V3 = [0.05, 0.075, 0.09];
const ROOFC: V3 = [0.24, 0.235, 0.23];

function wheel(t: Tris, z: number, r: number, col: V3): void {
  for (const s of [-1, 1]) t.drum('x', [r, z], s * 0.62, s * 0.8, r, 10, col);
}

/** One mesh per vehicle in CARS. z runs backwards, so the engine's nose is at minus half its length. */
export function buildTrain(): Float32Array[] {
  return CARS.map((c, k) => {
    const t = new Tris();
    const h = c.length / 2;
    if (c.kind === 'engine') {
      t.box(-1.15, 0.75, -h + 0.4, 1.15, 1.25, h - 0.2, IRON);
      t.drum('z', [0, 2.25], -h + 1.3, h - 4.2, 0.98, 14, BLACK); // boiler
      t.drum('z', [0, 2.25], -h + 0.8, -h + 1.3, 1.02, 14, IRON); // smokebox door
      for (const z of [-h + 3.4, -h + 5.6, -h + 7.6]) t.drum('z', [0, 2.25], z, z + 0.14, 1.01, 14, BRASS);
      t.drum('y', [0, -h + 2.0], 3.1, 4.3, 0.26, 10, BLACK, 0.4); // chimney
      t.drum('y', [0, -h + 4.6], 3.1, 3.75, 0.42, 10, BRASS, 0.26); // dome
      t.box(-1.4, 1.25, h - 4.2, 1.4, 3.3, h - 0.9, RED); // cab
      t.box(-1.5, 3.3, h - 4.5, 1.5, 3.55, h - 0.4, BLACK);
      for (const s of [-1, 1]) t.box(s * 1.4, 2.25, h - 3.6, s * 1.42, 3.0, h - 1.7, GLASS);
      t.box(-1.4, 0.45, -h, 1.4, 1.05, -h + 0.45, RED); // buffer beam
      // Cowcatcher.
      for (const s of [-1, 1]) t.quad([0, 0.05, -h - 0.75], [0, 0.6, -h - 0.1], [s * 1.3, 0.6, -h + 0.05], [s * 1.3, 0.05, -h + 0.05], RED, [s, 0.4, -1]);
      for (const s of [-1, 1]) {
        t.drum('z', [s * 0.85, 0.8], -h - 0.35, -h, 0.2, 8, IRON);
        t.box(s * 1.0, 0.95, -h + 2.2, s * 1.42, 1.6, -h + 3.6, BLACK); // cylinder
        t.box(s * 0.86, 0.72, -h + 3.4, s * 0.94, 0.86, h - 4.2, BRASS); // rod
      }
      t.drum('z', [0, 3.35], -h + 0.7, -h + 1.0, 0.24, 10, [3.2, 2.7, 1.7]); // headlamp, lit
      for (const z of [-h + 1.6, -h + 2.9]) wheel(t, z, 0.45, RED);
      for (const z of [-h + 4.8, -h + 6.6, -h + 8.4]) wheel(t, z, 0.85, RED);
      wheel(t, h - 2.0, 0.5, RED);
    } else if (c.kind === 'tender') {
      t.box(-1.4, 0.85, -h + 0.2, 1.4, 3.0, h - 0.2, BLACK);
      t.box(-1.42, 1.5, -h + 0.18, 1.42, 1.62, h - 0.18, BRASS);
      t.box(-1.15, 3.0, -h + 1.0, 1.15, 3.35, h - 0.6, [0.02, 0.02, 0.022]);
      for (const z of [-h + 1.6, 0, h - 1.6]) wheel(t, z, 0.5, RED);
    } else {
      const body = k % 2 === 0 ? RED : ([0.055, 0.15, 0.10] as V3);
      t.box(-1.4, 0.85, -h, 1.4, 2.05, h, body);
      t.box(-1.4, 2.05, -h, 1.4, 3.35, h, CREAM);
      for (const s of [-1, 1]) {
        for (let w = 0; w < 9; w++) {
          const z = -h + 1.3 + w * 1.85;
          t.box(s * 1.4, 2.2, z, s * 1.425, 3.0, z + 1.25, w === 2 || w === 6 ? [1.9, 1.35, 0.6] : GLASS);
        }
      }
      // A roof with rounded shoulders.
      const prof: [number, number][] = [[-1.5, 3.35], [-1.2, 3.75], [-0.5, 3.98], [0.5, 3.98], [1.2, 3.75], [1.5, 3.35]];
      for (let i = 0; i + 1 < prof.length; i++) {
        const [x0, y0] = prof[i]!;
        const [x1, y1] = prof[i + 1]!;
        t.quad([x0, y0, -h], [x1, y1, -h], [x1, y1, h], [x0, y0, h], ROOFC, [(x0 + x1) / 2, 1, 0]);
        for (const z of [-h, h]) t.tri([x0, y0, z], [x1, y1, z], [0, 3.35, z], CREAM, [0, 0, z]);
      }
      for (const z of [-h + 2.4, -h + 4.0, h - 4.0, h - 2.4]) wheel(t, z, 0.45, IRON);
      t.box(-1.0, 0.5, -h + 5.5, 1.0, 0.85, h - 5.5, IRON);
    }
    return new Float32Array(t.data);
  });
}

/** Log huts with snow or shingle on the roof. */
export function buildHuts(huts: readonly Hut[]): Float32Array {
  const t = new Tris();
  for (const h of huts) {
    const z = -h.north;
    const x = h.east;
    const y = h.up;
    const log: V3 = [0.24, 0.145, 0.08];
    const [a, b] = [h.halfEast, h.halfNorth];
    t.box(x - a - 0.15, y - 4, z - b - 0.15, x + a + 0.15, y + 0.35, z + b + 0.15, STONE_DARK);
    t.box(x - a, y + 0.35, z - b, x + a, y + 2.7, z + b, log);
    const ridge = y + 4.5;
    const eave = y + 2.45;
    const o = 0.7;
    const roof: V3 = h.snowy ? [0.86, 0.90, 0.96] : [0.30, 0.13, 0.085];
    for (const s of [-1, 1]) {
      t.quad([x - a - o, eave, z + s * (b + o)], [x + a + o, eave, z + s * (b + o)], [x + a + o, ridge, z], [x - a - o, ridge, z], roof, [0, 1, s]);
      t.quad([x - a - o, eave - 0.18, z + s * (b + o)], [x + a + o, eave - 0.18, z + s * (b + o)], [x + a + o, ridge - 0.18, z], [x - a - o, ridge - 0.18, z], log, [0, -1, -s]);
      t.tri([x + s * a, y + 2.7, z - b], [x + s * a, y + 2.7, z + b], [x + s * a, ridge - 0.2, z], log, [s, 0, 0]);
      t.box(x - 1.9, y + 1.2, z + s * b, x - 0.9, y + 2.1, z + s * (b + 0.04), [1.8, 1.2, 0.5]);
      t.box(x + 0.8, y + 1.2, z + s * b, x + 1.8, y + 2.1, z + s * (b + 0.04), [1.8, 1.2, 0.5]);
    }
    t.box(x + a, y + 0.35, z - 0.5, x + a + 0.05, y + 2.3, z + 0.5, [0.13, 0.075, 0.045]);
    t.box(x + 1.1, ridge - 1.2, z + 0.6, x + 1.8, ridge + 0.7, z + 1.3, STONE);
  }
  return new Float32Array(t.data);
}
