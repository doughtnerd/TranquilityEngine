/**
 * What a set of UI stylesheets uses (ADR 0422 wave 5, 0432; split out of the cascade by ADR 0520), so the UI host
 * restyles only on the changes that can matter: state changes for pseudo-classes, tree changes for structural
 * selectors and `:has()`, canvas resizes for `@media` and viewport lengths, language changes for `:lang()`.
 */
import { hasViewportUnits } from "./cssMath";
import { sameTag, selectorUses } from "./selectorMatch";
import type { Selector, StyleRule, UIPseudoElement, UIStylesheet } from "./types";

/** ADR 0432: the pseudo-elements the rules of these sheets style (empty: none). */
export function pseudoElementsUsed(sheets: readonly { rules: readonly StyleRule[] }[]): ReadonlySet<UIPseudoElement> {
  const out = new Set<UIPseudoElement>();
  for (const s of sheets) for (const r of s.rules) for (const sel of r.selectors) if (sel.pseudoElement) out.add(sel.pseudoElement);
  return out;
}

/** True when any rule of these sheets uses a structural pseudo-class or a sibling combinator (so moving, adding and removing elements restyles their siblings). */
export function usesStructure(sheets: readonly { rules: readonly StyleRule[] }[]): boolean {
  return sheets.some((s) => s.rules.some((r) => r.selectors.some((sel) => sel.parts.some((p, i) => i > 0 && (p.combinator === "+" || p.combinator === "~")) || selectorUses(sel, (p) => !!p.nth?.length || !!p.empty))));
}

/** True when any rule of these sheets is inside `@media` (so the rules match again when the canvas size changes). */
export function usesMedia(sheets: readonly { rules: readonly StyleRule[] }[]): boolean {
  return sheets.some((s) => s.rules.some((r) => !!r.media?.length));
}

/** True when any rule of these sheets uses a pseudo-class (so elements restyle when their state changes). */
export function usesPseudo(sheets: readonly { rules: readonly StyleRule[] }[]): boolean {
  return sheets.some((s) => s.rules.some((r) => r.selectors.some((sel) => selectorUses(sel, (p) => p.pseudo.length > 0))));
}

/**
 * ADR 0432: how changes inside the tree restyle the elements whose `:has()` may match differently, for sheets using it
 * (null when none does). `anchors`: the compounds holding a `:has()` (tag, id and classes; `any` when one has none),
 * so only ancestors that could be one restyle. `deep`: a `:has()` compound isn't the subject of its selector (`.card:has(.x)
 * .title`), so an anchor restyles with its parent's subtree. `siblings`: a relative selector starts with `+` or `~`, so
 * earlier siblings can be anchors too.
 */
export interface UIHasUse {
  readonly anchors: readonly { readonly tag: string | null; readonly id: string | null; readonly classes: readonly string[] }[];
  readonly any: boolean;
  readonly deep: boolean;
  readonly siblings: boolean;
}

export function hasUse(sheets: readonly { rules: readonly StyleRule[] }[]): UIHasUse | null {
  const anchors: { tag: string | null; id: string | null; classes: readonly string[] }[] = [];
  let any = false, deep = false, siblings = false, found = false;
  const visit = (sel: Selector, subject: boolean) => {
    sel.parts.forEach((p, i) => {
      const s = p.selector;
      const isSubject = subject && i === sel.parts.length - 1;
      if (s.has?.length) {
        found = true;
        if (!isSubject) deep = true;
        if (!s.tag && !s.id && !s.classes.length) any = true;
        else anchors.push({ tag: s.tag, id: s.id, classes: s.classes });
        for (const list of s.has) for (const rel of list) if (rel.parts[0].combinator === "+" || rel.parts[0].combinator === "~") siblings = true;
      }
      for (const g of s.is ?? []) for (const x of g.selectors) visit(x, isSubject);
      for (const list of s.not ?? []) for (const x of list) visit(x, isSubject);
      for (const n of s.nth ?? []) for (const x of n.of ?? []) visit(x, false);
    });
  };
  for (const sheet of sheets) for (const r of sheet.rules) for (const sel of r.selectors) visit(sel, true);
  return found ? { anchors, any, deep, siblings } : null;
}

/** ADR 0432: true when an element with this tag, id and classes could be the anchor of one of the sheets' `:has()`. */
export function couldAnchorHas(use: UIHasUse, tag: string, id: string | null, classes: readonly string[]): boolean {
  if (use.any) return true;
  return use.anchors.some((a) => (!a.tag || sameTag(a.tag, tag)) && (!a.id || a.id === id) && a.classes.every((c) => classes.includes(c)));
}

/** ADR 0432: true when any declaration of these sheets (keyframes included) has a viewport length, so a canvas resize restyles. */
export function usesViewportUnits(sheets: readonly UIStylesheet[]): boolean {
  return sheets.some((s) => s.rules.some((r) => r.declarations.some((d) => hasViewportUnits(d.value))) || (s.keyframes ?? []).some((k) => k.frames.some((f) => f.declarations.some((d) => hasViewportUnits(d.value)))));
}

/**
 * ADR 0667: true when an attribute selector of these sheets names `style` (`[style]`, `[style*="left"]`, inside `:is()`,
 * `:not()`, `:has()` and `:nth-child(of …)` too), so an inline style change can change which rules match.
 */
export function usesStyleAttribute(sheets: readonly { rules: readonly StyleRule[] }[]): boolean {
  return sheets.some((s) => s.rules.some((r) => r.selectors.some((sel) => selectorUses(sel, (p) => !!p.attributes?.some((a) => a.name.toLowerCase() === "style")))));
}

/** True when any rule of these sheets uses `:lang()` (so elements restyle when the language changes, ADR 0356 §4). */
export function usesLang(sheets: readonly { rules: readonly StyleRule[] }[]): boolean {
  return sheets.some((s) => s.rules.some((r) => r.selectors.some((sel) => selectorUses(sel, (p) => p.lang.length > 0))));
}
