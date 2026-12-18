/*
 * glider.js -- a sailplane that only goes where its energy says it can.
 *
 * There is no engine and there are no knobs pretending to be one. A glider trades height for
 * forward speed along a curve -- the drag polar -- that is set by the airframe, and the whole
 * game is the arithmetic of that trade: how fast to fly between two bits of lift, when to stop
 * and circle, and whether the field is reachable from here.
 *
 * The polar is the standard shape, in true airspeed:
 *
 *     sink(V, n) = a V^3 + b n^2 / V
 *
 * Parasite drag grows with V^2 and the power needed to overcome it with V^3; induced drag falls
 * with 1/V^2 and costs 1/V. Turning costs load factor, which the n^2 term charges for: a 45
 * degree bank more than doubles the induced part, which is exactly why sitting in a thermal is
 * an expense and not a free lunch. The coefficients are fitted to a 15 m Standard Class ship --
 * 0.6 m/s minimum sink at 78 km/h, about 40:1 best glide at 105 km/h -- and `tests/polar.test.mjs`
 * holds the shape, because a polar that has drifted makes every number in the HUD a lie.
 *
 * The dynamics are the ordinary point-mass equations: the stick commands load factor, load
 * factor curves the flight path, the flight path decides whether height becomes speed or speed
 * becomes height, and the airspeed that falls out of that is what the wing actually feels.
 * Density falls with altitude, so the same stick gives a higher true speed at cloudbase than on
 * the field -- which is why the instrument shows indicated and the model flies true.
 */
import { clamp, G } from './util.js';

export const GLIDER = {
  span: 15,            // m, Standard Class
  wingArea: 10.5,      // m^2
  mass: 340,           // kg, airframe + pilot + water, all up
  stall: 17,           // m/s true, 1 g -- the wing stops flying below this
  vne: 62,             // m/s true, never exceed (223 km/h)
  a: 1.468e-5,         // s^2/m^3 -- parasite: sink grows as V^3
  b: 9.76,               // m^2/s^3 -- induced: sink falls as 1/V at 1 g
  nMax: 4.0,
  nMin: -0.5,
  /**
   * m/s -- the true speed at which the ailerons are worth their nominal roll rate. Slower the
   * wing bites harder, faster it bites less, which is why a sailplane is flicked into a thermal
   * and coaxed onto final.
   *
   * This is 130 km/h, and it is stated in metres per second because `this.v` is: the first
   * version compared the two across units, so the ratio sat pinned at its ceiling and the
   * ailerons held 78 degrees per second at 140 km/h, which is a twitchy model and a fast way
   * to find the speed floor.
   */
  rollRef: 36.1,
  /**
   * Indicated airspeed, m/s, the wing trims to with the stick released.
   *
   * It is the best-glide speed and it is not a taste: (b/a)^(1/4) is the speed that minimises
   * drag over airspeed, so a ship trimmed for level flight with hands off the stick settles at
   * the fastest it covers ground. Everything slower is bought with back pressure.
   */
  vTrim: (9.76 / 1.468e-5) ** 0.25,
  /**
   * Log-speed per unit of stick from the released trim: airspeed goes as `exp(-e * k)`, so a
   * stick position *is* a speed and the whole travel is a pilot's usable range.
   *
   * Full back stick is minimum sink -- 78 km/h, the speed to be at when the variometer is
   * singing. Full forward is about 179, which is a dash between two clouds and nothing else.
   * The two halves differ because the sky asks for far less on the slow side than on the fast.
   */
  stickAft: 0.281,
  stickFwd: 0.55,
};

/** Angle of attack, rad, at which this wing makes 1 g at `GLIDER.vTrim`. */
export const ALPHA_1G = 0.07;
/** Above about 12 degrees the wing stops making more lift, and the polar's stall term takes it. */
export const ALPHA_STALL = 0.2;
/**
 * The pitch mode: how fast the aircraft comes round to the attitude the stick has trimmed for,
 * and how hard its own rotation resists it. Both are the short period, which is the fastest thing
 * about a sailplane and still takes on the order of a second.
 */
