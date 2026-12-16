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
import { MAX_BANK } from '../src/glider.js';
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

// The eye must never end up in the wing's own plane. This is the defect the four banks above let
// through: a rig that hangs `rise` above the ship and `side` out to one side of it meets the plane
// at atan(rise / side) -- 27.9 degrees of bank on a monitor, 30.8 on a portrait phone, whose field
// opens and takes the ratio with it. Through a few degrees either side of that the whole wing is
// seen at a grazing angle and comes back as a dark hairline, and 28 degrees is not an extreme: it
// is where a thermal is flown. Measured over the range the controls hold, the rig that shipped spent
// every bank from 8 upward under this band, with |graze| below 3 degrees from bank 23 to 33 and a
// sign flip to the underside at 28.4. The rig that replaces it slides the eye to the inside of the
// turn, and its worst angle anywhere in the range -- both cameras, eight viewports -- is 11.0
// degrees: one face, the sunlit one.
//
// What the band does not pin is how fast the cross happens: a law taking 60 degrees to cross passes
// it, because it spends the crossing bank near the flight line, where the eye is above the plane
// whichever way the wing is tilted. `CROSS_BANK` is a composition choice, not a geometric one, and
// it is checked by looking at the frames.
//
// Both cameras are swept, because LOOK BACK turns the berth through half a circle and the eye ends up
// over the right wing: the first version of the slide read the bank plainly, and a photograph of
// three laws at five attitudes each showed it curing the chase view while leaving the look-back view
// edge-on at bank -28 and making bank +28 edge-on too. Symmetry here is the assertion that the sign
// was taken from the eye and not from the ship.
const SWEEP = [];
for (let bank = -MAX_BANK; bank <= MAX_BANK + 1e-9; bank += 5 * Math.PI / 180) {
  SWEEP.push(bank * 180 / Math.PI);
}
const CAMERAS = [['chase', 0], ['look-back', 1]];
for (const [name, aspect] of VIEWPORTS) {
  for (const [which, astern] of CAMERAS) {
    for (const bank of SWEEP) {
      const f = frameFit(aspect, bank, astern);
      assert.ok(f.graze >= 10,
        `${name} ${which} at ${bank.toFixed(1)} degrees of bank: the eye sits`
        + ` ${f.graze.toFixed(1)} degrees above the wing plane, so the wing is edge-on and the one`
        + ' instrument the frame carries has no face left to show');
      // The eye now moves sideways with the bank, so this holds the wing inside the frame at every
      // attitude rather than at the four the block above samples.
      assert.ok(f.reach <= 0.95,
        `${name} ${which} at ${bank.toFixed(1)} degrees of bank: a wingtip reaches`
        + ` ${f.reach.toFixed(3)} of the way to the frame edge, and the slide must not be what`
        + ' pushes it out');
    }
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

console.log(`framing: ${VIEWPORTS.length} viewports x ${BANKS.length} banks hold the whole`
  + ` aircraft, and ${SWEEP.length} banks x ${CAMERAS.length} cameras keep a face on the wing`);
