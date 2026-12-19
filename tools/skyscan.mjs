/*
 * What the sky is actually worth from the cockpit, measured rather than quoted.
 *
 * `README.md` says this atmosphere is sparse, and the sentence carries numbers -- the share of the
 * 88 columns standing at any minute, the share of the map reading a metre a second. Those came out
 * of a session probe that no command reproduces, which is the failure `knowledge/method.md` names:
 * a quoted measurement going stale while every check stays green. This is that probe, kept.
 *
 * It asks two questions, and asks them the way a pilot is affected by the answer.
 *
 *   1. How much of the sky is working *at height*? Not how many patches are letting go -- a source
 *      can talk all afternoon and still not have built a column to the height a glider is flying
 *      at. So grid-sample the air through `sky.updraft`, the very function the variometer reads
 *      (its own subsidence, its own detached parcels, its own ridge lift), and report the share of
 *      the live air at or over a cue and at or over air worth turning in.
 *   2. How far is the nearest of it from the route? Walk the day's own task line and measure, from
 *      each point of it, the distance to the closest cell reading lift at cruise height. That is the
 *      quantity a cross-country day is played against: not whether lift exists somewhere, but how
 *      much sinking air lies between the aircraft and it.
 *
 *   nix develop --command node tools/skyscan.mjs [--day 1] [--minutes 20] [--grid 900]
 *   nix develop --command node tools/skyscan.mjs --day 2 --quiet   # one JSON line, for CI
 *
 * No browser is needed: `src/sky.js` and `src/terrain.js` are arithmetic, so the day is built the
 * way `launch()` builds it -- same seed, same sun, same warm-up -- and stepped without a frame.
 */
import process from 'node:process';
import { buildDay } from './day.mjs';
import { heightAt, MAP_SIZE } from '../src/terrain.js';
import { LCL } from '../src/sky.js';

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

const day = Number(arg('day', 1));
if (!Number.isInteger(day) || day < 1 || day > 3) {
  console.error(`--day takes 1, 2 or 3 -- the days the sky is set for -- got ${String(arg('day', 1))}`);
  process.exit(2);
}
const minutes = Number(arg('minutes', 20));
const grid = Number(arg('grid', 900));
/**
 * One JSON line and nothing else, for `tools/check.sh`.
*
 * The same shape `tools/corridor.mjs` settled on: the tool measures and the check judges, so
 * this never exits nonzero on a measurement it merely reports. `--quiet` also drops the
 * per-minute table, which is the part nobody parses.
 */
const quiet = process.argv.includes('--quiet');
/** Heights the air is judged at: low, cruise, and just under the damp layer. */
const HEIGHTS = [900, 1200, 1500];
/** A reading worth turning for, and a reading that is a cue at all. */
const TURN = 1.0;
const CUE = 0.5;

// `buildDay` reads the seed and the `new Sky(...)` call out of `src/app.js` and refuses to run if
// they have moved, which is what makes the afternoon below the one the game launches rather than a
// guess at it -- including the label-to-index step, which this file got wrong once.
const { sky, task, height } = buildDay(day);
const span = MAP_SIZE * 0.78;
const n = Math.floor(span / grid);
const cells = [];
for (let j = 0; j <= n; j += 1) {
  for (let i = 0; i <= n; i += 1) {
    cells.push([(i / n - 0.5) * span, (j / n - 0.5) * span]);
  }
}
// The route, walked at a fixed step. The marks are on the ground; a pilot flies between them and
// every metre of that line is a metre over some particular air.
const route = [];
for (let m = 1; m < task.marks.length; m += 1) {
  const a = task.marks[m - 1];
  const b = task.marks[m];
  const legs = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.z - a.z) / 400));
  for (let k = 0; k < legs; k += 1) {
    const f = k / legs;
    route.push([a.x + (b.x - a.x) * f, a.z + (b.z - a.z) * f]);
  }
}

/**
 * Sample the whole grid at one height.
 *
 * @param {number} y @returns {{live: number, cue: number, turn: number, warm: number[]}}
 */
function sample(y) {
  let live = 0;
  let cue = 0;
  let turn = 0;
  const warm = [];
  for (let i = 0; i < cells.length; i += 1) {
    const [x, z] = cells[i];
    // Air inside the ground is not air a glider can fly in, and the hills reach 400 m here.
    if (heightAt(height, x, z) > y - 30) continue;
    const w = sky.updraft(x, y, z);
    live += 1;
    if (w >= CUE) {
      cue += 1;
      warm.push(i);
    }
    if (w >= TURN) turn += 1;
  }
  return { live, cue, turn, warm };
}

