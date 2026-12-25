/**
 * The `hair` built-in shader on Babylon's PBR material (ADR 0691 §3): a Myco material plugin (the shared base, ADR
 * 0225) that replaces each light's diffuse and specular with the hair lobes of `render/hairShading.ts` (Marschner-style
 * R, TRT and TT, and a Kajiya-style wrap diffuse), the environment's specular with the two highlights sampled along
 * their shifted reflections at their roughness, and the alpha test with a hashed one when TAA is on.
 *
 * Where the code goes (`pbrInjection.ts`, ADR 0222, and Babylon's named points):
 * - `CUSTOM_FRAGMENT_DEFINITIONS`: the KSL lobes in the material's language, the per-pixel globals the lighting reads
 *   (strand tangent, surface normal, shifts, roughness, transmission, rim tint, alpha cutoff) and the flow map;
 * - `CUSTOM_FRAGMENT_MAIN_BEGIN`: the alpha test's threshold (hashed from the world position and its screen
 *   derivative, salted per frame, and centred on the cutoff as cut-outs' is, `mycoHashedCut`; or the cutoff), read
 *   where Babylon tests alpha (`alphaTestCutoff`);
 * - `CUSTOM_FRAGMENT_BEFORE_LIGHTS`: the strand tangent (the flow map's direction in tangent space, or the mesh
 *   tangent), made perpendicular to the final normal, and the lobe parameters. A hair shader graph (the `hair` target)
 *   writes the same globals after this, at the same point (its plugin's priority is higher);
 * - `directDiffuse`, `directSpecular`: each light's lighting, in the unrolled and the clustered loops;
 * - `finalDiffuse`: the environment's specular, both lobes (under dynamic GI's gather, `MYCO_GI`, the gather's specular
 *   for both; its diffuse is the gather's through Babylon's irradiance, ADR 0784 §6).
 *
 * Babylon's anisotropy is switched on at strength 0 on hair materials: that gives every hair pixel Babylon's tangent
 * frame (`TBN`, from the mesh's tangents or its UVs) and an `anisotropicOut` whose normal the environment lookup bends.
 * The plugin lives only on hair materials (`setHair`), which `MYCO_HAIR` marks; it registers its class with Babylon so
 * a material's clone (a renderer's copy, ADR 0049) carries it.
 *
 * The depth prepass (ADR 0691 §3, `hairPrepass.ts`): each scene's hair (`HairScene`) records when hair last drew, so
 * the renderer runs the prepass only while hair is visible (`hairPrepassFrame`). The prepass draws hair's own material
 * with colour writes off, which Babylon compiles as its `DEPTHPREPASS` variant: the hair alpha test (the same hash and
 * per-frame salt) and nothing after it. Each submesh the prepass drew then draws in the camera's render pass without
 * writing depth (`hardBindForSubMesh`), so the default less-or-equal test keeps only the nearest hair layer, which is
 * shaded once.
 *
 * Not public API (ADR 0010).
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { RegisterClass } from "@babylonjs/core/Misc/typeStore.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { HairQuality } from "../../core/graphics";
import { HAIR_SHADING } from "../hairShading";
import { shaderSource } from "../shaderSource/shaderSource";
import { Graphics } from "../Graphics";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { pbrInjections, type PbrLanguage } from "./pbrInjection";
import type { SlotCode, SlotContribution } from "../feature/slots";
import { surfaceOf } from "../surfaceRules";
import { stampSurface } from "./queues";

/** A hair material's values (ADR 0691 §3), as the shader takes them: the rim tint linear. */
export interface HairParams {
  primaryShift: number;
  secondaryShift: number;
  primaryRoughness: number;
  secondaryRoughness: number;
  transmission: number;
  alphaCutoff: number;
  rimTint: readonly [number, number, number];
}

/** The plugin's name on a material. */
export const HAIR_PLUGIN = "MycoHair";

const DEFAULT_PARAMS: HairParams = { primaryShift: -0.1, secondaryShift: 0.1, primaryRoughness: 0.3, secondaryRoughness: 0.5, transmission: 0.5, alphaCutoff: 0.5, rimTint: [1, 1, 1] };

class HairDefines extends MaterialDefines {
  MYCO_HAIR = false;
  MYCO_HAIR_HASHED = false;
  MYCO_HAIR_FLOW = false;
}

