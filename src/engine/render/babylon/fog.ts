/**
 * The World's Fog on the Babylon backend (ADR 0071, 0110, 0130): a render feature in the `lighting`
 * phase. It sets the scene's distance and height fog, and contributes how much it covers the sky to the
 * lighting rig (ADR 0252), which dims the skybox by it when it resolves after the phase. It also gathers
 * the World's FogVolumes each frame and sets the nearest in view on the scene (ADR 0672). With the Fog's `volumetric` on
 * and the tier's `volumetricFog` not off, it sets the scene's volumetric fog (ADR 0675, `volumetricFog.ts`): the grid,
 * the Fog's scattering settings, and the nearest point and spot lights; and the fog graphs (ADR 0676) that make the
 * medium, the Fog's and each chosen volume's (`fogMedia.ts`), with the values they read.
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Frustum } from "@babylonjs/core/Maths/math.frustum.js";
import type { Plane } from "@babylonjs/core/Maths/math.plane.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { World } from "../../core/World";
import { Graphics } from "../Graphics";
import { Fog, FogVolume, IndoorFog, Light } from "../components";
import { worldSun } from "../sunLight";
import { froxelQuality } from "../volumetricGrid";
import { FOG_VOLUME_MAX, fogVolumeLimit, fogVolumeShape, selectFogVolumes, type FogVolumeBounds } from "../fogVolumes";
import type { RenderFeatureSpec } from "../renderFeatures";
import type { BabylonFeature, FeatureSyncContext } from "./feature";
import { fogLight, fogSunShare } from "./fogLight";
import { indoorFogShareFor, volumetricFogRuns } from "./indoorFogShare";
import { setFogVolumes, setHeightFog, type FogVolumeState } from "./heightFog";
import type { LightingContributions } from "./lighting";
import { hasSceneFrame } from "./sceneDepthRegistry";
import { COOKIE_ROW_FLOATS, cookieOf, cookieTable } from "./cookieLights";
import { FOG_GRAPH_VOLUME_VEC4S, VOLUMETRIC_LIGHT_MAX, VOLUMETRIC_LIGHT_VEC4S } from "../fog/froxelMedia";
import { FogMediaBuilder } from "./fogMedia";
import { emptyFogGraphValues, setVolumetricFog, type VolumetricFogSettings } from "./volumetricFog";
import { renderSpace } from "../renderOrigin";

/** √2.2: Babylon's PBR raises the fog factor to 2.2, which for exponential-squared fog is the density × √2.2 (ADR 0708). */
const PBR_FOG_POWER_SQRT = Math.sqrt(2.2);
const HEIGHT_FOG_OFF = { on: false, density: 0, base: 0, falloff: 1, color: [1, 1, 1] as [number, number, number] };
const HEIGHT_FOG_SCRATCH = {
  on: false, density: 0, base: 0, falloff: 1, color: [1, 1, 1] as [number, number, number],
  sun: [0, 0, 0] as [number, number, number], sunDirection: [0, 1, 0] as [number, number, number], anisotropy: 0,
};
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const ORIGIN = [0, 0, 0];
const colorScratch = new Color3();

/** What fog needs from the renderer: the scene, and the lighting rig it contributes the sky fog to. */
export interface FogHost {
  readonly scene: Scene;
  readonly lighting: LightingContributions;
}

/** The fog's spec: core, eager, owns Fog, FogVolume and IndoorFog. No `after`: it only contributes to the lighting rig (ADR 0252). */
export const FOG_SPEC: RenderFeatureSpec = { name: "fog", phase: "lighting", types: [Fog, FogVolume, IndoorFog], lazy: false };

/** A FogVolume gathered this frame: its bounds for the choice, its shape and look for the shaders. */
interface Gathered extends FogVolumeBounds, FogVolumeState {
  center: ArrayLike<number>;
  radius: number;
  rows: Float32Array;
  /** The fog graph's material and values for volumetric fog (ADR 0676). */
  material: string;
  noise: number;
  noiseScale: number;
  wind: [number, number, number];
}

