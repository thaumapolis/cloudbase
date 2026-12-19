/*
 * Golden frames: the six pictures this project is judged on, compared as pixels.
 *
 * The comparison runs in the browser -- both PNGs are decoded into a canvas and read back
 * with `getImageData` -- so the measurement is the same operation locally and on a runner,
 * on the same rasteriser, rather than two implementations that agree by luck. Decoding a
 * PNG in plain Node would be the alternative, and it is not worth a dependency.
 *
 * A mismatch reports *where*, not only that: "3.1% of pixels differ" cannot tell a moved
 * label from a blank sky, and it is the difference between a five-second diagnosis and an
 * afternoon.
 *
 * `UPDATE_GOLDEN=1` records instead of comparing. Look at every new or changed baseline
 * before accepting it -- a golden that recorded a regression has only made it official.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const GOLDEN_DIR = 'tests/golden';

/** Per-run PNGs are `.tmp/shots`; baselines are committed next to the tests. */
export function goldenFile(root, name) {
  return path.join(root, GOLDEN_DIR, `${name}.png`);
}

export function listGoldens(root) {
  const dir = path.join(root, GOLDEN_DIR);
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.png')).sort() : [];
}

export function writeGolden(root, name, bytes) {
  const file = goldenFile(root, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  return file;
}

/**
 * How much of the horizon survives in a painted frame, in levels of luminance.
 *
 * Luminance is averaged all the way across the frame first, which keeps an edge that runs with the
 * horizon and washes out the texture of ground and cloud, and the search is confined to the band
 * where nothing is drawn over the picture: the instruments sit along the top, the caption pill and
 * the controls line along the bottom, and the first version of this measured the pill at 66 levels
 * and reported a crisp horizon inside a cumulus.
 *
 * Three levels is the floor of what an eye picks out across a flat field, so a step under that is a
 * horizon that is not there, and this is how the words the app prints about it get checked.
 */
export async function horizonStep(page, shot) {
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
    const row = new Float64Array(img.height);
    for (let y = 0; y < img.height; y += 1) {
      let sum = 0;
      let n = 0;
      for (let x = 80; x < img.width - 80; x += 7) {
        const i = (y * img.width + x) * 4;
        sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
        n += 1;
      }
      row[y] = sum / n;
    }
    let best = { step: 0, row: 0 };
    for (let y = Math.round(img.height * 0.28); y < Math.round(img.height * 0.78); y += 1) {
      const s = Math.abs(row[Math.min(y + 4, img.height - 1)] - row[Math.max(y - 4, 0)]);
      if (s > best.step) best = { step: s, row: y };
    }
    return best;
  }, shot.toString('base64'));
}

/**
 * Where the drawn land stops, in a painted frame, and how crisp that stop is.
 *
 * `horizonStep` above asks whether *a* horizon survives, averaging luminance across the frame; the
 * law in `src/cam.js#levelUp` -- the frame never rolls -- is checked in `tools/capture.mjs` against
 * the projected horizon plane, two points 24 km out at the eye's own height. Both were true, to six
 * decimal places, while the operator kept seeing the sky tilt, across four reports: "horizontal-ish
 * lines that are supposed to be a sky effect, but they turn with the airplane", then "when the plane
 * tilts, the sky tilts with it". What tilted was neither the frame nor the horizon plane but the
 * ground itself, running out along the heightmap's square -- a line neither check can see, because
 * neither of them asks the picture where the land ends.
 *
 * So this asks. Sky is blue-dominant and English ground is not, so the channel `blue - red` steps
 * once across a frame: at the edge of the land. Averaging that channel across the frame first, and
 * taking the row where it steps most, is what makes the answer hold. Column by column it does not:
 * the sailplane is a white line laid over a green field and the variometer's marks are amber on the
 * same field, and on the cruise frame 52 of 350 columns put their strongest step on the wing and 22
 * more on the trail. Averaged, the wing's step almost cancels -- ground above it and ground below it
 * are equally unblue -- while the horizon's cannot.
 *
 * Two gates then separate the horizon from the two things that wear its costume. A cumulus base
 * steps harder than the horizon does (69 levels against 21 on the `knot` frame) and so does a
 * reading card, at 10. Only the horizon has *sky* above it and *land* below, so the window 25 to 45
 * px up has to read blue on average and the same window down has not. A frame with neither passes
 * with `step` of zero, which is what inside a cumulus should say.
 *
 * Per-column fits were tried and removed: this project's horizon is a haze gradient rather than an
 * edge, and fitting rows per column reported a 2.8 degree lean and an 81 px bow on frames whose
 * horizon is level, at every threshold tried. A number that cannot tell the bug from the fix is
 * worse than none, because it retires the doubt without retiring the bug.
 *
 * @returns {Promise<{row: number, step: number}>} the row of the land's edge, and the step in levels
 */
