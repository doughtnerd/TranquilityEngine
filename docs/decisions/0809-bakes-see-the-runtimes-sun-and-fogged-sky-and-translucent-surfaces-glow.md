# 0809. Bakes see the runtime's sun and fogged sky, and translucent surfaces glow

- **Status:** Proposed
- **Date:** 2026-12-19
- **Deciders:** Chris Carlson
- **Supersedes:** 0727 in part (its rule that the World's Fog stays out of the bake's sky)
- **Related:** 0071, 0539, 0686, 0690, 0701, 0723, 0725, 0727, 0729, 0807, 0808

## Context

A ground-truth check of the tech demo's golden-hour bake against the editor's GI reference mode found that the bake
and the runtime lit the scene with different inputs. On the village's shaded house sides the lightmap was
0.4–0.5 stops darker. ADR 0808's build log had put that down to the reference.

Comparing the bake's sky with the runtime's sky bake cube, face by face and cosine-weighted, turned up three causes and
one runtime bug:

1. **The sun.**
   - A sky with `lighting.driveSunLight` sets the World's sun Light at runtime: colour, intensity and direction come
     from the sky (`BabylonSky` → `lighting.ts` `applySun`). In the demo that is 53,709 lux, coloured (1, 0.73, 0.59).
   - The bake traced the Light as authored: 12,000 lux, (1, 0.86, 0.70). Every bounce of sunlight was 4.5× too dim
     and the wrong colour.
   - Lightmass traces the light the level has.
2. **The fog.**
   - The runtime's sky bake (the environment that lights the scene, GI and reflections) is fogged by the World's Fog:
     `skyboxFog` and the height fog seen from an eye.
   - ADR 0727 left the Fog out of the bake's sky as "a view effect". Unreal's sky light captures height fog, so
     Lightmass sees it.
3. **The runtime bug.**
   - `BabylonSky` read the lit Fog's light as `fogLight(...)`'s return value, but `fogLight` returns nothing.
   - A lit Fog's sky colour was therefore the Fog colour times the sky's unit scale (≈ 33,400 nits) instead of times
     the light reaching the fog (≈ 7,000). The horizon haze was 4.7–6.7× too bright and grey.
   - The sky bake didn't rebake when the Fog's light changed, so the environment kept whatever lighting stood at its
     first bake.
4. **The eye.** The runtime fogged its sky bake from wherever the active camera stood when the bake ran, so the
   scene's lighting depended on where a camera happened to be.

A review of 0807 and 0808 also found a regression from 0808: path rays pass through translucent surfaces and only take
their filter. A blended emissive surface (a lantern's glass, a glow card) lit nothing in the bake. Before 0808 it was
traced as opaque and did.

## Decision

We will bake with the runtime's own inputs, as Lightmass bakes with the level's.

1. **The sky-driven sun.**
   - When the Environment's sky drives the sun, the bake traces the World's sun Light (`worldSun`) with the sky's
     light: `skyLight(skyInWorld(world, skyPlacedBySun(...)))`, colour × intensity, shining along the sky's direction
     (`environmentMap.ts` `skyDrivenSun`, applied in `sceneInputs.ts`).
   - Volumetric layers dim it by their coverage, as the bake's sky draws them flat.
   - The light's record carries the values, so the input hash follows them.
2. **The World's Fog in the bake's sky.**
   - `render/sky/skyFog.ts` `skyFog(fog, light, eyeHeight)` is the one rule for the drawn sky, the runtime's sky bake
     and the lightmap bake's sky.
   - A lit Fog is lit as the renderer lights it (`fogLight`): the environment's mean radiance times the Environment's
     intensity, plus the ambient Lights, plus each directional Light (the driven sun as the sky sets it) over 4π.
   - In the runtime that light comes from the sky bake it fogs, and rebakes settle it.
   - The bake solves the same fixed point outright. The sky mixes toward the fog colour by weights that don't depend on
     it, so with A the map under a black fog and W a white fog's map less A, the fog colour is
     `F = c (L + I mean A) / (1 − c I mean W)` and the map is `A + W F`. That takes two sky renders.
   - Up to four rounds settle the clouds' ambient light (ADR 0725), which comes from the map itself.
   - The sky's environment version is `sky-environment-3`. The Fog's settings, the Environment's height and the Lights
     that light the fog join the input hash.
3. **The runtime fix.**
   - `BabylonSky` lights a lit Fog with `fogLight`'s output.
   - It asks for a rebake (`SkyBakeScheduler.request`, throttled by `rebakeInterval`) when the bake's fog moves by more
     than 1%: a new Fog, or its light settling.
   - The bake's fog is lit without the clouds' shadow at the camera (`fogLight(scene, out, false)`), as the lightmap
     bake lights it. Otherwise clouds drifting over the camera would rebake the sky every `rebakeInterval`.
4. **The capture point.**
   - The runtime's sky bake and the lightmap bake both see the height fog from the Environment's node: its world
     height, where Unreal's sky light captures.
   - The drawn sky still fogs from the active camera (ADR 0729).
5. **Translucent glow.**
   - A path ray that crosses a translucent surface gains that surface's emission times its opacity, as alpha blending
     draws it over what is behind (`Scene::glow`, `translucent_span` in `trace.rs`).
   - The surfaces are met in no order, so one glow isn't filtered by another in front of it. Shadow rays are
     unchanged.

## Alternatives considered

- **Keep the Fog out, and fix only the sun.** The lightmaps would then disagree with the runtime's environment
  lighting, GI and reflections by the fog's share of the sky. Unreal captures the fog. Rejected.
- **Iterate the lit fog like the runtime.** This converges at a rate set by the fog's share of the sky, about 10
  renders of the sky (2.5 s each) to reach 0.1%. The closed form is exact in two. Rejected.
- **Fog the runtime's sky bake from the camera.** That is the old behaviour: the lighting followed whatever camera
  stood there at the last rebake. Rejected.
- **Read the runtime's GPU sky bake back for the lightmap bake (Lightmass's captured cubemap).** It would match
  volumetric clouds exactly. But the bake runs headless (`tools/bake-lightmaps.mjs`, tests) and would hang on a
  renderer and its tier. Left open below.

