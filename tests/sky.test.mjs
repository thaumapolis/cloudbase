/*
 * A cloud is the visible top of a column of rising air -- which is the whole premise of the game,
 * so it is asserted rather than drawn.
 *
 * Measured on the same seed the game plays (`20261211`) and stepped at the model's own rate: every
 * base sits at the one condensation level, every cloud that is still being fed has a column under
 * it and leans downwind of where its air left the ground by about two kilometres, which is the
 * sentence the opening card teaches. Ridge lift is the terrain gradient dotted into the wind, so the
 * windward flank climbs and the lee sinks with everything else.
 *
 * The day is stepped to the top of the afternoon rather than a minute in, because the other half of the premise is a
 * thing that happens *later*: a cloud whose patch stops letting go is not over that patch for long.
 * It sinks toward the condensation level, hangs there pale, and drives away downwind while the next
 * pulse from the same ground starts a fresh one. That queue is a cumulus street, and it is the only
 * reason a pilot expects the lift at the near end of a line of cloud -- so it gets asserted too.
 */
import assert from 'node:assert/strict';
import { FIELD, generateHeightmap, heightAt } from '../src/terrain.js';
import { AFTERNOON_SECONDS, LCL, PEAK_HOUR, START_HOUR, SUNSET_HOUR, Sky, SUBSIDENCE, heatAt, hourAt, sunAt } from '../src/sky.js';

const DAY_SEED = 20261211;
const height = generateHeightmap(DAY_SEED);
const sky = new Sky(DAY_SEED, height, sunAt(START_HOUR));
sky.mature();
// To the top of the afternoon, which is where every band here was calibrated. The second is
// derived rather than typed: `mature()` seeds a day and the first steps settle which patches are
// actually letting go, so the sky has to be run before it is asked about, and the sample has to sit
// on the peak whatever length the afternoon is. The end of the day is asserted below on its own terms.
const PEAK_SECONDS = ((PEAK_HOUR - START_HOUR) / (SUNSET_HOUR - START_HOUR)) * AFTERNOON_SECONDS;
for (let i = 0; i < Math.round(PEAK_SECONDS * 60); i += 1) sky.step(1 / 60);

const fed = sky.clouds.filter((c) => c.feed > 0);
const fading = sky.clouds.filter((c) => c.feed === 0);
assert.ok(fed.length >= 6, `${fed.length} clouds are being fed at the top of the afternoon: the sky is empty`);
for (const c of fed) {
  assert.equal(Math.round(c.base), LCL,
    `a cloud base at ${c.base.toFixed(0)} m while the condensation level is ${LCL}`);
  const source = sky.sources.find((s) => s.seed === c.seed);
  assert.ok(source !== undefined, `cloud ${c.seed} has no column feeding it`);
  const axis = source.axis(LCL);
  const gap = Math.hypot(c.x - axis.x, c.z - axis.z);
  assert.ok(gap < 400,
    `the cloud is ${gap.toFixed(0)} m from the top of its own sheared column`);
  // A cumulus, not a lens.  This is the ratio that was wrong for a whole version of the renderer:
  // width came from the climb rate and height from the column, and they had no reason to agree, so
  // the sky filled with two kilometre sheets 200 m thick that no pilot would look at twice.
  const depth = c.top - c.base;
  const aspect = (2 * c.r) / Math.max(depth, 1);
  assert.ok(aspect < 3.0,
    `a fed cloud ${depth.toFixed(0)} m deep and ${(2 * c.r).toFixed(0)} m across is a lens (${aspect.toFixed(1)}), not a cumulus`);
}

// And the day is actually giving something: a sky of shallow puffs would satisfy every assertion
// above and still be a sky nobody would fly a cross-country task in.
const deep = fed.filter((c) => c.top - c.base > 400);
assert.ok(deep.length >= 3, `only ${deep.length} clouds are over 400 m deep at the top of the afternoon`);

const wind = sky.wind(LCL);
const drift = fed.map((c) => {
  const source = sky.sources.find((s) => s.seed === c.seed);
  const dx = c.x - source.x;
  const dz = c.z - source.z;
  return { d: Math.hypot(dx, dz), downwind: dx * wind.x + dz * wind.z };
});
for (const g of drift) {
  assert.ok(g.downwind > 0, 'a cloud is on the wrong side of the lift that built it');
  assert.ok(g.d > 1200 && g.d < 2800,
    `the cloud leans ${g.d.toFixed(0)} m downwind of its source; the card says nearly two kilometres`);
}

