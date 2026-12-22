/**
 * A camera's pass plan (ADR 0274): the passes its part of the frame runs, in order, the textures they
 * need, and a layout key built only from those passes. Pure and renderer-neutral, so the rule for what
 * rebuilds the frame graph lives here once; the Babylon frame graph (`render/babylon/frameGraph.ts`)
 * builds from the plan and rebuilds only when a camera's plan key changes. Every other effect value
 * (tone mapping, exposure, grading, the vignette, the LUT, each effect's strength) is a uniform or a
 * task property, updated each frame without a rebuild.
 */
import { AO_SETTINGS, type PlannedPasses, type PostEffects } from "./postEffects";
import { SSGI_SETTINGS } from "./ssgi";
import { SSR_SETTINGS } from "./ssr";
import { upscaleScale, type UpscaleMode } from "./upscaling";
import type { FroxelGrid } from "./volumetricGrid";

/**
 * One kind of pass in a camera's part of the frame. ADR 0780: `upscale` (the temporal upscaler) takes `taa`'s place when
 * the camera upscales, and `reactive` (the upscaler's reactive and composition mask) runs right before it.
 *
 * ADR 0785 §8 adds eight:
 * - `planar`: the camera's planar reflection views (§1), drawn before the passes that light its image (after its geometry
 *   pass and DBuffer, whose targets they don't read), each planned by `planPlanarView`;
 * - `dbuffer` and `decalResolve`: decals drawn into the DBuffer after the geometry pass, then the resolve that patches the
 *   geometry pass's targets and packs the DBuffer for the materials (§6.2–6.4);
 * - `decalEmissive`: additive decals and graph Emission outputs over the opaque image (§6.8), in the `decals` pass's place
 *   when the DBuffer is on;
 * - `lensFlareOcclusion`: the flares' visibility from the geometry pass's depth, before the upscaler (§4.2);
 * - `panini`, `lensFlare`, `sslf`: after motion blur, in HDRP's order (§4.1); `sslf` inside bloom.
 *
 * ADR 0783 adds `manyLights`: local lights sampled, traced, shaded and denoised into the lighting textures, after the
 * geometry pass (and the DBuffer's resolve, whose targets it reads) and before the render pass, whose opaque materials
 * read them. Planned by T17 (wave 2) from `features.manyLights`: it forces the geometry pass with normals, reflectivity and
 * linear motion, and runs right after the DBuffer's resolve (or the geometry pass).
 */
export type PassKind =
  | "clear"
  | "planar"
  | "geometry"
  | "manyLights"
  | "dbuffer"
  | "decalResolve"
  | "contactShadows"
  | "lights2d"
  | "volumetric"
  | "hairPrepass"
  | "render"
  | "decals"
  | "decalEmissive"
  | "subsurface"
  | "volumetricApply"
  | "sceneColor"
  | "lowres"
  | "lensFlareOcclusion"
  | "ssgi"
  | "ssr"
  | "taa"
  | "reactive"
  | "upscale"
  | "exposure"
  | "ao"
  | "dof"
  | "motionBlur"
  | "panini"
  | "lensFlare"
  | "bloom"
  | "sslf"
  | "ca"
  | "finish"
  | "fxaa"
  // ADR 0784 §8: dynamic GI's gather, then its traced reflections, per camera before its render pass (bodies in T40).
  | "gi"
  | "giReflections";

/**
 * ADR 0785: what a camera asks of the HDRP-gap passes, each part resolved by the task that owns the feature (the frame
 * graph gathers it from their providers, `babylon/framePasses.ts`). Only what decides which passes and targets exist is
 * here; everything else (which probes, which decals, flare positions, Panini's strength) is per-frame data.
 */
export interface FeatureRequest {
  /** §1.5: planar reflection views for this camera, or null (none: no probe in view, or the tier allows none). */
  readonly planar?: PlanarRequest | null;
  /** §6: the DBuffer, while the World has decals, or null. */
  readonly dbuffer?: DBufferRequest | null;
  /** §4.2: the scene has data-driven lens flares (`LensFlare` components): occlusion before the upscaler, the draw after Panini. */
  readonly lensFlares?: boolean;
  /** §4.3: screen-space lens flare (the camera asks and the tier allows; it also needs bloom). */
  readonly sslf?: boolean;
  /** §4.4: Panini projection (the camera asks, with a strength above 0). */
  readonly panini?: boolean;
  /**
   * ADR 0783 §1: the light pre-pass, or null: the camera's `manyLightsLevel` (WebGPU, the tier's `manyLights` on, `taa`,
   * an eligible camera) resolved by its task (`babylon/manyLightsTask.ts`).
   */
  readonly manyLights?: ManyLightsPlan | null;
  /**
   * ADR 0784 §6–§8: dynamic GI's screen gather and traced reflections, or null: the camera's GI level (WebGPU, the tier's
   * `globalIllumination` at `medium` or `high`, `taa`, an eligible camera) resolved by its task (`babylon/giTask.ts`).
   */
  readonly gi?: GiPassPlan | null;
}

