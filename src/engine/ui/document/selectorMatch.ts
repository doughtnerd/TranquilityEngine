/**
 * Selector matching and specificity for the UI cascade (ADR 0077, 0423, 0432; split out by ADR 0520): whether a parsed
 * `Selector` matches a `StyleTarget` in the built element tree, and how specific it is. Also the tag and pseudo-class
 * vocabulary the selector readers (`stylesheet.ts`, `selectorQuery.ts`) check names against.
 */
import { UI_TAGS as UI_KIND_TAGS } from "../elementKinds";
import { HTML_TAGS } from "../host/htmlTags";
import type { Combinator, Selector, SimpleSelector, StyleTarget, UIAttributeSelector, UINthSelector, UIPseudo, UIPseudoElement } from "./types";

export const UI_TAGS: ReadonlySet<string> = UI_KIND_TAGS;
/** The pseudo-classes UI elements have. */
export const PSEUDO: ReadonlySet<string> = new Set<UIPseudo>(["hover", "pressed", "focus", "disabled", "checked", "indeterminate", "placeholder-shown"]);

// --- Matching -----------------------------------------------------------------------------------

function matchesSimple(s: SimpleSelector, t: StyleTarget): boolean {
  if (s.tag && !sameTag(s.tag, t.tag)) return false;
  if (s.id && s.id !== t.id) return false;
  for (const c of s.classes) if (!t.classes.includes(c)) return false;
  for (const p of s.pseudo) if (!t.state[p]) return false;
  for (const range of s.lang) if (!langMatches(t.lang, range)) return false;
  if (s.root && t.parent) return false;
  if (s.attributes) for (const a of s.attributes) if (!matchAttribute(a, t)) return false;
  if (s.empty && !(t.children !== undefined && t.children.length === 0 && !t.content)) return false;
  if (s.nth) for (const n of s.nth) if (!matchNth(n, t)) return false;
  if (s.is) for (const g of s.is) if (!matchesGroup(g, t)) return false;
  if (s.not) for (const list of s.not) if (list.some((sel) => matchFrom(sel, sel.parts.length - 1, t))) return false;
  if (s.has) for (const list of s.has) if (!list.some((rel) => matchHas(rel, t))) return false;
  return true;
}

/** CSS `:lang()` matching (ADR 0356 §4): the language equals the range or starts with it and a hyphen (`de` matches `de-AT`). */
function langMatches(language: string | undefined, range: string): boolean {
  if (!language) return false;
  const l = language.toLowerCase();
  const r = range.toLowerCase();
  return l === r || l.startsWith(`${r}-`);
}

/**
 * ADR 0432: the pseudo-elements UI selectors style (`UIPseudoElement`). `before` and `after` are also read with one colon,
 * as CSS 2 wrote them.
 */
export const PSEUDO_ELEMENTS: ReadonlySet<string> = new Set<UIPseudoElement>([
  "before", "after", "placeholder", "selection",
  "-webkit-slider-thumb", "-webkit-slider-runnable-track", "-webkit-progress-bar", "-webkit-progress-value",
  "-webkit-meter-optimum-value", "-webkit-meter-suboptimum-value", "-webkit-meter-even-less-good-value",
  "checkmark", "picker-icon",
]);

/**
 * True when a selector matches an element (`:root` matches the tree's root: the element without a parent). ADR 0432: a
 * selector with a pseudo-element matches only that pseudo-element's target, its parts matched against the originating
 * element (the target's parent).
 */
export function matchSelector(selector: Selector, target: StyleTarget): boolean {
  if (selector.pseudoElement !== target.pseudoElement) return false;
  if (target.pseudoElement) return target.parent !== null && matchFrom(selector, selector.parts.length - 1, target.parent);
  if (selector.root && target.parent) return false; // rule data from before wave 5 marks `:root` only here
  return matchFrom(selector, selector.parts.length - 1, target);
}

/**
 * True when parts `0…index` of a selector match with part `index` on `target`. `anchor` (ADR 0432): the selector is
 * relative, inside `:has()`, and its first part must stand to the anchor as its leading combinator says.
 */
