// The lens flare asset editor's logic (ADR 0785 §4.2): which rows an element shows for its type and distribution, and
// the edits the editor makes (add, remove, duplicate, move, set a value), as pure functions over `LensFlareAsset`. Every
// edit goes through the engine's own reader (`parseLensFlare`) so the limits the file format holds (sides 3-32, count
// 1-64, roundness and falloff 0-1…) are the engine's, never a second copy here. The Inspector view
// (`ui/LensFlareInspector.tsx`) renders these rows and calls these edits.
import {
  LENS_FLARE_DISTRIBUTIONS,
  LENS_FLARE_ELEMENT_TYPES,
  LENS_FLARE_LIMITS,
  defaultLensFlare,
  defaultLensFlareElement,
  formatLensFlare,
  lensFlareJSON,
  parseLensFlare,
  type LensFlareAsset,
  type LensFlareDistribution,
  type LensFlareElement,
  type LensFlareElementType,
} from "../engine/scene/lensFlare";
import type { AssetFormat } from "./contributions";

/** The `lensflare` asset kind's format (ADR 0233): what the document, a new file and the Inspector are made from. */
export const lensFlareFormat: AssetFormat<LensFlareAsset> = {
  parse(raw, path) {
    if (raw === undefined) return { value: { elements: [] }, problems: [] };
    const { flare, problems } = parseLensFlare(raw, path);
    return { value: flare, problems: problems.map((message) => ({ message })) };
  },
  format: formatLensFlare,
  empty: defaultLensFlare, // a new flare is the engine's default set (a glow, ghosts, a halo)
  writeDelay: 150,
};

/** One row of an element's card. */
export type LensFlareRow =
  | { readonly control: "number"; readonly key: NumberKey; readonly label: string; readonly hint: string; readonly step: number; readonly min?: number; readonly max?: number; readonly slider?: boolean }
  | { readonly control: "choice"; readonly key: "type" | "distribution"; readonly label: string; readonly hint: string; readonly options: readonly (readonly [string, string])[] }
  | { readonly control: "checkbox"; readonly key: "autoRotate" | "modulateByLightColor"; readonly label: string; readonly hint: string }
  | { readonly control: "color"; readonly key: "tint"; readonly label: string; readonly hint: string }
  | { readonly control: "texture"; readonly key: "texture"; readonly label: string; readonly hint: string }
  | { readonly control: "pair"; readonly key: "positionCurve" | "scaleCurve"; readonly label: string; readonly hint: string; readonly min: number; readonly max?: number; readonly step: number };

type NumberKey = "sides" | "roundness" | "intensity" | "scale" | "aspect" | "rotation" | "position" | "count" | "spread" | "seed" | "edgeFalloff";

/** The element types as the type select shows them. */
export const TYPE_LABELS: Readonly<Record<LensFlareElementType, string>> = { image: "Image", circle: "Circle", polygon: "Polygon", ring: "Ring" };
/** The distributions as their select shows them. */
export const DISTRIBUTION_LABELS: Readonly<Record<LensFlareDistribution, string>> = { uniform: "Uniform", random: "Random", curve: "Curve" };

const L = LENS_FLARE_LIMITS;
const typeOptions = LENS_FLARE_ELEMENT_TYPES.map((t) => [t, TYPE_LABELS[t]] as const);
const distributionOptions = LENS_FLARE_DISTRIBUTIONS.map((d) => [d, DISTRIBUTION_LABELS[d]] as const);

/**
 * Every row an element can show, in order, with the rule for when it shows (`shown`): `texture` for images only,
 * `sides` and `roundness` for polygons, `edgeFalloff` for the procedural shapes, `spread` and `distribution` once there
 * is more than one copy, `seed` for random, the curves for curve.
 */
