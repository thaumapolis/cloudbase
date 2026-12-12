/*
 * A cloud is the visible top of a column of rising air -- which is the whole premise of the game,
 * so it is asserted rather than drawn.
 *
 * Measured on the same seed the game plays (`20261211`) and stepped at the model's own rate: every
 * base sits at the one condensation level, every cloud has a source under it, and the cloud leans
 * downwind of where its air left the ground by about two kilometres, which is the sentence the
 * opening card teaches. Ridge lift is the terrain gradient dotted into the wind, so the windward
 * flank climbs and the lee sinks with everything else.
 */
import assert from 'node:assert/strict';
import { generateHeightmap, heightAt } from '../src/terrain.js';
import { LCL, Sky, SUBSIDENCE } from '../src/sky.js';
import { SUN } from '../src/render.js';

const DAY_SEED = 20261211;
const height = generateHeightmap(DAY_SEED);
const sky = new Sky(DAY_SEED, height, SUN);
sky.mature();
for (let i = 0; i < 300 * 60; i += 1) sky.step(1 / 60);

assert.ok(sky.clouds.length >= 6, `${sky.clouds.length} clouds after five minutes: the sky is empty`);
for (const c of sky.clouds) {
  assert.equal(Math.round(c.base), LCL,
    `a cloud base at ${c.base.toFixed(0)} m while the condensation level is ${LCL}`);
  const source = sky.sources.find((s) => s.seed === c.seed);
  assert.ok(source !== undefined, `cloud ${c.seed} has no column feeding it`);
  const axis = source.axis(LCL);
  const gap = Math.hypot(c.x - axis.x, c.z - axis.z);
  assert.ok(gap < 400,
    `the cloud is ${gap.toFixed(0)} m from the top of its own sheared column`);
}

const wind = sky.wind(LCL);
const drift = sky.clouds.map((c) => {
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

console.log(`sky: ${sky.clouds.length} clouds, bases all at ${LCL} m, leaning `
  + `${Math.round(mean(drift.map((g) => g.d)))} m downwind; ridge +${mean(windward).toFixed(2)}`
  + ` m/s against ${SUBSIDENCE} in the lee`);
