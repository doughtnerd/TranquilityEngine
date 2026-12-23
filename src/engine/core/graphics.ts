/**
 * Graphics quality tiers (ADR 0050): named sets of rendering settings in `project.json`'s
 * `graphics` section, one of which is active at a time (the player's saved choice, else the
 * project's default). The render backend applies the active tier; `Graphics` switches it.
 *
 * ```jsonc
 * "graphics": {
 *   "defaultTier": "High",
 *   "autoDetect": false,
 *   "targetFrameRate": 60,
 *   "tiers": [
 *     { "name": "Low", "renderScale": 0.75, "antialias": "off", "shadows": "low", "shadowCascades": 1, "shadowDistance": 30, "anisotropy": 1, "shaderLevel": "low", "postProcessing": false, "bloom": false, "ambientOcclusion": "off", "depthOfField": false, "reflectionProbes": "off", "particles": "low", "lights2D": "low" },
 *     { "name": "High", "renderScale": 1, "antialias": "msaa", "shadows": "high", "shadowCascades": 3, "shadowDistance": 120, "anisotropy": 8, "shaderLevel": "high", "postProcessing": true, "bloom": true, "ambientOcclusion": "medium", "depthOfField": true, "reflectionProbes": "medium", "particles": "high", "lights2D": "high", "volumetricFog": "medium" }
 *   ]
 * }
 * ```
 */

/** Shadow map quality: off, or a shadow map size (low 512 … ultra 4096 pixels square). */
export type ShadowQuality = "off" | "low" | "medium" | "high" | "ultra";
export const SHADOW_QUALITIES: readonly ShadowQuality[] = ["off", "low", "medium", "high", "ultra"];
/** Shadow map size in pixels for each quality (0: no shadows). */
export const SHADOW_MAP_SIZE: Record<ShadowQuality, number> = { off: 0, low: 512, medium: 1024, high: 2048, ultra: 4096 };

/** Edge smoothing: none, multisampling (MSAA), a post-process filter (SMAA, FXAA), or temporal anti-aliasing (TAA, ADR 0685). */
export type AntialiasMode = "off" | "msaa" | "smaa" | "fxaa" | "taa";
export const ANTIALIAS_MODES: readonly AntialiasMode[] = ["off", "msaa", "smaa", "fxaa", "taa"];

/**
 * Temporal upscaling (ADR 0780 §1.2): a `taa` tier's cameras render at an internal resolution that the upscaler (FSR 2.2's
 * algorithm) reconstructs to the output. `nativeAA` renders every pixel (anti-aliasing only); the others draw 1/1.5,
 * 1/1.7, 1/2 and 1/3 of each axis (FSR 2's ratios). The ratios, jitter and mip bias are `render/upscaling.ts`.
 */
export type UpscaleMode = "nativeAA" | "quality" | "balanced" | "performance" | "ultraPerformance";
export const UPSCALE_MODES: readonly UpscaleMode[] = ["nativeAA", "quality", "balanced", "performance", "ultraPerformance"];

/** A screen-space effect's quality (ADR 0687: SSR, SSGI): off, or the steps, rays and resolution it runs at. */
export type ScreenEffectQuality = "off" | "low" | "medium" | "high";
export const SCREEN_EFFECT_QUALITIES: readonly ScreenEffectQuality[] = ["off", "low", "medium", "high"];

/** Volumetric cloud quality (ADR 0689): off draws volumetric cloud layers flat; low/medium/high march 48/64/96 steps. */
export type VolumetricCloudQuality = "off" | "low" | "medium" | "high";
export const VOLUMETRIC_CLOUD_QUALITIES: readonly VolumetricCloudQuality[] = ["off", "low", "medium", "high"];
/** Ray-march steps per volumetric cloud quality (ADR 0689); 0: drawn flat. */
export const VOLUMETRIC_CLOUD_STEPS: Record<VolumetricCloudQuality, number> = { off: 0, low: 48, medium: 64, high: 96 };

/**
 * Skin's subsurface scattering (ADR 0691 §2): off draws skin with the pre-integrated lookup and no pass; low, medium and
 * high run the screen-space `subsurface` pass with 11, 21 or 32 disk samples per pixel (`SUBSURFACE_SAMPLES` in
 * `render/subsurface.ts`).
 */
export type SubsurfaceQuality = "off" | "low" | "medium" | "high";
export const SUBSURFACE_QUALITIES: readonly SubsurfaceQuality[] = ["off", "low", "medium", "high"];

/**
 * Hair quality (ADR 0691 §3): low draws hair cards with the alpha test alone (every layer shades its pixels); high adds
 * hair's depth prepass, so dense cards shade each pixel once. Hashed alpha is a separate matter: it follows the
 * antialiasing mode (TAA), not this setting.
 */
export type HairQuality = "low" | "high";
export const HAIR_QUALITIES: readonly HairQuality[] = ["low", "high"];

/** Terrain detail (ADR 0689): the screen-space error, in pixels, a terrain patch may show before it splits. */
export type TerrainDetail = "low" | "medium" | "high";
export const TERRAIN_DETAILS: readonly TerrainDetail[] = ["low", "medium", "high"];
export const TERRAIN_PIXEL_ERROR: Record<TerrainDetail, number> = { low: 8, medium: 4, high: 2 };

/** Ambient occlusion quality: off, or the sample count and resolution it runs at (ADR 0051). */
export type AOQuality = "off" | "low" | "medium" | "high" | "ultra";
export const AO_QUALITIES: readonly AOQuality[] = ["off", "low", "medium", "high", "ultra"];

/** The level shader graphs' Quality Branch nodes take (ADR 0050). */
export type ShaderLevel = "low" | "medium" | "high";
export const SHADER_LEVELS: readonly ShaderLevel[] = ["low", "medium", "high"];

/**
 * Reflection probe capture resolution (ADR 0054): off (probes ignored, the global environment
 * only), or low/medium/high for 128/256/512 pixels per cube face.
 */
export type ProbeQualityName = "off" | "low" | "medium" | "high";
export const PROBE_QUALITIES: readonly ProbeQualityName[] = ["off", "low", "medium", "high"];

/**
 * Particle budget (ADR 0057): low/medium/high multiply every ParticleSystem's emission rates and
 * bursts by `PARTICLE_SCALE`. Each emitter's particle limit stays as authored (ADR 0251, 0611).
 */
export type ParticleQuality = "low" | "medium" | "high";
export const PARTICLE_QUALITIES: readonly ParticleQuality[] = ["low", "medium", "high"];
/** The factor emission rates and bursts are multiplied by for each particle quality. */
export const PARTICLE_SCALE: Record<ParticleQuality, number> = { low: 0.25, medium: 0.5, high: 1 };

