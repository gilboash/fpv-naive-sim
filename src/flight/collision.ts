/**
 * Contact: the ground, and the things on it.
 *
 * Replaces a hard floor that clamped the centre of gravity and multiplied body
 * rates by 0.6 every step. That was honest as a placeholder and useless as
 * physics — a quad hit the ground at 27 m/s in a recorded flight and simply
 * carried on, and half of that flight was spent inside half a metre of a
 * surface it could not touch.
 *
 * The model is penalty contact at four points, one under each arm. A point
 * below a surface gets a spring-damper push along the surface normal and
 * Coulomb friction across it. That is enough to rest, slide, tip, bounce and
 * tumble without any of those being written as special cases, which is the
 * reason to do it this way rather than with a clamp per situation.
 *
 * Obstacles are in NED, like the rest of the physics. The renderer converts at
 * its own boundary and the track defines both from the same numbers, so a gate
 * cannot be drawn in one place and collided with in another.
 */

import type { Vec3 } from './math.ts';
import type { Terrain } from '../terrain/heightfield.ts';

export interface Cylinder {
  kind: 'cylinder';
  north: number;
  east: number;
  radius: number;
  /** Metres above the ground. */
  height: number;
}

export interface Box {
  kind: 'box';
  minNorth: number;
  maxNorth: number;
  minEast: number;
  maxEast: number;
  /** Heights above the ground; min is the lower edge. */
  minUp: number;
  maxUp: number;
}

/**
 * A tube you fly through: solid between `radius` and `radius + thickness`,
 * open down the middle. Axis runs along north or east.
 */
export interface Ring {
  kind: 'ring';
  north: number;
  east: number;
  /** Height of the bore centre above the ground. */
  up: number;
  radius: number;
  thickness: number;
  /** Half the tube's length along its axis. */
  halfLength: number;
  /**
   * Which way the bore points. `'up'` is a vertical shaft — a chimney you drop
   * down rather than a tube you fly through, and the reason `north` and `east`
   * were not enough.
   */
  axis: 'north' | 'east' | 'up';
  /**
   * Openings in an upright shaft's wall, from the ground up to `top` metres:
   * the flue opening at the foot of an industrial chimney, so a dive in at the
   * top can leave sideways at the bottom. `bearing` is the opening's centre as
   * a compass bearing from the axis (radians, 0 north, pi/2 east), and
   * `halfAngle` its half-width as seen from the axis. Upright shafts only.
   */
  gaps?: readonly { bearing: number; halfAngle: number; top: number }[];
}

/** `Terrain` is ground that is not flat; a map has one or none (src/terrain/). */
export type Obstacle = Cylinder | Box | Ring | Terrain;

export interface ContactParams {
  /** Penalty stiffness, N/m. */
  stiffness: number;
  /** Penalty damping, N*s/m. */
  damping: number;
  /** Coulomb coefficient. */
  friction: number;
  /**
   * Normal closing speed above which the hit counts as a crash, m/s. Real
   * quads survive a gentle touch and shatter props on anything committed.
   */
  crashSpeed: number;
}

export function defaultContact(): ContactParams {
  return { stiffness: 6000, damping: 60, friction: 0.8, crashSpeed: 4.5 };
}

export interface ContactResult {
  /** Accumulated world-frame force, N. */
  force: Vec3;
  /** Accumulated body-frame moment, N*m. */
  moment: Vec3;
  touching: boolean;
  /** Worst normal closing speed seen this step, m/s. */
  impactSpeed: number;
  /** True if something other than the ground was hit. */
  hitObstacle: boolean;
  /** Height of the ground under the quad: 0 on a flat map. */
  ground: number;
  /** The model's clock, for scenery that moves. */
  clock: number;
}

/**
 * One contact point against one surface.
 *
 * `depth` is how far the point is inside the surface, `nx,ny,nz` the outward
 * normal in NED. Everything else is the same for the ground and for a gate
 * post, which is why they share this.
 */
