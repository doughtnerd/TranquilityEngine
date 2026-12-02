/**
 * CSS filters on UI elements (ADR 0430): the filter fields every element has, as the steps that draw them. Pure and
 * renderer-neutral; not public API.
 *
 * Each filter function is a field, so transitions and keyframes animate them (ADR 0422 wave 4). They apply in one fixed
 * order, the order 0430 lists them: `blur`, `brightness`, `contrast`, `grayscale`, `hue-rotate`, `invert`, `opacity`,
 * `saturate`, `sepia`, then `drop-shadow`. A function at its initial value (blur 0, brightness 1…) is left out. As in
 * CSS, an element's filter applies to it and its descendants: the UI core composes an element's own steps with its
 * ancestors' (its own first, then its parent's), with lengths in canvas UI pixels through each filtering element's
 * transform, and the drawing layer draws that chain.
 */
import { Color } from "../core/math";
import type { UIFilterAmountKind, UIFilterStep } from "./draw/contract";

export type { UIFilterAmountKind, UIFilterStep } from "./draw/contract";
export { filterReach, filterText, transformFilterSteps } from "./draw/filterSteps";

/** The filter fields (every `UIElement` has them). */
export interface UIFilterFields {
  /** Gaussian blur, its standard deviation in UI pixels. */
  readonly filterBlur: number;
  readonly filterBrightness: number;
  readonly filterContrast: number;
  readonly filterGrayscale: number;
  /** Degrees. */
  readonly filterHueRotate: number;
  readonly filterInvert: number;
  readonly filterOpacity: number;
  readonly filterSaturate: number;
  readonly filterSepia: number;
  /** Null: no drop shadow. */
  readonly filterDropShadowColor: Color | null;
  readonly filterDropShadowOffsetX: number;
  readonly filterDropShadowOffsetY: number;
  readonly filterDropShadowBlur: number;
}

/** Each filter field's initial value (no effect). */
export const FILTER_DEFAULTS: Readonly<Record<keyof UIFilterFields, number | null>> = {
  filterBlur: 0,
  filterBrightness: 1,
  filterContrast: 1,
  filterGrayscale: 0,
  filterHueRotate: 0,
  filterInvert: 0,
  filterOpacity: 1,
  filterSaturate: 1,
  filterSepia: 0,
  filterDropShadowColor: null,
  filterDropShadowOffsetX: 0,
  filterDropShadowOffsetY: 0,
  filterDropShadowBlur: 0,
};

const AMOUNTS: readonly [UIFilterAmountKind, keyof UIFilterFields, number][] = [
  ["brightness", "filterBrightness", 1],
  ["contrast", "filterContrast", 1],
  ["grayscale", "filterGrayscale", 0],
];
const AMOUNTS_AFTER_HUE: readonly [UIFilterAmountKind, keyof UIFilterFields, number][] = [
  ["invert", "filterInvert", 0],
  ["opacity", "filterOpacity", 1],
  ["saturate", "filterSaturate", 1],
  ["sepia", "filterSepia", 0],
];

const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** An element's own filter as steps, in the fixed order, leaving out functions at their initial values. Empty: none. */
export function filterStepsOf(f: Partial<UIFilterFields>): UIFilterStep[] {
  return stepsOf(f as Record<string, unknown>, OWN_KEYS);
}

/** ADR 0432: an element's own `backdrop-filter` (its `backdrop…` fields) as steps, read in place as `filterStepsOf` reads the filter fields. */
export function backdropFilterStepsOf(c: object): UIFilterStep[] {
  return stepsOf(c as Record<string, unknown>, BACKDROP_KEYS);
}

/** The field each filter field is read from: itself, or its `backdrop…` field. */
type FilterKeys = Readonly<Record<keyof UIFilterFields, string>>;
const OWN_KEYS = Object.fromEntries(Object.keys(FILTER_DEFAULTS).map((k) => [k, k])) as FilterKeys;
const BACKDROP_KEYS = Object.fromEntries(Object.keys(FILTER_DEFAULTS).map((k) => [k, `backdrop${k.slice("filter".length)}`])) as FilterKeys;

/** Filter steps, in the fixed order, leaving out functions at their initial values, reading field `keys[name]` for each. */
function stepsOf(f: Record<string, unknown>, keys: FilterKeys): UIFilterStep[] {
  const out: UIFilterStep[] = [];
  const blur = Math.max(0, num(f[keys.filterBlur], 0));
  if (blur > 0) out.push({ kind: "blur", radius: blur });
  const amount = (list: typeof AMOUNTS) => {
    for (const [kind, field, initial] of list) {
      const v = Math.max(0, num(f[keys[field]], initial));
      if (v !== initial) out.push({ kind, amount: v });
    }
  };
  amount(AMOUNTS);
  const hue = num(f[keys.filterHueRotate], 0);
  if (hue % 360 !== 0) out.push({ kind: "hue-rotate", degrees: hue });
  amount(AMOUNTS_AFTER_HUE);
  const color = f[keys.filterDropShadowColor];
  if (color instanceof Color) out.push({ kind: "drop-shadow", x: num(f[keys.filterDropShadowOffsetX], 0), y: num(f[keys.filterDropShadowOffsetY], 0), blur: Math.max(0, num(f[keys.filterDropShadowBlur], 0)), color });
  return out;
}

