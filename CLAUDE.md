# fpvsim — working notes

## Status
Browser FPV simulator for skill training; brief accepted 2026-08-23. First
target: one 5" racing quad, a few simple maps with basic obstacles.

Remote: https://github.com/gilboash/fpv-naive-sim (pushed 2026-08-25).

**M0 signed off 2026-08-25. M1 signed off 2026-08-26.** Vite + TypeScript, no framework. Per the brief, do not move to art
before the feel is right.

## Layout
- `src/ticker.worker.ts` + `src/ticker-protocol.ts` — worker tick source. Atomics
  backend blocks in `Atomics.wait` and so is controlled through a
  SharedArrayBuffer, not messages; a worker in `Atomics.wait` never reaches its
  event loop. COOP/COEP are set in `vite.config.ts`.
- `src/gamepad.ts` — polling, axis detection, endpoint calibration. Hot path:
  no DOM, no await, reused typed arrays.
- `src/mapping.ts` — axis to channel, invert/endpoints/centre/deadband,
  localStorage persistence per device id.
- `src/jitter.ts` — interval statistics, percentiles over means.
- `src/main.ts` — wiring and DOM. Rendering is rAF at 30 Hz and is kept out of
  the input path.
- `src/flight/` — the flight model. Pure TypeScript, no browser dependency, so
  it runs under `node --experimental-strip-types` with no build step. That is
  what makes the headless acceptance tests possible and it costs one rule:
  **no parameter properties, enums or namespaces in that directory**, because
  strip-only mode cannot compile them. Learned by writing them first.
- `src/flight-panel.ts` — instrumentation, not a scene. Owns its own DOM so
  `main.ts` needed only two lines: step in the tick, render at 30 Hz.
- `src/flight/recorder.ts` — flight recorder in Blackbox's field layout, so a
  sim flight and a real `.bbl` can be compared through one code path. Samples
  in the tick, exports off it.
- `tools/flight-check.ts` — 39 physical acceptance tests, `npm run check:flight`.
- `src/flight/blackbox.ts` — Betaflight binary decoder, `tools/identify.ts` —
  airframe parameter fitting from a log, `npm run identify`.
- `tools/browser-check.mjs` — CDP verification of the real page,
  `npm run check:browser`. Needs `npm run dev` running.

## Next session starts here
State that is not derivable from the code or git history. Update this section
instead of relying on a chat transcript surviving.

**M0 done and signed off (2026-08-25).** Measured on real hardware in a focused
Chrome 147 window with a Radiomaster TX16S: tick source holds 1 kHz, sd 0.062 ms,
p99 1.175 ms, zero stalls over 8 ms, and it beat the headless floor on every
statistic. Raw results in `measurements/`, writeup in `docs/DEVELOPMENT.md`.

**The M0 finding that shaped M1:** the TX16S reports at **~200 Hz, not 1 kHz**.
One poll in five sees new data, so the stick signal is a zero-order hold updated
every ~5 ms and ~2.5 ms of mean latency is spent before the model runs.

Two 60 s runs ten hours apart (both in `measurements/`) settle what is
reproducible and what is not:

- **Dropped reports are steady at ~2 per second.** p99 is almost exactly two
  report periods in both runs — 121 and 120 gaps in 60 s. This is the link's
  normal behaviour, not an outlier.
- **The extreme tail does not repeat.** Run 1's 135 ms gap (~27 consecutive
  missed reports) did not recur; run 2's worst was 34 ms. Expect tens of
  milliseconds roughly once a minute, worst case unpredictable from one run.
- The cause is still unknown — radio, USB stack, or macOS HID scheduling. Two
  runs give the rate, not the mechanism, and nothing reachable from the browser
  can see deep enough to tell. Treat this as closed for planning purposes and
  open for curiosity.

The model holds the last stick value and keeps integrating, never assuming a
fresh sample per step, and the panel disarms on link loss. Both follow from the
table above rather than from good intentions.

Incidentally, run 2 is also the first independent confirmation of the histogram
label fix — its buckets read 0.9-1.1 / 1.1-1.5 / 1.5-2 rather than the collapsed
"0.9-1 / 1-2 / 2-2 ms" of run 1.

**M1 built and verified (2026-08-25), not yet signed off.** Blade-element
rotors, electrical brushless motors with battery sag, Betaflight-scaled PID with
Betaflight rate curves, geometry-derived quad X mixer with airmode, 6-DOF rigid
body at 1 kHz stepping inside the input tick. Costs 3.5 us of the 1000 us
budget. 39 headless acceptance tests and 10 CDP browser checks all pass.

Three bugs came out of testing rather than reading, and all three are commented
at the fix sites: effective motor resistance was the winding figure alone and
drew 290 A at full throttle; roll inertia was a parts estimate that came out
below every published measurement for the class; and there was no gyro clipping,
so the model had perfect knowledge of its own rotation in exactly the tumble
where a real quad's gyro is railed at 2000 deg/s.

Two of the tests were also wrong in an instructive way. Static thrust was being
measured while the quad climbed away at 30 m/s, which is a real effect but not
what a thrust figure means. And the airmode test compared achieved roll rate
with and without airmode, found no difference, and was measuring the controller
rather than the mixer — the PID simply winds up until a clipped mixer delivers
anyway. Both are noted in the test file.

**Open, and blocking M1 sign-off: no Blackbox comparison.** The model is
physically principled and internally consistent, but nobody has put a log from a
real 5" quad beside it. That is the same shape of gap the published jitter
number was in M0, and it wants the same treatment — a real log, from the real
radio, flown by the person who knows what it should feel like. Until then no
claim about "feel" is supported by anything but the physics.

Also open: end-to-end input-to-photon latency is still unmeasured and needs a
photodiode or high-speed-camera rig. The report-gap question from M0 is now
answered as far as it usefully can be — see the two-run comparison above.

**First recorded flight (2026-08-25, in `measurements/`, gzipped)** found two
things the 41 acceptance tests did not: a 92 A per-motor transient, now capped
by `MotorSpec.maxCurrent` at 55 A; and ~17% airborne overshoot on full-stick
flicks, against the 6.8% the step test measures on a gentler 234 deg/s step.
The second is unresolved and is a question for the Blackbox comparison, not a
bug to chase blind. Two things that looked wrong and were not: motors at zero
output 67% of the time is airmode working, and the worst single number in the
log came from the ground model at 0.1 m altitude.

That flight also spent half its time within 0.5 m of the ground and hit it at
27 m/s without consequence, so the missing crash model is now demonstrated
rather than theoretical. Still a later milestone, but it is the gap most likely
to be felt next.

**Comparison harness built (`tools/replay.ts`, `npm run replay`).** Reads our
recordings and `blackbox_decode` CSV through one path, with every unit
assumption printed rather than buried. Building it before the log arrived paid
for itself immediately:

- **Whole-flight replay validates nothing.** The model reproduces its own
  recording exactly while disarmed and diverges within 10 ms of arming. Stick
  quantisation of 1e-4 — finer than any radio — gives 1 deg/s in 33 ms. The
  system is chaotic and mixer saturation is a real discontinuity. Had this been
  discovered while staring at a real log, the obvious conclusion would have been
  "the model is wrong", and it would have been false.
- **So: windowed comparison**, 250 ms segments seeded from logged state, with a
  50 ms run-in during which rates and rotor speeds are pinned to the log so the
  controller's filters charge on real history. A single-sample seed was 13% out
  on motor output at the first step, because the D-term filter started at zero.
- **Ground windows must be excluded.** Half the first flight was within 0.5 m of
  the ground, where the reference's contact damping scales body rates by 0.6 per
  step. Including them was drowning the airborne signal entirely.
- **The floor is ~3 deg/s at 10 ms, ~10 at 25 ms, ~20 at 100 ms.** Useful
  horizon is 25-50 ms. `--scale-inertia` says doubling roll inertia roughly
  triples the 200 ms error, so the method catches gross errors and not 10% ones.
  Yaw discriminates best, being least disturbed by saturation.

**Blackbox decoder written (`src/flight/blackbox.ts`).** `blackbox_decode` is
not installable here and Homebrew does not carry it, and a pipeline with a
mandatory GUI export in the middle fails this project's own convention. Decodes
all four of Gilboa's logs with zero desyncs. Two bugs worth remembering: after an
I frame both history slots must hold it (otherwise the first straight-line
prediction is garbage and the rest of the file byte-scans), and TAG8_4S16's
16-bit values are big-endian while the rest of the format is little-endian.

Also: I broke the no-parameter-properties rule from the Layout section above
while writing it, within a day of writing the rule down. It is a real constraint,
not a style note.

**First real comparison run (2026-08-26).** Six flights across two quads,
NACRONOS (MAMBAF722, 6S, 2 kHz logging, eRPM present) being the best — a 117 s
flight. The tune is read straight out of the header, so the model runs on their
gains. `rates_type:2` is KISS, which is algebraically identical to the
Betaflight curve for ordinary expo; verified against the logged setpoint, which
the Actual curve misses by 372 deg/s.

**Result: the model measurably differs from the real quads.** Median per-window
RMS 11-32 deg/s in roll, 10-21 pitch, 7-9 yaw, against a per-flight chaos floor
of 0.0-0.8. So 20x to 600x the floor: real signal, not noise.

This nearly went the other way. Compared against the floor from the aggressive
sim flight (roll 31.6), five of six real logs looked *better than a perfect
model*. The floor is a property of how hard the reference was flown, not of the
method, so it is now measured per log by re-flying each window with the sticks
nudged one quantum. Any floor quoted from a different flight is meaningless.

**NACRONOS specs received and modelled (`kronos()` in airframe.ts):** Kronos
Legacy frame, 250 g dry + 220 g pack = 470 g AUW, 6S 1480 mAh 160C, Gemfan
51377, 2107 motors at 2080 KV.

**Betaflight logs pitch positive nose-down.** The reader negates it. Established
from data, not source, and the method matters: the motor *command* differential
correlates +0.41 with pitch acceleration and the eRPM-derived *thrust*
differential correlates -0.50, at zero lag, on the same flight where roll gives
+0.49 both ways. The command has a PID in the loop; thrust does not. Applying
the flip cut pitch error 20-32% and left roll and yaw alone.

**`tools/identify.ts` measures airframe parameters from a log** (needs
bidirectional DShot). Results on NACRONOS: thrust coefficient 1.148e-6
N/(rad/s)^2 against a modelled 1.64e-6 — the blade-element model was 43% high,
but flatly so across 6 000-26 000 rpm, meaning the omega-squared law was right
and only the aerodynamic scale was wrong. clAlpha 5.7 (thin-aerofoil theory) is
not achievable at prop Reynolds numbers; 3.7 with cd0 0.035 matches. Roll
inertia fitted 1.759e-3 against a 1.8e-3 estimate; pitch fitted 8.4e-4, half of
roll, which is suspicious for a symmetric frame and is the weaker fit.

Two filter traps in that tool, both now commented: a quad on the ground is
level, still, and reads exactly 1 g, so hover detection needs a throttle gate;
and a racing quad never actually hovers, so the thrust fit runs over the whole
flight using the fact that body-z specific force *is* rotor thrust over mass.

**Residual worked down (2026-08-26).** The error decomposition — bias, gain,
lag, shape, per window — is what made this tractable: "too soft and 13 ms late,
on every axis" is a lead, where "20 deg/s RMS" is not. Net result: roll error
down 20-28%, yaw down 27-29%, lag essentially gone on roll and pitch.

Three real defects found, all invisible to the 43 synthetic tests:

1. **Feedforward was 100x too strong.** Betaflight uses
   `Kf = FEEDFORWARD_SCALE * (F / 100)`; P, I and D take their value directly.
   The pidSum clamp hid it — the term saturated and the step response still
   looked fine.
2. **Motor four times too slow.** Time constant is `J*R/ke^2`; estimates gave
   49 ms, the logs measure 11.5 ms (`tools/identify.ts` fits it from ESC command
   steps against eRPM).
3. **Battery was charged motor current, not pack current.** An ESC is a
   switching converter: pack current is `duty x motor current`. An inflated
   winding resistance had been compensating for this, which is exactly what made
   the motor four times too slow. One bug was hiding the other, and fixing
   either alone would have looked like a regression.

Also added: RC smoothing on the setpoint (Betaflight has it; without it the
staircase from a 200 Hz radio into a 1 kHz loop spikes the feedforward), D_MIN,
and a `setpointOverride` on FlightSim for driving replay from a logged setpoint.

**M1 SIGNED OFF 2026-08-26.** Validated against NACRONOS: four independent
measured quantities reproduced with one fitted aerodynamic constant (hover rotor
speed 9 428 vs 9 568, hover pack current 6.2 vs 6.4 A, full throttle 28 046 vs
28 286 rpm, peak pack current 280 vs 278 A). Rate response over three real
flights: RMS 13.9-21.0 roll, 8.8-11.7 pitch, 3.9-8.2 yaw; lag 0-5 ms on roll and
pitch. Roll error fell 39% and lag went from 18 ms to under 5 over this work.

Signed off with a known, quantified gap rather than as correct: **timing is
right, amplitude is not.** Gain 0.74-0.86 roll, 0.62-0.86 yaw, 0.44-0.54 pitch.
Gilboa's call was to finalise M1 and fine-tune as more data arrives, which is
the right call — the remaining gap needs data this project does not have.

**Still open, and quantified:** gain 0.48-0.83, so the model still responds too
softly, worst in pitch. Prop torque coefficient is ~1.7x low against the logs
(3.0e-8 duty-corrected vs 1.45e-8 modelled), which also puts hover current at
the bottom of the measured range (3.0 A model, 6.4 A median measured on a
lighter quad) and overspeeds full throttle to 38 000 rpm against a logged
28 300. Matching by cd0 alone needs 0.19, four times any real aerofoil, so some
of the measured torque must be motor and ESC loss misattributed to the prop.
Deliberately not fudged. **Rotor drag raised 5x, 2026-11-13** (`hForce` 0.008 -> 0.04 in rotor.ts) after Gilboa called the sim "a bit floaty": a hovering quad lost only 0.10 /s of its sideways speed, where real quadrotors measure ~0.39 /s (Faessler et al., RA-L 2018); now 0.36. Top speed at full throttle 52 -> 47 m/s. Rate replay unchanged to 0.1 deg/s, so it changes how the quad moves, not how it rotates. Anti-gravity implemented 2026-11-13 (Betaflight 4.5's,
in pid.ts): replayed over three flights it lowers roll RMS 2-4% and pitch 1-2%,
yaw unchanged, so it is not the cause of the soft response. Yaw keeps 9-18 ms of
lag that roll and pitch have lost.