/** Whether hair draws its hashed alpha test: when the tier's anti-aliasing is TAA, which resolves the noise (ADR 0685). */
const hashedAlpha = (): boolean => Graphics.tier.antialias === "taa";

/** The per-pixel values the lighting code reads: a private global each (the clustered loop has none of `main`'s locals). */
const GLOBALS = shaderSource(/* KSL */ `
GLOBAL(KV3, mycoHairT);
GLOBAL(KV3, mycoHairN);
GLOBAL(KV2, mycoHairShifts);
GLOBAL(KV2, mycoHairRough);
GLOBAL(KF, mycoHairTT);
GLOBAL(KV3, mycoHairRimTint);
GLOBAL(KF, mycoHairCut);
`);

const FLOW_SAMPLER = "mycoHairFlow";

/** Language-specific spellings of the glue. */
interface Glue {
  flowDeclaration: string;
  position: string;
  derivative: (p: string) => string;
  uniform: (name: string) => string;
  flowSample: string;
  mainUv: string;
  vec3: string;
}

const GLUE: Record<PbrLanguage, Glue> = {
  wgsl: {
    flowDeclaration: `var ${FLOW_SAMPLER}Sampler: sampler;\nvar ${FLOW_SAMPLER}: texture_2d<f32>;`,
    position: "fragmentInputs.vPositionW",
    derivative: (p) => `max(length(dpdx(${p})), length(dpdy(${p})))`,
    uniform: (name) => `uniforms.${name}`,
    flowSample: `textureSample(${FLOW_SAMPLER}, ${FLOW_SAMPLER}Sampler, fragmentInputs.vMainUV1).rg`,
    mainUv: "fragmentInputs.vMainUV1",
    vec3: "vec3f",
  },
  glsl: {
    flowDeclaration: `uniform sampler2D ${FLOW_SAMPLER};`,
    position: "vPositionW",
    derivative: (p) => `max(length(dFdx(${p})), length(dFdy(${p})))`,
    uniform: (name) => name,
    flowSample: `texture(${FLOW_SAMPLER}, vMainUV1).rg`,
    mainUv: "vMainUV1",
    vec3: "vec3",
  },
};

/** The definitions: the lobes, the globals and the flow map. */
const definitions = (language: PbrLanguage): string => {
  const g = GLUE[language];
  return [`#ifdef MYCO_HAIR_FLOW\n${g.flowDeclaration}\n#endif`, GLOBALS.text(language), HAIR_SHADING.text(language)].join("\n");
};

/** The alpha test's threshold, before Babylon's albedo block tests alpha: Babylon's cutoff, or hashed. */
const mainBegin = (language: PbrLanguage): string => {
  const g = GLUE[language];
  const decl = language === "wgsl" ? "let hairP: vec3f" : "vec3 hairP";
  return [
    "#ifdef ALPHATEST",
    "mycoHairCut = ALPHATESTVALUE;",
    "#if defined(MYCO_HAIR) && defined(MYCO_HAIR_HASHED)",
    `{\n${decl} = ${g.position};\nmycoHairCut = mycoHashedCut(mycoHashedThreshold(hairP, ${g.derivative("hairP")}, ${g.uniform("mycoHairTick")}.x), ALPHATESTVALUE);\n}`,
    "#endif",
    "#endif",
  ].join("\n");
};

/** The strand tangent and the lobe parameters, once the normal is final. */
const beforeLights = (language: PbrLanguage): string => {
  const g = GLUE[language];
  const wgsl = language === "wgsl";
  return [
    "#ifdef MYCO_HAIR",
    "{",
    wgsl ? "var hairT: vec3f = TBN[0];" : "vec3 hairT = TBN[0];",
    "#ifdef MYCO_HAIR_FLOW",
    wgsl ? `let hairFlow: vec2f = ${g.flowSample} * 2.0 - vec2f(1.0);` : `vec2 hairFlow = ${g.flowSample} * 2.0 - 1.0;`,
    `hairT = TBN * ${g.vec3}(hairFlow, 0.0);`,
    "#endif",
    "hairT = hairT - normalW * dot(normalW, hairT);",
    `mycoHairT = hairT * ${wgsl ? "inverseSqrt" : "inversesqrt"}(max(dot(hairT, hairT), 0.00000001));`,
    "mycoHairN = normalW;", // the clustered loop's function has no normalW of its own
    `mycoHairShifts = ${g.uniform("mycoHairLobes")}.xy;`,
    `mycoHairRough = ${g.uniform("mycoHairLobes")}.zw;`,
    `mycoHairTT = ${g.uniform("mycoHairParams")}.x;`,
    `mycoHairRimTint = ${g.uniform("mycoHairRim")}.rgb;`,
    "}",
    "#endif",
  ].join("\n");
};

