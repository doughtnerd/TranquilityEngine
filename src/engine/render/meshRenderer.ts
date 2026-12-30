/**
 * Mesh drawing components (ADR 0043, 0089, 0107, 0542): `MeshRenderer`, with its material slots and per-renderer
 * property overrides, and `LODGroup`, which switches its meshes' detail. Re-exported by `components.ts` (ADR 0556).
 */
import { Component } from "../core/Component";
import { Color, Vector2, Vector3 } from "../core/math";
import { AssetRef, component, field, type FieldWriteObserver } from "../core/registry";
import { ChangeLog } from "../core/changeLog";
import { Material } from "./Material";
import { meshesIfLoaded, modelVariantsIfLoaded, type ModelMesh } from "../scene/models";
import { registerLodMemberType } from "./visibility/lodMember";
import { coreVisibilityOf } from "./visibility/coreAnswer";
import { visibilityService } from "./visibility/service";
import type { LodMember, LodVisibility, OcclusionRole } from "./visibility/types";

/**
 * Draws a mesh with a material (ADR 0043, 0044). `mesh` is a model asset (`asset:models/robot.fbx`
 * draws all its meshes, `asset:models/robot.fbx#Body` one of them) or a built-in mesh
 * (`builtin:cube`, `sphere`, `capsule`, `cylinder`, `plane`, `quad`). Meshes are lit by the
 * World's Lights; a World with no Light gets a default sun and ambient light.
 */
@component("engine.MeshRenderer")
export class MeshRenderer extends Component implements LodMember, FieldWriteObserver {
  /**
   * @internal Renderers whose drawing state changed (Unreal's `MarkRenderStateDirty`): a write of `mesh`, `material`,
   * `materials`, `variant`, the shadow, decal, GI or sorting fields, a slot's Material, or a property override. The render
   * backend's steady frames look only at these (and at what moved), not at every renderer. Changing `materials` in place
   * (`r.materials[1] = …`) isn't reported: assign the list, or use `setSharedMaterial`.
   */
  static readonly _changes = new ChangeLog<MeshRenderer>(8192);

