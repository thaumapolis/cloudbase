/*
 * app.js -- the loop, the camera, the instruments, and the words.
 *
 * Everything is driven from one fixed 60 Hz step. Frame rate is allowed to be whatever the
 * machine gives; the physics is not. `step(seconds)` exists on purpose so a test or a screenshot
 * tool can advance the same model by an exact number of seconds and know that it means the same
 * thing on a phone, a laptop, and a CI runner.
 *
 * The camera is a chase camera that lags, because a glider's attitude is the information: you
 * read your bank against the horizon and your height against the ground, and a camera welded to
 * the cockpit would throw away both. The frame itself stays level with the world: rolling it
 * turns the horizon and the wing by the same amount, so the bank shows either way and only the
 * instrument gets worse. `levelUp` in `src/cam.js` holds the reasoning and the measurements.
 *
 * The caption line is not decoration. This is a game about an invisible fluid, and the honest way
 * to teach it is to say, in plain words, what the variometer has just told you.
 */
import { generateHeightmap, heightAt, FIELD } from './terrain.js';
import { AFTERNOON_SECONDS, LCL, START_HOUR, SUNSET_HOUR, Sky, SUBSIDENCE, heatAt,
  sunAt, windAt } from './sky.js';
import { Flock } from './birds.js';
import { Glider, cruise, densityRatio, sink } from './glider.js';
import { createRenderer } from './render.js';
import { taskOfDay, activeMark, distanceTo, advance, heightNeeded, completedDistance } from './task.js';
import { fly, pilotBook } from './pilot.js';
import { clamp, rng, wrapAngle } from './util.js';
import { aimPoint, SPAN, eyeOffset, framing, levelUp, wingView } from './cam.js';
import { TREND, Trace, Trend } from './trend.js';
import { Tone, toneHz } from './tone.js';
import { TRAIL_EVERY, Trail, trailStrength } from './trail.js';

const SIM_DT = 1 / 60;
/**
 * How often the other pilot looks at its instruments and moves the stick: four times a second, the
 * rate `tools/pilot.mjs` is timed with, so the opponent in the game and the pilot in the tool are
 * flown on one clock. The policy's smoothing is written in units of this tick, which is why it is
 * not asked to decide at 60 Hz: its readings would stop meaning what its constants think they mean.
 */
const RIVAL_TICK = 0.25;
/**
 * Where the other glider is released, relative to you: ahead along the line, and to the right of it.
 *
 * The release point is the one place the race can be *shown* rather than told, and the geometry is
 * unkind. Side by side it sits 90 degrees off the nose, which no frame in this game reaches -- the
 * widest view is a 93 degree sweep, and the chase camera looks forward -- so a glider released on
 * the line beside you is a number on a panel for the first three minutes and nothing else. Ahead and
 * to the right is the one direction that is both in the picture and not in the way of yours. The
 * sideways figure is then held by the narrowest frame the game supports rather than by taste: a phone
 * upright sees 33 degrees across, so the offset has to leave the rival inside about 17 degrees of the
 * nose, and 60 m at 420 m out is 8 degrees -- half the portrait sweep, and a third of the way out on
 * a monitor. Anything wider and the race is invisible to the half the players who hold their phones
 * vertically, which `tests/framing.test.mjs` now holds. The head start is 16 seconds at cruise,
 * which is what half a wingtip on the line is worth.
 */
const RIVAL_AHEAD = 420;
/** See `RIVAL_AHEAD`. To the right, because the chase camera hangs to the left of the flight line. */
const RIVAL_SIDE = 60;
const DAY_SEED = 20261211;
/** The sinking air between the columns, which is what the glide computer charges the leg with. */
const AIR_SINK = -SUBSIDENCE;
/** How long before the end the player is told the light is going. */
const DARK_WARN = 60;
let darkWarned = false;
/** The strip under the variometer: a minute of readings, sampled four times a second, drawn
 * between its own extremes (see `Trace.fit` for why it cannot be drawn to the bar's range).
 * Four times a second rather than sixty: 118 px of tape cannot show 3,600 samples, and the shape
 * the cue is made of -- a minute, a tenth of a m/s -- survives the decimation entirely. Both are
 * drawn at the world canvas's own cap on the device pixel ratio, because a minute of variometer
 * at one device pixel per sample is exactly the fuzzy line whose shape the whole cue depends on. */
const TAPE_SECONDS = 60;
const TAPE_DT = 0.25;
/**
 * Metres of marked track before the marking is worth a sentence: about the point at which the marks
 * stop looking like one stray thing in the sky and start looking like a record.
 *
 * In track rather than in samples, so that re-spacing the marking cannot silently move when the
 * sentence arrives -- the old number was eight samples, which only meant what it says while a sample
 * happened to be 22 m apart.
 */
const TRAIL_SAY_METRES = 176;
const TAPE_DSF = 2;

/** `14:07`. The afternoon's own face, so the compression is at least legible. */
/** @param {number} hour @returns {string} */
function clockTime(hour) {
  const h = Math.floor(hour);
  const m = Math.floor((hour - h) * 60);
  return `${h}:${String(m).padStart(2, '0')}`;
}

export const world = {
  /** @type {Heightmap|null} The ground: made once in `main`, before the first frame and never again. */
  height: null,
  /** @type {import('./sky.js').Sky|null} The day's airmass, from `launch`. */
  sky: null,
  /** The swifts. `birds.js`; their positions are a read-out of the same field the variometer reads. */
  /** @type {import('./birds.js').Flock|null} */
  flock: null,
  /** @type {import('./glider.js').Glider|null} */
  glider: null,
  /** @type {Task|null} */
  task: null,
  day: 0,
  time: 0,
  flying: false,
  handsOff: true,
  expectedClimb: 1.6,
  recentLift: 0,
  // The variometer's direction of travel, and the minute of readings the strip under the numbers
  // paints. Both belong to one aircraft, so `launch` empties them; neither is ever absent, which
  // is why they are built here rather than filled in there.
  trend: new Trend(SIM_DT),
  /** The audio variometer. Off until the player asks, and the asking has to be a gesture. */
  tone: new Tone(),
  /** The lift already flown through, kept where it was read and carried off on the wind. */
  trail: new Trail(),
  trace: new Trace(TAPE_SECONDS, TAPE_DT),
  /** Seconds of flight since the tape last took a sample; the tape runs at its own rate. */
  tapeClock: 0,
  /** Whether the audio variometer has ever been introduced in words. Once, whenever it is asked
   * for -- it may be the third thing a player does, or the fortieth. */
  toneSaid: false,
  /** How many times the column-edge tactic has been said aloud today, and when last. Two, because
   * the third is nagging; four minutes, because a player who was looking away needs it again. */
  edgeTold: 0,
  /** @type {number|null} */
  edgeSaid: null,
  caption: '',
  /** How blind the eye is this frame, 0-1. `Sky.blindness` measures it; the HUD reads it back. */
  blind: 0,
  /** Edge trigger, so entering cloud is announced once and not every frame you are in it. */
  inCloud: false,
  /** The same, for the swifts: the sentence about them is worth one telling per day. */
  birdsSaid: false,
  /** And the same for the track marking, which is the one thing on screen a player could easily
   * mistake for a vapour trail, and is not. */
  trailSaid: false,
  /** Whether the look-back view has been explained in words. */
  lookSaid: false,
  captionUntil: 0,
  /** @type {import('./glider.js').Landing|null} How the aircraft came to rest, once it has. */
  landed: null,
  /** @type {'landed'|'dark'|null} Why the flight that just finished ended. Null while one is in the air. */
  ended: null,
  /** @type {Rival|null} The other sailplane, from the first step of the day. */
  rival: null,
  /** The same, for the sentence about the other glider: worth one telling per day. */
  rivalSaid: false,
  /** Whether the model is held still, so a screenshot is a picture of one state. */
  frozen: false,
  stats: { bestClimb: 0, cloudsTouched: 0, distance: 0, time: 0 },
  // Seconds spent losing height inside rising air, and when that was last said out loud. Both belong
  // to one teaching moment; neither is a score.
  turnTrap: 0,
  /** @type {number|null} When the turn trap was last said aloud; null until it is said. */
  turnTrapSaid: null,
};

/**
 * The one lookup this file does against the page.
 *
 * Checked rather than trusted. It used to hand back whatever `getElementById` said, which on a
 * mistyped id was null, and the first symptom was a TypeError partway through painting -- a panel
 * that stayed blank with no word about which name was wrong. Every id here is in `src/page.html`,
 * in the same commit, so a miss is a bug and worth stopping for.
 * @param {string} n @returns {HTMLElement}
 */
const id = (n) => {
  const el = document.getElementById(n);
  if (el === null) throw new Error(`the page has no element with id "${n}"`);
  return el;
};

/**
 * The canvas the renderer draws into.
 *
 * The one cast in this file. `getElementById` cannot know which kind of element an id names, and
 * `src/page.html` says `<canvas id="world">`.
 */
const canvas = () => /** @type {HTMLCanvasElement} */ (dom.world);

/**
 * A thing the caller has no business meeting empty.
 *
 * The flight record is filled in by `launch` and the tools drive it directly: a pose or a test
 * that asked for the sky before launching used to fail two calls later with a TypeError about
 * `null.clouds`, naming the symptom rather than the missing launch.
 * @template T @param {T|null} value @param {string} what @returns {T}
 */
function need(value, what) {
  if (value === null) throw new Error(`no ${what} yet -- call launch() first`);
  return value;
}
/** The two things the bottom-right line ever says. `HINT.cloud` replaces the controls while the
 * sky itself is the thing that has gone, and `hud()` puts the controls back on exit. */
const HINT = { fly: '', cloud: 'in cloud — flying on the instruments' };
/** Whether this is a touch device, read once in `main`: it decides the control line and how the
 * sentence introducing the tone says how to switch it off again. */
let coarse = false;

/** Every element the panel writes to, filled by `main` before the first frame. */
/** @type {Record<string, HTMLElement>} */
const dom = {};

