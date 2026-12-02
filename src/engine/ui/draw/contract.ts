/**
 * The UI draw contract (ADR 0505): what the renderer-neutral UI core (ADR 0076) gives a drawing backend, and what a
 * backend gives the core. The core lays out and routes (`UICore.ts`); a backend (`render/babylon/ui.ts`) draws what
 * `canvases()`, `elements()` and `paintOf()` report and never reads a UI component, the layout tree or the document
 * styles itself. Types only, depending on nothing but `core`; the pure helpers both sides share sit beside it in
 * `ui/draw/` (line breaking, affine maps, filter steps, gradient geometry, inline fonts). Nothing here is public API.
 *
 * The laid-out types are generic in the component handles they carry: `C` for elements, `K` for canvases. The core
 * fills them with its component classes (`uiCoreTypes.ts` names those instances); a backend sees only
 * `UIDrawnComponent`: something with a name, used as an identity.
 *
 * Coordinates:
 * - **UI pixels**: a canvas's own units. A screen canvas is `width × height` UI pixels (the canvas's CSS
 *   size divided by its scale); a world canvas is `referenceResolution`. Origin top-left, y down.
 * - **Canvas CSS pixels**: the drawing canvas's CSS pixels, origin top-left. A screen canvas maps UI
 *   pixel (x, y) to (x × scale, y × scale).
 * - **World canvases**: a plane centred on the canvas node, facing its +Z, `width × pixelSize` by
 *   `height × pixelSize` world units. UI pixel (x, y) is at local
 *   `((x − width / 2) × pixelSize, (height / 2 − y) × pixelSize, 0)`, then the node's world matrix.
 */
import type { Color, Vec3Like, Vector2 } from "../../core/math";
import type { World } from "../../core/World";

/** What a backend knows of a UI component: an identity with its node's name (its controls are named after it). */
export interface UIDrawnComponent {
  readonly owner: { readonly name: string };
}

// --- Geometry ------------------------------------------------------------------------------------

/** A rectangle in a canvas's UI pixels. */
export interface UIRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * A 2D affine map `[a, b, c, d, e, f]`, as Canvas2D's `setTransform` takes it: `x' = a·x + c·y + e`, `y' = b·x + d·y + f`.
 */
export type UIAffine = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

/** Four sides (top, right, bottom, left) of an edge property, in UI pixels. */
export type UIEdges = readonly [number, number, number, number];

/** Corner radii in CSS order: top-left, top-right, bottom-right, bottom-left. */
export type UICornerRadii = readonly [number, number, number, number];

// --- Filters (ADR 0430) --------------------------------------------------------------------------

/** A filter function with a factor. */
export type UIFilterAmountKind = "brightness" | "contrast" | "grayscale" | "invert" | "opacity" | "saturate" | "sepia";

/** One step of a filter chain. Lengths are in the units of whoever holds it (UI pixels from the core; texture pixels in drawing). */
export type UIFilterStep =
  | { readonly kind: "blur"; readonly radius: number }
  | { readonly kind: UIFilterAmountKind; readonly amount: number }
  | { readonly kind: "hue-rotate"; readonly degrees: number }
  | { readonly kind: "drop-shadow"; readonly x: number; readonly y: number; readonly blur: number; readonly color: Color };

// --- Background images (ADR 0422 wave 2) ---------------------------------------------------------

/** A gradient's colour stop: `offset` 0..1 along the gradient line (or out from the centre). */
export interface UIColorStop {
  readonly color: Color;
  readonly offset: number;
}

/**
 * A parsed `backgroundImage`: nothing, a texture (`url()`), a linear gradient at a CSS angle (degrees clockwise
 * from "to top", so 180 runs top to bottom), or a radial gradient (a circle at the centre reaching the corners).
 */
export type UIBackgroundImage =
  | { readonly kind: "none" }
  | { readonly kind: "url"; readonly path: string }
  | { readonly kind: "linear-gradient"; readonly angle: number; readonly stops: readonly UIColorStop[] }
  | { readonly kind: "radial-gradient"; readonly stops: readonly UIColorStop[] };

/** A box, in whatever pixels a gradient is drawn in. */
export interface PaintBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

// --- Text ----------------------------------------------------------------------------------------

