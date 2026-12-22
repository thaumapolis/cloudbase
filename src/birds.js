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
export const CIRCLE = 7.0;
export const CRUISE = 11.4;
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
/**
 * How often a cruising bird's silhouette is drawn mid-stroke, in beats per second, and how far the
 * tips lift above the held V on the upstroke, in metres per metre of span. Both are drawn numbers,
 * not the animal's: see the note where `phase` advances and the note in `fill`.
 */
const BEAT = 4.5;
export const STROKE = 0.6;
/**
 * How long a bout of strokes lasts and how long the held glide between bouts, in seconds.
 *
 * A swift does not beat continuously: it alternates strokes with glides, and a flock of them is a
 * mixture of the two at any instant. Continuous beating was half of what the operator saw on
 * 2026-12-17 -- "bird animation looks like really odd flicker" -- and the other half was the
 * amplitude, not the rate. Every animal in the sky mid-stroke at the same time is a wall of
 * shimmer; every animal holding its wings now and then is a flock, and the stillness is the part a
 * pilot reads. Each bird carries its own two lengths, staggered below, so the flock is never in step
 * with itself.
 */
const BOUT = 1.1;
const REST = 1.4;
/**
 * How far apart two birds' rhythms are, as `i` walks the flock: the golden-ratio sequence, which
 * fills [0, 1) without repeating.
 *
 * Deliberately not a draw from `rng`. The generator that places these birds is the one every measured
 * figure at the top of this file is an answer about, and borrowing draws from it for a number that is
 * only ever *drawn*, and not flown, moves every bird in the sky, relocates the knot the screenshot
 * pose hunts for, and quietly invalidates those figures.
 *
 * @param {number} i The bird's index in the flock @param {number} k Which of the two lengths
 * @returns {number} a share of [0, 1), different for every bird
 */
const stagger = (i, k) => (i * 0.6180339887498949 * k) % 1;
/**
 * The climb, in m/s, at which the air is paying for the height and no stroke is owed.
 *
 * This is the reason the beat is simulated rather than animated. The file already claims a bird
 * that is not flapping is gaining height -- the variometer a pilot reads off a flock -- and that
 * claim used to be carried by the mode label alone, which left 150 of the 195 birds in a working
 * sky beating whatever the air was doing under them.
 */
export const CARRY = 0.15;
/**
 * How fast the drawn stroke reaches full depth at the start of a bout and fades at the end, per
 * second. A bout that switched on at whatever phase the bird happened to be at would move the tips
 * the whole 0.6 of a span in one frame -- the flicker back again by another door -- and at eight a
 * second the onset takes an eighth of the bout instead, which is also how a wing starts a stroke.
 */
const GAIN_RATE = 8;
/** The bank the silhouette is drawn at, clamped: no bird needs to look like a sailplane. */
const BANK_MIN = 0.12;
export const BANK_MAX = 0.90;
/** Birds do not join the inversion, and do not try to land on a hillside. */
export const CEILING = 2300;
const FLOOR = 14;
/** How close the ground has to be for two birds to count as working the same place. */
const KNOT = 120;
/** How fast a knot's pull on a searching bird falls away, in metres. See `lead`. */
const LEAD_FAR = 900;
/** How much of a circling bird's station is the knot's own middle, and how many neighbours make a
 * knot worth joining. See `holdStation`. */
const JOIN = 0.75;
const JOIN_MIN = 5;
/**
 * How far above the birds it is working with one will stay before it goes back down to them.
 *
 * This trims the top off a knot, and it is worth saying plainly what it does not do: a knot in this
 * model is a *column*, and `REJOIN` cannot make it a ball. Asked whether the afternoon ever offers a
 * shallow one -- birds within 40 m of one another in plan, inside 40 m of height -- it never does, in
 * forty minutes of a mature sky: the birds that share a column's middle are spread over 250-1100 m of
 * height, because the lift itself is that deep and a bird can only lose height by leaving it. Pointing
 * the ones above the mass out of the column to glide down did flatten them (150-223 m deep to
 * 48-120 m) and cost the knots more than it bought (11-17 birds within 40 m down to 2-15), so that
 * rule is not in this file. What a pilot sees over a deep thermal is a column of birds, and this one
 * says so.
 */
