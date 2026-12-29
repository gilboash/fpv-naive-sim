/**
 * Flying with thumbs, for phones and tablets with no radio plugged in.
 *
 * Built only where the main pointer is a finger (`touchCapable`), and even there
 * it does nothing until the pilot turns it on: on a computer the object does not
 * exist, so the radio path is the one it always was. When it is on and the
 * picture is full screen, `write()` replaces the four commands at one point in
 * the tick, after the radio's have been computed and before the arm switch and
 * the flight model, so racing, crash recovery and replays see ordinary sticks.
 *
 * "Live" means on, full screen and in front. Losing any of the three counts as
 * losing the link: the sticks go to rest and the failsafe disarms.
 */

import type { Commands, StickMode } from './mapping.ts';
import type { FlightPanel } from './flight-panel.ts';
import type { RacePanel } from './race-panel.ts';
import type { SceneView } from './scene-view.ts';
import { AXIS_PITCH, AXIS_ROLL, AXIS_YAW } from './flight/rates.ts';
import { STICK_LAYOUT } from './stick-view.ts';
import { softCommand, softThrottle, ThumbStick } from './touch-math.ts';

const STORAGE_KEY = 'fpvsim.touch.v1';

/** Share of the picture's height a stick takes. */
const SIZES = { small: 0.36, medium: 0.45, large: 0.56 } as const;
type Size = keyof typeof SIZES;
/** Share of the pilot's own rates at full stick: a thumb travels far less than a gimbal. */
const SPEEDS = [1, 0.7, 0.45];

interface Stored {
  version: 1;
  enabled: boolean;
  size: Size;
  speed: number;
}

/** A phone or a tablet: the main pointer is a finger. A laptop with a touch screen is not one. */
export function touchCapable(): boolean {
  return navigator.maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches;
}

