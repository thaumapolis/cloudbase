/*
 * cam.js -- where the chase camera hangs, for viewports from a wide monitor to a phone held upright.
 *
 * The eye sits behind the ship, above it, and -- only while the ship is rolled -- to one side of it.
 *
 * The sideways offset is a law rather than a viewpoint, and the reason is the wing. A wing's normal
 * leans toward the side the wing goes *down*, so an eye that stands still is met by the wing's own
 * plane at some bank, and every berth behind a 15 m wing meets it somewhere inside the range the
 * stick allows: the only berth that never does has to sit within 18.4 degrees of the vertical over
 * the ship, which looks down at the fields and keeps no sky in the picture. Stepping the eye toward
 * the inside of the turn by `rise x tan(bank / 2)` holds its clearance from that plane at exactly
 * `rise`, at every bank, so the angle the sunlit deck meets the eye at stops being a fact about the
 * bank -- and the sailplane stops arriving as a hairline drawn across the middle of the frame. What
 * it costs is that the frame looks a few degrees into the turn, because it still holds the ship.
 *
 * What cannot be one fixed set of metres is how far back that eye is, because the rig lives in
 * metres while the frame it has to fit does not. A 60 degree vertical field is a 102 degree sweep
 * across a 16:9 monitor and a 32 degree sweep down a 390x844 phone. Two things compete for that
 * horizontal room, and they add, because both are angles measured at the eye:
 *
 *   - half the wing span, `SPAN / (2 * back)` -- seen from behind, a wing is broadside, so this is
 *     set by distance alone. It is also the whole point of the picture: bank angle is read off the
 *     wings, and a wing too small to see is not an instrument;
 *   - margin, because the wing banks and the camera lags the heading, so the number above is not
 *     the one that ends up on screen during a turn.
 *
 * So the framing is a budget over `tanX`, the frame's half-width: the span may spend `SPAN_SHARE`
 * of the `TIP` the wingtip is never allowed to cross, and the rest is the margin above.
 *
 * A narrow frame then simply cannot hold a glider at monitor distance: at 30 m the span alone
 * wants 0.25 of tanX, and a portrait phone only has 0.268 to spare, which leaves nothing for a
 * bank. The answer is distance -- pull the eye back until the span fits the budget, which in
 * portrait lands near 40 m -- and the other offsets go with it, so the *angles* the rig subtends,
 * and therefore the composition, hold across every shape of screen. The ship is smaller on a
 * phone; it is the alternative to it being off the edge of the picture.
 *
 * The fixed rig this replaced -- 30 m back, 16 m to one side, 8.5 m up, aimed 45 m ahead, tuned by
 * eye on a desktop -- put the ship's centre at 1.06 half-widths on a portrait phone: fully off the
 * right edge, with the wing running out of frame alongside it.
 */
import { clamp } from './util.js';

const DEG = Math.PI / 180;

/** Wingspan of the ship mesh in render.js, metres. The budget is spent on this. */
export const SPAN = 15;
/**
 * Where a winglet's top corner is, in the airframe: `WINGLET_Z` outboard and `WINGLET_TOP`
 * up, metres.
 *
 * Shared with `src/render.js` because the frame has to hold it, not merely the wing: the plate
 * stands 0.9 m over the tip, and a rolled winglet leans *across* the picture, so at a steep
 * bank its top corner is further out than the tip lying in the wing's plane. `frameFit` spends
 * the reach budget on all four corners for that reason. The plate sits inboard of the 7.50 m
 * tip so the span stays the class's 15 m.
 */
