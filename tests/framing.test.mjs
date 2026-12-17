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
import { TANX_MIN, VIEW, eyeOffset, framing, SPAN, TIP } from '../src/cam.js';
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

// The horizon must not move when the aircraft rolls, and the wing must still read. Both halves are
// checked because the two defects traded against each other for a whole project: a rig that hangs
// `rise` above the ship and `side` out to one side meets the wing's own plane at
// `atan(RISE_OF_SIDE)` -- 27.9 degrees, and the same 27.9 at every point in the polar now that the
// back leg lies along the flight path rather than along the horizon -- where the wing
// comes back thin; and the law written to cure it climbed the eye by 5.3 m and moved the painted
// horizon 156 px up a 900 px frame, in one turn direction only. The first is a wing. The second is
// the game's only instrument being knocked about by the stick.
//
// The sweep covers bank, flight-path angle, viewport and camera, and holds five things:
//
//   - the painted horizon sitting at the same height in the frame at every bank, for both cameras and
//     every viewport. This is the promise the whole rig exists to keep: the horizon is what the bank
//     is read against, and the frame pivots on an aim 30 m from the eye, so half a metre of eye is
//     half a degree of world. It is measured off two points on the horizon plane projected with the
//     renderer's own matrices, and today it does not move by a representable amount;
//   - the wing's angle to the eye, in four parts, because the frame pivots on an aim 60 m from the eye
//     and no angle may be bought with eye movement: a face through level flight at every speed in the
//     polar; the *same* angle at a given bank whatever the flight path; a *crossing* rather than a
//     plateau where the wing plane sweeps through the berth, and no earlier than the bank a cruise turn
//     reaches; and the angle recovered on the belly past 60 degrees of bank;
//   - the law's own reported angle agreeing with that measurement, which is the check that would have
//     caught both of the sign errors this rig has had -- a berth swung by half a circle and a wing
//     rolled the other way round each look plausible in the algebra and put the eye under the wing;
//   - the eye meeting the flight line at an angle, because the other way to buy a grazing angle is to
//     stand where the wing, the tailplane and the fin all arrive on top of one another, and the
//     aircraft stops being an aircraft;
//   - the wingtip inside the frame, because `RISE_OF_SIDE` is bought with the ship's place in the
//     picture, and a taller eye pushes the wing further out at full bank.