const el = <T extends HTMLElement>(tag: string, cls: string, text?: string): T => {
  const n = document.createElement(tag) as T;
  n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

interface Side {
  stick: ThumbStick;
  gimbal: HTMLElement;
  knob: HTMLElement;
}

export interface TouchDeps {
  scene: SceneView;
  flight: FlightPanel;
  race: RacePanel;
  /** Called from a real tap, which is when a phone lets sound start. */
  onTap: () => void;
}

export class TouchSticks {
  enabled = false;
  /** Are the sticks flying the quad right now? Read every tick. */
  live = false;
  private size: Size = 'medium';
  private speed = 0.7;
  private mode: StickMode = 2;
  private readonly left: Side;
  private readonly right: Side;
  private readonly layer: HTMLElement;
  private readonly enter: HTMLButtonElement;
  private readonly armBtn: HTMLButtonElement;
  private readonly raceBtn: HTMLButtonElement;
  private readonly msg: HTMLElement;
  private note = '';
  private noteUntil = 0;
  // The scaled commands, redone only when a stick or the tune has changed.
  private readonly out: Commands = { throttle: 0, roll: 0, pitch: 0, yaw: 0 };
  private dirty = true;
  private seenEpoch = -1;
  private readonly d: TouchDeps;

  constructor(d: TouchDeps) {
    this.d = d;
    this.load();

    this.enter = el<HTMLButtonElement>('button', 'touch-enter', 'TAP TO FLY');
    this.enter.type = 'button';
    this.enter.onclick = () => {
      d.onTap();
      void d.scene.toggleFullscreen().then(() => this.refresh());
    };

    this.layer = el('div', 'touch-layer');
    this.msg = el('div', 'touch-msg');
    this.left = this.buildSide('l');
    this.right = this.buildSide('r');

    const acts = el('div', 'touch-acts');
    this.armBtn = this.button('touch-btn touch-arm', 'ARM', () => this.arm());
    acts.append(this.armBtn, this.button('touch-btn touch-reset', 'RESET', () => this.reset()));
    this.raceBtn = this.button('touch-btn touch-race', 'START RACE', () => {
      this.restSticks();
      d.race.toggle();
    });
    // On the way up, so the finger that leaves does not land on the page beneath.
    const exit = el<HTMLButtonElement>('button', 'touch-exit', '✕');
    exit.type = 'button';
    exit.title = 'Leave full screen';
    exit.addEventListener('pointerup', () => void d.scene.toggleFullscreen().then(() => this.refresh()));

    this.layer.append(this.msg, el('div', 'touch-turn', 'Easier held sideways'), acts, this.raceBtn, exit);
    // Stops the browser scrolling, zooming or inventing a click out of a thumb.
    this.layer.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    this.layer.addEventListener('contextmenu', (e) => e.preventDefault());
    d.scene.stage.append(this.enter, this.layer);

    const again = (): void => this.refresh();
    document.addEventListener('visibilitychange', again);
    document.addEventListener('fullscreenchange', again);
    document.addEventListener('webkitfullscreenchange', again);
    globalThis.addEventListener('resize', () => this.layout());

    this.bindSettings();
    this.setMode(2);
    this.restSticks();
    this.apply();
  }

  // ------------------------------------------------------------------ the tick

  /** Replace the commands with the thumbs'. In the 1 kHz tick: allocates nothing. */
  write(cmd: Commands): void {
    const sim = this.d.flight.sim;
    if (this.dirty || sim.epoch !== this.seenEpoch) {
      this.dirty = false;
      this.seenEpoch = sim.epoch;
      const [lh, lv] = STICK_LAYOUT[this.mode].left;
      const [rh, rv] = STICK_LAYOUT[this.mode].right;
      const o = this.out;
      o[lh] = this.left.stick.x;
      o[lv] = this.left.stick.y;
      o[rh] = this.right.stick.x;
      o[rv] = this.right.stick.y;
      o.throttle = softThrottle((o.throttle + 1) / 2);
      o.roll = softCommand(sim.rates, AXIS_ROLL, o.roll, this.speed);
      o.pitch = softCommand(sim.rates, AXIS_PITCH, o.pitch, this.speed);
      o.yaw = softCommand(sim.rates, AXIS_YAW, o.yaw, this.speed);
    }
    cmd.throttle = this.out.throttle;
    cmd.roll = this.out.roll;
    cmd.pitch = this.out.pitch;
    cmd.yaw = this.out.yaw;
  }

  // -------------------------------------------------------------- the 30 Hz loop

  render(mode: StickMode, radio: boolean): void {
    if (mode !== this.mode) this.setMode(mode);
    this.refresh();
    const hint = document.getElementById('touch-hint');
    if (hint) hint.hidden = this.enabled || radio;
    if (!this.live) return;

    const sim = this.d.flight.sim;
    const state = this.d.race.race.state;
    const racing = state === 'countdown' || state === 'running';
    this.armBtn.textContent = sim.armed ? 'DISARM' : 'ARM';
    this.armBtn.classList.toggle('on', sim.armed);
    this.raceBtn.textContent = racing ? 'STOP RACE' : 'START RACE';
    this.raceBtn.hidden = this.d.race.startBtnDisabled;
    this.d.scene.stage.classList.toggle('touch-racing', state !== 'idle');
    // During a race the OSD has its own words for both of these.
    this.msg.textContent =
      performance.now() < this.noteUntil ? this.note
      : racing ? ''
      : sim.crashed ? 'CRASHED: TAP RESET'
      : sim.armed ? '' : 'NOT ARMED';
    this.msg.classList.toggle('bad', sim.crashed);
  }

  // ------------------------------------------------------------------- buttons

  private arm(): void {
    const { sim } = this.d.flight;
    if (!sim.armed && sim.crashed) this.say('CRASHED: TAP RESET');
    else if (!sim.armed && this.d.flight.lastInputThrottle > 0.05) this.say('THROTTLE DOWN TO ARM');
    else this.d.flight.toggleArm();
  }

  /** The sticks are ours, so a reset can put the throttle down for the pilot. */
  private reset(): void {
    this.restSticks();
    this.d.flight.reset(true);
  }

  private say(text: string): void {
    this.note = text;
    this.noteUntil = performance.now() + 1600;
  }

  // ------------------------------------------------------------------ on and off

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.save();
    this.apply();
  }

  private apply(): void {
    this.d.scene.stage.classList.toggle('touch-on', this.enabled);
    // On an iPhone or iPad, real full screen (where it exists) closes on a
    // downward swipe, which is also "throttle down". Pin the picture instead.
    this.d.scene.cssFullscreen = this.enabled && /^Apple/.test(navigator.vendor);
    const box = document.getElementById('touch-enabled') as HTMLInputElement | null;
    if (box) box.checked = this.enabled;
    this.refresh();
  }

  private refresh(): void {
    const now = this.enabled && this.d.scene.isFullscreen && !document.hidden;
    if (now === this.live) return;
    this.live = now;
    this.d.scene.stage.classList.toggle('touch-live', now);
    for (const s of [this.left, this.right]) s.stick.up();
    this.restSticks();
    if (now) this.layout();
  }

  private bindSettings(): void {
    const get = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;
    const section = get('touch');
    if (section) section.hidden = false;
    const box = get<HTMLInputElement>('touch-enabled');
    if (box) box.onchange = () => this.setEnabled(box.checked);
    const size = get<HTMLSelectElement>('touch-size');
    if (size) {
      size.value = this.size;
      size.onchange = () => {
        if (size.value in SIZES) this.size = size.value as Size;
        this.save();
      };
    }
    const speed = get<HTMLSelectElement>('touch-speed');
    if (speed) {
      speed.value = String(this.speed);
      speed.onchange = () => {
        this.speed = Number(speed.value) || 1;
        this.dirty = true;
        this.save();
      };
    }
    const turnOn = get<HTMLButtonElement>('touch-turn-on');
    if (turnOn) turnOn.onclick = () => this.setEnabled(true);
  }

  private load(): void {
    try {
      const st = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Stored | null;
      if (st?.version !== 1) return;
      this.enabled = st.enabled === true;
      if (st.size in SIZES) this.size = st.size;
      if (SPEEDS.includes(st.speed)) this.speed = st.speed;
    } catch {
      /* a corrupt setting costs the defaults, not the page */
    }
  }

  private save(): void {
    try {
      const st: Stored = { version: 1, enabled: this.enabled, size: this.size, speed: this.speed };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(st));
    } catch {
      /* private mode */
    }
  }

  // ------------------------------------------------------------------ the sticks

  private setMode(mode: StickMode): void {
    this.mode = mode;
    this.left.stick.holdsY = STICK_LAYOUT[mode].left[1] === 'throttle';
    this.right.stick.holdsY = STICK_LAYOUT[mode].right[1] === 'throttle';
    this.restSticks();
  }

  private restSticks(): void {
    for (const s of [this.left, this.right]) {
      s.stick.rest();
      this.paint(s);
    }
  }

  private paint(s: Side): void {
    this.dirty = true;
    s.knob.style.left = `${50 + s.stick.x * 40}%`;
    s.knob.style.top = `${50 - s.stick.y * 40}%`;
    s.gimbal.classList.toggle('held', s.stick.pointer !== null);
  }

  private layout(): void {
    const { stage } = this.d.scene;
    const g = Math.round(Math.min(stage.clientHeight * SIZES[this.size], stage.clientWidth * 0.43, 300));
    this.layer.style.setProperty('--g', `${g}px`);
    // The knob is drawn over 40% of the gimbal either way, and the thumb matches it.
    this.left.stick.travel = this.right.stick.travel = g * 0.4;
  }

  private buildSide(which: 'l' | 'r'): Side {
    // The square is the whole touch area: a finger landing outside it does nothing.
    // One that lands inside is captured, so it can slide out and still hold on.
    const gimbal = el('div', `touch-gimbal ${which}`);
    const knob = el('div', 'touch-knob');
    gimbal.append(knob);
    this.layer.append(gimbal);
    const side: Side = { stick: new ThumbStick(), gimbal, knob };
    const { stick } = side;
    gimbal.addEventListener('pointerdown', (e) => {
      if (stick.pointer !== null) return; // a second finger on the same stick
      gimbal.setPointerCapture(e.pointerId);
      stick.down(e.pointerId, e.clientX, e.clientY);
      this.paint(side);
    });
    gimbal.addEventListener('pointermove', (e) => {
      if (e.pointerId !== stick.pointer) return;
      stick.move(e.clientX, e.clientY);
      this.paint(side);
    });
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      gimbal.addEventListener(t, (e) => {
        if (e.pointerId !== stick.pointer) return;
        stick.up();
        this.paint(side);
      });
    }
    return side;
  }

  /** On the way down: with a thumb on each stick, phones make no click from a third finger. */
  private button(cls: string, text: string, act: () => void): HTMLButtonElement {
    const b = el<HTMLButtonElement>('button', cls, text);
    b.type = 'button';
    b.addEventListener('pointerdown', act);
    return b;
  }
}