/** ADR 0785 §1.5: a camera's planar views: how many and their size, never which probes. */
export interface PlanarRequest {
  /** How many views (the tier's `planarReflections`, at most the probes in view); 0 is none. */
  readonly views: number;
  /** Their share of the camera's internal size (the tier's `planarResolution`, or the probe's fixed fraction). */
  readonly scale: number;
  /** 4× MSAA (High and Ultra, §1.2). */
  readonly msaa: boolean;
}

/** ADR 0785 §6.2: the DBuffer's layout. */
export interface DBufferRequest {
  /**
   * Whether the tint plane (`db3`, multiply decals) is allocated: per-target blending is available (WebGPU, or WebGL2 with
   * `OES_draw_buffers_indexed`; `dbufferTintPlane` in `babylon/geometryPasses.ts`). Without it multiply decals darken in grey.
   */
  readonly tint: boolean;
}

/** ADR 0785 §1.2: a camera's planar views in its plan: their count and size, and the plan each view draws with. */
export interface PlanarPlan {
  readonly views: number;
  readonly scale: number;
  /** The reduced plan of one mirrored view (`planPlanarView`). */
  readonly view: CameraPassPlan;
}

/** What a camera asks of the upscaler (ADR 0780 §1.7): its mode (tier, player override and camera resolved) and dynamic resolution. */
export interface UpscaleRequest {
  readonly mode: UpscaleMode;
  /** The tier's `dynamicResolution` (and the camera allows it: not the editor's scene view). */
  readonly dynamic: boolean;
}

/** The upscaler's part of a plan (ADR 0780 §1.8): `CameraPassPlan.upscale`. */
export interface UpscalePlan {
  readonly mode: UpscaleMode;
  /**
   * The mode's internal ÷ output scale per axis (1 at Native AA): every internal-resolution target is allocated at this
   * share of the output (ADR 0780 §2.1), and the current scale moves at or below it without a rebuild.
   */
  readonly maxScale: number;
  /**
   * Whether dynamic resolution moves the scale below `maxScale`: the camera asks for it. Every pass before the upscaler
   * draws in the camera's internal viewport (ADR 0780 §2.2; screen-space reflections too, `ssrViewport.ts`).
   */
  readonly dynamic: boolean;
  /** Whether the accumulate pass writes output-size depth and motion-blur velocity (ADR 0780 §1.6): with DoF or motion blur. */
  readonly guides: boolean;
}

