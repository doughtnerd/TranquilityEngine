/**
 * The procedural sky on Babylon (ADR 0112): the World's sky asset (an Environment whose map is a
 * `*.sky.json`) drawn live behind every camera, and baked to a prefiltered cubemap for image-based
 * lighting and reflections.
 *
 * - Drawing: a box around each camera (`fit`, as the skybox does) with the sky shader; its local
 *   vertex positions are the view directions.
 * - Baking: the six faces rendered with the same sky function through a full-screen effect (no
 *   cameras, no depth), prefiltered with Babylon's `HDRFiltering`, and handed to the lighting once
 *   its spherical harmonics (diffuse light) are read back. The previous bake keeps lighting the
 *   scene until then, and is disposed a few frames after the swap: a texture swapped under bound
 *   materials would leave WebGPU drawing with a destroyed one (see `environmentRig.ts`).
 * - When: `SkyBakeScheduler` (on change, throttled; when the time of day moves past a threshold).
 *   Bakes run before the frame graph, like reflection probe captures.
 * - Volumetric clouds (ADR 0689): `BabylonClouds` marches them for the main view's camera before the frame graph; the
 *   sky composites the result by direction, and the bake marches them inline at reduced steps. The read-back cloud
 *   shadow at the camera dims the sun the sky contributes. Off on the tier's `volumetricClouds: "off"`: volumetric
 *   layers draw flat, and only their shadow map is drawn, so their shadow still dims the sun (ADR 0713).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { EffectRenderer, EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import "@babylonjs/core/Materials/Textures/baseTexture.polynomial.js";
import { HDRFiltering } from "@babylonjs/core/Materials/Textures/Filtering/hdrFiltering.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { RenderTargetWrapper } from "@babylonjs/core/Engines/renderTargetWrapper.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Vector3, Vector4 } from "@babylonjs/core/Maths/math.vector.js";
import { ToHalfFloat } from "@babylonjs/core/Misc/halfFloat.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { skyFog, skyFogChanged } from "../../sky/skyFog";
import type { World } from "../../../core/World";
import { Assets } from "../../../scene/Assets";
import { readSkyAsset, type LiveSky } from "../../../sky/skyAsset";
import { environmentHeight, worldEnvironment, worldSkyPath } from "../../worldSky";
import { skyInWorld, skyPlacedBySun } from "../../sunLight";
import { skyUnitScale, type SkySettings } from "../../../sky/skyFormat";
import { SkyBakeScheduler, skyLight } from "../../../sky/skyMath";
import { skyMultipleScattering, type MultipleScatteringTable } from "../../../sky/atmosphereLut";
import { Fog } from "../../components";
import { overdrawShader, useOverdraw } from "../overdrawView";
import { SKY_BAKE_SHADER, SKY_SHADER } from "./skyShader";
import { SKY_BAKE_DEFINE, SKY_BAKE_SAMPLERS, SKY_BAKE_UNIFORMS, SKY_SAMPLERS, SKY_UNIFORMS } from "../../sky/skySource";
import { CLOUD_UNIFORMS, volumetricLayers } from "../../clouds/cloudFrame";
import { BabylonClouds, type CloudInput } from "./BabylonClouds";
import { Graphics } from "../../Graphics";
import type { BabylonFeature, FeatureSyncContext } from "../feature";
import type { LightingContributions } from "../lighting";
import { packSkyUniforms, SKY_QUALITY, type SkyFrame } from "../../sky/skyUniforms";
import { unclampedDiffuse } from "../prefilterGuard";
import { fogLight } from "../fogLight";
import { indoorFogShareFor } from "../indoorFogShare";
import { normalizeAssetPath } from "../../../scene/assetPath";
import { EVERY_LAYER } from "../layerMasks";
import { stampDrawRole } from "../queues";
import { volumetricFogEnd } from "../heightFog";
import type { ViewInfo } from "../../feature/view";
import { cameraOfView } from "../featureViews";

/** Samples per texel when prefiltering a bake: a sky is smooth, so far fewer than a photo's 4096. */
const PREFILTER_QUALITY = 256;
/** Frames to wait for a bake's diffuse lighting before using it anyway. */
const POLYNOMIAL_TIMEOUT = 90;
/** Frames a replaced bake lives on, so no frame still in flight draws with it. */
const RETIRE_FRAMES = 3;

