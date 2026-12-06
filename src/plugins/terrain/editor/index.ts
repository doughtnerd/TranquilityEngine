// The Terrain plugin's editor half (ADR 0689 §2): the `terrain` asset kind (`*.terrain.json`, made from New… › Terrain
// and added to a scene as a node with a Terrain and a TerrainCollider), the Terrain card's tools (brush, Import
// heightmap, Undo / Redo) and the scene view's terrain tool that sculpts and paints with them.
import type { EditorPlugin } from "../../../editor/sdk";
import { terrainManifest } from "../manifest";
import { defaultTerrainSettings, formatTerrain, parseTerrain } from "../runtime/format";
import { terrainTool } from "./terrainTool";

/** Hills under a horizon line, stroked in a 24×24 box. */
const TERRAIN_ICON = "M2 19l6-8 4 5 3-4 7 7zM2 21h20";

export const terrainEditorPlugin: EditorPlugin = {
  manifest: terrainManifest,
  activate(context) {
    context.registerAssetKind({
      id: "terrain",
      extensions: [".terrain.json"],
      label: "Terrain",
      icon: TERRAIN_ICON,
      folder: "terrain",
      referencedAs: ["terrain"],
      format: {
        parse: (raw, path) => {
          const { settings, problems } = parseTerrain(raw, path);
          return { value: settings, problems: problems.map((p) => ({ message: p.message })) };
        },
        format: formatTerrain,
        empty: defaultTerrainSettings,
      },
      // A flat terrain: its pngs are written beside it the first time it is sculpted or painted.
      create: { label: "New Terrain", name: "Terrain", what: "terrains", category: "Rendering" },
      addToScene: {
        nodes: (path, position = [0, 0, 0]) => [
          {
            name: "Terrain",
            components: [
              { type: "engine.Transform", data: { position: [...position] } },
              { type: "engine.Terrain", data: { terrain: `asset:${path}` } },
              { type: "engine.TerrainCollider" },
            ],
          },
        ],
      },
    });
    context.registerInspectorSection("engine.Terrain", () => import("./TerrainSection").then((m) => m.TerrainSection), { single: true });
    context.registerViewportTool(terrainTool);
  },
};