export interface CameraPassPlan {
  /**
   * The passes in order. The geometry pass (view depth, and normals for ambient occlusion) runs before
   * the render pass, so what the render pass draws last (particles) can sample the opaque scene's depth
   * (ADR 0109). The finish pass grades, vignettes, applies the LUT and tone maps (all uniforms).
   */
  readonly passes: readonly PassKind[];
  /**
   * The geometry pass's textures, or null without one: view depth (with its own depth buffer), normals when ambient
   * occlusion reads them, and motion vectors (ADR 0685): `velocity` (linear screen-space motion, RG half float) for
   * what reprojects history (`needsVelocity`), `blurVelocity` (Babylon's encoded motion, RGBA half float) for motion blur.
   */
  readonly geometry: GeometryTextures | null;
  /**
   * Whether the camera's colour and depth may be multisampled: not when ambient occlusion's geometry pass would need to
   * share a multisampled depth, nor with temporal anti-aliasing (ADR 0685), which resolves edges itself, nor with skin's
   * subsurface pass (ADR 0691), whose render pass writes a second, single-sampled target.
   */
  readonly multisample: boolean;
  /** Ambient occlusion's share of the camera's resolution (a build-time choice), or null without it. */
  readonly aoRatio: number | null;
  /** Screen-space reflections' share of the camera's resolution (ADR 0687, a build-time choice), or null without them. */
  readonly ssrRatio: number | null;
  /** Screen-space GI's resolution share and rays per pixel (ADR 0687; each a build-time choice), or null without it. */
  readonly ssgi: { readonly ratio: number; readonly rays: number } | null;
  /** The finish pass writes an 8-bit texture for the FXAA pass after it, rather than the camera's output. */
  readonly finishToLdr: boolean;
  /**
   * The 2D light textures (ADR 0399), or null without 2D lights: per layer batch, how many blend styles it uses and
   * whether it has the directional textures; their scale of the camera's size; how many shadow textures (4 lights each).
   */
  readonly lights2D: Light2DLayout | null;
  /**
   * Volumetric fog's froxel grid (ADR 0675), or null without it: its passes run before the render pass (`volumetric`)
   * and its apply-to-opaque pass after it (`volumetricApply`, after screen-space GI and reflections: ADR 0762), reading
   * the geometry pass's depth.
   */
  readonly volumetric: VolumetricLayout | null;
  /**
   * ADR 0688: how many contact-shadow channels the camera's mask has (0: no `contactShadows` pass). The pass runs after
   * the geometry pass, whose depth it marches, and before the render pass, whose lit materials read the mask. Which
   * lights hold the channels is per-frame data, so only the count is in the key.
   */
  readonly contactShadows: number;
  /**
   * ADR 0691 §2: the subsurface pass's disk samples per pixel (0: no `subsurface` pass). With it the render pass writes
   * skin's diffuse light to a second target, the geometry pass adds albedo, and the camera isn't multisampled.
   */
  readonly subsurface: number;
  /**
   * ADR 0691 §3: whether the camera has hair's depth prepass (`hairPrepass`), which writes the depth of alpha-tested hair
   * into the render pass's depth buffer just before it, so the render pass shades only the nearest hair layer. Built
   * while the scene has hair on a tier that runs it; whether it draws in a frame (hair visible) is per-frame data.
   */
  readonly hairPrepass: boolean;
  /**
   * ADR 0779 §2: whether the render pass splits into the opaque queues (opaque, cutout, the sky), the passes that finish
   * the opaque image, and a second pass for the blended queues (transmissive, transparent) drawn over it. It splits for
   * anything that reads or changes the finished opaque image before the blended draws: skin's subsurface pass, SSGI, SSR,
   * volumetric fog's apply (ADR 0675, 0762) and the scene colour copy (`sceneColor`). Unsplit, one pass draws every queue
   * in the order of §2.
   */
  readonly split: boolean;
  /**
   * ADR 0779 §2 step 5: decals draw in a pass of their own (`decals`) right after the opaque pass, before the passes that
   * finish the opaque image. Only when the render pass splits and the scene has decals; unsplit, they draw first among
   * the render pass's blended draws.
   */
  readonly decals: boolean;
  /**
   * ADR 0779 §2 step 7: the scene colour copy (`sceneColor`), the finished opaque image copied into a mip chain that the
   * transmissive queue samples (refraction, its blur by roughness), while the scene has a transmissive material.
   */
  readonly transmissive: boolean;
  /**
   * ADR 0780: the temporal upscaler, or null without it (no `upscale` pass; `taa` resolves as before). The key holds its
   * `maxScale` and `guides`, never the current scale, so dynamic resolution never rebuilds the graph.
   */
  readonly upscale: UpscalePlan | null;
  /**
   * ADR 0785 §1: the camera's planar reflection views (`planar` pass), or null without. The key holds their count, size
   * and MSAA, never which probes they show.
   */
  readonly planar: PlanarPlan | null;
  /**
   * ADR 0785 §6: the DBuffer (`dbuffer` and `decalResolve` passes after the geometry pass, which then always writes
   * normals, whose alpha carries the receive flag), or null without. With it the decal-queue pass after the render pass
   * is `decalEmissive`.
   */
  readonly dbuffer: DBufferRequest | null;
  /**
   * ADR 0783 §1: the light pre-pass (`manyLights`), or null without it. The key holds its quality and texture format;
   * lights, their count and the light table are per-frame data. Only on a `taa` camera (the upscaler finishes its noise).
   */
  readonly manyLights: ManyLightsPlan | null;
  /**
   * ADR 0784 §6–§8: dynamic GI's screen gather (`gi`) and traced reflections (`giReflections`) for this camera, before
   * its render pass, or null without (GI off or `low`, WebGL2, cameras without the pass). Only on a `taa` camera. It
   * needs the geometry pass with normals, reflectivity and linear motion, and the finished opaque image every frame
   * (`sceneColor`, kept for the next frame's screen traces); it takes SSGI's place, and with reflections SSR's (§8).
   */
  readonly gi: GiPassPlan | null;
  /** Equal keys mean the frame graph built for one plan serves the other; built from the members above only. */
  readonly key: string;
}

