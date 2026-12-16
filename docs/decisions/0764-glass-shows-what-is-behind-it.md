# 0764. Glass shows what is behind it: transmission draws as thin, blended glass

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0052 (physical materials), 0118 (glTF layer textures, volume tint)

## Context

The physical shader's `transmission` (ADR 0052) and glTF's `KHR_materials_transmission`/`_volume` (ADR 0118) mapped
onto Babylon's PBR sub-surface refraction (`subSurface.isRefractionEnabled`, `refractionIntensity`,
`maximumThickness`, the volume tint). With no refraction texture set, Babylon refracts the scene's environment:
`PBRSubSurfaceConfiguration._getRefractionTexture` returns `scene.environmentTexture` whenever refraction is on. The
material stays opaque, and the refraction replaces the diffuse share. So every window in the tech demo
(`tavern_glass`, `shop_window`, `lh_glass`, `gallery_glass`…) showed a flat, bright probe colour instead of the street
outside, from inside and from outside, and, being opaque, cast a full shadow into the room.

Babylon's own glTF loader solves this with `TransmissionHelper`: a second render of the opaque meshes into a render
target that the materials refract. That is a second scene render outside the engine's frame graph.

Real-time engines draw window glass as thin translucency. Unity HDRP's "Thin" refraction model and URP's transparent
surfaces with "Preserve Specular Lighting", and Unreal's thin translucent shading model, blend the surface over the
scene, the transmission giving the see-through share, keeping reflections and highlights over it; they bend the view
only for thick objects (HDRP's sphere/box refraction from the colour pyramid, Unreal's refraction from scene colour).

## Decision

We will draw transmission as thin glass, a blended surface, on every PBR material the engine builds from the physical
layers: built-in material assets (`builtinMaterials.ts`), model surfaces (`modelMaterials.ts`) and renderers' copies
(`materialOverrides.ts`). One module, `render/babylon/glass.ts`, owns it:

- `setGlass(m, transmission)`: Babylon's refraction is off. With `transmission > 0` the material blends
  (`PBRMATERIAL_ALPHABLEND`), its alpha is its own alpha × (1 − see-through), with see-through = transmission × the
  volume's transmittance, and Babylon's radiance and specular over alpha are on, so reflections, the sun's highlight
  and the Fresnel edge stay visible over the see-through (Babylon raises a pixel's alpha by their luminance).
- The volume's transmittance is glTF's Beer–Lambert attenuation through the thickness: the attenuation colour raised
  to thickness ÷ attenuation distance per channel, as a luminance. Thin window panes (≤ 2 cm) are near 1; thick tinted
  glass lets less through.
- The material's own alpha and blend are kept beside it (`unglazed`), so a renderer's copy starts from them, overrides
  of `color`, `transmission`, `thickness` and the volume tint never compound, and a material stops being glass when
  its transmission goes to 0. A copy sets glass last, over the alpha and the volume tint.
- The diffuse share is the colour's, lit, in the (1 − see-through) part, as it was under refraction; the IOR still sets
  the specular F0.
- Glass blends, so it sorts with the transparent surfaces, writes no depth, and casts no shadow (the engine's shadow
  maps leave blended surfaces out; `transparencyShadow` is off).
- Hair's `transmission` is its backlit glow (ADR 0691), never glass.
- **Shader graphs** with a Transmission input are glass the same way (`graphMaterial.ts`, added after the owner asked
  that anyone can author transparent materials): the material blends with reflections and highlights over alpha,
  Babylon's refraction stays off, and the graph's Transmission, per pixel, lowers the alpha after the graph's own alpha
  and clip (`alpha *= 1 - clamp(transmission, 0, 1)`), so a transmission map or a Fresnel term varies the see-through
  across the surface. Thickness and IOR no longer bend anything (no refraction); the IOR still sets F0.
- The draw stamps (`drawStamps.ts`) need nothing new: glass is no longer "beneath" (refraction off), and its alpha and
  blend are already stamped like any blended material's.

Thick glass (the gallery's 0.3 m tinted pane, the lighthouse lens and prism, bottles) takes the same thin model for now.

## Alternatives considered

- **Screen-space refraction from a copy of the opaque scene colour** (HDRP's refraction from the colour pyramid,
  Unreal's scene-colour refraction, Babylon's `TransmissionHelper` done inside the frame graph): a real see-through
  with distortion and tint of what is behind. It needs the frame graph to copy the opaque colour before the transparent
  pass and bind it as each glass material's refraction texture (`subSurface.refractionTexture`, a 2D texture so
  Babylon samples it in screen space), and transparent surfaces behind the glass would be missing from it. The frame
  graph is being changed by other work right now, and windows (the reported bug) want no offset. Kept as the follow-up
  for thick glass.
- **Babylon's `TransmissionHelper`**: a second render of the opaque scene per frame into a render target, outside the
  frame graph and its passes (TAA jitter, fog, SSGI): costly, and its own render list. Not chosen.
- **Refraction linked with transparency** (`subSurface.linkRefractionWithTransparency`): Babylon turns blending off for
  it and still refracts the probe. Not a see-through.
- **A material plugin that scales alpha in the shader**: would leave the material's alpha alone and could read the
  transmission map per pixel, at the cost of one more plugin's code in both languages, its stamps and its warm-up
  variants. The alpha with the kept own values does the same for uniform transmission.

## Consequences

**Positive**
- Windows show the street and the room behind them, from either side, with reflections and highlights on top.
- Glass no longer casts an opaque shadow into rooms.
- No new pass, texture or frame-graph seam; works the same on WebGL2 and WebGPU.

**Negative / costs**
- No bending of the view, and what is behind is not tinted by the glass's colour or volume (one blend can add the
  glass's own colour and scale the background, not multiply it). The attenuation only lowers the see-through share;
  the colour shows in the diffuse share.
- Reflections face-on are weaker than physically: Babylon multiplies the reflection by the (raised) alpha rather than
  adding it on top as a premultiplied "preserve specular" blend would.
- Transmission and thickness maps (`transmissionMap`, `thicknessMap`) are still set on Babylon's sub-surface but no
  longer drawn: the see-through share is uniform per material.
- A masked (alpha-tested) surface with transmission blends instead of cutting: its texture alpha still scales the
  opacity, so cut-out parts are near-invisible, but soft.
- Blended glass writes no depth, so the depth-based screen-space passes (SSAO, contact shadows) see
  through it, as they do any blended surface.

Tech-demo materials whose look changes: `tavern_glass`, `shop_window`, `lh_glass`, `gallery_glass`, `lh_lens`,
`lh_prism`, `tavern_bottle`, `tavern_bottle_amber`, `ice_bed`.

## Deprecates

Babylon's sub-surface refraction for the physical layers' transmission: `setPhysicalLayers` and the overrides no
longer switch it on. Nothing removed from the public API.

## Open questions

- Screen-space refraction for thick glass (above), and whether it replaces the thin model for windows too.
- The transmission map per pixel (a plugin, or the refraction above).
- A premultiplied "preserve specular" blend for full-strength reflections.

## References

- Babylon.js `Materials/PBR/pbrSubSurfaceConfiguration.js` (`_getRefractionTexture`), `pbrBaseMaterial` (`needAlphaBlending`),
  shader include `pbrBlockFinalLitComponents` (radiance/specular over alpha).
- Unity HDRP Lit: refraction models (Thin, Sphere, Box); URP Lit: Transparent with Preserve Specular Lighting.
- Unreal: Thin Translucent shading model; refraction from scene colour.
- glTF `KHR_materials_transmission`, `KHR_materials_volume`.
