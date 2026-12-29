/**
 * @internal The plugin-facing render interface (ADR 0827, `api-and-models.md` §2.2): a render feature without backend
 * types (`RenderFeature`), and the host it is built from (`RenderHost`: today's `BabylonFeatureHost` minus the scene, with
 * neutral services). Internal and first-party only (ADR 0133).
 *
 * A plugin's registration loads a factory (`RenderFeatureRegistration.load`). While plugins move to this interface (stage
 * (a)), a factory written against it says so with `defineRenderFeature`; the backend's adapter
 * (`render/babylon/featureHost.ts`) then hands it a `RenderHost`, and an unmarked factory the backend's own host.
 */
import type { Component } from "../../core/Component";
import type { ProjectSettings } from "../../core/settings";
import type { World } from "../../core/World";
import type { LiveSky } from "../../sky/skyAsset";
import type { WarmContent, WarmMesh } from "../../scene/warmUp";
import type { UIViewportQueries } from "../../ui/draw/contract";
import type { Camera } from "../components";
import type { DecalHost } from "../decals";
import type { DynamicMeshHost } from "../dynamicMeshes";
import type { QuadBatchHost } from "../quadBatches";
import type { PixelGrid } from "../RenderSurface";
import type { RenderPolicy } from "../renderPolicy";
import type { LodMember, VisibilityResult } from "../visibility/types";
import type { FrameArena, PlanSummary } from "./arena";
import type { DrawnDescription, DrawnNode, FeatureState } from "./drawn";
import type { DrawableId } from "./ids";
import type { PassHost } from "./passes";
import type { DrawableHost, LightingHost, MaterialHost, MeshHost, ProbeLookup, ScreenLayersHook, TextureHost } from "./services";
import type { SlotRegistry } from "./slots";
import type { TerrainDrawingHost, TerrainGrassGeometry, TerrainPatchGeometry } from "./terrain";
import type { FeatureView, Sink, ViewDrawing, ViewInfo } from "./view";
// The skinning drawer's port (task A8): the skin data the importer fills, renderer-neutral.
import type { WarmSkinnedMesh } from "../../scene/warmUp";
import type { Box6 } from "../skinning/skinBounds";
import type { SkinnedMeshSource } from "../skinning/skinData";
import type { Handle } from "./ids";

/**
 * Content a backend builds itself to warm (particle effects, world-space UI): made by the backend's own features and
 * opaque here. `key` names it for the tier re-warm's bookkeeping and logs.
 */
export interface BackendWarmItem {
  readonly key: string;
  build(...args: never[]): unknown;
}

/** A warm item (ADR 0080, 0616): a mesh and its materials, which the warmer draws hidden once, or a backend's own item. */
export type WarmItem = WarmMesh | BackendWarmItem;

/** What the renderer worked out before a feature's phase (ADR 0130). */
export interface FeatureSyncContext {
  /** The main view: the first canvas camera (ADR 0129 `canvasCameras`), or null. Set before `content`, and again after it. */
  view: Camera | null;
  /** That view as last planned, or null (none yet, or no main view). */
  viewInfo: ViewInfo | null;
  /** Whether the World's materials and models have all loaded. Set from `capture` on. */
  ready: boolean;
}

