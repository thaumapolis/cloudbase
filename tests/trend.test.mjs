/*
 * The one forward-looking lift signal, and what it is allowed to claim.
 *
 * The instrument card tells a player to bank the way a weak reading is creeping up. That is a
 * statement about information, so it is testable as information: does a rising reading actually get
 * called rising, does a difference too small to be anything but the column's own breathing get left
 * alone, and does the cue know which wing was down -- the piece the variometer itself does not
 * carry, and the piece that turns "it's going up" into "go that way".
 *
 * The last block is the one that protects the shared numbers. `tools/pilot.mjs` flies this law at
 * 4 Hz from stringified source and cannot import the class; the app flies it at 60 Hz. Both are
 * given the same physical ramp here, and the verdicts have to agree, because the tactic the card
 * teaches is the one that brings days 1 and 2 home.
 */
import assert from 'node:assert/strict';
import { TAPE_MIN_SPAN, TREND, Trace, Trend } from '../src/trend.js';

const SIM_DT = 1 / 60;

/** Feed `seconds` of a linear ramp from `from` to `to` at `dt`, holding `bank` the whole time. */
/**
 * @param {Trend} trend @param {number} from @param {number} to @param {number} seconds
 * @param {number} dt @param {number} [bank] @returns {void}
 */
function ramp(trend, from, to, seconds, dt, bank = 0) {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i += 1) {
    const f = i / (steps - 1);
    trend.sample(from + (to - from) * f, bank);
  }
}

// --- it calls a rising reading rising, and it does not need lift to do it ----------------------
// The edge of a column is not climb yet. The air under an inflow is still sinking; what changes
// first is how little it sinks. A cue that only fires above zero would teach the tactic one window
// too late to be the tactic, so this is the load-bearing case.
const edge = new Trend(SIM_DT);
ramp(edge, -1.2, -0.4, 24, SIM_DT);
assert.ok(edge.improving,
  `sink easing from -1.2 to -0.4 m/s over 24 s read a delta of ${edge.delta.toFixed(3)} and said nothing`);
assert.ok(edge.mean < 0,
  `the ramp above should still average sink -- it averaged ${edge.mean.toFixed(2)}, so this test has`
  + ' stopped describing the edge of a column and started describing a core');

// A falling reading is the same news read the other way, and it is not a direction to fly.
const worse = new Trend(SIM_DT);
ramp(worse, -0.2, -1.0, 24, SIM_DT);
assert.ok(worse.worsening && !worse.improving,
  `a reading falling to -1.0 reported delta ${worse.delta.toFixed(3)}: it must not offer a heading`);
assert.equal(worse.side, 0,
  'a worsening reading pointed a way, so the panel would send the player off chasing the air leaving');

// --- which wing was down ----------------------------------------------------------------------
// Three headings the same improvement can arrive on, and the card's sentence depends on which.
for (const [bank, expected, name] of [
  [18, 1, 'right wing down'], [-18, -1, 'left wing down'], [0, 0, 'wings level'],
]) {
  const t = new Trend(SIM_DT);
  ramp(t, -1.0, -0.3, 18, SIM_DT, bank);
  assert.ok(t.improving, `${name}: the ramp was not called improving, so the side check is vacuous`);
  assert.equal(t.side, expected,
    `improving with the ${name} (${bank} degrees) reported side ${t.side}`);
}
// And the bank has to be a turn, not a wobble: `bankMin` is the line between "I was turning that
// way" and "the wing moved", and a cue that pointed on 2 degrees would point at everything.
const wobble = new Trend(SIM_DT);
ramp(wobble, -1.0, -0.3, 18, SIM_DT, TREND.bankMin / 2);
assert.equal(wobble.side, 0,
  `${(TREND.bankMin / 2).toFixed(1)} degrees of bank was called a turn toward the lift`);

// --- the deadband is the column's own breathing -----------------------------------------------
// Every window in the day's field breathes: `sky.js`'s parcels rise and stall on their own clock.
// A cue that reports a trend on a 0.015 m/s difference would be alight continuously, and a signal
// alight continuously carries no information at all.
const quiet = new Trend(SIM_DT);
for (let i = 0; i < 60 * 60; i += 1) quiet.sample(-0.8 + (i % 2 === 0 ? 0.015 : -0.015), 0);
assert.ok(!quiet.improving && !quiet.worsening,
  `a reading held at -0.8 plus or minus 0.015 m/s for a minute reported delta ${quiet.delta.toFixed(4)}`
  + ` against a ${TREND.deadband} deadband`);

