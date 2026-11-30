# 0604. Editor state follows the engine's rules and says what it drops

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0022, 0026, 0087, 0094, 0122, 0280, 0395, 0396, 0433, 0549

## Context

Wave 23 agents left seven follow-ups where the editor (or a runtime) disagreed with the rule it was meant to follow, or claimed work it hadn't done:

1. Closing the played scene's tab stopped play only after the tab's history had stopped, so "Keep values" were written into a scene about to be discarded while the status said "written".
2. The Input dialog resolved bare action names over its sets A to Z by id; the engine (`findAction`, ADR 0549) takes the first set in definition order. The two could name different actions.
3. Apply removed overrides aimed at a prefab child that no longer exists and counted them as applied.
4. Hidden and locked flags are keyed by node id and outlived the node: a paste reusing a deleted id started hidden, and Change Id lost them.
5. A particle burst with a huge `cycles` and interval 0 counted every cycle out in one frame (and its cycle index, an `Int32Array`, wrapped past 2^31).
6. The line card's width curve kept only `[x, y]` of each key, throwing away segment shapes and Bézier handles on any edit.
7. `Decals.project` composed its matrix from the rotation as given, so a non-unit quaternion scaled and skewed the box.

## Decision

- **Play stops before a tab closes.** `SceneTabs.close` stops play (the `beforeSwitch` seam) before checking for unsaved changes when the active tab is among those closing, and `closeNow` stops it before forgetting the tab. Kept values land in the open tab, count as unsaved changes (the close prompt covers them; Cancel keeps them in the open tab), and stay in its edit history.
- **One resolution order.** `setInfos(sets, engine)` orders the dialog's sets as `inputActionSets()` gives them (definition order); asset sets the engine hasn't loaded follow, A to Z. Every editor resolution goes through `findAction` over that list. The list on screen stays A to Z.
- **Apply reports drops.** `applyOverridesTo` returns `ApplyOutcome { applied, dropped }`: the fold's problem hook (`ApplyToPrefab.problem`) marks each override whose target the fold couldn't find as dropped. Dropped overrides still leave the instance (a game stops on them); the status bar names them, and is an error when nothing applied.
- **Flags follow nodes.** `nodeVisibility.ts` forgets flags whose node is no longer in the scene after each edit (once the scene's own flags are loaded), and `carryNodeFlags(moved)` moves them with Change Id, in one batch with the command.
- **A burst's per-frame work is bounded.** The kernel spawner counts at most `capacity` of a burst's due cycles one by one per segment, and stops once the frame's count reaches capacity; the remaining due cycles are skipped (they could add nothing the frame keeps). Cycle indices are float.
- **The line card keeps key shapes.** `widthCurveKeys` (lines editor) reads the stored curve with `parseCurve` and the card writes the graph's keys back whole.
- **`Decals.project` normalises its rotation** (a copy; the caller's value is untouched).

## Alternatives considered

- **Skip the kept values when the played tab closes** — loses edits the user asked to keep; writing them into the tab before the prompt keeps them recoverable.
- **Sort the engine's sets A to Z** — would change which action existing projects' bare names mean in the game.
- **Keep unappliable overrides on the instance** — the game stops on them, so leaving them would leave a broken instance; dropping and saying so is clearer.

## Consequences

**Positive**
- The editor shows what the game does for bare action names; Apply, play stop and the line card no longer claim or lose work silently.
- A malformed burst can't stall a frame.

**Negative / costs**
- Closing the played tab now stops play even when the close prompt is then cancelled.
- Undoing a node's deletion doesn't bring its hidden or locked flag back; undoing a Change Id leaves the flags on the new id, which is then forgotten.
- A burst whose count is 0 for more than `capacity` due cycles in one frame skips the rest of that frame's cycles.

## Deprecates

`applyOverridesTo`'s plain number result (editor-internal), replaced by `ApplyOutcome`.

## Open questions

The audio plugin's reverb send curve card strips key shapes the same way the line card did (not changed: audio was out of scope this wave). Overrides the fold skips without raising a problem (it reports only missing targets and some missing components) still count as applied.

## As built

`src/editor/sceneTabs.ts`, `inputDialogModel.ts` (`setInfos`), `prefabs.ts` (`ApplyOutcome`), `nodeEdits.ts`, `nodeVisibility.ts` (`carryNodeFlags`), `src/engine/render/particles/gpu/spawner.ts`, `src/plugins/lines/editor/widthCurve.ts`, `src/plugins/decals/runtime/Decals.ts`; each with a test that fails without its fix.
