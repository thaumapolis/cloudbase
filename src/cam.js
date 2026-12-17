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
 */
export const HORIZON_FRAC = 0.0801;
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
 *  Scaled with the field below, because what it really holds is the ship's height in the picture:
 *  `rise / slant` is 0.249 at the base field, and the frame is 14.2 degrees taller on a phone. */
export const RISE_OF_SIDE = 0.53;
/** The smallest angle at which the frame may look down on the wing.
 *
 * At zero the wing is edge-on and comes back as a hairline: one half shows its top surface, the
 * other its underside, and neither has a width to read. That is not an extreme attitude. A rig that
 * never moves hangs `RISE_OF_SIDE` of its own lateral offset above the ship, so it meets the wing's
 * own plane at `atan(RISE_OF_SIDE)` -- 27.9 degrees of bank -- and a 3 degree glide, which is this
 * sailplane cruising, tilts the plane up through the eye early enough to bring the fault to about 20,
 * which is a turn anyone makes on the way to a ridge.
 *
 * `observed 2026-12-17`, from renders of one wing at labelled attitudes: 0.2 and 4.2 degrees read as
 * a wire, 6.2 as a thin thing that is still a wing, and from 10.2 upward it has a face with the whole
 * sunlit span on it. Ten is the floor because it is the first of those that does not depend on how
 * close you hold the phone.
 */
export const GRAZE_MIN = 10 * DEG;

/** The eye's travel allowance for the whole of a turn, as a fraction of the height it is built with.
 *
 * It is a cap on *travel*, not on height, because travel is what the eye has to chase at 6 per second
 * and what the picture is drawn from. Travel is also the honest name for the sideways cost: the
 * normal the eye climbs along is tilted by the bank, so metres of climb and metres of slide along the
 * wing are the same metres counted twice -- which is why a purse spent on height alone still kept the
 * eye within reach of the flight line, and why spending it on slide alone put it there.
 *
 * 0.65 is 5.5 m on a 1440x900 frame and 8.3 m on a portrait phone, which is the travel that holds
 * `GRAZE_MIN` to about 25 degrees of right bank and to nowhere at all beyond 45 -- the plane is 6.9 m
 * over the berth by then and the shortfall is 13 m, so the purse is what decides the *shape* of the
 * give-up rather than whether there is one. Measured over the eight viewports, both cameras and the
 * whole bank range: it is spent by 25 degrees of bank on the side the eye hangs on and never touched
 * on the other (a left-hand turn costs 1.0 m at most), and the frame it pays for keeps the furthest
 * wingtip 0.933 of the way to the frame edge against the 0.95 the framing test holds. Widening it buys
 * the crossing and nothing else: 1.0 still leaves the wing flat through the middle of a right turn.
 */
export const LIFT_OF_RISE = 0.65;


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
 * Where `framing()` wants the eye, before the wing is asked anything of it.
 *
 * Exported because the question "what did the camera pay for the angle it got" has no answer without
 * a baseline, and `tests/framing.test.mjs` is the one place allowed to ask it.
 *
 * @param {{back: number, side: number, rise: number}} rig
 * @param {number} berth radians; the smoothed heading, plus pi when the eye has come about
 * @returns {number[]} the eye's offset from the ship, world axes
 */
export function berthOffset(rig, berth) {
  const c = Math.cos(berth);
  const s = Math.sin(berth);
  return [-c * rig.back + s * rig.side, rig.rise, -s * rig.back - c * rig.side];
}

