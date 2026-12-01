# 0635. Bad time values are refused, the frame loop survives a throwing frame, and listeners removed mid-notify aren't told

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0011, 0024, 0032, 0135, 0317, 0376, 0384, 0439, 0582, 0615, 0631

## Context

Wave 30's second look at `engine/core` and `engine/platform` found these, each reproduced through the interface callers use:

1. `Time.timeScale = NaN` (a script's `0 / 0`) made `deltaTime` and game time NaN for good; `Infinity` did too on a frame of 0 seconds (`Infinity × 0`). `Time.fixedDeltaTime = 0` (or negative) ran `maxSubSteps` fixed steps of no time every frame; NaN left `fixedAlpha` at 0 forever. `project.json` already refuses these (settings validation); the setters and direct writes to `world.time` didn't.
2. `Engine.start()`'s requestAnimationFrame callback asked for the next frame only after `step` returned, so one frame that threw (a frame hook, a surface, a World service's `interpolate`, a deferred op) stopped the game for good. And `stop()` then `start()` inside a frame left two loops, each stepping every frame.
3. `_startWorldService` created a loaded service's instance synchronously and let a throwing `create` escape, so `addComponent` threw from `_onComponentAttached` (after a load the same failure was a logged rejection).
4. Notifying copied the listener list but didn't check it again: a World `onChange` listener, an Engine lifecycle listener or an Engine frame hook removed by an earlier one was still called. World lifecycle observers were walked live, so one that removed itself skipped the next.
5. `registerComponentAlias` called twice with the same alias (two plugins reading one old id) was removed by the first undo.
6. `TauriRecords` made each namespace folder once per run; if the player deleted their saves folder while the game ran, every later save failed until a restart.

## Decision

- **Time.** `Time.timeScale` throws a `RangeError` for NaN and `Infinity` (negative still counts as 0). `Time.fixedDeltaTime` throws a `RangeError` unless finite and above 0. `World.advanceClock` reads a scale written straight to `world.time` that is negative or not finite as 0 (as 0631 reads a NaN frame), and `World.step` runs no fixed steps while the fixed step or the scale isn't a finite number above 0.
- **The loop.** `Engine.start` steps inside a try: an error is logged with `console.error` once per message (an `onceWarner`, 0555) and the next frame is requested. Each `start()` bumps a loop generation; a callback of an older loop ends without stepping or asking again. `Engine.step` called directly still throws (tests, hosts that own the loop).
- **World services.** `_startWorldService` returns a rejected promise when `create` throws on the synchronous path, as on the asynchronous one; `_onComponentAttached` logs it.
- **Notify rule.** Every core notify list calls, from a snapshot, only members still in the list: `World` handle listeners, `notifyEngineLifecycle`, the Engine's frame hooks, and World lifecycle observers through one function, `_forEachWorldLifecycleObserver(tell)` in `worldLifecycle.ts`, which replaces `_worldLifecycleObservers()`. One added meanwhile waits for the next notification.
- **Aliases.** Each registration of the same alias holds it; it goes with the last holder's undo; an undo counts once.
- **Saves.** `TauriRecords.put`, when a write fails and the namespace folder is gone, makes it again and writes once more; any other failure is thrown as before.

## Alternatives considered

- **Clamp NaN time scales to 0 silently, as 0631 did for frames** — a frame's length comes from the browser; a time scale comes from game code, where a NaN is a bug to report at its source. Direct writes to `world.time` (not a public API) still get the silent rule, so the clock never goes NaN.
- **Contain each World's step inside `Engine.step`** — changes what direct callers and tests see; the loop is where an uncaught error stops the game, so containment lives there.
- **Always `mkdir` before a save** — an extra IPC call per save for a rare case.

## Consequences

**Positive**
- A NaN time scale or a zero fixed step is reported where it's written instead of freezing or flooding the game; the rAF loop can't die from one bad frame; listener lists behave the same whatever earlier listeners do.

**Negative / costs**
- Behaviour change: assigning NaN/Infinity to `Time.timeScale`, or a non-positive/non-finite `Time.fixedDeltaTime`, now throws (inside a script hook it is contained and logged).
- A frame that throws every frame logs once per distinct message, so a repeating error is quiet after its first report.

## Deprecates

`_worldLifecycleObservers()` (internal), replaced by `_forEachWorldLifecycleObserver`.

## Open questions

None.

## As built

- `src/engine/core/Time.ts`, `World.ts` (`advanceClock`, `step`, `lifecycleChanged`, `_idleFrame`), `worldLifecycle.ts`, `engineLifecycle.ts`, `worldServices.ts`, `registry.ts`; `src/engine/boot/Engine.ts` (`start`, `step`'s frame hooks); `src/engine/platform/tauriRecords.ts`.
- Tests: `worldFrame.test.ts` (time scale, fixed step), `engineWorlds.test.ts` (the Engine frame loop: throwing frame, restart in a frame, removed hooks and lifecycle listeners), `worldLifecycle.test.ts` (removed listener and observer), `worldServices.test.ts` (throwing create), `componentAlias.test.ts` (shared alias), `storage.test.ts` (deleted namespace folder). Each failed before its fix.
- Checked without change: system ordering (loops are broken at the latest constraint, 0397; unknown `after`/`before` names are ignored on purpose, since they may name a system defined later or in another World), systems added or removed during a frame (the running pass keeps its array; the change applies next pass), query rows during component add/remove (collected once, rows re-checked for presence and liveness), entity slot reuse (only `_destroyNodeNow`, used by the loader on nodes no pass is iterating, frees a slot mid-frame), the fixed-step spiral limit (`maxSubSteps`, accumulator clamped to one step), `uniqueName`, `projectPath`, IndexedDB error paths (0587). Core's outward edges stay 0.
