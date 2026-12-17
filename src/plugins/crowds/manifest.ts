// The Crowds plugin's manifest (ADR 0786 §4), shared by its runtime and editor halves: the Crowd component, crowd sets
// and lanes, the simulation, hero promotion and the rows the renderer draws crowds from.
import type { PluginManifest } from "../manifest";

export const crowdsManifest: PluginManifest = {
  name: "myco.crowds",
  title: "Crowds",
  description: "Crowds of thousands on lanes: the Crowd component, crowd sets, lanes, heroes and Bake crowd.",
  // First-party plugins carry the engine's version: keep in step with package.json's "version".
  version: "1.0.0",
  // Clips and heroes' Animators are the Animation plugin's (ADR 0786 §4.1).
  dependencies: {
    "myco.animation": "1.0.0",
  },
  // Where the Add Component menu lists its Components.
  componentCategories: {
    Animation: ["engine.Crowd"],
  },
};
