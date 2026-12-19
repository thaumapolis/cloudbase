/*
 * pilot.js -- one pilot, flown by three: the two tools that measure this game, and the sailplane
 * that flies it against you.
 *
 * `fly` reads the instruments a player is shown and writes the stick; it is the argument behind
 * every claim the README makes about the game being flyable with its own panel.  It lives in `src/`
 * rather than in `tools/` because the game itself now calls it: the opponent in `app.js` is this
 * function and nothing else.  So a rival that beats you was beaten by a pilot that could only see
 * what the panel shows you, which is the whole reason an opponent here is worth having -- a
 * hand-tuned ghost aircraft would be a stopwatch with a fuselage.
 *
 * It is also the pilot `capture.mjs` photographs and `pilot.mjs` times, so the three cannot drift:
 * a frame the game reaches by being flown, a day timed against a clock, and a race against another
 * glider are all the same flying.
 *
 * What a pilot is given, and only that: its own memory (`mem`, which belongs to the caller and holds
 * its smoothing and its last decision) and the clouds it looked up and saw (`seen`, in screen
 * coordinates, refreshed when it looks).  Nothing about the world beside it, and nothing at all
 * about anybody else's aircraft.
 *
 * The book is the pilot's tuning, and the aspect ratio is part of it: the only way to turn a
 * cumulus's position on the screen into a bearing is that viewport's own half-width in tangent
 * units, so a pose shot at 390 px and a run at 1280 px are steered by different books and the
 * same deterministic day.  A pilot flying on instruments (`book.sky` false) has no screen, and
 * `halfTan` goes unread.
 */
import { GLIDER } from './glider.js';
import { LCL } from './sky.js';
import { framing } from './cam.js';

/**
 * The whole policy, as a function of the instruments and nothing else.  The tools stringify it into
 * the page, so it calls nothing that lives outside this function.
 *
 * Two things it knows that are easy to get wrong, and were:
 *
 *   - The variometer says what the *air* is doing.  In a 42 degree bank at 130 km/h the turn costs
 *     more than +1.0 m/s pays, and a pilot watching only the vario sinks in a thermal for eight
 *     minutes while believing the opposite.  The altimeter is the instrument that says what *you*
 *     are doing, and this flies the altimeter.
 *   - The stick is a trim position, not a rate: airspeed goes as exp(-elevator * k).  Commanding a
 *     gain on the speed error winds the phugoid up instead of damping it.  Commanding the stick
 *     position that *holds* the target speed is exact, and one small derivative term keeps it quiet.
 *
 * @param {PilotState} state the instruments, in the units the panel prints them in
 * @param {PilotBook} book the tuning
 * @param {Record<string, any>} mem this pilot's own memory; empty on its first call, the caller's to keep
 * @param {Sighting[]} seen the clouds on the screen, read only when the book says `sky`
 * @returns {{mode: string, aileron: number, elevator: number, target: number, rate: number}}
 */
