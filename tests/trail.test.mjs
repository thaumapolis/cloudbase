/*
 * What the sky is allowed to remember about the air you flew through.
 *
 * The marking is a claim about the past: `that air was rising, there`. Four things have to be true
 * for the claim to be worth painting, and none of them are about pixels. It has to remember the
 * *track*, so that a circuit of a core is recorded as the kilometre of air it crossed rather than as
 * standing still; it has to remember on the day's clock, so a pose does not slide while a screenshot
 * round trip happens; it has to forget sink, because sink is everywhere and a memory drawn through
 * all of it would say nothing; and it has to move the way the air it marks moves, because a mark
 * that sat still would be a stain on the world rather than a parcel of it.
 *
 * The frame-rate case is the one that would otherwise rot quietly: the physics runs at 60 Hz and
 * `tools/pilot.mjs` steps at 4 Hz, and if the sampler counted frames the two would disagree about
 * how much sky had been remembered for the same kilometre flown. The drift is solved from the clock
 * for the same reason, so it is exact at either rate and frozen when the clock is.
 */
import assert from 'node:assert/strict';
import {
  TRAIL_CAPACITY, TRAIL_EVERY, TRAIL_FLOATS, TRAIL_LIFT, TRAIL_SECONDS, TRAIL_STRONG,
  TRAIL_VERTS, Trail,
  trailPx, trailStrength,
} from '../src/trail.js';

/**
 * A straight flight along +x at 45 m/s, calling `sample` every `dt`.
 *
 * The endpoints are inclusive on purpose. Stopping one step short made the two rates fly different
 * distances -- 30 s at 60 Hz reached 1349.25 m and at 4 Hz only 1338.75 m -- so the frame-rate check
 * below was comparing two kilometres against nineteen-eighty-five and could fail on the rounding.
 */
/**
 * @param {Trail} trail @param {number} seconds @param {number} dt @param {number} w
 * @param {number} [time] @returns {number} the model time reached
 */
function fly(trail, seconds, dt, w, time = 0) {
  const steps = Math.round(seconds / dt);
  const v = 45;
  for (let i = 0; i <= steps; i += 1) {
    const t = time + i * dt;
    trail.sample({ x: v * t, alt: 900, z: 0, agl: 800 }, w, t);
  }
  return time + steps * dt;
}

/** The wind the renderer hands `fill`: one vector, so a drift assertion is arithmetic. */
/** @param {number} [x] @param {number} [z] @returns {(alt: number) => {x: number, z: number}} */
function wind(x = 4, z = -2) {
  return () => ({ x, z });
}

/** One mote, recorded at `(x, alt, z)` reading `w` at `t`, ready to be drawn at any later time. */
/**
 * @param {number} w @param {{x: number, alt: number, z: number}} [at] @param {number} [t]
 * @returns {Trail}
 */
function one(w, at = { x: 0, alt: 900, z: 0 }, t = 0) {
  const trail = new Trail();
  trail.sample({ ...at, agl: 800 }, w, t);
  return trail;
}

// --- what a reading is worth ---------------------------------------------------------------

assert.equal(trailStrength(0), 0, 'still air is not lift and must draw nothing');
assert.equal(trailStrength(TRAIL_LIFT), 0, 'exactly at the deadband is still not lift');
assert.equal(trailStrength(TRAIL_STRONG), 1, '+1.2 m/s is the top of the cue');
assert.equal(trailStrength(9), 1, 'a core stronger than the cue clamps rather than glowing');
for (let i = 1; i <= 40; i += 1) {
  const a = trailStrength(TRAIL_LIFT + (i - 1) * 0.03);
  const b = trailStrength(TRAIL_LIFT + i * 0.03);
  assert.ok(b >= a, `the cue went backwards between ${TRAIL_LIFT + (i - 1) * 0.03} and +0.03 more`);
}
// The deadband is the trend's own, so "a mote appeared" is the same threshold as "the window
// improved" rather than a second opinion the panel contradicts.
assert.equal(TRAIL_LIFT, 0.02);

// --- the track, not the displacement -------------------------------------------------------

const straight = new Trail();
fly(straight, 10, 1 / 60, 1);
// 10 s at 45 m/s is 450 m of track. The leg's own first reading is recorded where it starts and the
// rest follow every `TRAIL_EVERY` metres, so the count is the leg's length and nothing to do with how
// many frames it took to fly it.
assert.equal(straight.n, 1 + Math.floor(450 / TRAIL_EVERY), 'a straight leg records its distance');

