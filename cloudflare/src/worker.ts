/**
 * The part of the site that is not a file: what tools/serve.py does on the box,
 * for the copy on Cloudflare.
 *
 *   POST /api/session      a session summary from the sim
 *   POST /api/visit        a page saying it was opened (see visit.js)
 *   GET  /downloads/*.zip  the file, counted
 *   GET  /nacosim/demo.mp4 the video, in pieces when asked
 *   STATS_PATH             the stats page, behind a password (stats.ts, auth.ts)
 *
 * The pages and the sim never come through here, so nothing in this file, and no
 * daily limit, can stop somebody flying.
 */
import { address, hmac, unhex, type Context, type Env } from './env.ts';
import { readObject, text } from './http.ts';
import { cleanReport } from './report.ts';
import { statsPage } from './auth.ts';

const MAX_BODY = 64 * 1024;
const PAGES = new Set(['home', 'web', 'rc']);
/** The same words serve.py looks for, so the two counts mean the same thing. */
const BOT_UA =
  /bot|crawl|spider|slurp|curl|wget|python|httpclient|go-http|java\/|headless|preview|facebookexternalhit|monitor|uptime|node|undici|axios|okhttp|libwww|scrapy|postman|insomnia/i;

const empty = (): Response => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

export default {
  async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === '/api/session') return session(request, env);
    if (path === '/api/visit') return visit(request, env, ctx);
    if (path.startsWith('/downloads/')) return download(request, env, ctx, path);
    if (path === '/nacosim/demo.mp4') return video(request, env);
    if (env.STATS_PATH && (path === env.STATS_PATH || path.startsWith(`${env.STATS_PATH}/`))) {
      return statsPage(request, env, path.slice(env.STATS_PATH.length));
    }
    return text(404, 'not found');
  },
};

async function session(request: Request, env: Env): Promise<Response> {
  if (!(await env.API_LIMIT.limit({ key: address(request) })).success) return text(429, 'slow down');
  const body = await readObject(request, MAX_BODY);
  if (body instanceof Response) return body;
  const r = cleanReport(body);
  // The newest report for a session wins; one that arrives late changes nothing.
  await env.DB.prepare(
    `INSERT INTO sessions (session_id, pilot_id, received_at, name, build, version, armed_s, crashes, secure, isolated, maps, report)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
     ON CONFLICT (session_id) DO UPDATE SET
       pilot_id = excluded.pilot_id, received_at = excluded.received_at, name = excluded.name, build = excluded.build,
       version = excluded.version, armed_s = excluded.armed_s, crashes = excluded.crashes, secure = excluded.secure,
       isolated = excluded.isolated, maps = excluded.maps, report = excluded.report
     WHERE excluded.received_at >= sessions.received_at`,
  )
    .bind(r.sessionId, r.pilotId, new Date().toISOString(), r.name, r.build, r.version, r.armedS, r.crashes, r.secure, r.isolated, JSON.stringify(r.maps), JSON.stringify(body))
    .run();
  return empty();
}

async function visit(request: Request, env: Env, ctx: Context): Promise<Response> {
  if (!(await env.API_LIMIT.limit({ key: address(request) })).success) return text(429, 'slow down');
  const body = await readObject(request, 1024);
  if (body instanceof Response) return body;
  if (typeof body.page !== 'string' || !PAGES.has(body.page)) return text(400, 'unknown page');
  ctx.waitUntil(count(request, env, 'page', body.page, ''));
  return empty();
}

async function download(request: Request, env: Env, ctx: Context, path: string): Promise<Response> {
  const file = await env.ASSETS.fetch(request);
  if (request.method === 'GET' && file.status === 200 && path.endsWith('.zip')) {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const version = /^NacoSim-(\d+\.\d+\.\d+)\.zip$/.exec(name)?.[1] ?? (name.includes('latest') ? 'latest' : '');
    ctx.waitUntil(count(request, env, 'download', name, version));
  }
  return file;
}

/** Counting must never be the reason a page or a download fails, so it reports
 *  its own trouble and nothing waits for it. */
async function count(request: Request, env: Env, kind: string, name: string, version: string): Promise<void> {
  try {
    const ip = address(request);
    if (!ip || !env.VISITOR_SALT) return;
    const country = (request.headers.get('CF-IPCountry') ?? '').trim().toUpperCase();
    const agent = request.headers.get('User-Agent') ?? '';
    await env.DB.prepare('INSERT INTO events (t, kind, name, ver, v, cc, bot) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
      .bind(
        `${new Date().toISOString().slice(0, 19)}+00:00`,
        kind,
        name,
        version,
        (await hmac(unhex(env.VISITOR_SALT), ip)).slice(0, 12),
        /^[A-Z0-9]{2}$/.test(country) ? country : '',
        !agent || BOT_UA.test(agent) ? 1 : 0,
      )
      .run();
  } catch (e) {
    console.error('could not record event:', e);
  }
}

/**
 * Safari and iPhones ask for a video in pieces and will not play one from a
 * server that answers with the whole file, which is what Cloudflare's file
 * hosting does. So the pieces are cut here.
 */
async function video(request: Request, env: Env): Promise<Response> {
  const range = /^bytes=(\d*)-(\d*)$/.exec((request.headers.get('Range') ?? '').trim());
  if (request.method !== 'GET' || !range || (range[1] === '' && range[2] === '')) {
    const whole = await env.ASSETS.fetch(request);
    const headers = new Headers(whole.headers);
    headers.set('Accept-Ranges', 'bytes');
    return new Response(whole.body, { status: whole.status, headers });
  }
  const file = await env.ASSETS.fetch(new Request(request.url));
  const headers = new Headers(file.headers);
  headers.set('Accept-Ranges', 'bytes');
  const wanted = request.headers.get('If-Range');
  if (file.status !== 200 || (wanted !== null && wanted !== file.headers.get('ETag'))) {
    return new Response(file.body, { status: file.status, headers });
  }
  const bytes = await file.arrayBuffer();
  const size = bytes.byteLength;
  const start = range[1] === '' ? Math.max(0, size - Number(range[2])) : Number(range[1]);
  const end = range[1] === '' || range[2] === '' ? size - 1 : Math.min(size - 1, Number(range[2]));
  headers.delete('Content-Length');
  if (start >= size || end < start) {
    headers.set('Content-Range', `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  return new Response(bytes.slice(start, end + 1), { status: 206, headers });
}
