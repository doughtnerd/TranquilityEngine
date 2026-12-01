# 0656. Rebinding cancels with Escape or the gamepad's back button, players reset one action, and drafts follow flipbook renames

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0337, 0339, 0340, 0371, 0373, 0531, 0618, 0645, 0652

## Context

Wave 34's follow-ups on rebinding, the control mapper and editor references:

1. **A gamepad-only player couldn't cancel a rebind** except by waiting for the timeout: `RebindOptions.cancel` was one
   control, default `<Keyboard>/escape`, and `UIControlMapper` passed Escape.
2. **The control mapper reset only every binding**, never one action's.
3. **Repeat's timing was lost on Save while repeat was off:** the mapper turned repeat off by deleting
   `accessibility.repeat` and kept the timing in a component field, which neither Save nor a fresh screen saw.
4. **Renaming a flipbook** (the Import Settings card, the Sprite Editor's Flipbooks tab) left references to
   `image.png#Flip/<old>` pointing at nothing. Both edit a draft the host writes on Apply, so a rename can't rewrite
   references when it's made (a discarded draft would leave them pointing at a name the sidecar never got).
5. **Instances among another instance's `addNodes` overrides** weren't rebuilt when a prefab they use changed on disk
   (ADR 0652's open question).

## Decision

- **Cancel controls are a list.** `RebindOptions.cancel?: string | readonly string[]` (a lone path still works; `[]`
  means none, only `timeout` ends the wait). The default is `DEFAULT_REBIND_CANCEL`, `["<Keyboard>/escape",
  "<Gamepad>/select"]`: Escape and the gamepad's back button (View, Create, −), the platform's "back" that games
  rarely bind. The east button (B, Circle) is **not** a default: it is commonly bound, and a cancel control can never be
  bound by that rebind. `PendingRebind.cancel` (the input debugger's) is now the list. `UIControlMapper.cancelControls`
  (comma-separated, empty for the default) is the screen's own set; its status line names the cancel control of the
  cell's devices ("Esc" for a key, "View" on an Xbox pad).
- **One action resets.** `PlayerInput.resetBindings(action?)`: with an action (bare or `"set.Id:action"`), it drops that
  action's overrides, added mappings (later additions move down with their overrides) and removals in every context and
  for every device, returning whether anything changed (`profiles.ts` `clearActionBindings`). Without one it clears all
  and returns true. The mapper puts a focusable **Reset** button (`row.reset`, `text.resetAction`) on each action's
  first row; it calls `resetBindings(action)`.
- **Repeat switches off in the settings.** `InputAccessibility.repeat.enabled?: boolean`; `false` turns repeat off and
  keeps `delay`, `interval` and `actions`, so Save writes them. The mapper's toggle sets and clears it; its memory field
  is gone.
- **Drafts follow flipbook renames.** A flipbook renamed in a draft carries the name it was saved under (`renamedFrom`,
  set by `renamedFlipbook`, exported to plugins from the SDK; never written, as the sidecar format keeps only slices,
  fps and loop). Both hosts write through `applyImportSettings(project, image, draft, sliceRenames?)`
  (`assetOps.ts`), which writes the sidecar without the marks and points `image#Flip/<from>` at `image#Flip/<to>` (with
  any slice renames) in one reference rewrite through the project file edit loop, so open scene tabs take it as one
  undo step.
- **Added instances count.** `prefabsOf(node)` (`prefabNesting.ts`) lists a node's prefab and those of instances among
  its overrides' added nodes, at any depth; `wouldNest` walks them, and the project file edit loop rebuilds every open
  scene node that `showsPrefab` the changed file.

## Alternatives considered

- **East button as a default cancel** — the usual "back" in menus, but then no gamepad rebind could bind it.
- **A separate per-action reset method** (`resetAction`) — an optional argument keeps one name for one idea.
- **Detecting flipbook renames by diffing saved and edited flipbooks** — misses a rename plus an edit in one draft.
- **Rewriting references when the rename is made** — a discarded draft would leave references to a name that was
  never saved.

## Consequences

**Positive**
- A pad-only player can back out of a rebind; games choose their own set.
- Players fix one action without losing their other changes.
- Repeat's timing survives Save, reload and a new screen.
- Flipbook references follow renames as slice and file references do.

**Negative / costs**
- Behaviour change: `<Gamepad>/select` now cancels a rebind by default and can't be bound by one unless the game passes
  its own `cancel`.
- `resetBindings` returns a boolean (was void).
- A profile saved with `repeat.enabled: false` read by an older Myco has repeat on.

## As built

- `src/engine/input/rebind.ts` (`DEFAULT_REBIND_CANCEL`, `cancelPaths`), `facade.ts` (`resetBindings(action?)`),
  `profiles.ts` (`clearActionBindings`, `repeat.enabled`), `actionPhases.ts`.
- `src/plugins/ui/runtime/UIControlMapper.ts`, `controlMapper/{rows,settings,text,view}.ts`,
  `builtin/ControlMapper.svelte` (a reset column on every row, empty where there's no button, so columns line up).
- `src/editor/flipbookRenames.ts`, `assetOps.ts` (`applyImportSettings`), `ui/AssetInspector.tsx`,
  `ui/SpriteEditor.tsx`, `plugins/animation/editor/twoD/flipbookLogic.ts`; `src/editor/prefabNesting.ts`,
  `projectFileEdits.ts`.
- Tests: `inputRebind.test.ts`, `inputProfiles.test.ts`, `inputEvaluation.test.ts`, `uiControlMapper.test.ts`,
  `flipbookRenames.test.ts`, `flipbookLogic.test.ts`, `sceneTabEdits.test.ts`.