/** Cube face directions (up, right, front) as Babylon's `HDRFiltering` maps a quad to each face. */
const FACES: readonly (readonly [Vector3, Vector3, Vector3])[] = [
  [new Vector3(0, 0, -1), new Vector3(0, -1, 0), new Vector3(1, 0, 0)],
  [new Vector3(0, 0, 1), new Vector3(0, -1, 0), new Vector3(-1, 0, 0)],
  [new Vector3(1, 0, 0), new Vector3(0, 0, 1), new Vector3(0, 1, 0)],
  [new Vector3(1, 0, 0), new Vector3(0, 0, -1), new Vector3(0, -1, 0)],
  [new Vector3(1, 0, 0), new Vector3(0, -1, 0), new Vector3(0, 0, 1)],
  [new Vector3(-1, 0, 0), new Vector3(0, -1, 0), new Vector3(0, 0, -1)],
];

const language = (engine: AbstractEngine) => (engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL);

/** The sky's box and shader for one scene. `update` packs a frame's uniforms; textures load on demand by asset path. */
class SkyDrawable {
  readonly mesh: Mesh;
  readonly material: ShaderMaterial;
  private readonly vectors = SKY_UNIFORMS.map(() => new Vector4());
  private readonly packed = new Float32Array(SKY_UNIFORMS.length * 4);
  private readonly textures = new Map<string, Texture | null>();
  private placeholder: RawTexture;
  private moonTex: BaseTexture | null = null;
  private milkyTex: BaseTexture | null = null;
  private cloudNoise: { base: BaseTexture; detail: BaseTexture } | null = null;
  /** ADR 0727: the atmosphere's multiple scattering table as a texture (half floats, bilinear, clamped), and the table it holds. */
  private msTexture: RawTexture | null = null;
  private msTable: MultipleScatteringTable | null = null;
  /** What the last `update` bound as `msLut`. */
  private msBound: BaseTexture | null = null;
  private readonly cloudRows = [0, 1, 2, 3, 4].map((r) => SKY_UNIFORMS.indexOf((r < 4 ? `cloudVP${r}` : "cloudView") as (typeof SKY_UNIFORMS)[number]));

