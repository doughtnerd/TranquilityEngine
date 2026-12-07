/**
 * The scene view's lightmap debug views on the Babylon backend (ADR 0690 §8): the materials. What each mesh draws as
 * is renderer-neutral (`render/lightmaps/debugView.ts`); the mesh feature swaps a renderer mesh's material for the one
 * here while a view is on, as the LOD levels view swaps in its tints (ADR 0542 §7).
 *
 * - **Flat:** a lit standard material in the colour, with a quarter of it emissive so shapes stay readable (the LOD
 *   tints' recipe).
 * - **Checker:** the same, its diffuse times a 2 × 2 white and grey checker sampled on UV2 with nearest filtering,
 *   tiled so each cell is one lightmap texel (`uScale = cells / 2`: a tile holds two cells).
 * - **Baked:** one white PBR material with no specular (`metallicF0Factor` 0) and no real-time lights: the lightmap
 *   plugin (`lightmapPlugin.ts`) puts the lightmap where its environment irradiance would be, so it shows the baked
 *   light alone. The mesh feature keeps such meshes in their lightmapped batch.
 *
 * Materials are made on first use and kept, by look, until `dispose`. Not public API (ADR 0010).
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { lookKey, type LightmapDebugLook } from "../lightmaps/debugView";

/** The checker's two cells, as 0–255 grey levels (white, and dark enough to read under any tint). */
const CHECKER = [255, 150] as const;

const color3 = (c: number) => new Color3(((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255);

/** @internal The lightmap debug views' materials for one Babylon scene. */
export class LightmapDebugMaterials {
  private readonly materials = new Map<string, Material>();

  constructor(private readonly scene: Scene) {}

  /** The material that draws `look` (made on first use). */
  of(look: LightmapDebugLook): Material {
    const key = lookKey(look);
    let m = this.materials.get(key);
    if (!m) this.materials.set(key, (m = this.make(look, key)));
    return m;
  }

  dispose(): void {
    for (const m of this.materials.values()) m.dispose(false, true);
    this.materials.clear();
  }

  private make(look: LightmapDebugLook, key: string): Material {
    const name = `myco-lightmap-debug-${key}`;
    if (look.kind === "baked") {
      const m = new PBRMaterial(name, this.scene);
      m.albedoColor = Color3.White();
      m.metallic = 0;
      m.roughness = 1;
      m.metallicF0Factor = 0; // no specular: the baked light alone
      m.disableLighting = true; // no real-time lights
      return m;
    }
    const m = new StandardMaterial(name, this.scene);
    const c = color3(look.color);
    m.diffuseColor = c;
    m.specularColor = Color3.Black();
    m.emissiveColor = c.scale(0.25);
    if (look.kind === "checker") {
      const [a, b] = CHECKER;
      const t = RawTexture.CreateRGBATexture(new Uint8Array([a, a, a, 255, b, b, b, 255, b, b, b, 255, a, a, a, 255]), 2, 2, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
      t.name = `${name}:checker`;
      t.wrapU = t.wrapV = Constants.TEXTURE_WRAP_ADDRESSMODE;
      t.coordinatesIndex = 1; // UV2
      t.uScale = look.cells[0] / 2;
      t.vScale = look.cells[1] / 2;
      t.uOffset = look.offset[0] / 2;
      t.vOffset = look.offset[1] / 2;
      m.diffuseTexture = t;
    }
    return m;
  }
}
