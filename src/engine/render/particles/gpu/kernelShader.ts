// Internal (ADR 0094, 0250, 0537): kernel programs as shaders. The kernel lowered to KSL (`render/shaderSource`)
// is `kernelKsl.ts`'s; here it is wrapped in each dialect's entry points, bindings and draw code: WGSL (WebGPU
// compute and draw) and GLSL ES 3.0 (the WebGL2 texture simulation and draw), so the built-in steps are written once.
import { LUT_SAMPLES, U, type KernelOutput, type KernelSystem } from "../../../scene/particleKernelProgram";
import { fl, shaderSource, type ShaderDialect } from "../../shaderSource/shaderSource";
import { kernelOutputKsl, kernelSimulationKsl } from "./kernelKsl";

/** `src` (KSL) in `dialect`. */
function ksl(src: string, dialect: ShaderDialect): string {
  return shaderSource(src).text(dialect);
}

// --- WGSL compute ---------------------------------------------------------------------------------------

export const WORKGROUP = 64;

/**
 * The WGSL compute shader for `kernel`. Bindings (group 0): ku (uniforms), ksrc (state read), kdst
 * (state write), kl (look-up table); kp (the event parent's state) when it has one; kdepth when it
 * collides with the depth buffer. The parent's space flag rides in `ku[flags].w`.
 */
export function wgslSimulation(kernel: KernelSystem, opts: { deadList?: boolean } = {}): string {
  const dead = !!opts.deadList && !kernel.event;
  const head = `
@group(0) @binding(0) var<storage, read> ku: array<vec4f>;
@group(0) @binding(1) var<storage, read> ksrc: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> kdst: array<vec4f>;
@group(0) @binding(3) var<storage, read> kl: array<vec4f>;
${kernel.event ? "@group(0) @binding(4) var<storage, read> kp: array<vec4f>;" : ""}
${kernel.depth ? "@group(0) @binding(5) var kdepth: texture_2d<f32>;" : ""}
${dead ? "@group(0) @binding(6) var<storage, read_write> kdead: array<i32>;\n@group(0) @binding(7) var<storage, read_write> kcount: array<atomic<i32>>;" : ""}
${kernel.trail ? `@group(0) @binding(8) var<storage, read_write> khist: array<vec4f>;\nfn k_trailWrite(i: u32) { khist[(u32(ku[${U.spawn}].w) % ${kernel.trail}u) * ${kernel.capacity}u + i] = vec4f(a0.xyz, a3.w); }\nfn k_trailShift(i: u32) {\n  let d = ku[${U.depth2}].yzw;\n  if (ku[${U.flags}].z < 0.5 || all(d == vec3f(0.0))) { return; }\n  for (var b = 0u; b < ${kernel.trail}u; b++) { let at = b * ${kernel.capacity}u + i; khist[at] = vec4f(khist[at].xyz - d, khist[at].w); }\n}` : ""}
fn k_lutAt(row: i32, i: i32) -> vec4f { return kl[row * ${LUT_SAMPLES} + i]; }
${kernel.event ? "fn k_par(i: i32, slot: i32) -> vec4f { return kp[i * 4 + slot]; }\nfn k_srcLife(j: i32) -> f32 { return ksrc[j * 4 + 1].w; }" : ""}
${kernel.depth ? "fn k_depthAt(x: i32, y: i32) -> f32 { return textureLoad(kdepth, vec2i(x, y), 0).r; }" : ""}
`;
  const main = `
@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * ${WORKGROUP}u;
  if (f32(i) >= ku[${U.spawn}].z) { return; }
  let b = i * 4u;
  a0 = ksrc[b];
  a1 = ksrc[b + 1u];
  a2 = ksrc[b + 2u];
  a3 = ksrc[b + 3u];
  k_idx = f32(i);
  k_rel = k_idx;
  k_sidx = k_idx;
  k_hasParent = 0.0;
  ${
    dead
      ? `let dying = a1.w < 0.0;
  k_run(0.0);
  if (dying) {
    let at = atomicAdd(&kcount[0], 1);
    kdead[at] = i32(i);
  }
  if (a1.w > 0.0) { atomicAdd(&kcount[1], 1); }`
      : kernel.event
        ? "k_run(k_spawnEvent());"
        : "k_run(k_spawnRing());"
  }
  kdst[b] = a0;
  kdst[b + 1u] = a1;
  kdst[b + 2u] = a2;
  kdst[b + 3u] = a3;
  ${kernel.trail ? "k_trailShift(i);\n  k_trailWrite(i);" : ""}
}
${dead ? spawnMain(kernel) : ""}`;
  return head + ksl(kernelSimulationKsl(kernel), "wgsl") + main;
}

/**
 * The dead list's spawn pass (ADR 0126): one invocation per particle this frame spawns, after the update
 * pass. Each pops a free slot (kcount[0] counts them, kdead holds them) and initialises it in the state
 * just written; when none is left the spawn is dropped. The seed hashes the spawn number, not the slot.
 */
const spawnMain = (kernel: KernelSystem): string => `
@compute @workgroup_size(${WORKGROUP})
fn spawn(@builtin(global_invocation_id) gid: vec3u) {
  let t = gid.x;
  if (f32(t) >= ku[${U.spawn}].y) { return; }
  let old = atomicSub(&kcount[0], 1);
  if (old <= 0) {
    atomicAdd(&kcount[0], 1);
    return;
  }
  let i = u32(kdead[old - 1]);
  let b = i * 4u;
  k_idx = f32(i);
  k_rel = f32(t);
  k_sidx = f32(t);
  k_hasParent = 0.0;
  k_run(1.0);
  if (a1.w <= 0.0) {
    // Born without a lifetime: marked finished, so the next update pass frees the slot (no push here,
    // where other invocations are popping).
    a1.w = -1e-20;
  } else {
    atomicAdd(&kcount[1], 1);
  }
  kdst[b] = a0;
  kdst[b + 1u] = a1;
  kdst[b + 2u] = a2;
  kdst[b + 3u] = a3;
  ${kernel.trail ? "k_trailWrite(i);" : ""}
}
`;

/**
 * Trails (ADR 0126), WebGL2: after the simulation pass, one pass copies each slot's position and seed into
 * this frame's block of the history texture (`STATE` width, `rows` per block, block `frame % points`).
 */