/**
 * Distance from the route to the nearest cell in `warm`, in metres, summarised.
 *
 * @param {number[]} warm @returns {{median: number, p90: number, none: number}}
 */
function fromRoute(warm) {
  const d = [];
  for (const [rx, rz] of route) {
    let best = Infinity;
    for (const i of warm) {
      const [x, z] = cells[i];
      const q = Math.hypot(x - rx, z - rz);
      if (q < best) best = q;
    }
    d.push(best);
  }
  d.sort((a, b) => a - b);
  const at = (q) => (d.length === 0 ? Infinity : d[Math.min(d.length - 1, Math.floor(q * d.length))]);
  return { median: at(0.5), p90: at(0.9), none: d.filter((v) => v === Infinity).length };
}

const pct = (part, whole) => (whole === 0 ? 0 : (100 * part / whole)).toFixed(1);
const km = (m) => (m / 1000).toFixed(1);

let course = 0;
for (let m = 1; m < task.marks.length; m += 1) {
  course += Math.hypot(task.marks[m].x - task.marks[m - 1].x, task.marks[m].z - task.marks[m - 1].z);
}
if (!quiet) console.log(`day ${day}: ${sky.sources.length} heat sources, ${task.marks.length} marks, `
  + `${km(course)} km of task, ${cells.length} air cells at ${grid} m, route walked at 400 m`);
const sums = { on: 0, active: 0, cloud: 0, cloudMin: Infinity, cloudMax: 0 };
const area = HEIGHTS.map(() => ({ cue: 0, turn: 0 }));
const near = HEIGHTS.map(() => []);
for (let t = 0; t <= minutes; t += 1) {
  const on = sky.sources.filter((s) => s.on(sky.time)).length;
  const active = sky.sources.filter((s) => s.active).length;
  const clouded = sky.sources.filter((s) => s.active && s.top >= LCL - 60).length;
  sums.on += on;
  sums.active += active;
  sums.cloud += clouded;
  sums.cloudMin = Math.min(sums.cloudMin, clouded);
  sums.cloudMax = Math.max(sums.cloudMax, clouded);
  const parts = [];
  for (let h = 0; h < HEIGHTS.length; h += 1) {
    const s = sample(HEIGHTS[h]);
    parts.push(`${HEIGHTS[h]}m ${pct(s.turn, s.live)}%>=${TURN} ${pct(s.cue, s.live)}%>=${CUE}`);
    area[h].cue += s.cue;
    area[h].turn += s.turn;
    if (HEIGHTS[h] === 1200) near[0].push(fromRoute(s.warm));
  }
  const n12 = near[0][near[0].length - 1];
  if (!quiet) console.log(`  ${String(t).padStart(2)} min: talking ${on}, columns ${active}, over the damp `
    + `layer ${clouded}, clouds ${sky.clouds.length} | ${parts.join(' | ')} | route to ${TURN} m/s `
    + `at 1200 m median ${km(n12.median)} km p90 ${km(n12.p90)} km`);
  // The same half-second the day's own warm-up steps at: the column tops and the cloud field are
  // integrated, so a minute in one call would not be the minute the player lives through.
  for (let k = 0; k < 120; k += 1) sky.step(0.5);
}
const over = minutes + 1;
if (!quiet) console.log(`mean over ${over} samples: talking ${(sums.on / over).toFixed(1)}, columns `
  + `${(sums.active / over).toFixed(1)}, over the damp layer ${(sums.cloud / over).toFixed(1)}`);
for (let h = 0; h < HEIGHTS.length; h += 1) {
  if (!quiet) console.log(`  at ${HEIGHTS[h]} m: ${(100 * area[h].turn / (cells.length * over)).toFixed(1)}% of `
    + `cells at or over ${TURN} m/s, ${(100 * area[h].cue / (cells.length * over)).toFixed(1)}% at or `
    + `over ${CUE}`);
}
const med = near[0].map((r) => r.median).sort((a, b) => a - b);
if (!quiet) console.log(`  route to ${TURN} m/s at 1200 m: worst-minute median `
  + `${km(med[med.length - 1])} km`);
if (quiet) {
  const r1 = (h) => Number((100 * area[h].turn / (cells.length * over)).toFixed(1));
  console.log(JSON.stringify({
    day,
    minutes,
    sources: sky.sources.length,
    standingMean: Number((sums.cloud / over).toFixed(1)),
    standingMin: sums.cloudMin,
    standingMax: sums.cloudMax,
    share1At900: r1(0),
    share1At1200: r1(1),
    worstRouteKm: Number(km(med[med.length - 1])),
  }));
}
