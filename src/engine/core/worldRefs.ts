/**
 * @internal How a World's data components hold references to its nodes (ADR 0683): a reference is the node's slot and
 * generation, resolved back to the node (or its component of the field's class) while that node lives, and shown in
 * plain JSON as `{ "$node": <scene id or "#slot:generation"> }`.
 */
import { Component } from "./Component";
import { GameObject } from "./GameObject";
import { parseRefId, refId, type RefTarget } from "./layout";
import type { RefResolver } from "./dataStore";

/** What references need from their World. */
export interface RefWorld {
  /** Scene ids by slot (`""`/undefined for nodes made at runtime). */
  readonly ids: readonly string[];
  readonly generations: Uint32Array;
  isAlive(e: number, generation: number): boolean;
  handle(e: number): GameObject;
}

export class WorldRefs implements RefResolver {
  constructor(private readonly world: RefWorld) {}

  resolve(slot: number, generation: number, target: RefTarget): object | null {
    if (slot === 0 || !this.world.isAlive(slot, generation)) return null;
    const node = this.world.handle(slot);
    if (target === GameObject) return node;
    // The node's own component, or one on its component nodes (ADR 0009), as `ref(Hud)` documents.
    return node.getBehaviorInComponents(target as unknown as abstract new () => Component);
  }

  locate(value: unknown, target: RefTarget, out: Uint32Array): void {
    out[0] = out[1] = 0;
    if (value === null || value === undefined) return;
    const node = value instanceof GameObject ? value : value instanceof Component ? value.node : null;
    if (!node) {
      if (typeof value === "object" && parseRefId((value as { $node?: unknown }).$node, out)) return;
      throw new TypeError(`A ref(${target.name || "?"}) field takes a node, a component on one, or null.`);
    }
    if ((node.world as unknown) !== (this.world as unknown)) throw new Error(`A ref(${target.name || "?"}) field can't point at "${node.name}": it's in another World (references stay in their own World).`);
    out[0] = node.entity;
    out[1] = node.generation;
  }

  read(slot: number, generation: number): unknown {
    if (slot === 0 || !this.world.isAlive(slot, generation)) return null;
    return { $node: this.world.ids[slot] || refId(slot, generation) };
  }

  write(value: unknown, target: RefTarget, out: Uint32Array): void {
    const id = value !== null && typeof value === "object" ? (value as { $node?: unknown }).$node : undefined;
    if (typeof id === "string" && !id.startsWith("#")) {
      // A scene id: the node with it, if this World has exactly that id (scene loading resolves these first).
      const { ids, generations } = this.world;
      for (let e = 1; e < ids.length; e++) {
        if (ids[e] === id && this.world.isAlive(e, generations[e]!)) {
          this.locate(this.world.handle(e), target, out);
          return;
        }
      }
      throw new Error(`No node with id "${id}" for a ref(${target.name || "?"}) field.`);
    }
    this.locate(value, target, out);
  }
}

/**
 * The plain form of what a reference reads (a node, a component on one, or null), `{ $node }` as a row's JSON shows
 * it: for code that copies a row's view into plain data (UI view props, ADR 0681).
 */
export function plainRefOf(value: unknown): { readonly $node: string } | null {
  const node = value instanceof GameObject ? value : value instanceof Component ? value.node : null;
  if (!node?.isValid) return null;
  return { $node: node.world.ids[node.entity] || refId(node.entity, node.generation) };
}