export type UIKind = "canvas" | "panel" | "text" | "image" | "button" | "input"
  // ADR 0428: form elements.
  | "textarea" | "toggle" | "radio" | "slider" | "select" | "option" | "progress" | "meter" | "label" | "form"
  // ADR 0667: a `<canvas>` element, drawn by script through its 2D context.
  | "drawing";

/** How a text run wraps: at spaces (`UIText.wordBreak` `break-word`), at any character (`break-all`), or never (`keep-all`, input fields). */
export type UITextWrap = "word" | "anywhere" | "none";

/** ADR 0429: what an editable text being edited shows: a caret, or the selection's rectangles (one per line). */
export interface UIInlineEditing {
  readonly caret: { readonly x: number; readonly top: number; readonly height: number } | null;
  readonly selection: readonly { readonly x: number; readonly y: number; readonly width: number; readonly height: number }[];
}

/**
 * An element's resolved text (ADR 0271, `textRunOf` in `elementKinds.ts`): what the core measures and
 * the drawing layer draws, so the two can't disagree.
 */
export interface UITextRun<C = UIDrawnComponent> {
  readonly text: string;
  readonly fontSize: number;
  /** CSS font weight: a whole number from 1 to 1000 ("400", "700", "350"). */
  readonly fontWeight: string;
  /** CSS font family list. */
  readonly fontFamily: string;
  /** Line height as a multiple of the font size. */
  readonly lineHeight: number;
  readonly wrap: UITextWrap;
  /** The base direction it is drawn in: the current language's (ADR 0356 §5). */
  readonly direction: "ltr" | "rtl";
  /** Its alignment as an edge, `start`/`end` resolved for `direction`. */
  readonly align: "left" | "center" | "right" | "justify";
  /**
   * ADR 0429: the styled inline runs a text element holds (its inline child elements and the text between them), in
   * order, laid out together (`text/inlineLayout.ts`); `text` is then their text joined. Absent for plain text: one run in
   * the fields above, as before.
   */
  readonly runs?: readonly UIInlineRun<C>[];
  /** ADR 0432: its inline elements with padding, borders or margins (outer ones before those inside them). Absent: none. */
  readonly boxes?: readonly UIInlineBox<C>[];
  /** ADR 0429: `contenteditable`: whitespace is kept as typed (line breaks break lines) and the player edits the text. */
  readonly editable?: boolean;
}

/** ADR 0429: `vertical-align` keywords an inline run takes (`sub` and `super` are baseline shifts, folded into `shift`). */
export type UIVerticalAlign = "baseline" | "sub" | "super" | "middle" | "top" | "bottom" | "text-top" | "text-bottom";

/**
 * ADR 0429: one styled run of a text element: text in one style, a line break (`text` "\n", a `<br>`) or an inline image
 * (`text` U+FFFC, one character, so offsets into the joined text count it). Resolved by `textRunOf` from the element's
 * inline children, with whitespace collapsed across runs as HTML does (unless the text is editable).
 */
export interface UIInlineRun<C = UIDrawnComponent> {
  readonly text: string;
  readonly fontSize: number;
  /** CSS font weight ("400", "700"). */
  readonly fontWeight: string;
  readonly fontStyle: "normal" | "italic";
  /** CSS font family list. */
  readonly fontFamily: string;
  /** CSS colour text (`rgba(…)`); transparent for a run that's `visibility: hidden`. */
  readonly color: string;
  /** Lines drawn with the glyphs, space-separated (`underline`, `line-through`, `overline`), its inline ancestors' included; "" for none. */
  readonly decoration: string;
  /** CSS colour text painted behind its glyphs (its own or the nearest inline ancestor's `background-color`), or null. */
  readonly background: string | null;
  /** Its own `vertical-align` keyword other than a shift (`middle`, `top`…); `baseline` otherwise. */
  readonly verticalAlign: UIVerticalAlign;
  /** How far its baseline is raised (UI pixels; negative lowers it): `sub` and `super` on it and its inline ancestors. */
  readonly shift: number;
  /** An inline image: its texture and size in UI pixels; null for text. */
  readonly image: { readonly src: string; readonly width: number; readonly height: number } | null;
  /** The element events on it go to (hit-testing resolves to it): the nearest inline element, never a text piece. */
  readonly owner: C | null;
  /** The component whose `text` holds this run's text (what editing changes); null for line breaks and images. */
  readonly source: C | null;
  /** ADR 0432: `text-wrap-mode: nowrap`: no line breaks after its characters (only forced ones). Absent: it wraps. */
  readonly nowrap?: boolean;
  /** ADR 0432: its spaces at a line's end take room (`break-spaces`, or `pre` that doesn't wrap) rather than hanging past it. */
  readonly keepSpaces?: boolean;
  /**
   * ADR 0432: an atomic inline box (`display: inline-block`, a button, a form control, an SVG or media element inside a
   * text): `text` U+FFFC, `owner` the element, which is laid out in a Yoga tree of its own and drawn as itself. Its margin
   * box's size and its baseline down from that box's top, in UI pixels. Absent or null otherwise.
   */
  readonly atom?: UIInlineAtomSize | null;
}

