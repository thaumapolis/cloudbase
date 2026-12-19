/*
 * trail.js -- the lift you have already flown through, kept where that air has got to.
 *
 * The panel says what the air is doing *here*, and a cross-country day is largely a memory
 * exercise: the column you scratched twenty minutes ago is the one you now need, and nothing on the
 * screen remembers it. The tape remembers in time. This remembers in space -- the same reading the
 * panel prints, kept at the place it was read.
 *
 * It is drawn as motes rather than as a line, for a reason found by looking rather than reasoning.
 * The first version was a ribbon along the track: correct geometry, and it read as smoke coming out
 * of the aircraft -- the one thing the copy goes out of its way to deny. The reason is geometric and
 * not fixable: a track is a straight line, the chase camera sits behind along it, so a ribbon lying
 * along the track projects to a straight stroke astern, and a horizontal circle seen from a point
 * inside its own plane projects to a straight line too. Motes are discrete, which breaks the smoke
 * reading, and the gaps between them are the information: a minute of sink leaves almost nothing on
 * screen, and amber only where the variometer was happy.
 *
 * Each mote then rides the airmass it was measured in -- downwind at the wind for its own height,
 * and up at the rate the panel read there. That is the model's own claim, not a decoration: `wAir`
 * is the vertical velocity of the air (`glider.js` adds it to the glide path), and the wind the mote
 * drifts by is the same gradient that leans the thermals and tips the clouds. It is worth the extra
 * law because it says something a list of positions could not: the lift you found is anchored to the
 * ground and the air is not, so the memory leaves the column it came from. What a mote claims is
 * "this air was rising here", never "there is lift there now".
 *
 * Sampling is by distance flown, not by frame: sixty frames a second on one machine and twenty-four
 * on another would otherwise leave two players with different amounts of sky remembered for the
 * same kilometre. Expiry is in seconds on the model's clock, which is the rule the tape keeps for the
 * same reason -- a frozen pose must not slide. The drift is solved from the clock as well, so it is
 * exact at any step size and a paused world keeps its motes exactly where they were.
 */

/**
 * Meters of track between recorded samples.
 *
 * This is the marking's line spacing, and it is what the mark looks like: at 22 m a mote 200 m away
 * sits about 6 deg from its neighbour, which at a 60 deg field of view is a tenth of the picture --
 * dots a hand's width apart, which the eye reads as confetti rather than as a track. At 8 m the run
 * of them reads as a line with a shape, and the shape is the whole point of looking back.
 *
 * It is not a finer measurement. The variometer is still read wherever the sample lands, and a
 * stretch of sink still earns no ink at all, so the gaps that carry the news stay exactly as they were.
 */
export const TRAIL_EVERY = 8;
/** Seconds a sample stays on screen: long enough to fly back to, short enough that the last
 * half-hour's mistakes do not lie over this half-hour's decisions. */
export const TRAIL_SECONDS = 150;
/**
 * Samples held. 440 x 8 m is the same 3.5 km of track the marking has always held -- more than a
 * day's useful memory, and the same reach at the new line spacing.
 *
 * Exported because the test that asks whether the memory stops at its stated reach has to ask about
 * the capacity, not about a count copied out of this file.
 */
export const TRAIL_CAPACITY = 440;
/** m/s at which a mote appears at all: the trend's deadband, so "a mote started" and "the window
 * improved" are one threshold said two ways rather than two different claims. */
export const TRAIL_LIFT = 0.02;
/** m/s at which a mote is warmest, biggest and least transparent, set against the day rather than
 * picked: cores top out near +3, air worth turning for near +1.2, and a cue saturating at +0.2
 * would paint marginal air the way a core deserves. */
export const TRAIL_STRONG = 1.2;
/**
 * The strength at which a mote stops being drawn at all.
 *
 * Named because `tools/capture.mjs` has to count the motes the same way to prove the marking is the
 * lift exactly, and a second copy of a magic number there would be a check that agrees with the code
 * by luck. It is well under any alpha a person can see, so it prunes degenerate samples and nothing
 * else.
 */
