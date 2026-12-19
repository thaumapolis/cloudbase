/*
 * The frames this project is judged on, painted from the file a player is actually given.
 *
 *   nix develop --command node tools/capture.mjs               # compare with tests/golden
 *   UPDATE_GOLDEN=1 nix develop --command node tools/capture.mjs   # record (then look at them)
 *
 * It opens the committed `index.html`, not a bundle of `src/` -- `tools/check.sh` has already
 * proved that file is what the sources build to, and a golden of something nobody ships proves
 * nothing. Each pose then asserts what it claims before a pixel is compared: that the page threw
 * no error, that the aircraft is inside the frame it is supposed to be admired in, that a card's
 * button is where a thumb can reach it, and that the glide computer is telling the truth the model
 * tells. A baseline recorded over a pose that is lying about its own state is just a lie with a
 * file name.
 */
import path from 'node:path';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareGolden, goldenFile, horizonStep, writeGolden } from './golden.mjs';
import { fly, pilotBook } from '../src/pilot.js';
import { TRAIL_INK, TRAIL_LIFT, TRAIL_SECONDS } from '../src/trail.js';
import { AFTERNOON_SECONDS, BLIND_ENVELOPE } from '../src/sky.js';
import { HORIZON_FRAC, framing } from '../src/cam.js';
import { CIRCLE_BANK } from '../src/glider.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, '.tmp', 'shots');

/**
 * Each pose is a state the game reaches by being played, reached the same way every time:
 * `step(seconds)` advances the fixed-step model, `setStick` holds the stick where a hand would.
 */
const POSES = [
  { name: 'opening', width: 1440, height: 900, cards: true, seconds: 0,
    claim: 'the first picture: the card, over a valley and an aircraft already in shot' },
  { name: 'cruise', width: 1440, height: 900, seconds: 12,
    claim: 'hands-off cruise at the speed the polar says to fly' },
  // Flown *to a bank*, not for a duration. `CIRCLE_BANK` is the turn the game itself prices -- the
  // one `circling()` costs the player, the one the rival pilot asks for, the one a thermal is worked
  // at -- so the frame is the interesting turn rather than an extreme, and the pose is a state the
  // game reaches on purpose. Holding the aileron for ten seconds made it a function of the roll rate
  // instead: when the trim law changed, the pose arrived at the control stop, the frame meets the
  // wing's line past the bank (64 degrees drawn for 45 flown), and the down tip arrived *behind the
  // caption pill*. The stop bank is not this frame's job; `tests/framing.test.mjs` sweeps to it.
  { name: 'turn', width: 1440, height: 900, seconds: 30, hold: CIRCLE_BANK,
    claim: 'the thermal circle the game prices, with the horizon level and the whole wing in shot' },
  // The race, photographed thirty-five seconds after the release: the other glider still 420 m ahead
  // and 60 m right of the course line, and the sentence that tells the player what they are looking at
  // still on screen (it is said at thirty seconds and lasts nine). The mechanism is
  // checked elsewhere by being flown -- `tools/pilot.mjs` reports its gap on days 1 and 2, and
  // `tests/framing.test.mjs` holds the release inside a portrait sweep -- and this is the frame that
  // answers the question none of that can: was it *painted*. The renderer counts the sailplanes it
  // submitted, and the projection says whether the one you are racing is inside the picture.
  { name: 'rival', width: 1440, height: 900, seconds: 35, stick: [0, 0],
    claim: 'the other glider on the same course, and the sentence that says what it is' },
  // The flock is the one readout of lift that works when there is no cloud, so one judged frame has
  // to hold a knot rather than a scatter. `knot` is the list of stand-off ranges, in metres, the
  // search may photograph from; the knot is looked for rather than timed, because knots come and go
  // with the sky. A stand has to hold 150 m of air under the ship, no cloud of any opacity within
  // 900 m -- the claim the instrument card makes -- and no bird within 25 m of the lens, and the eye
  // is then dropped below the flock so that the knot sits in `KNOT_BAND`: above the horizon line,
  // against sky rather than haze. That they *work* the lift is `birds.test.mjs`'s business; what the
  // frame is asked to prove is that the birds are here, and painted as a flock.
  //
  // The one stand-off is 100 m, chosen by photographing the same knot at 90, 130, 150, 220, 300, 400,
  // 550 and 700 m rather than by arithmetic, and it is still the right choice for the reason it was
  // chosen then: under about 190 m the mark grows as 1/range and the birds become birds -- at 100 m a
  // swift is some 30 px of swept wing -- and the frame holds the swarm, the column it stands in, and
  // the airfield under all of it, which is the story the caption tells.
  //
  // What has changed underneath the choice is the far end. This comment used to record that the ink
  // the flock puts on the frame *saturates* with range -- 0.16 per cent at 90 m, 0.17 at 400 and
  // beyond, because the footprint was held open and the ink was not priced -- which made a flock at
  // three kilometres paint as hard as one at a hundred metres, and made a two-kilometre flock look like
  // grit that never moved. `Flock.fill` now divides the ink by the square of the magnification the
  // floor applies, and the same subtraction measures 0.14 per cent at 100 m, 0.04 at 300, 0.02 at 700
  // and 0.01 at 1500: the flock is a near instrument, which is what a swift is.
  { name: 'knot', width: 1440, height: 900, seconds: 180, knot: [100],
    claim: 'a knot of swifts marking the lift, near enough to read as a flock, saying so' },
  { name: 'portrait', width: 390, height: 844, dsf: 2, touch: true, seconds: 10,
    claim: 'a phone held upright: the aircraft, the bar, and the leg panel, none of them clipped' },
  // A 390 px screen has no room beside a card, so on a phone the aircraft waits behind it; the
  // wide frames are the ones that can hold both, and the assertion below says so where it is true.
  { name: 'portrait-card', width: 390, height: 844, dsf: 2, touch: true, cards: true, seconds: 0,
    claim: 'the opening card on a phone, bottom-anchored with its button on screen' },
  // The smallest Android viewport still worth designing for. It is a judged frame because this is
  // where the reading cards run out of room, and where they were silently doing so: at 360 px wide
  // the instruments card hid 355 px -- all four of its meanings -- below a rounded border.
  { name: 'small-card', width: 360, height: 640, dsf: 2, touch: true, cards: true, seconds: 0,
    claim: 'a small phone held upright: every card either fits or says it has more below' },
  { name: 'landscape', width: 844, height: 390, dsf: 2, touch: true, seconds: 10,
    claim: 'the same phone turned sideways, where the vertical is the tight axis' },
  // The frame a player reaches the moment they climb through a base, and the one state this project
  // used to render as the faceted inside of a shell. It is a pose rather than a flight because a
  // launched glider starts 350 m under the condensation level and a glide takes it further down;
  // `inCloud` puts the ship where a thermal would have, and every assertion below is still read
  // from the model and the painted frame.
  { name: 'incloud', width: 1440, height: 900, seconds: 8, inCloud: 0, horizon: [0, 5],
    claim: 'inside a cumulus: no horizon, no ground, and the instruments saying what to do' },
  // Flown OUT of the same pile, and stopped where the model still calls the eye blind. The two
  // directions are not the same sky and this frame is the proof, read off the painted picture.
  // Measured along one straight line walking into the day's densest pile -- eleven points,
  // 2026-12-15, on the blended shell (`.tmp/probe-horizon.mjs`) -- the line ahead is still at 5.0
  // levels at blindness 0.42, is under the three levels an eye can pick out across a flat field by
  // blindness 0.82, and is down to 0.6 at 0.89. Coming the other way, at the blindness this pose
  // stops at (0.52-0.62) the same line is already back at 4.9: faint, above the floor, the horizon
  // a pilot steers on. So "blind" in this game means "what is
  // ahead has gone", not "the frame is white", and one number measured at the eye still cannot tell
  // the two directions apart. Placed just outside the envelope and walked outward, because
  // blindness is measured at the eye and the chase camera hangs 40 m behind the ship.
  //
  // The band's lower bound is that floor and nothing more: `horizonStep` calls three levels the
  // least an eye picks out, so this frame fails if the line has not come back. The measured value
  // is printed with every run. The upper bound only guards against measuring something that is not
  // a horizon at all -- an instrument edge, a cloud's own flank -- rather than claiming the exit
  // ought to look a particular way.
  //
  //
  // Both bands were re-measured on 2026-12-18 after the chase rig stopped aiming down the flight
  // line, because the line they measure is painted from an eye that moved: `incloud` now reads 3.7
  // levels and `margin` 11.4, against the 0.6 and 4.9 above. Both frames were looked at before the
  // numbers were moved, and both still say what the pose claims -- inside is a grey void with a
  // wingtip in it and no line anywhere, and leaving is a washed-out landscape with a horizon you
  // could steer on. The lower bounds are unchanged and carry the claim; the upper bounds are the
  // "is this a horizon or an instrument edge" guard, which has to be set where the picture actually
  // lands rather than where the old rig happened to land it.
  // What this pose deliberately does NOT claim is the caption. The warning lives eight seconds and
  // the saturated core of a cumulus is hundreds of metres across: a pilot who flew deep in cannot be
  // out that fast, so the exit is flown here in silence, which is what the game actually does.
  { name: 'margin', width: 1440, height: 900, seconds: 8, inCloud: 0, blindTo: [0.52, 0.62],
    horizon: [3, 16],
    claim: 'leaving a cumulus: the model calls the eye blind and the horizon is already back' },
  // The card's hardest sentence, photographed. "Small and creeping up means lift is that way"
  // is only usable if the panel shows a minute of readings rather than one number, so this pose
  // flies the day's own air, hands off the controls and on the trim, until three things are true
  // in the same instant: the window the panel is comparing reads higher than the one before it,
  // the reading itself is still too weak to be worth circling in, and the game has said the
  // sentence out loud. Nothing is placed and nothing is staged -- the day is asked for the state
  // with its own fixed step, so the instant is the same on every machine, and if the app stops
  // saying it the walk runs out and the pose reports what it was looking for.
  { name: 'edge', width: 1440, height: 900, seconds: 0, edge: true,
    claim: 'the strip under the variometer climbing a column edge while the game says so' },
  // The same instant on the smallest phone worth designing for, because that is where the bottom
  // of the screen is contested: the sentence, the tape it describes and the audio variometer's
  // button all live there, and any one of them can be pushed under another.
  { name: 'edge-phone', width: 390, height: 844, dsf: 2, touch: true, seconds: 0, edge: true,
    claim: 'that column edge on a phone: strip, sentence and tone button, none over another' },
  // The variometer's memory, painted where it was read. Flown rather than staged for the same
  // reason `edge` is flown: the frame is a claim about what the day does to a pilot, and a marking
  // placed by hand would be a picture of somebody's arithmetic. The pilot is `src/pilot.js`, the
  // one that flies days 1 and 2 home with nothing but the panel, so the specks in this frame are the
  // record of a flight the game can actually be flown on -- drifting on the wind, as they please.
  { name: 'trail', width: 1440, height: 900, seconds: 0, flown: true,
    claim: 'the air already flown, seen from in front: the pilot has turned the camera on the column she left and is flying on from' },
  // The same second of the same flight on a phone, because the marking is sized in CSS pixels and a
  // phone is half the size of the monitor it was judged on. `trailPx` is the law this checks.
  { name: 'trail-phone', width: 390, height: 844, dsf: 2, touch: true, seconds: 0, flown: true,
    claim: 'that memory of the air reads as a mark and not a smudge on a 390 px screen' },
];

