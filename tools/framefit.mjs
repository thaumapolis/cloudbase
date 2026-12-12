/*
 * Where the aircraft lands on screens of every shape.
 *
 *   nix develop --command node tools/framefit.mjs
 *
 * `src/cam.js` decides the camera rig from a budget over angles; this turns that budget into the
 * numbers a person can check -- the ship's centre and both wingtips, in normalised device
 * coordinates, where +-1 is the edge of the frame. It projects with the same `perspective` --
 * the field of view `framing()` chooses for that shape, not a constant -- and the same `lookAt`
 * the renderer uses, so it cannot quietly disagree with what gets painted.
 *
 * Phone held upright is 0.46, held sideways 2.16, a desktop 16:9 is 1.78, a tall Android 20:9 is
 * 0.45. Every one of them has to hold the whole aircraft with room for a bank.
 */
import { perspective, lookAt, multiply } from '../src/mats.js';
import { CAM_ROLL, SPAN, framing } from '../src/cam.js';

const DEG = Math.PI / 180;
const NEAR = 12;
const FAR = 90000;

/**
 * The ship's own points, projected. `lateral` is across the wings, `vertical` up the fin; both are
 * rolled by `bankDeg` because that is what a bank does to them, while the frame rolls by
 * CAM_ROLL of it because that is what the camera does to the picture.
 */
export function frameFit(aspect, bankDeg = 0) {
  const f = framing(aspect);
  const eye = [-f.back, f.rise, -f.side];
  const aim = [f.ahead, f.aimRise, 0];
  const dx = aim[0] - eye[0];
  const dy = aim[1] - eye[1];
  const dz = aim[2] - eye[2];
  const fl = Math.hypot(dx, dy, dz);
  const proj = new Float32Array(16);
  const view = new Float32Array(16);
  const vp = new Float32Array(16);
  perspective(proj, f.fovy, aspect, NEAR, FAR);
  const up = rolledFor([dx / fl, dy / fl, dz / fl], bankDeg * DEG * CAM_ROLL);
  lookAt(view, eye, aim, up);
  multiply(vp, proj, view);
  const bank = bankDeg * DEG;
  const project = (lateral, vertical) => {
    const y = vertical * Math.cos(bank) - lateral * Math.sin(bank);
    const z = lateral * Math.cos(bank) + vertical * Math.sin(bank);
    const w = vp[3] * 0 + vp[7] * y + vp[11] * z + vp[15];
    const cx = vp[0] * 0 + vp[4] * y + vp[8] * z + vp[12];
    const cy = vp[1] * 0 + vp[5] * y + vp[9] * z + vp[13];
    return { x: cx / w, y: cy / w };
  };
  const centre = project(0, 0);
  const left = project(SPAN / 2, 0);
  const right = project(-SPAN / 2, 0);
  // `span` is what the wing costs across the *width* of the picture, so the two axes have to be
  // put on one scale: a normalised dy is a fraction of the height, and the height is width/aspect.
  // A banked wing stands up in the frame, where measuring only dx would report it as vanished.
  const span = Math.hypot(left.x - right.x, (left.y - right.y) / aspect) / 2;
  const tip = (q) => Math.max(Math.abs(q.x), Math.abs(q.y));
  return { rig: f, centre, left, right, span, reach: Math.max(tip(left), tip(right)) };
}

/** Kept local so the tool measures what `src/cam.js` says rather than importing its helper by
 *  accident: this is the same construction, and a drift between the two is the bug being watched. */
function rolledFor(forward, roll) {
  const r = [forward[2], 0, -forward[0]];
  const rl = Math.hypot(r[0], r[2]) || 1;
  r[0] /= rl;
  r[2] /= rl;
  const u = [forward[1] * r[2] - forward[2] * r[1],
    forward[2] * r[0] - forward[0] * r[2],
    forward[0] * r[1] - forward[1] * r[0]];
  const cc = Math.cos(roll);
  const ss = Math.sin(roll);
  return [u[0] * cc + r[0] * ss, u[1] * cc + r[1] * ss, u[2] * cc + r[2] * ss];
}

const VIEWPORTS = [
  ['phone up 390x844', 390 / 844],
  ['phone up 412x915', 412 / 915],
  ['tablet up 800x1280', 800 / 1280],
  ['square', 1],
  ['laptop 1440x900', 1440 / 900],
  ['monitor 16:9', 16 / 9],
  ['phone down 844x390', 844 / 390],
  ['ultrawide 21:9', 21 / 9],
];

if (process.argv[1].endsWith('framefit.mjs')) {
  console.log('viewport              aspect  back   side   ahead   centre x/y    tips x        span  reach');
  for (const bank of [0, 45]) {
    console.log(`--- bank ${bank} deg`);
    for (const [label, aspect] of VIEWPORTS) {
      const r = frameFit(aspect, bank);
      const n = (v) => v.toFixed(3).padStart(6);
      console.log(`${label.padEnd(20)} ${aspect.toFixed(2).padStart(5)} `
        + `${r.rig.back.toFixed(1).padStart(5)} ${r.rig.side.toFixed(1).padStart(6)} `
        + `${r.rig.ahead.toFixed(1).padStart(6)}  `
        + `${n(r.centre.x)}${n(r.centre.y)}  ${n(r.left.x)}${n(r.right.x)}  `
        + `span ${r.span.toFixed(3)} reach ${r.reach.toFixed(3)}`);
    }
  }
}
