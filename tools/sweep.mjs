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
 *
 * The frames are the answer; the numbers are the index into them.
 */
import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

const headings = Number(arg('headings', 6));
if (!Number.isInteger(headings) || headings < 2 || headings > 24) {
  console.error(`sweep: --headings wants 2..24, got "${arg('headings', '6')}"`);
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
for (let k = 0; k < headings; k += 1) {
  const heading = start + (k * 2 * Math.PI) / headings;
  await page.evaluate(([h, s]) => {
    const cb = window.cloudbase;
    cb.world.glider.heading = h;
    cb.setStick(0, 0);
    cb.step(s);
  }, [heading, settle]);
  const seen = await page.evaluate(() => {
    const g = window.cloudbase.world.glider;
    return { heading: g.heading, bank: g.bank, gamma: g.gamma, alt: g.alt,
      x: Math.round(g.x), z: Math.round(g.z), blind: window.cloudbase.world.blind };
  });
  const shot = (await page.screenshot()).toString('base64');
  const file = path.join(outDir, `heading-${String(Math.round(seen.heading * 180 / Math.PI)).replace('-', 'm')}.png`);
  writeFileSync(file, Buffer.from(shot, 'base64'));
  rows.push({ k, deg: Math.round(seen.heading * 180 / Math.PI), ...seen, ...(await measure(shot)), file });
}
await browser.close();

for (const r of rows) {
  console.log(`heading ${String(r.deg).padStart(4)}deg  bank=${(r.bank * 180 / Math.PI).toFixed(1)}`
    + ` gamma=${(r.gamma * 180 / Math.PI).toFixed(1)} alt=${r.alt.toFixed(0)}m`
    + `  line_row=${String(r.row).padStart(4)}  tilt=${r.tilt.toFixed(2)}deg`
    + `  max_step=${r.max.toFixed(0)}  p90_step=${r.p90.toFixed(0)}  ${path.relative(ROOT, r.file)}`);
}
const tilts = rows.map((r) => r.tilt);
console.log(`\nspread of the lean across ${rows.length} headings: ${(Math.max(...tilts) - Math.min(...tilts)).toFixed(2)}deg`
  + `; the frame itself is level, so anything here above a couple of degrees is a line the world owns`);
if (errors.length > 0) {
  for (const e of errors) console.error(e);
  process.exit(1);
}
