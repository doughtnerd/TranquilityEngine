# 0631. The last scene's teardown spawns go with it, disabled character controllers don't move, and wave 29 follow-up fixes

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0011, 0016, 0041, 0091, 0339, 0356, 0587, 0630

## Context

Wave 29's reviews left six follow-ups, each confirmed through a real interface:

1. `World.advanceClock` clamped `dt` with `Math.max(dt, 0)`, which keeps NaN: one NaN frame made `time.time` NaN for good. A negative `dt` also wound a World's own `realtimeSinceStartup` back.
2. `Locale.setLanguage(Locale.language)` reloaded the language, raised `epoch` and called every `onChange` listener with `previous === language`. Nothing in the engine, the editor (`applyPlayLanguage` already skips the call) or the plugins needed that forced refresh; table edits and hot reload raise `epoch` on their own path.
3. A disabled `CharacterController` / `CharacterController2D` (or one on an inactive node) has no active collider, so `PhysicsCore.moveCharacter` returned null and `move` took the "before the controller exists" path: the node moved straight through walls. Unity's `CharacterController.Move` on a disabled controller does nothing and logs.
4. `PlayerInput.loadBindings` read a profile file of format 3 or above as format 2, silently, against ADR 0587's rule that a newer format version is refused under every policy.
5. The player parsed `game.json` with `Response.json()`; a broken file (or a server's HTML 404 page) put the browser's bare parser message ("Unexpected token < in JSON at position 0") on the player screen.
6. ADR 0630's open question: unloading the last scene put what its teardown (`onDisable`/`onDestroy`) created without a parent under the World root, where it persisted for the rest of the game.

## Decision

1. **A frame of NaN or negative seconds counts as 0.** `advanceClock` uses `dt > 0 ? dt : 0` for both the game clock and a World's own real-time count (the frame still counts in `frameCount`).
2. **Switching to the current language is a no-op.** `setLanguage(current)` (any letter case) resolves at once: no load, no `epoch` rise, no `onChange`. It still supersedes a pending switch to another language (that one then resolves without switching), and the choice is still remembered when the project remembers it.
3. **A disabled character controller doesn't move.** Both `move` and `simpleMove` do nothing when the controller is disabled or its node is inactive: the node stays, the last flags and velocity stay, `simpleMove`'s fall doesn't gather speed, and one warning per controller kind says why (`plugins/physics/runtime/characterMoveGate.ts`, `refusesMove`). An enabled controller before its first fixed step still moves unobstructed, as before.
4. **A newer input profile is refused.** `readProfile` returns the refusal reason for a numeric `format` above 2 and leaves the profile as it was; `loadBindings` warns `input.<profile>.json is format N, newer than this version of Myco reads (2); …` and returns false.
5. **The player reads `game.json` through `readManifest(text)`** (`src/player/manifest.ts`): invalid JSON, an HTML page, a non-object and another format each throw a sentence that names `game.json` and says what to do; the player screen shows it.
6. **What the last scene's teardown creates goes with it.** A node made without a parent (`GameObject.create`, `GameObject.instantiate`, a replicated spawn) goes to `World._defaultParent()`: the active scene; else, while the World is destroying a scene node, that scene, so `reallyDestroyNode`'s "until none are left" loop destroys it with the scene; else the World root. One warning per scene names it and points to `GameObject.makePersistent`, which still moves a node to the root (and so out of the dying scene). Tearing the whole World down warns nothing.

## Alternatives considered

- **Skip a NaN frame entirely** (no `frameCount` rise): the frame still runs its systems, so counting it with 0 seconds keeps `frameCount` honest.
- **Keep teardown spawns under the root with a warning:** the node still leaks into every later scene, the thing ADR 0630 set out to stop; a warning doesn't make it go away. Unity destroys such objects too ("Some objects were not cleaned up when closing the scene").
- **Make a disabled controller collide anyway:** it has no collider in the physics world while disabled (that is what disabling means for every collider), so colliding would need a hidden one.

## Consequences

**Positive**
- Game time recovers from a bad frame; teardown can't leak nodes; a disabled controller can't walk through walls; newer saved bindings are kept safe for the Myco that wrote them; a broken build says which file is wrong.

**Negative / costs**
- Behaviour changed on purpose: `onChange` listeners no longer hear a same-language "switch"; a disabled controller's `move` no longer moves its node; a format 3+ profile now loads nothing (was read as 2); a node created by the last scene's teardown is destroyed (was persistent under the root).

## Deprecates

Nothing.

## Open questions

None.

## References

As built: `src/engine/core/World.ts` (`advanceClock`, `_defaultParent`, `reallyDestroyNode`, `_destroyAll`), `src/engine/core/GameObject.ts`, `src/engine/scene/SceneLoader.ts`, `src/engine/net/replication/client.ts`, `src/engine/localisation/Locale.ts`, `src/plugins/physics/runtime/{characterMoveGate,CharacterController,CharacterController2D}.ts`, `src/engine/input/{profiles,facade}.ts`, `src/player/{manifest,main}.ts`. Tests (each fails without its fix): `src/engine/tests/worldFrame.test.ts`, `src/engine/localisation/Locale.test.ts`, `src/engine/tests/characterController.test.ts`, `src/engine/tests/inputProfiles.test.ts`, `src/player/manifest.test.ts`, `src/engine/tests/scene.test.ts`.
