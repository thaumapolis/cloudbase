/*
 * render.js -- WebGL2: the sky, the ground you can see, and the wings in between.
 *
 * Why WebGL2 rather than a canvas of painted polygons: this is a game about *depth*. The
 * question a pilot is answering every few seconds -- can I make that ridge, is that cloud over
 * lift, how much of the valley floor is left before I have to put it down -- is a spatial
 * question, and a flat picture of it would be a dashboard instead of a flight.
 *
 * Three passes, in this order, because that is the order that composes:
 *
 *   sky        a fullscreen gradient with the sun's low glow, no depth, dithered so a big
 *              clear sky does not come out in bands;
 *   terrain    a five-ring clipmap over the same heightmap the physics samples. The vertex
 *              shader does the same four bilinear taps `terrain.js` does, by hand, because a
 *              float texture cannot be filtered by hardware portably and two interpolations
 *              would put the ground in two places at once;
 *   clouds     billboards, sorted far to near, whose positions and brightness come from the
 *              convection in `sky.js`. Nothing here knows what a cloud looks like; it knows
 *              where the packets got to.
 *
 * Everything is drawn flat-shaded from procedural patterns -- no bitmap textures anywhere -- so
 * the picture is as crisp on a phone at 3x as on a desktop, which is the whole point: a blurry
 * landscape is the cheapest way to make a real simulation look like a toy.
 */
import { BLIND_ENVELOPE, CLOUD_VIS, SOLID_FLOOR, SOLID_SPAN, solid } from './sky.js';
import { MAP_SIZE, MAP_SAMPLES, FIELD, riverZ } from './terrain.js';
import { NEAR, lookAt, multiply, perspective } from './mats.js';
import { clamp } from './util.js';
import { TRAIL_FLOATS, TRAIL_VERTS, trailPx } from './trail.js';
import { BIRD_FLOOR, BIRD_FLOATS } from './birds.js';
import { WINGLET_TOP, WINGLET_Z } from './cam.js';


/**
 * Sky colours at the two places they matter: overhead, and in the band the terrain fogs into.
 *
 * Chosen by photographing eight pairs of these two colours at one frozen moment of one flight and
 * looking at the tiles. The pair before this put the sky between two cumuli at 156 of 255 against
 * the sunlit crown of one at 160 -- four levels, which is no separation at all, and is why a cloud
 * line that the geometry draws beautifully still read as grey smudges. It is now 129 against 159:
 * the piles stand off the sky, and the sky has a top and a floor.
 *
 * The horizon went the other way, from milky to cool, because the old one was bright enough that
 * the far ground and the air above it were the same brightness -- a landscape with no horizon in
 * it, only a colour that keeps going.
 */
/**
 * The backlit cumulus response: how much of the pile's own light is taken when the eye looks
 * towards the sun, and how wide off the sun's ray that reaches. Chosen by photographing four
 * candidates at one frozen instant -- see the BACKLIT term in FS_CLOUD for the measurement.
 */
const BACKLIGHT = 0.30;
const BACK_POW = 4.0;
const SKY_ZENITH = [0.045, 0.20, 0.45];
const SKY_HORIZON = [0.62, 0.72, 0.80];

// The airmass: one expression for what the sky looks like in a given direction, shared by the
// shader that paints the sky and the shader that fades the far ground into it.
//
// Two expressions for one thing have drawn a seam here before. The first was a colour: the terrain
// fogged to a cold `uHorizon` while the sky above it carried up to 34 per cent more red in the
// sun's azimuth, and every picture showed a pale band along the horizon line. Sharing a scatter
// function closed that, but it left the two shaders each *re-deriving* the sky's horizon band from
// the same uniforms -- and the sky kept one term for itself, an added forward glare that the far
// ground never received. Anything a probe then measures across the line is a dispute between two
// pieces of arithmetic that were only ever agreeing by hand.
//
// So there is nothing left to re-derive. The terrain fades onto `airMass(vd)`, the sky paints
// `airMass(d)`, and at the line those are the same call, so any remaining step is perspective.
// (Worth recording what did not work: a 37-unit step measured across that line turned out not to be
// the line at all but the base of a cloud bank thirty kilometres out, which is why a measurement
// like that has to say which object it is standing on before it can say anything about the sky.)
const GLSL_AIR = `
const vec3 WARM = vec3(1.34, 1.11, 0.86);
// The broad forward glare, in the sun's azimuth only.  Azimuthal rather than a dot with the sun
// itself so that the sky at its own line and the ground under that line are handed the same
// number: the sky's version is weighted by how low the ray is, and at the line that weight is one.
const float GLARE = 0.06;

// The lobe is written as (1 + cos)/2 raised to a power rather than as cos clamped at zero, and the
// reason is a line.  pow(max(cos, 0.0), 1.7) has an infinite slope where it meets its own clamp --
// ninety degrees from the sun, all the way up the sky -- and a ramp that starts at infinite slope is
// what an eye reads as a straight edge, wherever the ramp itself is.  observed 2026-12-17: the same
// clamp is why a frame banked forty-five degrees carried a pale line across the sky that turned with
// the aircraft.  A lobe with no corner in it is also the honest shape: scattering has none.
float forwardScatter(vec2 dirXZ, vec2 sunXZ) {
  vec2 sd = normalize(sunXZ + vec2(1e-5));
  return pow(0.5 + 0.5 * dot(normalize(dirXZ + vec2(1e-5)), sd), 3.5);
}

// The whole sky in the direction d, for the sun, zenith and horizon uniforms this shader already
// declares.  Below the line t clamps to zero and this returns the horizon band itself, which is
// exactly what the ground has to arrive at -- so the sky needs no special case under its own line.
//
// The wedge is weighted by lowness, not applied flat: pulling the whole sky toward the horizon
// colour washed the blue out of the top half of every picture.  What the wedge adds is the warm
// side, and only in the sun's azimuth -- on flat country with no cumulus that wedge is how you
// know which way you are going.
// Both height profiles start flat.  pow(t, 0.42) and 1 - pow(t, 0.55) are each flat-to-vertical at
// t = 0, which is the horizon, so together they put the steepest part of the whole sky gradient hard
// against the horizon line: a bright strip with a crisp outer edge, running along it, which is the
// thing a pilot then reads as a shoreline that is not there.  exp and a reciprocal both begin with a
// finite slope, and the same glow survives one to three degrees up instead of in the first pixel.
vec3 airMass(vec3 d) {
  float t = clamp(d.y, 0.0, 1.0);
  float fs = forwardScatter(d.xz, vec2(uSun.x, uSun.z));
  float low = 1.0 / (1.0 + pow(t / 0.22, 2.0));
  vec3 col = mix(uHorizon, uZenith, 1.0 - exp(-t / 0.26));
  col = mix(col, uHorizon * WARM, fs * low * 0.85);
  return col + vec3(1.0, 0.86, 0.66) * fs * fs * GLARE * low;
}`;

/**
 * What flying inside a cumulus does to a picture, shared by every pass that draws something at a
 * distance. `Sky.blindness` says how blind the eye is; this says what that looks like.
 *
 * There is no sun, no horizon and no ground inside a cloud -- only a diffuse grey that is a little
 * brighter on whichever side of you the sun is, because droplets scatter forward more than back and
 * the brightest part of a whiteout is always the side you are flying towards it from. The floor of
 * it is not white: an overcast interior reads as pale slate, and a pure 1.0 here burns the HUD's
 * contrast away and looks like a missing texture rather than like weather.
 */
const GLSL_BLIND = `
// The one visibility length, taken from CLOUD_VIS in sky.js so the two cannot drift.
const float BLIND_VIS = ${CLOUD_VIS.toFixed(1)};
// How far inside the drawn silhouette the blindness envelope sits, taken from sky.js for the
// same reason.
const float BLIND_ENVELOPE = ${BLIND_ENVELOPE.toFixed(2)};

//  How much of a pile's water counts as blocking the view: sky.js's own floor and span, so the
//  alpha of a shell and the blindness of the air inside it are the same answer to one question.
const float BLIND_FLOOR = ${SOLID_FLOOR.toFixed(2)};
const float BLIND_SPAN = ${SOLID_SPAN.toFixed(2)};

// How deep an eye sits inside ONE pile, in metres, or negative when it is outside it: the
// first-order distance to the envelope ellipsoid, (1 - Q) over the magnitude of its gradient,
// which is exactly what Sky.blindness asks -- with one cloud's axes instead of a loop over all
// of them.  Exact for a sphere, within a few per cent for the axes a cumulus actually has (2.2
// across over deep at the median, 2.8 at the worst), and it is what keeps the shader's idea of
// "am I in this cloud" from being a second opinion on a fact the model already reports.
//
// The cloud's vertex shader calls this per instance and passes it down: the answer depends on
// the eye and on the pile and on no particular point of the surface, so every vertex of a pile
// gets the same number and interpolation carries it across unchanged.
float depthInto(vec3 off, float across, float halfDeep) {
  float a2 = across * across;
  float b2 = halfDeep * halfDeep;
  float radial = off.x * off.x + off.z * off.z;
  float q = radial / a2 + (off.y * off.y) / b2;
  if (q >= 1.0) return -1.0;
  float grad = 2.0 * sqrt(radial / (a2 * a2) + (off.y * off.y) / (b2 * b2));
  // On the axis of a flat ellipsoid the gradient vanishes at the centre; there the nearest skin
  // is the half-depth, which is what sky.js says in the same case.
  return grad > 1e-9 ? (1.0 - q) / grad : halfDeep;
}

vec3 blindTint(vec3 dir, vec3 sun) {
  float toSun = pow(max(dot(dir, sun), 0.0), 2.2);
  return mix(vec3(0.82, 0.85, 0.89), vec3(0.99, 0.98, 0.95), toSun);
}

vec3 blindMix(vec3 col, vec3 dir, vec3 sun, float blind) {
  return mix(col, blindTint(dir, sun), clamp(blind, 0.0, 1.0));
}
`;

const VS_SKY = `#version 300 es
layout(location = 0) in vec2 aQuad;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uFwd;
uniform float uTanX;
uniform float uTanY;
out vec3 vDir;
void main() {
  vDir = normalize(uFwd + uRight * (aQuad.x * uTanX) + uUp * (aQuad.y * uTanY));
  gl_Position = vec4(aQuad, 0.999999, 1.0);
}`;

const FS_SKY = `#version 300 es
precision highp float;
in vec3 vDir;
uniform vec3 uSun;
uniform vec3 uZenith;
uniform vec3 uHorizon;
${GLSL_AIR}
uniform vec3 uWind;   // the wind the veil is stretched by: x, z, speed
uniform vec3 uEye;    // m -- the veil is a place in the world, so it is measured from one
uniform float uTime;
uniform float uBlind;   // Sky.blindness at the eye -- see GLSL_BLIND
${GLSL_BLIND}
out vec4 frag;
float grain(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(grain(i), grain(i + vec2(1.0, 0.0)), u.x),
             mix(grain(i + vec2(0.0, 1.0)), grain(i + vec2(1.0, 1.0)), u.x), u.y);
}
void main() {
  vec3 d = normalize(vDir);
  vec3 col = airMass(d);
  // Cirrus. A thermal afternoon hardly ever gives you a sky that is a pure gradient: two or three
  // times above the cumulus there is a veil of ice crystal dragged out along the wind, and it is
  // the difference between a sky and a painted backdrop.
  //
  // The ray is dropped onto a plane at the veil's own height -- the construction of a map
  // projection -- and every coordinate below is then metres of that place. That quotient is metres
  // of cloud per metre of screen, so it has to be divided by the width of a feature before it can
  // be a noise coordinate, and both numbers are named here because the bug was a unit: the constant
  // was 0.00004, which put every direction in the sky inside one noise cell. They all asked for the
  // same number, it came out at 0.17, the threshold asked for 0.48, and the veil drew nothing at
  // all -- a feature that shipped and has never once been on screen.
  //
  // What the fix left behind was worse than nothing, and it took two operator reports to see it. The
  // veil painted on its own, as grey (index.html with the veil's mix replaced by col = vec3(veil)),
  // was three blades and a dark gap: long, straight-edged, converging on the point below the nose,
  // swinging round as the aircraft turned. Reported twice -- "horizontal-ish lines that are supposed
  // to be a sky effect, but they turn with the airplane", and three weeks later "when the plane
  // tilts, the sky tilts with it". The frame provably does not roll: over the bank sweep, which holds
  // heading, flight-path angle, height and place and moves the roll alone, the sky band is identical
  // to the last grey level at minus and at plus 57 degrees (tools/sweep.mjs --axis bank, and the
  // gradient histogram in .tmp/orient.mjs). So whatever leaned carried its own orientation, and only
  // the veil has one -- the wind's.
  //
  // Two causes, and the second hid behind the first. Scale is the visible one: overhead the layer
  // is 7.1 km away, so a feature 2.6 km across covers a third of the sky, and the bilinear seam of a
  // noise cell that big is a straight line from horizon to horizon -- the sky showed the lattice,
  // not the weather. The previous attempt reduced the mask from 36 km cells to 3.5 km, still two
  // cells across the overhead footprint, the scale at which a seam is longest rather than the scale
  // at which it stops mattering. Feature sizes are therefore named in metres now, and they are
  // small: the sky is meant to hold dozens of streaks overhead. Six hundred metres rather than the
  // three hundred that first killed the seams, because an honest drop leaves most of the visible sky
  // on the far part of the layer, where three hundred metres falls under a pixel and the guard below
  // erases it, and a veil the player cannot see cannot be read for wind either.
  //
  // Small cells were necessary and not enough, because the cap that used to sit here held the layer
  // at 20 km, and a lattice never allowed to recede is never allowed to fade: the guard stayed near
  // 0.03 and bit nowhere, so the streaks were painted at full contrast all the way to the horizon.
  // Worse than loud, that -- at a capped radius the sampled place turns about the eye with the nose,
  // so the pattern rotated whole instead of sliding away toward the horizon. Rendering the mask bare
  // at four headings 60 degrees apart showed exactly one coherent set of blades per heading, each
  // swung round with the aircraft: the third report of the three, and the first time it was seen.
  const float VEIL_H = 8000.0;         // m -- the ice layer rides well above the cumulus tops
  const float STREAK_ACROSS = 600.0;   // m -- one ice-crystal streak, measured across the wind
  const float STREAK_ALONG = 1400.0;   // m -- the same streak dragged out along it
  const float PATCH_ACROSS = 800.0;   // m -- a patch of veil: a few streaks, and then clear air
  const float PATCH_ALONG = 3000.0;    // m
  vec2 wd = normalize(uWind.xy + vec2(1e-5));
  float along = 0.0;
  float across = 0.0;
  {
    // Where this ray meets the layer, in the world -- not merely which way it points. Taken from the
    // direction alone, d.xz / d.y, the lattice is centred on the aircraft's own ray cone and travels
    // with it like a rainbow: nothing in it ever slides past the nose, and a cirrus pinned to you
    // that way reads as paint on a window. The eye is what makes 8 km of air stand still.
    //
    // The drop is the plain one, and the layer recedes without limit toward the horizon, where the
    // resolution guard below lets the detail go to haze. It used to be capped smoothly at 20 km --
    // tanh rather than min, so that a threshold's boundary, which is a contour of the threshold and
    // not a cloud, could not become a feature. The measurement behind that was taken when the cells
    // were 3.5 km across: it found the uncapped lattice reaching the guard's ceiling of 0.25 noise
    // units per pixel 250 px above the horizon line, 6.6 degrees of elevation, in a rig that sees
    // through about 24 degrees, so an honest drop would leave no veil anywhere in the picture. At
    // 300 m cells it does not: measured off the mask painted as grey, the honest drop keeps the
    // veil across the top of the sky and lets go of the lower third, which is where the blades were.
    float fall = (VEIL_H - uEye.y) / max(d.y, 0.02);
    // Drift the place rather than the coordinates, so every read below shares one drift in metres.
    // It used to be divided by a cell size, twice, which is how the unit above came to hide here.
    vec2 m = uEye.xz + d.xz * fall - wd * (uTime * uWind.z);
    along = dot(m, wd);
    across = dot(m, vec2(wd.y, -wd.x));
  }
  // Streaks are stretched 7 parts to 3, which is a judgement taken off the frames rather than out
  // of a book: at 10 to 3 the veil read as rain in the part of the sky where the wind runs along the
  // sight line, and at 1.5 to 1 it stopped reading as anything the wind had done to the air.
  vec2 q = vec2(across / STREAK_ACROSS, along / STREAK_ALONG);
  // A warp read off a coarser, differently offset lattice bends the boundaries between streaks.
  // Bilinear noise has straight cell seams; without this the bent streaks unroll into rulers again.
  q += (vec2(vnoise(q * 0.31 + 2.7), vnoise(q * 0.31 + 8.3)) - 0.5) * 0.9;
  // How big the lattice is on the screen: length(fwidth(q)) is noise units per pixel. Wherever a
  // cell falls under a few pixels its detail beats against the pixel grid instead of averaging into
  // the blue, and each octave still lets go at its own scale -- under eight pixels it starts to go
  // and by four it is gone. The sum renormalises the read so the layer keeps its colour while it
  // loses its detail, and is then multiplied back in, because a renormalised ratio has no amplitude
  // left to fade on its own: without that product the veil holds full contrast to the last octave
  // and snaps off along a contour, which is the mistake the retired cap was invented to avoid. It is
  // this guard, not a hand-drawn cutoff, that decides how low the veil may go.
  float cells = length(fwidth(q));
  float w0 = 0.82 * (1.0 - smoothstep(0.12, 0.25, cells));
  float w1 = 0.15 * (1.0 - smoothstep(0.12, 0.25, cells * 2.7));
  float w2 = 0.03 * (1.0 - smoothstep(0.12, 0.25, cells * 6.1));
  float sum = w0 + w1 + w2;
  // The wide threshold band is deliberate: a cirrus edge has no edge, and a narrow one made every
  // patch a hard scrape across the blue.
  float veil = sum * smoothstep(0.40, 0.95,
    (vnoise(q) * w0 + vnoise(q * 2.7 + 5.3) * w1 + vnoise(q * 6.1) * w2) / max(sum, 1e-4))
    * smoothstep(0.02, 0.16, d.y)
    * (0.30 + 0.70 * smoothstep(2.0, 7.0, uWind.z));
  // How much of the layer is there at all. A veil drawn wherever the wind blows is a fan with every
  // spoke intact, and an evenly spoked fan is a drawing rather than a sky: ice comes and goes in
  // patches, and the gaps are what make the streaks read as weather rather than as texture.
  vec2 deckQ = vec2(across / PATCH_ACROSS, along / PATCH_ALONG);
  float deck = vnoise(deckQ) * 0.72 + vnoise(deckQ * 1.7 + 11.7) * 0.28;
  veil *= smoothstep(0.34, 0.78, deck) * (1.0 - smoothstep(0.12, 0.34, length(fwidth(deckQ))));
  // Ice crystal scatters everything, so a veil is the same colour as the sky behind it and merely
  // lighter -- lifting the blue rather than mixing white into it keeps the patches aloof instead of
  // foggy, which is the difference between a high veil and weather closing over.
  //
  // The weight was priced by eye, and the note here used to say it had been priced by the standard
  // deviation of a clear patch of sky. Measured over the patch at the top left of the cruise frame,
  // that claim is backwards: switching the veil off gives mean 148.59 and SD 16.60 grey levels, and
  // this line gives 153.60 and 16.35. A veil *smooths* the airmass -- it fills the dark part of the
  // gradient in faster than it adds structure -- so SD under-prices it, and the number of grey
  // levels it lifts the blue is the honest one. Left on the record because a plausible measurement
  // that points the wrong way is what kept the old weight where it was.
  //
  // Nor does either statistic see the blades: measured over three sky patches of the same cruise,
  // the capped lattice and the honest one agree to within 0.9 grey levels of mean and 0.2 of SD,
  // because a veil trades coverage against strength and the two products land in the same place. The
  // weight went from 0.26 to 0.40 with the honest drop, to keep a wind legible in a sky where the
  // guard is now allowed to let go of the lower third. The frames and not the statistics are what
  // show any of this: the four skies this was chosen between were each looked at, at native size.
  col = mix(col, col * 1.16 + vec3(0.08, 0.09, 0.11), veil * 0.40);
  float s = max(dot(d, uSun), 0.0);
  // The disc and its inner glare -- the sky's alone, because nothing on the ground is ever
  // along the same ray as the sun. Everything about the airmass itself is in airMass now.
  col += vec3(1.0, 0.86, 0.66) * (pow(s, 2200.0) * 6.0 + pow(s, 30.0) * 0.34);
  col = blindMix(col, d, uSun, uBlind);
  col += (grain(gl_FragCoord.xy) - 0.5) / 255.0;
  frag = vec4(col, 1.0);
}`;