/**
 * ADR 0783 §1, §5, §9: the light pre-pass's part of a plan. It needs the geometry pass with normals, reflectivity and
 * linear motion, and the upscaler (`taa`), whose accumulation finishes its noise.
 */
export interface ManyLightsPlan {
  /** The tier's `manyLights` quality (never `off` here). */
  readonly quality: "low" | "medium" | "high";
  /** The lighting textures are `rg11b10ufloat` (the adapter renders it), else `rgba16float`. */
  readonly rg11b10: boolean;
}

/** ADR 0784: what a camera's GI passes are built with (the gather's mode and reflections' ray rate). */
export interface GiPassPlan {
  readonly gather: "screenProbes" | "adaptiveProbes";
  readonly reflections: "off" | "quarter" | "full";
}

/** The geometry pass's textures beside view depth (see `CameraPassPlan.geometry`). */
export interface GeometryTextures {
  readonly normals: boolean;
  readonly velocity: boolean;
  readonly blurVelocity: boolean;
  /** Specular colour and smoothness, for screen-space reflections (ADR 0687). */
  readonly reflectivity: boolean;
  /** Surface albedo, which screen-space GI's bounced light is multiplied by (ADR 0687). */
  readonly albedo: boolean;
  /**
   * ADR 0780 §1.4: the linear motion target is RGBA, its blue holding the material's `reactive` (opaque and cutout draws),
   * which the upscaler's reactive mask copies into its G (composition) channel. Only when the camera upscales.
   */
  readonly reactive: boolean;
}

/**
 * Whether a camera's effects read linear motion vectors (ADR 0685): the one rule for `geometry.velocity`. Temporal
 * anti-aliasing reprojects its history through them, and so does screen-space GI (ADR 0687: its accumulation, and the
 * previous frame's colour its rays gather); screen-space reflections keep no history. Motion blur reads Babylon's
 * encoded motion instead (`geometry.blurVelocity`).
 */
export function needsVelocity(effects: PostEffects | null): boolean {
  return effects?.antialias === "taa" || !!effects?.ssgi;
}

/**
 * The 2D light textures' layout (ADR 0399): only what decides which textures exist. Lights' number, colours, positions
 * and shapes are draw data, so changing them never rebuilds the frame graph.
 */
export interface Light2DLayout {
  readonly batches: readonly { readonly styles: number; readonly directional: boolean }[];
  /** The textures' size as a share of the camera's (the tier's `textureScale`). */
  readonly scale: number;
  readonly shadowTextures: number;
  /** Light textures are 8-bit (half float isn't renderable): values are stored at a quarter (`range` 4). */
  readonly lowPrecision: boolean;
}

/**
 * Volumetric fog's layout (ADR 0675): only what decides which textures and shader variants exist. The fog's density,
 * colours, lights and particles are uniforms and draw data.
 */
export interface VolumetricLayout {
  readonly grid: FroxelGrid;
  /** Whether the grid keeps a history and blends it (the Fog's `temporal`). */
  readonly temporal: boolean;
  /**
   * How the sun's shadow is read: its cascades, a plain map, its virtual shadow maps' coarse level (ADR 0782 §5, WebGPU),
   * or not at all (no shadow-casting sun).
   */
  readonly shadow: "cascades" | "map" | "virtual" | "none";
  /** The key of the fog graphs its media pass runs (ADR 0676): another set is another shader. */
  readonly media: string;
}

