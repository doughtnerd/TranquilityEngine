// The Terrain plugin's render feature (ADR 0689 §2): `TerrainRenderer` (renderer-neutral: uploads and patch selection)
// over `BabylonTerrainDrawing` (the Babylon objects, in `render/babylon/terrain/` with the rest of the Babylon code,
// ADR 0075). Loaded the first time a World has a Terrain (ADR 0083), so neither is in the `myco` module.
import type { BabylonFeatureFactory } from "../../../engine/render/babylon/feature";
import { BabylonTerrainDrawing, canvasImageLoader, terrainCameraInfo } from "../../../engine/render/babylon/terrain/terrainDrawing";
import { Assets, normalizeAssetPath } from "../../../engine/scene/Assets";
import { patchIndices, patchPositions } from "./patchIndices";
import { TerrainRenderer } from "./terrainRenderer";

declare module "../../../engine/render/RenderSurface" {
  interface RenderFeatureDiagnostics {
    /** The Terrain plugin's drawing (ADR 0689 §2): terrains drawn, their patches, and patches split to balance neighbours. */
    terrain?: { terrains: number; patches: number; balanced: number };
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
  return new TerrainRenderer({
    create: (name) => new BabylonTerrainDrawing(host.scene, name, geometry, images),
    view: (ctx, out) => terrainCameraInfo(ctx?.viewCamera ?? (host.scene.activeCamera as Parameters<typeof terrainCameraInfo>[0]), out),
  });
};
