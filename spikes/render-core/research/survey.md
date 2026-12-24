# Render core survey: Rust + wgpu in wasm (and later native)

Written 2026-12-23. [V] = read in a primary source (URL given). [U] = unverified (memory, a secondary source, or a search snippet). Pages were read through a summarising fetch tool, so a [V] on source code means "the tool reported this from the file", not that I read every line. Re-check items that decide something.

## 1. wgpu today

- Current release **31.0.1, 2026-12-05** (31.0.0 on 12-04). [V] https://github.com/gfx-rs/wgpu/releases
- Cadence: majors 29.0.0 (2026-03-19), 30.0.0 (2026-07-01), 31.0.0 (2026-12-04): one major every 3 to 5 months, patch releases between. Each major breaks the API. [V] same page.
- Breaking changes by major: 29 `get_current_texture` returns an enum, bind group layouts optional, MSRV 1.87; 30 optional vertex slots, new `naga-types` crate; 31 `parking_lot` feature removed, `DeviceDescriptor.default_queue`, `Queue::submit` returns `Option<SubmissionIndex>` (always `None` on web), `TextureDescriptor.texture_binding_view_dimension`. [V] https://raw.githubusercontent.com/gfx-rs/wgpu/trunk/CHANGELOG.md. Budget a port per major, or pin.
- Web 31.0.0 items: `Device::import_external_texture`, subgroups reported, `PollType::Wait` returns `CantWait` on web, adapter limits cached, **`wasm64-unknown-unknown` supported by the web backend**. [V] CHANGELOG + releases page.
- How the web backend calls the browser: `webgpu_sys` bindings (wasm-bindgen/js-sys) in `wgpu/src/backend/webgpu.rs`; each call crosses the JS boundary, no batching layer was seen. 30.0.1 bumped the vendored bindings and wasm-bindgen to 0.2.127. [V] https://raw.githubusercontent.com/gfx-rs/wgpu/trunk/wgpu/src/backend/webgpu.rs ; releases page. "No batching" is my reading: [U].
- Web differences, from the same file: `PolygonMode::Line/Point`, `ClampToBorder`, float64 vertex formats, planar texture aspects panic or `unimplemented!`; ray tracing absent. [V]

## 2. wgpu on the web: capabilities

Source for every row: `webgpu.rs` above unless noted. [V]

| Capability | Answer |
|---|---|
| `createRenderPipelineAsync` / `createComputePipelineAsync` | **No.** Only synchronous `create_render_pipeline` / `create_compute_pipeline` found; no async variant anywhere in the file. Chrome compiles on a worker thread but a sync create is still allowed to block. This is the biggest gap for a shader-heavy renderer (Figma and Unreal-style PSO warm-up need async). |
| Adopt a JS-made `GPUDevice` | **No** constructor found. wgpu requests its own adapter and device. |
| Adopt a JS `GPUTexture` | **Yes**, `wrap_external_texture` wraps a foreign `GpuTexture` (destroy is a no-op). |
| Adopt a JS canvas | **Yes**: `create_surface` takes an `HTMLCanvasElement` or `OffscreenCanvas` (handle cast; panics on other handle types). |
| Render bundles | **Yes**: set pipeline/bind group/buffers, draw, draw_indirect, execute_bundles. No multi-draw in bundles. |
| Indirect draw | **Yes** (`draw_indirect`, `draw_indexed_indirect`). `INDIRECT_FIRST_INSTANCE` is a web+native feature. [V] https://raw.githubusercontent.com/gfx-rs/wgpu/trunk/wgpu-types/src/features.rs |
| Multi-draw-indirect | **Emulated as a loop of single indirect draws** (16/20-byte stride). The `_count` variants panic without `MULTI_DRAW_INDIRECT_COUNT`, which is native only (Vulkan, DX12). The browser feature is separate; see section 3. |
| Timestamp queries | **Partly.** Pass-level `timestamp_writes` only. `write_timestamp` inside encoders or passes panics. `get_timestamp_period` returns 1.0. Chrome quantises timestamps (Chrome 120 notes). |
| Storage buffers / compute | **Yes.** |
| External textures | **Yes**: `import_external_texture` (video element or `VideoFrame`; panics on failure). |
| `copyExternalImageToTexture` | **Yes**: `copy_external_image_to_texture`; all source kinds (ImageBitmap, image, video, canvas, ImageData, OffscreenCanvas, VideoFrame). |
| Pipeline cache | **No.** Placeholder; `get_data` is `todo!()`. Native PIPELINE_CACHE is Vulkan only anyway. |
| Binding arrays (bindless) | **No.** Buffer/sampler/texture-view arrays panic in `create_bind_group`; the features are native only. |
| Immediates (push constants) | Listed as web+native. [V] features.rs. Chrome shipped immediates in 149-150. [V] section 3 URL |
| naga compiled out | **Yes in principle.** WGSL goes to the browser as a string; naga is only used for SPIR-V/GLSL/IR input, behind `cfg(naga)`. Whether a wasm build with no naga in the binary links cleanly (feature flags `wgsl`, `naga`) needs a build test. [U] |

