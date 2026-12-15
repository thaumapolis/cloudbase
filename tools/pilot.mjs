/*
 * Fly a day's task with the instruments, and no other senses.
 *
 * The pilot reads `window.cloudbase.state()` -- altimeter, variometer, airspeed, the speed the glide
 * computer says to fly, the bearing the arrow says to turn to, the height still owed for the leg --
 * and writes the stick.  It never asks the sky where the lift is: every number it uses is one the
 * player is shown, which is the whole point.  A flight this completes is a flight the game can be
 * flown on with the information the screen gives; a flight it does not is a report about the day.
 *
 * The policy runs inside the page, and the whole loop does too.  That is not tidiness: a round trip
 * per stick decision costs about 250 ms here, so a half-hour flight takes half an hour of wall clock
 * and looks exactly like a hang.  In the page the same flight runs at 25x realtime.
 *
 *   nix develop --command node tools/pilot.mjs [--day 1] [--minutes 40] [--log] [--sky]
 *
 * `--sky` adds the one thing the panel cannot say in a number and the opening card spends a
 * paragraph on: the cumuli are flown to, and the aim point sits upwind of them by an amount that
 * grows the lower the aircraft is. The wind it needs is not read out of the model -- it is
 * estimated from where the aircraft went against where it was pointed, which is what an aircraft
 * can feel. Both policies are kept because the difference between them is the measurement: on day 3
 * the instrument-only pilot's best climb of the whole flight is +1.06 m/s and the sky-reading one
 * finds +2.25, which is why the panel now shows which way the air is going.
 */
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { GLIDER } from '../src/glider.js';
import { LCL } from '../src/sky.js';
import { framing } from '../src/cam.js';

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

const day = Number(arg('day', 1));
if (!Number.isInteger(day) || day < 1 || day > 3) {
  console.error(`--day takes 1, 2 or 3 -- the days the sky is set for -- got ${String(arg('day', 1))}`);
  process.exit(2);
}
const minutes = Number(arg('minutes', 40));
// --sky turns the pilot from an instrument flier into one that also reads the sky it is shown: it
// aims at cumuli, and -- because a column is leaned downwind of the cloud it puts its top into --
// it aims upwind of them by an amount it gets from the wind it estimates from its own drift.
// Everything it uses is on the screen or inferable from the instruments; see the policy.
const flyTheSky = process.argv.includes('--sky');
const verbose = process.argv.includes('--log');
// A diagnostic for whoever has to answer "why did it land out": what the best core in the sky was,
// and how far away.  God's-eye view, so it is printed and never flown -- a policy that could read it
// would not be proving anything about the game a person plays.
const diagnose = process.argv.includes('--diagnose');
const WIDTH = 1280;
const HEIGHT = 800;
const ASPECT = WIDTH / HEIGHT;
const TICK = 0.25;                 // seconds of flight per stick decision: four a second
const CHUNK = 600;                 // ticks per round trip: 2.5 min of flight, about 1.5 s of wall

/**
 * The whole policy, as a function of the instruments and nothing else.  It is stringified into the page.
 *
 * Two things it knows that are easy to get wrong, and were:
 *
 *   - The variometer says what the *air* is doing.  In a 42 degree bank at 130 km/h the turn costs
 *     more than +1.0 m/s pays, and a pilot watching only the vario sinks in a thermal for eight
 *     minutes while believing the opposite.  The altimeter is the instrument that says what *you*
 *     are doing, and this flies the altimeter.
 *   - The stick is a trim position, not a rate: airspeed goes as exp(-elevator * k).  Commanding a
 *     gain on the speed error winds the phugoid up instead of damping it.  Commanding the stick
 *     position that *holds* the target speed is exact, and one small derivative term keeps it quiet.
 */
