// The Lightmaps plugin's manifest (ADR 0690 §8), shared by its runtime and editor halves.
import type { PluginManifest } from "../manifest";

export const lightmapsManifest: PluginManifest = {
  name: "myco.lightmaps",
  title: "Lightmaps",
  description: "Baked lighting for static scenes: the Lighting panel (settings, Bake, Clear), the lightmaps asset kind and light probe volumes baked by the same tracer.",
  // First-party plugins carry the engine's version: keep in step with package.json's "version".
  version: "1.0.0",
  // Editor tooling: drawing baked lightmaps is the renderer core's (`render/lightmaps/`), so the server has nothing to run.
  server: false,
};
