/**
 * Babylon-path casters in the virtual shadow maps (ADR 0782 §4, wave-5 task T26, local maps after it): casters whose material has a
 * shadow-depth shader of its own (a graph's vertex offset or alpha, Babylon's `shadowDepthWrapper`) are drawn by
 * Babylon's shadow-depth effect, one draw per (caster, page) with a viewport per page, into a scratch depth atlas of 128²
 * slots; the raster merges each slot into its page's composite copy (`VsmRaster.setPageDraws`). The core places the
 * draws (`vsm/pageDraws.ts`: the sun's and the frame's local lights' pages, the cap of `babylonPageDraws` a frame, the
 * matrices, perspective for a spot map or point face); the caster feed lists the
 * casters (`VsmCasterFeed.pageCasters`) and hides their rows from the raw raster. A caster of many instances (a mesh
 * batch's casters source) is placed by its instances' boxes and drawn once a page (ADR 0821 gap 23).
 *
 * - **The effect** is a `ShadowGenerator`'s (PCF: a depth attachment, no colour) on a directional light of its own that
 *   the scene doesn't list (no material counts it), so graph materials compile their shadow variant for it as for any
 *   map. Its bias and normal bias are 0: the virtual maps bias where they are read.
 * - **A draw** sets the slot's viewport and its page matrix as the scene's view-projection (the generator's own scene
 *   uniform buffer, written once a slot: Babylon keeps a buffer a write within a frame on WebGPU), then draws each of the
 *   caster's submeshes through the generator (`_renderSubMeshForShadowMap`), the render id bumped so a submesh draws in
 *   every slot.
 * - **Once a frame**, at the first view: the plan, the slot table's upload, the atlas pass. Every view's raster merges the
 *   same slots into the pages its compose list holds.
 * - **Nothing to draw**, nothing made: the light and the generator appear with the first Babylon-path caster.
 *
 * Relies on Babylon internals: `ShadowGenerator._renderSubMeshForShadowMap`, `_sceneUBOs`, a render target's
 * `depthStencilTexture._hardwareTexture.underlyingResource`, `engine.useReverseDepthBuffer`, and for render targets a
 * viewport whose y is the texel row from the top (`WebGPUEngine._applyViewport`). Re-check on each Babylon upgrade. Not
 * public API (ADR 0010).
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Viewport } from "@babylonjs/core/Maths/math.viewport.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { BUFFER, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import type { VirtualShadowTier } from "../lights/virtualShadowRules";
import type { VirtualShadows, VsmMapsState } from "../vsm/index";
import { PAGE_DRAWS, VsmPageDraws } from "../vsm/pageDraws";
import { PAGE_TEXELS } from "../vsm/pageMath";
import type { VsmRaster, VsmRasterPages } from "../vsm/raster";
import type { VsmCasterFeed, VsmPageCaster } from "./virtualShadowCasters";

/** A scene's virtual shadow maps, as the page draws use them. */
export interface VsmPageOwner {
  readonly shadows: VirtualShadows;
  readonly raster: Pick<VsmRaster, "setPageDraws">;
  readonly tier: Pick<VirtualShadowTier, "lodBias" | "localLodBias" | "babylonPageDraws" | "firstLevel" | "lastLevel">;
  readonly feed: Pick<VsmCasterFeed, "pageCasters" | "pageBoxes" | "pageOwners" | "pageBoxCount">;
  /** The frame's maps as given to `setMaps` (its local lights get the Babylon-path casters too). */
  readonly mapsState: Pick<VsmMapsState, "locals" | "localCount">;
}

/** The view the frame's draws are placed for (the frame's first: the virtual shadow task's view state). */
export interface VsmPageViewInput {
  readonly eye: ArrayLike<number>;
  readonly footprint: number;
  readonly footprintBase: number;
}

const IDENTITY = Matrix.Identity();

/** A shadow generator whose map is the scratch atlas, drawing placed pages (see the head of this file). */
class PageGenerator extends ShadowGenerator {
  private readonly page = new Matrix();
  private readonly viewport = new Viewport(0, 0, 1, 1);

  /** Draws `plan`'s draws of `casters` into the atlas, cleared first. */
  drawPages(plan: VsmPageDraws, casters: readonly VsmPageCaster[]): void {
    const target = this.getShadowMap()?.renderTarget;
    if (!target) return;
    const scene = this.getLight().getScene();
    const engine = scene.getEngine();
    const before = scene.getSceneUniformBuffer();
    const ubo = this._sceneUBOs?.[0];
    engine.bindFramebuffer(target, 0, undefined, undefined, true);
    engine.clear(null, false, true, false);
    engine.setColorWrite(false);
    if (ubo) scene.setSceneUniformBuffer(ubo);
    const size = plan.size, v = this.viewport;
    v.width = v.height = PAGE_TEXELS / size;
    let slot = -1;
    for (let d = 0; d < plan.drawCount; d++) {
      const s = plan.drawSlots[d]!;
      if (s !== slot) {
        slot = s;
        v.x = plan.slotX(s) / size;
        v.y = plan.slotY(s) / size; // a render target's viewport y is the row from the top on WebGPU
        engine.setViewport(v);
        Matrix.FromArrayToRef(plan.matrices, s * 16, this.page);
        scene.setTransformMatrix(this.page, IDENTITY);
        if (ubo) scene.finalizeSceneUbo();
      }
      scene.incrementRenderId(); // a submesh draws once a render id
      const subMeshes = casters[plan.drawCasters[d]!]!.subMeshes;
      for (let i = 0; i < subMeshes.length; i++) {
        const sub = subMeshes[i]!;
        this._renderSubMeshForShadowMap(sub, sub.getMaterial()?.needAlphaBlendingForMesh(sub.getRenderingMesh()) ?? false);
      }
    }
    engine.setColorWrite(true);
    if (ubo) scene.setSceneUniformBuffer(before);
    scene.updateTransformMatrix(true);
    engine.unBindFramebuffer(target, true);
  }
}

