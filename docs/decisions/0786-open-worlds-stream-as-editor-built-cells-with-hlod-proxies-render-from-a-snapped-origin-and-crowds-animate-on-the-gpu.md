# 0786. Open worlds stream as a grid of cells the editor builds from the scene, far cells draw as merged HLOD proxies, positions are double precision with rendering relative to a snapped render origin, and crowds of thousands animate on the GPU from baked clip palettes

- **Status:** Accepted (2026-12-16, by the coordinator under the owner's standing instruction; the f64 core positions are flagged for the owner, decision D12)
- **Date:** 2026-12-16
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0012, 0016, 0032, 0033, 0040, 0080, 0090, 0135, 0148, 0351, 0370, 0372, 0542, 0543, 0545, 0553, 0615,
  0616, 0689, 0690, 0695, 0698, 0734, 0738, 0740, 0754, 0770, 0776, 0779, 0780, 0781, 0782, 0783, 0784, 0785

## Glossary

- **World partition:** the scene's content divided into a grid of **cells** by an editor build, so a game loads only
  the cells near its **streaming sources** (cameras, players).
- **Static content:** nodes that only draw and collide (meshes, LOD groups, fixed colliders, lights, decals, probes)
  with no behaviour and no reference from anything else. A cell stores them as flat rows, never as entities.
- **Actor content:** every other node of a cell (behaviours, rigid bodies, animators, anything a script names). A
  cell stores it as a scene fragment and instantiates it as entities.
- **Cell states:** *unloaded*; *loaded* (bytes decoded, GPU resources made, nothing visible or colliding); *active*
  (drawn, colliding, its behaviours running). Unreal's Unloaded, Loaded and Activated.
- **HLOD (hierarchical LOD):** a stand-in for a whole cell, or a block of cells, built in the editor. It draws while
  the cells it stands for are not active.
- **Render origin:** a world point, snapped to a 1,024 m grid, that the renderer subtracts from every position before
  it reaches the GPU. It moves (a **rebase**) when the camera has gone far from it.
- **Clip palette:** a skeleton's bone matrices for every frame of a set of clips, baked once and read by the GPU.
- **Crowd agent:** one member of a crowd: a row in typed arrays, not an entity. Near the camera an agent can be
  **promoted** to a pooled entity, and **demoted** back.
- **Tier:** how an agent is drawn: promoted entity, GPU skinned, vertex-animated, or animated impostor.

## Context

**The goal.** The program's success measure is a game like Cyberpunk 2077 at High (render program plan). Its city is
several kilometres across, seen from the street and from the air, with crowds of hundreds to thousands in view. M8 is
the milestone that makes such a world fit in memory, load without hitches, keep its precision, and fill its streets.

**What exists.**
- **Scenes load whole.** `SceneManager.load` (`scene/SceneManager.ts:131-206`) preloads the scene's assets, then
  builds every node in one `world._batch` at the end of a frame (`:170-195`), additive or replacing. Nothing loads a
  part of a scene, and nothing unloads one. Additive loads are independent (0615).
- **A World lifecycle with budgeted activation** (0615): `held` → `activating` runs deferred `start()`s in slices of
  `activationBudgetMs` (4 ms) a frame. That is the only budgeted instantiation path, and it is per World, not per
  region.
- **The player reads every project file at start** (`player/main.ts:44`, `loadProjectFiles`): JSON files load parsed.
  A city's content as JSON would all load at boot. Binary files load as URLs, on demand.
- **Asset packages exist for audio only** (0351: `.mycopak`, a TOC and aligned entries, `Audio.package(name).load()`,
  reference-counted). Its open question already names an HTTP Range reader (`:345`). 0781 §6 adds range fetches of
  `.mycoclusters` pages and range support in `serve.mjs` (its T19).
- **Entities** are generational indices with a free list (`core/World.ts:216-219`, `:1147-1158`). Transforms are
  `Float32Array` storage: `tPos`, `tRot`, `tScl`, `tWorld` (`:240-243`, grown at `:1248-1271`). `LocalToWorld.value`
  is already a `Float64Array` (`core/LocalToWorld.ts:16`), filled from f32 storage.
- **Physics** is Rapier through `@dimforge/rapier3d-compat` 0.21 (`package.json:71`): single precision.
- **The net codec** sends `f32` fields as float32 or quantized step counts as varints (`net/codec.ts:2-19`).
- **LOD and stand-ins:** import-generated levels with an `LODGroup` and dithered crossfade (0542), octahedral impostors
  as the last level (0770), node-space levels (0776), GPU-culled batches (0740), clusters with a continuous cut and
  paged streaming (0781 §6), the software occlusion buffer for `LODGroup.visibility` (0543).
- **The render thread** (0754) is **Proposed and not yet built**: render features split into gather and apply halves
  fed by a frame packet whose transform block is a `Float32Array`. M8 designs against that split and runs on its local
  transport until it lands.
- **Skinning** (0370): poses are evaluated on the Rust/wasm animation core, budgeted at **≤ 1.5 ms for 100 characters**
  (`0370:184`), about 15 µs a character; `mycoSkin` (KSL) skins each mesh in a compute pass into its own vertex buffer
  (`render/skinning/skinKernel.ts`). At 2,000 characters that is about 30 ms of CPU and a vertex buffer per character.
  Animators have update-rate LOD (`lodMetric`, `lodEvery2`, `lodEvery4`) and `cullingMode`
  (`plugins/animation/runtime/components/Animator.ts:74-100`).
- **Terrain** (0689 §2) is one asset of at most 4,097² samples (512 m by default) with one heightfield collider;
  "streaming of large worlds" was left out (`0689:115`).
- **The benchmark** (0780 Part 3, `samples/nightcity/`): 8 × 8 blocks of 60 m with 14 m streets
  (`tools/generate.mjs:21`), about 600 m across; 616 buildings, about 6,200 props, 520 lights and **250 walkers**, each
  an entity with an Animator (`scripts/behaviors/SidewalkWalker.ts`). Its folder has a 20 MB tripwire. It never leaves
  the origin's first kilometre and has nothing to stream.
- **Navigation is frozen** (CLAUDE.md) until its upstream merge. M8 states what it will need and changes nothing there.

**What the render program left to M8.**
- 0781: terrain tiles as cluster meshes (`0781` open questions), and cluster pages stream inside resident models only.
- 0782: "the depth range from the world's caster bounds won't scale to streamed kilometres" (`0782:542`).
- 0783, 0784: skinned characters are not in the distance field; capsules are an open question. 0784's far field past
  205 m is "a fifth clipmap, or M8's HLOD" (`0784:694`).

**Precision, in numbers.** A float32 has 24 significant bits. Its step is 0.06 mm at 512–1,024 m, 0.24 mm at
2–4 km, 0.49 mm at 4–8 km (Godot's table, `large_world_coordinates.rst:75-92`). Three things go wrong away from the
origin:
- **On the GPU,** `viewProjection × world × position` with both matrices holding kilometres loses the step of the
  *largest* term, so a weapon 0.3 m from the eye wobbles by the step at the world position. At 1080p and 60° a pixel
  at 0.3 m is about 0.3 mm: at 4 km the error is one to two pixels, and TAA and FSR 2 (0780) turn it into shimmer.
- **In scripts and physics,** a node moving 0.1 m/s at 60 Hz moves 1.67 mm a step. At 4–8 km that is 3.4 steps of
  0.49 mm: its speed jitters by ±15 % from frame to frame.
- **Toroidal GPU grids** (0782's page tables, 0784's clipmaps) address by world position, so they need their origins
  as exact integers, not as large floats.

Godot recommends single precision up to 8,192 m × 8,192 m centred on the origin for an on-foot game and notes that
"most modern AAA open world titles … still rely on single-precision floats" (`:167-174`); Unreal moved its gameplay
types to doubles in UE5 and renders in a camera-translated space (its LWC docs). Babylon 9.32 has a
`useLargeWorldRendering` engine option and a scene `useFloatingOrigin` that subtract the eye position from `world`,
`view` and `viewProjection` uniforms by overriding `Effect.setMatrix` and `UniformBuffer._updateMatrixForUniform`
(`Materials/floatingOriginMatrixOverrides.js:96-155`, `scene.pure.js:1593-1596`), and from thin-instance matrices as
they are uploaded (`Meshes/mesh.pure.js:1725-1782`).

**References read for this record** (details under References):
- **Unreal:** World Partition (grid, Loose Hierarchical Grid, 12,800 cm cells and 25,600 cm loading range by default,
  streaming sources, Unloaded/Loaded/Activated, Data Layers), World Partition HLOD (HLOD layers, proxy mesh and
  material per cell, HLOD partitions with their own cell size and loading range), Large World Coordinates and its
  Rendering page (translated world space, tile + offset and DoubleFloat types), Fast Geometry Streaming (UE 5.6,
  static geometry registered without actors), Mass crowd representation LOD (high-res actor, low-res actor, instanced
  static mesh, none).
- **Unity:** Entities scene streaming (subscenes and sections loaded and unloaded independently; meta entities kept
  for a fast reload; references only within a section or section 0); the 2018 "Animation Instancing" post (animation
  baked to textures, skinned on the GPU, re-skinned in the shadow pass).
- **Godot (MIT):** large world coordinates (the precision table; origin shifting "introduces more complexity to game
  logic, especially in multiplayer"), its double-precision render path (`scene_forward_clustered.glsl`: two-sum
  helpers `:188-212`, model and view translations added in emulated doubles `:415-440`; per-instance
  `model_precision`, `scene_forward_clustered_inc.glsl:373-376`), visibility ranges as artist-controlled HLOD.
- **Crowds:** Dudash, "Animated Crowd Rendering" (GPU Gems 3, ch. 2: bone matrices in a texture, instanced skinning);
  Cournoyer and Fortier, "Massive Crowd on Assassin's Creed Unity: AI Recycling" (GDC 2015: AI LOD and a pool that
  swaps low- and high-resolution NPCs unnoticed; Ubisoft cited up to 5,000–10,000 NPCs in some scenes; slides are in
  the GDC Vault, read only through summaries here); Babylon's `BakedVertexAnimationManager` (bone matrices per frame in
  a texture, one clip per instance, nearest frame, no blending, `ShadersWGSL/ShadersInclude/bakedVertexAnimation.js`).
- **CD Projekt RED:** "Building Night City: The Technology of Cyberpunk 2077" (GDC 2023, Vault; a prefab hierarchy
  assembling the world and streaming per game system; read through its abstract only).

## Decision

We will add four things, each usable alone:
1. **World partition** (§1): an editor build that cuts a scene into cells of flat static rows plus scene fragments; a
   per-World streaming service that loads cells around streaming sources in a worker and activates them within
   per-frame budgets.
2. **HLOD** (§2): per cell and per block of cells, merged and approximated proxies built in the editor, drawn while
   their cells are not active, streamed by their own ranges.
3. **Large-world precision** (§3): double-precision positions in the core; every position the GPU sees is relative
   to a render origin snapped to 1,024 m; integer grid origins for every world-anchored GPU grid; physics single
   precision about a fixed per-World physics origin.
4. **GPU crowds** (§4): agents as typed-array rows simulated on lanes; drawn by tier from baked clip palettes,
   vertex animation and animated impostors through GPU-culled indirect bins; promoted to pooled entities near the
   player.

### 1. World partition

**1.1 What a partitioned world is.** Any scene can be partitioned by its settings; the scene stays the authored
document (0013, 0016).

```jsonc
// scene settings (format change; read leniently, 0279)
"partition": {
  "enabled": true,
  "cellSize": 128,            // metres, level 0 (Unreal's default 12,800 cm)
  "loadRange": 320,           // load (decode, prepare) within this distance of a source
  "activateRange": 256,       // activate within this; Unreal's default loading range 25,600 cm
  "levels": 4,                // loose hierarchical grid: level k cells are cellSize × 2^k
  "is2D": true,               // cells span the world's height (Unreal's "Is 2D")
  "physicsOrigin": [0, 0, 0], // §3.4
  "hlod": "hlod/city.hlod.json" // §2; optional
}
```

- **The persistent part** is what the build doesn't put in cells: the scene root's settings, nodes marked
  `always`, nodes with no bounds (managers, audio buses, UI), and everything spawned at run time without a cell parent.
  It loads with the scene as today.
- **Cell assignment** (Unreal's Loose Hierarchical Grid): a node goes to the level-0 cell holding its bounds' centre;
  a node larger than a cell goes up a level until it fits half a cell's margin, as Unreal places by centre and lets
  content extend half a cell. A **group** (a prefab instance, a node and its children, nodes that reference each
  other through `nodeReferences.ts`) goes as one, to the level that holds its union.
- **Content layers** (Unreal's Data Layers, named after what they do here): a node's `Streaming` component may name
  layers (`"night"`, `"quest-3"`). A cell loads a layer's content only while the layer is `active`; scripts set it
  (§1.7). The default layer is always active.

**1.2 Static or actor: the classifier.** The build sorts each cell's nodes into two kinds. Static content is the
bulk of a city and never becomes entities, which is what keeps streaming cheap (Unreal's Fast Geometry Streaming,
UE 5.6: static geometry registered without actors).
- **Static** when every component on the node and its descendants is in the static allow-list (`MeshRenderer`,
  `LODGroup`, colliders without a `RigidBody`, `Light`, `DecalProjector`, `ReflectionProbe`, `FogVolume`, the
  terrain tile of §1.9) **and** nothing references it: no scene node, prefab override, animation binding (0452) or
  script source names it (the asset-reference module, 0148, answers "who uses this"), and it isn't under a prefab
  instance with behaviours.
- **Actor** otherwise. A `Streaming` component (public, §1.7) can force either way (`mode: "auto" | "static" |
  "actor" | "always"`); forcing `static` on a node with behaviours is a build problem.
- **Consequence for scripts:** a static node doesn't exist at run time as a `GameObject`, so `find` can't reach it.
  The classifier makes anything a script names an actor, and the panel lists what went static so a designer can see
  it (§1.8).

**1.3 The built files.** The build writes `<scene>.partition/` beside the scene:
- `partition.json`: the grid, the layers, each cell's key (`L,x,z`), bounds, byte range, the assets it needs, and the
  HLOD cells (§2). Read at scene load; about 100 bytes a cell.
- `cells.mycocells`: one archive for every cell, read by HTTP range: the magic `MYCOCELS`, a u32 version, a TOC, then
  each cell as a 16-byte-aligned entry (0351's package layout), compressed with deflate (`DecompressionStream`, which
  the terrain plugin already uses for pngs).
- **A cell entry** (little-endian, as `.mycomesh`): the magic `MYCOCELL`, a u32 version (1), a u32 JSON length, the
  JSON header (cell key, origin in f64, counts, asset table), then sections:
  - **Static draws:** per row the asset index, mesh index, material-override index, flags (casts, receives, layer
    mask, LOD group id), and a 3 × 4 f32 matrix **relative to the cell's origin** (§3), 64 bytes a row.
  - **LOD groups:** per group its levels' heights and members, as 0542's runtime records.
  - **Static colliders:** shape index, 3 × 4 matrix, layer and material, 64 bytes a row; shapes (boxes, capsules,
    convex and trimesh references to model assets) in a table.
  - **Static lights, decals, probes, fog volumes:** their component fields as the scene format writes them, in a JSON
    block (few per cell; parsed in the worker).
  - **Actors:** the cell's actor nodes as a scene fragment (the scene JSON of those nodes with prefab references
    intact), as UTF-8 JSON.
  - **Crowd lanes and density** (§4.3) and **terrain tiles** (§1.9) when present.
- **Where the files live.** The build output is generated, like baked lightmaps and LOD caches, not authored:
  - **In the editor** it is cached under `.myco/partition/<scene hash>/` and rebuilt when the scene, a prefab it uses
    or the settings change; play mode streams from the cache.
  - **The export** (`npm run export`) runs the build when the cache is stale and ships the files. A headless command,
    `npm run partition -- <projectDir> <scene>`, runs it in CI and for the benchmark (§1.10).
  - Not committed: a city's cells are tens of megabytes and are a pure function of the scene.

**1.4 Streaming sources.**
- **`StreamingSource`** (public component): on a node, streams cells around its position. Fields: `rangeScale`
  (multiplies the partition's ranges, default 1), `priority` (`"normal"`, `"high"`: a teleport target, a cutscene's
  next shot), `predict` (seconds of velocity to look ahead, default 1.5: a car at 30 m/s loads 45 m further ahead).
- **Default source:** a World with a partition and no source streams around its main camera (Unreal's player
  controller default).
- **Server Worlds** stream around every connection's pawn (the node `ConnectionPlayer` names, 0338): their union is
  what the server simulates. A server loads static colliders and actors, never draw rows.

**1.5 The streaming service** (`scene/partition/`, a World service, 0135, started for scenes with `partition`).
Each frame, on the game thread, a fixed amount of work:
1. **Wanted set.** For each source, the cells whose box is within `loadRange × rangeScale` of the source's predicted
   position, per level, by grid arithmetic (no search). Priority: `high` sources first, then by distance; cells in
   the view frustum before cells behind it.
2. **Transitions,** with hysteresis so a source on a border doesn't thrash: a cell unloads at `loadRange + cellSize/2`
   and deactivates at `activateRange + cellSize/4`.
3. **Loading** (unloaded → loaded) runs off the game thread:
   - A **cell loader worker** (`scene/partition/cellLoader.worker.ts`) fetches the entry's byte range, inflates it,
     and parses the sections into typed arrays in **pooled buffers** (below), then transfers them back. At most
     `maxLoadingCells` in flight (tier; 4, Unreal's `wp.Runtime.MaxLoadingStreamingCells` default).
   - **Asset residency** (`scene/partition/assetResidency.ts`): the cell's asset table is reference-counted; a model,
     material or texture loads when its first cell needs it (through `Assets` and the model loader, 0090) and is
     released a grace period after its last cell unloads, oldest first, when over the tier's `streamingMemory`.
     Cluster pages (0781 §6) keep their own finer residency inside a resident model.
   - On the render side the cell's static rows are **prepared hidden**: rows uploaded into the instance tables (0740,
     0781) with the hidden flag, pipelines warmed at the background speed (0698). A cell is *loaded* when its bytes
     are parsed, its assets are resident and its rows are uploaded.
4. **Activation** (loaded → active), within the per-frame budget:
   - **Static draws:** one command per cell to the render scene: "show block *n*" (clears the hidden flag on its
     rows). O(1) on the game thread.
   - **Static colliders:** inserted into Rapier as fixed colliders on one fixed body per cell, at most
     `collidersPerFrame` a frame (tier; 256).
   - **Actors:** the fragment is instantiated through the scene builder (`scene/sceneBuilder.ts`) in slices of at most
     `actorNodesPerFrame` nodes, then their `start()`s run in slices through `BehaviourLifecycle.runPendingStarts`
     (0615's mechanism, per cell rather than per World). The cell is *active* when its last slice is done.
   - Deactivation reverses it in the same budgets: actors are destroyed (their `onDisable` and `onDestroy` run),
     colliders removed, the block hidden. Unloading releases the buffers to the pool and the asset references.
5. **Budget.** The service stops starting new work when the frame's streaming time passes `streamingBudgetMs` (tier;
   2 ms at High), measured with the clock port 0547 introduced, and resumes next frame. A teleport or a `high` source
   may use the World's hold (0615) instead, with no budget.

**Zero allocation in the steady state** (the owner's goal):
- **Pooled buffers.** Sections decode into `ArrayBuffer`s from a slab pool in power-of-two size classes, transferred
  to the worker and back, returned on unload. A city streaming at speed allocates nothing once the pool is warm; a
  pool miss is a counter.
- **Static content creates no JavaScript objects per row**: rows live in typed arrays and in the render scene's
  tables; a static block is one record.
- **Render tables have fixed capacities** (0781 §3's rule): `RangeAllocator` ranges (`gpuKernels/rangeAllocator.ts`)
  per block; a table that fills refuses the block and raises a counter, it never grows mid-frame.
- **Actors do allocate** (behaviours are objects). Opt-in recycling of prefab instances is wave 4 (§Build plan), as
  Assassin's Creed Unity's pool did for its NPCs; until then a city's actors are the minority of its content.

**1.6 How cells meet the rest.**
- **Render thread (0754).** A static block is a render proxy of a new kind: its gather half sends "add block (cell,
  typed arrays)", "show", "hide" and "remove" as commands, with the arrays transferred; its apply half appends rows to
  the batch tables (0740), the cluster instance table (0781) for cluster models, the light table (0783), the decal
  list (0785) and the distance-field instance table (0784 §2). One command a cell, not one per object.
- **Visibility and LOD.** Static rows of models with LOD levels join the GPU-side LOD choice of their tables; an
  `LODGroup` in a block keeps its levels and crossfade (0542); occluders among static rows feed 0543's software buffer
  through the occlusion module's existing stand-ins.
- **Physics.** A cell's colliders belong to one fixed body; removing the cell removes the body. **A dynamic body over
  a cell that is not active** is frozen (made kinematic and kept still) until the cell under it activates, so nothing
  falls through the world when its floor streams out; the physics plugin reports it in its Profiler rows. The check
  runs per body per second, not per frame, from the grid key of its position.
- **Scripts.** Actors get the ordinary lifecycle. A behaviour that must outlive its cell (a quest giver who follows
  the player) is marked `always` or is spawned at run time. Run-time spawns land in the persistent part unless
  parented under a cell's node, and then go with that cell.
- **Saving state.** A cell that deactivates forgets its actors' changes. Persistence (a door left open) is the game's
  job through its own data (Unreal's World Partition does the same); a `onCellDeactivating` callback lets an actor
  write what it wants kept.
- **Networking.** A scene ghost (0033 T11) is matched by node id, so client and server must both have its cell
  active. The server replicates a cell's actor ghosts only to connections whose sources activate that cell (relevancy
  by cell, the netcode plan's "relevancy" item). This is wave 4 and needs the owner's review.
- **Navigation (frozen, needs only).** Recast's tiled navmesh can add and remove tiles. M8 needs: a navmesh tile set
  per cell (built with the cell), tiles added and removed with activation, agents in a deactivating cell parked, and
  a query that says a path crosses unloaded cells. Nothing here changes `native/nav/`, `src/engine/nav/` or
  `src/plugins/navigation/`.
- **Audio.** Emitters in actors come and go with them; 0351 packages load with a cell when its asset table names
  them.

**1.7 Public API** (flagged: each is new public surface).
- `Streaming` component: `mode`, `layers: string[]`.
- `StreamingSource` component: `rangeScale`, `priority`, `predict`.
- `WorldPartition` (in-World facade, like `SceneManager`):
  - `isActive(position)`, `stateAt(position): "unloaded" | "loading" | "loaded" | "active"`;
  - `prepare(position | bounds, options?): Promise<void>`: load and activate around a point, for teleports and
    spawns; with `{ hold: true }` the World holds (0615) until it resolves;
  - `setLayer(name, "active" | "loaded" | "unloaded")`, `layer(name)`;
  - `onCellActivated` and `onCellDeactivating(listener)`, with the cell's key and bounds;
  - `stats`: cells by state, bytes resident, pool misses, frames over budget.
- Scene settings `partition` (§1.1), tier fields (§1.11).

**1.8 Editor.**
- **World Partition panel:** a top-down map of the grid with cells coloured by state (in play mode) or by content
  (static rows, actors, bytes), sources and their ranges, HLOD cells; click a cell to select its nodes. Unreal's
  World Partition editor window, on the shared canvas the Worlds panel uses (0382).
- **Build** and **Rebuild all** commands, with a problems list (forced-static nodes with behaviours, nodes larger
  than the top level, layers nothing uses, physics extent past §3.4's limit) and a report of what went static.
- **Loading regions** in the editor's scene view (load only the selected cells of a very large scene) are not in this
  record: the authored scene still loads whole in the editor. That limits a single scene to what the editor can hold
  (an open question with a measured gate, §Open questions).
- **Debug views** in the view menu: cell borders and states, static or actor colouring, HLOD level (§2).

**1.9 Terrain at world scale.** A world larger than one terrain asset uses **terrain tiles**: a grid of terrain
assets whose size is a multiple of the partition's cell size, each placed by a `Terrain` node with a new `tile`
field (its grid key). Tiles are static content of their cell: heights, splats and a heightfield collider stream with
it. Patches choose their LOD per tile with the existing quadtree (`plugins/terrain/runtime/quadtree.ts`); a tile's
border edges match its neighbour's level through the stitch masks the quadtree already makes, given the neighbour's
level at the shared edge (a per-frame table of tile edge levels). Unloaded tiles draw as part of the HLOD (§2).
Built after the city content, since the benchmark city is flat (wave 4).

**1.10 Measured on the night city.** The sample's generator gains a world mode:
- `node samples/nightcity/tools/generate.mjs --world 6` writes, **outside the sample folder** (to
  `test-results/nightcity-world/`, not committed, so the 20 MB tripwire holds), a 6 × 6 grid of districts, each the
  current 8 × 8 blocks with its own seed: about 3.6 km across, about 22,000 buildings and 220,000 props, with
  **unique facade textures per district** (eight 2,048² sets) so asset residency is exercised, not only rows. The
  world is centred on the origin, so its corners are 2.5 km out.
- The bench runner (`tools/nightcity-bench/run.mjs`) generates it, runs `npm run partition`, exports and serves it.
- **Stations** (added to 0780 Part 3's report):
  1. **Drive:** the camera at 30 m/s along a 3 km boulevard route: p50, p95, p99 and max frame time; streaming ms a
     frame; cells pending; pool misses.
  2. **Teleport:** `WorldPartition.prepare` to the far corner: time to ready, with and without hold.
  3. **Rooftop overview** at 150 m: draws, triangles, HLOD rows (§2).
  4. **Far corner** at (2,400, 1.7, 2,400): the precision captures of §3.6.
- **Gates:** during the drive, p99 frame time at most 1.25 × p50 and no frame over 2 × p50 attributable to streaming
  (the service's own counter); zero pool misses after the first lap; the container gate's content counts (0780 §3.4)
  hold within ±3 % per station.

**1.11 Budgets** (estimates until spike S1; on the owner's machine, High):

| | Budget |
|---|---|
| Streaming work on the game thread | 2 ms a frame (`streamingBudgetMs`), 0 when nothing changes |
| Static rows uploaded per frame | 8,000 (0740's 44-float rows: 1.4 MB) |
| Colliders inserted or removed per frame | 256 |
| Actor nodes instantiated per frame | 64 |
| Cells loading at once | 4 |
| A level-0 cell of the bench world | ~30 buildings, ~300 props: ~25 KB of rows, ~20 KB compressed |
| Cells active around one source | ~16 at level 0 (256 m activation, 128 m cells) |
| Streamed memory (cells and assets) | `streamingMemory` 1 GB at High, 2 GB at Ultra |

### 2. HLOD

**2.1 Layers.** An HLOD description (`*.hlod.json`, named by the partition settings) lists layers, coarse last:

```jsonc
{ "layers": [
  { "name": "near", "builder": "merged",      "cells": 1, "loadRange": 1024, "error": 0.05 },
  { "name": "mid",  "builder": "approximate", "cells": 4, "loadRange": 3072, "texel": 0.5 },
  { "name": "far",  "builder": "approximate", "cells": 16, "loadRange": "always", "texel": 2.0 }
] }
```

- A layer's **cell** covers `cells × cells` partition cells (Unreal's HLOD partitions, each with its own cell size and
  loading range). "near" covers one 128 m cell, "mid" 512 m, "far" 2 km.
- **The draw rule** (Unreal's): an HLOD cell draws when **none of the cells it stands for is active and its parent
  layer's cell isn't drawing instead**, i.e. the finest HLOD whose own cell is loaded. A source sees active cells
  near it, "near" proxies beyond `activateRange`, "mid" beyond "near"'s range, "far" beyond that.
- **Switching** uses 0542's dithered crossfade over `hlodFadeFrames` (8): the HLOD stays drawn until every row of its
  cells is shown *and warmed*, so a late cell shows as the proxy, never as a hole (0781 §6's rule for pages).

**2.2 Builders** (editor, in the import worker, `models/lod/worker.ts`, a new `hlod` request):
- **`merged`** (Unreal's Merged): the cell's static meshes at the LOD level that matches the layer's switch distance,
  merged per material into one mesh per material (materials kept, no baking), then simplified as a whole with
  `simplifyWithAttributes` to `error` metres (meshoptimizer, as 0542). Cheap to build, a few draws a cell, exact
  materials (the night city's emissive window grids stay as they are).
- **`approximate`** (Unreal's Approximated Mesh): one mesh and one material for the HLOD cell.
  1. The cell's merged proxies are simplified hard (target error = `texel`), with interior and downward faces culled
     (faces no ray from above or the sides reaches, tested on the CPU).
  2. **New UVs** from the lightmap UV generator (`models/lightmapUv/xatlas.ts`, 0695), at `texel` metres a texel.
  3. **The bake** casts, from each texel's world position along its normal both ways, a short ray against the source
     triangles with the lightmap baker's BVH (0690's Rust core, `lb-core`), and samples the hit material's base
     colour, normal, roughness, metallic and **emissive** at the hit's UV. Built-in and model materials are sampled
     from their textures; shader-graph materials take their GI colour (0784's `render/gi/materialColors.ts`, T23 there).
     Texels that hit nothing take their neighbours' colour (`render/textures/dilate.ts`, 0766).
  4. Four atlases (albedo + coverage, normal, ORM, emissive) at most 2,048² for "mid" and 1,024² for "far".
- **`instanced`** (Unreal's Instancing): the cell's meshes at their last level or impostor (0770), kept as instances.
  For foliage-like cells where merging destroys reuse.
- **`impostor`**: an octahedral impostor (0770's baker, hemisphere) of the cell's "near" proxy. Only for compact
  cells (a landmark tower, a tree clump); the build refuses it for a cell whose footprint is more than twice its
  height, since a district seen as one card has no parallax worth having.
- **Clusters:** when the project uses cluster meshes (0781) and the layer says `clusters: true`, a merged or
  approximated proxy imports as a cluster mesh: its continuous cut handles distance inside the HLOD cell, and the
  HLOD rule only decides which layer draws. Cracks between neighbouring proxies are hidden by a skirt of `error`
  metres along cell borders (as terrain patches do).

**2.3 Output.** `<scene>.partition/hlod/` holds each proxy as a `.mycomesh` (0090) with its textures, and the
partition's `partition.json` lists the HLOD cells with their byte ranges in `hlod.mycocells`. Proxies stream by
their layer's `loadRange` through the same service, sources, budgets and residency as cells. "far" is loaded with
the scene. Cached and exported like cells.

**2.4 How HLODs feed the other systems.**
- **Occlusion:** an HLOD proxy is an occluder for 0543's software buffer (its stand-in, trimmed to 512 triangles, made
  at build) and writes depth like any static draw, so it fills the HZB of 0740 and 0781.
- **Shadows (0782):** HLOD proxies are casters in the coarse levels only: a proxy casts into a sun level whose texel is
  at least the proxy's `error` or `texel`. This answers 0782's large-world question: the depth range comes from the
  union of active cells' and drawn HLOD proxies' boxes within the shadow distance, recomputed on a cell change (a
  light invalidation, not a frame).
- **GI (0784):** proxies carry mesh distance fields (0784's builder, at the proxy's resolution) and enter the global
  field as ordinary still instances. Inside 205 m cells are active anyway; past it the proxies are what a fifth
  clipmap would trace. Whether the fifth clipmap is built stays 0784's decision; M8 supplies its geometry.
- **Lights (0783):** a cell's lights stream with it; past `activateRange` the HLOD's emissive atlas is what glows.
  Lights don't go into proxies.
- **Reflections and probes:** reflection probes are static content of their cell; a far cell's reflections are what
  0784's traced reflections hit (proxies) or the sky.

**2.5 Editor.** "Build HLODs" in the World Partition panel (all, stale only, or selected cells), with a progress
row per layer; an HLOD view in the view menu colouring by layer; the panel's map shows each HLOD cell's state and
bytes. A proxy can be opened in the model preview. Build stats: triangles, texture bytes and build seconds per layer.

**2.6 Measured** at the rooftop overview and the drive (§1.10): draws, triangles and GPU ms of the HLOD rows; a
paired capture at each switch distance (cell active vs proxy) with a perceptual difference below the threshold 0770's
impostor captures use; bytes per layer.

**2.7 Budgets** (estimates until spike S3):

| | Budget |
|---|---|
| "near" proxy of a bench-world cell | 20–40 k triangles, a few draws, about 1 MB |
| "mid" proxy (512 m) | 20 k triangles, 4 atlases at 2,048² (BC7 later; 64 MB raw), 1 draw |
| "far" proxy (2 km), whole world loaded | 9 cells × 10 k triangles, 1,024² atlases |
| HLOD draws from the rooftop | under 150 |
| Build, bench world | under 15 minutes in the editor's worker on the owner's machine |

### 3. Large-world precision

**3.1 Positions are double precision in the core.**
- `World.tPos` and `World.tWorld` become `Float64Array`; rotations and scales (`tRot`, `tScl`) stay `Float32Array`.
  JavaScript numbers are doubles, so arithmetic doesn't change; reads and writes lose their rounding.
- **The public API doesn't change:** `Vector3` views and `LocalToWorld` already deal in numbers, and `LocalToWorld`'s
  matrix is already a `Float64Array`. What changes is that a script's `position.x += 0.0017` at 4 km now moves the
  node by 1.7 mm, not by 1.5 or 2.0.
- **Why doubles, not origin shifting** (Unity's usual floating origin, Godot's "low-end" option): shifting moves every
  object, collider, audio source and network position when the player crosses a threshold, a server has many players
  in different places, and Godot's docs warn it "introduces more complexity to game logic, especially in multiplayer".
  Unreal UE5 chose doubles for gameplay for the same reasons.
- **Cost:** 76 more bytes an entity (16 + 3 doubles instead of floats): 7.6 MB at 100,000 entities. Spike S2 measures
  transform propagation (`World` `:938-975`) at 100,000 nodes in both forms; the record expects no slowdown.

**3.2 The render origin.**
- **What it is:** a point `O`, a multiple of **1,024 m** on each axis, chosen from the main camera's position. The
  renderer's "world space" is **render space**, `world − O`, computed in doubles on the game thread and sent as f32.
  The camera is always within 768 m of `O`: its f32 step is at most 0.06 mm, a fifth of a pixel at 0.3 m.
- **Rebase:** when the main camera is more than 768 m from `O` on any axis, `O` moves to the nearest grid point. The
  frame packet (0754) carries `O` and, on a rebase frame, a full transform block: every proxy re-gathered relative to
  the new origin, with **previous-frame matrices translated by the same delta**, so motion vectors, TAA, FSR 2's
  history (0780) and 0784's screen-probe histories need no reset.
- **Every module that keeps render-space positions** registers a `RenderOriginListener` (`render/renderOrigin.ts`)
  and shifts what it keeps on `rebase(delta)`: instance tables (0740, 0781, crowds), light and decal tables
  (0783, 0785), probe boxes, fog volumes (0728), the particles' world-space state, the VSM caster table (0782), and the
  distance field's instance table (0784). A rebase is a frame with more uploads, not a reset.
- **World-anchored GPU grids take integer origins.** A grid addressed by world position (0782's sun-level pages,
  0784's clipmap bricks and probe grid) receives its window's
  origin as an integer cell index computed in doubles on the CPU, and positions as small offsets from it. Toroidal
  addresses are then exact at any distance and don't change on a rebase. Since `O` is a multiple of 1,024 m and every
  such grid's cell (0.2 m … 512 m) divides 1,024 m, a rebase shifts each grid by whole cells.
- **Light and shadow matrices** are built in doubles and expressed in render space: a VSM level's light-to-clip
  transform includes `translate(R·O − windowOrigin)` computed in doubles, so the shader only ever multiplies small
  numbers.
- **Why not camera-relative uniforms every frame** (Babylon's `useFloatingOrigin`, Unity HDRP's camera-relative
  rendering): the offset changes whenever the camera moves, so every mesh's `world` uniform and every instance row
  would be re-uploaded every moving frame. That undoes kept render scenes and played-back bundles (0734, 0738), costs
  O(objects) a frame, and Babylon's override reaches only uniforms with known names (`floatingOriginMatrixOverrides.js:
  101-145`), not our storage-buffer rows or KSL passes. The snapped origin gives the same precision near the camera
  at a cost paid once per 768 m of travel.
- **Why not emulated doubles in shaders** (Godot's `double_add_vec3`, Unreal's DoubleFloat): exact at any distance,
  but every vertex shader of every material and every world-space pass must carry a high and a low part, and
  Babylon's shaders would need patching in all of them. Kept as the fallback if S2 finds the snapped origin's 0.06 mm
  insufficient (it shouldn't: Godot shows 0.06 mm as invisible for first-person play).

**3.3 The engine's own maths.** `core/renderOrigin.ts` (pure, tested): snapping, the rebase rule, f64 → render-space
f32 for a matrix and a point, integer grid origins. The gather halves call it; the apply halves never see doubles.

**3.4 Physics.**
- **Rapier stays single precision** (rapier3d-compat 0.21). Each World has a fixed **physics origin** `P` (the
  partition's `physicsOrigin`, default the origin); Rapier works in `world − P`, converted at the physics plugin's
  boundary (the write-back that `Transform` marks `@internal`, `core/Transform.ts:198`).
- **The limit:** content within ±4,096 m of `P` (Godot's recommended single-precision range for a third-person game;
  steps of 0.49 mm at the edge). The partition build reports content outside it. The bench world (±1.8 km) is well
  inside.
- **Beyond it,** two options are left open: a double-precision Rapier build (the Rust crate has an `f64` flavour; the
  npm packages we use don't), built like the repo's native cores, or per-region physics Worlds. Neither is needed for a
  Cyberpunk-sized city.

**3.5 Networking, audio, navigation.**
- **Net:** a replicated position field should declare `quantize` (0.001 m is 20 bits at ±500 m, 23 at ±4 km); plain
  `f32` fields keep float32's steps. No codec change. The docs gain the advice.
- **Audio:** the audio core receives listener-relative positions from the plugin's boundary (one subtraction in
  doubles); its spatial maths stays f32.
- **Navigation (frozen, needs only):** navmesh coordinates are f32. Within ±4 km they hold. Needs noted: queries take
  world positions in doubles at the boundary; tiles per cell (§1.6).

**3.6 Measured** at station 4 (§1.10): the same view captured at the origin and at (2,400, 1.7, 2,400) with all content
translated, compared pixel by pixel (equal within TAA noise); a still camera at the far corner for 120 frames with the
history's per-pixel variance compared with the origin's; a walk past a rebase boundary with motion-vector error at the
rebase frame (no spike in the reprojection-rejection counter). A unit test proves a 0.1 m/s node moves evenly at 4 km.

### 4. GPU crowds

**4.1 What a crowd is.**
- **`Crowd`** (public component, in a new first-party plugin `src/plugins/crowds/`, which depends on the animation
  plugin, 0370): on a node, it populates lanes near streaming sources with agents of a **crowd set**.
- **Crowd set** (`*.crowdset.json`): archetypes, each a skinned model, material variants (tint palettes per slot,
  selected by a mask in the vertex colours), a clip set (idle, walk, brisk walk, run; any clips of the model's
  skeleton) with each clip's in-place root speed, the tier distances, and weights for how often each archetype appears.
- **Agents are rows, not entities:** struct-of-arrays in typed arrays (position, heading, speed, lane, lane offset,
  state, clip A and B, phases, blend, variant, tier), one allocation per crowd at its capacity.

**4.2 Baked animation** (editor, import worker; "Bake crowd" on the crowd set):
- **Clip palettes** (`<model>.crowdclips`): for each clip, the animation core (0370) evaluates the skeleton at 30 Hz
  and writes per frame per bone the 3 × 4 matrix *model × inverse bind*: exactly the row layout `mycoSkin` reads
  (`skinKernel.ts:15-17`, `PALETTE_FLOATS = 12`). Root motion is removed and recorded as a speed. At 60 bones and 20 s
  of clips that is 1.7 MB of f32 a skeleton (half in f16, measured in S4).
- **A reduced skeleton for the far skinned tier:** 16–24 bones (the hips, spine, head and limbs), with the far mesh's
  weights remapped to it at bake.
- **Vertex animation** (`<model>.crowdvat`): for the vertex-animation tier, the far mesh's skinned positions and
  normals per frame of the walk cycles, as a texture of vertices × frames (Houdini-style VAT).
- **Animated impostors** (`<model>.crowdimpostor.*`): 8 yaw directions × 16 frames of each locomotion clip plus idle,
  64 × 128 px per frame, colour with coverage and normal atlases, drawn by 0770's impostor shading
  (`render/impostorShading.ts`) with frames picked by yaw and phase instead of the octahedral direction.

**4.3 Lanes and simulation** (`plugins/crowds/runtime/`, game thread, TypeScript over typed arrays):
- **Lanes:** a graph of polylines with a width (sidewalks, crossings, plaza loops) authored as a `CrowdLanes` asset or
  generated by a sample's tool (the night city's generator writes its sidewalks). Lanes are cell content (§1.3): a
  cell's lanes and its density stream with it.
- **Population:** agents spawn on lanes inside `activateRange` and out of view, and despawn past it, so a ring around
  each source stays at the set density (`agentsPerMetre` × the tier's `crowdDensity`). Agents are not persisted.
- **Steering:** follow the lane at a preferred speed and lateral offset, avoid neighbours through a uniform hash grid
  (rebuilt each step by counting sort into flat arrays), stop at crossings by a lane flag, turn at nodes by a seeded
  choice. Deterministic from a seed and the World's clock (the benchmark's fixed step reproduces it).
- **Why on the CPU,** not in a compute kernel: gameplay asks questions of agents synchronously (a car's sensor, a
  bullet, the player's shoulder), the dedicated server has no GPU, and WebGL2 has no compute. 5,000 agents of
  simple steering is estimated at 0.6 ms in TypeScript; if S4 measures over 1 ms the loop moves to a Rust/wasm SIMD
  core beside the animation core, behind the same arrays.
- **Animation state per agent:** clip A and B and their phases and blend; locomotion picks clips by speed and sets
  the playback rate to `speed / clipSpeed`, so feet don't slide; transitions crossfade over 0.25 s.
- **Upload:** one row per agent within the crowd's draw range, 32 bytes (render-space position, heading, clips,
  phases, blend, variant, tier, fade), sent in the frame packet: 160 KB a frame at 5,000.

**4.4 Tiers.**

| Tier | Range (High) | What draws | Per agent per frame |
|---|---|---|---|
| **0 promoted** | under 6 m, or touched by gameplay | a pooled prefab instance: `Animator` with its full graph and IK, `CharacterController`, `mycoSkin` compute (0370) | an ordinary character |
| **1 skinned** | to 40 m | LOD0 to 15 m, LOD1 after; 4 influences; the agent's palette blended from two clips | palette compute, skinned vertices |
| **2 skinned far** | 40–120 m | LOD2 (~1.5 k triangles), reduced skeleton, palette every 2nd frame | ¼ of tier 1's bones |
| **3 vertex-animated** | 120–250 m | LOD3 (~300 triangles) from the VAT, one clip, no blend | one or two texel reads a vertex |
| **4 impostor** | 250–400 m | an animated impostor card | one quad |

- **Promotion and demotion** (Mass's high-res actor and Assassin's Creed Unity's recycling): the crowd keeps a pool
  of `heroes` pre-instantiated prefab instances (tier; 16 at High, 32 at Ultra), created when the crowd starts, never
  at run time. An agent within 6 m, or one that gameplay touches (`crowd.promote(id)`, a physics contact on its
  capsule, a car's sensor), takes a free pooled instance placed at its position, heading, clips and phases, and its
  row hides. Demotion copies the entity's locomotion state back. No instantiation, no allocation.
- **Hysteresis** of 10 % on every range; switching tiers crossfades by 0542's dither over 0.25 s.
- **Tier 3 is gated:** S4 compares it with tier 2 at the same mesh. If the palette path costs within 20 % of VAT, tier
  3 is dropped and tier 2 runs to 250 m (one fewer bake and pipeline).

**4.5 GPU path** (`render/crowds/`, renderer-neutral, raw WebGPU on `gpuKernels/`, like `visibility/gpuCulling.ts`):
1. **Palette pass** (compute, one dispatch): for each visible tier 1–2 agent, sample clip A and B at their phases
   (linear between baked frames), blend, write the agent's palette into a palette buffer; keep last frame's palette
   (double-buffered by frame parity) for motion vectors.
2. **Culling and binning** (compute): frustum, distance and 0740's depth-pyramid test (`behind()`) per agent, then
   count per bin (archetype, tier, LOD, material, winding), prefix-sum, scatter, write indirect arguments. The prefix
   sum and scatter are the same kernels 0781's binning uses, factored into `gpuKernels/` by 0781's lead (shared module,
   §Build plan); crowds call them, they don't copy them.
3. **Draw:** one `drawIndexedIndirect` per bin through the material's own shaders with a `MYCO_CROWD` define. Our
   Babylon patch fills `vertexInputs` from the agent row and skins position, normal and tangent from the palette with
   the same KSL influence maths as `mycoSkin` (one skinning model, 0370), in the vertex stage. Indexed: a crowd mesh is
   an ordinary mesh, unlike 0781's pulled clusters. The previous palette gives motion vectors.
- **Requires `indirect-first-instance`** (as 0781). Without it, and on WebGL2: the CPU culls by frustum, the palette
  pass runs as a transform-feedback item kernel (`gpuKernels/itemKernelWebgl2.ts`), and draws are instanced with
  per-instance attributes; tier counts are capped by the tier's `crowdMaxVisible`.

**4.6 How crowds fit 0779–0785.**
- **Queues (0779):** crowd bins are opaque or cutout draws of the geometry and opaque passes; hair cards on a crowd
  model use the cutout path, never blended hair (0767) below tier 0.
- **Clusters (0781):** deforming meshes stay out of clusters (0781 §7). Crowds share 0781's view table, depth
  pyramid and binning kernels; they keep their own instance table and bins.
- **Shadows (0782):** tiers 0–1 cast into virtual shadow maps through 0782's skinned raster pipeline (its T11), fed
  from the crowd's bins by a caster port that 0782's caster feed (`babylon/virtualShadowCasters.ts`, its single
  writer) exposes; their pages are invalidated as movers. Tiers 2–4 don't cast (`crowdShadows` tier field: `near`
  default, `all` on Ultra up to tier 2). A thousand distant movers would dirty every page they cross each frame.
- **Many lights (0783):** crowds are lit as any forward material; their shadows from sampled lights come from the
  screen trace and maps, as 0783 says for skinned casters ("What is in it").
- **GI (0784):** crowds are not in the distance field (0784 §2). For 0784's open capsule question, `render/crowds/`
  exposes the agents' render-space positions and radii as a GPU buffer (`CrowdAgentsView`), which a capsule feed can
  read; whether it does stays 0784's decision.
- **Upscaling (0780):** motion vectors from the previous palette and previous row; tier switches dither, which TAA
  and FSR 2 resolve.
- **Decals (0785):** `receiveDecals` is false for crowd materials by default (0785's per-mesh opt-out).

**4.7 Physics and gameplay** (public API, flagged): agents below tier 0 have no physics bodies.
- `crowd.overlap(center, radius, out: number[]): number` and `crowd.raycast(origin, direction, maxDistance)`: CPU
  queries against agent capsules through the hash grid, synchronous, allocation-free (the caller passes the array).
- `crowd.promote(id)`, `crowd.demote(id)`, `crowd.agentPosition(id, out)`, `crowd.count`, `crowd.stats` (by tier).
- `crowd.react(position, radius, kind)`: a lane flag that sends nearby agents fleeing or stopping (panic, a car's
  horn), as a crowd-set behaviour table.
- **Networking:** ambient crowds are client-local by default (`replicated: false`): each client simulates its own from
  the same seed and lanes, so co-op players see similar streets, not the same agents. A promoted agent that gameplay
  must share is spawned by the server as an ordinary ghost from the same prefab (open question on hand-over).

**4.8 Settings.**
- Tier fields (`core/graphics.ts`, one writer): `crowdDensity` (Low 0.25, Medium 0.5, High 1, Ultra 1.5),
  `crowdTierDistances` (scales the table), `crowdMaxVisible` (WebGL2 and fallback cap), `crowdHeroes`, `crowdShadows`.
- `Crowd` fields: `set` (asset), `lanes` (asset or generated), `capacity` (default 5,000), `seed`, `density`.

**4.9 Editor.** The crowd-set inspector (archetypes, variants with a live swatch, clip set, tier distances) with a
preview of one agent per tier side by side; **Bake crowd** (palettes, VAT, impostors) with a progress row; a lanes
overlay and a tier-colouring view in the scene view; Profiler rows: agents per tier, simulation ms, palette, cull and
draw GPU ms, promotions a second.

**4.10 Measured on the night city.** The sample's 250 walkers (entities) become a `Crowd` with the same Rigged Figure
and its four jackets as variants, on the generator's sidewalk lanes, keeping a mode with the old walkers for A/B:
- **Stations:** the crowd station (0780's pose 3) at 1,000, 2,500 and 5,000 agents; the plaza from above (tiers 2–4 in
  view); a street walk (promotions and demotions).
- **Recorded:** agents per tier and visible, simulation ms, GPU ms of palette, culling and crowd bins in the geometry,
  render and shadow passes, triangles.
- **Gates:** 5,000 agents at High hold 0780's frame-time gate on the owner's machine; with 250 agents the crowd is no
  slower than today's 250 walker entities; zero allocations in a 60 s run after warm-up (a counter of pool misses and
  the hero pool's refusals).

**4.11 Budgets** (estimates until S4; owner's machine, High, 1080p internal):

| | Budget |
|---|---|
| Simulation, 5,000 agents | 0.6 ms game thread |
| Upload | 160 KB a frame |
| Palette pass, 300 tier-1 and 700 tier-2 agents | 0.15 ms GPU |
| Culling and binning, 5,000 agents | 0.1 ms GPU |
| Crowd bins, geometry + render passes, ~1,000 visible | 1.5 ms GPU (about 1.5 M skinned vertices a pass) |
| Crowd shadows (tiers 0–1, VSM) | 0.3 ms GPU |
| Promoted heroes | 16 × 0370's per-character cost: about 0.25 ms CPU |
| Clip palettes | 2 MB a skeleton; impostor atlases 4 MB an archetype |

### 5. Where the code goes

| Part | Renderer-neutral | Babylon or editor |
|---|---|---|
| Partition | `scene/partition/` (`types.ts`, `grid.ts`, `cellFile.ts`, `service.ts`, `sources.ts`, `assetResidency.ts`, `bufferPool.ts`, `cellLoader.worker.ts`, `activation.ts`, `classify.ts`), `render/staticBlocks.ts` (gather) | `render/babylon/staticBlocks.ts` (apply), `editor/partition/` (build, panel) |
| HLOD | `models/hlod/` (`merge.ts`, `approximate.ts`, `bake.ts`), `render/hlod/selection.ts` | `editor/partition/hlodBuild.ts`, the view menu |
| Precision | `core/renderOrigin.ts`, `core/World.ts`, `core/Transform.ts`, `render/renderOrigin.ts` (listeners) | each module's `rebase` |
| Crowds | `plugins/crowds/runtime/` (components, sim, lanes, pool, API), `render/crowds/` (`layout.ts`, `palette.ts`, `culling.ts`, `impostor.ts`), `models/crowd/` (bakes) | `render/babylon/crowdDraws.ts`, `crowdVertexPull.ts`, `plugins/crowds/editor/` |

Nothing reaches the public API from Babylon, Rapier or three.js (0010). Core imports none of the plugin.

## Alternatives considered

- **Scenes as levels with manual additive loads** (what exists, Unity's classic open-world advice). No build, but
  designers place every seam, a level's content is all entities, and there is no HLOD. Kept as is for games that want
  it.
- **Cells as scene files instantiated whole** (Unity's GameObject subscenes before Entities). Every prop becomes an
  entity with components; the bench world's 220,000 props would be 220,000 entities and their activation a
  multi-frame stall. Static rows are what Unreal's Fast Geometry Streaming and Unity Entities' memcpy'd sections do.
- **One file per cell, unpacked** (Unreal's per-actor files at edit time). Thousands of small requests; one archive
  with ranges costs one connection and keeps 0351's package layout.
- **Streaming by quadtree on the GPU only** (draw what's resident, no entity side). Can't cover colliders, actors and
  scripts, which is most of what makes a cell expensive to activate.
- **Origin shifting** (Unity's floating origin script, Godot's low-end option): f32 everywhere, but it moves gameplay
  state and network positions, and a server has no single origin. §3.1.
- **Babylon's `useLargeWorldRendering` / `useFloatingOrigin`:** camera-relative per frame, which re-uploads every
  moving frame and misses our storage-buffer and KSL passes. §3.2.
- **Emulated doubles in every shader** (Godot `precision=double`, Unreal DoubleFloat): exact at any distance; a patch
  of every vertex stage and world-space pass. The fallback if S2 fails. §3.2.
- **f64 Rapier now.** Not published for the npm packages we use; a city fits f32's ±4 km.
- **Crowds as entities with Animator LOD** (today's walkers). About 15 µs of CPU per character before skinning; 2,000
  is 30 ms. Kept for promoted heroes only.
- **Compute skinning per agent into vertex buffers** (`mycoSkin` as it is). A vertex buffer per agent: 2,000 × 10 k
  vertices × 48 bytes is ~1 GB. Skinning in the vertex stage from a per-agent palette needs none.
- **Babylon's `BakedVertexAnimationManager`.** One clip per instance, nearest frame, no blending, no previous frame
  for motion vectors, and it bakes through Babylon's `Skeleton`, which 0370 never uses. Its idea (bone matrices per
  frame in a texture) is kept.
- **GPU crowd simulation in compute.** Fast at 100,000, but gameplay can't ask it anything synchronously, the server
  can't run it, and WebGL2 can't. 5,000 is within a CPU budget.
- **VAT for every tier.** Cheap vertex shader, but no blending between clips, a texture per mesh × clip, and bakes
  that grow with vertex count. Kept for one far tier, gated.

## Consequences

**Positive**
- A city several kilometres across loads what is near and shows the rest as proxies; memory follows sources, not the
  world.
- Static content, the bulk of a city, streams as rows: no entities, no per-object objects, one command a cell.
- Streaming has budgets a frame and allocates nothing in the steady state.
- Precision near the camera is that of a scene at the origin, anywhere in an 8 km world, with no gameplay-visible
  shifting and no per-frame re-upload; slow scripted motion is exact.
- 0782's depth range, 0784's far field and 0689's terrain scale get the answers they were waiting for.
- Thousands of animated characters cost a fixed CPU loop and a few GPU passes; heroes keep full animation where it
  is seen.
- Every new GPU path reuses 0740/0781's pyramid, views and binning and 0370's skinning maths.

**Negative / costs**
- **A build step between editing and playing a large world.** Stale partitions must be detected and rebuilt; play mode
  may wait for a rebuild.
- **Static nodes vanish as objects at run time.** A designer who expects `find("Lamp 12")` to work must see why it
  doesn't; the classifier and its report carry that weight.
- **A cell forgets its actors' state** when it deactivates; games persist what they need.
- **The core's transform storage changes type.** `World.ts` is the most shared file in the engine; every reader of
  `tPos`/`tWorld` (physics write-back, the render gather, animation attachments) is touched.
- **Every render-space store needs a rebase handler**; a missed one shows as a jump on a rebase frame. A guard test
  lists them.
- **HLOD builds take minutes** and approximate bakes lose shader-graph detail (graph materials take a flat colour).
- **The editor still loads a large scene whole**: the bench world is generated and partitioned headless, and a
  hand-built city of that size would strain the editor until loading regions exist.
- **More of the Babylon patch:** a `MYCO_CROWD` vertex fill beside 0781's `MYCO_CLUSTERS`.
- **Crowds are client-local:** players in co-op see different pedestrians.
- **Two more baked artefacts per crowd model** (palettes, impostors; VAT if it survives S4).

## Deprecates

- `SidewalkWalker` entities in the night city: replaced by a `Crowd`, with a mode keeping them for the A/B (§4.10).
- `World.tPos` and `tWorld` as `Float32Array` (internal): become `Float64Array`.
- Nothing public.

## Open questions

- **Editor loading regions** for scenes too large to load whole (Unreal's One File Per Actor and loading regions): a
  record of its own if the bench world, opened in the editor, takes over 30 s or 4 GB.
- **Actor recycling** beyond crowd heroes: which behaviours can opt in, and how their fields reset.
- **Relevancy by cell** for networking: needs the owner's review with the netcode plan's relevancy item.
- **Double-precision physics** past ±4 km: an f64 Rapier build, or physics Worlds per region.
- **A fifth GI clipmap** fed by HLOD fields (0784's decision).
- **Crowd capsules in the distance field** (0784's and 0783's question), now with `CrowdAgentsView` to read.
- **Shared promoted agents** in multiplayer: how a client-local agent hands over to a server ghost.
- **f16 palettes** and BC7 HLOD atlases: memory once measured.
- **Tauri range reads** of `cells.mycocells` through the asset protocol (0754's open question about render-thread
  asset reads, the same problem).
- **Interior cells** (a building's interior as its own small grid or a content layer).
- **Navigation per cell** once navigation is unfrozen: the owner's call after the upstream merge.

## Build plan

**Order with the other milestones.** M8 starts after M3 wave 3 (0781's binning and pyramid) and M4 wave 2 (0782's
caster feed). Waves 1 and 2 of the partition and precision parts need only 0780's benchmark, so they can run beside
M6 and M7. The render-thread split (0754) is not a prerequisite: every gather/apply pair here runs on the local
transport first.

**Wave 0: spikes** (parallel, in `spikes/`, nothing in `src/`; numbers to the build log).
- **S1, streaming:** a synthetic 200,000-instance city in 128 m cells: worker fetch, inflate and parse throughput;
  rows uploaded a frame against 0740's tables; Rapier insert and remove per 1,000 fixed colliders; instantiating a
  64-node actor fragment; the bench world's archive size.
- **S2, precision:** transform propagation at 100,000 nodes, f32 against f64 storage; a rebase's upload cost at
  100,000 rows; captures at the origin and at 2.4 km with and without the render origin; slow-motion evenness.
- **S3, HLOD:** `merged` and `approximate` on one night-city district: build seconds, triangles, bytes, capture
  difference at the switch distance; xatlas time on a 40 k-triangle proxy.
- **S4, crowds:** palette pass and indexed skinned draws of 1,000 and 5,000 agents in raw WebGPU; tier 2 against VAT at
  the same mesh; f32 against f16 palettes; simulation of 5,000 agents in TypeScript; impostor atlas bytes.
- **Gate G0:** the coordinator corrects §1.11, §2.7 and §4.11, decides tier 3 and the f64 core.

**Contracts** (the lead commits these before wave 1):
- `scene/partition/types.ts`: settings, cell keys, states, the layer and source types; `cellFile.ts` header types,
  magic and version (stubs).
- `scene/partition/service.ts`: the port (`PartitionService`: `wanted`, `tick(budget)`, `stateAt`, `prepare`,
  events), stubbed.
- `render/staticBlocks.ts`: the static block proxy (gather commands, row layout) and `render/renderOrigin.ts`
  (`RenderOriginListener`, `rebase(delta)`).
- `core/renderOrigin.ts`: function signatures, tests `todo`.
- `models/hlod/types.ts`: layers, builders, the built proxy.
- `render/crowds/layout.ts`: the agent row, palette rows, bin records, WGSL structs generated from them, with a test;
  `plugins/crowds/runtime/types.ts`: the crowd set, lanes and agent arrays.
- `gpuKernels/binning.ts`: the prefix-sum and scatter kernels' interface, moved out of 0781's `render/clusters/
  kernels/` by 0781's lead, so crowds and clusters share one module.

**Wave 1: foundations** (parallel; no file shared):

| Task | Files | Model |
|---|---|---|
| T1 Grid maths, loose levels, cell assignment, hysteresis | `scene/partition/grid.ts`, test | **Small** |
| T2 Cell file and archive: read, write, sections | `scene/partition/cellFile.ts`, test | **Small** |
| T3 Settings parsing and the `Streaming` / `StreamingSource` components | `scene/partition/settings.ts`, `components.ts`, tests | **Small** |
| T4 Buffer pool (size classes, transfer and return, counters) | `scene/partition/bufferPool.ts`, test | **Small** |
| T5 Streaming service: wanted set, priorities, states, budget | `scene/partition/service.ts`, `sources.ts`, tests | Lead |
| T6 Asset residency: reference counts, grace, budget eviction | `scene/partition/assetResidency.ts`, test | Large |
| T7 Render-origin maths: snap, rebase rule, f64 → f32, integer grid origins | `core/renderOrigin.ts`, test | **Small** |
| T8 f64 positions in the core, and every internal reader of `tPos`/`tWorld` | `core/World.ts` (one writer), `core/Transform.ts`, `core/LocalToWorld.ts`, the physics plugin's write-back | Lead |
| T9 Crowd simulation: lanes, population ring, hash grid, steering, locomotion state | `plugins/crowds/runtime/sim.ts`, `lanes.ts`, `grid.ts`, tests | Large |
| T10 Crowd bakes: palettes through the animation core, reduced skeleton | `models/crowd/palettes.ts`, test | Large |
| T11 HLOD `merged` builder in the worker | `models/hlod/merge.ts`, `models/lod/worker.ts` (one writer, after 0781 T7 and 0784 T3) | Large |

**Wave 2: cells run** (parallel):

| Task | Files | Model |
|---|---|---|
| T12 The classifier and the editor build (static or actor, groups, problems, cache, headless command) | `scene/partition/classify.ts`, `editor/partition/build.ts`, `tools/partition.mjs` | Lead |
| T13 Cell loader worker | `scene/partition/cellLoader.worker.ts` | Large |
| T14 Static blocks: gather and apply into 0740's and 0781's tables, show and hide, lights and decals | `render/staticBlocks.ts`, `babylon/staticBlocks.ts` | Lead |
| T15 Activation: colliders per cell, frozen bodies, actor slices, per-cell starts | `scene/partition/activation.ts`, the physics plugin's cell-body module | Lead |
| T16 The render origin through the renderer: packet field, rebase frames, listeners in each table | `render/renderOrigin.ts`, the listed modules' `rebase` (one writer per module; after M4–M7 merge) | Lead |
| T17 Integer grid origins in VSM, clipmaps and probes | `vsm/` placement, `distanceField/clipmapMath.ts`, `gi/worldProbes.ts` (one writer each) | Large |
| T18 Crowd palette pass and culling kernels | `render/crowds/palette.ts`, `culling.ts` | Lead |
| T19 Crowd draws: `MYCO_CROWD` vertex fill, bins, both passes | `patches/@babylonjs+core+9.32.0.patch` (one writer, shared with 0781 T8), `babylon/crowdVertexPull.ts`, `babylon/crowdDraws.ts` | Lead |

Exit: the bench world drives end to end with cells and the render origin; a crowd of 1,000 at tier 1–2 draws.

**Wave 3: HLOD, tiers, tools** (parallel):

| Task | Files | Model |
|---|---|---|
| T20 HLOD `approximate`: proxy, UVs, ray bake through the lightmap core, atlases | `models/hlod/approximate.ts`, `bake.ts` | Lead |
| T21 HLOD runtime: draw rule, crossfade, their streaming | `render/hlod/selection.ts`, `scene/partition/service.ts` (T5's writer adds the HLOD ranges) | Large |
| T22 HLOD feeds: occluder stand-ins, VSM coarse casters and depth range, mesh fields | `babylon/virtualShadowCasters.ts` (0782's writer, through its port), `models/hlod/standIn.ts` | Large |
| T23 Crowd heroes: pool, promotion and demotion, gameplay queries | `plugins/crowds/runtime/heroes.ts`, `api.ts` | Lead |
| T24 Crowd impostors and VAT: bakes and draws | `models/crowd/impostor.ts`, `vat.ts`, `render/crowds/impostor.ts` | Large |
| T25 Crowd shadows and motion vectors | `render/crowds/shadows.ts` (through 0782's caster port) | Large |
| T26 World Partition panel and debug views | `editor/partition/PartitionPanel.tsx`, the view menu entries | Large |
| T27 Crowd-set inspector, Bake crowd, lanes overlay | `plugins/crowds/editor/` | **Small** |
| T28 Public API: `WorldPartition` facade, events, `prepare` with hold | `scene/partition/WorldPartition.ts`, `src/engine/index.ts` (one writer) | Large |
| T29 Tier fields and inspectors | `core/graphics.ts` (one writer, after 0784 T11) | **Small** |
| T30 Profiler rows and `stats` | `scene/partition/stats.ts`, `plugins/crowds/runtime/profiler.ts` | **Small** |

**Wave 4: scale-out** (parallel):

| Task | Files | Model |
|---|---|---|
| T31 Bench world generator, crowd lanes, stations, gates | `samples/nightcity/tools/generate.mjs` (one writer, after 0784 T32), `tools/nightcity-bench/*` | **Small** |
| T32 Terrain tiles: grid key, edge levels, collider per tile | `plugins/terrain/runtime/tiles.ts`, `quadtree.ts` (one writer) | Large |
| T33 Range reads in `serve.mjs` and the export's archives | `serve.mjs` (after 0781 T19), `src/export/` partition step | **Small** |
| T34 Relevancy by cell (after the owner's review) | `net/replication/` relevancy module | Large |
| T35 Opt-in recycling of prefab instances | `scene/partition/recycle.ts` | Large |

**Wave 5: finish:** the A/B runs and gates in the build log; the affected e2e specs once on the merged result by the
coordinator; implementation status; the guide pages (partition, precision, crowds).

**Hotspots (one writer each, shared with 0780–0785):** `patches/@babylonjs+core+9.32.0.patch` (0781 T8),
`core/graphics.ts` (0784 T11), `models/lod/worker.ts` (0781 T7, 0784 T3), `babylon/virtualShadowCasters.ts` (0782
T13), `render/frameGraph.ts` (0784 T19/T40), `samples/nightcity/tools/generate.mjs` and the bench scripts (0780
W1-E/F, 0781 T17, 0784 T32), `serve.mjs` (0781 T19), `gpuKernels/binning.ts` (0781's lead), `src/engine/index.ts`.
M8's own: `core/World.ts`, `scene/partition/service.ts`.

**Small-model tasks** are those whose contract fixes the answer: T1, T2, T3, T4, T7, T27, T29, T30, T31, T33. The
service, activation, the render origin's spread through the renderer, the kernels and the patch stay with leads.

## References

- **Unreal Engine 5.9 documentation** (dev.epicgames.com, read 2026-12-16; Unreal source not read, 0779 §6):
  - "World Partition in Unreal Engine": one persistent level and grid cells; Unloaded, Loaded, Activated; streaming
    sources (player controllers by default, `ForceUsingCameraAsStreamingSource`); Cell Size 12,800 cm and Loading
    Range 25,600 cm by default; Loose Hierarchical Grid doubling per level; placement by bounds centre; Is 2D;
    `wp.Runtime.MaxLoadingStreamingCells` 4; Data Layers overriding cell state; HLOD partitions per runtime partition.
  - "World Partition - Hierarchical Level of Detail": HLOD Layers, a proxy mesh and material per cell, layer
    builders (instancing, merged, simplified, approximated).
  - "Large World Coordinates in Unreal Engine 5": double-precision gameplay types; WORLD_MAX; Chaos on doubles.
  - "Large World Coordinates Rendering in Unreal Engine 5": translated world space ("convert to a translated world
    space as soon as possible"), tile + offset LWC types (256k tile), DoubleFloat `FDFVector` high and low parts.
  - "Streaming Improvements for Dense Worlds in The Witcher 4 Unreal Engine 5 Tech Demo" (Unreal Fest Orlando 2025)
    and the UE 5.6 Fast Geometry Streaming plugin (static geometry registered without actors, constant frame rate).
  - Mass Gameplay and MassCrowd: representation LOD (high-res actor, low-res actor, instanced static mesh, none);
    City Sample.
- **Unity:** Entities 1.x manuals "Scene streaming overview", "Load a scene", "Scene section overview" (sections
  loaded independently, meta entities kept on unload, references within a section or section 0); blog "Animation
  Instancing: SkinnedMeshRenderer" (2018-04-16).
- **Godot** (MIT), `godotengine/godot` at `06540d0`: `servers/rendering/renderer_rd/shaders/forward_clustered/
  scene_forward_clustered.glsl:188-212` (two-sum and `double_add_vec3`), `:415-440` (model-view translation in
  emulated doubles); `scene_forward_clustered_inc.glsl:373-376` (`model_precision`). `godotengine/godot-docs` at
  `a272665`: `tutorials/physics/large_world_coordinates.rst:75-99` (precision table), `:129-149` (emulated doubles;
  origin shifting), `:163-174` (8,192 m guidance); `tutorials/3d/visibility_ranges.rst` (visibility ranges as HLOD).
- **Crowds:** Dudash, "Animated Crowd Rendering", GPU Gems 3, ch. 2 (2007); Cournoyer and Fortier, "Massive Crowd on
  Assassin's Creed Unity: AI Recycling", GDC 2015 (GDC Vault 1022141; summaries only); Babylon.js 9.32
  `BakedVertexAnimation/bakedVertexAnimationManager.js`, `ShadersWGSL/ShadersInclude/bakedVertexAnimation.js`.
- **CD Projekt RED:** "Building Night City: The Technology of Cyberpunk 2077", GDC 2023 (GDC Vault 1028981; abstract
  only).
- **Babylon.js 9.32.0** (`node_modules/@babylonjs/core`): `Materials/floatingOriginMatrixOverrides.js:96-155`,
  `scene.pure.js:399-427, 1593-1596, 2304-2315`, `Engines/abstractEngine.pure.js:1175-1177`,
  `Meshes/mesh.pure.js:1725-1782`.
- **This repo:** `scene/SceneManager.ts:131-206`, `core/World.ts:216-243, 938-975, 1147-1158, 1248-1271`,
  `core/LocalToWorld.ts:16`, `core/Transform.ts:198`, `player/main.ts:44`, `scene/projectFiles.ts`,
  `net/codec.ts:2-19`, `render/skinning/skinKernel.ts`, `plugins/animation/runtime/components/Animator.ts:74-100`,
  `gpuKernels/rangeAllocator.ts`, `gpuKernels/itemKernelWebgl2.ts`, `models/lightmapUv/xatlas.ts`,
  `samples/nightcity/tools/generate.mjs:21-44`, `samples/nightcity/scripts/behaviors/SidewalkWalker.ts`;
  ADRs 0351, 0370 (`:184` the character budget), 0615, 0689 (`:115`), 0754, 0770, 0781 (§3, §6, §7), 0782 (§1,
  `:542`), 0784 (§2, `:694`); [the render program](../plans/2026-12-render-program.md).

## As built: wave 1

Contracts and T1–T11 on `claude/m8-wave1` (2026-12-17). Nothing is wired into the player, the editor or the renderer
yet; that is wave 2 onward.

- **Contracts:** `scene/partition/types.ts`, `cellFile.ts` (header, rows), `service.ts` (the `PartitionService` port
  and its loader, activator, clock and view-test ports), `render/staticBlocks.ts`, `render/renderOrigin.ts`,
  `core/renderOrigin.ts`, `models/hlod/types.ts`, `render/crowds/layout.ts` (WGSL generated from the records),
  `plugins/crowds/runtime/types.ts`. The binning move to `gpuKernels/` was left to 0781's lead.
- **T1–T7:** the loose grid (`grid.ts`; keys packed in a safe integer, `cellSpan` for allocation-free range walks); the
  cell entry and archive (`cellFile.ts`, deflate only when smaller); settings and the `Streaming` and `StreamingSource`
  components (`settings.ts`, `components.ts`; not exported or in Add Component until T28); the buffer pool
  (`bufferPool.ts`); the streaming service and its sources (`service.ts`, `sources.ts`; dense per-level tables, no
  boxed keys); asset residency (`assetResidency.ts`); render-origin maths (`core/renderOrigin.ts`).
- **T8 (D12):** `World.tPos` and the world matrices are `Float64Array` in their own commit. `worldMatrix(e)` still
  returns a single-precision copy because the frozen navigation runtime declares a `Float32Array` return
  (`NavigationWorld.ts:177`); `worldMatrix64(e)` gives the doubles. Positions no longer round to single precision when
  written.
- **T9:** the crowd simulation (`lanes.ts`, `grid.ts`, `sim.ts`): population ring, steering with a hash grid, crossings,
  locomotion clips, tiers with 10 % hysteresis.
- **T10:** clip palettes through a `PoseSampler` port (`models/crowd/palettes.ts`); the editor's bake drives the
  animation core through it later. Reduced skeleton by Humanoid roles, weight remap.
- **T11:** the `merged` HLOD builder (`models/hlod/merge.ts`) and an `hlod` request in the import worker's protocol
  (`models/lod/workerGenerator.ts`; `worker.ts` only calls it).
- **Steady-frame tests** (no allocation, best of five sampled runs) cover the service tick, the buffer pool, asset
  residency's tick and the crowd step.
- **To measure (wave 0 spikes):** S1 streaming budgets (defaults kept: 2 ms, 4 cells, 256 colliders, 64 nodes, 8,000
  rows a frame), S2 the cost of double-precision propagation, S3 HLOD error and triangle counts (merged default 0.5 m),
  S4 crowd step ms at 5,000 agents, palette bytes, f16 palettes, the tier 3 gate.

## As built: wave 2 (part A)

T12, T13, T15 and T18 on `claude/m8-wave2a` (2026-12-17). The pieces work through their ports and are tested headless;
the facade that wires them into a World (T28), the static block's apply half (T14) and the crowd draws (T19) are later
tasks.

- **T12, the classifier and the build.** `scene/partition/classify.ts` sorts nodes into static, actor groups (an
  instance goes whole; references join by union-find; a group with a persistent member, or with no bounds, is
  persistent), persistent, and forced modes inherited; LOD members go to their group's cell. One rule beyond §1.2: a
  **manager** (an `auto` node that can't be static and has no bounds of its own, such as a root holding a clock
  behaviour) is persistent alone and doesn't pull its subtree with it; without it a whole city went persistent.
  Problems: forced static that can't be, a static node referenced, too large for the top level, past the physics
  extent, a layer on a persistent node. `editor/partition/build.ts` writes draw and collider rows, the `statics`,
  `lodGroups`, `shapes` and `actors` sections (`cellSections.ts` types them), layer runs, the manifest and the
  persistent scene, with a content hash and the cache folder `.myco/partition/<hash>`; `tools/partition.mjs` runs it
  headless (`--status` exits 1 when stale).
  - Contract extensions to `cellFile.ts`: `DRAW_FLAGS` gained `MATERIAL_SET`, `NO_DECALS`, `NO_DISTANCE_FIELD` and two
    occlusion-role bits (5–6, `OCCLUSION_ROLES`) below the layer bits; `CellHeader.layerRuns` groups rows by content
    layer.
  - Scripts' node names: only string literals passed to `find(` count as references (a scan of every string literal
    made false references).
  - The cell's asset table holds full mesh references (`model.glb#mesh`). Terrain colliders stream with their terrain
    tile (§1.9) and are skipped. Prefabs named by actor fragments aren't in the cell's asset table yet: the persistent
    scene's load has them; streaming them with the cell is a follow-up.
  - Night city (copy with partition on): 42 cells, 15,724 draw rows, 0 collider rows, 22,525 static nodes, 1,348 actor
    nodes, 572 persistent, 375 KB of cells, 3.9 s on the build machine (Node, one thread).
- **T13, the loader.** `cellLoaderCore.ts` is the worker's work (open: head and TOC; load: range read, inflate, copy into
  the pooled buffer, check magic, version, key and whole rows, parse and check the JSON sections; cancel: abort, the
  buffer still comes back); `cellLoader.worker.ts` wires it to `self` with an HTTP range fetch that also accepts a 200.
  `cellLoader.ts` is the game thread's `CellLoader`: buffers from the pool sized from the TOC, asset references in
  residency, loaded when both are done, views over the buffer for activation (`cell(key)`). Loads carry an id, so a
  cell cancelled and wanted again has two loads in flight safely. JSON sections are parsed in the worker and
  structured-cloned back (S1 measures whether that clone is worth moving).
- **T15, activation.** `activation.ts` is the `CellActivator`: rows shown in one call, colliders added up to
  `collidersPerFrame` a frame, actor groups spawned up to `actorNodesPerFrame` nodes a frame (a group bigger than a
  frame's budget goes alone), all by content layer; deactivation reverses it in the same budgets. Budgets restart when
  the deadline changes (one per service tick); a hold has none. Allocation-free once a cell's progress record exists.
  - Deviation: `start()` runs at the World's next step through the ordinary lifecycle, not in per-cell budgeted slices
    of `runPendingStarts`; `awake` and `onEnable` run as each group is made.
  - `cellActors.ts` instantiates groups with `instantiateFile` under the partitioned scene's node.
  - The physics plugin's `cellBodies.ts`: `CellColliders` (one fixed body per cell at origin less the physics origin;
    mesh shapes through a port, skipped and counted without one) and `BodyFreezer` (dynamic bodies over a cell not
    active made kinematic with their velocities kept, checked once a second; `dynamicBodies(world)` lists them). The
    frozen count isn't a Profiler row yet (T30).
  - Navigation (frozen, needs only): a navmesh tile set per cell, added on activation and removed on deactivation
    through the same `CellActivator` slices; tiles keyed by cell key; links across cell borders baked with both cells.
- **T18, crowd kernels.** `render/crowds/rules.ts` holds the decisions in KSL (clip frames and blend, palette cadence,
  plane and distance culling, LOD slots, the bin map entry, the pyramid level and test), tested as JavaScript.
  `culling.ts`: clear, count (writing each agent's bin and its `CrowdAgentView`) and scatter at 64 invocations, the
  prefix sum in one workgroup of 256 (it zeroes counts again for the scatter's cursor), with the `CrowdCulling` host;
  `palette.ts`: the palette pass (a bone a row per invocation, double-buffered by frame parity, tier 2 copied on its
  off frames, culled agents skipped) with the `CrowdPalettes` host. WGSL validated by naga.
  - Deviations: the count, prefix and scatter are crowd-local until the binning move into `gpuKernels/`; occlusion is
    one phase against last frame's pyramid at this frame's position.
- **To measure:** S1 the worker's fetch, inflate, parse and clone per cell; activation's colliders and nodes per
  frame against the 2 ms budget; S4 the palette pass and culling on GPU (0.15 ms and 0.1 ms targets).

## As built: wave 3

T28, T29, T30, T21, T23 and T26 on `claude/m8-wave3` (2026-12-17). T20, T22, T24, T25 and T27 are not built.

- **T28, the facade.** `WorldPartition` (static, on `World.require()`): `enabled`, `isActive`, `stateAt`, `prepare(point
  | bounds, { radius, hold })`, `setLayer`, `layer`, `onCellActivated`, `onCellDeactivating`, `stats`; `Streaming` and
  `StreamingSource` are exported and in Add Component (category "Streaming"). `SceneManager.load` of a scene whose
  partition is on and built loads the persistent scene, opens the manifest and archive (`runtime.ts`'s
  `openPartition`) and starts a `PartitionRuntime` at the swap; it ticks after propagation (also in held frames, so a
  held `prepare` streams), stops when its scene node goes or its World is destroyed. A scene with partition on but no
  build loads whole, with one warning. The renderer and physics plug in through `scene/partition/ports.ts`
  (`render/partitionPorts.ts`: main camera as default source, the tier's budgets and fade frames, HLOD selection;
  the physics plugin's `partitionCells.ts`: cell colliders and the body freezer).
  - One partition per World (a second partitioned load replaces the first). `WorldLifecycle.holdForStreaming()` is new.
  - Fixed in `service.ts`: content layers other than the default didn't stream until `setLayer` (masks start all
    active now).
  - Not yet: the rows port (T14) is absent, so static rows don't draw; residency's model release is a no-op (the model
    cache has no unload); scene-load readiness doesn't wait for the first cells (use `prepare` with `hold`).
- **T29.** Tier fields `streamingBudgetMs`, `maxLoadingCells`, `collidersPerFrame`, `streamingMemory` (MB),
  `hlodFadeFrames`, `crowdDensity`, `crowdTierDistances`, `crowdMaxVisible`, `crowdHeroes`, `crowdShadows`
  (`near`|`all`), with their rows in Project Settings' tier inspector. Defaults are estimates until S1 and S4.
- **T30.** `stats.ts` (cells by state, pending, streaming ms, over-budget frames, pool misses, bytes resident, assets in
  use and idle, load failures, frozen bodies, HLOD proxies loaded and drawn) and the Play Stats table "World Partition";
  `plugins/crowds/runtime/profiler.ts` (agents per tier, simulation ms, heroes, promotions a second; not registered
  until a `Crowd` component exists).
- **T21.** The service streams HLOD proxies by their layer's `loadRange` (an "always" layer at once), kept within half
  their HLOD cell's edge, sharing `maxLoadingCells` with cells (cells first). `render/hlod/selection.ts`: coarse to
  fine, a proxy draws when it is ready, no cell it stands for is shown, its parent isn't drawing, and not every child is
  ready (then the children draw): the finest loaded layer, never over a shown cell, a coarser proxy kept while finer
  ones load. Opacity steps over `hlodFadeFrames`. `hlodLoader.ts` range-reads `hlod.mycocells` and keeps the bytes;
  decoding a proxy into a static block and drawing it waits for T14 and T20's proxy format.
- **T23.** `heroes.ts`: a pool made up front behind `HeroPort` (poses as typed-array rows); promotion within 6 m of a
  source or by gameplay (pinned until `demote`), demotion past 6.6 m with the hero's locomotion state copied back and
  the agent projected onto its lane; refusals counted. `api.ts` (`CrowdApi`): `overlap`, `raycast` (vertical capsules,
  a 2D DDA over the hash grid), `promote`, `demote`, `agentPosition`, `count`, `stats`, `react` (stop, or flee at the
  fastest clip's speed, for 4 s). The grid is rebuilt at the end of each step (a lazy rebuild inside a query made the
  optimised query allocate). The `Crowd` component and the crowds plugin's manifest have no task yet.
- **T26.** `editor/partition/PartitionPanel.tsx` (on demand, beside Worlds): Build into `.myco/partition/<hash>/`,
  served to `Assets` with the folder resolver so play streams it, read back from the cache in a later session; report,
  problems, and an SVG map (content by bytes, streaming state in play, HLOD layers); a click selects a cell's nodes. The
  debug views are a scene-toolbar popover ("Partition": cells by level or play state, HLOD borders by layer) drawn as
  editor overlay lines, not new draw modes. Rebuild all (every partitioned scene) is not built.
- **Steady frames:** the streaming glue, HLOD selection and the crowd's step, heroes and queries allocate nothing after
  warm-up. Not counted: `performance.now()`'s boxed double in the partition clock and the service's own double
  arithmetic at fractional positions (about 130 bytes a frame; the service's own test uses whole-number positions).
- **To measure:** S1 (the defaults above), HLOD streaming bytes and selection cost at the night city's scale, crowd
  queries' cost at 5,000 agents.

## As built: renderer tasks

The binning move, T16, T17 and T14's gather half on `claude/m8-render` (2026-12-17). T14's Babylon apply half, T19,
T25 and T22 are not built.

- **Binning move.** `gpuKernels/binning.ts` holds the prefix sum (`binPrefixWgsl`, Hillis–Steele in one workgroup of
  `BIN_PREFIX_LANES`) and the scatter slot (`binScatterSlotWgsl`), with the chunking rules in KSL (`BINNING_RULES`).
  The cluster bin kernels and crowd culling both compile them. `vsm/cull.ts` keeps its own sequential prefix sum.
- **T16, render space.** `render/renderOrigin.ts`'s `RenderSpace` (one per World) is the packet field: the
  `BabylonRenderer` picks the origin from the main camera's f64 position each sync. Drawing code reads node matrices
  through `renderSpace(world).matrix(world, e)` (f32, world − O, from `worldMatrix64`), and a guard test
  (`tests/renderSpaceGuard.test.ts`) keeps it off `world.worldMatrix`. Kept history follows the origin
  (`OriginFollower`, `rebaseTransform`): the temporal cut detector, GI and many-lights clip, volumetric fog's previous
  view and auto exposure. Caches re-place on the origin epoch: meshes, membership, occlusion and the distance-field
  feed. The editor's guides, icons and world-space lines draw through translate(−O). Picking and gizmo maths stay in
  world space in doubles.
  - Deviations: listeners are pulls (epoch or `OriginFollower`), not registrations. Particles' live world-space state
    isn't shifted on a rebase, so it jumps by the move. World-anchored noise (water foam, fog noise, wind sway)
    pops on a rebase. Water wakes, impacts and the wave field stay in world space.
- **T17, integer grid origins.** A rebase moves each grid by whole cells instead of resetting it.
  - Distance field: `FieldInstanceTable.rebase` and `MergeSchedule.rebase` run through
    `DistanceFieldFrame.originShift`. A clipmap keeps its texels when the move is whole periods. Otherwise that
    clipmap re-merges: the 409.6 m clipmap 3 under an odd 1,024 m step, which is an owner decision, below.
  - GI: probe clipmaps keep their slots and history where the grid divides the move (`GiFrame.originShift`) and
    re-trace otherwise.
  - VSM: sun levels are anchored in the world. The translation `R·O − anchor` is computed in doubles and re-anchored
    past 4 km, which redraws that level. Caster rows and local-light poses move with the space. A re-send within a
    millimetre on the rebase frame is no change.
  - No shader changed.
- **T14, the gather half.** `StaticBlocks` (`render/staticBlocks.ts`) implements activation's `CellRowsPort` over a
  `StaticBlockSink`, with one call per cell. Show takes a layer mask, and the add command carries the layer runs.
  `staticRowMatrix` places a row in render space.
- **Owner decision:** clipmap extents. With powers of two (64, 128, 256, 512 m) every clipmap would keep its texels
  across any rebase. The current 51.2 m base leaves clipmap 3 re-merging on odd steps.

## As built: wave 4 (T31, T32, T33, T35)

- **T31.** `generate.mjs --world N` (`world.mjs`) writes N × N districts outside the sample (`test-results/nightcity-world/`):
  each is the city, built by the same generator with a seed of its own (the module is imported once per district with a
  query), under a `District i,j` node at its centre, ids prefixed; eight 2,048² facade sets (`textures/sets/<k>/`, the
  1,024² maps drawn at twice the size, nearest); the road's margin dropped so districts share border streets;
  `settings.partition` at §1.11's 128 m cells and 256 m activation. A 2 × 2 world partitions headless in under a minute
  (142 cells, 63,301 draw rows, 5,424 actor nodes). The world's corner at ±1,776 m can't hold (2,400, 1.7, 2,400); the
  corner station is the last crossing, (1,702, 1.7, 1,702), 2.4 km out. The sample gains
  `crowd/sidewalks.crowdlanes.json` (`lanes.mjs`: a loop down the middle of each sidewalk, two crossings per street
  between blocks, density 1 = the 250 walkers) and two crowd views ("crowd", pose 3; "overhead"); its other files are
  byte-identical. `PartitionStation.ts` (drive laps there and back at 30 m/s, teleport without then with hold, rooftop,
  corner) reports streaming ms, cells pending, frames over budget, spikes (over 2 × the median and counted over budget
  by the service) and pool misses per view. `compare.mjs`: `comparePartitionStation` (world streams, pool misses after
  the first lap, counts ±3 % per station, and on a GPU p99 ≤ 1.25 × p50, no spike, GPU p95 at rooftop and corner) and
  `compareCrowdStation` (5,000 agents against the baseline, 250 agents against 250 walkers, no pool miss or hero
  refusal in 60 s); timing gates skip in software rendering. `run.mjs --station partition [--world N] [--laps N]`
  generates, partitions, exports and serves (with range reads). Not built: the crowd station's page script and the
  walker/crowd A/B mode, which wait for the `Crowd` component.
- **T32.** `tiles.ts`: a tile's grid key in `Terrain.tile` ([ix, iz], packed to a small integer), `tileProblems` (duplicate
  keys, origins off the grid, mismatched size or resolution), `weldTileSeams` (shared border samples averaged), and
  `TileSet`, which places each visible tile's selection and re-selects with its neighbours' edge levels until they agree
  (≤ 1 level across a seam, stitch bits set there). `quadtree.select` takes the neighbours' edge levels; `edgeLevels`
  writes a selection's. Tiles are actors to the classifier, so each tile's `TerrainCollider` streams with its cell.
  `weldTileSeams` is a tool function, not yet run on import. A navmesh per tile waits for navigation's thaw.
- **T33.** `serve.mjs` streams from disk with byte ranges (206, 416, HEAD), so a multi-gigabyte archive isn't read
  whole. The Node export runs a partition step (`export/partition.ts`, `partitionNode.ts`): a scene whose settings
  partition it ships its build as `<scene>.partition/` (from the editor's cache when it is current, built otherwise),
  replacing older copies, the manifest regenerated. The editor's Export isn't wired to it yet.
- **T35.** `scene/partition/recycle.ts`: `Streaming.recycle` opts a prefab instance into a pool per prefab and overrides
  (16 each by default); a recycled instance is parked inactive and comes back with its subtree's active flags, local
  poses and components' declared fields as they were made, and its new pose. Data components keep their values.

## As built: wave 3 (rest)

The crowds plugin, T27, T24 and T20 on `claude/m8-crowds-hlod` (2026-12-17). Nothing here was run against a real scene
or rendered: bakes are tested on tiny synthetic inputs; the real runs are on a desktop.

- **Crowds plugin.** `myco.crowds` (category Animation, depends on `myco.animation`). `Crowd` component (`set`,
  `lanes`, `capacity` 5,000, `seed`, `density`, `range` 256 m, `heroPrefab`) on scene data and prefabs, with the
  `CrowdApi` queries on it (`running`, `count`, `stats`, `overlap`, `raycast`, `promote`, `demote`, `agentPosition`,
  `react`). The World service `myco.crowds` (game, play, server; not the editor World) starts each enabled Crowd once
  its assets are loaded, steps it around the World's streaming sources (else the main camera), restarts it when its
  fields or the tier's crowd fields change, and writes one 32-byte row per drawn agent into `crowdFramesOf(world)`
  (`render/crowds/frames.ts`), the port the renderer draws from: rows relative to the origin the renderer fills,
  `HIDDEN` on promoted agents, `CASTS` up to tier 1 (`crowdShadows: "near"`) or 2 (`"all"`), fade 1. Heroes are
  `heroPrefab` instances (`heroPrefabs.ts`, the Animator playing the agent's clip). `CrowdApi.timed` turns on the
  step's clock (off by default: it allocates). Asset edits to a running crowd's set or lanes apply at its next start.
  Range is the Crowd's own field, not the partition's activation range.
- **T27.** Asset kinds `crowdset` (New Crowd Set; Inspector: archetypes, model, weight, radius, variants with one
  swatch per slot, clips with their model clip, speed and baked length, tier distances kept in order, Bake crowd) and
  `crowdlanes` (New Crowd Lanes; no lane editor yet: lanes come from a generator or JSON), and the bake's files.
  Bake crowd (`bakeCrowd.ts`, ports in `bakePorts.ts`): per model, every skinned part merged, palettes for the set's
  clips (`models/crowd/trackSampler.ts` samples the imported clips' bone tracks), the reduced skeleton, VAT and
  impostor; each clip's length and in-place speed written back. The scene toolbar's "Crowds" popover: lanes (walk,
  crossings, closed crossings) and, in play, agents by tier as editor overlay segments. Play Stats "Crowds" table
  (reading it turns on step timing). Not built: a per-tier agent preview in the scene view (it needs the T19 draws), a
  lane editor.
- **T24.** `models/crowd/`: `crowdFile.ts` (container: magic, version, JSON header, 4-aligned sections),
  `clipsFile.ts` (`.crowdclips`: full and reduced palettes, kept bones), `vat.ts` (`.crowdvat`: positions and normals
  as RGBA32F, rows wrapped at 4,096 texels), `impostor.ts` (`.crowdimpostor`: a CPU raster of 8 directions × 16 frames
  per clip, 64 × 128 tiles, colour + coverage and view-space normal). `render/crowds/impostor.ts` holds the rules both
  sides share (layout, `CROWD_FAR_RULES` in KSL: VAT texel, impostor direction, frame, tile and rect). The far mesh is
  the model's own skinned mesh (no separate far LOD yet).
- **T20.** `models/hlod/approximate.ts` (one mesh: every surface merged and simplified to `texel`, downward and
  unreachable faces culled by CPU rays, xatlas UVs into an atlas sized by area, at most 2,048², 1,024² at 1 m a texel
  or coarser), `bake.ts` (texels rasterised in UV space, a ray in along the normal from `2 × texel` out, the hit
  material sampled through `HlodMaterialSampler`; albedo + coverage, object-space normal, ORM, emissive ÷
  `emissiveScale`; dilated) and `rays.ts`.
  - Deviation: the rays use a TypeScript BVH behind the `HlodRayCaster` port, not the lightmap core: its wasm build
    exposes only the atlas and probe jobs. A ray-query entry point in `lb-core` can fill the port later.
  - Deviation: the normal atlas is object space from the sources' vertex normals; normal-map detail isn't baked.
  - Not yet: the import worker's `hlod` request still builds only `merged`; routing `approximate` needs the editor's
    material sampler (textures decoded in the worker, shader graphs' GI colour) and the proxy writer naming the baked
    material and its four textures.

## As built: cleanup

- **HLOD approximate in the editor (§2.2, §2.3).** The import worker's `hlod` request (`models/lod/workerGenerator.ts`,
  `buildHlodProxy`) builds `approximate` as well as `merged`, from the request's material table
  (`models/hlod/materialSampler.ts`: `materialTableSampler` over decoded textures, bilinear and repeating; albedo and
  emission sRGB-decoded; roughness × G, metalness × B, occlusion by strength; an unknown material samples grey) and
  returns the proxy with its atlases. The editor fills the table (`editor/partition/hlodMaterials.ts`): built-in
  materials with their textures decoded (PNG through `core/png`, others through `createImageBitmap`, at most 256² a
  texture), shader-graph materials as their flat GI colour (`render/gi/materialColors.ts`), unlit ones as emission, and
  model surfaces as `model:<mesh index>:<surface>:<mesh>`. `editor/partition/hlodBuild.ts` (`buildHlods`, `addHlods`)
  groups each layer's static meshes into its HLOD squares (the selection's rule: a cell belongs to the square holding
  its centre), builds a proxy per square and writes `hlod.mycocells` with the manifest's `hlodCells`. The World
  Partition panel's Build, `tools/partition.mjs` and the Node export (`export/partitionNode.ts`) all run it; the panel
  lists each layer's proxies.
  - The proxy entry (`models/hlod/proxyFile.ts`): `MYCOHLOD`, a version, a JSON header (cell, layer, origin, world
    bounds, triangles, materials, and for an approximate proxy the baked material's name `hlod/<layer>/<x>_<z>`, its
    four textures `.albedo.png`, `.normal.png`, `.orm.png`, `.emissive.png`, `emissiveScale` and `normalSpace:
    "object"`), then the proxy as `.mycomesh` bytes (`HLOD_PROXY_BAKE_SETTINGS`) with the four atlases embedded as PNG.
    The renderer's decode adapter reads it with `readHlodProxyEntry`.
  - Deviation: the albedo and emissive atlases are sRGB-encoded (they were linear bytes); the normal atlas stays object
    space, so a draw must not read it as a tangent-space `normalMap`.
  - Deviation: merged and approximate read each source's LOD level 0, not the level matching the switch distance.
    The instanced and impostor builders aren't built: their layers are reported as skipped.
  - The partition hash counts the HLOD description, so every existing partition cache rebuilds once.
- **Export (§1.3).** The editor's Export (`editor/exportBuild.ts`) passes `editorPartitionBuilder`
  (`editor/partition/partitionBuilds.ts`): this session's build when its hash is current, else the cache, else a
  fresh build; a partitioned scene ships `<scene>.partition/`.
- **Terrain seams (§1.9).** `weldTileSeams(a, b, side, keep)` takes `keep: "a"`; `weldTerrainTile`
  (`plugins/terrain/editor/terrainEditing.ts`) welds a tile with its ±1-key neighbours of the same resolution. The
  terrain session's flush welds after every heights write: an import averages the shared edge, a brush stroke keeps
  the edited tile's edge; the neighbours it changed are saved too. Deviation: the neighbours' weld isn't in the undo
  history.
- **Stats (T35).** `WorldPartition.stats` has `recycleReused`, `recycleMade`, `recycleRefused` and `recyclePooled`,
  and the Profiler an "instances recycled" row.
- **Night city (§4.10).** `generate.mjs` writes `crowd/walkers.crowdset.json` (the Rigged Figure, its four jackets as
  variants, idle and walk at the walkers' graph's 1.322 m/s) and an inactive **Crowd Agents** node (capacity 6,000,
  range 900 m: every lane from anywhere in the city). The walkers stay the city's crowd until the crowd draws and its
  bake is committed. `scripts/bench/CrowdStation.ts` (`station=crowds`; `run.mjs --station crowds`) measures
  crowd1000, crowd2500 and crowd5000 at pose 3, 60 s at 5,000, overhead and the walk at 1,000, then the 250 walkers
  against 250 agents, densities divided by the tier's `crowdDensity`. Pool misses are frames the lanes asked for the
  whole capacity; no `heroPrefab` yet (a hero needs a lane-following mover), so promotions and refusals read 0.

## As built: renderer tasks (rest)

T14's apply half, T19, T25 and the T22 draw path on `claude/m8-render2` (2026-12-17). Nothing was rendered: the checks
are unit tests on NullEngine and a fake WebGPU device, and naga on the WGSL. The GPU checks are on a desktop.

- **T14 apply half.** `babylon/staticBlocks.ts` takes cells' static rows into the mesh batches and the cluster table
  through the static block route, with their lights, decals and distance-field rows.
  - Gaps: a LOD group draws LOD0. Probes and fog volumes are skipped. Decals have no distance fade.
- **T19.**
  - The `MYCO_CROWD` vertex fill is in the Babylon patch (`WebGPUShaderProcessorWGSL.MycoCrowdFill`). It pulls the
    position, normal, tangent and world matrices from storage buffers in group 3, keeps UV and colour, and runs before
    `main`.
  - `render/crowds/fill.ts` holds the fill's rules (KSL), its WGSL and its table. `render/crowds/agents.ts` holds the
    agent table: rows moved into this frame's render space, last frame's rows kept. `render/crowds/view.ts` moves the
    held pyramid's matrix on a rebase.
  - `babylon/crowdVertexPull.ts` is the material plugin. `babylon/crowdDraws.ts` handles the bakes, the bins (skinned,
    VAT, impostor), the carriers with `drawIndexedIndirect` records, and the main view's, range and caster cullings.
    It also runs the palettes.
  - The mesh feature owns the carriers and lists them in the main view only.
  - Deviations:
    - Crowds draw in the main view only.
    - There is no WebGL2 path.
    - LOD1 draws LOD0.
    - Tier 2 uses the full palette, not the reduced skeleton.
    - Morph targets and non-skinned parts are skipped.
    - The impostor's normal atlas is unused.
    - The tint is vertex colour red times the slot count.
- **T25.**
  - The KSL rule `crowdSkipsPass` (`render/crowds/shadows.ts`) and `CULL_FLAGS.CASTERS` bin only agents marked `CASTS`.
  - Each skinned carrier has a caster twin, drawn only while a shadow-depth effect is bound. The twin's material is a
    `ShadowDepthWrapper` clone, marked as moving, so 0782's feed draws the twin through its Babylon-path page draws.
  - The twin's box is the casting agents' box (`CrowdCasterBounds`).
  - Motion vectors come from the fill (last frame's row and palette). They need stable rows, below.
- **T22.**
  - `render/hlod/proxies.ts` is the partition's HLOD view. It decodes loaded entries (two a frame), selects over the
    decoded proxies only, and drops a proxy's meshes when it unloads. `PartitionHlodInput` gains `proxyBytes`.
  - `babylon/hlodProxies.ts` draws proxies as static meshes at `origin − O`, crossfaded, and lists them as shadow
    casters, so their boxes grow the sun's depth range.
    - A merged proxy draws its material assets.
    - An approximate proxy draws its albedo, ORM and emissive atlases. The emissive is scaled by `emissiveScale`.
    - The object-space normal atlas is not bound.
  - `models/hlod/standIn.ts` builds a trimmed 512-triangle occluder stand-in.
  - Not built:
    - The stand-in isn't written into proxy entries or fed to 0543's buffer.
    - Proxies have no mesh fields.
    - Casting isn't limited to coarse levels.
    - The depth range doesn't shrink.
- **Plugin change needed (crowds):** motion vectors read row *i* of last frame as the same agent. `upload.ts` compacts
  rows, so an agent changes rows between frames. Keep agents at stable slots, with undrawn rows `HIDDEN`, or carry an
  id.
- **Not built:** the rebase gaps. Particles' live state isn't shifted on a rebase. Water wakes, impacts and the wave
  field don't follow render space. World-anchored noise is still read from render position, not render position plus
  origin.

## As built: the last gaps

On `claude/m8-final` (2026-12-17). Nothing was rendered: unit tests on NullEngine and a fake WebGPU device, KSL rules as
JavaScript, naga on the changed WGSL.

- **Stable crowd rows (T25 follow-up).** `plugins/crowds/runtime/upload.ts`'s `CrowdUpload` writes agent slot *i* to
  row *i*; free and undrawn slots are `HIDDEN`. A slot whose generation changed gets `AGENT_FLAGS.NEW`, and the fill
  rule `crowdHasHistory` gives it no motion vector. `render/crowds/agents.ts` starts each crowd at the sum of the
  earlier crowds' capacities, so rows don't move when another crowd changes size.
- **Rebase gaps (T16).**
  - Particles: world-space systems shift their live state, trails and rate-over-distance spawners by the origin move
    (`U.depth2.yzw`, in the KSL kernel, the JS kernel and WGSL trails). WebGL2 trail history is cleared on a shift
    frame, not moved.
  - Water: wakes, white water and bursts are placed in render space. Wake grain reads `p + origin`, with the origin
    taken modulo 10 km, the grain's period.
  - Grass gusts and fog-volume graphs read world position as render position plus the full origin. Their hashes
    aren't periodic.
  - Clusters: no change was needed. The early phase projects each instance's *previous* matrix through `pyramidClip`,
    and both are last frame's render space on a rebase frame. A crowd-style rebase of `pyramidClip` would misplace
    every instance. A test in `clusterDraws.test.ts` pins this.
- **T22 feeds.**
  - The builders' thread makes each proxy mesh's trimmed stand-in and its 0784 mesh field (`models/hlod/feeds.ts`).
    The entry stores them as a model's: `lods.occluder` with LOD0 as the only level, and `distanceField`. The header
    gains `casterTexel`, the layer's `error` or `texel`.
  - Occlusion (0543): `visibility/occlusion/pass.ts` adds the stand-ins of proxies drawn whole (opacity 1) at
    `origin − O`, within the budget the renderers left. A merged proxy needs an opaque material asset. Model-surface
    references don't occlude.
  - Distance field (0784): `distanceFieldFeed.ts` holds drawn proxies (opacity > 0) as still rows with their fields.
  - Shadows (0782): a caster row's last word is now `MIN_LEVEL`. The cull kernel skips sun maps finer than that level
    (`vsmLevelTakes`). A proxy's casters get `sunLevelForTexel(casterTexel)`.
  - The caster feed's bounds are now the union of the casters fed now, not grow-only. A sun level's depth range is
    made again when the casters sit more than three margins inside it.
