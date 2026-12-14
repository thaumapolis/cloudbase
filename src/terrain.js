/*
 * terrain.js -- the ground, generated once, sampled by everybody.
 *
 * One array is the ground. The physics reads it to decide whether you have landed, the
 * vertex shader reads it to place every vertex of the mesh, and the thermal sources read
 * it to know which slopes face the sun. That is not an implementation convenience: if the
 * drawn ground and the flown ground were two models, the glider would touch down on
 * terrain that is not there, and a screenshot would be a picture of something else.
 *
 * The landscape is deliberately legible rather than random. A single long ridge sits
 * across the wind (that is where ridge lift lives, and it can be seen from the field), a
 * wide valley holds the airfield and the river, and far hills give the horizon something
 * to silhouette against. Thermals then come out of the map -- south-facing slopes at the
 * ridge's foot are the hot ground -- so reading the landscape tells you where to fly.
 */
import { fbm, hash2, hypot2, noise2, perm, clamp } from './util.js';

// The map is 56 km square stored as a 512x512 grid: 109 m per sample, which is the extent
// the renderer's clipmap reaches, so there is no terrain in the physics that has no picture.
// Sub-sample detail
// comes from the fragment shader (fields, hedgerows, ripples), which is free; detail in
// this array would cost a second of load time for features nobody can see from the air.
export const MAP_SIZE = 56000;
export const MAP_SAMPLES = 512;
export const MAP_CELL = MAP_SIZE / MAP_SAMPLES;

/** The ridge runs WNW-ESE across the north half of the map, ~25 km long. */
export const RIDGE = { x: 0, z: -8500, length: 26000, width: 3000, bearing: -0.22, height: 400 };
/** The airfield sits in the valley south of the ridge, which is the sheltered side. */
export const FIELD = { x: 6200, z: 2600, runwayBearing: -0.22 };

/**
 * The river's centreline. Two sines, and the reason is agreement: `render.js` draws this same
 * ribbon in GLSL, and a noise field it could not reproduce would put the water somewhere the
 * ground was not cut for.
 */
/** @param {number} x @returns {number} */
export function riverZ(x) {
  return 8200 + 2300 * Math.sin(x * 0.00028) + 850 * Math.sin(x * 0.00073 + 1.7);
}

/** @param {number} seed @returns {Heightmap} */
export function generateHeightmap(seed) {
  const p = perm(seed);
  const q = perm(seed ^ 0x5f3a);
  const h = new Float32Array(MAP_SAMPLES * MAP_SAMPLES);
  const inv = 1 / MAP_SIZE;
  for (let j = 0; j < MAP_SAMPLES; j += 1) {
    const z = (j + 0.5) * MAP_CELL - MAP_SIZE / 2;
    for (let i = 0; i < MAP_SAMPLES; i += 1) {
      const x = (i + 0.5) * MAP_CELL - MAP_SIZE / 2;
      // Rolling farmland, low and soft: this is what the valley floor is made of.
      let y = 42 + 52 * fbm(p, x * 0.00035, z * 0.00035, 4);
      y += 11 * fbm(q, x * 0.0016, z * 0.0016, 3);

      // The ridge: a Gaussian cross-section stretched along its bearing, with its own
      // lumps so the skyline is not a sausage.
      const ca = Math.cos(RIDGE.bearing);
      const sa = Math.sin(RIDGE.bearing);
      const along = x * ca + z * sa;
      const across = -x * sa + z * ca;
      const span = RIDGE.length / 2;
      const taper = clamp(1 - (Math.abs(along) / span) ** 2, 0, 1);
      const cross = Math.exp(-((across / RIDGE.width) ** 2));
      const lumps = 1 + 0.35 * noise2(p, along * 0.0007, 0.5);
      y += RIDGE.height * taper * cross * lumps;

      // Far hills along the northern edge, so the horizon has a line and the task has a
      // boundary you can see rather than a number on an instrument.
      const north = clamp((-z - 17000) / 7000, 0, 1);
      y += 470 * north * (0.55 + 0.45 * fbm(p, x * 0.0004, z * 0.0004, 3));

      // The river meanders east-west through the valley and cuts its bed. Its centreline is
      // `riverZ` -- sines rather than noise, deliberately: the fragment shader draws the same
      // ribbon, and the two have to be the same river.
      const dr = Math.abs(z - riverZ(x));
      y -= 16 * Math.exp(-((dr / 700) ** 2));

      h[j * MAP_SAMPLES + i] = y;
    }
  }
  return h;
}

/**
 * Height at world (x, z), bilinear in the array, clamped at the edge.
 *
 * The vertex shader does the same four taps by hand rather than asking for hardware
 * filtering, because a 32-bit float texture cannot be linearly filtered portably and two
 * different interpolations would put the ground in two places at once.
 */
/**
 * @param {Heightmap} h @param {number} x @param {number} z @returns {number}
 */
export function heightAt(h, x, z) {
  const u = x / MAP_SIZE + 0.5;
  const v = z / MAP_SIZE + 0.5;
  const gx = clamp(u * MAP_SAMPLES - 0.5, 0, MAP_SAMPLES - 1.001);
  const gy = clamp(v * MAP_SAMPLES - 0.5, 0, MAP_SAMPLES - 1.001);
  const i0 = Math.floor(gx);
  const j0 = Math.floor(gy);
  const fx = gx - i0;
  const fy = gy - j0;
  const i1 = Math.min(i0 + 1, MAP_SAMPLES - 1);
  const j1 = Math.min(j0 + 1, MAP_SAMPLES - 1);
  const h00 = h[j0 * MAP_SAMPLES + i0];
  const h10 = h[j0 * MAP_SAMPLES + i1];
  const h01 = h[j1 * MAP_SAMPLES + i0];
  const h11 = h[j1 * MAP_SAMPLES + i1];
  return (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;
}

/**
 * Surface normal from central differences; 60 m arms, which is the scale shading wants.
 * @param {Heightmap} h @param {number} x @param {number} z @param {Vec3} out @returns {Vec3}
 */
export function normalAt(h, x, z, out) {
  const a = 60;
  const dhdx = (heightAt(h, x + a, z) - heightAt(h, x - a, z)) / (2 * a);
  const dhdz = (heightAt(h, x, z + a) - heightAt(h, x, z - a)) / (2 * a);
  const inv = 1 / Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);
  out[0] = -dhdx * inv;
  out[1] = inv;
  out[2] = -dhdz * inv;
  return out;
}

/**
 * How hard the afternoon sun is hitting this ground, in [0, 1].
 *
 * Thermals are born where the sun warms the ground, so this is the airmass's input map:
 * south-facing slopes (the sun is low and south in the afternoon) and bare fields beat
 * harder than a north-facing woods. The sun direction here matches the one the renderer
 * lights the terrain with, on purpose.
 */
/**
 * @param {Heightmap} h @param {number} x @param {number} z
 * @param {Vec3} sunDir @param {Vec3} n scratch, to keep the allocation out of the source scan
 * @returns {number}
 */
export function insolation(h, x, z, sunDir, n) {
  normalAt(h, x, z, n);
  const facing = clamp(n[0] * sunDir[0] + n[1] * sunDir[1] + n[2] * sunDir[2], 0, 1);
  const patch = hash2(Math.floor(x / 400), Math.floor(z / 400));
  // Wooded patches (dark, low) warm slowly; fields and stubble warm fast.
  const cover = patch < 0.22 ? 0.45 : patch < 0.34 ? 0.7 : 1;
  return clamp(facing * 1.25, 0, 1) * cover;
}