/** ADR 0432: an atomic inline box's margin box size and its baseline (down from that box's top), in UI pixels. */
export interface UIInlineAtomSize {
  readonly width: number;
  readonly height: number;
  readonly baseline: number;
}

/**
 * ADR 0432: an inline element with padding, a border or margins (or a background with any of those), as CSS lays out an
 * inline box: its start side's margin, border and padding take room before its first run's text and its end side's after
 * its last run's; top and bottom ones are drawn but don't change the line's height. A box broken across lines is sliced:
 * each line's part has its start and end sides only where the box starts and ends.
 */
export interface UIInlineBox<C = UIDrawnComponent> {
  /** The element. */
  readonly owner: C;
  /** The runs inside it, `[first, last]` (indices into the text's runs). */
  readonly first: number;
  readonly last: number;
  /** Margins, borders and padding: `[start, end]` for margins (horizontal only, as CSS's inline boxes), `[top, right, bottom, left]` for the others. */
  readonly margin: readonly [number, number];
  readonly border: readonly [number, number, number, number];
  readonly padding: readonly [number, number, number, number];
  /** Its font size and baseline shift: its content area is its font's glyph box around its baseline. */
  readonly fontSize: number;
  readonly shift: number;
  /** CSS colours: its background (null: none) and border. */
  readonly background: string | null;
  readonly borderColor: string;
  /** Its corners' radius in UI pixels. */
  readonly radius: number;
}

/** One run's part of a line: drawn at `x` (from the content box's left), its baseline `baseline` down from the content box's top. */
export interface UIInlineFragment {
  /** Index of its run. */
  readonly run: number;
  /** Its part of the joined text, `[start, end)`. */
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly x: number;
  readonly width: number;
  readonly baseline: number;
  /** The box its glyphs (or its image, or its atomic box's margin box) fill: what its background paints and its decorations span. */
  readonly top: number;
  readonly height: number;
}

/** ADR 0432: one line's part of an inline box (`UITextRun.boxes[box]`): its border box, from the content box's corner. */
export interface UIInlineBoxPart {
  readonly box: number;
  readonly x: number;
  readonly width: number;
  readonly top: number;
  readonly height: number;
  /** Whether this part has the box's left side and its right side (a box broken across lines has its start side on its first line only, its end side on its last). */
  readonly left: boolean;
  readonly right: boolean;
}

/** One line: its fragments in visual order, and the part of the joined text it holds. */
export interface UIInlineLine {
  /** Its first character, the end of its content (trailing spaces excluded), and where the next line starts. */
  readonly start: number;
  readonly end: number;
  readonly next: number;
  readonly top: number;
  readonly height: number;
  /** Its baseline, down from the content box's top. */
  readonly baseline: number;
  /** Where its content starts and how wide it is, after alignment. */
  readonly x: number;
  readonly width: number;
  readonly fragments: readonly UIInlineFragment[];
  /** ADR 0432: its parts of inline boxes, outer boxes before the boxes inside them. Absent: none. */
  readonly boxes?: readonly UIInlineBoxPart[];
}

/** A paragraph of runs laid out (`text/inlineLayout.ts`): its lines, the widest line's width and the total height. */
export interface UIInlineLayout {
  readonly lines: readonly UIInlineLine[];
  readonly width: number;
  readonly height: number;
  /** The runs' text joined (inline objects as U+FFFC, line breaks as `\n`). */
  readonly text: string;
  /** Where the content box starts inside the element's border box (its padding and border), set by the UI core. */
  readonly inset?: { readonly x: number; readonly y: number };
}

