/**
 * The FPV view. WebGL2: a procedural sky (SKY_FRAG), the scene in one draw,
 * and an optional motion blur pass after them (see POST_FRAG).
 *
 * Written directly rather than on a scene-graph library because the scene the
 * brief asks for is static geometry and a camera, and this way the frame cost
 * is measurable next to everything else in the project. Rendering happens in
 * requestAnimationFrame and never in the physics tick — the whole point of the
 * M0 measurement was to keep that tick clean.
 *
 * Frames. The physics is FRD body inside NED world, which is where the gyro
 * and PID signs come from and is not negotiable. WebGL wants Y up. The
 * conversion happens here, at the boundary, exactly once:
 *
 *   render.x =  east   =  ned.y
 *   render.y = -down   = -ned.z
 *   render.z = -north  = -ned.x
 *
 * which is right-handed, so nothing ends up mirrored.
 */

import type { FlightSim } from '../flight/sim.ts';
import { rotateBodyToWorld, vec3, type Vec3 } from '../flight/math.ts';
import { MeshBuilder, FLOATS_PER_VERTEX, type MeshData } from './mesh.ts';
import { invert, mat4, multiply, perspective, viewFromBasis, type Mat4 } from './mat4.ts';
import type { Track } from './track.ts';
import { TerrainView } from './terrain-view.ts';
import { FramePacer, glFences } from './frame-pacer.ts';
import type { Obstacle } from '../flight/collision.ts';
import type { Checkpoint, Flag, Gate } from '../race/course.ts';
import { planeAxes } from '../race/race.ts';

const VERT = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColor;
uniform mat4 uViewProj;
uniform vec3 uCamPos;
out vec3 vNormal;
out vec3 vColor;
out float vDist;
out vec3 vWorld;
void main() {
  vNormal = aNormal;
  vWorld = aPos;
  vColor = aColor;
  vec4 clip = uViewProj * vec4(aPos, 1.0);
  vDist = length(aPos - uCamPos);
  gl_Position = clip;
}`;

const FRAG = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vColor;
in float vDist;
in vec3 vWorld;
uniform vec3 uLightDir;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uUnlit;
uniform vec3 uTint;
out vec4 outColor;
float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  vec3 base = vColor * uTint;
  // Grass detail on the ground plane only (y = 0, facing up; the markers and
  // tarmac sit a centimetre or more above it). The chequer says where you are;
  // this is the fine texture that streams past underneath and gives speed
  // close to the ground, and the only thing motion blur has to smear there.
  // Faded out with distance, where it would only shimmer.
  if (uUnlit < 0.5 && vWorld.y < 0.005 && vNormal.y > 0.9) {
    float n = vnoise(vWorld.xz * 16.0) * 0.35 + vnoise(vWorld.xz * 5.0) * 0.3 + vnoise(vWorld.xz * 1.5) * 0.2 + vnoise(vWorld.xz * 0.45) * 0.15;
    float fade = 1.0 - smoothstep(6.0, 45.0, vDist);
    base *= 1.0 + (n - 0.5) * 0.42 * fade;
  }
  if (uUnlit < 0.5) {
    float lambert = max(dot(normalize(vNormal), uLightDir), 0.0);
    // Generous ambient: this is a training scene, and unreadable shadow is
    // worse than flat light when the job is judging depth and speed.
    base *= 0.45 + 0.55 * lambert;
    float fog = 1.0 - exp(-uFogDensity * vDist);
    base = mix(base, uFogColor, clamp(fog, 0.0, 1.0));
  }
  outColor = vec4(base, 1.0);
}`;

/**
 * Motion blur, as a camera's exposure makes it.
 *
 * A post pass over the drawn frame. Each pixel's world position comes back
 * from the depth buffer and is projected again with the camera where it was
 * when the shutter opened, `shutterMs` ago, worked out from the quad's own
 * velocity and body rates rather than from the previous frame. So the streak
 * is one exposure long whatever the frame rate, and it needs no history.
 *
 * Nothing special is done for the ground. On screen a point moves at about
 * speed / distance, so grass half a metre under a fast quad smears hard while a
 * gate forty metres off hardly moves, which is what a real camera shows.
 *
 * The streak is capped (a training sim that hides the gate is working against
 * itself), and the rotational part has its own weight, because a flip would
 * otherwise smear the whole frame.
 */
const POST_VERT = `#version 300 es
out vec2 vUv;
void main() {
  // One triangle covering the screen, from the vertex index alone.
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const POST_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uColor;
uniform highp sampler2D uDepth;
uniform mat4 uInvViewProj;
uniform mat4 uOpenViewProj;
uniform vec2 uRes;
uniform float uMaxPx;
uniform float uDebug;
out vec4 outColor;
const int N = 12;
void main() {
  float d = texture(uDepth, vUv).r;
  vec4 world = uInvViewProj * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  world /= world.w;
  vec4 open = uOpenViewProj * world;
  vec2 px = vec2(0.0);
  // A point that was behind the camera when the shutter opened has no streak.
  if (open.w > 0.01) px = (vUv - (open.xy / open.w * 0.5 + 0.5)) * uRes;
  float len = length(px);
  // For the checks: the streak length itself, 1/4 px per level, uncapped up to 64 px.
  if (uDebug > 0.5) {
    outColor = vec4(min(len, 63.75) / 63.75, 0.0, 0.0, 1.0);
    return;
  }
  if (len < 0.5) {
    outColor = texture(uColor, vUv);
    return;
  }
  if (len > uMaxPx) px *= uMaxPx / len;
  vec2 step = px / uRes;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < N; i++) {
    float t = float(i) / float(N - 1) - 0.5;
    acc += texture(uColor, vUv + step * t).rgb;
  }
  outColor = vec4(acc / float(N), 1.0);
}`;