/** One scene's Babylon-path casters (see the head of this file). */
export class VirtualShadowPageDraws {
  readonly plan: VsmPageDraws;
  private readonly table: GpuBuffer;
  private light: DirectionalLight | null = null;
  private generator: PageGenerator | null = null;
  private pages: VsmRasterPages | null = null;
  private frame = -1;
  private disposed = false;
  private readonly view = { eye: [] as ArrayLike<number>, footprint: 0, footprintBase: 0, bias: 0, localBias: 0, reverse: false };

  constructor(
    private readonly scene: Scene,
    private readonly device: GpuDevice,
    private readonly owner: VsmPageOwner,
  ) {
    const t = owner.tier;
    this.plan = new VsmPageDraws(Math.max(1, t.babylonPageDraws), t.lastLevel - t.firstLevel + 1);
    this.table = device.createBuffer({ label: "vsm page slots", size: this.plan.words.byteLength, usage: BUFFER.STORAGE | BUFFER.COPY_DST });
  }

  /** The frame's page draws (once a frame: later views of it reuse them), placed for `input` (`frame`: the engine's). */
  encode(input: VsmPageViewInput, frame: number): void {
    if (this.disposed || frame === this.frame) return;
    this.frame = frame;
    const o = this.owner, feed = o.feed, count = feed.pageCasters.length;
    if (count === 0 && !this.generator) return; // nothing drawn yet: nothing to make
    const engine = this.scene.getEngine() as AbstractEngine;
    const v = this.view;
    v.eye = input.eye;
    v.footprint = input.footprint;
    v.footprintBase = input.footprintBase;
    v.bias = o.tier.lodBias + o.shadows.lodBias;
    v.localBias = o.tier.localLodBias + o.shadows.lodBias;
    v.reverse = engine.useReverseDepthBuffer;
    const plan = this.plan;
    plan.plan(o.shadows, feed.pageBoxes, feed.pageBoxCount, v, o.mapsState.locals, o.mapsState.localCount, feed.pageOwners, count);
    this.device.queue.writeBuffer(this.table, 0, plan.words.buffer, plan.words.byteOffset, (PAGE_DRAWS.HEADER + plan.slotCount * PAGE_DRAWS.SLOT_WORDS) * 4);
    if (plan.drawCount === 0) return;
    const g = (this.generator ??= this.makeGenerator());
    g.drawPages(plan, feed.pageCasters);
    if (!this.pages) {
      const scratch = scratchView(g);
      if (scratch) o.raster.setPageDraws((this.pages = { table: this.table, scratch }));
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.pages) this.owner.raster.setPageDraws(null);
    this.pages = null;
    this.generator?.dispose();
    this.light?.dispose();
    this.table.destroy();
  }

  private makeGenerator(): PageGenerator {
    const scene = this.scene;
    const light = (this.light = new DirectionalLight("vsm page draws", new Vector3(0, -1, 0), scene));
    // The scene doesn't list it: no material lights by it, and no frame draws its map but ours.
    scene.removeLight(light);
    const g = new PageGenerator(this.plan.size, light);
    g.usePercentageCloserFiltering = true; // a depth attachment
    g.bias = 0;
    g.normalBias = 0;
    return g;
  }
}

/** The atlas's depth as a `texture_depth_2d` view, once on the GPU. */
function scratchView(g: ShadowGenerator): unknown {
  const texture = (g.getShadowMap()?.depthStencilTexture?._hardwareTexture as { underlyingResource?: { createView(d: object): unknown } | null } | null | undefined)?.underlyingResource;
  return texture ? texture.createView({ label: "vsm page atlas", dimension: "2d", aspect: "depth-only" }) : null;
}

const drawers = new WeakMap<object, VirtualShadowPageDraws>();

/**
 * @internal The virtual shadow task's call for each view of `owner` (a scene's virtual shadow maps), after
 * `VirtualShadows.encodeView` and before `VsmRaster.encode`: the frame's Babylon-path casters into the atlas, once.
 */
export function encodeVirtualShadowPageDraws(scene: Scene, owner: VsmPageOwner, input: VsmPageViewInput): void {
  let d = drawers.get(owner);
  if (!d) {
    if (owner.feed.pageCasters.length === 0) return;
    const device = (scene.getEngine() as unknown as { _device?: GpuDevice })._device;
    if (!device) return;
    drawers.set(owner, (d = new VirtualShadowPageDraws(scene, device, owner)));
  }
  d.encode(input, (scene.getEngine() as unknown as { frameId: number }).frameId);
}

/** @internal `owner`'s page draws go with it (the task's `dispose`). */
export function disposeVirtualShadowPageDraws(owner: object): void {
  drawers.get(owner)?.dispose();
  drawers.delete(owner);
}
