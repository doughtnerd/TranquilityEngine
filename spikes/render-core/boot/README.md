# Render core boot spike (wgpu in wasm vs raw WebGPU, Edge on Windows)

> **Second run, 2026-12-23, alone on the machine:** `results.json`, `results.md` and `run-idle.log`. The text below describes the first run, made while other work used the machine and kept as `results-shared-machine.*`. The second run's boot times are about 90 ms slower on every row and native creation on 8 threads is slower (DX12 33 s against 24 s for 200); sizes, pipeline times in the browser and every yes/no answer are unchanged. The summary in [../README.md](../README.md) uses the second run.

Throwaway feasibility spike for ADR 0545 stage 5 path (b): an engine-owned Rust render core on `wgpu`, compiled to
WebAssembly, WebGPU only, that must later also run natively with no webview. Everything is in this folder; nothing
outside it was touched.

**Status of the numbers.** Measured on the reference machine (Ryzen AI Max+ 395, Radeon 8060S, Edge 159, Windows 11)
while other agents were compiling on it for part of the time, so every timing is provisional until
`node spikes/render-core/boot/run.mjs` is re-run alone on an idle machine. Run 0 of the cold pipeline and native
numbers also overlapped a few shader seeds with an earlier smoke test (the GPU driver has its own shader disk cache);
the runner now salts the seeds per invocation. Medians are over 5 fresh runs; "max" is the worst of the 5 (there are not
enough samples for p99). Nothing here is an estimate "(est.)" unless it says so; claims I did not verify are tagged [U].

## Questions

1. **Size** of a minimal wgpu renderer (device, one lit pipeline, depth target, instanced draw), by feature set,
   opt-level, wasm-opt, panic mode; the same renderer on raw `web-sys`; whether naga can be left out; whether one crate
   can build for web and native.
2. **Boot**: navigation start to wasm instantiated, adapter and device ready, first frame; cold (fresh profile) and warm.
3. **Pipeline creation**: 50 and 200 distinct ~1,500-line pipelines; wall time to usable and the longest frame stall;
   does wgpu on the web have asynchronous creation; can JS create them and hand them to Rust.
4. **Device sharing**: can Rust (wgpu, web-sys) use a `GPUDevice` / `GPUTexture` / canvas that JavaScript made?
5. **Timestamp queries** in Edge and from wgpu in wasm.
6. (Added by the owner) naga on native vs Tint in the browser: do they accept the same WGSL; native pipeline cost on
   Windows beside the browser's; can one crate build both ways.

## Method

* Rust workspace in this folder: `wgpu-min` (wgpu 31.0.1, features `webgpu`+`wgsl`), `wgpu-default` (wgpu default
  features; the crate that also builds natively), `wgpu-webgl` (adds `webgl`, i.e. wgpu-core and naga, for size
  comparison only), `raw-app` (raw `web-sys` WebGPU, no wgpu), `native` (Windows binary around the same renderer core).
  The renderer core is shared source in `common/` (`core.rs` is platform-neutral wgpu; `web.rs` the wasm exports;
  `scene.rs`/`scene.wgsl` the scene, also ported to `web/jsscene.js` for the plain-JS floor).
* Release profile as `native/nav/Cargo.toml` (opt 3, LTO, cgu 1, abort); `os`, `oz` and `o3-unwind` are variants.
  `wasm-bindgen` 0.2.130 `--target web`, `wasm-opt` from the `binaryen` npm package (v124) with `--all-features`.
* Browser runs: Playwright `chromium.launch({channel: "msedge", headless: false})`, a new launch for every run (fresh
  profile), real GPU (the page logs the adapter; the runner refuses SwiftShader), port 3932. Boot: 5 launches x 3 loads
  of each of JS / raw / wgpu; load 1 is cold, loads 2 and 3 warm (HTTP cache and V8 code cache). Pipelines: 5 launches;
  each pipeline is a distinct 1,518-line, 54 KB WGSL module (`web/shaders.js`: 44 PBR-style shading functions with
  per-variant constants, loop counts and branches), seeds salted per invocation; "usable" = until a pass that sets and
  draws with every pipeline has finished on the GPU. A rAF loop clears a canvas through the same device every frame, so
  the longest rAF gap (display is 50 Hz here: baseline gap 20 ms) shows a frozen page. Native: same renderer core, DX12
  and Vulkan, offscreen, pipelines created one at a time and from 8 threads.
* wgpu and web-sys receive the page's `GPUDevice` through a small JS shim (`shareDevice` in `web/common.js`) that
  makes `navigator.gpu.requestAdapter()` return the page's own adapter whose `requestDevice()` returns the page's device.

## Findings