/** Put a line under the instruments, and say how long it should stay. */
/**
 * @param {string} text @param {number} seconds @returns {void}
 */
function say(text, seconds) {
  world.caption = text;
  world.captionUntil = world.time + seconds;
  dom.caption.textContent = text;
  dom.caption.classList.add('show');
}

/**
 * Set up a day: its sky, its task, its flock, and an aircraft at release height.
 * @param {number} day @returns {void}
 */
export function launch(day) {
  const height = need(world.height, 'ground');
  world.day = day;
  // The afternoon the day is set in begins at twenty-four past two and ends when the ground stops
  // working. The sky is surveyed for heat sources against the sun's position at that first hour,
  // and from the first step the ground's strength -- not the designer's -- decides how many of
  // them are letting go. See the header of sky.js for what the clock is and why it is compressed.
  world.sky = new Sky(DAY_SEED + day * 173, height, sunAt(START_HOUR));
  // The task is set from the day's own sky: every turnpoint lands on a heat source, and the heat
  // sources are where the insolation put them, so the route is a promise the model can keep.
  world.task = taskOfDay(day, world.sky.sources, height);
  // The colony belongs to the valley, not to the flight: same seed, same birds, and four minutes of
  // morning run before the first frame, because the first frame is the one every stranger looks at and
  // a flock that has only just been scattered has not found anything yet. See `Flock.warm` for why the
  // sky is stepped with them, and why four minutes rather than seven.
  world.flock = new Flock(rng(DAY_SEED + day * 31), height);
  world.flock.warm(world.sky, 240);
  const first = world.task.marks[1];
  const start = { x: FIELD.x + 2600, z: FIELD.z - 600 };
  // Nine hundred metres over the ground the aircraft is standing on. This used to measure the
  // airfield -- 2.6 km off, and not the same hill -- and call the result the start altitude, so
  // the opening card's "you have 900 metres" and the altimeter disagreed before a step had run.
  const ground = heightAt(height, start.x, start.z);
  const heading = Math.atan2(first.z - start.z, first.x - start.x);
  world.glider = new Glider(start.x, start.z, ground + 900, heading, 27, ground);
  // The other glider: the same release a wingtip and a half ahead, the same course, and from the
  // first step nothing but `pilot.js` at its own instruments. See the `Rival` shape in
  // `types.d.ts` for what it carries and `stepRival` for how it is flown.
  world.rival = {
    glider: new Glider(start.x + Math.cos(heading) * RIVAL_AHEAD - Math.sin(heading) * RIVAL_SIDE,
      start.z + Math.sin(heading) * RIVAL_AHEAD + Math.cos(heading) * RIVAL_SIDE,
      ground + 900, heading, 27, ground),
    task: { ...world.task, index: 1, done: false },
    mem: {}, book: pilotBook({
      aspect: window.innerWidth / Math.max(1, window.innerHeight), tick: RIVAL_TICK, sky: false }),
    cmd: { aileron: 0, elevator: 0 }, mode: 'leg', since: 0,
    expect: 1.6, recentLift: 0, finished: null, out: null,
  };
  world.time = 0;
  darkWarned = false;
  world.flying = true;
  world.landed = null;
  world.ended = null;
  world.expectedClimb = 1.6;
  world.recentLift = 0;
  world.stats = { bestClimb: 0, cloudsTouched: 0, distance: 0, time: 0 };
  world.turnTrap = 0;
  world.turnTrapSaid = null;
  world.birdsSaid = false;
  world.trailSaid = false;
  world.rivalSaid = false;
  world.trend.reset();
  world.trace.reset();
  world.trail.reset();
  world.tapeClock = 0;
  // The player's choice outlives the day; the smoothed reading the tone sings does not.
  world.tone.reset();
  world.edgeTold = 0;
  world.edgeSaid = null;
  camInit();
  say('Nine hundred metres and no engine. The ridge is ahead: high ground, and the air coming up off it.', 7);
}

// --- camera -------------------------------------------------------------
// The rig -- how far back, how far to the side, where the camera aims -- is `cam.js`'s, because it
// is solved from the shape of the viewport rather than chosen, and `src/cam.js` carries the
// derivation. What lives here is the lag: the eye chases the heading and the flight path. The frame
// does not chase the bank -- it stays level with the world, which is what keeps the horizon worth
// reading against -- and the smoothing below is what stops the frame rocking with the pitch mode.
const cam = {
  x: 0, y: 0, z: 0, cx: 0, cy: 0, cz: 0, psi: 0, ready: false, aspect: 16 / 9,
  /** How fast the nose is swinging, rad/s, measured off the nose itself. See `camStep`. */
  rate: 0,
  /** The heading the rate above was measured from. */
  lastHeading: 0,
  /** The flight path the rig is flown along, radians, smoothed with the heading for the same reason:
   * the aircraft's own pitch mode runs at about a hertz, and a frame hung off the raw angle would
   * rock at exactly the frequency the short-period damping is there to remove. */
  gamma: 0,
  /** Where the player has asked for the eye: 0 behind the ship, 1 ahead of it. */
  asternWant: 0,
  /** How far the eye has actually swung, 0 to 1. Blended rather than switched because the way round
   * is the interesting part, and a cut would throw the horizon away with it. */
  astern: 0,
};

/**
 * The eye's berth for the current smoothed heading, astern of the ship and above its flight path.
 *
 * `astern` turns the berth through half a circle about the ship, and that is the whole of the
 * look-back view: the framing math is untouched, because an eye ahead of a ship looking back at it is
 * the same rig flown the other way. What changes is what the frame contains -- the ship on the near
 * side of the picture and the air it has already flown running away into the depth of it. The control
 * exists because of a measurement: the memory is astern and a chase camera looks forward, so without
 * a way round the whole of it paints 2,403 pixels of a 1440 x 900 frame where the same air, camera
 * turned, paints 25,053.
 */
/** @param {import('./glider.js').Glider} g @returns {number[]} */
function camAnchor(g) {
  const rig = framing(cam.aspect, g.bank);
  // Turning the berth through half a circle is the whole of the look-back view, and it is the only
  // thing about the rig that the camera's own state changes. The roll moves the eye along the line of
  // sight and across nothing: `framing` scales `back`, `rise` and the aim height together, so the rig
  // grows about the ship, the sight direction is identical at every bank, and the painted horizon and
  // the whole world outside the aircraft stay exactly where the player left them -- while the ship
  // itself takes up less of the frame, which is what shortens a banked wing's line across the sky.
  // Two laws that answered the roll by moving the eye *across* the sight line are on file -- the one
  // that climbed took 156 px of sky up a 900 px frame for one degree of right bank, and the one that
  // stepped sideways swung the compass 28.6 degrees across a full bank -- and `src/cam.js` carries the
  // arithmetic for both. The flight path is
  // smoothed here because the frame is meant to ride it. Both the anchor and `camView`'s aim read the
  // same `cam.gamma`, or the line of sight would pitch twice as hard as the eye.
  const o = eyeOffset(rig, g.bank, cam.gamma, g.heading, cam.psi + cam.astern * Math.PI);
  return [g.x + o.x, g.alt + o.y, g.z + o.z];
}

/** @returns {void} */
function camInit() {
  const g = need(world.glider, 'flight');
  cam.psi = g.heading;
  cam.gamma = g.gamma;
  cam.rate = 0;
  cam.lastHeading = g.heading;
  const a = camAnchor(g);
  cam.x = a[0];
  cam.y = a[1];
  cam.z = a[2];
  cam.ready = true;
}

/** How fast the chase rig chases, 1/s. The heading lead below divides by this, so one number sets
 *  both how quickly the eye arrives and how far ahead of the ship it aims. */
const CAM_TRACK = 2.6;
/** How fast the rig notices the nose has begun to swing, 1/s. Fast against `CAM_TRACK` so the lead
 *  is in place before the tracker needs it, and slow enough that a frame of turbulence is not read
 *  as a turn. */
const CAM_SENSE = 8;

/** @param {number} dt @returns {void} */
function camStep(dt) {
  const g = need(world.glider, 'flight');
  if (!cam.ready) { camInit(); return; }
  // What the chase follows is the ship's *heading*, smoothed, and then it hangs a fixed distance
  // back along it. Following the position instead lets the camera cut inside a turn, and with a
  // 15 m wing and an eye 26 m back that puts the wingtip almost against the lens: a hard bank
  // then photographs a needle bisecting the frame, which is how the last screenshot review read.
  // At 42 m the whole planform is in shot and still close enough to see the bank in the wings.
  //
  // The rig is a first-order tracker, and a first-order tracker aimed at where the heading *is*
  // trails a steady turn by `rate / lambda`: at the 42 deg/s a 45 degree turn at cruise is, with
  // lambda 2.6 that is a lag of 16 degrees, and 16 degrees at a 30 m berth is 8 m of eye swung
  // sideways. That is where the sailplane went thin. A sustained turn is not a transient to be
  // waited out -- a thermal is forty seconds of it -- so the tracker is aimed at the heading the
  // ship is about to have, which cancels the steady-state error and leaves the smoothing, and with
  // it the rejection of turbulence, exactly as it was.
  //
  // The rate is measured off the heading rather than asked of the airframe's `g tan(bank) / v`, and
  // that is not style. A commanded rate is a bias the camera carries into any world where the ship
  // has stopped turning, and the screenshot harness lives in that world: `freeze()` stops the
  // airframe and `settle()` then converges the rig on a heading that will never advance, so a pose
  // at 71 degrees of bank arrived with the eye 21 degrees off the nose -- a framing nobody flies,
  // photographed as if it were one, and about to become the baseline. Measuring the same quantity
  // answers correctly while the ship really is turning and answers zero while it is not.
  const rate = dt > 0 ? wrapAngle(g.heading - cam.lastHeading) / dt : cam.rate;
  cam.lastHeading = g.heading;
  cam.rate += (rate - cam.rate) * (1 - Math.exp(-CAM_SENSE * dt));
  cam.psi += wrapAngle(g.heading + cam.rate / CAM_TRACK - cam.psi)
    * (1 - Math.exp(-CAM_TRACK * dt));
  // The pitch the camera follows is the flight path, at the heading's rate: cruise to a dive is
  // seconds, which this tracks, and the phugoid and the short period are the frame's own motion
  // rather than something it has to chase. `camView` aims along the same smoothed angle.
  cam.gamma += (g.gamma - cam.gamma) * (1 - Math.exp(-CAM_TRACK * dt));
  // About a second to come about: slow enough to read as the camera moving, quick enough not to feel
  // like a page turn. It rides the rig's own clock, so a pose arrives at the same view however long
  // the screenshot round trip takes.
  cam.astern += (cam.asternWant - cam.astern) * (1 - Math.exp(-3.2 * dt));
  const a = camAnchor(g);
  const k = 1 - Math.exp(-6.0 * dt);
  cam.x += (a[0] - cam.x) * k;
  cam.y += (a[1] - cam.y) * k;
  cam.z += (a[2] - cam.z) * k;
  const groundBelow = heightAt(need(world.height, 'ground'), cam.x, cam.z);
  if (cam.y < groundBelow + 4) cam.y = groundBelow + 4;
}

