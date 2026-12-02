/** Water as a lazy render feature (ADR 0130): its own module so `features.ts` doesn't import `water.ts` (ADR 0083). */
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { Component } from "../../core/Component";
import type { World } from "../../core/World";
import { WaterSurface } from "../water/WaterSurface";
import { PICK_ORDER, type BabylonFeature, type DrawnNode, type FeatureSyncContext } from "./feature";
import { BabylonWater, type BabylonWaterProbe } from "./water";
import { WaterBursts, type WaterBurstHost, type WaterBurstStats } from "./waterBursts";

declare module "../RenderSurface" {
  interface RenderFeatureDiagnostics {
    /** The Water plugin's surfaces (ADR 0140), once its feature has loaded. */
    water?: { surfaces: number; bursts?: WaterBurstStats };
  }
}

/**
 * @internal Water surfaces over `BabylonWater`, and their splash and impact bursts (ADR 0663 §3, `WaterBursts`) when
 * given a host to play particles with.
 */
export class WaterFeature implements BabylonFeature {
  readonly water: BabylonWater;
  private readonly bursts: WaterBursts | null;

  constructor(scene: Scene, probeLookup: BabylonWaterProbe, bursts?: WaterBurstHost, textureAt?: (reference: string) => Texture | null) {
    this.water = new BabylonWater(scene, probeLookup, textureAt);
    this.bursts = bursts ? new WaterBursts(bursts) : null;
  }

  sync(world: World, ctx?: FeatureSyncContext): void {
    this.water.sync(world, world._componentsOfType(WaterSurface), ctx?.viewCamera ?? null);
    this.bursts?.sync(world);
  }

  release(c: Component): void {
    if (c instanceof WaterSurface) this.water.release(c);
  }

  /** ADR 0276: each surface drawn, as its mesh, depth-tested. Water casts no shadow (it's transparent and never has). */
  *drawn(): Iterable<DrawnNode> {
    for (const { surface, mesh } of this.water.drawn()) yield { component: surface, shape: { kind: "meshes", meshes: [mesh] }, order: PICK_ORDER.depthTested };
  }

  /** `RenderDiagnostics.features.water` (ADR 0154). */
  diagnostics(): { surfaces: number; bursts?: WaterBurstStats } {
    return this.bursts ? { ...this.water.state(), bursts: this.bursts.state() } : this.water.state();
  }

  dispose(): void {
    this.water.dispose();
    this.bursts?.dispose();
  }
}
