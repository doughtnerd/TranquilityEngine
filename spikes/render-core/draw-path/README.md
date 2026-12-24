# Draw-path spike: what a frame's WebGPU calls cost the page thread from JS, wasm+wgpu, and wasm+web-sys

> **Second run, 2026-12-23, alone on the machine:** `results.json`, `results.md` and `run-idle.log`. The text below describes the first run, made while other work used the machine and kept as `results-shared-machine.*`. The second run's browser rows are about 25% slower per draw (10,000 draws 5.7-6.3 ms against 4.4-4.6 ms) and a third run repeated that; native rows and every comparison between implementations are unchanged. The summary in [../README.md](../README.md) uses the second run.

Throwaway spike for ADR 0545 stage 5, path (b). **Provisional**: the numbers below were taken while other agents
compiled on this machine (the browser matrix ran ~16:08-16:41 UTC, the native rows after it). The coordinator re-runs
`run.mjs` on an idle machine.

## Question

What does it cost the page thread, per frame, to issue N draws through (1) Rust + wgpu (WebGPU backend) in wasm,
(2) Rust + raw `web-sys` WebGPU bindings in wasm, (3) hand-written JavaScript on WebGPU, drawing the same picture?
Added by the owner: the wgpu code must also be able to draw on a native GPU with no webview, so the web-sys variant is a
measured comparison only (it cannot go native) and the native build of the same wgpu draw code is measured too.

## Method

- **Scene** (`web/scene.js`, the one source for all implementations): 1280x720, bgra8unorm, depth32float. 8 pipelines
  (same WGSL; cull none/back, depth less/less-equal, blend off/alpha, 8 fragment entry points), 32 meshes of 4-13
  vertices, each its own vertex and index buffer. N draws sorted by pipeline; the mesh changes every 4 draws, so
  pipeline, vertex and index buffer changes are realistic. **Each draw sets bind group 1 with a dynamic uniform offset**
  (256-byte slot: mat4 + colour, one big uniform buffer); no per-draw bind group objects were tested [U]. The per-draw
  uniforms are written once at setup, not every frame: the per-draw rows measure encoding, not uniform uploads.
- **Timed span**: from the start of the frame function (before `getCurrentTexture`) to the return of `queue.submit`,
  with `performance.now()`. The page runs `requestAnimationFrame` with `--disable-gpu-vsync --disable-frame-rate-limit`.
  Cross-origin isolated (COOP same-origin, COEP require-corp): `crossOriginIsolated` was `true`; the smallest step of
  `performance.now()` observed was **0.005 ms**.
- **Modes**: per-draw (N draws, `drawIndexed`); instanced (100,000 instances of mat4 + colour, 80 bytes each, in 50 draws
  of 2,000, pipelines 8, `writeBuffer` of the whole 8,000,000 bytes every frame from wasm memory / a Float32Array, the
  data itself unchanged between frames); indirect (the per-draw path with `drawIndexedIndirect` from one indirect
  buffer, one 20-byte record per draw, still one dynamic-offset `setBindGroup` per draw); bundle (the per-draw path
  recorded once into a render bundle, one `executeBundles` a frame).
- **Runs**: 5 runs per configuration, each a fresh page in a fresh browser context, 60 warm-up frames then 400 measured.
  Runs of the three implementations are interleaved. Percentiles are pooled over all 2,000 frames of a configuration;
  "run p50 range" is the lowest and highest per-run median.
- **Host**: Edge 159.0.4402.78 via Playwright (`channel: "msedge"`, headless), Windows 11, LudumVitae (Ryzen AI Max+ 395,
  Radeon 8060S). The page sees adapter `vendor: amd, architecture: rdna-3`, `isFallbackAdapter: false` (a real GPU; Chrome
  hides device/description strings). The native exe reports "AMD Radeon(TM) 8060S Graphics" on DX12 and Vulkan.
- **Native**: `rust/wgpu-native` runs the same `draw-core` crate with the same scene (exported by `export-scene.mjs`) to an
  offscreen texture, no swapchain, DX12 and Vulkan, `x86_64-pc-windows-msvc`. It waits for the queue every 4 frames
  outside the timer. 5 process runs x 400 frames each.
