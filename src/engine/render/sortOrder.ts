/**
 * Draw order for 2D content (ADR 0014, 0612, 0657): a sorting layer's index × `ORDERS_PER_LAYER` + the order in that
 * layer, a whole number (rounded) clamped to `MIN_ORDER_IN_LAYER`..`MAX_ORDER_IN_LAYER` (Unity's 16-bit range), so a sorting layer always wins over an
 * order in layer, negative ones included. Renderer-neutral, shared by sprites and the quad-batch host (tiles, ADR 0136),
 * so tiles keep sorting with sprites whichever plugins are on (ADR 0140).
 */

/** @internal How far apart two sorting layers' draw orders sit (ADR 0612). */
export const ORDERS_PER_LAYER = 65536;
/** @internal The lowest order in layer that sorts apart; lower ones sort with it (ADR 0612). */
export const MIN_ORDER_IN_LAYER = -32768;
/** @internal The highest order in layer that sorts apart; higher ones sort with it (ADR 0612). */
export const MAX_ORDER_IN_LAYER = 32767;

/**
 * @internal The draw order of `order` in sorting layer `layer` of `layers` (bottom to top); an unknown layer counts as the
 * first, and `warn` is told. `order` is rounded to a whole number (`Math.round`: halves up, -1.5 → -1; ADR 0657), as
 * Unity's integer `sortingOrder`, so an offset into it (`withinOrder` < 0.5) never lifts it past the next order; then
 * clamped to the order-in-layer range (NaN: 0), so it never reaches another layer.
 */
export function sortingOrder(layers: readonly string[], layer: string, order: number, warn?: (layer: string) => void): number {
  let index = layers.indexOf(layer);
  if (index < 0) {
    warn?.(layer);
    index = 0;
  }
  const o = Number.isNaN(order) ? 0 : Math.max(MIN_ORDER_IN_LAYER, Math.min(Math.round(order), MAX_ORDER_IN_LAYER)) || 0; // `|| 0`: no -0
  return index * ORDERS_PER_LAYER + o;
}

/** @internal The warning for a sorting layer the project doesn't list (logged once per layer). */
export const unknownLayerMessage = (layer: string): string => `unknown sorting layer "${layer}"; add it to project settings render.sortingLayers.`;

/**
 * @internal How far into its draw order a 2D draw sits (ADR 0437, 0440): `within` in [0, 1) maps to [0, WITHIN_SPAN), so
 * draws of one order sort among themselves (painter's order of isometric and hexagonal tile chunks, heights in a
 * y-sorted layer) and stay below the next whole order.
 */
export const WITHIN_SPAN = 0.5;
/** @internal The offset into its draw order of a draw `within` its order ([0, 1), clamped; anything else: 0). */
export function withinOrder(within: number): number {
  return Number.isFinite(within) ? Math.max(0, Math.min(within, 0.999999)) * WITHIN_SPAN : 0;
}

/** World heights `ySortFraction` tells apart: linear over ±Y_SORT_RANGE units, clamped beyond. */
const Y_SORT_RANGE = 100_000;

/**
 * @internal A world height as a `within` for a y-sorted layer (ADR 0440): monotonic, higher y smaller (drawn earlier, so
 * lower things draw over it), in [0, 1); linear over ±100 000 units and clamped beyond. NaN counts as 0.
 */
export function ySortFraction(y: number): number {
  const h = Number.isNaN(y) ? 0 : y;
  const f = (Y_SORT_RANGE - h) / (2 * Y_SORT_RANGE);
  return f <= 0 ? 0 : Math.min(f, 0.999999);
}

/** The render settings y-sorting reads: the sorting layers and which of them are y-sorted (`render` of the project settings). */
export interface YSortSettings {
  readonly sortingLayers: readonly string[];
  readonly ySortedLayers?: readonly string[];
}

/**
 * @internal The one place that decides a 2D draw's `within` from its height (ADR 0440): `ySortFraction(y)` when `layer` is
 * y-sorted in `render` (`render.ySortedLayers`), else 0. `drawPlace` adds `withinOrder` of it to a draw order; quad
 * batches work it out themselves from the height they are given (`QuadBatch.setOrder`, ADR 0445).
 */
export function ySortWithin(render: YSortSettings, layer: string, y: number): number {
  return render.ySortedLayers?.includes(layer) ? ySortFraction(y) : 0;
}

/** @internal Whether `layer` is y-sorted in `render` (ADR 0440). */
export function isYSorted(render: YSortSettings, layer: string): boolean {
  return !!render.ySortedLayers?.includes(layer);
}

/**
 * @internal Where a 2D draw sorts among the draws of its own order (ADR 0437, 0440, 0445): `y`, its sort point's world
 * height, counts in a y-sorted layer; `within` ([0, 1), larger later) is an explicit sub-order, used where the height
 * doesn't count (an isometric tile layer's chunks in painter's order). Neither: the start of its order.
 */
export interface DrawSort {
  readonly y?: number;
  readonly within?: number;
}

/**
 * @internal A 2D draw's place (what `layeredQuads.ts` sets as `alphaIndex`, and what picking ranks by, ADR 0276): its draw
 * order (`sortingOrder`) plus its offset into that order: in a y-sorted layer its height's (`ySortWithin`, ADR 0440),
 * otherwise the explicit `within` (ADR 0437). `at` is a height alone or a {@link DrawSort}.
 */
export function drawPlace(render: YSortSettings, layer: string, order: number, at: number | DrawSort, warn?: (layer: string) => void): number {
  const sort = typeof at === "number" ? { y: at, within: undefined } : at;
  const within = sort.y !== undefined && isYSorted(render, layer) ? ySortFraction(sort.y) : (sort.within ?? 0);
  return sortingOrder(render.sortingLayers, layer, order, warn) + withinOrder(within);
}
