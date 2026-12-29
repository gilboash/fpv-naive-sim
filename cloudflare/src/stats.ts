/**
 * The stats page: tools/admin.py for the database. Same numbers, same layout.
 *
 * The adding up is done in SQL, because the free plan gives a Worker 10 ms per
 * request and time spent in the database is not counted against it.
 *
 * Every value is escaped: pilots type their own names, and this page is where a
 * script tag in one would run.
 */
import type { Database } from './env.ts';

const PILOTS_SHOWN = 200;

const E = (v: unknown): string =>
  String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' })[c]!);

export function hms(seconds: number): string {
  const s = Math.round(seconds);
  const two = (n: number): string => String(n).padStart(2, '0');
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} m ${two(s % 60)} s`;
  return `${Math.floor(s / 3600)} h ${two(Math.floor((s % 3600) / 60))} m`;
}
const secs = (v: number | null): string => (v === null ? '—' : `${v.toFixed(2)} s`);
const when = (t: string | null): string => E((t ?? '').slice(0, 19).replace('T', ' '));

function table(head: string[], rows: unknown[][], none = 'nothing yet'): string {
  if (rows.length === 0) return `<table><tr><td class=dim>${none}</td></tr></table>`;
  return `<table><tr>${head.map((h) => `<th>${E(h)}</th>`).join('')}</tr>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${E(c)}</td>`).join('')}</tr>`)
    .join('')}</table>`;
}

/** Rates, PIDs and filters, from whatever shape arrived: a missing key is a dash. */
export function tuneHtml(raw: string | null): string {
  const none = '<p class=dim>no tune reported</p>';
  let tune: unknown;
  try {
    tune = JSON.parse(raw ?? 'null');
  } catch {
    return none;
  }
  const obj = (v: unknown): Record<string, unknown> | null =>
    typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  const cell = (v: unknown): string => (typeof v === 'number' || typeof v === 'string' ? E(String(v).slice(0, 20)) : '—');
  const t = obj(tune);
  if (!t) return none;
  const axes = ['roll', 'pitch', 'yaw'];
  let out = '';
  const rates = obj(t.rates);
  if (rates) {
    out += `<h4>Rates <span class=dim>(${cell(rates.type ?? '?')})</span></h4><table><tr><th></th><th>RC rate</th><th>Rate</th><th>Expo</th></tr>${axes
      .map((a, i) => `<tr><th>${a}</th>${['rcRate', 'rate', 'expo'].map((f) => `<td>${cell(Array.isArray(rates[f]) ? (rates[f] as unknown[])[i] : null)}</td>`).join('')}</tr>`)
      .join('')}</table>`;
  }
  const pids = obj(t.pids);
  if (pids) {
    const rows = axes
      .map((a) => [a, obj(pids[a])] as const)
      .filter(([, p]) => p)
      .map(([a, p]) => `<tr><th>${a}</th>${['p', 'i', 'd', 'f'].map((k) => `<td>${cell(p![k])}</td>`).join('')}</tr>`);
    if (rows.length > 0) out += `<h4>PIDs</h4><table><tr><th></th><th>P</th><th>I</th><th>D</th><th>FF</th></tr>${rows.join('')}</table>`;
    const filters = ([['gyro lpf', pids.gyroLowpassHz], ['D lpf', pids.dtermLowpassHz], ['iterm relax', pids.itermRelaxHz]] as const).filter(([, v]) => v !== null && v !== undefined);
    out += `<h4>Filters</h4><table>${filters.map(([k, v]) => `<tr><th>${k}</th><td>${cell(v)} Hz</td></tr>`).join('')}</table>`;
  }
  return out || none;
}

type Row = Record<string, string | number | null>;
const n = (r: Row | undefined, k: string): number => Number(r?.[k] ?? 0);

async function eventsHtml(db: Database): Promise<string> {
  const q = (sql: string) => db.prepare(sql);
  const [all, files, pages, funnel, days, countries] = (
    await db.batch<Row>([
      q(`SELECT count(*) total, coalesce(sum(bot), 0) bots, min(t) first, max(t) last,
           count(CASE WHEN bot = 0 AND kind = 'download' THEN 1 END) downloads,
           count(DISTINCT CASE WHEN bot = 0 AND kind = 'download' THEN v END) downloaders,
           count(DISTINCT CASE WHEN bot = 0 AND kind = 'page' THEN v END) visitors FROM events`),
      q(`SELECT name, count(*) c, count(DISTINCT v) u FROM events WHERE bot = 0 AND kind = 'download' GROUP BY name ORDER BY name DESC`),
      q(`SELECT name, count(*) c, count(DISTINCT v) u FROM events WHERE bot = 0 AND kind = 'page' GROUP BY name`),
      q(`WITH rc AS (SELECT DISTINCT v FROM events WHERE bot = 0 AND kind = 'page' AND name = 'rc'),
              dl AS (SELECT DISTINCT v FROM events WHERE bot = 0 AND kind = 'download')
         SELECT (SELECT count(*) FROM rc) rc, (SELECT count(*) FROM dl WHERE v IN rc) both, (SELECT count(*) FROM dl WHERE v NOT IN rc) direct`),
      q(`SELECT substr(t, 1, 10) d, count(CASE WHEN kind = 'download' THEN 1 END) dl, count(DISTINCT CASE WHEN kind = 'download' THEN v END) du,
           count(CASE WHEN name = 'home' THEN 1 END) home, count(CASE WHEN name = 'web' THEN 1 END) web, count(CASE WHEN name = 'rc' THEN 1 END) rc
         FROM events WHERE bot = 0 GROUP BY d ORDER BY d DESC LIMIT 14`),
      q(`SELECT CASE cc WHEN '' THEN '?' ELSE cc END c, count(CASE WHEN kind = 'download' THEN 1 END) dl,
           count(DISTINCT CASE WHEN kind = 'download' THEN v END) du, count(DISTINCT v) u
         FROM events WHERE bot = 0 GROUP BY c ORDER BY du DESC, u DESC, c LIMIT 10`),
    ])
  ).map((r) => r.results);
  const title = '<div class=pilot><div class=head><h2>Radio package and site visits</h2>';
  const a = all![0];
  if (n(a, 'total') === 0) return `${title}</div><p class=dim>Nothing counted yet.</p></div>`;
  const f = funnel![0];
  const share = n(f, 'rc') ? `${Math.round((100 * n(f, 'both')) / n(f, 'rc'))}%` : '—';
  return `${title}<span class=dim>${n(a, 'downloads')} download(s) by ${n(a, 'downloaders')} unique visitor(s) · ${n(a, 'visitors')} unique visitor(s) of the pages · ${n(a, 'bots')} request(s) from bots left out</span></div>