const VS_TERRAIN = `#version 300 es
layout(location = 0) in vec2 aCell;
uniform mat4 uVP;
uniform vec2 uOrigin;
uniform float uCell;
uniform sampler2D uHeight;
uniform float uTexel;
out vec3 vWorld;
out vec3 vNormal;
out float vDist;
out vec3 vView;
uniform vec3 uCam;
float hAt(vec2 xz) {
  vec2 uv = xz / ${MAP_SIZE.toFixed(1)} + 0.5;
  vec2 g = clamp(uv * ${MAP_SAMPLES}.0 - 0.5, vec2(0.0), vec2(${(MAP_SAMPLES - 1.001).toFixed(3)}));
  vec2 i = (floor(g) + 0.5) * uTexel;
  float a = textureLod(uHeight, i, 0.0).r;
  float b = textureLod(uHeight, i + vec2(uTexel, 0.0), 0.0).r;
  float c = textureLod(uHeight, i + vec2(0.0, uTexel), 0.0).r;
  float e = textureLod(uHeight, i + vec2(uTexel), 0.0).r;
  vec2 f = fract(g);
  return mix(mix(a, b, f.x), mix(c, e, f.x), f.y);
}
void main() {
  vec2 xz = uOrigin + aCell * uCell;
  float y = hAt(xz);
  // How far apart to tap the heightmap for the normal, and it cannot simply be the ring's own
  // cell. Two neighbouring rings then disagree about the same patch of ground along the line where
  // they meet, and on rolling farmland that disagreement is a pale band tracing the square ring
  // boundary across the middle distance -- two of them were in every picture this project ever
  // took, at the 1.6 km and 3.2 km boundaries. What scale a normal needs is a property of the eye,
  // not of the mesh, so take the larger of the cell and a sixteenth of the distance to the eye: at
  // a boundary between cell c and cell 2c, which sits at 32c, that lands on 2c for both sides --
  // the coarser ring's own cell -- so the two halves of the line finally compute the same normal,
  // and the far rings still cannot shade detail their vertices have nowhere to put.
  float e = max(uCell, length(vec3(xz.x, y, xz.y) - uCam) / 16.0);
  float hl = hAt(xz - vec2(e, 0.0));
  float hr = hAt(xz + vec2(e, 0.0));
  float hd = hAt(xz - vec2(0.0, e));
  float hu = hAt(xz + vec2(0.0, e));
  vNormal = normalize(vec3(hl - hr, 2.0 * e, hd - hu));
  vWorld = vec3(xz.x, y, xz.y);
  vDist = length(vWorld - uCam);
  vView = vWorld - uCam;
  gl_Position = uVP * vec4(vWorld, 1.0);
}`;

const FS_TERRAIN = `#version 300 es
precision highp float;
in vec3 vWorld;
in vec3 vNormal;
in float vDist;
in vec3 vView;
uniform vec3 uSun;
uniform vec3 uHorizon;
uniform vec3 uZenith;      // the ground fades onto the sky, so it needs the sky's two endpoints
uniform vec2 uField;        // the airfield
uniform float uFieldDir;    // runway bearing
uniform vec4 uShadow[12];   // x, z, radius, strength -- the ground each cloud is darkening
uniform int uShadowCount;
uniform vec3 uMark;         // x, z, 1.0 when a turnpoint is on the ground below
uniform float uBlind;       // Sky.blindness at the eye -- see GLSL_BLIND
uniform float uReach;       // m -- how far the clip rings reach from the eye
${GLSL_BLIND}
out vec4 frag;

float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 fw = fract(p);
  vec2 u = fw * fw * (3.0 - 2.0 * fw);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
// The tones of lowland England from a kilometre up: the oilseed rape that is the loudest field in
// any May, lea, barley, stubble, arable green, pasture, bare ground, and the two dark fields --
// beet and maize stubble -- that read as holes in the patchwork.  They are a family, not a
// rainbow: the range went up on 2026-12-14 because every field at 1.06 of full green, mixed 50 per
// cent toward its parish, came out one muddy olive and the valley read as a painted floor.  The
// extremes are rare on purpose (rape 9 per cent of fields, the dark pair 16 per cent together) so
// the eye still reads a parish before it reads a field.
// The mean of that palette.  A parish wants to say something about its soil, and the way to say it
// without rewriting every field is to multiply by a crop tone divided by this: the average country
// is then left exactly as bright as it was, and only the family relationship changes.
const vec3 CROP_MEAN = vec3(0.470, 0.454, 0.254);
vec3 crop(float h) {
  if (h < 0.07) return vec3(0.700, 0.620, 0.240);   // oilseed rape, still in flower
  if (h < 0.16) return vec3(0.575, 0.430, 0.255);   // barley going yellow
  if (h < 0.26) return vec3(0.330, 0.395, 0.195);   // pasture, grazed short
  if (h < 0.34) return vec3(0.430, 0.300, 0.190);   // stubble burnt off, bare earth
  if (h < 0.44) return vec3(0.505, 0.520, 0.285);   // lea, going to seed
  if (h < 0.53) return vec3(0.620, 0.575, 0.360);   // wheat stubble, pale
  if (h < 0.62) return vec3(0.245, 0.350, 0.175);   // aftermath regrassed
  if (h < 0.70) return vec3(0.300, 0.380, 0.135);   // maize, still growing
  if (h < 0.78) return vec3(0.530, 0.480, 0.360);   // potatoes, haulm dead
  if (h < 0.86) return vec3(0.390, 0.445, 0.230);   // hay, cut and drying
  if (h < 0.94) return vec3(0.540, 0.500, 0.375);   // set-aside, dry and pale
  return vec3(0.115, 0.180, 0.125);                 // conifer plantation, blue-green and dark
}
// The crops a WHOLE parish goes to.  A tenant who puts all his land into oilseed rape is a fact
// about England and the reason the country is navigable from the air; a parish of set-aside is not
// a thing that exists, and a parish of potatoes is not a thing either -- both are grown on a few
// fields by whoever has the contract, and a parish of conifer plantation is a decision the
// Forestry Commission made about ground nobody could plough, which the woods below already paint.
// Drawing a monoculture from the whole palette is what laid slabs a parish wide across the middle
// distance: the palest three of the eleven tones are the colour of concrete, at 27 per cent of
// parishes, and the darkest -- conifer, at 0.115 -- half as bright again as the mixed parish it
// replaced, which put a shaded near field at 36 of 255 where the baseline had 69.  These five are
// the crops a parish puts all of its land into.
vec3 monoculture(float h) {
  if (h < 0.20) return vec3(0.700, 0.620, 0.240);   // oilseed rape
  if (h < 0.40) return vec3(0.575, 0.430, 0.255);   // barley
  if (h < 0.60) return vec3(0.505, 0.520, 0.285);   // lea
  if (h < 0.80) return vec3(0.620, 0.575, 0.360);   // wheat
  return vec3(0.300, 0.380, 0.135);                 // maize
}
// How wide a field is at this point, in metres, on each of the two axes.  Two decisions, because
// the landscape made two.  A parish enclosed at one moment at one scale -- medieval 120 m or
// post-war 270 m -- and then, inside the parish, a block of 820 m is either strips or paddocks:
// a ploughman with a short ox makes narrow long fields, a man with a steam tractor makes squares,
// and the two were surveyed by different people who never spoke to each other.
//
// One number per parish was the lattice that still read as generated: every field in view the same
// size, and the sizes lined up across the whole landscape. Blocks whose periods cannot coincide
// break that, and a strip running one way next to a strip running the other way is the cheapest
// possible proof that somebody decided this.  The upper end of the parish range used to be three
// hundred and thirty metres, and at nine hundred metres over flat ground that is a diamond ninety
// pixels across with nothing inside it -- the near field of every phone frame.
vec2 fieldScale(vec2 r) {
  float fscale = mix(120.0, 270.0, hash(floor(r / 1900.0) + 12.9));
  vec2 block = floor(r / 820.0);
  float strips = step(0.55, hash(block + 41.0));
  float along = step(0.5, hash(block + 17.0));
  // Not as extreme as the history: 0.42 against 2.1 made a block boundary into a staircase of dark
  // segments where two lattices of very different period crossed, and the landscape gained a set of
  // black motorway junctions every 820 m. These still read as strips beside paddocks.
  vec2 sg = mix(vec2(0.68, 1.50), vec2(1.50, 0.68), along);
  return fscale * mix(vec2(1.0), sg, strips);
}

// How much of this point is hedge: three to nine metres of dark green along a field boundary,
// and nothing at all where the boundary was pulled down to make one big field.  The removal
// belongs to the line rather than to whoever asks about it, so a hedge that is not there cannot
// cast a shadow either.  Metres throughout: a hedge is the width the hedge is, whatever the field
// beside it happens to measure. It used to be asked as a fraction of the field -- up to 0.032, so
// 14 m either side on a big one -- and at a hundred and eighty metres the map was a grid of dark
// channels wide enough to be lanes.
/**
 * How much of a wobble of this wavelength the pixel is allowed to keep.
 *
 * A fixed frequency written in the world is a frequency nobody sampled. Once a pixel spans a
 * decent fraction of the wave, the one value it draws is a lottery, and a lottery of greens looks
 * like sand: the band of ground above the airfield, four or five kilometres out, was speckled with
 * exactly that on 2026-12-18. The amplitude is what has to fall, so that what is left is the mean
 * the pixel should have averaged rather than a sample it was never entitled to take.
 */
float keep(float metres, float px) {
  return 1.0 - smoothstep(0.25 * metres, 0.55 * metres, px);
}

float hedgeCoverage(vec2 q) {
  vec2 g = fieldScale(q);
  float edge = min(min(fract(q.x / g.x), 1.0 - fract(q.x / g.x)) * g.x,
                   min(fract(q.y / g.y), 1.0 - fract(q.y / g.y)) * g.y);
  float halfw = mix(1.6, 4.2, hash(floor(q / g) + 3.1));
  // The outer stop used to be 1.7 times the half-width, so a four-metre hedge was already fading
  // at two and still fading at fourteen: with the headland and the cast fringe on top of it, every
  // boundary ate some thirty metres of a one-to-two-hundred-metre field, and a native-pixel crop
  // of the middle distance on 2026-12-18 showed a quilt of soft ribbons with a bright square left
  // in the middle. A hedge is a hedge: it stops a little past itself, by about a pixel.
  return (1.0 - smoothstep(halfw * 0.6, halfw * 1.15 + fwidth(edge), edge))
       * step(0.17, hash(floor(q / g).yx + 7.3));
}

${GLSL_AIR}

void main() {
  vec2 P = vWorld.xz;
  float slope = 1.0 - vNormal.y;

  // Metres of ground behind one pixel, here.  Everything below is decided by that rather than by
  // distance, because being legible is a property of the image and not of the map: the same
  // hedgerow is crisp at two kilometres in level flight and gone at two hundred in a steep turn.
  float px = max(fwidth(P.x), fwidth(P.y));
  // The two finest things in the landscape are both boundary features: a hedge three to nine
  // metres wide, and the strip at the edge of each field that a tractor turns on. They are the
  // first to pass what a pixel can hold, so they retire on one gate. Below about a pixel and a
  // half of ground a hedge is no longer a hedge, it is a grey wash, and letting it alias is what
  // turned the middle distance into a screen door.
  float near = 1.0 - smoothstep(4.0, 9.0, px);

  // Two rotated grids.  One is the patchwork with its hedgerows; the other is a kilometre of
  // parish that decides whether the patchwork is even allowed -- orchard, heath, common.  The
  // rotation matters, but the warp matters more.  Boundaries were laid along drains and
  // droveways over four centuries and never redrawn to a survey, so they bend; an unwarped grid
  // is precisely what reads as graph paper from nine hundred metres.
  float ca = 0.932, sa = 0.362;
  // Two wavelengths of warp, and the short one is the one that matters. A smooth map is locally
  // affine, and a lattice taken through a locally affine map is still a lattice: with only the
  // valley-scale bend, the patchwork under the camera came out as graph paper however far the
  // parishes drifted. Boundaries wiggle on a scale of a few hundred metres -- a drain, a track,
  // the stream that was there first -- so that is the scale they have to bend at.
  vec2 W = P + (vec2(vnoise(P * 0.00040 + 3.7), vnoise(P * 0.00040 + 19.1)) - 0.5) * 1500.0
             + (vec2(vnoise(P * 0.00210 + 5.3), vnoise(P * 0.00210 + 27.9)) - 0.5) * 190.0;
  vec2 R = vec2(W.x * ca + W.y * sa, -W.x * sa + W.y * ca);
  vec2 parishCell = floor(R / 1900.0);
  float parish = hash(parishCell);
  vec2 g = fieldScale(R);
  vec2 cell = floor(R / g);
  // Where inside its own boundary a field is.  The edge distance is in metres, because the
  // hedgerow, the headland and the cast shadow are all things of a fixed width on the ground, and
  // because the field's own axes are no longer the same length as each other.
  vec2 f = fract(R / g);
  float edge = min(min(f.x, 1.0 - f.x) * g.x, min(f.y, 1.0 - f.y) * g.y);
  // Parish SOIL, not parish colour.  Every field in a parish shares ground, drainage and four
  // centuries of the same tenants, and until 2026-12-19 that was said by mixing the fields toward
  // one tone -- 0.34 of the way for two thirds of parishes and 0.74 for the rest, with two further
  // land uses laid on at 0.6 and 0.5 as flat plates.  Ablating the whole parish block on the cruise
  // frame changes 42 per cent of its pixels and the picture underneath them: the two-to-five
  // kilometre band, where a field is ten to thirty pixels across and its hedgerow has already
  // retired, came out as a soft grey stain because the mix had taken the difference between
  // neighbouring crops with it.  A tint multiplies, so that ratio survives: the parish still reads
  // as a region, and the mosaic inside it reads as fields.  Orchard, heath and common -- the ground
  // that was never the patchwork -- are biases on the same terms rather than plates.
  // Bounded, and the two statements do not stack.  Multiplying a soil tint by a land-use tint is
  // how this read for a week: a parish whose hash happened to land on conifer plantation and whose
  // land use happened to be heath came out at 0.52 of the light of the parish next door, and the
  // cruise frame showed the result as a dark slab a parish wide with soft blotches inside it.  A
  // parish makes ONE statement about itself, and none of them is strong enough to be a slab.
  vec3 bias = mix(vec3(1.0), clamp(crop(parish) / CROP_MEAN, 0.72, 1.30), 0.30);
  // Orchard, heath and common -- the ground that was never the patchwork -- stands in place of the
  // soil rather than on top of it, because land use is the louder fact about a field than soil is.
  bias = mix(bias, vec3(0.80, 0.87, 0.74), step(0.78, parish));
  bias = mix(bias, vec3(1.14, 1.11, 1.05), step(parish, 0.10));
  // A third of parishes have all gone to one crop, which is a place you can say you are over.
  float mono = step(0.66, parish);
  vec3 col = mix(crop(hash(cell)), monoculture(parish), mono) * bias;
  // What one pixel of ground averages to once the fields in it are smaller than the pixel -- the
  // mean of the parish rather than one of its fields.  This used to be crop(parish), an arbitrary
  // single tone for an arbitrary single parish, and the middle distance showed the result as slabs
  // a kilometre and a half wide of one colour, including pale grey-tan ones that read as concrete
  // laid on the land.  A mixed parish averages to the palette under its own soil; a monoculture
  // averages to the crop it is, which is the same colour its near-field self already is.
  vec3 farTone = mix(CROP_MEAN, monoculture(parish), mono) * bias;
  // Soil, dryness and the wet corner at the bottom of each field, on a scale of eighty metres, and
  // a hundred and sixty metres of it on top: a field is never one colour, and it is the flat square
  // that reads as a quilt -- muting the palette between neighbours cannot fix a shape with nothing
  // inside it.
  // Both are mixed against the flat they would become, so the amplitude retiring is the pattern
  // averaging out rather than the ground losing a fifth of its light.
  col *= mix(1.0, 0.92 + 0.16 * vnoise(P * 0.0125), keep(80.0, px));
  col *= mix(1.0, 0.94 + 0.13 * vnoise(P * 0.0042 + 11.7), keep(160.0, px));
  // What is growing is not uniform across a field. A crop goes in in loads, the mix changes
  // between years, and the corner that drains badly stays a darker green right into autumn. From
  // nine hundred metres this is the difference between a field and a painted square, and a
  // painted square is the one thing a landscape of ten thousand separate decisions never looks
  // like. A quarter of the fields are shown being a different crop from themselves.
  // The patch's own wavelength, in metres: the noise runs 2.6 cells across a field, so this is the
  // field over 2.6 -- finer than the fields, which is why it has to retire before they do.
  // Which way the driver started, needed twice: by the rows below, and by the loads of crop here.
  float rdirA = hash(cell + 1.7) * 3.14159;
  vec2 rdir = vec2(cos(rdirA), sin(rdirA));
  // What is growing is not uniform across a field: a crop goes in in loads, the mix changes between
  // years, and the corner that drains badly stays a darker green into autumn.  It is elongated
  // along the cultivation because that is the way a load is driven and a wet corner is ploughed --
  // forty-six metres across, a hundred and seventy along -- and the offset by cell means a load is
  // cut off by the hedge rather than straddling it.  Round blobs of an unrelated crop at half
  // strength, which is what this was, are the single thing in the near field that reads as a smear
  // on the lens rather than as a field: the same geometry read as smudges at every distance.
  vec2 loadUV = vec2(dot(R, rdir) / 170.0, dot(R, vec2(-rdir.y, rdir.x)) / 46.0) + cell * 1.7;
  col = mix(col, crop(hash(cell + 5.9)),
    smoothstep(0.50, 0.84, vnoise(loadUV)) * 0.32 * keep(46.0, px));
  // The headland: the strip at the edge the tractor turns on, cut to stubble and always a shade
  // paler and drier than the middle of the field. It is also what makes a boundary read as two
  // fields meeting rather than as one field with a line drawn on it.
  // Twelve metres of it was a tractor turning on a five-metre verge, and the rest was the hedge's
  // own soft edge doing the same job twice more.
  // Nine metres of pale strip with no gate at all until 2026-12-19: at twenty metres of ground
  // behind a pixel, whether a pixel lands on it is a lottery, and a lottery of pale pixels is what
  // crawled across the middle distance as the ship moved.
  col = mix(col, crop(hash(cell + 9.4)), (1.0 - smoothstep(2.0, 7.0, edge)) * 0.34 * near);

  // Hedgerows.  A third of them have been pulled down to make one big field, and the rest are
  // between three and nine metres wide -- an enclosure history rather than a tiling, so no two
  // kilometres of it repeat.  Dark green rather than black, because a black lattice at this
  // height is a chessboard.
  float ink = hedgeCoverage(R);
  ink *= near;
  col = mix(col, vec3(0.135, 0.205, 0.125), ink * 0.40);
  // A hedge is laid, and every thirty metres or so a hawthorn has been left to grow out of it.
  // From nine hundred metres the difference between that and a drawn line is the whole
  // difference between a hedge and a lattice: the same dark green, broken on a twenty-two metre
  // scale, reads as something that was planted and neglected rather than as something stroked.
  col = mix(col, vec3(0.098, 0.158, 0.094), ink * 0.42 * step(0.74, hash(floor(R / 34.0))));
  // A hedge is four metres up, so it lays 4/tan(elevation) metres of shadow away from the light:
  // six metres at thirty-four degrees, twenty at the clamp, and deliberately one-sided, because the
  // same band on both edges would put the chessboard back and say nothing about where the sun is.
  // Measured 2026-12-17, because the comment used to claim this was what stood the landscape on the
  // ground and it is not: deleting these three lines moves 0 to 676 pixels of 1,296,000 across the
  // last hour of the afternoon, and a build that paints the term's own footprint shows why. The
  // offset is the same size as the three-to-nine-metre hedge it starts from, and the factor below
  // mutes it wherever they overlap, so what survives is a fringe on the lee side. It stays because a
  // fringe is a fact about the sun and costs one fetch; it is not relief, and must not be quoted as
  // the reason the ground reads as anything but a painted map at low sun.
  vec2 castWorld = uSun.xz * (4.0 / max(uSun.y, 0.2));
  float castInk = hedgeCoverage(R + vec2(castWorld.x * ca + castWorld.y * sa,
    -castWorld.x * sa + castWorld.y * ca)) * near;
  col *= 1.0 - 0.24 * castInk * (1.0 - ink);

  // Lanes. A parish boundary that was a droveway before it was a field edge gets a surface,
  // about one boundary in three, and it is the only pale line in the patchwork -- which is why
  // it is worth the four lines of shader. A landscape with no lines in it but hedges is a
  // quilt; one with a lane cross it is a place somebody drives.
  vec2 parishF = fract(R / 1900.0);
  vec2 parishD = min(parishF, 1.0 - parishF) * 1900.0;
  float laneX = (1.0 - smoothstep(2.5, 5.0 + fwidth(parishD.x), parishD.x))
              * step(0.64, hash(parishCell + 4.1));
  float laneY = (1.0 - smoothstep(2.5, 5.0 + fwidth(parishD.y), parishD.y))
              * step(0.64, hash(parishCell + 9.7));
  col = mix(col, vec3(0.430, 0.410, 0.370), max(laneX, laneY) * (1.0 - smoothstep(3.0, 8.0, px)) * 0.8);

  // The cultivation itself: rows twelve metres apart, running whichever way the driver started,
  // and gone before they can beat against the pixel grid.
  // What a pixel of ground actually holds of a sine it cannot resolve is not nothing: the box
  // integral over one period is sinc(p / period), still 0.64 at half a period, which is the last
  // spacing before the rows start beating against the grid. So the amplitude is what falls off,
  // from the sampling rather than from a distance chosen by eye, and the fade out is finished
  // before the beat can appear. The rows were gone at three metres of ground per pixel, and the
  // faint corduroy that survived near the aircraft was the only part of the ground a player could
  // read as cultivated.
  float rowPeriod = 12.41;                       // metres between cultivations: 2*pi / 0.5061
  // Measured along the rows, not across the ground. px is the worst of the two world axes and a
  // row is a line: twelve metres of ridge seen along its own length is one pixel of ridge and
  // forty of the ground beside it, and the first version of this, keyed on px, wove a cross-hatch
  // across the middle distance at exactly the headings where the driver had started along the view.
  float rowPx = abs(fwidth(dot(R, rdir)));
  float rowPhase = 3.14159 * rowPx / rowPeriod;  // half a pixel, in periods of the rows
  float rowAmp = rowPhase < 1.0e-4 ? 1.0 : sin(rowPhase) / rowPhase;
  // Grass is not in rows. A quarter of these fields are lea or permanent pasture and nothing has
  // been drawn through them since the horse; a pattern every field has in common is a texture, and
  // the pattern only reads as agriculture while some of the parish refuses it.
  float tilled = step(0.25, hash(cell + 6.1));
  // Ridge and furrow throw their shadow across themselves, so what reaches the eye is the angle
  // between the driver's start line and the light: a field worked across the sun is striped, one
  // worked into it is flat, and the two hold the same crop. This is also what stops the parish
  // wearing one texture, because every field picks its own direction and only some of them pick
  // the sun's. The sun azimuth is turned into the same rotated frame the boundaries live in, and
  // the slow warp over a single field -- a few degrees -- is not worth a second derivative.
  vec2 sunAz = normalize(vec2(uSun.x * ca + uSun.z * sa, -uSun.x * sa + uSun.z * ca) + 1.0e-4);
  float rowShade = abs(dot(rdir, sunAz));
  col *= 1.0 - 0.16 * rowAmp * tilled * rowShade
             * (1.0 - smoothstep(rowPeriod * 0.22, rowPeriod * 0.40, rowPx))
             * (0.5 + 0.5 * sin(dot(R, rdir) * 0.5061));

  // Past a few hundred metres of ground per pixel a field is smaller than a pixel.  What reaches
  // the eye is the parish average, not a mosaic of it.
  // A field that is smaller than the pixel does not become invisible, it becomes a lottery, and
  // the ticket drawn is whichever field the pixel centre happened to land in: the band of parish
  // four or five kilometres out was a dither of bright and dark rectangles because of nothing else.
  // What has to fall is the difference between neighbours, measured in pixels of field rather than
  // in metres of ground, because two hundred metres means one thing beside a farm and another
  // inside a parish of four-hundred-metre paddocks.
  float across = min(g.x, g.y) / max(px, 1.0e-3);
  col = mix(col, farTone, 1.0 - smoothstep(1.6, 4.0, across));

  // Woods.  The steep ground kept its trees because nobody could plough it; the flat ground has
  // plantations of its own.  Canopy ink at the near end, so a wood is a texture rather than a
  // sticker, and no straight edges anywhere -- a square of trees is the shape a hash makes.
  float canopy = vnoise(P * 0.0016) * 0.68 + vnoise(P * 0.0075 + 8.2) * 0.32;
  // A wood is a decision made on a hundred-and-thirty-metre clump of ground, and a threshold on it
  // is the worst possible thing to do to a pattern that has stopped resolving: it turns the whole
  // distance into speckle at the boundary between trees and fields. Widening the same threshold is
  // what an area average does -- the far pixels do not lose the woods, they get the proportion.
  float spread = 0.55 * (1.0 - keep(133.0, px));
  float wood = smoothstep(0.50 - spread, 0.66 + spread, canopy)
             * (0.35 + 0.65 * smoothstep(0.055, 0.20, slope));
  col = mix(col, vec3(0.075, 0.145, 0.088)
    * mix(1.0, 0.86 + 0.28 * vnoise(P * 0.035), keep(29.0, px)), wood * 0.9);

  // The river: same centreline the physics cut its valley with, dark water with hedgerow banks.
  float rz = 8200.0 + 2300.0 * sin(P.x * 0.00028) + 850.0 * sin(P.x * 0.00073 + 1.7);
  float dr = abs(P.y - rz);
  col = mix(col, vec3(0.17, 0.245, 0.155), (1.0 - smoothstep(48.0, 140.0, dr)) * 0.7);
  // Water. A river reads from a kilometre up because it is the darkest line in its valley, not
  // the brightest: with the sun this high you are looking through the surface at the bed, and the
  // sky is only mirrored where the surface comes near to edge-on. The version before this mixed a
  // fixed pale blue into a seventy metre ribbon, and the map came out with a motorway across it.
  vec3 vw = normalize(vView);
  float water = 1.0 - smoothstep(9.0, 22.0, dr);
  vec3 wr = mix(vec3(0.05, 0.075, 0.085), uHorizon * 0.9, 1.0 - smoothstep(0.0, 0.14, -vw.y));
  // Where the surface mirrors the sun rather than the whole sky, a river blazes -- at the one
  // depression angle that puts the reflection in your eye, which is why it is a line of glare in
  // one part of the valley and ink in the next.
  float glint = pow(max(dot(normalize(vec3(vw.x, -vw.y, vw.z)), uSun), 0.0), 120.0);
  col = mix(col, wr + vec3(1.0, 0.93, 0.76) * glint * 0.9, water);

  // The airfield: a mown oval, the strip, and an aiming circle, so the one place that matters can
  // be found from ten kilometres without an instrument.
  //
  // Two versions of this have now been looked at and both were wrong in opposite ways. The first
  // mixed a fixed saturated green over the whole oval at full strength, and at 900 m the airfield
  // was a flat highlighter disc with a dark stripe through it -- greener than the pasture, which is
  // the one thing a mown field never is. The second brightened what was already underneath, and
  // the oval disappeared into the crops it was sitting in.
  //
  // What a mown field actually has that a crop does not is the absence of structure. One machine
  // keeps the whole thing at the same height, so there are no hedgerows across it, no crop rows in
  // it, no second crop toning half of it, and no headland pale along one edge; and cut short enough
  // to dry, it sits pale and grey-green against fields that are still growing. So the oval is a
  // smooth, boundary-free, slightly dry patch -- and the crop texture inside it has to go, because
  // that texture is exactly what the eye is reading as "field".
  vec2 q = P - uField;
  float cfa = cos(-uFieldDir), sfa = sin(-uFieldDir);
  vec2 qr = vec2(q.x * cfa - q.y * sfa, q.x * sfa + q.y * cfa);
  float oval = length(vec2(qr.x * 0.55, qr.y * 1.5) / 380.0);
  // Dry mixed-seed grass: pale, and with the blue taken out of it, mottled only by where the mower
  // went round. It is below the palest crop in the map, so it reads as flat rather than as a glare.
  //
  // The mottle is at eighty metres now, not two hundred and fifty, because at the longer scale the
  // patch carried a weather gradient inside it, and that is half of what made it read as fog.
  //
  // And the green has to be *in* it. The value here was (0.440, 0.435, 0.328) -- R equal to G, which
  // is grey -- and a neutral patch laid over green ground is the one colour relationship a reader
  // already has a word for: a film, a stain, a bubble. Four builds at one frozen instant said so,
  // because neither of the two suspects that looked likely was guilty. Taking the dark boundary away
  // left the bubble exactly as it was, so it was not the rim; and the disc was not dark either, since
  // at 900 m it measured *lighter* than the fields around it, 0.452 against 0.379. Moving R below G
  // by eight hundredths -- the relation the pasture has, a shade drier and paler -- turns it into a
  // field with a hedge round it, and the fill can then stay at full strength, which is the whole of
  // what makes it read as mown rather than as somebody's other crop.
  //  Full strength, and that is the whole of this change.
  //
  //  It used to be mixed at 0.85, which leaves a sixth of the hedgerows, the lanes and the
  //  cultivation rows showing THROUGH the airfield -- so the patch carried both its own smooth tone
  //  and somebody else's boundaries, and from three hundred metres that is not a field, it is a
  //  lens.  Cropping the card frame and looking at it says so plainly: the surrounding patchwork is
  //  legible inside the hedge, and it is the only reason the oval read as a film over the land.
  //
  //  The four passes over this before today all moved the COLOUR, and the comments there record
  //  four measured rejections.  Two more were spent today trying to make the patch inherit the
  //  ground under it instead -- once the field's own tone, which carries the headland and so painted
  //  the field grid straight on through the oval, and once the parish's tone, which made a big
  //  yellow plate in a parish of rape.  Both are gone.  The colour was never the fault: a mown field
  //  IS a different colour from the standing crops round it, and the translucency was the artefact.
  vec3 sward = vec3(0.470, 0.512, 0.330)
    * mix(1.0, 0.93 + 0.14 * vnoise(P * 0.012 + 3.3), keep(83.0, px));
  // The mower's passes, which is the one structure a mown strip has and a crop does not. A club
  // drives the machine up and down the running direction, so the ground carries stripes across the
  // strip at the width of the cut: eleven metres, which is a working implement and is also, at
  // 900 m, about four pixels -- the scale at which an airfield stops being a colour and starts
  // being a place that somebody keeps. Without them the oval was a swatch of one flat tone inside
  // a hedge, and a swatch is a sticker; with them the light runs along the turf and the eye reads
  // worked ground.
  //
  // mowAmp is the box integral of one pass over the pixel -- the mean of a sinusoid of period 11 m
  // across a ground width px is sinc(pi px / 11) times its value at the centre, which is exactly
  // this ratio -- so where a pixel is wider than a pass the stripes average away to the mean
  // instead of beating against the lattice into a moire that slides over the field as the aircraft
  // moves. It is the same guard the crop rows above pay for, taken from the derivative rather than
  // from a distance chosen by eye.
  float mowPx = abs(fwidth(qr.y));
  float mowPhase = 3.14159 * mowPx / 11.0;
  float mowAmp = mowPhase < 1.0e-4 ? 1.0 : sin(mowPhase) / mowPhase;
  sward *= 1.0 - 0.055 * mowAmp * (0.5 + 0.5 * sin(qr.y * 0.5712));
  col = mix(col, sward, 1.0 - smoothstep(0.96, 1.02, oval));
  // The boundary, which is the whole of the difference between an airfield and the weather.
  //
  // Without it this was a soft-edged pale patch, and the frame measured 130 of 255 inside against
  // 97 outside with the change spread over the outer fifth of the radius -- which is what a patch
  // of fog looks like from 900 m, and is what a reader called it. Two attempts at the boundary
  // were looked at and rejected: a hard edge with nothing on it turned the fog into a plate laid
  // on the land, and a line width guessed from the ground footprint per pixel came out twenty
  // metres thick, because oval is an ellipse metric and not a ground distance. fwidth(oval) asks
  // the question that is actually wanted -- how wide is this line on the screen -- and is what the
  // strip and the aiming circle above already do for the same reason.
  //
  // It lets go once the ring is about a sixth of the field wide. At that size a hedge is no longer
  // a line, it is a dark blotch the size of the airfield, and the airfield is a few pixels anyway.
  //
  // It is also now the hedge the rest of the map draws. This line was vec3(0.075, 0.145, 0.088) at
  // 0.85 while every hedgerow in the landscape is vec3(0.135, 0.205, 0.125) at 0.40, so the one
  // boundary that was meant to say "enclosure" was drawn twice as strong and a shade blacker than
  // anything a farmer could have planted, and paired with a wide fwidth multiplier it made a thick
  // soft dark band -- thickest on the foreshortened near side, which is the silhouette of a solid
  // rather than of a field. Four builds at one frozen instant: the hedge's own colour at 0.5 and the
  // narrower line read as a paddock, and 0.7 keeps the boundary findable where 0.5 starts to go.
  float perEdge = fwidth(oval) * 0.8;
  col = mix(col, vec3(0.110, 0.185, 0.105),
    (1.0 - smoothstep(perEdge * 0.5, perEdge * 1.8, abs(oval - 1.0)))
      * (1.0 - smoothstep(0.05, 0.15, perEdge)) * 0.70);
  // Both of the airfield's lines -- the strip and the aiming circle -- are drawn a constant size on
  // the screen rather than a constant size on the ground, for two reasons. One is the usual one: a
  // line narrower than the pixel it lands in flickers as the aircraft moves. The other is what this
  // used to look like. Fading a fixed-width line by the local footprint is not a fade around a
  // circle, because the footprint on the near side of a circle is not the footprint on the far side,
  // and the airfield in the card came out as a pale field with half a white ring round it -- a
  // rendering fault to anyone who did not know the arithmetic. Widening with the footprint keeps the
  // whole circle, and it lets go only when a ring 1.2 km around is a handful of pixels anyway.
  float lineW = max(11.0, px);
  float lines = 1.0 - smoothstep(70.0, 130.0, px);
  // The strip is cut shorter again and driven on, so it is a shade paler than the sward it crosses
  // and hard on both edges -- a mown line has a crisp edge in a way no crop row does.
  col = mix(col, sward * 1.10, step(abs(qr.x), 330.0)
    * (1.0 - smoothstep(lineW * 0.8, lineW * 1.3, abs(qr.y))) * 0.9 * lines);
  // The aiming circle is a line 190 m out. It used to be written in units of its own radius, which
  // put the white between 500 and 800 m from the field and laid a motorway across the valley floor --
  // the brightest thing in the picture, twice.
  float ring = abs(length(q) - 190.0);
  col = mix(col, vec3(0.66, 0.65, 0.56),
    (1.0 - smoothstep(lineW * 0.55, lineW, ring)) * lines * 0.8);

  // The turnpoint of the leg, painted on the ground: a cream ring 460 m across and a dot in its
  // middle. The beacon above it is what you can see from ten kilometres; this is what tells you
  // that you are over the place rather than merely pointing at it. Below a pixel and a half of
  // ground it would only flicker, so it lets go of the eye on the same ramp the hedgerows do.
  float dm = length(P - uMark.xy);
  float markInk = uMark.z * (1.0 - smoothstep(4.0, 13.0, px));
  col = mix(col, vec3(0.82, 0.79, 0.66), markInk * (1.0 - smoothstep(20.0, 44.0, abs(dm - 230.0))) * 0.9);
  col = mix(col, vec3(0.84, 0.80, 0.68), markInk * (1.0 - smoothstep(0.0, 26.0, dm)) * 0.8);

  // Light: a warm low sun, cool sky from above, and the ground's own bounce.
  float lam = max(dot(vNormal, uSun), 0.0);
  vec3 lit = col * (0.36 + 0.60 * lam * vec3(1.05, 0.99, 0.90));
  lit += col * vec3(0.10, 0.14, 0.18) * (0.5 + 0.5 * vNormal.y);

  // Cloud shadows. Each one sits where its cloud put it -- downwind and a couple of kilometres
  // from the cloud itself with the sun this high -- and a dark patch on the ground under a
  // building cumulus is one of the things a pilot actually flies towards.
  float shade = 0.0;
  for (int i = 0; i < 12; i += 1) {
    if (i >= uShadowCount) break;
    vec2 q = P - uShadow[i].xy;
    float len = length(q);
    // WHAT A CLOUD'S SHADOW ACTUALLY LOOKS LIKE.  This was a gaussian -- exp(-d^2 * 1.05) out to
    // the cloud's own radius -- which spreads the whole darkening over a kilometre of soft ramp, and
    // a soft round ramp on the land reads as a vignette, a smudge, anything but weather.  Two facts
    // say otherwise.  A cumulus base is cauliflower, so the outline has lobes a third of the
    // pile's width across, and the sun is 0.53 degrees wide, which softens the edge by only
    // 0.0093 * base / sin(elevation) -- about 20 m for a base at 1.3 km and this afternoon's sun.
    // So the outline is lobed and nearly SHARP: it is a line where the ground goes into shade,
    // which is what makes the shadows of a cloud street read at all, and especially what makes them
    // read as moving when the street drifts with the wind.
    vec2 dir = q / max(len, 1.0e-3);
    // Anchored on the cloud's own place, so a shadow keeps its shape as it travels rather than
    // boiling as the ground slides under it, and taken round the unit circle at 1.35, which is
    // roughly the eight lobes a base has.
    float rag = vnoise(dir * 1.35 + uShadow[i].xy / 700.0);
    float rr = uShadow[i].z * (0.72 + 0.46 * rag);
    // Never softer than the pixel that has to draw it: 20 m of penumbra is a fact about the sun,
    // and at sixty metres of ground behind a pixel a pixel cannot hold it -- asking one to is how
    // a crisp edge turns into a beat that crawls along the far field.
    float pen = max(20.0, px);
    shade += uShadow[i].w * (1.0 - smoothstep(rr - pen, rr + pen, len));
  }
  shade = min(shade, 0.55);
  lit *= 1.0 - shade * 0.55;
  lit = mix(lit, lit * vec3(0.90, 0.95, 1.08), shade * 0.7);

  // A clear English afternoon lets you see forty kilometres, and you navigate by what you can
  // see. Fog that shuts at nine kilometres turns a landscape into a grey table.
  //
  // The far ground fades onto the sky in the direction you are looking -- the same call the sky
  // shader makes, which is the only reason the line where the drawn world runs out can be
  // perspective rather than a colour. See GLSL_AIR for the two seams this replaces.
  vec3 vd = normalize(vView);
  float haze = 1.0 - exp(-pow(vDist / 22000.0, 1.15));
  // The drawn ground has to run out somewhere -- the clip rings reach uReach and no further -- and
  // the line where it runs out is the horizon as far as the eye is concerned. It is therefore
  // finished off on a radius from the eye, and from nothing else, because a circle round the eye is
  // the only boundary that is level however the aircraft turns. Keyed to a place in the world
  // instead -- which is what this was, a smoothstep over the last quarter of the map on the
  // distance of the ground from the map's centre -- the fade draws the heightmap's square as a line
  // across the sky, and a square that the observer stands 9 km off centre curves, leans, and swings
  // round the picture as the nose comes round. Four operator reports said exactly that:
  // "horizontal-ish lines ... but they turn with the airplane", then "when the plane tilts, the sky
  // tilts with it". tools/sweep.mjs --axis heading --strips photographs one frozen afternoon from
  // six headings, prints where the land ends in each, and writes a band round that edge stretched
  // three times: before this change it drew an arc at every heading, and now it draws the land's own
  // hills, which is all the drift a level horizon has.
  //
  // 0.586 of the reach is 30 km at the rings this project draws, so the haze takes the landscape
  // over 21 km before the mesh does and the last of it goes exactly where the mesh does. rim and
  // haze combine as the odds of still seeing ground rather than as a max, because a max holds the
  // distance fog's 92 per cent to within 300 m of the ring's edge and then snaps the remainder shut
  // -- a contour line again, the same mistake in a smaller hat.
  //
  // Distance, not depression angle: anything gated on the depression angle draws that angle, and
  // on flat country the two-degree contour is a long pale curve across the middle of the picture,
  // running parallel to the horizon and impossible to mistake for anything but a shoreline.
  // There is no shoreline.
  float rim = smoothstep(uReach * 0.586, uReach, vDist);
  float fg = 1.0 - (1.0 - haze) * (1.0 - rim);
  lit = mix(lit, airMass(vd), clamp(fg, 0.0, 1.0));
  // The ground goes the same way the sky does, because in cloud it is not a distance you can see
  // but a distance you have. Same weight, same grey, one less thing to mistake for the horizon.
  lit = blindMix(lit, vd, uSun, uBlind);
  frag = vec4(lit, 1.0);
}`;

