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
 * The day is stepped for fifteen minutes rather than five because the other half of the premise is a
 * thing that happens *later*: a cloud whose patch stops letting go is not over that patch for long.
 * It sinks toward the condensation level, hangs there pale, and drives away downwind while the next
 * pulse from the same ground starts a fresh one. That queue is a cumulus street, and it is the only
 * reason a pilot expects the lift at the near end of a line of cloud -- so it gets asserted too.
 */
import assert from 'node:assert/strict';
import { FIELD, generateHeightmap, heightAt } from '../src/terrain.js';
import { LCL, Sky, SUBSIDENCE } from '../src/sky.js';
import { SUN } from '../src/render.js';

const DAY_SEED = 20261211;
const height = generateHeightmap(DAY_SEED);
const sky = new Sky(DAY_SEED, height, SUN);
sky.mature();
for (let i = 0; i < 900 * 60; i += 1) sky.step(1 / 60);

const fed = sky.clouds.filter((c) => c.feed > 0);
const fading = sky.clouds.filter((c) => c.feed === 0);
assert.ok(fed.length >= 6, `${fed.length} clouds are being fed after fifteen minutes: the sky is empty`);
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
assert.ok(deep.length >= 3, `only ${deep.length} clouds are over 400 m deep after fifteen minutes`);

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
assert.ok(fading.length > 0, 'fifteen minutes in, nothing has ever been cut off: the sky never changes');

// A cut-off cloud does not deflate where it was born.  The air under it has stopped rising, so the
// floor evaporates first: the base climbs away from the condensation level while the crown is left
// at its height.  This is the contract the plate artifact broke -- parked on the level and spread to
// ten times its depth, a remnant hung under the living cloud next to it like a lid.  Measured over
// the fifteen minutes above, the median cloud under 0.35 opacity was 15.6 across to 1 deep before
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
//   without the shell   with it
//   1.8 km to +0.05     0.8 km      (a hint, the way a real approach is)
//   2.0 km to +0.3      1.5 km
//   2.3 km to +1.0      2.3 km      (the core is untouched -- this is not a nerf)
const course = [{ x: FIELD.x, z: FIELD.z }, { x: FIELD.x - 9000, z: FIELD.z - 9000 }];
const offsets = (threshold) => {
  const found = [];
  for (let i = 0; i < course.length - 1; i += 1) {
    const a = course[i], b = course[i + 1];
    const n = Math.round(Math.hypot(b.x - a.x, b.z - a.z) / 1000);
    for (let k = 0; k <= n; k += 1) {
      const px = a.x + (b.x - a.x) * k / n, pz = a.z + (b.z - a.z) * k / n;
      let reached = null;
      for (let d = 0; d <= 15000 && reached === null; d += 250) {
        for (let ang = 0; ang < 12 && reached === null; ang += 1) {
          for (const y of [700, 950, 1200]) {
            if (sky.updraft(px + d * Math.cos((ang * Math.PI) / 6), y, pz + d * Math.sin((ang * Math.PI) / 6)) >= threshold) {
              reached = d;
              break;
            }
          }
        }
      }
      found.push(reached === null ? Infinity : reached);
    }
  }
  return found.sort((x, y) => x - y);
};
const median = (a) => a[a.length >> 1];
const hint = offsets(0.05), working = offsets(0.3), strong = offsets(1.0);
assert.ok(median(hint) < 1000,
  `the first lift a variometer can see is a median of ${(median(hint) / 1000).toFixed(1)} km off the course:`
  + ' the instrument gives a pilot nothing to steer between one cloud and the next');
assert.ok(median(hint) < median(working) && median(working) < median(strong),
  `the field is a step, not a gradient: ${(median(hint) / 1000).toFixed(1)} / ${(median(working) / 1000).toFixed(1)}`
  + ` / ${(median(strong) / 1000).toFixed(1)} km to +0.05 / +0.3 / +1.0 m/s`);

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
