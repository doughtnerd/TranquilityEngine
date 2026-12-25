/**
 * Planar reflection receivers on the Babylon backend (ADR 0785 §1.3–1.4): every PBR material carries this plugin, which
 * compiles in while the scene has planar reflection probes (`setPlanarReceivers`, the planar feature) and the draw is lit
 * (`receiveLighting`: not the sky, not a decal). Turning it on or off recompiles lit materials once; which probes a camera
 * has, and where their views sit in its atlas, are uniforms.
 *
 * - **Where it reads:** at the `probeReflection` point (`pbrInjection.ts`, layer 1, after the probe blend), once Babylon
 *   has sampled the reflection probe or the environment into `reflectionOut.environmentRadiance`. The pixel's rule is
 *   `PLANAR_SAMPLE_KSL` (`render/planarSample.ts`): the slab, `maxRoughness`, the facing test, the nearest plane, and
 *   the mip from roughness. Where it takes a probe the planar texel replaces the radiance, weighted by the edge fade and
 *   the texel's coverage (alpha: where the view drew nothing the probe or environment stays). So outside every slab, and
 *   beyond a view's edge, the receiver keeps what Babylon (and the probe blend) gave it, as §1.3's fallback asks; SSR,
 *   later in the frame, still replaces it where it hits.
 * - **Which views:** each camera's (`planarReceiverView`, filled by `planarReflections.ts` every frame before the graph
 *   runs): the probe count, the packed probes and the atlas. A draw finds the camera drawing it (`scene.activeCamera`);
 *   a camera without one, a planar view's own camera included (no recursion, §1.2), reads none and binds a placeholder.
 * - **Needs `REFLECTION`:** the code sits inside Babylon's reflection block, so a material with no environment or probe
 *   to reflect has no planar reflection either (the environment is the fallback the planar texel is mixed over).
 * - **Water** (`water.ts`) is a PBR material with ripples in its normal: it takes the probe like any receiver, its bent
 *   normal offsetting the read (§1.3). Its own surface is left out of the views (`leaveOutOfPlanarViews`), so its waves
 *   don't reflect into themselves.
 *
 * Not public API (ADR 0010).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { PlanarReflectionProbe } from "../components";
import { PLANAR_ATLAS, PLANAR_INFO_UNIFORM, PLANAR_MAX_PROBES, PLANAR_PROBES_UNIFORM, PLANAR_SAMPLE_KSL, PLANAR_VEC4S } from "../planarSample";
import type { RenderFeatureSpec } from "../renderFeatures";
import { compiledWith } from "./effectDefines";
import { drawsGeometryOnly } from "./geometryOnly";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { pbrInjections } from "./pbrInjection";
import { drawTakesPart, queueOfDraw } from "./queues";
import type { SlotContribution } from "../feature/slots";

/**
 * @internal The planar views' render feature (`planarReflections.ts`, lazy: loaded once the World has a
 * `PlanarReflectionProbe`). Here, beside the receivers every PBR material carries, so the renderer names it without
 * loading the views.
 */
export const PLANAR_SPEC: RenderFeatureSpec = { name: "planarReflections", phase: "capture", types: [PlanarReflectionProbe], lazy: true };

/** @internal What a camera's receivers read this frame (kept and refilled: nothing allocated per frame). */
export interface PlanarReceiverView {
  /** Probes in `data` (0 to `PLANAR_MAX_PROBES`). */
  count: number;
  /** `mycoPlanar`'s values (`packPlanarProbe`). */
  readonly data: Float32Array;
  /** The atlas's size in pixels. */
  width: number;
  height: number;
  /** The atlas, or null before it exists (the placeholder is bound). */
  texture: BaseTexture | null;
}

interface PlanarState {
  /** The planar feature has probes. */
  on: boolean;
  /** The warm-up draws content with a probe (ADR 0698): the receivers compile their variant, reading the placeholder. */
  warming: boolean;
  readonly views: Map<Camera, PlanarReceiverView>;
  placeholder: RawTexture | null;
}

const states = new WeakMap<Scene, PlanarState>();

function stateOf(scene: Scene): PlanarState {
  let s = states.get(scene);
  if (!s) states.set(scene, (s = { on: false, warming: false, views: new Map(), placeholder: null }));
  return s;
}

/**
 * @internal The planar feature: whether `scene` has planar reflection probes. Going from none to some, or back, marks the
 * scene's materials dirty so they compile the plugin in or out.
 */
