// The core asset kinds (ADR 0143): scenes, prefabs, images, audio, render textures, scripts and the
// plain text files, registered through the same `AssetKindContribution` plugins use, the way
// `ui/inspectorSections.builtin.ts` registers the built-in Inspector sections. They are Core, not a
// plugin (GLOSSARY.md): they can't be disabled and appear in no manifest. `main.tsx` registers them
// at boot; tests that resolve kinds call `useCoreAssetKinds()` (`testing/coreAssetKinds.ts`).
// Views load on first use (ADR 0083); scene switching and creating files load with the session.
// Scenes and render textures declare their New… entries here, as plugins' kinds do (ADR 0149).
import { AUDIO_EXTENSIONS } from "../engine/audio/audioFiles";
import { openSpriteEditor } from "./assetImport";
import type { SceneDocument } from "./document";
import { IMAGE_SUB_ASSETS } from "./imageSubAssets";
import { actionSetKind } from "./actionSetKind";
import { inputContextKind } from "./inputContextKind";
import { lensFlareFormat } from "./lensFlareEditorLogic";
import { wouldNest } from "./prefabNesting";
import { assetKinds, type AssetKindContribution, type AssetSceneNodes } from "./contributions";
import { STRINGS_ASSET_KIND } from "./stringsKind";

const CODE_ICON = "M9 8l-4 4 4 4M15 8l4 4-4 4M13 6l-2 12";
const FILE_ICON = "M7 3h7l5 5v13H7zM14 3v5h5";

/** A node at `position` with one component reading the asset (`field: asset:<path>`); the node insertion names it after the file (ADR 0246). */
const assetNode = (type: string, field: string) => (path: string, position: readonly [number, number, number] = [0, 0, 0]) => [
  { components: [{ type: "engine.Transform", data: { position: [...position] } }, { type, data: { [field]: `asset:${path}` } }] },
];

const switchScene = (path: string) => void import("./session").then((m) => m.switchScene(path));

/**
 * Scene and prefab instances: placed only by a drop on the scene view (a Transform override placing it; the
 * prefab's own position applies otherwise), and never inside themselves.
 */
const instanceNodes: AssetSceneNodes = {
  keepsOwnPosition: true,
  nodes: (path, position) => [{ prefab: path, ...(position ? { overrides: [{ component: "engine.Transform", field: "position", value: [...position] }] } : {}) }],
  whyNot: (doc: SceneDocument, path: string) => (wouldNest(path, doc.path) ? "it would end up inside itself" : null),
};