  constructor(private readonly scene: Scene) {
    this.mesh = CreateBox("myco.sky", { size: 1 }, scene);
    this.mesh.isPickable = false;
    this.mesh.layerMask = EVERY_LAYER; // ADR 0696: as in Unity, layers don't hide the sky
    // One box serves every camera (`fit` centres it on each); culling is skipped for the same reason.
    this.mesh.alwaysSelectAsActiveMesh = true;
    this.mesh.doNotSyncBoundingInfo = true;
    this.material = new ShaderMaterial(
      "myco.sky",
      scene,
      { vertex: SKY_SHADER, fragment: SKY_SHADER },
      // ADR 0779 §2 step 4: the sky draws last in the opaque queues, after opaque and cutout draws. Babylon draws its
      // alpha-test list after its opaque list, so the sky asks for alpha testing to be in it (its shader tests nothing),
      // and the queues' sort puts it after every cutout draw (`queues.ts`).
      { attributes: ["position"], uniforms: ["worldViewProjection", ...SKY_UNIFORMS, ...overdrawShader("opaque").uniforms], samplers: [...SKY_SAMPLERS], shaderLanguage: language(scene.getEngine()), needAlphaTesting: true },
    );
    stampDrawRole(this.material, "sky");
    this.material.backFaceCulling = false;
    this.material.disableDepthWrite = true; // depth-tested against what's drawn, writing none
    SKY_UNIFORMS.forEach((u, i) => this.material.setVector4(u, this.vectors[i]));
    this.placeholder = RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene, false);
    this.material.setTexture("moonTex", this.placeholder);
    this.material.setTexture("milkyTex", this.placeholder);
    this.material.setTexture("cloudTex", this.placeholder);
    this.material.setTexture("msLut", this.placeholder);
    this.mesh.material = this.material;
    useOverdraw(this.material, scene, "opaque"); // ADR 0674: grey in the scene view's overdraw view
    // ADR 0779 M1 wave 3: the sky's height fog starts where the drawing camera's volumetric grid ends (the apply pass fogs
    // the sky with the grid's far slice up to there), so no metre is fogged twice. At each draw: per camera, this frame's
    // grid. Without one the packed value stands (0: from the eye), bound just before this.
    this.material.onBindObservable.add(() => {
      const effect = this.material.getEffect();
      const camera = scene.activeCamera;
      const end = volumetricFogEnd(scene, camera);
      if (!effect || !camera || !(end > 0)) return;
      const m = camera.getViewMatrix().m; // the view-z axis (Babylon's left-handed view): what the grid's depth is along
      effect.setFloat4("fogStart", end, m[2]!, m[6]!, m[10]!);
    });
  }

  /** A loaded image texture for an asset path, or null while loading / when missing. */
  texture(path: string): Texture | null {
    const p = normalizeAssetPath(path);
    if (!p) return null;
    let t = this.textures.get(p);
    if (t === undefined) {
      t = null;
      try {
        t = new Texture(Assets.url(p), this.scene, false, true);
        t.wrapU = Texture.WRAP_ADDRESSMODE;
        t.wrapV = Texture.CLAMP_ADDRESSMODE;
      } catch {
        console.warn(`[myco] sky texture "${p}" isn't in the project.`);
      }
      this.textures.set(p, t);
    }
    return t?.isReady() ? t : null;
  }

  /** Whether a texture it asked for is still loading. */
  loading(): boolean {
    for (const t of this.textures.values()) if (t && !t.isReady()) return true;
    return false;
  }

  /** Pack `frame` (its texture flags filled from the settings) into the material. */
  update(frame: Omit<SkyFrame, "moonTexture" | "milkyWayTexture">): SkyFrame {
    const moon = this.texture(frame.settings.moon.texture);
    const milky = this.texture(frame.settings.stars.milkyWay);
    this.moonTex = moon;
    this.milkyTex = milky;
    this.material.setTexture("moonTex", moon ?? this.placeholder);
    this.material.setTexture("milkyTex", milky ?? this.placeholder);
    this.msBound = this.multipleScattering(frame.settings);
    this.material.setTexture("msLut", this.msBound);
    const full: SkyFrame = { ...frame, moonTexture: !!moon, milkyWayTexture: !!milky };
    packSkyUniforms(full, this.packed);
    for (let i = 0; i < this.vectors.length; i++) this.vectors[i].set(this.packed[i * 4], this.packed[i * 4 + 1], this.packed[i * 4 + 2], this.packed[i * 4 + 3]);
    return full;
  }

  /** ADR 0727: the texture of the sky's multiple scattering table, uploaded when the table changes; the placeholder without one. */
  private multipleScattering(settings: SkySettings): BaseTexture {
    const table = skyMultipleScattering(settings);
    if (!table) return this.placeholder;
    if (table !== this.msTable) {
      const half = new Uint16Array(table.data.length);
      for (let i = 0; i < half.length; i++) half[i] = ToHalfFloat(table.data[i]!);
      if (!this.msTexture) {
        this.msTexture = new RawTexture(half, table.size, table.size, Constants.TEXTUREFORMAT_RGBA, this.scene, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT);
        this.msTexture.wrapU = Texture.CLAMP_ADDRESSMODE;
        this.msTexture.wrapV = Texture.CLAMP_ADDRESSMODE;
      } else this.msTexture.update(half);
      this.msTable = table;
    }
    return this.msTexture!;
  }

  /**
   * Volumetric clouds (ADR 0689): the resolved march to composite and the rows of the view-projection it was drawn
   * with (null: the placeholder; `cloudVol` in the last `update` says whether they draw), and the noise the bake marches.
   */
  clouds(texture: BaseTexture | null, rows: Float32Array | null, noise: { base: BaseTexture; detail: BaseTexture } | null): void {
    this.material.setTexture("cloudTex", texture ?? this.placeholder);
    this.cloudNoise = noise;
    if (!rows) return;
    for (let r = 0; r < (rows.length >= 20 ? 5 : 4); r++) { // the fifth is the part of the texture the march covers (ADR 0821 gap 38)
      const i = this.cloudRows[r]!;
      this.vectors[i]!.set(rows[r * 4]!, rows[r * 4 + 1]!, rows[r * 4 + 2]!, rows[r * 4 + 3]!);
      this.packed.set(rows.subarray(r * 4, r * 4 + 4), i * 4);
    }
  }

  /** The packed uniforms of the last `update`, for the bake. */
  get uniforms(): Float32Array {
    return this.packed;
  }

  /** Bind the sky's textures (as the last `update` chose them) on a bake effect. */
  bindTextures(set: (name: string, texture: BaseTexture) => void): void {
    set("moonTex", this.moonTex ?? this.placeholder);
    set("milkyTex", this.milkyTex ?? this.placeholder);
    set("cloudTex", this.placeholder);
    set("msLut", this.msBound ?? this.placeholder);
    set("cloudBase", this.cloudNoise?.base ?? this.placeholder);
    set("cloudDetail", this.cloudNoise?.detail ?? this.placeholder);
  }

  /** Centre and size the box for the camera about to draw: its corners stay inside the far plane. */
  fit(camera: TargetCamera): void {
    if (!this.mesh.isEnabled()) return;
    const far = camera.maxZ > 0 ? camera.maxZ : 10000;
    camera.getViewMatrix();
    this.mesh.position.copyFrom(camera.globalPosition);
    this.mesh.scaling.setAll(Math.max(1, far) * 1.1);
    this.mesh.computeWorldMatrix(true);
  }

  dispose(): void {
    this.mesh.dispose();
    this.material.dispose();
    this.placeholder.dispose();
    this.msTexture?.dispose();
    for (const t of this.textures.values()) t?.dispose();
    this.textures.clear();
  }
}