/** A point or spot light gathered for volumetric fog: its distance from the camera to its reach, and its packed vec4s. */
interface FogLight {
  distance: number;
  packed: Float32Array;
  /** Its cookie's row (ADR 0785 §2.4, `writeCookieRow`), kind 0 without one. */
  cookie: Float32Array;
}

/** @internal The World's first enabled Fog, mirrored into the scene's distance and height fog, and its FogVolumes. */
export class FogFeature implements BabylonFeature {
  private skyFogState: { amount: number; color: Color4 } | null = null;
  /** The light reaching the fog this frame (`fogLight`), for the `lit` colour mode. */
  private readonly light = new Float32Array(3);
  private readonly sunShare = new Float32Array(3);
  private readonly sunToward = new Float32Array(3);
  /** The fog's linear colour this frame (lit when `lit`): height fog's, and what PBR surfaces fog towards. */
  private readonly linear = new Color3();
  private readonly albedo = new Color3();
  /** Reused each frame: the gathered volumes (one per slot, grown as needed), this frame's candidates, the chosen. */
  private readonly gathered: Gathered[] = [];
  private readonly candidates: Gathered[] = [];
  private readonly chosen: Gathered[] = [];
  private frustum: Plane[] | null = null;
  private readonly planes: number[][] = [];
  /** Volumetric fog's settings (ADR 0675), reused each frame, and the lights gathered for it. */
  private volumetric: VolumetricFogSettings | null = null;
  private readonly fogLights: FogLight[] = [];
  private readonly litCandidates: FogLight[] = [];
  /** The fog graphs (ADR 0676), and the chosen volumes' materials and graph indices (reused each frame). */
  private readonly media = new FogMediaBuilder((key, message) => this.warnOnce(key, message));
  private readonly volumeMaterials: string[] = [];
  private readonly volumeGraphs: number[] = [];
  private readonly warned = new Set<string>();

