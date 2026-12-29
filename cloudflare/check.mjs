/**
 * End-to-end check of the Cloudflare copy, on this machine: Cloudflare's own
 * runtime with a throwaway database, serving ../dist-cloudflare (build first).
 *
 *   npm run check
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newLink } from './stats-link.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'fpvsim-cf-'));
const port = await new Promise((ok) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port: p } = s.address();
    s.close(() => ok(p));
  });
});
const base = `http://127.0.0.1:${port}`;
let failed = 0;
const check = (name, good, detail = '') => {
  if (!good) failed++;
  console.log(`  ${good ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` — ${detail}` : ''}`);
};

const { secrets, link } = newLink(base);
const token = new URL(link).hash.slice('#setup='.length);
const stats = base + secrets.STATS_PATH;
const salt = randomBytes(32).toString('hex');
const envFile = join(tmp, 'secrets.env');
writeFileSync(envFile, Object.entries({ ...secrets, VISITOR_SALT: salt, SESSION_KEY: randomBytes(32).toString('hex') }).map(([k, v]) => `${k}="${v}"`).join('\n'));
const state = ['--local', '--persist-to', join(tmp, 'state')];
const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' };
const sql = (command) =>
  JSON.parse(execFileSync('wrangler', ['d1', 'execute', 'fpvsim', ...state, '--json', '--command', command], { cwd: here, env, stdio: ['ignore', 'pipe', 'ignore'] }).toString())[0].results;
execFileSync('wrangler', ['d1', 'migrations', 'apply', 'fpvsim', ...state], { cwd: here, env, stdio: 'ignore' });

let log = '';
const server = spawn('wrangler', ['dev', ...state, '--port', String(port), '--ip', '127.0.0.1', '--env-file', envFile], { cwd: here, env, detached: true });
for (const s of [server.stdout, server.stderr]) s.on('data', (d) => (log += d));
const stop = () => {
  try {
    process.kill(-server.pid);
  } catch {
    /* already gone */
  }
};

