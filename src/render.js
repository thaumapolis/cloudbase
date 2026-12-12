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
import { MAP_SIZE, MAP_SAMPLES, FIELD, riverZ } from './terrain.js';
import { perspective, lookAt, multiply } from './mats.js';
import { clamp } from './util.js';

/**
 * Unit vector toward the sun: south-west, about 34 degrees up.
 *
 * High enough that a cloud's shadow lands a mile or two from the cloud rather than five, so a dark
 * patch still reads as belonging to the cloud above it, and still low enough to rake the fields and
 * give the relief something to say.
 *
 * A shadow is not a cue for the lift, whatever soaring folklore says, and this file should not
 * imply otherwise: a shadow is cast away from the sun while a column is leaning with the wind, and
 * those are two different directions. A dark patch on the ground marks the cloud. The lift is where
 * the column meets the ground, which is upwind of the cloud -- see the README.
 */
export const SUN = (() => {
  const v = [-0.66, 0.559, 0.50];
  const n = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / n, v[1] / n, v[2] / n];
})();

/** Sky colours at the three places they matter. The terrain fogs into the second one. */
const SKY_ZENITH = [0.09, 0.26, 0.47];
const SKY_HORIZON = [0.74, 0.78, 0.82];
// The ground the sky shows below its own horizon line has to be the colour the terrain has
// already become at the far edge of the clipmap, or the world ends in a visible line.
const SKY_GROUND = [0.70, 0.745, 0.80];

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
uniform vec3 uGround;
out vec4 frag;
float grain(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}
void main() {
  vec3 d = normalize(vDir);
  float t = clamp(d.y, 0.0, 1.0);
  vec3 col = mix(uHorizon, uZenith, pow(t, 0.42));
  // The sky is not zonal.  Forward scatter lays a bright warm wedge along the horizon in the
  // sun's azimuth and leaves the far side a pale cold blue-grey, and on flat country with no
  // cumulus that wedge is how you know which way you are going.
  vec2 sd = normalize(vec2(uSun.x, uSun.z) + vec2(1e-5));
  float az = max(dot(normalize(vec2(d.x, d.z) + vec2(1e-5)), sd), 0.0);
  float low = 1.0 - pow(t, 0.55);
  col = mix(col, uHorizon * vec3(1.34, 1.11, 0.86), pow(az, 1.7) * low * 0.85);
  float s = max(dot(d, uSun), 0.0);
  // The disc, the inner glare, and the wide warm wash that makes a west-facing sky feel late.
  col += vec3(1.0, 0.86, 0.66) * (pow(s, 2200.0) * 6.0 + pow(s, 30.0) * 0.34 + pow(s, 4.0) * 0.13);
  if (d.y < 0.0) col = mix(uHorizon, uGround, clamp(-d.y * 7.0, 0.0, 1.0));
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
uniform vec3 uFogGround;
uniform vec2 uField;        // the airfield
uniform float uFieldDir;    // runway bearing
uniform vec4 uShadow[12];   // x, z, radius, strength -- the ground each cloud is darkening
uniform int uShadowCount;
uniform vec3 uMark;         // x, z, 1.0 when a turnpoint is on the ground below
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
// The tones of lowland England from a kilometre up: lea, stubble, bare, arable green, pasture,
// and the two browns of a field being got ready.  They sit close together on purpose.  A real
// landscape is a family of similar greens, and the wide-contrast palette is what makes a
// generated one look like a quilt.
vec3 crop(float h) {
  if (h < 0.16) return vec3(0.335, 0.395, 0.200);
  if (h < 0.31) return vec3(0.445, 0.485, 0.255);
  if (h < 0.45) return vec3(0.600, 0.555, 0.330);
  if (h < 0.57) return vec3(0.265, 0.370, 0.190);
  if (h < 0.70) return vec3(0.520, 0.470, 0.350);
  if (h < 0.84) return vec3(0.400, 0.455, 0.240);
  return vec3(0.555, 0.520, 0.390);
}
// How much of this point is hedge: three to nine metres of dark green along a field boundary,
// and nothing at all where the boundary was pulled down to make one big field.  The removal
// belongs to the line rather than to whoever asks about it, so a hedge that is not there cannot
// cast a shadow either.
float hedgeCoverage(vec2 q, float fscale) {
  vec2 cell = floor(q / fscale);
  vec2 f = fract(q / fscale);
  float edge = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y));
  float halfw = mix(0.012, 0.032, hash(cell + 3.1));
  return (1.0 - smoothstep(halfw * 0.6, halfw * 1.7 + fwidth(edge), edge))
       * step(0.17, hash(cell.yx + 7.3));
}

