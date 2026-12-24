# Render core spikes: summary

These spikes test whether Babylon.js can be replaced by an engine-owned render core written in Rust on `wgpu` (a Rust graphics library), compiled to WebAssembly ("wasm") and using WebGPU only (ADR 0545, path b). The same Rust code must later also run on a native GPU with no web view. Each spike measured one risk; the research notes counted what the move would touch. The reference machine is LudumVitae: Ryzen AI Max+ 395, Radeon 8060S, 64 GB, display 3440x1440 at 50 Hz, so frame times are capped at 20 ms; CPU and GPU times are not capped. Browser runs used Edge 159 on Windows 11. Timings are from the second run of each runner, made alone on the machine on 2026-12-23 (`results.json`, `results.md` and `run-idle.log` in each folder). The first run, made while other work used the machine, is kept as `results-shared-machine.*`, and each folder's own README still describes it. Where the two runs differ by more than their spread, the row says so.

## Questions and answers

Terms: a *draw* is one request to the GPU to draw a mesh. A *pipeline* is the compiled GPU program plus its fixed state. A *render bundle* is a recorded list of draws that is replayed with one call. *Instancing* draws many copies of a mesh in one draw. *Indirect draw* reads its arguments from a GPU buffer. *WGSL* is the WebGPU shader language. *Tint* is the browser's WGSL compiler, *naga* is the one wgpu uses natively. *p50/p99* are the median and the 99th-percentile value. *brotli* is compressed download size. *web-sys* is the raw Rust binding to browser APIs (cannot run natively).

Links go to the report section the row comes from. Boot-spike links use the report's own section numbers.

### Draw path (what a frame's GPU calls cost the page thread)

