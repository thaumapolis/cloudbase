/*
 * sky.js -- the airmass: wind, the thermals that rise in it, and the clouds they build.
 *
 * This is the half of the project that has to be a simulation rather than a stage set. A thermal
 * here is not a cylinder of "+3 m/s" placed where the designer wants lift. It is a column of air
 * that a patch of sun-warmed ground lets go of, climbs at about the rate its own buoyancy buys,
 * widens as it drags neighbouring air along with it, and cools. If it reaches the condensation
 * level the water in it becomes visible, and *that* is the cloud. So:
 *
 *   - the cloud field is an output of the convection, not a texture above it. A cumulus piling
 *     upward is being fed right now; one flattening, greying and spreading has stopped, and the
 *     lift under it is going with it;
 *   - the wind strengthens with height, so a column is a leaning one and the cloud sits downwind
 *     of the ground it came from -- by about the height of the cloudbase, which is why a pilot
 *     aims at where the lift *was* rather than under the cloud. That displacement is not a fudge
 *     and not a constant: it falls out of the wind profile divided by the source's own climb
 *     rate, so a weak thermal is displaced further than a strong one from the same patch;
 *   - a source lets go for a few minutes and then stops. When it does, the column detaches at the
 *     ground and the lump of rising air drifts away and dies -- and so does the cloud that lump was
 *     holding up, on its own now, drifting and thinning while the next pulse from the same ground
 *     starts a fresh one. That queue is a cumulus street, and it is why a pilot looks for lift at
 *     the near end of a line of cloud rather than under any of it;
 *   - above the condensation level the rising air is no longer cooling dry: condensation returns
 *     heat, so the cloud keeps climbing toward the inversion after the momentum a glider can spend
 *     has gone. That is why cumulus are deep rather than lenses, and why a tall cloud is the
 *     promise of a deep one rather than a guarantee of lift all the way up;
 *   - ridge lift falls out of the terrain gradient dotted into the wind, so a hill the wind
 *     touches makes lift and the lee of it does not, with no rule written anywhere about hills;
 *   - the sources are placed by how hard the afternoon sun is hitting the ground, so a south
 *     flank is a thermal and a valley floor is not.
 *
 * None of that is a tuning knob: it is the same four ingredients -- sun-warmed ground, buoyant
 * rise, entrainment, condensation -- that a pilot reads the sky with.
 */
import { clamp, hypot2, rng } from './util.js';
import { heightAt, insolation, MAP_SIZE } from './terrain.js';

// Condensation level: the height a rising packet of this afternoon's air reaches while still
// drying out, so every cloud in sight has its base here. 1,250 m puts the tops of the good
// ones within a Standard Class sailplane's reach and the bases well above the ridge.
export const LCL = 1250;
/** Air cools as it rises, and the ground warms it again; this is the well-mixed layer's lid. */
export const INVERSION = 2350;
export const SUBSIDENCE = -0.22;

/**
 * The wind the day is made of: from the south-southeast, so it runs up the slope of the
 * ridge that the airfield looks at, strengthening and backing a little with height. `to` is
 * the direction the air travels, in radians, measured from +x (east) toward +z (south), so
 * -1.35 is mostly north with a lean to the east.
 */
export const WIND = { to: -1.35, surface: 2.4, top: 7.2, topAt: 1600, veer: 0.2 };

/**
 * Wind at a height, in m/s toward (+x, +z). A gradient rather than one vector, because the
 * gradient is the entire reason a cloud and its lift are in different places.
 */
/**
 * @param {number} y @returns {{x: number, z: number, speed: number}}
 */
export function windAt(y) {
  const t = clamp((y - 10) / (WIND.topAt - 10), 0, 1);
  const speed = WIND.surface + (WIND.top - WIND.surface) * t;
  // A slow veer with height, so the streets are not perfectly straight lines.
  const bearing = WIND.to + WIND.veer * t;
  return { x: Math.cos(bearing) * speed, z: Math.sin(bearing) * speed, speed };
}

/**
 * Metres you can see once you are inside a cumulus. Held to the middle of the 50-200 m that
 * aviation meteorology quotes, because the ramp is what a player feels: at 90 m a glider crosses it
 * in three seconds, which is the sudden white they report rather than a gradual mist.
 */
export const CLOUD_VIS = 90;
/**
 * How far inside the drawn silhouette the blindness envelope sits, as a fraction of the radius.
 *
 * Just over 1.0 because the vertex shader's lobes push the drawn surface out past the smooth pile
 * this measures, by up to a fifth of a radius. At 0.82 the eye travelled a hundred and fifty metres
 * inside the cloud before anything happened, and spent them looking at the inside of a shell; at
 * 1.05 the whiteness begins about where the drawn skin is, and on the side of a lobe that happens
 * to be tucked in it begins some tens of metres early -- a ramp starting early reads as haze
 * building as you come in, which is a smaller lie than a grey room.
 */
export const BLIND_ENVELOPE = 1.05;

/**
 * The water fraction at which a pile starts blocking the view, and the span over which that
 * weight runs to one.
 *
 * `opacity` is the model's own measure of how much water is in a pile, so it does duty as the
 * extinction weight, and the floor is what lets a remnant thinned to a tenth still show a pilot
 * out of it.  The renderer weights the same shell's alpha with these two as well: one medium
 * should not be asked twice about how much of it there is, and when the two disagreed a
 * half-water pile painted as solid as a full one.
 */
export const SOLID_FLOOR = 0.25;
export const SOLID_SPAN = 0.30;

/**
 * How much of a pile's water counts as medium, on the ramp `blindness` weights itself with.
 *
 * Exported because the renderer asks the same question about the same medium from the other side:
 * `blindness` multiplies this by the way out of the pile and asks whether the eye can see, and the
 * shell multiplies it by the chord across the pile and asks what a pixel hides.  One ramp, two
 * path lengths -- the version where each side kept its own weight is how a pilot came to be shown
 * a cloud the instruments insisted was clear air.
 *
 * @param {number} opacity @returns {number}
 */
