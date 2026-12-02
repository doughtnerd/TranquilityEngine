// The Water plugin's manifest (ADR 0133, 0140), shared by its runtime and editor halves.
import type { PluginManifest } from "../manifest";

export const waterManifest: PluginManifest = {
  name: "myco.water",
  title: "Water",
  description: "The WaterSurface, WaterWake and WaterDisturber components and their drawing.",
  // First-party plugins carry the engine's version: keep in step with package.json's "version".
  version: "1.0.0",
  // Where the Add Component menu lists its Components.
  componentCategories: {
    Rendering: ["engine.WaterSurface", "engine.WaterWake", "engine.WaterDisturber"],
  },
  // Moving colliders disturb the water (ADR 0663) when the Physics plugin is on.
  optionalDependencies: {
    "myco.physics": "1.0.0",
  },
};
