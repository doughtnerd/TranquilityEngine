# 0657. Water reacts to what is in it: colliders press into the wake field, a baked depth map turns waves into surf, and impacts throw spray

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0050, 0055, 0057, 0072, 0133, 0140, 0250, 0459

## Context

Water today (ADR 0072) is a Gerstner wave sum, sampled the same on the CPU so `Buoyancy` floats things on what is
drawn. ADR 0459 added wakes from `WaterWake` nodes; the owner picked its **field** mode on 2026-12-01: a 256 × 256
CPU height field over 96 m around the camera, stepped by the damped wave equation, that hulls press into (about
1.2 ms a frame: 0.76 ms step, 0.47 ms pack).

What the water doesn't do:
- **Nothing but a `WaterWake` disturbs it.** A crate that falls in, a wading character or a bobbing barrel leaves no
  ripple and no splash.
- **It doesn't know how deep it is.** Waves keep their open-sea shape over a beach or against a rock wall; there is
  no surf, no white water along shores and no foam where things poke through. `rocky-maze` and `island-bay` in
  `samples/pirates` show it.
- **Nothing throws water.** Storm waves pass the side of a hull or a cliff without a burst of spray.

The owner's answers (2026-12-01): effects are **visual only** (no gameplay or network effect); "crashing" means
mainly waves against **static things in the water** (rock walls, piers), and against **hull sides in high waves**
(storms); the cost should follow the **graphics tier**, with an override on the component.

## Decision

Four parts: moving colliders disturb the field (1), a baked depth map gives shorelines surf, foam and wave
reflection (2), splashes and impact spray are particles that scripts also hear about (3), and a tier setting sizes
it all (4).

### 1. Moving colliders press into the wake field

**Disturbances** (`render/water/disturbances.ts`, renderer-neutral): a per-World buffer of the frame's submerged
footprints. Each is a centre, a heading, an ellipse (two half-axes), a submerged depth, a velocity, and `strength`
and `foam` (0–1). It exists only while a World draws water: the water's render feature turns it on, so on a server
every push is a no-op and nothing is kept.

**The source term is the change in what the water holds.** Each step, the field rasterises each footprint into a
per-cell occupancy (metres of the body below rest level) and moves the water by the *difference* from the last
step: `h -= occupancy_now − occupancy_before` (times `strength`, clamped to 0.5 m a step). This keeps volume: a body
falling in pushes up a ring, a body moving pushes a mound ahead and leaves a trough behind, a body at rest sends
nothing. Foam is laid where occupancy changed fast. The `WaterWake` hull pressing of 0459 (pulses, bow ridge) stays
as it is for boats: it's tuned for the Kelvin V and occupancy alone wouldn't give one.