const ROWS: readonly { row: LensFlareRow; shown?: (e: LensFlareElement) => boolean }[] = [
  { row: { control: "choice", key: "type", label: "Type", hint: "The element's shape: a texture, or a circle, polygon or ring drawn by the shader", options: typeOptions } },
  { row: { control: "texture", key: "texture", label: "Image", hint: "The texture drawn (an empty slot draws nothing)" }, shown: (e) => e.type === "image" },
  { row: { control: "number", key: "sides", label: "Sides", hint: `How many sides the polygon has, ${L.sidesMin} to ${L.sidesMax}`, step: 1, min: L.sidesMin, max: L.sidesMax }, shown: (e) => e.type === "polygon" },
  { row: { control: "number", key: "roundness", label: "Roundness", hint: "How round the polygon's corners are: 0 sharp, 1 a circle", step: 0.01, min: 0, max: 1, slider: true }, shown: (e) => e.type === "polygon" },
  { row: { control: "color", key: "tint", label: "Tint", hint: "Multiplies the element's colour" } },
  { row: { control: "number", key: "intensity", label: "Intensity", hint: "Multiplies the element's brightness", step: 0.05, min: 0 } },
  { row: { control: "number", key: "scale", label: "Scale", hint: "The element's size, as a share of the screen's height", step: 0.01, min: 0 } },
  { row: { control: "number", key: "aspect", label: "Aspect", hint: "Width over height", step: 0.05, min: 0.001 } },
  { row: { control: "number", key: "rotation", label: "Rotation", hint: "Degrees", step: 1 } },
  { row: { control: "checkbox", key: "autoRotate", label: "Auto rotate", hint: "Turns the element to face along the axis, on top of its rotation" } },
  { row: { control: "number", key: "position", label: "Position", hint: "Along the axis from the light through the screen's centre: 0 at the light, 1 at the centre, 2 mirrored", step: 0.05 } },
  { row: { control: "number", key: "count", label: "Count", hint: `Copies drawn, ${L.countMin} to ${L.countMax}`, step: 1, min: L.countMin, max: L.countMax } },
  { row: { control: "number", key: "spread", label: "Spread", hint: "How far along the axis the copies spread, in the same units as Position", step: 0.05 }, shown: (e) => e.count > 1 },
  { row: { control: "choice", key: "distribution", label: "Distribution", hint: "How the copies spread: evenly, at random offsets, or along the curves", options: distributionOptions }, shown: (e) => e.count > 1 },
  { row: { control: "number", key: "seed", label: "Seed", hint: "Seeds the random offsets", step: 1 }, shown: (e) => e.count > 1 && e.distribution === "random" },
  { row: { control: "pair", key: "positionCurve", label: "Position curve", hint: "Each copy's offset along Spread, first to last copy, 0 to 1", min: 0, max: 1, step: 0.05 }, shown: (e) => e.count > 1 && e.distribution === "curve" },
  { row: { control: "pair", key: "scaleCurve", label: "Scale curve", hint: "Each copy's size multiplier, first to last copy", min: 0, step: 0.05 }, shown: (e) => e.count > 1 && e.distribution === "curve" },
  { row: { control: "number", key: "edgeFalloff", label: "Edge falloff", hint: "The soft edge of a circle, polygon or ring, as a share of its radius: 0 hard, 1 fully soft", step: 0.01, min: 0, max: 1, slider: true }, shown: (e) => e.type !== "image" },
  { row: { control: "checkbox", key: "modulateByLightColor", label: "Use light colour", hint: "Multiplies by the light's colour" } },
];

/** The rows an element of this shape shows, in order. */
export function visibleRows(e: LensFlareElement): LensFlareRow[] {
  return ROWS.filter((r) => !r.shown || r.shown(e)).map((r) => r.row);
}

/** `element` as the file would hold it: every value held to the format's limits, by the engine's own reader. */
export function normalizeElement(element: LensFlareElement): LensFlareElement {
  return parseLensFlare(lensFlareJSON({ elements: [element] })).flare.elements[0]!;
}

const replaceAt = <T,>(list: readonly T[], i: number, item: T): T[] => list.map((x, j) => (j === i ? item : x));

/** The flare with element `index` changed by `patch` (held to the format's limits); the same flare when `index` is outside. */
export function patchElement(flare: LensFlareAsset, index: number, patch: Partial<LensFlareElement>): LensFlareAsset {
  const current = flare.elements[index];
  if (!current) return flare;
  return { elements: replaceAt(flare.elements, index, normalizeElement({ ...current, ...patch })) };
}

/** The flare with a new element of `type` (every field at its default) after the last; its index is `elements.length - 1`. */
export function addElement(flare: LensFlareAsset, type: LensFlareElementType): LensFlareAsset {
  return { elements: [...flare.elements, defaultLensFlareElement(type)] };
}

/** The flare without element `index`. */
export function removeElement(flare: LensFlareAsset, index: number): LensFlareAsset {
  return { elements: flare.elements.filter((_, i) => i !== index) };
}

/** The flare with a copy of element `index` right after it. */
export function duplicateElement(flare: LensFlareAsset, index: number): LensFlareAsset {
  const e = flare.elements[index];
  if (!e) return flare;
  const copy: LensFlareElement = { ...e, tint: e.tint.clone(), positionCurve: [...e.positionCurve], scaleCurve: [...e.scaleCurve] };
  return { elements: [...flare.elements.slice(0, index + 1), copy, ...flare.elements.slice(index + 1)] };
}

/** The flare with element `index` moved by `delta` places (elements draw in order); the same flare at either end. */
export function moveElement(flare: LensFlareAsset, index: number, delta: number): LensFlareAsset {
  const to = index + delta;
  if (index < 0 || index >= flare.elements.length || to < 0 || to >= flare.elements.length || delta === 0) return flare;
  const list = [...flare.elements];
  const [e] = list.splice(index, 1);
  list.splice(to, 0, e!);
  return { elements: list };
}

/** Whether two flares write the same file (an edit that changes nothing makes no undo step). */
export const sameLensFlare = (a: LensFlareAsset, b: LensFlareAsset): boolean => formatLensFlare(a) === formatLensFlare(b);

/** An element's line in the list: "Polygon x4 at 0.6". */
export function elementSummary(e: LensFlareElement): string {
  const copies = e.count > 1 ? ` x${e.count}` : "";
  return `${TYPE_LABELS[e.type]}${copies} at ${Math.round(e.position * 100) / 100}`;
}