// A cloud is one pulse's, so a sky that never loses one is not this sky: the patch stops, the
// cloud blows downwind and thins, and the next pulse starts its own. The fading ones have to be
// visibly lesser than anything still being fed -- that difference, not the mere presence of a
// cloud, is what tells a pilot not to commit twenty minutes of height to it.
assert.ok(fading.length > 0, 'at the top of the afternoon, nothing has ever been cut off: the sky never changes');

// A cut-off cloud does not deflate where it was born.  The air under it has stopped rising, so the
// floor evaporates first: the base climbs away from the condensation level while the crown is left
// at its height.  This is the contract the plate artifact broke -- parked on the level and spread to
// ten times its depth, a remnant hung under the living cloud next to it like a lid.  Measured over
// the sample above, the median cloud under 0.35 opacity was 15.6 across to 1 deep before
// this was true and 2.7 after; the worst over 0.35 opacity went 9.8 to 3.4.
for (const c of fading) {
  assert.ok(c.base >= LCL,
    `a remnant's base has sunk to ${c.base.toFixed(0)} m, under the condensation level at ${LCL}`);
  const aspect = (2 * c.r) / Math.max(c.top - c.base, 1);
  if (c.opacity > 0.35) {
    assert.ok(aspect < 4.5,
      `a cloud still ${c.opacity.toFixed(2)} opaque is ${(2 * c.r).toFixed(0)} m across and `
      + `${(c.top - c.base).toFixed(0)} m deep -- that is a plate, not a dissipating cumulus`);
  }
}
const lifted = fading.filter((c) => c.base > LCL + 5);
assert.ok(lifted.length >= 3,
  `${lifted.length} of ${fading.length} remnants have left the level they were born on; the sky `
  + 'parks its dead clouds on the live ones again');
// Not a brightness ranking -- a cloud cut off a second ago is still bright, and it should be, or
// the sky would flicker.  What has to be true is the direction: every cloud its patch has let go is
// on its way out, so a pilot watching it is watching something that will not be there in a minute.
const before = new Map(fading.map((c) => [c, c.opacity]));
for (let i = 0; i < 60; i += 1) sky.step(1 / 60);
for (const [c, was] of before) {
  assert.ok(c.opacity < was,
    `a cloud its patch has let go is getting brighter (${was.toFixed(2)} to ${c.opacity.toFixed(2)})`);
}

// There has to be both up and down, or the game is a slideshow of one number.
let maxW = -Infinity;
let minW = Infinity;
for (let x = -12000; x <= 12000; x += 900) {
  for (let z = -12000; z <= 12000; z += 900) {
    const w = sky.updraft(x, LCL - 250, z);
    if (w > maxW) maxW = w;
    if (w < minW) minW = w;
  }
}
assert.ok(maxW > 1.5, `the strongest core at cloudbase minus 250 m is ${maxW.toFixed(2)} m/s`);
assert.ok(Math.abs(minW - SUBSIDENCE) < 0.01,
  `the sinking air between the columns is ${minW.toFixed(2)} m/s against a subsidence of ${SUBSIDENCE}`);

const core = sky.bestCore(LCL - 250);
assert.ok(core.w > 1 && core.cloud !== null, 'the best core has no cloud over it');

// Ridge lift: the ground rising into the wind, against the ground falling away downwind of it.
const low = sky.wind(300);
const windward = [];
const lee = [];
for (let x = -12000; x <= 12000; x += 400) {
  for (let z = -12000; z <= 12000; z += 400) {
    const g = heightAt(height, x, z);
    if (g < 120) continue;
    const slopeInto = (heightAt(height, x + 150, z) - heightAt(height, x - 150, z)) * low.x
      + (heightAt(height, x, z + 150) - heightAt(height, x, z - 150)) * low.z;
    const w = sky.updraft(x, g + 120, z);
    if (slopeInto > 30) windward.push(w);
    else if (slopeInto < -30) lee.push(w);
  }
}
const mean = (a) => a.reduce((p, q) => p + q, 0) / a.length;
assert.ok(windward.length > 100 && lee.length > 100, 'the sampling found no ridge to measure');
assert.ok(mean(windward) > 0,
  `the windward flank sinks at ${mean(windward).toFixed(2)} m/s: no ridge lift`);
