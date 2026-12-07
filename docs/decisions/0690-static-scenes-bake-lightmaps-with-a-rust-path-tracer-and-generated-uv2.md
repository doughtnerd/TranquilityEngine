# 0690. Static scenes bake lightmaps with an engine-owned Rust path tracer, into a generated second UV set

- **Status:** Accepted
- **Date:** 2026-12-07
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0054, 0109, 0110, 0222, 0542, 0543, 0544, 0686, 0687, 0688

## Context

Indirect light today comes from the environment, reflection probes (0054, 0110) and light probe volumes (0687), with
SSGI on top on High and Ultra. Probe volumes store L1 irradiance every 2 m, so light can't change faster than that grid:
a doorway, a shelf's underside or the gap behind a crate gets the light of the nearest probes, and SSGI only fills in
what's on screen. 0687 left lightmaps open as "highest quality for static scenes"; the owner put baked lighting off on
2026-11-06 and asked for this record on 2026-12-07.

HDRP and Unreal both bake lightmaps for static geometry (HDRP's Progressive Lightmapper, Unreal's GPU Lightmass). What
that takes:

- **A second UV set without overlaps.** Model data already carries `uvs2` (`scene/models.ts`), but imported models rarely
  bring one that's usable, and built-in shapes have none.
- **A ray tracer.** WebGPU has no hardware ray tracing, but a bake is offline: what matters is rays per second over
  seconds or minutes, not per frame.
- **Somewhere to store it.** HDR textures plus, for each renderer, which atlas and where in it.
- **A shader point.** 0687 added the `irradiance` point to `pbrInjection.ts`, which replaces the environment's diffuse
  irradiance. Probe volumes already use it (`probeVolumePlugin.ts`).

The engine already runs its heavy pure work in Rust cores (audio 0157, animation 0370, visibility 0543, navigation
0065), built to wasm and tested with `cargo test`. The desktop editor is a Tauri app with a Rust side.

## Decision

**1. What bakes.** A mesh bakes when its `MeshRenderer` has `contributeGI` on (new, default off) and it doesn't move at
runtime. The bake checks this: a baked renderer whose node moves gets a warning and falls back to the probes.
`lightmapScale` (1) scales its share of texels. Each `Light` gets `bakeMode: "realtime" | "mixed" | "baked"` (default
`realtime`):
- **`realtime`:** not in the bake.
- **`mixed`:** its bounced light is baked. Its direct light and shadows stay real-time, as today. This is Unity's Baked
  Indirect.
- **`baked`:** direct and bounced light are baked, including soft shadows from `lightSize`/`sourceRadius` (0688).
  Lightmapped meshes skip it at runtime; dynamic meshes get it only through the probe volumes.
- The environment and sky (0112, 0114) and emissive materials always contribute.

**2. Second UV set at import.** Models gain an import setting `lightmapUVs: "auto" | "keep" | "off"`.
- **`auto`, the default:** keep the model's own `uvs2` if it has no overlaps and enough padding, otherwise generate one.
- **Generation:** xatlas, through a maintained npm wasm build, run in the import worker beside meshoptimizer (0542). It
  follows the per-submesh stream remap that LOD generation already does, and the result is cached on disk the same way.
- **LOD levels** share LOD0's UV2, carried through `meshopt` simplification's attribute remap. This keeps the lightmap
  the same across dithered crossfades.