export const TRAIL_INK = 0.004;
/**
 * A mote's diameter at full strength, as a fraction of the frame's shorter side.
 *
 * Not in CSS pixels. The first version asked for a fixed 18 CSS px on the argument that a marking is
 * an instrument reading and not an object of some size, and the phone then did exactly what that
 * argument implies: a 390 px screen is a fifth of a monitor's width, so the same cue came out as a
 * field of blobs covering 5 per cent of the picture -- a rash over the sky, on the one screen where
 * the player has the least room for it. A fraction of the frame is the honest instrument law: the
 * mark has to be a readable share of *the picture the player is looking at*, and there is no viewing
 * distance in the model to argue about.
 *
 * The floors are there because the fraction alone goes the wrong way at the ends. A 320 px phone
 * would get a 4 px mote, which is not a mark; a 4K monitor would get a 34 px blob, which is not a
 * field of air. Judged off flown frames at desk and phone sizes, not derived.
 */
export const TRAIL_SCREEN_FRAC = 0.014;
/** CSS px a mote is never smaller than, whatever the frame. */
export const TRAIL_MIN_CSS_PX = 7;
/** CSS px a mote is never larger than, whatever the frame. */
export const TRAIL_MAX_CSS_PX = 16;
/** Floats per recorded sample: position, the reading, and the model time it was read at. */
const STRIDE = 5;
/**
 * Floats per drawn vertex: position, colour with alpha, then the corner of the mote it belongs to.
 *
 * The corner is there because the mote is round and a triangle is not: the fragment shader sands the
 * square quad off with it, which is what lets a mote read as a mark of air rather than as a pixel of
 * the user interface. It is sent per vertex rather than computed from `gl_PointCoord` because
 * headless Chromium -- the browser every golden frame here is judged on -- draws a point sprite one
 * pixel wide however big `gl_PointSize` asks for it, which in a view aimed straight down the memory
 * leaves one pixel per sample and no marking anyone can read. Quads are what the flock is made of,
 * and quads arrive.
 */
export const TRAIL_FLOATS = 9;
const VSTRIDE = TRAIL_FLOATS;
/** Vertices per mote: a quad is two triangles, and there is no index buffer to have said otherwise. */
const PER_MOTE = 6;
/**
 * Floats the marking can ever need: `PER_MOTE` vertices per sample, and no sample is drawn twice.
 *
 * Under-size it and WebGL does not clip the draw, it refuses the whole call -- the marking then
 * draws nothing at all while its own vertex count reports hundreds, which is a confusing way to lose
 * a frame.
 */
export const TRAIL_VERTS = TRAIL_CAPACITY * PER_MOTE * VSTRIDE;

/**
 * @param {number} x0 @param {number} x1 @param {number} v @returns {number}
 */
function smoothstep(x0, x1, v) {
  const t = Math.max(0, Math.min(1, (v - x0) / (x1 - x0)));
  return t * t * (3 - 2 * t);
}

/**
 * The strength a reading earns, 0 to 1: nothing below the deadband, saturating at +1.2 m/s.
 *
 * @param {number} w m/s @returns {number}
 */
export function trailStrength(w) {
  return smoothstep(TRAIL_LIFT, TRAIL_STRONG, w);
}

/**
 * @param {Float32Array} t @param {number} o @param {number} x @param {number} y @param {number} z
 * @param {number} k the reading's strength, 0 to 1
 * @param {number} life the sample's survival, 0 to 1. It takes the alpha away rather than the hue,
 *   and it is applied here rather than folded into `k` first: the floor below would otherwise eat
 *   the fade and the old end of the memory would stop at full strength instead of going out.
 * @param {number} cx which corner of the mote this is, -1 or +1
 * @param {number} cy and which way up, -1 or +1
 * @returns {void}
 */
