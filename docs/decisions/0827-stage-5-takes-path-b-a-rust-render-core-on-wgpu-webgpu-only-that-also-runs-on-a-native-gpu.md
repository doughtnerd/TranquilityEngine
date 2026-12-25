# 0827. Stage 5 takes path (b): a Rust render core on wgpu, WebGPU only, that also runs on a native GPU

- **Status:** Accepted (owner, 2026-12-23: the direction, with the proof stage as the first commitment; the owner decides after it whether the rest goes ahead); amended by 0828 (the technical design accepted and the open owner questions answered; frame pacing in scope) and by 0831 (the proof's results accepted; the rest goes ahead, with passes moved in groups and the worker brought forward)
- **Date:** 2026-12-23
- **Deciders:** Chris Carlson
- **Supersedes:** — (takes the choice ADR 0545 left to a spike; see "Records this changes")
- **Related:** 0010, 0012, 0075, 0081, 0155, 0169, 0540, 0541, 0545, 0735, 0737, 0738, 0739, 0740, 0779, 0783, 0786,
  0821, 0824, 0825

## Glossary

- **Page thread:** the browser's main thread. Scripts, the engine's frame and every WebGPU call run on it. If it takes
  longer than a display refresh, a frame is missed, however fast the GPU is.
- **Renderer CPU:** the part of the page thread's frame the renderer uses, from its sync to the end of its frame
  (`Graphics.frameStats.cpuMs`). Scripts, the ECS, physics and the browser's own work are outside it.
- **Worker:** a second browser thread. Sharing memory with one needs **cross-origin isolation**: two response headers
  the page's host must send, which also limit what the page may embed.
- **Draw (draw call):** one request to the GPU to draw a mesh. **Instancing** draws many copies in one draw. A **render
  bundle** is a recorded list of draws replayed with one call.
- **Pipeline:** a compiled GPU program with its fixed state. Compiling one takes tens to hundreds of milliseconds.
- **Render pass / frame graph:** a pass is one step of a frame (shadows, colour, an effect). The frame graph is the
  ordered list of passes and the textures they share.
- **WebGPU, WGSL:** the browser's modern GPU interface and its shader language. **WebGL2** is the older one.
- **wgpu:** a Rust library with WebGPU's interface. In a browser it calls WebGPU; natively it calls DirectX 12, Vulkan
  or Metal. **naga** is its shader compiler; **Tint** is the browser's.
- **wasm (WebAssembly):** compiled code a browser runs beside JavaScript. Its memory is one block that JavaScript can
  read and write directly.
- **Render scene:** the engine's own list of what to draw (transforms, bounds, mesh and material ids). Today it is a
  JavaScript map of kept results (ADR 0738). **Extraction** turns it into each pass's draws.
- **Babylon adapter:** the engine's own code that turns the render scene into Babylon objects and calls
  (`src/engine/render/babylon/`, 75,963 lines without tests).
- **Injection point:** a named place in the lit shader where a plugin adds its own shader text (33 of them today).
- **Forward+ / deferred:** two ways to light a scene. Forward+ shades each surface as it is drawn (today, ADR 0779).
  Deferred first writes surface properties to textures, then lights them in screen passes.
- **Tier:** a quality level (Low to Cinematic). ADR 0824 gives each a frame-rate target at 1080p.
- **Gap:** a numbered row of ADR 0821, the list of where the renderer falls short of Unreal's.
- **p50 / p99:** the median, and the value 99 % of frames are under.
- **Web view / host:** a web view is a browser embedded in an app (how Tauri runs the engine today). A host is the
  program that runs the engine: a browser, a web view, or a native program with no browser in it.

## Context

The owner asked to move to an engine-owned renderer because Babylon is "a touch too slow", and chose in interview
(2026-12-23): path (b) of ADR 0545's stage 5, WebGPU only, every target of ADR 0824, and a core that can later draw on a
native GPU with no web view. The owner also asked (2026-12-23) that the move put as much of the processing Babylon does
today as possible into the wasm layer. Stages 1 to 4 of ADR 0545 are built (0544, 0738, 0739, 0740). ADR 0540
(proposed) already leans stage 5 to a Rust core with replaceable GPU backends.

Measured on the reference machine (LudumVitae: Ryzen AI Max+ 395, Radeon 8060S, 3440×1440 at 50 Hz), all in
[spikes/render-core/README.md](../../spikes/render-core/README.md). Spike numbers are from runs made alone on the
machine; the summary says where an earlier run on the busy machine differed.

**Babylon today (1080p, median of 5 runs).**

| Sample, tier | Frame p50 ms | Renderer CPU p50 ms | GPU p50 ms | Frame p99 ms | Draws |
|---|---:|---:|---:|---:|---:|
| Night City, Low | 23.1 | 19.8 | 4.4 | 40.9 | 1,036 |
| Night City, High | 23.1 | 18.3 | 13.9 | 95.2 | 226 |
| Night City, Ultra | 26.6 | 21.2 | 17.1 | 101.2 | 231 |
| Tech demo, High | 20.5 | 14.7 | 13.4 | 41.3 | 116 |
| Tech demo, Ultra | 23.9 | 17.2 | 16.5 | 44.7 | 118 |

The display's 50 Hz caps a frame at 20 ms, so this machine can't show a 60 fps tier meeting its target; CPU and GPU
times are not capped. On Night City the page thread is the limit: the CPU profile shows it idle for under 1 ms of a
frame, and renderer CPU alone is over High's 16.7 ms. On the tech demo's higher tiers the GPU is as close to the limit
as the CPU. On the weaker laptop ADR 0824 was measured on, the GPU limits every tier above Low, and nothing here
changes GPU time.

**Where the page thread's time goes** (CPU profiles, share of non-idle time;
[baseline/profile-split.md](../../spikes/render-core/baseline/profile-split.md)):

