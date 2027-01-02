/**
 * Shading and upsample (ADR 0783 §5, T15): every internal pixel takes one sample pixel's samples (its own at stride 1;
 * at stride 2 one of the 4 nearest sample cells, picked by bilinear weight times depth and normal agreement,
 * `mlUpsamplePick`, the talk's p. 24–25) and shades each picked light at its own surface with the light's analytic terms
 * (`lightEval.ts`'s `mlPunctualTerms`, Babylon's PBR), weighted by the sample's `1 / (p × samples)`, keeping diffuse
 * (without albedo) and specular (with the surface's Fresnel) apart. A sample its ray found blocked adds to the
 * unshadowed sum only; their luminance ratio is the shadow ratio for lobes the pass can't shade (§1). Internal.
 *
 * Its output is the frame's raw lighting (`raw`, one `vec4u` a pixel, `lightingRecords.ts`: diffuse rgb, specular rgb,
 * ratio, confidence and distance), which the temporal filter (`denoise.ts`) reads with its neighbours. Confidence is the
 * share of the pixel's samples that came from the visible list (they are this frame's likely lights, so a young history
 * may follow them); a pixel with no agreeing sample pixel writes confidence −1 and the filter keeps its history
 * unclamped.
 *
 * Distance (K132) is how far off the lamps lie whose highlight the pixel has: the mean over its unblocked samples, each
 * counted for the specular light it gives, by which the filter knows where the highlight was last frame. On a smooth
 * surface one lamp gives nearly all of it, so that is its distance; on a rough one, where the lobes of several lie over
 * each other, the mean is off by less than any one of theirs.
 *
 * Points and spots without IES and area lights are shaded (`mlShadable`); values are linear and not pre-exposed (the
 * scene's colour isn't, ADR 0707), clamped to the half float's range as the colour target is. An area light (T23) is the
 * shape's LTC integral (Heitz et al. 2016; `lightEval.ts`'s `mlAreaTerms` with Babylon's tables, read bilinearly at
 * Babylon's `LTCUv`), times the sample's weight, which holds its cell's ¼ / p (`sampling.ts`).
 *
 * **Bindings** (group 0): params, lights, samples (read), raw (read-write), the depth, normal and reflectivity
 * textures, the LTC tables (read), and the cookie atlas and its sampler. Storage buffers: 5.
 *
 * **Cookies** (ADR 0785 §2.4, T20): a spot's or point light's terms are multiplied by its cookie at the pixel's footprint
 * on it (`mlLightCookie`, the forward loop's read, the footprint from the surface's step to the next pixel,
 * `mlSurfaceStep`); a rectangle area light's diffuse and specular each by its cookie's prefiltered chain read for that
 * lobe (`mlAreaCookieAt`, Heitz and Hill 2016 §6, as the forward path). The shadow ratio then holds the cookie too.
 *
 * References: Narkowicz and Costa, "MegaLights", SIGGRAPH 2025 Advances, p. 24–25 (ideas only).
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import { GpuKernel, type GpuBuffer, type GpuDevice, type GpuKernelSpec } from "../gpuKernels/webgpu";
import { shaderSource } from "../shaderSource/shaderSource";
import { LIGHT_COOKIES } from "./lightEval";
import { LIGHTING_RECORDS_WGSL } from "./lightingRecords";
import { COOKIE_WGSL, cookieBindingsWgsl, manyLightsMathWgsl, MAX_SAMPLES, SURFACE_WGSL } from "./sampling";

/** Bytes of a pixel's raw lighting. */
export const RAW_BYTES = 16;
/** The largest value a half float stores (lighting is clamped to it, as the colour target clamps). */
export const HALF_MAX = 65000;

/** Babylon's LTC tables (ADR 0688): 64 × 64 texels each (`Lights/LTC/ltcTextureTool`, `babylon/areaLightTables.ts`). */
export const LTC_SIZE = 64;
const LTC_TEXELS = LTC_SIZE * LTC_SIZE;
/** The vec4 after both tables whose x is 1 once they are loaded (area lights shade without specular before). */
const LTC_READY = 2 * LTC_TEXELS;
/** Floats of the shade pass's LTC buffer: LTC1's texels, LTC2's, then the loaded flag (`ManyLights.setAreaTables`). */
export const LTC_WORDS = (2 * LTC_TEXELS + 1) * 4;

