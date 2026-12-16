/**
 * @internal Script Materials on Babylon materials (ADR 0107, 0566): an asset's shared Material applied to the asset's
 * build in place (when its version changes), and each Material instance's own copy of its asset's build, updated in
 * place and freed at the end of a sync that didn't draw it.
 */
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Material as EngineMaterial } from "../Material";
import { scriptValues, sharedAction, type MaterialWarning, type ResolvedMaterial } from "../materialResolution";
import type { BabylonGraphMaterial } from "./graphMaterial";
import type { CopyTextures } from "./copyTextures";
import type { HeldCopy, MaterialCopies } from "./materialCopies";
import { applyBuiltinOverrides } from "./materialOverrides";
import { applyBuiltinSettings } from "./builtinMaterials";

export interface ScriptMaterialsDeps {
  readonly copies: MaterialCopies;
  readonly textures: CopyTextures;
  /** A material asset's build ("" none). */
  asset(path: string): BabylonMaterial | null;
  /** How an asset resolved when last built, or null. */
  resolved(path: string): ResolvedMaterial | null;
  /** Build an asset afresh next time. */
  rebuild(path: string): void;
  /** What an instance of no asset copies. */
  defaultMaterial(): BabylonMaterial;
  warn(w: MaterialWarning): void;
}

/** A script Material instance's own Babylon material. */
interface InstanceEntry extends HeldCopy {
  version: number;
  seen: boolean;
}

/** @internal */
export class ScriptMaterials {
  private readonly sharedApplied = new WeakMap<BabylonMaterial, number>();
  private readonly instances = new Map<EngineMaterial, InstanceEntry>();

  constructor(private readonly deps: ScriptMaterialsDeps) {}

  /** The asset's shared Material on its build `material`, when its version changed. */
  applyShared(path: string, material: BabylonMaterial, shared: EngineMaterial): void {
    const applied = this.sharedApplied.get(material);
    const action = sharedAction(applied, shared, material instanceof PBRMaterial && this.deps.textures.ownsTexture(material));
    if (action === "none") return;
    this.sharedApplied.set(material, shared._version);
    if (action === "rebuild" && this.deps.resolved(path)) this.deps.rebuild(path);
    else this.applyValues(path, material, shared, this.deps.copies.graphOf(material));
  }

  /** A script Material instance's own material: a copy of its asset's (a graph copy shares the compiled program). */
  instance(m: EngineMaterial): BabylonMaterial | null {
    const asset = m.asset ? this.deps.asset(m.asset) : this.deps.defaultMaterial();
    if (!asset) return null;
    let e = this.instances.get(m);
    if (e && e.base !== asset) {
      this.dispose(m);
      e = undefined;
    }
    if (!e) {
      const held = this.deps.copies.hold(asset, `${asset.name}:instance`);
      e = held ? { ...held, version: -1, seen: true } : { base: asset, material: asset, version: m._version, seen: true };
      this.instances.set(m, e);
    }
    e.seen = true;
    if (e.version !== m._version) {
      e.version = m._version;
      if (e.material !== e.base) this.applyValues(m.asset, e.material, m, e.graph);
    }
    // A copy taken before its asset's textures loaded follows them.
    if (!e.graph && e.material instanceof PBRMaterial && e.base instanceof PBRMaterial) this.deps.textures.follow(e.material, e.base);
    return e.material;
  }

  /** Start a sync: instances not drawn by its end are freed. */
  beginSync(): void {
    // `forEach` with callbacks made once: a sync a frame allocates no entries or iterators.
    if (this.instances.size) this.instances.forEach(unsee);
  }

  endSync(): void {
    // Disposing deletes from `instances` while `forEach` walks it, which Map defines.
    if (this.instances.size) this.instances.forEach(this.disposeUnseen);
  }

  private readonly disposeUnseen = (e: InstanceEntry, m: EngineMaterial): void => {
    if (!e.seen) this.dispose(m);
  };

  /** Free the instance copies whose material `names` a replaced render texture (made again on their next draw). */
  dropUsing(names: (m: BabylonMaterial, graph: BabylonGraphMaterial | undefined) => boolean): void {
    for (const [m, e] of [...this.instances]) if (e.material !== e.base && names(e.material, e.graph)) this.dispose(m);
  }

  disposeAll(): void {
    for (const m of [...this.instances.keys()]) this.dispose(m);
  }

  private dispose(m: EngineMaterial): void {
    const e = this.instances.get(m);
    if (!e) return;
    this.deps.copies.release(e);
    this.instances.delete(m);
  }

  /** A script Material's values and keywords on a material built from `path` ("" the default), in place. */
  private applyValues(path: string, target: BabylonMaterial, m: EngineMaterial, graph: BabylonGraphMaterial | undefined): void {
    const v = scriptValues(path ? this.deps.resolved(path) : null, m);
    for (const w of v.warnings) this.deps.warn(w);
    if (graph) {
      graph.setProperties(v.properties);
      graph.setKeywords(v.keywords);
    } else if (target instanceof PBRMaterial && v.settings) {
      applyBuiltinSettings(target, v.settings); // sets the alpha, the transparency mode and the surface every time (ADR 0779)
      applyBuiltinOverrides(target, target, v.values);
      if (typeof v.values.texture === "string") this.deps.textures.apply(target, target, v.values);
    }
    this.deps.copies.bump(target);
  }
}

function unsee(e: { seen: boolean }): void {
  e.seen = false;
}
