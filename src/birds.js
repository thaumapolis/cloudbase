/*
 * Swifts over the airfield.
 *
 * A swift eats what the air is carrying upward, so a flock over a valley is a map of the same
 * `updraft` the variometer reads, sampled by a couple of hundred animals that intend to spend the
 * afternoon in the best of it. That is why they are simulated here rather than painted: every bird
 * climbs at the vertical speed of the air at its own wings minus the sink of its own turn, and
 * nothing in this file is told where the lift is. A bird finds lift by flying into it and stays on it
 * by holding a track over the ground, which is the same two things a glider pilot does, and for the
 * same reason -- the third thing, banking harder when the air improves, turns out not to be enough on
 * its own (see `holdStation`).
 *
 * The payoff is the one soaring pilots have always taken from birds: a column too weak to condense
 * still holds a flock. The cloud street shows only the lift that got wet, and the two are further
 * apart than they look -- the shear that leans a column leans it about two kilometres between the
 * ground and the base, so over three afternoons the median bird working lift stood 2.4 km from the
 * nearest cloud, and four bird-minutes in five had none within 900 m.
 *
 * What the flock does NOT mark is the ridge, which is a correction rather than a hedge. The line
 * above used to claim the windward flank too, and measuring it killed the claim: with every thermal
 * switched off, the best air on a 200 m grid across the whole county is 1.09 m/s, and 3 points in
 * 237,000 reach the 0.95 m/s a swift needs before a circle is worth starting at all. These birds are
 * a thermal readout. The ridge stays the glider's own instrument.
 *
 * What is not claimed here is the size of the animal. A common swift is 0.42 m across and these are
 * drawn at about seven times that, because at the true size the flock marking a thermal two
 * kilometres away is one pixel and nobody has ever steered by one. Their speeds and rates of sink are
 * the animal's; the silhouette is a compromise with the human eye, said so in the README rather than
 * hidden in a constant.
 */
import { FIELD, heightAt } from './terrain.js';
import { windAt } from './sky.js';
import { approach, G, wrapAngle } from './util.js';

/**
 * Air speed in the circle, and in the transit between circles.
 *
 * A bird circles at the speed it sinks slowest, which is well under the speed it covers ground at:
 * the point of a circle is to buy height, not distance. So these are not one figure with a bank
 * discount applied, and the sink that goes with each differs too -- a swift's glide is steep (a fast,
 * swept, high-loading wing that gives up little else) and its circle is the one place it hangs.
 */
const CIRCLE = 7.0;
const CRUISE = 11.4;
/**
 * How fast a bird sinks when it is covering ground rather than circling for height, and the height it
 * will not go above. Both are exported because they are the two numbers that say how long the flock
 * can stay up on nothing at all, which is the check `tests/birds.test.mjs` holds the animal to.
 */
export const GLIDE_SINK = 1.6;
const TURN_SINK = 0.95;
/** A bird joins a circle only if the climb is real, and leaves only once it has really gone. */
const NET_IN = 0.15;
const NET_OUT = 0.05;
/** How long a bird stays with air that has stopped lifting before it moves on. */
const PATIENCE = 6;
/**
 * How long a bird's map of the lift takes to forget, and how weak the air has to be before it is not
 * worth remembering at all.
 *
 * Memory here is a place, and it is the weighted centre of where this bird has lately flown through
 * air above `AIR_FORGET`. So it follows a column that moves, and it dries up on its own once the air
 * stops -- which is what stops the flock sitting on a dead column: a bird flies to the place a
 * neighbour remembers, and when the lifting stops the remembering fades and everybody is free to look
 * again. The first version of this file used a stopwatch instead, to stop the flock collapsing onto
 * one successful animal, and it was 110 s against a neighbour up to 2600 m away at 11.4 m/s -- 228 s
 * to arrive. Nearly every bird gave up on every neighbour it had, and in twelve minutes of a working
 * sky the largest knot in the flock was two birds.
 */
