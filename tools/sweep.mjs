/*
 * Does anything in the picture turn with the aircraft that ought to stay put?
 *
 * Two operator reports, three weeks of attempted fixes apart, described the same thing from
 * different ends: "horizontal-ish lines that are supposed to be a sky effect, but they turn with the
 * airplane", and then "when the plane tilts, the sky tilts with it". Neither was the camera --
 * `tools/framefit.mjs` can prove the frame level to six decimal places -- and a single photograph
 * cannot tell an honest horizon from a seam between two shaders that re-derive the sky separately,
 * because both are a line. What separates them is *turning*: a line the world owns sweeps as the
 * heading changes, and the horizon does not.
 *
 * So this flies one cruise, and photographs the same afternoon from headings all the way round,
 * saving every frame and measuring each one. Per column it finds the strongest luminance step in the
 * band the sky and the far ground live in, then fits those rows across the frame: `tilt` says how far
 * the line the eye is given leans, and `max` says how crisp it is. A horizon that is a *seam* shows a
 * high max whose tilt moves from heading to heading; a horizon that is haze shows a low max.
 *
 *   nix develop --command node tools/sweep.mjs                 # 6 headings, 1440x900
 *   nix develop --command node tools/sweep.mjs --headings 8 --box 390,844 --out .tmp/sweep
 *   nix develop --command node tools/sweep.mjs --axis bank --steps 7
 *
 * The frames are the answer; the numbers are the index into them.
 *
 * What turned the reports into a picture was neither of those numbers, and `--strips` is the tool
 * that was missing. It crops a band round the land's edge out of every frame and stretches it three
 * times vertically, which turns a few pixels of drift into something an eye cannot miss -- and what
 * it showed, at six headings from one frozen aircraft, was that the land ended in an *arc* while the
 * horizon plane stayed level. A dome is invisible to a lean, because its slope at the crown is
 * nothing, so `tilt` read a fraction of a degree throughout and the answer to the reports was "the
 * frame is level" for four reports running.
 *
 * `--axis bank` asks the other half of the question, and the half the second report was about: as the
 * ship rolls, does anything that belongs to the world ride up or down the picture with it? There the
 * day stops flying -- the roll is set on the ship and only the chase rig is advanced, with `settle` --
 * so heading, flight-path angle, height and place are identical in every frame and the bank is the
 * only thing that moved. `line_row` is then the number to read, and not `tilt`: the horizon is the
 * instrument the bank is read against, and `src/cam.js` promises the frame never rolls, so a horizon
 * that stays level and still slides down the frame as the ship rolls is exactly a sky that moves with
 * the aircraft. Measuring the lean alone cannot see that failure, and it is why the first answer to
 * both reports was "the frame is level" while the picture kept saying otherwise.
 */
import path from 'node:path';
import { MAX_BANK } from '../src/glider.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { landEdge } from './golden.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

const axis = arg('axis', 'heading');
if (axis !== 'heading' && axis !== 'bank') {
  console.error(`sweep: --axis wants heading or bank, got "${axis}"`);
  process.exit(2);
}
const flag = axis === 'bank' ? 'steps' : 'headings';
const count = Number(arg(flag, axis === 'bank' ? '7' : '6'));
if (!Number.isInteger(count) || count < 2 || count > 24) {
  console.error(`sweep: --${flag} wants 2..24, got "${arg(flag, '')}"`);
  process.exit(2);
}
const [width, height] = arg('box', '1440,900').split(',').map(Number);
if ([width, height].some((n) => !Number.isFinite(n) || n < 200)) {
  console.error(`sweep: --box wants width,height in CSS pixels, got "${arg('box', '1440,900')}"`);
  process.exit(2);
}
const cruise = Number(arg('seconds', 12));
const settle = Number(arg('settle', 3));
const outDir = path.resolve(ROOT, arg('out', '.tmp/sweep'));
const strips = process.argv.includes('--strips');

const pkg = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(process.env.PLAYWRIGHT_ENTRY).href : 'playwright');
const engine = pkg.chromium ?? pkg.default?.chromium;
const browser = await engine.launch();
const page = await browser.newPage({ viewport: { width, height } });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
await page.waitForFunction(() => window.cloudbase !== undefined, { timeout: 30000 });
await page.evaluate((seconds) => {
  const cb = window.cloudbase;
  cb.freeze();
  cb.dismiss();
  cb.step(seconds);
}, cruise);
mkdirSync(outDir, { recursive: true });