**The comparison is not yet sensitive to airframe parameters.** Swapping the
generic racer for the measured Kronos barely moves the result. Windowed replay
seeds rotor speed and I-term from the log, and a rate-mode PID compensates for
airframe error over 250 ms. So the residual 20/13/7 deg/s is elsewhere, and the
candidates are all unmodelled Betaflight features: d_min (active, 21/30/0
against d_max 37), anti-gravity (gain 80), the dynamic gyro lowpass, and RC
smoothing shaping the setpoint. Those are the next things to try.

What remains when the specs land: Gilboa has been asked for: the `.bbl`, a `diff all`, and the physical
measurements (all-up weight with battery, prop, motor KV, cells, pack capacity,
motor-to-motor diagonal). Bidirectional DShot matters more than any debug flag —
it puts per-motor RPM in the log, which is what separates the motor model from
the rotor model from the PID.

**M2 (the scene) built 2026-08-28.** `src/render/` — WebGL2, one shader, two
draw calls, three maps, no dependency. Renders every rAF; text panels stay at
30 Hz. Frame conversion NED/FRD -> Y-up happens once, in `renderer.ts`, and
nowhere else.

Three bugs, none of which threw: the camera basis was not orthonormal (body-up
about the tilt axis is `(-sin t, 0, -cos t)`, and `+sin t` gave forward·up =
0.766, which shears the view — there is a test for it now); seven identical
gates in a line nest behind each other so the pilot sees one; and the ground
chequer's two greens differed by 0.03, leaving no speed cues at all.

The browser check now reads pixels back and asserts the frame is not a flat
fill — `SceneView` degrades gracefully when WebGL is missing, so an
error-watching check passed while nothing was being drawn. Headless needs
`--use-angle=swiftshader --enable-unsafe-swiftshader`.

**Pilot report, 2026-08-28, and the bug it found.** Gilboa flew M2 and reported
that roll and pitch felt like angle mode — a small input released at low
throttle made the quad shake as if self-levelling. It is not angle mode (with
sticks centred the model holds 60 degrees of roll and rotates at exactly zero)
but the report was otherwise right: the recording shows a 4 Hz damped
oscillation with sticks centred, ringing 400-600 ms, every instance at zero
throttle.

**Cause: the simulator was flying the uncalibrated airframe.** `FlightPanel`
constructed a bare `FlightSim()`, which defaults to `racer5()`, while every
parameter measured from the logs had gone into `kronos()`. So the whole Blackbox
calibration effort had been landing on an airframe the product did not use.
Settling at zero throttle went from never to 81 ms once fixed.

That is the lesson worth keeping: **a calibration is worthless if the thing
calibrated is not the thing flown**, and no test caught it because every test
constructs its airframe explicitly. Ten minutes of a pilot flying it did.

Also fixed: `defaultMotor()` still carried the inflated 0.13 ohm resistance that
had been standing in for the pack-current bug (time constant 41 ms against a
measured 11.5). And Betaflight's `iterm_windup` anti-windup is now implemented —
it was not the cause here, since the mix range never nears the windup point at
low throttle, but it was genuinely missing.

**Rates UI built 2026-08-28**, prompted by Gilboa asking where he entered his
rates. He could not: the model flew `defaultRates()` at 800 deg/s full stick
against his quad's 512, while matching almost exactly at centre (228 vs 221),
which is why it felt broadly right and no test caught it. Section 6 now edits
both curves per axis with live centre/max/shape, persists to localStorage, and
imports a whole tune — rates, PIDs, filters, feedforward, D_MIN — from a
Blackbox header in 11 ms on a 16.8 MB file (`readHeaderOnly`, text only, never
touches the frames). `tuneFromHeader` in `src/flight/tune.ts` is shared with the
log reader so the two cannot drift.

**Rates units and KISS, 2026-08-28.** Gilboa pointed out that the panel showed
the wrong units and the wrong fields. Two real bugs:

1. The panel displayed Betaflight's internal storage values, so a tune reading
   1.05 / 0.59 / 0.01 in a configurator showed as 105 / 59 / 1. Fields and units
   now follow the selected curve, via `RATE_FIELDS` in rates.ts. Conversion
   happens in the UI and nowhere else.
2. **KISS is not the Betaflight curve.** An earlier note in this file said they
   were algebraically identical; that is only true when expo is near zero, which
   was the case for NACRONOS (expo 1) and is not the case generally. With expo
   40 they are 8% apart at half stick. KISS is now its own implementation:
   it shapes with cmd^3 where Betaflight uses cmd*|cmd|^3, and has no
   incremental boost above RC rate 2.

**Collision built 2026-08-28** (`src/flight/collision.ts`). Penalty contact at
four points under the arms — spring-damper along the normal, Coulomb across it —
against a ground plane plus cylinder and box obstacles in NED. Tracks emit the
volumes from the same call that builds the mesh, so drawn and solid cannot
diverge. Replaces the old clamp that pinned the CG and scaled body rates by 0.6
every step.

Resting, sliding, tipping and tumbling all fall out of the same code with no
special cases; set down at 45 degrees it falls flat, which a clamp could not do.
Hard impacts set `crashed`, disarm, and keep simulating. Scenery crashes at a
third of the ground's threshold, because a post takes a prop off.

`FlightPanel.onReset` delegates reset to the scene so R returns the quad to the
start line rather than the origin — delegation rather than a second key handler,
so the outcome does not depend on listener order.

Recovery is one key: R puts the quad back on the start line already armed, if
the throttle is down. Arming a wreck is refused. Both came from Gilboa asking
how to reset and then pointing out that having to re-arm was friction — until
then arming a wreck succeeded and left the flag stuck on.

That chase found a real failsafe hole: with no device the poller returns early
leaving its axes untouched, and a raw zero on a *unipolar* channel is mid-travel,
so a vanished radio read as 50% throttle. Nothing flew away because the failsafe
disarms, but everything downstream was told the pilot held half throttle. No link
now means no input, explicitly, in main.ts.

Note for browser checks: Gilboa's Radiomaster is plugged into this machine and
headless Chrome sees it, so `poller.connected` is true there and the axes are
live but uncalibrated. Force the disconnected case with `poller.select(-1)`
rather than assuming headless has no gamepad.

**Circuit is the default map (2026-08-29)** and carries freestyle furniture —
floodlight masts, two tubes, three elevated square windows — added for a round
of feedback from other pilots. Reset defaults to respawning in place, **on the ground**. Respawning in mid-air
shipped first and was a crash loop: the throttle must be down to re-arm, so
1.5 m of free fall lands at 5.2 m/s against a 4.5 m/s threshold and crashes
again inside 600 ms — press reset, watch it drop, cannot fly. Tested now.

A trap worth remembering: two browser checks broke when the circuit became the
default, because they `reset()` to the origin and the circuit has a tube
directly overhead there. They climbed into it, crashed, disarmed and fell back,
reporting a net climb of zero — a puzzling failure about entirely the wrong
subsystem. Flight-model checks now clear `sim.obstacles` first.

## Radio control, tabs and the quad instrument (2026-08-30)

**Aux switches** (`src/aux-control.ts`, `src/mapping.ts`): arm and reset bind to
an axis or a button. Arm is a **level**, as on a flight controller; reset is an
**edge**. A switch already on at page load will not arm until seen off once, and
link loss drops both the level and that guard — a reconnection re-earns it.
Storage is v3; the migration adds unbound aux and touches nothing else, with a
test asserting a v2 mapping keeps its endpoints, centre and inversion.

**Three tabs** (`src/tabs.ts`), split by *moment* rather than by subject: go fly
is everything live (view, sticks, arm/reset, battery/altitude/speed/current,
recorder), settings is pre-flight setup, instruments is checking and tuning
(stick check, rates, PIDs, response bars). `FlightPanel` takes three hosts for
this reason — the flying numbers were previously buried among the tuning ones. Only the visible
tab renders — two GL contexts drawing invisible frames is pure waste — but the
physics is deliberately unaffected, because it runs on the worker ticker rather
than rAF. There is a test that the quad keeps flying while the fly tab is
hidden, since freezing it would be the obvious wrong fix.

**The stick check** (`src/render/quad-view.ts`) replaces the artificial horizon.
It is driven by the *sticks*, not by simulator state — Gilboa's point, and the
right one: an instrument pointed at the flight model just repeats the FPV view,
whereas a stick-driven model verifies the channel mapping, which is where the
real bugs have been. It integrates like acro — sprang back to level
in a first version, which is angle mode and the one thing this simulator is not.
A `Level it` button covers getting lost. Throttle drives
prop speed only, so that channel is checkable too without the quad moving.

Shares the MeshBuilder and matrix helpers with the scene renderer; five draws
(airframe plus four props) with the model transform folded into the MVP, so the
shader needed no model matrix.

Two things worth keeping from building it:

- **I got the camera cross product wrong again**, the same error as the scene
  renderer's basis bug — the quad rendered mostly off the bottom of the frame.
  There is now an orthonormality test for this camera too. A wrong basis draws a
  picture; it just shears it.
- **Prop spin is a fixed idle-plus-throttle rate, not a rotor speed.** Driving
  it from real rpm aliased badly — 10 000 rpm is 167 rev/s, nearly three
  revolutions per frame at 60 fps, a wagon-wheel that crawls or reverses with
  throttle. It is an indicator and is commented as such.

**Stick overlay** (`src/stick-view.ts`) sits on the FPV view and follows
`mapping.mode`, because hard-coding mode 2 would lie to anyone else — and the
mode presets are already known-unreliable. Throttle rests at the bottom of its
gimbal, being unipolar.

**PID and filter editing** lives in Instruments while rates stay in Settings,
but `TunePanel` still owns both and both DOM trees: they are one tune and one
storage key, and two panels writing `fpvsim.tune.v1` would race and would leave
the Blackbox import updating only half. Applying is debounced ~700 ms because
`applyTune()` rebuilds the controller, restarting I-terms and filters.

**Two sign bugs in the stick check, both found by a pilot rather than by 94
tests (2026-08-30):** it sprang back to level (angle mode), and pitch was
reversed. The pitch one is instructive — `setModel`'s pitch argument was
nose-DOWN positive because the nose is drawn at -z, while its own comment
claimed nose-up, so I negated a command that already agreed. **Derive the sign
from the geometry, not from a comment.** There are now direction tests reading
the model matrix for all three axes.

Also: attitude and physics-cost readouts moved to the flying tab, since they
describe the live flight — the same rule that put battery and speed there.

## Race mode (2026-08-30)

**A race belongs to a map** (`Track.course`). Shipped without that binding and
the result was thoroughly confusing: the timer ran `sixGateCourse` whatever map
was loaded, so starting a race on another track drew checkpoint outlines hanging
in mid-air over ground with no gates on it. The Start button is now disabled on
a map with no course, and changing map stops the race and clears the marker.

**The chosen map was persisted by index**, so inserting `raceField` at position
0 silently repointed everyone's saved setting at a different track — which is
how Gilboa ended up looking at floating markers in the first place. Stored by
name now, with a migration from the index era. *An index is not an identifier.*

A test asserts the drawn gates and the timed gates coincide: every checkpoint's
nearest post is exactly one half-width away. That was always true — the mesh is
built from the checkpoint list — but it is the invariant the whole thing rests
on and it was untested.


`src/race/course.ts` (what a course is) and `src/race/race.ts` (sequencing and
timing), stepped from the 1 kHz tick beside the physics. `src/race-panel.ts` is
the UI, on the flying tab.

**The track is drawn from the checkpoint list the timer uses** — `sixGateCourse`
is the single source for both, so drawn and timed cannot diverge. Same principle
as the collision volumes coming from the mesh build.

**Timing is interpolated, not sampled.** The crossing fraction along the segment
is known, so the split is timed to the crossing rather than to the tick that
noticed it: exact to 1e-6 s in the tests, against ~1 ms of avoidable jitter.

**A crash mid-race recovers automatically** after a ~1.2 s pause
(`crashRecover` in main.ts), respawning in place and re-armed, with the OSD
showing YOU SUCK while it waits (Gilboa's wording, 2026-09-01; it was
CRASHED). The first attempt only made *manual* reset go in
place, which missed the point — with the clock running, a quad waiting for a
keypress ends the race. Re-arming ignores the throttle-down rule on purpose: a
racer is holding throttle when they hit something, and a disarmed respawn just
drops out of the sky.

Respawn is forced in place during a race (`scene.forceInPlace`); outside one the
selector applies.

**The same radio flakes the smoke check.** Its "your throttle is not calibrated"
banner is about the *pilot's* radio, not the deployment, so an isolated page can
legitimately be showing one — and did, once, against the live box. The check
now judges the notice's text rather than merely whether anything is shown.

A note on testing this: the browser check cannot assert "always comes back
armed", because headless here sees Gilboa's real Radiomaster and its
availability flickers — and the failsafe disarming on a lost link is correct.
The check asserts armed *when the link held* and disarmed when it did not,
which is the actual contract.

**Flag-and-gate elements**: the pole *is* one side of the gate, at the post
position and taller than the top bar. Because pole and gate share a plane they
cannot be taken in one pass — over the gate, round the pole, back through. Two
on the course, one in each order. First version put the pole a few metres to the
side, which made a jink and did not read as one obstacle.

Tests distinguish the two invariants: an attached pole sits exactly at the post
position (at the aperture edge, deliberately), a free-standing one is well clear
of every gate.

**The default map is `raceField`, by reference.** `SceneView.track` said
`TRACKS[2]`, which meant the circuit when written and silently became the gate
run when the race map went in at the front — the *same* index-is-not-an-
identifier bug that had already been fixed for the stored map, in a second place
nobody checked. A test asserts `TRACKS[0] === raceField`.

**Reset everything** (`src/reset-all.ts`, Settings) clears by *prefix*, not from
a list, so a key added later is covered without touching that file. Two presses,
arming lapses after 6 s, then a reload — every panel reads its state once in its
constructor, so a live reset would mean a re-read path per panel exercised by
nothing else.

**A destructive browser check belongs last.** The reset test wiped stored
settings and switched tab mid-suite, breaking two later checks. It also exposed
that the marker tint check had been near-vacuous: its "wrong side" camera faced
away from the gate, so the frame was empty and it passed on 23 background
pixels. Facing the gate both ways gives 1161 green against 1181 red.

**Race gates are all yellow** and flag poles yellow/white, so red means one
thing only: wrong way. Practice maps keep their alternating colours, having no
markers to clash with.

**Starting a race does not arm the quad**, so the OSD carries a `NOT ARMED`
warning through the countdown and beyond until it is. A disarmed quad on the
ground is visually identical to an armed one nobody is flying, so the failure
mode was a clock running with no explanation.