/**
 * Where a knot's middle is held in the frame, in the renderer's -1..1, and what the pose accepts.
 *
 * `cam.js` puts the horizon `HORIZON_FRAC` (0.0801) of a frame height up, so every part of this band
 * has sky behind it. The aim is the third of the picture a photograph of a flock would be framed at;
 * the band is wide enough for a viewport whose field differs and narrow enough that a knot which slid
 * down onto the haze line is still a failure.
 */
const KNOT_BAND = { aim: 0.28, min: 0.12, max: 0.42 };

/**
 * How tight the pocket has to be, as well as how big: a radius in metres and a count inside it.
 *
 * `Flock.mass` counts birds within the game's own knot radius (120 m), and a pocket spread through a
 * sphere that size reaches the frame as scattered marks with clear sky between -- which is what this
 * pose photographed under a caption calling it a knot. A knot that reads as one thing has a *core*,
 * and the count is set from what the flock now actually holds: with `birds.js` recruiting to the
 * biggest knot in sight and holding the knot's own middle, the afternoon keeps 22-36 birds within
 * 120 m of a pocket and 11-17 within 40 m. Fourteen inside 40 m is therefore both tight enough to
 * photograph as one object and something the day gives without the search being tuned to find it --
 * at this figure the sweep stops in the first second rather than hunting for a special minute.
 */
const KNOT_CORE = { radius: 40, want: 14 };

/**
 * How long the `edge` pose will fly looking for a column's edge, in seconds of day.
 *
 * Ten minutes at the trim speed the polar picks is about 17 km of valley, which is two or three
 * columns' worth of spacing (`sky.js` puts the sources 1.7 km apart and the working ones further),
 * and the release height outlasts it at a 0.7 m/s sink. A walk that came up empty would be a
 * fact about the day worth printing, not a frame to accept.
 */
const EDGE_WALK_SECONDS = 600;

/**
 * Which day the marking is photographed on, and how long the pose will fly to catch it there.
 *
 * Day 2, because it is the only day whose sky is worth a picture of this instrument. The first
 * twenty minutes of each were flown with `tools/pilot.mjs` and scanned: on day 1 the strongest air
 * the memory ever held was +0.74 m/s and on day 3 +0.78, so on those days the marking has nothing
 * to say except *marginal* -- and the colour law has a range precisely because +0.2 and +2.3 are
 * different decisions. Day 2 puts the pilot in a -39 deg turn at +2.19 m/s 747 s out, with +2.29
 * m/s still warm in the memory and the whole of it on screen, the oldest sample a minute
 * and more of drift away from where it was read.
 *
 * Fifteen minutes is that with room for the day to breathe. A walk that came up empty prints as a
 * fact about the atmosphere rather than being accepted as a frame.
 */
const TRAIL_DAY = 1;
const TRAIL_FLIGHT_SECONDS = 900;
/** m/s the memory has to hold for the frame to be worth the flight: see `TRAIL_STRONG`. */
const TRAIL_LIFT_WANTED = 1.0;
/** How much of the size-and-warmth cue the frame has to show. One flat colour would prove the
 * marking is on screen and prove nothing about the reading it is supposed to be carrying.
 *
 * This is a stop condition and not only a post-hoc complaint, which is what it used to be: flown to
 * a pilot already settled in a core, the 150 s of memory held nothing but core, and the frame came
 * out spanning 0.33 of the cue at one hot size. Asking the day for a frame that spans the ramp is
 * what asks for the moment a pilot has just arrived in the lift, with the approach still behind her. */
const TRAIL_SPREAD_WANTED = 0.4;
/** Motes drawn, not samples held: sink leaves samples on the books that paint nothing, and a frame
 * of four motes is a smudge rather than a record. */
const TRAIL_MOTES_WANTED = 24;
/**
 * How much of the frame the marking has to paint, measured off the flown frame and then halved, so
 * the check fails on a marking that has become a whisper without failing on a stray cloud.
 */
const TRAIL_INK_FLOOR = 0.004;

for (const pose of POSES) {
  // `seconds` is required, not optional: a pose that does not say how far into the day it is has
  // no meaning, and passing undefined through to the model poisons the camera instead.
  if (!Number.isFinite(pose.seconds)) {
    throw new TypeError(`pose "${pose.name}" does not say how many seconds it is`);
  }
}

// One pose, for when a single frame is the question. Every pose is a fresh page and a flown sky,
// so the whole set is minutes and one of them is seconds -- and a baseline is recorded or compared
// by exactly the same code either way.
const only = process.argv.indexOf('--only');
const wanted = only >= 0 ? process.argv[only + 1].split(',') : POSES.map((p) => p.name);
const unknown = wanted.filter((n) => !POSES.some((p) => p.name === n));
if (unknown.length > 0) {
  console.error(`capture: no pose named [${unknown.join(', ')}]. There are: ${POSES.map((p) => p.name).join(', ')}`);
  process.exit(2);
}
const selected = POSES.filter((p) => wanted.includes(p.name));

const pkg = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(process.env.PLAYWRIGHT_ENTRY).href : 'playwright');
const engine = pkg.chromium ?? pkg.default?.chromium;
const browser = await engine.launch();
const recording = process.env.UPDATE_GOLDEN === '1';
mkdirSync(SHOTS, { recursive: true });
const failures = [];

/** A layout box as four round numbers, for the error lines that quote one. */
/** @param {number[]} b @returns {string} */
const boxText = (b) => b.map((v) => Math.round(v)).join(',');

