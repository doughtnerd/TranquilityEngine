// The Lightmaps plugin's runtime half (ADR 0690 §8). Drawing a scene's baked lightmaps is the renderer core's
// (`render/lightmaps/`, `render/babylon/lightmapPlugin.ts`): games read `<scene>.lightmaps/` with or without this plugin,
// as they draw baked light probes. So the runtime half registers nothing; the plugin's work is in its editor half (the
// Lighting panel and the bake).
import type { RuntimePlugin } from "../../runtimeContext";
import { lightmapsManifest } from "../manifest";

export const lightmapsRuntimePlugin: RuntimePlugin = {
  manifest: lightmapsManifest,
  activate() {},
};