/** @returns {{eye: Vec3, center: Vec3, up: Vec3, fovy: number}} */
function camView() {
  const g = need(world.glider, 'flight');
  const rig = framing(cam.aspect, g.bank);
  // Above the ship rather than down the flight line, for one reason: the eye turns into the turn
  // (`eyeOffset` in `cam.js`), and aiming where the ship is makes that turn a yaw of the world rather
  // than a slide of the aircraft across its own picture. The eye is still on the flight-path leg, so
  // the line of sight rides the flight path with it and pushing over still climbs the horizon up the
  // frame. See `aimPoint`.
  const aim = aimPoint(rig);
  const cx = g.x + aim[0];
  const cy = g.alt + aim[1];
  const cz = g.z + aim[2];
  cam.cx = cx; cam.cy = cy; cam.cz = cz;
  const dx = cx - cam.x;
  const dy = cy - cam.y;
  const dz = cz - cam.z;
  const fl = Math.hypot(dx, dy, dz) || 1;
  return {
    eye: [cam.x, cam.y, cam.z], center: [cx, cy, cz],
    up: levelUp([dx / fl, dy / fl, dz / fl]), fovy: rig.fovy,
  };
}

// --- the model ----------------------------------------------------------
let lastMarkIndex = 1;

/** @param {number} dt @returns {void} */
function step(dt) {
  // No flight, nothing to step. The frame loop is running before the first `launch`, and these
  // five are filled in together by it, so the frame loop's own first pass is what this answers.
  if (world.sky === null || world.height === null || world.flock === null
    || world.glider === null || world.task === null) return;
  const g = world.glider;
  world.sky.step(dt);
  world.flock.step(dt, world.sky);
  const stick = world.handsOff ? NO_STICK : stickNow();
  const ground = heightAt(world.height, g.x, g.z);
  g.step(stick, dt, world.sky, ground);
  stepRival(dt);
  world.time += dt;
  world.stats.time = world.time;

  // The birds are the one part of the sky that works without a cloud, and they are the easiest thing
  // on the screen to mistake for specks of dirt on the canopy. So the game says what they are the
  // first time a knot is close enough that the player is looking at it, and says it once.
  if (!world.birdsSaid && world.time > 12) {
    const knot = world.flock.nearestKnot(g.x, g.z, g.alt, 900);
    if (knot !== null && knot.n >= 10) {
      world.birdsSaid = true;
      // The height is in the sentence because the knot usually is not at yours: a flock works the whole
      // depth of a column and the mark you can see is rarely the lift you are in.
      const dy = Math.abs(knot.up) < 150 ? null : Math.round(knot.up / 50) * 50;
      say(`Swifts. They eat what the air carries up, so a knot of them is rising air you cannot see`
        + ` — ${Math.round(knot.d / 100) / 10} km that way${dy === null ? '' : `, ${Math.abs(dy)} m `
          + `${dy > 0 ? 'above' : 'below'} you`}. Fly into it.`, 7);
    }
  }

  // The other glider is the only moving thing in the frame that is not weather, and in the first
  // seconds the eye is on the instruments, so it can be flown past entirely. Said once, after the
  // opening sentence and the swifts have had their turn, and only while it is close enough that the
  // player is looking at the same piece of sky.
  if (!world.rivalSaid && world.time > 30 && world.rival !== null
    && world.rival.glider.landed === null
    && Math.hypot(world.rival.glider.x - g.x, world.rival.glider.z - g.z) < 1500) {
    world.rivalSaid = true;
    say(`The other glider is flying the same course as you, on the same instruments and nothing`
      + ` else. Where it climbs, the air is rising. The line on the right says who is in front.`, 9);
  }
  const w = g.wAir;
  // Fed every physics step, from the same number the panel prints: the trend is not a second
  // instrument with its own idea of what the air is doing.
  world.trend.sample(w, g.bankDeg);
  // ...and the same reading again, this time keyed to where it was read. The marking is the fourth
  // face of one number -- bar, tape, tone, sky -- and not a fifth instrument with its own opinion.
  world.trail.sample(g, w, world.time);
  world.trail.prune(world.time);
  // The marking is the same reading the panel prints, so the two things it needs in words are what
  // it is not (nothing is coming out of the aircraft) and what it does that a stain on the sky would
  // not (it rides the wind, because the air it marks does). Said once an afternoon, and only once
  // there is enough of it on screen to look like a record rather than a smudge. The minutes the
  // marking keeps are the model's own memory, not a copy of it.
  if (!world.trailSaid && world.trail.n * TRAIL_EVERY >= TRAIL_SAY_METRES) {
    world.trailSaid = true;
    say(`The amber marks are variometer readings written in the sky, and they join up into the line `
      + `you flew: the air was rising wherever they are, hardest where they are biggest. `
      + `${coarse ? 'Tap LOOK BACK' : 'Press B'} to look back at them.`, 8);
  }
  world.tapeClock += dt;
  if (world.tapeClock >= TAPE_DT) {
    world.trace.push(w);
    world.tapeClock -= TAPE_DT;
    // On the model's clock, not the frame's: a pose is a number of simulated seconds and the
    // span the tape draws between has to be one of its consequences, not of how long the
    // screenshot round trip took. Same reason `harness.step` moves the camera itself.
    world.trace.fit(TAPE_DT);
  }
  world.recentLift = Math.max(world.recentLift * (1 - dt / 25), w);
  if (w > world.stats.bestClimb) {
    world.stats.bestClimb = w;
    if (w > 1.9 && world.time > 4) say(`That is ${w.toFixed(1)} metres a second. Bank hard and find the middle of it.`, 4);
  }
  world.expectedClimb = Math.max(0.6, Math.min(3.2, 0.35 + 0.75 * world.recentLift));

  if (!world.handsOff) {
    const hit = advance(world.task, g.x, g.z);
    if (hit !== null) {
      if (hit.kind === 'mark') say(`${hit.label} rounded. ${hit.next} is next.`, 5);
      else say(`${hit.label}. Task complete.`, 6);
    }
    if (g.agl < 120 && world.time > 6) say('Low. Whatever is under you is what you land on.', 3);

    // The trap every new pilot falls into, and the reason the variometer is the instrument most
    // likely to lie to them: the air is coming up, so they believe they are climbing, while the turn
    // they are flying to hold it costs more than the air is paying. Only the altimeter says what the
    // aircraft is doing, and the difference between the two is the bank -- so the price is quoted
    // from the polar at this speed and this load factor, rather than typed into the sentence.
    const sinking = g.wAir > 0.35 && g.climbRate + g.wAir < -0.1 && Math.abs(g.bankDeg) > 22;
    world.turnTrap = sinking ? world.turnTrap + dt : 0;
    if (world.turnTrap > 12 && (world.turnTrapSaid === null || world.time - world.turnTrapSaid > 150)) {
      world.turnTrapSaid = world.time;
      say(`The air is coming up ${g.wAir.toFixed(1)} and you are still going down. This turn costs `
        + `${sink(g.v, Math.max(g.n, 1)).toFixed(1)} m/s: fly it flatter, or find more than that.`, 8);
    }

    // The instrument card tells the player to bank the way a weak reading is creeping up, and a
    // single number cannot show a creep. So the strip under the numbers shows a minute of them,
    // and the first two times a minute goes up while the reading is still nothing to circle in,
    // the game says what it is looking at. Nothing is added to make that true: a column drags air
    // in through a circle several times its core, which is what `tests/sky.test.mjs` measures at a
    // median 0.8 km, and the window below is the one `tools/pilot.mjs` brings the days home with.
    // It keeps quiet inside a cloud, where the cloud caption is the one that matters and the
    // reading is not weak anyway, and quiet for the first 45 seconds, which belong to the release
    // line and -- if the sky is kind -- the swifts.
    const trend = world.trend;
    if (!world.inCloud && world.time > 45 && trend.improving && w < 0.25 && trend.mean < 0.6
      && world.edgeTold < 2 && (world.edgeSaid === null || world.time - world.edgeSaid > 240)) {
      world.edgeTold += 1;
      world.edgeSaid = world.time;
      const way = trend.side === 0 ? 'ahead of you' : trend.side > 0 ? 'to your right' : 'to your left';
      const steer = trend.side === 0
        ? 'Keep going, and follow it until it stops climbing.'
        : `Bank ${trend.side > 0 ? 'right' : 'left'} and follow it until it stops climbing.`;
      say(`A column is drawing air in ${way}: the line under the variometer is climbing while the `
        + `number is still small. ${steer}`, 9);
    }
  }
  lastMarkIndex = world.task.index;

  // The afternoon the air is in, not the seconds this aircraft has been out: `launch` runs the
  // colony for four minutes before the first frame, and steps the sky with them, so the two
  // clocks are four minutes apart by design. The light goes on the sky's clock, and so does
  // the panel, which is the only place a player can read it from.
  if (world.flying && world.sky.time >= AFTERNOON_SECONDS - DARK_WARN) announceDark();
  if (world.flying && world.sky.time >= AFTERNOON_SECONDS) endFlight('dark');
  if (g.landed !== null && world.flying) endFlight('landed');
}

