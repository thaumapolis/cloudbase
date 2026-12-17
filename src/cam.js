/*
 * cam.js -- where the chase camera hangs, for viewports from a wide monitor to a phone held upright.
 *
 * The eye sits behind the ship and off to one side, and the side offset is the design: seen from
 * exactly on the flight line the aircraft has no depth, and off to the left -- the side the sun is
 * over -- it shows a lit flank, the canopy, and a wingtip against the landscape you are turning
 * across.
 *
 * What cannot be one fixed set of metres is how far away that eye is, because the rig lives in
 * metres while the frame it has to fit does not. A 60 degree vertical field is a 102 degree sweep
 * across a 16:9 monitor and a 32 degree sweep down a 390x844 phone. Three things compete for that
 * horizontal room, and they add, because all three are angles measured at the eye:
 *
 *   - half the wing span, `SPAN / (2 * back)` -- seen from behind, a wing is broadside, so this is
 *     set by distance alone. It is also the whole point of the picture: bank angle is read off the
 *     wings, and a wing too small to see is not an instrument;
 *   - the gap between the ship and the centre of the frame, which is what aiming ahead of the ship
 *     costs, and buys the sky to fly into: `side * ahead / ((ahead + back) * back)`;
 *   - margin, because the wing banks and the camera lags the heading, so neither number above is
 *     the one that ends up on screen during a turn.
 *
 * So the framing is a budget over `tanX`, the frame's half-width:
 *
 *   SPAN_SHARE of it to the span, the rest of TIP to the aim, and 1 - TIP left as margin.
 *
 * A narrow frame then simply cannot hold a glider at monitor distance: at 30 m the span alone
 * wants 0.25 of tanX, and a portrait phone only has 0.268 to spare, leaving nothing for the aim
 * and nothing for a bank. The answer is distance -- pull the eye back until the span fits the
 * budget, which in portrait lands near 45 m -- and the offsets go with it, so the *angles* the
 * rig subtends, and therefore the composition, hold across every shape of screen. The ship is
 * smaller on a phone; it is the alternative to it being off the edge of the picture.
 *
 * The fixed rig this replaced -- 30 m back, 16 m side, 8.5 m rise, aimed 45 m ahead, tuned by eye
 * on a desktop -- put the ship's centre at 1.06 half-widths on a portrait phone: fully off the
 * right edge, with the wing running out of frame alongside it.
 */
import { clamp } from './util.js';

const DEG = Math.PI / 180;

/** Wingspan of the ship mesh in render.js, metres. The budget is spent on this. */
export const SPAN = 15;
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
/** How far off the tail the eye sits. Past about this the view is of the ship's side rather than
 *  of it flying away, and the eye is looking across the flight line instead of along it. */
export const VIEW = 28 * DEG;
/** The closest the eye is allowed to get, however wide the frame. */
export const BACK_MIN = 30;
/** The furthest ahead of the ship the camera aims, however wide the frame. Beyond this the ship
 *  crowds the near edge and the landscape behind it stops being part of the picture. */
export const AHEAD_MAX = 45;
/** The far wingtip may reach this fraction of the half-width; the rest is margin. */
export const TIP = 0.86;
/** Of that, the share spent on the span rather than on the gap ahead of the ship. */
export const SPAN_SHARE = 0.72;
/** Eye height above the ship, as a fraction of the side offset, on a frame at the base field.
 *
 * Scaled with the field below, because one thing it holds is the ship's height in the picture:
 * `rise / slant` is 0.249 at the base field, and the frame is 14.2 degrees taller on a phone.
 *
 * The other thing it holds is where the wing goes edge-on, because the eye meets the wing's own plane
 * at `atan(RISE_OF_SIDE)` of bank -- 27.9 degrees, about 20 in a 3 degree cruise glide -- and no rig
 * behind and to one side of a 15 m wing avoids meeting it somewhere: the plane turns through 71.6
 * degrees either way, so the only berth that never meets it sits within 18.4 degrees of the vertical
 * over the ship. What raising it buys is therefore bank angle, and what it costs is the composition,
 * since the horizon is pinned (`HORIZON_FRAC`) and an eye that rides higher above the wing has to look
 * down at the ship from further under that line. Both sides were measured, across the eight viewports,
 * both cameras and the four flight paths:
 *
 *   - 0.53, what ships: never below 11.8 degrees of angle anywhere in the -13 to +7 band of flight
 *     paths the days are flown at, the flat of the wing reached at 27.5 degrees of bank, the belly back
 *     above 13.2 past 60 degrees, and the ship's centre between minus 0.359 and minus 0.349 of the
 *     half-height;
 *   - 0.60: 13.2 degrees worst, the flat at 30.5, the belly down to 12.0, the centre at minus 0.41 --
 *     and on a 390x844 phone the aircraft moves down into the caption pill, which is what
 *     `tools/capture.mjs` measures for and refused: five of the ship's nine sample points under the
 *     sentence, on the pose whose whole claim is that none of them is clipped;
 *   - 0.68: 14.8 worst, the flat at 33.8, the belly down to 10.8, the centre at minus 0.48, three
 *     quarters of the way down the picture, with the ground -- not this game's subject -- taking it.
 *
 * Under a berth that rides the flight path these are the whole of the choice: the angle the wing meets
 * the eye at is `atan(RISE_OF_SIDE)` and nothing else, so buying more of it costs ship height at about
 * two and a half degrees per seven hundredths of a half-height, and it buys nothing the study asks for
 * -- 0.53 is already above the full-face angle at every speed and every bank except the crossing
 * itself. The camera keeps 0.53, and the pill is the binding constraint rather than the wing: it does
 * not move for anyone, since its own clearance is what the phone frames are laid out against.
 */
