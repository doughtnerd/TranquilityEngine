/**
 * Sampling light probe volumes in Babylon's PBR materials (ADR 0687 §1). Where a point lies inside a volume, the
 * material's diffuse ambient light (Babylon's environment irradiance: the scene environment's or a reflection probe's
 * spherical harmonics) is replaced by the volume's L1 SH, trilinearly interpolated between probes, looked up a little
 * along the normal against leaks, and faded to the environment across the volume's `blendDistance` inside its faces.
 * Up to `PROBE_VOLUMES_PER_VIEW` volumes, smallest first: the first that holds a point wins, fading to the next, then
 * to the environment. Specular is untouched.
 *
 * The code goes at the `irradiance` point (`pbrInjection.ts`, ADR 0222), just after `finalIrradiance` takes the
 * environment's irradiance and before energy conservation, albedo and ambient occlusion scale it. Each volume is one
 * RGBA16F 3D texture (the three channels' slabs side by side, `render/probeVolume/pack.ts`) and three vec4s
 * (`render/probeVolume/selection.ts`). The volumes are the scene's, chosen once a frame for the main view
 * (`setProbeVolumes`); every PBR material binds the same ones. `MYCO_PV1`…`MYCO_PV4` compile in as many as the scene
 * has (at most 4), so a scene without volumes runs plain PBR, and changing how many recompiles lit materials once.
 *
 * The plugin is registered for every PBR material made once this module loads (`RegisterMaterialPlugin`), and
 * `attachProbeVolumes` adds it to a scene's existing ones (the feature loads lazily, after some were made).
 *
 * ADR 0784 §7 (T47): while the volumes are dynamic GI's world probes (`setProbeVolumeSource`), a material that isn't
 * gathered by GI's screen pass (`MYCO_GI`: blended surfaces, and every surface at `low`) also scales its reflection
 * (the scene environment's or its probe's, blended with a neighbour by `probeBlend.ts` before this point) by the world
 * probes' irradiance over the cube's own spherical harmonics, both in the reflected direction
 * (`probeVolume/normalisation.ts`), so a capture darkens when the lights go out. Outside every volume the lookup falls
 * back to the cube's own irradiance and the scale is 1.
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRBaseMaterial } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture3D } from "@babylonjs/core/Materials/Textures/rawTexture3D.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { PROBE_NORMALISE_GLSL, PROBE_NORMALISE_WGSL } from "../probeVolume/normalisation";
import { PROBE_VOLUME_VEC4S, PROBE_VOLUMES_PER_VIEW, type ProbeVolumeSource } from "../probeVolume/selection";
import { drawsGeometryOnly } from "./geometryOnly";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { pbrInjections } from "./pbrInjection";

/** A scene's volumes as the shaders read them: how many (0–4), their packed vec4s and their textures. */
interface ProbeVolumesState {
  count: number;
  readonly data: Float32Array;
  readonly textures: (BaseTexture | null)[];
  /** What a slot past `count` binds: no volume (`bindForSubMesh`). */
  empty: RawTexture3D | null;
}

const states = new WeakMap<Scene, ProbeVolumesState>();

/** The sampler of volume slot `i`. */
const sampler = (i: number): string => `mycoPV${i}`;
const DEFINE = (i: number): string => `MYCO_PV${i + 1}`;
/** The WGSL sampler every volume is read through: the first volume's, bound from its texture (`declarations`). */
const SHARED_SAMPLER = `${sampler(0)}Sampler`;

/**
 * @internal Set a scene's volumes for this frame: `count` of them (already chosen and ordered, at most 4), their vec4s
 * (`writeVolumeUniforms`) and textures. Changing the count marks the scene's materials dirty so they compile that many.
 */
export function setProbeVolumes(scene: Scene, count: number, data: Float32Array, textures: readonly BaseTexture[]): void {
  let s = states.get(scene);
  if (!s) states.set(scene, (s = { count: 0, data: new Float32Array(PROBE_VOLUMES_PER_VIEW * PROBE_VOLUME_VEC4S * 4), textures: [null, null, null, null], empty: null }));
  const n = Math.max(0, Math.min(PROBE_VOLUMES_PER_VIEW, count));
  s.data.set(data.subarray(0, s.data.length));
  for (let i = n; i < PROBE_VOLUMES_PER_VIEW; i++) s.data.set(EMPTY_SLOT, i * PROBE_VOLUME_VEC4S * 4);
  for (let i = 0; i < PROBE_VOLUMES_PER_VIEW; i++) s.textures[i] = i < n ? textures[i]! : null;
  if (s.count !== n) {
    s.count = n;
    scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag: compile in as many volumes as there are now
  }
}