export const WINGLET_Z = 7.28;
export const WINGLET_TOP = 1.45;
/** The vertical field of view on a frame wide enough not to need help, radians. */
export const FOVY = 1.05;
/**
 * The narrowest horizontal sweep the game will show, as the tangent of its half-angle.
 *
 * Held at a fixed 60 degrees vertical, a 390x844 phone gets a horizontal sweep of 30 degrees --
 * measured, `tan(1.05/2) x 390/844 = 0.269`, against 0.933 across a 16:9 monitor. That is a
 * telephoto window on the one thing the game is about: a cumulus 8 km away is a few pixels and the
 * sky either side of it is not in the picture at all, and the ground under the ship is magnified
 * into slabs.
 *
 * 0.30 is a 33 degree sweep, and the vertical with it opens from 60 to 66 degrees. It stops there
 * because the composition, not the lens, is what has to hold: the eye rides 14.2 degrees above the
 * ship (`rise / slant`, constant at every viewport by construction), so the ship sits that many
 * degrees under the horizon, and every extra degree of vertical height pushes the ship down the
 * picture by its own fraction. At 0.30 the ship lands 4.5 per cent of a frame height higher on a
 * phone than on a monitor, which is the most the framing test has ever allowed, and the horizon --
 * the one instrument the frame carries -- does not move at all. 0.38 bought three more degrees of
 * sky and put the ship eight per cent lower, and the near field turned into slabs again.
 */
export const TANX_MIN = 0.30;
/**
 * Where the horizon sits, as a fraction of the frame's half-height above the centre.
 *
 * A fraction rather than a world slope, because the lens now opens on a narrow frame and a fixed
 * slope would slide the horizon down the picture as the vertical field grew -- which is the reason
 * the field was fixed in the first place. This keeps that promise with the field free to move: at
 * the base field it reproduces the old slope of 0.0467 exactly, because it is that number divided
 * by `tan(FOVY/2)`.
 *
 * Pinned to the viewport and to the roll. It is not pinned to the flight path, and does not want to
 * be: the eye rides the aircraft's pitch, so the horizon climbs as the sailplane descends -- 0.077 of a
 * half-height level, 0.11 at the days' median glide, 0.28 at -7 degrees -- and the frame that refused
 * to move was hiding the flight path rather than reporting it. `eyeOffset` carries the measurements and
 * the alternative that was rejected for putting the ship out of the picture.
 */
export const HORIZON_FRAC = 0.0801;
/**
 * The most descent, in radians, the camera follows with the aircraft. Past it the frame stops short and
 * keeps the sky.
 *
 * Following the flight path all the way is honest and has a limit: a spiral at 194 km/h -- what ten
 * seconds of held aileron with the stick otherwise neutral settles into, which is the pose
 * `tools/capture.mjs` photographs as `turn` -- flies its descent at about 28 degrees, and at that angle
 * the horizon is off the top of the frame. A frame of nothing but fields, in a game flown to find
 * cumulus, is not what the rule about riding the pitch was bought for.
 *
 * -15 degrees leaves the whole envelope the two flown days report unclamped -- median glide -1.4, fifth
 * percentile -7 and -10.4, so nothing a cross-country is flown at ever touches it -- and holds the
 * painted horizon at 0.54 of a half-height on a 16:9 frame and 0.49 on a phone held upright even in the
 * spiral: a sky band a fifth of the frame deep, with the wing still met at 9.6 degrees in level flight
 * and its flat reached at 25 degrees of bank. Past the clamp the eye stops earning angle, which is the
 * price of keeping the subject in shot; the wing is still never a hairline.
 */
export const FOLLOW_DIVE = -15 * DEG;
/**
 * The eye's distance from the ship in level flight, metres, on a frame wide enough that the span
 * budget below does not bind it.
 *
 * Not a floor: the roll brings the eye inside it (`BACK_OF_BANK`). What the eye may never do is put
 * the airframe through the near plane, which `tests/framing.test.mjs` now measures off the mesh.
 */
