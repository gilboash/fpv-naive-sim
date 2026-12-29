/**
 * Ground that is not flat: a square of heights that repeats in both directions,
 * so a long flight never reaches an edge.
 *
 * One object is the ground for everything. The physics touches it, the renderer
 * draws it and a respawn stands on it, all from the same numbers and the same
 * triangles, for the reason obstacles come from the mesh build: what you see is
 * what you hit. It travels as an entry in the track's obstacle list
 * (`kind: 'terrain'`), so a flat map has none and runs the code it always did.
 *
 * Heights are metres up, positions NED north and east. Pure TypeScript, no DOM.
 */

import { contactPoint, respond, type ContactParams, type ContactResult, type Obstacle } from '../flight/collision.ts';
import type { Vec3 } from '../flight/math.ts';
import type { Railway } from './railway.ts';

/** Something standing on the ground: a tree or a rock. Solid as a cone. */
export interface Prop {
  north: number;
  east: number;
  /** Ground height at its foot. */
  up: number;
  height: number;
  /** Radius of the solid part at the foot. */
  radius: number;
  /** The same radius all the way up: a viaduct's pillar, not a tree. */
  post?: boolean;
}

export interface TerrainData {
  /** Samples a side. A power of two. */
  n: number;
  /** Metres between samples. */
  cell: number;
  /** Metres up, row = north index, column = east index. Liquids are already flat in it. */
  height: Float32Array;
  /** 1 where touching the surface wrecks a quad: water and lava. */
  deadly: Uint8Array;
}

const PROP_CELL = 32;

export class Terrain {
  readonly kind = 'terrain' as const;
  readonly n: number;
  readonly cell: number;
  /** Side of the repeating square, metres. */
  readonly size: number;
  readonly height: Float32Array;
  readonly deadly: Uint8Array;
  private readonly mask: number;
  /** Props by map square, so a step looks at a handful rather than all of them. */
  private propStart = new Uint32Array(1);
  private propList: Prop[] = [];
  private readonly propN: number;
  /** Buildings, in the first copy of the world. Few, so a plain list. */
  solids: Obstacle[] = [];
  railway: Railway | null = null;
  private readonly local: Vec3 = { x: 0, y: 0, z: 0 };

  constructor(d: TerrainData) {
    this.n = d.n;
    this.cell = d.cell;
    this.size = d.n * d.cell;
    this.height = d.height;
    this.deadly = d.deadly;
    this.mask = d.n - 1;
    this.propN = this.size / PROP_CELL;
    this.propStart = new Uint32Array(this.propN * this.propN + 1);
  }

  /** Into the first copy of the world: 0..size. */
  wrap(v: number): number {
    const r = v % this.size;
    return r < 0 ? r + this.size : r;
  }

  /**
   * Height of the triangle at this spot, and its slope left in `slopeN`/`slopeE`.
   * Each square is split from its south-west corner to its north-east one, as the
   * drawn mesh is.
   */
  slopeN = 0;
  slopeE = 0;
  heightAt(north: number, east: number): number {
    const x = this.wrap(north) / this.cell;
    const y = this.wrap(east) / this.cell;
    const i = Math.floor(x);
    const j = Math.floor(y);
    const fx = x - i;
    const fy = y - j;
    const n = this.n;
    const m = this.mask;
    const h = this.height;
    const h00 = h[(i & m) * n + (j & m)]!;
    const h11 = h[((i + 1) & m) * n + ((j + 1) & m)]!;
    let dn: number;
    let de: number;
    if (fx >= fy) {
      const h10 = h[((i + 1) & m) * n + (j & m)]!;
      dn = h10 - h00;
      de = h11 - h10;
    } else {
      const h01 = h[(i & m) * n + ((j + 1) & m)]!;
      dn = h11 - h01;
      de = h01 - h00;
    }
    this.slopeN = dn / this.cell;
    this.slopeE = de / this.cell;
    return h00 + dn * fx + de * fy;
  }

  deadlyAt(north: number, east: number): boolean {
    const i = Math.round(this.wrap(north) / this.cell) & this.mask;
    const j = Math.round(this.wrap(east) / this.cell) & this.mask;
    return this.deadly[i * this.n + j] === 1;
  }

  /** Slope at a spot, degrees. */
  steepness(north: number, east: number): number {
    this.heightAt(north, east);
    return (Math.atan(Math.hypot(this.slopeN, this.slopeE)) * 180) / Math.PI;
  }

  setProps(props: Prop[]): void {
    const cellOf = (p: Prop): number =>
      Math.floor(this.wrap(p.north) / PROP_CELL) * this.propN + Math.floor(this.wrap(p.east) / PROP_CELL);
    const count = new Uint32Array(this.propN * this.propN + 1);
    for (const p of props) count[cellOf(p) + 1]!++;
    for (let i = 1; i < count.length; i++) count[i]! += count[i - 1]!;
    this.propStart = count;
    const next = count.slice();
    this.propList = new Array<Prop>(props.length);
    for (const p of props) this.propList[next[cellOf(p)]!++] = p;
  }

