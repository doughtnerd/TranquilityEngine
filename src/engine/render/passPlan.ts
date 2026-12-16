/**
 * A camera's pass plan (ADR 0274): the passes its part of the frame runs, in order, the textures they
 * need, and a layout key built only from those passes. Pure and renderer-neutral, so the rule for what
 * rebuilds the frame graph lives here once; the Babylon frame graph (`render/babylon/frameGraph.ts`)
 * builds from the plan and rebuilds only when a camera's plan key changes. Every other effect value
 * (tone mapping, exposure, grading, the vignette, the LUT, each effect's strength) is a uniform or a
 * task property, updated each frame without a rebuild.
 */
import { AO_SETTINGS, type PostEffects } from "./postEffects";
import { SSGI_SETTINGS } from "./ssgi";
import { SSR_SETTINGS } from "./ssr";
import { upscaleScale, type UpscaleMode } from "./upscaling";
import type { FroxelGrid } from "./volumetricGrid";

/**
 * One kind of pass in a camera's part of the frame. ADR 0780: `upscale` (the temporal upscaler) takes `taa`'s place when
 * the camera upscales, and `reactive` (the upscaler's reactive and composition mask) runs right before it.
 */
export type PassKind = "clear" | "geometry" | "contactShadows" | "lights2d" | "volumetric" | "hairPrepass" | "render" | "decals" | "subsurface" | "volumetricApply" | "sceneColor" | "lowres" | "ssgi" | "ssr" | "taa" | "reactive" | "upscale" | "exposure" | "ao" | "dof" | "motionBlur" | "bloom" | "ca" | "finish" | "fxaa";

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
   * Whether dynamic resolution moves the scale below `maxScale`. Off when a pass before the upscaler isn't viewport-aware
   * (ADR 0780 §2.2: today screen-space reflections, Babylon's task): the camera then draws at `maxScale` alone.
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
  /** Equal keys mean the frame graph built for one plan serves the other; built from the members above only. */
  readonly key: string;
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
  /** How the sun's shadow is read: its cascades, a plain map, or not at all (no shadow-casting sun). */
  readonly shadow: "cascades" | "map" | "none";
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
 * the output's.
 */
export function planCameraPasses(effects: PostEffects | null, depth = false, lights2D: Light2DLayout | null = null, lowRes = false, volumetric: VolumetricLayout | null = null, contactShadows = 0, subsurface = 0, hairPrepass = false, decals = false, transmissive = false, upscale: UpscaleRequest | null = null): CameraPassPlan {
  const ao = effects?.ambientOcclusion ?? null;
  const taa = effects?.antialias === "taa";
  const upscaling = taa && upscale !== null;
  const velocity = needsVelocity(effects);
  const motionBlur = !!effects?.motionBlur;
  const contact = Math.max(0, Math.floor(contactShadows));
  const ssr = effects?.ssr ?? null;
  const ssgi = effects?.ssgi ?? null;
  const sss = Math.max(0, Math.floor(subsurface));
  const geometry = sss > 0 || depth || !!ao || !!effects?.depthOfField || lowRes || !!volumetric || velocity || motionBlur || !!ssr || !!ssgi || contact > 0;
  const fxaa = effects?.antialias === "fxaa" || effects?.antialias === "smaa";
  const passes: PassKind[] = ["clear"];
  if (geometry) passes.push("geometry");
  if (contact > 0) passes.push("contactShadows");
  const lit = lights2D && lights2D.batches.length > 0 ? lights2D : null;
  if (lit) passes.push("lights2d");
  if (volumetric) passes.push("volumetric");
  if (hairPrepass) passes.push("hairPrepass");
  passes.push("render");
  // ADR 0780 §1.4: the upscaler's reactive mask compares the final image with the opaque one, so an upscaling camera
  // always splits and always copies the finished opaque image.
  const split = sss > 0 || !!ssgi || !!ssr || !!volumetric || transmissive || upscaling;
  if (split && decals) passes.push("decals"); // ADR 0779 §2 step 5: on the opaque image, before anything finishes it
  if (sss > 0) passes.push("subsurface");
  if (ssgi) passes.push("ssgi"); // ADR 0762: on the opaque image, before the transparent surfaces draw
  if (ssr) passes.push("ssr");
  if (volumetric) passes.push("volumetricApply");
  if (transmissive || upscaling) passes.push("sceneColor"); // ADR 0779 §2 step 7: the finished opaque image, for the transmissive queue (and ADR 0780 §1.4's reactive mask)
  if (lowRes) passes.push("lowres");
  if (upscaling) passes.push("reactive", "upscale");
  else if (taa) passes.push("taa");
  if (effects?.autoExposure) passes.push("exposure"); // ADR 0686: metered on the anti-aliased image, before the effects
  if (ao) passes.push("ao");
  if (effects?.depthOfField) passes.push("dof");
  if (motionBlur) passes.push("motionBlur");
  if (effects?.bloom) passes.push("bloom");
  if (effects?.chromaticAberration) passes.push("ca");
  passes.push("finish");
  if (fxaa) passes.push("fxaa");
  const plan = {
    passes,
    geometry: geometry ? { normals: !!ao || !!ssr || !!ssgi, velocity, blurVelocity: motionBlur, reflectivity: !!ssr, albedo: !!ssgi || sss > 0 } : null,
    multisample: !ao && !taa && sss === 0,
    aoRatio: ao ? AO_SETTINGS[ao.quality].ratio : null,
    ssrRatio: ssr ? SSR_SETTINGS[ssr.quality].ratio : null,
    ssgi: ssgi ? { ratio: SSGI_SETTINGS[ssgi.quality].ratio, rays: SSGI_SETTINGS[ssgi.quality].rays } : null,
    finishToLdr: fxaa,
    lights2D: lit,
    volumetric,
    contactShadows: contact,
    subsurface: sss,
    hairPrepass,
    upscale: upscaling ? { mode: upscale.mode, maxScale: upscaleScale(upscale.mode), dynamic: upscale.dynamic && !ssr, guides: !!effects?.depthOfField || motionBlur } : null,
    split,
    decals: split && decals,
    transmissive,
  };
  return { ...plan, key: layoutKey(plan) };
}

/** Each pass with the texture choices it was built with: the multisample count itself is the frame's, not the camera's. */
function layoutKey(p: Omit<CameraPassPlan, "key">): string {
  return p.passes
    .map((pass) => {
      switch (pass) {
        case "geometry": {
          const g = p.geometry!;
          return `geometry(depth${g.normals ? ",normals" : ""}${g.velocity ? ",velocity" : ""}${g.blurVelocity ? ",blurVelocity" : ""}${g.reflectivity ? ",reflectivity" : ""}${g.albedo ? ",albedo" : ""})`;
        }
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
    })
    .join(" ");
}
