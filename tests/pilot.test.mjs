/*
 * What the opponent is allowed to know.
 *
 * The sailplane racing the player is `src/pilot.js`, the same function `tools/pilot.mjs` times and
 * `tools/capture.mjs` photographs. Whether it flies *well* is measured on flown days, in a browser,
 * against a clock; what this file holds is the boundary, which is the part the race depends on and
 * the part a canvas cannot see:
 *
 *   - it is a pure function of four arguments and touches no global, because the tools stringify it
 *     into a page and the game calls it directly, and either way something outside its arguments
 *     would be a second channel of knowledge;
 *   - a pilot whose book says instruments is not moved by clouds it was handed. The rival is flown
 *     on that book, so this is the check that it cannot be given a view of the sky by accident;
 *   - it reads nothing that the panel does not print: every `state.x` it reaches for has to be in
 *     the readout `legState` builds, which is the same object the player's own `state()` is made of;
 *   - and two pilots over the same run of instruments write the same sticks, which is what lets a
 *     README quote one time for both.
 */
import assert from 'node:assert/strict';
import { fly, pilotBook } from '../src/pilot.js';

/**
 * The readout `legState` in `app.js` builds, written out rather than imported because `app.js` needs
 * a page. If the shape the pilot is handed grows, this grows with it -- and the review of that
 * diff is the review of what the opponent is being told.
 */
/** @param {Record<string, number>} over @returns {Record<string, number>} */
const panel = (over) => ({
  x: 0, z: 0, alt: 1200, agl: 900, ias: 103, tas: 28.6, vz: 0.4, bank: 0, heading: 1.2,
  flySpeed: 103, markBearing: 0.2, need: -300, ...over,
});

const book = pilotBook({ aspect: 1440 / 900, tick: 0.25, sky: false });
const skyBook = pilotBook({ aspect: 1440 / 900, tick: 0.25, sky: true });
/** One cumulus, 3 km out and half a screen to the left, in the units `cloudFrame` reports. */
const clouds = [{ x: -0.4, y: 0.1, r: 300, top: 1900, opacity: 0.9, feed: 1, distance: 3000 }];

// --- the boundary itself -------------------------------------------------
const src = fly.toString();
assert.equal(fly.length, 4,
  `the pilot takes four arguments (state, book, memory, sightings) and takes ${fly.length}`);
// Property access on a global, not the word: the policy's own comments say "each window of
// variometer", and a test that fires on prose teaches nobody anything.
assert.ok(!/(?:\bwindow\b|\bglobalThis\b)\s*[.[]/.test(src),
  'the pilot names no global: it is stringified into a page by the tools, so anything it could read '
  + 'besides its arguments would be knowledge the player does not have');
assert.ok(!/\bMath\.random\b/.test(src),
  'the pilot draws no random numbers: two of them over one run of instruments write one flying');

// --- an instruments-only pilot cannot be handed the sky ------------------
// The state that makes the cloud branch live: short of the turnpoint (so the height in hand does
// not pay for the leg), reading nothing, with a cloud inside the band a pilot would fly to.
const dry = panel({ agl: 900, need: 600, vz: 0.05 });
assert.deepEqual(fly(dry, book, {}, []), fly(dry, book, {}, clouds),
  'a pilot flying on instruments steered differently because it was shown a cloud');
// ...and the same two calls on the sky-reading book have to differ, or the assertion above is
// comparing two things that never read the list and proves nothing about either of them.
assert.notDeepEqual(fly(dry, skyBook, {}, []), fly(dry, skyBook, {}, clouds),
  'the sky-reading book was given a cloud in the band it flies to and did not notice: the '
  + 'instruments-only equality above would be passing for the wrong reason');

// --- it reads only the panel --------------------------------------------
const reads = [...new Set([...src.matchAll(/\bstate\.([A-Za-z]\w*)/g)].map((m) => m[1]))];
assert.ok(reads.length >= 8,
  `only ${reads.length} instrument${reads.length === 1 ? '' : 's'} scanned out of the policy, which `
  + 'means the policy stopped reading `state.` rather than that it started reading less');
const shown = Object.keys(panel({}));
for (const key of reads) {
  assert.ok(shown.includes(key),
    `the pilot reads state.${key}, which the panel does not print -- so it knows something the `
    + 'player cannot look up');
}

// --- one run of instruments, one flying ---------------------------------
/** @returns {Array<Record<string, number>>} */
const run = (mem) => {
  const out = [];
  for (let i = 0; i < 240; i += 1) {
    out.push(fly(panel({
      agl: 900 + 260 * Math.sin(i / 11), alt: 1500 + 260 * Math.sin(i / 11),
      vz: 1.4 * Math.sin(i / 7), bank: 30 * Math.sin(i / 5), ias: 100 + 8 * Math.cos(i / 3),
      need: 400 * Math.sin(i / 23), markBearing: 0.5 * Math.sin(i / 17),
    }), book, mem, []));
  }
  return out;
};
assert.deepEqual(run({}), run({}), 'two pilots over one run of instruments wrote different sticks');
assert.ok(run({}).some((c) => c.mode === 'core'),
  'the run never once found lift worth circling in, so it tested the road and not the sky');

// --- its memory starts on its own first reading, not at zero -------------
const mem = {};
fly(panel({ agl: 1234, ias: 96 }), book, mem, []);
assert.equal(mem.seeded, true, 'the memory says plainly that it has been seeded');
assert.equal(mem.agl, 1234, 'its altimeter history starts where the aircraft actually was');
assert.equal(mem.ias, 96, 'and its airspeed history with it');
