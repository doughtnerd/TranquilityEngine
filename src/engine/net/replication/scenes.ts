/**
 * How both ends of replication name a loaded scene (ADR 0100): by its file and which loaded copy of it, the
 * `occurrence`-th scene node of that file in the World's scene list (0 = first; a scene loaded twice additively has
 * two). The server names a scene this way in scene spawns and node parents (`wire.ts`); clients find it back.
 */
import type { GameObject } from "../../core/GameObject";
import type { World } from "../../core/World";
import { SceneInstance } from "../../scene/SceneLoader";

/** The file a scene node was loaded from, or undefined. */
export function sceneSourceOf(sceneNode: GameObject): string | undefined {
  return sceneNode.getBehavior(SceneInstance)?.source;
}

/** Which loaded copy of `source` the scene node `sceneNode` is (0 when it isn't in the World's scene list). */
export function sceneOccurrence(world: World, sceneNode: GameObject, source: string): number {
  return Math.max(0, world.sceneNodes.filter((s) => sceneSourceOf(s) === source).indexOf(sceneNode));
}

/** The `occurrence`-th loaded scene node of `source`, or undefined while the World hasn't loaded that copy. */
export function sceneByOccurrence(world: World, source: string, occurrence: number): GameObject | undefined {
  return world.sceneNodes.filter((s) => sceneSourceOf(s) === source)[occurrence];
}
