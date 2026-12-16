/*
 * Build the afternoon `launch()` builds, without a browser.
 *
 * `src/app.js` owns the day's seed and the exact call that makes a sky, and a probe that copy-pastes
 * those two lines is worth nothing the moment they move. So the identity is read out of the source
 * text instead, and a probe that can no longer see them fails rather than quietly measuring some
 * other afternoon. `tools/skyscan.mjs` found this out the hard way: its first "day 1" was the 28 km
 * day, because the label the README uses is one more than the index `launch()` takes.
 *
 * Read `tools/pilot.mjs`, which launches `day - 1`, as the authority on that mapping; it is repeated
 * here as an assertion on the same source text rather than as a comment.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIELD, generateHeightmap, heightAt } from '../src/terrain.js';
import { START_HOUR, Sky, sunAt } from '../src/sky.js';
import { taskOfDay } from '../src/task.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The label a reader uses for a day (1 = the shortest task) is one more than the index into `DAYS`. */
const DAY_COUNT = 3;

/**
 * The seed and step `src/app.js` builds a day's sky from, read off that file.
 *
 * @returns {{seed: number, dayStep: number}}
 */
/** @returns {{seed: number, dayStep: number}} */
function launchSeed() {
  const src = readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
  const declared = src.match(/^const DAY_SEED = (\d+);$/m);
  const built = src.match(/new Sky\(DAY_SEED \+ day \* (\d+), height, sunAt\(START_HOUR\)\)/);
  if (declared === null || built === null) {
    throw new Error('src/app.js no longer declares `const DAY_SEED = <n>;` and builds '
      + '`new Sky(DAY_SEED + day * <n>, height, sunAt(START_HOUR))`, so this probe cannot say '
      + 'which afternoon it is scanning');
  }
  return { seed: Number(declared[1]), dayStep: Number(built[1]) };
}

/**
 * The sky, the task and the start point of one day, exactly as `launch()` makes them.
 *
 * `--day` is the label the README, the pilot and the day list use -- 1 is the shortest task -- and
 * the index `launch()` takes is one less, with the seed built from the *index*. Passing the label
 * through scans a different afternoon than the one the probe is named for: `skyscan.mjs` did exactly
 * that on its first run, and the sky it reported as day 1 was the 28 km day.
 *
 * @param {number} label @returns {{index: number, sky: Sky, task: Task, height: Heightmap, start: {x: number, z: number, alt: number}}}
 */
export function buildDay(label) {
  if (!Number.isInteger(label) || label < 1 || label > DAY_COUNT) {
    throw new Error(`--day takes 1, 2 or ${DAY_COUNT} -- the days the sky is set for -- got ${label}`);
  }
  const { seed, dayStep } = launchSeed();
  const index = label - 1;
  const height = generateHeightmap(seed);
  const sky = new Sky(seed + index * dayStep, height, sunAt(START_HOUR));
  const task = taskOfDay(index, sky.sources, height);
  // The start is `launch()`'s: 2.6 km along the first leg's bearing and 900 m over the ground it
  // stands on, not over the airfield, which is a different hill.
  const start = { x: FIELD.x + 2600, z: FIELD.z - 600 };
  start.alt = heightAt(height, start.x, start.z) + 900;
  return { index, sky, task, height, start };
}

/** The day's course as walked points, at `step` metres, from the start through every mark to home. */
/**
 * @param {any} task @param {{x: number, z: number}} start @param {number} step @returns {{x: number, z: number}[]}
 */
export function courseLine(task, start, step) {
  // The aircraft stands 2.6 km off the field, so the course it flies is start -> every turn -> home.
  // Anchoring the first leg on `task.marks[0]` instead put the walked line through the airfield, which
  // is where the finish is: the probe then logged a glider reaching Home before it had left the start.
  const points = [start, ...task.marks.slice(1)];
  const line = [{ x: points[0].x, z: points[0].z }];
  for (let m = 1; m < points.length; m += 1) {
    const a = points[m - 1];
    const b = points[m];
    const legs = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.z - a.z) / step));
    for (let k = 1; k <= legs; k += 1) {
      const f = k / legs;
      line.push({ x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f });
    }
  }
  return line;
}
