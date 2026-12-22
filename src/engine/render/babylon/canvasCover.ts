/**
 * ADR 0821 (gap 17): the picture a canvas shows while its frames are drawn off it.
 *
 * A quality tier's change compiles every material's shaders and pipelines again, and the frames that do it draw in
 * full (the graph in its new passes, the warm-up's batches) with draws skipped while their pipelines compile. Unreal
 * blocks while it applies such a setting and the last image stays on screen. Here those frames are drawn, off the
 * canvas, and the canvas shows the last whole frame of the old tier.
 *
 * The canvas can't simply be left alone: a tier with another render scale resizes its drawing buffer, and the browser
 * clears a resized canvas (the owner's run, Cinematic → Low: the clear colour for the whole wait). So the picture is
 * kept as a texture: each frame drawn onto the canvas is copied into it (`keep`, one texture copy a frame), and each
 * covered frame draws it onto the canvas at whatever size the canvas has now (`show`).
 *
 * WebGPU only, through Babylon's internals (`_device`, `_context`, `_renderEncoder`, `_endCurrentRenderPass`) and a
 * patch of its `_startMainRenderPass` (`patches/`): while `_mycoMainTarget` holds a texture the main pass draws into
 * it in the canvas's place (the same format, size and sample counts, so every pipeline made is the one the shown frame
 * uses), and `_mycoMainDrawn` says what the frame's main pass drew into. Elsewhere pipelines compile inside the draw
 * that needs them, nothing is skipped, and frames are shown as drawn. Internal: not public API.
 */

// The WebGPU shapes used here (the project builds without WebGPU's type declarations).
interface GpuTexture {
  readonly width: number;
  readonly height: number;
  createView(): object;
  destroy(): void;
}
interface GpuPass {
  setPipeline(pipeline: object): void;
  setBindGroup(index: number, group: object): void;
  draw(vertices: number): void;
  end(): void;
}
interface GpuEncoder {
  copyTextureToTexture(from: { texture: GpuTexture }, to: { texture: GpuTexture }, size: { width: number; height: number }): void;
  beginRenderPass(descriptor: object): GpuPass;
  finish(): object;
}
interface GpuDevice {
  createTexture(descriptor: object): GpuTexture;
  createShaderModule(descriptor: { code: string }): object;
  createRenderPipeline(descriptor: object): { getBindGroupLayout(index: number): object };
  createSampler(descriptor: object): object;
  createBindGroup(descriptor: object): object;
  createCommandEncoder(): GpuEncoder;
  readonly queue: { submit(buffers: object[]): void };
}

/** The engine's parts this uses: Babylon's WebGPU internals and the patch's two fields. */
export interface CoverEngine {
  readonly _device: GpuDevice;
  readonly _context: { getCurrentTexture(): GpuTexture };
  readonly _options: { swapChainFormat?: string };
  /** The frame's command encoder (Babylon makes a new one at each flush). */
  readonly _renderEncoder: GpuEncoder;
  _endCurrentRenderPass(): void;
  _mycoMainTarget?: GpuTexture | null;
  _mycoMainDrawn?: GpuTexture | null;
}

const RENDER_ATTACHMENT = 0x10;
const TEXTURE_BINDING = 0x04;
const COPY_DST = 0x02;
const COPY_SRC = 0x01;

/** One triangle over the target; the picture's top-left is the target's. */
const SHOW_WGSL = /* wgsl */ `
@group(0) @binding(0) var pictureSampler: sampler;
@group(0) @binding(1) var picture: texture_2d<f32>;
struct Corner { @builtin(position) position: vec4f, @location(0) uv: vec2f }
@vertex fn corner(@builtin(vertex_index) index: u32) -> Corner {
  let p = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  var out: Corner;
  out.position = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(p.x, 1.0 - p.y);
  return out;
}
@fragment fn show(in: Corner) -> @location(0) vec4f {
  return textureSampleLevel(picture, pictureSampler, in.uv, 0.0);
}`;