assert.ok(mean(lee) < mean(windward) - 0.1,
  `the lee (${mean(lee).toFixed(2)} m/s) is not quieter than the windward face`
  + ` (${mean(windward).toFixed(2)} m/s)`);

// --- the afternoon: it is working, it peaks, and it dies --------------------------------------
{
  const day = new Sky(DAY_SEED, height, sunAt(START_HOUR));
  day.mature();
  const snap = () => {
    const live = day.clouds.filter((c) => c.feed > 0);
    let best = 0;
    for (const s of day.sources) best = Math.max(best, s.wAt(LCL));
    return { fed: live.length, tall: live.filter((c) => c.top - c.base > 500).length, best };
  };
  const at = (seconds) => {
    while (day.time < seconds - 1e-6) day.step(1);
    return snap();
  };
  // The arc, not a constant. The game's whole claim is that the sky you launch into is not the sky
  // you land in, and that claim is either arithmetic or it is scenery.
  //
  // Where it peaks, and who says so. `PEAK_HOUR` is an output of the ground's heat store rather
  // than an hour typed into a curve, and the store is calibrated on a pilot: a summer day in
  // England is best a little before three, and a ground that holds four hours of sun gets there
  // without being told. Turn `STORE_TAU` and this reports the hour the model now means, instead of
  // letting the best flying of the day move in silence.
  assert.ok(PEAK_HOUR > 14.7 && PEAK_HOUR < 15.2,
    `the store peaks at ${PEAK_HOUR.toFixed(2)}, outside the 14:42-15:12 the afternoon is set for`);
  // The launch sits at the top of the afternoon. The drawn ramps put it at 0.94 of their own peak
  // and the store puts it at 0.99; what that buys is an opening sky with a second half to it, not
  // a day that starts spending itself on the first leg.
  assert.ok(heatAt(START_HOUR) > 0.95 * heatAt(PEAK_HOUR),
    `the launch is at heat ${heatAt(START_HOUR).toFixed(2)} against a peak of `
    + `${heatAt(PEAK_HOUR).toFixed(2)}: the day opens spent`);
  // What the launch has to be: a working sky, not a promise of one. Measured here -- 22 clouds being
  // fed, 7 of them deeper than 500 m, the best of them 2.7 m/s at cloudbase -- and the reason the
  // afternoon opens where it does. Two hours earlier, the same model holds two clouds, no tall one
  // among them, and nothing for a player to fly to; that version of this assertion is why the launch
  // hour moved rather than why the band moved.
  const launch = snap();
  assert.ok(launch.fed >= 12, `the launch has ${launch.fed} clouds being fed: the opening sky is empty`);
  assert.ok(launch.tall >= 5, `the launch has ${launch.tall} clouds deeper than 500 m: nothing worth committing to`);
  assert.ok(launch.best > 2.4, `the best core at the launch is ${launch.best.toFixed(2)} m/s: no day in it`);
  // Three-fifths through, the sky is still most itself. This is where the afternoon used to fail
  // without anyone having looked at it: the drawn ramps were down to eleven fed clouds by 17:00
  // and to none by 17:30, so the last third of every flight was flown in clear air with weak,
  // unmarked lift. A ground that stored the sun is still working at that minute -- eighteen
  // columns at the damp layer, the best of them 2.5 m/s -- and gives it up at the end instead of
  // leaking it away through the flying hours.
  const mid = at(AFTERNOON_SECONDS * 0.62);
  assert.ok(mid.fed > launch.fed * 0.6,
    `${mid.fed} clouds are still being fed at 17:11, against ${launch.fed} at the launch: the`
    + ' afternoon is spending itself while the player is still in it');
  assert.ok(mid.best > 2.0,
    `the best core at 17:11 is ${mid.best.toFixed(2)} m/s at cloudbase: nothing left to climb in`);
  // The tall clouds go first, and they go at the end rather than the middle. This is the sentence
  // the ending card tells the pilot who runs the day out -- the towering cumuli are the ones still
  // being fed, and a fed column is the first thing a falling afternoon stops -- so it is the shape
  // of the day rather than its strength that is checked. The sky is still being fed there, which
  // is the other half: the day goes, it does not switch off.
  at(PEAK_SECONDS);
  const falling = at(AFTERNOON_SECONDS * 0.85);
  assert.ok(falling.tall < launch.tall / 2,
    `${falling.tall} clouds are still deeper than 500 m at 18:19, when the launch had `
    + `${launch.tall}: the afternoon is not dying, it is just dimming`);
  assert.ok(falling.fed > 0, 'nothing at all is being fed at 18:19: the day cut out rather than went');
  // And then it is over. Not "thinner" -- over, in the same way it is over for a pilot who is still
  // airborne when the ground stops paying for thermals. The store is not at zero at sunset, because
  // four hours of heat does not spend itself in an hour of night fall; it is below the floor a
  // patch of ground needs to let go of anything at all, which is what the two assertions after it
  // are actually about.
  const late = at(AFTERNOON_SECONDS * 0.95);
  assert.equal(late.fed, 0, 'the sky is still being fed at 18:40, which is the one thing the light is supposed to stop');
  const end = at(AFTERNOON_SECONDS);
  assert.ok(day.heat < 0.15, `the afternoon ends at heat ${day.heat.toFixed(2)}: the store still has a day in it`);
  assert.ok(day.sources.every((s) => !s.on(day.time)),
    'a patch of ground is still letting go of thermals at sunset');
  assert.equal(end.fed, 0,
    'the sky is still being fed at sunset, which is the one thing the light is supposed to stop');
  // The sun the convection is driven by and the sun the sky is drawn with are one number: the same
  // hour, and a sun that visibly goes down.
  assert.ok(sunAt(hourAt(0))[1] > sunAt(SUNSET_HOUR)[1] + 0.5,
    'the sun does not set across the afternoon');
  assert.ok(Math.abs(Math.hypot(...sunAt(hourAt(0))) - 1) < 1e-12, 'sunAt does not return a unit vector');
}

