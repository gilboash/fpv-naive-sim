/**
 * Draws a mountain world (src/terrain/): the ground, its liquids, trees, rocks
 * and the volcano's smoke. Only made for a map that has one.
 *
 * The ground is a quadtree of square patches that get coarser with distance
 * (CDLOD: Strugar, "Continuous distance-dependent level of detail"). Every patch
 * is one small grid, placed and scaled per instance, with its heights read from a
 * texture; near the edge of its range a patch's in-between vertices slide onto
 * the next coarser grid, so there are no cracks and nothing pops. The nearest
 * level has exactly the triangles the physics stands on. Everything per pixel
 * (slope, snow, shore lines, shade) comes from textures instead, so it does not
 * change with the level.
 *
 * The world repeats: textures wrap, and trees are drawn at their nearest copy.
 */

import type { Instance, World } from '../terrain/alpine.ts';
import { noise as pnoise } from '../terrain/noise.ts';
import { CARS, TRAIN_SPEED } from '../terrain/railway.ts';
import { buildHuts, buildLine, buildTrain, type Stretch } from './railway-mesh.ts';

/** Quads along a patch. */
const DIM = 32;
/** Metres along the finest patch: DIM samples of 8 m. */
const PATCH = 256;
const LEVELS = 7;
const RANGE0 = 560;
const TREE_NEAR = 230;
const TREE_FAR = 1500;
const TILE = 256;
const MAX_PATCHES = 1200;
const PLUME = 44;
const STEAM = 34;
const MAX_PUFFS = PLUME + STEAM;

const COMMON = `
uniform vec3 uCam;
uniform vec3 uSun;
uniform vec3 uHaze;
uniform float uTime;
uniform samplerCube uSky;
const vec3 SUNLIGHT = vec3(1.42, 1.22, 0.95);
const vec3 SKYLIGHT = vec3(0.36, 0.47, 0.66);
vec3 air(vec3 c, vec3 world) {
  vec3 v = world - uCam;
  float d = length(v);
  // Thicker low down, so valleys fill with haze and peaks stand out of it.
  float mid = max(0.0, (world.y + uCam.y) * 0.5);
  float f = 1.0 - exp(-d * 0.00021 * (0.45 + 0.75 * exp(-mid / 420.0)));
  vec3 dir = v / max(d, 1e-3);
  float s = pow(max(dot(dir, uSun), 0.0), 6.0);
  return mix(c, uHaze + vec3(0.22, 0.14, 0.02) * s, f);
}
vec3 film(vec3 c) {
  c *= 0.92;
  return clamp((c * (2.2 * c + 0.12)) / (c * (2.05 * c + 0.62) + 0.13), 0.0, 1.0);
}`;