interface PendingBake {
  texture: BaseTexture;
  frames: number;
  /** Prefiltering has finished (or was skipped). */
  filtered: boolean;
}

/** Renders a sky's six faces into a new cube texture, then prefilters it. One per scene. */
class SkyBaker {
  private renderer: EffectRenderer | null = null;
  private wrapper: EffectWrapper | null = null;
  private filtering: HDRFiltering | null = null;

  constructor(private readonly scene: Scene) {}

  /** True once the bake shader has compiled (it compiles on first use). */
  ready(): boolean {
    this.ensure();
    return !!this.wrapper?.effect.isReady();
  }

  private ensure(): void {
    if (this.wrapper) return;
    const engine = this.scene.getEngine();
    this.renderer = new EffectRenderer(engine);
    this.wrapper = new EffectWrapper({
      engine,
      name: SKY_BAKE_SHADER,
      vertexShader: SKY_BAKE_SHADER,
      fragmentShader: SKY_BAKE_SHADER,
      useShaderStore: true,
      attributeNames: ["position"],
      uniformNames: [...SKY_BAKE_UNIFORMS, "up", "right", "front"],
      samplerNames: [...SKY_BAKE_SAMPLERS],
      defines: `#define ${SKY_BAKE_DEFINE}`,
      shaderLanguage: language(engine),
    });
  }