/** A text run to measure, for Yoga's layout of text elements (direction and alignment don't change its size). */
export interface TextMeasureRequest extends Omit<UITextRun, "direction" | "align" | "runs" | "boxes" | "editable"> {
  /** Width available in UI pixels (Infinity when unbounded, and always for `wrap: "none"`); text wraps to it. */
  readonly maxWidth: number;
}

// --- What the core lays out ------------------------------------------------------------------------

/** A canvas as laid out in the last `sync`. */
export interface UILaidOutCanvas<K = UIDrawnComponent> {
  readonly comp: K;
  readonly mode: "screen" | "world";
  readonly sortOrder: number;
  /** Size in UI pixels. */
  readonly width: number;
  readonly height: number;
  /** Screen canvases: canvas CSS pixels per UI pixel. World canvases: 1. */
  readonly scale: number;
  /** World canvases: UI pixels to world units. Screen canvases: 1. */
  readonly pixelSize: number;
  /** World canvases: the canvas node's world matrix (16 numbers, column-major). Screen canvases: null. */
  readonly worldMatrix: Float32Array | null;
  /** Active and enabled. */
  readonly visible: boolean;
}

/** ADR 0427: one scrollbar as drawn, in its canvas's UI pixels in layout space (the scroller's transform applies to it). */
export interface UIScrollbar {
  readonly track: UIRect;
  readonly thumb: UIRect;
}

/**
 * ADR 0427: a clipping element's scroll state at the last layout. Lengths in UI pixels; the padding box is the area its
 * content scrolls in (`clientWidth`/`clientHeight`), the content's extent the union of its children's margin boxes plus
 * its end padding (`scrollWidth`/`scrollHeight`, at least the padding box).
 */
export interface UIScrollInfo<C = UIDrawnComponent> {
  /** Its scroll offset after clamping (what's drawn). */
  readonly x: number;
  readonly y: number;
  /**
   * The offsets' range. An axis scrolling from its start has `min` 0 and `max` how far the content reaches past the
   * padding box; ADR 0432: one scrolling from its end (`row-reverse`/`column-reverse`, `direction: rtl`) has `max` 0
   * and a negative `min`, as CSSOM's `scrollLeft`/`scrollTop` there.
   */
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly scrollWidth: number;
  readonly scrollHeight: number;
  /** Whether the player scrolls the axis (`overflow` `auto` or `scroll` on it); a `hidden` axis scrolls only by script. */
  readonly userX: boolean;
  readonly userY: boolean;
  /** The padding box in layout space (canvas UI pixels before transforms). */
  readonly client: UIRect;
  /** The scrollbars shown (null: none on that axis). */
  readonly barX: UIScrollbar | null;
  readonly barY: UIScrollbar | null;
  /** ADR 0432: its scroll snapping (`scroll-snap-type` and its descendants' snap areas); null when it doesn't snap. */
  readonly snap: UIScrollSnap<C> | null;
}

/** ADR 0432: one snap area's snap positions (scroll offsets, unclamped; null: it doesn't snap on that axis). */
export interface UIScrollSnapArea<C = UIDrawnComponent> {
  readonly comp: C;
  readonly x: number | null;
  readonly y: number | null;
  /** `scroll-snap-stop: always`. */
  readonly stop: boolean;
  /** Its snap area (border box plus `scroll-margin`) in content space: where it is at scroll offset 0, from the padding box's corner. */
  readonly area: UIRect;
}

/** ADR 0432: a scroller's snapping at the last layout. */
export interface UIScrollSnap<C = UIDrawnComponent> {
  /** The axes it snaps on. */
  readonly x: boolean;
  readonly y: boolean;
  readonly mandatory: boolean;
  /** Its snapport (the padding box inset by `scroll-padding`), relative to the padding box's corner. */
  readonly port: UIRect;
  readonly areas: readonly UIScrollSnapArea<C>[];
}