/**
 * The pass plan for a camera's effects on this tier (null: none) when `depth` says something asked for
 * the scene depth (ADR 0109). Babylon's frame graph has no SMAA: FXAA stands in for it, so the two plan
 * the same pass. With `lowRes` (the camera's scene has a half-res particle output, ADR 0673) a `lowres` pass follows
 * the render pass, and the geometry pass runs for its depth.
 *
 * ADR 0685: temporal anti-aliasing (`taa`) runs after the render pass and its composites (volumetric, low-res), before
 * ambient occlusion; motion blur after depth of field, before bloom. Each adds motion vectors to the geometry pass.
 *
 * ADR 0687: screen-space GI (`ssgi`) and then reflections (`ssr`) run before TAA, which resolves their noise; so
 * reflections show the bounced light. Both read the geometry pass's normals, SSR its reflectivity and SSGI its albedo and
 * motion vectors. ADR 0762: they light the opaque image, after the subsurface pass and before volumetric fog's apply and
 * the transparent surfaces (the render pass's second half), which the geometry pass doesn't describe; so the render pass
 * splits with either of them.
 *
 * ADR 0686: automatic exposure (`exposure`) meters the image after TAA, before the effects, on every tier.
 *
 * ADR 0691 §2: with `subsurface` samples (above 0: a skin draw is visible and the tier runs the pass) the `subsurface`
 * pass blurs skin's diffuse light right after the render pass's opaque surfaces, before screen-space GI and reflections
 * light them, volumetric fog applies to them and the transparent surfaces draw over them (so none is blurred into the
 * skin); it reads the geometry pass's depth and albedo.
 *
 * ADR 0691 §3: with `hairPrepass` hair's depth prepass runs right before the render pass, into its depth buffer (after
 * the passes the render pass reads, so nothing between them touches that buffer).
 *
 * ADR 0779 §2: with `transmissive` (the scene has a transmissive material) the render pass splits, and the `sceneColor`
 * copy runs once the opaque image is finished (after the fog's apply), before the blended queues draw over it; with
 * `decals` (the scene has decals) a split render pass draws them in a `decals` pass right after it, before the passes
 * that finish the opaque image. The order follows Godot 4's `RenderForwardClustered::_render_scene`
 * (`render_forward_clustered.cpp:1461-2653`): opaque pass, sky, the screen and depth copy, then the alpha pass.
 *
 * ADR 0780: with `upscale` on a `taa` camera, the temporal upscaler (`upscale`) runs in `taa`'s place, after the `reactive`
 * mask pass, which follows the half-res composite (FSR 2's autogen reactivity reads the finished internal image against
 * the opaque one: so the render pass splits and the `sceneColor` copy is made, with or without a transmissive material). Without
 * `upscale` (or off `taa`) nothing changes. Everything before it draws at the internal resolution, everything after it at
 * the output's. Its linear motion target then carries each opaque draw's `reactive` (`geometry.reactive`), for the mask's
 * G channel.
 *
 * ADR 0785 (`features`, each part from the task that owns it; see `PassKind`):
 * - `planar` views draw after the geometry pass and the DBuffer (the shared shadow maps before them) and before the
 *   passes that light the camera's image, each with `planPlanarView`'s plan;
 * - the DBuffer (`dbuffer`, `decalResolve`) runs right after the geometry pass (which it forces, with normals for the
 *   receive flag) and before everything that reads it (contact shadows, ambient occlusion, the fog grid, the render
 *   pass's materials), HDRP's DBuffer in its depth prepass stage; its decal-queue pass after the render pass is then
 *   `decalEmissive` (HDRP's emissive decals, after forward opaques, before subsurface scattering);
 * - `lensFlareOcclusion` runs after the half-res composite at internal resolution (it reads the geometry pass's depth,
 *   which it forces), `panini` and then `lensFlare` after motion blur, `sslf` right after `bloom` (only with bloom).
 * Without `features` nothing changes.
 *
 * ADR 0821 (a camera cut changes no pass): with `planned`, the passes of `PlannedPasses` (`dof`, `motionBlur`, `bloom`
 * and `sslf`, `ca`, `exposure`; `ao`, `ssgi`, `ssr`) are in the plan when the set has them or the camera does. The set
 * is the view slot's: what any camera that could draw the view has on, so a cut between two of them keeps the plan, and
 * with it everything those passes decide for the mesh passes: depth of field and motion blur force the geometry pass,
 * motion blur its encoded motion target, either the upscaler's guides; ambient occlusion, SSGI and SSR the geometry
 * pass's normals (SSGI its albedo and linear motion, SSR its reflectivity), ambient occlusion a single-sample render
 * pass, SSGI and SSR the split of the transparent pass. The drawing camera's `effects` give the values, and a pass it
 * has off is switched off for the frame as data (`babylon/postChain.ts`, `babylon/screenSpacePasses.ts`). The key holds
 * no camera's setting of them: the ratios and rays in it are the tier's quality, which the set carries, so the key is
 * the same whichever camera draws. Without `planned` nothing changes. `panini` follows the set through its provider's
 * request (`features.panini`). The anti-aliasing mode is still the drawing camera's alone: an orthographic camera
 * takes SMAA where a perspective one takes TAA, and those are two graphs.
 */