const REJOIN = 25;
const REJOIN_MIN = 5;
/** Foraging range from the roost. Beyond it the heading is turned back toward home. */
const FORAGE = 7200;
/** How far above the root line a held wing sits, in metres per metre of span: a V of about 24
 * degrees, which is what a swift holds on purpose between beats. See `rise` for why this is the term
 * that decides whether a distant bird is a mark or a hairline. */
const DIHEDRAL = 0.45;
/** Vertices per bird in `fill`: a body dart and two two-triangle wings. The renderer sizes its buffer
 * from `Flock.vertices`, so this number is stated once. */
const VERTS_PER_BIRD = 15;
/**
 * Floats per vertex: three of position, one of shade, and one of ink. Exported because the renderer
 * sizes its buffer and states its stride from it.
 *
 * The ink is per vertex rather than a uniform because it is one bird's range, not the flock's: see the
 * law in `fill` and the floor under it.
 */
export const BIRD_FLOATS = 5;
/**
 * The least a metre of bird may span, as a fraction of the frame's height: 1.2 px at 900, which is a
 * silhouette three and a half pixels across.
 *
 * Owned here rather than by the renderer because it is the other half of the ink law in `fill`:
 * `render.js` turns it into pixels from the frame's own height and hands it in, and a pair that has to
 * be argued about together should be argued about in one place.
 *
 * A decision about the eye rather than about the animal, and the second one in this file: the
 * silhouette is already drawn about seven times life size, because at 0.42 m and a kilometre a swift is
 * a tenth of a pixel here and what has to survive at a kilometre is the mark, because the mark is the
 * instrument. The floor applies only where the geometry would fall under it, so a bird overhead is
 * still the size of a bird and one at the edge of sight is a dot rather than nothing. It is also why
 * the flock cannot be vouched for by comparing one frame of it with another: the marks are a few pixels
 * of a two-hundredth-of-a-frame cue, and where they land is a matter of rasterization. So
 * `tools/capture.mjs` measures the cue by taking the colony away and subtracting, and prints what the
 * flock paints as a percentage of the frame.
 *
 * Four pixels to the metre is what it was, and twelve to the bird, which is what laid grit over every
 * field in a wide frame: a mark twelve pixels across at three kilometres is a plate and not a swift,
 * and it carried the same ink as one at a hundred metres. That saturation is measured in the note on
 * the `knot` pose in `tools/capture.mjs` -- 0.16 per cent of the frame at 90 m, 0.17 at 400 and
 * beyond -- and the pose has been photographed from 100 m ever since because that is the only place
 * the birds read as animals. With the ink law the far end falls instead of saturating, so the floor
 * can be what a distant mark actually needs: a few pixels, held open so it cannot crawl.
 */
export const BIRD_FLOOR = 0.0013;
const HOMING = 0.6;