export interface MotionBlurConfig {
  /** Exposure, ms. 0 is off, and off draws exactly as before: no extra pass. */
  shutterMs: number;
  /** Share of the body rotation that blurs, 0..1. Translation always counts fully. */
  rotation: number;
  /** Longest streak, as a fraction of the frame height. */
  maxFrac: number;
  /** Checks only: draw each pixel's streak length (red, 0.25 px a level) instead of the picture. */
  debugStreak?: boolean;
}

interface PostTargets {
  w: number;
  h: number;
  msFbo: WebGLFramebuffer;
  msColor: WebGLRenderbuffer;
  msDepth: WebGLRenderbuffer;
  fbo: WebGLFramebuffer;
  color: WebGLTexture;
  depth: WebGLTexture;
}

/**
 * The sky, per pixel: a full-screen triangle whose fragments look up their own
 * view ray. Constant (nothing moves), and world-fixed, so it turns with the
 * camera the way a real one does.
 *
 *  - Blue that deepens toward the zenith and pales into haze at the horizon,
 *    ending exactly on the fog colour so distant scenery melts into it.
 *  - The sun where the scene's light comes from (SUN_DIR, also uLightDir), so
 *    shading and sun agree: a disc, a tight glow and a broad warm one.
 *  - Clouds on a flat layer 1.2 km up: a ray-plane hit and some octaves of
 *    value noise, thinned toward the horizon where a real layer turns to haze.
 *    At that height a quad's travel gives no visible parallax, which is right.
 */
const SKY_VERT = POST_VERT;

/** Shared by the bake: value noise for the cloud layer. */
const SKY_NOISE = `
float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 6; i++) {
    v += a * vnoise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p;
    a *= 0.5;
  }
  return v;
}`;

/**
 * Baked once, at startup, into a cube map: one face per draw. The sky is
 * constant, so working out six octaves of cloud noise for every pixel of every
 * frame would be waste — and in the headless checks' software renderer it was
 * enough to starve the audio thread. Each frame is then one texture lookup.
 */
const SKY_BAKE_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
uniform int uFace;
uniform vec3 uSunDir;
uniform vec3 uHorizon;
out vec4 outColor;
${SKY_NOISE}
void main() {
  // Texel (s, t) of each cube face to its direction, per the GL cube map rules.
  float s = vUv.x * 2.0 - 1.0;
  float t = vUv.y * 2.0 - 1.0;
  vec3 dir;
  if (uFace == 0) dir = vec3(1.0, -t, -s);
  else if (uFace == 1) dir = vec3(-1.0, -t, s);
  else if (uFace == 2) dir = vec3(s, 1.0, t);
  else if (uFace == 3) dir = vec3(s, -1.0, -t);
  else if (uFace == 4) dir = vec3(s, -t, 1.0);
  else dir = vec3(-s, -t, -1.0);
  dir = normalize(dir);
  float e = dir.y;
  float up = max(e, 0.0);

  vec3 zenith = vec3(0.16, 0.34, 0.68);
  vec3 sky = mix(uHorizon, zenith, pow(up, 0.42));
  // A slightly brighter, whiter band just above the horizon.
  sky = mix(sky, vec3(0.82, 0.87, 0.92), exp(-up * 28.0) * 0.35);

  float mu = max(dot(dir, uSunDir), 0.0);
  vec3 warm = vec3(1.0, 0.93, 0.78);
  sky += warm * (pow(mu, 8.0) * 0.16 + pow(mu, 90.0) * 0.30);

  if (e > 0.004) {
    vec2 p = (dir.xz * (1200.0 / e)) / 1500.0;
    float n = fbm(p + vec2(3.1, 7.7));
    float cover = smoothstep(0.50, 0.78, n);
    // Thicker in the middle: darker, greyer undersides.
    float thick = smoothstep(0.62, 0.95, n);
    vec3 cloud = mix(vec3(0.97, 0.97, 0.98), vec3(0.66, 0.70, 0.77), thick * 0.8);
    // Edges toward the sun catch the light.
    cloud += warm * pow(mu, 6.0) * 0.18 * (1.0 - thick);
    // Into the haze toward the horizon.
    sky = mix(sky, cloud, cover * smoothstep(0.015, 0.22, e) * 0.92);
  }
  // Below the horizon there is only haze (and the ground covers most of it).
  if (e < 0.0) sky = uHorizon;
  outColor = vec4(min(sky, vec3(1.0)), 1.0);
}`;

const SKY_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
uniform mat4 uInvViewProj;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform samplerCube uSky;
out vec4 outColor;
void main() {
  vec4 far = uInvViewProj * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 dir = normalize(far.xyz / far.w - uCamPos);
  vec3 sky = texture(uSky, dir).rgb;
  // The sun disc per pixel, so its edge stays sharp at any texture size. Over
  // the clouds: a real one burns through a thin layer.
  if (dir.y > 0.0) sky += vec3(1.0, 0.93, 0.78) * 2.0 * smoothstep(0.99955, 0.99975, dot(dir, uSunDir));
  outColor = vec4(min(sky, vec3(1.0)), 1.0);
}`;

/** Toward the sun, in render space (x east, y up, z south). About 55 degrees up. */
const SUN_DIR: [number, number, number] = [0.42, 0.82, 0.39];

const SKY_HORIZON: [number, number, number] = [0.68, 0.78, 0.86];

/** Light and air. Every flat map shares the first; a mountain map brings its own. */
interface Outdoors {
  sun: [number, number, number];
  haze: [number, number, number];
  fogDensity: number;
  near: number;
  far: number;
}
const FIELD: Outdoors = { sun: SUN_DIR, haze: SKY_HORIZON, fogDensity: 0.0035, near: 0.05, far: 900 };

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('could not create shader');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(`shader: ${gl.getShaderInfoLog(sh) ?? 'unknown'}`);
  }
  return sh;
}

