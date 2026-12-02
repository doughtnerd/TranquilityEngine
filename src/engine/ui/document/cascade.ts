/**
 * The UI cascade (ADR 0077, 0423): turns attributes, matching rules, inheritance and variables into one element's
 * component field values. It works on parsed rule data (`UIStylesheet`), so it holds no CSS parser: Svelte components'
 * styles are parsed with `stylesheet.ts` (css-tree) when they compile, in the editor and at export, so games load this
 * module and never the parser (ADR 0423).
 *
 * ADR 0520 composes it from focused parts, re-exported here under the names callers use: selector matching and
 * specificity (`selectorMatch.ts`), what sheets use (`sheetUse.ts`), property names (`propertyNames.ts`), field values
 * (`fieldValues.ts`), shorthands (`shorthands.ts`), declared values (`declaredValue.ts`: `var()`, relative lengths,
 * math) and transitions, animations and keyframes (`animationCascade.ts`). This module keeps the cascade itself: order,
 * user-agent defaults, the CSS-wide keywords and inheritance.
 */
import { Color, Vector2 } from "../../core/math";
import type { FieldInfo } from "../../core/registry";
import { UIText } from "../components";
import { AnimationCascade, isAnimationProperty } from "./animationCascade";
import type { UIRelativeUnits } from "./cssMath";
import { computeVariables, isVariable, prepareValue, substituteVars, unitsOf, UNITS_KEY, type UIElementUnits } from "./declaredValue";
import { matchMediaQueries } from "./mediaQuery";
import { parseContent } from "./contentValue";
import { convertValue, fieldsOf, parseFieldNumber } from "./fieldValues";
import { cloneValue } from "./valueIdentity";
import { attributeField, propertyField } from "./propertyNames";
import { compareSpecificity, matchSelector } from "./selectorMatch";
import { declaredFields, isKnownProperty, isTypedShorthand, longhandsOf, shorthandApplies } from "./shorthands";
import type { ResolvedValue, ResolveStyle, StyleRule, StyleTarget, UIMatchedDeclaration, UIMatchedRules, UIMediaEnvironment, UIStylesheet, ValueSource } from "./types";

export { UI_TAGS, PSEUDO, PSEUDO_ELEMENTS, matchSelector, selectorSpecificity, isKnownTag, groupSpecificity, type SelectorGroup } from "./selectorMatch";
export { pseudoElementsUsed, usesStructure, usesMedia, usesPseudo, hasUse, couldAnchorHas, usesViewportUnits, usesLang, usesStyleAttribute, type UIHasUse } from "./sheetUse";
export { parseColor } from "./cssColor";
export { convertValue, fieldsOf } from "./fieldValues";
export { cloneValue } from "./valueIdentity";
export { camelCase, propertyField, attributeField, referenceField } from "./propertyNames";
export { UNITS_KEY, unitsOf, prepareElementValue, type UIElementUnits } from "./declaredValue";
export { isPaintShorthand, expandPaintShorthand, backdropField, BACKDROP_FIELDS } from "./shorthands";
export { TRANSITION_KEY, ANIMATION_KEY, isAnimationProperty, transitionFields, keyframeTracks, keyframeValues, type UIKeyframeStop } from "./animationCascade";

/** Text fields children inherit, as on the web (camelCase field names). */
export const INHERITED_FIELDS: ReadonlySet<string> = new Set(["color", "fontSize", "fontWeight", "textAlign", "textOutlineColor", "textOutlineWidth", "textShadowColor", "textShadowOffsetX", "textShadowOffsetY", "textShadowBlur", "fontStyle", "whiteSpaceCollapse", "textWrapMode"]);

/**
 * ADR 0429: what HTML's own stylesheet gives phrasing elements, by tag as written: below every author declaration (an
 * attribute or any rule), above inheritance, as the user-agent origin is. `fontSize` is a share of the parent's.
 */