export function planCameraPasses(
  effects: PostEffects | null,
  depth = false,
  lights2D: Light2DLayout | null = null,
  lowRes = false,
  volumetric: VolumetricLayout | null = null,
  contactShadows = 0,
  subsurface = 0,
  hairPrepass = false,
  decals = false,
  transmissive = false,
  upscale: UpscaleRequest | null = null,
  features: FeatureRequest | null = null,
  planned: Readonly<PlannedPasses> | null = null,
): CameraPassPlan {
  // ADR 0821: the passes that light the opaque image, the slot's or the camera's own (one quality a tier, so either's).
  const ao = effects?.ambientOcclusion?.quality ?? planned?.ambientOcclusion ?? null;
  const taa = effects?.antialias === "taa";
  const upscaling = taa && upscale !== null;
  const velocity = needsVelocity(effects) || !!planned?.ssgi;
  // ADR 0821: the image-only post passes, the slot's or the camera's own.
  const depthOfField = !!effects?.depthOfField || !!planned?.depthOfField;
  const motionBlur = !!effects?.motionBlur || !!planned?.motionBlur;
  const bloom = !!effects?.bloom || !!planned?.bloom;
  const sslf = bloom && (!!features?.sslf || !!planned?.sslf); // ADR 0785 §4.3: from bloom's mip
  const chromaticAberration = !!effects?.chromaticAberration || !!planned?.chromaticAberration;
  const autoExposure = !!effects?.autoExposure || !!planned?.autoExposure;
  const contact = Math.max(0, Math.floor(contactShadows));
  // ADR 0784 §8: dynamic GI's gather takes SSGI's job, and its traced reflections SSR's.
  const gi: GiPassPlan | null = taa && features?.gi ? { gather: features.gi.gather, reflections: features.gi.reflections } : null;
  const ssr = gi && gi.reflections !== "off" ? null : (effects?.ssr?.quality ?? planned?.ssr ?? null);
  const ssgi = gi ? null : (effects?.ssgi?.quality ?? planned?.ssgi ?? null);
  const sss = Math.max(0, Math.floor(subsurface));
  const planarViews = Math.max(0, Math.floor(features?.planar?.views ?? 0));
  const planar: PlanarPlan | null = planarViews > 0 ? { views: planarViews, scale: features!.planar!.scale, view: planPlanarView({ msaa: features!.planar!.msaa }) } : null;
  const dbuffer = features?.dbuffer ? { tint: features.dbuffer.tint } : null;
  const flares = !!features?.lensFlares;
  const manyLights: ManyLightsPlan | null = taa && features?.manyLights ? { quality: features.manyLights.quality, rg11b10: features.manyLights.rg11b10 } : null;
  const geometry = !!manyLights || !!gi || sss > 0 || depth || !!ao || depthOfField || lowRes || !!volumetric || velocity || motionBlur || !!ssr || !!ssgi || contact > 0 || !!dbuffer || flares;
  const fxaa = effects?.antialias === "fxaa" || effects?.antialias === "smaa";
  const passes: PassKind[] = ["clear"];
  if (geometry) passes.push("geometry");
  if (dbuffer) passes.push("dbuffer", "decalResolve"); // ADR 0785 §6.3 step 2a
  if (manyLights) passes.push("manyLights"); // ADR 0783 §1: reads the (resolved) geometry targets, written for the render pass
  if (gi) passes.push("gi"); // ADR 0784 §8: after 0783's pass, before the render pass whose opaque materials read it
  if (gi && gi.reflections !== "off") passes.push("giReflections");
  if (planar) passes.push("planar"); // ADR 0785 §1: its own views, which read none of the camera's targets
  if (contact > 0) passes.push("contactShadows");
  const lit = lights2D && lights2D.batches.length > 0 ? lights2D : null;
  if (lit) passes.push("lights2d");
  if (volumetric) passes.push("volumetric");
  if (hairPrepass) passes.push("hairPrepass");
  passes.push("render");
  // ADR 0780 §1.4: the upscaler's reactive mask compares the final image with the opaque one, so an upscaling camera
  // always splits and always copies the finished opaque image.
  const split = sss > 0 || !!ssgi || !!ssr || !!volumetric || transmissive || upscaling || !!gi;
  // ADR 0779 §2 step 5: on the opaque image, before anything finishes it; ADR 0785 §6.8: with the DBuffer, emissive decals only.
  if (split && decals) passes.push(dbuffer ? "decalEmissive" : "decals");
  if (sss > 0) passes.push("subsurface");
  if (ssgi) passes.push("ssgi"); // ADR 0762: on the opaque image, before the transparent surfaces draw
  if (ssr) passes.push("ssr");
  if (volumetric) passes.push("volumetricApply");
  if (transmissive || upscaling || gi) passes.push("sceneColor"); // ADR 0779 §2 step 7: the finished opaque image, for the transmissive queue (and ADR 0780 §1.4's reactive mask)
  if (lowRes) passes.push("lowres");
  if (flares) passes.push("lensFlareOcclusion"); // ADR 0785 §4.2: the geometry pass's depth at internal resolution
  if (upscaling) passes.push("reactive", "upscale");
  else if (taa) passes.push("taa");
  if (autoExposure) passes.push("exposure"); // ADR 0686: metered on the anti-aliased image, before the effects
  if (ao) passes.push("ao");
  if (depthOfField) passes.push("dof");
  if (motionBlur) passes.push("motionBlur");
  if (features?.panini) passes.push("panini"); // ADR 0785 §4.1: after the passes that read rectilinear motion and depth
  if (flares) passes.push("lensFlare"); // after Panini, whose forward map moves them; before bloom, so they bloom
  if (bloom) passes.push("bloom");
  if (sslf) passes.push("sslf"); // written for the finish pass
  if (chromaticAberration) passes.push("ca");
  passes.push("finish");
  if (fxaa) passes.push("fxaa");
  const plan = {
    passes,
    geometry: geometry ? { normals: !!ao || !!ssr || !!ssgi || !!dbuffer || !!manyLights || !!gi, velocity, blurVelocity: motionBlur, reflectivity: !!ssr || !!manyLights || !!gi, albedo: !!ssgi || sss > 0, reactive: upscaling && velocity } : null,
    multisample: !ao && !taa && sss === 0,
    aoRatio: ao ? AO_SETTINGS[ao].ratio : null,
    ssrRatio: ssr ? SSR_SETTINGS[ssr].ratio : null,
    ssgi: ssgi ? { ratio: SSGI_SETTINGS[ssgi].ratio, rays: SSGI_SETTINGS[ssgi].rays } : null,
    finishToLdr: fxaa,
    lights2D: lit,
    volumetric,
    contactShadows: contact,
    subsurface: sss,
    hairPrepass,
    upscale: upscaling ? { mode: upscale.mode, maxScale: upscaleScale(upscale.mode), dynamic: upscale.dynamic, guides: depthOfField || motionBlur } : null,
    split,
    decals: split && decals,
    transmissive,
    planar,
    dbuffer,
    manyLights,
    gi,
  };
  return { ...plan, key: layoutKey(plan) };
}

