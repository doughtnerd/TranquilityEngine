/**
 * Cut-out edges by anti-aliasing mode (ADR 0760 §2): one PBR plugin, `MycoCutout`, on alpha-tested ("mask") materials,
 * built-in and model surfaces alike, that sets the threshold of Babylon's alpha test (the `alphaTestCutoff` point of
 * `pbrInjection.ts`) by the tier's anti-aliasing (`Graphics.tier.antialias`):
 *
 * - **TAA: hashed.** The threshold is hashed per pixel (`mycoHashedThreshold`, the shared chunk `hashedAlpha.ts`, stable
 *   on the surface, salted per frame) and centred on the cutoff: a pixel whose alpha is at the cutoff draws half the
 *   frames, one at 1 always, one at 0 never, so TAA resolves the edge to a soft, anti-aliased one.
 * - **MSAA: alpha to coverage.** The test passes everything; the alpha written is sharpened by its own screen
 *   derivative, `(a − cutoff) / max(fwidth(a), 1e-4) + 0.5`, a one-pixel ramp at the cutoff, and the hardware turns it into
 *   a sample mask (Babylon's `setAlphaToCoverage`, set for the draw in `hardBindForSubMesh`/`bindKept`, put back at
 *   `unbind`). Only while the target is multisampled (`currentSampleCount > 1`, a uniform the shader reads): a probe or a
 *   single-sampled target keeps the plain test, where coverage would do nothing.
 *
 * The salt and whether alpha covers (`mycoCutoutParams`) are values of the view, not of the material: one copy a pass,
 * written by the view's first draw (`viewValues.ts`), so a cut-out draw is kept and played back like any other.
 * - **Off, SMAA, FXAA: plain.** The test at the cutoff (the post filters smooth what they can).
 *
 * Shadow maps and depth passes draw their own shaders (Babylon's), which test at the cutoff, with the same
 * coverage-preserving mips (`cutoutTextures.ts`).
 *
 * Where the code goes: `CUSTOM_FRAGMENT_DEFINITIONS` (the threshold's globals and functions),
 * `CUSTOM_FRAGMENT_MAIN_BEGIN` (the pixel's hash and the threshold, before Babylon's albedo block tests alpha),
 * `alphaTestCutoff` (the test reads the threshold, and records the alpha it tests), `CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR`
 * (alpha to coverage's alpha).
 *
 * Shader graphs clip in their own code, after the graph's alpha, at a cutoff that can vary per pixel (`graphMaterial.ts`):
 * their material has the plugin in `clip` mode (`setCutout(m, true, "clip")`, define `MYCO_CUTOUT_CLIP`), which puts
 * the hash at the start of `main` and alpha to coverage's alpha before the colour is written, and the graph's clip is
 * `cutoutClipCode`: the same threshold at the graph's cutoff, then the discard. One edge, one hash, for both.
 *
 * Hair keeps its own test (ADR 0691 §3): while a material is hair (the hair plugin on) this one gives no code and the
 * plain edge (the two would put their thresholds at the same point); once the hair plugin is off, the material's next
 * program has this plugin's code again. The plugin registers its class with Babylon so a material's clone carries it.
 * Not public API (ADR 0010).
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import type { PBRBaseMaterial } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { RegisterClass } from "@babylonjs/core/Misc/typeStore.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { Graphics } from "../Graphics";
import { HASHED_ALPHA } from "../hashedAlpha";
import { shaderSource } from "../shaderSource/shaderSource";
import { hairPlugin } from "./hairMaterial";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import type { PbrLanguage } from "./pbrInjection";
import type { SlotCode, SlotContribution } from "../feature/slots";

/** The plugin's name on a material. */
export const CUTOUT_PLUGIN = "MycoCutout";

/** How a cut-out edge draws: hashed (TAA), alpha to coverage (MSAA) or the plain test. */
export type CutoutEdge = "hashed" | "coverage" | "plain";

/** The edge for the tier's anti-aliasing. */
export const cutoutEdge = (): CutoutEdge => {
  const aa = Graphics.tier.antialias;
  return aa === "taa" ? "hashed" : aa === "msaa" ? "coverage" : "plain";
};

class CutoutDefines extends MaterialDefines {
  MYCO_CUTOUT = false;
  MYCO_CUTOUT_HASHED = false;
  MYCO_CUTOUT_A2C = false;
  MYCO_CUTOUT_CLIP = false;
}

