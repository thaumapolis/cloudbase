/*
 * The frames this project is judged on, painted from the file a player is actually given.
 *
 *   nix develop --command node tools/capture.mjs               # compare with tests/golden
 *   UPDATE_GOLDEN=1 nix develop --command node tools/capture.mjs   # record (then look at them)
 *
 * It opens the committed `index.html`, not a bundle of `src/` -- `tools/check.sh` has already
 * proved that file is what the sources build to, and a golden of something nobody ships proves
 * nothing. Each pose then asserts what it claims before a pixel is compared: that the page threw
 * no error, that the aircraft is inside the frame it is supposed to be admired in, that a card's
 * button is where a thumb can reach it, and that the glide computer is telling the truth the model
 * tells. A baseline recorded over a pose that is lying about its own state is just a lie with a
 * file name.
 */
import path from 'node:path';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareGolden, goldenFile, horizonStep, writeGolden } from './golden.mjs';
import { BLIND_ENVELOPE } from '../src/sky.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, '.tmp', 'shots');

/**
 * Each pose is a state the game reaches by being played, reached the same way every time:
 * `step(seconds)` advances the fixed-step model, `setStick` holds the stick where a hand would.
 */
const POSES = [
  { name: 'opening', width: 1440, height: 900, cards: true, seconds: 0,
    claim: 'the first picture: the card, over a valley and an aircraft already in shot' },
  { name: 'cruise', width: 1440, height: 900, seconds: 12,
    claim: 'hands-off cruise at the speed the polar says to fly' },
  { name: 'turn', width: 1440, height: 900, seconds: 10, stick: [0.35, 0],
    claim: 'a hard turn, with the horizon tilted and the whole wing still in frame' },
  // The flock is the one readout of lift that works when there is no cloud, so one judged frame has to
  // hold a knot rather than a scatter: `knot` is how far off the densest pocket of birds in the valley
  // the ship is put, at the birds' own height, looking across them, and the pose prefers a pocket with
  // no cloud within 900 m because that is the claim the instrument card makes. What it then insists on
  // is not that birds exist -- `birds.test.mjs` proves that far better than a picture can -- but that
  // they are in this frame, near enough to count, and dark enough in it to be flown to.
  { name: 'knot', width: 1440, height: 900, seconds: 180, knot: 700,
    claim: 'a knot of swifts marking the lift, dark on the sky enough to fly to' },
  { name: 'portrait', width: 390, height: 844, dsf: 2, touch: true, seconds: 10,
    claim: 'a phone held upright: the aircraft, the bar, and the leg panel, none of them clipped' },
  // A 390 px screen has no room beside a card, so on a phone the aircraft waits behind it; the
  // wide frames are the ones that can hold both, and the assertion below says so where it is true.
  { name: 'portrait-card', width: 390, height: 844, dsf: 2, touch: true, cards: true, seconds: 0,
    claim: 'the opening card on a phone, bottom-anchored with its button on screen' },
  // The smallest Android viewport still worth designing for. It is a judged frame because this is
  // where the reading cards run out of room, and where they were silently doing so: at 360 px wide
  // the instruments card hid 355 px -- all four of its meanings -- below a rounded border.
  { name: 'small-card', width: 360, height: 640, dsf: 2, touch: true, cards: true, seconds: 0,
    claim: 'a small phone held upright: every card either fits or says it has more below' },
  { name: 'landscape', width: 844, height: 390, dsf: 2, touch: true, seconds: 10,
    claim: 'the same phone turned sideways, where the vertical is the tight axis' },
  // The frame a player reaches the moment they climb through a base, and the one state this project
  // used to render as the faceted inside of a shell. It is a pose rather than a flight because a
  // launched glider starts 350 m under the condensation level and a glide takes it further down;
  // `inCloud` puts the ship where a thermal would have, and every assertion below is still read
  // from the model and the painted frame.
  { name: 'incloud', width: 1440, height: 900, seconds: 8, inCloud: 0, horizon: [0, 3],
    claim: 'inside a cumulus: no horizon, no ground, and the instruments saying what to do' },
  // Flown OUT of the same pile, and stopped where the model still calls the eye blind. The two
  // directions are not the same sky and this frame is the proof, read off the painted picture:
  // flying INTO a cumulus the horizon ahead is gone by blindness 0.3 and stays under 3.5 levels all
  // the way in (measured at eleven points along one approach), while flying OUT at blindness 0.58
  // the same line is back at seven -- faint, but the horizon a pilot steers on. So "blind" in this
  // game means "what is ahead has gone", not "the frame is white", and this is the pose that says
  // so. Placed just outside the envelope and walked outward, because blindness is measured at the
  // eye and the chase camera hangs 40 m behind the ship.
  //
  // What this pose deliberately does NOT claim is the caption. The warning lives eight seconds and
  // the saturated core of a cumulus is hundreds of metres across: a pilot who flew deep in cannot be
  // out that fast, so the exit is flown here in silence, which is what the game actually does.
  { name: 'margin', width: 1440, height: 900, seconds: 8, inCloud: 0, blindTo: [0.52, 0.62],
    horizon: [5, 10],
    claim: 'leaving a cumulus: the model calls the eye blind and the horizon is already back' },
];