### 1. Size (answer: tiny, nothing like 1-3 MB; 1-3 MB only appears if wgpu-core and naga are compiled in)
* wgpu on the WebGPU backend only: **147,000 B wasm raw / 45,346 B brotli** (54,686 gzip) at opt 3 with no wasm-opt;
  **132,233 / 43,617 brotli** with `wasm-opt -O3`. Best raw size 124,857 (opt `z` + `wasm-opt -Oz`) but brotli is
  44,044: compressed size is flat across every opt-level and wasm-opt level (43.6-47.0 KB), so opt 3 + `wasm-opt -O3`
  is the right pick (fastest code, smallest brotli). JS glue adds 54.8 KB raw / 9.3 KB brotli. **About 53 KB brotli
  in total** (wasm + glue).
* Raw `web-sys` renderer: 59,612 raw / 19,149 brotli at opt 3 with no wasm-opt; best 46,630 raw (opt `s` + `wasm-opt -Oz`) and
  17,195 brotli (opt `s` + `wasm-opt -O3`); glue 37.2 KB raw / 6.9 KB brotli. **About 24 KB brotli in total**: wgpu costs about 29 KB brotli over raw bindings, for a
  renderer this size. (The gap grows with what wgpu validates and tracks; this is a lower bound for wgpu's overhead
  [U for a full engine].)
* `panic = "unwind"` changes nothing (146,989 vs 147,000): wasm32-unknown-unknown has no unwinding.
* Leaving `name`/`producers` sections out of the wasm-bindgen output matters a lot: 270,518 raw with default flags
  (55,781 brotli) vs 147,000 (45,346).
* **naga is already out of the web build.** With `webgpu` only (and also with wgpu's default features, which on
  wasm32 reduce to the same thing) wgpu passes the WGSL string to `createShaderModule`; `cargo tree` shows no
  `naga`, `wgpu-core` or `wgpu-hal` in the wasm dependency tree. The `wgsl` feature is only a gate for the
  `ShaderSource::Wgsl` enum variant on the web. Adding `webgl` (wgpu-core, naga, the GLES backend) gives **2,813,158 raw /
  734,537 brotli** (2,657,697 with wasm-opt): 19x larger. I could not size naga on its own (it only enters with
  wgpu-core) [U].
* **One crate builds both ways.** `rc_wgpu_default` depends on `wgpu = "31.0.1"` with default features. For
  `wasm32-unknown-unknown` that is the WebGPU backend without naga (152,529 raw / 46,904 brotli, 3.8% over the
  hand-picked min set; the extra bytes are the `std` feature [U exact cause]); for x86_64 Windows the same crate
  compiles with DX12, Vulkan, wgpu-core and naga, and `native/` runs the same `Core` renderer offscreen on both.
  No cfg juggling in the renderer: the target decides.

### 2. Boot
Cold (load 1), p50: glue loaded 39 ms, **wasm compiled and instantiated 52 ms** (about 13 ms of that is the
instantiate: `wasmInstantiateMs`), **adapter 283 ms, device 291 ms**, first frame queued 294 ms, next rAF
(presented, est.) 313 ms. Warm (load 3): wasm ready 38 ms, adapter 133 ms, device 142 ms, first frame queued 145 ms,
next rAF 170 ms. The plain-JS floor is 288 ms device / 291 ms queued cold and 126 / 129 ms warm, so **wgpu in wasm
costs about 3 ms cold and about 15 ms warm** over doing it in JS; raw web-sys costs about 6 ms warm and is level with plain JS cold. Almost all of the boot is the browser's adapter request (about 240 ms cold, 100 ms warm): the render core
does not change it. Warm wasm load drops by about 14 ms (V8 code cache / HTTP cache). The device-ready mark is
taken by wrapping `GPUAdapter.requestDevice`, the first-submit mark by wrapping `GPUQueue.submit`.

### 3. Pipelines (the big one)
* **wgpu on the web has only the blocking form.** `wgpu` 31.0.1's WebGPU backend calls `device.createRenderPipeline`;
  its vendored bindings contain `createRenderPipelineAsync` but nothing calls it, and wgpu's public `Device` has no
  `create_*_pipeline_async` (checked in `wgpu-31.0.1/src/backend/webgpu.rs` and `src/api/device.rs`).
* **JS cannot hand pipelines to wgpu.** wgpu imports foreign handles only for textures
  (`Device::create_texture_from_webgpu_handle`) and exports raw handles (`Device::as_webgpu()`); there is no
  import for pipelines, shader modules or buffers. Rust can create async pipelines itself through raw web-sys
  (`raw-async` below) or through the device handle, but a wgpu `RenderPass` cannot draw with them.