// Value noise, shared by the two halves of the cloud program: the vertex shader breaks the
// silhouette with it and the fragment shader breaks the surface with it, and the two have to agree
// about what a bump is or the texture would slide over the shape it belongs to.
const GLSL_NOISE3 = `
float hash3(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.11, 0.27, 0.43));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float noise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  vec3 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash3(i), hash3(i + vec3(1.0, 0.0, 0.0)), u.x),
                 mix(hash3(i + vec3(0.0, 1.0, 0.0)), hash3(i + vec3(1.0, 1.0, 0.0)), u.x), u.y),
             mix(mix(hash3(i + vec3(0.0, 0.0, 1.0)), hash3(i + vec3(1.0, 0.0, 1.0)), u.x),
                 mix(hash3(i + vec3(0.0, 1.0, 1.0)), hash3(i + vec3(1.0, 1.0, 1.0)), u.x), u.y), u.z);
}`;

const VS_CLOUD = `#version 300 es
// One cumulus, drawn as one closed solid: a pile standing on a flat floor, its flank broken into
// lobes.  This replaced eighteen overlapping soft sprites per cloud, which could not hold a
// silhouette -- near in they came out as a grey crate, and far off as a lentil.  A solid costs one
// instance per cloud, writes depth like anything it hides, and keeps a crisp edge at fifty
// kilometres, where reading a cloud's shape is most of the game.
layout(location = 0) in vec3 aSurf;   // dome: (turn, height, 0)   floor: (turn, radius, 1)
layout(location = 1) in vec4 iBody;   // x, base, z, radius
layout(location = 2) in vec4 iShape;  // depth, tower, opacity, churn
layout(location = 3) in vec2 iSeed;   // silhouette seed, churn phase
uniform mat4 uVP;
uniform vec3 uCam;
uniform float uFogFar;
out vec3 vNormal;
out vec3 vView;
out float vAlt;
out float vThin;
out float vDepth;
out float vFog;
out vec2 vBase;
out float vRad;
out float vFloor;   // 1 on the base disc, 0 on the shell -- see FS_CLOUD
out float vSpread;
out vec3 vLocal;
out float vKm;
out float vInside;   // how blind THIS pile makes the eye -- see depthInto and FS_CLOUD
out vec3 vUnit;    // this point in the pile's own axes: |vUnit| = 1 is the drawn envelope
out vec3 vAxes;    // the half-axes of that envelope, in metres -- see chordThrough in FS_CLOUD

const float TAU = 6.28318531;
${GLSL_NOISE3}
${GLSL_BLIND}

// How wide the pile is at a height.  A cumulus closes at the top with a ROUNDED shoulder: the
// radius falls as sqrt(1 - h), which is a dome.  The first version of this closed as (1 - h), which
// is a cone, and every cloud in the sky came out as a moose-dung tepee.
//
// It also held its full width all the way down to the floor, and that turned out to be the worse
// of the two errors: a pile that is widest at its own base is a mushroom cap sitting on a plate,
// and a row of them along the horizon reads as packing foam, not weather. The column spreads where
// it has slowed, so the belly is a third of the way up and the base hangs narrower under it.
// 'tower' says how long it holds its width -- a cloud whose column is still punching stands up,
// which is the turret a pilot aims at.
float profile(float h, float tower) {
  float q = clamp(h, 0.0, 1.0);
  float belly = mix(0.72, 1.0, smoothstep(0.0, 0.32, q));
  return belly * sqrt(max(1.0 - pow(clamp((q - 0.16) / 0.84, 0.0, 1.0), mix(2.0, 3.6, tower)), 0.0));
}

// The lobes.  Looked up in the pile's own three dimensions rather than across (turn, height):
// a bump field taken in those parameters is degenerate on a surface of revolution, because height
// is one revolution's worth of arc long -- it lays long horizontal ribs round the flank, and that
// corrugation is what made the first version of this look like a washboard tepee.  Features have to
// be the same size in every direction, so the field is sampled at the point itself.  Three octaves
// because a cumulus is three scales at once: the turrets it is a pile of, the lumps on each
// turret, and the crisp edge that boils.  Only the last one carries churn, and it rises upward, so
// a cloud stops moving when its source stops feeding it and otherwise visibly churns up.
float lobes(vec3 p, float s, float churn) {
  float a = (noise3(p * 2.2 + s) - 0.5) * 1.0;
  a += (noise3(p * 5.3 + s * 2.3 + 11.0) - 0.5) * 0.46;
  a += (noise3(p * 11.7 + s * 3.7 + vec3(0.0, -churn, 0.0)) - 0.5) * 0.20;
  return a;
}

// The lobes are wanted at the floor as much as anywhere -- a cumulus base is cauliflower, not a
// plane -- but they were turned down to almost nothing there, which left the bottom of every cloud
// a smooth cylinder closed by a disc with a hard edge you could cut yourself on.
float bumpAt(float h) { return mix(0.40, 0.62, smoothstep(0.0, 0.5, h)); }

// How tall the pile is at this turn.  A cumulus is not one dome: it is a heap of turrets, each of
// which stopped rising when its own bit of air ran out of buoyancy, so the crown is several metres
// of difference in height per ten degrees of azimuth.  Applied to the height rather than to the
// width, because closing a dome by shrinking its radius leaves a hole in the top of the cloud for
// anyone above it to look down through -- but only down as far as crownLift allows, see below.
float crown(float u, float s) {
  float ang = TAU * u;
  // Four to six turrets, not forty.  The sample point travels a small circle in the noise, so the
  // field goes round a handful of times: asked for more, neighbouring turns of the 40 land on
  // different noise cells, and the difference between turns becomes bigger than the mesh can carry.
  return 1.0 + 0.11 * (noise3(vec3(cos(ang), 3.1, sin(ang)) * 0.9 + s) - 0.5) * 2.0;
}

// How much of that difference of height survives at this height, and the reason the crown needs one
// at all: the shell is a surface of revolution closed on the axis, so the ring that closes it is
// meant to be ONE point.  As long as its height still varies with turn, the closing vertices sit at
// different heights on the axis and the quads between the last ring and them stretch into flat
// blades hanging off the top of the cloud -- measured on the 0.4 s frame, a hard-edged grey tab
// 30-60 px tall above a cumulus, the one shape in the whole sky that is unmistakably not a cloud.
// A real crown does not close like this: neighbouring turrets merge into a ridge, which a (turn,
// height) grid cannot represent.  So the turrets keep their difference of height down where the
// cloud has a flank to carry it, and the last sixth closes as one dome.  Over six rings, which is
// what the mesh has between h = 0.78 and its top: spread over that many the difference is a slope,
// and concentrated into one it is a spike.
float crownLift(float h) { return 1.0 - smoothstep(0.78, 0.99, h); }

// How much the crown stands up and stands down, in the pile's own height.
//
// The turrets were only ever told to the WIDTH of the shell, and a width is invisible from the side
// a pilot flies up to a cloud on: what separates a heap of turrets from one smooth dome is HEIGHT
// at different azimuths, and the flank carried none of it.  Measured at 1.2 km -- nearer than any
// card or golden pose asks for -- the biggest pile in the day's sky read as the back of a whale,
// while the banks on the horizon, where only the silhouette is legible, read better than it did.
// That inversion is the whole reason a close cumulus looked like a different object from a distant
// one: the shape that survives approach is the one nothing was telling the eye about.
//
// So the field that breaks the flank outward is asked to break the shoulder upward too.  Two
// windows on it, for two reasons that are not symmetry: it starts above the belly, because a floor
// that boils is one thing and a floor that mountains is another, and it lets go before the closing
// ring, because the shell is a surface of revolution shut on the axis and a last ring whose height
// still varies with turn hangs flat blades off the top of the cloud (see crownLift).
float crownRelief(vec3 q, float h, float s, float churn) {
  return 0.14 * smoothstep(0.30, 0.72, h) * (1.0 - smoothstep(0.84, 0.97, h))
       * lobes(q * 1.6 + vec3(5.0), s, churn);
}

vec3 pile(float u, float h, float tower, float s, float churn) {
  float ang = TAU * u;
  float f = profile(h, tower);
  vec3 q = vec3(f * cos(ang), h * 1.15, f * sin(ang));
  f = max(f * (1.0 + bumpAt(h) * lobes(q, s, churn)), 0.0);
  return vec3(f * cos(ang), h * mix(1.0, crown(u, s), crownLift(h))
    + crownRelief(q, h, s, churn), f * sin(ang));
}

// How far below the condensation level a point of the base hangs, in the pile's own height units.
float baseSag(float u, float h, float tower, float s, float churn) {
  vec3 rim = pile(u, 0.0, tower, s, churn);
  vec3 q = vec3(rim.x * h, 0.0, rim.z * h);
  return -0.06 * (1.0 - h * h) * lobes(q * 1.6, s, churn);
}

vec3 floorAt(float u, float h, float sag, float tower, float s, float churn) {
  vec3 rim = pile(u, 0.0, tower, s, churn);
  return vec3(rim.x * h, sag, rim.z * h);
}

void main() {
  float u = aSurf.x;
  float h = aSurf.y;
  float tower = iShape.y;
  float s = iSeed.x;
  float churn = iShape.w + iSeed.y;
  vec3 p;
  vec3 n;
  if (aSurf.z > 0.5) {
    // The floor: this cloud's own condensation level, and not a plane.  A cumulus base boils -- it
    // sags where the air beneath it is still rising, and flattens out towards the edge -- and a
    // disc with one normal for the whole of it came out as a plate slid under the cloud: from below,
    // which is where a pilot spends most of their time under a cloud, the sky was full of grey
    // saucers with straight edges.  The sag tapers to nothing at the rim, where the dome is
    // evaluated by the same pile(), so the two cannot part into a crack to see the sky through.
    float sag = baseSag(u, h, tower, s, churn);
    vec3 q = floorAt(u, h, sag, tower, s, churn);
    vec3 du = floorAt(u + 0.002, h, baseSag(u + 0.002, h, tower, s, churn), tower, s, churn)
            - floorAt(u - 0.002, h, baseSag(u - 0.002, h, tower, s, churn), tower, s, churn);
    vec3 dh = floorAt(u, h + 0.02, baseSag(u, h + 0.02, tower, s, churn), tower, s, churn)
            - floorAt(u, h - 0.02, baseSag(u, h - 0.02, tower, s, churn), tower, s, churn);
    p = q;
    n = cross(dh, du);
    n = dot(n, n) < 1e-12 ? vec3(0.0, -1.0, 0.0) : normalize(n);
    n = n.y > 0.0 ? -n : n;
  } else {
    vec3 du = pile(u + 0.0012, h, tower, s, churn) - pile(u - 0.0012, h, tower, s, churn);
    vec3 dh = pile(u, min(h + 0.0035, 1.0), tower, s, churn)
            - pile(u, max(h - 0.0035, 0.0), tower, s, churn);
    n = cross(dh, du);
    n = dot(n, n) < 1e-12 ? vec3(0.0, 1.0, 0.0) : normalize(n);
    p = pile(u, h, tower, s, churn);
  }
  vec3 world = iBody.xyz + vec3(p.x * iBody.w, p.y * iShape.x, p.z * iBody.w);
  // The pile is stretched by different amounts across and up, so its normal goes back through the
  // inverse transpose (1/r, 1/depth, 1/r) -- otherwise the shading is wrong by the aspect ratio.
  n = normalize(vec3(n.x / max(iBody.w, 1.0), n.y / max(iShape.x, 1.0), n.z / max(iBody.w, 1.0)));
  vNormal = n;
  vView = uCam - world;
  vAlt = clamp(p.y, 0.0, 1.0);
  vThin = iShape.z;
  vDepth = iShape.x;
  // Across over deep, which is the one number that tells a cumulus from a veil: measured over a
  // matured afternoon the fed clouds are 2.2 at the median and 2.8 at the worst, and a cut-off one
  // reaches 8.1 before it is gone.
  vSpread = (2.0 * iBody.w) / max(iShape.x, 1.0);
  // The floor's raggedness is asked for per fragment rather than here (see FS_CLOUD): a sample
  // taken at the vertices of a fan is drawn as pie slices, which is the spoke pattern this used to
  // produce. What travels down is the point in the pile's own units, with the cloud's seed folded
  // in so no two clouds are the same rag.
  vBase = p.xz * 2.6 + s;
  // How far from the middle of its own floor this point is: 0 under the heart of the cloud, 1 at
  // the rim -- where the dome and the floor meet, so the two cannot disagree about it. The dome
  // is pinned to the rim, because a point on the shell is not "partly out over the floor": it is
  // on the wall. Anything that asks vRad about a margin is therefore asking about the base, and
  // vFloor is what says so -- without it, every term below that reads vRad as "near an edge"
  // is true of the whole shell, which is how a cumulus came to paint its own underside as sky.
  vRad = aSurf.z > 0.5 ? clamp(h, 0.0, 1.0) : 1.0;
  vFloor = aSurf.z;
  // The point in this cloud's own metres, in all three directions at the same scale.  The pile is
  // built in units of its own radius and depth, so a noise field taken there would stretch with
  // the aspect ratio; the fragment shader needs turrets that are the same size wherever they are.
  // The envelope this pile's medium fills, in the same axes sky.js measures blindness with.  The
  // drawn skin stands at |vUnit| = 1: divide the lobed local position by the axes rather than
  // asking the lobes again, so a chord read off this shape and a blindness read off sky.js are
  // lengths of one cloud.
  vAxes = vec3(max(iBody.w * BLIND_ENVELOPE, 1.0), max(iShape.x * 0.5, 1.0),
    max(iBody.w * BLIND_ENVELOPE, 1.0));
  vUnit = vec3(p.x * iBody.w, (p.y - 0.5) * iShape.x, p.z * iBody.w) / vAxes;
  vLocal = vec3(p.x * iBody.w, p.y * iShape.x, p.z * iBody.w) / 90.0 + vec3(s, s * 1.7, s * 0.3);
  vKm = length(vView) / 1000.0;
  // Is the eye standing in THIS pile, and how far?  The fragment shader needs the question asked
  // of the pile rather than inferred from the facing of a surface: from outside, a ray that grazes
  // the rim and goes on to the far wall crosses a lot of cloud, and calling that "the medium I am
  // inside" fogs every silhouette in the sky -- measured on 0.21-0.30 per cent of pixels across
  // five poses when the interior term was asked without a gate at all.  Asking it of the model's
  // own envelope instead of of a hard shell means there is also no step to cross: the interior
  // arrives over the same 90 m ramp the frame's own whiteness does, so the two fade in together.
  // The solid factor is the same clamp sky.js applies, so a remnant at a fifth of its water is
  // something you can still see out of here too.
  float deep = depthInto(uCam - vec3(iBody.x, iBody.y + iShape.x * 0.5, iBody.z),
                         max(iBody.w * BLIND_ENVELOPE, 1.0), max(iShape.x * 0.5, 1.0));
  vInside = deep <= 0.0 ? 0.0
    : 1.0 - exp(-deep * clamp((vThin - BLIND_FLOOR) / BLIND_SPAN, 0.0, 1.0) / BLIND_VIS);
  // Airmass is not one number per cloud.  The haze that does this fading sits in the lowest
  // kilometre or two of the air, so the base of a cloud twenty kilometres out looks through a good
  // deal more of it than the crown does.  With one value for the whole pile the shaded base kept
  // all of its contrast while sitting against the most faded part of the sky, which is what made
  // the far bank read as a row of plates with an edge you could cut yourself on.  Optical depth
  // through a layer whose density falls as exp(-h / H) is proportional to that density at the
  // height being looked at, so the same fog law is now asked with a weight that falls with height.
  // Referred to the middle of a cumulus (LCL 1250 m, depths 300-900 m), the mean fading of a
  // distant skyline is what it was and only the difference between a base and a crown moves:
  // 1.44x at the base, 0.63x at the crown of a deep one.  Under a kilometre it changes nothing.
  const float HAZE_REF_M = 1650.0;     // mid-cumulus, where the tuning used to sit
  const float HAZE_SCALE_M = 1100.0;   // the depth of the layer that does the fading
  float airmass = exp((HAZE_REF_M - world.y) / HAZE_SCALE_M);
  vFog = 1.0 - exp(-pow(vKm * 1000.0 / uFogFar, 1.6) * airmass);
  gl_Position = uVP * vec4(world, 1.0);
}`;

