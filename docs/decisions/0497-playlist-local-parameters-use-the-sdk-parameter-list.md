# 0497. Playlist local parameters use the SDK parameter list

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0304, 0307, 0343, 0344

## Context

Global parameters are edited through the ADR 0304 parameter list (`editor/sdk/parameterList.ts`), plugged into
`audio.json` by `globalParameterList` (`studio/screens/mixer/globalParameters.ts`) and shown as the SDK `ParameterCards`.
A playlist's local parameters had their own hand-written editor, `LocalParameters` in `PlaylistInspector.tsx`, with
checks in `setParameters` (`playlistEdits.ts`). The two had drifted:

- a new parameter was `param1`, `param2`… (SDK: "Parameter", "Parameter 2"…);
- switching to labels gave `["a", "b"]` (SDK: "State 1", "State 2"); labels back to a number reset 0..1 (SDK: max at
  labels − 1, default at the default label's index);
- a min above max was clamped (SDK and the parse: the two swap);
- Add had no limit check (only `setParameters` refused past the core's 16 slots);
- `setParameters` rewrote references only when exactly one name changed, and a remove touched no reference.

**Bug:** removing a local parameter that a Switch, a Blend axis, a curve, an automation lane or a loop binding read left
that reference naming a parameter that no longer exists (or, worse, silently reading a global one of the same name).

## Decision

We will edit local parameters with the SDK list and cards:

- `localParameterList: ParameterList<PlaylistBody>` (`playlistEdits.ts`) is `parameterList` over the body's
  `parameters`, limit `PLAYLIST_LIMITS.parameters`; its `rename` is `renamePlaylistParameter(b, from, to, "local")`
  (the engine's walk, as before) and its `remove` is the new engine
  `removePlaylistParameter(json, name)` (`engine/audio/playlist/references.ts`).
- The inspector's "Local parameters" section renders `ParameterCards` over the body; each result is the body edit.
  `LocalParameters` and `setParameters` are deleted.
- **Removal follows global removal** (which drops the automation lanes and snapshot conditions reading it in the same
  document): what read the parameter goes, or is left unbound where it can't go:
  - a voice curve or automation lane keyed on it (instance, track, clip) is dropped; a second input (`by`) on it is dropped;
  - a loop's `binding` on it is dropped (the loop then shows the `unboundLoop` lint);
  - a Switch's `parameter` and a Blend axis become `""` (the `unboundParameter` lint says so).
  - When an embedded playlist still defines that name, every reference reads that one (the runtime's rule) and stays.

  Blocking removal while referenced was the other option; global removal doesn't block, so neither does this, and
  Undo brings everything back in one step.

## Consequences

**Positive**
- Fixed: no dangling local parameter reference after a remove (`playlistModels.test.ts` "removing a local parameter…",
  which fails with the old remove; `references.test.ts` covers every use on file JSON).
- Local and global parameters behave the same: names, kinds, ranges, labels, limit, refusal messages.

**Negative / costs**
- Behaviour changes on purpose: new names "Parameter"…, labels "State 1/2", min/max swap, the SDK's kind conversion,
  undo labels ("Add parameter", "Rename parameter a to b"…) instead of "Change setting". The section now has the cards'
  own "Parameters" heading under its "Local parameters" title.
- A removed local that shadowed a global of the same name does not hand its references over to the global; they are
  cleared. Re-pick the global if that was meant.

## Deprecates

`LocalParameters` (`PlaylistInspector.tsx`), `setParameters` (`playlistEdits.ts`) and the `.pl-params`/`.pl-param` CSS:
removed.

## Open questions

None.

## References

- `src/editor/sdk/parameterList.ts`, `src/studio/screens/mixer/globalParameters.ts`
- `src/engine/audio/playlist/references.ts`, `src/engine/audio/playlist/lint.ts`
