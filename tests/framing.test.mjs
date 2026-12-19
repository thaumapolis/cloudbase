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
import { SPAN_SHARE, TANX_MIN, eyeOffset, framing, SPAN, TIP } from '../src/cam.js';
import { NEAR } from '../src/mats.js';
import { GLIDER, Glider, MAX_BANK } from '../src/glider.js';
import { frameFit } from '../tools/framefit.mjs';
import { buildDay } from '../tools/day.mjs';
import { heightAt } from '../src/terrain.js';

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

// The shape of the frame, and how many CSS pixels wide it is. The third number is there because the
// aircraft is painted in pixels: the deck's share of the wingspan is the same 1.9 per cent on every
// screen in this list, and on a phone held sideways it is 8 of them. Since `BACK_LEVEL` is the one
// distance the rig solves for, the same rig hands a 390 px phone and a 3440 px monitor exactly the
// same *fraction* of a picture and very different pictures, so every legibility band below is stated
// in CSS pixels -- a reference-density unit, so it tracks the angle the frame subtends rather than
// the panel's device pixel ratio.
const VIEWPORTS = [
  ['phone upright 390x844', 390 / 844, 390],
  ['phone upright 412x915', 412 / 915, 412],
  ['tablet upright 800x1280', 800 / 1280, 800],
  ['square 700x700', 1, 700],
  ['laptop 1440x900', 1440 / 900, 1440],
  ['monitor 1920x1080', 16 / 9, 1920],
  ['phone sideways 844x390', 844 / 390, 844],
  ['ultrawide 3440x1440', 21 / 9, 3440],
];
// The bank the controls stop at, in degrees, and the bank a thermal is circled at. Two bands below
// are keyed to them, so they are named rather than written into the middle of an expression.
const STOP_DEG = MAX_BANK * 180 / Math.PI;
const THERMAL_DEG = 40;
const BANKS = [0, 25, -45, 60];
const DEG = Math.PI / 180;

for (const [name, aspect, px] of VIEWPORTS) {
  for (const bank of BANKS) {
    const f = frameFit(aspect, bank, 0, 0, px);
    // Measured across these viewports and banks: the centre sits no further out than 0.54, the
    // furthest wingtip no further than 0.85, and the span never falls below 0.15 of the frame
    // width. Each band is the design budget with the room the lag needs, not a number that merely
    // happens to be above today's -- the rig that shipped until today put the centre at 1.06 on a
    // portrait phone, and this is the line it crosses.
    const fromCentre = Math.hypot(f.centre.x, f.centre.y);
    assert.ok(fromCentre <= 0.62,
      `${name} at ${bank} degrees of bank: the ship sits ${fromCentre.toFixed(3)} of the way`
      + ' from the centre of the frame to its edge, which is not where it belongs');
    // Level, the aircraft is held to the budget the rig was solved against. Rolled, the wing stands
    // up toward the top and bottom corners -- which is how the bank is read -- so it spends the
    // margin the budget left. Past the bank a thermal is circled at, the down wing is allowed to
    // touch the bottom edge, because a wing running off the frame still reads as that wing while a
    // whole wing drawn four pixels across reads as a horizon. Measured worst on this loop: 0.63 of
    // the way to the edge at 25 degrees, 0.86 at -45, and 0.98 at the 60 the controls cannot reach.
    const limit = Math.abs(bank) <= THERMAL_DEG ? 0.9 : 1.05;
    assert.ok(Math.max(f.reach, f.reachDown) <= limit,
      `${name} at ${bank} degrees of bank: the airframe reaches ${f.reach.toFixed(3)} across and`
      + ` ${f.reachDown.toFixed(3)} down, of the way to the frame edge, and ${limit} is the most it`
      + ' is allowed');
    // The wing is the instrument: bank is read off it, so it has to occupy real pixels.
    assert.ok(f.span >= 0.14,
      `${name} at ${bank} degrees of bank: a wingspan ${f.span.toFixed(3)} of the frame width is`
      + ' too small to read the bank from');
    // ... and real pixels, not a share of one. Measured across these eight shapes and four banks at
    // the level flight path, the least the mainplane projects across itself is 8.2 px, on a phone
    // held sideways, and it never falls below 8 anywhere in this loop.
    assert.ok(f.deckPx >= 8,
      `${name} at ${bank} degrees of bank: on a ${px} px wide frame the deck is drawn`
      + ` ${f.deckPx.toFixed(1)} px across itself, which is a line rather than a wing`);
  }
}

