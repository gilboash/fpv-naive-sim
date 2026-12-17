/**
 * Export a Velocidrone track for the web sim and the radio, scenery and all.
 *
 *   (in a worktree of the velocidrone-pilot branch, which has the importer)
 *   npm run vd:import -- "<track name>"
 *   node --experimental-strip-types tools/vd-export.ts <slug> <key> <web .ts out> <course .json out>
 *
 * Reads measurements/velocidrone/<slug>/track.json (written by the importer,
 * git-ignored: the layout is its designer's work), runs the branch's importer
 * for the course (checkpoint order, flag sides), and then corrects the
 * importer where it is known to be wrong, from watching a flight of the track:
 *
 *  - **DefaultSquare triggers have their pivot at the bottom edge**, not the
 *    centre: on Wingate FRIL 2027 Race 3 the trigger under a window tower sits at
 *    -0.02 m, which read as centred would be half under the grass. A trigger
 *    standing on top of a gate's frame is an "over the gate" pass (Velocidrone's
 *    next-gate marker sits above the gate there): it starts above the top rail,
 *    so flying through the gate does not count as flying over it. It is 2 m
 *    square at scale 1 (the importer assumed 1 m), and one at a tower's foot
 *    is fitted to that side of the tower: the dive's exit is the whole face.
 *  - **A square window on four posts is a tower**: the opening is snapped to the
 *    posts, and its direction (dive or climb) comes from the importer's override.
 *  - **A flag (DefaultMGP4MFlag) is a zone on its local +x side of the pole,
 *    crossed along its local z either way** (the importer guessed a direction
 *    and side by shortest lap; the flight showed otherwise, 2026-12-17).
 *
 * Writes a TypeScript module (the flight checks run under plain Node, which
 * cannot import JSON without a bundler) and the course JSON that
 * tools/edgetx-map.ts turns into the radio's .map. The two come from one run,
 * so the apps cannot fly different layouts.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { trackFromSaved, type SavedVdTrack, type VdObject } from '../src/render/velocidrone.ts';
import type { Checkpoint, Course, Gate } from '../src/race/course.ts';

const [slug, key, webOut, courseOut] = process.argv.slice(2);
if (!slug || !key || !webOut || !courseOut) {
  console.error('usage: vd-export.ts <slug> <key> <web .ts out> <course .json out>');
  process.exit(2);
}
const saved = JSON.parse(readFileSync(join('measurements', 'velocidrone', slug, 'track.json'), 'utf8')) as SavedVdTrack;
const imported = trackFromSaved(saved);
const raw = saved.track;
const nameOf = (id: number): string => saved.prefabs[String(id)] ?? `prefab${id}`;

type V3 = [number, number, number];
const toNEU = (p: readonly number[]): V3 => [p[2]! / 100, p[0]! / 100, p[1]! / 100];
function axis(rot: readonly number[], v: V3): V3 {
  let [w, x, y, z] = rot as [number, number, number, number];
  const n = Math.hypot(w, x, y, z) || 1;
  w /= n; x /= n; y /= n; z /= n;
  const [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  const ux = vx + w * tx + (y * tz - z * ty);
  const uy = vy + w * ty + (z * tx - x * tz);
  const uz = vz + w * tz + (x * ty - y * tx);
  return [uz, ux, uy];
}
const yawDeg = (rot: readonly number[]): number => {
  const a = axis(rot, [1, 0, 0]);
  return ((Math.atan2(a[1], a[0]) * 180) / Math.PI + 360) % 360;
};
const r1 = (v: number): number => Math.round(v * 10) / 10;
const r2 = (v: number): number => Math.round(v * 100) / 100;

// ------------------------------------------------------------------ the course

const byNumber = new Map<number, VdObject>();
for (const g of raw.gates) if (typeof g.gate === 'number') byNumber.set(g.gate, g);
const posts = (raw.barriers ?? []).filter((b) => nameOf(b.prefab) === 'BlockWhite').map((b) => toNEU(b.trans.pos));

/** Labelled checkpoints: the label is what the OSD says instead of GATE n. */
type Out = Checkpoint & { label?: string };
const cps: Out[] = imported.course.checkpoints.map((c) => ({ ...c }));
const towers: { north: number; east: number; halfE: number; halfN: number; up: number; posts: V3[] }[] = [];

