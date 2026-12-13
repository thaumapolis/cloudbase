/*
 * The task, the glide computer, and the score: the three numbers the day is judged on.
 *
 * `heightNeeded` is the readout the game turns on -- positive is the debt for the leg, negative is
 * the surplus, and the only answer to a debt is lift -- so its sign, its slope and its dependence
 * on the MacCready cost are all contracts, not implementation. Progress is by crossing the
 * cylinder in order, because a task you could take in any order is not a task.
 *
 * The third thing tested here is the one that was missing when the turnpoints were typed
 * coordinates: whether the day the task describes can actually be flown on the sky the day has.
 */
import assert from 'node:assert/strict';
import { generateHeightmap, FIELD } from '../src/terrain.js';
import { Sky } from '../src/sky.js';
import { SUN } from '../src/render.js';
import { MARK_RADIUS, activeMark, advance, completedDistance, distanceTo, heightNeeded, taskOfDay } from '../src/task.js';

const DAYS_HOPS = [1, 2, 3];
const DAY_SEED = 20261211;
const height = generateHeightmap(DAY_SEED);
const sky = new Sky(DAY_SEED, height, SUN);

const task = taskOfDay(0, sky.sources, height);
assert.equal(task.marks.length, 3, 'day 1 is out and back');
assert.equal(task.marks[1].kind, 'turn');
assert.match(activeMark(task).label, /^The (north|south|east|west|north-east|north-west|south-east|south-west) (moor|high ground|fields|meadows)$/,
  `the first turnpoint is called "${activeMark(task).label}", which is not a place the ground can be`);

const at = (x, z, alt) => ({ x, z, alt });
const mark = activeMark(task);
const crs = { v: 30, perMetre: 0.02 };
const ground = 100;

// Ten kilometres at 0.02 m of height per metre of ground costs 200 m. With 100 m in hand the
// computer says you owe 100; with 300 m in hand it says you have 100 over. Positive is the debt,
// which the panel prints as "short by" -- the convention the whole readout rests on, and the one it
// had backwards until the day this test was written.
const owing = heightNeeded(at(mark.x - 10000, mark.z, ground + 100), mark, ground, crs);
const made = heightNeeded(at(mark.x - 10000, mark.z, ground + 300), mark, ground, crs);
assert.ok(Math.abs(owing - 100) < 1e-9, `100 m in hand for a 200 m leg reads ${owing}`);
assert.ok(Math.abs(made + 100) < 1e-9, `300 m in hand for a 200 m leg reads ${made}`);
const near = heightNeeded(at(mark.x - 10000, mark.z, 400), mark, ground, crs);
const far = heightNeeded(at(mark.x - 20000, mark.z, 400), mark, ground, crs);
assert.ok(far > near, 'a longer leg cannot cost less height');
assert.ok(Math.abs(far - near - 10000 * crs.perMetre) < 1e-9, 'the cost is per metre of ground');
assert.ok(Math.abs(heightNeeded(at(mark.x - 10000, mark.z, 900), mark, ground, crs) - near + 500) < 1e-9,
  'one metre more height is one metre less owed');
assert.ok(heightNeeded(at(mark.x - 10000, mark.z, 400), mark, ground, { v: 30, perMetre: 0.04 }) > near,
  'a faster MacCready setting costs more height per metre');

// Marks in order, and not before the cylinder is crossed.
const out = 5000;
assert.equal(advance(task, mark.x - out, mark.z), null, 'the mark was not reached and the task moved anyway');
assert.equal(task.index, 1);
assert.equal(advance(task, mark.x + MARK_RADIUS - 1, mark.z).label, mark.label, 'rounding the cylinder should report the mark that was rounded');
assert.equal(activeMark(task).label, 'Home', 'the leg after the turnpoint is the way home');
const home = activeMark(task);
assert.equal(advance(task, home.x + MARK_RADIUS - 1, home.z).kind, 'goal');
assert.equal(task.done, true);
assert.equal(advance(task, home.x, home.z), null, 'a finished task cannot be scored again');

// A position that is not a number is not a crossing. This is the bug the scripted pilot found: the
// panel handed it a NaN speed-to-fly, the aircraft went NaN, and because `NaN > MARK_RADIUS` is
// false every cylinder in the day was rounded in one step -- 16.1 km, three marks, "task complete".
const blind = taskOfDay(0, sky.sources, height);
assert.equal(advance(blind, NaN, NaN), null, 'a position of NaN rounded the first cylinder');
assert.equal(blind.index, 1, 'a task cannot advance on a position that measures nothing');