function push(t, o, x, y, z, k, life, cx, cy) {
  t[o] = x; t[o + 1] = y; t[o + 2] = z;
  // Amber throughout, so the marking is the panel's own colour language and not a fourth legend: it
  // has to be seen against a bright sky, a dark field, and the grey underneath a cumulus, and the
  // first version's pale cream at a quarter alpha disappeared into all three while its samples were
  // demonstrably on screen. Strength is carried by alpha, by size, by the shape's stretch, and by how
  // deep the amber is -- never by drifting off towards white.
  // A ramp from pale straw to deep amber, run in both directions at once -- the strong end gains red
  // and loses green and blue, so a core does not just get brighter, it gets *hotter*. Measured off
  // the flown frame: the first version moved only towards white as it strengthened, which is how a
  // string of beads comes out looking like a legend drawn on the picture rather than air in it.
  t[o + 3] = 0.8 + 0.2 * k;
  t[o + 4] = 0.62 - 0.1 * k;
  t[o + 5] = 0.3 - 0.18 * k;
  // The floor is why the marking is legible the instant it exists: the threshold is the message, and
  // a threshold drawn at a quarter alpha is not a message. Above it, strength still reads, and the
  // old end of the memory goes out on the same number rather than stepping.
  t[o + 6] = (0.38 + 0.52 * k) * life;
  t[o + 7] = cx;
  t[o + 8] = cy;
}

/** The four corners of a mote, wound the same way every time. */
const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
const CORNER_ORDER = [0, 1, 2, 0, 2, 3];

/**
 * A mote's diameter in the device pixels the renderer is drawing into.
 *
 * @param {number} shortSidePx the frame's shorter side, in device pixels
 * @param {number} ratio the device-pixel ratio the renderer settled on, which is capped and is not
 *   the same as `window.devicePixelRatio` on any display worth the name
 * @returns {number}
 */
export function trailPx(shortSidePx, ratio) {
  return Math.min(Math.max(shortSidePx * TRAIL_SCREEN_FRAC, TRAIL_MIN_CSS_PX * ratio),
    TRAIL_MAX_CSS_PX * ratio);
}

export class Trail {
  constructor() {
    /** Recorded samples, oldest first, `STRIDE` floats each. */
    this.buf = new Float32Array(TRAIL_CAPACITY * STRIDE);
    /** @type {number} how many of those slots hold a sample */
    this.n = 0;
    /** Meters flown since the last sample was dropped. */
    this.acc = 0;
    /** Where the aircraft was on the previous call, which is what `acc` is measured from. */
    this.px = 0;
    this.py = 0;
    this.pz = 0;
    /** Whether there is a previous call to measure from; the first one only leaves a position. */
    this.moved = false;
    /** Seconds of track the memory currently holds, for the harness and the copy. */
    this.held = 0;
  }

  /** A new day: the previous one's lift is not this one's sky. @returns {void} */
  reset() {
    this.n = 0;
    this.acc = 0;
    this.held = 0;
    this.moved = false;
  }