/** Say it once, a minute before, while there is still height to spend getting home. */
/** @returns {void} */
function announceDark() {
  if (darkWarned) return;
  darkWarned = true;
  say('The light is going. The thermals have about a minute of afternoon left in them.', 9);
}

/**
 * Write the flight up and stop it.
 *
 * Two reasons, because they are two different endings and the game should not pretend otherwise:
 * `landed` is the aircraft coming to rest somewhere, and `dark` is the afternoon running out with
 * the aircraft still in it. The second one is not a punishment invented for the game -- it is the
 * reason a cross-country pilot reads the sky for what it will be doing in twenty minutes rather
 * than what it is doing now.
 *
 * @param {'landed'|'dark'} reason
 * @returns {void}
 */
function endFlight(reason) {
  // Reached only from `step`, which has both of these in hand; stated so the summary below can
  // read the landing without asking whether there was a flight to land.
  if (world.glider === null || world.task === null) return;
  const g = world.glider;
  const landed = reason === 'dark' ? null : g.landed;
  // Nothing to write up until it has actually come to rest somewhere.  Coming down in the dark is
  // not that: the aircraft is still flying when the day is written off, and `landed` stays null,
  // which is also what sends the next launch back to the same afternoon.
  if (reason === 'landed' && landed === null) return;
  world.flying = false;
  world.landed = landed;
  world.ended = reason;
  world.stats.distance = completedDistance(world.task, g.x, g.z);
  const done = world.task.done && reason === 'landed';
  // Only the branch that has a landing reads one, so the dark ending needs none invented for it.
  const soft = landed !== null && landed.soft;
  // The margin is only worth a sentence when it crossed the line too: against a glider that is
  // still flying, or in a field short of the first turn, "you were faster by" would be a number
  // about two different questions.
  const margin = done && world.rival !== null && world.rival.finished !== null
    ? `, ${formatTime(Math.abs(world.time - world.rival.finished))} `
      + `${world.time < world.rival.finished ? 'ahead of' : 'behind'} the other glider`
    : '';
  dom.overKicker.textContent = reason === 'dark' ? 'The light has gone'
    : done ? 'Task complete' : (soft ? 'Outlanded' : 'Arrived heavily');
  dom.overTitle.textContent = reason === 'dark'
    ? 'The afternoon ended under you.'
    : done ? 'Home, with height in hand.'
      : (soft ? 'You put it down in a field.' : 'That was too fast and too steep.');
  /** @param {number} m @returns {string} */
  const km = (m) => `${(m / 1000).toFixed(1)} km`;
  dom.overLine.textContent = done
    ? `${world.task.name} in ${formatTime(world.time)}, at an average of ${(world.stats.distance / 1000 / (world.time / 3600)).toFixed(0)} km/h${margin}.`
    : reason === 'dark'
      ? `You flew ${km(world.stats.distance)} of the ${km(taskLength(world.task))} ${world.task.name}. `
        + `The lift died at ${clockTime(SUNSET_HOUR)}: the tall clouds were the ones still being fed, `
        + 'and they are the first to stop.'
      : `You flew ${km(world.stats.distance)} of the ${km(taskLength(world.task))} ${world.task.name}. `
        + 'The sky was offering more than you could bank; try circling tighter under the tall clouds.';
  dom.overScore.innerHTML = '';
  addScore('Task distance', km(world.stats.distance));
  addScore('Best climb', `${world.stats.bestClimb.toFixed(1)} m/s`);
  addScore('Airborne', formatTime(world.time));
  if (done) addScore('Average speed', `${(world.stats.distance / 1000 / (world.time / 3600)).toFixed(1)} km/h`);
  addScore('The other glider', rivalScore());
  dom.cards.hidden = false;
  showCard('over');
}

/** @param {Task} task @returns {number} */
function taskLength(task) {
  let t = 0;
  for (let i = 1; i < task.marks.length; i += 1) {
    t += distanceTo(task.marks[i - 1].x, task.marks[i - 1].z, task.marks[i]);
  }
  return t;
}

/** @param {string} label @param {string} value @returns {void} */
function addScore(label, value) {
  const b = document.createElement('b');
  b.textContent = value;
  const s = document.createElement('span');
  s.textContent = label;
  dom.overScore.append(b, s);
}

/** @param {number} s @returns {string} */
function formatTime(s) {
  const m = Math.floor(s / 60);
  return `${m} min ${String(Math.floor(s % 60)).padStart(2, '0')} s`;
}

// --- the instruments ----------------------------------------------------
/**
 * What the right-hand panel says about this leg, in the units it prints them in.
 *
 * One derivation, three consumers: the panel draws these three numbers, `state()` hands the same
 * three to anything flying the game from outside, and `stepRival` hands its own three to the
 * opponent. A pilot that re-derived the speed-to-fly or the bearing could disagree with the screen
 * -- and a flight it completes would prove nothing about the game a person plays. `flySpeed` is
 * km/h like the dial; `markBearing` is radians, positive right.
 *
 * The third argument is why this takes an aircraft rather than reading one: the number a glide
 * computer asks for -- what climbing is going to cost you here, today -- comes from the lift that
 * aircraft has met. The opponent is given its own, so neither cockpit is handed the other's
 * afternoon, and the day is not obliged to treat the two gliders as one pilot in two places.
 */
/**
 * @param {import('./glider.js').Glider} g @param {Task} task
 * @param {number} expect the climb this aircraft's glide computer is asking for, m/s
 * @returns {{flySpeed: number, markBearing: number, need: number}}
 */
function instruments(g, task, expect) {
  const mark = activeMark(task);
  const crs = cruise(AIR_SINK, headwindTo(g, mark), expect);
  return {
    // The polar is solved in true airspeed and the dial reads indicated, so the number the panel
    // prints has to be converted or it disagrees with the gauge sitting next to it -- 4 % off the
    // field, 8 % at cloudbase, which is the stick a pilot would have to find unaided.
    flySpeed: crs.v * Math.sqrt(densityRatio(g.alt)) * 3.6,
    markBearing: Math.atan2(mark.z - g.z, mark.x - g.x) - g.heading,
    need: heightNeeded(g, mark, heightAt(need(world.height, 'ground'), mark.x, mark.z), crs),
  };
}

/**
 * The instruments one pilot flies by, for whichever aircraft is flying.
 *
 * The player's `state()` and the opponent's steering are both built here, which is the whole reason
 * the opponent is a fair one: it cannot be handed a number the panel does not show, so a day it
 * beats you on is a day you could have flown off the readout in front of you. The units are the
 * panel's -- `ias` in km/h like the dial, `tas` in m/s like the polar, `bank` in degrees.
 *
 * @param {import('./glider.js').Glider} g @param {Task} task @param {number} expect
 * @returns {PilotState}
 */
function legState(g, task, expect) {
  return {
    x: g.x, z: g.z, alt: g.alt, agl: g.agl, ias: g.ias * 3.6, tas: g.v,
    vz: g.wAir, bank: g.bankDeg, heading: g.heading,
    ...instruments(g, task, expect),
  };
}

/**
 * Fly the other sailplane for one step of the model.
 *
 * It is handed `legState` and nothing else: its own altimeter, its own variometer, its own glide
 * computer, the bearing to the next mark of the course it is flying. It is not told where the lift
 * is, where you are, or what you have found -- and it does not need to be told that the day is a
 * simulation, because the same function reading the same numbers out of a tool closes days 1 and 2.
 *
 * The stick is decided four times a second and held in between (`RIVAL_TICK`), for the reason the
 * tools give it: the policy's smoothing is written in ticks, and a pilot asked to read at 60 Hz
 * would be smoothing something its constants do not describe.
 *
 * @param {number} dt @returns {void}
 */
function stepRival(dt) {
  const r = world.rival;
  if (r === null || r.out !== null) return;
  const rg = r.glider;
  if (rg.landed !== null) {
    // Down, and it stays down. The afternoon goes on around it: what it flew is the number the panel
    // and the write-up read, and a glider in a field has no more decisions to make.
    r.out = world.time;
    return;
  }
  r.since += dt;
  if (r.since >= RIVAL_TICK) {
    r.since -= RIVAL_TICK;
    const cmd = fly(legState(rg, r.task, r.expect), r.book, r.mem, []);
    r.cmd = { aileron: cmd.aileron, elevator: cmd.elevator };
    r.mode = cmd.mode;
  }
  const ground = heightAt(need(world.height, 'ground'), rg.x, rg.z);
  rg.step(r.cmd, dt, need(world.sky, 'air'), ground);
  // Its glide computer is fed by the air it has met, on the same rule as the player's bar, so the
  // two aircraft are competing and not sharing.
  r.recentLift = Math.max(r.recentLift * (1 - dt / 25), rg.wAir);
  r.expect = Math.max(0.6, Math.min(3.2, 0.35 + 0.75 * r.recentLift));
  const hit = advance(r.task, rg.x, rg.z);
  if (hit !== null && hit.kind === 'goal') r.finished = world.time;
}

/**
 * The race as the panel says it: how much of the course each glider has completed, which is the one
 * comparison two aircraft on different legs can survive. Positive is you in front.
 *
 * It is deliberately not the distance between the two gliders. Half a kilometre apart on opposite
 * sides of a triangle is not a level race, and what a pilot is asking is who has more of the day
 * behind them -- which is also what the score at the end is made of.
 *
 * @returns {{gap: number, words: string}}
 */
