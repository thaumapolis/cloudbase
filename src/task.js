/*
 * task.js -- where you have to go, and what it is worth.
 *
 * A cross-country task in gliding is a list of turnpoints you must reach and then a landing
 * airfield, and the only score that matters is the distance you completed and the time it took.
 * That scoring is what makes the physics a game: the polar says a given glide costs a given
 * height, the sky says how much height is on offer, and the task is the thing that forces you to
 * choose between them before the light goes.
 *
 * Nothing here decides how the glider flies. It measures progress and it does the arithmetic the
 * "height needed" readout is built from, which is the same arithmetic the pilot is doing.
 */
import { FIELD, heightAt } from './terrain.js';
import { hypot2 } from './util.js';

/** Turnpoint radius: a cylinder 2 km across, generous enough that you do not have to thread it. */
export const MARK_RADIUS = 2000;

/**
 * A heat site as `task.js` uses it: a place, and how hard the ground there warms. `Sky.sources`
 * is the array; only these three fields are read here, so this is the whole dependency.
 */
/**
 * @typedef {{x: number, z: number, q: number}} HeatSite
 */

/**
 * What each day is prepared to fly: how many turnpoints, and how far apart they may be.
 *
 * The limit is not a taste for distance, it is the sky's. A hop has to be crossable on the height
 * in hand, and the height on offer comes from the columns between here and there, so the reach is
 * set against where the afternoon actually puts usable lift -- a median of 2-3 km between connected
 * columns near the field, and nothing at all beyond the sites the sun found.
 */
const DAYS = [
  { hops: 1, reach: 15000, name: 'Out and back' },
  { hops: 2, reach: 19000, name: 'Across the valley' },
  { hops: 3, reach: 21000, name: 'The long triangle' },
];

/** Successive turnpoints have to be seen from the start in different directions, or the triangle is a spike. */
const SPREAD = 0.7;   // radians, about 40 degrees

/** The compass word a mark is given, with -z as north because that is the way the aircraft's heading 0 points. */
/** @param {number} x @param {number} z @returns {string} */
function compass(x, z) {
  const north = FIELD.z - z;
  const east = x - FIELD.x;
  const deg = (Math.atan2(east, north) * 180) / Math.PI;
  return ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west']
    [Math.round(((deg + 360) % 360) / 45) % 8];
}

/**
 * What a turnpoint is called, from the ground it stands on.
 *
 * The names used to be typed with the coordinates -- "The church", for a place with no church in
 * the world the renderer draws -- which was a small lie in the one sentence the panel is always
 * telling you. Now the word comes off the heightmap the physics flies over, so the panel can only
 * call a place moor if the ground there is high enough to be one.
 */
/**
 * @param {Heightmap} height @param {number} x @param {number} z @returns {string}
 */
function feature(height, x, z) {
  const y = heightAt(height, x, z);
  if (y > 300) return 'moor';
  if (y > 170) return 'high ground';
  if (y > 60) return 'fields';
  return 'meadows';
}

/**
 * Can this leg be flown? A hop is not just a distance, it is a distance with lift along it.
 *
 * Sampled every kilometre: most of the way has to be within a short glide of a heat site -- 2.5 km,
 * which is under a minute of air -- and no part of it may be further than 6 km from one, because 6 km
 * at this polar is about 150 m of the 900 you started with and a gap of that size is only worth
 * flying if you already know the next column is working.
 */
/**
 * @param {{x: number, z: number}} a @param {{x: number, z: number}} b
 * @param {HeatSite[]} sources
 * @returns {boolean}
 */
function crossable(a, b, sources) {
  const leg = hypot2(a.x - b.x, a.z - b.z);
  const n = Math.max(1, Math.round(leg / 1000));
  let near = 0;
  for (let k = 0; k <= n; k += 1) {
    const px = a.x + (b.x - a.x) * k / n, pz = a.z + (b.z - a.z) * k / n;
    let d = Infinity;
    for (const s of sources) {
      const e = hypot2(px - s.x, pz - s.z);
      if (e < d) d = e;
    }
    if (d > 6000) return false;
    if (d <= 2500) near += 1;
  }
  return near / (n + 1) >= 0.6;
}

/**
 * Set the day's task on the sites the afternoon is working.
 *
 * `sources` is the day's own list of heat sources, and they are not arbitrary: `Sky` lays them on
 * the best insolation it can find over the terrain, strongest first, at least 1.7 km apart. Put the
 * turnpoints on those and every hop of the task is a hop between places where the model has already
 * decided the air gets moving -- which is what a task setter does in the real sport, choosing the
 * town, the ridge end and the reservoir because that is where the lift is known to be.
 *
 * The choice inside the ring is the strongest site in it, so the day is not merely flyable but has a
 * best line; the ring is 45-100% of the day's reach so a hop is never a stroll; and the spread rule
 * is what makes the third day a triangle rather than three marks in a row.
 */
/**
 * @param {number} day @param {HeatSite[]} sources @param {Heightmap} height @returns {Task}
 */