/**
 * ADR 0785 §1.2: the reduced plan of a planar reflection view, a camera mirrored in the probe's plane with an oblique near
 * plane. One render pass draws every queue (opaque, cutout, the sky, transmissive, transparent; unsplit) into an
 * `rgba16float` target, pre-exposed, multisampled where `msaa` (High and Ultra). Shadows, clustered lights, reflection
 * probes and in-material distance and height fog work through the materials. Nothing rebuilds view position from depth
 * (the oblique projection breaks that), so there is no geometry pass, and with it no SSAO, contact shadows, SSR, SSGI,
 * subsurface, DBuffer, volumetric apply; and no upscaler, TAA or post: the receivers read the linear image.
 */
export function planPlanarView(o: { msaa: boolean }): CameraPassPlan {
  const plan: Omit<CameraPassPlan, "key"> = {
    passes: ["clear", "render"],
    geometry: null,
    multisample: o.msaa,
    aoRatio: null,
    ssrRatio: null,
    ssgi: null,
    finishToLdr: false,
    lights2D: null,
    volumetric: null,
    contactShadows: 0,
    subsurface: 0,
    hairPrepass: false,
    split: false,
    decals: false,
    transmissive: false,
    upscale: null,
    planar: null,
    dbuffer: null,
    manyLights: null,
    gi: null,
  };
  return { ...plan, key: `mirror:${layoutKey(plan)}` };
}