// Two things, in the order the reports came in.
//
// **The world may not move when the ship rolls.** The eye is asked to sit on the flight path and above
// it, at every bank, so the frame's bearing is the ship's heading and nothing else. This is the
// promise the game is played against: the cloud bases are where the lift is, and a rig that swings the
// compass past the window every time the stick moves puts the aircraft between the player and the
// thing they are reading. It is asserted directly -- the eye's offset along the ship's right, and the
// bearing the eye lies in -- because for two laws the camera answered a roll by moving the eye, and
// every other band on this page stayed green while it did. The last of them stepped the eye 14 m
// sideways at full bank, which yaws a 24 m sight line by 28.6 degrees: measured off the painted frame
// (`tools/sweep.mjs --axis bank`, 2026-12-18) the cumulus field slid 570 px across a 1440 px frame
// between level flight and 38 degrees of bank, on a day that had not moved. That is the report: "when
// the plane tilts, the sky tilts with it."
//
// **The horizon may not move while the wing turns.** Its lean, because the frame must not roll, and
// its height, because the eye is 30 m from the point the frame pivots on and half a metre of eye is
// half a degree of world. Both are measured off two points on the horizon plane taken through the
// renderer's own matrices, not off the law's arithmetic.
//
// What the aircraft owes itself, and what the camera no longer owes it:
//
//   - a face through the bank a thermal is circled at, at or above the render study's full-face angle,
//     for both cameras, every viewport and every flight path -- and past that bank, at or above the
//     angle that study called a thin thing that is still a wing. Guarding the middle of the range is
//     the point: the two laws before this one guarded its ends and left the defect where a player is;
//   - no crossing, rather than a crossing that has been balanced: the sign of the face angle may not
//     flip anywhere in the bank range, or there is a bank at which the wing is a wire;
//   - a hull that still projects a body, since past 45 degrees of bank it and the wing's line are what
//     the aircraft is made of on screen;
//   - a wing line that stays short of vertical, because the picture is a line and not an arrow: past 90
//     degrees the frame would report a right turn as a left one;
//   - the law's own reported angle agreeing with the projected mesh, which is the check that would have
//     caught both of the sign errors this rig has had -- a berth swung by half a circle and a wing
//     rolled the other way round each look plausible in the algebra and put the eye under the wing;
//   - the wingtip inside the frame. `RISE_OF_BACK` now buys the face angle, and a taller eye pushes the
//     down wingtip out, which is where this rig first fails when it is overfed.
//
// The sweep covers bank, flight-path angle, viewport and camera. Five things, kept as five:
//
//   - the frame's bearing, at every bank, equal to the berth;
//   - the painted horizon, level and at a height the bank cannot move;
//   - the wing's face angle, in four parts: through level flight at every speed in the polar, the same
//     at a given bank whatever the flight path, a crossing rather than a plateau where the wing plane
//     sweeps through the berth, and the angle recovered on the belly past 60 degrees;
//   - the areas -- deck and hull -- because "it does not read as an aircraft" was reported about pixels;
//   - the wingtip inside the frame.
//
// `observed 2026-12-17`, from renders of one wing at labelled attitudes: 0.2 and 4.2 degrees off the
// wing's own plane read as a wire, 6.2 as a thin thing that is still a wing, and from 10.2 upward the
// whole sunlit span is on it. Ten is the first of those that does not depend on how close you hold the
// phone, so it is the bar at full bank, where the eye is under the wing with the sky behind it.
const FULL_FACE_DEG = 10;
// The step below it in the same study, and the floor past the bank a thermal is circled at: 6.2 degrees
// reads as a wing and 4.2 does not. Where the controls stop -- 57.3 degrees, `MAX_BANK` -- the eye at
// `RISE_OF_BACK` 0.30 delivers 8.9 degrees on a monitor and 10.2 on a phone held upright.
const THIN_WING_DEG = 6.2;
// The same claim the two above make about angles, made about pixels, and it is the one that matters:
// an angle is a property of where the eye sits and a pixel is a property of what gets painted. At
// 2026-12-19 every angle band on this page held for a rig whose banked mainplane measured 4.5 CSS px
// across itself on a phone held sideways (`tools/framefit.mjs`, `deckPx`), which is the width of the
// antialiasing on the silhouette and the reason the aircraft arrived on screen as two white bars --
// the stabiliser being about as wide as the wing -- and a straight white bar whose angle is the bank
// is the one line in the picture that turns with the stick.
//
// 7 px is today's measurement (7.2) with the last digit dropped. 0.95 is today's parity (0.98): the
// least a rolled deck may project, as a fraction of the same ship level on the same flight path in
// the same frame. Re-measured with `BACK_OF_BANK` put back to the retired law's 1.5, the same sweep
// reports 4.5 px and a parity of 0.59 -- so both floors are refusals of a rig that was measured in
// degrees and not of the shape of this one.
const DECK_PX = 7;
const DECK_PARITY = 0.95;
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
// The narrowest aircraft the sweep finds, anywhere; the narrowest as a fraction of its own level
// frame, which is the parity the pull-in law exists to hold; and the widest, all three reported at
// the end so the bands above are always read against today's measurement rather than against
// whoever last edited them.
let worstDeck = Infinity;
let worstDeckAt = '';
let worstParity = Infinity;
let worstParityAt = '';
let worstBody = 1;
let worstBodyAt = '';
let worstPitch = 0;
let worstPitchAt = '';
// How far the picture's own direction swings between a level ship and a rolled one. This is the
// promise the "the sky tilts with the plane" reports are held against, and it is the strongest form
// of them: the bearing the eye lies in can be right while the sight line still points somewhere it
// did not, and anything outside the aircraft is placed by the sight line alone.
let worstSwing = 0;
let worstSwingAt = '';
for (const [name, aspect, px] of VIEWPORTS) {
  for (const gamma of GAMMAS) {
    for (const [which, astern] of CAMERAS) {
      const levelSight = frameFit(aspect, 0, astern, gamma).sight;
      // The same frame, level, at the same eye height: what the deck of the aircraft in the picture
      // below could be drawing if it were not rolled. A bank costs pixels twice -- once to the
      // cosine of the dihedral, once to the rig's distance -- and this is where the second is taken
      // back, so the ratio is the promise `BACK_OF_BANK` is worth anything on.
      const levelDeck = frameFit(aspect, 0, astern, gamma, px).deckPx;
      for (const bank of SWEEP) {
        const rig = framing(aspect, bank * DEG);
        const eye = eyeOffset(rig, bank * DEG, gamma * DEG, 0, astern * Math.PI);
        const f = frameFit(aspect, bank, astern, gamma, px);
        assert.ok(Math.abs(f.graze - eye.graze * 180 / Math.PI) < 0.02,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees:`
          + ` the camera's law reports ${eye.graze.toFixed(3)} degrees and the projected mesh says`
          + ` ${f.graze.toFixed(3)}, so the frame is not the geometry the camera was solved against`);
        // The face, measured through the bank a thermal is circled at rather than only at the ends of
        // the range the last two laws guarded. A standing eye buys this with `RISE_OF_BACK` and nothing
        // else, and the curve is smooth and known -- worst face angle across all eight viewport
        // shapes, both cameras and the five flight paths, in degrees of bank: 14.7 level, 13.5 at 20,
        // 12.2 at 30, 10.5 at 40, 9.6 at 45, 8.7 at 50, 7.7 at 55, and 7.2 at the 57.3 the controls
        // stop at. The rig pulling the eye in changes this by two tenths of a degree, which is the
        // point: the angle is a property of where the eye sits above the wing's plane, and the rig
        // scales that about the ship. So
        // the full-face bar holds to 40 degrees everywhere, and past it the wing is still a wing out to
        // the stop, with the study's 6.2 as the line it may not cross. Buying the last two degrees back
        // would mean a taller eye, and at `RISE_OF_BACK` 0.36 the down wingtip is already at 0.988 of
        // the way to the frame edge, which is the other bar and the one that bites first.
        const within = Math.abs(bank) <= MAX_BANK * 180 / Math.PI;
        const floor = Math.abs(bank) <= 40 ? FULL_FACE_DEG : THIN_WING_DEG;
        // Past `MAX_BANK` the aircraft cannot go, so the sweep keeps visiting those attitudes for the
        // crossing and frame-exit checks below and asks nothing of the deck there: a floor outside the
        // envelope is a floor nobody keeps.
        assert.ok(!within || f.graze >= floor,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees: the`
          + ` wing is seen at ${f.graze.toFixed(1)} degrees off its own plane, below the ${floor}`
          + (Math.abs(bank) <= 40 ? ' full face the study labels'
            : ' angle the study still calls a wing, so below it the instrument is a wire'));
        // The same claim as a difference rather than a floor: the wing has to meet the eye at the same
        // angle whether the aircraft is trimming at 78 km/h or diving at 200. Worst across the envelope
        // is reported at the end of this file; against it stands 17.5 degrees for the law that read the
        // leg off the horizon, which is the same bank reading as two different wings. The coupling that
        // is left is the honest one -- the eye rides the flight path, so a steep glide lifts it further
        // over the wing plane -- and it is worth three degrees at the very end of the bank range.
        if (Math.abs(f.graze - frameFit(aspect, bank, astern, 0).graze) > worstPitch) {
          worstPitch = Math.abs(f.graze - frameFit(aspect, bank, astern, 0).graze);
          worstPitchAt = `${name} ${which}, ${bank.toFixed(0)} degrees of bank`;
        }
        const levelFace = frameFit(aspect, bank, astern, 0).graze;
        assert.ok(Math.abs(f.graze - levelFace) <= 3.0,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees: the`
          + ` wing meets the eye at ${f.graze.toFixed(1)} degrees there and ${levelFace.toFixed(1)} at`
          + ' level flight, so the same bank reads differently at different speeds');
        // A left bank and a right bank are one picture turned over. The turn law turns with the bank,
        // so this is exact today -- 0.0 degrees worst -- and it is the promise that a berth hanging to
        // one side, which was the law before the last one, could not keep: that rig showed the deck on
        // the way into a turn and the belly on the way out, and the two halves of the bank range were
        // two different cameras.
        assert.ok(Math.abs(f.graze
            - frameFit(aspect, -bank, astern, gamma).graze) <= 0.05,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees: the`
          + ` wing meets the eye at ${f.graze.toFixed(1)} one way and`
          + ` ${frameFit(aspect, -bank, astern, gamma).graze.toFixed(1)} the other, so turning left and`
          + ' turning right are not the same picture turned over');
        // The areas, which are what the report was about. An aircraft is a plate 15 m across and 1.3 m
        // front to back, so a chase frame that meets the plate at a shallow angle gets a long thin
        // something however sound its angles are: a sustained 45 degree bank measured 3.6 px of deck
        // across a 470 px wing, and the fuselage -- 6.8 m of it -- projected 50 px, a mark rather than a
        // body. The turn law buys area at both ends: measured worst and best across this sweep, the deck
        // opens from 1.4 per cent of the span level to 3.5 per cent at full bank, and the hull from 10.6
        // to 27.6. The floors are those measurements with the last digit dropped, because an edit that
        // takes the flank back off the fuselage is the defect, whatever the grazing angle says.
        if (f.deckPx < worstDeck) {
          worstDeck = f.deckPx;
          worstDeckAt = `${name} ${which}, ${bank.toFixed(0)} degrees of bank, flight path`
            + ` ${gamma} degrees`;
        }
        if (within && f.deckPx / levelDeck < worstParity) {
          worstParity = f.deckPx / levelDeck;
          worstParityAt = `${name} ${which}, ${bank.toFixed(0)} degrees of bank, flight path`
            + ` ${gamma} degrees, ${levelDeck.toFixed(1)} px level`;
        }
        if (f.bodyShare < worstBody) {
          worstBody = f.bodyShare;
          worstBodyAt = `${name} ${which}, ${bank.toFixed(0)} degrees of bank`;
        }
        // Hull first, because it does not depend on the bank: 12.1 per cent of the span is the least
        // the fuselage projects anywhere in the envelope, and below about eleven the aircraft is a mark
        // with a line through it whatever the wing is doing.
        assert.ok(f.bodyShare >= 0.11,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees: the`
          + ` hull projects ${(100 * f.bodyShare).toFixed(1)} per cent of the span, which is less body`
          + ' than the frame is supposed to give the player');
        // The deck, in pixels. The band above this one, in per cent of the span, was true for the
        // rig that painted the mainplane 4.5 px across on a phone held sideways, because a share of a
        // frame is the same share on every screen and the aircraft shrinks with the screen: the deck
        // was 1.3 per cent of the span on a 390 px phone and on a 3440 px monitor alike, and only one
        // of those was a wing. Worst across the envelope today: 7.2 px, on a phone sideways, looking
        // back, at 20 degrees of bank and a +7 degree climb -- the dip where the dihedral has cost
        // the face and the eye has not yet been pulled in for it. The retired law measured 4.5 px in
        // the same frame at the stop, which is the number this floor was written to refuse.
        assert.ok(!within || f.deckPx >= DECK_PX,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees: the`
          + ` deck is drawn ${f.deckPx.toFixed(1)} px across itself on a ${px} px frame, below the`
          + ` ${DECK_PX} px the framing holds at that bank`);
        // And measured against itself: the same ship, level, on the same flight path, in the same
        // frame. That is what anyone looking for the bank is comparing it to. Worst 0.98 -- 10.4 px
        // against 10.6, at 22 degrees of bank on a phone held upright -- which says the deck holds
        // its pixels through the roll, which is what `bankIn` spends the metres to buy. The law this
        // replaces measures 0.59 at the stop: 6.2 px against the same 10.6. The parity, not the
        // angle, is what answered the reports of a sky that tilts with the aircraft.
        assert.ok(!within || f.deckPx / levelDeck >= DECK_PARITY,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees: the`
          + ` deck projects ${f.deckPx.toFixed(1)} px where the same ship level projects`
          + ` ${levelDeck.toFixed(1)}, so the rolled aircraft is drawn`
          + ` ${(100 * (1 - f.deckPx / levelDeck)).toFixed(0)} per cent thinner than the one a`
          + ' player'
          + ' compares it against');
        // The wing's line is read as bank, and a line is not an arrow: the picture cannot tell a wing at
        // 95 degrees from one at -85. Measured worst 82.6 degrees, on the look-back camera at the stick's
        // own limit, so the frame reports the right turn direction for the whole envelope the model has.
        assert.ok(Math.abs(f.line) <= 88,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees: the`
          + ` wing draws itself at ${f.line.toFixed(1)} degrees across the frame, which is past vertical`
          + ' and would read as a turn the other way');
        // The promise that ends the "the sky tilts with the plane" reports, and the one every other
        // number on this page failed to notice: the bearing the eye lies in is the berth, at every bank,
        // so the frame cannot swing the world sideways when the ship rolls. Measured as an angle rather
        // than as metres because the last law's defect was a rotation, and a chord read against the
        // unturned leg comes out short of it -- that version reported 30.3 degrees for a swing of 35.8.
        // The law this replaces delivered 28.6 degrees here at the stop, and 14 at the bank a thermal is
        // circled at; the band is a hundredth of a degree, which is what a level frame is worth.
        assert.ok(Math.abs(f.yawErr) <= 0.01,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees: the`
          + ` eye lies ${f.yawErr.toFixed(2)} degrees off the ship's own bearing, so rolling the aircraft`
          + ' turns the picture with it and the sky moves');
        // And the sight line itself. The eye is allowed to travel along it -- that is how `bankIn`
        // brings the airframe nearer with the roll -- because a camera that looks the same way paints
        // the same sky, whatever distance it sits at.
        const dot = Math.min(1, f.sight[0] * levelSight[0] + f.sight[1] * levelSight[1]
          + f.sight[2] * levelSight[2]);
        const swing = Math.acos(dot) * 180 / Math.PI;
        if (swing > worstSwing) {
          worstSwing = swing;
          worstSwingAt = `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path`
            + ` ${gamma} degrees`;
        }
        // What the frame keeps. Bringing the eye in spends the room at the bottom of the picture:
        // the down wing is the part that goes past the edge, and it is the part the framing no longer
        // promises. Three bands, from the tightest claim outward --
        //   - up to the bank a thermal is circled at, the whole airframe is held where the span
        //     budget says the aircraft belongs: 0.9 of the way to the nearest edge, measured at every
        //     vertex, so the fin and the winglets are in the claim and not just the tips;
        //   - at any bank the controls can hold, the inboard 60 per cent of the span stays well in:
        //     0.85 measured worst 0.76, so the hull and the wing roots -- the part that carries the
        //     outline a player recognises -- are never the part that leaves;
        //   - and nothing is ever much past an edge at all: 5 per cent inside the envelope, 10
        //     outside it, where the sweep keeps visiting attitudes the controls will not hold so the
        //     law is seen to stop rather than run away. Measured worst 1.02 inside, on the down tip
        //     at the stop looking back on a square frame, and 1.07 at the 65 degrees beyond it.
        // Up is reported separately because the aircraft is never near the top edge -- 0.21 worst --
        // and an assertion that can only fail downward is not a guard.
        assert.ok(!within || f.reachInner <= 0.85,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees: the`
          + ` inboard 60 per cent of the span reaches ${f.reachInner.toFixed(3)} of the way to the`
          + ' frame edge, so the part of the aircraft that carries its outline is leaving the picture');
        assert.ok(!within || Math.abs(bank) > THERMAL_DEG || f.reach <= 0.9,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees: the`
          + ` airframe reaches ${f.reach.toFixed(3)} of the way to the frame edge inside the bank a`
          + ' thermal is flown at, where the whole ship belongs in the picture');
        assert.ok(Math.max(f.reach, f.reachDown, f.reachUp) <= (within ? 1.05 : 1.1),
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees: a`
          + ` point on the airframe is ${Math.max(f.reach, f.reachDown, f.reachUp).toFixed(3)} of the`
          + ' way to the frame edge, which is more than the framing is allowed to buy with the room'
          + ' at the bottom of the picture');
        // The eye may not come inside the near plane, which is what stops `BACK_OF_BANK` going
        // further than 0.8: measured worst 14.8 m at 50 degrees of bank looking back along a -13
        // degree climb, against the renderer's own 12 m. Two metres of margin is the band, because
        // the fin is the next thing to go and it is the last thing a player can turn the ship with.
        assert.ok(f.minDepth >= NEAR + 2,
          `${name} ${which} at ${bank.toFixed(1)} degrees of bank, flight path ${gamma} degrees: the`
          + ` nearest point of the airframe is ${f.minDepth.toFixed(1)} m out, and the renderer cuts`
          + ` geometry nearer than ${NEAR} m, so the rig is eating the ship`);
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
// which stays square, says the world did not. Measured here per viewport and per camera, sweeping bank
// a degree at a time, the answer today is 3e-4 of a half-height -- a tenth of a pixel -- and the reason
// it is that small is the shape of the law: the eye's berth is *rotated* about the world's vertical, so
// the leg's length, and the eye's elevation above the ship, and with them the slope of the line of
// sight, are exactly what a level ship gets. What the rotation cannot touch is what it cannot lose.
//
// The residue is the measurement, not the law: the two horizon points are 24 km out at the eye's own
// altitude, so an eye that moves 14 m sideways sees them from 14 m further over. The band is four
// pixels of slack. Two laws have broken this promise and both bought the angle with height: the eye that
// climbed moved the horizon 0.17 of a half-height, and the eye that stepped sideways stretched the sight
// line from `back` to `hypot(back, side)` and moved it 0.0034.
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
// minus 0.45 and minus 0.39 of a half-height across the whole envelope -- measured, all eight viewports
// and five flight paths -- so what rises past it is the ground and not the aircraft leaving the frame.
// The band sits where `RISE_OF_BACK` 0.30 puts it: a taller eye buys the wing's face angle and spends
// the ship's place in the picture, and 0.09 of a half-height, 40 px down a 900 px frame, is the price.
// An edit that fails here has changed what the frame says about descending, or moved the eye again, and
// either is worth a deliberate look rather than a changed number.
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
    assert.ok(centreLo > -0.50 && centreHi < -0.34,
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
// How wide the flat of the wing is, in degrees of bank, at each viewport, camera and flight path.
// Under the two laws before this one the answer was "fourteen degrees of bank, twice", and the width was
// the whole of what the camera was allowed to be thin about. Under a law that turns into the turn there
// is no flat to find at all, so this measures the absence and asserts it: zero degrees of bank anywhere
// in the sweep, rather than a crossing narrow enough to approve. Measured a degree at a time -- at 5 the
// band would be counted in notches.
let widest = 0;
let widestAt = 'nowhere';
// And which side of the wing the eye is on, counted through the whole bank range: the sign of the angle
// flipping is the eye arriving under the deck, and a law that crossed twice would show a wire twice
// through one turn.
let crossings = 0;
let crossedAt = '';
for (const [name, aspect] of VIEWPORTS) {
  for (const gamma of GAMMAS) {
    for (const [which, astern] of CAMERAS) {
      // The reach is solved per roll now, so every attitude is asked of the rig the frame would
      // actually be flown with at it -- one rig for the whole sweep would grade a camera nobody has.
      const rigAt = (b) => framing(aspect, b);
      let prev = eyeOffset(rigAt(-MAX_BANK), -MAX_BANK, gamma * DEG, 0, astern * Math.PI);
      let run = 0;
      const face = eyeOffset(rigAt(0), 0, gamma * DEG, 0, astern * Math.PI).graze;
      for (let b = -MAX_BANK + DEG; b <= MAX_BANK + 1e-9; b += DEG) {
        if (Math.sign(eyeOffset(rigAt(b), b, gamma * DEG, 0, astern * Math.PI).graze)
          !== Math.sign(face)) {
          crossings += 1;
          if (crossedAt === '') {
            crossedAt = `${name} ${which}, flight path ${gamma} degrees, at `
              + `${(b * 180 / Math.PI).toFixed(0)} degrees of bank`;
          }
          break;
        }
      }
      for (let bank = -MAX_BANK + DEG; bank <= MAX_BANK + 1e-9; bank += DEG) {
        if (Math.abs(eyeOffset(rigAt(bank), bank, gamma * DEG, 0, astern * Math.PI).graze) < 3 * DEG) {
          run += 1;
          if (run > widest) {
            widest = run;
            widestAt = `${name} ${which}, flight path ${gamma} degrees, centred about `
              + `${(bank * 180 / Math.PI).toFixed(0)} degrees of bank`;
          }
        } else {
          run = 0;
        }
        const eye = eyeOffset(rigAt(bank), bank, gamma * DEG, 0, astern * Math.PI);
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
// 3 degrees of graze is where the render study said a wing stops being a wing and becomes a wire. The
// answer today is nowhere in the range, on any viewport, camera or flight path -- which is the whole
// point of buying the angle with a turn rather than with a berth: the clearance is
// `rise cos(bank) + back sin(psi) sin(bank)` and both terms are positive whenever the eye turns the way
// the wing is going down. An edit that fails here has found a bank at which the game's main instrument
// is a hairline, which is the sentence this file exists to make loud.
assert.ok(widest === 0,
  `the wing is within 3 degrees of edge-on for ${widest} degrees of bank (${widestAt}): there is a bank`
  + ' at which the instrument is a wire, and the turn law was supposed to have removed it by construction');
assert.ok(crossings === 0,
  `the eye arrives under the wing at ${crossedAt}, so the frame shows the belly on the way into a turn`
  + ' and the deck on the way out');
// The eye does move now -- it swings around the ship on the end of the leg -- and the price of a moving
// eye is a camera that has to be chased after it. Measured as metres of eye per degree of bank, the leg
// is an arc of radius `back`, so the answer is `back / 2` per radian: 0.35 m per degree on a portrait
// phone, where the rig is 40 m long, and 0.21 on a monitor. The band is 1.5 m, the rate the law this
// replaced reached at the steepest part of its ramp and the rate at which `camStep`'s 6 per second
// tracker stops reading as a move and starts reading as a jump.
assert.ok(worstStep <= 1.5,
  `the berth moves ${worstStep.toFixed(2)} m for one degree of bank (${stepAt}), which is faster than`
  + ' the eye can be chased after: the camera would read as a jump rather than a move');
// The invariant those reports were about, stated on the thing they can be seen in: the frame looks in
// one direction, and rolling the ship is not allowed to change it. A bank that swung the sight line by
// 28.6 degrees -- the law retired on 2026-12-18 -- slides the whole compass past the window, and every
// other magnitude this file holds stayed inside its band while it happened.
assert.ok(worstSwing <= 0.01,
  `rolling the ship swings the line of sight by ${worstSwing.toExponential(1)} degrees`
  + ` (${worstSwingAt}): the world outside the aircraft is being turned with the roll`);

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
  const f = framing(aspect, 0);
  const fit = frameFit(aspect, 0);
  assert.ok(fit.reach <= TIP + 0.12, `the frame spends more than its ${TIP} budget on the aircraft`);
  // There used to be a floor on this number -- `back` was never allowed under 24 m -- and it was
  // dropped on 2026-12-19, because a distance is not something a player sees and it was buying a
  // promise about a line across the picture that turned out not to be the promise anybody needed.
  // What replaced it is measured off the mesh at every bank in the sweep above: the nearest point of
  // the airframe stays outside the renderer's near plane, which is the thing a distance floor was
  // standing in for and is the fin rather than anything on the line of sight.
  // And no frame gets an aircraft so large it is leaving the picture: the span is bought with distance,
  // and the budget is the band. A portrait phone pays the whole of `SPAN_SHARE x TIP` -- 0.611 today --
  // and gets no margin left for a bank, which is why the tip assertion above sweeps bank separately.
  assert.ok(fit.span <= SPAN_SHARE * TIP + 0.02,
    `aspect ${aspect.toFixed(2)} shows a wingspan ${fit.span.toFixed(3)} of the frame width, over the`
    + ` ${(SPAN_SHARE * TIP).toFixed(3)} the framing budget spends on it plus the half-pixel of`
    + ' projection it is allowed');
}
const portrait = frameFit(390 / 844, 0).span;
const monitor = frameFit(16 / 9, 0).span;
assert.ok(portrait > monitor,
  `a portrait phone shows a ${portrait.toFixed(3)} wingspan against a monitor's ${monitor.toFixed(3)}`
  + ' -- the narrow frame is supposed to buy its span back with distance');
assert.equal(SPAN, 15, 'the budget is sized on the mesh; if the ship changed span, retune it here');

console.log(`framing: ${VIEWPORTS.length} viewports x ${BANKS.length} banks hold the whole`
  + ` aircraft; ${SWEEP.length} banks x ${GAMMAS.length} flight paths x ${CAMERAS.length} cameras keep`
  + ` a face at every bank, meet the wing's plane ${widest === 0 && crossings === 0
    ? 'nowhere edge-on' : 'edge-on'}, never lose the deck to the other side of it, and keep the painted`
  + ` horizon within ${horizonWorst.toExponential(1)} of a half-height (worst ${horizonWorstAt}),`
  + ` turning the eye no more than ${worstStep.toFixed(2)} m per degree of bank (${stepAt});`
  + ` the same bank reads within ${worstPitch.toFixed(1)} degrees across the flown speed range`
  + ` (${worstPitchAt}), the narrowest aircraft on the sweep is drawn ${worstDeck.toFixed(1)} px of`
  + ` deck (${worstDeckAt}) -- no thinner than ${(100 * worstParity).toFixed(0)} per cent of the same`
  + ` ship level (${worstParityAt}) -- and ${(100 * worstBody).toFixed(1)} per cent of hull`
  + ` (${worstBodyAt})`);

// --- one key held for eight seconds has to stay inside the picture -----------------------------
//
// The report was that the sky tilts with the aircraft. The horizon does not: `lean` above is 0.000
// degrees off the projected frame at every bank, in both cameras and on every viewport, and
// `tools/capture.mjs` measures the same thing off the painted page. What the report is of is upstream
// of the camera. At the bank limit the controls used to hold -- 1.25 rad -- a held arrow key reached
// full bank in 1.5 s and then spiralled to 3.43 g, 166 km/h and a flight path of -34 degrees, with the
// frame (riding that flight path, correctly) looking down the nose of a turn nobody asked for; and at
// that bank the wing's own line is drawn 84 degrees off level while the horizon stays at 0, so the
// sailplane arrives as a near-vertical blade with nothing in the picture to say which of the two moved.
//
// The load-factor bound is the one that fails on the old law. The horizon and wingtip bounds are guards
// rather than the bug: measured at -34 degrees of flight path the horizon is still at 0.55 of a
// half-height on a desktop, so a runaway spiral costs the frame its composition well before it costs
// the horizon, and this keeps it from ever costing the horizon too.
{
  const { sky, height, start } = buildDay(1);
  const ground = heightAt(height, start.x, start.z);
  const g = new Glider(start.x, start.z, ground + 900, 0, 27, ground);
  let worstGamma = 0;
  let worstN = 0;
  let worstV = 0;
  let worstBank = 0;
  const dt = 1 / 60;
  for (const aileron of [1, -1]) {
    const ship = new Glider(start.x, start.z, ground + 900, 0, 27, ground);
    for (let i = 0; i < 8 / dt; i += 1) {
      ship.step({ aileron, elevator: 0 }, dt, sky, ground);
      if (Math.abs(ship.gamma) > Math.abs(worstGamma)) {
        worstGamma = ship.gamma;
        worstBank = ship.bank;
      }
      worstN = Math.max(worstN, ship.n);
      worstV = Math.max(worstV, ship.v);
    }
  }
  assert.ok(worstN <= 2.2,
    `holding a key reaches ${worstN.toFixed(2)} g, which is not a bank a sailplane is flown at`);
  assert.ok(worstV <= GLIDER.vne,
    `holding a key reaches ${worstV.toFixed(1)} m/s against the ${GLIDER.vne} m/s never-exceed`
    + ' speed, so the airframe limit should be the thing that stops it');
  const gammaDeg = (worstGamma * 180) / Math.PI;
  for (const [name, aspect] of VIEWPORTS) {
    const fit = frameFit(aspect, (worstBank * 180) / Math.PI, 0, gammaDeg);
    assert.ok(Math.abs(fit.horizonY) <= 0.9,
      `${name} at the bank a held key reaches (${((worstBank * 180) / Math.PI).toFixed(0)} degrees,`
      + ` flight path ${gammaDeg.toFixed(0)} degrees) puts the painted horizon at`
      + ` ${fit.horizonY.toFixed(2)} of a half-height: off the frame, and the frame has lost the line`
      + ' the bank is read against');
    assert.ok(fit.reach <= 1,
      `${name} at that pose puts a wingtip ${fit.reach.toFixed(2)} of the way to the frame edge`);
    // The line the wing draws, against the bank being flown. Perspective makes it stand *past* the
    // bank -- the eye steps toward the down wing, so that tip is nearer and swings wider -- by about
    // 21 degrees on a wide monitor at this limit. That is the rig's price and it is not going to be
    // paid back without putting the eye much further out, which costs the deck; what makes it read
    // anyway is that the wing is a shaded solid rather than a line, so the bound here only keeps the
    // price from creeping. Measured: 78 degrees of drawn line for 57 flown, laptop 1440x900.
    assert.ok(Math.abs(fit.line) <= Math.abs((worstBank * 180) / Math.PI) + 25,
      `${name} draws a ${Math.abs(fit.line).toFixed(0)} degree line for`
      + ` ${Math.abs((worstBank * 180) / Math.PI).toFixed(0)} degrees of bank: the wing is standing`
      + ' past the turn it is in');
  }
  console.log(`framing: a key held eight seconds reaches ${((worstBank * 180) / Math.PI).toFixed(0)}`
    + ` degrees of bank, ${worstN.toFixed(2)} g and a flight path of ${gammaDeg.toFixed(0)} degrees,`
    + ` and every viewport still holds the painted horizon (${frameFit(390 / 844, (worstBank * 180)
      / Math.PI, 0, gammaDeg).horizonY.toFixed(2)} portrait, ${frameFit(1440 / 900, (worstBank * 180)
      / Math.PI, 0, gammaDeg).horizonY.toFixed(2)} desktop) and both wingtips`);
}
