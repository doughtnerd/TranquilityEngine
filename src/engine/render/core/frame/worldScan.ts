/**
 * @internal The World's scan for what the core frame cannot draw yet (ADR 0834 decision 2; `core-frame.md` §2; task F2):
 * the things a World holds that no render feature owns (the engine's own components: lights and their shadows, the
 * environment, fog, probes, lens flares, post-processing, cameras drawing into textures, crowds), how Babylon's path
 * lights what the core lights with one sun (the studio room, more directional lights, light layers, lightmaps), what a
 * drawn renderer asks for that the World's rows do not read (vertex colours, material overrides and variants), and the
 * passes the quality tier and the main view's post-processing ask for. Each one found is said once through the surface's
 * {@link CannotDraw} (`cannotDraw.ts`'s rows). What render features draw is said by the render host
 * (`CoreRenderHost.ts`), not here.
 *
 * **Cost.** A key once said is never looked for again, and the scan stops when every key it can say has been said. It
 * looks at the World's components and the tier on its first sync and then every {@link SCAN_EVERY} syncs (a thing added
 * later, or a tier changed, is said within half a second at 60 frames a second). A scan walks the components of each
 * type it reads once and allocates nothing: the main view's post-processing is read by `postEffects.ts`' own rules
 * (`addPlannedPasses`, into a set the scan keeps) and the few it has no allocation-free rule for are read here, as
 * `resolvePostEffects` reads them (the scan's tests hold the two to the same answers).
 *
 * **A World claimed again** ({@link WorldScan.releaseWorld}, the surface's `releaseWorld`) starts with nothing said: the
 * surface's warnings ({@link WorldWarnings}) are forgotten with the scan's own state, so the next World's missing things
 * are named for it.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { QualityTier } from "../../../core/graphics";
import type { World } from "../../../core/World";
import { Camera } from "../../camera";
import { Environment, Fog, FogVolume, IndoorFog, LensFlare, Light, ParticleSystem, PlanarReflectionProbe, PostProcessing, ReflectionProbe } from "../../components";
import { crowdFramesOf } from "../../crowds/frames";
import { FILM_GRAIN_DEFAULT_INTENSITY } from "../../filmGrain";
import { Graphics } from "../../Graphics";
import { addPlannedPasses, clearPlannedPasses, noPlannedPasses, type PostSettings } from "../../postEffects";
import type { ComponentClass } from "../../renderFeatures";
import { normalizeAssetPath } from "../../../scene/assetPath";
import { beginMeshLookups, endMeshLookups, meshesIfLoaded } from "../../../scene/models";
import { worldLightmaps, type WorldLightmaps } from "../../lightmaps/worldLightmaps";
import { hlodProxiesOf } from "../../hlod/proxies";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { staticBlockRoute } from "../../staticBlocks";
import { CannotDraw } from "./cannotDraw";

/** Syncs between two scans of the World's components. */
export const SCAN_EVERY = 30;

/** Every key the scan can say: when all are said, it stops. */
const KEYS = [
  "localShadows",
  "contactShadows",
  "localLights",
  "areaLights",
  "virtualShadows",
  "manyLights",
  "environmentMap",
  "fog",
  "volumetricFog",
  "reflectionProbes",
  "planarReflections",
  "lensFlares",
  "post",
  "depthOfField",
  "motionBlur",
  "renderTextures",
  "crowds",
  "vertexColours",
  "studioLight",
  "extraDirectionalLights",
  "lightmaps",
  "lightLayers",
  "materialOverrides",
  "materialVariants",
  "clusters",
  "impostors",
  "morphTargets",
  "staticBlocks",
  "hlodProxies",
  "lodCrossfade",
  "msaa",
  "taa",
  "fxaa",
  "upscaling",
  "ambientOcclusion",
  "ssr",
  "ssgi",
  "halfResParticles",
] as const;

/** Every layer, as a culling mask's bits (`EVERYTHING`, -1, read unsigned). */
const ALL_LAYERS = 0xffffffff;

/** A sky asset as the environment map: the Sky plugin's drawer draws it (the `sky` row), not the environment's decode. */
const SKY_ASSET = /\.sky\.json$/i;

