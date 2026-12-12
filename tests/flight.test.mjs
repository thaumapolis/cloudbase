/*
 * The polar, the trim, and the numbers the game tells the player.
 *
 * Two kinds of promise live here. One is physics: a sailplane's sink curve has a minimum, a best
 * glide speed above it, and a steep turn costs height at any speed. The other is that the card the
 * player reads and the model that flies are the same machine -- "back stick for 78 km/h" is a
 * claim about `trimSpeed`, and when one of them moves the app is lying about its own controls.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GLIDER, bestGlide, circling, cruise, netClimb, sink, stallSpeed, trimSpeed } from '../src/glider.js';

const kmh = (v) => Math.round(v * 3.6);

// --- the elevator selects a speed, and the card says which ones ------------------------------
let previous = Infinity;
for (const e of [-1, -0.6, -0.3, 0, 0.3, 0.6, 1]) {
  const v = trimSpeed(e);
  assert.ok(v < previous, `elevator ${e} trims to ${v.toFixed(1)} m/s, not slower than the`
    + ' previous position: forward stick has to make the ship go faster');
  previous = v;
}
assert.equal(kmh(trimSpeed(0)), Math.round(GLIDER.vTrim * 3.6), 'centre stick trims to the reference speed');

const card = readFileSync(new URL('../src/page.html', import.meta.url), 'utf8').replace(/\s+/g, ' ');
const trim = card.match(/back stick for (\d+) km\/h, forward for (\d+)/);
assert.ok(trim, 'the controls card promises a speed for each end of the stick');
// The card quotes round numbers, because nobody trims to within 2 km/h; what it may not do is
// quote a speed the ship does not have. Two or three is a rounding, ten is a different aircraft.
const within = (claimed, v) => Math.abs(Number(claimed) - kmh(v)) <= 3;
assert.ok(within(trim[1], trimSpeed(1)),
  `the card says back stick is ${trim[1]} km/h; the polar trims to ${kmh(trimSpeed(1))}`);
assert.ok(within(trim[2], trimSpeed(-1)),
  `the card says forward stick is ${trim[2]} km/h; the polar trims to ${kmh(trimSpeed(-1))}`);

// --- the shape of the sink curve -------------------------------------------------------------
let minSinkV = 0;
let minSink = Infinity;
for (let v = 15; v <= 45; v += 0.05) {
  const w = sink(v, 1);
  if (w < minSink) { minSink = w; minSinkV = v; }
}
const glide = bestGlide();
assert.ok(minSink < glide.v / 0 + minSink, 'sink is finite');
assert.ok(glide.v > minSinkV,
  `best glide (${glide.v.toFixed(1)} m/s) has to be faster than minimum sink (${minSinkV.toFixed(1)} m/s)`);
assert.ok(glide.ld > 28 && glide.ld < 48,
  `a best glide of ${glide.ld.toFixed(1)} is not a Standard Class sailplane's`);
assert.ok(sink(minSinkV - 4, 1) > minSink && sink(minSinkV + 4, 1) > minSink,
  'the sink curve has a minimum, not a cliff');
// Banked flight is what a thermal costs you.
assert.ok(sink(minSinkV, circling().n) > sink(minSinkV, 1) * 1.5,
  'a 49 degree bank must cost far more than half as much again');
assert.ok(circling().sink > minSink * 1.4,
  `circling at ${circling().v.toFixed(1)} m/s sinks ${circling().sink.toFixed(2)} m/s:`
  + ' steep turns have to be expensive or the trade in the game is not real');
// The comment on netClimb quotes +2.0 on the needle as about 1.0 m/s on the altimeter.
assert.ok(Math.abs(netClimb(2.0) - 1.0) < 0.2,
  `+2.0 reads as ${netClimb(2.0).toFixed(2)} m/s of height kept, not about 1`);
assert.ok(netClimb(circling().sink) <= 0, 'a reading at the circling sink rate gains nothing');

// --- stall speed: heavier and higher both need more airspeed ---------------------------------
assert.ok(stallSpeed(0, 1) < stallSpeed(0, 2), 'load factor has to raise the stall');
assert.ok(stallSpeed(0, 1) < stallSpeed(1250, 1), 'thinner air has to raise the stall');
assert.ok(Math.abs(stallSpeed(0, 1) - GLIDER.stall) < 1e-9, 'the reference stall is the quoted one');

// --- MacCready: what the speed-to-fly gauge is answering --------------------------------------
const SINK = 0.22;   // the sinking air between the columns, which the game charges the leg with
assert.ok(cruise(SINK, 0, 0.6).v < cruise(SINK, 0, 2.4).v,
  'a stronger sky has to make you fly faster, or the gauge is decoration');
assert.ok(cruise(SINK, 8, 1.6).v > cruise(SINK, 0, 1.6).v,
  'a headwind has to make you fly faster');
assert.ok(cruise(SINK, -8, 1.6).v < cruise(SINK, 0, 1.6).v,
  'a tailwind has to let you slow down');
const flat = cruise(SINK, 0, 0);
assert.ok(Math.abs(flat.v - glide.v) < 0.5,
  `with nothing rising the answer is best glide: gauge says ${flat.v.toFixed(1)}, polar says`
  + ` ${glide.v.toFixed(1)}`);
// The point of the number: the height per metre of ground it buys.
const slow = cruise(SINK, 0, 1.6);
const faster = { v: slow.v + 10, perMetre: sink(slow.v + 10, 1) / (slow.v + 10) };
assert.ok(faster.perMetre > slow.perMetre,
  'speed costs height -- if it did not, there would be no game');
assert.ok(slow.v * 3.6 > 70 && slow.v * 3.6 < GLIDER.vne * 3.6,
  'the speed-to-fly has to be a speed the ship can hold');

console.log(`flight: trim ${kmh(trimSpeed(1))}-${kmh(trimSpeed(-1))} km/h, glide ${glide.ld.toFixed(1)} at`
  + ` ${kmh(glide.v)} km/h, MacCready ${kmh(slow.v)} km/h for a 1.6 m/s climb`);