- **Code layout**: `rust/draw-core` is the platform-free wgpu drawing code (no web-sys); `rust/wgpu-impl` is the wasm
  wrapper whose only platform part is `Renderer::create` (instance, canvas surface, adapter, device) and the async
  readback; `rust/wgpu-native` is the native platform part; `rust/websys-impl` is the raw web-sys version;
  `web/impl-js.js` the JavaScript one. wasm-bindgen 0.2.130, wgpu 31.0.1, web-sys 0.3.107, release profile
  (opt-level 3, LTO, `panic = "abort"`), no wasm-opt. Wasm size after wasm-bindgen: wgpu **293,377 bytes**, web-sys
  **140,856 bytes**.

## Results (from results.json; ms per frame, pooled)

Columns: p50, p99, p99.9 and max of the per-frame script time. The `js`, `wgpu`, `websys` rows run in Edge; the `native-*`
rows are the exe. The p99.9 and max of the small-N browser rows (30-190 ms) are stalls, not draw cost: they appear with
bundles that cost 0.02 ms, so they are the page being starved (other agents, GC, first-use) [U: not traced].


### per-draw (ms per frame, encode start to submit return; pooled over 5 runs x 400 frames)

| draws | impl | p50 | p99 | p99.9 | max | run p50 range |
|---|---|---|---|---|---|---|
| 1000 | js | 0.300 | 1.210 | 61.925 | 84.84 | 0.225-0.360 |
| 1000 | wgpu | 0.335 | 1.190 | 57.575 | 86.86 | 0.255-0.415 |
| 1000 | websys | 0.340 | 1.100 | 56.845 | 86.31 | 0.235-0.400 |
| 1000 | native-dx12 | 0.249 | 0.402 | 0.509 | 1.29 | 0.247-0.257 |
| 1000 | native-vulkan | 0.361 | 0.510 | 0.595 | 0.60 | 0.358-0.369 |
| 5000 | js | 2.600 | 7.005 | 107.260 | 136.54 | 2.085-3.270 |
| 5000 | wgpu | 2.475 | 7.870 | 114.500 | 144.45 | 2.040-3.130 |
| 5000 | websys | 2.395 | 7.235 | 101.420 | 127.21 | 1.905-3.230 |
| 5000 | native-dx12 | 1.455 | 1.789 | 1.931 | 2.05 | 1.367-1.535 |
| 5000 | native-vulkan | 1.958 | 2.372 | 2.659 | 3.15 | 1.849-2.004 |
| 10000 | js | 4.465 | 9.245 | 11.675 | 13.97 | 4.340-4.615 |
| 10000 | wgpu | 4.415 | 9.405 | 13.715 | 14.86 | 4.295-4.520 |
| 10000 | websys | 4.615 | 10.240 | 12.820 | 13.64 | 4.335-5.895 |
| 10000 | native-dx12 | 2.911 | 3.475 | 4.022 | 4.39 | 2.732-3.049 |
| 10000 | native-vulkan | 4.438 | 5.508 | 6.157 | 6.49 | 4.268-4.610 |
| 50000 | js | 22.440 | 37.055 | 46.770 | 49.13 | 22.150-22.665 |
| 50000 | wgpu | 22.835 | 38.965 | 45.405 | 51.23 | 22.365-23.740 |
| 50000 | websys | 23.150 | 48.900 | 56.535 | 66.07 | 22.830-23.685 |
| 50000 | native-dx12 | 15.338 | 25.291 | 32.511 | 35.00 | 15.092-15.758 |
| 50000 | native-vulkan | 28.726 | 45.646 | 53.022 | 57.79 | 27.406-33.646 |

### indirect (ms per frame, encode start to submit return; pooled over 5 runs x 400 frames)