  constructor(private readonly host: FogHost) {}

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    console.warn(`[myco] ${message}`);
  }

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
    const fog = world._componentsOfType(Fog).find((f) => f.isActiveAndEnabled) ?? null;
    const s = this.host.scene;
    // ADR 0701: in the `lit` colour mode, analytic fog's colours tint the light reaching the fog.
    const light = fog?.colorMode === "lit" ? (fogLight(s, this.light), this.light) : null;
    // ADR 0712: volumes marked volumetric-only are left out unless volumetric fog runs this frame (as syncVolumetric decides).
    const volumetric = volumetricFogRuns(s, fog);
    const camera = ctx?.viewCamera ?? (s.activeCamera as TargetCamera | null);
    this.syncVolumes(world, camera, light, volumetric);
    if (!fog) {
      s.fogMode = BabylonScene.FOGMODE_NONE;
      this.skyFogState = null;
      setHeightFog(s, HEIGHT_FOG_OFF);
      setVolumetricFog(s, null);
      return;
    }
    const exp = fog.mode === "exponential";
    s.fogMode = fog.mode === "none" ? BabylonScene.FOGMODE_NONE : exp ? BabylonScene.FOGMODE_EXP2 : BabylonScene.FOGMODE_LINEAR;
    const linear = this.linear.set(fog.color.r, fog.color.g, fog.color.b).toLinearSpaceToRef(this.linear); // in place: no colour per frame
    if (light) linear.set(linear.r * light[0]!, linear.g * light[1]!, linear.b * light[2]!);
    // ADR 0708: Babylon takes the scene's fog colour as sRGB and turns it linear again for PBR, and raises PBR's fog
    // factor to the power 2.2 (gamma-era). Hand it the sRGB form of the linear colour, and an exponential-squared
    // density that undoes the power, so PBR surfaces fog to exactly the colour and amount the Fog asks for.
    linear.toGammaSpaceToRef(s.fogColor, s.getEngine().useExactSrgbConversions);
    // ADR 0814: a camera in an IndoorFog sees analytic fog as if everything were `share` times as far: that share of
    // an exponential or height fog's density, and a linear fog's distances that much longer.
    const share = volumetric ? 1 : indoorFogShareFor(world, s, fog, camera);
    const reach = 1 / Math.max(share, 1e-6);
    s.fogDensity = (Math.max(0, fog.density) * share) / (exp ? PBR_FOG_POWER_SQRT : 1);
    s.fogStart = Math.max(0, fog.near) * reach;
    s.fogEnd = Math.max(s.fogStart + 1e-3, fog.far * reach);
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
    hf.density = Math.max(0, fog.heightFogDensity) * share;
    hf.base = fog.heightFogBase;
    hf.falloff = Math.max(1e-4, fog.heightFogFalloff);
    hf.color[0] = linear.r;
    hf.color[1] = linear.g;
    hf.color[2] = linear.b;
    hf.sun[0] = hf.sun[1] = hf.sun[2] = 0;
    if (light) {
      // ADR 0726: a lit fog scatters the sun's share through its anisotropy's lobe, as Unreal's directional inscattering.
      fogSunShare(s, this.sunShare, this.sunToward);
      const albedo = this.albedo.set(fog.color.r, fog.color.g, fog.color.b).toLinearSpaceToRef(this.albedo);
      for (let i = 0; i < 3; i++) {
        hf.sun[i] = (i === 0 ? albedo.r : i === 1 ? albedo.g : albedo.b) * this.sunShare[i]!;
        hf.color[i] = Math.max(0, hf.color[i]! - hf.sun[i]!);
        hf.sunDirection[i] = this.sunToward[i]!;
      }
      hf.anisotropy = fog.anisotropy;
    }
    setHeightFog(s, hf);
    this.syncVolumetric(world, fog, camera);
  }

  /**
   * Volumetric fog (ADR 0675): on with the Fog's `volumetric`, a grid on this tier, and a frame graph to run it. The
   * albedo is linear, the anisotropy within ±0.9, the ambient share within 0 to 1; the lights are the
   * `VOLUMETRIC_LIGHT_MAX` point and spot lights nearest the camera (by how far it is outside their reach) with some
   * intensity × `volumetricIntensity`; the sun's share is its `volumetricIntensity`.
   */
  private syncVolumetric(world: World, fog: Fog, camera: TargetCamera | null): void {
    const s = this.host.scene;
    const froxels = fog.volumetric ? froxelQuality(Graphics.tier.volumetricFog ?? "off") : null;
    if (!froxels || !hasSceneFrame(s)) {
      setVolumetricFog(s, null);
      return;
    }
    const v = (this.volumetric ??= {
      froxels,
      distance: 100,
      albedo: [1, 1, 1],
      anisotropy: 0,
      ambient: 1,
      temporal: true,
      sampling: "stable",
      sunScale: 1,
      lights: new Float32Array(VOLUMETRIC_LIGHT_MAX * VOLUMETRIC_LIGHT_VEC4S * 4),
      lightCount: 0,
      media: null!,
      ...emptyFogGraphValues(),
    });
    v.froxels = froxels;
    v.distance = Math.max(1, fog.volumetricDistance);
    colorScratch.set(fog.albedo.r, fog.albedo.g, fog.albedo.b).toLinearSpaceToRef(colorScratch);
    v.albedo[0] = colorScratch.r;
    v.albedo[1] = colorScratch.g;
    v.albedo[2] = colorScratch.b;
    v.anisotropy = Math.min(0.9, Math.max(-0.9, fog.anisotropy));
    v.ambient = Math.min(1, Math.max(0, fog.ambient));
    v.temporal = fog.temporal;
    v.sampling = fog.volumetricSampling;
    v.sunScale = Math.max(0, worldSun(world).light?.volumetricIntensity ?? 1);
    this.syncGraphs(world, fog, v);
    // The point and spot lights, nearest the camera first.
    let eye: ArrayLike<number> = ORIGIN;
    if (camera) {
      camera.getViewMatrix(); // refreshes globalPosition
      const p = camera.globalPosition;
      eye = [p.x, p.y, p.z];
    }
    const lit = this.litCandidates;
    lit.length = 0;
    for (const l of world._componentsOfType(Light)) {
      if ((l.type !== "point" && l.type !== "spot") || !l.isActiveAndEnabled) continue;
      const strength = Math.max(0, l.intensity) * Math.max(0, l.volumetricIntensity);
      if (!(strength > 0)) continue;
      const f = (this.fogLights[lit.length] ??= { distance: 0, packed: new Float32Array(VOLUMETRIC_LIGHT_VEC4S * 4), cookie: new Float32Array(COOKIE_ROW_FLOATS) });
      // ADR 0785 §2.4: the cookie the lighting rig gave it this frame, the same row the lit materials read.
      const ci = cookieOf(s, l);
      if (ci >= 0) {
        const rows = cookieTable(s).rows;
        for (let k = 0, from = ci * COOKIE_ROW_FLOATS; k < COOKIE_ROW_FLOATS; k++) f.cookie[k] = rows[from + k]!;
      } else f.cookie[7] = 0;
      const m = renderSpace(world).matrix(world, l.node.entity), o = l.node.entity * 16;
      const x = m[o + 12]!, y = m[o + 13]!, z = m[o + 14]!;
      const range = Math.max(0, l.range);
      const d = Math.hypot(x - eye[0]!, y - eye[1]!, z - eye[2]!);
      f.distance = range > 0 ? Math.max(0, d - range) : 0;
      colorScratch.set(l.color.r, l.color.g, l.color.b).toLinearSpaceToRef(colorScratch);
      const P = f.packed;
      P[0] = x;
      P[1] = y;
      P[2] = z;
      P[3] = range;
      P[4] = colorScratch.r * strength;
      P[5] = colorScratch.g * strength;
      P[6] = colorScratch.b * strength;
      if (l.type === "spot") {
        // Babylon's spot cone (`lighting.ts`): the full angle, softened inward by `spotSoftness`.
        const angle = (Math.min(Math.max(l.spotAngle, 1), 179) * Math.PI) / 180;
        const inner = angle * (1 - Math.min(Math.max(l.spotSoftness, 0), 1));
        const dx = m[o + 8]!, dy = m[o + 9]!, dz = m[o + 10]!, len = Math.hypot(dx, dy, dz) || 1;
        P[7] = Math.cos(inner / 2);
        P[8] = dx / len;
        P[9] = dy / len;
        P[10] = dz / len;
        P[11] = Math.cos(angle / 2);
      } else {
        P[7] = 1;
        P[8] = 0;
        P[9] = 0;
        P[10] = 1;
        P[11] = -2; // a point light: no cone
      }
      lit.push(f);
    }
    lit.sort((a, b) => a.distance - b.distance);
    v.lightCount = Math.min(VOLUMETRIC_LIGHT_MAX, lit.length);
    for (let i = 0; i < v.lightCount; i++) v.lights.set(lit[i]!.packed, i * VOLUMETRIC_LIGHT_VEC4S * 4);
    const cookies = (v.cookies ??= new Float32Array(VOLUMETRIC_LIGHT_MAX * COOKIE_ROW_FLOATS));
    for (let i = 0; i < VOLUMETRIC_LIGHT_MAX; i++) {
      if (i < v.lightCount) cookies.set(lit[i]!.cookie, i * COOKIE_ROW_FLOATS);
      else cookies[i * COOKIE_ROW_FLOATS + 7] = 0;
    }
    v.cookieAtlas = cookieTable(s).atlas;
    setVolumetricFog(s, v);
  }

  /**
   * The fog graphs (ADR 0676): the set for the Fog's material and the chosen volumes', and the values they read, in
   * ADR 0676's layout. Fog: (albedo, 0), (height fog's density or 0, base, falloff, 0), (noise, scale, 0, 0), (wind, 0).
   * A volume: its matrix rows, (colour, density), (falloff, 0, 0, 0), (noise, scale, 0, 0), (wind, 0), (graph, 0, 0, 0).
   */
  private syncGraphs(world: World, fog: Fog, v: VolumetricFogSettings): void {
    const chosen = this.chosen;
    const mats = this.volumeMaterials;
    mats.length = 0;
    for (const g of chosen) mats.push(g.material);
    v.media = this.media.build(fog.material, mats, this.volumeGraphs);
    v.time = world.time.time;
    const F = v.fog;
    F.fill(0);
    F[0] = v.albedo[0];
    F[1] = v.albedo[1];
    F[2] = v.albedo[2];
    F[4] = fog.heightFog ? Math.max(0, fog.heightFogDensity) : 0;
    F[5] = fog.heightFogBase;
    F[6] = Math.max(1e-4, fog.heightFogFalloff);
    F[8] = Math.min(1, Math.max(0, fog.noise));
    F[9] = Math.max(0.01, fog.noiseScale);
    F[12] = fog.wind.x;
    F[13] = fog.wind.y;
    F[14] = fog.wind.z;
    const V = v.volumes, n = FOG_GRAPH_VOLUME_VEC4S * 4;
    V.fill(0);
    v.volumeCount = Math.min(chosen.length, V.length / n);
    for (let i = 0; i < v.volumeCount; i++) {
      const g = chosen[i]!, o = i * n;
      V.set(g.rows, o);
      V[o + 12] = g.color[0];
      V[o + 13] = g.color[1];
      V[o + 14] = g.color[2];
      V[o + 15] = g.density;
      V[o + 16] = g.falloff;
      V[o + 20] = g.noise;
      V[o + 21] = g.noiseScale;
      V[o + 24] = g.wind[0];
      V[o + 25] = g.wind[1];
      V[o + 26] = g.wind[2];
      V[o + 28] = this.volumeGraphs[i] ?? 0;
    }
  }

  /**
   * The World's enabled FogVolumes with some density and size (ADR 0672): each one's shape from its node,
   * then the nearest whose bounds are in `camera`'s view (without a camera: the nearest the origin), up to
   * the particle quality's limit, set on the scene; volumetric-only ones (ADR 0712) only while volumetric fog runs. Colours are linear, like the Fog's; `light` (the Fog's `lit` mode)
   * tints the analytic copies, not the volumetric media, which light themselves.
   */
  private syncVolumes(world: World, camera: TargetCamera | null, light: ArrayLike<number> | null, volumetric: boolean): void {
    const candidates = this.candidates;
    candidates.length = 0;
    for (const v of world._componentsOfType(FogVolume)) {
      if (!v.isActiveAndEnabled || !(v.density > 0) || (v.volumetricOnly && !volumetric)) continue;
      const g = (this.gathered[candidates.length] ??= { center: ORIGIN, radius: 0, rows: new Float32Array(12), density: 0, falloff: 0, color: [1, 1, 1], material: "", noise: 0, noiseScale: 1, wind: [0, 0, 0] });
      const node = v.node, e = node.entity;
      const bounds = node.transform ? fogVolumeShape(renderSpace(world).matrix(world, e), e * 16, v.radius, g.rows, 0) : fogVolumeShape(IDENTITY, 0, v.radius, g.rows, 0);
      if (!bounds) continue;
      g.center = bounds.center;
      g.radius = bounds.radius;
      g.density = v.density;
      g.falloff = v.falloff;
      g.material = v.material;
      g.noise = Math.min(1, Math.max(0, v.noise));
      g.noiseScale = Math.max(0.01, v.noiseScale);
      g.wind[0] = v.wind.x;
      g.wind[1] = v.wind.y;
      g.wind[2] = v.wind.z;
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
    setFogVolumes(this.host.scene, selectFogVolumes(candidates, eye, planes, limit, this.chosen), light);
  }

  /** Nothing to free: it only sets scene fields, and the scene's disposal ends them. */
  dispose(): void {
    this.skyFogState = null;
    setFogVolumes(this.host.scene, []);
    setVolumetricFog(this.host.scene, null);
  }
}