<p class=dim>first ${when(a!.first as string)} · last ${when(a!.last as string)} · a visitor is a one-way hash of the address, so repeat visits count once and the address is not stored</p>
<div class=cols>
<div><h4>Downloads by file</h4>${table(['file', 'downloads', 'unique'], files!.map((r) => [r.name, r.c, r.u]), 'no downloads yet')}</div>
<div><h4>Page visits</h4>${table(['page', 'visits', 'unique'], ['home', 'web', 'rc'].map((name) => {
    const r = pages!.find((p) => p.name === name);
    return [name === 'home' ? '/ front page' : `/${name}`, n(r, 'c'), n(r, 'u')];
  }))}</div>
<div><h4>Radio page to download</h4>${table(['', ''], [
    ['opened /rc', n(f, 'rc')],
    ['of those, downloaded', `${n(f, 'both')} (${share})`],
    ['downloaded without opening /rc', n(f, 'direct')],
  ])}</div>
</div><div class=cols>
<div><h4>Last 14 days</h4>${table(['day (UTC)', 'downloads', 'unique', '/ visits', '/web visits', '/rc visits'], days!.map((r) => [r.d, r.dl, r.du, r.home, r.web, r.rc]))}</div>
<div><h4>Countries</h4>${table(['country', 'downloads', 'unique downloaders', 'unique visitors'], countries!.map((r) => [r.c, r.dl, r.du, r.u]))}</div>
</div></div>`;
}

export async function statsHtml(db: Database, path: string): Promise<(nonce: string) => string> {
  const events = await eventsHtml(db);
  const shown = `(SELECT pilot_id FROM sessions GROUP BY pilot_id ORDER BY max(received_at) DESC, pilot_id LIMIT ${PILOTS_SHOWN})`;
  const [total, pilots, names, latest, maps] = (
    await db.batch<Row>([
      db.prepare('SELECT count(DISTINCT pilot_id) pilots, count(*) sessions, coalesce(sum(armed_s), 0) armed FROM sessions'),
      db.prepare(
        `SELECT pilot_id, count(*) sessions, min(received_at) first, max(received_at) last, sum(armed_s) armed, sum(crashes) crashes,
           min(secure) secure, min(isolated) isolated FROM sessions GROUP BY pilot_id ORDER BY last DESC, pilot_id LIMIT ${PILOTS_SHOWN}`,
      ),
      // With max(), SQLite takes the other columns from the row that has it.
      db.prepare(`SELECT pilot_id, name, max(received_at) last FROM sessions WHERE name <> '' AND pilot_id IN ${shown} GROUP BY pilot_id`),
      db.prepare(`SELECT pilot_id, build, version, report -> '$.tune' tune, max(received_at) last FROM sessions WHERE pilot_id IN ${shown} GROUP BY pilot_id`),
      db.prepare(
        `SELECT s.pilot_id, m.value ->> '$.name' name, sum(m.value ->> '$.armedS') armed, sum(m.value ->> '$.loads') loads,
           sum(m.value ->> '$.crashes') crashes, sum(m.value ->> '$.races') races, sum(m.value ->> '$.laps') laps,
           min(m.value ->> '$.bestLap') best, min(m.value ->> '$.bestThree') three
         FROM sessions s, json_each(s.maps) m WHERE s.pilot_id IN ${shown} GROUP BY 1, 2 ORDER BY armed DESC`,
      ),
    ])
  ).map((r) => r.results);

  const nameOf = new Map(names!.map((r) => [r.pilot_id, r.name]));
  const latestOf = new Map(latest!.map((r) => [r.pilot_id, r]));
  const mapsOf = new Map<unknown, Row[]>();
  for (const m of maps!) (mapsOf.get(m.pilot_id) ?? mapsOf.set(m.pilot_id, []).get(m.pilot_id)!).push(m);

  const blocks = pilots!.map((p) => {
    const l = latestOf.get(p.pilot_id);
    const rows = (mapsOf.get(p.pilot_id) ?? [])
      .map(
        (m) =>
          `<tr><th>${E(m.name)}</th><td>${hms(n(m, 'armed'))}</td><td>${n(m, 'loads')} loads</td><td>${n(m, 'crashes')} crashes</td><td>${
            n(m, 'races') ? `${n(m, 'races')} races, ${n(m, 'laps')} laps` : '—'
          }</td><td>best ${secs(m.best as number | null)}</td><td>3-lap ${secs(m.three as number | null)}</td></tr>`,
      )
      .join('');
    const flag = !p.secure
      ? '<span class=warn>insecure origin — cannot fly</span>'
      : !p.isolated
        ? '<span class=warn>not cross-origin isolated — timer fallback</span>'
        : '';
    return `<div class=pilot><div class=head><h2>${E(nameOf.get(p.pilot_id) ?? '(no name)')}</h2><code>${E(String(p.pilot_id).slice(0, 8))}</code>