**The reset mode selector and "to start line" are disabled during a race**
(`SceneView.setRacing`), because neither means anything then. **The flight
recorder moved to Settings -> Diagnostics**: it is the tool for producing a
recording to compare against a Blackbox log, set up deliberately, not read while
racing.

**A disabled control has to look disabled.** Start race was correctly refusing
clicks on a map with no course, but nothing styled `:disabled`, so it read as a
button that silently did nothing — worse than one that is obviously off. There
is a global `:disabled` rule now and a check asserting the opacity, not just the
`disabled` property.

**Checkpoint markers tint green/red** by which side of the plane the quad is on,
via a `uTint` uniform rather than a rebuilt mesh. The gate arrow is gone — it sat
on top of the thing a pilot aims at and said what the colour now says quietly.

**A respawn voids its lap** (`race.invalidateLap()`, wired to `flight.onReset`),
or a reset at the right moment is a shortcut. Invalid laps also break a
best-of-three run rather than being skipped over.

**The flag is a one-sided plane crossing**: go past the pole, this way, on this
side, within `passWidth`. Same test a gate uses.

It was a swept angle first — inside a radius, turn 270 degrees the right way —
and Gilboa found it both unclear and unpassable. Unclear because a circle drawn
on the ground says "fly this shape" when the shape was never the point.
Unpassable because flying round the drawn ring strayed outside the radius, which
silently reset the sweep, so it never completed however many laps he flew. **A
rule you can satisfy and still fail is worse than a hard one.**

Direction and side still matter, so circling the pole completes it only if the
circle passes on the required side — tests for both halves, plus wrong side, too
wide, and backwards.

**Race OSD and next-gate marker (2026-08-30)**, all three from Gilboa flying it:

- **Timing had to be on the video.** In fullscreen the picture is all there is,
  so a lap time in a panel underneath does not exist. `src/osd.ts` overlays
  clock, lap, next checkpoint, last lap, battery, altitude and speed on the
  stage — which is also what goes fullscreen, so it comes along.
- **Nothing said which gate was next.** `Renderer.setNextCheckpoint()` outlines
  the checkpoint itself — a gate's aperture with an arrow through it, a flag's
  circle with direction chevrons — unlit and depth-test off so it shows through
  the gate's own bar. Deliberate cheat: a HUD element in world space.

  The first attempt floated an arrowhead *above* the gate and Gilboa's verdict
  was that it was unclear, which it was: a shape in the air names no gate, shows
  no aperture and gives no direction. Fixing it also turned up a swapped axis —
  the across-aperture vector in render space is `(dirN, dirE)`, not
  `(dirE, dirN)`, and the wrong one drew the frame across the direction of
  flight, a skewed sliver rather than a rectangle.
- **The stick check now turns at the pilot's real rate curve** rather than a
  made-up constant, with deg/s and rpm beside it, so it verifies the rates too.

That last one exposed a real bug: `level()` reset the matrix but not the frame
clock, so returning to the Instruments tab snapped the model through a large
rotation on the first frame. Caught because the rate test was not monotonic.

**Two browser-check flakes worth remembering (2026-08-30):** the page's own rAF
loop clears the checkpoint marker every frame while no race is running, so a
test that sets a marker and *then* waits for a frame loses the race — set it
inside the frame, immediately before drawing. And the failsafe check raced the
one-second device rescan, since headless here can see a real radio; it now
deselects repeatedly until the disconnected state is actually observed.

**Agreed 2026-09-01, done 2026-09-06 — see Containers on the box below.**
The box's servers are bare background processes, so a reboot takes the sim and
the collection down silently — worse than it used to be, because a dead page is
obvious and a stopped collection is not. Gilboa's call: this over backing up
`sessions.jsonl`, which he does not consider critical yet, and both after the
current round of features. Three things the future container must get right, all
of them already learned the hard way here:

- **`data/` is a mount, not a layer.** The whole point is that a rebuild does
  not take the collection with it — the same property `/XD data` buys the
  robocopy today.
- **COOP/COEP must survive whatever serves it.** Lose them and the 1 kHz ticker
  falls back to a timer, quietly, and the page still works well enough that
  nobody reports it.
- **Port 5181 must not be published.** The admin view has no password; its
  protection is that the tunnel does not forward that port. A `-p 5181:5181` on
  a host with any other route in would undo that in one character.

**Next, roughly in order:**

1. **Map generation** — still outstanding, and now less pressing: four
   hand-built race maps landed 2026-09-01 (thrust line, circle, 180s, plus the
   original), so the shape of what a generator would produce is at least known.
2. ~~**Respawn from the last gate passed.**~~ Done 2026-11-13: a third reset
   mode, "last gate passed" (`src/race/respawn.ts`). In a race it puts the quad
   on the ground 3 m past the last checkpoint cleared (a flag: on the passing
   side, half the pass width out), facing the next one, pushed clear of
   scenery; the lap is voided like every respawn. Outside a race, or before the
   hole shot, it falls back to in place. Checked on all 97 race checkpoints.
3. ~~**Motor sound.**~~ Done 2026-09-01 — see Sound below.
4. ~~**An OSD**~~ — done 2026-08-30.
5. **Lens distortion.** The projection is rectilinear where real FPV cameras are
   wide and barrel-distorted; currently mitigated by keeping the FOV modest.

**The fine-tuning loop, which is now the standing process:** more logs arrive ->
`npm run identify` for airframe parameters -> `npm run replay` for the rate
comparison -> read the gain/lag/shape decomposition, not the RMS. Everything
needed is in the repo and needs no human in the loop except to fly.

**What would actually move the remaining gap**, in order:
1. A thrust-stand run on a Gemfan 51377, or motor efficiency data for the 2107.
   That splits propeller drag from motor loss, which no flight log can.
2. Anything that explains pitch. Its inertia fits at under half of roll's on a
   square frame, and it is the worst axis for gain. Same unknown, probably.
3. ~~Anti-gravity.~~ Done 2026-11-13; a small, consistent improvement only.
4. Gilboa flying the sim with the TX16S and saying what feels wrong. The metrics
   are a proxy; the brief is about feel. If the two disagree, feel wins.

**How to verify a browser change without a human:** `npm run check:browser`,
which is the M0 technique packaged — headless Chrome with
`--remote-debugging-port`, driven over CDP from Node (22 has a global
WebSocket), collecting `Runtime.exceptionThrown` and `Log.entryAdded`, then
reading state back out of the page rather than assuming silence means success.
Do not use `--dump-dom --virtual-time-budget`: the rAF loop and the 1 kHz ticker
never let virtual time idle and Chrome hangs. `SCREENSHOT=/path/x.png` on that
command captures the page.

## Page layout for visitors (2026-08-29)

Five numbered sections in the order a pilot needs them — device, mapping, FPV
view, rates, instruments — with raw axes and the jitter test folded into a
collapsed Diagnostics block at the bottom. They still work; the elements keep
their ids so every binding in main.ts is untouched, and a closed `<details>`
still has its children in the DOM.

Renumbering touches three places that reference section numbers: the start-here
paragraph in index.html, and the uncalibrated-throttle notice in main.ts. Grep
for `· Channel` before assuming a renumber is complete.

The same trap caught the 2026-09-02 rename: "FPV view" became **Sim** and moved
tabs, and the start-here paragraph still sent a new pilot to "3 · FPV view",
which by then was neither numbered 3, called that, nor on that tab. It also
still pointed at "4" for rates, which had moved to Instruments some time before.
**Grep for a section's name, not only its number.**

Also removed: a `console.log` that dumped the whole jitter result on every run.
`__fpvsim` was already compiled out of production by `import.meta.env.DEV`,
confirmed by grepping the built bundle for it.

## Pitch is nose-down positive (2026-08-29)

Every pilot in the feedback round had to invert pitch by hand. That settles it
as a **convention** error rather than a preset one: the model used the aviation
convention, positive nose-up, where Betaflight and therefore every FPV pilot's
muscle memory has positive nose-down.

The control path — stick, setpoint, gyro, mixer — now runs in the pilot's
convention. The rigid body underneath keeps standard FRD, because every cross
product and quaternion integration depends on it, and `sim.ts` converts once
where the gyro enters the controller. `attitude.pitch` stays nose-up positive,
because that is what an artificial horizon means.

**Both negations are load-bearing.** The gyro negation in sim.ts and the mixer's
negative pitch coefficient close the same loop; removing either alone makes the
pitch axis diverge — 1894 deg/s replay error, and I tried it. Removing both
restores the old convention. There is no middle position.

Three things this cost, each worth remembering:

- **The sign tests could not catch it.** They all compare an achieved rate
  against a setpoint, which passes under a whole-model flip. There are now
  tests that fly the quad and check *where it goes* — and one that starts from a
  raw axis value of -1 and goes through `computeCommands`, which is the only
  kind that could have caught the original report.
- **`tools/replay.ts` seeds `sim.omega` directly from the log**, and omega is
  FRD (nose-up positive) while a gyro channel is nose-down positive. Missing
  that flip doubled the pitch replay error while leaving roll and yaw untouched,
  which is exactly the signature to look for.
- **I flipped the mapping preset twice**, once by reasoning "stick away is
  negative and nose-down is positive, so they agree" — which has the arithmetic
  backwards. Forward stick reads -1 and must produce a *positive* command, so
  pitch is inverted, like throttle. Fly it; do not reason about it.

Storage bumped to v2 with a no-op migration: the flip in the model and the flip
in the fix cancel, so a pilot's hand-set invert is still correct. The bump
records that this was checked.

## Stick presets are a guess (2026-08-29)

Gilboa had to tick invert on pitch by hand or forward stick flew him backwards.
The flight model is not at fault and is self-consistent — positive pitch command
is nose-up, asserted by a test, and the pitch negation in `logio.ts` is
reader-only and never touches live input. The **mode presets** were wrong:
pitch had `invert: false` where a stick axis reads negative pushed away, exactly
as throttle does, and throttle had always been `invert: true`.

Flipped in all four modes. That is one Radiomaster rather than a survey, so if
another radio contradicts it, believe the radio: `Detect` reads the direction
the pilot actually moved and is the only authoritative thing here. EdgeTX
applies the stick mode in the radio and emits AETR, so the preset axis *numbers*
are frequently wrong too.

## Hosting for other pilots (2026-08-29)

Gilboa wanted 2-3 pilots to try it remotely. It is entirely client-side —
verified, no network calls of any kind, six files and ~170 KB — so the host does
nothing per pilot. Three things had to be fixed first, all of them silent:

- **Vite blocks tunnel hostnames.** It answers only to localhost and bare IPs
  unless told, and skips that check only over HTTPS; a tunnel arrives over plain
  HTTP with the public hostname. Confirmed by curl: `403 Blocked request`.
  `preview.allowedHosts` now allows `.trycloudflare.com`, overridable with
  `FPVSIM_ALLOWED_HOSTS`. Not `true` — Vite's docs call that a DNS-rebinding
  exposure.
- **`poll()` called `navigator.getGamepads()` unguarded** at 1 kHz. Chrome does
  not expose the API on insecure origins, so sharing over plain http on a LAN
  threw a thousand times a second. Guarded, with `GamepadPoller.apiAvailable`
  so the UI can tell "no radio" from "this browser will never show you one".
- **Degradation was legible only as a pill.** `isolated: no` means nothing to a
  visiting pilot, so there is now a banner in words for a missing Gamepad API,
  for lost isolation, and for the first-run dead end where an uncalibrated
  throttle reads 50% and arming is refused for a reason that sounds like the
  pilot's fault.

`tools/browser-check.mjs` now takes any URL. The deep checks need the dev-only
debug handle; against a production build it degrades to a smoke test and reports
isolation as a warning rather than a failure, since that is the host's property
and not the build's.

**Measured 2026-11-13** (`tools/jitter-headless.mjs`, table in
`docs/DEVELOPMENT.md`): the `setTimeout` fallback keeps 1 kHz on average but in
bursts every ~6 ms (tick sd 2.18 ms against 0.073, mean lateness 2.8 ms against
0.33), so sticks are effectively read every ~6 ms. Worse by about one radio
report, not unflyable.

## Deployed on the Windows desktop (2026-08-29)

**Superseded 2026-11-11: the deployment moved to the Optiplex, see "Deployed on the
Optiplex" below.** The old box (192.168.7.54) is retired; the rest of this
section is history, and its cmd-syntax commands do not work on the new box.

`./deploy-windows.sh` with `SSHPASS` set. Same host as genius-invester
(`<windows-user>@192.168.7.54`), destination `C:\Users\gilbo\fpvsim`,
serving **127.0.0.1:5180** for a Cloudflare tunnel to point at.

**The box has no Node and does not need one.** The Mac builds; Windows serves
the built files with `tools/serve.py`, stdlib only. Cloning the repo there
would not help — it would deliver TypeScript that nothing on that machine can
compile.

Not `vite preview` either, for two reasons: it needs Node, and it gates on the
Host header, which is the thing that would break a tunnel. `serve.py` does not.

Two Windows-specific traps, both handled in that file and worth keeping:

- Python takes MIME types from the **Windows registry** and can return
  `text/plain` for `.js`. A module served as text/plain is refused by the
  browser and the page silently never starts. The extension map is explicit.
- `start /b` from an SSH session dies with the session. `start-fpvsim.bat` uses
  PowerShell `Start-Process`, which detaches properly.

And one deploy trap: `scp -r` **nests** a directory when the destination exists
and **unpacks** it when it does not, so leaving the previous run's staging
directory behind changes the layout of the next deploy. That is how a stray
`C:\Users\gilbo\fpvsim\fpvsim` appeared. The script now clears staging first.

Verified end to end by tunnelling `ssh -L 5181:127.0.0.1:5180` and running
`node tools/browser-check.mjs http://127.0.0.1:5181/` against the live
instance: isolated, atomics ticker, scene drawing, no page errors.

Now binds **0.0.0.0** so the LAN can reach it, with a firewall rule
`fpvsim 5180`. But a LAN address is not a trustworthy origin: gamepads are inert
and COOP/COEP are *ignored regardless of what the server sends*, so it is for
looking at, not flying. The page's warning blames the origin rather than the
host for exactly that reason. `localhost` is trustworthy, so
`ssh -L 5180:127.0.0.1:5180` gives a fully working page where the LAN address
does not.

The server process runs as **python3.13**, not `python.exe` — `tasklist` and
`Get-Process python` both miss it. Find it via
`Get-NetTCPConnection -LocalPort 5180`.

