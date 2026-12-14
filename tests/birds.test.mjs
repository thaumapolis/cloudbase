/*
 * The swifts are an instrument, so they are tested as one.
 *
 * The claim the game makes about them is in the instrument card: a knot of birds is rising air you
 * cannot see, and it works where a cloud cannot because the thermal is too weak to condense. That is
 * a statement about information, and it can be measured -- not "are the birds in the air", which a
 * scripted sine wave would also pass, but "is the air the birds are in better than the air nearby,
 * by more than a coincidence". Nothing in `birds.js` is told where the lift is: birds find it by
 * flying into it, keep it by holding a track over the ground, and tell each other where it was. The
 * three assertions below are the three halves of that, and the middle one is the regression the whole
 * design came from -- a bird that steers by heading alone is carried downwind out of the column it is
 * climbing in, which is what the first version did and what this file now refuses to accept. That one
 * is measured against the wind rather than against the column's axis, because the axis moves: a sheared
 * plume leans at 2.35 m of downwind displacement per metre of height, so the core runs away from
 * anything that climbs it. Holding its place is what an animal can do, and what the game needs.
 */
import assert from 'node:assert/strict';
import { FIELD, generateHeightmap, heightAt } from '../src/terrain.js';
import { Sky } from '../src/sky.js';
import { CEILING, Flock, GLIDE_SINK } from '../src/birds.js';
import { SUN } from '../src/render.js';
import { rng } from '../src/util.js';

const DAY_SEED = 20261211;
const height = generateHeightmap(DAY_SEED);
const day = () => {
  const sky = new Sky(DAY_SEED, height, SUN);
  sky.mature();
  // Ten seconds before anything is asked of the sky: `mature()` seeds a day, and the first step is
  // what settles which patches are actually letting go, so a bird dropped on the strongest core
  // before it lands on a column that has already stopped.
  for (let i = 0; i < 10; i += 1) sky.step(1);
  return sky;
};

const sky = day();
const flock = new Flock(rng(DAY_SEED + 31), height);
flock.warm(sky, 420);
for (let t = 0; t < 300; t += 1) { sky.step(1); flock.step(1, sky); }

// --- 1. The flock is on the lift, and not by luck ---------------------------------------------
const airborne = flock.birds.filter((b) => !b.grounded);
assert.ok(airborne.length > flock.birds.length * 0.6,
  `only ${airborne.length} of ${flock.birds.length} are airborne after twelve minutes of a working sky`);
const share = (samples, over) => samples.filter((v) => v >= over).length / samples.length;
const whereTheyAre = airborne.map((b) => sky.updraft(b.x, b.alt, b.z));
// The control is the question a pilot is actually asking: "is flying toward the birds better than
// flying toward nothing?" So it is every place a bird could have been -- anywhere in the foraging
// ground, at a height the flock is using at that moment -- and only chance deciding which. A control
// drawn inside a kilometre of each bird would answer a softer question and flatter the feature.
//
// The threshold is 1 m/s rather than something gentler because that is the height the game trades in:
// a 35 degree turn costs about that, so air below it is air a sailplane cannot bank in for.
const chance = [];
{
  const probe = rng(99);
  for (let i = 0; i < 1500; i += 1) {
    const a = probe() * Math.PI * 2;
    const r = Math.sqrt(probe()) * 7200;
    const x = FIELD.x + Math.cos(a) * r;
    const z = FIELD.z + Math.sin(a) * r;
    const b = airborne[Math.floor(probe() * airborne.length) % airborne.length];
    chance.push(sky.updraft(x, Math.max(b.alt, heightAt(height, x, z) + 5), z));
  }
}
const onLift = share(whereTheyAre, 1);
const byChance = share(chance, 1);
assert.ok(onLift > 3 * byChance,
  `the birds sit in air of 1 m/s or better ${(onLift * 100).toFixed(0)}% of the time and a random place `
  + `in the same sky does ${(byChance * 100).toFixed(0)}%: they are not telling a pilot anything`);

