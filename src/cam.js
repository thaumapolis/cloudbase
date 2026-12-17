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

/** How much of the shortfall may be bought with height, as a fraction of the height the eye already
 *  has above the ship.
 *
 * Height is the cheap currency: one metre of it buys one metre of clearance at every bank. What makes
 * it dear is the picture. The eye climbing in between the ship and the sky pushes the ship down the
 * frame, and on a wide screen, whose vertical field is the narrowest, a wingtip leaves the bottom
 * edge there as easily as it leaves the side.
 *
 * 0.65, measured over the eight viewports, both cameras and the whole bank range at the flight-path
 * angles the model actually flies: it holds the furthest wingtip 0.932 of the way to the frame edge,
 * against the 0.95 the framing test holds, and it is the smallest allowance that still delivers
 * `GRAZE_MIN` everywhere -- 0.6 gives up a quarter of a degree at 15 degrees of bank in a dive, and
 * 1.0 puts a tip at 1.016 on a 21:9 monitor at 48 degrees of bank.
 */
export const LIFT_OF_RISE = 0.65;

/** Below this value of `sin(bank)` the lateral purchase is not made at all.
 *
 * A metre sideways buys `sin(bank)` metres of clearance, which is 0.05 at 3 degrees of bank: the eye
 * would spend its whole 16 m offset to move a few centimetres off the wing's plane, and that is the
 * sweep the camera is not allowed to make. 0.26 is ten metres of travel per metre of clearance, about
 * 15 degrees of bank, and below it what the eye is short is small in absolute terms -- a metre or two,
 * from a steep descent rather than from the bank -- and height answers it.
 */
export const WORTH_MIN = 0.26;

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
 * Where the eye sits relative to the ship: the berth `framing()` asks for, moved the shortest
 * distance that keeps `GRAZE_MIN` on the wing.
 *
 * The berth is a horizontal offset -- back along the smoothed heading, out to one side, up by `rise`
 * -- and the wing plane runs through the ship, so what buys the angle is the eye's clearance from that
 * plane. There are two ways to buy clearance and they cost in different currencies. Height buys it one
 * metre for one metre and spends the frame's height. A sideways slide spends nothing the eye needs
 * vertically, but it buys at `sin(bank)` metres per metre, so it is a poor purchase below about 15
 * degrees of bank and a cheap one above 45. The law asks for the shortfall, pays for it with height up
 * to `LIFT_OF_RISE`, and buys the rest sideways up to the flight line -- the eye may come in to the
 * line but never across it, because across it the eye is on the wrong side of the aircraft for the
 * picture `framing()` solved, the aim point swings off to one side, and a tip leaves the frame.
 *
 * The law that shipped spent all of it sideways and all of it on a ramp: the eye reached the far side
 * of the flight line by 20 degrees of bank -- 24 m on a monitor, 32 m on a portrait phone -- and did
 * the same thing whichever way the wing was going. `observed 2026-12-17`, from the operator: "camera
 * behaves correctly when turning left, but moves way further than it should when turning right". The
 * two turn directions are not the same question, because the eye hangs to one side: banked toward the
 * side the eye is on, the plane drops away from it and nothing is owed, and banked away the plane
 * sweeps up through it. Measured over the bank range at the flight-path angles the model flies, a
 * left-hand turn now moves the chase eye at most 0.7 m anywhere in it, and at 20 degrees of right
 * bank the eye has moved 5.9 m on a monitor where its predecessor was already holding all 24. At
 * full bank the two come together -- 19.6 m against 24 on a monitor, 25.8 against 32 on a portrait
 * phone -- because looking over a wing that is standing on end costs what it costs.
 *
 * Perpendicular to a plane is the one direction that leaves the distance measured *within* it
 * untouched, so with `run` the distance from the foot of the perpendicular to the further tip the wing
 * is seen at `atan(perp / run)`, the clearance wanted is `run tan(GRAZE_MIN)`, and the shortfall is
 * the travel. Buying sideways does disturb `run` -- so the buying is measured again afterwards, and
 * what is still owed is bought a second time. Both tips lie in the plane and share `perp`, so the
 * further one is the binding tip, and it is the one that goes dark first.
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
  const c = Math.cos(berth);
  const s = Math.sin(berth);
  const { right, up } = wingFrame(bank, gamma, heading);
  // What the frame currently gets: the eye's clearance from the wing's plane, and its distance to the
  // further tip measured within that plane.
  /** @param {number[]} o @returns {{perp: number, run: number}} */
  const see = (o) => {
    const perp = o[0] * up[0] + o[1] * up[1] + o[2] * up[2];
    let run = 0;
    for (const tip of [SPAN / 2, -SPAN / 2]) {
      const d = [o[0] - tip * right[0], o[1] - tip * right[1], o[2] - tip * right[2]];
      const flat = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] - perp * perp;
      run = Math.max(run, Math.sqrt(Math.max(flat, 0)));
    }
    return { perp, run };
  };
  // The ship's own lateral axis, level, and what a metre along it is worth in clearance: exactly
  // `sin(bank)`. The axis belongs to the ship while the berth is swung by the camera's lagged heading,
  // and the two are not the same thing mid-turn; the worth does not care, because the wing normal is
  // built from the ship's heading alone.
  const nx = -Math.sin(heading);
  const nz = Math.cos(heading);
  const berth0 = [-c * rig.back + s * rig.side, rig.rise, -s * rig.back - c * rig.side];
  let o = berth0;
  let risen = 0;
  for (let pass = 0; pass < 2; pass += 1) {
    const { perp, run } = see(o);
    const want = run * Math.tan(GRAZE_MIN) - perp;
    if (want <= 1e-9) break;
    // Banked through a quarter turn the normal lies flat and height costs the frame nothing; the
    // ship's own clamps keep `bank` and `gamma` well clear of that, so the floor on `up[1]` is there
    // for whatever the airframe becomes rather than for what it is today.
    const allowance = Math.max(0, LIFT_OF_RISE * rig.rise - risen);
    const climb = Math.min(want, allowance / Math.max(up[1], 0.05));
    o = [o[0] + climb * up[0], o[1] + climb * up[1], o[2] + climb * up[2]];
    risen += climb * up[1];
    const rest = want - climb;
    const worth = Math.sin(bank);
    if (rest > 1e-9 && Math.abs(worth) > WORTH_MIN) {
      const lat = o[0] * nx + o[2] * nz;
      const due = rest / worth;
      // `-lat` is exactly the flight line: it cancels the eye's lateral offset and no further.
      const inward = -lat;
      const slide = due * inward > 0 && Math.abs(due) > Math.abs(inward) ? inward : due;
      o = [o[0] + slide * nx, o[1], o[2] + slide * nz];
    }
  }
  const seen = see(o);
  return {
    x: o[0], y: o[1], z: o[2],
    lift: Math.hypot(o[0] - berth0[0], o[1] - berth0[1], o[2] - berth0[2]),
    graze: Math.atan2(seen.perp, seen.run),
  };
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