/** Each light's diffuse and specular: the same text in both languages and both loops. */
const DIRECT_DIFFUSE = "#ifdef MYCO_HAIR\ninfo.diffuse = lightColor * (preInfo.attenuation * mycoHairDiffuse(mycoHairT, V, preInfo.L));\n#endif";
const DIRECT_SPECULAR = "#ifdef MYCO_HAIR\ninfo.specular = lightColor * preInfo.attenuation * mycoHairSpecular(mycoHairT, V, preInfo.L, surfaceAlbedo, mycoHairShifts, mycoHairRough, mycoHairTT * mycoHairBacklit(mycoHairN, preInfo.L), mycoHairRimTint);\n#endif";

/**
 * The environment's specular for both lobes, through Babylon's own `createReflectionCoords` (the lobe's tilted normal
 * in a copy of `anisotropicOut`) and `sampleReflectionTexture` (the lobe's roughness), in place of Babylon's radiance.
 */
function environment(language: PbrLanguage): string {
  const wgsl = language === "wgsl";
  const u = GLUE[language].uniform;
  const sample = (lobe: "R" | "TRT", shift: string, rough: string): string => {
    const coords = `hairCoords${lobe}`;
    const head = wgsl
      ? [`hairLobe.anisotropicNormal = mycoHairLobeNormal(mycoHairT, viewDirectionW, ${shift});`, `let ${coords} = createReflectionCoords(fragmentInputs.vPositionW, normalW, hairLobe);`, `let hairEnv${lobe}: vec3f = sampleReflectionTexture(convertRoughnessToAverageSlope(${rough}), uniforms.vReflectionMicrosurfaceInfos, uniforms.vReflectionInfos, uniforms.vReflectionColor`]
      : [`hairLobe.anisotropicNormal = mycoHairLobeNormal(mycoHairT, viewDirectionW, ${shift});`, `createReflectionCoords(vPositionW, normalW, hairLobe, hairCoords);`, `sampleReflectionTexture(convertRoughnessToAverageSlope(${rough}), vReflectionMicrosurfaceInfos, vReflectionInfos, vReflectionColor`];
    return [
      ...head,
      "#if defined(LODINREFLECTIONALPHA) && !defined(REFLECTIONMAP_SKYBOX)",
      ", NdotVUnclamped",
      "#endif",
      "#ifdef LINEARSPECULARREFLECTION",
      `, ${rough}`,
      "#endif",
      wgsl ? `, reflectionSampler, reflectionSamplerSampler, ${coords}` : ", reflectionSampler, hairCoords",
      "#ifndef LODBASEDMICROSFURACE",
      wgsl ? ", reflectionLowSampler, reflectionLowSamplerSampler, reflectionHighSampler, reflectionHighSamplerSampler" : ", reflectionSamplerLow, reflectionSamplerHigh",
      "#endif",
      "#ifdef REALTIME_FILTERING",
      `, ${u("vReflectionFilteringInfo")}`,
      "#endif",
      wgsl ? ").rgb;" : `, hairEnv${lobe});`,
    ].join("\n");
  };
  return [
    "#if defined(MYCO_HAIR) && defined(REFLECTION) && defined(ANISOTROPIC)",
    "{",
    wgsl ? "var hairLobe: anisotropicOutParams = anisotropicOut;" : "anisotropicOutParams hairLobe = anisotropicOut;",
    ...(wgsl ? [] : ["#ifdef REFLECTIONMAP_3D", "vec3 hairCoords;", "#else", "vec2 hairCoords;", "#endif", "vec4 hairEnvR;", "vec4 hairEnvTRT;"]),
    // ADR 0784 §6: under dynamic GI's gather both highlights read its specular (Babylon's radiance, which `giMaterial.ts`
    // replaced), not the environment's cube.
    "#ifdef MYCO_GI",
    wgsl ? "let hairEnvR: vec3f = reflectionOut.environmentRadiance.rgb;" : "hairEnvR = reflectionOut.environmentRadiance;",
    wgsl ? "let hairEnvTRT: vec3f = hairEnvR;" : "hairEnvTRT = hairEnvR;",
    "#else",
    sample("R", "mycoHairShifts.x", "mycoHairRough.x"),
    sample("TRT", "mycoHairShifts.y", "mycoHairRough.y"),
    "#endif",
    wgsl
      ? "finalRadianceScaled = (hairEnvR * mycoHairIblR(mycoHairT, viewDirectionW) + hairEnvTRT * mycoHairIblTRT(mycoHairT, viewDirectionW, surfaceAlbedo)) * uniforms.vLightingIntensity.z;"
      : "finalRadianceScaled = (hairEnvR.rgb * mycoHairIblR(mycoHairT, viewDirectionW) + hairEnvTRT.rgb * mycoHairIblTRT(mycoHairT, viewDirectionW, surfaceAlbedo)) * vLightingIntensity.z;",
    "}",
    "#endif",
  ].join("\n");
}