const MEMORY = 40;
const AIR_FORGET = 0.5;
/** The bank the silhouette is drawn at, clamped: no bird needs to look like a sailplane. */
const BANK_MIN = 0.12;
const BANK_MAX = 0.90;
/** Birds do not join the inversion, and do not try to land on a hillside. */
export const CEILING = 2300;
const FLOOR = 14;
/** How close the ground has to be for two birds to count as working the same place. */
const KNOT = 120;
/**
 * How far above the birds it is working with one will stay before it goes back down to them.
 *
 * This is the term that makes a knot a mass instead of a pillar, and it is worth saying plainly that
 * it is bought for legibility. Without it a flock over a column occupies the whole depth of the lift:
 * measured 322 m to 910 m in one mature sky, sixteen birds scattered down half a kilometre of blue,
 * which is what the model says and what a pilot at two kilometres resolves as a dusting of marks. A
 * bird asked to hold its place in the air *with the others* reads as a flock, which is the thing the
 * game points at, and the rule is deliberately weak: it needs five neighbours to mean anything, it
 * only trades the circle for a glide, and a glide in strong air still climbs.
 */
const REJOIN = 25;
const REJOIN_MIN = 5;
/** Foraging range from the roost. Beyond it the heading is turned back toward home. */
const FORAGE = 7200;
/** How far above the root line a held wing sits, in metres per metre of span. A swift carries its
 * wings in a shallow V even when it is not flapping; see `rise`. */
const DIHEDRAL = 0.3;
/** Vertices per bird in `fill`: a body dart and two two-triangle wings. The renderer sizes its buffer
 * from `Flock.vertices`, so this number is stated once. */
const VERTS_PER_BIRD = 15;
const HOMING = 0.6;

/**
 * One swift, and the whole of its memory.
 *
 * `mode` is the only finite state: `search` is working a stretch of ground, `soar` is holding a
 * column it or a neighbour remembers. `renderer.js` draws the silhouette from `mode`, `bank` and
 * `climb` and nothing else, which is why those three are on the record rather than derived.
 *
 * @typedef {{x: number, z: number, alt: number, heading: number, dir: number, ox: number,
 *   oz: number, spread: number, radius: number, bank: number, phase: number,
 *   mode: ('search'|'soar'), mx: number, mz: number, ms: number, w: number, dry: number,
 *   crowd: number, grounded: boolean, climb: number}} Bird
 */

export class Flock {
  /**
   * @param {Rand} rng A seeded generator, so a day's birds are the same birds next run.
   * @param {Heightmap} map The heightmap, for "how far is the ground" and "where do I put them down".
   */
  constructor(rng, map) {
    this.rng = rng;
    this.map = map;
    /** @type {Bird[]} Every bird the colony has, in the air and on the ground. */
    this.birds = [];
    /** This step's airborne birds, built once by `step` and read by `crowded`, `mass` and the tests. */
    /** @type {Bird[]} */
    this.air = [];
    /** This step's birds gaining height. Empty before the first step, which is the honest answer. */
    /** @type {Bird[]} */
    this.climbers = [];
    // Two hundred and ten: a modest flock for a colony of common swifts, and about the number that
    // makes a column read as a swarm at a kilometre rather than as a speck.
    for (let i = 0; i < 210; i += 1) {
      const a = rng() * Math.PI * 2;
      const r = 400 + rng() * 4200;
      const x = FIELD.x + Math.cos(a) * r;
      const z = FIELD.z + Math.sin(a) * r;
      this.birds.push({
        x, z,
        alt: heightAt(map, x, z) + 220 + rng() * 900,
        heading: rng() * Math.PI * 2,
        // Which way this bird goes round a column. A flock that all circled the same way is one
        // pattern repeated; real flocks have both, and it is why they read as a swarm.
        dir: rng() < 0.5 ? -1 : 1,
        /**
         * This bird's own place within a column that several of them are working, in metres.
         *
         * Without it the flock is a rope instead of a swarm. Recruitment brings everybody to the place
         * a neighbour remembers, and a bird asked to hold station there does exactly that -- so 54
         * birds share one circle a few tens of metres across, at every height from 100 m to 900 m, and
         * seen from a kilometre that is a dotted line down the middle of the sky. A swift arriving at
         * a column that is already working joins it rather than crowding its neighbour, and what it
         * remembers afterwards is its own part of it, which is the difference between a knot and a
         * string. Eighteen metres rather than the thirty-five this started at, because the string that
         * needed cutting was vertical -- see `REJOIN`, which is what cuts it now.
         */
        ox: (rng() * 2 - 1) * 8,
        oz: (rng() * 2 - 1) * 8,
        spread: rng() * 24,
        radius: 20,
        bank: 0.3,
        phase: rng() * Math.PI * 2,
        mode: 'search',
        // Where this bird has lately been in lifting air, and how strongly it remembers it. Memory,
        // not a sensor reading: a bird goes back to where it fed, and the flock's memory is the map.
        mx: x, mz: z, ms: 0,
        w: 0,
        dry: 0,
        // Bodies within `KNOT` of this one, filled by `step` for the whole flock at once.
        crowd: 0,
        grounded: false,
        climb: 0,
      });
    }
  }

