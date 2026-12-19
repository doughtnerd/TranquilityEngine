# 0727. The lightmap bake sees the drawn sky, and a physical sky scatters light more than once and through ozone

- **Status:** Accepted (in part superseded by [0809](0809-bakes-see-the-runtimes-sun-and-fogged-sky-and-translucent-surfaces-glow.md): the World's Fog now fogs the bake's sky)
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0112, 0250, 0686, 0690, 0705, 0721

## Context

Two gaps were left after 0721 gave a physical sky and the scene one solar illuminance:

- **The lightmap bake lit scenes with a made-up sky.** For an `atmosphere` sky, `environmentMap.ts` filled the bake's
  64 × 32 environment with a zenith-to-horizon blue (`[0.06, 0.14, 0.38]` to `[0.32, 0.40, 0.52]`) times the sun's
  strength and the physical scale. It ignored the sun's height and side, and after 0721 cut the drawn sky about eight
  times it was far too bright: about 4.7 kcd/m² at the zenith and 20 klx on level ground at any sun height, against
  about 0.6 kcd/m² and 4.5 klx drawn at the tech demo's 11° sun. Baked indirect light flattened the scene. The sky's
  shader text lived in a module that registers Babylon shaders as it loads, so the bake (which also runs in Node,
  `tools/bake-lightmaps.mjs`) couldn't use it.
- **The atmosphere integral was single scattering only.** It misses the light scattered two or more times (Hillaire
  2020 puts it at tens of per cent on Earth, more at the horizon and in twilight) and had no ozone, which Unreal and
  Bruneton include: it absorbs green and red high up, keeping twilight skies blue. The sky read a little dark and
  saturated at the zenith.

Unreal's and HDRP's skies add both, with multiple scattering from Hillaire's small Ψms(height, sun zenith) table.

## Decision

**The sky's source is renderer-neutral.** The sky KSL (`SKY`: its uniforms, textures and `skyColor`, ADR 0250) moves to
`render/sky/skySource.ts`, with no Babylon import; `render/babylon/sky/skyShader.ts` only wraps it in Babylon's programs
and registers them. `packSkyUniforms` moves beside it (`render/sky/skyUniforms.ts`). `render/sky/cpuSky.ts`'s
`cpuSky(frame)` runs `skyColor` as JavaScript for a `SkyFrame`: the CPU's copy of the drawn sky.

**The lightmap bake draws a sky asset with `cpuSky`** (`environmentMap.ts`, now `bakeEnvironment(env, world)`), with the
frame the GPU's sky bake packs (`BabylonSky`): `baking` (no discs or stars), intensity 1, seconds 0, no volumetric
march (`cloudQuality` off: volumetric layers draw flat, as on a tier without volumetric clouds), and the sun where the
runtime puts it: the asset's time of day, or a directional Light flagged sun (`skyPlacedBySun`). The Environment's
`rotation` is packed as the drawn sky packs it (the sky's GPU bake isn't turned again either); the studio room and
other maps are still turned by it. Then times the Environment's `intensity`. The textures the KSL samples read flat
white (a bake frame samples none of them) except the multiple scattering table, read bilinearly as the GPU does. Left
out, as before: the World's Fog (a view effect; a lit Fog's colour comes from the renderer's lights) and a `Sky`
component's script time (the bake reads the scene as saved). The bake's input hash names the sky environment's
version (`sky-environment-2`) and the placed sun's elevation and azimuth, so bakes made before read as out of date,
and so does moving a flagged sun.

**A physical sky's atmosphere adds multiple scattering and ozone** (`physicalUnits` only; artistic skies keep their
look, see Alternatives):

- **Ozone** (`ATMOSPHERE.ozone` in `sky/skyMath.ts`): absorption only, σa = (0.650, 1.881, 0.085) × 10⁻⁶ /m at the
  peak of a tent profile centred on 25 km, 30 km wide (`ozoneDensity`), as Bruneton's and Unreal's. It enters the
  view ray's and the sun ray's transmittance in the shader, and `transmittance(elevation, rayleigh, mie, ozone)` on
  the CPU, so the sun light's colour and `sunRadiance` (0721) stay those of the drawn sky. `atmosphereMedium(sky)` says
  which air a sky uses.