**Per-pilot state** lives in localStorage: `fpvsim.mappings.v1` (per device id),
`fpvsim.tune.v1`, `fpvsim.scene.v1` (FOV, camera tilt, map, reset mode),
`fpvsim.tab.v1`, and since 2026-08-31 `fpvsim.pilot.v1` and
`fpvsim.telemetry.v1` — see Usage collection below. The last of those was added 2026-08-29 — camera tilt and FOV were
being reset on every reload, which is exactly the kind of friction that gets a
tool abandoned rather than reported. Note that localStorage is **per origin**,
so a pilot who sets up on the LAN address and then moves to the Cloudflare one
starts over.

**Measured load**, 30 s with a headless client flying: server 0.016 CPU-seconds
(0.05% of one core) and 25.7 MB; client 1.8% of a core in script, 6.1% across
all tasks, 2.6 MB heap. The server does nothing per visitor beyond handing over
80 KB once.

~~**Known limitation:** it is a bare background process, so it does not survive a
reboot.~~ It did not, on 2026-09-06. Containerised the same day — see
**Containers on the box** below.

## Usage collection (2026-08-31)

Gilboa wanted to see who is actually flying the thing he lent out: which
profiles exist, what rates and PIDs they use, which maps and for how long. So
**the page is no longer purely client-side**, and that was the whole design
constraint — it had been a deliberate property, defended in `docs/DEVELOPMENT.md`, rather
than a gap.

The shape: `src/telemetry.ts` accumulates a session summary and POSTs it to
`/api/session` (relative, so no third party); `tools/serve.py` grew a `do_POST`
that appends a line to `data/sessions.jsonl`; `tools/admin.py` reads them back
as one page on **127.0.0.1:5181**. Settings has a toggle, on by default, and an
optional pilot name beside a random id in `fpvsim.pilot.v1`.

Four things worth keeping:

- **The tunnel makes every visitor local.** Cloudflare connects to 127.0.0.1, so
  a "is the client localhost?" check on 5180 would have admitted the internet,
  and a secret path there would be carried by the tunnel like everything else.
  The admin view's access control is that the tunnel forwards 5180 and only
  5180, so 5181 has no route from outside whatever it binds. An address, not a
  secret — and there is no password on that page, so the address is the whole
  of it.

  **Bound to 0.0.0.0 since 2026-08-31, at Gilboa's request**, so it answers on
  `192.168.7.54:5181` from the house network (firewall rule `fpvsim admin
  5181`). That widens it to everything on that LAN, which is a decision about a
  home network rather than a general one. `--host 127.0.0.1` on `admin.py`, or
  passing `127.0.0.1` to the bat, puts it back to the box plus an `ssh -L`. The
  page is read-only, so what is exposed is the data, not the collection.
- **`robocopy /MIR` would have deleted the collection on every deploy.** The box
  now holds state for this app where it previously held none, which is exactly
  the assumption the old comment in `deploy-windows.sh` was written on. `/XD
  <dest>\data` is load-bearing; verified by posting a record, deploying twice,
  and finding it still there.
- **Whole summaries, resent, deduplicated by session id.** A lost beacon then
  costs nothing and the reader takes the newest rather than summing — summing
  would multiply a flight by the number of heartbeats it survived. `send()` also
  skips an unchanged summary, which is what stops `pagehide` and
  `visibilitychange` from each leaving a copy: they both fire when a tab closes,
  and the first end-to-end run put two identical records in the file.
- **Do not edit `sessions.jsonl` with PowerShell.** `Set-Content -Encoding utf8`
  writes a BOM, and a BOM on the first line makes that line unparseable while
  the file looks perfectly normal in an editor — the admin page went from one
  pilot to "1 unreadable line" for exactly that reason. The box has python;
  use it. `admin.py` now reads `utf-8-sig` so the same mistake is survivable.
- **The deploy's restart step no longer returns.** The bat detaches its servers
  with `Start-Process`, and with two of them the SSH channel stays open behind
  them, so the deploy hangs *after having already succeeded* — the confusing
  kind of failure. Redirecting the remote output does not help; it was tried.
  The script now backgrounds that call and cuts it loose after 8 s, which is
  safe precisely because `Start-Process` detaches (the servers were still up
  after the first hung run was killed). Verification is a separate connection,
  so what it reports is the box's state rather than that call's exit code.
- **Names are stored exactly as typed and escaped only on the way out.**
  Sanitising on the way in would have hidden the fact that the admin page is
  where a `<script>` in a name would run. There is a check for each half.

Armed seconds, not page seconds. The counter is in the tick behind
`flight.sim.armed`, so a tab left open all afternoon reports nothing.

A trap when checking that: headless has no radio, so the failsafe disarms the
model on the very next tick and the counter correctly reads zero. The browser
check holds `poller.connected` true for the measurement, or it would be
measuring the failsafe.

## The demo video (2026-11-11)

A 40 s demo of NacoSim on the T14 and the TX16S is on the `/rc` page ("Watch it"):
`public/nacosim/demo.mp4` (720p, 6.7 MB) and `demo-poster.jpg`. It is cut from four
of Gilboa's five iPhone clips (in `~/Downloads`, not in the repo; the fifth,
`IMG_7561`, is a glare-washed TX16S menu and was not used) by `tools/demo/build.py`
with a soundtrack synthesised by `tools/demo/music.py` (120 BPM, so every cut is on
a beat; the three gate beeps sit where the radios really beeped; the radios' own
audio is almost silent). The phone footage is **HLG HDR**: it is tone-mapped with
zscale + tonemap, or it comes out flat. Gilboa asked for **no version number and no
repository address on the end card**: keep it that way when re-rendering. The
full-quality master and an 18 MB share copy are in `~/Downloads`
(`NacoSim-demo.mp4`, `NacoSim-demo-share.mp4`); 30 MiB is the upload limit for
sending a file into a conversation.

`serve.py` now answers **byte ranges** (206): Safari and iPhones will not play a
`<video>` without them, and every browser needs them to seek. They are not counted as
downloads. `check:rc` asserts the video answers a range request.

## Counting visits and downloads (2026-11-11)

`serve.py` writes one JSON line per page visit (`/`, `/web`, `/rc`) or completed zip
download to `data/events.jsonl`, and `admin.py` (port 5181, the "who is flying" page)
shows them in a "Radio package and site visits" section: downloads by file, visits by
page, the last 14 days, countries, and how many people who opened `/rc` downloaded.
`npm run check:events` is an end-to-end test (the real server on a free port); it was
mutation-checked (raw addresses stored, health checks counted: both caught).

Decisions, with Gilboa: **a salted one-way hash of the IP, plus Cloudflare's country**,
not the address. The visitor is `HMAC-SHA256(data/.salt, ip)[:12]`: stable across days
(so unique-visitor counts work) but not reversible, and not testable against a guess
without `.salt`. No address, user agent or referrer is stored. The front page and the
download hint say so; if what is stored ever changes, change that text.
- The real address is `CF-Connecting-IP` when it is a valid address, else the socket
  address. Forgeable by anyone who reaches the port directly: fine for counting, never
  an access control. The tunnel does not run on the Optiplex (no cloudflared there), so
  the socket address behind it is not the visitor's; the header is what matters.
- **Not counted:** requests from the box itself with no Cloudflare header (the
  container health check polls `/` every 30 s and would be most of the file), HEAD,
  404s, assets, and downloads that did not finish. **Flagged `bot`** and left out of the
  page's numbers: crawlers, curl/wget/python/node and the like, by user agent. So
  `rc-check` and my own curls show up as bots, never as visitors.
- "Unique" is a distinct hash: one person on two networks is two, two people behind one
  shared address are one. The admin page says so.
- Do not run `browser-check` against the live box (it adds test records to the real
  usage collection); `rc-check` is GET-only and is safe.

## Sound (2026-09-01)

Synthesised, not sampled (`src/audio.ts`). Four oscillators, one per motor, at
blade-pass frequency (`rpm/60 x blades`) with a few harmonics, through a lowpass
that opens with load, plus band-limited noise for the disc and airspeed. The
beating between the four as the mixer splits them is the sound; one tone at mean
rpm is a hair dryer.

**"Off is exactly like now" was the requirement, so off closes the
AudioContext** rather than muting it — no graph, nothing on the audio thread,
one property check per rendered frame. There is a check asserting `state ===
'closed'`, zero oscillators, and `update()` still safe to call.

Nothing audio touches the 1 kHz tick: a crash sets a flag there and the render
loop builds the voices. `update()` runs at 30 Hz with `setTargetAtTime`
smoothing, so the update rate is inaudible.

Three things worth keeping:

- **Browsers will not start audio without a gesture**, and a pilot flying from a
  radio may never make one. The context is built on the first pointerdown or
  keydown, and the Settings text says so rather than leaving a silent toggle
  that reads as broken.
- **Headless needs `--autoplay-policy=no-user-gesture-required`.** Without it the
  context stays suspended and every sound assertion passes vacuously.
- **A parameter read is not a hearing test.** `audio.debug()` says the graph was
  *asked* for 1 200 Hz, which is just as true of a graph that is silent or
  clipping. `tools/sound-preview.mjs` taps the mix in a real browser and writes a
  WAV — that is what `FlightAudio.output` is exposed for.

**The gong (2026-09-01):** hitting a gate, a flag pole or a cube plays
`src/assets/gong.m4a` — Gilboa's file, stripped of the video track it arrived
in and down to 39 KB of mono AAC — on top of the crash bang rather than instead
of it. Fetched and decoded only once an AudioContext exists, so a page with
sound off never downloads it.

`FlightSim.obstacleImpact` is what triggers it: impact speed against scenery
this step, zero for the ground. The model is the only thing that knows the
difference between hitting a gate and landing, and the OSD should not have to
guess.

**The cooldown is the whole feature.** Contact against a post persists for
1 368 ticks — measured — so without one a single gate strike is 1 368 gongs.
It is 1.5 s rather than something shorter because the sample rings for 4.7 s and
two of them half a second apart is mud. There is a check that a single
collision fires exactly one strike, and another that the ground fires none.

**Checkpoint chimes (2026-09-01):** a gate, a flag and a completed lap each have
their own blip, queued from the tick by comparing `Race.crossings` /
`Race.lapsCompleted` — monotonic counters that never reset, so noticing a
crossing is a comparison rather than a subscription, and the tick allocates
nothing. A lap wins over the gate that completed it; they land on the same
crossing and two sounds at once is noise rather than feedback.

**The first pitches were wrong and the mix proved it.** A gate at 1 568 Hz and a
flag at 1 244 sat straight on top of blade pass at full throttle (~1.4 kHz with
harmonics above), so in the recording the chime was indistinguishable from the
motor sweeping past the same note. They are 2 349 / 1 760 / arpeggio now, with a
6% downward glide — a dead-steady tone reads as part of the motor noise, a
falling one reads as an event. Measured in the WAV: they now stand 5-30x above
the rotor band depending on throttle.

A trap when checking it: the page's own render loop calls `update()` at 30 Hz
with the live model, so any before/after measurement that yields to the event
loop is a race and gets overwritten. The mapping check feeds a stand-in
telemetry object and then *blocks* the main thread while the ramp settles — the
audio thread keeps running, so the reading is of what is actually heard.

## Four more maps (2026-09-01)

`TRACKS` is now `[raceField, thrustLine, circleTrack, oneEightyTrack,
freestyle]`. Race vibes (was "Race — six gates"), plus three new race courses,
plus Freestyle (was "Circuit"). Open field and Gate run are gone — the first was
an empty scene, the second is what the thrust line now does properly and times.

- **Thrust line**: 20 gates over 266 m, a pole to turn round, 20 back on a
  parallel line. One lap.
- **Circle**: 20 gates round a 60 m circle, each facing along the tangent, so a
  lap is the circle. A mast at the centre, because without one fixed feature a
  circle and a spiral look the same.
- **180s**: two combs of ten gates 12 m apart, direction alternating, so the
  course is nothing but turnarounds. The second row is ordered so the transit
  between rows keeps its direction rather than adding an eleventh turn.
- **Freestyle**: the old circuit plus ladders (gaps as windows), chimneys (open
  shafts on legs, dive in the top and out the bottom) and arches.

**One aperture everywhere, 3.96 x 3.05 m** (`GATE_HALF_W`, `GATE_HALF_H`), race
and freestyle alike, with the frame proportioned round it — the whole gate
scales with those two numbers, and `GATE_UP = GATE_HALF_H + 0.53` keeps the
bottom of the opening half a metre off the grass however the aperture changes.
The frame is tube throughout: uprights banded yellow/white like the flag poles,
rails drawn with `MeshBuilder.rod` (a cylinder between two arbitrary points —
`cylinder` is vertical only, and a gate's rails run at whatever heading the gate
faces). Rails are the **same radius as the posts** and run post-axis to
post-axis, which is what removes the seam: the post's end cap ends up inside the
rail's surface. They also sit clear of the aperture — top rail underside at the
top of the opening — so the hole a pilot sees is the hole the timer uses.

Contact is unchanged by any of that: a rail is still a run of AABBs, one for an
axis-aligned rail and three for a diagonal.

It went through three sizes in an afternoon, all on Gilboa flying it: MultiGP's
exact 5 ft square at his request, doubled when that read as slots rather than
gates, then 30% wider still. **Recorded as "twice MultiGP, 30% wider than
square" rather than relabelled**, with checks on both numbers: the shape is the
standard one, the size is a concession, and a silent drift in either would
change every lap time here.

The lesson from doing it three times is that the *marker* never needed touching.
It is built from the checkpoint, so it traced each new aperture for free — and
there is now a check asserting that, because "it happens to share the numbers"
holds only until someone hard-codes one.

Doubling it also needed the centre height to move — at the old `GATE_UP` the
bottom bar would have been under the grass. There is a check for that now
too, which is the kind of thing that only becomes possible to get wrong once a
size is a variable.

Things that came out of building it:

- **Renaming a map needs a migration, because the stored setting is the name.**
  `RENAMED` in scene-view.ts maps the two old names forward. Storing by name is
  what made this a two-line table instead of the silent repointing an index gave
  twice before.
- **All four race maps go through one `raceScenery(m, obs, course)`.** The
  drawn-vs-timed check now runs over every race map — 90 checkpoints — rather
  than the one it was written for.
- **`raceGate` snapped to an axis, and read its direction out of
  `sixGateCourse` by index.** Both were invisible while there was one race map
  with axis-aligned gates. On the circle every gate faces a different way, so
  every one was drawn facing the nearest axis — which is why Gilboa saw the
  next-checkpoint marker "tilted" relative to the gate. **The marker was right
  and the gate was wrong**; they now share one definition of across, `(dirN,
  dirE)` in render space. The old check measured *distance* to the nearest post,
  which is halfWidth at any angle and so passed throughout; there is now one
  that asks where the posts actually are.
