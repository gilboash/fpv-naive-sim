/** What Cloudflare hands the Worker. Only the parts used here are typed. */

export interface Statement {
  bind(...values: unknown[]): Statement;
  run(): Promise<unknown>;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
}

export interface Database {
  prepare(sql: string): Statement;
  batch<T>(statements: Statement[]): Promise<{ results: T[] }[]>;
}

export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  DB: Database;
  API_LIMIT: RateLimit;
  LOGIN_LIMIT: RateLimit;
  /** Keys the one-way hash of a visitor's address: 64 hex digits, like the box's
   *  data/.salt, so putting that value here would make the same visitors match. */
  VISITOR_SALT?: string;
  /** Signs the stats page's sign-in cookie. */
  SESSION_KEY?: string;
  /** Where the stats page lives, e.g. "/stats-ab12cd". The repository is public,
   *  so the path is a secret rather than a line of code. */
  STATS_PATH?: string;
  /** SHA-256 of the one-time link that sets the password. */
  SETUP_TOKEN_HASH?: string;
}

export interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

const encoder = new TextEncoder();

export function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256(text: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

/** The bytes a string of hex stands for. */
export function unhex(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(text.match(/../g) ?? [], (h) => parseInt(h, 16));
}

export async function hmac(key: string | Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? encoder.encode(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, encoder.encode(text)));
}

/** Compares without stopping at the first difference. */
export function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function address(request: Request): string {
  return request.headers.get('CF-Connecting-IP') ?? '';
}