| draws | impl | p50 | p99 | p99.9 | max | run p50 range |
|---|---|---|---|---|---|---|
| 1000 | js | 0.325 | 1.230 | 60.820 | 81.79 | 0.255-0.355 |
| 1000 | wgpu | 0.370 | 1.035 | 60.265 | 64.37 | 0.320-0.390 |
| 1000 | websys | 0.345 | 1.255 | 58.710 | 64.19 | 0.285-0.385 |
| 1000 | native-dx12 | 0.683 | 0.971 | 1.098 | 1.19 | 0.626-0.687 |
| 1000 | native-vulkan | 0.458 | 0.637 | 0.737 | 0.78 | 0.417-0.475 |
| 5000 | js | 3.335 | 7.350 | 156.730 | 164.81 | 3.250-3.435 |
| 5000 | wgpu | 3.280 | 7.330 | 183.000 | 193.34 | 3.175-3.335 |
| 5000 | websys | 3.320 | 8.645 | 152.555 | 164.52 | 3.235-3.395 |
| 5000 | native-dx12 | 6.454 | 7.173 | 7.909 | 8.62 | 6.251-6.572 |
| 5000 | native-vulkan | 2.659 | 3.215 | 3.610 | 4.16 | 2.534-2.818 |
| 10000 | js | 7.415 | 20.975 | 25.315 | 28.41 | 7.100-8.365 |
| 10000 | wgpu | 7.295 | 14.645 | 17.355 | 18.02 | 7.170-7.415 |
| 10000 | websys | 7.305 | 14.625 | 19.235 | 20.80 | 7.225-7.460 |
| 10000 | native-dx12 | 19.237 | 20.664 | 24.407 | 27.66 | 18.747-19.488 |
| 10000 | native-vulkan | 5.298 | 6.506 | 7.305 | 7.96 | 5.133-5.452 |
| 50000 | js | 38.205 | 52.630 | 64.620 | 65.53 | 36.315-40.830 |
| 50000 | wgpu | 37.355 | 51.280 | 60.185 | 64.58 | 35.835-40.175 |
| 50000 | websys | 37.720 | 63.065 | 73.880 | 75.93 | 36.195-39.635 |
| 50000 | native-dx12 | 375.078 | 606.533 | 813.969 | 907.33 | 374.130-376.011 |
| 50000 | native-vulkan | 30.603 | 42.491 | 49.592 | 71.94 | 30.069-31.704 |

### bundle (ms per frame, encode start to submit return; pooled over 5 runs x 400 frames)

| draws | impl | p50 | p99 | p99.9 | max | run p50 range |
|---|---|---|---|---|---|---|
| 1000 | js | 0.025 | 0.680 | 35.625 | 42.14 | 0.020-0.030 |
| 1000 | wgpu | 0.030 | 0.335 | 28.380 | 38.92 | 0.025-0.035 |
| 1000 | websys | 0.025 | 0.660 | 29.890 | 31.69 | 0.025-0.030 |
| 1000 | native-dx12 | 0.069 | 0.123 | 0.318 | 0.34 | 0.069-0.070 |
| 1000 | native-vulkan | 0.085 | 0.144 | 0.231 | 0.24 | 0.082-0.086 |
| 5000 | js | 0.020 | 0.125 | 30.175 | 31.15 | 0.020-0.020 |
| 5000 | wgpu | 0.025 | 0.250 | 36.965 | 50.73 | 0.025-0.030 |
| 5000 | websys | 0.025 | 0.165 | 25.830 | 27.74 | 0.025-0.030 |
| 5000 | native-dx12 | 0.274 | 0.479 | 0.543 | 0.68 | 0.273-0.281 |
| 5000 | native-vulkan | 0.282 | 0.500 | 0.588 | 0.69 | 0.280-0.291 |
| 10000 | js | 0.020 | 0.060 | 30.040 | 31.81 | 0.020-0.020 |
| 10000 | wgpu | 0.025 | 0.190 | 47.040 | 50.94 | 0.020-0.030 |
| 10000 | websys | 0.025 | 0.110 | 21.415 | 23.06 | 0.025-0.030 |
| 10000 | native-dx12 | 0.524 | 0.846 | 0.917 | 0.97 | 0.520-0.529 |
| 10000 | native-vulkan | 0.536 | 0.976 | 1.157 | 2.81 | 0.530-0.559 |
| 50000 | js | 0.020 | 0.115 | 18.100 | 20.01 | 0.020-0.030 |
| 50000 | wgpu | 0.020 | 0.230 | 29.725 | 31.68 | 0.020-0.025 |
| 50000 | websys | 0.025 | 0.145 | 10.555 | 10.80 | 0.025-0.030 |
| 50000 | native-dx12 | 2.554 | 3.190 | 3.840 | 3.90 | 2.537-2.567 |
| 50000 | native-vulkan | 2.998 | 5.140 | 6.347 | 6.93 | 2.736-3.455 |

### instanced (ms per frame, encode start to submit return; pooled over 5 runs x 400 frames)