for (const pose of selected) {
  const page = await browser.newPage({
    viewport: { width: pose.width, height: pose.height },
    deviceScaleFactor: pose.dsf ?? 1,
    ...(pose.touch ? { hasTouch: true, isMobile: true } : {}),
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await page.waitForFunction(() => window.cloudbase !== undefined, { timeout: 30000 });
  // A shader that will not compile does not stop the page: `fatal()` puts the reason on a card and
  // the model keeps going without a renderer, so the next thing this tool touches is a null and
  // the failure says "Cannot read properties of null (reading 'draw')". Read the card first.
  const dead = await page.evaluate(() => {
    const card = document.querySelector('#card-0');
    if (card?.querySelector('h1')?.textContent.includes('cannot draw') !== true) return null;
    return card.querySelector('p')?.textContent ?? 'the page says it cannot draw';
  });
  if (dead !== null) throw new Error(`the renderer refused to start: ${dead}`);
  // A page load is not a state. The animation loop starts at boot and runs the world until
  // `freeze()` lands over CDP, which measured 0.40-0.57 s after load across five loads -- a
  // 1.3 m spread in where the aircraft is, and therefore in the ground under it. Every pose has
  // to begin from an explicit launch, which the day seed makes identical in every run, or the
  // baseline is a photograph of however long the machine took to answer.
  await page.evaluate((showCards) => {
    const cb = window.cloudbase;
    cb.freeze();
    if (showCards) cb.launch(0);
    else cb.dismiss();
  }, pose.cards === true);
  if (pose.stick !== undefined) {
    await page.evaluate((s) => window.cloudbase.setStick(s[0], s[1]), pose.stick);
  }
  // `step()` even at zero seconds, because stepping is what paints the instruments: frozen before
  // the first animation frame the bar still says what the boot markup says, and the first picture
  // of the game was a card headed "You have 900 metres" sitting over a panel reading 0.
  // A pose that names a bank is *servoed* to it: a hand holding a bank is a feedback loop, not a
  // stick left overboard, and commanding one stick position for a fixed time made this photograph a
  // function of the model's roll rate. The day still lands on exactly `seconds`, which is what the
  // clock below the frame is there to prove.
  const state = pose.hold === undefined
    ? await page.evaluate((n) => window.cloudbase.step(n), pose.seconds)
    : await page.evaluate(([rad, secs]) => {
      const cb = window.cloudbase;
      const dt = 0.05;
      for (let t = 0; t < secs - 1e-9; t += dt) {
        cb.setStick(Math.max(-1, Math.min(1, (rad - cb.world.glider.bank) * 6)), 0);
        cb.step(Math.min(dt, secs - t));
      }
      cb.settle(2);
      return cb.state();
    }, [pose.hold, pose.seconds]);
  let settledWalk = '0';
  if (typeof pose.inCloud === 'number') {
    // Two seconds, no more: it is what the camera needs to catch up with the teleport, and the
    // pill that explains the situation says it for eight. Rendering each step is the point --
    // `world.blind` is measured by the frame that is painted, not by a hook.
    const settled = await page.evaluate(([depth, blindTo, envelope]) => {
      const w = window.cloudbase.world;
      const t = [...w.sky.clouds]
        .sort((a, b) => b.opacity * (b.top - b.base) - a.opacity * (a.top - a.base))[0];
      const g = w.glider;
      // Placed on the pile's own +x axis, at a fraction of the blindness envelope: 0 is the middle,
      // 1 is the boundary. The envelope is the ellipsoid sky.js measures with, so the fraction means
      // the same thing wherever a pile happens to be.
      g.x = t.x + t.r * envelope * depth;
      g.z = t.z;
      g.alt = (t.base + t.top) / 2;
      // Pointed away from the pile, because the frame is the way out.
      if (blindTo !== null) g.heading = 0;
      for (let i = 0; i < 4; i += 1) window.cloudbase.step(0.5);
      // Then fly until the model calls the frame as blind as the pose asks. Outward from the middle is
      // the direction this frame is about, and it is robust in a way that standing at a fraction of the
      // cloud's own radius was not: on a day whose biggest pile stood somewhere else, that arithmetic
      // left the ship in clear air and the pose reported blindness 0.00 while asserting 0.52-0.62.
      let extra = 0;
      while (blindTo !== null && w.blind > blindTo[1] && extra < 90) {
        window.cloudbase.step(0.2);
        extra += 0.2;
      }
      window.cloudbase.shipFrame();
      return { state: window.cloudbase.state(), extra, blind: w.blind,
        off: Math.hypot(g.x - t.x, g.z - t.z), radius: t.r,
        until: w.captionUntil - w.time, said: w.caption };
    }, [pose.inCloud, pose.blindTo ?? null, BLIND_ENVELOPE]);
    // The frame is later than the pose's own launch by the settle plus whatever the walk-out cost,
    // and saying so here keeps the clock check below honest instead of merely satisfied.
    settledWalk = settled.extra.toFixed(1);
    const at = pose.seconds + 2 + settled.extra;
    if (Math.abs(settled.state.t - at) > 1e-5) {
      errors.push(`the cloud pose ran to ${settled.state.t.toFixed(3)} s, not ${at.toFixed(1)} s`);
    }
    if (pose.blindTo !== undefined) {
      if (settled.blind < pose.blindTo[0] || settled.blind > pose.blindTo[1]) {
        errors.push(`flying into the cloud stopped at blindness ${settled.blind.toFixed(2)}`
          + `, outside the ${pose.blindTo.join('-')} this pose asks for`);
      }
      // And still at the pile it was aimed at. The day has forty-odd clouds, so "blind" on its own
      // could be somebody else's, and a frame fogged by the wrong pile would look just as plausible.
      // Fifteen per cent of slack because an exit pose flies the ship past the boundary while its
      // own chase camera is still reading the air inside it; a frame that had drifted to a different
      // cumulus is kilometres out, so this still says which one the picture belongs to.
      if (settled.off > settled.radius * BLIND_ENVELOPE * 1.15) {
        errors.push(`the margin pose is ${Math.round(settled.off)} m from the cloud it was placed`
          + ` at, outside its blindness envelope of ${Math.round(settled.radius * BLIND_ENVELOPE)} m`);
      }
    }
  }
  // The clock is the proof that the pose is the pose: `step(n)` from a launched day 0 lands on
  // n seconds and nowhere else, so any stray frame that ran between the calls shows up here
  // rather than as a golden nobody can reproduce.
  if (Math.abs(state.t - pose.seconds) > 1e-6) {
    errors.push(`the pose is ${state.t.toFixed(3)} s into the day, not ${pose.seconds} s`);
  }

  // --- what the pose claims, before any pixel is trusted
  if (pose.cards) {
    const card = await page.evaluate(() => {
      const shown = document.querySelector('#cards .card:not([hidden])');
      const button = shown?.querySelector('button');
      if (!shown || !button) return { missing: 'no card or no button' };
      const r = button.getBoundingClientRect();
      return {
        title: shown.querySelector('h1, h2').textContent.trim(),
      button: button.textContent.trim(),
      inside: r.bottom <= window.innerHeight && r.right <= window.innerWidth && r.top >= 0,
      bottom: Math.round(window.innerHeight - r.bottom),
      briefing: document.body.classList.contains('briefing'),
      alt: document.getElementById('alt').textContent.trim(),
      need: document.getElementById('need').textContent.trim(),
      };
    });
    if (card.missing !== undefined) errors.push(`card: ${card.missing}`);
    else if (!card.inside) errors.push(`card: the ${card.button} button is off screen`);
    else if (!card.briefing) errors.push('card: the caption pill is still talking over the card');
    // The bar behind the card has to be the model's, not the markup's. It used to be the markup's,
    // so the first frame of the game showed 0 metres above ground under a card headed
    // "You have 900 metres and no engine".
    else if (Math.abs(Number(card.alt) - state.agl) > 1) {
      errors.push(`the card opens over an altimeter reading ${card.alt} m, not ${Math.round(state.agl)} m`);
    } else if (/[0-9]+ metres/.test(card.title) && Math.abs(Number(card.alt)
      - Number(card.title.match(/([0-9]+)\s*metres/)[1])) > 1) {
      // The first card makes a promise in words and the bar behind it is the instrument that has
      // to keep it: "You have 900 metres", 900 on the altimeter, at the instant the player reads
      // both. The card quoted the airfield's height and the model quoted a point 2.6 km away.
      errors.push(`"${card.title}" opens with ${card.alt} m on the altimeter`);
    }
    else {
      // What is actually on top at the point where the aircraft is drawn. A card can pass every
      // box test and still be a scrim over the subject of the first frame.
      const over = await page.evaluate(() => {
        const f = window.cloudbase.shipFrame();
        const px = ((f.centre.x + 1) / 2) * window.innerWidth;
        const py = ((1 - f.centre.y) / 2) * window.innerHeight;
        // A non-finite answer is not a failed assertion, it is a failed measurement, and it used
        // to take the whole run down inside elementFromPoint with a message about doubles. Say what
        // was measured instead, so the next one names its own cause.
        if (!Number.isFinite(px) || !Number.isFinite(py)) {
          const g = window.cloudbase.world.glider;
          const c = document.getElementById('world');
          return { bad: { ship: f.centre, inner: [window.innerWidth, window.innerHeight],
            canvas: [c.width, c.height], gl: c.getContext('webgl2')?.getContextAttributes() ?? null,
            alt: g?.alt, x: g?.x, heading: g?.heading } };
        }
        const el = document.elementFromPoint(px, py);
        // #cards is a full-screen scrim and always answers this; the question is whether an opaque
        // card box sits over the aircraft, not whether the scene is dimmed.
        return { occluded: el !== null && el.closest('.card') !== null, ship: f.centre };
      });
      if (over.bad !== undefined) {
        errors.push(`the aircraft's screen position is not a number: ${JSON.stringify(over.bad)}`);
      } else {
        const room = pose.width >= 1024;
        if (room && over.occluded) {
          errors.push(`the first frame puts the card over the aircraft (x ${over.ship.x},`
            + ` y ${over.ship.y})`);
        }
        console.log(`  card "${card.title}" -- ${card.alt} m, "${card.need}",`
          + ` ${card.bottom} px below the ${card.button} button, aircraft`
          + ` ${room ? 'in shot beside it' : `under it (a ${pose.width} px screen has no room)`}`);
      }
    }
    // Every card in turn, not only the one the pose happens to show. Measuring the shown element
    // alone hides the whole class of defect this is about: the card that ran off a 360 px phone was
    // the second one. One card is unhidden at a time, because two cards in the same flex row each
    // measure narrower than a card ever does on its own, and the app -- not this file -- decides
    // when the cue is owed.
    const prose = await page.evaluate(() => {
      const all = [...document.querySelectorAll('#cards .card')];
      const shown = document.querySelector('#cards .card:not([hidden])');
      const rows = all.map((card) => {
        for (const other of all) other.hidden = true;
        card.hidden = false;
        window.cloudbase.markScrollable();
        const body = card.querySelector('.body');
        const box = card.getBoundingClientRect();
        // A HUD panel under a translucent card ghosts its numbers through the prose, which is how
        // the leg panel used to appear inside the card that explains it.
        const under = ['instruments', 'task', 'hint', 'caption'].filter((name) => {
          const el = document.getElementById(name);
          if (getComputedStyle(el).opacity === '0') return false;
          const h = el.getBoundingClientRect();
          return box.left < h.right && h.left < box.right && box.top < h.bottom && h.top < box.bottom;
        });
        return { id: card.id, over: Math.round(body.scrollHeight - body.clientHeight),
          cue: getComputedStyle(card.querySelector('.foot .more')).display !== 'none', under };
      });
      for (const other of all) other.hidden = true;
      shown.hidden = false;
      window.cloudbase.markScrollable();
      return rows;
    });
    for (const row of prose) {
      // A card may run past its box where the screen has run out of room -- that is what the scroll
      // and the cue are for -- but not quietly, and not where there was room to fit it.
      if (row.over > 2 && !row.cue) {
        errors.push(`${row.id} hides ${row.over} px of prose with nothing to say so`);
      }
      if (row.over <= 2 && row.cue) {
        errors.push(`${row.id} promises more prose below than it has`);
      }
      if (row.under.length > 0) {
        errors.push(`${row.id} sits over the ${row.under.join(' and ')}, whose numbers ghost`
          + ` through the card`);
      }
    }
  } else {
    const seen = await page.evaluate(() => {
      const f = window.cloudbase.shipFrame();
      const panel = document.getElementById('need').textContent.trim();
      return { ...f, panel, hint: document.getElementById('hint').textContent.trim(),
        alt: document.getElementById('alt').textContent, day: document.getElementById('day').textContent,
        blind: window.cloudbase.world.blind };
    });
    const out = [seen.centre, seen.left, seen.right]
      .filter((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y)
        || Math.abs(p.x) > 1 || Math.abs(p.y) > 1);
    if (out.length > 0) {
      errors.push(`the aircraft is out of shot: ${JSON.stringify({ centre: seen.centre,
        left: seen.left, right: seen.right, out: out.length })}`);
    }
    // Which way the frame leans, measured off the horizon rather than off the aircraft.
    //
    // The frame does not roll, and the horizon it paints is the ruler for that promise: two points
    // 24 km out at the eye's own altitude both lie in the horizon plane, so the line between them is
    // the horizon as painted, whatever the ground is doing underneath.
    //
    // Asking it of the painted frame rather than of the camera is the point. This file banked the
    // frame with the ship for weeks and had the roll's sign wrong for most of them -- turning the up
    // axis about `[forward.z, 0, -forward.x]` leans it off the aircraft's *left* -- and nothing here
    // noticed, because a roll tips the horizon and the wing by the same amount: every magnitude on
    // file stayed inside its band while the sky turned with the aircraft. Requiring the painted
    // horizon to be level is a check with teeth; requiring it to lean the way the law asked was not.
    if (Math.abs(state.bank) >= 15) {
      const lean = await page.evaluate(() => {
        const cb = window.cloudbase;
        const eye = cb.state().cam.eye;
        const aspect = window.innerWidth / window.innerHeight;
        const a = cb.project(eye[0] + 24000, eye[1], eye[2]);
        const b = cb.project(eye[0], eye[1], eye[2] + 24000);
        // Normalised device coordinates squash the horizontal by the aspect; undoing that turns the
        // number into the angle a person sees, which is the one the law is about. And a line is not
        // an arrow: the two points arrive in whichever order the eye happens to face, so the angle
        // is folded, or a horizon leaning 20 degrees reports itself as one leaning 160.
        let tilt = Math.atan2(b.y - a.y, (b.x - a.x) * aspect) * 180 / Math.PI;
        if (tilt > 90) tilt -= 180;
        if (tilt <= -90) tilt += 180;
        return tilt;
      });
      if (Math.abs(lean) > 0.5) {
        errors.push(`banked ${state.bank.toFixed(1)} degrees with the eye`
          + ` ${state.cam.astern.toFixed(2)} of the way round, the painted horizon leans`
          + ` ${lean.toFixed(1)} degrees: the frame is rolling with the aircraft, and the horizon is`
          + ' the instrument the bank is meant to be read against');
      } else {
        console.log(`  horizon level (${lean.toFixed(2)} deg) through ${state.bank.toFixed(1)}`
          + ` degrees of bank, eye ${state.cam.astern.toFixed(2)} round`);
      }
    }
    // The glide computer, in words. Day 1 opens with 946 m in hand for a leg that costs 385, and
    // the panel used to call that a shortfall of 561 m.
    if (pose.name === 'rival') {
      const rival = await page.evaluate(() => {
        const cb = window.cloudbase;
        const s = cb.state();
        const n = cb.project(s.rival.x, s.rival.alt, s.rival.z);
        return { ships: cb.info().ships, x: Number(n.x.toFixed(2)), y: Number(n.y.toFixed(2)),
          range: Math.round(n.w), gap: Number(s.rival.gap.toFixed(0)),
          words: document.getElementById('rival').textContent.trim() };
      });
      if (rival.ships !== 2) {
        errors.push(`the frame submitted ${rival.ships} sailplanes: the other glider is in the model,`
          + ' flown and scored, and not drawn');
      }
      if (!(Math.abs(rival.x) <= 1 && Math.abs(rival.y) <= 1 && rival.range > 0)) {
        errors.push(`twenty seconds after the release the other glider is off the frame`
          + ` (${rival.x}, ${rival.y}) at ${rival.range} m -- the one moment the race has to be seen`);
      }
      if (rival.range < 250 || rival.range > 700) {
        errors.push(`the other glider is ${rival.range} m out at the release; the frame is posed to`
          + ' hold it as an aircraft, which needs it inside a few hundred metres');
      }
      if (!/other glider/.test(rival.words)) {
        errors.push(`the leg panel says "${rival.words}" where it should say who is in front`);
      }
    }
    if (pose.name === 'cruise' && !/to spare/.test(seen.panel)) {
      errors.push(`the opening surplus reads "${seen.panel}"`);
    }
    // The line in the corner says how to fly -- unless the model itself says the eye is inside a
    // cloud, in which case what it has to say instead is that.
    const controls = pose.touch ? /^drag anywhere/ : /^arrow keys/;
    if (!controls.test(seen.hint) && seen.blind <= 0.5) {
      errors.push(`a ${pose.touch ? 'touch' : 'keyboard'} device is told "${seen.hint}"`);
    }
    console.log(`  ${seen.alt} m, day ${seen.day}, "${seen.panel}", ship at`
      + ` x ${seen.centre.x} y ${seen.centre.y}, tips ${seen.left.x}/${seen.right.x}`);
    // The sentence explains the flight, and the aircraft is what every one of them is talking about,
    // so the pill may not sit on top of it. Measured rather than argued because the collision needs
    // two things to be true at once -- a sentence long enough to be tall, and a viewport short enough
    // to have no room under -- and a landscape phone is exactly that. The wing is sampled across,
    // because a 15 m sailplane is a line on the screen and its middle can clear a pill its tips do not.
    const covered = await page.evaluate(() => {
      const pill = document.getElementById('caption');
      if (!pill.classList.contains('show')) return null;
      const canvas = document.getElementById('world');
      const box = pill.getBoundingClientRect();
      const f = window.cloudbase.shipFrame();
      const at = (p) => ({ x: ((p.x + 1) / 2) * canvas.clientWidth,
        y: ((1 - p.y) / 2) * canvas.clientHeight });
      const samples = Array.from({ length: 9 }, (_v, k) => at({
        x: f.left.x + (f.right.x - f.left.x) * (k / 8),
        y: f.left.y + (f.right.y - f.left.y) * (k / 8) }));
      const inside = samples.filter((q) => q.x >= box.left && q.x <= box.right
        && q.y >= box.top && q.y <= box.bottom);
      return { box: [box.left, box.top, box.width, box.height].map(Math.round),
        covered: inside.length, of: samples.length };
    });
    if (covered !== null && covered.covered > 0) {
      errors.push(`the caption pill covers ${covered.covered} of the aircraft's ${covered.of}`
        + ` sample points: pill ${covered.box.join(',')}`);
    }
    if (covered !== null) {
      console.log(`  pill ${covered.box.join(',')} covers ${covered.covered}/${covered.of}`
        + ` of the wing`);
    }
  }

  if (typeof pose.inCloud === 'number') {
    const seen = await page.evaluate(() => ({
      blind: window.cloudbase.world.blind,
      hint: document.getElementById('hint').textContent.trim(),
      pill: document.getElementById('caption').classList.contains('show')
        ? document.getElementById('caption').textContent.trim() : '',
      agl: window.cloudbase.state().agl,
    }));
    // The measurement, not the look: if the model does not believe the eye is in a cloud, the
    // white frame below is a bug in the renderer being photographed as a feature.
    if (pose.blindTo === undefined) {
      if (seen.blind < 0.9) {
        errors.push(`the model calls this frame only ${seen.blind.toFixed(2)} blind`);
      }
    }
    // The state line, which like blindness itself does not expire: while the model calls the eye
    // blind the bottom of the screen has to say the instruments are what you are flying on.
    if (!/^in cloud/.test(seen.hint)) errors.push(`the bottom line says "${seen.hint}"`);
    if (pose.blindTo === undefined) {
      if (!/variometer/.test(seen.pill)) {
        errors.push(`entering cloud left the player with "${seen.pill || 'no explanation'}"`);
      }
    }
    // Printed rather than asserted for the margin pose: what is on screen there is whatever the
    // eight-second caption happens to be, and the claim below is about the horizon, not the words.
    console.log(`  blind ${seen.blind.toFixed(2)} at ${Math.round(seen.agl)} m, pill "${seen.pill}"`
      + ` | ${settledWalk}s flown out`);
  }

  if (pose.edge === true) {
    // The tone is a control, so it is driven as one: a real click on the real button, which is the
    // only thing that can start an AudioContext, before the day is flown.
    await page.click('#tone');
    const seen = await page.evaluate(([limit]) => {
      const cb = window.cloudbase;
      const pill = document.getElementById('caption');
      const tape = document.getElementById('trend');
      const says = () => pill.classList.contains('show')
        && /line under the variometer/.test(pill.textContent);
      let flown = 0;
      let s = cb.state();
      // The two instants furthest apart in the air, so that "the pitch follows the variometer" is
      // said about the walk rather than about a frame picked because it agreed.
      let lo = { vz: Infinity, hz: 0 };
      let hi = { vz: -Infinity, hz: 0 };
      while (flown < limit && s.landed === null) {
        if (s.vz < lo.vz) lo = { vz: s.vz, hz: s.tone.hz };
        if (s.vz > hi.vz) hi = { vz: s.vz, hz: s.tone.hz };
        if (s.trend.improving && s.vz < 0.25 && says()) break;
        s = cb.step(0.5, false);
        flown += 0.5;
      }
      cb.step(0, true);
      // The strip counted off the canvas the player is looking at, not off the model that decided
      // it: that a trend is true and that anything on screen says so are two different claims.
      const img = tape.getContext('2d').getImageData(0, 0, tape.width, tape.height).data;
      let ink = 0;
      let amber = 0;
      for (let i = 0; i < img.length; i += 4) {
        if (img[i + 3] === 0) continue;
        ink += 1;
        if (img[i] > 200 && img[i + 1] > 140 && img[i + 1] < 215 && img[i + 2] < 120) amber += 1;
      }
      return { ...cb.state(), flown, ink, amber, tape: [tape.width, tape.height],
        lo, hi,
        label: document.getElementById('tone').textContent.trim(),
        pressed: document.getElementById('tone').getAttribute('aria-pressed'),
        pill: pill.classList.contains('show') ? pill.textContent.trim() : '' };
    }, [EDGE_WALK_SECONDS]);
    // The walk is the only thing between the pose's own zero seconds and this frame, so the day's
    // clock is the proof of that -- the same arithmetic the cloud pose does after its own walk.
    if (Math.abs(seen.t - seen.flown) > 1e-5) {
      errors.push(`the edge pose is ${seen.t.toFixed(3)} s into the day after flying`
        + ` ${seen.flown.toFixed(1)} s of it, so something else stepped the world`);
    }
    if (seen.landed !== null) {
      errors.push(`the edge pose landed out after ${seen.flown.toFixed(0)} s without ever finding a`
        + ' weak reading rising, which is the one thing the card promises to find');
    } else if (seen.flown >= EDGE_WALK_SECONDS) {
      errors.push(`${EDGE_WALK_SECONDS} s of a working sky and the variometer never read `
        + `${seen.vz.toFixed(2)} m/s rising by ${seen.trend.delta}; the card's tactic has nothing `
        + 'to work on, or the day changed under it');
    } else if (!seen.trend.improving || seen.vz >= 0.25) {
      errors.push(`the edge frame stopped at ${seen.vz.toFixed(2)} m/s with a window delta of `
        + `${seen.trend.delta}, which is not the weak-rising state the frame is a picture of`);
    } else if (!/line under the variometer/.test(seen.pill)) {
      errors.push(`the instrument says weak and rising and the game says`
        + ` "${seen.pill || 'nothing'}"`);
    }
    if (seen.ink < 40) {
      errors.push(`the strip under the variometer paints ${seen.ink} px of its ${seen.tape.join('x')}:`
        + ' it is on the panel and nothing is drawn in it');
    }
    if (seen.amber < 10) {
      errors.push(`the window is rising and ${seen.amber} px of the strip are amber, so the cue`
        + ' the card teaches is not on the screen');
    }
    // The audio variometer, asserted through the control a player uses rather than through the
    // object the control writes to.
    if (seen.pressed !== 'true' || seen.label !== 'tone on') {
      errors.push(`the tone button was clicked and reads "${seen.label}" with aria-pressed`
        + ` ${String(seen.pressed)}`);
    }
    if (!seen.tone.enabled || !seen.tone.running) {
      errors.push('the tone button was clicked and no oscillator is running: '
        + JSON.stringify({ enabled: seen.tone.enabled, running: seen.tone.running,
          reason: seen.tone.reason }));
    }
    // The oscillator against the mapping the page publishes, and against the air it was fed. The
    // first says the wire is connected; the second says it is connected the right way up.
    const want = await page.evaluate((w) => window.cloudbase.toneHz(w), seen.tone.w);
    if (Math.abs(seen.tone.hz - want) > 0.2) {
      errors.push(`the oscillator sings ${seen.tone.hz} Hz and the mapping says ${want} Hz for the`
        + ` ${seen.tone.w} m/s it is smoothing`);
    }
    if (seen.hi.vz - seen.lo.vz > 0.05 && !(seen.hi.hz > seen.lo.hz)) {
      errors.push(`over ${seen.flown.toFixed(0)} s the air varied `
        + `${(seen.hi.vz - seen.lo.vz).toFixed(2)} m/s and the pitch went ${seen.lo.hz} Hz at`
        + ` ${seen.lo.vz.toFixed(2)} m/s to ${seen.hi.hz} Hz at ${seen.hi.vz.toFixed(2)}`);
    }
    console.log(`  edge: ${seen.flown.toFixed(1)} s to ${seen.vz.toFixed(2)} m/s rising `
      + `${seen.trend.delta} against ${seen.trend.mean}, side ${seen.trend.side}; strip `
      + `${seen.ink} px, ${seen.amber} amber; tone ${seen.tone.hz} Hz at ${seen.tone.w} m/s `
      + `(walk saw ${seen.lo.vz.toFixed(2)}->${seen.lo.hz} Hz, ${seen.hi.vz.toFixed(2)}->`
      + `${seen.hi.hz} Hz); pill "${seen.pill}"`);
  }

  let trailSeen = null;
  if (pose.flown === true) {
    const seen = await page.evaluate(([src, book, limit, ink, day, want, secs, spreadWant, moteWant]) => {
      const cb = window.cloudbase;
      const w = cb.world;
      cb.launch(day);
      window.__pilotMemory = {};
      window.__sky = [];
      window.__pilot = new Function('state',
        `return (${src})(state, ${JSON.stringify(book)}, window.__pilotMemory, window.__sky);`);
      let flown = 0;
      let s = cb.state();
      let best = 0;
      let painting = 0;
      let span = 0;
      // Diagnostics for a pose that times out: which of the things it asks for the day never gave,
      // rather than a guess from the last second of it.
      let offCore = 0;
      let bestOff = 0;
      while (flown < limit && s.landed === null && s.ended === null) {
        const c = window.__pilot(s);
        cb.setStick(c.aileron, c.elevator);
        cb.step(0.25, false);
        flown += 0.25;
        s = cb.state();
        // What the memory would paint right now, counted the way `Trail.fill` counts it, so the pose
        // stops on a frame that shows the ramp instead of on the first frame that shows a marking.
        best = 0;
        painting = 0;
        let faint = 1;
        let hot = 0;
        for (let i = 0; i < w.trail.n; i += 1) {
          const wa = w.trail.buf[i * 5 + 3];
          best = Math.max(best, wa);
          const k = cb.trailStrength(wa);
          if (k < ink) continue;
          painting += 1;
          faint = Math.min(faint, k);
          hot = Math.max(hot, k);
        }
        span = painting === 0 ? 0 : hot - faint;
        if (c.mode !== 'core') {
          offCore += 1;
          if (s.agl > 300 && best >= want) bestOff = Math.max(bestOff, span);
        }
        // The frame is a pilot *flying on* with a column behind her: off the core, high enough for
        // the sky to have room in it, and with a memory that still holds the core she left and the
        // weak air around it. Circling inside the lift was the first attempt and it is the wrong
        // picture twice over -- a pilot does not consult a memory while she is still in the lift that
        // made it, and a memory sampled entirely inside a core is one hot colour, which is the marking
        // on screen and nothing about the air it remembers. The vertical speed is deliberately not
        // part of this: flown off a core on day 2 the pilot spends the next minute in the air the
        // column spilled into, at +0.6, and asking her to be sinking as well asks for a moment the
        // day does not have.
        if (c.mode !== 'core' && s.agl > 300
          && best >= want && painting >= moteWant && span >= spreadWant) break;
      }
      cb.step(0, true);
      // And the camera comes round to look at the memory. It has to: the record is astern and a chase
      // camera looks forward. Measured on this very flight by emptying the memory and shooting again
      // -- 2,403 pixels of a 1440 x 900 frame with the rig where it normally sits, 25,053 with it
      // turned. `settle` is the rig arriving, on the model's clock.
      cb.look(true);
      cb.settle(3);
      // What the marking is allowed to be made of. It *records* every `TRAIL_EVERY` metres of track
      // when it draws -- it has to, because a memory that joined two cores 3 km apart into one line
      // across the country would be a picture of nothing -- so the claim to test is not "every
      // reading is lift" but "exactly the lift readings are drawn, and no ink comes from sink".
      // Counted here the way `Trail.fill` counts it, from the buffer the flight actually left.
      // The law comes from the page for the reason `toneHz` does: stringifying `trailStrength`
      // would strand the `smoothstep` it closes over, and writing the ramp out again here is a
      // check that agrees with the code by luck. Independence is from the draw loop, which is what
      // the frame is being asked about; the ramp itself is `tests/trail.test.mjs`'s business.
      const now = cb.state().t;
      let drawn = 0;
      let weakest = Infinity;
      let strongest = 0;
      let faintest = 1;
      for (let i = 0; i < w.trail.n; i += 1) {
        const wa = w.trail.buf[i * 5 + 3];
        // `fill` also lets go of a sample once the whole memory has gone by, which is the boundary
        // `prune` has normally already taken. Counted rather than assumed, so both sides of the
        // comparison below are counts of the same thing.
        if (now - w.trail.buf[i * 5 + 4] >= secs) continue;
        const k = cb.trailStrength(wa);
        if (k < ink) continue;
        drawn += 1;
        // No mote may be drawn for air the panel itself would have called sink.
        weakest = Math.min(weakest, wa);
        strongest = Math.max(strongest, k);
        faintest = Math.min(faintest, k);
      }
      // `trailVerts` is what the renderer says it wrote, which is the only account of what reached
      // the screen; a mote is a quad, so it is six vertices and the comparison below says so.
      return { flown, verts: cb.info().trailVerts, samples: w.trail.n, held: w.trail.held,
        best, drawn, weakest, strongest, spread: strongest - faintest, said: w.trailSaid,
        lastBest: best, lastMotes: painting, lastSpan: span, offCore, bestOff,
        ship: cb.shipFrame(), state: cb.state() };
    }, [fly.toString(), pilotBook({ aspect: pose.width / pose.height, tick: 0.25, sky: false }),
      TRAIL_FLIGHT_SECONDS, TRAIL_INK, TRAIL_DAY, TRAIL_LIFT_WANTED, TRAIL_SECONDS,
      TRAIL_SPREAD_WANTED, TRAIL_MOTES_WANTED]);
    const st = seen.state;
    if (st.landed !== null || st.ended !== null) {
      errors.push(`the trail pose ended on the ground (${JSON.stringify(st.landed ?? st.ended)})`
        + ` after ${seen.flown.toFixed(0)} s without catching a core while turning in lift`);
    } else if (seen.flown >= TRAIL_FLIGHT_SECONDS) {
      // Which of the four things the frame asks the day for it did not get. Saying only "there was no
      // lift" was wrong in exactly the case that happened: there was 2.08 m/s of it, and what never
      // coincided was the span across the memory.
      errors.push(`${TRAIL_FLIGHT_SECONDS / 60} minutes of day ${TRAIL_DAY + 1} never gave the frame.`
        + ` The walk ended ${seen.flown.toFixed(0)} s in with ${seen.lastBest.toFixed(2)} m/s at the`
        + ` memory's strongest (wants >= ${TRAIL_LIFT_WANTED}), ${seen.lastMotes} motes drawn (wants`
        + ` >= ${TRAIL_MOTES_WANTED}) spanning ${seen.lastSpan.toFixed(2)} of the cue.`
        + ` It was off a core for ${seen.offCore} of ${seen.flown.toFixed(0)} s, and the widest span`
        + ` it ever held off a core was ${seen.bestOff.toFixed(2)}, under the`
        + ` ${TRAIL_SPREAD_WANTED} asked for. The atmosphere changed, or the marking stopped`
        + ' remembering');
    }
    if (Math.abs(st.t - seen.flown) > 1e-5) {
      errors.push(`the trail pose is ${st.t.toFixed(3)} s into the day after flying `
        + `${seen.flown.toFixed(1)} s of it, so something else stepped the world`);
    }
    if (seen.samples < 12) {
      errors.push(`the memory holds ${seen.samples} samples, under the 12 (264 m of track) that read`
        + ' as a record rather than one stray mote');
    }
    if (seen.verts <= 0) {
      errors.push(`the memory holds ${seen.samples} samples and the renderer drew ${seen.verts}`
        + ' motes of it');
    }
    if (seen.verts !== seen.drawn * 6) {
      errors.push(`${seen.drawn} readings were lift and ${seen.verts / 6} motes are drawn`
        + ` (${seen.verts} vertices): the marking is not the lift, exactly`);
    }
    if (seen.spread < TRAIL_SPREAD_WANTED) {
      errors.push(`the drawn motes span ${seen.spread.toFixed(2)} of the cue, under the `
        + `${TRAIL_SPREAD_WANTED} the frame is meant to show: at one flat size and colour the marking`
        + ' proves it is on screen and nothing about the air it remembers');
    }
    if (!(seen.weakest >= TRAIL_LIFT)) {
      errors.push(`the drawn marking starts at ${seen.weakest.toFixed(3)} m/s, below the `
        + `${TRAIL_LIFT} deadband: ink where the panel said sink`);
    }
    if (!seen.said) {
      errors.push('the marking has been painted for ' + seen.held.toFixed(0)
        + ' s and the game has never said in words what it is');
    }
    if (st.vz >= 1 || st.agl <= 300) {
      errors.push(`the frame stopped inside lift or under the cloudbase: ${st.vz.toFixed(2)} m/s at `
        + `${Math.round(st.agl)} m. The memory is consulted on the way to the next column, not in this`
        + ' one');
    }
    // The frame has to be looking at the thing it is a picture of. `astern` is the player's switch
    // having arrived; `ahead` is the eye on the side the ship is flying towards, which is what the
    // switch is for and would fail on a rig told to come about and refusing.
    if (st.cam.astern < 0.99) {
      errors.push(`the frame was asked to look back and the camera is ${st.cam.astern} of the way round`);
    }
    if (!(st.cam.ahead > 0)) {
      errors.push(`the camera is ${st.cam.ahead} m along the ship's heading: the eye is behind it, so`
        + ' the memory is behind the eye too and cannot be in the picture');
    }
    // The subject has to be in the picture: the marking starts at the aircraft, and a chase rig
    // that has not caught up paints a line with nothing it belongs to.
    if (Math.abs(seen.ship.centre.x) > 0.8 || Math.abs(seen.ship.centre.y) > 0.8) {
      errors.push(`the aircraft is projected at ${JSON.stringify(seen.ship.centre)}, outside +-0.8`);
    }
    trailSeen = { ...seen, state: undefined };
    console.log(`  trail: flown ${seen.flown.toFixed(0)} s to bank ${st.bank.toFixed(0)} deg at `
      + `${st.vz.toFixed(2)} m/s, ${Math.round(st.agl)} m; ${seen.samples} samples over `
      + `${seen.held.toFixed(0)} s of air, ${seen.drawn} of them lift from ${seen.weakest.toFixed(2)} `
      + `m/s up (cue ${seen.spread.toFixed(2)} of its range, to strength ${seen.strongest.toFixed(2)}),`
      + ` ${seen.verts / 6} motes of ${seen.verts} vertices, explained ${seen.said}`);
  }

  let knotSeen = null;
  if (Array.isArray(pose.knot)) {
    knotSeen = await page.evaluate(([ranges, want, rig, band, daySeconds, core]) => {
      const cb = window.cloudbase;
      const w = cb.world;
      const STANDS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      // How far below the birds the ship starts, as a fraction of the stand-off range. It is a guess
      // with one job: the eye has to sit low enough that the flock lands above the horizon -- which
      // `cam.js` puts 0.0801 of a frame height up -- so the birds are read against sky rather than
      // against the haze line, which is where a knot at the eye's own height ends up. The servo at
      // the end corrects what this guess misses, in metres, from the painted frame.
      const DROP = 0.13;
      // How close the nearest bird may come to the lens. A bird is drawn 3 m across -- `birds.js`
      // says so, deliberately, because a true swift two kilometres away is a fraction of a pixel --
      // and this frame spans 1.05 rad over 900 px, so 776 px per metre-at-one-metre: at 30 m a mark
      // is 78 px tall and at 10 m it is a blade bisecting the picture. The pose wants the flock near
      // enough to count and no bird near enough to be the subject, which is also why a tolerance
      // derived from the flock's own ink cannot be allowed to excuse one: one runner measured this
      // frame's flock at 19 per cent of the picture and another at 5, for the same day.
      const NEAREST = 25;
      // Where the eye hangs for a ship at (x, z, alt) pointed along `psi`, from the rig the camera is
      // built from. The clearance that matters belongs to the lens, and the lens sits 30-42 m behind
      // the ship.
      // This is `eyeOffset` written out rather than called because it runs inside the page and the rig
      // arrives as data. It stays exact for any attitude the ship is in, because the eye is no longer
      // anywhere the bank puts it: `eyeOffset` asks for the flight path and a height and nothing else.
      const eyeOf = (x, z, alt, psi) => [x - Math.cos(psi) * rig.back, alt + rig.rise,
        z - Math.sin(psi) * rig.back];
      /**
       * How far the closest bird in the valley is from this eye, or 0 once one is nearer than NEAREST.
       *
       * The running minimum is kept as a squared distance and only square-rooted on the way out: the
       * first version of this compared `d2` against a minimum it had already square-rooted, so every
       * second bird lost to the first by three orders of magnitude and the pose reported the distance
       * of whichever bird the array happened to start with -- 3769 m of clear air for a flock standing
       * 91 m from the lens. A test that measures the wrong thing is worse than no test, because it
       * licenses the picture it was written to refuse.
       */
      const nearestBird = (eye) => {
        const min2 = NEAREST * NEAREST;
        let near2 = Infinity;
        for (const o of w.flock.air) {
          const dx = o.x - eye[0];
          const dy = o.alt - eye[1];
          const dz = o.z - eye[2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < min2) return 0;
          if (d2 < near2) near2 = d2;
        }
        return Math.sqrt(near2);
      };
      // How far the nearest cloud is. The pose's claim is that the birds mark lift the sky has not
      // already marked, so this counts every cloud the eye can see, not the mature ones: a veil at 0.2
      // opacity fills a frame at two kilometres, which the first frame recorded under the 0.25 rule
      // demonstrated -- it reported 4429 m of open sky behind a picture of six grey shells.
      const cloudClear = (x, z) => {
        let near = Infinity;
        for (const c of w.sky.clouds) {
          if (c.opacity < 0.05) continue;
          near = Math.min(near, Math.hypot(x - c.x, z - c.z) - c.r);
        }
        return near;
      };
      // Every way the valley could show this pocket. A stand has to hold 150 m of air under the ship,
      // because the camera flies level with it and a knot over a ridge makes a picture of a hillside
      // -- the first recording of this pose was the aircraft at 29 m above one -- and no bird may be
      // so close that it is the subject of the picture. Of the stands that pass, the one with the most
      // empty air in front of the lens wins: the knot's own size is already fixed by `mass`, so what
      // a stand still chooses is the cleanest foreground. Whether the flock is then *visible* is not
      // guessed at from a range any more -- it is measured on the painted frame, by taking the flock
      // away and counting the pixels, below.
      // Birds inside a tight radius of the pocket's middle. The game's `mass` radius answers "is this
      // bird part of this knot"; this answers "would a pilot 200 m away see one thing".
      const coreOf = (mass) => {
        const r2 = core.radius * core.radius;
        let n = 1;
        for (const o of w.flock.air) {
          const dx = o.x - mass.x, dy = o.alt - mass.alt, dz = o.z - mass.z;
          if (dx * dx + dy * dy + dz * dz < r2) n += 1;
        }
        return n;
      };
      const standFor = (mass) => {
        let best = null;
        for (const range of ranges) {
          for (const [dx, dz] of STANDS) {
            const standX = mass.x + dx * range;
            const standZ = mass.z + dz * range;
            const alt = mass.alt - range * DROP;
            const under = cb.ground(standX, standZ);
            if (alt - under < 150) continue;
            const psi = Math.atan2(mass.z - standZ, mass.x - standX);
            const eye = eyeOf(standX, standZ, alt, psi);
            if (nearestBird(eye) < NEAREST) continue;
            const here = { n: mass.n, knotX: mass.x, knotZ: mass.z, knotAlt: mass.alt,
              standX, standZ, alt, psi, range, under, open: nearestBird(eye),
              clear: cloudClear(mass.x, mass.z), core: mass.core };
            if (best === null || here.open > best.open) best = here;
          }
        }
        return best;
      };
      // Three candidates, because the frame is worth more when it is making the game's actual claim
      // -- birds marking lift that no cloud has marked -- and a knot under open sky is that claim.
      // `bestKnot` is that frame: a pocket big enough to read as one thing, in sky no cloud has
      // already marked. `bestOpen` is the richest pocket in open sky whether or not it is a knot, and
      // `bestAny` what the valley could do at all, and a failed pose prints what it missed by how
      // much rather than merely that it missed.
      let bestAny = null;
      let bestOpen = null;
      let bestKnot = null;
      // `mostOpen` is the legal stand with the clearest sky, whatever it held.
      let mostOpen = null;
      let flown = 0;
      // The stopping rule and the rule that qualifies the frame are the same predicate, which they
      // were not: the search stopped as soon as it had `want` birds within range of the eye and the
      // pose then judged the frame it kept on the size of the knot, so on the afternoon's own clock
      // it stopped 421 s in at a loose swarm of 16 birds in which no bird had 12 within 120 m, and
      // reported that the valley had no knot when one hung 2.2 km off the nearest cloud 167 s later.
      // A sweep that stops on predicate A and judges on predicate B fails for the wrong reason.
      //
      // It stops there rather than at the day's richest knot because the frame has to be the instant
      // that was chosen: the flock is painted from wherever the animals actually are, so a sweep that
      // carried on to a better minute would photograph birds that had already left the knot it chose.
      // The afternoon is still searched in full whenever nothing qualifies, which is where the
      // numbers in the failure message come from.
      for (let t = 0; t < daySeconds; t += 1) {
        cb.step(1, false);
        flown += 1;
        for (const b of w.flock.air) {
          const mass = w.flock.mass(b);
          if (mass.n < 4) continue;
          mass.core = coreOf(mass);
          const stand = standFor(mass);
          if (stand === null) continue;
          if (bestAny === null || stand.n > bestAny.n) bestAny = stand;
          if (mostOpen === null || stand.clear > mostOpen.clear) mostOpen = stand;
          if (stand.clear > 900) {
            if (bestOpen === null || stand.n > bestOpen.n) bestOpen = stand;
            if (stand.n >= want && stand.core >= core.want
              && (bestKnot === null || stand.n > bestKnot.n)) bestKnot = stand;
          }
        }
        if (bestKnot !== null) break;
      }
      if (bestAny === null) return null;
      // A knot with a swift in the lens is not a photographable knot, and this fallback used to be
      // silent about it: the pose took the densest pocket anyway, and the frame's own tolerance --
      // derived from how much of the picture the flock covers -- swelled to excuse it. Now the pose
      // names the constraint the valley missed, with the number, and fails.
      if (bestKnot === null) {
        return { ...bestAny, unqualified: true, needOpen: NEAREST,
          missed: bestOpen === null ? 'sky' : 'birds', want,
          openest: mostOpen === null ? null
            : { n: mostOpen.n, clear: Math.round(mostOpen.clear) },
          openestRich: bestOpen === null ? null
            : { n: bestOpen.n, clear: Math.round(bestOpen.clear) } };
      }
      const best = bestKnot;
      const g = w.glider;
      g.x = best.standX;
      g.z = best.standZ;
      g.alt = best.alt;
      g.heading = best.psi;
      // The rig has to arrive before anything is asked of the picture. `cam.js` hangs the eye 30 m
      // back off a smoothed heading and converges it exponentially, so a teleport leaves the eye
      // wherever the flight had got to -- a kilometre away, which is what this pose painted: the
      // knot's birds measured 90 m off the lens and reached the frame as 1.5 px specks, and the
      // servo below then read the stale camera's projection and concluded it needed no correction.
      // `settle` moves the rig without moving the day, so the instant the search chose is still the
      // instant photographed.
      cb.settle(3);
      // The sentence about the birds is told once a day, and a judged frame whose whole subject is
      // that sentence has to be the frame that tells it. Re-arming is the placement's own claim --
      // this is the first knot this flight has been near enough to notice -- and the distance and
      // the height in the caption are then computed by the model at this instant rather than written
      // into the pose. One step says it, and 0.2 s is 5 m of travel at cruise.
      w.birdsSaid = false;
      cb.step(0.2, true);
      // Then hold the flock's middle in the band. The correction is asked of the picture -- project
      // the knot, then a point 100 m above it -- so it needs no camera constants and holds at any
      // viewport, and `settle` moves the rig without moving the day, so the moment the search chose
      // is the moment that gets painted.
      let p = cb.project(best.knotX, best.knotAlt, best.knotZ);
      for (let i = 0; i < 3; i += 1) {
        if (p.w <= 0) break;
        const dy = band.aim - p.y;
        if (Math.abs(dy) < 0.02) break;
        const up = cb.project(best.knotX, best.knotAlt + 100, best.knotZ);
        const slope = (up.y - p.y) / 100;
        if (!(slope > 0)) break;
        g.alt -= dy / slope;
        cb.settle(2);
        p = cb.project(best.knotX, best.knotAlt, best.knotZ);
      }
      return { n: best.n, core: best.core, alt: best.knotAlt, clear: best.clear, range: best.range,
        open: best.open, shipAgl: g.agl, p, flown, vz: g.wAir, verts: cb.info().birdVerts };
    }, [pose.knot, pose.knotMin ?? 12, framing(pose.width / pose.height, 0), KNOT_BAND,
      AFTERNOON_SECONDS, KNOT_CORE]);
  }

  // A control a player has to find is a control that has to be visible. The audio toggle is the
  // only way to hear the variometer, and it is the first HUD element added to the frame's crowded
  // foot, so it is measured against everything else the panel paints -- in every pose, not only the
  // two that were invented to look at it. Overlapping boxes are not a layout nicety: one of the two
  // cannot be read, and a tap lands on whichever the browser drew last. The phone collision this
  // catches (the toggle under a four-line sentence at 390 px) is the reason the caption is stacked
  // above the toggle below 944 px in `page.html` rather than centred on the bottom edge everywhere.
  const hud = await page.evaluate(() => {
    /** Every HUD box still being shown, in CSS pixels, plus the viewport they live in. */
    const out = {};
    for (const n of ['tone', 'look', 'caption', 'pad', 'hint', 'task', 'instruments']) {
      const el = document.getElementById(n);
      if (el === null) continue;
      const r = el.getBoundingClientRect();
      // A thing faded to nothing is not on screen, and cannot be read or tapped.
      if (getComputedStyle(el).opacity === '0' || r.width === 0) continue;
      out[n] = [r.left, r.top, r.right, r.bottom];
    }
    out.viewport = [window.innerWidth, window.innerHeight];
    return out;
  });
  const toggle = hud.tone;
  if (toggle !== undefined) {
    const vw = hud.viewport[0];
    const vh = hud.viewport[1];
    if (toggle[0] < 0 || toggle[1] < 0 || toggle[2] > vw || toggle[3] > vh) {
      errors.push(`the tone button runs off the ${vw}x${vh} frame at ${boxText(toggle)}`);
    }
    for (const [other, box] of Object.entries(hud)) {
      if (other === 'tone' || other === 'viewport') continue;
      if (toggle[0] < box[2] && box[0] < toggle[2] && toggle[1] < box[3] && box[1] < toggle[3]) {
        errors.push(`the tone button sits over #${other} at ${boxText(toggle)}`
          + ` and ${boxText(box)}`);
      }
    }
  }

  // The instrument and the aircraft, read together just before the frame, so the claim below
  // is about this picture: nothing steps the day between the read and the pixels. Read before
  // the trail and knot blocks too, which fly the ship somewhere else to measure themselves
  // and would otherwise leave the panel saying an attitude this frame never showed.
  const bankNow = await page.evaluate(() => ({
    flown: window.cloudbase.state().bank,
    shown: document.getElementById('bank').textContent.trim(),
  }));
  const shot = await page.screenshot({ type: 'png' });

  if (knotSeen !== null && !knotSeen.unqualified) {
    // What the flock paints, measured by taking it away. Every other way of asking -- count the dark
    // pixels where the birds should be -- depends on what is behind them, and a knot across a valley is
    // seen against hedgerows darker than a bird. So: the same camera, the same instant, the colony put
    // back on the ground, and the subtraction is the cue.
    const bare = await page.evaluate(() => {
      const w = window.cloudbase.world;
      for (const b of w.flock.birds) b.grounded = true;
      window.cloudbase.step(0, true);
      return window.cloudbase.info().birdVerts;
    });
    const bareShot = await page.screenshot({ type: 'png' });
    // Kept, because the tolerance below is derived from it: when a knot frame disagrees, the first
    // question is whether the flock moved or the subtraction is measuring something else.
    await page.screenshot({ path: path.join(SHOTS, 'knot-bare.png') });
    const foot = await compareGolden(page, shot, bareShot, { maxDiffFraction: 0 });
    knotSeen.bare = bare;
    knotSeen.footprint = foot.fraction;
    // The same subtraction against the stored baseline, which is what makes the frame comparable on a
    // machine that did not record it. The flock is two hundred triangles of about four pixels each, so
    // every one of them is edge, and two rasterizers do not agree where an edge's coverage crosses a
    // threshold: this pose measured 4.41 per cent of the frame on the box that recorded it and 1.93 per
    // cent on GitHub's runner, for a model state printed identically to the metre. A fixed tolerance
    // therefore has to be either loose enough to excuse a changed sky or tight enough to fail on
    // nothing but antialiasing. Asking the baseline how much room its own flock occupies says exactly
    // how much of the frame the birds can be painted over, and the check below allows that and nothing
    // else. Capped, so a flock that somehow smothered the valley could not excuse the valley.
    const stored = goldenFile(ROOT, pose.name);
    if (existsSync(stored)) {
      const against = await compareGolden(page, readFileSync(stored), bareShot, { maxDiffFraction: 0 });
      knotSeen.allowance = Math.min(0.06, Math.max(foot.fraction, against.fraction));
    }
  }

  if (trailSeen !== null) {
    // The same subtraction the flock uses, for the same reason: `trailVerts > 0` says the model
    // wrote a buffer, and only the picture says the buffer reached the screen. Emptying the memory
    // without moving the clock or the camera leaves the difference as the marking and nothing else.
    const bare = await page.evaluate(() => {
      window.cloudbase.world.trail.n = 0;
      window.cloudbase.step(0, true);
      // Read before anything is put back: the first version restored the samples here and then
      // asked what was drawn, which measured a frame that had the marking in it and reported the
      // marking as zero ink and 318 vertices at once.
      return window.cloudbase.info().trailVerts;
    });
    const bareShot = await page.screenshot({ type: 'png' });
    const foot = await compareGolden(page, shot, bareShot, { maxDiffFraction: 0 });
    trailSeen.bare = bare;
    trailSeen.footprint = foot.fraction;
    if (bare > 0) {
      errors.push(`the memory was emptied and ${bare} vertices are still being drawn`);
    }
    if (foot.fraction < TRAIL_INK_FLOOR) {
      errors.push(`the marking paints ${foot.differing} of ${foot.total} px, `
        + `${(foot.fraction * 100).toFixed(3)}% of the frame, under the `
        + `${(TRAIL_INK_FLOOR * 100).toFixed(3)}% a player has to be able to find without being told`);
    }
    console.log(`  trail ink: ${foot.differing} of ${foot.total} px, `
      + `${(foot.fraction * 100).toFixed(3)}% of the frame`);
  }

  if (pose.knot !== undefined) {
    if (knotSeen === null) {
      errors.push(`${AFTERNOON_SECONDS / 60} minutes of a working sky, and no pocket of it held four birds in the air together`);
    } else if (knotSeen.unqualified) {
      const openest = knotSeen.openest === null ? 'no legal stand at all'
        : `the clearest sky any legal stand saw lay ${knotSeen.openest.clear} m off the nearest cloud's`
          + ` edge, holding ${knotSeen.openest.n} birds`;
      const richest = knotSeen.openestRich === null ? 'none'
        : `${knotSeen.openestRich.n} birds, ${knotSeen.openestRich.clear} m off the nearest cloud's edge`;
      errors.push(knotSeen.missed === 'sky'
        ? `no knot in the afternoon hung under open sky: ${openest}, and the pose asks for 900 m from`
          + ` a cloud's edge, because a veil at 0.2 opacity fills a frame at two kilometres`
        : `nothing under open sky was a knot: the richest pocket there held ${richest}, against the`
          + ` ${knotSeen.want} birds within 120 m one has to hold to read as one thing; the openest`
          + ` stand saw ${openest}; the densest pocket of the day, wherever its sky was, held`
          + ` ${knotSeen.n} birds with ${Math.round(knotSeen.clear)} m to a cloud`);
    } else {
      const px = ((knotSeen.p.x + 1) / 2) * pose.width;
      const py = ((1 - knotSeen.p.y) / 2) * pose.height;
      if (knotSeen.n < 10) {
        errors.push(`the busiest pocket of air in the valley held ${knotSeen.n} birds, fewer than the 10`
          + ' that make a knot read as one thing rather than as several');
      }
      if (!Number.isFinite(knotSeen.p.x) || Math.abs(knotSeen.p.x) > 0.7
        || knotSeen.p.y < KNOT_BAND.min || knotSeen.p.y > KNOT_BAND.max) {
        errors.push(`the knot is projected at x ${knotSeen.p.x}, y ${knotSeen.p.y}, outside the x ±0.7`
          + ` and y ${KNOT_BAND.min}-${KNOT_BAND.max} this pose holds. The horizon sits at y`
          + ` ${HORIZON_FRAC}, so under ${KNOT_BAND.min} the birds are against the haze line and the`
          + ' frame is not a picture of a flock');
      }
      if (knotSeen.bare !== 0) {
        errors.push(`the colony was put back on the ground and ${knotSeen.bare} bird vertices are still drawn`);
      }
      // This is the legibility check, and it is made on the picture rather than on a range: the same
      // subtraction that vouches for the baseline counts the ink. A swift is drawn as a dihedral, so
      // from the height a glider works at it the mark is a hairline and the ink is a fraction of the
      // bird's bounding box -- measured across the frames of 2026-12-15, the whole flock is between
      // 0.04 and 0.22 per cent of the picture, and this pose's knot sits at 0.11. Below the floor the
      // flock is not in the frame at all, which is exactly how this pose failed for a while: the chase
      // rig had not arrived after the teleport, the knot 90 m off the lens painted 1.5 px specks, and
      // every number measured from the model said the picture was full of birds.
      if (knotSeen.footprint < 0.0004) {
        errors.push(`the whole flock changes ${(knotSeen.footprint * 100).toFixed(3)}% of this frame:`
          + ' it is simulated, painted, and not visible');
      }
      // The other edge of the same claim. The tolerance this frame is compared with is derived from
      // how much of the picture the flock covers, so a flock in the foreground could otherwise excuse
      // its own confetti. The knot at 100 m paints 0.13 per cent; 3 per cent is what one bird at the
      // 25 m the lens rule allows would cover, so this fails on a bird in the foreground and on nothing
      // else.
      if (knotSeen.footprint > 0.03) {
        errors.push(`the flock paints ${(knotSeen.footprint * 100).toFixed(2)}% of this frame, over the`
          + ' 3% the pose allows -- birds are in the foreground rather than at a distance');
      }
      if (knotSeen.shipAgl < 100) {
        errors.push(`the ship is ${Math.round(knotSeen.shipAgl)} m above the ground it was placed on,`
          + ' under the 100 m that keeps a knot frame from being a picture of a hillside');
      }
      console.log(`  knot of ${knotSeen.n} at ${Math.round(knotSeen.alt)} m, ${knotSeen.core} of them within `
      + `${KNOT_CORE.radius} m, ${Math.round(knotSeen.range)} m out,`
        + ` ${Math.round(knotSeen.clear)} m from the nearest cloud,`
        + ` ${Math.round(knotSeen.open)} m of empty air in front of the lens,`
        + ` ship at ${Math.round(knotSeen.shipAgl)} m agl after looking`
        + ` ${knotSeen.flown} s for it, its middle at ${Math.round(px)},${Math.round(py)} px of`
        + ` ${pose.width}x${pose.height}, and the flock can be painted over`
        + ` ${((knotSeen.allowance ?? knotSeen.footprint) * 100).toFixed(2)} per cent of it; the flock paints`
        + ` ${(knotSeen.footprint * 100).toFixed(2)}% of the frame (${knotSeen.verts} vertices drawn),`
        + ` variometer ${knotSeen.vz.toFixed(1)} m/s`);
    }
  }

  if (pose.horizon !== undefined) {
    const hz = await horizonStep(page, shot);
    if (hz.step < pose.horizon[0] || hz.step > pose.horizon[1]) {
      errors.push(`the horizon in this frame is ${hz.step.toFixed(1)} levels of contrast at row`
        + ` ${hz.row}, outside the ${pose.horizon[0]}-${pose.horizon[1]} this pose is meant to hold`);
    }
    console.log(`  horizon ${hz.step.toFixed(1)} levels at row ${hz.row}`
      + ` (band ${pose.horizon[0]}-${pose.horizon[1]})`);
  }
  // The wing's angle, as the panel says it is.
  //
  // The frame is held level with the world on purpose (`src/cam.js`), which is the reason the sky is
  // worth reading and the reason a leaned line on screen carries no answer to "which of the two
  // moved". The readout is that answer, so its contract is worth failing a run over: the number it
  // prints is the angle the aircraft is at, to the degree it prints, and once the bank is past a
  // degree it has to say which side is down rather than leave the picture to argue.
  const bankRead = /^(\d+)(?:°([LR])?)?$/.exec(bankNow.shown);
  const wantSide = bankNow.flown > 0 ? 'R' : 'L';
  if (bankRead === null || Number(bankRead[1]) !== Math.round(Math.abs(bankNow.flown))
    || (bankRead[2] !== undefined && bankRead[2] !== wantSide)
    || (bankRead[2] === undefined && Math.abs(bankNow.flown) >= 1)) {
    errors.push(`the panel reads the wing at "${bankNow.shown}" and the aircraft is at`
      + ` ${bankNow.flown.toFixed(1)} degrees`);
  }
  const baseline = goldenFile(ROOT, pose.name);
  if (recording) {
    console.log(`recorded ${path.relative(ROOT, writeGolden(ROOT, pose.name, shot))}`);
  } else {
    if (!existsSync(baseline)) {
      errors.push(`no baseline at tests/golden/${pose.name}.png -- record it with UPDATE_GOLDEN=1`);
    } else {
      const diff = await compareGolden(page, shot, readFileSync(baseline),
        { maxDiffFraction: 0.002 + (knotSeen?.allowance ?? 0) });
      if (diff.message !== null) {
        const where = path.join(SHOTS, `${pose.name}-diff.png`);
        mkdirSync(path.dirname(where), { recursive: true });
        await page.screenshot({ path: where });
        errors.push(`${diff.message}; this run written to ${path.relative(ROOT, where)}`);
      }
    }
  }
  console.log(`${errors.length === 0 ? 'ok  ' : 'FAIL'} ${pose.name.padEnd(14)}`
    + `${pose.width}x${pose.height}${pose.dsf ? `@${pose.dsf}x` : ''}`
    + `${pose.touch ? ' touch' : ''} -- ${pose.claim}`);
  for (const e of errors) console.error(`     ${e}`);
  if (errors.length > 0) failures.push(pose.name);
  await page.close();
}
await browser.close();

if (failures.length > 0) {
  console.error(`capture: ${failures.length} of ${wanted.length} poses failed: ${failures.join(', ')}`);
  process.exit(1);
}
// The poses this run covered, not the poses that exist: with --only cruise it used to announce all
// ten, which is the kind of number a reader stops checking.
console.log(`capture: ${wanted.length} pose${wanted.length === 1 ? '' : 's'} painted and asserted`);
