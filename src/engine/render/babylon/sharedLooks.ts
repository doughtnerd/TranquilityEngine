/**
 * Shared material looks (ADR 0492): one material per key, reference counted, for the backends that draw many objects
 * with a few looks (decal batches, dynamic meshes). A look is either a copy of a material asset or shader graph from
 * the material library (ADR 0127), never the asset itself, or a built-in PBR material carrying a colour texture.
 *
 * While the asset is still loading the look has no material and a later `refresh` tries again; once nothing is loading
 * and the asset still isn't there it warns once. A copy made while textures were loading is made again once they have
 * loaded (a clone holds the textures its asset had then). The built-in material is ready when it has no texture or once its
 * texture is on it (the library's callback, or a later `refresh` that finds the texture loaded).
 */
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { BabylonMaterialLibrary } from "./materialLibrary";
import { pbr } from "./enginePbr";

/** A look as its users see it. */
export interface SharedLook {
  /** Null while its asset loads (or couldn't be loaded). */
  readonly material: Material | null;
  /** Whether its material, and the built-in material's texture, are in place. */
  readonly ready: boolean;
}

/** How to make one look. */
export interface LookRecipe {
  /** The material asset to copy, or "" for the built-in material. */
  readonly asset: string;
  /** The built-in material's colour texture ("" for none; unused with an asset). */
  readonly texture: string;
  /** The material's name (the copy's or the built-in's). */
  readonly name: string;
  /** The warning when the asset can't be loaded and nothing is loading any more. */
  readonly missing: { readonly key: string; readonly message: string };
  /** Turn the asset's copy into this look's material (plugins, culling). */
  adapt(material: Material): void;
  /** Finish the built-in material: it comes non-metallic, fully rough, with alpha from its texture. */
  configure(material: PBRMaterial): void;
}

/** What the looks borrow from the renderer. */
export interface SharedLookDeps {
  readonly scene: Scene;
  readonly materials: BabylonMaterialLibrary;
  warnOnce(key: string, message: string): void;
}

interface Entry {
  readonly look: { material: Material | null; ready: boolean };
  readonly recipe: LookRecipe;
  dispose: (() => void) | null;
  users: number;
}

/** @internal */
export class SharedLooks<K extends string = string> {
  private readonly entries = new Map<K, Entry>();

  constructor(private readonly deps: SharedLookDeps) {}

  /** The look for `key` (made from `recipe` the first time), with one more user; built, or retried, now. */
  acquire(key: K, recipe: LookRecipe): SharedLook {
    let e = this.entries.get(key);
    if (!e) {
      e = { look: { material: null, ready: false }, recipe, dispose: null, users: 0 };
      this.entries.set(key, e);
    }
    e.users++;
    this.build(e);
    return e.look;
  }

  /** Try again to make a look that has no material yet, or to finish one that isn't ready. */
  refresh(key: K): void {
    const e = this.entries.get(key);
    if (e && !e.look.ready) this.build(e);
  }

  /** One user fewer; the last frees the look's material. */
  release(key: K): void {
    const e = this.entries.get(key);
    if (!e || --e.users > 0) return;
    e.dispose?.();
    this.entries.delete(key);
  }

  dispose(): void {
    for (const e of this.entries.values()) e.dispose?.();
    this.entries.clear();
  }

  private build(e: Entry): void {
    const { look, recipe } = e;
    if (look.material) {
      if (!look.ready && recipe.asset) {
        // An asset's copy made while textures were loading holds the asset's textures as they were then (a clone takes
        // them at the time): copied again once loading is done, so it draws them.
        if (this.deps.materials.loading()) return;
        e.dispose?.();
        e.dispose = null;
        look.material = null;
      } else {
        // The built-in material waiting for its texture: take it if it has loaded since.
        if (!look.ready) {
        const t = this.deps.materials.loadedTexture(recipe.texture, "color", "surface");
          if (t) applyTexture(look, look.material as PBRMaterial, t);
        }
        return;
      }
    }
    if (recipe.asset) {
      const copy = this.deps.materials.copy(recipe.asset, recipe.name);
      if (!copy) {
        if (!this.deps.materials.loading()) this.deps.warnOnce(recipe.missing.key, recipe.missing.message);
        return;
      }
      recipe.adapt(copy.material);
      look.material = copy.material;
      look.ready = !this.deps.materials.loading();
      e.dispose = () => copy.dispose();
      return;
    }
    const m = pbr(recipe.name, this.deps.scene);
    m.metallic = 0;
    m.roughness = 1;
    m.useAlphaFromAlbedoTexture = true;
    recipe.configure(m);
    look.material = m;
    look.ready = !recipe.texture;
    let gone = false;
    e.dispose = () => {
      gone = true;
      m.dispose(false, false);
    };
    if (recipe.texture) {
      const apply = (t: Texture | null): void => {
        if (t && !gone) applyTexture(look, m, t);
      };
      apply(this.deps.materials.texture(recipe.texture, "color", apply, "surface")); // a 3D surface (ADR 0787)
    }
  }
}

function applyTexture(look: { ready: boolean }, m: PBRMaterial, t: Texture): void {
  t.hasAlpha = true;
  m.albedoTexture = t;
  look.ready = true;
}