/**
 * A surface's "cannot draw yet" warnings, said once for each World it draws: a {@link CannotDraw} whose said keys are
 * forgotten ({@link WorldWarnings.forget}) when the surface lets its World go, so a World claimed after it is warned for
 * what it holds. The surface hands this one to its render host, its features and its parts as their `CannotDraw`.
 */
export class WorldWarnings extends CannotDraw {
  private current = new CannotDraw();

  override hasSaid(key: string): boolean {
    return this.current.hasSaid(key);
  }

  override saidKeys(): string[] {
    return this.current.saidKeys();
  }

  override warnOnce(key: string): boolean {
    return this.current.warnOnce(key);
  }

  /** Nothing is said any more: each key is said again the next time a World holds its thing. */
  forget(): void {
    this.current = new CannotDraw();
  }
}

/** One surface's scan: see the file's header. */
export class WorldScan {
  private syncs = 0;
  private done = false;
  /** The main view's post passes, by `postEffects.ts`' rules (`addPlannedPasses`): one set, cleared each scan. */
  private readonly passes = noPlannedPasses();
  /** The tier those rules read, as the tier but without MSAA (whose tier keeps the lighting passes per camera). */
  private passTier: QualityTier | null = null;
  private passTierFrom: Readonly<QualityTier> | null = null;
  /** This scan's: the layers every light the core lights with lights (the AND of their culling masks, as bits). */
  private lightMask = ALL_LAYERS;
  /** This scan's: whether Babylon would light the World's lit materials with the studio room (`environment`). */
  private studio = false;

  constructor(private readonly said: WorldWarnings) {}

  /** The surface's sync of `world`: looks for what it holds when a scan is due. */
  sync(world: World): void {
    if (this.done) return;
    const due = this.syncs++ % SCAN_EVERY === 0;
    if (!due) return;
    this.lights(world);
    this.environment(world);
    this.cameras(world);
    this.renderers(world);
    this.partition(world);
    this.tier(world);
    const said = this.said;
    for (let i = 0; i < KEYS.length; i++) if (!said.hasSaid(KEYS[i]!)) return;
    this.done = true;
  }

  /** The surface let its World go: the next World it draws is scanned, and warned, from the start. */
  releaseWorld(): void {
    this.syncs = 0;
    this.done = false;
    this.said.forget();
  }

  private say(key: (typeof KEYS)[number]): void {
    this.said.warnOnce(key);
  }

  private lights(world: World): void {
    const tier = Graphics.tier;
    const shadows = tier.shadows !== "off";
    const lights = world._componentsOfType(Light);
    let directional = 0, mask = ALL_LAYERS;
    for (let i = 0; i < lights.length; i++) {
      const light = lights[i]!;
      if (!light.isActiveAndEnabled) continue;
      const type = light.type;
      // The core lights with the sun and the ambient lights (`passes/colour.rs`' `lighting_of`), every layer alike.
      if (type === "directional" || type === "ambient") mask &= light.cullingMask >>> 0;
      if (type === "directional" && ++directional > 1) this.say("extraDirectionalLights");
      const casts = shadows && light.castShadows && (type === "directional" || type === "point" || type === "spot");
      // The sun's cascades are drawn (the colour pass shadows the sun from them, task D7'); virtual maps are not.
      if (casts && type === "directional" && tier.virtualShadows) this.say("virtualShadows");
      if (casts && type !== "directional") this.say("localShadows");
      if (light.contactShadows && tier.contactShadows && type !== "ambient") this.say("contactShadows");
      if (type === "point" || type === "spot") {
        this.say("localLights");
        if (tier.manyLights !== "off") this.say("manyLights");
      }
      if (type === "area" || light.cookie !== "" || light.iesProfile !== "") this.say("areaLights");
    }
    this.lightMask = mask >>> 0;
  }