void main() {
  vec2 P = vWorld.xz;
  float slope = 1.0 - vNormal.y;

  // Metres of ground behind one pixel, here.  Everything below is decided by that rather than by
  // distance, because being legible is a property of the image and not of the map: the same
  // hedgerow is crisp at two kilometres in level flight and gone at two hundred in a steep turn.
  float px = max(fwidth(P.x), fwidth(P.y));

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
  // How big a field is belongs to the parish, not to the map. Medieval strips of a hundred and
  // eighty metres and post-war consolidation of three hundred and thirty sit side by side in the
  // same view, and one number for the whole landscape is a second reason it tiles.
  float fscale = mix(170.0, 330.0, hash(parishCell + 12.9));
  vec2 cell = floor(R / fscale);
  // Where inside its own boundary a field is, in units of that field: the edge distance is what
  // the hedgerow, the headland and the shadow are all measured from.
  vec2 f = fract(R / fscale);
  float edge = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y));
  vec3 col = crop(hash(cell));
  // Every field in the parish is a bit the same colour, which is what a landscape of ten
  // thousand small decisions by ten thousand tenants actually looks like.
  col = mix(col, crop(hash(floor(R / 1900.0))), 0.62);
  col = mix(col, vec3(0.255, 0.315, 0.200), step(0.78, parish) * 0.6);
  col = mix(col, vec3(0.500, 0.465, 0.355), step(parish, 0.10) * 0.5);
  // Soil, dryness and the wet corner at the bottom of each field, on a scale of eighty metres, and
  // a hundred and sixty metres of it on top: a field is never one colour, and it is the flat square
  // that reads as a quilt -- muting the palette between neighbours cannot fix a shape with nothing
  // inside it.
  col *= 0.92 + 0.16 * vnoise(P * 0.0125);
  col *= 0.94 + 0.13 * vnoise(P * 0.0042 + 11.7);
  // What is growing is not uniform across a field. A crop goes in in loads, the mix changes
  // between years, and the corner that drains badly stays a darker green right into autumn. From
  // nine hundred metres this is the difference between a field and a painted square, and a
  // painted square is the one thing a landscape of ten thousand separate decisions never looks
  // like. A quarter of the fields are shown being a different crop from themselves.
  col = mix(col, crop(hash(cell + 5.9)),
    smoothstep(0.46, 0.78, vnoise(f * 2.6 + cell * 1.7)) * 0.5);
  // The headland: the strip at the edge the tractor turns on, cut to stubble and always a shade
  // paler and drier than the middle of the field. It is also what makes a boundary read as two
  // fields meeting rather than as one field with a line drawn on it.
  col = mix(col, crop(hash(cell + 9.4)), (1.0 - smoothstep(0.015, 0.062, edge)) * 0.42);

  // Hedgerows.  A third of them have been pulled down to make one big field, and the rest are
  // between three and nine metres wide -- an enclosure history rather than a tiling, so no two
  // kilometres of it repeat.  Dark green rather than black, because a black lattice at this
  // height is a chessboard.
  float ink = hedgeCoverage(R, fscale);
  // Below about a pixel and a half of ground a hedge is no longer a hedge, it is a grey wash,
  // and letting it alias is what turned the middle distance into a screen door.
  float near = 1.0 - smoothstep(3.0, 9.0, px);
  ink *= near;
  col = mix(col, vec3(0.135, 0.205, 0.125), ink * 0.55);
  // A hedge is four metres up, and the sun is thirty-four degrees above the horizon, so it lays a
  // six metre shadow on the side away from the light. That is what turns a drawn outline into
  // something standing on the ground, and it is deliberately one-sided: the same dark band on both
  // sides would put the chessboard back and say nothing about where the sun is.
  vec2 castWorld = uSun.xz * (4.0 / max(uSun.y, 0.2));
  float castInk = hedgeCoverage(R + vec2(castWorld.x * ca + castWorld.y * sa,
    -castWorld.x * sa + castWorld.y * ca), fscale) * near;
  col *= 1.0 - 0.24 * castInk * (1.0 - ink);

  // The cultivation itself: rows twelve metres apart, running whichever way the driver started,
  // and gone before they can beat against the pixel grid.
  float rdirA = hash(cell + 1.7) * 3.14159;
  vec2 rdir = vec2(cos(rdirA), sin(rdirA));
  col *= 1.0 - 0.05 * (1.0 - smoothstep(1.0, 6.0, px))
             * (0.5 + 0.5 * sin(dot(R, rdir) * 0.5061));

  // Past a few hundred metres of ground per pixel a field is smaller than a pixel.  What reaches
  // the eye is the parish average, not a mosaic of it.
  col = mix(col, crop(hash(floor(R / 1900.0))), smoothstep(60.0, 700.0, px));

  // Woods.  The steep ground kept its trees because nobody could plough it; the flat ground has
  // plantations of its own.  Canopy ink at the near end, so a wood is a texture rather than a
  // sticker, and no straight edges anywhere -- a square of trees is the shape a hash makes.
  float canopy = vnoise(P * 0.0016) * 0.68 + vnoise(P * 0.0075 + 8.2) * 0.32;
  float wood = smoothstep(0.50, 0.66, canopy) * (0.35 + 0.65 * smoothstep(0.055, 0.20, slope));
  col = mix(col, vec3(0.075, 0.145, 0.088) * (0.86 + 0.28 * vnoise(P * 0.035)), wood * 0.9);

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
  vec2 q = P - uField;
  float cfa = cos(-uFieldDir), sfa = sin(-uFieldDir);
  vec2 qr = vec2(q.x * cfa - q.y * sfa, q.x * sfa + q.y * cfa);
  float oval = length(vec2(qr.x * 0.55, qr.y * 1.5) / 380.0);
  col = mix(col, vec3(0.355, 0.475, 0.225), 1.0 - smoothstep(0.82, 0.99, oval));
  float strip = (abs(qr.y) < 11.0 && abs(qr.x) < 330.0) ? 1.0 : 0.0;
  col = mix(col, vec3(0.285, 0.345, 0.195), strip);
  // The aiming circle is a line 190 m out and a dozen metres wide. It used to be written in units
  // of its own radius, which put the white between 500 and 800 m from the field and laid a
  // motorway across the valley floor -- the brightest thing in the picture, twice.
  float ring = abs(length(q) - 190.0);
  col = mix(col, vec3(0.66, 0.65, 0.56),
    (1.0 - smoothstep(7.0, 15.0, ring)) * (1.0 - smoothstep(3.0, 9.0, px)) * 0.8);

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
    vec2 d = (P - uShadow[i].xy) / uShadow[i].z;
    shade += uShadow[i].w * exp(-dot(d, d) * 1.05);
  }
  shade = min(shade, 0.55);
  lit *= 1.0 - shade * 0.55;
  lit = mix(lit, lit * vec3(0.90, 0.95, 1.08), shade * 0.7);

  // A clear English afternoon lets you see forty kilometres, and you navigate by what you can
  // see. Fog that shuts at nine kilometres turns a landscape into a grey table.
  //
  // The haze is the sky in that direction, not one grey constant.  The same forward scatter that
  // brightens the sky above the sun brightens the ground towards it, and if the two disagree the
  // horizon stops being the end of the world and becomes a line drawn across the picture.
  vec3 vd = normalize(vView);
  vec2 sd = normalize(vec2(uSun.x, uSun.z) + vec2(1e-5));
  float az = max(dot(normalize(vec2(vd.x, vd.z) + vec2(1e-5)), sd), 0.0);
  vec3 haze = mix(uFogGround, uFogGround * vec3(1.34, 1.11, 0.86), pow(az, 1.7) * 0.85);
  // Right at the horizon there is enough air in the way for the ground to simply be sky.
  float fg = 1.0 - exp(-pow(vDist / 13000.0, 1.15));
  // ...and the last step to the sky's own colour is taken by distance, because anything gated on
  // *depression angle* instead draws that angle: on flat country the two-degree contour is a long
  // pale curve across the middle of the picture, running parallel to the horizon and impossible to
  // mistake for anything but a shoreline. There is no shoreline. The convergence is left to the
  // air, and the azimuthal warmth survives it because the far colour carries the same wedge.
  vec3 far = mix(haze, uHorizon, clamp(1.0 - exp(-pow(vDist / 17000.0, 1.4)), 0.0, 1.0));
  lit = mix(lit, far, clamp(fg, 0.0, 1.0));
  frag = vec4(lit, 1.0);
}`;

const VS_CLOUD = `#version 300 es
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 iPuff;
layout(location = 2) in float iRadius;
layout(location = 3) in float iLight;
layout(location = 4) in float iAlpha;
layout(location = 5) in vec2 iBaseTop;
uniform mat4 uVP;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uCam;
uniform float uFogFar;
out vec2 vUv;
out float vLight;
out float vAlpha;
out float vSeed;
out float vFog;
out float vUnder;
out float vAlt;
out float vSoft;
void main() {
  vec3 world = iPuff + uRight * (aCorner.x * iRadius) + uUp * (aCorner.y * iRadius);
  vUv = aCorner;
  vLight = iLight;
  vAlpha = iAlpha;
  vSeed = iPuff.x * 0.0013 + iPuff.z * 0.0017;
  // Metres below this cloud's floor: negative inside it, positive in the clear air underneath.
  vUnder = iBaseTop.x - world.y;
  vAlt = clamp((world.y - iBaseTop.x) / max(iBaseTop.y - iBaseTop.x, 60.0), 0.0, 1.0);
  // How soft the base cut is for this puff: a fixed number of metres would be a razor on a
  // 200 m turret and a smear on a 1 km one, and it is the razor that draws a straight line
  // across a soft sprite. A tenth of the puff's own radius keeps the floor flat-looking at
  // every size and never leaves a chord you can measure with a ruler.
  vSoft = clamp(iRadius * 0.10, 22.0, 110.0);
  vFog = 1.0 - exp(-pow(length(world - uCam) / uFogFar, 1.5));
  gl_Position = uVP * vec4(world, 1.0);
}`;

const FS_CLOUD = `#version 300 es
precision highp float;
in vec2 vUv;
in float vLight;
in float vAlpha;
in float vSeed;
in float vFog;
in float vUnder;
in float vAlt;
in float vSoft;
uniform vec3 uSunTint;
uniform vec3 uShade;
uniform vec3 uFogGround;
out vec4 frag;