/** The upsample's maths (KSL). */
export const UPSAMPLE = shaderSource(/* KSL */ `
FN(KV4, mlUpsampleCells, KV2 pixel) {
  VAR(KF, fx) = (pixel.x + 0.5) * 0.5 - 0.5;
  VAR(KF, fy) = (pixel.y + 0.5) * 0.5 - 0.5;
  VAR(KF, bx) = floor(fx);
  VAR(KF, by) = floor(fy);
  return KV4(bx, by, fx - bx, fy - by);
}

FN(KF, mlAgreement, KF depth, KF otherDepth, KV3 normal, KV3 otherNormal) {
  if (otherDepth <= 0.0) {
    return 0.0;
  }
  VAR(KF, r) = abs(otherDepth - depth) / (depth * 0.05 + 1e-4);
  VAR(KF, n) = max(dot(normal, otherNormal), 0.0);
  VAR(KF, n2) = n * n;
  VAR(KF, n4) = n2 * n2;
  return max(1.0 - r, 0.0) * n4 * n4;
}

FN(KF, mlUpsamplePick, KV4 weights, KF u) {
  VAR(KF, total) = weights.x + weights.y + weights.z + weights.w;
  if (total < 1e-4) {
    return -1.0;
  }
  VAR(KF, x) = u * total;
  if (x < weights.x) {
    return 0.0;
  }
  if (x < weights.x + weights.y) {
    return 1.0;
  }
  if (x < weights.x + weights.y + weights.z) {
    return 2.0;
  }
  return 3.0;
}

FN(KF, mlShadowRatio, KF shadowed, KF unshadowed) {
  if (unshadowed <= 0.0) {
    return 1.0;
  }
  return clamp(shadowed / unshadowed, 0.0, 1.0);
}
`);

const WORKGROUP = 64;

