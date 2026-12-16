/**
 * Thin batches culled on the GPU (ADR 0740): the WebGPU backend's part of `visibility/gpuCulling.ts`.
 *
 * A pass source bound here (`bind`) reads its instances from the culling's output, and draws with the indirect
 * arguments the culling wrote (`indirectDraws`, `drawBundles.ts`). The culling is recorded into Babylon's upload encoder at
 * each flush, which is submitted before the draws of the same flush: cascades that say what they reach while the frame
 * graph runs are still culled in time.
 *
 * The depth a view's geometry pass drew (`viewDepthDrawn`) becomes the pyramid its instances are tested against the
 * frame after. The cluster draws of the same camera test that pyramid too, and rebuild it after their late phase drew
 * into the same depth (`depthPyramidOf`, ADR 0781 §4), so one pyramid of the view is kept, not two.
 *
 * Relies on Babylon internals (`_uploadEncoder`, `_renderEncoder`, `flushFramebuffer`, `VertexBuffer` over a shared buffer, and
 * the `_mycoBase` and `indirectDrawOffset` of our patch): re-check on each Babylon upgrade. Not public API (ADR 0010).
 */
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { WebGPUDataBuffer } from "@babylonjs/core/Meshes/WebGPU/webgpuDataBuffer.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { CULLED, GpuCulling, type CulledDraw, type SeenDepth } from "../visibility/gpuCulling";
import type { VisibilityView } from "../visibility/types";
import { indirectDraws } from "./drawBundles";
import { LIGHTMAP_ST_ATTRIBUTE } from "./lightmapPlugin";
import { LOD_FADE_ATTRIBUTE } from "./lodFade";

interface Internals {
  _device?: GpuDevice;
  _uploadEncoder: GpuEncoder;
  _renderEncoder: GpuEncoder;
  _endCurrentRenderPass(): void;
  flushFramebuffer(fromEndFrame?: boolean): void;
}

/** Each engine's culled draws, and whether its flushes record them. */
const flushed = new WeakMap<AbstractEngine, Set<GpuDraws>>();

function onFlush(engine: AbstractEngine): Set<GpuDraws> {
  let all = flushed.get(engine);
  if (all) return all;
  const made = (all = new Set<GpuDraws>());
  flushed.set(engine, made);
  const e = engine as unknown as Internals;
  const flush = e.flushFramebuffer;
  e.flushFramebuffer = function (fromEndFrame) {
    for (const d of made) d.record(e._uploadEncoder);
    flush.call(e, fromEndFrame);
    for (const d of made) d.submitted();
  };
  return all;
}

/** Who wants each camera's depth. */
const wanted = new WeakMap<Camera, GpuDraws>();

/** The geometry pass of `camera` drew its linear depth into `depth`, and nothing wrote to it since. */
export function viewDepthDrawn(camera: Camera, depth: () => InternalTexture | null): void {
  wanted.get(camera)?.depthDrawn(depth());
}

/**
 * The culled draws whose depth pyramid holds `camera`'s depth (the view whose instances are tested against it, ADR 0740),
 * or null: the cluster draws test the same pyramid rather than build their own of the same view (ADR 0781 §4).
 */
export function depthPyramidOf(camera: Camera): GpuDraws | null {
  return wanted.get(camera) ?? null;
}

/** The instances' attributes: kind, where in a culled record, floats. */
const ATTRIBUTES: readonly (readonly [kind: string, at: number, floats: number])[] = [
  ...[0, 1, 2, 3].map((i) => [`world${i}`, CULLED.WORLD + i * 16, 4] as const),
  ...[0, 1, 2, 3].map((i) => [`previousWorld${i}`, CULLED.PREVIOUS + i * 16, 4] as const),
];

/** @internal One scene's batches culled on the GPU. */
export class GpuDraws {
  readonly culling: GpuCulling;
  private readonly bound = new Map<Mesh, CulledDraw>();
  private shared: WebGPUDataBuffer | null = null;
  private readonly sharing: Set<GpuDraws>;
  /** The camera whose depth is kept, its view this frame, and the view the pyramid holds (`drawn`: once submitted). */
  private camera: Camera | null = null;
  private view: VisibilityView | null = null;
  private drawn: VisibilityView | null = null;
  private held: VisibilityView | null = null;

  /**
   * The GPU culling of `scene`'s batches, or null where the engine can't (WebGL2, the null engine). `ready` is called
   * once its shaders have compiled: until then, and if they don't, batches are culled on the CPU.
   */
  static create(scene: Scene, ready: () => void): GpuDraws | null {
    const engine = scene.getEngine();
    const device = (engine as unknown as Internals)._device;
    if (!engine.isWebGPU || !device || !engine.getCaps().supportComputeShaders) return null;
    return new GpuDraws(engine, device, ready);
  }

