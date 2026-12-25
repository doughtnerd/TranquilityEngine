/**
 * @internal What a render feature sees of a view (ADR 0827, `api-and-models.md` §2.2): `ViewInfo` replaces the backend's
 * camera in every hook, and `ViewDrawing` names drawables by handle, never a mesh object.
 */
import type { CasterSize } from "../visibility/casterCulling";
import type { VisibilityResult, VisibilityView, ViewKey, ViewKind } from "../visibility/types";
import type { DrawableId, ViewId } from "./ids";

export type { CasterSize } from "../visibility/casterCulling";

/** A point or direction as three numbers (x, y, z). */
export type Vec3Tuple = [number, number, number];

/** Something items are appended to: an array, or a list refilled each frame. */
export interface Sink<T> {
  push(item: T): unknown;
}

/**
 * A read-only snapshot of a planned view. Replaces the backend's camera in hooks. Reused each frame: copy what you keep.
 * Matrices are column-major, left-handed, +Y up, +Z forward (ADR 0164); positions are render-origin relative (ADR 0786).
 */
export interface ViewInfo {
  readonly id: ViewId;
  /** The visibility stage's key for the view (`visibility/types.ts`): fade and hysteresis state follow it. */
  readonly key: ViewKey;
  readonly kind: ViewKind;
  /** The eye, render-origin relative (ADR 0786). */
  readonly position: Readonly<Vec3Tuple>;
  /** Projection × view, 16 numbers, column-major. */
  readonly viewProjection: Float32Array;
  /** The frustum's six planes as (a, b, c, d) each, 24 numbers: a point is inside where `a·x + b·y + c·z + d >= 0`. */
  readonly planes: Float32Array;
  readonly near: number;
  readonly far: number;
  /** Vertical field of view in radians; 0 for an orthographic view. */
  readonly fovY: number;
  /** Half the view's height in world units for an orthographic view; 0 for a perspective one. */
  readonly orthoHalfHeight: number;
  /** The size in pixels the frame draws this view at (`drawnSize.ts`, dynamic resolution included). */
  readonly drawnWidth: number;
  readonly drawnHeight: number;
}

/** A view the frame draws (ADR 0542 §3): a planned camera view or a probe capture, with its visibility-stage view and selection. */
export interface FeatureView {
  /** The planned view; null for a probe capture. */
  readonly view: ViewInfo | null;
  readonly visibility: VisibilityView;
  /** Its visibility result, or null when the World runs no visibility stage (no `LODGroup`). */
  readonly result: VisibilityResult | null;
}

/** What a feature draws in each view this frame (ADR 0542 §3 `prepareViews`). */
export interface ViewDrawing {
  /**
   * Whether a drawable is one it places in views itself: left out of every view's list unless `meshes` adds it. Decided
   * when it makes the drawable, before the next frame's views; the answer doesn't change while the drawable lives.
   */
  owns(d: DrawableId): boolean;
  /** Append what view `i` (in the order `prepareViews` got them) draws. */
  meshes(i: number, out: Sink<DrawableId>): void;
  /** Casters that stand for many, compacted per shadow cascade, or null. */
  readonly cascades: CascadeExpander | null;
}

/** Which casters a shadow list is for (ADR 0741): all, those that stand still, or those that moved lately or always do. */
export type Casters = "all" | "still" | "moving";

/** A plane as `CascadeExpander.begin` reads it: the inside is where `normal · p + d >= 0`. */
export interface ReachPlane {
  readonly normal: { readonly x: number; readonly y: number; readonly z: number };
  readonly d: number;
}

/**
 * Casters that stand for many (ADR 0542 §3), by handle. `begin` says which cascade `layer` of which caster list `list` is
 * drawn next, which casters it wants, and what reaches it; `expand` then gets each of the map's casters and, when it is one
 * of its own, appends what the cascade draws instead and returns true.
 */
export interface CascadeExpander {
  begin(list: number, layer: number, which: Casters, planes: readonly ReachPlane[], size: CasterSize | null, boxes: number[] | null, clustered: boolean): void;
  expand(caster: DrawableId, out: Sink<DrawableId>): boolean;
  /** Whether `expand` would take `caster`. */
  claims(caster: DrawableId): boolean;
  /** As `begin`, for a face of a point or spot light's map (ADR 0821 gap 23): its casters within `planes`, of any size. */
  beginReach(list: number, layer: number, which: Casters, planes: readonly ReachPlane[], clustered: boolean): void;
  /** Add to `out` the boxes (min x, y, z, max x, y, z) where still casters came, went or changed since the last call. */
  changes(out: Sink<number>): void;
  /** Add to `out` the boxes where its moving casters stand now. */
  movingBoxes(out: Sink<number>): void;
  /** A number that changes whenever which of `caster`'s instances cast through clusters changes (ADR 0781 §7). */
  clusterVersion(caster: DrawableId): number;
  /** Whether instance `instance` of `caster` (0 for one without instances) casts through clusters. */
  castsThroughClusters(caster: DrawableId, instance: number): boolean;
}