## 3. WebGPU in the hosts

Source: Chrome's per-release posts, index at https://developer.chrome.com/blog/new-in-webgpu-157-160 (dated 2026-12-15 on the page) [V], and https://github.com/gpuweb/gpuweb/wiki/Implementation-Status (edited 2026-10-02) [V].

- **Multi-draw-indirect:** "experimental" in Chrome 131, non-standard `chromium-experimental-multi-draw-indirect`, behind a developer flag; a Nov 2025 post asked for a ship timeline and got none. [V] https://developer.chrome.com/blog/new-in-webgpu-131 ; [U] for gating today. **Do not plan on it in a shipped WebView.**
- **Indirect first instance:** standard feature; listed web+native by wgpu. [V] features.rs. Not named in Chrome's posts; confirm on the target.
- **Timestamp queries:** in passes since Chrome 121, quantised. [V]
- **64-bit atomics:** only `atomic-vec2u-min-max` (64-bit min/max on `atomic<vec2u>` buffers), Chrome 157-160. [V] No 64-bit atomics on textures: wgpu lists `TEXTURE_INT64_ATOMIC` native only. This blocks Bevy-style meshlet software raster on web.
- **Subgroups:** shipped in stages since Chrome 125; size control in 151-152 (2026-08-12). [V]
- **Bindless / texture arrays:** none in Chrome's posts. Use texture 2D arrays (limit raised in Chrome 126) and atlases. [V] / [U] for the exact limit.
- **Texture compression:** BC and ASTC incl. 3D (139), unaligned compression (155-156). [V]
- **Immediates:** 149-150. Transient attachments: 146. Texture swizzle: 143. [V]
- **Compatibility mode:** `featureLevel: "compatibility"`; GLES 3.1 backend in Chrome 146 (2026-02-25). Compat mode lacks compute-heavy features; not a path for this renderer. [V] for version, [U] for the restriction list.
- **Android Chrome:** WebGPU on by default since Chrome 121 on Android 12+ with Qualcomm and ARM GPUs; Imagination on Android 16+ since 139; Samsung Xclipse "TBD". [V] https://developer.chrome.com/blog/new-in-webgpu-121 ; wiki above. Chrome 127 added experimental OpenGL ES.
- **Android WebView:** Chrome 157-160 adds "Android WebView apps can disable WebGPU" (`setWebGraphicsEnabled()`, also turns off WebGL; `requestAdapter()` returns null). That implies WebGPU is on in WebView, but I found **no stated WebView version or GPU allow-list**. [V] for the opt-out, [U] for everything else.
- **WebView2 (Windows):** Chromium-based, so the Chrome row applies at the WebView2 runtime version. Runtime-to-Chrome mapping and flag state [U].
- **Others (not targets):** Firefox Windows 141, macOS Apple Silicon 145, all macOS 147, Android behind a flag, Linux Nightly. Safari: on by default in macOS/iOS 26. [V] wiki.

## 4. Bevy as reference

Bevy 0.20 (2026-10-08); previous 0.19 (2026-06-19), 0.18 (2026-01-13), 0.17 (2025-09-30). [V] https://bevy.org/news/ . About one release per 4 to 5 months, breaking.

