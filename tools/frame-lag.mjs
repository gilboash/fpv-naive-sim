/**
 * How old is the picture when it reaches the screen?
 *
 *   npm run dev, then:
 *   node tools/frame-lag.mjs [url] [runs]     (default http://localhost:5180/web)
 *   HEADED=1 node tools/frame-lag.mjs ...     a real window on the real display
 *   ATTACH=9345 node tools/frame-lag.mjs ...  a browser already running with that debugging
 *                                             port, such as another computer's over ssh -L
 *
 * `runs` is JSON: [{"map":"Race vibes","blur":"medium","w":3840,"h":2160,"dpr":2}, ...].
 * Big sizes stand in for a weak graphics chip. Add "plain":true to draw every frame
 * at once, as before 1.8.2, and "arm":true to call the arming hook half way.
 *
 * Every frame is stamped with its number in coloured squares, and the browser's own
 * capture of the page says when each number was shown. That time is when the page was
 * put together, so for an overloaded chip "done" is the one to read: when it finished
 * the frame (to the nearest ms, by its fence). Both count from the stick reading the
 * frame shows. Needs the real graphics chip, hence no software rendering here, and the
 * debug handle, hence the dev server. One load proves nothing: where a browser
 * starts out differs from load to load, so repeat runs, in mixed order.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

const PAGE = process.argv[2] ?? 'http://localhost:5180/web';
const RUNS = JSON.parse(process.argv[3] ?? 'null') ?? [
  { w: 1920, h: 1080, plain: true }, { w: 1920, h: 1080 },
  { w: 3840, h: 2160, dpr: 1.4, plain: true }, { w: 3840, h: 2160, dpr: 1.4 },
  { w: 3840, h: 2160, dpr: 2, plain: true }, { w: 3840, h: 2160, dpr: 2 },
];
const SECONDS = 4;
const PORT = Number(process.env.ATTACH) || 9722 + Math.floor(Math.random() * 400);
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = mkdtempSync(join(tmpdir(), 'fpvsim-lag-'));
const chrome = process.env.ATTACH ? null : spawn(CHROME, [
  ...(process.env.HEADED ? ['--window-size=1300,860', '--disable-backgrounding-occluded-windows'] : ['--headless=new', '--use-angle=metal']),
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--mute-audio', '--force-color-profile=srgb', 'about:blank',
], { stdio: 'ignore' });
const done = (code) => {
  try { chrome?.kill('SIGKILL'); } catch { /* gone */ }
  setTimeout(() => {
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
    process.exit(code);
  }, 300);
};

/** Just enough PNG: 8 bit RGB or RGBA, not interlaced, which is what the capture sends. */
function png(buf) {
  let w = 0, h = 0, bpp = 3;
  const idat = [];
  for (let p = 8; p < buf.length;) {
    const n = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const d = buf.subarray(p + 8, p + 8 + n);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); bpp = d[9] === 6 ? 4 : 3; }
    if (type === 'IDAT') idat.push(d);
    p += 12 + n;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const row = w * bpp;
  const out = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const a = x >= bpp ? out[y * row + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * row + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * row + x - bpp] : 0;
      let guess = 0;
      if (filter === 1) guess = a;
      else if (filter === 2) guess = b;
      else if (filter === 3) guess = (a + b) >> 1;
      else if (filter === 4) {
        const e = a + b - c;
        const [pa, pb, pc] = [Math.abs(e - a), Math.abs(e - b), Math.abs(e - c)];
        guess = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * row + x] = raw[y * (row + 1) + 1 + x] + guess;
    }
  }
  return (fx, fy) => { const i = Math.floor(fy * h) * row + Math.floor(fx * w) * bpp; return [...out.subarray(i, i + 3)]; };
}

