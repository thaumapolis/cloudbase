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
 * What one pilot is allowed to know: its own aircraft and the leg its own glide computer is doing.
 * Nothing else -- not where the lift is, not where another aircraft is. `ias` is km/h as the dial
 * reads it, `tas` m/s as the polar is flown in, `bank` degrees, `markBearing` radians positive to
 * the right of the nose, `need` metres still owed for the leg with positive meaning short.
 */
type PilotState = {
  x: number; z: number; alt: number; agl: number; ias: number; tas: number;
  vz: number; bank: number; heading: number;
  flySpeed: number; markBearing: number; need: number;
};

/** A cloud as a pilot reports it after looking up: where it sits across the screen, and how far. */
type Sighting = { x: number; y: number; r: number; top: number; opacity: number; feed: number;
  distance: number };

/**
 * The tuning a pilot is flown with. See `pilotBook`; `halfTan` belongs to the one branch that
 * turns a cloud's place on a screen into a bearing, and is unused when `sky` is false.
 */
type PilotBook = {
  vTrim: number; stickAft: number; stickFwd: number; minSink: number; tick: number; sky: boolean;
  cloudMin: number; cloudMax: number; lean: number; base: number; needSky: number;
  huntEvery: number; huntBank: number; huntGive: number; halfTan: number;
};

/**
 * The other sailplane: the day's own course, flown by `pilot.js` against the player.
 *
 * It carries the whole of its own flying. `mem` is its pilot's memory and belongs to no other
 * cockpit; `expect` is the climb rate *its* glide computer is asking for, fed by the lift it has
 * met rather than the player's; `task` is the day's marks shared by reference and its progress
 * cloned, because a race against somebody flying a different course is not a race. `finished` is
 * when its last cylinder was crossed and `out` when it came to rest without closing, both on the
 * day's clock, either null while it is still flying.
 */
type Rival = {
  glider: import('./glider.js').Glider;
  task: Task;
  mem: Record<string, any>;
  /** Its tuning. `sky` is false: it is flown on instruments, which is what makes it a rival with a
   * published pace rather than a second player with a better view. */
  book: PilotBook;
  /** The stick its pilot last wrote, and held until the next `RIVAL_TICK`. */
  cmd: { aileron: number; elevator: number };
  /** What it was doing when it wrote that stick: `leg`, `core`, `hint` or `sky`. Its own log. */
  mode: string;
  /** Seconds of flight since that last decision. */
  since: number;
  expect: number;
  /** Its own best lift lately, decayed -- the same statistic the player's panel runs on. */
  recentLift: number;
  finished: number | null;
  out: number | null;
};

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
