/**
 * From a value as declared to the text a field converts (ADR 0422 wave 5, 0432; gathered from the cascade by ADR 0520):
 * `var()` substituted, relative lengths (`em`, `rem`, viewport units) in px, math functions worked out. Rules, inline
 * styles and keyframes all take this one path. Also custom properties' computed values and the units an element's
 * relative lengths resolve against.
 */
import { resolveMath, resolveRelativeUnits, type UIRelativeUnits } from "./cssMath";
import type { ResolvedValue } from "./types";

/** A custom property's key in a resolved map: `--name` (variables inherit, like the text properties). */
export const isVariable = (key: string): boolean => key.startsWith("--");

/** A variable `substitute`'s lookup found in a cycle: the whole value is invalid, whatever its fallbacks. */
const CYCLE = Symbol("cycle");

/**
 * `var(--x)` and `var(--x, fallback)` substituted by `lookup` (the variable's value, undefined when it has none or its
 * value is invalid, so the fallback applies); undefined when one has neither.
 */
function substitute(value: string, lookup: (name: string) => string | undefined | typeof CYCLE): string | undefined {
  if (!value.includes("var(")) return value;
  let out = "";
  let i = 0;
  while (i < value.length) {
    const at = value.indexOf("var(", i);
    if (at < 0) {
      out += value.slice(i);
      break;
    }
    out += value.slice(i, at);
    // Find the matching close paren.
    let level = 0;
    let j = at + 3;
    for (; j < value.length; j++) {
      if (value[j] === "(") level++;
      else if (value[j] === ")" && --level === 0) break;
    }
    const inner = value.slice(at + 4, j);
    const comma = inner.indexOf(",");
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma < 0 ? undefined : inner.slice(comma + 1).trim();
    const found = lookup(name);
    if (found === CYCLE) return undefined;
    // CSS: a variable without a valid value takes its var()'s fallback.
    const resolved = found ?? (fallback === undefined ? undefined : substitute(fallback, lookup));
    if (resolved === undefined) return undefined;
    out += resolved;
    i = j + 1;
  }
  return out;
}

/**
 * `var(--x)` and `var(--x, fallback)` substituted from `vars`; undefined when a variable is missing (or its own value
 * can't be substituted) and has no fallback.
 */
export function substituteVars(value: string, vars: ReadonlyMap<string, string>, depth = 0): string | undefined {
  if (!value.includes("var(")) return value;
  if (depth > 8) return undefined;
  return substitute(value, (name) => {
    const declared = vars.get(name);
    return declared === undefined ? undefined : substituteVars(declared, vars, depth + 1);
  });
}

/**
 * Custom properties' computed values: each with the `var()`s in it substituted where it's declared, as CSS computes them,
 * so a child's own `--b` doesn't change the `--a: var(--b)` it inherits. A variable whose value can't be substituted
 * (a missing variable without a fallback, or one in a cycle, fallbacks or not) is invalid and dropped, so var()s naming
 * it take their fallbacks. Values already computed (inherited) have no `var()` left and stay as they are.
 */
export function computeVariables(declared: ReadonlyMap<string, ResolvedValue>): Map<string, ResolvedValue> {
  const text = new Map<string, string>();
  for (const [k, v] of declared) text.set(k, String(v.value));
  const done = new Map<string, string | null>(); // null: invalid
  const stack: string[] = [];
  const inCycle = new Set<string>();
  const compute = (k: string): string | null => {
    const known = done.get(k);
    if (known !== undefined) return known;
    const raw = text.get(k)!;
    stack.push(k);
    const value = substitute(raw, (name) => {
      if (!text.has(name)) return undefined;
      const at = stack.indexOf(name);
      if (at >= 0) {
        for (let i = at; i < stack.length; i++) inCycle.add(stack[i]);
        return CYCLE;
      }
      return compute(name) ?? undefined;
    });
    stack.pop();
    const result = value === undefined || inCycle.has(k) ? null : value;
    done.set(k, result);
    return result;
  };
  const out = new Map<string, ResolvedValue>();
  for (const [k, v] of declared) {
    const computed = compute(k);
    if (computed === null) continue;
    out.set(k, computed === text.get(k) ? v : { ...v, value: computed });
  }
  return out;
}

/**
 * ADR 0432: the resolved-map key holding what an element's relative lengths resolved against (`UIRelativeUnits`: its
 * font size for `em`, the root's for `rem`, the canvas for viewport units); never a field. Children read the root's
 * font size from their parent's, and keyframes convert with the element's.
 */
export const UNITS_KEY = "@units";

/** What an element's relative lengths resolved against (`UNITS_KEY`): `em` its font size, `parentEm` its parent's (`em` inside `font-size`). */
export interface UIElementUnits extends UIRelativeUnits {
  readonly parentEm: number;
}

/** The units an element's relative lengths resolve against (`UNITS_KEY`), or null when it has none. */
export function unitsOf(resolved: ReadonlyMap<string, ResolvedValue> | null | undefined): UIElementUnits | null {
  return (resolved?.get(UNITS_KEY)?.value as UIElementUnits | undefined) ?? null;
}

/** The units a declaration of `field` takes from an element's (`em` inside `font-size` is its parent's); the initial ones without. */
function unitsFor(field: string, units: UIElementUnits | null): UIRelativeUnits {
  if (!units) return { em: 16, rem: 16, viewport: null };
  return field === "fontSize" ? { em: units.parentEm, rem: units.rem, viewport: units.viewport } : units;
}

/** ADR 0432: a value with an element's relative lengths in px (`em` inside `font-size` is its parent's), or undefined when a viewport length can't resolve. */
export function withElementUnits(value: string, field: string, units: UIElementUnits | null): string | undefined {
  return resolveRelativeUnits(value, unitsFor(field, units));
}

/**
 * A declared value with variables substituted, relative lengths in px (against `units`) and math functions worked out,
 * or why it can't be (the message quotes the value, for `where: message` warnings).
 */
export function prepareValue(raw: string, vars: ReadonlyMap<string, string>, units: UIRelativeUnits): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly problem: string } {
  const substituted = substituteVars(raw, vars);
  if (substituted === undefined) return { ok: false, problem: `"${raw}" uses a variable that isn't defined.` };
  const lengths = resolveRelativeUnits(substituted, units);
  if (lengths === undefined) return { ok: false, problem: `"${substituted}" uses a viewport length before the canvas size is known.` };
  const math = resolveMath(lengths);
  return math.ok ? { ok: true, value: math.value } : { ok: false, problem: `"${lengths}" ${math.problem}` };
}

/** `prepareValue` for a declaration of `field` on an element whose units are `units` (`UNITS_KEY`; keyframes, runtime animations). */
export function prepareElementValue(raw: string, field: string, vars: ReadonlyMap<string, string>, units: UIElementUnits | null): ReturnType<typeof prepareValue> {
  return prepareValue(raw, vars, unitsFor(field, units));
}