export const BACK_LEVEL = 24;
/** The far wingtip may reach this fraction of the half-width; the rest is margin. */
export const TIP = 0.86;
/** Of that, the share spent on the span rather than left as margin. */
export const SPAN_SHARE = 0.72;
/**
 * How high the eye rides above the ship, as a fraction of how far back it sits, at the base field.
 *
 * This is a composition and nothing else: with the eye on a berth measured along the flight path, and
 * the frame pitched to hold the horizon at `HORIZON_FRAC`, `RISE_OF_BACK / tanY` is how far the ship
 * sits under that line, in fractions of the picture. It is scaled with the field for exactly that
 * reason -- the frame is 14.2 degrees taller on a phone than on a monitor, and the ship has to land in
 * the same place in both.
 *
 * It is also the whole of the aircraft's legibility, now that the eye stands still. With the frame
 * pinned to the horizon, the angle the wing's deck meets the eye at is set by this number alone --
 * `atan(RISE_OF_BACK)` in level flight, falling as the cosine of the bank -- and it is the only lever
 * that pulls without moving the world. Measured (`tools/framefit.mjs`, laptop 1440x900, a -5 degree
 * flight path): at 0.249 the deck is met at 8.8 degrees through a 45 degree thermal turn and 1.0 per
 * cent of the picture; at 0.30 it is 10.4 degrees and 1.2 per cent, which is the render study's full
 * face at the bank a thermal is actually circled at; at 0.36 it is 12.2 degrees but the down wingtip
 * reaches 0.988 of the way to the frame edge, past the 0.95 the framing test holds, and the ship sits
 * 0.51 of a half-height under the horizon with the caption pill under that.
 *
 * So 0.30 is where the eye stops buying legibility and starts buying the wingtip out of the picture.
 * It used to be `RISE_OF_SIDE`, a ratio between the eye's height and a fixed offset to the left, which
 * was a legibility lever that moved the world and is gone.
 */
export const RISE_OF_BACK = 0.30;
/**
 * The two directions the wing stands off from the ship, in world axes.
 *
 * These are the mesh's own columns: `src/render.js` builds the same pair from the same three angles,
 * positive bank being the right wing going down, and `up` here is the normal to the wing rather than
 * the world's up. They are written out again rather than imported because the renderer needs them as
 * a 4x4 matrix and the camera needs them to ask a question about a plane, and routing the camera
 * through the drawing code for a fact about geometry would be the wrong dependency.
 *
 * @param {number} bank radians @param {number} gamma radians, flight-path angle, up positive
 * @param {number} heading radians
 * @returns {{right: number[], up: number[]}}
 */
function wingFrame(bank, gamma, heading) {
  const cg = Math.cos(gamma);
  const sg = Math.sin(gamma);
  const cb = Math.cos(bank);
  const sb = Math.sin(bank);
  const h = [Math.cos(heading), 0, Math.sin(heading)];
  // To the ship's right, level: the direction the side offset is measured along.
  const n = [-h[2], 0, h[0]];
  // Rolling the wing about the flight path takes the level right `n` and the airframe's up
  // (`cg` up minus `sg` aft) with it, in the same combination the renderer uses.
  return {
    right: [cb * n[0] + sb * sg * h[0], -sb * cg, cb * n[2] + sb * sg * h[2]],
    up: [-cb * sg * h[0] + sb * n[0], cb * cg, -cb * sg * h[2] + sb * n[2]],
  };
}

/**
 * The direction a leg of the rig lies in: the flight path, turned to the horizontal bearing `berth`.
 *
 * Written as a vector rather than as an angle because one construction serves both legs -- the eye
 * lies back along it and the aim lies forward along it -- and because the flip that turns the chase
 * view into the look-back view has to land on the vertical component too. A berth come about is the
 * mirrored view, where an eye *ahead* of a descending ship has to come down with the flight path
 * rather than stay above it, which is the one thing a construction that pitched only the horizontal
 * pair would get silently, expensively wrong: it would put the eye further under the wing the faster
 * the aircraft flew.
 *
 * @param {number} berth horizontal bearing of the leg, radians; the heading, plus pi for the
 *   look-back eye
 * @param {number} gamma radians, flight-path angle, up positive
 * @param {number} heading radians, the ship's own
 * @returns {number[]} unit vector, world axes
 */
function legDir(berth, gamma, heading) {
  const cg = Math.cos(Math.max(gamma, FOLLOW_DIVE));
  const sg = Math.sin(Math.max(gamma, FOLLOW_DIVE));
  return [cg * Math.cos(berth), sg * Math.cos(berth - heading), cg * Math.sin(berth)];
}