export const GLSL_TRAIL_HISTORY = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D ks0;
uniform highp sampler2D ks3;
uniform int yoff;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy) - ivec2(0, yoff);
  o = vec4(texelFetch(ks0, c, 0).xyz, texelFetch(ks3, c, 0).w);
}
`;

// --- GLSL ES 3.0 texture simulation ---------------------------------------------------------------------

/** Full-screen triangle for the simulation pass. */
export const GLSL_SIM_VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

/**
 * The GLSL ES 3.0 fragment shader for the texture simulation: one fragment per particle slot
 * (`slot = y × width + x`), four render targets (the four state vec4s).
 * Uniforms: ku[N], kw (texture width), ks0..ks3 (state read), kl (look-up table); kp0..kp3 and kpw
 * (the parent's state) with an event; kdepth with depth collision.
 */
export function glslSimulation(kernel: KernelSystem): string {
  const head = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform vec4 ku[${kernel.uniformVec4}];
uniform int kw;
uniform sampler2D ks0;
uniform sampler2D ks1;
uniform sampler2D ks2;
uniform sampler2D ks3;
uniform sampler2D kl;
${kernel.event ? "uniform sampler2D kp0;\nuniform sampler2D kp1;\nuniform sampler2D kp2;\nuniform sampler2D kp3;\nuniform int kpw;" : ""}
${kernel.depth ? "uniform sampler2D kdepth;" : ""}
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
layout(location = 3) out vec4 o3;
vec4 k_lutAt(int row, int i) { return texelFetch(kl, ivec2(i, row), 0); }
${
  kernel.event
    ? `vec4 k_par(int i, int slot) {
  ivec2 c = ivec2(i % kpw, i / kpw);
  if (slot == 0) { return texelFetch(kp0, c, 0); }
  if (slot == 1) { return texelFetch(kp1, c, 0); }
  if (slot == 2) { return texelFetch(kp2, c, 0); }
  return texelFetch(kp3, c, 0);
}
float k_srcLife(int j) { return texelFetch(ks1, ivec2(j % kw, j / kw), 0).w; }`
    : ""
}
${kernel.depth ? "float k_depthAt(int x, int y) { return texelFetch(kdepth, ivec2(x, y), 0).r; }" : ""}
`;
  const main = `
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  int i = c.y * kw + c.x;
  a0 = texelFetch(ks0, c, 0);
  a1 = texelFetch(ks1, c, 0);
  a2 = texelFetch(ks2, c, 0);
  a3 = texelFetch(ks3, c, 0);
  if (float(i) < ku[${U.spawn}].z) {
    k_idx = float(i);
    k_rel = k_idx;
    k_sidx = k_idx;
    k_hasParent = 0.0;
    ${kernel.event ? "k_run(k_spawnEvent());" : "k_run(k_spawnRing());"}
  }
  o0 = a0;
  o1 = a1;
  o2 = a2;
  o3 = a3;
}
`;
  return head + ksl(kernelSimulationKsl(kernel), "glsl") + main;
}

// --- drawing --------------------------------------------------------------------------------------------

/** What a draw needs to know about its output (the Babylon side passes it). */
export interface DrawShaderOptions {
  /** Read the depth texture in the fragment shader to fade particles near surfaces. */
  soft: boolean;
  /** Draw instance i as the slot in the sorted pairs' i-th entry (ADR 0126: `kidx`, texture width `kidxW` on GLSL). */
  sorted?: boolean;
  /**
   * Height fog (ADR 0126): the renderer's fragment declarations providing `mycoHeightFogFactor(p, eye)`
   * and `mycoApplyHeightFog(rgb, p, eye)` (Babylon's `heightFogShader`). Absent: no fog.
   */
  fog?: string;
  /**
   * The overdraw view (ADR 0674): the renderer's fragment declarations providing `mycoOverdrawOut(colour)`
   * (Babylon's `overdrawShader`), called last under `MYCO_OVERDRAW`. Absent: no overdraw output.
   */
  overdraw?: string;
  /**
   * Half resolution (ADR 0673): the draw renders into the camera's half-size target, so it tests its depth by hand
   * against the half-size scene depth bound as `kdepthTex` (size `ksoft.xy`; discarded when behind it; the soft fade
   * reads the same depth) and writes premultiplied colour (the target blends `ONE, ONE_MINUS_SRC_ALPHA`).
   */
  halfRes?: boolean;
}

/** Whether a draw's fragment shader reads the scene depth (`kdepthTex`, `ksoft`): soft particles, or half resolution (ADR 0673). */
export const drawReadsDepth = (opts: DrawShaderOptions): boolean => opts.soft || !!opts.halfRes;

/**
 * The fragment code that reads the scene depth (`read`, defining `scene`), then the half-res depth test and the soft
 * fade where the draw has them; empty for a draw that reads no depth.
 */
function depthCode(opts: DrawShaderOptions, read: string[], test: string, fade: string): string {
  if (!drawReadsDepth(opts)) return "";
  return [...read, ...(opts.halfRes ? [test] : []), ...(opts.soft ? [fade] : [])].join("\n  ");
}

/**
 * The output's vertex and fragment shaders for a Babylon `ShaderMaterial` (GLSL, in Babylon's
 * GLSL dialect: attributes and varyings, converted to ES 3.0 on WebGL2). The state comes from four
 * float textures (ks0..ks3, width kw), uniforms from `ku`, the look-up table from `kl`.
 */
