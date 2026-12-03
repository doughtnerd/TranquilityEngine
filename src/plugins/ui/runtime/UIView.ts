/**
 * `UIView` (ADR 0423): game UI from a Svelte component. It makes a canvas under its node (components never
 * write a canvas tag), mounts the component onto it through the engine's renderer, and passes data in
 * through `props`, which is reactive. The component's elements are ordinary UI elements: laid out, drawn
 * and clicked by the UI core, styled by every component's CSS.
 *
 * `UIView` never imports Svelte (ADR 0425): a compiled component's module mounts itself (its `$mount`, made
 * by compile.mjs) with the Svelte and renderer it was linked with, the editor's shared runtime or the game's
 * own bundle at export. The cascade loads the first time a World has a view. The view mounts once it has
 * (`ready`); it unmounts when disabled or removed, and mounts again (fresh state) when enabled. A new
 * version of the component (hot reload) mounts again in the frame it appears.
 *
 * ADR 0681: its data is data components. `dataProps` lists the components of its own node it shows (prop name →
 * component id) and `bind` the queries it binds (prop name → component ids); each prop is a store of plain values that
 * `engine.UIViewBind` refreshes when a row's change version moves (`uiViewBind.ts`). Its player is the nearest
 * `ControlledBy` up its hierarchy (none: any local player); it never sets one.
 */
import { Component } from "../../../engine/core/Component";
import { Vector2 } from "../../../engine/core/math";
import { AssetRef, PlainObject, component, field } from "../../../engine/core/registry";
import { Assets, normalizeAssetPath } from "../../../engine/scene/Assets";
import type { UICanvas, UICanvasMode } from "../../../engine/ui/components";
import { pressFromUI } from "../../../engine/input/uiPresses";
import { closeViewBinding, openViewBinding, viewPlayer, ViewBinding } from "./uiViewBind";
import { _setScreenViews, keepScreenSnapshot, screenPlace, takeScreenSnapshot, type ScreenView } from "./uiScreens";
import { capUIHostUpdates, loadUIHostSupport, UIHostTree, type UIHostElement } from "../../../engine/ui/host/UIHost";

/** A mounted component: the renderer's `MountedView`, as far as `UIView` uses it. */
interface Mounted {
  /** The props the component sees, reactive. */
  readonly props: Record<string, unknown>;
  /** The root component's exports (what Svelte's `mount` returns). */
  readonly exports: Record<string, unknown>;
  /** Apply queued updates now. */
  flush(): void;
  unmount(): void;
}

/** What a compiled component's module exports to be mounted: `$mount(host, props, options)`. */
type MountComponent = (host: UIHostTree, props: Record<string, unknown>, options: { transformError: (error: unknown) => unknown }) => Mounted;

/** A compiled component module's mount function, or null for a value that isn't one. */
function mountOf(module: unknown): MountComponent | null {
  const mount = (module as { $mount?: unknown } | null)?.$mount;
  return typeof mount === "function" ? (mount as MountComponent) : null;
}

let supportLoaded = false;
let supportLoading: Promise<void> | null = null;

/** Load the cascade and selector reader (once). */
function loadViewSupport(): Promise<void> {
  if (supportLoaded) return Promise.resolve();
  supportLoading ??= loadUIHostSupport().then(
    () => {
      supportLoaded = true;
    },
    (err: unknown) => {
      supportLoading = null;
      throw err;
    },
  );
  return supportLoading;
}

