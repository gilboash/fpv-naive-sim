/**
 * The password in front of the stats page.
 *
 * The page is at a path nothing links to, but that is only to keep it out of the
 * way: the password is what protects it.
 *
 *   - The browser turns the password into a key (PBKDF2, 600,000 rounds) and
 *     sends the key; the database holds only a hash of that. The slow part is in
 *     the browser because the free plan allows a Worker 10 ms per request.
 *   - The password is chosen through a link that works once (stats-link.mjs), so
 *     nobody but its owner ever sees it. The token is after the '#', which
 *     browsers do not send, so it is in no server's log.
 *   - Signing in sets a signed cookie for 30 days. Changing the password ends
 *     every sign-in, because the old password's hash is part of the signing key.
 */
import { address, hmac, same, sha256, type Env } from './env.ts';
import { readObject } from './http.ts';
import { exportEvents, exportSessions, statsHtml } from './stats.ts';

const COOKIE = '__Host-fpvsim-stats';
const DAYS = 30;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX32 = /^[0-9a-f]{32}$/;

interface Password {
  salt: string;
  hash: string;
}

const SAFE: Record<string, string> = {
  // no-transform keeps Cloudflare from adding its analytics script to this page,
  // as it does to the others (a setting of the whole domain).
  'Cache-Control': 'no-store, no-transform',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};

const say = (status: number, body: string, headers: Record<string, string> = {}): Response =>
  new Response(status === 204 ? null : body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...SAFE, ...headers } });

function page(html: (nonce: string) => string): Response {
  const nonce = crypto.randomUUID();
  return new Response(html(nonce), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
      ...SAFE,
    },
  });
}

async function setting(env: Env, key: string): Promise<string | null> {
  return (await env.DB.prepare('SELECT value FROM settings WHERE key = ?1').bind(key).first<{ value: string }>())?.value ?? null;
}

async function password(env: Env): Promise<Password | null> {
  const raw = await setting(env, 'password');
  return raw === null ? null : (JSON.parse(raw) as Password);
}

const sign = (env: Env, pw: Password, expires: string): Promise<string> => hmac(`${env.SESSION_KEY}:${pw.hash}`, expires);

async function signedIn(request: Request, env: Env, pw: Password | null): Promise<boolean> {
  if (!pw) return false;
  const cookies = (request.headers.get('Cookie') ?? '').split(';').map((c) => c.trim());
  const value = cookies.find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '';
  const [expires = '', mark = ''] = value.split('.');
  if (!/^\d{10,}$/.test(expires) || Number(expires) < Date.now() / 1000) return false;
  return same(mark, await sign(env, pw, expires));
}

async function signIn(env: Env, pw: Password): Promise<Response> {
  const expires = String(Math.floor(Date.now() / 1000) + DAYS * 86400);
  return say(204, '', {
    'Set-Cookie': `${COOKIE}=${expires}.${await sign(env, pw, expires)}; Path=/; Max-Age=${DAYS * 86400}; Secure; HttpOnly; SameSite=Lax`,
  });
}

/** `rest` is what follows the stats page's own path. */
export async function statsPage(request: Request, env: Env, rest: string): Promise<Response> {
  // Without its key every cookie would be signed with the word "undefined".
  if (!env.SESSION_KEY) return say(404, 'not found');
  // The domain answers on plain http as well; a password must not travel there.
  if (request.headers.get('CF-Visitor')?.includes('"http"')) {
    return say(308, '', { Location: request.url.replace(/^http:/, 'https:') });
  }
  const pw = await password(env);

  if (rest === '/login' || rest === '/setup') {
    if (!(await env.LOGIN_LIMIT.limit({ key: address(request) })).success) return say(429, 'Too many tries. Wait a minute.');
    const body = await readObject(request, 2048);
    if (body instanceof Response) return body;
    const key = typeof body.key === 'string' && HEX64.test(body.key) ? body.key : '';
    if (rest === '/login') {
      if (!pw || !key || !same(await sha256(key), pw.hash)) return say(403, 'Wrong password.');
      return signIn(env, pw);
    }
    const token = typeof body.token === 'string' ? await sha256(body.token) : '';
    const salt = typeof body.salt === 'string' && HEX32.test(body.salt) ? body.salt : '';
    if (!env.SETUP_TOKEN_HASH || !same(token, env.SETUP_TOKEN_HASH) || (await setting(env, 'setup-used')) === token) {
      return say(403, 'This link has already been used, or a newer one replaced it.');
    }
    if (!key || !salt) return say(400, 'bad request');
    // Claiming the link is one statement, so two people cannot both use it.
    const claimed = await env.DB.prepare(
      `INSERT INTO settings (key, value) VALUES ('setup-used', ?1)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE settings.value <> excluded.value RETURNING key`,
    ).bind(token).first();
    if (!claimed) return say(403, 'This link has already been used.');
    const chosen: Password = { salt, hash: await sha256(key) };
    await env.DB.prepare(`INSERT INTO settings (key, value) VALUES ('password', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
      .bind(JSON.stringify(chosen)).run();
    return signIn(env, chosen);
  }

  if (rest === '/logout') {
    if (request.method !== 'POST') return say(405, 'POST only');
    return say(204, '', { 'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax` });
  }
  if (request.method !== 'GET') return say(405, 'GET only');

  const ok = await signedIn(request, env, pw);
  if (rest === '' || rest === '/') {
    return ok ? page(await statsHtml(env.DB, env.STATS_PATH!)) : page((nonce) => loginHtml(nonce, env.STATS_PATH!, pw?.salt ?? ''));
  }
  if (!ok) return say(404, 'not found');
  if (rest === '/sessions.jsonl') return exportSessions(env.DB, SAFE);
  if (rest === '/events.jsonl') return exportEvents(env.DB, SAFE);
  return say(404, 'not found');
}

