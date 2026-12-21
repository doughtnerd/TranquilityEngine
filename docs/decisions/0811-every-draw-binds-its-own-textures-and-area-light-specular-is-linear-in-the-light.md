# 0811. Every draw of a shared material binds its own textures, and an area light's specular is linear in the light

- **Status:** Proposed
- **Date:** 2026-12-20
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0222, 0688, 0734, 0735, 0737, 0783, 0785, 0809

## Context

Two faults showed in the Golden Hour Harbour tour on Cinematic.

1. **The tavern went flat orange.** The tour enters the tavern at about 134 s. The sample's `IndoorFog` behaviour thins
   the scene's Fog there, and since ADR 0809 a fog change rebakes the sky's lighting. The new bake replaces the scene's
   environment cube, and the old one is destroyed a few frames later. After that, every submit failed with "Destroyed
   texture used in a submit", and the canvas kept the clear colour.

   The cause was Babylon's rebind skip. `PushMaterial._mustRebind` skips a bind's textures and values when the scene's
   cached material and effect are those it bound last. On WebGL that is right, because there is one set of bindings. On
   WebGPU each draw (submesh and pass) has its own material context. The steady-materials wrapper (0735) binds a draw in
   full when its stamp changes, so a later draw of a material it had just bound for another draw was skipped by Babylon.
   That draw's own context kept the textures of its first bind. In the render pass, exactly one context per shared
   material took the new sky cube, and the others went on binding (and replaying in bundles, 0734/0737) the destroyed one.

2. **The station 4 head was lit wrong.** It had clipped white faces with hard edges and red shadows. Turning lights off
   one at a time traced this to the fill light, a 15,000-nit, 0.9 × 0.6 m rectangle. With the light's specular colour set
   to black, the head and its plinth looked right: diffuse alone matched an equivalent 8,100 cd point light. With its
   diffuse colour set to black, the clipped white stayed. So the fault was in the specular.

   Babylon's PBR `computeAreaSpecularLighting(info, specularColor, F0, F90)` was ported from three.js's rect light, which
   weighs LTC2's two terms by the material's specular colour: `F0·x + (1 − F0)·y`. Babylon passes the light's specular
   colour as `specularColor` and computes `F0·c·x + (1 − c)·y·F90`, then multiplies by `c` again. For a legacy light
   with `c` near 1 the result is close to right. For a light in nits it grows with the square of the intensity:
   15,000² · (0.04·x − y). The plinth too was blown out whenever Babylon's loop lit it: on Medium, or with the
   many-lights pass off. The many-lights pass (0783 T23) had copied the same formula to match Babylon. Skin, hair and eye
   always keep area lights in Babylon's loop (the ratio path), so the head was blown out on every tier that has area
   lights. Babylon's own OpenPBR area path has the correct form: `c · (F0·x + (F90 − F0)·y) · LTC`.

## Decision

1. **A full bind writes into the draw's own context.** The steady-materials wrapper remembers the material context its
   last full bind wrote to. Before a full bind into a different context, it sets that draw wrapper's
   `_forceRebindOnNextCall`, so Babylon writes every texture and value into it (`steadyMaterials.ts`). This is a bind
   the wrapper had already decided to make in full, so no extra full binds are made.
2. **Area light specular is `c · (F0·x + (F90 − F0)·y) · form factor`,** as Heitz's reference, three.js, Unreal's and
   HDRP's rect lights, and Babylon's OpenPBR have it:
   - In the forward path, a new PBR injection point, `areaSpecularFresnel` (`pbrInjection.ts`, a value point at the
     Fresnel's declaration in Babylon's function), takes the corrected expression. The area-shape plugin, which is on
     every PBR material (`areaLightShapes.ts`), supplies it in both languages.
   - In the many-lights pass, `mlAreaSpecularChannel` (`manyLights/lightEval.ts`) is corrected to the same formula, so a
     light still looks the same with the pass on and off.

## Alternatives considered

- **Patch Babylon's shader store text for `pbrDirectLightingFunctions`.** This works, but it would bypass the injection
  table that ADR 0222 tests against every Babylon upgrade.
- **Scale area lights' specular colour by 1 / intensity in the rig.** That would hide the square for one light only,
  leave `(1 − c)` wrong for coloured lights, and break the many-lights pass's twin.
- **Bind every draw in full (no steady skip).** This is correct, but it gives up 0735's savings. The fix keeps them,
  because it changes only binds that were already full.

## Consequences

**Positive**
- A sky rebake (a fog change, the time of day) swaps the environment in every draw. The tavern renders, and no submit
  fails.
- Area lights light skin, hair, eyes and every PBR surface at their physical brightness, on every tier. Their specular is
  linear in their intensity, as a light in nits must be.

**Negative / costs**
- Scenes tuned against the old, far too bright area specular get dimmer highlights. The window and fill lights in the
  tech demo were set in nits and now look as authored.

## Deprecates

Babylon's PBR area-specular Fresnel, replaced in every PBR material.

## Open questions

- `IndoorFog` changes the scene Fog each time the camera enters or leaves the tavern, and each change rebakes the sky's
  lighting (0809). This is correct now, but it costs a rebake per crossing. Unreal and Unity keep the sky's capture fixed
  while local fog volumes change. An indoor zone could be a local fog volume, not a change to the global Fog.
  *Answered for the volumetric tiers by [0812](0812-volumetric-fog-reads-virtual-shadow-pages-its-froxels-mark-and-casters-move-instance-by-instance.md): shadowed volumetric fog is dark indoors, so `IndoorFog` leaves the Fog alone there; Low still thins it.*
  *Answered for Low by [0814](0814-indoor-fog-is-an-engine-component-and-the-sky-bake-keeps-the-authored-fog.md): the zone is an engine component that thins the fog as drawn, and the sky's bake keeps the authored Fog.*

## References

- Heitz, Dupuy, Hill, Neubelt, "Real-Time Polygonal-Light Shading with Linearly Transformed Cosines", SIGGRAPH 2016,
  and its reference shader (`spec *= scol·t2.x + (1 − scol)·t2.y`).
- three.js `lights_physical_pars_fragment` (`RE_Direct_RectArea_Physical`).
- Babylon.js 9.32 `pbrDirectLightingFunctions` (`computeAreaSpecularLighting`, `computeOpenPBRAreaSpecularLighting`),
  `pushMaterial` (`_mustRebind`).
