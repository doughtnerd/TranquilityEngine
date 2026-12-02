/**
 * The contract between the stylesheet parser (`stylesheet.ts`, ADR 0077, 0423), the cascade (`cascade.ts`) and the UI
 * host that styles rendered elements with it (`host/UIHost.ts`). Pure and renderer-neutral. Spans let the editor patch
 * the source files in place. Nothing here is public API except `UITag`, which the UI plugin re-exports.
 */

/** A range in a source file: character offsets, `end` exclusive. */
export interface SourceSpan {
  readonly start: number;
  readonly end: number;
}

/** A problem found while parsing: a message with where it is (1-based line and column). */
export interface SourceProblem {
  readonly message: string;
  readonly line: number;
  readonly column: number;
  readonly span: SourceSpan;
}

// --- Elements -------------------------------------------------------------------------------------

/** The UI element kinds (ADR 0069 components) the HTML tags a Svelte component writes map onto (`host/htmlTags.ts`). */
/** ADR 0430: `Svg`, `Video` and `Audio` are the HTML `svg`, `video` and `audio` elements. */
export type UITag = "Canvas" | "Panel" | "Text" | "Image" | "Button" | "InputField"
  // ADR 0428: form elements.
  | "TextArea" | "Toggle" | "Radio" | "Slider" | "Select" | "Option" | "Progress" | "Meter" | "Label" | "Form"
  // ADR 0430: inline SVG and media.
  | "Svg" | "Video" | "Audio"
  // ADR 0667: a <canvas> drawn by script.
  | "CanvasElement";

export interface MarkupAttribute {
  /** As written: a field (`fontSize`), `id`, `class`, or an HTML attribute. */
  readonly name: string;
  readonly value: string;
  /** The whole `name="value"` text in its file (zero when it isn't from a file). */
  readonly span: SourceSpan;
  /** Just the value, inside the quotes. */
  readonly valueSpan: SourceSpan;
}

/** An element as the cascade reads it: the UI element kind it makes, its attributes as written, and its file. */
export interface MarkupElement {
  readonly tag: UITag;
  /** In source order. `id` and `class` are among them. */
  readonly attributes: readonly MarkupAttribute[];
  /** The file it comes from: relative paths in its attributes (an image's `src`) resolve against it. */
  readonly file: string;
}

// --- Stylesheets ----------------------------------------------------------------------------------

/** A simple selector: a tag, an id, classes, pseudo-classes and `:lang()` ranges, all of which must match. */
export interface SimpleSelector {
  /** As written, matched case-insensitively (ADR 0423: `button` is `Button`; Svelte's HTML tags such as `div` match as written). */
  readonly tag: string | null;
  readonly id: string | null;
  readonly classes: readonly string[];
  readonly pseudo: readonly UIPseudo[];
  /** `:lang(de)` (ADR 0356 §4): language ranges the current text language must match by BCP 47 prefix. */
  readonly lang: readonly string[];
  /** `:is()` and `:where()` (ADR 0423): each a selector list, one of which must match the element; `zero` for `:where()`. */
  readonly is?: readonly { readonly selectors: readonly Selector[]; readonly zero: boolean }[];
  // ADR 0422 wave 5. Each is absent when the compound doesn't use it, so rule data stays small.
  /** `:not()`: each a selector list, none of which may match the element. */
  readonly not?: readonly (readonly Selector[])[];
  /** `:first-child`, `:nth-child(an+b [of S])`, `:last-of-type`…: the element's position among its siblings. */
  readonly nth?: readonly UINthSelector[];
  /** `[a]`, `[a=v]`, `[a~=v]`, `[a|=v]`, `[a^=v]`, `[a$=v]`, `[a*=v]` (each with an `i` flag). */
  readonly attributes?: readonly UIAttributeSelector[];
  /** `:empty`: no child elements and no text. */
  readonly empty?: boolean;
  /** `:root`: the tree's root (a hosted tree's canvas, a document's root element). */
  readonly root?: boolean;
  /**
   * ADR 0432: `:has()`: each a list of relative selectors, one of which must match an element relative to this one.
   * A relative selector's first part carries its leading combinator (`>`, `+`, `~`, or `" "` for descendants); no
   * `:has()` inside them.
   */
  readonly has?: readonly (readonly Selector[])[];
}

/**
 * A structural pseudo-class (ADR 0422 wave 5): the element is at a position `a·n + b` (n = 0, 1, 2…; 1-based) among
 * its parent's child elements, counted from the end with `last`, only among elements with its tag with `ofType`, and
 * only among elements matching `of` (`:nth-child(2 of .item)`). `:first-child` is `{ a: 0, b: 1 }`.
 */
export interface UINthSelector {
  readonly a: number;
  readonly b: number;
  readonly last?: boolean;
  readonly ofType?: boolean;
  readonly of?: readonly Selector[];
}