| | Night City (Low, High, Ultra) | Tech demo (Low, High, Ultra) |
|---|---|---|
| Babylon's own code | 32 %, 22 %, 22 % | 24 %, 22 %, 23 % |
| The engine's Babylon adapter | 38 %, 37 %, 38 % | 21 %, 22 %, 22 % |
| WebGPU and other browser calls | 5 %, 7 %, 7 % | 8 %, 10 %, 10 % |
| Renderer-neutral render code | 5 %, 14 %, 15 % | 9 %, 13 %, 14 % |
| Everything else (ECS, plugins, scripts, browser) | 20 %, 20 %, 18 % | 38 %, 33 %, 31 % |

The profile is flat: no function is over 2.3 %. By file, the adapter's time is mostly work any renderer does in some
form: syncing renderers to drawables (`meshes.ts`, `meshBatches.ts`: 2.9 of the adapter's 10.0 ms on Night City
High), virtual shadow casters (1.6), light culling and fog (0.8). The code that exists only to drive Babylon cheaply
(`drawStamps.ts`, `replayedDraws.ts`, `drawBundles.ts`, ADR 0735 and 0737) is 1.1 ms on Night City High and 3.4 ms on
Low. So the gain has three separate sources, and they are not equally proven:

1. **Babylon's own share goes** (about a quarter of the thread; on Night City High about 5 of 18.3 ms of renderer CPU).
   Part of it is work the core still does (uniform updates, bind groups), in another form.
2. **The driving code goes** (about 1 to 3 ms).
3. **The remaining logic runs in wasm, on data laid out for it.** The only measurement is a synthetic culling loop:
   twice as fast as TypeScript, at 100,000 to a million entities. The samples draw 116 to 1,036 draws. Not measured
   on the engine's own code.

**What the spikes found.**
- A draw costs about 0.55 µs of page thread (0.45 µs in an earlier run), the same from JavaScript, from wgpu in wasm
  and from raw bindings. Rust does not make a WebGPU call cheaper, and at today's draw counts all the calls of a
  frame cost 0.06 to 0.57 ms. The saving has to come from the bookkeeping around them.
- 100,000 instances in 50 draws cost 0.3 ms; replaying a bundle of 50,000 draws costs 0.03 ms in the browser. The
  engine already instances and replays bundles through Babylon.