  /**
   * Draw the six faces with `uniforms` (packed with `baking` on) into a new `size`² cube and start
   * prefiltering it. Returns the bake (its texture swaps to the prefiltered one when `filtered`).
   */
  bake(size: number, uniforms: Float32Array, clouds: Float32Array | null, bindTextures: (set: (name: string, t: BaseTexture) => void) => void): PendingBake | null {
    if (!this.ready()) return null;
    const engine = this.scene.getEngine();
    const caps = engine.getCaps();
    const type = caps.textureHalfFloatRender ? Constants.TEXTURETYPE_HALF_FLOAT : caps.textureFloatRender ? Constants.TEXTURETYPE_FLOAT : Constants.TEXTURETYPE_UNSIGNED_BYTE;
    const rt: RenderTargetWrapper = engine.createRenderTargetCubeTexture(size, {
      type,
      format: Constants.TEXTUREFORMAT_RGBA,
      generateMipMaps: true,
      generateDepthBuffer: false,
      generateStencilBuffer: false,
      samplingMode: Constants.TEXTURE_TRILINEAR_SAMPLINGMODE,
      label: "myco.skyBake",
    });
    const effect = this.wrapper!.effect;
    const renderer = this.renderer!;
    renderer.saveStates();
    renderer.setViewport();
    for (let face = 0; face < 6; face++) {
      engine.bindFramebuffer(rt, face, undefined, undefined, true);
      renderer.applyEffectWrapper(this.wrapper!);
      for (let i = 0; i < SKY_UNIFORMS.length; i++) effect.setFloat4(SKY_UNIFORMS[i], uniforms[i * 4], uniforms[i * 4 + 1], uniforms[i * 4 + 2], uniforms[i * 4 + 3]);
      for (let i = 0; i < CLOUD_UNIFORMS.length; i++) effect.setFloat4(CLOUD_UNIFORMS[i], clouds?.[i * 4] ?? 0, clouds?.[i * 4 + 1] ?? 0, clouds?.[i * 4 + 2] ?? 0, clouds?.[i * 4 + 3] ?? 0);
      bindTextures((name, t) => effect.setTexture(name, t));
      effect.setVector3("up", FACES[face][0]);
      effect.setVector3("right", FACES[face][1]);
      effect.setVector3("front", FACES[face][2]);
      renderer.draw();
    }
    renderer.restoreStates();
    engine.unBindFramebuffer(rt);
    // Unbind only: a bake can run between frames (a preview's), where WebGPU would open a pass on the canvas whose
    // texture has expired by the next submit, and the whole submit, the bake's draws included, would be refused.
    engine.restoreDefaultFramebuffer(true);

    const texture = new BaseTexture(this.scene, rt.texture);
    texture.name = "myco.skyBake";
    texture.coordinatesMode = Texture.CUBIC_MODE;
    texture.gammaSpace = false;
    unclampedDiffuse(texture); // no sun disc in a bake: its ambient light needs no clamp (ADR 0704)
    const pending: PendingBake = { texture, frames: 0, filtered: false };
    const features = (engine as unknown as { _features: { allowTexturePrefiltering: boolean } })._features;
    if (!features.allowTexturePrefiltering) {
      pending.filtered = true;
      return pending;
    }
    this.filtering ??= new HDRFiltering(engine, { quality: PREFILTER_QUALITY });
    this.filtering
      .prefilter(texture)
      .catch((err: unknown) => console.warn("[myco] couldn't prefilter the sky bake; reflections use its mipmaps:", err))
      .finally(() => {
        pending.filtered = true;
        rt.dispose(true); // the framebuffers; its texture now belongs to `texture`
      });
    return pending;
  }

  dispose(): void {
    this.wrapper?.dispose();
    this.renderer?.dispose();
    this.wrapper = null;
    this.renderer = null;
  }
}

/** The sky's diagnostics (ADR 0112, 0154): drawn, bakes made, whether a bake lights the scene, its time of day, the last bake's CPU time. */
export interface SkyState {
  active: boolean;
  drawn: boolean;
  bakes: number;
  baked: boolean;
  time: number;
  lastBakeMs: number;
  /** Volumetric clouds were marched this frame (ADR 0689). */
  volumetricClouds: boolean;
  /** The sunlight volumetric clouds let through at the camera, 0–1 (1 without them). */
  cloudShadow: number;
}

/**
 * @internal The World's procedural sky on the Babylon backend (ADR 0112), and the Sky plugin's render feature itself
 * (ADR 0135, 0140, as `BabylonSprites` is): it syncs in the `lighting` phase and contributes its sun and bake to the
 * lighting rig, which resolves after the phase (ADR 0252).
 */
export class BabylonSky implements BabylonFeature {
  private drawable: SkyDrawable | null = null;
  private baker: SkyBaker | null = null;
  private readonly scheduler = new SkyBakeScheduler();
  private settings: SkySettings | null = null;
  private time = 0;
  private wantBake = false;
  private rebakes = 0;
  private pending: PendingBake | null = null;
  private current: BaseTexture | null = null;
  private readonly retiring: { texture: BaseTexture; frames: number }[] = [];
  private path = "";
  /** Bakes made (the sky diagnostics, which the editor's stats show). */
  private bakes = 0;
  /** Milliseconds the last bake's draw calls took on the CPU (GPU time is not measured). */
  private lastBakeMs = 0;
  /** Volumetric clouds (ADR 0689), made when a sky first has a volumetric layer on a tier that marches them. */
  private clouds: BabylonClouds | null = null;
  /** This frame's cloud input when volumetric clouds march, else null. */
  private cloudInput: CloudInput | null = null;
  /** This frame's cloud input when the tier doesn't march the volumetric layers: only their shadow on the sun is drawn. */
  private cloudShadowInput: CloudInput | null = null;
  private cloudsMarched = false;
  /** The main view's camera (the clouds march for it), else the last camera the box was fitted to. */
  private viewCamera: TargetCamera | null = null;
  private fitted: TargetCamera | null = null;

