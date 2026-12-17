/**
 * The temporal and spatial filters (ADR 0783 §5, T16): the frame's raw lighting (`shade.ts`) accumulated into a
 * per-pixel history, then filtered sparsely where the history is young or noisy, and written to the lighting textures
 * the opaque materials read (`ManyLightsOutputs`). Internal.
 *
 * **Temporal** (`temporal`, one thread a pixel): the pixel's history is found through the geometry pass's motion vector
 * (ADR 0685: last frame's pixel is `pixel + velocity × size`) and read bilinearly from last frame's history, each of the
 * 4 taps kept only where last frame's surface there agrees (`mlHistoryTapValid`: the view depth expected through last
 * frame's camera, `PARAMS.PREVIOUS_CLIP`'s w, within 5 %, and world normals within 25°); no valid tap, or a cut, resets
 * it (`HISTORY_RESETS`). The history is clamped to the 3 × 3 neighbourhood's mean ± γσ in YCoCg (Karis, "High Quality
 * Temporal Supersampling", SIGGRAPH 2014; Salvi's variance clipping, GDC 2016) and blended by `1 / length`; its length
 * grows to 32 frames, shorter where the pixel's samples came off the visible list (`mlHistoryLength`: low confidence,
 * new lights, react faster). A pixel with no agreeing sample (confidence −1) keeps its history unclamped. Specular is
 * filtered demodulated (divided by the environment BRDF's approximation, Karis' "Physically Based Shading on Mobile",
 * 2014, `mlEnvBrdf`), so the clamp isn't fooled by the surface's own specular colour.
 *
 * **Spatial** (`spatial`): where the history is young (under 4 frames) or its 3 × 3 luminance varies by more than a
 * quarter of its mean, `taps` (8, 8, 12 by tier) Vogel-disc taps, rotated per pixel and frame, shrinking as the history
 * grows, with SVGF's edge-stopping weights (depth plane, normal, luminance: Schied et al., "Spatiotemporal
 * Variance-Guided Filtering", HPG 2017); elsewhere the history passes through. It remodulates specular and writes
 * `diffuse` (rgb, the shadow ratio in alpha) and `specular` (rgb), both `rgba16float` storage textures.
 *
 * **Histories**: colour (`vec4u`: half-float diffuse, demodulated specular, ratio and length) and geometry (`vec2u`:
 * view depth, octahedral world normal), each twice, swapped every frame. Rows are this frame's width (last frame's in
 * `PARAMS.PREVIOUS_SIZE`).
 *
 * **Bindings** (group 0): params, raw, colour history in and out, geometry history in and out, counters, the depth,
 * normal, reflectivity and velocity textures, then the two output textures.
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, GpuKernel, type GpuBuffer, type GpuDevice, type GpuKernelSpec } from "../gpuKernels/webgpu";
import { MANY_LIGHTS_TIERS, type ManyLightsLevel } from "../lights/manyLightRules";
import { shaderSource } from "../shaderSource/shaderSource";
import { manyLightsMathWgsl, SURFACE_WGSL } from "./sampling";

/** The longest history, frames. */
export const MAX_HISTORY = 32;
/** The shortest history a pixel whose samples all came off the list keeps. */
export const MIN_HISTORY = 8;
/** Bytes a pixel's colour and geometry history take (each held twice). */
export const HISTORY_BYTES = 16;
export const GEOMETRY_BYTES = 8;