**Who disturbs, without setup:**
- **`Buoyancy` bodies** (physics plugin) push one small disc per submerged sample point (radius half the spacing
  between points, depth the point's depth), so floating things ripple as they bob. `Buoyancy.disturbWater`
  (default true) turns it off. Physics imports the engine's water core already; this keeps the arrow pointing there.
- **Moving colliders** (dynamic or kinematic `RigidBody`, `CharacterController`) whose bounds cross a surface: their
  shape's slice at the water line, from the collider's shape fields (sphere and vertical capsule: a circle and an
  analytic depth; box: its oriented rectangle as an ellipse; mesh: its bounds' box). The water plugin reads them
  through the physics plugin's public module, as an optional dependency (`plugins.isActive("physics")`, ADR 0374).
- **Static colliders don't disturb**: the shore map (2) handles them.

**`WaterDisturber`** (`render/water/WaterDisturber.ts`, exported from `myco`, registered by the Water plugin) is
optional. It tunes a collider that disturbs anyway, or makes a node without a collider disturb: `strength` (0–1,
default 1; 0 opts out), `radius` and `depth` (m; 0 means from the collider), `foam` (0–1, 0.5), `splash` (0–1, 1:
scales its entry splash, (3)), `impactSpray` (0–1, default 0: hull spray, (3)).

The field takes the nearest `disturbers` footprints to the camera's focus (the tier's count, (4)); the rest are
skipped for the frame.

**As built (waves 1–2):**
- **The cap counts bodies:** the nearest `disturbers` bodies, not footprints, so a four-point raft counts as one.
- **Buoyancy pushes once a frame**, in a lateUpdate system (`engine.BuoyancyWater`), not inside its fixed step. A frame
  with no fixed step would otherwise drop its footprints, so the water would fill back in and the body splash again.
- **Colliders** are read in the Water plugin's `water.Disturbers` system (lateUpdate). It reads the public collider
  classes' shape fields; Physics is loaded with `import()` only when active. Box slices become an ellipse of equal
  area. A collider wholly under water pushes nothing.
- **Volume is spread** into open cells within 0.75 m of each changed cell, so the total is kept exactly. Deep inside a
  body wider than about 1.5 m there is no open water in reach, and the rim makes the waves.
- A `WaterDisturber` without a collider uses 0.5 m when `radius` is 0.

### 2. A baked depth map for shores and static obstacles

**The map.** Each `WaterSurface` gets a `depthMap` asset (`AssetRef`, kind `waterDepth`): a two-channel 16-bit float
texture over the surface, `shoreResolution` texels a side (default 256, so 0.4 m on a 100 m surface; 256 KB). Its
channels are the depth from rest level to the ground (negative inside solid ground or walls) and the signed distance
to the shore line (the 0-depth contour). The asset also lists **impact points**: one every metre along the shore
line wherever the ground rises steeply (over 60°, a wall rather than a beach), each with its outward normal.

**As built (wave 2), baking:**
- **The rays** go through `EditorViewport.castRaysDown`. The maths is in `render/downRays.ts`, which rasterises each
  triangle onto the ray grid, and the Babylon side in `babylon/downRayCast.ts`.
- **A ray starts inside solid** when the surface just below it faces down or the surface just above it faces up.
- **The file** is saved to `<scene>.water/<node>.waterdepth`.
- **Loading** is a World service in every World, servers included. A scene load waits for its maps.

**Baking** is an editor action on the surface's inspector ("Bake shoreline"), in the Water plugin's editor half. It
casts rays down through the surface's area against **static render geometry** (nodes without a dynamic or
kinematic body), because this is a visual effect and decor rocks often have no collider. The rays go through a
`bakeWaterDepth` request the Babylon render feature answers; Babylon doesn't leak out. Rays start from the rest
level plus the highest wave, so a wall that reaches above the water counts as solid. The asset records a hash of the
static nodes' transforms and meshes; when it's stale the inspector says so. A surface without a map behaves as
today.

**Shoaling, in the shader and on the CPU.** The map changes the wave sum where the water is shallow, and so does
`sampleSurface`, so buoyancy still floats on what is drawn (the 0072 invariant). Servers load the asset like any
other. For each wave, where depth `d` is less than half its wavelength:
- its amplitude grows by Green's law, `(d₀ / d)^¼` with `d₀` = half the wavelength, at most 2×;
- its steepness rises toward 1 so crests sharpen and lean shoreward;
- its height is capped at breaking, `H ≤ 0.78 d`. What goes over the cap becomes the **breaking amount** (0–1), and
  the wave's height falls to the cap.

Wavelength shortening and refraction (waves turning to meet the shore) are left out of this record: changing the
wave number by place breaks the phase sum and needs a baked phase channel.

**As built (wave 1):**
- **Steepness** rises toward 1 / the number of waves, not 1, and never past 2 × the wave's vertical amplitude:
  several waves each heading to 1 would fold the mesh over itself.
- **Crests don't lean shoreward:** the steepening is symmetric.
- **Breaking** is the waves' summed excess over the cap divided by 0.39·d, clamped to 0–1.
- **The vertex shader** reads the depth at the rest position. The fragment shader reads depth and shore distance
  again per pixel, so shore lines are sharper than the grid's vertex spacing.
- **The map's file** is `.waterdepth`: a small header, the impact points, then the depth and shore grids as 16-bit
  halfs (`depthMap.ts`).