function fly(state, book) {
  // ISA density ratio, inline: the policy is stringified into the page, so it can call nothing that
  // lives in this file.  Same relation as `densityRatio` in src/glider.js.
  const density = (alt) => (1 - 0.0065 * Math.max(alt, 0) / 288.15) ** 4.2561;
  const wrap = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const p = window.__pilotMemory ?? (window.__pilotMemory = {
    bank: 0, core: 0, lift: 0, mc: 0.5, rate: 0, agl: state.agl, ias: state.ias,
    seek: 1, huntTime: 0, vSum: 0, vN: 0,
  });
  const rel = wrap(state.markBearing);

  // --- reading the sky (--sky), in the units the screen offers -------------------------------
  // The wind, found the way a pilot finds it: where the aircraft actually went, against where it was
  // pointed and how fast the airspeed says it is going through the air.
  if (book.sky && p.px !== undefined) {
    const gx = (state.x - p.px) / book.tick, gz = (state.z - p.pz) / book.tick;
    const ax = state.tas * Math.cos(state.heading), az = state.tas * Math.sin(state.heading);
    p.wx = 0.9 * (p.wx ?? 0) + 0.1 * (gx - ax);
    p.wz = 0.9 * (p.wz ?? 0) + 0.1 * (gz - az);
  }
  p.px = state.x; p.pz = state.z;
  // Where the cumuli are: how far off the middle of the screen each one sits, and how far away.
  // `window.__sky` is refreshed every LOOK ticks of flight, which is how often a pilot looks up.
  // Nothing here is told where the lift is.
  let aim = null;
  if (book.sky) {
    const wSpeed = Math.max(Math.hypot(p.wx ?? 0, p.wz ?? 0), 0.5);
    let best = null;
    for (const c of window.__sky ?? []) {
      // A band, not a radius: closer than the band is a cloud this aircraft is already under, and
      // letting it stay a target is what wove the first version from side to side. When it drops
      // behind the near edge the pilot takes the next one ahead, which is what cruising looks like.
      if (c.distance < book.cloudMin || c.distance > book.cloudMax) continue;
      const off = Math.atan(c.x * book.halfTan);              // radians off the nose
      // The cloud sits over its column *at the cloud's own height*. Below the bases the column has
      // leaned back upwind, so the aim point moves upwind with the height deficit -- the rule the
      // opening card gives, made executable by the drift the aircraft feels and the base it can see.
      const back = book.lean * Math.max(0, book.base - state.alt);
      const bx = c.distance * Math.cos(off + state.heading) - (p.wx ?? 0) / wSpeed * back;
      const bz = c.distance * Math.sin(off + state.heading) - (p.wz ?? 0) / wSpeed * back;
      const aimOff = wrap(Math.atan2(bz, bx) - state.heading);
      // A cloud behind the beam has to be worth the turn: penalise leaving the leg, but do not
      // forbid it, because the day's lift is not obliged to stand on the straight line.
      const cost = Math.abs(aimOff) + 0.6 * Math.abs(wrap(aimOff - rel)) + 0.00004 * c.distance;
      if (best === null || cost < best.cost) best = { cost, off: aimOff };
    }
    aim = best;
  }

  // Rate of height, from the altimeter. Smoothed because one tick of it is mostly instrument noise.
  p.rate = 0.85 * p.rate + 0.15 * ((state.agl - p.agl) / book.tick);
  p.agl = state.agl;
  const dIas = (state.ias - p.ias) / book.tick;
  p.ias = state.ias;

  // What the day is worth, in m/s of climb: the climb of the last few minutes, floored so a lull
  // never turns into crawling, and dropped to nothing when the height in hand stops being enough.
  if (state.vz > 0.15) p.lift = 0.72 * p.lift + 0.28 * state.vz;
  const spare = state.agl - state.need;
  p.mc = clamp(spare < 250 ? 0 : 0.9 * p.lift, 0.2, 2.2);

  // Where to be: anywhere the air is going up. Entry is cheap -- and cheap in a particular way,
  // because the bank is what makes an entry expensive. A +0.4 reading in a 42 degree bank is a loss;
  // the same reading in 20 degrees is nearly break even, and a core you are still in when it builds
  // is worth the turn. This is gitching: holding the rising air instead of punching through it.
  const marginal = state.agl < 700;
  const lifting = state.vz > (marginal ? 0.25 : Math.max(0.35, 0.45 * p.mc));
  // Leaving: the altimeter says the turn is costing more than the air pays, or the leg is paid for
  // with a margin and there is light two kilometres on ahead.
  const losing = p.core > 20 && p.rate < 0;
  // ...or the leg is paid for several times over. The bar is ~900 m of surplus rather than a casual
  // margin because that is what the day costs: the flight that finishes day 1 left its core at
  // 1 028 m, with the glide computer already showing a surplus, and arrived home with 811 m in hand.
  // At 600 m it left every core on day 2's first leg after half a minute and landed with 7.9 km to go.
  const paidFor = p.core > 25 && spare > 900;
  const inCore = lifting && !losing && !paidFor;
  p.core = inCore ? p.core + book.tick : 0;

  // --- working the hint -----------------------------------------------------------------------
  // A column announces itself before the aircraft is inside it: the air arriving at a shaft is
  // convergent, so the variometer reads a fraction of the core from a kilometre or two out (the
  // README measures +0.3 m/s at 1.5 km, and the test holds the hint inside 1 km of the column that
  // owns it).  A weak reading like that is not lift to circle in -- it is a direction, and the only
  // forward-looking lift signal the panel offers.  So compare each window of variometer with the one
  // before it and keep whichever side of the leg it was better on: a hill climb on the instrument a
  // glider actually carries, with no god's-eye knowledge of where the lift is.
  const samples = Math.max(1, Math.round(book.huntEvery / book.tick));
  p.vSum += state.vz;
  p.vN += 1;
  if (p.vN >= samples) {
    const mean = p.vSum / p.vN;
    // 0.02 m/s is the deadband: below that the difference is the column's own breathing, not a clue.
    if (p.vPrev !== undefined && mean < p.vPrev - 0.02) p.seek = -p.seek;
    p.vPrev = mean;
    p.vSum = 0;
    p.vN = 0;
  }
  // Worth doing only when the height in hand does not pay for the leg -- the same bar the
  // sky-reading pilot flies under -- and only for one stretch at a time, because a circle that never
  // pays is how a hunt like this ends in a field.
  const hunting = aim === null && !inCore && state.vz < 0.2 && spare < book.needSky
    && p.huntTime < book.huntGive;
  p.huntTime = hunting ? p.huntTime + book.tick : 0;

  // Bank: aim for a bank angle rather than at the heading error, or the arrow is overshot every
  // time. In a core the bank is chosen by the lift, because the turn is charged for twice -- once in
  // the load factor and once in the speed needed to fly it -- and 42 degrees of that in weak air is
  // a pilot paying for a thermal that is not there.
  let want;
  let bankAngle = 0;
  if (inCore) {
    if (p.bank === 0) p.bank = state.bank >= 0 ? 1 : -1;      // keep the direction it started turning
    bankAngle = 20 + 22 * clamp((state.vz - 0.3) / 2.2, 0, 1);
    want = p.bank * bankAngle;
  } else if (aim !== null && state.vz < 0.2 && spare < book.needSky) {
    p.bank = 0;
    // Fly the picture: bank until the chosen cumulus -- offset for the lean -- sits in the middle of
    // the screen. Only while the height in hand does not pay for the leg; with height in hand the
    // leg is the answer and this is the same code path the instrument-only pilot flies.
    want = clamp((aim.off * 180) / Math.PI * 2.2, -45, 45);
  } else if (hunting) {
    // The straight line is not where the lift is, so bank the way the variometer liked last and let
    // the next window say whether that was the right idea.  The line comes back on its own: this
    // branch stops the moment the hint is strong enough to enter, or the hunt has had its minute.
    p.bank = 0;
    want = clamp((rel * 180) / Math.PI * 2.2 + p.seek * book.huntBank, -45, 45);
  } else {
    p.bank = 0;
    // The arrow is the way to the turnpoint, not the way to the lift. A core is about 500 m wide and
    // the columns are kilometres apart, so flying the line exactly is a bet that a column stands on
    // it -- and on day 2 it does not, which is what put the aircraft in a field with 7.9 km to go.
    // Pilots crab off track and come back when the sky is quiet, and stop crabbing the moment the
    // variometer wakes up. One cycle a minute, ten degrees either side.
    p.phase = (p.phase ?? 0) + book.tick / 60;
    const cast = state.vz > 0.25 ? 0 : Math.sin(p.phase) * 0.17;
    want = clamp(((rel + cast) * 180) / Math.PI * 2.2, -45, 45);
  }
  const aileron = clamp((want - state.bank) * 0.06, -1, 1);

  // Speed: the minimum-sink speed *for that bank*, which is min sink at 1 g times sqrt of the load
  // factor -- the same relation `circling()` uses -- and the glide computer's number on the road.
  const load = 1 / Math.cos(bankAngle * Math.PI / 180);
  const target = inCore
    ? book.minSink * Math.sqrt(load) * Math.sqrt(density(state.alt))   // the dial reads indicated
    : state.flySpeed;
  const ratio = clamp(target / book.vTrim, 0.62, 1.9);
  const trim = -Math.log(ratio) / (ratio < 1 ? book.stickAft : book.stickFwd);
  const elevator = clamp(trim + (state.ias - target) / 120 + dIas * 0.05, -0.55, 0.7);
  const seeking = aim !== null && !inCore && state.vz < 0.2 && spare < book.needSky;
  return { mode: inCore ? 'core' : seeking ? 'sky' : hunting ? 'hint' : 'leg',
    aileron, elevator, target, rate: p.rate };
}