const TAG_DEFAULTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  b: { fontWeight: "bold" },
  strong: { fontWeight: "bold" },
  i: { fontStyle: "italic" },
  em: { fontStyle: "italic" },
  cite: { fontStyle: "italic" },
  var: { fontStyle: "italic" },
  dfn: { fontStyle: "italic" },
  u: { textDecoration: "underline" },
  ins: { textDecoration: "underline" },
  a: { textDecoration: "underline" },
  s: { textDecoration: "line-through" },
  del: { textDecoration: "line-through" },
  strike: { textDecoration: "line-through" },
  code: { font: "monospace" },
  kbd: { font: "monospace" },
  samp: { font: "monospace" },
  small: { fontSize: 0.83 },
  sub: { fontSize: 0.83, verticalAlign: "sub" },
  sup: { fontSize: 0.83, verticalAlign: "super" },
  mark: { backgroundColor: new Color(1, 1, 0, 1), color: new Color(0, 0, 0, 1) },
};

/** ADR 0429: the tag of a run of text between a text element's inline children (not an element: no rule matches it). */
export const TEXT_PIECE_TAG = "#text";

/** ADR 0429: an element's user-agent defaults (`TAG_DEFAULTS`), with a relative font size worked out from the parent's. */
function tagDefaults(tag: string, parent: ReadonlyMap<string, ResolvedValue> | null): [string, unknown][] {
  const d = TAG_DEFAULTS[tag.toLowerCase()];
  if (!d || !Object.hasOwn(TAG_DEFAULTS, tag.toLowerCase())) return [];
  return Object.entries(d).map(([field, value]) => {
    if (field !== "fontSize") return [field, cloneValue(value)];
    const from = parent?.get("fontSize")?.value;
    const size = typeof from === "number" && Number.isFinite(from) ? from : 16;
    return [field, Math.round(size * (value as number) * 100) / 100];
  });
}

const passedOn = new WeakMap<ReadonlyMap<string, FieldInfo>, ReadonlyMap<string, FieldInfo>>();

/**
 * ADR 0432: the inherited fields a component doesn't have, which it only passes on to its children (a panel's `color`),
 * with a text element's field info for their types: what the UI animator animates for its children.
 */
export function passedOnFields(fields: ReadonlyMap<string, FieldInfo>): ReadonlyMap<string, FieldInfo> {
  let out = passedOn.get(fields);
  if (!out) {
    const text = fieldsOf(UIText);
    const map = new Map<string, FieldInfo>();
    for (const f of INHERITED_FIELDS) if (!fields.has(f) && text.has(f)) map.set(f, text.get(f)!);
    passedOn.set(fields, (out = map));
  }
  return out;
}

/** ADR 0432: an inherited value an element passes on (the text it was declared as, or a typed value) as `info`'s type, or undefined. */
export function passedOnValue(value: unknown, info: FieldInfo, file: string): unknown {
  return typeof value === "string" && info.type !== String ? convertValue(value, info, file) : value;
}

/**
 * ADR 0432: the resolved-map key holding a pseudo-element's `content` (`UIContentPiece[]`, or null for `none`/`normal`);
 * never a field, never inherited. Only pseudo-element targets get it: `content` on an element does nothing, as in CSS.
 */
export const CONTENT_KEY = "@content";

/** The canvas a target's `@media` rules match against: its root's. */
function mediaOf(t: StyleTarget): UIMediaEnvironment | null {
  let root = t;
  while (root.parent) root = root.parent;
  return root.media ?? null;
}

/** ADR 0432: the canvas a target's viewport lengths resolve against: its root's (`viewport`, else `media`). */
function viewportOf(t: StyleTarget): UIMediaEnvironment | null {
  let root = t;
  while (root.parent) root = root.parent;
  return root.viewport ?? root.media ?? null;
}

/** True when every `@media` block a rule is in matches the canvas. */
function ruleInMedia(rule: StyleRule, env: UIMediaEnvironment | null): boolean {
  if (!rule.media) return true;
  return rule.media.every((list) => matchMediaQueries(list, env));
}

/** Variables declared on `:root` in these sheets (in `@media` blocks that match `env`), in cascade order. */
function rootVariables(sheets: readonly { rules: readonly StyleRule[]; file: string }[], env: UIMediaEnvironment | null): Map<string, ResolvedValue> {
  const out = new Map<string, ResolvedValue>();
  const rules = sheets.flatMap((s) => s.rules.map((r) => ({ r, file: s.file }))).filter(({ r }) => r.selectors.some((sel) => sel.root) && ruleInMedia(r, env));
  rules.sort((a, b) => a.r.order - b.r.order);
  for (const { r, file } of rules) {
    for (const d of r.declarations) if (isVariable(d.property)) out.set(d.property, { field: d.property, value: d.value, source: { kind: "rule", rule: r, declaration: d, file } });
  }
  return out;
}