interface Batch {
  vao: WebGLVertexArrayObject;
  count: number;
}

export interface CameraConfig {
  /** Vertical field of view, degrees. FPV cameras are wide. */
  fovDeg: number;
  /** Uptilt, degrees. Every racing pilot flies with some. */
  tiltDeg: number;
}

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  // 75 degrees vertical is about 120 horizontal at 16:9. Real FPV lenses are
  // wider still, but they are also strongly barrel-distorted, and a rectilinear
  // projection at that angle stretches the edges into something no camera
  // produces. Matching the lens properly is a later job; this at least does not
  // lie about the middle of the frame.
  readonly camera: CameraConfig = { fovDeg: 75, tiltDeg: 25 };
  /** Milliseconds spent in the last draw, exponentially averaged. */
  frameCostMs = 0;
  readonly motionBlur: MotionBlurConfig = { shutterMs: 0, rotation: 0.35, maxFrac: 0.08 };
  /** Set if the blur's render targets could not be made; the view then draws unblurred. */
  blurUnsupported = '';
  /** Whether the last frame went through the blur pass. */
  lastFrameBlurred = false;

  private gl: WebGL2RenderingContext;
  /** For a live view: when to draw the next frame. render() itself always draws. */
  readonly pacer: FramePacer<WebGLSync>;
  private program: WebGLProgram;
  private uViewProj: WebGLUniformLocation;
  private uCamPos: WebGLUniformLocation;
  private uLightDir: WebGLUniformLocation;
  private uFogColor: WebGLUniformLocation;
  private uFogDensity: WebGLUniformLocation;
  private uUnlit: WebGLUniformLocation;
  private uTint: WebGLUniformLocation;
  private scene: Batch | null = null;
  private skyProg: {
    prog: WebGLProgram;
    uInvViewProj: WebGLUniformLocation;
    uCamPos: WebGLUniformLocation;
    uSunDir: WebGLUniformLocation;
    uSky: WebGLUniformLocation;
  };
  private skyCube: WebGLTexture;
  private outdoors: Outdoors = FIELD;
  /** The mountains, on a map that has them. */
  terrain: TerrainView | null = null;
  private terrainSize = 0;
  private shifted: Mat4 = mat4();
  /** Index count of the active checkpoint marker; 0 when there is none. */
  get markerTriangleCount(): number {
    return this.marker?.count ?? 0;
  }

  /** Rebuilt when the active checkpoint changes, not per frame. */
  private marker: Batch | null = null;
  private markerVbo: WebGLBuffer | null = null;
  private markerEbo: WebGLBuffer | null = null;
  private markerKey = '';
  private markerCp: Checkpoint | null = null;
  private routeAhead: readonly Checkpoint[] = [];

  private proj: Mat4 = mat4();
  private view: Mat4 = mat4();
  private viewProj: Mat4 = mat4();
  private fwdBody: Vec3 = vec3();
  private upBody: Vec3 = vec3();
  private rightBody: Vec3 = vec3();
  private fwdW: Vec3 = vec3();
  private upW: Vec3 = vec3();
  private rightW: Vec3 = vec3();
  private openView: Mat4 = mat4();
  private openViewProj: Mat4 = mat4();
  private invViewProj: Mat4 = mat4();
  private axis: Vec3 = vec3();
  private tmpA: Vec3 = vec3();
  private tmpF: Vec3 = vec3();
  private tmpU: Vec3 = vec3();
  private tmpR: Vec3 = vec3();

  private post: {
    prog: WebGLProgram;
    uColor: WebGLUniformLocation;
    uDepth: WebGLUniformLocation;
    uInvViewProj: WebGLUniformLocation;
    uOpenViewProj: WebGLUniformLocation;
    uRes: WebGLUniformLocation;
    uMaxPx: WebGLUniformLocation;
    uDebug: WebGLUniformLocation;
  } | null = null;
  private targets: PostTargets | null = null;
  private emptyVao: WebGLVertexArrayObject | null = null;

  /**
   * Draw at this size instead of the canvas's size on the page. For the replay
   * renderer, whose canvas is never on the page.
   */
  fixedSize: { w: number; h: number } | null = null;

  /** `keepFrame` keeps the last frame readable after drawing (for copying it into a video). */
  constructor(canvas: HTMLCanvasElement, opts: { keepFrame?: boolean } = {}) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: true, depth: true, preserveDrawingBuffer: opts.keepFrame === true });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.pacer = new FramePacer(glFences(gl));

    const prog = gl.createProgram();
    if (!prog) throw new Error('could not create program');
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`link: ${gl.getProgramInfoLog(prog) ?? 'unknown'}`);
    }
    this.program = prog;

    const need = (n: string): WebGLUniformLocation => {
      const loc = gl.getUniformLocation(prog, n);
      if (!loc) throw new Error(`uniform ${n} missing`);
      return loc;
    };
    this.uViewProj = need('uViewProj');
    this.uCamPos = need('uCamPos');
    this.uLightDir = need('uLightDir');
    this.uFogColor = need('uFogColor');
    this.uFogDensity = need('uFogDensity');
    this.uUnlit = need('uUnlit');
    this.uTint = need('uTint');

    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(SKY_HORIZON[0], SKY_HORIZON[1], SKY_HORIZON[2], 1);

    this.emptyVao = gl.createVertexArray();
    const sky = gl.createProgram();
    if (!sky) throw new Error('could not create sky program');
    gl.attachShader(sky, compile(gl, gl.VERTEX_SHADER, SKY_VERT));
    gl.attachShader(sky, compile(gl, gl.FRAGMENT_SHADER, SKY_FRAG));
    gl.linkProgram(sky);
    if (!gl.getProgramParameter(sky, gl.LINK_STATUS)) {
      throw new Error(`sky link: ${gl.getProgramInfoLog(sky) ?? 'unknown'}`);
    }
    const skyNeed = (n: string): WebGLUniformLocation => {
      const loc = gl.getUniformLocation(sky, n);
      if (!loc) throw new Error(`sky uniform ${n} missing`);
      return loc;
    };
    this.skyProg = {
      prog: sky,
      uInvViewProj: skyNeed('uInvViewProj'),
      uCamPos: skyNeed('uCamPos'),
      uSunDir: skyNeed('uSunDir'),
      uSky: skyNeed('uSky'),
    };
    this.skyCube = this.bakeSky();
  }

  /**
   * Mark the next checkpoint, on the checkpoint itself.
   *
   * A first version floated an arrowhead above it, and a pilot's verdict was
   * that it was unclear — which it was: a shape hanging in the air names no
   * gate, shows no aperture and gives no direction. This outlines the hole you
   * are meant to fly through and puts an arrow through it pointing the way,
   * so the marker *is* the instruction.
   *
   * Built in world space, so it needs no model matrix. Rebuilt only when the
   * checkpoint changes — a few times a lap, not sixty times a second.
   */
  setNextCheckpoint(cp: Checkpoint | null, ahead: readonly Checkpoint[] = []): void {
    const key = cp === null ? '' : JSON.stringify(ahead.length > 0 ? ahead : cp);
    if (key === this.markerKey) return;
    this.markerKey = key;
    this.markerCp = cp;
    // Arrows are drawn for where the camera is, so render() makes them.
    this.routeAhead = ahead;
    if (ahead.length > 0) return;
    if (cp === null) {
      this.marker = null;
      return;
    }
    this.uploadMarker(cp.kind === 'flag' ? buildFlagMarker(cp) : buildGateMarker(cp));
  }

  /**
   * One buffer, re-filled. Creating a fresh VAO per checkpoint would leak one
   * per gate for the length of a session.
   */
  /**
   * Which side of the next checkpoint the quad is on.
   *
   * A method rather than three lines inline so the checks can ask it without a
   * camera and a pixel count — and the vertical term matters: for a cube's
   * floors dirN and dirE are both zero, so the horizontal dot product is
   * identically zero and the tint would sit on the boundary, saying nothing
   * about the one checkpoint where the side you are on means above or below.
   */
  markerTint(cp: Checkpoint, sim: FlightSim): 'green' | 'red' {
    // An arrow has no wrong side.
    if (cp.kind === 'gate' && cp.within) return 'green';
    const up = cp.kind === 'gate' ? cp.up : cp.height;
    const dU = cp.kind === 'gate' ? (cp.dirU ?? 0) : 0;
    const ahead =
      (sim.pos.x - cp.north) * cp.dirN +
      (sim.pos.y - cp.east) * cp.dirE +
      (-sim.pos.z - up) * dU;
    return ahead < 0 ? 'green' : 'red';
  }

  private uploadMarker(data: MeshData): void {
    const gl = this.gl;
    if (!this.marker) {
      const vao = gl.createVertexArray();
      this.markerVbo = gl.createBuffer();
      this.markerEbo = gl.createBuffer();
      if (!vao || !this.markerVbo || !this.markerEbo) return;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.markerVbo);
      const stride = FLOATS_PER_VERTEX * 4;
      for (const [loc, size, off] of [
        [0, 3, 0],
        [1, 3, 12],
        [2, 3, 24],
      ] as [number, number, number][]) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.markerEbo);
      gl.bindVertexArray(null);
      this.marker = { vao, count: 0 };
    }
    gl.bindVertexArray(this.marker.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.markerVbo);
    gl.bufferData(gl.ARRAY_BUFFER, data.vertices, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.markerEbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.DYNAMIC_DRAW);
    gl.bindVertexArray(null);
    this.marker.count = data.indices.length;
  }

  private upload(data: MeshData): Batch {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('could not create VAO');
    gl.bindVertexArray(vao);

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data.vertices, gl.STATIC_DRAW);
    const stride = FLOATS_PER_VERTEX * 4;
    for (const [loc, size, offset] of [
      [0, 3, 0],
      [1, 3, 12],
      [2, 3, 24],
    ] as [number, number, number][]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
    }

    const ebo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, count: data.indices.length };
  }

  /** Builds the mesh and returns the collision volumes that came with it. */
  loadTrack(track: Track): Obstacle[] {
    const m = new MeshBuilder();
    const obstacles: Obstacle[] = [];
    track.build(m, obstacles);
    this.scene = this.upload(m.build());

    this.terrain?.dispose();
    this.terrain = null;
    const mountains = track.mountains?.();
    const out: Outdoors = mountains
      ? { sun: mountains.sun, haze: mountains.haze, fogDensity: 0.0003, near: 0.1, far: 16000 }
      : FIELD;
    if (mountains) {
      this.terrain = new TerrainView(this.gl, mountains.world, mountains.smoke);
      this.terrainSize = mountains.world.terrain.size;
      this.ease = 1;
      this.slow = 16;
      this.easeAt = performance.now() + 1000;
    }
    if (out !== this.outdoors) {
      this.outdoors = out;
      this.gl.deleteTexture(this.skyCube);
      this.skyCube = this.bakeSky();
    }
    return obstacles;
  }

  /** Share of full resolution the mountains are drawn at. */
  private ease = 1;
  private easeAt = 0;
  private lastFrameAt = 0;
  private slow = 0;
  /**
   * The mountains fill the screen with work, and a phone may not keep up. Two
   * seconds of slow frames take the resolution down a step; a smooth view a little
   * soft is a better thing to fly by than a sharp one that stutters. Flat maps
   * always get 1.
   */
  private easeOff(now: number): number {
    if (!this.terrain || this.fixedSize) return 1;
    const dt = now - this.lastFrameAt;
    this.lastFrameAt = now;
    // Long gaps are a hidden tab or a map loading, not a slow picture.
    if (dt < 250) this.slow += (dt - this.slow) * 0.05;
    if (now - this.easeAt > 2000) {
      this.easeAt = now;
      if (this.slow > 24 && this.ease > 0.5) {
        this.ease = Math.max(0.5, this.ease * 0.82);
        this.slow = 16;
      }
    }
    return this.ease;
  }

  /** Draw one frame from the simulator's current state. */
  render(sim: FlightSim): void {
    const t0 = performance.now();
    const gl = this.gl;
    const canvas = this.canvas;

    const dpr = Math.min(globalThis.devicePixelRatio || 1, 2) * this.easeOff(t0);
    const w = this.fixedSize?.w ?? Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = this.fixedSize?.h ?? Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    // Camera basis in the body frame, including the uptilt every FPV pilot
    // flies with: the camera looks above the direction of travel, which is why
    // a quad appears to fly nose-down on the screen.
    const tilt = (this.camera.tiltDeg * Math.PI) / 180;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    this.fwdBody.x = ct;
    this.fwdBody.y = 0;
    this.fwdBody.z = -st;
    // Rotating body up (0,0,-1) about the body's right axis by the tilt gives
    // (-sin t, 0, -cos t). The sign of that first term is not optional: with
    // +sin t the basis is not orthogonal — forward dot up came to 0.766 at 25
    // degrees — and a skewed basis makes a skewed view matrix, which shows up
    // as a horizon in the wrong place and vertical posts that lean.
    this.upBody.x = -st;
    this.upBody.y = 0;
    this.upBody.z = -ct;
    this.rightBody.x = 0;
    this.rightBody.y = 1;
    this.rightBody.z = 0;

    rotateBodyToWorld(this.fwdW, sim.q, this.fwdBody);
    rotateBodyToWorld(this.upW, sim.q, this.upBody);
    rotateBodyToWorld(this.rightW, sim.q, this.rightBody);

    // NED to render, at the boundary and nowhere else.
    const ex = sim.pos.y;
    const ey = -sim.pos.z;
    const ez = -sim.pos.x;

    perspective(this.proj, (this.camera.fovDeg * Math.PI) / 180, w / h, this.outdoors.near, this.outdoors.far);
    this.viewFrom(this.view, ex, ey, ez, this.rightW, this.upW, this.fwdW);
    multiply(this.viewProj, this.proj, this.view);

    const blur = this.motionBlur.shutterMs > 0 && !this.blurUnsupported && this.ensureTargets(w, h);
    this.lastFrameBlurred = blur;
    if (blur) {
      this.openCamera(sim, ex, ey, ez);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets!.msFbo);
    }
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uViewProj, false, this.viewProj);
    gl.uniform3f(this.uCamPos, ex, ey, ez);
    const { sun, haze } = this.outdoors;
    gl.uniform3f(this.uLightDir, sun[0], sun[1], sun[2]);
    gl.uniform3f(this.uFogColor, haze[0], haze[1], haze[2]);
    gl.uniform1f(this.uFogDensity, this.outdoors.fogDensity);
    gl.uniform3f(this.uTint, 1, 1, 1);

    // Sky first, with no depth test or writes, so everything draws over it.
    // The depth buffer keeps its clear value there, which the blur reads as
    // infinitely far: the sky smears only when the camera turns.
    invert(this.invViewProj, this.viewProj);
    const sk = this.skyProg;
    gl.useProgram(sk.prog);
    gl.uniformMatrix4fv(sk.uInvViewProj, false, this.invViewProj);
    gl.uniform3f(sk.uCamPos, ex, ey, ez);
    gl.uniform3f(sk.uSunDir, sun[0], sun[1], sun[2]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.skyCube);
    gl.uniform1i(sk.uSky, 0);
    gl.depthMask(false);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, null);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.useProgram(this.program);

    // Which copy of a repeating world the camera is in.
    let copyX = 0;
    let copyZ = 0;
    if (this.terrain) {
      this.terrain.draw(this.viewProj, [ex, ey, ez], sun, haze, this.skyCube, sim.clock);
      gl.useProgram(this.program);
      // Buildings stand in one copy of the repeating world: draw them at the nearest.
      const L = this.terrainSize;
      copyX = Math.round((ex - L / 2) / L) * L;
      copyZ = Math.round((ez + L / 2) / L) * L;
      this.shifted.set(this.viewProj);
      for (let i = 0; i < 4; i++) this.shifted[12 + i]! += this.viewProj[i]! * copyX + this.viewProj[8 + i]! * copyZ;
      gl.uniformMatrix4fv(this.uViewProj, false, this.shifted);
      gl.uniform3f(this.uCamPos, ex - copyX, ey, ez - copyZ);
    }

    if (this.scene && this.scene.count > 0) {
      gl.uniform1f(this.uUnlit, 0);
      gl.bindVertexArray(this.scene.vao);
      gl.drawElements(gl.TRIANGLES, this.scene.count, gl.UNSIGNED_INT, 0);
    }

    // The blur goes between the scene and the marker, so the marker (a HUD
    // element in world space) stays sharp, as the OSD over the canvas does.
    if (blur) this.blurPass(w, h);

    // The next-checkpoint marker, folded into its own matrix. Unlit and drawn
    // without fog so it stays readable from the far end of the course, which is
    // exactly where a pilot needs it.
    if (this.routeAhead.length > 0) this.uploadMarker(buildRouteArrows(this.routeAhead, [ex - copyX, ey, ez - copyZ]));
    if (this.marker && this.marker.count > 0 && this.markerCp) {
      // Green from the side you are meant to take it from, red from the other.
      // The marker geometry is drawn in white and tinted here, so telling a
      // pilot they are on the wrong side costs a uniform rather than a rebuilt
      // mesh every frame.
      const cp = this.markerCp;
      if (this.markerTint(cp, sim) === 'green') gl.uniform3f(this.uTint, 0.16, 1.0, 0.42);
      else gl.uniform3f(this.uTint, 1.0, 0.24, 0.24);

      gl.uniform1f(this.uUnlit, 1);
      gl.disable(gl.DEPTH_TEST);
      gl.bindVertexArray(this.marker.vao);
      gl.drawElements(gl.TRIANGLES, this.marker.count, gl.UNSIGNED_INT, 0);
      gl.enable(gl.DEPTH_TEST);
      gl.uniform3f(this.uTint, 1, 1, 1);
    }
    gl.bindVertexArray(null);

    const dt = performance.now() - t0;
    this.frameCostMs += (dt - this.frameCostMs) * 0.05;
  }

  /** Draw the constant sky into a cube map, once. 1024 a face, or the most the GPU allows. */
  private bakeSky(): WebGLTexture {
    const gl = this.gl;
    const size = Math.min(1024, gl.getParameter(gl.MAX_CUBE_MAP_TEXTURE_SIZE) as number);
    const prog = gl.createProgram();
    if (!prog) throw new Error('could not create sky bake program');
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, SKY_VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, SKY_BAKE_FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`sky bake link: ${gl.getProgramInfoLog(prog) ?? 'unknown'}`);
    }
    const cube = gl.createTexture();
    if (!cube) throw new Error('could not create sky texture');
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, cube);
    for (let f = 0; f < 6; f++) {
      gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.useProgram(prog);
    const { sun, haze } = this.outdoors;
    gl.uniform3f(gl.getUniformLocation(prog, 'uSunDir'), sun[0], sun[1], sun[2]);
    gl.uniform3f(gl.getUniformLocation(prog, 'uHorizon'), haze[0], haze[1], haze[2]);
    const uFace = gl.getUniformLocation(prog, 'uFace');
    gl.viewport(0, 0, size, size);
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(this.emptyVao);
    for (let f = 0; f < 6; f++) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, cube, 0);
      gl.uniform1i(uFace, f);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindVertexArray(null);
    gl.enable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, null);
    gl.deleteProgram(prog);
    return cube;
  }

  /** View matrix from a camera basis given in NED, converted at the boundary as everywhere here. */
  private viewFrom(out: Mat4, ex: number, ey: number, ez: number, r: Vec3, u: Vec3, f: Vec3): void {
    viewFromBasis(out, ex, ey, ez, r.y, -r.z, -r.x, u.y, -u.z, -u.x, f.y, -f.z, -f.x);
  }

  /**
   * The camera when the shutter opened, one exposure ago: back along the
   * velocity, and the body rotation undone. Body to world then was
   * R(now) * exp(-[omega] T), so each body-frame camera axis is turned about
   * omega by -|omega| T before going to the world. Exact for a constant rate,
   * which over a few milliseconds it is.
   */
  private openCamera(sim: FlightSim, ex: number, ey: number, ez: number): void {
    const T = this.motionBlur.shutterMs / 1000;
    const k = Math.max(0, Math.min(1, this.motionBlur.rotation));
    const wx = sim.omega.x * k;
    const wy = sim.omega.y * k;
    const wz = sim.omega.z * k;
    const wl = Math.hypot(wx, wy, wz);
    const ang = -wl * T;
    const ax = this.axis;
    if (wl > 1e-6) {
      ax.x = wx / wl;
      ax.y = wy / wl;
      ax.z = wz / wl;
    }
    const turn = (out: Vec3, v: Vec3): void => {
      if (wl <= 1e-6) {
        out.x = v.x;
        out.y = v.y;
        out.z = v.z;
      } else {
        // Rodrigues.
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const kd = (ax.x * v.x + ax.y * v.y + ax.z * v.z) * (1 - c);
        out.x = v.x * c + (ax.y * v.z - ax.z * v.y) * s + ax.x * kd;
        out.y = v.y * c + (ax.z * v.x - ax.x * v.z) * s + ax.y * kd;
        out.z = v.z * c + (ax.x * v.y - ax.y * v.x) * s + ax.z * kd;
      }
      rotateBodyToWorld(this.tmpA, sim.q, out);
      out.x = this.tmpA.x;
      out.y = this.tmpA.y;
      out.z = this.tmpA.z;
    };
    turn(this.tmpF, this.fwdBody);
    turn(this.tmpU, this.upBody);
    turn(this.tmpR, this.rightBody);
    // NED velocity to render: east, up, -north.
    this.viewFrom(
      this.openView,
      ex - sim.vel.y * T,
      ey + sim.vel.z * T,
      ez + sim.vel.x * T,
      this.tmpR,
      this.tmpU,
      this.tmpF,
    );
    multiply(this.openViewProj, this.proj, this.openView);
  }

  /** Multisampled scene target, resolved into textures the blur can read. Rebuilt on resize. */
  private ensureTargets(w: number, h: number): boolean {
    const gl = this.gl;
    if (this.targets && this.targets.w === w && this.targets.h === h) return true;
    this.dropTargets();
    try {
      if (!this.post) this.post = this.buildPost();
      const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) as number);
      const msFbo = gl.createFramebuffer()!;
      const msColor = gl.createRenderbuffer()!;
      const msDepth = gl.createRenderbuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, msFbo);
      gl.bindRenderbuffer(gl.RENDERBUFFER, msColor);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, msColor);
      gl.bindRenderbuffer(gl.RENDERBUFFER, msDepth);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, msDepth);
      const msOk = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;

      const tex = (internal: number, format: number, type: number): WebGLTexture => {
        const t = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
        // Nearest on both: depth cannot be filtered, and the streak samples
        // land between texels anyway.
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return t;
      };
      const color = tex(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
      const depth = tex(gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT);
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      this.targets = { w, h, msFbo, msColor, msDepth, fbo, color, depth };
      if (!msOk || !ok) throw new Error('motion blur framebuffer incomplete');
      return true;
    } catch (e) {
      this.dropTargets();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.blurUnsupported = e instanceof Error ? e.message : String(e);
      return false;
    }
  }

  private dropTargets(): void {
    const t = this.targets;
    if (!t) return;
    const gl = this.gl;
    gl.deleteFramebuffer(t.msFbo);
    gl.deleteFramebuffer(t.fbo);
    gl.deleteRenderbuffer(t.msColor);
    gl.deleteRenderbuffer(t.msDepth);
    gl.deleteTexture(t.color);
    gl.deleteTexture(t.depth);
    this.targets = null;
  }

  private buildPost(): NonNullable<Renderer['post']> {
    const gl = this.gl;
    const prog = gl.createProgram();
    if (!prog) throw new Error('could not create blur program');
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, POST_VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, POST_FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`blur link: ${gl.getProgramInfoLog(prog) ?? 'unknown'}`);
    }
    const need = (n: string): WebGLUniformLocation => {
      const loc = gl.getUniformLocation(prog, n);
      if (!loc) throw new Error(`blur uniform ${n} missing`);
      return loc;
    };
    return {
      prog,
      uColor: need('uColor'),
      uDepth: need('uDepth'),
      uInvViewProj: need('uInvViewProj'),
      uOpenViewProj: need('uOpenViewProj'),
      uRes: need('uRes'),
      uMaxPx: need('uMaxPx'),
      uDebug: need('uDebug'),
    };
  }

  /** Resolve the multisampled scene, then draw it to the canvas through the blur. */
  private blurPass(w: number, h: number): void {
    const gl = this.gl;
    const t = this.targets!;
    const p = this.post!;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.msFbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.fbo);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);

    invert(this.invViewProj, this.viewProj);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(p.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.color);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, t.depth);
    gl.uniform1i(p.uColor, 0);
    gl.uniform1i(p.uDepth, 1);
    gl.uniformMatrix4fv(p.uInvViewProj, false, this.invViewProj);
    gl.uniformMatrix4fv(p.uOpenViewProj, false, this.openViewProj);
    gl.uniform2f(p.uRes, w, h);
    gl.uniform1f(p.uMaxPx, Math.max(1, this.motionBlur.maxFrac * h));
    gl.uniform1f(p.uDebug, this.motionBlur.debugStreak ? 1 : 0);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.enable(gl.DEPTH_TEST);
    // Back to the scene program for the marker.
    gl.useProgram(this.program);
  }
}

