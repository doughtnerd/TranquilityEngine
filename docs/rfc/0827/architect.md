# ADR 0827 review: principal rendering architect

**Verdict: approve with changes.** The direction holds up: wgpu, WebGPU only, one crate for web and native, data rather than calls. The spikes show it is feasible. What they don't show is that it meets the page-thread gates. The record mislabels its own baseline metric, leaves out the paths that bring results back from the core, and assumes a staging seam the spikes did not test.

Top 3 concerns:
1. The baseline column called "Page thread p50" is actually the renderer's own time. The gates are therefore defined against the wrong quantity.
2. The core is designed one way only. Picking, bounds, readbacks, errors and device loss have no return path.
3. The staging seam ("the core draws into Babylon's device and textures") breaks on command ordering and on sharing buffers. Nothing tested either.

## Issues

1. **Blocking: the baseline metric is mislabelled.** The record's table header says "Page thread p50", but the numbers are `frameStats.cpuMs`. That clock starts at the renderer's sync (`BabylonRenderer.ts:555`) and stops after `endFrame` (`BabylonRenderer.ts:849`). Scripts, the ECS, physics and browser work fall outside it. The profile puts that outside work at 18 to 38 % of the thread (`baseline/profile-split.md`). *Change:* rename the column "renderer CPU". Give two gates: renderer CPU, and the whole page thread measured as rAF-callback busy time. Say which one 8/14 ms applies to. For example, if it means the whole thread, the tech demo's non-render work alone (plugins, ECS, browser, GC: about 8.4 of 25.4 ms under the profiler) uses most of that budget.

2. **Blocking: nothing comes back from the core.** Editor picking tests triangles against CPU vertex copies held by Babylon (`editorViewport.ts:393-395`). Bounds and screen rectangles come from Babylon's bounding info (`editorViewport.ts:320,354`). Probe validity uses `scene.pickWithRay` (`probeVolumes.ts:332`). Several features read GPU results back asynchronously and use them: auto exposure (`autoExposure.ts:284`), cloud shadow feeding a filter (`BabylonClouds.ts:398`), the cluster ID pick (`clusters/idPass.ts:383`), and the GI, VSM and many-lights counters behind `frameStats`. Item 3 moves "world matrices and bounds" into Rust. Gameplay and the editor still read them synchronously. *Change:* add a decision item covering (a) synchronous query exports: a ray against what is drawn, world bounds for an entity; (b) an asynchronous result ring the core fills and TypeScript polls, for readbacks, counters, timings and compile results; (c) where CPU geometry lives for picking. Also say whether the f64 world matrix (`World.worldMatrix64`, ADR 0786 render space) stays in the ECS. If it moves, ADR 0010's "engine computes transforms" rule needs a statement.

3. **Blocking: the staging seam is untested where it matters.** Today the engine's kernels end Babylon's pass and encode into Babylon's `_renderEncoder` (`virtualShadowTask.ts:373-374,469-470`). Babylon submits both of its encoders once, in `flushFramebuffer` (`webgpuEngine.pure.js:2386-2388`). wgpu cannot import a command encoder or a buffer; it can only import textures (`boot/README.md:89-91`). So a core pass placed between two Babylon passes would run before Babylon's earlier work unless Babylon flushes at every seam. The core also cannot bind Babylon's vertex, instance or view buffers. The spike only proved that Rust can draw into a JavaScript texture outside a frame. *Change:* state the seam's order: (i) the core makes the device and Babylon is the guest; (ii) Babylon flushes at each seam; (iii) the core holds its own copies of geometry and view data during the transition, which doubles GPU memory for features already moved; (iv) frame-graph textures are re-wrapped whenever Babylon reallocates them (resize, dynamic resolution). Before stage 1, spike one pass placed in the middle of a frame (VSM, which already uses the raw device) and check its timing and image.

4. **Major: dropping WebGL2 conflicts with accepted records.** ADR 0545 says "No stage removes a feature" and gates every stage on "the software renderer" too. ADR 0783 keeps clustered lights "for blended surfaces and WebGL2". ADR 0169 sets the floor at Chrome 113 on an emulated Pixel 8. Android WebGPU needs Chrome 121, Android 12+ and a Qualcomm or ARM GPU (`survey.md` §3), and nobody has confirmed WebGPU works on the emulator. *Change:* name 0545's rule, 0783's WebGL2 clause and 0169 as amended. Make the new Android floor, measured on a real device, an entry condition for item 6, not an open question.

5. **Major: "one call a frame" needs a second phase.** Plugin hooks run in TypeScript between views: `prepareViews`, `fitView`, `beforeFrame` (`feature.ts:211-223`). The detail of water and clusters depends on the size each view draws at, which the frame graph computes (`drawnSize.ts:13-17`). If view planning and dynamic resolution move into the core, TypeScript features that depend on them either run a frame late or need a second call. *Change:* define the frame as `plan()`, then the TypeScript features write, then `execute()`. Or list each plugin feature that must move fully into Rust before its stage.

