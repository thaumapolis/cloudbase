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
 * in hand, and the height on offer comes from the columns between here and there. Measured on this
 * air at peak heat (see the note on `taskIsFlyable` in `tests/task.test.mjs`): the median core
 * reads +2.3 m/s on the variometer and the air along the legs averages +0.13 m/s, so the MacCready
 * solution in `glider.js#cruise` predicts 57 km/h over the ground at a forecast core of +2.0 m/s
 * in 2 m/s of headwind, and 82 km/h in the day's best cores. Forty minutes of afternoon
 * (`sky.js#AFTERNOON_SECONDS`) therefore buys about 22 km at forecast pace and 37 km in strong
 * air, which is what the three days below are sized against.
 *
 * The courses themselves are what the setter produces on those sites -- 8.2 out and 8.2 back, then
 * 10.5 + 9.5 + 8.2, then 10.5 + 12.4 + 11.6 + 8.2 km -- and all three have been flown by the pilot in
 * `tools/pilot.mjs`, on the panel alone and over the whole afternoon, with no knowledge of where the
 * lift is.  Day 1 closes in 16.6 min with 334 m over the field; day 2 closes in 28.1 min with 332 m,
 * which is the pace and no mistakes; day 3 does not close -- it takes all three turns, flies 38.5 km
 * of its 42.6, and is put down softly 4.1 km short of home at 24.3 min, which is why the score is the
 * distance completed rather than a tick in a box.
 *
 * Those reaches are set against a cliff rather than against a taste, and the cliff is sharp.  Day 1
 * was set at 11 km reach and was not closeable at all: the same pilot landed out at 20.7 min with
 * 5.9 km to go, having found nothing above +1.7 m/s while the day's +3.3 m/s cores stood 4-10 km off
 * the line.  The afternoon clock took the last of the margin -- heat is 0.94 of peak at the launch and
 * 0.62 by the end of such a flight -- but the day was already only crawling when the heat was held at
 * peak, so the clock says when the margin went, not why it was so thin.  The columns are why: 22-27
 * of the 88 stand at any minute, about 6 km apart, which leaves a straight leg reading +0.1 to
 * +0.5 m/s and makes any hop much past 10 km a bet on one cloud working at the hour you arrive.  9 km
 * is still a task and not a stroll, and 11 km is still a day and not a lost cause: at 8 km reach the
 * same pilot closes day 1 in 6.6 min without ever asking more than +0.2 m/s of the sky, and at 12 km
 * reach it lands out on day 2 four and a half kilometres short of its first turnpoint.
 */
const DAYS = [
  { hops: 1, reach: 9000, name: 'Out and back' },
  { hops: 2, reach: 11000, name: 'Across the valley' },
  { hops: 3, reach: 13000, name: 'The long triangle' },
];

/** Successive turnpoints have to be seen from the start in different directions, or the triangle is a spike. */
const SPREAD = 0.7;   // radians, about 40 degrees

/** A hop shorter than this share of the day's reach is a stroll, not a turnpoint. */
const MIN_HOP = 0.45;

/**
 * The shortest way home worth setting.
 *
 * This used to be `MIN_HOP` again, on the theory that the finish leg should not be a stroll either.
 * It is the wrong rule, and it cost every two-turnpoint day in the game: the second turn then has
 * to sit 8.6-19 km from both the first turn and the field, which on this map -- where the sites are
 * laid along one ridge foot -- leaves no site that is also more than 40 degrees away in bearing
 * from the first turn. Measured: 276 candidate second turns, 260 of them thrown out for their
 * distance from home alone. A goal leg is a finish, not a hop, and the field is allowed to be close.
 */