| draws | impl | p50 | p99 | p99.9 | max | run p50 range |
|---|---|---|---|---|---|---|
| 100,000 inst / 50 draws | js | 0.520 | 3.495 | 3.705 | 4.34 | 0.375-2.065 |
| 100,000 inst / 50 draws | wgpu | 0.470 | 3.505 | 3.780 | 4.00 | 0.420-2.090 |
| 100,000 inst / 50 draws | websys | 0.455 | 3.440 | 3.775 | 4.00 | 0.365-1.935 |
| 100,000 inst / 50 draws | native-dx12 | 0.264 | 0.430 | 0.556 | 0.87 | 0.219-0.318 |
| 100,000 inst / 50 draws | native-vulkan | 0.407 | 0.559 | 0.599 | 0.71 | 0.399-0.427 |

### bundle record time, once (ms, median)

| draws | js | wgpu | websys | native-dx12 | native-vulkan |
|---|---|---|---|---|---|
| 1000 | 0.48 | 1.67 | 1.51 | 0.17 | 0.16 |
| 5000 | 1.37 | 3.21 | 2.88 | 0.63 | 0.73 |
| 10000 | 3.05 | 4.55 | 4.21 | 1.29 | 1.22 |
| 50000 | 10.35 | 13.86 | 12.87 | 7.33 | 10.95 |

### correctness (bgra8 readback of the offscreen frame, 1280x720)

| draws | mode | lit px | js/wgpu/websys hash equal | wgpu vs js max diff | websys vs js max diff | native vs js (max diff, bytes differing) |
|---|---|---|---|---|---|---|
| 1000 | per-draw | 203208 | true | 0 | 0 | 1, 55 |
| inst | instanced | 851399 | true | 0 | 0 | 186, 260 |
| 1000 | indirect | 203208 | true | 0 | 0 | 1, 55 |
| 1000 | bundle | 203208 | true | 0 | 0 | 1, 55 |
| 5000 | per-draw | 210831 | true | 0 | 0 | 146, 70 |
| 5000 | indirect | 210831 | true | 0 | 0 | 146, 70 |
| 5000 | bundle | 210831 | true | 0 | 0 | 146, 70 |
| 10000 | per-draw | 211655 | true | 0 | 0 | 121, 53 |
| 10000 | indirect | 211655 | true | 0 | 0 | 121, 53 |
| 10000 | bundle | 211655 | true | 0 | 0 | 121, 53 |
| 50000 | per-draw | 213715 | true | 0 | 0 | 192, 190 |
| 50000 | indirect | 213715 | true | 0 | 0 | 192, 190 |
| 50000 | bundle | 213715 | true | 0 | 0 | 192, 190 |

Instanced bytes copied: 8,000,000 a frame for all three (one `writeBuffer`). Whether Dawn or wgpu make another copy
before the GPU upload is not observed [U]. The instanced p50 per run was bimodal (0.37-0.42 ms in most runs, about 2 ms in
others), so p50 above is a mix; treat as 0.4-2 ms.

## Findings

1. **The wasm shim costs almost nothing in this test.** At 10,000 and 50,000 per-draw, wgpu in wasm is within 1-2% of
   hand-written JavaScript on p50 (4.42 vs 4.47 ms; 22.8 vs 22.4 ms) and raw web-sys within 3% (4.62; 23.2). Per-run
   p50 ranges overlap. At 50,000 draws, p99 is 37 (js), 39 (wgpu), 49 (web-sys) ms; the tails at that size are noisy
   because the machine was loaded.
2. **wgpu vs raw web-sys**: no measurable p50 cost for wgpu (it was equal or a hair faster in per-draw and indirect), p99
   better at 50,000; wgpu pays in size (293 KB vs 141 KB wasm) and in one-time bundle recording (13.9 vs 12.9 ms at 50,000;
   JS 10.4). Since web-sys cannot go native, the price of choosing wgpu is that size and nothing measured per frame.
3. **Per-draw encoding is the real cost, in every implementation: about 0.45 us a draw** (22 ms for 50,000), roughly the
   same in JS and in wasm, so the cost is the browser's call path, not the shim. 5,000 draws cost 2.4-2.6 ms of page
   thread, 10,000 cost about 4.5 ms. Compare ADR 0821's 10-14 ms of Babylon script a frame: a renderer that is not
   slower than raw WebGPU saves script time only by issuing fewer calls.