/** 2D lighting quality (ADR 0399, 0413): what `LIGHTS_2D_QUALITY` sets for each. */
export type Lights2DQuality = "low" | "medium" | "high";
export const LIGHTS_2D_QUALITIES: readonly Lights2DQuality[] = ["low", "medium", "high"];
/** What each 2D lighting quality allows (ADR 0399's table). */
export interface Lights2DLimits {
  /** Light textures' size as a share of the camera's render size. */
  readonly textureScale: number;
  /** Shadowed 2D lights per camera; further ones draw unshadowed (ADR 0413). */
  readonly shadowedLights: number;
  /** Soft shadow edges (ADR 0413). */
  readonly softShadows: boolean;
  /** Normal maps (the directional light textures). */
  readonly normalMaps: boolean;
  /** Layer batches per camera before the highest merge with the one below. */
  readonly layerBatches: number;
  /**
   * Point lights per layer batch whose normal maps light accurately (ADR 0415: per light N·L in the lit material);
   * further accurate lights, and every one where this is 0, light as `"fast"`.
   */
  readonly accurateLights: number;
}
export const LIGHTS_2D_QUALITY: Record<Lights2DQuality, Lights2DLimits> = {
  low: { textureScale: 0.25, shadowedLights: 4, softShadows: false, normalMaps: false, layerBatches: 2, accurateLights: 0 },
  medium: { textureScale: 0.5, shadowedLights: 8, softShadows: true, normalMaps: true, layerBatches: 4, accurateLights: 0 },
  high: { textureScale: 0.5, shadowedLights: 16, softShadows: true, normalMaps: true, layerBatches: 8, accurateLights: 8 },
};

/**
 * Water interaction quality (ADR 0663 §4): how large and fine the wake field around the camera is, how many moving
 * bodies press into it, whether contact foam reads the scene depth, how many wall impact points are checked, and how
 * many wakes beyond the field are drawn as trails (ADR 0459).
 */
export type WaterQuality = "low" | "medium" | "high";
export const WATER_QUALITIES: readonly WaterQuality[] = ["low", "medium", "high"];
/** What each water quality allows (ADR 0663's table). */
export interface WaterQualityLimits {
  /** The wake field's cells per side. */
  fieldResolution: number;
  /** The wake field's side, in metres. */
  fieldSize: number;
  /** Disturbance footprints stamped into the field a frame (the nearest to the camera's focus). */
  disturbers: number;
  /** Foam where the scene depth meets the water (things not in the shore map). */
  contactFoam: boolean;
  /** Wall impact points checked for spray a frame (round-robin). */
  wallImpactPoints: number;
  /** Most wakes drawn as trails beyond the field (ADR 0459's far LOD; 0: none), the nearest to the camera's focus. */
  farWakes: number;
}
export const WATER_QUALITY: Record<WaterQuality, WaterQualityLimits> = {
  low: { fieldResolution: 128, fieldSize: 64, disturbers: 8, contactFoam: false, wallImpactPoints: 16, farWakes: 8 },
  medium: { fieldResolution: 192, fieldSize: 80, disturbers: 16, contactFoam: true, wallImpactPoints: 32, farWakes: 12 },
  high: { fieldResolution: 256, fieldSize: 96, disturbers: 32, contactFoam: true, wallImpactPoints: 64, farWakes: 16 },
};

/**
 * Volumetric fog quality (ADR 0675): off (fog is analytic, ADRs 0071, 0110, 0672), or how finely a camera's froxel grid
 * cuts its view (`VOLUMETRIC_FOG_FROXELS`). A Fog component turns volumetric fog on with `volumetric`.
 */
export type VolumetricFogQuality = "off" | "low" | "medium" | "high";
export const VOLUMETRIC_FOG_QUALITIES: readonly VolumetricFogQuality[] = ["off", "low", "medium", "high"];
/**
 * Each volumetric fog quality's froxels (ADR 0771, as Unreal's `r.VolumetricFog.GridPixelSize` and `GridSizeZ`): a froxel
 * column is `pixels` × `pixels` of the camera's render size, and the view's depth is cut into `slices`; null: off.
 */
export const VOLUMETRIC_FOG_FROXELS: Record<VolumetricFogQuality, { readonly pixels: number; readonly slices: number } | null> = {
  off: null,
  low: { pixels: 16, slices: 64 },
  medium: { pixels: 12, slices: 96 },
  high: { pixels: 8, slices: 128 },
};

