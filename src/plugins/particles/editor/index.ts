// The Particles plugin's editor half (ADR 0133: effects, sub-graphs and custom blocks together; ADR
// 0134): the `particles`, `particlesubgraph` and `particleblock` asset kinds (New… entries, Inspector
// views, opening in the Particle Graph, accepted by effect fields, thumbnails; an effect added to a scene is a node playing it), their asset formats,
// the Particle Graph panel and the ParticleSystem's Inspector section; and (ADR 0146) the Hierarchy's Create
// Particle System, the scene view's particle preview with its overlay, and moving embedded effects into
// assets when a scene opens; (ADR 0671) the `effecttype` asset kind (New Effect Type, its Inspector form, accepted by
// the Blackboard's and the ParticleSystem's Effect Type pickers) and the Play Stats panel's Particles table with what
// effect types culled.
import { editor, type EditorPlugin } from "../../../editor/sdk";
import { particlesTableRows } from "./particleStats";
import { particlesManifest } from "../manifest";
import { PARTICLE_GRAPH_PANEL, particleSystemComponents } from "./particleAssets";
import { migrateEmbeddedEffects } from "./particleMigration";
import { installParticlePreview } from "./particlePreview";
import { effectTypeFormat, particleBlockFormat, particlesFormat, particleSubgraphFormat } from "./particleFormat";

/** A page with a folded corner: the file icon effects have always shown until their thumbnail renders. */
const EFFECT_ICON = "M7 3h7l5 5v13H7zM14 3v5h5";
/** Two boxes wired through a third: a group of nodes used as one. */
const SUBGRAPH_ICON = "M4 6h5v4H4zM15 14h5v4h-5zM9 8h3v8h3M4 14h5v4H4z";
/** A stack of blocks. */
const BLOCK_ICON = "M5 4h14v5H5zM5 11h14v4H5zM5 17h14v3H5zM8 6.5h.01";
/** A dial with three steps: how an effect scales per quality. */
const EFFECT_TYPE_ICON = "M4 18a8 8 0 0 1 16 0M12 18l4-6M6.5 12.5l1 1M12 10v1.5M17.5 12.5l-1 1";

const assetInspector = () => import("./ui/ParticleInspector").then((m) => m.ParticleAssetInspector);

export const particlesEditorPlugin: EditorPlugin = {
  manifest: particlesManifest,
  activate(context) {
    context.registerAssetKind({
      id: "particles",
      extensions: [".particles.json"],
      label: "Particle Effect",
      icon: EFFECT_ICON,
      format: particlesFormat,
      folder: "effects",
      panel: PARTICLE_GRAPH_PANEL,
      inspector: () => import("./ui/ParticleInspector").then((m) => m.ParticleEffectInspector),
      create: { label: "New Particle Effect", category: "Effects", what: "particle effects" },
      referencedAs: ["particles"],
      preview: "particles",
      addToScene: { nodes: (path, position = [0, 0, 0]) => [{ components: particleSystemComponents(position, `asset:${path}`) }] },
    });
    context.registerAssetKind({
      id: "particlesubgraph",
      extensions: [".particlesubgraph.json"],
      label: "Particle Sub-graph",
      icon: SUBGRAPH_ICON,
      format: particleSubgraphFormat,
      folder: "effects",
      panel: PARTICLE_GRAPH_PANEL,
      inspector: assetInspector,
      create: { label: "New Particle Sub-graph", category: "Effects", what: "particle sub-graphs" },
      referencedAs: ["particlesubgraph"],
    });
    context.registerAssetKind({
      id: "particleblock",
      extensions: [".particleblock.json"],
      label: "Particle Block",
      icon: BLOCK_ICON,
      format: particleBlockFormat,
      folder: "effects",
      panel: PARTICLE_GRAPH_PANEL,
      inspector: assetInspector,
      create: { label: "New Particle Block", category: "Effects", what: "particle blocks" },
      referencedAs: ["particleblock"],
    });
    context.registerAssetKind({
      id: "effecttype",
      extensions: [".effecttype.json"],
      label: "Effect Type",
      icon: EFFECT_TYPE_ICON,
      format: effectTypeFormat,
      folder: "effects",
      inspector: () => import("./ui/EffectTypeInspector").then((m) => m.EffectTypeInspector),
      create: { label: "New Effect Type", category: "Effects", what: "effect types" },
      referencedAs: ["effecttype"],
    });
    // Play Stats (ADR 0671): systems, particles and what effect types culled, by reason.
    context.registerPlayStatsTable({ id: "myco.particles.stats", title: "Particles", rows: particlesTableRows });
    context.registerPanel({
      id: PARTICLE_GRAPH_PANEL,
      title: "Particle Graph",
      view: () => import("./ui/ParticleGraphPanel").then((m) => m.ParticleGraphPanel),
      // In the default layout, a tab beside the Scene view.
      beside: "scene",
    });
    // A ParticleSystem's effect is edited below its fields, not as raw JSON (ADR 0057).
    context.registerInspectorSection("engine.ParticleSystem", () => import("./ui/ParticleInspector").then((m) => m.ParticleSystemSection), { single: true });
    // Effects are assets (ADR 0060): Create Particle System writes a new one first, then adds the node
    // playing it. After Reflection Probe, as it has always been.
    context.registerHierarchyCreateEntry({
      id: "particle-system",
      label: "Particle System",
      name: "Particle System",
      after: "reflection-probe",
      category: "Effects", // the Create menus' Effects submenu (ADR 0383)
      createAsset: () => editor.assets.create("particles", { name: "Particle System" }),
      components: particleSystemComponents,
    });
    // The scene view's preview of the selected system (ADR 0057): kept in step on each scene view; its
    // controls float over the scene view.
    context.registerViewportTool({ id: "myco.particles.preview", install: (view) => installParticlePreview(view.engine) });
    context.registerPanelExtension({ id: "myco.particles.preview", panel: "scene", view: () => import("./ui/ParticlePreviewOverlay").then((m) => m.ParticlePreviewOverlay) });
    // Embedded effects (ADR 0057) move into assets when a scene opens in a project that can save (ADR 0060).
    context.registerSceneOpenMigration({ id: "myco.particles.embedded-effects", failure: "move the embedded particle effects out of", migrate: migrateEmbeddedEffects });
  },
};