- **Splitting a beam into collision boxes is not free.** Five boxes per bar took
  the busiest map to 15 us/step. An axis-aligned beam is exactly one box and
  only a diagonal one needs three, which halves it — and there is now a
  performance check that loads each map's obstacles rather than measuring an
  empty sim, because adding scenery is the easiest way to spend the tick budget
  without noticing. Worst map is 8.3 us, 0.8% of the tick.
- **An arch cannot be built from axis-aligned boxes**; `quadColored` takes
  arbitrary corners, so the drawn surface follows the curve and collision stays
  one AABB per segment. Contact does not care what it looks like.
- **41 checkpoints means 43 table columns.** The results table needed a
  scrolling wrapper, or the panel and the page grow sideways. A long course was
  not a case the table had ever seen.
- The headless screenshot tool wants `camera.tiltDeg` **negative** to look down —
  positive is up, as a real FPV camera is tilted. And CDP's screenshot `clip` is
  in page coordinates, so `scrollX/scrollY` have to be added back after a
  `scrollIntoView`.

## Finish OSD, the strikethrough, and the page furniture (2026-09-01)

**Every lap came back struck through and Gilboa asked why.** The timer was not
inventing it — a browser check now flies a clean race through the page with
nothing to hit and asserts zero invalid laps — but nothing *said* why, and in
fullscreen the table with the legend does not exist. A lap is voided only by a
respawn, so `Lap` carries `respawns` now and both the table and the OSD say
"✗ 2 respawns" rather than just striking the row out. A crash respawns
automatically, which is the case a pilot does not connect to a void lap.

**The result goes on the video** for nine seconds after the last gate: hole
shot, each lap, best, best three, total — and no splits, because the panel
underneath is where a race is studied and the video is where one is finished.
Built once on the edge into `finishedAt` rather than rebuilt at 30 Hz.

**The header lost three pills.** `ticker:`, `isolated:` and `polls:` were
developer instrumentation shown to visiting pilots, who read "isolated: no" as
something they did wrong and "polls: 61,204" as nothing at all. The banner
already says both in words when they matter. They live on
`document.documentElement.dataset` now so `check:browser` can still assert them
against a production build, where there is no debug handle — that is the whole
reason they are not simply gone.

Also: Breaking Carbon's logo hard right in the header (`src/assets/`, bundled by
Vite, `mix-blend-mode: screen` so white-on-black artwork does not read as a
plate), an Instagram footer, and a **drawn SVG quad favicon** — there is no
quadcopter emoji, and a helicopter on an FPV trainer is the wrong aircraft.

**Cubes on Race vibes** (`cube()` in track.ts): four square openings from the
same tube as the gates, side = the gate's *height* so a face is as tall as a
gate and noticeably narrower, which is what stops it reading as a gate with
extra sides. One single, one two-storey, either side of the course.
**Deliberately not checkpoints** — there is a check asserting the course is
still nine — so a line through them can be found by flying before anything is
timed through them.

Two checks fixed while in there, both of which had been quietly wrong:

- **The quad-view direction checks drove the model on `performance.now()`**, so
  the angle depended on how fast the machine drew: 40 frames turned 100 degrees
  on a good run and 240 on a slow one, which failed as an apparent reversal.
  They drive a synthetic clock now, and 12 frames of 16 ms at 500 deg/s is
  exactly 96 degrees on any machine.
- **`/\s+/` inside a template literal bound for the page is `/s+/`.** One
  backslash is eaten by the literal, so the check's footer text had every "s"
  replaced with a space and read "naco.fpv im by". Cosmetic here; the same slip
  in an assertion would not be.

## Cubes on the course, and a checkpoint you drop through (2026-09-01)

Race vibes now routes through both cubes, which needed the checkpoint model to
grow a dimension it had assumed away since the first gate.

**`Gate.dirU` makes a checkpoint a horizontal plane.** Zero — the default — is
the gate everyone means: a frame flown through sideways. ±1 is the open top of a
cube, dropped through. The crossing test used to assume a horizontal normal and
hard-code across-and-up as the in-plane axes; both now come from `planeAxes()`,
which the renderer's marker imports too, so the marker traces the plane the test
uses. That was already the rule; it is now the same function.

**`Gate.frame: 'none'`** says the scenery is already standing and this
checkpoint only names an opening in it. Without it the map drew a gate frame
inside the cube it belonged to.

The route, all of it Gilboa's: off gate 2, climb and **drop into the single cube
through its open top**, out through the west face. Off gate 5, **into the double
cube at ground level through the face nearest the course, up the shaft and out
of the top**, then across — in through the upper storey's north face and out its
south side, then round and north through the ground storey — and only then the
pole that stands on gate 5. Sixteen checkpoints.

Descending the shaft you had just climbed was the first version and Gilboa cut
it after flying it: it read as a repeat of the move already made. Going *across*
both storeys instead is a different problem each time.

**Cube panels are `CUBE_HALF = GATE_HALF_H * 1.2`**, so an opening is 3.66 m
square against a gate's 3.05 m of height — larger than a gate on purpose,
because a cube face is taken at an angle far more often than a gate is, and the
top one is entered blind.

Three things fell out of it:

- **`cubeFace` needs the wall and the direction separately.** Conflating them
  put the entry plane on the *far* wall, so the cube could be "entered" by
  flying past it. Entering and leaving by the same face is the whole point and a
  single heading cannot express it.
- **The marker tint ignored the vertical.** `ahead` was a horizontal dot
  product, which is identically zero when dirN and dirE are, so every cube floor
  sat exactly on the boundary and the colour said nothing about the one
  checkpoint where the side you are on means above or below. It is
  `Renderer.markerTint()` now, so a check can ask it directly instead of
  counting pixels through a camera.
- **Checkpoint index stopped being gate number.** The blocks beside a gate count
  gates; the OSD was counting checkpoints. `Race.gateNumber()` counts only the
  ones that stand as gates, and a cube opening reads "CUBE DOWN" rather than
  "GATE 4".

**A block of cubes on Freestyle**: a 3x3 grid of one, two and three storeys,
joined side to side so the faces line up. Deliberately a block rather than
cubes standing apart — the interesting line is the one that goes through
several without coming out, and that only exists when they are joined. It took
the map from 201 obstacles to 333 and the step from 7.5 to 13 us, which is 1.3%
of the tick and is why that check measures maps rather than an empty sim.

**Strikethrough is gone from voided laps.** Gilboa asked twice — the second time
about the styling rather than the cause. A line through tabular figures is
exactly what makes them unreadable, and a voided lap still has a time worth
seeing. Dimmed, with the ✗ and the respawn count doing the work, in the table
and on the video alike.

## A lap is start gate to start gate (2026-09-01)

Gilboa: "a lap counts once you are back to the start gate (crossing it),
including finishing all 3 laps, it ends when you cross the start gate."

It did not. A lap completed on the **last** checkpoint, so the timed lap stopped
somewhere out on the course and the run back to the line was credited to the
next lap — and the race ended out there too, rather than at the line. Every race
in the world measures at a start/finish gate.

Now: the first crossing of checkpoint 1 is the **hole shot** and starts the
clock on lap 1; every subsequent crossing of it closes a lap and opens the next;
the race ends on the crossing that completes the last lap. So N laps take N+1
crossings of the start gate, and `holeShot + sum(laps)` is the whole race time —
which is asserted, because it is the arithmetic that says the model is right.

Consequences worth knowing:

- **The splits within a lap are no longer in checkpoint order.** A lap runs 2,
  3, … n, then 1. The results table builds its columns in that order; reading
  them off the course array would mislabel every column.
- **Every driver in the tests needed a closing pass.** Three laps is four
  crossings of the line, not three passes of the course. That caught four
  checks, which is the right number for a change to what a lap *is*.
- **The one-checkpoint flag tests now assert `crossings`, not `lap`.** On a
  course with a single checkpoint a lap needs two passes of it, which says
  nothing about whether the pass was legal — and legality is what those tests
  are about.

## The bot pilot, parked (2026-09-01)

Built, shown to Gilboa, and **taken out of the product on his call**: the Circle
looked right and everything else looked like an aircraft recovering rather than
flying. He was right, and a reference nobody should measure themselves against
is worse than no reference. Nothing reached the box — pilots never saw it.

**Kept**: `src/flight/autopilot.ts`, `tools/optimal-lap.ts`,
`tools/replay-video.mjs`, `tools/write-reference.mjs`, `npm run reference`.
**Removed**: the panel block, its styles, `src/race/reference*.ts`, and the
browser checks for them. The machinery is worth keeping; the half-good feature
was not.

Times reached, for whoever picks this up: Circle 11.29 s, Thrust line 22.07 s,
180s 71.52 s. Race vibes never completed — it stops at the cube drop-through.

**Why it looks wrong, as far as the diagnosis got.** These are the things a
better attempt should start from rather than rediscover:

- **The line is geometry, not a trajectory.** It is a spline through the
  apertures with a velocity profile bolted on, and nothing in it knows the
  aircraft has attitude. So the corner exists before the aircraft is pointing at
  it, and the controller spends every transition catching up. That is exactly
  what "flies weird" looks like from outside. The real formulation is
  time-optimal control over the actual dynamics (the drone-racing literature
  does this with complementary progress constraints and an NLP solver), and it
  is a different program, not a tuning of this one.
- **Tracking error, not thrust, is the binding constraint.** Peak cross-track
  error on the circle grows with speed — 2.5 m at 32 m/s, 3.8 at 36, 5.8 at 40 —
  against a 1.98 m aperture half-width. The aircraft misses the gate before it
  runs out of anything physical. Every "why not faster" question ends here.
- **Feedforward is built and switched off** (`ffWeight`, default 0). At full
  weight the numerically differentiated spline costs more in noise than it buys
  in lead. It is the right idea against the wrong line: differentiating a
  smooth *trajectory* would work, differentiating this one does not.
- **Pure pursuit cuts hairpins** unless the search window is bounded by arc
  length, and the approach-stub length is worth 15.9 s against 29.1 s on the
  same course, which is a sign the line generator is doing too much of the work
  that the optimiser should be doing.

Three bugs that cost real time and are already fixed, so at least they are paid
for: north-east-up is left-handed and every cross product in the attitude error
came out backwards; correcting along-track error as if it were cross-track
demanded 25 m/s^2 to fly at 12; and thrust-to-weight was assumed at 3.2 when the
model has **8.1** (hover 9 428 rpm against 28 046 at full throttle, thrust as
rpm squared — hover is 11% of maximum).

## Tracks as data (2026-09-04)

A track was a TypeScript `build()` function, so a new one was a pull request.
`src/render/track-spec.ts` is the same thing as JSON — a list of pieces and an
optional ordered course — and `trackFromSpec()` in track.ts turns one into a
`Track`. Gilboa's framing: keep it on the pilot's side, and when they are
confident, send it in or open a PR for a formal build.

**The format is not only convenience, it removes a bug class.** The invariant
this project keeps relearning is that drawn, solid and timed must come from one
source — markers over ground with no gates on it, and collision drifting from
the mesh, both came from two descriptions of one thing. In a spec there is one
entry per object and the loader emits all three, so a stranger's track *cannot*
get that wrong. There is a check that asserts exactly that on a generated track.

Decisions worth keeping:

- **NED with up positive, and compass headings.** The spec matches the physics
  and the course rather than the renderer, and the loader converts once. A pilot
  writing coordinates should not have to know that render z is minus north.
- **Generators, not flattening.** `gateLine` and `gateRing` keep a twenty-gate
  circle one line, and a generated ring is exactly round where a hand-typed one
  never is.
- **Validation reports everything, and clamps rather than trusts.** Editing JSON
  against one error at a time is whack-a-mole. Absurd coordinates are clamped
  (a mistake fixed quietly); five thousand pieces is refused (an attack
  stopped); an unknown version is refused rather than guessed at, because a
  format that reinterprets old data is how a track quietly becomes a different
  track.
- **A name collision with a built-in is refused.** Maps are stored and selected
  by name, so a duplicate would silently repoint someone at a different track —
  the same identity mistake as an index, wearing a different hat.
- **Stored specs are re-validated on the way *out*.** They were written by an
  older build with different limits, and localStorage is editable by anyone with
  a console open.
- **`SceneView` no longer owns the list.** It takes `tracks: () => Track[]` from
  the owner, and the selector's option values are names rather than indices —
  the third place that lesson has now been applied.

Client-side on purpose: there is no upload endpoint to secure, a work in
progress cannot break someone else's flying, and the review step is a message or
a PR rather than a bottleneck, because the track already works before it is
sent.

**Saving is gated on `checkTrack()`** (`src/render/track-check.ts`), which
builds the scene and asks whether it can be flown: start line clear, each gate's
centre clear, checkpoints far enough apart to be told apart, no opening in the
ground. Well-formed JSON is not the same as a flyable track, and the difference
can only be seen in the built scene — a piece and a checkpoint can each be
reasonable alone and end up inside one another.

**Not the machine pilot.** The obvious gate is "can the autopilot complete it",
and it is wrong: that pilot cannot fly Race vibes, so it would reject good
tracks and teach pilots to distrust the check. A narrower check that is right
always beats a broader one that is wrong sometimes.

Three things this cost, all worth keeping:

- **The rule is that the gate's *centre* is clear, not the whole aperture.**
  Sampling the edges failed Race vibes on its own cube openings, because a cube
  face is framed by the cube — the rails are at the edge by construction. A gate
  you can only take through the middle is tight, not broken; that is a warning.
- **A cube and a chimney are hollow**, so neither blocks a gate through its
  middle. Two of the first tests used them to "block" a gate and passed for the
  wrong reason. Use a pole.
- **There is a check that every built-in map passes the check imposed on
  pilots.** A rule stricter than the shipped content is a rule pilots learn to
  ignore, and it caught the aperture problem immediately.

## Gates are pieces, and the order is what makes a race (2026-09-04)

A gate existed only as a checkpoint, so a track could not carry a gate it did
not time, and nothing said that adding a course is what turns a track into a
race. `gate` and `flag` are pieces now, like a cube or a pole. Give one an `id`
and name that id in **`order`** and it becomes a checkpoint too; leave it out
and it is scenery you fly through for its own sake.

`order` names pieces **by id, not by position** — the fourth time that lesson
has been applied here, and the reason is the same as the other three: inserting
a piece would otherwise silently reorder someone's course.

`course` is still there for the generators, `gateLine` and `gateRing`, which is
the only way to say "twenty gates round a circle" in one line. Use one or the
other; both together is refused.

The UI offers **two examples** now, race and freestyle, because the difference
between the two kinds of track is one field and the pair says that better than
any hint text. The freestyle example deliberately *has* gates.

Three defects came out of finishing this, and none of them were visible as a
failing test — the feature had no tests at all when it was picked back up:

- **A course-based track saved and then would not load.** Normalising wrote an
  empty `order: []` onto every spec, while the order/course exclusivity rule
  fired on the field being *present* rather than on it saying anything. Since
  stored specs are re-validated on the way out of localStorage, this ate a
  pilot's existing track at load time rather than complaining when it was
  written — the silent kind. The rule now compares contents, and `order` is
  only carried when it names something. **A field that exists and says nothing
  is not a conflict.**
- **A gate's heading was not validated.** `"heading": "north"` reached
  `Math.cos` and produced a checkpoint at `dirN` NaN: a gate that can never be
  crossed, drawn at NaN, and perfectly reasonable-looking in the file. A flag
  piece's `side` was unchecked the same way, though the *course* form had
  validated both since the beginning — the new path simply did not inherit it.
  `passWidth` was going through unclamped.
- **One mistake produced two messages.** Ids are read off the pieces as
  written rather than the ones that survived validation, so a gate rejected for
  a bad heading still owns its id and the order does not also report it
  missing. An error pointing at the wrong thing is worse than no second error.

Also worth keeping:

- **An ordered gate is drawn once.** The piece loop skips gates and flags named
  in the order and lets `raceScenery` draw them from the checkpoint, so drawn
  and timed stay one object — the invariant the whole spec format exists for.
  There is a check that counts posts at a gate, because two frames in one place
  read as one and collide as two.
- **The two examples are shipped content and are checked as such.** Loading one
  and pressing Save is the first thing a new pilot does, so both are asserted to
  validate, to pass `checkTrack`, and to be timed and untimed respectively.
  Same argument as every built-in map passing the check imposed on pilots.
- **`racePanel.race.course` is stale on a map with no course, on purpose.** A
  `Race` always holds a course; `courseAvailable` is the guard and the Start
  button is what it disables. A browser check that asked the panel how many
  checkpoints the map had got five on a freestyle map and looked like a bug.
  Ask `scene.track.course` — the map — not the panel.
- **A backtick in a comment inside a template literal ends the string.** The
  browser check is built as one, and `courseAvailable` in prose cost a
  `SyntaxError: missing ) after argument list`. Same family as the `/\s+/` slip
  already recorded above.

192 flight checks and the full browser check pass.

**And the deployment check itself was broken.** `check:browser <production-url>`
advertises degrading to a smoke test against a built artefact, and had stopped
doing it: the handle-requiring blocks (the flying tab, the track editor,
fullscreen) had been added *above* the `hasHandle` gate, so verifying a
deployment died on `Cannot destructure property 'tabs' of globalThis.__fpvsim`
rather than bowing out. Confirmed pre-existing by stashing and re-running the
committed version against the same URL. The deep region now sits below the
gate, with a comment saying why it must stay there. **Verifying the deployment
is the one job that only works against production**, so it is the one path
nothing else would have caught — every routine run is against `npm run dev`,
where the handle exists and the gate never fires.

Also seen once and not reproducible: the first run after a server restart read
`ticker: (none)` and no radio pill, and the next run read `atomics`. The check
races the page's startup stamping of `documentElement.dataset`, so read a
failure there twice before believing it.

## Fullscreen on a phone (2026-09-04)

Gilboa: fullscreen does not work from a mobile browser. It did not, and the
reason is that `Element.requestFullscreen` was called unprefixed and unguarded.

**Safari on iPhone has no element fullscreen at all** — it offers it to `<video>`
and to nothing else — so the call threw and the button looked dead. Older WebKit
wants the `webkit` prefix. Three paths now: the standard method, the prefixed
one, and where neither exists a **CSS fallback** that pins the stage to the
viewport. The browser chrome stays, which cannot be helped, but the picture
fills the screen, which is the part that matters.

Details that are not obvious and are load-bearing:

- **`100dvh`, not `100vh`.** On a phone `vh` includes the space the address bar
  occupies, so a `100vh` stage is taller than the screen and the bottom of the
  picture cannot be reached.
- **The fallback needs its own way out.** There is no Escape key on a phone and
  the button that opened it is now underneath the picture, so it draws a close
  button on the stage.
- **The body must stop scrolling** underneath it, or a drag on the "fullscreen"
  view scrolls the page behind it.
- Orientation is asked to lock to landscape where the browser allows it, which
  is Android. A phone held in portrait is nearly useless for this and asking is
  free.

**Emulating the phone in the check needed both methods removed.** Chrome keeps
`webkitRequestFullscreen` as an alias, so deleting only the standard one tests
the *prefixed* path rather than the absent one — the check passed while
exercising the wrong branch until that was fixed.

Also: the sound check now samples until the parameter ramp settles instead of
reading once. Every audio parameter is a smoothed target by design, so a single
reading taken mid-ramp measures the ramp — one came back at 381 Hz on its way
to 1 145. Waiting for the context to be `running`, which was the previous fix,
was necessary and not sufficient.

## Freestyle hard (2026-09-03)

A sixth map, and the second with no course: towers of cubes three to six
storeys, poles from 4 m to 26 m, three round chimneys, five high gates and
three tall ladders. Laid out in three bands rather than a circuit — towers
north, chimneys and poles through the middle, the high stuff south — so a pilot
picks a direction and commits.

**The round chimney needed a new obstacle axis.** `Ring` had `'north' | 'east'`
because every tube so far was something you fly *through* horizontally; a
vertical shaft is something you drop down, and its wall is purely horizontal —
you can fall the length of the bore and only ever hit it sideways. `'up'` is now
a third axis, and `MeshBuilder.shaft` draws it (the whole mesh is authored
axis-aligned, so a rotation was not on offer).

There are checks for exactly that property: three upright shafts on the map,
dropping down one touches nothing, flying into its side does.

**One check failed for being right.** "Every race map carries a course and
freestyle carries none" counted maps, so a *second* freestyle map broke it. It
asserts the rule now — a map carries a course exactly when its name does not
begin with Freestyle.

Worst map is now Freestyle hard at 9.25 us over 315 obstacles, 0.9% of the tick.

## The flying tab is the picture and its settings (2026-09-02)

Gilboa: remove the text under "FPV view", move the sound button down with the
other controls, and call the section **Sim**.

All of it was right. Two long paragraphs explaining the maps sat above the
video on the tab a pilot opens *to fly*, which is the one place nobody is
reading — and the sound button had its own row above the picture, which made a
setting look like part of the flying.

`SceneView.addControl()` is the seam: it puts a control in the settings row
ahead of the crash flag and the frame-time readout, which are status rather
than settings. Appending to the end of the row instead put the button after
"0.07 ms/frame" and wrapped it onto a line of its own.

There is a check that the section is titled Sim, carries no paragraphs, and
that the sound control is inside the view's own control row and below the
canvas — because "we removed the text" is the kind of thing that comes back one
helpful sentence at a time.

## Containers on the box (2026-09-06)

The desktop rebooted and the sim did not come back, which is exactly what the
"known limitation" above said would happen. Two containers now, from one image,
`--restart unless-stopped`, matching the three services already on that machine.
`Dockerfile`, `.dockerignore` and `tools/win/docker-fpvsim.bat`;
`deploy-windows.sh` builds and restarts them instead of starting processes.

All three of the things that section said a container must get right were kept,
and each is asserted rather than assumed because each fails quietly:

- **`data/` is a mount, not a layer.** `.dockerignore` keeps it out of the build
  context too, so a rebuild cannot bake a stale copy of the collection beside
  the live one. Verified by deploying twice and finding the file still there and
  still growing (234 lines on 2026-09-04, 248 now).
- **COOP/COEP survive.** `serve.py` sends them itself rather than relying on
  anything in front of it. Verified on the response headers through the
  container, and by the browser check reporting cross-origin isolated with the
  atomics ticker against the live box.
- **5181 is published deliberately, not accidentally.** Gilboa's call was to
  keep it on the LAN as it has been since 2026-08-31. It is one named variable
  (`ADMIN_BIND`) with the trade-off written beside it.

**The access control moved and the old comment now lies.** `admin.py` documents
its bind address as the access control; inside a container it always binds
0.0.0.0 and the host's `-p` decides who can reach it. Both files say so now.
The admin container also mounts `data` **read-only** — the page only ever reads,
so making that structural means a bug in the reader cannot corrupt the
collection. Verified from inside both containers: one can write, the other
cannot.

**alpine, not python:3.12-slim, and not for size.** Docker Desktop's credential
helper needs an interactive logon session, so any build that pulls a base image
dies over SSH with "A specified logon session does not exist" — which is why
genius-invester builds through Task Scheduler (`docker_build.ps1` says so).
`alpine:3.20` was already on the box, `apk` needs no credential helper, so this
builds over a plain SSH connection. **If that base is ever pruned, the first
build after it has to be run from the desktop.**

Containers also killed the deploy hang: `docker run -d` detaches at the daemon,
so the restart step returns and its exit code means something. The
background-and-kill-after-8s hack is gone.

Four things I got wrong, all worth keeping:

- **`docker kill` does not test a restart policy — it defeats one.** Docker
  ignores restart policies for a manual stop or kill, by design, so the
  container stayed down and *would also have stayed down across a reboot* until
  `docker start` cleared that state. I took the sim down for about two minutes
  proving nothing. The boot path is evidenced instead by the three sibling
  containers coming back on their own after the 14:38 reboot with the same
  policy.
- **`kill 1` inside the container does nothing.** The kernel drops
  default-action signals for PID 1, so there is no easy way to fake a crash from
  the inside either.
- **I assumed that meant `docker stop` would hang for its ten-second grace
  period and reached for `--init`. Measured it: 1.8 s.** No fix was needed and
  none was made. Measure before adding machinery.
- **`timeout /t` needs a console.** Over SSH it prints "Input redirection is not
  supported" and returns immediately, so the wait before the health checks did
  not happen — the checks were racing the containers they were meant to be
  waiting for, and passed only because containers start fast. `Start-Sleep`.

**The healthcheck has to be overridden for the admin container.** The image's
own probes 5180, which is right for the page and wrong for a container listening
on 5181 — it failed three times and settled on "unhealthy" while the page was
answering perfectly well. Caught by watching the failing streak climb rather
than by trusting the first green `docker ps`.

## NacoSim on the radio (2026-11-11)

`edgetx/` is a small rate-mode FPV sim that runs **on an EdgeTX radio** as a
Lua tool, flown with the real sticks (Gilboa's Jumper T14, monochrome 128x64,
EdgeTX 2.10). Orthogonal to the web sim and the Velocidrone work: it shares no
code with `src/`. Install and tester notes are in `edgetx/README.md`; the
website offers it at `/rc.html` (built from `edgetx/` every time, see below).

Layout: `SCRIPTS/TOOLS/NacoSim.lua` (loop, menu wiring, logging) and
`SCRIPTS/NacoSim/` — `model.lua` (point mass + orientation, Betaflight rates,
no screen), `course.lua` (maps, gate crossing, 3-lap race), `view.lua`
(wireframe), `display.lua` (everything that differs per radio: size, fonts,
colours, how much to draw), `settings.lua` (sound, map, laps, tilt, rates,
Info; saved to the SD card with a format version, older files migrate, newer
ones are ignored). **Maps are files** (2026-11-11): `SCRIPTS/NacoSim/maps/<key>.map`, text, one
record per line (format in `edgetx/README.md`), parsed on selection, listed with
`dir()` and chosen in the Map setting; the choice is saved by file key, not by
position (settings format 5; every older file meant "oval"). Upright gates and
flags only. `tools/edgetx-map.ts` (`npm run edgetx:map`) converts a web-sim
course or a dumped `Course` JSON and verifies by reading the file back.
All of them are committed in `SCRIPTS/NacoSim/maps/` (decided 2026-11-11 after a
friend unzipping a build made elsewhere saw only Oval and Race vibes: the maps
had been git-ignored in `edgetx/maps-local/`, which only the zip built on this
Mac included). `maps-local/` remains for any map that must stay private. Macabim,
the MultiGP tracks and the README credit note: they are other designers' layouts.
Macabim was made by dumping the imported `Course` from the
`velocidrone-pilot` branch's `trackFromSaved` (a temporary `git worktree`), then
the converter. The flag rule is the web sim's `testFlag`: `across*side > 0`,
side +1 = pass on the RIGHT of the pole (the doc comment on `Flag.side` in
`course.ts` says the opposite; the code is the truth). Skipped: horizontal
gates (cube openings, the dive gate), obstacles, flag height.

**MultiGP maps (2026-11-11)**: `mgp-q2024-1/2/3` and `mgp-micro-2024`, from the
plain-JSON tracks in the Velocidrone library (only 7 of its 178 MultiGP-named
tracks are plain JSON; the other 171 use the game's newer encoded storage,
which the importer does not read and we do not try to break). Chosen for: no
dive gates, 15-18 checkpoints. **The importer did not know `DefaultMGPRF`** and
defaulted it to +z; every one of the four tracks flowed 15-25% worse that way
(lap with approach stubs 324 vs 254 m etc.), so for the dump a throwaway
worktree set `DefaultMGPRF: [0,0,-1]` in `FORWARD`. That is inferred from the
flow, not documented, and the flag sides come from the same shortest-lap search
as Macabim's, unverified against the game. The fix is not in the
`velocidrone-pilot` branch yet. Flags on the radio are forgiving
(`FLAG_SCALE` 2, `FLAG_GRACE` 1 m) and gates 25% bigger (`GATE_SCALE`), both in
`course.lua`.
Tests, from the repo root: `lua edgetx/test/run.lua`,
`tool.lua`, `sizes.lua` (seven screens, mono and colour, strict LCD, every
checkpoint of every map drawn from both sides), `cost.lua` (worst frame per
map), `snap.lua` (renders what the radio would show to an image). `brew install lua` for the interpreter.

Things the radio taught us that no desktop test would have, all now covered:

- **The radio's Lua has no `table` and no `os` library.** `table.concat` in the
  settings save threw on the first close of the menu, after the file had
  already been truncated to zero bytes. The tool and size tests hide both
  globals now. The log on the SD card is what showed it.
- **Lines far outside the screen end the script.** At steep roll or pitch the
  horizon and ground-grid endpoints reach thousands of pixels; handing those to
  `lcd.drawLine` made the app quit. Every line is clipped to the screen first
  (`view.lua`); a test sweeps 625 attitudes and fails on any coordinate off
  screen or not an integer, and fails on the old code.
- **A file held open across frames was never written** (0 bytes). Buffer lines
  and open/append/close once a second; a crash flushes immediately.
- **Instruction budget.** A frame cost ~7700 Lua instructions at first; it is
  ~5000 worst case now (`cost.lua`). Drawing was most of it: project a gate's
  four corners once, draw few gates, keep the grid small. The radio's own
  `getUsage` read 0% throughout, so it is no measure.