imported.table.forEach((row, i) => {
  const cp = cps[i]!;
  const obj = byNumber.get(row.gate)!;
  if (cp.kind !== 'gate') {
    // DefaultMGP4MFlag is a 4 m flag; one standing on a gate frame keeps its
    // base, and the pole is drawn from the ground up to its top.
    const p = toNEU(obj.trans.pos);
    cp.height = r1(Math.max(0, p[2]) + 4 * (obj.trans.scale[1] / 100));
    // Velocidrone's flag is a zone beside the pole on its local +x side,
    // crossed along its local z either way (read off a flight of Wingate R3:
    // the next-gate marker sits beside the pole on that side, and the pilot
    // passes through it both ways). Local +x is the right of local +z here,
    // so that is side +1 with dir = local z. The importer's shortest-lap guess
    // at direction and side is replaced.
    const fwd = axis(obj.trans.rot, [0, 0, 1]);
    const len = Math.hypot(fwd[0], fwd[1]) || 1;
    // 8 m out from the pole, not the importer's 4: pilots reported having to
    // fly across the arrow itself. The arrow marks the side, not the line.
    Object.assign(cp, { dirN: fwd[0] / len, dirE: fwd[1] / len, side: 1, either: true, passWidth: 8 });
    return;
  }
  if (row.prefab === 'DefaultMultiGPSquareWindow') {
    // Snap to the four posts round it: the window sits on them.
    const near = posts.filter((p) => Math.hypot(p[0] - cp.north, p[1] - cp.east) < 4);
    if (near.length === 4) {
      const ns = near.map((p) => p[0]), es = near.map((p) => p[1]);
      const n = (Math.min(...ns) + Math.max(...ns)) / 2, e = (Math.min(...es) + Math.max(...es)) / 2;
      const halfN = (Math.max(...ns) - Math.min(...ns)) / 2, halfE = (Math.max(...es) - Math.min(...es)) / 2;
      // Horizontal: halfWidth runs east, halfHeight north (planeAxes in race.ts).
      Object.assign(cp, { north: n, east: e, halfWidth: halfE - 0.25, halfHeight: halfN - 0.25 });
      towers.push({ north: n, east: e, halfE, halfN, up: (cp as Gate).up, posts: near });
    }
    // The tower draws the window; a gate frame here would sit inside it.
    (cp as Gate).frame = 'none';
    cp.label = (cp as Gate).dirU! > 0 ? 'CLIMB' : 'DIVE';
    return;
  }
  if (row.prefab === 'DefaultSquare') {
    const s = obj.trans.scale.map((v) => v / 100) as V3;
    // A trigger standing on the grass starts 0.3 m up: an opening touching
    // the ground is refused by the track check (and cannot be flown anyway).
    const base = Math.max(0.3, toNEU(obj.trans.pos)[2]);
    const g = cp as Gate;
    // DefaultSquare is 2 m square at scale 1, not the importer's 1 m: the one
    // under a window tower is then exactly the tower's side (3.9 x 3.1 m
    // against 3.8 x 3.07). At 1 m the exits and over-the-gate passes were
    // small squares a pilot had to find, which Velocidrone does not have.
    g.halfWidth *= 2;
    const top0 = toNEU(obj.trans.pos)[2] + 2 * s[2];
    g.up = (base + top0) / 2;
    g.halfHeight = (top0 - base) / 2;
    // Is it standing on a gate with the same direction? Then it is "over"
    // (Velocidrone's next-gate marker sits above the gate there).
    const under = cps.find(
      (o, j) =>
        j !== i && o.kind === 'gate' && o.frame !== 'none' && !o.dirU &&
        Math.abs(o.dirN * g.dirN + o.dirE * g.dirE) > 0.9 &&
        Math.hypot(o.north - g.north, o.east - g.east) < 2 && base > o.up,
    ) as Gate | undefined;
    if (under) {
      // The frame is drawn with a rail of radius halfWidth * 0.065 above the
      // opening; clear it by 10 cm.
      const rail = under.up + under.halfHeight + 2 * under.halfWidth * 0.065 + 0.1;
      // Anywhere up to 8 m above the rail counts: an over pass is "above the
      // gate", not a window in the air to find.
      const top = Math.max(top0, rail + 8);
      // Keep the file's position: at its real size (5.6 m) the trigger spans the
      // gate from the post with the flag on it to well past the other post,
      // and stops at that flag, so the over pass and the flag do not overlap.
      Object.assign(g, { up: (rail + top) / 2, halfHeight: (top - rail) / 2 });
      cp.label = 'OVER';
    } else {
      cp.label = 'UNDER';
    }
  }
});

