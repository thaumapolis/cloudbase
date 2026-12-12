/*
 * The aircraft has to be in the picture, on every screen shape it can be looked at on.
 *
 * This is the check that did not exist when a rig tuned on a 16:9 monitor put the sailplane
 * entirely off the right edge of a phone held upright: every number in the readout was correct and
 * the frame was not. `tools/framefit.mjs` projects the ship's own wingtips with the renderer's own
 * matrices, so this asserts the geometry that gets painted rather than a description of it.
 *
 * The bands are the framing budget with room for what the budget cannot see: the camera lags the
 * heading, and a thermal turn is flown, not held.
 */
import assert from 'node:assert/strict';
import { framing, SPAN, TIP } from '../src/cam.js';
import { frameFit } from '../tools/framefit.mjs';

const VIEWPORTS = [
  ['phone upright 390x844', 390 / 844],
  ['phone upright 412x915', 412 / 915],
  ['tablet upright 800x1280', 800 / 1280],
  ['square 700x700', 1],
  ['laptop 1440x900', 1440 / 900],
  ['monitor 1920x1080', 16 / 9],
  ['phone sideways 844x390', 844 / 390],
  ['ultrawide 3440x1440', 21 / 9],
];
const BANKS = [0, 25, -45, 60];

for (const [name, aspect] of VIEWPORTS) {
  for (const bank of BANKS) {
    const f = frameFit(aspect, bank);
    assert.ok(f.reach <= 0.98,
      `${name} at ${bank} degrees of bank: a wingtip sits at ${f.reach.toFixed(3)} of the`
      + ' half-width, so the wing is leaving the frame');
    // Measured across these viewports and banks: the centre sits no further out than 0.54, the
    // furthest wingtip no further than 0.85, and the span never falls below 0.15 of the frame
    // width. Each band is the design budget with the room the lag needs, not a number that merely
    // happens to be above today's -- the rig that shipped until today put the centre at 1.06 on a
    // portrait phone, and this is the line it crosses.
    const fromCentre = Math.hypot(f.centre.x, f.centre.y);
    assert.ok(fromCentre <= 0.62,
      `${name} at ${bank} degrees of bank: the ship sits ${fromCentre.toFixed(3)} of the way`
      + ' from the centre of the frame to its edge, which is not where it belongs');
    // Level, the aircraft is held to the budget the rig was solved against. Banked, the frame
    // rotates the wing toward the top and bottom corners -- which is the point of rolling with it
    // -- so it may spend the margin the budget left, but not all of it.
    const limit = bank === 0 ? 0.9 : 0.95;
    assert.ok(f.reach <= limit,
      `${name} at ${bank} degrees of bank: a wingtip reaches ${f.reach.toFixed(3)} of the way to`
      + ` the frame edge, and ${limit} is the most it is allowed`);
    // The wing is the instrument: bank is read off it, so it has to occupy real pixels.
    assert.ok(f.span >= 0.14,
      `${name} at ${bank} degrees of bank: a wingspan ${f.span.toFixed(3)} of the frame width is`
      + ' too small to read the bank from');
  }
}

// Level flight: the framing is meant to hold the ship at the same place in the picture whatever
// the viewport is. That invariance is the whole point of solving the rig instead of choosing it.
const places = VIEWPORTS.map(([name, aspect]) => {
  const f = frameFit(aspect, 0);
  assert.ok(!Number.isNaN(f.centre.x) && !Number.isNaN(f.centre.y), `${name}: NaN framing`);
  return { name, x: f.centre.x, y: f.centre.y };
});
const xs = places.map((p) => p.x);
const ys = places.map((p) => p.y);
assert.ok(Math.max(...xs) - Math.min(...xs) < 0.05,
  `the ship drifts ${(Math.max(...xs) - Math.min(...xs)).toFixed(3)} across the frame width`
  + ` between viewports: ${places.map((p) => `${p.name} ${p.x.toFixed(2)}`).join(', ')}`);
assert.ok(Math.max(...ys) - Math.min(...ys) < 0.05,
  `the horizon moves ${(Math.max(...ys) - Math.min(...ys)).toFixed(3)} of the frame height`
  + ' between viewports, so turning the phone moves the instrument');

// The budget is what the rig actually spends: the far tip may not exceed what the frame allows,
// and the span has to be the share it was promised wherever the frame is wide enough to pay it.
for (const [, aspect] of VIEWPORTS) {
  const f = framing(aspect);
  const fit = frameFit(aspect, 0);
  assert.ok(fit.reach <= TIP + 0.12, `the frame spends more than its ${TIP} budget on the aircraft`);
  assert.ok(f.back >= 30 && f.ahead >= 0 && f.ahead <= 45,
    `rig out of range at aspect ${aspect}: back ${f.back.toFixed(1)} ahead ${f.ahead.toFixed(1)}`);
  // And no frame gets an aircraft so large it is leaving the picture: the span is bought with
  // distance, and distance is what keeps it inside.
  assert.ok(fit.span <= 0.55,
    `aspect ${aspect.toFixed(2)} shows a wingspan ${fit.span.toFixed(3)} of the frame width,`
    + ' which is the aircraft crowding the shot rather than flying in it');
}
const portrait = frameFit(390 / 844, 0).span;
const monitor = frameFit(16 / 9, 0).span;
assert.ok(portrait > monitor,
  `a portrait phone shows a ${portrait.toFixed(3)} wingspan against a monitor's ${monitor.toFixed(3)}`
  + ' -- the narrow frame is supposed to buy its span back with distance');
assert.equal(SPAN, 15, 'the budget is sized on the mesh; if the ship changed span, retune it here');

console.log(`framing: ${VIEWPORTS.length} viewports x ${BANKS.length} banks hold the whole aircraft`);