@component("engine.UIView")
export class UIView extends Component implements ScreenView {
  /** The Svelte component (`asset:ui/hud.svelte`). */
  @field(AssetRef, { kind: "svelte" }) component = "";
  /** The canvas's settings (as `UICanvas`'s): `screen` covers the canvas, `world` is a panel in the scene. */
  @field(String, { choices: ["screen", "world"] }) mode: UICanvasMode = "screen";
  /** The UI's design size in UI pixels. */
  @field(Vector2) referenceResolution = new Vector2(1280, 720);
  /** 0: scale with the canvas width; 1: with its height; between: a blend. */
  @field(Number) matchHeight = 1;
  /** Screen canvases draw (and take the pointer) in ascending order: higher is on top. A whole number, as Unity's (ADR 0662): a fraction sorts rounded. */
  @field(Number, { integer: true }) sortOrder = 0;
  /** World mode: world units per UI pixel. */
  @field(Number) pixelSize = 0.01;
  /** While it has a focusable element, focus can't leave it (ADR 0340). */
  @field(Boolean) modal = false;
  /** Focus `firstSelected` (else the first focusable element) when the view becomes active. */
  @field(Boolean) autoFocus = false;
  /**
   * Where `autoFocus`, a modal view, and `navigate` with nothing focused put focus (ADR 0340): the id of an element the
   * component renders (`"options"` or `"#options"`), followed as it re-renders (the element that has the id now, none
   * once it's gone). Empty: the first focusable element.
   */
  @field(String) firstSelected = "";
  /**
   * ADR 0681: the data components of its node it shows, by the prop name its component reads (`{ hudPlayer:
   * "pirates.HudPlayer" }`). Each prop is a store of the component's fields as plain values (`$hudPlayer.hp`), set when
   * the row changes; null while the node doesn't have it. Read when it mounts: replacing the object mounts it again.
   */
  @field(PlainObject) dataProps: Record<string, string> = {};
  /**
   * ADR 0681: queries it binds, by prop name (`{ ships: ["pirates.Captain", "pirates.Awareness"] }`). Each prop is a
   * store of plain rows, one per node with every listed component (`{ entity, id, captain: {…}, awareness: {…} }`:
   * `entity` for a keyed `{#each}`, `id` the node's id), updated as nodes join, leave or change. Nodes in a scene being edited match only a
   * view that is too. Read when it mounts: replacing the object mounts it again.
   */
  @field(PlainObject) bind: Record<string, string[]> = {};
  /**
   * How many times a second its UI updates at most; 0: every frame (ADR 0667, as Ultralight's `set_max_render_fps`).
   * Between updates the component's queued changes wait and its elements aren't restyled, so they hold still and cost
   * nothing to lay out; each update catches up on what changed since. Counted in the World's unscaled time, so a
   * paused game's UI still updates. Input to one of its elements, a resize of its canvas and enabling the view update it
   * at once. For secondary views (a scoreboard, a world-space panel) whose changes needn't show every frame.
   *
   * Not capped: CSS transitions and keyframe animations already running, `requestAnimationFrame` callbacks, and changes
   * Svelte applies outside this view's frame flush (its own microtask between frames, or another view's flush: Svelte
   * flushes every component at once). Text and elements those write show when they happen; the restyles they cause
   * (classes, inline styles) still wait for the next update.
   */
  @field(Number) maxUpdateRate = 0;
  /**
   * ADR 0668: its name as a screen (`results`), for `UIScreens.push("results")`. A view with a route is shown only while
   * it's in its World's screen stack (edit mode shows it as authored); empty: not a screen, shown while active.
   */
  @field(String) route = "";
  /** ADR 0668: a screen's path pattern, with parameters (`/results/:matchId`); empty: `/` and the route. */
  @field(String) path = "";
  /** ADR 0668: the UI `cancel` action (Escape, the east button) on this screen, while on top, takes it off (false: a root menu that stays). */
  @field(Boolean) cancelPops = true;

  /**
   * Svelte's `transformError` (ADR 0423): turns an error a `<svelte:boundary>` catches into what its `failed` snippet
   * and `onerror` get (a framework's error hook: a message safe to show, an error id). Read when an error is caught,
   * so setting it takes effect at once; null passes errors through unchanged.
   */
  transformError: ((error: unknown) => unknown) | null = null;

  private staging: Record<string, unknown> = {};
  /** ADR 0681: the stores of its data props and bound queries while it's mounted. */
  private binding: ViewBinding | null = null;
  /** What `commands` its component gets: presses of input actions for its player. */
  private readonly commands = {
    perform: (action: string): boolean => {
      const player = this.player;
      return pressFromUI(this._world, player < 0 ? 0 : player, action);
    },
  };
  private tree: UIHostTree | null = null;
  private mounted: Mounted | null = null;
  private mountedFrom: { path: string; value: unknown } | null = null;
  private stopFlush: (() => void) | null = null;
  private readyPromise: Promise<void> | null = null;
  private readyResolve: (() => void) | null = null;
  private generation = 0;
  /** The `firstSelected` written on the current tree's canvas as its `first-selected` attribute. */
  private firstSelectedWritten = "";