/**
 * ADR 0667: the rules matching `target` in `sheets` (`resolveStyle`'s `matched`). `known`, rules matched to this target
 * before, is returned as it is when it was matched in the same sheets and canvas `@media` environment. The caller passes
 * it only when nothing else selectors read about the target, its ancestors or its siblings changed since (the host: an
 * element whose inline style alone changed, with no selector reading `style` and no `:has()`).
 */
export function matchRules(target: StyleTarget, sheets: readonly UIStylesheet[], known?: UIMatchedRules | null): UIMatchedRules {
  const media = mediaOf(target);
  if (known && known.sheets === sheets && known.media === media) return known;
  return { declarations: matchedDeclarations(target, sheets, media), sheets, media };
}

/** The declarations of the rules matching `target` (in `@media` blocks that match its canvas), in cascade order. */
function matchedDeclarations(target: StyleTarget, sheets: readonly { rules: readonly StyleRule[]; file: string }[], env: UIMediaEnvironment | null): UIMatchedDeclaration[] {
  const matched: UIMatchedDeclaration[] = [];
  // ADR 0429: a run of text between inline elements (`#text`) isn't an element: no rule matches it (not even `*`); it
  // only inherits, as a DOM text node's style is its parent's.
  if (target.tag === TEXT_PIECE_TAG) return matched;
  // Only the rules whose selectors could match: those keyed by the element's id or one of its classes, and those with
  // no such key (`ruleIndexOf`). A pseudo-element's selectors match its originating element.
  const keyed = target.pseudoElement ? target.parent : target;
  if (!keyed) return matched;
  for (const sheet of sheets) {
    for (const rule of candidateRules(sheet.rules, keyed)) {
      if (rule.media && !ruleInMedia(rule, env)) continue;
      let best: readonly [number, number, number] | null = null;
      for (const sel of rule.selectors) {
        if (!matchSelector(sel, target)) continue;
        if (!best || compareSpecificity(sel.specificity, best) > 0) best = sel.specificity;
      }
      if (!best) continue;
      const spec = best;
      rule.declarations.forEach((declaration, index) => matched.push({ rule, declaration, file: sheet.file, spec, index }));
    }
  }
  matched.sort((a, b) => compareSpecificity(a.spec, b.spec) || a.rule.order - b.rule.order || a.index - b.index);
  return matched;
}

/**
 * A sheet's rules by the key a selector's subject compound requires (WebKit's rule sets): its id (`#id`), else its first
 * class (`.c`); a selector with neither is in `rest`. A rule is listed under each of its selectors' keys, by position.
 * An element can only match a rule listed under its id, one of its classes, or `rest`, so matching tries those alone
 * instead of every rule in the sheet against every restyled element.
 */
interface RuleIndex {
  readonly length: number;
  readonly keyed: ReadonlyMap<string, readonly number[]>;
  readonly rest: readonly number[];
}

const ruleIndexes = new WeakMap<readonly StyleRule[], RuleIndex>();

function ruleIndexOf(rules: readonly StyleRule[]): RuleIndex {
  const known = ruleIndexes.get(rules);
  if (known && known.length === rules.length) return known;
  const keyed = new Map<string, number[]>();
  const rest: number[] = [];
  rules.forEach((rule, i) => {
    const keys = new Set<string | null>();
    for (const sel of rule.selectors) {
      const subject = sel.parts[sel.parts.length - 1]?.selector;
      keys.add(subject?.id ? `#${subject.id}` : subject?.classes.length ? `.${subject.classes[0]}` : null);
    }
    for (const key of keys) {
      if (key === null) rest.push(i);
      else {
        const list = keyed.get(key);
        if (list) list.push(i);
        else keyed.set(key, [i]);
      }
    }
  });
  const index: RuleIndex = { length: rules.length, keyed, rest };
  ruleIndexes.set(rules, index);
  return index;
}