- **Architecture** [V] 0.19 notes https://bevy.org/news/bevy-0-19/ (partial) ; the rest [U] from memory: a separate render world; Extract copies main-world data each frame; Prepare builds GPU buffers; Queue/phase sorting builds `RenderPhase`s of items; render graph nodes execute. 0.19 turned render passes into ordinary ECS systems in `Core3d` / `Core2d` schedules [V]. Retained render world and GPU preprocessing (compute culling, batch-set unpacking, light clustering moved to GPU in 0.19) [V]; indirect draw buffers and `multi_draw_indirect_count` use [U] (a mirror of `gpu_preprocess.rs` mentions it; I did not read Bevy's web fallback). 0.19: `many_cubes` 49.47 ms to 18.77 ms per frame with culling. [V]
- **Features** [V] 0.19: contact shadows, SSR, rect area lights, parallax cubemaps. [U] from memory for the rest: clustered forward, deferred, CSM shadows (no virtual shadow maps), TAA, SSAO/GTAO, volumetric fog, atmosphere, bloom, DoF, motion blur.
- **Meshlets (virtual geometry):** need `TEXTURE_INT64_ATOMIC`, `TEXTURE_ATOMIC`, `SHADER_INT64`, `SUBGROUP`, `DEPTH_CLIP_CONTROL`, `IMMEDIATES`; "works only on Vulkan and Metal". **Not WebGPU.** [V] https://raw.githubusercontent.com/bevyengine/bevy/main/crates/bevy_pbr/src/meshlet/mod.rs. Mesh shaders: "not supported on web platforms". [V] 0.20 notes. Solari (path tracer): native only [U].
- **Web state:** WebGL2 is the default web backend; WebGPU is opt-in by feature. [V] https://bevy.org/news/bevy-webgpu/ (snippet; old). Volumetric fog example runs on WebGPU only. [V snippet] I found no current statement of which GPU-driven paths fall back on web. [U]
- **Licence:** MIT or Apache-2.0 at your option; some crates carry extra notices listed in each crate's README. [V] https://raw.githubusercontent.com/bevyengine/bevy/main/README.md . Copying is allowed with notices; check each shader's header (some are ported from papers or other projects). [U]
- **Web size/perf:** no current figures found. 2023 reports: ~22 MB example wasm unoptimised, 7 to 12 MB after size optimisation. [U] (forum thread, old). Bevy CLI applies `wasm-opt -Os` by default. [V snippet]

## 5. Alternatives (one paragraph each)

- **Raw `web-sys` WebGPU, no wgpu.** Gains: async pipelines, adopting a JS device, no naga, multi-draw if the flag ships, smaller binary, no per-major port. Costs: `web-sys` WebGPU types sit behind `--cfg=web_sys_unstable_apis` [U], you write the API layer and validation yourself, and the native path (section 8) is gone unless you write a second backend. This is the main fallback if the async-pipeline gap cannot be patched.
- **Other Rust render libraries.** rend3 is in "maintenance mode", last crate 0.3.0, ~4 years old; a fork rend3-hp exists. [U] (search snippets). kajiya (Embark) is archived and not maintained, and is Vulkan-only. [U] Nothing current found that is web-capable and GPU-driven. Bevy's renderer is the realistic reference, and `bevy_render` is not meant to be used standalone [U].
- **Filament WebGPU backend.** I could not confirm its status; searches returned nothing. [U] Needs a spike read of github.com/google/filament release notes. A related data point: Figma ships C++ over Dawn (`emdawnwebgpu`) in wasm and natively with one code base. [V] https://www.figma.com/blog/figma-rendering-powered-by-webgpu/ . Dawn is the other real "one codebase, web and native" WebGPU stack; wgpu's rival, in C++.

## 6. Costs of a wasm render core