  /**
   * Run the morning of the colony -- and of the sky -- before the first frame is painted.
   *
   * Both clocks, not just the animals'. Warming birds against a frozen sky leaves them building
   * memories of columns that had already stopped by the time a player could fly to them, and the
   * flock then has to unlearn them: measured over the first five minutes of day 1, a frozen warm
   * gives a valley whose busiest column holds 1 bird two minutes in and 8 by five, while stepping the
   * air alongside the birds gives 15 and 22. The warm is 240 s and not longer because the first frame
   * is judged on its sky as much as on its flock -- at 420 s the nearest cloud has walked off to
   * 5.9 km, against 2.2 km here. About 0.1 s of launch buys a valley that is already live.
   */
  /**
   * @param {import('./sky.js').Sky} sky @param {number} seconds
   * @returns {void}
   */
  warm(sky, seconds) {
    for (let t = 0; t < seconds; t += 1) { sky.step(1); this.step(1, sky); }
  }

  /** One animal-time step, driven by the page's own clock, like the atmosphere. */
  /**
   * @param {number} dt @param {import('./sky.js').Sky} sky
   * @returns {void}
   */
  step(dt, sky) {
    // Who is gaining height right now. Collected once a step because the rule that uses it -- a bird
    // in flat air turns toward the bird that is climbing -- is the reason a flock is a better finder
    // than two hundred animals each looking for themselves, and because scanning every bird for every
    // bird is 44k distances per step. What the flock converges on is still only ever a place where the
    // model says air is rising: recruitment spreads the discovery, it does not invent one.
    this.air = this.birds.filter((o) => !o.grounded);
    // Every crowd count in one symmetric pass, before anybody is asked. Deriving it inside `step`'s
    // per-bird loop instead is 210 flock-wide searches a step: measured at 1.09 ms a step on a desktop
    // core, which is 6 per cent of the frame, and three or four times that on a phone. Squared
    // distance, because a comparison never needs the root.
    for (const o of this.air) o.crowd = 0;
    for (let i = 0; i < this.air.length; i += 1) {
      const a = this.air[i];
      for (let j = i + 1; j < this.air.length; j += 1) {
        const b = this.air[j];
        const dx = a.x - b.x;
        const dy = a.alt - b.alt;
        const dz = a.z - b.z;
        if (dx * dx + dy * dy + dz * dz < KNOT * KNOT) {
          a.crowd += 1;
          b.crowd += 1;
        }
      }
    }
    this.climbers = this.air.filter((o) => o.climb > 0.2);
    for (const b of this.birds) {
      const ground = heightAt(this.map, b.x, b.z);
      if (b.grounded) {
        // Take off when a neighbour in sight is climbing. The flock's discovery is the colony's
        // discovery, which is the same information the player has while watching them.
        if (this.nearestClimber(b, 2600) !== null) {
          b.grounded = false;
          b.mode = 'search';
          b.alt = ground + 4;
        }
        continue;
      }
      const w = sky.updraft(b.x, b.alt, b.z);
      b.w = w;
      // Recruit the memory: the weighted centre of the lifting air this bird has flown through lately,
      // the weight falling off over `MEMORY` seconds. The samples are positions and the weight is how
      // much better than nothing the air was there, so what comes out is where this bird's own recent
      // flying says the lift is.
      const fade = dt / MEMORY;
      const worth = Math.max(0, w - AIR_FORGET);
      const held = b.ms * (1 - fade);
      if (held + worth > 1e-4) {
        const add = worth / (held + worth);
        b.mx += add * (b.x - b.mx);
        b.mz += add * (b.z - b.mz);
      }
      b.ms = held + worth;

      if (b.mode === 'soar') {
        if (w - TURN_SINK < NET_OUT) b.dry += dt; else b.dry = 0;
        if (b.dry > PATIENCE || b.alt > CEILING) b.mode = 'search';
        else if (b.crowd >= REJOIN_MIN) {
          // Above the birds, not above the air. A bird that has climbed out of the mass it joined is
          // still in lift, so nothing else in this file would send it back; gliding costs it 0.65 m/s
          // more than circling, and the horizontal track in `search` keeps aiming at the same column,
          // so what comes out is a flock that arrives at one height rather than a column of dots.
          let sum = 0;
          let n = 0;
          for (const o of this.air) {
            if (Math.hypot(o.x - b.x, o.alt - b.alt, o.z - b.z) < KNOT) {
              sum += o.alt;
              n += 1;
            }
          }
          if (n >= REJOIN_MIN && b.alt > sum / n + REJOIN) b.mode = 'search';
        }
      } else if (w - TURN_SINK > NET_IN) {
        b.mode = 'soar';
        b.dry = 0;
      } else if (b.ms < AIR_FORGET && this.rng() < dt * 0.3) {
        // Nothing remembered and nothing found: try a new direction.
        b.heading = wrapAngle(b.heading + 0.5 + this.rng() * 1.2);
      }
      const soaring = b.mode === 'soar';
      const v = soaring ? CIRCLE : CRUISE;

      // The track this bird wants over the ground, then the heading that makes good on it.
      let track = soaring ? this.holdStation(b) : [Math.cos(b.heading), Math.sin(b.heading)];
      if (!soaring) {
        const lead = this.nearestClimber(b);
        if (lead !== null) {
          // Fly to the place the neighbour is working, not to the neighbour. A bird watching another
          // bird learns where the lift is, which is a different -- and far more useful -- thing than
          // learning where it happens to be at this second: aiming at bodies spreads the flock over a
          // hundred metres of orbit, while aiming at the remembered spot knots it, which is what a
          // flock over a thermal actually looks like from a cockpit.
          const lx = lead.mx + b.ox - b.x;
          const lz = lead.mz + b.oz - b.z;
          const ll = Math.hypot(lx, lz) || 1;
          track = [track[0] * 0.3 + (lx / ll) * 0.7, track[1] * 0.3 + (lz / ll) * 0.7];
        } else if (b.ms > AIR_FORGET) {
          // Nobody else working, but this bird has been in something: go back over it. The pull is
          // weaker than a neighbour's, because an animal that has just missed the lift once is better
          // off looking around it than committed to it.
          const lx = b.mx - b.x;
          const lz = b.mz - b.z;
          const ll = Math.hypot(lx, lz) || 1;
          track = [track[0] * 0.6 + (lx / ll) * 0.4, track[1] * 0.6 + (lz / ll) * 0.4];
        }
      }
      const d = windAt(Math.max(b.alt, ground + 40));
      const tx = track[0];
      const tz = track[1];
      const along = tx * d.x + tz * d.z;
      const disc = along * along - (d.x * d.x + d.z * d.z - v * v);
      const gs = disc > 0 ? along + Math.sqrt(disc) : 0;
      b.heading = Math.atan2(gs * tz - d.z, gs * tx - d.x);

      // Pack in. A bird that arrives where several others are already turning takes a smaller circle,
      // which is what the crowd does to the flock's shape and what makes the knot on top of a column
      // legible from a kilometre away.
      const crowd = this.crowded(b);
      b.radius = approach(b.radius, crowd > 3 ? 9 + (b.dir + 1) * 6 : 11 + b.spread, crowd > 3 ? 0.25 : 0.06, dt);

      // The bank this track needs, so the silhouette agrees with the manoeuvre.
      const want = soaring
        ? Math.max(BANK_MIN, Math.min(BANK_MAX, Math.atan((v * v) / (G * b.radius))))
        : 0.10;
      b.bank = approach(b.bank, want, 2.5, dt);

      const sink = soaring ? TURN_SINK : GLIDE_SINK;
      b.climb = w - sink;
      b.alt += b.climb * dt;
      // A bird flies in the air, not over the ground: the same wind that leans a cloud moves the
      // flock, and it is the same `windAt` the aircraft and the sky both read.
      b.x += (v * Math.cos(b.heading) + d.x) * dt;
      b.z += (v * Math.sin(b.heading) + d.z) * dt;

      const away = Math.hypot(b.x - FIELD.x, b.z - FIELD.z);
      if (away > FORAGE) {
        const home = Math.atan2(FIELD.z - b.z, FIELD.x - b.x);
        b.heading = wrapAngle(b.heading + wrapAngle(home - b.heading) * Math.min(1, dt * HOMING));
      }
      // Circling birds hold their wings out and are the still ones; a bird covering ground beats.
      // That is worth something to a pilot too: a bird that is not flapping is gaining height.
      b.phase += (soaring ? 0.7 : 11) * dt * Math.PI * 2;

      if (b.alt <= ground + FLOOR) {
        if (b.climb > 0) b.alt = ground + FLOOR;
        else {
          b.grounded = true;
          b.alt = ground;
        }
      }
    }
  }