export const DENOISE_MATH = shaderSource(/* KSL */ `
CONST(KF, ML_MAX_HISTORY) = ${MAX_HISTORY.toFixed(1)};
CONST(KF, ML_MIN_HISTORY) = ${MIN_HISTORY.toFixed(1)};

FN(KV3, mlToYCoCg, KV3 c) {
  return KV3(c.x * 0.25 + c.y * 0.5 + c.z * 0.25, c.x * 0.5 - c.z * 0.5, c.x * -0.25 + c.y * 0.5 - c.z * 0.25);
}

FN(KV3, mlFromYCoCg, KV3 c) {
  return KV3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z);
}

FN(KV3, mlClampHistory, KV3 history, KV3 mean, KV3 sigma, KF gamma) {
  VAR(KV3, h) = mlToYCoCg(history);
  VAR(KV3, lo) = mean - sigma * gamma;
  VAR(KV3, hi) = mean + sigma * gamma;
  return max(mlFromYCoCg(clamp(h, lo, hi)), KV3(0.0));
}

FN(KF, mlHistoryLength, KF previous, KF confidence, KB valid) {
  if (!valid) {
    return 1.0;
  }
  VAR(KF, most) = ML_MIN_HISTORY + (ML_MAX_HISTORY - ML_MIN_HISTORY) * clamp(confidence, 0.0, 1.0);
  return min(previous + 1.0, max(most, 1.0));
}

FN(KB, mlHistoryTapValid, KF expectedDepth, KF storedDepth, KV3 normal, KV3 storedNormal) {
  if (storedDepth <= 0.0) {
    return false;
  }
  if (abs(storedDepth - expectedDepth) > expectedDepth * 0.05) {
    return false;
  }
  return dot(normal, storedNormal) > 0.9;
}

FN(KV2, mlOctEncode, KV3 n) {
  VAR(KV3, v) = n * (1.0 / max(abs(n.x) + abs(n.y) + abs(n.z), 1e-6));
  if (v.z >= 0.0) {
    return KV2(v.x, v.y);
  }
  VAR(KF, sx) = 1.0;
  if (v.x < 0.0) {
    sx = -1.0;
  }
  VAR(KF, sy) = 1.0;
  if (v.y < 0.0) {
    sy = -1.0;
  }
  return KV2((1.0 - abs(v.y)) * sx, (1.0 - abs(v.x)) * sy);
}

FN(KV3, mlOctDecode, KV2 e) {
  VAR(KV3, v) = KV3(e.x, e.y, 1.0 - abs(e.x) - abs(e.y));
  if (v.z < 0.0) {
    VAR(KF, sx) = 1.0;
    if (v.x < 0.0) {
      sx = -1.0;
    }
    VAR(KF, sy) = 1.0;
    if (v.y < 0.0) {
      sy = -1.0;
    }
    v = KV3((1.0 - abs(e.y)) * sx, (1.0 - abs(e.x)) * sy, v.z);
  }
  return normalize(v);
}

FN(KV3, mlEnvBrdf, KV3 f0, KF f90, KF NdotV, KF roughness) {
  VAR(KV4, r) = KV4(-1.0, -0.0275, -0.572, 0.022) * roughness + KV4(1.0, 0.0425, 1.04, -0.04);
  VAR(KF, a004) = min(r.x * r.x, exp2(-9.28 * NdotV)) * r.x + r.y;
  VAR(KF, a) = -1.04 * a004 + r.z;
  VAR(KF, b) = 1.04 * a004 + r.w;
  return max(f0 * a + KV3(b * f90), KV3(0.001));
}

FN(KB, mlSpatialNeeded, KF historyLength, KF relativeVariance) {
  if (historyLength < 4.0) {
    return true;
  }
  return relativeVariance > 0.25;
}

FN(KV2, mlTapOffset, KU i, KU taps, KF angle, KF radius) {
  VAR(KF, r) = sqrt((KF(i) + 0.5) / KF(max(taps, 1u))) * radius;
  VAR(KF, a) = KF(i) * 2.39996323 + angle;
  return KV2(cos(a) * r, sin(a) * r);
}

FN(KF, mlSpatialWeight, KF depth, KF otherDepth, KV3 normal, KV3 otherNormal, KF luminance, KF otherLuminance, KF sigma) {
  if (otherDepth <= 0.0) {
    return 0.0;
  }
  VAR(KF, wz) = exp(-abs(otherDepth - depth) / (depth * 0.02 + 1e-4));
  VAR(KF, n) = max(dot(normal, otherNormal), 0.0);
  VAR(KF, n2) = n * n;
  VAR(KF, n4) = n2 * n2;
  VAR(KF, n8) = n4 * n4;
  VAR(KF, wl) = exp(-abs(otherLuminance - luminance) / (sigma * 4.0 + 1e-4));
  return wz * n8 * n8 * n8 * n8 * wl;
}
`);

