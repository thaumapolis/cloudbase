/*
 * Where the aircraft lands on screens of every shape.
 *
 *   nix develop --command node tools/framefit.mjs
 *
 * `src/cam.js` decides the camera rig from a budget over angles; this turns that budget into the
 * numbers a person can check -- the ship's centre and both wingtips, in normalised device
 * coordinates, where +-1 is the edge of the frame. It projects with the same `perspective` -- the
 * field of view `framing()` chooses for that shape, not a constant -- and the same `lookAt`
 * the renderer uses, so it cannot quietly disagree with what gets painted.
 *
 * What is shared with the app is the rig, because a second copy of a law is a second law and the
 * two drift. What is written out again here is the *airframe*: the wing's own frame is rebuilt from
 * the same three angles `src/render.js` builds its model matrix from, independently of the camera
 * code, and the grazing angle below is measured off that mesh against the eye -- not read back from
 * `cam.js`. That is the pair worth checking against each other, because the angle a law solves for
 * is not the angle a frame shows until something projects it, and a hairline wing has gone unremarked
 * while every number in this file was inside its band.
 *
 * Phone held upright is 0.46, held sideways 2.16, a desktop 16:9 is 1.78, a tall Android 20:9 is
 * 0.45. Every one of them has to hold the whole aircraft with room for a bank, at the flight-path
 * angles the sailplane actually flies: a glide, level, and a climb.
 */
import { perspective, lookAt, multiply } from '../src/mats.js';
import { aimPoint, SPAN, WINGLET_TOP, WINGLET_Z, eyeOffset, framing } from '../src/cam.js';

const DEG = Math.PI / 180;
const NEAR = 12;
const FAR = 90000;

/**
 * The ship's own points, projected.
 *
 * `lateral` is across the wings and `vertical` up the fin, both in the airframe's own coordinates,
 * which are built here the way `src/render.js` builds them: the flight path at `gammaDeg`, the wing
 * rolled about it by `bankDeg` with positive bank putting the right wing down. The frame stays
 * level with the world, because that is what `levelUp` in `src/cam.js` does to the picture.
 *
 * @param {number} aspect @param {number} bankDeg @param {number} astern 0 for the chase eye, 1 for
 *   the look-back eye @param {number} gammaDeg flight-path angle, up positive
 */