export function solid(opacity) {
  return Math.max(0, Math.min(1, (opacity - SOLID_FLOOR) / SOLID_SPAN));
}

/**
 * The afternoon, as a clock.
 *
 * Everything above the paragraph about a source letting go has always assumed a day that runs
 * somewhere; what it never said is where.  A frozen sun and a steady ground made the sky a
 * still life: the same seven to twenty columns at the fortieth second as at the ninth minute, so
 * a pilot who found the lift had nothing left to plan against, and a pilot who did not had an
 * infinitely patient afternoon.
 *
 * A real one ends.  Insolation falls, the ground stops paying for thermals, the sources let go
 * for the last time, and the clouds that are left are the ones already in the air -- which this
 * sky already knows how to age, because a remnant is exactly that: detached, drifting, its base
 * climbing as it thins.  So the only thing the clock has to add is the falling `heat`, and the
 * dying sky is the mechanism the street queue already builds.
 *
 * The compression is the game's, and its size is set by the task rather than by taste.  The air
 * this model makes carries a glider along the legs at 57 km/h at forecast pace and 82 km/h in the
 * day's best cores (measured in `tests/task.test.mjs`), and the longest day the setter offers is
 * 50 km, so an afternoon shorter than forty minutes would end a flown task rather than test it.
 * Twenty-four hundred seconds covers five and a half hours -- eight minutes of afternoon to the
 * minute of flight, and the base-evaporation rate below is written against that.
 *
 * What is *not* compressed is the ordering, and the ordering is the game: the lift is already
 * working at the launch, peaks at eleven minutes, halves by twenty-five, and stops feeding thirty
 * three minutes in, leaving the remnants to age out the last seven.  A task has to be planned
 * around that, which is what a cross-country day actually is.
 */
export const START_HOUR = 14.4;      // 14:24, the launch, with the best of it still to come
export const SUNSET_HOUR = 18.9;     // 18:54, when the ground stops working
export const AFTERNOON_SECONDS = 2400;

/** Hour of the day at `time` seconds into the afternoon, clamped so a long flight does not leave the day. */
/** @param {number} time @returns {number} */
export function hourAt(time) {
  return START_HOUR + clamp(time / AFTERNOON_SECONDS, 0, 1) * (SUNSET_HOUR - START_HOUR);
}

/**
 * How wide a stopped cloud may be, relative to how deep it is.  1.6 is aspect 3.2; the test band
 * for a remnant still visible enough to matter is 4.5, and the median measured over the whole
 * afternoon with this bound in place is well under 3.
 */
const REMNANT_SPREAD = 1.6;

/** Where the sun is at the start of the afternoon, which is when the ground is surveyed for sources. */
const SUNRISE_HOUR = 5.2;
const SUN_MAX_ELEV = 0.98;   // radians -- 56 degrees, a high English summer sun
const AZ_SUNRISE = 1.36;     // radians from north, clockwise: east-north-east
const AZ_SUNSET = 5.00;      // ... round to west-north-west

/**
 * Unit vector toward the sun at this hour, in the game's axes: +x east, +y up, -z north.
 *
 * The arc is the one a mid-latitude day draws -- rising in the east, due south at two, setting in
 * the west-north-west -- with elevation as a sine across the daylight hours rather than a
 * site/declination calculation, because what the game needs is the SHAPE of the afternoon: a sun
 * high enough at the launch that a cloud's shadow sits under it, raking the fields by five, and
 * flat enough at the end that every hedgerow casts.
 *
 * A shadow is not a cue for the lift, whatever soaring folklore says, and moving the sun makes the
 * point instead of merely stating it: a shadow is cast away from the sun, which travels two hundred
 * and fifty degrees across this afternoon, while a column leans with the wind, which does not
 * change. A dark patch on the ground marks the cloud. The lift is where the column meets the
 * ground, which is upwind of the cloud -- see the README.
 */
/** @param {number} hour @returns {Vec3} */
export function sunAt(hour) {
  const day = clamp((hour - SUNRISE_HOUR) / (SUNSET_HOUR - SUNRISE_HOUR), 0, 1);
  const elev = lightAt(hour) * SUN_MAX_ELEV;
  const azim = AZ_SUNRISE + (AZ_SUNSET - AZ_SUNRISE) * day;
  const horiz = Math.cos(elev);
  return [Math.sin(azim) * horiz, Math.sin(elev), -Math.cos(azim) * horiz];
}

/**
 * How much light reaches the ground at this hour, 0 at either horizon.
 *
 * The sine `sunAt` puts the sun on, asked for the ground rather than for the sky. It is the
 * input to the store below, and it is deliberately the same number and not a second curve that
 * happens to agree with it.
 */
/** @param {number} hour @returns {number} */
function lightAt(hour) {
  const day = clamp((hour - SUNRISE_HOUR) / (SUNSET_HOUR - SUNRISE_HOUR), 0, 1);
  return Math.max(0, Math.sin(Math.PI * day));
}

/**
 * How hard the ground is driving thermals, 0-1 -- an afternoon integrated, not drawn.
 *
 * The ground is a heat store: soil and the air in contact with it warm slowly and give it back
 * slowly, so the drive lags the sun, and the lag is why an afternoon has a second half to plan
 * around.  The surplus goes quickly once the sun drops into the haze, because then there is
 * nothing left holding the store up: two time constants, one for the sun and one for its absence,
 * and no shape imposed between them.
 *
 * `STORE_TAU` is the only dial and it is calibrated rather than tasted.  At four hours the peak
 * lands at 14:58 -- the hour a pilot who has flown a task expects, and the hour this file used to
 * assert by hand.  `tests/sky.test.mjs` holds that hour, so turning the dial says out loud what
 * the afternoon then does instead of quietly moving the best flying of the day.
 *
 * What the store says and the ramps did not: the afternoon keeps most of its drive until nearly
 * sunset -- 0.85 of the peak at 17:30, against the 0.34 the ramps drew -- and then goes in the
 * last quarter-hour.  A half-way version of that is not available to a store, which is the point
 * of it: the lift that is left at 17:30 is the same heat that was put in before three.
 */