- **EdgeTX's `io` is `io.write(file, ...)` / `io.read(file, n)` / `io.close(file)`**,
  not methods; the test stubs match.
- `%d` in `string.format` needs an integer on newer Lua: round first.

**Tested on real hardware (Gilboa, 2026-11-11):** a Jumper T14 (EdgeTX 2.10) and a
RadioMaster TX16S (EdgeTX 2.11.5, "works great"), so the colour path is verified
on a TX16S. **Not verified:** any other radio or colour screen (text sizes in
`display.lua` were estimates), key mapping (MENU/PAGE/touch) elsewhere, and the
T14 with an ELRS model (it ran out of memory; NacoMem on the TX16S SIM model:
modules ~64 KB, >400 KB free; the T14 has not been measured with it yet).
EdgeTX Companion is not installed here.

**The site has three pages** (2026-11-11): `/` is the front page (`index.html`,
`src/landing.ts`: what the project is, the two ways to use it, a PayPal support
card with the same tiers and wording as the mediabox portal in
`~/fpv-field-access/portal`), `/web` is the web sim (`web.html`, what used to be
`/`) and `/rc` the radio page. `serve.py` turns any extensionless path into
`<path>.html`, the Vite dev server rewrites `/web` and `/rc`, and every page is
`no-store` (they are not content-hashed). `npm run check:browser` defaults to
`/web` now; `check:rc` covers all three pages and their links; the deploy script
verifies `/`, `/web` and `/rc`. Anything that used to open the sim at the root
now lands on the front page.

**The radio page is at `/rc`** (also `/rc/` and `/rc.html`): `serve.py` maps an
extensionless path to `<path>.html` when nothing by that name exists, and the
Vite dev server rewrites `/rc` in the `nacosim-rc` plugin (without it `/rc/`
fell through to the sim). The pictures on it are **drawn by the sim's own code**:
`lua edgetx/test/shots.lua` (`npm run rc:shots`) runs the real view, menu and
finish code against a stub LCD and writes SVGs into `public/nacosim/`, which are
committed. Re-run it whenever a screen changes. The front page's pictures: `public/nacosim/radio.svg` is a generic radio drawn by `tools/rc-radio-art.mjs`
(`npm run rc:shots` runs it after `shots.lua`) with the real flight screen lifted
from `fly-gate.svg`; `web-sim.jpg`, `web-circle.jpg` and `web-180s.jpg` are
captured from the running dev server by `tools/web-shot.mjs` (`npm run
rc:webshot`): headless Chrome with the software GL renderer, the quad placed in
flight ten metres before a map's first checkpoint through the `__fpvsim` debug
handle. Re-run it when the sim's look changes. It uses only maps that are in the
repository, so it rebuilds from a clean clone. `rc-check` fetches every image.

**The download page** (`rc.html`, `src/rc.ts`, `tools/nacosim-pack.ts`, the
`nacosim-rc` plugin in vite.config.ts, `npm run check:rc`). The zip is built
from `edgetx/` at build time and emitted to `dist/downloads/` (versioned name
plus `NacoSim-latest.zip`), so there is no committed copy to forget. It is
deterministic, so the sha256 printed on the page is the file's. Needs the
`zip` command and fails the build without it — a dead download link is worse.
Only `SCRIPTS/NacoSim`, the tool script and the README ship; dev probes and
`.luac` caches do not. **A release rule:** whenever the contents of the zip change (code, a map, the
README, anything that ships), bump `S.APP` in `settings.lua` and add an entry to
`edgetx/CHANGELOG.md`, so one version number never means two different zips. 0.7.0
went out twice with different contents (first with two tracks, then with seven)
because this was skipped; 0.7.1 is the fix. The page, the zip name and the Info
screen all follow `S.APP`; `check:rc` asserts the page and the zip name agree.
`serve.py` needed `.zip` in its MIME table (Windows registry trap again).
Deploy is the usual `npm run deploy` in `cloudflare/`: it builds on the Mac, so the zip comes
with `dist`. Verify a live deployment with `node tools/rc-check.mjs <url>`.

## Deployed on the Optiplex (2026-11-11)

**Superseded 2026-12-29: see "The site runs on Cloudflare" below.** Kept for the way back.

The sim runs on the Dell OptiPlex that also hosts the portal (`naco-portal`,
`genius-invester`): `DELL@192.168.7.195`, **key login, PowerShell** (not cmd).
It lives in `C:\services\fpvsim` (`dist`, `serve.py`, `admin.py`, `Dockerfile`,
`docker-fpvsim.bat`, and the box's own `data`, `reference`, `backup`), as two
containers from one image: `fpvsim` on 5180 and `fpvsim-admin` on 5181,
`--restart unless-stopped`, data mounted (admin read-only). The portal's notes
(`~/fpv-field-access/portal/MIGRATION-FROM-OLD-BOX.md`) are where the address is
written down.

`./deploy-windows.sh` deploys it (`DRY_RUN=1` first to list what the mirror would
copy and delete): build on this Mac, back up `data\sessions.jsonl` into `backup\`,
keep the previous `dist` as `dist.prev` and the previous image as `fpvsim:prev`,
copy to a staging folder, `robocopy /MIR` with `/XD data reference backup dist.prev`,
then rebuild and restart through `docker-fpvsim.bat` (which runs from its own
folder; the copy on the box used to say `C:\Users\gilbo\fpvsim`, the old box's
path, and would have built in the wrong place). It verifies `/`, `/web`, `/rc`,
the zip and the admin view from the box. Afterwards
`node tools/rc-check.mjs http://192.168.7.195:5180` from the Mac. Do not run the
browser check against the live box: it would add test records to the real usage
collection. Rollback: `docker tag fpvsim:prev fpvsim:latest`, then the two
`docker run` lines in `docker-fpvsim.bat`.

**The build fails over SSH without a trick.** Docker Desktop's credential helper
needs an interactive logon session ("A specified logon session does not exist"),
and BuildKit calls it when it looks up `alpine:3.20`, which was no longer a local
tag, even though Alpine is public. A Docker config with the credential helper
removed did *not* help BuildKit; the **classic builder (`DOCKER_BUILDKIT=0`) with
that clean config** builds. The deploy script sets both for the build only
(`C:\services\_dockercfg_fpvsim`). Found by trying, in a throwaway `fpvsim:test`
build, before anything live was touched. The first deploy attempt failed at the
build step, which is before the containers are replaced, so the old site kept
serving and nothing was lost: keep it that way (build before `docker rm`).

The deployed zip is whatever the Mac built, and it was verified byte-identical to
`dist/downloads` here; all seven tracks ship (the maps are tracked in git).

## The site runs on Cloudflare (2026-12-29)

**https://bigfatdummysim.nacofpv.com is a Cloudflare Worker now; deploy with
`npm run deploy` in `cloudflare/`** ("Releasing a change" in its README has every step, and
the way back). Pushing to GitHub does not update the site. Gilboa
wanted no more dependence on the box and the tunnel. It was built and tried on
sim.nacofpv.com, which still works, and then the main address and all the records were
moved. The two sim containers on the Optiplex are stopped, not removed; everything else
there, and the tunnel, is in use by other things. **Do not run `deploy-windows.sh`**: it
would start the old copy again, which nobody would see.

- **Pages never go through the Worker.** A Worker-first path answers 429 once the daily
  limit is used up; a file is always served. So visits are reported by the page
  (`visit.js`, added by `build.mjs`), and only downloads and the video are Worker-first.
- **Cloudflare's file hosting ignores Range**, so iPhones would not play the demo video;
  `video()` cuts the pieces.
- **The stats page** is at a path nothing links to, kept as a secret because this
  repository is public; the password is what protects it. Gilboa chooses it through a
  one-time link, so it is never in a chat or a log. The slow hash runs in the browser: the
  free plan allows a Worker 10 ms.
- The main address is a **route over the tunnel's DNS record**, which therefore has to
  stay, though nothing goes through the tunnel.
- Adding up is in SQL; checked against `admin.py` on the real data (77 pilots, 236
  sessions): 1 row of 1,259 differed, by rounding half a second.
- `npm run check` there runs locally. Opening the live site in a browser adds to its
  records; `rc-check` adds only downloads marked as bots.
- Cloudflare adds its own analytics script to every page of the domain: a dashboard
  setting, not our code.

## Famous tracks on the web (2026-11-13, web 1.2.0)

Macabim and the MultiGP 2024 qualifiers #1-#3 are built-in web maps generated from
the radio's `.map` files by `tools/famous-tracks.ts` (`npm run tracks:famous`, and
`-- --check` to confirm `src/render/famous-tracks.ts` is current). One source for both
apps: change the `.map`, regenerate. The generator centres each track on the origin,
lifts openings that sit exactly 0.2 m off the grass by 10 cm (the track check's floor),
narrows Macabim's side-by-side double gate to share a post, and snaps flag poles within
half-width + 0.4 m of a gate onto that gate's post (the web draws such a pole *as* the
post; the converted positions were 0.2-0.3 m off, and the post checks caught it). Real
gate sizes, so the track check warns "tight" on several; that is the tracks, not a bug.
Left out: the micro track (whoop-sized gates) and Macabim's horizontal drop-through gate
(the .map format has no horizontal gates). `checkTrack`'s 2 m separation rule now
applies only to checkpoints flown the same way, since out-and-back round one pole is
two flags at one spot; raceScenery draws such a pole once.

## Wingate FRIL 2027 Race 3, with scenery (2026-12-14, web 1.6.0, NacoSim 0.8.0)

Gilboa asked for this track "identical" on both apps, with a video of it flown in
Velocidrone (`~/.claude/uploads/.../09866061-VIDEO-2026-11-30-08-11-50.mp4`, not
in the repo). Velocidrone id 3035; plain JSON. Unlike the famous tracks it
carries its **scenery** on the web: `tools/vd-export.ts` writes
`src/render/vd/wingate-fril-2027-r3.ts` (course + a short scenery list: trees,
bushes, nets, sheds, gazebos, hurdle, slab, start grid, window towers), built by
`vdTrack()` in track.ts (in `VD_TRACKS`). The radio map is converted *from the
built web course* (`edgetx:map --builtin "Wingate FRIL 2027 Race 3" --name
wingate-r3`), so the two cannot diverge; its two horizontal windows are skipped.

