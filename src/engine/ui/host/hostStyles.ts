/**
 * The stylesheets every hosted tree shares (ADR 0423, 0519): each registered file's rule data, ordered into one cascade,
 * and what the sheets use (pseudo-classes, `:lang`, structure, `@media`, viewport lengths, `:has()`, pseudo-elements),
 * which tells a tree what kinds of change restyle it.
 */
import type { UIPseudoElement, UIStylesheet } from "../document/types";
import type { UIHasUse } from "../document/cascade";
import { requireCascade } from "./hostCascade";
import { warnOnce } from "./hostWarnings";

/** The registered stylesheets as one cascade, and what they use. */
export interface HostSheets {
  /** Which registration this is: it changes whenever a file's sheet is set or removed. */
  readonly version: number;
  /** The sheets, with cascade order across them. */
  readonly sheets: readonly UIStylesheet[];
  /** Pseudo-classes (`:hover`, `:focus`…): state changes restyle. */
  readonly pseudo: boolean;
  /** `:lang()`: a language change restyles. */
  readonly lang: boolean;
  /** Structural pseudo-classes or sibling combinators (ADR 0422 wave 5): tree changes restyle siblings. */
  readonly structure: boolean;
  /** `@media` rules (ADR 0422 wave 5): a canvas size change restyles the tree. */
  readonly media: boolean;
  /** ADR 0432: viewport lengths (`50vw`): a canvas size change restyles the tree. */
  readonly viewport: boolean;
  /** ADR 0432: how the sheets use `:has()` (null: they don't), so changes inside the tree restyle the elements it may match. */
  readonly has: UIHasUse | null;
  /** ADR 0432: the pseudo-elements the sheets style (`::before`, `::placeholder`, form parts…). */
  readonly pseudoElements: ReadonlySet<UIPseudoElement>;
  /** ADR 0667: an attribute selector names `style`, so an inline style change can change which rules match. */
  readonly styleAttribute: boolean;
}

/** Each registered stylesheet by its file, in registration order: rule data, parsed when its component compiled. */
const styleSources = new Map<string, UIStylesheet>();
let styleVersion = 0;
let current: HostSheets = { version: -1, sheets: [], pseudo: false, lang: false, structure: false, media: false, viewport: false, has: null, pseudoElements: new Set(), styleAttribute: false };

/**
 * Set (or with null, remove) the stylesheet `file` contributes to every hosted tree: a Svelte component's
 * CSS (`css: 'external'`) or an imported `.css` file, as rule data parsed when it compiled (ADR 0423: games
 * ship no CSS parser). Registering a file again replaces it (hot reload), keeping its place in the cascade
 * order; registering equal data again changes nothing.
 */
export function setUIHostStyles(file: string, css: UIStylesheet | null): void {
  const was = styleSources.get(file);
  if (css === null) {
    if (was === undefined) return;
    styleSources.delete(file);
  } else {
    if (was === css || (was && sameSheet(was, css))) return;
    styleSources.set(file, css);
  }
  styleVersion++;
}

/** Rule data equal to what's registered: a module evaluated again (a relink) with the same CSS. */
function sameSheet(a: UIStylesheet, b: UIStylesheet): boolean {
  return a.rules.length === b.rules.length && JSON.stringify(a) === JSON.stringify(b);
}

/** The registered stylesheets, ordered again when a registration changed since (the cascade must be loaded). */
export function hostSheets(): HostSheets {
  if (current.version === styleVersion) return current;
  const P = requireCascade();
  let order = 0;
  const sheets: UIStylesheet[] = [];
  for (const [file, source] of styleSources) {
    const sheet = { ...source, file, rules: source.rules.map((r, i) => ({ ...r, order: order + i })) };
    order += sheet.rules.length;
    for (const p of sheet.problems) warnOnce(p.message);
    sheets.push(sheet);
  }
  current = {
    version: styleVersion,
    sheets,
    pseudo: P.usesPseudo(sheets),
    lang: P.usesLang(sheets),
    structure: P.usesStructure(sheets),
    media: P.usesMedia(sheets),
    viewport: P.usesViewportUnits(sheets),
    has: P.hasUse(sheets),
    pseudoElements: P.pseudoElementsUsed(sheets),
    styleAttribute: P.usesStyleAttribute(sheets),
  };
  return current;
}

/** The stylesheets as last ordered by `hostSheets`, without ordering them again. */
export function lastSheets(): HostSheets {
  return current;
}