  /**
   * The track that keeps a bird on the lift it remembers.
   *
   * Why not the obvious rule -- bank harder whenever the air improves, which is what pilots are
   * taught and what the first version of this file did? Because with 5 m/s of wind at 900 m a 15 m
   * circle is carried 300 m downwind in a minute, straight out of a 600 m column, and the bird walked
   * away from a core it had been climbing perfectly. Measured: 12 m off the axis when it entered, 736
   * m sixty seconds later. A glider does not do that, because its pilot flies a track over the
   * ground; neither does a bird, and a bird also remembers where the best lift was.
   *
   * So the remembered best is the centre, the wanted track is the tangent of the bird's own ring, and
   * any distance past the ring is answered by flying back across it.
   */
  /** @param {Bird} b @returns {number[]} the wanted track over the ground, unit length */
  holdStation(b) {
    const dx = b.mx - b.x;
    const dz = b.mz - b.z;
    const off = Math.hypot(dx, dz) || 1;
    const pull = Math.max(-0.5, Math.min(1.2, (off - b.radius) / b.radius));
    const tx = (-dz / off) * b.dir - (dx / off) * pull;
    const tz = (dx / off) * b.dir - (dz / off) * pull;
    const l = Math.hypot(tx, tz) || 1;
    return [tx / l, tz / l];
  }