const FS_CLOUD = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vView;
in float vAlt;
in float vThin;
in float vDepth;
in float vFog;
in vec2 vBase;
in float vRad;
in float vFloor;
in float vSpread;
in vec3 vLocal;
in float vInside;
in vec3 vUnit;
in vec3 vAxes;
uniform vec3 uSun;
uniform vec3 uSunTint;
uniform vec3 uShade;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform float uBlind;   // Sky.blindness at the eye -- see GLSL_BLIND
uniform float uFar;     // 1.0 on the pass that draws the far walls -- see the two draws in draw()
out vec4 frag;
${GLSL_NOISE3}
${GLSL_AIR}
${GLSL_BLIND}

float hash21(vec2 q) {
  q = fract(q * vec2(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}
float n2(vec2 q) {
  vec2 i = floor(q);
  vec2 f = fract(q);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}

// How much of one octave of the turret field survives on this pixel.  A bump that lands inside a
// single pixel is not detail, it is shimmer that slides across the cloud as the aircraft moves, so
// an octave lets go between three pixels of its own cell and one and a half.  This is a mipmap
// decision made from
// the screen derivatives instead of from a table, because the cell here is a size on the ground and
// the only honest ruler is the pixel asking about it.
float octaveVis(float freq, float px) {
  return 1.0 - smoothstep(0.30, 0.62, freq * px);
}

// The surface field asked at one point, carrying the octaves this far away can carry.  The value
// that breaks the tone and the samples that measure the slope ask for it through this one function:
// they have to be the SAME field, or the light would break over lobes the skin does not have.
float skinField(vec3 p, float w2, float w3, float w4) {
  return 0.5 + ((noise3(p) - 0.5) + (noise3(p * 2.3 + 7.0) - 0.5) * 0.45 * w2
    + (noise3(p * 5.1 + 13.0) - 0.5) * 0.16 * w3 + (noise3(p * 11.0 + 23.0) - 0.5) * 0.06 * w4)
    / (1.0 + 0.45 * w2 + 0.16 * w3 + 0.06 * w4);
}

//  How many metres of cloud this pixel's view ray crosses.
//
//  The shell is the BOUNDARY of a volume, so how much cloud a pixel carries is not a property of
//  the skin at all: it is the chord of the pile's own envelope along this ray.  Solving
//  |u + t r/a| = 1 for t gives the two crossings, and because ray is a unit WORLD direction, t
//  is metres even though the axes are not equal -- so this is the same length sky.js asks
//  depthInto for, measured the other way round.
//
//  It is what a thin pile needs and nothing else here supplies.  At the silhouette the chord goes
//  to zero, so a cloud with little water in it fades out towards its own edge instead of being cut
//  by the mesh, while a fed one with a kilometre across its middle is opaque there and gives up
//  only the few metres of chord that its rim really is.
//
//  Note what it does NOT do: it answers for the envelope and the direction, not for the point on
//  the skin, so the near wall and the far wall of one pile are handed the SAME length.  That is the
//  right question for a ray that enters and leaves, and it is why FS_CLOUD credits only one of the
//  two walls -- see uFar.
float chordThrough(vec3 u, vec3 axes, vec3 ray) {
  vec3 rs = ray / axes;
  float A = dot(rs, rs);
  float B = dot(u, rs);
  float C = dot(u, u) - 1.0;
  return 2.0 * sqrt(max(B * B - A * C, 0.0)) / max(A, 1e-9);
}

//  Metres of this pile between one point and the skin towards the sun.
//
//  The same ellipsoid solve as chordThrough, taken one way round instead of both: of the two roots
//  of |u + t sun/a| = 1 the larger is the exit on the sunward side, so it is the depth the beam had
//  to fall to reach this droplet.  t is world metres for the same reason chordThrough says it is --
//  the direction entering here is a unit WORLD direction, so the parameter along it is metres even
//  though the three axes are not equal.
//
//  This replaces the Lambert law this shader used to light its piles with, and the reason it
//  replaces it is worth keeping.  dot(normal, sun) is a fact about an ORIENTED SURFACE.  A cloud is
//  not a surface: it is a heap of droplets, and the light any one of them has depends on how much
//  cloud sits between it and the sun, which the drawn shell knows nothing about.  Lighting a volume
//  with a surface law means the brightness of a cumulus answers to where the CAMERA is standing
//  relative to the sun, and measured on the card frame that is exactly what it did -- six poses
//  across a flight hour, sun high and ground brilliant, every pile mid-grey, mean luminance 140
//  against a sky at 104.  A cumulus on a bright afternoon is the brightest thing in the sky.
float sunDepth(vec3 u, vec3 axes, vec3 sun) {
  vec3 ss = sun / axes;
  float A = dot(ss, ss);
  float B = dot(u, ss);
  float C = dot(u, u) - 1.0;
  return max(-B + sqrt(max(B * B - A * C, 0.0)), 0.0) / max(A, 1e-9);
}

//  The share of the sunlight that left the pile towards the eye, for one scattering order.
//
//  A droplet at depth dSun under the skin holds exp(-sigma dSun) of the beam.  The eye sees it back
//  out through exp(-sigma s), s along the view ray; and walking INTO the pile along that ray
//  changes the depth to the sun by mu s, mu being the cosine between the ray and the sun.  The
//  product is exp(-sigma dSun) exp(-sigma s (1 - mu)), whose integral over the pixel's chord has a
//  closed form -- and multiplied by sigma, because that is what a scattering event takes out of the
//  beam per metre, the sigma cancels the one in the denominator and what is left is this:
//
//      share = exp(-sigma dSun) (1 - exp(-sigma chord (1 - mu))) / (1 - mu)
//
//  Read what it does before reading anything else, because all four hand-written terms this replaces
//  were groping at these three sentences:
//
//    Sun behind the aircraft (mu = -1): the exponent is 2 sigma chord, so only the front
//      visibility-length of the pile gets a vote.  A cumulus is white where the sun hits it, and
//      what you see of it is its skin, which is why the front rules.
//    Sun ahead (mu -> 1): the exponent dies and the whole chord votes at the ENTRY attenuation --
//      and the entry attenuation of the skin facing away from the sun is the depth of the pile.  So
//      the body darkens as the air behind it brightens, which is the BACKLIT measurement this shader
//      used to patch with a multiply, and the narrow band where the skin curls round into the lit
//      part stays bright on its own: the silver edge, which used to be a highlight pasted on.
//    Under a pile: the depth to the sun is the height of the pile, so a base is dark for the same
//      reason a floor is dark indoors, and dark by exactly as much as the cloud is thick -- which is
//      the instrument this game is flown with, arriving out of the law instead of out of vAlt.
//
//  Thin piles fall out too: as sigma chord goes to zero the share goes to sigma chord with it, so a
//  puff with little water in it is faint, and no separate weight had to be asked to believe that.
//
//  WHAT THIS IS NOT: a solution of the transfer equation.  It is single scattering, plane-parallel
//  across one chord, with the envelope's own ellipsoid standing in for the curved skin.  The three
//  orders this is summed over are not three bounces of light but three attenuations of one guess,
//  and their weights are the three free parameters left here -- see ORDERS below.
float sunShare(float sigma, float dSun, float chord, float k) {
  k = max(k, 1e-3);
  float t = sigma * chord * k;
  return exp(-sigma * dSun) * (1.0 - exp(-t)) / k;
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vView);
  vec3 ray = -V;
  // The turrets the mesh cannot hold.  A cumulus is 300-900 m deep and its shell is 96 turns by 28
  // rings, which is a vertex every 33 m round a 500 m cloud and every 20 m up it: the billows and
  // the turret shoulders are in the geometry, the 5-15 m crisping a real top has is not, and that
  // last part is what this field is for.  At the old 40 x 18 the shell could not hold the lobes its
  // OWN vertex shader displaces it by, and this field was asked to stand in for all of it at once --
  // which is how a cumulus came out as carved plaster, two grey loaves with a soft wrinkle apiece.
  //
  // The field the silhouette is broken by, asked per fragment in the cloud's own metres, puts them
  // back.  Value alone is not enough -- the first version of this multiplied the colour by the field
  // and the cloud read as dirty concrete, because a bump you cannot see the light break over is a
  // smudge.  So the field tilts the normal too, and it tilts it by the SLOPE of a bump, which is
  // height over ground: both are one screen derivative apart here, and dividing them is what makes
  // the tilt a property of the cloud rather than of the view.  The first version used the height
  // across a pixel on its own, which shrinks with distance twice over -- so a cumulus kept its
  // texture at ten kilometres and lost it at a thousand, exactly backwards, and that is where the
  // plaster came from.
  //
  // Four octaves, whose amplitudes fall faster than their frequencies rise -- the small scales are
  // there to break the light up, not to carry as much of it as the big ones.  Sharpening this field
  // was tried and is the wrong lever: a narrow step on noise gives flat plateaus with a hard edge,
  // which is a rock, and it throws off enough high frequency to staircase across the frame.
  //
  // The sample point is jittered by half a pixel first.  A procedural field asked on a pixel grid
  // aliases into terraces that read as steps, and dithering where it is asked turns the terraces
  // into grain the eye averages away.  One jitter vector serves every octave, because sampling at
  // f times the rate jitters f times as much in that octave's own units, which is what it needs.
  vec3 grx = dFdx(vLocal);
  float px = max(length(grx), 1e-5);   // one pixel, in cells of the base octave
  float w2 = octaveVis(2.3, px);
  float w3 = octaveVis(5.1, px);
  float w4 = octaveVis(11.0, px);
  // The VALUE is asked at a point jittered by half a pixel.  A procedural field asked on a pixel
  // grid aliases into terraces that read as steps, and dithering where it is asked turns the
  // terraces into grain the eye averages away.  One jitter vector serves every octave, because
  // sampling at f times the rate jitters f times as much in that octave's own units.
  vec3 q = vLocal + (vec3(hash21(gl_FragCoord.xy), hash21(gl_FragCoord.xy + 17.3),
    hash21(gl_FragCoord.xy + 41.7)) - 0.5) * px;
  float det = skinField(q, w2, w3, w4);
  // Two directions along this pixel's face, for the slope to be resolved along.  The first runs
  // along the ground derivative itself; the second is what is left of the other one once that is
  // taken away, since two pixel edges are not at right angles to each other on a tilted face.
  vec3 e1 = normalize(grx - N * dot(grx, N));
  vec3 e2 = cross(N, e1);
  // The SLOPE, asked across half a cell of the field's own finest surviving octave rather than
  // across one pixel -- and on the undithered grid, not at the jittered point.
  //
  // Dividing dFdx(det) by the pixel size, which is what this did, is a finite difference only
  // where the field is smooth at that spacing.  It is not: octaveVis admits an octave down to
  // about a pixel and a half of wavelength, and a difference across one pixel of a wave that long
  // flips sign every step.  The "slope" was therefore the Nyquist shimmer of the field, one pixel
  // across, and it showed up wherever a tilted normal moves the light most -- a bright line along
  // the sunward ridge.  That is the film of white specks a close cumulus used to be covered in.
  // Detail one pixel wide is not detail: it slides over the cloud as the aircraft moves, and reads
  // as dirt on the lens.
  //
  // eps is half the shortest wavelength still carrying amplitude, so every difference stays well
  // inside the wave it means to measure.  The forward form costs three samples instead of six and
  // differs from a central one only in where on the lobe the value is taken, which a cloud does not
  // have opinions about.
  float eps = 0.5 / (1.0 + 2.3 * w2 + 5.1 * w3 + 11.0 * w4);
  float g0 = skinField(vLocal, w2, w3, w4);
  float slope1 = (skinField(vLocal + e1 * eps, w2, w3, w4) - g0) / eps;
  float slope2 = (skinField(vLocal + e2 * eps, w2, w3, w4) - g0) / eps;
  // The bump height this tilts by, in units of the 90 m field: about twenty metres proud of its
  // neighbour, and held to about twenty-five degrees so no hollow can throw a face clean out of the
  // sun.  A cloud is lit softly; the day this was 0.45 of the field's height, it
  // read as cast aluminium.
  vec3 tilt = (e1 * slope1 + e2 * slope2) * 0.22;
  N = normalize(N - tilt * min(1.0, 0.45 / max(length(tilt), 1e-4)));
  //  HOW MUCH CLOUD THIS PIXEL CROSSES, AND HOW MUCH LIGHT IT FINDS THERE.
  //
  //  Asked here, at the top, rather than down with the alpha, because the colour and the covering
  //  are one medium's two answers and must be the same medium: the optical depth of a pixel and the
  //  water in it are asked for once and spent twice.
  float solidity = clamp((vThin - BLIND_FLOOR) / BLIND_SPAN, 0.0, 1.0);
  float chord = chordThrough(vUnit, vAxes, ray);
  float sigma = solidity / BLIND_VIS;
  float mu = clamp(dot(ray, uSun), -1.0, 1.0);
  //  A crest stands between the sun and the hollow behind it, so the field that breaks the skin
  //  breaks the DEPTH too: a dip is further under the beam than a bump by its own height over
  //  ground.  One visibility length of shadow across the whole swing of det is the scale at which
  //  lobes read as lobes -- less and the pile is one tone, more and it is gravel.
  float dSun = max(sunDepth(vUnit, vAxes, uSun) + (0.5 - det) * 260.0, 0.0);
  //  Three attenuations of one beam, standing in for light that scattered once or twice and came
  //  back shallower and softer than it went in: multiply scattering carries sunlight under a cloud's
  //  own horizon, and with only the first term the shaded side of a thick pile is black.  The
  //  weights sum to one so that the sunlit skin of a fed pile is uSunTint and nothing past it, and
  //  they are the visible tuning left in this shader -- everything else here is arithmetic.
  //  The one free term multiplied in is the phase, and it goes FORWARD only: mu squared is the same
  //  number looking into the sun and looking away from it, and there is no physics behind brightening
  //  the antisolar half of the compass.  max() before the square, so a pile seen with the sun on the
  //  pilot's tail is lit by what the depth law says and by nothing else.
  float orders = 0.50 * sunShare(sigma, dSun, chord, 1.0 - mu) * mix(0.86, 1.5, max(mu, 0.0) * max(mu, 0.0))
               + 0.31 * sunShare(sigma * 0.45, dSun, chord, 1.0)
               + 0.19 * sunShare(sigma * 0.17, dSun, chord, 1.0);
  //  The sky is a light as well, and a wide one -- it is why a cloud's dark side is a lit blue-grey
  //  and not a hole, and why a base takes the colour of the haze it hangs over.
  vec3 col = uSunTint * orders + uShade * (0.30 + 0.20 * (N.y * 0.5 + 0.5));
  // A cumulus floor is in its own shadow.  How dark it is, and how far up the grey climbs, is how
  // thick the cloud is -- and that is the instrument for how hard the lift underneath is going to
  // be.  A 900 m cloud is dark for a reason; a 200 m one is not, and must not pretend to be.
  //  What this ramp is for now that the beam itself darkens the underside: the floor disc's OWN
  //  raggedness and hem, which are geometry rather than light.  It is no longer allowed to darken
  //  anything -- see the note on dSun -- and it is kept narrow for that reason.
  float thick = clamp(vDepth / 1000.0, 0.0, 1.0);
  float floorShade = 1.0 - smoothstep(0.0, mix(0.12, 0.5, thick), vAlt);
  // The underside is not one flat tone.  It is broken by the same lobes that broke the top, and it
  // picks up the blue of the sky beneath it, which is why a cloud base is blue-grey rather than
  // charcoal -- the first version of this floor was a uniform dark ellipse and read as a plate
  // hanging in the sky rather than as the bottom of something.
  // Two scales of it, stretched, because value noise lives near its own middle: raw it spends most
  // of its time between 0.42 and 0.58, and the modulation it was supposed to carry arrives as a
  // difference nobody can see -- which is how a cumulus base came out as a smooth grey bowl with a
  // crisp edge, the one thing in this sky that read as a drawn shape. Two scales because a real
  // base is walled off in places and sagging in others, and neither one alone looks like that.
  float rag = clamp(0.5 + (n2(vBase) * 0.65 + n2(vBase * 2.7 + 11.0) * 0.35 - 0.5) * 2.4, 0.0, 1.0);
  col *= mix(1.0, 0.62 + 0.72 * rag, floorShade);
  col += vec3(0.035, 0.05, 0.075) * floorShade;
  //  Three terms used to live here -- a rim lightening of the base, a silver edge, and a forward
  //  scatter glow -- and all three are gone, because all three are one sentence about the depth of
  //  the beam: at the rim of a base the pile is tens of metres thick rather than a thousand, so the
  //  base lightens towards its own edge on its own; the band of skin that curls round into the lit
  //  part is bright because its dSun is short; and looking towards the sun the whole chord votes at
  //  the entry attenuation.  Pasting them on was what a surface law left no choice about.
  // BACKLIT. Turn towards the sun and the hemisphere of a pile this pixel shows is the one the sun
  // is not on, so the body has to go DOWN as the air behind it goes up. This was found by holding
  // everything still and moving only the clock -- sky.time = 1650, sky.step(0), step(0, true) -- same
  // camera, same aircraft, all 43 piles), and reading a sunlit crown against the air beside it:
  // 0.222 of separation at the launch hour, 0.035 at half past five. The cumulus is the instrument
  // this game is flown with, and at 0.035 it has stopped being findable. Taking 0.30 at full phase
  // puts that crown 0.345 BELOW the air behind it -- a silhouette with its modelling still inside it,
  // which is what a backlit cumulus actually looks like. 0.45 and 0.60 were photographed against it
  // and came out as rocks: the turret detail goes first. The lobe is wide on purpose, because
  // "the shaded side is the side you see" is true a long way off the sun, not only inside its glare.
  // What this is NOT: light travelling through the pile, which the honest limits still disclaim.
  col *= 1.0 - ${BACKLIGHT.toFixed(2)} * pow(clamp(dot(ray, uSun), 0.0, 1.0), ${BACK_POW.toFixed(1)});
  // Airmass, and the end of a cloud.  Both fade into the sky that is actually behind this pixel
  // rather than into one flat haze colour: a thin cloud forty degrees up has to dissolve into blue,
  // or a sky full of evaporating cumulus comes out spotted with grey wads.
  //
  // It has to be the sky's own call, not a second derivation of it. This line was
  // mix(uHorizon, uZenith, pow(clamp(ray.y, 0.0, 1.0), 0.42)) -- the profile GLSL_AIR retired
  // because pow(t, 0.42) leaves its clamp at infinite slope, and this kept it after the terrain had
  // been moved over. Both halves of the mistake are measurable off a painted frame at the top of a
  // pile thirty kilometres out, where the ray is 0.6 degrees up: against the sky's 4 per cent of
  // zenith this asked for 15, and it also dropped the warm forward-scatter wedge and the glare the
  // sky adds at its own line, so a distant bank came out 110 units of 255 cooler than the air
  // behind it. A crisp cold edge along a cloud sheet, tilted because the sheet's top is nearer in
  // one azimuth than another, and sweeping as the aircraft turns: the operator's "the sky tilts
  // with the plane", with the camera itself level to six decimal places (tools/framefit.mjs).
  // No backticks in here: this whole shader is a JavaScript template literal.
  vec3 sky = airMass(ray);
  // The margin of a cumulus base is not a chord.  The floor is walled off in places and thin in
  // others, and what a pilot sees along its edge is that rag, not a circle -- which is why the base
  // used to read as the one drawn shape in this sky: a dark ellipse closed by a line straighter than
  // anything else on screen, harder than the sky beside it.  The rag that already breaks the
  // underside's tone is therefore asked to say where the margin is, and only at the margin
  // (floorShade says the bottom of a pile, vRad says how near its edge).  The crown keeps its
  // silhouette whole, because that edge is what tells you where a cloud is at ten kilometres; the
  // base gives up a line and gets back the ragged hem a real one has.
  // The rag MOVES the margin rather than deciding, per patch, whether this rim pixel is cloud or
  // sky. Scaling the dissolve by the rag -- which is what this did -- leaves the outer band of the
  // base dissolving in places and standing in others, and since the very edge of the base is the
  // one place it is seen against open sky, the standing patches survive as a hard dark arc with
  // open air between it and the cloud's own shaded belly. That is the detached sliver: not a
  // feature of the base but a second edge the dissolve drew behind the first. A thin cloud margin
  // is a boundary that wanders -- walled off here, pulled back there -- so the same rag displaces
  // the radius instead, by +-11 per cent of it, and the base keeps one edge: dark inside, sky
  // outside, ragged between.
  //  One more factor, and it is the angle this rag is allowed to exist at.  A hem is a fact about a
  //  boundary you look UP at; the disc it lives on is a plane, and a plane viewed edge-on has no
  //  room to express anything radial.  Look at a base along the horizon and the whole visible sliver
  //  of it sits between vRad 0.6 and 1.0 -- the rag's own width, in pixels, compressed to nothing --
  //  so the dissolve that softens a boiled base into sky instead drew the sky as a bright band and
  //  then the base as a hard dark line under it, a saucer's rim wider than the cloud it belonged to.
  //  Measured on the card frame by deleting the floor from the pass entirely: the line went with it.
  //  abs(), because the disc is read from underneath and the vertex normal is already turned to
  //  face down: what matters is how much of the plane's own face the eye is given, and that is one
  //  either side.
  float hem = floorShade * vFloor * abs(dot(N, V))
            * smoothstep(0.58, 1.0, clamp(vRad + (rag - 0.5) * 0.22, 0.0, 1.8));
  // Airmass is a statement about colour; thinness is a statement about alpha.  Now that this pass
  // blends, they are kept apart on purpose: the haze between here and the pile fades the cloud
  // toward the sky behind it, and the hem of a base with only tens of metres of water in it gives
  // the pixel BACK -- to the fields, to the next pile, to whatever the world actually put there --
  // rather than painting sky over it.  Painting is what the opaque version had to do, and a base
  // below the eye hanging its hem over fields came out punched full of blue holes.
  col = mix(col, sky, vFog);
  // How much of a BODY this pile has, out of how wide it is for its depth.  A cumulus ends on a
  // line you could cut yourself on -- that edge is most of what tells you where a cloud is at ten
  // kilometres, and it stays.  Something six times wider than it is deep is a veil, and a veil drawn
  // with the same hard outline is a plate slid under the sky, which is how every remnant and every
  // shallow puff in this game read.  So a flat pile keeps its colour and loses its edge: turned
  // away from the eye, near its own rim, it dissolves into the sky that is actually behind it.
  float body = 1.0 - smoothstep(2.4, 5.6, vSpread);   // the fed distribution ends at 2.8
  float outline = pow(clamp(1.0 - abs(dot(N, V)), 0.0, 1.0), 1.6);
  //  HOW MUCH CLOUD THIS PIXEL HIDES, AND WHERE THE CLOUD IS.
  //
  //  What a pixel of a shell hides is the medium this ray crosses, spent over the 90 m visibility
  //  length the model itself quotes for the inside of a cumulus.  Weight alone -- the pile's opacity
  //  on its own, as this line first had it -- said a fifth of a cloud was a fifth of a skin painted
  //  evenly, and a fifth of a skin with a cut edge is a sheet of film, which is how every remnant
  //  here read, including the one that fills the phone's opening frame.  With the chord in it a thin
  //  pile keeps the thickness its ray really crosses: substance in the middle, nothing at the rim.
  //
  //  Then the weight went wrong the other way, and that is the lesson worth keeping.  A pile that
  //  has lost water does not turn into frosted glass.  Cloud is two-phase -- droplet-laden air and
  //  clear air, with almost nothing in between, which is the only reason a cumulus has a boundary
  //  you could cut yourself on -- so multiplying optical depth by water made a young puff crossed
  //  150 m hand back 43 per cent of the sky behind it (0.83 of a visibility length) out of a cloud
  //  a pilot would call solid.  Blown plastic, measured on the 40 s frame.
  //
  //  What a dying cumulus does instead is evaporate INWARD.  The in-cloud water hardly changes; the
  //  AREA it covers shrinks, and the margin goes first.  So solidity -- the model's own ramp on the
  //  pile's water, imported from sky.js so that one medium carries one weight -- is read as an AREAL
  //  cloud fraction at full in-cloud density: the envelope's area times solidity is cloud, which puts
  //  the opaque core's RADIUS at sqrt(solidity) of the envelope's.  A fed pile is the whole envelope
  //  and is provably untouched; a pile at half its water is an opaque core at 0.71 of the radius with
  //  the sky coming in around it; a pile at the model's floor is no cloud at all, and gets there
  //  continuously rather than at a threshold invented downstream of the model.  (The other thing that
  //  used to be wrong here -- WHICH of the two walls gets to answer -- lives with alpha below.)
  //
  //  The 1e-4 keeps the ellipsoid solve off an infinite axis: at that radius even the deepest ray
  //  crosses a tenth of a metre of medium, and the alpha test below throws the fragment away.
  float tau = chord * sigma;
  // Nothing is thrown away on the strength of the ray alone any more: a fragment whose chord carries
  // no cloud is a fragment with no alpha, which gives the pixel back to the world instead of cutting
  // a hole in whatever was drawn before it.
  // Nothing is thrown away on the strength of the ray alone: a fragment whose chord carries no
  // cloud is now a fragment with no alpha, which gives the pixel back to the world instead of
  // cutting a hole in whatever was drawn before it.
  // How much of the cloud on this ray is packed into THIS pixel.  A decaying cumulus does not thin
  // evenly: it leaves pieces and clear air between them, and the field that already walls off its
  // base is the nearest thing this model has to where those pieces are.  The amplitude of the
  // argument is the water's own shortcoming -- (1 - vThin) -- so a fed pile is provably untouched,
  // and the clamp is floor-deep: the rag decides how much cloud a pixel carries, not whether the
  // pixel is cloud at all, because a field that can reach nothing turns a dying pile into confetti
  // with open sky between the pieces, at a scale where no real cloud has any holes in it.
  float piece = clamp(1.0 + (rag - 0.5) * 2.6 * (1.0 - vThin), 0.15, 1.8);
  float fill = 1.0 - exp(-tau * piece);
  // How much of this pixel is cloud: what the ray carries, less the outline a veil gives up so its
  // rim dissolves into whatever is genuinely behind it, less the ragged hem of a thin base.
  float alpha = fill * mix(1.0, 1.0 - 0.92 * outline, 1.0 - body) * (1.0 - hem * 0.85);
  // ONE WALL PER PIXEL.  chordThrough answers for the whole envelope, so the wall facing the eye
  // and the wall behind it are handed the same length -- and the moment this pass blends instead of
  // letting the depth test pick a winner, summing the two is two optical depths for one piece of
  // cloud.  It is worse than merely dense: looked up at from below, a pile's far wall is the sunlit
  // TOP of its dome, so the far pass laid bright colour underneath the shaded base and washed every
  // underside out to dishwater (measured on the 40 s frame, first version of the blend).  From
  // INSIDE a pile there is no wall facing the eye at all -- the shell around the cockpit is all
  // back-facing -- and that far pass is the only thing between the pilot and the fields.  So it is
  // weighted by how inside this pile the eye actually is: the model's own ramp, over the same 90 m
  // the frame's whiteness arrives on, and the other thirty piles in the sky stay silent.
  alpha *= mix(1.0, vInside, uFar);
  // A pixel cannot carry less than a level of contrast worth blending -- below that the fragment
  // costs every frame it is under to add nothing a person could notice.
  if (alpha < 0.004) discard;
  // Once the eye is inside, the inside of the shell is the wrong thing to show: the far wall is
  // nine tens-of-metres away, not one, and the surface between is droplets. This is what stops
  // flying into a cumulus painting the faceted grey room this used to.
  // From the inside, a cumulus is not a surface at all -- it is the medium the eye is standing in.
  // The shell has to be double-sided for a dissolving edge to work, and every backface in it used
  // to be drawn as a flat grey wall with straight edges, which is what a player met for the second
  // or two between the cloud's skin and the whiteness. Light leaving a point inside has this much
  // of left: exp(-range / visibility), the same law Sky.blindness asks of the eye, asked here of
  // the fragment. So the far wall simply is not there, near ones fade as you come at them, and
  // body keeps the term off the flat remnants, whose see-through edges are the thing itself.
  //  ...and the depth of it, which the first version of this term had none of. Multiplying the
  // backfaces onto the tint at full weight made every viewport inside a cumulus one flat gradient
  // with no distance in it, because the weight asked nothing about how much cloud the ray had left
  // to cross.  Beer-Lambert asks that question and gets a different answer for every pixel: a
  // lobe sixty metres away is still a lobe, a crown nine hundred metres away is whiteness.  So the
  // interior is a covering whose weight is the optical depth of this ray from the eye, ramped by
  // how far inside the pile the eye actually is (vInside) -- and where the pile thins out toward
  // its margin the skin survives, which is the one cue a pilot inside has that the variometer does
  // not give, and the difference between a whiteout with a direction in it and a blank.
  float wall = smoothstep(0.0, 0.30, dot(N, ray)) * body * vInside;
  col = mix(col, blindTint(ray, uSun), wall * (1.0 - exp(-length(vView) / BLIND_VIS)));
  // Everything else in the frame -- the next pile, the sky behind it -- is fogged by the medium
  // between here and there, which is the eye's own blindness.  Applying it to a fragment that has
  // just been mixed onto that same tint costs nothing, because blindTint is where both are going.
  col = blindMix(col, ray, uSun, uBlind);
  frag = vec4(col, alpha);
}`;

const VS_MESH = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in float aTint;
uniform mat4 uVP;
uniform mat4 uModel;
uniform float uFadeH;       // metres over which a beacon thins out; enormous for a solid body
out vec3 vNormal;
out float vTint;
out float vUp;
void main() {
  vNormal = mat3(uModel) * aNormal;
  vTint = aTint;
  vUp = clamp(aPos.y / uFadeH, 0.0, 1.0);
  gl_Position = uVP * uModel * vec4(aPos, 1.0);
}`;

const FS_MESH = `#version 300 es
precision highp float;
in vec3 vNormal;
in float vTint;
in float vUp;
uniform vec3 uSun;
uniform vec3 uTints[6];
uniform vec3 uFogGround;
uniform float uFog;
uniform float uAlpha;
uniform float uUnlit;
uniform float uBlind;   // attenuated by this object's own range: see Sky.blindness
out vec4 frag;
void main() {
  vec3 col = uTints[int(vTint + 0.5)];
  vec3 n = normalize(vNormal);
  float lam = max(dot(n, uSun), 0.0);
  vec3 lit = col * (0.42 + 0.66 * lam * vec3(1.04, 0.98, 0.9));
  // The sun is not the only thing in the sky, and for the surfaces it is not on that shows. A
  // glider's shaded side is lit by the dome above it and the fields below it, and those are
  // different colours: the first is the blue the sky pass paints, the second is grass light with a
  // green cast. One lobe for both -- which is what this was -- left every down-facing surface of
  // the aircraft at its ambient, and a hard turn *away* from the chase eye shows nothing but
  // down-facing surfaces: the wing became a dark blade on a bright field, silhouette by arithmetic.
  const float SKY_BOUNCE = 0.13;
  const float FIELDS_BOUNCE = 0.20;
  float facing = 0.5 + 0.5 * n.y;
  lit += vec3(0.46, 0.58, 0.78) * SKY_BOUNCE * facing + vec3(0.62, 0.66, 0.42) * FIELDS_BOUNCE * (1.0 - facing);
  // Sun-shading a sixteen-sided translucent tube gives sixteen vertical bars of alternating
  // brightness, which at two kilometres is a bundle of orange columns rather than a mark. What a
  // beacon is made of is light, so the marker asks to skip the lighting and keep only the fog.
  lit = mix(lit, col, uUnlit);
  lit = mix(lit, uFogGround, clamp(uFog, 0.0, 1.0));
  // No direction term here, because the only two things this pass draws are the glider a few
  // metres away and a beacon kilometres away -- and the caller has already folded range into the
  // weight, which is what lets the wingtip stay visible after the horizon has gone.
  lit = mix(lit, vec3(0.86, 0.88, 0.92), clamp(uBlind, 0.0, 1.0));
  // A light taper with height -- the crown still has to survive against clean sky at the horizon,
  // where a beacon that faded out before the top is a smudge on the ground line -- and a flare at
  // the foot, because a marker you are steering to has to say where it lands. Seen from low over
  // the ground the column is edge-on and the ring painted under it is three pixels high: the flare
  // is the part of the answer that survives that.
  frag = vec4(lit, min(uAlpha * (1.0 - 0.55 * vUp * vUp) + uAlpha * 1.6 * exp(-vUp * 26.0), 1.0));
}`;

/*
 * The flock, drawn as one triangle soup in world space.
 *
 * A bird is six triangles and two hundred birds are one draw call, which is the wrong way round for
 * a hero object and the right way round for a swarm: nothing here needs a matrix, a normal or a
 * texture, and the whole pass costs less than one cumulus. What they need instead is to read as
 * *animals at a distance*, which is a question about contrast against whatever is behind them -- so
 * the only shading they get is the haze they are seen through, and the haze is the colour of the
 * sky's floor because anything far enough to be fogged is near the horizon line.  The alpha each
 * vertex carries is the other half of that: see the ink law in `Flock.fill`.
 */
const VS_BIRD = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in float aShade;
layout(location = 2) in float aInk;
uniform mat4 uVP;
uniform vec3 uCam;
out float vShade;
out float vInk;
out float vFog;
void main() {
  vShade = aShade;
  vInk = aInk;
  vFog = clamp(1.0 - exp(-pow(distance(aPos, uCam) / 9500.0, 1.7)), 0.0, 1.0);
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

const FS_BIRD = `#version 300 es
precision highp float;
in float vShade;
in float vInk;
in float vFog;
uniform vec3 uFogGround;
uniform float uBlind;
out vec4 frag;
void main() {
  // A swift against a bright sky is a dark mark, not a lit object. The one distinction worth keeping
  // is between the body, which is nearly black, and a wing held between you and the sun, which lets
  // a little through -- that difference is why a flock seen from below is patchy rather than solid,
  // and it is the only reason this shader exists instead of a flat colour.
  vec3 ink = mix(vec3(0.045, 0.050, 0.065), vec3(0.145, 0.150, 0.175), vShade);
  vec3 col = mix(ink, uFogGround, vFog);
  // The alpha is the bird's own apparent size, priced by Flock.fill: a swift near enough to cover the
  // footprint it is drawn at arrives as ink, and one too far away arrives as that much of a mark
  // rather than a whole mark too big for itself.
  frag = vec4(mix(col, vec3(0.86, 0.88, 0.92), clamp(uBlind, 0.0, 1.0)), clamp(vInk, 0.0, 1.0));
}`;

const VS_TRAIL = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aTint;
layout(location = 2) in vec2 aCorner;
uniform mat4 uVP;
uniform vec3 uCam;
out vec4 vTint;
out vec2 vCorner;
out float vFog;
void main() {
  vTint = aTint;
  // The same range law the flock and the glider use, so a two-kilometre marking pales exactly as
  // much as a two-kilometre bird does and the marking never becomes the thing that shows haze.
  vFog = clamp(1.0 - exp(-pow(distance(aPos, uCam) / 9500.0, 1.7)), 0.0, 1.0);
  // The quad is already built facing the eye, at a size solved into metres at its own range, so the
  // vertex shader needs no billboard math and the corner only has to survive to the fragment stage.
  vCorner = aCorner;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

const FS_TRAIL = `#version 300 es
precision highp float;
in vec4 vTint;
in vec2 vCorner;
in float vFog;
uniform vec3 uFogGround;
uniform float uBlind;
out vec4 frag;
void main() {
  // A marking on the sky rather than an object in it: the colour is the reading, so nothing may be
  // done to the hue -- no sun, no shading. What distance and cloud are allowed to do is take its
  // contrast away, in the same order as everything else in the frame.
  // The square is sanded to a disc on the corner the vertex carried: a square of amber is the shape a
  // hash makes, and this mark has to read as air rather than as a pixel of the user interface.
  float disc = smoothstep(1.0, 0.12, length(vCorner));
  if (disc <= 0.0) discard;
  vec3 col = mix(vTint.rgb, uFogGround, vFog);
  float a = vTint.a * (1.0 - 0.85 * vFog) * disc;
  frag = vec4(mix(col, vec3(0.86, 0.88, 0.92), clamp(uBlind, 0.0, 1.0)), a);
}`;

/**
 * @param {WebGL2RenderingContext} gl @param {number} type @param {string} src
 * @returns {WebGLShader}
 */
function compile(gl, type, src) {
  const sh = gl.createShader(type);
  // A null here means the context is lost or exhausted. Checked because passing one on buys a
  // TypeError two calls later that names `shaderSource`, not the thing that actually failed.
  if (sh === null) throw new Error('WebGL gave no shader object');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(`shader failed to compile: ${gl.getShaderInfoLog(sh)}`);
  }
  return sh;
}

/**
 * @param {WebGL2RenderingContext} gl @param {string} vs @param {string} fs
 * @param {string[]} uniforms the program's whole interface, checked against the link in both
 *   directions below -- which is what caught the cloud shadows that went nowhere
 * @returns {{p: WebGLProgram, u: Record<string, WebGLUniformLocation|null>}}
 */
function program(gl, vs, fs, uniforms) {
  const p = gl.createProgram();
  if (p === null) throw new Error('WebGL gave no program object');
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(`program failed to link: ${gl.getProgramInfoLog(p)}`);
  }
  // This list is the program's whole interface, so hold it to that in both directions.  Setting a
  // location that came back null is discarded without a word, which is how a scene ends up black
  // with no error anywhere -- and how a feature ships that has never once been drawn.  The other
  // direction is the one that caught the cloud shadows: the terrain shader declared `uShadow`,
  // nobody asked the linker for it, and every shadow cast that evening landed nowhere.
  /** @type {Set<string>} */
  const active = new Set();
  const nUniform = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < nUniform; i += 1) {
    const info = gl.getActiveUniform(p, i);
    if (info === null) throw new Error(`uniform ${i} of the linked program has no name`);
    active.add(info.name.replace(/\[0\]$/, ''));
  }
  const wanted = new Set(uniforms);
  const absent = [...wanted].filter((n) => !active.has(n));
  const unsought = [...active].filter((n) => !wanted.has(n));
  if (absent.length > 0 || unsought.length > 0) {
    throw new Error('uniform list does not match the linked program: asked for but not in the '
      + `shader [${absent.join(', ')}]; in the shader but not asked for [${unsought.join(', ')}]`);
  }
  /** @type {Record<string, WebGLUniformLocation|null>} */
  const u = {};
  for (const name of uniforms) u[name] = gl.getUniformLocation(p, name);
  return {
    p,
    u: new Proxy(u, {
      // A missing uniform is undefined rather than a thrown typo, and `program` has already
      // refused to link one that the uniform list did not ask for. Symbols are not uniforms.
      get: (map, name) => (typeof name === 'string' ? map[name] : undefined),
      has: (map, name) => name in map,
    }),
  };
}

