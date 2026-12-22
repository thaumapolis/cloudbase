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
import { START_HOUR, Sky, sunAt } from '../src/sky.js';
import { BANK_MAX, BIRD_FLOOR, BIRD_FLOATS, CARRY, CIRCLE, CRUISE, CEILING, Flock, GLIDE_SINK, STROKE } from '../src/birds.js';
import { framing } from '../src/cam.js';
import { G, rng, wrapAngle } from '../src/util.js';

const DAY_SEED = 20261211;
const height = generateHeightmap(DAY_SEED);
const day = () => {
  const sky = new Sky(DAY_SEED, height, sunAt(START_HOUR));
  sky.mature();
  // Ten seconds before anything is asked of the sky: `mature()` seeds a day, and the first step is
  // what settles which patches are actually letting go, so a bird dropped on the strongest core
  // before it lands on a column that has already stopped.
  for (let i = 0; i < 10; i += 1) sky.step(1);
  return sky;
};

const sky = day();
const flock = new Flock(rng(DAY_SEED + 31), height);
//
// Sampled across the working afternoon rather than at one minute of it.
//
// The afternoon now has an end, and every source keeps its own phase, so there are minutes --
// eight of them especially -- when the whole county holds almost no air over 1 m/s. A flock
// sampled at such a minute cannot be sitting in lift that is nowhere, and the ratio comes out
// flat: that is a measurement of the pulse, not of the birds. So the samples are taken every half
// minute from minute two to minute ten and pooled, and the bar below is held against all of them.
const probe = rng(99);
/** The worst minute the flock has, not the average one: a flock that empties is not working. */
let worstAirborne = 0;
let birdSamples = 0;
let birdOnLift = 0;
let chanceSamples = 0;
let chanceOnLift = 0;
for (let stop = 120; stop <= 600; stop += 30) {
  while (sky.time < stop - 1e-6) { sky.step(1); flock.step(1, sky); }
  const air = flock.birds.filter((b) => !b.grounded);
  if (worstAirborne === 0 || air.length < worstAirborne) worstAirborne = air.length;
  for (const b of air) if (sky.updraft(b.x, b.alt, b.z) >= 1) birdOnLift += 1;
  birdSamples += air.length;
  // The control is the question a pilot is actually asking: "is flying toward the birds better than
  // flying toward nothing?" So it is every place a bird could have been -- anywhere in the foraging
  // ground, at a height the flock is using at that moment -- and only chance deciding which. A
  // control drawn inside a kilometre of each bird would answer a softer question and flatter the
  // feature.
  //
  // The threshold is 1 m/s rather than something gentler because that is the height the game trades
  // in: a 35 degree turn costs about that, so air below it is air a sailplane cannot bank in for.
  for (let i = 0; i < 150; i += 1) {
    const a = probe() * Math.PI * 2;
    const r = Math.sqrt(probe()) * 7200;
    const x = FIELD.x + Math.cos(a) * r;
    const z = FIELD.z + Math.sin(a) * r;
    const b = air[Math.floor(probe() * air.length) % air.length];
    chanceSamples += 1;
    if (sky.updraft(x, Math.max(b.alt, heightAt(height, x, z) + 5), z) >= 1) chanceOnLift += 1;
  }
}
assert.ok(worstAirborne > flock.birds.length * 0.6,
  `the worst minute of the working afternoon leaves only ${worstAirborne} of `
  + `${flock.birds.length} airborne`);
const onLift = birdOnLift / birdSamples;
const byChance = chanceSamples === 0 ? 0 : chanceOnLift / chanceSamples;
assert.ok(onLift > 3 * byChance,
  `the birds sit in air of 1 m/s or better ${(onLift * 100).toFixed(0)}% of the time and a random place `
  + `in the same sky does ${(byChance * 100).toFixed(0)}%: they are not telling a pilot anything`);

