/**
 * How mappings, triggers and accessibility settings name actions (ADR 0336, 0542): `"set.Id:action"`, or a bare name
 * that means the first set, in definition order, with an action of that name. The evaluator, rebinding, prompts and
 * the scripting face all resolve names here.
 */
import { actionSets, type ActionInfo, type ActionSetDef } from "./actions";

/** An action's key in per-player tables and trace maps: `"set.Id:action"`. */
export const actionKey = (set: ActionSetDef, a: ActionInfo): string => `${set.id}:${a.name}`;

/**
 * The action `name` names among `sets` (in definition order): `"set.Id:action"`, or a bare name in the first set that
 * has it; null when none does. Generic so that lists of set descriptions resolve by the same rule.
 */
export function findAction<A extends { readonly name: string }, S extends { readonly id: string; readonly actions: readonly A[] }>(name: string, sets: readonly S[]): { set: S; action: A } | null {
  const colon = name.lastIndexOf(":");
  if (colon > 0) {
    const set = sets.find((s) => s.id === name.slice(0, colon));
    const action = set?.actions.find((a) => a.name === name.slice(colon + 1));
    return set && action ? { set, action } : null;
  }
  for (const set of sets) {
    const action = set.actions.find((a) => a.name === name);
    if (action) return { set, action };
  }
  return null;
}

/** Find the action a mapping names among the defined sets: `"set.Id:action"`, or a bare name in the first set that has it. */
export function resolveAction(name: string): { set: ActionSetDef; action: ActionInfo } | null {
  return findAction(name, actionSets());
}

/** The action a trigger of a mapping in `set` reads: a bare name is `set`'s own action, a qualified one any set's. */
export function resolveActionFrom(set: ActionSetDef, name: string): { set: ActionSetDef; action: ActionInfo } | null {
  if (name.includes(":")) return resolveAction(name);
  const action = set.actions.find((a) => a.name === name);
  return action ? { set, action } : null;
}

/** Whether two action names (bare or `"set.Id:action"`) name the same action; names that resolve to none compare as text. */
export function sameAction(a: string, b: string): boolean {
  if (a === b) return true;
  const x = resolveAction(a);
  const y = resolveAction(b);
  return !!x && !!y && x.set === y.set && x.action === y.action;
}

/** Whether a list of names (an accessibility setting's) names `set`'s `a`, bare or qualified. */
export function namesAction(list: readonly string[] | undefined, set: ActionSetDef, a: ActionInfo): boolean {
  return !!list?.some((n) => n === a.name || n === actionKey(set, a));
}
