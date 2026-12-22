// Scene editor entry (ADR 0022, 0025, 0026). Renders the Preact layout on the start screen (ADR
// 0031): open a project folder (desktop editor only) or a sample. `?sample=<id>` opens a sample
// straight away. The desktop editor's window starts hidden instead, and opens the project its
// Projects window (projects.html) hands it (ADR 0059).
//
// Start-up order (ADR 0082): in the browser the start screen shows first, from the few modules it
// needs (as the desktop Projects window does), while the editor's layout, the session and the engine
// load behind it; its buttons wait for the session if they are clicked first. Then the panels the
// layout shows load (ADR 0083), and once idle the rest of the panels and the engine's chunks.
import "./corePanels"; // first: the built-in panels (ADR 0182), before any plugin's and before the layout store loads
import "./plugins/editorBoot"; // then the plugins' contributions, before the layout store loads (ADR 0133)
import { registerCoreAssetKinds } from "./assetKinds.builtin";
import { registerCoreViewportTools } from "./viewportTools.builtin";
import { render } from "preact";
import { isTauri } from "../engine/platform/FileSystem";
import { keepShaderCodeIn } from "../engine/render/shaderCodeStore";
import { installCloseGuard } from "./dialogs";
import { layout } from "./layout/store";
import { installMessageLog } from "./messages";
import { setLodHost } from "../engine/models/lod/cache";
import { workerImportGenerators } from "../engine/models/lod/workerGenerator";
import { setLightmapUvHost } from "../engine/models/lightmapUv/cache";
import { setClusterHost } from "../engine/models/meshClusters";
import { BUILD_MESH_FIELDS, setDistanceFieldHost } from "../engine/models/distanceField/cache";
import { setTextureMeanCache } from "../engine/render/gi/textureMeans";
import { prefetchWhenIdle } from "./prefetch";
import { projectClusterCache, projectDistanceFieldCache, projectLightmapUvCache, projectLodCache, projectTextureMeanCache } from "./lodDiskCache";
import { projectDistanceFieldStore, projectLightmapUvStore } from "./lightmapUvStore";
import { findSample } from "./samples";
import { setStartActions, type StartActions } from "./startActions";
import { editorPlatform } from "./projectPlace";
import { installProjectTheme } from "./projectTheme";
import { installTheme } from "./theme";
import { AboutDialog } from "./ui/AboutDialog";
import "./ui/editor.css";
import "./ui/fonts";
import { NewProjectDialog } from "./ui/NewProjectDialog";
import { StartScreen } from "./ui/StartScreen";
import { forEachChildWindow } from "./windows/editorWindows";

// The core asset kinds (ADR 0143): every per-kind question is answered from the registered kinds.
registerCoreAssetKinds();
// The core viewport tools (ADR 0138): the scene view's tools for the engine's own Components (the planar reflection probe's mirror).
registerCoreViewportTools();
// Generated LOD levels (ADR 0542) and lightmap UVs (ADR 0690 §2): the editor generates them in one worker; lightmap UVs
// are also stored beside each model as `<model>.lightmapuv` (ADR 0695), which games, the export and tools read. Games
// never generate either. Cluster meshes (ADR 0781 §1) are built in the same worker. Each has a cache in the project's
// `.myco/` (`lodDiskCache.ts`); a project that can't be saved (a sample) keeps its in the editor's own storage instead.
const importGenerators = workerImportGenerators();
setLodHost({ generate: importGenerators.lods, cache: projectLodCache() });
setLightmapUvHost({ generate: importGenerators.lightmapUvs, cache: projectLightmapUvCache(), store: projectLightmapUvStore() });
setClusterHost({ generate: importGenerators.clusters, cache: projectClusterCache() });
// Mesh distance fields (ADR 0784 §1): built in the same worker, stored beside each model as `<model>.sdf`.
if (BUILD_MESH_FIELDS) setDistanceFieldHost({ generate: importGenerators.distanceField, cache: projectDistanceFieldCache(), store: projectDistanceFieldStore() });
// Colour textures' means for dynamic GI's material rows (ADR 0821 gap 15): kept by each image's content, so only the
// first session that draws a texture with GI decodes it a second time.
setTextureMeanCache(projectTextureMeanCache());

// Converted shader code (ADR 0821 gap 12) is kept between sessions in the editor's own storage, whatever project is
// open (the code is keyed by content): named before any World draws, so a Play World's boot doesn't name the project's.
keepShaderCodeIn(async () => (await editorPlatform()).userStorage);

const session = () => import("./session");
const opening = () => import("./editorOpening");

/** The start screen's actions: the project opens here (ADR 0318), loading the session first (usually loaded by the time one is clicked). */
const startActions: StartActions = {
  open: async (intent) => (await opening()).openProject(intent),
  pickProjectLocation: async () => (await opening()).pickProjectLocation(),
};

async function main(): Promise<void> {
  installMessageLog();
  installTheme(); // before the first render, so it paints in the chosen theme
  installProjectTheme(); // a project's own .myco/theme.json overrides it while the project is open (ADR 0116)
  setStartActions(startActions);
  // End-to-end test hook; usable before the session has loaded.
  Object.assign(window, { openTestProject: async (extra?: Record<string, string | Uint8Array>) => (await opening()).openTestProject(extra) });
  const root = document.getElementById("app")!;
  const sample = new URLSearchParams(location.search).get("sample");
  const load = () => Promise.all([import("./ui/App"), import("./shortcuts"), import("./ui/panels"), session(), import("./ui/PlayStats")]);
  const shell = !isTauri() && !sample;
  // With the start screen showing, the rest starts after its first paint, so parsing it doesn't delay that paint.
  const app = shell ? new Promise<void>((painted) => requestAnimationFrame(() => setTimeout(painted, 0))).then(load) : load();
  if (shell) {
    render(
      <div class="editor editor-starting">
        <StartScreen />
        <NewProjectDialog />
        <AboutDialog />
      </div>,
      root,
    );
  }
  const [{ App }, { installShortcuts }, { preloadPanels }, { setPlayViewTools }, { mountPlayTools }] = await app;
  setPlayViewTools(mountPlayTools); // the session mounts the play view's tools without importing the view (ADR 0513)
  render(<App />, root);
  installShortcuts();
  forEachChildWindow((win) => installShortcuts(win)); // and in each detached panel window (ADR 0174)
  installCloseGuard();
  // ADR 0376: builds exported with debugging on connect here. The desktop editor listens through its native server (ADR 0379).
  const desktopListener = isTauri() ? import("../engine/debugLink/tauriListener").then((m) => m.registerTauriWebSocketTransport()) : Promise.resolve();
  void desktopListener.then(() => import("./debugLink/link")).then((m) => m.startEditorDebugLink());
  if (isTauri()) await (await import("./desktopEditorWindow")).serveDesktopProjectsWindow();
  // A sample to open goes first; the background loading waits for it so as not to compete.
  const opened = sample ? (await opening()).openProject({ kind: "sample", sample: await findSample(sample) }) : Promise.resolve();
  void preloadPanels(layout.peek()); // the panels the layout shows, the rest when idle (ADR 0083)
  await opened;
  prefetchWhenIdle();
}

main().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML("beforeend", `<pre style="color:#f88;padding:16px">${String(err?.stack ?? err)}</pre>`);
});