/** The rules of a sheet `target` could match (`ruleIndexOf`), in the sheet's order. */
function candidateRules(rules: readonly StyleRule[], target: StyleTarget): readonly StyleRule[] {
  const index = ruleIndexOf(rules);
  if (index.keyed.size === 0) return rules;
  const lists: (readonly number[])[] = [];
  if (index.rest.length) lists.push(index.rest);
  const byId = target.id ? index.keyed.get(`#${target.id}`) : undefined;
  if (byId) lists.push(byId);
  for (const c of target.classes) {
    const byClass = index.keyed.get(`.${c}`);
    if (byClass) lists.push(byClass);
  }
  if (lists.length === 1) return lists[0].map((i) => rules[i]);
  const at = [...new Set(lists.flat())].sort((a, b) => a - b);
  return at.map((i) => rules[i]);
}

/**
 * `declaredFields` (with inherited fields kept) for a declaration, remembered per element type: a restyle reads every
 * matched rule and attribute again, and most of them are the same text as last time. Only results whose values are
 * immutable, or copied by `cloneValue` when they're stored, are kept, so nothing shared can be changed in place; each
 * type's cache is emptied when it grows past `DECLARED_CACHE_LIMIT` (values written each frame, such as a moving
 * element's `left`, would otherwise fill it).
 */
const declaredCache = new WeakMap<ReadonlyMap<string, FieldInfo>, Map<string, ReturnType<typeof declaredFields>>>();
const DECLARED_CACHE_LIMIT = 4096;

function declaredFieldsCached(field: string, value: string, fields: ReadonlyMap<string, FieldInfo>, file: string): ReturnType<typeof declaredFields> {
  let cache = declaredCache.get(fields);
  if (!cache) declaredCache.set(fields, (cache = new Map()));
  const key = `${file}\u0000${field}\u0000${value}`;
  const known = cache.get(key);
  if (known) return known;
  const declared = declaredFields(field, value, fields, file, (f) => INHERITED_FIELDS.has(f));
  if (declared.ok && !declared.fields.every(([, v]) => storedSafely(v))) return declared;
  if (cache.size >= DECLARED_CACHE_LIMIT) cache.clear();
  cache.set(key, declared);
  return declared;
}

/** A value that can be shared between declarations: a primitive, or a colour or vector (`cloneValue` copies those when stored). */
function storedSafely(v: unknown): boolean {
  return v === null || typeof v !== "object" || v instanceof Color || v instanceof Vector2;
}

/** A font size as a resolved map holds it (a number, or the text an element without the field passes on), or undefined. */
function fontSizeOf(v: ResolvedValue | undefined): number | undefined {
  const value = v?.value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  return typeof value === "string" ? parseFieldNumber(value) : undefined;
}

/** A CSS-wide keyword (ADR 0520): `inherit`, `initial` or `unset`, else null. */
function cssWideKeyword(raw: string): "inherit" | "initial" | "unset" | null {
  const k = raw.trim().toLowerCase();
  return k === "inherit" || k === "initial" || k === "unset" ? k : null;
}

const warnedOnce = new Set<string>();