const STORE_TAU = 4.0 * 3600;    // s: how long the ground holds what the sun put into it
const NIGHT_TAU = 0.30 * 3600;   // s: once the light is under HAZE_LINE the surplus stops
/**
 * The light below which the store stops being filled, 0.2 of the day's brightest minute.
 *
 * That is the sun 11 degrees up, three quarters of an hour before it sets -- the long path
 * through the air takes the surplus before the sun is anywhere near the horizon, which is why
 * a pilot says a day "goes" well before sunset rather than at it.
 */
const HAZE_LINE = 0.20;

/** Minutes from half past four in the morning, at which the store holds this much heat. */
const HEAT_STEP = 60;            // s of model time per integration step
const HEAT_FROM = SUNRISE_HOUR - 0.5;
const HEAT_TABLE = (() => {
  /** @type {number[]} */
  const out = [];
  let store = 0;
  for (let s = HEAT_FROM * 3600; s <= SUNSET_HOUR * 3600 + 1; s += HEAT_STEP) {
    const light = lightAt(s / 3600);
    store += (light - store) / (light < HAZE_LINE ? NIGHT_TAU : STORE_TAU) * HEAT_STEP;
    out.push(store);
  }
  const top = out.reduce((m, v) => Math.max(m, v), 0);
  return out.map((v) => v / top);
})();

/** @param {number} hour @returns {number} */
export function heatAt(hour) {
  const x = (hour - HEAT_FROM) * (3600 / HEAT_STEP);
  const i = clamp(Math.floor(x), 0, HEAT_TABLE.length - 2);
  return clamp(HEAT_TABLE[i] + (HEAT_TABLE[i + 1] - HEAT_TABLE[i]) * (x - i), 0, 1);
}

/**
 * The hour the afternoon peaks at, measured off the store.
 *
 * An output, not a constant: it is where `HEAT_TABLE` is highest, so it moves when `STORE_TAU`
 * does, and the tests that plan a flight around the peak are then planning around the same hour
 * the model has.
 */
export const PEAK_HOUR = (() => {
  let best = 0;
  for (let i = 1; i < HEAT_TABLE.length; i += 1) {
    if (HEAT_TABLE[i] > HEAT_TABLE[best]) best = i;
  }
  return HEAT_FROM + best * (HEAT_STEP / 3600);
})();

const BUBBLE_RISE = 0.86;   // a packet climbs at a little under its own peak vertical speed
const ENTRAIN = 0.20;       // metres of radius gained per metre of climb
const DILUTE = 0.00028;     // per metre of climb: buoyancy spent dragging neighbours along
/** Below this much afternoon a patch of ground stops letting go of packets altogether. */
const SOURCE_FLOOR = 0.12;

/**
 * How long a day is run before the player is put in it, in seconds of model time.
 *
 * Longer than the longest pulse a patch has (`period` tops out at 880 s), so every patch has been
 * through a stop and a restart and the population is the afternoon's, not a first frame's.
 */
const WARM_UP_SECONDS = 1500;
/** The convergent air around a column: its size relative to the core, and where it stops. */
const FRINGE = 0.30;        // peak inflow as a fraction of the core's own vertical speed
const FRINGE_CUT2 = 12.0;   // (radius / column radius)^2: nothing beyond 3.5 radii is claimed
/**
 * How much faster a packet climbs once it is above the condensation level.
 *
 * Below it, a rising packet cools dry-adiabatically and spends its buoyancy dragging neighbouring
 * air along, which is what `DILUTE` is.  Above it, condensation returns heat at roughly the moist
 * adiabatic rate, so the packet is warmer than its surroundings again and climbs on.  This factor
 * is the whole reason a cumulus is deep rather than a 200 m lens sitting on the damp layer: on the
 * dry profile alone, the last kilometre up to the inversion would take a thermal a quarter of an
 * hour, which is longer than a source keeps letting go, and no cloud in this sky would ever stand
 * up.  It is also why the lift under a tall cloud reaches most of the way to its base -- which is
 * true, and is what a pilot climbing toward cloudbase is betting on.
 */
const MOIST_GAIN = 2.6;

/**
 * Where the wind has carried air by the time it reaches a height, as an integral over *height*.
 *
 * A column's vertical speed is `BUBBLE_RISE * w0 / (1 + DILUTE * h)`, invertible in closed form,
 * so the time spent between two heights is arithmetic and the drift is an integral along height
 * of the wind times that time. Tabulating the two integrals once turns the whole lean of a
 * thermal into two lookups and a divide by the source's strength -- which matters, because
 * `updraft` runs on every physics step and over every source in the county.
 */
const DRIFT_STEP = 20;
const DRIFT_TOP = 3200;
const DRIFT_N = Math.ceil(DRIFT_TOP / DRIFT_STEP) + 1;
const driftA = new Float32Array(2 * DRIFT_N);   // of wind * (1 + DILUTE * y)
const driftB = new Float32Array(2 * DRIFT_N);   // of wind alone
for (let i = 1; i < DRIFT_N; i += 1) {
  const y = (i - 0.5) * DRIFT_STEP;
  const w = windAt(y);
  const k = 1 + DILUTE * y;
  driftA[2 * i] = driftA[2 * (i - 1)] + w.x * k * DRIFT_STEP;
  driftA[2 * i + 1] = driftA[2 * (i - 1) + 1] + w.z * k * DRIFT_STEP;
  driftB[2 * i] = driftB[2 * (i - 1)] + w.x * DRIFT_STEP;
  driftB[2 * i + 1] = driftB[2 * (i - 1) + 1] + w.z * DRIFT_STEP;
}