- **Per-call overhead.** I found no published wgpu-web vs plain-JS CPU comparison. Data points: JS/wasm crossing "roughly 10 to 100 ns" per call (unverified guide) [U]; WebGPU dispatch API cost 24 to 71 µs per dispatch across vendors/backends (arXiv 2604.02344, inference workloads, not wasm-bindgen) [V] https://arxiv.org/html/2604.02344 . wasm-bindgen glue per call that marshals arrays costs tens of µs in one report [U]. Design implication: few calls per frame (render bundles, indirect, big buffers), and measure.
- **Binary size.** No current wgpu or Bevy web figure found. Rust and Wasm book example: 240,605 B to 37,424 B with LTO, `opt-level=z`, `wasm-opt -Oz`; 15 to 20 % from `wasm-opt` alone. [V] https://rustwasm.github.io/book/game-of-life/code-size.html (a small example). Spike must measure our own build.
- **Memory.** wasm32 caps at 4 GB. Memory64: shipped in Chrome (intent M133; caniuse lists Chrome Android 155) and Firefox; not Safari. Web 64-bit memory capped at 16 GB. [V snippet] https://caniuse.com/wf-wasm-memory64 ; wgpu 31 supports `wasm64-unknown-unknown`. [V] Tooling for wasm64 on stable Rust is [U]. `memory.grow` detaches `ArrayBuffer` views: any JS view of wasm memory must be re-made after growth (standard behaviour, [U] here).
- **Threads.** Need `+atomics,+bulk-memory` and `-Z build-std` on nightly for `wasm32-unknown-unknown`; I saw no stabilisation as of late 2025 sources, status Dec 2026 [U]. Shared memory needs cross-origin isolation (COOP `same-origin` + COEP `require-corp`) [V] https://web.dev/articles/coop-coep . Chrome Android has SAB for isolated pages since 88. [V] https://developer.chrome.com/blog/enabling-shared-array-buffer . Tauri/WebView2 header control and Android WebView SAB support: **not found** [U].
- **Debugging.** Chrome DevTools has a C/C++ DWARF extension (breakpoints, stepping, stack traces; expression evaluation was future work in 2019). [V] https://developer.chrome.com/blog/wasm-debugging-2019 . Rust can emit DWARF; whether wasm-bindgen preserves it today is [U]. Split debug info and path mapping are supported. [V] https://developer.chrome.com/docs/devtools/wasm . WebGPU captures: use Chrome's tools / Spector-like [U].
- **Build times.** No numbers found. A wgpu issue on slow wasm iteration exists (gfx-rs/wgpu discussion 3654) [U].

## 7. Prior art

- **Figma** (2025-09-18): C++ renderer in wasm moved from WebGL to WebGPU; native build on Dawn for server and tests; shaders in GLSL converted to WGSL by naga; uniform updates batched into one upload; **gains on some devices, neutral on others, no regressions, no numbers**; WebGPU can fail mid-session so they built a live fallback to WebGL and a device blocklist; next: compute blur, MSAA, RenderBundles for CPU overhead. [V] https://www.figma.com/blog/figma-rendering-powered-by-webgpu/ . Lessons: expect device loss; the Y-up/coordinate and async readback differences; renderer CPU cost was a goal.
- **Unity web (WebGPU) and Unreal web.** Unity 6 and Unreal both have WebGPU web paths; a forum report shows Unreal 5.9 wasm WebGPU SM5 fog bug. [U] Not read from primary sources; worth a read for shader-compile and size numbers.
- **Babylon.js / PlayCanvas / three.js** are JS, not prior art for the move itself. No published JS-to-Rust-wasm renderer migration with numbers was found. [U]

## 8. The native path

### 8a. wgpu native and one renderer across both
- Native backends: Vulkan, DX12, Metal, GL. For GPU-driven features, native-only or wider per the `Features` doc [V] features.rs: `MULTI_DRAW_INDIRECT_COUNT` (Vulkan, DX12); `TEXTURE_BINDING_ARRAY` (Vulkan, DX12, Metal); `BUFFER_BINDING_ARRAY` (Vulkan only); `PARTIALLY_BOUND_BINDING_ARRAY` (Vulkan, DX12); `MESH_SHADER` experimental (Vulkan, DX12, Metal; naga codegen Vulkan only); `EXPERIMENTAL_RAY_QUERY` (Vulkan only); `PIPELINE_CACHE` (Vulkan only); `SHADER_INT64` and `TEXTURE_INT64_ATOMIC` (Vulkan, DX12, Metal); `TIMESTAMP_QUERY_INSIDE_PASSES` (not tile GPUs); `SUBGROUP`, `IMMEDIATES`, `INDIRECT_FIRST_INSTANCE` on web and native.
- Android Vulkan state, driver quality, and which of those features Mali/Adreno expose: [U]. Needs a device spike.
- How projects keep one renderer: bevy gates paths on `required_wgpu_features()` and exits or falls back when absent (meshlets) [V]; Figma keeps one C++ code base over WebGPU headers on web (emdawnwebgpu) and native (Dawn) [V]. The pattern for us: a capability set (a Rust struct) decided at start-up, each GPU-driven feature with a core-WebGPU path (compute culling + `draw_indirect` per bucket, texture arrays) and an optional native path.