/**
 * The threshold's globals (the threshold, the alpha tested, the cutoff it is centred on, the pixel's hash), the test's
 * hook (it records the alpha it tests, for alpha to coverage) and the hashed threshold centred on the cutoff: a hash `h`
 * uniform over (0, 1] becomes a threshold below the cutoff for h < ½ and above it for h > ½, so the share of frames a
 * pixel draws rises from 0 at alpha 0 through ½ at the cutoff to 1 at 1.
 */
const DEFINITIONS = shaderSource(
  HASHED_ALPHA,
  /* KSL */ `
GLOBAL(KF, mycoCutoutCut);
GLOBAL(KF, mycoCutoutAlpha);
GLOBAL(KF, mycoCutoutAt);
GLOBAL(KF, mycoCutoutHash);

FN(KF, mycoCutoutTest, KF a) {
  mycoCutoutAlpha = a;
  return mycoCutoutCut;
}
`,
);

/** Language-specific spellings. */
const GLUE: Record<PbrLanguage, { position: string; derivative: (p: string) => string; params: string; decl: string }> = {
  wgsl: { position: "fragmentInputs.vPositionW", derivative: (p) => `max(length(dpdx(${p})), length(dpdy(${p})))`, params: "uniforms.mycoCutoutParams", decl: "let cutoutP: vec3f" },
  glsl: { position: "vPositionW", derivative: (p) => `max(length(dFdx(${p})), length(dFdy(${p})))`, params: "mycoCutoutParams", decl: "vec3 cutoutP" },
};

/** The pixel's hash while hashed, at the start of `main` (the derivatives need uniform control flow). */
const hashCode = (language: PbrLanguage): string => {
  const g = GLUE[language];
  return ["#ifdef MYCO_CUTOUT_HASHED", `{\n${g.decl} = ${g.position};\nmycoCutoutHash = mycoHashedThreshold(cutoutP, ${g.derivative("cutoutP")}, ${g.params}.x);\n}`, "#endif"].join("\n");
};

/** The threshold for a cutoff (an expression, evaluated once): the cutoff, hashed around it, or nothing (alpha to coverage). */
const thresholdCode = (language: PbrLanguage, cutoff: string): string =>
  [
    `mycoCutoutAt = ${cutoff};`,
    "mycoCutoutCut = mycoCutoutAt;",
    "#ifdef MYCO_CUTOUT_HASHED",
    "mycoCutoutCut = mycoHashedCut(mycoCutoutHash, mycoCutoutAt);",
    "#endif",
    "#ifdef MYCO_CUTOUT_A2C",
    `if (${GLUE[language].params}.y > 0.5) {\nmycoCutoutCut = 0.0;\n}`,
    "#endif",
  ].join("\n");

/** Babylon's alpha test: the threshold at its cutoff, before its albedo block tests alpha. */
const mainBegin = (language: PbrLanguage): string => ["#ifdef ALPHATEST", hashCode(language), thresholdCode(language, "ALPHATESTVALUE"), "#endif"].join("\n");

/**
 * Alpha to coverage's alpha: the tested alpha as a one-pixel ramp at the cutoff (the colour's alpha is 1 after the test).
 * `when` is the condition its code compiles under.
 */
const beforeFragColor = (language: PbrLanguage, when: string): string => {
  const g = GLUE[language];
  const decl = language === "wgsl" ? "let cutoutWidth: f32" : "float cutoutWidth";
  return [
    `#if ${when}`,
    "{",
    `${decl} = max(fwidth(mycoCutoutAlpha), 0.0001);`,
    `if (${g.params}.y > 0.5) {\nfinalColor.a = clamp((mycoCutoutAlpha - mycoCutoutAt) / cutoutWidth + 0.5, 0.0, 1.0);\n}`,
    "}",
    "#endif",
  ].join("\n");
};

/** How a material's alpha is tested: Babylon's alpha test (`ALPHATEST`), or a clip in the material's own code (a graph's). */
export type CutoutTest = "babylon" | "clip";