function matchFrom(selector: Selector, index: number, target: StyleTarget, anchor?: StyleTarget): boolean {
  const part = selector.parts[index];
  if (!matchesSimple(part.selector, target)) return false;
  if (index === 0) return !anchor || relatedTo(target, part.combinator ?? " ", anchor);
  // The combinator before this part joins it to the part on its left.
  switch (part.combinator) {
    case ">":
      return target.parent !== null && matchFrom(selector, index - 1, target.parent, anchor);
    case "+":
    case "~": {
      const siblings = siblingsOf(target);
      const at = siblings ? siblings.indexOf(target) : -1;
      if (at <= 0) return false;
      if (part.combinator === "+") return matchFrom(selector, index - 1, siblings![at - 1], anchor);
      for (let i = at - 1; i >= 0; i--) if (matchFrom(selector, index - 1, siblings![i], anchor)) return true;
      return false;
    }
  }
  for (let p = target.parent; p; p = p.parent) {
    if (p === anchor) return false; // a relative selector's parts all stand after its anchor
    if (matchFrom(selector, index - 1, p, anchor)) return true;
  }
  return false;
}

// --- :has() (ADR 0432) -------------------------------------------------------------------------------
// A relative selector matches an element when some element after it (a descendant for `" "` and `>`, a later sibling
// or a later sibling's descendant for `+` and `~`) matches the selector, with its first part standing to the anchor as
// its leading combinator says. Targets that don't list their children can't say, so `:has()` doesn't match them.

/** True when `t` stands to `anchor` as `combinator` says: its descendant, child, next sibling or later sibling. */
function relatedTo(t: StyleTarget, combinator: Combinator, anchor: StyleTarget): boolean {
  switch (combinator) {
    case ">":
      return t.parent === anchor;
    case "+":
    case "~": {
      const siblings = siblingsOf(t);
      const at = siblings ? siblings.indexOf(t) : -1;
      if (at <= 0) return false;
      return combinator === "+" ? siblings![at - 1] === anchor : siblings!.indexOf(anchor) >= 0 && siblings!.indexOf(anchor) < at;
    }
  }
  for (let p = t.parent; p; p = p.parent) if (p === anchor) return true;
  return false;
}

/** True when the relative selector `rel` matches some element relative to `anchor`. */
function matchHas(rel: Selector, anchor: StyleTarget): boolean {
  const last = rel.parts.length - 1;
  const leading = rel.parts[0].combinator ?? " ";
  // With one compound, only the elements the combinator itself reaches can match; with more, their descendants too.
  const deep = last > 0;
  const visit = (t: StyleTarget, descend: boolean): boolean => {
    if (matchFrom(rel, last, t, anchor)) return true;
    if (descend) for (const c of t.children ?? []) if (visit(c, true)) return true;
    return false;
  };
  if (leading === " " || leading === ">") {
    for (const c of anchor.children ?? []) if (visit(c, deep || leading === " ")) return true;
    return false;
  }
  const siblings = siblingsOf(anchor);
  if (!siblings) return false;
  const at = siblings.indexOf(anchor);
  const until = leading === "+" && !deep ? at + 2 : siblings.length;
  for (let i = at + 1; i < Math.min(until, siblings.length); i++) if (visit(siblings[i], deep)) return true;
  return false;
}

// --- Structural and attribute selectors (ADR 0422 wave 5) --------------------------------------------
// Positions count child elements (text isn't one), so a button's label text doesn't make its first span a second
// child. The root counts as the only child of nothing, as in CSS. Targets without `children` (or `attributes`) can't
// say, so the tests that need them don't match.

/** The element and its siblings, in order; null when its parent doesn't list its children. */
function siblingsOf(t: StyleTarget): readonly StyleTarget[] | null {
  if (!t.parent) return [t];
  return t.parent.children ?? null;
}

/** True when some `n ≥ 0` gives `a·n + b = position`. */
function nthMatches(a: number, b: number, position: number): boolean {
  if (a === 0) return position === b;
  const n = (position - b) / a;
  return Number.isInteger(n) && n >= 0;
}

function matchNth(nth: UINthSelector, t: StyleTarget): boolean {
  const siblings = siblingsOf(t);
  if (!siblings) return false;
  let list = siblings;
  if (nth.ofType) list = list.filter((c) => sameTag(c.tag, t.tag));
  if (nth.of) {
    const of = nth.of;
    list = list.filter((c) => of.some((sel) => matchFrom(sel, sel.parts.length - 1, c)));
  }
  const i = list.indexOf(t);
  if (i < 0) return false;
  return nthMatches(nth.a, nth.b, nth.last ? list.length - i : i + 1);
}