function loginHtml(nonce: string, path: string, salt: string): string {
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in</title>
<style>
 body { font: 16px/1.5 ui-sans-serif, system-ui, sans-serif; background:#14171a; color:#dfe3e6; margin:0; min-height:100dvh; display:grid; place-items:center; }
 form { width:min(320px, calc(100vw - 48px)); display:grid; gap:12px; }
 h1 { font-size:20px; margin:0; }
 p { margin:0; color:#8b959e; }
 label { display:grid; gap:4px; }
 input, button { font:inherit; padding:10px 12px; border-radius:6px; border:1px solid #3a424b; background:#191d21; color:inherit; }
 button { background:#2f6fb3; border-color:#2f6fb3; color:#fff; cursor:pointer; }
 button:disabled { opacity:.6; cursor:default; }
 :focus-visible { outline:2px solid #7db7f0; outline-offset:2px; }
 #say { color:#f0a35a; min-height:1.5em; }
 [hidden] { display:none; }
</style>
<form id="f">
 <h1 id="title">Sign in</h1>
 <p id="hint" hidden></p>
 <input type="text" autocomplete="username" value="stats" hidden>
 <label id="l1">Password<input id="p1" type="password" autocomplete="current-password" required></label>
 <label id="l2" hidden>The same again<input id="p2" type="password" autocomplete="new-password"></label>
 <button id="go">Sign in</button>
 <p id="say" role="alert"></p>
</form>
<script nonce="${nonce}">
const path = ${JSON.stringify(path)}, storedSalt = ${JSON.stringify(salt)}, $ = (id) => document.getElementById(id);
const token = new URLSearchParams(location.hash.slice(1)).get('setup');
const toHex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
if (token) {
  $('title').textContent = 'Choose the stats password';
  $('hint').textContent = 'At least 12 characters. This link works once.';
  $('hint').hidden = $('l2').hidden = false;
  $('p1').autocomplete = 'new-password';
  $('p1').minLength = 12;
  $('p2').required = true;
  $('go').textContent = 'Save password';
} else if (!storedSalt) {
  $('title').textContent = 'No password yet';
  $('hint').textContent = 'Open the setup link to choose one.';
  $('hint').hidden = false;
  $('l1').hidden = $('go').hidden = true;
}
$('p1').focus();
$('f').onsubmit = async (e) => {
  e.preventDefault();
  if (token && $('p1').value !== $('p2').value) { $('say').textContent = 'The two are not the same.'; return; }
  $('go').disabled = true;
  $('say').textContent = '';
  try {
    const salt = token ? toHex(crypto.getRandomValues(new Uint8Array(16))) : storedSalt;
    const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode($('p1').value.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
    const key = toHex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: Uint8Array.from(salt.match(/../g), (h) => parseInt(h, 16)) }, raw, 256));
    const r = await fetch(path + (token ? '/setup' : '/login'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(token ? { token, salt, key } : { key }) });
    if (r.ok) { location.replace(path); return; }
    $('say').textContent = await r.text();
  } catch {
    $('say').textContent = 'Could not reach the site. Try again.';
  }
  $('go').disabled = false;
};
</script>
</html>`;
}
