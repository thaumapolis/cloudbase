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

/** Unit vector toward the sun: low, south-west, ten minutes before the thermals switch off. */
export const SUN = (() => {
  const v = [-0.74, 0.335, 0.58];
  const n = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / n, v[1] / n, v[2] / n];
})();

/** Sky colours at the three places they matter. The terrain fogs into the second one. */
const SKY_ZENITH = [0.09, 0.26, 0.47];
const SKY_HORIZON = [0.74, 0.78, 0.82];
const SKY_GROUND = [0.55, 0.56, 0.58];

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
  float s = max(dot(d, uSun), 0.0);
  // The disc, the inner glare, and the wide warm wash that makes a west-facing sky feel late.
  col += vec3(1.0, 0.86, 0.66) * (pow(s, 1400.0) * 5.0 + pow(s, 26.0) * 0.30 + pow(s, 3.0) * 0.11);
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
  // Shading at the mesh's own scale: the coarse far rings read soft, the fine near ring crisp.
  float e = uCell;
  float hl = hAt(xz - vec2(e, 0.0));
  float hr = hAt(xz + vec2(e, 0.0));
  float hd = hAt(xz - vec2(0.0, e));
  float hu = hAt(xz + vec2(0.0, e));
  vNormal = normalize(vec3(hl - hr, 2.0 * e, hd - hu));
  vWorld = vec3(xz.x, y, xz.y);
  vDist = length(vWorld - uCam);
  gl_Position = uVP * vec4(vWorld, 1.0);
}`;

const FS_TERRAIN = `#version 300 es
precision highp float;
in vec3 vWorld;
in vec3 vNormal;
in float vDist;
uniform vec3 uSun;
uniform vec3 uHorizon;
uniform vec3 uFogGround;
uniform vec2 uField;        // the airfield
uniform float uFieldDir;    // runway bearing
out vec4 frag;

