/**
 * @internal The render interface's materials on the Babylon backend (ADR 0827 §2.2, stage (a)): `MaterialHost` over the
 * material library (ADR 0127), each material named by a `MaterialId` from a table this module owns (`hostHandles.ts`).
 *
 * - `resolve({ path })` is the library's build of the asset, the one every MeshRenderer drawing it shares, so a value set
 *   on it changes every draw of the asset (as `Material.shared` does). `resolve({ path, copy })` is an unshared copy of
 *   it named `copy` (a soft particle's, ADR 0126), made by the library and freed with the host. The same reference gets
 *   the same id.
 * - A material still loading has its id at once; it resolves to nothing until the library has built it, and the values
 *   and textures set meanwhile are put on it then.
 * - `setValue` takes a built-in material's property names and units (ADR 0049: `color` an sRGB colour, `metalness`,
 *   `roughness`, `emission`, the physical fields…), applied as a renderer's overrides are (`applyBuiltinOverrides`).
 *   `setTexture` takes the built-in slots' names (`texture` or `albedo`, `normal`, `emission`, `metallicRoughness`,
 *   `occlusion`, `opacity`). A shader graph's or shader asset's material takes neither yet: the library keeps its graph
 *   private, so a value on one is warned about once and dropped.
 */
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Color, Vector2, Vector3 } from "../../core/math";
import type { GraphValue } from "../../scene/shaderGraph";
import type { MaterialValue } from "../Material";
import type { MaterialId, TextureId } from "../feature/ids";
import type { MaterialHost, MaterialRef } from "../feature/services";
import { HandleTable } from "./hostHandles";
import { applyBuiltinOverrides } from "./materialOverrides";

/** What the materials read of the material library (ADR 0127). */
export interface MaterialSource {
  /** The asset's build, or null while it loads. */
  material(path: string): BabylonMaterial | null;
  /** An unshared copy of the asset, or null while it loads; freed by its `dispose`. */
  copy(path: string, name: string): { material: BabylonMaterial; dispose(): void } | null;
  /** Whether it is a shader graph's or shader asset's material. */
  isGraph(m: BabylonMaterial): boolean;
}

/** A built-in material's texture slots by the names `setTexture` takes. */
const TEXTURE_SLOTS: Record<string, "albedoTexture" | "bumpTexture" | "emissiveTexture" | "metallicTexture" | "ambientTexture" | "opacityTexture"> = {
  texture: "albedoTexture",
  albedo: "albedoTexture",
  normal: "bumpTexture",
  emission: "emissiveTexture",
  metallicRoughness: "metallicTexture",
  occlusion: "ambientTexture",
  opacity: "opacityTexture",
};

interface MaterialEntry {
  readonly path: string;
  readonly copy: string | null;
  /** The Babylon material, once the library has it; the copy's owner when it is one. */
  material: BabylonMaterial | null;
  owned: { material: BabylonMaterial; dispose(): void } | null;
  /** The values and textures set so far, put on the material whole (overrides start from the asset's values). */
  readonly values: Record<string, GraphValue>;
  readonly textures: Map<string, TextureId | null>;
  /** Whether a texture it names hasn't loaded yet (put on when it has). */
  pendingTextures: boolean;
}

/** Rows the table holds (the core's material table reserves as many). */
const CAPACITY = 1 << 16;

/** See the file's header. */
export class BabylonMaterialRows implements MaterialHost {
  private readonly table = new HandleTable<MaterialEntry>(CAPACITY);
  private readonly byRef = new Map<string, MaterialId>();

  constructor(
    private readonly library: MaterialSource,
    private readonly texture: (t: TextureId) => BaseTexture | null,
    private readonly warnOnce: (key: string, message: string) => void,
  ) {}

  /** Stale ids refused so far. */
  get stale(): number {
    return this.table.stale;
  }

