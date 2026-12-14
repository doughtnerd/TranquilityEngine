/**
 * What a cascade's still casters drew, set aside while movers are drawn over it (ADR 0741; WebGPU): a layer is saved by
 * copying it whole (WebGPU can't copy part of a depth texture), and the rectangles movers covered are restored by drawing
 * them from the copy. A copy takes as much memory as the layer, so a layer no mover enters has none.
 *
 * Relies on Babylon internals (`_renderEncoder`, `_endCurrentRenderPass`, a texture's `_hardwareTexture`): re-check on each
 * Babylon upgrade. Not public API (ADR 0010).
 */
import type { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture.js";
import { BUFFER, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import { MOST_RECTS } from "../lights/cachedCascade";

// The few WebGPU types used (the DOM lib in this TypeScript has none).
interface Texture {
  readonly format: string;
  readonly usage: number;
  readonly sampleCount: number;
  createView(d?: object): unknown;
  destroy(): void;
}
interface Pass {
  setPipeline(p: Pipeline): void;
  setBindGroup(i: number, group: unknown): void;
  draw(vertices: number, instances: number): void;
  end(): void;
}
interface Pipeline {
  getBindGroupLayout(i: number): unknown;
}
interface Internals {
  _device: GpuDevice & { createRenderPipelineAsync(d: object): Promise<Pipeline> };
  _renderEncoder: { copyTextureToTexture(from: object, to: object, size: readonly number[]): void; beginRenderPass(d: object): Pass };
  _endCurrentRenderPass(): void;
  readonly onEndFrameObservable: AbstractEngine["onEndFrameObservable"];
}

/** GPUTextureUsage flags. */
const TEXTURE = { COPY_SRC: 0x01, COPY_DST: 0x02, TEXTURE_BINDING: 0x04 } as const;

interface Layer {
  readonly depth: Texture;
  readonly color: Texture | null;
  readonly rects: GpuBuffer;
  readonly group: unknown;
}

const RESTORE = (color: boolean): string => /* wgsl */ `
struct Rects { size: vec4f, at: array<vec4f, ${MOST_RECTS}> }
@group(0) @binding(0) var<uniform> rects: Rects;
@group(0) @binding(1) var depths: texture_depth_2d;
${color ? "@group(0) @binding(2) var colors: texture_2d<f32>;" : ""}
@vertex fn corner(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> @builtin(position) vec4f {
  let r = rects.at[i];
  let at = vec2f(select(r.x, r.z, (v & 1u) == 1u), select(r.y, r.w, v >= 2u)) / rects.size.xy;
  return vec4f(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
}
struct Texel { @builtin(frag_depth) depth: f32, ${color ? "@location(0) color: vec4f" : ""} }
@fragment fn texel(@builtin(position) p: vec4f) -> Texel {
  let at = vec2i(p.xy);
  var t: Texel;
  t.depth = textureLoad(depths, at, 0);
  ${color ? "t.color = textureLoad(colors, at, 0);" : ""}
  return t;
}`;

const gpuTexture = (t: InternalTexture | null | undefined): Texture | null => (t?._hardwareTexture as { underlyingResource?: Texture } | null | undefined)?.underlyingResource ?? null;

/** @internal The copies of one cascaded map's layers. */
export class CascadeCopy {
  private readonly engine: Internals;
  private depth: Texture | null = null;
  private color: Texture | null = null;
  private readonly layers: Layer[] = [];
  private pipeline: Pipeline | null = null;
  private asked = false;
  private disposed = false;

  constructor(
    private readonly generator: CascadedShadowGenerator,
    private readonly map: RenderTargetTexture,
    private readonly size: number,
  ) {
    this.engine = map.getScene()!.getEngine() as unknown as Internals;
  }

  /** Whether layers can be saved and restored now: the map's textures allow it and the shader has compiled. */
  ready(): boolean {
    if (this.asked) return this.pipeline !== null;
    // A map filtered from its depths alone (PCF) draws nothing into its colours, and nothing reads them.
    const depthOnly = this.generator.filter === ShadowGenerator.FILTER_PCF;
    const depth = gpuTexture(this.map.depthStencilTexture), color = depthOnly ? null : gpuTexture(this.map.getInternalTexture());
    if (!depth || (!color && !depthOnly)) return false;
    this.asked = true;
    if (!(depth.usage & TEXTURE.COPY_SRC) || (color && !(color.usage & TEXTURE.COPY_SRC)) || depth.sampleCount !== 1) return false;
    this.depth = depth;
    this.color = color;
    const device = this.engine._device;
    const module = device.createShaderModule({ label: "myco cascade restore", code: RESTORE(!!color) });
    device
      .createRenderPipelineAsync({
        label: "myco cascade restore",
        layout: "auto",
        vertex: { module, entryPoint: "corner" },
        fragment: { module, entryPoint: "texel", targets: color ? [{ format: color.format }] : [] },
        primitive: { topology: "triangle-strip" },
        depthStencil: { format: depth.format, depthWriteEnabled: true, depthCompare: "always" },
      })
      .then(
        (p) => {
          if (!this.disposed) this.pipeline = p;
        },
        (e: unknown) => console.warn(`[myco] cascaded shadows are drawn whole each frame: ${String((e as Error)?.message ?? e).split("\n")[0]}`),
      );
    return false;
  }

  save(layer: number): void {
    const e = this.engine, to = this.layer(layer);
    e._endCurrentRenderPass();
    const copy = (from: Texture, into: Texture) => e._renderEncoder.copyTextureToTexture({ texture: from, origin: [0, 0, layer] }, { texture: into }, [this.size, this.size, 1]);
    copy(this.depth!, to.depth);
    if (this.color) copy(this.color, to.color!);
  }

  /** Put back `rects` (x, y, then the far x, y, in texels). Once a layer a frame: they are written before the frame draws. */
  restore(layer: number, rects: readonly number[]): void {
    const e = this.engine, from = this.layer(layer);
    e._endCurrentRenderPass();
    e._device.queue.writeBuffer(from.rects, 0, new Float32Array([this.size, this.size, 0, 0, ...rects]));
    const view = (t: Texture) => t.createView({ dimension: "2d", baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: 0, mipLevelCount: 1 });
    const pass = e._renderEncoder.beginRenderPass({
      label: "myco cascade restore",
      colorAttachments: this.color ? [{ view: view(this.color), loadOp: "load", storeOp: "store" }] : [],
      depthStencilAttachment: { view: view(this.depth!), depthLoadOp: "load", depthStoreOp: "store" },
    });
    pass.setPipeline(this.pipeline!);
    pass.setBindGroup(0, from.group);
    pass.draw(4, rects.length / 4);
    pass.end();
  }

  private layer(layer: number): Layer {
    const made = this.layers[layer];
    if (made) return made;
    const device = this.engine._device;
    const like = (t: Texture, name: string): Texture =>
      device.createTexture!({ label: `myco cascade ${layer} ${name}`, size: [this.size, this.size], format: t.format, usage: TEXTURE.COPY_DST | TEXTURE.TEXTURE_BINDING });
    const depth = like(this.depth!, "depth"), color = this.color && like(this.color, "color");
    const rects = device.createBuffer({ label: "myco cascade restore", size: 16 * (MOST_RECTS + 1), usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    const entries: object[] = [
      { binding: 0, resource: { buffer: rects } },
      { binding: 1, resource: depth.createView({ aspect: "depth-only" }) },
    ];
    if (color) entries.push({ binding: 2, resource: color.createView() });
    return (this.layers[layer] = { depth, color, rects, group: device.createBindGroup({ layout: this.pipeline!.getBindGroupLayout(0), entries }) });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const layers = this.layers.filter(Boolean);
    this.layers.length = 0;
    // The map may be disposed by now (its own dispose calls this), and then has no scene to ask for the engine.
    this.engine.onEndFrameObservable.addOnce(() => {
      for (const l of layers) {
        l.depth.destroy();
        l.color?.destroy();
        l.rects.destroy();
      }
    });
  }
}