function race() {
  const g = need(world.glider, 'flight');
  const r = world.rival;
  const gap = completedDistance(need(world.task, 'task'), g.x, g.z)
    - (r === null ? 0 : completedDistance(r.task, r.glider.x, r.glider.z));
  if (r === null) return { gap, words: 'other glider —' };
  if (r.out !== null) {
    return { gap, words: `other glider down after `
      + `${(completedDistance(r.task, r.glider.x, r.glider.z) / 1000).toFixed(1)} km` };
  }
  if (Math.abs(gap) < 250) return { gap, words: 'other glider level with you' };
  return { gap, words: `other glider ${(Math.abs(gap) / 1000).toFixed(1)} km `
    + `${gap > 0 ? 'behind' : 'ahead'}` };
}

/**
 * What the other glider did, for the write-up, read at the moment your own day was written. If it is
 * still up, that is what it says: landing does not stop the afternoon for anybody else.
 *
 * @returns {string}
 */
function rivalScore() {
  const r = world.rival;
  if (r === null) return '—';
  if (r.finished !== null) return `home in ${formatTime(r.finished)}`;
  if (r.out !== null) {
    return `down after ${(completedDistance(r.task, r.glider.x, r.glider.z) / 1000).toFixed(1)} km`;
  }
  const { gap } = race();
  return `still up, ${(Math.abs(gap) / 1000).toFixed(1)} km ${gap > 0 ? 'behind' : 'ahead'}`;
}

/**
 * Switch the audio variometer on or off, and say what it is the first time it is asked for.
 *
 * Reached from the button and from `T` and from nowhere else, because an `AudioContext` built
 * outside a user gesture is born suspended and never starts: a page that tried to sing at boot
 * would leave a control reading "on" that makes no sound.
 * @returns {void}
 */
function toggleTone() {
  if (world.tone.enabled) {
    world.tone.disable();
  } else {
    world.tone.enable();
    if (!world.toneSaid) {
      world.toneSaid = true;
      say('The tone is the variometer: it climbs when the air climbs and sinks when the air sinks,'
        + ' and you hear it start before you can see it. '
        + `${coarse ? 'Tap the button' : 'Press T'} to switch it off.`, 9);
    }
  }
  dom.tone.setAttribute('aria-pressed', String(world.tone.enabled));
}

/**
 * Turn the camera to look at the air behind the ship, or back the way it was going.
 *
 * The key and the button both come through here for the reason `T` does: they cannot then disagree
 * about what the button says.
 *
 * @param {boolean} on @returns {void}
 */
function setLook(on) {
  cam.asternWant = on ? 1 : 0;
  dom.look.setAttribute('aria-pressed', String(on));
  if (on && !world.lookSaid) {
    world.lookSaid = true;
    say(`The air you flew through, drifting with the wind. The lift was on the ground under the`
      + ` biggest of them: this only says where that air has got to.`, 8);
  }
}

/** The button's own words, including the honest answer when the browser has no audio to give. */
/** @returns {string} */
function toneLabel() {
  if (!world.tone.enabled) return 'tone off';
  return world.tone.running ? 'tone on' : 'no audio';
}

/**
 * Paint the last minute of variometer in the strip under the bar: oldest at the left, newest at
 * the right, zero marked where it falls -- and only when the minute's own span contains it -- and
 * the window being compared now in the card's amber while it reads higher than the one before it.
 *
 * The amber stretch is drawn over the whole trace rather than instead of it, so the shape that
 * made the call stays visible next to the call.
 * @returns {void}
 */
function paintTape() {
  const el = /** @type {HTMLCanvasElement} */ (dom.trend);
  const cssW = el.clientWidth;
  const cssH = el.clientHeight;
  if (cssW === 0 || cssH === 0) return;
  const dpr = Math.min(window.devicePixelRatio || 1, TAPE_DSF);
  const w = Math.max(1, Math.round(cssW * dpr));
  const h = Math.max(1, Math.round(cssH * dpr));
  if (el.width !== w || el.height !== h) {
    el.width = w;
    el.height = h;
  }
  const ctx = el.getContext('2d');
  if (ctx === null) return;
  const trace = world.trace;
  const trend = world.trend;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  // The tape's own frame: a hair of the panel's edge colour, so the strip reads as an instrument
  // and not as a shadow under the bar.
  ctx.strokeStyle = 'rgba(244, 239, 228, 0.18)';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, cssW - 1, cssH - 1);
  // Zero, drawn where it falls -- and only when the minute's own span contains it. A tape that
  // kept a zero line in the middle while being scaled to a 0.1 m/s minute would be claiming the
  // air is rising when the number next to it says -0.1.
  const per = (cssH - 3) / Math.max(trace.hi - trace.lo, 1e-6);
  /** @param {number} v @returns {number} */
  const yOf = (v) => 1.5 + (trace.hi - v) * per;
  if (trace.lo < 0 && trace.hi > 0) {
    const y0 = yOf(0);
    ctx.beginPath();
    ctx.moveTo(1, y0);
    ctx.lineTo(cssW - 1, y0);
    ctx.stroke();
  }
  const step = (cssW - 2) / (trace.n - 1);
  /** @param {number} count @param {string} colour @returns {void} */
  const line = (count, colour) => {
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = 0; i < count; i += 1) {
      const x = cssW - 1 - i * step;
      if (i === 0) ctx.moveTo(x, yOf(trace.ago(i)));
      else ctx.lineTo(x, yOf(trace.ago(i)));
    }
    ctx.stroke();
  };
  if (trace.count > 1) line(trace.count, 'rgba(244, 239, 228, 0.72)');
  if (!trend.improving) return;
  // The window being compared, in tape samples rather than physics steps. The estimator runs every
  // step and the tape every quarter second; the seconds are the thing they share, and asking the
  // tape for 360 of its 240 samples colours the whole minute and says nothing about this window.
  line(Math.min(trace.count, Math.round(TREND.window / TAPE_DT)), '#ffb43c');
  // Which way the aircraft was going while the window rose. The variometer cannot say this and a
  // player cannot remember it, which is the whole reason the window keeps the bank beside it.
  const y = yOf(trace.ago(0));
  ctx.fillStyle = '#ffb43c';
  ctx.beginPath();
  if (trend.side === 0) {
    ctx.moveTo(cssW - 6.5, y + 3);
    ctx.lineTo(cssW - 3.5, y - 3);
    ctx.lineTo(cssW - 0.5, y + 3);
  } else if (trend.side > 0) {
    ctx.moveTo(cssW - 7.5, y - 3.5);
    ctx.lineTo(cssW - 1, y);
    ctx.lineTo(cssW - 7.5, y + 3.5);
  } else {
    ctx.moveTo(cssW - 1, y - 3.5);
    ctx.lineTo(cssW - 7.5, y);
    ctx.lineTo(cssW - 1, y + 3.5);
  }
  ctx.closePath();
  ctx.fill();
}

/** @returns {void} */
function hud() {
  const g = world.glider;
  if (g === null || world.task === null || world.sky === null) return;
  dom.hint.textContent = world.blind > 0.5 ? HINT.cloud : HINT.fly;
  const mark = activeMark(world.task);
  const d = distanceTo(g.x, g.z, mark);
  const { flySpeed, markBearing, need } = instruments(g, world.task, world.expectedClimb);

  dom.alt.textContent = String(Math.max(0, Math.round(g.agl)));
  dom.spd.textContent = String(Math.round(g.ias * 3.6));
  const w = g.wAir;
  dom.vz.textContent = `${w >= 0 ? '+' : ''}${w.toFixed(1)}`;
  dom.vz.style.color = w > 0.25 ? 'var(--lift)' : w < -0.25 ? 'var(--sink)' : 'var(--cream)';
  // The wing's angle to the horizon, which the frame cannot say for itself. `src/cam.js` holds
  // the frame level on purpose, so at a steep bank the aircraft is a line crossing a sky that
  // has not moved and the picture alone cannot tell the two apart: this is the half of it the
  // panel owns. Right wing down is positive bank, so the letter says which side is down.
  const bankDeg = (g.bank * 180) / Math.PI;
  dom.bank.textContent = Math.abs(bankDeg) < 0.5 ? '0°'
    : `${Math.round(Math.abs(bankDeg))}°${bankDeg > 0 ? 'R' : 'L'}`;
  const frac = clamp(0.5 + w / 6, 0, 1);
  dom.varioFill.style.width = `${(frac * 100).toFixed(1)}%`;
  dom.varioFill.style.background = w > 0 ? 'var(--lift)' : 'var(--sink)';
  // The number stays the colour of its own level -- amber there means climb, and giving one pixel
  // both meanings would make the strip's amber mean nothing. Whether it is rising is the strip's.
  paintTape();
  // The tone follows the same reading on the day's own clock, and goes quiet when the day is over.
  // Its silence then is not a change of the player's mind, so `enabled` is left alone.
  world.tone.set(w, world.time, world.flying ? 1 : 0);
  const label = toneLabel();
  if (dom.tone.textContent !== label) dom.tone.textContent = label;
  const lookLabel = cam.asternWant === 1 ? 'look ahead' : 'look back';
  if (dom.look.textContent !== lookLabel) dom.look.textContent = lookLabel;
  dom.markDist.textContent = `${(d / 1000).toFixed(1)} km`;
  // Which way to turn. Everything else in the panel is a number about the leg; this is the only
  // thing that says where the leg is, and without it the turnpoint is a rumour.
  dom.bearing.style.transform = `rotate(${((markBearing * 180) / Math.PI).toFixed(1)}deg)`;
  dom.markName.textContent = world.task.done ? 'task complete' : mark.label;
  // The glide computer says how much height the leg *costs* over what is in hand, so positive is
  // the bad news. This was read the other way round -- straight from its own docstring, which
  // disagreed with its formula -- and the opening frame, holding 946 m for a leg that costs 385,
  // told every player who ever opened the game that they were 561 m short of the first turnpoint.
  dom.need.textContent = need > 0
    ? `short by ${Math.round(need)} m — find lift`
    : `${Math.round(-need)} m to spare`;
  dom.need.style.color = need > 0 ? '#ff9a72' : 'var(--cream)';
  dom.stf.textContent = `fly ${Math.round(flySpeed)}`;
  // Where the other glider is. The one number in the panel that is not about the air or the
  // aircraft: it is the reason to want the leg flown well, and it is measured along the course
  // rather than through the air, because two gliders on different legs are not near each other in
  // any sense a race cares about.
  dom.rival.textContent = race().words;
  // Which way the air is moving, at the height the aircraft is at. The opening card's rule -- aim
  // under a cloud's upwind edge -- cannot be carried out without this, and the rule has a boundary
  // the player cannot see, which is the condensation level itself: a fed cloud is pinned to its
  // column's axis AT THE DAMP LAYER (`axis(min(top, LCL))` in sky.js), so below that line the column
  // lies upwind of its cloud and above it the same column lies downwind. Measured by kinship on the
  // day-1 sky -- a cloud and the source sharing its seed -- 45 of 45 columns lie upwind at 600 m agl
  // and 41 of 45 at 900 m, against 6 of 36 at 1200 m and 0 of 17 at 1500 m. What the rule is worth,
  // aimed at the ground instead of the sky: at 600 m agl flying to a cloud's middle lands you inside
  // a live core 4 per cent of the time, its upwind edge 46 per cent; at 900 m, 64 and 70; at 1200 m,
  // 54 and 13, which is the crossover again. A real glider's flight computer shows the same number;
  // this names the wind and leaves the aiming to the player.
  const wind = world.sky.wind(g.alt);
  dom.windText.textContent = `wind ${wind.speed.toFixed(1)} m/s`;
  // The afternoon as a thing that runs out. Digits until the last two minutes, and then the thing
  // the pilot is actually asking: how long have I got. Same salmon the glide computer uses for bad
  // news, because it is the same kind of news, measured against the same height.
  const left = AFTERNOON_SECONDS - world.sky.time;
  dom.light.textContent = left > 120
    ? clockTime(world.sky.hour)
    : `light in ${formatTime(Math.max(0, left))}`;
  dom.light.style.color = left <= 120 ? '#ff9a72' : 'var(--cream)';
  dom.windArrow.style.transform
    = `rotate(${(((Math.atan2(wind.z, wind.x) - g.heading) * 180) / Math.PI).toFixed(1)}deg)`;
  dom.day.textContent = String(world.day + 1);
}