const SHADE_WGSL = /* wgsl */ `
${manyLightsMathWgsl()}
${LIGHT_COOKIES.text("wgsl")}
${UPSAMPLE.text("wgsl")}
${LIGHTING_RECORDS_WGSL}

@group(0) @binding(0) var<storage, read> params: MlParams;
@group(0) @binding(1) var<storage, read> lights: array<MlLight>;
@group(0) @binding(2) var<storage, read> samples: array<MlSample>;
@group(0) @binding(3) var<storage, read_write> raw: array<vec4u>;
@group(0) @binding(4) var depthTex: texture_2d<f32>;
@group(0) @binding(5) var normalTex: texture_2d<f32>;
@group(0) @binding(6) var reflectivityTex: texture_2d<f32>;
@group(0) @binding(7) var<storage, read> ltc: array<vec4f>;
${cookieBindingsWgsl(8, 9)}

${SURFACE_WGSL}
${COOKIE_WGSL}

/** Babylon's LTC table \`base\` (LTC1 at 0, LTC2 after it) at \`LTCUv\`'s (roughness, √(1 − N·V)), bilinear and clamped. */
fn ltcTexel(base: u32, s: MlSurface) -> vec4f {
  let uv = vec2f(s.roughness, sqrt(1.0 - clamp(dot(s.normal, s.view), 0.0, 1.0)));
  let p = clamp(uv * ${LTC_SIZE - 1}.0, vec2f(0.0), vec2f(${LTC_SIZE - 1}.0));
  let i = vec2u(floor(p));
  let j = min(i + vec2u(1u), vec2u(${LTC_SIZE - 1}u));
  let f = p - floor(p);
  let a = mix(ltc[base + i.y * ${LTC_SIZE}u + i.x], ltc[base + i.y * ${LTC_SIZE}u + j.x], f.x);
  let b = mix(ltc[base + j.y * ${LTC_SIZE}u + i.x], ltc[base + j.y * ${LTC_SIZE}u + j.x], f.x);
  return mix(a, b, f.y);
}

fn half3(v: vec3f) -> vec3f {
  return min(max(v, vec3f(0.0)), vec3f(${HALF_MAX}.0));
}

/** A sample cell's agreement with the surface (0 off the grid or on sky). */
fn cellAgreement(c: vec2i, s: MlSurface) -> f32 {
  if (c.x < 0 || c.y < 0 || u32(c.x) >= params.sampleWidth || u32(c.y) >= params.sampleHeight) {
    return 0.0;
  }
  let q = vec2u(mlSampleOrigin(u32(c.x), u32(c.y), params.frame, 2u));
  if (q.x >= u32(params.size.x) || q.y >= u32(params.size.y)) {
    return 0.0;
  }
  let d = textureLoad(depthTex, vec2i(q) + params.origin, 0).r;
  if (mlIsSky(d, params.far)) {
    return 0.0;
  }
  let n = textureLoad(normalTex, vec2i(q) + params.origin, 0).xyz;
  return mlAgreement(s.depth, d, s.normal, n / max(length(n), 1e-6));
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  // (64 pixels in a row, and not a tile of 8 by 8: what it reads and writes lies in rows, and it took a seventh less)
  let i = gid.x + gid.y * groups.x * ${WORKGROUP}u;
  let w = u32(params.size.x);
  if (i >= w * u32(params.size.y)) {
    return;
  }
  let px = vec2u(i % w, i / w);
  let s = mlSurfaceAt(px);
  if (s.sky) {
    raw[i] = mlPackRaw(MlRaw(vec3f(0.0), vec3f(0.0), 1.0, 1.0, 0.0));
    return;
  }
  var cell = vec2i(px);
  var found = true;
  if (params.sampleStride > 1u) {
    let b = mlUpsampleCells(vec2f(px));
    let base = vec2i(b.xy);
    let a = vec4f(
      (1.0 - b.z) * (1.0 - b.w) * cellAgreement(base, s),
      b.z * (1.0 - b.w) * cellAgreement(base + vec2i(1, 0), s),
      (1.0 - b.z) * b.w * cellAgreement(base + vec2i(0, 1), s),
      b.z * b.w * cellAgreement(base + vec2i(1, 1), s),
    );
    let k = mlUpsamplePick(a, mlHashNumber(px.x, px.y, 9u, params.frame));
    found = k >= 0.0;
    let o = u32(max(k, 0.0));
    cell = base + vec2i(i32(o % 2u), i32(o / 2u));
  }
  if (!found) {
    raw[i] = mlPackRaw(MlRaw(vec3f(0.0), vec3f(0.0), 1.0, -1.0, 0.0));
    return;
  }
  let n = min(params.samples, ${MAX_SAMPLES}u);
  // The surface's step to the next pixel across and up (\`mlSurfaceStep\`), a cookie's footprint (ADR 0785 T20).
  let pc = vec2f(px) + vec2f(0.5) - params.jitter;
  let steps = array<vec3f, 2>(
    mlSurfaceStep(s.position, s.normal, mlViewRay(pc.x + 1.0, pc.y, params.size, params.projectX, params.projectY)),
    mlSurfaceStep(s.position, s.normal, mlViewRay(pc.x, pc.y + 1.0, params.size, params.projectX, params.projectY)),
  );
  var diffuse = vec3f(0.0);
  var specular = vec3f(0.0);
  var shadowed = 0.0;
  var unshadowed = 0.0;
  // The highlight's luminance, and the same times how far off the lamp of each part of it lies.
  var shine = 0.0;
  var reach = 0.0;
  var picked = 0u;
  var listed = 0u;
  for (var k = 0u; k < n; k = k + 1u) {
    let smp = samples[mlSampleIndex(u32(cell.x), u32(cell.y), k, params.sampleWidth, params.sampleHeight)];
    if (smp.light == ML_NONE) {
      continue;
    }
    let light = lights[smp.light & ML_SAMPLE_INDEX_MASK];
    if (!mlShadable(light)) {
      continue;
    }
    picked = picked + 1u;
    if ((smp.light & ML_SAMPLE_LISTED) != 0u) {
      listed = listed + 1u;
    }
    var d = vec3f(0.0);
    var sp = vec3f(0.0);
    if (light.kind == ML_LIGHT_AREA) {
      // T23: the shape's LTC integral, as Babylon's \`computeAreaPreLightingInfo\` and \`computeAreaSpecularLighting\`
      // (\`lightEval.ts\`); the sample's weight carries its cell's ¼ / p, so blocked cells take their share of it.
      var minv = mat3x3f(0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
      var fresnel = vec2f(0.0);
      var t1 = vec4f(1.0, 0.0, 0.0, 1.0);
      if (ltc[${LTC_READY}u].x > 0.5) {
        t1 = ltcTexel(0u, s);
        fresnel = ltcTexel(${LTC_TEXELS}u, s).xy;
        minv = mat3x3f(t1.x, 0.0, t1.y, 0.0, 1.0, 0.0, t1.z, 0.0, t1.w);
      }
      let ff = mlAreaLightTerms(light, s, minv);
      d = light.color * (ff.x * smp.weight);
      let c = light.color;
      sp = vec3f(mlAreaSpecularChannel(c.x, s.f0.x, s.f90, fresnel, ff.y), mlAreaSpecularChannel(c.y, s.f0.y, s.f90, fresnel, ff.y), mlAreaSpecularChannel(c.z, s.f0.z, s.f90, fresnel, ff.y)) * smp.weight;
      if (light.cookie != ML_NONE) {
        // ADR 0785 §2.4 (T20): the rectangle emits its cookie, each lobe reading its prefiltered chain where its
        // footprint falls (\`mlAreaCookieAt\`, the forward path's fetch); the width edge is Babylon's, the table's −X.
        let toLight = mlLightPosition(light) - s.position;
        let we = (params.view * vec4f(light.axisX, 0.0)).xyz * -1.0;
        let he = (params.view * vec4f(light.axisY, 0.0)).xyz;
        let size = mlCookieAtlasSize();
        d = d * mlCookieRead(vec4f(mlAreaCookieAt(light.cookie, size, toLight, we, he, s.normal, s.view, t1, 0.0), 1.0), light.cookie);
        sp = sp * mlCookieRead(vec4f(mlAreaCookieAt(light.cookie, size, toLight, we, he, s.normal, s.view, t1, 1.0), 1.0), light.cookie);
      }
    } else {
      let t = mlLightTerms(light, s);
      let f = vec3f(mlFresnel(t.z, s.f0.x, s.f90), mlFresnel(t.z, s.f0.y, s.f90), mlFresnel(t.z, s.f0.z, s.f90));
      d = light.color * (t.x * smp.weight);
      sp = light.color * f * (t.y * smp.weight);
      if (light.cookie != ML_NONE) {
        // ADR 0785 §2.4 (T20): × the cookie at the pixel's footprint on it, as the forward light loop multiplies.
        let right = (params.view * vec4f(light.axisX, 0.0)).xyz;
        let up = (params.view * vec4f(light.axisY, 0.0)).xyz;
        let ck = mlLightCookie(light, mlLightPosition(light), right, up, mlLightDirection(light), s.position, steps[0], steps[1], false);
        d = d * ck;
        sp = sp * ck;
      }
    }
    let lum = mlLuminance(d + sp);
    unshadowed = unshadowed + lum;
    if ((smp.light & ML_SAMPLE_BLOCKED) == 0u) {
      diffuse = diffuse + d;
      specular = specular + sp;
      shadowed = shadowed + lum;
      let part = mlLuminance(sp);
      shine = shine + part;
      reach = reach + part * length(mlLightPosition(light) - s.position);
    }
  }
  var confidence = 1.0;
  if (picked > 0u) {
    confidence = f32(listed) / f32(picked);
  }
  var distance = 0.0;
  if (shine > 0.0) {
    distance = reach / shine;
  }
  raw[i] = mlPackRaw(MlRaw(half3(diffuse), half3(specular), mlShadowRatio(shadowed, unshadowed), confidence, distance));
}
`;