const WORKGROUP = 64;

function denoiseWgsl(taps: number): string {
  return /* wgsl */ `
${manyLightsMathWgsl()}
${DENOISE_MATH.text("wgsl")}

@group(0) @binding(0) var<storage, read> params: MlParams;
@group(0) @binding(1) var<storage, read> raw: array<vec4u>;
@group(0) @binding(2) var<storage, read> historyIn: array<vec4u>;
@group(0) @binding(3) var<storage, read_write> historyOut: array<vec4u>;
@group(0) @binding(4) var<storage, read> geometryIn: array<vec2u>;
@group(0) @binding(5) var<storage, read_write> geometryOut: array<vec2u>;
@group(0) @binding(6) var<storage, read_write> counters: MlCountersAtomic;
@group(0) @binding(7) var depthTex: texture_2d<f32>;
@group(0) @binding(8) var normalTex: texture_2d<f32>;
@group(0) @binding(9) var reflectivityTex: texture_2d<f32>;
@group(0) @binding(10) var velocityTex: texture_2d<f32>;
@group(0) @binding(11) var diffuseOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(12) var specularOut: texture_storage_2d<rgba16float, write>;

const ML_TAPS = ${taps}u;

${SURFACE_WGSL}

struct MlLighting {
  diffuse: vec3f,
  specular: vec3f,
  ratio: f32,
  extra: f32,
}

fn unpackLighting(v: vec4u) -> MlLighting {
  let a = unpack2x16float(v.x);
  let b = unpack2x16float(v.y);
  let c = unpack2x16float(v.z);
  let d = unpack2x16float(v.w);
  return MlLighting(vec3f(a, b.x), vec3f(b.y, c), d.x, d.y);
}

fn packLighting(l: MlLighting) -> vec4u {
  let d = min(l.diffuse, vec3f(65000.0));
  let s = min(l.specular, vec3f(65000.0));
  return vec4u(pack2x16float(d.xy), pack2x16float(vec2f(d.z, s.x)), pack2x16float(s.yz), pack2x16float(vec2f(l.ratio, l.extra)));
}

fn envOf(s: MlSurface) -> vec3f {
  return mlEnvBrdf(s.f0, s.f90, clamp(dot(s.normal, s.view), 0.0, 1.0), s.roughness);
}

fn worldNormal(n: vec3f) -> vec3f {
  return normalize((params.inverseView * vec4f(n, 0.0)).xyz);
}

@compute @workgroup_size(${WORKGROUP})
fn temporal(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * ${WORKGROUP}u;
  let w = u32(params.size.x);
  let h = u32(params.size.y);
  if (i >= w * h) {
    return;
  }
  let px = vec2u(i % w, i / w);
  let s = mlSurfaceAt(px);
  if (s.sky) {
    historyOut[i] = vec4u(0u);
    geometryOut[i] = vec2u(0u);
    return;
  }
  let env = envOf(s);
  var current = unpackLighting(raw[i]);
  current.specular = current.specular / env;

  // The 3 × 3 neighbourhood's mean and deviation in YCoCg (specular demodulated by this pixel's BRDF).
  var m1d = vec3f(0.0);
  var m2d = vec3f(0.0);
  var m1s = vec3f(0.0);
  var m2s = vec3f(0.0);
  var count = 0.0;
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let q = vec2i(px) + vec2i(dx, dy);
      if (q.x < 0 || q.y < 0 || q.x >= i32(w) || q.y >= i32(h)) {
        continue;
      }
      let l = unpackLighting(raw[u32(q.y) * w + u32(q.x)]);
      if (l.extra < 0.0) {
        continue;
      }
      let d = mlToYCoCg(l.diffuse);
      let sp = mlToYCoCg(l.specular / env);
      m1d = m1d + d;
      m2d = m2d + d * d;
      m1s = m1s + sp;
      m2s = m2s + sp * sp;
      count = count + 1.0;
    }
  }
  let inv = 1.0 / max(count, 1.0);
  let meanD = m1d * inv;
  let meanS = m1s * inv;
  let sigmaD = sqrt(max(m2d * inv - meanD * meanD, vec3f(0.0)));
  let sigmaS = sqrt(max(m2s * inv - meanS * meanS, vec3f(0.0)));

  // Last frame's history at the reprojected pixel, its taps kept where its surface agrees.
  let nw = worldNormal(s.normal);
  let clip = params.previousClip * (params.inverseView * vec4f(s.position, 1.0));
  let expected = clip.w;
  let velocity = textureLoad(velocityTex, vec2i(px), 0).xy;
  let at = vec2f(px) + velocity * params.size;
  let base = floor(at);
  let fr = at - base;
  let pw = u32(params.previousSize.x);
  let ph = u32(params.previousSize.y);
  var history = MlLighting(vec3f(0.0), vec3f(0.0), 0.0, 0.0);
  var total = 0.0;
  if ((params.flags & ML_VIEW_CUT) == 0u) {
    for (var t = 0u; t < 4u; t = t + 1u) {
      let q = vec2i(base) + vec2i(i32(t % 2u), i32(t / 2u));
      if (q.x < 0 || q.y < 0 || q.x >= i32(pw) || q.y >= i32(ph)) {
        continue;
      }
      let k = u32(q.y) * pw + u32(q.x);
      let g = geometryIn[k];
      if (!mlHistoryTapValid(expected, bitcast<f32>(g.x), nw, mlOctDecode(unpack2x16snorm(g.y)))) {
        continue;
      }
      var b = fr.x;
      if (t % 2u == 0u) {
        b = 1.0 - fr.x;
      }
      if (t / 2u == 0u) {
        b = b * (1.0 - fr.y);
      } else {
        b = b * fr.y;
      }
      let l = unpackLighting(historyIn[k]);
      history.diffuse = history.diffuse + l.diffuse * b;
      history.specular = history.specular + l.specular * b;
      history.ratio = history.ratio + l.ratio * b;
      history.extra = history.extra + l.extra * b;
      total = total + b;
    }
  }
  let valid = total > 0.01;
  if (valid) {
    let inverse = 1.0 / total;
    history.diffuse = history.diffuse * inverse;
    history.specular = history.specular * inverse;
    history.ratio = history.ratio * inverse;
    history.extra = history.extra * inverse;
  } else {
    atomicAdd(&counters.historyResets, 1u);
  }

  var out = current;
  if (current.extra < 0.0) {
    if (valid) {
      out = history;
    } else {
      out = MlLighting(vec3f(0.0), vec3f(0.0), 1.0, 0.0);
    }
  } else {
    let len = mlHistoryLength(history.extra, current.extra, valid);
    let alpha = 1.0 / len;
    let gamma = 1.0 + current.extra;
    let hd = mlClampHistory(history.diffuse, meanD, sigmaD, gamma);
    let hs = mlClampHistory(history.specular, meanS, sigmaS, gamma);
    out = MlLighting(mix(hd, current.diffuse, alpha), mix(hs, current.specular, alpha), mix(history.ratio, current.ratio, alpha), len);
  }
  historyOut[i] = packLighting(out);
  geometryOut[i] = vec2u(bitcast<u32>(s.depth), pack2x16snorm(mlOctEncode(nw)));
}

@compute @workgroup_size(${WORKGROUP})
fn spatial(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * ${WORKGROUP}u;
  let w = u32(params.size.x);
  let h = u32(params.size.y);
  if (i >= w * h) {
    return;
  }
  let px = vec2u(i % w, i / w);
  let s = mlSurfaceAt(px);
  if (s.sky) {
    textureStore(diffuseOut, vec2i(px), vec4f(0.0, 0.0, 0.0, 1.0));
    textureStore(specularOut, vec2i(px), vec4f(0.0, 0.0, 0.0, 1.0));
    return;
  }
  let centre = unpackLighting(historyOut[i]);
  let nw = worldNormal(s.normal);
  let lum = mlLuminance(centre.diffuse + centre.specular);

  var m1 = 0.0;
  var m2 = 0.0;
  var n = 0.0;
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let q = vec2i(px) + vec2i(dx, dy);
      if (q.x < 0 || q.y < 0 || q.x >= i32(w) || q.y >= i32(h)) {
        continue;
      }
      let l = unpackLighting(historyOut[u32(q.y) * w + u32(q.x)]);
      let y = mlLuminance(l.diffuse + l.specular);
      m1 = m1 + y;
      m2 = m2 + y * y;
      n = n + 1.0;
    }
  }
  m1 = m1 / max(n, 1.0);
  let variance = max(m2 / max(n, 1.0) - m1 * m1, 0.0);
  var result = centre;
  if (mlSpatialNeeded(centre.extra, variance / max(m1 * m1, 1e-8))) {
    let sigma = sqrt(variance);
    let angle = mlHashNumber(px.x, px.y, 11u, params.frame) * 6.28318530718;
    let radius = mix(4.0, 1.5, clamp(centre.extra / 4.0, 0.0, 1.0)) * f32(max(params.sampleStride, 1u));
    var sum = centre;
    var weight = 1.0;
    for (var t = 0u; t < ML_TAPS; t = t + 1u) {
      let q = vec2i(round(vec2f(px) + mlTapOffset(t, ML_TAPS, angle, radius)));
      if (q.x < 0 || q.y < 0 || q.x >= i32(w) || q.y >= i32(h)) {
        continue;
      }
      let k = u32(q.y) * w + u32(q.x);
      let g = geometryOut[k];
      let l = unpackLighting(historyOut[k]);
      let wt = mlSpatialWeight(s.depth, bitcast<f32>(g.x), nw, mlOctDecode(unpack2x16snorm(g.y)), lum, mlLuminance(l.diffuse + l.specular), sigma);
      sum.diffuse = sum.diffuse + l.diffuse * wt;
      sum.specular = sum.specular + l.specular * wt;
      sum.ratio = sum.ratio + l.ratio * wt;
      weight = weight + wt;
    }
    result.diffuse = sum.diffuse / weight;
    result.specular = sum.specular / weight;
    result.ratio = sum.ratio / weight;
  }
  textureStore(diffuseOut, vec2i(px), vec4f(result.diffuse, clamp(result.ratio, 0.0, 1.0)));
  textureStore(specularOut, vec2i(px), vec4f(min(result.specular * envOf(s), vec3f(65000.0)), 1.0));
}
`;
}

