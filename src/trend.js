/*
 * trend.js -- which way the variometer is going, and which wing was down when it went.
 *
 * The variometer reads the air *here*, which is a report on the past. The one forward-looking lift
 * signal a glider carries is the change in that number. A column's inflow arrives from a circle
 * several times wider than the core it feeds -- the shell in `sky.js` is what makes the field graded
 * rather than a step -- and `tests/sky.test.mjs` measures what that buys: +0.05 m/s is a median of
 * 0.8 km from a live column, +0.3 m/s a median of 1.0 km. So a reading that is small and rising is
 * not lift to circle in. It is a direction to fly, a kilometre before there is a core.
 *
 * Turning it into a direction needs one thing the instrument does not offer: which way the aircraft
 * was going while the number improved. So each window keeps the mean bank beside the mean reading,
 * and `side()` says which wing was down. That is the tactic `tools/pilot.mjs` flies to bring days 1
 * and 2 home and the one the instrument card teaches, which is why the two numbers below are
 * imported there rather than written twice. The pilot cannot share this class: its policy is
 * stringified into the page and can call nothing that lives in a file.
 */

/** m/s. The narrowest span the tape will draw, however quiet the minute has been. */
export const TAPE_MIN_SPAN = 0.06;
/** Seconds for a peak that has left the tape to stop holding its height open. */
export const TAPE_NARROW_S = 20;

export const TREND = {
  /** Seconds of variometer averaged before a comparison is worth making. Shorter and the answer is
   * the aircraft's own short-period bounce; longer and the column has been passed. */
  window: 6,
  /** m/s. Below this a difference is the column's own breathing, not a clue. */
  deadband: 0.02,
  /** Degrees. Under this the aircraft was going straight, so a rising reading points ahead. */
  bankMin: 5,
};

/**
 * A windowed comparison of the variometer with the window before it: the hill climb on an
 * instrument a glider actually carries, with no god's-eye knowledge of where the lift is.
 */
export class Trend {
  /** @param {number} dt seconds per sample -- the caller's own step, not the physics' */
  constructor(dt) {
    this.samples = Math.max(1, Math.round(TREND.window / dt));
    this.sum = 0;
    this.wing = 0;
    this.n = 0;
    /** @type {number|null} the previous window's mean; null until a second window has closed. */
    this.previous = null;
    this.mean = 0;
    this.delta = 0;
    this.side = 0;
  }

  /** @returns {void} */
  reset() {
    this.sum = 0;
    this.wing = 0;
    this.n = 0;
    this.previous = null;
    this.mean = 0;
    this.delta = 0;
    this.side = 0;
  }

  /**
   * One reading, with the bank it was read at.
   *
   * @param {number} w vertical speed of the air, m/s -- the same number the panel prints
   * @param {number} bankDeg degrees of bank, positive is the right wing down
   * @returns {void}
   */
  sample(w, bankDeg) {
    this.sum += w;
    this.wing += bankDeg;
    this.n += 1;
    if (this.n < this.samples) return;
    const mean = this.sum / this.n;
    const wing = this.wing / this.n;
    this.delta = this.previous === null ? 0 : mean - this.previous;
    this.previous = mean;
    this.mean = mean;
    // Wings level and improving means the gradient runs on ahead of the nose; anything steeper than
    // `bankMin` was a turn, and the turn is the answer to "which way".
    this.side = this.delta > TREND.deadband
      ? (Math.abs(wing) < TREND.bankMin ? 0 : (wing > 0 ? 1 : -1))
      : 0;
    this.sum = 0;
    this.wing = 0;
    this.n = 0;
  }

  /** The window that just closed read higher than the one before it, by more than the deadband. */
  get improving() {
    return this.delta > TREND.deadband;
  }

  /** ...or lower by more than it, which is the same news read the other way. */
  get worsening() {
    return this.delta < -TREND.deadband;
  }
}

/**
 * The last stretch of variometer, oldest to newest, plus the heights it is drawn between.
 *
 * "Creeping up" is a shape over a minute and nobody remembers it off a single number, so the panel
 * paints this. The numbers live here; painting them is `app.js`'s business.
 *
 * The tape has to fit itself to its own data, and that is a measurement and not a preference. Flown
 * hands-off at trim on day 1 -- the state the card's tactic is for, a weak reading creeping up --
 * the whole minute of variometer spans 0.10 m/s at the first edge the game speaks about, and 0.23,
 * 0.25, 0.32 m/s at the four after it. On the range the bar above uses, -3 to +3 m/s, the strongest
 * of those is one pixel of rise and the weakest is a third of one, so an honest scale is exactly the
 * thing that would make the instrument say nothing. It therefore keeps a low and a high, takes a new
 * extreme the instant it sees one and lets go of an old one over twenty seconds, and never admits a
 * span narrower than `TAPE_MIN_SPAN` -- a minute of nothing has to look like a minute of nothing.
 */
export class Trace {
  /** @param {number} seconds how long a tape to keep @param {number} dt seconds per sample */
  constructor(seconds, dt) {
    this.n = Math.max(2, Math.round(seconds / dt));
    /** @type {Float32Array} */
    this.buf = new Float32Array(this.n);
    this.at = 0;
    /** How many samples have gone in since the last reset, capped at the tape's length. */
    this.count = 0;
    /** The heights the next frame is drawn between. Sane values, for the frames before there is a
     * minute of readings to fit them to; `fitted` says whether they are still the placeholder. */
    this.lo = -1;
    this.hi = 1;
    this.fitted = false;
  }

  /** @param {number} w @returns {void} */
  push(w) {
    this.buf[this.at] = w;
    this.at = (this.at + 1) % this.n;
    if (this.count < this.n) this.count += 1;
  }

  /** @returns {void} */
  reset() {
    this.at = 0;
    this.count = 0;
    this.lo = -1;
    this.hi = 1;
    this.fitted = false;
  }

  /** The reading `i` samples ago, `0` being the newest one that went in. */
  /** @param {number} i @returns {number} */
  ago(i) {
    const j = (this.at - 1 - i) % this.n;
    return this.buf[j < 0 ? j + this.n : j];
  }

  /**
   * Move the drawn span toward what the minute actually holds.
   *
   * @param {number} dt seconds since this was last called, which sets how fast an old extreme is
   *   let go of -- the tape is 60 s long, so a peak that has slid off the left edge should not
   *   flatten the trace for another minute.
   * @returns {void}
   */
  fit(dt) {
    if (this.count < 2) return;
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < this.count; i += 1) {
      const v = this.ago(i);
      if (v < min) min = v;
      if (v > max) max = v;
    }
    // Air that is doing nothing must not fill the tape: without the floor, 0.01 m/s of parcel noise
    // would be drawn as a cliff and the cue would be alight continuously.
    const pad = Math.max((TAPE_MIN_SPAN - (max - min)) / 2, 0.01 + 0.12 * (max - min));
    const lo = min - pad;
    const hi = max + pad;
    // The first minute is taken whole. Nothing has been drawn yet, so there is no span the eye
    // is entitled to see held open -- and a launch that opened on a -0.5 m/s minute would spend
    // the first forty seconds of the game with the trace flat in the middle of a range it had
    // outgrown.
    if (!this.fitted) {
      this.lo = lo;
      this.hi = hi;
      this.fitted = true;
      return;
    }
    const k = 1 - Math.exp(-dt / TAPE_NARROW_S);
    this.lo = lo < this.lo ? lo : this.lo + (lo - this.lo) * k;
    this.hi = hi > this.hi ? hi : this.hi + (hi - this.hi) * k;
  }
}
