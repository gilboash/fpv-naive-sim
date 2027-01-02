# naco.fpvsim web sim: changelog

The web sim's release number is `version` in `package.json`. It is shown in the
header of `/web` and on the front page, and sent with each session report. Bump it
and add an entry here whenever what is deployed changes. The radio app, NacoSim,
has its own numbers and changelog in `edgetx/CHANGELOG.md`.

## 1.8.2 (2027-01-02)

- **Less lag on computers with modest graphics.** When the graphics chip could not quite
  keep up, the browser kept a line of pictures waiting, so the one on screen could be a
  tenth to a quarter of a second behind the sticks, even at a steady 60 frames a second.
  A picture is now drawn only when the chip is ready for it, from the newest stick
  position. On an ordinary office PC (Intel UHD 630) the picture went from about 0.15 to
  0.2 seconds behind the sticks to under 0.05. Nothing looks different, and the frame rate
  is the same to within a few percent.
- **One refresh less for some visits on any computer.** The browser sometimes started out
  a frame behind and stayed there. Arming or resetting now clears that.

## 1.8.1 (2026-12-29)

- **Long range has a route to follow.** Small arrows lead along the valley, 17.6 km
  round, each leaning the way it turns next. They are there as soon as the map loads;
  the **Arrows** switch under the picture, which only appears on a map with a route,
  hides them for a clean view and is remembered. An arrow is gone before you get to it.
- **START RACE times it:** once round, about ten minutes, with the place and the
  distance to the next arrow on screen. It is forgiving: passing within 170 m counts, at
  any height, and cutting a corner carries on from the arrow you reach.
- **Long range is where a first visit starts.** If it once brought a phone's browser
  down, the next visit opens on Race vibes instead and stays there until you pick
  another map.
- **The sim remembers your map again.** Since September every reload had gone back to
  Race vibes, whatever you had picked.

## 1.8.0 (2026-12-29)

- **Long range**, a new map for cruising and mountain surfing: 8 km of country
  that repeats, so there is no edge to reach. Glaciers and crags, a pine valley
  with a turquoise lake, a red canyon with a river, a smoking volcano with a lava
  field, and golden larches, joined by one long valley. No gates and no clock.
- **A steam train** goes round it: over a viaduct, through the canyon, past the
  volcano and home by tunnel. Chase it, or land on the roof and ride.
- Trees, rocks, huts and bridges are solid. Lakes and lava end the flight. After a
  crash you are put back on the nearest level ground, and height on the screen is
  above the ground under you.
- The map takes a few seconds to load. If a phone cannot keep up, it is drawn
  at a lower resolution. No other map changes.

## 1.7.1 (2026-12-29)

- **Touch sticks on Android**: ARM and RESET are in the top row, beside START
  RACE. Between the sticks they were under Chrome's own full-screen message.
- **Touch sticks react only inside their squares.** They used to react across most
  of each half of the screen. A thumb can still slide out once it has landed.

## 1.7.0 (2026-12-29)

- **Touch sticks**, for phones and tablets with no radio: two sticks on the
  picture, ARM, RESET and START RACE. Off until you turn it on, from the line on
  *Go fly* or in Settings; then tap the picture to fly. Throttle stays where you
  leave it and everything else centres. A thumb moves far less than a gimbal, so
  full stick turns at 70% of your rates (settable) and hover sits about a third
  of the way up. Nothing changes on a computer, or with it off.

## 1.6.3 (2026-12-28)

- A small link to naco.media.box, nacofpv's FPV video project, at the top
  right of every page beside the Race Drones logo, and in every footer.

## 1.6.2 (2026-12-17)

- **Wingate R3 is more forgiving.** A flag counts anywhere within 8 m of its
  pole on the marked side (was 4 m), so you fly past the arrow, not across it.
  The over-the-gate passes count up to 8 m above the gate (was about 4 m). The
  arrow stays beside the pole.

## 1.6.1 (2026-12-17)

- **Wingate FRIL 2027 Race 3 now flies as it does in Velocidrone**, checked
  against a flight of it. Each flag counts when you fly through the zone on one
  side of its pole, in either direction, which is how Velocidrone's flags work;
  the next-checkpoint arrow beside the pole shows the side, with a head at each
  end. The way out of the dive and into the climb is now the whole side of the
  tower, and the over-the-gate passes are the real size (5.6 m wide), instead
  of small squares to find.

## 1.6.0 (2026-12-14)

- **New track: Wingate FRIL 2027 Race 3**, from its Velocidrone file, with its
  scenery: the two-storey gate, two window towers (dive in through the top and
  out the bottom of one, in the bottom and up out of the other), the hurdle,
  nets, sheds, gazebos and trees. Three passes go *over* a gate rather than
  through it; the OSD says OVER, DIVE, CLIMB or UNDER for those instead of a
  gate number. Gate sizes are the track's own; scenery sizes are estimates.

## 1.5.2 (2026-11-24)

