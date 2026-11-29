# 0491. One seeded random generator

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0057, 0094, 0250, 0360

## Context

mulberry32 was written out six times: the audio generators (`audio/generators/random.ts`), particles
(`render/particles/random.ts` `seededRandom`), the playlist host's per-World streams (`playlists/host.ts`, split into a
step and a value so the state can be saved), and three harnesses (`faderGateHarness.ts`, `selectionBenchRig.ts`,
`webAudioReference.ts`). The last one used signed state to mirror the native core's `ir.rs`. Goldens depend on all of
them drawing the same numbers.

The Noise and HSV particle nodes' math (`hash`, `valueNoise`, `hsv`) was also copied between the graph evaluator
(`scene/particleNodes.ts`) and the kernel executors (`render/particles/gpu/kernelMath.ts`), which must draw identical
numbers.

## Decision

We will keep one generator in `src/engine/core/random.ts`:

```ts
type Draw = () => number;
mulberry32(seed): Draw            // seed truncated to a u32; draws in [0, 1)
mulberry32Step(state): number     // the u32 state after one draw (callers that keep the state)
mulberry32Value(state): number    // the draw for a stepped state: an exact u32 / 2^32
```

Every copy above imports it. `particles/random.ts` keeps only `randomForSeed` (its 0-means-`Math.random` rule) and
`generators/random.ts` keeps `MAX_SEED` and `seedFrom`.

The Noise and HSV nodes' TypeScript moves to `src/engine/scene/particleMath.ts` (`valueNoise`, `hsv`). Both
`particleNodes.ts` and `kernelOps.ts` import it; `kernelMath.ts` keeps their KSL.

## Consequences

**Positive**
- One definition; the draws are bit-identical to every old copy. A script compared 200,000 draws for 13 seeds
  (negative, fractional, 2^32, NaN, Infinity) across the unsigned, `seed >>> 0` and signed forms: no difference.
  `core/random.test.ts` pins reference numbers.
- `webAudioReference.ts` still matches `ir.rs`: the core's `u / 2^32` is exactly `mulberry32Value`, so
  `draw() * 2 - 1` is the same double.

**Negative / costs**
- None in behaviour. The test files that write their own mulberry32 ("so the test adds no dependency") are left alone.

## Deprecates

Removed: `seededRandom` (and its dead re-exports from `thumbnailMath.ts` and `ThumbnailRenderer.ts`), the host's
exported `mulberry32`, the harnesses' `rng`, and `kernelMath.ts`'s TypeScript `valueNoise`/`hsv`.

## As built

- `src/engine/core/random.ts` (+ `random.test.ts`), `src/engine/scene/particleMath.ts`.
- Callers: audio generators (`bake`, `blipPresets`, `resolve`, `generatorRender`), `playlists/host.ts`,
  `generatorVoice.ts`, Studio `previewRender.ts` and dialogue `testBench.ts`, `effectPlayer` via `randomForSeed`, the
  three harnesses, `particleNodes.ts`, `kernelOps.ts`.
