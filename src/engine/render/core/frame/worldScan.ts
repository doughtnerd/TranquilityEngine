/**
 * @internal The World's scan for what the core frame cannot draw yet (ADR 0834 decision 2; `core-frame.md` §2; task F2):
 * the things a World holds that no render feature owns (the engine's own components: lights and their shadows, the
 * environment, fog, probes, lens flares, post-processing, cameras drawing into textures, crowds) and the passes the
 * quality tier and the main view's post-processing ask for. Each one found is said once through the surface's
 * {@link CannotDraw} (`cannotDraw.ts`'s rows). What render features draw is said by the render host
 * (`CoreRenderHost.ts`), not here.
 *
 * **Cost.** A key once said is never looked for again, and the scan stops when every key it can say has been said. It
 * looks at the World's components and the tier on its first sync and then every {@link SCAN_EVERY} syncs (a thing added
 * later, or a tier changed, is said within half a second at 60 frames a second). A scan walks the components of each
 * type it reads once and allocates nothing but what `resolvePostEffects` makes for the main view.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { World } from "../../../core/World";
import { Camera } from "../../camera";
import { Environment, Fog, FogVolume, IndoorFog, LensFlare, Light, ParticleSystem, PlanarReflectionProbe, PostProcessing, ReflectionProbe } from "../../components";
import { crowdFramesOf } from "../../crowds/frames";
import { Graphics } from "../../Graphics";
import { resolvePostEffects } from "../../postEffects";
import type { ComponentClass } from "../../renderFeatures";
import type { CannotDraw } from "./cannotDraw";

/** Syncs between two scans of the World's components. */
export const SCAN_EVERY = 30;

/** Every key the scan can say: when all are said, it stops. */
const KEYS = [
  "sunShadows",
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
  "msaa",
  "taa",
  "fxaa",
  "upscaling",
  "ambientOcclusion",
  "ssr",
  "ssgi",
  "halfResParticles",
] as const;

/** A sky asset as the environment map: the Sky plugin's drawer draws it (the `sky` row), not the environment's decode. */
const SKY_ASSET = /\.sky\.json$/i;

/** One surface's scan: see the file's header. */
export class WorldScan {
  private syncs = 0;
  private done = false;

  constructor(private readonly said: CannotDraw) {}

  /** The surface's sync of `world`: looks for what it holds when a scan is due. */
  sync(world: World): void {
    if (this.done) return;
    const due = this.syncs++ % SCAN_EVERY === 0;
    if (!due) return;
    this.lights(world);
    this.environment(world);
    this.cameras(world);
    this.tier(world);
    const said = this.said;
    if (KEYS.every((k) => said.hasSaid(k))) this.done = true;
  }

  private say(key: (typeof KEYS)[number]): void {
    this.said.warnOnce(key);
  }

  private lights(world: World): void {
    const tier = Graphics.tier;
    const shadows = tier.shadows !== "off";
    for (const light of world._componentsOfType(Light)) {
      if (!light.isActiveAndEnabled) continue;
      const type = light.type;
      const casts = shadows && light.castShadows && (type === "directional" || type === "point" || type === "spot");
      if (casts && type === "directional") {
        this.say("sunShadows");
        if (tier.virtualShadows) this.say("virtualShadows");
      }
      if (casts && type !== "directional") this.say("localShadows");
      if (light.contactShadows && tier.contactShadows && type !== "ambient") this.say("contactShadows");
      if (type === "point" || type === "spot") {
        this.say("localLights");
        if (tier.manyLights !== "off") this.say("manyLights");
      }
      if (type === "area" || light.cookie !== "" || light.iesProfile !== "") this.say("areaLights");
    }
  }

  private environment(world: World): void {
    for (const env of world._componentsOfType(Environment)) {
      if (env.isActiveAndEnabled && env.map !== "" && !SKY_ASSET.test(env.map)) this.say("environmentMap");
    }
    for (const fog of world._componentsOfType(Fog)) {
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

  /** Cameras drawing into a texture, and the passes the main view's post-processing and the tier ask for. */
  private cameras(world: World): void {
    let main: Camera | null = null;
    for (const camera of world._componentsOfType(Camera)) {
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
    const effects = resolvePostEffects(settings, tier, main.projection === "orthographic").composer;
    if (!effects) return;
    // Tone mapping and exposure are the core frame's own (task D11a′); every other effect is a later task's.
    if (effects.bloom || effects.colorGrading || effects.lut || effects.vignette || effects.chromaticAberration || effects.autoExposure || effects.panini || effects.filmGrain || effects.sslf) this.say("post");
    if (effects.depthOfField) this.say("depthOfField");
    if (effects.motionBlur) this.say("motionBlur");
    if (effects.ambientOcclusion) this.say("ambientOcclusion");
    if (effects.ssr) this.say("ssr");
    if (effects.ssgi) this.say("ssgi");
    if (effects.antialias === "taa") {
      this.say("taa");
      if (tier.upscaling !== "nativeAA") this.say("upscaling");
    }
    if (effects.antialias === "fxaa" || effects.antialias === "smaa") this.say("fxaa");
  }

  /** Passes the tier asks for whatever the World holds. */
  private tier(_world: World): void {
    const tier = Graphics.tier;
    if (tier.antialias === "msaa") this.say("msaa");
  }
}

/** Whether `world` holds an enabled component of `type`. */
function any(world: World, type: ComponentClass): boolean {
  const list = world._componentsOfType(type);
  for (let i = 0; i < list.length; i++) if (list[i]!.isActiveAndEnabled) return true;
  return false;
}
