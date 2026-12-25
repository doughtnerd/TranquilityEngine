/**
 * @internal What a render feature drew, as the renderer's own steps read it (ADR 0276, ADR 0154), with drawables named by
 * handle (ADR 0827 §2.2: a `DrawnShape` holds a `DrawableId`, never a mesh object).
 */
import type { Component } from "../../core/Component";
import type { GameObject } from "../../core/GameObject";
import type { WarmMiss } from "../../scene/warmRecording";
import type { QuadBatch } from "../quadBatches";
import type { DrawnMaterial, RenderDiagnostics } from "../RenderSurface";
import type { DrawableId } from "./ids";

/**
 * What a feature drew for a node (ADR 0276): the editor's picking, framing, box selection and outlines, thumbnail
 * framing, sprite sizes and `RenderDiagnostics.drawn` read it.
 *
 * - `quad`: a drawable of its own that is a unit quad (-0.5..0.5 on X and Y at local z = 0) through its world matrix,
 *   both faces (a sprite's): picked as that plane, outlined flat.
 * - `meshes`: drawables of its own (a MeshRenderer's, a water surface's, a world-space UI canvas's plane): picked against
 *   their triangles, framed and outlined by their boxes.
 * - `quads`: quad batches it drew through the renderer's `QuadBatchHost` (a tile layer's chunks, ADR 0136), each picked
 *   at the place the batch reports (ADR 0445).
 * - `box`: a box with no drawable of its own (a decal projector's volume, ADR 0395): `matrix` is the column-major world
 *   matrix of the unit cube (-0.5..0.5). Framed and outlined by it; a feature reports it `pickable: false`.
 * - `polyline`: a line through world-space `points` (xyz, `closed` joining the last to the first), `halfWidth` wide on
 *   each side (a line or trail ribbon, ADR 0396): picked by screen distance to its segments.
 * - null: drawn inside a batch with no geometry of its own (a batched sprite): counted, not picked or framed.
 */
export type DrawnShape =
  | { readonly kind: "quad"; readonly drawable: DrawableId }
  | { readonly kind: "meshes"; readonly drawables: readonly DrawableId[] }
  | { readonly kind: "quads"; readonly batches: readonly QuadBatch[] }
  | { readonly kind: "box"; readonly matrix: ArrayLike<number> }
  | { readonly kind: "polyline"; readonly points: ArrayLike<number>; readonly halfWidth: number; readonly closed?: boolean };

/** A drawing as quad batches (`DrawnShape` `quads`). */
export type DrawnQuads = Extract<DrawnShape, { kind: "quads" }>;

/** Pick orders (`DrawnNode.order`) beside layered 2D content's (`sortingOrder`: sorting layer × 65536 + order in layer, ADR 0014, 0612). */
export const PICK_ORDER = {
  /** Depth-tested 3D content: below every layered 2D item, nearest first among themselves. */
  depthTested: -1e12,
} as const;

/** What every drawing reports beside its shape and pick order (`DrawnNode`). */
export interface DrawnCommon {
  /** The Component it drew (its node is the one picked, framed and outlined). */
  readonly component: Component;
  /**
   * False when a scene-view click reaches it another way: the UI core picks UI canvases and elements, by its own rules
   * (ADR 0117). It is still framed, box-selected, outlined and reported. Default true.
   */
  readonly pickable?: boolean;
  /** The materials it drew with, in the engine's terms (`RenderDiagnostics.drawn`); none when it has none to report. */
  readonly materials?: readonly DrawnMaterial[];
  /** A flat drawing's size in node units before the node's scale, once known (a sprite's, from its texture): what a collider fits. */
  readonly size?: readonly [number, number] | null;
}

/**
 * One node's drawing by a feature (ADR 0276). A node drawn by several Components or features has several. A drawing as
 * quad batches carries no pick order: each batch reports its own place (`QuadBatch.place`, ADR 0445).
 */
export type DrawnNode =
  | (DrawnCommon & {
      readonly shape: Exclude<DrawnShape, DrawnQuads> | null;
      /** Pick order, higher on top: layered 2D content its draw place, else a {@link PICK_ORDER}. Equal orders go nearest first. */
      readonly order: number;
    })
  | (DrawnCommon & { readonly shape: DrawnQuads; readonly order?: undefined });

/**
 * What a drawn object is (ADR 0080's variant report, ADR 0154 `describe`): words naming it, the node it belongs to (the
 * report names the prefab the node came from), else an asset to name.
 */
export interface DrawnDescription {
  what: string;
  node?: GameObject;
  asset?: string;
  /** The warm item that would have warmed it (ADR 0616 §3), recorded when the warm-up missed it. */
  warm?: WarmMiss;
}

/** The core diagnostics a built-in feature fills (the lighting rig's, the probes'), merged into `RenderSurface.diagnostics()`. */
export type FeatureState = Partial<Pick<RenderDiagnostics, "lighting" | "probes">>;