/**
 * The plugin's code as slots (ADR 0827 §6.2), but for the environment's specular, which `environment` builds and
 * `MycoHairPlugin.getCustomCode` adds: it samples the environment's cube along each lobe's own tilted normal, which the
 * lighting slots' context (`slots.ts`) has no term for (it gives the one radiance Babylon sampled along the surface's).
 */
const HAIR_SLOTS: readonly SlotCode[] = [
  { slot: "fragment.definitions", wgsl: definitions("wgsl"), glsl: definitions("glsl") },
  { slot: "fragment.begin", wgsl: mainBegin("wgsl"), glsl: mainBegin("glsl") },
  { slot: "fragment.beforeLights", wgsl: beforeLights("wgsl"), glsl: beforeLights("glsl") },
  { slot: "alphaTestCutoff", wgsl: "mycoHairCut" },
  { slot: "directDiffuse", wgsl: DIRECT_DIFFUSE, reads: ["color", "atten", "view_dir", "dir", "diffuse", "params"] },
  { slot: "directSpecular", wgsl: DIRECT_SPECULAR, reads: ["color", "atten", "view_dir", "dir", "albedo", "specular", "params"] },
];

// --- The scene's hair: visibility and the depth prepass ------------------------------------------------------------

/**
 * Whether a camera's frame has hair's depth prepass (ADR 0691 §3): `"none"` (no task: the scene has no hair, or the
 * tier's hair quality is low), `"idle"` (the task is built but skips this frame: no hair drew in the last frame) or
 * `"run"`.
 */
export type HairPrepass = "none" | "idle" | "run";

/** @internal One Babylon scene's hair (ADR 0691 §3): its hair materials, when hair last drew, and the prepass's record. */
export class HairScene {
  /** The materials drawing as hair: the prepass draws the meshes that use them. */
  readonly materials = new Set<Material>();
  /** The scene's frame id when a hair material last drew (`hardBindForSubMesh`). */
  drawnFrame = -1;
  /** The render pass id of the prepass drawing now (each camera's prepass sets its own before it draws). */
  prepassId = -1;
  /** The render pass id whose hair draws follow the prepass that last ran (-1 while a prepass draws). */
  colourPass = -1;
  /** The engine frame (`frameId`) the prepass last ran in: its marks count in that frame only. */
  prepassFrame = -1;
  /** Counts the prepass's runs: each submesh the prepass drew holds the count of the run it drew in. */
  run = 0;
  /** The run each submesh was last drawn in by the prepass. */
  readonly drawn = new WeakMap<SubMesh, number>();

  constructor(private readonly scene: Scene) {}

  /** Whether `mesh` draws with a hair material (a multi-material with one among its materials included). */
  isHair(mesh: AbstractMesh): boolean {
    const m = mesh.material;
    if (!m) return false;
    if (this.materials.has(m)) return true;
    const subs = (m as { subMaterials?: (Material | null)[] }).subMaterials;
    if (!subs) return false;
    for (let k = 0; k < subs.length; k++) {
      const sub = subs[k];
      if (sub && this.materials.has(sub)) return true;
    }
    return false;
  }