  /**
   * The component's props. Reactive once mounted: `view.props.score = 10` (or a change inside a prop's
   * object or array) shows in the same frame. Assigning an object replaces every prop.
   */
  get props(): Record<string, unknown> {
    return this.mounted?.props ?? this.staging;
  }

  set props(value: Record<string, unknown>) {
    const target = this.props;
    // The props it gives its component itself (commands, its route, its data) stay.
    for (const k of Object.keys(target)) if (!(k in value) && !this.ownProp(k)) delete target[k];
    Object.assign(target, value);
    if (target !== this.staging) this.staging = { ...value };
  }

  /**
   * The root component's exports while it's mounted (what Svelte's `mount` returns: its `export const` and
   * `export function` values), or null before it mounts. A remount (re-enabling, hot reload) gives a new object.
   */
  get exports(): Record<string, unknown> | null {
    return this.mounted?.exports ?? null;
  }

  /**
   * The local player whose UI actions drive it (ADR 0681): the nearest `ControlledBy { player }` up its hierarchy; -1
   * without one (any local player).
   */
  get player(): number {
    return this.node?.isValid ? viewPlayer(this._world, this.node.entity) : -1;
  }

  /** Resolves once the component is mounted (at once if it is). */
  get ready(): Promise<void> {
    if (this.mounted) return Promise.resolve();
    return (this.readyPromise ??= new Promise<void>((resolve) => (this.readyResolve = resolve)));
  }

  /** The canvas the component renders into, or null before it's mounted. */
  get root(): UIHostElement | null {
    return this.tree?.root ?? null;
  }

  /** @internal Apply the props' queued changes now, so a built-in UI's own code reads what they render in the same frame. */
  _flush(): void {
    this.mounted?.flush();
  }

  /** The first rendered element a selector matches (`#play`, `.row button`), or null. */
  query(selector: string): UIHostElement | null {
    return this.tree?.isValid ? this.tree.query(selector) : null;
  }

  /** Every rendered element a selector matches, in tree order. */
  queryAll(selector: string): UIHostElement[] {
    return this.tree?.isValid ? this.tree.queryAll(selector) : [];
  }

  // --- Lifecycle --------------------------------------------------------------------------------

  /** @internal The editor shows a view's elements in the scene being edited. */
  override get _activatesInEditMode(): boolean {
    return true;
  }

  /** @internal */
  override _onActivate(): void {
    const generation = ++this.generation;
    if (supportLoaded) this.mount();
    else {
      loadViewSupport().then(
        () => {
          if (generation === this.generation && this.isActiveAndEnabled && !this.mounted) this.mount();
        },
        (err: unknown) => console.error("[myco] couldn't load the UI cascade for a UIView:", err),
      );
    }
  }

  /** @internal */
  override _onDeactivate(): void {
    this.generation++;
    this.teardown(true);
  }

  /** @internal */
  override _onDetach(): void {
    this.generation++;
    // Called while the World flushes its destroys: queue the tree (that flush picks it up), never flush again here.
    this.teardown(false);
  }

  /**
   * Make the canvas and mount the component on it. The canvas is made without a component too (the field
   * empty, the asset missing or broken), so the frame's check below mounts it once that's fixed.
   */
  private mount(): void {
    // ADR 0668: a screen mounts only while it's in its World's stack (edit mode shows it as authored).
    if (this.route && !this.editing() && !screenPlace(this._world, this)) return;
    const path = normalizeAssetPath(this.component);
    const value = path && Assets.has(path) ? Assets.get(path) : undefined;
    this.mountedFrom = { path, value };
    const tree = new UIHostTree(this._world, this.node, path || "ui");
    this.tree = tree;
    this.firstSelectedWritten = ""; // a new canvas has no attributes
    this.copyCanvasFields();
    capUIHostUpdates(tree, () => this.maxUpdateRate);
    // Each frame, before the tree restyles: hot reload, the canvas settings, then Svelte's queued updates.
    this.stopFlush = tree.onFlush(() => {
      if (this.sourceChanged()) {
        this.teardown(true);
        this.mount();
        return;
      }
      this.copyCanvasFields();
      this.mounted?.flush();
    });
    if (!path) return;
    const mount = mountOf(value);
    if (!mount) {
      console.warn(`[myco] UIView on "${this.node.name}": ${value === undefined ? `there's no component "${path}"` : `"${path}" isn't a compiled Svelte component`}.`);
      return;
    }
    try {
      this.mounted = mount(tree, this.composedProps(), { transformError: (error) => (this.transformError ? this.transformError(error) : error) });
    } catch (err) {
      console.error(`[myco] UIView on "${this.node.name}": "${path}" threw while mounting:`, err);
      return;
    }
    this.restoreSnapshot();
    this.focusScreen();
    const resolve = this.readyResolve;
    this.readyPromise = null;
    this.readyResolve = null;
    resolve?.();
  }