/** The shade kernel. */
export const SHADE_KERNEL: GpuKernelSpec = {
  label: "many lights shade",
  code: SHADE_WGSL,
  entryPoints: ["main"],
  bindings: [
    { binding: 0, kind: "read" },
    { binding: 1, kind: "read" },
    { binding: 2, kind: "read" },
    { binding: 3, kind: "storage" },
    { binding: 4, kind: "texture" },
    { binding: 5, kind: "texture" },
    { binding: 6, kind: "texture" },
    { binding: 7, kind: "read" },
    { binding: 8, kind: "filterTexture" },
    { binding: 9, kind: "sampler" },
  ],
  workgroup: WORKGROUP,
};

export interface ShadeInputs {
  params: GpuBuffer;
  lights: GpuBuffer;
  samples: GpuBuffer;
  raw: GpuBuffer;
  depth: unknown;
  normals: unknown;
  reflectivity: unknown;
  /** Babylon's LTC tables for area lights (`LTC_WORDS` floats: LTC1, LTC2, then the loaded flag). */
  ltc: GpuBuffer;
  /** The cookie atlas (or a stand-in texel) and its sampler (ADR 0785 T20). */
  cookieAtlas: unknown;
  cookieSampler: unknown;
  version: number;
}

/** One view's shading pass. */
export class Shade {
  private readonly kernel: GpuKernel;
  private readonly dispatches = [{ entry: "main", items: 0 }];
  private boundVersion = -1;
  private group: unknown = null;
  private bound: ShadeInputs | null = null;
  private readonly resources = (): { binding: number; buffer?: GpuBuffer; view?: unknown }[] => {
    const b = this.bound!;
    return [
      { binding: 0, buffer: b.params },
      { binding: 1, buffer: b.lights },
      { binding: 2, buffer: b.samples },
      { binding: 3, buffer: b.raw },
      { binding: 4, view: b.depth },
      { binding: 5, view: b.normals },
      { binding: 6, view: b.reflectivity },
      { binding: 7, buffer: b.ltc },
      { binding: 8, view: b.cookieAtlas },
      { binding: 9, view: b.cookieSampler },
    ];
  };

  constructor(device: GpuDevice) {
    this.kernel = new GpuKernel(device, SHADE_KERNEL);
  }

  get ready(): Promise<string[]> {
    return this.kernel.ready;
  }

  /** Record shading over the `width × height` internal viewport. */
  encode(encoder: GpuEncoder, inputs: ShadeInputs, width: number, height: number): void {
    if (inputs.version !== this.boundVersion || this.group === null) {
      this.boundVersion = inputs.version;
      this.bound = inputs;
      this.kernel.invalidate();
      this.group = this.kernel.group("shade", this.resources);
    }
    this.dispatches[0]!.items = width * height;
    this.kernel.encode(encoder, this.group, this.dispatches);
  }

  dispose(): void {
    this.kernel.dispose();
  }
}
