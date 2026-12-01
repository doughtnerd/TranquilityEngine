# 0661. Connections report what they have buffered, and six open gaps from recent waves close

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0033, 0027, 0302, 0651, 0652, 0654, 0656, 0658, 0659

## Context

Wave 35 agent E took the gaps that recent records left open:

- **0658:** a debug link sends a reliable topic's samples at up to about 15.7 MB/s (8 messages of 64 KiB per due frame
  at 30 Hz), whatever the socket has buffered. On a slower link a take upload piles up in the build's send buffer until
  the transport closes the connection as too slow (8 MiB). `TransportConnection` had no way to ask what was buffered.
- **0659:** a shader property rename doesn't reach animation clips animating `material.<name>` on a MeshRenderer, and
  doesn't list them.
- **0656:** the control mapper's per-action Reset is enabled with nothing to reset.
- **0654:** a zoomed Profiler view stretches lines reduced over the whole capture: far in, a line is one bucket wide.
- **0651:** a Code panel JSON or text buffer with no unsaved edits takes an outside change only at the next script
  reload (`scriptsVersion`).
- **0652:** a project file edit of a closed scene sets its saved history aside on the next open (no state's hash
  matches the rewritten file).

## Decision

1. **`TransportConnection.bufferedBytes: number`** (required): bytes sent on the connection that the network hasn't
   taken yet. WebSocket: the socket's `bufferedAmount` plus frames sent while connecting. WebRTC: `myco-r`'s
   `bufferedAmount`, the outbox waiting for it to drain below its `bufferedAmountLowThreshold`, and messages sent while
   connecting; dropped-not-queued datagrams never count. Loopback: always 0. A closed connection: 0. **The rule:** a
   sender of large or many reliable messages holds the next one back while `bufferedBytes` is over its high-water mark,
   instead of relying on the transport's too-slow close. Netcode can use the same query later.
2. **The debug link waits on it.** `DebugLinkSession.frameEnd` doesn't sample a reliable subscription while the
   connection holds more than `LINK_SEND_HIGH_WATER_BYTES` (1 MiB, 16 chunks). The subscription stays due and goes on at
   the first frame end the buffer has drained by. A burst stops part-way once the buffer passes the mark.
   `RELIABLE_SAMPLES_PER_FRAME` stays as the ceiling. Unreliable topics aren't held: transports drop stale datagrams.
3. **Clip tracks are listed, not rewritten.** `followGraphRename` lists the `.anim.json` and `.timeline.json` files
   with a track on `engine.MeshRenderer` whose field is `material.<old>` or `materials[N].<old>` ("N animations may
   still animate property …: animations aren't renamed"; the detail lists them; Open opens the first when no script
   line is listed). A track names a node path relative to whichever Animator or director plays it, and the renderer's
   material can differ per instance, so a clip can't be tied to the renamed graph's materials safely. Keywords aren't
   animatable, so a keyword rename lists none.
4. **`PlayerInput.hasBindingChanges(action?): boolean`**: true when `resetBindings(action)` would drop something
   (overrides, added mappings, removals; without an action, any, including format 1 overrides not yet upgraded).
   Throws for an unknown action, as `resetBindings` does. The control mapper's row Reset is interactable only while it
   is true (`RowState.resettable`, the view's `reset: { id, interactable }`); a focused Reset that becomes disabled hands
   focus back to the cells.
5. **Profiler lines are drawn over the view.** `linePath` and `stepPath` take a `PathSpan` (`{ start, end }`;
   `wholeCapture(duration)`) instead of a duration and reduce the samples inside it. A line is joined on past the box
   edges to the last sample before and the first after; a step starts on the value in force at the span's start. The
   timeline's lines sit in an unzoomed layer (`TrackRow.lines`, `.pf-view`) and recompute when the view's ends change
   (`usePathSpan`; the whole capture while it's all shown). Voice blocks and marks still slide and stretch.
6. **Code buffers follow file changes directly.** `codeBuffers.ts` listens to `Assets.onChanged` and bumps
   `bufferRewrites` (once per task) when a Code panel text file changes, written by the editor or read again after
   another app wrote it. The models follow at once; unsaved text stays, with its "changed on disk" marker.
7. **A closed scene's history absorbs a project file edit.** After `editProjectFiles` writes a closed scene, its saved
   history takes the rewrite as one step labelled with the edit's label, from the state matching the file before, and
   marks it saved (`appendSceneRewrite` in `historyPersistence.ts`, in order with the project's other history work).
   The next open adopts it; Undo takes the edit back. When no history is saved or none of its states is the file
   before (it changed outside the editor first), nothing changes and the next open sets it aside as before.

## Alternatives considered

- **A drain callback on the connection** — the frame loop polls anyway (0033); a query fits it and needs no events.
- **Optional `bufferedBytes`** — every reader would treat undefined as 0; required keeps fakes honest.
- **Rewrite clip tracks whose node path resolves to a renderer drawn with the graph** — needs every Animator in every
  scene and prefab that plays the clip, and a clip shared by renderers on different graphs would break for some.
- **Read `docVersion` in the Code panel's model effect** — re-reads every code file on every document edit.
- **Rewrite every state of a closed scene's history** (as open asset documents do) — rewriting old patches can't be
  checked against old files; one appended step keeps them as they were.

## Consequences

**Positive**
- Large debug link uploads pace themselves to the link instead of closing it on slow networks.
- Renames list the animations that still name the old property; the mapper's Reset says when there is nothing to do;
  zoomed profiler lines show real detail; Code tabs show outside changes at once; edits made by renames, moves and
  Apply no longer cost a closed scene its undo history.

**Negative / costs**
- `TransportConnection` gains a required member: custom transports and test fakes implement it.
- `linePath`/`stepPath` take a span (the only callers are the Profiler's).
- Zooming or scrolling the Profiler recomputes each line over the visible samples (binary search to the window).
- The appended history step makes the edit's state current; an "ahead" branch (unsaved edits when the scene closed)
  stays in the tree but is no longer offered for restore on open.

## Deprecates

`linePath(line, duration, …)` and `stepPath(line, duration, …)`: now `(line, span, …)`.

## Open questions

- Asset histories of closed asset files still don't follow a project file edit (open documents rewrite theirs).
- Netcode (`net/session.ts`) doesn't use `bufferedBytes` yet; snapshot sizing could.

## As built

- `src/engine/net/Transport.ts`, `transport/{websocket,webrtc,loopback}.ts`, `src/engine/debugLink/session.ts`
  (`LINK_SEND_HIGH_WATER_BYTES`), `client.ts` (a failed attempt's stand-in connection). Tests: `session.test.ts`,
  `webrtc.test.ts`, `src/engine/tests/websocket.test.ts`.
- `src/plugins/materials/editor/graphRenames.ts` (`clipUses`). Test: `graphRenames.test.ts`.
- `src/engine/input/facade.ts`, `profiles.ts` (`hasActionBindings`), `src/plugins/ui/runtime/controlMapper/{rows,view}.ts`,
  `UIControlMapper.ts`, `builtin/ControlMapper.svelte`. Tests: `inputProfiles.test.ts`, `uiControlMapper.test.ts`.
- `src/studio/screens/profiler/timelineGeometry.ts`, `ProfilerTimeline.tsx`, `profiler.css`. Test: `profilerStore.test.ts`.
- `src/editor/code/codeBuffers.ts`. Test: `codeBuffers.test.ts`.
- `src/editor/historyPersistence.ts` (`appendSceneRewrite`), `projectFileEdits.ts`. Tests: `historyPersistence.test.ts`,
  `sceneTabEdits.test.ts`.