export function respond(
  out: ContactResult,
  p: ContactParams,
  depth: number,
  nN: number,
  nE: number,
  nD: number,
  velN: number,
  velE: number,
  velD: number,
  armN: number,
  armE: number,
  armD: number,
  q: { w: number; x: number; y: number; z: number },
): void {
  // Closing speed along the normal: negative means moving into the surface.
  const vn = velN * nN + velE * nE + velD * nD;
  let fn = p.stiffness * depth - p.damping * vn;
  if (fn < 0) fn = 0;
  if (fn === 0) return;

  if (-vn > out.impactSpeed) out.impactSpeed = -vn;
  out.touching = true;

  // Tangential velocity, and friction opposing it. Capped by Coulomb so the
  // quad slides rather than being welded down, and damped so a resting quad
  // does not buzz along the ground.
  const tN = velN - vn * nN;
  const tE = velE - vn * nE;
  const tD = velD - vn * nD;
  const tMag = Math.hypot(tN, tE, tD);
  let fN = fn * nN;
  let fE = fn * nE;
  let fD = fn * nD;
  if (tMag > 1e-6) {
    const ft = Math.min(p.friction * fn, tMag * p.damping);
    fN -= (tN / tMag) * ft;
    fE -= (tE / tMag) * ft;
    fD -= (tD / tMag) * ft;
  }

  out.force.x += fN;
  out.force.y += fE;
  out.force.z += fD;

  // Moment needs the force in the body frame, against the body-frame arm.
  const bx = -q.x;
  const by = -q.y;
  const bz = -q.z;
  const tx = 2 * (by * fD - bz * fE);
  const ty = 2 * (bz * fN - bx * fD);
  const tz = 2 * (bx * fE - by * fN);
  const fbN = fN + q.w * tx + (by * tz - bz * ty);
  const fbE = fE + q.w * ty + (bz * tx - bx * tz);
  const fbD = fD + q.w * tz + (bx * ty - by * tx);

  out.moment.x += armE * fbD - armD * fbE;
  out.moment.y += armD * fbN - armN * fbD;
  out.moment.z += armN * fbE - armE * fbN;
}

/**
 * Test one world-space point against the ground and every obstacle.
 *
 * @param world   point position in NED
 * @param vel     point velocity in NED
 * @param arm     the same point in the body frame, for the moment arm
 */
/**
 * Is this spot clear of everything? Used to place a quad after a crash without
 * dropping it inside the pole it just hit.
 */
export function clearance(
  obstacles: readonly Obstacle[],
  north: number,
  east: number,
  up: number,
  margin: number,
): { north: number; east: number } {
  let n = north;
  let e = east;
  for (let pass = 0; pass < 8; pass++) {
    let moved = false;
    for (const o of obstacles) {
      if (o.kind === 'cylinder') {
        if (up < 0 || up > o.height) continue;
        const dN = n - o.north;
        const dE = e - o.east;
        const d = Math.hypot(dN, dE);
        const want = o.radius + margin;
        if (d >= want) continue;
        const uN = d > 1e-6 ? dN / d : 1;
        const uE = d > 1e-6 ? dE / d : 0;
        n = o.north + uN * want;
        e = o.east + uE * want;
        moved = true;
      } else if (o.kind === 'box') {
        if (up < o.minUp - margin || up > o.maxUp + margin) continue;
        if (n < o.minNorth - margin || n > o.maxNorth + margin) continue;
        if (e < o.minEast - margin || e > o.maxEast + margin) continue;
        // Nearest way out in the horizontal plane.
        const cands: [number, number, number][] = [
          [n - (o.minNorth - margin), o.minNorth - margin, e],
          [o.maxNorth + margin - n, o.maxNorth + margin, e],
          [e - (o.minEast - margin), n, o.minEast - margin],
          [o.maxEast + margin - e, n, o.maxEast + margin],
        ];
        let best = cands[0]!;
        for (const c of cands) if (c[0]! < best[0]!) best = c;
        n = best[1]!;
        e = best[2]!;
        moved = true;
      }
      // Rings are open down the middle, so a spot inside the bore is fine and
      // a spot in the wall is close enough to the bore to be pushed by nothing.
    }
    if (!moved) break;
  }
  return { north: n, east: e };
}

/** Is a point in an upright shaft's wall actually in one of its openings? */
function inGap(
  gaps: readonly { bearing: number; halfAngle: number; top: number }[],
  dNorth: number,
  dEast: number,
  up: number,
): boolean {
  const b = Math.atan2(dEast, dNorth);
  for (const g of gaps) {
    if (up > g.top) continue;
    let d = b - g.bearing;
    d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
    if (Math.abs(d) < g.halfAngle) return true;
  }
  return false;
}

