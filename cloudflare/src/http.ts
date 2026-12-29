/** Plain answers, and reading a small JSON object out of a POST. */

export const text = (status: number, body: string, headers: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });

/** The JSON object in a POST, or the answer that says what was wrong with it. */
export async function readObject(request: Request, maxBytes: number): Promise<Record<string, unknown> | Response> {
  if (request.method !== 'POST') return text(405, 'POST only', { Allow: 'POST' });
  // Browsers say where a request came from; another site has no business here.
  const from = request.headers.get('Sec-Fetch-Site');
  if (from !== null && from !== 'same-origin') return text(403, 'not from this site');
  const type = (request.headers.get('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/json') return text(415, 'expected application/json');
  const length = Number(request.headers.get('Content-Length') ?? NaN);
  if (!Number.isFinite(length) || length < 0) return text(411, 'length required');
  if (length > maxBytes) return text(413, 'too large');
  let body: unknown;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return text(400, 'not JSON');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return text(400, 'expected an object');
  return body as Record<string, unknown>;
}
