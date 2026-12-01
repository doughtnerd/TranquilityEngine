# 0655. Open pose ranges run to the clip's end, graph ints stay in one word, and caster edges are worked out once

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0370, 0372, 0413, 0415, 0614

## Context

A second review of the animation compile layer and the 2D lights (wave 34) found:

- A pose database range with only `from` (`{ "from": 2 }`) was read with `to = from`, a zero-length range, silently.
- A raw-word plugin node (no descriptor) pushed a binding whose graph parameter didn't resolve as `NONE`. The core skips it, but the named form leaves it out, so the two forms packed different blocks for the same graph.
- An `int` node parameter whose schema gives no `max` (or no `min`) was clamped against ±∞ and then written with `>>> 0`, so `2^32 + 2` became `2`.
- The 2D light pass merged a composite caster's outline (dropping edges inside another member's loop) once per shadowed light per frame, a copy of `unionSegments` that the CPU sample (`Light2D.sampleAt`) already used. The merge is light-independent and costs O(edges × loops × vertices).

## Decision

- **Pose ranges.** An absent `to` runs to the clip's end. It is read as `TRACK_LIMITS.duration` (the longest clip, which the bake clamps to the clip's length, as it already does for any `to` past the end). It is left out again when the file is written. An absent `from` is still 0.
- **Raw plugin bindings.** A binding whose parameter doesn't resolve (reported as an error) is left out. The binding count covers only the kept ones, as in the named form.
- **Int words.** `Packer.int` and `intList` entries (`graphCompiler/packer.ts`) clamp to the schema's range. A bound the schema leaves out is one word's i32 range (`-2^31..2^31-1`, matching `isGraphInt`), with the usual clamp warning.
- **Caster edges.** `casterEdges(loops, chains, owner | null)` in `render/lights2D/shadowGeometry.ts` gives a caster's casting edges as segments: `loops` (a composite's merged outline through `unionSegments`, else every loop edge) and `chains`. The Babylon pass computes them once per caster per frame in `castersNow` and only checks which way each edge faces per light. The CPU sample uses the same function.

## Consequences

**Positive**
- Open ranges mean what the format's doc implies, and they round-trip.
- Named and raw plugin nodes pack identical blocks. No int parameter wraps.
- Shadow building with many composite members no longer repeats the merge for each light. The GPU pass and the CPU sample share one edge rule (degenerate edges are now skipped on the GPU too, which draws nothing different).

**Negative / costs**
- A file that relied on `{ from }` meaning zero length (unlikely: the bake samples nothing for it) now covers the rest of the clip.

## Deprecates

The per-light composite merge in `render/babylon/lights2D.ts` and its unused `casterCache`.

## Open questions

None.

## References

Wave 34 agent D review. Tests: `poseDatabase.test.ts`, `graphNodes/plugin.test.ts`, `engine/tests/lights2D.test.ts`.
