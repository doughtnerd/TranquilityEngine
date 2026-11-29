/**
 * Play mode's hold on a running Engine (ADR 0032, 0034, 0541): its live Worlds, their views and input focus,
 * stepping and redrawing them, and the timing and shader-variant reports the Stats panel and the log show.
 */
import type { World } from "../core/World";
import type { Engine, EngineTiming, WorldViewState } from "../boot/Engine";
import type { WorldConfig } from "../core/worlds";

export type { EngineTiming, WorldViewState } from "../boot/Engine";

/** The live World named `name` in `engine`, or null: for editor tools, which may look inside Worlds. */
export function engineWorld(engine: Engine, name: string): World | null {
  return engine._world(name);
}

/** Every live World of `engine`, in its order. */
export function liveWorlds(engine: Engine): World[] {
  return engine.worlds().flatMap((h) => engine._world(h.name) ?? []);
}

/**
 * Draw the World named `worldName` to a surface of its own in `element` (a tile of the game
 * view), besides the Engine's main view. Returns a function that removes it; it also goes when the
 * World is destroyed or takes over the main view, or the Engine is disposed.
 */
export function attachWorldView(engine: Engine, worldName: string, element: HTMLElement): () => void {
  return engine._attachView(worldName, element);
}

/** Give local input to the World named `worldName` (null: back to the main view's World), except Worlds whose config sets `input`. */
export function focusWorldInput(engine: Engine, worldName: string | null): void {
  engine._focusInput(worldName);
}

/** Every World of `engine`: whether it renders, which view it has, whether it takes input, and whether it's paused. */
export function worldViewStates(engine: Engine): WorldViewState[] {
  return engine._viewStates();
}

/** The config the live World named `name` was created from (its bootstrap entry or `createWorld` config), or null. */
export function engineWorldConfig(engine: Engine, name: string): Readonly<WorldConfig> | null {
  return engine._worldConfig(name);
}

/** Advance only the World named `name` of `engine` one frame by `dt` seconds, paused or not (play mode's per-World Step). */
export function stepEngineWorld(engine: Engine, name: string, dt: number): void {
  engine._stepWorld(name, dt);
}

/** Draw every World of `engine` again without stepping it (after an edit while the game is paused). */
export function redrawEngine(engine: Engine): void {
  engine._redraw();
}

/** Report `engine`'s frame and per-World phase timings to `timing` from now on (null stops; then there's no cost). */
export function setEngineTiming(engine: Engine, timing: EngineTiming | null): void {
  engine._setTiming(timing);
}

/** ADR 0080: `engine`'s render surfaces, now and later, log shader variants compiled after loading, naming their prefab (editor play mode). */
export function setVariantReport(engine: Engine, on: boolean): void {
  engine._setVariantReport(on);
}