// White, because the colour comes from uTint at draw time — green when the
// pilot is on the right side of the checkpoint, red when they are not.
const MARK: [number, number, number] = [1, 1, 1];
const MARK_DIM: [number, number, number] = [0.55, 0.55, 0.55];

/** A flat bar between two world points, facing the viewer well enough. */
function bar(
  m: MeshBuilder,
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  w: number,
  colour: readonly [number, number, number],
): void {
  const dx = b[0]! - a[0]!;
  const dy = b[1]! - a[1]!;
  const dz = b[2]! - a[2]!;
  const len = Math.hypot(dx, dy, dz) || 1;
  // Any perpendicular will do; prefer one that is not nearly parallel to up.
  let px = -dz / len;
  let py = 0;
  let pz = dx / len;
  if (Math.hypot(px, pz) < 0.1) {
    px = 1;
    py = 0;
    pz = 0;
  }
  const nx = px * w;
  const ny = py * w;
  const nz = pz * w;
  m.quadColored(
    [a[0]! - nx, a[1]! - ny, a[2]! - nz],
    [b[0]! - nx, b[1]! - ny, b[2]! - nz],
    [b[0]! + nx, b[1]! + ny, b[2]! + nz],
    [a[0]! + nx, a[1]! + ny, a[2]! + nz],
    colour, colour, colour, colour,
  );
  // A second quad in the vertical plane, so the bar does not vanish edge-on.
  m.quadColored(
    [a[0]!, a[1]! - w, a[2]!],
    [b[0]!, b[1]! - w, b[2]!],
    [b[0]!, b[1]! + w, b[2]!],
    [a[0]!, a[1]! + w, a[2]!],
    colour, colour, colour, colour,
  );
}

