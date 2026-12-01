# 0649. Editor script reloads run one at a time, folded; Bind takes keys from the window only

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0030, 0125, 0139, 0237, 0336, 0433

## Context

A second look at editor play mode and the Input dialog (wave 33) found three faults:

- Two script reloads in edit (a save and a change on disk, or two saves) each ran `loadProjectCode` at once. The
  runs could finish in either order, so the older code could be registered last, and Play started meanwhile could
  fail on half-replaced types. A reload into a running game that outlived its game called `reloadScripts` again from
  inside itself.
- A project switch or close (`stop({ discardQueued: true })`) didn't wait for a reload still loading the old
  project's code, and `endWorld` didn't await the Stop, so that code could land after the next project's.
- "Bind" in the Input dialog took presses from two sources: the window's key and pointer events, and the Engine's
  device snapshot. Pressing Enter on the Bind button put that keydown in the snapshot before capture began, so the
  next snapshot bound `<Keyboard>/enter` at once; a held key's repeats did the same through the window listener.

## Decision

**Reloads.** The play session (`playSession.ts`) runs one reload at a time, in every play state. A reload asked while
one runs is folded into a single follow-up run after it; every caller's promise resolves once the run that covers its
ask is done. Folding keeps the stronger ask: a forced reload beats a disk-change one (`outside` only if every ask
was), and it is quiet only if every ask was. Each run decides what to do (edit reload, swap into the game, queue for
Stop) when it starts, from the state then. A reload into a game that was stopped meanwhile asks for the follow-up
instead of calling itself. Play waits while a run is going.

`stop({ discardQueued: true })` drops the folded asks, ends a running drain after its current reload, and resolves
only once that reload is done; `endWorld` awaits it before the next project loads its code.

**Bind.** `captureControl` takes keys only from the window listener, which sees every key while capturing (capture
phase) and keeps them from the snapshot; the snapshot's keyboard presses are ignored (they were pressed before capture
began), and key repeats don't bind. Gamepads and other snapshot devices bind as before.

## Alternatives considered

- **A queue of every reload** — runs as many reloads as asks, each reading the same newest files; folding does the
  same work once.
- **Drop the snapshot press made in the first frame** — timing-dependent; the window is the authoritative key source.

## Consequences

**Positive**
- The newest scripts are always the ones registered; a burst of saves compiles at most twice.
- A project switch never registers the previous project's code over the new one's.
- Bind started from the keyboard waits for a real press.

**Negative / costs**
- A Stop that switches projects can wait for a compile already running.
- A reload's promise can resolve later than before (after the follow-up it was folded into).

## Deprecates

The edit-reload set (`editReloads`) Play waited on, and the recursive reload from `reloadIntoGame`.

## As built

- `src/editor/playSession.ts`: `reloadScripts` → `drainReloads` → `reloadOnce`; `mergeReloads`; `reloadEpoch` for
  discards; `stop` wraps `stopGame`. `src/editor/session.ts` awaits the Stop in `endWorld`.
- `src/editor/controlCapture.ts`: keyboard snapshot presses ignored, `e.repeat` ignored.
- Tests: `playSession.test.ts` ("script reloads in edit"), `controlCapture.test.ts` ("capturing a press").
