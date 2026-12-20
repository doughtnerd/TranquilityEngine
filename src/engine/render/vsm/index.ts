/**
 * Virtual shadow maps (ADR 0782): the renderer-neutral core, raw WebGPU, no Babylon. Its port is `VirtualShadows`: the
 * Babylon side (`render/babylon/virtualShadowTask.ts`, `virtualShadowCasters.ts`, wave 2) gives it the frame's maps
 * (the sun's levels, the shadowed local lights), its casters and bins, and each view's depth; it records the marking,
 * the page management and the pair culling into the renderer's encoder, and leaves page lists, pairs and indirect
 * arguments in buffers for the raster and the projection (`raster.ts`, `project.ts`, wave 2). Internal: not public API.
 *
 * README — who owns which file (ADR 0782, Build plan; one writer each):
 *
 * | File | Owner | What |
 * |---|---|---|
 * | `index.ts` (this) | M4 lead | The port: `VirtualShadows` and the shapes it takes. Contract; changes go through the lead |
 * | `layout.ts`, test | M4 lead, then T2 | Every GPU record's words and the WGSL generated from them. Contract |
 * | `pageMath.ts`, test | M4 lead (signatures), T1 | Pure page math in TypeScript and its KSL mirror for the kernels |
 * | `rules.ts`, test | M4 lead, T3–T6 | Every kernel's decision rules in KSL (with `PAGE_MATH`), compiled into each kernel |
 * | `kernel.ts` | M4 lead | Bindings by name, `vsmKernel`, shared WGSL helpers, pipelines |
 * | `pool.ts`, `manage.ts`, test | T3 | The pool's layout and first contents; free stack, LRU, allocation, render and compose lists |
 * | `maps.ts`, test | T3 | The map table: sun levels snapped and scrolled, local lights' rows, release |
 * | `marking.ts` | T4 | Marking from a view's depth, coarse pages, local lights' tile masks |
 * | `casters.ts`, `invalidate.ts`, test | T5 | The caster table's uploads, dirty boxes, and the invalidation kernel |
 * | `cull.ts` | T6 | Pairs, bins and indirect arguments |
 * | `counters.ts` | T8 | Counter readback |
 * | `shadows.ts`, test | M4 lead | `createVirtualShadows`: composes the above behind this port (fake-device tests) |
 * | `raster.ts`, `project.ts`, `receiver.ts` | wave 2 (T11, T14, T15) | The raster, the projection, forward lookups |
 * | `clusterPairs.ts`, test | wave 5 (T25) | Cluster casters crossed with a view's pages (kernels in `cull.ts`), drawn by the raster |
 *
 * Elsewhere in wave 1: T7 `core/graphics.ts` (`virtualShadows`) and the tier inspector; T9
 * `render/lights/virtualShadowRules.ts` (the tier table and the slot rule).
 *
 * Handles (casters, bins, views) are plain numbers the port hands out and reuses once released, so a frame allocates
 * nothing. Every `set…` copies what it's given; callers may reuse their arrays and state objects.
 *
 * **A frame**, in the renderer's encoder: `setMaps` (the CPU's map rows), then `encodeFrame` once (uploads, the request
 * mask and counters cleared, invalidation, coarse pages), then per view after its geometry pass: `markView` (its pixels,
 * and its fog grid's froxels, ADR 0812), then
 * `encodeView` (allocation, render and compose lists, pairs, bins, arguments), then wave 2's raster and projection read
 * `buffers`. A later view's `encodeView` lists only pages no earlier view drew this frame.
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import type { BufferFactory, GpuBuffer } from "../gpuKernels/webgpu";
import type { VirtualShadowTier } from "../lights/virtualShadowRules";

export { createVirtualShadows } from "./shadows";

/** Fixed capacities beside the tier's (ADR 0782 §3–§4). Nothing grows past them: what doesn't fit is refused or counted. */
export interface VsmCapacities {
  /** Local lights with maps at once (each camera's slots together; a point light takes 6 maps). */
  readonly localLights: number;
  /** Caster rows. */
  readonly casters: number;
  /** Invalidation boxes a frame (two per still caster that changed, one per mover); past it the frame invalidates its maps whole. */
  readonly dirty: number;
  /** Bins (geometry, and material for cutouts). */
  readonly bins: number;
  /** Views a frame (cameras, the editor's scene view, probes). */
  readonly views: number;
  /** 8 × 8 tiles of the largest view's depth (its local lights' masks). */
  readonly tiles: number;
}