<span class=dim>${n(p, 'sessions')} session(s) · ${hms(n(p, 'armed'))} armed · ${n(p, 'crashes')} crashes</span>${flag}</div>
<p class=dim>first seen ${when(p.first as string)} · last seen ${when(p.last as string)} · v${E(l?.version || '?')} build <code>${E(l?.build || '?')}</code></p>
<div class=cols><div><h4>Maps</h4><table>${rows || '<tr><td class=dim>nothing flown</td></tr>'}</table></div><div>${tuneHtml((l?.tune as string | null) ?? null)}</div></div></div>`;
  });

  const t = total![0];
  const more = n(t, 'pilots') > PILOTS_SHOWN ? ` · showing the ${PILOTS_SHOWN} seen most recently` : '';
  return (nonce) => `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>fpvsim — who is flying</title>
<style>
 body { font: 14px/1.5 ui-sans-serif, system-ui, sans-serif; background:#14171a; color:#dfe3e6; margin:0; padding:24px 28px; }
 h1 { font-size:20px; margin:0 0 4px; }
 h2 { font-size:16px; margin:0 0 2px; }
 h4 { font-size:12px; color:#8b959e; margin:14px 0 4px; }
 .dim { color:#8b959e; }
 .pilot { border:1px solid #2b3138; border-radius:8px; padding:14px 16px; margin:14px 0; background:#191d21; }
 .head { display:flex; gap:14px; align-items:baseline; flex-wrap:wrap; }
 .cols { display:flex; gap:34px; flex-wrap:wrap; align-items:flex-start; }
 .cols > div { max-width:100%; overflow-x:auto; }
 table { border-collapse:collapse; margin:0; }
 th, td { text-align:left; padding:2px 12px 2px 0; font-variant-numeric:tabular-nums; }
 th { color:#8b959e; font-weight:500; }
 code { color:#9fb4c7; }
 a { color:#7db7f0; }
 button { font:inherit; color:inherit; background:#191d21; border:1px solid #3a424b; border-radius:6px; padding:4px 10px; cursor:pointer; }
 .warn { color:#d8b24a; }
 .totals { color:#8b959e; margin:0 0 18px; }
 @media (max-width:600px) { body { padding:16px; } }
</style>
<div class=head><h1>fpvsim — who is flying</h1><button id="out">Sign out</button></div>
<p class=totals>${n(t, 'pilots')} pilot(s), ${n(t, 'sessions')} session(s), ${hms(n(t, 'armed'))} armed in total${more}</p>
${events}
${blocks.join('\n') || '<p class=dim>Nothing collected yet.</p>'}
<p class=dim>Raw data: <a href="${E(path)}/sessions.jsonl">sessions</a> · <a href="${E(path)}/events.jsonl">visits and downloads</a> · reload for the latest</p>
<script nonce="${nonce}">
document.getElementById('out').onclick = async () => { await fetch(${JSON.stringify(path)} + '/logout', { method: 'POST' }); location.reload(); };
</script>
</html>`;
}

/** The two files as the box keeps them, one JSON object per line, so a copy taken
 *  here can be read by tools/admin.py or put back on the box. */
function lines(headers: Record<string, string>, next: () => Promise<string | null>): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await next();
      if (chunk === null) controller.close();
      else controller.enqueue(encoder.encode(chunk));
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', ...headers } });
}

export function exportSessions(db: Database, headers: Record<string, string>): Response {
  let after = '';
  return lines(headers, async () => {
    const { results } = await db
      .prepare('SELECT session_id, received_at, report FROM sessions WHERE session_id > ?1 ORDER BY session_id LIMIT 200')
      .bind(after)
      .all<{ session_id: string; received_at: string; report: string }>();
    if (results.length === 0) return null;
    after = results.at(-1)!.session_id;
    return results.map((r) => `{"receivedAt":${JSON.stringify(r.received_at)},"report":${r.report}}\n`).join('');
  });
}

export function exportEvents(db: Database, headers: Record<string, string>): Response {
  let after = 0;
  return lines(headers, async () => {
    const { results } = await db
      .prepare('SELECT * FROM events WHERE id > ?1 ORDER BY id LIMIT 1000')
      .bind(after)
      .all<{ id: number; bot: number } & Row>();
    if (results.length === 0) return null;
    after = results.at(-1)!.id;
    return results.map(({ id: _id, bot, ...e }) => `${JSON.stringify({ ...e, bot: bot === 1 })}\n`).join('');
  });
}