* Blocking creation is serial and slow: **about 297 ms per pipeline** (50 in 14.9 s, 200 in 60-63 s), identical for
  plain JS (`js-sync`), wgpu (`wgpu-sync`) and raw web-sys (`raw-sync`): wgpu adds nothing measurable. During it
  **the page does not present a frame for the whole duration** (longest rAF gap 14.6 s of 14.9 s). The JS thread is
  not the blocked part (the create calls return in 13 ms for 50, 42 ms for 200; there are no long tasks), the
  GPU process is.
* Asynchronous creation (`createRenderPipelineAsync`, from JS or from Rust via raw web-sys) compiles in parallel:
  **2.4 s for 50, 9.0 s for 200 (6.2-6.7x faster)**, but unpaced it still freezes frames (gap 1.7 s of 2.4 s; 8.3 s
  of 9.0 s). 13 ms per module of Tint-side work on the GPU process (`js-modules`: 200 modules alone freeze frames
  for 2.7 s) is the reason: creating the modules is the stall, not the compile.
* **Pacing fixes the stall without losing the speed**: async creation two pipelines per frame (`js-async-paced`)
  finishes 200 in **8.4 s with a longest frame gap of 200 ms** (vs 8.3 s gap unpaced). Pacing blocking creation
  (`wgpu-sync-paced`, one per frame) cannot help: 56.5 s for 200 and a 560-620 ms gap, because each pipeline is a
  300 ms stall on its own.
