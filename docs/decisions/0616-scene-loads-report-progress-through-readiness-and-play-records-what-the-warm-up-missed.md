# 0616. Scene loads report progress through to readiness, a match World loads behind the screen it replaces, and play records what the warm-up missed

- **Status:** Accepted, amended by 0769 (readiness also waits for content features warm late) and 0819 (a load goes on past its deadline while its phase gets work done, to 120 s at most)
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0068, 0080, 0120, 0240, 0254, 0542, 0615 (the World lifecycle this uses)

## Context

The pirates sample stutters below 10 fps in the first part of a quick match. The particle and probe fixes of
2026-11-30 removed the per-effect costs. What's left, from code review (WebGPU can't be profiled headless here):

- **Pipelines the warm-up didn't predict are compiled when first drawn.** ADR 0120's hold covers a World's first
  frames only. After it ends, a missing pipeline compiles while the frame waits.
- **Content made by scripts isn't in any warm set.** `warmSet` (`scene/warmUp.ts`) reads scenes, prefabs, files
  that scripts name, and `settings.preload`. The arena's edge floats and buoys (`samples/pirates/scripts/client.ts`,
  `addComponent(MeshRenderer, …)` with `builtin:cube` and `models/flag.obj#Buoy`) are built from inline data, so
  none of those sources find them. Neither do effects a script picks at run time.
- **The variant report already sees every miss.** `VariantReport` (`render/babylon/warmUp.ts`, editor play mode)
  warns once per missed variant and names the node. The editor offers to add the node's prefab to
  `settings.preload` (`src/editor/scenePreload.ts`). Content with no prefab and no material file can't be added that
  way.
- **The match is shown before it is ready.** `LobbyClient.startMatch` (`net/lobby/client.ts`) creates the match
  client World and hands it the main view at once (`takeScreen` → `Engine._handView`). The arena scene loads later,
  when the server's `ArenaChosen` arrives. Its warm-up then runs while the World is on screen. After ADR 0120's hold
  (at most 3 s, ending at the first complete frame once content has loaded), everything still compiling stalls frames
  the player sees.
- **The server starts the match without waiting for clients.** `pirates.Match` (`rules.ts`) starts as soon as one
  ship is on the water, so a slow client joins a match already running.
- **Progress is partial.** `SceneManager.load(path, { onProgress })` reports texture preloads only. Models load
  unreported, the warm-up (`world.render.warmUp`) doesn't report, and progress jumps to 1 when it finishes. Probe
  captures, environment and sky prefiltering, GPU particle kernels and the first complete frame happen after `load`
  resolves and report nothing. The pirates sample passes no callback.

How others do it, for reference:
- **Unreal** records the pipeline states (PSOs) a playtest creates into a cache that ships with the game. It compiles
  them at first launch behind a progress screen. Since 5.1 it also precaches each component's PSOs when it loads, and
  can skip drawing it until they're ready (our ADR 0080 and 0120).
- **Unity** has `ShaderVariantCollection` and `GraphicsStateCollection`, both recorded in play and warmed on load.

WebGPU has no way to save compiled pipelines, so a recorded list can only tell the warm-up *what* to draw. It can't
skip the compile. The browser's shader disk cache makes later launches cheaper on its own.

## Decision

### 1. Load progress covers everything up to the first frame that compiled nothing

**`SceneManager.load` reports phases.** The callback gains a second argument; existing one-argument callbacks keep
working:

```ts
export interface LoadProgress {
  /** 0..1 over the whole load, phases weighted (below). */
  readonly progress: number;
  readonly phase: "assets" | "shaders" | "lighting" | "frame";
  /** Units done and in all in this phase (files, pipelines, captures). */
  readonly done: number;
  readonly total: number;
}
onProgress?: (progress: number, detail: LoadProgress) => void;
```

