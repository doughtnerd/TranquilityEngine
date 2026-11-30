# 0591. Model texture image sources live per image, and LOD worker failures reject

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0088, 0090, 0394, 0504, 0542

## Context

A wave 21 review of the model import pipeline (`engine/models/`) and the game player found four bugs:

- **Embedded images lost on cloned textures.** The loaders that never decode images (glTF's texture plugin, the headless OBJ/FBX handler) recorded each texture's image source in `texture.userData.mycoSource`. three.js clones a texture for a `KHR_texture_transform` or a `texCoord` above 0, and `Texture.copy` copies `userData` through JSON, so a GLB's embedded image bytes (a `Uint8Array`) became a plain object. The renderer couldn't decode it, and `encodeBakedModel` wrote broken offsets into the game build's `.mycomesh`.
- **Headless textures by a fixed extension list.** Headless (the export's bake), the blank texture loader was registered for `png|jpe?g|gif|webp|bmp|tga|tiff?|dds` only. FBXLoader and MTLLoader pick a texture's loader by its file name's extension, so a map naming `.exr`, `.avif`, `.psd` or no extension reached three's image loader, which needs a DOM, and the model failed to load. The headless loader also found a texture's project path through the URL-to-path map, which two files with one URL make ambiguous.
- **LOD worker failures hung model loads.** `lodGeneratorOver` listened only for replies. A worker whose module didn't load answers nothing, so every model load awaiting levels in the editor waited forever, and every later request went to the dead worker.
- **FBX emissive factor dropped.** `standardMaterial` rebuilt FBX/OBJ Phong materials as `MeshStandardMaterial` without `emissiveIntensity` (FBX `EmissiveFactor`) or `aoMap`.

## Decision

- **Image sources are recorded per image.** `engine/models/imageSources.ts` owns them: `setImageSource(texture, source | null)` and `imageSourceOf(texture)` (undefined when no loader recorded one), keyed in a `WeakMap` by three.js's `texture.source`, which clones share. `ImageSource` (`src`, `bytes?`, `path?`, `mimeType`) replaces `GltfImageSource`. `gltf.ts` and `parse.ts` write through it, `surfaces.ts` reads through it; nothing uses `userData.mycoSource`.
- **The headless blank loader takes every texture** (`addHandler(/(?:)/, …)`), and takes its project path from the lookup itself (`findTexture` in `parse.ts`: URL and path, or null when missing); the URL modifier (`textureUrl`) uses the same lookup.
- **A failed LOD port rejects what waits on it.** `LodPort` also takes `error` and `messageerror` listeners; `lodGeneratorOver` rejects every waiting request with "LOD generation's worker failed…" (the model then loads without levels and warns, as for any generation failure), and `workerLodGenerator` terminates a worker that fired `error` and starts a new one on the next request.
- **`standardMaterial` keeps `emissiveIntensity`, `aoMap` and `aoMapIntensity`.**
- The in-thread Draco decoder moves out of `gltf.ts` into `draco.ts` (`dracoDecoder()`), its own job with its own module state.

## Alternatives considered

- **Repair the JSON-copied bytes on read** (turn `{0: …, 1: …}` back into bytes). Treats the symptom, costs a copy per texture, and leaves every other clone path broken.
- **A registry keyed by texture.** Clones are new objects and would miss it; the image (`Source`) is the thing clones share.
- **A timeout on LOD requests.** Generation of a large mesh can take long; a timeout would either fire on real work or come far too late. The port's own failure events say exactly when nothing will answer.

## Consequences

**Positive**
- GLB textures with a texture transform or a second UV set draw and bake with their embedded images.
- Exports bake OBJ/FBX models whatever their textures' extensions; a missing texture draws white with its warning, as before.
- An editor whose LOD worker can't start loads models at full detail with a warning instead of never.
- FBX glow keeps its strength.

**Behaviour changed on purpose**
- Headless, a texture given as a `data:`/`blob:` URL no longer borrows the project path of a project file that happens to have the same URL.

**Negative / costs**
- None measurable: one `WeakMap` lookup per texture.

## Deprecates

`texture.userData.mycoSource` and the `GltfImageSource` type (removed).

## Open questions

- FBX sibling nodes with one name merge into one model node (FBXLoader doesn't make names unique; glTF's loader does). Paths would need per-bake unique names; left for a later record.
- An unnamed material's `Material N` can collide with a material the file names `Material N`; slots keyed by name (0089) then share a sidecar mapping.

## References

- `src/engine/models/imageSources.ts`, `parse.ts`, `surfaces.ts`, `gltf.ts`, `draco.ts`, `lod/workerGenerator.ts`.
- Tests: `tests/gltf.test.ts` (embedded image bytes on cloned textures), `tests/wavefrontModels.test.ts` (every texture extension headless), `lod/generate.test.ts` (worker failure rejects), `tests/models.test.ts` (FBX emissive factor).
