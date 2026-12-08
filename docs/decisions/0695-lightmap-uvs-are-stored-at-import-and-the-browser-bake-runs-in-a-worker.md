# 0695. Lightmap UVs are stored beside the model at import, and the browser editor bakes in a Web Worker

- **Status:** Accepted, amended 2026-12-07 at the owner's word (§6: only lightmapped models get stored lightmap UVs)
- **Date:** 2026-12-07
- **Deciders:** Chris Carlson
- **Supersedes:** 0690 in part (§2 "the export bakes inline"; §8 as built, "Running": "the wasm stepped tile by tile with
  yields (not a Worker)")
- **Related:** 0040, 0090, 0542, 0690

## Context

0690 §2 generates a second UV set with xatlas when a model's `lightmapUVs` is `auto` (the default). As built, the editor
generates it in the import worker and caches it in `.myco/lightmap-uv/`, which is git-ignored. Outside the editor nothing
kept it: the export ran xatlas again for every model while baking `.mycomesh` files, `tools/bake-lightmaps.mjs` ran it
inline, and a game loading a model from its file (no `.mycomesh`) got no UV2 at all. A committed lightmap bake is only
valid for the layout it was traced against, so every machine and every build had to regenerate the same layout and
trust that xatlas gives the same answer.

The Lighting panel's bake ran the single-threaded wasm core on the editor's page, stepped tile by tile with yields: the
page stayed alive, but every tile (and the denoise and finish step of a whole atlas) ran on the main thread. The tech
demo's bake (one 2048 × 1024 atlas, 256 samples, 4 bounces) takes about 70 minutes.

The owner, 2026-12-07: "Light map [UVs] should be able to be baked in editor, which unity is capable of (I think?). If
we need a worker thread to handle it async, we can figure something out." Unity generates lightmap UVs at import
("Generate Lightmap UVs") and its players never unwrap; its Progressive Lightmapper bakes in the background while the
editor stays usable.

## Decision

**1. The import stores what it decided beside the model.** Under `auto`, the editor's model import writes
`<model>.lightmapuv` (for `models/crate.glb`, `models/crate.glb.lightmapuv`), a project file committed with the model:
- **Content:** one entry per mesh, found by the mesh's cache key (`lightmapUvCacheKey`: positions, normals, own `uvs2`,
  triangles, whether textures read `uvs2`, the measures and the xatlas build). `kept` and `inUse` entries are a line of
  header; a `generated` entry holds the layout (u, v per new vertex, the old vertex each copies, the triangles) as three
  meshoptimizer-coded streams (lossless; `models/lightmapUv/stored.ts`, format `myco.lightmapuv@1`).
- **Size:** coding takes it to about 38% of the raw arrays. For the tech demo's 26 models it would be 7.3 MB (19.3 MB
  raw) beside 15.6 MB of `.glb`; the three lightmapped props are 161 KB of it.
- **When:** model loading (`models/parse.ts`) reads the stored file first; a mesh without a current entry is generated
  through the editor's host (import worker and `.myco/lightmap-uv/` cache, unchanged), and the host's new `store`
  writes the file again (`editor/lightmapUvStore.ts`), only into a project that can be saved and only when the bytes
  change. `keep` and `off` remove it. A read-only project (a sample in the browser) keeps the layout in the import cache.
- **Following the model:** like its `.meta.json` sidecar (0040), the file moves, is copied and is deleted with its model
  and isn't listed in the Assets panel or asset pickers (`importCompanionPaths`, `isImportCompanionPath` in
  `scene/importSettings.ts`).