/** An element (not a canvas) as laid out in the last `sync`. */
export interface UILaidOutElement<C = UIDrawnComponent, K = UIDrawnComponent> {
  readonly comp: C;
  readonly kind: Exclude<UIKind, "canvas">;
  readonly canvas: K;
  /** Its box in its canvas's UI pixels: border box, top-left origin. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /**
   * Draw order within its canvas (ADR 0422): parents before children, then siblings by `zIndex` and document order;
   * an element with a non-zero `zIndex` or an `overflow` other than `visible` draws its descendants right after itself. The pointer
   * goes to the highest first.
   */
  readonly order: number;
  /**
   * The overlap of every `overflow: hidden` ancestor's padding box, in layout space (before transforms); null when none
   * clips it. With transforms (ADR 0422 wave 3), each clip moves with its clipper: `bounds` is what's drawn.
   */
  readonly clip: UIRect | null;
  /** Its nearest `overflow: hidden` ancestor (the drawing layer draws it inside that one's clip), or null. */
  readonly clipper: C | null;
  /** With `overflow` other than `visible` (`hidden`, or scrolling, ADR 0427): its padding box (inside its border), which its descendants are clipped to; else null. */
  readonly childClip: UIRect | null;
  /** Drawn: active and enabled, `visible`, and every ancestor element too. */
  readonly visible: boolean;
  /** `opacity` times every ancestor's. */
  readonly opacity: number;
  /** Text and input field elements: the text run the core measured, which the drawing layer draws. Null for other kinds. */
  readonly text: UITextRun<C> | null;
  /**
   * ADR 0429: a text element with inline runs: its lines and their fragments, laid out at its content width, positions in
   * UI pixels from its content box's corner (`inset`), which the drawing layer draws as they are. Null or absent otherwise.
   */
  readonly inline?: UIInlineLayout | null;
  /** ADR 0429: an editable text the player is editing: its caret (null while a selection shows) and selection, in `inline`'s coordinates. */
  readonly editing?: UIInlineEditing | null;
  /**
   * ADR 0422 wave 3: where it's drawn, as a map from its laid-out box (the fields above) to canvas UI pixels: its
   * ancestors' transforms and its own (`transform2d.ts`). Null when nothing transforms it.
   */
  readonly transform: UIAffine | null;
  /** The axis-aligned bounds of what's drawn of it, in canvas UI pixels: its box transformed, cut down by its clips. Its box when nothing transforms or clips it. */
  readonly bounds: UIRect;
  /**
   * ADR 0427: `bounds` cut down only by clips that don't scroll (`overflow: hidden` on both axes), so navigation can find an
   * element scrolled out of view and scroll it back. The same as `bounds` when no scrolling element clips it.
   */
  readonly reach: UIRect;
  /** ADR 0427: with `overflow` other than `visible`: its scroll state; else null. */
  readonly scroll: UIScrollInfo<C> | null;
  /**
   * ADR 0430: the CSS filter drawn over it (`filters.ts`): its own steps, then each ancestor's, nearest first, as a
   * filter applies to an element's subtree; lengths in canvas UI pixels through each filtering element's transform.
   * Null or absent: none.
   */
  readonly filter?: readonly UIFilterStep[] | null;
  /**
   * ADR 0432: its `backdrop-filter` (`filters.ts` steps, its own, lengths in canvas UI pixels through its transform): what's
   * drawn behind it within its border box (and rounded corners), filtered, under its background. Null or absent: none.
   */
  readonly backdrop?: readonly UIFilterStep[] | null;
  /**
   * ADR 0428: what a form element draws over its own box (a checkbox's fill and mark, a slider's track, fill and thumb,
   * a progress bar's fill, a select's arrow), in its box's frame; null for other elements and when there's nothing.
   */
  readonly parts: readonly UIPart[] | null;
  /**
   * ADR 0666: the element whose layer it draws in: itself when its `will-change` isn't `auto`, else the nearest such
   * ancestor's; null or absent: its canvas's base texture.
   */
  readonly layer?: C | null;
}

/**
 * ADR 0428: one part of a form element, a filled rectangle in its border box's frame (origin its top-left corner, UI
 * pixels): `rotate` (degrees, clockwise about its centre) turns it, so strokes such as a check mark are thin rectangles.
 * `color` is RGBA in 0..1.
 */