/**
 * Where the aileron hinge runs across a wing, in chord fractions aft of the leading edge.
 *
 * The break is the longest thing on the upper surface that is not the surface's own edge, which is
 * what survives a view that flattens the planform: at the banks this game is spent in the deck is a
 * few pixels wide, and this line is the only thing running along it.
 */
const HINGE_CHORD = 0.58;

/**
 * Points per surface around a section. The nose is where the curvature is, so `sectionLoop` spaces
 * them by cosine and the first facet stands 22 mm off the leading edge of a 1.28 m root chord.
 */
const SECTION_POINTS = 12;

/**
 * One section of a lifting surface, as a closed loop of points in chord fractions.
 *
 * A slab is the wrong shape to be seen in. The chase eye meets a rolled wing within a few degrees of
 * its own plane -- 7.5 degrees at full bank on a desktop frame, per `src/cam.js` -- so the whole
 * airframe arrives as the *edge* of everything, and a box's edge is one quad carrying one normal. At
 * full bank the wing projected as a flat-toned bar four pixels wide and 470 px long across the
 * middle of the picture, which reads as a scratch on the world rather than as a wing
 * (`tests/golden/turn.png`, looked at 2026-12-19). A section is a rounded nose and a wedge aft, so
 * its normals turn through a half-turn on the way round: the same four pixels then carry a lit nose,
 * a shaded flank and a dark trailing wedge, which is what a photograph of a turning sailplane shows.
 * The argument is stronger for the stabiliser still, which had no edge faces at all -- an upper
 * surface and a lower surface meeting in midair, so seen near its plane you could look through it.
 *
 * The closed forms are NACA's four-digit pair, a thickness distribution on a cambered mean line
 * (NACA TR 537, written out at
 * https://en.wikipedia.org/wiki/NACA_airfoil#Equations_for_the_normal_cambered_plate_thickness_shapes).
 * Both are fractions of chord here. `thick` reproduces what the slab's own half-thicknesses already
 * said -- 0.176 m of 1.28 m at the root and 0.028 m of 0.40 m at the tip -- and a camber of four
 * parts in a hundred at the root, going flat outboard, is the class of section a 15 m sailplane
 * carries. The coefficient on the fourth power is the blunt one, -0.1015 rather than -0.1036, which
 * leaves a trailing edge some six millimetres thick at the root instead of a mathematical line you
 * can see the sky through: it has to be drawn, because it is one of the faces an edge-on view meets.
 *
 * @param {number} thick total thickness over chord
 * @param {number} camber the mean line's peak rise over chord
 * @param {{deck: number, aft: number, belly: number, edge: number}} tints
 * @returns {{x: number, y: number, tint: number}[]} chord fractions aft and up, with the tint of the
 *   facet starting at each point, walking the outline nose-to-tail over the top
 */