  /**
   * Record the air at the aircraft once enough track has gone by.
   *
   * Track is the sum of the steps, which is what makes a circle in a core work: a lap is 600 m of
   * air crossed even though the aircraft ends up where it started. It cannot be measured as the
   * distance from the last recorded sample, because that reference only moves when a sample is
   * dropped -- every step would re-add the whole of it, and the samples would come faster and
   * faster until they were quadratic. The first version of this did exactly that.
   *
   * @param {{x: number, alt: number, z: number, agl: number}} g @param {number} w the reading the
   *   panel prints
   * @param {number} time the model's clock, in seconds
   * @returns {void}
   */
  sample(g, w, time) {
    if (g.agl < 15) return;
    const dx = g.x - this.px;
    const dy = g.alt - this.py;
    const dz = g.z - this.pz;
    const leg = this.moved ? Math.hypot(dx, dy, dz) : 0;
    this.px = g.x;
    this.py = g.alt;
    this.pz = g.z;
    if (!this.moved) {
      // The leg's first reading is recorded where the leg starts. There is no track behind it to
      // space anything against, and a memory that began 22 m into a day would lose the takeoff.
      this.moved = true;
      this.keep(g.x, g.alt, g.z, w, time);
      this.acc = 0;
      return;
    }
    this.acc += leg;
    // Pay out everything the leg owes, at the places it owes them.
    //
    // This used to drop at most one sample per call, at the position the panel was read. That is
    // where the frame-rate promise came from -- and it was not true: a sample can only be left where
    // a reading was taken, so once a call travels further than `TRAIL_EVERY` the memory thins to one
    // mote per call however the distance is counted. The app's own clamp lets a frame run 0.25 s and
    // the day lets it fly at `GLIDER.vne`, which is 16 m -- well past any spacing the marking could
    // want -- and the harness steps by half a second and by a whole one.
    //
    // `acc` is held below `TRAIL_EVERY` after every call, so the first sample owed lies inside the
    // leg just flown and so does every one after it: `back` is the part of the leg still to run, and
    // walking it back puts the sample on the track instead of at the far end of it. A slow frame now
    // leaves several motes at once, spaced as the fast one spaced them, and the mote sits where the
    // air was actually read rather than up to a frame downstream of it.
    while (this.acc >= TRAIL_EVERY) {
      this.acc -= TRAIL_EVERY;
      const back = leg === 0 ? 0 : this.acc / leg;
      this.keep(g.x - dx * back, g.alt - dy * back, g.z - dz * back, w, time);
    }
  }

  /**
   * One sample into the ring, evicting the oldest once the memory is full.
   *
   * @param {number} x @param {number} y @param {number} z where the reading was taken, metres
   * @param {number} w the reading @param {number} time the model's clock
   * @returns {void}
   */
  keep(x, y, z, w, time) {
    if (this.n === TRAIL_CAPACITY) {
      this.buf.copyWithin(0, STRIDE);
      this.n -= 1;
    }
    const o = this.n * STRIDE;
    this.buf[o] = x;
    this.buf[o + 1] = y;
    this.buf[o + 2] = z;
    this.buf[o + 3] = w;
    this.buf[o + 4] = time;
    this.n += 1;
  }

  /**
   * Forget what is older than the memory. Call before drawing.
   *
   * @param {number} time the model's clock, in seconds @returns {void}
   */
  prune(time) {
    let drop = 0;
    while (drop < this.n && time - this.buf[drop * STRIDE + 4] > TRAIL_SECONDS) drop += 1;
    if (drop > 0) {
      this.buf.copyWithin(0, drop * STRIDE, this.n * STRIDE);
      this.n -= drop;
    }
    // Seconds of track on screen, taken across the whole run: the newest sample is always fresh,
    // so the useful number is how far back the oldest surviving one goes.
    this.held = this.n === 0 ? 0 : Math.min(TRAIL_SECONDS, time - this.buf[4]);
  }