  private environment(world: World): void {
    const envs = world._componentsOfType(Environment);
    let first: Environment | null = null;
    for (let i = 0; i < envs.length; i++) {
      const env = envs[i]!;
      if (!env.isActiveAndEnabled) continue;
      first ??= env;
      if (env.map !== "" && !SKY_ASSET.test(env.map)) this.say("environmentMap");
    }
    // `render/babylon/environmentRig.ts` (`BabylonEnvironment.sync`, 95 to 110): the first active Environment's map lights
    // the scene (a sky's bake for a `*.sky.json`); without one, or with one whose map is empty, the studio room lights lit
    // materials at `DEFAULT_RIG.studio` times the Environment's intensity (never below 0), at the rig's alone without one.
    this.studio = first === null || (normalizeAssetPath(first.map) === "" && first.intensity > 0);
    const fogs = world._componentsOfType(Fog);
    for (let i = 0; i < fogs.length; i++) {
      const fog = fogs[i]!;
      if (!fog.isActiveAndEnabled) continue;
      if (fog.mode !== "none") this.say("fog");
      if (fog.volumetric && Graphics.tier.volumetricFog !== "off") this.say("volumetricFog");
    }
    if (Graphics.tier.volumetricFog !== "off" && (any(world, FogVolume) || any(world, IndoorFog))) this.say("volumetricFog");
    if (any(world, ReflectionProbe)) this.say("reflectionProbes");
    if (any(world, PlanarReflectionProbe) && Graphics.tier.planarReflections > 0) this.say("planarReflections");
    if (any(world, LensFlare)) this.say("lensFlares");
    if (crowdFramesOf(world).list.length > 0) this.say("crowds");
    if (Graphics.tier.halfResParticles && any(world, ParticleSystem)) this.say("halfResParticles");
  }

  /**
   * What the drawn renderers (active and enabled, their model loaded: what `worldRows.ts` draws) ask for that the core
   * does not draw, in one walk that ends once each of its keys is said or cannot be:
   * - `vertexColours`: a model mesh whose vertex colours the material asks for: the mesh has a colour stream
   *   (`MeshData.colors`, which `render/babylon/modelVertices.ts` uploads when it holds RGBA for every vertex) and a
   *   surface that uses it (`SurfaceInfo.vertexColors`, which `materialRows.ts` writes as `SURFACE_FLAGS.VERTEX_COLOR`).
   *   `meshBytes.ts` sends the core no colour stream.
   * - `materialOverrides`: what `worldRows.ts` does not read (it reads `material` and `materials` alone): a property
   *   override (`setMaterialProperty`, the renderer's or a slot's), or a slot drawing a Material that sets values (an
   *   instance from `getMaterialInstance` or `setSharedMaterial`, or an asset's shared Material a script changed:
   *   `_drawMaterial`, what Babylon's path draws a slot with). An assigned Material that sets nothing draws its asset,
   *   which the core draws too. Assigned slots are at most `materials.length` (a slot past 0 extends the list), and
   *   every slot past the list draws `material`, so the slots up to the list's length are each one to look at.
   * - `materialVariants`: a `variant`, which changes the model's own materials on Babylon's path (`modelMaterials.ts`)
   *   and is not read by `worldRows.ts`.
   * - `lightmaps`: a renderer drawn with a lightmap (`WorldLightmaps.slotsOf`, as `render/babylon/meshes.ts` asks it):
   *   Babylon's path then draws the lightmaps and turns its `baked` lights off (`lighting.ts` 501, 977). The World's
   *   `active` is counted by Babylon's mesh feature, which a World on the core frame does not run, so it is asked here.
   * - `studioLight`: a lit renderer (a surface of its own that is not unlit, or a material asset) while Babylon would
   *   light lit materials with the studio room (`environment`).
   * - `clusters`, `impostors`, `morphTargets`: a mesh with a cluster mesh (`ModelLods.clusters`, which Babylon's
   *   `meshes.ts` `syncCluster` reads), a baked impostor (`ModelLods.impostor`) or morph targets (`ModelMesh.morphTargets`).
   * - `lightLayers`: a renderer on a layer a light the core lights with leaves out (`lights`' mask): the core lights
   *   every layer alike.
   */
  private renderers(world: World): void {
    const said = this.said;
    const studio = this.studio && !said.hasSaid("studioLight");
    const mask = said.hasSaid("lightLayers") ? ALL_LAYERS : this.lightMask;
    if (!studio && mask === ALL_LAYERS && said.hasSaid("vertexColours") && said.hasSaid("materialOverrides") && said.hasSaid("materialVariants") && said.hasSaid("lightmaps") && said.hasSaid("clusters") && said.hasSaid("impostors") && said.hasSaid("morphTargets")) return;
    const renderers = world._componentsOfType(MeshRenderer);
    const layers = world.layers;
    let lightmaps: WorldLightmaps | null = null;
    let lit = false;
    beginMeshLookups();
    try {
      for (let i = 0; i < renderers.length; i++) {
        const renderer = renderers[i]!;
        if (!renderer.isActiveAndEnabled) continue;
        const meshes = meshesIfLoaded(renderer.mesh);
        if (meshes === null) continue;
        if (mask !== ALL_LAYERS && ((1 << layers[renderer.node.entity]!) & ~mask) !== 0) this.say("lightLayers");
        if (renderer.variant !== "") this.say("materialVariants");
        if (overrides(renderer)) this.say("materialOverrides");
        if (renderer.contributeGI && !said.hasSaid("lightmaps") && meshes.length > 0) {
          lightmaps ??= worldLightmaps(world);
          if (lightmaps.slotsOf(renderer) !== null) this.say("lightmaps");
        }
        let plain = renderer.material === "";
        const paths = renderer.materials;
        for (let p = 0; plain && p < paths.length; p++) if (paths[p]) plain = false;
        if (!plain) lit = true;
        for (let m = 0; m < meshes.length; m++) {
          const mesh = meshes[m]!, surfaces = mesh.surfaces;
          const lods = mesh.lods;
          if (lods !== undefined) {
            if (lods.clusters !== undefined) this.say("clusters");
            if (lods.impostor !== undefined) this.say("impostors");
          }
          const morphs = mesh.morphTargets;
          if (morphs !== undefined && morphs.length > 0) this.say("morphTargets");
          if (surfaces.length === 0) lit = true; // the default slot: the default lit material
          for (let s = 0; s < surfaces.length; s++) if (!surfaces[s]!.unlit) lit = true;
          if (said.hasSaid("vertexColours")) continue;
          const colors = mesh.data.colors;
          if (!colors || colors.length < (mesh.data.positions.length / 3) * 4) continue;
          for (let s = 0; s < surfaces.length; s++) {
            if (surfaces[s]!.vertexColors) {
              this.say("vertexColours");
              break;
            }
          }
        }
        if (lit && studio) this.say("studioLight");
      }
    } finally {
      endMeshLookups();
    }
  }

