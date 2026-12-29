/**
 * Touch sticks, driven through a real browser: first as a computer, where none
 * of it may exist, then as a phone with it off, then as a phone flying.
 *
 *   npm run dev       (in another terminal)
 *   node tools/touch-check.mjs [url]      SHOTS=/dir also writes screenshots
 *
 * Needs the dev build: it reads the model back through the debug handle.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_TO_CHECK = process.argv[2] ?? 'http://localhost:5180/web';
const PORT = 9800 + Math.floor(Math.random() * 150);
const profile = mkdtempSync(join(tmpdir(), 'fpvsim-touch-'));
const chrome = spawn(
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio', 'about:blank'],
  { stdio: 'ignore' },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quit = (code) => {
  chrome.kill('SIGKILL');
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
  process.exit(code);
};
setTimeout(() => { console.log('timed out'); quit(2); }, 240_000);

let page;
for (let i = 0; i < 100 && !page; i++) {
  try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page'); } catch { /* not up yet */ }
  if (!page) await sleep(100);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
const problems = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
const send = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => {
  const m = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (m.error || m.result.exceptionDetails) throw new Error(m.error?.message ?? m.result.exceptionDetails.exception?.description);
  return m.result.result.value;
};
const shot = async (name) => {
  if (!process.env.SHOTS) return;
  writeFileSync(join(process.env.SHOTS, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
};

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`  ${ok ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mFAIL\x1b[0m'} ${name}${detail === '' ? '' : ` — ${detail}`}`);
};

/** The radio this machine may have plugged in is kept out of it. */
const noRadio = `(() => { const p = globalThis.__fpvsim.poller; p.poll = () => {}; p.connected = false; })()`;
const load = async () => { 
  await send('Page.navigate', { url: URL_TO_CHECK });
  await sleep(600);
  for (let k = 0; k < 80 && !(await ev(`!!globalThis.__fpvsim && document.readyState === 'complete'`).catch(() => false)); k++) await sleep(250);
  await sleep(1200);
  await ev(noRadio); await sleep(150); };
