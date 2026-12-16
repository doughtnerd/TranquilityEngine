/**
 * The editor's cluster debug views on the Babylon backend (ADR 0781 §5, "The id pass"; Build plan wave 3 T15): the
 * scene view's draw modes "Clusters", "Cluster triangles" and "Cluster LOD levels". After the frame's passes, the id pass
 * (`clusters/idPass.ts`) draws the bins of the view's camera into its id target, and the resolve composites the colours
 * over what the frame left on the canvas, in the camera's rectangle. Raw WebGPU in Babylon's render encoder, between the
 * frame's last pass and `endFrame`'s submit.
 *
 * - **On demand.** The renderer makes one the first time a cluster view is chosen and calls `draw` only in frames that
 *   show one; `idle` (any other frame) frees the id targets, so the shaded scene view pays nothing but the pipelines,
 *   kept for the next time.
 * - **What it draws** is the camera's cluster view (`ClusterDraws.idSource`): nothing where the camera draws no clusters.
 *   A camera is listed as wanting clusters (`clusterDebugCamera`) while its view is on, for the mesh feature to give it a
 *   cluster view (the scene view's views draw classic otherwise, ADR 0781 §7).
 * - **WebGL2:** clusters draw on WebGPU only, so there is none (`create` returns null) and the editor shows the menu
 *   entries disabled with `clustersUnsupported`'s reason.
 *
 * Relies on Babylon internals (`_device`, `_renderEncoder`, `_endCurrentRenderPass`, `_context.getCurrentTexture()`):
 * re-check on each Babylon upgrade. Not public API (ADR 0010).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { ClusterIdPass, type ClusterIdDevice, type ClusterIdEncoder, type ClusterIdView } from "../clusters/idPass";
import type { ViewRect } from "../framePlan";
import type { DebugView } from "../renderPolicy";
import { clusterDrawsOf, clustersUnsupported, type ClusterIdSourceOut } from "./clusterDraws";

/** The Babylon internals used. */
interface Internals {
  _device?: ClusterIdDevice;
  _renderEncoder: ClusterIdEncoder;
  _endCurrentRenderPass(): void;
  _context?: { getCurrentTexture(): { format: string; createView(): unknown } } | null;
}

/** @internal The id pass's view a scene-view draw mode stands for, or null. */
export function clusterIdView(view: DebugView): ClusterIdView | null {
  return view === "clusters" ? "clusters" : view === "clusterTriangles" ? "triangles" : view === "clusterLevels" ? "levels" : null;
}

/** Each scene's cluster debug view. */
const views = new WeakMap<Scene, ClusterDebugView>();

/**
 * @internal The camera whose cluster debug view `scene` shows this frame, or null: the mesh feature gives it a cluster
 * view even when its view kind draws classic (the scene view's).
 */
export function clusterDebugCamera(scene: Scene): Camera | null {
  return views.get(scene)?.camera ?? null;
}

/** @internal One scene's cluster debug view: the id pass and its resolve, drawn after the frame on demand. */
export class ClusterDebugView {
  private readonly ids: ClusterIdPass;
  private readonly source: ClusterIdSourceOut = { buffers: null, clip: new Float32Array(16), offsets: [], count: 0 };
  private readonly output = { view: null as unknown, format: "", x: 0, y: 0 };
  /** The camera whose view is on this frame (`want`), or null. */
  camera: Camera | null = null;

  /** `scene`'s cluster debug view, made once; null where the engine can't draw clusters (WebGL2: `clustersUnsupported`). */
  static of(scene: Scene): ClusterDebugView | null {
    const had = views.get(scene);
    if (had) return had;
    if (clustersUnsupported(scene.getEngine()) !== null) return null;
    const made = new ClusterDebugView(scene);
    views.set(scene, made);
    return made;
  }

  private constructor(private readonly scene: Scene) {
    this.ids = new ClusterIdPass((scene.getEngine() as unknown as Internals)._device!);
  }

  /** Before the frame: `camera`'s view shows a cluster debug view this frame (null: none does). */
  want(camera: Camera | null): void {
    this.camera = camera;
    if (!camera) this.ids.release();
  }

  /**
   * After the frame's passes, before `endFrame`: draw `camera`'s clusters into the id target (sized to `rect`, the view's
   * rectangle as fractions of the canvas from the bottom left) and composite `view` over the canvas there. False when
   * nothing was drawn: the camera drew no clusters this frame, or the pipelines are still being made.
   */
  draw(camera: Camera, rect: ViewRect, view: ClusterIdView): boolean {
    const engine = this.scene.getEngine();
    const e = engine as unknown as Internals;
    const draws = clusterDrawsOf(this.scene);
    const canvas = e._context?.getCurrentTexture();
    if (!draws || !canvas || !draws.idSource(camera, this.source)) return false;
    const ids = this.ids;
    ids.prepare(canvas.format);
    if (!ids.ready(canvas.format)) return false;
    const width = engine.getRenderWidth(), height = engine.getRenderHeight();
    const x = Math.round(rect.x * width), w = Math.round((rect.x + rect.width) * width) - x;
    const top = Math.round((1 - rect.y - rect.height) * height), h = Math.round((1 - rect.y) * height) - top;
    if (w <= 0 || h <= 0) return false;
    e._endCurrentRenderPass();
    const source = this.source as ClusterIdSourceOut & { buffers: NonNullable<ClusterIdSourceOut["buffers"]> };
    ids.encode(e._renderEncoder, w, h, source);
    const out = this.output;
    out.view = canvas.createView(); // the swap chain's texture changes each frame
    out.format = canvas.format;
    out.x = x;
    out.y = top;
    return ids.resolve(e._renderEncoder, out, view, source.buffers);
  }

  dispose(): void {
    if (views.get(this.scene) === this) views.delete(this.scene);
    this.camera = null;
    this.ids.dispose();
  }
}