  @field(AssetRef, { kind: "mesh" }) accessor mesh = "builtin:cube";
  /**
   * A material asset (`asset:materials/wood.material.json`). Empty: the model's own materials,
   * or the default material (white, lit) for meshes without one.
   */
  @field(AssetRef, { kind: "material" }) accessor material = "";
  /**
   * A material asset per material slot (ADR 0089), drawn in place of `material` for that slot.
   * The slots are the model's own materials, in the order its meshes first use them (a built-in
   * mesh has one); an empty entry, or none, leaves the slot to `material`, then to the model's
   * import settings, then to the model's own material.
   */
  @field([AssetRef], { kind: "material" }) accessor materials: string[] = [];
  /** Cast shadows from Lights with `castShadows` on. */
  @field(Boolean) accessor castShadows = true;
  /** Show shadows cast onto it. */
  @field(Boolean) accessor receiveShadows = true;
  /**
   * ADR 0785 §6.7 (0395's open per-mesh opt-out): whether decals change this mesh's surface (its colour, normal and
   * material values, before lighting). Turn it off for characters, held props and vehicles that decals shouldn't mark.
   * Saved and shown; the decal pass that reads it is a later wave.
   */
  @field(Boolean, { description: "Whether decals mark it: they change its colour, normal and material values before lighting. Turn off for characters, held props and vehicles." })
  accessor receiveDecals = true;
  /**
   * The model's material variant to draw (glTF `KHR_materials_variants`, ADR 0118), by name; empty
   * draws the file's default materials. It changes only slots drawing the model's own material: a
   * slot with a material asset keeps it. The choices are `variants`.
   */
  @field(String) accessor variant = "";
  /**
   * Its part in occlusion culling (ADR 0543 §3). Auto: hides what's behind it when it has occluder geometry, an opaque
   * material and is wide enough on screen, and is hidden when something covers it. Occluder: hides what's behind it
   * whatever its width. Occludee: never hides anything, is hidden when covered. None: never hides anything and is always
   * drawn. Scripts may change it every frame (a door that occludes when closed).
   */
  @field(String, {
    choices: ["auto", "occluder", "occludee", "none"],
    description: "Its part in occlusion culling. Auto: hides what's behind it when wide enough on screen, and is hidden when covered. Occluder: always hides what's behind it. Occludee: is hidden when covered, hides nothing. None: always drawn.",
  })
  accessor occlusion: OcclusionRole = "auto";
  /**
   * ADR 0690 §1: bake this renderer into the scene's lightmaps. It must not move at runtime: a lightmapped renderer
   * whose node moves warns once and falls back to the light probes.
   */
  @field(Boolean, { description: "Bake it into the scene's lightmaps (static: it must not move at runtime). Its baked light then replaces the environment's and the light probes' diffuse light." })
  accessor contributeGI = false;
  /** ADR 0690 §1: how many lightmap texels it gets, relative to the scene's texels per unit (1). */
  @field(Number, { description: "Its share of lightmap texels, times the scene's texels per unit: 2 is twice as sharp, 0.5 half.", shownWhen: (t) => t.contributeGI === true })
  lightmapScale = 1;
  /**
   * ADR 0690 as amended (2026-12-19; Unity's "Receive Global Illumination"): where a renderer that contributes GI gets
   * its own baked light. `lightmaps`: texels of its own. `lightProbes`: none; it still shadows and bounces light in the
   * bake, and is lit by the light probes, as a moving renderer is (for large or far things whose texels would cost
   * more than they show: cliffs, distant rocks).
   */
  @field(String, { choices: ["lightmaps", "lightProbes"], description: "Where it gets its own baked light: lightmap texels of its own, or the light probes (it still shadows and bounces light in the bake). Light probes suit large or far things whose texels would cost more than they show.", shownWhen: (t) => t.contributeGI === true })
  receiveGI: "lightmaps" | "lightProbes" = "lightmaps";
  /**
   * ADR 0779 §5 (Godot's `sorting_offset`): metres taken off its distance to the camera when transparent draws sort back
   * to front. Positive draws it as if nearer (over the transparents just in front of it), negative as if farther. Opaque
   * draws ignore it.
   */
  @field(Number, { description: "Metres taken off its distance to the camera when transparent surfaces sort back to front: positive draws it as if nearer, over transparents just in front; negative as if farther. Opaque surfaces ignore it." })
  accessor sortingOffset = 0;
  /**
   * ADR 0784 §1 (Unreal's "Affect Distance Field Lighting"): whether its mesh is in the global distance field that dynamic
   * global illumination, traced reflections and many lights' shadow rays trace. Off: light passes through it there.
   * Its model's import setting builds the field; detail meshes are left out by rule.
   */
  @field(Boolean, { description: "Whether it is in the distance field dynamic global illumination and traced reflections trace. Off: their light passes through it (its own shadows and drawing are unchanged)." })
  accessor distanceField = true;

  /** @internal The LOD0 model meshes it draws (ADR 0542 §2: what an `LODGroup` controls), or null while its model loads. */
  lodMeshes(): readonly ModelMesh[] | null {
    return meshesIfLoaded(this.mesh);
  }

  /** @internal A declared accessor field changed (ADR 0667's hook): report it. */
  _fieldChanged(): void {
    MeshRenderer._changes.push(this);
  }

  /** The names of the material variants the model offers (ADR 0118): empty until it has loaded, or for a model without variants. */
  get variants(): readonly string[] {
    return modelVariantsIfLoaded(this.mesh);
  }

  private readonly materialProperties = new Map<string, MaterialPropertyValue>();
  /** @internal Bumped when the property overrides change, so the render backend applies them. */
  _materialPropertiesVersion = 0;
  private readonly slotProperties = new Map<number, Map<string, MaterialPropertyValue>>();
  /** @internal Bumped when a slot's property overrides change. */
  _slotMaterialPropertiesVersion = 0;
  /** Materials assigned through `setSharedMaterial` or made by `getMaterialInstance`, by slot (ADR 0107), and the slot's path they were for. */
  private readonly assigned = new Map<number, { material: Material; path: string; owned: boolean }>();
  /**
   * The material asset a slot draws (ADR 0089, 0107): `materials[slot]` when the renderer has material
   * slots and that entry is set, else `material`, the whole renderer's.
   */
  private slotPath(slot: number): string {
    return this.materials[slot] || this.material;
  }