/** @param {Float32Array} table @param {number} y @returns {number[]} */
function tableAt(table, y) {
  const t = clamp(y, 0, DRIFT_TOP) / DRIFT_STEP;
  const i = Math.min(Math.floor(t), DRIFT_N - 2);
  const f = t - i;
  return [table[2 * i] + (table[2 * (i + 1)] - table[2 * i]) * f,
    table[2 * i + 1] + (table[2 * (i + 1) + 1] - table[2 * i + 1]) * f];
}

/** Scratch so a per-step lookup allocates nothing. */
const LEAN = { dx: 0, dz: 0, dt: 0 };

/**
 * How far the wind has carried air that rose from `y0` to `y`, and how long it took.
 *
 * Writes into and returns `LEAN`. The displacement is longer for a weak source, because it spent
 * longer in the wind getting there: the same patch of ground pushes a strong column up almost
 * under its cloud and a soft one a kilometre and a half downwind.
 */
/**
 * @param {number} y0 @param {number} y @param {number} w0
 * @returns {{dx: number, dz: number, dt: number}}
 */
function lean(y0, y, w0) {
  const a0 = tableAt(driftA, y0);
  const a1 = tableAt(driftA, y);
  const b0 = tableAt(driftB, y0);
  const b1 = tableAt(driftB, y);
  const inv = 1 / (BUBBLE_RISE * w0);
  LEAN.dx = ((a1[0] - a0[0]) - DILUTE * y0 * (b1[0] - b0[0])) * inv;
  LEAN.dz = ((a1[1] - a0[1]) - DILUTE * y0 * (b1[1] - b0[1])) * inv;
  const rise = y - y0;
  LEAN.dt = (rise + DILUTE * (0.5 * (y * y - y0 * y0) - y0 * rise)) * inv;
  return LEAN;
}

/**
 * A patch of ground that lets go of thermals, and the column it is holding up right now.
 *
 * The column is the unit, not the bubble. This matters and was wrong once: a bubble that climbs
 * takes its lift with it, so a sky of bubbles has nothing left at two hundred feet for a glider
 * that has just run out of height, and the same sky keeps its clouds a thousand feet up where
 * nothing can reach them. A real source works for minutes at a time, and the air below the
 * leading bubble is still rising.
 */
class Source {
  /**
   * @param {number} x @param {number} z east/north of the patch, m
   * @param {number} y ground height there, m
   * @param {number} q insolation at the patch, 0-1
   * @param {number} seed @param {Rand} r the day's stream, for the rhythm of this patch
   */
  constructor(x, z, y, q, seed, r) {
    this.x = x;
    this.z = z;
    this.y = y;
    this.q = q;
    this.seed = seed;
    /** Lift at the ground, in m/s, before entrainment has spent any of it. */
    this.w0 = 1.15 + 2.9 * q;
    this.r0 = 300 + 220 * q;
    // A hot patch talks nearly all afternoon, with pauses: it lets go every few minutes rather
    // than working for ten and then going cold for five, and the difference matters because the
    // column has to climb from the ground each time it restarts.  At the old 50-78% most sources
    // spent their whole on-phase getting up to the condensation level and never made it, which left
    // a blue sky with four clouds in it on a day the README calls good.
    this.period = 520 + r() * 360;
    this.onFrac = 0.68 + r() * 0.26;
    this.offset = r() * this.period;
    /** Top of the connected column. Nothing above it is rising, which is what truncates lift. */
    this.top = y;
    this.active = false;
    /**
     * How hard the afternoon is driving this patch, 0-1, written by `Sky.step` every tick.
     *
     * It is a field rather than an argument because the answer is wanted in three places that
     * already take a height -- the core's speed, the reach of the shaft, and whether the patch is
     * letting go at all -- and an argument added to each would be the same number carried three
     * times.  One is the honest default: a source built outside a running sky is in full afternoon.
     */
    this.heat = 1;
  }

  /** @param {number} time @returns {boolean} */
  on(time) {
    if (this.heat < SOURCE_FLOOR) return false;
    // A true modulo, not JavaScript's: `-100 % 700` is -100, which is less than any positive
    // threshold, so a phase asked about before the clock reached zero came back "talking" every
    // time. That is only reachable from `mature()`, which runs the morning at a negative time so
    // `hourAt` holds the light at the launch -- and it put every column in the sky at the inversion.
    const phase = ((time + this.offset) % this.period + this.period) % this.period;
    return phase < this.onFrac * this.period;
  }

  /** Vertical speed at the core, at a height inside the column. */
  /** @param {number} y @returns {number} */
  wAt(y) {
    return this.w0 * this.heat / (1 + DILUTE * Math.max(y - this.y, 0));
  }

  /** Radius of the column at a height: entrainment is the whole reason lift is wide and weak. */
  /** @param {number} y @returns {number} */
  radiusAt(y) {
    return this.r0 + ENTRAIN * Math.max(y - this.y, 0);
  }

  /** Where the axis is at a height, after the wind has leaned it. */
  /** @param {number} y @returns {{x: number, z: number}} */
  axis(y) {
    const s = lean(this.y, y, this.w0);
    return { x: this.x + s.dx, z: this.z + s.dz };
  }