/** The filters' kernel at a quality (its spatial taps). */
export function denoiseKernel(quality: ManyLightsLevel): GpuKernelSpec {
  return {
    label: `many lights denoise ${quality}`,
    code: denoiseWgsl(MANY_LIGHTS_TIERS[quality].spatialTaps),
    entryPoints: ["temporal", "spatial"],
    bindings: [
      { binding: 0, kind: "read" },
      { binding: 1, kind: "read" },
      { binding: 2, kind: "read" },
      { binding: 3, kind: "storage" },
      { binding: 4, kind: "read" },
      { binding: 5, kind: "storage" },
      { binding: 6, kind: "storage" },
      { binding: 7, kind: "texture" },
      { binding: 8, kind: "texture" },
      { binding: 9, kind: "texture" },
      { binding: 10, kind: "texture" },
      { binding: 11, kind: "writeTexture" },
      { binding: 12, kind: "writeTexture" },
    ],
    workgroup: WORKGROUP,
  };
}

/** What the filters read and write; the histories are the filter's own. */
export interface DenoiseInputs {
  params: GpuBuffer;
  raw: GpuBuffer;
  counters: GpuBuffer;
  depth: unknown;
  normals: unknown;
  reflectivity: unknown;
  velocity: unknown;
  /** Storage views of the output textures. */
  diffuse: unknown;
  specular: unknown;
  version: number;
}

