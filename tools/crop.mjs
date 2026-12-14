/*
 * Cut a rectangle out of a PNG and blow it up without smoothing, so a frame can be judged at
 * the size its pixels actually are.
 *
 *   nix develop --command node tools/crop.mjs tests/golden/knot.png --box 423,326,200,200 --zoom 3
 *
 * A whole 1440x900 frame arrives at the eye as a thumbnail. Asking what a bird looks like means
 * asking what its pixels look like, which needs the crop at 1:1 and a nearest-neighbour
 * enlargement to see the edge of a triangle at all.
 */
import path from 'node:path';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

const file = process.argv[2];
if (file === undefined || !file.endsWith('.png')) {
  console.error('crop: usage: crop.mjs <file.png> --box x,y,w,h [--zoom n] [--out out.png]');
  process.exit(2);
}
const box = arg('box', null);
if (box === null) {
  console.error('crop: --box x,y,w,h in pixels is required');
  process.exit(2);
}
const [x, y, w, h] = box.split(',').map(Number);
if ([x, y, w, h].some((n) => !Number.isFinite(n) || n < 0)) {
  console.error(`crop: --box wants non-negative numbers, got "${box}"`);
  process.exit(2);
}
const zoom = Number(arg('zoom', 1));
if (!(zoom >= 1) || zoom > 12) {
  console.error(`crop: --zoom wants 1..12, got "${zoom}"`);
  process.exit(2);
}
const src = path.resolve(file);
const out = arg('out', src.replace(/\.png$/, `-${w}x${h}@${x},${y}x${zoom}.png`));

const pkg = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(process.env.PLAYWRIGHT_ENTRY).href : 'playwright');
const engine = pkg.chromium ?? pkg.default?.chromium;
const browser = await engine.launch();
const page = await browser.newPage({ viewport: { width: Math.ceil(w * zoom), height: Math.ceil(h * zoom) } });
// The bytes travel in as base64: a file:// fetch from the blank page lands in an opaque origin
// and is refused, which is exactly the sandbox the shipped app has to live in anyway.
const data = await page.evaluate(async ([b64, x, y, w, h, zoom]) => {
  const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const image = await createImageBitmap(new Blob([raw], { type: 'image/png' }));
  const canvas = new OffscreenCanvas(Math.ceil(w * zoom), Math.ceil(h * zoom));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(image, x, y, w, h, 0, 0, w * zoom, h * zoom);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { text, width: image.width, height: image.height };
}, [readFileSync(src).toString('base64'), x, y, w, h, zoom]);
await browser.close();
if (x + w > data.width || y + h > data.height) {
  console.error(`crop: box ${x},${y},${w},${h} falls outside ${data.width}x${data.height}`);
  process.exit(2);
}
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, Buffer.from(data.text, 'binary'));
console.log(`${out}  ${data.width}x${data.height} source, crop ${w}x${h} at ${x},${y}, ${zoom}x`);