### 8b. naga vs Tint
- On web wgpu passes WGSL to the browser (Tint). On native wgpu parses it with naga. So shared WGSL runs through two compilers. [V] webgpu.rs.
- No official diff exists. Known mismatches reported in Mozilla/wgpu trackers: naga rejecting dynamic indexing of const arrays, missing const-expression builtins, reserved word `ptr`, missing `pointer_composite_access`, case selectors (wgpu issue 7225), uniformity analysis differences; Tint also deviates from spec in places. [U] (search snippets of bug trackers, many 2023 to 2025).
- Chrome extensions (`subgroup_id`, `linear_indexing`, `buffer_view`, `fragment_depth`, 64-bit atomics) may lack naga support. [U]
- Policy: test every shader in both, in CI (naga CLI validate plus Chrome), and avoid new WGSL extensions in shared code.

### 8c. TypeScript without a webview
- **V8 via rusty_v8 / deno_core.** Prebuilt static libs per version on GitHub; Android is "experimental", cross-compile from source (`V8_FROM_SOURCE=1`). Latest crate seen v8 150.4.0 / 152.0.0. [V snippet] https://docs.rs/crate/v8 . Licence BSD-3-clause [U]. JIT on Android: apps may map executable memory (Chrome does), but whether a Tauri-less host build gets it and whether it is stable is [U]. A V8 build is ~tens of MB [U]. Reported speed of V8 without JIT: 5 to 17x slower (third-party write-up) [U].
- **QuickJS / QuickJS-NG:** interpreter, MIT, small; slower than V8, limited debugging (PuerTS docs) [V snippet]. Hermes: bytecode, no JIT, MIT, Android-proven in React Native [U]. JavaScriptCore: LGPL/BSD via WebKit; heavy to embed on Android [U]. Expo's Ibex is a JIT-less Rust-hosted TS VM that benchmarks itself against Hermes, QuickJS-NG and V8 (own claims). [U]
- **Ships this way:** Deno's `deno desktop` has a **raw backend**: a native window with no web engine, WebGPU via `Deno.UnsafeWindowSurface`, `configure/getCurrentTexture/present` like a browser; needs Deno 2.9.0 or later; behind an unstable flag; Windows, macOS, Linux (no Android listed). [V] https://docs.deno.com/runtime/desktop/webgpu/ . This is the closest proof that TS plus native WebGPU (Deno's WebGPU is wgpu-based [U]) works. PuerTS (Tencent) embeds V8/QuickJS in Unity and Unreal [U].
- **Hybrid (webview for scripts and UI, native wgpu surface draws).** wry (Tauri's webview crate) ships a `wgpu` example: a winit window with a wgpu surface plus a webview added with `build_as_child` and bounds; child webviews on Windows, macOS, Linux X11. [V] https://docs.rs/crate/wry/latest/source/examples/wgpu.rs . On Windows WebView2 creates a child HWND via `CreateCoreWebView2Controller`, so it sits above the parent's rendering (an opaque or transparent-over-native layout needs the webview background transparent and the surface below). [V snippet] https://github.com/MicrosoftEdge/WebView2Feedback/discussions/4019 . I found no complete Tauri app with this layout and no Android recipe. [U] Android would need a `SurfaceView` behind a transparent `WebView`. [U]

### 8d. Browser-only pieces with no native equivalent
- Canvas 2D text and glyph drawing; `OffscreenCanvas`. Replace with a Rust text stack (glyph atlas, shaping). [U]
- Image decode (`createImageBitmap`, `HTMLImageElement`) and video (`VideoFrame`, `importExternalTexture`, WebCodecs): replace with Rust decoders (png/jpeg/webp/KTX2, platform video via MediaCodec/Media Foundation). [U]
- Fonts: system font access and web fonts; native needs `fontdb`/platform loaders. [U]
- Async GPU map and readback semantics, `requestAnimationFrame` pacing (Deno has none; a timer loop). [V] Deno page.
- wgpu already hides the surface difference (canvas vs HWND/Android surface). [V] webgpu.rs `create_surface` handles canvas or offscreen canvas.

## What this means for the design

- Treat **pipeline compile hitches** as the first risk: wgpu web lacks async pipeline creation. Pre-warm every pipeline at load, cache pipeline keys, and have the spike test either a wgpu patch (contribute `create_*_pipeline_async`) or a thin JS shim for those two calls.
- Do not rely on multi-draw-indirect in the web build: it is a flagged Chrome experiment and wgpu loops it. Design draw submission as one `draw_indirect` per material/mesh bucket from compute culling; keep MDI-count as a native-only fast path.
- No bindless on web: use texture 2D arrays, atlases and per-bucket bind groups; keep a native binding-array path optional.
- No 64-bit texture atomics on web: meshlet/software-raster virtual geometry (Bevy's) is not portable; the Unreal-style virtual geometry gap needs a compute-raster design that uses buffer 64-bit min/max atomics (Chrome 157-160) or a hardware-raster cluster path.
- The core's interface must be **handle-based and capability-driven**: a `Capabilities` struct; no `web_sys` or JS types in the public API; no `Promise`-returning calls (use poll or callback); no assumptions that pipeline creation, readback or buffer map are synchronous.
- Keep the wasm boundary narrow: one `render(frame_blob)` call per frame from TypeScript with plain-data draw lists in a shared buffer; avoid per-object calls (ties to ADR 0545 stage 2).
- Shaders: WGSL only, no extensions beyond core WebGPU, validated by naga and Tint in CI; write them to run on both.
- Keep the surface, text, image/video decode and font loading behind ports (traits), with a browser adapter now and a native one later (section 8d).
- Decide build target early: wasm32 first (4 GB), wasm64 as an option; wgpu 31 supports wasm64 but the toolchain is unverified.
- Threads: assume none in the first cut (nightly-only, needs cross-origin isolation); use one wasm instance on the main thread or a worker.
- Pin wgpu per release; plan one port per major (3 per year observed).
- Keep Dawn (C++) and raw `web-sys` as costed fallbacks if the wgpu web backend blocks the spike.

## Unverified, worth a spike

1. Pipeline creation stalls: measure first-frame and shader-variant hitch with sync `create_render_pipeline` in Chrome and WebView2; test a patched async path.
2. WebGPU in **Android WebView** (Chrome version, GPUs, Tauri mobile): run `requestAdapter()` and the limits on target phones; confirm the Samsung Xclipse and Imagination status.
3. Whether **`chromium-experimental-multi-draw-indirect`** is on in WebView2 without flags (expected no).
4. Wasm size and JS-glue cost of a real wgpu web build (with naga compiled out), and per-frame CPU of wasm-bindgen vs plain JS on the forest gate scene.
5. SharedArrayBuffer under Tauri (custom protocol headers) and Android WebView; stable wasm threads status in Dec 2026.
6. wasm64 on stable Rust, and memory behaviour above 4 GB.
7. Bevy's web fallback for GPU preprocessing, and which Bevy shaders carry other-licence headers.
8. Filament's WebGPU backend status.
9. naga vs Tint conflicts on our own WGSL, including any Chrome-only extension we use.
10. Native: Android Vulkan feature set on target GPUs; Windows hybrid layout (wgpu surface beneath a transparent WebView2) and Android `SurfaceView` plus `WebView`; V8 JIT on Android and QuickJS/Hermes speed on our scripts.
11. DWARF debugging with the wasm-bindgen output, and build times.