- **Easier to find in search engines and AI assistants.** Every page has a proper
  title and description ("free browser FPV sim", "FPV simulator on your EdgeTX
  radio"), a preview card when shared, and the site now has `robots.txt`,
  `sitemap.xml` and `llms.txt`. Nothing in the sim changes.

## 1.5.1 (2026-11-18)

- **Watching a replay has sound too**, through the page's own sound, so the Sound
  setting and volume apply. Pausing, seeking or leaving the tab hands the sound back
  to the live quad; a jump forward with the seek bar skips the chimes and crashes it
  passes over rather than playing them all at once.

## 1.5.0 (2026-11-17)

- **Flight replays, and videos of them.** A new **Replays** tab keeps your last 10
  flights. Only your stick movements are recorded, never the screen. **Watch** re-flies
  a flight in the tab (play, pause, 0.25x to 4x, seek), and **Make video** re-flies it
  into an MP4 to download (1280x720, 50 fps, with the OSD and sticks on it). The re-fly
  is exact: it ends on the live flight's state to the last bit, and the tab says so.
- **Videos have sound**: the sim's motor sound, gate, flag and lap chimes, crashes and
  the gong, made again from the re-fly, so every chime lands where it did in the live
  flight. **Sound in videos** turns it off; the gong follows the Sound setting.
- A flight starts when you arm or start a race, and ends 3 s after you disarm, 9 s
  after a race finishes, when you change map, when you press **Stop recording** (on
  the Replays tab, or **Stop rec** beside the view while recording), or at 10 minutes.
  Under a second armed is not kept. **Record flights** turns it off.
- Flights stay in the tab: nothing is stored in the browser or sent anywhere, and
  closing or reloading the page discards them.

## 1.4.0 (2026-11-14)

- **A real sky:** deep blue overhead fading to haze at the horizon, the sun where the
  light on the scene comes from, and scattered clouds. It is constant: drawn once when
  the page opens, so it costs nothing per frame.
- **Hangars and industrial chimneys on Freestyle and Freestyle hard**, out beyond the
  existing furniture:
  - three kinds of hangar: a pitched-roof hangar with big front doors, a small back
    door and beams across the inside; a round Quonset hut with skylights and a back
    door; and a flat-roofed hangar with doors on several sides, columns inside and
    skylights in the roof grid. Every roof has holes you can fly up or drop through.
  - industrial chimneys in seven sizes across the two maps, from a 1.3 m bore to a
    48 m stack with aviation bands: dive in at the top and fly out through the opening
    at the foot.
- **Fixed: R did nothing after picking a map** (or a motion blur level): the dropdown
  kept keyboard focus and the shortcuts ignored it, so after a crash the only way back
  was To start line. R, A, D and M now work with a dropdown focused.
- **Fixed: binding a switch** took longer than the 2.5 s it asks for (about 4.7 s here),
  because its timer mixed two clocks. The same fix applies to stick detection and the
  jitter test.

## 1.3.0 (2026-11-13)

- **Motion blur**, on at medium by default; Settings → Video sets it to off, light,
  medium or strong.
  Blur as a camera's exposure makes it, from the quad's speed and turn rate: the ground
  close under a fast quad smears, distant gates stay sharp, and a fast flip swirls the
  edges of the picture. Light, medium and strong are 4, 8 and 14 ms of exposure. The
  streak is capped so a gate never smears away, and the next-gate marker and the OSD
  are never blurred.
- **Grass detail:** the ground has a fine texture close up, which gives a better sense
  of speed and height near the ground, with or without blur.

## 1.2.0 (2026-11-13)

- **Four famous tracks:** Macabim and the MultiGP 2024 qualifiers #1, #2 and #3, in the
  Map list after the 180s. They are the same layouts as on the radio, built from its map
  files, at their real gate sizes, which are smaller than this sim's other gates. The
  layouts are their designers' work, converted from Velocidrone for practice; sizes,
  directions and flag sides are estimates. Macabim's drop-through gate is not included.
  The MultiGP micro track is left out: its gates are sized for tiny whoops.
- **Your own tracks:** two checkpoints at one spot are allowed when they are flown in
  opposite directions (out and back round one pole). The timer only confused them when
  they were flown the same way.

## 1.1.0 (2026-11-13)

- **Sound: "on, no gong".** The sound button now has three states: on, on without the
  gong, and off. Without the gong, hitting a gate or pole is silent and every other
  sound stays: motors, crashes, gate chimes. Also a checkbox in Settings, Sound. M still
  mutes and unmutes, and keeps your gong choice.

## 1.0.0 (2026-11-13)

The first numbered release. Everything before it is unnumbered; see the git history.

- **Less floaty.** The props now drag on the air the way real ones do (rotor drag 5x
  stronger). A hovering quad scrubs off sideways speed about four times faster, turns
  grip, and it slows sooner when you chop the throttle. Top speed is 47 m/s
  (about 170 km/h), from 52.
- **Anti-gravity**, as in Betaflight 4.5: the quad holds its attitude better while the
  throttle moves fast. Uses your tune's anti-gravity gain.
- **Respawn at the last gate.** Settings, Reset to: "last gate passed". In a race, a
  reset or crash puts you on the ground just past the last checkpoint you cleared,
  facing the next one. Outside a race it respawns where you are.
- **NacoSim label** in the top-right corner of the picture, as on the radio.
- **Header:** the Race Drones logo on the right, Breaking Carbon next to the title,
  a link back to the front page, and the release number.
