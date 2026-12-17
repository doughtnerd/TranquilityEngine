/**
 * The many-lights debug views' image (ADR 0783 §10, T24): one compute pass at the end of a view's frame that colours
 * each internal pixel by what the pass did there, into a `rgba16float` image the Babylon side draws over the canvas
 * (`babylon/manyLightsDebugView.ts`). Raw WebGPU, renderer-neutral; the colours are KSL, so a test runs the very maths
 * the kernel compiles. Internal.
 *
 * The modes (`ML_DEBUG_MODE`), after Unreal's MegaLights visualisation modes and Light Complexity view:
 * - `COMPLEXITY`: lights in the pixel's grid cell, over the tier's cell cap, as a heat map (blue few, red at the cap);
 * - `PICKED`: the light the pixel's sample pixel picked first, as a colour hashed from its index;
 * - `LISTED`: the visible list of the pixel's tile (lengths over its capacity, as heat) dimmed where few of the pixel's
 *   samples came from it (shade's confidence: the share sampled from the list);
 * - `TRACE`: which source answered its sample pixel's rays, mixed over the samples: red screen blocked, green screen
 *   clear, blue the virtual map, cyan the distance field, magenta unknown and lit (the leak map), grey untraced;
 * - `NOISY`: the shaded lighting before the filters, tone mapped;
 * - `HISTORY`: the history's length (red one frame, green the longest) with the confidence in blue;
 * - `RATIO`: the shadow ratio the materials read (the diffuse texture's alpha), as grey.
 * Overlays (complexity, picked, listed, trace) are translucent over the shaded scene; the others are opaque. Sky pixels
 * are transparent in every mode.
 *
 * **Bindings** (group 0): params, cells, samples, lists, raw lighting, the newest colour history (read), the mode (read),
 * the depth texture, the diffuse output (as a texture), and the image (write).
 *
 * References: Unreal Engine 5's MegaLights documentation (`r.MegaLights.Debug` visualisations) and its Light Complexity
 * view mode; Narkowicz and Costa, "MegaLights: Stochastic Direct Lighting in Unreal Engine 5", SIGGRAPH 2025
 * Advances (ideas only).
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, GpuKernel, type GpuBuffer, type GpuDevice, type GpuKernelSpec } from "../gpuKernels/webgpu";
import { shaderSource } from "../shaderSource/shaderSource";
import { MAX_HISTORY } from "./denoise";
import { SAMPLE_PACKED, SAMPLE_SOURCE } from "./layout";
import { manyLightsMathWgsl, MAX_SAMPLES } from "./sampling";

/** The image's modes, one per debug view. */
export const ML_DEBUG_MODE = { COMPLEXITY: 0, PICKED: 1, LISTED: 2, TRACE: 3, NOISY: 4, HISTORY: 5, RATIO: 6 } as const;

export const ML_DEBUG_COLOURS = shaderSource(/* KSL */ `
FN(KV3, mlDebugHue, KF h) {
  VAR(KF, r) = clamp(abs(fract(h) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
  VAR(KF, g) = clamp(2.0 - abs(fract(h) * 6.0 - 2.0), 0.0, 1.0);
  VAR(KF, b) = clamp(2.0 - abs(fract(h) * 6.0 - 4.0), 0.0, 1.0);
  return KV3(r, g, b);
}
FN(KV4, mlDebugHeat, KU count, KU most, KF brightness) {
  if (count == 0u) {
    return KV4(0.04, 0.04, 0.07, 0.6);
  }
  VAR(KF, t) = clamp(KF(count) / KF(max(most, 1u)), 0.0, 1.0);
  VAR(KV3, c) = mlDebugHue(0.66 * (1.0 - t)) * clamp(brightness, 0.0, 1.0);
  return KV4(c.x, c.y, c.z, 0.75);
}
FN(KV3, mlDebugHash, KU index) {
  VAR(KU, h) = index * 2654435761u;
  h = (h ^ (h >> 15u)) * 2246822519u;
  h = h ^ (h >> 13u);
  VAR(KV3, c) = mlDebugHue(KF(h & 1023u) / 1024.0);
  return c * 0.85 + KV3(0.15);
}
FN(KV4, mlDebugPicked, KU bits) {
  if (bits == 4294967295u) {
    return KV4(0.0, 0.0, 0.0, 0.0);
  }
  VAR(KV3, c) = mlDebugHash(bits & ${SAMPLE_PACKED.INDEX_MASK}u);
  return KV4(c.x, c.y, c.z, 0.8);
}
FN(KV3, mlDebugSource, KU bits) {
  VAR(KU, source) = (bits >> ${SAMPLE_PACKED.SOURCE_SHIFT}u) & ${SAMPLE_PACKED.SOURCE_MASK}u;
  if (source == ${SAMPLE_SOURCE.SCREEN}u) {
    if ((bits & ${SAMPLE_PACKED.BLOCKED}u) != 0u) {
      return KV3(0.9, 0.15, 0.1);
    }
    return KV3(0.2, 0.8, 0.25);
  }
  if (source == ${SAMPLE_SOURCE.VIRTUAL_MAP}u) {
    return KV3(0.2, 0.4, 1.0);
  }
  if (source == ${SAMPLE_SOURCE.DISTANCE_FIELD}u) {
    return KV3(0.1, 0.85, 0.85);
  }
  if (source == ${SAMPLE_SOURCE.UNKNOWN}u) {
    return KV3(1.0, 0.1, 0.9);
  }
  return KV3(0.5, 0.5, 0.5);
}
FN(KV4, mlDebugTone, KV3 c, KF exposure) {
  VAR(KV3, e) = max(c * exposure, KV3(0.0));
  VAR(KV3, t) = e / (e + KV3(1.0));
  return KV4(sqrt(t.x), sqrt(t.y), sqrt(t.z), 1.0);
}
FN(KV4, mlDebugHistory, KF frames, KF confidence) {
  VAR(KF, t) = clamp((frames - 1.0) / (${MAX_HISTORY.toFixed(1)} - 1.0), 0.0, 1.0);
  return KV4(1.0 - t, t, clamp(confidence, 0.0, 1.0) * 0.8, 1.0);
}
FN(KV4, mlDebugRatio, KF ratio) {
  VAR(KF, g) = clamp(ratio, 0.0, 1.0);
  return KV4(g, g, g, 1.0);
}
`);