function matchAttribute(a: UIAttributeSelector, t: StyleTarget): boolean {
  const attrs = t.attributes;
  if (!attrs) return false;
  let value: string | undefined = attrs.get(a.name);
  if (value === undefined) {
    for (const [k, v] of attrs) {
      if (k.toLowerCase() === a.name) {
        value = v;
        break;
      }
    }
  }
  if (value === undefined) return false;
  if (!a.op) return true;
  let want = a.value ?? "";
  if (a.insensitive) {
    value = value.toLowerCase();
    want = want.toLowerCase();
  }
  switch (a.op) {
    case "=":
      return value === want;
    case "~=":
      return want !== "" && !/\s/.test(want) && value.split(/\s+/).includes(want);
    case "|=":
      return value === want || value.startsWith(`${want}-`);
    case "^=":
      return want !== "" && value.startsWith(want);
    case "$=":
      return want !== "" && value.endsWith(want);
    case "*=":
      return want !== "" && value.includes(want);
  }
  return false;
}

/**
 * A selector's specificity from its parts: ids; classes, pseudo-classes and attribute selectors; tags (and a
 * pseudo-element, ADR 0432). `:is()`, `:not()` and `:nth-child(… of S)` add their most specific argument's, `:where()`
 * nothing.
 */
export function selectorSpecificity(parts: Selector["parts"], pseudoElement?: UIPseudoElement | null): [number, number, number] {
  let ids = 0;
  let classes = 0;
  let tags = pseudoElement ? 1 : 0; // ADR 0432: a pseudo-element counts as a type selector
  const addMost = (list: readonly Selector[]) => {
    const [a, b, c] = groupSpecificity({ selectors: list, zero: false });
    ids += a;
    classes += b;
    tags += c;
  };
  for (const p of parts) {
    const s = p.selector;
    if (s.id) ids++;
    classes += s.classes.length + s.pseudo.length + s.lang.length + (s.attributes?.length ?? 0) + (s.root ? 1 : 0) + (s.empty ? 1 : 0) + (s.nth?.length ?? 0);
    if (s.tag) tags++;
    for (const g of s.is ?? []) {
      const [a, b, c] = groupSpecificity(g);
      ids += a;
      classes += b;
      tags += c;
    }
    for (const list of s.not ?? []) addMost(list);
    for (const list of s.has ?? []) addMost(list);
    for (const n of s.nth ?? []) if (n.of) addMost(n.of);
  }
  return [ids, classes, tags];
}

// --- Selectors: :is(), :where() and tag names (ADR 0423) -----------------------------------------
// Svelte's scoped CSS emits `:where(.svelte-hash)` and lowercase HTML tags. `:is()` (the specificity of
// its most specific argument) and `:where()` (no specificity) each hold a selector list matched against
// the element itself. Tags match case-insensitively: the HTML tags Svelte components are written with (`div`,
// `button`) match the tag as written, and a UI element name (`Button`) matches it in any case.

/** An `:is()` or `:where()` argument list: one of its selectors must match the element. */
export interface SelectorGroup {
  readonly selectors: readonly Selector[];
  /** `:where()`: adds no specificity. */
  readonly zero: boolean;
}

const KNOWN_TAGS: ReadonlySet<string> = new Set([...[...UI_TAGS].map((t) => t.toLowerCase()), ...HTML_TAGS.keys()]);

/** A UI element name (any case), or an HTML tag the renderer maps onto one (`div`, `span`, `button`…). */
export function isKnownTag(name: string): boolean {
  return KNOWN_TAGS.has(name.toLowerCase());
}

/** Tags match case-insensitively, as HTML tags do. */
export function sameTag(a: string, b: string): boolean {
  return a === b || (a.length === b.length && a.toLowerCase() === b.toLowerCase());
}

export function groupSpecificity(g: SelectorGroup): readonly [number, number, number] {
  if (g.zero) return [0, 0, 0];
  let best: readonly [number, number, number] = [0, 0, 0];
  for (const sel of g.selectors) if (compareSpecificity(sel.specificity, best) > 0) best = sel.specificity;
  return best;
}

function matchesGroup(g: SelectorGroup, t: StyleTarget): boolean {
  return g.selectors.some((sel) => matchFrom(sel, sel.parts.length - 1, t));
}


/** Compare two specificities: ids, then classes, then tags. */
export function compareSpecificity(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** True when `test` holds for a compound of the selector, or of a selector inside its `:is()`, `:where()`, `:not()` or `:nth-*(… of S)`. */
export function selectorUses(sel: Selector, test: (s: SimpleSelector) => boolean): boolean {
  const inner = (list: readonly Selector[]) => list.some((s) => selectorUses(s, test));
  return sel.parts.some((p) => {
    const s = p.selector;
    return test(s) || (s.is ?? []).some((g) => inner(g.selectors)) || (s.not ?? []).some(inner) || (s.has ?? []).some(inner) || (s.nth ?? []).some((n) => !!n.of && inner(n.of));
  });
}
