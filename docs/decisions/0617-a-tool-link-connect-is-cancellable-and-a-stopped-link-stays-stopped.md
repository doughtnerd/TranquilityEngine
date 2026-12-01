# 0617. A tool link's connect is cancellable, and a stopped link stays stopped

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0376, 0403, 0404, 0341

## Context

Wave 26 reviewed the tool side of the debug link (`src/editor/debugLink/`, `src/studio/debugLink/`, `src/studio/boot/`,
`src/studio/start/`). Four faults came out of it:

- **A closed Connect dialog still connected.** `connectToBuild` tried each candidate for up to 4 s (15 s for a room)
  and had no way to stop. Cancel, Escape or the backdrop unmounted the dialog, but the flow went on. A build that
  answered afterwards paired and joined `builds` after the person had given up.
- **`stop()` while `apply()` was starting to listen left a live listener.** `apply` checked a generation counter
  that only `apply` raised. When the listen finished after `stop()`, the listener was installed and the state read
  `listening`. The Studio's `startStudioDebugLink` stop and the editor's `startEditorDebugLink` stop both run into
  this when they stop during start-up.
- **Refusing a build left its other waiting connections.** A build that reconnected before its first connection was
  seen to close had two entries in `pending`. Refusing one left the other, so the accept prompt asked again.
- **Two Studio items bound for one path lost a file.** `moveStudioAssetsTo(["a/x.ogg", "b/x.ogg"], "c")` made two
  moves to `c/x.ogg`. `taken` checks only paths that already exist, and a rename overwrites, so the second file
  replaced the first.

The editor and the Studio also each wrote the same listening-transport factory and the same "apply the cleaned
preferences on each change" effect.

## Decision

We will:

- **Make a connect cancellable.** The interface:
  - `connectToBuild(target, host, signal?: AbortSignal)`
  - `EditorDebugLink.connect(target, { signal? })`
  - `ConnectDialogProps.onConnect(target, signal)`

  An abort cancels the attempt in flight at once (`ConnectAttempt.cancel`), so nothing pairs after it. No further
  candidate is tried, and the promise rejects with a new `ConnectFailure` kind, `{ kind: "cancelled" }`
  (`CANCELLED_MESSAGE`). A build that paired before the abort stays connected. The dialog aborts its connect when it
  unmounts. The link aborts every connect in flight when it closes its connectors (`stop`, `apply`).
- **Raise the generation in `closeListening`,** so a listen that finishes after `stop()` or a later `apply()`
  closes its listener and doesn't install it.
- **Make `refuse(id)` turn away every pending entry with the same host and name.**
- **Make `moveStudioAssets` refuse moves where two items go to one path.** Nothing moves, and the status reads
  "Can't move: two items would be <path>." This applies whether or not the editor holds the project.
- **Add `editor/debugLink/hostLink.ts`** (`hostListenTransport()`, `followPreferences(link, preferences)`). The
  editor's `link.ts` and the Studio's `studioLink.ts` start their links through it.

## Alternatives considered

- **Leave the flow running and drop a late peer when it pairs.** The build would see a pairing, then a close, and a
  single-use code would be spent for nothing. Cancelling the attempt is cleaner.
- **Check for clashing targets in the editor's `moveAssets`.** The editor's own move has the same gap. It is outside
  this area, so it is reported rather than changed here. The Studio's check sits in front of both of its paths.

## Consequences

**Positive**
- Cancel means cancel: no build joins after the Connect dialog closes or the link restarts.
- Stopping a tool during start-up leaves it off, and its port is free.
- The accept prompt asks once per build.
- A Studio multi-move can't overwrite a file.

**Negative / costs**
- `ConnectFailure` has a fifth kind. Callers that switch on it must handle `cancelled`. The dialog never shows it,
  because it is unmounted by then.

## Deprecates

Nothing.

## Open questions

- The editor's `moveAssets` (`editor/assetOps.ts`) still accepts two moves to one target.

## References

- `src/editor/debugLink/connectFlow.ts`, `editorLink.ts`, `ConnectDialog.tsx`, `hostLink.ts`
- `src/studio/boot/studioAssetOps.ts`
- Tests: `connectFlow.test.ts`, `editorLink.test.ts`, `studio/boot/studioBoot.test.ts`

## As built

- `connectFlow.test.ts`: "an abort (the dialog closed) cancels the attempt in flight…"
- `editorLink.test.ts`: "a stop while it is still starting to listen leaves it off, and the address free"; "a
  connect is cancelled by its signal, and by the link stopping"; "refusing a build turns away its other connections
  still waiting…"
- `studioBoot.test.ts`: "refuses to move two items of one name into one folder…"

Each of these failed before its fix.
