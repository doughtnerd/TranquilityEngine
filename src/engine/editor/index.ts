/**
 * Editor-only access to engine internals (ADR 0026). Not exported from `src/engine/index.ts` and
 * not part of the engine library's type declarations: game code must never import this. The
 * scene editor (`src/editor/`) imports it by path.
 *
 * This file is the folder's one interface; each part owns one job behind it (ADR 0548):
 * - `sceneNodes`: listing nodes and components, instantiating documents, structural edits, field writes.
 * - `componentCatalog`: the component types the editor offers to add.
 * - `viewport`: the World's viewport handle, renderer diagnostics, input focus, editor overlays.
 * - `spatial`: poses, positions, bounds and triangles of nodes.
 * - `engineWorlds`: play mode's hold on a running Engine's Worlds, timing and variant reports.
 * - `scripts`: loading, unloading and hot-swapping project scripts.
 * - `netTools`: the Network and Worlds panels' view of networking.
 * - `inputDebug`: the input debugger and context assets.
 * - `thumbnails`: asset thumbnails and previews.
 * - `warmRecords`: what play recorded that the warm-up missed, for each scene's warm file.
 */

export {
  applyDestroys,
  destroyNow,
  instantiateDocument,
  instantiatedPrefabOf,
  instantiateNodes,
  listComponents,
  listNodes,
  moveNode,
  nodeCount,
  sceneSourceOf,
  setEditMode,
  setSiblingIndex,
  writeField,
  type ComponentInfo,
  type ComponentKind,
  type FieldValue,
  type InstantiateHooks,
  type NodeInfo,
} from "./sceneNodes";

/** Component #n of exactly a type on a node, numbered as `listComponents` numbers it (ADR 0551). */
export { componentAt } from "../core/componentNumbering";

/** How a component type is titled and shortened in the editor (ADR 0533, 0559). */
export { componentShortName, componentTitle } from "../core/componentNames";

export { componentCatalog, isDataComponent, isEditableComponent, type ComponentTypeInfo } from "./componentCatalog";

export {
  addEditorOverlay,
  atlasColor,
  CLUSTER_LEVEL_RAMP,
  DENSITY_RAMP,
  LIGHTMAP_DEBUG_COLORS,
  OVERDRAW_RAMP,
  overdrawCss,
  removeEditorOverlay,
  renderDiagnostics,
  resumeEditorWorld,
  sceneLightmapSettings,
  setEditorOverlayFilter,
  viewport,
  viewportCanvas,
  type DebugView,
  type DensityStop,
  type OverdrawStop,
  type EditorColors,
  type EditorGrid,
  type EditorOverlay,
  type EditorOverlayKind,
  type EditorViewport,
  type GizmoHandlers,
  type GizmoOptions,
  type RenderDiagnostics,
  type RenderStats,
  type ScreenRect,
  type ViewRay,
  type WorldBox,
} from "./viewport";

export { localPoseUnder, localPositionFor, meshLocalBounds, meshTriangleData, treeBounds, worldBounds, type LocalPose } from "./spatial";

export {
  attachWorldView,
  engineWorld,
  engineWorldConfig,
  focusWorldInput,
  liveWorlds,
  redrawEngine,
  setEngineTiming,
  setVariantReport,
  stepEngineWorld,
  worldViewStates,
  type EngineTiming,
  type WorldViewState,
} from "./engineWorlds";

export {
  captureScriptTypes,
  setScriptAssetRefs,
  swapScriptTypes,
  unregisterScripts,
  withScriptRegistrations,
  type ScriptRegistrations,
  type ScriptSwap,
  type ScriptTypes,
} from "./scripts";

export {
  inputStreams,
  liveLinks,
  netConditions,
  netWorldInfo,
  setNetConditions,
  writeWorldInput,
  type InputStreamInfo,
  type LiveLink,
  type NetPeerInfo,
  type NetTrafficInfo,
  type NetWorldInfo,
} from "./netTools";

export { takeWarmRecords, type SceneWarmRecord } from "./warmRecords";
export { readWarmFile, mergeWarmFile, warmFileOf, WARM_FILE_FORMAT, type WarmFile, type WarmRecord } from "../scene/warmRecording";

export {
  canonicalControlPath,
  inputActionSets,
  inputContextNames,
  inputContextProblems,
  inputControlInfo,
  traceInputModifiers,
  inputMappingValue,
  type ModifierTrace,
  type ModifierTraceStep,
  inputControlPaths,
  inputState,
  parseInputRecording,
  phaseNames,
  recordInput,
  watchInput,
  watchRawPresses,
  RECORDING_FORMAT,
  RECORDING_VERSION,
  type InputRecorder,
  type InputRecording,
  type RawPress,
  type InputActionRow,
  type InputActionSetInfo,
  type InputContextRow,
  type InputDeviceRow,
  type InputLog,
  type InputLogEntry,
  type InputPlayerRow,
  type InputSourceRow,
  type InputWorldState,
  type PendingRebind,
} from "./inputDebug";

export {
  type BakedImpostor,
  createThumbnailRenderer,
  loadParticleEffectPreview,
  MaterialPreview,
  NodePreviewRenderer,
  type ParticleEffectPreview,
  type PosedPreviewSpec,
  type PreviewBackground,
  type PreviewMesh,
  surfaceOf,
  type ThumbnailKind,
  type ThumbnailPreview,
  type ThumbnailRenderer,
} from "./thumbnails";