// A trigger at the foot of a window tower is that tower's side: fit it to the
// side, between the posts and under the window, so the exit of a dive (or the
// way into a climb) is the whole face and never a hole cut in it.
for (const cp of cps) {
  if (cp.kind !== 'gate' || cp.label !== 'UNDER') continue;
  const t = towers.find((w) => Math.hypot(w.north - cp.north, w.east - cp.east) < Math.max(w.halfE, w.halfN) + 1);
  if (!t) continue;
  const alongE = Math.abs(cp.dirN) > Math.abs(cp.dirE); // the face runs east-west
  const half = (alongE ? t.halfE : t.halfN) - 0.25;
  const top = t.up - 0.1, bottom = 0.3;
  if (alongE) cp.east = t.east; else cp.north = t.north;
  Object.assign(cp, { halfWidth: half, up: (top + bottom) / 2, halfHeight: (top - bottom) / 2 });
}

// Centre on the checkpoints, as the other famous tracks are.
let minN = Infinity, maxN = -Infinity, minE = Infinity, maxE = -Infinity;
for (const c of cps) {
  minN = Math.min(minN, c.north); maxN = Math.max(maxN, c.north);
  minE = Math.min(minE, c.east); maxE = Math.max(maxE, c.east);
}
const oN = r1((minN + maxN) / 2), oE = r1((minE + maxE) / 2);
const at = (n: number, e: number): { north: number; east: number } => ({ north: r1(n - oN), east: r1(e - oE) });

const course: Course & { checkpoints: Out[] } = {
  name: saved.name,
  start: { ...at(imported.course.start.north, imported.course.start.east), yawDeg: r1(imported.course.start.yawDeg) },
  checkpoints: cps.map((c) => {
    const o = { ...c, ...at(c.north, c.east), dirN: r2(c.dirN), dirE: r2(c.dirE) } as Out;
    if (o.kind === 'gate') {
      o.up = r2(o.up); o.halfWidth = r2(o.halfWidth); o.halfHeight = r2(o.halfHeight);
    }
    return o;
  }),
  defaultLaps: 3,
};

// A pole within a post's reach of a framed gate is that gate's post (the web
// draws it as the post): snap it there, as tools/famous-tracks.ts does.
for (const f of course.checkpoints) {
  if (f.kind !== 'flag') continue;
  for (const g of course.checkpoints) {
    if (g.kind !== 'gate' || g.frame === 'none' || g.dirU) continue;
    if (Math.hypot(f.north - g.north, f.east - g.east) > g.halfWidth + 0.4) continue;
    const ends = [1, -1].map((sg) => [g.north - g.dirE * g.halfWidth * sg, g.east + g.dirN * g.halfWidth * sg] as const);
    const [pn, pe] = ends.sort((a, b) => Math.hypot(a[0] - f.north, a[1] - f.east) - Math.hypot(b[0] - f.north, b[1] - f.east))[0]!;
    f.north = r2(pn);
    f.east = r2(pe);
    break;
  }
}

// ------------------------------------------------------------------ scenery

type Scenery =
  | { k: 'tree'; north: number; east: number; height: number }
  | { k: 'bush'; north: number; east: number; radius: number; height: number }
  | { k: 'net'; north: number; east: number; yaw: number; length: number; height: number; colour: 'black' | 'orange' }
  | { k: 'shed'; north: number; east: number; yaw: number }
  | { k: 'gazebo'; north: number; east: number }
  | { k: 'hurdle'; north: number; east: number; yaw: number; width: number; height: number }
  | { k: 'slab'; north: number; east: number; yaw: number; width: number; length: number }
  | { k: 'grid'; north: number; east: number }
  | { k: 'tower'; north: number; east: number; halfE: number; halfN: number; up: number };