  /**
   * `liveSky` finds the World's live sky control (the Sky plugin's `Sky` component, ADR 0135), or null
   * to draw the asset as saved.
   */
  constructor(
    private readonly scene: Scene,
    /** The lighting rig it contributes its sun and bake to each frame (ADR 0252). */
    private readonly lighting: LightingContributions,
    private readonly liveSky: (world: World) => LiveSky | null = () => null,
  ) {}

  /** Whether the World has a sky this frame. */
  get active(): boolean {
    return !!this.path;
  }

  /**
   * Step 8, in the `lighting` phase: read the World's sky (its Environment's asset and the Sky
   * component's time and changes), update the drawn sky, and decide on a bake. It contributes its sun
   * (when it drives the main light) and its current bake to the lighting rig, which resolves them after
   * the phase (ADR 0252); without a sky it contributes nothing, and the rig's Lights stay as authored.
   */
  sync(world: World, ctx?: FeatureSyncContext): void {
    this.viewCamera = ctx?.viewCamera ?? null;
    this.path = worldSkyPath(world);
    this.ageTextures();
    if (!this.path) {
      this.cloudInput = null;
      this.cloudShadowInput = null;
      this.drawable?.mesh.setEnabled(false);
      if (this.current || this.pending) this.dropBakes();
      return;
    }
    const env = worldEnvironment(world)!;
    const sky = this.liveSky(world);
    // A Light flagged sun places the sun, unless the sky runs its own clock (ADR 0539).
    const settings = skyPlacedBySun(world, sky ? sky.settings : readSkyAsset(this.path), sky?._timed ?? false);
    const time = sky ? sky.currentTime : settings.sun.timeOfDay;
    this.settings = settings;
    this.time = time;
    const fog = world._componentsOfType(Fog).find((f) => f.isActiveAndEnabled) ?? null;
    // ADR 0701: a lit Fog hands the sky its colour already lit (nits), so the horizon meets the fogged geometry there.
    const lit = fog?.colorMode === "lit";
    const light = lit ? (fogLight(this.scene, this.fogLightScratch), this.fogLightScratch) : null;
    // ADR 0809: the bake's fog is lit without the clouds' shadow at the camera, as the lightmap bake lights it, so
    // clouds drifting over the camera don't rebake the scene's lighting.
    const bakeLight = lit ? (fogLight(this.scene, this.bakeFogLightScratch, false), this.bakeFogLightScratch) : null;
    // ADR 0729: the drawn sky's height fog is seen from the active camera; ADR 0809: the bake's from the Environment's
    // node, where Unreal's sky light captures, so the lighting doesn't hang on where a camera stood when it baked.
    // ADR 0814: the drawn sky's height fog thins with the geometry's for a camera in an IndoorFog; the bake's doesn't
    // (the fog outside is still there), so walking through a door doesn't bake the scene's lighting again.
    const indoors = indoorFogShareFor(world, this.scene, fog, this.viewCamera ?? (this.scene.activeCamera as TargetCamera | null));
    const fogFrame = skyFog(fog, light, this.scene.activeCamera?.globalPosition.y ?? null, indoors);
    const bakeFog = skyFog(fog, bakeLight, environmentHeight(world, env));

    this.drawable ??= new SkyDrawable(this.scene);
    this.drawable.mesh.setEnabled(env.skybox);
    const level = Graphics.tier.shaderLevel;
    const cloudQuality = Graphics.tier.volumetricClouds;
    const seconds = world.time.realtimeSinceStartup;
    const skyAmbient = this.skyAmbient(settings);
    this.cloudInput = env.skybox && volumetricLayers(settings, cloudQuality).length ? { settings, time, seconds, rotation: env.rotation, quality: cloudQuality, skyAmbient } : null;
    // The tier draws the volumetric layers flat: their shadow at the camera still dims the sun, as marched.
    this.cloudShadowInput = !this.cloudInput && env.skybox && cloudQuality === "off" && volumetricLayers(settings, "low").length ? { settings, time, seconds, rotation: env.rotation, quality: "low", skyAmbient } : null;
    if (!this.cloudInput && !this.cloudShadowInput && this.cloudsMarched) {
      this.clouds?.reset();
      this.cloudsMarched = false;
    }
    const drawn = this.cloudInput && this.clouds?.drawn ? { rows: this.clouds.rows } : null;
    this.drawnFrame = { settings, time, seconds, rotation: env.rotation, intensity: Math.max(0, env.skyboxIntensity), fog: fogFrame, baking: false, level, cloudQuality, clouds: drawn, skyAmbient };
    this.drawable.update(this.drawnFrame);

    if (settings.lighting.driveSunLight) {
      // ADR 0723: marched clouds shadow the sun per surface through their shadow map, as Unreal's cloud shadow on
      // surfaces; the light itself is left undimmed and the shadow at the camera goes with the map (for fog). Until the
      // map is first read back, the sun is dimmed by the shadow at the camera, as before (ADR 0689).
      const marched = !!(this.cloudInput || this.cloudShadowInput);
      const shadow = marched ? this.clouds?.sunShadow : undefined;
      const map = marched ? this.clouds?.shadowMap : undefined;
      const sun = skyLight(skyInWorld(world, settings), time, map ? 1 : shadow);
      this.lighting.contribute({ sun: map && shadow !== undefined ? { ...sun, cloudShadow: { ...map, atCamera: shadow } } : sun });
    }

    if (!settings.lighting.bake) {
      if (this.current || this.pending) this.dropBakes();
      return;
    }
    const requests = sky?._rebakes ?? 0;
    const size = Math.min(settings.lighting.bakeSize, SKY_QUALITY[level].maxBakeSize);
    if (requests !== this.rebakes || size !== this.bakeSize) {
      this.rebakes = requests;
      this.bakeSize = size; // a new tier caps the bake differently: rebake at the new size
      this.scheduler.invalidate();
    }
    this.envRotation = env.rotation;
    if (skyFogChanged(bakeFog, this.bakedFog)) this.scheduler.request(); // a new Fog, or its light settling (ADR 0809)
    this.fogFrame = bakeFog;
    if (this.scheduler.update(performance.now() / 1000, settings, time)) this.wantBake = true;
    this.promote();
    this.lighting.contribute({ skyEnvironment: this.current });
  }