float h2(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float vn(vec2 p) {
  vec2 i = floor(p);
  vec2 q = fract(p);
  vec2 u = q * q * (3.0 - 2.0 * q);
  return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), u.x),
             mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), u.x), u.y);
}
void main() {
  // The silhouette.  Three sines around the centre stop a puff being a circle; a noise then eats
  // into the outline, harder the higher the puff sits.  That gradient is physical: the top of a
  // cumulus is where the bubble is mixing with the dry air above it and crumbling, and the bottom
  // is not, which is why the underside of a real cloud is the cleanest line in the sky.
  float ang = atan(vUv.y, vUv.x);
  float r = length(vUv);
  r *= 1.0 + 0.10 * sin(ang * 3.0 + vSeed) + 0.07 * sin(ang * 5.0 - vSeed * 1.7)
           + 0.05 * sin(ang * 9.0 + vSeed * 0.3);
  r += (vn(vUv * 3.0 + vSeed) - 0.5) * (0.13 + 0.40 * vAlt);
  float a = 1.0 - smoothstep(0.64, 0.96, r);
  // A cumulus has a floor.  Every cloud in this sky shares one condensation level, so one cut
  // lands every puff at the same altitude and the bases come out flat and level -- the line a
  // pilot steers by, and the one a cotton-wool billboard can never give you.  The ramp is about
  // twenty metres of world height, not of the sprite, so it stays crisp at ten kilometres.
  a *= 1.0 - smoothstep(-vSoft * 0.5, vSoft, vUnder);
  if (a < 0.004) discard;
  float l = clamp(vLight, 0.0, 1.0);
  vec3 col = mix(uShade, uSunTint, pow(l, 0.7));
  // The underside of a cumulus is in its own shadow.  How dark, and how far up the grey reaches,
  // is how you read how thick the cloud is -- which is how you guess how hard the lift under it
  // is going to be.  That is not decoration; it is the instrument.
  col *= mix(0.60, 1.0, smoothstep(0.0, 0.45, vAlt));
  // The sun-side rim is the brightest thing in the sky, and it is what tells you where the sun
  // is when the cloud is between you and it.
  // The sun-side rim. Held to the puffs that are actually in the sun, because every overlapping
  // puff used to add its own patch of glare and a cumulus came out dotted with lit hotspots like
  // a plate of drops.
  col += vec3(0.09, 0.07, 0.035) * pow(max(0.0, 1.0 - r * 1.35), 9.0) * smoothstep(0.72, 1.0, l);
  col = mix(col, uFogGround, clamp(vFog, 0.0, 1.0));
  frag = vec4(col, a);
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
out vec4 frag;
void main() {
  vec3 col = uTints[int(vTint + 0.5)];
  vec3 n = normalize(vNormal);
  float lam = max(dot(n, uSun), 0.0);
  vec3 lit = col * (0.42 + 0.66 * lam * vec3(1.04, 0.98, 0.9));
  lit += vec3(0.06, 0.09, 0.13) * (0.5 + 0.5 * n.y);
  // Sun-shading a sixteen-sided translucent tube gives sixteen vertical bars of alternating
  // brightness, which at two kilometres is a bundle of orange columns rather than a mark. What a
  // beacon is made of is light, so the marker asks to skip the lighting and keep only the fog.
  lit = mix(lit, col, uUnlit);
  lit = mix(lit, uFogGround, clamp(uFog, 0.0, 1.0));
  // A light taper with height -- the crown still has to survive against clean sky at the horizon,
  // where a beacon that faded out before the top is a smudge on the ground line -- and a flare at
  // the foot, because a marker you are steering to has to say where it lands. Seen from low over
  // the ground the column is edge-on and the ring painted under it is three pixels high: the flare
  // is the part of the answer that survives that.
  frag = vec4(lit, min(uAlpha * (1.0 - 0.55 * vUp * vUp) + uAlpha * 1.6 * exp(-vUp * 26.0), 1.0));
}`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(`shader failed to compile: ${gl.getShaderInfoLog(sh)}`);
  }
  return sh;
}

function program(gl, vs, fs, uniforms) {
  const p = gl.createProgram();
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
  const active = new Set();
  const nUniform = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < nUniform; i += 1) {
    active.add(gl.getActiveUniform(p, i).name.replace(/\[0\]$/, ''));
  }
  const wanted = new Set(uniforms);
  const absent = [...wanted].filter((n) => !active.has(n));
  const unsought = [...active].filter((n) => !wanted.has(n));
  if (absent.length > 0 || unsought.length > 0) {
    throw new Error('uniform list does not match the linked program: asked for but not in the '
      + `shader [${absent.join(', ')}]; in the shader but not asked for [${unsought.join(', ')}]`);
  }
  const u = {};
  for (const name of uniforms) u[name] = gl.getUniformLocation(p, name);
  return {
    p,
    u: new Proxy(u, {
      get: (map, name) => (name in map ? map[name] : undefined),
      has: (map, name) => name in map,
    }),
  };
}

/**
 * A 15 m sailplane, in metres: +x forward, +y up, +z right wing.
 *
 * Lofted from cross-sections rather than placed by eye, with each quad's winding chosen so its
 * normal agrees with an outward reference vector. That is the whole reason for the `outward`
 * argument: a hand-built aircraft from a hand-built mesh either has holes in it or a face pointing
 * the wrong way, and on a body this small against the sky a flipped face is a black bite out of the
 * silhouette.
 */
function gliderMesh() {
  const pos = [];
  const nrm = [];
  const tint = [];
  const WHITE = 0;
  const CANOPY = 1;
  const RED = 2;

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
    quad([a.x, a.lo, -a.w], [b.x, b.lo, -a.w], [b.x, b.lo, a.w], [a.x, a.lo, a.w], WHITE, [0, -1, 0]);
    quad([a.x, a.lo, -a.w], [b.x, b.lo, -a.w], [b.x, b.hi, -b.w], [a.x, a.hi, -a.w], WHITE, [0, 0, -1]);
    quad([a.x, a.lo, a.w], [b.x, b.lo, a.w], [b.x, b.hi, a.w], [a.x, a.hi, a.w], WHITE, [0, 0, 1]);
  }

  // Wing stations out the right half-span: leading and trailing edge, half thickness, and the
  // dihedral that lifts the tips. Taper and thickness fall off the way a real root-to-tip does.
  const WING = [
    { z: 0.34, le: -0.62, te: 0.66, t: 0.088, y: 0.30 },
    { z: 2.30, le: -0.54, te: 0.56, t: 0.072, y: 0.37 },
    { z: 4.70, le: -0.44, te: 0.45, t: 0.052, y: 0.45 },
    { z: 6.70, le: -0.33, te: 0.33, t: 0.033, y: 0.52 },
    { z: 7.50, le: -0.20, te: 0.20, t: 0.014, y: 0.55 },
  ];
  for (const side of [-1, 1]) {
    for (let i = 0; i < WING.length - 1; i += 1) {
      const a = WING[i];
      const b = WING[i + 1];
      const az = a.z * side;
      const bz = b.z * side;
      const tint = i === WING.length - 2 ? RED : WHITE;
      quad([a.le, a.y + a.t, az], [a.te, a.y + a.t, az], [b.te, b.y + b.t, bz], [b.le, b.y + b.t, bz],
        tint, [0, 1, 0]);
      quad([a.le, a.y - a.t, az], [a.te, a.y - a.t, az], [b.te, b.y - b.t, bz], [b.le, b.y - b.t, bz],
        WHITE, [0, -1, 0]);
      quad([a.le, a.y - a.t, az], [a.le, a.y + a.t, az], [b.le, b.y + b.t, bz], [b.le, b.y - b.t, bz],
        WHITE, [-1, 0, 0]);
      quad([a.te, a.y - a.t, az], [a.te, a.y + a.t, az], [b.te, b.y + b.t, bz], [b.te, b.y - b.t, bz],
        WHITE, [1, 0, 0]);
    }
    const tip = WING[WING.length - 1];
    quad([tip.le, tip.y - tip.t, tip.z * side], [tip.te, tip.y - tip.t, tip.z * side],
      [tip.te, tip.y + tip.t, tip.z * side], [tip.le, tip.y + tip.t, tip.z * side], RED,
      [0, 0, side]);
  }

  // Tail: a horizontal stabiliser, then the fin and the elevator as one plate.
  const TAIL = [
    { z: 0.18, le: -3.28, te: -2.82, t: 0.030, y: 0.22 },
    { z: 1.15, le: -3.46, te: -3.10, t: 0.022, y: 0.24 },
    { z: 1.92, le: -3.62, te: -3.38, t: 0.012, y: 0.26 },
  ];
  for (const side of [-1, 1]) {
    for (let i = 0; i < TAIL.length - 1; i += 1) {
      const a = TAIL[i];
      const b = TAIL[i + 1];
      const az = a.z * side;
      const bz = b.z * side;
      quad([a.le, a.y + a.t, az], [a.te, a.y + a.t, az], [b.te, b.y + b.t, bz], [b.le, b.y + b.t, bz],
        WHITE, [0, 1, 0]);
      quad([a.le, a.y - a.t, az], [a.te, a.y - a.t, az], [b.te, b.y - b.t, bz], [b.le, b.y - b.t, bz],
        WHITE, [0, -1, 0]);
    }
  }
  for (const side of [-1, 1]) {
    quad([-3.05, 0.24, 0.05 * side], [-3.62, 1.52, 0.05 * side], [-3.86, 1.52, 0.05 * side],
      [-3.42, 0.24, 0.05 * side], WHITE, [0, 0, side]);
    quad([-3.62, 1.52, 0.04 * side], [-4.02, 1.48, 0.04 * side], [-4.02, 1.34, 0.04 * side],
      [-3.72, 1.36, 0.04 * side], RED, [0, 0, side]);
  }
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), tint: new Float32Array(tint) };
}

/** A turnpoint column: four sides and a ground ring's worth of quads, translucent. */
function markerMesh(radius, height) {
  const pos = [];
  const nrm = [];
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

export function createRenderer(canvas, heightmap) {
  const gl = canvas.getContext('webgl2', {
    antialias: true, alpha: false, powerPreference: 'high-performance',
  });
  if (gl === null) throw new Error('WebGL2 is not available in this browser');

  const sky = program(gl, VS_SKY, FS_SKY,
    ['uRight', 'uUp', 'uFwd', 'uTanX', 'uTanY', 'uSun', 'uZenith', 'uHorizon', 'uGround']);
  const terrain = program(gl, VS_TERRAIN, FS_TERRAIN,
    ['uVP', 'uOrigin', 'uCell', 'uHeight', 'uTexel', 'uCam', 'uSun', 'uHorizon', 'uFogGround',
      'uField', 'uFieldDir', 'uShadow', 'uShadowCount', 'uMark']);
  const cloud = program(gl, VS_CLOUD, FS_CLOUD,
    ['uVP', 'uRight', 'uUp', 'uCam', 'uFogFar', 'uSunTint', 'uShade', 'uFogGround']);
  const mesh = program(gl, VS_MESH, FS_MESH,
    ['uVP', 'uModel', 'uFadeH', 'uUnlit', 'uSun', 'uTints', 'uFogGround', 'uFog', 'uAlpha']);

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

  const MAX_PUFFS = 4096;
  const PUFF_FLOATS = 8;
  // Per instance: centre xyz, radius, light, alpha, and the cloud's own floor and ceiling --
  // eight floats, one interleaved buffer.  The floor is what lets the fragment shader cut every
  // puff at the same altitude, which is what a cumulus base actually is.
  const puffBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, puffBuf);
  gl.bufferData(gl.ARRAY_BUFFER, MAX_PUFFS * PUFF_FLOATS * 4, gl.DYNAMIC_DRAW);
  const puffData = new Float32Array(MAX_PUFFS * PUFF_FLOATS);
  const puffVao = gl.createVertexArray();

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

  const vp = new Float32Array(16);
  const view = new Float32Array(16);
  const proj = new Float32Array(16);
  const model = new Float32Array(16);

  let drawn = { puffs: 0, triangles: 0 };

  function resize(cssW, cssH, dprCap) {
    const dpr = Math.min(window.devicePixelRatio || 1, dprCap);
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return { w, h, dpr };
  }

  /**
   * Lay out this frame's puffs from the clouds the convection has built.
   *
   * Two orders matter and they are opposites.  The buffer is a budget, so the clouds nearest the
   * glider claim it first -- a cloud you are flying towards is worth more instances than one on
   * the horizon.  The drawing is alpha blended with depth writes off, so it has to go far to
   * near.  Hence: sort near to far, fill from the front, write out from the back.
   */
  const puffOrder = [];
  function fillPuffs(skyObj, sun, eye) {
    puffOrder.length = 0;
    for (const c of skyObj.clouds) {
      if (c.puffs === null || c.opacity < 0.02) continue;
      puffOrder.push(c);
    }
    puffOrder.sort((a, b) => Math.hypot(a.x - eye[0], a.z - eye[2])
                           - Math.hypot(b.x - eye[0], b.z - eye[2]));
    let budget = MAX_PUFFS;
    let n = 0;
    while (n < puffOrder.length && budget >= puffOrder[n].puffs.length) {
      budget -= puffOrder[n].puffs.length;
      n += 1;
    }
    let k = 0;
    for (let i = n - 1; i >= 0; i -= 1) {
      const c = puffOrder[i];
      const depth = Math.max(c.top - c.base, 120);
      for (const p of c.puffs) {
        const o = k * PUFF_FLOATS;
        const rad = p.r * c.r * (1 - 0.3 * p.h);
        puffData[o] = c.x + p.dx * c.r;
        // The puff centre, with nothing added: the base cut needs to know where the puff really
        // is, and lifting it used to be how the underside got a horizontal shelf sticking out
        // past the cloud's own silhouette.
        puffData[o + 1] = c.base + p.h * depth;
        puffData[o + 2] = c.z + p.dz * c.r;
        puffData[o + 3] = rad;
        // Sunlit on top and on the side the low sun is coming from; the base of a cumulus is
        // dark, and that is most of what makes a cumulus read as a cumulus.
        puffData[o + 4] = clamp(0.05 + 1.05 * p.h - 0.5 * sun[0] * p.dx, 0, 1);
        puffData[o + 5] = c.opacity * p.a;
        puffData[o + 6] = c.base;
        puffData[o + 7] = c.top;
        k += 1;
      }
    }
    return k;
  }

  function draw(v) {
    const w = canvas.width;
    const h = canvas.height;
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    drawn.puffs = 0;
    drawn.triangles = 0;

    const eye = v.cam.eye;
    const aspect = w / h;
    const fovy = v.cam.fovy;
    perspective(proj, fovy, aspect, 12, 90000);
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
    gl.uniform3fv(sky.u.uGround, SKY_GROUND);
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
    gl.uniform3f(terrain.u.uFogGround, SKY_HORIZON[0] * 0.92, SKY_HORIZON[1] * 0.94, SKY_HORIZON[2]);
    const shadowData = new Float32Array(48);
    const shadows = cloudShadows(v.sky.clouds, v.sun, eye, shadowData);
    gl.uniform4fv(terrain.u.uShadow, shadowData);
    gl.uniform1i(terrain.u.uShadowCount, shadows);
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

    // --- clouds, far to near, no depth writes
    const n = fillPuffs(v.sky, v.sun, eye);
    if (n > 0) {
      gl.useProgram(cloud.p);
      gl.uniformMatrix4fv(cloud.u.uVP, false, vp);
      gl.uniform3f(cloud.u.uRight, rx, ry, rz);
      gl.uniform3f(cloud.u.uUp, ux, uy, uz);
      gl.uniform3f(cloud.u.uCam, eye[0], eye[1], eye[2]);
      gl.uniform1f(cloud.u.uFogFar, 26000);
      gl.uniform3f(cloud.u.uSunTint, 1.04, 0.99, 0.93);
      gl.uniform3f(cloud.u.uShade, 0.55, 0.585, 0.63);
      gl.uniform3f(cloud.u.uFogGround, SKY_HORIZON[0], SKY_HORIZON[1], SKY_HORIZON[2]);
      gl.bindVertexArray(puffVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, puffBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, puffData.subarray(0, n * PUFF_FLOATS));
      const stride = PUFF_FLOATS * 4;
      const layout = [[1, 3, 0], [2, 1, 12], [3, 1, 16], [4, 1, 20], [5, 2, 24]];
      for (const [loc, size, off] of layout) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off);
        gl.vertexAttribDivisor(loc, 1);
      }
      // The quad's own corners are input 0 and the per-instance stream starts at 1 -- the
      // locations the cloud vertex shader states, and the reason they are stated.
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(0, 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      drawn.puffs = n;
    }
    gl.bindVertexArray(null);

    // --- the glider
    const g = v.glider;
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
    gl.uniform1f(mesh.u.uFadeH, 1e5);
    gl.uniform1f(mesh.u.uUnlit, 0);
    gl.uniform1f(mesh.u.uAlpha, 1);
    gl.uniform3fv(mesh.u.uTints, new Float32Array([
      0.93, 0.93, 0.95, 0.16, 0.17, 0.2, 0.78, 0.30, 0.16, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]));
    gl.bindVertexArray(ship.vao);
    gl.drawArrays(gl.TRIANGLES, 0, ship.count);
    gl.bindVertexArray(null);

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