- Arrays in wasm memory can be written by TypeScript and read by Rust with no copy.
- A wgpu renderer for WebGPU only is small: 147 KB raw, 45 KB compressed, for a one-pipeline test program (293 KB for
  the draw spike's larger one). With wgpu's WebGL2 backend it is 2.8 MB.
- wgpu 31.0.1 can only create pipelines one at a time, blocking: 200 large pipelines froze the page for 58 s. With
  asynchronous creation (upstream pull request gfx-rs/wgpu#10438, re-based as #11548) the same 200 take 9 s with no gap
  over 220 ms, equal to JavaScript. A tier change makes 400 to 700 shaders, more than was tried.
- The browser's and wgpu's shader compilers accepted the same 23 WGSL files. About 95 % of the engine's own shader text
  (17,354 of 18,343 lines) carries over unchanged or by script (an estimate; naga was not run on all of it).
  Babylon's PBR shader, which the engine relies on, is 10,008 lines, 61 % of them tied to Babylon's defines and
  uniforms.
- Rust could draw into a texture JavaScript made, on the same device, outside a frame. Drawing a pass in the middle of
  Babylon's frame was not tried.
- Native wgpu on DirectX 12 drew 50,000 draws in 15 ms against the browser's 27 to 29 ms.

**What the spikes did not show:** that a frame of the engine's own content is cheaper through the core. No spike drew
one.

## Decision

We will build the GPU layer of ADR 0545's stage 5 as a Rust render core on wgpu (`native/render/`), and remove Babylon
when the core draws everything Babylon does. A proof stage comes first, and the owner decides after it whether the
rest goes ahead.

1. **One crate, two targets.** The core builds to wasm for the web (WebGPU only) and to a native library (DirectX 12,
   Vulkan, Metal) from the same source, and the native build compiles and runs the core's tests from the first stage.
   Nothing in its interface is a browser type: a host hands it a surface to draw on and the bytes of its assets. What
   needs a browser (the UI's canvas text, video frames) stays in the host and reaches the core as textures. The device
   layer sits behind one interface (ADR 0540), so raw browser bindings or another backend can replace wgpu.
2. **Its input is data, not calls.** A flat render scene (meshes, lights, cameras, per-frame settings as buffers with
   one documented layout, generated from one definition and checked by version at start) lives in the core's memory.
   TypeScript writes changes into it; the core reads in place. This render scene does not exist today: ADR 0738 kept a
   JavaScript map and rejected typed arrays for lack of change signals. Building it is the first large piece of work.
3. **Per-frame render work runs in the core, not in TypeScript** (owner's requirement): bounds, culling and level
   selection for every view, batching, sorting, per-pass draw lists, uniform and instance packing, light and shadow
   lists, skinning palettes, and the frame graph's execution. World matrices stay the ECS's (ADR 0012, and ADR 0786's
   64-bit positions); the core is given them. A frame is two calls with TypeScript between them: the core plans the
   views, plugin features that depend on the plan write their data, the core draws. A piece of render work stays in
   TypeScript only where it needs the browser or where the technical design shows the move costs more than it saves,
   and the design lists each such piece with its measured time. The engine's other wasm modules that feed the
   renderer (`native/visibility`, `native/anim`) link into the core's module and memory, or the design says what is
   copied.
4. **Results come back two ways.** Synchronous queries the editor and gameplay need (a ray against what is drawn, an
   entity's bounds); and a result queue the core fills and TypeScript reads a frame or more later (GPU readbacks such
   as exposure and picking ids, counters, timings, pipeline results, errors). The design says where the CPU copy of
   geometry for picking lives.
5. **The frame graph and its passes are the core's.** Shadows, lighting, global illumination, post effects and the
   upscaler are ported one at a time, on today's Forward+ order (ADR 0779). Engine-written WGSL is kept. Babylon's PBR
   shader is ported under Apache-2.0 with its notices (ADR 0075's rules for copied code). The 33 injection points
   become a named-slot contract the core resolves, replacing today's pattern matching over Babylon's text.
6. **What Babylon supplies besides drawing is rebuilt and counted:** HDR and EXR decoding, cube conversion and
   environment prefiltering, mip generation, the UI layer built on Babylon's GUI, the second engine for previews and
   thumbnails, and the stand-in engine 177 tests run on (replaced by a headless device that records draws).
7. **Pipelines are created asynchronously, a few a frame.** Until wgpu ships it, the core builds against a fork of
   wgpu pinned by commit. If upstream has not merged it when the core's first drawing stage ends, the fallback is raw
   browser bindings on the web behind item 1's interface, with wgpu kept for native.
8. **It recovers from failure.** A lost device: the core keeps or can re-fetch its assets, recreates everything and
   warms pipelines behind the loading screen; if the device can't come back, the game is told. A Rust panic: reported
   through `diagnostics()`, then a new instance. Memory growth: views are re-made once a frame and no call that can
   allocate sits between taking a view and writing through it. A pipeline that fails to compile: a fallback material
   and a log entry naming it.
9. **WebGL2 goes only after a new floor is accepted.** ADR 0155 and 0169 support Android through WebGL2 at Chrome
   113; WebGPU on Android needs Chrome 121, Android 12 and certain GPUs, and none of it has been measured here. A
   separate record, accepted by the owner, states the new floor for Android and browsers, measured on a real device,
   and what a player without WebGPU sees. Until then Babylon's WebGL2 path stays and ships.
10. **Staged, with Babylon alive until the end, and what pays early goes first.** The order: (a) plugin features stop
    receiving Babylon types (an engine interface replaces `Scene`, meshes and cameras in their hooks); (b) the flat
    render scene and extraction in Rust, feeding today's draw path, so the gain is measured with Babylon still
    drawing; (c) the core draws its first passes inside Babylon's frame; (d) the frame graph, materials, lights,
    effects and each kind of content; (e) UI, editor, tests, and removal. During (c) and (d) the core owns the device
    and Babylon is its guest, Babylon submits its commands at each point where the core takes over, and geometry the
    core draws is held twice. Each stage is gated against the one before (interleaved runs, ADR 0545's rule).
11. **Projects don't change.** The public API is unchanged (ADR 0010). Scenes, materials, shader assets, graphs and
    tier settings load as they are; a format change comes with an automatic upgrade at load. Render plugins are the
    engine's own (no Babylon type is public) and move with it.
12. **It reports and can be debugged:** `Graphics.frameStats`, per-pass GPU time (ADR 0825), the pipeline list and
    shader caches; a label on every GPU object; shader errors that name the engine's source file and line.
13. **While this runs,** ADR 0821 gaps that change shaders or passes continue (the WGSL carries over). Work that only
    makes the adapter cheaper is taken only if it pays back before its stage is replaced.

**Proof stage (before the rest is committed).** Three checks, about 4 to 6 weeks, each kept as part of the build:
- *In place:* the flat render scene for meshes and its extraction in Rust (culling, batching, shadow casters) feed
  today's draw path on Night City. Pass: renderer CPU p50 on Night City High at least 1.0 ms lower, and the moved code
  at least 1.8 times faster than its TypeScript, interleaved.
- *The seam:* the core draws one pass in the middle of Babylon's frame (the virtual shadow maps' raster, which
  already uses the device directly), with the same picture and no more GPU time.
- *The worker:* shared memory and a WebGPU canvas in a worker, under Tauri's web view with cross-origin isolation.

**Gates (the technical design fixes the numbers).** On LudumVitae at 1080p, both samples, every tier, with the frame
limit off or on a display of 60 Hz or more: ADR 0824's frame-rate targets, and its page-thread budget (15 ms for a
60 fps tier, 30 ms for a 30 fps one) for the whole thread, at p50, with p99 stated; a renderer CPU budget per tier the
design derives from the profile; render work left in JavaScript named and under a budget; no frame gap over 250 ms
while pipelines compile, at a tier change's 400 to 700 shaders; shader edit to picture, and load time, no slower than
today; the same picture as Babylon within the difference Babylon shows against itself (up to 13 % of pixels differ by
more than 8 levels between two captures of one build), with one capture per material type and tier.

**What to expect (estimates, not measurements).** Night City High today: renderer CPU 18.3 ms, the rest of the thread
about 4.8 ms. With the core on the page thread: renderer CPU about 8 to 12 ms, the thread 13 to 17 ms, so ADR 0824's
15 ms is met only at the good end. With the core in a worker: the page thread about 5 to 6 ms. GPU time and the
stalls behind Night City's p99 (gap 30, frame pacing) don't change unless the design changes them.

**Estimate (provisional).** ADR 0545's 25 to 40 person-weeks for path (b) no longer stands: it predates the counts,
assumed a render scene that wasn't built, and didn't include item 3. Two reviewers counted 45 to 80 and 75 to 114
person-weeks to remove Babylon, without a native host (10 to 20 more, and it waits on ADR 0541). The first gain a game
sees is at stage (b). The real figure comes from the technical design's task table.

## Alternatives considered

Estimates for Night City High's renderer CPU (18.3 ms today) are the premise reviewer's, corrected for what the clock
covers.

- **Stay on Babylon; trim the adapter and move its hot loops to wasm** (as ADR 0739 did). About 4 to 8 person-weeks
  for about 2 ms. Leaves Babylon's quarter, the 1,426-line patch and no native path. Its Rust is stage (b)'s, so it is
  not thrown away; the proof stage is this alternative's first step.
- **Path (a): keep Babylon's device layer, own the rest in TypeScript.** About 18 to 30 person-weeks (ADR 0545 said 10
  to 18 before the counts) for about 5 ms. Stays in the browser's JavaScript, so it gives no native GPU.
- **Rust plans the frame, TypeScript issues the WebGPU calls.** The data gain without wgpu on the web or its patch.
  A second executor is needed for native. Kept as item 7's fallback.
- **Raw WebGPU bindings from Rust, without wgpu.** Half the size and the same speed. No native backend.
- **Take Bevy's renderer whole.** It brings Bevy's ECS and app model, which the engine doesn't use. Its design and
  shaders stay a reference (MIT/Apache-2.0).
- **Filament.** A C++ toolchain, and its WebGPU backend's state is unverified.
- **Keep WebGL2 through wgpu's GL backend** (what ADR 0545 wrote for path (b)). 19 times the download, a second code
  path to test, and no compute shaders, which the lighting on High and above needs.

## Consequences

**Positive**
- Babylon's share and the code that drives it leave the page thread, and the rest becomes code the engine controls
  and can move to a worker.
- One renderer for web, desktop and a native host. Native DirectX 12 was about 45 % cheaper per draw than the browser.
- The Babylon patch and the 116 reaches into Babylon's private device go away.

**Negative / costs**
- The largest single piece of work the engine has taken on, two to three times ADR 0545's figure. Everything Babylon
  gives is rebuilt or ported, and two renderers are kept working until the end.
- GPU time doesn't change. A machine the GPU limits gains nothing from this.
- A second language in the render path. Changing `native/render/` needs a Rust toolchain; the built wasm is committed
  (`npm run build:render`, at stage gates) as navigation's is.
- wgpu releases a breaking version every 3 to 5 months, and the core carries a fork until upstream merges the change.
- Devices without WebGPU lose support once item 9's record is accepted.
- wasm on the page thread is still page-thread time. Taking it off needs the core in a worker.
- wgpu has no console backend; consoles would need their own behind item 1's interface.

## Records this changes

- **0545** (accepted): amended. Path (b) is taken without wgpu's WebGL2 backend, and "no stage removes a feature"
  gets one exception (WebGL2, under item 9). Its gate on the software renderer applies while WebGL2 ships.
- **0738** (proposed, built): superseded by the flat render scene when stage (b) lands.
- **0735, 0737** (proposed, built): obsolete when Babylon is removed; their code is not ported.
- **0075, 0081**: superseded when Babylon is removed.
- **0155, 0169**, the WebGL2 clauses of **0783** and **0740**: amended by item 9's record, not by this one.
- **0540** (proposed): its WebGL2 backend for the core is not taken.

## Open questions

For the owner:
1. **Whether the rest goes ahead after the proof stage**, on its three results and the task table's total.
2. **Whether the core runs in a worker** from the start, later, or never. It decides whether the page thread reaches
   5 to 6 ms or 13 to 17 ms, and it changes the hosts' setup.
3. **The new Android and browser floor** (item 9).
4. **Forward+ or a deferred base pass** (ADR 0821 gaps 31 and 36). The design is written for today's Forward+ and
   prices deferred as an option; choosing it would supersede ADR 0779.
5. **Frame pacing (gap 30):** fixed in the core's frame loop, or left out of the gates.
6. **How TypeScript runs with no web view** (ADR 0540, 0541): the core doesn't depend on the answer, the native player
   does.
7. **The gates' numbers**, once the design derives them.

Not verified: anything on a low-end Android device; Tauri's WebView2 against Edge; cross-origin isolation in Tauri and
Android's web view; why native DirectX 12 compiles a pipeline in 660 to 690 ms against the browser's 288 ms; whether
wgpu's and Babylon's texture flags agree for the textures they would share. Two runs of the draw spike disagree on a
draw's cost in the browser (0.45 µs with the machine busy, 0.55 µs alone, repeated once); the cause is not known, and
no comparison between implementations changed.

## Review round

Five reviewers read the first draft (2026-12-23): [architect](../rfc/0827/architect.md),
[senior engineer](../rfc/0827/senior-engineer.md), [mid-level engineer](../rfc/0827/mid-level-engineer.md),
[game developer](../rfc/0827/game-developer.md), [premise challenger](../rfc/0827/premise-challenger.md). Verdicts:
three "approve with changes", one "rework", one "the premise holds only with a worker". Their code claims were checked
and held.

**Taken**
- The baseline's "page thread" column was renderer CPU only (`BabylonRenderer.ts:555,849`): renamed, frame time
  added, and the gates say which clock they use (architect).
- The 8 ms gate had no derivation: replaced by ADR 0824's 15 ms budget and a renderer budget the design derives
  (premise challenger, senior engineer).
- The flat render scene doesn't exist (ADR 0738 rejected it): it is now item 2's first piece of work (senior engineer).
- Most adapter time is not Babylon's cost: the three sources of gain are separated, with the per-file profile
  (premise challenger; checked in `baseline/profile-split.md`).
- Nothing came back from the core: item 4 (architect).
- The staging seam was untested: the order in item 10 and the seam check in the proof stage (architect, senior
  engineer).
- A proof before commitment: the premise challenger's two-week experiment and the architect's vertical slice, merged
  into the proof stage.
- Dropping WebGL2 conflicted with accepted records 0545, 0155 and 0169: item 9 makes the new floor a separate record
  accepted first (all five).
- The estimate was stale: withdrawn, with the reviewers' ranges in its place (senior engineer, premise challenger).
- Failure handling, uncounted infrastructure, shared wasm memory, the two-call frame (architect); the plugin interface
  first, the wgpu fork's pin and fallback, a rule for work in flight, consoles (senior engineer); saved files, debug
  labels and shader errors, iteration and load gates, a capture per material type (game developer); native builds
  from the first stage, the 60 fps target on a 50 Hz display, the two wasm sizes, glossary terms (mid-level engineer).

**Taken with changes**
- "World matrices move to Rust" (first draft) against "they duplicate the ECS's" (senior engineer): they stay the
  ECS's, under accepted ADR 0012.
- "Decide Forward+ or deferred before the design" (architect): the design uses accepted ADR 0779 and prices deferred.
- A stage list (mid-level engineer): the order is in item 10; the table with gates belongs to the technical design.

**Not taken**
- "Rework" as a verdict (senior engineer): the direction is the owner's choice; every blocking issue is answered
  above.
- "Native is a soft requirement; decide the core after ADR 0541's spike" (premise challenger): the owner stated it
  for this decision. The native player is outside the estimate and waits on 0541.
- A compatibility layer that runs today's plugins unchanged for a release (game developer): render plugins are the
  engine's own and no Babylon type is public (ADR 0010), so they are moved, not wrapped.
- Three weeks' notice before a stage (game developer): item 11 promises that projects don't change instead.

## References

- [spikes/render-core/README.md](../../spikes/render-core/README.md) and the reports it links.
- ADR 0545 (stages, path (b)), ADR 0540 (native publishing), ADR 0824 (targets), ADR 0821 (gaps 30 to 38).
- gfx-rs/wgpu pull requests 10438 and 11548 (asynchronous pipeline creation).
