/**
 * ADR 0785 §4's post features on the Babylon backend: the render feature that gathers the World's `LensFlare`s each
 * frame, and the scene's `post` frame-pass provider (`framePasses.ts`) that tells the frame graph which cameras have
 * data-driven lens flares, Panini and screen-space lens flare, adds each camera's flare occlusion pass
 * (`lensFlareOcclusion.ts`), and gives the post chain (`postChain.ts`) what its passes read: the camera's flare layout
 * (`LensFlareView`), custom film grain's texture and the World's frame count (the grain's seed).
 *
 * The feature is eager: it is small (the shaders and passes live with the post chain), and Panini, grain and SSLF are
 * camera settings that need the provider whether or not the World has flares. A camera's `request` allocates nothing
 * (one of eight kept answers).
 *
 * Per flare (`FlareSource`): the node's position and +Z, its `Light` if it has one (a disabled light shows no flare), the
 * light's colour (linear) and intensity in the shader's units (`lightIntensityScale`), a spot's cone, and an occlusion
 * slot (0–63) held while the flare lives, so its blended occlusion carries over frames. Flares past 64 aren't drawn.
 * Assets (`*.lensflare.json`) load once per path; `image` elements' textures through the material library.
 *
 * Not public API (ADR 0010).
 */
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { Component } from "../../core/Component";
import type { World } from "../../core/World";
import { Assets } from "../../scene/Assets";
import { normalizeAssetPath } from "../../scene/assetPath";
import { parseLensFlare, type LensFlareAsset } from "../../scene/lensFlare";
import { LensFlare, Light } from "../components";
import { lightIntensityScale } from "../exposure";
import { LENS_FLARE_MAX_PER_CAMERA } from "../lensFlare";
import type { RenderFeatureSpec } from "../renderFeatures";
import type { CameraView } from "./cameraView";
import type { BabylonFeature, BabylonFeatureHost, FeatureSyncContext } from "./feature";
import { provideFramePasses, type FramePassContext, type FramePassTasks, type PostFeatureRequest, type PostFramePasses } from "./framePasses";
import { FrameGraphLensFlareOcclusionTask } from "./lensFlareOcclusion";
import { LensFlareView, type FlareSource } from "./lensFlarePass";
import { renderSpace } from "../renderOrigin";

export const POST_FEATURES_SPEC: RenderFeatureSpec = { name: "lensFlares", phase: "effects", types: [LensFlare], lazy: false };

/** Every answer `request` gives, made once (lens flares, SSLF, Panini as bits 1, 2, 4). */
const REQUESTS: readonly PostFeatureRequest[] = Array.from({ length: 8 }, (_, b) => Object.freeze({ lensFlares: (b & 1) !== 0, sslf: (b & 2) !== 0, panini: (b & 4) !== 0 }));

interface AssetEntry {
  asset: LensFlareAsset | null;
}

/** A camera's flare layout in the graph it was built for. */
interface ViewEntry {
  graph: FrameGraph;
  view: LensFlareView;
  occlusion: FrameGraphTextureHandle;
}

/** @internal ADR 0785 §4: the World's lens flares and the scene's `post` frame-pass provider. */
export class BabylonPostFeatures implements BabylonFeature, PostFramePasses {
  /** This frame's flares (the first `count`), kept and refilled. */
  private readonly sources: FlareSource[] = [];
  private count = 0;
  /** Each slot's flare, or null; the frame it was last seen. */
  private readonly slotOwner: (LensFlare | null)[] = new Array<LensFlare | null>(LENS_FLARE_MAX_PER_CAMERA).fill(null);
  private readonly slotSeen = new Int32Array(LENS_FLARE_MAX_PER_CAMERA).fill(-1);
  private readonly slotOf = new Map<LensFlare, number>();
  private readonly assets = new Map<string, AssetEntry>();
  /** Each camera's flare layout, by its place in the frame. */
  private readonly views: (ViewEntry | null)[] = [];
  private stamp = 0;
  private dt = 0;
  private readonly removeProvider: () => void;
  private readonly removeListener: () => void;
  /** The World's frame count at the last sync: film grain's seed (frozen with the frame clock, ADR 0785 §4.5). */
  frame = 0;

  constructor(private readonly host: Pick<BabylonFeatureHost, "scene" | "materials" | "warnOnce">) {
    this.removeProvider = provideFramePasses(host.scene, "post", this);
    this.removeListener = Assets.onChanged((path) => this.assets.delete(path)); // the editor saved it: read it again
  }

  sync(world: World, _ctx: FeatureSyncContext): void {
    this.frame = world.time.frameCount;
    this.dt = world.time.unscaledDeltaTime; // the World's clock: frozen in captures, so the occlusion's blend is too
    const stamp = ++this.stamp;
    let n = 0;
    for (const f of world._componentsOfType(LensFlare)) {
      if (!f.isActiveAndEnabled || !f.flare) continue;
      const asset = this.asset(f.flare);
      if (!asset || asset.elements.length === 0) continue;
      const light = f.node.getComponent(Light);
      if (light && (!light.isActiveAndEnabled || light.type === "ambient")) continue;
      const fresh = !this.slotOf.has(f);
      const slot = this.slotFor(f, stamp);
      if (slot < 0) continue; // more than 64 flares: the rest don't draw
      const s = (this.sources[n] ??= blankSource(f, asset));
      s.flare = f;
      s.asset = asset;
      s.slot = slot;
      s.fresh = fresh;
      this.fill(world, s, light);
      n++;
    }
    this.count = n;
    // Slots whose flare wasn't seen this frame are free again.
    for (let k = 0; k < LENS_FLARE_MAX_PER_CAMERA; k++) {
      const owner = this.slotOwner[k];
      if (owner && this.slotSeen[k] !== stamp) {
        this.slotOf.delete(owner);
        this.slotOwner[k] = null;
      }
    }
  }

