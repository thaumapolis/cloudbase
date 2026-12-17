/*
 * What the light is worth at the end of the afternoon, measured and painted.
 *
 *   nix develop --command node tools/daylight.mjs [--day 1] [--fly 12] [--every 300]
 *
 * Two claims in this project have been argued from numbers no command could reproduce: that a sunlit
 * cumulus separates from the air beside it by 0.222 at the launch hour and by 0.035 at 17:49, and
 * that the ground loses about a tenth of its level over the same span. Both were measured on one page
 * where *only the clock moved* -- same camera, same aircraft, same piles -- because comparing a golden
 * taken airborne against a card taken on the ground measures the viewpoint, not the hour. This is that
 * measurement, kept, so the next change to the light can be priced rather than admired.
 *
 * The clock is teleported rather than flown, and that is deliberate: flying to 17:30 reaches a sky with
 * no cloud in it at all (`tools/day.mjs` counts zero from 1650 s), which is a fact about the convection
 * and would hide the fact about the light being asked for. Teleporting holds the piles fixed and moves
 * only the sun, so `crown - sky` below is the shading's response to phase and to a longer path through
 * the air and nothing else. The cloud count is printed on every row so that claim can be checked from
 * the table: it is flat, and the hour is not. The bare late sky is a separate question with its own
 * tool, and the flown frames answer it.
 *
 * Three numbers, all read off the painted frame:
 *
 *   crown - sky   the mean of the brightest two per cent of the sky band less its median. A cumulus
 *                 the eye can find is a step before it is a shape, and below roughly 0.10 the pile is a
 *                 lighter nothing in a lighter nothing however good its silhouette is.
 *   darkest       the same at the bottom of the band, which is where a shaded belly has to survive.
 *   ground        mean absolute difference of neighbouring samples below the horizon: the field-boundary
 *                 contrast a pilot reads the country by.
 *
 * The HUD is hidden before the first frame. A briefing card across the top of the sky is a bright
 * rectangle inside the very statistic that asks what bright things the sky holds.
 */
import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';
import { horizonStep } from './golden.mjs';
import { AFTERNOON_SECONDS, hourAt } from '../src/sky.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.tmp', 'daylight');

/** @param {string} name @param {string} dflt @returns {string} */
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return dflt;
  if (i + 1 >= process.argv.length) throw new Error(`--${name} needs a value`);
  return process.argv[i + 1];
};

const DAY = Number(arg('day', '1'));
const FLY = Number(arg('fly', '12'));
const EVERY = Number(arg('every', '200'));
const TIMES = [];
for (let s = 0; s <= AFTERNOON_SECONDS + 1e-9; s += EVERY) TIMES.push(s);

const pkg = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(process.env.PLAYWRIGHT_ENTRY).href : 'playwright');
const engine = pkg.chromium ?? pkg.default?.chromium;
const browser = await engine.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
await page.waitForFunction(() => window.cloudbase !== undefined, { timeout: 30000 });
await page.evaluate((day) => {
  const cb = window.cloudbase;
  cb.freeze();
  cb.launch(day);
  cb.dismiss();
  document.getElementById('hud').style.display = 'none';
}, DAY);
await page.evaluate((s) => window.cloudbase.step(s), FLY);

/**
 * The bands, read off the PNG in the same browser that painted it.
 *
 * `hzRow` comes from `tools/golden.mjs` so that this tool and the golden suite cannot disagree about
 * where the sky ends. Everything happens inside the page: a luminance function written here cannot be
 * handed back, because an `evaluate` result is JSON and a closure is not a value.
 */
const measure = (shot, hzRow) => page.evaluate(async ([data, row]) => {
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('could not decode a PNG'));
    i.src = `data:image/png;base64,${data}`;
  });
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const g2 = canvas.getContext('2d');
  g2.drawImage(img, 0, 0);
  const d = g2.getImageData(0, 0, img.width, img.height).data;
  const W = img.width;
  const H = img.height;
  const at = (x, y) => {
    const i = (y * W + x) * 4;
    return (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
  };
  const skyTop = Math.round(H * 0.04);
  const skyBottom = Math.max(skyTop + 8, row - 8);
  const sky = [];
  for (let y = skyTop; y < skyBottom; y += 2) {
    for (let x = 60; x < W - 60; x += 3) sky.push(at(x, y));
  }
  sky.sort((a, b) => a - b);
  const mean = (from, to) => sky.slice(from, to).reduce((s, v) => s + v, 0) / (to - from);
  const median = mean(Math.floor(sky.length * 0.5), Math.floor(sky.length * 0.5) + 1);
  const bright = mean(Math.floor(sky.length * 0.98), sky.length);
  const dark = mean(0, Math.floor(sky.length * 0.02));
  let gc = 0;
  let gm = 0;
  let n = 0;
  for (let y = row + 30; y < Math.round(H * 0.92); y += 2) {
    for (let x = 60; x < W - 62; x += 2) {
      gc += Math.abs(at(x, y) - at(x + 1, y));
      gm += at(x, y);
      n += 1;
    }
  }
  return { skyMedian: median, crown: bright - median, belly: dark - median,
    groundContrast: gc / n, groundMean: gm / n, skyRows: [skyTop, skyBottom] };
}, [shot.toString('base64'), hzRow]);

mkdirSync(OUT, { recursive: true });
console.log(`day ${DAY}, flown ${FLY} s, HUD hidden, sun teleported, piles held\n`);
console.log(' hour    sky    crown-sky   belly    ground c  ground   horizon  piles');
for (const seconds of TIMES) {
  const seen = await page.evaluate((t) => {
    const w = window.cloudbase.world;
    w.sky.time = t;
    w.sky.step(0);
    window.cloudbase.step(0, true);
    return { hour: w.sky.hour, time: w.sky.time,
      piles: w.sky.clouds.filter((c) => c.opacity > 0.15).length };
  }, seconds);
  if (Math.abs(seen.hour - hourAt(seconds)) > 1e-9) {
    errors.push(`teleporting the sky to ${seconds} s set hour ${seen.hour}, not the `
      + `hourAt(${seconds}) = ${hourAt(seconds)} the module says, so the clock moved something else`);
  }
  const shot = await page.screenshot({ type: 'png' });
  const hz = await horizonStep(page, shot);
  const m = await measure(shot, hz.row);
  writeFileSync(path.join(OUT, `${String(Math.round(seconds)).padStart(5, '0')}s.png`), shot);
  const hh = Math.floor(seen.hour);
  const mm = String(Math.round((seen.hour - hh) * 60)).padStart(2, '0');
  console.log(` ${hh}:${mm}   ${m.skyMedian.toFixed(3)}    ${m.crown.toFixed(3)}    `
    + `${m.belly.toFixed(3)}    ${m.groundContrast.toFixed(4)}   ${m.groundMean.toFixed(3)}    `
    + `${hz.step.toFixed(1).padStart(4)}    ${seen.piles}`);
}
await browser.close();
if (errors.length > 0) {
  for (const e of errors) console.error(e);
  process.exitCode = 1;
} else {
  console.log(`\n${TIMES.length} frames in ${OUT}`);
}