/** What `createVirtualShadows` takes. */
export interface VirtualShadowsOptions {
  /** The tier's settings (`virtualShadowTier`): pool sizes, pages a frame, pairs, stride, levels. */
  readonly tier: VirtualShadowTier;
  readonly capacities: VsmCapacities;
  /** Makes the buffers wave 2's draws bind (Babylon wraps them); default plain storage buffers on the device. */
  readonly factory?: BufferFactory;
  /**
   * The render origin (world metres) positions are relative to this frame (ADR 0786 §3.2); default the world origin.
   * When it moves, the caster rows move with it without invalidating, and the sun's levels stay anchored in the world.
   */
  readonly renderOrigin?: () => { readonly x: number; readonly y: number; readonly z: number };
}

/** A caster registered with `addCaster`. */
export type VsmCasterId = number;
/** A bin registered with `addBin`. */
export type VsmBinId = number;
/** A view registered with `addView`. */
export type VsmViewId = number;

/** A caster's state, as `setCaster` copies it (ADR 0782 §4's caster row). Matrices are column-major 4 × 4, model to world. */
export interface VsmCasterState {
  readonly world: ArrayLike<number>;
  /** Its world box (3 numbers each). */
  readonly boxMin: ArrayLike<number>;
  readonly boxMax: ArrayLike<number>;
  /** The bin its pairs go to. */
  readonly bin: VsmBinId;
  readonly casts: boolean;
  /** Drawn with its material's alpha test. */
  readonly cutout: boolean;
  /** 0741's mover rule (`render/lights/casterMotion.ts`, T10): drawn over cached pages each frame, never cached. */
  readonly mover: boolean;
  readonly mirrored: boolean;
  /** Not drawn this frame (a cutout whose material isn't ready). */
  readonly hidden: boolean;
  /** The feed's ids, for the raster (wave 2). A `material`/`version` change of a still caster invalidates its pages. */
  readonly geometry: number;
  readonly material: number;
  readonly version: number;
  /** The finest sun level it draws into (`sunLevelForTexel`); absent or 0: every level (ADR 0786 §2.4). */
  readonly minLevel?: number;
}

/** A bin's draw: the geometry's indexed range (wave 2 binds the geometry's buffers by bin). */
export interface VsmBinDraw {
  readonly indexCount: number;
  readonly firstIndex: number;
  readonly baseVertex: number;
}

/**
 * The sun, as `setMaps` takes it each frame. Each level keeps the light basis it was drawn with until the light turns
 * past its band, or jumps (`maps.ts`, ADR 0782 §1 "A turning sun"), and its own depth range from `bounds`.
 */
export interface VsmSunState {
  /** The way the light travels (3, world, unit). */
  readonly direction: ArrayLike<number>;
  /** The world box every caster lies in: min x, y, z, max x, y, z (empty when min > max). */
  readonly bounds: ArrayLike<number>;
  /** The light changed in a way a level can't keep (not a turn: those are the bands'): every level is drawn again. */
  readonly invalidate: boolean;
}

/** A shadowed local light (a slot of some camera), as `setMaps` takes it each frame. */
export interface VsmLocalState {
  /** The renderer's light id (its page tables are kept by id while it stays in `setMaps`). */
  readonly id: number;
  readonly kind: "spot" | "point";
  /** World position (3) and range. */
  readonly position: ArrayLike<number>;
  readonly range: number;
  /** World to clip of its map (16) or of each face in `cubeFace` order (96), column-major. */
  readonly toClip: ArrayLike<number>;
  /** Mip 0's texel per metre of clip w: `2 tan(angle / 2) / VIRTUAL_TEXELS` (a point face's angle is 90°). */
  readonly texel: number;
  /** The light moved, turned, or changed range or angle: every page of its maps is drawn again. */
  readonly invalidate: boolean;
  /** The Light's `shadowNormalBias`, metres, for forward lookups (`VirtualShadows.firstForwardLight`); 0 when absent. */
  readonly normalBias?: number;
}