/**
 * Where the eye sits relative to the ship: `back` along the flight path and `rise` above it. Nothing
 * here depends on the bank, and that is the whole design.
 *
 * Three offsets, treated differently on purpose. The frame pivots on the ship itself (`aimPoint`), so
 * the two legs that carry the composition never move; the third, the eye, moves with the flight path
 * and with nothing else.
 *
 * **The roll is answered by not answering it.** The wing's plane runs through the ship and turns with
 * it, so an eye that stands still meets it at an angle that falls as the ship rolls: 13.4 degrees
 * level, 7.5 at full bank on a 1440x900 frame (`tools/framefit.mjs`), and the deck -- 1.2 m of chord
 * seen foreshortened by the sine of that angle -- from four pixels wide to two. Two laws have been
 * tried against that, and both of them moved the sky to save the wing:
 *
 *   - climbing the eye along the wing's normal held the deck face at a fixed angle and spent the
 *     eye's height, which under a pinned horizon *is* the horizon. Measured off the projected frame
 *     with one frozen world and only the bank moved (`/tmp/agent/lodex/berth`, 2026-12-17): on a
 *     desktop the eye rose 5.3 m by 15 degrees of right bank and the painted horizon moved 156 px up
 *     a 900 px frame; in portrait it climbed a third of the frame by 20 degrees and came back down
 *     again by 45. That is "the sky tilts with the plane", and the frame is level either way, which is
 *     why no picture of a single pose showed it;
 *   - stepping the eye toward the inside of the turn by `rise x tan(bank / 2)` held the deck face at
 *     14.1 to 14.8 degrees across the whole bank range, and cost the picture a yaw instead: the eye
 *     moves up to 14 m to the side while the frame keeps aiming at the ship, so the line of sight
 *     turns by `atan(side / back)` -- 20.8 degrees at 45 of bank, 28.6 at full bank. Re-measured on
 *     the painted frame with the day frozen and only the roll moved (`tools/sweep.mjs --axis bank`,
 *     2026-12-18): the cumulus field slid 570 px across a 1440 px frame between level flight and 38
 *     degrees of bank, and the whole compass with it. The step was written up as buying "a few
 *     degrees of yaw ... and nothing else". It is the largest camera motion in the game, and holding
 *     a wing-level stick for the forty seconds of a thermal swings the sky past the window the whole
 *     way. The same operator report, three weeks and one fix apart.
 *
 * The trade was never even, because the two things being traded are not worth the same. The sky is
 * what the game is read off -- the cloud bases are where the lift is, and the horizon is the
 * instrument the bank is read against -- and the aircraft is 3 per cent of the picture. A camera may
 * not move the world to look better at the thing sitting in the middle of it. So the eye stands
 * still, the world stands still, and the wing's face angle is what the geometry says it is.
 *
 * What that leaves owed is paid where it is actually cheap: the sailplane has to read as a sailplane
 * at every bank out of its own shape and tone -- dihedral in the wing, a warm leading edge, red tips,
 * a bright deck over a dark belly -- rather than out of a camera that leans. `tests/framing.test.mjs`
 * now holds the two promises that matter: a bank may not move the frame at all (the eye's offset and
 * the sight line are the same vector at every roll), and the deck's face angle may not cross zero, so
 * the wing cannot turn inside-out at some bank in the middle of the range.
 *
 * The **pitch** is answered by going with the aircraft: the back leg lies along the flight path rather
 * than along the horizon, which makes that clearance `rise x cos gamma` and takes the airspeed out of
 * the instrument. The angle matters because the days say this is where the aircraft lives: 10,739
 * samples of the two flown days put the median glide at -1.4 degrees and the fifth percentile at -7
 * and -10. Measured on the projected frame over the eight viewports and both cameras, worst first:
 *
 *   - the level leg, which lost `back x sin gamma` of clearance: 12.5 degrees of angle in level flight
 *     and level flight path, 9.4 at a 4 degree glide, 6.2 at -8 -- the render study's "a thin thing
 *     that is still a wing" -- 3.0 at -12, and -5.0 at -22, the eye under the wing while the aircraft
 *     flies level at the speed the glide computer asked for. The crossing then wandered between 5 and
 *     33 degrees of bank depending on how fast the ship was going;
 *   - the flight-path leg: 11.8 degrees worst over the whole -13 to +7 band, and the angle a given
 *     bank delivers moves by 2.4 degrees across that band against 17.5 before. The crossing sat at
 *     27.5 degrees of bank and did not know what the airspeed was.
 *
 * What the pitch half costs is the horizon's *height*, and it is the cheaper of the two ways to pay.
 * Measured on the projected frame, the painted horizon sits 0.077 of a half-height above the centre in
 * level flight, 0.11 at the -1.4 degree median glide, 0.28 at -7, 0.46 at -13 and 0.78 in a -23 degree
 * dive: the ground takes the picture because the aircraft is looking at the ground, which is the one
 * fact about the flight path the pinned frame could not show. Holding the line of sight level instead
 * while lifting the eye to keep the wing in view was measured too, and it walks the ship's centre from
 * minus 0.36 to minus 0.98 of a half-height between level flight and a steep glide -- the aircraft out
 * of the bottom of its own picture. The bank still moves the horizon by nothing at all: framefit puts
 * it at 0.2315 of a half-height at every bank from -57 to +57 along a -5 degree glide, to four places.
 *
 * @param {{back: number, rise: number}} rig the framing for this viewport
 * @param {number} bank radians @param {number} gamma radians
 * @param {number} heading radians, the ship's own
 * @param {number} berth radians, the camera's smoothed heading plus pi when it has come about
 * @returns {{x: number, y: number, z: number, graze: number}} the offset, and the angle it delivers
 *   -- the last of which is what `tools/framefit.mjs` and `tests/framing.test.mjs` hold against the
 *   frame the renderer would paint
 */