export async function landEdge(page, shot) {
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
    const band = (y) => {
      let sum = 0;
      let n = 0;
      const row = Math.max(0, Math.min(img.height - 1, y));
      for (let x = Math.round(img.width * 0.02); x < img.width * 0.98; x += 4) {
        const i = (row * img.width + x) * 4;
        sum += d[i + 2] - d[i];
        n += 1;
      }
      return sum / n;
    };
    let best = { row: 0, step: 0 };
    for (let y = Math.round(img.height * 0.18) + 45; y <= Math.round(img.height * 0.86) - 45; y += 2) {
      let above = 0;
      let below = 0;
      for (let k = 25; k <= 45; k += 2) {
        above += band(y - k);
        below += band(y + k);
      }
      const step = (above - below) / 11;
      if (above / 11 <= 10 || below / 11 >= 6 || step <= best.step) continue;
      best = { row: y, step };
    }
    return best;
  }, shot.toString('base64'));
}

/**
 * Compare a shot against its baseline through a page in the same browser that painted it.
 *
 * `maxDiffFraction` is not a licence to accept a large change. Font hinting and
 * antialiasing are not bit-identical between two runs of the same build, so the tolerance
 * covers that and nothing else: 0.2% of a 1440x900 frame is about 2,600 pixels, which is
 * the text edges, and one moved panel is tens of thousands.
 *
 * The counts come back whether or not the pair agrees, because the same subtraction answers a
 * second question when the two frames are the same sky with one thing switched off: that is how the
 * flock's footprint in a frame gets measured, and it is the difference between a cue and a rumour.
 *
 * @returns {Promise<object>} how many pixels differ, of how many, and where -- plus `message`, which
 *   is null when the pair agrees within `maxDiffFraction` and says where they do not otherwise.
 */
export async function compareGolden(page, shot, baseline, { maxDiffFraction = 0.002 } = {}) {
  const result = await page.evaluate(async ([a, b]) => {
    const load = (data) => new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('could not decode a PNG'));
      img.src = `data:image/png;base64,${data}`;
    });
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    if (ia.width !== ib.width || ia.height !== ib.height) {
      return { sizeMismatch: `${ia.width}x${ia.height} vs ${ib.width}x${ib.height}` };
    }
    const grab = (img) => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const g = canvas.getContext('2d');
      g.drawImage(img, 0, 0);
      return g.getImageData(0, 0, img.width, img.height).data;
    };
    const da = grab(ia);
    const db = grab(ib);
    // Two levels per channel: invisible, and enough to cover subpixel hinting of the gauge
    // text. Anything larger is a change in what was drawn.
    const threshold = 2;
    let differing = 0;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -1;
    let maxY = -1;
    for (let i = 0, p = 0; i < da.length; i += 4, p += 1) {
      const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]),
        Math.abs(da[i + 2] - db[i + 2]));
      if (d <= threshold) continue;
      differing += 1;
      const x = p % ia.width;
      const y = Math.floor(p / ia.width);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    return { differing, total: da.length / 4, box: differing > 0 ? [minX, minY, maxX, maxY] : null };
  }, [shot.toString('base64'), baseline.toString('base64')]);

  const fraction = result.differing / result.total;
  if (result.sizeMismatch !== undefined) {
    return { differing: -1, total: -1, fraction: 1, box: null,
      message: `the frame is a different size: ${result.sizeMismatch}` };
  }
  const [x0, y0, x1, y1] = result.box ?? [];
  return {
    differing: result.differing,
    total: result.total,
    fraction,
    box: result.box,
    message: fraction <= maxDiffFraction ? null
      : `${result.differing}/${result.total} pixels differ (${(fraction * 100).toFixed(2)}%,`
        + ` tolerance ${(maxDiffFraction * 100).toFixed(2)}%)`
        + (result.box ? `; changed region x:${x0}-${x1} y:${y0}-${y1}` : ''),
  };
}