  private constructor(
    private readonly engine: AbstractEngine,
    device: GpuDevice,
    ready: () => void,
  ) {
    this.culling = new GpuCulling(device, () => this.rebind(), (done) => void engine.onEndFrameObservable.addOnce(done));
    this.sharing = onFlush(engine);
    this.sharing.add(this);
    void this.culling.compiled.then((errors) => {
      if (errors.length) console.warn(`[myco] GPU culling: its shaders didn't compile, so instances are culled on the CPU:\n${errors.join("\n")}`);
      else ready();
    });
  }

  /** Have `source` draw `draw`'s instances. */
  bind(source: Mesh, draw: CulledDraw): void {
    this.bound.set(source, draw);
    if (!this.shared || this.shared.underlyingResource !== this.culling.culled) {
      this.shared = new WebGPUDataBuffer(this.culling.culled);
      this.shared.references = Infinity; // the culling's to destroy, whatever Babylon releases
    }
    const set = (kind: string, at: number, floats: number): VertexBuffer => {
      const buffer = new VertexBuffer(this.engine, this.shared!, kind, { updatable: false, postponeInternalCreation: false, stride: CULLED.STRIDE, instanced: true, offset: at, size: floats, type: VertexBuffer.FLOAT, useBytes: true });
      (buffer as unknown as { _mycoBase: number })._mycoBase = draw.items.offset * CULLED.STRIDE;
      source.setVerticesBuffer(buffer);
      return buffer;
    };
    const first = ATTRIBUTES.map(([kind, at, floats]) => set(kind, at, floats))[0]!;
    if (source.isVerticesDataPresent(LIGHTMAP_ST_ATTRIBUTE)) set(LIGHTMAP_ST_ATTRIBUTE, CULLED.SCALE_OFFSET, 4);
    if (source.isVerticesDataPresent(LOD_FADE_ATTRIBUTE)) set(LOD_FADE_ATTRIBUTE, CULLED.FADE, 1);
    indirectDraws.set(first, { args: () => this.culling.args, offset: (start, count) => this.culling.argsOf(draw, start, count) });
  }

  /** `source` is gone, and its draw. */
  release(source: Mesh): void {
    const draw = this.bound.get(source);
    if (!draw) return;
    this.bound.delete(source);
    this.culling.removeDraw(draw);
  }

  /**
   * This frame's `view` is the one tested against depth, drawn by `camera`. Returns what the pyramid holds of it, or null
   * while it holds nothing of it.
   */
  see(camera: Camera, view: VisibilityView): SeenDepth | null {
    if (camera !== this.camera) {
      if (this.camera && wanted.get(this.camera) === this) wanted.delete(this.camera);
      this.camera = camera;
      wanted.set(camera, this);
      this.drawn = this.held = null;
    }
    this.view = view;
    const was = this.held;
    if (!was || was.key !== view.key || was.projection !== "perspective") return null;
    const moved = Math.hypot(was.position[0] - view.position[0], was.position[1] - view.position[1], was.position[2] - view.position[2]);
    return { clip: was.viewProjection, near: was.near, moved };
  }

  /**
   * The depth this frame's view was drawn into: the pyramid is built from it (in the render encoder, after the passes
   * recorded so far). Called again when more was drawn into the same depth (the cluster draws' late phase, ADR 0781 §4).
   */
  depthDrawn(depth: InternalTexture | null): void {
    const texture = depth?._hardwareTexture as { underlyingResource: { createView(d?: object): unknown } | null } | null | undefined;
    if (!texture?.underlyingResource || this.view?.projection !== "perspective") return;
    const e = this.engine as unknown as Internals;
    e._endCurrentRenderPass();
    this.culling.encodePyramid(e._renderEncoder, texture.underlyingResource, () => texture.underlyingResource!.createView());
    this.drawn = this.view;
  }

  /** The pyramid (`GpuCulling.pyramid`), shared with the cluster draws of the same camera (ADR 0781 §4). */
  get pyramid(): GpuBuffer {
    return this.culling.pyramid;
  }

  /**
   * The view of `camera` the pyramid holds the depth of: `"drawn"`, as recorded so far (this frame's once `depthDrawn`
   * ran), or `"held"`, as submitted (last frame's while this one is drawn). Null when it holds no view of `camera`.
   */
  pyramidView(camera: Camera, as: "drawn" | "held"): VisibilityView | null {
    return camera === this.camera ? (as === "drawn" ? this.drawn : this.held) : null;
  }

  record(encoder: GpuEncoder): void {
    this.culling.encode(encoder);
  }

  submitted(): void {
    this.held = this.drawn;
  }

  dispose(): void {
    if (this.camera && wanted.get(this.camera) === this) wanted.delete(this.camera);
    this.sharing.delete(this);
    this.culling.dispose();
  }

  private rebind(): void {
    for (const [source, draw] of this.bound) this.bind(source, draw);
  }
}