- **Built-in shapes** (`builtin:cube` …) get a UV2 written by hand.
- **Storage:** `.mycomesh` moves to v6 with the stream. v5 files load without it, and a bake asks to re-import them.
- **Code:** `models/lightmapUv/`, renderer-neutral.
- **As built (2026-12-07, L2):**
  - *Library:* npm `xatlas-wasm` 0.2.0 (MIT, xatlas © Jonathan Young, MIT; published 2026-11-09). About 50 KB of JS
    and a 173 KB `xatlas.wasm` fetched on first use; it runs unchanged in Node (tests, export) and module workers, and
    exposes `padding`, `resolution` and `texelsPerUnit`. Not chosen: `xatlas-three` (depends on three.js),
    `xatlasjs` (2024, comlink), `xatlas-web` (2022). Only `lightmapUv/xatlas.ts` imports it; the dev server serves it
    unbundled (`optimizeDeps.exclude`), since it finds its wasm beside its own module.
  - *Measures:* UVs are xatlas's texels over its atlas's larger side, in [0, 1] with square texels. Generation leaves
    2 texels around each chart at a 512 reference (about 4 between charts). `auto` keeps the model's own `uvs2` when
    every used coordinate is in [0, 1], no two triangles overlap and charts are at least 2 texels apart at 512
    (`lightmapUv/check.ts`, a grid-binned pure checker; a chart is triangles joined by a corner with the same UV and
    position).
  - *`uvs2` is also glTF `TEXCOORD_1`*, which textures may read. When one does and the model's own set can't hold a
    lightmap, `auto` leaves it alone with a warning (that mesh can't be lightmapped), rather than break the texture.
  - *Skinned and morphed meshes are skipped:* they deform, and their renderer has no `contributeGI`. The stream
    remap still covers skin and morph streams (tested).
  - *LOD levels:* generation runs before LOD generation, so every level indexes LOD0's vertices and their UV2; the
    simplifier now weights `uvs2` like `uvs` (LOD cache generator version 4). No level triangle crosses a chart seam,
    but coarse levels can fold a few triangles over inside a chart (11 pairs of 2,256 triangles at LOD2 of a dense
    sphere; the simplifier bounds attribute error, not UV flips). Left open.
  - *Storage:* `.mycomesh` v6 has v5's layout: the version says its `uvs2` went through `lightmapUVs`, and the settings
    name it (compared only for v6). A v5 file loads as it is under any setting. The editor runs generation in the
    LOD worker (one worker, two request kinds) and caches in `.myco/lightmap-uv/`, keyed by positions, normals, own
    `uvs2`, triangles, whether textures read `uvs2`, the setting, the measures and the xatlas build; an entry holds only
    the gather table and the layout. Games never generate; the export bakes inline.
  - *Built-in shapes:* cube faces in a 3 × 2 grid of square cells; sphere and capsule latitude-longitude (without the
    poles' half-segment offset); cylinder caps side by side under the unrolled side at one texel density; plane and
    quad the whole square. Each chart is inset 2 texels at 512.

**3. The baker is a Rust core, `native/lightbake/`.**
- **What it does:** builds a BVH (SAH, binned) over the static triangles, puts texels on the surface (positions and
  normals rasterised into UV2, with conservative coverage so thin geometry isn't missed), and path-traces from each
  texel: cosine-weighted, `bounces` deep, next-event estimation towards each baked light, the environment as the miss.
  Alpha-tested materials are traced with their cutout.
- **Denoising:** in the core, an edge-aware À-trous filter guided by normal, position and albedo. Seams are stitched by
  matching texels along shared UV2 edges.
- **Dilation:** padding texels take the colour of nearby covered texels, so bilinear filtering doesn't bleed black.
- **Two builds of one crate:**
  - *Native in the Tauri shell* (a Tauri command, threaded with rayon). This is the desktop editor's path.
  - *wasm* for the browser editor, with wasm threads where the page is cross-origin isolated (0156) and one thread
    otherwise.
- **Interface:** the editor hands the core flat buffers (triangles, UV2, material albedo and emission sampled per
  texel, lights, a prefiltered environment). The core returns texels. It never sees Babylon or scene files.
- **Progress:** reported per tile; the bake can be cancelled.
- **As built (L1, 2026-12-07):**
  - *One format for both builds.* The editor packs the flat buffers into one scene blob and gets one atlas result
    blob back, the same for the wasm module and the Tauri commands (`lb_core::packed`; `lb_core::scene` documents each
    buffer, `src/plugins/lightmaps/editor/bakeCore.ts` the same in TypeScript). Tauri commands: `lightbake_load_scene`
    (raw body), `lightbake_bake_atlas`, `lightbake_bake_probes`, `lightbake_cancel`, `lightbake_free_scene`.
  - *Units.* Results are irradiance over π (what a white Lambertian surface reflects), the quantity the `irradiance`
    point and `probeVolume/sh.ts` hold. Lights follow the engine's falloff (glTF range window, Babylon's spot cone).
  - *Materials.* A per-triangle index into a material table (albedo, alpha, emission, alpha cutoff, two-sided) times an
    optional vertex colour; per atlas, optional albedo and emission texels (the meta pass) that rays hitting that
    atlas read at the hit's UV2. That is what "sampled per texel" became.
  - *Environment.* An equirectangular radiance map of any size (1 × 1 is a uniform sky), sampled bilinearly as the
    miss, rather than SH, so a sun-lit sky's gradient bounces as it is. The editor prefilters it.
  - *Texels inside geometry.* A texel whose rays hit back faces more than half the time is dropped and filled by
    dilation (Unity's backface tolerance); its mask says so. Border texels are inset a little from chart edges so
    they don't start rays on a neighbouring face's plane.
  - *Denoise and seams.* The À-trous filter also has SVGF's luminance term, scaled by each texel's variance from its
    own samples, so shadow edges on flat surfaces survive. Seams average the bilinear footprints on both sides along
    the shared edge (two passes), not a least-squares solve.
  - *Directional.* The core returns each texel's luminance-weighted mean light direction (length = how directional);
    encoding it is `render/lightmaps/`'s.
  - *The wasm build is single-threaded.* wasm threads need an atomics build of std, `wasm-bindgen-rayon` and a
    cross-origin-isolated editor; not built. Parallel browser bakes would need the tile results of several workers
    merged before the finish step, which the boundary doesn't offer yet. Open.

**4. Probe volumes bake with the same tracer.** When a lightmap bake runs, each `LightProbeVolume` with
`refresh: "baked"` is filled by tracing from its probes, so dynamic objects get the same light as the static ones. This
replaces 0687's cube-capture bake for `baked` volumes. `onLoad` volumes keep the cube capture, since a bake can't run
in an exported game. Validity comes from the same rays (the share that hit back faces).
- **As built (L5, 2026-12-07):** the Lighting panel's Bake traces every enabled `baked` volume under the scene after the
  atlases, with the scene's `samples` and `bounces` (not the volume's own `bounces`, which stays the cube capture's),
  writes the `.lpv` where the cube bake would (`probeVolume/files.ts`'s `probeVolumeBakePath`, now shared by both) and
  points `bakedData` at it. The volume Inspector's "Bake light probes" (cube capture) is still there.
- **Mixed lights in probes:** a `mixed` light lights dynamic objects in real time, so probes get only its bounces, like
  lightmap texels (below, §8).

**5. Settings.** In scene settings (the Inspector's scene page, beside `preload`), a Lightmapping section:

| Setting | Default |
|---|---|
| `texelsPerUnit` | 20 |
| `maxAtlasSize` | 2048 |
| `samples` | 256 |
| `bounces` | 3 |
| `directional` | on |
| `denoise` | on |
| `filtering` | bilinear |

With `directional` on, a second texture stores each texel's dominant light direction (Unity's directional lightmaps,
Enlighten's model), so normal maps still shade baked light.

**6. Files.** Everything goes under `<scene>.lightmaps/`, which the scene doesn't embed (so baking doesn't dirty the
scene):
- `lightmaps.json` (`myco.lightmaps@1`): for each node id, an atlas index and scale-offset; the settings and a hash of
  the inputs used.
- `light-N.png`: RGBD-encoded 8-bit, which Babylon decodes natively (encode through `rgbdEncode.ts`).
- `dir-N.png`, when directional.

The asset kind is `lightmaps`. A scene whose inputs no longer match the hash (moved geometry, changed lights) still
loads its lightmaps, and the editor shows "Lighting is out of date".
- **As built (M8 of the tech demo, 2026-12-07): atlas `scale`.** RGBD holds at most 255, and a scene lit in physical
  units (ADR 0686: a sun of 12,000 lux, lamps in lumen) bakes irradiance over π in the thousands: the tech demo's first
  bake clipped at 255 in over half its lit texels. An atlas entry now has an optional `scale` (absent: 1): the bake
  divides the atlas by the smallest power of two that brings its brightest channel under 255 (`rgbd.ts`
  `rgbdScaleFor`), and the runtime multiplies it back (`MYCO_LIGHTMAP_SCALE`, a per-atlas define of the lightmap
  plugin, so it is per mesh with no uniform). Additive: the format stays `myco.lightmaps@1`, older files read as
  scale 1. Precision is still relative to each texel's brightest channel, with an absolute floor of about
  `scale / 2000` for dim texels of a bright atlas. The warm-up still warms only scale-1 variants, and the Lighting
  panel's atlas preview shows the stored values (not times `scale`).

**7. Runtime.** A Myco material plugin on lit, physical and lit-graph materials uses the `irradiance` point:
- With a lightmap, the environment's diffuse irradiance (and the probe volumes' irradiance) is replaced by the lightmap
  sampled at UV2. With `directional` on, it's reconstructed with the surface normal.
- Specular stays with reflection probes and SSR. Reflection probes capture after the lightmaps load, so their cubes
  hold baked light.
- `mixed` lights draw their direct light as today. `baked` lights are left out of lightmapped meshes' light lists
  (Babylon's `excludedMeshes`, or an include mask on the clustered container).
- Auto-instanced batches (0544) carry the scale-offset as a per-instance `vec4` attribute, and the atlas index joins the
  batch key.
- SSGI keeps running on top. With lightmaps it adds only what changed on screen since the bake.
- The draw key gains `lightmapped`. The warm-up (0080) warms the lightmapped variants a scene names.
- **As built (L3/L4, 2026-12-07), §1 and §5–7:**
  - *Baked lights (§1, §7).* Not per-mesh `excludedMeshes` or a clustered include mask: once any renderer in the World
    draws with a lightmap, a `baked` Light lights nothing at runtime (zero intensity, `lighting.ts`). That matches §1
    (dynamic meshes get baked light only through the probe volumes) and works the same for clustered lights. Before a
    bake (nothing lightmapped) it lights as a real-time light. `WorldLightmaps.active` counts this frame and the last,
    so the order of the mesh and lighting features in a frame doesn't matter.
  - *Moved renderers (§1).* Checked at runtime, not only by the bake: a lightmapped renderer keeps its world matrix
    from its first lightmapped frame; if it changes, it warns once and draws without its lightmap (probes and
    environment) until a new bake is read (`render/lightmaps/worldLightmaps.ts`).
  - *Settings (§5).* Stored as `settings.lightmapping` in the scene file, only the keys that differ from the defaults
    (`render/lightmaps/settings.ts`). `filtering` is `"bilinear" | "point"`; `maxAtlasSize` snaps to a power of two in
    [32, 8192]. The bake copies the settings it used into `lightmaps.json`, and the runtime reads `filtering` from
    there, not from the scene.
  - *Keys and entries (§6).* A renderer's key is its node ids from just below its scene node down to it, joined by `/`
    (`lightmapNodeKey`), so nested-scene instances and children key uniquely. An entry is either one placement
    (`{ atlas, scaleOffset }`, every model mesh of the renderer shares it) or `{ meshes: [placement | null, …] }`, one per
    model mesh. `scaleOffset` is `[sx, sy, ox, oy]`: atlas UV = UV2 × (sx, sy) + (ox, oy), with v = 0 at the PNG's top
    row (textures load with `invertY: false`).
  - *RGBD (§6).* `rgbdEncode.ts` isn't used: the CPU encoder is `render/lightmaps/rgbd.ts`, which matches Babylon's
    `toRGBD`/`fromRGBD` (approximate gamma 2.2, as the engine doesn't set `useExactSrgbConversions`), and the shader
    decodes it in the plugin, not through Babylon's texture-level RGBD flag. `dir-N.png` stores the direction as
    `rgb = d × 0.5 + 0.5` and in alpha the rebalancing weight `w = dot(N, d) × 0.5 + 0.5` (with N the baked surface
    normal), so the shading rule `E × (dot(n, d) × 0.5 + 0.5) / max(w, 1e-4)` gives back E exactly for the baked normal
    (`render/lightmaps/directional.ts`).
  - *The plugin (§7).* `render/babylon/lightmapPlugin.ts`, priority 206, added on demand to a PBR material the first
    time a lightmapped batch draws it. Per-mesh atlas textures bind in `hardBindForSubMesh` (Babylon skips
    `bindForSubMesh` for a second mesh of the same material and effect). The `irradiance` point is inside Babylon's
    `#ifdef REFLECTION`, so a lightmap draws only where the material has an environment (every engine material does).
    The probe volumes' replacement there is now guarded by `!defined(MYCO_LIGHTMAP)`, so plugin order doesn't matter.
    Only PBR materials lightmap (`canLightmap`); a mesh without UV2 compiles none of it and draws as before.
  - *Batches (§7).* The atlas joins the batch key (`DrawKey.lightmap`); the per-instance `vec4` is `mycoLightmapST`, as
    an instanced buffer (auto instances, and an `off` mesh drawn as one instance of itself) or a thin-instance buffer
    beside the matrices (thin batches and their per-pass sources).
  - *Warm-up (§7).* The warm key's field is `lightmapped: "flat" | "directional"`; the warm-up draws placeholder 1 × 1
    atlases (`WARM_LIGHTMAP_ATLASES`), since the variant depends only on whether there's a direction texture.
  - *Reloading.* Any asset change under a `.lightmaps/` folder makes every World read its bake again;
    `_reloadLightmaps()` does the same for the editor after a bake writes files no asset source reports.

**8. Editor and code.**
- **Plugin `myco.lightmaps`:** the Lighting panel (settings, **Bake**, progress, cancel, Clear, out-of-date state,
  per-atlas preview), the asset kind, and a texel-density and atlas debug view (a draw mode like 0542's LOD colouring).
- **Core changes:** the `MeshRenderer` and `Light` fields, UV2 import, the material plugin.
- **Renderer-neutral rules in `render/lightmaps/`:** the format, packing each renderer's charts into atlases by
  `texelsPerUnit × lightmapScale × surface area`, the input hash, and directional encode/decode. All unit-tested.
- **As built (L5, 2026-12-07):**
  - *Plugin.* `src/plugins/lightmaps/`: an empty runtime half (drawing a bake is the renderer core's, so games read
    `<scene>.lightmaps/` with or without the plugin) and the editor half: the Lighting panel (`lighting`, on demand,
    beside the Inspector; also opened by opening a `lightmaps.json`) and the asset kind. The orchestration is
    `editor/bake.ts` (no UI; `bakeLightmaps`, `clearLightmaps`, `lightmapStatus`), the scene reading and input hash
    `editor/sceneInputs.ts`, the sky `editor/environmentMap.ts`.
  - *Settings live in the panel*, not the Inspector's scene page: the SDK gained `editor.scene.writeSetting(key,
    value, label)` (a `SetSceneSetting` command, one undo step through the edit gate) for a plugin's own scene settings.
  - *Asset kind.* `lightmaps` is `.lightmaps/lightmaps.json`: an asset kind ending with a `/` in it now names a file in a
    kind of folder, matched whole (`assetKindLookup.ts`), so another `lightmaps.json` stays plain JSON.
  - *Mixed lights (§1).* The core had no direct/indirect split: light float 19 is now 1 for a `mixed` light, which the
    tracer leaves out of the direct light at texels and probes and keeps where paths reflect (`cargo test`:
    `a_bounces_only_light_*`). A lone plane under a mixed light bakes dark.
  - *Materials.* Constant colours only: the renderer's material asset (colour, emission × intensity, mask cutoff,
    two-sided), else the model's own surface. Textures aren't averaged, vertex colours aren't passed, and no per-atlas
    albedo texels (the meta pass) are made. Ambient lights and IES profiles aren't traced.
  - *Environment.* A 64 × 32 equirect made on the CPU: no map → the studio room (`render/studioRoom.ts`, now shared with
    the Babylon studio cube); a sky asset → its gradient exactly, or for `atmosphere` mode an approximation (zenith to
    horizon blue scaled by the sun, ground colour below), without the sun (its driven Light is real-time); other maps
    (`.hdr`, `.env`, cubemaps) aren't decoded yet and the studio room stands in, with a note. Times `intensity`, turned by
    `rotation`.
  - *Meshes.* World space from the editor World's matrices; one chart per model mesh; a mesh without UV2 still occludes
    and bounces with a note. Entries are one placement for a one-mesh renderer, else `{ meshes }`.
  - *PNGs* go through the shared codec, moved to `engine/core/png.ts` (was the Terrain plugin's), so RGBD stays
    unpremultiplied. `dir-N.png`'s weight uses no baked normal (`encodeDirections(d, null)`): exact only where the light
    comes along the normal.
  - *Running.* `loadBakeCore()` on the page: native in Tauri, otherwise the wasm stepped tile by tile with yields (not a
    Worker). Progress shows atlas/volume, tiles, rays/s from finished atlases, elapsed time. Cancel writes nothing.
  - *§7.* After a bake: `_reloadLightmaps()`, then `capture()` on each non-`baked` reflection probe. That runs at once, so
    a capture can come before the new atlases have loaded; the order when a game loads a scene isn't changed.
  - *Out of date.* The panel recomputes `sceneInputs(…).inputHash` on every project change (mesh version = file size).
- **As built (debug views, 2026-12-07):**
  - *Where.* Three entries in the scene view's View menu, Draw mode (beside 0674's overdraw view, per scene tab):
    **Lightmap texel density**, **Lightmap charts** and **Baked lighting**. They live in the core editor's View menu,
    not in the `myco.lightmaps` plugin, since the menu has no plugin extension point and drawing a bake is the
    renderer core's (§8 above). `DebugView` gained `lightmapDensity | lightmapCharts | lightmapBaked`;
    `setDebugView(view, { texelsPerUnit })` takes the open scene's Lightmapping target (the editor passes it on every
    edit) and the render policy carries `lightmapDebug: { mode, texelsPerUnit } | null`.
  - *Rules.* Renderer-neutral and unit-tested in `render/lightmaps/debugView.ts`: `lightmapDebugLook` says per mesh
    what to draw. Texel density colours by texels per world unit ÷ target on a ramp over log₂ (blue ≤ ¼, cyan ½, green
    1, orange 2, red ≥ 4, rounded to eighths of an octave), with a checker of lightmap texels on UV2. Before a bake the
    density is what packing gives (`texelsPerUnit × lightmapScale`, checker at packing's `k` texels per UV2 unit);
    once baked it is measured from the atlas rectangle, `√(uvArea · sx·W · sy·H / surfaceArea)`, so a chart packing
    shrank shows, and the checker sits on the atlas's texel grid. Charts: a hue per atlas (golden-angle steps), a shade
    per chart, the same atlas checker. Baked lighting: the lightmap alone. Flat colours for renderers without
    `contributeGI` (grey), meshes without UV2 (magenta) and, in the charts and baked views, unbaked ones (near black).
  - *Babylon.* Like 0542's LOD tints, a material swap in the mesh feature, not a material plugin: while
    `lightmapDebug` is set, each renderer mesh's draw key takes the material `render/babylon/lightmapDebug.ts` makes
    for its look (a lit standard material in the colour, a quarter emissive, its diffuse times a 2 × 2 checker on UV2
    with nearest filtering; for baked lighting one white PBR material with `metallicF0Factor` 0 and `disableLighting`,
    kept in its lightmapped batch so the lightmap plugin fills its irradiance). Off, it costs one host call per sync;
    turning a view on or off moves every renderer to other batches once. World areas are worked out per mesh only in
    the density view, and again only when the renderer moves.
  - *Legend.* `LightmapLegend` in the scene view's corner (the overdraw legend's box): the density ramp against the
    target, the first atlases' hues, and the flat colours. Its colours are data, as the overdraw legend's.
  - *Limits.* Unlike the overdraw view it isn't per camera: the camera preview inset (and a reflection probe captured
    while it's on) draws it too, and post effects (tone mapping, grading) still apply to its colours. The checker is
    unfiltered, so it aliases far away. Charts with a per-renderer checker each get their own material, so the view
    draws less batched than the scene does. Density on a mesh is one value (its whole chart), not per triangle.

## Alternatives considered

- **WebGPU compute path tracer.** On a good GPU it may well be 5–10× faster. But it needs WebGPU in the editor, and
  Tauri on Linux (WebKitGTK) has none. It can't run under `cargo test`, and timeouts and device loss on long dispatches
  need care. Kept as a later accelerator over the same BVH layout.
- **GPU rasterised hemicubes (render from each texel).** Uses the existing renderer, but costs millions of small
  renders and has the hemicube's aliasing. Path tracing is what HDRP and Unreal moved to.
- **Bake in a DCC tool (Blender) and import.** No engine work, but the lights and materials there aren't the engine's,
  and users must round-trip.
- **Higher-density probe volumes instead.** Cheap, and it covers dynamic objects too. But memory grows with the cube of
  the density, and light still leaks through thin walls. HDRP ships both for this reason.
- **Intel Open Image Denoise.** Best quality, but its native libraries and weights add tens of MB to the desktop
  editor, and it has no wasm build. Left open, for the native path only.
- **`.exr` or half-float KTX2 storage.** Exact HDR, but files about 4× larger, and KTX2 needs an encoder. RGBD 8-bit is
  what Babylon and Unity (RGBM) use.

## Consequences

**Positive**
- Static scenes get contact-scale indirect light, colour bleeding and soft baked shadows at runtime for one or two
  texture reads, on every tier and on WebGL2.
- `baked` lights cost nothing at runtime on lightmapped geometry.
- Probe volumes become consistent with lightmaps, since one tracer produces both.
- The core is testable with `cargo test` against analytic cases, such as a furnace test or a Cornell box against a
  reference.

**Negative / costs**
- A new Rust core, a wasm build and a Tauri command; xatlas joins the import worker; `.mycomesh` v6.
- Bakes take time, from seconds to minutes. Untested estimate for 1 M texels × 256 samples × 3 bounces: about 1 G rays,
  roughly 20–60 s natively on 8–16 cores.
- Disk and download size: a 2048² RGBD atlas is about 4–8 MB as PNG, doubled when directional.
- A static flag users must set, and lighting that goes stale when they move things.
- Lightmapped meshes are another material variant to warm.

## Deprecates

0687's cube-capture bake, for `LightProbeVolume`s with `refresh: "baked"`. It's kept for `onLoad`.

## Open questions

- Shadowmask: baked shadows for `mixed` lights past the real-time shadow distance.
- Lightmaps for instanced foliage and terrain (0689 §2), which have no per-renderer atlas slot.
- Progressive preview in the viewport while baking.
- Streaming lightmaps for large worlds, and GPU-compressed formats (BC6H/ASTC HDR).
- Whether a WebGPU accelerator is worth building once the CPU numbers are measured.

## References

- `src/engine/render/babylon/pbrInjection.ts` (`irradiance`), `probeVolumePlugin.ts`, `rgbdEncode.ts`, `meshBatches.ts`
- `src/engine/scene/models.ts` (`uvs2`), `src/engine/models/lod/`, `models/bakedModel.ts`
- xatlas (MIT); Jendersie et al. / Unity Progressive Lightmapper documentation; Unreal GPU Lightmass documentation
- Pharr, Jakob & Humphreys, *Physically Based Rendering*, 4th ed. (BVH, path tracing); Dammertz et al., "Edge-Avoiding
  À-Trous Wavelet Transform", 2010