// --- the approach: the variometer has to say more the nearer you get -------------------------
// A column is a shaft about 1.2 km across at 1 m/s, which is the right shape and the wrong
// *information*: a gaussian that steep falls below a readable 0.05 m/s about 1.8 km from the axis,
// so a pilot 10 km out and a pilot 2 km out read exactly the same number, and there is nothing to
// steer on.  The air a column lifts arrives from somewhere, and it arrives from a circle several
// times wider than the core -- see the inflow shell in `Source.at` -- so the field is graded.
// Measured as the median offset from a line the sky was not asked about -- twelve kilometres of
// open ground north-west of the field, crossing whatever is there -- to air that reaches the
// threshold at any height between 700 m and the condensation level. It has to be a line nobody
// chose: the task is set on the heat sites, so measuring the gradient along a task would prove
// nothing about the air between them:
//
//   without the shell   with it      (the old table, measured down one corridor)
//   1.8 km to +0.05     0.8 km      (a hint, the way a real approach is)
//   2.0 km to +0.3      1.5 km
//   2.3 km to +1.0      2.3 km      (the core is untouched -- this is not a nerf)
//
// What the eight spokes measure now, at the median and at the third quartile of their sample
// points: +0.05 m/s is 0.25 km away (2.25 km at p75), +0.3 is 1.0 (3.0), +1.0 is 1.5 (3.5).
// Three things moved when the sun began to move: the ground is surveyed against the launch hour
// rather than a frozen quarter past four, the tuned gain came out of `insolation` because it made
// every sunny patch tie at 1.0 and let scan order pick the heat sites, and the afternoon now ends.
// Two of the four numbers above are better than the corridor ever was; the reachability of a core
// is the one that got closer too.
//
// Eight spokes rather than one, because what is being claimed is "out of this valley, in any
// direction, the instrument has something to steer to". One corridor measures that corridor: the
// heat sites are chosen by where the morning sun found the ground, so a single line can land in a
// gap that no pilot would ever plan into, and a bar set against it is a bar set against a lottery.
// The pooled median is the claim; the worst spoke is still named, so a genuinely dead compass
// bearing cannot hide in an average.
const COURSE_LENGTH = 9000;
const courses = [0, 1, 2, 3, 4, 5, 6, 7].map((a) => {
  const th = (a * Math.PI) / 4;
  return [{ x: FIELD.x, z: FIELD.z },
    { x: FIELD.x + Math.cos(th) * COURSE_LENGTH, z: FIELD.z + Math.sin(th) * COURSE_LENGTH }];
});
// Sorted across the spokes, not within each of them: `spokeOffsets` sorts what one spoke found, and
// the concatenation of eight sorted runs is not a sorted pool. Without this the p50 below is the
// 40th sample of spoke 4 or 5 rather than the median of the field, which is what the comment above
// claims and what the paired comparison at the end needs. Measured on the same sky both ways:
// 0.75/1.75/2.25 km pooled against 3.75/3.75/5.00 km read out of the unsorted concatenation.
const offsets = (threshold) => courses.flatMap((c) => spokeOffsets(c, threshold)).sort((x, y) => x - y);
/** The same measurement down one spoke, for the report rather than the bar. */
/** @param {{x: number, z: number}[]} course @param {number} threshold @returns {number[]} */
function spokeOffsets(course, threshold) {
  const found = [];
  const a = course[0], b = course[1];
  const n = Math.round(Math.hypot(b.x - a.x, b.z - a.z) / 1000);
  for (let k = 0; k <= n; k += 1) {
    const px = a.x + (b.x - a.x) * k / n, pz = a.z + (b.z - a.z) * k / n;
    let reached = null;
    for (let d = 0; d <= 15000 && reached === null; d += 250) {
      for (let ang = 0; ang < 12 && reached === null; ang += 1) {
        for (const y of [700, 950, 1200]) {
          if (sky.updraft(px + d * Math.cos((ang * Math.PI) / 6), y,
            pz + d * Math.sin((ang * Math.PI) / 6)) >= threshold) {
            reached = d;
            break;
          }
        }
      }
    }
    found.push(reached === null ? Infinity : reached);
  }
  return found.sort((x, y) => x - y);
}
const median = (a) => a[a.length >> 1];
const hint = offsets(0.05), working = offsets(0.3), strong = offsets(1.0);
const quartile = (a, q) => a[Math.floor(q * (a.length - 1))];
// The bar sits between two measurements of this same statistic, both taken today: 0.75-1.00 km on
// the afternoon as it is, and 1.50 km with the inflow shell switched off (`FRINGE = 0`, which is
// the failure this assertion exists to catch). The search steps in 250 m bins and the pulse phases
// move the pooled median by a bin, so a bar at the shipped value would fail on a good day; 1.25 km
// leaves room on both sides and still fails the shell going away.
assert.ok(median(hint) < 1250,
  `the first lift a variometer can see is a median of ${(median(hint) / 1000).toFixed(2)} km off the course:`
  + ' the instrument gives a pilot nothing to steer between one cloud and the next');