- **assets:** models, textures and material textures, one unit each. Models are counted, not just textures.
- **shaders:** the warm-up's draws. On WebGPU a unit is a pipeline that finished compiling asynchronously
  (`AsyncPipelines` already counts what's pending). This phase also covers particle effects' draws and GPU kernels,
  and world UI.
- **lighting:** probe captures (ADR 0542), the environment's and sky's prefiltering, and the warm-up again for probe
  copies after captures. On WebGPU the spherical-polynomial readback is asynchronous, so this phase waits for it too.
- **frame:** the first frame after the swap that skipped or compiled nothing. On WebGPU that means no blocking
  pipeline creation (`PipelineReadiness` sees both).
- **Weights:** fixed to start with: assets 0.35, shaders 0.45, lighting 0.15, frame 0.05. A phase with nothing to do
  counts as done. A recorded warm file (part 2) stores the last playtest's phase times; when it exists, those times
  become the weights.

**A load can be awaited to readiness.** `SceneManager.load` still resolves at the swap. A new
`SceneManager.whenReady(): Promise<void>` resolves once the World's last load has reached the end of its **frame**
phase: at once if nothing is loading, and it rejects if the load failed. For a World seen from another (a lobby's
match World), `WorldHandle` gains `loadProgress` (a getter, `LoadProgress | null`) and `whenReady()`, with the same
rules. ADR 0615 defines them with the rest of the handle. `LoadProgress` and
`LoadProgressCallback = (progress: number, detail: LoadProgress) => void` are exported from the public API.

**Readiness never waits forever.**
- A phase that stops progressing for 5 s counts as done, with a console warning naming what it was waiting on.
- A whole load reaches readiness within 15 s at most, whatever its phases do.
- That deadline is below the server waits that depend on it: the pirates match's 20 s, and the 15 s idle timeout,
  which the held World's network pump keeps from firing anyway.
- A World without a renderer is ready at the swap.

### 2. A match World loads behind the screen it will replace

**The view is handed over after activation, not at creation.** This uses ADR 0615's lifecycle:
- `LobbyClient.startMatch` creates the match client World with `WorldConfig.start: "held"` and a hidden surface the
  size of the main view. A new internal call, `Engine._prepareView(name)`, makes it; the view allocator keeps it
  hidden and draws it each frame.
  - A hidden surface doesn't make the World heard (ADR 0615).
- **Before the swap,** the World plays. It holds only its connection and the lobby's systems, so stepping is cheap,
  and it has to step to receive `ArenaChosen` and start the load. Its frames draw only the warm-up's hidden batches.
- **From the swap,** it is `held`:
  - No systems, scripts or physics step, and no sound starts.
  - The Engine's readiness work keeps it connected and up to date: the network pump, replication applying the newest
    state, and readiness frames drawn through `World.redraw`.
  - Readiness only counts frames that were drawn, and this World draws them, so it gets ready while hidden.
- **At readiness** (`whenReady()`):
  1. The client sends `ClientReady` and calls `activate()`.
  2. The arena's `start`s run hidden, in budgeted slices.
  3. The buoys and other content those `start`s create are warmed.
  4. When `activate()` resolves, `takeScreen` runs before the next frame:
     - the menu World is paused with a 300 ms audio fade;
     - `_handView` hands over the view, reusing the hidden surface.
  5. The match's first stepped frame is its first visible one.
- **While the match loads,** the menu World keeps playing:
  - It draws itself (its pipelines are already warm) and shows the lobby client's state, which gains
    `matchLoading: LoadProgress | null`.
  - It isn't paused until the hand-over.
- **ADR 0120's first-frame hold** still applies to a World shown at once (a game's first World, the editor). A World
  that becomes ready behind the screen is never held by it.

**The pirates sample shows a loading panel and the server waits for clients.**
- The menu's screen UI draws "Loading match" with a bar from `matchLoading`.
- `pirates.Match` keeps the match in `Phase.waiting` until every human player has sent `ClientReady`, or for 20 s at
  most. After 20 s it starts and the late client joins as now. Bots count as ready.
