/**
 * Cluster casters in the virtual shadow maps on the Babylon backend (ADR 0782 §4 "The cluster path", wave-5 task T25):
 * the scene's cluster culling (ADR 0781, `clusterShadows.ts`'s `ClusterShadows`) gets one "shadow" view per virtual
 * shadow view, culled each frame with `clusterCasterView`'s state (the error in texels of the level marking picks at each
 * cluster's distance from the camera), and the core's cluster pairs (`vsm/clusterPairs.ts`) cross its visible clusters
 * with the view's pages, drawn by the raster after the classic casters.
 *
 * - **When.** Only while the scene draws clusters (`ClusterShadows.uploading`: the instances are uploaded this frame) and
 *   its culling is not lost; otherwise the raster draws no cluster pairs (`VsmRaster.setClusters(null)`).
 * - **Invalidation.** The cluster draws note still casters that came or went and movers where they stand
 *   (`ClusterShadows.note`, `mover`); their boxes also go to `VirtualShadows.dirtyBox`, so cached pages under them are
 *   drawn again and movers' pages are composed.
 * - **Cutout cluster surfaces** cast through their classic levels under the virtual maps (`ClusterShadows.shadowBin`): the
 *   pairs draw opaque bins only.
 * - **Per frame** nothing is allocated: views are added once per virtual view, the culling state and bins are kept
 *   objects.
 *
 * `encodeVirtualShadowClusters` runs in the virtual shadow task (`virtualShadowTask.ts`) between the core's page work
 * (`VirtualShadows.encodeView`) and the raster. Not public API (ADR 0010).
 */
import type { Scene } from "@babylonjs/core/scene.js";
import type { ClusterBinId, ClusterScene, ClusterViewId, ClusterViewState } from "../clusters/index";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { GpuDevice } from "../gpuKernels/webgpu";
import { Graphics } from "../Graphics";
import type { VirtualShadowTier } from "../lights/virtualShadowRules";
import { clusterCasterView, VsmClusterPairs } from "../vsm/clusterPairs";
import type { VirtualShadows, VsmViewId } from "../vsm/index";
import type { VsmRaster } from "../vsm/raster";
import { clusterShadowsOf, type ClusterCasterBoxes, type ClusterShadows } from "./clusterShadows";

/** What the driver uses of a scene's cluster shadows. */
export type VsmClusterSource = Pick<ClusterShadows, "clusterScene" | "opaqueBin" | "uploading" | "setCasterBoxes">;

/** The virtual shadow maps of a scene, as the driver uses them. */
export interface VsmClusterOwner {
  readonly shadows: VirtualShadows;
  readonly raster: Pick<VsmRaster, "setClusters">;
  readonly tier: Pick<VirtualShadowTier, "lodBias" | "pairs">;
}

/** A virtual view as the cluster culling takes it: the camera's eye and footprint (`VsmViewState`'s). */
export interface VsmClusterViewInput {
  readonly eye: ArrayLike<number>;
  readonly footprint: number;
  readonly footprintBase: number;
  readonly minSize: number;
}

/** Virtual views with a parameter slot (`VsmClusterPairs`); the task has 4. */
const VIEW_SLOTS = 8;

/** One scene's cluster casters in its virtual shadow maps (see the head of this file). */
export class VirtualShadowClusters {
  private readonly pairs: VsmClusterPairs;
  /** Each virtual view's cluster view (index: `VsmViewId`), in `culling`. */
  private readonly views: (ClusterViewId | null)[] = [];
  private source: VsmClusterSource | null = null;
  private culling: ClusterScene | null = null;
  private attached: ClusterScene["buffers"] | null = null;
  private readonly bins = { still: -1, moving: -1 };
  private readonly state: { -readonly [K in keyof ClusterViewState]: ClusterViewState[K] } = {
    planes: new Float32Array(0),
    clip: new Float32Array(16),
    eye: new Float32Array(3),
    orthographic: false,
    pixelScale: 1,
    pixelError: 1,
    near: 0.05,
    minSize: 0,
    layers: 0xffffffff,
    pyramid: null,
  };
  private readonly boxes: ClusterCasterBoxes;
  private disposed = false;

  constructor(
    device: GpuDevice,
    private readonly owner: VsmClusterOwner,
  ) {
    this.pairs = new VsmClusterPairs(device, owner.shadows, owner.raster, { capacity: owner.tier.pairs, views: VIEW_SLOTS });
    this.boxes = (box, offset, mover) => this.owner.shadows.dirtyBox(box, offset, mover);
  }

