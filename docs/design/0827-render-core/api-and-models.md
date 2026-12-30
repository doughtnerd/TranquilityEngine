# ADR 0827 technical design, part 1: API, data models, ABI, shaders, build, tests, task table

Author: senior engineer. Partner document: `architecture.md` (architect). The two meet at the numbered contracts in
[contracts-from-engineer.md](contracts-from-engineer.md) (E1 to E22); this file cites them as `[E#]`. Round 2: the
coordinator's [rulings](rulings.md) (R1 to R25) apply; the **Resolutions** table at the end of this file says, for every
ruling, issue and contract row of the architect's review, which section took it and how.

**Accepted by the owner, 2026-12-24 ([ADR 0832](../../decisions/0832-the-render-cores-stages-after-the-proof-are-c1-c2-d1-to-d4-then-the-worker-on-an-estimate-that-carries-the-proofs-overruns.md)):** the twelve decisions of
[the owner's page](../../plans/2026-12-render-core-revision-decisions.md), as recommended (M1 (a), M2 (c), M3 (a) with
R60's ladder, M4 (a), M5 (a), M6 (a), M7 (a), M8 (a), M9 (b), M10 (b), M11 the calibrated total of R65 and R69, M12
(a)). Where this document says a choice "is the owner's", that is the answer.

