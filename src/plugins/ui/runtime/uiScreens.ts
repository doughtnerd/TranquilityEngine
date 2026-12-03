/**
 * Screens (ADR 0668): a World's stack of `UIView`s that have a `route`. `UIScreens.push("results", { matchId })` shows a
 * screen on top (it mounts, draws above the screens below and takes focus); `pop`, `replace`, `clear` and `back` take
 * screens off. Each entry has a path (`/results/42`) from its view's `path` pattern, so `go(path)` and `pathOf(name)` work
 * by address; `universal-router` matches paths and names (internal: none of its types are public API, ADR 0010).
 * A routed view mounts only while it's in the stack (edit mode shows it as authored); views without a route are left alone.
 */
import UniversalRouterSync from "universal-router/sync";
import generateUrls from "universal-router/generate-urls";
import { World } from "../../../engine/core/World";
import { defineBuiltinSystem, SimulationSystemGroup } from "../../../engine/core/systems";
import { UICanvas } from "../../../engine/ui/components";
import { onceWarner } from "../../../engine/core/onceWarnings";
import { _worldOf } from "../../../engine/core/worldHandles";
import type { WorldHandle } from "../../../engine/core/worlds";

/** What a routed view needs from its screen entry. Implemented by `UIView`. */
export interface ScreenView {
  readonly route: string;
  readonly path: string;
  readonly cancelPops: boolean;
  /** Not destroyed. */
  _screenAlive(): boolean;
  /** The canvas of its mounted component, if mounted. */
  _screenCanvas(): UICanvas | null;
  /** Its place in the stack changed (in or out, top or not, new params): mount, unmount or update. */
  _screenChanged(): void;
}

/** A screen in the stack. */
export interface UIScreenEntry {
  readonly name: string;
  /** Its address: the view's `path` pattern filled with `params` (`/results/42`). */
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
}

interface Entry extends UIScreenEntry {
  readonly view: ScreenView;
}

interface Screens {
  stack: Entry[];
  /** Snapshots captured when a screen was taken off, by path (restored when that path mounts again). */
  readonly snapshots: Map<string, unknown>;
}

const perWorld = new WeakMap<World, Screens>();
const warnOnce = onceWarner({ prefix: "[myco] UIScreens: " });
let viewsOf: (world: World) => readonly ScreenView[] = () => [];

/** @internal `UIView` gives the screens its World's views (it can't be imported here: it imports this module). */
export function _setScreenViews(list: (world: World) => readonly ScreenView[]): void {
  viewsOf = list;
}

function screensOf(world: World): Screens {
  let s = perWorld.get(world);
  if (!s) perWorld.set(world, (s = { stack: [], snapshots: new Map() }));
  return s;
}

/** The routed views of `world`, by route name (the first of a name; later ones warned once). */
function routes(world: World): Map<string, ScreenView> {
  const out = new Map<string, ScreenView>();
  for (const v of viewsOf(world)) {
    if (!v.route || !v._screenAlive()) continue;
    if (out.has(v.route)) warnOnce(`dup|${v.route}`, `two UIViews have the route "${v.route}"; the first is used.`);
    else out.set(v.route, v);
  }
  return out;
}

function patternOf(view: ScreenView): string {
  const p = view.path.trim();
  return p ? (p.startsWith("/") ? p : `/${p}`) : `/${view.route}`;
}

/** A router over the World's routes: names to paths and back. */
function routerOf(world: World): { url(name: string, params?: Record<string, string>): string; resolve(path: string): { name: string; params: Record<string, string> } | null } {
  const table = [...routes(world).values()].map((v) => ({ path: patternOf(v), name: v.route, action: (_: unknown, params: Record<string, string | string[]>) => ({ name: v.route, params: flat(params) }) }));
  const router = new UniversalRouterSync(table);
  const url = generateUrls(router as never);
  return {
    url: (name, params) => url(name, params ?? {}),
    resolve(path) {
      try {
        return (router.resolve(path) as { name: string; params: Record<string, string> } | null | undefined) ?? null;
      } catch {
        return null;
      }
    },
  };
}

function flat(params: Record<string, string | string[]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) out[k] = Array.isArray(v) ? v.join("/") : v;
  return out;
}