/** The plugin's code as slots (ADR 0827 §6.2), where the material tests alpha as `test` says. */
function cutoutSlots(test: CutoutTest): SlotCode[] {
  const definitions: SlotCode = { slot: "fragment.definitions", wgsl: DEFINITIONS.text("wgsl"), glsl: DEFINITIONS.text("glsl") };
  if (test === "clip") {
    return [
      definitions,
      { slot: "fragment.begin", wgsl: hashCode("wgsl"), glsl: hashCode("glsl") },
      { slot: "fragment.beforeOutput", wgsl: beforeFragColor("wgsl", "defined(MYCO_CUTOUT_A2C)"), glsl: beforeFragColor("glsl", "defined(MYCO_CUTOUT_A2C)") },
    ];
  }
  return [
    definitions,
    { slot: "fragment.begin", wgsl: mainBegin("wgsl"), glsl: mainBegin("glsl") },
    { slot: "fragment.beforeOutput", wgsl: beforeFragColor("wgsl", "defined(ALPHATEST) && defined(MYCO_CUTOUT_A2C)"), glsl: beforeFragColor("glsl", "defined(ALPHATEST) && defined(MYCO_CUTOUT_A2C)") },
    { slot: "alphaTestCutoff", wgsl: "mycoCutoutTest(alpha)" },
  ];
}

/**
 * A clip in a material's own code (a shader graph's Alpha Clip) by the cut-out edge, after `alpha` is set: the
 * threshold at `cutoff` (an expression in `language`), and the pixel discarded below it. The material has the plugin
 * in `clip` mode (`setCutout(m, true, "clip")`), whose globals and defines it reads.
 */
export function cutoutClipCode(language: PbrLanguage, cutoff: string): string {
  return ["{", thresholdCode(language, cutoff), "mycoCutoutAlpha = alpha;", "if (alpha < mycoCutoutCut) { discard; }", "}"].join("\n");
}

/** The engine's alpha to coverage switch (Babylon's WebGL2 and WebGPU extensions) and its current target's sample count. */
interface CoverageEngine {
  setAlphaToCoverage?(enable: boolean): void;
  readonly currentSampleCount?: number;
}

/** @internal The cut-out edge's plugin on one PBR material. */
export class MycoCutoutPlugin extends MycoMaterialPlugin {
  private on = true;
  /** Where the material tests alpha: Babylon's test, or its own code's clip (`cutoutClipCode`). */
  private where: CutoutTest = "babylon";
  /** The edge the program compiled with (the tier's anti-aliasing can change under it). */
  private compiled: CutoutEdge | null = null;
  /** Whether this draw switched alpha to coverage on, for `unbind` to switch it off. */
  private covering = false;
  /** For `hardBindForSubMesh`, which Babylon calls on every draw. */
  override registerForExtraEvents = true;

  constructor(material: Material) {
    super(material, CUTOUT_PLUGIN, 180, new CutoutDefines());
    material.onUnBindObservable.add(() => {
      if (!this.covering) return;
      this.covering = false;
      (material.getScene().getEngine() as unknown as CoverageEngine).setAlphaToCoverage?.(false);
    });
    this.register();
  }

  override getClassName(): string {
    return "MycoCutoutPlugin";
  }

  /**
   * Whether the material is cut out. Babylon can't take a plugin off a material, so a material that stops being one
   * keeps the plugin with `MYCO_CUTOUT` off: its threshold is then Babylon's cutoff, as without it.
   */
  get cutout(): boolean {
    return this.on;
  }

  set cutout(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.markAllDefinesAsDirty();
  }

  /** Where the material tests alpha (`clip`: its own code clips, with `cutoutClipCode`). */
  get test(): CutoutTest {
    return this.where;
  }

  set test(test: CutoutTest) {
    if (test === this.where) return;
    this.where = test;
    this.markAllDefinesAsDirty();
  }

  /** Whether the material is hair now: hair tests alpha with its own threshold at the same point (ADR 0691 §3). */
  private hair(): boolean {
    return hairPlugin(this._material) !== null;
  }

  /** The edge: the tier's while cut out and not hair, else the plain test. */
  private edge(): CutoutEdge {
    return this.on && !this.hair() ? cutoutEdge() : "plain";
  }

  override prepareDefines(defines: CutoutDefines): void {
    const edge = (this.compiled = this.edge());
    defines.MYCO_CUTOUT = this.on;
    defines.MYCO_CUTOUT_HASHED = edge === "hashed";
    defines.MYCO_CUTOUT_A2C = edge === "coverage";
    defines.MYCO_CUTOUT_CLIP = this.where === "clip";
  }

  /** Whether this draw covers by alpha: compiled for it, and drawing into a multisampled target. */
  private covers(engine: AbstractEngine): boolean {
    return this.compiled === "coverage" && ((engine as unknown as CoverageEngine).currentSampleCount ?? 1) > 1;
  }