To re-export: `git worktree add <dir> velocidrone-pilot`, copy
`measurements/velocidrone/wingate-fril-2027-race-3/track.json` (kept here, with
its `overrides`, untracked: the layout is the designer's) into it, copy
`tools/vd-export.ts` in, run it there. The importer exists only on that branch.

What the video settled, and the exporter now encodes:
- **`DefaultMultiGPSquareWindow` flies along -z**, against the importer's +z: in
  the video tower A is a dive (in through the top, out of the base) and tower B a
  climb. Set as `reverse` overrides on gates 11 and 25.
- **`DefaultSquare` triggers have their pivot at the bottom edge**: one under a
  tower sits at -0.02 m. A trigger standing on a gate with the same heading is an
  **over-the-gate pass** (Velocidrone's next-gate marker sits above the gate):
  8, 18, 27 here, each followed by a flag on the gate's post and then the gate
  itself, i.e. over, loop round the post, through. They are centred on the gate
  (the file has them ~1 m to one side) and start 10 cm above the top rail, so
  flying through the gate does not count as over.
- `Gate.label` (OVER / DIVE / CLIMB / UNDER) names such checkpoints;
  `Race.checkpointLabel()` is now the one place the OSD, the replay video and
  the results table get a checkpoint's name.

**Corrected 2026-12-17 (web 1.6.1, NacoSim 0.8.1)** after Gilboa found the
directions "really wrong", by reading the video at 4-8 fps and rendering our sim
from the same viewpoints (a pose-shot variant of tools/web-shot.mjs):
- **Velocidrone's next-gate marker turns red when you approach from the wrong
  side.** That is the way to read a gate's direction off a video. Every gate
  checked was right.
- **A flag (DefaultMGP4MFlag) is a zone on its local +x side of the pole,
  counted crossed along its local z either way** (the marker sits beside the
  pole on that side; flags 16 and 17 are crossed the same way with opposite
  local z). `Flag.either` in course.ts, `both` on the radio's flag line. The
  loops pilots fly round flags come from ordering: a flag coplanar with its gate
  is crossed before the gate on the first pass, so it needs a second.
- **DefaultSquare is 2 m at scale 1**: the trigger under a tower is then exactly
  its side. UNDER is fitted to the tower face; OVER keeps the file's position
  (5.6 m wide, it stops at the flag on the gate's post).
- **Loosened the same day (web 1.6.2, NacoSim 0.8.2)** after testers said you
  had to fly across the arrow itself: flags count 8 m out from the pole (the
  arrow stays within 2.6 m of it), OVER up to 8 m above the rail.
Scenery sizes are estimates (nets tile at 5 m per unit of scale). The 2D map
the user checked is `measurements/velocidrone/wingate-fril-2027-race-3/sim-map.png`
(untracked, with the track file).

## Motion blur (2026-11-13, web 1.3.0)

A post pass in `renderer.ts` (POST_FRAG), **medium by default** (Gilboa's call), levels in Settings -> Video
(`BLUR_SHUTTER_MS` in scene-view.ts, stored as `blur` in `fpvsim.scene.v1`). The scene
draws into a 4x MSAA framebuffer, resolved by blit into colour and depth textures; the
shader rebuilds each pixel's world point from depth and projects it with the camera
*where it was when the shutter opened*, computed from `sim.vel` and `sim.omega` (not the
previous frame), so the streak is one exposure long at any frame rate. Ground proximity
needs no special case: screen motion is speed / distance. Rotation is weighted 0.35 and
the streak capped at 8% of frame height. The marker is drawn after the pass. Off means
no framebuffer and no extra pass, exactly the old path.

Two things learned: the old ground was flat colour squares metres wide, so there was
nothing for the blur to smear; the fragment shader now adds distance-faded grass noise
on the y=0 plane. And whole-frame sharpness cannot test "closer blurs more", because
closer grass is bigger on screen; the browser check reads the shader's streak length
directly (`motionBlur.debugStreak`): 54 px at 0.5 m against 6 px at 6 m, 30 m/s.

## The sky (2026-11-14, web 1.4.0)

Procedural, constant, **baked once into a 1024 cube map at startup** (`SKY_BAKE_FRAG` in
renderer.ts: zenith-to-haze gradient ending exactly on the fog colour, sun glow, fbm
clouds on a plane 1.2 km up); each frame is a full-screen triangle doing one cube lookup,
plus the sun disc computed per pixel so its edge stays sharp. The sun is `SUN_DIR`, the
same vector as `uLightDir`, so the shading agrees with it. It replaced the vertex-coloured
dome (`buildSky`, gone). Baked because the sky is constant and six octaves of noise per
pixel per frame is waste, worst on a phone.

**A trap from that day:** the two blade-pass sound checks failed (a frozen 376 Hz) and I
blamed the sky's shader cost. Wrong: they failed identically on the previous, deployed
commit, and a bare `AudioContext` in headless Chrome advanced 5 ms in 800 ms. The Mac's
audio was stalled, not the code. Before blaming a change for a sound failure, check that
headless audio runs at all (`currentTime` must advance in real time).

## Hangars and chimneys (2026-11-14, web 1.4.0)

`src/render/structures.ts`: `industrialChimney`, `quonsetHangar`, `gableHangar`,
`flatHangar`, placed on Freestyle and Freestyle hard outside the old furniture (±80-100 m).
A chimney's flue openings needed collision support: **`Ring.gaps`** (upright shafts
only) suppresses contact within a bearing range below a height, so you can dive the bore
and leave sideways at the foot. Roof holes are just missing panels (each panel is a box).
`quadColored` gives every face an up normal, so curved surfaces are shaded by hand
(`facing`). Tests: out through an opening touches nothing, a quarter-turn round is wall;
a skylight drops clean, the next roof cell does not. Cost: the freestyle maps went from
~315 to ~670 obstacles and 9 to 26 us/step (2.6% of the tick). Contact is a linear scan;
a broad phase is the fix if a map ever needs much more.

## Reset and the two clocks (2026-11-14)

Gilboa: "the reset doesnt seem to work... after I crash without a race on, I'm stuck".
Two bugs, both reproduced with a fake radio (poller.poll stubbed) before fixing:
- **The single-letter shortcuts ignored a focused `<select>`.** The Map and Motion blur
  dropdowns keep focus after use, so R was dead until something else was clicked.
  `src/hotkeys.ts` (`shortcutAllowed`): only text-entry fields swallow the letters; on a
  select the shortcut acts and `preventDefault` stops type-ahead (R would jump the map
  list to Race vibes).
- **The tick worker's `performance.now()` has its own zero** (the worker's start, 2.2 s
  after the page's here). Detectors are updated with tick time (`fired`) but were started
  with the page's clock, so the 2.5 s switch-bind window ran ~4.7 s. `detectClock()` in
  main.ts starts them, and the jitter run, on the tick clock. **Never mix `fired` with the
  main thread's `performance.now()`.**
Browser checks cover all three (bind window, reset by switch, R with a select focused).

## Flight replays (2026-11-17, web 1.5.0)

`src/replay/` + `src/replay-panel.ts`, the **Replays** tab. A flight is its stick commands
(only the ticks where they changed: ~200 Hz radio, ~5 KB/s) plus a snapshot of the model
and the race whenever something outside the sticks changed them, detected by `epoch`
counters on `FlightSim` (reset, arm, disarm, applyTune) and `Race` (start, reset,
invalidateLap, laps). Re-flying (`ReplayRun`) restores each snapshot at the same tick and
phase and feeds the same commands; with a fixed step and no randomness it ends on the
live state to the bit (`verify()`, shown in the tab; flight-check and browser-check both
assert it, hole shot included). Video: re-fly, draw (`ReplayView`: own renderer, OSD and
sticks drawn in 2D since the live OSD is HTML), WebCodecs H.264 (VP9 fallback), mp4-muxer
(the one runtime dependency). 50 fps because 20 ticks a frame is exact.

Things that must stay true:
- **The tick order is the contract.** Recorder hooks: `beforeStep` inside
  `FlightPanel.step` right before `sim.step` (after the failsafe, which can disarm),
  `afterStep` in onTick after crash recovery and before `racePanel.step`, `endTick` after
  it. `ReplayRun.step` runs the same order. Anything new that mutates the sim or race from
  outside step() must bump `epoch`, or the re-fly diverges silently (the verify line says so).
- `state.ts` copies every own field generically; a `Map`, `Set` or `#private` field in
  the model or race would be missed. The "restored snapshot flies on identically" check
  catches that.
- Flights are memory only, per tab (Gilboa's requirement): never localStorage, never the
  server, never telemetry. Only `fpvsim.replays.v1 {record}` is stored.
- What a flight is was agreed with Gilboa: starts on arm or race start; ends 3 s
  disarmed outside a race, 9 s after a finish, map change, Stop, 10 min (rolls into the
  next); dropped under 1 s armed; last 10 kept.
- Encoding in headless swiftshader runs ~3x slower than real time; a real GPU is faster.
- **Videos have sound** (`src/replay/sound.ts`): the live graph (`SoundGraph` in audio.ts,
  split out of `FlightAudio` for this) run on an `OfflineAudioContext`, driven every 10 ms
  from a second re-fly, rendered in 1 s blocks with `suspend()`. Cues come from
  `src/sound-cues.ts` (crash edge, gong cooldown, chimes), which main.ts uses too, hooked
  into `ReplayRun.cues` at the same points in the tick; so a chime is on its own tick
  rather than the next 30 Hz frame. Normalised to -1 dB peak (the live mix peaks ~-10).
  AAC, Opus fallback, none if neither; fed one video frame's worth per frame so the file
  is interleaved. The browser check decodes the track and finds the gate chime at the
  hole shot (50x the energy of a second before).
- **Watching has sound** (1.5.1) through the live `FlightAudio`: `setReplay(sim)` makes
  it follow the replay and ignore live cues; the player feeds `audio.replayCues` through
  a `SoundCues` on `run.cues`, only while playing and never during a seek jump forward
  (`JUMP_TICKS`), so skipped events stay silent.

## Long range: mountains and a train (2026-12-29, web 1.8.0)

Gilboa: "cruising above mountains close to the ground and fast, nice scenery (ice,
trees, green lakes, lava)... a long map", then "maybe also a train".

- **The ground is an obstacle.** `Terrain` (`src/terrain/heightfield.ts`) is one entry
  of kind `terrain` in the track's obstacle list, which physics, replays and "map
  changed" already carry. A flat map has none and runs the code it always did: all 22
  pictures of the other maps (blur on and off) are pixel-identical to 1.7.1, before
  and after visiting this one, and a browser check keeps the second half true.
- **The world repeats** every 8192 m, so there is no edge. `heightAt` wraps; trees,
  huts and the train are drawn at their nearest copy. Physics and mesh use the same
  triangles (squares split south-west to north-east).
- `src/terrain/alpine.ts` builds it at load, ~2 s: a layout (route, five countries),
  ridged noise, droplet erosion, then river, lava and railway cut in, then snow,
  woods and baked sun-shadows. **Erosion fills valley floors**, so anything that must
  be low (lakes, river, rails) is cut after it. `pickTrack` in scene-view.ts says
  "building the mountains" first, since it holds the page's thread.
- `src/render/terrain-view.ts`: CDLOD patches with heights from a texture, instanced
  trees and rocks by 256 m tile, water, lava, smoke. 60 fps at 3020x1716 with blur on
  an M2. `Renderer.easeOff` lowers the resolution on this map only when frames are slow.
- **The train is a function of `sim.clock`**, a new field that `reset()` does not touch,
  so replays meet the same train. Contact is worked out against its moving surface:
  a quad set down on a coach is carried (checked for 240 m).
- Water and lava are `deadly`: any touch is a crash. A respawn walks outward to the
  nearest level, dry, clear spot and lies on the slope (`layOnSlope`); standing a quad
  level on a slope starts it tumbling.
- `telemetry.altitude` is height above the ground under the quad, on every map.
- To look at it: headless Chrome with `--use-angle=metal` uses the real GPU.
- **The route (1.8.1)** is a `Course` with `route: true`: one lap, arrows only
  (`buildRouteArrows`, the next three), distance on the OSD and a pointer when the next
  is out of the picture (`src/race/guide.ts`). First built as big frames with masts;
  Gilboa: "I prefer arrows that are permissive and not blocking the view". So
  `Gate.within` counts from 170 m at any height, and `Race.follow` lets a corner be cut
  by two arrows. Shown while cruising too (`aheadFrom`, worked out from the position
  alone so a replay agrees), with a per-pilot switch that any map with a route gets
  (Gilboa: "enabled by default", "long range category in general"). The points are numbers in
  `src/terrain/route.ts` because the list of maps is read before the mountains exist;
  re-run `tools/range-route.ts` if alpine.ts changes the ground (flight-check says so).
- **The stored map was never restored until 1.8.1**: `scene.tracks` was set after the
  constructor had looked the name up in a list of one. It goes in by argument now.
- **Long range is the default map since 1.8.1** (Gilboa; `DEFAULT_TRACK` in track.ts, the
  list still starts with Race vibes). It only reaches someone with no stored map. A map
  that is slow to build leaves `fpvsim.building.v1` while it loads, cleared on `pagehide`;
  still there at the next visit means the page died, so Race vibes loads and is stored.

## Touch sticks (2026-12-29, web 1.7.0)

Gilboa: fly with thumbs where there is no USB, "only on mobile and not seen unless
you switch a button", because the sim is heavily used and nothing else may change.
Agreed over a flyable mockup first. `src/touch-sticks.ts` (DOM), `src/touch-math.ts`
(no DOM, in flight-check), `npm run check:touch` (needs `npm run dev`).

- **`touch` in main.ts is null unless the main pointer is a finger**, so on a
  computer nothing is built. On a phone it is off by default (`fpvsim.touch.v1`);
  the line on Go fly and the Settings switch turn it on.
- **One hook in the tick**: after the radio's commands and the no-link zeroing,
  before the arm switch. `live` = on + full screen + page in front; losing any of
  them is a lost link, so the existing failsafe disarms. The arm switch is skipped
  while live, or a bound switch with no radio would disarm every tick.
- **The gimbal pictures never move and a landing thumb changes nothing**; the stick
  moves as far as the thumb does. Jumping to the thumb changes throttle in the air.
- **Only the squares react** (Gilboa, 1.7.1; it was most of each half). A finger that
  landed inside is captured and may slide out: letting go there would drop the turn.
- **Turn speed is inverted through the rate curve**: 70% of the stick is about 40%
  of the rate. **Throttle has its own curve** (`softThrottle`), touch only: hover is
  14%, which was 20 px off the stop at 0.8 m/s of climb per pixel.
- **On Apple devices it always uses the CSS full screen** (`scene.cssFullscreen`):
  iPad's real one closes on a downward swipe, which is also throttle down. That is
  from knowledge of iPadOS, not tested on one.
- **Android has a browser message over the bottom middle** when full screen opens, so
  with real full screen, sideways, ARM and RESET go in the top row (1.7.1). A page
  cannot move or see that message, and headless Chrome does not draw it.
- Buttons act on `pointerdown`: with a thumb on each stick, iOS makes no click from
  a third finger. The ✕ acts on `pointerup`, so the lift does not hit the page.

## Lag, and when a frame is drawn (2027-01-01, web 1.8.2)

A pilot on a PC said the sim was "a bit laggy". The stick path was never the problem (a
frame is drawn from a stick reading under 1 ms old, and the page uses under 20% of a
core); **the wait after drawing was**, and it comes in two kinds:

- **A chip that cannot keep up gets a queue.** Browsers let about three frames wait, and a
  queue once formed stays, even at 60 fps. `FramePacer` (`src/render/frame-pacer.ts`)
  fences each frame, predicts when the chip will be free, and owes the frame until 10 ms
  before that; the tick then draws it. **On the Optiplex (Windows 11, UHD 630, 1080p,
  blur medium), old against new: Race vibes 155 -> 37 ms at 42.0 -> 41.5 fps, Long range
  197 -> 48 ms at 33.2 -> 31.4 fps (-5% +- 3, other runs -2% +- 3).** Nothing changes on
  a chip that keeps up, checked up to a pretend 250 Hz.
- **The browser's own stages can start a frame behind and never catch up**: 34 ms instead
  of 17 in 3 of 10 loads on the Mac, 40 instead of 22 in 3 of 6 on the Optiplex. Nothing in
  the page can see it, but skipping four frames clears it every time. `SceneView.breathe()`,
  on arming and resetting, when the picture stands still.
- **The Mac hid two costs that Windows showed.** Handing frames over only 4 ms early lost 6%
  of them, and text changing between pictures made the browser put the page together again.
  So text waits for a new picture (`takeFresh`), at most 100 ms. Only the text: `follow()`
  in main.ts stays at 30 Hz, because "last gate passed" and the sound come from it, and the
  browser check failed when it did not.
- `scene.frame()` is for the page's loop; `scene.render()` still draws at once, which the
  checks rely on. Playwright's Firefox and WebKit were tried too, with the first version:
  same frame rate, asking the chip costs at most 1.5% of the main thread.
- **Testing on the Optiplex:** a browser started over ssh has no graphics card (no WebGL).
  Start headless Chrome by a one-off scheduled task with an Interactive logon, forward its
  debugging port and the dev server over ssh, and use `ATTACH=`. Delete the task and the
  profile afterwards. The box converts video all day, so compare old and new by alternating
  them within one page load, many times; separate loads differ by more than the effect.
- **Measure with `tools/frame-lag.mjs`** (`HEADED=1` for a real window), several loads in
  mixed order. `alpha: false` looked like a whole refresh gained until it was repeated; it
  was the random start above. No gain was measured from `antialias`, `alpha` or
  `desynchronized`, so the context is as it was.

## Web releases (2026-11-13)

The web sim has release numbers from 1.0.0: `version` in `package.json`, injected as
`__FPVSIM_VERSION__` (vite.config.ts), shown by `src/site-header.ts` wherever a page
has `data-web-version` (the `/web` header, the front page), and sent as `version` in
session reports beside `build`. **Release rule, as for NacoSim:** whenever what is
deployed changes, bump the version and add an entry to `CHANGELOG.md` (the radio app
keeps its own in `edgetx/CHANGELOG.md`); the whole release is in `cloudflare/README.md`. All three pages share one header: Breaking
Carbon left of the title, Race Drones (`src/assets/race-drones.png`, from the media
box portal's `static/race_drones.png`) hard right.

## Conventions carried over from ../genius-invester
Worth keeping, because they were learned the expensive way there:

- **Verify, do not assert.** "Deployed" means a check ran against the running
  thing, not that a command exited 0.
- **Make guarantees structural, not procedural.** Database triggers over
  discipline; a hashed file over a promise not to edit it.
- **A guard that hides a missing function is worse than the error it hides.**
  A `hasattr` fallback there silently fed an empty portfolio to a live model.
- **Anchored ignore patterns.** An unanchored `data/` in `.gitignore` matched
  every directory of that name at any depth and silently dropped two different
  datasets, weeks apart.