  private sourceChanged(): boolean {
    const from = this.mountedFrom;
    if (!from) return false;
    const path = normalizeAssetPath(this.component);
    if (path !== from.path) return true;
    // ADR 0681: what it binds was replaced.
    const bound = this.binding?.from;
    if (bound && (bound.dataProps !== this.dataProps || bound.bind !== this.bind)) return true;
    if (!bound && this.mounted && hasData(this)) return true;
    const now = path && Assets.has(path) ? Assets.get(path) : undefined;
    return now !== from.value;
  }

  private copyCanvasFields(): void {
    const c = this.tree?.root.component;
    if (!c) return;
    const canvas = c as unknown as Record<string, unknown>;
    canvas.mode = this.mode;
    const res = canvas.referenceResolution as Vector2;
    if (res.x !== this.referenceResolution.x || res.y !== this.referenceResolution.y) canvas.referenceResolution = new Vector2(this.referenceResolution.x, this.referenceResolution.y);
    canvas.matchHeight = this.matchHeight;
    // ADR 0668: a screen draws above the screens below it, and has focus (modal) while on top.
    const place = this.route ? screenPlace(this._world, this) : null;
    canvas.sortOrder = place ? screenSortOrder(this) : this.sortOrder;
    canvas.pixelSize = this.pixelSize;
    canvas.modal = this.modal || !!place?.top;
    canvas.autoFocus = this.autoFocus || !!place?.top;
    canvas.player = this.player;
    // `firstSelected` names an element by id: the tree resolves it as it resolves `nav-*` references, so it follows re-renders.
    const first = this.firstSelected.trim();
    if (first !== this.firstSelectedWritten) {
      this.firstSelectedWritten = first;
      this.tree!.setAttributes(this.tree!.root, first ? new Map([["first-selected", first]]) : new Map());
    }
  }

  /** Edit mode: no screen stack; the view shows as authored (its data components' authored values, ADR 0681). */
  private editing(): boolean {
    return this._world.inEditMode(this.node.entity);
  }

  /** ADR 0668, 0681: what the component mounts with: its props, its data's stores, its `commands` and, as a screen, its `route`. */
  private composedProps(): Record<string, unknown> {
    const props: Record<string, unknown> = { ...this.staging, commands: this.commands };
    this.openBinding();
    this.binding?.addTo(props);
    const place = this.route && !this.editing() ? screenPlace(this._world, this) : null;
    if (place) props.route = { name: place.entry.name, path: place.entry.path, params: place.entry.params };
    return props;
  }

  /** ADR 0681: make the stores of its data props and bound queries, filled from the data now, and keep them updated. */
  private openBinding(): void {
    this.closeBinding();
    if (!hasData(this)) return;
    this.binding = new ViewBinding(this._world, this.node.entity, { dataProps: this.dataProps, bind: this.bind }, RESERVED_PROPS, this.node.name);
    openViewBinding(this._world, this.binding);
  }

  private closeBinding(): void {
    if (!this.binding) return;
    closeViewBinding(this._world, this.binding);
    this.binding = null;
  }

  /** A prop it gives its component itself: `commands`, `route`, or one of its data's. */
  private ownProp(name: string): boolean {
    return (RESERVED_PROPS as readonly string[]).includes(name) || Object.hasOwn(this.dataProps ?? {}, name) || Object.hasOwn(this.bind ?? {}, name);
  }

