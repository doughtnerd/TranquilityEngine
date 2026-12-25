/**
 * @internal What the frame's plan tells features, and where they write what the core draws that is not a drawable
 * (ADR 0827, `api-and-models.md` §2.2 and §3.5; R1).
 *
 * `FrameArena` (A6): each record is a `wire_record!` (§4.1) written into a block the core reserved in `beginFrame`
 * (capacities from the host). The arena resets every frame, so a feature that stops writing stops drawing. No hook after
 * `plan()` writes a column of a table. `add` copies the record: a feature keeps one record object and refills it, so a
 * steady frame allocates nothing.
 */
import type { DecalBlend } from "../decals";
import type { LodVisibility } from "../visibility/types";
import type { LodGroupId, MaterialId, MeshId, TextureId, ViewId } from "./ids";
import type { ViewInfo } from "./view";

/** The frame's plan as `plan()` wrote it (§3.5): the header and the planned views. Reused each frame. */
export interface PlanSummary {
  readonly frame: number;
  /** The planned views, in plan order. */
  readonly views: readonly ViewInfo[];
  readonly drawCalls: number;
  readonly triangles: number;
  readonly instances: number;
  /** Pipelines asked for and not ready: draws that use them are skipped this frame (§6.5). */
  readonly pipelinesPending: number;
  /** `PLAN_FLAGS` bits (`memoryRefused`, `fullResyncDone`). */
  readonly flags: number;
  /** A LOD group's result this frame (`LODGroup.visibility`). */
  lodVisibility(group: LodGroupId): LodVisibility;
}

/** One quad the core draws in a sorted 2D queue (a sprite, a tile, a 2D light's volume). */
export interface QuadRecord {
  /** World matrix of the unit quad, 16 numbers, column-major, origin-relative. */
  matrix: ArrayLike<number>;
  /** Texture rectangle: u, v, width, height. */
  uvRect: ArrayLike<number>;
  /** Linear RGBA tint. */
  color: ArrayLike<number>;
  texture: TextureId;
  material: MaterialId;
  /** Its place in the layered 2D order (ADR 0450). */
  place: number;
  /** Camera layer (ADR 0129). */
  layer: number;
}

/** A range of a mesh a feature rewrites each frame (a line, a trail ribbon, ADR 0396). */
export interface DynamicMeshRecord {
  mesh: MeshId;
  material: MaterialId;
  /** World matrix, 16 numbers, column-major, origin-relative. */
  matrix: ArrayLike<number>;
  firstIndex: number;
  indexCount: number;
  layer: number;
}

/** A decal volume (§3.3's decal table, ADR 0395). */
export interface DecalVolumeRecord {
  /** The unit cube's world matrix, 16 numbers, column-major, origin-relative. */
  matrix: ArrayLike<number>;
  /** Atlas rectangle: u, v, width, height. */
  atlasRect: ArrayLike<number>;
  blend: DecalBlend;
  /** Its order among decals. */
  layer: number;
  fade: number;
  material: MaterialId;
  normalFade: number;
  layerMask: number;
}

/** One item of the screen layer (a UI canvas's texture). */
export interface LayerItem {
  texture: TextureId;
  /** Fractions of the canvas, x and width from the left, y and height from the top; null: all of it. */
  viewport: { x: number; y: number; width: number; height: number } | null;
  opacity: number;
}

/** A block of records of one kind. */
export interface ArenaList<R> {
  /** Copy `record` into the block; false when the block is full (counted, warned once). */
  add(record: Readonly<R>): boolean;
}

/** Where features write a frame's records (A6), between `plan()` and `execute()`. */
export interface FrameArena {
  readonly quads: ArenaList<QuadRecord>;
  readonly dynamicMeshes: ArenaList<DynamicMeshRecord>;
  readonly decals: ArenaList<DecalVolumeRecord>;
  /** Per-view values a shader contribution declared (§6.2 `viewValues`). */
  readonly viewValues: { set(view: ViewId, name: string, value: number | ArrayLike<number>): void };
  readonly screenLayer: ArenaList<LayerItem>;
}