// Same kilometre, different frame rate: the memory is a property of the air crossed.
const at60 = new Trail();
const at4 = new Trail();
fly(at60, 30, 1 / 60, 1);
fly(at4, 30, 0.25, 1);
assert.equal(at60.n, at4.n, `60 Hz recorded ${at60.n} samples and 4 Hz recorded ${at4.n}`);

// Circling is the case the marking exists for: the pilot is going nowhere and crossing everything.
const circling = new Trail();
{
  const r = 60;
  const omega = (45 / r);
  for (let i = 0; i < 600; i += 1) {
    const t = i / 60;
    const a = omega * t;
    circling.sample({ x: r * Math.cos(a), alt: 900, z: r * Math.sin(a), agl: 800 }, 1.4, t);
  }
}
const laps = (45 * 10) / (2 * Math.PI * 60);
assert.ok(circling.n >= Math.floor((2 * Math.PI * 60 * laps) / TRAIL_EVERY) - 2,
  `two laps of a 60 m circle crossed ${(2 * Math.PI * 60 * laps).toFixed(0)} m of air and`
  + ` recorded ${circling.n} samples`);

// On the ground there is no air flown through, and no memory to draw afterwards.
const grounded = new Trail();
for (let i = 0; i < 200; i += 1) grounded.sample({ x: i * 10, alt: 5, z: 0, agl: 0 }, 3, i);
assert.equal(grounded.n, 0, 'taxiing recorded lift');

// --- the day's clock, not the frame's ------------------------------------------------------

const clock = new Trail();
const t1 = fly(clock, 200, 1 / 60, 1);
const before = clock.n;
clock.prune(t1);
assert.ok(clock.n > 0, 'a live marking was pruned away at its own age');
// Frozen, it must not slide: pruning twice at the same time changes nothing, which is what makes a
// pose a pose however long the screenshot takes. `fill` reads the same clock, so it freezes with it.
const held = clock.n;
clock.prune(t1);
clock.prune(t1);
assert.equal(clock.n, held, 'the marking changed while the clock did not');
// Past the memory, the old track has to go, or a two-hour flight paints the whole day.
clock.prune(t1 + TRAIL_SECONDS + 1);
assert.equal(clock.n, 0, 'track older than the memory is still on screen');
assert.equal(clock.held, 0);
assert.ok(before > 0);

// A sample is dropped every `TRAIL_EVERY` m, so ten minutes at 45 m/s is 27 km of track and the ring
// can only ever hold what it says it holds.
const ring = new Trail();
fly(ring, 600, 1 / 60, 1);
assert.equal(ring.n, TRAIL_CAPACITY,
  `${ring.n} samples outlive the ${TRAIL_CAPACITY * TRAIL_EVERY} m the ring holds`);

// --- what gets drawn -----------------------------------------------------------------------

const buf = new Float32Array(TRAIL_VERTS);
const eye = [0, 900, 0];
// Pixels per metre one metre from the eye. The renderer computes it from the live `fovy`; a test of
// the size law only needs it to be the same number on both sides of a ratio.
const PX = 500;
// The diameter the renderer would pass for a 900 px frame at a 1x ratio. The number is not the
// claim -- these tests are about what a diameter *does* once the renderer has asked for one -- but
// `trailPx` is checked here too, because the whole point of it is that a phone does not get blobs.
const W = trailPx(900, 1);
assert.ok(Math.abs(W - 900 * 0.014) < 0.01, `a 900 px frame asks for ${W} px`);
assert.equal(trailPx(320 * 3, 3), 7 * 3, 'a small phone at 3x got a mote under the 7 CSS px floor');
assert.equal(trailPx(2160 * 2, 2), 16 * 2, 'a 4K frame got a mote over the 16 CSS px ceiling');

/**
 * The last written mote's centre, taken as the midpoint of its diagonal.
 *
 * The mean of the six vertices would not do: a mote is stretched upwards with the lift it carries, so
 * the vertex average sits above the point that was recorded -- which is exactly the thing the drift
 * tests below are trying to measure. Two opposite corners are the shape-independent reading.
 */
