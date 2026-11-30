/**
 * @internal How a component type id is shown (ADR 0533, 0559): the two display rules, owned here so the engine's
 * component catalog, the editor and the editor SDK name components the same way. A type id is `namespace.Name`
 * (`engine.Camera`, `game.Bird`, `particles.ParticleSystem`); a bare `Name` has no namespace.
 */

/** A component's title on its Inspector card: the type without the built-in namespaces (`engine.`, `game.`, `editor.`); a plugin's keeps its own (`particles.ParticleSystem`). */
export const componentTitle = (type: string): string => type.replace(/^(engine|game|editor)\./, "");

/** A component's short name in messages, undo labels and lists: the type without any namespace (`ParticleSystem`). */
export const componentShortName = (type: string): string => type.replace(/^[^.]*\./, "");