export function glslDraw(kernel: KernelSystem, k: number, opts: DrawShaderOptions = { soft: false }): { vertex: string; fragment: string } {
  const out = kernel.outputs[k];
  const vertex = `precision highp float;
precision highp int;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 viewProjection;
uniform mat4 view;
uniform vec3 kcam;
uniform vec4 ku[${kernel.uniformVec4}];
uniform float kw;
uniform vec4 kdraw;
uniform vec4 kdraw3;
uniform vec4 kdraw4;
uniform highp sampler2D ks0;
uniform highp sampler2D ks1;
uniform highp sampler2D ks2;
uniform highp sampler2D ks3;
uniform highp sampler2D kl;
${opts.sorted ? "uniform highp sampler2D kidx;\nuniform float kidxW;" : ""}
varying vec2 vUV;
varying vec2 vUV2;
varying float vBlend;
varying vec4 vColor;
varying float vDepth;
varying vec3 vWorld;
varying vec3 vEye;
vec4 k_lutAt(int row, int i) { return texelFetch(kl, ivec2(i, row), 0); }
${ksl(kernelOutputKsl(out), "glsl")}
${ksl(ORIENT, "glsl")}
void main() {
  int i = gl_InstanceID;
  ${opts.sorted ? "int sw = int(kidxW);\n  i = int(texelFetch(kidx, ivec2(gl_InstanceID % sw, gl_InstanceID / sw), 0).g);" : ""}
  int w = int(kw);
  ivec2 c = ivec2(i % w, i / w);
  a0 = texelFetch(ks0, c, 0);
  a1 = texelFetch(ks1, c, 0);
  a2 = texelFetch(ks2, c, 0);
  a3 = texelFetch(ks3, c, 0);
  k_idx = float(i);
  k_outputStage();
  vec3 centre = k_orientCentre();
  float keep = k_drawLimit(centre, kcam, kdraw4, (viewProjection * vec4(centre, 1.0)).w);
  vec3 right = vec3(view[0][0], view[1][0], view[2][0]);
  vec3 up = vec3(view[0][1], view[1][1], view[2][1]);
  vec4 placed = k_orient(position, right, up, kcam, kdraw);
  placed.w *= keep;
  vColor = k_oColor;
  vec4 uvs = k_tileUV(uv, kdraw, kdraw3.x);
  vUV = uvs.xy;
  vUV2 = uvs.zw;
  vBlend = k_tileBlend(kdraw);
  vec4 clip = viewProjection * vec4(placed.xyz, 1.0);
  vDepth = clip.w;
  vWorld = placed.xyz;
  vEye = kcam;
  gl_Position = placed.w > 0.5 ? clip : vec4(0.0, 0.0, -2.0, 1.0);
}
`;
  const fragment = `precision highp float;
varying vec2 vUV;
varying vec2 vUV2;
varying float vBlend;
varying vec4 vColor;
varying float vDepth;
varying vec3 vWorld;
varying vec3 vEye;
uniform sampler2D ktex;
uniform vec4 kdraw2;
uniform vec4 klight;
${drawReadsDepth(opts) ? "uniform sampler2D kdepthTex;\nuniform vec4 ksoft;" : ""}
${opts.fog ?? ""}${opts.overdraw ? `\n${opts.overdraw}` : ""}
void main() {
  vec4 t = texture2D(ktex, vUV);
  if (kdraw2.x > 0.5) { t = mix(t, texture2D(ktex, vUV2), vBlend); }
  vec4 col = t * vColor;
  col.rgb *= klight.rgb; // ADR 0706: the light reaching a lit output, times its intensity
  ${depthCode(opts, ["vec2 suv = gl_FragCoord.xy / ksoft.xy;", "float scene = abs(texture2D(kdepthTex, suv).r);", "if (scene == 0.0) { scene = 1e9; }"], "if (vDepth > scene) { discard; }", "col.a *= clamp((scene - vDepth) / max(kdraw2.y, 0.0001), 0.0, 1.0);")}
  ${opts.fog ? FOG_GLSL : ""}
  ${opts.halfRes ? "col.rgb *= col.a; // half-res: premultiplied into its target (ADR 0673)" : "if (kdraw2.z > 0.5) { col.rgb *= col.a; }"}${opts.overdraw ? OVERDRAW_CALL : ""}
  gl_FragColor = col;
}
`;
  if (out.type === "trail") return { vertex: glslTrailVertex(kernel, out, opts), fragment };
  return { vertex, fragment };
}

/** Orientation and flipbook helpers for the draws (KSL; globals loaded). `kdraw`: mode, speed scale, length scale, tile columns; `kdraw3.x`: tile rows. */
const ORIENT = /* KSL */ `
FN(KV4, k_orient, KV3 corner, KV3 right0, KV3 up0, KV3 cam, KV4 draw) {
  VAR(KF, alive) = 0.0;
  if (a1.w > 0.0 && a0.w < a1.w) { alive = 1.0; }
  VAR(KV3, p) = a0.xyz;
  VAR(KV3, v) = a1.xyz * k_speedMod;
  if (ku[${U.flags}].z < 0.5) {
    p = k_xform(p);
    v = k_xformDir(v);
  }
  VAR(KF, size) = max(0.0, k_oSize);
  VAR(KF, mode) = draw.x;
  VAR(KF, co) = cos(a3.y);
  VAR(KF, sn) = sin(a3.y);
  VAR(KV2, q) = KV2(corner.x * co - corner.y * sn, corner.x * sn + corner.y * co);
  VAR(KV3, right) = right0;
  VAR(KV3, up) = up0;
  if (mode > 3.5) {
    // mesh: the model's vertex, scaled by size, turned about Y by rotation
    VAR(KV3, m) = KV3(corner.x * co + corner.z * sn, corner.y, -corner.x * sn + corner.z * co) * size;
    return KV4(p + m, alive);
  }
  if (mode > 2.5) {
    // vertical: faces the camera, turning only about Y
    up = KV3(0.0, 1.0, 0.0);
    VAR(KV3, toCam) = cam - p;
    right = normalize(cross(toCam, up) + KV3(0.000001, 0.0, 0.0)); // left-handed (ADR 0164): the camera's right
    return KV4(p + (right * q.x + up * q.y) * size, alive);
  }
  if (mode > 1.5) {
    // horizontal: flat in XZ
    return KV4(p + (KV3(1.0, 0.0, 0.0) * q.x + KV3(0.0, 0.0, 1.0) * q.y) * size, alive);
  }
  if (mode > 0.5) {
    // stretched along the velocity
    VAR(KF, speed) = length(v);
    VAR(KF, len) = size * draw.z + speed * draw.y;
    VAR(KV3, axis) = up0;
    if (speed > 0.000001) { axis = v / speed; }
    VAR(KV3, toCam) = normalize(cam - p);
    VAR(KV3, side) = cross(toCam, axis); // left-handed order (ADR 0164)
    VAR(KF, sl) = length(side);
    if (sl > 0.000001) { side = side / sl; } else { side = right0; }
    return KV4(p + side * corner.y * size - axis * (corner.x + 0.5) * len, alive);
  }
  return KV4(p + (right * q.x + up * q.y) * size, alive);
}
FN(KV3, k_orientCentre) {
  VAR(KV3, p) = a0.xyz;
  if (ku[${U.flags}].z < 0.5) { p = k_xform(p); }
  return p;
}
FN(KF, k_drawLimit, KV3 centre, KV3 cam, KV4 lim, KF clipW) {
  // ADR 0670 (camera fade, screen-size cap), after the output stage and before placing: lim holds the fade's near
  // and far (far 0: off), the cap as a fraction of the viewport's height (0: off) and the projection's y scale;
  // clipW is the centre's clip w (its view depth in perspective, 1 in orthographic). 0 when faded out (drawn as dead).
  VAR(KF, keep) = 1.0;
  if (lim.y > 0.0) {
    VAR(KF, f) = clamp((length(centre - cam) - lim.x) / max(lim.y - lim.x, 0.0001), 0.0, 1.0);
    f = f * f * (3.0 - 2.0 * f);
    k_oColor = KV4(k_oColor.xyz, k_oColor.w * f);
    if (f <= 0.0) { keep = 0.0; }
  }
  if (lim.z > 0.0 && lim.w > 0.0 && clipW > 0.0) {
    k_oSize = min(k_oSize, lim.z * 2.0 * clipW / lim.w);
  }
  return keep;
}
FN(KV4, k_tileUV, KV2 uv, KV4 draw, KF rows0) {
  VAR(KF, cols) = max(1.0, draw.w);
  VAR(KF, rows) = max(1.0, rows0);
  VAR(KF, n) = cols * rows;
  VAR(KF, whole) = floor(k_oTile);
  VAR(KF, t0) = whole - floor(whole / n) * n;
  VAR(KF, t1) = (t0 + 1.0) - floor((t0 + 1.0) / n) * n;
  VAR(KV2, a) = KV2((t0 - floor(t0 / cols) * cols + uv.x) / cols, (floor(t0 / cols) + uv.y) / rows);
  VAR(KV2, b) = KV2((t1 - floor(t1 / cols) * cols + uv.x) / cols, (floor(t1 / cols) + uv.y) / rows);
  return KV4(a, b);
}
FN(KF, k_tileBlend, KV4 draw) {
  return k_oTile - floor(k_oTile);
}
`;