const GROUND_VERT = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location=0) in vec2 aGrid;
layout(location=1) in vec4 aNode; // east, north, size, level
uniform mat4 uViewProj;
uniform vec3 uCam;
uniform float uDim;
uniform float uCell;
uniform int uN;
uniform float uRange0;
uniform sampler2D uHeight;
out vec3 vWorld;
float h(ivec2 p) { return texelFetch(uHeight, p & (uN - 1), 0).r; }
void main() {
  vec2 p = aNode.xy + aGrid * aNode.z;
  float range = uRange0 * exp2(aNode.w);
  float d = distance(p, vec2(uCam.x, -uCam.z));
  float k = clamp((d / range - 0.68) / 0.28, 0.0, 1.0);
  p -= fract(aGrid * uDim * 0.5) * 2.0 / uDim * aNode.z * k;
  vec2 g = p / uCell;
  vec2 i = floor(g + 1e-3);
  vec2 f = max(g - i, 0.0);
  ivec2 q = ivec2(int(i.x), int(i.y)); // x east = column, y north = row
  float y = mix(mix(h(q), h(q + ivec2(1, 0)), f.x), mix(h(q + ivec2(0, 1)), h(q + ivec2(1, 1)), f.x), f.y);
  vWorld = vec3(p.x, y, -p.y);
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;

const GROUND_FRAG = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec3 vWorld;
uniform float uSize;
uniform sampler2D uShape;   // normal x, normal z, water depth, lava edge
uniform sampler2D uCover;   // snow, woods, light, frozen
uniform sampler2D uLand;    // canyon, volcano, larch
uniform sampler2D uGrain;   // height, d/dx, d/dy, second noise
out vec4 outColor;
${COMMON}
vec4 grain(vec2 p, float metres) { return texture(uGrain, p / metres); }
void main() {
  vec2 en = vec2(vWorld.x, -vWorld.z);
  vec2 uv = en / uSize + 0.5 / 1024.0;
  vec4 shape = texture(uShape, uv);
  vec4 cover = texture(uCover, uv);
  vec4 land = texture(uLand, uv);
  vec3 toCam = uCam - vWorld;
  float dist = length(toCam);
  vec3 view = toCam / dist;

  vec2 nxz = shape.xy * 2.0 - 1.0;
  vec3 n = normalize(vec3(nxz.x, sqrt(max(0.02, 1.0 - dot(nxz, nxz))), nxz.y));
  float water = (shape.z * 2.0 - 1.0) * 16.0;   // + is depth, metres
  float lava = (shape.w * 2.0 - 1.0) * 40.0;    // + is inside, metres
  float light = cover.z;

  // Grain at three sizes. On a cliff it is read off the face, not from above.
  float cliff = smoothstep(0.80, 0.62, n.y);
  vec2 side = abs(n.x) > abs(n.z) ? vWorld.zy : vWorld.xy;
  vec4 g1 = mix(grain(en, 9.0), grain(side, 14.0), cliff);
  vec4 g2 = mix(grain(en, 61.0), grain(side * vec2(1.0, 0.6), 70.0), cliff);
  vec4 g3 = grain(en, 430.0);
  // Blades, pebbles and wind crust: what streams past under a low quad.
  float close = 1.0 - smoothstep(8.0, 70.0, dist);
  vec4 g0 = mix(grain(en, 1.9), grain(side, 2.6), cliff);
  float near = 1.0 - smoothstep(30.0, 260.0, dist);
  float mid = 1.0 - smoothstep(300.0, 2200.0, dist);
  float bits = (g0.r - 0.5) * close * 0.5 + (g1.r - 0.5) * near * 0.9 + (g2.r - 0.5) * (0.35 + 0.65 * mid) + (g3.r - 0.5) * 0.7;

  // ---- what the ground is made of
  float slope = 1.0 - n.y;
  vec3 grass = mix(vec3(0.115, 0.165, 0.045), vec3(0.26, 0.26, 0.085), clamp(g3.a * 0.9 + g2.r * 0.4 - 0.15, 0.0, 1.0));
  grass = mix(grass, vec3(0.34, 0.25, 0.085), land.b * 0.55);
  vec3 rock = mix(vec3(0.235, 0.225, 0.215), vec3(0.40, 0.375, 0.34), g2.a);
  rock *= 0.82 + 0.36 * g1.r;
  // Cracks and ledges, sharp where the soft noise crosses its middle.
  float ledge = smoothstep(0.0, 0.10, abs(g2.r - 0.5)) * 0.20 + smoothstep(0.0, 0.12, abs(g1.a - 0.5)) * 0.14 * near + 0.72;
  rock *= mix(1.0, ledge, cliff * 0.8 + 0.2);
  // Canyon rock in beds: colour by height, a little warped.
  float bed = vWorld.y / 17.0 + (g3.r - 0.5) * 2.6 + (g2.r - 0.5) * 0.7;
  float b1 = texture(uGrain, vec2(bed * 0.061, 0.31)).r;
  float b2 = texture(uGrain, vec2(bed * 0.27, 0.77)).r;
  vec3 red = mix(vec3(0.46, 0.17, 0.075), vec3(0.72, 0.40, 0.20), smoothstep(0.35, 0.68, b1));
  red = mix(red, vec3(0.80, 0.60, 0.40), smoothstep(0.60, 0.78, b2) * 0.65);
  red *= 0.78 + 0.44 * g1.r;
  vec3 sand = mix(vec3(0.56, 0.29, 0.14), vec3(0.68, 0.42, 0.22), g2.a);
  vec3 ash = mix(vec3(0.052, 0.048, 0.05), vec3(0.125, 0.105, 0.10), g2.a);
  ash = mix(ash, vec3(0.20, 0.085, 0.055), smoothstep(0.58, 0.78, g3.a) * 0.55);
  ash *= 0.7 + 0.6 * g1.r;

  float bare = smoothstep(0.17, 0.33, slope + bits * 0.16);
  // High ground is bare rock too.
  bare = max(bare, smoothstep(470.0, 640.0, vWorld.y + bits * 160.0));
  bare = max(bare, cover.w);
  vec3 c = mix(grass, rock, bare);
  // Beaches and stream beds.
  c = mix(c, vec3(0.42, 0.37, 0.27), smoothstep(-3.2, -0.6, water + bits * 2.0) * (1.0 - land.r) * (1.0 - land.g));
  float redness = smoothstep(0.30, 0.62, land.r + bits * 0.22);
  c = mix(c, mix(sand, red, smoothstep(0.06, 0.2, slope + bits * 0.1)), redness);
  float burnt = smoothstep(0.26, 0.66, land.g + bits * 0.28);
  c = mix(c, ash, burnt);
  // Woods seen from too far off to draw as trees, and the needles under them.
  float woods = cover.y * (1.0 - cliff);
  vec3 floorC = mix(vec3(0.055, 0.075, 0.03), vec3(0.24, 0.14, 0.035), land.b);
  vec3 canopy = mix(vec3(0.045, 0.092, 0.045), vec3(0.50, 0.30, 0.045), smoothstep(0.3, 0.75, land.b + (g2.a - 0.5) * 0.6));
  canopy *= 0.65 + 0.8 * g2.r;
  c = mix(c, mix(floorC, canopy, smoothstep(700.0, 1500.0, dist)), woods * 0.9);

  float snow = smoothstep(0.34, 0.62, cover.x + bits * 0.35 - slope * 0.25);
  vec3 snowC = vec3(0.88, 0.92, 0.98);
  // Steep snow in the cold country is blue ice.
  vec3 iceC = mix(vec3(0.42, 0.66, 0.80), vec3(0.72, 0.87, 0.94), g2.r);
  snowC = mix(snowC, iceC, smoothstep(0.24, 0.44, slope + bits * 0.1) * 0.75);
  // Crevasses: thin blue lines in the glacier, where it starts to tip.
  float tear = smoothstep(0.022, 0.0, abs(g3.r - 0.52)) + 0.7 * smoothstep(0.03, 0.0, abs(g2.a - 0.47)) * mid;
  snowC = mix(snowC, vec3(0.30, 0.58, 0.76), clamp(tear, 0.0, 1.0) * cover.w * smoothstep(0.012, 0.06, slope) * 0.75);
  c = mix(c, snowC, snow);

  c *= 1.0 + (g0.r - 0.5) * close * mix(1.15, 0.30, snow);

  // ---- light
  float bump = mix(0.75, 0.22, snow) * (0.4 + 0.6 * mid);
  vec2 dn = (g0.gb - 0.5) * close * 0.9 + (g1.gb - 0.5) * near * 1.1 + (g2.gb - 0.5) * 1.5 * mid + (g3.gb - 0.5) * 0.9;
  vec3 t1 = normalize(cross(n, vec3(0.0, 0.0, 1.0)) + 1e-4);
  vec3 t2 = cross(t1, n);
  vec3 nn = normalize(n - (t1 * dn.x + t2 * dn.y) * bump);
  float sun = max(dot(nn, uSun), 0.0) * smoothstep(0.28, 0.95, light);
  float open = 0.45 + 0.55 * light;
  vec3 lit = c * (SUNLIGHT * sun + SKYLIGHT * open * (0.55 + 0.45 * nn.y));
  // Snow glitters and scatters a little sun into its own shade.
  lit += snow * vec3(0.10, 0.12, 0.17) * open;

  // ---- lava, and the glow it throws on what is round it
  float glow = exp(-max(0.0, -lava) / 9.0) * step(-39.0, lava);
  lit += c * vec3(5.0, 1.35, 0.16) * glow + vec3(0.20, 0.035, 0.0) * glow;
  if (lava > -1.5) {
    vec2 flow = en + vec2(0.0, 0.0);
    float a = texture(uGrain, flow / 47.0 + vec2(uTime * 0.006, uTime * 0.004)).r;
    float b = texture(uGrain, flow / 13.0 - vec2(uTime * 0.009, -uTime * 0.007)).a;
    float crust = smoothstep(0.42, 0.66, a * 0.62 + b * 0.42);
    float edge = smoothstep(-1.5, 3.0, lava + (a - 0.5) * 3.0);
    vec3 hot = mix(vec3(1.9, 0.34, 0.02), vec3(2.6, 1.35, 0.25), smoothstep(0.50, 0.30, a));
    vec3 molten = mix(hot, vec3(0.16, 0.035, 0.02), crust * 0.93);
    molten *= 0.92 + 0.08 * sin(uTime * 1.3 + a * 20.0);
    lit = mix(lit, molten, edge);
  }

  // ---- water, open or frozen
  if (water > -0.4) {
    float in_ = smoothstep(-0.25, 0.35, water + (g1.r - 0.5) * 0.5);
    if (cover.w > 0.5) {
      float crack = smoothstep(0.035, 0.0, abs(g2.r - 0.5)) + 0.6 * smoothstep(0.03, 0.0, abs(g1.a - 0.5)) * near;
      vec3 ice = mix(vec3(0.34, 0.62, 0.74), vec3(0.66, 0.84, 0.90), g3.r) + crack * 0.22;
      vec3 r = reflect(-view, normalize(vec3(dn.x * 0.05, 1.0, dn.y * 0.05)));
      float fr = 0.04 + 0.6 * pow(1.0 - max(view.y, 0.0), 5.0);
      lit = mix(lit, mix(ice * (SUNLIGHT * uSun.y * light * 0.8 + SKYLIGHT), texture(uSky, r).rgb, fr), in_);
    } else {
      float t = uTime;
      vec2 w1 = grain(en + vec2(t * 0.9, t * 0.5), 23.0).gb - 0.5;
      vec2 w2 = grain(en * mat2(0.8, 0.6, -0.6, 0.8) - vec2(t * 0.7, -t * 0.8), 7.0).gb - 0.5;
      vec2 w3 = grain(en + vec2(-t * 1.1, t * 0.6), 120.0).gb - 0.5;
      float calm = 1.0 / (1.0 + dist * 0.004);
      vec3 wn = normalize(vec3((w1 * 0.20 + w2 * 0.13) * calm + w3 * 0.10, 1.0).xzy);
      vec3 r = reflect(-view, wn);
      r.y = abs(r.y);
      float fr = 0.03 + 0.97 * pow(1.0 - max(dot(view, wn), 0.0), 5.0);
      // Glacier milk: turquoise over the shallows, deep green out in the middle.
      float dep = 1.0 - exp(-water * 0.17);
      vec3 body = mix(vec3(0.16, 0.50, 0.42), vec3(0.012, 0.155, 0.150), dep);
      body = mix(body, mix(vec3(0.20, 0.42, 0.26), vec3(0.03, 0.17, 0.11), dep), land.r);
      body = mix(lit * vec3(0.55, 0.85, 0.8), body * (0.45 + 0.75 * light), smoothstep(0.0, 0.32, dep));
      vec3 refl = texture(uSky, r).rgb;
      vec3 col = mix(body, refl, clamp(fr, 0.0, 0.92));
      col += vec3(1.6, 1.35, 1.0) * pow(max(dot(r, uSun), 0.0), 420.0) * light * 2.0;
      // A thin line of foam at the shore.
      col = mix(col, vec3(0.75, 0.80, 0.80), smoothstep(0.55, 0.1, water) * 0.35 * smoothstep(0.35, 0.6, g1.a));
      lit = mix(lit, col, in_);
    }
  }
  outColor = vec4(film(air(lit, vWorld)), 1.0);
}`;

const PROP_VERT = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in float aPart; // 0 wood, 1 leaf or stone; the fraction is height shading
layout(location=3) in vec4 aWhere; // east, up, north, size
layout(location=4) in vec3 aKind;  // turn, type, tone
uniform mat4 uViewProj;
uniform vec3 uCam;
uniform vec2 uShift;
uniform float uSize;
uniform float uFar;
uniform sampler2D uCover;
uniform sampler2D uShape;
out vec3 vWorld;
out vec3 vNormal;
out vec3 vColor;
out float vLight;
void main() {
  vec3 foot = vec3(aWhere.x + uShift.x, aWhere.y, -(aWhere.z + uShift.y));
  float d = distance(foot, uCam);
  // Shrink into the ground at the end of the range rather than blink out.
  float s = aWhere.w * smoothstep(uFar, uFar * 0.8, d);
  float c = cos(aKind.x), n = sin(aKind.x);
  mat3 turn = mat3(c, 0.0, -n, 0.0, 1.0, 0.0, n, 0.0, c);
  int type = int(aKind.y + 0.5);
  vec3 p = aPos;
  if (type >= 4) p *= vec3(1.0, 0.7 + aKind.z * 0.5, 0.8 + 0.4 * fract(aKind.z * 7.0));
  vWorld = foot + turn * p * s;
  vNormal = turn * aNormal;
  vec2 uv = vec2(aWhere.x, aWhere.z) / uSize + 0.5 / 1024.0;
  vLight = textureLod(uCover, uv, 0.0).z;
  float part = floor(aPart + 0.01);
  float up = fract(aPart);
  vec3 leaf = mix(vec3(0.040, 0.088, 0.042), vec3(0.085, 0.140, 0.055), aKind.z);
  if (type == 1) leaf = mix(leaf, vec3(0.80, 0.86, 0.93), smoothstep(0.1, 0.8, aNormal.y + 0.25 * up));
  if (type == 2) leaf = mix(vec3(0.50, 0.24, 0.035), vec3(0.68, 0.46, 0.07), aKind.z);
  vec3 wood = type == 3 ? vec3(0.035, 0.03, 0.03) : vec3(0.13, 0.085, 0.055);
  vec3 stone = type == 4 ? vec3(0.34, 0.33, 0.31) : type == 5 ? vec3(0.60, 0.29, 0.14) : type == 6 ? vec3(0.62, 0.82, 0.90) : vec3(0.075, 0.07, 0.07);
  vColor = type >= 4 ? stone * (0.8 + 0.4 * aKind.z) : mix(wood, leaf * (0.55 + 0.75 * up), part);
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;

const PROP_FRAG = `#version 300 es
precision highp float;
in vec3 vWorld;
in vec3 vNormal;
in vec3 vColor;
in float vLight;
uniform float uWrap; // 1 for hard surfaces, less for needles the sun gets into
out vec4 outColor;
${COMMON}
void main() {
  vec3 n = normalize(vNormal);
  float sun = max(dot(n, uSun) * uWrap + 1.0 - uWrap, 0.0) * smoothstep(0.28, 0.95, vLight);
  vec3 c = vColor * (SUNLIGHT * sun + SKYLIGHT * (0.45 + 0.55 * vLight) * (0.6 + 0.4 * n.y));
  // Lamps and lit windows are painted brighter than white.
  if (vColor.r > 1.0) c = vColor;
  outColor = vec4(film(air(c, vWorld)), 1.0);
}`;

const BUILT_VERT = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColor;
uniform mat4 uViewProj;
uniform mat4 uModel;
uniform vec3 uLightAt; // where to read the light, first copy, or z < 0 for each vertex's own spot
uniform vec2 uShift;
uniform float uSize;
uniform sampler2D uCover;
out vec3 vWorld;
out vec3 vNormal;
out vec3 vColor;
out float vLight;
void main() {
  vWorld = (uModel * vec4(aPos, 1.0)).xyz;
  vNormal = mat3(uModel) * aNormal;
  vColor = aColor;
  vec2 en = uLightAt.z < 0.0 ? vec2(aPos.x, -aPos.z) : uLightAt.xy;
  vLight = textureLod(uCover, en / uSize + 0.5 / 1024.0, 0.0).z;
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;

const SMOKE_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 aGrid;
layout(location=1) in vec4 aPuff; // middle, size
layout(location=2) in vec4 aLook; // age 0..1, seed, steam 0..1, strength
uniform mat4 uViewProj;
uniform vec3 uCam;
out vec2 vUv;
out vec4 vLook;
out vec3 vWorld;
out float vNear;
void main() {
  vec3 c = aPuff.xyz;
  vec3 f = normalize(uCam - c);
  vec3 r = normalize(cross(vec3(0.0, 1.0, 0.0), f));
  vec3 u = cross(f, r);
  float a = aLook.y * 6.28 + aLook.x * 1.2;
  vec2 g = mat2(cos(a), sin(a), -sin(a), cos(a)) * (aGrid * 2.0 - 1.0);
  vWorld = c + (r * g.x + u * g.y) * aPuff.w * 0.5;
  vUv = aGrid;
  vLook = aLook;
  // Fades as the camera goes into it, or the puff would be cut by the lens.
  vNear = smoothstep(aPuff.w * 0.12, aPuff.w * 0.6, distance(vWorld, uCam));
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;

const SMOKE_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
in vec4 vLook;
in vec3 vWorld;
in float vNear;
uniform sampler2D uGrain;
out vec4 outColor;
${COMMON}
void main() {
  vec2 g = vUv * 2.0 - 1.0;
  float vAge = vLook.x;
  float vSeed = vLook.y;
  float n = texture(uGrain, vUv * 0.55 + vSeed).r * 0.7 + texture(uGrain, vUv * 1.3 - vSeed).a * 0.4;
  float a = smoothstep(1.0, 0.1, length(g) + (n - 0.5) * 0.9);
  a *= smoothstep(0.0, 0.05, vAge) * pow(1.0 - vAge, 1.3) * vLook.w * vNear;
  if (a < 0.004) discard;
  vec3 c = mix(vec3(0.17, 0.155, 0.155), vec3(0.62, 0.60, 0.60), smoothstep(0.0, 0.7, vAge + (n - 0.5) * 0.3));
  c += vec3(0.95, 0.26, 0.03) * exp(-vAge * 26.0);
  c = mix(c, vec3(0.80, 0.82, 0.86), vLook.z);
  c *= 0.75 + 0.55 * n;
  outColor = vec4(film(air(c, vWorld)), a);
}`;

interface Program {
  prog: WebGLProgram;
  u: (name: string) => WebGLUniformLocation | null;
}

interface Shape {
  vao: WebGLVertexArrayObject;
  count: number;
}

/** Which mesh a prop type uses. */
const SHAPES = ['pine', 'larch', 'burnt', 'rock'] as const;
const shapeOf = (type: number): number => (type <= 1 ? 0 : type === 2 ? 1 : type === 3 ? 2 : 3);

export class TerrainView {
  /** Drawn last frame, for the checks. */
  stats = { patches: 0, props: 0, draws: 0, cars: 0 };
  private readonly gl: WebGL2RenderingContext;
  private readonly world: World;
  private readonly size: number;
  private readonly ground: Program;
  private readonly prop: Program;
  private readonly smoke: Program;
  private readonly built: Program;
  private readonly line: Shape;
  private readonly stretches: Stretch[];
  private readonly huts: Shape;
  private readonly cars: Shape[];
  private readonly model = new Float32Array(16);
  private readonly puffVao: WebGLVertexArrayObject;
  private readonly puffVbo: WebGLBuffer;
  private readonly puffs = new Float32Array(MAX_PUFFS * 8);
  private readonly tex: Record<'height' | 'shape' | 'cover' | 'land' | 'grain', WebGLTexture>;
  private readonly grids: [Shape, Shape];
  private readonly nodeVbo: WebGLBuffer;
  private readonly nodes = new Float32Array(MAX_PATCHES * 4);
  private readonly quarters = new Float32Array(MAX_PATCHES * 4);
  private counts: [number, number] = [0, 0];
  private readonly shapes: [near: Shape, far: Shape][];
  private readonly propVbo: WebGLBuffer;
  /** Per tile and shape: first instance and how many. */
  private readonly tiles: Uint32Array;
  private readonly tileN: number;
  /** Lowest and highest ground per 256 m square. */
  private readonly lo: Float32Array;
  private readonly hi: Float32Array;
  private readonly planes = new Float32Array(24);
  private readonly smokeFrom: readonly [number, number, number];
  private camE = 0;
  private camN = 0;
  private readonly owned: (() => void)[] = [];

  constructor(gl: WebGL2RenderingContext, world: World, smokeFrom: readonly [number, number, number]) {
    this.gl = gl;
    this.world = world;
    this.smokeFrom = smokeFrom;
    const t = world.terrain;
    this.size = t.size;
    this.ground = this.program(GROUND_VERT, GROUND_FRAG);
    this.prop = this.program(PROP_VERT, PROP_FRAG);
    this.smoke = this.program(SMOKE_VERT, SMOKE_FRAG);
    this.built = this.program(BUILT_VERT, PROP_FRAG);
    this.tex = this.textures();

    this.nodeVbo = this.buffer();
    this.grids = [this.grid(DIM), this.grid(DIM / 2)];

    // Height range of each square, for skipping what is out of view.
    this.tileN = t.size / PATCH;
    this.lo = new Float32Array(this.tileN * this.tileN).fill(1e9);
    this.hi = new Float32Array(this.tileN * this.tileN).fill(-1e9);
    const per = PATCH / t.cell;
    for (let a = 0; a < this.tileN; a++) {
      for (let b = 0; b < this.tileN; b++) {
        const k = a * this.tileN + b;
        for (let i = 0; i <= per; i++) {
          for (let j = 0; j <= per; j++) {
            const h = t.height[((a * per + i) & (t.n - 1)) * t.n + ((b * per + j) & (t.n - 1))]!;
            if (h < this.lo[k]!) this.lo[k] = h;
            if (h > this.hi[k]!) this.hi[k] = h;
          }
        }
      }
    }

    // Props sorted by tile, then by shape, so each is one run of one buffer.
    const nT = t.size / TILE;
    const key = (p: Instance): number =>
      (Math.min(nT - 1, Math.floor(p.north / TILE)) * nT + Math.min(nT - 1, Math.floor(p.east / TILE))) * SHAPES.length + shapeOf(p.type);
    const list = [...world.instances].sort((x, y) => key(x) - key(y));
    this.tiles = new Uint32Array(nT * nT * SHAPES.length + 1);
    for (const p of list) this.tiles[key(p) + 1]!++;
    for (let i = 1; i < this.tiles.length; i++) this.tiles[i]! += this.tiles[i - 1]!;
    const data = new Float32Array(list.length * 7);
    list.forEach((p, i) => data.set([p.east, p.up, p.north, p.size, p.turn, p.type, p.tone], i * 7));
    this.propVbo = this.buffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.propVbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    this.shapes = [
      [this.mesh(conifer(7, 4, 0.19)), this.mesh(conifer(4, 2, 0.2))],
      [this.mesh(conifer(7, 5, 0.16)), this.mesh(conifer(4, 2, 0.17))],
      [this.mesh(snag()), this.mesh(snag())],
      [this.mesh(boulder(2)), this.mesh(boulder(1))],
    ];
    const rail = t.railway!;
    const line = buildLine(rail, t);
    this.line = this.solid(line.data);
    this.stretches = line.stretches;
    this.huts = this.solid(buildHuts(world.huts));
    this.cars = buildTrain().map((d) => this.solid(d));

    this.puffVbo = this.buffer();
    this.puffVao = this.vao();
    gl.bindVertexArray(this.puffVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.puffVbo);
    for (const loc of [1, 2]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 32, (loc - 1) * 16);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);
  }

  dispose(): void {
    for (const f of this.owned) f();
  }

  /** `viewProj` is column-major; `cam` is in render space (east, up, -north). */
  draw(viewProj: Float32Array, cam: readonly [number, number, number], sun: readonly [number, number, number], haze: readonly [number, number, number], sky: WebGLTexture, time: number): void {
    const gl = this.gl;
    this.camE = cam[0];
    this.camN = -cam[2];
    this.frustum(viewProj);
    this.select();
    this.stats.patches = this.counts[0] + this.counts[1];
    this.stats.props = 0;
    this.stats.draws = 0;

    const use = (p: Program): void => {
      gl.useProgram(p.prog);
      gl.uniformMatrix4fv(p.u('uViewProj'), false, viewProj);
      gl.uniform3f(p.u('uCam'), cam[0], cam[1], cam[2]);
      gl.uniform3f(p.u('uSun'), sun[0], sun[1], sun[2]);
      gl.uniform3f(p.u('uHaze'), haze[0], haze[1], haze[2]);
      gl.uniform1f(p.u('uTime'), time);
      gl.uniform1f(p.u('uSize'), this.size);
      gl.uniform1i(p.u('uSky'), 0);
      gl.uniform1i(p.u('uHeight'), 1);
      gl.uniform1i(p.u('uShape'), 2);
      gl.uniform1i(p.u('uCover'), 3);
      gl.uniform1i(p.u('uLand'), 4);
      gl.uniform1i(p.u('uGrain'), 5);
    };
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, sky);
    ([this.tex.height, this.tex.shape, this.tex.cover, this.tex.land, this.tex.grain]).forEach((t, i) => {
      gl.activeTexture(gl.TEXTURE1 + i);
      gl.bindTexture(gl.TEXTURE_2D, t);
    });

    // ---- the ground
    use(this.ground);
    gl.uniform1f(this.ground.u('uCell'), this.world.terrain.cell);
    gl.uniform1i(this.ground.u('uN'), this.world.terrain.n);
    gl.uniform1f(this.ground.u('uRange0'), RANGE0);
    for (const which of [0, 1] as const) {
      const n = this.counts[which];
      if (n === 0) continue;
      gl.uniform1f(this.ground.u('uDim'), which === 0 ? DIM : DIM / 2);
      gl.bindVertexArray(this.grids[which].vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.nodeVbo);
      gl.bufferData(gl.ARRAY_BUFFER, (which === 0 ? this.nodes : this.quarters).subarray(0, n * 4), gl.DYNAMIC_DRAW);
      gl.drawElementsInstanced(gl.TRIANGLES, this.grids[which].count, gl.UNSIGNED_SHORT, 0, n);
      this.stats.draws++;
    }

    // ---- trees and rocks
    use(this.prop);
    gl.uniform1f(this.prop.u('uFar'), TREE_FAR);
    gl.uniform1f(this.prop.u('uWrap'), 0.75);
    const nT = this.size / TILE;
    const R = Math.ceil(TREE_FAR / TILE);
    const ce = Math.floor(this.camE / TILE);
    const cn = Math.floor(this.camN / TILE);
    for (let a = -R; a <= R; a++) {
      for (let b = -R; b <= R; b++) {
        const tn = cn + a;
        const te = ce + b;
        const dn = Math.max(tn * TILE - this.camN, this.camN - (tn + 1) * TILE, 0);
        const de = Math.max(te * TILE - this.camE, this.camE - (te + 1) * TILE, 0);
        const d = Math.hypot(dn, de);
        if (d > TREE_FAR) continue;
        const wn = ((tn % nT) + nT) % nT;
        const we = ((te % nT) + nT) % nT;
        const k = (wn * nT + we) * SHAPES.length;
        if (this.tiles[k] === this.tiles[k + SHAPES.length]) continue;
        const box = wn * this.tileN + we;
        if (!this.visible(te * TILE, tn * TILE, TILE, this.lo[box]!, this.hi[box]! + 20)) continue;
        gl.uniform2f(this.prop.u('uShift'), (te - we) * TILE, (tn - wn) * TILE);
        for (let s = 0; s < SHAPES.length; s++) {
          const first = this.tiles[k + s]!;
          const n = this.tiles[k + s + 1]! - first;
          if (n === 0) continue;
          const shape = this.shapes[s]![d < TREE_NEAR ? 0 : 1];
          gl.bindVertexArray(shape.vao);
          gl.bindBuffer(gl.ARRAY_BUFFER, this.propVbo);
          gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 28, first * 28);
          gl.vertexAttribPointer(4, 3, gl.FLOAT, false, 28, first * 28 + 16);
          gl.drawElementsInstanced(gl.TRIANGLES, shape.count, gl.UNSIGNED_SHORT, 0, n);
          this.stats.props += n;
          this.stats.draws++;
        }
      }
    }

    // ---- the railway, the train and the huts
    use(this.built);
    gl.uniform1f(this.built.u('uWrap'), 1);
    const rail = this.world.terrain.railway!;
    const near = (v: number, c: number): number => v + Math.round((c - v) / this.size) * this.size;
    const place = (e: number, u: number, n: number): void => {
      this.model.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, e, u, -n, 1]);
      gl.uniformMatrix4fv(this.built.u('uModel'), false, this.model);
    };
    gl.uniform3f(this.built.u('uLightAt'), 0, 0, -1);
    gl.bindVertexArray(this.line.vao);
    for (const s of this.stretches) {
      const n = near(s.north, this.camN);
      const e = near(s.east, this.camE);
      const d = Math.hypot(n - this.camN, e - this.camE) - s.reach;
      if (d > 5000 || s.count === 0) continue;
      if (!this.visible(e - s.reach, n - s.reach, s.reach * 2, 30, 180)) continue;
      place(e - s.east, 0, n - s.north);
      gl.drawArrays(gl.TRIANGLES, s.first, d < 350 ? s.count : s.farCount);
      this.stats.draws++;
    }
    const h0 = this.world.huts[0];
    if (h0) {
      // Each hut at its own nearest copy would be one draw apiece; the middle of the world will do.
      place(near(this.size / 2, this.camE) - this.size / 2, 0, near(this.size / 2, this.camN) - this.size / 2);
      gl.bindVertexArray(this.huts.vao);
      gl.drawArrays(gl.TRIANGLES, 0, this.huts.count);
    }
    const poses = rail.pose(time);
    this.stats.cars = 0;
    for (let k = 0; k < CARS.length; k++) {
      const p = poses[k]!;
      if (p.hidden) continue;
      const n = near(p.n, this.camN);
      const e = near(p.e, this.camE);
      if (Math.hypot(n - this.camN, e - this.camE) > 5000) continue;
      const flat = Math.hypot(p.fn, p.fe);
      // Columns: right, up, back, in render space.
      this.model.set([
        p.fn / flat, 0, p.fe / flat, 0,
        (-p.fe * p.fu) / flat, flat, (p.fn * p.fu) / flat, 0,
        -p.fe, -p.fu, p.fn, 0,
        e, p.u, -n, 1,
      ]);
      gl.uniformMatrix4fv(this.built.u('uModel'), false, this.model);
      gl.uniform3f(this.built.u('uLightAt'), p.e, p.n, 1);
      gl.bindVertexArray(this.cars[k]!.vao);
      gl.drawArrays(gl.TRIANGLES, 0, this.cars[k]!.count);
      this.stats.cars++;
    }

    // ---- smoke and steam, last: see-through, so they hide nothing and write no depth
    const count = this.puff(time, near);
    use(this.smoke);
    gl.enable(gl.BLEND);
    // Colour only: a see-through canvas would show the page behind it.
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    gl.depthMask(false);
    gl.bindVertexArray(this.puffVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.puffVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.puffs, gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    gl.bindVertexArray(null);
    for (let i = 5; i >= 0; i--) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, null);
  }

  /** The volcano's plume and the engine's steam, as billboards. Returns how many. */
  private puff(time: number, near: (v: number, c: number) => number): number {
    const o = this.puffs;
    let n = 0;
    const put = (e: number, u: number, north: number, size: number, age: number, seed: number, steam: number, strength: number): void => {
      o.set([e, u, -north, size, age, seed, steam, strength], n * 8);
      n++;
    };
    const [sn, su, se] = this.smokeFrom;
    const vn = near(sn, this.camN);
    const ve = near(se, this.camE);
    for (let i = 0; i < PLUME; i++) {
      const seed = (i * 0.618034) % 1;
      const age = (i / PLUME + time * 0.0085) % 1;
      const wide = 25 + age * 170;
      put(
        ve - age ** 1.5 * 1500 + Math.sin(i * 2.4) * wide,
        su + 1300 * age ** 0.72 + Math.cos(i * 1.7) * 0.4 * wide,
        vn + age ** 1.5 * 520 - Math.cos(i * 3.1) * wide,
        (130 + 760 * age ** 0.8) * (0.8 + 0.5 * seed), age, seed, 0, 0.62,
      );
    }
    // Each puff stays where the chimney was when it left it.
    const every = 0.26;
    const rail = this.world.terrain.railway!;
    const from = { n: 0, e: 0, u: 0, i: 0 };
    const last = Math.floor(time / every);
    for (let i = 0; i < STEAM; i++) {
      const left = (last - i) * every;
      const secs = time - left;
      const age = secs / (STEAM * every);
      rail.at(left * TRAIN_SPEED - 2, from);
      if (age >= 1 || rail.points[from.i]!.kind === 'tunnel') continue;
      const seed = ((last - i) * 0.618034) % 1;
      put(
        near(from.e, this.camE) - secs * 0.9 + Math.sin(seed * 40) * secs * 0.25, from.u + 4.6 + 3.4 * secs ** 0.7, near(from.n, this.camN) + secs * 0.5,
        1.1 + 8.5 * age ** 0.7, age, Math.abs(seed), 1, 0.62,
      );
    }
    return n;
  }

  // ---------------------------------------------------------- choosing patches

  private select(): void {
    this.counts = [0, 0];
    const top = PATCH * 2 ** (LEVELS - 1);
    const reach = RANGE0 * 2 ** (LEVELS - 1);
    const a0 = Math.floor((this.camN - reach) / top);
    const a1 = Math.floor((this.camN + reach) / top);
    const b0 = Math.floor((this.camE - reach) / top);
    const b1 = Math.floor((this.camE + reach) / top);
    for (let a = a0; a <= a1; a++) for (let b = b0; b <= b1; b++) this.visit(b * top, a * top, top, LEVELS - 1);
  }

  private within(e: number, n: number, size: number, r: number): boolean {
    const dn = Math.max(n - this.camN, this.camN - (n + size), 0);
    const de = Math.max(e - this.camE, this.camE - (e + size), 0);
    return dn * dn + de * de < r * r;
  }

  /** False when this square is past its level's range, so the parent draws that corner. */
  private visit(e: number, n: number, size: number, level: number): boolean {
    if (!this.within(e, n, size, RANGE0 * 2 ** level)) return false;
    const [lo, hi] = this.span(e, n, size);
    if (!this.visible(e, n, size, lo, hi)) return true;
    if (level === 0 || !this.within(e, n, size, RANGE0 * 2 ** (level - 1))) {
      this.push(0, e, n, size, level);
      return true;
    }
    const h = size / 2;
    for (const [de, dn] of [[0, 0], [h, 0], [0, h], [h, h]] as const) {
      if (!this.visit(e + de, n + dn, h, level - 1)) this.push(1, e + de, n + dn, h, level);
    }
    return true;
  }

  private push(which: 0 | 1, e: number, n: number, size: number, level: number): void {
    const i = this.counts[which];
    if (i >= MAX_PATCHES) return;
    const into = which === 0 ? this.nodes : this.quarters;
    into[i * 4] = e;
    into[i * 4 + 1] = n;
    into[i * 4 + 2] = size;
    into[i * 4 + 3] = level;
    this.counts[which] = i + 1;
  }

  private span(e: number, n: number, size: number): [number, number] {
    const m = this.tileN;
    if (size > PATCH * 4) return [0, 1500];
    let lo = 1e9;
    let hi = -1e9;
    const per = size / PATCH;
    const a = Math.round(n / PATCH);
    const b = Math.round(e / PATCH);
    for (let i = 0; i < per; i++) {
      for (let j = 0; j < per; j++) {
        const k = ((((a + i) % m) + m) % m) * m + ((((b + j) % m) + m) % m);
        lo = Math.min(lo, this.lo[k]!);
        hi = Math.max(hi, this.hi[k]!);
      }
    }
    return [lo, hi];
  }

  private frustum(m: Float32Array): void {
    const p = this.planes;
    for (let i = 0; i < 3; i++) {
      for (const s of [0, 1]) {
        const o = (i * 2 + s) * 4;
        const sign = s === 0 ? 1 : -1;
        for (let c = 0; c < 4; c++) p[o + c] = m[c * 4 + 3]! + sign * m[c * 4 + i]!;
      }
    }
  }

  private visible(e: number, n: number, size: number, lo: number, hi: number): boolean {
    const p = this.planes;
    for (let i = 0; i < 24; i += 4) {
      const x = p[i]! > 0 ? e + size : e;
      const y = p[i + 1]! > 0 ? hi : lo;
      const z = p[i + 2]! > 0 ? -n : -(n + size);
      if (p[i]! * x + p[i + 1]! * y + p[i + 2]! * z + p[i + 3]! < 0) return false;
    }
    return true;
  }

  // -------------------------------------------------------------------- set-up

  private program(vert: string, frag: string): Program {
    const gl = this.gl;
    const prog = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(`terrain shader: ${gl.getShaderInfoLog(sh) ?? 'unknown'}`);
      gl.attachShader(prog, sh);
      gl.deleteShader(sh);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`terrain link: ${gl.getProgramInfoLog(prog) ?? 'unknown'}`);
    this.owned.push(() => gl.deleteProgram(prog));
    const cache = new Map<string, WebGLUniformLocation | null>();
    return {
      prog,
      u: (name) => {
        let l = cache.get(name);
        if (l === undefined) {
          l = gl.getUniformLocation(prog, name);
          cache.set(name, l);
        }
        return l;
      },
    };
  }

  private buffer(): WebGLBuffer {
    const b = this.gl.createBuffer()!;
    this.owned.push(() => this.gl.deleteBuffer(b));
    return b;
  }

  private vao(): WebGLVertexArrayObject {
    const v = this.gl.createVertexArray()!;
    this.owned.push(() => this.gl.deleteVertexArray(v));
    return v;
  }

  private grid(dim: number): Shape {
    const gl = this.gl;
    const v = new Float32Array((dim + 1) * (dim + 1) * 2);
    for (let i = 0; i <= dim; i++) for (let j = 0; j <= dim; j++) v.set([j / dim, i / dim], (i * (dim + 1) + j) * 2);
    const idx = new Uint16Array(dim * dim * 6);
    let o = 0;
    for (let i = 0; i < dim; i++) {
      for (let j = 0; j < dim; j++) {
        const a = i * (dim + 1) + j;
        const d = a + dim + 2;
        // Split corner to corner the way Terrain.heightAt does.
        idx.set([a, a + 1, d, a, d, a + dim + 1], o);
        o += 6;
      }
    }
    const vao = this.vao();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer());
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.nodeVbo);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, count: idx.length };
  }

  private mesh(tri: number[]): Shape {
    const gl = this.gl;
    const idx = new Uint16Array(tri.length / 7).map((_, i) => i);
    const vao = this.vao();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(tri), gl.STATIC_DRAW);
    for (const [loc, n, off] of [[0, 3, 0], [1, 3, 12], [2, 1, 24]] as const) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 28, off);
    }
    for (const loc of [3, 4]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, count: idx.length };
  }

  /** Position, normal, colour. */
  private solid(data: Float32Array): Shape {
    const gl = this.gl;
    const vao = this.vao();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    for (const loc of [0, 1, 2]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 36, loc * 12);
    }
    gl.bindVertexArray(null);
    return { vao, count: data.length / 9 };
  }

  private textures(): TerrainView['tex'] {
    const gl = this.gl;
    const w = this.world;
    const { n, cell, height } = w.terrain;
    const m = n - 1;
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    const make = (internal: number, format: number, type: number, side: number, data: ArrayBufferView, mips: boolean): WebGLTexture => {
      const t = gl.createTexture()!;
      this.owned.push(() => gl.deleteTexture(t));
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, side, side, 0, format, type, data as Uint8Array);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mips ? gl.LINEAR : gl.NEAREST);
      if (mips) {
        gl.generateMipmap(gl.TEXTURE_2D);
        if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
      }
      return t;
    };
    const byte = (v: number): number => Math.max(0, Math.min(255, Math.round(v * 255)));
    const shape = new Uint8Array(n * n * 4);
    const cover = new Uint8Array(n * n * 4);
    const land = new Uint8Array(n * n * 4);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const k = i * n + j;
        const dn = (height[((i + 1) & m) * n + j]! - height[((i - 1) & m) * n + j]!) / (2 * cell);
        const de = (height[i * n + ((j + 1) & m)]! - height[i * n + ((j - 1) & m)]!) / (2 * cell);
        const inv = 1 / Math.hypot(dn, de, 1);
        const o = k * 4;
        shape[o] = byte(-de * inv * 0.5 + 0.5);
        shape[o + 1] = byte(dn * inv * 0.5 + 0.5); // render z is minus north
        shape[o + 2] = byte(-w.waterDepth[k]! / 32 + 0.5);
        shape[o + 3] = byte(w.lava[k]! / 80 + 0.5);
        cover[o] = byte(w.snow[k]!);
        cover[o + 1] = byte(w.woods[k]!);
        cover[o + 2] = byte(w.light[k]!);
        cover[o + 3] = byte(w.frozen[k]!);
        land[o] = byte(w.red[k]!);
        land[o + 1] = byte(w.ash[k]!);
        land[o + 2] = byte(w.gold[k]!);
        land[o + 3] = 255;
      }
    }
    // A tile of noise with its slopes, for all the grain.
    const g = 256;
    const f = new Float32Array(g * g);
    const f2 = new Float32Array(g * g);
    for (let i = 0; i < g; i++) {
      for (let j = 0; j < g; j++) {
        let v = 0;
        let v2 = 0;
        let a = 0.5;
        for (let o = 0, p = 4; o < 6; o++, p *= 2) {
          v += a * pnoise((j / g) * p, (i / g) * p, p, 500 + o);
          v2 += a * pnoise((j / g) * p * 0.5 * 2, (i / g) * p, p, 600 + o);
          a *= 0.55;
        }
        f[i * g + j] = v;
        f2[i * g + j] = v2;
      }
    }
    const grain = new Uint8Array(g * g * 4);
    for (let i = 0; i < g; i++) {
      for (let j = 0; j < g; j++) {
        const o = (i * g + j) * 4;
        const at = (a: number, b: number): number => f[(a & (g - 1)) * g + (b & (g - 1))]!;
        grain[o] = byte(f[i * g + j]! * 0.62 + 0.5);
        grain[o + 1] = byte((at(i, j + 1) - at(i, j - 1)) * 2.2 + 0.5);
        grain[o + 2] = byte((at(i + 1, j) - at(i - 1, j)) * 2.2 + 0.5);
        grain[o + 3] = byte(f2[i * g + j]! * 0.75 + 0.5);
      }
    }
    return {
      height: make(gl.R32F, gl.RED, gl.FLOAT, n, height, false),
      shape: make(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, n, shape, true),
      cover: make(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, n, cover, true),
      land: make(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, n, land, true),
      grain: make(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, g, grain, true),
    };
  }
}