// `observed 2026-12-17`, from renders of one wing at labelled attitudes: 0.2 and 4.2 degrees off the
// wing's own plane read as a wire, 6.2 as a thin thing that is still a wing, and from 10.2 upward the
// whole sunlit span is on it. Ten is the first of those that does not depend on how close you hold the
// phone, so it is the bar at full bank, where the eye is under the wing with the sky behind it.
const FULL_FACE_DEG = 10;
// The flight paths the game is actually flown at, from the instrument pilot's own days rather than
// from the trim table: 10,739 samples across days 1 and 2 put the median glide at -1.4 degrees (a
// 41.8:1 sailplane cannot do much else), the fifth percentile at -7 and -10, the steepest tenth of
// turning samples at -9 and -13, and the extremes at -23.6 and +16.5 in the trades between speed and
// height. The band below spans -13 to +7, which is everything the pilot holds rather than passes
// through. It used to be [-5.3, -3, 0, 1.4], a guess taken from one trim point, and the frame was
// solved against it: at the -10 degree glide the fifth percentile of day 2 flies, that law put the
// eye 3 m below where it thought it was and the wing with it.
const GAMMAS = [-13, -7, -1.4, 0, 7];
// Multiples of five, with both ends of the bank range on the grid, so that level flight and a round
// bank angle are actually visited. Sweeping from `-MAX_BANK` in notches of five never landed on
// either, which left the two assertions below keyed to those attitudes unreachable for a whole
// session: a band only measures if the grid contains the attitude the band is about.
const SWEEP = [-MAX_BANK * 180 / Math.PI];
for (let bank = -65; bank <= 65; bank += 5) {
  SWEEP.push(bank);
}
SWEEP.push(MAX_BANK * 180 / Math.PI);
const CAMERAS = [['chase', 0], ['look-back', 1]];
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
        // Level flight, at any point in the speed range. The berth's back leg lies along the flight
        // path, so the eye's clearance from the wing is `rise x cos gamma` and the angle stops being a
        // fact about the airspeed: measured worst over these five flight paths, eight viewports and
        // both cameras it is 10.8 degrees, which is the study's full face, and the best is 14.8. The
        // law this replaces measured the leg along the horizon and lost `back x sin gamma` of that
        // clearance -- 8.3 degrees level became 6.2 at a 4 degree glide, 3.0 at -12 and minus 5 at
        // -22, which is the eye under the wing with the aircraft flying level and the speed the glide
        // computer asked for. Held to the study's own angle rather than to a number of today's.
        if (bank === 0) {
          assert.ok(f.graze >= FULL_FACE_DEG,
            `${name} ${which} at level flight, flight path ${gamma} degrees: the wing is seen at`
            + ` ${f.graze.toFixed(1)} degrees off its own plane, below the angle the render study`
            + ' called a full face, so the instrument depends on the airspeed');
        }
        // The same claim as a difference rather than a floor: the wing has to meet the eye at the same
        // angle whether the aircraft is trimming at 78 km/h or diving at 200. Worst across the
        // envelope is 2.4 degrees between the -13 degree glide and the +7 climb, against 17.5 for the
        // law that read the leg off the horizon.
        const levelFace = frameFit(aspect, bank, astern, 0).graze;
        assert.ok(Math.abs(f.graze - levelFace) <= 2.5,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees: the`
          + ` wing meets the eye at ${f.graze.toFixed(1)} degrees there and ${levelFace.toFixed(1)} at`
          + ' level flight, so the same bank reads differently at different speeds');
        // The far side of the crossing. Past 60 degrees of bank the eye is under the wing and the
        // angle it meets the plane at grows again -- worst 12.9 degrees on the chase camera, 11.3 on
        // the look-back -- so the steep half of the range, where a thermal is actually circled, shows
        // a surface with the sky behind it rather than a hairline. Held to the study's own angle.
        if (Math.abs(bank) >= 60) {
          assert.ok(Math.abs(f.graze) >= FULL_FACE_DEG,
            `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees:`
            + ` the eye meets the wing plane at ${Math.abs(f.graze).toFixed(1)} degrees, so at the`
            + ' bank a thermal is flown at the instrument has no face left to show');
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
      }
    }
  }
}
// The first promise, and the reason this sweep exists. The horizon is the ruler: if it moves when the
// roll changes, the player cannot tell whether the aircraft or the world tilted -- and the panel,
// which stays square, says the world did not. Measured here per viewport and per camera, sweeping
// bank a degree at a time, the answer today is exact: the berth is the berth at any bank, so nothing
// in the frame moves. The band is one pixel of slack for a future law that orbits the eye -- which is
// what the law this replaced did, and it moved the horizon 0.17 of a half-height, eighty times over.
let horizonWorst = 0;
let horizonWorstAt = '';
{
  let worst = 0;
  let worstAt = '';
  for (const [name, aspect] of VIEWPORTS) {
    for (const gamma of GAMMAS) {
      for (const [which, astern] of CAMERAS) {
        let lo = Infinity;
        let hi = -Infinity;
        for (let bank = -MAX_BANK; bank <= MAX_BANK + 1e-9; bank += DEG) {
          const y = frameFit(aspect, bank * 180 / Math.PI, astern, gamma).horizonY;
          lo = Math.min(lo, y);
          hi = Math.max(hi, y);
        }
        if (worstAt === '' || hi - lo > worst) {
          worst = hi - lo;
          worstAt = `${name} ${which}, flight path ${gamma} degrees`;
        }
      }
    }
  }
  assert.ok(worst <= 0.001,
    `the painted horizon moves ${worst.toFixed(4)} of the frame's half-height across a bank sweep`
    + ` (${worstAt}), so the world is moving with the roll instead of staying put for the bank to be`
    + ' read against it');
  horizonWorst = worst;
  horizonWorstAt = worstAt;
}

// The other half of that instrument, and the reason it is not the same claim: the horizon *does* ride
// the flight path, because the eye goes with the aircraft instead of holding the line of sight level.
// Held to the measured shape of it -- it climbs as the glide steepens, worst 0.077 of a half-height in
// level flight, 0.12 at the median glide the days are flown at, 0.28 at -7 degrees, 0.46 at -13 -- and
// with it the promise that makes that a picture rather than a problem: the ship itself stays between
// minus 0.43 and minus 0.24 of a half-height across the whole envelope, so what rises past it is the
// ground and not the aircraft leaving the frame. An edit that fails here has changed what the frame
// says about descending, which is worth a deliberate look rather than a changed number.
{
  const byGamma = GAMMAS.map((gamma) => {
    let hi = -Infinity;
    let lo = Infinity;
    let centreHi = -Infinity;
    let centreLo = Infinity;
    for (const [, aspect] of VIEWPORTS) {
      const f = frameFit(aspect, 0, 0, gamma);
      hi = Math.max(hi, f.horizonY);
      lo = Math.min(lo, f.horizonY);
      centreHi = Math.max(centreHi, f.centre.y);
      centreLo = Math.min(centreLo, f.centre.y);
    }
    assert.ok(centreLo > -0.43 && centreHi < -0.24,
      `at flight path ${gamma} degrees the ship sits between ${centreLo.toFixed(3)} and`
      + ` ${centreHi.toFixed(3)} of the half-height, outside the band the framing holds -- the aircraft`
      + ' is sliding out of its own picture as the speed changes');
    return { gamma, lo, hi };
  });
  // And the limit of it: a spiral at 194 km/h descends at about 28 degrees, and the frame follows to
  // `FOLLOW_DIVE` and no further, because a game flown to find cumulus must not photograph nothing but
  // fields. Measured at -35 degrees, twice the deepest glide either day flies: 0.523 of a half-height on
  // a 16:9 frame and 0.448 on a phone held upright, both a fifth of a frame clear of the top edge.
  for (const [name, aspect] of VIEWPORTS) {
    const deep = frameFit(aspect, 0, 0, -35);
    assert.ok(deep.horizonY <= 0.6,
      `${name} in a -35 degree descent paints its horizon at ${deep.horizonY.toFixed(3)} of a`
      + ' half-height, so the frame has stopped keeping any sky for the aircraft to fly into');
  }
  // GAMMAS runs steep-diving to climbing, so the horizon has to come down the picture along it.
  for (let i = 1; i < byGamma.length; i += 1) {
    assert.ok(byGamma[i].lo < byGamma[i - 1].lo,
      `the painted horizon sits at ${byGamma[i].lo.toFixed(3)} of a half-height at flight path`
      + ` ${byGamma[i].gamma} degrees, no lower than the ${byGamma[i - 1].lo.toFixed(3)} it holds at`
      + ` ${byGamma[i - 1].gamma}, so leveling does not bring the sky back -- the eye has stopped`
      + ' riding the flight path and the wing is about to go thin with the speed again');
  }
}