export function eyeOffset(rig, bank, gamma, heading, berth) {
  // The eye is on the flight path and above it, and that is all. `bank` reaches only `wingView`, which
  // reports the angle the frame would meet the wing at; it does not reach the eye, because the one way
  // to answer a roll with the eye is to move the world.
  const d = legDir(berth, gamma, heading);
  const o = [-rig.back * d[0], rig.rise - rig.back * d[1], -rig.back * d[2]];
  return { x: o[0], y: o[1], z: o[2], graze: wingView(o, bank, gamma, heading).graze };
}

/**
 * Where the frame aims, relative to the ship: a point straight above it, at the height that pins the
 * horizon.
 *
 * This is what lets the rig afford its turn law. Aiming down the flight line -- which is what this
 * did, run forward along the same leg the eye sits back on -- holds the line of sight parallel to the
 * air and leaves the ship wherever the eye has happened to get to. Aiming above the ship makes the
 * line of sight follow the eye instead: the few degrees the eye steps into a turn become a few degrees
 * of yaw, and the aircraft does not move in the picture at all. Measured (`tools/framefit.mjs`), the
 * same step with the aim held parallel walks the ship 0.2 of a half-width across a monitor and 0.76
 * across a phone held upright; aimed at the ship it walks 0.0, at every viewport and every bank.
 *
 * What is kept from the leg is the pitch, because the *eye* is still on it: the line from an eye
 * back along the flight path to a point above the ship pitches with the flight path, so the horizon
 * still climbs the frame as the sailplane descends. Holding the line of sight level and lifting the
 * eye instead -- the third construction -- walks the ship's centre from minus 0.36 to minus 0.98 of a
 * half-height between level flight and a steep glide: the aircraft leaves the bottom of its own
 * picture.
 *
 * @param {{aimRise: number}} rig the framing for this viewport
 * @returns {number[]} the aim point's offset from the ship, world axes
 */
export function aimPoint(rig) {
  return [0, rig.aimRise, 0];
}

/**
 * What the eye at `offset` is actually owed sight of: its clearance from the wing's own plane, its
 * distance to the further tip measured within that plane, and the angle between them.
 *
 * Exported because the offset the solver arrives at and the offset the frame ends up with are two
 * different things -- the eye is smoothed towards its berth, and clamped off the ground -- and the
 * only way to know what angle the painted frame is showing is to measure it off where the eye is.
 * `tools/capture.mjs` does exactly that on the turn pose.
 *
 * @param {number[]} o the eye's offset from the ship, world axes
 * @param {number} bank radians @param {number} gamma radians @param {number} heading radians
 * @returns {{perp: number, run: number, graze: number}}
 */