function sectionLoop(thick, camber, tints) {
  const CREST = 0.42;   // where the mean line crests, in chord fractions
  /** @type {number[][]} */
  const upper = [];
  /** @type {number[][]} */
  const lower = [];
  let top = 0;
  for (let i = 0; i <= SECTION_POINTS; i += 1) {
    // Cosine spacing puts the points where the curvature is. Spacing them evenly along the chord
    // leaves the nose one flat facet, and the nose is the part of a section you can never mistake.
    const xi = (1 - Math.cos((i / SECTION_POINTS) * Math.PI)) / 2;
    const yt = 5 * thick * (0.2969 * Math.sqrt(xi) - 0.1260 * xi - 0.3516 * xi * xi
      + 0.2843 * xi * xi * xi - 0.1015 * xi * xi * xi * xi);
    const yc = xi <= CREST
      ? (camber / (CREST * CREST)) * (2 * CREST * xi - xi * xi)
      : (camber / ((1 - CREST) * (1 - CREST))) * ((1 - 2 * CREST) + 2 * CREST * xi - xi * xi);
    top = Math.max(top, yc + yt);
    upper.push([xi, yc + yt]);
    lower.push([xi, yc - yt]);
  }
  // Sit the section by its deck. The upper edge is the line a pilot reads the bank against, and it
  // is the one line in here that must not move out from under that reading; camber is paid for by
  // lifting the nose and the belly instead.
  const sink = thick - top;
  /** @type {{x: number, y: number, tint: number}[]} */
  const loop = [];
  for (let i = 0; i <= SECTION_POINTS; i += 1) {
    loop.push({
      x: upper[i][0],
      y: upper[i][1] + sink,
      tint: upper[i][0] < HINGE_CHORD ? tints.deck : tints.aft,
    });
  }
  loop[SECTION_POINTS].tint = tints.edge;
  for (let i = SECTION_POINTS; i >= 0; i -= 1) {
    loop.push({ x: lower[i][0], y: lower[i][1] + sink, tint: tints.belly });
  }
  return loop;
}

// Wing stations out the right half-span: the two chord ends, thickness over chord, the mean line's
// camber, and the dihedral that lifts the tips. Taper and thickness fall off the way a real
// root-to-tip does.
//
// `le` is the leading edge, which under +x forward is the *larger* of the two ends. They were
// named the other way round and a slab could not show it: the deck's two-tone break has been
// running 0.2 m forward of where an aileron hinge sits, and the winglet below has been sweeping
// its tip forward instead of aft. A section shows both, so the names now say what is meant.
//
// Both this and the stabiliser start *inside* the hull, and that is load-bearing. The hull is
// 0.305 m half-width at its widest and the wing used to begin at z = 0.34, which left a slot of
// daylight along the join: seen from the chase camera the aircraft grew a notch under the wing
// root, because there was nothing there to draw. A surface grows out of a fuselage; it does not
// hover next to one. The first station is buried, so the visible wing starts where it always did
// and the join is filled.
/**
 * One loft station of the mainplane, in the airframe: `z` outboard, `le` and `te` the chord ends
 * (+x forward, so the leading edge is the larger one), `tc` thickness over chord, `cam` the mean
 * line's peak rise over chord, `y` height. At module scope because `tools/framefit.mjs` measures the
 * drawn wing across itself and has to stand at the same stations.
 */
export const WING_STATIONS = [
  { z: 0.02, le: 0.66, te: -0.62, tc: 0.138, cam: 0.040, y: 0.30 },
  { z: 0.34, le: 0.66, te: -0.62, tc: 0.138, cam: 0.040, y: 0.30 },
  { z: 2.30, le: 0.56, te: -0.54, tc: 0.131, cam: 0.034, y: 0.37 },
  { z: 4.70, le: 0.45, te: -0.44, tc: 0.117, cam: 0.026, y: 0.45 },
  { z: 6.70, le: 0.33, te: -0.33, tc: 0.100, cam: 0.018, y: 0.52 },
  { z: 7.50, le: 0.20, te: -0.20, tc: 0.070, cam: 0.010, y: 0.55 },
];

/**
 * A 15 m sailplane, in metres: +x forward, +y up, +z right wing.
 *
 * Lofted from cross-sections rather than placed by eye, with each quad's winding chosen so its
 * normal agrees with an outward reference vector. That is the whole reason for the `outward`
 * argument: a hand-built aircraft from a hand-built mesh either has holes in it or a face pointing
 * the wrong way, and on a body this small against the sky a flipped face is a black bite out of the
 * silhouette.
 */
export function gliderMesh() {
  /** @type {number[]} */
  const pos = [];
  /** @type {number[]} */
  const nrm = [];
  /** @type {number[]} */
  const tint = [];
  const WHITE = 0;
  const CANOPY = 1;
  const RED = 2;
  // Two tints exist because of one frame: a banked wing seen near edge-on is all upper surface,
  // all of it out of the sun, and one flat value across 15 m projects as a blade you cannot read as
  // an aircraft. What breaks that is a line running *along* the wing rather than across it, which a
  // real sailplane has anyway -- an aileron hinge, and a belly that is not the same colour as a deck.
  const UNDERSIDE = 3;
  const AILERON = 4;
  // The sixth tint is the starboard nav light, and it exists because of what a banked wing looks
  // like from a chase frame that refuses to roll: past 40 degrees the wing is one line, and a line
  // with two identical ends does not say which way it is turned. Port red, starboard green is the
  // convention every aircraft wears, for exactly this reason -- it is the one reading of a distant
  // aeroplane that does not depend on seeing any of its surfaces.
  const NAV = 5;

  /**
   * @param {Vec3} a @param {Vec3} b @param {Vec3} c @param {Vec3} d four corners
   * @param {number} t which tint from the palette
   * @param {Vec3} outward a vector known to point off the hull, to fix the winding
   * @returns {void}
   */
  function quad(a, b, c, d, t, outward) {
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    let nx = e1[1] * e2[2] - e1[2] * e2[1];
    let ny = e1[2] * e2[0] - e1[0] * e2[2];
    let nz = e1[0] * e2[1] - e1[1] * e2[0];
    const n = Math.hypot(nx, ny, nz) || 1;
    nx /= n; ny /= n; nz /= n;
    let order = [a, b, c, d];
    if (nx * outward[0] + ny * outward[1] + nz * outward[2] < 0) {
      order = [a, d, c, b];
      nx = -nx; ny = -ny; nz = -nz;
    }
    // Four corners are not a primitive. These go into a `TRIANGLES` array, which reads three at a
    // time and takes the first vertex of the next quad along for the fourth -- so until this was
    // split, every aircraft and every turnpoint marker in the scene was drawn as a crumpled star
    // of shards with two thirds of its faces missing. Six vertices, and the two halves share the
    // diagonal a-c so the winding of both matches the face normal.
    order = [order[0], order[1], order[2], order[0], order[2], order[3]];
    for (const v of order) {
      pos.push(v[0], v[1], v[2]);
      nrm.push(nx, ny, nz);
      tint.push(t);
    }
  }

  /**
   * Run one spanwise panel between two stations, all the way round the section.
   *
   * The loop is closed, so the rounded nose and the blunt trailing edge are faces like any other and
   * not gaps an edge-on view can see through. Each station carries its own loop because the thickness
   * tapers with the chord, and a panel whose two ends shared one loop would step at every station.
   *
   * @param {{le: number, te: number, y: number}} a the inboard station
   * @param {{le: number, te: number, y: number}} b the outboard one
   * @param {number} az @param {number} bz their spanwise positions, this side's sign applied
   * @param {{x: number, y: number, tint: number}[]} la @param {{x: number, y: number, tint: number}[]} lb
   * @returns {void}
   */
  function loft(a, b, az, bz, la, lb) {
    const ca = a.le - a.te;
    const cb = b.le - b.te;
    for (let k = 0; k < la.length; k += 1) {
      const p = la[k];
      const q = la[(k + 1) % la.length];
      const pr = lb[k];
      const qr = lb[(k + 1) % lb.length];
      quad([a.le - p.x * ca, a.y + p.y * ca, az], [a.le - q.x * ca, a.y + q.y * ca, az],
        [b.le - qr.x * cb, b.y + qr.y * cb, bz], [b.le - pr.x * cb, b.y + pr.y * cb, bz],
        p.tint, [0.5 - 0.5 * (p.x + q.x), 0.5 * (p.y + q.y), 0]);
    }
  }

  /**
   * Close the outboard end of a lofted surface with a fan over its own section, so the tip is a
   * blunt end rather than the mouth of a tube.
   *
   * @param {{x: number, y: number, tint: number}[]} loop the section at this station
   * @param {number} le @param {number} chord @param {number} y the station, in the airframe
   * @param {number} z spanwise @param {number} side which wing @param {number} tint
   * @returns {void}
   */
  function capSection(loop, le, chord, y, z, side, tint) {
    for (let k = 0; k < loop.length; k += 1) {
      const p = loop[k];
      const q = loop[(k + 1) % loop.length];
      quad([le - 0.5 * chord, y, z], [le - p.x * chord, y + p.y * chord, z],
        [le - q.x * chord, y + q.y * chord, z], [le - q.x * chord, y + q.y * chord, z],
        tint, [0, 0, side]);
    }
  }

  // Fuselage stations: half-width, belly and deck height. Tapered to a point at both ends so the
  // tube closes itself and there is no cap to see through.
  const FUSE = [
    { x: -3.50, w: 0.012, lo: 0.18, hi: 0.20 },
    { x: -2.60, w: 0.095, lo: 0.10, hi: 0.29 },
    { x: -1.35, w: 0.195, lo: 0.05, hi: 0.43 },
    { x: -0.55, w: 0.285, lo: 0.03, hi: 0.55 },
    { x: 0.60, w: 0.305, lo: 0.03, hi: 0.56 },
    { x: 1.50, w: 0.295, lo: 0.06, hi: 0.46 },
    { x: 2.50, w: 0.215, lo: 0.11, hi: 0.33 },
    { x: 3.32, w: 0.030, lo: 0.19, hi: 0.21 },
  ];
  for (let i = 0; i < FUSE.length - 1; i += 1) {
    const a = FUSE[i];
    const b = FUSE[i + 1];
    // The canopy is the front third of the deck, and it is the only dark thing on a white plane.
    const deck = a.x > -0.75 && a.x < 1.1 ? CANOPY : WHITE;
    quad([a.x, a.hi, -a.w], [b.x, b.hi, -b.w], [b.x, b.hi, b.w], [a.x, a.hi, a.w], deck, [0, 1, 0]);
    quad([a.x, a.lo, -a.w], [b.x, b.lo, -a.w], [b.x, b.lo, a.w], [a.x, a.lo, a.w], UNDERSIDE,
      [0, -1, 0]);
    quad([a.x, a.lo, -a.w], [b.x, b.lo, -a.w], [b.x, b.hi, -b.w], [a.x, a.hi, -a.w], WHITE, [0, 0, -1]);
    quad([a.x, a.lo, a.w], [b.x, b.lo, a.w], [b.x, b.hi, a.w], [a.x, a.hi, a.w], WHITE, [0, 0, 1]);
  }

  // The loft stations are `WING_STATIONS`, at module scope: `tools/framefit.mjs`
  // measures the drawn wing across itself and has to use the same ones.
  const PLAIN = { deck: WHITE, aft: AILERON, belly: UNDERSIDE, edge: WHITE };
  for (const side of [-1, 1]) {
    const nav = side > 0 ? NAV : RED;
    // The nav colour goes on the outboard panel, deck and belly both, for the reason the winglet
    // below gives: the wing's end is what a flattening view must not be allowed to eat, and in a
    // turn away from the chase eye it is the underside that faces it.
    const navTints = { deck: nav, aft: nav, belly: nav === RED ? RED : UNDERSIDE, edge: nav };
    for (let i = 0; i < WING_STATIONS.length - 1; i += 1) {
      const a = WING_STATIONS[i];
      const b = WING_STATIONS[i + 1];
      const tints = i === WING_STATIONS.length - 2 ? navTints : PLAIN;
      loft(a, b, a.z * side, b.z * side,
        sectionLoop(a.tc, a.cam, tints), sectionLoop(b.tc, b.cam, tints));
    }
    const tip = WING_STATIONS[WING_STATIONS.length - 1];
    capSection(sectionLoop(tip.tc, tip.cam, navTints), tip.le, tip.le - tip.te, tip.y,
      tip.z * side, side, nav);
    // Winglets, in the nav colour of the side they stand on.
    //
    // They are on a 15 m sailplane for the reason they are on any 15 m sailplane -- induced drag --
    // and here they do the one job the paint above cannot. At the banks this game is spent in the
    // chase eye sees the wing within a few degrees of its own plane: measured on the painted frame
    // at the stop, the tip's red band is one pixel on the up wing and nothing at all on the down
    // one, because no colour survives being one pixel wide. A plate *out* of the wing's plane does
    // survive, because the eye sits inboard of the tips and meets the plate face-on at every bank.
    // So this is where the wing ends, and the angle it leans at is the angle the wing leans at.
    //
    // Its top corner sweeps aft, which is how a winglet is built: the corner is the furthest thing
    // out on the aircraft and it is the mark the eye finds first at a steep bank, so it should agree
    // with the wing's own trailing edge rather than point the way the air is coming from.
    // Both faces are drawn: the chase view and the look-back view see one each, and so does the
    // other glider coming the other way. The base is buried 0.1 m into the wing for the same reason
    // the wing root is buried in the hull -- a surface grows out of another one; it does not hover
    // beside it with daylight along the join.
    const wz = WINGLET_Z * side;
    for (const facing of [1, -1]) {
      quad([0.24, 0.45, wz], [-0.26, 0.45, wz], [-0.14, WINGLET_TOP, wz], [0.06, WINGLET_TOP, wz],
        nav, [0, 0, side * facing]);
    }
  }

  // Tail: a horizontal stabiliser, then the fin and the elevator as one plate.
  const TAIL = [
    // Same story: the tail cone is down to 0.06 m half-width here, so a stabiliser rooted at 0.18
    // was a plate standing behind the aircraft with a gap you could fly a bird through.
    { z: 0.02, le: -2.82, te: -3.28, tc: 0.130, cam: 0.010, y: 0.22 },
    { z: 0.18, le: -2.82, te: -3.28, tc: 0.130, cam: 0.010, y: 0.22 },
    { z: 1.15, le: -3.10, te: -3.46, tc: 0.122, cam: 0.010, y: 0.24 },
    { z: 1.92, le: -3.38, te: -3.62, tc: 0.100, cam: 0.010, y: 0.26 },
  ];
  // Nearly flat, which is what a stabiliser is: the mainplane's camber is what carries the aircraft
  // and the tail is there to trim it, so it wears one part of camber in a hundred of its own.
  const TAIL_TINTS = { deck: WHITE, aft: WHITE, belly: UNDERSIDE, edge: WHITE };
  for (const side of [-1, 1]) {
    for (let i = 0; i < TAIL.length - 1; i += 1) {
      const a = TAIL[i];
      const b = TAIL[i + 1];
      loft(a, b, a.z * side, b.z * side,
        sectionLoop(a.tc, a.cam, TAIL_TINTS), sectionLoop(b.tc, b.cam, TAIL_TINTS));
    }
    const tip = TAIL[TAIL.length - 1];
    capSection(sectionLoop(tip.tc, tip.cam, TAIL_TINTS), tip.le, tip.le - tip.te, tip.y,
      tip.z * side, side, WHITE);
  }
  for (const side of [-1, 1]) {
    quad([-3.05, 0.24, 0.02 * side], [-3.62, 1.52, 0.02 * side], [-3.86, 1.52, 0.02 * side],
      [-3.42, 0.24, 0.02 * side], WHITE, [0, 0, side]);
    // The red is the fin's own top band, cut from the fin's edges, and not a tab hung off the back
    // of it: the old corners ran to x = -4.02, a quarter metre aft of the fin, and read as a small
    // red flag following the aircraft.
    quad([-3.54, 1.34, 0.04 * side], [-3.82, 1.34, 0.04 * side], [-3.86, 1.52, 0.04 * side],
      [-3.62, 1.52, 0.04 * side], RED, [0, 0, side]);
  }
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), tint: new Float32Array(tint) };
}

