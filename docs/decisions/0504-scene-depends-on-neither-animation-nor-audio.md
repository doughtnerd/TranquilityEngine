# 0504. The scene depends on neither animation nor audio: model import is its own domain, and kinds own their sidecar sections

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0088: the three.js loaders now live in `engine/models/`)
- **Related:** 0040, 0044, 0075, 0081, 0082, 0088, 0090, 0118, 0342, 0351, 0360, 0371

## Context

`src/engine/scene` is the engine's most depended-on domain (13 sibling folders import it) but it imported two less
stable ones: scene→animation (17 file edges) and scene→audio (5), while animation and audio both import scene
(animation→scene 11), so each pair was a cycle. The edges came from two places:

- the model import pipeline inside `scene/models.ts` (1648 lines: model data and its cache, three.js loaders,
  baking, materials, skeletons, skins, takes, clip finishing, sub-assets), `scene/gltf.ts` and `scene/bakedModel.ts`,
  which use `animation/import/*`, `animSource`, `tracks` and `shared`;
- `scene/importSettings.ts`, the one sidecar codec, which parsed and wrote the `sample`, `encoding`, `generated`
  (audio), `animation`, `flipbooks` and slice `skin` (animation) blocks itself by importing each kind's codec.

`engine/nav/geometry.ts` imports `loadMeshes`, `meshesIfLoaded` and `meshTriangles` from `scene/models` and is frozen,
so those must stay there.

## Decision

**Model import is a domain of its own, `engine/models/`, behind a port the scene owns.**

- `scene/models.ts` keeps what the scene, renderers, physics and navigation read: the renderer-neutral model data
  (`MeshData`, `SurfaceInfo`, `TextureInfo`, `ModelMesh`, `ModelNode`, `ModelData`…), the per-path cache and its
  queries (`loadModel`, `meshesIfLoaded`, `loadMeshes`, `modelIfLoaded`, variants, node space, built-in meshes,
  `meshTriangles`, `modelTreeIfLoaded`, material slots). It reads files through
  ```ts
  interface ModelImporter {
    load(path: string, url: string, settings: ImportSettings): Promise<ModelData>;
    dispose(data: ModelData): void;
  }
  function setModelImporter(next: ModelImporter | null): void;
  ```
  Without an importer `loadModel` rejects with a message naming `engine/models`. It imports neither three.js nor
  animation.
- `engine/models/` (depends on scene, core and animation) is the pipeline, split by responsibility: `parse.ts` (baked
  copy or loaders, `bakeModelFile`), `bake.ts` (three.js scene → model data), `surfaces.ts` (materials), `rig.ts`
  (skeleton, skins, morphs, tangents, takes), `names.ts`, `animation.ts` (clips, bone map, sub-assets), `three.ts`
  (lazy three.js, warnings), and the formats `gltf.ts`, `wavefront.ts`, `bakedModel.ts` (with `vendor/`). `models/install.ts`
  installs it as the importer (so does importing `engine/models`); `engine/index.ts` (so anything importing `myco`)
  and `engine/launch.ts` import `install.ts`. Its declarations are empty, so the public declarations still reach no
  three.js type (0010, checked by `myco.test.ts`); importing `engine/models` itself from `engine/index.ts` would carry
  the pipeline's three.js types into them.
- The pipeline's extra fields (a mesh's three.js `geometry` and `materials`, `skin`, `morphTargets`; a model's
  `animation`, type `ModelAnimation`) are declared in `models/types.ts` by merging into scene's `ModelMesh` and
  `ModelData`, beside the code that makes them.
- **0088 amended:** three.js (its OBJ, MTL, FBX and glTF loaders, the meshopt decoder) is imported only in
  `engine/models/`, as types until a file is parsed (0082); `scene/models.ts` and `scene/builtinMeshes.ts` import none.

**Each kind owns its sidecar section; the sidecar format owns where it sits.**