// The worst of the eight spokes, so a dead bearing is reported rather than averaged away.
const worstSpoke = Math.max(...courses.map((c) => median(spokeOffsets(c, 0.05))));
assert.ok(worstSpoke < 4000,
  `a spoke out of the field is ${(worstSpoke / 1000).toFixed(1)} km from even a hint of lift:`
  + ' the variometer has nothing to offer on that bearing');
// The gradient, at both the middle and the third quartile: a step would show the same distance to
// a hint and to a core, and then the instrument would say the same thing at ten kilometres as at
// two, which is the failure the inflow shell exists to prevent.
for (const q of [0.5, 0.75]) {
  const h = quartile(hint, q), w = quartile(working, q), c = quartile(strong, q);
  assert.ok(h < w && w < c,
    `the field is a step, not a gradient: ${(h / 1000).toFixed(2)} / ${(w / 1000).toFixed(2)} / `
    + `${(c / 1000).toFixed(2)} km to +0.05 / +0.3 / +1.0 m/s at p${q * 100}`);
}
// And paired, which is the claim without the pooling: at this many of the same places, the three
// thresholds are strictly further apart in that order.
let graded = 0;
for (let i = 0; i < hint.length; i += 1) if (hint[i] < working[i] && working[i] < strong[i]) graded += 1;
assert.ok(graded > hint.length * 0.5,
  `only ${graded} of ${hint.length} sample points sit in a field that gets stronger as you fly to it`);