/**
 * The output's shaders for a Babylon WGSL `ShaderMaterial` on WebGPU: the state from a storage
 * buffer (`ks`, interleaved vec4s), uniforms (`ku`) and the look-up table (`kl`) likewise.
 */
export function wgslDraw(kernel: KernelSystem, k: number, opts: DrawShaderOptions = { soft: false }): { vertex: string; fragment: string } {
  const out = kernel.outputs[k];
  const vertex = `
attribute position : vec3<f32>;
attribute uv : vec2<f32>;
uniform viewProjection : mat4x4<f32>;
uniform view : mat4x4<f32>;
uniform kcam : vec3<f32>;
uniform kdraw : vec4<f32>;
uniform kdraw3 : vec4<f32>;
uniform kdraw4 : vec4<f32>;
var<storage, read> ku : array<vec4<f32>>;
var<storage, read> ks : array<vec4<f32>>;
var<storage, read> kl : array<vec4<f32>>;
${opts.sorted ? "var<storage, read> kidx : array<vec2<f32>>;" : ""}
varying vUV : vec2<f32>;
varying vUV2 : vec2<f32>;
varying vBlend : f32;
varying vColor : vec4<f32>;
varying vDepth : f32;
varying vWorld : vec3<f32>;
varying vEye : vec3<f32>;
fn k_lutAt(row: i32, i: i32) -> vec4f { return kl[row * ${LUT_SAMPLES} + i]; }
${ksl(kernelOutputKsl(out), "wgsl")}
${ksl(ORIENT, "wgsl")}
@vertex
fn main(input : VertexInputs) -> FragmentInputs {
  let i = ${opts.sorted ? "u32(kidx[vertexInputs.instanceIndex].y)" : "vertexInputs.instanceIndex"};
  let b = i * 4u;
  a0 = ks[b];
  a1 = ks[b + 1u];
  a2 = ks[b + 2u];
  a3 = ks[b + 3u];
  k_idx = f32(i);
  k_outputStage();
  let centre = k_orientCentre();
  let keep = k_drawLimit(centre, uniforms.kcam, uniforms.kdraw4, (uniforms.viewProjection * vec4f(centre, 1.0)).w);
  let vw = uniforms.view;
  let right = vec3f(vw[0][0], vw[1][0], vw[2][0]);
  let up = vec3f(vw[0][1], vw[1][1], vw[2][1]);
  var placed = k_orient(vertexInputs.position, right, up, uniforms.kcam, uniforms.kdraw);
  placed.w = placed.w * keep;
  vertexOutputs.vColor = k_oColor;
  let uvs = k_tileUV(vertexInputs.uv, uniforms.kdraw, uniforms.kdraw3.x);
  vertexOutputs.vUV = uvs.xy;
  vertexOutputs.vUV2 = uvs.zw;
  vertexOutputs.vBlend = k_tileBlend(uniforms.kdraw);
  let clip = uniforms.viewProjection * vec4f(placed.xyz, 1.0);
  vertexOutputs.vDepth = clip.w;
  vertexOutputs.vWorld = placed.xyz;
  vertexOutputs.vEye = uniforms.kcam;
  vertexOutputs.position = select(vec4f(0.0, 0.0, -2.0, 1.0), clip, placed.w > 0.5);
}
`;
  const fragment = `
varying vUV : vec2<f32>;
varying vUV2 : vec2<f32>;
varying vBlend : f32;
varying vColor : vec4<f32>;
varying vDepth : f32;
varying vWorld : vec3<f32>;
varying vEye : vec3<f32>;
var ktex : texture_2d<f32>;
var ktexSampler : sampler;
uniform kdraw2 : vec4<f32>;
uniform klight : vec4<f32>;
${drawReadsDepth(opts) ? "var kdepthTex : texture_2d<f32>;\nuniform ksoft : vec4<f32>;" : ""}
${opts.fog ?? ""}${opts.overdraw ? `\n${opts.overdraw}` : ""}
@fragment
fn main(input : FragmentInputs) -> FragmentOutputs {
  var t = textureSample(ktex, ktexSampler, fragmentInputs.vUV);
  let t2 = textureSample(ktex, ktexSampler, fragmentInputs.vUV2);
  if (uniforms.kdraw2.x > 0.5) { t = mix(t, t2, fragmentInputs.vBlend); }
  var col = t * fragmentInputs.vColor;
  col = vec4f(col.rgb * uniforms.klight.rgb, col.a); // ADR 0706: the light reaching a lit output, times its intensity
  ${depthCode(
    opts,
    ["let dims = vec2f(textureDimensions(kdepthTex));", "let pc = vec2i(clamp(fragmentInputs.position.xy, vec2f(0.0), dims - 1.0));", "var scene = abs(textureLoad(kdepthTex, pc, 0).r);", "if (scene == 0.0) { scene = 1e9; }"],
    "if (fragmentInputs.vDepth > scene) { discard; }",
    "col.a = col.a * clamp((scene - fragmentInputs.vDepth) / max(uniforms.kdraw2.y, 0.0001), 0.0, 1.0);",
  )}
  ${opts.fog ? FOG_WGSL : ""}
  ${opts.halfRes ? "col = vec4f(col.rgb * col.a, col.a);" : "if (uniforms.kdraw2.z > 0.5) { col = vec4f(col.rgb * col.a, col.a); }"}${opts.overdraw ? OVERDRAW_CALL : ""}
  fragmentOutputs.color = col;
}
`;
  if (out.type === "trail") return { vertex: wgslTrailVertex(kernel, out, opts), fragment };
  return { vertex, fragment };
}

