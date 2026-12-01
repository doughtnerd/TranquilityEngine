# 0459. Water surfaces draw wakes in their own shader, from WaterWake components on moving nodes

- **Status:** Accepted (amended 2026-12-01 to the design built with 0663: the height field near the camera, the trail as the far LOD beyond it)
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0072, 0075, 0222, 0225, 0250, 0663

## Context

The pirates sample drew each ship's bow wave and stern wake as two `LineRenderer` ribbons textured with `textures/wake.png` (`samples/pirates/scripts/seaMarks.ts`). Each frame the ribbon points took `Water.sample` heights plus a 6 cm lift so the waves didn't swallow them. It read as a white decal laid on the sea. It didn't light like water or bend the surface's reflections, it clipped into crests at grazing angles, and its texture stretched as the wake grew.

The owner wants the wake to be part of the water: a sea surface disturbed by the boat, as water shaders do it (a base Gerstner sum, a wave field from the boat, normals from the combined field, Fresnel lighting). The water shader is engine code (ADR 0072, `render/babylon/water.ts`, a PBR material plugin with KSL maths, ADR 0250), so a sample can't add to it. Every boat game needs the same thing, so it belongs in the engine like the waves themselves.

The pirates water grids are 315–382 m across at 200 vertices per side: about 1.6–1.9 m between vertices. A wake's ripples are 0.5–2 m long, so vertex displacement alone can't draw them; they must be shaded per fragment.

The owner asked for two versions to compare: the per-pixel trail first proposed here, and one driven by a height field. After comparing them (2026-12-01) the owner kept both, each where it is better: the field near the camera, where its crossing, spreading waves read; the trail beyond it, where the field doesn't reach.

## Decision

**Component `WaterWake`** (`src/engine/render/water/WaterWake.ts`, exported from `myco`), added to any moving node (a boat; its +Z is the bow). Fields:
- `strength` (0–1, default 1): scales everything. A script sets 0, or `enabled = false`, to hide the wake at once (fog, sinking).
- `fullSpeed` (m/s, default 6): the node's speed at which the wake is full size; below 0.5 m/s there is none. The component's speed is measured from how its node moves (smoothed), so scripts don't feed it.
- `width` (m, default 3), `life` (s, default 2.6), `bow` and `stern` (m along +Z, defaults 2 and −2), `foam` and `ripples` (0–1, default 0.6).

