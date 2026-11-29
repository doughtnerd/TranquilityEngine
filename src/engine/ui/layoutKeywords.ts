/**
 * ADR 0515: the keywords each flex layout property takes, in one place: the UI components offer them as their fields'
 * choices, and the UI core passes a value to the layout engine only when it's one of them (else the property's initial
 * value, ADR 0434).
 */
export const FLEX_DIRECTIONS: readonly string[] = ["row", "column", "row-reverse", "column-reverse"];
export const JUSTIFY_CONTENT: readonly string[] = ["flex-start", "center", "flex-end", "space-between", "space-around", "space-evenly"];
export const ALIGN_ITEMS: readonly string[] = ["flex-start", "center", "flex-end", "stretch", "baseline"];
export const ALIGN_SELF: readonly string[] = ["auto", ...ALIGN_ITEMS];
export const ALIGN_CONTENT: readonly string[] = ["flex-start", "center", "flex-end", "stretch", "space-between", "space-around", "space-evenly"];
export const FLEX_WRAPS: readonly string[] = ["nowrap", "wrap", "wrap-reverse"];

/** `v` when it's one of `allowed`, else `fallback`. */
export function oneOf(v: string | null | undefined, allowed: readonly string[], fallback: string): string {
  return typeof v === "string" && allowed.includes(v) ? v : fallback;
}