/** An attribute selector (ADR 0422 wave 5): the attribute is present, or its value compares by `op` (`insensitive`: ASCII case-insensitively, the `i` flag). */
export interface UIAttributeSelector {
  /** Matched case-insensitively, as HTML attribute names are. */
  readonly name: string;
  readonly op?: "=" | "~=" | "|=" | "^=" | "$=" | "*=";
  readonly value?: string;
  readonly insensitive?: boolean;
}

export type UIPseudo = "hover" | "pressed" | "focus" | "disabled" | "checked" | "indeterminate" | "placeholder-shown";
/** An element's pseudo-class state: the first four always, ADR 0428's form states where the element has them (absent: false). */
export type UIPseudoState = Record<"hover" | "pressed" | "focus" | "disabled", boolean> & Partial<Record<"checked" | "indeterminate" | "placeholder-shown", boolean>>;

/**
 * ADR 0432: the pseudo-elements UI selectors style, by their names without the colons. `before` and `after` are generated
 * elements (with `content`); `placeholder` and `selection` style an input's placeholder and selected text; the rest are
 * form controls' parts (ADR 0428), by the standard name where there is one and the WebKit/Blink names authors use.
 */
export type UIPseudoElement =
  | "before" | "after" | "placeholder" | "selection"
  | "-webkit-slider-thumb" | "-webkit-slider-runnable-track"
  | "-webkit-progress-bar" | "-webkit-progress-value"
  | "-webkit-meter-optimum-value" | "-webkit-meter-suboptimum-value" | "-webkit-meter-even-less-good-value"
  | "checkmark" | "picker-icon";

/** How a compound joins the one on its left: descendant, child, next sibling or any later sibling (ADR 0422 wave 5). */
export type Combinator = " " | ">" | "+" | "~";

/** A complex selector: compound parts joined by combinators, rightmost last. */
export interface Selector {
  readonly parts: readonly { readonly selector: SimpleSelector; readonly combinator: Combinator | null }[];
  /** [ids, classes + pseudo-classes + attributes, tags], compared in that order. */
  readonly specificity: readonly [number, number, number];
  /** The selector is `:root` alone, where variables are declared (its compound says `root` too). */
  readonly root: boolean;
  /**
   * ADR 0432: the pseudo-element it styles (`p:hover::before` is `before`, its parts matching the originating element);
   * absent: it styles elements. It counts as a tag in `specificity`, as in CSS.
   */
  readonly pseudoElement?: UIPseudoElement;
}

export interface Declaration {
  /** As written, kebab-case (`background-color`) or a variable (`--accent`). */
  readonly property: string;
  /** The raw value text, `var(--x)` left in. */
  readonly value: string;
  readonly span: SourceSpan;
}

export interface StyleRule {
  readonly selectors: readonly Selector[];
  readonly declarations: readonly Declaration[];
  /** The selector text as written, for showing where a value came from. */
  readonly selectorText: string;
  readonly span: SourceSpan;
  /** Order across all of a document's sheets (later wins ties). */
  readonly order: number;
  /**
   * The `@media` blocks the rule is in (ADR 0422 wave 5), outermost first: each a query list, one of whose queries must
   * match the canvas; every block must. Absent outside `@media`.
   */
  readonly media?: readonly (readonly UIMediaQuery[])[];
}

/** A media query (ADR 0422 wave 5): an optional media type (`not` negates the whole query) and a condition. */
export interface UIMediaQuery {
  readonly not?: boolean;
  /** `all` and `screen` match; any other type never does. Absent: `all`. */
  readonly type?: string;
  readonly condition?: UIMediaCondition;
}

/**
 * A media condition: `and`, `or` or `not` of conditions, or one feature test (`(min-width: 600px)` is width `>=` 600).
 * A feature without `op` is the boolean form (`(orientation)`). Lengths are UI pixels; ratios are numbers.
 */
export type UIMediaCondition =
  | { readonly and: readonly UIMediaCondition[] }
  | { readonly or: readonly UIMediaCondition[] }
  | { readonly not: UIMediaCondition }
  | { readonly feature: string; readonly op?: "=" | "<" | "<=" | ">" | ">="; readonly value?: number | string };

/** What media queries are evaluated against: the canvas, in UI pixels after the canvas scaler. */
export interface UIMediaEnvironment {
  readonly width: number;
  readonly height: number;
}

export interface UIStylesheet {
  readonly file: string;
  readonly rules: readonly StyleRule[];
  readonly problems: readonly SourceProblem[];
  /** `@keyframes` blocks (ADR 0422 wave 4), in source order; absent when the sheet has none. */
  readonly keyframes?: readonly UIKeyframes[];
}

