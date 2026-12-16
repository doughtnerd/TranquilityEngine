/**
 * The World's environment on Babylon.js (ADR 0053, 0113, 0589): the first active Environment component's map (loaded and
 * prefiltered on demand) lighting the scene and drawn as the skybox, with the studio room of the default rig (ADR 0277)
 * when the World has no map, and a procedural sky's bake when the map is a `*.sky.json` (ADR 0112, contributed to the
 * lighting rig, ADR 0252). Part of the lighting rig (`lighting.ts`), which resolves it after its lights each frame.
 */
import { Material } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { EquiRectangularCubeTexture } from "@babylonjs/core/Materials/Textures/equiRectangularCubeTexture.js";
import { EXRCubeTexture } from "@babylonjs/core/Materials/Textures/exrCubeTexture.js";
import { HDRCubeTexture } from "@babylonjs/core/Materials/Textures/hdrCubeTexture.js";
import "./prefilterGuard";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { World } from "../../core/World";
import { Assets } from "../../scene/Assets";
import { worldEnvironment } from "../worldSky";
import { DEFAULT_RIG } from "./defaultRig";
import { createStudioTexture } from "./studioCube";
import { cubemapReady, loadCubemap } from "./sky/cubemaps";
import { normalizeAssetPath } from "../../scene/assetPath";
import type { onceWarner } from "../../core/onceWarnings";
import { EVERY_LAYER } from "./layerMasks";
import { stampDrawRole } from "./queues";

interface EnvMap {
  path: string;
  texture: BaseTexture | null;
  /** A copy drawn as the sky (skybox coordinates). */
  sky: BaseTexture | null;
  /** Loading it failed: there's nothing to wait for. */
  failed: boolean;
}

/**
 * How an environment map is read, by file name; null for unsupported files. Equirectangular images
 * (ADR 0053), prefiltered `.env`/`.dds` cubes and six-image `*.cubemap.json` assets (ADR 0113), and
 * procedural `*.sky.json` skies (ADR 0112, drawn and baked by `sky/BabylonSky.ts`).
 */
