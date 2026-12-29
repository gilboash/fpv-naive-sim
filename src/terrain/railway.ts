/**
 * A railway through the mountains, and the train on it.
 *
 * The line is a closed curve; its height follows the land, smoothed until a
 * train could climb it. Where that leaves it well above the ground it is a
 * viaduct, well below and it is a tunnel, otherwise the ground is graded to it.
 *
 * The train's place is a function of the model's clock and nothing else, so a
 * replayed flight meets it in the same spot. It is solid, and contact is worked
 * out against its own moving surface: land on the roof and it carries you.
 */

import { respond, type ContactParams, type ContactResult } from '../flight/collision.ts';
import type { Vec3 } from '../flight/math.ts';

export type RailKind = 'ground' | 'bridge' | 'tunnel';

export interface RailPoint {
  north: number;
  east: number;
  /** Top of the rails. */
  up: number;
  kind: RailKind;
  /** Natural ground under it. */
  land: number;
}

/** Metres between points along the line. */
export const RAIL_STEP = 4;
/** m/s: 86 km/h, slower than a quad in a hurry. */
export const TRAIN_SPEED = 24;
/** Length of each vehicle over its buffers: engine, tender, coaches. */
export const CARS: readonly { length: number; kind: 'engine' | 'tender' | 'coach' }[] = [
  { length: 14, kind: 'engine' },
  { length: 8, kind: 'tender' },
  ...Array.from({ length: 6 }, () => ({ length: 19, kind: 'coach' as const })),
];
const GAP = 1;
export const CAR_HALF_WIDTH = 1.45;
export const CAR_FLOOR = 0.35;
export const CAR_ROOF = 4.0;

/** Where a vehicle is: its middle at rail height, and unit vectors along it, to its right and up. */
export interface CarPose {
  n: number;
  e: number;
  u: number;
  fn: number;
  fe: number;
  fu: number;
  hidden: boolean;
}

const HASH = 64;

export class Railway {
  readonly points: readonly RailPoint[];
  readonly length: number;
  readonly poses: CarPose[] = CARS.map(() => ({ n: 0, e: 0, u: 0, fn: 1, fe: 0, fu: 0, hidden: false }));
  private posedAt = NaN;
  private readonly cells = new Map<number, number[]>();

  constructor(points: readonly RailPoint[]) {
    this.points = points;
    this.length = points.length * RAIL_STEP;
    points.forEach((p, i) => {
      const k = Math.floor(p.north / HASH) * 4096 + Math.floor(p.east / HASH);
      const c = this.cells.get(k);
      if (c) c.push(i);
      else this.cells.set(k, [i]);
    });
  }

  /** The line `s` metres along, into `out`. */
  at(s: number, out: { n: number; e: number; u: number; i: number }): void {
    const N = this.points.length;
    let x = (s / RAIL_STEP) % N;
    if (x < 0) x += N;
    const i = Math.floor(x) % N;
    const t = x - Math.floor(x);
    const a = this.points[i]!;
    const b = this.points[(i + 1) % N]!;
    out.n = a.north + (b.north - a.north) * t;
    out.e = a.east + (b.east - a.east) * t;
    out.u = a.up + (b.up - a.up) * t;
    out.i = i;
  }

  private readonly p1 = { n: 0, e: 0, u: 0, i: 0 };
  private readonly p2 = { n: 0, e: 0, u: 0, i: 0 };
  /** Every vehicle's place at a moment, each hung between its two bogies. */
  pose(clock: number): CarPose[] {
    if (clock === this.posedAt) return this.poses;
    this.posedAt = clock;
    let front = clock * TRAIN_SPEED;
    CARS.forEach((c, k) => {
      const mid = front - c.length / 2;
      this.at(mid + c.length * 0.33, this.p1);
      this.at(mid - c.length * 0.33, this.p2);
      const p = this.poses[k]!;
      const dn = this.p1.n - this.p2.n;
      const de = this.p1.e - this.p2.e;
      const du = this.p1.u - this.p2.u;
      const l = Math.hypot(dn, de, du) || 1;
      p.n = (this.p1.n + this.p2.n) / 2;
      p.e = (this.p1.e + this.p2.e) / 2;
      p.u = (this.p1.u + this.p2.u) / 2;
      p.fn = dn / l;
      p.fe = de / l;
      p.fu = du / l;
      p.hidden = this.points[this.p1.i]!.kind === 'tunnel' && this.points[this.p2.i]!.kind === 'tunnel';
      front -= c.length + GAP;
    });
    return this.poses;
  }

  /** The nearest point of the line within `reach` (< 64 m), or -1. First-copy coordinates. */
  nearest(north: number, east: number, reach: number): number {
    let best = -1;
    let bd = reach * reach;
    const a0 = Math.floor((north - reach) / HASH);
    const a1 = Math.floor((north + reach) / HASH);
    const b0 = Math.floor((east - reach) / HASH);
    const b1 = Math.floor((east + reach) / HASH);
    for (let a = a0; a <= a1; a++) {
      for (let b = b0; b <= b1; b++) {
        const c = this.cells.get(a * 4096 + b);
        if (!c) continue;
        for (const i of c) {
          const p = this.points[i]!;
          const d = (p.north - north) ** 2 + (p.east - east) ** 2;
          if (d < bd) {
            bd = d;
            best = i;
          }
        }
      }
    }
    return best;
  }