  private readonly ambientScratch = [0, 0, 0];

  /**
   * ADR 0725: the radiance of the sky's upper hemisphere, from the last bake's irradiance polynomial (what lights a
   * level surface facing up, over π), in the sky's units: what lights the clouds, as Unreal lights them from its sky
   * light. Null for an artistic sky, or until the bake's polynomial is ready.
   */
  private skyAmbient(settings: SkySettings): readonly number[] | null {
    if (!settings.physicalUnits) return null;
    const sp = this.current?.sphericalPolynomial;
    if (!sp) return null;
    const k = 1 / (skyUnitScale(settings) * 2 ** settings.exposure);
    const a = this.ambientScratch;
    a[0] = Math.max(0, (sp.y.x + sp.yy.x) * k);
    a[1] = Math.max(0, (sp.y.y + sp.yy.y) * k);
    a[2] = Math.max(0, (sp.y.z + sp.yy.z) * k);
    return a;
  }

  private envRotation = 0;
  /** The bake's face size: the asset's, capped by the quality tier. */
  private bakeSize = 128;
  /** The sky fog the next bake draws, and the one the last bake drew (ADR 0809). */
  private fogFrame: SkyFrame["fog"] = null;
  private bakedFog: SkyFrame["fog"] = null;
  private readonly fogLightScratch = new Float32Array(3);
  private readonly bakeFogLightScratch = new Float32Array(3);
  /** This frame's drawn sky, put back after a bake packs its own uniforms. */
  private drawnFrame: Omit<SkyFrame, "moonTexture" | "milkyWayTexture"> | null = null;

  /** Render a requested bake, then march volumetric clouds; runs before the frame graph. */
  beforeFrame(): void {
    this.bake();
    this.marchClouds();
  }

  /** ADR 0689: march this frame's volumetric clouds for the main view and hand the result to the drawn sky. */
  private marchClouds(): void {
    const input = this.cloudInput;
    const camera = this.viewCamera ?? this.fitted;
    if (!input && this.cloudShadowInput && camera) {
      this.clouds ??= new BabylonClouds(this.scene);
      if (this.clouds.renderShadow(camera, this.cloudShadowInput)) this.cloudsMarched = true;
      return;
    }
    if (!input || !camera || !this.drawable) return;
    this.clouds ??= new BabylonClouds(this.scene);
    const was = this.clouds.drawn;
    if (!this.clouds.render(camera, input)) return;
    this.cloudsMarched = true;
    this.drawable.clouds(this.clouds.texture, this.clouds.rows, this.clouds.noise);
    // The first march: this frame's sky was packed without clouds; pack it again with them.
    if (!was && this.drawnFrame) {
      this.drawnFrame = { ...this.drawnFrame, clouds: { rows: this.clouds.rows } };
      this.drawable.update(this.drawnFrame);
    }
  }