/** The frame's virtual maps. */
export interface VsmMapsState {
  readonly sun: VsmSunState | null;
  /** The shadowed local lights this frame (`localCount` of them), at most `capacities.localLights`. */
  readonly locals: ArrayLike<VsmLocalState>;
  readonly localCount: number;
  /** `shadowDistance` (coarse pages: pages of the level `shadowDistance / 3.5` wide (`pageMath.ts`'s `coarseLevel`), marked whole around the camera). */
  readonly shadowDistance: number;
  /** The camera the sun's levels centre on (world position, 3). */
  readonly centre: ArrayLike<number>;
}

/** A local light in a view's slot, as `markView` takes it. */
export interface VsmViewSlot {
  /** Its light's id in this frame's `setMaps`. */
  readonly light: number;
  /** Its screen rectangle in the view's depth texels: x0, y0, x1, y1 (exclusive). */
  readonly rect: ArrayLike<number>;
  /** Its view-depth range. */
  readonly depthMin: number;
  readonly depthMax: number;
  /** SMRT's sphere radius in metres (`sourceRadius × shadowSoftness / 0.3`); 0: the hard filter (wave 4). */
  readonly softness: number;
  /** The Light's `shadowNormalBias`, metres. */
  readonly normalBias: number;
}

/** A texture view the marking reads (the geometry pass's linear view depth, `r32float`/`r16float`, `textureLoad`). */
export type VsmTextureView = unknown;

/** A view's state, as `markView` takes it each frame. */
export interface VsmViewState {
  /** The geometry pass's linear view depth (ADR 0109, 0759). */
  readonly depth: VsmTextureView;
  readonly depthWidth: number;
  readonly depthHeight: number;
  /** The internal viewport in depth texels: x, y, width, height (ADR 0780 §2.2). */
  readonly viewport: ArrayLike<number>;
  /** Forward space (view space, z the linear depth) to world (16, column-major). */
  readonly toWorld: ArrayLike<number>;
  /** Forward-space x and y from depth and ndc (4 each; `contactShadowMarch.ts`'s `csRayX`/`csRayY`). */
  readonly rayX: ArrayLike<number>;
  readonly rayY: ArrayLike<number>;
  /** The eye's world position (3). */
  readonly eye: ArrayLike<number>;
  /** A pixel's footprint is `z × footprint + footprintBase` (the upscaling mode's scale, ADR 0782 §2). */
  readonly footprint: number;
  readonly footprintBase: number;
  /** A depth at or past it is no surface. */
  readonly far: number;
  /** ADR 0710's smallest caster (radius over distance), 0 for none. */
  readonly minSize: number;
  /** The view's local lights by slot (`slotCount` of them, ≤ 16). */
  readonly slots: ArrayLike<VsmViewSlot>;
  readonly slotCount: number;
  /**
   * ADR 0812: the view's volumetric fog grid, whose froxels mark the sun's pages as its pixels do (Unreal's froxel
   * page marking), so the fog's shadow lookup reads pages as fine as its froxels; absent or null: no fog grid.
   */
  readonly froxels?: VsmFroxels | null;
}

/**
 * A view's volumetric fog grid (ADR 0812), as `volumetricGrid.ts` lays it: `columns` × `rows` froxels across the internal
 * viewport, `slices` deep from view depth `start` to `end` in Unreal's distribution with scale `distribution`
 * (`sliceDepth`). Marking takes each froxel column in front of the view's depth, every slice's near and far depth,
 * and requests the sun's page at the level of the froxel's width there (`vsmFroxelFootprint`); the fog's lookup asks
 * for the same level.
 */
export interface VsmFroxels {
  readonly columns: number;
  readonly rows: number;
  readonly slices: number;
  readonly start: number;
  readonly end: number;
  readonly distribution: number;
}