  /**
   * The nearest knot: the densest mass of birds within `range`, and where that mass actually sits.
   *
   * This is the only thing this file offers the interface, and it exists because the flock is worth
   * pointing at once -- the same reason the game tells you about the ridge in its first sentence. A
   * flock spread over a kilometre is scenery; six birds in a column 300 m off your wing is the moment
   * the sky stops being a picture and starts being information, and it should say so out loud.
   */
  /**
   * @param {number} x @param {number} z @param {number} alt @param {number} range
   * @returns {{n: number, x: number, z: number, alt: number, d: number, up: number}|null}
   */
  nearestKnot(x, z, alt, range) {
    let best = null;
    for (const o of this.air) {
      const d = Math.hypot(o.x - x, o.z - z);
      if (d > range) continue;
      const mass = this.mass(o);
      if (best === null || mass.n > best.n) {
        best = { ...mass, d, up: mass.alt - alt };
      }
    }
    return best;
  }

  /**
   * How many birds are working the same pocket of air as this one.
   *
   * Three dimensions, and every bird in the air rather than the few gaining height this second. Both
   * halves are measurements, and both reverse an earlier decision made for the opposite reason.
   *
   * Bodies, not climbers: a swift circling in air a little over its own turn sink holds its height
   * without gaining it, which is most of a flock on an afternoon like this one. Counting `climb > 0.2`
   * reported the busiest pocket of the valley as 3-6 birds while the same pocket held 12-25 bodies
   * inside a 100 m sphere, minute after minute -- and the number the game says out loud should be the
   * number a pilot can see, because that is the number they will count when they get there.
   *
   * Distance, not a band on height: ground distance alone counts a whole pillar as one crowd, and the
   * pillar is real (the birds over one column here run from 322 m to 910 m, and the readout works at
   * every one of those heights) -- but it is not a knot, and this count decides how tightly a bird
   * turns. Asked to share a place with a bird three hundred metres overhead, the flock packs into a
   * column of dots; asked to share a pocket, it packs into a mass, which is what a bird does and what
   * the eye at two kilometres is trying to resolve.
   *
   * The number is filled in once per step by the pass in `step`, and reading it is free. Called before
   * the first step -- by a pose, say -- it is zero, which is the honest answer for a flock that has
   * never been asked where anybody is.
   */
  /** @param {Bird} b @returns {number} */
  crowded(b) {
    return b.crowd;
  }

