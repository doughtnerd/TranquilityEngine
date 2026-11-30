// How the editor names a Component type and tells two components on a node apart (ADR 0533): the two display rules
// (owned by the engine's core so its component catalog names types the same way, ADR 0559) and the identity the
// Inspector's cards, menus and messages use.

export { componentShortName, componentTitle } from "../engine/editor";

/** Whether two entries name the same component on a node: its type and its index among that type's components. */
export const sameComponent = (a: { readonly type: string; readonly index: number }, b: { readonly type: string; readonly index: number }): boolean => a.type === b.type && a.index === b.index;