// ------------------------------------------------------------------ the shapes
// All one metre tall (rocks: across), as loose triangles: position, normal, part.

type V3 = [number, number, number];

function face(out: number[], a: V3, b: V3, c: V3, na: V3, nb: V3, nc: V3, pa: number, pb: number, pc: number): void {
  for (const [p, n, s] of [[a, na, pa], [b, nb, pb], [c, nc, pc]] as const) out.push(...p, ...n, s);
}

/** Skirts of needles on a trunk. */
function conifer(sides: number, tiers: number, radius: number): number[] {
  const out: number[] = [];
  const ring = (y: number, r: number, k: number, twist: number): V3 => {
    const a = ((k + twist) / sides) * Math.PI * 2;
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  };
  const trunk = 0.022;
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2;
    const b = ((k + 1) / 4) * Math.PI * 2;
    const p = (t: number, y: number): V3 => [Math.cos(t) * trunk, y, Math.sin(t) * trunk];
    const n: V3 = [Math.cos((a + b) / 2), 0, Math.sin((a + b) / 2)];
    face(out, p(a, 0), p(b, 0), p(b, 0.3), n, n, n, 0.3, 0.3, 0.3);
    face(out, p(a, 0), p(b, 0.3), p(a, 0.3), n, n, n, 0.3, 0.3, 0.3);
  }
  for (let t = 0; t < tiers; t++) {
    const f = t / tiers;
    const y0 = 0.14 + f * 0.72;
    const y1 = Math.min(1, y0 + 0.86 / tiers + 0.17);
    const r = radius * (1 - f * 0.78);
    for (let k = 0; k < sides; k++) {
      const a = ring(y0 - 0.02, r, k, t * 0.5);
      const b = ring(y0 - 0.02, r, k + 1, t * 0.5);
      const na: V3 = [a[0] / r * 0.86, 0.5, a[2] / r * 0.86];
      const nb: V3 = [b[0] / r * 0.86, 0.5, b[2] / r * 0.86];
      const top: V3 = [0, y1, 0];
      const lowShade = 1.02 + y0 * 0.55;
      face(out, a, b, top, na, nb, [(na[0] + nb[0]) / 2, 0.6, (na[2] + nb[2]) / 2], lowShade, lowShade, 1.05 + Math.min(0.9, y1 * 0.9));
    }
  }
  return out;
}