- `scene/importSettings.ts` still defines `myco.import@1`: every key, its order in the file and in parsing, and each
  section's default. For the six kind sections it holds no codec. A kind declares its section's type by merging into
  `ImportSectionTypes` and registers a codec:
  ```ts
  interface ImportSectionCodec<K> {
    parse(raw: unknown, where: string, problems: string[], settings: Readonly<ImportSettings>): ImportSectionValue<K> | null;
    toJson(value: ImportSectionValue<K>): unknown;
  }
  function registerImportSection<K extends ImportSectionKey>(key: K, codec: ImportSectionCodec<K>): void;
  ```
  `ImportSettings.sample` is `ImportSectionValue<"sample"> | null` and so on; the field names are unchanged.
- The codecs register in the kinds' own modules: `audio/sample/format.ts` (`sample`), `audio/encoding/format.ts`
  (`encoding`), `audio/generators/provenance.ts` (`generated`), `animation/import/clips.ts` (`animation`),
  `animation/sprites/sidecar.ts` (`flipbooks`, with its check for slices the image lacks, and slice `skin`).
  `engine/importSections.ts` imports all five; `engine/index.ts`, `engine/launch.ts`, the Studio and the export CLI
  import it.
- A section whose kind hasn't registered is kept as written (a clone of its JSON) and written back unchanged, so no
  program loses a section it doesn't know. `Assets.importSettings` parses its cached sidecars again when a codec
  registers (`importSectionsVersion`).

Saved sidecars are byte-identical: keys, order, defaults and each section's writer are what they were.

## Alternatives considered

- **Move `importSettings.ts` out of the scene.** `Assets.importSettings` (public, in scene) must return parsed
  settings, and audio and animation import the file's platform and slice types, so the cycle would only move.
- **Keep type-only imports of the section types in scene.** Still scene→animation/audio edges, and the codecs would
  have to be injected anyway.
- **Move all of `models.ts` to `engine/models/`.** Navigation (frozen) imports `scene/models`; a re-export there would
  make scene depend on the pipeline.

## Consequences

**Positive**
- scene→animation 17 → 0 file edges, scene→audio 5 → 0; the scene↔animation and scene↔audio cycles are gone.
  The pipeline's dependencies point at scene (stable) and animation.
- `models.ts` (1648 lines) became focused modules (the largest new one, `rig.ts`, 343 lines); `gltf.ts` uses the
  shared lazy three.js loader instead of its own.

**Negative / costs**
- Two registrations happen on import (the model importer, the section codecs); an entry point that loads models or
  reads kind sections must import `engine/models` / `engine/importSections` (`myco`, the launch, the Studio and the export CLI do).
  Without them, models reject with a clear message and sections are carried through unparsed.
- In the public declarations a section's type resolves only where its kind's declarations are reachable; elsewhere
  it reads `unknown`.
- `ModelMesh.materials` is now optional (built-in and baked meshes never had any; they carried `[]`), and a mesh in
  node space now keeps a reference to its model-space three.js geometry (nothing outside the pipeline reads it).

## Deprecates

Nothing public. Moved: `scene/gltf.ts`, `scene/bakedModel.ts`, `scene/wavefront.ts`, `scene/vendor/` →
`engine/models/`; `bakeMeshes`, `BakeOptions`, `bakeModelFile`, `ModelAnimation`, the sub-asset helpers
(`SKELETON_SUB_ASSET`, `CLIP_SUB_ASSET_PREFIX`, `modelSubAssetKinds`, `modelSubAssets`, `modelSubAssetsIfLoaded`,
`loadModelSubAsset`, `ModelSubAsset`) → `engine/models` (index).

## As built

- File edges (wave 8 dependency map, `src/` without tests): scene→animation 17 → 0, scene→audio 5 → 0,
  scene→models 0; models→scene 15, models→animation 19; animation→scene 11 → 13 and audio→scene up by the
  `registerImportSection` imports (toward the stable domain). The scene↔localisation pair is left: scene's one edge
  is `Assets.ts` → `localisation/variants.ts`, a leaf with no imports of its own.
- The Vitest setup (`plugins/testSetup.ts`) imports `engine/models/install` and `engine/importSections`, as the game launch
  does, so test files start with both installed.
- `ImportSettings`' field names, `Assets.importSettings` and every `myco` export are unchanged (`myco.exports.txt`
  untouched).
