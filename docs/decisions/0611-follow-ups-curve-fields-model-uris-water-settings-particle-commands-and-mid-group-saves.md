# 0611. Curve fields keep their shapes, Code panel URIs are escaped, water and particles follow their documented rules, and a mid-group save stays dirty

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0057, 0072, 0125, 0231, 0251, 0308, 0396, 0604

## Context

Wave 24 agents left eight follow-ups: the audio reverb send curve card stripped key shapes (the bug 0604 fixed for the line width curve, with a private copy of the rule); `codeFileUri` wrote file names unescaped, so `#`, `?` or `%` named another Monaco model; one failed `packageTypes` read stopped package types ever being fetched again; water drew a non-number `normalDetail` as NaN, a non-number `opacity` as invisible, and a negative wave `speed` as the deep-water speed; ParticleSystem commands piled up without limit while nothing ran them; `emit(count)` and the particle budget did something other than their docs said; saving during an open edit group and then cancelling it showed the scene clean while the file held the cancelled edits; and the orbit camera could not zoom out from distance 0.

## Decision

- **One rule for stored curve fields.** `storedCurve(stored, fallback): Curve` (`src/editor/widgets/curves/storedCurve.ts`, exported from the plugin SDK `myco/editor`) reads a curve field as the engine does (`parseCurve`: shapes and Bézier handles kept, malformed keys dropped, sorted) and gives the card's default when it holds no keys. The line card and the audio source card both use it and write the graph's keys back whole. `widthCurveKeys` (lines) and `sendCurveOf` (audio) are deleted.
- **Code panel model URIs are percent-encoded per path segment** in the form Monaco's `Uri.toString()` writes (everything but `A-Z a-z 0-9 - . _ ~`), so `codeFileUri` strings compare equal to model URIs and `codeFilePath` reads the path back.
- **`refreshPackageTypes` forgets its cache key when the read fails**, so the next call tries again.
- **Water settings that aren't finite numbers draw as a new surface's value**, the rule `babylonWaterSize` already had for `size`: `normalDetail` 0.5, `opacity` 1, `foamAmount` 0.5, `roughness` 0.08, `reflectivity` 0.5, then clamped as before. **A negative wave speed is allowed and runs the wave backward** at that speed; only 0 means the deep-water speed.
- **ParticleSystem commands are bounded:** the component keeps at most 256 (the oldest dropped), the Babylon adapter drops them when the system has no player (effect missing or broken) and in editor preview (which ignores script commands). While the effect is still building they wait, within the bound.
- **`emit(count)` emits `count` from every emitter** (sub-emitters aside), as documented; it used to give each of n emitters ceil(count / n). **`emissionScale` and the particle tier scale emission rates and bursts only**: each emitter's particle limit stays as authored (0251 fixed kernel capacity). The docs on `ParticleSystem.emissionScale`, `PARTICLE_SCALE` and the tier's `particles` field now say so.
- **`CommandStack.markSaved` during an open group that has changed the document records no saved state** (saved -1), so the scene stays dirty until the next save whether the group is then cancelled or ended.
- **The orbit camera's wheel zoom scales from at least 1 cm**, so a camera at distance 0 (allowed by `minDistance` 0) zooms back out.

## Alternatives considered

- **Copy the 0604 rule into the audio plugin** — two copies of the same read drift; one SDK helper serves every plugin card with a curve field.
- **Clamp a negative wave speed to its magnitude** (as `size` takes `Math.abs`) — keeps the sign silently ignored; a negative speed is a meaningful request.
- **Spread `emit(count)` exactly over the emitters** (a total of `count`) — the result would depend on how many emitters an effect has; per-emitter matches the documented contract and is what a script author reads.
- **Scale kernel capacity with the tier** — rebuilds kernels when the tier changes and reverses 0251; the docs were wrong, not the code.
- **Remember the saved document's snapshot to clear dirtiness exactly after a mid-group save** — more state for a rare case; staying dirty until the next save is safe.

## Consequences

**Positive**
- Shaped reverb send curves survive an edit in the card; scripts named with `#`, `?` or `%` open the right model; package types recover after a transient failure; bad water data draws visibly and sanely; a script calling `emit` every frame on a missing effect can't grow memory or burst when the effect returns; docs and behaviour agree.

**Negative / costs**
- Behaviour changes on purpose: `emit(count)` with several emitters now emits more particles (count per emitter); a water `roughness`/`reflectivity`/`foamAmount` that isn't a number now draws as the default rather than 0; a negative wave speed now runs backward; a save during an open group leaves the scene dirty after the group ends even when the file matches.

## Deprecates

`widthCurveKeys` (`src/plugins/lines/editor/widthCurve.ts`) and `sendCurveOf` (`audioInspectorModel.ts`) are removed.

## As built

`src/editor/widgets/curves/storedCurve.ts` (+ test), `src/editor/sdk/index.ts`, `src/plugins/{lines,audio}/editor/*Sections.tsx`; `src/editor/code/codeBuffers.ts`; `src/editor/scriptCheck.ts` (`scriptCheckPackages.test.ts`); `src/engine/render/babylon/water.ts`, `src/engine/render/water/gerstner.ts`; `src/engine/render/components.ts`, `src/engine/render/babylon/particles.ts`, `src/engine/render/particles/gpu/kernelEffect.ts`, `src/engine/core/graphics.ts`; `src/editor/document/CommandStack.ts`; `src/editor/OrbitCamera.ts`. Each fix has a test that fails without it.