  /** @param {number} x @param {number} y @param {number} z @returns {number} */
  at(x, y, z) {
    if (!this.active || y < this.y - 10 || y > this.top) return 0;
    const s = lean(this.y, y, this.w0);
    const r = this.radiusAt(y);
    const dx = x - (this.x + s.dx);
    const dz = z - (this.z + s.dz);
    const rad2 = (dx * dx + dz * dz) / (r * r);
    if (rad2 > FRINGE_CUT2) return 0;
    // The top of a building column is where it is mixing outward into dry air, so the last couple
    // of hundred metres are softer than the shaft beneath them.
    const tip = 0.35 + 0.65 * clamp((this.top - y) / 200, 0, 1);
    // Continuity.  A column lifting 3 m/s through its own 1.2 km cross-section has to have air
    // arriving from somewhere, and it arrives from a circle several times wider than the core --
    // shallow, convergent, and far more weakly marked than the shaft, but there.  The shape is a
    // shell rather than a second bell: on the axis the inflow has already been swallowed by the
    // column, so it peaks at about two radii out and dies before 3.5.  It exists for the player as
    // much as for the arithmetic: without it a variometer reads the same -0.22 ten kilometres from
    // working sky as it does one kilometre from it, and the one piece of information a cross-country
    // pilot uses to decide which way to turn is missing from the instrument panel.
    const shell = FRINGE * (rad2 / 4) * Math.exp(-rad2 / 4);
    return (this.wAt(y) * Math.exp(-rad2 * 1.15) + this.wAt(y) * shell) * tip;
  }
}

/** A column whose source has stopped: the lump is cut off, drifts away, and dilutes to nothing. */
/**
 * The cloud a source's column is holding up. `cloudOf` makes one; `skyField` feeds and ages
 * them; `render.js` draws them and `blindness` measures them. Owned here, rather than in the
 * shared declaration file, because `source` is this module's `Source` and nothing outside can
 * name it.
 */
/**
 * @typedef {{seed: number, x: number, z: number, base: number, top: number, r: number,
 *   opacity: number, feed: number, strength: number, targetTop: number, targetX: number,
 *   targetZ: number, owned: boolean, dead: boolean, source: Source}} Cloud
 */

class Parcel {
  /** @param {Source} s */
  constructor(s) {
    const a = s.axis(s.top);
    this.x = a.x;
    this.z = a.z;
    this.y = s.top;
    this.w = s.wAt(s.top);
    this.r = s.radiusAt(s.top);
    this.age = 0;
    this.dead = false;
  }

  /** @param {number} dt @returns {void} */
  step(dt) {
    this.age += dt;
    const w = this.w * Math.exp(-this.age / 260);
    this.y += w * BUBBLE_RISE * dt;
    const d = windAt(this.y);
    this.x += d.x * dt;
    this.z += d.z * dt;
    if (this.age > 600 || this.y > INVERSION) this.dead = true;
  }

  /** @param {number} x @param {number} y @param {number} z @returns {number} */
  at(x, y, z) {
    const r = this.r + 0.4 * ENTRAIN * this.w * this.age;
    const dx = x - this.x;
    const dz = z - this.z;
    const rad2 = (dx * dx + dz * dz) / (r * r);
    if (rad2 > 3.6) return 0;
    const dy = (y - this.y) / 420;
    return this.w * Math.exp(-this.age / 200) * Math.exp(-dy * dy * 0.8) * Math.exp(-rad2);
  }
}

/**
 * The cloud a source's column is holding up, standing where that column's axis is.
 *
 * Both the mature day and the frame-by-frame field need this, and the two must not disagree about
 * what a cloud is made of: `mature` used to seed only the columns, so the very first frame of the
 * game -- the one under the opening card -- was a clear blue sky, because clouds were otherwise
 * born on the first step.
 */
/** @param {Source} s @returns {Cloud} */
function cloudOf(s) {
  const a = s.axis(Math.min(s.top, LCL));
  return {
    seed: s.seed, x: a.x, z: a.z, base: LCL, top: LCL + 60, r: 90, opacity: 0, feed: 0,
    strength: clamp(s.wAt(LCL) / 2.6, 0, 1), targetTop: s.top, targetX: a.x, targetZ: a.z,
    owned: true, dead: false, source: s,
  };
}

export class Sky {
  /**
   * @param {number} seed        the day
   * @param {Heightmap} height   the terrain heightmap, read for sources and ridge lift
   * @param {Vec3} sunDir        unit vector toward the sun, same one the renderer uses
   */
  constructor(seed, height, sunDir) {
    this.seed = seed;
    this.height = height;
    this.sunDir = sunDir;
    /** @type {Parcel[]} Detached columns, still rising and thinning. */
    this.parcels = [];
    /** @type {Cloud[]} One per source that has built something, plus the remnants. */
    this.clouds = [];
    this.time = 0;
    /** Where the afternoon is, and how hard the ground is driving. Both move while you fly. */
    this.hour = START_HOUR;
    this.heat = heatAt(START_HOUR);
    const r = rng(seed);
    // Sources: sample the map on a grid, keep the patches the sun hits hardest.  Only a fifth of
    // them hold a cloud at any moment -- the rest are between pulses -- so this number is the
    // number of clouds times five, not divided by it.  Measured on this map with 64 sources: 7-20
    // columns feeding at a time, and a nearest cloud 9-19 km away in the frame through ten minutes
    // of flying towards it.  That is not what a Tuesday in England is.  A pilot expects to find
    // lift again a couple of kilometres after the last one, and the version before the 64 (46
    // sources, 2.6 km apart, best-ground-first) put the airfield in a six kilometre gap, which
    // meant the first thing a new player saw was an empty sky and nothing in it to fly to.
    const cands = [];
    const n = new Float64Array(3);
    for (let j = 0; j < 90; j += 1) {
      for (let i = 0; i < 90; i += 1) {
        const x = (i / 89 - 0.5) * MAP_SIZE * 0.78;
        const z = (j / 89 - 0.5) * MAP_SIZE * 0.78;
        const q = insolation(height, x, z, sunDir, n);
        // The valley floor is flat and the ridge top is windy and cold; the best cores start
        // on the flanks where the sun has something to work on.
        const y = heightAt(height, x, z);
        const score = q * (y > 15 ? 1 : 0.35);
        if (score > 0.42) cands.push({ x, z, q: score, y });
      }
    }
    cands.sort((a, b) => b.q - a.q);
    this.sources = [];
    for (let i = 0; i < cands.length && this.sources.length < 88; i += 1) {
      const c = cands[i];
      // Keep them apart: a thermal street, not a hedge of cores.
      let far = true;
      for (const s of this.sources) {
        if (hypot2(c.x - s.x, c.z - s.z) < 1700) { far = false; break; }
      }
      if (!far) continue;
      this.sources.push(new Source(c.x, c.z, c.y, clamp(c.q, 0.3, 1), Math.floor(r() * 1e6), r));
    }
    this.mature();
  }