// --- what flying INTO one of them does to your sight -------------------------------------------
// A cloud is not only a place where lift is; it is a place where the horizon stops existing, and
// the renderer whiten the whole frame by this number. Three things had to be measured rather than
// looked at, because each has a failure that is invisible in a still frame.
const tallest = [...fed].sort((a, b) => b.opacity * (b.top - b.base) - a.opacity * (a.top - a.base))[0];
const mid = (tallest.base + tallest.top) / 2;
const blindCentre = sky.blindness(tallest.x, mid, tallest.z);
assert.ok(blindCentre >= 0.95,
  `the heart of the biggest cloud in the sky (${tallest.opacity.toFixed(2)} dense, `
  + `${(tallest.top - tallest.base).toFixed(0)} m deep) is only ${blindCentre.toFixed(2)} blind`);
// Outside the drawn edge there is nothing to see through, so the whiteness must not have started.
// Half a radius beyond the cloud is beyond the silhouette of a pile whose widest point is 1.0 r.
const outside = sky.blindness(tallest.x + tallest.r * 1.5, mid, tallest.z);
assert.equal(outside, 0, `${outside.toFixed(2)} blind 1.5 radii outside a cloud`);
// A ramp, not a step: the frame has to whiten over tens of metres, and a binary envelope would
// cut from blue to grey in one tenth of a second at 40 m/s.
const ramp = [];
for (let f = 1.4; f >= 0; f -= 0.05) ramp.push(sky.blindness(tallest.x + tallest.r * f, mid, tallest.z));
for (let i = 1; i < ramp.length; i += 1) {
  assert.ok(ramp[i] >= ramp[i - 1] - 1e-9,
    `the entry ramp goes backwards at ${(1.4 - i * 0.05).toFixed(2)} radii: ${ramp[i - 1].toFixed(2)} to ${ramp[i].toFixed(2)}`);
}
const first = ramp.findIndex((b) => b > 0);
assert.ok(first > 0, 'the whiteness starts at the silhouette with nothing in front of it');
assert.ok(ramp[first] < 0.4, `it starts at ${ramp[first].toFixed(2)}, which is a step, not a ramp`);
assert.ok(ramp[ramp.length - 4] > 0.9,
  `the ramp has not reached whiteness by the centre: ${ramp[ramp.length - 4].toFixed(2)}`);
// Underneath, you are in the clear: the floor of a cumulus is where the lift is, and a pilot spends
// the game looking up at it from 400 m below with the whole landscape still in view.
assert.equal(sky.blindness(tallest.x, tallest.base - 400, tallest.z), 0,
  'the air 400 m under a cloud base is blind: the game would white out under the lift itself');
// And the frame the game opens with is clear air over the airfield, whatever the day's clouds do.
assert.ok(sky.blindness(FIELD.x, 900, FIELD.z) < 0.05,
  'the opening frame is partly whitened -- the first picture of the game is a cloud interior');

// Which bases, and where they are: the fed ones are on the level by the assertion above, and the
// cut-off ones are off it by the one below it -- printing "all at 1250" would have been a lie by
// the time this line ran twice.
const live = sky.clouds.filter((c) => c.feed > 0);
const gone = sky.clouds.filter((c) => c.feed === 0);
console.log(`sky: ${sky.clouds.length} clouds -- ${live.length} bases on the ${LCL} m level, `
  + `${gone.length} cut off and a mean of `
  + `${gone.length === 0 ? 0 : mean(gone.map((c) => c.base - LCL)).toFixed(0)} m above it, leaning `
  + `${Math.round(mean(drift.map((g) => g.d)))} m downwind; ridge +${mean(windward).toFixed(2)}`
  + ` m/s against ${SUBSIDENCE} in the lee; +0.05/+0.3/+1.0 m/s a median of `
  + `${(median(hint) / 1000).toFixed(1)}/${(median(working) / 1000).toFixed(1)}/${(median(strong) / 1000).toFixed(1)} km off a line across open ground`);
const full = ramp.findIndex((b) => b > 0.9);
console.log(`sky: a cumulus interior blinds to ${blindCentre.toFixed(2)}; walking in from clear air `
  + `the whiteness starts and is total within ${((full - first) * 0.05 * tallest.r).toFixed(0)} m; `
  + 'the airfield opens clear');
