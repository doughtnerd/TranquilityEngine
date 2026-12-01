# 0633. Animation editor previews let go of what they showed, and its edits stay inside what the parse keeps

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0373, 0603, 0614, 0579, 0026

## Context

Wave 30's second look at the animation editor (`src/plugins/animation/editor/`) found places where what the editor does
disagrees with what it leaves behind or with what the parse reads back:

- **Previews.** The Animation and Timeline windows' sessions stopped a preview on the component they were bound to *when
  it stopped*. If the binding changed while previewing (another node selected, the scene reopened, another clip chosen),
  the component that had been shown on was never let go: the Animator kept its preview instance and pose, the
  TimelineDirector kept `timeline = ".animation-preview/<n>/…"` with `playOnStart` off, and the fields the preview wrote
  stayed at the previewed values. Fields put back were those of the clip shown last, not of every version shown.
- **Int conditions and defaults.** An `int` parameter holds an i32 (`isGraphInt`). The condition rows, the parameter
  default and the float-to-int type change accepted any whole number, so a value like 2^31 was saved and the parse then
  dropped the condition, and with it the whole transition (ADR 0614), or put the default back to 0.
- **Blend space samples.** Wiring a new input into a blend space put its sample at the origin, even when another sample
  was already there; the core gives such a sample no weight, and `moveSample` refuses that point.
- **Clip import.** Removing a clip left other clips additive against its frames (`Clip#frame`) naming no clip, which
  `setAdditive` refuses.
- **Blend space drags** applied on any release (a click nudged the sample to the snapped press point) and had no cancel
  path (a cancelled pointer left the drag drawn and its listeners attached).

## Decision

- A window's preview shows through one **`PreviewHold<H, V>`** (`animationWindow/previewHold.ts`): `showing(place, value)`
  before each show (`place` = holder component, scene, binding root; null when the window binds nothing to show on),
  `release()` when the preview turns off. A different holder (or scene) than the one held is let go first (the session's
  `letGo`: `ClipPreviewPlayer.stop` / `TimelinePreviewPlayer.stop`) and every field any shown version animates (a union by
  binding) is put back as the scene holds them (`restoreBindings`, moved here from `animationSession.ts`). Both windows'
  show effects also run when the binding changes.
- The graph editor's edits of int values use the parse's rule (`isGraphInt`): `setRowValue` refuses a whole number past
  the i32 range, `setRowSubject` clamps a kept number into it, `setParameterDefault` refuses it, and `setParameterType` to
  int is refused while a condition compares the parameter with a number an int can't hold. An empty node default is
  stored as `null`, as the parse reads it.
- `connect` puts a blend space's new sample at the origin, or one past the largest x when a sample is already there.
- `removeClip` is refused while another clip is additive against one of its frames (unless another take has a clip of the
  same name).
- The blend space editor's point drags move only past 4 px, apply on release only after moving, and end without an edit on
  Escape, `pointercancel` or lost capture (the dragged preview point goes back).

## Alternatives considered

- **Stop every preview on any binding change in the window component** — the sessions are also driven from outside the
  window (record mode, tests), so the rule belongs with the session's show, not with a component effect alone.
- **Export the editor's `startPointerDrag` through `myco/editor` for the blend space** — a public API change for one
  control; the local listener set keeps the same endings (ADR 0603) without it.

## Consequences

**Positive**
- Turning a preview off, or binding elsewhere while previewing, leaves no Animator posed, no director on a preview file
  and no field at a previewed value.
- Every condition, default and sample the graph editor accepts survives the parse and gets weight.

**Negative / costs**
- A preview remembers the bindings of every version it showed until it is let go (a small map per window).

## Deprecates

`restoreBindings`' export from `animationWindow/animationSession.ts` (moved to `previewHold.ts`; its one importer,
`timelineSession.ts`, uses the new module).

## Open questions

None.

## As built

- `previewHold.ts` (new), `animationSession.ts`, `timelineSession.ts`, `AnimationWindow.tsx`, `TimelineWindow.tsx`.
- `conditionLogic.ts`, `parameterLogic.ts`, `graphEditLogic.ts` (`freeSamplePoint`), `BlendSpaceEditor.tsx`.
- `clipImport/clipImportLogic.ts` (`removeClip`).
- Tests: `editModePreview.test.ts` and `timelineSession.test.ts` (binding away while previewing), `conditionLogic.test.ts`,
  `parameterLogic.test.ts` (i32 range), `graphEditLogic.test.ts` (free sample points), `clipImportLogic.test.ts`
  (referenced clip). The blend space drag has no headless harness (no component tests run under Vitest); it is checked by
  reading only.