- The client's load always finishes before that 20 s wait ends, because its readiness deadline (part 1) is 15 s.

### 3. Play records what the warm-up missed, and loads warm it

**Recorded as content, not pipeline state.**
- When the variant report sees a miss, it also describes the drawn node as a warm item:
  - A `WarmMesh`: the entity's `MeshRenderer` mesh, material, slot materials and shadow flags, `blended` if the
    material blended.
  - A particle effect's asset path.
  - World UI.
- These are the items `warmSet` already produces. The warm-up then derives this tier's, these lights' and these
  probes' variants from them. A list of Babylon pipeline states would go stale with every tier change, light setup
  and Babylon upgrade.

**Recorded per scene, in a file beside it.**
- Items go under the scene the World last loaded, in `<scene>.warm.json` (for example `scenes/bay.warm.json`):
  `{ "format": "myco.warm@1", "meshes": WarmMesh[], "effects": string[], "worldUI": boolean, "phases": { … } }`.
- `phases` holds the last load's phase times in milliseconds, for part 1's weights.
- The editor merges new items when play mode stops. It dedupes them with `warmSet`'s mesh key and drops items whose
  assets no longer exist.
- It's an ordinary project file: under version control, reviewable in a diff, loaded and exported by the one project
  file module (ADR 0254).
- Recording is on in editor play mode, with the variant report. A project setting, `rendering.recordWarmUp`, turns
  it off.

**Loads warm it.** `warmSet(path)` merges `<path>.warm.json` when it exists, like `settings.preload`. Missing files
and missing assets are skipped.

**What still can't be recorded is still reported.** A mesh made in code with no asset reference (generated
geometry), or a variant that depends on run-time state no item describes, stays in the variant report's warning as
today.

**Clearing:** a "Clear recorded warm-up" command in the scene's context menu deletes the file.

### As built