## Consequences

**Positive**
- The bake's sky matches the runtime's sky bake within 2–3% per cube face on a tier without volumetric clouds
  (golden hour: +X 1406 vs 1440, −X 5945 vs 6145, +Y 1087 vs 1085, −Y 180 vs 180, ±Z 1250/1270 vs 1284/1299 nits,
  cosine-weighted). Before, it was 28–35% dimmer away from the sun.
- The bake's sun is the one the runtime draws.
- A lit Fog's sky haze is lit, and the scene's environment lighting no longer depends on a camera.
- Blended emissive surfaces light the bake again.

**Negative / costs**
- Making a sky asset's bake map takes about 2.5 s instead of 0.5 s: four rounds of two renders on a clouded sky.
- On tiers that march volumetric clouds, the runtime's sky still differs from the bake's flat-drawn one by 10–25% per
  face (the demo: +X 1296 vs 1406, +Y 1351 vs 1087).
- A lit Fog's sky bake settles over a few rebakes after load (four in the demo).
- Every lightmap baked with a sky asset reads as out of date.

## Deprecates

0727's rule that the World's Fog stays out of the bake's sky.

## Open questions

- **The bake's sky and volumetric clouds.**
  - Marching them on the CPU means making the noise atlases: 128³ texels at about 0.7 ms each through the KSL
    interpreter, so roughly 25 minutes.
  - The other way is reading the GPU's capture.
  - Which tier should a lightmap match when the runtime's sky differs by tier?
- **The GI reference is not ground truth on vertical faces.** This was checked on 2026-12-19 with a 2 m wall facing
  along a sunlit 100 m floor, set up in the demo. The ratio of the wall's bounce to the floor's radiance (grey floor
  minus dark floor) should be ρ_wall × F = 0.103–0.106 up the wall.
  - The path tracer matches the view factor within 3% (cargo
    `a_wall_beside_a_sunlit_floor_gets_the_floors_bounce_by_its_view_factor`).
  - The first run of this check gave 68%, 47% and 29% (0.070, 0.050 and 0.030). Its harness set a property that
    does nothing (`localScale`), so the floor was 10 m and the wall 1 m. Those numbers are withdrawn.
  - With the real 100 m floor and 2 m wall, and the GI fixes below, the reference gives 0.107 at the foot, 0.090 at
    mid-height and 0.073–0.077 at the top: right at the foot, about 27% short at the top.
  - Fixed on the way, in the GI (0784 as written): radiance rays didn't grow surfaces by half a voxel (§3), so the
    built-in plane and quad were invisible to them; a sheet's box bound dropped its thickness; a ray that left the
    field or ran out of steps went on into the world probes from its full reach, not from where it stopped; world
    probes had no hit distances, so a ray continuing into them couldn't leave out probes behind a surface (§5–§6).
  - The field-only shortfall (0.04 at the foot and 0.017 at the top with the screen trace off) was not voxel
    lighting: a ray leaving a sheet (plane, quad) began its field march inside the half voxel the field draws the sheet
    as, stopped at once and read its own surface. The march now starts outside it (`giFieldStartLift`). Over a glowing
    floor, which takes lighting units out of the check, the reference gives 0.100–0.119 up the wall, field-only as
    well (0.124 at the top, was 0.025).
  - Over the sunlit floor the top is still 0.073 (0.107 at the foot). Voxel lighting reads the floor as Lambert lit
    by the sun at its 11° (albedo × E × cos, the renderer's own light values), but the rendered floor the check
    divides by is about 1.6× that, while a wall facing the sun renders as predicted. The ratio uses the rendered
    floor, so the top, which reads the far floor through the field, comes out short. That grazing-sun brightness is
    the renderer's, not GI's, and is the next thing to check.
  - Checked (ADR 0810): the renderer counted the sun again for every light the many-lights pass skipped after it
    (five times on the test floor), and the sun's virtual shadow mask read the upper half of the view as shadowed.
    Both are fixed; the sunlit floor now renders at Lambert exactly. That exposed the third: voxel lighting left
    out the 1 / π on the sun's and local lights' E (its "Lambert" read above was albedo × E × cos, π too bright),
    now `giFaceRadiance`. Over the sunlit floor the reference now gives 0.102–0.106 at the top (analytic
    0.103–0.106) and 0.107–0.114 lower down, nearer the floor.
  - The village's shaded sides (lightmap 0.021 against reference 0.011) follow from that: the lightmaps are right.

## References

- `docs/design/lightmaps/build-log.md`, 2026-12-19 (ADR 0809).
- Epic, *Sky Lights* and *Environmental Light with Fog, Clouds, Sky and Atmosphere* (the sky light captures the
  atmosphere, volumetric clouds and height fog).