/** Headwind component toward a mark, m/s. Positive is into the wind. */
/**
 * @param {import('./glider.js').Glider} g @param {Mark} mark @returns {number}
 */
function headwindTo(g, mark) {
  const dx = mark.x - g.x;
  const dz = mark.z - g.z;
  const d = Math.hypot(dx, dz) || 1;
  const w = need(world.sky, 'air').wind(g.alt);
  return -(w.x * dx + w.z * dz) / d;
}

// --- input --------------------------------------------------------------
// Two channels, and the model reads whichever one is holding the stick.
//
// They used to write into one shared `world.stick`, and `readKeys()` runs on every animation
// frame: a finger's value was overwritten with the keyboard's zeroes before the physics saw it,
// so on a phone you could press and drag as hard as you liked and the sailplane never answered.
// It showed up as a screenshot taken with the stick held at half deflection for six seconds
// coming back with wings level, which is not what half aileron does.
/** @type {Set<string>} */
const keys = new Set();
const NO_STICK = { aileron: 0, elevator: 0 };
/**
 * Two channels. `drag` is null unless a finger is down, and a finger outranks the keys.
 * @type {{key: {aileron: number, elevator: number},
 *   drag: {aileron: number, elevator: number}|null}}
 */
const input = { key: { aileron: 0, elevator: 0 }, drag: null };

/** @returns {void} */
function readKeys() {
  let a = 0;
  let e = 0;
  if (keys.has('ArrowLeft') || keys.has('KeyA')) a -= 1;
  if (keys.has('ArrowRight') || keys.has('KeyD')) a += 1;
  if (keys.has('ArrowUp') || keys.has('KeyW')) e += 1;
  if (keys.has('ArrowDown') || keys.has('KeyS')) e -= 1;
  input.key.aileron = a;
  input.key.elevator = e;
}

/** A finger on the glass outranks the keyboard, because you cannot miss the one you are holding. */
/** @returns {{aileron: number, elevator: number}} */
function stickNow() {
  return input.drag === null ? input.key : input.drag;
}

/** @type {number|null} The one pointer this file answers to, or none. */
let dragId = null;
/** @type {{x: number, y: number}|null} Where that pointer first touched, in CSS pixels. */
let dragOrigin = null;

/** @param {PointerEvent} ev @returns {void} */
function pointerStart(ev) {
  if (world.handsOff || dragId !== null) return;
  dragId = ev.pointerId;
  input.drag = { aileron: 0, elevator: 0 };
  dragOrigin = { x: ev.clientX, y: ev.clientY };
  const pad = 84;
  dom.pad.style.left = `${clamp(ev.clientX, pad, window.innerWidth - pad) - 84}px`;
  dom.pad.style.top = `${clamp(ev.clientY, pad, window.innerHeight - pad) - 84}px`;
  dom.pad.classList.add('show');
  dom.knob.style.transform = 'translate(0px, 0px)';
}

/** @param {PointerEvent} ev @returns {void} */
function pointerMove(ev) {
  if (ev.pointerId !== dragId || dragOrigin === null || input.drag === null) return;
  const dx = clamp((ev.clientX - dragOrigin.x) / 62, -1, 1);
  const dy = clamp((ev.clientY - dragOrigin.y) / 62, -1, 1);
  input.drag.aileron = dx;
  input.drag.elevator = -dy;
  dom.knob.style.transform = `translate(${dx * 46}px, ${dy * 46}px)`;
}

/** @param {PointerEvent} ev @returns {void} */
function pointerEnd(ev) {
  if (ev.pointerId !== dragId) return;
  dragId = null;
  input.drag = null;
  dom.pad.classList.remove('show');
}

// --- cards --------------------------------------------------------------
/**
 * Say out loud when the card shown has more words below its box.
 *
 * A panel of prose that ends mid-line at a rounded border reads as finished, and on a 360 px phone
 * the instruments card used to hide most of what the instruments mean. The card is scrollable --
 * `touch-action: pan-y` -- but a affordance nobody can see is not one.
 */
/** @returns {void} */
function markScrollable() {
  const card = document.querySelector('#cards .card:not([hidden])');
  if (card === null) return;
  const body = card.querySelector('.body');
  if (body === null) return;
  card.toggleAttribute('data-more', body.scrollHeight > body.clientHeight + 2);
}

/** @param {string|number} which @returns {void} */
function showCard(which) {
  for (const k of ['0', '1', '2', 'over']) dom[`card${k}`].hidden = k !== String(which);
  dom.cards.hidden = false;
  // While a card is up it is saying what the caption pill says, and its button sits where the
  // control words sit, so both of those go quiet.
  document.body.classList.add('briefing');
  markScrollable();
}

/** @returns {void} */
function hideCards() {
  dom.cards.hidden = true;
  document.body.classList.remove('briefing');
  world.handsOff = false;
}

// --- main loop ----------------------------------------------------------
/** @type {ReturnType<typeof createRenderer>|null} */
let renderer = null;
let last = 0;
let accumulator = 0;

/** @param {number} now @returns {void} */
function frame(now) {
  requestAnimationFrame(frame);
  if (last === 0) last = now;
  let dt = (now - last) / 1000;
  last = now;
  if (dt > 0.25) dt = 0.25;
  readKeys();
  if (!world.frozen) {
    accumulator += dt;
    while (accumulator >= SIM_DT) {
      step(SIM_DT);
      accumulator -= SIM_DT;
    }
  }
  if (renderer === null) return;
  cam.aspect = window.innerWidth / Math.max(1, window.innerHeight);
  // A frozen world means a pose, and a pose is a number of simulated seconds. Converging the chase
  // rig on wall-clock time made the painted frame depend on how long the screenshot round-trip
  // took: after a pose moved the ship, the eye was still travelling, and the same day photographed
  // differently on two machines. `harness.step` and `harness.settle` move the camera themselves.
  camStep(world.frozen ? 0 : dt);
  renderer.resize(window.innerWidth, window.innerHeight, 2);
  renderFrame();
  hud();
  if (world.caption !== '' && world.time > world.captionUntil) {
    dom.caption.classList.remove('show');
    world.caption = '';
  }
}

