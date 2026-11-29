/**
 * @internal How a script reload replaces component instances (ADR 0125; split out of World in 0528): which
 * components get a replacement, and how a replacement takes over its old instance's state, with references to other
 * replaced components re-pointed. The World does the rest (lifecycle, its indexes, queues).
 */
import { Component } from "./Component";

/** A component's engine state, never copied when a reloaded script's component is swapped (ADR 0125). */
const SWAP_SKIPPED = new Set(["_node", "_enabled", "_active", "_awoken", "_started", "_destroyed", "_seq", "_wait", "_abort"]);

export class ScriptSwap {
  /** Each replaced component and its new, not yet attached instance, in the order the components were listed. */
  readonly replaced = new Map<Component, Component>();
  private readonly classes = new Map<Function, Function>();

  /** Plan the replacements of `components`: one for each live component whose class `classFor` replaces. */
  constructor(components: Iterable<Component>, classFor: (old: Function) => (new () => Component) | undefined) {
    for (const c of components) {
      if (c._destroyed) continue;
      const next = classFor(c.constructor);
      if (!next || next === c.constructor) continue;
      this.replaced.set(c, new next());
      this.classes.set(c.constructor, next);
    }
  }

  /** Static properties (`static instance`) carry over to the new classes, re-pointed. */
  carryStatics(): void {
    for (const [old, next] of this.classes) {
      for (const key of Object.keys(old)) {
        try {
          (next as unknown as Record<string, unknown>)[key] = this.remap((old as unknown as Record<string, unknown>)[key]);
        } catch {
          // a read-only static: the new class keeps its own
        }
      }
    }
  }

  /** `next` takes `old`'s own properties (re-pointed) and its engine state: node, enabled, awoken, started, sequence. */
  carryState(old: Component, next: Component): void {
    for (const key of Object.keys(old)) {
      if (SWAP_SKIPPED.has(key)) continue;
      try {
        (next as unknown as Record<string, unknown>)[key] = this.remap((old as unknown as Record<string, unknown>)[key]);
      } catch {
        // an accessor-only property on the new class: it keeps its own
      }
    }
    next._node = old._node;
    next._enabled = old._enabled;
    next._awoken = old._awoken;
    next._started = old._started;
    next._seq = old._seq;
  }

  /** A value with references to replaced components re-pointed: the value itself, or inside an array, Map or Set (in place). */
  private remap(value: unknown): unknown {
    const replaced = this.replaced;
    if (value instanceof Component) return replaced.get(value) ?? value;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) if (value[i] instanceof Component && replaced.has(value[i])) value[i] = replaced.get(value[i]);
    } else if (value instanceof Map) {
      for (const [k, v] of value) if (v instanceof Component && replaced.has(v)) value.set(k, replaced.get(v));
    } else if (value instanceof Set) {
      for (const v of [...value]) if (v instanceof Component && replaced.has(v)) (value.delete(v), value.add(replaced.get(v)));
    }
    return value;
  }
}