/** The overdraw view's output (ADR 0674), the same text in both languages. */
const OVERDRAW_CALL = "\n#ifdef MYCO_OVERDRAW\n  col = mycoOverdrawOut(col);\n#endif";
/** Height fog in the draws' fragment shaders: additive particles fade out (`kdraw2.w` 1), the rest mix towards the fog colour. */
const FOG_GLSL = `if (kdraw2.w > 0.5) { col.rgb *= 1.0 - mycoHeightFogFactor(vWorld, vEye); } else { col.rgb = mycoApplyHeightFog(col.rgb, vWorld, vEye); }`;
const FOG_WGSL = `if (uniforms.kdraw2.w > 0.5) { col = vec4f(col.rgb * (1.0 - mycoHeightFogFactor(fragmentInputs.vWorld, fragmentInputs.vEye)), col.a); } else { col = vec4f(mycoApplyHeightFog(col.rgb, fragmentInputs.vWorld, fragmentInputs.vEye), col.a); }`;

/**
 * The trail ribbon (ADR 0126) as KSL, after the particle (a0..a3) is loaded and its output stage run:
 * `k_hist(k)` reads the k-th newest history point (needs it defined per dialect). Finds how many points
 * belong to this particle (their tag is its seed; a binary search, the newest always does), clamps the
 * strip's point `pt` to them and places one side (`side` ±0.5) of the ribbon there, facing the camera.
 * Returns the world position, w 0 when nothing is drawn; `k_trailU` is how far along (0 at the head).
 */
const TRAIL = /* KSL */ `
GLOBAL(KF, k_trailU);
FN(KV3, k_trailWorld, KV3 p) {
  if (ku[${U.flags}].z < 0.5) { return k_xform(p); }
  return p;
}
FN(KV4, k_trail, KF pt, KF side, KF points, KI widthRow, KV3 cam, KV3 right0) {
  if (!(a1.w > 0.0 && a0.w < a1.w)) { return KV4(0.0, 0.0, 0.0, 0.0); }
  VAR(KF, lo) = 1.0;
  VAR(KF, hi) = points;
  for (VAR(KI, it) = 0; it < 7; it++) {
    if (lo >= hi) { break; }
    VAR(KF, mid) = floor((lo + hi + 1.0) * 0.5);
    if (k_hist(mid - 1.0).w == a3.w) { lo = mid; } else { hi = mid - 1.0; }
  }
  VAR(KF, n) = lo;
  if (n < 2.0) { return KV4(0.0, 0.0, 0.0, 0.0); }
  VAR(KF, k) = min(pt, n - 1.0);
  VAR(KV3, p) = k_trailWorld(k_hist(k).xyz);
  VAR(KV3, a) = k_trailWorld(k_hist(max(k - 1.0, 0.0)).xyz);
  VAR(KV3, b) = k_trailWorld(k_hist(min(k + 1.0, n - 1.0)).xyz);
  VAR(KV3, dir) = cross(cam - p, a - b); // left-handed order (ADR 0164)
  VAR(KF, len) = length(dir);
  VAR(KV3, across) = right0;
  if (len > 0.000000001) { across = dir / len; }
  k_trailU = k / (n - 1.0);
  VAR(KF, width) = max(0.0, k_oSize) * k_lut(widthRow, k_trailU).x;
  return KV4(p + across * side * width, 1.0);
}
`;

function glslTrailVertex(kernel: KernelSystem, out: KernelOutput, opts: DrawShaderOptions): string {
  const points = kernel.trail ?? 0;
  const rows = Math.ceil(kernel.capacity / Math.min(1024, kernel.capacity));
  return `precision highp float;
precision highp int;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 viewProjection;
uniform mat4 view;
uniform vec3 kcam;
uniform vec4 ku[${kernel.uniformVec4}];
uniform float kw;
uniform vec4 kdraw;
uniform vec4 kdraw3;
uniform vec4 kdraw4;
uniform vec4 ktrail;
uniform highp sampler2D ks0;
uniform highp sampler2D ks1;
uniform highp sampler2D ks2;
uniform highp sampler2D ks3;
uniform highp sampler2D kl;
uniform highp sampler2D khist;
${opts.sorted ? "uniform highp sampler2D kidx;\nuniform float kidxW;" : ""}
varying vec2 vUV;
varying vec2 vUV2;
varying float vBlend;
varying vec4 vColor;
varying float vDepth;
varying vec3 vWorld;
varying vec3 vEye;
int k_slot;
vec4 k_lutAt(int row, int i) { return texelFetch(kl, ivec2(i, row), 0); }
vec4 k_hist(float k) {
  int w = int(kw);
  float f = ktrail.x - k;
  int block = int(f - floor(f / ${fl(points)}) * ${fl(points)});
  return texelFetch(khist, ivec2(k_slot % w, block * ${rows} + k_slot / w), 0);
}
${ksl(kernelOutputKsl(out), "glsl")}
${ksl(ORIENT + TRAIL, "glsl")}
void main() {
  int i = gl_InstanceID;
  ${opts.sorted ? "int sw = int(kidxW);\n  i = int(texelFetch(kidx, ivec2(gl_InstanceID % sw, gl_InstanceID / sw), 0).g);" : ""}
  k_slot = i;
  int w = int(kw);
  ivec2 c = ivec2(i % w, i / w);
  a0 = texelFetch(ks0, c, 0);
  a1 = texelFetch(ks1, c, 0);
  a2 = texelFetch(ks2, c, 0);
  a3 = texelFetch(ks3, c, 0);
  k_idx = float(i);
  k_outputStage();
  vec3 centre = k_orientCentre();
  float keep = k_drawLimit(centre, kcam, kdraw4, (viewProjection * vec4(centre, 1.0)).w);
  vec3 right = vec3(view[0][0], view[1][0], view[2][0]);
  vec4 placed = k_trail(position.y, position.x, ${fl(points)}, int(ktrail.w), kcam, right);
  placed.w *= keep;
  vColor = k_oColor;
  vec4 uvs = k_tileUV(vec2(1.0 - k_trailU, uv.y), kdraw, kdraw3.x);
  vUV = uvs.xy;
  vUV2 = uvs.zw;
  vBlend = k_tileBlend(kdraw);
  vec4 clip = viewProjection * vec4(placed.xyz, 1.0);
  vDepth = clip.w;
  vWorld = placed.xyz;
  vEye = kcam;
  gl_Position = placed.w > 0.5 ? clip : vec4(0.0, 0.0, -2.0, 1.0);
}
`;
}

