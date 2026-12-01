/**
 * Sorting orders are whole numbers in Unity's 16-bit range (ADR 0657, 0662): a 2D draw's order in layer
 * (`render/sortOrder.ts`), a screen canvas's `sortOrder` (`ui/`), a decal batch's key. One rule for all of them, so a
 * value sorts, batches and draws at one place. Renderer-neutral and dependency-free.
 */

/** @internal The lowest sorting order that sorts apart; lower ones sort with it (ADR 0612). */
export const MIN_ORDER_IN_LAYER = -32768;
/** @internal The highest sorting order that sorts apart; higher ones sort with it (ADR 0612). */
export const MAX_ORDER_IN_LAYER = 32767;

/**
 * @internal `order` as the whole number it sorts at: rounded (`Math.round`: halves up, -1.5 → -1; ADR 0657), clamped to
 * `MIN_ORDER_IN_LAYER`..`MAX_ORDER_IN_LAYER`, NaN as 0, never -0.
 */
export function wholeOrder(order: number): number {
  return Number.isNaN(order) ? 0 : Math.max(MIN_ORDER_IN_LAYER, Math.min(Math.round(order), MAX_ORDER_IN_LAYER)) || 0; // `|| 0`: no -0
}
