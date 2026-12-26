/**
 * @internal What the core frame cannot draw yet (ADR 0834 decision 2; `docs/design/0827-render-core/core-frame.md` §2):
 * one table of the features, object kinds, material surfaces and passes a World may hold that the core frame does not
 * draw, each naming the task that adds it. A World on the core frame draws without such a thing (there is no fallback to
 * Babylon, in a frame or per kind), and the first time its surface holds one the console says so once, in the design's
 * words: *"the core frame does not draw terrain yet (task D17a); drawn without it"*.
 *
 * The table shrinks as tasks land (a row leaves at its task's merge) and is empty at f6's exit, which task F13 checks.
 * Task F2 fills it, and its writers (the render host's built-in drawers, the row writers) call
 * {@link CannotDraw.warnOnce} with an entry's key where they meet the thing.
 *
 * Imports nothing: it is loaded with the core frame, never while `Graphics.renderCore.frame` is off.
 */

/** One thing the core frame cannot draw yet. */
export interface CannotDrawEntry {
  /** What the writers name it by (`"terrain"`, `"skinnedMeshes"`, `"shadows"`): unique in the table. */
  readonly key: string;
  /** What it is, in plain words, as the warning names it: "terrain", "skinned meshes", "shadows from the sun". */
  readonly what: string;
  /** The task that adds it (`core-frame.md` §5's IDs: `"D17a"`). */
  readonly task: string;
}

/** The table (F2 fills it; a row leaves at its task's merge). Keys are unique. */
export const CANNOT_DRAW: readonly CannotDrawEntry[] = [];

/**
 * One surface's warnings: each key is said once for the surface's life (a World on the core frame is one surface), the
 * first time the surface holds the thing. A key missing from the table is said once too, naming the key, so a writer
 * ahead of its row is still heard.
 */
export class CannotDraw {
  private readonly said = new Set<string>();

  /**
   * The surface holds `key`'s thing: writes the one console warning the first time, nothing after. True when it
   * warned now. Cheap to call every frame: a set lookup once said.
   */
  warnOnce(key: string): boolean {
    if (this.said.has(key)) return false;
    this.said.add(key);
    const entry = CANNOT_DRAW.find((e) => e.key === key);
    console.warn(
      entry
        ? `[myco] the core frame does not draw ${entry.what} yet (task ${entry.task}); drawn without it.`
        : `[myco] the core frame does not draw "${key}" yet; drawn without it.`,
    );
    return true;
  }
}