  private cover(engine: AbstractEngine): void {
    (engine as unknown as CoverageEngine).setAlphaToCoverage?.(true);
    this.covering = true;
  }

  /**
   * Every draw bound in full: the per-frame salt and whether alpha covers, and alpha to coverage on for the draw when it
   * does. Both are the same for every draw of a pass, so `mycoCutoutParams` is a value of the view (`viewValues.ts`):
   * the view's first draw writes it and the others read that copy, kept or played back (ADR 0735, 0737).
   */
  override hardBindForSubMesh(ubo: UniformBuffer, scene: Scene, engine: AbstractEngine): void {
    // A tier change that switches the anti-aliasing switches the edge: compile that variant next.
    if (this.compiled !== null && this.compiled !== this.edge()) this.markAllDefinesAsDirty();
    const covers = this.covers(engine);
    ubo.updateFloat4("mycoCutoutParams", scene.getFrameId() % 256, covers ? 1 : 0, 0, 0);
    if (covers) this.cover(engine);
  }

  /**
   * ADR 0735: what a bind reads of the material: the edge, and whether alpha covers (engine state a draw sets). The
   * salt isn't here: it is the view's, new each frame, and a cut-out draw that named it was bound again in every pass
   * of every frame (ADR 0821, gap 25).
   */
  override keptValues(put: (value: unknown) => void, subMesh: SubMesh): void {
    put(this.compiled);
    put(this.covers(subMesh.getMesh().getScene().getEngine()));
  }

  override bindKept(_ubo: UniformBuffer, _scene: Scene, engine: AbstractEngine): void {
    if (this.covers(engine)) this.cover(engine);
  }

  override slotContribution(): SlotContribution {
    return { owner: this.name, uniforms: [{ name: "mycoCutoutParams", type: "vec4f" }], slots: cutoutSlots(this.where) };
  }

  /**
   * The contribution's code, but none while the material is hair. Hair tests alpha with its own threshold at the same
   * point (ADR 0691 §3). The points stay named (empty), because Babylon collects a material's points only when a plugin is
   * added: a material that stops being hair gets the code again in the program it compiles next. A contribution has no
   * form for a point that is named and has no code.
   */
  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    const code = super.getCustomCode(shaderType, shaderLanguage);
    if (code && this.hair()) for (const point of Object.keys(code)) code[point] = "";
    return code;
  }

  /** A clone's plugin (Babylon's `_clonePlugins`) takes whether it is cut out, and where it tests. */
  override copyTo(plugin: MycoCutoutPlugin): void {
    plugin.cutout = this.on;
    plugin.test = this.where;
  }

  override serialize(): ReturnType<MycoMaterialPlugin["serialize"]> {
    return { ...super.serialize(), cutoutOn: this.on, cutoutTest: this.where };
  }

  override parse(source: { cutoutOn?: boolean; cutoutTest?: CutoutTest }, scene: Scene, rootUrl: string): void {
    super.parse(source, scene, rootUrl);
    if (source.cutoutOn !== undefined) this.cutout = source.cutoutOn;
    if (source.cutoutTest !== undefined) this.test = source.cutoutTest;
  }
}

// Babylon re-creates a material's plugins by class name when it clones the material (`Material._ParsePlugins`).
RegisterClass("BABYLON.MycoCutoutPlugin", MycoCutoutPlugin);

/** @internal The cut-out plugin on `m` while it is cut out, else null. */
export function cutoutPlugin(m: Material): MycoCutoutPlugin | null {
  const p = m.pluginManager?.getPlugin<MycoCutoutPlugin>(CUTOUT_PLUGIN);
  return p instanceof MycoCutoutPlugin && p.cutout ? p : null;
}

/**
 * @internal Give an alpha-tested material its cut-out edge (ADR 0760 §2), adding the plugin the first time, or take it
 * away (`false`: the plugin stays, off). `test` says where the material tests alpha: Babylon's alpha test, or a clip
 * in its own code (a shader graph's, which then clips with `cutoutClipCode`).
 */
export function setCutout(m: PBRBaseMaterial, on: boolean, test: CutoutTest = "babylon"): void {
  const existing = m.pluginManager?.getPlugin<MycoCutoutPlugin>(CUTOUT_PLUGIN) as MycoCutoutPlugin | null | undefined;
  if (!on) {
    if (existing) existing.cutout = false;
    return;
  }
  const plugin = existing ?? new MycoCutoutPlugin(m);
  plugin.cutout = true;
  plugin.test = test;
}