/** @returns {void} */
function renderFrame() {
  // The whole flight has to exist to paint it. `cloudFrame` and friends call this directly, so
  // "nothing to paint yet" is a real answer, and a quieter one than a TypeError.
  if (renderer === null || world.sky === null || world.glider === null || world.flock === null
    || world.height === null) return;
  const g = world.glider;
  const view = camView();
  // What the air round the eye is doing to sight. The eye, not the ship: the camera hangs 40 m
  // behind, and at a 90 m visibility that is the difference between a horizon and none.
  const blind = world.sky === null ? 0 : world.sky.blindness(view.eye[0], view.eye[1], view.eye[2]);
  if (blind > 0.5 && !world.inCloud) {
    world.inCloud = true;
    // What the sentence may claim is set by measurement, reading the horizon's contrast off painted
    // frames. Flying INTO the densest pile of the day, the horizon ahead is down to 3.4 levels of
    // contrast -- invisible over a flat field -- at blindness 0.30, and it stays under 3.5 all the
    // way in to 0.77, so by the time this fires at 0.5 the sky is not "going", it has gone. Flying
    // OUT, the same line is back at 7.1 levels while the model still calls the eye 0.58 blind, so
    // "is going" is not true that way round either. `margin` in tools/capture.mjs is the outbound
    // frame and says so on screen.
    //
    // Which leaves the instruction, which is true in every frame this caption can be on screen for:
    // while the medium is between the eye and the sky, the variometer is what flies the aircraft and
    // the wingtip is how a pilot checks it. The horizon itself gets its own line when it is actually
    // back, below, and the state has its own line the whole time, bottom right.
    say('Inside the cloud — fly on the variometer until the wingtip finds the horizon again.', 8);
  } else if (blind < 0.3 && world.inCloud) {
    world.inCloud = false;
    // The other half of the promise, which used to pass in silence: at 0.3 the horizon is back at
    // 12 levels, and a player who has just flown blind needs to be told that the picture they can
    // trust has returned, rather than having to notice it.
    say('Out of the cloud — the horizon is back.', 5);
  }
  world.blind = blind;
  /** @type {Array<{x: number, y: number, z: number}>} */
  const markers = [];
  if (world.task !== null && !world.task.done) {
    const m = activeMark(world.task);
    markers.push({ x: m.x, y: heightAt(world.height, m.x, m.z), z: m.z });
  }
  renderer.draw({
    cam: view,
    // The day's own clock, not the wall clock: a cumulus's surface boils, and a screenshot has to
    // be a picture of one state rather than of however long the machine took to paint it.
    time: world.time,
    // Where the sun actually is at this moment of the afternoon, which is the same number the
    // convection is being driven by -- so the shadow a cloud casts and the lift under it belong to
    // one hour rather than to two.
    sun: sunAt(world.sky.hour),
    sky: world.sky,
    // The sky's own weather, for the one thing the sky shader cannot derive: which way the ice at
    // nine kilometres is being pulled. Same wind the cumulus lean by, a thousand metres higher.
    wind: windAt(LCL + 1000),
    flock: world.flock,
    trail: world.trail,
    glider: { x: g.x, y: g.alt, z: g.z, heading: g.heading, gamma: g.gamma, bank: g.bank },
    // The other sailplane, in the same shape: it is the same mesh, and the renderer should not have
    // to know which of the two it is looking at.
    rival: world.rival === null ? null
      : { x: world.rival.glider.x, y: world.rival.glider.alt, z: world.rival.glider.z,
        heading: world.rival.glider.heading, gamma: world.rival.glider.gamma,
        bank: world.rival.glider.bank },
    markers,
    blind,
  });
}

/** @param {string} message @returns {void} */
function fatal(message) {
  const card = dom.card0;
  const heading = card.querySelector('h1');
  const paragraphs = card.querySelectorAll('p');
  const button = card.querySelector('button');
  // Never silent.  This handler used to bail unless card-0 already held an h1, two paragraphs and
  // a button -- and card-0 holds ONE paragraph -- so a GLSL compile failure opened the game as
  // normal, left `window.cloudbase` defined, printed nothing, and every harness call answered
  // "no renderer yet".  A failure nobody can see is a failure that did not happen, so the message
  // goes to the console first and into whatever the card can carry after that.
  console.error(`cloudbase: ${message}`);
  if (heading === null || paragraphs.length === 0) {
    // And the title, because a harness that never reads the console still reads that.
    document.title = `cloudbase: ${message}`;
    return;
  }
  heading.textContent = 'This browser cannot draw it';
  paragraphs[0].textContent = message;
  if (paragraphs.length > 1) {
    paragraphs[1].textContent = 'Cloudbase needs WebGL2. Everything else about it -- the '
      + 'convection, the glide polar, the MacCready solution -- is plain JavaScript and still runs.';
  }
  if (button !== null) {
    button.textContent = 'Cannot launch';
    button.disabled = true;
  }
}

/** @returns {void} */
function main() {
  for (const n of ['world', 'alt', 'spd', 'vz', 'bank', 'day', 'varioFill', 'trend', 'tone', 'look',
    'markDist', 'markName', 'need',
    'caption', 'pad', 'knob', 'bearing', 'cards', 'hint', 'overKicker', 'overTitle', 'overLine',
    'overScore']) {
    dom[n] = id(n);
  }
  for (const k of ['0', '1', '2', 'over']) dom[`card${k}`] = id(`card-${k}`);
  dom.stf = id('stf');
  dom.rival = id('rival');
  dom.windArrow = id('windArrow');
  dom.windText = id('windText');
  dom.light = id('light');

  world.height = generateHeightmap(DAY_SEED);
  try {
    renderer = createRenderer(canvas(), world.height);
  } catch (e) {
    // WebGL failure arrives as an Error; anything else thrown here is worth reading too, so both
    // are put in the card's words rather than as "[object Object]".
    fatal(e instanceof Error ? e.message : String(e));
    return;
  }
  launch(0);
  // The one line of control help. What a person has to press depends on what they are holding, and
  // on a phone "arrow keys" is a sentence about somebody else's device.
  coarse = window.matchMedia('(pointer: coarse)').matches;
  HINT.fly = coarse ? 'drag anywhere to fly' : 'arrow keys to fly';
  dom.hint.textContent = HINT.fly;

  document.addEventListener('keydown', (e) => {
    if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
    // `T` is the same switch as the button and goes through it, so the two cannot disagree about
    // what the button says. A keydown is a gesture, which is all the audio rule asks for.
    if (e.code === 'KeyT' && !e.repeat) {
      e.preventDefault();
      toggleTone();
      return;
    }
    if (e.code === 'KeyB' && !e.repeat) {
      e.preventDefault();
      setLook(cam.asternWant === 0);
      return;
    }
    keys.add(e.code);
  });
  document.addEventListener('keyup', (e) => keys.delete(e.code));
  dom.tone.addEventListener('click', toggleTone);
  dom.look.addEventListener('click', () => setLook(cam.asternWant === 0));
  dom.world.addEventListener('pointerdown', pointerStart);
  window.addEventListener('pointermove', pointerMove);
  window.addEventListener('pointerup', pointerEnd);
  window.addEventListener('pointercancel', pointerEnd);

  // Turning the phone changes how much of a card fits, and a card that used to fit may not.
  window.addEventListener('resize', markScrollable);

  for (const button of document.querySelectorAll('#cards button')) {
    button.addEventListener('click', () => {
      if (button.hasAttribute('data-fly')) {
        const task = need(world.task, 'task');
        launch(world.landed === null ? world.day : (task.done ? world.day + 1 : world.day));
        hideCards();
        say(`Release. ${task.marks[1].label}, and the sky over the field is already building.`, 6);
      } else {
        // A button with neither attribute is a mistake in the page, not a card to show.
        const next = button.getAttribute('data-next');
        if (next !== null) showCard(next);
      }
    });
  }
  showCard('0');
  requestAnimationFrame(frame);
}

// The debugging and verification surface: every screenshot and test in this project drives the
// model through this object rather than through the pixels.
/**
 * The harness a screenshot or a test drives. Named rather than assigned straight onto `window`
 * so `types.d.ts` can call it by `typeof` -- the exact object, with nothing to keep in step by
 * hand -- and so the shape a tool sees is the shape the app builds.
 */
