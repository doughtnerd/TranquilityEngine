/**
 * Query terms beyond "has this" (ADR 0684): `any(A, B, …)`, a node with at least one of them, its row holding each one's
 * view or null; `none(A, …)`, a node with none of them. Plain frozen values, compared by what they name, so
 * `state.query(Ship, none(ControlledBy))` called every frame finds the query it made the first time.
 */
import type { DataComponentDef } from "./data";
import type { AnyTerm, NoneTerm, QueryTerm } from "./systemTypes";

const isDef = (d: unknown): d is DataComponentDef =>
  typeof d === "object" && d !== null && typeof (d as { id?: unknown }).id === "string" && typeof (d as { key?: unknown }).key === "string" && "layout" in d;

function terms<K extends "any" | "none">(kind: K, defs: readonly unknown[]): { readonly kind: K; readonly defs: readonly DataComponentDef[] } {
  if (defs.length === 0) throw new Error(`${kind}(): name at least one data component.`);
  for (const d of defs) if (!isDef(d)) throw new Error(`${kind}(): every term must be a data component (from defineComponent); Transform and behaviours can't be named here.`);
  if (new Set(defs).size !== defs.length) throw new Error(`${kind}(): a data component is named twice.`);
  return Object.freeze({ kind, defs: Object.freeze([...(defs as DataComponentDef[])]) });
}

/**
 * A query term matching nodes with at least one of `defs`. In a row each one's view is under its key, or null when the
 * node lacks it: `if (r.ship) …` narrows it. `query.column(Ship)` works for these too; `columns.has(i)` says whether
 * row `i` has it.
 */
export function any<const D extends readonly DataComponentDef[]>(...defs: D): AnyTerm<D> {
  return terms("any", defs) as unknown as AnyTerm<D>;
}

/** A query term matching nodes with none of `defs`. Their views aren't in the row. */
export function none<const D extends readonly DataComponentDef[]>(...defs: D): NoneTerm<D> {
  return terms("none", defs) as unknown as NoneTerm<D>;
}

/** @internal Whether `t` is an `any(…)` term. */
export const isAnyTerm = (t: QueryTerm): t is AnyTerm => typeof t === "object" && (t as { kind?: unknown }).kind === "any";
/** @internal Whether `t` is a `none(…)` term. */
export const isNoneTerm = (t: QueryTerm): t is NoneTerm => typeof t === "object" && (t as { kind?: unknown }).kind === "none";

/** @internal Whether two terms name the same thing: the same component (or Transform), or the same kind over the same components in order. */
export function sameTerm(a: QueryTerm, b: QueryTerm): boolean {
  if (a === b) return true;
  const ka = (a as { kind?: unknown }).kind;
  if ((ka !== "any" && ka !== "none") || ka !== (b as { kind?: unknown }).kind) return false;
  const x = (a as AnyTerm).defs, y = (b as AnyTerm).defs;
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}