float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec3 crop(float h) {
  if (h < 0.16) return vec3(0.40, 0.45, 0.21);
  if (h < 0.31) return vec3(0.54, 0.58, 0.28);
  if (h < 0.45) return vec3(0.74, 0.66, 0.35);
  if (h < 0.57) return vec3(0.30, 0.42, 0.20);
  if (h < 0.70) return vec3(0.63, 0.55, 0.40);
  if (h < 0.84) return vec3(0.47, 0.53, 0.26);
  return vec3(0.68, 0.62, 0.45);
}
void main() {
  vec2 P = vWorld.xz;
  float y = vWorld.y;
  float slope = 1.0 - vNormal.y;

  // The patchwork. Two grids: 420 m fields with hedgerows, and a finer one for the speckle of
  // cultivation. Both are functions of world position, so they never swim as the camera moves.
  vec2 cell = floor(P / 420.0);
  vec3 col = crop(hash(cell));
  vec2 f = fract(P / 420.0);
  float edge = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y));
  col = mix(col, vec3(0.14, 0.22, 0.13), 1.0 - smoothstep(0.0, 0.045, edge));
  col *= 0.97 + 0.06 * hash(floor(P / 26.0));

  // Woods on the steep ground, in blocks so the plantation edges are straight like real ones.
  float wood = step(0.17, slope) * step(0.34, hash(floor(P / 300.0)));
  col = mix(col, vec3(0.11, 0.21, 0.12), wood * 0.9);

  // The river. Same centreline the physics cut its valley with.
  float rz = 8200.0 + 2300.0 * sin(P.x * 0.00028) + 850.0 * sin(P.x * 0.00073 + 1.7);
  float dr = abs(P.y - rz);
  float water = 1.0 - smoothstep(34.0, 62.0, dr);
  vec3 wr = mix(uHorizon * 0.72, vec3(0.10, 0.17, 0.22), 0.55);
  col = mix(col, wr, water);

  // The airfield: a mown oval with a strip and an aiming circle, so the one place that matters
  // can be found from ten kilometres without an instrument.
  vec2 q = P - uField;
  float ca = cos(-uFieldDir), sa = sin(-uFieldDir);
  vec2 qr = vec2(q.x * ca - q.y * sa, q.x * sa + q.y * ca);
  float oval = length(vec2(qr.x * 0.55, qr.y * 1.5) / 430.0);
  float strip = (abs(qr.y) < 15.0 && abs(qr.x) < 420.0) ? 1.0 : 0.0;
  col = mix(col, vec3(0.37, 0.49, 0.23), 1.0 - smoothstep(0.85, 1.0, oval));
  col = mix(col, vec3(0.30, 0.36, 0.20), strip);
  float ring = abs(length(q / 250.0) - 1.0);
  col = mix(col, vec3(0.92, 0.92, 0.90), (1.0 - smoothstep(3.0, 6.0, ring)) * 0.85);

  // Light: a warm low sun, cool sky from above, and the ground's own bounce.
  float lam = max(dot(vNormal, uSun), 0.0);
  vec3 lit = col * (0.34 + 0.62 * lam * vec3(1.06, 0.98, 0.86));
  lit += col * vec3(0.10, 0.14, 0.18) * (0.5 + 0.5 * vNormal.y);

  float fg = 1.0 - exp(-pow(vDist / 9500.0, 1.7));
  lit = mix(lit, uFogGround, clamp(fg, 0.0, 1.0));
  frag = vec4(lit, 1.0);
}`;

const VS_CLOUD = `#version 300 es
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 iPuff;
layout(location = 2) in float iRadius;
layout(location = 3) in float iLight;
layout(location = 4) in float iAlpha;
uniform mat4 uVP;
uniform vec3 uRight;
uniform vec3 uUp;
out vec2 vUv;
out float vLight;
out float vAlpha;
out float vSeed;
void main() {
  vec3 world = iPuff + uRight * (aCorner.x * iRadius) + uUp * (aCorner.y * iRadius);
  vUv = aCorner;
  vLight = iLight;
  vAlpha = iAlpha;
  vSeed = iPuff.x * 0.001 + iPuff.z * 0.0013;
  gl_Position = uVP * vec4(world, 1.0);
}`;

const FS_CLOUD = `#version 300 es
precision highp float;
in vec2 vUv;
in float vLight;
in float vAlpha;
in float vSeed;
uniform vec3 uSunTint;
uniform vec3 uShade;
out vec4 frag;
void main() {
  // A lumpy edge, from two sines -- enough that a puff is not a circle, cheap enough that a
  // hundred of them cost nothing.
  float r = length(vUv);
  r *= 1.0 + 0.11 * sin(vUv.x * 6.0 + vSeed) + 0.09 * sin(vUv.y * 4.5 - vSeed * 1.7);
  float a = smoothstep(1.0, 0.55, r) * vAlpha;
  if (a < 0.004) discard;
  vec3 col = mix(uShade, uSunTint, clamp(vLight, 0.0, 1.0));
  col += vec3(0.35, 0.26, 0.12) * pow(max(0.0, 1.0 - r * 1.6), 6.0) * vLight * vLight;
  frag = vec4(col, a);
}`;

const VS_MESH = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in float aTint;
uniform mat4 uVP;
uniform mat4 uModel;
out vec3 vNormal;
out float vTint;
void main() {
  vNormal = mat3(uModel) * aNormal;
  vTint = aTint;
  gl_Position = uVP * uModel * vec4(aPos, 1.0);
}`;

