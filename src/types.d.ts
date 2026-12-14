/*
 * types.d.ts -- the handful of shapes more than one module speaks.
 *
 * A `@typedef` written inside a module is visible only in that module, so the alternative to
 * this file is `import('./terrain.js').Heightmap` at every use. Names that one module owns and
 * nobody else spells out -- `Landing`, `HeatSite`, `Cruise` -- stay where they are defined.
 *
 * No runtime code lives here, and none can: a declaration file is erased, and the bundle is
 * built by esbuild from `src/app.js`, which never imports this path.
 */

/** A source of uniform random numbers in [0, 1), as returned by `util.js#rng`. */
type Rand = () => number;

/**
 * Three components in the order the call site names them -- world positions are (east, up,
 * north) with y up, as everywhere in this project. Plain arrays and typed arrays both occur.
 */
type Vec3 = number[] | Float32Array | Float64Array;

/** A column-major 4x4 matrix, in the order WebGL takes. See `mats.js`. */
type Mat4 = Float32Array;

/**
 * The ground: `MAP_SAMPLES` squared samples of height in metres, row-major, over `MAP_SIZE`
 * metres square. One array for the physics, the mesh and the thermals -- see `terrain.js`.
 */
type Heightmap = Float32Array;

/** One point of the day: the start, a turnpoint, or the field you have to get home to. */
type Mark = { x: number; z: number; label: string; kind: 'start' | 'turn' | 'goal' };

/**
 * The verification surface: what `tools/` and the tests drive the app through, and the only thing
 * this page exposes to a caller that is not the page. Declared here because `window` is not
 * `app.js`'s to extend; the value itself is `harness` in `app.js`, typed by `typeof` so the two
 * cannot drift.
 */
interface Window {
  cloudbase: import('./app.js').Harness;
}

/** The day's task, as the panel and the score read it. See `task.js`. */
type Task = {
  hops: number;
  reach: number;
  name: string;
  day: number;
  /** `marks[0]` is the start and the last is the field; the rest are the turnpoints in order. */
  marks: Mark[];
  /** Which mark has to be rounded next. */
  index: number;
  legs: number;
  done: boolean;
};