  /** Set the material asset a slot draws: slot 0 is `material` unless `materials[0]` is set; other slots are `materials[slot]`. */
  private setSlotPath(slot: number, path: string): void {
    if (slot === 0 && !this.materials[0]) {
      this.material = path;
      return;
    }
    while (this.materials.length <= slot) this.materials.push("");
    this.materials[slot] = path;
    MeshRenderer._changes.push(this); // changed in place: no field write reported it
  }

  /**
   * The Material slot `slot` draws (ADR 0107): its material asset's shared Material (changing it
   * changes every renderer drawing that asset), or a Material assigned to the slot. Null when the slot
   * has no material asset (the model's own material).
   */
  getSharedMaterial(slot = 0): Material | null {
    const a = this.currentAssigned(slot);
    if (a) return a.material;
    const path = this.slotPath(slot);
    return path ? Material.shared(path) : null;
  }

  /** Draw `m` in slot `slot`: a shared Material sets the slot's asset path; an instance is drawn as it is (renderers may share one). Null clears the slot. */
  setSharedMaterial(slot: number, m: Material | null): void {
    this.assigned.delete(slot);
    this.setSlotPath(slot, m ? m.asset : "");
    if (m?.isInstance) this.assigned.set(slot, { material: m, path: this.slotPath(slot), owned: false });
    MeshRenderer._changes.push(this);
  }

  /**
   * Slot `slot`'s own Material (Unity's `renderer.materials[i]`, ADR 0107): made on first access as a
   * copy of the slot's shared Material (its values at that moment), then kept. It draws apart from the
   * instanced batch of its mesh. A slot without a material asset gets an instance of the default lit material.
   */
  getMaterialInstance(slot = 0): Material {
    const a = this.currentAssigned(slot);
    if (a?.owned) return a.material;
    const path = this.slotPath(slot);
    const m = (a?.material ?? (path ? Material.shared(path) : new Material(""))).clone();
    this.assigned.set(slot, { material: m, path, owned: true });
    MeshRenderer._changes.push(this);
    return m;
  }

  /** The Material slot 0 draws (`getSharedMaterial(0)`); assigning sets slot 0 (`setSharedMaterial(0, m)`). A renderer without material slots has only slot 0, drawn by every mesh. */
  get sharedMaterial(): Material | null {
    return this.getSharedMaterial(0);
  }

  set sharedMaterial(m: Material | null) {
    this.setSharedMaterial(0, m);
  }

  /** Slot 0's own Material (Unity's `renderer.material`; `getMaterialInstance(0)`). */
  get materialInstance(): Material {
    return this.getMaterialInstance(0);
  }

  /**
   * Every slot's Material (Unity's `sharedMaterials`): slot 0, then the slots `materials` lists or
   * Materials were assigned to. The model decides how many slots it has (ADR 0089); a slot past the
   * list draws `material`.
   */
  get sharedMaterials(): (Material | null)[] {
    const n = Math.max(1, this.materials.length, ...[...this.assigned.keys()].map((k) => k + 1));
    return Array.from({ length: n }, (_, i) => this.getSharedMaterial(i));
  }

  set sharedMaterials(ms: readonly (Material | null)[]) {
    ms.forEach((m, i) => this.setSharedMaterial(i, m));
  }

  /** @internal The Material the render backend draws in a slot: an assigned one, the slot asset's shared one if made, or null to draw the asset as it is. */
  _drawMaterial(slot = 0): Material | null {
    const a = this.currentAssigned(slot);
    if (a) return a.material;
    const path = this.slotPath(slot);
    return path ? (Material._sharedIfAny(path) ?? null) : null;
  }

  /** @internal Whether `mesh` and `material` alone say what it draws: no slot materials, assigned Materials or property overrides. */
  get _plainMaterials(): boolean {
    if (this.assigned.size || this._materialProperties.size || this._slotMaterialProperties.size) return false;
    for (const m of this.materials) if (m) return false;
    return true;
  }

