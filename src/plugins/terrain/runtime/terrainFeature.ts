// The Terrain plugin's render feature (ADR 0689 §2): `TerrainRenderer` (what to upload and which patches to draw) over the
// backend's terrain drawing, which the host gives it through the `terrain` built-in drawer (ADR 0827 §2.3, `render/feature/
// terrain.ts`). The plugin hands the drawer what is its own: the patch grid, the grass clump and the feature itself; the
// drawer draws (`TerrainDrawingPort` for each terrain, `TerrainDetailsPort` for its details, ADR 0761). Loaded the first
// time a World has a Terrain (ADR 0083), so neither is in the `myco` module. Names no backend.
import { defineRenderFeature, type RenderFeatureFactory } from "../../../engine/render/feature";
import type { TerrainBuiltinOptions } from "../../../engine/render/feature";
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

/** What the plugin hands the `terrain` drawer: the patch grid, the grass clump and its feature over the drawer's drawing. */
export function terrainOptions(): TerrainBuiltinOptions {
  const indices = new Map<number, Uint16Array>();
  return {
    geometry: {
      positions: patchPositions(),
      indices(mask: number): Uint16Array {
        let i = indices.get(mask);
        if (!i) indices.set(mask, (i = patchIndices(mask)));
        return i;
      },
    },
    grass: grassClump(),
    feature: (drawing) => new TerrainRenderer(drawing),
  };
}

/** @internal Builds the feature from the host's `terrain` drawer. */
export const createTerrainFeature: RenderFeatureFactory = defineRenderFeature((host) => host.makeBuiltin("terrain", terrainOptions()));