/** One view's filters and histories, sized for its largest viewport. */
export class Denoise {
  private readonly kernel: GpuKernel;
  /** The colour histories (`HISTORY_BYTES` a pixel), read and written in turn; `latest` is the one written last. */
  readonly histories: readonly [GpuBuffer, GpuBuffer];
  private readonly history: [GpuBuffer, GpuBuffer];
  private readonly geometry: [GpuBuffer, GpuBuffer];
  private readonly dispatches = [
    { entry: "temporal", items: 0 },
    { entry: "spatial", items: 0 },
  ];
  private boundVersion = -1;
  private readonly groups: [unknown, unknown] = [null, null];
  private bound: DenoiseInputs | null = null;
  private frame = 0;
  private readonly resources = [0, 1].map((parity) => (): { binding: number; buffer?: GpuBuffer; view?: unknown }[] => {
    const b = this.bound!;
    const read = parity;
    const write = 1 - parity;
    return [
      { binding: 0, buffer: b.params },
      { binding: 1, buffer: b.raw },
      { binding: 2, buffer: this.history[read] },
      { binding: 3, buffer: this.history[write] },
      { binding: 4, buffer: this.geometry[read] },
      { binding: 5, buffer: this.geometry[write] },
      { binding: 6, buffer: b.counters },
      { binding: 7, view: b.depth },
      { binding: 8, view: b.normals },
      { binding: 9, view: b.reflectivity },
      { binding: 10, view: b.velocity },
      { binding: 11, view: b.diffuse },
      { binding: 12, view: b.specular },
    ];
  });