const FINISH = 4000;   // m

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
 * Set the day's task: the longest course of its turnpoints that the lift along the way can carry,
 * and that closes back on the field.
 *
 * `sources` is the day's own list of heat sources, and they are not arbitrary: `Sky` lays them on
 * the best insolation it can find over the terrain, strongest first, at least 1.7 km apart. Put the
 * turnpoints on those and every hop of the task is a hop between places where the model has already
 * decided the air gets moving -- which is what a task setter does in the real sport, choosing the
 * town, the ridge end and the reservoir because that is where the lift is known to be.
 *
 * What happened until now was a greedy walk: take the strongest site in the ring, then the strongest
 * site from there, and so on. It was wrong twice over, and the day found out before the game did.
 * The insolation of the 88 sites spans 0.82 to 0.88, so "strongest" ranked next to nothing and the
 * walk took whichever site the survey listed first -- the same failure as a normaliser gain that
 * saturates its input. And the walk committed to its first turn without asking whether it could get
 * home from there, so on day 2 it marched 12 km west, then found no site that could both continue
 * and finish, and quietly shipped a two-leg task under a card that said three. A day is only valid
 * as a whole, so setting one is a search.
 *
 * See `longestCourse`. If the sky offers no course with the day's turnpoints -- which is what a real
 * setter calls a day that will not support the task -- the day is set one turnpoint shorter, and
 * shorter again rather than sent out unfinished.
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
  /** @type {HeatSite[]} */
  let turns = [];
  for (let hops = d.hops; hops >= 1 && turns.length === 0; hops -= 1) {
    turns = longestCourse(sources, start, home, hops, d.reach);
  }
  const marks = [start];
  for (const t of turns) {
    marks.push({
      x: t.x, z: t.z, kind: 'turn',
      label: `The ${compass(t.x, t.z)} ${feature(height, t.x, t.z)}`,
    });
  }
  marks.push(home);
  return { ...d, hops: turns.length, day, marks, index: 1, legs: marks.length - 1, done: false };
}

/**
 * The longest closed course of `hops` turnpoints, as the sites to fly them, in order.
 *
 * Three things make a course a course rather than a wish: every leg has to be `crossable` -- lift
 * along the way, not merely at both ends -- every hop has to be long enough to be worth stopping
 * for, and the day has to close, with a finish leg that is also crossable. That last one is new:
 * the walk used to spend the last turnpoint on its distance from the field and never ask whether
 * the air between them could carry the glider home.
 *
 * The objective is the distance, because the distance is the score: given two courses whose legs
 * all work, the longer one is the better day. The search is exhaustive at three turns or fewer --
 * about 88 sites, about 140 distinct leg tests once the memo is warm, about 4 ms at launch -- and
 * bounded by what a partial course could reach even at full stretch on every leg still to fly.
 * Ties go to the course found first, and `sources` is in survey order, so the day is the same day
 * every time the page runs.
 *
 * @param {HeatSite[]} sources @param {Mark} start @param {Mark} home
 * @param {number} hops @param {number} reach
 * @returns {HeatSite[]} empty when the sky holds no closed course of that many turns
 */
function longestCourse(sources, start, home, hops, reach) {
  /** @type {HeatSite[]} */
  const turns = [];
  /** @type {HeatSite[]} */
  let best = [];
  let bestTotal = -1;
  // The leg test is the expensive part, and the moment the search backs up it asks the same question
  // again. Memoised on the two marks themselves, which are stable objects for the whole call.
  /** @type {Map<object, Map<object, boolean>>} */
  const legs = new Map();
  /** @param {{x: number, z: number}} a @param {{x: number, z: number}} b @returns {boolean} */
  const legWorks = (a, b) => {
    let asked = legs.get(a);
    if (asked === undefined) { asked = new Map(); legs.set(a, asked); }
    const known = asked.get(b);
    if (known !== undefined) return known;
    const ok = crossable(a, b, sources);
    asked.set(b, ok);
    return ok;
  };
  /** @param {HeatSite} s @returns {boolean} */
  const apart = (s) => {
    const here = Math.atan2(s.z - start.z, s.x - start.x);
    for (const m of turns) {
      const there = Math.atan2(m.z - start.z, m.x - start.x);
      const gap = Math.abs(((here - there + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      if (gap < SPREAD) return false;
    }
    return true;
  };
  /** @param {{x: number, z: number}} from @param {number} remaining @param {number} flown */
  const walk = (from, remaining, flown) => {
    // Even full stretch on every remaining hop and the finish cannot buy back to the leader.
    if (flown + (remaining + 1) * reach <= bestTotal) return;
    if (remaining === 0) {
      const back = hypot2(home.x - from.x, home.z - from.z);
      if (back < FINISH || back > reach || !legWorks(from, home)) return;
      if (flown + back > bestTotal) { bestTotal = flown + back; best = [...turns]; }
      return;
    }
    for (const s of sources) {
      const leg = hypot2(s.x - from.x, s.z - from.z);
      if (leg < reach * MIN_HOP || leg > reach) continue;
      if (turns.length > 0 && !apart(s)) continue;
      if (!legWorks(from, s)) continue;
      turns.push(s);
      walk(s, remaining - 1, flown + leg);
      turns.pop();
    }
  };
  walk(start, hops, 0);
  return best;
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