/** Every core kind, in the order they register. */
const CORE_ASSET_KINDS: readonly AssetKindContribution[] = [
  {
    id: "scene",
    extensions: [".scene.json"],
    label: "Scene",
    icon: "M4 5h16v14H4zM4 15l4.5-4.5 3.5 3.5 2.5-2.5L20 17M15.5 8.5h.01",
    open: switchScene,
    referencedAs: ["scene"],
    preview: "scene",
    folder: "scenes",
    create: { label: "New Scene", create: (folder) => import("./newScene").then((m) => m.createScene(folder)) },
    addToScene: instanceNodes,
  },
  {
    id: "prefab",
    extensions: [".prefab.json"],
    label: "Prefab",
    icon: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5",
    open: switchScene,
    inspector: () => import("./ui/PrefabInspector").then((m) => m.PrefabInspector),
    referencedAs: ["prefab"],
    preview: "prefab",
    addToScene: instanceNodes,
  },
  {
    id: "image",
    extensions: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"],
    label: "Image",
    icon: FILE_ICON, // images show themselves; the icon shows only while one loads
    open: (path) => openSpriteEditor(path),
    referencedAs: ["texture", "sprite"],
    slices: true,
    // Its slices (`sprite`) and flipbooks (`animclip`) are what asset fields take on their own (ADR 0371, 0373).
    subAssets: IMAGE_SUB_ASSETS,
    // A sprite showing the image, or a slice of it (`images/sheet.png#walk_0`, named after the slice).
    addToScene: { nodes: assetNode("engine.SpriteRenderer", "sprite") },
    importSettings: {
      preview: () => import("./ui/ImageImportSettings").then((m) => m.ImagePreview),
      view: () => import("./ui/ImageImportSettings").then((m) => m.ImageImportSettings),
    },
  },
  {
    id: "audio",
    extensions: AUDIO_EXTENSIONS,
    label: "Audio",
    icon: "M9 17V6l10-2v11M9 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 15a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z",
    referencedAs: ["audio"],
    preview: "audio",
    addToScene: { nodes: assetNode("engine.AudioSource", "clip") },
    importSettings: {
      preview: () => import("./assetPreview").then((m) => m.AudioPreview),
      view: () => import("./ui/AudioImportSettings").then((m) => m.AudioImportSettings),
    },
  },
  {
    // Core, as Unity's render texture asset (ADR 0143).
    id: "rendertexture",
    extensions: [".rendertexture.json"],
    label: "Render Texture",
    icon: "M4 5h16v14H4zM8 9h8v6H8zM4 5l4 4M20 5l-4 4M4 19l4-4M20 19l-4-4",
    inspector: () => import("./ui/RenderTextureInspector").then((m) => m.RenderTextureInspector),
    referencedAs: ["rendertexture"],
    create: { label: "New Render Texture", category: "Rendering", create: (folder) => import("./renderTextureAssets").then((m) => m.createRenderTexture(folder)) },
  },
  // IES photometric profiles (ADR 0688): core, as the Light component that takes them is. Plain text (LM-63).
  { id: "ies", extensions: [".ies"], label: "IES Profile", icon: "M9 3h6l2 6H7zM12 9v3M6 21l6-9 6 9M3 17l9-5 9 5", referencedAs: ["ies"], codeEditor: true },
  // Lens flare assets (ADR 0785 §4.2): core, as the LensFlare component that takes them is. The Inspector edits the elements
  // (`ui/LensFlareInspector.tsx`); double-clicking still opens the JSON in the Code panel.
  {
    id: "lensflare",
    extensions: [".lensflare.json"],
    label: "Lens Flare",
    icon: "M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0M3 21l18-18M17 7m-1.5 0a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0",
    format: lensFlareFormat,
    folder: "flares",
    inspector: () => import("./ui/LensFlareInspector").then((m) => m.LensFlareInspector),
    create: { label: "New Lens Flare", category: "Rendering", what: "lens flares" },
    referencedAs: ["lensflare"],
    codeEditor: true,
  },
  // String tables and translations (ADR 0356 §1): asset documents the Localisation panel edits.
  STRINGS_ASSET_KIND,
  // Input contexts (ADR 0336): core, as the input system is.
  inputContextKind as AssetKindContribution,
  // Action sets as assets (ADR 0433), edited in the Input dialog with the contexts.
  actionSetKind as AssetKindContribution,
  { id: "json", extensions: [".json"], label: "JSON", icon: "M9 4H8a2 2 0 0 0-2 2v3a2 2 0 0 1-2 2 2 2 0 0 1 2 2v3a2 2 0 0 0 2 2h1M15 4h1a2 2 0 0 1 2 2v3a2 2 0 0 0 2 2 2 2 0 0 0-2 2v3a2 2 0 0 1-2 2h-1", codeEditor: true },
  { id: "xml", extensions: [".xml"], label: "XML", icon: CODE_ICON, codeEditor: true },
  { id: "script", extensions: [".ts"], label: "Script", icon: CODE_ICON, codeEditor: true }, // `.d.ts` is no script (the asset kind module)
  { id: "javascript", extensions: [".js", ".mjs", ".cjs"], label: "JS", icon: CODE_ICON, codeEditor: true },
  { id: "typescript", extensions: [".mts", ".cts"], label: "TS Module", icon: CODE_ICON, codeEditor: true },
  { id: "text", extensions: [".md", ".txt"], label: "Text", icon: "M7 3h7l5 5v13H7zM14 3v5h5M10 12h6M10 15h6M10 18h4", codeEditor: true },
];

/** Register the core kinds. Returns a function that removes them again (for tests). */
export function registerCoreAssetKinds(): () => void {
  const undo = CORE_ASSET_KINDS.map((kind) => assetKinds.register(kind));
  return () => undo.forEach((u) => u());
}