export function environmentKind(path: string): "hdr" | "exr" | "ldr" | "cube" | "faces" | "sky" | null {
  const p = path.split(/[?#]/)[0]!.toLowerCase();
  if (p.endsWith(".hdr")) return "hdr";
  if (p.endsWith(".exr")) return "exr";
  if (/\.(png|jpe?g)$/.test(p)) return "ldr";
  if (/\.(env|dds)$/.test(p)) return "cube";
  if (p.endsWith(".cubemap.json")) return "faces";
  if (p.endsWith(".sky.json")) return "sky";
  return null;
}

/** The size of the prefiltered cube made from an environment map (per face). */
export const ENV_SIZE = 256;

/** @internal What the environment resolves with each frame, from the lighting rig's contributions (ADR 0252). */
export interface EnvironmentFrame {
  /** The view camera's far plane, which the skybox fits inside until `fit` sizes it per camera. */
  readonly far: number;
  /** A procedural sky's bake, contributed this frame (lights the scene when the map is a sky), or null. */
  readonly skyEnvironment: BaseTexture | null;
  /** How much the World's fog covers the sky, 0 to 1: the skybox dims by it and hides at 1. */
  readonly skyFog: number;
}

/**
 * @internal The environment of one scene: its map, the studio room (made and owned here, or someone else's, or none),
 * and the skybox.
 */
export class BabylonEnvironment {
  private envMap: EnvMap | null = null;
  private studio: BaseTexture | null = null;
  /** The studio room is someone else's: never made or disposed here. */
  private readonly studioShared: boolean;
  private skybox: Mesh | null = null;
  private skyMaterial: PBRMaterial | null = null;

  /** `studio`: undefined makes and owns one; a texture or null is the caller's (the asset thumbnails share one, ADR 0153). */
  constructor(
    private readonly scene: Scene,
    private readonly warnOnce: ReturnType<typeof onceWarner>,
    studio?: BaseTexture | null,
  ) {
    this.studioShared = studio !== undefined;
    this.studio = studio ?? null;
  }

  /**
   * The World's first active Environment sets lighting and sky: its map (loaded and prefiltered on
   * demand), intensities, blur and rotation. Without one, the studio room lights lit materials at the
   * default rig's intensity (`DEFAULT_RIG.studio`) and there's no sky.
   */
  sync(world: World, frame: EnvironmentFrame): void {
    const env = worldEnvironment(world);
    let path = env ? normalizeAssetPath(env.map) : "";
    const procedural = environmentKind(path) === "sky";
    if (procedural) path = ""; // drawn and baked by the sky (ADR 0112); its bake is contributed (`skyEnvironment`)
    if (path !== (this.envMap?.path ?? "")) this.loadEnvironmentMap(path);
    const map = procedural ? frame.skyEnvironment : this.envMap?.texture && cubemapReady(this.envMap.texture) ? this.envMap.texture : null;
    if (!this.studioShared) this.studio ??= createStudioTexture(this.scene);
    // Negated: Babylon's right-handed lookups mirrored z after the turn, and the World is now mirrored instead (ADR 0164).
    const turn = env ? (-env.rotation * Math.PI) / 180 : 0;
    // Only a ready texture goes to the scene: prefiltering swaps a cube's GPU texture when it finishes,
    // and materials that bound the first one on WebGPU would keep drawing with it once destroyed.
    const lighting = map ?? (this.studio?.isReady() ? this.studio : null);
    if (lighting && "rotationY" in lighting) (lighting as { rotationY: number }).rotationY = turn;
    if (this.scene.environmentTexture !== lighting) this.scene.environmentTexture = lighting;
    this.scene.environmentIntensity = env ? Math.max(0, env.intensity) * (map ? 1 : DEFAULT_RIG.studio) : DEFAULT_RIG.studio;

    if (procedural) {
      this.skybox?.setEnabled(false);
      return;
    }
    // The sky's copy is made once the map is ready (after prefiltering), for the same reason.
    if (map && !this.envMap!.sky) {
      const copy = map.clone();
      if (copy) copy.coordinatesMode = Texture.SKYBOX_MODE;
      this.envMap!.sky = copy;
    }
    const skyFog = frame.skyFog;
    const sky = env?.skybox && map && skyFog < 1 ? this.envMap!.sky : null;
    if (!sky) {
      this.skybox?.setEnabled(false);
      return;
    }
    if (!this.skybox) {
      this.skybox = CreateBox("myco.skybox", { size: 1 }, this.scene);
      this.skybox.isPickable = false;
      this.skybox.layerMask = EVERY_LAYER; // ADR 0696: as in Unity, layers don't hide the sky
      // One box serves every camera: `fit` centres and sizes it for each camera just before it draws
      // (not `infiniteDistance`, whose matrix followed whichever camera computed it last, nor a size from
      // the first camera's far plane, which put the sky past the editor's camera preview inset's far
      // plane, drawing it black). Culling is skipped: each camera's cull task ran before its `fit`.
      this.skybox.alwaysSelectAsActiveMesh = true;
      this.skyMaterial = new PBRMaterial("myco.skybox", this.scene);
      this.skyMaterial.backFaceCulling = false;
      this.skyMaterial.disableLighting = true;
      // ADR 0779 §2 step 4: the sky draws last in the opaque queues, depth-tested and writing no depth, as the procedural
      // sky does (`BabylonSky.ts`): in Babylon's alpha-test list (drawn after the opaque one; its alpha is 1, so nothing
      // is cut), sorted after every cutout draw (`queues.ts`), and out of the geometry pass, which skips materials that
      // write no depth.
      this.skyMaterial.transparencyMode = Material.MATERIAL_ALPHATEST;
      this.skyMaterial.disableDepthWrite = true;
      stampDrawRole(this.skyMaterial, "sky");
      this.skybox.material = this.skyMaterial;
    }
    const mat = this.skyMaterial!;
    this.skybox.setEnabled(true);
    this.skybox.scaling.setAll(Math.max(1, frame.far) * 1.1); // until `fit` sizes it per camera
    if (mat.reflectionTexture !== sky) mat.reflectionTexture = sky;
    if ("rotationY" in sky) (sky as { rotationY: number }).rotationY = turn;
    mat.microSurface = 1 - Math.min(1, Math.max(0, env!.skyboxBlur));
    mat.environmentIntensity = Math.max(0, env!.skyboxIntensity) * (1 - skyFog);
  }

  /** Centre and size the skybox for the camera about to draw: its corners stay inside the far plane. */
  fit(camera: TargetCamera): void {
    const box = this.skybox;
    if (!box?.isEnabled()) return;
    const far = camera.maxZ > 0 ? camera.maxZ : 10000; // 0 is Babylon's infinite far plane
    camera.getViewMatrix(); // refreshes globalPosition (cached when the camera hasn't moved)
    box.position.copyFrom(camera.globalPosition);
    box.scaling.setAll(Math.max(1, far) * 1.1);
    box.computeWorldMatrix(true);
  }

  private loadEnvironmentMap(path: string): void {
    this.envMap?.texture?.dispose();
    this.envMap?.sky?.dispose();
    if (!path) {
      this.envMap = null;
      return;
    }
    const entry: EnvMap = { path, texture: null, sky: null, failed: false };
    this.envMap = entry;
    // Presence, not a URL: a six-image `*.cubemap.json` is a JSON asset, which has none (its faces do).
    if (!Assets.has(path)) {
      this.warnOnce(`env|${path}`, `environment map "${path}" isn't in the project; using the built-in environment.`);
      return;
    }
    const kind = environmentKind(path);
    if (!kind) {
      this.warnOnce(`env|${path}`, `environment map "${path}" isn't an .hdr, .exr, .png, .jpg, .env, .dds, .cubemap.json or .sky.json file; using the built-in environment.`);
      return;
    }
    const failed = (message?: string) => {
      entry.failed = true;
      console.error(`[myco] failed to load environment map "${path}": ${message ?? "unknown error"}`);
    };
    if (kind === "cube" || kind === "faces") {
      try {
        entry.texture = loadCubemap(path, kind, this.scene, failed);
      } catch (err) {
        failed((err as Error).message);
      }
      return;
    }
    let url: string;
    try {
      url = Assets.url(path);
    } catch (err) {
      failed((err as Error).message);
      return;
    }
    entry.texture =
      kind === "hdr"
        ? new HDRCubeTexture(url, this.scene, ENV_SIZE, false, true, false, true, null, failed)
        : kind === "exr"
          ? new EXRCubeTexture(url, this.scene, ENV_SIZE, false, true, false, true, null, failed)
          : new EquiRectangularCubeTexture(url, this.scene, ENV_SIZE, false, true, null, failed);
  }

  /**
   * Whether the Environment's map has loaded and lights the scene, as of the last sync (ADR 0189). True
   * when there's nothing to wait for: no map, a procedural sky's (the sky feature waits for its bake), or
   * one that isn't in the project or failed to load.
   */
  settled(): boolean {
    const map = this.envMap;
    return !map?.texture || map.failed || this.scene.environmentTexture === map.texture;
  }

  /** The environment map's state (the lighting diagnostics). */
  state(): { environment: string; environmentLoaded: boolean; skybox: boolean } {
    return {
      environment: this.envMap?.path ?? "",
      environmentLoaded: !!this.envMap?.texture && cubemapReady(this.envMap.texture),
      skybox: !!this.skybox?.isEnabled(),
    };
  }

  /** Dispose of the environment map and its sky copy, the studio room (unless it's shared), and the skybox. Safe to call twice. */
  dispose(): void {
    this.envMap?.texture?.dispose();
    this.envMap?.sky?.dispose();
    this.envMap = null;
    if (this.scene.environmentTexture === this.studio) this.scene.environmentTexture = null;
    if (!this.studioShared) this.studio?.dispose();
    this.studio = null;
    this.skybox?.dispose();
    this.skybox = null;
    this.skyMaterial?.dispose();
    this.skyMaterial = null;
  }
}
