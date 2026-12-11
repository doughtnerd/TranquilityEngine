# 0724. Lit materials use geometric specular anti-aliasing

- **Status:** Accepted
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0075, 0694

## Context

Nothing in the renderer filtered specular highlights against geometry finer than a pixel. Distant normal-mapped
surfaces, wet decals, water and metal sparkled from frame to frame; TAA only partly hid it. HDRP offers geometric
specular anti-aliasing on its lit materials (Kaplanyan & Hoffman 2016: widen roughness by the normal's screen-space
variance), and Unreal's normal-map filtering does the same job. Babylon's PBR material has it built in
(`enableSpecularAntiAliasing`, the `SPECULARAA` define), off by default.

## Decision

`useSpecularAntiAliasing` (`render/babylon/enginePbr.ts`) turns Babylon's geometric specular AA on. Every engine PBR
material gets it: `pbr()` (material assets, model surfaces, previews, 2D layers), shader-graph materials, water and
terrain.

## Alternatives considered

- **Toksvig maps baked into normal-map mips.** Better for normal-map detail, but needs an import step per texture;
  may be added later for normal maps on top of this.
- **Leave it to TAA.** TAA blurs the sparkle over frames but can't remove energy that shouldn't be there.

## Consequences

**Positive**
- Highlights stay stable on distant and curved surfaces.

**Negative / costs**
- Two screen derivatives and a few instructions per lit pixel; highlights on very bumpy close-up surfaces get a little
  broader, as in HDRP.

## Deprecates

Nothing.

## References

- `src/engine/render/babylon/enginePbr.ts`, `graphMaterial.ts`, `water.ts`, `terrain/terrainDrawing.ts`
- Kaplanyan & Hoffman, *Filtering Distributions of Normals for Shading Antialiasing* (HPG 2016); HDRP Lit "Geometric
  Specular AA".