export const RISE_OF_SIDE = 0.53;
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
 * Where the eye sits relative to the ship: the berth `framing()` asks for, pitched with the flight
 * path and moved not at all by the bank.
 *
 * Two axes, treated differently on purpose, because the frame pivots on an aim sixty metres of air
 * away and an eye that travels is a picture that travels with it.
 *
 * The **roll** is answered by holding the eye still. The wing's own plane runs through the ship and
 * turns with it, so the angle the frame meets it at -- `atan(perp / run)`, `perp` the eye's signed
 * clearance and `run` the distance to the further tip measured within the plane -- is a fact about the
 * bank, and no eye position changes it without moving everything else in the picture by the same
 * amount. The berth reads the bank only to report the angle it delivers.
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
 *     bank delivers moves by 2.4 degrees across that band against 17.5 before. The crossing sits at
 *     27.5 degrees of bank and does not know what the airspeed is.
 *
 * Asking the camera to buy the roll angle anyway is what put the sky in motion. The law replaced at the
 * same time climbed the eye along the wing's normal, by as much as 0.65 of `rise`, to hold the sunlit
 * top surface at a fixed angle whatever the bank, and paid a degree of picture for every half metre
 * travelled. Measured off the projected frame with one frozen world and only the bank moved
 * (`/tmp/agent/lodex/berth`, 2026-12-17):
 *
 *   - desktop 1440x900 -- the eye rose 5.3 m by 15 degrees of right bank, and the painted horizon
 *     moved 156 px up a 900 px frame, which is 10.4 degrees;
 *   - phone 390x844 -- the eye rose 7.3 m by 20 degrees and the horizon moved 97 px, 7.8 degrees;
 *   - the cost was lopsided, because the wing plane only sweeps up through an eye rolling *away* from
 *     it: left turns paid 1.6 m and 23 px where right turns paid 5.3 m and 156 px;
 *   - and it was not even monotone. Portrait horizon height by right bank: 0.088 level, 0.316 at 20
 *     degrees, 0.073 at 45. The horizon climbed a third of the frame and came back down again as the
 *     turn tightened.
 *
 * That is the whole of the operator's report: "moves way further than it should when turning right",
 * and once the frame had stopped rolling with the ship as well, "the sky tilts with the plane". The
 * horizon is the instrument the bank is read against, and the camera was knocking it about by a tenth
 * of a frame every time the stick moved while the panel beside it stayed square.
 *
 * What the pitch half costs is the horizon's *height*, and it is the cheaper of the two ways to pay.
 * Measured on the projected frame, the painted horizon sits 0.077 of a half-height above the centre in
 * level flight, 0.11 at the -1.4 degree median glide, 0.28 at -7, 0.46 at -13 and 0.78 in a -23 degree
 * dive: the ground takes the picture because the aircraft is looking at the ground, which is the one
 * fact about the flight path the pinned frame could not show. Holding the line of sight level instead
 * while lifting the eye to keep the wing in view was measured too, and it walks the ship's centre from
 * minus 0.36 to minus 0.98 of a half-height between level flight and a steep glide -- the aircraft out
 * of the bottom of its own picture. The bank still moves the horizon by nothing at all.
 *
 * What no berth behind and to one side of a 15 m wing avoids is the crossing itself: the frame meets
 * the wing's plane at `atan(RISE_OF_SIDE)`, and the only lever on it is the eye's height-to-side ratio,
 * which `RISE_OF_SIDE` documents against the caption pill. So the crossing stays, at 28 degrees of
 * bank, everywhere. What a player is shown through those few degrees is a sailplane seen along its
 * wing, which is the picture a chase plane gets, and the bank stays readable because the thing that
 * carries it is the wing's projected *line*, and that line is longest exactly where it is thinnest.
 * `tests/framing.test.mjs` holds both halves: the painted horizon does not move with the bank at all,
 * and the thinning is a crossing a few degrees wide rather than a plateau of wire.
 *
 * @param {{back: number, side: number, rise: number}} rig the framing for this viewport
 * @param {number} bank radians @param {number} gamma radians
 * @param {number} heading radians, the ship's own
 * @param {number} berth radians, the camera's smoothed heading plus pi when it has come about
 * @returns {{x: number, y: number, z: number, graze: number}} the offset, and the angle it delivers
 *   -- the last of which is what `tools/framefit.mjs` and `tests/framing.test.mjs` hold against the
 *   frame the renderer would paint
 */