  /**
   * The mass of birds around one of them: who is close in the air, and where that mass sits.
   *
   * `crowded` answers how many; this answers where, because the interface needs a place to point at
   * and the honest place is the middle of the knot rather than wherever one sampled bird happens to
   * be at the instant. One pass over the flock, and `KNOT` is the same figure the pack-in rule uses.
   */
  /** @param {Bird} b @returns {{n: number, x: number, z: number, alt: number}} */
  mass(b) {
    const near = [b];
    for (const o of this.air) {
      if (o === b) continue;
      const dx = o.x - b.x;
      const dy = o.alt - b.alt;
      const dz = o.z - b.z;
      if (dx * dx + dy * dy + dz * dz < KNOT * KNOT) near.push(o);
    }
    let x = 0;
    let z = 0;
    let alt = 0;
    for (const o of near) {
      x += o.x;
      z += o.z;
      alt += o.alt;
    }
    const n = near.length;
    return { n, x: x / n, z: z / n, alt: alt / n };
  }

  /** The closest bird known to be gaining height, or null. Reads this step's climbers. */
  /** @param {Bird} b @param {number} [reach] @returns {Bird|null} */
  nearestClimber(b, reach = 2600) {
    let best = null;
    let bestD = reach;
    for (const o of this.climbers) {
      if (o === b) continue;
      const d = Math.hypot(o.x - b.x, o.z - b.z);
      if (d < bestD) { bestD = d; best = o; }
    }
    return best;
  }

  /** How much room `fill` needs, in vertices, for the whole flock including any on the ground. */
  get vertices() {
    return this.birds.length * VERTS_PER_BIRD;
  }

  /** How many are flying, for the readout and the tests. */
  get airborne() {
    let n = 0;
    for (const b of this.birds) if (!b.grounded) n += 1;
    return n;
  }

