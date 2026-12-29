/**
 * A session report, made safe to add up. Anyone can post one, so every number is
 * checked and every list has a length; text is kept as it was typed and escaped
 * where it is shown.
 */

export interface MapRow {
  name: string;
  armedS: number;
  loads: number;
  crashes: number;
  races: number;
  laps: number;
  bestLap: number | null;
  bestThree: number | null;
}

export interface Report {
  sessionId: string;
  pilotId: string;
  name: string;
  build: string;
  version: string;
  armedS: number;
  crashes: number;
  secure: 0 | 1;
  isolated: 0 | 1;
  maps: MapRow[];
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
/** A finite number from 0 to `max`; anything else is 0. */
const num = (v: unknown, max: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(0, v)) : 0);
const int = (v: unknown): number => Math.floor(num(v, 1e6));
const lap = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1e5 ? v : null);

export function cleanReport(r: Record<string, unknown>): Report {
  const maps: MapRow[] = [];
  for (const m of Array.isArray(r.maps) ? r.maps.slice(0, 64) : []) {
    if (typeof m !== 'object' || m === null || Array.isArray(m)) continue;
    const e = m as Record<string, unknown>;
    maps.push({
      name: str(e.name, 80) || '?',
      armedS: num(e.armedS, 1e6),
      loads: int(e.loads),
      crashes: int(e.crashes),
      races: int(e.races),
      laps: int(e.laps),
      bestLap: lap(e.bestLap),
      bestThree: lap(e.bestThree),
    });
  }
  return {
    sessionId: str(r.sessionId, 64) || `anon-${crypto.randomUUID()}`,
    pilotId: str(r.pilotId, 64) || 'unknown',
    name: str(r.name, 60),
    build: str(r.build, 60),
    version: str(r.version, 20),
    armedS: maps.reduce((sum, m) => sum + m.armedS, 0),
    crashes: int(r.crashes),
    secure: r.secure === true ? 1 : 0,
    isolated: r.isolated === true ? 1 : 0,
    maps,
  };
}
