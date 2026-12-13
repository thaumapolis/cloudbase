/*
 * Open the page, fly it for a while, and look at it.
 *
 *   nix develop --command node tools/shot.mjs [--seconds 40] [--width 1440] [--height 900]
 *                  [--dsf 1] [--touch] [--out /tmp/x.png] [--stick 0.3,-0.1]
 *                  [--clip x,y,w,h]
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdirSync } from 'node:fs';

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

const width = Number(arg('width', 1440));
const height = Number(arg('height', 900));
const dsf = Number(arg('dsf', 1));
const seconds = Number(arg('seconds', 0));
const out = arg('out', '/tmp/agent/lodex/cb-shot.png');
const stick = arg('stick', '0,0').split(',').map(Number);
// A whole 1440 px frame viewed whole is a thumbnail. The crop is the same ground at native
// pixels, which is the only way to tell crisp from smeared -- and the only way to see what an
// object on the ground actually looks like to the eye that is supposedly looking at it.
const clip = arg('clip', null);
const clipRect = clip === null ? null : clip.split(',').map(Number);
if (clipRect !== null && clipRect.some((n) => !Number.isFinite(n))) {
  console.error(`shot: --clip wants x,y,w,h in CSS pixels, got "${clip}"`);
  process.exit(2);
}

const pkg = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(process.env.PLAYWRIGHT_ENTRY).href : 'playwright');
const engine = pkg.chromium ?? pkg.default?.chromium;
const browser = await engine.launch();
const page = await browser.newPage({
  viewport: { width, height },
  deviceScaleFactor: dsf,
  ...(arg('touch', null) === null ? {} : { hasTouch: true, isMobile: true }),
});
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await page.goto(pathToFileURL(path.resolve(root, 'index.html')).href);
await page.waitForFunction(() => window.cloudbase !== undefined, { timeout: 30000 });
await page.evaluate(() => window.cloudbase.freeze());
if (arg('cards', null) === null) await page.evaluate(() => window.cloudbase.dismiss());
if (stick[0] !== 0 || stick[1] !== 0) await page.evaluate((s) => window.cloudbase.setStick(s[0], s[1]), stick);
if (seconds > 0) await page.evaluate((s) => window.cloudbase.step(s), seconds);
const state = await page.evaluate(() => window.cloudbase.state());
const info = await page.evaluate(() => window.cloudbase.info?.() ?? null);
mkdirSync(path.dirname(out), { recursive: true });
await page.screenshot(clipRect === null ? { path: out } : { path: out, clip: {
  x: clipRect[0], y: clipRect[1], width: clipRect[2], height: clipRect[3] } });
console.log(JSON.stringify({ out, width, height, dsf, state, info }, null, 2));
if (errors.length > 0) {
  console.error('PAGE ERRORS:\n' + errors.join('\n'));
  process.exitCode = 1;
}
await browser.close();
