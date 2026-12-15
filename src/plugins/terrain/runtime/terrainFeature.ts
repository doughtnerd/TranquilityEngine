// The Terrain plugin's render feature (ADR 0689 §2): `TerrainRenderer` (renderer-neutral: uploads and patch selection)
// over `BabylonTerrainDrawing` (the Babylon objects, in `render/babylon/terrain/` with the rest of the Babylon code,
// ADR 0075), and each terrain's details (ADR 0761: `DetailField` over `BabylonTerrainDetails`). Loaded the first time a World has a Terrain (ADR 0083), so neither is in the `myco` module.
import type { BabylonFeatureFactory } from "../../../engine/render/babylon/feature";
import { BabylonTerrainDetails } from "../../../engine/render/babylon/terrain/detailDrawing";
import { BabylonTerrainDrawing, canvasImageLoader, terrainCameraInfo } from "../../../engine/render/babylon/terrain/terrainDrawing";
import { Assets, normalizeAssetPath } from "../../../engine/scene/Assets";
import { meshesIfLoaded } from "../../../engine/scene/models";
import { grassClump } from "./grassClump";
import { patchIndices, patchPositions } from "./patchIndices";
import { TerrainRenderer } from "./terrainRenderer";

declare module "../../../engine/render/RenderSurface" {
  interface RenderFeatureDiagnostics {
    /**
     * The Terrain plugin's drawing (ADR 0689 §2): terrains drawn, their patches, and patches split to balance neighbours;
     * their details (ADR 0761): cells built, instances drawn before distance thinning, and chunk draws per detail.
     */
    terrain?: { terrains: number; patches: number; balanced: number; details: { cells: number; instances: number; chunks: number } };
  }
}

/** @internal Builds the feature from the renderer's shared services. */
export const createTerrainFeature: BabylonFeatureFactory = (host) => {
  const indices = new Map<number, Uint16Array>();
  const geometry = {
    positions: patchPositions(),
    indices(mask: number): Uint16Array {
      let i = indices.get(mask);
      if (!i) indices.set(mask, (i = patchIndices(mask)));
      return i;
    },
  };
  const images = canvasImageLoader((ref) => Assets.bytes(normalizeAssetPath(ref)));
  // Detail meshes and materials as a MeshRenderer's (ADR 0761 §3): models through the model cache, materials through the library.
  const sources = {
    grass: grassClump(),
    meshes: meshesIfLoaded,
    material: (path: string) => host.materials.material(path),
    slotMaterials: (req: { mesh: string; material: string }, src: Parameters<typeof host.materials.slotMaterials>[1]) => host.materials.slotMaterials(req, src),
    isGraph: (m: Parameters<typeof host.materials.isGraph>[0]) => host.materials.isGraph(m),
    warnOnce: (key: string, message: string) => host.warnOnce(key, message),
  };
  return new TerrainRenderer({
    create: (name) => new BabylonTerrainDrawing(host.scene, name, geometry, images),
    createDetails: (name) => new BabylonTerrainDetails(host.scene, name, sources),
    view: (ctx, out) => terrainCameraInfo(ctx?.viewCamera ?? (host.scene.activeCamera as Parameters<typeof terrainCameraInfo>[0]), out),
  });
};