export function taskOfDay(day, sources, height) {
  const d = DAYS[day % DAYS.length];
  /** @type {Mark} */
  const start = { x: FIELD.x, z: FIELD.z, label: 'Launch', kind: 'start' };
  /** @type {Mark} */
  const home = { x: FIELD.x, z: FIELD.z, label: 'Home', kind: 'goal' };
  /** @type {Mark[]} */
  const marks = [start];
  /** @type {{x: number, z: number}} */
  let from = start;
  for (let h = 0; h < d.hops; h += 1) {
    const last = h === d.hops - 1;
    let best = null;
    let bestScore = -1;
    for (const s of sources) {
      const leg = hypot2(s.x - from.x, s.z - from.z);
      if (leg < d.reach * 0.45 || leg > d.reach) continue;
      // The day has to end somewhere it can reach: the last turnpoint is chosen with the way home
      // already paid for, so nobody is sent out on a leg that only works if the sky overdelivers.
      // The last turnpoint is chosen with the way home already paid for -- and still worth flying:
      // a task that ends with a three kilometre glide home is a task that ran out of ideas.
      if (last) {
        const back = hypot2(home.x - s.x, home.z - s.z);
        if (back > d.reach || back < d.reach * 0.45) continue;
      }
      if (h > 0) {
        const here = Math.atan2(s.z - start.z, s.x - start.x);
        let apart = true;
        for (const m of marks.slice(1)) {
          const there = Math.atan2(m.z - start.z, m.x - start.x);
          const gap = Math.abs(((here - there + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
          if (gap < SPREAD) { apart = false; break; }
        }
        if (!apart) continue;
      }
      if (!crossable(from, s, sources)) continue;
      if (s.q > bestScore) { bestScore = s.q; best = s; }
    }
    if (best === null) break;
    marks.push({
      x: best.x, z: best.z, kind: 'turn',
      label: `The ${compass(best.x, best.z)} ${feature(height, best.x, best.z)}`,
    });
    from = best;
  }
  marks.push(home);
  return { ...d, day, marks, index: 1, legs: marks.length - 1, done: false };
}

/** @param {Task} task @returns {Mark} */
export function activeMark(task) {
  return task.marks[Math.min(task.index, task.marks.length - 1)];
}

/** @param {number} x @param {number} z @param {{x: number, z: number}} mark @returns {number} */
export function distanceTo(x, z, mark) {
  return hypot2(x - mark.x, z - mark.z);
}

/**
 * Advance the task, returning a message when a mark is rounded or the task closes.
 *
 * Progress is measured by crossing the cylinder, which is what a real GPS logger does, and the
 * marks have to be taken in order for the same reason: a task you could take in any order is not
 * a task.
 */
/**
 * @param {Task} task @param {number} x @param {number} z
 * @returns {{kind: string, label: string, next?: string}|null}
 */
export function advance(task, x, z) {
  if (task.done) return null;
  const mark = activeMark(task);
  // `<=` rather than `>`: rounding a cylinder has to be *measured*, and a position that is not a
  // number measures nothing. When an instrument once handed the aircraft a bad target speed the
  // state went NaN, every distance was NaN, `NaN > MARK_RADIUS` was false, and the day scored
  // complete -- all marks, full distance -- inside a single step.
  if (!(distanceTo(x, z, mark) <= MARK_RADIUS)) return null;
  task.index += 1;
  if (task.index >= task.marks.length) {
    task.done = true;
    return { kind: 'goal', label: mark.label };
  }
  return { kind: 'mark', label: mark.label, next: activeMark(task).label };
}

/**
 * Height you still need in order to reach the active mark from here, in metres.
 *
 * This is the glide computer, and it is the readout the whole game turns on: the cost per metre
 * comes out of the MacCready solution for the speed you should be flying, given the climb rate
 * the sky is offering and the headwind on the leg.
 *
 * Positive is the debt: this height will not reach the mark, and the only answer is lift.
 * Negative is the surplus. The formula has always said so; the sentence under it said the
 * opposite, and the panel believed the sentence -- so the opening frame told every player who ever
 * opened this game that they were 561 m short of the first turnpoint while holding 561 m in hand.
 */
/**
 * @param {{x: number, z: number, alt: number}} glider
 * @param {{x: number, z: number}} mark
 * @param {number} markGroundAlt
 * @param {{perMetre: number}} crs the MacCready solution from `glider.js#cruise`
 * @returns {number}
 */
export function heightNeeded(glider, mark, markGroundAlt, crs) {
  const d = distanceTo(glider.x, glider.z, mark);
  return d * crs.perMetre - (glider.alt - markGroundAlt);
}

/** Distance already completed along the task, for the score. */
/** @param {Task} task @param {number} x @param {number} z @returns {number} */
export function completedDistance(task, x, z) {
  let total = 0;
  for (let i = 1; i < Math.min(task.index, task.marks.length); i += 1) {
    total += distanceTo(task.marks[i - 1].x, task.marks[i - 1].z, task.marks[i]);
  }
  if (!task.done && task.index < task.marks.length) {
    const mark = activeMark(task);
    const prev = task.marks[task.index - 1];
    const leg = distanceTo(prev.x, prev.z, mark);
    const there = distanceTo(x, z, mark);
    total += Math.max(0, leg - there);
  }
  return total;
}