/** One render feature (ADR 0130; the optional hooks the renderer iterates, ADR 0154, 0276, 0542). */
export interface RenderFeature {
  sync(world: World, ctx: FeatureSyncContext): void;
  /** A Component it owns was destroyed (`world.render?.release`). */
  release?(c: Component): void;
  /** ADR 0080: warm items for the content it draws. A lazy feature is asked once it has loaded, when its spec `warms` the content. */
  warm?(content: WarmContent): WarmItem[];
  /** Its part of the core diagnostics (the built-in features: the probes). */
  state?(): FeatureState;
  /** ADR 0154: its own diagnostics, reported as `RenderDiagnostics.features[<its spec's name>]`. */
  diagnostics?(): unknown;
  /** ADR 0154: what a drawn object of its is (the variant report), or null when it isn't one of its. */
  describe?(drawn: object): DrawnDescription | null;
  /** ADR 0276: what it drew now, per node (visible and loaded only). A shape names drawables by handle. */
  drawn?(): Iterable<DrawnNode>;
  /** ADR 0276: add the drawables that cast shadows this frame (after the `content` phase). */
  casters?(out: Sink<DrawableId>): void;
  /** ADR 0276: whether what it draws has loaded; absent means always. */
  loaded?(): boolean;
  /** ADR 0189: whether what it draws and lights with has loaded and taken effect; absent means always. */
  settled?(): boolean;
  /** ADR 0154: the UI layout and routing core it runs (the editor's UI queries), or null. */
  uiCore?(): UIViewportQueries<Component, Component> | null;
  /** Before each view is drawn: follow it (the sky's box around it). A feature with `fitView` gets that instead. Stages (a) to (b) only. */
  fit?(view: ViewInfo): void;
  /** ADR 0542 §3: before each view is drawn, follow it with its key and visibility. Stages (a) to (b) only. */
  fitView?(view: FeatureView): void;
  /**
   * ADR 0542 §3: once a frame, choose what it draws in each view from the views' visibility results, and its casters from
   * `casters`. Null when it draws as it always did. Stages (a) to (b) only: after (b) no feature reads culling results.
   */
  prepareViews?(views: readonly FeatureView[], casters: VisibilityResult | null): ViewDrawing | null;
  /** R1: once the core planned the frame, read the view plan and write arena records and per-view rows only. */
  afterPlan?(plan: PlanSummary, arena: FrameArena): void;
  /** Once a frame, before the frame's passes run (the sky's bake, like probe captures). */
  beforeFrame?(): void;
  dispose(): void;
}

/**
 * The engine's own drawers a plugin's feature is made of while stage (a) to (c) keep them in the backend (§2.3): a plugin
 * asks for one by key (`RenderHost.makeBuiltin`) and imports no backend. Each key's options are what only the plugin
 * knows; an options interface is open, so a plugin moving to `makeBuiltin` adds what its drawer needs.
 */
export interface BuiltinFeatures {
  meshes: MeshesBuiltinOptions;
  sprites: SpritesBuiltinOptions;
  skinning: SkinningBuiltinOptions;
  probeVolumes: ProbeVolumesBuiltinOptions;
  particles: ParticlesBuiltinOptions;
  sky: SkyBuiltinOptions;
  terrain: TerrainBuiltinOptions;
  ui: UIBuiltinOptions;
  /** The world-space canvas's light warm-up alone (ADR 0154), without the UI feature's drawing. */
  uiWorldCanvas: UIWorldCanvasBuiltinOptions;
  water: WaterBuiltinOptions;
}
/** A built-in drawer's key. */
export type BuiltinFeatureKey = keyof BuiltinFeatures;

// Empty: these drawers take nothing from the plugin.
export interface MeshesBuiltinOptions {}
export interface SpritesBuiltinOptions {}
export interface ProbeVolumesBuiltinOptions {}
export interface ParticlesBuiltinOptions {}
export interface TerrainBuiltinOptions {
  /** The patch grid every terrain shares (the plugin's own: `patchIndices.ts`). */
  readonly geometry: TerrainPatchGeometry;
  /** The grass clump `builtin:grass` details draw. */
  readonly grass: TerrainGrassGeometry;
  /** The plugin's feature over the backend's terrain drawing: what it chooses, uploads and builds, and what draws it. */
  readonly feature: (drawing: TerrainDrawingHost) => RenderFeature;
}
export interface UIBuiltinOptions {}
export interface UIWorldCanvasBuiltinOptions {}
export interface WaterBuiltinOptions {}
export interface SkyBuiltinOptions {
  /** The World's live sky control (the Sky plugin's `Sky` component, ADR 0135), or null to draw the asset as saved. */
  readonly liveSky?: (world: World) => LiveSky | null;
}

// --- skinning (ADR 0370; task A8) ------------------------------------------------------------------------------------
// The skinning drawer is a port, not a feature: the Animation plugin's feature (which knows SkinnedMeshRenderers,
// skeletons and their matrices) drives the drawer's skinned drawables and bone palettes, given to it as a `SkinHost`.