/** @param {Float32Array} b @returns {number[]} */
function centre(b) {
  const q = TRAIL_FLOATS * 2;
  return [(b[0] + b[q]) / 2, (b[1] + b[q + 1]) / 2, (b[2] + b[q + 2]) / 2];
}

/** A mote's width in metres, between the two bottom corners on either side of it. */
/** @param {Float32Array} b @param {number} [i] which mote, 0 for the first @returns {number} */
function span(b, i = 0) {
  const a = i * 6 * TRAIL_FLOATS;
  return Math.hypot(b[a + TRAIL_FLOATS] - b[a], b[a + TRAIL_FLOATS + 1] - b[a + 1],
    b[a + TRAIL_FLOATS + 2] - b[a + 2]);
}

/** How much taller a mote is than it is wide, which is the shape's share of the reading. */
/** @param {Float32Array} b @returns {number} */
function aspect(b) {
  const a = 0;
  const far = 5 * TRAIL_FLOATS;
  const tall = Math.hypot(b[far] - b[a], b[far + 1] - b[a + 1], b[far + 2] - b[a + 2]);
  return tall / span(b);
}

/** The last written mote's width in screen pixels, which is the number the law is about: metres are
 * what the geometry has to do to get there, and a mote that has risen 120 m is further away. */
/** @param {Float32Array} b @returns {number} */
function pxSize(b) {
  const c = centre(b);
  return span(b) * PX / Math.hypot(c[0] - eye[0], c[1] - eye[1], c[2] - eye[2]);
}

// Sink everywhere: nothing at all. This is the whole design decision, asserted.
const sinking = new Trail();
fly(sinking, 60, 1 / 60, -1.1, 0);
sinking.prune(60);
assert.ok(sinking.n > 20, 'the sink flight should still hold track');
assert.equal(sinking.fill(buf, eye, PX, 60, W, wind()), 0, 'sink was painted');

// Lift: one mote per sample, with alpha in the ramp's range and never above opaque.
const rising = new Trail();
fly(rising, 60, 1 / 60, 1.4, 0);
rising.prune(60);
const nv = rising.fill(buf, eye, PX, 60, W, wind());
assert.ok(nv > 0, 'a minute of +1.4 m/s drew nothing');
assert.equal(nv, rising.n * 6, `${nv} vertices were drawn from ${rising.n} samples of lift`);
assert.ok(nv * TRAIL_FLOATS <= TRAIL_VERTS, 'the marking asked for more than its buffer holds');
// The corners are what the fragment shader sands into a round mote, so they have to be the four
// corners of a square and nothing else. Written as a set because the winding is the shader's business.
const corners = new Set();
for (let i = 0; i < nv * TRAIL_FLOATS; i += TRAIL_FLOATS) {
  const a = buf[i + 6];
  assert.ok(a > 0 && a <= 1, `vertex ${i / TRAIL_FLOATS} has alpha ${a}`);
  corners.add(`${buf[i + 7]},${buf[i + 8]}`);
  for (const j of [0, 1, 2]) {
    assert.ok(Number.isFinite(buf[i + j]), 'the marking has a vertex at infinity');
  }
}
assert.deepEqual([...corners].sort(), ['-1,-1', '-1,1', '1,-1', '1,1'],
  `the mote's corners were ${[...corners].join(' ')}, which is not a square`);

// --- that the air goes on moving -----------------------------------------------------------
//
// A mote marks a parcel of air, and the parcel does not stop where the glider passed through it. The
// law is the model's own: sideways at the wind for the height it was read at (the same profile that
// leans the thermals), and up at the rate the variometer printed there. Two numbers the player can
// already read on the panel, spent on where the mark goes -- which is what makes this a memory of the
// airmass rather than a line drawn on the sky.

