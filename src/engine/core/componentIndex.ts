/**
 * @internal A World's component storage (ADR 0012, 0528): each node's components in its order, and every live
 * component by type (each class up its prototype chain, below `Component`), in creation sequence. Lifecycle
 * (awake, enable, hooks) is not this module's: see `behaviourLifecycle.ts`.
 */
import { Component } from "./Component";
import { removeItem } from "./removeItem";

/** What `ofType` answers for a type with no components (shared: no array per call). */
const NO_COMPONENTS: readonly Component[] = Object.freeze([]);

export class ComponentIndex {
  private readonly byEntity: Component[][] = [];
  private readonly byType = new Map<Function, Component[]>();
  private seq = 0;

  /** Node `e`'s components, in its order (the live list: copy it before changing components while walking it). */
  of(e: number): readonly Component[] {
    return this.byEntity[e];
  }

  /** Every live component of `type` (subclasses included), in creation sequence. */
  ofType<T extends Component>(type: abstract new () => T): readonly T[] {
    return (this.byType.get(type) ?? NO_COMPONENTS) as T[];
  }

  /** Every component, node by node (the replacement pass of a script reload reads it). */
  *all(): Iterable<Component> {
    for (const list of this.byEntity) if (list) yield* list;
  }

  /** Give node `e` an empty list (a node allocated or freed). */
  reset(e: number): void {
    this.byEntity[e] = [];
  }

  /** Add `c` to node `e`, last, with the next creation sequence number. */
  add(e: number, c: Component): void {
    c._seq = ++this.seq;
    this.byEntity[e].push(c);
    for (const t of typesOf(c)) {
      let list = this.byType.get(t);
      if (!list) this.byType.set(t, (list = []));
      list.push(c);
    }
  }

  /** Take `c` out of its node's list and the type lists. */
  remove(c: Component): void {
    removeItem(this.byEntity[c._node.entity], c);
    this.unindex(c);
  }

  /** Put `next` in `old`'s place on its node, and in the type lists by its sequence number (a script reload, ADR 0125). */
  replace(old: Component, next: Component): void {
    const list = this.byEntity[old._node.entity];
    list[list.indexOf(old)] = next;
    this.unindex(old);
    for (const t of typesOf(next)) {
      let of = this.byType.get(t);
      if (!of) this.byType.set(t, (of = []));
      of.push(next);
      of.sort((a, b) => a._seq - b._seq);
    }
  }

  /**
   * Put node `e`'s components in the order of `ordered` (the same components): its list, and the sequence numbers
   * that order hooks within one node (ADR 0007, 0029).
   */
  reorder(e: number, ordered: readonly Component[]): void {
    const current = this.byEntity[e];
    if (ordered.length !== current.length || !ordered.every((c) => current.includes(c))) throw new Error("_reorderComponents: not the same components.");
    const seqs = current.map((c) => c._seq).sort((a, b) => a - b);
    ordered.forEach((c, i) => (c._seq = seqs[i]));
    this.byEntity[e] = [...ordered];
  }

  private unindex(c: Component): void {
    for (const t of typesOf(c)) {
      const list = this.byType.get(t);
      if (list) removeItem(list, c);
    }
  }
}

/** The classes a component is indexed under: its own and each base class, stopping at `Component`. */
function* typesOf(c: Component): Iterable<Function> {
  for (let t: Function | null = c.constructor; t && t !== Component && t !== Object; t = Object.getPrototypeOf(t)) yield t;
}
