/*
 * sky.js -- the airmass: wind, thermals born at the ground, and the clouds they build.
 *
 * This is the half of the project that has to be a simulation rather than a stage set. A
 * thermal here is not a cylinder of "+3 m/s" placed where the designer wants lift; it is a
 * packet of air that leaves a patch of warm ground, rises at about the rate its own buoyancy
 * buys, widens as it drags neighbouring air along with it, and cools. If it reaches the
 * condensation level the water in it becomes visible, and *that* is the cloud. So:
 *
 *   - the cloud field is an output of the convection, not a texture above it. Watch a cumulus
 *     pile upward and the lift underneath it is still being fed. Watch it flatten, grey and
 *     spread, and the packet beneath it has stopped; land in it and the variometer will say so;
 *   - clouds drift with the wind at cloud level, so a line of them marks the street the next
 *     packets will take;
 *   - ridge lift falls out of the terrain gradient dotted into the wind, so a hill the wind
 *     touches makes lift and the lee of it does not, with no rule written anywhere about hills;
 *   - the sources are placed by how hard the afternoon sun is hitting the ground.
 *
 * None of that is faked by a tuning knob: it is the same four ingredients -- sun-warmed
 * ground, buoyant rise, entrainment, condensation -- that a pilot reads the sky with.
 */
import { clamp, hash2, hypot2, rng } from './util.js';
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
 * drift of a thermal at 300 m and at cloudbase being different is why a cloud can sit over
 * lift you are 400 m downwind of.
 */
export function windAt(y) {
  const t = clamp((y - 10) / (WIND.topAt - 10), 0, 1);
  const speed = WIND.surface + (WIND.top - WIND.surface) * t;
  // A slow veer with height, so the streets are not perfectly straight lines.
  const bearing = WIND.to + WIND.veer * t;
  return { x: Math.cos(bearing) * speed, z: Math.sin(bearing) * speed, speed };
}

const BUBBLE_RISE = 0.86;   // a packet climbs at a little under its own peak vertical speed
const ENTRAIN = 0.13;      // metres of radius gained per metre of climb
const PACKET_DEPTH = 460;   // metres: how tall a packet's column of lift is

/**
 * One rising packet of air. `y` is the *top* of the column, which is what makes cloud.
 *
 * Both of its properties are a function of how far it has climbed, which is the honest
 * shape of the thing: a packet that has dragged a kilometre of neighbours along with it is
 * wider and gentler than the one that left the ground ten seconds ago.
 */
class Packet {
  constructor(x, z, groundY, w0, r0, seed, sourceRef) {
    this.x = x;
    this.z = z;
    this.y0 = groundY;
    this.y = groundY;
    this.w0 = w0;
    this.r0 = r0;
    this.seed = seed;
    this.sourceRef = sourceRef;
    this.life = 0;
    this.dead = false;
  }

  /** Height climbed so far, in m. */
  get climb0() {
    return Math.max(this.y - this.y0, 0);
  }

  /** Vertical speed at the core, weakening as entrainment dilutes the buoyancy. */
  get climb() {
    return this.w0 / (1 + this.climb0 * 0.00028);
  }

  get radius() {
    return this.r0 + ENTRAIN * this.climb0;
  }

  step(dt, drift) {
    this.life += dt;
    this.y += this.climb * BUBBLE_RISE * dt;
    this.x += drift.x * dt;
    this.z += drift.z * dt;
    if (this.y > INVERSION || this.life > 1600) this.dead = true;
  }

