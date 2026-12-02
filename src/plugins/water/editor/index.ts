// The Water plugin's editor half (ADR 0663 §2): the `waterDepth` asset kind (`.waterdepth`, the baked shore maps
// `WaterSurface.depthMap` references), the WaterSurface Inspector's "Bake shoreline" and the WaterWake Inspector's
// "Bake footprint" (ADR 0665).
import type { EditorPlugin } from "../../../editor/sdk";
import { waterManifest } from "../manifest";

/** Waves over a sloping sea floor, stroked in a 24×24 box. */
const WATER_DEPTH_ICON = "M3 7c2-2 4-2 6 0s4 2 6 0 4-2 6 0M3 12c2-2 4-2 6 0s4 2 6 0 4-2 6 0M3 21l18-5v5z";

export const waterEditorPlugin: EditorPlugin = {
  manifest: waterManifest,
  activate(context) {
    // Binary, made only by the bake: no format, no New… entry. Exports ship it like any referenced project file.
    context.registerAssetKind({
      id: "waterDepth",
      extensions: [".waterdepth"],
      label: "Water Depth Map",
      icon: WATER_DEPTH_ICON,
      referencedAs: ["waterDepth"],
    });
    context.registerInspectorSection("engine.WaterSurface", () => import("./ShorelineBakeSection").then((m) => m.ShorelineBakeSection), { single: true });
    context.registerInspectorSection("engine.WaterWake", () => import("./WakeFootprintSection").then((m) => m.WakeFootprintSection), { single: true });
  },
};