export function contactPoint(
  out: ContactResult,
  p: ContactParams,
  obstacles: readonly Obstacle[],
  world: Vec3,
  vel: Vec3,
  arm: Vec3,
  q: { w: number; x: number; y: number; z: number },
): void {
  // Ground: the plane down = 0, outward normal pointing up, which is -down.
  if (world.z > 0) {
    respond(out, p, world.z, 0, 0, -1, vel.x, vel.y, vel.z, arm.x, arm.y, arm.z, q);
  }

  for (const o of obstacles) {
    if (o.kind === 'cylinder') {
      const up = -world.z;
      if (up < 0 || up > o.height) continue;
      const dN = world.x - o.north;
      const dE = world.y - o.east;
      const dist = Math.hypot(dN, dE);
      if (dist >= o.radius) continue;
      const depth = o.radius - dist;
      // Degenerate on the axis: push north rather than divide by zero.
      const nN = dist > 1e-6 ? dN / dist : 1;
      const nE = dist > 1e-6 ? dE / dist : 0;
      respond(out, p, depth, nN, nE, 0, vel.x, vel.y, vel.z, arm.x, arm.y, arm.z, q);
      out.hitObstacle = true;
    } else if (o.kind === 'ring') {
      const up = -world.z;
      // Distance along the axis, and the two coordinates across it. A vertical
      // shaft measures along height and across the ground, which is the same
      // arithmetic with the roles swapped.
      const along =
        o.axis === 'north' ? world.x - o.north : o.axis === 'east' ? world.y - o.east : up - o.up;
      if (Math.abs(along) > o.halfLength) continue;
      const aCross =
        o.axis === 'north' ? world.y - o.east : o.axis === 'east' ? world.x - o.north : world.x - o.north;
      const bCross = o.axis === 'up' ? world.y - o.east : up - o.up;
      const r = Math.hypot(aCross, bCross);
      if (r < o.radius || r > o.radius + o.thickness) continue;
      if (o.gaps && o.axis === 'up' && inGap(o.gaps, aCross, bCross, up)) continue;
      // Inside the wall. Push to whichever face is nearer — out through the
      // bore if the quad clipped the lip, outward if it hit the shell.
      const inward = r - o.radius;
      const outward = o.radius + o.thickness - r;
      const sign = inward < outward ? -1 : 1;
      const depth = Math.min(inward, outward);
      const ua = r > 1e-6 ? aCross / r : 1;
      const ub = r > 1e-6 ? bCross / r : 0;
      // The normal lies across the bore, so for a vertical shaft it is purely
      // horizontal — a wall you hit sideways, never a floor.
      const nN = o.axis === 'up' ? sign * ua : o.axis === 'north' ? 0 : sign * ua;
      const nE = o.axis === 'up' ? sign * ub : o.axis === 'north' ? sign * ua : 0;
      const nUp = o.axis === 'up' ? 0 : sign * ub;
      respond(out, p, depth, nN, nE, -nUp, vel.x, vel.y, vel.z, arm.x, arm.y, arm.z, q);
      out.hitObstacle = true;
    } else if (o.kind === 'terrain') {
      o.contact(out, p, world, vel, arm, q);
    } else {
      const up = -world.z;
      if (
        world.x < o.minNorth ||
        world.x > o.maxNorth ||
        world.y < o.minEast ||
        world.y > o.maxEast ||
        up < o.minUp ||
        up > o.maxUp
      ) {
        continue;
      }
      // Push out along whichever face is nearest.
      const cands: [number, number, number, number][] = [
        [world.x - o.minNorth, -1, 0, 0],
        [o.maxNorth - world.x, 1, 0, 0],
        [world.y - o.minEast, 0, -1, 0],
        [o.maxEast - world.y, 0, 1, 0],
        [up - o.minUp, 0, 0, 1],
        [o.maxUp - up, 0, 0, -1],
      ];
      let best = cands[0]!;
      for (const c of cands) if (c[0]! < best[0]!) best = c;
      // The last component is "up"; NED down is its negation.
      respond(
        out,
        p,
        best[0]!,
        best[1]!,
        best[2]!,
        -best[3]!,
        vel.x,
        vel.y,
        vel.z,
        arm.x,
        arm.y,
        arm.z,
        q,
      );
      out.hitObstacle = true;
    }
  }
}