export function fly(state, book, mem, seen) {
  // ISA density ratio, inline: the policy is stringified into the page, so it can call nothing that
  // lives in this file.  Same relation as `densityRatio` in src/glider.js.
  /** @param {number} alt @returns {number} */
  const density = (alt) => (1 - 0.0065 * Math.max(alt, 0) / 288.15) ** 4.2561;
  /** @param {number} a @returns {number} */
  const wrap = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
  /** @param {number} v @param {number} lo @param {number} hi @returns {number} */
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const p = mem;
  if (p.seeded !== true) {
    // Seeded from the instruments of its first look, because two of them are levels and not
    // differences: a memory that started at zero would spend its first minute damping a sink that
    // was never there. `seeded` is what says this pilot has looked at the sky before.
    Object.assign(p, { seeded: true, bank: 0, core: 0, lift: 0, mc: 0.5, rate: 0,
      agl: state.agl, ias: state.ias, seek: 1, huntTime: 0, vSum: 0, vN: 0 });
  }
  const rel = wrap(state.markBearing);

  // --- reading the sky (--sky), in the units the screen offers -------------------------------
  // The wind, found the way a pilot finds it: where the aircraft actually went, against where it was
  // pointed and how fast the airspeed says it is going through the air.
  if (book.sky && p.px !== undefined) {
    const gx = (state.x - p.px) / book.tick, gz = (state.z - p.pz) / book.tick;
    const ax = state.tas * Math.cos(state.heading), az = state.tas * Math.sin(state.heading);
    p.wx = 0.9 * (p.wx ?? 0) + 0.1 * (gx - ax);
    p.wz = 0.9 * (p.wz ?? 0) + 0.1 * (gz - az);
  }
  p.px = state.x; p.pz = state.z;
  // Where the cumuli are: how far off the middle of the screen each one sits, and how far away.
  // The caller refreshes `seen` every LOOK ticks of flight, which is how often a pilot looks up.
  // Nothing here is told where the lift is.
  let aim = null;
  if (book.sky) {
    const wSpeed = Math.max(Math.hypot(p.wx ?? 0, p.wz ?? 0), 0.5);
    let best = null;
    for (const c of seen) {
      // A band, not a radius: closer than the band is a cloud this aircraft is already under, and
      // letting it stay a target is what wove the first version from side to side. When it drops
      // behind the near edge the pilot takes the next one ahead, which is what cruising looks like.
      if (c.distance < book.cloudMin || c.distance > book.cloudMax) continue;
      const off = Math.atan(c.x * book.halfTan);              // radians off the nose
      // The cloud sits over its column *at the cloud's own height*. Below the bases the column has
      // leaned back upwind, so the aim point moves upwind with the height deficit -- the rule the
      // opening card gives, made executable by the drift the aircraft feels and the base it can see.
      const back = book.lean * Math.max(0, book.base - state.alt);
      const bx = c.distance * Math.cos(off + state.heading) - (p.wx ?? 0) / wSpeed * back;
      const bz = c.distance * Math.sin(off + state.heading) - (p.wz ?? 0) / wSpeed * back;
      const aimOff = wrap(Math.atan2(bz, bx) - state.heading);
      // A cloud behind the beam has to be worth the turn: penalise leaving the leg, but do not
      // forbid it, because the day's lift is not obliged to stand on the straight line.
      const cost = Math.abs(aimOff) + 0.6 * Math.abs(wrap(aimOff - rel)) + 0.00004 * c.distance;
      if (best === null || cost < best.cost) best = { cost, off: aimOff };
    }
    aim = best;
  }

  // Rate of height, from the altimeter. Smoothed because one tick of it is mostly instrument noise.
  p.rate = 0.85 * p.rate + 0.15 * ((state.agl - p.agl) / book.tick);
  p.agl = state.agl;
  const dIas = (state.ias - p.ias) / book.tick;
  p.ias = state.ias;

  // What the day is worth, in m/s of climb: the climb of the last few minutes, floored so a lull
  // never turns into crawling, and dropped to nothing when the height in hand stops being enough.
  if (state.vz > 0.15) p.lift = 0.72 * p.lift + 0.28 * state.vz;
  const spare = state.agl - state.need;
  p.mc = clamp(spare < 250 ? 0 : 0.9 * p.lift, 0.2, 2.2);

  // Where to be: anywhere the air is going up. Entry is cheap -- and cheap in a particular way,
  // because the bank is what makes an entry expensive. A +0.4 reading in a 42 degree bank is a loss;
  // the same reading in 20 degrees is nearly break even, and a core you are still in when it builds
  // is worth the turn. This is gitching: holding the rising air instead of punching through it.
  const marginal = state.agl < 700;
  const lifting = state.vz > (marginal ? 0.25 : Math.max(0.35, 0.45 * p.mc));
  // Leaving: the altimeter says the turn is costing more than the air pays, or the leg is paid for
  // with a margin and there is light two kilometres on ahead.
  const losing = p.core > 20 && p.rate < 0;
  // ...or the leg is paid for several times over. The bar is ~900 m of surplus rather than a casual
  // margin because that is what the day costs: the flight that finishes day 1 left its core at
  // 1 028 m, with the glide computer already showing a surplus, and arrived home with 811 m in hand.
  // At 600 m it left every core on day 2's first leg after half a minute and landed with 7.9 km to go.
  const paidFor = p.core > 25 && spare > 900;
  const inCore = lifting && !losing && !paidFor;
  p.core = inCore ? p.core + book.tick : 0;

  // --- working the hint -----------------------------------------------------------------------
  // A column announces itself before the aircraft is inside it: the air arriving at a shaft is
  // convergent, so the variometer reads a fraction of the core from a kilometre or two out (the
  // README measures +0.3 m/s at 1.5 km, and the test holds the hint inside 1 km of the column that
  // owns it).  A weak reading like that is not lift to circle in -- it is a direction, and the only
  // forward-looking lift signal the panel offers.  So compare each window of variometer with the one
  // before it and keep whichever side of the leg it was better on: a hill climb on the instrument a
  // glider actually carries, with no god's-eye knowledge of where the lift is.
  const samples = Math.max(1, Math.round(book.huntEvery / book.tick));
  p.vSum += state.vz;
  p.vN += 1;
  if (p.vN >= samples) {
    const mean = p.vSum / p.vN;
    // 0.02 m/s is the deadband: below that the difference is the column's own breathing, not a clue.
    if (p.vPrev !== undefined && mean < p.vPrev - 0.02) p.seek = -p.seek;
    p.vPrev = mean;
    p.vSum = 0;
    p.vN = 0;
  }
  // Worth doing only when the height in hand does not pay for the leg -- the same bar the
  // sky-reading pilot flies under -- and only for one stretch at a time, because a circle that never
  // pays is how a hunt like this ends in a field.
  const hunting = aim === null && !inCore && state.vz < 0.2 && spare < book.needSky
    && p.huntTime < book.huntGive;
  p.huntTime = hunting ? p.huntTime + book.tick : 0;

  // Bank: aim for a bank angle rather than at the heading error, or the arrow is overshot every
  // time. In a core the bank is chosen by the lift, because the turn is charged for twice -- once in
  // the load factor and once in the speed needed to fly it -- and 42 degrees of that in weak air is
  // a pilot paying for a thermal that is not there.
  let want;
  let bankAngle = 0;
  if (inCore) {
    if (p.bank === 0) p.bank = state.bank >= 0 ? 1 : -1;      // keep the direction it started turning
    bankAngle = 20 + 22 * clamp((state.vz - 0.3) / 2.2, 0, 1);
    want = p.bank * bankAngle;
  } else if (aim !== null && state.vz < 0.2 && spare < book.needSky) {
    p.bank = 0;
    // Fly the picture: bank until the chosen cumulus -- offset for the lean -- sits in the middle of
    // the screen. Only while the height in hand does not pay for the leg; with height in hand the
    // leg is the answer and this is the same code path the instrument-only pilot flies.
    want = clamp((aim.off * 180) / Math.PI * 2.2, -45, 45);
  } else if (hunting) {
    // The straight line is not where the lift is, so bank the way the variometer liked last and let
    // the next window say whether that was the right idea.  The line comes back on its own: this
    // branch stops the moment the hint is strong enough to enter, or the hunt has had its minute.
    p.bank = 0;
    want = clamp((rel * 180) / Math.PI * 2.2 + p.seek * book.huntBank, -45, 45);
  } else {
    p.bank = 0;
    // The arrow is the way to the turnpoint, not the way to the lift. A core is about 500 m wide and
    // the columns are kilometres apart, so flying the line exactly is a bet that a column stands on
    // it -- and on day 2 it does not, which is what put the aircraft in a field with 7.9 km to go.
    // Pilots crab off track and come back when the sky is quiet, and stop crabbing the moment the
    // variometer wakes up. One cycle a minute, ten degrees either side.
    p.phase = (p.phase ?? 0) + book.tick / 60;
    const cast = state.vz > 0.25 ? 0 : Math.sin(p.phase) * 0.17;
    want = clamp(((rel + cast) * 180) / Math.PI * 2.2, -45, 45);
  }
  const aileron = clamp((want - state.bank) * 0.06, -1, 1);

  // Speed: the minimum-sink speed *for that bank*, which is min sink at 1 g times sqrt of the load
  // factor -- the same relation `circling()` uses -- and the glide computer's number on the road.
  const load = 1 / Math.cos(bankAngle * Math.PI / 180);
  const target = inCore
    ? book.minSink * Math.sqrt(load) * Math.sqrt(density(state.alt))   // the dial reads indicated
    : state.flySpeed;
  const ratio = clamp(target / book.vTrim, 0.62, 1.9);
  const trim = -Math.log(ratio) / (ratio < 1 ? book.stickAft : book.stickFwd);
  const elevator = clamp(trim + (state.ias - target) / 120 + dIas * 0.05, -0.55, 0.7);
  const seeking = aim !== null && !inCore && state.vz < 0.2 && spare < book.needSky;
  return { mode: inCore ? 'core' : seeking ? 'sky' : hunting ? 'hint' : 'leg',
    aileron, elevator, target, rate: p.rate };
}

