/**
 * Draws a frame when the graphics chip can start on it, not before.
 *
 * A browser takes new frames while older ones are still waiting to be drawn, about
 * three deep. A chip that cannot quite keep up then shows each picture that many
 * frames after the stick moved, and the queue stays full even at a steady 60 fps:
 * measured at 86 ms with no dropped frame, and 237 ms on a heavy one. Nothing looks
 * broken; it only feels laggy.
 *
 * So each frame is followed by a fence, which the chip signals when it gets there.
 * From those this works out when it will next be free, and a frame that would only
 * wait in line is owed instead, then drawn from the newest state once there is room.
 * The chip is kept as busy as before, so it draws as many frames. Where it keeps up
 * nothing is ever waiting and every frame is drawn on time, as if this were not here.
 */

/** The part of WebGL2 this needs, so a check can put a pretend chip behind it. */
export interface Fences<S> {
  /** Mark the end of what has been drawn so far. */
  put(): S | null;
  /** Has the chip got there? Also true if it never will (a lost context). */
  passed(s: S): boolean;
  drop(s: S): void;
}

/**
 * Hand a frame over this long before the chip runs out of work, ms: preparing it, and
 * learning that the last one is done, take time, and a chip left idle meanwhile draws
 * fewer frames. On a Windows PC with Intel UHD 630 graphics 4 cost 6% of them, 10 none.
 */
const LEAD = 10;
/**
 * A fence still not passed after this may never be. Forget what is known about the
 * chip, which lets every frame through until it answers again.
 */
const GIVE_UP = 500;

export class FramePacer<S> {
  private readonly fences: Fences<S>;
  private waiting: { fence: S; at: number }[] = [];
  /** What each of the last few frames took the chip, ms. */
  private recent: number[] = [];
  /** The quickest of them, so one hiccup (a shader compiling) does not hold back the next. */
  private took = 0;
  private lastDone = 0;

  constructor(fences: Fences<S>) {
    this.fences = fences;
  }

  /** Could the chip start on a frame handed to it now? */
  ready(now: number): boolean {
    this.collect(now);
    let free = now;
    // The first is under way, and late if anything; each one behind it adds a whole frame.
    this.waiting.forEach((w, i) => {
      free = i === 0 ? Math.max(now, Math.max(w.at, this.lastDone) + this.took) : free + this.took;
    });
    return free - now <= LEAD;
  }

  /** A frame has just been handed over. `at` is when its drawing began. */
  drew(at: number): void {
    const fence = this.fences.put();
    if (fence !== null) this.waiting.push({ fence, at });
  }

  /** See which frames are done. Once a tick while any are out, so their times are right. */
  collect(now: number): void {
    for (let w = this.waiting[0]; w; w = this.waiting[0]) {
      const begun = Math.max(w.at, this.lastDone);
      const late = now - w.at > GIVE_UP;
      // Asking is not free in every browser, so not before it could be done.
      if (!late && now - begun < this.took * 0.5) return;
      if (!late && !this.fences.passed(w.fence)) return;
      this.fences.drop(w.fence);
      this.waiting.shift();
      if (late) this.recent = [];
      else this.recent.push(now - begun);
      if (this.recent.length > 3) this.recent.shift();
      this.took = this.recent.length > 0 ? Math.min(...this.recent) : 0;
      this.lastDone = now;
    }
  }
}

export function glFences(gl: WebGL2RenderingContext): Fences<WebGLSync> {
  return {
    put: () => {
      const s = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      // Without this a browser may sit on the fence until something else is drawn.
      gl.flush();
      return s;
    },
    passed: (s) => gl.getSyncParameter(s, gl.SYNC_STATUS) !== gl.UNSIGNALED,
    drop: (s) => gl.deleteSync(s),
  };
}
