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
/** Vertical field of view, radians, fixed. The sky shader is handed its tangents and the horizon
 *  sits at a fraction of the frame height; a FOV that breathed with the viewport would slide both
 *  every time a phone was turned. Narrow frames get distance instead. */
export const FOVY = 1.05;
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
/** Eye height above the ship, as a fraction of the side offset, so the vertical composition is a
 *  fixed fraction of the frame at every viewport: `rise / back` is then constant. */
export const RISE_OF_SIDE = 0.53;
/** The view axis slopes down by this tangent, which is what puts the horizon a little above the
 *  centre of the frame. Constant, so turning the phone never moves the horizon's fraction. */
export const PITCH_TAN = 0.0467;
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
export function framing(aspect) {
  const tanX = Math.tan(FOVY / 2) * Math.max(aspect, 0.05);
  const spanTan = SPAN_SHARE * TIP * tanX;
  const back = clamp(SPAN / (2 * spanTan), BACK_MIN, BACK_MIN / 0.05);
  const side = back * Math.tan(VIEW);
  const rise = side * RISE_OF_SIDE;
  const aimTan = Math.max((TIP - SPAN_SHARE * TIP) * tanX, 0);
  // aimTan = side * ahead / ((ahead + back) * back), solved for `ahead`. The denominator is the
  // room left before the aim would have to sit behind the eye: aiming at the ship is the floor.
  const slack = side - aimTan * back;
  const ahead = slack <= 0 ? 0
    : clamp(aimTan * back * back / slack, 0, AHEAD_MAX);
  return { back, side, rise, ahead, aimRise: rise - (back + ahead) * PITCH_TAN, fovy: FOVY };
}

/**
 * The frame's up axis: level, then turned about the line of sight by `roll`.
 *
 * Handing a look-at basis `[sin(roll), cos(roll), 0]` is a roll about the world vertical's
 * projection, and the basis throws away the part of `up` that lies along the view direction --
 * so flying east the picture never banked at all, and only headings near the z axis tilted.
 */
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