for (const pose of POSES) {
  // `seconds` is required, not optional: a pose that does not say how far into the day it is has
  // no meaning, and passing undefined through to the model poisons the camera instead.
  if (!Number.isFinite(pose.seconds)) {
    throw new TypeError(`pose "${pose.name}" does not say how many seconds it is`);
  }
}

// One pose, for when a single frame is the question. Every pose is a fresh page and a flown sky,
// so the whole set is minutes and one of them is seconds -- and a baseline is recorded or compared
// by exactly the same code either way.
const only = process.argv.indexOf('--only');
const wanted = only >= 0 ? process.argv[only + 1].split(',') : POSES.map((p) => p.name);
const unknown = wanted.filter((n) => !POSES.some((p) => p.name === n));
if (unknown.length > 0) {
  console.error(`capture: no pose named [${unknown.join(', ')}]. There are: ${POSES.map((p) => p.name).join(', ')}`);
  process.exit(2);
}
const selected = POSES.filter((p) => wanted.includes(p.name));

const pkg = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(process.env.PLAYWRIGHT_ENTRY).href : 'playwright');
const engine = pkg.chromium ?? pkg.default?.chromium;
const browser = await engine.launch();
const recording = process.env.UPDATE_GOLDEN === '1';
mkdirSync(SHOTS, { recursive: true });
const failures = [];

