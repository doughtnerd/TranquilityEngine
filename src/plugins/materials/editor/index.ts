// The Materials plugin's editor half (ADR 0133: Material and Shader together; ADR 0134): the
// `material`, `shader` (`*.shader.json`, ADR 0106), `shadergraph` and `shadersubgraph` asset kinds (New… entries, Inspector views, opening
// graphs in the Shader Graph panel, accepted by material fields, thumbnails), their asset formats and
// the Shader Graph panel. Other editor code still compares these kind ids (dropping a material on a
// mesh, model material slots, the particle graph's material list); only the definitions live here.
import { builtinFogGraph, FOG_GRAPH_BUILTIN } from "../../../engine/render/shaderGraph/fogGraph";
import { materialsManifest } from "../manifest";
import { diffusionProfileFormat } from "./diffusionProfileEditorLogic";
import { materialFormat, shaderAssetFormat } from "./materialFormat";
import { createShader } from "./shaderAssets";
import { SHADER_GRAPH_PANEL } from "./shaderGraphAssets";
import { shaderGraphFormat, shaderSubgraphFormat } from "./shaderGraphFormat";
import { editor, type EditorPlugin } from "../../../editor/sdk";

/** A sphere with a highlight, stroked in a 24×24 box. */
const MATERIAL_ICON = "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM6 9a7 7 0 0 1 6-4";
/** A droplet with a ring of scatter around it, stroked in a 24x24 box. */
const DIFFUSION_ICON = "M12 4c3 4 5 6.5 5 9a5 5 0 0 1-10 0c0-2.5 2-5 5-9zM4 20h16";
/** A page with a folded corner: the file icon graphs have always shown until their thumbnail renders. */
const GRAPH_ICON = "M7 3h7l5 5v13H7zM14 3v5h5";

/** A hand-written shader: a page with code brackets, stroked in a 24×24 box. */
const SHADER_ICON = "M7 3h7l5 5v13H7zM14 3v5h5M10.5 12l-2 2.5 2 2.5M14.5 12l2 2.5-2 2.5";

const shaderGraphInspector = () => import("./MaterialInspector").then((m) => m.ShaderGraphInspector);

export const materialsEditorPlugin: EditorPlugin = {
  manifest: materialsManifest,
  activate(context) {
    context.registerAssetKind({
      id: "material",
      extensions: [".material.json"],
      label: "Material",
      icon: MATERIAL_ICON,
      format: materialFormat,
      folder: "materials",
      inspector: () => import("./MaterialInspector").then((m) => m.MaterialInspector),
      create: { label: "New Material", category: "Rendering", what: "materials" },
      referencedAs: ["material"],
      preview: "material",
    });
    // Diffusion profiles (ADR 0785 §5): `.diffusion.json` files that skin, eye and subsurface materials' Diffusion Profile
    // fields take (with the built-in Skin, Foliage and Wax); New Diffusion Profile starts from the skin defaults.
    context.registerAssetKind({
      id: "diffusion",
      extensions: [".diffusion.json"],
      label: "Diffusion Profile",
      icon: DIFFUSION_ICON,
      format: diffusionProfileFormat,
      folder: "materials",
      inspector: () => import("./DiffusionProfileInspector").then((m) => m.DiffusionProfileInspector),
      create: { label: "New Diffusion Profile", category: "Rendering", what: "diffusion profiles" },
      referencedAs: ["diffusion"],
    });
    context.registerAssetKind({
      id: "shader",
      extensions: [".shader.json"],
      label: "Shader",
      icon: SHADER_ICON,
      // The asset's JSON opens in the Code panel, as `.shader.json` always has; the Material inspector reads it.
      open: (path) => editor.assets.openScript(path),
      format: shaderAssetFormat,
      folder: "shaders",
      create: { label: "New Shader", category: "Shader", create: createShader },
    });
    context.registerAssetKind({
      id: "shadergraph",
      extensions: [".shadergraph.json"],
      label: "Shader Graph",
      icon: GRAPH_ICON,
      format: shaderGraphFormat,
      folder: "shaders",
      panel: SHADER_GRAPH_PANEL,
      inspector: shaderGraphInspector,
      create: { label: "New Shader Graph", category: "Shader", what: "shader graphs" },
      // ADR 0676: a fog graph starts as a copy of the built-in one (height fog with drifting noise).
      moreCreates: [{ label: "New Fog Shader Graph", category: "Shader", name: "New Fog Graph", what: "shader graphs", value: () => builtinFogGraph(FOG_GRAPH_BUILTIN)! }],
      // A material field takes a graph too: it draws with the graph's defaults.
      referencedAs: ["material"],
      preview: "shadergraph",
    });
    context.registerAssetKind({
      id: "shadersubgraph",
      extensions: [".shadersubgraph.json"],
      label: "Sub Graph",
      icon: GRAPH_ICON,
      format: shaderSubgraphFormat,
      folder: "shaders",
      panel: SHADER_GRAPH_PANEL,
      inspector: shaderGraphInspector,
      create: { label: "New Shader Sub Graph", category: "Shader", name: "New Sub Graph", what: "sub-graphs" },
      referencedAs: ["shadersubgraph"],
    });
    context.registerPanel({
      id: SHADER_GRAPH_PANEL,
      title: "Shader Graph",
      view: () => import("./ShaderGraphPanel").then((m) => m.ShaderGraphPanel),
      // In the default layout, the tab after the Scene view.
      beside: "scene",
    });
  },
};
