/**
 * Inline style text (ADR 0519): an element's `style` attribute read into declarations, and a CSSOM property name
 * (`backgroundColor`, `cssFloat`) as its CSS name. The UI host reads inline styles with it, and the Svelte renderer's
 * `style` object and SVG shapes read and rewrite them with it, so they split declarations the same way.
 */
import { kebabCase } from "./propertyNames";
import { stripCssComments } from "./cssTokens";

/**
 * `a: b; c: url(x;y)` → declarations in order, splitting on semicolons outside parentheses, quotes and comments. ADR
 * 0585: as a stylesheet's, a name is lowercase (a custom property's kept as written) and a value has its comments and
 * `!important` (which the UI doesn't support, as the DOM's `style.color` doesn't show it) taken out.
 */
export function inlineDeclarations(style: string): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  const take = (end: number) => {
    const decl = stripCssComments(style.slice(start, end));
    const colon = decl.indexOf(":");
    if (colon > 0) {
      const raw = decl.slice(0, colon).trim();
      const name = raw.startsWith("--") ? raw : raw.toLowerCase();
      const value = decl.slice(colon + 1).replace(/\s*!\s*important\s*$/i, "").trim();
      if (name) out.push({ name, value });
    }
    start = end + 1;
  };
  for (let i = 0; i < style.length; i++) {
    const ch = style[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "/" && style[i + 1] === "*") {
      const close = style.indexOf("*/", i + 2);
      i = close < 0 ? style.length : close + 1;
    } else if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === ";" && depth === 0) take(i);
  }
  take(style.length);
  return out;
}

/** A CSSOM property name as CSS writes it: `backgroundColor` → `background-color`, `cssFloat` → `float`; `--custom` as is. */
export function cssPropertyName(name: string): string {
  if (name.startsWith("--")) return name;
  return name === "cssFloat" ? "float" : kebabCase(name);
}