const WORKGROUP = 64;

function debugWgsl(): string {
  return /* wgsl */ `
${manyLightsMathWgsl()}
${ML_DEBUG_COLOURS.text("wgsl")}

@group(0) @binding(0) var<storage, read> params: MlParams;
@group(0) @binding(1) var<storage, read> cells: array<MlCell>;
@group(0) @binding(2) var<storage, read> samples: array<MlSample>;
@group(0) @binding(3) var<storage, read> visibleLists: array<MlList>;
@group(0) @binding(4) var<storage, read> raw: array<vec4u>;
@group(0) @binding(5) var<storage, read> history: array<vec4u>;
@group(0) @binding(6) var<storage, read> debugMode: array<u32>;
@group(0) @binding(7) var depthTex: texture_2d<f32>;
@group(0) @binding(8) var diffuseTex: texture_2d<f32>;
@group(0) @binding(9) var image: texture_storage_2d<rgba16float, write>;

fn samplePixelOf(px: vec2u) -> vec2u {
  if (params.sampleStride > 1u) {
    return min(px / 2u, vec2u(params.sampleWidth - 1u, params.sampleHeight - 1u));
  }
  return min(px, vec2u(params.sampleWidth - 1u, params.sampleHeight - 1u));
}

fn colourOf(px: vec2u, i: u32, mode: u32) -> vec4f {
  let d = textureLoad(depthTex, vec2i(px), 0).r;
  if (mlIsSky(d, params.far)) {
    return vec4f(0.0);
  }
  if (mode == ${ML_DEBUG_MODE.COMPLEXITY}u) {
    let slice = mlDepthSlice(d, params.near, params.far);
    let tile = px / ML_GRID_TILE;
    let c = cells[(slice * params.tilesY + tile.y) * params.tilesX + tile.x];
    return mlDebugHeat(c.count, params.cellLights, 1.0);
  }
  let sp = samplePixelOf(px);
  let n = min(params.samples, ${MAX_SAMPLES}u);
  if (mode == ${ML_DEBUG_MODE.PICKED}u) {
    return mlDebugPicked(samples[mlSampleIndex(sp.x, sp.y, 0u, params.sampleWidth, params.sampleHeight)].light);
  }
  let lighting = raw[i];
  let last = unpack2x16float(lighting.w);
  if (mode == ${ML_DEBUG_MODE.LISTED}u) {
    let lt = px / ML_LIST_TILE;
    let count = min(visibleLists[lt.y * params.listTilesX + lt.x].count, ML_LIST_CAPACITY);
    return mlDebugHeat(count, min(params.listLights, ML_LIST_CAPACITY), 0.3 + 0.7 * clamp(last.y, 0.0, 1.0));
  }
  if (mode == ${ML_DEBUG_MODE.TRACE}u) {
    var sum = vec3f(0.0);
    var seen = 0.0;
    for (var k = 0u; k < n; k = k + 1u) {
      let packed = samples[mlSampleIndex(sp.x, sp.y, k, params.sampleWidth, params.sampleHeight)].light;
      if (packed == ML_NONE) {
        continue;
      }
      sum = sum + mlDebugSource(packed);
      seen = seen + 1.0;
    }
    if (seen < 0.5) {
      return vec4f(0.0);
    }
    return vec4f(sum / seen, 0.8);
  }
  if (mode == ${ML_DEBUG_MODE.NOISY}u) {
    let a = unpack2x16float(lighting.x);
    let b = unpack2x16float(lighting.y);
    let c = unpack2x16float(lighting.z);
    return mlDebugTone(vec3f(a, b.x) + vec3f(b.y, c), params.exposure);
  }
  if (mode == ${ML_DEBUG_MODE.HISTORY}u) {
    return mlDebugHistory(unpack2x16float(history[i].w).y, last.y);
  }
  return mlDebugRatio(textureLoad(diffuseTex, vec2i(px), 0).a);
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * ${WORKGROUP}u;
  let w = u32(params.size.x);
  if (i >= w * u32(params.size.y)) {
    return;
  }
  let px = vec2u(i % w, i / w);
  textureStore(image, vec2i(px), colourOf(px, i, debugMode[0]));
}
`;
}