  /**
   * This frame's prepass (see `HairPrepass`) for a tier's hair quality: built while the scene has hair and the quality is
   * high, run while hair drew in the scene's last rendered frame (or, `warming`, while the warm-up draws, so its
   * draws compile the prepass's variant and pipelines). Allocates nothing.
   */
  frame(quality: HairQuality, warming: boolean): HairPrepass {
    if (quality === "low" || this.materials.size === 0) return "none";
    // Before this frame's `scene.render`, the frame id is the last rendered frame's; hair drawn then recorded it.
    return warming || this.drawnFrame >= this.scene.getFrameId() ? "run" : "idle";
  }
}

const scenes = new WeakMap<Scene, HairScene>();

/** @internal The scene's hair, made on first use. */
export function hairScene(scene: Scene): HairScene {
  let s = scenes.get(scene);
  if (!s) scenes.set(scene, (s = new HairScene(scene)));
  return s;
}

/**
 * @internal What the renderer hands `BabylonFrame.hairPrepass` before each frame (ADR 0691 §3; see `HairScene.frame`).
 * `"none"` for a scene that never had hair, without making anything.
 */
export function hairPrepassFrame(scene: Scene, quality: HairQuality, warming = false): HairPrepass {
  return scenes.get(scene)?.frame(quality, warming) ?? "none";
}

// --- The plugin -------------------------------------------------------------------------------------------------

/** @internal The hair shader's plugin on one PBR material. */
export class MycoHairPlugin extends MycoMaterialPlugin {
  private params: HairParams = { ...DEFAULT_PARAMS, rimTint: [...DEFAULT_PARAMS.rimTint] };
  private flow: BaseTexture | null = null;
  /** Whether the program compiled with the hashed alpha test (the tier's TAA can change under it). */
  private compiledHashed: boolean | null = null;
  private readonly hairs: HairScene;
  /** For `hardBindForSubMesh`, which Babylon calls on every draw (`bindForSubMesh` only when the material rebinds). */
  override registerForExtraEvents = true;
  /** The engine's depth-write state a draw without depth writes put aside, which the material's unbind restores. */
  private heldDepthWrite: boolean | null = null;

  constructor(material: Material) {
    super(material, HAIR_PLUGIN, 190, new HairDefines()); // before a hair graph's plugin (200), which overrides its globals
    this.hairs = hairScene(material.getScene());
    this.hairs.materials.add(material);
    this.register();
    material.onUnBindObservable.add(() => {
      if (this.heldDepthWrite === null) return;
      material.getScene().getEngine().setDepthWrite(this.heldDepthWrite);
      this.heldDepthWrite = null;
    });
  }

  override getClassName(): string {
    return "MycoHairPlugin";
  }

  /** The hair values, as the shader takes them. */
  get values(): Readonly<HairParams> {
    return this.params;
  }

  set values(p: HairParams) {
    this.params = { ...p, rimTint: [...p.rimTint] };
  }

  /**
   * Whether the material draws as hair. Babylon can't take a plugin off a material, so a material that stops being
   * hair keeps the plugin with `MYCO_HAIR` off: it then gives no code, and the alpha test is Babylon's own, or the
   * cut-out plugin's (ADR 0760 §2).
   */
  get hair(): boolean {
    return this.on;
  }

  set hair(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    if (on) this.hairs.materials.add(this._material);
    else {
      this.hairs.materials.delete(this._material);
    }
    this.markAllDefinesAsDirty();
  }

  private on = true;

  /** The flow map (strand direction in tangent space), or null for the mesh tangent. */
  get flowMap(): BaseTexture | null {
    return this.flow;
  }

  set flowMap(t: BaseTexture | null) {
    if (t === this.flow) return;
    const had = !!this.flow;
    this.flow = t;
    if (had !== !!t) this.markAllDefinesAsDirty();
  }

  override isReadyForSubMesh(): boolean {
    return !this.flow || this.flow.isReady();
  }

  override prepareDefinesBeforeAttributes(defines: MaterialDefines): void {
    if (this.flow) {
      defines._needUVs = true;
      defines["MAINUV1"] = true;
    }
  }

  override prepareDefines(defines: HairDefines): void {
    defines.MYCO_HAIR = this.on;
    defines.MYCO_HAIR_HASHED = this.compiledHashed = this.on && hashedAlpha();
    defines.MYCO_HAIR_FLOW = this.on && !!this.flow;
  }