// The score: distance grows as the glider works toward the mark and never shrinks.
const t2 = taskOfDay(1, sky.sources, height);
let last = -1;
for (let i = 0; i <= 10; i += 1) {
  const m = activeMark(t2);
  const p = [m.x - 9000 + i * 700, m.z + i * 300];
  const d = completedDistance(t2, p[0], p[1]);
  assert.ok(d >= last, `completed distance went backwards: ${last.toFixed(0)} to ${d.toFixed(0)}`);
  last = d;
}
assert.ok(last > 4000, `flying toward a mark 9 km away scored ${last.toFixed(0)} m`);
const full = taskOfDay(0, sky.sources, height);
advance(full, full.marks[1].x, full.marks[1].z);
advance(full, full.marks[2].x, full.marks[2].z);
const legs = distanceTo(full.marks[0].x, full.marks[0].z, full.marks[1])
  + distanceTo(full.marks[1].x, full.marks[1].z, full.marks[2]);
assert.ok(Math.abs(completedDistance(full, 0, 0) - legs) < 1,
  'a completed task scores its legs, and nothing else');

// --- the task is set on the sky that is actually working --------------------------------------
// A hop is a promise that the distance can be crossed, and what keeps it is the lift along the
// way. Measured against the day's own heat sources -- which are not scattered at random but laid on
// the best insolation the terrain offers -- every leg has to sit among them. Typed turnpoints did
// not: the far legs of the long triangle were 6-10 km from the nearest site at every moment of the
// afternoon, which is not a hard task but an empty one.
for (const day of [0, 1, 2]) {
  const t = taskOfDay(day, sky.sources, height);
  assert.equal(t.marks.length, DAYS_HOPS[day] + 2, `day ${day + 1} has ${t.marks.length - 2} turnpoints, not ${DAYS_HOPS[day]}`);
  assert.equal(t.marks[t.marks.length - 1].label, 'Home', 'every day ends back at the field');
  for (let i = 1; i < t.marks.length; i += 1) {
    const a = t.marks[i - 1], b = t.marks[i];
    const leg = distanceTo(a.x, a.z, b);
    assert.ok(leg <= t.reach + 1, `day ${day + 1} leg ${i} is ${(leg / 1000).toFixed(0)} km, over the day's reach`);
    assert.ok(leg >= t.reach * 0.4, `day ${day + 1} leg ${i} is a ${(leg / 1000).toFixed(0)} km stroll`);
    const n = Math.round(leg / 1000);
    const near = [];
    for (let k = 0; k <= n; k += 1) {
      const px = a.x + (b.x - a.x) * k / n, pz = a.z + (b.z - a.z) * k / n;
      let d = Infinity;
      for (const s of sky.sources) d = Math.min(d, distanceTo(px, pz, s));
      near.push(d);
    }
    const sorted = [...near].sort((x, y) => x - y);
    assert.ok(sorted[sorted.length >> 1] < 2500,
      `day ${day + 1} leg ${i} has its nearest heat source a median of ${(sorted[sorted.length >> 1] / 1000).toFixed(1)} km away`);
    assert.ok(near.filter((d) => d < 2500).length / near.length >= 0.6,
      `day ${day + 1} leg ${i} is ${(100 - near.filter((d) => d < 2500).length / near.length * 100).toFixed(0)}% further than 2.5 km from any heat source`);
  }
  // The same day set twice is the same task: a player's route cannot depend on when the page ran.
  const again = taskOfDay(day, sky.sources, height);
  assert.deepEqual(again.marks, t.marks, `day ${day + 1} is set differently the second time`);
}
// The third day is a triangle, not three marks in a row: seen from the start they have to be in
// different places, which is the only thing that makes the return leg a different problem.
{
  const t = taskOfDay(2, sky.sources, height);
  const bearings = t.marks.slice(1, -1).map((m) => Math.atan2(m.z - FIELD.z, m.x - FIELD.x));
  for (let i = 1; i < bearings.length; i += 1) {
    const gap = Math.abs(((bearings[i] - bearings[0] + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    assert.ok(gap >= 0.7, `day 3 turnpoints ${i} and ${i + 1} are ${(gap * 180 / Math.PI).toFixed(0)} degrees apart seen from launch`);
  }
}

const days = [0, 1, 2].map((d) => {
  const t = taskOfDay(d, sky.sources, height);
  let km = 0;
  for (let i = 1; i < t.marks.length; i += 1) km += distanceTo(t.marks[i - 1].x, t.marks[i - 1].z, t.marks[i]);
  return `${t.name} ${(km / 1000).toFixed(0)} km`;
});
console.log(`task: ${days.join(', ')}; every hop on a heat source the sun chose; glide computer signs and slopes hold`);
