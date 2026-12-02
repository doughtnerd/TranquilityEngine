/**
 * ADR 0667: what a change to a UI component's field asks of the UI core, and when it happened. UI components' declared
 * fields are accessors (`@field(...) accessor`); a write that changes one stamps its component with the current change
 * count under one of three classes, and the core lays out, places or republishes only what was stamped since its last
 * sync. Not public API.
 *
 * - **layout** (the default): anything the layout engine or text measuring could read. A field missing from the lists
 *   below is layout, so a new field is never under-counted, only laid out more often than it needs.
 * - **place**: moves, fades, clips, scrolls or filters a box without changing its size or anyone else's: the transform,
 *   `opacity`, `visible`, the scroll offsets, filters and backdrop filters. The core places the element's subtree again.
 * - **paint**: only drawn, never read by layout or placement: colours (text runs carry theirs, so texts' runs are
 *   rebuilt), `willChange` (read when the results are published, every sync).
 */
export const UIChange = { Layout: 0, Place: 1, Paint: 2 } as const;
export type UIChange = (typeof UIChange)[keyof typeof UIChange];

const PLACE_FIELDS: ReadonlySet<string> = new Set([
  "opacity",
  "visible",
  "scrollX",
  "scrollY",
  "translateX",
  "translateY",
  "scaleX",
  "scaleY",
  "rotate",
  "transformOriginX",
  "transformOriginY",
  "transformMatrix",
  ...["Blur", "Brightness", "Contrast", "Grayscale", "HueRotate", "Invert", "Opacity", "Saturate", "Sepia", "DropShadowColor", "DropShadowOffsetX", "DropShadowOffsetY", "DropShadowBlur"].flatMap((f) => [`filter${f}`, `backdrop${f}`]),
]);

/** Fields only drawn. Colours other than the filters' drop shadows (placement reads those as filter steps). */
const PAINT_FIELDS: ReadonlySet<string> = new Set([
  "willChange",
  "accentColor",
  "backgroundColor",
  "borderColor",
  "boxShadowColor",
  "color",
  "focusColor",
  "hoverColor",
  "placeholderColor",
  "pressedColor",
  "scrollbarThumbColor",
  "scrollbarTrackColor",
  "selectionBackgroundColor",
  "selectionColor",
  "textOutlineColor",
  "textShadowColor",
]);

/** The class of change a write to `field` is (ADR 0667). */
export function uiChangeOf(field: string): UIChange {
  if (PLACE_FIELDS.has(field)) return UIChange.Place;
  if (PAINT_FIELDS.has(field)) return UIChange.Paint;
  return UIChange.Layout;
}

/** The fields named in the place and paint lists (the guard test checks each is a real field). */
export const CLASSIFIED_UI_FIELDS: readonly string[] = [...PLACE_FIELDS, ...PAINT_FIELDS];

let count = 0;

/** The next change count: every UI field change in every World takes one, so a core can tell "since my last sync". */
export function nextUIChange(): number {
  return ++count;
}

/** The last change count given out. */
export function lastUIChange(): number {
  return count;
}

/** What a UI component carries: the change count of its last change of each class (0: none since it was made). */
export interface UIChangeStamps {
  _layoutChanged: number;
  _placeChanged: number;
  _paintChanged: number;
}
