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
import { GLIDER, MAX_BANK, Glider, bestGlide, circling, cruise, netClimb, sink, stallSpeed, trimSpeed } from '../src/glider.js';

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


// --- a turn, flown: the speed holds, the path holds, and the height pays -----------------------
//
// The report was "when the plane tilts, the sky tilts with it". The frame provably does not roll --
// `tests/framing.test.mjs` and a fan of far points projected through the renderer both put it at
// 0.000 degrees at every bank -- so what the player was watching was the *flight path* swinging,
// which the chase camera follows because it has to. Holding the aileron to its stop with the
// elevator neutral used to swing it from -2.9 to -13.2 to +7.5 degrees inside twelve seconds and
// never settle: 282 px of horizon up and down a 900 px frame. The cause was a stick that trimmed an
// angle of attack, so a bank could only be flown sqrt(1/cos(bank)) faster than trimmed -- 140 km/h
// against a 103 km/h trim at the stop -- and the difference had to be bought with a dive.
//
// Three promises, then, all of them about a turn flown in still air from 900 m with the stick
// neutral, which is what "hold the arrow key" means:
//
//   * the card's promise, that a stick position is a speed, holds *in the turn* as well as straight
//     out, so the wing makes the load the bank asks at the speed the stick was set for;
//   * the flight path settles, because a steady turn is a steady state and not a strobe;
//   * what the turn does cost is height, and it is charged at the polar's rate.
const G = 9.80665;
const SIM_DT = 1 / 60;   // the game's own step, so this flies the model a player flies
/** Still air: the drag polar is then the only account total energy can be spent from. */
const STILL = { updraft: () => 0, wind: () => ({ x: 0, z: 0, speed: 0 }) };

/**
 * One ship, one stick, one second at a time.
 *
 * @param {number} seconds @param {{aileron: number, elevator: number}} stick
 * @param {number} [overspeed] a true-airspeed kick, for the phugoid
 */
function fly(seconds, stick, overspeed = 1) {
  const g = new Glider(0, 0, 900, 0, GLIDER.vTrim * overspeed, 40);
  /** @type {Array<{bank: number, gamma: number, v: number, ias: number, n: number, E: number}>} */
  const rows = [];
  for (let t = 0; t < seconds; t += 1) {
    for (let k = 0; k < 1 / SIM_DT; k += 1) g.step(stick, SIM_DT, STILL, 40);
    rows.push({ bank: g.bank, gamma: g.gamma, v: g.v, ias: g.ias, n: g.n,
      E: G * g.alt + 0.5 * g.v * g.v });
  }
  return rows;
}
const deg = (r) => (r * 180) / Math.PI;
const peakToPeak = (a) => Math.max(...a) - Math.min(...a);
/** Settled means the last third: a state the ship stays in, not one it is passing through. */
const settled = (rows) => rows.slice(Math.floor(rows.length * 2 / 3));

const turn = fly(180, { aileron: 1, elevator: 0 });
assert.ok(Math.abs(turn[turn.length - 1].bank - MAX_BANK) < 1e-9,
  'holding the aileron has to reach the bank the controls stop at');
// Settled: after the roll has run to its stop. The swing left here is the phugoid, which belongs to
// the airframe and is tested below; what used to be different in kind was that it was excited by the
// roll alone and ran to -13.2 to +7.5 degrees.
const inTurn = turn.filter((_, i) => i >= 3);
const swing = peakToPeak(inTurn.map((r) => deg(r.gamma)));
assert.ok(swing <= 6,
  `a turn flown at the bank stop holds its flight path inside ${swing.toFixed(1)} degrees, and the`
  + ' horizon rides the flight path wherever it goes');
const loadWant = 1 / Math.cos(MAX_BANK);
assert.ok(Math.max(...inTurn.map((r) => Math.abs(r.n - loadWant))) / loadWant <= 0.1,
  `at the bank stop the wing should make ${loadWant.toFixed(2)} g at the trim speed; it made`
  + ` ${Math.min(...inTurn.map((r) => r.n)).toFixed(2)}-${Math.max(...inTurn.map((r) => r.n)).toFixed(2)} g`);
const drift = Math.max(...turn.map((r) => Math.abs(kmh(r.ias) - kmh(trimSpeed(0)))));
assert.ok(drift <= 9,
  `centre stick is promised to hold ${kmh(trimSpeed(0))} km/h; through the turn it wandered`
  + ` ${drift.toFixed(0)} km/h, and a speed that leaves the trim is a path that has left the frame`);
for (let i = 1; i < turn.length; i += 1) {
  assert.ok(turn[i].E < turn[i - 1].E,
    `still air, second ${i}: total energy rose by ${(turn[i].E - turn[i - 1].E).toFixed(2)} J/kg`
    + ' -- the polar is the only thing allowed to spend it');
}
// And the bill the turn does have to pay is the polar's own, not a term invented for the camera:
// the mean height lost over the last minute of the turn is the sink the drag polar quotes for this
// speed and this load factor.
const last = turn.slice(-60);
const meanSink = last.reduce((sum, r) => sum - r.v * Math.sin(r.gamma), 0) / last.length;
const meanV = last.reduce((sum, r) => sum + r.ias, 0) / last.length;
const wantSink = sink(meanV, loadWant);
assert.ok(Math.abs(meanSink - wantSink) / wantSink <= 0.25,
  `the stop sinks ${meanSink.toFixed(2)} m/s where the polar quotes ${wantSink.toFixed(2)} m/s at`
  + ` ${kmh(meanV)} km/h and ${loadWant.toFixed(2)} g: either the turn is free or it is taxed twice`);
const levelSink = sink(GLIDER.vTrim, 1);
assert.ok(meanSink > levelSink * 1.6,
  `a turn at ${meanSink.toFixed(2)} m/s has to cost far more than the ${levelSink.toFixed(2)} m/s`
  + ' of straight and level, or there is no reason ever to fly straight');

// The fix must not be an autopilot. A real phugoid is the airframe's own, weakly damped, and it is
// still there: an overspeed with the stick released still exchanges speed for height twice over and
// comes down towards the trim rather than away from it.
const phugoid = fly(180, { aileron: 0, elevator: 0 }, 1.15);
const gam = phugoid.map((r) => deg(r.gamma));
assert.ok(Math.min(...gam) < -1 && Math.max(...gam) > 1,
  `a 15% overspeed should still start a phugoid; the path only moved ${Math.min(...gam).toFixed(2)}`
  + ` to ${Math.max(...gam).toFixed(2)} degrees`);
const half = Math.floor(phugoid.length / 2);
assert.ok(peakToPeak(gam.slice(half)) < peakToPeak(gam.slice(0, half)),
  `the phugoid damps: ${peakToPeak(gam.slice(0, half)).toFixed(1)} degrees of swing in the first`
  + ` half, ${peakToPeak(gam.slice(half)).toFixed(1)} in the second`);
for (let i = 1; i < phugoid.length; i += 1) {
  assert.ok(phugoid[i].E < phugoid[i - 1].E, `the phugoid may not invent energy at second ${i}`);
}

console.log(`flight: trim ${kmh(trimSpeed(1))}-${kmh(trimSpeed(-1))} km/h, glide ${glide.ld.toFixed(1)} at`
  + ` ${kmh(glide.v)} km/h, MacCready ${kmh(slow.v)} km/h for a 1.6 m/s climb;`
  + ` the bank stop holds ${kmh(trimSpeed(0))} km/h at ${loadWant.toFixed(2)} g and sinks`
  + ` ${meanSink.toFixed(2)} m/s, ${levelSink.toFixed(2)} m/s straight out`);