export function frameFit(aspect, bankDeg = 0, astern = 0, gammaDeg = 0) {
  const bank = bankDeg * DEG;
  const f = framing(aspect, bank);
  const gamma = gammaDeg * DEG;
  // The berth exactly as `camAnchor` in `src/app.js` builds it, look-back included, and the same
  // lift the wing law asks for. The ship is at the origin and its heading is zero, which costs
  // nothing: every number below is a difference measured in the frame.
  const yaw = astern * Math.PI;
  const o = eyeOffset(f, bank, gamma, 0, yaw);
  const eye = [o.x, o.y, o.z];
  const aim = aimPoint(f);
  const dx = aim[0] - eye[0];
  const dy = aim[1] - eye[1];
  const dz = aim[2] - eye[2];
  const fl = Math.hypot(dx, dy, dz);
  const proj = new Float32Array(16);
  const view = new Float32Array(16);
  const vp = new Float32Array(16);
  perspective(proj, f.fovy, aspect, NEAR, FAR);
  const up = levelFor([dx / fl, dy / fl, dz / fl]);
  lookAt(view, eye, aim, up);
  multiply(vp, proj, view);
  const cg = Math.cos(gamma);
  const sg = Math.sin(gamma);
  // fwd, then the airframe's up, then the rolled wing and its normal -- the same four lines as the
  // glider block in `src/render.js`, which is the thing that gets painted.
  const fwd = [cg, sg, 0];
  const rr = [-fwd[2], 0, fwd[0]];
  const rlen = Math.hypot(rr[0], rr[1], rr[2]) || 1;
  const r1 = [rr[0] / rlen, rr[1] / rlen, rr[2] / rlen];
  const up0 = [r1[1] * fwd[2] - r1[2] * fwd[1], r1[2] * fwd[0] - r1[0] * fwd[2],
    r1[0] * fwd[1] - r1[1] * fwd[0]];
  const cb = Math.cos(bank);
  const sb = Math.sin(bank);
  const r2 = [r1[0] * cb - up0[0] * sb, r1[1] * cb - up0[1] * sb, r1[2] * cb - up0[2] * sb];
  const u2 = [r2[1] * fwd[2] - r2[2] * fwd[1], r2[2] * fwd[0] - r2[0] * fwd[2],
    r2[0] * fwd[1] - r2[1] * fwd[0]];
  const project = (lateral, vertical, chord = 0) => {
    const w = [vertical * u2[0] + lateral * r2[0] + chord * fwd[0],
      vertical * u2[1] + lateral * r2[1] + chord * fwd[1],
      vertical * u2[2] + lateral * r2[2] + chord * fwd[2]];
    const d = vp[3] * w[0] + vp[7] * w[1] + vp[11] * w[2] + vp[15];
    return {
      x: (vp[0] * w[0] + vp[4] * w[1] + vp[8] * w[2] + vp[12]) / d,
      y: (vp[1] * w[0] + vp[5] * w[1] + vp[9] * w[2] + vp[13]) / d,
    };
  };
  const centre = project(0, 0);
  // `r2` is built from `forward x world-up`, which is the aircraft's right, so the positive lateral
  // offset is the right tip. The names used to be the other way round, which no number here could
  // notice -- span and reach are symmetric -- and only mattered to whoever read `graze` next.
  const right = project(SPAN / 2, 0);
  const left = project(-SPAN / 2, 0);
  // The winglets' top corners. Rolled, the plate leans out across the picture and at a steep bank
  // its corner is further from the middle than the tip lying in the wing's own plane, so a `reach`
  // measured on the tips alone would call a frame that clips a winglet a good one.
  const wRight = project(WINGLET_Z, WINGLET_TOP);
  const wLeft = project(-WINGLET_Z, WINGLET_TOP);
  // How high the eye sits above the wing's own plane, in degrees, at whichever tip is seen most
  // edge-on. Positive is the sunlit top surface; near zero the whole wing is a hairline; negative
  // means the frame is under the wing looking up at the belly. Both tips lie in the plane and divide
  // the same numerator, so the further one -- longer line of sight -- goes dark first. The wing's
  // dihedral (render.js lifts the tip 0.55 m) is deliberately left out: it moves this by about a
  // degree, and it is the rig, not the airframe, that has to keep the angle honest.
  const grazeAt = (lateral) => {
    const tip = [lateral * r2[0], lateral * r2[1], lateral * r2[2]];
    const d = [eye[0] - tip[0], eye[1] - tip[1], eye[2] - tip[2]];
    const along = (d[0] * u2[0] + d[1] * u2[1] + d[2] * u2[2])
      / (Math.hypot(d[0], d[1], d[2]) || 1);
    return Math.asin(Math.max(-1, Math.min(1, along))) * 180 / Math.PI;
  };
  // How the frame itself leans, read off the horizon rather than off the basis that paints it:
  // two points 24 km out at the eye's own altitude both lie in the horizon plane, so the line
  // between them is the horizon as this basis would draw it. The frame does not roll, so this is
  // 0 at every bank and for both cameras, and `tests/framing.test.mjs` holds that band. No
  // magnitude above can make that check: a frame that rolls the world tips the horizon and the
  // wing together, which is how a 20 degree lean survived here for a whole project.
  //
  // They straddle the view direction, about 14 degrees either side of it, and that is load-bearing.
  // The first version put one of them due north and the other due east of the eye, which reads as
  // harmless until the aircraft is flown anywhere near north: a point 90 degrees off the line of sight
  // has no depth, and the projection divides by it. Measured at bank zero on a -13 degree glide, that
  // reported a horizon at -7.17 of a half-height -- not a place the frame has -- and the assertion it
  // fed, the one that says leveling brings the sky back, failed for a whole session about a camera that
  // was behaving.
  const far = (wx, wy, wz) => {
    const d = vp[3] * wx + vp[7] * wy + vp[11] * wz + vp[15];
    return { x: (vp[0] * wx + vp[4] * wy + vp[8] * wz + vp[12]) / d,
      y: (vp[1] * wx + vp[5] * wy + vp[9] * wz + vp[13]) / d };
  };
  const hd = [dx, 0, dz];
  const hl = Math.hypot(hd[0], hd[2]) || 1;
  hd[0] /= hl;
  hd[2] /= hl;
  const spread = 0.25;
  const ha = far(eye[0] + 24000 * (hd[0] + spread * hd[2]), eye[1],
    eye[2] + 24000 * (hd[2] - spread * hd[0]));
  const hb = far(eye[0] + 24000 * (hd[0] - spread * hd[2]), eye[1],
    eye[2] + 24000 * (hd[2] + spread * hd[0]));
  let lean = Math.atan2(hb.y - ha.y, (hb.x - ha.x) * aspect) * 180 / Math.PI;
  if (lean > 90) lean -= 180;
  if (lean <= -90) lean += 180;
  const [grazeRight, grazeLeft] = [grazeAt(SPAN / 2), grazeAt(-SPAN / 2)];
  // (Both tips lie in the wing's plane, so this pair is about which one goes dark first, not which
  //  one is named for it.)
  const graze = Math.abs(grazeRight) < Math.abs(grazeLeft) ? grazeRight : grazeLeft;
  // `span` is what the wing costs across the *width* of the picture, so the two axes have to be
  // put on one scale: a normalised dy is a fraction of the height, and the height is width/aspect.
  // A banked wing stands up in the frame, where measuring only dx would report it as vanished.
  const span = Math.hypot(left.x - right.x, (left.y - right.y) / aspect) / 2;
  const tip = (q) => Math.max(Math.abs(q.x), Math.abs(q.y));
  // The wing's own line in the picture, which is what a player reads as bank against a level
  // horizon. Signed like `bank`, so a basis that leaned the wrong way would show up here as a
  // bigger angle rather than a smaller one.
  let line = Math.atan2(right.y - left.y, right.x - left.x) * 180 / Math.PI;
  // A line, not an arrow: fold into (-90, 90] so the look-back frame, which draws the right tip on
  // the other side, reports a level wing as 0 rather than as 180.
  if (line > 90) line -= 180;
  if (line <= -90) line += 180;
  // Where the horizon sits, as a fraction of the frame's half-height. Its *lean* is one promise and
  // its *height* is another, and the second is the one that was broken: the eye is 30 m from the point
  // the frame pivots on, so an eye that moves with the bank lifts the whole picture -- horizon, clouds,
  // fields -- by about a degree per half metre travelled. Fixed here, whatever the bank:
  // `tests/framing.test.mjs` holds the spread across a bank sweep to a hair.
  // How much aircraft the frame actually gets, in the same units as `span` so the two divide.
  //
  // A sailplane is a plate 15 m across and 1.3 m front to back, so the frame's read is a question about
  // areas, not about the angle between two axes: the sunlit deck has to project enough pixels across,
  // and the fuselage has to project something other than a blob. Both were measured the hard way -- the
  // deck at 60 per cent of the semi-span covers 0.92 m there and 0.056 m of thickness, and the hull runs
  // from x = -3.5 to x = 3.32 -- and they are what a banked wing either arrives as or fails to.
  const S = SPAN * 0.3;
  const cHalf = 0.46;
  const t = 0.056;
  const deckA = project(S, t, -cHalf);
  const deckB = project(S, t, cHalf);
  const across = (a, b) => Math.hypot(b.x - a.x, (b.y - a.y) / aspect);
  const ux = (right.x - left.x);
  const uy = (right.y - left.y) / aspect;
  const ul = Math.hypot(ux, uy) || 1;
  // The deck's width measured square to the wing's own line in the picture, which is the only width a
  // player sees: measured along any other direction it grows with the bank without telling you anything.
  const band = Math.abs((deckB.x - deckA.x) * (uy / ul) - (deckB.y - deckA.y) / aspect * (ux / ul));
  const body = across(project(0, 0.3, -3.5), project(0, 0.3, 3.32));
  // As shares of the whole projected span, which is what a person compares them against: `span` above
  // is a half-span, so the divide happens here once rather than at every reader.
  const deckShare = band / (2 * span);
  const bodyShare = body / (2 * span);
  // `sideways` is the eye's offset along the ship's right, and it is now always zero: the ship's
  // heading is zero here, so nothing else contributes to the eye's z, and the eye is asked to stay on
  // the leg. It is printed rather than dropped because it is the quantity that was the bug.
  // The bearing the eye lies in, against the bearing the frame is allowed to look along. The answer is
  // the berth and nothing else: whatever the roll, the eye is on the unturned leg, so the frame cannot
  // yaw and the world cannot slide past the window when the ship rolls. The step this replaces put the
  // eye 14 m to the side at full bank and swung the view 28.6 degrees, which every band on this page
  // accepted as a good frame -- so the check is on the bearing itself, not on anything downstream.
  const expect = [-Math.cos(yaw), -Math.sin(yaw)];
  const seen = [o.x / f.back, o.z / f.back];
  const yawErr = Math.atan2(expect[0] * seen[1] - expect[1] * seen[0],
    expect[0] * seen[0] + expect[1] * seen[1]);
  return { rig: f, centre, left, right, span, graze, line, lean, horizonY: (ha.y + hb.y) / 2,
    reach: Math.max(tip(left), tip(right), tip(wRight), tip(wLeft)),
    sideways: o.z, deckShare, bodyShare,
    // The direction the picture looks in. Everything outside the aircraft is placed by this and
    // nothing else, so two banks agreeing here is the statement that rolling cannot move the world;
    // `yawErr` says where the eye lies, which is a weaker claim -- an eye may move along the sight
    // line all it likes and the sky will not notice.
    sight: [dx / fl, dy / fl, dz / fl],
    yawErr: yawErr * 180 / Math.PI };
}