const pkg = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(process.env.PLAYWRIGHT_ENTRY).href : 'playwright');
const engine = pkg.chromium ?? pkg.default?.chromium;
const browser = await engine.launch();
const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await page.goto(pathToFileURL(path.resolve(root, 'index.html')).href);
await page.waitForFunction(() => window.cloudbase !== undefined, { timeout: 30000 });

await page.evaluate(([src, book, dayIndex]) => {
  window.__pilot = new Function('state', `return (${src})(state, ${JSON.stringify(book)});`);
  window.cloudbase.freeze();
  window.cloudbase.launch(dayIndex);      // the same call the Launch button makes
}, [fly.toString(), {
  vTrim: GLIDER.vTrim * 3.6,
  stickAft: GLIDER.stickAft,
  stickFwd: GLIDER.stickFwd,
  minSink: GLIDER.vTrim * 3.6 / 3 ** 0.25,
  tick: TICK,
  sky: flyTheSky,
  // The band of cloud sizes on the screen is 0.6-1.4 times the depth, so a cloud worth flying to is
  // never closer than a couple of minutes out nor far enough to be a rumour.
  cloudMin: 1500, cloudMax: 9000,
  // The instrument card's rule, quantified: metres of upwind offset per metre below the bases. The
  // height of the bases is what every cumulus in the day is sitting at, which the player reads off
  // the sky and this takes from the model as LCL.
  lean: 0.85, base: LCL, needSky: 900,
  // Working the hint: seconds of variometer per comparison, the bank to hunt in (about 500 m across
  // at cruise, which is the scale of a column), and how long a hunt that finds nothing may last
  // before the pilot goes back to flying the line.
  huntEvery: 6, huntBank: 25, huntGive: 120,
  // NDC across -> radians off the nose, for the viewport this page is opened at. `cloudFrame()`
  // reports a cloud's screen position, and the only way to turn that into a bearing is the frame's
  // own half-width in tangent units, which is `framing()`'s business and not something to re-derive.
  halfTan: Math.tan(framing(ASPECT).fovy / 2) * ASPECT,
}, day - 1]);
await page.evaluate(() => { window.__sky = []; });