function wgslTrailVertex(kernel: KernelSystem, out: KernelOutput, opts: DrawShaderOptions): string {
  const points = kernel.trail ?? 0;
  return `
attribute position : vec3<f32>;
attribute uv : vec2<f32>;
uniform viewProjection : mat4x4<f32>;
uniform view : mat4x4<f32>;
uniform kcam : vec3<f32>;
uniform kdraw : vec4<f32>;
uniform kdraw3 : vec4<f32>;
uniform kdraw4 : vec4<f32>;
uniform ktrail : vec4<f32>;
var<storage, read> ku : array<vec4<f32>>;
var<storage, read> ks : array<vec4<f32>>;
var<storage, read> kl : array<vec4<f32>>;
var<storage, read> khist : array<vec4<f32>>;
${opts.sorted ? "var<storage, read> kidx : array<vec2<f32>>;" : ""}
varying vUV : vec2<f32>;
varying vUV2 : vec2<f32>;
varying vBlend : f32;
varying vColor : vec4<f32>;
varying vDepth : f32;
varying vWorld : vec3<f32>;
varying vEye : vec3<f32>;
var<private> k_slot : u32;
var<private> k_frame : f32;
fn k_lutAt(row: i32, i: i32) -> vec4f { return kl[row * ${LUT_SAMPLES} + i]; }
fn k_hist(k: f32) -> vec4f {
  let f = k_frame - k;
  let block = u32(f - floor(f / ${fl(points)}) * ${fl(points)});
  return khist[block * ${kernel.capacity}u + k_slot];
}
${ksl(kernelOutputKsl(out), "wgsl")}
${ksl(ORIENT + TRAIL, "wgsl")}
@vertex
fn main(input : VertexInputs) -> FragmentInputs {
  let i = ${opts.sorted ? "u32(kidx[vertexInputs.instanceIndex].y)" : "vertexInputs.instanceIndex"};
  k_slot = i;
  k_frame = uniforms.ktrail.x;
  let b = i * 4u;
  a0 = ks[b];
  a1 = ks[b + 1u];
  a2 = ks[b + 2u];
  a3 = ks[b + 3u];
  k_idx = f32(i);
  k_outputStage();
  let centre = k_orientCentre();
  let keep = k_drawLimit(centre, uniforms.kcam, uniforms.kdraw4, (uniforms.viewProjection * vec4f(centre, 1.0)).w);
  let vw = uniforms.view;
  let right = vec3f(vw[0][0], vw[1][0], vw[2][0]);
  var placed = k_trail(vertexInputs.position.y, vertexInputs.position.x, ${fl(points)}, i32(uniforms.ktrail.w), uniforms.kcam, right);
  placed.w = placed.w * keep;
  vertexOutputs.vColor = k_oColor;
  let uvs = k_tileUV(vec2f(1.0 - k_trailU, vertexInputs.uv.y), uniforms.kdraw, uniforms.kdraw3.x);
  vertexOutputs.vUV = uvs.xy;
  vertexOutputs.vUV2 = uvs.zw;
  vertexOutputs.vBlend = k_tileBlend(uniforms.kdraw);
  let clip = uniforms.viewProjection * vec4f(placed.xyz, 1.0);
  vertexOutputs.vDepth = clip.w;
  vertexOutputs.vWorld = placed.xyz;
  vertexOutputs.vEye = uniforms.kcam;
  vertexOutputs.position = select(vec4f(0.0, 0.0, -2.0, 1.0), clip, placed.w > 0.5);
}
`;
}

/**
 * Kernel particles drawn with a material asset (ADR 0126): code spliced into the material's own vertex
 * shader (Babylon's PBR shader, by a material plugin) that reads the particle from textures and places
 * the mesh's vertex. `definitions` goes at module scope; `update` where the shader has `positionUpdated`
 * (and `normalUpdated`, `uvUpdated`, `colorUpdated` under their defines), mesh world matrix identity.
 *
 * Textures: the state as four (kps0..kps3, `kpdraw3.y` wide) or, `interleaved`, one texture of four
 * texels per particle (kpst); the uniforms one row (kpu); the look-up table (kpl); the sorted pairs
 * (kpidx, `kpdraw3.z` wide) when `sorted`; a trail output's history (kphist: block b of the state
 * layout holds each slot's point b, as the GLSL trail draw reads it). Uniforms: `kpdraw` (mode, speed
 * scale, length scale, tile columns), `kpdraw3` (tile rows, state width, pairs width, unused), `kpcam`
 * (camera position), `kptrail` (trails: the frame, unused ×2, the width's look-up row).
 *
 * A trail output's mesh is the strip `KernelDraw` draws (x the side ±0.5, y the point index): each
 * vertex is placed on the ribbon through the particle's history (`k_trail`, ADR 0126), facing the camera.
 */
