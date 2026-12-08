// The Lightmaps plugin's editor half (ADR 0690 §8): the Lighting panel (the scene's Lightmapping settings, Bake,
// Cancel, Clear, the out-of-date state and the atlas previews) and the `lightmaps` asset kind (a scene's
// `<scene>.lightmaps/lightmaps.json`, which opens the Lighting panel), and under a Mesh Renderer that contributes GI, its
// model's lightmap UVs generated and stored (ADR 0695 as amended). The bake itself is `bake.ts`.
import type { EditorPlugin } from "../../../editor/sdk";
import { editor } from "../../../editor/sdk";
import { lightmapsManifest } from "../manifest";

/** The Lighting panel's id. */
export const LIGHTING_PANEL = "lighting";

/** A light bulb over a grid, stroked in a 24×24 box. */
const LIGHTMAPS_ICON = "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9V16h7v-2.1A6 6 0 0 0 12 3z";

export const lightmapsEditorPlugin: EditorPlugin = {
  manifest: lightmapsManifest,
  activate(context) {
    context.registerPanel({
      id: LIGHTING_PANEL,
      title: "Lighting",
      view: () => import("./LightingPanel").then((m) => m.LightingPanel),
      beside: "inspector",
      onDemand: true,
      single: true,
    });
    // Made only by the bake: no format, no New… entry. Every file under the folder is the bake's; games read it beside
    // the scene (`render/lightmaps/worldLightmaps.ts`), so exports ship it like any project file.
    context.registerAssetKind({
      id: "lightmaps",
      extensions: [".lightmaps/lightmaps.json"],
      label: "Lightmaps",
      icon: LIGHTMAPS_ICON,
      open: () => editor.showPanel(LIGHTING_PANEL),
    });
    context.registerInspectorSection("engine.MeshRenderer", () => import("./MeshRendererLightmapSection").then((m) => m.MeshRendererLightmapSection), { single: true });
  },
};