// --- 2. A bird on a column holds its place in it -------------------------------------------------
let held = 0;
let blown = 0;
/** When the last one touched down, after the air stopped rising. Reported, not asserted. */
let emptied = 0;
/** How deep the drawn stroke goes, and how many frames a beat takes. Reported with the rest. */
let strokeBottom = 0;
let strokeJump = 0;
let strokeShare = 0;
let inkFootprint
let beatFrames = 0;
{
  const settled = day();
  const lone = new Flock(rng(11), height);
  // The strongest column that will still be talking for the whole two minutes, which is the only
  // fair thing to hand an animal whose place in it is what is being measured. The best core at the
  // instant used to be the setup, and it stopped letting go 15 s into the run: the bird kept holding
  // the ground position it had been given, in air that had gone back to sinking, and the assertion
  // read that as the bird flying a circle. A clock that runs has made the instant meaningless.
  const core = settled.bestCore(900, 130);
  assert.ok(core.w > 2, `the best core holding for two minutes in a settled day is only ${core.w.toFixed(2)} m/s`);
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

// --- 4. The beat is one the frame rate can carry, and the mark never blinks --------------------
//
// "bird animation looks like really odd flicker", from the operator on 2026-12-17. Three things were
// wrong with the wing, and they are held apart now because fixing the first one left the report open.
// A common swift beats about eleven times a second: at sixty frames that is five and a half samples
// of a stroke, which the eye reads as noise. The stroke swung *through* the shoulder line, so twice
// every beat the silhouette was exactly the flat sheet the dihedral exists to prevent. And every
// bird beat continuously, so the whole sky shimmered at once and a bird sitting in lift looked like
// one fighting for height -- which is the readout the flock is here to provide.
//
// The first two are properties of the vertices `fill` writes, so they are measured there: the tip's
// height above the shoulder line, sampled across the whole range the model can draw. The third is a
// claim about who beats and when, so it is measured off the model over seconds of flight, which no
// single frame can show.
//
// Sampling the drawn stroke rather than stepping a bird keeps the eye, the bank, the scale and the
// distance out of what is otherwise a measurement of one number. `px1` is given a million so `cover`
// is 1 and the footprint is the true one: this asks what a wing looks like at full depth, not what
// it looks like at two kilometres, and the second question is asked where it belongs, in the ink.
{
  const beating = new Flock(rng(5), height);
  const noon = day();
  beating.warm(noon, 420);
  const b = beating.birds.find((x) => !x.grounded);
  assert.ok(b !== undefined, 'nothing in the flock is in the air, so there is no silhouette to measure');
  const stride = 15 * BIRD_FLOATS;
  const block = beating.birds.slice(0, beating.birds.indexOf(b)).filter((x) => !x.grounded).length;
  const out = new Float32Array(beating.floats);
  const eye = [b.x + 400, b.alt + 30, b.z - 100];
  /** @param {number} i @returns {number[]} */
  const at = (i) => { const o = block * stride + i * BIRD_FLOATS; return [out[o], out[o + 1], out[o + 2]]; };
  /** The wingtip's height above the shoulder line, in drawn metres, at a given drawn stroke. */
  const vHeight = (stroke) => {
    b.stroke = stroke;
    beating.fill(out, eye, 1e6, 1);
    const rear = [(at(1)[0] + at(2)[0]) / 2, (at(1)[1] + at(2)[1]) / 2, (at(1)[2] + at(2)[2]) / 2];
    const [tipL, tipR, nose] = [at(8), at(14), at(0)];
    const sub = (q, r) => [q[0] - r[0], q[1] - r[1], q[2] - r[2]];
    const l = (q) => Math.hypot(...q) || 1;
    const fwd = sub(nose, rear).map((v) => v / l(sub(nose, rear)));
    const span = sub(tipR, tipL).map((v) => v / l(sub(tipR, tipL)));
    const up = [span[1] * fwd[2] - span[2] * fwd[1], span[2] * fwd[0] - span[0] * fwd[2],
      span[0] * fwd[1] - span[1] * fwd[0]];
    const d = (q) => q[0] * up[0] + q[1] * up[1] + q[2] * up[2];
    return Math.max(d(sub(tipR, rear)), -d(sub(tipL, rear)));
  };
  // The whole drawn range, sampled more densely than any frame rate asks for it.
  const frames = [];
  for (let i = 0; i <= 120; i += 1) frames.push(vHeight(i / 120));
  const top = Math.max(...frames);
  const bottom = Math.min(...frames);
  strokeBottom = bottom / top;
  assert.ok(bottom >= 0.25 * top,
    `the beat takes the wingtip to ${(bottom / top * 100).toFixed(0)} per cent of its height, so at the`
    + ' top of a stroke the silhouette is a flat sheet one pixel tall -- the flicker, in one number');
  assert.equal(frames.filter((v) => v <= 0.05 * top).length, 0,
    'some drawn stroke puts the wingtip within 5 per cent of the shoulder line, which blinks the mark out');
  assert.equal(bottom, vHeight(0), 'the held V is not the shallowest the drawn range goes, so a stroke'
    + ' still swings through it somewhere');

  // Who is beating, over four seconds of flight at the frame rate: the third fault is a claim about
  // the flock, not about a wing.
  let worstStep = 0;
  let worstJump = 0;
  const shares = [];
  let midBout = 0;
  let beatingInLift = 0;
  for (let i = 0; i < 240; i += 1) {
    /** @type {Array<[number, number, number]>} */
    const before = beating.birds.map((x) => [x.phase, x.stroke, x.boutLeft]);
    noon.step(1 / 60);
    beating.step(1 / 60, noon);
    beating.birds.forEach((bird, j) => {
      if (bird.grounded || bird.mode === 'soar') return;
      const [p0, s0, bout0] = before[j];
      if (bout0 > 0) {
        worstStep = Math.max(worstStep, bird.phase - p0);
        worstJump = Math.max(worstJump, Math.abs(bird.stroke - s0));
      }
      if (bird.boutLeft > 0) {
        midBout += 1;
        if (bird.climb > CARRY) beatingInLift += 1;
      }
    });
    const search = beating.birds.filter((x) => !x.grounded && x.mode === 'search');
    if (search.length > 0) {
      shares.push(search.filter((x) => x.boutLeft > 0).length / search.length);
    }
  }
  const share = 100 * shares.reduce((x, y) => x + y, 0) / shares.length;
  strokeShare = share;
  assert.ok(worstStep > 0, 'no bird was mid-bout across four seconds of flight, so nothing beats');
  // What the frame rate is asked to carry. Ten frames a stroke is the floor: below it a wing is a
  // random sample of a cycle, and the shipped 4.5 beats per second sits at thirteen with room.
  assert.ok(worstStep <= Math.PI / 5,
    `a beating bird's phase advances ${(worstStep / (Math.PI * 2)).toFixed(2)} of a stroke per frame`
    + ` at 60 Hz -- ${(1 / (worstStep / (Math.PI * 2) * 60)).toFixed(1)} beats a second is more than`
    + ' the frame rate can show, and reads as a flicker instead of a wing');
  beatFrames = Math.round((Math.PI * 2) / worstStep);
  // The envelope's whole job. Switching a bout on at whatever phase a bird's clock happened to be at
  // would move the tips the full depth of the stroke -- 0.6 of a span -- between two frames, and that
  // is the report back again by another door. Half of it is the line this refuses to cross.
  strokeJump = worstJump;
  assert.ok(worstJump <= 0.3,
    `a bird's drawn stroke moved ${worstJump.toFixed(3)} m of tip rise per m of span in one frame,`
    + ` against a full stroke of ${STROKE}: the onset has become a jump again`);
  assert.ok(midBout > 0 && share < 80,
    `${share.toFixed(0)} per cent of the birds covering ground are mid-stroke at every instant:`
    + ' a flock in which everything beats at once is a wall of shimmer, and was half the report');
  assert.ok(share > 15,
    `${share.toFixed(0)} per cent of the birds covering ground beat: an animal crossing the sky`
    + ' in sinking air owes a stroke, and this flock is drawn as though it did not');
  // The readout. A bird in air that is carrying it holds its wings, which is the one thing a pilot
  // can read off a flock at a kilometre -- and the claim the instrument card makes out loud.
  assert.equal(beatingInLift, 0,
    `${beatingInLift} bird-frames were mid-bout in air climbing faster than ${CARRY} m/s, so the`
    + ' beating no longer says anything about the air the bird is in');
}

// The ink law: how much of a distant swift the frame is allowed to show.
//
// Holding a bird's footprint open is right -- a mark under a pixel is rasterized by where it lands,
// which is half of the report that the flock flickered instead of flying -- but it magnifies the
// silhouette, and the ink has to fall as the magnification rises or a flock at three kilometres paints
// as hard as one at a hundred. The law and the numbers are in `Flock.fill`; what is measured here is
// both ends of it, off the vertices, at the shipped projection (`framing` is the one thing that says
// what a pixel is).
{
  const inkFlock = new Flock(rng(11), height);
  inkFlock.warm(day(), 300);
  const b = inkFlock.birds.find((x) => !x.grounded);
  assert.ok(b !== undefined, 'nothing is airborne, so there is no mark to measure');
  for (const o of inkFlock.birds) o.grounded = o !== b;
  const out = new Float32Array(inkFlock.floats);
  const px1 = 450 / Math.tan(framing(1440 / 900, 0).fovy / 2);
  const floorPx = 900 * BIRD_FLOOR;
  /** @param {number} range @returns {{ink: number, span: number}} */
  const at = (range) => {
    const nv = inkFlock.fill(out, [b.x + range, b.alt, b.z], px1, floorPx);
    assert.equal(nv / 15, 1, 'one bird in the air and the flock painted something else');
    let wide = 0;
    for (let i = 0; i < nv; i += 1) {
      for (let j = i + 1; j < nv; j += 1) {
        wide = Math.max(wide, Math.hypot(
          out[i * BIRD_FLOATS] - out[j * BIRD_FLOATS],
          out[i * BIRD_FLOATS + 1] - out[j * BIRD_FLOATS + 1],
          out[i * BIRD_FLOATS + 2] - out[j * BIRD_FLOATS + 2]));
      }
    }
    return { ink: out[4], span: wide * px1 / range };
  };
  const near = at(120);
  const mid = at(1000);
  const far = at(2400);
  inkFootprint = [near, mid, far];
  assert.equal(near.ink, 1, `a swift 120 m out is painted at ${near.ink.toFixed(2)} of its ink, so a`
    + ' bird the eye can resolve is being faded as though it could not be');
  assert.ok(mid.ink < near.ink && far.ink < mid.ink,
    `ink does not fall with range: 120 m ${near.ink.toFixed(2)}, 1 km ${mid.ink.toFixed(2)},`
    + ` 2.4 km ${far.ink.toFixed(2)}`);
  assert.ok(far.ink <= 0.1, `a swift 2.4 km out still carries ${(far.ink * 100).toFixed(0)} per cent`
    + ' of a near bird\'s ink, and at that range a hundred of them are grit, not a flock');
  assert.ok(far.span >= floorPx, `a floored bird spans ${far.span.toFixed(2)} px where the floor holds`
    + ' a metre at ' + floorPx.toFixed(2) + ': the ink is not meant to delete the mark, only price it');
  // Three metres of bird at the floor, and no more: it is the plate, not the faintness, that reads as
  // dirt. At the old four pixels to the metre this measured twelve.
  assert.ok(far.span <= 5, `a floored bird spans ${far.span.toFixed(1)} px at 2.4 km, which is a plate`
    + ' of grit rather than a mark, whatever its ink says');
}

let turnCeiling = 0;

// --- a bird turns; it is not turned ------------------------------------------------------------
//
// Two reports of one fault, filed weeks apart: "all birds never change position", and "bird
// animation looks like really odd flicker". The heading used to be *answered* rather than flown --
// the wind triangle solved it from whatever the memory and the biggest neighbour in sight asked for,
// and both change identity between steps -- so a bird could come about end for end in a single
// 1/60 s. Sampled over 20 s at each minute from 2 to 10 of a mature afternoon, before the limit went
// in, between 52 and 129 of the 183-210 airborne birds did that at least once, worst step 180.0
// degrees. It is not a fault of progress -- median ground made in 20 s measures 137 m with the limit
// and 137 m without it -- it is a fault of the picture and of the physics: the silhouette is a
// hairline whose width is whatever the angle between the wing and the sight line leaves, so an animal
// alternating between a mark and nothing reads as noise; and a flock whose bank does not follow the
// turn it is making is drawn going straight, which is the other half of "never change position".
//
// The ceiling is the wing's own rather than a dial: a coordinated turn at `BANK_MAX` swings the nose
// at g tan(B) / v, which is 1.04 degrees in a frame at cruise and 1.69 in the circle. What the limit
// costs, measured against a copy of the module with that ceiling widened to infinity and nothing else
// changed: the statistic asserted above barely moves, and not in the limit's favour -- 32.6 per cent of
// the birds in air at or over 1 m/s against 35.3, worst minute 199 airborne against 192 -- and median
// ground made in 20 s is 137 m either way. The limit is bought for the picture and for the physics of
// the turn below; it is not a better way to find lift, and must not be described as one.
{
  const afternoon = day();
  const swarm = new Flock(rng(DAY_SEED + 31), height);
  for (let i = 0; i < 120; i += 1) { afternoon.step(1); swarm.step(1, afternoon); }
  const DT = 1 / 60;
  const crew = swarm.birds.filter((b) => !b.grounded)
    .map((b) => ({ b, x: b.x, z: b.z, heading: b.heading }));
  // The slowest bird in the flock turns its nose fastest at a given bank, so `CIRCLE` is the ceiling
  // every bird is held to; the cruising bound is a third tighter again, and reported below.
  const cap = (G * Math.tan(BANK_MAX) / CIRCLE) * DT;
  let worstStep = 0;
  for (let i = 0; i < 60 * 20; i += 1) {
    swarm.step(DT, afternoon);
    for (const r of crew) {
      const step = Math.abs(wrapAngle(r.b.heading - r.heading));
      assert.ok(step <= cap * 1.001,
        `a bird swung its heading ${(step * 180 / Math.PI).toFixed(2)} degrees in one 1/60 s step,`
        + ` past the ${(cap * 180 / Math.PI).toFixed(2)} its own bank can turn it at`);
      if (step > worstStep) worstStep = step;
      Object.assign(r, { x: r.b.x, z: r.b.z, heading: r.b.heading });
    }
  }
  turnCeiling = (worstStep * 180) / Math.PI;
  // And the turn is visible, which is the half of the report the flicker was. A bird used to hold
  // one bank in the transit however hard it was changing its mind, so a flock racing to a new column
  // was drawn as a flock flying straight: the bank now follows the turn actually flown, and the floor
  // is the shallow V a swift holds in straight air.
  const banks = crew.filter((r) => r.b.mode === 'search').map((r) => r.b.bank * 180 / Math.PI)
    .sort((a, b) => a - b);
  const bankMedian = banks[Math.floor(banks.length / 2)];
  const bankP90 = banks[Math.floor(banks.length * 0.9)];
  assert.ok(bankP90 >= 20,
    `a tenth of the flock is banking ${bankP90.toFixed(0)} degrees on its way somewhere; a flock`
    + ' that holds one bank whatever it is doing is the mark that reads as grit, not as animals');
  assert.ok(bankMedian <= 10,
    `the median cruising bird banks ${bankMedian.toFixed(1)} degrees, and swifts do not cruise`
    + ' in a turn: the floor is a dihedral, not a manoeuvre');
}

// How far an animal is allowed to go in one frame. Every other law in this file is about where a
// bird steers; this one is about whether the numbers add up to a body. The grounding rule used to
// snap a settled bird from `FLOOR` of clearance down onto the terrain -- fourteen metres in a frame,
// 841 m/s, sixty times the fastest thing here -- and it survived a month because the grounded are
// never drawn. Two numbers, because the flock really does have two kinds of transition:
//
//   flight, which is bounded by the wing -- cruise speed plus the drift the wind adds to a bird
//     holding a track over ground moving underneath it;
//   the launch, which is not flight but a bird committing to leave the ground at the clearance the
//     model gives it, and is bounded by that clearance rather than by any airspeed.
let flyCeiling = 0;
let flyWorst = null;
let launchCeiling = 0;
for (let i = 0; i < 60; i += 1) {
  const was = flock.birds.map((b) => [b.x, b.alt, b.z, b.mode, b.grounded]);
  flock.step(1 / 60, sky);
  flock.birds.forEach((b, k) => {
    const step = Math.hypot(b.x - was[k][0], b.alt - was[k][1], b.z - was[k][2]) * 60;
    if (was[k][4] && !b.grounded) launchCeiling = Math.max(launchCeiling, step / 60);
    else if (!was[k][4] && step > flyCeiling) {
      flyCeiling = step;
      flyWorst = { bird: k, frame: i, dx: (b.x - was[k][0]).toFixed(2),
        dAlt: (b.alt - was[k][1]).toFixed(2), dz: (b.z - was[k][2]).toFixed(2), from: was[k][3], to: b.mode };
    }
  });
}
assert.ok(flyCeiling <= CRUISE * 1.6,
  `bird ${flyWorst.bird} covered ${(flyCeiling / CRUISE).toFixed(1)} cruise speeds in frame `
  + `${flyWorst.frame}: dx ${flyWorst.dx} m, dAlt ${flyWorst.dAlt} m, dz ${flyWorst.dz} m, `
  + `${flyWorst.from} -> ${flyWorst.to}. A bird that teleports is not an animal, and any speed read `
  + 'off this flock is then fiction');
assert.ok(launchCeiling <= 4.001,
  `a swift left the ground ${launchCeiling.toFixed(2)} m higher in one frame, which is more than the`
  + ' take-off clearance it is given; the launch should be a decision at a height, not a jump');

console.log(`birds: at least ${worstAirborne} of ${flock.birds.length} airborne across the working afternoon's ${birdSamples} `
  + `samples, ${(onLift * 100).toFixed(0)}% of them in `
  + `air at or over 1 m/s against ${(byChance * 100).toFixed(0)}% for a random place in the same sky; `
  + `one placed in ${sky.bestCore(900).w.toFixed(1)} m/s holds ${(100 * held / blown).toFixed(1)} per cent `
  + `of the distance the wind would have taken it (${held.toFixed(0)} m against ${blown.toFixed(0)} m), `
  + `and a dead sky is empty of them ${emptied} s later; a beating wing holds a V down to `
  + `${(strokeBottom * 100).toFixed(0)} per cent of its top height over ${beatFrames} frames a stroke,`
  + ` with a stroke's tip moving ${strokeJump.toFixed(2)} m per m of span in a frame and`
  + ` ${strokeShare.toFixed(0)} per cent of the birds covering ground mid-stroke at once;\n  `
  + `a swift keeps all of its ink at 120 m, ${(inkFootprint[1].ink * 100).toFixed(0)} per cent of it`
  + ` at 1 km and ${(inkFootprint[2].ink * 100).toFixed(0)} per cent at 2.4 km, at a ${inkFootprint[2].span.toFixed(1)} px footprint;`
  + ` no bird in 20 s of frame-rate flight swung its nose past ${turnCeiling.toFixed(2)} degrees`
  + ` a step; nothing in that flock flew past ${flyCeiling.toFixed(1)} m/s, and no launch`
  + ` lifted a bird more than ${(launchCeiling * 100).toFixed(0)} cm`);
