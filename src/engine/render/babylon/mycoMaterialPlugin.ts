/**
 * The base of the engine's Babylon material plugins whose code depends on their own fields (ADR 0225):
 * graph materials, water, probe blending, sprite UVs, height fog, soft particles and kernel particles.
 *
 * Babylon's `MaterialPluginBase` constructor registers a plugin with its material, and registering asks
 * the plugin for its code and defines (`getCustomCode`, `collectDefines`), before a subclass's
 * constructor has set the fields that code reads. So these plugins tell the base constructor not to
 * register, and register once their fields are set. This class owns that: a subclass calls `super`
 * with its name, priority and defines, sets its fields, then calls `register()` last. It also declares
 * the shader languages a plugin supports: Babylon's two, WGSL and GLSL, unless the subclass narrows it.
 *
 * A plugin's shader code is a `SlotContribution` (ADR 0827 §6.2), data the core's composer reads too: a subclass gives
 * it in `slotContribution()`, and this class hands Babylon its entries (`getCustomCode`, through `slotInjections`),
 * its uniforms and its samplers, unless the subclass overrides those itself. `register()` refuses a contribution the
 * composer's lint fails (a lighting slot reading what the slot does not provide). What a contribution cannot carry yet
 * stays in a subclass's own `getCustomCode` (calling `super.getCustomCode` for the rest), `getUniforms` (uniforms that
 * differ by language, arrays, GLSL declarations) and `prepareDefines`: lighting code that reads what no lighting slot provides, and points that are named
 * and given no code while a plugin is off.
 *
 * Not public API (ADR 0010): Babylon never appears in the engine's public types.
 */
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { SlotContribution } from "../feature/slots";
import { lintContribution } from "../feature/slotRegistry";
import { slotInjections, slotUniforms } from "./slotInjection";

/** @internal A Babylon material plugin registered after its subclass's fields are set. */
export abstract class MycoMaterialPlugin extends MaterialPluginBase {
  /**
   * `defines` are the plugin's defines and their defaults (Babylon caches compiled programs by defines,
   * so a plugin whose code varies per instance gives each variant one of its own).
   */
  protected constructor(material: Material, name: string, priority: number, defines: { [name: string]: unknown }) {
    super(material, name, priority, defines, false);
  }

  /**
   * Adds the plugin to its material's plugin manager and switches it on. Call it once, last in the
   * subclass constructor: Babylon reads the plugin's code and defines here, so its fields must be set.
   */
  protected register(): void {
    const contribution = this.slotContribution?.();
    const faults = contribution ? lintContribution(contribution) : [];
    if (faults.length > 0) throw new Error(`The shader composer refuses the plugin "${this.name}": ${faults.join("; ")}`);
    this._pluginManager._addPlugin(this);
    this._enable(true);
  }

  /**
   * The plugin's shader code as slots (ADR 0827 §6.2), asked for whenever Babylon asks for the code (at registration,
   * then once a stage each time an effect is built), so it may read the plugin's fields as `getCustomCode` did.
   */
  slotContribution?(): SlotContribution;

  /** The contribution's code, as Babylon's points take it (`slotInjections`); none without a contribution. */
  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [pointName: string]: string } | null {
    const contribution = this.slotContribution?.();
    if (!contribution || (shaderType !== "vertex" && shaderType !== "fragment")) return null;
    return slotInjections(contribution, shaderType, shaderLanguage === ShaderLanguage.WGSL ? "wgsl" : "glsl");
  }

  /** The contribution's uniforms, in its order (Babylon declares them in the material's uniform block). */
  override getUniforms(_shaderLanguage?: ShaderLanguage): ReturnType<MaterialPluginBase["getUniforms"]> {
    const contribution = this.slotContribution?.();
    return contribution?.uniforms ? { ubo: slotUniforms(contribution) } : {};
  }

  /** The contribution's textures' samplers. */
  override getSamplers(samplers: string[]): void {
    for (const t of this.slotContribution?.().textures ?? []) samplers.push(t.name);
  }

  /**
   * ADR 0709 §2: the fragment samplers the plugin's code declares under these defines, which the shadow budget
   * (`shadowBudget.ts`) counts against the device's limit. By default every sampler it names; a
   * plugin whose samplers sit behind its defines counts only those that compile in.
   */
  fragmentTextures(_defines: MaterialDefines): number {
    const samplers: string[] = [];
    this.getSamplers(samplers);
    return samplers.length;
  }

  /**
   * ADR 0735: what the plugin's binds read for this draw besides the view (its own settings, the mesh's), one `put` each,
   * so that a draw with the same values isn't bound again (`steadyMaterials.ts`). A plugin without it is always bound.
   * One whose binds give every draw of a pass the same, or that binds nothing, puts nothing. A new uniform or texture
   * also goes in that file's lists.
   */
  keptValues?(put: (value: unknown) => void, subMesh: SubMesh): void;

  /** Binds the textures that differ between meshes with the same material, for a draw that isn't bound again. */
  bindKept?(ubo: UniformBuffer, scene: Scene, engine: AbstractEngine, subMesh: SubMesh): void;

  /**
   * ADR 0821 (gap 27): whether the uniform or texture `name` of the material's shader is this plugin's own, one that
   * `keptValues` states. For a plugin whose names aren't fixed (a graph's properties); fixed names are in
   * `viewValues.ts`' lists.
   */
  owns?(name: string): boolean;

  /**
   * ADR 0821 (gap 27): what a draw of the material does besides writing values (the part of `hardBindForSubMesh` that
   * notes the material drew, or sets engine state for the draw), for a draw that isn't bound. `playedBack`: the draw's
   * recorded commands are played back (`replayedDraws.ts`) and hold the state they were recorded with, so none is set
   * here; otherwise the draw keeps its values and Babylon draws it (`steadyMaterials.ts`), and state set here is put
   * back as after a bind (the material's unbind). Returns which kind of draw this is in the current pass, 0 where
   * there is one kind: a recorded draw is played back only as the kind it was recorded as.
   */
  keptDraw?(subMesh: SubMesh, scene: Scene, engine: AbstractEngine, playedBack: boolean): number;

  /**
   * Puts this plugin's twin on `material`, a copy of its own (`cloneMaterial`). Babylon re-creates a clone's plugins by
   * class name with the material alone (`RegisterClass`, then `copyTo`), which a plugin whose constructor takes more
   * than the material can't be; such a plugin says here how a copy keeps it. Without it (and without a registered
   * class) a copy goes without the plugin.
   */
  copyOnto?(material: Material): void;

  /** The languages the plugin has code for: WGSL and GLSL. A plugin with code in fewer overrides this. */
  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.WGSL || shaderLanguage === ShaderLanguage.GLSL;
  }
}