export function materialVertexCode(kernel: KernelSystem, k: number, dialect: ShaderDialect, opts: { sorted: boolean; interleaved: boolean }): { definitions: string; update: string; worldPos: string } {
  const out = kernel.outputs[k];
  const wgsl = dialect === "wgsl";
  const u = (name: string) => (wgsl ? `uniforms.${name}` : name);
  const trail = materialTrails(kernel, k);
  const points = fl(kernel.trail ?? 0);
  const rows = Math.ceil(kernel.capacity / Math.min(1024, kernel.capacity));
  // The trail history: the k-th newest point of slot `k_slot`.
  const hist = !trail
    ? ""
    : wgsl
      ? `var kphist: texture_2d<f32>;
var<private> k_slot: i32;
fn k_hist(k: f32) -> vec4f {
  let w = i32(${u("kpdraw3")}.y);
  let f = ${u("kptrail")}.x - k;
  let block = i32(f - floor(f / ${points}) * ${points});
  return textureLoad(kphist, vec2i(k_slot % w, block * ${rows} + k_slot / w), 0);
}`
      : `uniform highp sampler2D kphist;
int k_slot;
vec4 k_hist(float k) {
  int w = int(kpdraw3.y);
  float f = kptrail.x - k;
  int block = int(f - floor(f / ${points}) * ${points});
  return texelFetch(kphist, ivec2(k_slot % w, block * ${rows} + k_slot / w), 0);
}`;
  // The KSL helpers read uniforms as `ku[i]`; here they come from a texture row.
  const body = ksl(kernelOutputKsl(out) + ORIENT + (trail ? TRAIL : ""), dialect).replace(/\bku\[([^\]]+)\]/g, "k_u($1)");
  const state = stateFetch(dialect, opts.interleaved, wgsl ? `i32(${u("kpdraw3")}.y)` : "int(kpdraw3.y)");
  const textures = wgsl
    ? [...(opts.interleaved ? ["kpst"] : ["kps0", "kps1", "kps2", "kps3"]), "kpu", "kpl", ...(opts.sorted ? ["kpidx"] : [])].map((t) => `var ${t}: texture_2d<f32>;`).join("\n")
    : [...(opts.interleaved ? ["kpst"] : ["kps0", "kps1", "kps2", "kps3"]), "kpu", "kpl", ...(opts.sorted ? ["kpidx"] : [])].map((t) => `uniform highp sampler2D ${t};`).join("\n");
  const definitions = wgsl
    ? `${textures}
fn k_u(i: i32) -> vec4f { return textureLoad(kpu, vec2i(i, 0), 0); }
fn k_lutAt(row: i32, i: i32) -> vec4f { return textureLoad(kpl, vec2i(i, row), 0); }
${state}
${hist}
${body}
var<private> k_kpPos: vec3f;
var<private> k_kpNormal: vec3f;
var<private> k_kpUV: vec2f;
fn k_kpPlace(corner: vec3f, cornerNormal: vec3f, instance: u32) {
  var i = i32(instance);
  ${opts.sorted ? `let sw = i32(${u("kpdraw3")}.z);\n  i = i32(textureLoad(kpidx, vec2i(i % sw, i / sw), 0).y);` : ""}
  a0 = k_kpState(i, 0);
  a1 = k_kpState(i, 1);
  a2 = k_kpState(i, 2);
  a3 = k_kpState(i, 3);
  k_idx = f32(i);
  k_outputStage();
  let vw = scene.view;
  let right = vec3f(vw[0][0], vw[1][0], vw[2][0]);
  let up = vec3f(vw[0][1], vw[1][1], vw[2][1]);
  let p = k_orientCentre();
  ${
    trail
      ? `k_slot = i;
  let placed = k_trail(corner.y, corner.x, ${points}, i32(${u("kptrail")}.w), ${u("kpcam")}.xyz, right);
  k_kpPos = select(p, placed.xyz, placed.w > 0.5);
  k_kpNormal = normalize(${u("kpcam")}.xyz - k_kpPos + vec3f(0.0, 0.000001, 0.0));
  k_kpUV = k_tileUV(vec2f(1.0 - k_trailU, corner.x + 0.5), ${u("kpdraw")}, ${u("kpdraw3")}.x).xy;`
      : `let placed = k_orient(corner, right, up, ${u("kpcam")}.xyz, ${u("kpdraw")});
  k_kpPos = select(p, placed.xyz, placed.w > 0.5);
  let co = cos(a3.y);
  let sn = sin(a3.y);
  if (${u("kpdraw")}.x > 3.5) {
    k_kpNormal = vec3f(cornerNormal.x * co + cornerNormal.z * sn, cornerNormal.y, -cornerNormal.x * sn + cornerNormal.z * co);
  } else {
    k_kpNormal = normalize(${u("kpcam")}.xyz - p + vec3f(0.0, 0.000001, 0.0));
  }
  k_kpUV = k_tileUV(corner.xy + vec2f(0.5), ${u("kpdraw")}, ${u("kpdraw3")}.x).xy;`
  }
}
`
    : `${textures}
vec4 k_u(int i) { return texelFetch(kpu, ivec2(i, 0), 0); }
vec4 k_lutAt(int row, int i) { return texelFetch(kpl, ivec2(i, row), 0); }
${state}
${hist}
${body}
vec3 k_kpPos;
vec3 k_kpNormal;
vec2 k_kpUV;
void k_kpPlace(vec3 corner, vec3 cornerNormal, int instance) {
  int i = instance;
  ${opts.sorted ? "int sw = int(kpdraw3.z);\n  i = int(texelFetch(kpidx, ivec2(i % sw, i / sw), 0).g);" : ""}
  a0 = k_kpState(i, 0);
  a1 = k_kpState(i, 1);
  a2 = k_kpState(i, 2);
  a3 = k_kpState(i, 3);
  k_idx = float(i);
  k_outputStage();
  vec3 right = vec3(view[0][0], view[1][0], view[2][0]);
  vec3 up = vec3(view[0][1], view[1][1], view[2][1]);
  vec3 p = k_orientCentre();
  ${
    trail
      ? `k_slot = i;
  vec4 placed = k_trail(corner.y, corner.x, ${points}, int(kptrail.w), kpcam.xyz, right);
  k_kpPos = placed.w > 0.5 ? placed.xyz : p;
  k_kpNormal = normalize(kpcam.xyz - k_kpPos + vec3(0.0, 0.000001, 0.0));
  k_kpUV = k_tileUV(vec2(1.0 - k_trailU, corner.x + 0.5), kpdraw, kpdraw3.x).xy;`
      : `vec4 placed = k_orient(corner, right, up, kpcam.xyz, kpdraw);
  k_kpPos = placed.w > 0.5 ? placed.xyz : p;
  float co = cos(a3.y);
  float sn = sin(a3.y);
  if (kpdraw.x > 3.5) {
    k_kpNormal = vec3(cornerNormal.x * co + cornerNormal.z * sn, cornerNormal.y, -cornerNormal.x * sn + cornerNormal.z * co);
  } else {
    k_kpNormal = normalize(kpcam.xyz - p + vec3(0.0, 0.000001, 0.0));
  }
  k_kpUV = k_tileUV(corner.xy + vec2(0.5), kpdraw, kpdraw3.x).xy;`
  }
}
`;
  const update = wgsl
    ? `#ifdef NORMAL
k_kpPlace(positionUpdated, normalUpdated, vertexInputs.instanceIndex);
normalUpdated = k_kpNormal;
#else
k_kpPlace(positionUpdated, vec3f(0.0, 1.0, 0.0), vertexInputs.instanceIndex);
#endif
positionUpdated = k_kpPos;
#ifdef UV1
uvUpdated = k_kpUV;
#endif
#ifdef VERTEXCOLOR
colorUpdated = k_oColor;
#endif
`
    : `#ifdef NORMAL
k_kpPlace(positionUpdated, normalUpdated, gl_InstanceID);
normalUpdated = k_kpNormal;
#else
k_kpPlace(positionUpdated, vec3(0.0, 1.0, 0.0), gl_InstanceID);
#endif
positionUpdated = k_kpPos;
#ifdef UV1
uvUpdated = k_kpUV;
#endif
#ifdef VERTEXCOLOR
colorUpdated = k_oColor;
#endif
`;
  // The draw is instanced (forcedInstanceCount), so Babylon multiplies by per-instance world matrices it
  // has no buffer for: the plugin's positions are world positions already, so take them as they are.
  const worldPos = wgsl
    ? `worldPos = vec4f(positionUpdated, 1.0);
vertexOutputs.vPositionW = positionUpdated;
#ifdef NORMAL
vertexOutputs.vNormalW = normalize(normalUpdated);
#endif
`
    : `worldPos = vec4(positionUpdated, 1.0);
vPositionW = positionUpdated;
#ifdef NORMAL
vNormalW = normalize(normalUpdated);
#endif
`;
  return { definitions, update, worldPos };
}

