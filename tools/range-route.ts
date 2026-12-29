/**
 * Places the marked route on the long-range map and writes src/terrain/route.ts.
 *
 *   node --experimental-strip-types tools/range-route.ts
 *
 * The markers' heights have to be known without building the mountains (every
 * page load reads the list of maps), so they are worked out here and kept as
 * numbers. Re-run it whenever src/terrain/alpine.ts changes the ground;
 * flight-check fails if they no longer stand on it.
 */
import { writeFileSync } from 'node:fs';
import { alpineWorld, routeLine, START } from '../src/terrain/alpine.ts';

const SPACING = 430;
const HALF_W = 20;
const HALF_H = 13;
/** Lowest edge of the opening above the highest ground under it. */
const CLEAR = 2.5;

const w = alpineWorld();
const t = w.terrain;
const line = routeLine();
const N = line.length;
const at = (i: number): number[] => line[((i % N) + N) % N]!;

/** What the screen calls each stretch, by the first point of the route it covers. */
const PLACES: [north: number, east: number, name: string][] = [
  [6830, 4500, 'GLACIER'], [5750, 5900, 'PINE VALLEY'], [5000, 6430, 'VIADUCT'], [4550, 6750, 'LAKE'], [3150, 6430, 'SOUTH SHORE'],
  [2500, 6000, 'CANYON'], [1500, 3300, 'LAVA FIELD'], [2900, 3150, 'BLACK VALLEY'], [4150, 2050, 'LARCH LAKE'], [5500, 1300, 'GOLDEN WOODS'],
  [6250, 1700, 'THE CLIMB'], [6720, 2700, 'HIGH ICE'],
];
const nearest = (n: number, e: number): number => {
  let b = 0;
  for (let i = 1; i < N; i++) if (Math.hypot(at(i)[0]! - n, at(i)[1]! - e) < Math.hypot(at(b)[0]! - n, at(b)[1]! - e)) b = i;
  return b;
};
// The first marker: straight ahead of the take-off, 500 m down the slope.
const yaw = (START.yawDeg * Math.PI) / 180;
const first = nearest(START.north + Math.cos(yaw) * 560, START.east + Math.sin(yaw) * 560);
const names = PLACES.map(([n, e, name]) => ({ from: (nearest(n, e) - first + N) % N, name })).sort((a, b) => a.from - b.from);

const picks: number[] = [first];
let run = 0;
for (let k = 1; k < N; k++) {
  const [a, b] = [at(first + k - 1), at(first + k)];
  run += Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!);
  if (run >= SPACING) {
    picks.push(first + k);
    run = 0;
  }
}
if (run < SPACING * 0.55) picks.pop();

const out = picks.map((i) => {
  const [a, b, c] = [at(i - 12), at(i), at(i + 12)];
  const l = Math.hypot(c[0]! - a[0]!, c[1]! - a[1]!);
  const dn = (c[0]! - a[0]!) / l;
  const de = (c[1]! - a[1]!) / l;
  let best = { cost: Infinity, north: 0, east: 0, up: 0 };
  for (let along = -80; along <= 80; along += 20) {
    for (let side = -110; side <= 110; side += 10) {
      const north = b[0]! + dn * along - de * side;
      const east = b[1]! + de * along + dn * side;
      let high = -1e9;
      let low = 1e9;
      for (let x = -HALF_W; x <= HALF_W; x += 4) {
        const h = t.heightAt(north - de * x, east + dn * x);
        high = Math.max(high, h);
        low = Math.min(low, h);
      }
      const up = high + CLEAR + HALF_H;
      // Trees in the opening or in the last stretch before it.
      let trees = 0;
      for (const p of w.instances) {
        if (p.type > 3) continue;
        const [pn, pe] = [p.north - north, p.east - east];
        const x = -pn * de + pe * dn;
        const z = pn * dn + pe * de;
        if (Math.abs(x) < HALF_W * 0.8 && z > -45 && z < 20) trees++;
      }
      const rail = t.railway!.nearest(north, east, 60);
      const bridge = rail >= 0 && t.railway!.points[rail]!.kind === 'bridge' ? 60 : 0;
      const cost = (high - low) * 1.5 + trees * 9 + Math.abs(side) * 0.12 + Math.abs(along) * 0.1 + bridge;
      if (cost < best.cost) best = { cost, north, east, up };
    }
  }
  const from = (i - first + N) % N;
  const name = [...names].reverse().find((p) => p.from <= from)?.name ?? names[names.length - 1]!.name;
  return { ...best, dn, de, name };
});
// Point each one at the way through rather than along the valley: between its neighbours.
const M = out.length;
const rows = out.map((p, i) => {
  const [a, c] = [out[(i - 1 + M) % M]!, out[(i + 1) % M]!];
  const u = (x: number, y: number): [number, number] => [x / Math.hypot(x, y), y / Math.hypot(x, y)];
  const [an, ae] = i === 0 ? u(p.north - START.north, p.east - START.east) : u(p.north - a.north, p.east - a.east);
  const [cn, ce] = u(c.north - p.north, c.east - p.east);
  const [dn, de] = u(an + cn, ae + ce);
  return `  [${p.north.toFixed(0)}, ${p.east.toFixed(0)}, ${p.up.toFixed(1)}, ${dn.toFixed(3)}, ${de.toFixed(3)}, '${p.name}'],`;
});
let length = 0;
out.forEach((p, i) => (length += Math.hypot(out[(i + 1) % M]!.north - p.north, out[(i + 1) % M]!.east - p.east)));
writeFileSync(
  new URL('../src/terrain/route.ts', import.meta.url),
  `/**
 * The marked route round the long-range map: ${M} markers, ${(length / 1000).toFixed(1)} km.
 * Written by tools/range-route.ts; re-run that rather than editing this.
 *
 * North, east, height of the middle, the way through, and the name of the place.
 */
export const MARKER_HALF_W = ${HALF_W};
export const MARKER_HALF_H = ${HALF_H};
export const MARKERS: readonly (readonly [number, number, number, number, number, string])[] = [
${rows.join('\n')}
];
`,
);
console.log(`${M} markers, ${(length / 1000).toFixed(1)} km; worst spot cost ${Math.max(...out.map((o) => o.cost)).toFixed(0)}`);
out.forEach((o, i) => console.log(i + 1, o.name, o.north.toFixed(0), o.east.toFixed(0), 'cost', o.cost.toFixed(0)));
