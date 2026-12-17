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
import { fly, pilotBook } from '../src/pilot.js';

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
  // The memory is the harness's, not the policy's: this pilot is one of two in the page now, and
  // the other one keeps its own. `window.__sky` is read at the moment of the call, which is what
  // lets the loop below refresh it in place every LOOK ticks.
  window.__pilotMemory = {};
  window.__pilot = new Function('state',
    `return (${src})(state, ${JSON.stringify(book)}, window.__pilotMemory, window.__sky);`);
  window.cloudbase.freeze();
  window.cloudbase.launch(dayIndex);      // the same call the Launch button makes
}, [fly.toString(), pilotBook({ aspect: ASPECT, tick: TICK, sky: flyTheSky }), day - 1]);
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
          + `${(s.markDistance / 1000).toFixed(1)} km `
          // The other glider, at the same tick: who is in front along the course, and what it is
          // doing about it. It is flown inside the page by the same function this one drives.
          + `| other ${s.rival === null ? 'n/a' : `${(Math.abs(s.rival.gap) / 1000).toFixed(1)} km `
            + `${s.rival.gap > 0 ? 'behind' : 'ahead'} (${s.rival.mode})`}`);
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
      agl: s.agl, mark: s.mark, markDistance: s.markDistance, rival: s.rival };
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
  // The opponent, at the tick this flight ended. It is not the subject of the run, but it is in the
  // page on every one of them now, and a race nobody reads the result of is a race nobody notices
  // when it quietly stops happening.
  rivalKm: summary.rival === null ? null : Number((summary.rival.distance / 1000).toFixed(1)),
  rivalMarks: summary.rival === null ? null : summary.rival.marks,
  rivalGapKm: summary.rival === null ? null : Number((summary.rival.gap / 1000).toFixed(1)),
  rivalFinished: summary.rival === null ? null : summary.rival.finished,
  rivalOut: summary.rival === null ? null : summary.rival.out,
};
// The one thing about the opponent that is not a matter of degree: it has to be flying. A rival
// frozen at the release point, or never created, would leave every other number in this report
// unchanged -- and the day would still close, because it was never the rival that flew it.
if (summary.rival === null) {
  console.error('pilot: there is no other glider in the page, so there is nobody racing and no '
    + 'result to report. `launch` is what puts one there.');
  process.exit(1);
}
if (!Number.isFinite(summary.rival.distance) || summary.rival.distance < 1000) {
  console.error(`pilot: the other glider completed ${(summary.rival.distance / 1000).toFixed(1)} km `
    + 'of the course in a whole afternoon flown beside it. It is in the page but it is not flying: '
    + 'check `stepRival` and the tick it is given.');
  process.exit(1);
}
console.log(JSON.stringify(report));
if (errors.length > 0) console.error('PAGE ERRORS:\n' + errors.join('\n'));
await browser.close();
process.exit(summary.done ? 0 : 3);