/**
 * The gate marker: the aperture outlined, with an arrow through it.
 *
 * A first version floated an arrowhead above the gate. A pilot's verdict was
 * that it was unclear, and it was — a shape in the air names no gate, shows no
 * aperture and gives no direction. This outlines the exact hole the timer will
 * accept and points an arrow the way it must be taken, so the marker is the
 * instruction rather than a hint at one.
 */
/**
 * Exported so the headless checks can measure it. The marker has to trace the
 * aperture it marks — that is the whole of what it promises — and the only way
 * to assert that without a GPU is to build the mesh and read its corners.
 */
export function buildGateMarker(gate: Gate): MeshData {
  const m = new MeshBuilder();
  // NED to render, and the gate's across-axis in render space.
  const cx = gate.east;
  const cz = -gate.north;
  // Across the aperture: perpendicular to the direction of travel, in the
  // ground plane. In NED that is (-dirE, dirN); converting to render, where
  // x = east and z = -north, gives (dirN, dirE). Getting these two the wrong
  // way round drew the frame across the direction of flight instead of across
  // the gate, which looked like a skewed sliver rather than a rectangle.
  // Both in-plane axes come from the shared helper, so a horizontal checkpoint
  // — the open top of a cube — traces a rectangle lying flat rather than a
  // frame standing on edge. NED to render on the way out: x = east, y = up,
  // z = -north.
  const [axN, ayN] = planeAxes(gate.dirN, gate.dirE, gate.dirU ?? 0);
  const ax: [number, number, number] = [axN[1], axN[2], -axN[0]];
  const ay: [number, number, number] = [ayN[1], ayN[2], -ayN[0]];
  const w = gate.halfWidth;
  const h = gate.halfHeight;
  const corner = (sx: number, sy: number): [number, number, number] => [
    cx + ax[0] * w * sx + ay[0] * h * sy,
    gate.up + ax[1] * w * sx + ay[1] * h * sy,
    cz + ax[2] * w * sx + ay[2] * h * sy,
  ];
  const t = 0.07;
  bar(m, corner(-1, -1), corner(1, -1), t, MARK);
  bar(m, corner(-1, 1), corner(1, 1), t, MARK);
  bar(m, corner(-1, -1), corner(-1, 1), t, MARK);
  bar(m, corner(1, -1), corner(1, 1), t, MARK);

  // No arrow. The frame plus its colour says everything the rule cares about —
  // this is the gate, and green means you are on the side you take it from.
  // An arrow through the aperture was large, cluttered the thing a pilot is
  // trying to aim at, and said what the colour now says more quietly.
  return m.build();
}

