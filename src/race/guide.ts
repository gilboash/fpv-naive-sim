/**
 * Finding the next marker on a long route: how far it is, and which way to turn
 * when it is not in the picture. Pure, so the live screen, the replay's and the
 * checks all use one answer.
 */
import type { FlightSim } from '../flight/sim.ts';
import { rotateWorldToBody, vec3 } from '../flight/math.ts';
import type { Checkpoint, Course } from './course.ts';
import type { Race } from './race.ts';

const tmp = vec3();
const body = vec3();

const middle = (cp: Checkpoint): number => (cp.kind === 'gate' ? cp.up : cp.height);

export function distanceTo(sim: FlightSim, cp: Checkpoint): number {
  return Math.hypot(cp.north - sim.pos.x, cp.east - sim.pos.y, middle(cp) + sim.pos.z);
}

/** "LAKE  9/40", and on a marked route how far. */
export function nextText(race: Race, sim: FlightSim): string {
  const text = `${race.checkpointLabel(race.next)}  ${race.next + 1}/${race.course.checkpoints.length}`;
  const cp = race.activeCheckpoint;
  if (!race.course.route || !cp) return text;
  const d = distanceTo(sim, cp);
  return `${text}  ${d < 1000 ? `${Math.round(d / 10) * 10} m` : `${(d / 1000).toFixed(1)} km`}`;
}

/** Where a marker is on the screen, or which way to turn to bring it there. */
export type Sighting =
  | { seen: true; /** -1 left to 1 right. */ x: number; /** -1 bottom to 1 top. */ y: number }
  | { seen: false; /** Clockwise from up on the screen, radians. */ way: number };

export function sight(sim: FlightSim, cp: Checkpoint, tiltDeg: number, fovDeg: number, aspect: number): Sighting {
  tmp.x = cp.north - sim.pos.x;
  tmp.y = cp.east - sim.pos.y;
  tmp.z = -middle(cp) - sim.pos.z;
  rotateWorldToBody(body, sim.q, tmp);
  const t = (tiltDeg * Math.PI) / 180;
  // The camera's axes in the body frame, as the renderer has them.
  const ahead = body.x * Math.cos(t) - body.z * Math.sin(t);
  const up = -body.x * Math.sin(t) - body.z * Math.cos(t);
  const right = body.y;
  const v = Math.tan((fovDeg * Math.PI) / 360);
  if (ahead > 0) {
    const x = right / (ahead * v * aspect);
    const y = up / (ahead * v);
    if (Math.abs(x) < 0.95 && Math.abs(y) < 0.95) return { seen: true, x, y };
  }
  return { seen: false, way: Math.atan2(right, up) };
}

/**
 * The arrows ahead of someone just cruising, with no race to say which is next:
 * the end of whichever stretch of the route they are nearest, or the one after
 * once they have reached it. Worked out from the position alone, so wandering off
 * over a ridge and coming back somewhere else simply picks the route up there, and
 * a replay shows what the flight did. `size` is the repeating world's side.
 */
export function aheadFrom(course: Course, north: number, east: number, count: number, size = 0): Checkpoint[] {
  const c = course.checkpoints;
  const n = size ? ((north % size) + size) % size : north;
  const e = size ? ((east % size) + size) % size : east;
  let next = 0;
  let best = Infinity;
  for (let i = 0; i <= c.length; i++) {
    // The run from the take-off to the first counts as a stretch too.
    const a = i === c.length ? course.start : c[i]!;
    const k = i === c.length ? 0 : (i + 1) % c.length;
    const b = c[k]!;
    const dn = b.north - a.north;
    const de = b.east - a.east;
    const t = Math.max(0, Math.min(1, ((n - a.north) * dn + (e - a.east) * de) / (dn * dn + de * de || 1)));
    const d = Math.hypot(n - a.north - dn * t, e - a.east - de * t);
    if (d < best) {
      best = d;
      next = k;
    }
  }
  const at = c[next]!;
  if (at.kind === 'gate' && Math.hypot(n - at.north, e - at.east) < (at.within ?? 0)) next++;
  return Array.from({ length: Math.min(count, c.length) }, (_, i) => c[(next + i) % c.length]!);
}

/** What to draw on a map with a route: the race's next few, or the cruiser's. */
export function routeArrows(course: Course, race: Race, sim: FlightSim, size: number): Checkpoint[] {
  return race.state === 'running' ? race.ahead(4) : aheadFrom(course, sim.pos.x, sim.pos.y, 4, size);
}
