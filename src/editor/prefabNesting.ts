// Whether a prefab would end up inside itself (ADR 0122): read from the files `Assets` serves. Apart from `prefabs.ts`
// so node insertion can ask without importing the prefab actions, which insert nodes themselves (ADR 0513).
import { Assets } from "../engine";
import type { SceneFile } from "./document";

/**
 * True if instancing `file` inside the document at `into` would contain itself: the same file,
 * or a file whose instances (at any depth) include `into`.
 */
export function wouldNest(file: string, into: string, seen: ReadonlySet<string> = new Set()): boolean {
  if (file === into) return true;
  if (seen.has(file) || !Assets.has(file)) return false;
  const next = new Set(seen).add(file);
  return Assets.json<SceneFile>(file).nodes.some((n) => n.prefab !== undefined && wouldNest(n.prefab, into, next));
}