  /**
   * Write the flock as one triangle soup in world space, so the renderer draws two hundred birds in
   * one call and no bird needs a matrix of its own.
   *
   * Four floats per vertex: position, and a shade that separates the body from the wing -- light
   * coming through a wing held above a bird is why a flock seen from below is patchy.
   *
   * `px1` is how many pixels a metre spans one metre from the eye, and `floorPx` is the least a bird
   * is allowed to span on the screen. Both exist for the same reason as the oversized silhouette: at
   * the true size a flock over a thermal two and a half kilometres away is a fraction of a pixel, and
   * a cue you cannot see is not a cue. The floor is applied only where the geometry would otherwise
   * fall under it, so a bird overhead is the size of a bird and one at the edge of sight is the size
   * of a mark. It is a decision about the eye, not about the animal, and the README says so.
   */
  /**
   * @param {Float32Array} out @param {Vec3} eye @param {number} px1 @param {number} floorPx
   * @returns {number}
   */
  fill(out, eye, px1, floorPx) {
    if (out.length < this.vertices * 4) {
      throw new RangeError(`the flock needs ${this.vertices} vertices and was given a buffer for ${out.length / 4}`);
    }
    // A cursor over floats, so the return value divides it back out at the end.
    let n = 0;
    for (const b of this.birds) {
      if (b.grounded) continue;
      const v = b.mode === 'soar' ? CIRCLE : CRUISE;
      const gamma = Math.atan2(b.climb, v);
      const cg = Math.cos(gamma);
      const f = [cg * Math.cos(b.heading), Math.sin(gamma), cg * Math.sin(b.heading)];
      let r = [-f[2], 0, f[0]];
      const rl = Math.hypot(r[0], r[1], r[2]) || 1;
      r = [r[0] / rl, r[1] / rl, r[2] / rl];
      const cb = Math.cos(b.bank * b.dir);
      const sb = Math.sin(b.bank * b.dir);
      const u0 = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
      const rr = [r[0] * cb - u0[0] * sb, r[1] * cb - u0[1] * sb, r[2] * cb - u0[2] * sb];
      const uu = [rr[1] * f[2] - rr[2] * f[1], rr[2] * f[0] - rr[0] * f[2], rr[0] * f[1] - rr[1] * f[0]];
      /** @param {number} ox @param {number} oy @param {number} oz @param {number} shade */
      const put = (ox, oy, oz, shade) => {
        out[n++] = b.x + (f[0] * ox + uu[0] * oy + rr[0] * oz) * s;
        out[n++] = b.alt + (f[1] * ox + uu[1] * oy + rr[1] * oz) * s;
        out[n++] = b.z + (f[2] * ox + uu[2] * oy + rr[2] * oz) * s;
        out[n++] = shade;
      };
      // 3 m across: see the note at the top of this file. The tips rise about the root line and the
      // outer panel moves further than the root, which is what a wing does.
      const flap = Math.sin(b.phase) * (b.mode === 'soar' ? 0.06 : 0.55);
      /**
       * How high a point sits, in metres, `ob` chord-fractions out from the root.
       *
       * The dihedral is not garnish. Without it the silhouette is one flat sheet, and a flat sheet
       * seen from the height the bird is flying at -- which is where the eye usually is, because a
       * flock works the same air a glider does -- collapses to a line one pixel tall. Half the
       * stroke vanished. A swift holds a shallow V whether it is circling or not, and the V is the
       * thing the eye reads as a bird at ten pixels.
       *
       * @param {number} ob how far out the panel is, in chord fractions
       */
      const rise = (ob) => ob * (DIHEDRAL + flap * 0.9);
      const far = Math.hypot(b.x - eye[0], b.alt - eye[1], b.z - eye[2]);
      const s = Math.max(1, floorPx * far / px1);
      put(0.95, 0.02, 0, 0.0); put(-0.95, 0.10, -0.20, 0.0); put(-0.95, 0.10, 0.20, 0.0);
      for (const side of [-1, 1]) {
        put(0.22, 0, side * 0.16, 1.0);
        put(-0.10, rise(0.85), side * 0.80, 1.0);
        put(-0.30, 0, side * 0.18, 1.0);
        put(-0.30, 0, side * 0.18, 1.0);
        put(-0.10, rise(0.85), side * 0.80, 1.0);
        put(-0.62, rise(1.5), side * 1.50, 1.0);
      }
    }
    return n / 4;
  }
}
