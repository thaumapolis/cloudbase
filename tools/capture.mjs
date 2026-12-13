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
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareGolden, goldenFile, writeGolden } from './golden.mjs';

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
  { name: 'incloud', width: 1440, height: 900, seconds: 8, inCloud: true,
    claim: 'inside a cumulus: no horizon, no ground, and the instruments saying what to do' },
];

for (const pose of POSES) {
  // `seconds` is required, not optional: a pose that does not say how far into the day it is has
  // no meaning, and passing undefined through to the model poisons the camera instead.
  if (!Number.isFinite(pose.seconds)) {
    throw new TypeError(`pose "${pose.name}" does not say how many seconds it is`);
  }
}

const pkg = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(process.env.PLAYWRIGHT_ENTRY).href : 'playwright');
const engine = pkg.chromium ?? pkg.default?.chromium;
const browser = await engine.launch();
const recording = process.env.UPDATE_GOLDEN === '1';
mkdirSync(SHOTS, { recursive: true });
const failures = [];

for (const pose of POSES) {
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
  if (pose.inCloud === true) {
    // Two seconds, no more: it is what the camera needs to catch up with the teleport, and the
    // pill that explains the situation says it for eight. Rendering each step is the point --
    // `world.blind` is measured by the frame that is painted, not by a hook.
    const settled = await page.evaluate(() => {
      const w = window.cloudbase.world;
      const t = [...w.sky.clouds]
        .sort((a, b) => b.opacity * (b.top - b.base) - a.opacity * (a.top - a.base))[0];
      const g = w.glider;
      g.x = t.x;
      g.z = t.z;
      g.alt = (t.base + t.top) / 2;
      for (let i = 0; i < 4; i += 1) window.cloudbase.step(0.5);
      window.cloudbase.shipFrame();
      return window.cloudbase.state();
    });
    // The frame is two seconds later than the pose's own launch, and saying so here keeps the
    // clock check above honest instead of merely satisfied.
    if (Math.abs(settled.t - (pose.seconds + 2)) > 1e-6) {
      errors.push(`the cloud pose ran to ${settled.t.toFixed(3)} s, not ${pose.seconds + 2} s`);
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

  if (pose.inCloud === true) {
    const seen = await page.evaluate(() => ({
      blind: window.cloudbase.world.blind,
      hint: document.getElementById('hint').textContent.trim(),
      pill: document.getElementById('caption').classList.contains('show')
        ? document.getElementById('caption').textContent.trim() : '',
      agl: window.cloudbase.state().agl,
    }));
    // The measurement, not the look: if the model does not believe the eye is in a cloud, the
    // white frame below is a bug in the renderer being photographed as a feature.
    if (seen.blind < 0.9) errors.push(`the model calls this frame only ${seen.blind.toFixed(2)} blind`);
    if (!/^in cloud/.test(seen.hint)) errors.push(`the bottom line says "${seen.hint}"`);
    if (!/variometer/.test(seen.pill)) {
      errors.push(`entering cloud left the player with "${seen.pill || 'no explanation'}"`);
    }
    console.log(`  blind ${seen.blind.toFixed(2)} at ${Math.round(seen.agl)} m, pill "${seen.pill}"`);
  }

  const shot = await page.screenshot({ type: 'png' });
  const baseline = goldenFile(ROOT, pose.name);
  if (recording) {
    console.log(`recorded ${path.relative(ROOT, writeGolden(ROOT, pose.name, shot))}`);
  } else {
    const { readFileSync, existsSync } = await import('node:fs');
    if (!existsSync(baseline)) {
      errors.push(`no baseline at tests/golden/${pose.name}.png -- record it with UPDATE_GOLDEN=1`);
    } else {
      const diff = await compareGolden(page, shot, readFileSync(baseline));
      if (diff !== null) {
        const where = path.join(SHOTS, `${pose.name}-diff.png`);
        mkdirSync(path.dirname(where), { recursive: true });
        await page.screenshot({ path: where });
        errors.push(`${diff}; this run written to ${path.relative(ROOT, where)}`);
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