**White water**, in the water shader:
- **Surf:** foam on the crest's front face where the breaking amount is above zero, broken by the existing foam
  noise, then a foam band that runs up the shore and fades as each crest arrives.
- **Contact lines:** foam where the depth map's distance to the shore is under `shoreFoam` metres (default 1.5),
  with noise.
- **Things not in the map** (hulls, moving bodies, anything baked after the fact): foam where the scene depth is
  within `contactFoam` metres (default 0.4) of the water, through `requestSceneDepth` (the depth decals and soft
  particles already read). Shallow water also blends toward `shallowColor` and fades in opacity over the last metre
  of depth.
  *As built:* the water is kept out of the depth pass so it can read what is behind it, and opaque water (opacity 1)
  is then written back into the scene depth right after that pass: its view depth is copied first (what the water
  reads), then the water grid is drawn alone into the pass's view depth and normals, depth-tested against its depth
  buffer. Decals and soft particles (drawn later in the render pass), ambient occlusion and depth of field see the
  water surface, as for any opaque mesh. Transparent water stays out, as before. It costs one more draw of the water
  grid (depth and normals only) and a one-channel half-float copy per camera, only while contact foam is on and
  something besides the water reads the scene depth.

**The field reflects off walls.** Field cells inside solid ground (depth ≤ 0 in the map) are held at 0 height with
no flow across their edges. Ripples from a boat or a splash bounce off rock walls instead of passing into them.

### 3. Splashes and impact spray are particles

A height field can't throw water off its surface (0459 already said so for bow spray). Both effects play one-shot
bursts through the existing particle effect player, scaled by the tier's particle budget (ADR 0057). All of it runs
on clients only.

**Entry splashes.** When a disturber's footprint goes from none to some, and its downward speed is over 1.5 m/s,
the surface plays `splashEffect` at the entry point. Its size and count scale with speed × footprint area ×
`WaterDisturber.splash`. The occupancy change of (1) sends out the ring by itself. `splashEffect` is an `AssetRef` on
`WaterSurface`, defaulting to a shipped `water/splash.particles.json`.

**Impact spray: water against walls and hulls.** A detector, `render/water/impacts.ts`, samples the shoaled waves
on the CPU (height and orbital velocity; `gerstner.ts` gains the velocity, the time derivative of its displacement):
- **walls:** the impact points from the map within 60 m of the camera's focus, up to `impactPoints` a frame (the
  tier's count, round-robin);
- **hulls:** 8 points around the waterline ellipse of each `WaterWake` and of each `WaterDisturber` with
  `impactSpray` above 0. Their velocity is the water's minus the hull's measured velocity.

At a point, an impact is the water's velocity into the obstacle (`v · −n`) while a crest is rising past it. Above a
threshold, it plays `impactEffect` (`AssetRef`, defaulting to a shipped `water/impact.particles.json`), facing up
and out along the normal. The size goes with the impact squared × the wave's height, and each point waits 0.6 s
before it can fire again. Calm water throws nothing; a storm (`waveScale` up, steep waves) throws spray all along
walls and up hull sides, with no extra setup.