- **Multiple scattering** (`sky/atmosphereLut.ts`): the 32 × 32 table Ψms(height, cos sun zenith) of Hillaire 2020:
  per texel the second-order light from 64 directions (32 marched, 32 mirrored; 20 steps each, isotropic phase, the
  sun's transmittance from a 64 × 256 table, the ground's Lambertian bounce of its albedo), over 1 − f_ms. Made on the
  CPU when the air changes (about 60 ms; the last four are kept), uploaded as a half-float texture (`msLut`, bilinear,
  clamped). Each view-ray sample adds σs(h) · Ψms · E_sun. The bake reads the same table.
- `packSkyUniforms` writes `atmosPhys` (multiple scattering on, ozone scale): 1, 1 for a physical atmosphere sky, else
  0, 0.

Effect on the defaults (`defaultSky()` with physical units, clouds off) and the tech demo's golden hour (Rayleigh 1.15,
Mie 1.2), before → after: zenith 455 → 552 and 510 → 631 cd/m² at 11°, 828 → 1059 and 937 → 1190 cd/m² at 45°; the sky's
illuminance on level ground 3.6 → 4.0 and 4.0 → 4.5 klx at 11°, 4.5 → 5.8 and 5.2 → 6.6 klx at 45°, against 12.0 and
67.4 klx of direct sun. The horizon (2° up, averaged round) 7.2 → 7.8 kcd/m² at 11°, 5.2 → 7.4 kcd/m² at 45°.

## Alternatives considered

- **Multiple scattering and ozone on every sky.** They would brighten an artistic sky by 20–30 % at the zenith and shift its colour; artistic
  skies are tuned by eye, so they keep single scattering (their uniforms are 0).
- **Approximate multiple scattering with a constant or an ambient term** (as some engines did before Hillaire). Cheap,
  but wrong at the horizon and in twilight, where it matters most.
- **Compute the table on the GPU.** Babylon's compute or a render pass would make it per scene and leave the bake (in
  Node) without it; at 32 × 32 the CPU makes it fast enough and both read the same numbers.
- **Keep the bake's own sky model, retuned.** It would drift from the drawn sky again with the next sky change; running
  the shader's text keeps one sky.
- **Raise the default Mie to reach CIE clear-sky numbers.** The defaults are clean air (aerosol optical depth about 0.01
  from the viewer's 1 km), as Unreal's are; even with multiple scattering the zenith at 11° is 0.55 kcd/m² against the
  CIE clear sky's 0.8, and the sky lights level ground with a third of the direct sun's light at 11° where a clear sky
  gives about as much. A Mie scale of 8 (optical depth about 0.09) reaches them (0.82 kcd/m², 7.6 against 8.9 klx at 11°,
  13.6 klx at 45°). Left to the sky asset: it changes the look of every sky, artistic ones included.

## Consequences

**Positive**
- Baked indirect light comes from the sky that is drawn, at its sun: it no longer flattens scenes, and moves with the
  sun's side and height.
- Physical skies get the light single scattering missed and bluer twilights; the sun light's colour still matches.

**Negative / costs**
- Every lightmap bake under a sky asset reads as out of date and must be rebaked (the tech demo's included).
- Physical skies draw about 20–30 % brighter at the zenith (automatic exposure compensates).
- One texture fetch per view-ray sample; about 60 ms of CPU when a physical sky's air (Rayleigh, Mie, ground colour)
  changes, which a dragged slider feels.

## Deprecates

The bake's approximate atmosphere sky in `environmentMap.ts` (removed); `bakeEnvironment(env)` (now
`bakeEnvironment(env, world)`); `render/babylon/sky/skyUniforms.ts` (moved to `render/sky/`).

## Open questions

- The bake leaves out the World's Fog and a `Sky` component's script time; the GPU sky bake includes the Fog.
- Whether the default sky should carry more aerosol (see Alternatives).

## References

- `src/engine/render/sky/skySource.ts`, `cpuSky.ts`, `skyUniforms.ts`; `src/engine/sky/atmosphereLut.ts`, `skyMath.ts`;
  `src/engine/render/babylon/sky/BabylonSky.ts`; `src/plugins/lightmaps/editor/environmentMap.ts`, `sceneInputs.ts`.
- Tests: `src/engine/tests/skyAtmosphere.test.ts`, `sky.test.ts`, `src/plugins/lightmaps/editor/environmentMap.test.ts`.
- Hillaire, *A Scalable and Production Ready Sky and Atmosphere Rendering Technique*, EGSR 2020; Bruneton,
  *Precomputed Atmospheric Scattering: a New Implementation* (2017); CIE S 011/E:2003.
