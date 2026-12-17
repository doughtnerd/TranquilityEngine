# 0789. `Graphics.virtualShadows` and `Graphics.manyLights` are public bench and debugging switches

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-17
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0782, 0783, 0784, 0788

## Context

ADR 0782 §10 and 0783 §11 ask the night-city bench for stations that draw the same views with virtual shadow maps on
and off, and with sampled lights on and off. The tier fields `virtualShadows` and `manyLights` choose them, but a tier
change rebuilds pipelines and is saved with the project, so an A/B pair can't flip it between frames. ADR 0788 made
`Graphics.clusters` public for the same reason. The no-GPU program's W3-B built the stations and needed the same
switches for these two features.

## Decision

We will add two public switches to `Graphics`, shaped like `Graphics.clusters`:

- **`Graphics.virtualShadows: boolean`** (default `true`): `false` draws shadows through cascades and shadow maps
  everywhere, whatever the tier says.
- **`Graphics.manyLights: boolean`** (default `true`): `false` draws every light through the clustered forward loop.
- Neither is saved. While one is off, `Graphics.tier` reports the matching field as off (`virtualShadows: false`,
  `manyLights: "off"`), so every reader of the tier agrees; turning it back on restores the tier's own value.
- The bench's `FeatureStation` (`station=shadows`, `station=lights`) and `BenchPath`'s `shadows=` and `lights=` flags
  use them.
- **`Graphics.globalIllumination: boolean`** and **`Graphics.tracedReflections: boolean`** (default `true`, added for
  ADR 0784's GI station while this record was still proposed): `false` forces the tier's `globalIllumination` or
  `tracedReflections` to `"off"`; turning GI off also forces traced reflections off. Unsaved, reflected in
  `Graphics.tier`, and a change bumps the graphics version like the others. The bench's `station=gi` and the
  `--gi`/`--reflections` flags use them.

## Alternatives considered

- **Flip the tier field.** It rebuilds pipelines, is saved, and changes what the project ships with.
- **Internal members (`_virtualShadows`).** The bench runs a game build; ADR 0788 rejected relying on internals there.

## Consequences

**Positive**
- The feature stations' on/off pairs run without rebuilding or touching saved settings.

**Negative / costs**
- Two more public members; like `clusters`, a game could ship with one off by mistake.

## Deprecates

Nothing.

## Open questions

- Whether one switch object (`Graphics.features`) should hold these and `clusters` if more arrive.

## References

- `src/engine/render/Graphics.ts`; `samples/nightcity/scripts/bench/FeatureStation.ts`; `tools/nightcity-bench/compare.mjs`
- ADR 0788
