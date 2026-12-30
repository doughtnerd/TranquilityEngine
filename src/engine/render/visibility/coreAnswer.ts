/**
 * @internal The port through which scripts' visibility questions reach the render core's answer (ADR 0834; task F3,
 * `core-frame.md` §5.4): `LODGroup.currentLevel` and `LODGroup.visibility` ask {@link coreVisibilityOf} first and fall
 * back to the World's visibility service (`service.ts`): for a World the core has no answer for, and for a group it
 * does not answer for (`groupLevel` or `groupVisibility` null). The service asks {@link coreVisibilityOf} too: while the
 * core answers for a World, its selection is not run each frame there, only when something reads it.
 *
 * The core frame registers its answer (`core/frame/visibilityAnswer.ts`) the first time it binds a World, so this
 * module imports nothing of the core frame: a World drawn by Babylon (or a build whose core frame never starts) pays a
 * null check and loads nothing.
 */
import type { World } from "../../core/World";
import type { LODGroup } from "../meshRenderer";
import type { LodVisibility } from "./types";

/** What the core frame answers about a World's LOD groups (`CoreVisibility` in `core/frame/visibilityAnswer.ts`). */
export interface CoreGroupAnswer {
  /** The level `group` draws in the main view (-1: LOD-culled), or null when the core does not select for it. */
  groupLevel(group: LODGroup): number | null;
  /** Why `group` is or isn't drawn in the main view, or null when it has no members with rows. */
  groupVisibility(group: LODGroup): LodVisibility | null;
}

/** The core frame's lookup, once it started; null before. */
let lookup: ((world: World) => CoreGroupAnswer | null) | null = null;

/** The answer of the core frame drawing `world`, or null (no core frame draws it, or it has planned no frame yet). */
export function coreVisibilityOf(world: World): CoreGroupAnswer | null {
  return lookup === null ? null : lookup(world);
}

/** The core frame's registration of its lookup (`visibilityAnswer.ts`, when it binds its first World). */
export function registerCoreVisibility(of: (world: World) => CoreGroupAnswer | null): void {
  lookup = of;
}