/** @internal The kept picture of one engine's canvas, and the frames drawn off it. */
export class CanvasCover {
  /** The last frame drawn onto the canvas. */
  private picture: GpuTexture | null = null;
  /** What covered frames draw into, in the canvas's place. */
  private work: GpuTexture | null = null;
  private pipeline: { getBindGroupLayout(index: number): object } | null = null;
  private sampler: object | null = null;
  /** The pipeline's bindings for `picture`; made again when the picture is. */
  private bindings: object | null = null;

  constructor(private readonly engine: CoverEngine) {}

  /** Whether a picture is kept: a frame was drawn onto the canvas since this was made. */
  get hasPicture(): boolean {
    return !!this.picture;
  }

  /**
   * Before a frame: draw it off the canvas (`on`, and a picture is kept) or onto it. `width` and `height` are the
   * drawing buffer's now. Returns whether the frame is drawn off the canvas: `show` then puts the picture on it.
   */
  cover(on: boolean, width: number, height: number): boolean {
    const e = this.engine;
    e._mycoMainDrawn = null;
    if (!on || !this.picture || width <= 0 || height <= 0) {
      e._mycoMainTarget = null;
      this.work?.destroy(); // the frames that drew into it were submitted when they ended
      this.work = null;
      return false;
    }
    if (!this.work || this.work.width !== width || this.work.height !== height) {
      this.work?.destroy();
      this.work = e._device.createTexture({ label: "myco canvas cover: frames off the canvas", size: { width, height, depthOrArrayLayers: 1 }, format: this.format(), usage: RENDER_ATTACHMENT | COPY_SRC });
    }
    e._mycoMainTarget = this.work;
    return true;
  }

  /** After a frame drawn onto the canvas, before the engine ends it: keep its picture. Nothing drew the canvas: nothing kept. */
  keep(): void {
    const e = this.engine;
    const drawn = e._mycoMainDrawn;
    if (!drawn || drawn === this.work) return;
    if (!this.picture || this.picture.width !== drawn.width || this.picture.height !== drawn.height) {
      this.picture?.destroy();
      this.picture = e._device.createTexture({ label: "myco canvas cover: the picture shown", size: { width: drawn.width, height: drawn.height, depthOrArrayLayers: 1 }, format: this.format(), usage: COPY_DST | TEXTURE_BINDING });
      this.bindings = null;
    }
    e._endCurrentRenderPass(); // a copy can't be encoded inside a pass; the engine's own end of frame does the same
    e._renderEncoder.copyTextureToTexture({ texture: drawn }, { texture: this.picture }, { width: drawn.width, height: drawn.height });
  }

  /** After a covered frame: the kept picture onto the canvas, stretched to the size the canvas has now. */
  show(): void {
    const picture = this.picture;
    if (!picture) return;
    const device = this.engine._device;
    if (!this.pipeline) {
      const module = device.createShaderModule({ code: SHOW_WGSL });
      this.pipeline = device.createRenderPipeline({ label: "myco canvas cover", layout: "auto", vertex: { module, entryPoint: "corner" }, fragment: { module, entryPoint: "show", targets: [{ format: this.format() }] }, primitive: { topology: "triangle-list" } });
      this.sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
    }
    this.bindings ??= device.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: this.sampler }, { binding: 1, resource: picture.createView() }] });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: this.engine._context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindings);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  dispose(): void {
    this.engine._mycoMainTarget = null;
    this.picture?.destroy();
    this.work?.destroy();
    this.picture = this.work = null;
    this.pipeline = this.sampler = this.bindings = null;
  }

  private format(): string {
    return this.engine._options.swapChainFormat ?? "bgra8unorm";
  }
}

/** A cover for `engine`'s canvas, or null where frames can't be drawn off it (WebGL2, a Babylon without the internals). */
export function canvasCover(engine: { readonly isWebGPU?: boolean }): CanvasCover | null {
  const e = engine as unknown as Partial<CoverEngine> & { readonly isWebGPU?: boolean };
  if (!e.isWebGPU || !e._device || !e._context || typeof e._endCurrentRenderPass !== "function") return null;
  return new CanvasCover(e as CoverEngine);
}