  /**
   * Run the morning, rather than draw it.
   *
   * A sky that starts empty has no picture for the first two minutes and no game either, because
   * everything to aim at is invisible. So the day used to be seeded by hand: every source handed a
   * column through the cloudbase, some left still building -- the blue thermals, lift with no cloud
   * over it, the best pilot's best tool -- and a couple already cut off and dying. The opening frame
   * was beautiful, and it was not this model's. A column starts again from the ground every time its
   * patch lets go again (`step`), so the seeded tops relaxed away while the player watched: measured
   * from the seed, the sources reaching the condensation level fell from 56 to 10 inside the first
   * five minutes of a *warming* afternoon. The picture a stranger is certain to see was the one being
   * taken away from them.
   *
   * So the day is stepped for `WARM_UP_SECONDS` before anybody arrives. `hourAt` clamps, so every
   * one of those steps is at the launch hour -- which is the honest thing for a clock that starts at
   * the launch -- and the run ends exactly at zero, so the phases the patches were left in are the
   * phases the player finds. What comes out is the model's own population and nothing else: cloud
   * over the patches talking through the condensation level, blue columns over the ones that have
   * not reached it yet, remnants drifting off the ones that stopped. It is thinner than the
   * hand-seeded sky was, and it is the sky that stays.
   */
  mature() {
    const dt = 0.5;   // s of model time per step: a settled sky needs whole pulse cycles, not frames
    this.time = -WARM_UP_SECONDS;
    for (let i = 0; i < WARM_UP_SECONDS / dt; i += 1) this.step(dt);
  }