  get propCount(): number {
    return this.propList.length;
  }

  /** Calls back with every prop within reach of a spot (first-copy coordinates). */
  private nearProps(ln: number, le: number, each: (p: Prop, dn: number, de: number) => void): void {
    const reach = 3;
    const a0 = Math.floor((ln - reach) / PROP_CELL);
    const a1 = Math.floor((ln + reach) / PROP_CELL);
    const b0 = Math.floor((le - reach) / PROP_CELL);
    const b1 = Math.floor((le + reach) / PROP_CELL);
    const half = this.size / 2;
    for (let a = a0; a <= a1; a++) {
      for (let b = b0; b <= b1; b++) {
        const c = ((a + this.propN) % this.propN) * this.propN + ((b + this.propN) % this.propN);
        for (let k = this.propStart[c]!; k < this.propStart[c + 1]!; k++) {
          const p = this.propList[k]!;
          let dn = ln - p.north;
          let de = le - p.east;
          if (dn > half) dn -= this.size;
          else if (dn < -half) dn += this.size;
          if (de > half) de -= this.size;
          else if (de < -half) de += this.size;
          each(p, dn, de);
        }
      }
    }
  }

  /** One contact point against the ground, the trees and the buildings. */
  contact(out: ContactResult, p: ContactParams, world: Vec3, vel: Vec3, arm: Vec3, q: { w: number; x: number; y: number; z: number }): void {
    const up = -world.z;
    const ground = this.heightAt(world.x, world.y);
    out.ground = ground;
    // Nothing standing on this map is taller than this, so high flight stops here.
    if (up > ground + 260) return;
    if (up < ground) {
      const inv = 1 / Math.hypot(this.slopeN, this.slopeE, 1);
      respond(out, p, (ground - up) * inv, -this.slopeN * inv, -this.slopeE * inv, -inv, vel.x, vel.y, vel.z, arm.x, arm.y, arm.z, q);
      // Water and lava: there is no gentle landing on either.
      if (this.deadlyAt(world.x, world.y)) out.impactSpeed = Math.max(out.impactSpeed, p.crashSpeed + 0.5);
    }
    const ln = this.wrap(world.x);
    const le = this.wrap(world.y);
    this.nearProps(ln, le, (t, dn, de) => {
      const h = up - t.up;
      if (h < -1 || h > t.height) return;
      const r = t.post ? t.radius : t.radius * (1 - Math.max(0, h) / t.height);
      const d = Math.hypot(dn, de);
      if (d >= r) return;
      const nN = d > 1e-6 ? dn / d : 1;
      const nE = d > 1e-6 ? de / d : 0;
      respond(out, p, r - d, nN, nE, 0, vel.x, vel.y, vel.z, arm.x, arm.y, arm.z, q);
      out.hitObstacle = true;
    });
    this.railway?.contact(out, p, out.clock, ln, le, up, vel, arm, q);
    if (this.solids.length > 0) {
      this.local.x = ln;
      this.local.y = le;
      this.local.z = world.z;
      contactPoint(out, p, this.solids, this.local, vel, arm, q);
    }
  }

  /**
   * The nearest spot to stand a quad: level enough not to slide, dry, and clear
   * of trees. Walks outward in rings; a mountainside can need a few hundred metres.
   */
  standingSpot(north: number, east: number, maxSlope = 18): { north: number; east: number } {
    const good = (n: number, e: number): boolean => {
      if (this.deadlyAt(n, e) || this.steepness(n, e) > maxSlope) return false;
      if (this.railway && this.railway.nearest(this.wrap(n), this.wrap(e), 5) >= 0) return false;
      const g = this.heightAt(n, e);
      let clear = true;
      this.nearProps(this.wrap(n), this.wrap(e), (t, dn, de) => {
        if (Math.hypot(dn, de) < t.radius + 0.9) clear = false;
      });
      for (const s of this.solids) {
        if (s.kind !== 'box') continue;
        const ln = this.wrap(n);
        const le = this.wrap(e);
        if (ln > s.minNorth - 1 && ln < s.maxNorth + 1 && le > s.minEast - 1 && le < s.maxEast + 1 && g < s.maxUp) clear = false;
      }
      return clear;
    };
    if (good(north, east)) return { north, east };
    let best = { north, east };
    let bestSlope = Infinity;
    for (let r = 2; r < 700; r += Math.max(2, r * 0.12)) {
      const steps = Math.min(48, Math.ceil((r * 6.3) / 4));
      for (let k = 0; k < steps; k++) {
        const a = (k / steps) * Math.PI * 2;
        const n = north + Math.cos(a) * r;
        const e = east + Math.sin(a) * r;
        if (good(n, e)) return { north: n, east: e };
        const s = this.deadlyAt(n, e) ? 90 : this.steepness(n, e);
        if (s < bestSlope) {
          bestSlope = s;
          best = { north: n, east: e };
        }
      }
    }
    return best;
  }
}
