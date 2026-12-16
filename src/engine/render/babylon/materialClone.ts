/**
 * Material copies that clean up after themselves: a clone freed with the texture copies Babylon made for
 * it, and copies (or multi-materials) freed once what they were made from goes.
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Observable } from "@babylonjs/core/Misc/observable.js";
import { GetClass } from "@babylonjs/core/Misc/typeStore.js";
import { unmarked } from "./materialDirty";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { copySurface } from "./surfaceState";

/**
 * A clone of a material that frees what Babylon made for it, with the engine's plugins. `Material.clone` copies each of the
 * material's textures (every one but render targets: `SerializationHelper.Clone`), and those copies are
 * the clone's alone, but `dispose()` without `forceDisposeTextures` leaves them in the scene. They are the
 * textures the clone added to the scene; `dispose` frees them with the clone, and leaves alone whatever
 * texture the clone was given since (its base's, a loaded image's, a probe's), which isn't its to free.
 * Plugins come along as `keepPlugins` says. Null when the material can't be cloned.
 */
export function cloneMaterial<T extends Material>(base: T, name: string): { material: T; dispose(): void } | null {
  const scene = base.getScene();
  const before = scene.textures.length;
  const copied = unmarked(scene, () => {
    const material = keepPlugins(base, () => base.clone(name) as T | null);
    if (!material) return null;
    copySurface(base, material); // ADR 0779: the copy's surface (rule, blend, priority) is its base's
    const made = shareUncopiable(base, material, scene.textures.slice(before));
    // A tiled texture's first matrix marks every material using it dirty (`Texture.getTextureMatrix`): worked out here,
    // where the copies' textures are used by nothing else yet.
    for (const t of made) if (t instanceof Texture) t.getTextureMatrix();
    return { material, made };
  });
  if (!copied) return null;
  const { material, made } = copied;
  return {
    material,
    dispose: () => {
      material.dispose(false, false);
      for (const t of made) t.dispose();
    },
  };
}

/**
 * `clone()` of `base` with its plugins. Babylon re-creates a clone's plugins by class name, with the material alone
 * (`Material._clonePlugins`): those every new material gets (`RegisterMaterialPlugin`: fog, probe volumes…) and those
 * whose class is registered (`RegisterClass`: parallax, cutout, skin, eye, hair, lightmaps, LOD fades) come along, their
 * settings copied (`copyTo`). Any other plugin threw there (Babylon looks the class up on `window.BABYLON`), so the copy
 * of a material with one couldn't be made at all: Babylon is told to skip those (`doNotSerialize`, for the clone only),
 * and an engine plugin puts its own twin on the copy (`MycoMaterialPlugin.copyOnto`: the terrain details' wind keeps its
 * kind's values). One with neither is left off the copy.
 */
function keepPlugins<T extends Material>(base: T, clone: () => T | null): T | null {
  const plugins: MaterialPluginBase[] = base.pluginManager?._plugins ?? [];
  const skipped = plugins.filter((p) => !p.doNotSerialize && !GetClass(`BABYLON.${p.getClassName()}`));
  for (const p of skipped) p.doNotSerialize = true;
  let material: T | null;
  try {
    material = clone();
  } finally {
    for (const p of skipped) p.doNotSerialize = false;
  }
  if (!material) return null;
  for (const p of skipped) {
    if (material.pluginManager?.getPlugin(p.name)) continue; // every new material has it: settings copied by Babylon
    if (p instanceof MycoMaterialPlugin) p.copyOnto?.(material);
  }
  return material;
}

/**
 * Babylon copies a texture by loading its URL again, so a texture made on the GPU (the composed normal-and-height map of
 * a parallax material, ADR 0691 §1; anything wrapping an internal texture without a URL) copies empty: it never loads,
 * and a material waiting on it is never ready, so the copy never draws. Probe copies of the tavern's parallax floor and
 * walls weren't drawn at all, in the view or in a capture (ADR 0697). The clone shares its base's texture instead (not
 * its to free); returns the textures the clone still owns.
 */
function shareUncopiable(base: Material, material: Material, made: BaseTexture[]): BaseTexture[] {
  const own = new Set(made);
  const b = base as unknown as Record<string, unknown>, m = material as unknown as Record<string, unknown>;
  let shared = false;
  for (const key of Object.keys(m)) {
    const copy = m[key], from = b[key];
    if (!(copy instanceof BaseTexture) || !own.has(copy) || !(from instanceof BaseTexture)) continue;
    if (copy.getInternalTexture() || !from.getInternalTexture()) continue;
    m[key] = from;
    own.delete(copy);
    copy.dispose();
    shared = true;
  }
  if (shared) material.markAsDirty(Constants.MATERIAL_TextureDirtyFlag);
  return [...own];
}

/** Something that says when it's disposed (a material, a texture). */
interface Disposes<T> {
  readonly onDisposeObservable: Observable<T>;
}

/**
 * Run `gone` once, the first time one of `owners` is disposed (a copy or multi-material made from them is
 * stale then). The subscriptions end when `target` is disposed itself, so nothing outlives it.
 */
export function onOwnerDisposed<T, O>(target: Disposes<T>, owners: readonly Disposes<O>[], gone: () => void): void {
  let fired = false;
  const observers = [...new Set(owners)].map((o) =>
    o.onDisposeObservable.add(() => {
      if (fired) return;
      fired = true;
      gone();
    }),
  );
  target.onDisposeObservable.addOnce(() => {
    for (const observer of observers) observer.remove();
  });
}