  /**
   * @internal Whether `mesh` and `material` alone say what each slot draws, property overrides aside: no slot materials,
   * assigned Materials or slot overrides. The renderer-wide overrides change its own copy in place (ADR 0049), so the
   * renderer draws the same materials from frame to frame while they animate.
   */
  get _plainSlots(): boolean {
    if (this.assigned.size || this._slotMaterialProperties.size) return false;
    for (const m of this.materials) if (m) return false;
    return true;
  }

  /** A slot's assigned Material, dropped once the slot's path was changed since. */
  private currentAssigned(slot: number): { material: Material; owned: boolean } | null {
    const a = this.assigned.get(slot);
    if (a && a.path !== this.slotPath(slot)) {
      this.assigned.delete(slot);
      return null;
    }
    return a ?? null;
  }

  /**
   * Override one of the material's properties for this renderer only (ADR 0049), like Unity's
   * MaterialPropertyBlock: the material asset and other renderers are unchanged. Names are a
   * shader graph's property names, or `color`, `emission`, `metalness`, `roughness` and
   * `texture` for the built-in lit and unlit materials (lit and physical also take `heightScale` and `parallax`, ADR
   * 0691). A texture is an asset path.
   *
   * With `slot` (ADR 0371: an animation's `materials[slot].<name>` track), the override is for that material slot
   * only, whatever draws it (the model's own material included), and the built-in names also take the glTF
   * ones: `alphaCutoff`, `normalScale`, `occlusionStrength`, `clearcoatNormalScale`, `dispersion`,
   * `attenuationColor`, `attenuationDistance`, `iridescenceThicknessMinimum`, `iridescenceThicknessMaximum` and
   * `textureTransform.offset`, `.scale` and `.rotation`. A slot's colours are **linear** (as a model surface holds
   * them), not sRGB.
   */
  setMaterialProperty(name: string, value: MaterialPropertyValue, slot?: number): void {
    const v = value instanceof Color || value instanceof Vector2 || value instanceof Vector3 ? value.clone() : Array.isArray(value) ? [...value] : value;
    if (slot === undefined) {
      this.materialProperties.set(name, v);
      this._materialPropertiesVersion++;
      MeshRenderer._changes.push(this);
      return;
    }
    let own = this.slotProperties.get(slot);
    if (!own) this.slotProperties.set(slot, (own = new Map()));
    own.set(name, v);
    this._slotMaterialPropertiesVersion++;
    MeshRenderer._changes.push(this);
  }

  /** The value set with `setMaterialProperty`, or undefined when the material's own value is used. */
  getMaterialProperty(name: string, slot?: number): MaterialPropertyValue | undefined {
    return slot === undefined ? this.materialProperties.get(name) : this.slotProperties.get(slot)?.get(name);
  }

  /** Go back to the material's own value for one property. */
  clearMaterialProperty(name: string, slot?: number): void {
    if (slot === undefined) {
      if (!this.materialProperties.delete(name)) return;
      this._materialPropertiesVersion++;
      MeshRenderer._changes.push(this);
      return;
    }
    const own = this.slotProperties.get(slot);
    if (!own?.delete(name)) return;
    if (own.size === 0) this.slotProperties.delete(slot);
    this._slotMaterialPropertiesVersion++;
    MeshRenderer._changes.push(this);
  }

  /** Go back to the material's own values for every property (of the slot `slot`, or, without it, the whole renderer's). */
  clearMaterialProperties(slot?: number): void {
    if (slot === undefined) {
      if (this.materialProperties.size === 0) return;
      this.materialProperties.clear();
      this._materialPropertiesVersion++;
      MeshRenderer._changes.push(this);
      return;
    }
    if (!this.slotProperties.delete(slot)) return;
    this._slotMaterialPropertiesVersion++;
    MeshRenderer._changes.push(this);
  }

  /** @internal The overrides, by name. */
  get _materialProperties(): ReadonlyMap<string, MaterialPropertyValue> {
    return this.materialProperties;
  }