  private readonly rel: Vec3 = { x: 0, y: 0, z: 0 };

  /** The train and the viaducts, against one contact point (`n`, `e` in the first copy). */
  contact(out: ContactResult, p: ContactParams, clock: number, n: number, e: number, up: number, vel: Vec3, arm: Vec3, q: { w: number; x: number; y: number; z: number }): void {
    const poses = this.pose(clock);
    for (let k = 0; k < CARS.length; k++) {
      const c = poses[k]!;
      if (c.hidden) continue;
      const dn = n - c.n;
      const de = e - c.e;
      const du = up - c.u;
      const half = CARS[k]!.length / 2;
      if (dn * dn + de * de > (half + 2) * (half + 2)) continue;
      const along = dn * c.fn + de * c.fe + du * c.fu;
      if (Math.abs(along) > half) continue;
      const flat = Math.hypot(c.fn, c.fe);
      const rn = -c.fe / flat;
      const re = c.fn / flat;
      const across = dn * rn + de * re;
      if (Math.abs(across) > CAR_HALF_WIDTH) continue;
      const un = -c.fn * c.fu / flat;
      const ue = -c.fe * c.fu / flat;
      const above = dn * un + de * ue + du * flat;
      const roof = CARS[k]!.kind === 'coach' ? CAR_ROOF : 3.6;
      // The engine's cowcatcher reaches down to the rails; the rest passes over.
      if (above < (k === 0 ? -0.2 : CAR_FLOOR) || above > roof) continue;
      // Out by the nearest face.
      const toRoof = roof - above;
      const toSide = CAR_HALF_WIDTH - Math.abs(across);
      const toEnd = half - Math.abs(along);
      this.rel.x = vel.x - c.fn * TRAIN_SPEED;
      this.rel.y = vel.y - c.fe * TRAIN_SPEED;
      this.rel.z = vel.z + c.fu * TRAIN_SPEED;
      const r = this.rel;
      if (toRoof <= toSide && toRoof <= toEnd) {
        respond(out, p, toRoof, un, ue, -flat, r.x, r.y, r.z, arm.x, arm.y, arm.z, q);
      } else {
        const s = toSide <= toEnd ? Math.sign(across) || 1 : Math.sign(along) || 1;
        const [a, b, d] = toSide <= toEnd ? [rn * s, re * s, 0] : [c.fn * s, c.fe * s, -c.fu * s];
        respond(out, p, Math.min(toSide, toEnd), a, b, d, r.x, r.y, r.z, arm.x, arm.y, arm.z, q);
        out.hitObstacle = true;
      }
    }

    // A viaduct's deck: solid from the rails down to its underside.
    const i = this.nearest(n, e, 6);
    if (i < 0) return;
    const a = this.points[i]!;
    if (a.kind !== 'bridge') return;
    const b = this.points[(i + 1) % this.points.length]!;
    const l = Math.hypot(b.north - a.north, b.east - a.east) || 1;
    const fn = (b.north - a.north) / l;
    const fe = (b.east - a.east) / l;
    const across = -(n - a.north) * fe + (e - a.east) * fn;
    if (Math.abs(across) > DECK_HALF) return;
    const top = a.up + (b.up - a.up) * (((n - a.north) * fn + (e - a.east) * fe) / l) - 0.1;
    const t = Math.max(0, Math.min(1, ((n - a.north) * fn + (e - a.east) * fe) / l));
    const under = top - DECK_DEEP - archDrop(i) * (1 - t) - archDrop(i + 1) * t;
    if (up > top || up < under) return;
    const toTop = top - up;
    const toBottom = up - under;
    const toSide = DECK_HALF - Math.abs(across);
    if (toTop <= toSide && toTop <= toBottom) {
      respond(out, p, toTop, 0, 0, -1, vel.x, vel.y, vel.z, arm.x, arm.y, arm.z, q);
    } else {
      if (toBottom < toSide) respond(out, p, toBottom, 0, 0, 1, vel.x, vel.y, vel.z, arm.x, arm.y, arm.z, q);
      else {
        const s = Math.sign(across) || 1;
        respond(out, p, toSide, -fe * s, fn * s, 0, vel.x, vel.y, vel.z, arm.x, arm.y, arm.z, q);
      }
      out.hitObstacle = true;
    }
  }
}

export const DECK_HALF = 2.4;
export const DECK_DEEP = 1.6;
/** Pillars of a viaduct stand this far apart, in points. */
export const PIER_EVERY = 6;
export const PIER_RADIUS = 1.5;
const ARCH_RISE = 8;
/** How far the masonry hangs below the deck at point `i`: nothing mid-span, the arch's full rise at a pillar. */
export function archDrop(i: number): number {
  const x = (((i % PIER_EVERY) + PIER_EVERY) % PIER_EVERY) / PIER_EVERY;
  return ARCH_RISE * (1 - Math.sqrt(Math.max(0, 1 - (2 * x - 1) ** 2)));
}
