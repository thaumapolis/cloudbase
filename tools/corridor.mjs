/*
 * Can the day's own line carry a glider? Answered without a browser, in a second.
 *
 * `tools/pilot.mjs` answers "does a policy fly this day", which conflates two different answers: the
 * sky's and the policy's. When day 3 died with a best climb under 1 m/s, nothing could say whether
 * the air was empty along the course or whether the search was simply not finding it -- and the only
 * instrument that could tell took a browser and minutes to run.
 *
 * This is the sky's half, with the pilot removed by construction. It flies the course line, never
 * leaves it, and takes every column the line happens to touch: it enters a turn the moment the
 * variometer reads `--core` and stays until the net climb dies, and glides between at the speed
 * `glider.js#cruise` recommends with the game's own MacCready assumption. That is the cheapest
 * honest crew a task can be priced against, because it wastes nothing on searching:
 *
 *   - it closes the day => the line itself carries the task, and any failure above is the policy's;
 *   - it lands out => the shortfall is reported in the unit the sky owes, metres, at the point of the
 *     course where the height ran out.
 *
 * It is an optimistic crew in one direction and a slow one in the other, and both matter for reading
 * the number: it never detours (so it cannot collect lift the line misses), and it circles whenever
 * the variometer says so (so it spends time a real pilot would trade for distance).
 *
 *   nix develop --command node tools/corridor.mjs [--day 3] [--core 1.0] [--mac 1.6] [--quiet]
 */
import process from 'node:process';
import { buildDay, courseLine } from './day.mjs';
import { cruise, netClimb, sink } from '../src/glider.js';
import { heightAt } from '../src/terrain.js';
import { AFTERNOON_SECONDS, SUBSIDENCE } from '../src/sky.js';

const AIR_SINK = -SUBSIDENCE;

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

const label = Number(arg('day', 3));
const CORE = Number(arg('core', 1.0));
const STOP = Number(arg('stop', 0.2));
const MAC = Number(arg('mac', 1.6));
const MAX_CIRCLE = Number(arg('max-circle', 420));
const quiet = process.argv.includes('--quiet');

const { sky, task, height, start } = buildDay(label);
const line = courseLine(task, start, 200);
// Where each mark sits along the walked line, so the report can say which leg the day died on.
// Where each mark sits along the walked line, searched forward from the previous one: a course that
// passes near the airfield mid-leg is not a finish, and picking the nearest point anywhere on the
// line logged day 3 as having reached Home before it had turned its third corner.
const marks = [];
for (let m = 1, from = 0; m < task.marks.length; m += 1) {
  const target = task.marks[m];
  let at = from;
  let best = Infinity;
  for (let i = from; i < line.length; i += 1) {
    const d = Math.hypot(line[i].x - target.x, line[i].z - target.z);
    if (d < best) { best = d; at = i; }
  }
  marks.push({ label: target.label, at, x: target.x, z: target.z });
  from = at + 1;
}

const dt = 1;
let alt = start.alt;
let travelled = 0;
let t = 0;
let gliding = 0;
let turning = 0;
let gained = 0;
let i = 0;
const log = [];
let reached = 0;
while (t < AFTERNOON_SECONDS) {
  const p = line[i];
  const ground = heightAt(height, p.x, p.z);
  if (alt <= ground + 10) {
    log.push(`  landed out at ${(travelled / 1000).toFixed(1)} km of ${(line.length * 200 / 1000).toFixed(1)}, `
      + `${Math.round(alt - ground)} m over the ground, t=${(t / 60).toFixed(1)} min`);
    break;
  }
  const w = sky.updraft(p.x, alt, p.z);
  if (w >= CORE && turning < MAX_CIRCLE) {
    const climb = netClimb(w);
    if (climb > STOP) {
      alt += climb * dt;
      gained += climb * dt;
      turning += dt;
      sky.step(dt);
      t += dt;
      continue;
    }
  }
  // Glide toward the next mark that has not been reached along the line.
  const target = marks.find((m) => m.at > i) ?? marks[marks.length - 1];
  const dx = target.x - p.x, dz = target.z - p.z;
  const d = Math.hypot(dx, dz) || 1;
  const wind = sky.wind(alt);
  const headwind = -(wind.x * dx + wind.z * dz) / d;
  const v = cruise(AIR_SINK, headwind, MAC).v;
  const groundSpeed = Math.max(5, v - headwind);
  let step = groundSpeed * dt;
  // Keep the walk on its rails: advance the index up to however far this step goes.
  while (step > 0 && i + 1 < line.length) {
    const q = line[i + 1];
    const seg = Math.hypot(q.x - line[i].x, q.z - line[i].z);
    const take = Math.min(step, seg);
    const f = take / seg;
    line[i] = { x: line[i].x + (q.x - line[i].x) * f, z: line[i].z + (q.z - line[i].z) * f };
    step -= take;
    travelled += take;
    if (take < seg) break;
    i += 1;
  }
  alt -= (sink(v, 1) - w) * dt;
  gliding += dt;
  sky.step(dt);
  t += dt;
  for (const m of marks) {
    if (m.done === undefined && i >= m.at) {
      m.done = true;
      reached += 1;
      log.push(`  ${m.label} at ${(travelled / 1000).toFixed(1)} km, `
        + `${Math.round(alt - heightAt(height, line[i].x, line[i].z))} m AGL, t=${(t / 60).toFixed(1)} min`);
    }
  }
  if (i >= line.length - 1) break;
}

const last = line[Math.min(i, line.length - 1)];
const done = i >= line.length - 1;
const finishAgl = alt - heightAt(height, last.x, last.z);
if (!quiet) log.forEach((l) => console.log(l));
console.log(JSON.stringify({
  day: label,
  courseKm: Number((line.length * 200 / 1000).toFixed(1)),
  flownKm: Number((travelled / 1000).toFixed(1)),
  marksReached: reached,
  marksTotal: marks.length,
  minutes: Number((t / 60).toFixed(1)),
  glideMinutes: Number((gliding / 60).toFixed(1)),
  turnMinutes: Number((turning / 60).toFixed(1)),
  heightGainedM: Math.round(gained),
  arrivedAgl: Math.round(finishAgl),
  closed: done,
}));
process.exit(done ? 0 : 3);