  /** The kernels' compile errors (none: an empty list). */
  get compiled(): Promise<string[]> {
    return this.pairs.compiled;
  }

  /**
   * View `view`'s cluster casters, after its page work and before its raster, from `source` (the scene's cluster shadows,
   * or null: none this frame).
   */
  encode(encoder: GpuEncoder, view: VsmViewId, input: VsmClusterViewInput, source: VsmClusterSource | null): void {
    if (this.disposed) return;
    const culling = source && source.uploading && !source.clusterScene.lost ? source.clusterScene : null;
    if (source !== this.source || culling !== this.culling) this.follow(source, culling);
    if (!culling || view >= VIEW_SLOTS) return;
    if (culling.buffers !== this.attached) {
      this.attached = culling.buffers;
      this.pairs.attach(culling.buffers);
    }
    let id = this.views[view] ?? null;
    if (id === null) {
      id = culling.addView("shadow");
      if (id === null) {
        // No room in the culling: this view draws no cluster pairs (the arguments say none).
        this.bins.still = this.bins.moving = -1;
        this.pairs.encode(encoder, view, this.bins);
        return;
      }
      while (this.views.length <= view) this.views.push(null);
      this.views[view] = id;
    }
    const bias = this.owner.tier.lodBias + this.owner.shadows.lodBias;
    clusterCasterView(input.eye, input.footprint, input.footprintBase, bias, Graphics.tier.clusterPixelError, input.minSize, this.state);
    culling.setView(id, this.state);
    culling.encodeEarly(encoder, id);
    this.bins.still = this.argsOf(culling, id, source!.opaqueBin(false));
    this.bins.moving = this.argsOf(culling, id, source!.opaqueBin(true));
    this.pairs.encode(encoder, view, this.bins);
  }

  dispose(): void {
    if (this.disposed) return;
    this.follow(null, null);
    this.disposed = true;
    this.pairs.dispose();
  }

  private argsOf(culling: ClusterScene, view: ClusterViewId, bin: ClusterBinId | null): number {
    return bin === null ? -1 : culling.argsOffset(view, bin);
  }

  /** Follow `source` (`culling` its culling while drawn, else null): views of the culling left go, boxes go to the new one. */
  private follow(source: VsmClusterSource | null, culling: ClusterScene | null): void {
    if (this.culling && this.culling !== culling) {
      if (!this.culling.lost) for (const id of this.views) if (id !== null) this.culling.removeView(id);
      this.views.length = 0;
    }
    if (this.source !== source) {
      this.source?.setCasterBoxes(null);
      source?.setCasterBoxes(this.boxes);
    }
    if (!culling && this.attached) {
      this.attached = null;
      this.pairs.attach(null);
    }
    this.source = source;
    this.culling = culling;
  }
}

const drivers = new WeakMap<object, VirtualShadowClusters>();

/**
 * @internal Whether `scene`'s cluster casters are drawn into its virtual maps this frame (its cluster draws upload their
 * instances and the culling isn't lost): the caster feed then hides the classic casters of instances that cast through
 * clusters (`VsmCasterFeed.update`'s `clusters`), as cascades that draw cluster casters leave them out.
 */
export function virtualShadowClustersDrawn(scene: Scene): boolean {
  const source = clusterShadowsOf(scene);
  return !!source && source.uploading && !source.clusterScene.lost;
}

/**
 * @internal The virtual shadow task's call for view `view` of `owner` (a scene's virtual shadow maps), after
 * `VirtualShadows.encodeView` and before `VsmRaster.encode`: `scene`'s cluster casters into the view's pages.
 */
export function encodeVirtualShadowClusters(scene: Scene, owner: VsmClusterOwner, encoder: GpuEncoder, view: VsmViewId, input: VsmClusterViewInput): void {
  const source = clusterShadowsOf(scene);
  let d = drivers.get(owner);
  if (!d) {
    if (!source) return; // nothing to draw until the scene draws clusters
    const device = (scene.getEngine() as unknown as { _device?: GpuDevice })._device;
    if (!device) return;
    drivers.set(owner, (d = new VirtualShadowClusters(device, owner)));
  }
  d.encode(encoder, view, input, source);
}

/** @internal `owner`'s cluster casters go with it (the task's `dispose`). */
export function disposeVirtualShadowClusters(owner: object): void {
  drivers.get(owner)?.dispose();
  drivers.delete(owner);
}
