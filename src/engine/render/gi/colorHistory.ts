/**
 * The finished opaque colour kept for the next frame, with mips (ADR 0784 §6, T39): what the gather's and the
 * reflections' screen traces read where a ray hits something on screen (`giSceneColorAt`, `probeTrace.ts`). Each frame,
 * after the camera's opaque image is finished, one compute pass copies its level 0 into this texture's corner (the
 * view's sub-rectangle under a dynamic resolution, row 0 at the bottom as the frame's targets hold it) and the next
 * passes fill the mips, each a 2×2 box of the level above. The view pass reads it the next frame, before the copy
 * overwrites it, in encoder order: one texture is enough.
 *
 * Linear HDR, not pre-exposed (ADR 0707: the scene colour isn't either), `rgba16float`. Made when the camera's
 * allocated size changes; a steady frame writes nothing and makes nothing (the size block is written on a resize only).
 * Renderer-neutral, no Babylon; the frame graph's task (`babylon/giTask.ts`) hands it the image's GPU texture view.
 * Internal: not public API.
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, type GpuBuffer } from "../gpuKernels/webgpu";
import type { GiDevice } from "./create";

/** Mips beyond level 0: the screen traces' cones read at most `roughness × 4` (`reflections.ts`), the gather's a few. */
export const COLOR_HISTORY_MIPS = 5;

const TEXTURE = { TEXTURE_BINDING: 0x04, STORAGE_BINDING: 0x08 } as const;
/** Uniform blocks per level, one 256-byte slot each (WebGPU's minimum uniform offset alignment). */
const SLOT = 256;
/** Bytes of a level's block (`ColorLevel`). */
const LEVEL_BYTES = 24;

/** WGSL: level 0 copied from the frame's image, and a level from the one above. */
export const COLOR_HISTORY_WGSL = /* wgsl */ `
struct ColorLevel {
  size: vec2u,
  sourceSize: vec2u,
  // Where the view's rectangle starts in the frame's image (level 0's copy).
  origin: vec2i,
}

@group(0) @binding(0) var colorSource: texture_2d<f32>;
@group(0) @binding(1) var colorLevel: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var<uniform> level: ColorLevel;

@compute @workgroup_size(8, 8)
fn colorCopy(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= level.size.x || id.y >= level.size.y) {
    return;
  }
  let c = textureLoad(colorSource, vec2i(id.xy) + level.origin, 0);
  // A NaN or an infinity in the image would spread through every mip and every ray that reads it.
  let finite = select(vec3f(0.0), c.rgb, (c.rgb == c.rgb) & (abs(c.rgb) < vec3f(65504.0)));
  textureStore(colorLevel, vec2i(id.xy), vec4f(max(finite, vec3f(0.0)), 1.0));
}

@compute @workgroup_size(8, 8)
fn colorDown(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= level.size.x || id.y >= level.size.y) {
    return;
  }
  let last = vec2i(level.sourceSize) - 1;
  let p = vec2i(id.xy) * 2;
  let sum = textureLoad(colorSource, min(p, last), 0) + textureLoad(colorSource, min(p + vec2i(1, 0), last), 0)
    + textureLoad(colorSource, min(p + vec2i(0, 1), last), 0) + textureLoad(colorSource, min(p + vec2i(1, 1), last), 0);
  textureStore(colorLevel, vec2i(id.xy), vec4f(sum.rgb * 0.25, 1.0));
}
`;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Texture = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

/** One camera's colour history. */
export class ColorHistory {
  /** The texture's view over every level (null before the first copy): `GiView.sceneColorHistory`. */
  view: unknown = null;
  /** Its levels beyond 0 (`GiView.sceneColorMips`). */
  mips = 0;
  private texture: Texture | null = null;
  private levels: unknown[] = [];
  private uniform: GpuBuffer | null = null;
  private readonly sizes = new Uint32Array((COLOR_HISTORY_MIPS + 1) * (SLOT / 4));
  private allocatedWidth = 0;
  private allocatedHeight = 0;
  private width = 0;
  private height = 0;
  private source: unknown = null;
  private copyGroup: unknown = null;
  private downGroups: unknown[] = [];
  private readonly copy: unknown;
  private readonly down: unknown;