{
  // Recorded at the origin reading +1 m/s, drawn a minute later in a 4 m/s wind toward +x, -z.
  const n = one(1).fill(buf, eye, PX, 60, W, wind(4, -2));
  assert.equal(n, 6, 'a mote is not a quad');
  const at = centre(buf);
  assert.ok(Math.abs(at[0] - 240) < 1e-3, `a minute of 4 m/s drifted the mote to x ${at[0]}`);
  assert.ok(Math.abs(at[1] - 960) < 1e-3, `a minute of +1 m/s climbed it to ${at[1]} m from 900 m`);
  assert.ok(Math.abs(at[2] + 120) < 1e-3, `a minute of -2 m/s drifted it to z ${at[2]}`);
}
// Nothing has happened yet at the moment of measurement: the mote starts exactly where the reading
// was taken, or the record would be inventing a drift the wind did not give it.
{
  const here = { x: 0, alt: 900, z: -400 };
  const n = one(1, here, 0).fill(buf, eye, PX, 0, W, wind(4, -2));
  assert.equal(n, 6);
  assert.deepEqual(centre(buf), [0, 900, -400], 'a fresh mote was already somewhere else');
}
// The wind is read at the height the lift was found at, not at one height for the whole memory, and
// the gradient is the day's: 9 m/s at 900 m against 4.5 m/s at 450 m.
{
  const n = one(1, { x: 0, alt: 450, z: 0 }, 0)
    .fill(buf, eye, PX, 40, W, (alt) => ({ x: alt / 100, z: 0 }));
  assert.equal(n, 6);
  assert.ok(Math.abs(centre(buf)[0] - 180) < 1e-3,
    `${centre(buf)[0]} m of drift at 450 m in a 4.5 m/s wind`);
}
// A stronger reading travels further up in the same minute, which is the only way the memory can
// show a core as the thing that moved most.
{
  const still = wind(0, 0);
  one(0.2).fill(buf, eye, PX, 100, W, still);
  const low = centre(buf)[1];
  one(2).fill(buf, eye, PX, 100, W, still);
  assert.ok(centre(buf)[1] - low > 100, `+2 m/s reached ${centre(buf)[1]} m in a minute against `
    + `+0.2 m/s at ${low} m, so the memory cannot show a core as the air that moved most`);
}

// --- that it can be seen at all ------------------------------------------------------------
//
// The first version of this marking was written into the frame and invisible: pale cream at the
// strength's own alpha, which for the +0.26 m/s the flown day actually offered was 0.11 of a
// fraction, and its samples demonstrably on screen. So legibility is a contract, tested:
//
//   - a live mote is never fainter than the floor, because the threshold is the message;
//   - the colour is warm at both ends of the reading, so the weak end cannot drift back to white.
// The deadband itself stays empty: at the threshold the marking draws *nothing*, which is what lets
// the floor below be a floor rather than a background.
{
  const t = one(TRAIL_LIFT);
  assert.equal(t.fill(buf, eye, PX, 4, W, wind()), 0, 'the deadband was painted');
}
for (const w of [0.1, 0.26, TRAIL_STRONG]) {
  const t = one(w);
  assert.ok(t.fill(buf, eye, PX, 4, W, wind()) > 0, `+${w} m/s drew nothing`);
  const a = buf[6];
  assert.ok(a >= 0.35, `+${w} m/s drew alpha ${a}, and a threshold under a third of opaque is not a`
    + ' message');
  const [r, g, b] = [buf[3], buf[4], buf[5]];
  assert.ok(r > g && g > b && r - b >= 0.4,
    `+${w} m/s drew (${r.toFixed(2)}, ${g.toFixed(2)}, ${b.toFixed(2)}), which is not amber`);
}
// Stronger air is the warmer, bigger, denser end of the same cue -- one colour language, said with
// two hands -- which is read by comparing two readings rather than hunting an endpoint.
/** @param {number} w @returns {{a: number, b: number, size: number}} */
function ink(w) {
  const n = one(w).fill(buf, eye, PX, 4, W, wind());
  let a = 0;
  let r = 0;
  let b = 1;
  for (let i = 0; i < n * TRAIL_FLOATS; i += TRAIL_FLOATS) {
    a = Math.max(a, buf[i + 6]);
    r = Math.max(r, buf[i + 3]);
    b = Math.min(b, buf[i + 5]);
  }
  return { a, r, b, size: pxSize(buf) };
}
const faint = ink(0.1);
const strong = ink(TRAIL_STRONG);
assert.ok(strong.a > faint.a, `+${TRAIL_STRONG} m/s drew alpha ${strong.a} against `
  + `${faint.a} for +0.1`);
// Hotter, not paler: the strong end gains red and loses blue. The first ramp ran the other way,
// towards a lighter cream as the air got better, which is how the marking came out looking like a
// legend on the picture instead of air in it.
assert.ok(strong.r > faint.r && strong.b < faint.b, `the strong end drew (${strong.r.toFixed(2)},`
  + ` ${strong.b.toFixed(2)}) against the weak end's (${faint.r.toFixed(2)}, ${faint.b.toFixed(2)}),`
  + ' which is not a ramp towards amber');
