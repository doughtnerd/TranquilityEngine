/**
 * The World's Fog on the Babylon backend (ADR 0071, 0110, 0130): a render feature in the `lighting`
 * phase. It sets the scene's distance and height fog, and contributes how much it covers the sky to the
 * lighting rig (ADR 0252), which dims the skybox by it when it resolves after the phase. It also gathers
 * the World's FogVolumes each frame and sets the nearest in view on the scene (ADR 0672).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Frustum } from "@babylonjs/core/Maths/math.frustum.js";
import type { Plane } from "@babylonjs/core/Maths/math.plane.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { World } from "../../core/World";
import { Graphics } from "../Graphics";
import { Fog, FogVolume } from "../components";
import { FOG_VOLUME_MAX, fogVolumeLimit, fogVolumeShape, selectFogVolumes, type FogVolumeBounds } from "../fogVolumes";
import type { RenderFeatureSpec } from "../renderFeatures";
import type { BabylonFeature, FeatureSyncContext } from "./feature";
import { setFogVolumes, setHeightFog, type FogVolumeState } from "./heightFog";
import type { LightingContributions } from "./lighting";

const HEIGHT_FOG_OFF = { on: false, density: 0, base: 0, falloff: 1, color: [1, 1, 1] as [number, number, number] };
const HEIGHT_FOG_SCRATCH = { on: false, density: 0, base: 0, falloff: 1, color: [1, 1, 1] as [number, number, number] };
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const ORIGIN = [0, 0, 0];
const colorScratch = new Color3();

/** What fog needs from the renderer: the scene, and the lighting rig it contributes the sky fog to. */
export interface FogHost {
  readonly scene: Scene;
  readonly lighting: LightingContributions;
}

/** The fog's spec: core, eager, owns Fog and FogVolume. No `after`: it only contributes to the lighting rig (ADR 0252). */
export const FOG_SPEC: RenderFeatureSpec = { name: "fog", phase: "lighting", types: [Fog, FogVolume], lazy: false };

/** A FogVolume gathered this frame: its bounds for the choice, its shape and look for the shaders. */
interface Gathered extends FogVolumeBounds, FogVolumeState {
  center: ArrayLike<number>;
  radius: number;
  rows: Float32Array;
}

/** @internal The World's first enabled Fog, mirrored into the scene's distance and height fog, and its FogVolumes. */
export class FogFeature implements BabylonFeature {
  private skyFogState: { amount: number; color: Color4 } | null = null;
  /** Reused each frame: the gathered volumes (one per slot, grown as needed), this frame's candidates, the chosen. */
  private readonly gathered: Gathered[] = [];
  private readonly candidates: Gathered[] = [];
  private readonly chosen: Gathered[] = [];
  private frustum: Plane[] | null = null;
  private readonly planes: number[][] = [];

  constructor(private readonly host: FogHost) {}

  /** The fog the sky fades to (the frame plan reads it), or null when the fog doesn't affect the sky. */
  skyFog(): { amount: number; color: Color4 } | null {
    return this.skyFogState;
  }

