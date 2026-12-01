// Whether a prefab would end up inside itself (ADR 0122), and which prefabs a node instances (ADR 0656): read from the
// files `Assets` serves. Apart from `prefabs.ts` so node insertion and the project file edit loop can ask without
// importing the prefab actions, which insert nodes themselves (ADR 0513).
import { Assets } from "../engine";
import type { NodeEntry, SceneFile } from "./document";

/**
 * The prefabs a node entry instances: its own `prefab`, and those of the instances among its overrides' added nodes
 * (`addNodes`, ADR 0086), however deep they nest.
 */
export function prefabsOf(node: NodeEntry): string[] {
  const out: string[] = [];
  const walk = (n: NodeEntry) => {
    if (n.prefab !== undefined) out.push(n.prefab);
    for (const o of n.overrides ?? []) for (const added of o.addNodes ?? []) walk(added);
  };
  walk(node);
  return out;
}

/**
 * True if instancing `file` inside the document at `into` would contain itself: the same file,
 * or a file whose instances (at any depth, those added by overrides too) include `into`.
 */
export function wouldNest(file: string, into: string, seen: ReadonlySet<string> = new Set()): boolean {
  if (file === into) return true;
  if (seen.has(file) || !Assets.has(file)) return false;
  const next = new Set(seen).add(file);
  return Assets.json<SceneFile>(file).nodes.some((n) => prefabsOf(n).some((p) => wouldNest(p, into, next)));
}

/** True if the node shows `file`'s contents: an instance of it, of a prefab nesting it, or with an added instance that does. */
export const showsPrefab = (node: NodeEntry, file: string): boolean => prefabsOf(node).some((p) => wouldNest(p, file));
