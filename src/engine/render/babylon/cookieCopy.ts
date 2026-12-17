/**
 * Render-texture cookies on the GPU (ADR 0785 §2.2, ADR 0109; WebGPU): each frame a render texture's cookie is used, every
 * level of its slot in the cookie atlas is drawn from the render texture, one render pass a level over the level's texels
 * wholly inside the slot (`lights/cookieCopy.ts` holds the kernel, its KSL tested as JavaScript). The draw reads the
 * render texture as its camera left it, so a cookie shows the render texture one frame late.
 *
 * Relies on Babylon internals (`_device`, `_renderEncoder`, `_endCurrentRenderPass`, a texture's `_hardwareTexture`), as
 * `cascadeCopy.ts` does: re-check on each Babylon upgrade. Not public API (ADR 0010).
 */
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import { BUFFER, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import { COOKIE_COPY, COOKIE_COPY_FLOATS, writeCookieCopy, type CookieCopySource } from "../lights/cookieCopy";
import type { CookieProjection } from "../lights/cookieTexels";
import type { CookieRect } from "../lights/cookies";

// The few WebGPU types used (the DOM lib in this TypeScript has none).
interface Texture {
  readonly format: string;
  readonly usage: number;
  readonly mipLevelCount: number;
  createView(d?: object): unknown;
}
interface Pass {
  setPipeline(p: Pipeline): void;
  setBindGroup(i: number, group: unknown): void;
  setViewport(x: number, y: number, width: number, height: number, minDepth: number, maxDepth: number): void;
  draw(vertices: number): void;
  end(): void;
}
interface Pipeline {
  getBindGroupLayout(i: number): unknown;
}
interface Internals {
  readonly isWebGPU?: boolean;
  _device?: GpuDevice & { createRenderPipelineAsync(d: object): Promise<Pipeline> };
  _renderEncoder?: { beginRenderPass(d: object): Pass };
  _endCurrentRenderPass?(): void;
}

/** GPUTextureUsage.RENDER_ATTACHMENT. */
const RENDER_ATTACHMENT = 0x10;
/** Bytes between two levels' parameters (a uniform buffer offset's alignment). */
const STRIDE = 256;

const PROGRAM = /* wgsl */ `
struct CopyLevel { rect: vec4f, lvl: vec4f, src: vec4f, f01: vec4f, f23: vec4f, f45: vec4f, extra: vec4f, area: vec4f }
@group(0) @binding(0) var<uniform> job: CopyLevel;
@group(0) @binding(1) var cookieSource: texture_2d<f32>;
@group(0) @binding(2) var cookieSourceSampler: sampler;
@group(0) @binding(3) var cookieWrap: texture_2d<f32>;
@group(0) @binding(4) var cookieWrapSampler: sampler;
${COOKIE_COPY.text("wgsl", { declarations: "omit" })}
@vertex fn corner(@builtin(vertex_index) v: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((v << 1u) & 2u), f32(v & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn texel(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return vec4f(mycoCookieCopy(p.xy, job.rect, job.lvl, job.src, job.f01, job.f23, job.f45, job.extra), 1.0);
}`;

const gpuTexture = (t: InternalTexture | null | undefined): Texture | null => (t?._hardwareTexture as { underlyingResource?: Texture } | null | undefined)?.underlyingResource ?? null;

/** One render-texture cookie's copy: its parameters a level, bind groups and the texels each level draws. */
interface Copy {
  rect: CookieRect | null;
  projection: CookieProjection;
  source: Texture | null;
  width: number;
  height: number;
  readonly buffer: GpuBuffer;
  readonly groups: unknown[];
  /** x, y, width, height a level drawn. */
  readonly areas: number[];
  levels: number;
}

/** The atlas's passes, a level each: made once per atlas texture and reused. */
interface Target {
  readonly texture: Texture;
  readonly passes: { colorAttachments: { view: unknown; loadOp: "load"; storeOp: "store" }[]; label: string }[];
}

/** @internal The GPU copies of one cookie atlas's render-texture cookies. */
export class CookieCopies {
  private readonly engine: Internals;
  private pipeline: Pipeline | null = null;
  private asked = false;
  private disposed = false;
  private clamped: unknown = null;
  private wrapped: unknown = null;
  private target: Target | null = null;
  private readonly copies = new Map<string, Copy>();
  private readonly params = new Float32Array(COOKIE_COPY_FLOATS);
  private readonly area = [0, 0, 0, 0];
  private readonly source: { width: number; height: number; srgb: boolean; topRowFirst: boolean } = { width: 1, height: 1, srgb: false, topRowFirst: true };

  constructor(engine: unknown) {
    this.engine = engine as Internals;
  }

  /** Why render-texture cookies can't be drawn here (null: they can): WebGPU only, into an atlas that can be drawn into. */
  unavailable(atlas: InternalTexture | null): string | null {
    const e = this.engine;
    if (!e.isWebGPU || !e._device || !e._endCurrentRenderPass) return "render-texture cookies are drawn on WebGPU only";
    const t = gpuTexture(atlas);
    if (t && !(t.usage & RENDER_ATTACHMENT)) return "the cookie atlas can't be drawn into on this device";
    return null;
  }

  /**
   * Draw `source` into `rect` of `atlas` for a light of `projection`, every level, under `key`. False when nothing was
   * drawn (the program still compiling, or a texture not on the GPU yet): the light then draws without its cookie.
   */
  draw(key: string, atlas: InternalTexture, source: InternalTexture, rect: CookieRect, projection: CookieProjection): boolean {
    const into = gpuTexture(atlas), from = gpuTexture(source);
    if (!into || !from || !this.ready(into)) return false;
    const e = this.engine, device = e._device!;
    const target = this.targetOf(into);
    let c = this.copies.get(key);
    if (!c) {
      c = { rect: null, projection, source: null, width: 0, height: 0, buffer: device.createBuffer({ label: `myco cookie copy ${key}`, size: STRIDE * 16, usage: BUFFER.UNIFORM | BUFFER.COPY_DST }), groups: [], areas: [], levels: 0 };
      this.copies.set(key, c);
    }
    if (c.rect !== rect || c.projection !== projection || c.source !== from || c.width !== source.width || c.height !== source.height) this.prepare(c, from, source, rect, projection);
    e._endCurrentRenderPass!();
    const encoder = e._renderEncoder!;
    for (let l = 0; l < c.levels; l++) {
      const pass = encoder.beginRenderPass(target.passes[Math.min(l, target.passes.length - 1)]!);
      pass.setPipeline(this.pipeline!);
      pass.setBindGroup(0, c.groups[l]);
      pass.setViewport(c.areas[l * 4]!, c.areas[l * 4 + 1]!, c.areas[l * 4 + 2]!, c.areas[l * 4 + 3]!, 0, 1);
      pass.draw(3);
      pass.end();
    }
    return c.levels > 0;
  }

  /** Forget `key`'s copy (its cookie left the atlas). */
  forget(key: string): void {
    const c = this.copies.get(key);
    if (!c) return;
    c.buffer.destroy();
    this.copies.delete(key);
  }

  dispose(): void {
    this.disposed = true;
    for (const c of this.copies.values()) c.buffer.destroy();
    this.copies.clear();
    this.target = null;
  }

  /** Whether the program has compiled for the atlas's format (asking for it the first time). */
  private ready(into: Texture): boolean {
    if (this.asked) return this.pipeline !== null;
    this.asked = true;
    const device = this.engine._device!;
    const module = device.createShaderModule({ label: "myco cookie copy", code: PROGRAM });
    this.clamped = device.createSampler!({ label: "myco cookie copy", magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    this.wrapped = device.createSampler!({ label: "myco cookie copy wrap", magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", addressModeU: "repeat", addressModeV: "clamp-to-edge" });
    device
      .createRenderPipelineAsync({
        label: "myco cookie copy",
        layout: "auto",
        vertex: { module, entryPoint: "corner" },
        fragment: { module, entryPoint: "texel", targets: [{ format: into.format }] },
        primitive: { topology: "triangle-list" },
      })
      .then(
        (p) => {
          if (!this.disposed) this.pipeline = p;
        },
        (err: unknown) => console.warn(`[myco] render-texture cookies aren't drawn: ${String((err as Error)?.message ?? err).split("\n")[0]}`),
      );
    return false;
  }

  /** The atlas's per-level passes, made again when the atlas's texture changes (a new size). */
  private targetOf(into: Texture): Target {
    if (this.target?.texture === into) return this.target;
    const passes = [];
    for (let l = 0; l < into.mipLevelCount; l++) {
      const view = into.createView({ dimension: "2d", baseMipLevel: l, mipLevelCount: 1 });
      passes.push({ label: "myco cookie copy", colorAttachments: [{ view, loadOp: "load" as const, storeOp: "store" as const }] });
    }
    return (this.target = { texture: into, passes });
  }

  /** Write a copy's parameters a level and make its bind groups (a new rectangle, projection or render texture). */
  private prepare(c: Copy, from: Texture, source: InternalTexture, rect: CookieRect, projection: CookieProjection): void {
    const device = this.engine._device!;
    const s = this.source;
    s.width = source.width;
    s.height = source.height;
    // An 8-bit render texture holds the camera's sRGB-encoded colour as plain numbers; an `-srgb` one decodes on read.
    s.srgb = /^(rgba8unorm|bgra8unorm)$/.test(from.format);
    s.topRowFirst = true; // WebGPU draws a render target's top row first
    const view = from.createView();
    const layout = this.pipeline!.getBindGroupLayout(0);
    c.groups.length = 0;
    c.areas.length = 0;
    let levels = 0;
    for (let l = 0; l < rect.mips && l < 16; l++) {
      if (!writeCookieCopy(rect, l, projection, s as CookieCopySource, this.params, 0, this.area)) break;
      device.queue.writeBuffer(c.buffer, l * STRIDE, this.params);
      c.areas.push(this.area[0]!, this.area[1]!, this.area[2]!, this.area[3]!);
      c.groups.push(
        device.createBindGroup({
          label: "myco cookie copy",
          layout,
          entries: [
            { binding: 0, resource: { buffer: c.buffer, offset: l * STRIDE, size: COOKIE_COPY_FLOATS * 4 } },
            { binding: 1, resource: view },
            { binding: 2, resource: this.clamped },
            { binding: 3, resource: view },
            { binding: 4, resource: this.wrapped },
          ],
        }),
      );
      levels++;
    }
    c.levels = levels;
    c.rect = rect;
    c.projection = projection;
    c.source = from;
    c.width = source.width;
    c.height = source.height;
  }
}