  /** ADR 0668: give a screen back the snapshot it gave when it was last taken off at this path (`export const snapshot`). */
  private restoreSnapshot(): void {
    const place = this.route && !this.editing() ? screenPlace(this._world, this) : null;
    if (!place) return;
    const kept = takeScreenSnapshot(this._world, place.entry.path);
    if (!kept) return;
    const snap = this.mounted?.exports.snapshot as { restore?(value: unknown): void } | undefined;
    try {
      snap?.restore?.(kept.value);
    } catch (err) {
      console.error(`[myco] UIView on "${this.node.name}": its snapshot's restore threw:`, err);
    }
  }

  /** @internal ADR 0668: not destroyed. */
  _screenAlive(): boolean {
    return !this._destroyed;
  }

  /** @internal ADR 0668: its mounted canvas, if mounted. */
  _screenCanvas(): UICanvas | null {
    return this.mounted ? ((this.tree?.root.component as UICanvas | undefined) ?? null) : null;
  }

  /** @internal ADR 0668: its place in the screen stack changed: mount, unmount (keeping its snapshot) or update its route. */
  _screenChanged(): void {
    if (!this.route || this.editing()) return;
    const place = screenPlace(this._world, this);
    if (!place) {
      if (!this.tree) return;
      const from = this.mounted ? this.lastRoutePath : null;
      const snap = this.mounted?.exports.snapshot as { capture?(): unknown } | undefined;
      if (from && snap?.capture) {
        try {
          keepScreenSnapshot(this._world, from, snap.capture());
        } catch (err) {
          console.error(`[myco] UIView on "${this.node.name}": its snapshot's capture threw:`, err);
        }
      }
      this.generation++;
      this.teardown(true);
      return;
    }
    if (!this.isActiveAndEnabled) return;
    if (!this.tree) {
      this._onActivate();
      return;
    }
    if (this.mounted) this.mounted.props.route = { name: place.entry.name, path: place.entry.path, params: place.entry.params };
    const wasTop = this.wasTop;
    this.copyCanvasFields();
    if (place.top && !wasTop) this.focusScreen();
  }

  /** Whether it was the top screen when last placed (it takes focus when it becomes the top again). */
  private wasTop = false;

  /** ADR 0668: a screen that comes to the top takes focus: its `firstSelected` element (else its canvas's auto focus picks). */
  private focusScreen(): void {
    const place = this.route && !this.editing() ? screenPlace(this._world, this) : null;
    this.wasTop = !!place?.top;
    if (!place?.top) return;
    const id = this.firstSelected.trim();
    if (id) this.query(id.startsWith("#") ? id : `#${id}`)?.focus();
  }

  /** The path its route had when last placed (for the snapshot it gives when taken off). */
  private get lastRoutePath(): string | null {
    const route = this.mounted?.props.route as { path?: string } | undefined;
    return route?.path ?? null;
  }

  private teardown(flush: boolean): void {
    this.stopFlush?.();
    this.stopFlush = null;
    const mounted = this.mounted;
    this.mounted = null;
    if (mounted) {
      const own: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(mounted.props)) if (!this.ownProp(k)) own[k] = v;
      this.staging = own;
      try {
        mounted.unmount();
      } catch (err) {
        console.error(`[myco] UIView on "${this.node.name}": unmounting threw:`, err);
      }
    }
    this.closeBinding();
    this.tree?.dispose(flush);
    this.tree = null;
    this.mountedFrom = null;
  }
}

/** Props a view gives its component itself (ADR 0668), which its data can't take. */
const RESERVED_PROPS = ["commands", "route"] as const;

/** Whether a view lists data components or binds queries (ADR 0681). */
function hasData(view: UIView): boolean {
  for (const _ in view.dataProps ?? {}) return true;
  for (const _ in view.bind ?? {}) return true;
  return false;
}

/** ADR 0668: a screen's canvas order: its own, raised past the screen below it in the stack. */
function screenSortOrder(view: UIView): number {
  const place = screenPlace(view._world, view);
  if (!place?.below) return view.sortOrder;
  return Math.max(view.sortOrder, screenSortOrder(place.below as UIView) + 1);
}

// ADR 0668: the screen stack finds a World's views through this (it can't import UIView).
_setScreenViews((world) => world._componentsOfType(UIView));
