# 0531. The control mapper and the device snapshot are composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0310, 0335, 0336, 0337, 0340, 0423, 0527

## Context

Two input files were over 1000 lines:

- `plugins/ui/runtime/UIControlMapper.ts` (1146 lines, 19 engine imports) did five jobs: its words (the text table), the binding rows (listing actions, reading prompts into cells, conflicts, labels for rebind results), the accessibility section (rows, values, what a toggle or stepper writes, row-by-row focus neighbours), the view model (plain data for `ControlMapper.svelte`), and the component itself (fields, frame, rebind, unbind, reset, save, focus).
- `engine/input/devices.ts` (1067 lines) held the snapshot's types, the keyboard and pointer with the routing step, and three self-contained device states: the touchscreen (slots, primary touch, swipe, pinch), the pen, and the gamepads (connection, buttons, axes, touchpad, sensors, battery), each with its own queue and the one-press-per-frame rule.
- Copied knowledge: the mapper's "UICanvas at or above a node" walk was the same as `engine/ui/navigation.ts`'s private `canvasAbove`; the comma-list parsing of its fields was written out four times; the waiting text's cancel label "Esc" was hard-coded beside the cancel path, though the prompt label table names that key; `DeviceEventSink` declared `gamepadTouch` and `gamepadBattery` twice; the pointer-type rule in routing read the pen's and touchscreen's bitmasks directly.
- A bug: a rebind wait whose player left never ended. The mapper matched results to whichever node `InputPlayers.get(player)` returned and kept waiting while that was valid; when the player left, their pending rebind died with their node (no `RebindResult` comes), and when a player joined in their place (automatic joining does at once) the mapper waited forever: every cell read "Press a key…" and no click or Delete was handled again.

## Decision

We will keep `UIControlMapper` and `devices` as the things callers use (their exported names and behaviour unchanged) and compose them from focused modules, each given what it needs:

- `plugins/ui/runtime/controlMapper/text.ts`: `UIControlMapperText`, `defaultText()`, `fill`, `titleCase`, `commaList`.
- `controlMapper/rows.ts`: `syncedRows(input, { actions, keyboard, gamepad, text, labelOf })` → `{ signature, fresh(), fillInto(rows) }`; `CellState`, `RowState`, `cellsOf`, `actsOn`, `holdsCell`, `focusedCell`, `firstCell`, `boundLabel`, `chordLabel`. Only it reads action sets, prompts, device families and paired devices.
- `controlMapper/settings.ts`: `syncedSettings(fields)`, `showSettings(rows, accessibility, text, labelOf, repeatMemory)`, `changedSettings(cur, row, op, repeatMemory, repeatActions)` → `{ next, repeatMemory }`, `settingsNav(settings, below)`.
- `controlMapper/view.ts`: `viewModel(state, look)` → the view's `ViewModel`.
- `UIControlMapper.ts` keeps the component: fields, lifecycle, the frame, clicks (rebind, unbind, reset, save, settings), focus placement and drawing. It uses `canvasAbove` from `engine/ui/navigation.ts` (now exported) and names the cancel key with `controlLabel`.
- `engine/input/touchscreenState.ts` (`Touchscreen`, `TouchscreenSnapshot`, swipe and primary-touch constants), `penState.ts` (`Pen`, `PenSnapshot`) and `gamepadState.ts` (`Gamepads`, `GamepadInfo`, `GamepadSnapshot`): each owns its device's queue, apply step, routing answer and raw events (handed to an `emit` callback), and exposes `drivesPointer` where routing needs it. `clampFinite.ts` is the clamp they share (NaN reads 0). `devices.ts` keeps the snapshot, the keyboard and pointer, routing and the reading end, and re-exports the moved types.

None of the new modules is a contract for other domains.

## Alternatives considered

- **Move routing out of `devices.ts` too** — it reads and writes the key sets on every line; a module for it would take the whole keyboard state as a parameter.
- **Split the mapper's focus handling into its own module** — it acts on the rendered buttons and the mapper's last-focused cell during drawing; separated, it would need the component's whole state.

## Consequences

**Positive**
- `UIControlMapper.ts` 1146 → 660 lines, engine imports 19 → 15 (no action-set, glyph, family, accessibility or dead-zone imports); `rows.ts` 232, `settings.ts` 209, `text.ts` 120, `view.ts` 112. `devices.ts` 1067 → 582; `touchscreenState.ts` 233, `penState.ts` 154, `gamepadState.ts` 221.
- One canvas walk, one comma-list parser, one cancel-key label, one `DeviceEventSink` declaration per method.
- Bug fixed (`engine/tests/uiControlMapper.test.ts`, "stops waiting when the player it rebinds for leaves…"): the wait remembers the player node it was started for, takes results for that node only, and is dropped once that node is gone or another node is the player.

**Negative / costs**
- Behaviour change on purpose: a wait whose player left ends as canceled (status "Canceled.", replaced by the no-player status while no player has that index).

## Open questions

- `controlMapper/view.ts` and `plugins/subtitles/runtime/SubtitleDisplay.ts` format a `Color` as percentage `rgba()` the same way; a shared helper would sit in the engine UI and was left for a round that owns both plugins.

## References

- As built: `src/plugins/ui/runtime/UIControlMapper.ts`, `src/plugins/ui/runtime/controlMapper/{rows,settings,text,view}.ts`, `src/engine/input/{devices,touchscreenState,penState,gamepadState,clampFinite}.ts`, `src/engine/ui/navigation.ts`.
- Tests: `engine/tests/uiControlMapper.test.ts` and the input tests `vitest related` selects.