const screen = (width, height, phone) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
const fingers = (type, points) => send('Input.dispatchTouchEvent', { type, touchPoints: points });
const centre = (sel) => ev(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
const tap = async (sel) => { const p = await centre(sel); await fingers('touchStart', [{ ...p, id: 9 }]); await fingers('touchEnd', []); await sleep(120); };
const input = () => ev(`(() => { const i = globalThis.__fpvsim.flight.lastInput; return { t: i.throttle, r: i.roll, p: i.pitch, y: i.yaw }; })()`);
/** src/touch-math.ts softThrottle, written out so a change to it is noticed. */
const soft = (t) => 0.37 * t + 0.63 * t ** 4;
const f = (o) => Object.entries(o).map(([k, v]) => `${k} ${typeof v === 'number' ? v.toFixed(3) : v}`).join(', ');

try {
  await send('Runtime.enable');
  await send('Page.enable');
  // Chrome grants full screen only to a focused window, and the page then falls
  // back to the pinned one, so without this the Android path is never tested.
  await send('Page.bringToFront');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });

  console.log('\n\x1b[1mA first visit\x1b[0m');
  await screen(1280, 800, false);
  await load();
  for (let k = 0; k < 40 && !(await ev(`!!globalThis.__fpvsim.scene.renderer.terrain`)); k++) await sleep(250);
  const fresh = await ev(`(() => { const { scene, flight, racePanel } = globalThis.__fpvsim; return { map: scene.track.name, shown: document.querySelector('#scene-view select').value,
    up: Math.round(-flight.sim.pos.z), course: racePanel.race.course.name, laps: racePanel.race.laps, arrows: document.getElementById('route-arrows').checked }; })()`);
  check('lands on long range, on the mountain, arrows on', fresh.map === 'Long range' && fresh.shown === 'Long range' && fresh.up > 700 && fresh.course === 'Long range' && fresh.laps === 1 && fresh.arrows, f(fresh));
  // Leaving in the first seconds is not a crash, and must not be taken for one.
  await load();
  await load();
  check('and again after leaving while it was loading', (await ev(`globalThis.__fpvsim.scene.track.name`)) === 'Long range');
  await ev(`localStorage.setItem('fpvsim.scene.v1', JSON.stringify({ version: 1, fovDeg: 75, tiltDeg: 25, trackName: 'Race vibes' }))`);

  console.log('\n\x1b[1mOn a computer\x1b[0m');
  await load();
  const pc = await ev(`(() => ({
    none: globalThis.__fpvsim.touch === null, layer: !!document.querySelector('.touch-layer, .touch-enter'),
    section: document.getElementById('touch').hidden, hint: getComputedStyle(document.getElementById('touch-hint')).display,
    sticks: getComputedStyle(document.querySelector('.fpv-overlay')).display }))()`);
  check('nothing is built', pc.none && !pc.layer, 'no object, no elements on the picture');
  check('nothing is offered', pc.section && pc.hint === 'none', 'no Settings section, no line on Go fly');
  check('the small stick view is where it was', pc.sticks !== 'none');

  console.log('\n\x1b[1mOn a phone, off\x1b[0m');
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await screen(792, 386, true);
  await load();
  const off = await ev(`(() => ({ on: globalThis.__fpvsim.touch.enabled,
    layer: getComputedStyle(document.querySelector('.touch-layer')).display, enter: getComputedStyle(document.querySelector('.touch-enter')).display,
    hint: getComputedStyle(document.getElementById('touch-hint')).display, section: document.getElementById('touch').hidden,
    sticks: getComputedStyle(document.querySelector('.fpv-overlay')).display }))()`);
  check('off until asked for', off.on === false && off.layer === 'none' && off.enter === 'none' && off.sticks !== 'none', 'picture as before');
  check('offered on Go fly and in Settings', off.hint !== 'none' && off.section === false);
  await shot('phone-off.png');
  // The radio path with it off: a stubbed radio must come through to the model.
  const radio = await ev(`new Promise((done) => { const { poller, mapping, flight } = globalThis.__fpvsim;
    poller.connected = true; const keep = JSON.stringify(mapping.channels);
    ['roll', 'pitch', 'throttle', 'yaw'].forEach((c, i) => Object.assign(mapping.channels[c], { axis: i, invert: false, min: -1, max: 1, center: 0, deadband: 0 }));
    [0.5, -0.25, -1, 0.75].forEach((v, i) => { poller.axes[i] = v; });
    setTimeout(() => { const i = { ...flight.lastInput }; const hint = document.getElementById('touch-hint').hidden;
      Object.assign(mapping.channels, JSON.parse(keep)); poller.connected = false; done({ ...i, hint }); }, 150); })`);
  check('a radio still flies it', radio.roll === 0.5 && radio.pitch === -0.25 && radio.throttle === 0 && radio.yaw === 0.75, f(radio));
  check('and the suggestion goes away with a radio there', radio.hint === true);

  console.log('\n\x1b[1mOn a phone, flying\x1b[0m');
  await ev(`document.getElementById('touch-turn-on').click()`);
  await sleep(150);
  await shot('phone-on-page.png');
  const ready = await ev(`(() => ({ enter: getComputedStyle(document.querySelector('.touch-enter')).display, live: globalThis.__fpvsim.touch.live,
    hint: getComputedStyle(document.getElementById('touch-hint')).display, box: document.getElementById('touch-enabled').checked }))()`);
  check('one tap turns it on, here and in Settings', ready.enter !== 'none' && ready.hint === 'none' && ready.box === true && ready.live === false);
  // A real tap: a scripted click is refused full screen and quietly tests the fallback.
  await ev(`document.querySelector('.touch-enter').scrollIntoView({ block: 'center' })`);
  await sleep(100);
  await tap('.touch-enter');
  await sleep(900);
  const g = await ev(`(() => { const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
    return { live: globalThis.__fpvsim.touch.live, w: innerWidth, h: innerHeight, L: r('.touch-gimbal.l'), R: r('.touch-gimbal.r'), acts: r('.touch-acts'), osd: r('.osd-bl'), race: r('.touch-race'),
      small: getComputedStyle(document.querySelector('.fpv-overlay')).display }; })()`);
  check('tapping the picture goes full screen with the sticks live', g.live === true, `${g.w} x ${g.h}`);
  check('one stick in each bottom corner, same height', g.L.t === g.R.t && g.L.b === g.R.b && Math.abs(g.L.l - (g.w - g.R.r)) < 1 && g.h - g.L.b < 30, `tops ${g.L.t.toFixed(0)}, sides ${g.L.l.toFixed(0)} and ${(g.w - g.R.r).toFixed(0)} px`);
  check('the small stick view is gone, and nothing covers a stick', g.small === 'none' && g.osd.b <= g.L.t && g.acts.b < g.L.t, `readout ends ${g.osd.b.toFixed(0)}, stick starts ${g.L.t.toFixed(0)}`);

  check('and it is the real full screen, as on Android', await ev(`document.fullscreenElement === globalThis.__fpvsim.scene.stage`));
  // At the narrowest phone worth flying on, since that is where a row runs out.
  await screen(640, 360, true);
  await sleep(200);
  const row = await ev(`['.osd-bl', '.touch-arm', '.touch-reset', '.touch-race', '.osd-brand', '.touch-exit'].map((s) => { const b = document.querySelector(s).getBoundingClientRect(); return [b.left, b.right, b.bottom]; })`);
  check('Android: every button is in the top row, clear of the browser message and of each other',
    row.every((b, n) => b[2] < 90 && (n === 0 || b[0] >= row[n - 1][1])), row.map((b) => `${b[0].toFixed(0)}-${b[1].toFixed(0)}`).join(', '));
  await screen(792, 386, true);
  await sleep(200);

  const L = await centre('.touch-gimbal.l');
  const R = await centre('.touch-gimbal.r');
  const travel = (g.L.r - g.L.l) * 0.4;
  // Everything outside the two squares is dead: above one, and between them.
  for (const [where, x, y] of [['above the left square', L.x, g.L.t - 12], ['between the squares', g.w / 2, L.y], ['above the right one', R.x, g.R.t - 12]]) {
    await fingers('touchStart', [{ x, y, id: 1 }]);
    await fingers('touchMove', [{ x: x + 40, y: y - 40, id: 1 }]);
    await sleep(60);
    const dead = await input();
    check(`a finger ${where} does nothing`, dead.t === 0 && dead.r === 0 && dead.p === 0 && dead.y === 0);
    await fingers('touchEnd', []);
  }
  await fingers('touchStart', [{ x: g.R.l + 6, y: R.y, id: 1 }]);
  await fingers('touchMove', [{ x: g.R.l + 6 - travel, y: R.y, id: 1 }]);
  await sleep(60);
  const slid = await input();
  check('one that lands inside and slides out keeps its hold', slid.r < -0.6, f(slid));
  await fingers('touchEnd', []);
  await tap('.touch-arm');
  check('ARM arms', await ev(`globalThis.__fpvsim.flight.sim.armed`));
  await fingers('touchStart', [{ ...L, id: 1 }]);
  await sleep(60);
  check('a landing thumb does not move the throttle', (await input()).t === 0);
  await fingers('touchMove', [{ x: L.x, y: L.y - travel * 1.1, id: 1 }]);
  await sleep(60);
  let i = await input();
  check('left thumb up is throttle', Math.abs(i.t - soft(0.55)) < 0.02, f(i));
  await fingers('touchStart', [{ x: L.x, y: L.y - travel * 1.1, id: 1 }, { ...R, id: 2 }]);
  await fingers('touchMove', [{ x: L.x + travel / 2, y: L.y - travel * 1.1, id: 1 }, { x: R.x + travel / 2, y: R.y - travel / 2, id: 2 }]);
  await sleep(60);
  i = await input();
  check('both thumbs at once: yaw right, roll right, nose down', Math.abs(i.t - soft(0.55)) < 0.02 && i.y > 0.2 && i.r > 0.2 && i.p > 0.2, f(i));
  // The turn itself, not the angle it has reached: held this long it is soon past
  // 180, and the angle depends on how fast this machine is. FRD, so nose down is
  // a negative rate about y.
  const moved = await ev(`(() => { const s = globalThis.__fpvsim.flight.sim; return { alt: -s.pos.z, roll: s.omega.x * 57.3, pitch: s.omega.y * 57.3, yaw: s.omega.z * 57.3, crashed: s.crashed }; })()`);
  check('and the quad does it', moved.alt > 0.1 && moved.roll > 20 && moved.pitch < -20 && moved.yaw > 20 && !moved.crashed, f(moved));
  await sleep(250);
  await shot('phone-flying.png');
  await fingers('touchEnd', []);
  await sleep(60);
  i = await input();
  check('letting go keeps throttle and centres the rest', Math.abs(i.t - soft(0.55)) < 0.02 && i.r === 0 && i.p === 0 && i.y === 0, f(i));

  await tap('.touch-reset');
  i = await input();
  const back = await ev(`(() => { const s = globalThis.__fpvsim.flight.sim; return { armed: s.armed, alt: -s.pos.z }; })()`);
  check('RESET: on the ground, throttle down, still armed', i.t === 0 && back.armed && back.alt < 0.3, f({ ...back, t: i.t }));
  await tap('.touch-arm');
  check('DISARM disarms', !(await ev(`globalThis.__fpvsim.flight.sim.armed`)));

  await tap('.touch-race');
  await sleep(200);
  const race = await ev(`(() => ({ state: globalThis.__fpvsim.racePanel.race.state, label: document.querySelector('.touch-race').textContent }))()`);
  check('START RACE starts the countdown', race.state === 'countdown' && race.label === 'STOP RACE', f(race));
  await tap('.touch-arm');
  await sleep(3200);
  const run = await ev(`(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return { state: globalThis.__fpvsim.racePanel.race.state,
    clock: r('.osd-tl').bottom, top: r('.osd-bl').top, bottom: r('.osd-bl').bottom, stick: r('.touch-gimbal.l').top }; })()`);
  check('the race runs, with room for its clock', run.state === 'running' && run.clock <= run.top && run.bottom <= run.stick, f(run));
  await shot('phone-race.png');
  await tap('.touch-race');
  check('STOP RACE stops it', (await ev(`globalThis.__fpvsim.racePanel.race.state`)) === 'idle');

  await ev(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange'))`);
  await sleep(100);
  check('leaving the page disarms', !(await ev(`globalThis.__fpvsim.flight.sim.armed`)));
  await ev(`delete document.hidden; document.dispatchEvent(new Event('visibilitychange'))`);
  await sleep(100);

  // Mode 1 puts throttle on the right.
  await ev(`globalThis.__fpvsim.mapping.mode = 1`);
  await sleep(150);
  await fingers('touchStart', [{ ...R, id: 1 }]);
  await fingers('touchMove', [{ x: R.x, y: R.y - travel, id: 1 }]);
  await fingers('touchEnd', []);
  await sleep(60);
  i = await input();
  check('stick mode 1: throttle is on the right, and holds there', Math.abs(i.t - soft(0.5)) < 0.02 && i.p === 0, f(i));
  await ev(`globalThis.__fpvsim.mapping.mode = 2`);

  await screen(390, 760, true);
  await sleep(400);
  await shot('phone-portrait.png');
  const tall = await ev(`(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return { acts: r('.touch-acts').bottom, stick: r('.touch-gimbal.l').top, gap: r('.touch-gimbal.r').left - r('.touch-gimbal.l').right }; })()`);
  check('upright: buttons above the sticks, sticks apart', tall.acts < tall.stick && tall.gap > 0, f(tall));
  await screen(792, 386, true);
  await sleep(200);

  const apple = await ev(`(async () => { const t = globalThis.__fpvsim.touch, s = globalThis.__fpvsim.scene;
    await s.toggleFullscreen(); await new Promise((r) => setTimeout(r, 300)); const out = t.live;
    Object.defineProperty(navigator, 'vendor', { configurable: true, get: () => 'Apple Computer, Inc.' }); t.setEnabled(true);
    await s.toggleFullscreen(); await new Promise((r) => setTimeout(r, 300));
    return { out, live: t.live, css: s.stage.classList.contains('pseudo-fullscreen') && !document.fullscreenElement,
      between: (() => { const r = (q) => document.querySelector(q).getBoundingClientRect(); const a = r('.touch-acts'); return a.left > r('.touch-gimbal.l').right && a.right < r('.touch-gimbal.r').left && a.bottom === r('.touch-gimbal.l').bottom; })() }; })()`);
  check('closing full screen puts the sticks away', apple.out === false);
  check('iPhone and iPad: pinned over the page, still live', apple.live && apple.css);
  check('with ARM and RESET between the sticks', apple.between);
  await tap('.touch-exit');
  await sleep(200);
  check('and the ✕ closes it', (await ev(`globalThis.__fpvsim.touch.live || document.body.classList.contains('fullscreen-locked')`)) === false);

  await load();
  check('it is remembered', await ev(`globalThis.__fpvsim.touch.enabled`));
  await ev(`(() => { const b = document.getElementById('touch-enabled'); b.checked = false; b.onchange(); })()`);
  await sleep(100);
  check('switched off, the picture is as it was', await ev(`getComputedStyle(document.querySelector('.fpv-overlay')).display !== 'none' && getComputedStyle(document.querySelector('.touch-enter')).display === 'none'`));

  console.log('\n\x1b[1mThe map is remembered\x1b[0m');
  const remember = (name, dying) => ev(`(() => { const k = 'fpvsim.scene.v1'; const v = JSON.parse(localStorage.getItem(k) ?? '{"version":1,"fovDeg":75,"tiltDeg":25}');
    v.trackName = ${JSON.stringify(name)}; localStorage.setItem(k, JSON.stringify(v)); ${dying ? "addEventListener('pagehide', () => localStorage.setItem('fpvsim.building.v1', '1'));" : ''} })()`);
  const where = () => ev(`(() => { const { scene, racePanel } = globalThis.__fpvsim; return { map: scene.track.name, shown: document.querySelector('#scene-view select').value, course: racePanel.race.course.name,
    hills: !!scene.renderer.terrain, note: localStorage.getItem('fpvsim.building.v1') }; })()`);
  await remember('Circle');
  await load();
  const circle = await where();
  check('a reload comes back to the map you picked', circle.map === 'Circle' && circle.shown === 'Circle' && circle.course === 'Circle', f(circle));
  await remember('Long range');
  await load();
  for (let k = 0; k < 40 && !(await where()).hills; k++) await sleep(250);
  await sleep(3500);
  const hills = await where();
  check('the mountains too', hills.map === 'Long range' && hills.shown === 'Long range' && hills.hills && hills.note === null, f(hills));
  await remember('Long range', true);
  await load();
  const safe = await where();
  check('unless they brought the page down last time: then Race vibes', safe.map === 'Race vibes' && safe.shown === 'Race vibes' && !safe.hills && safe.note === null, f(safe));
  await load();
  check('and it stays there until you pick another', (await where()).map === 'Race vibes');

  check('no page errors', problems.length === 0, problems.join(' | '));
} catch (e) {
  failed++;
  console.log('  stopped:', e.message);
}
console.log(failed ? `\n${failed} failed` : '\nTouch check passed');
quit(failed ? 1 : 0);