function entryFor(world: World, name: string, params: Record<string, string> | undefined): Entry | null {
  const view = routes(world).get(name);
  if (!view) {
    warnOnce(`none|${name}`, `no UIView has the route "${name}".`);
    return null;
  }
  const p = params ?? {};
  let path: string;
  try {
    path = routerOf(world).url(name, p);
  } catch (err) {
    warnOnce(`url|${name}`, `"${name}" needs parameters its path names (${patternOf(view)}): ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
  return { name, path, params: { ...p }, view };
}

/** Tell the views whose place changed (every view in either stack: in or out, top or not). */
function changed(before: readonly Entry[], after: readonly Entry[]): void {
  const views = new Set<ScreenView>([...before.map((e) => e.view), ...after.map((e) => e.view)]);
  for (const v of views) if (v._screenAlive()) v._screenChanged();
}

function apply(world: World, next: Entry[]): void {
  const s = screensOf(world);
  const before = s.stack;
  s.stack = next;
  changed(before, next);
}

/** @internal A view's place: its entry, how deep it is (0: the bottom), whether it's on top; null when it isn't in the stack. */
export function screenPlace(world: World, view: ScreenView): { entry: UIScreenEntry; depth: number; top: boolean; below: ScreenView | null } | null {
  const stack = perWorld.get(world)?.stack;
  if (!stack) return null;
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].view === view) return { entry: stack[i], depth: i, top: i === stack.length - 1, below: i > 0 ? stack[i - 1].view : null };
  }
  return null;
}

/** @internal Keep a screen's snapshot (taken off the stack), to give back when its path mounts again. */
export function keepScreenSnapshot(world: World, path: string, value: unknown): void {
  screensOf(world).snapshots.set(path, value);
}

/** @internal The snapshot kept for a path, taken (given back once). */
export function takeScreenSnapshot(world: World, path: string): { value: unknown } | null {
  const s = perWorld.get(world);
  if (!s?.snapshots.has(path)) return null;
  const value = s.snapshots.get(path);
  s.snapshots.delete(path);
  return { value };
}

/** A World's screens: what `UIScreens.of(world)` returns, and what `UIScreens`' statics do for the current World. */
export interface UIScreenStack {
  /** Show the screen named `name` on top, with `params` for its path (`/results/:matchId`). False when there's no such screen. */
  push(name: string, params?: Record<string, string>): boolean;
  /** Take the top screen off. False when the stack is empty. */
  pop(): boolean;
  /** Back: take the top screen off unless it's the only one (the root stays). False when it didn't. */
  back(): boolean;
  /** Swap the top screen for `name` (push it when the stack is empty). */
  replace(name: string, params?: Record<string, string>): boolean;
  /** Empty the stack, then show `name` (when given) as its only screen. */
  clear(name?: string, params?: Record<string, string>): boolean;
  /** Push the screen a path names (`/results/42`). False when no screen's path matches it. */
  go(path: string): boolean;
  /** The path of `name` with `params` (`pathOf("results", { matchId: "42" })` → `/results/42`). */
  pathOf(name: string, params?: Record<string, string>): string;
  /** The top screen, or null. */
  readonly current: UIScreenEntry | null;
  /** The screens, bottom first. */
  readonly stack: readonly UIScreenEntry[];
}

const plain = (e: Entry): UIScreenEntry => ({ name: e.name, path: e.path, params: e.params });

function stackOf(world: World): UIScreenStack {
  const nav: UIScreenStack = {
    push(name, params) {
      const entry = entryFor(world, name, params);
      if (!entry) return false;
      // A screen already in the stack moves to the top (one entry per view).
      apply(world, [...screensOf(world).stack.filter((e) => e.view !== entry.view), entry]);
      return true;
    },
    pop() {
      const stack = screensOf(world).stack;
      if (!stack.length) return false;
      apply(world, stack.slice(0, -1));
      return true;
    },
    back() {
      return screensOf(world).stack.length >= 2 && nav.pop();
    },
    replace(name, params) {
      const entry = entryFor(world, name, params);
      if (!entry) return false;
      apply(world, [...screensOf(world).stack.slice(0, -1).filter((e) => e.view !== entry.view), entry]);
      return true;
    },
    clear(name, params) {
      if (name === undefined) {
        apply(world, []);
        return true;
      }
      const entry = entryFor(world, name, params);
      if (!entry) return false;
      apply(world, [entry]);
      return true;
    },
    go(path) {
      const found = routerOf(world).resolve(path);
      if (!found) {
        warnOnce(`go|${path}`, `no screen's path matches "${path}".`);
        return false;
      }
      return nav.push(found.name, found.params);
    },
    pathOf(name, params) {
      return routerOf(world).url(name, params);
    },
    get current() {
      const stack = perWorld.get(world)?.stack;
      const top = stack?.[stack.length - 1];
      return top ? plain(top) : null;
    },
    get stack() {
      return (perWorld.get(world)?.stack ?? []).map(plain);
    },
  };
  return nav;
}

/**
 * Screens (ADR 0668): `UIView`s with a `route`, shown as a stack per World. The top screen draws above the others and has
 * focus; the UI `cancel` action (Escape, the east button) on it takes it off (its `cancelPops`). The statics act on
 * the current World (a script's, while it runs); `UIScreens.of(world)` on any.
 */
export class UIScreens {
  /** The screens of `world` (a script's `this.world`). */
  static of(world: WorldHandle): UIScreenStack {
    const w = _worldOf(world);
    if (!w) throw new Error("UIScreens.of: that World is gone.");
    return stackOf(w);
  }

  static push(name: string, params?: Record<string, string>): boolean {
    return stackOf(World.require()).push(name, params);
  }

  static pop(): boolean {
    return stackOf(World.require()).pop();
  }

  static back(): boolean {
    return stackOf(World.require()).back();
  }

  static replace(name: string, params?: Record<string, string>): boolean {
    return stackOf(World.require()).replace(name, params);
  }

  static clear(name?: string, params?: Record<string, string>): boolean {
    return stackOf(World.require()).clear(name, params);
  }

  static go(path: string): boolean {
    return stackOf(World.require()).go(path);
  }

  static pathOf(name: string, params?: Record<string, string>): string {
    return stackOf(World.require()).pathOf(name, params);
  }

  static get current(): UIScreenEntry | null {
    return stackOf(World.require()).current;
  }

  static get stack(): readonly UIScreenEntry[] {
    return stackOf(World.require()).stack;
  }
}

// Cancel: the UI `cancel` action on the top screen's canvas takes it off (unless its view says not to: a root menu that stays).
defineBuiltinSystem({
  name: "engine.UIScreensBack",
  group: SimulationSystemGroup,
  after: ["engine.UIHostEvents"],
  before: ["engine.UpdateScripts"],
  onUpdate: ({ world }) => {
    const s = perWorld.get(world);
    // Views gone (destroyed, or their World's scene unloaded) leave the stack.
    if (s && s.stack.some((e) => !e.view._screenAlive())) apply(world, s.stack.filter((e) => e.view._screenAlive()));
    const top = s?.stack[s.stack.length - 1];
    if (!top || !top.view.cancelPops) return;
    if (top.view._screenCanvas()?.canceled) apply(world, s!.stack.slice(0, -1));
  },
});
