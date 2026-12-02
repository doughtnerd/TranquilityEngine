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

## As built

- The format, built-ins, level fallback and resolver: `src/engine/scene/effectType.ts`. A missing level reads the next
  higher one present, and with none higher, no scaling (so a type writing only `low` leaves medium and high alone).
  A file that isn't an effect type reads as the default type, warned once. Built-in numbers (max distance m / max
  instances / off-screen s, low · medium · high): ambient 80/0/1 · 120/0/2 · 200/0/3, pause; burst 40/8/0 · 60/16/0 ·
  100/32/0, kill (high's 32 sits above the water's own 24-per-effect pool cap, so on high the bursts behave as before).
- The decision: `src/engine/render/particles/scalability.ts` (`ParticleScalability.update`, `admit` for spawn-time
  culling). Distance and off-screen culls return at once; only the instance cap holds a return for 0.5 s. Idle
  instances and ones culled for distance or off-screen take no place under the cap. Previewed (selected) systems
  always run and rank first. Timers run on unscaled time.
- Applied in `BabylonParticles.sync` (prepare every system, one decision, then step): `pause` hides the draws
  (`EffectPlayer.visible`) and skips the step, leaving the play state to scripts; `stop`/`kill` end emission (kill
  clears), keep ending it while culled (a script's `play()` meanwhile counts as wanting it back), and restart a looping
  effect that was playing when it returns. Distances are from the active camera, its world matrix brought up to date
  first (`EffectResources.cameraPosition`: a camera moved since the last render otherwise reads its old position).
- Off-screen culling waits for ADR 0670's bounds: `EffectPlayer.worldBounds()` is the seam and returns null for now,
  so no effect is culled off-screen yet. With bounds, the view test is Babylon's frustum test against every active
  camera, and distance is measured to the bounds' centre instead of the node.
- The effect type rides on the compiled program (`ParticleProgram.effectType`, from `ParticleGraph.settings`). Water
  bursts use the effect's own type, else `builtin:effecttype/burst`, and count culled bursts in
  `features.water.bursts.culled`.
- Editor: the `effecttype` asset kind (New Effect Type under Effects, `EffectTypeInspector` form, format in
  `particleFormat.ts`), the Blackboard's Effect type picker, the built-in types offered by every `effecttype` picker
  (`assetFieldKinds.ts`), and a Particles table in Play Stats (systems, particles, culled by reason). References are
  ordinary asset reference strings, so renames and exports need nothing of their own.

## Open questions

- Budget scaling from measured GPU time where timestamp queries exist.
- More significance handlers (age, script-set importance) and update frequency (simulating far effects at a lower
  rate).

## References

- Unreal: Niagara Effect Types, Scalability and Significance (UNiagaraEffectType, cull reactions).
- `src/engine/render/babylon/particles.ts`, `src/engine/render/babylon/waterBursts.ts`,
  `src/engine/core/graphics.ts` (`PARTICLE_SCALE`).

**As built, after ADR 0670 merged (coordinator):** `EffectPlayer.worldBounds` is the union of its drawing outputs' boxes
(fixed bounds, or the JavaScript executor's live box; null when any drawing output has none), and feeds the off-screen
test. Distance is measured to the system's node, not the box: world-space particles stay where they were born, so their
box would hold a system that moved away near (Niagara's distance significance also uses the system's location).
