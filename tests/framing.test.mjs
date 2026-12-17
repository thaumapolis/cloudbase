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
import { readFileSync } from 'node:fs';
import { GRAZE_MIN, LIFT_OF_RISE, TANX_MIN, VIEW, berthOffset, eyeOffset, framing,
  SPAN, TIP, wingView } from '../src/cam.js';
import { MAX_BANK } from '../src/glider.js';
import { frameFit } from '../tools/framefit.mjs';

// --- the other glider is released inside the narrowest frame the game supports --------------
//
// The release is the one moment the race can be *seen* rather than read off a line of text, and a
// phone held upright sees 33 degrees across. An aircraft 90 degrees off the nose there -- which is
// where one released level with you, beside you, actually is -- is not off the edge of the picture
// by a little: it is off it for the first three minutes, and the opponent is a number. So the
// offset is checked as an angle, against the tightest sweep `cam.js` will ever hand a player, with
// room for the heading lag that swings the frame. The constants are read out of `src/app.js`
// because it cannot be imported without a page; `tests/flight.test.mjs` reads the card the same way.
{
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const ahead = Number(app.match(/const RIVAL_AHEAD = ([\d.]+)/)?.[1]);
  const side = Number(app.match(/const RIVAL_SIDE = ([\d.]+)/)?.[1]);
  assert.ok(Number.isFinite(ahead) && Number.isFinite(side) && ahead > 0,
    'the other glider no longer has two numbers to be released by in src/app.js');
  const tangent = side / ahead;
  const sweep = (Math.atan(TANX_MIN) * 180) / Math.PI;
  assert.ok(tangent < TANX_MIN * 0.6,
    `the other glider is released ${((Math.atan(tangent) * 180) / Math.PI).toFixed(1)} degrees off`
    + ` the nose, and a phone held upright sweeps ${sweep.toFixed(1)}: the race would start out of`
    + ' frame on the shape of screen that needs it most');
}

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
const DEG = Math.PI / 180;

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
    // Level, the aircraft is held to the budget the rig was solved against. Banked, the wing stands
    // up toward the top and bottom corners -- which is how the bank is read -- so it may spend the
    // margin the budget left, but not all of it.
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