export interface SkinningBuiltinOptions {
  /** The plugin's feature over the skinning drawer. What the drawer made for it is freed after the feature's `dispose`. */
  readonly feature: (skin: SkinHost) => RenderFeature;
}

/**
 * A bone palette (§3.3's palette arena): a handle the skinning drawer gives (`SkinHost.palette`), one a skeleton, shared
 * by the skinned drawables it deforms. A drawable names its palette (`SkinnedDrawable.setPalette`: the drawable table's
 * `skinPalette`); the palette's joints are written through the drawer (`SkinHost.writePalette`).
 */
export type PaletteId = Handle<"palette">;

/** The materials a skinned drawable draws with: the renderer-wide material asset and per-slot ones (ADR 0089), else the model's own. */
export interface SkinMaterials {
  /** The model (`asset:models/hero.glb#Body`). */
  readonly mesh: string;
  /** The renderer-wide material asset ("" for none). */
  readonly material: string;
  /** Per-slot material assets ("" or missing: that slot has none of its own). */
  readonly materials?: readonly string[];
}

/**
 * One model mesh drawn skinned (ADR 0370): a drawable whose vertices the drawer skins from its palette and morph weights,
 * so every pass (main, shadows, depth, previews) draws the skinned vertices. Placed in the skeleton's model space by
 * `setWorldMatrix`. Its LOD levels (ADR 0542 §6) are drawables of their own sharing its skinned vertices: one dispatch
 * skins them all.
 */
export interface SkinnedDrawable {
  /** Level 0's drawable: what casters, drawings and drawn shapes name. */
  readonly drawable: DrawableId;
  readonly source: SkinnedMeshSource;
  /** Levels its model mesh has (1 without LODs). */
  readonly levelCount: number;
  /** The drawable drawing `level` (clamped to the last; 0 is `drawable`), made on first ask. */
  level(level: number): DrawableId;
  /** Enable exactly the levels whose bit is set (bit i = level i) while it is enabled; null: level 0 alone. */
  showLevels(mask: number | null): void;
  /** Whether its device or context was lost: the owner disposes it and makes a new one. */
  readonly lost: boolean;
  /** The palette it is skinned from. */
  setPalette(palette: PaletteId): void;
  setMorphWeights(weights: ArrayLike<number>): void;
  /** Skin every vertex now (its palette's joints or its morph weights changed). */
  dispatch(): void;
  /** Place it: a column-major 4×4 world matrix at `offset`. */
  setWorldMatrix(matrix: ArrayLike<number>, offset: number): void;
  /** Culling bounds in model space (the skeleton's). */
  setBounds(box: Box6): void;
  setEnabled(enabled: boolean): void;
  setShadows(cast: boolean, receive: boolean): void;
  /** Its node's layer (ADR 0696): cameras and lights cull it by their masks. */
  setLayer(layer: number): void;
  /** Read during the call; the drawable copies what it keeps. */
  setMaterials(request: SkinMaterials): void;
  /** Frees its drawables. */
  dispose(): void;
}

/** The skinning drawer as the Animation plugin's feature drives it (`SkinningBuiltinOptions.feature`). */
export interface SkinHost {
  /** A new bone palette (one a skeleton; `label` names it in GPU captures). */
  palette(label: string): PaletteId;
  /**
   * Write `palette`'s joints, 12 floats a joint (row-major 3×4: model × inverse bind), as many joints as `matrices`
   * holds. Read during the call and never kept: it may be a view of another module's memory (the animation runtime's).
   */
  writePalette(palette: PaletteId, matrices: Float32Array): void;
  freePalette(palette: PaletteId): void;
  /**
   * A new skinned drawable of `source` (`name` labels it). `member`: the component an `LODGroup` controls it by (the
   * renderer it is drawn for). A drawer that chooses levels itself (the render core's frame: each view's level is its
   * `LODGroup`'s row's) finds the drawable's group and its occlusion role through it; without one the drawable is in
   * no group and never hidden. A drawer driven level by level (`showLevels`) does not read it.
   */
  create(source: SkinnedMeshSource, name: string, member?: LodMember): SkinnedDrawable;
  /** After the frame's dispatches. */
  endDispatches(): void;
  /** The drawable a drawn object names (what `RenderFeature.describe` is handed) when it is one of this drawer's, else null. */
  drawableOf(drawn: object): DrawableId | null;
  /**
   * A warm item (ADR 0816 §4, ADR 0080) drawing what a renderer with `item`'s data draws, made by this drawer as play's
   * drawables are: one per model mesh `sources` gives, level 0. `sources` is null while the model loads (asked again).
   */
  warmItem(key: string, item: WarmSkinnedMesh, sources: () => readonly SkinnedMeshSource[] | null): WarmItem;
}