  /**
   * Every draw: records that hair drew, and does the depth prepass's part (ADR 0691 §3). A draw in the prepass marks its
   * submesh with the prepass's run; in the render pass that follows, a submesh so marked draws without writing depth
   * (the engine's depth writes go off here and the material's unbind puts them back): the prepass already wrote hair's
   * depth, and with depth writes off the hardware can reject the hidden layers before shading them. Everywhere else
   * (other cameras' passes, the geometry pass, probes, a frame without the prepass) hair writes depth as before.
   *
   * The material's own `disableDepthWrite` is never touched: other passes read it between draws (the geometry pass
   * skips a material that doesn't write depth), and a flag left set by the render pass's last hair draw kept that hair
   * out of the next frame's geometry pass, so volumetric fog, reading its depth, fogged the hair as sky.
   */
  override hardBindForSubMesh(_ubo: UniformBuffer, scene: Scene, engine: AbstractEngine, subMesh: SubMesh): void {
    this.keptDraw(subMesh, scene, engine, false);
  }

  /**
   * The hard bind's work, also for a draw that isn't bound (ADR 0821, gap 27): a draw that keeps its values has depth
   * writes put off here as a bound one has; one played back holds the state it was recorded with, so it is played back
   * only while it is the same kind, 1 for a draw after the prepass drew its submesh, without depth writes.
   */
  override keptDraw(subMesh: SubMesh, scene: Scene, engine: AbstractEngine, playedBack: boolean): number {
    if (!this.on) return 0;
    const h = this.hairs;
    h.drawnFrame = scene.getFrameId();
    const pass = engine.currentRenderPassId;
    if (pass === h.prepassId) {
      h.drawn.set(subMesh, h.run);
      return 0;
    }
    if (pass !== h.colourPass || h.prepassFrame !== engine.frameId || h.drawn.get(subMesh) !== h.run) return 0;
    if (!playedBack && this.heldDepthWrite === null) {
      this.heldDepthWrite = engine.getDepthWrite();
      engine.setDepthWrite(false);
    }
    return 1;
  }

  override bindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine): void {
    // A tier change that switches TAA switches the alpha test: compile that variant next.
    if (this.compiledHashed !== null && this.compiledHashed !== (this.on && hashedAlpha())) this.markAllDefinesAsDirty();
    const p = this.params;
    ubo.updateFloat4("mycoHairLobes", p.primaryShift, p.secondaryShift, p.primaryRoughness, p.secondaryRoughness);
    ubo.updateFloat4("mycoHairParams", p.transmission, p.alphaCutoff, 0, 0);
    ubo.updateFloat4("mycoHairRim", p.rimTint[0], p.rimTint[1], p.rimTint[2], 0);
    ubo.updateFloat4("mycoHairTick", scene.getFrameId() % 256, 0, 0, 0);
    if (this.flow) ubo.setTexture(FLOW_SAMPLER, this.flow);
  }

  /**
   * ADR 0735: what a bind reads of the material. The tier's anti-aliasing is here because a bind is where a change of
   * it is noticed; the salt isn't, being the view's.
   */
  override keptValues(put: (value: unknown) => void): void {
    const p = this.params;
    put(this.on);
    put(hashedAlpha());
    put(p.primaryShift);
    put(p.secondaryShift);
    put(p.primaryRoughness);
    put(p.secondaryRoughness);
    put(p.transmission);
    put(p.alphaCutoff);
    put(p.rimTint[0]);
    put(p.rimTint[1]);
    put(p.rimTint[2]);
    put(this.flow);
    put(this.flow?._texture);
  }

  override getActiveTextures(active: BaseTexture[]): void {
    if (this.flow) active.push(this.flow);
  }

  override hasTexture(texture: BaseTexture): boolean {
    return texture === this.flow;
  }

  override dispose(forceDisposeTextures?: boolean): void {
    this.hairs.materials.delete(this._material);
    super.dispose(forceDisposeTextures);
  }

  override slotContribution(): SlotContribution {
    return {
      owner: this.name,
      uniforms: [
        { name: "mycoHairLobes", type: "vec4f" },
        { name: "mycoHairParams", type: "vec4f" },
        { name: "mycoHairRim", type: "vec4f" },
        // The hashed test's salt, new each frame: a value of the view, not of the material (`viewValues.ts`).
        { name: "mycoHairTick", type: "vec4f" },
      ],
      textures: [{ name: FLOW_SAMPLER, dim: "2d" }],
      slots: HAIR_SLOTS,
    };
  }

  /**
   * The contribution's code and the environment's specular (`HAIR_SLOTS`). A material that stopped being hair: no code, so
   * its alpha test is the cut-out plugin's again (ADR 0760 §2; the two would replace the same comparison). The points
   * stay named (empty): Babylon collects them only when a plugin is added, and a contribution has no form for a point
   * that is named and has no code.
   */
  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    const code = super.getCustomCode(shaderType, shaderLanguage);
    if (shaderType !== "fragment") return code;
    const language = shaderLanguage === ShaderLanguage.WGSL ? "wgsl" : "glsl";
    const all = { ...code, ...pbrInjections(language, "fragment", { finalDiffuse: environment(language) }) };
    if (!this.on) for (const point of Object.keys(all)) all[point] = "";
    return all;
  }

  /** A clone's plugin (Babylon's `_clonePlugins`) takes the values and shares the flow map. */
  override copyTo(plugin: MycoHairPlugin): void {
    plugin.values = this.params;
    plugin.flowMap = this.flow;
    plugin.hair = this.on;
  }

  override serialize(): ReturnType<MycoMaterialPlugin["serialize"]> {
    return { ...super.serialize(), hair: { ...this.params, rimTint: [...this.params.rimTint] }, hairOn: this.on };
  }

  override parse(source: { hair?: HairParams; hairOn?: boolean }, scene: Scene, rootUrl: string): void {
    super.parse(source, scene, rootUrl);
    if (source.hair) this.values = source.hair;
    if (source.hairOn !== undefined) this.hair = source.hairOn;
  }
}

