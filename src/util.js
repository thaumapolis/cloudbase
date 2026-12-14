/*
 * util.js -- the small deterministic toolkit everything else stands on.
 *
 * Everything here is a pure function of a seed. Two runs of this program see the same
 * landscape, the same thermal sources and the same fields, which is what makes a golden
 * frame meaningful and what lets a test say "the ridge is 260 m at (x, z)".
 */

export const G = 9.80665;

/** @param {number} v @param {number} lo @param {number} hi @returns {number} */
export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** @param {number} a @param {number} b @param {number} t @returns {number} */
export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Frame-rate independent smoothing: how much of `target` to take this frame.
 * @param {number} current @param {number} target @param {number} perSecond
 * @param {number} dt @returns {number}
 */
export function approach(current, target, perSecond, dt) {
  return lerp(current, target, 1 - Math.exp(-perSecond * dt));
}

/**
 * mulberry32 -- 32-bit, one line, good enough to seed a landscape.
 * @param {number} seed @returns {Rand}
 */
export function rng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A 256-entry permutation table, shuffled from the seed once, doubled to 512 so a
 * noise lookup never has to wrap an index by hand.
 * @param {number} seed @returns {Uint8Array}
 */
export function perm(seed) {
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) p[i] = i;
  const r = rng(seed);
  for (let i = 255; i > 0; i -= 1) {
    const j = Math.floor(r() * (i + 1));
    const t = p[i];
    p[i] = p[j];
    p[j] = t;
  }
  const out = new Uint8Array(512);
  for (let i = 0; i < 512; i += 1) out[i] = p[i & 255];
  return out;
}

/** @param {number} t @returns {number} */
function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** @param {number} hash @param {number} x @param {number} y @returns {number} */
function grad2(hash, x, y) {
  switch (hash & 7) {
    case 0: return x + y;
    case 1: return x - y;
    case 2: return -x + y;
    case 3: return -x - y;
    case 4: return x;
    case 5: return -x;
    case 6: return y;
    default: return -y;
  }
}

/**
 * Gradient (Perlin) noise in [-1, 1] at (x, y), in grid units.
 * @param {Uint8Array} p a table from `perm`
 * @param {number} x @param {number} y @returns {number}
 */
export function noise2(p, x, y) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = fade(xf);
  const v = fade(yf);
  const x0 = xi & 255;
  const y0 = yi & 255;
  const x1 = (xi + 1) & 255;
  const y1 = (yi + 1) & 255;
  const aa = p[p[x0] + y0];
  const ba = p[p[x1] + y0];
  const ab = p[p[x0] + y1];
  const bb = p[p[x1] + y1];
  const x1f = 1 - xf;
  const y1f = 1 - yf;
  const n00 = grad2(aa, xf, yf);
  const n10 = grad2(ba, x1f, yf);
  const n01 = grad2(ab, xf, y1f);
  const n11 = grad2(bb, x1f, y1f);
  return lerp(lerp(n00, n10, u), lerp(n01, n11, u), v) * 0.7;
}

/**
 * Sum of octaves, normalised so the result still sits in [-1, 1].
 * @param {Uint8Array} p a table from `perm`
 * @param {number} x @param {number} y
 * @param {number} octaves
 * @param {number} [gain] @returns {number}
 */
export function fbm(p, x, y, octaves, gain) {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let f = 1;
  const g = gain === undefined ? 0.5 : gain;
  for (let i = 0; i < octaves; i += 1) {
    sum += amp * noise2(p, x * f, y * f);
    norm += amp;
    amp *= g;
    f *= 2;
  }
  return sum / norm;
}

/**
 * A deterministic 2D hash in [0, 1), for field patches and speckle.
 * @param {number} i @param {number} j @returns {number}
 */
export function hash2(i, j) {
  let h = Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(j | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** @param {number} x @param {number} y @returns {number} */
export function hypot2(x, y) {
  return Math.sqrt(x * x + y * y);
}

/**
 * Angle difference wrapped to [-pi, pi], so a turn never takes the long way round.
 * @param {number} a @returns {number}
 */
export function wrapAngle(a) {
  let x = a;
  while (x > Math.PI) x -= 2 * Math.PI;
  while (x < -Math.PI) x += 2 * Math.PI;
  return x;
}