/** A turnpoint column: four sides and a ground ring's worth of quads, translucent. */
/**
 * @param {number} radius @param {number} height
 * @returns {{pos: Float32Array, nrm: Float32Array, tint: Float32Array}}
 */
function markerMesh(radius, height) {
  /** @type {number[]} */
  const pos = [];
  /** @type {number[]} */
  const nrm = [];
  /** @type {number[]} */
  const tint = [];
  const seg = 16;
  for (let i = 0; i < seg; i += 1) {
    const a0 = (i / seg) * Math.PI * 2;
    const a1 = ((i + 1) / seg) * Math.PI * 2;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    pos.push(c0 * radius, 0, s0 * radius, c1 * radius, 0, s1 * radius,
      c1 * radius, height, s1 * radius, c0 * radius, height, s0 * radius);
    for (let k = 0; k < 4; k += 1) { nrm.push(c0, 0, s0); tint.push(0); }
  }
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), tint: new Float32Array(tint) };
}

/**
 * Where this frame's clouds darken the ground, in the form the terrain shader wants.
 *
 * A shadow is one ray per cloud: follow the sun back from the cloud base until it reaches sea
 * level and put the patch there. It is the same arithmetic that puts a sundial's gnomon shadow
 * where it goes, and it is why a high sun keeps the shadow near its column. The nearest clouds
 * are the only ones that matter -- twelve patches is what fits in a uniform array and what you
 * can see at once.
 */
/**
 * @param {import('./sky.js').Cloud[]} clouds @param {Vec3} sun @param {Vec3} eye
 * @param {Float32Array} out @returns {number}
 */
export function cloudShadows(clouds, sun, eye, out) {
  const reach = sun[1] > 0.08 ? 1 / sun[1] : 0;
  const picked = [];
  for (const c of clouds) {
    if (c.opacity < 0.05) continue;
    picked.push({ d: (c.x - eye[0]) ** 2 + (c.z - eye[2]) ** 2, c });
  }
  picked.sort((a, b) => a.d - b.d);
  let n = 0;
  for (const { c } of picked) {
    if (n >= 12) break;
    out[n * 4] = c.x - sun[0] * c.base * reach;
    out[n * 4 + 1] = c.z - sun[2] * c.base * reach;
    out[n * 4 + 2] = c.r * 1.05;
    out[n * 4 + 3] = 0.5 * c.opacity;
    n += 1;
  }
  return n;
}

/** The five rings: cell size and the hole in the middle, in cells. */
export const RINGS = [
  { cell: 50, hole: 0 },
  { cell: 100, hole: 16 },
  { cell: 200, hole: 16 },
  { cell: 400, hole: 16 },
  { cell: 800, hole: 16 },
  // One more ring than looks reasonable: the drawn ground has to out-run the haze, because the
  // alternative is a horizon where the landscape stops and the sky's floor begins.
  { cell: 1600, hole: 16 },
];
const GRID = 64;

/** How far the drawn ground reaches from the eye, metres: the outer ring's half-extent. The terrain
 *  shader fades the landscape onto the air on this radius, so it is a promise between the mesh and
 *  the haze rather than a number in a shader -- `GROUND_REACH / 0.586` is where that fade starts. */
const GROUND_REACH = (GRID / 2) * RINGS[RINGS.length - 1].cell;

/** @param {number} hole how far in the innermost ring starts, as a fraction of the radius */
function ringIndices(hole) {
  const idx = [];
  for (let j = 0; j < GRID; j += 1) {
    for (let i = 0; i < GRID; i += 1) {
      if (hole > 0) {
        // `hole` is the radius of the inner ring's coverage measured in this ring's cells:
        // cell sizes double each ring, so the ring inside covers 16 of mine either side.
        const lo = GRID / 2 - hole;
        const hi = GRID / 2 + hole;
        if (i >= lo && i < hi && j >= lo && j < hi) continue;
      }
      const a = j * (GRID + 1) + i;
      idx.push(a, a + 1, a + GRID + 2, a, a + GRID + 2, a + GRID + 1);
    }
  }
  return new Uint16Array(idx);
}

/**
 * One frame's worth of the world, handed over by `app.js` and read once.
 *
 * Everything the shaders need and nothing they can derive for themselves: the sun, the wind at
 * cirrus height, and the blindness the model measured at the eye. `markers` is absent when the
 * day's task is finished or there is none.
 *
 * @typedef {{cam: {eye: Vec3, center: Vec3, up: Vec3, fovy: number},
 *   time: number, sun: Vec3, sky: import('./sky.js').Sky,
 *   wind: {x: number, z: number}, flock: import('./birds.js').Flock,
 *   trail: import('./trail.js').Trail,
 *   glider: Ship,
 *   rival: Ship|null,
 *   markers?: Array<{x: number, y: number, z: number}>, blind: number}} Frame
 *
 * @typedef {{x: number, y: number, z: number, heading: number, gamma: number, bank: number}} Ship
 *   one sailplane: where it is and how it is pointed. `rival` is the same shape because the renderer
 *   has no business knowing which of the two it is painting -- the livery is the only difference.
 */

/**
 * @param {HTMLCanvasElement} canvas @param {Heightmap} heightmap
 */