// The camera's own smoothing is what keeps the picture steady -- `camStep` chases whatever berth it is
// told at 6 per second -- so the only way the frame can jump is a berth that moves faster than the
// bank does. Measured a degree at a time over these viewports, both cameras and the flight paths the
// model flies, the worst is 0 m per degree, because the berth does not read the bank at all. The band
// is 1.5 m, the rate the law this replaced reached at the steepest part of its ramp: if a future rig
// starts buying angle with travel again this fails long before the horizon does.
let worstStep = 0;
let stepAt = '';
// How wide the flat of the wing is, in degrees of bank, at each viewport, camera and flight path:
// the crossing is allowed, a plateau is not. Measured a degree at a time -- at 5 the band would be
// counted in notches.
let widest = 0;
let widestAt = '';
// And where it arrives, measured outward from level in each direction rather than along the sweep:
// the sign of the angle is which side of the wing the eye is on, and a camera that crossed twice would
// be showing the player a wire twice through one turn.
let flatAt = 90;
let flatAtAt = '';
for (const [name, aspect] of VIEWPORTS) {
  for (const gamma of GAMMAS) {
    for (const [which, astern] of CAMERAS) {
      const rig = framing(aspect);
      let prev = eyeOffset(rig, -MAX_BANK, gamma * DEG, 0, astern * Math.PI);
      let run = 0;
      const face = eyeOffset(rig, 0, gamma * DEG, 0, astern * Math.PI).graze;
      for (const side of [1, -1]) {
        for (let b = DEG; b <= MAX_BANK + 1e-9; b += DEG) {
          if (Math.sign(eyeOffset(rig, side * b, gamma * DEG, 0, astern * Math.PI).graze)
              !== Math.sign(face)) {
            if (b / DEG < flatAt) {
              flatAt = b / DEG;
              flatAtAt = `${name} ${which}, flight path ${gamma} degrees, banked `
                + `${side > 0 ? 'right' : 'left'}`;
            }
            break;
          }
        }
      }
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
        if (stepAt === '' || step > worstStep) {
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
// Fourteen degrees of bank is how wide that band measures -- worst on the narrowest frames -- and the
// width is the whole of what the camera is allowed to be thin about. Twice that would mean the frame
// was edge-on across an attitude the player holds rather than on its way through one.
assert.ok(widest <= 15,
  `the wing is within 3 degrees of edge-on for ${widest} degrees of bank (${widestAt}), which is an`
  + ' attitude the player holds rather than a crossing the camera passes through');
// Where that crossing sits, and the promise the berth's shape is there to keep: the frame meets the
// wing's plane at `atan(RISE_OF_SIDE)`, which under a berth measured along the flight path is one
// number for every speed and every viewport -- measured 27.5 degrees worst, over eight viewports, both
// cameras and the five flight paths, and 26.3 with a -23 degree dive thrown in. Under the law that
// measured the leg along the horizon the same sweep crossed at 5.3 degrees of bank, which is a wing
// gone edge-on on the way to the next turnpoint. Twenty-five is the line for the same reason.
assert.ok(flatAt >= 25,
  `the wing's own plane meets the eye at ${flatAt.toFixed(1)} degrees of bank (${flatAtAt}), so the`
  + ' instrument goes edge-on inside the bank a cruise turn is flown at');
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
  + ` aircraft; ${SWEEP.length} banks x ${GAMMAS.length} flight paths x ${CAMERAS.length} cameras`
  + ` keep a face level, cross the flat of the wing over ${widest} degrees of bank from`
  + ` ${flatAt.toFixed(0)} degrees of it, hold the full-face angle past 60, and keep the painted`
  + ` horizon within ${horizonWorst.toExponential(1)} of a half-height (worst ${horizonWorstAt}),`
  + ` with no more than ${worstStep.toFixed(2)} m of eye per degree of bank (${stepAt})`);