/** A burnt trunk with a few stubs. */
function snag(): number[] {
  const out: number[] = [];
  const limb = (a: V3, b: V3, r: number): void => {
    const ax: V3 = Math.abs(b[1] - a[1]) > Math.abs(b[0] - a[0]) ? [1, 0, 0] : [0, 1, 0];
    const az: V3 = [0, 0, 1];
    for (const [s, t] of [[ax, az], [az, ax]] as const) {
      for (const sign of [1, -1]) {
        const n: V3 = [t[0] * sign, t[1] * sign, t[2] * sign];
        const o = (p: V3, w: number): V3 => [p[0] + s[0] * w, p[1] + s[1] * w, p[2] + s[2] * w];
        face(out, o(a, -r), o(a, r), b, n, n, n, 0.4, 0.4, 0.4);
      }
    }
  };
  limb([0, 0, 0], [0.03, 1, 0.01], 0.035);
  limb([0, 0.45, 0], [0.2, 0.68, 0.06], 0.014);
  limb([0.01, 0.6, 0], [-0.17, 0.8, 0.09], 0.012);
  limb([0.01, 0.72, 0], [0.04, 0.9, -0.15], 0.01);
  return out;
}

/** A lumpy ball, flat-shaded. */
function boulder(detail: number): number[] {
  const t = (1 + Math.sqrt(5)) / 2;
  const base: V3[] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  let tris: [V3, V3, V3][] = ([[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]] as const).map(
    ([a, b, c]) => [base[a]!, base[b]!, base[c]!],
  );
  const half = (a: V3, b: V3): V3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  for (let d = 1; d < detail; d++) {
    tris = tris.flatMap(([a, b, c]): [V3, V3, V3][] => {
      const [p, q, r] = [half(a, b), half(b, c), half(c, a)];
      return [[a, p, r], [p, b, q], [r, q, c], [p, q, r]];
    });
  }
  const lump = (p: V3): V3 => {
    const l = Math.hypot(...p);
    const [x, y, z] = [p[0] / l, p[1] / l, p[2] / l];
    const r = 0.5 * (0.86 + 0.16 * Math.sin(x * 5.1 + 1.3) * Math.cos(z * 4.3) + 0.12 * Math.sin(y * 7 + x * 3));
    return [x * r, y * r * 0.85 + 0.18, z * r];
  };
  const out: number[] = [];
  for (const tri of tris) {
    const [a, b, c] = tri.map(lump) as [V3, V3, V3];
    const u: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v: V3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n) || 1;
    const s = n[0] * a[0] + n[1] * (a[1] - 0.18) + n[2] * a[2] < 0 ? -1 : 1;
    n = [(n[0] / l) * s, (n[1] / l) * s, (n[2] / l) * s];
    face(out, a, b, c, n, n, n, 1.5, 1.5, 1.5);
  }
  return out;
}