/**
 * A long route's arrows: the next few, each hung over the valley at its point and
 * pointing the way on as a road sign does, up for straight ahead and leaning for a
 * turn. That is all there is. Frames and masts were tried and hid the view people
 * come here for (Gilboa, 2026-12-29).
 *
 * They face the camera (`eye`, render space) and keep a small steady size on the
 * screen, about 1/25 of its height: at their true size one half a kilometre off is
 * a speck. One counts from 170 m away and is gone by then, so none looms up.
 */
export function buildRouteArrows(ahead: readonly Checkpoint[], eye: readonly [number, number, number]): MeshData {
  const m = new MeshBuilder();
  // Farthest first, since nothing here hides anything else.
  for (let i = ahead.length - 2; i >= 0; i--) {
    const [cp, then] = [ahead[i]!, ahead[i + 1]!];
    if (cp.kind !== 'gate') continue;
    const { north, east, up } = cp;
    // The way to it from here, and from it to the next: the turn between them.
    const vn = north + eye[2];
    const ve = east - eye[0];
    const flat = Math.hypot(vn, ve) || 1;
    const [dn, de] = [vn / flat, ve / flat];
    const [n, e] = [then.north - north, then.east - east];
    const turn = Math.atan2(-n * de + e * dn, n * dn + e * de);
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    const size = Math.max(6, Math.hypot(flat, up - eye[1]) * ([0.034, 0.022, 0.015][i] ?? 0.015));
    const at = (x: number, y: number): [number, number, number] => {
      const [a, b] = [(x * c + y * s) * size, (y * c - x * s) * size];
      return [east + dn * a, up + 9 + size + b, -(north - de * a)];
    };
    // One stroke in the arrow's own plane, `w` to each side and as much past its ends.
    const stroke = (x0: number, y0: number, x1: number, y1: number, w: number, shade: number): void => {
      const l = Math.hypot(x1 - x0, y1 - y0);
      const [ux, uy] = [((x1 - x0) / l) * w, ((y1 - y0) / l) * w];
      const col: [number, number, number] = [shade, shade, shade];
      m.quadColored(at(x0 - ux - uy, y0 - uy + ux), at(x1 + ux - uy, y1 + uy + ux), at(x1 + ux + uy, y1 + uy - ux), at(x0 - ux + uy, y0 - uy - ux), col, col, col, col);
    };
    // A dark edge first, so it shows on snow as well as on forest.
    for (const [w, shade] of [[0.23, 0.06], [0.12, [1, 0.8, 0.65][i] ?? 0.65]] as const) {
      stroke(0, -0.85, 0, 0.7, w, shade);
      stroke(-0.62, 0.15, 0, 0.8, w, shade);
      stroke(0.62, 0.15, 0, 0.8, w, shade);
    }
  }
  return m.build();
}