/**
 * `k_kpState(i, a)`: vec4 `a` of slot `i`'s state, read from the state textures a run hands out (`BabylonRun.textures`):
 * one texture of four texels a slot (`kpst`, interleaved: WebGPU's copy of its buffer) or four (`kps0`..`kps3`), `width`
 * (an int expression) slots a row.
 */
function stateFetch(dialect: ShaderDialect, interleaved: boolean, width: string): string {
  const wgsl = dialect === "wgsl";
  if (interleaved) {
    return wgsl
      ? `fn k_kpState(i: i32, a: i32) -> vec4f { let w = ${width}; return textureLoad(kpst, vec2i((i % w) * 4 + a, i / w), 0); }`
      : `vec4 k_kpState(int i, int a) { int w = ${width}; return texelFetch(kpst, ivec2((i % w) * 4 + a, i / w), 0); }`;
  }
  return wgsl
    ? `fn k_kpState(i: i32, a: i32) -> vec4f {
  let w = ${width};
  let c = vec2i(i % w, i / w);
  if (a == 0) { return textureLoad(kps0, c, 0); }
  if (a == 1) { return textureLoad(kps1, c, 0); }
  if (a == 2) { return textureLoad(kps2, c, 0); }
  return textureLoad(kps3, c, 0);
}`
    : `vec4 k_kpState(int i, int a) {
  int w = ${width};
  ivec2 c = ivec2(i % w, i / w);
  if (a == 0) { return texelFetch(kps0, c, 0); }
  if (a == 1) { return texelFetch(kps1, c, 0); }
  if (a == 2) { return texelFetch(kps2, c, 0); }
  return texelFetch(kps3, c, 0);
}`;
}

/** The WebGL2 fog sphere copy's textures (beside the post-process vertex shader's `scale` and `kfog`). */
export const FOG_SPHERE_SAMPLERS = ["kps0", "kps1", "kps2", "kps3", "kpu", "kpl"] as const;

/**
 * The fog sphere copy (ADR 0675's Volumetric Fog output, GPU executors): slot `s`'s sphere from the run's state, through
 * output `out`'s output stage. Texel `(s, row)` of a `slots × 3` texture holds row 0 (x, y, z, radius) in world space,
 * row 1 (r, g, b, density) linear, row 2 (falloff, 0, 0, 0); a dead slot is all 0. `kfog`: (density, falloff, slots,
 * state width). The radius is `radius` × the drawn size (`FOG_RADIUS`).
 */
const FOG_SPHERE = (radius: number) => /* KSL */ `
FN(KV4, k_fogSphere, KI row, KV4 fog) {
  if (!(a1.w > 0.0 && a0.w < a1.w)) { return KV4(0.0, 0.0, 0.0, 0.0); }
  k_outputStage();
  if (row == 0) {
    VAR(KV3, p) = a0.xyz;
    if (ku[${U.flags}].z < 0.5) { p = k_xform(p); }
    return KV4(p, max(0.0, k_oSize) * ${fl(radius)});
  }
  if (row == 1) { return KV4(k_oColor.x, k_oColor.y, k_oColor.z, fog.x * max(0.0, k_oColor.w)); }
  return KV4(fog.y, 0.0, 0.0, 0.0);
}
`;

/**
 * The fog sphere copy on WebGL2: a fragment shader for an `EffectWrapper` (Babylon's post-process vertex shader, `vUV`
 * over the target), reading the state textures a run hands out (`BabylonRun.textures`), the uniforms row (`kpu`) and
 * look-up table (`kpl`). See `FOG_SPHERE`.
 */
export function glslFogSpheres(kernel: KernelSystem, k: number, radius: number): string {
  const body = ksl(kernelOutputKsl(kernel.outputs[k]) + FOG_SPHERE(radius), "glsl").replace(/\bku\[([^\]]+)\]/g, "k_u($1)");
  return `precision highp float;
precision highp int;
varying vec2 vUV;
uniform vec4 kfog;
${FOG_SPHERE_SAMPLERS.map((t) => `uniform highp sampler2D ${t};`).join("\n")}
vec4 k_u(int i) { return texelFetch(kpu, ivec2(i, 0), 0); }
vec4 k_lutAt(int row, int i) { return texelFetch(kpl, ivec2(i, row), 0); }
${stateFetch("glsl", false, "int(kfog.w)")}
${body}
void main(void) {
  int s = min(int(vUV.x * kfog.z), int(kfog.z) - 1);
  int row = min(int(vUV.y * 3.0), 2);
  a0 = k_kpState(s, 0);
  a1 = k_kpState(s, 1);
  a2 = k_kpState(s, 2);
  a3 = k_kpState(s, 3);
  k_idx = float(s);
  gl_FragColor = k_fogSphere(row, kfog);
}
`;
}

/**
 * The fog sphere copy on WebGPU: a compute shader writing the first `slots` slots' rows into a buffer, `stride` texels
 * apart. Bindings (group 0): ku (uniforms), ks (state), kspheres (written), kl (look-up table). See `FOG_SPHERE`.
 */
export function wgslFogSpheres(kernel: KernelSystem, k: number, opts: { radius: number; density: number; falloff: number; slots: number; stride: number }): string {
  return `
@group(0) @binding(0) var<storage, read> ku: array<vec4f>;
@group(0) @binding(1) var<storage, read> ks: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> kspheres: array<vec4f>;
@group(0) @binding(3) var<storage, read> kl: array<vec4f>;
fn k_lutAt(row: i32, i: i32) -> vec4f { return kl[row * ${LUT_SAMPLES} + i]; }
${ksl(kernelOutputKsl(kernel.outputs[k]) + FOG_SPHERE(opts.radius), "wgsl")}
@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let s = gid.x;
  if (s >= ${opts.slots}u) { return; }
  let fog = vec4f(${fl(opts.density)}, ${fl(opts.falloff)}, 0.0, 0.0);
  a0 = ks[s * 4u];
  a1 = ks[s * 4u + 1u];
  a2 = ks[s * 4u + 2u];
  a3 = ks[s * 4u + 3u];
  k_idx = f32(s);
  for (var row = 0; row < 3; row++) { kspheres[u32(row) * ${opts.stride}u + s] = k_fogSphere(row, fog); }
}
`;
}

/** Whether output `k` draws as a trail ribbon (a trail output of a system that keeps a history, ADR 0126). */
export function materialTrails(kernel: KernelSystem, k: number): boolean {
  const out = kernel.outputs[k];
  return out?.type === "trail" && !!kernel.trail && !!out.trail;
}

/** Draw mode numbers (`kdraw.x`). */
export const DRAW_MODE: Record<string, number> = { quad: 0, stretched: 1, horizontal: 2, vertical: 3, mesh: 4 };
