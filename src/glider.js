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
};

/** ISA density ratio at altitude m. Good to well above cloudbase, which is all this needs. */
export function densityRatio(alt) {
  const t = 1 - 0.0065 * Math.max(alt, 0) / 288.15;
  return t ** 4.2561;
}

/** True airspeed the wing needs to just fly, at load factor n. */
export function stallSpeed(alt, n) {
  return GLIDER.stall * Math.sqrt(Math.max(n, 0.2) / Math.sqrt(densityRatio(alt)));
}

/** Still-air sink rate in m/s, at true airspeed V and load factor n. */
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
  return {
    v: best.v, ldCrs: 1 / best.perMetre, perMetre: best.perMetre, hoursPerHour: best.speed * 3.6,
  };
}

/** Bank a thermal at, in radians -- tight enough to hold a core, wide enough not to wallow. */
export const CIRCLE_BANK = 0.85;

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
export function netClimb(vario) {
  return vario - circling().sink;
}

export class Glider {
  constructor(x, z, alt, heading, tas) {
    this.x = x;
    this.z = z;
    this.alt = alt;                 // m above sea level
    this.heading = heading;         // rad, from +x toward +z
    this.v = tas;                   // m/s true
    this.gamma = 0;                 // rad, flight path angle, up positive
    this.bank = 0;                  // rad, right positive
    this.n = 1;
    this.nCommand = 1;
    this.ground = alt;
    this.rollRate = 0;
    this.flying = true;
    this.landed = null;             // {why, verticalSpeed, drift, overspeed} once on the ground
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
   * @param {object} sky         the airmass, for vertical air speed and wind
   * @param {number} ground      terrain height under the glider, m
   */
  step(stick, dt, sky, ground) {
    this.ground = ground;
    if (this.landed !== null) return;
    this.airborneTime += dt;

    // The stick commands load factor, and the wing gets there in about a quarter second --
    // the phugoid-period response, not a switch.
    const want = clamp(1 + stick.elevator * 1.9, GLIDER.nMin, GLIDER.nMax);
    // A wing cannot hold 2 g at walking pace: available load factor scales with (V/Vs)^2.
    const capable = GLIDER.nMax * (this.v / GLIDER.stall) ** 2;
    this.nCommand = Math.min(want, Math.max(capable, 0.3));
    this.n += (this.nCommand - this.n) * clamp(dt * 5, 0, 1);

    const d = windAtAlt(this.alt, sky);
    const wAir = sky.updraft(this.x, this.alt, this.z);
    // Published every step: the variometer and the wind arrow read these rather than asking the
    // sky again, so the instrument and the force that moved the glider are the same number.
    this.wAir = wAir;
    this.wind = d;

    // Roll: the aileron sets roll rate, which is why a slow wing turns sluggishly and a fast
    // one crisply, and why centring a thermal at 90 km/h takes more stick than at 130.
    const rollAuthority = clamp(130 / Math.max(this.v, 20), 0.55, 1.6);
    this.rollRate = stick.aileron * 0.85 * rollAuthority;
    this.bank = clamp(this.bank + this.rollRate * dt, -1.25, 1.25);
    if (stick.aileron === 0) this.bank *= Math.exp(-1.6 * dt);

    const n = this.n;
    const cosBank = Math.cos(this.bank);
    // Point-mass equations. Load factor in excess of 1 curves the path upward; the same excess
    // costs induced drag, so pulling is paid for out of the airspeed.
    const gammaDot = (G / Math.max(this.v, 6)) * (n * cosBank - 1);
    this.gamma = clamp(this.gamma + gammaDot * dt, -0.6, 0.6);
    const sinkHere = sink(this.v, Math.abs(n));
    const dragPerMass = G * sinkHere / Math.max(this.v, 1);
    this.v = clamp(this.v + (G * Math.sin(this.gamma) - dragPerMass) * dt, 8, GLIDER.vne * 1.05);
    this.heading += (G * Math.tan(this.bank) / Math.max(this.v, 6)) * dt;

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
export function windAtAlt(alt, sky) {
  return sky.wind(alt);
}