/**
 * The tuning the policy is flown with.
 *
 * @param {{aspect: number, tick: number, sky: boolean}} opts width/height of the viewport the
 *   pilot is looking through, seconds per stick decision, and whether it may read the sky
 * @returns {PilotBook} one object, whether it is called across a boundary or straight from `app.js`
 */
export function pilotBook({ aspect, tick, sky }) {
  return {
  vTrim: GLIDER.vTrim * 3.6,
  stickAft: GLIDER.stickAft,
  stickFwd: GLIDER.stickFwd,
  minSink: GLIDER.vTrim * 3.6 / 3 ** 0.25,
  tick,
  sky,
  // The band of cloud sizes on the screen is 0.6-1.4 times the depth, so a cloud worth flying to is
  // never closer than a couple of minutes out nor far enough to be a rumour.
  cloudMin: 1500, cloudMax: 9000,
  // The instrument card's rule, quantified: metres of upwind offset per metre below the bases. The
  // height of the bases is what every cumulus in the day is sitting at, which the player reads off
  // the sky and this takes from the model as LCL.
  lean: 0.85, base: LCL, needSky: 900,
  // Working the hint: seconds of variometer per comparison, the bank to hunt in (about 500 m across
  // at cruise, which is the scale of a column), and how long a hunt that finds nothing may last
  // before the pilot goes back to flying the line.
  huntEvery: 6, huntBank: 25, huntGive: 120,
  // NDC across -> radians off the nose, for the viewport this page is opened at. `cloudFrame()`
  // reports a cloud's screen position, and the only way to turn that into a bearing is the frame's
  // own half-width in tangent units, which is `framing()`'s business and not something to re-derive.
  halfTan: Math.tan(framing(aspect, 0).fovy / 2) * aspect,
  };
}
