/**
 * Inline style text (ADR 0519): an element's `style` attribute read into declarations, and a CSSOM property name
 * (`backgroundColor`, `cssFloat`) as its CSS name. The UI host reads inline styles with it, and the Svelte renderer's
 * `style` object and SVG shapes read and rewrite them with it, so they split declarations the same way.
 */
import { kebabCase } from "./propertyNames";

/** `a: b; c: url(x;y)` → declarations in order, splitting on semicolons outside parentheses and quotes. */
export function inlineDeclarations(style: string): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  const take = (end: number) => {
    const decl = style.slice(start, end);
    const colon = decl.indexOf(":");
    if (colon > 0) {
      const name = decl.slice(0, colon).trim();
      const value = decl.slice(colon + 1).trim();
      if (name) out.push({ name, value });
    }
    start = end + 1;
  };
  for (let i = 0; i < style.length; i++) {
    const ch = style[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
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
