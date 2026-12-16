# 0767. Skin's translucency adds only light from behind, and hair's prepass leaves the material's state alone

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0691 (skin, hair and eye shaders; amends its translucency and hair-prepass parts), 0743 (the hair
  prepass shares the geometry pass's depth), 0760 (hashed threshold centred on the cutoff), 0675 (volumetric fog),
  0762 (screen-space lighting before transparent surfaces)

## Context

**Red faces.** ADR 0691 maps a skin material's `translucency` (0–1) to Babylon's `translucencyIntensity`. Babylon's
translucency is a slab model: it multiplies the front diffuse light, per light and for the environment, by
`1 − translucencyIntensity`, and adds the environment seen through the slab, tinted by the transmittance and albedo.
At the demo's 0.7 a face kept 30% of its front light and got the rest as red light from behind, lit from every side.

**A pale sheet beyond the scalp.** With the hair prepass (0691 §3) on and volumetric fog on, the outer hair showed as
a fog-coloured film. The plugin switched off depth writes in the render pass by setting the material's
`disableDepthWrite` in `hardBindForSubMesh`, and left it set after the last hair draw. Babylon's geometry pass skips
any material that doesn't write depth, so the next frame's geometry pass left that hair out; the fog, which reads the
geometry pass's view depth (0675), fogged those pixels as if they were sky. Turning off the fog's apply task, or
resetting the flag after each draw, removed the film.

## Decision

**Skin.** Following Unreal's subsurface profile, translucency only adds light that comes through from behind:

- The front diffuse is kept whole: the per-light `computeDiffuseLighting` is restored under `SS_TRANSLUCENCY`, and the
  environment's `finalIrradiance *= (1 − translucencyIntensity)` becomes `*= 1` on skin.
- The environment seen through the skin (`refractionIrradiance`) isn't added on skin.
- Babylon's back-light per light (`diffuseTransmission`, where N·L < 0) stays, tinted as before.
- Two new PBR fragment points do the environment part: `translucencyFront` and `translucencyIrradiance`
  (`pbrInjection.ts`). Each replaces its statement's expression, and restates the statement's `;` (Babylon's WGSL
  processing drops a `;` left at the start of a line). The skin plugin switches them with a global (`mycoSkinWhole`)
  rather than `#ifdef` lines inside an expression, which broke WGSL.

**Hair.** The render pass's hair draws turn depth writes off on the engine (`engine.setDepthWrite(false)` in
`hardBindForSubMesh`) and the material's unbind puts the state back. The material's `disableDepthWrite` is never
touched, so every pass that reads it between draws sees hair as writing depth.

Also built here:
- Hair's hashed alpha threshold is centred on its cutoff (`mycoHashedCut` in the shared hashed-alpha chunk), as cut-outs'
  are (0760 §2); cut-outs now call the same function.
- Hair materials draw with invariant positions (`isVertexOutputInvariant`), so the depth-only prepass program and the
  lit program give the same depth for the less-or-equal test.

## Alternatives considered

- **Lower the demo's `translucency`.** Keeps Babylon's slab model, which always trades front light for back light; any
  value bright enough to show the ears glowing dims the face.
- **Reset `disableDepthWrite` in `onUnBindObservable`.** Babylon notifies before it restores the depth-write state and
  restores only while the flag is set, so the engine would be left with depth writes off.
- **Keep hair out of the fog's depth question** (read the render pass's depth instead). The geometry pass's depth is
  what screen-space GI, reflections and subsurface read too; the bug was hair missing from it.

## Consequences

**Positive**
- Faces take the full front light, and glow red only where light comes from behind (ears, nose edges against the sun).
- Hair is in the geometry pass every frame, so fog, SSGI, SSR and subsurface see it; no film beyond the scalp.

**Negative / costs**
- Skin no longer shows the environment through thin parts (only lights' back-light). Unreal's profile does the same.
- Two more PBR fragment points tied to Babylon's text, checked by `pbrInjection.test.ts` like the others.

## Deprecates

0691's "`translucencyIntensity = translucency`" dimming of the front light on skin, and the plugin's use of the
material's `disableDepthWrite` for the prepass.

## Open questions

- Thickness from the shadow map's depth (0691) is still not built; translucency uses the thickness map alone.

## References

- `src/engine/render/babylon/skinMaterial.ts`, `pbrInjection.ts`, `hairMaterial.ts`, `cutout.ts`,
  `src/engine/render/hashedAlpha.ts`
- Tests: `skinMaterial.test.ts`, `pbrInjection.test.ts`, `hairMaterial.test.ts`, `hairPrepass.test.ts`,
  `cutout.test.ts`, `graphCutout.test.ts`
- Babylon: `Materials/material.pure.js` (`_afterBind`, `unbind`), `Rendering/geometryBufferRenderer.pure.js`
  (`isReady` skips materials with `disableDepthWrite`)