export const SHORT_PERIOD = 3.0;
export const PITCH_DAMPING = 4.0;

/** The indicated airspeed, m/s, that this elevator position trims the ship to. */
/** @param {number} elevator @returns {number} */
export function trimSpeed(elevator) {
  const e = clamp(elevator, -1, 1);
  return GLIDER.vTrim * Math.exp(-e * (e > 0 ? GLIDER.stickAft : GLIDER.stickFwd));
}

/** ISA density ratio at altitude m. Good to well above cloudbase, which is all this needs. */
/** @param {number} alt @returns {number} */
export function densityRatio(alt) {
  const t = 1 - 0.0065 * Math.max(alt, 0) / 288.15;
  return t ** 4.2561;
}

/** True airspeed the wing needs to just fly, at load factor n. */
/** @param {number} alt @param {number} n @returns {number} */
export function stallSpeed(alt, n) {
  return GLIDER.stall * Math.sqrt(Math.max(n, 0.2) / Math.sqrt(densityRatio(alt)));
}

/** Still-air sink rate in m/s, at true airspeed V and load factor n. */
/** @param {number} V @param {number} n @returns {number} */
export function sink(V, n) {
  const v = Math.max(V, 1);
  let w = GLIDER.a * v * v * v + (GLIDER.b * n * n) / v;
  // Below the stall the wing is a flat plate: the sink the polar does not account for.
  const vs = GLIDER.stall;
  if (v < vs) w += 3.2 * ((vs - v) / vs) ** 2;
  return w;
}

/** Best glide speed (m/s true) and the ratio it buys, in still air at 1 g. */
export function bestGlide() {
  let bestV = 25;
  let bestLD = 0;
  for (let v = 16; v <= GLIDER.vne; v += 0.05) {
    const ld = v / sink(v, 1);
    if (ld > bestLD) { bestLD = ld; bestV = v; }
  }
  return { v: bestV, ld: bestLD };
}

/**
 * The speed to fly between two bits of lift, given what the variometer says the next one is.
 *
 * This is the MacCready idea, and it is the decision the game is really about. Fly faster and
 * you spend less of the leg in sink; you also pay for the speed with height, and the height has
 * to be bought back somewhere, at the rate the sky is actually offering. The optimum is the speed
 * that maximises cross-country average speed over one cycle -- glide there through sinking air,
 * circle in the next column until you have the height back -- and it is found by search over the
 * polar rather than by the textbook formula, so the answer stays the airframe's.
 *
 * The variometer reading is the air's vertical speed, which is not the rate you gain height: you
 * are still sinking inside the thermal, and a steep bank makes that worse. Hence `netClimb`, with
 * the circling speed and load factor it uses named rather than buried.
 *
 * @param {number} airSink   height of the sinking air between the columns, m/s (positive)
 * @param {number} headwind  component of wind against the leg, m/s (negative is a tail)
 * @param {number} vario     what the variometer reads in the next column, m/s
 */
export function cruise(airSink, headwind, vario) {
  const w = clamp(airSink, 0, 1.5);
  const climb = netClimb(vario);
  if (climb < 0.12) {
    // Nothing is going up: the fastest way down to a field is the best-glide speed, and saying
    // so is more useful than an optimum computed against a climb rate that does not exist.
    const g = bestGlide();
    return { v: g.v, ldCrs: g.ld, perMetre: 1 / g.ld, hoursPerHour: g.v * 3.6 * (1 - headwind / g.v) };
  }
  const hw = clamp(headwind, -20, 20);
  let best = null;
  for (let v = 18; v <= GLIDER.vne; v += 0.2) {
    const ground = v - hw;
    if (ground < 5) continue;
    const perMetre = (sink(v, 1) + w) / ground;   // height lost per metre of ground
    const avg = 1 / (1 / ground + perMetre / climb);
    if (best === null || avg > best.speed) best = { v, speed: avg, perMetre };
  }
  if (best === null) {
    // Unreachable while `hw` is clamped to 20 and the sweep runs to `GLIDER.vne`: 25 m/s of
    // true airspeed always leaves 5 m/s over the ground. Loud rather than plausible, because a
    // fallback here would be a speed-to-fly the search never made.
    throw new Error('cruise: no admissible speed in the polar sweep');
  }
  return {
    v: best.v, ldCrs: 1 / best.perMetre, perMetre: best.perMetre, hoursPerHour: best.speed * 3.6,
  };
}

