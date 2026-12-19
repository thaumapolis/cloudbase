/*
 * What colour is the afternoon, actually?
 *
 *   nix develop --command node tools/tonestat.mjs tests/golden/cruise.png --edge 400
 *   nix develop --command node tools/tonestat.mjs frame.png --box 300,150,200,120
 *
 * A frame can be judged by looking at it, and it can be wrong in ways a looking misses: "hazy"
 * and "flat" look the same in one screenshot, and they have different fixes. These are the
 * numbers behind that sentence, for each band of the frame or for one named patch:
 *
 *   - `lum` is the mean Rec.709 luminance, and the spread between bands is the day's contrast. A
 *     frame whose bands all sit within a tenth of each other is flat whatever its palette is;
 *   - `chroma` is the mean of (max - min) over the channels: how much colour survives as opposed
 *     to grey. Far ground whose chroma has gone the way of the horizon is ground under haze;
 *   - `blue` is B minus R, signed. Distance in clean air goes *blue*; a veil with no blue in it
 *     is milk, and milk over farmland reads as fog rather than as a long way to the horizon;
 *   - `p5-p95` is the spread inside the band, which is detail: a band with a high mean and a low
 *     range is a sheet of one tone, and that is what "washed out" is.
 *
 * The bands are rows because the day's depth is what is being asked about. For a claim about two
 * named objects -- the sky between two cumuli against the crown of one -- `--box` measures one
 * rectangle and answers that question instead of the frame's average.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

const file = process.argv[2];
if (file === undefined || !file.endsWith('.png')) {
  console.error('tonestat: usage: tonestat.mjs <file.png> [--edge ROW] [--box x,y,w,h]');
  process.exit(2);
}
const png = readFileSync(file);
// The IHDR's height, read off the header because the bands are stated in rows and page.evaluate
// serializes: a function will not cross it, so the ranges are built before the call.
const h0 = png.readUInt32BE(20);
const w0 = png.readUInt32BE(16);
const edge = arg('edge', null) === null ? Math.round(h0 * 0.44) : Number(arg('edge'));
const box = arg('box', null) === null ? null : arg('box').split(',').map(Number);
const x1 = box === null ? w0 : box[0] + box[2];
const x0 = box === null ? 0 : box[0];
const rows = box === null
  ? [
    ['zenith', 0, Math.round(edge * 0.45)],
    ['upper sky', Math.round(edge * 0.45), Math.round(edge * 0.86)],
    ['haze band', Math.round(edge * 0.86), edge + 6],
    ['far ground', edge + 6, edge + Math.round((h0 - edge) * 0.25)],
    ['mid ground', edge + Math.round((h0 - edge) * 0.25), edge + Math.round((h0 - edge) * 0.6)],
    ['near ground', edge + Math.round((h0 - edge) * 0.6), h0],
  ].map((r) => [...r, x0, x1])
  : [['patch', box[1], box[1] + box[3], x0, x1]];

const src = `data:image/png;base64,${png.toString('base64')}`;
const pkg = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(process.env.PLAYWRIGHT_ENTRY).href : 'playwright');
const engine = pkg.chromium ?? pkg.default?.chromium;
const browser = await engine.launch();
const page = await browser.newPage({ viewport: { width: 320, height: 240 } });

const stats = await page.evaluate(async ([href, ranges]) => {
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('could not decode a PNG'));
    i.src = href;
  });
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, img.width, img.height).data;
  return { w: img.width, h: img.height, bands: ranges.map(([name, y0, y1, ax0, ax1]) => {
    const l = [];
    let cr = 0, bl = 0, n = 0, sr = 0, sg = 0, sb = 0;
    for (let y = y0; y < y1; y += 1) {
      for (let x = ax0; x < ax1; x += 2) {
        const i = (y * img.width + x) * 4;
        const rgb = [d[i], d[i + 1], d[i + 2]];
        l.push(0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]);
        cr += Math.max(...rgb) - Math.min(...rgb);
        bl += rgb[2] - rgb[0];
        sr += rgb[0]; sg += rgb[1]; sb += rgb[2];
        n += 1;
      }
    }
    l.sort((a, b) => a - b);
    const q = (p) => l[Math.min(l.length - 1, Math.floor(p * (l.length - 1)))];
    return [name, y0, y1, {
      rgb: [sr / n, sg / n, sb / n],
      lum: l.reduce((a, b) => a + b, 0) / n,
      chroma: cr / n, blue: bl / n, p5: q(0.05), p95: q(0.95),
    }];
  }) };
}, [src, rows]);

const hex = (v) => Math.round(v).toString(16).padStart(2, '0');
console.log(`${file}  ${stats.w}x${stats.h}` + (box === null ? `, land's edge at row ${edge}`
  : `, patch x ${box[0]}-${x1}`));
for (const [name, y0, y1, s] of stats.bands) {
  console.log(`${name.padEnd(12)} rows ${String(y0).padStart(4)}-${String(y1).padStart(4)}`
    + `  rgb #${hex(s.rgb[0])}${hex(s.rgb[1])}${hex(s.rgb[2])}`
    + `  lum ${s.lum.toFixed(0).padStart(3)}`
    + `  chroma ${s.chroma.toFixed(0).padStart(3)}`
    + `  blue ${s.blue.toFixed(0).padStart(4)}`
    + `  p5-p95 ${s.p5.toFixed(0)}-${s.p95.toFixed(0)} (${(s.p95 - s.p5).toFixed(0)})`);
}
await browser.close();