const harness = {
  world,
  freeze() { world.frozen = true; },
  resume() { world.frozen = false; },
  /**
   * @param {number} seconds @param {boolean} [render]
   * @returns {Record<string, unknown>}
   */
  step(seconds, render = true) {
    // A pose is a number of seconds, and this refuses anything else. `step(undefined)` used to be
    // accepted: no physics ran, and `camStep` multiplied the camera's smoothing factor by
    // undefined -- NaN in the eye, a canvas with nothing on it, and a screenshot that looked like
    // a dark sky rather than like a test that had asked for nothing.
    if (!Number.isFinite(seconds)) {
      throw new TypeError(`step() needs a number of seconds, got ${String(seconds)}`);
    }
    let left = seconds;
    while (left > 1e-9) {
      const d = Math.min(SIM_DT, left);
      step(d);
      left -= d;
    }
    camStep(seconds);
    if (render) renderFrame();
    hud();
    return this.state();
  },
  /**
   * Let the chase rig catch up with the ship without moving the day.
   *
   * A pose that places the ship has to wait for the camera, and waiting with `step` advances the
   * sky and the flock by the same seconds -- the picture then shows a state nobody asked for.
   * `settle` is the rig arriving, which is the only thing the wait was ever for.
   *
   * @param {number} seconds @returns {void}
   */
  settle(seconds) {
    if (!Number.isFinite(seconds)) {
      throw new TypeError(`settle() needs a number of seconds, got ${String(seconds)}`);
    }
    camStep(seconds);
    renderFrame();
    hud();
  },
  /**
   * Ask for the look-back view, through the same switch the button works.
   *
   * The rig takes about a second to come about, so a pose calls this and then `settle`s. `state`
   * reports where the eye got to, so a check can tell a frame that is looking back from one that is
   * still turning.
   * @param {boolean} on @returns {void}
   */
  look(on) {
    setLook(on);
  },
  /** @param {number} aileron @param {number} elevator @returns {void} */
  setStick(aileron, elevator) {
    world.handsOff = false;
    input.drag = { aileron, elevator };
  },
  /** @returns {void} */
  releaseStick() {
    input.drag = null;
  },
  launch,
  /** Put the cards away and take the stick, the way the Launch button does. */
  dismiss() {
    const task = need(world.task, 'task');
    launch(world.landed === null ? world.day : (task.done ? world.day + 1 : world.day));
    hideCards();
  },
  /** What the renderer says it drew, including the framebuffer sample when asked for one. */
  /** Where this frame's clouds land on the screen, in normalised device coordinates. */
  cloudFrame() {
    renderFrame();
    const sky = need(world.sky, 'air');
    const view = need(renderer, 'renderer');
    const g = need(world.glider, 'flight');
    /** @type {Array<{x: number, y: number, r: number, top: number, opacity: number,
     *   feed: number, distance: number}>} */
    const seen = [];
    for (const c of sky.clouds) {
      const n = view.project(c.x, (c.base + c.top) / 2, c.z);
      if (n.w > 0 && Math.abs(n.x) < 1.1 && Math.abs(n.y) < 1.1) {
        seen.push({ x: Number(n.x.toFixed(2)), y: Number(n.y.toFixed(2)), r: Math.round(c.r),
          top: Math.round(c.top), opacity: Number(c.opacity.toFixed(2)), feed: c.feed,
          distance: Math.round(Math.hypot(c.x - g.x, c.z - g.z)) });
      }
    }
    seen.sort((a, b) => a.distance - b.distance);
    return { clouds: sky.clouds.length, parcels: sky.parcels.length, inFrame: seen.length,
      nearest: seen.length > 0 ? seen[0].distance : null, sample: seen.slice(0, 8) };
  },
  /**
   * Where the aircraft itself landed on the screen, in device coordinates.
   *
   * `tools/framefit.mjs` proves the rig fits on a given viewport; this proves the camera that is
   * actually flying does, heading lag included. A screenshot of a subject that is off the edge is
   * a wasted picture, and every number in the readout can be correct while that happens.
   */
  shipFrame() {
    renderFrame();
    const g = need(world.glider, 'flight');
    const view = need(renderer, 'renderer');
    /** @param {number} dx @param {number} dy @param {number} dz */
    const at = (dx, dy, dz) => {
      const n = view.project(g.x + dx, g.alt + dy, g.z + dz);
      return { x: Number(n.x.toFixed(3)), y: Number(n.y.toFixed(3)) };
    };
    // The wing's own axis, from the same three angles `drawShip` builds its model matrix from,
    // rather than the horizontal one. The old version offset along the ground and called the
    // endpoints the tips, so at 71 degrees of bank it reported two points 7 m above and below where
    // the wing actually is -- and every hard turn it certifies as "in shot" was drawing a wing that
    // a person could see leaving the corner of the frame. Dihedral is left out, exactly as
    // `tools/framefit.mjs` leaves it out, so the two measure one line.
    const cg = Math.cos(g.gamma);
    const fwd = [cg * Math.cos(g.heading), Math.sin(g.gamma), cg * Math.sin(g.heading)];
    const rr = [-fwd[2], 0, fwd[0]];
    const rl = Math.hypot(rr[0], rr[1], rr[2]) || 1;
    rr[0] /= rl;
    rr[1] /= rl;
    rr[2] /= rl;
    const up0 = [rr[1] * fwd[2] - rr[2] * fwd[1], rr[2] * fwd[0] - rr[0] * fwd[2],
      rr[0] * fwd[1] - rr[1] * fwd[0]];
    const cb = Math.cos(g.bank);
    const sb = Math.sin(g.bank);
    const w = [rr[0] * cb - up0[0] * sb, rr[1] * cb - up0[1] * sb, rr[2] * cb - up0[2] * sb];
    /** @param {number} k metres along the right wing @returns {{x: number, y: number}} */
    const tip = (k) => at(w[0] * k, w[1] * k, w[2] * k);
    return { centre: at(0, 0, 0), left: tip(-SPAN / 2), right: tip(SPAN / 2) };
  },
  /**
   * Where a point in the world lands on the screen, in the same -1..1 the renderer works in, with
   * `w > 0` meaning in front of the eye.
   *
   * Poses need this: `flock` says where the birds are and the camera says what that looks like, and a
   * screenshot of a subject off the edge of the frame is a wasted picture. `shipFrame` does the same
   * for the aircraft; this does it for anything.
   */
  /**
   * @param {number} x @param {number} y @param {number} z
   * @returns {{x: number, y: number, w: number}}
   */
  project(x, y, z) {
    renderFrame();
    return need(renderer, 'renderer').project(x, y, z);
  },
  /**
   * How high the ground is at a point, in metres above sea level.
   *
   * Poses need this: a knot of birds at 290 m is a fine thing to fly to over a plain and a hillside to
   * stand on if the field happens to be high there, and only the heightmap knows which.
   */
  /** @param {number} x @param {number} z @returns {number} */
  ground(x, z) {
    return heightAt(need(world.height, 'ground'), x, z);
  },
  /**
   * What a reading of the air is worth to the marking drawn in the sky, 0 to 1.
   *
   * Exposed for the same reason `toneHz` is: `tools/capture.mjs` counts the samples that should be
   * painted and compares them with the vertices the renderer says it wrote, and a second copy of the
   * law in the check would agree with the code by luck. It cannot be reached from the
   * page by stringifying either -- `trailStrength` closes over `smoothstep`, and a stringified
   * function carries neither.
   * @param {number} w @returns {number}
   */
  trailStrength,
  /**
   * The pitch a given reading of the air should be singing.
   *
   * Exposed so a check can compare the oscillator against the mapping rather than against a copy
   * of the mapping in the check -- the same reason `markScrollable` is here.
   * @param {number} w @returns {number}
   */
  toneHz(w) {
    return toneHz(w);
  },
  /** What the renderer says it drew, after painting one more frame. */
  info() {
    renderFrame();
    return { ...need(renderer, 'renderer').info(), canvas: [canvas().width, canvas().height] };
  },
  /**
   * Recompute the "more below" cue for whichever card is showing. The capture poses unhide a card
   * to measure it themselves, and the cue is the app's decision, not one for a test to redo.
   */
  markScrollable,
  state() {
    const g = need(world.glider, 'flight');
    const task = need(world.task, 'task');
    const sky = need(world.sky, 'air');
    const mark = activeMark(task);
    return {
      t: world.time, day: world.day,
      // Position, airspeeds, the variometer, the bank, and the panel's own three numbers: exactly
      // what `stepRival` hands the other glider, from the same function, so a tool can fly the game
      // by the readout and an opponent cannot be ahead of it.
      ...legState(g, task, world.expectedClimb),
      gamma: g.gamma,
      stick: { ...stickNow() },
      // What the altimeter is doing, as opposed to the variometer: the air's rise plus the aircraft's
      // sink through it. The number a pilot reads to decide whether a turn is worth holding.
      net: g.climbRate + g.wAir,
      // The strip's own verdict, so a judged frame can insist it is photographing a rising
      // reading rather than a line going nowhere.
      // The marking as the sky sees it: how much track is remembered, and how much of it is lift
      // worth painting. `verts` is what the renderer said it drew last frame, so a marking that is
      // full in the model and invisible on screen cannot pass.
      trail: {
        samples: world.trail.n, held: Number(world.trail.held.toFixed(1)),
        lift: world.trail.buf.filter((_v, i) => i % 5 === 3 && _v > 0).length,
      },
      trend: { delta: Number(world.trend.delta.toFixed(3)), improving: world.trend.improving,
        side: world.trend.side, mean: Number(world.trend.mean.toFixed(3)) },
      // What the audio variometer is doing, read off the oscillator rather than off the intention,
      // so a tool can prove the pitch followed the air rather than the plan.
      tone: {
        enabled: world.tone.enabled, running: world.tone.running, reason: world.tone.reason,
        hz: world.tone.nodes === null ? null
          : Math.round(world.tone.nodes.osc.frequency.value * 10) / 10,
        w: Number(world.tone.w.toFixed(3)),
      },
      // The camera, as an answer to one question: is the eye ahead of the ship or behind it? A
      // look-back frame has to be provably looking back, and `astern` alone would pass on a rig that
      // was told to come about and did not.
      //
      // `graze` answers a question the solved rig cannot: what angle the painted frame actually
      // delivers on the wing. `cam.js` solves for the berth, and then the eye is smoothed towards it
      // and clamped off the ground, so the angle worth holding is the one measured from where the eye
      // has arrived at. A wing that comes back as a hairline is a framing failure that every number
      // in the solver can pass, which is how long it took to notice one.
      cam: { ahead: Number(((cam.x - g.x) * Math.cos(g.heading)
        + (cam.z - g.z) * Math.sin(g.heading)).toFixed(1)), astern: Number(cam.astern.toFixed(3)),
        eye: [Number(cam.x.toFixed(2)), Number(cam.y.toFixed(2)), Number(cam.z.toFixed(2))],
        graze: Number(wingView([cam.x - g.x, cam.y - g.alt, cam.z - g.z],
          g.bank, g.gamma, g.heading).graze.toFixed(4)) },
      n: g.n, clouds: sky.clouds.length, parcels: sky.parcels.length,
      cloudbase: LCL, mark: mark.label, markDistance: distanceTo(g.x, g.z, mark),
      taskIndex: task.index, taskDone: task.done, landed: g.landed, ended: world.ended,
      bestClimb: world.stats.bestClimb, distance: completedDistance(task, g.x, g.z),
      wind: sky.wind(g.alt),
      // The other glider, so a test can hold the race to what it claims and a tool can print the
      // gap it cannot see. `distance` is its own progress along the same course, `gap` is yours
      // less hers, and `finished` / `out` are times on the day's clock or null.
      rival: world.rival === null ? null : {
        x: world.rival.glider.x, z: world.rival.glider.z, alt: world.rival.glider.alt,
        agl: world.rival.glider.agl, ias: world.rival.glider.ias * 3.6,
        marks: world.rival.task.index, mode: world.rival.mode,
        distance: completedDistance(world.rival.task, world.rival.glider.x, world.rival.glider.z),
        gap: race().gap, finished: world.rival.finished, out: world.rival.out,
        landed: world.rival.glider.landed,
      },
    };
  },
  /**
   * The strongest core at a height, where it actually is, and how far its cloud is leaning
   * downwind of it. For tools, and for the onboarding copy that has to say plainly that the
   * cloud and the lift are not in the same place.
   */
  /** @param {number} [y] @returns {Record<string, unknown>} */
  lift(y = world.glider === null ? LCL - 250 : world.glider.alt) {
    const core = need(world.sky, 'air').bestCore(y);
    if (core.source === null) return { w: 0, x: 0, z: 0, y, drift: null };
    const d = core.cloud === null ? null
      : Math.round(Math.hypot(core.cloud.x - core.source.x, core.cloud.z - core.source.z));
    return { w: Number(core.w.toFixed(2)), x: Math.round(core.x), z: Math.round(core.z),
      y: Math.round(y), drift: d, ground: Math.round(core.source.y) };
  },
};

/** The verification surface, as `tools/` and the tests see it. */
/** @typedef {typeof harness} Harness */

window.cloudbase = harness;

main();