// The wing must keep a face at every attitude the controls hold, and the eye must not visit half the
// sky to get it. Both halves are checked because the defect that shipped satisfied them one at a time:
// a rig that hangs `rise` above the ship and `side` out to one side meets the wing's own plane at
// atan(rise / side) -- 27.9 degrees of bank, and a 3 degree cruise glide brings that down to about 20
// -- where the whole wing comes back as a dark hairline; and the law that was written to cure it slid
// the eye 1.5 offsets across the flight line by 20 degrees of bank in one turn direction only, which
// read as the camera losing the aircraft.
//
// The sweep therefore covers bank, flight-path angle, viewport and camera, and holds five things:
//
//   - `graze` at or above `GRAZE_MIN` wherever the berth is still on the sunlit side of the wing, and
//     a *crossing* rather than a plateau where it is not: the plane sweeps through the berth at about
//     `atan(RISE_OF_SIDE)` of bank on the side the eye hangs on, no camera behind and to one side of a
//     15 m wing holds a face through that for less travel than the frame is worth, and what the frame
//     owes instead is to be thin for a moment and then read again on the belly. So the angle is held
//     to the floor out to 15 degrees of bank, and the width of the flat band is what is bounded
//     beyond it;
//   - the law's own reported angle agreeing with that measurement, which is the check that would have
//     caught both of the sign errors this rig has had -- a berth swung by half a circle and a wing
//     rolled the other way round each look plausible in the algebra and put the eye under the wing;
//   - the eye meeting the flight line at an angle, because the other way to buy a grazing angle is to
//     stand where the wing, the tailplane and the fin all arrive on top of one another, and the
//     aircraft stops being an aircraft;
//   - the wingtip inside the frame, because clearance bought by moving the eye is also a move of the
//     picture: the same sweep runs out of the bottom edge on a 21:9 monitor at 48 degrees of bank if
//     the eye is allowed to climb for the angle without a limit;
//   - and the travel itself, including the promise that a turn the wing plane is moving *away* from
//     pays for itself: banked left, with the eye hanging left, the chase camera is measured never to
//     move more than 1.2 m, and the band below leaves it a metre and a half of room for a change to
//     the airframe before this has to be re-measured.
const GAMMAS = [-5.3, -3, 0, 1.4];
const SWEEP = [];
for (let bank = -MAX_BANK; bank <= MAX_BANK + 1e-9; bank += 5 * Math.PI / 180) {
  SWEEP.push(bank * 180 / Math.PI);
}
const CAMERAS = [['chase', 0], ['look-back', 1]];
let worstTravel = 0;
let worstLeftTravel = 0;
for (const [name, aspect] of VIEWPORTS) {
  for (const gamma of GAMMAS) {
    for (const [which, astern] of CAMERAS) {
      for (const bank of SWEEP) {
        const rig = framing(aspect);
        const eye = eyeOffset(rig, bank * DEG, gamma * DEG, 0, astern * Math.PI);
        const f = frameFit(aspect, bank, astern, gamma);
        assert.ok(Math.abs(f.graze - eye.graze * 180 / Math.PI) < 0.02,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees:`
          + ` the camera's law reports ${eye.graze.toFixed(3)} degrees and the projected mesh says`
          + ` ${f.graze.toFixed(3)}, so the frame is not the geometry the camera was solved against`);
        // The floor, held. Out to 15 degrees of bank the berth is still on the sunlit side of the
        // wing on every viewport and both cameras, so this is the geometry being asked for rather than
        // bought, and it is where the frame is measured against `GRAZE_MIN` itself.
        if (Math.abs(bank) <= 15) {
          assert.ok(f.graze >= GRAZE_MIN * 180 / Math.PI - 0.02,
            `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees:`
            + ` the eye sits ${f.graze.toFixed(1)} degrees above the wing plane, so the wing is`
            + ' edge-on and the one instrument the frame carries has no face left to show');
        }
        // While the berth is above the plane the eye may not sit nearer the flat of the wing than the
        // purse it was given can reach: the shortfall is bought, and a law that declined to buy it is
        // the failure this catches. Below the plane a different promise holds -- see the crossing
        // width after this loop -- because the climb would be buying a shallower belly.
        const free = wingView(berthOffset(rig, astern * Math.PI), bank * DEG, gamma * DEG, 0);
        const got = wingView([eye.x, eye.y, eye.z], bank * DEG, gamma * DEG, 0);
        if (free.perp >= 0) {
          const afford = Math.min(free.run * Math.tan(GRAZE_MIN),
            free.perp + LIFT_OF_RISE * rig.rise);
          assert.ok(got.perp >= afford - 0.02,
            `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees:`
            + ` the eye sits ${got.perp.toFixed(2)} m off the wing's plane where it can reach`
            + ` ${afford.toFixed(2)} m, so the camera has left a face it was given the travel for`);
        }
        // The three-quarter view is what makes the airframe read as an aircraft at all: an eye on the
        // flight line looks down the fuselage and the wing, tailplane and fin arrive as one cross of
        // hairlines. That is what the eye used to buy its angle with, and this is the line it crossed.
        const azimuth = Math.atan2(Math.abs(eye.x * -Math.sin(0) + eye.z * Math.cos(0)),
          Math.abs(eye.x)) * 180 / Math.PI;
        assert.ok(azimuth >= 15,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees:`
          + ` the eye meets the flight line at ${azimuth.toFixed(1)} degrees, so the aircraft is seen`
          + ' end-on and stops reading as an aircraft');
        assert.ok(f.reach <= 0.95,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees: a`
          + ` wingtip reaches ${f.reach.toFixed(3)} of the way to the frame edge, and buying the`
          + ' angle with eye movement must not be what pushes it out');
        // The fifth: which way the frame leans, read off the horizon this basis would paint rather
        // than off the basis. The frame does not roll, because a roll tips the horizon and the wing
        // by the same amount -- it buys no bank and spends the one reference the picture carries.
        // Two points 24 km out at the eye's own altitude lie in the horizon plane, so the line
        // between them is the horizon as painted. Worst on this sweep today: 1e-6 degrees; the band
        // is level as a person would call it, with a bank in it. No magnitude above could make this
        // check, which is how the frame came to lean 20 degrees -- one way or the other, depending
        // on which of two crossed bases built the up axis -- for most of the project's life.
        assert.ok(Math.abs(f.lean) <= 0.5,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees:`
          + ` the frame paints a horizon leaning ${f.lean.toFixed(1)} degrees, so the world is being`
          + ' turned with the aircraft instead of staying level for the bank to be read against');
        worstTravel = Math.max(worstTravel, eye.lift);
        if (bank < 0 && astern === 0) worstLeftTravel = Math.max(worstLeftTravel, eye.lift);
      }
    }
  }
}
// The eye may spend its own geometry chasing the wing's plane and no more: `side` and `rise` are what
// it was built with, and anything beyond them is a camera that has left the aircraft it was assigned.
assert.ok(worstTravel <= Math.hypot(framing(390 / 844).side, framing(390 / 844).rise) + 2.5,
  `the eye travels ${worstTravel.toFixed(1)} m from its berth somewhere in the bank range, which is`
  + ' further than the rig itself');
assert.ok(worstLeftTravel <= 2.5,
  `a left-hand turn moves the chase eye ${worstLeftTravel.toFixed(1)} m at its worst; the plane drops`
  + ' away from an eye hanging on the left, so there is nothing for the camera to chase');

// The camera's own smoothing is what keeps the picture steady -- `camStep` chases whatever berth it is
// told at 6 per second -- so the only way the frame can jump is a berth that moves faster than the
// bank does. Measured a degree at a time over these viewports, both cameras and the flight paths the
// model flies, the worst is 1.1 m per degree, where the sideways purchase is bought at the steepest
// part of the ramp; the band is that with room for a re-tuned airframe, and a step in the law would
// land an order of magnitude outside it.
let worstStep = 0;
let stepAt = '';
// How wide the flat of the wing is, in degrees of bank, at each viewport, camera and flight path:
// the crossing is allowed, a plateau is not. Measured a degree at a time -- at 5 the band would be
// counted in notches.
let widest = 0;
let widestAt = '';
for (const [name, aspect] of VIEWPORTS) {
  for (const gamma of GAMMAS) {
    for (const [which, astern] of CAMERAS) {
      const rig = framing(aspect);
      let prev = eyeOffset(rig, -MAX_BANK, gamma * DEG, 0, astern * Math.PI);
      let run = 0;
      for (let bank = -MAX_BANK + DEG; bank <= MAX_BANK + 1e-9; bank += DEG) {
        if (Math.abs(eyeOffset(rig, bank, gamma * DEG, 0, astern * Math.PI).graze) < 3 * DEG) {
          run += 1;
          if (run > widest) {
            widest = run;
            widestAt = `${name} ${which}, flight path ${gamma} degrees, centred about `
              + `${(bank * 180 / Math.PI).toFixed(0)} degrees of bank`;
          }
        } else {
          run = 0;
        }
        const eye = eyeOffset(rig, bank, gamma * DEG, 0, astern * Math.PI);
        const step = Math.hypot(eye.x - prev.x, eye.y - prev.y, eye.z - prev.z);
        if (step > worstStep) {
          worstStep = step;
          stepAt = `${name} ${which} at ${(bank * 180 / Math.PI).toFixed(0)} degrees of bank,`
            + ` flight path ${gamma} degrees`;
        }
        prev = eye;
      }
    }
  }
}
// 3 degrees of graze is where the render study said a wing stops being a wing and becomes a wire.
// Seven degrees of bank is what the crossing measures today, which is the time it takes to roll from
// a cruise into a thermal turn; twice that would mean the frame was edge-on over a whole attitude
// band rather than on its way through one.
assert.ok(widest <= 14,
  `the wing is within 3 degrees of edge-on for ${widest} degrees of bank (${widestAt}), which is an`
  + ' attitude the player holds rather than a crossing the camera passes through');
assert.ok(worstStep <= 1.5,
  `the berth moves ${worstStep.toFixed(2)} m for one degree of bank (${stepAt}), which is faster than`
  + ' the eye can be chased after: the camera would read as a jump rather than a move');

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
  + ` aircraft, and ${SWEEP.length} banks x ${GAMMAS.length} flight paths x ${CAMERAS.length}`
  + ` cameras hold a face to 15 degrees of bank and cross the flat of the wing over ${widest}`
  + ` degrees of it -- worst eye travel ${worstTravel.toFixed(1)} m,`
  + ` ${worstLeftTravel.toFixed(1)} m of it in a left turn, and no more than `
  + `${worstStep.toFixed(2)} m for one degree of bank (${stepAt})`);