/** The renderer's services a plugin's render feature is built from (ADR 0135, 0154): nothing here is one feature's. */
export interface RenderHost {
  /** The flat scene's drawables (§3). */
  readonly drawables: DrawableHost;
  readonly meshes: MeshHost;
  /** The material library (ADR 0127). */
  readonly materials: MaterialHost;
  readonly textures: TextureHost;
  /** Custom passes (sky bake, water reflection, UI layer). */
  readonly passes: PassHost;
  /** The lighting rig (ADR 0252): a feature in the `lighting` phase contributes to it. */
  readonly lighting: LightingHost;
  /** Plugin shader contributions (§6). */
  readonly slots: SlotRegistry;
  /** Reflection probes. */
  readonly probes: ProbeLookup;
  /** Sorted, textured quad batches (ADR 0136, 0450). */
  readonly quads: QuadBatchHost;
  /** Decal volumes (ADR 0395). */
  readonly decals: DecalHost;
  /** Depth-tested meshes a feature rewrites, camera-facing ribbons included (ADR 0396). */
  readonly dynamicMeshes: DynamicMeshHost;
  /** The project settings the renderer was made with (pixels per unit, sorting layers). */
  readonly settings: ProjectSettings;
  /** The render policy now (ADR 0129). Read it each sync. */
  policy(): Readonly<RenderPolicy>;
  /** The World being drawn, or null before the first sync. */
  world(): World | null;
  /** The main view camera (the first canvas camera), or null. */
  viewCamera(): Camera | null;
  /** The editor's camera preview inset as fractions of the canvas, or null. */
  previewRect(): { x: number; top: number; width: number; height: number } | null;
  /** The view's device-pixel grid (ADR 0154). */
  pixelGrid(): PixelGrid;
  /** Set (or clear with null) the layer drawn over the screen views. */
  setScreenLayer(draw: ScreenLayersHook | null): void;
  /** Set (or clear) the layer drawn over the camera preview inset; while set, the inset's overlay counts as built. */
  setPreviewLayer(draw: ScreenLayersHook | null): void;
  warnOnce(key: string, message: string): void;
  /** ADR 0080, 0616: warm content the feature made after the load's warm-up had its items. */
  warm(items: readonly WarmItem[]): void;
  /** ADR 0718: the main view's exposure (what scene-linear colour is multiplied by before tone mapping), or null before it's known. */
  exposure(): number | null;
  /** One of the engine's own drawers as a feature (§2.3), built for this renderer. */
  makeBuiltin<K extends BuiltinFeatureKey>(key: K, options: BuiltinFeatures[K]): RenderFeature;
}

/** A plugin render feature's factory, as its registration's `load` gives it. Mark it with `defineRenderFeature`. */
export type RenderFeatureFactory = (host: RenderHost) => RenderFeature;

/** What warms a lazy feature's content before the feature has loaded (ADR 0154): a registration's optional `loadWarm`. */
export type RenderWarmFactory = (host: RenderHost) => Required<Pick<RenderFeature, "warm">>;

const neutral = new WeakSet<object>();

/**
 * Mark `factory` as written against this interface, so the backend hands it a `RenderHost` (factories not marked get the
 * backend's own host until they move, stage (a)). Returns `factory`. For warm factories too.
 */
export function defineRenderFeature<F extends RenderFeatureFactory | RenderWarmFactory>(factory: F): F {
  neutral.add(factory);
  return factory;
}

/** Whether `factory` was marked by `defineRenderFeature`. */
export function isRenderFeatureFactory(factory: unknown): factory is RenderFeatureFactory | RenderWarmFactory {
  return typeof factory === "function" && neutral.has(factory);
}
