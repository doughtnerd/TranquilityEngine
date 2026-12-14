# 0739. Shadow casters are culled in WebAssembly, and a cascade that draws the same isn't filled again

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0075, 0542, 0543, 0545 (stage 3), 0710, 0733, 0738

## Context

0545's stage 3 moves culling and extraction off the main thread, to a worker or to WebAssembly. After 0738 the tech demo's harbour view spent 0.09 ms choosing levels, 0.07 ms in the occlusion core (already WebAssembly) and 0.9 ms on shadow casters: four cascades each tested every caster's box in JavaScript, then built every batch's list again.

## Decision

- **Every shadow caster's world box is kept in flat arrays** (`visibility/casterCulling.ts`), written when the caster moves.
- **One call a cascade tests them all**, in the visibility module (`native/visibility/crates/vis-cull`, simd128). Until the module has loaded, and where there's no WebAssembly SIMD, the same rule runs in TypeScript.
- **The answer carries a version for each batch.** A cascade fills a batch's instances again only when that version, or one of the batch's casters, changed.
- **Level selection stays in TypeScript.** At 0.09 ms there's nothing to gain, and a second copy of its hysteresis and fade rules would have to be kept in step.

## Alternatives considered

- **A worker.** Its answer arrives a frame late, or the main thread waits for it. The whole test takes 0.03 ms, less than sending the message.
- **Level selection in WebAssembly too.** Written, then dropped for the reason above.

## Consequences

**Positive**
- Handing the cascades their casters: 0.9 → 0.4 ms in the harbour view. Paired frame times: 32.4 → 31.6 ms (harbour) and 32.4 → 30.6 ms (town), about the size of the noise.
- The test's cost now hardly grows with the number of casters.

**Negative / costs**
- The rule exists twice. One test runs every check on both and compares them on 2,000 boxes.
- The module grew from 41.8 to 47.8 KB (gate: 49 KB).

## Deprecates

Nothing.

## Open questions

- Should occlusion choose its occluders from the same arrays?

## References

- Build log, "Shadow casters culled in WebAssembly" (2026-12-14).
