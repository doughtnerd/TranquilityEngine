/**
 * @internal A MeshRenderer's own material copies (ADR 0049, 0371, 0566): the renderer-wide copy holding its property
 * overrides (`setMaterialProperty(name, value)`), and one copy per overridden material slot (`setMaterialProperty(name,
 * value, slot)`) with the multi-materials made of them. Each copy is made once and set in place when the overrides or
 * its base's script values change (animating them every frame changes uniforms only), follows the textures its base
 * gets later, and is freed with the renderer or when its overrides are cleared.
 */
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import type { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { MaterialSlot, SurfaceInfo } from "../../scene/models";
import type { MaterialPropertyValue, MeshRenderer } from "../components";
import { graphValues, overrideWarnings, type MaterialWarning } from "../materialResolution";
import type { BabylonGraphMaterial } from "./graphMaterial";
import type { CopyTextures } from "./copyTextures";
import type { HeldCopy, MaterialCopies } from "./materialCopies";
import { applyBuiltinOverrides, applySlotOverrides } from "./materialOverrides";
import { hasLiveTextureTransform } from "./liveTextureTransforms";
import type { SlotAdjust } from "./modelMaterials";

export interface RendererCopiesDeps {
  readonly copies: MaterialCopies;
  readonly textures: CopyTextures;
  warn(w: MaterialWarning): void;
}

/** A copy and the override version and base stamp its values were applied at. */
interface CopyEntry extends HeldCopy {
  version: number;
  stamp: number;
}

/**
 * A renderer's slot copies, the multi-materials made of them, and what `modelBaseMaterial` asks for them: one object
 * kept with the renderer and set again each call, so drawing an animated slot allocates nothing.
 */
class SlotCopies implements SlotAdjust {
  readonly slots = new Map<number, CopyEntry>();
  readonly multis = new Map<object, Map<string, MultiMaterial>>();
  /** The slot override version whose slots the copies were last pruned to. */
  pruned = -1;
  /** The model's slots of the call now. */
  list: readonly MaterialSlot[] = [];

  constructor(
    readonly owner: RendererCopies,
    readonly r: MeshRenderer,
    readonly copies: MaterialCopies,
  ) {}

  material(surface: SurfaceInfo, m: BabylonMaterial): BabylonMaterial {
    const list = this.list;
    let i = 0;
    while (i < list.length && list[i].surface !== surface) i++;
    const values = i < list.length ? this.r._slotMaterialProperties.get(i) : undefined;
    return values ? this.owner.slotCopy(this.r, this.slots, i, m, values) : m;
  }
}

/** Frees the copy of a slot whose overrides were cleared (a `forEach` callback over `this.slots`: no closure). */
function pruneSlot(this: SlotCopies, e: CopyEntry, slot: number): void {
  if (this.r._slotMaterialProperties.has(slot)) return;
  this.copies.release(e);
  this.slots.delete(slot);
}

/** The names a slot's live texture transform takes (`applySlotOverrides`). */
const TRANSFORM_KEYS = ["textureTransform.offset", "textureTransform.scale", "textureTransform.rotation"] as const;

/** @internal */
export class RendererCopies {
  private readonly renderers = new Map<MeshRenderer, CopyEntry>();
  private readonly slotEntries = new Map<MeshRenderer, SlotCopies>();

  constructor(private readonly deps: RendererCopiesDeps) {}

  /**
   * What a renderer draws instead of `base`: `base` without property overrides, else its own copy with them applied
   * (a graph copy shares the compiled program).
   */
  material(r: MeshRenderer, base: BabylonMaterial | null): BabylonMaterial | null {
    const { copies, textures } = this.deps;
    const overrides = r._materialProperties;
    let entry = this.renderers.get(r);
    if (!base || overrides.size === 0) {
      if (entry) this.releaseOverrides(r);
      return base;
    }
    if (entry && entry.base !== base) {
      this.releaseOverrides(r);
      entry = undefined;
    }
    const stamp = copies.stamp(base);
    const baseGraph = copies.graphOf(base);
    if (!entry || entry.version !== r._materialPropertiesVersion || entry.stamp !== stamp) {
      const values = graphValues(overrides);
      if (!entry) {
        // A graph's copy now (no probe copy, it batches as a graph); a built-in material's on its first values.
        const held = baseGraph ? copies.hold(base, `${base.name}:${r.node.name}`, { ...baseGraph.properties, ...values }) : null;
        entry = held ? { ...held, version: r._materialPropertiesVersion, stamp } : { base, material: base, version: -1, stamp };
        this.renderers.set(r, entry);
        for (const w of overrideWarnings(r.material, r.node.name, overrides.keys(), baseGraph?.compiled ?? null)) this.deps.warn(w);
      }
      if (entry.version !== r._materialPropertiesVersion || entry.stamp !== stamp) {
        entry.version = r._materialPropertiesVersion;
        entry.stamp = stamp;
        if (entry.graph && baseGraph) {
          entry.graph.setProperties({ ...baseGraph.properties, ...values });
          entry.graph.setKeywords(baseGraph.keywords);
        } else if (base instanceof PBRMaterial) {
          // One copy per renderer, updated in place: a new copy per change rebuilt the renderer's meshes
          // and compiled its shaders again (a splash fading its colour every frame did both).
          if (entry.material === base) entry.material = copies.clone(base, `${base.name}:${r.node.name}`);
          const m = entry.material as PBRMaterial;
          applyBuiltinOverrides(m, base, values);
          textures.apply(m, base, values);
          copies.bump(m); // its probe copies follow (a splash fading inside a probe's box)
        }
      }
    }
    // A copy taken before its base's textures loaded (they arrive after the material is made) follows them.
    if (!entry.graph && entry.material instanceof PBRMaterial && base instanceof PBRMaterial) textures.follow(entry.material, base);
    return entry.material;
  }

  /**
   * The renderer's slot overrides as what `modelBaseMaterial` swaps in, or undefined without any: each overridden slot
   * draws its own copy of the material it would draw.
   */
  slotAdjust(r: MeshRenderer, slots: readonly MaterialSlot[]): SlotAdjust | undefined {
    const overrides = r._slotMaterialProperties;
    let held = this.slotEntries.get(r);
    if (overrides.size === 0) {
      if (held) this.releaseSlots(r);
      return undefined;
    }
    if (!held) this.slotEntries.set(r, (held = new SlotCopies(this, r, this.deps.copies)));
    if (held.pruned !== r._slotMaterialPropertiesVersion) {
      // A slot whose overrides were cleared frees its copy (checked when the overrides change, not every frame).
      held.pruned = r._slotMaterialPropertiesVersion;
      held.slots.forEach(pruneSlot, held);
    }
    held.list = slots;
    return held;
  }

  /** A renderer went: free its copies. */
  release(r: MeshRenderer): void {
    this.releaseOverrides(r);
    this.releaseSlots(r);
  }

  /** Free the copies whose material `names` a replaced render texture as an override (made again on their next draw). */
  dropUsing(names: (m: BabylonMaterial, graph: BabylonGraphMaterial | undefined) => boolean): void {
    for (const [r, e] of [...this.renderers]) if (e.material !== e.base && names(e.material, e.graph)) this.releaseOverrides(r);
    // A slot copy taking it as a slot override only (its base doesn't): the renderer's slot copies go.
    for (const [r, held] of [...this.slotEntries]) if ([...held.slots.values()].some((e) => e.material !== e.base && names(e.material, e.graph))) this.releaseSlots(r);
  }

  disposeAll(): void {
    for (const r of [...this.renderers.keys(), ...this.slotEntries.keys()]) this.release(r);
  }

  private releaseOverrides(r: MeshRenderer): void {
    const e = this.renderers.get(r);
    if (!e) return;
    this.deps.copies.release(e);
    this.renderers.delete(r);
  }

  private releaseSlots(r: MeshRenderer): void {
    const held = this.slotEntries.get(r);
    if (!held) return;
    for (const m of held.multis.values()) for (const multi of m.values()) multi.dispose();
    for (const e of held.slots.values()) this.deps.copies.release(e);
    this.slotEntries.delete(r);
  }

  /** @internal Slot `slot`'s copy of `base` with `values` applied (made on first use), or `base` for a material that can't be copied. */
  slotCopy(r: MeshRenderer, copies: Map<number, CopyEntry>, slot: number, base: BabylonMaterial, values: ReadonlyMap<string, MaterialPropertyValue>): BabylonMaterial {
    let e = copies.get(slot);
    if (e && e.base !== base) {
      this.deps.copies.release(e);
      copies.delete(slot);
      e = undefined;
    }
    const stamp = this.deps.copies.stamp(base);
    if (!e) {
      const held = this.deps.copies.hold(base, `${base.name}:${r.node.name}:${slot}`);
      if (!held) return base;
      copies.set(slot, (e = { ...held, version: -1, stamp }));
    }
    if (e.version !== r._slotMaterialPropertiesVersion || e.stamp !== stamp) {
      e.version = r._slotMaterialPropertiesVersion;
      e.stamp = stamp;
      const baseGraph = this.deps.copies.graphOf(base);
      if (e.graph && baseGraph) {
        e.graph.setProperties({ ...baseGraph.properties, ...graphValues(values) });
        e.graph.setKeywords(baseGraph.keywords);
      } else if (e.material instanceof PBRMaterial && base instanceof PBRMaterial) {
        applySlotOverrides(e.material, base, values);
        this.deps.copies.bump(e.material); // its probe copies follow
        if (!hasLiveTextureTransform(base) && (values.has(TRANSFORM_KEYS[0]) || values.has(TRANSFORM_KEYS[1]) || values.has(TRANSFORM_KEYS[2]))) {
          this.deps.warn({ key: `slotTransform|${base.name}`, message: `"${r.node.name}" animates the texture transform of slot ${slot}, but its material keeps none live (only a glTF material whose transform an animation drives does); the animation is ignored.` });
        }
      }
    }
    // A copy taken before its base's textures loaded follows them (slot overrides give no texture of their own).
    if (!e.graph && e.material instanceof PBRMaterial && base instanceof PBRMaterial) this.deps.textures.follow(e.material, base);
    return e.material;
  }
}
