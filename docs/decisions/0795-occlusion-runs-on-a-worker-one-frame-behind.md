# 0795. Occlusion runs on a worker, one frame behind

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-18
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0543 §2: the core no longer always runs on the main thread; answers 0545's open question on
  the worker's memory)
- **Related:** 0543, 0545, 0740, 0793

## Context

A Chrome trace of the Night City bench at Ultra showed the main thread busy the whole frame (about 33 ms), with the GPU
at about 27 ms: the frame is main-thread bound. The visibility stage takes about 8 ms of it. The largest single piece is
the occlusion core's raster and box tests (`core.occlude`, the wasm module): about 2.5 ms a frame for the main view.
The rest (membership, selection, gathering occluders and occludees) reads the World and stays where the World is.

Unreal's software occlusion runs its raster on a task thread and applies that task's result in the next frame; its
hardware occlusion queries and HZB tests read the previous frame as well. Our GPU instance test (0740) already reads last
frame's depth. A browser main thread can't block on a worker, and shared memory needs cross-origin isolation (COOP/COEP)
that exports don't send, so a same-frame answer from a worker isn't possible without spinning on shared memory.

## Decision

- **A worker does the core's work for a World that steps every frame it's drawn** (a playing World). `occlusion/remote.ts`
  holds both halves: `serveOcclusion` (the worker loads its own core and runs requests in order) and `OcclusionRemote`
  (the main thread's side). `occlusion.worker.ts` is the module Worker.
- **Per view, one request in flight.** A run gathers occluders and occludees as before and sends them when the view has
  no request in flight; then it marks hidden what the view's latest answer proved hidden, where that group is still drawn.
  Gathering first means it reads selection's `hidden` before the answer marks it, so what was hidden is tested again.
- **Transferred, not shared.** Each request's arrays are pooled and transferred to the worker and back; nothing is
  copied across threads and no cross-origin isolation is needed.
- **When an answer doesn't apply:** it is older than 3 gathers, the membership changed since it was sent (group indices
  moved), or the camera cut (the eye moved more than 4 units or turned more than 25 degrees, as Unreal drops its last
  frame's occlusion on a camera cut). The view then draws what selection kept.
- **Where it stays on the main thread:** a World that isn't stepped (the editor in edit mode draws on demand, so a late
  answer could be left showing), while the scene view's debug capture is on (it shows the buffer), and where there is no
  Worker (Node, the dedicated server) or the worker's core can't load.

## Consequences

- The Night City bench at Ultra: frame 32.4 -> 30.1 ms (A/B, four rounds each), GPU unchanged; the same groups are
  occluded (about 1037 of about 6200).
- A group coming out from behind an occluder can draw one frame late (as in Unreal); a moving occludee is tested where it
  was last frame.
- Steady frames on the worker path allocate the two message objects a frame `postMessage` needs; the zero-allocation
  rule (W2-A) still holds on the main-thread path, which Node tests run.
- The worker instantiates its own copy of the visibility module (its memory apart from the main thread's, which shadow
  caster culling keeps using).

## Alternatives considered

- **Same-frame answers over shared memory:** needs COOP/COEP on every host the game is served from; left for when
  exports send them.
- **Moving selection and membership to the worker too:** they read the World's components each frame; mirroring them
  would cost about what it saves. Not now.