for (const pose of selected) {
  const page = await browser.newPage({
    viewport: { width: pose.width, height: pose.height },
    deviceScaleFactor: pose.dsf ?? 1,
    ...(pose.touch ? { hasTouch: true, isMobile: true } : {}),
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await page.waitForFunction(() => window.cloudbase !== undefined, { timeout: 30000 });
  // A shader that will not compile does not stop the page: `fatal()` puts the reason on a card and
  // the model keeps going without a renderer, so the next thing this tool touches is a null and
  // the failure says "Cannot read properties of null (reading 'draw')". Read the card first.
  const dead = await page.evaluate(() => {
    const card = document.querySelector('#card-0');
    if (card?.querySelector('h1')?.textContent.includes('cannot draw') !== true) return null;
    return card.querySelector('p')?.textContent ?? 'the page says it cannot draw';
  });
  if (dead !== null) throw new Error(`the renderer refused to start: ${dead}`);
  // A page load is not a state. The animation loop starts at boot and runs the world until
  // `freeze()` lands over CDP, which measured 0.40-0.57 s after load across five loads -- a
  // 1.3 m spread in where the aircraft is, and therefore in the ground under it. Every pose has
  // to begin from an explicit launch, which the day seed makes identical in every run, or the
  // baseline is a photograph of however long the machine took to answer.
  await page.evaluate((showCards) => {
    const cb = window.cloudbase;
    cb.freeze();
    if (showCards) cb.launch(0);
    else cb.dismiss();
  }, pose.cards === true);
  if (pose.stick !== undefined) {
    await page.evaluate((s) => window.cloudbase.setStick(s[0], s[1]), pose.stick);
  }
  // `step()` even at zero seconds, because stepping is what paints the instruments: frozen before
  // the first animation frame the bar still says what the boot markup says, and the first picture
  // of the game was a card headed "You have 900 metres" sitting over a panel reading 0.
  const state = await page.evaluate((n) => window.cloudbase.step(n), pose.seconds);
  let settledWalk = '0';
  if (typeof pose.inCloud === 'number') {
    // Two seconds, no more: it is what the camera needs to catch up with the teleport, and the
    // pill that explains the situation says it for eight. Rendering each step is the point --
    // `world.blind` is measured by the frame that is painted, not by a hook.
    const settled = await page.evaluate(([depth, blindTo, envelope]) => {
      const w = window.cloudbase.world;
      const t = [...w.sky.clouds]
        .sort((a, b) => b.opacity * (b.top - b.base) - a.opacity * (a.top - a.base))[0];
      const g = w.glider;
      // Placed on the pile's own +x axis, at a fraction of the blindness envelope: 0 is the middle,
      // 1 is the boundary. The envelope is the ellipsoid sky.js measures with, so the fraction means
      // the same thing wherever a pile happens to be.
      g.x = t.x + t.r * envelope * depth;
      g.z = t.z;
      g.alt = (t.base + t.top) / 2;
      // Pointed away from the pile, because the frame is the way out.
      if (blindTo !== null) g.heading = 0;
      for (let i = 0; i < 4; i += 1) window.cloudbase.step(0.5);
      // Then fly until the model calls the frame as blind as the pose asks. Outward from the middle is
      // the direction this frame is about, and it is robust in a way that standing at a fraction of the
      // cloud's own radius was not: on a day whose biggest pile stood somewhere else, that arithmetic
      // left the ship in clear air and the pose reported blindness 0.00 while asserting 0.52-0.62.
      let extra = 0;
      while (blindTo !== null && w.blind > blindTo[1] && extra < 90) {
        window.cloudbase.step(0.2);
        extra += 0.2;
      }
      window.cloudbase.shipFrame();
      return { state: window.cloudbase.state(), extra, blind: w.blind,
        off: Math.hypot(g.x - t.x, g.z - t.z), radius: t.r,
        until: w.captionUntil - w.time, said: w.caption };
    }, [pose.inCloud, pose.blindTo ?? null, BLIND_ENVELOPE]);
    // The frame is later than the pose's own launch by the settle plus whatever the walk-out cost,
    // and saying so here keeps the clock check below honest instead of merely satisfied.
    settledWalk = settled.extra.toFixed(1);
    const at = pose.seconds + 2 + settled.extra;
    if (Math.abs(settled.state.t - at) > 1e-5) {
      errors.push(`the cloud pose ran to ${settled.state.t.toFixed(3)} s, not ${at.toFixed(1)} s`);
    }
    if (pose.blindTo !== undefined) {
      if (settled.blind < pose.blindTo[0] || settled.blind > pose.blindTo[1]) {
        errors.push(`flying into the cloud stopped at blindness ${settled.blind.toFixed(2)}`
          + `, outside the ${pose.blindTo.join('-')} this pose asks for`);
      }
      // And still at the pile it was aimed at. The day has forty-odd clouds, so "blind" on its own
      // could be somebody else's, and a frame fogged by the wrong pile would look just as plausible.
      // Fifteen per cent of slack because an exit pose flies the ship past the boundary while its
      // own chase camera is still reading the air inside it; a frame that had drifted to a different
      // cumulus is kilometres out, so this still says which one the picture belongs to.
      if (settled.off > settled.radius * BLIND_ENVELOPE * 1.15) {
        errors.push(`the margin pose is ${Math.round(settled.off)} m from the cloud it was placed`
          + ` at, outside its blindness envelope of ${Math.round(settled.radius * BLIND_ENVELOPE)} m`);
      }
    }
  }
  // The clock is the proof that the pose is the pose: `step(n)` from a launched day 0 lands on
  // n seconds and nowhere else, so any stray frame that ran between the calls shows up here
  // rather than as a golden nobody can reproduce.
  if (Math.abs(state.t - pose.seconds) > 1e-6) {
    errors.push(`the pose is ${state.t.toFixed(3)} s into the day, not ${pose.seconds} s`);
  }

  // --- what the pose claims, before any pixel is trusted
  if (pose.cards) {
    const card = await page.evaluate(() => {
      const shown = document.querySelector('#cards .card:not([hidden])');
      const button = shown?.querySelector('button');
      if (!shown || !button) return { missing: 'no card or no button' };
      const r = button.getBoundingClientRect();
      return {
        title: shown.querySelector('h1, h2').textContent.trim(),
      button: button.textContent.trim(),
      inside: r.bottom <= window.innerHeight && r.right <= window.innerWidth && r.top >= 0,
      bottom: Math.round(window.innerHeight - r.bottom),
      briefing: document.body.classList.contains('briefing'),
      alt: document.getElementById('alt').textContent.trim(),
      need: document.getElementById('need').textContent.trim(),
      };
    });
    if (card.missing !== undefined) errors.push(`card: ${card.missing}`);
    else if (!card.inside) errors.push(`card: the ${card.button} button is off screen`);
    else if (!card.briefing) errors.push('card: the caption pill is still talking over the card');
    // The bar behind the card has to be the model's, not the markup's. It used to be the markup's,
    // so the first frame of the game showed 0 metres above ground under a card headed
    // "You have 900 metres and no engine".
    else if (Math.abs(Number(card.alt) - state.agl) > 1) {
      errors.push(`the card opens over an altimeter reading ${card.alt} m, not ${Math.round(state.agl)} m`);
    } else if (/[0-9]+ metres/.test(card.title) && Math.abs(Number(card.alt)
      - Number(card.title.match(/([0-9]+)\s*metres/)[1])) > 1) {
      // The first card makes a promise in words and the bar behind it is the instrument that has
      // to keep it: "You have 900 metres", 900 on the altimeter, at the instant the player reads
      // both. The card quoted the airfield's height and the model quoted a point 2.6 km away.
      errors.push(`"${card.title}" opens with ${card.alt} m on the altimeter`);
    }
    else {
      // What is actually on top at the point where the aircraft is drawn. A card can pass every
      // box test and still be a scrim over the subject of the first frame.
      const over = await page.evaluate(() => {
        const f = window.cloudbase.shipFrame();
        const px = ((f.centre.x + 1) / 2) * window.innerWidth;
        const py = ((1 - f.centre.y) / 2) * window.innerHeight;
        // A non-finite answer is not a failed assertion, it is a failed measurement, and it used
        // to take the whole run down inside elementFromPoint with a message about doubles. Say what
        // was measured instead, so the next one names its own cause.
        if (!Number.isFinite(px) || !Number.isFinite(py)) {
          const g = window.cloudbase.world.glider;
          const c = document.getElementById('world');
          return { bad: { ship: f.centre, inner: [window.innerWidth, window.innerHeight],
            canvas: [c.width, c.height], gl: c.getContext('webgl2')?.getContextAttributes() ?? null,
            alt: g?.alt, x: g?.x, heading: g?.heading } };
        }
        const el = document.elementFromPoint(px, py);
        // #cards is a full-screen scrim and always answers this; the question is whether an opaque
        // card box sits over the aircraft, not whether the scene is dimmed.
        return { occluded: el !== null && el.closest('.card') !== null, ship: f.centre };
      });
      if (over.bad !== undefined) {
        errors.push(`the aircraft's screen position is not a number: ${JSON.stringify(over.bad)}`);
      } else {
        const room = pose.width >= 1024;
        if (room && over.occluded) {
          errors.push(`the first frame puts the card over the aircraft (x ${over.ship.x},`
            + ` y ${over.ship.y})`);
        }
        console.log(`  card "${card.title}" -- ${card.alt} m, "${card.need}",`
          + ` ${card.bottom} px below the ${card.button} button, aircraft`
          + ` ${room ? 'in shot beside it' : `under it (a ${pose.width} px screen has no room)`}`);
      }
    }
    // Every card in turn, not only the one the pose happens to show. Measuring the shown element
    // alone hides the whole class of defect this is about: the card that ran off a 360 px phone was
    // the second one. One card is unhidden at a time, because two cards in the same flex row each
    // measure narrower than a card ever does on its own, and the app -- not this file -- decides
    // when the cue is owed.
    const prose = await page.evaluate(() => {
      const all = [...document.querySelectorAll('#cards .card')];
      const shown = document.querySelector('#cards .card:not([hidden])');
      const rows = all.map((card) => {
        for (const other of all) other.hidden = true;
        card.hidden = false;
        window.cloudbase.markScrollable();
        const body = card.querySelector('.body');
        const box = card.getBoundingClientRect();
        // A HUD panel under a translucent card ghosts its numbers through the prose, which is how
        // the leg panel used to appear inside the card that explains it.
        const under = ['instruments', 'task', 'hint', 'caption'].filter((name) => {
          const el = document.getElementById(name);
          if (getComputedStyle(el).opacity === '0') return false;
          const h = el.getBoundingClientRect();
          return box.left < h.right && h.left < box.right && box.top < h.bottom && h.top < box.bottom;
        });
        return { id: card.id, over: Math.round(body.scrollHeight - body.clientHeight),
          cue: getComputedStyle(card.querySelector('.foot .more')).display !== 'none', under };
      });
      for (const other of all) other.hidden = true;
      shown.hidden = false;
      window.cloudbase.markScrollable();
      return rows;
    });
    for (const row of prose) {
      // A card may run past its box where the screen has run out of room -- that is what the scroll
      // and the cue are for -- but not quietly, and not where there was room to fit it.
      if (row.over > 2 && !row.cue) {
        errors.push(`${row.id} hides ${row.over} px of prose with nothing to say so`);
      }
      if (row.over <= 2 && row.cue) {
        errors.push(`${row.id} promises more prose below than it has`);
      }
      if (row.under.length > 0) {
        errors.push(`${row.id} sits over the ${row.under.join(' and ')}, whose numbers ghost`
          + ` through the card`);
      }
    }
  } else {
    const seen = await page.evaluate(() => {
      const f = window.cloudbase.shipFrame();
      const panel = document.getElementById('need').textContent.trim();
      return { ...f, panel, hint: document.getElementById('hint').textContent.trim(),
        alt: document.getElementById('alt').textContent, day: document.getElementById('day').textContent,
        blind: window.cloudbase.world.blind };
    });
    const out = [seen.centre, seen.left, seen.right]
      .filter((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y)
        || Math.abs(p.x) > 1 || Math.abs(p.y) > 1);
    if (out.length > 0) {
      errors.push(`the aircraft is out of shot: ${JSON.stringify({ centre: seen.centre,
        left: seen.left, right: seen.right, out: out.length })}`);
    }
    // The glide computer, in words. Day 1 opens with 946 m in hand for a leg that costs 385, and
    // the panel used to call that a shortfall of 561 m.
    if (pose.name === 'cruise' && !/to spare/.test(seen.panel)) {
      errors.push(`the opening surplus reads "${seen.panel}"`);
    }
    // The line in the corner says how to fly -- unless the model itself says the eye is inside a
    // cloud, in which case what it has to say instead is that.
    const controls = pose.touch ? /^drag anywhere/ : /^arrow keys/;
    if (!controls.test(seen.hint) && seen.blind <= 0.5) {
      errors.push(`a ${pose.touch ? 'touch' : 'keyboard'} device is told "${seen.hint}"`);
    }
    console.log(`  ${seen.alt} m, day ${seen.day}, "${seen.panel}", ship at`
      + ` x ${seen.centre.x} y ${seen.centre.y}, tips ${seen.left.x}/${seen.right.x}`);
  }

  if (typeof pose.inCloud === 'number') {
    const seen = await page.evaluate(() => ({
      blind: window.cloudbase.world.blind,
      hint: document.getElementById('hint').textContent.trim(),
      pill: document.getElementById('caption').classList.contains('show')
        ? document.getElementById('caption').textContent.trim() : '',
      agl: window.cloudbase.state().agl,
    }));
    // The measurement, not the look: if the model does not believe the eye is in a cloud, the
    // white frame below is a bug in the renderer being photographed as a feature.
    if (pose.blindTo === undefined) {
      if (seen.blind < 0.9) {
        errors.push(`the model calls this frame only ${seen.blind.toFixed(2)} blind`);
      }
    }
    // The state line, which like blindness itself does not expire: while the model calls the eye
    // blind the bottom of the screen has to say the instruments are what you are flying on.
    if (!/^in cloud/.test(seen.hint)) errors.push(`the bottom line says "${seen.hint}"`);
    if (pose.blindTo === undefined) {
      if (!/variometer/.test(seen.pill)) {
        errors.push(`entering cloud left the player with "${seen.pill || 'no explanation'}"`);
      }
    }
    // Printed rather than asserted for the margin pose: what is on screen there is whatever the
    // eight-second caption happens to be, and the claim below is about the horizon, not the words.
    console.log(`  blind ${seen.blind.toFixed(2)} at ${Math.round(seen.agl)} m, pill "${seen.pill}"`
      + ` | ${settledWalk}s flown out`);
  }

  let knotSeen = null;
  if (typeof pose.knot === 'number') {
    knotSeen = await page.evaluate(([range, want]) => {
      const cb = window.cloudbase;
      const w = cb.world;
      const STANDS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      // Knots come and go with the sky, so this pose is a moment looked for rather than a number of
      // seconds hoped for: fly the day until some pocket of air holds `want` birds at once, and report
      // which moment that turned out to be. Two candidates are kept, because the frame is worth more
      // when it is making the game's actual claim -- birds marking lift that no cloud has marked --
      // and a knot under open sky is that claim. `bestSky` is that frame; `bestAny` is what the valley
      // could do at all, which a failed pose prints rather than hiding.
      let bestAny = null;
      let bestSky = null;
      let flown = 0;
      const cloudClear = (x, z) => {
        let near = Infinity;
        for (const c of w.sky.clouds) {
          if (c.opacity < 0.25) continue;
          near = Math.min(near, Math.hypot(x - c.x, z - c.z) - c.r);
        }
        return near;
      };
      for (let t = 0; t < 900; t += 1) {
        cb.step(1, false);
        flown += 1;
        for (const b of w.flock.air) {
          const mass = w.flock.mass(b);
          if (mass.n < 4) continue;
          // What makes this knot photographable is not how high the birds are but how much air there is
          // under the aircraft that has to look at them: the camera flies level with the ship, so the
          // knot and the eye have to be at about the same height, and on a day whose columns stand over
          // the ridge that leaves the frame to the ground. The first recording of this pose was the
          // aircraft at 29 m above a hillside, which is a picture of a hillside.
          let under = Infinity;
          for (const [dx, dz] of STANDS) under = Math.min(under, cb.ground(mass.x + dx * range, mass.z + dz * range));
          if (mass.alt - under < 150) continue;
          const here = { ...mass, under, clear: cloudClear(mass.x, mass.z) };
          if (bestAny === null || here.n > bestAny.n) bestAny = here;
          if (here.clear > 900 && (bestSky === null || here.n > bestSky.n)) bestSky = here;
        }
        if (bestSky !== null && bestSky.n >= want) break;
      }
      if (bestAny === null) return null;
      const best = bestSky !== null && bestSky.n >= want ? bestSky : bestAny;
      // Stand on the side of the column with least ground under it, and look back at the knot.
      const g = w.glider;
      let stand = null;
      for (const [dx, dz] of STANDS) {
        const x = best.x + dx * range;
        const z = best.z + dz * range;
        const under = cb.ground(x, z);
        if (stand === null || under < stand.under) stand = { x, z, under };
      }
      g.x = stand.x;
      g.z = stand.z;
      g.alt = best.alt;
      g.heading = Math.atan2(best.z - stand.z, best.x - stand.x);
      // The sentence about the birds is told once a day, and a judged frame whose whole subject is that
      // sentence has to be the frame that tells it. Re-arming is the placement's own claim -- this is
      // the first knot this flight has been near enough to notice -- and the distance and the height in
      // the caption are then computed by the model at this instant rather than written into the pose.
      w.birdsSaid = false;
      for (let i = 0; i < 6; i += 1) cb.step(0.2, false);
      cb.step(0.2, true);
      const p = cb.project(best.x, best.alt, best.z);
      return { n: best.n, alt: best.alt, clear: best.clear,
        shipAgl: g.agl, p, flown, vz: g.wAir, verts: cb.info().birdVerts };
    }, [pose.knot, pose.knotMin ?? 12]);
  }

  const shot = await page.screenshot({ type: 'png' });

  if (knotSeen !== null) {
    // What the flock paints, measured by taking it away. Every other way of asking -- count the dark
    // pixels where the birds should be -- depends on what is behind them, and a knot across a valley is
    // seen against hedgerows darker than a bird. So: the same camera, the same instant, the colony put
    // back on the ground, and the subtraction is the cue.
    const bare = await page.evaluate(() => {
      const w = window.cloudbase.world;
      for (const b of w.flock.birds) b.grounded = true;
      window.cloudbase.step(0, true);
      return window.cloudbase.info().birdVerts;
    });
    const bareShot = await page.screenshot({ type: 'png' });
    // Kept, because the tolerance below is derived from it: when a knot frame disagrees, the first
    // question is whether the flock moved or the subtraction is measuring something else.
    await page.screenshot({ path: path.join(SHOTS, 'knot-bare.png') });
    const foot = await compareGolden(page, shot, bareShot, { maxDiffFraction: 0 });
    knotSeen.bare = bare;
    knotSeen.footprint = foot.fraction;
    // The same subtraction against the stored baseline, which is what makes the frame comparable on a
    // machine that did not record it. The flock is two hundred triangles of about four pixels each, so
    // every one of them is edge, and two rasterizers do not agree where an edge's coverage crosses a
    // threshold: this pose measured 4.41 per cent of the frame on the box that recorded it and 1.93 per
    // cent on GitHub's runner, for a model state printed identically to the metre. A fixed tolerance
    // therefore has to be either loose enough to excuse a changed sky or tight enough to fail on
    // nothing but antialiasing. Asking the baseline how much room its own flock occupies says exactly
    // how much of the frame the birds can be painted over, and the check below allows that and nothing
    // else. Capped, so a flock that somehow smothered the valley could not excuse the valley.
    const stored = goldenFile(ROOT, pose.name);
    if (existsSync(stored)) {
      const against = await compareGolden(page, readFileSync(stored), bareShot, { maxDiffFraction: 0 });
      knotSeen.allowance = Math.min(0.06, Math.max(foot.fraction, against.fraction));
    }
  }

  if (pose.knot !== undefined) {
    if (knotSeen === null) {
      errors.push('fifteen minutes of a working sky, and no pocket of it held four birds in the air together');
    } else {
      const px = ((knotSeen.p.x + 1) / 2) * pose.width;
      const py = ((1 - knotSeen.p.y) / 2) * pose.height;
      if (knotSeen.n < 10) {
        errors.push(`the busiest pocket of air in the valley held ${knotSeen.n} birds, fewer than the 10`
          + ' that make a knot read as one thing rather than as several');
      }
      if (!Number.isFinite(knotSeen.p.x) || Math.abs(knotSeen.p.x) > 0.7
        || Math.abs(knotSeen.p.y) > 0.4) {
        errors.push(`the knot is projected at x ${knotSeen.p.x}, y ${knotSeen.p.y}, which is not inside`
          + ' the frame it is meant to be read in');
      }
      if (knotSeen.bare !== 0) {
        errors.push(`the colony was put back on the ground and ${knotSeen.bare} bird vertices are still drawn`);
      }
      if (knotSeen.footprint < 0.0008) {
        errors.push(`the whole flock changes ${(knotSeen.footprint * 100).toFixed(3)}% of this frame:`
          + ' it is simulated, painted, and not visible');
      }
      console.log(`  knot of ${knotSeen.n} at ${Math.round(knotSeen.alt)} m, ${Math.round(knotSeen.clear)} m`
        + ` from the nearest cloud, ship at ${Math.round(knotSeen.shipAgl)} m agl after looking`
        + ` ${knotSeen.flown} s for it, its middle at ${Math.round(px)},${Math.round(py)} px of`
        + ` ${pose.width}x${pose.height}, and the flock can be painted over`
        + ` ${((knotSeen.allowance ?? knotSeen.footprint) * 100).toFixed(2)} per cent of it; the flock paints`
        + ` ${(knotSeen.footprint * 100).toFixed(2)}% of the frame (${knotSeen.verts} vertices drawn),`
        + ` variometer ${knotSeen.vz.toFixed(1)} m/s`);
    }
  }

  if (pose.horizon !== undefined) {
    const hz = await horizonStep(page, shot);
    if (hz.step < pose.horizon[0] || hz.step > pose.horizon[1]) {
      errors.push(`the horizon in this frame is ${hz.step.toFixed(1)} levels of contrast at row`
        + ` ${hz.row}, outside the ${pose.horizon[0]}-${pose.horizon[1]} this pose is meant to hold`);
    }
    console.log(`  horizon ${hz.step.toFixed(1)} levels at row ${hz.row}`
      + ` (band ${pose.horizon[0]}-${pose.horizon[1]})`);
  }
  const baseline = goldenFile(ROOT, pose.name);
  if (recording) {
    console.log(`recorded ${path.relative(ROOT, writeGolden(ROOT, pose.name, shot))}`);
  } else {
    if (!existsSync(baseline)) {
      errors.push(`no baseline at tests/golden/${pose.name}.png -- record it with UPDATE_GOLDEN=1`);
    } else {
      const diff = await compareGolden(page, shot, readFileSync(baseline),
        { maxDiffFraction: 0.002 + (knotSeen?.allowance ?? 0) });
      if (diff.message !== null) {
        const where = path.join(SHOTS, `${pose.name}-diff.png`);
        mkdirSync(path.dirname(where), { recursive: true });
        await page.screenshot({ path: where });
        errors.push(`${diff.message}; this run written to ${path.relative(ROOT, where)}`);
      }
    }
  }
  console.log(`${errors.length === 0 ? 'ok  ' : 'FAIL'} ${pose.name.padEnd(14)}`
    + `${pose.width}x${pose.height}${pose.dsf ? `@${pose.dsf}x` : ''}`
    + `${pose.touch ? ' touch' : ''} -- ${pose.claim}`);
  for (const e of errors) console.error(`     ${e}`);
  if (errors.length > 0) failures.push(pose.name);
  await page.close();
}
await browser.close();

if (failures.length > 0) {
  console.error(`capture: ${failures.length} of ${POSES.length} poses failed: ${failures.join(', ')}`);
  process.exit(1);
}
console.log(`capture: ${POSES.length} poses painted and asserted`);
