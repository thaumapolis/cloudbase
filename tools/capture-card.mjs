/*
 * tools/capture-card.mjs -- paint the front page's card image, docs/card.png.
 *
 * The wall cuts every card at 2:1 (thaumapolis.github.io tools/make_thumbs.py, THUMB_ASPECT).
 * The source before this was `tests/golden/cruise.png`, which is 16:10, so the card kept 27% of
 * it: a centre band of haze above the horizon, the cloud tops sawn off and one wingtip of the
 * glider too. A card that shows a strip of nothing is a card that does not say what the game is.
 *
 * So this paints the canvas at the card's own aspect instead of cropping a pose into it. The
 * renderer takes its aspect from the window, so a 1440x720 viewport is a wider look at the same
 * sky -- nothing is composited and nothing is cut, and every claim the golden frames make about
 * the camera holds here too.
 *
 *   node tools/capture-card.mjs                       # the default pose
 *   CARD_SECONDS=300 node tools/capture-card.mjs      # later in the afternoon
 *   CARD_STICK=0.3,0 CARD_SECONDS=160 node tools/capture-card.mjs
 *
 * The default is 140 s into the day rather than the first seconds of the launch. At 24 s the ship
 * is still over the airfield, which fills the lower third of a 2:1 card. The airfield is a mown
 * polygon with a runway in it now (2026-12-19, after five builds spent on its colour and a sixth on
 * the ellipse that turned out to be the defect), so it no longer reads as a film lying on the land --
 * but at that height and speed there is nothing else in the frame yet. Two minutes twenty in, the
 * frame is the game: three cumuli
 * with their dark bases, the land out to the haze line, the ship between the clouds, and a little
 * ice crystal high away in the top right. Chosen by looking at 45, 70, 100 and 140 s side by side
 * at the 1162 px the front page renders a card at.
 *
 * Re-run it whenever the sky or the ground changes, or the wall keeps showing the old one:
 * `make_thumbs.py` reads this file, it does not build it.
 */
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// An absolute CARD_OUT means the file it names. path.join used to splice a path that starts
// at the root onto the project instead, so CARD_OUT=/tmp/x.png silently wrote the repo's own
// tmp/agent/lodex/... and left the requested file nowhere -- and dirty tracked files behind.
const SHOT = path.resolve(ROOT, process.env.CARD_OUT ?? 'docs/card.png');
// 1440 wide, and the front page displays a card at 581 CSS px (1162 device px), so the picture the
// browser is given is a downscale of this rather than an upscale of something smaller.
const WIDTH = 1440;
const HEIGHT = WIDTH / 2;
const seconds = Number(process.env.CARD_SECONDS ?? '140');
if (!Number.isFinite(seconds)) {
  throw new TypeError(`CARD_SECONDS is not a number of seconds: ${process.env.CARD_SECONDS}`);
}
const stick = process.env.CARD_STICK === undefined ? null : process.env.CARD_STICK.split(',').map(Number);

const pkg = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(process.env.PLAYWRIGHT_ENTRY).href : 'playwright');
const engine = pkg.chromium ?? pkg.default?.chromium;
const browser = await engine.launch();
const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
await page.waitForFunction(() => window.cloudbase !== undefined, { timeout: 30000 });
await page.evaluate(() => {
  window.cloudbase.freeze();
  window.cloudbase.dismiss();
});
if (stick !== null) {
  await page.evaluate((s) => window.cloudbase.setStick(s[0], s[1]), stick);
}
const state = await page.evaluate((n) => window.cloudbase.step(n), seconds);
if (Math.abs(state.t - seconds) > 1e-6) {
  errors.push(`the pose is ${state.t.toFixed(3)} s into the day, not ${seconds} s`);
}

// What the card has to contain, checked before the pixels are trusted. The whole wing, because a
// cropped wingtip is the defect this tool exists to remove; at least two clouds, because the game
// is about flying between them and a card with none sells a screenshot of a glider; and enough
// height that the ridge and the sky are both in the frame, which is what the numbers mean.
const ship = await page.evaluate(() => window.cloudbase.shipFrame());
const clouds = await page.evaluate(() => window.cloudbase.cloudFrame());
for (const [name, p] of [['left wingtip', ship.left], ['right wingtip', ship.right], ['fuselage', ship.centre]]) {
  if (!(Math.abs(p.x) < 1 && Math.abs(p.y) < 1)) {
    errors.push(`the ${name} is at ${p.x},${p.y} in normalised device coordinates, off the card`);
  }
}
if (clouds.inFrame < 2) {
  errors.push(`only ${clouds.inFrame} cloud is on screen; the card would not show what the game is for`);
}
if (state.agl < 300) {
  errors.push(`the pose is ${Math.round(state.agl)} m agl, too low for a card that has to show the ridge and the sky`);
}

const canvas = page.locator('#world');
const box = await canvas.boundingBox();
if (box === null) throw new Error('the canvas has no box; nothing to capture');
if (Math.abs(box.width / box.height - 2) > 0.02) {
  errors.push(`the canvas is ${box.width}x${box.height}, not the 2:1 the front page crops to`);
}
mkdirSync(path.dirname(SHOT), { recursive: true });
await canvas.screenshot({ path: SHOT });
await browser.close();

process.stdout.write(`wrote ${path.relative(ROOT, SHOT)} (${Math.round(box.width)}x${Math.round(box.height)}) `
  + `at ${state.t.toFixed(1)} s, ${Math.round(state.agl)} m agl, ${state.ias.toFixed(0)} km/h, `
  + `${clouds.inFrame} clouds on screen, nearest ${clouds.nearest} m\n`);
if (errors.length > 0) {
  for (const e of errors) process.stderr.write(`${e}\n`);
  process.exit(1);
}