export function wingView(o, bank, gamma, heading) {
  const { right, up } = wingFrame(bank, gamma, heading);
  const perp = o[0] * up[0] + o[1] * up[1] + o[2] * up[2];
  let run = 0;
  for (const tip of [SPAN / 2, -SPAN / 2]) {
    const d = [o[0] - tip * right[0], o[1] - tip * right[1], o[2] - tip * right[2]];
    const flat = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] - perp * perp;
    run = Math.max(run, Math.sqrt(Math.max(flat, 0)));
  }
  return { perp, run, graze: Math.atan2(perp, run) };
}

/**
 * How much closer the eye comes with the ship rolled all the way over, as a multiple of the
 * distance the viewport's span budget asks for. The inverse of the law this replaces.
 *
 * That law pulled the eye back, to shorten the banked wing's line across the picture, and it was
 * measured in degrees and in fractions of a frame while an aircraft is painted in pixels. On the
 * projected mesh -- `deckPx` in `tools/framefit.mjs`, the mainplane across itself at 30 per cent of
 * the semi-span -- it drew the deck 18.4 px wide in level flight on a 1440 px laptop frame and 11.3
 * at the stop, and 4.5 px at the stop on a phone held sideways. Four and a half pixels is under the
 * width at which a taper, a hinge line or two different paints can be seen at all, so the aircraft
 * arrived as two identical white bars -- the stabiliser about as wide as the wing -- and a straight
 * white bar whose angle is the bank is the one line in the picture that turns with the stick. That is
 * what the reports of a sky that tilts with the aircraft have been reading as a horizon. Shortening
 * the bar cannot answer them: a shorter bar is the same bar, fainter.
 *
 * The face a wing presents falls as the cosine of the bank -- the eye meets the deck at 15.6 degrees
 * in level flight on that laptop frame and 7.3 at the stop, and the angles are what the rig leaves
 * alone, since it scales about the ship -- so the only way to hold the pixels is to spend the
 * metres. This is the same lever the old law pulled and it is as free as that one was: `back`,
 * `rise` and `aimRise` scale together, so the sight direction is untouched and the sky still cannot
 * move. At 0.8 the deck measures 21.0 px at the stop against 18.4 in level flight, and the worst
 * anywhere in the envelope is 7.2 px on a phone held sideways, which is where the framing keeps its
 * floor. Parity against the same ship level is 0.98 where the retired law sat at 0.59, and that
 * parity -- not any angle -- is what `tests/framing.test.mjs` now holds.
 *
 * The cost is room at the bottom of the frame, because a nearer eye throws the down wing down as
 * well as big: at the stop, looking back along a -13 degree climb, its tip is two per cent past the
 * bottom edge on a square frame. Accepted, and the reason the framing measures the whole airframe,
 * the inboard 60 per cent of the span and the two vertical edges apart. A wing running off the frame
 * cannot be mistaken for a horizon; a whole wing drawn four pixels wide can.
 *
 * Eased rather than always on, because level flight is where the game is mostly flown and its
 * framing already reads.
 */
export const BACK_OF_BANK = 0.8;
/** The bank at which the eye starts to come in, and the bank at which it has gone the whole
 *  way.
 *  Twenty degrees is a gentle circle, where the wing still reads across the picture rather than
 *  along it; fifty is past the bank a thermal is flown at. */
export const BANK_FROM = 20 * DEG;
export const BANK_TO = 50 * DEG;

/** The eye's distance at this roll, as a multiple: smooth in the bank, so nothing about the frame
 *  turns on at an angle. @param {number} bank radians @returns {number} */
export function bankIn(bank) {
  const t = clamp((Math.abs(bank) - BANK_FROM) / (BANK_TO - BANK_FROM), 0, 1);
  return 1 + (BACK_OF_BANK - 1) * t * t * (3 - 2 * t);
}

/**
 * The eye's offset from the ship, and the height of the point the frame aims at, for a viewport
 * `aspect` wide and a ship rolled `bank` radians.
 *
 * One number is solved for and one is chosen. `back` comes out of the span budget at the top of this
 * file, eased in by the roll (`bankIn`); `rise` is the composition (`RISE_OF_BACK`) scaled to the
 * field, and it is also the eye's clearance from the wing's plane. The lean and the aim are both
 * consequences of those two and nothing else -- and because all three scale together, they change
 * the size of the ship in the picture and not the direction the picture looks in.
 */