| Question | Answer | Numbers | Source |
|---|---|---|---|
| Does wgpu in wasm cost more page-thread time per draw than hand-written JavaScript? | No: within 4-6% at p50, and the runs' ranges overlap. | 10,000 draws: 6.35 ms (wgpu) vs 5.97 ms (JS). 50,000: 28.6 vs 27.5 ms. A third run of the 10,000 row: 6.04 vs 5.74 ms. | [Findings 1](draw-path/README.md#findings) |
| Does wgpu cost more than raw web-sys? | No per-frame cost measured; it costs wasm size and bundle recording time. | wasm 293,377 B (wgpu) vs 140,856 B (web-sys). Bundle record at 50,000 draws: 18.9 vs 18.5 ms (JS 13.4). | [Findings 2](draw-path/README.md#findings) |
| What does a draw cost? | About 0.55 us each alone on the machine (0.45 us in the first run), the same in JS and wasm, so the browser's call path is the cost. | 5,000 draws 2.8-2.9 ms; 10,000 5.7-6.3 ms; 50,000 27-29 ms. First run: 2.4-2.6, 4.5 and 22 ms. | [Findings 3](draw-path/README.md#findings) |
| Do render bundles remove the cost? | In the browser yes; natively no. | Browser replay 0.025-0.035 ms a frame up to 50,000 draws; recording 0.5-19 ms once. Native replay 0.07-0.08 ms (1,000 draws), 2.4 ms (50,000). | [Findings 4](draw-path/README.md#findings) |
| Is per-draw indirect cheaper? | No in the browser; a trap on native DX12 (cause not profiled). | 50,000 draws: 49-50 ms indirect vs 27-29 ms direct. Native DX12: 368 ms indirect vs 15 ms direct. | [Findings 5](draw-path/README.md#findings) |
| Is instancing the cheap way to cut calls? | Yes. | 100,000 instances in 50 draws: 0.29-0.34 ms p50, 3.0-3.1 ms p99. | [Findings 6](draw-path/README.md#findings) |
| Do the implementations draw the same image? | Browser: identical for every mode. Native: differs slightly, not diagnosed. | Native differs in 53-260 bytes of 3.7 million; max channel difference 1 to 192. | [Findings 7](draw-path/README.md#findings) |
| Is native wgpu cheaper than the browser path? | DX12 about 45% cheaper; Vulkan the same as the browser. | 50,000 draws: DX12 15.2 ms, browser 27.5-28.6 ms, Vulkan 26.7 ms. | [Findings 8](draw-path/README.md#findings) |

### Shared memory (render-scene columns in wasm memory)

| Question | Answer | Numbers | Source |
|---|---|---|---|
| Can the render scene's arrays live in wasm memory, written by TypeScript, read by Rust with no copy? | Yes, and it is faster than copying. | 1M entities, total ms p50 for 1 / 10 / 100 % changed: in-place 11.4 / 12.3 / 16.9; copy all columns 14.7 / 15.6 / 20.3; all TypeScript 21.6 / 23.8 / 28.5. | [Q1](shared-memory/README.md#findings) |
| What happens when wasm memory grows? | The old view is detached (length 0, writes silently dropped); re-make views when `memory.buffer` changes. | Check once per frame: 0.45 ns an element; per element: about 8-9 ns. Growing by 1 GB: 1.86 ms. Cap 65,536 pages (4 GB). | [Q2](shared-memory/README.md#findings) |
| What does a JS-wasm call cost? | A few nanoseconds. | JS to wasm 2-5 ns; wasm to JS 3.3 ns (0 args) to 13.3 ns (8 f64 args). | [Q3](shared-memory/README.md#findings) |
| Can a Worker read columns the page thread writes (shared memory)? | Yes, with a Rust module in the Worker; real Rust threads not built. | Consume p50 100k entities: 1.19 ms with the writer running vs 1.07 ms without; 1M: 12.4 vs 11.1 ms. TypeScript in the Worker: 2.50 and 25.5 ms. | [Q4](shared-memory/README.md#findings) |
| Does `writeBuffer` cost more from a view over wasm memory? | No, the same as an ordinary array. | 1 and 8 MB about 0.2 ms; 64 MB 1.93 ms (plain 1.96 ms). | [Q5](shared-memory/README.md#findings) |

### Boot, pipelines, device sharing

| Question | Answer | Numbers | Source |
|---|---|---|---|
| How big is a minimal wgpu renderer in wasm? | Small; naga is already out of the web build. | 146,975 B raw / 45,300 B brotli (opt 3, no wasm-opt); about 53 KB brotli with JS glue. With the `webgl` feature: 2,813,015 / 734,983 B (19x). Raw web-sys: about 24 KB brotli. | [Boot §1](boot/README.md#1-size-answer-tiny-nothing-like-1-3-mb-1-3-mb-only-appears-if-wgpu-core-and-naga-are-compiled-in) |
| Can one crate build for web and native? | Yes (`wgpu` default features; the target decides). | Web 152,502 B raw / 46,871 B brotli. | [Boot §1](boot/README.md#1-size-answer-tiny-nothing-like-1-3-mb-1-3-mb-only-appears-if-wgpu-core-and-naga-are-compiled-in) |
| What does wgpu add to boot time? | About 12 ms, cold and warm. | Device ready, cold: 393 ms (wgpu) vs 382 ms (JS). Warm (load 3): 218 vs 205 ms. The first run was 90 ms faster on every row (291 vs 288, 142 vs 126). The browser's adapter request is most of it. | [Boot §2](boot/README.md#2-boot) |
| How long does creating many large pipelines take? | Blocking creation (all wgpu 31.0.1 offers) is slow and freezes the page. | About 288 ms a pipeline: 50 in 14.4-14.7 s, 200 in 57.6-57.7 s; longest frame gap 14.6 s of 14.7 s. | [Boot §3](boot/README.md#3-pipelines-the-big-one) |
| Is async creation faster, and can it avoid the freeze? | Yes, if paced. | 200 pipelines in 8.6 s (6.7x faster); paced two a frame: 8.7 s, longest frame gap 180-200 ms. | [Boot §3](boot/README.md#3-pipelines-the-big-one) |
| Can wgpu be given async creation? | Yes: upstream PR gfx-rs/wgpu#10438 applied to 31.0.1 (re-based on trunk as #11548). | 200 pipelines: 8,672 ms (all at once), 9,037 ms with gap 220 ms (two a frame). Size cost +6,622 B brotli (+13%, split unknown). | [Boot, async pipelines](boot/README.md#async-pipelines-through-wgpu) |
| Can Rust use a `GPUDevice`, texture or canvas that JS made? | Yes, for wgpu and web-sys, through a small shim. | Rust drew 327,799 pixels into a JS texture; `device_handle() === device`. | [Boot §4](boot/README.md#4-device-sharing-answer-yes-both-layers) |
| Do timestamp queries work from wgpu in wasm? | Yes. Default Edge flags round to about 65.5 us; the developer flag removes that. | Scene pass x1: 0.0655 ms default (values come in steps of 0.0655) vs 0.0685 ms with the flag; x1000: 9.04 vs 9.04 ms. | [Boot §5](boot/README.md#5-timestamp-queries-answer-yes-both) |
| Do Tint (browser) and naga (native) accept the same WGSL? | Yes on the 23 files tested. | 0 disagreements; naga about 6.5 ms per 1,500-line shader. | [Boot §6](boot/README.md#6-wgsl-edge-tint-vs-naga) |
| What does native pipeline creation cost beside the browser? | Same order of magnitude; a load-time job on both. | DX12 661-694 ms a pipeline (200 in 132 s; 33 s on 8 threads); Vulkan 131-132 ms (20.3 s; 4.4 s on 8 threads). | [Boot §3](boot/README.md#3-pipelines-the-big-one) |

### Research notes (counted in the repository, or read from sources)

| Question | Answer | Numbers | Source |
|---|---|---|---|
| What can wgpu on the web not do (31.0.1)? | No async pipelines (patch above), no adopting a JS device, no pipeline cache, no bindless; multi-draw-indirect is a loop of single draws. | Release 31.0.1 on 2026-12-05; a breaking major every 3 to 5 months. | [Survey §1-2](research/survey.md#2-wgpu-on-the-web-capabilities) |
| Can multi-draw-indirect be planned on? | No. It is an experimental Chrome feature behind a flag. | Chrome 131 notes; Edge 159 lists it on the adapter, not requested in the spike. | [Survey §3](research/survey.md#3-webgpu-in-the-hosts) |
| How much does the engine depend on Babylon? | 451 files import it, 307 of them in `render/babylon/`. | 3,143 import lines; 197 module paths; `render/babylon/` 75,963 lines without tests. | [Surface §1-2](research/babylon-surface.md) |
| Where does Babylon's seam leak? | 11 of 14 plugin features get Babylon's `Scene`. | 18 plugin files, 3,353 lines import `render/babylon/*`. | [Surface §3](research/babylon-surface.md#3-the-seam-as-it-stands) |
| How much GPU code is already the engine's own? | 14,134 lines in 38 files use raw WebGPU types, reaching into Babylon internals. | 116 uses of `_device`, 80 of `underlyingResource`. | [Surface §4](research/babylon-surface.md#4-already-the-engines-own-gpu-code-passing-through-babylon) |
| What is in the Babylon patch? | Every hunk is a speed or limit workaround or a missing feature. | 1,426 lines, 67 hunks. Files: 17 (Surface) vs 18 (Shader carry-over): the reports disagree. | [Surface §6](research/babylon-surface.md), [Shaders §1-2](research/shader-carryover.md#2-babylons-shaders-the-engine-relies-on) |
| How much engine shader text carries over? | About 95% unchanged or by script (estimate). | 17,354 of 18,343 lines; about 700 lines of TypeScript hand-rewritten. | [Shaders §7](research/shader-carryover.md#7-carry-over-estimate-est) |
| How much Babylon shader text is needed, and how entangled? | 10,008 lines; 61% tied to Babylon's defines and uniforms. | 6,089 lines need a script plus review; 3,919 nearly as is (estimate). | [Shaders §2](research/shader-carryover.md#2-babylons-shaders-the-engine-relies-on) |
| What must the PBR template keep? | The 33 named injection points used by 40 plugin files. | PBR closure 6,047 lines, 313 defines, 1,355 conditional lines. | [Shaders §3-4](research/shader-carryover.md#3-injection-points-and-plugins) |
| Which browser-only APIs does the render path use? | Per frame only the UI texture path (canvas 2D, text measuring, `copyExternalImageToTexture`, video) and canvas size; the rest is load-time. | 12 files use canvas 2D; `RenderSurface.canvas` is typed `HTMLCanvasElement`. | [Surface §8](research/babylon-surface.md) |
| Can TypeScript run natively without a web view? | Possible routes exist, none tested here. | Deno 2.9+ "raw backend" (no Android listed); wry hybrid example; V8 and QuickJS options. | [Survey §8c](research/survey.md#8-the-native-path) |

## Babylon baseline

Today's Babylon renderer on the reference machine, from [baseline/results.json](baseline/results.json), label `1920x1080-native`. Each row is the median of 5 runs of 900 frames (as the file gives it). Two other labels exist in the file and are not used here: `post-gaps` (run after later engine changes, 5 runs) and `no-gap30` (night city only, 3 runs), plus one `smoke` row.

Each tier ran with its own settings, dynamic resolution included: the bench's `--dynamic` switch has no effect (`samples/nightcity/scripts/bench/benchFlags.ts` says so). The tech demo's Low tier draws at 1440×810, and its High tier ended one run of five at 1706×960. The file also holds label `final` (3 runs; master after ADR 0821 gaps 33, 38 and part of 35), which matches these rows within run-to-run spread.

| Sample | Tier | fps | Frame p50 ms | Frame p99 ms | CPU p50 ms | GPU p50 ms | Draw calls |
|---|---|---:|---:|---:|---:|---:|---:|
| techdemo | Low | 50 | 20.0 | 33.8 | 8.4 | 2.41 | 97 |
| techdemo | Medium | 50 | 20.0 | 36.8 | 9.6 | 8.78 | 108 |
| techdemo | High | 48.8 | 20.5 | 41.3 | 14.7 | 13.35 | 116 |
| techdemo | Ultra | 41.8 | 23.9 | 44.7 | 17.2 | 16.45 | 118 |
| techdemo | Cinematic | 42 | 23.8 | 51 | 17.2 | 16.32 | 118 |
| nightcity | Low | 43.3 | 23.1 | 40.9 | 19.8 | 4.35 | 1036 |
| nightcity | Medium | 45.2 | 22.1 | 131.8 | 17.9 | 7.75 | 351 |
| nightcity | High | 43.3 | 23.1 | 95.2 | 18.3 | 13.87 | 226 |
| nightcity | Ultra | 37.6 | 26.6 | 101.2 | 21.2 | 17.09 | 231 |

"CPU" here is renderer CPU (`Graphics.frameStats.cpuMs`: from the renderer's sync to the end of its frame), not the whole page thread; scripts, the ECS, physics and the browser's own work are outside it. On night city the frame time (23.1 ms at Low and High) is the whole thread: the CPU profile shows it idle for under 1 ms a frame.

CPU p50 is larger than GPU p50 on all 9 rows. The gap is large on night city Low (19.8 vs 4.35 ms) and tech demo Low (8.4 vs 2.41 ms) and small on tech demo Ultra and Cinematic (17.2 vs 16.45 and 16.32 ms), so the frame is limited by CPU work first, with the GPU close behind at the higher tiers. Frame p50 of 20.0 ms is the display cap.

Oddities in the file: the techdemo Low row has output 1440x810 although the label says 1920x1080; techdemo High renders internally at 1706x960 (scale 0.888). Night city medium/high/ultra p99 frames are 95-132 ms. The file does not say whether the machine was idle.

Capture noise: five captures of one build of night city (taken while measuring ADR 0821's gaps) differ from each other in up to 13 % of pixels by more than 8 levels of 255, so a capture can't prove that no pixel changed.

## Not verified

Marked unverified, unexplained, provisional or not measured in the reports:

- **Run-to-run differences.** Each runner ran twice: once while other agents compiled and tested, once alone. Medians of the wasm and native work agree within a few percent. Three things moved by more: the browser's cost per draw (0.45 us busy, 0.55 us alone; a third run alone repeated 0.55), page boot (about 90 ms slower alone) and native pipeline creation on 8 threads (DX12 24 s busy, 33 s alone). The cause is not known; one guess, not tested, is that the processor holds a higher clock speed while other work keeps it loaded. No comparison between implementations changed. The baseline file does not record machine load.
- **Low-end devices.** Nothing was measured on a low-end Android device. Android WebView WebGPU version and GPU allow-list not found; Samsung Xclipse and Imagination status unconfirmed; Android Vulkan features unknown. [Survey §3, §8a](research/survey.md#3-webgpu-in-the-hosts)
- **Tauri WebView2.** Only Edge 159 was run; same Chromium version as WebView2 is unconfirmed. Headed vs headless Edge not compared in draw-path. Memory limits (4 GB) on WebView2, low-memory machines and Android not measured.
- **Native DX12 pipeline compile time.** Cause unknown: 661-694 ms against the browser's 288 ms (FXC vs DXC not confirmed); no pipeline-cache run; AMD only; other drivers unknown. [Boot §3](boot/README.md#3-pipelines-the-big-one)
- **Native DX12 indirect draws** at 368 ms for 50,000 draws: cause not profiled. Multi-draw-indirect through wgpu on the web not requested or used. [Draw-path](draw-path/README.md#findings)
- **Native image difference** (53-260 bytes): not diagnosed. Draw-path page stalls (p99.9 30-190 ms) not traced; GPU time not measured; no per-draw bind groups, bindless or per-frame uniform upload variants.
- **Hidden extra copies** in `writeBuffer` (Dawn, wgpu) not observed.
- **Pipelines:** why the hybrid warm-up stops working at 200 pipelines; what the persistent shader cache is; whether a `custom` wgpu backend could adopt a device; whether wgpu can draw into a Babylon texture with different usage flags.
- **Size:** naga alone not sized; 5.5 KB difference between default and minimal features unexplained; wgpu overhead for a full engine unknown (spike renderer has one pipeline); the split of the +6,622 B async cost unknown. `adapter.info` description is empty without the developer flag.
- **Boot:** present-to-glass latency is an estimate.
- **Shared memory:** `externref` cost and wasm-bindgen glue overhead not measured; simd128 consumer not measured (estimate 2-4x); slower write at 1M and 100% changed unexplained; memory64, nightly Rust threads and two Rust instances on one memory not tried; frames not paced and nothing drawn.
- **Survey items marked [U]:** naga and Tint mismatch lists, wasm64 on stable Rust, threads under Tauri and Android, Filament's WebGPU backend, Unity and Unreal web figures, Bevy's web fallbacks, build times, DWARF debugging, V8 JIT on Android, the hybrid web view layout. [Survey](research/survey.md#unverified-worth-a-spike)
- **Shader carry-over:** all counts after the first table are estimates; naga was not run on the plain WGSL; Tint/naga differences all [U]; reachable defines of the 313 not measured; per-plugin uniform counts not tabulated; plugin shader text is a floor; ADR 0821 says 41 plugins, the count is 42. [Shaders](research/shader-carryover.md)
- **Babylon surface:** feature sizes (S/M/L) are estimates from file sizes; frame/load labels in §8 come from file names. [Surface](research/babylon-surface.md)

## Layout

| Folder | Holds | Run |
|---|---|---|
| [draw-path/](draw-path/README.md) | Same scene drawn by JS, wgpu in wasm, web-sys in wasm, and native wgpu (DX12, Vulkan); five draw modes; `results.json` | `node spikes/render-core/draw-path/run.mjs` (about 35 min; `--profile smoke` about 1 min; `report.mjs` prints tables) |
| [boot/](boot/README.md) | Size matrix, boot timing, pipeline creation (sync, async, paced), device sharing, timestamps, WGSL check, native half; `results.json`, `results.md` | `node spikes/render-core/boot/run.mjs` (about 1.5 h; `--profile smoke`; `--only boot,pipelines,share,ts,wgsl,native`) |
| [shared-memory/](shared-memory/README.md) | Scene columns in wasm memory: storage variants, growth, call cost, Worker, `writeBuffer`; `results.json`, `results.md` | `node spikes/render-core/shared-memory/run.mjs` (about 15 min; `--profile smoke`; `--only q1,q3`) |
| [research/](research/survey.md) | Notes, no runner: [survey](research/survey.md) (wgpu, hosts, Bevy, prior art, native path), [shader carry-over](research/shader-carryover.md), [Babylon surface](research/babylon-surface.md) | none |
| [baseline/](baseline/results.json) | Babylon baseline per sample and tier; `results.json`, `raw/` reports | `node spikes/render-core/baseline/run.mjs` (options `--samples`, `--tiers`, `--runs`, `--frames`, `--size`, `--label`); it has no README, usage is from the header of `run.mjs` |

The runners need Rust with `wasm32-unknown-unknown`, `wasm-bindgen-cli` 0.2.130, Edge and the repository's `playwright`. Run them alone on the machine.