  constructor(private readonly device: GiDevice) {
    const module = device.createShaderModule({ label: "gi.colorHistory", code: COLOR_HISTORY_WGSL });
    this.copy = device.createComputePipeline({ label: "gi.colorCopy", layout: "auto", compute: { module, entryPoint: "colorCopy" } });
    this.down = device.createComputePipeline({ label: "gi.colorDown", layout: "auto", compute: { module, entryPoint: "colorDown" } });
  }

  /**
   * Records the copy of `source` (a texture view of the finished opaque image, level 0; null: nothing this frame) at
   * `width × height` in its corner of a target allocated at `allocatedWidth × allocatedHeight`, and its mips.
   */
  encode(encoder: GpuEncoder, source: unknown, width: number, height: number, allocatedWidth: number, allocatedHeight: number): void {
    if (!source || width < 1 || height < 1) return;
    if (allocatedWidth !== this.allocatedWidth || allocatedHeight !== this.allocatedHeight || !this.texture) this.allocate(allocatedWidth, allocatedHeight);
    if (width !== this.width || height !== this.height) this.resize(width, height);
    if (source !== this.source) {
      this.source = source;
      this.copyGroup = this.group(this.copy, source, this.levels[0], 0);
    }
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.copy);
    pass.setBindGroup(0, this.copyGroup);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
    pass.setPipeline(this.down);
    let w = width, h = height;
    for (let k = 1; k <= this.mips; k++) {
      w = Math.max(1, (w + 1) >> 1);
      h = Math.max(1, (h + 1) >> 1);
      pass.setBindGroup(0, this.downGroups[k - 1]);
      pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8), 1);
    }
    pass.end();
  }

  dispose(): void {
    this.texture?.destroy();
    this.uniform?.destroy();
    this.texture = null;
    this.uniform = null;
    this.view = null;
  }

  private allocate(width: number, height: number): void {
    this.texture?.destroy();
    this.uniform?.destroy();
    this.allocatedWidth = width;
    this.allocatedHeight = height;
    const levels = Math.floor(Math.log2(Math.max(1, width, height))) + 1;
    this.mips = Math.min(COLOR_HISTORY_MIPS, levels - 1);
    const texture = (this.texture = this.device.createTexture({ label: "gi.colorHistory", size: [width, height, 1], format: "rgba16float", mipLevelCount: this.mips + 1, usage: TEXTURE.TEXTURE_BINDING | TEXTURE.STORAGE_BINDING }));
    this.view = texture.createView();
    this.levels = [];
    for (let k = 0; k <= this.mips; k++) this.levels.push(texture.createView({ baseMipLevel: k, mipLevelCount: 1 }));
    this.uniform = this.device.createBuffer({ label: "gi.colorHistory.levels", size: (this.mips + 1) * SLOT, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.downGroups = [];
    for (let k = 1; k <= this.mips; k++) this.downGroups.push(this.group(this.down, this.levels[k - 1], this.levels[k], k));
    this.source = null;
    this.width = this.height = 0;
  }

  /** The levels' sizes for a view of `width × height` (written on a change only). */
  private resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    const s = this.sizes;
    let w = width, h = height;
    for (let k = 0; k <= this.mips; k++) {
      const at = k * (SLOT / 4);
      s[at + 2] = w;
      s[at + 3] = h;
      if (k > 0) {
        w = Math.max(1, (w + 1) >> 1);
        h = Math.max(1, (h + 1) >> 1);
      }
      s[at] = w;
      s[at + 1] = h;
    }
    this.device.queue.writeBuffer(this.uniform!, 0, s.buffer, 0, (this.mips + 1) * SLOT);
  }

  private group(pipeline: unknown, source: unknown, target: unknown, k: number): unknown {
    return this.device.createBindGroup({
      label: `gi.colorHistory${k}`,
      layout: (pipeline as { getBindGroupLayout(i: number): unknown }).getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: source },
        { binding: 1, resource: target },
        { binding: 2, resource: { buffer: this.uniform, offset: k * SLOT, size: LEVEL_BYTES } },
      ],
    });
  }
}