  /** Vertical lift this packet contributes at (x, y, z), in m/s. */
  at(x, y, z) {
    const r = this.radius;
    const dx = x - this.x;
    const dz = z - this.z;
    const rad = Math.sqrt(dx * dx + dz * dz) / r;
    if (rad > 1.9) return 0;
    // The column: strongest a little below the top, tapering to nothing at both ends.
    const top = (this.y - y) / PACKET_DEPTH;
    if (top > 1.15 || top < -2.2) return 0;
    const shape = Math.exp(-((top - 0.15) ** 2) / 0.9) * Math.exp(-rad * rad * 1.15);
    return this.climb * shape;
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
    this.packets = [];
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
      this.sources.push({
        x: c.x, z: c.z, q: clamp(c.q, 0.3, 1), y: c.y,
        phase: r() * 900, period: 620 + r() * 420, next: r() * 240, seed: Math.floor(r() * 1e6),
      });
    }
    // Warm the day up: a sky that starts empty has no picture for the first two minutes.
    for (const s of this.sources) this.prime(s, 700 + r() * 500);
  }

  /** Put a source's current packet into the world without running the clock to get there. */
  prime(s, age) {
    const w0 = 1.15 + 2.9 * s.q;
    const p = new Packet(s.x, s.z, s.y, w0, 240 + 180 * s.q, s.seed, s);
    let left = age;
    while (left > 0 && !p.dead) {
      p.step(Math.min(left, 6), windAt(p.y));
      left -= 6;
    }
    if (!p.dead) this.packets.push(p);
  }

  /**
   * The cloud field, derived from the convection frame by frame.
   *
   * For every source, count the columns that have currently reached the damp layer, take the
   * height the tallest got, and average where they are -- averaged, because a packet drifts with
   * the wind as it climbs, so the cloud ends up downwind of the ground it came from. That
   * displacement is not a fudge: it is why a pilot aims at where the lift *was* rather than under
   * the cloud, and it costs nothing here because the drift is already in the packets.
   *
   * A cloud that stops being fed keeps drifting and evaporates. That is the only way "the thermal
   * has gone" can be legible from the cockpit.
   */
  skyField(dt) {
    for (const c of this.clouds) c.feed = 0;
    const feed = new Map();
    for (const p of this.packets) {
      if (p.y < LCL - 60 || p.sourceRef === undefined) continue;
      const k = p.sourceRef.seed;
      let f = feed.get(k);
      if (f === undefined) {
        f = { n: 0, x: 0, z: 0, top: LCL, w: 0 };
        feed.set(k, f);
      }
      f.n += 1;
      f.x += p.x;
      f.z += p.z;
      if (p.y > f.top) f.top = p.y;
      if (p.climb > f.w) f.w = p.climb;
    }
    for (const [k, f] of feed) {
      let c = this.clouds.find((x) => x.seed === k);
      if (c === undefined) {
        c = {
          seed: k, x: f.x / f.n, z: f.z / f.n, base: LCL, top: f.top, r: 400, opacity: 0, feed: 0,
          targetTop: f.top, targetR: 400, targetX: f.x / f.n, targetZ: f.z / f.n,
          puffs: makePuffs(k),
        };
        this.clouds.push(c);
      }
      c.feed = f.n;
      c.targetTop = f.top;
      c.targetX = f.x / f.n;
      c.targetZ = f.z / f.n;
      // A taller cloud is a wider cloud: the spread of a column that has punched higher
      // through the inversion is the visible sign of how much the day is giving.
      c.targetR = 250 + 0.5 * Math.max(f.top - LCL, 100) + 240 * f.n + 150 * Math.max(f.w - 1.4, 0);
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
      const want = fed ? clamp(0.44 + 0.3 * (c.feed - 1), 0, 1) : 0;
      // A cumulus builds in a couple of minutes and goes in less than one. Both rates are here
      // because that difference is exactly what a pilot is watching for.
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
    for (const p of this.packets) p.step(dt, windAt(p.y));
    this.packets = this.packets.filter((p) => !p.dead);
    this.skyField(dt);

    for (const s of this.sources) {
      s.next -= dt;
      if (s.next <= 0) {
        s.next = s.period * (0.55 + 0.45 * hash2(s.seed, Math.floor(this.time / 300)));
        const w0 = 1.15 + 2.9 * s.q * (0.8 + 0.35 * hash2(s.seed + 1, Math.floor(this.time / 240)));
        this.packets.push(new Packet(s.x, s.z, s.y, w0, 240 + 170 * s.q, s.seed, s));
      }
    }
  }
  /**
   * Vertical air speed at a point, in m/s. Positive is lift. Every term here is a claim
   * about the atmosphere that a pilot could check with a variometer.
   */
  updraft(x, y, z) {
    let w = SUBSIDENCE;
    for (const p of this.packets) w += p.at(x, y, z);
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

  /** The profile this day's wind follows, so the glider and the renderer agree on it. */
  wind(alt) {
    return windAt(alt);
  }

  /** Where the best lift under a cloud is, for the onboarding copy and the hint arrow. */
  bestCloud() {
    let best = null;
    for (const c of this.clouds) {
      if (best === null || c.feed > best.feed) best = c;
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
  for (let i = 0; i < 13; i += 1) {
    const a = r() * Math.PI * 2;
    const rad = Math.sqrt(r()) * 0.72;
    puffs.push({
      dx: Math.cos(a) * rad, dz: Math.sin(a) * rad, h: r() ** 1.7,
      r: 0.34 + 0.3 * r(), a: 0.72 + 0.28 * r(),
    });
  }
  // A big flat base so the underside reads as a floor, and one tall puff for the turret.
  puffs.push({ dx: 0, dz: 0, h: 0.02, r: 0.78, a: 0.9 });
  puffs.push({ dx: 0.1, dz: -0.05, h: 0.66, r: 0.5, a: 0.85 });
  return puffs;
}