// Babylon re-creates a material's plugins by class name when it clones the material (`Material._ParsePlugins`).
RegisterClass("BABYLON.MycoHairPlugin", MycoHairPlugin);

/** @internal The hair plugin on `m`, or null when `m` isn't a hair material. */
export function hairPlugin(m: Material): MycoHairPlugin | null {
  const p = m.pluginManager?.getPlugin<MycoHairPlugin>(HAIR_PLUGIN);
  return p instanceof MycoHairPlugin && p.hair ? p : null;
}

/** Hair's surface (ADR 0779 §3): cut out, as Godot's alpha scissor and Unreal's masked hair cards. */
const HAIR_SURFACE = surfaceOf("cutout");

/**
 * @internal Make `m` a hair material with `params` (adding the plugin the first time), or plain PBR again (null): the
 * PBR settings hair needs (alpha tested, from the albedo's alpha; dielectric; Babylon's anisotropy at strength 0 for its
 * tangent frame) are set here.
 */
export function setHair(m: PBRMaterial, params: HairParams | null): void {
  const existing = m.pluginManager?.getPlugin<MycoHairPlugin>(HAIR_PLUGIN) as MycoHairPlugin | null | undefined;
  if (!params) {
    if (existing?.hair) {
      existing.hair = false;
      m.anisotropy.isEnabled = false;
      m.isVertexOutputInvariant = false;
    }
    return;
  }
  const plugin = existing ?? new MycoHairPlugin(m);
  plugin.hair = true;
  plugin.values = params;
  m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
  stampSurface(m, HAIR_SURFACE); // ADR 0779 §3: hair is cut out (its material's priority is stamped over it by the caller)
  m.alphaCutOff = params.alphaCutoff;
  m.useAlphaFromAlbedoTexture = true;
  m.metallic = 0;
  m.roughness = params.primaryRoughness;
  m.anisotropy.isEnabled = true;
  m.anisotropy.intensity = 0;
  // The render pass tests hair against the depth its prepass wrote (`DEPTHPREPASS`, another program): positions must
  // come out bit for bit the same in both (WGSL `@invariant`, GLSL `invariant gl_Position`), or wherever the render pass
  // lands a hair a hair's breadth behind its own prepass depth it fails the test and the sky shows through as a pale
  // film, worst at grazing angles. Unreal's masked prepass does the same.
  m.isVertexOutputInvariant = true;
}

/** @internal A hair material's flow map. */
export function setHairFlowMap(m: PBRMaterial, tex: BaseTexture | null): void {
  const p = hairPlugin(m);
  if (p) p.flowMap = tex;
}