/** The buffers wave 2's raster and projection bind (`layout.ts`'s records). */
export interface VsmBuffers {
  /** `array<VsmPageEntry>`. */
  readonly pageTable: GpuBuffer;
  /** `array<VsmMap>`. */
  readonly maps: GpuBuffer;
  /** `array<VsmCaster>`. */
  readonly casters: GpuBuffer;
  /** `array<VsmList>` (`LISTS` order): each list's count and where its items start (`FIRST`). */
  readonly lists: GpuBuffer;
  /**
   * `array<VsmItem>`, every item list's region (`LIST.FIRST`): `RENDER` (pages cleared and drawn into the static pool,
   * coarsest first; instance `i` of the clear quads is its item `i`) and `COMPOSE` (pages copied into the composite
   * pool, movers drawn over; an entry's `COMPOSITE` is its index in that list).
   */
  readonly items: GpuBuffer;
  /** `array<VsmPair>` in bin order (bin `b`'s from `bins[b].start`; its draw's instance `i` is pair `start + i`). */
  readonly pairs: GpuBuffer;
  /** `array<VsmBin>`. */
  readonly bins: GpuBuffer;
  /** `array<VsmDrawArgs>`, one per bin (INDIRECT). */
  readonly drawArgs: GpuBuffer;
  /** `array<VsmQuadArgs>` (`QUADS` order: clear, compose; INDIRECT). */
  readonly quadArgs: GpuBuffer;
  /** `array<u32>`: each 8 × 8 tile's local-light slot mask, the last marked view's. */
  readonly tileMasks: GpuBuffer;
  /**
   * `array<VsmLight>`: each view's slots (`view × 16 + slot`), then the frame's local lights in `setMaps` order from
   * `VirtualShadows.firstForwardLight` (forward lookups, `receiver.ts`: position, range, first map, kind and normal bias
   * set; `FIRST_MAP` `NONE` for a light refused maps, and for rows past the frame's lights).
   */
  readonly lights: GpuBuffer;
  /**
   * `array<atomic<u32>>`: the frame's request mask, one bit per page-table entry (`kernel.ts`'s `REQUEST_WGSL`,
   * `vsmRequest(e)`; a local map's entries from its `VsmMap.table`, mip by `pageMath.ts`'s `MIP_START`). The port for
   * requests from outside the core (ADR 0783 §5b, T20: the many-lights sampling pass requests the pages its samples
   * read): such a pass may only set bits, for `view`'s lights, after `markView(view)` and before `encodeView(view)` on
   * the same encoder; `encodeView` reads and clears them.
   */
  readonly requests: GpuBuffer;
}

/**
 * A sun level as the CPU wrote it this frame (`VirtualShadows.sunLevel`, filled in place): where its pages are, for draws
 * the CPU places itself (ADR 0782 T26, `pageDraws.ts`). Light space is `toLight` (column-major, world to light: x and y
 * across in metres, z along the light); page (x, y) covers `[x, x + 1) × pageWidth` and `[y, y + 1) × pageWidth` there,
 * within half the window (`HALF_PAGES`) of the origin; depth is `(z − depthNear) / (depthFar − depthNear)`.
 */
export interface VsmSunLevel {
  /** Its row in the map table (`ITEM.MAP`). */
  map: number;
  /** Its first page-table entry (`MAP.TABLE`): a page's global entry (`ITEM.ENTRY`) is this plus its `sunEntry`. */
  table: number;
  level: number;
  originX: number;
  originY: number;
  depthNear: number;
  depthFar: number;
  readonly toLight: Float32Array;
}

/**
 * A local light's map (a spot light's, or one point face) as the CPU wrote it this frame (`VirtualShadows.localFace`,
 * filled in place), for draws the CPU places itself (ADR 0782 T26 for local maps, `pageDraws.ts`): page (x, y) of mip m
 * is global entry `table + localEntry(m, x, y)`, under ndc `ndcPage` of `toClip`'s projection.
 */
export interface VsmLocalFace {
  /** Its row in the map table (`ITEM.MAP`). */
  map: number;
  /** Its first page-table entry (`MAP.TABLE`). */
  table: number;
  /** Mip 0's texel per metre of clip w (`VsmLocalState.texel`). */
  texel: number;
  /** World to clip (column-major; depth 0 at `LOCAL_NEAR`, 1 at the range, w the distance along the face). */
  readonly toClip: Float32Array;
}

/** The frame's counters (ADR 0782 §8), read back a few frames late (zeros until they arrive). */
export interface VsmCounters {
  /** Page-table entries requested by marking, summed over the frame's views. */
  readonly requested: number;
  /** Static pages owned. */
  readonly resident: number;
  /** Pages given a static page this frame. */
  readonly allocated: number;
  /** Pages drawn into the static pool. */
  readonly drawn: number;
  /** Pages composed (copied and movers drawn). */
  readonly composed: number;
  /** Valid pages invalidated by boxes or maps. */
  readonly invalidated: number;
  /** Pages released: reclaimed by LRU or scrolled out of a level. */
  readonly evicted: number;
  /** Requested pages given no page (they read coarser). */
  readonly failures: number;
  readonly pairs: number;
  readonly pairsDropped: number;
  /** Pages to draw left for a later frame by `pagesPerFrame`. */
  readonly pending: number;
  /** The pool-pressure `lodBias` offset (wave 3). */
  readonly lodBias: number;
}