const start = await page.evaluate(() => {
  const s = window.cloudbase.state();
  return { marks: s.taskIndex, taskDone: s.taskDone, t: s.t, day: s.day,
    mark: s.mark, distance: s.markDistance, agl: s.agl };
});
if (start.day !== day - 1) throw new Error(`asked for day ${day}, the sky offered ${start.day + 1}`);
console.log(`day ${start.day + 1}: ${start.mark} ${(start.distance / 1000).toFixed(1)} km, `
  + `${Math.round(start.agl)} m; trim ${Math.round(GLIDER.vTrim * 3.6)} km/h, `
  + `min sink ${Math.round(GLIDER.vTrim * 3.6 / 3 ** 0.25)} km/h at 1 g`);

const limit = Math.round((minutes * 60) / TICK);

let flown = 0;
let last = null;
while (flown < limit && (last === null || (!last.done && last.landed === null && last.ended === null))) {
  const chunk = await page.evaluate(([tick, ticksLeft, chunkSize, verbose, diagnose, useSky]) => {
    const lines = [];
    const book_sky = useSky;
    const LOOK = 40;                     // ticks between looks up: 10 s of flight
    // The reporter's own counter, deliberately not kept in the pilot's memory: that object belongs
    // to the policy and is initialised from the first state it sees.
    if (window.__pilotReport === undefined) window.__pilotReport = 0;
    if (window.__pilotDiag === undefined) window.__pilotDiag = 0;
    let marks = window.cloudbase.state().taskIndex;
    let s = null;
    let ticks = 0;
    let looked = null;
    while (ticks < ticksLeft && ticks < chunkSize) {
      const before = window.cloudbase.state();
      // Flying on a broken instrument would make the run worthless, so it is a failure instead:
      // every number the policy is allowed to see has to be a number.
      for (const k of ['agl', 'ias', 'vz', 'flySpeed', 'markBearing', 'need']) {
        if (!Number.isFinite(before[k])) {
          throw new Error(`instrument "${k}" reads ${before[k]} at t=${before.t.toFixed(1)} s; `
            + `the last command the pilot wrote was ${JSON.stringify(window.__pilotCommand)}; `
            + `the policy's memory held ${JSON.stringify(window.__pilotMemory)}`);
        }
      }
      // Looking up costs a painted frame, so it happens every 10 s of flight and not every tick.
      if (book_sky && (looked === null || ticks - looked >= LOOK)) {
        window.__sky = window.cloudbase.cloudFrame().sample;
        looked = ticks;
      }
      const c = window.__pilot(before);
      window.__pilotCommand = c;
      window.cloudbase.setStick(c.aileron, c.elevator);
      // No frame is painted: this pilot steers by instruments, not by pixels.
      window.cloudbase.step(tick, false);
      s = window.cloudbase.state();
      ticks += 1;
      if (s.taskIndex > marks) {
        marks = s.taskIndex;
        lines.push(`  mark ${marks} at ${Math.round(s.t / 60)} min, ${Math.round(s.agl)} m`);
      }
      if (verbose && s.t >= window.__pilotReport) {
        window.__pilotReport += 60;
        lines.push(`  ${String(Math.floor(s.t / 60)).padStart(2, ' ')}m ${String(Math.round(s.agl)).padStart(4)} m `
          + `${String(Math.round(s.ias)).padStart(3)}/${String(Math.round(c.target)).padStart(3)} km/h `
          + `air ${s.vz >= 0 ? '+' : ''}${s.vz.toFixed(1)} net ${c.rate >= 0 ? '+' : ''}${c.rate.toFixed(2)} m/s `
          + `${c.mode.padEnd(4)} bank ${String(Math.round(s.bank)).padStart(3)} to ${s.mark}: `
          + `${(s.markDistance / 1000).toFixed(1)} km`);
      }
      if (diagnose && s.t >= window.__pilotDiag) {
        window.__pilotDiag += 60;
        const best = window.cloudbase.lift(s.alt);
        const there = Math.hypot(best.x - s.x, best.z - s.z) / 1000;
        lines.push(`    ! best core ${best.w >= 0 ? '+' : ''}${best.w} m/s, ${there.toFixed(1)} km `
          + `away; here ${s.vz >= 0 ? '+' : ''}${s.vz.toFixed(1)}`);
      }
      if (s.taskDone || s.landed !== null || s.ended !== null) break;
    }
    return { lines, done: s.taskDone, landed: s.landed, ended: s.ended, ticks,
      t: s.t, distance: s.distance, marks: s.taskIndex, bestClimb: s.bestClimb,
      agl: s.agl, mark: s.mark, markDistance: s.markDistance };
  }, [TICK, limit - flown, CHUNK, verbose, diagnose, flyTheSky]);
  chunk.lines.forEach((l) => console.log(l));
  flown += chunk.ticks;
  last = chunk;
}
const summary = last;

const report = {
  day,
  taskDone: summary.done,
  landed: summary.landed,
  ended: summary.ended,
  minutesFlown: Number((summary.t / 60).toFixed(1)),
  distanceKm: Number((summary.distance / 1000).toFixed(1)),
  marks: summary.marks,
  bestClimb: Number(summary.bestClimb.toFixed(2)),
  lastMark: summary.mark,
  kmToGo: Number((summary.markDistance / 1000).toFixed(1)),
  aglOnStop: Math.round(summary.agl),
};
console.log(JSON.stringify(report));
if (errors.length > 0) console.error('PAGE ERRORS:\n' + errors.join('\n'));
await browser.close();
process.exit(summary.done ? 0 : 3);