/**
 * @param {number} aspect
 * @param {number} bank radians, the ship's own roll
 * @returns {{back: number, rise: number, fovy: number, aimRise: number}}
 */
export function framing(aspect, bank) {
  const wide = Math.max(aspect, 0.05);
  // The vertical field opens only as far as it has to, to keep the horizontal sweep above
  // TANX_MIN; every frame already wide enough for it keeps the base field untouched.
  const tanBase = Math.tan(FOVY / 2);
  const tanY = Math.max(tanBase, TANX_MIN / wide);
  const fovy = 2 * Math.atan(tanY);
  const tanX = tanY * wide;
  const spanTan = SPAN_SHARE * TIP * tanX;
  const back = clamp(SPAN / (2 * spanTan), BACK_LEVEL, BACK_LEVEL / 0.05) * bankIn(bank);
  // How far the ship sits under the horizon is a fraction of a picture whose height is a different
  // number of degrees on a phone than on a monitor, so the eye rides higher with the field -- on a
  // portrait phone, 15 per cent higher, in exchange for the ship staying exactly where it was.
  const rise = back * RISE_OF_BACK * (tanY / tanBase);
  return {
    back, rise, fovy,
    aimRise: rise - back * HORIZON_FRAC * tanY,
  };
}

/**
 * The frame's up axis: the world's vertical, squared with the line of sight. The frame does not roll.
 *
 * The arithmetic is why. Rolling the eye about the line of sight turns the horizon and the wing by
 * the same amount, so the angle between them -- the only bank a chase frame can show, and the
 * instrument this game is read off -- is `bank` whatever the camera does. What a roll changes is the
 * horizon itself: leaned 20 degrees it can no longer answer the question it is there to answer,
 * which is whether the world tilted or the ship did, while the panel and the caption stay square
 * beside a sky that does not. The law this replaces argued the opposite in its own comment -- "a
 * camera that refuses to roll makes a 45 degree thermal turn look like a level one" -- and measured,
 * the level frame lays the wing *further* across the picture than the rolled one did.
 *
 * It is also the roomier and the simpler frame. Re-measured over the eight viewports, both cameras
 * and the whole bank range at the flight-path angles the model flies, the furthest wingtip reaches
 * 0.756 of the way to the frame edge -- the margin the framing test holds at 0.95, with the room the
 * camera used to spend on leaning the world instead; and the eye needs no smoothing of its own to
 * chase a fast roll, and no turn-over for the look-back camera.
 *
 * Two constructions of this axis came before it and neither looks wrong in the algebra. Handing a
 * look-at basis `[sin(roll), cos(roll), 0]` rolls about the world vertical's projection, and the
 * basis throws away the part of `up` that lies along the view direction, so flying east the picture
 * never banked at all and only headings near the z axis tilted. Rolling about `[forward.z, 0,
 * -forward.x]` -- the aircraft's *left* -- leans the frame against the bank, and since a wing's line
 * in the picture is `bank - roll` one way and `bank + roll` the other, a 71 degree turn drew the
 * wing at 97 degrees, past vertical: a dark blade rather than a sailplane. Both tilt the horizon by
 * the same amount, which is why no number of looks at a picture caught either one.
 *
 * What is left is one structural fact, and it is the promise the tools keep: the frame's right axis
 * is `forward x world-up`, so it is horizontal by construction and the painted horizon is a level
 * line at every bank and for both cameras. `tools/capture.mjs` measures that off the page and
 * `tests/framing.test.mjs` off the projected mesh, because both failures above were invisible to
 * every magnitude on file.
 *
 * @param {Vec3} forward unit line of sight @returns {Vec3} the frame's up, perpendicular to it
 */
export function levelUp(forward) {
  // forward x world-up, which is the aircraft's right -- the same axis `drawShip` in `src/render.js`
  // builds the wing from, and the reason this one is written in that order rather than the reverse.
  const r = [-forward[2], 0, forward[0]];
  const rl = Math.hypot(r[0], r[2]) || 1;
  r[0] /= rl;
  r[2] /= rl;
  return [r[1] * forward[2] - r[2] * forward[1],
    r[2] * forward[0] - r[0] * forward[2],
    r[0] * forward[1] - r[1] * forward[0]];
}
