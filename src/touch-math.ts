/**
 * The arithmetic of touch sticks, with no DOM, so it runs in the headless checks.
 */
import { applyRates, type RateProfile } from './flight/rates.ts';

/**
 * The command that turns the quad at `share` of the rate `cmd` would ask for on
 * the pilot's own curve.
 *
 * Scaling the command itself would not do that: rate curves are steep near the
 * end, so 70% of the stick is about 40% of the rate. The curve is inverted
 * instead, by bisection, because there are three curve types and all of them
 * only ever rise.
 */
export function softCommand(rates: RateProfile, axis: number, cmd: number, share: number): number {
  if (share >= 1 || cmd === 0) return cmd;
  const target = Math.abs(applyRates(rates, axis, Math.abs(cmd))) * share;
  let lo = 0;
  let hi = Math.abs(cmd);
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (Math.abs(applyRates(rates, axis, mid)) < target) lo = mid;
    else hi = mid;
  }
  return cmd < 0 ? -hi : hi;
}

/**
 * Throttle for a thumb: 0..1 of stick to 0..1 of throttle, still ending at full.
 *
 * The quad hovers at 14%, which on a phone is 20 px off the bottom stop with
 * 0.8 m/s of climb in every pixel. This puts hover a third of the way up and
 * makes a pixel there worth half as much.
 */
export function softThrottle(t: number): number {
  return 0.37 * t + 0.63 * t ** 4;
}

/** One on-screen stick: x and y run -1..1, y up. */
export class ThumbStick {
  x = 0;
  y = 0;
  /** The finger holding it, or null. */
  pointer: number | null = null;
  /** Throttle lives on this stick's vertical: it stays where it was left. */
  holdsY = false;
  /** Pixels of thumb travel from centre to full. */
  travel = 70;
  /** Where a centred stick would be under this finger. */
  private ox = 0;
  private oy = 0;
  private lastPy = 0;

  /** Landing changes nothing: the stick then moves as far as the thumb does. */
  down(pointer: number, px: number, py: number): void {
    this.pointer = pointer;
    this.ox = px - this.x * this.travel;
    this.oy = py + this.y * this.travel;
    this.lastPy = py;
  }

  move(px: number, py: number): void {
    this.x = clamp1((px - this.ox) / this.travel);
    this.y = clamp1((this.oy - py) / this.travel);
    this.lastPy = py;
    // Throttle past its stop carries the stop along, so coming back responds at
    // once. A centring stick must not do this: its centre would wander.
    if (this.holdsY) this.oy = py + this.y * this.travel;
  }

  up(): void {
    this.pointer = null;
    this.x = 0;
    if (!this.holdsY) this.y = 0;
  }

  /** Everything to rest, throttle to the bottom, even with a finger still on it. */
  rest(): void {
    this.x = 0;
    this.y = this.holdsY ? -1 : 0;
    this.oy = this.lastPy + this.y * this.travel;
  }
}

function clamp1(v: number): number {
  return v < -1 ? -1 : v > 1 ? 1 : v;
}