const BROWSER = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const post = (path, body, headers = {}) =>
  fetch(path.startsWith('http') ? path : base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': BROWSER, 'Sec-Fetch-Site': 'same-origin', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const settle = () => new Promise((ok) => setTimeout(ok, 400));

try {
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/robots.txt`).then((r) => r.ok, () => false)) break;
    if (i > 120) throw new Error(`the local server did not start:\n${log}`);
    await new Promise((ok) => setTimeout(ok, 250));
  }

  console.log('\nthe files');
  for (const [path, word] of [['/', 'An FPV trainer you can fly anywhere'], ['/web', 'id="tab-fly"'], ['/rc', 'NacoSim for your radio']]) {
    const r = await fetch(base + path);
    const html = await r.text();
    check(`${path} is served and isolated`, r.status === 200 && html.includes(word) && r.headers.get('cross-origin-opener-policy') === 'same-origin' && r.headers.get('cross-origin-embedder-policy') === 'require-corp');
    check(`${path} is always checked for a new release`, r.headers.get('cache-control') === 'no-cache', r.headers.get('cache-control'));
    check(`${path} counts visits`, html.includes('<script src="/visit.js"'));
  }
  const web = await (await fetch(`${base}/web`)).text();
  const js = /src="(\/assets\/[^"]+\.js)"/.exec(web)[1];
  const asset = await fetch(base + js);
  check('the sim is kept by the browser, and isolated', (asset.headers.get('cache-control') ?? '').includes('immutable') && asset.headers.get('cross-origin-embedder-policy') === 'require-corp', asset.headers.get('cache-control'));
  check('a wrong address is a 404', (await fetch(`${base}/no-such-page`)).status === 404);

  console.log('\nthe video, in pieces');
  const movie = readFileSync(join(here, '../dist-cloudflare/nacosim/demo.mp4'));
  const piece = async (range) => {
    const r = await fetch(`${base}/nacosim/demo.mp4`, { headers: range ? { Range: range } : {} });
    return [r.status, r.headers.get('content-range'), Buffer.from(await r.arrayBuffer()), r.headers];
  };
  let [st, cr, buf, h] = await piece('bytes=0-1');
  check("Safari's first question gets two bytes", st === 206 && cr === `bytes 0-1/${movie.length}` && buf.equals(movie.subarray(0, 2)) && h.get('content-type') === 'video/mp4', `${st} ${cr}`);
  check('a piece is isolated too, or the page may not use it', h.get('cross-origin-embedder-policy') === 'require-corp');
  [st, cr, buf] = await piece('bytes=5000000-');
  check('from the middle to the end', st === 206 && buf.equals(movie.subarray(5_000_000)), `${st} ${cr}`);
  [st, cr, buf] = await piece('bytes=-50');
  check('the last 50 bytes', st === 206 && buf.equals(movie.subarray(-50)), `${st} ${cr}`);
  [st, cr] = await piece(`bytes=${movie.length + 5}-`);
  check('past the end is a 416 with the size', st === 416 && cr === `bytes */${movie.length}`, `${st} ${cr}`);
  [st, , buf] = await piece('');
  check('no range is the whole file', st === 200 && buf.equals(movie), st);

  console.log('\nvisits and downloads');
  check('a page reports a visit', (await post('/api/visit', { page: 'rc' })).status === 204);
  const zip = /href="(\/downloads\/NacoSim-[^"]+\.zip)"/.exec(await (await fetch(`${base}/rc`)).text())[1];
  const got = await fetch(base + zip, { headers: { 'User-Agent': BROWSER } });
  check('the radio package downloads', got.status === 200 && createHash('sha256').update(Buffer.from(await got.arrayBuffer())).digest('hex') === createHash('sha256').update(readFileSync(join(here, '../dist-cloudflare', zip))).digest('hex'));
  await post('/api/visit', { page: 'home' }, { 'User-Agent': 'curl/8.4.0' });
  check('an unknown page is refused', (await post('/api/visit', { page: '<script>' })).status === 400);
  check('another site is refused', (await post('/api/visit', { page: 'rc' }, { 'Sec-Fetch-Site': 'cross-site' })).status === 403);
  await fetch(base + zip, { method: 'HEAD', headers: { 'User-Agent': BROWSER } });
  await (await fetch(`${base}/downloads/NacoSim-9.9.9.zip`, { headers: { 'User-Agent': BROWSER } })).text();
  await settle();
  const events = sql('SELECT * FROM events ORDER BY id');
  check('exactly those three were counted', events.map((e) => `${e.kind}:${e.name.replace(/-\d.*/, '')}:${e.bot}`).join() === 'page:rc:0,download:NacoSim:0,page:home:1', events.map((e) => `${e.kind}:${e.name}:${e.bot}`).join(' '));
  check('the download carries its version', zip.includes(events[1].ver) && /^\d+\.\d+\.\d+$/.test(events[1].ver), events[1].ver);
  const expected = createHmac('sha256', Buffer.from(salt, 'hex')).update('127.0.0.1').digest('hex').slice(0, 12);
  check('a visitor is the same keyed hash the box makes, and not an address', events.every((e) => e.v === expected) && !JSON.stringify(events).includes('127.0.0.1'), events[0].v);

  console.log('\nsession reports');
  const report = (over = {}) => ({
    v: 1, sessionId: 's-1', pilotId: 'pilot-one', name: '<script>alert(1)</script>', build: 'b1', version: '1.8.1', secure: true, isolated: true, crashes: 2,
    maps: [{ name: 'Long range', armedS: 61, loads: 1, crashes: 2, races: 1, laps: 3, bestLap: 30.5, bestThree: 95 }],
    tune: { rates: { type: 'betaflight', rcRate: [100, 101, 102], rate: [70, 71, 72], expo: [0, 1, 2] }, pids: { roll: { p: 45, i: 80, d: 30, f: 120 }, gyroLowpassHz: 250 } }, ...over,
  });
  check('a report is taken', (await post('/api/session', report())).status === 204);
  await post('/api/session', report({ crashes: 5, maps: [{ name: 'Long range', armedS: 122, loads: 1, crashes: 5, races: 2, laps: 6, bestLap: 29.25, bestThree: null }] }));
  await post('/api/session', report({ sessionId: 's-2', name: '', maps: [{ name: 'Long range', armedS: 10, loads: 1, crashes: 0, races: 0, laps: 0, bestLap: null, bestThree: null }, { name: 'Circle', armedS: 'x', loads: -4, crashes: 1e99, bestLap: 'fast' }, 7], crashes: 1 }));
  await post('/api/session', report({ sessionId: 's-3', pilotId: 'pilot-two', name: 'Zoë', maps: 'nope', tune: 'nope', isolated: false }));
  const rows = sql('SELECT session_id, armed_s, crashes FROM sessions ORDER BY 1');
  check('a session is one row, and its newest report', rows.length === 3 && rows[0].armed_s === 122 && rows[0].crashes === 5, JSON.stringify(rows));
  check('nonsense numbers are not added up', rows[1].armed_s === 10);
  check('not JSON is a 400', (await post('/api/session', 'x')).status === 400);
  check('a list is a 400', (await post('/api/session', [1])).status === 400);
  check('the wrong type is a 415', (await post('/api/session', '{}', { 'Content-Type': 'text/plain' })).status === 415);
  check('too large is a 413', (await post('/api/session', report({ name: 'x'.repeat(70_000) }))).status === 413);
  check('reading it is a 405', (await fetch(`${base}/api/session`)).status === 405);

  console.log('\nthe password');
  const derive = (password, s) => pbkdf2Sync(password, Buffer.from(s, 'hex'), 600_000, 32, 'sha256').toString('hex');
  const open = (cookie = '') => fetch(stats, { headers: cookie ? { Cookie: cookie } : {} });
  let r = await open();
  let html = await r.text();
  check('before a password: nothing to see, and hidden from search engines', html.includes('No password yet') && !html.includes('who is flying') && (r.headers.get('x-robots-tag') ?? '').includes('noindex'));
  check('no script is added to it on the way', (r.headers.get('cache-control') ?? '').includes('no-transform'));
  const plain = await fetch(stats, { headers: { 'CF-Visitor': '{"scheme":"http"}' }, redirect: 'manual' });
  // The local server rewrites the address in a redirect, so where it leads is only
  // to be seen on the live site.
  check('on plain http it sends you on, and shows nothing', plain.status === 308 && (await plain.text()) === '', plain.status);
  check('nothing on the site names the path', ![web, await (await fetch(base)).text(), await (await fetch(`${base}/robots.txt`)).text(), await (await fetch(`${base}/sitemap.xml`)).text()].some((t) => t.includes(secrets.STATS_PATH)));
  check('the raw data needs a sign-in', (await fetch(`${stats}/sessions.jsonl`)).status === 404 && (await fetch(`${stats}/events.jsonl`)).status === 404);
  const s1 = randomBytes(16).toString('hex');
  check('a wrong setup link is refused', (await post(`${stats}/setup`, { token: 'guess', salt: s1, key: derive('mine now', s1) })).status === 403);
  r = await post(`${stats}/setup`, { token, salt: s1, key: derive('a long password', s1) });
  const setCookie = r.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0];
  check('the link sets the password and signs in', r.status === 204 && /Secure/.test(setCookie) && /HttpOnly/.test(setCookie) && /SameSite=Lax/.test(setCookie));
  check('the link works once', (await post(`${stats}/setup`, { token, salt: s1, key: derive('mine now', s1) })).status === 403);
  check('the password is not in the database', !JSON.stringify(sql('SELECT * FROM settings')).includes(derive('a long password', s1)));
  check('a wrong password is refused', (await post(`${stats}/login`, { key: derive('a long passwore', s1) })).status === 403);
  check('the right one signs in', (await post(`${stats}/login`, { key: derive('a long password', s1) })).status === 204);
  const [exp, mark] = cookie.split('=')[1].split('.');
  check('a forged or stretched cookie does not', !(await (await open(`${cookie.split('=')[0]}=${Number(exp) + 9}.${mark}`)).text()).includes('who is flying'));
  let last = 0;
  for (let i = 0; i < 12 && last !== 429; i++) last = (await post(`${stats}/login`, { key: '0'.repeat(64) })).status;
  check('guessing is slowed down', last === 429, last);

  console.log('\nthe stats page');
  r = await open(cookie);
  html = await r.text();
  check('it opens when signed in', html.includes('who is flying') && html.includes('2 pilot(s), 3 session(s), 2 m 12 s armed in total'), /totals>([^<]*)/.exec(html)?.[1]);
  check('a script in a name is shown, not run', html.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && !html.includes('<script>alert(1)'));
  check('and could not run anyway', /script-src 'nonce-[^']+'/.test(r.headers.get('content-security-policy') ?? ''));
  check('maps are added up over sessions', html.includes('<th>Long range</th><td>2 m 12 s</td><td>2 loads</td><td>5 crashes</td><td>2 races, 6 laps</td><td>best 29.25 s</td>'));
  check('rates and PIDs are shown', html.includes('<th>roll</th><td>100</td><td>70</td><td>0</td>') && html.includes('<th>roll</th><td>45</td><td>80</td><td>30</td><td>120</td>'));
  check('a page without isolation is pointed out', html.includes('timer fallback'));
  check('downloads and visits are there', html.includes('1 download(s) by 1 unique visitor(s)') && html.includes('1 (100%)') && html.includes('1 request(s) from bots left out'));
  const raw = (await (await fetch(`${stats}/sessions.jsonl`, { headers: { Cookie: cookie } })).text()).trim().split('\n').map((l) => JSON.parse(l));
  check('the raw sessions come out as the box writes them', raw.length === 3 && raw[0].report.pilotId === 'pilot-one' && Boolean(raw[0].receivedAt));
  const rawEvents = (await (await fetch(`${stats}/events.jsonl`, { headers: { Cookie: cookie } })).text()).trim().split('\n').map((l) => JSON.parse(l));
  check('and the raw visits', rawEvents.length === 3 && rawEvents[2].bot === true && Object.keys(rawEvents[0]).join() === 't,kind,name,ver,v,cc,bot');

  console.log('\nevery page and link (tools/rc-check.mjs)');
  try {
    const out = execFileSync('node', [join(here, '../tools/rc-check.mjs'), base]).toString();
    check('the site check passes', out.includes('rc check passed'), `${out.match(/PASS/g).length} checks`);
  } catch (e) {
    check('the site check passes', false, e.stdout?.toString().split('\n').filter((l) => l.includes('FAIL')).join('\n'));
  }
} finally {
  stop();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed === 0 ? '\ncloudflare check passed' : `\n${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
