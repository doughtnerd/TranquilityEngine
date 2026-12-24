# 0829. `Graphics.renderCore` is an experimental developer switch for the render core's proof stage

- **Status:** Accepted (owner, 2026-12-23)
- **Date:** 2026-12-23
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends ruling R23 of ADR 0827's technical design: "no new public field before stage (c)")
- **Related:** 0010, 0782, 0827, 0828

## Glossary

- **Render core:** the Rust renderer of ADR 0827 (`native/render/`), which replaces Babylon.js in stages.
- **Proof stage:** ADR 0827's first commitment: three checks, after which the owner decides whether the rest goes ahead.
- **Paired run:** the bench's method. One page draws the same camera path with a setting on and off, alternating, so
  the two sides share the machine's state. It shows differences of a fraction of a millisecond that two separate page
  loads hide.

## Context

The proof stage adds three pieces of work, each off by default: the core builds the instance lists Babylon draws from,
the core feeds the virtual shadow maps' caster table, and the core draws the main light's shadow cascades. Its pass
rules are small numbers (1.0 ms of renderer CPU; 0.1 ms a seam), so they must be measured by paired runs.

The bench pairs sides by flipping a public `Graphics` setting between runs, from a script in the Night City sample.
Samples import only `"myco"` (ADR 0031) and tests use the public API (`CLAUDE.md`). `Graphics` already has switches of
this kind: `clusters`, `virtualShadows`, `manyLights`, `globalIllumination` and `tracedReflections` are "debugging and
benchmarking switches", not saved (ADR 0782 §10 and after).

The technical design's ruling R23 said no new public field before stage (c). The proof's build plan found the proof
cannot be measured by its own method without one.

## Decision

We will add one static member to `Graphics`:

```ts
/** @experimental ADR 0829. */
static readonly renderCore: {
  /** The core builds the per-pass instance lists the renderer draws from. */
  extraction: boolean;
  /** The core's caster lists feed the virtual shadow maps' caster table. */
  casterFeed: boolean;
  /** The core draws the main light's shadow cascades, for the caster kinds it supports. */
  cascades: boolean;
};
```

1. **All three default to `false`.** With all three false the engine behaves exactly as before and does not load the
   render core's module.
2. **Live:** the renderer reads the fields each frame, so a paired run can flip them. `cascades` is also read when a
   World's renderer is created, because it decides who makes the GPU device; turning it on later has no effect until
   the next World.
3. **Not saved,** not in `project.json`, not in a quality tier, not shown in the editor.
4. **Experimental:** it may change or go without a deprecation period. It is removed in stage (e), when the core is the
   only renderer, or earlier if the proof's answer is no.
5. **It names no library.** ADR 0010 holds: no Babylon, wgpu or Rust type appears in it.
6. Its state lives in `src/engine/render/core/flags.ts`; `Graphics` exposes it. A field with no code behind it yet is
   inert.

## Alternatives considered

- **A URL parameter read by the engine.** Not chosen: the engine reads no URL parameters today, a parameter is fixed
  for a page load so it cannot pair sides, and it would be a second, hidden public surface.
- **One page load a side.** Not chosen: it needs no API, but separate loads hid a 5 ms gain in this project before
  (the balanced-run rule), and the proof's pass rules are a fifth of that.
- **Reading an internal by name from the bench.** Not allowed: specs and samples use the public API only.
- **Three separate boolean members on `Graphics`.** Not chosen: one object is removed in one edit and reads as one
  experimental thing.

## Consequences

**Positive**
- The proof's three checks are measured by the method the project trusts.
- One place turns the core's work on, for the bench, for a bug report and for a developer trying it.

**Negative / costs**
- A public member that will be removed. Mitigated by the `@experimental` tag and by its default.
- A game could ship with a field on. The fields do nothing a tier setting does, and the default is off.

## Deprecates

Nothing. It amends ruling R23 of `docs/design/0827-render-core/rulings.md` for this one member.

## Open questions

- Whether stage (b) keeps the member for its own default flips or replaces it with tier settings. Decided when the
  owner gives the go-ahead after the proof.

## References

- The proof stage's build plan: `docs/plans/2026-12-render-core-proof.md` (owner item O2, seam S4a).
- The plan's independent review, finding 9: `docs/plans/2026-12-render-core-proof-review.md`.
- The bench's pairing: `samples/nightcity/scripts/bench/FeatureStation.ts`.