/** The frame's up axis, squared with the line of sight: the same construction as `levelUp` in
 *  `src/cam.js`, kept local on purpose so a drift between the two shows up as a wrong number
 *  here rather than agreement by import.
 *
 *  A copy that is wrong the same way twice proves nothing, though, and this one was: it rolled
 *  the frame off the aircraft's left for as long as the camera rolled it, and every number here
 *  printed stayed inside its band while the wing drew past vertical. What holds it honest is the
 *  horizon band in `tests/framing.test.mjs`, which is a measurement of the painted frame and not
 *  an agreement between two copies. */
function levelFor(forward) {
  const r = [-forward[2], 0, forward[0]];
  const rl = Math.hypot(r[0], r[2]) || 1;
  r[0] /= rl;
  r[2] /= rl;
  return [r[1] * forward[2] - r[2] * forward[1],
    r[2] * forward[0] - r[0] * forward[2],
    r[0] * forward[1] - r[1] * forward[0]];
}

const VIEWPORTS = [
  ['phone up 390x844', 390 / 844],
  ['phone up 20:9', 9 / 20],
  ['tablet up 800x1280', 800 / 1280],
  ['square', 1],
  ['laptop 1440x900', 1440 / 900],
  ['monitor 16:9', 16 / 9],
  ['phone down 844x390', 844 / 390],
  ['ultrawide 21:9', 21 / 9],
];