  /** @internal The slot overrides, by slot, then name. */
  get _slotMaterialProperties(): ReadonlyMap<number, ReadonlyMap<string, MaterialPropertyValue>> {
    return this.slotProperties;
  }

  override _onDetach(): void {
    this._world.render?.release(this);
  }
}

registerLodMemberType(MeshRenderer);

/** How an `LODGroup` changes level (ADR 0542 §4): at once, or with a dithered crossfade. */
export type LodFade = "none" | "crossfade";

/**
 * Draws its node's meshes in less detail as they get smaller on screen (ADR 0542 §2). It controls every `MeshRenderer`
 * (and the animation plugin's `SkinnedMeshRenderer`) on its node and below, stopping at a nested `LODGroup`: they switch
 * level together, each mesh drawing its own generated level (its last when it has fewer). Levels are chosen per camera
 * from the group's screen-relative height: its size as a share of the view's height, times the quality tier's
 * `lodBias`.
 */
@component("engine.LODGroup")
export class LODGroup extends Component implements FieldWriteObserver {
  /**
   * @internal Groups whose settings changed (ADR 0799, as `MeshRenderer._changes`): a write of any field below. The
   * visibility membership's steady frames read these rather than every group's settings. Changing `levels` in place
   * (`g.levels[1] = …`) isn't reported: assign the list, as Unity's `LODGroup.SetLODs` applies it.
   */
  static readonly _changes = new ChangeLog<LODGroup>(4096);

  /** @internal A declared accessor field changed: report it. */
  _fieldChanged(): void {
    LODGroup._changes.push(this);
  }

  /**
   * Transition heights, descending, one per level (at most 8): level i draws while the screen-relative height is at
   * least `levels[i]`; below the last value the group isn't drawn (a last value of 0 never culls). Empty: automatic,
   * derived from the meshes' measured simplification error and their import settings' `pixelError`.
   */
  @field([Number], { description: "Screen heights (0–1) where each level stops drawing, descending; below the last the group is culled (end with 0 to never cull). Empty: automatic, from the meshes' measured error." })
  accessor levels: number[] = [];
  /** How a level change looks: at once, or a dithered crossfade over `fadeDuration` (when the quality tier allows it). */
  @field(String, { choices: ["none", "crossfade"], description: "How a level change looks: at once, or a dithered crossfade (when the quality tier allows it)." })
  accessor fade: LodFade = "crossfade";
  /** How long a crossfade lasts, in seconds. */
  @field(Number, { description: "How long a crossfade lasts, in seconds." })
  accessor fadeDuration = 0.3;
  /** -1 chooses the level automatically; n always draws level n (for debugging). */
  @field(Number, { description: "-1 chooses the level automatically; a level number always draws that level (for debugging)." })
  accessor forceLevel = -1;
  /**
   * The group's size in world units, the measure the screen height is taken of. 0: automatic, the diagonal of its
   * meshes' combined bounds times the node's largest world scale.
   */
  @field(Number, { description: "The group's size in world units for its screen height. 0: automatic, from its meshes' bounds." })
  accessor size = 0;

  /**
   * The level drawn for the main camera (the enabled Camera with the lowest depth), -1 while the group is too small to
   * draw (`visibility` is then "lodCulled"); 0 with no camera. Read-only; the same in the editor, the player and a
   * headless World.
   */
  get currentLevel(): number {
    // A World on the core frame answers from the core's tables; any other, and a group the core does not answer for, from
    // the World's visibility service.
    return coreVisibilityOf(this._world)?.groupLevel(this) ?? visibilityService(this._world)?.levelOf(this) ?? 0;
  }

  /** Why the group is or isn't drawn for the main camera: "drawn", "lodCulled", "offScreen" or "occluded"; "drawn" with no camera. */
  get visibility(): LodVisibility {
    return coreVisibilityOf(this._world)?.groupVisibility(this) ?? visibilityService(this._world)?.visibilityOf(this) ?? "drawn";
  }
}

/** A value for `MeshRenderer.setMaterialProperty`: a number, vector, colour, 2–4 numbers, or a texture's asset path. */
export type MaterialPropertyValue = number | Vector2 | Vector3 | Color | readonly number[] | string;