**Revision 2026-12 (ADR 0831).** After the proof stage ([proof.md](proof.md)) the owner decided that passes move into
the core in contiguous groups with as few hand-overs as possible, and that the worker build and its pacing come
forward ([ADR 0831](../../decisions/0831-the-render-core-goes-ahead-after-its-proof-with-passes-moved-in-groups-and-the-worker-brought-forward.md)).
This file is revised against `architecture.md` as revised 2026-12 and the architect's contracts
([contracts-revision-architect.md](contracts-revision-architect.md), CR-A1 to CR-A26). Revised in place, each passage
marked "(revised 2026-12, ADR 0831)": §1 (public API: nothing new; one question for the owner); §3.3 (the material
table's surface columns, pointer); §3.7 (the worker: in scope, stage (w)); new §4.5 (layout revisions 6 to 8: the
import slot release, the group call, pass and view rows for local maps and the geometry pass, the material surface
table, diagnostics); §5.1 (three exports); §5.2 (`CoreHost`'s group call); §5.5 (the seam becomes one group call); §8
(rows (c) and (w)); §10.2, §10.4, §10.5 and new §10.6 and §10.7 (the picture rule as decided, hybrid-frame tests, the
worker and the pacing gate); §11 (calibration classes); §11.2 (what the proof took); §11.3 to §11.7 (the task table by
stage (a), (b), c1, c2, d1 to d4, (w), (e), its totals, both critical paths, the reserve); §11.8 (options); §11.10 (what
changed and why). My contracts for the architecture are in
[contracts-revision-engineer.md](contracts-revision-engineer.md); my review of the architect's revision is
[review-revision-engineer.md](review-revision-engineer.md).

**Second pass of the revision (2026-12-24), under the coordinator's rulings R60 to R68** ([rulings.md](rulings.md);
the architect's answer and findings RR-A1 to RR-A15 are in [review-revision-architect.md](review-revision-architect.md)).
Passages changed in this pass say "(revised 2026-12, ADR 0831; second pass)". §4.5 revision 7: `done` and
`STATUS_PARTIAL` report only what the core decided before it encoded, per chain (R62); `execute_group` takes the group
only and `seam_encode_us_last_frame` is gone (R63); `group_failures_total` becomes the host's counter (R62);
`seams_last_frame` counts hand-over pairs (R63). §5.1, §5.2 and §5.5 follow. §10.2 (iv) and C29: the depth ladder
(R60). §10.4: the GPU gate in `architecture.md` §11's words (R64). §10.6: one visibility answer tested by its source
(R61), the encode-time partial case and a lost device through `GPUDevice.destroy()` (R62), hand-overs (R63), the
mirrored batch, the depth bias and the redraw frame between d1 and d2 (R68, R67). §10.7: W4′'s early pacing check
(R66). §11: the calibration R 1.3, M 1.75, I 2.5 (band 2.0 to 3.75, R69), nothing called measured, the proof's parts adding
to 89 days, and the class changes of RR-A6 (R65); every calibrated figure, the people-and-weeks lines and the
dependency chain recomputed with the raw days kept beside them. §11.5: C1 and C2 (CR-E6, the host's failure count),
C9 and C30 class I, C17 keeps Babylon's cache path (R67), C28 on the chain before C7b (R68), C29's ladder and its bias
day (R60), C30 makes the colour pass read the core's lists (R61). §11.6.1: D23's redraw-frame tests and a new
measurement D30 at d1's start (R67); stage (w)'s order from c2, W1 on a core-only test frame with CR-E6, W3 after E1,
a new W10 for keeping the machinery passing while (d) changes the core's frame, the gain stated as 1.6 to 6.8 weeks by
staffing (R66). §11.7.1, §11.8 and §11.10.1 recomputed; new §12.5 maps R60 to R68. Where the two documents still
differ after this pass is listed in [contracts-revision-engineer.md](contracts-revision-engineer.md), "Second pass".

Terms follow ADR 0827's glossary. Every count cites a file, a spike README or a record, or says "(est.)". Sources:
**R** = `spikes/render-core/README.md`, **SM** = `shared-memory/README.md`, **B** = `boot/README.md`,
**SURF** = `research/babylon-surface.md`, **SH** = `research/shader-carryover.md`, **PS** = `baseline/profile-split.md`.

## 0. Answers to the reviews (one line each; the section that settles it)

| Issue | Where |
|---|---|
| Baseline metric mislabelled (architect 1) | The core's gates use renderer CPU and whole-thread busy time as two clocks `[E10]`; §10 measures both. |
| Nothing comes back from the core (architect 2) | Sync queries and a result queue: §5, §3.6. Staleness `[E2]`, `[E15]`. |
| Staging seam untested (architect 3, senior 6) | The proof stage's seam check (P7a to P7c) and stage (c)'s rules `[E6]`. |
| Flat render scene does not exist (senior 3) | §3; built in stage (b), first task P3. ADR 0738 is superseded when (b) lands. |
| Plugin contract undefined (game developer 2, senior 8) | §2 and §6; stage (a) ships it before any core work depends on it. |
| Two wasm memories (architect 6) | `vis-cull` and `vis-raster` link into the core's module; animation palettes are copied (§7.1, R13). `[E13]` |
| Uncounted infrastructure (architect 7, mid 15) | §11 stage (d) and (e) packages D13, D21, E1 to E3; parity list in §11.1. |
| Panic, memory growth, compile failure (architect, failure modes) | Growth rule §4.4; panic and failure records §5.4. `[E11]` |
| wgpu fork pin and fallback (senior 7, mid 12) | §7.3. |
| Committed wasm and size gate (senior 11, mid 16) | §7.4. |
| Gates and the 50 Hz display (mid 9, architect 8) | §10.4 and `[E10]`, `[E17]`. |
| Debugging (game developer 4, mid) | Labels, shader error mapping, panic hook: §7.5, §10.5. |
| Saved files (game developer 7) | Nothing in saved formats changes; only `abi_version` of the in-memory layout does (§4). |
| 8 ms gate unreachable (senior 1) | The record already replaced it; the task table prices the worker build as an option (§11.8). |

**Round 2.** Rulings R1 to R25 are applied throughout and listed by section in the Resolutions table at the end. Duplication with
`architecture.md` is removed by pointing (R25): layouts, the ABI, slots and tasks are here; threading, timing, memory, failure and
the performance model, including the per-stage cost table (R18), are there. This file prints no renderer-CPU arithmetic of its own.


## 1. Public API: a compatibility table

`src/engine/index.ts` (119 lines) names no Babylon type. Outside `render/babylon/` and the plugin files, 0 files import
Babylon (SURF §3). So the public API stays identical, by ADR 0010, at every stage. A guard test already forbids Babylon
in the public surface (`src/myco.test.ts`, SURF §2); it stays and gains the core's types.

| Public export touching rendering | After | Notes |
|---|---|---|
| `Graphics` (settings, `detectQuality`, `frameStats`, tiers) | identical | `frameStats` stays one reused object. |
| `Camera`, `Light`, `Fog`, `FogVolume`, `IndoorFog`, `LODGroup`, `LensFlare`, `PlanarReflectionProbe`, `ReflectionProbe`, `WindZone`, `CameraViewOffset` | identical | Components. Their fields are read by the TS writer (§3). |
| `Material`, `MaterialValue`, `MaterialSettings`, `MaterialShader` | identical | The 9 built-in shaders (`scene/material.ts:85`), graphs and shader assets map to the same shader ids (§3.4). |
| Graphics types (`GraphicsSettings`, `QualityTier`, `AntialiasMode`, `UpscaleMode`, …) | identical | |
| `LodVisibility`, `OcclusionRole` | identical | `LODGroup.visibility` is filled from the core's per-group result (§3.5). |
| `FrameStats` | identical type; new sources | Table below. |
| `Engine`, `World`, `WorldKind`, scene and asset APIs | identical | `createRenderSurface` returns the core surface; `RenderSurface.canvas` stays `HTMLCanvasElement` on the web host and gets a sibling `surface: SurfaceHandle` that native hosts fill (§2.5). |

`Graphics.frameStats`, field by field (28 fields, `render/frameStats.ts`):

| Field(s) | Today | After |
|---|---|---|
| `cpuMs`, `frameMs` | renderer's own clocks (`BabylonRenderer.ts:555,849`) | same clocks, same meaning. `cpuMs` includes wasm time (it is page-thread time). |
| `syncMs`, `syncParts` | mirroring the World into the renderer, 3 longest parts | `syncMs` = TS column writes plus asset uploads. `syncParts` names writers (`meshes`, `lighting`, …) as today. |
| `prepareMs` | frame plan, visibility, probe captures | `plan()` plus the plugin hooks between the calls. |
| `passesMs`, `submitMs` | pass encoding; submit and present | `execute()` encode time; queue submit and present. |
| `gpuMs`, `passMs`, `lightEnergy` | getters that note a read; timed only while read | Same getters (they stay in TS, `createFrameStats`). The read flag is copied into `FrameSettings.timingWanted` each frame; the core times only then. Values arrive as result records a few frames late, as now (ADR 0825). `passMs` keys come from a pass-name table registered at pass declaration, so records carry ids, not strings. |
| `shadersMade`, `pipelinesMade` | Babylon counters | Core counters: pipelines created this frame; a pipeline "made in a draw that waited" can no longer happen (draws skip, §6.5), so it counts pipelines completed. Meaning in the doc comment changes by one clause. |
| `drawCalls`, `triangles` | summed over passes | Written by `execute()` in the plan summary, same frame. |
| `internalWidth/Height`, `outputWidth/Height`, `scale` | from the frame graph | Same; written by the core's view planner. |
| `backend` | `"webgpu" \| "webgl2" \| "none"` | `"webgpu"` for the core; `"webgl2"` while Babylon's WebGL2 path ships (ADR 0827 item 9). |
| `clusterInstances`, `clusters`, `clusterTriangles`, `sampledLights`, `lightGridIndices`, `lightPagesRequested`, `lightReferenceFrames`, `lightCountersLate` | GPU read-backs, late | `Counters` result records (§3.6), same lag. |

No new public field is needed before stage (c), and none is added before then (R23). At stage (c) two public changes
need their own records: the `FrameStats` additions the architect lists (`coreMs`, `pageRenderMs`, `workerMs`,
`pipelinesCompiling`, `pipelinesFailed`, `resultsDropped`, `deviceState`; each optional) and `Graphics.deviceState` with its
event (§5.4). Adding a field is compatible.

*(Revised 2026-12, ADR 0831.)* Since then the proof added two public items, each with its record: the developer switch
`Graphics.renderCore` (ADR 0829) and `FrameStats.coreSeamMs` (ADR 0831). **The groups need no further public field.**
The counts the groups add (seams run, passes left to Babylon, group failures, the seam's encode time) are
`Diagnostics` words (§4.5), read through the core's `diagnostics()` export and the render surface's diagnostics record,
as `rows_live` is today; none is a `FrameStats` field (contract CR-A12). One conflict is left for the owner: the
architect's CR-A12 says no new public `FrameStats` field, while the paragraph above and ruling R23 planned the optional
`FrameStats` additions and `Graphics.deviceState` at stage (c) (task C13). My recommendation is in
[contracts-revision-engineer.md](contracts-revision-engineer.md), OE-10: `Graphics.deviceState` at (c), because the core
owns the device from C1 and a game needs to know when no device returns; the `FrameStats` additions at (w), where
`workerMs` and `pageRenderMs` first mean something.

## 2. The plugin-facing render interface

### 2.1 What it replaces
`BabylonFeatureHost` (`render/babylon/feature.ts:245`) carries `scene: Scene` and typed Babylon services
(`lighting: LightingContributions`, `materials: BabylonMaterialLibrary`, `quads: BabylonQuadBatches`, …). Hook signatures
carry `AbstractMesh` and `TargetCamera` at `feature.ts:51,64-66,203,212`. 14 plugin features register
(`registerRenderFeature`, 14 call sites under `src/plugins`); 11 receive the `Scene` (SURF §3); 18 plugin files, 3,353
lines, import `render/babylon/*`. The new interface lives in `src/engine/render/feature/` and imports no backend.

### 2.2 Types

```ts
// src/engine/render/feature/ids.ts
/** index (22 bits) | generation (10 bits) << 22, as the core allocates them (§3.2). Stable across wasm and native. */
export type Handle<K extends string> = number & { readonly __kind: K };
export type DrawableId = Handle<"drawable">;
export type MeshId = Handle<"mesh">;
export type MaterialId = Handle<"material">;
export type TextureId = Handle<"texture">;
export type ViewId = Handle<"view">;

// src/engine/render/feature/view.ts
/** A read-only snapshot of a planned view. Replaces TargetCamera in hooks. Reused each frame; copy what you keep. */
export interface ViewInfo {
  readonly id: ViewId;
  readonly key: string;                     // ViewKey of visibility/types.ts: fade and hysteresis state follow it
  readonly kind: "camera" | "texture" | "sceneView" | "preview" | "probe";
  readonly position: Readonly<Vec3Tuple>;  // render-origin relative (ADR 0786)
  readonly viewProjection: Float32Array;   // column-major, left-handed, +Y up, +Z forward (ADR 0164)
  readonly planes: Float32Array;           // 6 x (a,b,c,d), inside where >= 0
  readonly near: number; readonly far: number; readonly fovY: number; readonly orthoHalfHeight: number;
  readonly drawnWidth: number; readonly drawnHeight: number;   // [E4] the size the frame draws this view at
}

export interface FeatureView {
  readonly view: ViewInfo | null;           // was camera: TargetCamera | null (null for probe captures)
  readonly visibility: VisibilityView;       // unchanged (visibility/types.ts)
  readonly result: VisibilityResult | null;  // unchanged
}
export interface ViewDrawing {               // unchanged shape, handle types
  owns(d: DrawableId): boolean;
  meshes(i: number, out: Sink<DrawableId>): void;
  readonly cascades: CascadeExpander | null;
}

// src/engine/render/feature/host.ts
export interface RenderFeature {             // BabylonFeature without Babylon types
  sync(world: World, ctx: FeatureSyncContext): void;
  release?(c: Component): void;
  warm?(content: WarmContent): WarmItem[];
  state?(): FeatureState;  diagnostics?(): unknown;
  describe?(drawn: object): DrawnDescription | null;
  drawn?(): Iterable<DrawnNode>;             // DrawnShape holds DrawableId, never a mesh object
  casters?(out: Sink<DrawableId>): void;
  loaded?(): boolean;  settled?(): boolean;
  uiCore?(): UIViewportQueries<Component, Component> | null;
  fit?(view: ViewInfo): void;  fitView?(view: FeatureView): void;          // stage (a) to (b) only: after (b) no feature reads culling results
  prepareViews?(views: readonly FeatureView[], casters: VisibilityResult | null): ViewDrawing | null;  // same
  afterPlan?(plan: PlanSummary, arena: FrameArena): void;  // R1: reads the view plan, writes arena records and per-view rows only
  beforeFrame?(): void;
  dispose(): void;
}
export type RenderFeatureFactory = (host: RenderHost) => RenderFeature;

export interface RenderHost {                // BabylonFeatureHost minus `scene`, with neutral services
  readonly drawables: DrawableHost;
  readonly meshes: MeshHost;
  readonly materials: MaterialHost;
  readonly textures: TextureHost;
  readonly passes: PassHost;
  readonly lighting: LightingHost;
  readonly slots: SlotRegistry;              // §6: plugin shader contributions
  readonly probes: ProbeLookup;              // unchanged shape
  readonly quads: QuadBatchHost;  readonly decals: DecalHost;  readonly dynamicMeshes: DynamicMeshHost; // already neutral
  readonly settings: ProjectSettings;
  policy(): Readonly<RenderPolicy>;  world(): World | null;  viewCamera(): Camera | null;
  previewRect(): { x: number; top: number; width: number; height: number } | null;
  pixelGrid(): PixelGrid;
  setScreenLayer(draw: ScreenLayersHook | null): void;  setPreviewLayer(draw: ScreenLayersHook | null): void;
  warnOnce(key: string, message: string): void;  warm(items: readonly WarmItem[]): void;
  exposure(): number | null;
}

export interface DrawableHost {              // the flat scene's write API (§3)
  create(desc: DrawableDesc): DrawableId;    // takes a reserved handle, else `table_try_alloc` (A0: succeeds while reserved capacity remains); never grows memory (§3.2, §4.4)
  setMatrix(d: DrawableId, world: Float32Array | Float64Array, offset?: number): void;  // origin-relative f32 is made here
  setMesh(d: DrawableId, m: MeshId): void;
  setMaterials(d: DrawableId, slots: readonly MaterialId[]): void;
  setFlags(d: DrawableId, set: number, clear: number): void;       // visible, castShadow, receiveShadow, static, …
  setParams(d: DrawableId, i: 0 | 1 | 2 | 3, v: readonly [number, number, number, number]): void;  // per-instance data
  setLod(d: DrawableId, group: LodGroupId | null): void;
  free(d: DrawableId): void;                  // applied at the next plan(); a stale write is ignored and counted
}
export interface MeshHost {
  create(desc: MeshDesc): MeshId;             // vertex/index bytes are copied into the core once
  update(m: MeshId, range: ByteRange, data: ArrayBufferView): void;
  free(m: MeshId): void;
}
export interface MaterialHost {
  resolve(ref: MaterialRef): MaterialId;      // the library's lookup (ADR 0127); same shaders, same overrides
  setValue(m: MaterialId, name: string, v: MaterialValue): void;  // name -> offset through the shader's layout
  setTexture(m: MaterialId, name: string, t: TextureId | null): void;
}
export interface TextureHost {
  create(desc: TextureDesc): TextureId;
  upload(t: TextureId, source: TextureSource): void;   // pixels, ImageBitmap, canvas (web only), or a decoded KTX2/HDR blob
  free(t: TextureId): void;
}
export interface PassHost {                   // custom passes (sky bake, water reflection, UI layer)
  declare(spec: PassSpec): PassId;            // name, phase, inputs, outputs, shader module, labels (§6)
  setEnabled(p: PassId, on: boolean): void;
}
export interface SlotRegistry {
  register(contribution: SlotContribution): () => void;  // §6.2
}
```

```ts
// src/engine/render/feature/passes.ts  [E7]: a pass is data; a post effect needs no Rust build
export interface PassSpec {
  readonly name: string;                         // first part of the label (R24) and the `passMs` key
  readonly kind: "raster" | "compute" | "fullscreen" | "copy";
  readonly phase: PassPhase;                     // a place in ADR 0779 §4's queue table: "shadows", "geometry", "opaque", "decals", "finish", "overlay", …
  readonly queues?: readonly QueueId[];          // the queues it takes part in
  readonly reads: readonly ResourceRef[];        // by name: frame-graph resources, history textures, plugin textures
  readonly writes: readonly ResourceDecl[];      // name, format, size source, lifetime "frame" | "history" | "persistent"
  readonly module: string; readonly entry: string;   // shader-pack module and entry point
  readonly size: "view" | "viewScaled" | { w: number; h: number; d?: number };   // "view" follows dynamic resolution
  readonly dispatch: { kind: "fixed"; x: number; y: number; z: number }
                   | { kind: "view"; divisor: [number, number] }
                   | { kind: "buffer"; resource: string; offset: number }        // indirect, sizes written by an earlier pass
                   | { kind: "count"; counter: string; perGroup: number };       // a counter the core read back or computed
  readonly enabledBy?: string;                   // a feature-mask bit or a FrameSettings flag
}
```
A pass nothing reads is culled from the frame's graph (ADR 0821 gap 32); a disabled feature adds no pass. Passes that need CPU
logic in the core (cascade fitting, VSM page selection) are Rust; the rest are `PassSpec`s (R20).

`FrameArena` (A6) is where plugin features write what the core draws that is not a drawable: `quads.add(QuadRecord)`,
`dynamicMeshes.add(DynamicMeshRecord)`, `decals.add(DecalVolumeRecord)`, `viewValues.set(view, name, value)`, `screenLayer.add(LayerItem)`.
Each record is a `wire_record!` (§4.1) written into a block the core reserved in `beginFrame` (capacities from the host); the
arena resets every frame, so a feature that stops writing stops drawing. No hook after `plan()` writes a column of a table.

`LightingHost` is `LightingContributions` (`render/babylon/lighting`) with its Babylon members replaced by
`LightDesc`/`EnvironmentDesc` data (§3.3). `QuadBatchHost`, `DecalHost`, `DynamicMeshHost` already are neutral (SURF §3); only
their import path moves.

### 2.3 What each of the 14 plugin features uses, before and after
(`host.*` counts from the files; `render/babylon` imports from the grep of 2026-12-23.)

| Feature (file) | Uses today | After stage (a) | After the core |
|---|---|---|---|
| meshes (`meshesFeature.ts`, 21 lines) | `scene`, `materials`, `probes`, `decals`, `policy`; imports `babylon/meshes` | factory `host.makeBuiltin("meshes")`; no Babylon import | `MeshWriter` over `DrawableHost`/`MeshHost` (stage b) |
| sprites (`spritesFeature.ts`, 16) | `scene`, `materials`, `materials2D`, `quads`, `policy`, `settings` | same pattern | writer over drawables + quads |
| sprites2d (animation, 47) | `quads` | types only | unchanged |
| skinning (animation, 291 + `sync.ts` 480) | `scene`, `materials`; imports `skinnedMeshes`, `warmUp` | `host.drawables`, `host.meshes`; palette written through `host.skin` (§3.3) | core palette arena (copied from the animation module once a frame) |
| decals (793) | `decals`, `quads`, `settings`, `viewCamera`, `pixelsPerUnit` | types only | unchanged logic; draws through the core's decal pass |
| probeVolumes (environment, 7) | `scene`, `warnOnce` | `host.probes`/`host.textures` | volume textures in the core |
| lights2d (133) | `quads`, `policy`, `lit` | types only | unchanged |
| lines (397) | `dynamicMeshes`, `quads` | types only | dynamic meshes through `MeshHost.update` |
| particles (120) | `scene`, `materials`, `materials2D`, `quads`, `policy`, `world`, `particlePreview`, `warnOnce` | `host.passes` for the GPU path, `host.materials`; CPU path via drawables | GPU particle kernels on the core's device |
| sky (18) | `scene`, `lighting` | `host.lighting`, `host.passes` (the bake) | sky passes in the core |
| terrain (50 + renderer 354) | `scene` (3 uses), `materials`, `warm`, `warnOnce` | `host.drawables`, `host.textures` | terrain content kind |
| tilemaps (527) | `createBatch`, `onCameraRender`, `quads`, `textureSize`, `viewCamera`, `ySorted` | types only | unchanged |
| ui (33) | `scene`, `materials`, `exposure`, `pixelGrid`, `policy`, `previewRect`, layers | `host.textures` (canvas upload), `host.setScreenLayer` | UI texture path (stage e) |
| water (19) | `scene` (2 uses), `materials`, `probes`, `warnOnce` | `host.passes` (reflection), `host.drawables` | water content kind |

In stage (a) the nine drawer features (meshes, sprites, skinning, probeVolumes, particles, sky, terrain, ui, water) keep their
Babylon drawer classes (`BabylonSky` and the like, in `render/babylon/`). They are reached by the engine's own per-backend
registry, `host.makeBuiltin(key)`, and no plugin file imports them. Each drawer is rewritten when its content kind moves
(stage d). This is the cheapest cut that makes the plugin contract Babylon-free first, and it is what task A3 builds.

### 2.4 The shader half of the contract
43 files extend `MycoMaterialPlugin` (`grep` count; SH says 40 files, 42 classes: it counts shader-bearing ones). They are the other
half of "plugins touch Babylon". `MycoMaterialPlugin` and its `keptValues`/`bindKept`/`owns` (ADR 0735) are Babylon's
material-plugin API. They are replaced by `SlotContribution` (§6.2), declared as data. Stage (a) adds the contract and an
adapter over `pbrInjection.ts` (511 lines), so plugins move once and the shader port (stage d) touches none of them.

### 2.5 Surface
`RenderSurface` (`RenderSurface.ts:201`) keeps every member. `canvas: HTMLCanvasElement` stays; `surface?: SurfaceHandle`
is added (`{ kind: "canvas", canvas } | { kind: "native", window: bigint }`), and the 12 files that type `HTMLCanvasElement`
(SURF §8) take `SurfaceHandle` where they only need a drawing target.

## 3. Data models

### 3.1 Choice: columns in place, one log of written rows, no command ring
The render scene is struct-of-arrays columns in the core's linear memory, written in place by TypeScript, read in place
by Rust (SM recommendation, variant a). **Change protocol (R4):** every table has one `dirty` byte per row (a mask: `TRANSFORM`,
`MESH`, `MATERIAL`, `FLAGS`, `PARAMS`) and one log of written rows (`u32 count, u32 rows[capacity]`). A writer does
`mask[i] |= bit; if (old === 0) log[n++] = i`: a row is appended when its mask goes from zero, so the log has no duplicates. The core
reads and clears the log only inside `beginFrame` and `plan`; a dev assert checks the logs are empty after `plan`. `FrameSettings.fullResync`
makes the core treat every live row as written (recovery after a new instance). In the worker build the same log and columns
travel as a packet (§3.7). Reasons from SM:
- In-place (a) was never slower than copying: at 1M entities, 1 / 10 / 100 % changed, total 11.4 / 12.3 / 16.9 ms against copy-all 14.7 / 15.6 / 20.3 and TypeScript 21.6 / 23.8 / 28.5 (R, second run).
- A change stream is the copy-only-changed variant (`bd`). It was the worst at 10 % and 100 %: 27.9 and 27.0 ms at 1M (SM Q1). A command ring adds a serialise pass and a decode pass for the same bytes.
- The engine's own counts are 116 to 1,036 draws (R). At 10k entities every variant is within 0.3 ms (SM). The choice buys design, not time, at today's size: no encoding, one layout, and a log that a worker packet needs anyway (§3.7).
- Structural events (create, free) go through the same columns: a row's `gen` and `flags.live` say what happened; frees are applied at the start of `plan()` (ruling R41; this line said `beginFrame`).

Not measured: the writer with a mask and a log in the loop (SM's variant a had neither and scanned all rows), simd128, and any
engine-scale frame. **P3 measures the writer on Night City** (acceptance: at most 1.5 times SM's in-place write of the same rows);
the fallback is a ring for the mesh table only.

### 3.2 Handles (R6, R7)
A handle is a `u32`: index in the low 22 bits (4,194,304 rows, 42 times the 100,000-entity design point) and a 10-bit generation in the
high bits. Index 0 is the null handle. The core owns the free list, which is **first-in-first-out**, and **retires a slot whose
generation reaches 1,023** (it is never handed out again; about one row per 17 s of the worst churn, est.), so a stale handle can never
alias a live object. Every handle kind and its owner:

| Handle | Allocated by | Written by | Freed by |
|---|---|---|---|
| `DrawableId` | core (`table_try_alloc`, pools) | TS writers (`DrawableWriter`, content writers) | the writer, applied at `beginFrame` |
| `MeshId`, `TextureId` | core (asset store) | model and image loaders (TS) | the loader on release; GPU memory goes at the next frame |
| `MaterialId` | core (material table) | the material library (`MaterialHost`) | the library when its last user goes |
| `LightId` | core (light table) | the lighting writer | the writer |
| `ViewId` | core, from `ViewRequest`s in `plan_views` | TS writes requests; the core writes `ViewInfo` | the core, when no request names it for a frame |
| `PassId` | core (pass registry) | `PassHost.declare` | `PassHost` dispose |
| `PipelineId` | core only | – | the core's cache |
| `SceneId`, `SurfaceId` | core (`scene_create`, `surface_create`) | the host | the host |

**Supply.** TS keeps a local pool of 256 pre-allocated handles per table, refilled by `table_alloc_batch` in `beginFrame`, outside the
write window (§4.4). `create` takes from the pool, writes the row and sets `live`. **When the pool is empty it falls back to
`table_try_alloc` (class A0), which succeeds while reserved capacity remains**; it never returns "retry next frame" for a load. Loaders call
`scene_reserve(table, rows)` with the scene's count before the frame that creates its objects (a level of 20,000 drawables is
reserved once, in `beginFrame`). If a reserve is exhausted anyway, `create` returns null, counts `createRefused` and warns once: that is
a missing reserve, a bug in the loader, not a wait.
`free` queues the row; the core applies frees at the start of `plan()`, bumps the generation and clears `live`. A write to
a stale handle (generation mismatch) is skipped and counted in `Diagnostics.staleWrites`. A draw never references
a freed row: draw lists are built from `live` rows each `plan()`. Handles are plain integers, so a native host allocates them
the same way.

### 3.3 Tables, field by field
Notation: **TS** writes; **core** derives; **GPU** is a buffer the core uploads. Sizes in bytes per row. Matrices are 16 `f32`,
column-major, translation at `[12..14]` (as `shapeWorldBox` reads them), **left-handed, +Y up, +Z forward** (ADR 0164; ADR 0014's
right-handed convention was replaced, and the comment at `render/babylon/meshes.ts:94` is stale, R22), origin-relative f32 (ADR 0786;
the 64-bit ECS matrix stays in the ECS, ADR 0012; the writer subtracts the render origin, which is in `FrameSettings`) `[E12]`.

**The layout rule (R16, owner).** Data read together in a loop is stored together; hot fields are split from cold ones; there is no heap
object per drawable and no hash lookup per drawable on the per-frame path, in TypeScript or in Rust. Each column below is marked
**hot** (read for every live row, every frame, by the loop named), **dirty** (read only for rows in the log, or for rows a pass draws) or
**cold** (read on an event: creation, picking, debugging, a load). Columns are separate arrays, so a loop streams only the columns it
names. The 4-wide loops (`cull`, `bounds`, `lod`) read their columns in `F4` lanes (§7.2). Bounds are stored as two 4-lane vectors
(min, max, the fourth lane unused) so a cull step is two aligned loads.

**Drawable table** (one row per drawn object or batched instance source; **296 B** a row, hot working set **43 B**). The first draft's 224 B was an
addition error: the columns sum to 296 B. The architect's 160 B plus the core's 64 B `prevWorld` is 224 B because it omits `params`, the LOD and
fade columns and the padded bounds; both agree once those are counted.

| Column | Type | Written by | Heat; read by | Notes |
|---|---|---|---|---|
| `gen`, `flags` | u16, u16 | core (gen), TS (flags) | `flags` **hot**: cull, batch, shadow lists; `gen` cold (write check) | flags: `live, visible, castShadow, receiveShadow, static, perObject, pickable, fade, tint, lightmapDebug` |
| `dirty` | u8 | TS | **hot**: the log reader (`beginFrame`, `plan`) | mask of §3.1 |
| `worldBounds` | f32×8 (min, pad, max, pad) | **core** | **hot**: `cull` (F4 lanes), `occlusion` | local bounds (mesh table) × `world`; recomputed for rows in the log, and on demand by a query (R10) |
| `layerMask` | u32 | TS | **hot**: `cull` | |
| `visMask`, `level`, `fadeIn/out` | u32, u8, f32×2 | **core** | **hot**: `lod`, list building | LOD result per view bit (up to 32 views a frame) |
| `batchKey` | u64 | **core** | **hot**: `batch`, `sort` | hash of (mesh, material slots, casting, queue, perObject) |
| `world` | f32×16 (align 64) | TS (rows in the log) | dirty: `bounds`, `upload` of a changed instance | from ECS `LocalToWorld`; see the ECS option (§11.9) |
| `prevWorld` | f32×16 | **core** | dirty: `upload` (velocity) | copied from `world` in `beginFrame` for rows in the log; removes the TS copy `MeshBatches` does (ADR 0737) |
| `mesh` | MeshId | TS | dirty: `batch` (key rebuild) | |
| `matFirst`, `matCount` | u32, u16 | TS | dirty: `batch` | range in the slot table (below) |
| `lodGroup`, `lodBias` | u32, f32 | TS | dirty, and **hot** for rows with a group: `lod` | `0` = none |
| `renderLayer` | u8 | TS | dirty: `batch` | |
| `sortOffset` | f32 | TS | **hot** for transparent rows only: `sort` | `MeshRenderer.sortingOffset` (ADR 0779) |
| `params` | f32×16 | TS | dirty: `upload` | 4 vec4: lightmap scale-offset, tint, fade, user data |
| `lightmap`, `probe` | u32, u32 | TS | dirty: `batch` | texture id; probe volume index |
| `skinPalette`, `skinMeshInstance` | u32, u32 | TS (index), **core** (data) | cold: `skin` (skinned rows only) | offset into the palette arena |
| `owner` | u32 | TS | cold: `pick`, `query` | ECS entity id; returned by picking |

The cull loop reads `flags`, `dirty`, `worldBounds`, `layerMask`, `visMask` = 2 + 1 + 32 + 4 + 4 = 43 B of the 296 B row (100,000 rows: about 4.3 MB, which fits a desktop
L2 cache; est., not measured). The old per-object path read a `Synced` object, its components and a Babylon mesh per renderer.

`matSlots`: `u32[]` arena of `MaterialId`, ranges from `matFirst`/`matCount`.

**Mesh table** (asset level; 96 B): `gen`, `flags`, `vertexLayout` (u16, from a generated table), `vertexCount`, `indexCount`,
`indexFormat`, `localBounds` f32×6, `subMeshFirst/Count` (index start, count, material slot per primitive: ADR 0088's index
groups), `lodLevel[8]` (mesh id of each coarser level), `gpuVertex`, `gpuIndex` (core-private ids), `cpuGeom` (offset and length
of the picking copy, below). Written by TS at `create`/`update` from the model pipeline's decoded bytes (three.js loaders stay, ADR 0088/0504); the core copies once into GPU buffers.
CPU picking copy: positions (12 B per vertex) and 32-bit indices for LOD0 and, for models that have them, the occluder
stand-in. Estimate: 1M vertices and 3M indices cost about 24 MB (est.); `[E5]` fixes the budget.

**Material table** (160 B header plus bytes): `gen`, `shader` (u32, §6), `surface` (opaque/cutout/transmissive/transparent, the
queue of ADR 0779, `render/renderQueue.ts`), `blend`, `cull`, `depthWrite`, `featureMask` u64×4 (§6.4), `valuesOffset`/`valuesSize`
into a byte arena laid out by the shader's reflected uniform struct, `textures[16]` (TextureId + sampler state), `version` u32.
TS writes values and bumps `version`; the core compares versions, which replaces `drawStamps.ts` (535 lines) and
`steadyMaterials.ts` (ADR 0735). `MaterialHost.setValue(name, v)` finds the offset in a name table the core exports once
per shader (`shader_layout`, §5).

**Light table** (112 B): `type` (point/spot/directional/hemispheric/area), `color` f32×3, `intensity`, `range`, `inner/outer`,
`position`, `direction` (origin-relative), `areaShape` + `areaSize`, `shadow` (mode, bias, resolution tier, cascade count),
`cookie` TextureId, `bake`, `layerMask`, `importance`. Written by TS (`Light` component). The core builds per-view light lists,
the cluster grid and shadow work from it.

**View table** (384 B; one row per planned view, written by the core's `plan()` from `ViewRequest`s): TS writes
`ViewRequest` (camera components, rect, target kind, post settings: what `planFrame()` consumes today, `render/framePlan.ts`,
151 lines). The core writes `ViewInfo` (matrices, jitter, planes, drawn size, dynamic-resolution scale, cascades) and reads it
back to TS through the plan summary (§5.2).

**Environment and per-frame settings** (`FrameSettings`, 512 B, one row): frame number, `dt`, time (f64), render origin (f64×3),
tier values (shadow quality, upscale mode, dynamic-resolution limits, `maxFramesInFlight`), exposure and fog constants, `timingWanted`
bits, `captureSeed`, `pipelineBudget`. Written by TS once a frame. Environment (sky, IBL, fog volumes) are small tables of the same style.

**Skin and instance arenas**: `palette`: `f32[]` arena, 12 floats a joint (3×4); copied once a frame from the animation module's memory (task B8, R13), TS writes the offset.
`instanceBuffers`: GPU-side, core-private.

**Overlay table** (editor): `OverlayVertex { pos f32×3, color u32, flags u32 }` list plus draw ranges; TS writes (gizmos, grid, guides).

**Heat of the other tables (R16).** *Mesh table*: `flags`, `vertexCount`, `indexCount`, `localBounds` are **dirty**-read by the bounds loop; `subMesh*`, `lodLevel[8]`,
`gpu*`, `cpuGeom` are cold. *Material table*: `version` is **hot** (compared once per drawn material per frame, the `drawStamps` replacement), `shader`, `surface`,
`blend`, `cull`, `depthWrite`, `featureMask` are read when a pipeline key is made (cold after warm-up), `values` and `textures` are read when `version` moved.
*Light table*: `type`, `position`, `range`, `layerMask`, `importance` are **hot** (light culling loop, F4 lanes); `color`, `shadow`, `cookie`, `area*` are dirty or cold.
*View table*: all cold except `viewProjection` and `planes` (**hot** in `cull` and `lod`: read once per loop, not per row).

**Mesh table, material table** gain these columns from round 2 (the rest as above): the mesh table has `residency` (§5.4: `gpuOnly`, `keptForPicking`, `keptGenerated`, `refetch` with a
host handle; R12) and named submesh ranges (`subMeshFirst/Count`: index start, count, material slot, from ADR 0088's index groups); the material table has
`shadingModel` (u8: `default`, `unlit`, `hair`, `skin`, `eye`, `subsurface`, `sprite`; §6.3) and `shadingParams` (2 × vec4, what a lobe needs that a G-buffer holds).

*(Revised 2026-12, ADR 0831.)* The material table as built is the proof's subset (`proof-layouts.md` §2.4: 30 B of
declared columns). Stage c2's geometry pass needs the **surface columns** of a held material (factors, texture slots and
transforms, alpha mode and cutoff, geometry flags, reactive, and a flag "the core composes this surface"), which layout
revision 8 adds after the subset's last column (§4.5). The header above stays the target of stage (d); the revision
takes from it only what the geometry outputs read.

**Probe table** (96 B): `kind` (reflection, planar, volume), `position`, `extent`, `blendDistance`, `texture`, `priority`, `layerMask`, `version`. **Decal table** (112 B): volume matrix
(f32×16), `atlasRect`, `blend`, `layer`, `fade`, `material`, `normalFade`, `layerMask`. Both are written by TS and read by the core's list builders (stage (d) for decals; probes in (b) as light lists).

### 3.4 Variant keys
`ShaderKey = { shader: u32, features: u64[4] }`: the shader id (one of the 9 built-ins `lit`, `unlit`, `physical`, `hair`, `skin`,
`eye`, `subsurface`, `sprite-lit`, `sprite-unlit`; each graph or shader asset gets an id at load) and a 256-bit feature mask.
The mask holds ADR 0106's `KW_*` keywords (5 names today, SH §4), the 116 `MYCO_*` names (SH §4) and the mesh and material
features that Babylon's 313 PBR defines reduce to (the reachable subset is not measured; SH). Names map to bits through
`features.json`, append-only and committed, so a recorded warm-up set stays valid. `PipelineKey = { ShaderKey, pass: u8
(PassKind, 36 values, `render/passPlan.ts`), vertexLayout: u16, target: u16 (index into a table of colour, depth and sample
combinations), state: u32 (blend, cull, depth func, write masks) }`, 64-bit FNV-1a over the packed bytes, with a full compare on
hit. The core exposes `pipeline_key_count`, and the frame stats' `pipelinesMade` reads it.

### 3.5 Per-frame outputs the TypeScript side reads
`PlanSummary` (the core writes it in `plan()`; fixed layout, one `wire_record!` per row type, `[E4]`):
- **header**: frame, view count, draw calls, triangles, instances, pipelines pending, flags (`memoryRefused`, `fullResyncDone`);
- **per view** (`ViewRow`): `ViewId`, key hash, kind, drawn width and height, dynamic-resolution scale, `viewProjection` (16), planes (24), near, far, fovY, jitter (2),
  cascade count, draws per queue (8), `lodVisibilityCounts` (4);
- **per `LODGroup`**: `visibility` (drawn, lodCulled, offScreen, occluded) and level;
- **per batch**: instance count.
`LODGroup.visibility` reads here. `afterPlan` hooks read the summary; `prepareViews` and `fitView` read it through `FeatureView` until stage (b) ends.
**View planning is its own export (`plan_views`)**: it takes `ViewRequest`s and last frames' GPU times (from the result ring; in the worker build they arrive a frame late
`[E19]`) and writes `ViewInfo` rows, with no culling results; it lives in the `render-plan` crate, which has no GPU dependency, so a page-side module can run it (§3.7). The drawn size of a view
follows `drawnSize.ts`'s rule and the dynamic-resolution controller, which reads `FrameDone` GPU time with 10 % headroom.

### 3.6 The result rings (R5)
Two rings of `wire_record!` records in core memory, each with a header `{ head: u32, tail: u32, capacity: u32, lost: u32 }`. A record is its 4-byte header (opcode, version) plus a
fixed payload per type (strides from the generated descriptor; opcodes of the `render` family give the stride, so a reader skips a kind it does not know). Core produces at `head`; TS consumes at
`tail` once at frame start and writes `tail` back. No allocation in TS: it reads through views.
- **Results ring**: 64 KiB. When full, the oldest counter-type records are overwritten and `lost` counts them; late readbacks older than 8 frames are dropped by the reader.
- **Error ring**: 16 KiB, **never overwritten**: when full, new errors are counted in `lost` and the first errors stay (the first is the useful one). Errors carry severity, code, a text id.
- **Panic buffer**: 4 KiB of text, written by the panic hook before the trap; it is not a ring record (a 48-byte payload cannot hold a message).

| Kind (ring) | Payload | Consumer |
|---|---|---|
| `Readback` (results) | exposure value; cluster-ID pick pixel; cloud-shadow mean; auto-exposure histogram result | `autoExposure.ts:284`, `clusters/idPass.ts:383`, `BabylonClouds.ts:398` successors |
| `Counters` | many-lights, GI, VSM, cluster counters with the frame they describe | `FrameStats` (late) |
| `PassTime` | pass-name id, ms | `passMs` |
| `PipelineDone` | `PipelineKey` hash, status, ms | warm-up progress, `pipelinesMade` |
| `AssetReady` | handle, status | load readiness |
| `FrameDone` | frame number, GPU time | pacing `[E17]`, `frameMs`, dynamic resolution |
| `DeviceLost` / `DeviceRestored` | reason | recovery (§5.4) |
| `Error` (errors) | severity, code, text id | log; `diagnostics()` |

### 3.7 With a worker (R11): two transports, one layout
The worker build runs the whole core in a worker on an `OffscreenCanvas`. The page keeps a **page-side module**: the staging store (the same tables, in the page's own wasm memory), `render-plan`
(`plan_views`) and the query crate, so views and queries need no worker round trip and plugin inputs do not arrive a frame late. The layout is the one of §4 in both transports; only how changed rows reach the worker differs.
- **T2, packets (default; needs no cross-origin isolation).** At the end of the page's write window `packet_pack` (generated from the column descriptors) copies the log, the masks and the changed columns of the changed rows into one `ArrayBuffer`, which is
  transferred to the worker; `packet_apply` there writes the rows into the core's tables. One unread packet at most: a newer packet merges into it (masks OR, later values win). Cost on the page: a copy of the changed rows (10,000 rows × the
  changed columns, about 80 B each when only `world` and `flags` move, is 0.8 MB: about 0.2 ms, est. from SM's copy numbers; **P8 measures it**, acceptance at most 0.3 ms).
- **T1, shared memory (where `crossOriginIsolated`).** The core's `WebAssembly.Memory` is shared; TS writes the columns and the log in place, and the worker reads them behind an atomic generation counter at the frame boundary (SM Q4 ran a Rust module in a Worker over such a memory; consume equalled the main thread's).
  No pack. It needs COOP and COEP from the host (Tauri's custom protocol can send them; web and Android hosts must).
What the ABI needs for both, and has: a per-row mask and a log (R4), plain-integer handles, `fullResync`, a separable `plan_views`, and generated `packet_pack` and `packet_apply` per table (§5.1). §11.8 prices the option.

*(Revised 2026-12, ADR 0831.)* **The worker build is in scope** and is stage (w) (`architecture.md` §4, §11). What the
proof built and what is left: `packet_pack` and `packet_apply` exist (`render-core/src/scene/packet.rs`; their column
lists come from the descriptors through constant tables, `proof-layouts.md` §5), T2 measured 0.150 ms p50 for 10,000
changed rows (`proof.md` §4), and the worker's order `frame_begin`, `packet_apply`, `plan` runs. **Not built:** merging
an unread packet into the next by OR-ing masks (`proof-layouts.md` §5, "Merging … is not built"), a count of dropped
packets (`Diagnostics` has no field for it, same section), and the page-side module: `render-plan` is a stub of 46 lines
whose functions answer `NotImplemented` (`native/render/crates/render-plan/src/lib.rs`). Tasks B16, B17 and B18 (§11.4)
build those in stage (b) (the architect's W4 and W5); stage (w) builds the rest (§11.6). T1 is the owner's (OD-5); a
`GPUDevice` shared between the page and the worker is not assumed anywhere (CR-A20), and task B22 confirms that early.

## 4. Byte-exact layouts and versioning

### 4.1 One definition: `myco-wire`, extended (R3)
The repository already has the mechanism: `native/common/wire` (`myco-wire`, `no_std + alloc`, no dependencies) declares **records** with `wire_record!`: fixed-stride little-endian
rows with a 4-byte header (opcode, family version), scalar fields (`u8 i8 u16 i16 u32 i32 f32`) each aligned to its own size, stride rounded to 4, a `RecordDesc` and a decoder that refuses a wrong opcode
or version. `anim-wire` and `myco-tween` use it; the generator that turns descriptors into TypeScript exists only in `anim-wire` (`gen.rs`, 351 lines, writing into the animation plugin's paths). The render core reuses all of that for
rings, arena records, packets, requests, settings and plan rows (they are rows). The hot tables are **columns**, which a row record cannot express (a column has no per-row header, a matrix needs 16- or 64-byte
alignment, the base address depends on capacity), so `myco-wire` gains one declaration beside `wire_record!`. There is no `abi_table!` and no second mechanism.

**`wire_columns!`** (additive; `wire_record!`, `RecordDesc`, `FamilyDesc` and the two existing users do not change):

```rust
// native/render/crates/render-abi/src/tables.rs
use myco_wire::wire_columns;
wire_columns! {
    /// One drawn object or batched instance source.
    pub table Drawable: family(RENDER, 1), id(1), rows(u32), align(16) {
        /// Bit set: live, visible, castShadow, ...
        hot   flags:        u16       @ Ts,   loop(cull, batch);
        /// World-space bounds: min xyz, pad, max xyz, pad.
        hot   world_bounds: [f32; 8]  @ Core, loop(cull, occlusion);
        /// From the ECS's LocalToWorld, origin-relative.
        dirty world:        [f32; 16] @ Ts,   group(TRANSFORM), align(64), loop(bounds, upload);
        cold  owner:        u32       @ Ts,   loop(pick, query);
    }
    dirty_groups { TRANSFORM, MESH, MATERIAL, FLAGS, PARAMS }
}
```
Each column has: a name and doc, a scalar type with a lane count (`[f32; 16]` is `F32 × 16`), its writer (`Ts`, `Core`, `Both`), its **heat** (`hot`, `dirty`, `cold`, the rule of §3.3) and the loops that read it
(documentation the generator prints, and a lint: a column marked `hot` that no declared loop reads fails the build), an optional dirty group (the mask bit a TS write sets) and an optional alignment (default 16).
The macro generates the table's `TableDesc`, one const index per column, an accessor struct over raw base pointers (`unsafe fn` slices given the capacity, used inside the core's loops), and the two hidden columns every table has:
`dirty: u8` and `gen: u16`.

**Layout rule.** A table's block holds its columns one after another in declaration order (`dirty` and `gen` first). Column `c` starts at the next multiple of `max(16, c.align)` after the previous column;
its element stride is `lanes × scalar size`, with no header and no padding between rows. Element `i` is at `base_c + i × stride_c`. Bases depend on capacity, so they are not constants: the core exports
`table_column_ptr(table, column)`, and the generated TypeScript builds one typed array per column from `{ptr, capacity}` (`makeViews`). Offsets are never written by hand. `TableDesc` is a separate type, not a new field of
`FamilyDesc`, so the existing struct literals in `anim-wire` and `myco-tween` compile unchanged.

**Two additions to `Scalar`:** `U64` and `F64` (for `batchKey`, the frame time and the render origin). `Scalar::` is matched only in `record.rs` (checked by grep of `native/`), so adding the variants cannot break the
other crates; the TS generator maps them to `BigUint64Array` and `Float64Array`.

**The generator** is a module `gen` of `myco-wire` behind a cargo feature (`gen`, needs `std`), not a new dependency of either core: given a list of families (records, tables, constants) it writes
`src/engine/render/core/abi.generated.ts` (constants, flag bits, record kinds, per-record offsets, per-table `COLUMNS`, typed-array constructors, `makeViews`, `ABI_VERSION`, packet layouts) and `native/render/include/render.h` (the same, for C).
`render-abi-gen` (a bin in `render-abi`, run by `npm run build:render`) calls it, with `--check` as `anim-wire`'s generator has. `anim-wire`'s own generator is left as it is, and its `tests/generated.rs` stays the guard that
its output is byte-identical; moving it onto the shared module is possible later and is not in this plan. A guard test fails if `abi.generated.ts` differs from the generator's output.

**Version.** `ABI_VERSION` is a 32-bit FNV-1a hash over the descriptors of every record and table in the render family list (names, scalar types, lanes, alignment, strides, groups, heat, constants), in declaration order.
Each record also carries its family's `u16` version in its header, so a ring reader refuses a record built by another layout. `abi_version()` is compared with the generated constant before any other call (§4.3).

**Tests.** `cargo test -p myco-wire` covers the macro (a table's offsets, alignment, a round trip through a raw buffer). `cargo test -p myco-tween` and `-p anim-wire` run unchanged. `render-abi/tests/layout.rs`
asserts `size_of`, `align_of` and `offset_of!` of each GPU struct against the descriptor. A Vitest property test writes random values through the generated TS views and reads them back in Rust, for every table and record.

### 4.2 Alignment
Every column starts on 16 bytes; matrix columns on 64. Row indices, not byte offsets, address a row: element `i` of a column is
`base + i * size`. GPU-bound structs follow WGSL's rules: `vec3` fields are padded to 16 bytes inside uniform structs, storage
structs use std430 (`array<vec4f>`-stride 16). Rust tests assert `size_of`, `align_of` and `offset_of!` of each GPU struct
against the descriptor (`render-abi/tests/layout.rs`).

### 4.3 Version check at start
`abi_version() -> u32` returns `ABI_VERSION`, a 32-bit hash of the descriptor text. TS compares it with the constant in
`abi.generated.ts` before any other call. A mismatch throws one message naming both hashes and the command
(`npm run build:render`). Layout changes need a new hash; no hand-bumped number exists to forget. Saved projects don't hold
any of this: the layout is in memory only, so no project file is affected.

### 4.4 The memory growth rule, in code (R2)
```ts
// src/engine/render/core/CoreMemory.ts
export class CoreMemory {
  private buffer: ArrayBufferLike | null = null;
  private views!: CoreViews;
  constructor(private readonly memory: WebAssembly.Memory, private readonly layout: () => ColumnLayout) {}
  /** After every export in MAY_GROW (and once at frame start). Nothing else makes views. One check: 0.45 ns (SM Q2). */
  acquire(): CoreViews {
    const b = this.memory.buffer;
    if (b !== this.buffer) { this.buffer = b; this.views = makeViews(b, this.layout()); }
    return this.views;
  }
  /** Dev builds: assert that a write window saw no growth. */
  assertCurrent(): void { if (DEV && this.memory.buffer !== this.buffer) throw new Error("views are stale: a MAY_GROW call ran inside a write window"); }
}
```
Rules: (1) `beginFrame(capacities)` is the only call that grows memory on purpose: it reserves tables, the frame arena and `plan`'s scratch from the capacities the host passes, then `acquire()`; (2) **views are re-acquired after every export that
calls wgpu or can allocate**, `execute` and `execute_seam` included (wgpu allocates in linear memory while it encodes), at one check each; the list `MAY_GROW` is generated from the ABI's per-export allocation class (§5.1: A1 and A2);
(3) **no view is written between `execute` and the next `beginFrame`**, so a view made after `execute` is never stale in a write window; (4) the core reserves ahead (`scene_reserve` at load, and in `beginFrame` when free rows fall under 25 %),
because growth is cheap (1 GB in about 2 ms; 256 MB in 0.24 ms, SM Q2) but detaches views, and checking per element costs 9 ns against 0.49 ns for a cached view (SM Q2). Babylon's thin-instance buffers hold references to the arrays given to them,
so in stages (b) and (c) they are re-pointed after `acquire()` returns a new buffer (task B7). The hard cap is 65,536 pages, 4 GB (SM Q2); `[E5]` and `architecture.md`'s memory model set the arena budget (1 GiB desktop, 256 MiB Android, est.).

### 4.5 Layout revisions after the proof: 6 to 8 (revised 2026-12, ADR 0831)

The ABI as built is layout revision 5 (`proof-layouts.md`, `ABI_VERSION` `0x08612d4d`). The groups need three more
revisions. Each is written into `proof-layouts.md`'s successor (`layouts.md` from revision 6; the proof's file stays as
the record of revisions 1 to 5) in the commit that makes it, as revisions 1 to 5 were. **Additive** means every column,
bit and offset of the revision before stays where it was; where a revision changes the meaning of an existing field it
also renames it, so `ABI_VERSION` (a hash over names, types and order) changes and no stale module reads it the old way.

**Revision 6, stage (b), tasks B17 and B20: import slots that can be released; worker counters.**

| Where | Change | Type | Writer | Read by | Additive |
|---|---|---|---|---|---|
| export | `seam_texture_release(slot: u32) -> u32` | | host | core | new export |
| `Capacities` | `import_slots` (the first of the two reserved words) | u32 | host | `frame_begin` grows the backend's slot list to it | yes |
| 5 material | `alpha_texture` **renamed `alpha_slot`**: an import slot, 0 none (was `IMPORT_SLOT_ALPHA_FIRST + alpha_texture − 1`) | u32 | host | the cascade pass | no: a meaning change, renamed |
| constants | `IMPORT_SLOT_ALPHA_FIRST` retired | | | | no |
| `Diagnostics` | `packets_dropped`, `packets_merged` (two of the six reserved words) | u32 | core | host, `diagnostics()` | yes |
| `PacketHeader.flags` | bit 1 `MERGED`: the packet holds rows of an unread packet it replaced (masks OR-ed, later values win) | | page | worker | yes |

`seam_texture_release` (class **A2**, so in `MAY_GROW`: dropping a wgpu texture can push onto wgpu's deferred-destroy
list, which allocates): ends the core's hold on the texture in `slot` (the texture is its maker's, as for an import
that replaces one, `render-wgpu/src/backend.rs` `texture_import`, from line 681); bind groups that named it die, as they do today when a slot
is re-imported. Statuses: `Ok`, `BadArgument` for a slot past `import_slots`, `NoDevice`. Releasing a free slot is
`Ok`. It is called between frames, or after a frame's last seam, never inside a write window.

**Who allocates slots.** The host, not the core: `CoreHost` keeps an `ImportSlots` table (a free list and, per slot,
the `GPUTexture` it holds and a count of the rows that name it this frame). A feed asks for the slot of a texture
(compared by identity, as today), the table imports it on first use and releases a slot whose count stayed 0 for a
whole frame, at the next `frame_begin`. The cascade feed's fixed slot layout (cascade map in the low slots, alpha
textures from 64) goes; every slot comes from the table. Slots are grown at `frame_begin` from `import_slots`, which
the host sets from its table's high-water mark (the backend's fixed cap of 4,096, `backend.rs:47`, becomes the
default).

**Revision 7, stage c1, tasks C2, C7a, C17, C21: the group call, the depth group's shadow passes, diagnostics.**

| Where | Change | Type | Writer | Read by | Additive |
|---|---|---|---|---|---|
| export | `execute_group(group: u32) -> u32` *(second pass, R63: no masks argument; the core reads its own block at `seam_masks_ptr()`)* | | host | core | new export |
| export | `seam_masks_ptr() -> u32` | | | host | new export |
| 8 pass | kinds 3 `local_spot`, 4 `local_point_face`, 5 `cache_restore`, 6 `cache_save` (kind 2 `cascade` stays) | u8 values | TS | core | yes |
| 8 pass | columns `target_slot`, `target_layer`, `source_slot`, `source_layer` | u16 ×4 | TS | the group's passes | yes |
| 8 pass | column `load_mask` (bit 0 depth, bits 1 to 6 colour targets: 1 load, 0 clear) | u8 | TS | the group's passes | yes |
| 8 pass | column `group` (0 none, 1 the depth group G1) | u8 | TS | `plan`, `execute_group` | yes |
| 9 cascade view, read as **shadow view** | flags bit 4 `local_spot`, bit 5 `local_point`; column `light_pos` (xyz, w the range: the point map's distance depth) after `light_dir` | f32×4 | TS | the local passes | yes |
| `Diagnostics` | `seams_last_frame` (hand-over pairs this frame), `group_passes_left_last_frame` (two of the four reserved words left after revision 6; two stay reserved). *(Second pass: `seam_encode_us_last_frame` removed, R63, the host times its own call; `group_failures_total` removed, R62, the core never hears of a GPU-side failure, so the host counts it)* | u32 | core | host, `diagnostics()` | yes |
| status | `STATUS_PARTIAL` (9): *(second pass, R62)* the core decided, before encoding anything, that some chains not left could not be encoded; the `done` bitset names the rows it encoded | | core | host | yes |
| constants | `GROUP_DEPTH` (1); `PASS_KIND_*` for kinds 3 to 6 | | | | yes |
| rule | a group pass's `PassTime` record carries its pass row's `key_hash` as `pass_name` | | core | host (`passMs` key) | rule only |

`execute_group(group)` (class A2; *second pass, R63:* the group only, since the masks' address is the core's own):
runs, in pass-row order, every pass row of the frame whose `group` column is `group`, encodes them into one command
buffer and submits it before it returns (the flush rule, `sharedDevice.ts`, unchanged: the host calls it through
`runSeam`). The masks block, at the address `seam_masks_ptr()` returns, holds two bitsets of
`ceil(group_pass_rows / 32)` words each, **`leave`** (written by the host after `plan`, before the call) and **`done`**
(written by the core). Bit `i` is the `i`-th pass row of the group in row order; a pass row is one cascade layer and
`which`, one local spot map, one point face, one cache copy, or (revision 8) the geometry pass, so R59's per-layer mask
and the architect's per-face and per-pass mask (CR-A10) are the same bitset. A row whose `leave` bit is set is neither
cleared nor drawn; the host has Babylon draw that pass whole, clear on, after the hand-over out.

*(Revised 2026-12, ADR 0831; second pass, R62.)* **What `done` reports.** The core decides readiness for every row
before it encodes the first, and decides it **per chain**: a cached layer's or face's rows (its restore or stale clear,
its stills, the save, its movers) form one chain, and every other pass row is a chain of one. A chain is ready (every
pipeline, mesh and texture its rows name is there at the call) or it is not drawn at all: the proof's "ready, or
nothing" (`passes/cascades.rs`) applied per chain instead of per frame. The host writes `leave` by chain too: a bit
set on one row of a chain leaves the whole chain, which the core enforces. `done` is set for the rows of the chains the
core then encodes, and is final before anything is submitted. The status: `Ok` when every row not left is done,
`STATUS_PARTIAL` when some chain not left was found not ready at the call, `STATUS_NOT_READY` when none was encoded
(R49's meaning: the host draws the group's passes itself). The host has Babylon draw every row not done whole, clear on,
after the hand-over out; a cached chain not done is Babylon's through its own cache path (task C17). **What `done`
cannot report:** anything the GPU finds. WebGPU reports a validation error or a lost device after the call has returned
(`onuncapturederror`, `device.lost`), and a command buffer with a validation error runs none of its commands, so no
such failure clears a bit in the frame it happens. Those take the host's path (`architecture.md` §9, last row): the host
counts them (`groupFailures` in the surface's diagnostics record, a host counter, not an ABI word), turns the group off
on that device and has every cache redrawn from a cleared layer, as the proof's seam 1 does (`coreCascades.ts`
`after`); a lost device takes the loss path for both renderers, since they share it.

**What `seams_last_frame` counts** (second pass, R63): **hand-over pairs**, not calls. In stage (c) one `execute_group`
call is one pair (Babylon to the core and back). From d1, where the core hosts, the core's frame runs up to Babylon's
slot, returns, and resumes after it: two calls around one slot, still one pair. The gates read this count.

The block is sized from `Capacities.passes` by `frame_begin` and its address
is re-read after any `MAY_GROW` call. No table row is written after `plan` (R59's rule holds: the masks block is not a
table). The proof's `execute_seam(seam, leave)` stays until task C17 retires the proof's two seams, then leaves §5.1.

Why a bitset over pass rows and not `leave: u32` as R59 built it: Night City Low draws four cascades and its shadowed
local lights (ADR 0702: a point light is six faces), so a group's passes do not fit 32 bits, and the per-face cache of
ADR 0711 §2 needs a bit a face.

**Revision 8, stage c2, tasks C7b, C15, C16: the geometry pass, the camera's view row, the material surface table.**

| Where | Change | Type | Writer | Read by | Additive |
|---|---|---|---|---|---|
| 8 pass | kind 7 `geometry`; `load_mask` covers its depth and its colour targets | u8 value | TS | core | yes |
| 7 view | `prev_view_projection` | f32×16 | TS (Babylon's matrices of the last frame) | geometry pass (velocity) | yes |
| 7 view | `viewport` (u0, v0, u1, v1 of the allocated target: `ViewportScale`, ADR 0780 §2.1) | f32×4 | TS | geometry pass | yes |
| 7 view | `prev_jitter` (`jitter` exists) | f32×2 | TS | velocity | yes |
| 7 view | `origin_shift` (the render origin's move since the last frame, ADR 0786; w unused) | f32×4 | TS | velocity | yes |
| 7 view | `geometry_targets` (bit per output: view depth, normals, linear velocity, blur velocity, reflectivity, albedo, reactive in velocity's blue) | u16 | TS (from `passPlan.ts`) | pipeline key | yes |
| 7 view | `target_slots` (import slot per output, in the order above, and the depth buffer last) | u16×7 | TS | geometry pass | yes |
| 5 material | `base_color`, `metal_rough` (metallic, roughness, reflectance, normal strength) | f32×4 ×2 | TS | surface template | yes |
| 5 material | `albedo_slot`, `normal_slot`, `metal_rough_slot` (import slots; `alpha_slot` from revision 6) | u16 ×3 | TS | surface template | yes |
| 5 material | `albedo_uv`, `normal_uv`, `metal_rough_uv` (scale xy, offset xy) | f32×4 ×3 | TS | surface template | yes |
| 5 material | `uv_sets` (UV channel per texture, 4 × 2 bits), `sampler_bits` (clamp u, clamp v, nearest, per texture) | u8, u16 | TS | surface template | yes |
| 5 material | `reactive` | f32 | TS | velocity's blue | yes |
| 5 material | `geometry_flags` (the bits of `render/geometryFlags.ts`, ADR 0785 §6.6, written to normal alpha) | u8 | TS | surface template | yes |
| 5 material | `surface_flags`: bit 0 `core_composes`, bit 1 `vertex_color`, bit 2 `normal_map_green_down`, bit 3 `depth_prepass_transparent` | u16 | TS | `plan` (held or leftover), template | yes |
| constants | `PASS_KIND_GEOMETRY` (7); `MESH_VERTEX_LAYOUT_*` 4 to 7 (as built at CM1, 2026-12-26: layouts 0 to 3, which are position alone, with a UV set, with a normal, with both, each with a vertex colour after them; no layout carries tangents, the normal map's frame coming from screen derivatives as on Babylon's path, and none a second UV set, which is a later revision's); `GEOMETRY_KEY` flag set (the outputs, cutout, double-sided, normal map, vertex colour, second UV) | | | | yes |

**`core_composes`.** TypeScript sets it for a material whose surface the core can compose for the geometry outputs: a
built-in PBR or unlit surface with no slot contribution in the vertex or surface half (§6.3) and no shader graph or
shader asset. Everything else is a leftover until stage (d) step d2 composes it. `plan` builds the geometry pass's
ranges from the batches whose every material slot has the bit; Babylon's geometry task drops exactly those batches
(task C7b). The material table's 160-byte target header (§3.3) is not taken whole: the revision adds only what the
geometry outputs read, and stage (d) adds the rest.

**What changes for the host, by revision.**
- *Revision 6.* `CoreHost` gains `ImportSlots` (above) and `release` before `frame_begin`; `coreCascades.ts` and
  `coreMeshRows.ts` ask it for slots instead of computing them; `CoreHost` reads the two packet counters into the
  surface's diagnostics record. The packet path gains the merge (B17).
- *Revision 7.* A new feed, `render/babylon/coreDepthGroup.ts`, replaces `coreCascades.ts`'s two seams: it writes the
  pass rows of kinds 2 to 6 and the shadow view rows of the local lights (matrices from Babylon's generators in this
  frame, R50's rule extended), fills `leave`, calls `execute_group` through `runSeam` at one task placed before the
  first shadow task (`frameGraph.ts` `addTasks`), reads `done`, and tells Babylon's shadow tasks what to draw before
  the group and what after (task C17 splits them). `feeds.ts` gains the `DepthGroupFeed` interface; `CoreHost`
  exposes `executeGroup` (§5.2). The distance field and GI world tasks move after the group (CR-A2).
- *Revision 8.* `coreDepthGroup.ts` adds the geometry pass row and the camera's view-row fields; `coreMeshRows.ts`
  writes the surface columns and `core_composes`; Babylon's geometry task (`geometryPasses.ts`) skips its clear and
  the held batches on a core frame and still runs its after-task hooks (`viewDepthDrawn`, `clusterViewDepthDrawn`,
  `geometryPasses.ts:251-252`), which read the finished depth; the G-buffer's textures are imported through
  `ImportSlots` when their `GPUTexture` identity changes (a graph rebuild).

**Later revisions, not laid out here.** Stage (d) step d1, when the core hosts the frame graph, inverts the seam: the
core runs its graph up to Babylon's slot, returns, the host has Babylon draw the slot into core-made textures, and the
core resumes for G4 and presents (one export taking the part to run, est.); that revision is d1's first task (D23).
Stage (w) takes `max_frames_in_flight` (a reserved byte of `FrameSettings`) and uses `FrameDone` as built.

## 5. The wasm and native ABI

Calling convention: plain C ABI, `u32` pointers and lengths into the core's memory, no wasm-bindgen object in the per-frame path
(as `native/visibility` does for per-frame data and `wasm-bindgen` for setup only, `vis-wasm`). The web glue (`render-wasm`)
adds wasm-bindgen for what only a browser can give: `GPUDevice`, canvas, `ImageBitmap` (`externref`; cost not measured, SM Q3).
Allocation classes: **A0** never allocates and never grows memory; **A1** may allocate in the core's heap and so may grow
memory (`MAY_GROW`); **A2** also creates GPU objects (and so is in `MAY_GROW` too).

### 5.1 Exports
| Export | Signature | Class | Notes |
|---|---|---|---|
| `abi_version` | `() -> u32` | A0 | §4.3 |
| `core_init` | `(cfg_ptr: u32, cfg_len: u32) -> u32` | A1 | arena sizes, limits, tier; returns status |
| `device_attach_web` | `(device: externref, queue: externref, canvas: externref)` | A2 | web glue; the host made the device (§7.3) |
| `device_attach_native` | `(host: *const HostVTable)` | A2 | native glue |
| `scene_create`, `surface_create` | `(kind: u32) -> u32` | A1 | scene and surface handles (R9, §9); a surface views one scene |
| `table_column_ptr` | `(table: u32, column: u32) -> u32` | A0 | base address; re-read after any `MAY_GROW` call |
| `table_alloc_batch` | `(table: u32, n: u32, out_ptr: u32) -> u32` | A1 | handle pool refill (in `beginFrame`) |
| `table_try_alloc` | `(table: u32) -> u32` | A0 | 0 when the reserve is used up; never grows (R7) |
| `table_free` | `(table: u32, handle: u32)` | A0 | queued |
| `scene_reserve` | `(table: u32, rows: u32) -> u32` | A1 | grows columns; loaders call it before the frame that creates the scene's objects |
| `log_ptr` | `(table: u32) -> u32` | A0 | the log of written rows: `u32 count, u32 rows[]`; TS appends (§3.1) |
| `frame_begin` | `(capacities_ptr: u32, settings_ptr: u32) -> u32` | A1 | **R1**: reserves tables, arena and scratch from the capacities; latches `FrameSettings` (with `fullResync`); opens the write window if `frame_open` has not since the last `plan` (**R55**). The only call that grows memory on purpose. (The logs are read and cleared, and frees applied, by `plan`: as built.) |
| `frame_open` | `() -> u32` | A0 | **R55**: opens the write window, once a plan: the rows the last `plan` freed return to the supply and `world` is copied to `prev_world` for the rows that plan read as written. The host's writer calls it before its first row write after a `plan`, so a move made during the World's sync is written once, into its row; rows are still made after `frame_begin` |
| `plan_views` | `(requests_ptr: u32, n: u32) -> u32` | A0 | in `render-plan`; writes `ViewInfo` rows; no culling results; page-side in the worker build |
| `plan` | `() -> u32` | A0 | culling, LOD, batching, sorting, light and shadow lists; **allocates nothing** (scratch reserved by `frame_begin`); returns the summary pointer |
| `arena_ptr` | `() -> u32` | A0 | the frame arena (§2.2 `FrameArena`): plugin features write `wire_record!`s into it after `plan` |
| `execute` | `() -> u32` | A2 | runs the frame graph; encodes and submits; returns status |
| `execute_seam` | `(seam: u32, leave: u32) -> u32` | A2 | stage (c): runs the core's passes up to seam `seam` while Babylon is the guest (§5.5), but those of the cascade layers in the mask `leave` (ruling R59). *(Revised 2026-12, ADR 0831:)* the proof's two cascade seams only; retired by task C17 when `execute_group` replaces them |
| `execute_group` | `(group: u32) -> u32` | A2 | *(revised 2026-12, ADR 0831; layout revision 7; second pass, R63)* stage (c): one call a frame runs every pass row of group `group` in row order into one command buffer and submits; it reads the `leave` bitset (host) and writes the `done` bitset (core, decided per chain before encoding, R62) in the block at `seam_masks_ptr()`; `Ok`, `STATUS_PARTIAL`, `STATUS_NOT_READY` (§4.5). From d1 the core hosts and the inverted seam's export replaces it for the frame (D23) |
| `seam_masks_ptr` | `() -> u32` | A0 | *(revised 2026-12, ADR 0831; revision 7)* the address of the `leave` and `done` bitsets, sized by `frame_begin` from `Capacities.passes`; re-read after any `MAY_GROW` call |
| `seam_texture_import` | `(slot: u32, texture: externref, desc: u32) -> u32` | A2 | as built in the proof (`render-wasm/src/seam.rs`); *(revised 2026-12, ADR 0831)* slots allocated by the host's `ImportSlots` (§4.5) |
| `seam_texture_release` | `(slot: u32) -> u32` | A2 | *(revised 2026-12, ADR 0831; revision 6)* ends the core's hold on a slot's texture; between frames or after the frame's last seam (§4.5) |
| `packet_pack`, `packet_apply` | `(out_ptr, cap) -> u32`, `(in_ptr, len)` | A0, A1 | worker transport T2 (§3.7); generated per table from the column descriptors |
| `results_ptr`, `results_ack`, `errors_ptr`, `errors_ack` | `() -> u32`, `(n: u32)` | A0 | §3.6; `panic_ptr` returns the 4 KiB panic buffer |
| `asset_declare` | `(kind: u32, desc_ptr: u32) -> u32` | A1 | mesh, texture; flags `keptForPicking`, `keptGenerated`, `refetch` (§5.4) |
| `mesh_alloc` | `(vertex_bytes: u32, index_bytes: u32, layout: u32) -> u32` | A1 | returns a write pointer for the decoder to fill in place |
| `mesh_commit` | `(mesh: u32) -> u32` | A2 | uploads; 0 when the device refused (the bytes stay, commit again) |
| `texture_alloc` | `(w: u32, h: u32, d: u32, fmt: u32, mips: u32) -> u32` | A2 | |
| `texture_write` | `(tex: u32, mip: u32, ptr: u32, len: u32)` | A2 | |
| `texture_import` | `(tex: u32, source: externref)` | A2 | web glue only: `copyExternalImageToTexture` from canvas or `ImageBitmap` (`uiTextureUpload.ts`) |
| `shader_register` | `(name_ptr, name_len, src_ptr, src_len)` | A1 | one WGSL module; the pack is loaded at start (§6.6) |
| `shader_layout` | `(shader: u32, out_ptr: u32, cap: u32) -> u32` | A0 | uniform name → offset table; TS caches name → offset per shader (`MaterialHost.setValue` does no string lookup per call after the first) |
| `pipeline_request` | `(keys_ptr: u32, n: u32)` | A1 | warm-up set; created two a frame (`pipelineBudget`) |
| `pipeline_stats` | `() -> u32` | A0 | pending, done, failed |
| `query_ray` | `(ray_ptr: u32, mask: u32, out_ptr: u32, cap: u32) -> u32` | A0 | hits (drawable, submesh, distance) against geometry (CPU copies, §5.4) |
| `query_bounds` | `(drawable: u32, out_ptr: u32) -> u32` | A0 | world box |
| `query_rect` | `(rect_ptr: u32, mask: u32, out_ptr: u32, cap: u32) -> u32` | A0 | box select |
| `query_probe_ray_down` | `(grid_ptr, out_ptr) -> u32` | A0 | `castRaysDown` (editor) |
| `diagnostics` | `(out_ptr: u32, cap: u32) -> u32` | A0 | counters, stale writes, memory, rows per table, pipelines by state |
| `core_dispose` | `()` | A1 | |

**Queries are live (R10):** a query sees every write made before it. The query crate reads the staging rows and the log, and **recomputes the bounds of dirty rows on demand** (as Babylon computes world matrices on demand today), so editor picking never lags a moved selection. What is derived from
rendering (GPU readbacks, pass times, per-view LOD results) is at most one frame old `[E2]`. In the worker build queries run in the page-side module over the staging store.
Panics: the web build uses `panic = "abort"` with a hook that writes the message into the 4 KiB panic buffer before the trap (the native/nav pattern); `diagnostics()` reads it; TS then creates a new instance and sends `fullResync`. `[E11]`

### 5.2 One frame (R1)
```ts
// src/engine/render/core/CoreHost.ts (shape)
beginFrame(settings, capacities) {   // the only call that grows memory on purpose
  this.results.drain(); this.pools.refill();
  this.wasm.frame_begin(capPtr, settingsPtr);   // reserves; latches settings; opens the write window if a writer has not already (frame_open, R55)
  this.cur = this.mem.acquire();
}
write(world)   { /* feature writers fill columns through this.cur: mask |= bit; append to the log on 0 -> nonzero */ }
plan()         { const s = this.wasm.plan(); return readPlanSummary(this.cur, s); }    // A0: allocates nothing
afterPlan(s)   { /* plugin features read the plan; write arena records and per-view rows only (no column of a table) */ }
execute()      { const r = this.wasm.execute(); this.cur = this.mem.acquire(); return r; }   // A2: re-acquire at one check
// stage (c): executeSeam(n) is called by the Babylon adapter between Babylon's passes (§5.5)
// (revised 2026-12, ADR 0831; second pass, R62, R63) stage (c): one group a frame, through runSeam (sharedDevice.ts)
executeGroup(group, leave: Uint32Array) {   // A2
  this.mem.acquire().seamLeave.set(leave);                    // the leave bitset, by chain, written after plan, not a table row
  const t0 = performance.now();
  const status = this.wasm.execute_group(group);              // the core reads its own masks block (seam_masks_ptr)
  this.seamCallMs += performance.now() - t0;                  // the host times its own call (R63), as it does for coreSeamMs
  this.cur = this.mem.acquire();                              // re-acquire: the call may grow memory
  return { status, done: this.cur.seamDone };                 // the chains the core encoded; the rest are Babylon's, whole
}
// GPU-side failures never come back through the call: the device's onuncapturederror and lost handlers count them
// (groupFailures), turn the group off on that device and mark every cache for a redraw (R62).
```
The frame is `beginFrame`, `plan`, `afterPlan` hooks, `execute`, as the architect's §2.1. `[E3]` is settled by the rule that after `beginFrame` the tables are read-only to features; only the arena and the per-view rows take writes.

### 5.3 Native host
`render-capi` exports the same functions as `extern "C"` in a `cdylib`/`staticlib`. Differences only where a browser is involved:
`device_attach_native` takes a `HostVTable` (surface, file read, log, clock, panic buffer, external-image import; `[E14]`, the fields wait on ADR 0541); `texture_import` does not exist
(a native host decodes into `texture_write` or the core's own decoder crate does); the native host writes columns from Rust
directly through the same `table_column_ptr`. The layout descriptors are shared, so one generated header (`render.h`) is
produced beside the TS file. The native build runs the core's tests from stage (c) (ADR 0827 item 1).

### 5.4 Failure, and what the core keeps of an asset (R12)
**Asset memory.** Texture bytes are **dropped after upload** and fetched again through the host after a lost device (each texture keeps a `refetch` handle the host can resolve). Kept in CPU memory: generated content (`keptGenerated`) and geometry flagged for
picking (`keptForPicking`: positions and 32-bit indices, 12 B a vertex plus the indices; 1M vertices and 3M indices cost about 24 MB, est.). Mesh vertex and index bytes of other meshes are re-fetched like textures. A level with hundreds of MB of textures therefore costs no wasm memory.
**Device lost:** a `DeviceLost` record; TS stops calling `execute`, calls `device_attach_*` with the host's new device, sends `fullResync`; the core re-creates buffers from the kept copies and asks the host to re-fetch the rest, warms pipelines behind the loading screen, then emits
`DeviceRestored`. If no device returns, the third request fails and **`Graphics.deviceState`** becomes `"unavailable"` (a public field with an event, added at stage (c) with its record, R23); the game shows its message and the surface keeps its last picture.
Pipeline compile failure: the core substitutes the shader's fallback material (magenta unlit) and writes an `Error` record naming the `ShaderKey`, source file and line. Backgrounded tab: rAF stops; on return TS drops results older than 8 frames and clamps `dt` `[E17]`.

### 5.5 The Babylon seam, as the stage (c) ABI uses it
Seam ids are the order of Babylon's frame (shadows, geometry, render, post, overlay). Between two Babylon passes the adapter calls Babylon's `flushFramebuffer` (it ends the current pass, submits both encoders, creates new ones and resets the bundle list,
`webgpuEngine.pure.js:2382-2405`; the engine already calls it mid-frame, `clusteredLightCulling.ts:222`; it is `@internal`, re-checked on each Babylon upgrade), then `execute_seam(n)`; queue order is submit order. At most 4 seams a frame. The textures a core pass writes
that Babylon samples are imported once and identity-checked each frame; buffers Babylon binds must be core-made `GPUBuffer`s exported to it (whether wgpu's web backend can hand out a `GPUBuffer` is settled by P7b; fallback: the raw-bindings backend, §7.3).

*(Revised 2026-12, ADR 0831; second pass, R63.)* **One hand-over each way a frame, not up to four seams.** A game
frame has at most one hand-over each way (`architecture.md` §3.2, "Groups"); what is counted and gated is hand-overs
(`seams_last_frame`, pairs), not calls: in stage (c) that is one group call, and from d1 two calls around Babylon's one
slot. In stage (c) the call is `execute_group(GROUP_DEPTH)` at one task
placed before Babylon's first shadow task, after Babylon's remaining clears and, on a frame that redraws a cached layer
with Babylon still casters in it, Babylon's stale-layer clears and still leftovers (task C17). The proof's two cascade
seams (`SEAM_CASCADES_BEFORE`, `_AFTER`) are replaced, not kept beside it. Only textures cross in stage (c) (the cascade
map and its cache, the local maps, the G-buffer's targets and depth, the held materials' textures, all through
`ImportSlots`); P7b answered the buffer question as "not needed before stage (c)" (R51), so task C25 answers it for
stage (d) step d3. What the host must still see to is `sharedDevice.ts`'s list, unchanged: the per-pass timer closes
before the flush, views are re-acquired after the call, a shared texture is re-imported only when its identity
changes. A moved pass with Babylon leftovers has two parts (the core's, then Babylon's after the hand-over out); its
`passMs` key is the sum of both (task C9).

## 6. The shader contract

### 6.1 Principle
Plain WGSL with a module system, as SH recommends. Engine text stays in WGSL files (`src/engine/render/shaders/**/*.wgsl`);
KSL (8,399 lines, SH §1) and the `${}` expansions (4,572 lines in 57 literals, SH note A) are turned into WGSL by a build step,
`npm run build:shaders`, which writes `shaders.pack` (name → text). The pack is a data file, not part of the wasm: a shader fix
needs no Rust rebuild and no committed binary. The dev server reloads it. The native player reads the same file. A user's shader graph or asset
compiles in TS (the compiler is pure TS, `compile.ts:2-8`, SH §5) to WGSL chunks and is registered at load; an export
precompiles them.

### 6.2 Slots
A slot is a named insertion point in a template with a typed context. A contribution targets a slot:

```ts
export interface SlotContribution {
  readonly owner: string;                         // plugin name; also the sort key (plugin order, ADR 0130 `after`)
  readonly slots: readonly { slot: SlotName; wgsl: string; reads?: readonly string[] }[];
  readonly features?: readonly string[];          // feature-mask names it turns on (§3.4)
  readonly uniforms?: readonly { name: string; type: UniformType }[];   // appear in `plugin.<owner>` struct, group 1
  readonly textures?: readonly { name: string; dim: "2d" | "3d" | "cube" | "2darray" }[];
  readonly viewValues?: readonly { name: string; type: UniformType }[]; // written once a view (today's ViewValues, viewValues.ts)
  readonly vertex?: readonly { slot: VertexSlot; wgsl: string }[];
}
```
The composer replaces `//@slot <name>` in a template with the contributions' text in owner order, each in its own function
`fn <owner>__<slot>(ctx: ptr<function, <Ctx>>)` so a plugin sees only its context and its own uniforms. No regex runs over
expanded text. Diagnostics: the composer keeps a line map, so a naga or Tint error names the contributor's file and line.

### 6.3 The slots (replace the 33 of `PBR_POINTS`, `pbrInjection.ts:48-209`, and Babylon's ten `CUSTOM_*`): 43 in all (R8)
Context structs: `V` = `VertexCtx { pos_local, pos_world, normal, uv, instance, view }`; `S` = `SurfaceCtx { albedo, alpha, normal_w, pos_w, uv,
roughness, metallic, reflectivity, occlusion, emissive, view_dir, ndv }`; `L` = `LightCtx { index, dir, color, atten, shadow, ndl }`;
`T` = `TotalsCtx` (accumulators). "Kind" is the contribution rule of `pbrInjection.ts` (statement, argument, value, read, perLight, replace).
**Half** is the new column: `vertex` (runs in the vertex stage), `surface` (what the base pass computes: it writes the surface), `lighting` (wherever lighting is evaluated: the colour pass today, a resolve pass if the owner chooses deferred) or `output` (what a pass writes besides colour).
The 33 injection points are **20 surface and 13 lighting** (counted from the table below). Exact argument sets are fixed in task D2 by reading each pattern; those below are the design.

| Slot | Stage | Half | Lands | Context | Kind |
|---|---|---|---|---|---|
| `worldPosition` | V | vertex (surface) | after the world position is made | `V` (mutable `pos_world`) | statement |
| `previousPosition` | V | vertex (surface) | where the previous-frame position is made (velocity) | `V`, `prev_world` | value |
| `albedoBlock` | F | surface | after base colour and alpha are read | `S` mutable albedo/alpha | statement |
| `surfaceNormal` | F | surface | after the normal is made, before lighting | `S` | statement |
| `reflectivity` | F | surface | after metallic/roughness are read | `S` | statement |
| `clearcoatNormal` | F | surface | clear-coat normal | `S`, `coat` | statement |
| `reflectanceFactors` | F | surface | F0 and F90 | `S` | argument |
| `probeReflection` | F | lighting | environment reflection term | `S`, `env` | replace |
| `clearcoatRadiance` | F | lighting | clear-coat radiance | `S`, `coat` | replace |
| `lightShadow` | F | lighting | per light, shadow term | `L`, `S` (mutable `shadow`) | perLight |
| `lightSkip`, `lightTotals` | F | lighting | per-light skip test; totals | `L`, `T` | perLightCondition, perLight |
| `areaLighting`, `areaSpecularFresnel` | F | lighting | LTC area lights | `L`, `S` | lighting |
| `geometryNormalAlpha`, `linearVelocityBlue` | F | output (surface) | geometry-pass outputs | `S`, outputs | value |
| `irradiance` | F | lighting | indirect diffuse | `S`, `env` (mutable) | replace |
| `translucencyFront`, `translucencyIrradiance` | F | lighting | skin translucency | `S`, `L` | statement |
| `directDiffuse`, `directSpecular`, `finalDiffuse` | F | lighting | direct terms, final diffuse | `L`/`T` | lighting, replace |
| `alphaTestCutoff` | F | surface | cutoff value | `S` | value |
| `parallaxMaxSamples`, `parallaxIterations` | F | surface | parallax loop bounds | `S`, `uv` | value |
| `clearcoatParams`, `sheenColor`, `sheenRoughness`, `subSurfaceIntensity`, `thicknessParam`, `refractionInfos`, `iridescenceParams`, `anisotropy` | F | surface | layer inputs | `S` | read |

Babylon's ten `CUSTOM_*` points become `vertex.definitions`, `vertex.position`, `vertex.world`, `vertex.end` (half `vertex`), `fragment.definitions`, `fragment.begin`, `fragment.beforeLights`, `fragment.alpha` (half `surface`),
and `fragment.beforeOutput`, `fragment.end` (half `output`).
The per-light loop is a real loop over the view's light list (storage buffer); the `{X}` unroll of `perLight` becomes the loop index, and a
feature bit can unroll it where measurement says so. The `babylonShaderFixes.ts` patches (regex fixes to Babylon's bugs, 6 text lines, SH §3) disappear with Babylon.

**Shading models (R8).** The material table's `shadingModel` is an id the lighting half reads: `default`, `unlit`, `hair`, `skin`, `eye`, `subsurface`, `sprite` (the 9 built-in shaders map onto them). **Lighting-slot code reads only what a G-buffer could hold**:
`GBufferCtx { albedo, normal_w, roughness, metallic, reflectivity, occlusion, emissive, pos_w, view_dir, shading_model, params[2] }` (`params` is the material's `shadingParams`). The composer checks each lighting contribution's `reads` list against `GBufferCtx` and refuses
a plugin that names anything else, so a hair, skin or eye plugin is written once and runs in the forward colour pass today and in a resolve pass if the owner picks deferred (§11.8): choosing deferred is then a new pass list in the core's graph, not a new material interface.
Engine plugin shader text moves **once**, by a script (stage (a), A11 to A14), into these slots; the same text runs in the Babylon adapter and in the core.

### 6.4 Defines and variants
The composer takes `ShaderKey.features` and resolves `#ifdef/#ifndef/#if/#elif/#else/#endif` with `defined()`, `!`, `&&`,
`||`, integer comparisons, `#define NAME [value]`, `#include <module>` and the per-light unrolled include (13 uses in Babylon's text, SH §4). Output
is cached per `ShaderKey` in the core; conversion cost today is 6 ms headless a variant (SH §4), and a Rust composer should run in microseconds-to-milliseconds
(est.). A tier change makes 400 to 700 shaders (ADR 0821, SH §4); pipelines follow §6.5.

### 6.5 Bind groups
| Group | Content | Changes |
|---|---|---|
| 0 `View` | uniform `View` (camera, jitter, fog, cascades, time, the 45 view-value families of `viewValues.ts` made fields); storage: `lights[]`, `cluster_grid`, `light_indices` | once a view and pass |
| 1 `Material` | uniform `Material` (the shader's reflected struct); `plugin.<owner>` structs; textures and samplers by name | when `version` changes |
| 2 `Draw` | storage: `instances[]` (world, prev world, params), `skin_palette`, `fade[]`; draw range by `first_instance` | per batch |
| 3 `Frame` | shadow atlas and VSM page table, IBL cube, probes, many-lights and GI textures, comparison and filtering samplers | once a frame |

This follows SH §6's recommendation (one view buffer, one material buffer per material, instance data in storage, groups by change
rate) and removes the need for ADR 0735/0737's keeping machinery (1,762 lines, SH). It uses all 4 default bind groups. Limits to confirm
(`[E8]`, `[E20]`): `maxStorageBuffersPerShaderStage` (default 8), `maxSampledTexturesPerShaderStage` (16), `maxSamplersPerShaderStage` (16).
Draws whose pipeline is not ready are skipped and counted; they are never drawn with a blocking compile. Pipelines are created asynchronously, two a frame (`pipelineBudget`),
ordered by the visible set (B §3: paced two a frame, longest gap 180 to 240 ms at 200 pipelines).

### 6.6 Finding, composing, compiling
Pack load (`shader_register` per module at start) → composer (§6.2 to §6.4) → `naga` validates on native and in CI; on the web the browser's Tint compiles
the text, so a shader that naga accepts but Tint rejects (uniformity of implicit-LOD `textureSample`, SH §1) is caught by a CI step that runs the
composed text of every shipped `ShaderKey` through both. Engine WGSL is written to Tint's rule. Errors carry file and line from the composer's line map and a label of the form `pass / material / variant`.

### 6.7 What a user project's shaders can reference today, and how each keeps working (R8, ADR 0827 item 11)
Read from `scene/shaderAsset.ts`, `scene/shaderGraph.ts`, `scene/material.ts`, `scene/shaderKeywords.ts`, `render/shaderGraph/{shaderAsset,wgsl,wgslHelpers,compile}.ts` and the two sample shader assets (`samples/playground3d/shaders/rim.wgsl`, `samples/techdemo/shaders/crt.wgsl`).
Nothing a user project can write is a Babylon name except in Custom Function text, so most of it is kept as is.

| What a project writes | Names it can reference | Fate |
|---|---|---|
| **Shader asset** (`*.shader.json`, `myco.shader@1`) WGSL | structs `MycoVertex`, `MycoSurfaceInput`, `MycoSurface`; the entry functions it defines, `surface` and `vertexOffset`; `uniforms.<Property>` for each declared property; a texture property `<Name>` with `<Name>Sampler`; `#ifdef KW_<NAME>` keywords | **Kept.** The asset template (`render-shader`) emits the same structs, a material struct bound as the variable `uniforms` (so every property name works unchanged) and the keywords as feature-mask bits. Compiled by the existing TS compiler (`compileShaderAsset`). |
| Shared uniforms in shader assets and graphs | `uniforms.uMycoTime`, `uMycoResolution`, `uMycoMainLightDir`, `uMycoMainLightColor` (`compile.ts` `SHARED_UNIFORMS`, the light helpers) | **Rewritten at load**, by a token-level pass over the asset's own text (not a regex over expanded shader text): `uMycoTime` → `view.time`, `uMycoResolution` → `view.resolution`, `uMycoMainLightDir/Color` → the first of the view's suns, in the colour pass's surface code (vertex code that reads them is refused by name; the depth and the caster variants read the default sun's, white: task D9a). Each rewrite is reported once with file and line. |
| **Shader graph** (`*.shadergraph.json`, `*.shadersubgraph.json`), node-based | nothing by name: the compiler emits WGSL. Its tables name Babylon's dialect (`BUILTINS_WGSL`: `fragmentInputs.vPositionW`, `fragmentInputs.vNormalW`, `scene.view`, `scene.vEyePosition`, `finalWorld`, `vertexOutputs`, the varyings `vMycoUv`, `vMycoObjPos`, `vMycoObjNormal`, `mycoV*`) | **Kept (graph files unchanged); the compiler's tables change.** The 18 builtin expressions, the varying declarations and `FACE_NORMAL_WGSL` are replaced by the slot layer's names (`in.pos_w`, `in.normal_w`, `view.view`, `view.eye`, `in.world`): a table swap in `render/shaderGraph/wgsl.ts` (task D6). While Babylon draws (stages (a) to (c)) the old table stays selected. |
| Graph nodes' engine helpers | the `myco*` helper functions of `wgslHelpers.ts` (random, value, simple and gradient noise, Voronoi, HSV, rotate, main light, tangent frame, 3D noise, parallax occlusion: 11 groups) | **Kept**: engine WGSL, moved once into the shader pack as library modules the composer includes by name. |
| **Custom Function** node, WGSL text (`wgsl`, or an `asset:` `.wgsl` file) | documented: its input names, its output names (`var` already declared), `uniforms.<Property>`, the shared uniforms above, the helper library, `textureSample` on its texture inputs. **Undocumented but reachable**, because the text is free: `scene.view`, `scene.vEyePosition`, `fragmentInputs.<name>`, `finalWorld`, `vertexOutputs.<name>` | Documented names: **kept** (as rows above). Reachable Babylon names: **rewritten at load** by the compatibility prelude for the five known (`scene.view`, `scene.vEyePosition`, `fragmentInputs.vPositionW`, `fragmentInputs.vNormalW`, `finalWorld`), each reported as a warning in the editor; any other Babylon name is a **load error** that names it and the file and line, so a project is never silently wrong. Task D22 counts these names across the samples and the editor's example graphs and fixes the list. |
| Custom Function GLSL `body` | – | Not compiled today (ADR 0081). Kept in the file; untouched. |
| GLSL half of a shader asset (`glsl`) | WebGL2's GLSL names | Used only by Babylon's WebGL2 path, which stays until the floor record (item 9). Untouched. |
| **Material** assets and the script `Material` API | shader by path; property names for `setValue`; `MaterialShader` names (the 9 built-ins) | **Kept**: property name → offset through `shader_layout` (cached per shader in TS); the 9 names map to shader ids (§3.4). |
| Keywords (`shaderKeywords.ts`, `KW_*`, per-material values and `variants: "all"`) | keyword names and values | **Kept**: bits of the feature mask through `features.json`. |
| The editor's shader tooling (graph editor preview, shader-asset problems list, thumbnails) | the same compilers | **Kept**, with one change: errors carry the composer's line map, so a message names the asset or graph node, not generated text. |

Test: every shader asset, graph and custom function in `samples/` and in the editor's fixtures is compiled through the old path and the new one; the generated parameter layouts must match, and the capture of each (one per material kind, §10.2) must be within the image gate.

## 7. Crate and build layout

### 7.1 Workspace `native/render/` (its own Cargo workspace; shares no code with `native/nav/`, which is frozen)
| Crate | Role | Size (est.) |
|---|---|---:|
| `myco-wire` (`native/common/wire`, existing) | gains `wire_columns!`, two `Scalar` variants and the `gen` module (§4.1) | +0.6k |
| `myco-simd` (`native/common/simd`, new) | the 4-wide `f32` vector: wasm simd128, SSE2, NEON, scalar (R16, §7.2); `vis-raster` and the core depend on it | 0.3k (moved from `vis-raster/src/f4.rs`, 266 lines) |
| `render-abi` | the tables and records, declared with `myco-wire`; `render-abi-gen` | 1.0k lines |
| `render-core` | scene, extraction, frame graph, composer, pipeline manager; `no_std + alloc` where practical | 25k to 35k |
| `render-plan` | `plan_views` and the query crate; **no GPU dependency**, so the page-side module of the worker build links it | 2k |
| `render-shader` | the module composer and preprocessor | 1.5k (est. 600 to 1,000 lines in SH §7) |
| `render-device` | the device interface (ADR 0540): buffers, textures, samplers, pipelines (asynchronous, polled), passes, encoders, readback by poll, timestamps; no `Promise` in it | 1.5k |
| `render-wgpu` | wgpu backend (web: `webgpu` feature; native: DX12/Vulkan/Metal) | 4k |
| `render-webgpu-raw` | raw `web-sys` backend, the fallback for ADR item 7 | 3k, built only if needed |
| `render-null` | headless device that records draws and passes into a `DrawLog` | 2k |
| `render-assets` | mip generation, prefilter, HDR/EXR and equirect→cube (uses the same device) | 5k |
| `render-wasm` | wasm-bindgen glue and the exports of §5 | 1.5k |
| `render-capi` | native C ABI and `HostVTable` | 1k |
| `render-bench` | benches and the proof stage's measurement binary | 1k |

Dependencies point one way: `render-wasm`/`render-capi` → `render-core` → `render-device`; backends implement `render-device`; `render-core`
never names wgpu; `render-plan` depends on `render-abi` only. `vis-cull` and `vis-raster` (`native/visibility/crates`, the renderer's own culling, R13) are path dependencies of
`render-core`, so one module and one memory (ADR 0827 item 3). The animation crate is **not** linked: skinning palettes are copied once a frame from `anim-wasm`'s memory (task B8), and it is linked only if the copy measures over 0.1 ms at p50 (R13; linking would make
the animation system's module the core's, a cross-domain dependency the architecture skill allows only for a measured need). `native/visibility` keeps building its own wasm until its callers move (stage b), then that module is retired.

### 7.2 Toolchain, SIMD and the layout rule
`rust-toolchain.toml` pins one stable channel and the `wasm32-unknown-unknown` target (as `native/visibility` pins 1.97.0; the spikes
built with 1.99.1 stable); `wasm-bindgen = "=0.2.130"` with a version check against `wasm-bindgen-cli` (the R pin); `wasm-opt -O3` (best speed and
smallest brotli, B §1); `native/rustflags.mjs` for flags; no fused multiply-add anywhere so the scalar reference and SIMD stay bit-identical
(the visibility rule, ADR 0543).

**`simd128` is always on (R16, owner),** as it is for `native/visibility` (ADR 0543): the build sets `-C target-feature=+simd128` for the wasm target in `native/render/.cargo/config.toml`, and there is no non-SIMD wasm build of the release core. The loops
of §3.3 (`cull`, `bounds`, `lod`, light culling, matrix packing) are written against **`myco-simd`**, the shared 4-wide vector: today `vis-raster`'s `f4.rs` (wasm simd128 intrinsics, SSE on x86_64, a scalar array elsewhere, 266 lines). Task P2b moves it to
`native/common/simd` and makes `vis-raster` use it (its tests stay the guard that results are identical); NEON on aarch64 is added before the first native ARM build (task C14, 1 day). The same source therefore maps to SSE on a desktop host and NEON on a phone.
A `scalar` cargo feature of `myco-simd` selects the array backend, for the oracle tests and for the proof's measurements: **every measurement of moved code in the proof is reported scalar and with SIMD** (§11.2), so the spike's "2 to 4 times" for SIMD
becomes a number for this code. What SIMD buys: loops over bounds, matrices and light lists. What it does not buy: hash lookups, pointer chasing and per-object update checks, which this design removes by layout (§3.3), not by vector width.

### 7.3 The wgpu fork
`[patch.crates-io]` points `wgpu` and `wgpu-types` at a repository the owner controls, branch `myco/v<N>-async-pipelines`, pinned by
`rev = "<sha>"`, `Cargo.lock` committed. **The pin (owner, 2026-12-23):** `https://github.com/doughtnerd/wgpu.git`, branch `myco/v31-async-pipelines`,
`rev = "572386141d498821ceefde9d134a6e3cc5ba49a7"` (v31.0.1 plus the backport of gfx-rs/wgpu#10438, the build every spike number was measured on); proof task P1 writes it into `native/render/Cargo.toml`. B's patched build is wgpu 31.0.1 plus gfx-rs/wgpu#10438 (re-based as #11548). The README beside
it states the base tag, the patch list and the rebase date; `npm run build:render` fails if `cargo metadata` shows a different revision.
Rebase per wgpu major (3 to 5 months, R) is 2 to 4 days (est.) and sits in the reserve (§11.7). Decision gate at the end of stage (c) (ADR item 7): if #11548 is not
merged, task C4's second half switches the web build to `render-webgpu-raw` (about 24 KB brotli, B §1), 4 person-weeks (est.), wgpu kept for native.
The host makes the one `GPUDevice` and gives it to Babylon and to the core (R14). **Babylon cannot be handed a device as it is:** `WebGPUEngine.initAsync` calls `navigator.gpu.requestAdapter(this._options)` and then
`adapter.requestDevice(descriptor)` itself (`webgpuEngine.pure.js:416,454`) and does so again when it re-initialises after a loss (`:491`); no option takes a device. So the existing Babylon patch (`@babylonjs+core+9.32.0.patch`) gains an **external-device provider**: an
`options.deviceProvider` that `initAsync` awaits instead of the two calls (first run and re-initialisation alike), returning the host's current adapter and device; after a loss it waits for the host's replacement device. It is a few lines (est. 20) in a file the project already patches.
wgpu receives its device through the shim the boot spike used (`requestAdapter`/`requestDevice` returning the host's objects), because wgpu has no adopt constructor (survey §2). Proof task P7a is 2 days: the patch line and "the core draws into a Babylon texture".
At stage (c) the shim for wgpu becomes a constructor argument if the fork allows it.

### 7.4 Build, outputs, size, CI
`npm run build:render` → `node native/render/build.mjs` (modelled on `native/visibility/build.mjs`): checks cargo, target, `wasm-bindgen-cli`
version; builds `render-wasm` with simd128; runs `wasm-bindgen`; runs `wasm-opt`; writes
`src/engine/render/core/wasm/myco_render.wasm`, glue, `hash.json` (source hash of `native/render/**` and `Cargo.lock`), and regenerates
`abi.generated.ts`. Also `npm run test:render` (`cargo test` for the host and for `render-null`) and `npm run check:render-hash`.
**When committed:** at stage gates (end of P, (b), (c), each (d) package group, (e)), not on every commit. Between gates `npm run dev` loads the
local `target/` build when it is newer than the committed file. `check:render-hash` warns between gates and fails at a gate. Binary churn is one file per gate.
**Size gates** (tripwires, CLAUDE.md): set at each gate as first build plus 20 %, recorded in the build log; never cut a feature to stay under one. A
one-pipeline wgpu web renderer is 146,975 B raw / 45,300 B brotli, 152,502 B for the shared crate, +6,622 B brotli for async pipelines (R, B). The engine's core is larger;
est. 0.8 to 1.6 MB raw at the end of (d) (est., no naga on the web). The shader pack is separate (est. under 1.5 MB raw: 18,343 engine lines + 10,008 ported Babylon lines, SH).
**CI needs:** Rust toolchain and target; `wasm-bindgen-cli 0.2.130`; binaryen; `naga` (CI) and Edge (Tint) for composed-shader validation; a native wgpu
adapter for `render-wgpu` tests: DX12 WARP and GL ran B's async tests (B), so CI can use WARP; a GPU runner for hardware goldens is optional. Cargo caching.

### 7.5 Debug labels and errors (R24)
Every buffer, texture, pipeline, bind group and pass gets a label `<pass>/<feature>/<asset-or-view>` set by the core (three parts name more in PIX and RenderDoc than two); the pipeline list (`gpuPipelineList.ts` successor) and shader caches
stay available; the panic hook writes the message to the console and to the 4 KiB panic buffer; the developer flag that removes the 65.5 µs timestamp
rounding is documented in the editor's Stats help (B §5).

## 8. Source layout in `src/engine/render/`

| Stage | Added | Moves | Deleted |
|---|---|---|---|
| P | `native/render/` (crates `render-abi`, `render-core`, `render-plan`, `render-wasm`, `render-wgpu`), `native/common/simd` (`myco-simd`), `wire_columns!` in `native/common/wire`, `render/core/` (`abi.generated.ts`, `CoreMemory.ts`, `CoreHost.ts`, `MeshWriter.ts`) behind a flag | `vis-raster`'s `f4.rs` to `myco-simd`; the Babylon patch gains the device provider | none |
| (a) | `render/feature/` (ids, view, host, slots), `babylon/featureHost.ts` (the adapter), a guard test: no `@babylonjs` or `render/babylon` import under `src/plugins/**` | hook types in `feature.ts` become re-exports | none |
| (b) | `render/core/` writers: `DrawableWriter`, `LightWriter`, `ViewRequests`, `Queries`, `Results`, `Diagnostics` | `visibility/casterCulling.ts` (263), the mesh and batch bookkeeping of `meshes.ts` (1,635) and `meshBatches.ts` (1,255), `virtualShadowCasters.ts`, `clusteredLightCulling.ts`, light and fog values go to Rust | `casterCulling.ts` once `vis-cull` is linked; the TS reference copies stay until the oracle is frozen (§10.1) |
| (c) | `render/core/gpu/` (device creation, texture wrap, re-wrap on resize), `render-null` and `diagnostics().draws` | `createEngine.ts` takes an external device | none (Babylon draws everything but the moved passes) |
| (c), *revised 2026-12, ADR 0831* | `render/babylon/coreDepthGroup.ts` (the depth group's feed; replaces `coreCascades.ts`'s seams), `render/core/ImportSlots.ts`; in `native/render/`: `passes/local.rs` (local maps), `passes/cache.rs` (cache copies), `passes/geometry.rs`, `shaders/geometry.wgsl`, `render-shader` (composer v0) | `shadowPasses.ts` tasks split into before and after halves; `geometryPasses.ts`'s task skips held batches and its clear on a core frame; the distance field and GI world tasks after the group | `coreCascades.ts`'s two-seam path (C17) |
| (d) | per content kind: writers (`render/core/content/*`) and WGSL under `render/shaders/` | each kind's Babylon drawer is rewritten | `drawStamps.ts`, `replayedDraws.ts`, `drawBundles.ts`, `steadyDraws.ts`, `steadyMaterials.ts` (1,762 lines with the draw-keeping glue, SH), `pbrInjection.ts` (511), `mycoMaterialPlugin.ts` (93), `materialLibrary.ts` Babylon parts, `frameGraph.ts` (955), `framePasses.ts` and per kind |
| (w), *new 2026-12, ADR 0831* | `render/core/worker/` (the worker's entry, the page side's packet loop, host-texture transfer, the pacing policy), `render-wasm/src/worker.rs` filled (22 lines today), the page-side module's build target | the player's loader chooses the worker build for an exported game where WebGPU on an `OffscreenCanvas` is verified | none |
| (e) | `render/core/ui/`, `render/core/editor/`, `render/core/previews/` | UI, editor, previews | `render/babylon/` (75,963 lines without tests, SURF), the 1,426-line patch, `babylonImports.test.ts` |

**The proof's files, as its build plan places them** ([plan](../../plans/2026-12-render-core-proof.md) §7 and §10). The plan adds seam files this table did not name, and corrects two placements:

- Under `render/core/` (no Babylon import): `CoreHost.ts`, `CoreMemory.ts`, `MeshWriter.ts`, `feeds.ts` (the interfaces the adapter implements), `flags.ts` (the developer switch's live state), `abi.ts`, `abi.generated.ts`, `casterGeometry.ts`, and `wasm/` (committed from the proof's first wave, not only at its end).
- Under `render/babylon/`, because they import Babylon and the guard test allows that nowhere else: `coreBatchFeed.ts`, `coreCasterFeed.ts`, `coreCascades.ts`, `sharedDevice.ts`. The external-device provider is used only for a World's surface created with the `cascades` switch on; previews, thumbnails and the WebGL2 fallback keep Babylon's own device.
- In `native/render/`: `render-core/src/frame.rs` (calls each module's `reserve` and `run` in a fixed order), modules `scene/`, `cull/`, `batch/`, `casters/`, `passes/`; `render-wasm/src/{device,seam,worker}.rs`; `render-device` and `render-null` exist from the proof (this table named them at stage (c)).
- Outside the engine: `tools/render-core-proof/` (the report and the comparison tools), `samples/nightcity/scripts/bench/{CoreStation,SeamStation}.ts`, `spikes/render-core/worker/`, `src-tauri/tauri.proof.conf.json`, and `docs/design/0827-render-core/proof-layouts.md` (the field tables §3.3 leaves open).
- **The files of stages (a) and (b), as their build plan places them** ([plan](../../plans/2026-12-render-core-stages.md) §7, §8 and §10). Under `render/core/`: `Handles.ts` (the handle pools, moved out of `CoreHost.ts`), `Results.ts` (the results reader, likewise), `ViewRequests.ts`, `ImportSlots.ts`, `DrawableWriter.ts`, `Transforms.ts`, `Palettes.ts`, `Queries.ts`. The Babylon-side writers stay where the proof put them (`render/babylon/coreMeshRows.ts`, `coreViewRows.ts`) until Babylon leaves. In `native/render/`: `render-core/src/{lod,occlusion,lights,skin,gpu,pipeline}/`; `render-plan/src/views.rs` and `query.rs`; `render-wasm/src/exports/` with a file an export group. Outside the engine: `tests/e2e/render-core-lists.spec.ts` (the smoke spec, the exported player included).
- A developer switch on `Graphics` (experimental, off by default, removed in stage (e)) carries the proof's three switches so the bench can pair sides in one page. It is a public API addition and needs its own record (0829); ruling R23's "no new public field before stage (c)" is amended by that record if the owner accepts it.

## 9. Editor integration

- **Picking.** Today `pick` tests triangles against CPU copies Babylon holds (`editorViewport.ts:393-395`). After: `query_ray` over the core's CPU
  geometry (§3.3), returning drawable ids and entity ids; `GameObject[]` is resolved in TS from `owner`. Per-pixel GPU picking (cluster ids) comes
  back as `Readback` records one to three frames late. `pickUI`, `pickUICanvases`, `uiElementBox` stay in the UI core (no Babylon).
- **Bounds and screen math.** `drawnBounds` and `screenBounds` read the `worldBounds` column through `query_bounds`; `rayAt`, `worldToCanvas`, `pointOnPlane`
  stay TS (matrix maths from `ViewInfo`).
- **Gizmos, grid, guides, icons, outlines.** TS writes an overlay vertex list (`EditorOverlay` provider) into the overlay table; the core draws it in an
  overlay pass with depth modes. Selection outline: an entity-id buffer in the colour pass, edge detection in a post pass. This replaces `UtilityLayerRenderer`.
- **Debug views and unavailability messages** (`clusterViewsUnavailable()` etc.): answered from the core's pass table (a pass that is disabled says why).
- **Scene view, previews, thumbnails (R9).** One core, one device and one asset store per page; each surface is a `SurfaceId` viewing a `SceneId` (handles of §3.2), with its own column region in the same memory.
  Thumbnails create a small scene and dispose it. **Babylon's second preview `Engine` (SURF §5, `previews/` 2,012 lines) goes in stage (e).** `[E18]`: one device shared by several scenes.
- **Stats.** The editor reads `Graphics.frameStats` and lists the 10 largest passes (ADR 0825); unchanged.
- **Bake** (`bakeReflectionProbe`) returns bytes through a `Readback` record and a promise.

## 10. Test plan

### 10.1 Rust unit tests with TypeScript as oracle
While the TS implementation exists (until its stage deletes it), a Node script (`npm run gen:render-vectors`) runs the current TypeScript for
culling, level selection, batching, light culling and packing over seeded scenes and writes binary vectors to `native/render/testdata/`. `cargo test` reads
them. This is ADR 0739's method (one test, 2,000 boxes) widened. Vitest also loads the built wasm and compares it with the TS path on the same inputs. The
tests call the same exports a caller uses; there are no test-only exports. After the TS reference is deleted the vectors are frozen as goldens.
Property tests cover the layout: random field writes through the generated TS views read back equal in Rust, for every table.

### 10.2 Image comparison
Babylon against itself differs in up to 13 % of pixels by more than 8 of 255 across five captures of one build (baseline in R). A per-pixel gate cannot work. So:
(i) pass-level structure is compared exactly where deterministic: depth, entity-id, normal and shadow-atlas contents (tolerance 1e-5, one level for 8-bit) on a fixed seed
(`FrameSettings.captureSeed` fixes TAA jitter, time and noise; it is a real feature used by thumbnails, not a hook); (ii) the final image is compared
statistically: mean absolute error and the share of pixels over 8 levels must not exceed Babylon-against-Babylon measured on the same capture set (task C10 measures it first);
(iii) one capture per material type and tier: 9 built-in shaders plus the 12 graph targets (`shaderGraph.ts:40`, SH §5; `lit`, `unlit`, `physical`, `hair`, `skin`, `eye`, `subsurface` overlap, 14 distinct kinds), at 4 default tiers, about 56 captures (est.).
Goldens: native `render-wgpu` on DX12 WARP in CI (software), per-backend goldens, and web captures in Edge on the reference machine at the gates.

*(Revised 2026-12, ADR 0831.)* **(ii) is the picture rule as decided** (ADR 0831 item 6, built in
`tools/render-core-proof/picture.mjs`): a view passes when the change's median over the loads is no higher than the
largest value the unchanged path shows against itself over those loads, in mean difference and in the share of pixels
over 8 levels; ADR 0827's bound (13 % of pixels) is unchanged. Every stage gate below uses it. **(iv) Depth equality
across renderers, new.** From step c2 until step d4 a batch can be drawn by the core in the geometry pass and by
Babylon in the colour pass, which tests against that depth (ADR 0743; the engine relies on
`Material.ForceVertexOutputInvariant`, `geometryPasses.ts:9` and `:36`, so that two shaders give a vertex the same depth).
The test (task C29, extended per content kind in d2): on a seeded scene and on Night City's four views, the core's
geometry-pass depth against Babylon's own geometry pass's for every held batch in the same frame, read back with the
harness's WebGPU readback (`tools/render-core-proof/depthCompare.mjs` compares within one step today; this test
compares exactly and records the sign of every difference), and ADR 0743's own check: the colour pass over a magenta
clear shows no pixel of the clear colour where the TypeScript arm shows a surface. *(Revised 2026-12, ADR 0831; second
pass, R60.)* Babylon's colour pass tests less-or-equal (its default; no engine material changes it), so what the
picture needs is one-sided: the core's depth **never nearer** than Babylon's. The acceptance is a ladder, each rung
tried only if the one before fails, on the same inputs (Babylon's `Float32Array` matrices of this frame, the jitter in
the projection, the render origin applied on the CPU), the same clip-position expression in Babylon's operation order,
and `@invariant` on the core's position output:
1. **bit-equal** for every held batch (the target, tested first);
2. else **never nearer**, shown over the whole test set (every difference has the core's depth farther);
3. else **a constant depth bias** away from the camera on the core's geometry pipelines (WebGPU `depthBias`, a few steps
   of the depth format, its sign following the depth convention in use), with a capture that shows no visible gain in
   overdraw artefacts against the TypeScript arm under the picture rule; the bias is then part of the geometry
   pipelines' key;
4. else **the vertex path that fails stays Babylon's**: that object kind is a leftover in the geometry pass, as a
   material the core cannot compose is, and c2's held share falls by it (C28 measures the share);
5. **c2 stops**, and the geometry pass waits for the colour pass (owner decision M3 (b)), **only if the plain static thin
   batches fail with the bias.**
Whether `@invariant` survives Tint and Direct3D 12's compiler is not known; C29 is the measurement.

### 10.3 What replaces the 177 NullEngine tests
177 tests construct a `NullEngine`, 157 `new Scene(` (SURF §7); most check which draws, materials and counters a surface made. After:
`render-null` records every pass and draw into a `DrawLog`; `RenderSurface.diagnostics()` already reports `drawn[]`, about 40 counters and
the camera list (SURF §3), and gains `draws` (pass, pipeline key, batch, instance count) from the log. The editor's variant report (ADR 0080) and
play mode's Stats use the same record, so it is a feature, not a hook. A test builds an `Engine` headless as today
(`src/myco`), drives it through the public API, runs `sync` and `render`, and reads `diagnostics()`. Tests of one module's rules go to that module's Rust crate. Tests that
need Babylon objects (`pbrMaterial.ts` flags, `scene.meshes`) are rewritten against the writers' columns through the `RenderHost` services or deleted with the module.
Count to rewrite: 177 + 157 overlap; est. 200 distinct files (SURF §7 says 143 outside `render/babylon`, 66 inside).

### 10.4 Gates (R19; the owner fixes numbers; `[E10]`)
Measured on LudumVitae at 1080p with the frame limit off or on 60 Hz+, both samples, all tiers, interleaved (ADR 0545): renderer CPU p50 per tier, whole-thread
busy time (`requestAnimationFrame` callback time), frame p50/p99, GPU p50, pipelines gap ≤ 250 ms at a 400 to 700 shader tier change, shader-edit-to-picture,
cold load. The 50 Hz display caps `frameMs` at 20 ms (R), so frame-rate targets are judged from CPU and GPU times. **The renderer CPU budget is per sample and tier, not one number:** ADR 0824's page-thread budget less the measured rest of the thread, or `architecture.md`'s model, whichever is lower;
no budget is set that the model itself misses. The budgets and the per-stage expected renderer CPU are in `architecture.md` (§5.1 and the stage cost table, R18).

*(Revised 2026-12, ADR 0831.)* The gates of each stage are CR-A21 to CR-A25 and the acceptance columns of §11.3 to
§11.6. What the groups add to the method, all on the built player in Edge on LudumVitae, quiet, the change toggled in
one page (the proof's method), SIMD build:
- **No row slower** (CR-A21; *revised 2026-12, ADR 0831; second pass, R64:* in `architecture.md` §11's words, which
  every gate row of §11.3 to §11.6.1 uses). On every sample and tier, against the step before: (1) renderer CPU p50 no
  higher; (2) GPU p50 no higher than +0.1 ms (the timer's spread) on a row where GPU p50 is within 1 ms of the page
  thread's busy time a frame (the harness's whole-thread measure, task P6) or above it, because there a GPU rise costs
  frame rate; (3) on a row with dynamic resolution on (ADR 0780), the median drawn scale no lower, because there a GPU
  rise shows as a smaller picture, not a slower frame, and the owner's rule is that performance work never lowers
  quality. A step that fails any of the three on a row ships switched off on that row. The 1 ms margin is an estimate,
  set from the first readings so a row near the bound counts as bound. Which rows are GPU-bound is read in each gate
  run, not assumed (check 1's High reading had GPU p50 14.0 ms, below that row's renderer CPU). This replaces my first
  pass's comparison of GPU p50 with renderer CPU p50 (CR-E10): a frame is bound by the slower of the whole page thread
  and the GPU, not by the renderer's share of the thread.
- **Hand-overs per frame** (second pass, R63): read from `Diagnostics.seams_last_frame` (revision 7: hand-over pairs),
  every frame of the run: at most one pair in a game frame, so at most one hand-over each way, whether that is one group
  call (stage (c)) or two calls around one Babylon slot (from d1).
- **The seam's CPU cost** (CR-E4; second pass, R63): the host times its own `execute_group` call around the wasm boundary
  (as it already does for `coreSeamMs`, `coreCascades.ts`), which gives the core's encode and submit with no clock in
  the core and no ABI word; the gate is `coreSeamMs` less that call's time, p50 no higher than 0.53 ms (the proof's
  per-frame figure, `check2-low-seamstat-2026-12-24.json`). The call is the moved work and is charged in
  `architecture.md` §11.1's table. Gating `coreSeamMs` whole at 0.53 (as CR-A23 words it) would fail by construction
  once the group draws more than the cascades.
- **Draws by pass** (CR-A13): counted by the harness from Babylon's per-pass draw counter, not a public stat; from
  step c2 on, every gate report lists them.

### 10.5 Browser specs (coordinator runs them once)
Core boots and prints nothing wrong; ABI mismatch message; a scene view picks and moves a selection; a thumbnail of each material kind; a tier change at 400+ shaders
shows no gap over 250 ms; GPU process crash (`chrome://gpucrash` in a second page) recovers or reports (unverified that Playwright can do this); no WebGPU shows the floor message.
Specs use the public `myco` API, the editor UI, saved files and captures only.

*(Revised 2026-12, ADR 0831.)* Added at the milestone ends that need them: an exported game in the worker build boots,
presents, resizes and takes pointer input (stage (w), Chromium; Tauri is measured by the harness, not by Playwright);
with `Graphics.renderCore` on, a game frame's captures match the switch-off captures under the picture rule at each
step's milestone end (c1, c2, d1 to d4).

### 10.6 Hybrid-frame tests (revised 2026-12, ADR 0831)
Through the interfaces callers use: `cargo test` over `render-null` for the core's side, the feeds' Vitest over
`CoreHost` with the real wasm module, and the harness on LudumVitae for what needs a real device.
- **The group call** (revised 2026-12, ADR 0831; second pass, R62). `render-null` records the order of a group's passes
  against its pass rows; `leave` bits leave exactly those rows undrawn and uncleared, and a bit on one row of a cached
  chain leaves the whole chain; the encode-time case: a chain whose pipeline, mesh or texture is not there at the call
  (a material registered after its pipelines were requested, a real condition) is not encoded, the call returns
  `STATUS_PARTIAL` and `done` names the rows of the chains encoded, a cached chain always whole or not at all;
  `NOT_READY` draws nothing (as R49). No test expects a GPU-side failure to clear a `done` bit: it cannot.
- **On a real device** (the proof's open item, `proof.md` §6; task C22): on LudumVitae, an encode-time `PARTIAL` and
  `NOT_READY`, and a per-layer and per-face `leave`, keep the picture under the rule as decided. They are provoked by
  real conditions, not a test-only member (CLAUDE.md): a material brought in mid-run whose pipelines are not made yet
  (`NOT_READY`, then `PARTIAL` when only some chains lack one), and the late cascade decision that leaves a layer to
  Babylon on its own in about a quarter of frames with `extraction` on (`proof.md` §3), counted through
  `group_passes_left_last_frame`. *(Second pass, R62:)* **the GPU-side case is a lost device** provoked through the
  browser's own `GPUDevice.destroy()` (the harness page keeps the device it sees through WebGPU's own entry points;
  nothing in the engine exposes it): both renderers take the loss path, the host's `groupFailures` counts it, every
  cache redraws, and the picture returns under the rule.
- **The cache order** (CR-A1, rule 3 of `architecture.md` §3.2): seeded frames that redraw a cached layer with Babylon
  still leftovers, with none, and with a restore, compared layer by layer with the TypeScript arm's maps
  (`depthCompare.mjs`).
- **Leftovers** (CR-A3): every Babylon leftover kind (skinned, crowds, clusters, static blocks, per-object, blended
  casters, held-and-unheld batches of R59) drawn once, by one side; counted instance for instance as the proof did.
- **Depth equality across renderers** (§10.2 (iv)), each rung of its ladder a case of its own. *(Second pass, R60,
  R68:)* **the depth bias case**: with the bias on the core's geometry pipelines, the colour pass over a magenta clear
  shows no clear-colour pixel on every held batch, the core's depth is never nearer than Babylon's over the test set,
  and a capture of the lit frame shows no visible gain in overdraw artefacts against the TypeScript arm.
- **One visibility answer** (CR-E1; *revised 2026-12, ADR 0831; second pass, R61:* the test asserts the source, not
  agreement). On every frame where the core draws the geometry pass for a row, Babylon's colour pass draws from the
  core's lists through the adapter. The adapter's Vitest seeds a frame where TypeScript's answer and the core's differ
  (a crossfade at a different phase on the real-time clock, `proof.md` §2) and checks, through Babylon's own mesh API,
  that the colour pass's thin-instance buffers hold the core's instances, levels and fade values; with the geometry
  pass off on that row, the row's B19 default holds. Agreement on seeded frames was my first pass's test and is not
  enough: two answers can differ for a frame, and a difference between the pass that lays depth and the pass that
  shades is a hole.
- **A mirrored batch** (c2; second pass, R68): the adapter already draws a mirrored thin instance with the other front
  face (`fda2cab40`, 2026-12-24; `proof-data/mirrored-thin-instance-*.png`), so no task fixes it; c2's test is a
  capture of a mirrored batch drawn through both renderers (the core's geometry pass, Babylon's colour pass) showing no
  hole and no clear-colour pixel.
- **A redraw frame between d1 and d2** (second pass, R67, R68): from d1 the core starts the frame, so a cached layer or
  face that must be redrawn while Babylon still holds still casters in it is Babylon's whole on that frame, through
  Babylon's own cache path (`cascadeCache.ts`, `cascadeCopy.ts`) into the texture the core restores from. D23's test:
  seeded frames that redraw such a layer, one that redraws none, and the frame after each, compared layer by layer with
  the TypeScript arm's maps (`depthCompare.mjs`), the left layer counted in `group_passes_left_last_frame`.
- **Diagnostics** (second pass, R63): `seams_last_frame` (hand-over pairs) is 1 in every game frame with the group on
  and 0 with it off, in stage (c) (one call) and from d1 (two calls around one slot).

### 10.7 The worker and the pacing gate (revised 2026-12, ADR 0831)
- **Packets** (stage (b), B17): a `cargo test` round trip (pack on one store, apply on another, the stores equal) for
  every table and for a merged packet (two frames' packets merged, masks OR-ed, later values win), and for a
  `FULL_RESYNC`; a refused packet counted in `packets_dropped`.
- **The device is not shared across threads** (B22): a page on Edge 159 and WebView2 tries to post a `GPUDevice` and a
  `GPUTexture` to a worker and records the error; the result is written to the build log before stage (c) starts.
- **The early pacing check** (W4′; *second pass, R66:* a test in its own right, so the pacing gate is met twice): from
  c2, on a core-only test frame in an exported build presenting from the worker, under the proof's synthetic GPU load
  of 1.5 refresh periods, under Tauri and in Edge: at most 1 % of the time in frames longer than twice the median
  interval and p99 within 5 % of the median. It is re-run inside every d step's gate on the test-frame job (W10), so the
  machinery does not rot while (d) changes the core's frame; the second meeting is on the game at (w) (below).
- **Stage (w)'s gate** (CR-A25), on the exported game (`npm run export`, the built player), under Tauri and in Edge, on
  LudumVitae: at most one frame of added latency (the proof's stamp method, `spikes/render-core/worker/`); a T2 packet
  of 10,000 changed rows at most 0.3 ms p50; `crossOriginIsolated` where T1 is used; **the pacing gate** (ADR 0831 item
  5): under a GPU load longer than the refresh period, at most 1 % of the time in frames longer than twice the median
  interval and p99 within 5 % of the median, under the proof's synthetic load of 1.5 refresh periods and on Night City
  at a tier whose GPU time exceeds the display's refresh period; page thread at most 10 ms on 60 fps tiers and 12 ms on
  Ultra; renderer CPU budgets of `architecture.md` §5.1 still met. Tearing and the look of paced frames are the
  owner's to judge there.
- **Worker failures**: a worker killed mid-frame restarts and resyncs (`FULL_RESYNC`); a lost device in the worker
  recovers behind the loading screen; a pipeline not ready in the worker skips its draws and counts them (there is no
  Babylon to fall back to in a worker frame).

## 11. Task table

*(2026-12-25, ADR 0834: the stages after (b) — §11.5, §11.6.1 and their totals — are revised by [core-frame.md](core-frame.md), which holds the task table now in force for them.)*

Levels: J junior, M mid, S senior. "pw" = 5 person-days. Tasks are 2 to 5 days. Estimates are mine; the basis is "solo with agents", as ADR 0545's. **What each stage removes of Babylon's cost, what remains, and the expected renderer CPU
at each gate are in `architecture.md`'s stage cost table (R18, §7); this file does not repeat that arithmetic.** In short, as that table has it: the proof and (b) remove per-object-per-frame work only; (c) removes per-draw and per-pass work for the passes it moves;
(d) removes the rest of Babylon's per-object, per-pass and per-draw work; what remains is the WebGPU call per draw, the TypeScript writers, plugin features and UI.

**Calibration (revised 2026-12, ADR 0831).** The proof is the first stage built against this table, so its actuals
calibrate the rest. Every task from (a) on carries a **class**, and its days are estimated the same way the proof's
47 days were (raw); the totals of §11.7 give both the raw figure and the calibrated one. The factors, and what each rests
on:

| Class | What it is | Factor | Basis |
|---|---|---:|---|
| **R** | core-side or TypeScript-side work proven against an oracle, a layout test or an image test, which does not meet Babylon's frame at a seam | **1.3** *(second pass, R65; was 1.2)* | my per-chain estimates of the proof's R-type work (§11.2): the foundations 12 against 10, P3 9 against 4, P4a to P4c 12 against 11, P8 6 against 5: 39 against 30, **1.3** (est.). The build log's passage is headed "Human-day equivalents (estimates)", and its "about 12 against 10" includes P7a, the Babylon patch, which is I-type work, so my first pass was wrong to call 1.2 measured |
| **I** | work that meets Babylon's frame: a feed, a seam or group, a pass drawn beside Babylon's leftovers, a slot boundary, a cut-over | **2.5** (band 2.0 to 3.75, R69) *(second pass, R65; was 2.0, band 1.5 to 3)* | P5 (4 days planned) needed P5b to P5h after it, and P7b (5 days) needed P7b part 2 and P7d to P7h; I judge those chains at about 15 and 17 human-days (est.), readings of 3.75 and 3.4, together 32 against 9, **3.6**. The central 2.5 assumes the next seam work learns from what P5 and P7b found, which is reasonable and unshown. The band's upper end (3.5) holds P7b's reading (3.4) but not P5's (3.75) nor the pooled 3.6; I note that in `contracts-revision-engineer.md`, "Second pass", and apply R65's band as ruled |
| **M** | measurement, harness and gate runs | **1.75** *(second pass, R65; was 1.5)* | P6 7 against 4, P7c 4 against 2, the report 3 against 2: 14 against 8, **1.75** (est.); check 1 took six readings of record (`proof.md` §2) |

Over the proof as a whole I estimate about **89** human-days against 47 planned (**about 1.9**; est., from the log's
task list: 14 planned tasks, about 20 more that the build found it needed). *(Second pass, R65:)* my first pass said 87;
the parts of §11.2 add to 89 (12 + 9 + 12 + 15 + 7 + 17 + 4 + 6 + 3 + 4). **No factor here is measured**: every one is
my estimate from the log's task list, and the raw days stay in every table so that a reader can apply other factors.
The log dates the proof's build to 2026-12-23 and 2026-12-24 with agents doing the work, so person-weeks here measure
work, not calendar; no calendar factor for agents is derived. *(Second pass, R65: class changes.)* B8 (palette copy) and
B10 (queries) never meet Babylon's frame and are R; B20 (import slots at the seam), C9 (a split pass's timer around
the flush) and C30 (the colour pass fed from the core's lists, R61) meet it and are I.

### 11.1 Parity list (feeds tasks B2 to B4; from the headers of `meshes.ts` and ADR 0738; **8 days**, R21)
Sync only what changed (`Synced`); pooled drawables kept 4 frames (`POOL_FRAMES`); crossfade batches and the fade buffers; the three drawing modes (`auto` Babylon `InstancedMesh`, `thin`, `off`) and the editor's per-object policy (these keep Babylon objects until (d), R17); scene-view tints;
lightmapped batches and the lightmap debug views; casting as part of the batch key (ADR 0544); per-pass compaction through `expand` and the per-pass thin sources; per-view levels and `Chosen`; motion-vector previous matrices (ADR 0737).
`meshes.ts` (1,635 lines) and `meshBatches.ts` (1,255) carry all of it; 8 days is the architect's count, which I take (the first draft's 5 was low).

### 11.2 Proof stage (R15; ADR 0827: three checks; each stays in the build): **47 days = 9.4 pw**, two tracks

Every measurement of moved code in this stage is reported **scalar and with SIMD** (`myco-simd`'s `scalar` feature, §7.2). The pass the core draws is the **main light's shadow cascades, in place of Babylon's cascade task** (the VSM raster moves to (c): the engine
already draws it through the raw device, so it proves the seam but shows no per-pass saving).

| ID | Task | Files | Depends | Lvl | Days | Acceptance |
|---|---|---|---|---|---:|---|
| P1 | Workspace, `render-core` skeleton, `render-wasm`, `render-null`, `build.mjs` (from `native/visibility/build.mjs`), simd128 on, `build:render`, `test:render`, hash check | `native/render/**`, `package.json` | – | S | 3 | wasm builds; `cargo test` passes native and wasm; `check:render-hash` works |
| P2 | `wire_columns!` and the `Scalar` additions in `myco-wire`; `gen` module (TS); `render-abi`; version hash; layout tests (§4.1) | `native/common/wire`, `render-abi`, `render/core/abi*` | P1 | M | 3 | `anim-wire` and `myco-tween` tests unchanged and green; generated file reproducible; mismatch throws the message; property test passes |
| P2b | Move `f4.rs` to `native/common/simd` (`myco-simd`); `vis-raster` uses it | `native/visibility`, `native/common/simd` | P1 | M | 2 | `vis-raster` and `vis-cull` tests identical; `scalar` feature works |
| P3 | Drawable and mesh tables; FIFO handles, retirement; `CoreMemory`; `DrawableWriter` for mesh renderers (mask + log) | `render-core/scene`, `render/core/*` | P2 | S | 4 | Night City's drawables written each frame through the log; no stale views (dev assert); **write time measured** (§3.1: at most 1.5 times SM's in-place write) |
| P4a | World bounds and per-view frustum cull in Rust (`F4`), scalar and SIMD | `render-core/cull` | P3, P2b | S | 3 | equals TS on the oracle vectors; speed-up in place, both arms |
| P4b | Batching: batch keys, per-pass lists for thin batches, the main view and four cascades only | `render-core/batch` | P4a | S | 4 | equals `MeshBatches` output on seeded scenes |
| P4c | Link `vis-cull` into the core; caster lists; **the lists feed the virtual shadow maps' caster table** for Night City's caster kinds (the per-row loops of `virtualShadowCasters.ts`: `multiply`, `write`, `hashWorld`, `resize`), with movers taken from the dirty log instead of a hash per row; the other kinds stay on the TypeScript path | `render-core`, `native/visibility`, `babylon/virtualShadowCasters.ts` | P4a | S | 4 | equals `casterCulling.ts` (2,000 boxes); the caster table equals the TypeScript path's on Night City; its time recorded (`architecture.md` §8 needs it for the 1.0 ms gate) |
| P5 | `MeshBatches` consumes the core's ranges behind a flag | `babylon/meshBatches.ts`, `meshes.ts` | P4b | M | 4 | Night City renders the same picture with the flag on |
| P6 | Interleaved A/B harness (reuse the spike runner): renderer CPU, whole-thread busy time, profiler off, p99 trace; **the scalar-against-SIMD arm** | `spikes` runner, `tools/` | P5 | M | 4 | report with 5 runs per arm; extraction speed-up in place for both arms; P1's check: at least 1.0 ms lower, at least 1.8 times the TS; **renderer CPU attributed per pass** (the profile's call tree under each frame-graph task), so `architecture.md` §7.7's candidates can be ranked (R30) |
| P7a | Babylon patch: external-device provider; the host makes the device; wgpu through the shim; flush rule | `createEngine.ts`, the Babylon patch, `render-wgpu` | P1 | S | 2 | the core draws into a Babylon texture with no private-field reach |
| P7b | **The core draws the main light's cascades** (depth and cutout shader, one asynchronous pipeline, the caster lists P4b/P4c build) in place of Babylon's task; Babylon's materials sample the result | `render-core/passes`, `babylon/` cascade task | P7a, P4b | S | 5 | same cascade contents; shared texture sampled by Babylon; **buffer export from wgpu answered** (§5.5) |
| P7c | Seam check, interleaved before and after: renderer CPU, `passMs`, GPU time, picture (§10.2); scalar and SIMD. **Measured where cascades are drawn** (R32): Night City Low, and Night City High with `shadows=cascades`; High's default settings draw virtual shadow maps and no cascades | harness | P7b, P6 | M | 2 | image within §10.2; renderer CPU lower (the pass's Babylon cost is gone); one seam at most 0.1 ms; `passMs` not worse |
| P8 | Worker check under Tauri's WebView2: OffscreenCanvas WebGPU; **T2 packets** (10,000 changed rows a frame) and **T1** with COOP/COEP | `src-tauri`, spike page (SM) | P1 | S | 5 | frames present at the display rate with at most one frame of added latency; page cost of a T2 packet at most 0.3 ms; `crossOriginIsolated` under Tauri (T1); **frame pacing measured** (ADR 0828): frame intervals with the worker waiting on GPU completion (two frames in flight) against unpaced, under a GPU load longer than the refresh: p50, p99, p99.9 and the share of time in frames over twice the median |
| P9 | Go/no-go report | `docs/design/0827-render-core/proof.md` | all | M | 2 | the three ADR checks with numbers, against the proof gate of `architecture.md`'s cost table |

Proof total: **47 days = 9.4 pw** (calendar about 5.8 weeks on the longest chain P1, P2, P3, P4a, P4b, P5, P6, P7c, P9 = 29 days, since P7c waits for P6's harness; inside the ADR's 4 to 6 weeks for two people). Coordinator's verification added 2 days to P4c: `architecture.md` §8 found the 1.0 ms gate is missed unless the caster lists also feed the virtual shadow maps. The owner's decision that frame pacing is in scope (ADR 0828) added 1 day to P8, which measures it. Changes from the first draft's 48: P7b draws the main light's cascades instead of the VSM pages (the same 5 days; the VSM raster moves to C7a); narrower scope and reuse save 7 (P1, P3, P4a, P4b, P4c, P7a, P7c, 1 each); P2b adds 2 (the shared vector crate) and the scalar/SIMD arm in P6 adds 1. Smaller is not honest: the three checks need the writer, the extraction, the seam pass and a worker page, and the measurement harness; I see about 40 days as the floor.
Pass rule: the ADR's own. If the in-situ speed-up is under 1.3×, stop and spend on the worker (premise challenger).

*(Revised 2026-12, ADR 0831.)* **Done.** What it took, against the table above (my estimate from the build log, est.):
the foundations (P1, P2, P2b, P7a) about 12 human-days against 10, the log's own figure; the scene tables P3 with P3b and
P3c (the write window, R55) about 9 against 4; the stages P4a to P4c about 12 against 11; the batch feed P5 with P5b to
P5h about 15 against 4; the harness P6 with P6b to P6d about 7 against 4; the cascade pass P7b with its part 2 and P7d to
P7h about 17 against 5; P7c's readings about 4 against 2; the worker P8 (parts A and B) about 6 against 5; the report
about 3 against 2; reviews, fixes and the first ABI revision about 4 not planned. **About 89 human-days, 17.8 pw,
against 47 (9.4 pw)** (est.; *second pass, R65:* the first pass printed 87 and 17.4, an addition error). The overrun
sits where the core met Babylon's frame (P5, P7b) and in the measurements, not in the core's own code. That is the
calibration of §11's classes; every figure in this paragraph is an estimate.

### 11.3 Stage (a): the plugin interface (valuable without the core): **53 days = 10.6 pw**

| ID | Task | Files | Depends | Lvl | Days | Acceptance |
|---|---|---|---|---|---:|---|
| A1 | `render/feature/` types (incl. `PassSpec`, `FrameArena`); adapter over `BabylonFeatureHost` | `render/feature/*`, `babylon/featureHost.ts` | – | S | 4 | typecheck; 14 features load through the adapter |
| A2 | Hook types: `casters`, `fit`, `owns`, `FeatureView`, `DrawnShape` carry ids | `babylon/feature.ts`, `meshes.ts`, `featureSet.ts`, `skinnedMeshes.ts` | A1 | M | 4 | no `AbstractMesh` in a hook signature |
| A3 | Services: drawables, meshes, materials, textures, passes, lighting, `makeBuiltin` | `babylon/featureHost.ts` | A1 | S | 5 | nine drawer features built through `makeBuiltin` |
| A4 | Migrate decals, lines, tilemaps | `plugins/*` | A1 | M | 3 | imports from `render/feature` only |
| A5 | Migrate lights2d, sprites2d, probeVolumes, meshes | `plugins/*` | A3 | M | 3 | same |
| A6 | Migrate sprites, particles, terrain | `plugins/*` | A3 | M | 4 | same |
| A7 | Migrate sky, water, ui | `plugins/*` | A3 | M | 4 | same |
| A8 | Migrate skinning (`sync.ts`, `renderFeature.ts`) | `plugins/animation/**` | A3 | M | 4 | same; palette through the host |
| A9 | `SurfaceHandle` in `RenderSurface` and the 12 canvas-typed files | `RenderSurface.ts`, `BabylonSurface.ts`, previews | A1 | M | 3 | canvas type only on the web host |
| A10 | Guard tests: no Babylon import in `src/plugins/**`; docs, status | tests, `docs/` | A4–A8 | J | 2 | guard passes *(build plan, 2026-12-25: but the audio plugin's three files and its tests, which are E6's; `lightmaps/runtime/index.ts` goes with A5 and `water/editor/shorelineBake.ts` with A7, which no row here named)* |
| A11 | `SlotContribution` with the `half` column and `shadingModel`; `SlotRegistry`; adapter over `pbrInjection.ts`; the move script | `render/feature/slots.ts`, `babylon/pbrInjection.ts` | A1 | S | 5 | a plugin's contribution reaches the same shader text; the composer lint on lighting-slot `reads` |
| A12 | Move ~14 material plugin files to `SlotContribution` | `plugins/*`, `render/*` | A11 | M | 4 | image tests unchanged |
| A13 | Move ~14 more | same | A11 | M | 4 | same |
| A14 | Move the last ~15; delete `MycoMaterialPlugin` use outside the adapter | same | A11 | M | 4 | same |

(senior review: 3 to 5 pw for the host only; A11 to A14 are the shader half.)

*(Revised 2026-12, ADR 0831; second pass, R65.)* Unchanged in scope and days. Every task is class R: 53 days raw ×
1.3 = **68.9 calibrated days (13.8 pw)**, est. (first pass: 63.6, 12.7 pw). Stage (a) has not started; it runs beside (b), and B2 uses A1's and A3's host types, so A1 and A3 go first.

### 11.4 Stage (b): the flat render scene and extraction feeding today's draw path (R17): **77 days = 15.4 pw**
Scope (R17): meshes, shadow casters and light lists, for steady thin batches. The editor's per-object path and the other content kinds keep Babylon objects until (d). Babylon's thin-instance buffers are re-pointed after memory growth (B7).

| ID | Task | Files | Depends | Lvl | Days | Acceptance |
|---|---|---|---|---|---:|---|
| B1 | Tables: lights, views, settings, environment, probes, overlay; the two rings; `Diagnostics` | `render-abi`, `render-core` | P2 | M | 4 | layout tests |
| B2 | `DrawableWriter` for every mesh renderer: the `Synced` logic as column writes | `render/core/*`, `babylon/meshes.ts` | P3 | S | 5 | no per-frame object walk |
| B3 | Parity list §11.1 on the writer | same | B2 | M | 8 | each item has a test |
| B4 | LOD selection, hysteresis and fades in Rust (today TS, `visibility/`) | `render-core/lod` | P4a | S | 5 | equals TS vectors |
| B5 | Occlusion: link `vis-raster`; per-view occluder and occludee lists | `render-core/occlusion` | P4a | S | 5 | equals `native/visibility` output |
| B6a | Per-view, per-pass draw lists; fade buffers. *(Revised 2026-12, ADR 0831: 5 → 3 days. Per-cascade compaction was built in the proof, `render-core/src/casters/cascades.rs`, P7d to P7h; local lights' caster lists move to C18 with the local maps)* | `render-core/batch` | P4b | S | 3 | equals `MeshBatches` |
| B6b | Steady state: rows unchanged are not rewritten; GPU upload dirty ranges | same | B6a | S | 5 | writes proportional to changes |
| B7 | `MeshBatches` and quads read the core's lists; **re-point thin-instance buffers after growth**; delete the TS builders. *(Revised 2026-12, ADR 0831: 6 → 5 days; the proof's batch feed, `coreBatchFeed.ts` and `coreMeshRows.ts`, already re-points after growth, P5 to P5h)* | `babylon/*` | B6b | M | 5 | all e2e baselines unchanged; a forced growth mid-run keeps the picture; per row, on or off by B19's default *(build plan, 2026-12-25: so the TypeScript builders are **kept** as the off arm and deleted at d4's cut-over, D29; "delete the TS builders" is not B7's)* *(second pass, R61: until c2 on rows where c2 ships on; there the colour pass reads the core's lists, C30)* |
| B8 | Skin palettes: **copy** from `anim-wasm` memory once a frame; measure; crowds' palette path | `render-core/skin`, `plugins/animation` | B2 | S | 3 | palettes equal anim output; copy cost recorded (link only if over 0.1 ms p50, R13) |
| B9 | Light lists, cluster grid, fog values, probe lookup | `render-core/lights` | B1 | M | 5 | equals `clusteredLightCulling.ts`, `fog.ts` |
| B10 | Queries (live, R10): ray, bounds with on-demand recompute, rect, `castRaysDown`; CPU geometry store | `render-plan/query` | B2 | S | 6 | editor picking uses it; a moved selection picks at its new place the same frame |
| B11 | Rings, `FrameStats` and diagnostics writers | `render/core/Results.ts` | B1 | M | 4 | all 28 stats filled |
| B12 | ECS to columns: origin-relative f32, transform dirty | `render/core/*` | B2 | M | 4 | large-world scene stays exact (ADR 0786) |
| B13 | Oracle vectors and layout property tests; arena growth tests; 2 GB budget run | `native/render/testdata`, tests | B6a | M | 4 | §10.1 |
| B14 | Gate run: interleaved A/B, all samples and tiers, both arms | harness | B7 | M | 3 | report against `architecture.md`'s stage (b) row |
| B15 | Handle supply: pools, `table_try_alloc` fallback, `scene_reserve` in loaders, FIFO and retirement tests | `render/core/*`, loaders | P3 | M | 2 | a 20,000-drawable level appears in one frame |
| B16 | `plan_views` in `render-plan`; `ViewRequest` writers; the page-side module shape (links without GPU) | `render-plan`, `render/core/ViewRequests.ts` | B1 | S | 3 | views equal `planFrame()` on seeded cases; the crate builds with no GPU dependency |
| **B17** | *New 2026-12 (ADR 0831; the architect's W5).* Packet merge by OR-ing masks, later values win; `MERGED` flag; `packets_dropped` and `packets_merged` (layout revision 6) | `render-core/src/scene/packet.rs`, `render-abi` | P8 | S | 3 | §10.7's round trip, merged and resync cases |
| **B18** | *New (the architect's W4).* The page-side module's build: `render-plan` and the queries filled, a wasm target that links no GPU crate, its size recorded | `render-plan`, `build:render` | B16, B10 | S | 2 | builds without `render-wgpu`/`render-device`; queries equal the core's on seeded cases |
| **B19** | *New (OD-1, CR-A5).* Per-row default for the main view's lists: Low with extraction alone where it is faster, measured per sample and tier, written as the developer switch's default table | harness, `render/babylon/coreFeeds.ts` | B7 | M | 2 | every row's default backed by a reading; no row slower (`architecture.md` §11's three conditions); *(second pass, R61)* the default table holds until c2, and from c2 only on rows where c2 ships off |
| **B20** | *New (CR-A9; the proof's open item).* Layout revision 6: `seam_texture_release`, `Capacities.import_slots`, `alpha_slot`; the host's `ImportSlots` table; the cascade feed's fixed slots go | `render-wasm/src/seam.rs`, `render-wgpu/src/backend.rs`, `render/core/ImportSlots.ts`, `coreCascades.ts` | P7h | S | 2 | a run that streams 10,000 alpha textures in and out keeps the slot count flat; the picture unchanged |
| **B21** | *New (the after-proof handoff's first engine defect).* The instanced casters' box defect fixed before c1 builds on the cascade path | `render/babylon/*` (where the ticket points) | — | M | 1 | the ticket's repro passes; captures unchanged elsewhere. **Done 2026-12-24** in the fix round after the proof (`instanceBounds.ts`, merge `ab8998241`; unit tests; not yet seen on a GPU: c1's first capture checks it). The day stays in the totals as planned |
| **B22** | *New (CR-A20, moved forward from (w)).* Confirm that a `GPUDevice` and a `GPUTexture` cannot be posted to a worker on Edge 159 and WebView2 | a page under `tools/render-core-proof/` | — | M | 1 | §10.7's result in the build log before c1 starts |

*(Revised 2026-12, ADR 0831.)* **Stage (b) now: 85 days raw = 17.0 pw** (77 − 3 + 11). *(Second pass, R65:)* classes
(§11): M for B14, B19, B22; I for B7, B20, B21 (B20 moved from R; B8 and B10 moved to R); R for the rest. **R 71, I 8,
M 6 days**: 71 × 1.3 = 92.3, 8 × 2.5 = 20.0, 6 × 1.75 = 10.5, **122.8 calibrated days = 24.6 pw** (band 23.8 to 26.2
with I at 2.0 and 3.5), est. (first pass: R 64, I 15, M 6; 115.8 = 23.2 pw). B14's acceptance is the stage gate as
decided: no row slower in `architecture.md` §11's words (renderer CPU p50; GPU p50 no higher than +0.1 ms on a row
whose GPU p50 is within 1 ms of the page thread's busy time or above it; the median drawn scale no lower on a
dynamic-resolution row; §10.4) and, as `architecture.md` §11's (b) row adds, GPU time no higher (+0.1 ms) on every row,
because (b) adds no hand-over; `coreSeamMs` no higher than the proof's on rows that draw the proof's cascades and 0
elsewhere; the picture rule as decided on every view; and `architecture.md` §11.1's per-row CPU table filled with what
was measured beside what was expected. Why B20 is in (b) and not c1 (CR-A9 says c1): (b)'s Low column in `architecture.md` §11.1 takes the proof's
cascades as on, and a game that streams materials grows the 4,096-slot list until the import fails (`backend.rs:47`);
the after-proof handoff also names (b).

### 11.5 Stage (c): the core draws its first passes inside Babylon's frame: ~~71 days = 14.2 pw~~ (revised 2026-12, ADR 0831; second pass): **c1 91 days, c2 37 days: 128 days = 25.6 pw raw, 47.8 pw calibrated** (est.; first pass: 127 days, 25.4 raw, 39.0 calibrated)

*(Revised 2026-12, ADR 0831.)* The stage is now two steps (`architecture.md` §11): **c1**, the depth group's shadow
passes (the main light's cascades with their cache, and the local spot and point maps) in one group call, with the
device and the core's GPU plumbing under them; **c2**, the first camera's geometry pass joining the same group (OD-3
(a), the architect's recommendation, which I share with the condition of C29). Ids that survive are kept; "moved",
"split" and "new" say what changed. Class is §11's (*second pass, R65:* R 1.3, I 2.5, M 1.75).

**c1: the depth group's shadow passes.**

| ID | Task | Files | Depends | Lvl | Class | Days | Acceptance |
|---|---|---|---|---|---|---:|---|
| C1 | Core owns the device; Babylon is its guest through the provider; device-loss path v1 (the core re-attaches after loss, which `sharedDevice.ts` says is not built) | `render/core/gpu/*`, `createEngine.ts`, `sharedDevice.ts` | P7a | S | I | 5 | loss test recovers, Babylon included; *(second pass, R68, CR-E6)* where the core makes the device it asks for the adapter's features and limits as `sharedDevice.ts` `deviceDescriptor` does, and a pipeline with six colour targets and a depth validates |
| C2 | *Revised:* the group call. `execute_group(group)` and the masks block (layout revision 7, §4.5); `done` decided per chain before encoding (R62); flush at the group through `runSeam`, the host timing its own call (R63); one injected task before the first shadow task; texture wrap and re-wrap on resize and dynamic resolution; *(second pass, R62, R68)* the host's path for GPU-side failures: `onuncapturederror` and `device.lost` counted in `groupFailures`, the group off on that device, every cache redrawn | same, `render-wasm/src/seam.rs` | C1, B20 | S | I | 8 | `seams_last_frame` (hand-over pairs) 1 in every game frame; no ordering artefacts; the encode-time `STATUS_PARTIAL` path drawn by Babylon whole, chain by chain; a lost device counted and recovered (§10.6) |
| C3 | `GpuContext`: buffer and texture pools, bind-group cache, labels (R24) | `render-core/gpu` | C1 | S | R | 5 | every object has a label |
| C4a | Pipeline manager: async creation two a frame, key dedupe, fallback material | `render-core/pipeline` | C3 | S | R | 5 | no gap over 250 ms at 400 shaders |
| C4b | Warm-up API, readiness records; decision on the wgpu fork | same | C4a | M | R | 4 | gate recorded |
| C5 | Composer v0: includes and defines on plain WGSL; shader pack loader | `render-shader`, `build:shaders` | P1 | S | R | 5 | 23 spike files compile; pack builds |
| C7a | *Split and revised:* local spot maps and point faces in the core, pass rows 3 and 4, shadow view rows; per-face `leave` (the VSM page raster moved to d3, D8b′) | `render-core/passes/local.rs`, `coreDepthGroup.ts` | C2, C18 | S | I | 6 | maps equal Babylon's (`depthCompare.mjs`), face by face |
| C8 | Asset upload: meshes, textures; kept-copy flags and re-fetch handles (§5.4) | `render/core/assets*` | C1 | M | R | 5 | GPU memory report; a device loss re-fetches textures |
| C9 | Per-pass timing from the core (ADR 0825); a split pass's key is the sum of its core and Babylon parts | `render-core/timing` | C2 | M | I *(second pass, R65; was R: the timer closes around Babylon's flush)* | 3 | `passMs` equal in keys |
| C10 | Image harness: native WARP captures beside the proof's web harness (`tools/render-core-proof/picture.mjs` built the rule; 5 → 4 days) | tools | C2 | M | M | 4 | numbers recorded |
| C11a | *Split:* c1's gate run | harness | C17, C7a, C20 | M | M | 3 | the gates below |
| C12 | `render-null` draw log and `diagnostics().draws` | `render-null`, `RenderSurface.ts` | C3 | M | R | 5 | a first test group moves off NullEngine |
| C13 | *Revised:* public record `Graphics.deviceState` and its event (the `FrameStats` additions are the owner's, OE-10) | `Graphics.ts`, `docs/decisions/` | C1 | M | R | 2 | the record accepted; the field behaves as specified |
| C14 | NEON backend in `myco-simd`; C header emitted by the generator (`render.h`) | `native/common/simd`, `myco-wire/gen` | P2b | M | R | 2 | `cargo test` on aarch64 (CI) equals the scalar results; header builds with a C compiler |
| **C17** | *New (CR-A1, CR-A16).* The cascade cache in the core (pass rows 5 and 6, per layer and face); Babylon's shadow tasks split into a half before the group (stale-layer clears and still leftovers of a redrawn cached layer) and a half after (moving leftovers, clear off); the proof's two seams retired | `render-core/passes/cache.rs`, `shadowPasses.ts`, `coreCascades.ts` | C2, C4a | S | I | 6 | cache order tests (§10.6) pass; Night City's cascades equal the TypeScript arm's layer by layer; *(second pass, R67)* Babylon's own cache path (`cascadeCache.ts`, `cascadeCopy.ts`) kept working as the fallback for a chain not done or left, through d2, writing into the texture the core restores from |
| **C18** | *Moved from B6a.* Local lights' caster lists and per-face compaction in the core | `render-core/src/casters/` | B6a | S | R | 4 | equal to Babylon's per-face lists, instance for instance |
| **C19** | *New.* Layout revision 7 in the generator and layout tests; `layouts.md` written | `render-abi`, `myco-wire/gen` | C2 | M | R | 2 | layout tests; `ABI_VERSION` changes |
| **C20** | *New (CR-A2).* The distance field and GI world tasks moved after the group; Babylon's remaining clears before it | `frameGraph.ts` `addTasks` | C2 | S | I | 3 | captures of DF and GI scenes unchanged under the picture rule |
| **C21** | *New (CR-A11).* Near-empty group's hand-over GPU cost and `seams_last_frame` read every frame | harness | C2 | M | M | 2 | the cost recorded per row |
| **C22** | *New (the proof's open item, `proof.md` §6).* The failed group and per-layer and per-face `leave` on LudumVitae, provoked by real conditions (§10.6); *(second pass, R62)* the encode-time `PARTIAL` and `NOT_READY`, and a lost device through `GPUDevice.destroy()` | harness | C17, C7a | M | M | 2 | the picture under the rule in each case |
| **C23** | *New (the proof's open item).* Cause of the hand-over's GPU cost (about 0.3 ms on High, `proof.md` §3); first clue the existing mid-frame flush at `clusteredLightCulling.ts:222`; timeboxed | harness, a GPU-process trace | C2 | S | M | 4 | the cause written in the build log, or the timebox's findings |
| **C24** | *New (the proof's open item).* Review of the Rust side as built, device loss in the core, and the cluster and static-block leftovers' paths | `native/render/`, `coreCascades.ts` | C2 | S | M | 3 | findings filed as tickets |
| **C25** | *New (CR-A18 and R51).* Whether wgpu's web backend can hand a core-made `GPUBuffer` to Babylon; the raw backend if not | `render-wgpu` | C3 | S | R | 2 | the answer in the build log before d3 |
| **C26** | *New (the architect's W6).* The product isolation check: an exported game and the editor run with the core switched off and the core's files absent | harness | C11a | M | M | 1 | both run; sizes recorded; *(second pass, to match `architecture.md` §4's W6 and §11's (c) exit gate)* `crossOriginIsolated` read and recorded in the product's configuration (the export's server, its generated desktop app, the editor) |

**c1's gate (C11a)** (*second pass, R63, R64*). Picture rule as decided on every view; no row slower in
`architecture.md` §11's words (renderer CPU p50; GPU p50 no higher than +0.1 ms on a row whose GPU p50 is within 1 ms
of the page thread's busy time or above it; the median drawn scale no lower on a dynamic-resolution row; §10.4);
`seams_last_frame` (hand-over pairs) at most 1; `coreSeamMs` less the host's own timing of its `execute_group` call no
dearer than measured (0.53 ms p50, the proof's per-frame figure; CR-E4); on rows that are not GPU-bound, GPU time
within the step's own allowance as `architecture.md` §11's (c) row has it (c1 no higher than the proof's cascade arm
on the same row; c2 at most one hand-over, 0.3 ms est., above c1 plus no more than the passes it moves); the per-row CPU
table of `architecture.md` §11.1 filled with c1's column measured.
**c1: 91 days raw** (*second pass, R65:* I 31, R 41, M 19, with C9 moved to I) = 18.2 pw; 41 × 1.3 = 53.3, 31 × 2.5 =
77.5, 19 × 1.75 = 33.25: **164.1 calibrated days = 32.8 pw** (band 29.7 to 39.0), est. (first pass: I 28, R 44, M 19;
137.3 = 27.5 pw). C6 moved to c2; C7b and C11b are c2's.

**c2: the first camera's geometry pass in the group.**

| ID | Task | Files | Depends | Lvl | Class | Days | Acceptance |
|---|---|---|---|---|---|---:|---|
| C28 | *New; c2's first task (CR-A13).* Babylon's draws per pass on every sample and tier, the share of the geometry pass's draws whose materials have the `core_composes` bit, and a per-draw probe arm (the cost of one more draw in each pass) | harness | C11a | M | M | 3 | the table in the build log; c2 goes ahead on a row only where the held share makes it faster (OD-1); *(second pass, R68)* this go or no-go is on c2's chain, before C7b |
| C6 | Frame graph v0: passes declared from TS (`PassSpec`), executed in the core | `render-core/graph` | C3 | S | R | 5 | two passes run |
| **C15** | *Moved from D3 (its geometry half).* The PBR surface template's geometry outputs: albedo, normal maps, metal and roughness to reflectivity, cutout, geometry flags, reactive, velocity | `render-shader`, `shaders/geometry.wgsl` | C5 | S | R | 6 | each output equals Babylon's for the material kinds held, under the picture rule |
| **C16** | *Moved from D21 (its surface half).* Layout revision 8's material surface columns and their writers in `coreMeshRows.ts`; `core_composes` | `render-abi`, `coreMeshRows.ts` | C19 | S | I | 5 | layout tests; the bit matches C28's count |
| C7b | *Revised:* the geometry pass in the core (pass row 7, `load_mask`, the view row's new fields), Babylon's geometry task skipping held batches and its clear, its after-task hooks kept | `render-core/passes/geometry.rs`, `geometryPasses.ts`, `coreDepthGroup.ts` | C15, C16, C17, C28 *(second pass)*; its last step waits for C29 | S | I | 7 | targets equal Babylon's for held batches; the cluster late pass and `viewDepthDrawn` hooks run on the finished depth |
| **C29** | *New (CR-E2; review RR-E1; revised second pass, R60).* Depth across renderers (§10.2 (iv)): written test-first, beside C7b from c2's start and finished before C7b's last step; the ladder's rungs in order, the depth bias step included (+1 day, est.) | harness, `geometry.wgsl` | C15 | S | I | 5 | the ladder of §10.2 (iv): bit-equal; else never nearer shown over the test set; else a depth bias with a capture showing no visible gain in overdraw artefacts; else the failing object kind stays Babylon's; ADR 0743's magenta-clear check clean at whichever rung passes. **c2 stops only if plain static batches fail with the bias** |
| **C30** | *New (CR-E1; review RR-E2; revised second pass, R61).* One visibility answer a frame: on every frame where the core draws the geometry pass for a row, Babylon's colour pass draws from the core's lists through the adapter, whatever that row's B19 default was | `render/babylon/coreFeeds.ts`, `coreBatchFeed.ts`, `meshBatches.ts` | C7b | S | I *(second pass, R65; was R: it meets Babylon's frame)* | 3 | §10.6's test asserts the source: on a frame where the two answers differ, the colour pass's instance buffers are the core's |
| C11b | *Split:* c2's gate run | harness | C7b, C29, C30 | M | M | 3 | c1's gates, plus the per-row CPU table's c2 column, and draws per pass reported; *(second pass)* the mirrored-batch capture through both renderers (§10.6) |

**c2: 37 days raw** (*second pass, R60, R65:* C29 +1 day for the bias step; C30 moved to I: R 11, I 20, M 6) = 7.4 pw;
11 × 1.3 = 14.3, 20 × 2.5 = 50.0, 6 × 1.75 = 10.5: **74.8 calibrated days = 15.0 pw** (band 13.0 to 19.0), est. (first
pass: 36 days, R 14, I 16, M 6; 57.8 = 11.6 pw). Night City Low's c2 figure in `architecture.md` §11.1 charges the
adapter that C30 makes the colour pass use (14.5 ms, est.).

### 11.6 Stages (d) and (e): work packages (each at most 3 weeks), with the size they rest on

| ID | Package | Rests on (counted) | Weeks |
|---|---|---|---:|
| D1 | Frame graph complete: 36 pass kinds, resource pool, history textures | `frameGraph.ts` 955, `passPlan.ts` 598, `scenePasses.ts` 478, `geometryPasses.ts` 364; `FrameGraph` 884 hits in 37 files | 3 |
| D2 | Composer: slots with the half column and shading models, variants, keys, pipeline cache | `pbrInjection.ts` 511; the 33 + 10 points; Babylon's processors 1,810 lines | 3.5 |
| D3 | PBR template: opaque, cutout, vertex stages | `pbr.vertex` 255, `pbr.fragment` 569, includes 97 files / 5,223 lines; 3,604 entangled (SH) | 3 |
| D4 | PBR layers: clear coat, sheen, subsurface, reflection, anisotropy, iridescence, refraction | 3,919 near-as-is lines; `pbrBlockSubSurface` 423 | 2 |
| D5a, D5b | Shader text of the 40 plugin files (2 packages) | 1,293 lines mechanical; 294 `getCustomCode` lines (SH §7) | 2 + 2 |
| D6 | Shader graph: 12 targets on the slot layer; the builtin tables swap (§6.7) | 2,953 lines TS; 87 Babylon-tied lines (SH §5); `wgsl.ts` 83 | 2 |
| D7 | Shadows: cascades, local, filtering, cache | `localShadows.ts` 879, shadow map shaders 691 lines, `cascadeCache`, `shadowPasses` | 3 |
| D8a | `PassSpec` runner: generic compute and full-screen passes, resource lifetimes, indirect dispatch sizes, readbacks (R20) | the 116 `_device` and 80 `underlyingResource` reaches (SURF §4) become declarations | 2 |
| D8b | Kernels as declared passes, with their CPU logic in Rust: VSM page selection, clusters, cluster shadows, cluster draws | `clusterShadows` 972, `clusterDraws` 1,088, `virtualShadowTask` 832, `virtualShadowCasters` 935 | 2 |
| D8c | Kernels as declared passes: GI, many lights, distance field, crowds, GPU particles | `giTask` 421, `giWorldTask` 330, `manyLightsTask` 696, `distanceFieldTask` 204, `crowdDraws` 821, `gpuParticles` 1,023 | 2 |
| D9 | Lighting rig, light grid, cookies, area lights, environment | `lighting.ts` 1,318; clustered loop (ADR 0079) | 3 |
| D10 | Geometry, prepass, velocity, TAA, upscaler | `geometryPasses`, upscaler 1,254, geometry shaders 1,941 lines | 3 |
| D11a | Post chain A: bloom, tone map, exposure, grading, flares, Panini, FXAA | `postChain` 367, `lensFlarePass` 591, `colorGrading`, `exposure*` | 2 |
| D11b | Post chain B: SSAO2, SSR2, DoF, motion blur, contact shadows | 872 Babylon shader lines (SH §2) plus tasks | 3 |
| D12 | Fog, volumetrics, clouds, sky | `volumetricFog` 1,042, `froxelPasses` 880, `heightFog` 709, sky 1,233 | 3 |
| D13 | Probes, planar reflections, IBL; HDR/EXR decode, equirect→cube, prefilter, mips, KTX2 | `probes` 595, `probeVolumes` 456, `planarReflections` 1,297; `environmentRig.ts:209-212` | 3 |
| D14 | Skinning, morphs, impostors | `skinnedMeshes` 356, `skinMaterial` 1,064 | 2 |
| D15 | Decals, particles (CPU path), ribbons and lines | `decals` 840, `decalBuffer` 449, `decalRenderer` 793, `particles.ts` 399 | 2 |
| D16 | Sprites, tilemaps, 2D lights, quad batches | `quadBatches` 424, `layeredQuads` 356, `lights2D*` 1,400 | 2 |
| D17 | Terrain and water | `terrain/` 1,770, `water` 843 | 3 |
| D18 | Hair, eye, skin, glass, refraction materials | `hairMaterial` 574, `eyeMaterial` 411, `subsurface*` | 2 |
| D19 | Warm-up, readiness, tier change at 400 to 700 shaders; load-time gates | `warmUp` 816, `pipelineReadiness` 565 | 2 |
| D20 | Recovery, panic restart, diagnostics, shader error mapping | architect's failure modes | 2 |
| **D21** | **Material library and resolution** (R21): the material table's writers, slot resolution, asset materials, copies, override copies, probe copies, script Materials, texture sampling by import settings | `materialLibrary.ts` 467 with its seven parts (`materialTextures`, `assetMaterials`, `materialCopies`, `copyTextures`, `scriptMaterials`, `rendererCopies`, `probeCopies`) and `materialResolution.ts` 485 | 3 |
| **D22** | **User shader compatibility** (R8, §6.7): the load-time rewrite of shared uniforms and the five Babylon names, the load errors, the editor's rewrite report, the count over the samples and fixtures, capture tests | `shaderAsset.ts` 190, `compile.ts` 559, `scene/shaderAsset.ts` 130, samples | 1 |
| E1 | UI layer without `@babylonjs/gui`: canvas upload, text, world canvases | `ui.ts` 745, `uiPainter` 670, about 3,500 lines (SURF §5) | 3 |
| E2 | Editor: picking, gizmos, grid, icons, outlines, overlay | `editor*` about 2,200, `editorViewport.ts` 631 | 3 |
| E3 | Previews and thumbnails as surfaces of the one core; Babylon's second engine removed (R9) | `previews/` 2,012 | 2 |
| E4a, E4b | Tests: the 177 NullEngine, 157 `new Scene`, 21 renderer tests, 10 Playwright specs, baselines | SURF §7 | 3 + 2 |
| E5 | Cutover: flags off, patch removed, docs, ADR status, Babylon out of the WebGPU path | 1,426-line patch | 2 |
| E6 | Babylon audio (`AudioV2`, 2 files) separated, and the dependency removed if the floor record is accepted | SURF §5 | 1 |

**The kernels package, re-estimated (R20).** The raw-GPU kernels (14,134 lines in 38 files, SURF §4) keep their WGSL; they become passes declared as data (`PassSpec`, §2.2) and only their dispatch logic moves. The estimate rests on that basis: D8a builds the generic runner once; D8b and D8c
then declare each kernel's bindings, sizes and order (about 0.8 day a kernel group, est.), and port to Rust only the CPU logic that decides what to dispatch (page selection, cluster lists, crowd draw lists, particle emission counts: about a third of the lines, est.; D8a's first day counts it).
**6 pw (range 5 to 8)**, the same as the first draft's 6, which assumed the kernels were rewritten onto the device interface; moving every dispatch decision into Rust instead would be 8 to 10 (the architect's figure) and is not the plan.

Sum: (d) D1 to D22 = **62.5 pw** (58 in the first draft: D2 +0.5, D21 +3, D22 +1); (e) E1 to E6 = **16 pw**.

#### 11.6.1 Stage (d) in groups, stage (w), stage (e) (revised 2026-12, ADR 0831)

The packages above keep their ids and their basis; what changes is the order and the cut. Stage (d) moves the rest of
the frame in four steps of contiguous groups (`architecture.md` §3.2 and §11): **d1** G4, post, finish and UI, with
the core hosting the frame and presenting; **d2** the geometry pass for every content kind (the composer and the
plugin halves come with it); **d3** G2, the lighting inputs; **d4** G3, colour, and Babylon leaves the frame. A package
split across steps is marked with primes (D11b′ in d1, D11c in d3, SSR in d4); weeks are raw person-weeks; the class
is §11's. Packages moved into (c): D3's geometry half (1.2, C15), D21's surface half (1, C16), D7's local maps and
cache (2, C7a and C17), D10's geometry pass (1, C7b). Moved in: E1 (UI is in G4) and the VSM page raster (1, from the
first plan's C7a). Every step ends with a gate run (0.6 pw, M): the picture rule as decided, no row slower in
`architecture.md` §11's words (*second pass, R64:* renderer CPU p50; GPU p50 no higher than +0.1 ms on a row whose GPU
p50 is within 1 ms of the page thread's busy time or above it; the median drawn scale no lower on a dynamic-resolution
row), at most one hand-over each way by `seams_last_frame`'s count of pairs (after d4: none), the seam's CPU cost less
the host's own timing of the core's calls no dearer than measured, the worker's test-frame job green with its pacing
check (W10, from c2), and the per-row CPU table's column for the step measured beside the expected one.

| Step | ID | Package | Class | Weeks |
|---|---|---|---|---:|
| d1 | D1 | Frame graph complete (36 pass kinds, resource pool, history textures) | R | 3 |
| d1 | **D30** | *New (second pass, R67).* At d1's start: how often a cached layer or face with Babylon still casters is redrawn on the samples (from c1's and c2's `group_passes_left_last_frame` and the cache's redraw count); if those fallback frames are frequent enough to show in the CPU table, the d1-before-d2 order is reopened with that number | M | 0.2 |
| d1 | **D23** | *New.* The seam inverted: the core runs its graph to Babylon's slot, Babylon draws into core-made textures, the core resumes for G4 and presents; every camera's chain ends in G4 (review RR-E3); `seams_last_frame` counts the slot as one pair (R63). *(Second pass, R67: 2.5 → 2.8.)* Its tests cover a redraw frame between d1 and d2: a cached layer with Babylon still casters is Babylon's whole on that frame through its own cache path (§10.6) | I | 2.8 |
| d1 | D10′ | TAA and upscaler (the geometry pass went to c2) | I | 2 |
| d1 | D11a | Post chain A | R | 2 |
| d1 | D11b′ | DoF, motion blur | R | 1.5 |
| d1 | E1 | *Moved from (e).* UI layer without `@babylonjs/gui` | R | 3 |
| d1 | | gate | M | 0.6 |
| d2 | D2 | Composer: slots, shading models, variants, keys, pipeline cache | R | 3.5 |
| d2 | D3′ | PBR template, the rest of the vertex stages for every kind | R | 1.8 |
| d2 | D5a | Shader text of the plugin files, first half (vertex and surface halves) | R | 2 |
| d2 | D6 | Shader graph on the slot layer | R | 2 |
| d2 | D22 | User shader compatibility | R | 1 |
| d2 | D8a | `PassSpec` runner | R | 2 |
| d2 | D21′ | Material library and resolution, the rest | R | 2 |
| d2 | D8b′ | Clusters, cluster shadows, cluster draws in the core's geometry and shadow passes | I | 1.5 |
| d2 | D8c′ | Crowds | I | 0.5 |
| d2 | D14 | Skinning, morphs, impostors (depth equality per kind, §10.2 (iv)) | I | 2 |
| d2 | D17a | Terrain | I | 2 |
| d2 | **D24** | *New (review RR-E11).* Static blocks, per-object meshes, HLOD and Babylon `InstancedMesh` drawn by the core in the geometry and shadow passes, so the cache stops being cleared by Babylon | I | 2 |
| d2 | D18′ | Hair, eye, skin, glass: geometry outputs | I | 0.5 |
| d2 | | gate | M | 0.6 |
| d3 | D8b″ | VSM page selection | I | 0.5 |
| d3 | D8b‴ | VSM page raster (from the first plan's C7a) | I | 1 |
| d3 | D8c″ | GI, many lights, distance field | R | 1 |
| d3 | D9′ | Light grid | R | 1 |
| d3 | D11c | SSAO, contact shadows | R | 1 |
| d3 | D12a | Froxels, volumetric inputs | R | 1.5 |
| d3 | D15a | DBuffer decals | R | 1 |
| d3 | **D25** | *New (CR-A18).* Buffers that cross the hand-over (C25's answer applied) | I | 1 |
| d3 | **D28** | *New.* The slot boundary between G2 and Babylon's colour pass: one hand-over each way kept | I | 1 |
| d3 | | gate | M | 0.6 |
| d4 | D4 | PBR layers | R | 2 |
| d4 | D5b | Shader text of the plugin files, second half (lighting halves) | R | 2 |
| d4 | D9″ | Lighting rig, cookies, area lights, environment | R | 2 |
| d4 | D11d | SSR | R | 0.5 |
| d4 | D12b | Fog, clouds, sky | R | 1.5 |
| d4 | D13 | Probes, planar reflections, IBL, decode | R | 3 |
| d4 | D15b | Particles (CPU path), ribbons, lines | R | 1 |
| d4 | D16 | Sprites, tilemaps, 2D lights, quads | R | 2 |
| d4 | D17b | Water | R | 1 |
| d4 | D18″ | Hair, eye, skin, glass: lighting | R | 1.5 |
| d4 | D19 | Warm-up, readiness, tier change | R | 2 |
| d4 | D20 | Recovery, panic restart, error mapping | R | 2 |
| d4 | D7′ | Shadow filtering in the colour pass | R | 1 |
| d4 | D8c‴ | GPU particles | R | 0.5 |
| d4 | **D29** | *New.* The colour group's cut-over: Babylon's colour pass gone, the last hand-over removed | I | 2 |
| d4 | | gate | M | 0.6 |

*(Revised 2026-12, ADR 0831; second pass, R65, R67.)* Calibrated = R × 1.3 + I × 2.5 + M × 1.75; the band takes I at
2.0 and 3.5; every calibrated figure is an estimate. The first pass's figures (R 1.2, I 2.0, M 1.5) are kept beside.

| Step | Raw pw (R / I / M) | Arithmetic | Calibrated pw (band) | First pass: raw, calibrated |
|---|---|---|---:|---|
| d1 | 15.1 (9.5 / 4.8 / 0.8) | 12.35 + 12.0 + 1.4 | **25.8** (23.4 to 30.6) | 14.6, 21.3 |
| d2 | 23.4 (14.3 / 8.5 / 0.6) | 18.59 + 21.25 + 1.05 | **40.9** (36.6 to 49.4) | 23.4, 35.1 |
| d3 | 9.6 (5.5 / 3.5 / 0.6) | 7.15 + 8.75 + 1.05 | **17.0** (15.2 to 20.5) | 9.6, 14.5 |
| d4 | 24.6 (22 / 2 / 0.6) | 28.6 + 5.0 + 1.05 | **34.7** (33.7 to 36.7) | 24.6, 31.3 |
| **(d)** | **72.7** (51.3 / 18.8 / 2.6): 62.5 − 5.2 moved to (c) + 4 moved in + 10.9 new + 0.5 second pass (D23 +0.3, D30 0.2) | 66.69 + 47.0 + 4.55 | **118.2** (108.8 to 137.0) | 72.2, 102.2 |

**Stage (w): the worker build** (new as a stage; ADR 0831 items 3 and 5; the architect's W1 to W9; days raw):

| ID | Task | Depends | Class | Days | Acceptance |
|---|---|---|---|---:|---|
| W1 | Worker host: the core module in a worker, `OffscreenCanvas` with WebGPU, present | (b), C1, C6 *(second pass, R66: frame graph v0, so the earliest start is c2)* | I | 5 | *(second pass, R66)* a core-only test frame in an exported build presents from the worker (the proof's stamp method), not a game; the worker's device asks for the adapter's features and limits as `sharedDevice.ts` `deviceDescriptor` does (CR-E6) |
| W2 | The page side wired: TypeScript writers into the page-side store (B18), packets each frame, live queries and editor picking over it | d4, B17, B18 | I | 4 | queries answer the same frame; §10.7 |
| W3 | Host textures and UI canvases to the worker as `ImageBitmap` | W1, E1 *(second pass, R66: the game UI off Babylon's GUI, step d1)* | R | 3 | UI and video textures equal the page build's captures |
| W4′ | Pacing policy: `max_frames_in_flight`, `FrameDone`, merge on a late frame | W1, B17 | R | 5 | the pacing gate on the synthetic load, on the test frame from c2 (§10.7's early pacing check); met again on the game at W7′ |
| W5′ | Worker restart and device loss in the worker | W1 | I | 3 | §10.7's failure cases |
| W6′ | T2 test matrix (web, Tauri; Android when OD-7 says) | W2 | M | 3 | matrix recorded |
| W7′ | Stage gate (CR-A25) | W6′ | M | 3 | §10.7's gate |
| W8′ | Export pipeline and player loader choose the worker build | W1 | R | 2 | `npm run export` produces both; the loader falls back to the page build |
| W9′ | Input, resize, visibility forwarding | W1 | I | 3 | pointer, keyboard, resize behave as the page build |
| **W10** | *New (second pass, R66).* The test-frame job: the worker machinery (W1, W4′, W5′, W8′, W9′) run on the core-only test frame in an exported build by a CI job, set up once (1 day) and kept passing inside each d step's gate while (d) changes the core's frame (0.5 day a step, d1 to d4) | W1 | M | 3 | the job green at every d step's gate, the early pacing check included (§10.7) |

**(w): 34 days raw = 6.8 pw** (*second pass, R65, R66:* I 15, R 10, M 9 with W10): 10 × 1.3 = 13.0, 15 × 2.5 = 37.5,
9 × 1.75 = 15.75: **66.3 calibrated days = 13.3 pw** (band 11.8 to 16.3), est. (first pass: 31 days, I 15, R 10, M 6;
51 = 10.2 pw). The first plan's option (28 days, §11.8) moves partly into (b): packets (B17) and the page-side module
(B16, B18). T1 and its headers are out unless OD-5 says T1 (+4 days raw, R). **Order (CR-E8, review RR-E6; revised
second pass, R66):** W1 needs C6 (frame graph v0) as well as (b) and C1, so the machinery is built **from c2**, not c1,
on a core-only test frame; W4′, W5′, W8′ and W9′ follow W1 there; W3 waits for E1 (d1), because before d1 the game UI
is Babylon's GUI; W10 keeps all of it passing through (d). Only W2, W6′ and W7′ wait for d4, when a game's whole frame
is the core's. **The gain from building beside (d) is 1.6 to 6.8 weeks, by staffing** (R66, on the first pass's
factors): 6.8 weeks if one person would otherwise build (w) serially after d4 (10.2 weeks against 3.4), 1.6 if people
are free after d4 to build W3 to W9′ beside one another (about 5 weeks against 3.4). *Recomputed at R65's factors*
(est.): after d4 the remaining W2 → W6′ → W7′ take 10 + 5.25 + 5.25 = 20.5 calibrated days, **4.1 weeks**; all of
(w) built after d4 by one person 13.3 weeks less W10's 0.6 (not needed then), 12.7, a gain of about 8.6; with people
free, W1 (12.5 days) → the parallel W3 to W9′ (at most 7.5) → W6′ → W7′ (5.25 each), W2 beside, about 30.5 days, 6.1
weeks, a gain of about 2.0. So **2.0 to 8.6 weeks at the new factors** (est.), against W10's cost of 3 raw days. The
dependency chain does not move, because (e) runs beside (w)'s last part.

**Stage (e), less E1** (moved to d1): E2 editor 3 (R), E3 previews 2 (R), E4a and E4b tests 5 (R), E5 cut-over 2 (I),
E6 audio 1 (R): **13 pw raw** (R 11, I 2); *(second pass, R65)* 11 × 1.3 = 14.3, 2 × 2.5 = 5.0: **19.3 calibrated**
(band 18.3 to 21.3), est. (first pass: 17.2).

### 11.7 Totals, critical path, reserve, comparison

| Part | Person-weeks |
|---|---:|
| Proof stage | 9.4 |
| (a) plugin interface | 10.6 |
| (b) flat scene and extraction | 15.4 |
| (c) first passes in the core | 14.2 |
| (d) work packages | 62.5 |
| (e) work packages | 16.0 |
| **Task table total** | **128.1** |
| Reserve, named: wgpu fork fails, raw backend (4); PBR slot port overruns (5); dual maintenance of ADR 0821 gaps in both renderers (5); wgpu rebases, Tint/naga differences (3); Android WebGPU findings (2); kernel declarations at the top of D8's range (2) | 21 (about 16 %) |
| **With reserve** | **about 149** |

**Not in the total (priced in §11.8):** the worker, a deferred base pass, frame pacing, the ECS's transform arrays in core memory, and the native host. **The owner's answers (ADR 0828, 2026-12-23):** frame pacing is in scope, not an option; the worker build is decided after the proof, and pacing as designed needs it, so the expected total with both is about 136 pw (128.1 + 5.6 + 1.5 to 2) before the reserve; the ECS option is not taken; deferred is decided when stage (d) starts.

**Critical path** (serial chain): proof P1 → P2 → P3 → P4a → P4b → P5 → P6 → P7c → P9 (29 days, 5.8 weeks); (b) B2 → B6a → B6b → B7 (21 days, 4.2 weeks); (c) C1 → C2 → C3 → C6 → C7a → C7b (32 days, 6.4 weeks);
(d) D1 → D2 → D3 → D4 → D5a, D5b (15.5 weeks), then D10 and D11 (about 5 weeks); (e) E4 and E5 (7 weeks). 5.8 + 4.2 + 6.4 + 15.5 + 5 + 7 = 43.9 weeks, plus about 4 weeks of gate runs and owner decisions: **about 48 weeks** with enough people that nothing else is on the path; stage (a) runs beside the proof and (b), and the rest runs beside the chain.
At 128.1 to 149 person-weeks that is about 2.7 to 3.1 people for 11 months. One person with agents: 2.5 to 2.9 years.

**Against the reviewers.** Premise challenger: 45 to 80 pw. Senior review: 75 to 114 pw. My 128.1 pw (149 with reserve) is above both, for the reasons of the first draft (the shader half of the plugin contract, the parity list, the raw-GPU kernels, the environment decode and previews, the tests) and, since round 2, the material library and the user-shader compatibility package. If every (d) and (e) package comes in at 70 % of its estimate, the total is about 106 pw. I do not see a basis for the low end of either range: stage (d) alone is 24 packages sized at 1 to 3.5 weeks against lines I counted.

#### 11.7.1 Totals after the proof (revised 2026-12, ADR 0831)

The table above is the first plan's. **A note on its sum:** the coordinator's brief and some summaries give 127.9 pw;
the table's own rows add to 128.1 (9.4 + 10.6 + 15.4 + 14.2 + 62.5 + 16.0), which is the figure used here.

*(Revised 2026-12, ADR 0831; second pass, R65.)* Every calibrated figure below is an estimate on estimates: R × 1.3,
I × 2.5 (band 2.0 to 3.75, R69), M × 1.75, over the raw days, which are kept so that a reader can apply other factors. The
first pass's figures (R 1.2, I 2.0 with 1.5 to 3, M 1.5) stand beside them.

| Part | First plan, pw | Raw pw now (R / I / M) | Arithmetic (pw) | Calibrated pw now (band) | First pass: raw, calibrated | What changed |
|---|---:|---|---|---:|---|---|
| Proof stage | 9.4 | done | | done (about 17.8 actual, est., §11.2) | done, 17.4 | built |
| (a) plugin interface | 10.6 | 10.6 (10.6 / 0 / 0) | 13.78 | **13.8** | 10.6, 12.7 | nothing; factor |
| (b) flat scene and extraction | 15.4 | 17.0 (14.2 / 1.6 / 1.2) | 18.46 + 4.0 + 2.1 | **24.6** (23.8 to 26.2) | 17.0, 23.2 | B17 to B22 new; B6a, B7 smaller (§11.4); classes of B8, B10, B20 |
| (c) c1 depth group's shadow passes | 14.2 (whole (c)) | 18.2 (8.2 / 6.2 / 3.8) | 10.66 + 15.5 + 6.65 | **32.8** (29.7 to 39.0) | 18.2, 27.5 | the group call, cache, local maps, the proof's open items, measurements (§11.5); C9 to I |
| (c) c2 geometry pass | | 7.4 (2.2 / 4.0 / 1.2) | 2.86 + 10.0 + 2.1 | **15.0** (13.0 to 19.0) | 7.2, 11.6 | moved forward from (d) (OD-3 (a)), C28 to C30; C29's bias day; C30 to I |
| (d) d1 to d4 | 62.5 | 72.7 (51.3 / 18.8 / 2.6) | 66.69 + 47.0 + 4.55 | **118.2** (108.8 to 137.0) | 72.2, 102.2 | groups: 5.2 moved to (c), E1 and VSM raster in, 10.9 new (§11.6.1); D23 +0.3, D30 0.2 |
| (w) worker build | option 5.6, pacing 1.5 to 2 | 6.8 (2.0 / 3.0 / 1.8) | 2.6 + 7.5 + 3.15 | **13.3** (11.8 to 16.3) | 6.2, 10.2 | in scope (ADR 0831); part in (b); W10 |
| (e) less E1 | 16.0 | 13.0 (11.0 / 2.0 / 0) | 14.3 + 5.0 | **19.3** (18.3 to 21.3) | 13.0, 17.2 | E1 to d1 |
| **Remaining** | **118.7** (128.1 less the proof) | **145.7** (99.5 / 35.6 / 10.6) | 129.35 + 89.0 + 18.55 | **236.9** (219.1 to 281.4) | **144.4, 204.5** (187 to 240) | |
| Reserve, named (below) | 21 | | | 28 | 28 | |
| **Remaining with reserve** | **about 140** | | | **about 265** | about 232 | |

How the bands are formed: the R and M parts are the same at both ends; the I part is taken at 2.0 and at 3.5. Over the
whole remainder: 129.35 + 35.6 × 2.0 + 18.55 = 219.1 and 129.35 + 35.6 × 3.75 + 18.55 = 281.4 (the band's top is the proof's higher I reading, R69). Raw, the second pass adds
1.3 pw (C29 +0.2, D23 +0.3, D30 +0.2, W10 +0.6). On the first plan's basis (the proof's 9.4 as planned), the whole is
**155.1 pw raw against 128.1**, or against about 136 with the worker and pacing that ADR 0828 put in scope. The overall
calibration factor on what remains is **1.63** (236.9 / 145.7; first pass 1.42).

**Reserve, named (28 pw, about 12 % of the calibrated remainder):** wgpu fork fails, raw backend (4); PBR slot port
overruns beyond the R factor (3, was 5, the factor now carries part of it); dual maintenance of ADR 0821's gaps in both
renderers (5); wgpu rebases, Tint and naga differences (3); Android WebGPU findings (2); kernel declarations at the top
of D8's range (2); **new:** *(second pass, R60)* depth across renderers reaches the ladder's lower rungs at C29 or per
kind in d2: kinds left to Babylon lower c2's held share, or, at worst, plain static batches fail with the bias and the
geometry pass waits for the colour pass (3); the hand-over's GPU cost grows with the group (C23 finds no remedy) and
rows ship off (2); WebGPU on `OffscreenCanvas` behaves differently under WebView2 (2); the core as host with Babylon as
guest in d1 needs more of the patch than D23 holds (2).

**Critical path, the pure dependency chain** (*revised second pass, R65, R60, R68:* calibrated weeks at R 1.3, I 2.5,
M 1.75, people enough that nothing waits for a person; est.; each link shows raw days × factor):
- (b) B2 → B6a → B6b → B7 → B14: (5 + 3 + 5) × 1.3 + 5 × 2.5 + 3 × 1.75 = 16.9 + 12.5 + 5.25 = 34.65 days, **6.9**
  (C1, C2, C3, C4a and C5 run beside it; they need P7a and B20, not B7).
- c1 after B7: C17 and C7a beside each other → C20 → C22 → C11a: 6 × 2.5 + 3 × 2.5 + 2 × 1.75 + 3 × 1.75 = 15 + 7.5 +
  3.5 + 5.25 = 31.25 days, **6.3**.
- c2: **C28 → C7b → C30 → C11b**, with **C29 beside C7b from c2's start and finished before C7b's last step** (R60):
  3 × 1.75 + 7 × 2.5 + 3 × 2.5 + 3 × 1.75 = 5.25 + 17.5 + 7.5 + 5.25 = 35.5 days, **7.1**. C29 takes 5 × 2.5 = 12.5 days
  against C7b's 17.5, so it ends before C7b's last step at the central factor and also at 3.5 (17.5 against 24.5); C28,
  the per-row go or no-go, now heads the chain (R68); C30 follows C7b because its test asserts the colour pass's source
  on frames where the geometry pass is on (C6, C15, C16 beside, from c1).
- d1: D30 → D23 → gate: 0.2 × 1.75 + 2.8 × 2.5 + 0.6 × 1.75 = 0.35 + 7.0 + 1.05, **8.4** (D1, D11a, E1 built beside from
  c2 on).
- d2: the I packages D14, D17a, D24 beside each other → gate: 2 × 2.5 + 1.05, **6.05** (D2, D5a, D6 beside from c1's
  composer on).
- d3: D25 → D28 → gate: 2.5 + 2.5 + 1.05, **6.05**.
- d4: D29 → gate: 5.0 + 1.05, **6.05** (the colour packages ported beside, on the core's own test frames).
- (e) E4 → E5: 5 × 1.3 + 2 × 2.5 = 6.5 + 5.0, **11.5**, with (w)'s last part (W2 → W6′ → W7′: 4 × 2.5 + 3 × 1.75 +
  3 × 1.75 = 20.5 days, 4.1 weeks) beside it.

**Sum 6.9 + 6.3 + 7.1 + 8.4 + 6.05 + 6.05 + 6.05 + 11.5 = about 58.3 weeks, plus about 2 weeks of owner decisions
between steps: about 60 weeks** (est.; band with I at 2.0 and 3.75: about 50.5 and 77.8 weeks before the decisions; the
first pass: 47.1, about 49; the first plan: 48). The chain is 38 raw days of R, 78 of I and 27 of M, so it is
dominated by I links and lengthens most with that factor. It holds only if (d)'s R packages are built beside it, which
takes four to five people during (d).

**The staffing chain** (second pass, est.). 236.9 calibrated pw over three people is about **79 weeks**, work-bound, not
chain-bound (first pass: 68); with the reserve (264.9), about **88 weeks** (first pass: 77). Four people: about 59
weeks, 66 with the reserve, which is about the dependency chain's 60: four people reach the chain. Five people are held
by the chain at about 60 weeks (47 work-bound). Person-weeks here measure work; the proof was built in two calendar days
with agents (the build log's dates), and no calendar factor for agents is derived from that. **Which total the plan is
held to is the owner's (M11)**; this section says only what the design's estimate is (R65).

### 11.8 Options, priced separately (not in the total; the owner's answers are in ADR 0828)

| Option | Price | What it is |
|---|---|---|
| **Worker build, both transports** (R11) | **28 days = 5.6 pw** | `packet_pack`/`packet_apply` generated from the column descriptors and the page-side store (5); the page-side module for `plan_views` and queries (5); WebGPU canvas and UI texture transfer in the worker (5); live queries over the staging store and editor picking (3); T1 shared memory and the host headers for web, Tauri and Android (4); test matrix for both transports (5); measurement (1). It moves the page thread toward the architecture's worker figure (`architecture.md` §7); plugin inputs do not arrive a frame late (they run page-side). The first draft's shared-memory-only design was 4.6 pw. |
| **Deferred base pass** | **8 pw (6 to 10), est.** | G-buffer layout and resolve pass (2); the PBR template split into a base pass and a lighting resolve, over the surface/lighting slot split (2.5); per-light slots as resolve-pass slots (1); forward kept for transmissive, transparent, hair, skin (1.5); many-lights, clusters and GI wiring (1); tier tests and captures (1). The slot contract already carries the split (§6.3), which is why it is smaller than the first draft's 8 to 12. Supersedes ADR 0779. |
| **Frame pacing (gap 30)**: **in scope** (owner, ADR 0828) | **1.5 to 2 pw (est.)** with the worker build; page build 2 to 3 pw, outcome uncertain | `maxFramesInFlight` and `FrameDone` are in the ABI either way; the policy and its tests are the price (`architecture.md` §7.4). |
| **ECS transforms in the core's memory** | **25 days = 5.0 pw** | §11.9. |
| **Native host** | 10 to 20 pw (est.) | waits on ADR 0541; the `HostVTable` fields, a windowing and file layer, native CI. |

*(Revised 2026-12, ADR 0831.)* The worker build and frame pacing are no longer options: they are stage (w) (§11.6.1)
and part of (b) (B16 to B18). Options left, with the owner's open decisions that carry a cost
([contracts-revision-architect.md](contracts-revision-architect.md) OD-n; my costs in
[contracts-revision-engineer.md](contracts-revision-engineer.md); *second pass:* the merged list is M1 to M12 of
[review-revision-architect.md](review-revision-architect.md)): T1 shared memory beside T2 (M5 (b), +4 days raw, R:
1.04 pw calibrated at R65's factor, est.; first pass 0.96); interim pacing in the page build before (w) (M4 (b), 2 to 3
pw, outcome uncertain); a core-only frame per World before d4 (M8 (b), about 2 to 3 pw, est.); the geometry pass left to
(d) (M3 (b): c2's 15.0 calibrated pw, est., first pass 11.6, move to d2, which then grows by the same amount less C28's
measurement, 1.05 pw); the deferred base pass, the ECS option and the native host as above.

### 11.9 Option: the ECS's transform arrays live in the core's memory (priced for the owner; ADR 0545's original plan; touches ECS storage, ADR 0012)
**Where the transforms live today** (`src/engine/core/World.ts`): `tPos` `Float64Array` (3 a node, since ADR 0786), `tRot` `Float32Array` (4), `tScl` `Float32Array` (3), `tWorld` `Float64Array` (16, composed on demand), a private `tWorld32` `Float32Array` (16, written when a world
matrix is computed and returned by `worldMatrix`), `worldDirty`, `tVersion` and the `_moved` change log (16,384 entries, read by the visibility stage and the distance field's feed). `grow()` reallocates every array, and `Transform._rebind()` re-points the facades' `Vector3.view` arrays; 15 other places read `tPos`, `tRot`, `tScl` or `tWorld` directly.
Behind the option the writer's per-frame copy of each changed `LocalToWorld` into `Drawable.world` goes (the ECS wrote the same numbers a moment earlier), and so does the second dirty log.

| ID | Task | Files | Days |
|---|---|---|---:|
| X1 | A `TransformStore` seam in `World`: the arrays come from a store (plain JS arrays by default; core memory when a core exists); ADR 0012 amendment record | `core/World.ts`, `core/Transform.ts`, `docs/decisions/` | 4 |
| X2 | The core's `Transform` table, indexed by entity index: `pos` f64×3 (cold), `rot`, `scl` (dirty), `world32` f32×16 origin-relative (**hot**/dirty), `version` (hot); `computeWorld` writes the origin-relative f32 matrix straight into it | `render-abi`, `core/World.ts` | 5 |
| X3 | Rebase in the core: keep `world64` in the table so the core subtracts a new origin itself (SIMD, f64×2), instead of a TS pass over every node (ADR 0786) | `render-core`, `core/renderOrigin.ts` | 3 |
| X4 | Drawables reference the entity (`Drawable.world` becomes `entity`: 296 B → 236 B a row; the hot set is unchanged); the core reads `Transform.world32[entity]`; `prevWorld` copied for rows in the transform log | `render-core/scene` | 4 |
| X5 | `_moved` and `tVersion` replaced by the table's mask and log; the visibility feed and distance field read a facade over the log | `core/World.ts`, `visibility/`, `distanceField` | 4 |
| X6 | Growth: every `MAY_GROW` call detaches the ECS's views too, so `World` re-acquires and rebinds its live `Transform` facades in the same `acquire()` that follows the call (rare after warm-up: the core reserves ahead); headless and test builds keep the JS-array store; World, Transform and physics-sync tests over both | `core/*`, tests | 4 |
| X7 | Worker: the packet carries the changed Transform rows exactly as it carries drawable rows; measurement of the writer saving and of rebase | `render/core/*`, harness | 1 |
| | **Total** | | **25 = 5.0 pw** |

**What it changes in the ABI:** a new `Transform` table (entity-indexed, so no handle: the ECS's own index and generation); `Drawable.world` replaced by `entity`; the `TRANSFORM` dirty group moves to the `Transform` table; `ABI_VERSION` changes; a `rebase_origin` export. **What it risks:** the ECS and the core now share one memory and one growth event (X6), and
ECS code that holds a `Float64Array` view across a core call breaks silently if the check is missed (the dev assert of §4.4 covers the render side, not the ECS's). **What it buys, honestly:** the writer's copy of 16 floats per changed row (SM measured 0.55 ms to write 100,000 changed rows, so at Night City's scale it is well under 0.3 ms, est.; the saving is larger at a world rebase,
when every matrix changes), and the cache and locality gain of transforms that are already where the loops read them. It does not remove `computeWorld`'s own work, which stays in TypeScript.

### 11.10 What changed from 120.4 pw, and why
| Line | Was | Now | Why |
|---|---:|---:|---|
| Proof | 48 d (9.6 pw) | 47 d (9.4 pw) | R15: reuse and narrower scope (P1, P3, P4a, P4b, P4c, P7a, P7c, −1 each = −7); P4c +2 (the virtual shadow maps' caster table, found in verification); P8 +1 (frame pacing measured, ADR 0828); P2b +2 (shared F4); scalar/SIMD arm in P6 +1; P7b cascades for VSM pages 0 (VSM raster to C7a); P8 both transports 0 |
| (a) | 52 d (10.4) | 53 d (10.6) | A11 +1: the `half` column and shading-model id in the slot contract (R8) |
| (b) | 67 d (13.4) | 77 d (15.4) | B3 parity +3 (8 d, R21); B7 +2 (re-point buffers, R17); B8 −1 (copy, not link, R13); B10 +1 (live queries, R10); B15 +2 (handle supply, R7); B16 +3 (`plan_views`, R11) |
| (c) | 65 d (13.0) | 71 d (14.2) | C2 +2 (inject tasks into `BabylonFrame`, `executeSeam`); C13 +2 (public records, R23); C14 +2 (NEON and the C header) |
| (d) | 58 pw | 62.5 pw | D2 +0.5 (slot split); D21 +3 (material library, R21); D22 +1 (user shaders, R8). D8 stays 6 on the data-declared basis (R20) |
| (e) | 16 pw | 16 pw | – |
| Total | 120.4 | **128.1** | +7.7 |
| Reserve | 19 | 21 | +2 for the kernel range |
| Worker option | 4.6 | 5.6 | both transports, page-side module |
| Deferred option | 8 to 12 | 6 to 10 (8) | the slot split is already in the contract |
The architect estimated +3 to +5 pw net; mine is +7.7, because (b) is wider than they counted (issue 6 of my review: three drawing modes) and two packages (materials, user shaders) were in nobody's plan. It stays inside the reserve.

#### 11.10.1 What changed from 128.1 pw after the proof, and why (revised 2026-12, ADR 0831)

| Line | Was, pw | Now, raw pw | Why |
|---|---:|---:|---|
| Proof | 9.4 | done; about 17.4 actual (est.) | about 20 follow-up tasks the plan did not hold, mostly where the core met Babylon's frame (P5, P7b) and in measurement (§11.2) |
| (a) | 10.6 | 10.6 | – |
| (b) | 15.4 | 17.0 | +11 days: packet merge (B17) and the page-side module's build (B18) brought forward with the worker; per-row defaults (B19, OD-1); the import slot release (B20, the proof's open item); the instanced casters' defect (B21); the device-sharing check (B22). −3 days: what the proof built (B6a, B7) |
| (c) | 14.2 | 25.4 | the group call instead of seams (C2 +1); the cascade cache and Babylon's split shadow tasks (C17); local maps with per-face masks (C7a +1, its VSM raster to d3); the proof's open items as tasks (C22 to C24); measurements of the groups (C21, C28); placement and isolation (C20, C26); the geometry pass brought forward from (d) with its surface template, material columns, depth equality and one visibility answer (C7b +2, C15, C16, C29, C30); C13 narrowed |
| (d) | 62.5 | 72.2 | 5.2 moved into (c); E1 (3) and the VSM raster (1) moved in; new: the inverted seam (D23), static blocks and the rest in the core's depth passes (D24), buffer hand-over (D25), the slot boundary (D28), the colour cut-over (D29), four gate runs (2.4) |
| (w) | option 5.6 + pacing 1.5 to 2 | 6.2 | in scope (ADR 0831); packets and the page-side module moved to (b); T1 left to OD-5; restart, input forwarding, export and the pacing gate added |
| (e) | 16.0 | 13.0 | E1 to d1 |
| Remaining | 118.7 | 144.4 raw, **204.5 calibrated** (first pass; the second pass's figures are below) | +25.7 raw from the groups and the worker; the calibration (×1.42 overall, est.) from the proof's actuals |
| Reserve | 21 | 28 | four named risks of the groups and the worker added; the PBR overrun partly carried by the R factor |

**The second pass (2026-12-24, rulings R60 to R68): what changed and why.** Old and new side by side; every calibrated
figure is an estimate.

| Figure | Old plan (ADR 0828) | First pass (2026-12) | Second pass (now) | Why the second pass differs from the first |
|---|---:|---:|---:|---|
| Remaining, raw pw | 118.7 (of 128.1) | 144.4 | **145.7** | +1.3: C29's depth-bias day (R60), D23's redraw-frame tests and D30's measurement at d1's start (R67), W10, the test-frame job that keeps the worker's machinery passing through (d) (R66) |
| Factors | none (raw) | R 1.2 ("measured"), I 2.0 (1.5 to 3), M 1.5 | **R 1.3, I 2.5 (2.0 to 3.75, R69), M 1.75** | R65: the build log labels its human-day figures estimates, and my own per-chain figures give R 1.3, I 3.6, M 1.75; the first pass's I band (1.5 to 3) held neither of the proof's readings (3.4, 3.75); R65's 2.0 to 3.5 holds the first |
| Class changes | | | B8, B10 to R; B20, C9, C30 to I | R65 (RR-A6): net about zero raw days moved (9 days I→R, 8 R→I) |
| Remaining, calibrated pw | (118.7) | 204.5 (187 to 240) | **236.9 (219.1 to 281.4)** | +29.7 from the factors on the first pass's raw days (234.3 at R65's factors over the first pass's 144.4 raw pw with the class changes: 99.5 × 1.3 + 35.1 × 2.5 + 9.8 × 1.75), +2.6 from the added rows (C29 0.5, D23 0.75, D30 0.35, W10 1.05) |
| Reserve, named pw | 21 | 28 | **28** | unchanged; one line reworded to the depth ladder (R60) |
| With reserve | about 140 | about 232 | **about 265** | |
| Overall factor | | 1.42 | **1.63** | |
| Proof, actual (est.) | 9.4 planned | 87 days, 17.4 pw | **89 days, 17.8 pw** | R65: the parts add to 89 |
| Dependency chain, weeks | about 48 | 47.1 + 2 = about 49 | **58.3 + 2 = about 60** (50.5 to 77.8 before decisions) | the I links at 2.5 (B7, C17/C7a, C20, C7b, C30, D23, D14/D17a/D24, D25, D28, D29, E5), C28 at the head of c2 (R68), C30 on the chain after C7b now that it is I and asserts the source (R61), D30 at d1's start (R67); C29 beside C7b, before its last step (R60) |
| Three people, weeks | 2.7 to 3.1 people for 11 months | 68 (77 with reserve) | **79 (88 with reserve)** | the factors |
| Four people, weeks | | 52 to 55 | **about 59 (66)** | four now reach the chain |
| Worker's gain from building beside (d) | | 6.8 weeks | **1.6 to 6.8 by staffing** (R66; 2.0 to 8.6 at R65's factors, est.) | built from c2, not c1 (W1 needs C6); W3 after E1; the gain depends on who is free after d4 |
| Ships after d4 | | 3.4 weeks | **4.1 weeks** | W2 → W6′ → W7′ at R65's factors |
| c2's Night City Low figure (`architecture.md` §11.1) | 16.1 (as designed) | 14.1 | **14.5** (est.) | R61: the colour pass reads the core's lists from c2, so Low pays the adapter |

Beside the numbers, the second pass changed what the ABI says (§4.5 revision 7: `execute_group(group)`, `done` per
chain and decided before encoding, two diagnostics words not four, `seams_last_frame` as hand-over pairs; R62, R63), what
the tests assert (§10.6: the colour pass's source, not agreement; an encode-time partial and a lost device; the depth
ladder's rungs; a mirrored batch; a redraw frame between d1 and d2; §10.7: the early pacing check), and how every gate
words "no row slower" (§10.4: GPU time against the page thread's busy time with a 1 ms margin, and the drawn scale on
dynamic-resolution rows; R64).

Why the raw figure grows: a hand-over each way per group, rather than per pass, is cheaper to run (one seam measured
0.26 to 0.53 ms of CPU, `proof.md` §3) but dearer to build, because each group boundary needs Babylon's tasks split,
cleared and re-ordered around it (C17, C20, D23, D28, D29), and each group must pass the gates before the next starts.
Why the calibrated figure grows more: the proof shows that the tasks where the core meets Babylon's frame are the ones
that overran, and the groups plan is made largely of them (35.3 raw pw of class I in the first pass, 35.6 now). In the
first pass the dependency chain stayed near the first plan's (about 49 weeks against 48) and three people took about
68 weeks. *(Second pass, R65:)* at the architect's factors, which the design now takes as its central estimate, the
chain is about 60 weeks and three people take about 79 (the table above); the chain grows because most of its links
are I work, which the proof says is where estimates overrun.

## 12. Resolutions

Status: **taken**, **taken with changes**, or **rejected** (with the reason). Nothing of the architect's review or the rulings is rejected. "§" is a section of this file.

### 12.1 Rulings (`rulings.md`)
| Ruling | Status | Applied in |
|---|---|---|
| R1 frame calls | taken | §5.1 (`frame_begin(capacities)`, `plan` A0, `afterPlan`, `execute`, `execute_seam`), §5.2, §2.2 |
| R2 memory growth | taken | §4.4 (re-acquire after every export that calls wgpu or can allocate; the `MAY_GROW` list is generated), §5.1 classes |
| R3 one layout definition | taken (name `wire_columns!`) | §4.1, §7.1, tasks P2, P2b, C14 |
| R4 change protocol | taken | §3.1, §3.3 (`dirty` column), §3.7, P3 measures the writer |
| R5 results | taken | §3.6 |
| R6 handles | taken | §3.2 (every kind and owner; FIFO; retirement) |
| R7 handle supply | taken | §3.2 (supply), task B15 |
| R8 shader slots | taken | §6.3 (43 slots, `half` column, shading models, `GBufferCtx` lint), §6.7 (user names from the code), tasks A11, D2, D6, D22 |
| R9 surfaces | taken | §9, §5.1 (`scene_create`, `surface_create`), §3.2, task E3 |
| R10 queries | taken | §5.1 (live; bounds on demand), task B10 |
| R11 worker | taken | §3.7, §5.1 (`packet_*`), task P8, §11.8 |
| R12 asset memory | taken | §5.4, §3.3 (`residency`), task C8 |
| R13 linking | taken | §7.1, tasks P4c, B5, B8 |
| R14 device sharing | taken | §7.3, task P7a (2 days), C1 |
| R15 proof stage | taken | §11.2 (47 days, cascades as the seam pass, scalar and SIMD arm in P4a, P6, P7c) |
| R16 SIMD and layout | taken | §7.2, §3.3 (hot, dirty, cold and the loop for every column), §4.1 (heat and loops in the declaration, lint), tasks P2b, C14 |
| R17 stage (b)'s scope | taken | §11.4 heading, §11.1, tasks B3, B7 |
| R18 per-stage costs | taken | §11 intro cites `architecture.md`'s table; §11.7 prints no arithmetic and no 0.67 factor |
| R19 gates | taken | §10.4 |
| R20 kernels | taken | §11.6 (D8a to D8c; 6 pw, range 5 to 8) |
| R21 uncounted work | taken | D21 (material library), §11.1 (parity 8 days) |
| R22 conventions | taken | §3.3 (left-handed, +Y up, +Z forward, column-major, origin-relative f32) |
| R23 public API | taken | §1 (nothing before (c)), §5.4, task C13 |
| R24 labels | taken | §7.5, task C3 |
| R25 length | taken | §0 (duplication removed by pointing; nothing cut) |

### 12.2 The architect's issues 1 to 7, and their ten differences
| Item | Status | Where / how |
|---|---|---|
| Issue 1 (worker needs shared memory) | taken | §3.7: T2 packets by default, T1 where isolated; §11.8 |
| Issue 2 (CPU copies of texture bytes) | taken | §5.4: dropped after upload, re-fetched after a loss |
| Issue 3 (growth inside `execute`) | taken | §4.4 rule 2, §5.1 classes |
| Issue 4 (handle pool starvation) | taken | §3.2: `table_try_alloc` fallback, `scene_reserve`, B15 |
| Issue 5 (the seam pass shows no saving) | taken | P7b draws the main light's cascades; P7c measures before and after |
| Issue 6 (`setValue` looks up a string per call) | taken | `shader_layout` offsets cached per shader in TS (§5.1) |
| Issue 7 (state SIMD outright) | taken | §7.2 |
| Difference 1 (frame calls) | taken | §5.2 |
| Difference 2 (layout) | taken with changes | `wire_columns!`, not `wire_table!` (R3's name); §4.1 |
| Difference 3 (change protocol) | taken | §3.1 |
| Difference 4 (results) | taken with changes | two rings, fixed stride per record type (R5), not the 64-byte slot |
| Difference 5 (handles) | taken | §3.2 |
| Difference 6 (slots) | taken | §6.3 `half` column |
| Difference 7 (proof size) | taken | §11.2: 47 days (their 44.5, plus 2 for the virtual shadow maps' caster table and 1 for the pacing measurement) |
| Difference 8 (worker transport) | taken | §3.7, §11.8 (+1.0 pw for the page-side module, as they priced) |
| Difference 9 (budgets) | taken | §11 intro and §10.4 cite `architecture.md`; no arithmetic here |
| Difference 10 (totals) | taken with changes | §11.7, §11.10: +7.1 pw, not +3 to +5, reasons given there |

### 12.3 The architect's contract rows A1 to A26 (their table, "Contract status")
| # | Status | Where |
|---|---|---|
| A1 layout | taken with changes | §4.1 (`wire_columns!`; hashed `ABI_VERSION`) |
| A2 handles | taken | §3.2 (every kind listed with its owner; FIFO; retirement) |
| A3 calls | taken | §5.1, §5.2 (`plan` A0; `executeSeam`) |
| A4 store tables | taken | §3.3: row size corrected to 296 B (224 B was an addition error, explained there); probe and decal tables; named submesh ranges |
| A5 change protocol | taken | §3.1 (`fullResync`), §3.7 (packets) |
| A6 frame arena (was not met) | taken | §2.2 (`FrameArena`), §5.1 `arena_ptr` |
| A7 view planning | taken | §3.5, `plan_views` in `render-plan` |
| A8 rings | taken | §3.6 (error ring never overwritten; panic text in its 4 KiB buffer) |
| A9 queries | taken | §5.1 (live) |
| A10 assets | taken | §5.4 (kept, generated, re-fetchable), §3.3 `residency` |
| A11 device trait | taken | §7.1 (`render-device`: async pipelines polled, readback by poll, no `Promise`); import/export of textures and buffers in §5.5 |
| A12 host interface | taken | §5.3 (clock, log, panic buffer, external-image import) |
| A13 pipeline requests | taken | §6.5 (two a frame; modules de-duplicated by text hash; the watchdog is theirs, `architecture.md` §2.3) |
| A14 slots | taken | §6.3 |
| A15 plugin interface | taken | §2.2 (`afterPlan`; `prepareViews`/`fitView` stage (a) to (b) only) |
| A16 plugin passes | taken | §2.2 `PassSpec` |
| A17 stats | taken | §1 (optional fields, each with a record at (c)) |
| A18 device state | taken | §5.4 (`Graphics.deviceState`), C13 |
| A19 seam | taken | §5.5 (seam ids, order, identity check, the two Babylon checks) |
| A20 worker transport (was not met) | taken | §3.7 |
| A21 labels | taken | §7.5 (three-part label) |
| A22 constants (was not met) | taken | generated into `abi.generated.ts` from `render-abi` (§4.1), including the ring sizes and limits |
| A23 recording device | taken | §10.3 (unchanged) |
| A24 `CoreMemory.acquire` | taken | §4.4 |
| A25 palettes (was a conflict) | taken | B8 copies; linking only above 0.1 ms p50 (§7.1) |
| A26 conventions | taken (they changed theirs; mine was right) | §3.3 |

### 12.4 The architect's `E1` to `E22` list ("answered", "answered differently", "I will add")
| Contract | Status | Where |
|---|---|---|
| E1 threading | taken with changes | §3.7: view planning and queries page-side |
| E2 query staleness | taken with changes | §5.1: live queries; render-derived data at most one frame old |
| E3 phases | taken | §5.2 (after `beginFrame` the tables are read-only to features); the dev assert on empty logs after `plan` is in §3.1 |
| E4 plan summary fields | taken | §3.5 |
| E5 memory budget | taken | §4.4, §5.4 |
| E6 device, seam, loss | taken | §5.5, §7.3 |
| E7 pass declaration | taken | §2.2 `PassSpec` |
| E8, E20 bind groups, features and limits | taken | §6.5 (four groups, limits to confirm); the features-and-limits list is `architecture.md`'s |
| E9, E15, E16, E17, E18, E22 | taken (their sections answer) | §3.6, §5, §6.3, §9 |
| E10 gates | taken | §10.4 |
| E11 panic, restart | taken | §5.1, §5.4 |
| E12 conventions | taken | §3.3 |
| E13 linking | taken | §7.1 |
| E14 native host | taken (deferred to ADR 0541) | §5.3 |
| E19 dynamic resolution | taken | §3.5 (`FrameDone` GPU time, a frame late in the worker build) |
| E21 shader pack | taken | §6.1, §6.6 |
| "What my document must add" (simd128, scalar-against-SIMD arm, cascades with before/after, stage cost columns, A3, A26, queries, the two Babylon checks) | taken | §7.2, §11.2, §11 intro (cites the architecture's table), §5.1, §3.3, §5.5 |

### 12.5 Rulings R60 to R68 (revised 2026-12, ADR 0831; second pass)
| Ruling | Status | Applied in |
|---|---|---|
| R60 the depth ladder | taken | §10.2 (iv) (the five rungs), §10.6 (the bias case), C29 (acceptance, +1 day, beside C7b and before its last step), C7b (depends), §11.7.1 (chain, reserve line) |
| R61 one visibility answer by source | taken | C30 (the colour pass reads the core's lists on core-geometry frames; class I), §10.6 (the source asserted), B7 and B19 (the per-row default until c2 where c2 ships on) |
| R62 `done` and `STATUS_PARTIAL` at encode time, per chain | taken | §4.5 revision 7 (what `done` reports and cannot; `group_failures_total` to the host as `groupFailures`), §5.2, C2, C22, §10.6 (render-null partial case; a lost device through `GPUDevice.destroy()`) |
| R63 the host times the seam; hand-over pairs | taken | §4.5 revision 7 (`seam_encode_us_last_frame` removed; `execute_group(group)`; `seams_last_frame` pairs), §5.1, §5.2, §5.5, §10.4, §10.6, C2, C11a, D23; contracts CR-E3 and CR-E4 by dated notes |
| R64 the GPU gate | taken | §10.4 in `architecture.md` §11's words; B14, B19, C11a, §11.6.1's gate runs |
| R65 the calibration | taken | §11 (factors, basis, 89 days, classes), §11.2, §11.3 to §11.7.1 (raw and calibrated by class, bands, arithmetic), the chain, the staffing lines, §11.8, §11.10.1 |
| R66 stage (w) | taken | W1 (C6, c2, core-only test frame, CR-E6), W3 (E1), W4′ and §10.7 (the early pacing check), new W10 (the test-frame job), §11.6.1's order paragraph (1.6 to 6.8 weeks by staffing), B22 unchanged in (b) |
| R67 Babylon's cache path between d1 and d2 | taken | C17 (kept as the fallback through d2), D23 (+0.3 pw, the redraw-frame tests), new D30 (the measurement at d1's start), §10.6 |
| R68 the rest | taken | RR-A11 (C28 heads c2's chain), RR-A12 (C29's bias, C17's fallback, CR-E6 in C1 and W1, the host's failure count in C2; no winding task: `fda2cab40`), RR-A14 (§10.6's mirrored batch, bias and redraw cases; §10.7's W4′) |