const FS_MESH = `#version 300 es
precision highp float;
in vec3 vNormal;
in float vTint;
uniform vec3 uSun;
uniform vec3 uTints[6];
uniform vec3 uFogGround;
uniform float uFog;
out vec4 frag;
void main() {
  vec3 col = uTints[int(vTint + 0.5)];
  vec3 n = normalize(vNormal);
  float lam = max(dot(n, uSun), 0.0);
  vec3 lit = col * (0.42 + 0.66 * lam * vec3(1.04, 0.98, 0.9));
  lit += vec3(0.06, 0.09, 0.13) * (0.5 + 0.5 * n.y);
  lit = mix(lit, uFogGround, clamp(uFog, 0.0, 1.0));
  frag = vec4(lit, 1.0);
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
  const u = {};
  for (const name of uniforms) u[name] = gl.getUniformLocation(p, name);
  // A uniform set on a location that does not exist is ignored in silence -- `uniform3f`
  // treats an undefined location as null, and null means "throw this away". That is how a
  // whole scene comes out black with no error anywhere, so ask for a name this program does
  // not have and it says so instead.
  return {
    p,
    u: new Proxy(u, {
      get: (map, name) => (name in map ? map[name] : undefined),
      has: (map, name) => name in map,
    }),
  };
}

/** A sailplane, in metres, +x forward, +y up, +z right wing. Built from the shape, not a file. */
function gliderMesh() {
  const pos = [];
  const nrm = [];
  const tint = [];
  const WHITE = 0;
  const DARK = 1;
  const TOP = 2;
  function quad(a, b, c, d, t) {
    const ux = b[0] - a[0]; const uy = b[1] - a[1]; const uz = b[2] - a[2];
    const vx = d[0] - a[0]; const vy = d[1] - a[1]; const vz = d[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const n = Math.hypot(nx, ny, nz) || 1;
    nx /= n; ny /= n; nz /= n;
    for (const v of [a, b, c, d]) { pos.push(...v); nrm.push(nx, ny, nz); tint.push(t); }
  }
  // Fuselage: a long tapering pod, 6.8 m, with a canopy of a darker tint.
  const body = [
    [-3.4, 0.05, 0], [-2.0, 0.5, 0.36], [0.4, 0.62, 0.5], [2.4, 0.45, 0.4], [3.4, 0.15, 0.16],
  ];
  for (let i = 0; i < body.length - 1; i += 1) {
    const a = body[i];
    const b = body[i + 1];
    quad([a[0], a[1], -a[2]], [b[0], b[1], -b[2]], [b[0], b[1], b[2]], [a[0], a[1], a[2]], i < 2 ? DARK : WHITE);
  }
  // Wings: 7.5 m each side, slight taper, a shade of dihedral, white above and below.
  for (const side of [-1, 1]) {
    quad([1.1, 0.28, 0.35 * side], [1.5, 0.30, 7.5 * side], [0.1, 0.42, 6.9 * side], [-0.5, 0.34, 0.4 * side], TOP);
  }
  // Tailplane and fin.
  quad([-3.0, 0.2, 0.25], [-3.2, 0.2, 2.0], [-3.7, 0.2, 1.8], [-3.6, 0.2, 0.25], WHITE);
  quad([-3.1, 0.25, 0.16], [-3.1, 0.25, -0.16], [-3.9, 1.5, -0.14], [-3.9, 1.5, 0.14], WHITE);
  quad([-3.3, 1.45, 0.14], [-3.3, 1.45, -1.5], [-3.8, 1.5, -1.4], [-3.8, 1.5, 0.14], WHITE);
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
    for (const y of [[0, height], [height, 0]]) {
      pos.push(c0 * radius, y[0], s0 * radius, c1 * radius, y[0], s1 * radius,
        c1 * radius, y[1], s1 * radius, c0 * radius, y[1], s0 * radius);
      for (let k = 0; k < 4; k += 1) { nrm.push(c0, 0, s0); tint.push(0); }
    }
  }
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), tint: new Float32Array(tint) };
}

/** The five rings: cell size and the hole in the middle, in cells. */
export const RINGS = [
  { cell: 50, hole: 0 },
  { cell: 100, hole: 16 },
  { cell: 200, hole: 16 },
  { cell: 400, hole: 16 },
  { cell: 800, hole: 16 },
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
      'uField', 'uFieldDir']);
  const cloud = program(gl, VS_CLOUD, FS_CLOUD,
    ['uVP', 'uRight', 'uUp', 'uSunTint', 'uShade']);
  const mesh = program(gl, VS_MESH, FS_MESH,
    ['uVP', 'uModel', 'uSun', 'uTints', 'uFogGround', 'uFog']);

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
  // Per instance: centre xyz, radius, light, alpha -- six floats, one interleaved buffer.
  const puffBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, puffBuf);
  gl.bufferData(gl.ARRAY_BUFFER, MAX_PUFFS * 6 * 4, gl.DYNAMIC_DRAW);
  const puffData = new Float32Array(MAX_PUFFS * 6);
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
  const marker = makeMeshMesh(markerMesh(320, 1400));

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

  /** Lay out this frame's puffs from the clouds the convection has built. */
  function fillPuffs(skyObj, sun) {
    let k = 0;
    for (const c of skyObj.clouds) {
      if (c.puffs === null || c.opacity < 0.02) continue;
      const depth = Math.max(c.top - c.base, 120);
      for (const p of c.puffs) {
        if (k >= MAX_PUFFS) break;
        const o = k * 6;
        const rad = p.r * c.r * (1 - 0.3 * p.h);
        puffData[o] = c.x + p.dx * c.r;
        puffData[o + 1] = c.base + p.h * depth + rad * 0.35;
        puffData[o + 2] = c.z + p.dz * c.r;
        puffData[o + 3] = rad;
        // Sunlit on top and on the side the low sun is coming from; the base of a cumulus is
        // dark, and that is most of what makes a cumulus read as a cumulus.
        puffData[o + 4] = clamp(0.05 + 1.05 * p.h - 0.5 * sun[0] * p.dx, 0, 1);
        puffData[o + 5] = c.opacity * p.a;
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
    gl.uniform2f(terrain.u.uField, FIELD.x, FIELD.z);
    gl.uniform1f(terrain.u.uFieldDir, FIELD.runwayBearing);

    gl.bindBuffer(gl.ARRAY_BUFFER, cellBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    for (let i = RINGS.length - 1; i >= 0; i -= 1) {
      const ring = RINGS[i];
      const half = (GRID / 2) * ring.cell;
      const ox = Math.round(eye[0] / ring.cell) * ring.cell - half;
      const oz = Math.round(eye[2] / ring.cell) * ring.cell - half;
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
        gl.uniform3fv(mesh.u.uTints, new Float32Array([0.9, 0.45, 0.12, 0, 0, 0]));
        gl.bindVertexArray(marker.vao);
        gl.drawArrays(gl.TRIANGLES, 0, marker.count);
      }
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    // --- clouds, far to near, no depth writes
    const n = fillPuffs(v.sky, v.sun);
    if (n > 0) {
      gl.useProgram(cloud.p);
      gl.uniformMatrix4fv(cloud.u.uVP, false, vp);
      gl.uniform3f(cloud.u.uRight, rx, ry, rz);
      gl.uniform3f(cloud.u.uUp, ux, uy, uz);
      gl.uniform3f(cloud.u.uSunTint, 1.02, 0.97, 0.9);
      gl.uniform3f(cloud.u.uShade, 0.44, 0.48, 0.55);
      gl.bindVertexArray(puffVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, puffBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, puffData.subarray(0, n * 6));
      const stride = 24;
      const layout = [[1, 3, 0], [2, 1, 12], [3, 1, 16], [4, 1, 20]];
      for (const [loc, size, off] of layout) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off);
        gl.vertexAttribDivisor(loc, 1);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.enableVertexAttribArray(4);
      gl.vertexAttribPointer(4, 2, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(4, 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.disableVertexAttribArray(4);
      drawn.puffs = n;
    }
    gl.bindVertexArray(null);

    // --- the glider
    const g = v.glider;
    const cg = Math.cos(g.gamma);
    const fwd = [cg * Math.cos(g.heading), Math.sin(g.gamma), cg * Math.sin(g.heading)];
    let rr = [fwd[2], 0, -fwd[0]];
    const rn = Math.hypot(rr[0], rr[1], rr[2]) || 1;
    rr = [rr[0] / rn, rr[1] / rn, rr[2] / rn];
    const cb = Math.cos(g.bank);
    const sb = Math.sin(g.bank);
    // Roll the wing about the flight path: right wing down is positive bank.
    const up0 = [fwd[1] * rr[2] - fwd[2] * rr[1], fwd[2] * rr[0] - fwd[0] * rr[2], fwd[0] * rr[1] - fwd[1] * rr[0]];
    const r2 = [rr[0] * cb + up0[0] * sb, rr[1] * cb + up0[1] * sb, rr[2] * cb + up0[2] * sb];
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

  return { gl, resize, draw, info: () => drawn };
}

