/*
 * What the tone is allowed to claim: that the creep a player cannot see, they can hear.
 *
 * The whole reason an audio variometer exists is that pitch discrimination is far finer than digit
 * discrimination, so the claims here are about ratios, not about hz per se: a change the trend
 * calls a trend has to be a change an ear can follow, over the whole band a day actually flies
 * through. And because the day can be frozen by a screenshot, the pitch has to run on the model's
 * clock: a tone that kept sliding during a held frame would be a second clock outside the model,
 * which is the class of thing that has already broken posed frames in this organisation.
 */
import assert from 'node:assert/strict';
import { Tone, TONE_TAU, toneHz } from '../src/tone.js';

// --- the mapping ------------------------------------------------------------------------------
const READINGS = [];
for (let w = -3; w <= 5.001; w += 0.05) READINGS.push(Number(w.toFixed(2)));
let last = -Infinity;
for (const w of READINGS) {
  const hz = toneHz(w);
  // The band is the claim, not a constant imported from the module: a sine this side of 1.3 kHz is
  // what a phone loudspeaker and a laptop both render without the pitch itself becoming harsh.
  assert.ok(hz >= 180 && hz <= 1300,
    `${w} m/s is pitched at ${hz.toFixed(0)} Hz, outside the band a phone can render at a sensible volume`);
  assert.ok(hz >= last, `the pitch fell as the air rose, between ${w - 0.05} and ${w} m/s`);
  last = hz;
}
// Strictly rising wherever the day goes: the clamps only exist for air nobody soars in.
for (let w = -1.5; w < 3.4; w += 0.05) {
  assert.ok(toneHz(w + 0.05) > toneHz(w),
    `${w} m/s and ${w + 0.05} m/s are pitched identically, so the tone cannot hear that much air`);
}
// The load-bearing pair. A held tone's just-noticeable difference is a few parts in a thousand, so
// the smallest thing `trend.js` will call a trend -- 0.02 m/s, its own deadband -- has to clear it,
// and the thing a player feels over a few seconds -- 0.05 -- has to clear it comfortably.
for (const [step, floor, name] of [[0.02, 0.003, 'the deadband'], [0.05, 0.01, 'a breath']]) {
  let worst = Infinity;
  let worstAt = 0;
  for (let w = -1.5; w < 3.4; w += 0.05) {
    const ratio = Math.abs(toneHz(w + step) - toneHz(w)) / toneHz(w);
    if (ratio < worst) {
      worst = ratio;
      worstAt = w;
    }
  }
  assert.ok(worst >= floor,
    `a ${step} m/s change is ${name} to the trend and only ${(worst * 100).toFixed(2)} per cent of a`
    + ` pitch at ${worstAt.toFixed(2)} m/s, which is below what an ear follows`);
}

// Air nobody soars in is held at the ends of the band rather than sent past it.
assert.equal(toneHz(9), toneHz(6), 'the pitch still climbs past the top of its band');
assert.equal(toneHz(-9), toneHz(-6), 'the pitch still falls past the bottom of its band');

// --- the smoothing, on the day's clock ---------------------------------------------------------
const tone = new Tone();
assert.equal(tone.enabled, false, 'the game asks for sound before anybody has asked for it');
tone.set(0, 0);
tone.set(2, 0);
assert.equal(tone.w, 0, 'the pitch moved with no time on the model clock -- a frozen day must not slide');
tone.set(2, TONE_TAU);
assert.ok(Math.abs(tone.w - 2 * (1 - Math.exp(-1))) < 1e-9,
  `one time constant moved the pitch to ${tone.w.toFixed(3)} of the way to +2 m/s`);
for (let t = TONE_TAU; t < 12; t += 1 / 60) tone.set(2, t);
assert.ok(Math.abs(tone.w - 2) < 0.01,
  `twelve seconds at +2 m/s left the smoothed reading at ${tone.w.toFixed(3)}`);
// And a frame that goes backwards in the day's time cannot drive the filter with a negative dt.
const back = new Tone();
for (let t = 0; t < 20; t += 0.25) back.set(1, t);
assert.ok(Math.abs(back.w - 1) < 0.01, `settled at ${back.w.toFixed(3)} rather than +1 m/s`);
back.set(-2, 15);
assert.equal(back.w, 1, 'the day running backwards moved the pitch');
// A new day starts the pitch from still air and keeps the player's answer.
const kept = new Tone();
kept.enabled = true;
for (let t = 0; t < 10; t += 0.25) kept.set(2.5, t);
kept.reset();
assert.equal(kept.w, 0, 'the launch tone started from the height the last day ended in');
assert.equal(kept.at, null, 'reset left the filter holding the old clock');
assert.equal(kept.enabled, true, 'a new day switched the sound the player asked for off');

// No browser, no sound, no exception: the button says so instead.
const mute = new Tone();
mute.enable();
assert.equal(mute.running, false, 'a node process started an oscillator');
assert.ok(/window/.test(mute.reason ?? ''),
  `the refusal is not explained: ${String(mute.reason)}`);
mute.set(1.5, 1);
assert.equal(mute.enabled, true, 'a browser without audio also lost the player\'s choice');

console.log('tone: 520 Hz at rest and exponential, so the trend\'s own 0.02 m/s is at least 0.3 per'
  + ' cent of pitch anywhere between -1.5 and +3.4 m/s, and the smoothing runs on the day, not the wall');