/**
 * A slot with no volume: a box of negative size, which holds no point (its weight is 0 everywhere, so the blend passes
 * through it), read from any live volume texture (the first volume's, or a black one when there's none). A draw compiled for more volumes than the scene has now (until it compiles
 * again: the count marks every material dirty, but a draw in flight, or one Babylon hasn't asked again yet, still has the
 * old effect) binds it in the slots past the count, and shades as it will once it has compiled. Without it those slots
 * bound nothing, or what was there: when dynamic GI stopped, its disposed clipmaps, which fail every submit that uses
 * them, so the whole frame drew black.
 */
const EMPTY_SLOT = new Float32Array([0, 0, 0, 0, -1, -1, -1, 0, 1, 1, 1, 0]);

function emptyVolume(scene: Scene, s: ProbeVolumesState): RawTexture3D {
  if (!s.empty || s.empty.getScene() !== scene) {
    s.empty = new RawTexture3D(new Uint8Array(4), 1, 1, 1, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
    s.empty.wrapU = s.empty.wrapV = s.empty.wrapR = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    s.empty.name = "myco.probeVolumeNone";
  }
  return s.empty;
}

/**
 * @internal The scene's volumes this frame as `setProbeVolumes` left them (null: never set): how many, their vec4s and
 * textures. Volumetric fog's media pass (ADR 0728) lights its froxels' ambient from the same volumes.
 */
export function sceneProbeVolumes(scene: Scene): Readonly<{ count: number; data: Float32Array; textures: readonly (BaseTexture | null)[] }> | null {
  return states.get(scene) ?? null;
}

const sources = new WeakMap<Scene, ProbeVolumeSource<BaseTexture>>();

/**
 * @internal ADR 0784 §5 (T28): where a scene's probe volumes come from. Null (the default): `baked`, the scene's
 * `LightProbeVolume` components. Dynamic GI sets its world-probe clipmaps (`kind: "dynamic"`) while it runs and null
 * when it stops; the light probe volume feature (`probeVolumes.ts`) chooses from the source in force each frame, so
 * every reader of `sceneProbeVolumes` (materials, water, particles, fog) follows with no change of its own.
 */
export function setProbeVolumeSource(scene: Scene, source: ProbeVolumeSource<BaseTexture> | null): void {
  const was = sources.get(scene)?.kind === "dynamic";
  if (source) sources.set(scene, source);
  else sources.delete(scene);
  // The reflections' normalisation (`MYCO_PV_NORMALISE`) follows a dynamic source: recompile when it comes or goes.
  if ((source?.kind === "dynamic") !== was) scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/** @internal The scene's dynamic probe-volume source (`setProbeVolumeSource`), or null for its baked volumes. */
export function probeVolumeSource(scene: Scene): ProbeVolumeSource<BaseTexture> | null {
  return sources.get(scene) ?? null;
}

/** How many volumes the scene's materials sample now. */
export function probeVolumeCount(scene: Scene): number {
  return states.get(scene)?.count ?? 0;
}

class ProbeVolumeDefines extends MaterialDefines {
  MYCO_PV1 = false;
  MYCO_PV2 = false;
  MYCO_PV3 = false;
  MYCO_PV4 = false;
  MYCO_PV_NORMALISE = false;
}

/**
 * A lightmapped mesh (ADR 0690 §7) takes none of it, its samplers included: its lightmap holds the irradiance, and on
 * WebGPU every declared sampler counts against the 16 a stage may have (a lightmapped, shadowed, area-lit material in a
 * volume declared 17 and its pipeline failed).
 *
 * In WGSL the volumes share the first one's sampler: every volume's texture, baked (`probeVolumes.ts`) or GI's world
 * probes (`giWorldTask.ts`), is sampled bilinearly and clamped, so one sampler reads them all, as Unreal reads its
 * screen and volume textures through shared samplers. Four GI clipmaps took four of a stage's 16, and a blended,
 * shadowed, area-lit glass in them declared 18 and failed.
 */
const declarations = (wgsl: boolean): string => {
  let out = "";
  for (let i = 0; i < PROBE_VOLUMES_PER_VIEW; i++) {
    out += `#if defined(${DEFINE(i)}) && !defined(MYCO_LIGHTMAP) && !defined(MYCO_GI)\n`;
    out += wgsl ? `${i === 0 ? `var ${SHARED_SAMPLER}: sampler;\n` : ""}var ${sampler(i)}: texture_3d<f32>;\n` : `uniform highp sampler3D ${sampler(i)};\n`;
    out += "#endif\n";
  }
  return out;
};

/** One volume's weight (w) and irradiance (rgb) at `p` with normal `n`. `i` is its slot (three vec4s each). */
const SAMPLE_WGSL = /* wgsl */ `
fn mycoPVSample(t: texture_3d<f32>, s: sampler, i: i32, p: vec3f, n: vec3f) -> vec4f {
  let a = uniforms.mycoProbeVolumes[i * 3];
  let b = uniforms.mycoProbeVolumes[i * 3 + 1];
  let c = uniforms.mycoProbeVolumes[i * 3 + 2];
  let d = min(p - a.xyz, a.xyz + b.xyz - p);
  let edge = min(min(d.x, d.y), d.z);
  let w = select(select(0.0, 1.0, edge >= 0.0), clamp(edge / max(a.w, 1e-4), 0.0, 1.0), a.w > 0.0);
  let g = clamp((p + n * b.w - a.xyz) / b.xyz, vec3f(0.0), vec3f(1.0)) * (c.xyz - vec3f(1.0));
  let uvw = (g + vec3f(0.5)) / vec3f(3.0 * c.x, c.y, c.z);
  let third = 1.0 / 3.0;
  let sh = vec4f(1.0, n);
  let e = vec3f(
    dot(textureSampleLevel(t, s, uvw, 0.0), sh),
    dot(textureSampleLevel(t, s, uvw + vec3f(third, 0.0, 0.0), 0.0), sh),
    dot(textureSampleLevel(t, s, uvw + vec3f(2.0 * third, 0.0, 0.0), 0.0), sh));
  return vec4f(max(e, vec3f(0.0)) * c.w, w);
}
`;

const SAMPLE_GLSL = /* glsl */ `
vec4 mycoPVSample(highp sampler3D t, int i, vec3 p, vec3 n) {
  vec4 a = mycoProbeVolumes[i * 3];
  vec4 b = mycoProbeVolumes[i * 3 + 1];
  vec4 c = mycoProbeVolumes[i * 3 + 2];
  vec3 d = min(p - a.xyz, a.xyz + b.xyz - p);
  float edge = min(min(d.x, d.y), d.z);
  float w = a.w > 0.0 ? clamp(edge / a.w, 0.0, 1.0) : (edge >= 0.0 ? 1.0 : 0.0);
  vec3 g = clamp((p + n * b.w - a.xyz) / b.xyz, 0.0, 1.0) * (c.xyz - 1.0);
  vec3 uvw = (g + 0.5) / vec3(3.0 * c.x, c.y, c.z);
  float third = 1.0 / 3.0;
  vec4 sh = vec4(1.0, n);
  vec3 e = vec3(
    dot(textureLod(t, uvw, 0.0), sh),
    dot(textureLod(t, uvw + vec3(third, 0.0, 0.0), 0.0), sh),
    dot(textureLod(t, uvw + vec3(2.0 * third, 0.0, 0.0), 0.0), sh));
  return vec4(max(e, vec3(0.0)) * c.w, w);
}
`;

/** The blend over the volumes compiled in: the first holding the point wins, fading to the next, then to `environment`. */
function blend(wgsl: boolean): string {
  let body = "";
  for (let i = 0; i < PROBE_VOLUMES_PER_VIEW; i++) {
    const call = wgsl ? `mycoPVSample(${sampler(i)}, ${SHARED_SAMPLER}, ${i}, p, n)` : `mycoPVSample(${sampler(i)}, ${i}, p, n)`;
    body += `#ifdef ${DEFINE(i)}\n  s = ${call};\n  sum += left * s.w * s.rgb;\n  left *= 1.0 - s.w;\n#endif\n`;
  }
  return wgsl
    ? `fn mycoProbeIrradiance(environment: vec3f, p: vec3f, n: vec3f) -> vec3f {\n  var sum = vec3f(0.0);\n  var left = 1.0;\n  var s: vec4f;\n${body}  return sum + left * environment;\n}\n`
    : `vec3 mycoProbeIrradiance(vec3 environment, vec3 p, vec3 n) {\n  vec3 sum = vec3(0.0);\n  float left = 1.0;\n  vec4 s;\n${body}  return sum + left * environment;\n}\n`;
}

/** Where the reflection's normalisation compiles in: the volumes are GI's, the cube has its spherical harmonics in the fragment. */
const NORMALISED = "defined(MYCO_PV_NORMALISE) && defined(MYCO_PV1) && !defined(MYCO_LIGHTMAP) && !defined(MYCO_GI) && defined(REFLECTION) && defined(REFLECTIONMAP_3D) && defined(USESPHERICALFROMREFLECTIONMAP) && !defined(REALTIME_FILTERING)";

const definitions = (wgsl: boolean): string =>
  `${declarations(wgsl)}#if defined(MYCO_PV1) && !defined(MYCO_LIGHTMAP) && !defined(MYCO_GI)\n${wgsl ? SAMPLE_WGSL : SAMPLE_GLSL}${blend(wgsl)}#endif\n` +
  `#if ${NORMALISED}\n${wgsl ? PROBE_NORMALISE_WGSL : PROBE_NORMALISE_GLSL}#endif\n`;

/**
 * ADR 0784 §7 (T47): the reflection scaled by the world probes' irradiance over the cube's, in the reflected direction
 * taken into the cube's space as Babylon takes the normal for its irradiance (`pbrBlockReflection`), with the cube's
 * colour and intensity. The world-probe lookup falls back to the cube's irradiance outside the volumes (scale 1).
 */
const NORMALISE_WGSL = /* wgsl */ `#if ${NORMALISED}
{
  let mycoR = reflect(-viewDirectionW, normalW);
  var mycoCubeDir = (uniforms.reflectionMatrix * vec4f(mycoR, 0.0)).xyz;
#ifdef REFLECTIONMAP_OPPOSITEZ
  mycoCubeDir.z *= -1.0;
#endif
#ifdef INVERTCUBICMAP
  mycoCubeDir.y *= -1.0;
#endif
  let mycoCubeIrr = computeEnvironmentIrradiance(mycoCubeDir) * uniforms.vReflectionColor.rgb * uniforms.vReflectionInfos.x;
  let mycoScale = mycoProbeNormalise(mycoProbeIrradiance(mycoCubeIrr, fragmentInputs.vPositionW, mycoR), mycoCubeIrr);
  reflectionOut.environmentRadiance = vec4f(reflectionOut.environmentRadiance.rgb * mycoScale, reflectionOut.environmentRadiance.a);
}
#endif`;

const NORMALISE_GLSL = /* glsl */ `#if ${NORMALISED}
{
  vec3 mycoR = reflect(-viewDirectionW, normalW);
  vec3 mycoCubeDir = (reflectionMatrix * vec4(mycoR, 0.0)).xyz;
#ifdef REFLECTIONMAP_OPPOSITEZ
  mycoCubeDir.z *= -1.0;
#endif
#ifdef INVERTCUBICMAP
  mycoCubeDir.y *= -1.0;
#endif
  vec3 mycoCubeIrr = computeEnvironmentIrradiance(mycoCubeDir) * vReflectionColor.rgb * vReflectionInfos.x;
  float mycoScale = mycoProbeNormalise(mycoProbeIrradiance(mycoCubeIrr, vPositionW, mycoR), mycoCubeIrr);
  reflectionOut.environmentRadiance = vec4(reflectionOut.environmentRadiance.rgb * mycoScale, reflectionOut.environmentRadiance.a);
}
#endif`;

/** At the `irradiance` point: the volumes' irradiance in place of the environment's; not on lightmapped meshes, whose lightmap holds it (ADR 0690 §7). */
const APPLY_WGSL = `#if defined(MYCO_PV1) && !defined(MYCO_LIGHTMAP) && !defined(MYCO_GI)\nfinalIrradiance = mycoProbeIrradiance(finalIrradiance, fragmentInputs.vPositionW, normalW);\n#endif\n${NORMALISE_WGSL}`;
const APPLY_GLSL = `#if defined(MYCO_PV1) && !defined(MYCO_LIGHTMAP) && !defined(MYCO_GI)\nfinalIrradiance = mycoProbeIrradiance(finalIrradiance, vPositionW, normalW);\n#endif\n${NORMALISE_GLSL}`;

/** @internal Light probe volumes on one PBR material. */
export class MycoProbeVolumePlugin extends MycoMaterialPlugin {
  constructor(material: PBRBaseMaterial) {
    super(material, "MycoProbeVolumes", 205, new ProbeVolumeDefines());
    this.register();
  }

  override getClassName(): string {
    return "MycoProbeVolumePlugin";
  }

  /** It binds the view's values only (ADR 0735). */
  override keptValues(): void {}

  override isReadyForSubMesh(): boolean {
    const s = states.get(this._material.getScene());
    if (!s) return true;
    for (let i = 0; i < s.count; i++) if (s.textures[i] && !s.textures[i]!.isReady()) return false;
    return true;
  }

  override prepareDefines(defines: ProbeVolumeDefines, scene: Scene): void {
    const n = drawsGeometryOnly(scene) ? 0 : (states.get(scene)?.count ?? 0);
    defines.MYCO_PV1 = n >= 1;
    defines.MYCO_PV2 = n >= 2;
    defines.MYCO_PV3 = n >= 3;
    defines.MYCO_PV4 = n >= 4;
    defines.MYCO_PV_NORMALISE = n >= 1 && sources.get(scene)?.kind === "dynamic";
  }

  override fragmentTextures(defines: MaterialDefines): number {
    const d = defines as unknown as Record<string, unknown>;
    if (d.MYCO_LIGHTMAP) return 0; // a lightmapped draw declares no volume (`declarations`)
    let n = 0;
    for (let i = 0; i < PROBE_VOLUMES_PER_VIEW; i++) if (d[DEFINE(i)]) n++;
    return n;
  }

  override getSamplers(samplers: string[]): void {
    for (let i = 0; i < PROBE_VOLUMES_PER_VIEW; i++) samplers.push(sampler(i));
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string; arraySize?: number }[]; fragment: string } {
    return { ubo: [{ name: "mycoProbeVolumes", size: 4, type: "vec4", arraySize: PROBE_VOLUMES_PER_VIEW * PROBE_VOLUME_VEC4S }], fragment: "" };
  }

  /** Every slot the draw's effect compiled in: the scene's volumes, then no volume (`EMPTY_SLOT`) in the rest. */
  override bindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh): void {
    const s = states.get(scene);
    const d = subMesh?.materialDefines as unknown as Record<string, unknown> | null;
    if (!s || !d?.[DEFINE(0)] || drawsGeometryOnly(scene)) return;
    ubo.updateFloatArray("mycoProbeVolumes", s.data);
    for (let i = 0; i < PROBE_VOLUMES_PER_VIEW && d[DEFINE(i)]; i++) {
      ubo.setTexture(sampler(i), (i < s.count ? s.textures[i] : null) ?? (s.count > 0 ? s.textures[0] : null) ?? emptyVolume(scene, s));
    }
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: definitions(wgsl),
      ...pbrInjections(wgsl ? "wgsl" : "glsl", "fragment", { irradiance: wgsl ? APPLY_WGSL : APPLY_GLSL }, { layer: 1 }), // ADR 0222; layer 1: the lightmap plugin is at layer 0 of the same point
    };
  }
}

const isPbr = (material: Material): material is PBRBaseMaterial => material instanceof PBRBaseMaterial;

/** @internal Give the scene's existing PBR materials the plugin (those made from now on get it when they're made). */
export function attachProbeVolumes(scene: Scene): void {
  for (const m of scene.materials) {
    if (isPbr(m) && !m.pluginManager?.getPlugin("MycoProbeVolumes")) new MycoProbeVolumePlugin(m);
  }
}

// Every PBR material made after this module loads carries the plugin (dormant until a scene has volumes).
const registerProbeVolumes = (): void => RegisterMaterialPlugin("MycoProbeVolumes", (material: Material) => (isPbr(material) ? new MycoProbeVolumePlugin(material) : null));
registerProbeVolumes();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerProbeVolumes);