  constructor(device: GpuDevice, quality: ManyLightsLevel, maxWidth: number, maxHeight: number) {
    this.kernel = new GpuKernel(device, denoiseKernel(quality));
    const pixels = Math.max(1, maxWidth * maxHeight);
    const make = (label: string, bytes: number): GpuBuffer => device.createBuffer({ size: pixels * bytes, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label: `many lights ${label}` });
    this.history = [make("history 0", HISTORY_BYTES), make("history 1", HISTORY_BYTES)];
    this.histories = this.history;
    this.geometry = [make("history geometry 0", GEOMETRY_BYTES), make("history geometry 1", GEOMETRY_BYTES)];
  }

  get ready(): Promise<string[]> {
    return this.kernel.ready;
  }

  /** Which of `histories` the last `encode` wrote (0 before any). */
  get latest(): number {
    return 1 - ((this.frame + 1) & 1);
  }

  /** Record the temporal then the spatial filter over the `width × height` viewport; the histories swap. */
  encode(encoder: GpuEncoder, inputs: DenoiseInputs, width: number, height: number): void {
    if (inputs.version !== this.boundVersion || this.groups[0] === null) {
      this.boundVersion = inputs.version;
      this.bound = inputs;
      this.kernel.invalidate();
      this.groups[0] = this.kernel.group("even", this.resources[0]!);
      this.groups[1] = this.kernel.group("odd", this.resources[1]!);
    }
    this.dispatches[0]!.items = this.dispatches[1]!.items = width * height;
    this.kernel.encode(encoder, this.groups[this.frame & 1], this.dispatches);
    this.frame++;
  }

  dispose(): void {
    this.kernel.dispose();
    for (const b of this.history) b.destroy();
    for (const b of this.geometry) b.destroy();
  }
}