  resolve(ref: MaterialRef): MaterialId {
    const key = ref.copy === undefined ? ref.path : `${ref.path}\u0000${ref.copy}`;
    const known = this.byRef.get(key);
    if (known !== undefined) return known;
    const entry: MaterialEntry = { path: ref.path, copy: ref.copy ?? null, material: null, owned: null, values: {}, textures: new Map(), pendingTextures: false };
    const id = this.table.alloc(entry) as MaterialId;
    if (id === 0) throw new Error(`[myco] materials.resolve: more than ${CAPACITY} materials at once`);
    this.byRef.set(key, id);
    this.fetch(entry);
    return id;
  }

  setValue(m: MaterialId, name: string, v: MaterialValue): void {
    const e = this.table.get(m);
    if (!e) return;
    e.values[name] = graphValue(v);
    if (e.material) this.applyValues(e, e.material);
  }

  setTexture(m: MaterialId, name: string, t: TextureId | null): void {
    const e = this.table.get(m);
    if (!e) return;
    if (!TEXTURE_SLOTS[name]) {
      this.warnOnce(`materials.setTexture.${name}`, `[myco] materials.setTexture: "${name}" isn't a texture slot of a built-in material (${Object.keys(TEXTURE_SLOTS).join(", ")})`);
      return;
    }
    e.textures.set(name, t);
    if (e.material) this.applyTextures(e, e.material);
  }

  /** The Babylon material `m` names, or null (stale, or still loading). */
  get(m: MaterialId): BabylonMaterial | null {
    const e = this.table.get(m);
    if (!e) return null;
    if (!e.material) this.fetch(e);
    else if (e.pendingTextures) this.applyTextures(e, e.material);
    return e.material;
  }

  /** Free the copies it made (the library's shared builds are the library's). */
  dispose(): void {
    this.table.forEach((e, id) => {
      e.owned?.dispose();
      this.table.free(id);
    });
    this.byRef.clear();
  }

  /** Ask the library for `e`'s material; once it has one, put the values and textures set so far on it. */
  private fetch(e: MaterialEntry): void {
    if (e.copy !== null) {
      e.owned = this.library.copy(e.path, e.copy);
      e.material = e.owned?.material ?? null;
    } else e.material = this.library.material(e.path);
    if (!e.material) return;
    if (Object.keys(e.values).length) this.applyValues(e, e.material);
    if (e.textures.size) this.applyTextures(e, e.material);
  }

  private applyValues(e: MaterialEntry, m: BabylonMaterial): void {
    if (!(m instanceof PBRMaterial) || this.library.isGraph(m)) return this.unsupported(e, "setValue");
    const base = e.copy !== null ? this.library.material(e.path) : m;
    applyBuiltinOverrides(m, base instanceof PBRMaterial ? base : m, e.values);
  }

  private applyTextures(e: MaterialEntry, m: BabylonMaterial): void {
    if (!(m instanceof PBRMaterial) || this.library.isGraph(m)) return this.unsupported(e, "setTexture");
    e.pendingTextures = false;
    for (const [name, t] of e.textures) {
      const texture = t === null ? null : this.texture(t);
      if (t !== null && !texture) e.pendingTextures = true;
      const slot = TEXTURE_SLOTS[name]!;
      if (m[slot] !== texture) m[slot] = texture;
    }
  }

  private unsupported(e: MaterialEntry, what: string): void {
    this.warnOnce(`materials.${what}.graph:${e.path}`, `[myco] materials.${what}: "${e.path}" is a shader graph's or shader asset's material, which the Babylon backend doesn't set through the render interface yet`);
  }
}

/** A material value as an override takes it: numbers, arrays of numbers, or a string (a hex colour, a texture path). */
function graphValue(v: MaterialValue): GraphValue {
  if (v instanceof Color) return [v.r, v.g, v.b, v.a];
  if (v instanceof Vector3) return [v.x, v.y, v.z];
  if (v instanceof Vector2) return [v.x, v.y];
  if (typeof v === "number" || typeof v === "string") return v;
  return [...v];
}