export function eyeOffset(rig, bank, gamma, heading, berth) {
  const d = legDir(berth, gamma, heading);
  const c = Math.cos(berth);
  const s = Math.sin(berth);
  const o = [-rig.back * d[0] + s * rig.side, rig.rise - rig.back * d[1],
    -rig.back * d[2] - c * rig.side];
  return { x: o[0], y: o[1], z: o[2], graze: wingView(o, bank, gamma, heading).graze };
}

/**
 * Where the frame aims, relative to the ship: the same leg the eye sits back on, run forward.
 *
 * The aim rides the flight path with the eye, and that is what keeps the two promises apart instead of
 * trading them: the *roll* of the picture is held by `levelUp` and never moves, and the *height* of the
 * horizon goes with the aircraft's flight path because the eye went with it. Solving the aim against a
 * pinned horizon instead -- holding the line of sight level while lifting the eye to keep the wing in
 * view -- was measured, and it walks the ship's centre from minus 0.36 to minus 0.98 of a half-height
 * between level flight and a steep glide: the aircraft leaves the bottom of the picture.
 *
 * @param {{ahead: number, aimRise: number}} rig the framing for this viewport
 * @param {number} gamma radians @param {number} heading radians @param {number} berth radians
 * @returns {number[]} the aim point's offset from the ship, world axes
 */
export function aimOffset(rig, gamma, heading, berth) {
  const d = legDir(berth, gamma, heading);
  return [rig.ahead * d[0], rig.aimRise + rig.ahead * d[1], rig.ahead * d[2]];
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
 * The eye's offsets from the ship and the aim point ahead of it, for a viewport `aspect` wide.
 *
 * Two numbers are solved for and two are chosen. `back` comes from the span budget; `ahead` from
 * whatever the budget has left once the span has been paid for; `side` and `rise` follow the
 * chosen view angle at that distance.
 */
/**
 * @param {number} aspect
 * @returns {{back: number, side: number, rise: number, ahead: number, fovy: number,
 *   aimRise: number}}
 */
export function framing(aspect) {
  const wide = Math.max(aspect, 0.05);
  // The vertical field opens only as far as it has to, to keep the horizontal sweep above
  // TANX_MIN; every frame already wide enough for it keeps the base field untouched.
  const tanBase = Math.tan(FOVY / 2);
  const tanY = Math.max(tanBase, TANX_MIN / wide);
  const fovy = 2 * Math.atan(tanY);
  const tanX = tanY * wide;
  const spanTan = SPAN_SHARE * TIP * tanX;
  const back = clamp(SPAN / (2 * spanTan), BACK_MIN, BACK_MIN / 0.05);
  const side = back * Math.tan(VIEW);
  // The eye's height above the ship is a composition, not a rig: it decides how far the ship sits
  // under the horizon, and "how far" is a fraction of a picture whose height is now a different
  // number of degrees on a phone than on a monitor. So it is bought in proportion to the field --
  // at the base field this is exactly `side * RISE_OF_SIDE`, and on a portrait phone the eye rides
  // 15 per cent higher in exchange for the ship staying where it was.
  const rise = side * RISE_OF_SIDE * (tanY / tanBase);
  const aimTan = Math.max((TIP - SPAN_SHARE * TIP) * tanX, 0);
  // aimTan = side * ahead / ((ahead + back) * back), solved for `ahead`. The denominator is the
  // room left before the aim would have to sit behind the eye: aiming at the ship is the floor.
  const slack = side - aimTan * back;
  const ahead = slack <= 0 ? 0
    : clamp(aimTan * back * back / slack, 0, AHEAD_MAX);
  return {
    back, side, rise, ahead, fovy,
    aimRise: rise - (back + ahead) * HORIZON_FRAC * tanY,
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
