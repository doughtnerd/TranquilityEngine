# 0760. Cutouts keep their coverage at every distance, and their edges follow the anti-aliasing mode

- **Status:** Accepted
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0040, 0043, 0115, 0685, 0691 (hair's hashed alpha), 0759

## Context

An alpha-tested ("cutout", `alphaMode: "mask"`, glTF `MASK`) surface draws a texel when its alpha is at or above the
cutoff. Mipmaps average alpha: a leaf texture whose level 0 is 40% opaque texels at alpha 1 has a level 5 of mostly
0.3–0.5 values, nearly all under a cutoff of 0.5. So cutouts thin out with distance until they vanish. The tech demo
showed it on 2026-12-15: given its real leaf alpha (the asset script had been dropping it), `island_tree_01` went
from a full crown up close to bare twigs at 30 m. The committed tree still draws its leaf cards opaque to hide this.

Today Babylon builds every texture's mips on the GPU from the image (`materialTextures.ts`, `modelMaterials.ts`); the
engine has no texture container of its own (KTX2 is ADR 0115's open question O14). The edge of a cutout is also a
hard, aliased step in every anti-aliasing mode; hair alone hashes its test under TAA (ADR 0691).

Unity's texture importer has "Mip Maps Preserve Coverage" (with the cutoff value), Unreal relies on TAA with dithered
opacity masks for foliage, and both anti-alias the edge with alpha to coverage under MSAA.

## Decision

**1. Coverage-preserving mips.** A texture sampled by an alpha-tested surface gets mips the engine builds itself:

- each level is a 2×2 box filter of the one above, colour in linear light (decoded from sRGB, re-encoded), alpha linear;
- then each level's alpha is scaled by the factor that gives it the same share of texels at or above the cutoff as
  level 0 (Castaño 2010, as Unity). The factor comes straight from a 256-bin histogram of the level's alpha: no search.
- It is a pure, renderer-neutral function, `render/textures/coverageMips.ts` (RGBA8 level 0 and a cutoff in, levels out),
  run in a worker on the decoded image. The Babylon side creates the texture with storage for every level and uploads
  them one by one; everything else (sampling, wrap, sRGB) is as before.
- The engine knows which textures are cut out: a material with `alphaMode: "mask"`, a model surface with glTF `MASK`
  and hair load their colour texture with a new texture use, `cutout`, keyed by path and cutoff (`textureLoad`). The same
  image used opaque elsewhere keeps its ordinary copy. No import setting is needed (Unity's checkbox exists because
  its importer can't see the materials); a texture with `mipmaps: false` is left alone.
- When textures are pre-built at export (KTX2, O14), the same function runs there and the runtime step goes away.

**2. Edges by anti-aliasing mode**, in one PBR plugin, `MycoCutout` (`render/babylon/cutout.ts`), at the
`alphaTestCutoff` injection point, used by built-in, model and graph materials (hair keeps its own):

- **TAA:** a hashed alpha test (Wyman and McGuire 2017, hair's `mycoHairHashedThreshold` moved to a shared chunk): the
  threshold is noise stable in object space, which TAA resolves to a soft, anti-aliased edge.
- **MSAA:** alpha to coverage (Babylon's `setAlphaToCoverage`) with alpha sharpened by its own screen derivative,
  `(a − cutoff) / max(fwidth(a), 1e-4) + 0.5`, so the edge is a one-pixel ramp at the cutoff.
- **Off, SMAA, FXAA:** the plain test at the cutoff (the post filters smooth what they can).
- **Shadow maps and depth passes:** the plain test, with the same coverage mips.

## Alternatives considered

- **Scale alpha by mip level in the shader** (`a × (1 + mip × 0.25)`, Golus) — no load work, but the constant is a guess:
  it thickens sparse textures and still loses dense ones. Kept in mind for textures the engine can't rebuild.
- **Build the mips at import into a cached file** (Unity) — the right home once the engine has a texture container; until
  O14 lands the runtime loads images, so the worker does it at load with the same function.
- **A GPU compute pass over Babylon's mips** — no CPU decode, but WebGPU only; WebGL2 has no compute.
- **Hashed alpha in every mode** — noisy without TAA to resolve it.

## Consequences

**Positive**
- Trees, ferns, grass cards, fences and chain-link keep their shape at any distance, the same in the editor and games.
- Cutout edges are anti-aliased under TAA and MSAA.

**Negative / costs**
- A cutout texture's load decodes it on the CPU and builds its mips in a worker: about 10–30 ms of worker time for a
  1024² image, and its level 0 in memory twice while it does.
- A texture used both cut out and opaque is on the GPU twice.
- The TAA edge is slightly soft, as Unreal's foliage is.

## Deprecates

Nothing. Hair's hashed threshold moves to the shared chunk; hair keeps its behaviour.

## Open questions

- An import setting to turn it off for a texture that wants thinning (none known).
- Running it at export once KTX2 exists (ADR 0115 O14).

## References

- I. Castaño, "Computing Alpha Mipmaps", 2010; Unity Texture Importer, "Mip Maps Preserve Coverage".
- B. Golus, "Anti-aliased Alpha Test: The Esoteric Alpha To Coverage", 2017.
- C. Wyman, M. McGuire, "Hashed Alpha Testing", I3D 2017.
- `src/engine/render/babylon/materialTextures.ts`, `modelMaterials.ts`, `hairMaterial.ts`, `pbrInjection.ts`.