/**
 * The strongest local edge per column, and the lean of the line they make together.
 *
 * Locality matters: averaging luminance across the whole frame, which is what `horizonStep` in
 * `tools/golden.mjs` does, is right for asking whether a horizon survives inside a cloud and wrong
 * here, because it cannot say where the line is or which way it runs.
 */
async function measure(shot) {
  return page.evaluate(async (data) => {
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
    const luma = (x, y) => {
      const i = (y * img.width + x) * 4;
      return 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    };
    const y0 = Math.round(img.height * 0.13);
    const y1 = Math.round(img.height * 0.75);
    const cols = [];
    for (let x = Math.round(img.width * 0.04); x < img.width * 0.96; x += 6) {
      let best = { step: 0, y: 0 };
      for (let y = y0 + 4; y < y1 - 4; y += 1) {
        let above = 0, below = 0;
        for (let k = -2; k <= 2; k += 1) {
          above += luma(x + k, y - 4);
          below += luma(x + k, y + 4);
        }
        const step = Math.abs(above - below) / 5;
        if (step > best.step) best = { step, y };
      }
      cols.push([x, best.y, best.step]);
    }
    // Theil-Sen: the median of pairwise slopes, so one cloud edge or one aircraft cannot drag it.
    const slopes = [];
    for (let i = 0; i < cols.length; i += 7) {
      for (let j = i + 20; j < cols.length; j += 7) {
        const dx = cols[j][0] - cols[i][0];
        if (dx > 100) slopes.push((cols[j][1] - cols[i][1]) / dx);
      }
    }
    slopes.sort((a, b) => a - b);
    const slope = slopes[Math.floor(slopes.length / 2)] ?? 0;
    const kept = cols.filter(([, y]) => Math.abs(y - cols[Math.floor(cols.length / 2)][1]) < img.height * 0.2);
    return {
      tilt: Math.atan(slope) * 180 / Math.PI,
      max: Math.max(...cols.map((c) => c[2])),
      p90: kept.sort((a, b) => a[2] - b[2])[Math.floor(kept.length * 0.9)]?.[2] ?? 0,
      row: cols[Math.floor(cols.length / 2)][1],
    };
  }, shot);
}

const start = await page.evaluate(() => window.cloudbase.world.glider.heading);
const rows = [];
for (let k = 0; k < count; k += 1) {
  // Heading sweeps the whole compass, from wherever the cruise got to. Bank sweeps the whole
  // envelope the controls hold, and `-MAX_BANK .. MAX_BANK` is imported rather than typed so the
  // sweep cannot quietly stop short of the bank a player actually flies and call the result clean.
  const value = axis === 'heading' ? start + (k * 2 * Math.PI) / count
    : -MAX_BANK + (k * 2 * MAX_BANK) / (count - 1);
  await page.evaluate(([ax, v, s]) => {
    const cb = window.cloudbase;
    if (ax === 'heading') {
      // `settle`, not `step`, and the reason is the same one the bank axis has: advancing the day lets
      // the aircraft come round on its own and changes its flight-path angle with it, so every frame
      // is photographed from a different pitch and the land's edge rides up and down the picture for
      // a reason that has nothing to do with the question. Held still and only turned, the frames
      // differ in one thing -- which way the nose points -- and a spread between them is an answer.
      cb.world.glider.heading = v;
      cb.setStick(0, 0);
      cb.settle(s);
    } else {
      // `settle` advances the rig and nothing else: the same afternoon, the same kilometre of air,
      // photographed at two rolls. Advancing the day instead would let the aircraft come round on
      // its own and put a different sky behind every frame, which is the confounder that made the
      // bank frames on file useless for this question -- their pitch moved with their roll.
      cb.world.glider.bank = v;
      cb.settle(s);
    }
  }, [axis, value, settle]);
  const seen = await page.evaluate(() => {
    const g = window.cloudbase.world.glider;
    return { heading: g.heading, bank: g.bank, gamma: g.gamma, alt: g.alt,
      x: Math.round(g.x), z: Math.round(g.z), blind: window.cloudbase.world.blind };
  });
  const shot = (await page.screenshot()).toString('base64');
  const land = await landEdge(page, { toString: () => shot });
  const deg = Math.round((axis === 'bank' ? seen.bank : seen.heading) * 180 / Math.PI);
  if (strips && land.step > 6) {
    // Three times vertically at full width, in a band a seventh of a frame tall centred on the edge.
    // That is the exaggeration at which the arc became undeniable and at which a level horizon still
    // reads as level, so it flatters nothing; nearest-neighbour, so no resampling softens it either.
    const band = await page.evaluate(async ([d, h, row]) => {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error('could not decode a PNG'));
        i.src = `data:image/png;base64,${d}`;
      });
      const tall = Math.round(h * 0.14);
      const src = document.createElement('canvas');
      src.width = img.width;
      src.height = h;
      const g2 = src.getContext('2d');
      g2.drawImage(img, 0, 0);
      const big = document.createElement('canvas');
      big.width = img.width;
      big.height = tall * 3;
      const gb = big.getContext('2d');
      gb.imageSmoothingEnabled = false;
      gb.drawImage(src, 0, Math.max(0, row - Math.round(tall / 2)), img.width, tall,
        0, 0, big.width, big.height);
      return big.toDataURL('image/png').split(',')[1];
    }, [shot, height, land.row]);
    writeFileSync(path.join(outDir, `band-${axis}-${String(deg).replace('-', 'm')}.png`),
      Buffer.from(band, 'base64'));
  }
  const file = path.join(outDir, `${axis}-${String(deg).replace('-', 'm')}.png`);
  writeFileSync(file, Buffer.from(shot, 'base64'));
  rows.push({ k, deg, ...seen, land, ...(await measure(shot)), file });
}
await browser.close();

