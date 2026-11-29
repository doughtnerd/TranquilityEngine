// How the editor names a Component type and tells two components on a node apart (ADR 0533): one place for the two
// display rules and the identity the Inspector's cards, menus and messages use.

/** A component's title on its Inspector card: the type without the built-in namespaces (`engine.`, `game.`, `editor.`); a plugin's keeps its own (`particles.ParticleSystem`). */
export const componentTitle = (type: string): string => type.replace(/^(engine|game|editor)\./, "");

/** A component's short name in messages, undo labels and lists: the type without any namespace (`ParticleSystem`). */
export const componentShortName = (type: string): string => type.replace(/^[^.]*\./, "");

/** Whether two entries name the same component on a node: its type and its index among that type's components. */
export const sameComponent = (a: { readonly type: string; readonly index: number }, b: { readonly type: string; readonly index: number }): boolean => a.type === b.type && a.index === b.index;
