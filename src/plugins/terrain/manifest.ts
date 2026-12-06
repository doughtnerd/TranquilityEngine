// The Terrain plugin's manifest (ADR 0689 §2), shared by its runtime and editor halves.
import type { PluginManifest } from "../manifest";

export const terrainManifest: PluginManifest = {
  name: "myco.terrain",
  title: "Terrain",
  description: "Heightmap terrain with splat layers: the Terrain component, its asset, its drawing and its sculpt and paint tools.",
  // First-party plugins carry the engine's version: keep in step with package.json's "version".
  version: "1.0.0",
  // Where the Add Component menu lists its Components.
  componentCategories: {
    Rendering: ["engine.Terrain"],
  },
};