  /**
   * Write the motes: a square facing the eye per sample the memory still holds and will show.
   *
   * The square is a billboard -- its two axes are the horizontal at right angles to the line of sight
   * and the vertical that is right angles to both -- so it looks the same shape from anywhere, which
   * is what a mark on the sky has to do. Its size is solved from device pixels into metres at the
   * mote's own range, the same floor law `Flock.fill` uses, because a mote that shrank with range
   * would be an object of some size and this is an instrument marking.
   *
   * @param {Float32Array} target at least `TRAIL_VERTS` floats
   * @param {Vec3} eye the camera, in metres
   * @param {number} pxPerMetre1 pixels per metre at one metre, from the live `fovy`
   * @param {number} time the model's clock, for the age, the fade and the drift
   * @param {number} sizePx a mote's diameter at full strength, in device pixels -- what `trailPx`
   *   says for the frame the renderer is drawing into
   * @param {(alt: number) => {x: number, z: number}} wind the horizontal wind at a height, m/s
   * @returns {number} the number of vertices written
   */
  fill(target, eye, pxPerMetre1, time, sizePx, wind) {
    let v = 0;
    for (let i = 0; i < this.n; i += 1) {
      const o = i * STRIDE;
      const w = this.buf[o + 3];
      const age = time - this.buf[o + 4];
      // The fade runs the whole length of the memory, not its last third. Holding full weight until
      // 82 s and then dissolving made a two-minute-old record as loud as a two-second one, which is
      // what the flown frame looked like: a row of identical beads. Age is the one thing about a
      // marking a player cannot read off the air, so it is spent on brightness from the moment the
      // reading is taken -- the recent path is crisp, the older part of it ghosts, and the direction
      // you came from is legible without a legend.
      const life = 1 - smoothstep(0.08, 1, age / TRAIL_SECONDS);
      const k = trailStrength(w);
      if (life <= 0 || k < TRAIL_INK) continue;
      const drift = wind(this.buf[o + 1]);
      const x = this.buf[o] + drift.x * age;
      const y = this.buf[o + 1] + w * age;
      const z = this.buf[o + 2] + drift.z * age;
      const dx = eye[0] - x;
      const dy = eye[1] - y;
      const dz = eye[2] - z;
      // The length the direction is divided by is not the length the size is divided by. A mote at the
      // eye has no square to be, and one within a metre of it is a flat wash of colour either way, so
      // the size uses a floored range while the basis uses the real one -- flooring both, as this
      // file did, left a mote under its own camera 0.6 times as tall as it was wide.
      const raw = Math.hypot(dx, dy, dz);
      if (raw < 1e-6) continue;
      const fx = dx / raw;
      const fy = dy / raw;
      const fz = dz / raw;
      // cross(worldUp, toEye): horizontal and square to the line of sight by construction. It has no
      // length only when the eye is directly above or below the mote, and then any horizontal will do
      // for the one frame in which it matters.
      let rx = fz;
      let rz = -fx;
      const rl = Math.hypot(rx, rz);
      if (rl < 1e-6) { rx = 1; rz = 0; } else { rx /= rl; rz /= rl; }
      // cross(toEye, right), which is a unit vector because its parents are and are perpendicular:
      // this is the mote's up, and its y term is positive, so a mote's top edge is its top edge.
      const ux = fy * rz;
      const uy = fz * rx - fx * rz;
      const uz = -fy * rx;
      // Age spends itself on weight as well as brightness: a memory going out should stop being the
      // biggest thing in the frame before it stops being there at all. The 0.3 floor is what a mote
      // about to go is still allowed to be -- a dot, not a subpixel.
      // The floored range is only for the size: a mote at the eye is a wash of colour across the
      // frame rather than a division by zero, and that is what a mark on the sky does when you fly
      // through it.
      const dist = Math.max(1, raw);
      const h = (sizePx * (0.3 + 0.7 * k) * (0.7 + 0.3 * life) * dist) / pxPerMetre1 / 2;
      // Air that was rising hard does not leave a round mark, and neither should its mote: it
      // stretches along the vertical with the reading, which is the one thing about the shape the
      // player is not inventing, and it is what stops the memory reading as a row of identical beads.
      // Symmetric about the recorded point on purpose -- a mote whose middle was not where the reading
      // was taken would be a shape making a claim the variometer never made.
      const vy = h * (1 + 0.5 * k);
      for (const j of CORNER_ORDER) {
        const [cx, cy] = CORNERS[j];
        const oy = vy * cy;
        push(target, v, x + rx * cx * h + ux * oy, y + uy * oy, z + rz * cx * h + uz * oy,
          k, life, cx, cy);
        v += VSTRIDE;
      }
    }
    return v / VSTRIDE;
  }
}