/**
 * Where the eye sits relative to the ship: the berth `framing()` asks for, moved the shortest
 * distance that keeps a face on the wing.
 *
 * The berth is a horizontal offset -- back along the smoothed heading, out to one side, up by `rise`
 * -- and the wing plane runs through the ship, so what buys the angle is the eye's clearance from that
 * plane, measured along its normal. Perpendicular is the one direction that leaves the distance
 * measured *within* the plane untouched: with `run` the distance from the foot of the perpendicular to
 * the further tip, the wing reads at `atan(perp / run)`, the clearance a face is worth is
 * `run tan(GRAZE_MIN)`, and the shortfall is the travel. Both tips lie in the plane and share `perp`,
 * so the further one is the binding tip and the first to go dark. And `up` is a unit vector, so a
 * metre travelled along it is exactly a metre of clearance: the whole law is one subtraction, which it
 * was not while part of the shortfall was being bought sideways -- sideways moves `run`, and that is
 * why this used to need a second pass.
 *
 * There is no sideways purchase, and there is no second opinion about which side of the wing to look
 * at. Clearance is signed: above the plane the frame gets the sunlit top surface, below it the belly,
 * and both are pictures. The eye commits to the top while any part of the shortfall is within the
 * `LIFT_OF_RISE` purse, and once the berth itself is a whole `GRAZE_MIN` under the wing it buys
 * nothing at all, because from there the belly is already the better frame and climbing out of it only
 * brings the eye nearer the flat of the wing. The commit is the point. A law that instead bought
 * whichever face was nearer would flip sides where the two are equal -- at the berth's own crossing of
 * the plane -- and the eye would jump the whole purse in one degree of bank.
 *
 * What that gives up is a face through the crossing, and the crossing is not the camera's to avoid.
 * The wing plane turns with the aircraft and the eye hangs behind and to one side of it, so banked
 * toward the side the eye is on the plane drops away and nothing is owed, and banked away from it the
 * plane sweeps up through the eye: with `RISE_OF_SIDE` at 0.53 the berth is undercut from about 25
 * degrees of right bank and is 6.9 m under by 45. Holding `GRAZE_MIN` through that needs 13 m of
 * travel where the purse is 5.5, and buying it is what the last law did -- it spent the remainder
 * sliding along the wing, put the eye on the flight line by 20 degrees of bank, and
 * `observed 2026-12-17`, from the operator: "camera behaves correctly when turning left, but moves way
 * further than it should when turning right". An eye on the flight line is also the worst place to
 * stand: it looks down the fuselage, wing and tailplane and fin arrive as one cross of hairlines, and
 * the aircraft slides half a frame across the screen getting there. The other way out -- `rise` three
 * times `side`, which is what holding the top surface to 72 degrees of bank actually costs -- looks
 * down on the ship from 30 degrees and pushes the cumulus, which is the thing the game is flown to
 * find, out of the top of the frame.
 *
 * So the frame holds `GRAZE_MIN` to about 25 degrees of right bank, thins through the crossing, and
 * hands over to the belly, which is the honest picture of a sailplane seen from behind and below and a
 * better one the sooner the camera stops fighting for the top. Measured on a 1440x900 frame at the
 * glide the model flies, the delivered angle is 10.1 degrees level, 7.2 at 25 degrees of bank, 2.0
 * under the flat at 37, 8.9 under at 45 -- which is the bank a thermal circle is flown at -- and 19.9
 * under at 72, and the eye travels 5.5 m getting there, 8.5 on a portrait phone and 1.0 anywhere in a
 * left-hand turn. The law that chased the top surface held 10.1 to 10.9 degrees across that same
 * range, and paid 19.3 m of travel for it against these 5.5 -- 25.4 on a portrait phone -- arriving at
 * the flight line, where the aircraft stops reading as an aircraft, by 20 degrees of bank. A face
 * through the crossing costs 13 m of travel and there is no cheaper one, so what was decided is that
 * the face is not worth the camera leaving the aircraft it was assigned. The crossing is seven degrees
 * of bank wide, and `tests/framing.test.mjs` holds it to being a crossing rather than a plateau.
 *
 * @param {{back: number, side: number, rise: number}} rig the framing for this viewport
 * @param {number} bank radians @param {number} gamma radians
 * @param {number} heading radians, the ship's own
 * @param {number} berth radians, the camera's smoothed heading plus pi when it has come about
 * @returns {{x: number, y: number, z: number, lift: number, graze: number}} the offset, how far it was
 *   moved to get there, and the angle it delivers -- the last two are what `tools/framefit.mjs` and
 *   `tests/framing.test.mjs` hold against the frame the renderer would paint.
 */
export function eyeOffset(rig, bank, gamma, heading, berth) {
  const { up } = wingFrame(bank, gamma, heading);
  const berth0 = berthOffset(rig, berth);
  const free = wingView(berth0, bank, gamma, heading);
  // A face, in metres of clearance, at the distance the berth is seeing from.
  const need = free.run * Math.tan(GRAZE_MIN);
  // Out of the purse, and only as far as the plane's own angle leaves worth having: `need + perp` is
  // the travel that would leave the eye as far under the wing as the berth already is, so when that is
  // spent the belly has the better of it and the eye stays where it was built.
  const climb = Math.min(Math.max(0, need - free.perp), LIFT_OF_RISE * rig.rise,
    Math.max(0, need + free.perp));
  const o = [berth0[0] + climb * up[0], berth0[1] + climb * up[1], berth0[2] + climb * up[2]];
  return {
    x: o[0], y: o[1], z: o[2],
    lift: climb,
    graze: wingView(o, bank, gamma, heading).graze,
  };
}

/**
 * What the eye at `offset` is actually owed sight of: its clearance from the wing's own plane, its
 * distance to the further tip measured within that plane, and the angle between them.
 *
 * Exported because the offset the solver arrives at and the offset the frame ends up with are two
 * different things -- the eye is smoothed towards its berth, and clamped off the ground -- and the
 * only way to hold the painted frame to `GRAZE_MIN` is to measure the angle off where the eye is.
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