export function createRenderer(canvas, heightmap) {
  const context = canvas.getContext('webgl2', {
    antialias: true, alpha: false, powerPreference: 'high-performance',
  });
  if (context === null) throw new Error('WebGL2 is not available in this browser');
  // Named apart rather than narrowing `context` in place: the draw pass is a closure, and a
  // closure only sees the declared type, so `gl` has to be the non-null kind from here on.
  /** @type {WebGL2RenderingContext} */
  const gl = context;

  const sky = program(gl, VS_SKY, FS_SKY,
    ['uRight', 'uUp', 'uFwd', 'uTanX', 'uTanY', 'uSun', 'uZenith', 'uHorizon', 'uWind', 'uTime',
      'uBlind', 'uEye']);
  const terrain = program(gl, VS_TERRAIN, FS_TERRAIN,
    ['uVP', 'uOrigin', 'uCell', 'uHeight', 'uTexel', 'uCam', 'uSun', 'uHorizon', 'uZenith',
      'uField', 'uFieldDir', 'uShadow', 'uShadowCount', 'uMark', 'uBlind', 'uReach']);
  const cloud = program(gl, VS_CLOUD, FS_CLOUD,
    ['uVP', 'uCam', 'uFogFar', 'uSun', 'uSunTint', 'uShade', 'uZenith', 'uHorizon', 'uBlind',
      'uFar']);
  const mesh = program(gl, VS_MESH, FS_MESH,
    ['uVP', 'uModel', 'uFadeH', 'uUnlit', 'uSun', 'uTints', 'uFogGround', 'uFog', 'uAlpha',
      'uBlind']);

  // --- buffers
  const quadBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]),
    gl.STATIC_DRAW);

  const cellBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, cellBuf);
  const cells = new Float32Array((GRID + 1) * (GRID + 1) * 2);
  for (let j = 0; j <= GRID; j += 1) {
    for (let i = 0; i <= GRID; i += 1) {
      cells[(j * (GRID + 1) + i) * 2] = i;
      cells[(j * (GRID + 1) + i) * 2 + 1] = j;
    }
  }
  gl.bufferData(gl.ARRAY_BUFFER, cells, gl.STATIC_DRAW);

  const fullIndices = ringIndices(0);
  const fullIbo = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, fullIbo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, fullIndices, gl.STATIC_DRAW);
  /** @type {Array<WebGLBuffer|null>} */
  const annulusIbo = [];
  for (let i = 1; i < RINGS.length; i += 1) {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ringIndices(RINGS[i].hole), gl.STATIC_DRAW);
    annulusIbo.push(b);
  }
  const annulusCount = annulusIbo.map((_, i) => ringIndices(RINGS[i + 1].hole).length);

  const heightTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, heightTex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, MAP_SAMPLES, MAP_SAMPLES, 0, gl.RED, gl.FLOAT, heightmap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  // --- the cumulus pile: one closed surface, instanced once per cloud
  // Clouds nearer than this are always drawn; beyond it they are a few pixels against a washed-out
  // horizon, and the pile's vertex shader is not free on a phone.  The list is sorted so the sky
  // empties from the far end: a cloud you are flying towards is never the one that gets dropped.
  const CLOUD_RANGE = 45000;
  const MAX_CLOUDS = 96;
  const CLOUD_FLOATS = 10;
  // (turn, height, kind) per vertex: the dome is a 96 x 28 grid of height strips and the floor is
  // a fan out to the dome's own lowest ring.  The count is what the pile's own lobe field needs:
  // at 40 x 18 its two finest octaves were above the shell's sampling, so they landed as per-vertex
  // jitter instead of as silhouette.  `kind` is all the vertex shader needs to know about
  // a vertex, because everything else about the shape is a function of its own coordinates.
  const cloudVerts = (() => {
    const turns = 96;
    const rings = 28;
    /** @type {number[]} */
    const out = [];
    /** @param {number} t @param {number} h @param {number} kind */
    const at = (t, h, kind) => out.push(t, h, kind);
    for (let j = 0; j < rings; j += 1) {
      const h0 = j / rings;
      const h1 = (j + 1) / rings;
      for (let i = 0; i < turns; i += 1) {
        const a = i / turns;
        const b = (i + 1) / turns;
        at(a, h0, 0); at(a, h1, 0); at(b, h1, 0);
        at(a, h0, 0); at(b, h1, 0); at(b, h0, 0);
      }
    }
    // The floor's fan, wound to match the dome.  Both have to come out counter-clockwise seen from
    // OUTSIDE the closed surface, or front-face culling drops one of them whole -- and nothing
    // noticed for the whole life of this mesh because the cloud pass never turned CULL_FACE on, so
    // the depth test sorted the walls instead and a backwards floor was simply double-sided.  The
    // dome is (a,h0)(a,h1)(b,h1) with p = (f cos, y, f sin), whose cross product points outward;
    // centre-rim(i+1)-rim(i) pointed UP out of a surface whose outward normal is down (the vertex
    // shader forces it: `n = n.y > 0.0 ? -n : n`), so the order here is reversed.  Shading is
    // unaffected either way -- it comes from the analytic normal, not from the winding -- which is
    // exactly why the bug hid: the disc shaded correctly and still vanished the moment it was culled.
    for (let i = 0; i < turns; i += 1) {
      at(0, 0, 1); at(i / turns, 1, 1); at((i + 1) / turns, 1, 1);
    }
    return new Float32Array(out);
  })();
  const CLOUD_TRIS = cloudVerts.length / 9;
  const cloudSurfBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, cloudSurfBuf);
  gl.bufferData(gl.ARRAY_BUFFER, cloudVerts, gl.STATIC_DRAW);
  const cloudBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, cloudBuf);
  gl.bufferData(gl.ARRAY_BUFFER, MAX_CLOUDS * CLOUD_FLOATS * 4, gl.DYNAMIC_DRAW);
  const cloudData = new Float32Array(MAX_CLOUDS * CLOUD_FLOATS);
  const cloudVao = gl.createVertexArray();

  /**
   * @param {{pos: Float32Array, nrm: Float32Array, tint: Float32Array}} m
   * @returns {{vao: WebGLVertexArrayObject|null, count: number}}
   */
  function makeMeshMesh(m) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const pb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pb);
    gl.bufferData(gl.ARRAY_BUFFER, m.pos, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    const nb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, nb);
    gl.bufferData(gl.ARRAY_BUFFER, m.nrm, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    const tb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, tb);
    gl.bufferData(gl.ARRAY_BUFFER, m.tint, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    return { vao, count: m.pos.length / 3 };
  }
  const ship = makeMeshMesh(gliderMesh());
  // A pencil, not a pillar. A 300 m cylinder 950 m tall is a slab the size of a village when you
  // come into it, and a grey smear against the horizon when you do not; 140 m across and 620 m
  // up stays a line, which is all a turnpoint marker has ever needed to be.
  const marker = makeMeshMesh(markerMesh(45, 520));
  const bird = program(gl, VS_BIRD, FS_BIRD, ['uVP', 'uCam', 'uFogGround', 'uBlind']);
  const motes = program(gl, VS_TRAIL, FS_TRAIL, ['uVP', 'uCam', 'uFogGround', 'uBlind']);
  // Six triangles and four floats a vertex, and the buffer is sized from the flock it is told to
  // draw the first time round, so the count lives in one place (`Flock`) instead of two. There is
  // one flock per launch, which is why this is allocated once rather than grown.
  /** @type {WebGLBuffer|null} Sized by the first frame that asks for birds, then left alone. */
  let birdBuf = null;
  /** @type {Float32Array|null} */
  let birdData = null;
  // The marking needs no second sizing rule: `TRAIL_VERTS` is the most the trail can ever ask for.
  /** @type {WebGLBuffer|null} */
  let trailBuf = null;
  /** Its own vertex array, so the marking's third attribute does not leak into the next pass. */
  /** @type {WebGLVertexArrayObject|null} */
  let trailVao = null;
  /** The device-pixel ratio the last `resize` settled on; 1 until there has been one. */
  let ratio = 1;
  /** @type {Float32Array|null} */
  let trailData = null;

  const vp = new Float32Array(16);
  const view = new Float32Array(16);
  const proj = new Float32Array(16);
  const model = new Float32Array(16);

  let drawn = { clouds: 0, triangles: 0, birdVerts: 0, trailVerts: 0, ships: 0 };

  /**
   * @param {number} cssW @param {number} cssH the element's box in CSS pixels
   * @param {number} dprCap how many device pixels a CSS pixel may become
   * @returns {{w: number, h: number, dpr: number}}
   */
  function resize(cssW, cssH, dprCap) {
    const dpr = Math.min(window.devicePixelRatio || 1, dprCap);
    // Kept for the passes that think in CSS pixels -- the track marking is one -- because the cap
    // means the ratio is not simply `window.devicePixelRatio` on any display worth the name.
    ratio = dpr;
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return { w, h, dpr };
  }

  /**
   * This frame's clouds, one instance each.
   *
   * The pile is described by four numbers the convection already knows: where its floor is, how
   * wide, how deep, and how much of it is still being fed.  Nothing here invents a shape.  A cloud
   * standing under the inversion with its column still punching gets `tower` and grows upward; one
   * whose source has let go flattens, because its `top` is falling back toward its base, and its
   * churn stops, because a decaying cumulus is not boiling any more.
   */
  /** Each drawn cloud with its distance, far to near. Built every frame, sorted, then filled. */
  /** @type {Array<[number, import('./sky.js').Cloud]>} */
  const order = [];
  /**
   * @param {import('./sky.js').Sky} skyObj @param {number} time @param {Vec3} eye
   * @returns {number} how many clouds were written
   */
  function fillClouds(skyObj, time, eye) {
    order.length = 0;
    for (const c of skyObj.clouds) {
      // A cost cut and nothing more: the longest ray this pile could ever cast -- straight through
      // the middle of its opaque core -- cannot move one level of contrast, so every fragment under
      // it would be thrown away by the alpha test in FS_CLOUD anyway.  One medium, one law, applied
      // there; this only declines to ask.  (It used to be the fix, back when this pass wrote depth
      // and a faint shell was faint in colour and completely opaque in depth, drawing a smooth
      // ellipse of sky over the fields behind it.)
      const core = Math.sqrt(solid(c.opacity));
      if ((2 * core * c.r * BLIND_ENVELOPE) / CLOUD_VIS < 0.004) continue;
      const d = Math.hypot(c.x - eye[0], c.z - eye[2]);
      if (d > CLOUD_RANGE) continue;
      order.push([d, c]);
    }
    order.sort((a, b) => a[0] - b[0]);
    if (order.length > MAX_CLOUDS) order.length = MAX_CLOUDS;
    let k = 0;
    for (const [, c] of order) {
      const o = k * CLOUD_FLOATS;
      cloudData[o] = c.x;
      cloudData[o + 1] = c.base;
      cloudData[o + 2] = c.z;
      cloudData[o + 3] = c.r;
      cloudData[o + 4] = Math.max(c.top - c.base, 90);
      cloudData[o + 5] = clamp(c.feed * c.strength, 0, 1);
      cloudData[o + 6] = c.opacity;
      // Radians of churn per second of the day's own clock rather than of wall time: a screenshot
      // has to be a picture of a state, and the surface of a feeding cumulus is part of it.
      cloudData[o + 7] = c.feed > 0 ? time * 0.05 : 0;
      cloudData[o + 8] = (c.seed % 997) / 997 * 6.283;
      cloudData[o + 9] = (c.seed % 89) / 89;
      k += 1;
    }
    return k;
  }

  /** @param {Frame} v @returns {{clouds: number, triangles: number, birdVerts: number}} */
  function draw(v) {
    // How blind the eye is, decided by the model (Sky.blindness) rather than guessed here, and
    // carried to every pass: a weight that reached the sky but not the ground would leave a
    // horizon standing inside a cloud, which is the one thing being taken away.
    if (!Number.isFinite(v.blind)) {
      throw new TypeError(`draw() needs a blind weight, got ${String(v.blind)}`);
    }
    const blind = clamp(v.blind, 0, 1);
    const w = canvas.width;
    const h = canvas.height;
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    drawn.clouds = 0;
    drawn.triangles = 0;
    drawn.ships = 0;

    const eye = v.cam.eye;
    const aspect = w / h;
    const fovy = v.cam.fovy;
    perspective(proj, fovy, aspect, NEAR, 90000);
    lookAt(view, eye, v.cam.center, v.cam.up);
    multiply(vp, proj, view);

    // Camera basis, for the sky's rays and the cloud billboards.
    let fx = v.cam.center[0] - eye[0];
    let fy = v.cam.center[1] - eye[1];
    let fz = v.cam.center[2] - eye[2];
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;
    let rx = v.cam.up[1] * fz - v.cam.up[2] * fy;
    let ry = v.cam.up[2] * fx - v.cam.up[0] * fz;
    let rz = v.cam.up[0] * fy - v.cam.up[1] * fx;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl; ry /= rl; rz /= rl;
    const ux = fy * rz - fz * ry;
    const uy = fz * rx - fx * rz;
    const uz = fx * ry - fy * rx;
    const tanY = Math.tan(fovy / 2);
    const tanX = tanY * aspect;

    // --- sky
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.useProgram(sky.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.uniform3f(sky.u.uRight, rx, ry, rz);
    gl.uniform3f(sky.u.uUp, ux, uy, uz);
    gl.uniform3f(sky.u.uFwd, fx, fy, fz);
    gl.uniform1f(sky.u.uTanX, tanX);
    gl.uniform1f(sky.u.uTanY, tanY);
    gl.uniform3fv(sky.u.uSun, v.sun);
    gl.uniform3fv(sky.u.uZenith, SKY_ZENITH);
    gl.uniform3fv(sky.u.uHorizon, SKY_HORIZON);
    gl.uniform3f(sky.u.uWind, v.wind.x, v.wind.z, Math.hypot(v.wind.x, v.wind.z));
    gl.uniform1f(sky.u.uTime, v.time);
    gl.uniform1f(sky.u.uBlind, blind);
    gl.uniform3f(sky.u.uEye, eye[0], eye[1], eye[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // --- terrain
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(terrain.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, heightTex);
    gl.uniform1i(terrain.u.uHeight, 0);
    gl.uniform1f(terrain.u.uTexel, 1 / MAP_SAMPLES);
    gl.uniformMatrix4fv(terrain.u.uVP, false, vp);
    gl.uniform3fv(terrain.u.uCam, eye);
    gl.uniform3fv(terrain.u.uSun, v.sun);
    gl.uniform3fv(terrain.u.uHorizon, SKY_HORIZON);
    gl.uniform3fv(terrain.u.uZenith, SKY_ZENITH);
    const shadowData = new Float32Array(48);
    const shadows = cloudShadows(v.sky.clouds, v.sun, eye, shadowData);
    gl.uniform4fv(terrain.u.uShadow, shadowData);
    gl.uniform1i(terrain.u.uShadowCount, shadows);
    gl.uniform1f(terrain.u.uBlind, blind);
    gl.uniform1f(terrain.u.uReach, GROUND_REACH);
    gl.uniform2f(terrain.u.uField, FIELD.x, FIELD.z);
    gl.uniform1f(terrain.u.uFieldDir, FIELD.runwayBearing);
    const mark = v.markers !== undefined && v.markers.length > 0 ? v.markers[0] : null;
    gl.uniform3f(terrain.u.uMark, mark === null ? 0 : mark.x, mark === null ? 0 : mark.z,
      mark === null ? 0 : 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, cellBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    // One snapped centre for every ring, at the finest lattice. Snapping each ring to its own
    // cell -- which is what a clipmap does, and what this did -- puts the centre of the coarse
    // square up to half a coarse cell plus half a fine cell away from the centre of the fine one,
    // so the hole cut in the coarse ring and the outer edge of the fine ring are not the same
    // square. Between them is a strip of nothing, up to one and a half fine cells wide, tracing the
    // boundary at 1.6 km, 3.2 km and 6.4 km: two pale straight bands across every landscape this
    // project ever drew, with the sky showing through the ground. Every cell here is a multiple of
    // the finest, so one shared snap keeps all six lattices aligned and all six holes coincident.
    const snap = RINGS[0].cell;
    const sx = Math.round(eye[0] / snap) * snap;
    const sz = Math.round(eye[2] / snap) * snap;
    for (let i = RINGS.length - 1; i >= 0; i -= 1) {
      const ring = RINGS[i];
      const half = (GRID / 2) * ring.cell;
      const ox = sx - half;
      const oz = sz - half;
      gl.uniform2f(terrain.u.uOrigin, ox, oz);
      gl.uniform1f(terrain.u.uCell, ring.cell);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, i === 0 ? fullIbo : annulusIbo[i - 1]);
      const count = i === 0 ? fullIndices.length : annulusCount[i - 1];
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
      drawn.triangles += count / 3;
    }

    // --- turnpoints and the goal: columns you can line up with the horizon
    if (v.markers !== undefined && v.markers.length > 0) {
      gl.useProgram(mesh.p);
      gl.uniformMatrix4fv(mesh.u.uVP, false, vp);
      gl.uniform3fv(mesh.u.uSun, v.sun);
      gl.uniform3f(mesh.u.uFogGround, SKY_HORIZON[0], SKY_HORIZON[1], SKY_HORIZON[2]);
      gl.uniform1f(mesh.u.uAlpha, 0.18);
      gl.uniform1f(mesh.u.uBlind, blind);
      gl.uniform1f(mesh.u.uFadeH, 520);
      gl.uniform1f(mesh.u.uUnlit, 1);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      for (const m of v.markers) {
        const d = Math.hypot(m.x - eye[0], m.y - eye[1], m.z - eye[2]);
        const fog = clamp(1 - Math.exp(-Math.pow(d / 9500, 1.7)), 0, 1);
        if (fog > 0.985) continue;
        gl.uniform1f(mesh.u.uFog, fog);
        model[0] = 1; model[1] = 0; model[2] = 0; model[3] = 0;
        model[4] = 0; model[5] = 1; model[6] = 0; model[7] = 0;
        model[8] = 0; model[9] = 0; model[10] = 1; model[11] = 0;
        model[12] = m.x; model[13] = m.y; model[14] = m.z; model[15] = 1;
        gl.uniformMatrix4fv(mesh.u.uModel, false, model);
        gl.uniform3fv(mesh.u.uTints, new Float32Array([1.0, 0.55, 0.16, 0, 0, 0]));
        gl.bindVertexArray(marker.vao);
        gl.drawArrays(gl.TRIANGLES, 0, marker.count);
      }
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }


    // --- the air already flown: the variometer's memory, painted where that air has got to.
    // It goes here, after the ground and before the clouds, because it is a marking
    // on the world rather than in the HUD: a cloud must be able to hide it, and the ground must
    // hide the part of it that has sunk below the fields.
    if (v.trail !== null && v.trail !== undefined) {
      if (trailData === null) {
        trailData = new Float32Array(TRAIL_VERTS);
        trailBuf = gl.createBuffer();
        // The pointers are static -- the buffer never changes shape, only its contents -- so they
        // live in a vertex array built once instead of being repeated every frame.
        trailVao = gl.createVertexArray();
        gl.bindVertexArray(trailVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, trailBuf);
        gl.bufferData(gl.ARRAY_BUFFER, trailData.byteLength, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, TRAIL_FLOATS * 4, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, TRAIL_FLOATS * 4, 12);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 2, gl.FLOAT, false, TRAIL_FLOATS * 4, 7 * 4);
        gl.bindVertexArray(null);
      }
      // The drift is the day's own wind profile read at each mote's height, which is what makes the
      // memory lean the way the thermals do. An arrow rather than `v.sky.wind`: a detached method is
      // a call that only happens to work.
      const nv = v.trail.fill(trailData, eye, (h / 2) / tanY, v.time, trailPx(Math.min(w, h), ratio),
        (alt) => v.sky.wind(alt));
      drawn.trailVerts = nv;
      if (nv > 0) {
        gl.useProgram(motes.p);
        gl.uniformMatrix4fv(motes.u.uVP, false, vp);
        gl.uniform3f(motes.u.uCam, eye[0], eye[1], eye[2]);
        gl.uniform3f(motes.u.uFogGround, SKY_HORIZON[0], SKY_HORIZON[1], SKY_HORIZON[2]);
        gl.uniform1f(motes.u.uBlind, blind);
        gl.bindVertexArray(trailVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, trailBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, trailData.subarray(0, nv * TRAIL_FLOATS));
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        // Depth-tested, so the fields hide the motes behind them, and depth-mask-off, so a marking
        // never occludes the sky it is drawn on.
        gl.depthMask(false);
        gl.drawArrays(gl.TRIANGLES, 0, nv);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.bindVertexArray(null);
      }
    }

    // --- the cumulus: translucent, sorted, and drawn after everything it can veil.  This used to be
    // the one solid pass in the scene -- "no sorting and no blending is the point" -- and a solid
    // shell can only ever express a cloud by deciding, per pixel, that nothing exists behind it.
    // That is the phantom: a pile with 0.07 of its water and 1.9 km of chord across it hid 71 per
    // cent of the sky behind it while the instruments called that air clear.  Blending says what is
    // actually true -- some of this pixel is cloud, some of it is whatever the world put there.
    // The glider is still drawn after this: it is the one object the player has to keep, and the
    // instrument already fades it at 40 m by the same 90 m law.
    const n = fillClouds(v.sky, v.time, eye);
    if (n > 0) {
      gl.useProgram(cloud.p);
      gl.uniformMatrix4fv(cloud.u.uVP, false, vp);
      gl.uniform3f(cloud.u.uCam, eye[0], eye[1], eye[2]);
      // Less air than the ground gets: a cumulus is a kilometre above the haze layer and it is
      // sunlit from the side, so it keeps its shape at twenty kilometres when the fields below it
      // have gone pale.  Fogging the clouds like the ground -- which is what the first version of
      // this line did -- turned the whole skyline into specks and the sky back into a gradient.
      gl.uniform1f(cloud.u.uFogFar, 34000);
      gl.uniform3fv(cloud.u.uSun, v.sun);
      // Above one, because a cumulus in the sun is the brightest thing in the sky and the eye is
      // adapted to the haze below it; clipping to white on a turret top is the correct outcome and
      // the first version of this line kept it off by staying under one, which is how every cloud
      // in the sky came out the colour of concrete.
      gl.uniform3f(cloud.u.uSunTint, 1.22, 1.18, 1.08);
      gl.uniform3f(cloud.u.uShade, 0.375, 0.44, 0.55);
      gl.uniform3fv(cloud.u.uZenith, SKY_ZENITH);
      gl.uniform3fv(cloud.u.uHorizon, SKY_HORIZON);
      gl.uniform1f(cloud.u.uBlind, blind);
      gl.bindVertexArray(cloudVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, cloudBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, cloudData.subarray(0, n * CLOUD_FLOATS));
      const stride = CLOUD_FLOATS * 4;
      for (const [loc, size, off] of [[1, 4, 0], [2, 4, 16], [3, 2, 32]]) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off);
        gl.vertexAttribDivisor(loc, 1);
      }
      // The pile's own vertices are input 0 and the instance streams start at 1, which is what the
      // vertex shader's layout statements say and the reason they are stated there.
      gl.bindBuffer(gl.ARRAY_BUFFER, cloudSurfBuf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(0, 0);
      // Blended, and -- against the usual advice -- still WRITING depth.
      //
      // A transparent pass is told not to write depth so that two transparent things can both be
      // seen.  This one has no such pair: the chord a ray crosses already accounts for every wall of
      // this pile behind the first one, so a second wall over the same pixel is the same cloud paid
      // for twice.  Turning the writes off (as the first version of this blend did) left the pass
      // with no rule at all for which wall a pixel belongs to, and the rule it fell back on was
      // submission order -- which for this mesh is ring 0 upward, nothing to do with the eye.  Measured
      // on the 40 s frame: the shaded belly of the big pile at 320x370 went from L 58 to L 126, and the
      // alpha probe says the fragment there is at full alpha, so the pixel was not veiled, it was
      // repainted -- a farther flank ring, submitted later, over the surface the eye actually sees.
      // With the writes on, the nearest wall wins, and blending still gives the ground back wherever
      // alpha falls short, because that is what the colour buffer held before this pass.
      gl.enable(gl.BLEND);
      //
      // The outward normal means the wall facing the eye is the front one, so two draws of the same
      // instances cover the scene in the order the medium wants: culling the front face first paints
      // the far side of every pile, then culling the back face paints the near side over it.  That
      // inside-one-shell order, plus the instance order fillClouds already sorts far-to-near, is
      // what makes the compositing come out the same however the mesh happens to be indexed.
      //
      // The far pass is the one an eye OUTSIDE never sees -- the shader weights it by vInside,
      // because the chord it would carry is the segment the near wall has already spent.  It exists
      // for the one case with no near wall at all: a cockpit inside a cumulus, where the shell
      // around the pilot is all back faces.  So the model's own answer -- is the eye in any cloud
      // at all -- decides whether to submit it, and a frame under open sky costs what it cost before.
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.enable(gl.CULL_FACE);
      if (blind > 0) {
        gl.uniform1f(cloud.u.uFar, 1);
        gl.cullFace(gl.FRONT);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, cloudVerts.length / 3, n);
        drawn.triangles += n * CLOUD_TRIS;
      }
      gl.uniform1f(cloud.u.uFar, 0);
      gl.cullFace(gl.BACK);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, cloudVerts.length / 3, n);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      for (const loc of [1, 2, 3]) gl.vertexAttribDivisor(loc, 0);
      drawn.clouds = n;
      drawn.triangles += n * CLOUD_TRIS;
    }
    gl.bindVertexArray(null);

    // --- the flock: where the lift is, with nothing asked of the HUD.
    //
    // After the cumulus and next to the gliders, which is where a solid object belongs: this pass
    // writes depth, and drawn before the piles it punched its marks through them -- a flock standing
    // in front of a cloud was right, and one standing behind it was drawn anyway. The gliders were
    // moved behind the cloud pass for that reason months ago and the flock was left where it was,
    // which is how a bird at 3 m of ink (see `Flock.fill`) came to be able to hide a cumulus: an
    // almost-invisible mark that still occludes is a wrong-coloured pixel, not a faint animal.
    if (v.flock !== null && v.flock !== undefined) {
      if (birdData === null) {
        birdData = new Float32Array(v.flock.floats);
        birdBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, birdBuf);
        gl.bufferData(gl.ARRAY_BUFFER, birdData.byteLength, gl.DYNAMIC_DRAW);
      }
      const nv = v.flock.fill(birdData, eye, (h / 2) / tanY, h * BIRD_FLOOR);
      if (nv > 0) {
        gl.useProgram(bird.p);
        gl.uniformMatrix4fv(bird.u.uVP, false, vp);
        gl.uniform3f(bird.u.uCam, eye[0], eye[1], eye[2]);
        gl.uniform3f(bird.u.uFogGround, SKY_HORIZON[0], SKY_HORIZON[1], SKY_HORIZON[2]);
        // The flock is at a kilometre, not inside a cumulus with the eye, so it pales rather than
        // vanishing -- and it has to keep some contrast, because the birds are the thing a pilot in
        // a cloud is flying *toward*.
        gl.uniform1f(bird.u.uBlind, clamp(blind * Math.exp(-300 / CLOUD_VIS), 0, 1));
        gl.bindBuffer(gl.ARRAY_BUFFER, birdBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, birdData.subarray(0, nv * BIRD_FLOATS));
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, BIRD_FLOATS * 4, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 1, gl.FLOAT, false, BIRD_FLOATS * 4, 12);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 1, gl.FLOAT, false, BIRD_FLOATS * 4, 16);
        // The ink arrives as alpha. Depth still writes: a bird is an animal with a place in the order,
        // and the frame has just been painted by the piles it may be standing in front of.
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLES, 0, nv);
        gl.disable(gl.BLEND);
        drawn.birdVerts = nv;
      } else {
        drawn.birdVerts = 0;
      }
    }

    // --- the gliders: yours, and the one flying the same course against you.
    //
    // One mesh and one program, drawn twice. That is the whole of the opponent's visual design --
    // the same 15 m of wing, the same shading, the same fog, a different paint -- and it is drawn
    // after the cloud pass, which writes depth, so a glider behind a cumulus is behind it. The
    // livery is the only information: at 4 km a sailplane is a dozen pixels either way, and the
    // one thing the frame has to answer without a panel is "is that mine".
    /**
     * Yours: a white sailplane, dark canopy, red and green wingtips, pale belly.
     *
     * The belly is a paint decision rather than a shade of the same white. Half the turns this game
     * is played in put the chase eye -- which hangs left, on the sun side -- in front of the
     * underside instead of the deck, and at 0.36 the old slate could only ever arrive as its
     * ambient: the aircraft went into silhouette on a bright field in the turns, which is where a
     * cross-country is spent. Real sailplanes are painted pale underneath for the same reason a
     * tow pilot has to see one, and this one still stands off the deck (0.82 against 0.93), so the
     * two surfaces stay two surfaces when the wing comes edge-on.
     */
    const SHIP_LIVERY = new Float32Array([
      0.93, 0.93, 0.95, 0.16, 0.17, 0.2, 0.78, 0.30, 0.16,
      0.82, 0.81, 0.74, 0.62, 0.62, 0.66, 0.16, 0.58, 0.34,
    ]);
    /** The other one: red hull, a pale port tip, the same green starboard tip. Chosen against
     *  the sky it is seen in rather than
     *  against the palette -- a white glider at 3 km is the colour of the horizon haze, and a red
     *  one at 3 km is a mark on it. */
    const RIVAL_LIVERY = new Float32Array([
      0.66, 0.19, 0.15, 0.16, 0.17, 0.2, 0.90, 0.88, 0.82,
      0.42, 0.13, 0.11, 0.55, 0.17, 0.14, 0.16, 0.58, 0.34,
    ]);
    /**
     * @param {{x: number, y: number, z: number, heading: number, gamma: number, bank: number}} g
     *   an aircraft, either of them @param {Float32Array} livery which paint it is wearing
     * @returns {void}
     */
    const drawShip = (g, livery) => {
      const cg = Math.cos(g.gamma);
      const fwd = [cg * Math.cos(g.heading), Math.sin(g.gamma), cg * Math.sin(g.heading)];
      // The mesh is stated as +x forward, +y up, +z right wing, and these three columns are that
      // frame in the world. Right is forward x world-up, which puts +z over the right wing; up then
      // comes out of right x forward. Getting either of those the other way round does not mirror
      // the aircraft -- the determinant stays +1 -- it turns it through 180 degrees about its own
      // axis, which is how a sailplane spent its whole life flying along with its canopy under the
      // belly and its fin pointing at the ground. Only ever seen from directly astern, it looked
      // like a line and nothing was wrong.
      let rr = [-fwd[2], 0, fwd[0]];
      const rn = Math.hypot(rr[0], rr[1], rr[2]) || 1;
      rr = [rr[0] / rn, rr[1] / rn, rr[2] / rn];
      const cb = Math.cos(g.bank);
      const sb = Math.sin(g.bank);
      const up0 = [rr[1] * fwd[2] - rr[2] * fwd[1], rr[2] * fwd[0] - rr[0] * fwd[2],
        rr[0] * fwd[1] - rr[1] * fwd[0]];
      // Roll the wing about the flight path: right wing down is positive bank.
      const r2 = [rr[0] * cb - up0[0] * sb, rr[1] * cb - up0[1] * sb, rr[2] * cb - up0[2] * sb];
      const u2 = [r2[1] * fwd[2] - r2[2] * fwd[1], r2[2] * fwd[0] - r2[0] * fwd[2], r2[0] * fwd[1] - r2[1] * fwd[0]];
      model[0] = fwd[0]; model[1] = fwd[1]; model[2] = fwd[2]; model[3] = 0;
      model[4] = u2[0]; model[5] = u2[1]; model[6] = u2[2]; model[7] = 0;
      model[8] = r2[0]; model[9] = r2[1]; model[10] = r2[2]; model[11] = 0;
      model[12] = g.x; model[13] = g.y; model[14] = g.z; model[15] = 1;
      gl.useProgram(mesh.p);
      gl.uniformMatrix4fv(mesh.u.uVP, false, vp);
      gl.uniformMatrix4fv(mesh.u.uModel, false, model);
      gl.uniform3fv(mesh.u.uSun, v.sun);
      gl.uniform3f(mesh.u.uFogGround, SKY_HORIZON[0], SKY_HORIZON[1], SKY_HORIZON[2]);
      const dship = Math.hypot(g.x - eye[0], g.y - eye[1], g.z - eye[2]);
      gl.uniform1f(mesh.u.uFog, clamp(1 - Math.exp(-Math.pow(dship / 9500, 1.7)), 0, 1));
      // The glider is 40 m away rather than at infinity, and 40 m is not nothing when the visibility
      // is 90 m: contrast falls as exp(-range / CLOUD_VIS), so the wing you are flying stays readable
      // a moment after the horizon has gone. That order -- sky first, then the wing -- is what
      // training says a cloud entry feels like.
      gl.uniform1f(mesh.u.uBlind, blind * Math.exp(-dship / CLOUD_VIS));
      gl.uniform1f(mesh.u.uFadeH, 1e5);
      gl.uniform1f(mesh.u.uUnlit, 0);
      gl.uniform1f(mesh.u.uAlpha, 1);
      gl.uniform3fv(mesh.u.uTints, livery);
      gl.bindVertexArray(ship.vao);
      gl.drawArrays(gl.TRIANGLES, 0, ship.count);
      gl.bindVertexArray(null);
      drawn.ships += 1;
    };
    drawShip(v.glider, SHIP_LIVERY);
    if (v.rival !== null) drawShip(v.rival, RIVAL_LIVERY);

    // Sample while the drawing buffer is still ours: a frame that is the wrong picture and a
    // frame that was never painted are different bugs, and a screenshot with DOM on top of it
    // cannot tell them apart.
    return drawn;
  }

  return {
    gl, resize, draw, info: () => drawn,
    /**
     * Where a point in the world landed on the last frame: normalised device coordinates and the
     * perspective divide's `w`, which is the distance the projection was done at. A screenshot of
     * a subject that is off the edge is a wasted picture, and this is how a test finds out before
     * anybody looks at it.
     */
    /**
     * Clip-space position of a world point, as the framing test reads it: `x` and `y` divided
     * by `w` are the normalised device coordinates, and a point is on screen when `w` is
     * positive and both ratios are inside 1.
     * @param {number} x @param {number} y @param {number} z
     * @returns {{x: number, y: number, w: number}}
     */
    project: (x, y, z) => {
      const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
      return {
        x: (vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / cw,
        y: (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / cw,
        w: cw,
      };
    },
  };
}