**Script events**, so games can play sounds or cue effects of their own. Two new lifecycle hooks (`LifecycleHooks`
in `core/Component.ts`), delivered like `onMusicBeat`: defining the hook is the subscription, the event object is
reused (read it during the call), and the water's render feature delivers them in late update, on the frame the
burst plays.
- **`onWaterSplash(e: WaterSplashEvent)`** goes to the node that entered the water. `e` has `position` (on the
  water), `speed` (downward, m/s), `size` (the burst's scale, 0–1+) and `surface` (the `WaterSurface`).
- **`onWaterImpact(e: WaterImpactEvent)`** goes to the hull's node for hull impacts and to the surface's node for
  wall impacts. `e` has `kind` (`"wall"` or `"hull"`), `position`, `normal`, `strength` (the impact speed, m/s),
  `waveHeight` (m), `size` and `surface`.

**As built (wave 3):**
- **Wall water is sampled 1 m out** along the normal (`WALL_SAMPLE_OFFSET`). On the shore line itself the waves are
  capped to nothing, so sampling there never fired.
- **Hulls** more than 60 m from the focus are skipped, as walls are.
- **Events arrive one frame after detection.** Detection runs at render time, after late update. The Water plugin's
  `water.Events` system delivers the events, then plays their bursts, in the next frame's late update. A script
  hears an event on the frame its burst plays.
- **Bursts** come from pooled effect players: at most 32 at once and 24 of one effect, and any over that are dropped.
  `""` or `builtin:water/{splash,impact}.particles.json` play the engine's own effects. The event types are in
  `core/waterEvents.ts`.

Events don't depend on the graphics tier: detection runs on every tier unless `interaction` is `"off"`, and the
tier only scales the particles and how many wall points are checked. A sound shouldn't drop out on low settings.
Like the rest of this record, events are visual feedback: they fire only where water is drawn (never on a server),
near the camera, so gameplay must not depend on them; `Buoyancy.submerged` and the physics triggers remain the
gameplay signals.

### 4. Quality follows the graphics tier, with an override on the surface

**`QualityTier.water`**: `"low" | "medium" | "high"` (`graphics.ts`, `WATER_QUALITY` table). It is edited in
Graphics settings like the other tier fields; the default tiers map low → low, medium → medium, high and ultra →
high.

| | low | medium | high |
|---|---|---|---|
| Field | 128² over 64 m (0.5 m cells) | 192² over 80 m (0.42 m) | 256² over 96 m (0.375 m) |
| Field step + pack (scaled from 0459's 1.2 ms) | ≈ 0.3 ms | ≈ 0.7 ms | ≈ 1.2 ms |
| Footprints, worst case (measured at 256²: 32 large moving bodies) | ≈ +0.15 ms | ≈ +0.3 ms | ≈ +0.6 ms |
| Disturbers stamped | 8 | 16 | 32 |
| Far wakes (trail LOD beyond the field) | 8 | 12 | 16 |
| Contact foam from scene depth | off | on | on |
| Wall impact points checked a frame | 16 | 32 | 64 |

**Budget raised (as built):** many large moving bodies add up to ≈ 0.6 ms on high, over the ≈ 1.2 ms first
planned (wave 1 measurement: footprint work scales with the area bodies cover; small Buoyancy discs add ≈ 0.05–0.2 ms).
Accepted rather than trimmed: it's the high tier, and fewer stamped bodies on lower tiers already scale it down.

Hull impacts are checked on every tier. Splash and spray particles are scaled by the tier's particle budget (ADR
0057) as well. Shoaling and shore foam from the map are the same at every tier: they cost one texture read, and buoyancy must not
change with a player's settings.

**Far wakes: the trail is the field's distance LOD** (amended 2026-12-01, while building). The field covers only
64–96 m around the camera, so a distant ship would leave no wake. 0459's trail mode stays as the far level: each frame
the field is stepped around the focus *and* up to `farWakes` wakes (the tier's count, nearest the focus) whose bounds
reach outside the field are packed as trails. `mycoWakeAt` uses the field inside, crossfades to the trail across the
field's outer fade band, and uses the trail alone beyond it, so a wake crossing the edge neither doubles nor shows a
seam. `WaterSurface.farWakes` (default true) turns the far trail off for a surface.

**`WaterSurface.interaction`**: `"auto"` (default: the tier's `water`), `"off"`, `"low"`, `"medium"`, `"high"`. It
replaces 0459's `wakeMode`. A scene migration maps `wakeMode: "off"` to `"off"` and `"trail"` or `"field"` to
`"auto"`. As with `wakeMode`, the World's first enabled surface decides it for the field. Only 0657's field, spray
and contact foam follow it; shoaling never does.

## Alternatives considered

- **Field on the GPU** (ping-pong render targets). It would allow bigger, finer fields. It's still deferred, as in
  0459: it needs float targets and passes on both backends and is harder to test. The tier table keeps the CPU cost
  at or under today's 1.2 ms. It is the next step if a profile shows the field over budget.
- **Analytic impact rings only** (no field). Cheap, but rings don't interact, reflect or follow a wading character.
  The owner chose the field.
- **Contact foam from scene depth only** (no baked map). It covers foam at any intersection with no bake, but
  without depth there is no shoaling, no surf and no reflection, and it can't tell a beach from a cliff for spray.
  Kept as the fallback for anything not in the map.
- **Shore depth from physics raycasts at load.** No editor step, but decor rocks often have no collider, it costs
  load time (65 536 rays per surface), and servers would need it too, for shoaling. Baking against render geometry
  once is cheaper and truer to what is seen.
- **Disturbance from the collider's motion alone** (push water ahead of the velocity). Doesn't keep volume: a body
  falling straight in makes no ring, and one at rest under a wave keeps pushing.
- **Every collider disturbs, statics included.** Statics would press the same cells every frame for nothing; the map
  gives them reflection and foam instead.

## Consequences

**Positive**
- Anything that moves in the water ripples, splashes and foams, with no setup. `WaterDisturber` only tunes it.
- Shores look like shores: waves rise, break into surf and foam against rocks; ripples bounce off walls. Buoyancy
  agrees with the shoaled waves.
- Storms throw spray against walls and hull sides out of the existing wave settings.
- Scripts hear splashes and impacts (`onWaterSplash`, `onWaterImpact`) for sounds, the same on every tier.
- Cost follows the graphics tier, from ≈ 0.3 ms on low, with a per-surface override.
- Still visual only: no network state, and servers keep no field, spray or contact foam.

**Negative / costs**
- The shore needs an editor bake, and a stale map gives the wrong surf until it is baked again (the inspector warns).
- Shoaling changes buoyancy near shores on purpose. Scenes tuned against open-sea waves may float differently in
  shallow water once a map is baked.
- The trail code stays, now as the far LOD: one extra texture and shader path to maintain.
- More surface area: two lifecycle hooks and their event types, one component, a tier field, five `WaterSurface` fields (`interaction`, `depthMap`,
  `shoreResolution`, `shoreFoam`, `contactFoam`) and two effect fields (`splashEffect`, `impactEffect`), a new asset
  kind, a `Buoyancy` field, and a water → physics optional dependency.
- The field stays one per World, around the camera: disturbances beyond its 64–96 m leave no ripple, and split
  screen gets one field (as in 0459).
- The events aren't deterministic or networked: a game that drives gameplay from them breaks on servers and differs
  between players. Their docs say so.
- Contact foam needs the scene depth pass. On medium and high tiers it turns on for any scene with water.

## Deprecates

- **0459's choice between modes**: the `"trail"`/`"field"` switch goes. Both stay: the field near the camera, the
  trail as its far LOD (section 4). 0459 is amended to say so.
- **`WaterSurface.wakeMode`**: replaced by `interaction`, migrated as above.
- **The Pirates "V" key** switching trail and field: removed.

## Open questions

- **Refraction and wavelength shortening** near shore (a baked phase channel).
- **Exit splashes and drips** when something leaves the water fast.
- **A GPU field** if the CPU field is over budget in a profile.
- **2D water.** This record is for 3D `WaterSurface` only.
- **Water through the shader graph** (the owner asked for it next, 2026-12-01): the water's KSL functions
  (waves, shoaling, wake, shore, foam) become shader-graph nodes, a default "Ocean" graph draws `WaterSurface`, and
  users can fork it. Buoyancy must keep sampling the surface's own waves. Its own record, written once 0657 is built.

## References

- `src/engine/render/water/`: `wakeField.ts`, `wakes.ts`, `gerstner.ts`, `WaterSurface.ts`, `WaterWake.ts`
- `src/engine/render/babylon/water.ts`, `waterFeature.ts`; `frameGraph.ts` (`requestSceneDepth`)
- `src/plugins/physics/runtime/Buoyancy.ts`, `Collider.ts`; `src/plugins/water/runtime/index.ts`
- `src/engine/core/graphics.ts` (`QualityTier`)
- `samples/pirates/scenes/rocky-maze.scene.json`, `island-bay.scene.json`, `open-ocean.scene.json` (storm checks)
- Breaking index `H/d ≈ 0.78` (McCowan 1894); Green's law shoaling `A ∝ d^-¼`