export interface UIPart {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly color: readonly [number, number, number, number];
  readonly radius: number;
  readonly rotate: number;
  /** ADR 0432 (part pseudo-elements): a border inside its edge, `width` UI pixels; absent: none. */
  readonly border?: { readonly width: number; readonly color: readonly [number, number, number, number] };
  /** ADR 0432: a box shadow (offset and blur in UI pixels); absent: none. */
  readonly shadow?: { readonly color: readonly [number, number, number, number]; readonly x: number; readonly y: number; readonly blur: number };
}

// --- What an element looks like (ADR 0505) ---------------------------------------------------------

/** A shadow in UI pixels (null colour: none). */
export interface UIShadowPaint {
  readonly color: Color | null;
  readonly x: number;
  readonly y: number;
  readonly blur: number;
}

/** What every element's paint has: how its clip and backdrop are rounded, and its scrollbars' colours. */
interface UIPaintCommon {
  /** Its corners' radii (`radii`, resolved per corner), zeros for an element without a box (text, images). */
  readonly radii: UICornerRadii;
  /** The radius its child clip is rounded by: its `borderRadius` less its widest border side, 0 without a box. */
  readonly clipRadius: number;
  /** ADR 0427: `scrollbar-color`, null where unset (the backend's defaults). */
  readonly scrollbarThumb: Color | null;
  readonly scrollbarTrack: Color | null;
}

/** A parsed `backgroundImage` with the text it came from; `image` null and `problem` set when it doesn't parse. */
export interface UIBackgroundImagePaint {
  readonly value: string;
  readonly image: UIBackgroundImage | null;
  readonly problem: string | null;
}

/** A box (a panel, a button, a form control): its fill, border, shadow and background image, focus and hover applied. */
export interface UIBoxPaint extends UIPaintCommon {
  readonly kind: "box";
  /** Its fill after hover, press and navigation focus (ADR 0340), or null. */
  readonly background: Color | null;
  /** Its border's colour (a focused control's focus colour, ADR 0428) and widths. */
  readonly borderColor: Color;
  readonly borderEdges: UIEdges;
  readonly shadow: UIShadowPaint;
  readonly backgroundImage: UIBackgroundImagePaint;
  /** Input fields, selects and text areas: their text's look (ADR 0428); null for other boxes. */
  readonly field: UIFieldPaint | null;
}

/** An input field's, a select's or a text area's text: its colour, padding, and the field's own state. */
export interface UIFieldPaint {
  /** The text's colour (and the caret's). */
  readonly color: Color;
  readonly padding: UIEdges;
  /** A text area: lines from the top, scrolled. */
  readonly area: boolean;
  /** An input field's state (a text area's too); null for a select. */
  readonly input: {
    /** Its value isn't empty (else the run is its placeholder). */
    readonly hasValue: boolean;
    readonly placeholderColor: Color;
    /** ADR 0432: `::placeholder`'s `font-style` isn't normal. */
    readonly placeholderItalic: boolean;
    /** Being typed in (the core's `caretOf` and `selectionOf` answer for it). */
    readonly typing: boolean;
    /** ADR 0432: `::selection`'s colours; null where unset. */
    readonly selectionColor: Color | null;
    readonly selectionBackground: Color | null;
  } | null;
}

/** A text element: its glyphs' colour, outline and shadow, its box's background and border, `::selection`'s colours. */
export interface UITextPaint extends UIPaintCommon {
  readonly kind: "text";
  readonly color: Color;
  readonly outlineColor: Color | null;
  readonly outlineWidth: number;
  readonly shadow: UIShadowPaint;
  readonly background: Color | null;
  readonly borderColor: Color | null;
  readonly borderEdges: UIEdges;
  readonly borderRadius: number;
  readonly selectionColor: Color | null;
  readonly selectionBackground: Color | null;
}

/** How an image fills its box: stretched, whole, or cropped to fill. */
export type UIImageFit = "cover" | "contain" | "fill";

/** An image element's texture reference. */
export interface UIImagePaint extends UIPaintCommon {
  readonly kind: "image";
  readonly image: string;
  readonly fit: UIImageFit;
}

/** ADR 0430: an inline SVG: its markup and `currentColor`. */
export interface UISvgPaint extends UIPaintCommon {
  readonly kind: "svg";
  readonly markup: string;
  readonly color: Color;
  readonly fit: UIImageFit;
}