export function setPlanarReceivers(scene: Scene, on: boolean): void {
  const s = stateOf(scene);
  if (s.on === on) return;
  const was = s.on || s.warming;
  s.on = on;
  if (!on) s.views.clear();
  if (was !== (s.on || s.warming)) scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/**
 * @internal ADR 0698, ADR 0785 §1.3: while the warm-up draws content that has a planar probe, the receivers compile in
 * (reading the placeholder: nothing shows), so the probe's first frame finds every lit material's variant made, as
 * Unreal's PSO precaching covers the permutations a level's content selects. Off again once the warm-up is done.
 */
export function warmPlanarReceivers(scene: Scene, warming: boolean): void {
  const s = stateOf(scene);
  if (s.warming === warming) return;
  const was = s.on || s.warming;
  s.warming = warming;
  if (was !== (s.on || s.warming)) scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/** @internal The kept record `camera`'s receivers read, made on first ask (the planar feature fills it every frame). */
export function planarReceiverView(scene: Scene, camera: Camera): PlanarReceiverView {
  const s = stateOf(scene);
  let v = s.views.get(camera);
  if (!v) s.views.set(camera, (v = { count: 0, data: new Float32Array(PLANAR_MAX_PROBES * PLANAR_VEC4S * 4), width: 1, height: 1, texture: null }));
  return v;
}

/** @internal `camera` no longer has planar views (its graph dropped them, or it is gone). */
export function dropPlanarReceiverView(scene: Scene, camera: Camera): void {
  states.get(scene)?.views.delete(camera);
}

/** Meshes the mirrored views never draw (`leaveOutOfPlanarViews`). */
const leftOut = new WeakSet<AbstractMesh>();

/** @internal Never draw `mesh` in a planar view (a water surface: its waves would reflect into it). */
export function leaveOutOfPlanarViews(mesh: AbstractMesh): void {
  leftOut.add(mesh);
}

/** @internal Whether planar views draw `mesh`. */
export function drawsInPlanarViews(mesh: AbstractMesh): boolean {
  return !leftOut.has(mesh);
}

/** A transparent texel: no planar data, for draws whose camera has no views. */
function placeholder(scene: Scene, s: PlanarState): RawTexture {
  if (!s.placeholder || s.placeholder.getScene() !== scene) {
    s.placeholder = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
    s.placeholder.name = "myco.planarNone";
  }
  return s.placeholder;
}

class PlanarDefines extends MaterialDefines {
  MYCO_PLANAR = false;
}

const ON = "#if defined(MYCO_PLANAR) && defined(REFLECTION)";

/** The atlas's declaration (the uniform buffer declares the uniforms, not the sampler), then the lookup. */
const definitions = (wgsl: boolean): string =>
  `#ifdef MYCO_PLANAR\n` +
  (wgsl ? `var ${PLANAR_ATLAS}Sampler: sampler;\nvar ${PLANAR_ATLAS}: texture_2d<f32>;\n` : `uniform sampler2D ${PLANAR_ATLAS};\n`) +
  PLANAR_SAMPLE_KSL.text(wgsl ? "wgsl" : "glsl", { declarations: "omit" }) +
  `\n#endif\n`;

/**
 * The read, after Babylon's reflection: the Gaussian at the lookup's UV and mip (four taps, `mycoPlanarTap`), un-premultiplied by its coverage (the mips
 * average covered and empty texels) and scaled by the probe's intensity, mixed over the radiance by the edge fade times
 * the coverage.
 */
const WGSL = `${ON}
{
  let mycoPl = mycoPlanarLookup(fragmentInputs.vPositionW, normalW, scene.vEyePosition.xyz, reflectivityOut.roughness);
  if (mycoPl.w > 0.0) {
    let mycoT0 = mycoPlanarTap(mycoPl, -1.0, -1.0);
    let mycoT1 = mycoPlanarTap(mycoPl, 1.0, -1.0);
    let mycoT2 = mycoPlanarTap(mycoPl, -1.0, 1.0);
    let mycoT3 = mycoPlanarTap(mycoPl, 1.0, 1.0);
    let mycoPc = 0.25 * (textureSampleLevel(${PLANAR_ATLAS}, ${PLANAR_ATLAS}Sampler, mycoT0.xy, mycoT0.z) + textureSampleLevel(${PLANAR_ATLAS}, ${PLANAR_ATLAS}Sampler, mycoT1.xy, mycoT1.z) + textureSampleLevel(${PLANAR_ATLAS}, ${PLANAR_ATLAS}Sampler, mycoT2.xy, mycoT2.z) + textureSampleLevel(${PLANAR_ATLAS}, ${PLANAR_ATLAS}Sampler, mycoT3.xy, mycoT3.z));
    let mycoPr = mycoPc.rgb / max(mycoPc.a, 1e-4) * mycoPlanarGain;
    reflectionOut.environmentRadiance = vec4f(mix(reflectionOut.environmentRadiance.rgb, mycoPr, mycoPl.w * clamp(mycoPc.a, 0.0, 1.0)), reflectionOut.environmentRadiance.a);
  }
}
#endif`;

const GLSL = `${ON}
{
  vec4 mycoPl = mycoPlanarLookup(vPositionW, normalW, vEyePosition.xyz, reflectivityOut.roughness);
  if (mycoPl.w > 0.0) {
    vec3 mycoT0 = mycoPlanarTap(mycoPl, -1.0, -1.0);
    vec3 mycoT1 = mycoPlanarTap(mycoPl, 1.0, -1.0);
    vec3 mycoT2 = mycoPlanarTap(mycoPl, -1.0, 1.0);
    vec3 mycoT3 = mycoPlanarTap(mycoPl, 1.0, 1.0);
    vec4 mycoPc = 0.25 * (textureLod(${PLANAR_ATLAS}, mycoT0.xy, mycoT0.z) + textureLod(${PLANAR_ATLAS}, mycoT1.xy, mycoT1.z) + textureLod(${PLANAR_ATLAS}, mycoT2.xy, mycoT2.z) + textureLod(${PLANAR_ATLAS}, mycoT3.xy, mycoT3.z));
    vec3 mycoPr = mycoPc.rgb / max(mycoPc.a, 1e-4) * mycoPlanarGain;
    reflectionOut.environmentRadiance.rgb = mix(reflectionOut.environmentRadiance.rgb, mycoPr, mycoPl.w * clamp(mycoPc.a, 0.0, 1.0));
  }
}
#endif`;

/** @internal Planar reflections on one PBR material (ADR 0785 §1.3). */
export class MycoPlanarReceiverPlugin extends MycoMaterialPlugin {
  constructor(material: PBRMaterial) {
    super(material, "MycoPlanarReceiver", 250, new PlanarDefines());
    this.registerForExtraEvents = true; // `hardBindForSubMesh`, at every draw
    this.register();
  }

  override getClassName(): string {
    return "MycoPlanarReceiverPlugin";
  }

  /** It binds the view's values only (ADR 0735). */
  override keptValues(): void {}

  override prepareDefines(defines: PlanarDefines, scene: Scene, mesh: AbstractMesh): void {
    const material = this._material;
    const s = states.get(scene);
    defines.MYCO_PLANAR = !!(s?.on || s?.warming) && !drawsGeometryOnly(scene) && drawTakesPart(mesh, material, "receiveLighting") && queueOfDraw(mesh, material) !== "decal";
  }

  override fragmentTextures(defines: MaterialDefines): number {
    return (defines as unknown as Record<string, unknown>).MYCO_PLANAR ? 1 : 0;
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string; arraySize?: number }[]; fragment: string } {
    return {
      ubo: [
        { name: PLANAR_INFO_UNIFORM, size: 4, type: "vec4" },
        { name: PLANAR_PROBES_UNIFORM, size: 4, type: "vec4", arraySize: PLANAR_MAX_PROBES * PLANAR_VEC4S },
      ],
      fragment: "",
    };
  }

  /** The camera's probes (none for a camera without views: a planar view's own included). */
  override bindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh): void {
    if (!compiledWith(subMesh?.effect, "MYCO_PLANAR")) return;
    const camera = scene.activeCamera;
    const v = camera ? states.get(scene)?.views.get(camera) : undefined;
    const count = v && v.texture ? v.count : 0;
    ubo.updateFloat4(PLANAR_INFO_UNIFORM, count, v ? 1 / v.width : 1, v ? 1 / v.height : 1, 0);
    if (count > 0) ubo.updateFloatArray(PLANAR_PROBES_UNIFORM, v!.data);
  }

  /** The atlas at every draw (Babylon calls this only with `registerForExtraEvents`): the camera's, or the placeholder. */
  override hardBindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh): void {
    if (!compiledWith(subMesh.effect, "MYCO_PLANAR")) return;
    const s = stateOf(scene);
    const camera = scene.activeCamera;
    const v = camera ? s.views.get(camera) : undefined;
    ubo.setTexture(PLANAR_ATLAS, v?.texture ?? placeholder(scene, s));
  }

  /**
   * The atlas and its definitions (ADR 0827 §6.2). The uniforms stay in `getUniforms`: the probes' is an array, which a
   * contribution's uniform cannot be yet.
   */
  override slotContribution(): SlotContribution {
    return {
      owner: this.name,
      textures: [{ name: PLANAR_ATLAS, dim: "2d" }],
      slots: [{ slot: "fragment.definitions", wgsl: definitions(true), glsl: definitions(false) }],
    };
  }

  /**
   * The contribution's code, and the read the contribution cannot carry yet: the `probeReflection` slot (`slots.ts`) gives
   * its code the position, normal, roughness and radiance, but the lookup also reads the camera's position
   * (`vEyePosition`), which the G-buffer's `view_dir` (a direction) and the slot's context do not hold.
   */
  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    const code = super.getCustomCode(shaderType, shaderLanguage);
    if (shaderType !== "fragment") return code;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    // Layer 1: after the probe blend's code at the same point (ADR 0222), so the planar texel goes over the blend.
    return { ...code, ...pbrInjections(wgsl ? "wgsl" : "glsl", "fragment", { probeReflection: wgsl ? WGSL : GLSL }, { layer: 1 }) };
  }
}

// Every PBR material made after this module loads carries the plugin (dormant until a scene has planar probes).
const registerPlanarReceiver = (): void => RegisterMaterialPlugin("MycoPlanarReceiver", (material: Material) => (material instanceof PBRMaterial ? new MycoPlanarReceiverPlugin(material) : null));
registerPlanarReceiver();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerPlanarReceiver);