/**
 * The flag marker: an arrow beside the pole, on the side you pass, pointing the
 * way you pass it.
 *
 * It was a circle on the ground with chevrons round it, which said "fly this
 * shape" when the shape was never the point — and a pilot reported it as
 * unclear and unpassable. One arrow says everything the rule cares about: this
 * side, this way.
 */
function buildFlagMarker(flag: Flag): MeshData {
  const m = new MeshBuilder();
  // Render direction of travel, and the across-axis on the passing side.
  const dx = flag.dirE;
  const dz = -flag.dirN;
  // Right of the direction of travel, in render space.
  const rx = flag.dirN;
  const rz = flag.dirE;
  // Near the pole whatever the zone's width: it marks the side to pass on.
  const off = Math.min(flag.passWidth * 0.6, 2.6) * flag.side;
  const cx = flag.east + rx * off;
  const cz = -flag.north + rz * off;
  const y = Math.max(2.0, flag.height * 0.75);

  // Small: it marks a side, it is not a runway.
  const tip: [number, number, number] = [cx + dx * 1.3, y, cz + dz * 1.3];
  const tail: [number, number, number] = [cx - dx * 1.3, y, cz - dz * 1.3];
  bar(m, tail, tip, 0.07, MARK_DIM);
  // A flag crossed either way gets a head at both ends.
  const heads: [[number, number, number], number][] = [[tip, 1]];
  if (flag.either) heads.push([tail, -1]);
  for (const [end, way] of heads) {
    for (const s of [-1, 1]) {
      const back: [number, number, number] = [
        end[0] - dx * 0.6 * way + rx * 0.45 * s,
        y,
        end[2] - dz * 0.6 * way + rz * 0.45 * s,
      ];
      bar(m, back, end, 0.07, MARK);
    }
  }
  return m.build();
}