// --- 2. A bird on a column holds its place in it -------------------------------------------------
let held = 0;
let blown = 0;
/** When the last one touched down, after the air stopped rising. Reported, not asserted. */
let emptied = 0;
{
  const settled = day();
  const lone = new Flock(rng(11), height);
  const core = settled.bestCore(900);
  assert.ok(core.w > 2, `the best core in a settled day is only ${core.w.toFixed(2)} m/s`);
  for (const b of lone.birds) b.grounded = true;
  const b = lone.birds[0];
  Object.assign(b, { grounded: false, mode: 'search', x: core.x, z: core.z, alt: 900, bw: core.w });
  const startAlt = b.alt;
  const entered = { x: core.x, z: core.z };
  // What the lean costs, as a ratio: the air the bird is in against the best the column has at whatever
  // height the bird has reached. This is not held to a bar on purpose. No circling animal resolves a
  // core 400 m away when the column is 650 m across -- the whole of a 24 m ring sees 0.01 m/s of
  // difference -- so a bird that climbs trades core air for the flank, and the number below is the
  // price of that trade rather than a fault in the steering.
  let trade = 1;
  for (let t = 0; t < 120; t += 1) {
    settled.step(1); lone.step(1, settled);
    const axis = core.source.axis(b.alt);
    trade = Math.min(trade, b.w / settled.updraft(axis.x, b.alt, axis.z));
  }
  // The control here is the wind, and it is derived rather than chosen: a bird that points itself where
  // it wants to go, and then flies through the air, is moved by the air, so after 120 s its error is
  // wind speed times 120 s. Run that way -- the same bird with the ground-track solve taken out -- it
  // ends 984 m from where it entered, in 34 per cent of the column's air, climbing 0.02 m/s.
  const d = settled.wind(b.alt);
  blown = Math.hypot(d.x, d.z) * 120;
  held = Math.hypot(b.x - entered.x, b.z - entered.z);
  assert.ok(held * 8 < blown,
    `it ended ${held.toFixed(0)} m from the place it entered the column when the wind alone would have `
    + `taken it ${blown.toFixed(0)} m: it is flying a circle through the air, not a track over the ground`);
  assert.ok(b.alt > startAlt + 60,
    `it gained only ${(b.alt - startAlt).toFixed(0)} m in core air of ${core.w.toFixed(2)} m/s`);
  assert.ok(b.climb > 0.4,
    `after two minutes it is climbing ${b.climb.toFixed(2)} m/s, so it has lost the lift it was handed`);
  assert.ok(trade > 0.55,
    `at its worst it sat in ${(trade * 100).toFixed(0)} per cent of the air the column offered at its own `
    + `height: the lean is costing more than this mechanism should cost`);
}

// --- 3. When the air stops rising, the sky empties ---------------------------------------------
{
  const flat = day();
  const roost = new Flock(rng(5), height);
  roost.warm(flat, 420);
  assert.ok(roost.airborne > flock.birds.length * 0.6,
    `the flock was not even up before the sky was switched off (${roost.airborne} airborne)`);
  for (const s of flat.sources) { s.active = false; s.on = () => false; }
  // The deadline is the model's own, not a number picked to pass: the highest a bird will circle, sunk
  // at the rate a bird falls when it is only covering ground. Switching the thermals off does not make
  // a still sky -- subsidence and ridge lift stay in it -- but a grid across the whole county, at three
  // heights, finds no air over 0.64 m/s afterwards, and a bird needs 1.1 m/s to start a circle. So
  // every bird here is gliding down, and by this deadline the valley should be empty of them.
  // Half a minute of grace first. A bird takes off because it can see neighbours going up, and the
  // neighbours that were going up when the air died are still counted as going up for a step or two --
  // which is honest: it is what a bird does when the flock above it leaves the ground.
  for (let t = 0; t < 30; t += 1) { flat.step(1); roost.step(1, flat); }
  const deadline = Math.ceil(CEILING / GLIDE_SINK) + 60;
  emptied = 0;
  let peak = roost.airborne;
  let last = peak;
  for (let t = 1; t <= deadline; t += 1) {
    flat.step(1); roost.step(1, flat);
    // Nobody should go back up. Taking off in this file needs a neighbour that is climbing, and in this
    // sky nothing climbs, so a flock that grows has found a lift the model says is not there.
    assert.ok(roost.airborne <= peak, `${roost.airborne} birds are airborne at t=${t} s, up from ${peak}`);
    peak = Math.max(peak, roost.airborne);
    last = roost.airborne;
    if (last === 0 && emptied === 0) emptied = t;
  }
  assert.equal(last, 0,
    `${last} birds are still flying ${deadline} s after the convection stopped, which is longer than a `
    + `${GLIDE_SINK} m/s glide from ${CEILING} m allows: they are being held up by something other than the air`);
}

console.log(`birds: ${airborne.length} of ${flock.birds.length} airborne, ${(onLift * 100).toFixed(0)}% of them in `
  + `air at or over 1 m/s against ${(byChance * 100).toFixed(0)}% for a random place in the same sky; `
  + `one placed in ${sky.bestCore(900).w.toFixed(1)} m/s holds ${(100 * held / blown).toFixed(1)} per cent `
  + `of the distance the wind would have taken it (${held.toFixed(0)} m against ${blown.toFixed(0)} m), `
  + `and a dead sky is empty of them ${emptied} s later`);