* Trick, not a solution: warm the driver/Dawn caches with JS `createRenderPipelineAsync`, then let wgpu create the
  identical pipelines (`hybrid`). At 50 it worked: wgpu's blocking creation took 18 ms after a 2.6 s async warm-up.
  At 200 the total was 48.6 s (the 62 ms issue time hides a second compile at first use): the cache did not hold
  [U why; guess: Dawn's in-memory cache limit or auto-layout pipelines not deduplicating]. Do not rely on it.
* Warm second load (same shaders, same profile): js-async 2.38 -> 1.91 s, wgpu-sync 17.95 -> 9.32 s: something
  (Dawn or the GPU driver) caches compiled shaders across page loads, but only partly. The runner salts seeds because
  of it.
* Native, same shaders (wgpu on Windows, FXC for DX12 by wgpu's default [U], driver compile): DX12 **667 ms per pipeline
  one at a time (34 s for 50, 129 s for 200), 24 s for 200 on 8 threads**; Vulkan **123-128 ms per pipeline (6.4 s for
  50, 19.1 s for 200), 3.3 s for 200 on 8 threads**. The browser's blocking path (297 ms) is 2.2x faster than wgpu's
  DX12 path and slower than Vulkan; the browser's parallel async path (45 ms effective) beats wgpu DX12 on 8 threads
  (120 ms effective). Native has no frame to freeze but the same shaders cost the same order of magnitude: pipeline
  compile must be a load-time job on both targets.

### 4. Device sharing (answer: yes, both layers)
`web/share.js` (results in the table below):
* JS creates the `GPUDevice`; wgpu takes it through the shim and **`Renderer::device_handle() === device`**
  (identity check through `Device::as_webgpu()`).
* JS creates a `bgra8unorm` texture and clears it magenta; Rust (wgpu: `create_texture_from_webgpu_handle`; raw
  web-sys: pass the `GPUTexture`) draws the scene into it with `LoadOp::Load`; JS reads it back: 327,799 pixels
  drawn, 593,801 still magenta, corner untouched; then JS copies it into its own canvas `getCurrentTexture()`.
  Works identically for wgpu and raw web-sys.
* wgpu can also create its surface on the canvas JS already configured (same context object, same device) and
  render to it: the canvas centre read back non-clear colour, corner = Rust's clear colour.
* So a staged migration is possible: Babylon (JS) owns the device and presents; the new core draws into textures
  Babylon created, in the same frame. Caveats: wgpu validates what it sees, not what Babylon did to the texture
  (usage flags and format must match, `create_texture_from_webgpu_handle` trusts the descriptor); the wasm module
  must be handed the device before wgpu's `request_device` runs (the shim) because wgpu has no "adopt this
  device" constructor [U whether the `custom` backend could provide one].

### 5. Timestamp queries (answer: yes, both)
`timestamp-query` is in Edge's adapter features on this machine. wgpu requests it (`Features::TIMESTAMP_QUERY`),
resolves it through a mapped buffer and reads per-pass ms. Default Edge flags **quantise to about 65.5 us steps**:
one scene pass reads 0.0000 or 0.0655 ms; 100 repetitions 0.79 ms, 1000 repetitions 9.24 ms (8 distinct values in
15 samples). With `--enable-webgpu-developer-features` the same readings are unquantised (0.016 ms, 0.83, 9.20) and
the adapter description appears ("AMD Radeon(TM) 8060S Graphics"; the default flags hide it: `vendor: amd,
architecture: rdna-3`, empty description). Per-pass GPU ms in a shipped build is usable for passes of a few tenths
of a millisecond and up, not for finer.

### 6. WGSL: Edge (Tint) vs naga
23 files: 20 generated 1,518-line variants, the scene shader, and two deliberately broken ones. naga 31
(parse + validate, all capabilities) accepted 21, Edge accepted 21, **no disagreement**, including both rejects.
naga takes about 6.5 ms per 1,500-line shader to parse and validate.

## Recommendation

* **Device layer: wgpu, `default-features = false, features = ["webgpu", "wgsl"]` on `wasm32`, default features
  (DX12/Vulkan) natively.** One crate (`wgpu-default`) already builds both. wgpu costs about 29 KB brotli over raw
  bindings, 3-15 ms at boot, nothing measurable in pipeline creation, and it is the only layer that can leave the
  webview. Ship `opt-level = 3`, `lto`, `codegen-units = 1`, `wasm-opt -O3`, wasm-bindgen with the name and producers
  sections removed. Never enable `webgl` (19x bigger).
* **Pipelines: compile off the frame, in parallel, paced.** Blocking creation is 297 ms per big pipeline and freezes
  the page for the whole time; 200 take a minute. On the web, wgpu cannot do better today, so the cleanest options
  are: (1) a small upstream or patched change adding async pipeline creation to wgpu's WebGPU backend (the binding
  already exists; the work is in wgpu's dispatch layer) [U cost]; or (2) the render core keeps its pipelines behind
  its own `Pipeline` handle, creates them on the web through raw `createRenderPipelineAsync` and draws with raw
  web-sys passes, and uses wgpu only natively, which gives up the single code path the owner wants. Until (1), load
  pipelines behind the loading screen with the loading screen not animating, or accept 1/pipeline-count of stall per
  frame with pacing.
  Natively, creation is a load-time job too: DX12 667 ms and Vulkan 125 ms per pipeline here, so use threads (8
  threads: 5x) and prefer Vulkan or a pipeline cache where the target allows [U for non-AMD drivers].
* Shader variants matter more than API choice: 200 pipelines of this size are 9 s even in the best (async) case.
  ADR 0080's warm-up must count variants and budget them.
* Keep `timestamp-query` per-pass GPU timing as an optional dev feature (needs the developer-features flag for
  sub-0.1 ms accuracy).

## Reproduce

```
node spikes/render-core/boot/run.mjs                 # full: builds what is missing, ~1.5 h, writes results.json + results.md
node spikes/render-core/boot/run.mjs --profile smoke # 1 run, small n, writes results.smoke.json
node spikes/render-core/boot/run.mjs --skip-build --only boot,pipelines --modes js-async,wgpu-sync
```
Needs Rust (`wasm32-unknown-unknown`, `wasm-bindgen-cli` 0.2.130 on PATH), Edge, and Node (the runner spawns children
with `process.execPath`; Playwright comes from the repo's root `node_modules`; `npm install` here fetches `binaryen`
for wasm-opt on first run). `--only` takes `boot,pipelines,share,ts,wgsl,native`. Close other work first: a busy machine
changes every timing here (the first smoke run, while other agents compiled, was 2x slower).

## Still unverified

* Idle-machine timings (re-run needed); results from run 0 had partly overlapping shader seeds (fixed in the runner).
* Why the hybrid warm-up stops working at 200 pipelines; whether Dawn uses DXC or FXC (the browser's 297 ms per
  pipeline against native FXC's 667 ms suggests different compile paths); what the persistent shader cache is and
  where it lives.
* Size of naga alone; the cause of the 5.5 KB difference between default features and the min set; wgpu's overhead
  for a full engine (the renderer here has one pipeline).
* `adapter.info` description is empty without the developer flag: only vendor and architecture are visible to a
  shipped build.
* Android and WebView2 specifically: only Edge 159 (same Chromium/Dawn as WebView2 [U version equality]) was run.
* Whether the `custom` wgpu backend could adopt a foreign device without the `requestDevice` shim; whether wgpu
  could draw into a Babylon-owned texture whose usage flags differ.
* Present-to-glass latency: "next rAF after first frame" is an estimate of presentation, not a measurement.
* Native timings are for AMD only, for the DX12 path wgpu's default shader compiler; no DXC or pipeline-cache run.

## Files

`run.mjs` runner; `build.mjs` builds and size matrix; `native.mjs` native half; `report.mjs` markdown; `server.mjs`;
`web/` pages (`boot`, `pipelines`, `share`, `ts`, `wgslcheck`) and shader generator; `common/` shared Rust;
`wgpu-min`, `wgpu-default`, `wgpu-webgl`, `raw-app`, `native` crates; `results.json` / `results.md` the data.

## Async pipelines through wgpu

The finding in section 3 (wgpu 31.0.1 can only create pipelines the blocking way) is already an open upstream pull
request, gfx-rs/wgpu#10438 (`Device::create_render_pipeline_async` and `create_compute_pipeline_async`, by abdymazhit).
Its diff applied to a clone of the official repository at tag `wgpu-v31.0.1` (branch `myco/v31-async-pipelines`,
commit 572386141d498821ceefde9d134a6e3cc5ba49a7, local only, nothing pushed):

* **Applied with no edits**: every hunk of every file except CHANGELOG.md (left out on purpose). Nothing was ported by hand.
  The PR's new tests (`tests/tests/wgpu-gpu/pipeline.rs`) applied too.
* Checks: `cargo check -p wgpu` natively and for `wasm32-unknown-unknown` with `webgpu,wgsl` (and `webgpu,webgl,wgsl`): clean.
  `cargo test -p wgpu-test --test wgpu-gpu -- pipeline:: --test-threads=1`: **56 passed, 0 failed**, on Vulkan, DX12,
  DX12 WARP and GL (the five new async tests run on each; `.gpuconfig` made with `wgpu-info --json`, and the harness needs
  `--test-threads=1` outside nextest). The spike builds against it.
* How the spike uses it: `--wgpu-clone <dir>` (or env `MYCO_WGPU_ASYNC_CLONE`) adds cargo `--config patch.crates-io...` for
  `wgpu` and `wgpu-types` and builds `out/web/pkg/wgpu-async` with the `async-pipelines` feature; the repo's Cargo.toml
  never names the clone. Without it `wgpu-async` modes are skipped and `results.asyncPipelinesSkipped` says why.
  Modes `wgpu-async` (all at once) and `wgpu-async-2` (two per frame) drive `Renderer::pipeline_async` from the same JS loops as
  `js-async` / `js-async-2` (`js-async-2` = `js-async-paced` with two per frame).
* **Same image**: `web/asynccheck.js` renders the lit scene with a blocking-made and an async-made pipeline: 0 of
  921,600 pixels differ (287,581 drawn). A broken shader's pipeline error comes back as `Err` from the future and nothing
  reaches the uncaptured-error handler; the broken *module* itself (made synchronously) still reports through the
  error scope, as before.

Numbers (ms, p50 / max of 5 fresh launches, **provisional: another agent was compiling and testing on the machine**):

| mode | n=50 usable | n=50 longest frame gap | n=200 usable | n=200 longest frame gap |
|---|---|---|---|---|
| wgpu-sync (blocking) | 15,278 / 18,687 | 15,185 / 18,606 | 59,958 / 69,664 | 59,879 / 69,562 |
| wgpu-async | 2,280 / 2,394 | 1,601 / 1,661 | 8,785 / 8,908 | 7,943 / 8,123 |
| wgpu-async-2 (2 a frame) | 2,331 / 2,445 | 100 / 100 | 9,228 / 9,286 | 240 / 240 |
| js-async (reference) | 2,368 / 2,594 | 1,721 / 1,861 | 9,184 / 9,314 | 8,303 / 8,383 |
| js-async-2 (reference) | 2,455 / 2,626 | 100 / 120 | 9,193 / 9,272 | 220 / 240 |

wgpu's async creation behaves like the JS API: 6.5-6.8x faster than blocking, and with two a frame the frame gap is
100-240 ms instead of the whole duration. wgpu itself adds nothing measurable over JS (within run-to-run noise).

Size (wasm, wasm-opt -O3, raw / brotli): the minimal renderer without the patch 132,217 / 43,701, with the patch
131,876 / 43,778 (unchanged: nothing calls the new API, so it is dropped). The pages' build with extras: 151,921 / 49,938 before;
172,070 / 56,560 once the async API is used (**+20,149 raw, +6,622 brotli, +13%**; that includes the wasm-bindgen future
and promise glue in the spike, not only the patch [U split]).

## Results (generated from results.json by report.mjs)

Generated 2026-12-23T17:46:42.589Z, profile `full`, Edge 159.0.4402.78, AMD RYZEN AI MAX+ 395 w/ Radeon 8060S           (32 threads, 64 GB), GPU as the page sees it: {"vendor":"amd","architecture":"rdna-3","device":"","description":""}.
Machine load average at start: [0,0,0] (provisional if other work was running). Timings taken while other work may have been running on the machine: provisional unless re-run idle.

### 1. Size (minimal renderer: device, lit pipeline, depth target, instanced draw)
rustc rustc 1.99.1 (58cf8f9c3 2026-10-13), wasm-bindgen wasm-bindgen 0.2.130, wgpu 31.0.1. Sizes are raw / gzip / brotli (q11) bytes; wasm-bindgen with name and producers sections removed unless stated.

| crate | opt | wasm (no wasm-opt) | wasm-bindgen default flags | wasm-opt -O3 | wasm-opt -Os | wasm-opt -Oz | JS glue |
|---|---|---|---|---|---|---|---|
| wgpu-min (webgpu+wgsl features) | o3 | 146975 / 54688 / 45300 | 270493 / 74270 / 55707 | 132217 / 52975 / 43701 | 130981 / 52913 / 43599 | 130194 / 52967 / 43786 | 54812 / 10834 / 9267 |
| wgpu-min (webgpu+wgsl features) | os | 151156 / 56156 / 47127 | 341071 / 81514 / 61342 | 132227 / 54745 / 45547 | 130436 / 54554 / 45322 | 128945 / 54676 / 45592 | 54812 / 10837 / 9268 |
| wgpu-min (webgpu+wgsl features) | oz | 146373 / 54792 / 45874 | 371403 / 83871 / 62531 | 128021 / 53111 / 43933 | 126324 / 52997 / 43786 | 124831 / 53122 / 44002 | 54937 / 10856 / 9291 |
| wgpu-min (webgpu+wgsl features) | o3-unwind | 146964 / 54679 / 45267 | 269950 / 74243 / 55753 | 132207 / 52975 / 43734 | 130971 / 52913 / 43599 | 130184 / 52966 / 43849 | 54803 / 10833 / 9279 |
| wgpu-default (wgpu default features) | o3 | 152502 / 56822 / 46871 | 278051 / 76785 / 57692 | 136572 / 54561 / 44886 | - | 134546 / 54590 / 45121 | 54820 / 10832 / 9267 |
| wgpu-webgl (webgpu+webgl: adds wgpu-core and naga) | o3 | 2813015 / 995659 / 734983 | 3579164 / 1103716 / 796121 | 2657668 / 1001947 / 744229 | - | 2581967 / 1000295 / 745114 | 105967 / 16937 / 14207 |
| wgpu-webgl (webgpu+webgl: adds wgpu-core and naga) | oz | 2174806 / 769324 / 605464 | 4090316 / 999132 / 718714 | 2045488 / 800653 / 623009 | - | 1970070 / 800249 / 625733 | 105916 / 16937 / 14232 |
| raw web-sys (no wgpu) | o3 | 59612 / 23153 / 19149 | 116881 / 32508 / 24545 | 50984 / 21393 / 17857 | 50937 / 21394 / 17848 | 50909 / 21416 / 17840 | 37186 / 7861 / 6860 |
| raw web-sys (no wgpu) | os | 54991 / 22338 / 18743 | 115420 / 32212 / 24496 | 46792 / 20478 / 17195 | 46757 / 20446 / 17202 | 46630 / 20521 / 17272 | 37228 / 7863 / 6840 |
| raw web-sys (no wgpu) | oz | 54835 / 22967 / 19275 | 118355 / 33216 / 25462 | 47181 / 21256 / 17928 | 46815 / 21168 / 17857 | 46727 / 21240 / 17941 | 37004 / 7860 / 6857 |

wgpu default features produce byte-identical wasm to the `webgpu`+`wgsl` build: false.

### 2. Boot (ms from navigation start, p50 / max over runs; each run is a fresh Edge profile; load 1 cold, later loads warm)
| impl | load | glue loaded | wasm ready | adapter ready | device ready | renderer ready | first frame queued | first submit GPU-done | next rAF after first frame |
|---|---|---|---|---|---|---|---|---|---|
| js | 1 | - | - | 278.8 / 310.6 | 288.1 / 320.9 | 290.3 / 323.5 | 290.7 / 324 | 314.1 / 351.2 | 313.2 / 360.3 |
| js | 2 | - | - | 127.5 / 159.7 | 135.9 / 167.3 | 138 / 169.7 | 138.5 / 170.1 | 160.6 / 192.6 | 169.6 / 207.1 |
| js | 3 | - | - | 117.2 / 140.1 | 125.6 / 147.9 | 128 / 150 | 128.5 / 150.5 | 150.5 / 173.5 | 150.3 / 183.6 |
| raw | 1 | 43.7 / 47.9 | 56.2 / 58.6 | 272.9 / 302.3 | 281.9 / 312.6 | 283.7 / 314.5 | 284.3 / 315.2 | 307.2 / 341.9 | 317.4 / 341.4 |
| raw | 2 | 29.3 / 34.1 | 39.6 / 43 | 125.5 / 146.2 | 133.4 / 155.1 | 135 / 156.8 | 135.4 / 157.4 | 158.3 / 180.7 | 164.2 / 191 |
| raw | 3 | 29.3 / 30.7 | 38.4 / 39.4 | 123.7 / 131.1 | 131.9 / 139.1 | 134.1 / 140.7 | 134.6 / 141.3 | 158 / 163.8 | 163.9 / 165.6 |
| wgpu | 1 | 38.8 / 46.3 | 52.2 / 60.6 | 282.9 / 298.6 | 291.3 / 309.9 | 293.1 / 312.1 | 293.8 / 312.8 | 318.4 / 338 | 312.7 / 345.3 |
| wgpu | 2 | 30.9 / 37.1 | 39 / 41.9 | 128 / 151.1 | 140.3 / 161.5 | 142.2 / 163.5 | 142.9 / 164.5 | 166.1 / 188.5 | 171.9 / 192.2 |
| wgpu | 3 | 28.2 / 29.1 | 38.4 / 38.8 | 133.2 / 137.2 | 142 / 146.3 | 143.8 / 148.1 | 144.5 / 149.4 | 168.2 / 172.5 | 169.5 / 179.4 |

### 3. Pipeline creation (generated ~1,500-line WGSL, all distinct; p50 / max over runs)
"usable" = start until a pass drawing with every pipeline has finished on the GPU. "issue" = main-thread ms inside the create calls. Gaps are requestAnimationFrame gaps while the page clears a canvas every frame (baseline = same page before creation).

| mode | n | runs | usable ms | issue ms | longest rAF gap ms | baseline gap ms | long tasks | longest long task ms |
|---|---|---|---|---|---|---|---|---|
| js-sync | 50 | 5 | 14850.1 / 18587.8 | 13.3 / 14.3 | 14784.6 / 18525.8 | 20.1 / 20.2 | 0 | 0 / 0 |
| js-async | 50 | 5 | 2368.3 / 2593.6 | 13.4 / 14.1 | 1720.5 / 1860.6 | 20.2 / 20.6 | 0 | 0 / 0 |
| wgpu-sync | 50 | 5 | 15278.4 / 18687 | 13.5 / 14.5 | 15184.6 / 18605.9 | 20.2 / 20.3 | 0 | 0 / 0 |
| raw-sync | 50 | 5 | 14717.2 / 20353.1 | 12.2 / 15.2 | 14644.7 / 20246.6 | 20.1 / 20.7 | 0 | 0 / 0 |
| raw-async | 50 | 5 | 2390.8 / 2961.1 | 12.9 / 17.2 | 1700.5 / 2040.5 | 20.1 / 20.3 | 0 | 0 / 0 |
| hybrid | 50 | 5 | 2715.7 / 3252.9 | 10.6 / 14.8 | 1900.5 / 2120.7 | 20.1 / 20.2 | 0 | 0 / 0 |
| js-sync | 200 | 5 | 62634.7 / 66679.7 | 42.2 / 42.9 | 62560 / 66621.5 | 20.1 / 20.6 | 0 | 0 / 0 |
| js-async | 200 | 5 | 9183.9 / 9313.5 | 41.2 / 42 | 8302.6 / 8382.6 | 20.7 / 40 | 0 | 0 / 0 |
| wgpu-sync | 200 | 5 | 59957.5 / 69663.7 | 41.4 / 46.6 | 59879.2 / 69562.4 | 20.4 / 20.6 | 1 | 64 / 73 |
| raw-async | 200 | 5 | 9306.9 / 9850 | 45.5 / 47.5 | 8522.7 / 8882.8 | 20.2 / 40 | 1 | 66 / 72 |
| hybrid | 200 | 5 | 48592 / 60532.9 | 40.3 / 43.1 | 36871.9 / 50276.1 | 20.7 / 40.1 | 1 | 63 / 77 |
| js-async repeat1 | 50 | 5 | 2383.8 / 2708.2 | 12.1 / 12.9 | 1720.6 / 1900.6 | 20.2 / 20.7 | 0 | 0 / 0 |
| js-async repeat2 | 50 | 5 | 1911.3 / 2105 | 12.6 / 14.2 | 1540.4 / 1720.5 | 20.1 / 20.2 | 0 | 0 / 0 |
| wgpu-sync repeat1 | 50 | 5 | 17952.9 / 21707.7 | 13.9 / 15 | 17865.7 / 21627 | 20.1 / 20.2 | 0 | 0 / 0 |
| wgpu-sync repeat2 | 50 | 5 | 9319.8 / 12487.2 | 13.2 / 15.3 | 9242.9 / 12404 | 20.1 / 40.1 | 0 | 0 / 0 |
| js-modules | 50 | 5 | 713.6 / 772.6 | 12.7 / 13.4 | 680.2 / 740.2 | 20.1 / 20.3 | 0 | 0 / 0 |
| js-async-paced | 50 | 5 | 2317.4 / 2374.7 | 1570.5 / 1580 | 100.1 / 160.1 | 20.1 / 20.7 | 0 | 0 / 0 |
| js-modules | 200 | 5 | 2798.7 / 2854.5 | 36.1 / 36.1 | 2740.9 / 2800.8 | 20.2 / 20.6 | 0 | 0 / 0 |
| js-async-paced | 200 | 5 | 8409 / 8590.3 | 7617.3 / 7822.3 | 200 / 200.1 | 20.1 / 40 | 0 | 0 / 0 |
| wgpu-sync-paced | 50 | 5 | 14704.4 / 15287.1 | 13999.5 / 14614 | 560.1 / 580.3 | 20.2 / 20.6 | 0 | 0 / 0 |
| wgpu-sync-paced | 200 | 5 | 56508.6 / 56869.4 | 55937.1 / 56287.9 | 580.1 / 620.2 | 20.2 / 20.3 | 0 | 0 / 0 |
| wgpu-async | 50 | 5 | 2280.1 / 2394 | 18.3 / 19.7 | 1600.6 / 1660.5 | 20.5 / 21.2 | 0 | 0 / 0 |
| wgpu-async-2 | 50 | 5 | 2331.3 / 2444.9 | 1540 / 1708.6 | 100 / 100.1 | 20.3 / 21.1 | 0 | 0 / 0 |
| js-async-2 | 50 | 5 | 2454.8 / 2625.9 | 1656 / 1853.1 | 100.2 / 120.1 | 20.2 / 21 | 0 | 0 / 0 |
| wgpu-async | 200 | 5 | 8785.1 / 8907.8 | 60.2 / 63.2 | 7942.6 / 8122.6 | 20.3 / 20.6 | 1 | 64 / 69 |
| wgpu-async-2 | 200 | 5 | 9228.4 / 9286 | 8403.1 / 8467 | 240 / 240.1 | 20.6 / 20.7 | 0 | 0 / 0 |
| js-async-2 | 200 | 5 | 9192.6 / 9272.1 | 8349.9 / 8460.7 | 220.1 / 240.2 | 20.3 / 20.6 | 0 | 0 / 0 |

Shader size: 1518 lines, 53982 bytes each.
- hybrid|50: JS async warm 2609.9 / 3105.4 ms, then wgpu blocking creation of the same pipelines 17.9 / 27.1 ms.
- hybrid|200: JS async warm 9666.7 / 10147.6 ms, then wgpu blocking creation of the same pipelines 61.8 / 76.5 ms.

### 4. Device sharing
| step | ok |
|---|---|
| wgpu: Rust sees the same GPUDevice object | yes |
| wgpu: JS clear, Rust draws into the JS texture | yes |
| wgpu: JS presents the shared texture on its own canvas | yes |
| raw: JS clear, Rust draws into the JS texture | yes |
| raw: JS presents the shared texture on its own canvas | yes |
| wgpu: Rust renders to the canvas context JS had configured | yes |

### 5. Timestamp queries
- adapter has timestamp-query: true; wgpu device has it: true.
- default Edge flags, scene pass ms by repetitions (p50, range): x1: 0.0000 (0.0000..0.0655, 2 distinct); x100: 0.7864 (0.7864..1.5073, 5 distinct); x1000: 9.2406 (8.9784..9.9615, 8 distinct)
- with --enable-webgpu-developer-features: x1: 0.0160 (0.0132..0.0754, 15 distinct); x100: 0.8304 (0.8016..1.7850, 15 distinct); x1000: 9.1998 (9.0170..9.9668, 15 distinct)

### WGSL: Edge (Tint) vs naga
23 files checked; naga accepted 21, Edge accepted 21; disagreements: 0.

### Native pipeline creation (wgpu on Windows, offscreen, blocking create_render_pipeline)
| backend | n | runs | 1 thread total ms (p50 / max) | per pipeline p50 ms | 8 threads total ms (p50 / max) |
|---|---|---|---|---|---|
| dx12 (AMD Radeon(TM) 8060S Graphics) | 50 | 5 | 34384.4 / 35598.8 | 667.2 / 708 | 6725.5 / 8007.9 |
| dx12 (AMD Radeon(TM) 8060S Graphics) | 200 | 5 | 129042.2 / 131093 | 648.4 / 657.1 | 24141.2 / 25197.1 |
| vulkan (AMD Radeon(TM) 8060S Graphics) | 50 | 5 | 6399.9 / 6422.7 | 127.9 / 131.5 | 1181.3 / 1297.8 |
| vulkan (AMD Radeon(TM) 8060S Graphics) | 200 | 5 | 19119.9 / 19218.3 | 123.3 / 123.9 | 3282.7 / 3471 |

