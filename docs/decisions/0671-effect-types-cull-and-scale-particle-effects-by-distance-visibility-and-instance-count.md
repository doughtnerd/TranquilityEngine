# 0671. Effect types cull and scale particle effects by distance, visibility and instance count, per particle quality

- **Status:** Accepted
- **Date:** 2026-12-02
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0050, 0057, 0060, 0153, 0663, 0670

## Context

The only particle scalability today is the quality tier's `PARTICLE_SCALE` (ADR 0057: low 0.25, medium 0.5,
high 1), a global multiplier on emission. Nothing stops an effect from simulating and drawing when it is far
away, off-screen, or the twentieth copy of itself: every enabled ParticleSystem steps and draws every frame
(`BabylonParticles.sync`), and the water's pooled bursts (ADR 0663) cap only at 32 alive. In the King of Pirates
sample a match can hold several fog clouds, a dozen ships' bow spray and dozens of impact bursts at once.

Unreal's Niagara groups these rules in **Effect Types**: a shared asset each system points at, holding
scalability settings per quality level (max distance, visibility culling, max instances, spawn count scale,
the reaction when culled) and a significance handler that ranks instances (by distance by default) so the least
significant are culled first when over a cap. Unity's VFX Graph has bounds-based culling per Visual Effect and
little global control. The owner chose Niagara's design.

## Decision

We will add **effect types**: shared assets that say how particle effects of a kind are culled and scaled, applied
by one renderer-neutral module every frame.

**The asset.** `*.effecttype.json`, format `myco.effecttype@1`:

```json
{
  "format": "myco.effecttype@1",
  "significance": "distance",
  "levels": {
    "low":    { "maxDistance": 60,  "maxInstances": 4,  "spawnScale": 1, "cullOffscreenAfter": 1, "cullReaction": "pause" },
    "medium": { "maxDistance": 100, "maxInstances": 8,  "spawnScale": 1, "cullOffscreenAfter": 2, "cullReaction": "pause" },
    "high":   { "maxDistance": 0,   "maxInstances": 0,  "spawnScale": 1, "cullOffscreenAfter": 0, "cullReaction": "pause" }
  }
}
```

- `levels` is keyed by the tier's particle quality (`Graphics.tier.particles`, ADR 0050); a missing level uses the
  next higher one present. In a level: `maxDistance` (metres from the active camera, 0: none), `maxInstances`
  (0: none), `spawnScale` (multiplies emission on top of `PARTICLE_SCALE` and `emissionScale`),
  `cullOffscreenAfter` (seconds outside every view before culling, 0: never; needs the effect's bounds from
  ADR 0670, so effects without known bounds are never culled this way), `cullReaction`.
- `cullReaction`: `pause` (the default: stop simulating and drawing, resume where it was when back in range; Niagara's
  Deactivate Resume / pause), `stop` (stop emitting, let live particles finish, restart when back; Deactivate), or
  `kill` (clear at once, restart when back; Deactivate Immediate). A one-shot effect culled with `stop` or `kill`
  stays finished.
- `significance`: `distance` (closer ranks higher) is the only handler now; the field exists so others (age,
  script-set) can come later without a format change.
- Built-in types ship with the engine: `builtin:effecttype/default` (no culling: what every effect does today),
  `builtin:effecttype/ambient` (large looping environment effects: distance and off-screen culling, pause),
  `builtin:effecttype/burst` (short one-shots: distance culling at spawn, an instance cap, kill).

**Effects name their type.** The effect format gains an optional top-level `settings: { effectType: "<asset>" }`
(absent: the default type), edited in the Particle Graph's effect settings with the SDK asset picker
(`AssetPicker`, kind `effecttype`). A ParticleSystem component can override it per instance
(`effectType` field, empty: the effect's).

**One decision module.** `engine/render/particles/scalability.ts` (pure, renderer-neutral, no Babylon) takes the
frame's candidates (effect id, type, distance to the active camera, whether its bounds are in any view and for how
long they haven't been, playing state) and returns each one's verdict: `run` with a spawn scale, or `culled` with the
reaction. Over `maxInstances` it culls the least significant of the type, with hysteresis (an instance must rank
inside the cap for 0.5 s before it returns) so two equal ships don't flicker. It is unit-tested through this
interface alone.

**Who applies it.** `BabylonParticles.sync` asks the module once a frame before stepping, and pauses, stops or kills
players accordingly; the water bursts (`waterBursts.ts`) ask it when a burst would start (distance and the type's
instance cap, culled at spawn) and use the built-in burst type unless the surface's effect names another. Editor
preview (`particlePreview`) bypasses culling for selected systems so authors see what they edit.

**Seeing it.** `RenderDiagnostics.features.particles` gains `culled: { distance, offscreen, instances }` and the play
mode Stats show culled counts beside systems and particles.

## Alternatives considered

- **Per-effect settings only (Unity)** — each effect carries its own culling numbers; no sharing, and retuning
  "all ambient effects on low" means editing every effect. Effect types are one place per kind.
- **One global particle budget with automatic scaling (Niagara's budget scaling)** — needs reliable GPU timing,
  which browsers don't give everywhere (WebGPU timestamp queries are optional, WebGL2 has none). Open question.
- **Types in `project.json` instead of assets** — fewer files, but assets get the asset picker, renames and
  references for free (ADR 0620's rewrite).

## Consequences

**Positive**
- Distant, hidden and redundant effects cost nothing, tuned per quality tier in one place.
- Existing projects keep today's behaviour (the default type does nothing).
- The water bursts gain distance culling without their own settings.

**Negative / costs**
- A new asset kind (format, editor form, picker kind, rename rewrite, export).
- `pause` can resume an ambient effect looking frozen for a moment; authors pick `stop` where that shows.

## Deprecates

Nothing. `PARTICLE_SCALE` stays and multiplies with `spawnScale`.

## Open questions

- Budget scaling from measured GPU time where timestamp queries exist.
- More significance handlers (age, script-set importance) and update frequency (simulating far effects at a lower
  rate).

## References

- Unreal: Niagara Effect Types, Scalability and Significance (UNiagaraEffectType, cull reactions).
- `src/engine/render/babylon/particles.ts`, `src/engine/render/babylon/waterBursts.ts`,
  `src/engine/core/graphics.ts` (`PARTICLE_SCALE`).
