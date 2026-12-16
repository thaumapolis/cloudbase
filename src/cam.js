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
/** The bank at which the eye has crossed to the inside of the turn.
 *
 * The eye hangs `RISE_OF_SIDE` of its own lateral offset above the ship, so with the eye on the
 * left a right bank tilts the wing plane up toward it, and at `atan(RISE_OF_SIDE)` -- 27.9 degrees
 * -- the plane reaches the eye. Through a few degrees either side of that the whole wing is seen at
 * a grazing angle and comes back as a dark hairline: one half shows its top, the other its
 * underside, and neither has a width to read. That attitude is not an extreme, it is where a
 * thermal is flown, and it is the reason a hard bank looked wrong long after the mesh and the
 * framing were each found to be right.
 *
 * Sliding the eye to the side the wing is going down puts the plane on the far side of the eye for
 * every bank the model allows, so one face of the wing -- the sunlit one -- is what the frame gets.
 * The slide is spread over the first 20 degrees so that level flight keeps the rig it was designed
 * with: a lit flank, a canopy, and a wingtip out against the country the ship is turning across.
 */
export const CROSS_BANK = 20 * DEG;

/** How far inside the turn the eye ends up, as a fraction of the offset it starts with.
 *
 * The eye does not have to reach the mirror image of itself. What has to hold is the angle it looks
 * down on the wing at, and that is set by how far it stands off the plane, not by matching the other
 * side. Three things were measured over eight viewports, both cameras and the whole bank range the
 * controls hold, and they do not agree on one number:
 *
 *   - the grazing angle on the wing: 12.4 degrees at -1, 12.1 at -0.5, 11.0 at -0.25, 9.7 at -0.2;
 *   - how near a wingtip comes to the frame edge: 0.818 at -1, 0.890 at -0.5, 0.954 at -0.25, where
 *     a tall phone at full bank in the look-back view is what runs out first;
 *   - the lift memory a player reads in that same view, as a share of the frame: 0.545 desktop and
 *     0.297 phone at -1, 0.629 and 0.536 at -0.5, 0.662 and 0.557 at -0.25, against the 0.400 per
 *     cent `tools/capture.mjs` requires the marking to cover.
 *
 * So going all the way across costs the marking and buys nothing, and stopping short crowds the
 * frame. Half an offset inside is where all three hold with room: the guarantee is the angle, the
 * camera travels 1.5 offsets instead of two, and the marking stays findable.
 */
export const CROSS_TO = -0.5;

/**
 * The lateral rig's sign and reach: 1 on the side the eye starts on, 0 on the flight line,
 * `CROSS_TO` of the offset on the inside of the turn.
 *
 * @param {number} bank radians, read from the side the eye is on: positive when the wing on that
 *   side is going down. The chase rig hangs to the left and the look-back rig to the right, so the
 *   caller turns the ship's bank over when the camera has come about.
 * @returns {number}
 */
export function sideFactor(bank) {
  return 1 + (CROSS_TO - 1) * clamp(bank / CROSS_BANK, 0, 1);
}

/** How much of the ship's bank the frame takes.
 *
 * Rolling the camera buys no readable bank angle: the horizon rolls with the aircraft, so the
 * angle between the wing and the horizon -- the instrument, and the only one there is -- is exactly
 * the same either way. What the roll changes is the picture: how far the world tilts against a
 * panel and a caption that stay square. At 0.72 a circling turn became a corner-to-corner
 * diagonal, which on a phone held in one hand is motion sickness with a caption on it; half is
 * enough to feel a turn start and leaves the horizon somewhere a person can still use.
 */
export const CAM_ROLL = 0.5;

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
 * The frame's up axis: level, then turned about the line of sight by `roll`.
 *
 * Handing a look-at basis `[sin(roll), cos(roll), 0]` is a roll about the world vertical's
 * projection, and the basis throws away the part of `up` that lies along the view direction --
 * so flying east the picture never banked at all, and only headings near the z axis tilted.
 */
/** @param {Vec3} forward @param {number} roll @returns {Vec3} */
export function rolledUp(forward, roll) {
  const r = [forward[2], 0, -forward[0]];
  const rl = Math.hypot(r[0], r[2]) || 1;
  r[0] /= rl;
  r[2] /= rl;
  const u = [forward[1] * r[2] - forward[2] * r[1],
    forward[2] * r[0] - forward[0] * r[2],
    forward[0] * r[1] - forward[1] * r[0]];
  const cc = Math.cos(roll);
  const ss = Math.sin(roll);
  return [u[0] * cc + r[0] * ss, u[1] * cc + r[1] * ss, u[2] * cc + r[2] * ss];
}