  /**
   * What a streamed or LOD-grouped World holds that the core does not draw (task D24):
   * - `staticBlocks`: a streamed cell's block (`staticBlockRoute(world)`, `render/staticBlocks.ts`): one the apply half
   *   holds, or one it refused and waits (with no apply half attached, as on the core frame, each block waits).
   * - `hlodProxies`: a decoded HLOD proxy (`hlodProxiesOf(world).decoded`, `render/hlod/proxies.ts`).
   * - `lodCrossfade`: an active `LODGroup` set to crossfade, on a tier that allows it (`Graphics.tier.lodCrossfade`).
   */
  private partition(world: World): void {
    const said = this.said;
    if (!said.hasSaid("staticBlocks")) {
      const blocks = staticBlockRoute(world).blocks;
      if (blocks.stats.blocks > 0 || blocks.waitingBlocks > 0) this.say("staticBlocks");
    }
    if (!said.hasSaid("hlodProxies")) {
      const decoded = hlodProxiesOf(world).decoded;
      for (let i = 0; i < decoded.length; i++) {
        if (decoded[i]) {
          this.say("hlodProxies");
          break;
        }
      }
    }
    if (!said.hasSaid("lodCrossfade") && Graphics.tier.lodCrossfade) {
      const groups = world._componentsOfType(LODGroup);
      for (let i = 0; i < groups.length; i++) {
        const group = groups[i]!;
        if (group.isActiveAndEnabled && group.fade === "crossfade") {
          this.say("lodCrossfade");
          break;
        }
      }
    }
  }

