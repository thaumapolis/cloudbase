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
 *
 * The eye is re-derived here from `framing()` by the same arithmetic as `camAnchor` in `src/app.js`,
 * on purpose: the tool is meant to be able to disagree with the app. That is also its price -- a
 * change to the berth has to be made in both places or the check keeps passing on the old rig, and
 * the look-back rows in the table below are what a mismatch shows up in. What settled that question
 * for the last change was not this file either way but a photograph of three laws in both cameras.
 */
import { perspective, lookAt, multiply } from '../src/mats.js';
import { CAM_ROLL, SPAN, framing, sideFactor } from '../src/cam.js';

const DEG = Math.PI / 180;
const NEAR = 12;
const FAR = 90000;

/**
 * The ship's own points, projected. `lateral` is across the wings, `vertical` up the fin; both are
 * rolled by `bankDeg` because that is what a bank does to them, while the frame rolls by
 * CAM_ROLL of it because that is what the camera does to the picture.
 */
export function frameFit(aspect, bankDeg = 0, astern = 0) {
  const f = framing(aspect);
  const bank = bankDeg * DEG;
  // The berth exactly as `camAnchor` builds it, look-back included: the whole rig turns through
  // half a circle about the ship, which puts the eye over the right wing instead of the left, and
  // the side law is read from wherever the eye ended up.
  const yaw = astern * Math.PI;
  const side = f.side * sideFactor(bank * Math.cos(yaw));
  const eye = [-f.back * Math.cos(yaw) + side * Math.sin(yaw), f.rise,
    -f.back * Math.sin(yaw) - side * Math.cos(yaw)];
  const aim = [f.ahead * Math.cos(yaw), f.aimRise, f.ahead * Math.sin(yaw)];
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
  // How high the eye sits above the wing's own plane, in degrees, at whichever tip is seen most
  // edge-on. Positive is the sunlit top surface; near zero the whole wing is a hairline; negative
  // means the frame is under the wing looking up at the belly. Both tips divide the same numerator
  // -- the plane runs through the ship, so a tip's offset from it is zero -- and the further tip
  // divides it by the longer line of sight, so that is the one that goes dark first. The wing's
  // dihedral (render.js lifts the tip 0.55 m) is deliberately left out: it moves this by about a
  // degree, and it is the rig, not the airframe, that has to keep the angle honest.
  const wingUp = [0, Math.cos(bank), Math.sin(bank)];
  const grazeAt = (lateral) => {
    const tip = [0, -lateral * Math.sin(bank), lateral * Math.cos(bank)];
    const d = [eye[0] - tip[0], eye[1] - tip[1], eye[2] - tip[2]];
    const along = (d[1] * wingUp[1] + d[2] * wingUp[2])
      / (Math.hypot(d[0], d[1], d[2]) || 1);
    return Math.asin(along) * 180 / Math.PI;
  };
  const [grazeRight, grazeLeft] = [grazeAt(SPAN / 2), grazeAt(-SPAN / 2)];
  const graze = Math.abs(grazeRight) < Math.abs(grazeLeft) ? grazeRight : grazeLeft;
  // `span` is what the wing costs across the *width* of the picture, so the two axes have to be
  // put on one scale: a normalised dy is a fraction of the height, and the height is width/aspect.
  // A banked wing stands up in the frame, where measuring only dx would report it as vanished.
  const span = Math.hypot(left.x - right.x, (left.y - right.y) / aspect) / 2;
  const tip = (q) => Math.max(Math.abs(q.x), Math.abs(q.y));
  return { rig: f, centre, left, right, span, graze,
    reach: Math.max(tip(left), tip(right)) };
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
  console.log('viewport              aspect  back   side   ahead   centre x/y    tips x        span  reach  graze');
  // 28 degrees is where a rig that keeps the eye out to the left puts the eye in the wing's own
  // plane, so the table has to be able to show that bank and the one either side of it. The look-back
  // rows are the same question with the eye on the other side, which is the sign the first version
  // of the slide got wrong.
  for (const [bank, astern] of [[0, 0], [28, 0], [45, 0], [0, 1], [-28, 1], [45, 1]]) {
    console.log(`--- bank ${bank} deg, ${astern ? 'looking back' : 'looking ahead'}`);
    for (const [label, aspect] of VIEWPORTS) {
      const r = frameFit(aspect, bank, astern);
      const n = (v) => v.toFixed(3).padStart(6);
      console.log(`${label.padEnd(20)} ${aspect.toFixed(2).padStart(5)} `
        + `${r.rig.back.toFixed(1).padStart(5)} ${r.rig.side.toFixed(1).padStart(6)} `
        + `${r.rig.ahead.toFixed(1).padStart(6)}  `
        + `${n(r.centre.x)}${n(r.centre.y)}  ${n(r.left.x)}${n(r.right.x)}  `
        + `span ${r.span.toFixed(3)} reach ${r.reach.toFixed(3)}`
        + ` graze ${r.graze.toFixed(1).padStart(5)}`);
    }
  }
}
