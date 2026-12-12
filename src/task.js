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
import { FIELD } from './terrain.js';
import { hypot2 } from './util.js';

/** Turnpoint radius: a cylinder 2 km across, generous enough that you do not have to thread it. */
export const MARK_RADIUS = 2000;

/** The days. Each is a seed, a wind, and a task long enough to be a decision. */
export function taskOfDay(day) {
  const t = [
    {
      name: 'The ridge, out and back',
      marks: [
        { x: FIELD.x, z: FIELD.z, label: 'Launch', kind: 'start' },
        { x: -1000, z: -6000, label: 'The ridge end', kind: 'turn' },
        { x: FIELD.x, z: FIELD.z, label: 'Home', kind: 'goal' },
      ],
    },
    {
      name: 'Across the valley',
      marks: [
        { x: FIELD.x, z: FIELD.z, label: 'Launch', kind: 'start' },
        { x: 6000, z: -16800, label: 'The far hills', kind: 'turn' },
        { x: -11000, z: 3000, label: 'The church', kind: 'turn' },
        { x: FIELD.x, z: FIELD.z, label: 'Home', kind: 'goal' },
      ],
    },
    {
      name: 'The long triangle',
      marks: [
        { x: FIELD.x, z: FIELD.z, label: 'Launch', kind: 'start' },
        { x: -13000, z: -11000, label: 'West ridge', kind: 'turn' },
        { x: 9000, z: -17000, label: 'North hills', kind: 'turn' },
        { x: 12000, z: 6000, label: 'East field', kind: 'turn' },
        { x: FIELD.x, z: FIELD.z, label: 'Home', kind: 'goal' },
      ],
    },
  ][day % 3];
  return { ...t, day, index: 1, legs: t.marks.length - 1, done: false };
}

export function activeMark(task) {
  return task.marks[Math.min(task.index, task.marks.length - 1)];
}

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
export function advance(task, x, z) {
  if (task.done) return null;
  const mark = activeMark(task);
  if (distanceTo(x, z, mark) > MARK_RADIUS) return null;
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
export function heightNeeded(glider, mark, markGroundAlt, crs) {
  const d = distanceTo(glider.x, glider.z, mark);
  return d * crs.perMetre - (glider.alt - markGroundAlt);
}

/** Distance already completed along the task, for the score. */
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