- **§2, loading behind the screen:**
  - `ClientReady` is sent from the match client World's **first playing frame**, after activation, not before
    `activate()`: a held World runs no systems, so the client has no frame to send it from until it plays. The pirates
    client sends it once, from its first frame after the arena swapped in (`samples/pirates/scripts/lobby.ts`).
  - `takeScreen` hands the view over first, then pauses the menu (`audioFadeMs: 300`), in the match World's `onChange`
    listener that sees it enter `playing`, so both happen before the next frame.
  - `Lobby.matchLoading` is non-null from the lobby starting the match until the hand-over: progress 0 while the
    match World waits for the server to name its scene, then the load's own progress, and 1 while it activates.
  - The match client World takes the screen only once its first replacing load is ready. A `clientTemplate` World that
    never loads a scene stays hidden.
  - Leaving a match that's still loading unloads its World (`unload()`); one on screen is torn down at once, so the
    view and the menu come back that frame.
  - `Engine._viewStates()` reports a prepared World with `hiddenView` (and `extraView`, so the editor's game view
    doesn't tile it); it never takes input, even when focused.
- **§1, progress and readiness:**
  - **Where readiness lives.** `PipelineReadiness.ready` (`render/babylon/pipelineReadiness.ts`) runs the phases after the
    swap; the deadlines are `render/phaseRun.ts` (`PhaseRun`), shared with the scene loader. `SceneManager.load` sets the
    World's `readiness` and `activationReadiness` hooks the first time a World with a surface loads. They ask the World's
    surface when they run (`RenderSurface.loadReadiness`, `activationReadiness`), since a view can move to another World
    between loads. A surface without them (a test surface, a renderer that failed to start) is ready at once.
  - **The assets phase has no deadline.** A load waits for every model and texture before its swap, as loads always did;
    a slow download must not swap a scene in without its assets. The 15 s deadline counts from the end of the assets
    phase and covers the shaders phase before the swap and everything after it.
  - **A paused World is ready at the swap.** It draws no frames, so its lighting and frame phases could only end by their
    deadline; what it didn't compile compiles when it's next drawn.
  - **A match whose arena load fails** (before its swap, so it's never held) makes the lobby client set `Lobby.error`
    and unload the match World, instead of leaving the loading panel up.
  - **The shaders phase can go on after the swap.** A warm-up started while no frames are drawn (a game's first scene)
    resolves at once, so readiness first waits for the warm-up to drain, still as the shaders phase.
  - **Lighting units:** each live probe's capture, each capture's diffuse light readback in flight, the environment map
    (as `BabylonLighting.settled()` sees it: the scene's environment is the map), and the render features settling (the
    sky's bake, which already waits for its spherical polynomial). The phase also waits for the warm-up of the probes'
    material copies, and for one drawn frame, so it sees the new scene's probes.
  - **A clean frame** made no effect that wasn't cached, made no WebGPU pipeline blocking (`device.createRenderPipeline`,
    counted by `AsyncPipelines`), skipped no shown draw and wasn't held, and left no effect or pipeline compiling, with the
    warm-up idle and the content loaded.
  - **Activation readiness** warms the World's enabled MeshRenderers and ParticleSystems that no warm-up drew yet
    (`render/liveWarmContent.ts`; world UI isn't included), then waits for the shaders and frame phases, not lighting.
  - **ADR 0120's hold** ends when a load or activation becomes ready while the World's surface is hidden. A shown World's
    hold is unchanged.
  - **Not verified headless:** the WebGPU parts (asynchronous pipeline units, blocking-creation counts, the probes'
    asynchronous readbacks) and the first-frame hold's end behind the screen. The tests drive `PipelineReadiness` on
    NullEngine and the scene loader with a stand-in surface.

## Alternatives considered

- **Compile everything once on first launch after install (Unreal's bundled PSO cache).** WebGPU can't save
  pipelines, so every launch creates them again. The browser's disk cache already makes the driver compile a
  first-launch cost. A load screen hides what's left on every launch.
- **Record Babylon pipeline or effect keys instead of content.** Those depend on the quality tier, lights, probes and
  Babylon version, and replaying them needs Babylon internals (ADR 0120 rejected the same for internal pipelines).
  Content recompiles correctly whatever changed.
- **Add recorded items to `settings.preload`.** That list only takes files, and these items are inline data. Writing
  them into the scene would also put generated churn in hand-edited scene diffs.
- **Show the loading screen in the match World's own UI.** That UI's pipelines are among those not ready yet: it
  would appear late or stall. The menu World is already warm.
- **A DOM overlay as the loading screen.** It costs no pipelines, but adds a second UI path beside the engine's.
  Projects couldn't style it with their own UI documents.
- **Hold the shown World until the warm-up drains (ADR 0120's open question) instead of loading behind.** It shows
  1–2 s of clear colour instead of a progress bar, and the first-frame hold's 3 s cap would still cut it short on slow
  machines.
- **Make `SceneManager.load` resolve at readiness.** It would change when every caller's code runs, and scripts that
  set up the scene right after `load` would wait seconds for lighting. A separate `whenReady` keeps that.

## Consequences

**Positive**
- The match is shown complete: every pipeline the warm-up and the recorded list know of is compiled before the hand-over.
- Content built by scripts (the floats and buoys) is warmed after one playtest, with no code in the game.
- Players get a real progress bar. Slow clients no longer join a match already under way.
- Progress counts the phases that take the time, not just textures.

**Negative / costs**
- Two Worlds draw at once while a match loads: the menu, and the hidden match World's warm-up batches, captures and
  readiness frames. The match World runs no game logic or audio meanwhile. This costs GPU time during loading, never
  during play.
- A match starts later by its load time. Before, that time was spent stuttering in play.
- The warm files grow with content that playtests reach. A scene's file holds only what wasn't otherwise warmed, but
  is never pruned except of missing assets or by the clear command.
- The recorded list only knows what was played. Content a playtest never reached still compiles when first drawn.
- More of `PipelineReadiness` depends on Babylon internals (`AsyncPipelines`' pending count, blocking-creation hooks).
  Re-check them on Babylon upgrades, as for ADR 0120.

## Deprecates

Nothing. The preload suggestion in the editor's message log stays for content that has a prefab, since a prefab in
`settings.preload` also preloads its textures and models.

## Open questions

- **Weights:** whether fixed weights are good enough before a warm file exists, or whether the first load should
  report only the phase and an indeterminate bar.
- **Scene changes inside a World** already warm before the swap while the old scene draws. Should they wait for the
  lighting phase too before swapping, or swap and capture probes after as now?
- **The menu while it waits:** redraw only its UI over its last scene picture instead of drawing its 3D scene, to
  halve the GPU cost of loading. That needs a renderer mode that doesn't exist yet.
- **Exported builds:** record in development exports too (writing the file needs a project folder), or only in the editor?
- **Native player:** the warm file can also feed the native player's offline pipeline precompile list (consoles keep
  persistent pipeline caches), once that player exists (ADR 0540, 0545).
- **Prune by use:** remember when each item was last needed and drop items unused for N playtests.

## References

- `src/engine/scene/SceneManager.ts` (`load`, `prepareAssets`), `src/engine/scene/warmUp.ts` (`warmSet`)
- `src/engine/render/babylon/pipelineReadiness.ts`, `warmUp.ts` (`VariantReport`, `PipelineWarmer`), `asyncPipelines.ts` (`FirstFrames`)
- `src/engine/net/lobby/client.ts` (`startMatch`, `takeScreen`), `src/engine/boot/viewAllocator.ts` (`handView`)
- `src/editor/scenePreload.ts`; `samples/pirates/scripts/lobby.ts`, `rules.ts`, `client.ts`
- Unreal Engine: "PSO Caching" and "PSO Precaching"; Unity: `ShaderVariantCollection`, `GraphicsStateCollection`

## As built

**§3 (2026-11-30):**
- **The setting is `render.recordWarmUp`, not `rendering.recordWarmUp`.** The project's rendering section is `render`
  (sorting layers, pixels per unit, decals), so the flag went there instead of a second section. Default true; the
  Project panel's Rendering category has a checkbox for it.
- **Where the code is.** The file format and merge are `scene/warmRecording.ts` (`warmFileOf`, `readWarmFile`,
  `mergeWarmFile`, `warmMeshKey`, which `warmSet` now shares). Each World's recording is `scene/warmRecorder.ts`
  (`WarmRecorder`, made per World on first use, renderer-neutral). Features' `describe` gains a `warm` item (the mesh
  feature's MeshRenderer, a particle effect's asset, a world canvas). `VariantReport` hands it to the recorder on each
  miss and sets `blended` when the drawn material blends. The editor takes the records with `takeWarmRecords(engine)`
  before play's Engine goes and writes them with `saveWarmRecords` (`src/editor/sceneWarmRecording.ts`).
- **Phase times are as fine as the recorder's calls:** each frame the report runs, and each change of the World's
  loading flag. They're rounded to whole milliseconds.
- **No file for phase times alone.** A scene whose play recorded no items gets no warm file, so playing a scene that
  warms fine adds no file to the project. A scene that has one gets its phase times updated.
- **Skinned meshes and sprites aren't recorded.** Their features describe no warm item (a skinned mesh's warm-up isn't
  a `WarmMesh`), so they stay in the report's warning as before.
- **Exports** already shipped every JSON project file. `export.test.ts` now lists a `.warm.json` among the shipped files.
- **Clearing:** the Assets panel offers "Clear Recorded Warm-up" for a single scene. It is unavailable, with the
  reason, while the scene has no warm file. A warm file isn't moved or deleted with its scene.

**Fix after review (2026-12-01):** `loadProgress` is the newest in-flight replacing load's progress, else the newest
additive load's. Before, any load that began reset it and only the latest load's reports counted, so an additive load
beside a replacing one sent the bar back to 0, then left it at the additive's 1 while the replacing load went on.
