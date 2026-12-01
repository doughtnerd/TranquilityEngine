# 0630. Scenes don't persist, teardown spawns land in the new scene, and unnameable nodes have no path

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0013, 0016, 0086, 0280, 0452, 0574

## Context

A second review of `src/engine/scene/` (wave 29) found four gaps in rules that earlier records left implicit:

1. `GameObject.makePersistent(node)` (ADR 0016) reparents under the World root. For a scene node that does nothing useful: a loaded scene is already there and is still destroyed by the next replacing load, and a sub-scene moved there *becomes* a loaded scene (`sceneNodes`, `activeScene`), so it is destroyed too.
2. A replacing `SceneManager.load` destroyed the old scenes before flagging the new one as a scene. While the old scenes' `onDisable`/`onDestroy` ran there was no active scene, so a node they created without a parent (`GameObject.create("Loot")`) went under the World root and persisted for the rest of the game.
3. The fold (ADR 0280) refuses `removeNode` with an empty target, but the prefab root's own id is an alias of the instance (`[instance, rootId]` is addressed as `[instance]`). `{ target: [rootId], removeNode: true }` removed the instance's root, leaving the file's id for the instance naming a destroyed node (a game's prefab instantiate returned a dead handle).
4. Node paths (ADR 0452) are names joined by `/`, empty parts skipped. `nodePathOf` wrote a path for a node named `""` or `"A/B"` that `resolveNodePath` can't read back (wave 25 D), and the Timeline's binding picker built such paths itself.

Also, `migrateSceneFile` failed with a property read on a file holding `null` or a `nodes` value that isn't a list, and read a file without `nodes` as empty only when a component alias was registered.

## Decision

- **Scenes don't persist.** `GameObject.makePersistent` throws for a scene node (loaded scene or sub-scene), naming the two ways that work: make the nodes inside it persistent, or list the scene as an autoload. `makePersistent` keeps its signature.
- **The new scene is active before the old ones go.** A replacing load builds the new scene, flags it as a scene node, then destroys the old ones in the same batch. What their teardown creates without a parent lands in the new scene. Order of hooks is unchanged: the old scenes' `onDisable`/`onDestroy` still run before the new scene wakes (ADR 0574).
- **`removeNode` never removes the instance's root**, by an empty target or by the root's alias; both are the same problem (a game stops, the editor reports and skips it), in the fold so every adapter agrees.
- **A node whose name, or an ancestor's below the root, is empty or holds `/` has no path.** `nodePathOf` returns null for it (as for a node outside the root); `nodeChoices` uses `nodePathOf` and leaves such nodes and their subtrees out. Names are not escaped: no path syntax changes, and `GameObject.find` and `{"$node": "/Name"}` keep the same reading.
- **Scene file shape:** no `nodes` is an empty file, always; a `nodes` value that isn't a list is an error naming the file; a file holding `null` gets the "missing or invalid format" error.

## Alternatives considered

- **Clear the scene flag in `makePersistent`** so a scene can persist as a plain node: it would keep a `SceneInstance` on a node that is no longer a scene, and `node.scene` would change for everything inside. A clear error is easier to act on.
- **Escape `/` in path names** (`A\/B`): changes the path syntax animation files, `GameObject.find` and node references share, for names people rarely write. Not worth it; the editor no longer offers such nodes.

## Consequences

**Positive**
- Persistent nodes are only the ones a game asked for; scene teardown can't leak nodes into every later scene.
- Every path the editor writes resolves back to its node.

**Negative / costs**
- Code that called `makePersistent` on a scene node now throws (it never persisted).
- A node created in an old scene's `onDestroy` during a replacing load now belongs to the new scene (was: persistent under the root).
- Nodes named `""` or with `/` can't be bound by animation tracks or timeline tracks; rename them.

## Deprecates

Nothing.

## Open questions

- Unloading the last scene (`SceneManager.unload`) still puts what its teardown creates under the World root, as there's no scene left to hold it.

## References

As built: `src/engine/core/GameObject.ts` (`makePersistent`), `src/engine/scene/SceneManager.ts` (`load`'s swap), `src/engine/scene/overrideFold.ts` (`route`), `src/engine/scene/SceneLoader.ts` (`migrateSceneFile`), `src/engine/animation/bindingPath.ts` (`nodePathOf`), `src/plugins/animation/editor/timeline/timelineModelLogic.ts` (`nodeChoices`). Tests: `src/engine/tests/scene.test.ts`, `src/engine/tests/overrideFold.test.ts`, `src/engine/animation/bindingPath.test.ts`, `src/plugins/animation/editor/timeline/timelineLogic.test.ts`.