/** Runs in the page. Stamps and times every frame the sim draws. */
function instrument({ plain, arm }) {
  const { poller, scene, flight } = globalThis.__fpvsim;
  const gl = scene.renderer.gl;
  const L = (globalThis.__lag = { on: false, drawn: 0, done: [], stamp: {} });
  scene.setPseudoFullscreen(true);
  if (plain) {
    scene.frame = () => scene.render();
    scene.betweenFrames = () => {};
  }
  // The tick's clock has its own zero; the smallest gap seen is the offset.
  let offset = Infinity;
  let fired = 0;
  const out = [];
  const poll = poller.poll.bind(poller);
  poller.poll = (t) => {
    const now = performance.now();
    offset = Math.min(offset, now - t);
    fired = t;
    while (out.length && gl.getSyncParameter(out[0].fence, gl.SYNC_STATUS) === gl.SIGNALED) {
      const f = out.shift();
      gl.deleteSync(f.fence);
      if (L.on) L.done.push(now - f.stick);
    }
    return poll(t);
  };
  // Up in the air and moving, so there is something to draw and to blur.
  const { x, z } = flight.sim.pos;
  const began = performance.now();
  const draw = scene.renderer.render.bind(scene.renderer);
  let no = 0;
  scene.renderer.render = (sim) => {
    sim.pos.x = x + 15 * Math.sin((performance.now() - began) / 2000);
    sim.pos.z = z - 25;
    sim.vel.x = 20;
    const stick = fired + offset;
    draw(sim);
    no = (no + 1) % 4096;
    L.stamp[no] = performance.timeOrigin + stick;
    const [W, H] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    gl.enable(gl.SCISSOR_TEST);
    for (let k = 0; k < 2; k++) {
      const v = (no >> (6 * k)) & 63;
      gl.scissor(W * (0.4 + 0.1 * k), H * 0.45, W * 0.1, H * 0.1);
      gl.clearColor((v & 3) / 3, ((v >> 2) & 3) / 3, ((v >> 4) & 3) / 3, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0.68, 0.78, 0.86, 1);
    out.push({ fence: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), stick });
    gl.flush();
    if (L.on) L.drawn++;
  };
  if (arm) globalThis.__arm = () => flight.onArmed();
}

let ws;
let nextId = 1;
const pending = new Map();
let shown = [];
const send = (method, params = {}, sessionId) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
};
const at = (list, p) => { const a = [...list].sort((x, y) => x - y); return a.length ? `${a[Math.min(a.length - 1, Math.floor(p * a.length))].toFixed(0)}` : '-'; };

try {
  let wsUrl;
  for (let i = 0; i < 100 && !wsUrl; i++) {
    try { wsUrl = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl; } catch { await sleep(100); }
  }
  ws = new WebSocket(wsUrl);
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.method === 'Page.screencastFrame') {
      shown.push({ t: m.params.metadata.timestamp * 1000, png: m.params.data });
      // The last ones can arrive after their tab has been closed.
      send('Page.screencastFrameAck', { sessionId: m.params.sessionId }, m.sessionId).catch(() => {});
    }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
  };

  for (const run of RUNS) {
    const { map = 'Race vibes', blur = 'medium', w = 1920, h = 1080, dpr = 1, plain = false, arm = false } = run;
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'page error');
      return r.result.value;
    };
    await send('Page.enable', {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: false }, sessionId);
    const scene = JSON.stringify({ version: 1, fovDeg: 75, tiltDeg: 25, trackName: map, resetMode: 'inPlace', blur });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('fpvsim.scene.v1', ${JSON.stringify(scene)}); } catch {}` }, sessionId);
    await send('Page.navigate', { url: PAGE }, sessionId);
    for (let i = 0; i < 80; i++) {
      await sleep(500);
      if (await evaluate(`document.readyState === 'complete' && !!globalThis.__fpvsim && !__fpvsim.scene.building`)) break;
    }
    await sleep(2000);
    await evaluate(`(${instrument})(${JSON.stringify({ plain, arm })})`);
    await sleep(1500);
    shown = [];
    await send('Page.startScreencast', { format: 'png', maxWidth: 320, maxHeight: 180, everyNthFrame: 1 }, sessionId);
    await evaluate('__lag.on = true');
    await sleep((SECONDS * 1000) / 2);
    const armedAt = Date.now();
    if (arm) await evaluate('__arm()');
    await sleep((SECONDS * 1000) / 2);
    await evaluate('__lag.on = false');
    await send('Page.stopScreencast', {}, sessionId);
    const { drawn, done: finished, stamp } = await evaluate('__lag');
    const lag = [];
    let unreadable = 0;
    for (const s of shown) {
      const pixel = png(Buffer.from(s.png, 'base64'));
      let no = 0;
      for (let k = 0; k < 2; k++) pixel(0.45 + 0.1 * k, 0.5).forEach((v, j) => { no |= Math.round(v / 85) << (6 * k + 2 * j); });
      if (stamp[no]) lag.push({ t: s.t, ms: s.t - stamp[no] });
      else unreadable++;
    }
    const late = lag.filter((l) => l.t > armedAt + 300).map((l) => l.ms);
    const early = lag.filter((l) => l.t < armedAt).map((l) => l.ms);
    console.log(`${map}, blur ${blur}, ${w}x${h}@${dpr}${plain ? ', plain' : ''}: ${(drawn / SECONDS).toFixed(0)} frames/s; done ${at(finished, 0.5)} ms (p95 ${at(finished, 0.95)}); ` +
      `shown ${at(early, 0.5)} ms${arm ? `, after arming ${at(late, 0.5)} ms` : ` (p95 ${at(early, 0.95)})`}${unreadable ? `; ${unreadable} unreadable` : ''}`);
    await send('Target.closeTarget', { targetId });
  }
  done(0);
} catch (e) {
  console.error(e);
  done(1);
}