/** One quality tier. */
export interface QualityTier {
  /** Shown in menus and used to pick the tier (`Graphics.quality = "High"`). Unique. */
  name: string;
  /** Rendering resolution as a share of the screen's (0.25–2); the screen's pixel ratio is capped at 2 first. */
  renderScale: number;
  antialias: AntialiasMode;
  shadows: ShadowQuality;
  /**
   * Cascaded shadow maps (ADR 0053), 1 to 4 (a whole number). Above 1, the first directional
   * light with shadows is drawn with cascaded shadow maps following the main camera; 1 is off.
   */
  shadowCascades: number;
  /**
   * How many directional lights with shadows get cascaded shadow maps when `shadowCascades` is
   * above 1 (a whole number, 1 to 4); further ones get a plain shadow map.
   */
  cascadedLights: number;
  /**
   * How far the sun's shadows reach from the camera, in metres (10–1000): the cascades' reach, or with one cascade the
   * plain map's (ADR 0719, at most the Light's `shadowArea` wide).
   */
  shadowDistance: number;
  /** Texture filtering at grazing angles: 1 (off) to 16, capped at what the GPU supports. */
  anisotropy: number;
  shaderLevel: ShaderLevel;
  /**
   * Whether post-processing runs at all (ADR 0051). An effect runs only when a camera's
   * PostProcessing component asks for it and the tier allows it; `false` turns every effect off.
   */
  postProcessing: boolean;
  /** Whether bloom may run (needs `postProcessing`; a camera's PostProcessing component must ask for it). */
  bloom: boolean;
  /** The ambient occlusion quality allowed (needs `postProcessing`; "off" disallows it). */
  ambientOcclusion: AOQuality;
  /** Whether depth of field may run (needs `postProcessing`; a camera's PostProcessing component must ask for it). */
  depthOfField: boolean;
  /** Reflection probe capture resolution (ADR 0054): "off" ignores probes; low/medium/high capture 128/256/512 px per face. */
  reflectionProbes: ProbeQualityName;
  /** Particle budget (ADR 0057): scales every ParticleSystem's emission rates and bursts by `PARTICLE_SCALE` (not its particle limit). */
  particles: ParticleQuality;
  /** 2D lighting quality (ADR 0399): light texture scale, shadowed lights, soft shadows, normal maps, layer batches (`LIGHTS_2D_QUALITY`). */
  lights2D: Lights2DQuality;
  /** Water interaction quality (ADR 0663 §4): the wake field's size, disturbers, contact foam and wall impact points (`WATER_QUALITY`). */
  water: WaterQuality;
  /**
   * Multiplies every `LODGroup`'s screen-relative height before its level is chosen (ADR 0542 §5; 0.1–5): above 1 keeps
   * detail longer, below 1 drops it sooner.
   */
  lodBias: number;
  /** The most detailed LOD level this tier draws (ADR 0542 §5; a whole number, 0–7): 1 never draws LOD0. */
  lodFirstLevel: number;
  /**
   * Volumetric fog (ADR 0675): off, or how fine the froxel grid a Fog with `volumetric` lights its fog in is
   * (`VOLUMETRIC_FOG_FROXELS`, ADR 0771: low 16 px froxels and 64 slices, medium 12 px and 96, high 8 px and 128).
   */
  volumetricFog: VolumetricFogQuality;
  /** Whether `LODGroup`s with `fade: "crossfade"` crossfade between levels (ADR 0542 §4); off, they switch at once. */
  lodCrossfade: boolean;
  /** The occlusion culling depth buffer (ADR 0543 §5): off, low (256×128) or high (320×180). */
  occlusionBuffer: OcclusionBufferQuality;
  /** Occluder triangles rasterised per view (ADR 0543 §5; a whole number, 0–200000). */
  occluderBudget: number;
  /** How many views per frame run occlusion culling (ADR 0543 §4; a whole number, 0–8): 1 is the main camera. */
  occlusionViews: number;
  /**
   * Whether particle outputs set to half resolution draw at half resolution (ADR 0673); off, they draw at full
   * resolution like the rest.
   */
  halfResParticles: boolean;
  /** Whether cameras' PostProcessing motion blur may run (ADR 0685; needs `postProcessing`). */
  motionBlur: boolean;
  /** Screen-space reflections (ADR 0687; needs `postProcessing`): off, or low (half-res, 32 steps), medium (half-res, 64), high (full-res, 128). */
  ssr: ScreenEffectQuality;
  /** Screen-space global illumination (ADR 0687; needs `postProcessing`): off, or low (quarter-res, 1 ray), medium (half-res, 1 ray), high (half-res, 2 rays). */
  ssgi: ScreenEffectQuality;
  /** Whether lights with `shadowQuality: "pcss"` get contact-hardening soft shadows (ADR 0688); off, they use PCF. */
  softShadows: boolean;
  /** Whether lights with `contactShadows` get screen-space contact shadows (ADR 0688). */
  contactShadows: boolean;
  /** The most area lights a camera draws, nearest first (ADR 0688; a whole number, 0–16). */
  areaLights: number;
  /** Volumetric clouds (ADR 0689): off draws volumetric cloud layers flat; low/medium/high march 48/64/96 steps. */
  volumetricClouds: VolumetricCloudQuality;
  /** Terrain detail (ADR 0689): a terrain patch splits past 8 (low), 4 (medium) or 2 (high) pixels of error. */
  terrainDetail: TerrainDetail;
  /**
   * Skin's subsurface scattering (ADR 0691 §2): off uses the pre-integrated lookup (no pass); low/medium/high run the
   * screen-space pass with 11/21/32 samples per pixel.
   */
  subsurface: SubsurfaceQuality;
  /**
   * Parallax occlusion mapping's most ray-march steps (ADR 0691 §1; a whole number, 0–64): 0 draws materials set to
   * `occlusion` with the single-offset parallax instead. Low 0, Medium 8, High 16, Ultra 32.
   */
  parallaxSteps: number;
  /**
   * Hair quality (ADR 0691 §3): low draws hair with the alpha test only; high adds the depth prepass. A tier without it
   * follows its shader level (low: low; medium and high: high). Defaults: Low low, Medium to Ultra high.
   */
  hairQuality: HairQuality;
  /**
   * Terrain details (ADR 0761 §6; 0–1): the share of a detail's grass and plants drawn, thinned with distance. Low 0.25,
   * Medium 0.5, High and Ultra 1.
   */
  detailDensity: number;
  /** Scales every terrain detail's draw distance (ADR 0761 §6; 0.1–4). Low 0.5, Medium 0.75, High 1, Ultra 1.25. */
  detailDistance: number;
  /**
   * Temporal upscaling (ADR 0780 §1.7): the internal resolution a `taa` tier's perspective cameras render at, which the
   * upscaler reconstructs to the output (`nativeAA`: every pixel). Unused unless `antialias` is `"taa"`. Defaults: Low
   * and Medium `nativeAA` (unused), High `quality`, Ultra `nativeAA`; a tier written before it reads `nativeAA`.
   */
  upscaling: UpscaleMode;
  /**
   * Dynamic resolution (ADR 0780 Part 2): the internal resolution moves below the mode's, frame by frame, to hold the
   * target frame rate (GPU time). Only where the tier upscales (`antialias` `"taa"`). Defaults: off, off, on, on; a tier
   * written before it reads off.
   */
  dynamicResolution: boolean;
  /** The lowest internal scale dynamic resolution goes to (ADR 0780 §2.3; 0.33–1, per axis). Default 0.5. */
  dynamicResolutionMin: number;
  /**
   * The frame rate this tier aims for (ADR 0824; 20–240), as each of Unreal's scalability levels has one: while the
   * tier is active it is dynamic resolution's frame-time budget and the bar automatic quality steps down from.
   * Absent: the project's `targetFrameRate`. Defaults: Low, Medium and High 60, Ultra 30; a tier written before it has
   * none.
   */
  targetFrameRate?: number;
  /**
   * The most planar reflection probes a camera renders (ADR 0785 §1.5; a whole number, 0–4): the largest on screen win,
   * the rest fall back to reflection probes. Low 0, Medium 1, High 2, Ultra 4; a tier written before it reads 0.
   */
  planarReflections: number;
  /**
   * A planar probe's view size as a share of the camera's internal size (ADR 0785 §1.5; 0–1, 0 only where
   * `planarReflections` is 0). Low 0.25 (unused), Medium 0.25, High 0.5, Ultra 0.75; a tier written before it reads 0.
   */
  planarResolution: number;
  /**
   * The cookie atlas's side in texels (ADR 0785 §2.2; 0: no atlas, no cookies). Low 1024, Medium and High 2048, Ultra
   * 4096; a tier written before it reads 0.
   */
  cookieAtlas: CookieAtlasSize;
  /**
   * The most forward cookie lights a camera draws with their cookie, nearest first (ADR 0785 §2.4; a whole number,
   * 0–64): past it a light draws without its cookie. Low 4, Medium 8, High 16, Ultra 32; a tier written before it reads 0.
   */
  cookieLights: number;
  /**
   * Whether cameras' PostProcessing screen-space lens flare may run (ADR 0785 §4.3; needs `postProcessing` and bloom).
   * Low and Medium off, High and Ultra on; a tier written before it reads off.
   */
  screenSpaceLensFlare: boolean;
  /**
   * Local lights sampled per pixel with traced shadows (ADR 0783 §9; WebGPU with the upscaler's `taa`): off keeps the
   * clustered loop; low, medium and high sample more (`render/lights/manyLightRules.ts`). Low and Medium off, High
   * medium, Ultra high; a tier written before it reads off.
   */
  manyLights: ScreenEffectQuality;
  /**
   * Virtual shadow maps on WebGPU (ADR 0782): the sun and up to 16 shadowed spot and point lights per camera cast through
   * paged 16k maps in one cached pool, sized by `shadows` (`medium` to `ultra`; `off` and `low` keep cascades).
   * WebGL2 always keeps cascades and plain maps. Low off, Medium to Ultra on; a tier written before it reads off.
   */
  virtualShadows: boolean;
  /**
   * Dynamic global illumination on WebGPU (ADR 0784 §9): off; `low` world probes only (Lumen's Medium); `medium` and
   * `high` a screen-probe gather (1/8 and 1/4 rpp) over the global distance field, whose sizes `render/gi/giRules.ts`
   * gives. On, lightmaps and baked probe volumes aren't read and the SSGI pass leaves the plan. Reads off on WebGL2.
   * Low off, Medium `low`, High `medium`, Ultra `high`; a tier written before it reads off.
   */
  globalIllumination: ScreenEffectQuality;
  /**
   * Reflections traced against the distance field (ADR 0784 §7; needs `globalIllumination`): off keeps SSR; `medium`
   * traces one ray per 2 × 2 pixels, `high` one a pixel, for surfaces up to roughness 0.4. Reads off on WebGL2. Low and
   * Medium off, High `medium`, Ultra `high`; a tier written before it reads off.
   */
  tracedReflections: ScreenEffectQuality;
  /**
   * Cluster meshes' LOD threshold in internal-resolution pixels of error (ADR 0781 §4.4; 0.25–8): a cluster is drawn
   * once its error projects under this ÷ `lodBias`. Low 2, Medium 1.5, High and Ultra 1; a tier written before it reads 1.
   */
  clusterPixelError: number;
  /**
   * The cluster geometry pool's budget in MB (ADR 0781 §6, §9; a whole number, 64–4096): pages past it are evicted, least
   * recently drawn first, and capped by the device's largest buffer. Low and Medium 256, High 512, Ultra 1024; a tier
   * written before it reads 256.
   */
  clusterMemory: number;
  /**
   * World partition's streaming time on the game thread a frame, milliseconds (ADR 0786 §1.5, §1.11; 0.25–16): past it
   * the service starts no new work until the next frame. Low 1, Medium 1.5, High and Ultra 2.
   */
  streamingBudgetMs: number;
  /** Cells loading at once (ADR 0786 §1.5; a whole number, 1–16; Unreal's `MaxLoadingStreamingCells`). Low 2, others 4. */
  maxLoadingCells: number;
  /** Static colliders a streamed cell adds or removes a frame (ADR 0786 §1.5; a whole number, 16–4096). Low 128, others 256. */
  collidersPerFrame: number;
  /**
   * Streamed cells' and their assets' memory in MB (ADR 0786 §1.5, §1.11; a whole number, 128–16384): past it, assets
   * no loaded cell uses are released, oldest first. Low 256, Medium 512, High 1024, Ultra 2048.
   */
  streamingMemory: number;
  /** Frames an HLOD proxy and its cells crossfade over (ADR 0786 §2.1; a whole number, 0–32; 0 switches at once). Low 0, others 8. */
  hlodFadeFrames: number;
  /** Scales crowds' agents per metre of lane (ADR 0786 §4.8; 0–4). Low 0.25, Medium 0.5, High 1, Ultra 1.5. */
  crowdDensity: number;
  /** Scales the crowd tier distances (ADR 0786 §4.4; 0.25–4). Low 0.5, Medium 0.75, High 1, Ultra 1.25. */
  crowdTierDistances: number;
  /** The most crowd agents drawn where the GPU can't cull them (WebGL2 and fallbacks; ADR 0786 §4.5; a whole number, 0–20000). Low 250, Medium 500, High 1000, Ultra 2000. */
  crowdMaxVisible: number;
  /** Pooled entities near agents are promoted to (ADR 0786 §4.4; a whole number, 0–64). Low 4, Medium 8, High 16, Ultra 32. */
  crowdHeroes: number;
  /** Which crowd tiers cast shadows (ADR 0786 §4.6): `near` promoted and near skinned agents, `all` the skinned far ones too. Ultra `all`, others `near`. */
  crowdShadows: CrowdShadows;
}