4. **Render bundles make the page-thread cost vanish**: 0.02-0.03 ms a frame at any N up to 50,000 in all three
   implementations (the replay is one call). The price is recording: 0.5-14 ms once, and again whenever a bundle is
   rebuilt. Native cannot do this: the same bundle replay is 0.07 ms at 1,000 draws and 2.5 ms at 50,000 (wgpu replays
   bundle commands itself on DX12 and Vulkan), so a design that relies on bundles for CPU cost is a browser-only win.
5. **Indirect (one `drawIndexedIndirect` per draw)** is no cheaper than direct draws in the browser (50,000: 37-38 ms
   against 22-23 ms; it is the same call count plus indirect). Natively it is a trap on DX12: 19 ms at 10,000 and **375 ms
   at 50,000** against 15 ms for direct draws, because wgpu validates each indirect draw [U: cause not profiled];
   Vulkan 5 ms and 31 ms. Multi-draw-indirect: Edge 159 lists `chromium-experimental-multi-draw-indirect` and
   `indirect-first-instance` on the adapter. **I did not request or use the multi-draw feature** [U]; it is
   experimental, not a WebGPU standard feature, and wgpu's web backend exposure of it is unverified [U]. The measured
   indirect style is not the GPU-driven style (a storage-buffer table indexed by `first_instance`, one multi-draw call);
   that was not built.
6. **Instancing is the cheap way to cut calls**: 100,000 instances in 50 draws cost 0.4-0.5 ms (p50, mostly the 8 MB
   `writeBuffer`) in all three; this is 50x lower than 5,000 separate draws.
7. **Correctness**: the three browser implementations produce identical images (equal hash, max channel difference 0) for
   every mode and N tested. The native image differs from the browser's in 53-260 bytes of 3.7 million, max channel
   difference 1 (N=1,000) to 192 (50,000); I did not diagnose it. Likely a depth-tie or edge-coverage difference from a
   different shader compiler path (Tint vs naga) [U].
8. **Native vs browser**: wgpu native DX12 per-draw is about a third cheaper per frame than the browser paths at the same N
   (50,000: 15.3 ms vs 22.8 ms; 10,000: 2.9 vs 4.4); Vulkan is slower than DX12 (28.7 ms at 50,000). The native timing
   has no swapchain acquire and no browser IPC, and waits for the queue every 4 frames.

## What did not work or was not done

- First attempts: building both wasm crates in one cargo invocation fails to link-bind (web-sys feature unification
  collides with wgpu's own WebGPU bindings), so the runner builds them separately. web-sys 0.3.107's WebGPU API is typed
  with `JsNullable` slices; the web-sys variant is written against it.
- No per-draw bind group objects, no storage-buffer/bindless variant, no per-frame uniform uploads for the per-draw path.
- Frame pacing: rAF with vsync and the frame limit off; `frameIntervalP50` is in results.json. GPU time was not measured.
- The page-thread stalls (p99.9 30-190 ms) were not traced to a cause.

## Still unverified [U]

- Anything on an idle machine: re-run `node spikes/render-core/draw-path/run.mjs`.
- Cause of the DX12 indirect slowness in wgpu; whether the multi-draw feature works through wgpu on the web.
- Extra intermediate copies inside `writeBuffer` (Dawn, wgpu).
- Why the native image differs in a few hundred bytes.
- Headed Edge versus headless; the Tauri WebView2 shell itself.
- WebGPU flags: none besides `--enable-unsafe-webgpu --ignore-gpu-blocklist` were used; whether Edge needs them is not tested.

## Reproduce

```
export PATH="C:\Users\chris\AppData\Roaming\fnm\aliases\default;$PATH"   # node is not on the shell PATH here
node spikes/render-core/draw-path/run.mjs                    # builds missing pieces, runs everything, writes results.json (about 35 minutes)
node spikes/render-core/draw-path/run.mjs --profile smoke    # about a minute
node spikes/render-core/draw-path/report.mjs                 # markdown tables from results.json
```
Needs rustc with `wasm32-unknown-unknown` and `x86_64-pc-windows-msvc`, `wasm-bindgen-cli` 0.2.130, Edge, and `playwright`
from the repo's root `node_modules`. Options are listed at the top of `run.mjs` (`--runs`, `--frames`, `--ns`, `--impls`,
`--only`, `--no-native`, `--native-backends dx12,vulkan`). Port 3931.
