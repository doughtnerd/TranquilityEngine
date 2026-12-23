# 0825. `Graphics.frameStats.passMs` lists each pass's GPU time

- **Status:** Proposed
- **Date:** 2026-12-23
- **Deciders:** Chris Carlson
- **Supersedes:** — (adds what ADR 0788 left out)
- **Related:** 0780, 0788, 0821 (gap 33), 0824

## Context

`Graphics.frameStats.gpuMs` is one sum of every pass. ADR 0821's gaps 28 to 32 were found with a script outside the engine
that added a timestamp query to every pass. ADR 0788 left per-pass time off `FrameStats` because no gate needed it and the
shape (which passes, how named) wasn't settled. Unreal's `stat gpu` and `ProfileGPU` list each pass's time, and the
renderer is to be replaced by an engine-owned core (wgpu), so the shape must not depend on Babylon.

## Decision

- **`FrameStats.passMs: Readonly<Record<string, number>> | null`**: a pass's name to its GPU time in ms, for the latest
  frame measured (a few frames late, as `gpuMs`). Render and compute passes alike; passes of one name are summed, so a
  kernel run for several views is one entry. Null wherever `gpuMs` is NaN (WebGL2, no `timestamp-query`, no frame back yet).
- **Names**: the frame graph task's own name, then the pass's label when it has one, as `task / label` (`colour`,
  `gi / gi.trace`, `culling`). A pass outside a task is its label; with neither, `unnamed`. Past 256 names the rest add to `other`.
  A label that changes every frame is not a name: Babylon's own render passes (`[frame|count] - target - RenderPass`) are
  named by their task alone, and its pass to the canvas is `main render pass`.
- **Cost rule**: nothing is timed unless someone reads. Reading `passMs` counts as reading `gpuMs` (same linger). The
  record is reused and a name keeps its key (0 when its pass didn't run); steady state allocates nothing.
- **Split**: naming and summing are renderer-neutral (`render/passTimes.ts`); only the timestamp queries and the task
  names (Babylon's debug groups) are in `render/babylon/gpuPassTimer.ts`. A wgpu core fills the same record.
- The editor's Stats view lists the ten largest passes and the rest as one line.

## Alternatives considered

- **A fixed field per system** (`shadowMs`, `giMs`…) — every new pass is an API change; Unreal's list is open.
- **An array of `{name, ms}`** — allocates or needs a fixed length; a record keeps names stable for readers.
- **Always timing** — a read-back per frame for nobody; `gpuMs` already refused this.
- **Babylon's own per-pass timing** — covers only its render passes; compute is two thirds of an Ultra frame.

## Consequences

**Positive**
- Where the GPU's time goes is readable in the editor and the benchmark (`benchReport` reads `passMs`) without a script.

**Negative / costs**
- Public API grows by one field. Names derive from labels, so renaming a label renames the entry.
- While timed, each pass costs two timestamps (as `gpuMs` already did).

## Deprecates

Nothing.

## Open questions

- Hierarchical rollups (`stat gpu` groups passes by system) are left to the reader; names carry the task for it.

## References

- ADR 0821 gap 33; ADR 0788; Unreal `stat gpu`, `ProfileGPU`.