**How much is drawn** follows ADR 0663's water quality: `WaterSurface.interaction` (`"auto"`, the graphics tier's `water`; `"low"`, `"medium"`, `"high"`; or `"off"`, no wakes) sizes the field and caps the far trails (`WATER_QUALITY`'s `fieldResolution`, `fieldSize` and `farWakes`: 8, 12 or 16), and `WaterSurface.farWakes` (default on) turns the far trails off. The World's first enabled surface decides both for every surface. (The comparison's `wakeMode`, `"trail"`/`"field"`/`"off"`, is gone; scene format 6 loads `"off"` as `interaction: "off"` and the others as `"auto"`.)

**Per-World state** (`render/water/wakes.ts`, renderer-neutral): `updateWakes(world, limits, focus)` measures each wake's speed, records its stern's path (`wakeTrail.ts`' `WakePath`: up to 15 points 1.6 m apart, dropped at `life`; a jump over 8 m in a frame restarts it), steps the field and packs both for the shader. `limits` null (interaction off) packs nothing and calms the field. The water's render feature calls it once per frame with the view camera's focus: its forward ray meeting the water's plane, else the point below it. Only Worlds that draw water call it, so servers keep no wake state.

**The trail: wakes beyond the field** (the far LOD). Up to `farWakes` wakes (at most 16), the nearest to the focus, whose bounds reach outside the field's inner area (wakes wholly inside it are the field's alone), are packed into a float texture: 20 texels per wake, a header (point count, width, foam, ripples; stem and heading; bounds; bow strength and life) and the path, the stern now first (position, age/life, strength laid at). For each wake whose bounds hold the fragment, the fragment shader finds the nearest point on the path: its signed true distance across, distance behind the stern, age and strength. It draws:
- a foam band widening with age, torn into streaks by noise stretched along the path, fading with age and tapering at the path's end;
- Kelvin waves: divergent crests about 35° off the path inside the 19.47° wedge, transverse crests nearer the path; their analytic slope and height;
- a bow wave: a V of foam and a raised crest from the stem, its arms longer the faster the boat goes.

**The field: wakes near the camera.** `wakeField.ts`' `WakeField` is a grid of `fieldResolution` cells a side over `fieldSize` m (high: 256 × 256 over 96 m, 0.375 m cells; medium 192 over 80 m; low 128 over 64 m), rebuilt from still water when the quality changes, centred on the focus and moved by whole cells. It is stepped at 60 Hz on the CPU by the damped 2D wave equation (wave speed 3 m/s, motion damping 0.2/s, height settling 0.25/s), with sponge edges so waves don't reflect. Each hull is an ellipse (stem to stern, beam 0.3 × `width`) that pulls the water under it toward a depression of up to 0.6 m. The depression pulses at 1.6 Hz: the wave equation doesn't disperse, so a steady hull would only make a smooth V front, and the pulses send out ripple trains that the hull's motion lays into a V. Its half-angle is asin(3 m/s ÷ speed), 19.5° at pirates' full sail. **The bow wave:** outside the hull, the water is also pulled *up* (up to 0.35 m at full strength) in a ridge along each side of the bow. The ridge is set back from the stem at the bow's own flare: the angle from the stem to the widest point of the beam, within 15–40°. Its arms are 1 m long, plus 2.5 m × the strength. Once the hull moves on, the wave equation carries each heap up and out: a V rising from the bow. White water is laid on the ridge only near the stem. A foam channel is laid under the aft hull and where the water moves faster than 1.1 m/s; it spreads a little and fades over 1.3 s. The shader ignores foam thinner than 0.12, so the spreading foam doesn't fill the V. Each frame the field is packed (height, ∂h/∂x, ∂h/∂z, foam) into a float texture of its resolution. The shader reads it bilinearly, fades it out over the field's outer tenth, raises the vertex by the height, steepens the slope 1.6× for the camera, and breaks the foam with noise.

**Shader** (`render/water/wakeShader.ts`, KSL: one source for WGSL, GLSL and the JavaScript the tests run). `mycoWakeAt(p)` returns (∂h/∂x, ∂h/∂z, foam, height): the field inside its inner area; across its outer tenth, the field faded by its share (`mycoFieldFade`, 1 inside to 0 at the edge) plus the trail times the rest, so a wake that straddles the edge is drawn once, with no seam and never both at full strength; beyond the field, the trail alone. The trail isn't read where the field's share is 1. The water plugin bends the normal by the slope after its ripples, takes the larger of its crest foam and the wake's, and lightens the water toward its shallow colour by the height (×2.5), as its own crests do. The vertex shader adds `mycoWakeHeight`, the field's (faded) height; trails don't raise the surface. The plugin binds both textures as samplers (`mycoWakeTrail`, `mycoWakeField`), with a 1 × 1 stand-in for one not in use, and two vec4 uniforms (`mycoWake`: field on, trails in use, the two wrapped times; `mycoWakeArea`: the field's origin, side and resolution).

**CPU sampling is unchanged.** `Water.sample` and buoyancy see the Gerstner waves only; servers have no wakes.

**Pirates.** Ships (and the menu backdrop's) get a `WaterWake` in `seaMarks.ts`, which sets `strength` 0 while the ship is hidden in someone else's fog or sunk. **Bow spray** (sample art): two particle emitters per ship just aft of the stem (`effects/bowspray.particles.json`: soft puffs thrown out, up and a little aft, under gravity, left behind in world space). Their `emissionScale` follows the ship's measured speed (none below 2 m/s, full at full sail) and is 0 while the ship is hidden or sunk. A height field can't throw water off its surface, so spray has to be particles. (During the comparison **V** switched the sea between trail and field; it was removed with 0663.) The ribbons, `seaMarkShapes.ts`, `textures/wake.png` and its generator are removed.

**Outcome of the comparison (2026-12-01):** both stay, as distance levels of one wake: the field near the camera, the trail beyond it. 0663 builds on the field (colliders press into it, shore depth, spray) and replaces `wakeMode` with `interaction`.

## Alternatives considered

- **Keep ribbons, give them a water-like material.** Still a decal above the surface: it can't bend the sea's own reflections and still clips into crests.
- **The height field on the GPU** (a ping-pong render-target simulation). It's faster for big grids, but it needs float render targets and compute or render passes on both backends, and it's harder to test. The CPU field costs about 1.2 ms a frame (0.76 ms step + 0.47 ms pack, measured in the container) and runs the same everywhere. It can move to the GPU later (0663 keeps that open).
- **An analytic wedge from the boat's position only** (the usual shader tip: one uniform per boat). Cheapest, but the wake swings with the boat when it turns instead of staying where the boat was. The trail and the field both keep the real path.
- **Vertex displacement alone.** Pirates grids have about 1.8 m between vertices; the ripples would alias or vanish.

## Consequences

**Positive**
- The wake is the water: lit, reflective, coloured and foamed by the same `WaterSurface`.
- Any game puts a `WaterWake` on a moving node and gets a wake; no per-frame script.
- Field near the camera: wakes that cross, curve and spread on their own and raise the surface, from any number of hulls in view. Trail beyond it: wakes stay visible out to the horizon with no simulation and a small texture (20 × 16 texels).
- Cost follows the graphics tier (0663): a smaller field and fewer far trails on low.

**Negative / costs**
- Trail: up to 16 wakes × 15 segments per water fragment beyond the field in the worst case (bounds skip the far ones; inside the field's inner area it isn't read). Its ripples are a stylised Kelvin pattern, not a simulation, so a wake changes look a little across the crossfade.
- Field: about 1.2 ms of CPU and a 1 MB texture upload a frame. It only covers 64–96 m around the focus; beyond it the trail takes over. Its waves don't disperse like real water (pulsed ripples stand in for that). A ship hidden in fog stops pressing, but the waves it already made fade over a second or two.
- Two more samplers on the water material, both read in one draw.
- Wakes don't raise `sample()`'s surface, so a floating object doesn't bob on one; a hull's own trough in the field is drawn but not felt.
- A bigger public API (`WaterWake`; `WaterSurface.interaction` and `farWakes`, 0663).

## Deprecates

- `seaMarks.ts`' ribbon wakes and bow waves, `samples/pirates/scripts/seaMarkShapes.ts` (`WakePath` and `wakeStrength` moved to `render/water/wakeTrail.ts`; `bowWave` removed) and its test, `samples/pirates/textures/wake.png` and its generator.
- `WaterSurface.wakeMode` (replaced by `interaction` and `farWakes`, ADR 0663; migrated in scene format 6) and the Pirates V switch.

## Open questions

- Move the field to the GPU, and let `sample()` include its height so floating objects bob in wakes.
- Wakes over more than one water surface with different settings (the first surface decides today).

## References

- `src/engine/render/water/{WaterWake,wakes,wakeTrail,wakeField,wakeShader,waterQuality}.ts`, `src/engine/render/babylon/water.ts`, `samples/pirates/scripts/seaMarks.ts`
- Tests: `src/engine/tests/waterWakes.test.ts`, `babylonWater.test.ts`, `piratesSample.test.ts`
- Kelvin wake pattern (half-angle arcsin(1/3) ≈ 19.47°); GPU Gems ch. 1, "Effective Water Simulation from Physical Models"