/** Which crowd agents cast shadows (ADR 0786 §4.6). */
export type CrowdShadows = "near" | "all";
export const CROWD_SHADOWS: readonly CrowdShadows[] = ["near", "all"];

/** The cookie atlas's side in texels (ADR 0785 §2.2); 0 is no atlas. */
export type CookieAtlasSize = 0 | 1024 | 2048 | 4096;
export const COOKIE_ATLAS_SIZES: readonly CookieAtlasSize[] = [0, 1024, 2048, 4096];

/** The occlusion culling depth buffer's size (ADR 0543 §5): off, low (256×128) or high (320×180). */
export type OcclusionBufferQuality = "off" | "low" | "high";
export const OCCLUSION_BUFFER_QUALITIES: readonly OcclusionBufferQuality[] = ["off", "low", "high"];

export interface GraphicsSettings {
  /** From lowest to highest. At least one. */
  tiers: QualityTier[];
  /** The tier used until the player picks one. */
  defaultTier: string;
  /** Pick the tier from the GPU on first run, and step down if the frame rate falls short (ADR 0055). */
  autoDetect: boolean;
  /** The frame rate a tier without a `targetFrameRate` of its own aims for (20–240; ADR 0824): dynamic resolution's budget and automatic detection's bar. */
  targetFrameRate: number;
  /** Per-platform default tiers (ADR 0050): used instead of `defaultTier` on that platform, until the player picks one. Absent when none is set. */
  platformDefaults?: PlatformDefaults;
  /**
   * ADR 0780 §1.2: added to every material texture's mip bias (−2…2; Godot's `texture_mipmap_bias`): below 0 sharper,
   * above 0 softer. Absent reads 0.
   */
  textureMipBias?: number;
}

/** Where the game runs: inside the desktop shell (Tauri), a phone or tablet browser, or any other browser. */
export type Platform = "desktop" | "mobile" | "web";
export const PLATFORMS: readonly Platform[] = ["desktop", "mobile", "web"];
/** A tier name for some platforms. */
export type PlatformDefaults = Partial<Record<Platform, string>>;

/** What `detectPlatform` reads: a `navigator`, and Tauri's `__TAURI_INTERNALS__` marker. */
export interface PlatformEnv {
  navigator?: { userAgent?: string; maxTouchPoints?: number };
  __TAURI_INTERNALS__?: unknown;
}

/** Desktop inside Tauri; mobile for a phone or tablet user agent (iPadOS reports as a Mac with a touch screen); else web. */
export function detectPlatform(env: PlatformEnv = globalThis as PlatformEnv): Platform {
  if ("__TAURI_INTERNALS__" in env) return "desktop";
  const ua = env.navigator?.userAgent ?? "";
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return "mobile";
  if (/Macintosh/.test(ua) && (env.navigator?.maxTouchPoints ?? 0) > 1) return "mobile";
  return "web";
}