6. **Major: several wasm memories make the zero-copy claim untrue.** The visibility, animation and other cores are separate wasm modules (`native/visibility`, `native/anim`), each with its own memory. The culling results and skinning palettes the core needs would be copied across. *Change:* say which cores link into `native/render`'s module and memory, and which hand over by copy.

7. **Major: infrastructure Babylon supplies is not counted.** HDR, EXR and equirectangular decoding and the cube conversion (`environmentRig.ts:209-212`); `.env` prefiltered cubes (`probes.ts:374`); IBL prefiltering (`prefilterGuard.ts`); mip generation; `@babylonjs/gui` (`ui.ts:47`); the second engine used for previews and thumbnails; NullEngine in 177 tests (`babylon-surface.md` §7). *Change:* list these under "rebuilt", and add a headless device with a draw record for the tests. No inspector is used, which is good: say so.

8. **Minor: frame pacing (gap 30) is out of scope, yet the gates assume it is fixed.** Night City's frame p99 of 95 to 132 ms is pacing, not CPU work (0821 row 30). Faster CPU work won't hold ADR 0824's targets. *Change:* own gap 30 in the core design or exclude it from the gate. Also, a 50 Hz display caps measured frame time at 20 ms, so a 60 fps target can't be observed on it. Gate on CPU and GPU time with the frame limit off, or on a display of 60 Hz or faster.

9. **Minor: decide Forward+ or deferred before the task table.** That choice fixes the passes, the G-buffer and the pipeline count. Leaving it to the owner "after the technical design" puts a key input to the design after the design itself.

## Failure modes

- **Device loss.** Babylon re-initialises and rebuilds its own objects (`webgpuEngine.pure.js:476-498`). The engine's kernels just go dead (`gpuKernels/webgpu.ts:15`). The core must keep the bytes of its assets in CPU memory (or be able to fetch them again), recreate the device and every object, re-warm pipelines with the loading screen up, and during staging hand Babylon's new device to the core again. Figma ships a live fallback for this (`survey.md` §7). With WebGL2 gone, the record needs a recovery path and a "can't draw" state that the game is told about.
- **Rust panic or allocation failure.** With `panic = "abort"` (as `native/nav/Cargo.toml`), a panic traps and the instance is dead. Recovery is a new instance plus reloading every asset. Route panics to `diagnostics()`, and test that restart works.
- **wasm memory growth.** Growth silently detaches the TypeScript views, and writes are lost without an error (`shared-memory/README.md` Q2). Rule: no core call that can allocate between taking a view and writing through it; check the buffer once per frame. The 4 GB cap covers the scene, CPU asset copies and the picking geometry together. On a 2 GB Android device, measure the largest arena the browser will grant.
- **Pipeline compile failure.** The asynchronous path returns `Err` (`boot/README.md:224-227`). Define a fallback material and a log entry naming the variant. A tier change makes 400 to 700 shaders (`shader-carryover.md` §4), against the 200 that were spiked.
- **Backgrounded tab.** rAF stops while readbacks and compiles continue. On return, drop stale readbacks and clamp dt.

## Performance

The evidence shows wgpu adds nothing per call, and that bundles and instancing cut calls. It does not show the gates can be met. At 116 to 1,036 draws and 0.55 µs a draw, GPU calls cost 0.06 to 0.57 ms. The 16 ms that matters is the adapter's and Babylon's bookkeeping (profile split). The only Rust-against-TypeScript measurement is a scalar cull loop (about 2×), and only at 100k to 1M entities, which neither sample uses. Gains on the samples will come from the design (no per-draw bind, cached commands, a single view buffer), not from the language. Path (a) could get those too.

Measured on medians only: the 0.55 µs per draw, the "about half" from the shared-memory spike, and the profile shares. The draw spike's p99.9 stalls of 30 to 190 ms were never traced. Baseline p99 is the median of five per-run p99s, each over 900 frames, so about 9 frames each. The 250 ms gap gate sits 4 to 12 % above the spike's 220 to 240 ms, measured on the fastest machine with 200 pipelines.

The method misses: whole-thread busy time; a run headed and paced against vsync (the draw spike ran headless with vsync off); WebView2; any weak device; tier switches; memory.

## Cheaper alternatives

- **A vertical slice before committing.** Draw Night City's opaque colour and depth passes, plus VSM, in the core inside Babylon's frame, and measure renderer and whole-thread CPU. That is 4 to 6 weeks, and it de-risks items 1, 3 and 5.
- **Fix the adapter first.** It is the largest share (38 % in Night City) and it is the engine's own code. Doing a slice of this lowers the baseline and shows what the core actually has to beat.
- **Raw `web-sys` on the web, wgpu natively, behind one trait.** That gives asynchronous pipelines with no patch and 141 KB instead of 293 KB, at the cost of a second backend. Keep it costed as the fallback if #11548 stalls.

## Questions for the author

1. Is the 8/14 ms gate renderer CPU or the whole page thread?
2. Who owns the device and the frame's submit during staging?
3. One core instance per World surface (game, scene view, thumbnails), or one shared?
4. Where does CPU geometry for picking live, and what does it cost in memory?
5. Do visibility and animation join the core's wasm module?
6. What does the game see when WebGPU is lost and can't come back?