/** Bank a thermal at, in radians -- tight enough to hold a core, wide enough not to wallow. */
export const CIRCLE_BANK = 0.85;
/**
 * The most bank the controls hold, radians: 57.3 degrees, a load factor of 1.86.
 *
 * This was 1.25 rad -- 71.6 degrees, 3.2 g -- and one held arrow key reached it in 1.5 s and then ran
 * away with the ship. Measured over 8 s from the day-1 release, both turn directions alike
 * (`/tmp/agent/lodex/hand.mjs`, 2026-12-18): 3.43 g, 166 km/h, a flight path of -34 degrees. A
 * point-mass aircraft with the stick centred holds 1 g rather than the 1/cos(bank) a level turn wants,
 * so a steep bank is a spiral until the player adds back pressure -- honest, but the game was handing
 * out 3.4 g for one keypress, and the operator's word for the result was that the camera "moves way
 * further than it should".
 *
 * The bank also costs the picture more than it is worth above this. The frame meets the wing from
 * behind and above, so the wing's line in the picture stands *past* the bank -- `tools/framefit.mjs`:
 * 64 degrees drawn for 45 flown, 84 for 71.6 -- and at the old limit the sailplane arrived as a
 * near-vertical blade against a horizon that stays exactly level. 1.0 rad keeps that blade under
 * ~75 degrees and the load factor inside a steep turn a sailplane is actually flown at. The game's own
 * thermal circle, which the rival pilot asks for, is `CIRCLE_BANK` -- 48.7 degrees.
 */
export const MAX_BANK = 1.0;

/** Load factor at that bank, and the speed for minimum sink there. */
export function circling() {
  const n = 1 / Math.cos(CIRCLE_BANK);
  const v = (GLIDER.b * n * n / (3 * GLIDER.a)) ** 0.25;
  return { n, v, sink: sink(v, n) };
}

/**
 * Rate of height gain while circling, given a variometer reading.
 *
 * The instrument says how the air is moving; you are sinking through it, and steeply banked. A
 * +2.0 reading is about 1.0 m/s back on the altimeter, which is the arithmetic that makes a day
 * of gliding feel like arithmetic.
 */
/** @param {number} vario @returns {number} */
export function netClimb(vario) {
  return vario - circling().sink;
}

/** What the aircraft comes to rest on the ground with, once it has stopped flying. */
/**
 * @typedef {{verticalSpeed: number, drift: number, overspeed: boolean,
 *   speed: number, soft: boolean}} Landing
 */

export class Glider {
  /**
   * @param {number} x @param {number} z east/north position, m
   * @param {number} alt height above sea level, m
   * @param {number} heading rad, from +x toward +z
   * @param {number} tas true airspeed, m/s
   * @param {number} ground terrain height under the ship, m
   */
  constructor(x, z, alt, heading, tas, ground) {
    this.x = x;
    this.z = z;
    this.alt = alt;                 // m above sea level
    this.heading = heading;         // rad, from +x toward +z
    this.v = tas;                   // m/s true
    this.gamma = 0;                 // rad, flight path angle, up positive
    this.theta = ALPHA_1G;          // rad, pitch attitude; alpha is theta minus gamma
    this.q = 0;                     // rad/s, pitch rate
    this.bank = 0;                  // rad, right positive
    this.n = 1;
    // The height the ground is at under the ship, so `agl` means what it says from the first
    // instant. It used to be seeded with `alt`, which made every freshly launched aircraft sit on
    // the ground until its first physics step: the opening frame read 0 metres, and anything that
    // asked "can I reach that field" before the first step was answered with a yes from a glider
    // standing on the runway at nine hundred metres.
    this.ground = ground;
    this.rollRate = 0;
    this.flying = true;
    /** @type {Landing|null} The way it arrived on the ground, or null while still flying. */
    this.landed = null;
    this.airborneTime = 0;
    this.wAir = 0;
    this.wind = { x: 0, z: 0, speed: 0 };
  }