/** The tiers a project gets when its `project.json` has no `graphics` section. */
export const defaultGraphics = (): GraphicsSettings => ({
  defaultTier: "High",
  autoDetect: false,
  targetFrameRate: 60,
  tiers: [
    { name: "Low", targetFrameRate: 60, renderScale: 0.75, antialias: "off", shadows: "low", shadowCascades: 1, cascadedLights: 1, shadowDistance: 30, anisotropy: 1, shaderLevel: "low", postProcessing: false, bloom: false, ambientOcclusion: "off", depthOfField: false, reflectionProbes: "off", particles: "low", lights2D: "low", water: "low", volumetricFog: "off", lodBias: 0.6, lodFirstLevel: 1, lodCrossfade: false, occlusionBuffer: "off", occluderBudget: 0, occlusionViews: 1, halfResParticles: true, motionBlur: false, ssr: "off", ssgi: "off", softShadows: false, contactShadows: false, areaLights: 0, volumetricClouds: "off", terrainDetail: "low", subsurface: "off", parallaxSteps: 0, hairQuality: "low", detailDensity: 0.25, detailDistance: 0.5, upscaling: "nativeAA", dynamicResolution: false, dynamicResolutionMin: 0.5, planarReflections: 0, planarResolution: 0.25, cookieAtlas: 1024, cookieLights: 4, screenSpaceLensFlare: false, manyLights: "off", virtualShadows: false, globalIllumination: "off", tracedReflections: "off", clusterPixelError: 2, clusterMemory: 256, streamingBudgetMs: 1, maxLoadingCells: 2, collidersPerFrame: 128, streamingMemory: 256, hlodFadeFrames: 0, crowdDensity: 0.25, crowdTierDistances: 0.5, crowdMaxVisible: 250, crowdHeroes: 4, crowdShadows: "near" },
    { name: "Medium", targetFrameRate: 60, renderScale: 1, antialias: "smaa", shadows: "medium", shadowCascades: 2, cascadedLights: 1, shadowDistance: 50, anisotropy: 4, shaderLevel: "medium", postProcessing: true, bloom: true, ambientOcclusion: "off", depthOfField: false, reflectionProbes: "low", particles: "medium", lights2D: "medium", water: "medium", volumetricFog: "low", lodBias: 0.8, lodFirstLevel: 0, lodCrossfade: true, occlusionBuffer: "low", occluderBudget: 10000, occlusionViews: 1, halfResParticles: true, motionBlur: false, ssr: "low", ssgi: "off", softShadows: false, contactShadows: true, areaLights: 4, volumetricClouds: "low", terrainDetail: "medium", subsurface: "low", parallaxSteps: 8, hairQuality: "high", detailDensity: 0.5, detailDistance: 0.75, upscaling: "nativeAA", dynamicResolution: false, dynamicResolutionMin: 0.5, planarReflections: 1, planarResolution: 0.25, cookieAtlas: 2048, cookieLights: 8, screenSpaceLensFlare: false, manyLights: "off", virtualShadows: true, globalIllumination: "low", tracedReflections: "off", clusterPixelError: 1.5, clusterMemory: 256, streamingBudgetMs: 1.5, maxLoadingCells: 4, collidersPerFrame: 256, streamingMemory: 512, hlodFadeFrames: 8, crowdDensity: 0.5, crowdTierDistances: 0.75, crowdMaxVisible: 500, crowdHeroes: 8, crowdShadows: "near" },
    { name: "High", targetFrameRate: 60, renderScale: 1, antialias: "taa", shadows: "high", shadowCascades: 3, cascadedLights: 2, shadowDistance: 120, anisotropy: 8, shaderLevel: "high", postProcessing: true, bloom: true, ambientOcclusion: "medium", depthOfField: true, reflectionProbes: "medium", particles: "high", lights2D: "high", water: "high", volumetricFog: "medium", lodBias: 1, lodFirstLevel: 0, lodCrossfade: true, occlusionBuffer: "low", occluderBudget: 10000, occlusionViews: 1, halfResParticles: false, motionBlur: true, ssr: "medium", ssgi: "low", softShadows: true, contactShadows: true, areaLights: 8, volumetricClouds: "medium", terrainDetail: "high", subsurface: "medium", parallaxSteps: 16, hairQuality: "high", detailDensity: 1, detailDistance: 1, upscaling: "quality", dynamicResolution: true, dynamicResolutionMin: 0.5, planarReflections: 2, planarResolution: 0.5, cookieAtlas: 2048, cookieLights: 16, screenSpaceLensFlare: true, manyLights: "medium", virtualShadows: true, globalIllumination: "medium", tracedReflections: "medium", clusterPixelError: 1, clusterMemory: 512, streamingBudgetMs: 2, maxLoadingCells: 4, collidersPerFrame: 256, streamingMemory: 1024, hlodFadeFrames: 8, crowdDensity: 1, crowdTierDistances: 1, crowdMaxVisible: 1000, crowdHeroes: 16, crowdShadows: "near" },
    { name: "Ultra", targetFrameRate: 30, renderScale: 1, antialias: "taa", shadows: "ultra", shadowCascades: 4, cascadedLights: 4, shadowDistance: 200, anisotropy: 16, shaderLevel: "high", postProcessing: true, bloom: true, ambientOcclusion: "high", depthOfField: true, reflectionProbes: "high", particles: "high", lights2D: "high", water: "high", volumetricFog: "high", lodBias: 1.5, lodFirstLevel: 0, lodCrossfade: true, occlusionBuffer: "high", occluderBudget: 20000, occlusionViews: 1, halfResParticles: false, motionBlur: true, ssr: "high", ssgi: "medium", softShadows: true, contactShadows: true, areaLights: 16, volumetricClouds: "high", terrainDetail: "high", subsurface: "high", parallaxSteps: 32, hairQuality: "high", detailDensity: 1, detailDistance: 1.25, upscaling: "nativeAA", dynamicResolution: true, dynamicResolutionMin: 0.5, planarReflections: 4, planarResolution: 0.75, cookieAtlas: 4096, cookieLights: 32, screenSpaceLensFlare: true, manyLights: "high", virtualShadows: true, globalIllumination: "high", tracedReflections: "high", clusterPixelError: 1, clusterMemory: 1024, streamingBudgetMs: 2, maxLoadingCells: 4, collidersPerFrame: 256, streamingMemory: 2048, hlodFadeFrames: 8, crowdDensity: 1.5, crowdTierDistances: 1.25, crowdMaxVisible: 2000, crowdHeroes: 32, crowdShadows: "all" },
  ],
});

/** A new tier's values (the High tier's), with the given name. */
export const defaultTier = (name: string): QualityTier => ({ ...defaultGraphics().tiers[2], name });

/** The frame rate `tier` aims for (ADR 0824): its own target, else the project's (60 without settings). */
export const tierFrameRate = (tier: Pick<QualityTier, "targetFrameRate">, settings?: Pick<GraphicsSettings, "targetFrameRate">): number => tier.targetFrameRate ?? settings?.targetFrameRate ?? 60;

/** The LOD and occlusion fields (ADR 0542 §5, 0543 §5), which tiers written before them don't have. */
const VISIBILITY_KEYS = ["lodBias", "lodFirstLevel", "lodCrossfade", "occlusionBuffer", "occluderBudget", "occlusionViews"] as const;

/** The rendering fields of ADRs 0685–0689 and 0691, which tiers written before them don't have: they take the same-named default tier's values (High's for any other name). */
const RENDERING_KEYS = ["motionBlur", "ssr", "ssgi", "softShadows", "contactShadows", "areaLights", "volumetricClouds", "terrainDetail", "subsurface", "parallaxSteps", "detailDensity", "detailDistance"] as const;

/**
 * ADR 0780 §1.7: the upscaling fields. A tier written before them keeps today's look whatever its name: every pixel
 * (`nativeAA`) and no dynamic resolution. Not `RENDERING_KEYS`, whose same-named default would upscale a stored High.
 */