assert.ok(strong.size > faint.size, `+${TRAIL_STRONG} m/s drew a ${strong.size} px mote against the`
  + ` weak end's ${faint.size}, so size says nothing about the reading`);

// And the shape carries it too: rising air makes a taller mark, and still air's mote is round.
{
  // Marginal rather than nothing: +0.05 m/s is under `TRAIL_INK` and draws no mote at all, which is
  // the deadband doing its job, so the round end of the shape has to be read at +0.15.
  assert.equal(one(0.05).fill(buf, eye, PX, 4, W, wind(0, 0)), 0, '+0.05 m/s drew a mote');
  assert.equal(one(0.15).fill(buf, eye, PX, 4, W, wind(0, 0)), 6, '+0.15 m/s drew nothing');
  const weak = aspect(buf);
  one(TRAIL_STRONG).fill(buf, eye, PX, 4, W, wind(0, 0));
  const tall = aspect(buf);
  assert.ok(Math.abs(weak - 1) < 0.05, `a mote for +0.15 m/s is ${weak.toFixed(2)} times as tall as`
    + ' it is wide, and that air is barely rising');
  assert.ok(tall > 1.4, `+${TRAIL_STRONG} m/s left a mote only ${tall.toFixed(2)} times as tall as`
    + ' it is wide, so the shape says nothing about the lift');
}

// An old memory goes out on both numbers at once, and never steps: the same reading a minute and a
// half younger is fainter and smaller, and the weakest mote the marking will ever show is still a dot
// rather than a subpixel.
{
  const aged = one(1, { x: 0, alt: 900, z: 0 }, 0);
  aged.fill(buf, eye, PX, 10, W, wind(0, 0));
  const young = { a: buf[6], size: pxSize(buf) };
  aged.fill(buf, eye, PX, 120, W, wind(0, 0));
  const middle = { a: buf[6], size: pxSize(buf) };
  assert.ok(middle.a < young.a && middle.size < young.size, 'age took neither alpha nor size away');
  // The oldest sample still drawn at all: `life` reaches zero at `TRAIL_SECONDS`, so just inside it
  // the mote has to be findable, because that is the frame where the copy says it is forgetting.
  aged.fill(buf, eye, PX, TRAIL_SECONDS - 0.5, W, wind(0, 0));
  const px = pxSize(buf);
  assert.ok(px >= 0.2 * W, `a mote about to go out is ${px.toFixed(1)} px, under a fifth of the cue`);
}

// Constant size in pixels rather than in metres: the renderer hands over device pixels and the mote
// solves them into metres at its own range, so a mote two kilometres out is a big square that covers
// the same number of pixels as a small one at hand. Range is allowed to take the *contrast* away, in
// the shader's fog, and nothing else.
{
  // Measured with no age, so the mote is exactly where it was read and its range is arithmetic.
  /** @param {number} d @param {number} [sizePx] @returns {number} the mote's width in pixels */
  const pxAt = (d, sizePx = W) => {
    one(TRAIL_STRONG, { x: d, alt: 900, z: 0 }, 0).fill(buf, eye, PX, 0, sizePx, wind(0, 0));
    return pxSize(buf);
  };
  assert.ok(Math.abs(pxAt(100) - W) < 0.01, `a mote at 100 m spans ${pxAt(100).toFixed(2)} px`);
  assert.ok(Math.abs(pxAt(2000) - W) < 0.01,
    `a mote at 2 km spans ${pxAt(2000).toFixed(2)} px, so the marking holds metres`);
  assert.ok(Math.abs(pxAt(100, W * 2) / pxAt(100) - 2) < 1e-6,
    `twice the diameter asked for came out ${(pxAt(100, W * 2) / pxAt(100)).toFixed(2)}x`);
}

console.log(`trail: ${straight.n} samples per 450 m, sink draws nothing, lift draws ${nv / 6}`
  + ` motes at alpha ${buf[6].toFixed(2)} and ${strong.size.toFixed(1)} m across, a minute of +1 m/s`
  + ` in a 4 m/s wind puts a mote 240 m downwind and 60 m up, and the cue is ${W} px at 100 m and at`
  + ` 2 km`);
