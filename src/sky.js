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
 *     ground and the whole lump of rising air drifts away and dies, which is the only honest
 *     reason a cloud can have for evaporating in front of you;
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
export function windAt(y) {
  const t = clamp((y - 10) / (WIND.topAt - 10), 0, 1);
  const speed = WIND.surface + (WIND.top - WIND.surface) * t;
  // A slow veer with height, so the streets are not perfectly straight lines.
  const bearing = WIND.to + WIND.veer * t;
  return { x: Math.cos(bearing) * speed, z: Math.sin(bearing) * speed, speed };
}

const BUBBLE_RISE = 0.86;   // a packet climbs at a little under its own peak vertical speed
const ENTRAIN = 0.20;       // metres of radius gained per metre of climb
const DILUTE = 0.00028;     // per metre of climb: buoyancy spent dragging neighbours along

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
  constructor(x, z, y, q, seed, r) {
    this.x = x;
    this.z = z;
    this.y = y;
    this.q = q;
    this.seed = seed;
    /** Lift at the ground, in m/s, before entrainment has spent any of it. */
    this.w0 = 1.15 + 2.9 * q;
    this.r0 = 300 + 220 * q;
    this.period = 620 + r() * 420;
    this.onFrac = 0.50 + r() * 0.28;
    this.offset = r() * this.period;
    /** Top of the connected column. Nothing above it is rising, which is what truncates lift. */
    this.top = y;
    this.active = false;
  }

  on(time) {
    return (time + this.offset) % this.period < this.onFrac * this.period;
  }

  /** Vertical speed at the core, at a height inside the column. */
  wAt(y) {
    return this.w0 / (1 + DILUTE * Math.max(y - this.y, 0));
  }

  /** Radius of the column at a height: entrainment is the whole reason lift is wide and weak. */
  radiusAt(y) {
    return this.r0 + ENTRAIN * Math.max(y - this.y, 0);
  }

  /** Where the axis is at a height, after the wind has leaned it. */
  axis(y) {
    const s = lean(this.y, y, this.w0);
    return { x: this.x + s.dx, z: this.z + s.dz };
  }

  at(x, y, z) {
    if (!this.active || y < this.y - 10 || y > this.top) return 0;
    const s = lean(this.y, y, this.w0);
    const r = this.radiusAt(y);
    const dx = x - (this.x + s.dx);
    const dz = z - (this.z + s.dz);
    const rad2 = (dx * dx + dz * dz) / (r * r);
    if (rad2 > 3.6) return 0;
    // The top of a building column is where it is mixing outward into dry air, so the last couple
    // of hundred metres are softer than the shaft beneath them.
    const tip = 0.35 + 0.65 * clamp((this.top - y) / 200, 0, 1);
    return this.wAt(y) * Math.exp(-rad2 * 1.15) * tip;
  }
}

/** A column whose source has stopped: the lump is cut off, drifts away, and dilutes to nothing. */
class Parcel {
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

  step(dt) {
    this.age += dt;
    const w = this.w * Math.exp(-this.age / 260);
    this.y += w * BUBBLE_RISE * dt;
    const d = windAt(this.y);
    this.x += d.x * dt;
    this.z += d.z * dt;
    if (this.age > 600 || this.y > INVERSION) this.dead = true;
  }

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

export class Sky {
  /**
   * @param {number} seed        the day
   * @param {Float32Array} height the terrain heightmap, read for sources and ridge lift
   * @param {number[]} sunDir     unit vector toward the sun, same one the renderer uses
   */
  constructor(seed, height, sunDir) {
    this.seed = seed;
    this.height = height;
    this.sunDir = sunDir;
    this.parcels = [];
    this.clouds = [];
    this.time = 0;
    const r = rng(seed);
    // Sources: sample the map on a grid, keep the patches the sun hits hardest. 46 of them
    // over 80 km is about one every 12 km of line, which is a Tuesday in England.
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
    for (let i = 0; i < cands.length && this.sources.length < 46; i += 1) {
      const c = cands[i];
      // Keep them apart: a thermal street, not a hedge of cores.
      let far = true;
      for (const s of this.sources) {
        if (hypot2(c.x - s.x, c.z - s.z) < 2600) { far = false; break; }
      }
      if (!far) continue;
      this.sources.push(new Source(c.x, c.z, c.y, clamp(c.q, 0.3, 1), Math.floor(r() * 1e6), r));
    }
    this.mature();
  }

  /**
   * Set the day going mid-afternoon.
   *
   * A sky that starts empty has no picture for the first two minutes and no game either, because
   * everything to aim at is invisible. So every source is put where it would be if the afternoon
   * had been running for a while -- most holding a column through the cloudbase, some still
   * building, and a couple already cut off and dying. The ones still building are the blue
   * thermals: lift with no cloud over it, which is the thing the sky is hardest to read and the
   * best pilot's best tool.
   */
  mature() {
    const r = rng(this.seed + 991);
    for (const s of this.sources) {
      const draw = r();
      s.active = draw < 0.72;
      if (s.active) {
        const ceiling = Math.min(INVERSION - 60, s.y + 300 + 1200 * (0.35 + 0.65 * s.q));
        s.top = draw < 0.62 ? LCL + 60 + r() * Math.max(ceiling - LCL - 60, 120)
          : LCL - 350 + r() * 300;
        s.top = Math.max(s.top, s.y + 250);
      } else {
        s.top = s.y;
        // Some of the stopped ones still have their last column aloft: a cloud with nothing
        // under it, drifting away and evaporating.
        if (r() < 0.45) {
          const ghost = new Source(s.x, s.z, s.y, s.q, s.seed, r);
          ghost.top = LCL + r() * 500;
          this.parcels.push(new Parcel(ghost));
        }
      }
    }
  }