// --- the window is seconds, and both callers mean the same seconds ----------------------------
// The app samples every physics step; the pilot samples four times a second, from stringified
// source that can call nothing. The shared thing is `TREND`, so the two verdicts must agree.
assert.equal(new Trend(SIM_DT).samples, Math.round(TREND.window / SIM_DT),
  'the app window is not the shared number of seconds');
assert.equal(new Trend(0.25).samples, Math.round(TREND.window / 0.25),
  'the pilot window is not the shared number of seconds');
const fast = new Trend(SIM_DT);
const slow = new Trend(0.25);
ramp(fast, -1.0, -0.5, 30, SIM_DT);
ramp(slow, -1.0, -0.5, 30, 0.25);
assert.equal(fast.improving, slow.improving,
  `the same 30 s ramp read ${fast.improving} at 60 Hz and ${slow.improving} at 4 Hz`);
assert.ok(Math.abs(fast.delta - slow.delta) < 0.01,
  `the same 30 s ramp measured ${fast.delta.toFixed(3)} at 60 Hz against ${slow.delta.toFixed(3)}`
  + ' at 4 Hz, so the two callers are not comparing the same windows');

// --- the tape's own scale -------------------------------------------------------------------
// Measured on the day it ships into: at the state the card's tactic is for, a whole minute of
// variometer spans a tenth of a m/s, so the strip has to be drawn between its own extremes or
// there is nothing on it. Two ways that could turn into a lie, and both are refused here: a
// minute of nothing drawn as a cliff, and a peak that has already slid off the left edge holding
// the scale open so that everything after it looks flat.
const still = new Trace(60, 0.25);
for (let i = 0; i < 240; i += 1) still.push(-0.5);
for (let i = 0; i < 120; i += 1) still.fit(0.25);
assert.ok(still.hi - still.lo >= TAPE_MIN_SPAN - 1e-9,
  `a minute held at -0.5 m/s drew a span of ${(still.hi - still.lo).toFixed(3)}: a flat minute has`
  + ' to look flat, or every cue on it is shouting');
assert.ok(still.hi - still.lo <= TAPE_MIN_SPAN * 2,
  `a minute held at -0.5 m/s drew a span of ${(still.hi - still.lo).toFixed(3)}, so the floor is`
  + ' not the floor and a tenth of a m/s is still invisible');
assert.ok(still.lo <= -0.5 && still.hi >= -0.5, 'the tape does not contain the readings it holds');
// One new extreme is drawn with on the call that sees it; waiting twenty seconds to show the
// strongest reading of the minute would be the instrument disagreeing with the number above it.
still.push(1.2);
still.fit(0.25);
assert.ok(still.hi >= 1.2,
  `a +1.2 m/s reading is not yet inside the drawn span, which tops out at ${still.hi.toFixed(2)}`);
// Then a minute of quiet, long enough for the peak to leave the tape entirely. It lets go -- but
// over the tape's own length, not in one frame, or the trace would visibly snap.
for (let i = 0; i < 240; i += 1) { still.push(-0.5); still.fit(0.25); }
assert.ok(still.hi - still.lo > 0.5,
  `the peak left the tape and the span collapsed to ${(still.hi - still.lo).toFixed(2)} at once:`
  + ' the trace rescales under the player\'s eye');
for (let i = 0; i < 400; i += 1) still.fit(0.25);
assert.ok(still.hi - still.lo < 0.3,
  `two minutes later the tape is still drawn ${(still.hi - still.lo).toFixed(2)} m/s tall for a`
  + ' minute of readings that differ by nothing');

// --- the tape --------------------------------------------------------------------------------
// The panel paints the last minute, newest at the right edge, and a tape that wrapped one sample
// out of place would draw the aircraft's history backwards.
const tape = new Trace(3, 1);
assert.equal(tape.count, 0, 'a fresh tape claims to hold samples');
for (const w of [1, 2, 3, 4, 5]) tape.push(w);
assert.equal(tape.count, 3, `a 3-sample tape filled to ${tape.count} instead of overflowing`);
assert.deepEqual([tape.ago(0), tape.ago(1), tape.ago(2)], [5, 4, 3],
  'the newest three readings came out oldest first');
tape.reset();
assert.equal(tape.count, 0, 'reset left the tape claiming history');

console.log(`trend: a ${TREND.window} s window calls an easing column-edge rising at both 60 Hz and 4 Hz,`
  + ' and names the wing it happened under');
