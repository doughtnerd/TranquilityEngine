# 0787. An image's wrap mode defaults by use: it repeats on 3D surfaces and clamps on sprites, UI, tiles and particles

- **Status:** Proposed
- **Date:** 2026-12-17
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0040, 0115, 0089, 0414, 0760, 0775, 0785

## Context

ADR 0040 gave every image one import setting, `wrap` (`"clamp"` | `"repeat"` | `"mirror"`), defaulting to `"clamp"`. It
was written 2D-first: a sprite, a UI image or an atlas slice should never sample past its edge. `DEFAULT_IMPORT_SETTINGS.wrap`
in `src/engine/scene/importSettings.ts` is `"clamp"`, and `samplingOf` in `src/engine/render/materialResolution.ts` turns
it into the sampler that `MaterialTextures.sample` (`src/engine/render/babylon/materialTextures.ts`) puts on the texture.
One `MaterialTextures` cache, keyed by path and `TextureUse` (`color`, `graphColor`, `graphData`, `cutout@…`, `blend`),
serves every caller, so a sprite and a material map that read the same image share one `Texture` and one wrap mode.

**Where the setting is read today:**

| Use | Wrap today | What it needs |
| --- | --- | --- |
| Sprites, sprite lights, 2D materials (`sprites.ts`, `lights2D.ts`, `materials2D.ts`) | the sidecar's (clamp) | clamp: quads sample 0–1; a slice is a sub-rectangle, and `fill: "tile"` (0115) tiles with geometry, not UVs |
| UI images and 9-slices (`uiPainter.ts`) | the sidecar's (clamp) | clamp |
| Tilemaps (`plugins/tilemaps`) | the sidecar's (clamp) | clamp: tiles are atlas slices |
| Particles (`effectPlayer.ts`) | the sidecar's (clamp) | clamp: billboard quads and sheet frames |
| Material maps on meshes, colour and every other slot (`assetMaterials.ts`) | the sidecar's (clamp); a `tiling` other than 1×1 clones the texture and forces repeat (`tiledTexture`, `liveTextureTransforms.ts`) | repeat: authored mesh UVs routinely leave 0–1 |
| Imported models' textures (`engine/models`) | the sidecar's (clamp); the glTF loader reads the file's sampler (`gltf.ts`, default REPEAT) but the wrap is not carried into the surface, only the image path | repeat, as the file says |
| Shader graph textures (`graphLoader`) | the sidecar's (clamp) | repeat on a mesh material; clamp on a sprite target |
| Decals (`plugins/decals`) | the sidecar's (clamp); `uvScale` above 1 then smears the edge texels | repeat for a whole image; clamp for a slice |
| Line and trail renderers (`plugins/lines`, `textureMode`) | the sidecar's (clamp) | repeat for `"tile"`, clamp for `"stretch"` |
| Terrain layers, parallax maps, light cookies (0785, wrapped in the shader inside their atlas), sky, LUTs, IES, lightmaps, probes, water internals | set in code, never from the sidecar | unchanged |

**What broke.** A material map that clamps draws its edge texels stretched across every surface whose UVs leave 0–1,
silently. It has happened twice: the tech demo's eave decal and its bunting and rope lines (sidecars written by
`samples/techdemo/tools/village.mjs`), and the night city's road, sidewalks and facades (commit 472e7d7c8, sidecars
written by `samples/nightcity/tools/generate.mjs`). The same material with `tiling: [2, 2]` repeats, so the behaviour
also changes with a number that looks unrelated.

**Unity.** A texture's wrap mode is an import setting picked by its Texture Type: **Default** and **Normal map** import
as **Repeat**; **Sprite (2D and UI)**, Cursor and Lightmap as **Clamp**. New images get Default in a 3D project and
Sprite in a 2D one. A Line Renderer's Tile mode only tiles if the texture is set to Repeat. A Myco image has no type: the
same file can be a sprite in one scene and a material map in another.

## Decision

We will make the default wrap mode **automatic**, decided by how the image is read, and keep an explicit `wrap` in the
sidecar winning over it everywhere.

- **The setting.** `TextureWrap` gains `"auto"`, the new default in `DEFAULT_IMPORT_SETTINGS`. An absent `wrap` key means
  `"auto"`; `"clamp"`, `"repeat"` and `"mirror"` written in a sidecar are kept and win, per platform too (0115). The
  sidecar codec now writes an explicit `"clamp"` (it is no longer the default); format stays `myco.import@1`.
- **The rule, one function.** `samplingOf(settings, use)` resolves `"auto"` by the use's surface: **repeat** for a 3D
  surface (material maps in any slot, an imported model's textures, a shader graph on a mesh material, a decal drawing a
  whole image, a line or trail in `"tile"` mode); **clamp** for a quad (sprites, slices, sprite lights, 2D and sprite-graph
  materials, UI, tiles, particles, a decal drawing a slice, a line in `"stretch"` mode). `TextureUse` carries the surface
  (`surface` / `quad`), set by the caller that already knows which it is; `samplingSource` keys on it, so a changed sidecar
  still resamples.