/** The debug image's kernel. */
export const DEBUG_KERNEL: GpuKernelSpec = {
  label: "many lights debug",
  code: debugWgsl(),
  entryPoints: ["main"],
  bindings: [
    { binding: 0, kind: "read" },
    { binding: 1, kind: "read" },
    { binding: 2, kind: "read" },
    { binding: 3, kind: "read" },
    { binding: 4, kind: "read" },
    { binding: 5, kind: "read" },
    { binding: 6, kind: "read" },
    { binding: 7, kind: "texture" },
    { binding: 8, kind: "texture" },
    { binding: 9, kind: "writeTexture" },
  ],
  workgroup: WORKGROUP,
};

/** What the debug pass reads and writes. The two histories are the filter's; `latest` says which it wrote last. */
export interface DebugInputs {
  params: GpuBuffer;
  cells: GpuBuffer;
  samples: GpuBuffer;
  lists: GpuBuffer;
  raw: GpuBuffer;
  histories: readonly [GpuBuffer, GpuBuffer];
  depth: unknown;
  /** The diffuse output's view (its alpha is the ratio). */
  diffuse: unknown;
  /** The image's storage view. */
  image: unknown;
  version: number;
}

/** One view's debug pass. Made the first time a debug view is asked for; a steady frame makes nothing. */
export class ManyLightsDebug {
  private readonly kernel: GpuKernel;
  private readonly mode: GpuBuffer;
  private readonly modeWords = new Uint32Array(4);
  private written = -1;
  private readonly dispatches = [{ entry: "main", items: 0 }];
  private boundVersion = -1;
  private bound: DebugInputs | null = null;
  private readonly groups: [unknown, unknown] = [null, null];
  private readonly resources = [0, 1].map((h) => (): { binding: number; buffer?: GpuBuffer; view?: unknown }[] => {
    const b = this.bound!;
    return [
      { binding: 0, buffer: b.params },
      { binding: 1, buffer: b.cells },
      { binding: 2, buffer: b.samples },
      { binding: 3, buffer: b.lists },
      { binding: 4, buffer: b.raw },
      { binding: 5, buffer: b.histories[h] },
      { binding: 6, buffer: this.mode },
      { binding: 7, view: b.depth },
      { binding: 8, view: b.diffuse },
      { binding: 9, view: b.image },
    ];
  });

  constructor(device: GpuDevice) {
    this.kernel = new GpuKernel(device, DEBUG_KERNEL);
    this.mode = device.createBuffer({ size: 16, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label: "many lights debug mode" });
  }

  get ready(): Promise<string[]> {
    return this.kernel.ready;
  }

  /**
   * Record the image of `mode` (`ML_DEBUG_MODE`) over the `width × height` viewport, reading history `latest` (0 or 1).
   * The mode is uploaded on `write` only when it changes.
   */
  encode(encoder: GpuEncoder, write: (buffer: GpuBuffer, words: Uint32Array) => void, inputs: DebugInputs, mode: number, latest: number, width: number, height: number): void {
    if (mode !== this.written) {
      this.written = mode;
      this.modeWords[0] = mode;
      write(this.mode, this.modeWords);
    }
    if (inputs.version !== this.boundVersion || this.groups[0] === null) {
      this.boundVersion = inputs.version;
      this.bound = inputs;
      this.kernel.invalidate();
      this.groups[0] = this.kernel.group("history 0", this.resources[0]!);
      this.groups[1] = this.kernel.group("history 1", this.resources[1]!);
    }
    this.dispatches[0]!.items = width * height;
    this.kernel.encode(encoder, this.groups[latest & 1], this.dispatches);
  }

  dispose(): void {
    this.kernel.dispose();
    this.mode.destroy();
  }
}

