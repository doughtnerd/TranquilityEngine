/**
 * Mounting a component on a UI tree's canvas: what `UIView` does (ADR 0423).
 */
/// <reference path="./svelte-modules.d.ts" />
import { flushSync, mount, unmount, type Component } from "svelte";
import { proxy } from "svelte/internal/client";
import type { UIHostTree } from "../../../engine/ui/host/UIHost";
import { UIRenderElement } from "./nodes";
import { hostedNodes, mountedTrees } from "./page";
import renderer from "./rendererHooks";

/** A mounted component. */
export interface MountedView {
  /** The node the component is mounted into (it stands for the canvas): its Element subset reads the rendered tree. */
  readonly target: UIRenderElement;
  /** The props the component sees, reactive: assigning a key (or changing something inside one) updates it on the next flush. */
  readonly props: Record<string, unknown>;
  /** What Svelte's `mount` returned: the root component's exports (`export const`, `export function`, accessors). */
  readonly exports: Record<string, unknown>;
  /** Apply queued updates now (Svelte batches them in a microtask). */
  flush(): void;
  unmount(): void;
}

/** `mount`'s options a view passes on. */
export interface MountViewOptions {
  /** Svelte's `transformError`: what a `<svelte:boundary>` (and the root one) gets for an error it catches. */
  transformError?: (error: unknown) => unknown;
}

/** A component module's component: its default export, or the value itself. */
export function componentOf(module: unknown): Component<Record<string, unknown>> | null {
  if (typeof module === "function") return module as Component<Record<string, unknown>>;
  const d = (module as { default?: unknown } | null)?.default;
  return typeof d === "function" ? (d as Component<Record<string, unknown>>) : null;
}

/** Mount `component` on `tree`'s canvas with `props` (made reactive). */
export function mountView(tree: UIHostTree, component: Component<Record<string, unknown>>, props: Record<string, unknown>, options: MountViewOptions = {}): MountedView {
  const container = new UIRenderElement("div");
  container._tree = tree;
  container._hosted = tree.root;
  mountedTrees.add(tree);
  hostedNodes.set(tree.root, container);
  const reactive = proxy({ ...props }) as Record<string, unknown>;
  const instance = mount(component, { target: container as never, props: reactive, renderer, transformError: options.transformError } as never) as Record<string, unknown>;
  flushSync();
  let mounted = true;
  return {
    target: container,
    props: reactive,
    exports: instance,
    flush: () => {
      if (mounted) flushSync();
    },
    unmount() {
      if (!mounted) return;
      mounted = false;
      void unmount(instance);
      flushSync();
    },
  };
}