export const resolveStyle: ResolveStyle = (target, element, component, sheets, parent, warn, known) => {
  const out = new Map<string, ResolvedValue>();
  const fields = fieldsOf(component);
  const warnOnce = (message: string) => {
    if (warnedOnce.has(message)) return;
    warnedOnce.add(message);
    warn(message);
  };

  const env = mediaOf(target);
  const matched = (known ?? matchRules(target, sheets)).declarations;

  // Variables: inherited (the root's from `:root`), then this element's own; an inline style's (`style="--accent: red"`,
  // and Svelte's CSS custom property props) beat the rules', as on the web. Each computes where it's declared.
  const declaredVars = new Map<string, ResolvedValue>(parent ? [...parent].filter(([k]) => isVariable(k)) : rootVariables(sheets, env));
  for (const m of matched) {
    if (isVariable(m.declaration.property)) declaredVars.set(m.declaration.property, { field: m.declaration.property, value: m.declaration.value, source: { kind: "rule", rule: m.rule, declaration: m.declaration, file: m.file } });
  }
  for (const a of element.attributes) {
    if (isVariable(a.name)) declaredVars.set(a.name, { field: a.name, value: a.value, source: { kind: "attribute", attribute: a, file: element.file } });
  }
  const vars = new Map<string, string>();
  for (const [k, v] of computeVariables(declaredVars)) {
    out.set(k, v);
    vars.set(k, String(v.value));
  }

  // ADR 0432: relative lengths. `em` is the element's font size (its parent's inside `font-size`), `rem` the root's (the
  // initial 16px inside the root's own `font-size`), viewport units the canvas in UI pixels.
  const parentFont = fontSizeOf(parent?.get("fontSize")) ?? 16;
  const viewport = viewportOf(target);
  const rem = parent ? (unitsOf(parent)?.rem ?? 16) : 16;
  const fontUnits: UIRelativeUnits = { em: parentFont, rem, viewport };
  let units: UIRelativeUnits = fontUnits;

  /** A declared value with variables substituted, relative lengths in px and math functions worked out (ADR 0422 wave 5, 0432); undefined, warned once, when it can't be. */
  const prepare = (raw: string, where: string, field?: string): string | undefined => {
    const prepared = prepareValue(raw, vars, field === "fontSize" ? fontUnits : units);
    if (prepared.ok) return prepared.value;
    warnOnce(`${where}: ${prepared.problem}`);
    return undefined;
  };

  // ADR 0520: fields a CSS-wide keyword put back on their initial value or on the parent's (`unset` is one of those).
  const keywords = new Map<string, "inherit" | "initial">();
  const put = (field: string, value: unknown, source: ValueSource) => {
    out.set(field, { field, value, source });
    keywords.delete(field);
  };
  const declareKeyword = (field: string, keyword: "inherit" | "initial" | "unset") => {
    for (const f of longhandsOf(field) ?? [field]) {
      if (!fields.has(f) && !INHERITED_FIELDS.has(f)) continue;
      out.delete(f);
      keywords.set(f, keyword === "unset" ? (INHERITED_FIELDS.has(f) ? "inherit" : "initial") : keyword);
    }
  };

  /** A declaration of one of this element's fields or shorthands (a typed shorthand's inherited longhands too, which it passes on). */
  const declare = (field: string, raw: string, source: ValueSource, where: string) => {
    const value = prepare(raw, where, field);
    if (value === undefined) return;
    const declared = declaredFieldsCached(field, value, fields, element.file);
    if (!declared.ok) return warnOnce(`${where}: "${value}" ${declared.problem ?? `isn't a valid ${field} for <${target.tag}>.`}`);
    for (const [f, v] of declared.fields) put(f, cloneValue(v), source);
  };

  /** An inherited field this element doesn't have, which its children inherit (a Panel's color reaches its Text), kept as text. */
  const passOn = (field: string, raw: string, source: ValueSource, where: string) => {
    const value = prepare(raw, where, field);
    if (value === undefined) return;
    const info = passedOnFields(fields).get(field);
    // An invalid value is dropped, as CSS drops invalid declarations, so an earlier valid one still passes on.
    if (info && convertValue(value, info, element.file) === undefined) return warnOnce(`${where}: "${value}" isn't a valid ${field} for <${target.tag}>.`);
    put(field, value, source);
  };

  // ADR 0432: the element's own font size first (what `em` means in its other declarations): the last valid `font-size`
  // (attributes after rules; an invalid one is dropped), else HTML's default for its tag, else inherited, else the
  // initial 16px. ADR 0520: `inherit` and `unset` are the parent's size, `initial` 16px.
  {
    const declared: { raw: string; where: string }[] = [];
    for (const m of matched) if (propertyField(m.declaration.property) === "fontSize") declared.push({ raw: m.declaration.value, where: `${m.file} "${m.rule.selectorText}" ${m.declaration.property}` });
    for (const a of element.attributes) if (!isVariable(a.name) && attributeField(a) === "fontSize") declared.push({ raw: a.value, where: `${element.file} <${element.tag} ${a.name}>` });
    let size: number | undefined;
    for (let i = declared.length - 1; i >= 0 && size === undefined; i--) {
      const keyword = cssWideKeyword(declared[i].raw);
      if (keyword) size = keyword === "initial" ? 16 : parentFont;
      else {
        const value = prepare(declared[i].raw, declared[i].where, "fontSize");
        size = value === undefined ? undefined : parseFieldNumber(value);
      }
    }
    size ??= (tagDefaults(target.tag, parent).find(([f]) => f === "fontSize")?.[1] as number | undefined) ?? parentFont;
    units = { em: size, rem: parent ? rem : size, viewport };
    const stored: UIElementUnits = { ...units, parentEm: parentFont };
    out.set(UNITS_KEY, { field: UNITS_KEY, value: stored, source: { kind: "default" } });
  }

  // Transitions and animations (ADR 0422 wave 4) are cascade data, ordered like the fields.
  const animation = new AnimationCascade();

  // Rules.
  for (const m of matched) {
    const prop = m.declaration.property;
    if (isVariable(prop)) continue;
    if (prop === "content") {
      if (!target.pseudoElement) continue;
      const where = `${m.file} "${m.rule.selectorText}" content`;
      const value = substituteVars(m.declaration.value, vars);
      if (value === undefined) {
        warnOnce(`${where}: "${m.declaration.value}" uses a variable that isn't defined.`);
        continue;
      }
      const parsed = parseContent(value);
      if (!parsed.ok) warnOnce(`${where}: "${value}" ${parsed.problem}`);
      else out.set(CONTENT_KEY, { field: CONTENT_KEY, value: parsed.value, source: { kind: "rule", rule: m.rule, declaration: m.declaration, file: m.file } });
      continue;
    }
    if (isAnimationProperty(prop)) {
      const where = `${m.file} "${m.rule.selectorText}" ${prop}`;
      const value = prepare(m.declaration.value, where);
      if (value !== undefined) animation.declare(prop, value, { kind: "rule", rule: m.rule, declaration: m.declaration, file: m.file }, where, warnOnce);
      continue;
    }
    const field = propertyField(prop);
    if (!isKnownProperty(field)) {
      warnOnce(`${m.file}: unknown property "${prop}" (in "${m.rule.selectorText}").`);
      continue;
    }
    const where = `${m.file} "${m.rule.selectorText}" ${prop}`;
    const source: ValueSource = { kind: "rule", rule: m.rule, declaration: m.declaration, file: m.file };
    const keyword = cssWideKeyword(m.declaration.value);
    if (keyword) declareKeyword(field, keyword);
    else if (isTypedShorthand(field) || fields.has(field) || shorthandApplies(field, fields)) declare(field, m.declaration.value, source, where);
    else if (INHERITED_FIELDS.has(field)) passOn(field, m.declaration.value, source, where);
  }

  // Attributes beat rules. A CSS-wide keyword is one only where it isn't a valid value of the field (`text="initial"` is text).
  for (const a of element.attributes) {
    if (isVariable(a.name)) continue; // declared above, with the rules' variables (an inline `style="--accent: …"`)
    const field = attributeField(a);
    if (!field) continue;
    const where = `${element.file} <${element.tag} ${a.name}>`;
    if (isAnimationProperty(a.name)) {
      const value = prepare(a.value, where);
      if (value !== undefined) animation.declare(a.name, value, { kind: "attribute", attribute: a, file: element.file }, where, warnOnce);
      continue;
    }
    if (!isTypedShorthand(field) && !fields.has(field) && !shorthandApplies(field, fields)) {
      if (!isKnownProperty(field)) warnOnce(`${element.file}: <${element.tag}> has no field "${a.name}".`);
      continue;
    }
    const keyword = cssWideKeyword(a.value);
    if (keyword && !declaredFields(field, keyword, fields, element.file).ok) declareKeyword(field, keyword);
    else declare(field, a.value, { kind: "attribute", attribute: a, file: element.file }, where);
  }

  // ADR 0429: HTML's own defaults for phrasing elements (`<b>` bold, `<a>` underlined…), below every declaration.
  for (const [field, value] of tagDefaults(target.tag, parent)) {
    if (!out.has(field) && !keywords.has(field) && fields.has(field)) out.set(field, { field, value, source: { kind: "default" } });
  }

  // Inheritance: text properties nothing set here come from the parent, and fields declared `inherit` (ADR 0520).
  if (parent) {
    const inherited = new Set(INHERITED_FIELDS);
    for (const [f, keyword] of keywords) if (keyword === "inherit") inherited.add(f);
    for (const name of inherited) {
      if (out.has(name) || keywords.get(name) === "initial") continue;
      const from = parent.get(name);
      if (!from) continue;
      const source: ValueSource = { kind: "inherited", from: target.parent ?? target, source: from.source };
      const info = fields.get(name);
      if (!info) {
        out.set(name, { field: name, value: from.value, source }); // passed on to grandchildren
        continue;
      }
      // A raw string inherited through an element without the field converts here.
      const value = passedOnValue(from.value, info, element.file);
      if (value !== undefined) out.set(name, { field: name, value: cloneValue(value), source });
    }
  }
  animation.finish(out);
  return out;
};