  /**
   * The cloud field, derived from the convection frame by frame.
   *
   * A cloud exists where a source's column has reached the damp layer, at the height the column
   * got to, and above the axis the wind has leaned it to. A cloud is one pulse's: cut off, it
   * drifts and thins out and is never claimed again, and the next pulse starts its own. Watching
   * one go is the way "the thermal has gone" is actually legible from the cockpit, and it is why a
   * pilot who waits too long under a flattening cloud lands out.
   */
  /** @param {number} dt @returns {void} */
  skyField(dt) {
    // Ownership is settled before the feed flags are cleared. A cloud belongs to the pulse that is
    // holding it up, and the moment that pulse stops the cloud is on its own for good: it goes on
    // making its own way downwind and thins out, and the next pulse starts a fresh one at the axis.
    // Both alternatives here were tried and measured, and both were wrong -- holding a cloud at the
    // condensation level for its patch made one cloud sit pinned over the ground while the wind
    // tried to take it away, and letting it drift until it was disqualified let the patch pull the
    // same cloud back across a kilometre of sky. A real cumulus is one thermal's, about ten minutes
    // old, and the sky is a queue of them leaving the same warm place.
    for (const c of this.clouds) {
      if (c.feed === 0) c.owned = false;
      c.feed = 0;
    }
    for (const s of this.sources) {
      if (!s.active || s.top < LCL - 60) continue;
      const a = s.axis(Math.min(s.top, LCL));
      // How much the day is giving, as a pilot would judge it: the climb at cloudbase.
      const strength = clamp(s.wAt(LCL) / 2.6, 0, 1);
      let c = this.clouds.find((x) => x.seed === s.seed && x.owned);
      if (c === undefined) {
        c = cloudOf(s);
        this.clouds.push(c);
      }
      c.feed = 1;
      c.owned = true;
      c.strength = strength;
      c.targetTop = s.top;
      c.targetX = a.x;
      c.targetZ = a.z;
    }

    for (const c of this.clouds) {
      const fed = c.feed > 0;
      const d = windAt(c.base + 300);
      if (fed) {
        c.x += (c.targetX - c.x) * Math.min(1, dt * 0.6);
        c.z += (c.targetZ - c.z) * Math.min(1, dt * 0.6);
      } else {
        c.x += d.x * dt * 0.55;
        c.z += d.z * dt * 0.55;
      }
      // Being fed means standing up, bright, with a floor of your own.  Cut off means the floor
      // goes first: the air under this pile has stopped rising, so the cloud does not deflate where
      // it was born -- it dissolves FROM the bottom, base climbing while the crown is left at its
      // height, and what drifts off is a wisp that pales as it rises.  Measured over the Atacama:
      // "the clouds dissolve from the bottom i.e. cloud-base height increases while cloud-top
      // height remains constant", Barrett et al. 2022, https://doi.org/10.5194/acp-22-12241-2022.
      // Holding the base and sinking the crown, which is what this used to do, parked every remnant
      // flat and shallow on the condensation level itself -- and since a remnant drifts off at half
      // the wind while its living neighbour is pinned to its column, the flat one ended up inside
      // the living one: a 1.6 km sheet 265 m thick, 124 m from a 1.7 km tower, which is the plate
      // that has been hanging under the cumulus since the day this sky was drawn.
      const want = fed ? clamp(0.34 + 0.42 * c.strength
        + 0.3 * clamp((c.targetTop - LCL) / 800, 0, 1), 0, 1) : 0;
      c.opacity += (want - c.opacity) * Math.min(1, dt * (want > c.opacity ? 0.5 : 0.02));
      // The crown only chases the column while it is being fed.  Once it is not, it holds.
      if (fed) {
        c.top += (Math.max(c.base + 80, c.targetTop) - c.top) * Math.min(1, dt * 0.4);
      }
      // And the floor evaporates.  The rate is the game's, not the paper's -- bases over the Atacama
      // climb over hours, and this afternoon lasts forty minutes -- but the direction is the
      // paper's, and the direction is what the frame needs: a remnant has to leave the level it was
      // born on, because that level is where the clouds still being made live.
      //  ...and only until the pile would stop being a cumulus.  The width is held as the floor
      // climbs (below), so an unbounded climb turns a remnant that was born shallow into a lid: at
      // the top of a forty-minute afternoon five of them were flatter than 4.5 across to depth, the
      // worst 325 m across and 61 m deep and still 40% opaque.  The bound is the drawn shape's own:
      // a living cloud is capped at 1.4 across to depth because it is being pushed from below, and a
      // stopped one is allowed to be a little flatter, but not to be stratus -- this sky already
      // draws stratus along the horizon and calls it haze.
      const stopped = c.top - Math.max(60, c.r / REMNANT_SPREAD);
      if (!fed && c.base < stopped) c.base = Math.min(c.base + 0.6 * dt, stopped);
      // How wide the pile is.  A cloud is the top of a column, so its width is the column's width
      // at the height the cloud has reached -- `r0 + ENTRAIN x depth`, 370-520 m at the ground and
      // 590-740 m by the condensation level -- which is why a cloud over a working patch is broad
      // and one over a tired patch is not.  Depth on its own cannot carry the width: the same 300 m
      // of cloud is a 900 m humilis and a turret, and the ratio is bounded at 2.8 across to depth
      // because past that it stops being a cumulus and becomes the stratus sheet this sky already
      // draws along the horizon and calls haze.  Measured before this change, a median fed cloud
      // was 300 m deep and 360 m across, so nine kilometres out it covered 2.4 degrees of sky --
      // which is the whole reason the sky read as empty at any distance.
      const depth = Math.max(c.top - c.base, 60);
      const column = c.source.radiusAt(c.top);
      const rWant = fed ? clamp(Math.min(column, 1.4 * depth), 60, 1500)
        // Cut off, the pile stops being fed from below and spreads instead: it holds the width it
        // had and thins upward while the opacity goes.  Shrinking it with the height turned a dying
        // cloud into a marble; holding the width turns it into a wisp, which is what is actually
        // left over a patch that has stopped letting go.
        : Math.max(c.r, Math.min(column, 2.2 * depth));
      c.r += (rWant - c.r) * Math.min(1, dt * 0.25);
      // The width chases its target and the depth chases the column, and when a patch lets go
      // mid-climb the depth gets there first -- which left a cloud 80 m deep on a 300 m body, a
      // fed cloud drawn as a lens. A cloud whose column is still pushing is never flatter than
      // that, so the cap is applied to what is drawn rather than only to what is aimed at.
      if (fed) c.r = Math.min(c.r, 1.4 * depth);
      if (!fed && c.opacity < 0.02) c.dead = true;
    }
    this.clouds = this.clouds.filter((c) => !c.dead);
  }

  /** @param {number} dt @returns {void} */
  step(dt) {
    this.time += dt;
    this.hour = hourAt(this.time);
    this.heat = heatAt(this.hour);
    for (const s of this.sources) {
      s.heat = this.heat;
      const on = s.on(this.time);
      if (on && !s.active) {
        s.active = true;
        s.top = s.y;
      } else if (!on && s.active) {
        s.active = false;
        if (s.top > s.y + 400) this.parcels.push(new Parcel(s));
        s.top = s.y;
      }
      if (s.active && s.top < INVERSION) {
        const gain = s.top > LCL ? MOIST_GAIN : 1;
        s.top = Math.min(INVERSION, s.top + s.wAt(s.top) * BUBBLE_RISE * gain * dt);
      }
    }
    for (const p of this.parcels) p.step(dt);
    this.parcels = this.parcels.filter((p) => !p.dead);
    this.skyField(dt);
  }

  /**
   * Vertical air speed at a point, in m/s. Positive is lift. Every term here is a claim
   * about the atmosphere that a pilot could check with a variometer.
   */
  /** @param {number} x @param {number} y @param {number} z @returns {number} */
  updraft(x, y, z) {
    let w = SUBSIDENCE;
    for (const s of this.sources) w += s.at(x, y, z);
    for (const p of this.parcels) w += p.at(x, y, z);
    // Ridge lift: the flow follows the ground, so its vertical speed is the slope it is
    // crossing times the wind running into it. Only uphill stretches make lift.
    const ground = heightAt(this.height, x, z);
    if (y - ground < 900) {
      const a = 90;
      const dhdx = (heightAt(this.height, x + a, z) - heightAt(this.height, x - a, z)) / (2 * a);
      const dhdz = (heightAt(this.height, x, z + a) - heightAt(this.height, x, z - a)) / (2 * a);
      const d = windAt(Math.max(y, ground + 60));
      const slopeFlow = dhdx * d.x + dhdz * d.z;
      if (slopeFlow > 0) {
        const decay = Math.exp(-((y - ground) / 620));
        w += clamp(slopeFlow * 1.35 * decay, 0, 4.2);
      }
    }
    return w;
  }