- **One image, two uses.** The cache key includes the resolved wrap. An image read as a sprite and as a material map gets
  two `Texture` wrappers over one `InternalTexture` (as `tiledTexture` and `parallax.ts` already do): no second upload, no
  extra GPU memory. Babylon re-applies the wrap at bind on WebGL2; WebGPU uses one sampler per wrap.
- **Models.** An imported model's surface keeps the file's sampler wrap (glTF `wrapS`/`wrapT`; FBX and OBJ as three.js
  reports them) and uses it as that model's `"auto"`; the image's explicit sidecar wrap still wins.
- **Editor.** The Wrap Mode selector (`ImageImportSettings.tsx`) offers **Automatic** (first, default), Clamp, Repeat,
  Mirror, and under Automatic says "Repeats on 3D surfaces, clamps on sprites and UI."
- **Tiling.** `tiledTexture` stops forcing repeat: the clone takes the resolved wrap, so a material with `tiling` set and
  an explicit `"clamp"` clamps, as Unity's does.
- **Samples.** The tech demo's and night city's `wrap: "repeat"` sidecars stay (they now restate the default for those
  uses); their generators keep writing them.

## Alternatives considered

- **Global switch to repeat** (Unity's 3D default for every image). One line, but every sprite, UI image, tile and
  particle that touches its edge under linear filtering would bleed the opposite edge in: a visible one-texel seam on
  every 2D sample and atlas, the exact breakage 0040 avoided. Unity avoids it only because 2D images import as Sprite.
- **Keep clamp, warn in the editor when UVs leave 0–1.** Keeps today's behaviour and explains it, but the default stays
  wrong for the common 3D case, every 3D project pays a sidecar per tiling image, and the check needs mesh UV bounds per
  material slot (models, generated meshes, decals' `uvScale`, lines) and still misses runtime-built meshes and games
  never opened in the editor.
- **A Texture Type per image, as Unity** (`"default"` | `"sprite"` | …, defaulted by the project's 2D/3D template).
  Closest to Unity's mechanism, but one image used both ways must pick one and break the other, and a new setting
  reaches every importer, the editor and export. The use-based rule gives Unity's outcomes (Default repeats on
  surfaces, Sprite clamps on quads) without asking.

## Consequences

**Positive**
- 3D surfaces tile the way Unity users and glTF files expect; the two sample breakages could not have happened.
- 2D is unchanged: every quad use still clamps.
- `tiling` no longer changes the wrap behind the user's back; imported models honour their own samplers.
- An explicit choice in a sidecar still wins, so nothing a user set on purpose to repeat or mirror changes.

**Negative / costs**
- **Behaviour change for existing 3D content.** A material map with no sidecar `wrap` now repeats. A texture drawn once
  on UVs in 0–1 (a sign, a label) can pick up a half-texel of the opposite edge at its border under linear filtering and
  mips; the fix is an explicit `"clamp"`, as in Unity. Sidecars that meant clamp were never written (clamp was the
  default, so the codec omitted it) and can't be told apart from untouched ones.
- An image used both ways costs one extra `Texture` wrapper and, on WebGL2, a wrap re-set when draws alternate.
- Every caller of `MaterialTextures` has to say which surface it draws; a missed caller defaults to a surface use.
- 0040 is amended (its default changes); golden captures of 3D samples with clamped-by-default maps may shift.

## Deprecates

- `"clamp"` as the default image wrap (0040): replaced by `"auto"`. Sidecars are not migrated; absent means automatic.
- `tiledTexture` forcing `WRAP_ADDRESSMODE` on every tiled clone: it takes the resolved wrap instead.

## Open questions

- Whether FBX and OBJ give a usable per-texture wrap through three.js's loaders, or should just repeat.
- Whether particles drawn as meshes (mesh particles with a material) count as a surface use; the rule above says yes,
  billboards stay clamp.
- A later editor lint for an explicit `"clamp"` on a material map whose mesh UVs leave 0–1 (the warning of the rejected
  alternative, as a hint rather than the fix).

## References

- `src/engine/scene/importSettings.ts` (`DEFAULT_IMPORT_SETTINGS`, codec), `src/engine/render/materialResolution.ts`
  (`samplingOf`, `TextureUse`), `src/engine/render/babylon/materialTextures.ts`, `liveTextureTransforms.ts`, `parallax.ts`
- `src/engine/models/gltf.ts` (sampler wrap read and dropped), `src/engine/models/surfaces.ts`
- `samples/techdemo/tools/village.mjs`; commit 472e7d7c8 (`samples/nightcity/tools/generate.mjs`)
- Unity Manual, Texture Import Settings (Texture Type, Wrap Mode); Line Renderer (Texture Mode: Tile)