  /**
   * The World's first enabled Fog sets the scene's distance fog (ADR 0071): linear or exponential
   * squared, like three.js's Fog and FogExp2. Its colour is linear here, since the scene renders in
   * linear HDR. With `affectsSkybox`, the sky dims towards the fog and a plain background lerps to it.
   * FogVolumes (ADR 0672) are chosen for the main view's camera (the scene's active camera without one).
   */
  sync(world: World, ctx?: FeatureSyncContext): void {
    this.syncVolumes(world, ctx?.viewCamera ?? (this.host.scene.activeCamera as TargetCamera | null));
    const fog = world._componentsOfType(Fog).find((f) => f.isActiveAndEnabled) ?? null;
    const s = this.host.scene;
    if (!fog) {
      s.fogMode = BabylonScene.FOGMODE_NONE;
      this.skyFogState = null;
      setHeightFog(s, HEIGHT_FOG_OFF);
      return;
    }
    const exp = fog.mode === "exponential";
    s.fogMode = fog.mode === "none" ? BabylonScene.FOGMODE_NONE : exp ? BabylonScene.FOGMODE_EXP2 : BabylonScene.FOGMODE_LINEAR;
    s.fogColor.set(fog.color.r, fog.color.g, fog.color.b).toLinearSpaceToRef(s.fogColor); // in place: no colour per frame
    s.fogDensity = Math.max(0, fog.density);
    s.fogStart = Math.max(0, fog.near);
    s.fogEnd = Math.max(s.fogStart + 1e-3, fog.far);
    const amount = fog.affectsSkybox ? Math.min(1, Math.max(0, fog.skyboxFog)) : 0;
    if (amount <= 0) this.skyFogState = null;
    else {
      this.skyFogState ??= { amount, color: new Color4() };
      this.skyFogState.amount = amount;
      this.skyFogState.color.set(fog.color.r, fog.color.g, fog.color.b, 1);
    }
    this.host.lighting.contribute({ skyFog: amount });
    // Height fog (ADR 0110): in the same linear colour as distance fog.
    const hf = HEIGHT_FOG_SCRATCH;
    hf.on = fog.heightFog;
    hf.density = Math.max(0, fog.heightFogDensity);
    hf.base = fog.heightFogBase;
    hf.falloff = Math.max(1e-4, fog.heightFogFalloff);
    hf.color[0] = s.fogColor.r;
    hf.color[1] = s.fogColor.g;
    hf.color[2] = s.fogColor.b;
    setHeightFog(s, hf);
  }

  /**
   * The World's enabled FogVolumes with some density and size (ADR 0672): each one's shape from its node,
   * then the nearest whose bounds are in `camera`'s view (without a camera: the nearest the origin), up to
   * the particle quality's limit, set on the scene. Colours are linear, like the Fog's.
   */
  private syncVolumes(world: World, camera: TargetCamera | null): void {
    const candidates = this.candidates;
    candidates.length = 0;
    for (const v of world._componentsOfType(FogVolume)) {
      if (!v.isActiveAndEnabled || !(v.density > 0)) continue;
      const g = (this.gathered[candidates.length] ??= { center: ORIGIN, radius: 0, rows: new Float32Array(12), density: 0, falloff: 0, color: [1, 1, 1] });
      const node = v.node, e = node.entity;
      const bounds = node.transform ? fogVolumeShape(world.worldMatrix(e), e * 16, v.radius, g.rows, 0) : fogVolumeShape(IDENTITY, 0, v.radius, g.rows, 0);
      if (!bounds) continue;
      g.center = bounds.center;
      g.radius = bounds.radius;
      g.density = v.density;
      g.falloff = v.falloff;
      colorScratch.set(v.color.r, v.color.g, v.color.b).toLinearSpaceToRef(colorScratch);
      g.color[0] = colorScratch.r;
      g.color[1] = colorScratch.g;
      g.color[2] = colorScratch.b;
      candidates.push(g);
    }
    let eye: ArrayLike<number> = ORIGIN;
    let planes: number[][] | null = null;
    if (camera && candidates.length > 0) {
      // Refresh the view (and `globalPosition`) and projection; both are cached while the camera is unchanged.
      camera.getViewMatrix();
      camera.getProjectionMatrix();
      const p = camera.globalPosition;
      eye = [p.x, p.y, p.z];
      const matrix = camera.getTransformationMatrix();
      if (this.frustum) Frustum.GetPlanesToRef(matrix, this.frustum);
      else this.frustum = Frustum.GetPlanes(matrix);
      planes = this.planes;
      this.frustum.forEach((q, i) => {
        const row = (planes![i] ??= [0, 0, 0, 0]);
        row[0] = q.normal.x;
        row[1] = q.normal.y;
        row[2] = q.normal.z;
        row[3] = q.d;
      });
    }
    const limit = Math.min(FOG_VOLUME_MAX, fogVolumeLimit(Graphics.tier.particles));
    setFogVolumes(this.host.scene, selectFogVolumes(candidates, eye, planes, limit, this.chosen));
  }

  /** Nothing to free: it only sets scene fields, and the scene's disposal ends them. */
  dispose(): void {
    this.skyFogState = null;
    setFogVolumes(this.host.scene, []);
  }
}