/**
 * One swift, and the whole of its memory.
 *
 * `mode` is the only finite state: `search` is working a stretch of ground, `soar` is holding a
 * column it or a neighbour remembers. `renderer.js` draws the silhouette from `mode`, `bank` and
 * `climb` and nothing else, which is why those three are on the record rather than derived.
 *
 * `aim` is where the bird means to go and `heading` is which way it is pointing. They are two
 * numbers because a wing is between them: the aim is decided from memory and from the neighbours,
 * which change from step to step, and the heading can only follow at the rate the bank allows.
 *
 * @typedef {{x: number, z: number, alt: number, heading: number, aim: number, dir: number, ox: number,
 *   oz: number, spread: number, radius: number, bank: number, phase: number, stroke: number,
 *   gain: number, boutLeft: number, restLeft: number, bout: number, gap: number,
 *   mode: ('search'|'soar'), mx: number, mz: number, ms: number, w: number, dry: number,
 *   crowd: number, kx: number, kz: number, kalt: number,
 *   grounded: boolean, climb: number}} Bird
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
    //
    // The ring is 300-3400 m rather than the 400-4600 m this started at, and the reason is the knot.
    // A colony scattered over 4.6 km finds lift everywhere and holds it nowhere: with the wide ring the
    // day's busiest pocket kept 12 birds within 120 m and 4 within 60, and with the narrow one it keeps
    // 22-36 within 120 m and 11-17 within 40, which is the difference between a knot and a dusting.
    // What it costs is reach -- measured over a working afternoon the flock now works a median 1.5-1.9
    // km from the airfield, p90 2.7-3.0 km, so the birds are the instrument of the start, the finish,
    // and the first two kilometres out, and not of the middle of a 10 km leg.
    for (let i = 0; i < 210; i += 1) {
      const a = rng() * Math.PI * 2;
      const r = 300 + rng() * 3100;
      const x = FIELD.x + Math.cos(a) * r;
      const z = FIELD.z + Math.sin(a) * r;
      const heading = rng() * Math.PI * 2;
      this.birds.push({
        x, z,
        alt: heightAt(map, x, z) + 220 + rng() * 900,
        heading, aim: heading,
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
        // The stroke as the eye is given it: the envelope `step` eases, times the half wave. `fill`
        // draws this and nothing else, so a bird too far away to have a resolvable wing can be
        // given a still one without touching the bird.
        stroke: 0,
        gain: 0,
        // Where this bird starts inside its own cycle: gliding, on a clock of its own.
        boutLeft: 0,
        restLeft: REST * stagger(i, 3),
        bout: BOUT * (0.7 + 0.6 * stagger(i, 1)),
        gap: REST * (0.7 + 0.6 * stagger(i, 2)),
        mode: 'search',
        // Where this bird has lately been in lifting air, and how strongly it remembers it. Memory,
        // not a sensor reading: a bird goes back to where it fed, and the flock's memory is the map.
        mx: x, mz: z, ms: 0,
        w: 0,
        dry: 0,
        // Bodies within `KNOT` of this one, and the sum of their positions, all filled by the one
        // symmetric pass in `step` so that `crowded` and `mass` are free to ask. See `mass`.
        crowd: 0, kx: 0, kz: 0, kalt: 0,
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
    for (const o of this.air) {
      o.crowd = 0; o.kx = 0; o.kz = 0; o.kalt = 0;
    }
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
          a.kx += b.x; a.kz += b.z; a.kalt += b.alt;
          b.kx += a.x; b.kz += a.z; b.kalt += a.alt;
        }
      }
    }
    this.climbers = this.air.filter((o) => o.climb > 0.2);
    for (const b of this.birds) {
      const ground = heightAt(this.map, b.x, b.z);
      if (b.grounded) {
        // Take off when a neighbour in sight is climbing. The flock's discovery is the colony's
        // discovery, which is the same information the player has while watching them.
        if (this.lead(b, 2600) !== null) {
          b.grounded = false;
          b.mode = 'search';
          // At least four metres clear, and never a jump: a bird that settled just inside `FLOOR`
          // leaves from where it is rather than being lifted or dropped to the take-off height.
          b.alt = Math.max(b.alt, ground + 4);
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
        // Nothing remembered and nothing found: try a new direction. The intention, and the wing
        // decides when -- see the turn limit below, which is what this used to jump straight through.
        b.aim = wrapAngle(b.aim + 0.5 + this.rng() * 1.2);
      }
      const soaring = b.mode === 'soar';
      const v = soaring ? CIRCLE : CRUISE;

      // The track this bird wants over the ground, then the heading that makes good on it.
      let track = soaring ? this.holdStation(b) : [Math.cos(b.aim), Math.sin(b.aim)];
      if (!soaring) {
        const lead = this.lead(b);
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
      // An animal turns; it is not turned. Three of the inputs above change identity from step to
      // step -- the neighbour worth joining is whichever knot is biggest this instant, the memory is
      // weighted by air the bird has only just flown through -- so aiming the heading straight at the
      // answer let a bird come about end for end inside one 60th of a second. Sampled over 20 s at
      // each minute from 2 to 10 of a mature afternoon, with this ceiling widened to nothing and
      // nothing else changed, between 52 and 129 of the 183-210 airborne birds did it at least once,
      // worst 180.0 degrees. What it costs is the picture and not the journey -- median ground made in
      // 20 s measures 137 m with the ceiling and 137 m without it. The silhouette is a hairline whose
      // width is whatever the angle between the wing and the sight line leaves, so an animal
      // alternating between a mark and nothing reads as noise, and a flock whose bank does not follow
      // the turn it is making is drawn going straight. Those are the two reports: "really odd
      // flicker", and "all birds never change position".
      //
      // The limit is the one a wing already imposes rather than a new dial: a coordinated turn at bank
      // `B` swings the nose at g tan(B) / v, and `BANK_MAX` is the most these birds hold. At cruise
      // that is 62 degrees a second, which a swift reaches without straining and no camera can read
      // as a snap; the circle is 101, and it asks for 36, so nothing about working a thermal changes.
      const nose = Math.atan2(gs * tz - d.z, gs * tx - d.x);
      const sweep = ((G * Math.tan(BANK_MAX)) / v) * dt;
      const err = wrapAngle(nose - b.heading);
      const flown = Math.max(-sweep, Math.min(sweep, err));
      b.heading = wrapAngle(b.heading + flown);

      // Pack in. A bird that arrives where several others are already turning takes a smaller circle,
      // which is what the crowd does to the flock's shape and what makes the knot on top of a column
      // legible from a kilometre away.
      const crowd = this.crowded(b);
      b.radius = approach(b.radius, crowd > 3 ? 9 + (b.dir + 1) * 6 : 11 + b.spread, crowd > 3 ? 0.25 : 0.06, dt);

      // The bank this track needs, so the silhouette agrees with the manoeuvre.
      // In the circle the bank is the one that holds the radius; in the transit it is the one the
      // turn actually flown needs, so a bird banking hard to get to a knot is drawn banking hard, and
      // straight air still leaves it at the shallow V a swift cruises in.
      const want = soaring
        ? Math.max(BANK_MIN, Math.min(BANK_MAX, Math.atan((v * v) / (G * b.radius))))
        : Math.max(0.10, Math.min(BANK_MAX, Math.atan((Math.abs(flown) / dt) * v / G)));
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
        b.aim = wrapAngle(b.aim + wrapAngle(home - b.aim) * Math.min(1, dt * HOMING));
      }
      // Which of the two a swift is doing -- stroke or glide -- is decided by the bird's own
      // vertical balance, and drawn as an envelope rather than a switch.
      //
      // The drawn beat is slower than the animal's: a common swift beats about eleven times a second
      // and the game draws sixty frames a second, which is six samples of a cycle and reads as noise.
      // `BEAT` is the rate the frame rate can carry, about thirteen frames to a stroke. What a pilot
      // takes from a bird is *still or beating*, and that survives the compromise; the count does not.
      //
      // The rate was half of the report, though -- `observed 2026-12-17`, "bird animation looks like
      // really odd flicker" -- and the other half is here. Every bird beat continuously, so the whole
      // sky shimmered at once and a bird sitting in lift beat exactly like one scrapping for height.
      // The air now decides whether a stroke is owed at all, and the animal decides the rhythm of the
      // ones that are. Circling birds are the still ones, as the file has always claimed.
      if (soaring || b.climb > CARRY) {
        b.boutLeft = 0;
      } else if (b.boutLeft > 0) {
        b.boutLeft -= dt;
      } else {
        b.restLeft -= dt;
        if (b.restLeft <= 0) {
          b.boutLeft = b.bout;
          b.restLeft = b.gap;
        }
      }
      // The branch above is what silences a circling bird, so the clock is the whole test.
      const beating = b.boutLeft > 0;
      b.gain = approach(b.gain, beating ? 1 : 0, GAIN_RATE, dt);
      b.phase += (beating ? BEAT : 0) * dt * Math.PI * 2;
      b.stroke = b.gain * (0.5 + 0.5 * Math.sin(b.phase)) * STROKE;

      // The clearance is a line a bird gives up at, not a height it is moved to.
      //
      // It used to be both. A climbing bird inside `FLOOR` was set to `ground + FLOOR` exactly,
      // which moved it fourteen metres in one frame; and because the ground is recomputed at the
      // bird's *new* position, a bird skimming fourteen metres above a ridge was launched by however
      // much hillside it had flown in front of -- a swift climbing at twenty-nine metres a second in
      // a model whose air peaks at 3.8. The air is what lifts these animals, so nothing here may lift
      // one: the floor can only ever land them. A climbing bird below the clearance now climbs out at
      // its own rate, which takes seconds rather than a frame.
      //
      // And the bird settles where it stands. The old snap down to `ground` was the other half of the
      // same teleport, and it bought nothing: `fill` skips the grounded, so nothing was drawn with it.
      if (b.alt <= ground + FLOOR && (b.climb <= 0 || b.alt <= ground)) b.grounded = true;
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
   *
   * With a knot overhead, the centre moves to where the *knot* is, blended `JOIN` of the way from
   * this bird's own memory. Without that the birds in one column circle their own remembered spots --
   * which differ by as much as the birds do -- and the knot is a loose scatter around a hundred metres
   * of remembered air. A swift arriving at a flock that is already working a column joins the flock,
   * and the memory stays in the blend so the knot keeps its hold on the lift rather than chasing its
   * own middle out of the sky.
   */
  /** @param {Bird} b @returns {number[]} the wanted track over the ground, unit length */
  holdStation(b) {
    const mass = b.crowd >= JOIN_MIN ? this.mass(b) : null;
    const dx = (mass === null ? b.mx : b.mx + (mass.x - b.mx) * JOIN) - b.x;
    const dz = (mass === null ? b.mz : b.mz + (mass.z - b.mz) * JOIN) - b.z;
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
   * The mass of birds around one of them: how many, and where that mass sits.
   *
   * `crowded` answers how many; this answers where, because the interface needs a place to point at
   * and the honest place is the middle of the knot rather than wherever one sampled bird happens to
   * be at the instant. Read off the same symmetric pass that fills `crowd`, plus the bird itself, so
   * the two are the same knot by construction and asking costs nothing. Before the first step the
   * only bird in it is the one asked about, which is the honest answer for a flock that has never
   * been asked where anybody is.
   */
  /** @param {Bird} b @returns {{n: number, x: number, z: number, alt: number}} */
  mass(b) {
    const n = b.crowd + 1;
    return { n, x: (b.x + b.kx) / n, z: (b.z + b.kz) / n, alt: (b.alt + b.kalt) / n };
  }

  /**
   * The neighbour to fly to -- the biggest knot in sight, not the nearest bird that happens to be
   * climbing. Reads this step's climbers.
   *
   * Local enhancement, an animal joining a feeding flock rather than a conspecific, is what a flock
   * is for, and it was the term this file was missing: choosing the nearest climber spread 117
   * soaring birds over about ten columns, so the busiest pocket in a mature afternoon held 12 birds
   * within 120 m and 4 within 60 -- a dusting of marks, which is what the camera kept photographing
   * under a caption calling it a knot. A knot is only an instrument if it is a mass.
   *
   * A knot's pull falls off over `LEAD_FAR`, so a bird still works the column next door rather than
   * walking 2.5 km to the valley's biggest one: the whole flock arriving at one column would turn the
   * map of the lift into a single arrow.
   */
  /** @param {Bird} b @param {number} [reach] @returns {Bird|null} */
  lead(b, reach = 2600) {
    let best = null;
    let bestScore = 0;
    for (const o of this.climbers) {
      if (o === b) continue;
      const d = Math.hypot(o.x - b.x, o.z - b.z);
      if (d >= reach) continue;
      const score = (1 + o.crowd) / (1 + d / LEAD_FAR);
      if (score > bestScore) { bestScore = score; best = o; }
    }
    return best;
  }

  /** How much room `fill` needs, in vertices, for the whole flock including any on the ground. */
  get vertices() {
    return this.birds.length * VERTS_PER_BIRD;
  }

  /** The same room in floats, which is what a buffer is measured in. */
  get floats() {
    return this.vertices * BIRD_FLOATS;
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
   * Five floats per vertex: position, a shade that separates the body from the wing -- light coming
   * through a wing held above a bird is why a flock seen from below is patchy -- and the ink.
   *
   * `px1` is how many pixels a metre spans one metre from the eye, and `floorPx` is the least a metre
   * of bird is allowed to span on the screen. Both exist for the same reason as the oversized
   * silhouette: at the true size a flock over a thermal two and a half kilometres away is a fraction of
   * a pixel, and
   * a cue you cannot see is not a cue. The floor is applied only where the geometry would otherwise
   * fall under it, so a bird overhead is the size of a bird and one at the edge of sight is the size
   * of a mark. It is a decision about the eye, not about the animal, and the README says so.
   *
   * The ink is what the floor now costs. Holding the footprint open does not make the animal bigger:
   * it magnifies the silhouette by `s` on a side, so the dark the bird really reflects is spread over
   * s squared times as many pixels, and an honest mark keeps the dark rather than the size --
   *
   *     ink = min(1, px1 / (floorPx * range)) ** 2
   *
   * which is 1 out to px1 / floorPx, exactly where `render.js` says the projected span stops shrinking
   * (664 m at a 900 px frame and the shipped field of view), and falls as the square of the range past
   * it: 0.44 at a kilometre, 0.11 at two, 0.03 at four. Before this the mark kept its full ink all the
   * way, which is what laid grit over every field in a wide frame -- and, because a sub-pixel mark is
   * rasterized by where it lands, what made a distant flock appear to flicker rather than fly.
   * `tests/birds.test.mjs` holds both ends of the curve.
   */
  /**
   * @param {Float32Array} out @param {Vec3} eye @param {number} px1 @param {number} floorPx
   * @returns {number}
   */
  fill(out, eye, px1, floorPx) {
    if (out.length < this.floats) {
      throw new RangeError(`the flock needs ${this.vertices} vertices and was given a buffer for ${out.length / BIRD_FLOATS}`);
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
        out[n++] = ink;
      };
      // 3 m across: see the note at the top of this file. The tips rise about the root line and the
      // outer panel moves further than the root, which is what a wing does.
      //
      // The stroke is a half wave above the held V rather than a swing through it. At the old full
      // swing the tip passed through the root line twice a beat, and the silhouette is a hairline
      // exactly there -- so a beating bird spent part of every beat blinking out of the sky, which is
      // the other half of the flicker. Held at `DIHEDRAL` at its lowest, the mark never vanishes; at
      // `STROKE` at its highest it reads as a wing lifted. See the beat note in `step`.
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
      // The share of the held-open footprint this bird's own span really covers. See the law above.
      const cover = Math.min(1, px1 / (floorPx * far));
      const ink = cover * cover;
      // The stroke belongs to a wing, and a mark whose own span does not fill the footprint it is
      // drawn into has no wing the eye can resolve. So the tip excursion is scaled by the same
      // `cover` as the ink: a distant bird holds a steady V and a near one beats. Left unscaled, a
      // two-pixel mark changes its whole silhouette between frames, and a speck that pulses reads as
      // dirt on the canopy rather than as an animal -- the same mistake as the ink, one axis later.
      const flap = b.stroke * cover;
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
    return n / BIRD_FLOATS;
  }
}