const UPSCALING_BEFORE: Pick<QualityTier, "upscaling" | "dynamicResolution" | "dynamicResolutionMin"> = { upscaling: "nativeAA", dynamicResolution: false, dynamicResolutionMin: 0.5 };

/**
 * ADR 0785 §8: the HDRP-gap fields. A tier written before them keeps today's look whatever its name: no planar
 * reflections, no cookie atlas or cookie lights, no screen-space lens flare. Not `RENDERING_KEYS`, whose same-named
 * default would turn them on in a stored High.
 */
const HDRP_GAPS_BEFORE: Pick<QualityTier, "planarReflections" | "planarResolution" | "cookieAtlas" | "cookieLights" | "screenSpaceLensFlare"> = { planarReflections: 0, planarResolution: 0, cookieAtlas: 0, cookieLights: 0, screenSpaceLensFlare: false };

/** ADR 0783 §9: a tier written before `manyLights` keeps the clustered lights whatever its name. */
const MANY_LIGHTS_BEFORE: Pick<QualityTier, "manyLights"> = { manyLights: "off" };

/**
 * ADR 0782 §9: virtual shadow maps. A tier written before them keeps today's cascades whatever its name. Not
 * `RENDERING_KEYS`, whose same-named default would turn them on in a stored Medium, High or Ultra.
 */
const VIRTUAL_SHADOWS_BEFORE: Pick<QualityTier, "virtualShadows"> = { virtualShadows: false };

/**
 * ADR 0786 §1.11, §2.1, §4.8: world partition's and crowds' fields. Features new with them, so a tier written before
 * them takes the same-named default tier's values (High's for any other name).
 */
const STREAMING_KEYS = ["streamingBudgetMs", "maxLoadingCells", "collidersPerFrame", "streamingMemory", "hlodFadeFrames", "crowdDensity", "crowdTierDistances", "crowdMaxVisible", "crowdHeroes", "crowdShadows"] as const;

/** Tier settings besides `RENDERING_KEYS` that a tier may carry (`hairQuality`, the upscaling, HDRP-gap, virtual shadow, GI and cluster fields have their own default rules). */
const OTHER_KEYS = ["hairQuality", "upscaling", "dynamicResolution", "dynamicResolutionMin", "targetFrameRate", "planarReflections", "planarResolution", "cookieAtlas", "cookieLights", "screenSpaceLensFlare", "manyLights", "virtualShadows", "globalIllumination", "tracedReflections", "clusterPixelError", "clusterMemory"] as const;

/** ADR 0784 §9: the GI fields. A tier written before them reads off for both (whatever its name), so projects look as they did. */
const GI_BEFORE: Pick<QualityTier, "globalIllumination" | "tracedReflections"> = { globalIllumination: "off", tracedReflections: "off" };

/** ADR 0781 §6, §9: a tier written before the cluster fields keeps one pixel of error and the 256 MB pool, whatever its name. */
const CLUSTERS_BEFORE: Pick<QualityTier, "clusterPixelError" | "clusterMemory"> = { clusterPixelError: 1, clusterMemory: 256 };

/**
 * The tier settings that change the pipelines draws need (ADR 0080), as a key: the sample count, the
 * passes (post-processing, ambient occlusion, depth of field, bloom), shadow maps and cascades, the
 * shader level graph materials compile for, probe captures, LOD crossfade (its fade shader variants, ADR 0542 §4), and
 * whether volumetric fog may run (opaque surfaces then leave their fog to its pass, ADR 0675), and whether skin scatters in
 * the subsurface pass or uses the pre-integrated lookup (ADR 0691 §2: another shader variant, and the render pass's
 * second target), and parallax occlusion's step count (ADR 0691 §1: the loop's bound, or offset parallax at 0, is in the
 * lit materials' shaders), and hair quality (ADR 0691 §3: whether the frame graph has hair's prepass). Not the subsurface sample count (the pass's own shader).
 * Not the render scale or particle budget.
 */
export function pipelineTierKey(t: Readonly<QualityTier>): string {
  return [t.antialias, t.shadows, t.shadowCascades, t.shaderLevel, t.postProcessing, t.bloom, t.ambientOcclusion, t.depthOfField, t.reflectionProbes, t.lodCrossfade, t.volumetricFog === "off" ? "analytic" : "volumetric", t.motionBlur, t.ssr, t.ssgi, t.softShadows, t.contactShadows, t.subsurface === "off" ? "preintegrated" : "scattered", t.parallaxSteps, t.hairQuality, t.manyLights === "off" ? "clustered" : "sampled", t.virtualShadows].join("|");
}

/** A tier without `volumetricFog` (written before ADR 0675) takes one step below its shader level. */
const VOLUMETRIC_FOG_BY_SHADER_LEVEL: Record<ShaderLevel, VolumetricFogQuality> = { low: "off", medium: "low", high: "medium" };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const TIER_KEYS = ["name", "renderScale", "antialias", "shadows", "shadowCascades", "cascadedLights", "shadowDistance", "anisotropy", "shaderLevel", "postProcessing", "bloom", "ambientOcclusion", "depthOfField", "reflectionProbes", "particles", "lights2D", "water", "volumetricFog", ...VISIBILITY_KEYS, "halfResParticles", ...RENDERING_KEYS, ...OTHER_KEYS, ...STREAMING_KEYS];

/**
 * Read a `graphics` section leniently: bad values are reported and replaced by the default
 * (the High tier's value for a tier field); a section without usable tiers gets the default tiers.
 */