  /** Cameras drawing into a texture, and the passes the main view's post-processing and the tier ask for. */
  private cameras(world: World): void {
    let main: Camera | null = null;
    const cameras = world._componentsOfType(Camera);
    for (let i = 0; i < cameras.length; i++) {
      const camera = cameras[i]!;
      if (!camera.isActiveAndEnabled) continue;
      if (camera.targetTexture !== "") {
        this.say("renderTextures");
        continue;
      }
      if (!main || camera.depth < main.depth) main = camera;
    }
    if (!main) return;
    const component = main.node.getComponent(PostProcessing);
    const settings = component?.isActiveAndEnabled ? component : null;
    const tier = Graphics.tier;
    // What `resolvePostEffects` (`postEffects.ts`) gives the main view, without its allocations: each effect it turns on
    // runs the composer, as does its anti-aliasing when it is TAA, SMAA or FXAA (an orthographic camera takes SMAA for TAA).
    const passes = this.passes;
    clearPlannedPasses(passes);
    addPlannedPasses(passes, settings, this.passTierOf(tier));
    // Tone mapping and exposure are the core frame's own (task D11a′); every other effect is a later task's.
    if (passes.bloom || passes.sslf || passes.chromaticAberration || passes.autoExposure || passes.panini || (settings !== null && imageEffects(settings, tier))) this.say("post");
    if (passes.depthOfField) this.say("depthOfField");
    if (passes.motionBlur) this.say("motionBlur");
    if (passes.ambientOcclusion) this.say("ambientOcclusion");
    if (passes.ssr) this.say("ssr");
    if (passes.ssgi) this.say("ssgi");
    const antialias = main.projection === "orthographic" && tier.antialias === "taa" ? "smaa" : tier.antialias;
    if (antialias === "taa") {
      this.say("taa");
      if (tier.upscaling !== "nativeAA") this.say("upscaling");
    }
    if (antialias === "fxaa" || antialias === "smaa") this.say("fxaa");
  }

  /**
   * `tier` as `addPlannedPasses` should read it for one camera: without MSAA, under which it leaves out the lighting
   * passes (a view's graph keeps them per camera there) that `resolvePostEffects` still runs. Made again only when the
   * tier changes.
   */
  private passTierOf(tier: Readonly<QualityTier>): QualityTier {
    let passTier = this.passTier;
    if (tier !== this.passTierFrom || !passTier) {
      this.passTierFrom = tier;
      this.passTier = passTier = tier.antialias === "msaa" ? { ...tier, antialias: "off" } : (tier as QualityTier);
    }
    return passTier;
  }

  /** Passes the tier asks for whatever the World holds. */
  private tier(_world: World): void {
    const tier = Graphics.tier;
    if (tier.antialias === "msaa") this.say("msaa");
  }
}

/**
 * Whether enabled settings run, on `tier`, an image effect `addPlannedPasses` has no rule for: colour grading, a LUT,
 * the vignette or film grain. `resolvePostEffects`' own conditions (`postEffects.ts`: `grading`, `lut`, `vignette`,
 * `filmGrainOf`), read without making their values.
 */
function imageEffects(s: PostSettings, tier: Readonly<QualityTier>): boolean {
  if (!s.enabled || !tier.postProcessing) return false;
  if (s.brightness !== 0 || s.contrast !== 0 || s.saturation !== 0 || s.hue !== 0 || finiteOr(s.temperature, 0) !== 0 || finiteOr(s.tint, 0) !== 0) return true;
  if (s.lut && s.lutIntensity > 0) return true;
  if (s.vignette) return true;
  const grain = s.filmGrain;
  if (grain !== "fine" && grain !== "medium" && grain !== "large" && grain !== "custom") return false;
  if (grain === "custom" && !s.filmGrainTexture) return false;
  return finiteOr(s.filmGrainIntensity, FILM_GRAIN_DEFAULT_INTENSITY) > 0;
}

/** A finite number, else `fallback` (`postEffects.ts`' own reading of a field a settings object may lack). */
function finiteOr(n: number | undefined, fallback: number): number {
  return n !== undefined && Number.isFinite(n) ? n : fallback;
}

/**
 * Whether `r` draws a material change `worldRows.ts` does not read (see `WorldScan.renderers`): a property override,
 * or a slot drawing a Material that sets values.
 */
function overrides(r: MeshRenderer): boolean {
  if (r._materialProperties.size > 0 || r._slotMaterialProperties.size > 0) return true;
  const slots = r.materials.length;
  for (let slot = 0; slot <= slots; slot++) {
    const m = r._drawMaterial(slot);
    if (m !== null && !m._empty) return true;
  }
  return false;
}

/** Whether `world` holds an enabled component of `type`. */
function any(world: World, type: ComponentClass): boolean {
  const list = world._componentsOfType(type);
  for (let i = 0; i < list.length; i++) if (list[i]!.isActiveAndEnabled) return true;
  return false;
}
