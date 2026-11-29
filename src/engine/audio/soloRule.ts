/**
 * The solo rule (ADR 0344, 0171 §6.6; ADR 0529): which buses stay heard while some are soloed. One copy for the
 * runtime's mixer (its `monitor` lane) and the Studio's gain breakdown, so what the board shows is what plays.
 *
 * With no bus soloed every bus is heard. With any soloed (several union), a bus is heard when it is soloed, lies under
 * a soloed bus (a descendant), is on the way to one (an ancestor), is a return (returns stay audible, fed by the sends
 * of what is heard), or is on a return's way out (its output chain).
 *
 * Pure; no plugin, no DOM.
 */

/** The tree the rule walks: buses and returns by name (a return's parent is its output). */
export interface SoloTree {
  /** The parent of `name` (a return's output); null or undefined at the root or for an unknown name. */
  parentOf(name: string): string | null | undefined;
  /** The returns' names. */
  readonly returns: Iterable<string>;
}

/** `name` and the buses above it to the root, nearest first (a cycle ends the walk). */
export function chainOf(tree: SoloTree, name: string): string[] {
  const out: string[] = [];
  for (let n: string | null | undefined = name; n != null && !out.includes(n); n = tree.parentOf(n)) out.push(n);
  return out;
}

/** Whether `name` is heard while `soloed` are soloed (true when none is). */
export function audibleUnderSolo(tree: SoloTree, name: string, soloed: Iterable<string>): boolean {
  const solos = [...soloed];
  if (solos.length === 0) return true;
  const returns = [...tree.returns];
  if (returns.includes(name)) return true;
  if (chainOf(tree, name).some((n) => solos.includes(n))) return true;
  for (const s of solos) if (chainOf(tree, s).includes(name)) return true;
  for (const r of returns) if (chainOf(tree, r).includes(name)) return true;
  return false;
}
