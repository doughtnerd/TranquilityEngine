# 0830. Frame stats carry the time spent building draw lists

- **Status:** Accepted (owner, 2026-12-23); amended by 0831 (a second stat beside it, `coreSeamMs`)
- **Date:** 2026-12-23
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0780, 0821, 0825, 0827, 0829

## Glossary

- **Draw lists:** for each view and each shadow pass of a frame, which instances it draws and the buffers that hold
  them (matrices, previous matrices, fades, lightmap rectangles); and the virtual shadow maps' caster table.
- **Render core:** the Rust renderer of ADR 0827, which builds those lists in place of the TypeScript renderer when
  `Graphics.renderCore` (ADR 0829) says so.
- **Moved code:** the code the render core's proof stage moves from TypeScript into the core. Its first check passes
  only if that code is at least 1.8 times faster in the core.

## Context

`Graphics.frameStats` splits a frame's CPU time four ways (ADR 0821, gap 20): `syncMs`, `prepareMs`, `passesMs` and
`submitMs`. None of them isolates list building: the per-view lists are part of `prepareMs`, with frame planning,
visibility and probe captures; the caster table is part of `passesMs`, with the encoding of every draw.

The proof stage of ADR 0827 has to compare exactly that work on two paths, in paired runs in one page, with the
profiler off. Reading it from a CPU profile was the alternative: the profiler slows TypeScript and WebAssembly by
different amounts, so the ratio would not be trustworthy. Unreal shows the same quantity as its own line (`InitViews`
in `stat scenerendering`), because it is the part of a frame that grows with the number of objects, not with pixels.

## Decision

We will add one field to `FrameStats`:

```ts
/** Of that time, what went into building the frame's draw lists (ms). */
readonly drawListsMs: number;
```

1. **What it covers:** from the renderer asking its features for each view's drawables to the shadow casters' list
   being refilled (`ViewVisibility.apply`), plus the virtual shadow maps' caster table update. It does **not** cover
   the visibility stage's selection, LOD and occlusion, nor writing an object's own change when it moves (that is in
   `syncMs`).
2. **It is counted inside `prepareMs` and `passesMs`,** not beside them: the four parts still add up to `cpuMs`.
3. **Path-neutral:** the two timers sit at call sites both paths go through, so the number means the same whether
   TypeScript or the render core built the lists. That is what makes it usable for the proof's ratio.
4. **Cost:** four clock reads a frame, always on. 0 on a frame that built no lists (a World that runs no visibility
   stage lists every mesh as before, and reads 0 for the per-view part).
5. Like the rest of the frame stats it describes the game's frames only, and is written in place.

## Alternatives considered

- **Read it from a CPU profile.** No API change. Not chosen: the profiler's overhead differs between TypeScript and
  WebAssembly, and the proof's headline runs must stay unprofiled.
- **A field on `Graphics.renderCore`.** Not chosen: the time is real on the TypeScript path too, and stays useful
  after the experimental switch is removed.
- **Split it in two** (per-view lists; caster table). Not chosen now: one number answers the proof's question. The
  render core's own stage times stay internal diagnostics.
- **Name the parts in `syncParts`.** Not chosen: that text is rounded to whole milliseconds and only made for a slow
  sync.

## Consequences

**Positive**
- The proof's "moved code" rule is measured in paired runs, unprofiled, through the public API.
- A developer sees how much of a frame grows with object count, which the four-way split hides.

**Negative / costs**
- One more public field to keep. It outlives Babylon: the render core fills it from its own plan time.
- It overlaps `prepareMs` and `passesMs`; a reader who adds all five double-counts. The doc comment says so.

## Deprecates

Nothing.

## Open questions

- Whether the editor's Play stats line shows it. Not built here.

## References

- `src/engine/render/frameStats.ts`, `src/engine/render/babylon/viewVisibility.ts`,
  `src/engine/render/babylon/virtualShadowTask.ts`.
- The proof stage's bench contract: `docs/plans/2026-12-render-core-proof.md`, seam S5.