  private bake(): void {
    if (!this.wantBake || this.pending || !this.settings || !this.drawable) return;
    this.baker ??= new SkyBaker(this.scene);
    const start = performance.now();
    const quality = Graphics.tier.volumetricClouds;
    const noise = this.cloudInput ? (this.clouds?.noise ?? null) : null;
    this.drawable.update({ settings: this.settings, time: this.time, seconds: 0, rotation: this.envRotation, intensity: 1, fog: this.fogFrame, baking: true, cloudQuality: quality, clouds: noise ? { rows: null } : null });
    const uniforms = this.drawable.uniforms.slice();
    // Put the drawn sky's uniforms back (the bake's differ: no discs, mirrored Z).
    if (this.drawnFrame) this.drawable.update(this.drawnFrame);
    const clouds = noise && this.cloudInput ? this.clouds!.bakeUniforms(this.cloudInput) : null;
    const pending = this.baker.bake(this.bakeSize, uniforms, clouds, (set) => this.drawable!.bindTextures(set));
    if (!pending) return; // the bake shader is still compiling
    this.lastBakeMs = performance.now() - start;
    this.bakedFog = this.fogFrame;
    this.pending = pending;
    this.wantBake = false;
    this.bakes++;
  }

  /** Make a finished bake the lighting once its diffuse light (spherical harmonics) is ready. */
  private promote(): void {
    const p = this.pending;
    if (!p || !p.filtered) return;
    p.frames++;
    if (!p.texture.sphericalPolynomial && p.frames < POLYNOMIAL_TIMEOUT) return;
    if (this.current) this.retiring.push({ texture: this.current, frames: RETIRE_FRAMES });
    this.current = p.texture;
    this.pending = null;
  }

  private ageTextures(): void {
    for (let i = this.retiring.length - 1; i >= 0; i--) {
      if (--this.retiring[i].frames > 0) continue;
      this.retiring[i].texture.dispose();
      this.retiring.splice(i, 1);
    }
  }

  private dropBakes(): void {
    if (this.current) this.retiring.push({ texture: this.current, frames: RETIRE_FRAMES });
    if (this.pending) {
      const p = this.pending;
      // Dispose once its prefiltering has finished with it.
      if (p.filtered) this.retiring.push({ texture: p.texture, frames: RETIRE_FRAMES });
      else this.retiring.push({ texture: p.texture, frames: POLYNOMIAL_TIMEOUT });
    }
    this.current = null;
    this.pending = null;
    this.scheduler.invalidate();
  }

  /** Centre the sky on the view about to draw: its camera, resolved from the view's id (ADR 0827 A2). */
  fit(view: ViewInfo): void {
    const camera = cameraOfView(view);
    if (!camera) return;
    this.fitted = camera;
    if (this.path) this.drawable?.fit(camera);
  }

  /**
   * ADR 0189: the sky is drawn as it will stay: its textures have loaded and, when it lights the scene,
   * its first bake does. True without a sky.
   */
  settled(): boolean {
    if (!this.path) return true;
    if (this.drawable?.loading()) return false;
    return !this.settings?.lighting.bake || !!this.current;
  }

  /** `RenderDiagnostics.features.sky` (ADR 0154). */
  diagnostics(): SkyState {
    const clouds = !!this.cloudInput && !!this.clouds?.drawn;
    return { active: this.active, drawn: !!this.drawable?.mesh.isEnabled(), bakes: this.bakes, baked: !!this.current, time: this.time, lastBakeMs: this.lastBakeMs, volumetricClouds: clouds, cloudShadow: clouds || this.cloudShadowInput ? (this.clouds?.sunShadow ?? 1) : 1 };
  }

  dispose(): void {
    this.drawable?.dispose();
    this.baker?.dispose();
    this.clouds?.dispose();
    this.current?.dispose();
    this.pending?.texture.dispose();
    for (const r of this.retiring) r.texture.dispose();
    this.retiring.length = 0;
  }
}