/** ADR 0430: what a backend reads of a video's media element to draw its frame. */
export interface UIVideoFrameSource {
  readonly readyState?: number;
  readonly videoWidth?: number;
  readonly videoHeight?: number;
  readonly currentTime: number;
  readonly paused: boolean;
}

/** ADR 0430: a video: its media element (null until it has one). */
export interface UIVideoPaint extends UIPaintCommon {
  readonly kind: "video";
  readonly media: UIVideoFrameSource | null;
  readonly fit: UIImageFit;
}

/**
 * ADR 0667: one call a `<canvas>` element's 2D context recorded, replayed in order onto a Canvas2D-like context in the
 * drawing's own pixels (`UIDrawingPaint.width × height`, origin top-left). Colours and fonts are CSS text; angles are
 * radians; `drawImage`'s `image` is a project texture (`asset:images/…`), drawn at the picture's size when `width` is null.
 */
export type UICanvasCommand =
  | { readonly op: "fillStyle" | "strokeStyle" | "font"; readonly value: string }
  | { readonly op: "textAlign"; readonly value: UICanvasTextAlign }
  | { readonly op: "textBaseline"; readonly value: UICanvasTextBaseline }
  | { readonly op: "lineWidth" | "globalAlpha"; readonly value: number }
  | { readonly op: "save" | "restore" | "beginPath" | "closePath" | "fill" | "stroke" }
  | { readonly op: "translate" | "scale" | "moveTo" | "lineTo"; readonly x: number; readonly y: number }
  | { readonly op: "rotate"; readonly angle: number }
  | { readonly op: "setTransform"; readonly matrix: UIAffine }
  | { readonly op: "clearRect" | "fillRect" | "strokeRect" | "rect"; readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  | { readonly op: "arc"; readonly x: number; readonly y: number; readonly radius: number; readonly startAngle: number; readonly endAngle: number; readonly counterclockwise: boolean }
  | { readonly op: "fillText"; readonly text: string; readonly x: number; readonly y: number; readonly maxWidth: number | null }
  | { readonly op: "drawImage"; readonly image: string; readonly x: number; readonly y: number; readonly width: number | null; readonly height: number | null };

/** ADR 0667: Canvas2D's `textAlign` values. */
export type UICanvasTextAlign = "start" | "end" | "left" | "right" | "center";
/** ADR 0667: Canvas2D's `textBaseline` values. */
export type UICanvasTextBaseline = "top" | "hanging" | "middle" | "alphabetic" | "ideographic" | "bottom";

/**
 * ADR 0667: a `<canvas>` element: what its script drew last (`commands`, replayed scaled from its `width × height`
 * pixels to its box), and a version that changes whenever the commands do, so a backend redraws only then.
 */
export interface UIDrawingPaint extends UIPaintCommon {
  readonly kind: "drawing";
  readonly commands: readonly UICanvasCommand[];
  readonly version: number;
  /** Its drawing's size in pixels (its `width` and `height` attributes). */
  readonly width: number;
  readonly height: number;
}

/** What an element looks like this frame, resolved from its component by the core (`UIDrawSource.paintOf`). */
export type UIElementPaint = UIBoxPaint | UITextPaint | UIImagePaint | UISvgPaint | UIVideoPaint | UIDrawingPaint;

// --- The ports -----------------------------------------------------------------------------------------

/** A ray in world space, for picking world canvases. */
export interface UIPickRay {
  readonly origin: readonly [number, number, number];
  readonly direction: readonly [number, number, number];
}

/**
 * Editor (ADR 0077): an element's laid-out box. `points` are its corners (top-left, top-right,
 * bottom-right, bottom-left): canvas CSS pixels `[x, y]` on a screen canvas, world points
 * `[x, y, z]` on a world canvas. `size` is the box's width and height in UI pixels.
 */
export interface UICorners {
  readonly space: "screen" | "world";
  readonly points: number[][];
  readonly size: readonly [number, number];
  /** The corners of the part that is drawn, as `points`, when an `overflow: hidden` ancestor clips it (ADR 0422); null when nothing does. */
  readonly clip: number[][] | null;
  /**
   * ADR 0422 wave 3: `points` is the box as drawn, after its transforms. These are its laid-out box's corners with only
   * its ancestors' transforms: where layout put it in its parent's frame. The same as `points` without a transform of its own.
   */
  readonly layoutPoints: number[][];
}

/** The camera a view is drawn with, as the core picks world canvases with it (ADR 0073). */
export interface UIViewCamera {
  screenPointToRay(point: Vector2): { readonly origin: Vec3Like; readonly direction: Vec3Like };
}

/** What a backend gives the core. All optional: without a host, layout and routing still work (tests, servers). */
export interface UICoreHost {
  /** The camera that draws the view, for world canvases' pointer rays (ADR 0073). */
  viewCamera?(): UIViewCamera | null;
  /** Measure text in UI pixels. Without it, the core estimates (Node). */
  measureText?(request: TextMeasureRequest): { width: number; height: number };
  /**
   * ADR 0429: one line of text's exact width in UI pixels in a CSS font (`italic 700 16px Inter, …`), for laying out inline
   * runs (wrapping across runs, positions, hit-testing, the caret). Without it, the core estimates (Node).
   */
  measureRunWidth?(text: string, font: string): number;
}

/** What a backend draws from: the last layout and each element's paint. */
export interface UIDrawSource<C = UIDrawnComponent, K = UIDrawnComponent> {
  /** Canvases from the last sync, ascending `sortOrder`. */
  canvases(): readonly UILaidOutCanvas<K>[];
  /** Elements from the last sync, grouped by canvas in `canvases()` order, each canvas's in tree order (parents first; `order` is the draw order). */
  elements(): readonly UILaidOutElement<C, K>[];
  /** What an element from the last sync looks like now (hover, press and focus included). */
  paintOf(el: UILaidOutElement<C, K>): UIElementPaint;
}

/** Editor (ADR 0077, 0117): what the editor asks the core about what's under the pointer. */
export interface UIViewportQueries<C = UIDrawnComponent, K = UIDrawnComponent> {
  /** Every drawn element (canvases excepted) under a canvas CSS point, topmost first. */
  pickAll(x: number, y: number, ray?: UIPickRay | null): C[];
  /** The canvases under a point, topmost first: world canvases by their rect, screen canvases by their frame's edge strip only. */
  pickCanvases(x: number, y: number, ray?: UIPickRay | null, edge?: number): K[];
  /** An element's box corners, in canvas CSS pixels (screen canvases) or world space (world canvases); null when not laid out. */
  cornersOf(c: C): UICorners | null;
}

/** A UI core as a backend's render feature drives it: synced each frame, drawn from, asked by the editor, released. */
export interface UICoreDriver<C = UIDrawnComponent, K = UIDrawnComponent> extends UIDrawSource<C, K>, UIViewportQueries<C, K> {
  /** Mirror the World's UI components and lay them out for a drawing canvas of `width × height` CSS pixels. */
  sync(world: World, width: number, height: number, deltaSeconds?: number): void;
  /** Whether clicks press buttons and focus fields (false: the editor's scene view, where they select; ADR 0129). */
  setInteractive(on: boolean): void;
  /** The caret index in the input field being typed in, or null for any other. */
  caretOf(c: C): number | null;
  /** ADR 0432: the selection (`[start, end)`) in the input field being typed in, or null. */
  selectionOf(c: C): readonly [number, number] | null;
  /** Forget a removed component (anything else is ignored). */
  release(c: object): void;
  dispose(): void;
}

/** How a backend asks for a core. */
export interface UICoreSetup {
  /** Route the pointer and keyboard to UI (false in the editor's own World: clicks select there). */
  interactive?: boolean;
  /** Lay out only: no pointer routing and no typing (the editor's camera preview inset). */
  passive?: boolean;
  host?: UICoreHost;
}

/** ADR 0505: what the UI side hands a drawing backend (the UI plugin passes it in): cores, and font loading. */
export interface UIDrawProvider<D extends UICoreDriver = UICoreDriver> {
  createCore(setup: UICoreSetup): D;
  /** Resolves once the bundled font has loaded (text isn't measured in a fallback font). */
  ready(): Promise<void>;
  /** Increases whenever a font finishes loading (cache keys of measured fonts include it). */
  fontEpoch(): number;
  /** Call `listener` whenever a font finishes loading; returns the unsubscribe. */
  onFontLoaded(listener: () => void): () => void;
}
