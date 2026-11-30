/**
 * @internal How a node's components are numbered by type (ADR 0551): component #n of a type is the nth component on
 * the node, in its order, whose class is exactly that type, not a subclass. `getBehaviors(T)[n]` is not the same:
 * it also matches subclasses, so a Boss extends Enemy before an Enemy would be Enemy #0 there. The editor (listing,
 * field writes, component gizmos) and replication (layouts, strings, enabled state, a ghost's components) number
 * components here, so both sides of a link, and the editor and the scene files it writes, agree.
 */
import type { Component } from "./Component";
import type { GameObject } from "./GameObject";

/** The components on `node` whose class is exactly `type`, in node order: entry n is component #n of `type`. */
export function componentsOfExactly<T extends Component>(node: GameObject, type: abstract new () => T): T[] {
  return node.world._componentsOf(node.entity).filter((c): c is T => c.constructor === type);
}

/** Component #`index` of exactly `type` on `node`, or undefined if it has fewer. */
export function componentAt<T extends Component>(node: GameObject, type: abstract new () => T, index: number): T | undefined {
  let n = 0;
  for (const c of node.world._componentsOf(node.entity)) if (c.constructor === type && n++ === index) return c as T;
  return undefined;
}

/** Each of `components` (one node's, in its order) with its number among those of exactly its class. */
export function numberComponents(components: readonly Component[]): { readonly component: Component; readonly index: number }[] {
  const seen = new Map<Function, number>();
  return components.map((component) => {
    const index = seen.get(component.constructor) ?? 0;
    seen.set(component.constructor, index + 1);
    return { component, index };
  });
}
