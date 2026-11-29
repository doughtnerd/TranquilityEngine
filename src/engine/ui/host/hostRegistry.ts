/**
 * What the UI host knows across its trees (ADR 0423, 0519): the live trees (for the frame systems), each hosted element
 * by its component (for picking and events), the change count that tells `layoutNow` whether to lay out again, the
 * editor's change listeners, and what a World's last UI layout says about its hosted trees.
 */
import type { World } from "../../core/World";
import type { UIComponentType } from "../components";
import { uiInteractions } from "../interactions";
import type { UILaidOutCanvas } from "../uiCoreTypes";
import type { UIHostElement } from "./hostElement";
import type { UIHostTree } from "./hostTree";

/** Live trees, for the frame systems. */
const liveTrees = new Set<UIHostTree>();
/** Counts changes to every hosted tree, so `layoutNow` lays out again only after one. */
let changes = 0;
/** When each World was last laid out by `relayoutOnce`. */
const lastLayout = new WeakMap<World, { frame: number; version: number }>();
/** Each hosted element by its component, for the editor's picking and the frame's events. */
const elementByComponent = new WeakMap<UIComponentType, UIHostElement>();
const changeListeners = new Set<(tree: UIHostTree) => void>();

export function trackTree(tree: UIHostTree): void {
  liveTrees.add(tree);
}

export function untrackTree(tree: UIHostTree): void {
  liveTrees.delete(tree);
}

/** `world`'s live trees. */
export function treesOf(world: World): UIHostTree[] {
  return [...liveTrees].filter((t) => t.world === world && t.isValid);
}

/** A hosted tree changed (an element, an attribute, a style): the next `relayoutOnce` lays out again. */
export function noteHostChange(): void {
  changes++;
}

/**
 * Lay `world`'s UI out again now (its UI core's `relayout`), unless no hosted tree changed since the last time in this
 * frame, or nothing lays the World out (a headless World).
 */
export function relayoutOnce(world: World): void {
  const frame = world.time.frameCount;
  const last = lastLayout.get(world);
  if (last && last.frame === frame && last.version === changes) return;
  uiInteractions(world).layout?.relayout?.();
  lastLayout.set(world, { frame, version: changes });
}

export function registerElement(el: UIHostElement): void {
  elementByComponent.set(el._comp, el);
}

/** @internal Editor: the live hosted element a UI component (from picking) belongs to, or null. */
export function uiHostElementOf(component: UIComponentType): UIHostElement | null {
  const el = elementByComponent.get(component);
  return el && el._alive ? el : null;
}

/** @internal Editor: call `listener` after a tree is made, changes shape, or is removed. Returns a function that stops it. */
export function onUIHostChanged(listener: (tree: UIHostTree) => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

export function notifyChanged(tree: UIHostTree): void {
  for (const fn of [...changeListeners]) {
    try {
      fn(tree);
    } catch (err) {
      console.error("[myco] a UI host change listener threw:", err);
    }
  }
}

/** A canvas as `world`'s last UI layout placed it, or null (before a layout, or not laid out). */
export function laidOutCanvas(world: World, canvas: UIComponentType): UILaidOutCanvas | null {
  return uiInteractions(world).layout?.canvases().find((l) => l.comp === canvas) ?? null;
}

/** The drawing canvas's size in CSS pixels at `world`'s last UI layout (what screen canvases cover), or null before one. */
export function uiHostViewport(world: World): { width: number; height: number } | null {
  const v = uiInteractions(world).layout?.viewport;
  return v ? { width: v.width, height: v.height } : null;
}

/**
 * The canvas of `world`'s first hosted tree at its last UI layout: its size in UI pixels (what `@media` matches, ADR
 * 0422 wave 5) and `scale`, the drawing canvas's CSS pixels per UI pixel. Null before a layout, or without a tree.
 */
export function uiHostCanvas(world: World): { width: number; height: number; scale: number } | null {
  if (!uiInteractions(world).layout) return null;
  for (const tree of treesOf(world)) {
    const c = laidOutCanvas(world, tree.root._comp);
    if (c) return { width: c.width, height: c.height, scale: c.scale };
  }
  return null;
}

/** The hosted element that has `world`'s focus (ADR 0340), or null. */
export function uiHostFocused(world: World): UIHostElement | null {
  const c = uiInteractions(world).focused;
  return c ? uiHostElementOf(c) : null;
}