  /**
   * The cloud field, derived from the convection frame by frame.
   *
   * A cloud exists where a source's column has reached the damp layer, at the height the column
   * got to, and above the axis the wind has leaned it to. A cloud whose source stops keeps
   * drifting and evaporates: that is the only way "the thermal has gone" can be legible from the
   * cockpit, and it is why a pilot who waits too long under a flattening cloud lands out.
   */
  skyField(dt) {
    for (const c of this.clouds) c.feed = 0;
    for (const s of this.sources) {
      if (!s.active || s.top < LCL - 60) continue;
      const a = s.axis(Math.min(s.top, LCL));
      // How much the day is giving, as a pilot would judge it: the climb at cloudbase.
      const strength = clamp(s.wAt(LCL) / 2.6, 0, 1);
      let c = this.clouds.find((x) => x.seed === s.seed);
      if (c === undefined) {
        c = {
          seed: s.seed, x: a.x, z: a.z, base: LCL, top: LCL + 60, r: 400, opacity: 0, feed: 0,
          strength, targetTop: s.top, targetR: 400, targetX: a.x, targetZ: a.z,
          source: s, puffs: makePuffs(s.seed),
        };
        this.clouds.push(c);
      }
      c.feed = 1;
      c.strength = strength;
      c.targetTop = s.top;
      c.targetX = a.x;
      c.targetZ = a.z;
      // A taller cloud is a wider cloud: the spread of a column that has punched higher
      // through the inversion is the visible sign of how much the day is giving.
      c.targetR = 260 + 0.5 * Math.max(s.top - LCL, 60) + 620 * strength;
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
      // A cumulus that is being fed is bright and stands up; one that has stopped goes grey,
      // spreads and goes. Both rates are here because the difference is the instrument.
      const want = fed ? clamp(0.34 + 0.42 * c.strength
        + 0.3 * clamp((c.targetTop - LCL) / 800, 0, 1), 0, 1) : 0;
      c.opacity += (want - c.opacity) * Math.min(1, dt * (want > c.opacity ? 0.5 : 0.055));
      const topWant = fed ? Math.max(c.base + 80, c.targetTop) : c.base + 40;
      c.top += (topWant - c.top) * Math.min(1, dt * 0.4);
      c.r += (c.targetR - c.r) * Math.min(1, dt * 0.25);
      if (c.opacity < 0.02 && !fed) c.dead = true;
    }
    this.clouds = this.clouds.filter((c) => !c.dead);
  }

  step(dt) {
    this.time += dt;
    for (const s of this.sources) {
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
        s.top = Math.min(INVERSION, s.top + s.wAt(s.top) * BUBBLE_RISE * dt);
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
  bestCore(y) {
    let best = { w: 0, x: 0, z: 0, source: null, cloud: null };
    for (const s of this.sources) {
      if (!s.active || y > s.top) continue;
      const a = s.axis(y);
      const w = this.updraft(a.x, y, a.z);
      if (w <= best.w) continue;
      best = { w, x: a.x, z: a.z, source: s, cloud: this.cloudFor(s) };
    }
    return best;
  }

  cloudFor(s) {
    for (const c of this.clouds) if (c.seed === s.seed) return c;
    return null;
  }

  /** The profile this day's wind follows, so the glider and the renderer agree on it. */
  wind(alt) {
    return windAt(alt);
  }

  /** Where the best lift under a cloud is, for the onboarding copy and the hint arrow. */
  bestCloud() {
    let best = null;
    for (const c of this.clouds) {
      if (best === null || c.strength * (c.top - c.base) > best.strength * (best.top - best.base)) best = c;
    }
    return best;
  }
}

/**
 * The shape of one cumulus, as a list of puffs in the cloud's own unit disc: `dx`, `dz` across,
 * `h` from base to top, `r` the puff's radius as a fraction of the cloud's, `a` its opacity.
 *
 * It lives here because it is the cloud's, and it is seeded from the cloud's source so a cloud
 * keeps its silhouette as it drifts downwind instead of reshuffling every frame.
 */
function makePuffs(seed) {
  const r = rng(seed);
  const puffs = [];
  for (let i = 0; i < 16; i += 1) {
    const a = r() * Math.PI * 2;
    const rad = Math.sqrt(r()) * 0.78;
    puffs.push({
      dx: Math.cos(a) * rad, dz: Math.sin(a) * rad, h: r() ** 1.6,
      r: 0.32 + 0.28 * r(), a: 0.78 + 0.22 * r(),
    });
  }
  // One puff astride the base, sized so the cut leaves a floor rather than a shelf, and one tall
  // puff for the turret that a growing cumulus puts up first.
  puffs.push({ dx: 0, dz: 0, h: 0.12, r: 0.44, a: 0.95 });
  puffs.push({ dx: 0.08, dz: -0.04, h: 0.7, r: 0.46, a: 0.9 });
  return puffs;
}