const scenery: Scenery[] = [];
const skipped = new Map<string, number>();
for (const b of raw.barriers ?? []) {
  const nm = nameOf(b.prefab);
  const p = toNEU(b.trans.pos);
  const s = b.trans.scale.map((v) => v / 100) as V3;
  const pos = at(p[0], p[1]);
  const yaw = r1(yawDeg(b.trans.rot));
  if (/Cedar|Elm|Birch|Spruce|Fir|Maple(?!Hedge)|Pine|Oak|Tree/.test(nm)) scenery.push({ k: 'tree', ...pos, height: r1(10 * s[1]) });
  else if (/Bush|Hedge/.test(nm)) scenery.push({ k: 'bush', ...pos, radius: r1(1.2 * s[0]), height: r1(1.6 * s[1]) });
  // Nets tile end to end at 5 m per unit of scale along local x.
  else if (nm === 'DefaultNetBlack') scenery.push({ k: 'net', ...pos, yaw, length: r1(5 * s[0]), height: 2.5, colour: 'black' });
  else if (nm === 'DefaultNetOrange') scenery.push({ k: 'net', ...pos, yaw, length: r1(5 * s[0]), height: 1.4, colour: 'orange' });
  else if (/QuadCopterShed/.test(nm)) scenery.push({ k: 'shed', ...pos, yaw });
  else if (nm === 'DefaultGazeebo') scenery.push({ k: 'gazebo', ...pos });
  else if (nm === 'DefaultMGPHurdle') scenery.push({ k: 'hurdle', ...pos, yaw, width: r1(2.5 * s[0]), height: r1(0.5 * s[1]) });
  else if (nm === 'ConcreteSlab') {
    // Laid flat by a quarter turn about x: local y runs along the ground.
    const along = axis(b.trans.rot, [0, 1, 0]);
    scenery.push({ k: 'slab', ...pos, yaw: r1(((Math.atan2(along[1], along[0]) * 180) / Math.PI + 360) % 360), width: r1(s[0]), length: r1(s[1]) });
  } else if (nm === 'DefaultStartGrid') scenery.push({ k: 'grid', ...pos });
  else if (nm === 'BlockWhite' && towers.some((t) => t.posts.some((q) => q[0] === p[0] && q[1] === p[1]))) continue; // drawn with its tower
  else skipped.set(nm, (skipped.get(nm) ?? 0) + 1);
}
for (const t of towers) scenery.push({ k: 'tower', ...at(t.north, t.east), halfE: r2(t.halfE), halfN: r2(t.halfN), up: r2(t.up) });

// ------------------------------------------------------------------ out

const ident = key.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
writeFileSync(
  webOut,
  `/**
 * ${saved.name}: generated by tools/vd-export.ts from the Velocidrone track
 * (id ${saved.velocidroneId}, downloaded ${saved.downloaded}). Do not edit by hand: re-export.
 * The layout is its designer's work, converted for practice; sizes of scenery
 * are estimates. Centred on the checkpoints (origin was ${oN} N ${oE} E).
 */
import type { VdExport } from '../vd-track.ts';

export const ${ident}: VdExport = ${JSON.stringify({ course, scenery }, null, 1)};
`,
);
writeFileSync(courseOut, JSON.stringify({ ...course, checkpoints: course.checkpoints.map(({ label: _l, ...c }) => c) }, null, 1));
console.log(`${course.checkpoints.length} checkpoints, ${scenery.length} scenery pieces, ${towers.length} towers`);
for (const [nm, n] of skipped) console.log(`  not drawn: ${n} x ${nm}`);
course.checkpoints.forEach((c, i) =>
  console.log(
    `  ${String(i + 1).padStart(2)} ${c.kind} ${c.label ?? ''} ${c.north} N ${c.east} E` +
      (c.kind === 'gate' ? ` up ${c.up} ${c.dirU ? (c.dirU > 0 ? 'climb' : 'dive') : `hdg ${r1(((Math.atan2(c.dirE, c.dirN) * 180) / Math.PI + 360) % 360)}`} ${c.halfWidth}x${c.halfHeight}` : ` h ${c.height} side ${c.side}`),
  ),
);