if (process.argv[1].endsWith('framefit.mjs')) {
  console.log('viewport              aspect  back   rise  sideways  centre x/y'
    + '    tips x        span  reach  graze  horizon   line   deck%  body%  yaw err');
  // The whole control range at both ends, on the flight paths the days are flown at rather than the
  // trim table's, and both turn directions at 45 to show the turn law is symmetric -- the fixed berth
  // it replaces read a left bank and a right bank as two different pictures. The look-back rows are
  // the same question with the eye in front of the ship, which is where a lean written in the
  // camera's own axes rather than the airframe's lands on the wrong side.
  for (const [bank, gamma, astern] of [[0, 0, 0], [20, -5, 0], [45, -5, 0], [-45, -5, 0],
    [71.6, -5, 0], [20, 8, 0], [0, 0, 1], [45, -5, 1], [71.6, -5, 1]]) {
    console.log(`--- bank ${bank} deg, flight path ${gamma} deg, ${astern ? 'looking back' : 'looking ahead'}`);
    for (const [label, aspect] of VIEWPORTS) {
      const r = frameFit(aspect, bank, astern, gamma);
      const n = (v) => v.toFixed(3).padStart(6);
      console.log(`${label.padEnd(20)} ${aspect.toFixed(2).padStart(5)} `
        + `${r.rig.back.toFixed(1).padStart(5)} ${r.rig.rise.toFixed(1).padStart(6)} `
        + `${r.sideways.toFixed(1).padStart(9)}  `
        + `${n(r.centre.x)}${n(r.centre.y)}  ${n(r.left.x)}${n(r.right.x)}  `
        + `span ${r.span.toFixed(3)} reach ${r.reach.toFixed(3)}`
        + ` graze ${r.graze.toFixed(1).padStart(5)} horizon ${r.horizonY.toFixed(4)}`
        + ` line ${r.line.toFixed(1).padStart(5)}`
        + `  ${(100 * r.deckShare).toFixed(1).padStart(5)}%`
        + `  ${(100 * r.bodyShare).toFixed(1).padStart(5)}%`
        + `  ${r.yawErr.toFixed(2).padStart(6)}`);
    }
  }
}