  /**
   * The strongest core at a height, and where it actually is -- which is not under its cloud.
   *
   * The strength is what `updraft` says at the axis, not what the source's own climb rate says,
   * because the two differ: a column whose top has only just reached this height is soft at the
   * top, and the axis value has to include the surrounding subsidence and the neighbouring
   * columns as well. Asking the source instead is how a hint can promise 2.9 m/s and deliver 1.1.
   */
  /**
   * @param {number} y
   * @param {number} holdsFor seconds the patch has to still be letting go for. A patch mid-sentence
   *   stops without warning, so a core asked for at one instant may not be air anyone can climb two
   *   minutes later; 0 -- the honest default -- means "now", which is what a variometer under the
   *   wing says and what the hint readout wants.
   * @returns {{w: number, x: number, z: number, source: Source|null, cloud: Cloud|null}}
   */
  bestCore(y, holdsFor = 0) {
    /** @type {{w: number, x: number, z: number, source: Source|null, cloud: Cloud|null}} */
    let best = { w: 0, x: 0, z: 0, source: null, cloud: null };
    for (const s of this.sources) {
      if (!s.active || y > s.top) continue;
      // Sampling a quarter-minute apart covers any stop: the shortest off-phase a patch can have is
      // `(1 - 0.94) x 520` = 31 s, so a break in the middle cannot hide between two samples.
      if (holdsFor > 0 && !this.talking(s, holdsFor)) continue;
      const a = s.axis(y);
      const w = this.updraft(a.x, y, a.z);
      if (w <= best.w) continue;
      best = { w, x: a.x, z: a.z, source: s, cloud: this.cloudFor(s) };
    }
    return best;
  }

  /**
   * Is this patch letting go the whole way from now to `seconds` from now?
   *
   * @param {Source} s @param {number} seconds @returns {boolean}
   */
  talking(s, seconds) {
    for (let ahead = 25; ahead <= seconds; ahead += 25) {
      if (!s.on(this.time + ahead)) return false;
    }
    return true;
  }

  /** @param {Source} s @returns {Cloud|null} */
  cloudFor(s) {
    for (const c of this.clouds) if (c.seed === s.seed) return c;
    return null;
  }

  /** The profile this day's wind follows, so the glider and the renderer agree on it. */
  /** @param {number} alt @returns {{x: number, z: number, speed: number}} */
  wind(alt) {
    return windAt(alt);
  }

  /**
   * How blind an eye at this point is: 0 in clear air, 1 deep inside a cumulus.
   *
   * This is not an effect, it is what a cloud does to a pilot. A cumulus is a few hundred million
   * droplets per cubic metre and the light that reaches your eye has come tens of metres, not
   * kilometres: instrument-flying textbooks put the visibility inside at 50-200 m, and anyone who
   * has entered one says the horizon went first and the wingtip went second. So the picture has to
   * lose the sky here, honestly and quickly, rather than let a player fly inside a shell and steer
   * by the inside of it.
   *
   * The envelope is the ellipsoid the drawn pile stands inside, taken inwards by `BLIND_ENVELOPE`
   * so the whiteness only starts once the eye is genuinely through the shell -- the lobes the
   * vertex shader adds reach further out than this, and starting early would fog the frame while a
   * cumulus still hangs in front of it. How far inside is measured as the first-order distance to
   * that ellipsoid, (1 - Q) / |grad Q|, which is exact for a sphere and within a few per cent for
   * the axes a cumulus actually has (across over deep is 2.2 at the median, 2.8 at the worst).
   *
   * @returns {number} 0-1; the renderer mixes the whole frame onto cloud interior at this weight.
   */
  /** @param {number} x @param {number} alt @param {number} z @returns {number} */
  blindness(x, alt, z) {
    let worst = 0;
    for (const c of this.clouds) {
      // A remnant at a fifth of its density is something you can see through, and should stay so.
      if (c.opacity < 0.25) continue;
      const a = c.r * BLIND_ENVELOPE;                  // m, across
      const b = Math.max((c.top - c.base) / 2, 1);      // m, half of its own depth
      const dx = x - c.x;
      const dy = alt - (c.base + c.top) / 2;
      const dz = z - c.z;
      const q = (dx * dx + dz * dz) / (a * a) + (dy * dy) / (b * b);
      if (q >= 1) continue;
      const grad = 2 * Math.sqrt((dx * dx + dz * dz) / (a ** 4) + (dy * dy) / (b ** 4));
      // On the axis of a flat ellipsoid the gradient vanishes at the centre; there the distance to
      // the nearest surface is the half-depth, which is what the fallback says.
      const depth = grad > 1e-9 ? (1 - q) / grad : b;
      // Beer-Lambert towards the nearest gap: what blinds you is how much cloud lies between your
      // eye and the edge.  `solid(opacity)` scales the EXTINCTION, not the answer -- visibility
      // inside the pile is CLOUD_VIS / solid metres -- and that placement is what makes this one law
      // rather than two, because the shell weights a ray with the same sigma over the chord it
      // crosses (FS_CLOUD).  Weighting the result instead, which is what this did, put an eye 900 m
      // inside a pile at half its water 30 per cent blind while every pixel around it was white: the
      // instrument and the picture describing one medium with two different laws, which is the
      // phantom again with the arithmetic moved.  A remnant still lets a pilot see out of it, for the
      // reason they should -- the sigma is small, so it takes a long walk through the pile to blind
      // them, and near the edge they can see the edge.
      worst = Math.max(worst, 1 - Math.exp(-depth * solid(c.opacity) / CLOUD_VIS));
    }
    return worst;
  }

  /** Where the best lift under a cloud is, for the onboarding copy and the hint arrow. */
  /** @returns {Cloud|null} */
  bestCloud() {
    let best = null;
    for (const c of this.clouds) {
      if (best === null || c.strength * (c.top - c.base) > best.strength * (best.top - best.base)) best = c;
    }
    return best;
  }
}
