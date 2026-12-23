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
    this._pluginManager._addPlugin(this);
    this._enable(true);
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