for (const r of rows) {
  console.log(`${axis} ${String(r.deg).padStart(4)}deg  bank=${(r.bank * 180 / Math.PI).toFixed(1)}`
    + ` gamma=${(r.gamma * 180 / Math.PI).toFixed(1)} alt=${r.alt.toFixed(0)}m`
    + `  line_row=${String(r.row).padStart(4)}  tilt=${r.tilt.toFixed(2)}deg`
    + `  max_step=${r.max.toFixed(0)}  p90_step=${r.p90.toFixed(0)}`
    + `  land_row=${r.land.step > 6 ? String(r.land.row).padStart(4) : 'none'}`
    + `  land_step=${r.land.step.toFixed(0)}  ${path.relative(ROOT, r.file)}`);
}
// Only the frames whose step is at least half the best step in the set are believed. A cumulus base
// steps harder than the horizon does -- 69 levels against 21 on the `knot` frame -- and where a whole
// direction is cloud the detector follows the cloud: heading 121 of one sweep reported the land's
// edge at row 283 on a step of 21, and its band shows nothing but haze where the land should be.
// Reporting that alongside honest readings turns a spread of 8 px into a headline of 148, which is
// how a diagnostic teaches nobody anything.
const best = Math.max(...rows.map((r) => r.land.step));
const withLand = rows.filter((r) => r.land.step >= best / 2);
if (withLand.length > 1) {
  const at = withLand.map((r) => r.land.row);
  const spread = Math.max(...at) - Math.min(...at);
  console.log(`\n${withLand.length} of ${rows.length} headings show where the land ends, on rows`
    + ` ${Math.min(...at)} to ${Math.max(...at)}: a spread of ${spread} px in a frame ${height} tall,`
    + ` with ${rows.length - withLand.length} dropped for a weak or cloud-owned step.`
    + ` Faded out on a radius from the eye, that spread is the land's own hills. Faded out on a shape`
    + ` fixed to the map instead, it is that shape turning with the aircraft, and no lean figure says`
    + ` so -- ` + (strips ? 'look at the band images beside these numbers.'
      : 'rerun with --strips and look at the bands.'));
}
const tilts = rows.map((r) => r.tilt);
const rows_ = rows.map((r) => r.row);
const lean = Math.max(...tilts) - Math.min(...tilts);
const ride = Math.max(...rows_) - Math.min(...rows_);
console.log(`\n${rows.length} ${axis} poses: the line leans across ${lean.toFixed(2)}deg`
  + ` and rides ${ride}px (${(ride / height).toFixed(3)} of a frame height) up and down the picture.`);
console.log('The frame is level by construction, so a lean is a line the world owns -- a seam between'
  + ' two shaders, or grain with an orientation -- and a ride is the sky moving with the aircraft.'
  + ' Both are reports of the same sentence, and only one of them is the bug.');
if (errors.length > 0) {
  for (const e of errors) console.error(e);
  process.exit(1);
}