/** Each pass with the texture choices it was built with: the multisample count itself is the frame's, not the camera's. */
function layoutKey(p: Omit<CameraPassPlan, "key">): string {
  return p.passes.map((pass) => passKey(p, pass)).join(" ");
}

/** The passes that draw the scene's meshes. */
const MESH_PASSES: ReadonlySet<PassKind> = new Set<PassKind>(["planar", "geometry", "dbuffer", "hairPrepass", "render", "decals", "decalEmissive"]);

/**
 * ADR 0816 §6: what of a camera's plan decides the pipelines a mesh draws with: the passes that draw meshes and the
 * targets they draw into (the geometry pass's textures, MSAA, the DBuffer, hair's prepass, the render pass's second
 * target under subsurface scattering, the blended passes split from it). Equal keys mean a mesh warmed under one plan
 * needs nothing more under the other; a post effect that only reads the image changes nothing here.
 */
export function meshPassesKey(p: CameraPassPlan): string {
  const parts: string[] = [];
  for (const pass of p.passes) if (MESH_PASSES.has(pass)) parts.push(passKey(p, pass));
  if (p.subsurface > 0) parts.push("subsurface");
  if (p.split) parts.push("split");
  if (p.transmissive) parts.push("transmissive");
  // ADR 0820: dynamic GI and the many-lights pass compile themselves into every lit material when they start (and GI
  // turns the scene's lightmaps off), so their arrival is a change of what meshes draw with.
  if (p.gi) parts.push("gi");
  if (p.manyLights) parts.push("manyLights");
  return parts.join(" ");
}

function passKey(p: Omit<CameraPassPlan, "key">, pass: PassKind): string {
  switch (pass) {
    case "geometry": {
      const g = p.geometry!;
      return `geometry(depth${g.normals ? ",normals" : ""}${g.velocity ? (g.reactive ? ",velocity+reactive" : ",velocity") : ""}${g.blurVelocity ? ",blurVelocity" : ""}${g.reflectivity ? ",reflectivity" : ""}${g.albedo ? ",albedo" : ""})`;
    }
    case "planar":
      // ADR 0785 §8: the views' count and size (and MSAA), never which probes.
      return `planar(${p.planar!.views}@${p.planar!.scale}${p.planar!.view.multisample ? ",msaa" : ""})`;
    case "dbuffer":
      return p.dbuffer!.tint ? "dbuffer(tint)" : "dbuffer";
    case "manyLights":
      return `manyLights(${p.manyLights!.quality}${p.manyLights!.rg11b10 ? ",rg11b10" : ""})`;
    case "gi":
      return `gi(${p.gi!.gather})`;
    case "giReflections":
      return `giReflections(${p.gi!.reflections})`;
    case "render":
      return p.multisample ? "render(msaa)" : "render";
    case "ao":
      return `ao@${p.aoRatio}`;
    case "ssr":
      return `ssr@${p.ssrRatio}`;
    case "ssgi":
      return `ssgi@${p.ssgi!.ratio}x${p.ssgi!.rays}`;
    case "lights2d":
      return `lights2d(${p.lights2D!.batches.map((b) => `${b.styles}${b.directional ? "d" : ""}`).join(",")}@${p.lights2D!.scale}${p.lights2D!.lowPrecision ? "/8" : ""}+${p.lights2D!.shadowTextures}s)`;
    case "volumetric":
      return `volumetric(${p.volumetric!.grid.join("x")},${p.volumetric!.temporal ? "t" : "-"},${p.volumetric!.shadow},${p.volumetric!.media})`;
    case "contactShadows":
      return `contactShadows(${p.contactShadows})`;
    case "subsurface":
      return `subsurface(${p.subsurface})`;
    case "finish":
      return p.finishToLdr ? "finish>ldr" : "finish";
    case "upscale":
      // ADR 0780 §1.8: the allocation (maxScale) and the guides; never the mode's name or the current scale.
      return `upscale@${p.upscale!.maxScale}${p.upscale!.guides ? "+guides" : ""}`;
    default:
      return pass;
  }
}