  release(c: Component): void {
    if (!(c instanceof LensFlare)) return;
    const slot = this.slotOf.get(c);
    if (slot === undefined) return;
    this.slotOf.delete(c);
    this.slotOwner[slot] = null;
  }

  request(view: CameraView, _index: number): PostFeatureRequest | null {
    const e = view.effects;
    // ADR 0821: Panini also for the view's slot (a camera that could draw the view has it on): off, as data, for this one.
    const bits = (this.count > 0 ? 1 : 0) | (e?.sslf && e.bloom ? 2 : 0) | (e?.panini || view.planned?.panini ? 4 : 0);
    return bits === 0 ? null : REQUESTS[bits]!;
  }

  addOcclusion(graph: FrameGraph, scene: Scene, o: FramePassContext & { depth: FrameGraphTextureHandle }): FramePassTasks {
    const task = new FrameGraphLensFlareOcclusionTask(`lensFlareOcclusion${o.index}`, graph, scene, o.viewport);
    task.depthTexture = o.depth;
    graph.addTask(task);
    const view = new LensFlareView(task);
    this.views[o.index] = { graph, view, occlusion: task.outputTexture };
    return {
      reads: [task.outputTexture],
      update: (v: CameraView) => view.update(v.camera, this.sources, this.count, this.dt, !!v.cut),
    };
  }

  /** Camera `index`'s flare layout and occlusion texture in `graph`, or null: its graph has no flare occlusion pass. */
  flares(graph: FrameGraph, index: number): { view: LensFlareView; occlusion: FrameGraphTextureHandle } | null {
    const e = this.views[index];
    return e && e.graph === graph ? e : null;
  }

  /** A texture asset the post chain samples (custom film grain's tile), or null while it loads. */
  texture(path: string): BaseTexture | null {
    return path ? this.host.materials.texture(normalizeAssetPath(path), "graphData") : null;
  }

  dispose(): void {
    this.removeProvider();
    this.removeListener();
    this.views.length = 0;
    this.sources.length = 0;
    this.slotOf.clear();
  }

  /** `flare`'s slot, kept while it is seen each frame; a new one is fresh. -1: none free. */
  private slotFor(f: LensFlare, stamp: number): number {
    let slot = this.slotOf.get(f);
    if (slot === undefined) {
      slot = this.slotOwner.indexOf(null);
      if (slot < 0) return -1;
      this.slotOwner[slot] = f;
      this.slotOf.set(f, slot);
    }
    this.slotSeen[slot] = stamp;
    return slot;
  }

  /** `s`'s pose and light from its node this frame. */
  private fill(world: World, s: FlareSource, light: Light | null): void {
    const e = s.flare.node.entity;
    const m = renderSpace(world).matrix(world, e);
    const o = e * 16;
    s.x = m[o + 12]!;
    s.y = m[o + 13]!;
    s.z = m[o + 14]!;
    const len = Math.hypot(m[o + 8]!, m[o + 9]!, m[o + 10]!);
    if (len > 1e-12) {
      s.dx = m[o + 8]! / len;
      s.dy = m[o + 9]! / len;
      s.dz = m[o + 10]! / len;
    } else {
      s.dx = 0;
      s.dy = 0;
      s.dz = 1;
    }
    const elements = s.asset.elements;
    s.images.length = elements.length;
    for (let k = 0; k < elements.length; k++) {
      const el = elements[k]!;
      s.images[k] = el.type === "image" && el.texture ? this.host.materials.texture(normalizeAssetPath(el.texture), "color") : null;
    }
    if (!light) {
      s.light = "none";
      s.r = s.g = s.b = 1;
      s.intensity = 1;
      return;
    }
    s.light = light.type === "directional" ? "directional" : light.type === "spot" ? "spot" : light.type === "area" ? "area" : "local";
    s.r = Math.pow(Math.max(0, light.color.r), 2.2);
    s.g = Math.pow(Math.max(0, light.color.g), 2.2);
    s.b = Math.pow(Math.max(0, light.color.b), 2.2);
    s.intensity = Math.max(0, light.intensity) * lightIntensityScale(light.type, light.unit, light.width, light.height, light.areaShape);
    const angle = (Math.min(Math.max(light.spotAngle, 1), 179) * Math.PI) / 180;
    s.cosOuter = Math.cos(angle / 2);
    s.cosInner = Math.cos((angle * (1 - Math.min(Math.max(light.spotSoftness, 0), 1))) / 2);
  }

  /** The parsed asset at `path` (JSON, read once and again after the editor saves it), or null when it can't be read (warned once). */
  private asset(path: string): LensFlareAsset | null {
    const key = normalizeAssetPath(path);
    let entry = this.assets.get(key);
    if (!entry) {
      entry = { asset: null };
      this.assets.set(key, entry);
      try {
        const read = parseLensFlare(Assets.json(key), key);
        for (const p of read.problems) this.host.warnOnce(`lensflare|${key}|${p}`, p);
        entry.asset = read.flare;
      } catch (err) {
        this.host.warnOnce(`lensflare|${key}`, `Lens flare "${key}" couldn't be read: ${(err as Error).message}`);
      }
    }
    return entry.asset;
  }
}

function blankSource(flare: LensFlare, asset: LensFlareAsset): FlareSource {
  return { flare, asset, images: [], slot: 0, fresh: false, x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: 1, light: "none", r: 1, g: 1, b: 1, intensity: 1, cosOuter: 0, cosInner: 1 };
}