export function parseGraphics(raw: unknown, where = "graphics"): { graphics: GraphicsSettings; problems: string[] } {
  const problems: string[] = [];
  if (raw === undefined) return { graphics: defaultGraphics(), problems };
  if (!isObject(raw)) return { graphics: defaultGraphics(), problems: [`${where} must be an object with "tiers" and "defaultTier"; using the default tiers.`] };
  for (const key of Object.keys(raw)) if (key !== "tiers" && key !== "defaultTier" && key !== "autoDetect" && key !== "targetFrameRate" && key !== "platformDefaults" && key !== "textureMipBias") problems.push(`${where}: unknown setting "${key}".`);
  const tiers: QualityTier[] = [];
  if (Array.isArray(raw.tiers)) {
    raw.tiers.forEach((t: unknown, i) => {
      const at = `${where}.tiers[${i}]`;
      if (!isObject(t) || typeof t.name !== "string" || !t.name.trim()) {
        problems.push(`${at}: a tier needs a name; skipped.`);
        return;
      }
      if (tiers.some((q) => q.name === t.name)) {
        problems.push(`${at}: another tier is already named "${t.name}"; skipped.`);
        return;
      }
      const tier = defaultTier(t.name);
      // A tier written before LOD and occlusion existed takes the same-named default tier's values for them (High's for
      // any other name), so a project's own "Low" keeps Low's LOD settings and occlusion off.
      const sameNamed = defaultGraphics().tiers.find((d) => d.name === t.name);
      if (sameNamed) Object.assign(tier, Object.fromEntries(VISIBILITY_KEYS.map((key) => [key, sameNamed[key]])));
      // ADR 0673: a tier written before half-resolution particles existed takes the same-named default tier's value (High's, off, for any other name).
      if (sameNamed) tier.halfResParticles = sameNamed.halfResParticles;
      // ADRs 0685–0689: the same for the rendering fields; a stored `antialias` is kept as written.
      if (sameNamed) Object.assign(tier, Object.fromEntries(RENDERING_KEYS.map((key) => [key, sameNamed[key]])));
      // ADR 0780 §1.7: without the upscaling fields, every pixel and no dynamic resolution (as before them).
      Object.assign(tier, UPSCALING_BEFORE);
      delete tier.targetFrameRate; // ADR 0824: the project's target unless the tier writes its own
      // ADR 0785 §8: without the HDRP-gap fields, none of them (as before them).
      Object.assign(tier, HDRP_GAPS_BEFORE);
      Object.assign(tier, MANY_LIGHTS_BEFORE); // ADR 0783 §9: off unless written
      // ADR 0782 §9: without the virtual shadows field, cascades (as before it).
      Object.assign(tier, VIRTUAL_SHADOWS_BEFORE);
      Object.assign(tier, GI_BEFORE); // ADR 0784 §9
      Object.assign(tier, CLUSTERS_BEFORE); // ADR 0781 §6: as before them unless written
      if (sameNamed) Object.assign(tier, Object.fromEntries(STREAMING_KEYS.map((key) => [key, sameNamed[key]]))); // ADR 0786
      for (const key of Object.keys(t)) if (!TIER_KEYS.includes(key)) problems.push(`${at} ("${t.name}"): unknown setting "${key}".`);
      const bad = (key: string, expected: string) => problems.push(`${at} ("${t.name}"): ${key} should be ${expected}; using ${JSON.stringify(tier[key as keyof QualityTier])}.`);
      if (t.renderScale !== undefined) {
        if (typeof t.renderScale === "number" && t.renderScale >= 0.25 && t.renderScale <= 2) tier.renderScale = t.renderScale;
        else bad("renderScale", "a number from 0.25 to 2");
      }
      if (t.shadowCascades !== undefined) {
        if (typeof t.shadowCascades === "number" && Number.isInteger(t.shadowCascades) && t.shadowCascades >= 1 && t.shadowCascades <= 4) tier.shadowCascades = t.shadowCascades;
        else bad("shadowCascades", "a whole number from 1 to 4");
      }
      if (t.cascadedLights !== undefined) {
        if (typeof t.cascadedLights === "number" && Number.isInteger(t.cascadedLights) && t.cascadedLights >= 1 && t.cascadedLights <= 4) tier.cascadedLights = t.cascadedLights;
        else bad("cascadedLights", "a whole number from 1 to 4");
      }
      if (t.shadowDistance !== undefined) {
        if (typeof t.shadowDistance === "number" && t.shadowDistance >= 10 && t.shadowDistance <= 1000) tier.shadowDistance = t.shadowDistance;
        else bad("shadowDistance", "a number from 10 to 1000");
      }
      if (t.anisotropy !== undefined) {
        if (typeof t.anisotropy === "number" && Number.isInteger(t.anisotropy) && t.anisotropy >= 1 && t.anisotropy <= 16) tier.anisotropy = t.anisotropy;
        else bad("anisotropy", "a whole number from 1 to 16");
      }
      const whole = (key: "lodFirstLevel" | "occluderBudget" | "occlusionViews" | "areaLights" | "parallaxSteps" | "planarReflections" | "cookieLights", max: number) => {
        const v = t[key];
        if (v === undefined) return;
        if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max) tier[key] = v;
        else bad(key, `a whole number from 0 to ${max}`);
      };
      if (t.lodBias !== undefined) {
        if (typeof t.lodBias === "number" && t.lodBias >= 0.1 && t.lodBias <= 5) tier.lodBias = t.lodBias;
        else bad("lodBias", "a number from 0.1 to 5");
      }
      whole("lodFirstLevel", 7);
      whole("occluderBudget", 200000);
      whole("occlusionViews", 8);
      whole("areaLights", 16);
      whole("parallaxSteps", 64);
      // ADR 0785 §8: the HDRP-gap fields (planar probes per camera, the cookie atlas and the forward cookie lights).
      whole("planarReflections", 4);
      whole("cookieLights", 64);
      if (t.cookieAtlas !== undefined) {
        if (COOKIE_ATLAS_SIZES.includes(t.cookieAtlas as CookieAtlasSize)) tier.cookieAtlas = t.cookieAtlas as CookieAtlasSize;
        else bad("cookieAtlas", COOKIE_ATLAS_SIZES.join(", "));
      }
      // ADR 0761 §6: terrain details' density share and distance scale.
      const ranged = (key: "detailDensity" | "detailDistance" | "clusterPixelError", min: number, max: number) => {
        const v = t[key];
        if (v === undefined) return;
        if (typeof v === "number" && v >= min && v <= max) tier[key] = v;
        else bad(key, `a number from ${min} to ${max}`);
      };
      ranged("detailDensity", 0, 1);
      ranged("detailDistance", 0.1, 4);
      if (t.planarResolution !== undefined) {
        if (typeof t.planarResolution === "number" && t.planarResolution >= 0 && t.planarResolution <= 1) tier.planarResolution = t.planarResolution;
        else bad("planarResolution", "a number from 0 to 1");
      }
      // ADR 0781 §6, §9: the cluster LOD threshold and pool budget.
      ranged("clusterPixelError", 0.25, 8);
      if (t.clusterMemory !== undefined) {
        if (typeof t.clusterMemory === "number" && Number.isInteger(t.clusterMemory) && t.clusterMemory >= 64 && t.clusterMemory <= 4096) tier.clusterMemory = t.clusterMemory;
        else bad("clusterMemory", "a whole number from 64 to 4096");
      }
      // ADR 0786 §1.11, §2.1, §4.8: streaming budgets, the HLOD crossfade and crowds.
      const between = (key: "streamingBudgetMs" | "crowdDensity" | "crowdTierDistances", min: number, max: number) => {
        const v = t[key];
        if (v === undefined) return;
        if (typeof v === "number" && v >= min && v <= max) tier[key] = v;
        else bad(key, `a number from ${min} to ${max}`);
      };
      const count = (key: "maxLoadingCells" | "collidersPerFrame" | "streamingMemory" | "hlodFadeFrames" | "crowdMaxVisible" | "crowdHeroes", min: number, max: number) => {
        const v = t[key];
        if (v === undefined) return;
        if (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max) tier[key] = v;
        else bad(key, `a whole number from ${min} to ${max}`);
      };
      between("streamingBudgetMs", 0.25, 16);
      count("maxLoadingCells", 1, 16);
      count("collidersPerFrame", 16, 4096);
      count("streamingMemory", 128, 16384);
      count("hlodFadeFrames", 0, 32);
      between("crowdDensity", 0, 4);
      between("crowdTierDistances", 0.25, 4);
      count("crowdMaxVisible", 0, 20000);
      count("crowdHeroes", 0, 64);
      if (t.crowdShadows !== undefined) {
        if (CROWD_SHADOWS.includes(t.crowdShadows as CrowdShadows)) tier.crowdShadows = t.crowdShadows as CrowdShadows;
        else bad("crowdShadows", CROWD_SHADOWS.map((o) => `"${o}"`).join(", "));
      }
      if (t.targetFrameRate !== undefined) {
        if (typeof t.targetFrameRate === "number" && t.targetFrameRate >= 20 && t.targetFrameRate <= 240) tier.targetFrameRate = t.targetFrameRate;
        else problems.push(`${at} ("${t.name}"): targetFrameRate should be a number from 20 to 240; using the project's.`);
      }
      if (t.dynamicResolutionMin !== undefined) {
        if (typeof t.dynamicResolutionMin === "number" && t.dynamicResolutionMin >= 0.33 && t.dynamicResolutionMin <= 1) tier.dynamicResolutionMin = t.dynamicResolutionMin;
        else bad("dynamicResolutionMin", "a number from 0.33 to 1");
      }
      const choice = <K extends "antialias" | "shadows" | "shaderLevel" | "ambientOcclusion" | "reflectionProbes" | "particles" | "lights2D" | "water" | "volumetricFog" | "occlusionBuffer" | "ssr" | "ssgi" | "volumetricClouds" | "terrainDetail" | "subsurface" | "hairQuality" | "upscaling" | "manyLights" | "globalIllumination" | "tracedReflections">(key: K, options: readonly QualityTier[K][]) => {
        const v = t[key];
        if (v === undefined) return;
        if (options.includes(v as QualityTier[K])) tier[key] = v as QualityTier[K];
        else bad(key, options.map((o) => `"${o}"`).join(", "));
      };
      choice("antialias", ANTIALIAS_MODES);
      choice("shadows", SHADOW_QUALITIES);
      choice("shaderLevel", SHADER_LEVELS);
      choice("ambientOcclusion", AO_QUALITIES);
      choice("reflectionProbes", PROBE_QUALITIES);
      choice("particles", PARTICLE_QUALITIES);
      choice("occlusionBuffer", OCCLUSION_BUFFER_QUALITIES);
      choice("ssr", SCREEN_EFFECT_QUALITIES);
      choice("ssgi", SCREEN_EFFECT_QUALITIES);
      choice("volumetricClouds", VOLUMETRIC_CLOUD_QUALITIES);
      choice("terrainDetail", TERRAIN_DETAILS);
      choice("subsurface", SUBSURFACE_QUALITIES);
      choice("upscaling", UPSCALE_MODES);
      choice("manyLights", SCREEN_EFFECT_QUALITIES);
      choice("globalIllumination", SCREEN_EFFECT_QUALITIES);
      choice("tracedReflections", SCREEN_EFFECT_QUALITIES);
      // ADR 0691 §3: a tier written before hair quality existed follows its shader level, as the prepass did (low: none).
      if (t.hairQuality === undefined) tier.hairQuality = tier.shaderLevel === "low" ? "low" : "high";
      else choice("hairQuality", HAIR_QUALITIES);
      // A tier written before 2D lighting existed follows its shader level (the same low/medium/high scale) rather than High's value.
      if (t.lights2D === undefined) tier.lights2D = tier.shaderLevel;
      else choice("lights2D", LIGHTS_2D_QUALITIES);
      // A tier written before water quality existed (ADR 0663) follows its shader level too: the default tiers map
      // low, medium and high (and Ultra, at shader level high) the same way.
      if (t.water === undefined) tier.water = tier.shaderLevel;
      else choice("water", WATER_QUALITIES);
      // A tier written before volumetric fog existed (ADR 0675) takes the same-named default tier's value, else one step
      // below its shader level (low: off, medium: low, high: medium), as the default tiers do.
      if (t.volumetricFog === undefined) tier.volumetricFog = sameNamed?.volumetricFog ?? VOLUMETRIC_FOG_BY_SHADER_LEVEL[tier.shaderLevel];
      else choice("volumetricFog", VOLUMETRIC_FOG_QUALITIES);
      for (const key of ["postProcessing", "bloom", "depthOfField", "lodCrossfade", "halfResParticles", "motionBlur", "softShadows", "contactShadows", "dynamicResolution", "screenSpaceLensFlare", "virtualShadows"] as const) {
        if (t[key] === undefined) continue;
        if (typeof t[key] === "boolean") tier[key] = t[key] as boolean;
        else bad(key, "true or false");
      }
      tiers.push(tier);
    });
  } else if (raw.tiers !== undefined) problems.push(`${where}.tiers must be a list of tiers; using the default tiers.`);
  if (tiers.length === 0) {
    if (Array.isArray(raw.tiers)) problems.push(`${where}.tiers has no usable tier; using the default tiers.`);
    tiers.push(...defaultGraphics().tiers);
  }
  let chosen = typeof raw.defaultTier === "string" ? raw.defaultTier : "";
  if (!tiers.some((t) => t.name === chosen)) {
    const fallback = tiers.some((t) => t.name === "High") ? "High" : tiers[tiers.length - 1].name;
    if (raw.defaultTier !== undefined) problems.push(`${where}.defaultTier names no tier (${JSON.stringify(raw.defaultTier)}); using "${fallback}".`);
    chosen = fallback;
  }
  let autoDetect = false;
  if (raw.autoDetect !== undefined) {
    if (typeof raw.autoDetect === "boolean") autoDetect = raw.autoDetect;
    else problems.push(`${where}.autoDetect should be true or false; using false.`);
  }
  let targetFrameRate = 60;
  if (raw.targetFrameRate !== undefined) {
    if (typeof raw.targetFrameRate === "number" && raw.targetFrameRate >= 20 && raw.targetFrameRate <= 240) targetFrameRate = raw.targetFrameRate;
    else problems.push(`${where}.targetFrameRate should be a number from 20 to 240; using 60.`);
  }
  const graphics: GraphicsSettings = { tiers, defaultTier: chosen, autoDetect, targetFrameRate };
  if (raw.textureMipBias !== undefined) {
    if (typeof raw.textureMipBias === "number" && raw.textureMipBias >= -2 && raw.textureMipBias <= 2) graphics.textureMipBias = raw.textureMipBias;
    else problems.push(`${where}.textureMipBias should be a number from -2 to 2; using 0.`);
  }
  if (raw.platformDefaults !== undefined) {
    if (!isObject(raw.platformDefaults)) problems.push(`${where}.platformDefaults should be an object with "desktop", "web" and "mobile" tier names; ignored.`);
    else {
      const found: PlatformDefaults = {};
      for (const [key, name] of Object.entries(raw.platformDefaults)) {
        if (!(PLATFORMS as readonly string[]).includes(key)) problems.push(`${where}.platformDefaults: unknown platform "${key}" (use "desktop", "web" or "mobile"); dropped.`);
        else if (typeof name !== "string" || !tiers.some((t) => t.name === name)) problems.push(`${where}.platformDefaults.${key} names no tier (${JSON.stringify(name)}); dropped.`);
        else found[key as Platform] = name;
      }
      if (Object.keys(found).length) graphics.platformDefaults = found;
    }
  }
  return { graphics, problems };
}
