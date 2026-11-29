# 0538. The Svelte nodes delegate media and form fields, and the Sequence Inspector is one view per selection

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0343, 0423, 0428, 0430, 0512, 0517

## Context

Two files were left large by earlier splits. `plugins/ui/svelte/nodes.ts` (1,012 lines; ADR 0512's open question)
held the DOM's Element subset, and with it how a `<video>`'s and a form control's state lives across its hosted
element: pending media fields and their defaults (read in `nodes.ts`, set in `media.ts`, flushed in `hostSync.ts`),
pending values and checked state (kept in `hostSync.forget`, flushed in `hostSync.materialize`, written through
`_writeValue`/`_writeState` from `formDefaults.ts`), radio and option selectedness, and HTML's `stepUp`.

`studio/screens/playlists/sequence/SequenceView.tsx` (761 lines, fan-out 38) still ran edits inline (track toggles and
order, automation points and lanes, tempo, meter, the sequence's end, marker rename, a curve shown on a clip), each label
written beside a copy in `sequenceCommands.ts` or the Inspector. `SequenceInspector.tsx` (598 lines, fan-out 36) was one
function with a branch per selection type, its own copies of those edits (and of the tempo field's parsing, also in
`TimelinePopovers.tsx`), and a clip Enabled toggle with a different rule from E's.

## Decision

**Svelte nodes.** `UIRenderElement` keeps the DOM's surface; its members delegate:
- `media.ts` owns media state across hosting: `mediaField(node, "volume" | "muted" | "playbackRate")` (with each
  field's default), `setMediaField`, `playMedia`, `pauseMedia`, `mediaPaused`, `mediaTime`, `seekMedia`, and
  `attachMedia(node)` (the pending flush and relays, moved from `hostSync.ts`).
- New `formFields.ts` owns form-field state: `fieldValue`, `writeFieldValue`, `fieldState`, `writeFieldState`,
  `applyPendingValue`, `applyPendingState`, `keepFieldState` (the value and checkable tag sets, once), `selectOptions`,
  `formOf`, `hostedForm`, `stepField`. The internal `_writeValue`/`_writeState` members are gone; `formDefaults.ts`,
  `rendererHooks.ts` and `hostSync.ts` call these.

**Sequence.** `sequenceCommands(ctx)` is where every shared edit and its label live: `showCurve`, `openLanes`,
`toggleLanes`, `addEnvelope`, `addPointAt`, `removePoints`, `shapePoints`, `removeLane`, `drivenBy`, `writeCurve`,
`toggleTrack`, `reorderTrack`, `renameMarkerTo`, `tempo`, `typeTempo`, `meter`, `endAt`, `nudgeEnd`, `addLoopSpan`.
`pointMenu` takes the commands. `sequenceGestures` gains `loopRowDrag` and `volumeDrag`; `automationEdits` gains
`shownCurve(clip, chosen)`; `sequenceSelection` gains `selectionSpan` (what Z zooms to); `sequenceGrid` gains
`MIN_BPM`/`MAX_BPM` and `typedTempo(text)` (used by `setTempo`, the popover and `typeTempo`).

The Inspector is one view per selection: `ClipInspector`, `TrackInspector`, `LoopInspector`, `MarkerInspector`,
`PointsInspector` (`PointsSection`), over `inspectorKit.tsx` (`InspectorKit`: the sequence, writable, commands, runner,
format, live inputs, curve editor; and the shared `Header`, `Fld`, `NameField`, `Timecode`, `AutomateFor`, `AutoSlider`,
`EnabledRow`, `BehaviourFields`, `AutomationList`). `SequenceInspector.tsx` builds the kit, dispatches, and shows the
sequence's own fields.

## Alternatives considered

- **Leave `nodes.ts` whole.** Its media and form members weren't the DOM's surface but state handling spread over
  four files; one module per kind of state is the real split.
- **One Inspector file with sub-functions.** It kept the fan-out (every view's imports in one file) and the inline edits.

## Consequences

**Positive**
- `nodes.ts` 1,013 → 927 lines and drops three engine imports (snap, components, formControls); `SequenceView.tsx` 761 →
  741 lines, fan-out 38 → 36; `SequenceInspector.tsx` 598 → 114 lines (per view: 41–265 lines, at most 21 imports).
- Each edit label is written once (e.g. "Delete automation point(s)", "Curve shape: …", track Mute/Solo/Enable).

**Behaviour changed on purpose**
- `stepUp`/`stepDown` follow HTML: nothing when `min` > `max`, and nothing when clamping to `max`/`min` would move the
  value the other way (10 with step 3 under max 10 stayed 10; it went to 9). Tests in `renderer.test.ts`.
- A clip menu's Enable/Disable item says what it does to the selection (E's rule: disable when any is enabled), not the
  clicked clip's state; the Inspector's clip Enabled shows On while any selected clip is and toggles by the same rule
  (it enabled all from a mixed selection, the opposite of E). Test in `sequenceCommands.test.ts`.
- The Inspector's delete on an automation row is labelled "Delete automation", as the lane row's always was ("Remove
  automation" before).

**Negative / costs**
- Inspector views take a kit object; a new field needing more context widens `InspectorKit`.

## Deprecates

`UIRenderElement._writeValue` and `_writeState` (removed).

## Open questions

- `SequenceView.tsx`'s remaining fan-out is mostly drawing (clip geometry, overlays, the lane rows); a `TrackBlock`
  view for one track's rows could take it further.

## References

- As built: Svelte conformance 1,365 of 1,365 before and after, `results.json` identical.
