/*
 * The task, the glide computer, and the score: the three numbers the day is judged on.
 *
 * `heightNeeded` is the readout the game turns on -- positive is the debt for the leg, negative is
 * the surplus, and the only answer to a debt is lift -- so its sign, its slope and its dependence
 * on the MacCready cost are all contracts, not implementation. Progress is by crossing the
 * cylinder in order, because a task you could take in any order is not a task.
 */
import assert from 'node:assert/strict';
import { MARK_RADIUS, activeMark, advance, completedDistance, distanceTo, heightNeeded, taskOfDay } from '../src/task.js';

const task = taskOfDay(0);
assert.equal(task.marks.length, 3, 'day 1 is out and back');
assert.equal(activeMark(task).label, 'The ridge end');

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
assert.equal(advance(task, mark.x + MARK_RADIUS - 1, mark.z).label, 'The ridge end');
assert.equal(activeMark(task).label, 'Home', 'the leg after the turnpoint is the way home');
const home = activeMark(task);
assert.equal(advance(task, home.x + MARK_RADIUS - 1, home.z).kind, 'goal');
assert.equal(task.done, true);
assert.equal(advance(task, home.x, home.z), null, 'a finished task cannot be scored again');

// The score: distance grows as the glider works toward the mark and never shrinks.
const t2 = taskOfDay(1);
let last = -1;
for (let i = 0; i <= 10; i += 1) {
  const m = activeMark(t2);
  const p = [m.x - 9000 + i * 700, m.z + i * 300];
  const d = completedDistance(t2, p[0], p[1]);
  assert.ok(d >= last, `completed distance went backwards: ${last.toFixed(0)} to ${d.toFixed(0)}`);
  last = d;
}
assert.ok(last > 4000, `flying toward a mark 9 km away scored ${last.toFixed(0)} m`);
const full = taskOfDay(0);
advance(full, full.marks[1].x, full.marks[1].z);
advance(full, full.marks[2].x, full.marks[2].z);
const legs = distanceTo(full.marks[0].x, full.marks[0].z, full.marks[1])
  + distanceTo(full.marks[1].x, full.marks[1].z, full.marks[2]);
assert.ok(Math.abs(completedDistance(full, 0, 0) - legs) < 1,
  'a completed task scores its legs, and nothing else');

console.log(`task: ${taskOfDay(2).marks.length - 1} legs on day 3, glide computer signs and slopes hold`);