**2. Outside the editor nothing unwraps in the normal case.**
- **A game** (no host) reads the stored file when it loads a model from its file. A mesh whose entry is stale keeps its
  own `uvs2` (so it can't be lightmapped) and the game warns once, naming the file and the meshes. A missing file says
  nothing: that model was never imported in a saved project. This matches Unity, whose player never unwraps.
- **The export** reads the stored file when it bakes `.mycomesh` (players keep reading UV2 from there, unchanged). It
  generates only for a mesh without a current entry, with one warning per model ("open the project in the editor to
  store them"), so an export from a project that was never opened in a writable editor still matches a committed
  lightmap bake. Unity's build re-imports a stale asset the same way.
- **`tools/bake-lightmaps.mjs`** keeps its inline host; it reads stored files where they exist.

**3. The bake's input hash doesn't change.** A mesh's version stays its file's size (0690 §8), so a stored file appearing
or changing doesn't make a committed bake out of date; the layout in it is the one the bake traced (same key, same
xatlas build). The tech demo's committed bake still reads `current` (`node tools/bake-lightmaps.mjs samples/techdemo
--status`, hash `78b4eedd7aa27051`).

**4. The browser editor's bake runs in a Web Worker.** `loadBakeCore()` (`plugins/lightmaps/editor/bakeCore.ts`) picks:
- **Desktop editor:** the native core through the Tauri commands, unchanged (threaded with rayon; the page only awaits
  IPC).
- **Browser editor:** a `BakeCore` that forwards to one module Worker (`bakeWorker.ts`) running the wasm core
  (`bakeWorkerCore.ts`: `bakeCoreOver` on the page, `serveBakeCore` in the worker). Scenes are copied in, results
  transferred back, progress comes per tile, and aborting the caller's signal sends a cancel that the worker hears at
  its next tile. One worker serves the session (the wasm compiles once); a worker that fails fails its running bakes and
  is replaced on the next one. The Lighting panel's progress, Cancel and messages are unchanged.
- **Node** (tests, the headless tool): the wasm core inline, as before.

**5. Wasm threads stay a follow-up.** They need a `+atomics` build of std (nightly), `wasm-bindgen-rayon`, and a
cross-origin-isolated editor page (COOP/COEP, 0156), which the browser editor doesn't serve today. Several workers each
baking a share of an atlas's tiles would need the core to merge tile results before its finish step (denoise, seams,
dilation), which `lb_core::packed` doesn't offer yet. Neither is cheap; both are recorded in 0690's open question.

**6. As amended 2026-12-07 at the owner's word: only lightmapped models get lightmap UVs.** ("Only generate lightmap
UVs for lightmapped models.") This replaces "When" in §1 and the export's rule in §2:
- **Lightmapped model:** one a renderer with `contributeGI` uses (in a scene or prefab, overrides included). Loading a
  model never generates its UVs on its own, in the editor either.
- **When they're generated and stored:** `storeLightmapUvs(ref)` (`scene/models.ts`, through the model importer and the
  same host, import worker and cache) generates the model's layout and writes `<model>.lightmapuv`; the model then loads
  again with it (the stored file's URL is part of the model cache's identity). Three callers:
  - **Inspector:** a MeshRenderer section (`plugins/lightmaps/editor/MeshRendererLightmapSection.tsx`) runs it when a
    selected renderer is lightmapped (`contributeGI` turned on, or its mesh changed while on) and shows the file's state
    ("Generating…", stored, skinned, `keep`/`off`, read-only project).
  - **Bake start:** the Lighting panel's bake first runs it for every model its lightmapped renderers use (covers
    prefabs, multi-selection and edits made outside the Inspector), as a "Lightmap UVs: model i of n" progress phase
    (stage `uvs`); a model that fails is listed in the bake's problems.
  - **Headless:** `node tools/bake-lightmaps.mjs <project> --uvs` stores them for the scene's lightmapped models (and
    their LICENSES.md rows) without baking.
- **A stored file marks the model as lightmapped.** When it's stale (the model or the xatlas build changed), the editor
  generates and stores it again as the model loads; **the export** generates only for a model whose stored file is stale
  (one warning per model). No file means not lightmapped: the export bakes the model as it is, and a game says nothing.
- **When the last use goes away** the file stays (Unity keeps a model's generated UVs while its "Generate Lightmap UVs"
  box is ticked, whether or not a scene lightmaps it). Nothing scans the project to prune; setting the model's
  `lightmapUVs` to `keep` or `off` removes it.
- **`lightmapUVs` keeps its meaning:** it decides what the UVs are when they're generated (`auto`: kept if usable, else
  xatlas; `keep`; `off`), not whether a model is lightmapped.
- **The tech demo** commits the stored files of its three lightmapped props (`Barrel_01`, `wicker_basket_01`,
  `wooden_crate_01`; 161 KB), written by `--uvs`; its committed bake still reads `current` (hash `78b4eedd7aa27051`).

## Alternatives considered

- **Commit the editor's cache (`.myco/lightmap-uv/`).** Already the data, but keyed by content hash in a hidden folder:
  entries would never be cleaned up, and nothing ties a file to its model when it moves or is deleted.
- **Put the layout in the `.meta.json` sidecar.** One file per model, but megabytes of base64 in a JSON file people
  diff and edit, and writing it changes the sidecar value, which reloads the model.
- **Commit `.mycomesh` beside each model.** Players and the export already use one, but it holds every stream as floats
  (about 4× the `.glb`, ADR 0090 and tech demo M10a), which is the cost being avoided.
- **The game unwraps at load when the stored file is missing.** Works everywhere, but puts xatlas (173 KB wasm and
  seconds to minutes per scan) into players, and the layout could drift from the committed bake.
- **The export refuses to generate.** Unity-strict, but an export of a project never opened in a writable editor would
  silently lose lightmaps against its committed bake.

## Consequences

**Positive**
- A committed bake and the layout it was traced against travel together; no player or build unwraps them again.
- Exports skip xatlas for imported models (the tech demo's big scans took 20–85 s each to unwrap).
- The browser editor stays responsive during a bake: the main thread only builds the scene, packs it and encodes PNGs.

**Negative / costs**
- Opening a writable project in the editor added `.lightmapuv` files next to every `auto` model, including ones that are
  never lightmapped (`auto` is the default). Since §6 only lightmapped models get one; a new xatlas build or a changed
  model rewrites them, and a file outlives the model's last lightmapped renderer until `keep` or `off`.
- A model made lightmapped outside the editor (a scene edited by hand) has no stored file until the editor's Inspector
  or a bake sees it, so its export doesn't generate UVs for it and it can't use a committed bake.
- The export still copies `.lightmapuv` files into a build beside the `.mycomesh` that already holds the layout.
- The bake scene is copied to the worker (one extra copy of the triangle buffers).

## Deprecates

0690 §2's "the export bakes inline" for models with a current stored file, and §8's main-thread wasm bake in the browser
editor. The `.myco/lightmap-uv/` cache stays as the editor's import cache.

## Open questions

- Wasm threads and multi-worker bakes (above).
- Leaving `.lightmapuv` files out of exports whose models baked to `.mycomesh`.
- Pruning a `.lightmapuv` whose model no lightmapped renderer uses any more (§6 keeps it).

## References

- `src/engine/models/lightmapUv/stored.ts`, `src/engine/models/parse.ts` (`withLightmapUvs`, `bakeLightmapUvHost`),
  `src/engine/models/lightmapUv/cache.ts` (`LightmapUvHost.store`), `src/editor/lightmapUvStore.ts`,
  `src/engine/scene/importSettings.ts` (`importCompanionPaths`), `src/editor/projects.ts`
- `src/plugins/lightmaps/editor/bakeCore.ts`, `bakeWorkerCore.ts`, `bakeWorker.ts`
- §6: `src/engine/scene/models.ts` (`storeLightmapUvs`), `src/engine/models/parse.ts` (`storeModelLightmapUvs`),
  `src/plugins/lightmaps/editor/bake.ts` (stage `uvs`), `MeshRendererLightmapSection.tsx`, `tools/bake-lightmaps.mjs --uvs`
- Unity Manual: "Generating lightmap UVs", "Progressive Lightmapper"; meshoptimizer vertex and index codecs
- `docs/design/lightmaps/build-log.md` (sizes)
