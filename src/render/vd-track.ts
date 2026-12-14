/**
 * A Velocidrone track exported for the web sim with its scenery
 * (`tools/vd-export.ts`). Data only; `vdTrack()` in track.ts builds it.
 *
 * The course is the same `Course` every race map uses, so the timer and the
 * marker need nothing new. The scenery is a short list of kinds, each drawn and
 * collided from one entry, NED with up positive and compass yaw, like a
 * track spec.
 */
import type { Course } from '../race/course.ts';

export type VdScenery =
  | { k: 'tree'; north: number; east: number; height: number }
  | { k: 'bush'; north: number; east: number; radius: number; height: number }
  /** A net panel, `length` metres along `yaw`, centred on its position. */
  | { k: 'net'; north: number; east: number; yaw: number; length: number; height: number; colour: 'black' | 'orange' }
  /** A pilots' shed: context, well off the line. */
  | { k: 'shed'; north: number; east: number; yaw: number }
  | { k: 'gazebo'; north: number; east: number }
  /** A banner on two legs at ground level, `width` along `yaw`. */
  | { k: 'hurdle'; north: number; east: number; yaw: number; width: number; height: number }
  /** Flat paving, `length` along `yaw`. */
  | { k: 'slab'; north: number; east: number; yaw: number; width: number; length: number }
  | { k: 'grid'; north: number; east: number }
  /**
   * Four posts with a horizontal window on top: the window is a checkpoint
   * (dive in or climb out) and so is the base, between the posts.
   */
  | { k: 'tower'; north: number; east: number; halfE: number; halfN: number; up: number };

export interface VdExport {
  course: Course;
  scenery: VdScenery[];
}
