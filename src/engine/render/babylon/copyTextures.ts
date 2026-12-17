/**
 * @internal The colour texture of a built-in material's copy (ADR 0049, 0107, 0371, 0566): a `texture` value a script
 * Material or a renderer's overrides give it, loaded onto it when it arrives, and the one rule for a copy taken before
 * its base's textures loaded: it takes the base's maps (normal, emission, metal-roughness, occlusion), and the base's
 * colour texture unless it asks for its own.
 */
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { GraphValue } from "../../scene/shaderGraph";
import { textureValue } from "../materialResolution";

/** @internal */
export class CopyTextures {
  /** The image each copy's `texture` value asks for: null the base's, "" none (absent: no value applied). */
  private readonly wanted = new WeakMap<Material, string | null>();

  constructor(
    private readonly scene: Scene,
    private readonly load: (image: string) => Promise<Texture>,
  ) {}

  /** `values`' `texture` on `m`, a copy of `base` (or `base` itself, a shared Material in place); the base's texture without one. */
  apply(m: PBRMaterial, base: PBRMaterial, values: Record<string, GraphValue>): void {
    const image = textureValue(values);
    this.wanted.set(m, image);
    if (image === null) m.albedoTexture = base.albedoTexture;
    else if (!image) m.albedoTexture = null;
    else
      this.load(image)
        .then((tex) => {
          // Still wanting this image, and not disposed meanwhile.
          if (this.wanted.get(m) === image && this.scene.materials.includes(m)) m.albedoTexture = tex;
        })
        .catch((err) => console.error(`[myco] failed to load texture "${image}":`, err));
  }

  /** Whether `m` has a `texture` value of its own applied (an image, or "" for none). */
  ownsTexture(m: PBRMaterial): boolean {
    return typeof this.wanted.get(m) === "string";
  }

  /** Whether `m`'s `texture` value names `image` (normalized). */
  asksFor(m: Material, image: string): boolean {
    return this.wanted.get(m) === image;
  }

  /**
   * A copy taken before its base's textures loaded takes them when they arrive (`followTextures`): its maps, and the
   * colour texture unless it has a `texture` value of its own. A texture the copy already has is kept (Babylon's clone gave it its own
   * copy of the base's, which a slot's live texture transform moves, ADR 0371).
   */
  follow(copy: PBRMaterial, base: PBRMaterial): void {
    if (copy === base) return;
    followTextures(copy, base, this.ownsTexture(copy));
  }
}

/**
 * @internal The rule `CopyTextures.follow` applies, for a copy of `base` taken before `base`'s textures loaded: each map
 * the copy lacks and `base` now has, it takes (its colour texture only when `ownColour` is false: a `texture` value of
 * its own). The normal map, emission, metal-roughness and occlusion maps: a glTF's emissive map (the night city's signs)
 * loads late as its colour does. A reflection probe's copy of a copy (`probeCopies.ts`, no texture values) follows its
 * base the same way.
 */
export function followTextures(copy: PBRMaterial, base: PBRMaterial, ownColour: boolean): void {
  if (!copy.albedoTexture && base.albedoTexture && !ownColour) copy.albedoTexture = base.albedoTexture;
  if (!copy.bumpTexture && base.bumpTexture) copy.bumpTexture = base.bumpTexture;
  if (!copy.emissiveTexture && base.emissiveTexture) copy.emissiveTexture = base.emissiveTexture;
  if (!copy.metallicTexture && base.metallicTexture) copy.metallicTexture = base.metallicTexture;
  if (!copy.ambientTexture && base.ambientTexture) copy.ambientTexture = base.ambientTexture;
}