/**
 * One device's virtual shadow maps (ADR 0782): the port the Babylon side calls. The ADR's `setCasters` is the caster
 * handles below (`addCaster`, `setCaster`, `removeCaster`), so a still scene uploads nothing.
 */
export interface VirtualShadows {
  /** The kernels' compile errors, once compiled (empty when they compiled). */
  readonly compiled: Promise<string[]>;
  /** The device was lost: every call does nothing and the owner builds a new one. */
  readonly lost: boolean;

  /** A caster row (not casting until set). Null when the table is full. */
  addCaster(): VsmCasterId | null;
  /** Copies `state` into the caster's row; a still caster's change invalidates the pages under its old and new boxes. */
  setCaster(caster: VsmCasterId, state: VsmCasterState): void;
  /** Releases a caster; the pages under its box are invalidated. */
  removeCaster(caster: VsmCasterId): void;
  /**
   * A world box (min x, y, z, max x, y, z from `offset`) of something that casts but has no caster row (ADR 0782 T25:
   * cluster casters, drawn from the cluster pipeline's culling): `mover` false, a still one came, went or changed there,
   * so the pages under it are drawn again; `mover` true, a moving one stands there this frame, so they are composed. Taken
   * at the next `encodeFrame`, as rows' boxes are (past the dirty capacity, still boxes invalidate every map).
   */
  dirtyBox(box: ArrayLike<number>, offset: number, mover: boolean): void;
  /**
   * Sun level `index` (0 the first level, `tier.firstLevel`) as `setMaps` last wrote it, into `out`; false without a sun
   * (or past the last level).
   */
  sunLevel(index: number, out: VsmSunLevel): boolean;
  /**
   * Face `face` (0 for a spot light; 0–5 for a point light, `cubeFace` order) of local light `light`'s maps (a renderer
   * light id) as `setMaps` last wrote it, into `out`; false when it has no map this frame or no such face.
   */
  localFace(light: number, face: number, out: VsmLocalFace): boolean;

  /** A bin drawing `draw`. Null when full. */
  addBin(draw: VsmBinDraw): VsmBinId | null;
  removeBin(bin: VsmBinId): void;

  /** A view. Null when full. */
  addView(): VsmViewId | null;
  removeView(view: VsmViewId): void;

  /** The frame's maps (before `encodeFrame`). Lights missing from it lose their page tables. */
  setMaps(state: VsmMapsState): void;
  /** Once a frame before any view: uploads, request mask and counters cleared, invalidation, coarse pages. */
  encodeFrame(encoder: GpuEncoder): void;
  /** Records `view`'s marking from its depth (after its geometry pass). */
  markView(encoder: GpuEncoder, view: VsmViewId, state: VsmViewState): void;
  /** Records the page management and pair culling for what `view` (and earlier views) marked. */
  encodeView(encoder: GpuEncoder, view: VsmViewId): void;

  readonly buffers: VsmBuffers;
  /**
   * The row of `buffers.lights` holding `setMaps`' first local light for forward lookups (ADR 0782 §5 "Forward
   * lookups": blended draws and draws into a target of another size, which read no view's mask); light `i` of the
   * frame's `locals` is row `firstForwardLight + i`. Written by `encodeFrame`, view-independent.
   */
  readonly firstForwardLight: number;
  /** The byte offset in `buffers.drawArgs` of `bin`'s arguments. */
  argsOffset(bin: VsmBinId): number;
  /**
   * Local light `light`'s first map row in `buffers.maps` this frame (a spot light's map, a point light's face 0, its
   * other faces after it), or −1 when it has no map (after `setMaps`). ADR 0783 T20: the many-lights samples trace a
   * light's pages from this row.
   */
  localMap(light: number): number;
  /** The frame's latest counters (one object, updated in place). */
  counters(): VsmCounters;
  /**
   * The pool-pressure offset this frame adds to the tier's `lodBias` and `localLodBias` (ADR 0782 §3 step 4,
   * `pressure.ts`): what marking uses, and so what the projection and the receivers must use too.
   */
  readonly lodBias: number;

  dispose(): void;
}