  /** Indicated airspeed: what the pitot reads, which is what the pilot flies by. */
  get ias() {
    return this.v * Math.sqrt(densityRatio(this.alt));
  }

  get agl() {
    return this.alt - this.ground;
  }

  /** Vertical speed through the air, m/s -- the instrument's gross reading. */
  get climbRate() {
    return this.v * Math.sin(this.gamma);
  }

  get loadFactor() {
    return this.n;
  }

  get bankDeg() {
    return (this.bank * 180) / Math.PI;
  }

  /**
   * One physics step.
   *
   * @param {{aileron: number, elevator: number}} stick  -1..1 each
   * @param {number} dt          seconds
   * @param {import('./sky.js').Sky} sky the airmass, for vertical air speed and wind
   * @param {number} ground      terrain height under the glider, m
   */
  step(stick, dt, sky, ground) {
    this.ground = ground;
    if (this.landed !== null) return;
    this.airborneTime += dt;

    // Attitude, angle of attack, and the load factor that comes out of them.
    //
    // The elevator does not command g. It deflects the tail and leaves the aircraft to find the
    // speed at which that angle of attack carries the weight -- which is why holding the stick in
    // one place is holding a SPEED, and why `trimSpeed` can say which one. The wing then makes
    // what its angle and its speed buy it:
    //
    //     n = (V_ias / V_1g)^2 * (alpha / alpha_1g)
    //
    // Indicated airspeed, because indicated is the speed the wing feels; that is also why one
    // stick position holds the same indicated speed on the field and at cloudbase, and a faster
    // true one up there.
    //
    // Attitude is a state, and it arrives over about a second, because an aircraft is not a
    // control surface. Keep it and its damping and the phugoid damps as well; drop them and the
    // point-mass shorthand cannot damp at all. That was measured rather than argued, because the
    // argument was wrong: with attitude removed, a 12 per cent overspeed kick left the airspeed
    // swinging 23 km/h three minutes later and still swinging, and with the pitch mode at 3 rad/s
    // and 4/s the same kick settles inside a minute to 6. Overshoot the trim and the wing lifts
    // itself up and scrubs the excess off; undershoot and the nose drops and the speed is bought
    // back out of height. A gust does the same thing to the attitude, which is why hitting the
    // edge of a thermal pitches the ship rather than merely moving the variometer.
    //
    // `load` is what the bank asks of the wing. Holding a speed through a turn means carrying
    // 1/cos(bank) of the weight at that same speed -- that is what a pilot does with the stick as
    // they roll in -- so the trim angle of attack is scaled by it, and the bank is bounded by the
    // stop the controls already hold it at. Without the term the stick trimmed an angle of attack
    // rather than a speed, and a turn could only be flown at `sqrt(1/cos(bank))` *faster* than
    // trimmed: at the 57 degree stop, 140 km/h against a 103 km/h trim, and the only way to buy the
    // difference is to dive for it. Measured, the aileron held to the stop with the elevator
    // neutral swung the flight path -2.9 to -13.2 to +7.5 degrees inside twelve seconds and had not
    // settled; the chase camera, which aims along the flight path as it has to, painted that as 282
    // px of horizon moving up and down a 900 px frame. That is the report "when the plane tilts, the
    // sky tilts with it" -- and the frame itself was proved level to 0.000 degrees at every bank
    // from -71.6 to +71.6, so the camera was never where the fault lived. What a turn now costs is
    // the polar's, and it is a real bill: the induced term goes as n squared, so the stop sinks 1.51
    // m/s against 0.68 straight and level, on a flight path of -3.0 degrees against -1.4. A turn is
    // paid for out of height, which is the number the variometer is there to show, rather than out
    // of the horizon, which is the number the whole game is read off.
    const load = 1 / Math.max(Math.cos(this.bank), Math.cos(MAX_BANK));
    const alphaTrim = ALPHA_1G * (GLIDER.vTrim / trimSpeed(stick.elevator)) ** 2 * load;
    const qDot = -SHORT_PERIOD * SHORT_PERIOD * ((this.theta - this.gamma) - alphaTrim)
      - PITCH_DAMPING * this.q;
    this.q = clamp(this.q + qDot * dt, -1.5, 1.5);
    this.theta = clamp(this.theta + this.q * dt, -0.5, 0.7);
    // Past the stall extra angle of attack buys no more lift -- the drag it buys is the polar's
    // business, and `sink` already charges for it.
    const alpha = Math.min(this.theta - this.gamma, ALPHA_STALL);
    this.n = clamp((this.ias / GLIDER.vTrim) ** 2 * (alpha / ALPHA_1G),
      GLIDER.nMin, GLIDER.nMax);

    const d = windAtAlt(this.alt, sky);
    const wAir = sky.updraft(this.x, this.alt, this.z);
    // Published every step: the variometer and the wind arrow read these rather than asking the
    // sky again, so the instrument and the force that moved the glider are the same number.
    this.wAir = wAir;
    this.wind = d;

    // Roll: the aileron sets roll rate, which is why a slow wing turns sluggishly and a fast
    // one crisply, and why centring a thermal at 90 km/h takes more stick than at 130.
    const rollAuthority = clamp(GLIDER.rollRef / Math.max(this.v, 8), 0.55, 1.6);
    // 0.55 rad/s at the reference speed: 31 deg/s, which is what a Standard Class sailplane rolls at,
    // and 1.8 s from wings level to the limit. The 0.85 here before it rolled through 49 deg/s, so a
    // half-second tap on an arrow key asked for 24 degrees of bank -- more than the turn the day is
    // flown in -- and the frame arrived at the far side of the turn before the player had decided.
    this.rollRate = stick.aileron * 0.55 * rollAuthority;
    this.bank = clamp(this.bank + this.rollRate * dt, -MAX_BANK, MAX_BANK);
    if (stick.aileron === 0) this.bank *= Math.exp(-1.6 * dt);

    const n = this.n;
    const cosBank = Math.cos(this.bank);
    // Point-mass equations. Load factor in excess of 1 curves the path upward; the same excess
    // costs induced drag, so pulling is paid for out of the airspeed.
    const gammaDot = (G / Math.max(this.v, 6)) * (n * cosBank - 1);
    this.gamma = clamp(this.gamma + gammaDot * dt, -0.6, 0.6);
    const sinkHere = sink(this.v, Math.abs(n));
    const dragPerMass = G * sinkHere / Math.max(this.v, 1);
    // Along the flight path: drag takes energy, and a nose-down path trades height for it. The
    // sign here is the whole difference between a glider and a braking one, and it was upside
    // down once -- descending decelerated the ship twice as fast as level flight did.
    this.v = clamp(this.v + (-G * Math.sin(this.gamma) - dragPerMass) * dt, 8, GLIDER.vne * 1.05);
    // A coordinated turn: the nose swings at `g tan(bank) / v`. The chase camera leads by that much,
    // and measures it off this angle's own motion rather than reading it from here (`camStep`).
    this.heading += ((G * Math.tan(this.bank)) / Math.max(this.v, 6)) * dt;

    this.alt += (this.v * Math.sin(this.gamma) + wAir) * dt;
    this.x += (this.v * Math.cos(this.gamma) * Math.cos(this.heading) + d.x) * dt;
    this.z += (this.v * Math.cos(this.gamma) * Math.sin(this.heading) + d.z) * dt;

    if (this.alt <= ground) {
      this.alt = ground;
      const vs = this.v * Math.sin(this.gamma);
      this.landed = {
        verticalSpeed: vs,
        drift: d.speed,
        overspeed: this.v > GLIDER.vne,
        speed: this.v,
        soft: vs > -2.2 && this.v < 38,
      };
      this.flying = false;
      this.gamma = 0;
      this.bank = 0;
    }
  }
}

/** Wind at a height: delegated to the airmass so the sky owns the profile. */
/**
 * @param {number} alt
 * @param {import('./sky.js').Sky} sky
 * @returns {{x: number, z: number, speed: number}}
 */
export function windAtAlt(alt, sky) {
  return sky.wind(alt);
}