/** One keyframe of a `@keyframes` block: its offsets (`from` 0, `to` 1, `50%` 0.5) and declarations. */
export interface UIKeyframe {
  readonly offsets: readonly number[];
  readonly declarations: readonly Declaration[];
  readonly span: SourceSpan;
}

/** A `@keyframes` block (ADR 0422 wave 4): the last one with a name, across a document's sheets, is the one used. */
export interface UIKeyframes {
  readonly name: string;
  readonly frames: readonly UIKeyframe[];
  readonly span: SourceSpan;
}

/** Parse a stylesheet. Never throws: problems are reported. `firstOrder` numbers its rules after earlier sheets'. */
export type ParseStylesheet = (source: string, file: string, firstOrder?: number) => UIStylesheet;

/** What a selector is matched against: an element in the built tree. */
export interface StyleTarget {
  /** The HTML tag a Svelte component wrote (`button`, `div`; ADR 0423), or a UI element name (`Button`). */
  readonly tag: string;
  readonly id: string | null;
  readonly classes: readonly string[];
  readonly state: Readonly<UIPseudoState>;
  readonly parent: StyleTarget | null;
  /** The current text language (ADR 0356 §4), for `:lang()`; absent: no `:lang()` rule matches. */
  readonly lang?: string;
  // ADR 0422 wave 5. Absent: the structural, attribute and `@media` tests that need them don't match.
  /** The attributes as written (markup attributes; a Svelte element's renderer attributes), for attribute selectors. */
  readonly attributes?: ReadonlyMap<string, string>;
  /** Its child elements in order (text isn't an element), for structural selectors and sibling combinators. */
  readonly children?: readonly StyleTarget[];
  /** It has text (a text element's, or text beside its child elements), so it isn't `:empty`. */
  readonly content?: boolean;
  /** On the root target: the canvas `@media` rules are matched against; null before its size is known. */
  readonly media?: UIMediaEnvironment | null;
  /**
   * ADR 0432: on the root target, the canvas `vw`/`vh`/`vmin`/`vmax` resolve against (UI pixels): its size, or before
   * the first layout its reference resolution. Absent: `media`.
   */
  readonly viewport?: UIMediaEnvironment | null;
  /**
   * ADR 0432: the target is this pseudo-element of its `parent`, the originating element: only selectors naming it match,
   * their compounds matched against the parent. Absent: an element, which selectors with a pseudo-element never match.
   */
  readonly pseudoElement?: UIPseudoElement;
}

/** Where an element's field value comes from (the Inspector shows this in wave B). */
export type ValueSource =
  | { readonly kind: "attribute"; readonly attribute: MarkupAttribute; readonly file: string }
  | { readonly kind: "rule"; readonly rule: StyleRule; readonly declaration: Declaration; readonly file: string }
  | { readonly kind: "inherited"; readonly from: StyleTarget; readonly source: ValueSource }
  | { readonly kind: "default" };

/** One field's resolved value: already converted to the field's type (number, string, Color, Vector2, boolean…). */
export interface ResolvedValue {
  readonly field: string;
  readonly value: unknown;
  readonly source: ValueSource;
}

/**
 * The cascade for one element: its attributes beat matching rules (by specificity, then order), text
 * properties (`color`, `font-size`, `font-weight`, `text-align`) inherit from the parent, variables
 * resolve. Returns only fields that something sets (attribute, rule or inheritance), keyed by field
 * name (camelCase: `background-color` → `backgroundColor`). Values that can't convert to the field's
 * type are left out and reported once through `warn`.
 */
export type ResolveStyle = (
  target: StyleTarget,
  element: MarkupElement,
  component: abstract new (...args: never[]) => object,
  sheets: readonly UIStylesheet[],
  parent: ReadonlyMap<string, ResolvedValue> | null,
  warn: (message: string) => void,
  /** ADR 0667: the rules `matchRules` matched to `target` in these `sheets`; absent: they're matched here. */
  matched?: UIMatchedRules,
) => Map<string, ResolvedValue>;

/**
 * ADR 0667: the declarations of the rules matching one target, in cascade order, with what they were matched against
 * (the sheets and the canvas `@media` read), so a caller can keep them while nothing selectors see has changed and
 * resolve again without matching (WebKit's matched-properties reuse). Made only by the cascade's `matchRules`.
 */
export interface UIMatchedRules {
  readonly declarations: readonly UIMatchedDeclaration[];
  readonly sheets: readonly UIStylesheet[];
  readonly media: UIMediaEnvironment | null;
}

/** ADR 0667: a declaration matched to an element, with what orders it: its rule's best matching specificity, then the rule's order, then its index in the rule. */
export interface UIMatchedDeclaration {
  readonly rule: StyleRule;
  readonly declaration: Declaration;
  readonly file: string;
  readonly spec: readonly [number, number, number];
  readonly index: number;
}
