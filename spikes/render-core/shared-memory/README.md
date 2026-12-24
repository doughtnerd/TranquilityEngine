# Spike: render-scene columns in wasm memory (ADR 0545 stages 2, 3, path b)

> **Second run, 2026-12-23, alone on the machine:** `results.json`, `results.md` and `run-idle.log`. The text below describes the first run, made while other work used the machine and kept as `results-shared-machine.*`. Medians agree within a few percent, except 1M entities with every matrix changing, where in-place reading is now clearly ahead of copying (16.9 ms against 20.3 ms; the first run had them equal at 22 ms). The summary in [../README.md](../README.md) uses the second run.

Throwaway feasibility spike. Claim under test (ADR 0545, path b): "the render scene's typed arrays live in wasm memory: the TypeScript ECS writes changes there, and the core reads them without copying." Everything lives in this folder; nothing outside it was changed.

**Owner requirement added during the spike:** the render core must later also run natively (no webview) from the same Rust code. So the hand-over here is a plain C ABI: pointers and lengths into the core's memory, no wasm-bindgen objects. `rust/cull.rs` is the consumer; `rust/core` and `rust/shared` only wrap it in `extern "C"`. This is the style `native/audio` and the `*_ptr` exports of `native/visibility` already use.

## Questions

1. Column storage: (a) TS views over wasm memory, written in place, Rust reads in place; (b) plain TS arrays copied into wasm each frame (b = all five columns, bd = only the changed matrices); (c) all TypeScript. E = 10k, 100k, 1M; 1 %, 10 %, 100 % of matrices rewritten per frame; then a frustum test over all entities writing the visible matrices to an output buffer.
2. Memory growth: the failure, a pattern that survives it, its cost, the limits.
3. Call cost, JS to wasm and wasm to JS, with 0, 4, 8 numeric arguments.
4. Threads (reported, not built): `SharedArrayBuffer`, shared `WebAssembly.Memory`, a Worker consuming columns the page thread writes.
5. `GPUQueue.writeBuffer` from a view over wasm memory (and over a shared memory).

## Method

- Columns per entity: world matrix 16 f32, bounds 6 f32, mesh id, material id, flags (u32). 100 B per entity, plus 64 B of output matrix: 164 MB at 1M.
- Consumer: for each entity with `flags & 1`, world box = translation + local bounds, 6-plane positive-vertex test, visible matrices copied to the output. Scalar f32 in Rust (no simd128) and in TypeScript (`Math.fround` on every operation, so both decide identically). A checksum of the output after the last frame must match across all variants and the Worker runs: **it did, in all 45 (E, fraction, run) groups.**
- Stages timed per frame with `performance.now()`: write (TS writes the changed matrices, all 16 floats), hand-over (copy into wasm for b and bd; none for a and c, where the call itself is in consume), consume (frustum test + output). Frames run back to back, not paced.
- Each run is a fresh Edge page (Playwright, `channel: "msedge"`, headless, new context), served by `run.mjs` with COOP/COEP on port 3933. Timer step observed: 5 µs, so figures at 10k entities (tens of µs) are quantised.
- 5 runs per configuration, 60 warm-up frames, then 500 measured frames (300 at 1M). Tables show the median over runs of p50, p99 and p99.9, and the worst max of all runs. With 300 to 500 frames, p99.9 is within a sample or two of max.
- Q5 uses a second Edge launch with a hardware adapter (AMD RDNA 3, not a fallback adapter).
- Rust 1.99.1 stable, `wasm32-unknown-unknown`, release, LTO, no wasm-bindgen. `run.mjs` builds when `build/*.wasm` is older than `rust/`.
- **Other agents were compiling on this machine during the full run, so every number is provisional.**

## Reproduce

```
node spikes/render-core/shared-memory/run.mjs                    # full profile, about 15 minutes; writes results.json and results.md
node spikes/render-core/shared-memory/run.mjs --profile smoke    # about 40 s; writes results.smoke.json / .md
node spikes/render-core/shared-memory/run.mjs --only q1,q3       # a subset
```
Needs `rustup target add wasm32-unknown-unknown`, Edge, and the repo's `node_modules/playwright`. The tables below are `results.md`, made by `report.mjs` from `results.json`.

## Results (from results.json)

Profile **full**, 2026-12-23T16:02:41.454Z. AMD RYZEN AI MAX+ 395 w/ Radeon 8060S          , 32 threads, 64 GB, Windows 10.0.26300, Edge 159.0.4402.78. 5 fresh-page run(s) per configuration. Other work may have been running on the machine: provisional unless re-run alone.

### Q1. Column storage (ms per frame; p50, p99, p99.9 are medians over runs, max is the worst of all runs; timer step observed: 5.0 µs; frames/run: 500, E=1M: 300)

**E = 10k, 1 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 0.000 | 0.010 | 0.025 | 0.050 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.015 |
|  | consume | 0.030 | 0.050 | 0.060 | 0.080 |
|  | total | 0.030 | 0.050 | 0.065 | 0.080 |
| b: JS arrays, all columns copied in each frame | write | 0.000 | 0.010 | 0.045 | 0.300 |
|  | handover | 0.010 | 0.020 | 0.050 | 0.070 |
|  | consume | 0.030 | 0.045 | 0.065 | 0.105 |
|  | total | 0.040 | 0.070 | 0.085 | 0.355 |
| bd: JS arrays, only changed matrices copied | write | 0.000 | 0.010 | 0.020 | 0.255 |
|  | handover | 0.000 | 0.005 | 0.010 | 0.010 |
|  | consume | 0.025 | 0.040 | 0.055 | 0.120 |
|  | total | 0.030 | 0.045 | 0.080 | 0.375 |
| c: all TypeScript | write | 0.000 | 0.010 | 0.035 | 0.065 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 0.100 | 0.155 | 0.210 | 0.215 |
|  | total | 0.100 | 0.155 | 0.210 | 0.215 |

**E = 10k, 10 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 0.005 | 0.020 | 0.055 | 0.070 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 0.030 | 0.050 | 0.075 | 0.085 |
|  | total | 0.035 | 0.070 | 0.100 | 0.105 |
| b: JS arrays, all columns copied in each frame | write | 0.005 | 0.015 | 0.045 | 0.060 |
|  | handover | 0.010 | 0.020 | 0.050 | 0.060 |
|  | consume | 0.030 | 0.040 | 0.060 | 0.115 |
|  | total | 0.045 | 0.070 | 0.100 | 0.130 |
| bd: JS arrays, only changed matrices copied | write | 0.005 | 0.015 | 0.045 | 0.050 |
|  | handover | 0.020 | 0.025 | 0.030 | 0.070 |
|  | consume | 0.030 | 0.060 | 0.100 | 0.115 |
|  | total | 0.055 | 0.085 | 0.135 | 0.145 |
| c: all TypeScript | write | 0.005 | 0.015 | 0.070 | 0.080 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 0.100 | 0.175 | 0.215 | 0.235 |
|  | total | 0.105 | 0.180 | 0.225 | 0.280 |

**E = 10k, 100 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 0.055 | 0.105 | 0.115 | 0.140 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 0.030 | 0.065 | 0.100 | 0.105 |
|  | total | 0.085 | 0.145 | 0.170 | 0.195 |
| b: JS arrays, all columns copied in each frame | write | 0.055 | 0.110 | 0.130 | 0.165 |
|  | handover | 0.010 | 0.020 | 0.030 | 0.050 |
|  | consume | 0.030 | 0.060 | 0.110 | 0.145 |
|  | total | 0.095 | 0.160 | 0.235 | 0.250 |
| bd: JS arrays, only changed matrices copied | write | 0.055 | 0.110 | 0.135 | 0.175 |
|  | handover | 0.165 | 0.205 | 0.280 | 0.375 |
|  | consume | 0.030 | 0.065 | 0.085 | 0.195 |
|  | total | 0.250 | 0.335 | 0.415 | 0.590 |
| c: all TypeScript | write | 0.055 | 0.105 | 0.140 | 0.150 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 0.100 | 0.160 | 0.210 | 0.365 |
|  | total | 0.155 | 0.235 | 0.270 | 0.465 |

**E = 100k, 1 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 0.010 | 0.020 | 0.040 | 0.060 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 1.10 | 1.15 | 1.18 | 1.25 |
|  | total | 1.11 | 1.16 | 1.19 | 1.26 |
| b: JS arrays, all columns copied in each frame | write | 0.010 | 0.020 | 0.045 | 0.055 |
|  | handover | 0.205 | 0.235 | 0.250 | 0.280 |
|  | consume | 1.10 | 1.15 | 1.18 | 1.20 |
|  | total | 1.31 | 1.38 | 1.42 | 1.44 |
| bd: JS arrays, only changed matrices copied | write | 0.010 | 0.020 | 0.085 | 0.090 |
|  | handover | 0.020 | 0.030 | 0.040 | 0.390 |
|  | consume | 1.10 | 1.14 | 1.16 | 1.56 |
|  | total | 1.13 | 1.18 | 1.24 | 1.61 |
| c: all TypeScript | write | 0.010 | 0.020 | 0.075 | 0.105 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 2.07 | 2.40 | 2.46 | 2.67 |
|  | total | 2.08 | 2.41 | 2.48 | 2.69 |

**E = 100k, 10 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 0.060 | 0.100 | 0.135 | 0.205 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 1.09 | 1.13 | 1.14 | 1.42 |
|  | total | 1.14 | 1.21 | 1.24 | 1.48 |
| b: JS arrays, all columns copied in each frame | write | 0.060 | 0.110 | 0.145 | 0.180 |
|  | handover | 0.205 | 0.235 | 0.250 | 0.255 |
|  | consume | 1.10 | 1.15 | 1.17 | 1.21 |
|  | total | 1.36 | 1.45 | 1.48 | 1.53 |
| bd: JS arrays, only changed matrices copied | write | 0.060 | 0.115 | 0.160 | 0.165 |
|  | handover | 0.240 | 0.310 | 0.360 | 0.525 |
|  | consume | 1.11 | 1.17 | 1.25 | 1.64 |
|  | total | 1.41 | 1.52 | 1.71 | 1.97 |
| c: all TypeScript | write | 0.055 | 0.100 | 0.135 | 0.135 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 2.19 | 2.25 | 2.39 | 2.76 |
|  | total | 2.25 | 2.34 | 2.46 | 2.82 |

**E = 100k, 100 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 0.550 | 0.645 | 1.11 | 1.23 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 1.11 | 1.14 | 1.18 | 1.19 |
|  | total | 1.66 | 1.79 | 2.22 | 2.35 |
| b: JS arrays, all columns copied in each frame | write | 0.545 | 0.660 | 1.12 | 1.13 |
|  | handover | 0.210 | 0.240 | 0.265 | 0.280 |
|  | consume | 1.11 | 1.15 | 1.19 | 1.21 |
|  | total | 1.86 | 2.04 | 2.45 | 2.46 |
| bd: JS arrays, only changed matrices copied | write | 0.555 | 0.685 | 1.13 | 1.18 |
|  | handover | 1.63 | 1.73 | 2.04 | 2.86 |
|  | consume | 1.13 | 1.17 | 1.22 | 1.42 |
|  | total | 3.32 | 3.59 | 3.88 | 5.23 |
| c: all TypeScript | write | 0.545 | 0.630 | 1.12 | 1.15 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 2.20 | 2.28 | 2.46 | 3.07 |
|  | total | 2.75 | 2.95 | 3.39 | 3.87 |

**E = 1M, 1 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 0.125 | 0.180 | 0.200 | 0.445 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 11.25 | 11.77 | 12.40 | 15.13 |
|  | total | 11.38 | 11.88 | 12.54 | 15.32 |
| b: JS arrays, all columns copied in each frame | write | 0.130 | 0.450 | 0.465 | 0.490 |
|  | handover | 3.31 | 3.57 | 3.86 | 3.89 |
|  | consume | 11.28 | 11.39 | 11.95 | 12.03 |
|  | total | 14.74 | 15.26 | 15.53 | 16.06 |
| bd: JS arrays, only changed matrices copied | write | 0.120 | 0.170 | 0.180 | 0.195 |
|  | handover | 0.530 | 1.30 | 1.30 | 1.52 |
|  | consume | 11.25 | 11.41 | 11.67 | 12.40 |
|  | total | 11.89 | 12.77 | 12.87 | 13.32 |
| c: all TypeScript | write | 0.125 | 0.190 | 0.260 | 0.495 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 21.51 | 24.09 | 24.11 | 34.50 |
|  | total | 21.63 | 24.23 | 24.31 | 34.67 |

**E = 1M, 10 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 1.05 | 1.40 | 1.52 | 2.07 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 11.78 | 12.75 | 13.17 | 13.82 |
|  | total | 12.83 | 14.04 | 14.58 | 15.28 |
| b: JS arrays, all columns copied in each frame | write | 0.930 | 1.20 | 1.43 | 1.86 |
|  | handover | 3.00 | 3.45 | 3.62 | 5.69 |
|  | consume | 11.53 | 12.03 | 12.48 | 15.31 |
|  | total | 15.57 | 16.36 | 16.49 | 21.85 |
| bd: JS arrays, only changed matrices copied | write | 0.920 | 1.33 | 1.42 | 1.45 |
|  | handover | 15.38 | 16.27 | 17.34 | 18.83 |
|  | consume | 11.52 | 12.83 | 13.14 | 14.05 |
|  | total | 27.89 | 29.27 | 31.77 | 32.82 |
| c: all TypeScript | write | 0.930 | 1.34 | 1.53 | 1.88 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 23.54 | 25.62 | 26.41 | 29.94 |
|  | total | 24.46 | 26.61 | 27.72 | 31.28 |

**E = 1M, 100 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 9.20 | 13.79 | 15.03 | 15.98 |
|  | handover | 0.005 | 0.010 | 0.010 | 0.020 |
|  | consume | 12.96 | 16.19 | 16.74 | 23.57 |
|  | total | 22.08 | 29.59 | 30.21 | 37.25 |
| b: JS arrays, all columns copied in each frame | write | 6.17 | 10.89 | 11.80 | 13.42 |
|  | handover | 3.39 | 3.84 | 3.97 | 4.37 |
|  | consume | 12.47 | 13.50 | 13.98 | 14.85 |
|  | total | 22.02 | 26.87 | 28.21 | 31.55 |
| bd: JS arrays, only changed matrices copied | write | 6.31 | 13.01 | 13.63 | 16.88 |
|  | handover | 7.83 | 14.07 | 14.90 | 18.68 |
|  | consume | 12.79 | 14.59 | 14.76 | 19.54 |
|  | total | 26.97 | 38.84 | 42.96 | 54.13 |
| c: all TypeScript | write | 6.24 | 12.55 | 13.63 | 24.73 |
|  | handover | 0.005 | 0.010 | 0.045 | 0.055 |
|  | consume | 25.59 | 30.76 | 31.77 | 58.14 |
|  | total | 31.92 | 42.96 | 45.40 | 69.72 |

Visible set identical across variants (and worker runs) in every configuration and run: **true** (45 groups).

### Q2. Memory growth

Failure (a view made before `memory.grow`): `{"pagesBefore":18,"pagesAfter":4115,"bufferReplaced":true,"oldBufferByteLength":0,"oldBufferDetached":true,"viewLength":0,"viewByteLength":0,"writeThrows":false,"constructOnDetachedThrows":"Cannot perform Construct on a detached ArrayBuffer","freshViewRead":42}`

Per-element access cost (ns; min over 5 timings, median over runs):

| pattern | ns / access |
|---|---|
| cached view (valid until growth) | 0.489 |
| check buffer per frame, then cached view | 0.485 |
| check buffer on every element (cols.view()[i]) | 9.58 |
| check mem.buffer identity on every element, inline | 8.57 |
| new Float32Array(memory.buffer, ptr, n) per access | 24.80 |
| memory.buffer getter alone | 9.58 |

Pattern survives growth: `{"viewReplaced":true,"rawLength":0,"newLength":4194304,"dataKept":232,"expected":232,"allocAfterGrowMs":1.7400000095367432}`

| grow a bare memory by | ms (median of runs) | data kept |
|---|---|---|
| 16 MB | 0.030 | true |
| 64 MB | 0.060 | true |
| 256 MB | 0.235 | true |
| 1024 MB | 2.03 | true |

| create a memory of | ms |
|---|---|
| 256 MB | 0.570 |
| 1024 MB | 1.15 |
| 2048 MB | 2.79 |

Limits: `{"maxPagesReached":65536,"maxBytes":4294967296,"byteLengthMaxOfArrayBuffer":4294967296,"shared4GBMaxDeclared":true,"sharedGrewTo":1073807360,"sharedBufferIsSAB":true,"sharedOldBufferLenAfterGrow":65536,"sharedNewBufferLen":131072,"sharedBufferSameObject":false,"over4GB":"WebAssembly.Memory(): Property 'initial': value 65537 is above the upper bound 65536"}`

### Q3. Call cost (ns per call, includes the loop; min of two 20000000-call timings, median over runs)

| call | ns |
|---|---|
| empty JS loop | 3.67 |
| JS->JS 0 args | 0.223 |
| JS->JS 4 i32 | 3.57 |
| JS->JS 8 i32 | 3.53 |
| JS->wasm 0 args | 0.221 |
| JS->wasm 0 args, call site sees two functions | 6.14 |
| JS->wasm 4 i32, call site sees two functions | 6.31 |
| JS->wasm 4 i32 | 2.16 |
| JS->wasm 8 i32 | 4.97 |
| JS->wasm 4 f64 | 2.74 |
| JS->wasm 8 f64 | 2.76 |
| wasm->wasm 0 args (loop in wasm) | 0.217 |
| wasm->wasm 4 i32 (loop in wasm) | 0.339 |
| wasm->wasm 8 i32 (loop in wasm) | 0.347 |
| wasm->JS 0 args | 3.81 |
| wasm->JS 4 i32 | 4.69 |
| wasm->JS 8 i32 | 6.25 |
| wasm->JS 4 f64 | 9.16 |
| wasm->JS 8 f64 | 15.50 |

### Q4. Worker over shared memory (consume stage in the Worker, ms per frame)

crossOriginIsolated: true, SharedArrayBuffer: function, hardwareConcurrency: 32. Shared WebAssembly.Memory backed by a SharedArrayBuffer: true. Rust module exports in the Worker: checksum, cull, __heap_base.

| E | changed | consumer | page thread writing meanwhile | consume p50 | p99 | p99.9 | max | writer p50 (page thread) |
|---|---|---|---|---|---|---|---|---|
| 100k | 10 % | Rust (wasm in Worker) | true | 1.28 | 1.55 | 1.68 | 1.88 | 0.060 |
| 100k | 10 % | TypeScript (Worker) | true | 2.49 | 3.02 | 3.23 | 3.37 | 0.065 |
| 100k | 10 % | Rust (wasm in Worker) | false | 1.16 | 1.45 | 1.74 | 4.64 | 0.040 |
| 100k | 100 % | Rust (wasm in Worker) | true | 1.24 | 1.46 | 1.64 | 2.12 | 0.495 |
| 100k | 100 % | TypeScript (Worker) | true | 2.49 | 2.87 | 3.02 | 3.76 | 0.515 |
| 100k | 100 % | Rust (wasm in Worker) | false | 1.18 | 1.40 | 1.60 | 1.66 | 0.415 |
| 1M | 10 % | Rust (wasm in Worker) | true | 12.72 | 14.05 | 14.12 | 14.26 | 0.820 |
| 1M | 10 % | TypeScript (Worker) | true | 25.73 | 28.73 | 29.48 | 30.68 | 0.825 |
| 1M | 10 % | Rust (wasm in Worker) | false | 12.33 | 13.88 | 14.27 | 36.94 | 0.660 |
| 1M | 100 % | Rust (wasm in Worker) | true | 12.78 | 14.93 | 15.11 | 21.46 | 4.98 |
| 1M | 100 % | TypeScript (Worker) | true | 25.47 | 28.04 | 29.48 | 29.88 | 4.89 |
| 1M | 100 % | Rust (wasm in Worker) | false | 12.08 | 13.07 | 13.62 | 15.58 | 4.28 |

### Q5. `GPUQueue.writeBuffer` from views

Adapter: `{"vendor":"amd","architecture":"rdna-3","device":"","description":"","isFallbackAdapter":null,"maxBufferSize":2147483648}`

| source | size | call p50 (ms) | call p99 | call max | until GPU queue done p50 | GB/s (to done) |
|---|---|---|---|---|---|---|
| view over wasm memory | 1 MB | 0.230 | 0.380 | 0.425 | 0.390 | 2.50 |
| view over wasm memory | 8 MB | 0.215 | 0.345 | 0.485 | 3.78 | 2.07 |
| view over wasm memory | 64 MB | 2.07 | 2.29 | 2.43 | 11.38 | 5.49 |
| plain ArrayBuffer view (baseline) | 1 MB | 0.230 | 0.390 | 0.395 | 0.350 | 2.79 |
| plain ArrayBuffer view (baseline) | 8 MB | 0.205 | 0.325 | 0.380 | 3.53 | 2.21 |
| plain ArrayBuffer view (baseline) | 64 MB | 2.09 | 2.22 | 2.43 | 11.49 | 5.44 |
| view over shared WebAssembly.Memory | 1 MB | 0.235 | 0.385 | 0.460 | 0.375 | 2.60 |
| view over shared WebAssembly.Memory | 8 MB | 0.220 | 0.325 | 0.365 | 3.58 | 2.18 |
| view over shared WebAssembly.Memory | 64 MB | 2.05 | 2.32 | 2.58 | 11.02 | 5.67 |


## Findings

**Q1. In-place views work and are the cheapest; the win over copying depends on how much you copy.**
- Consume costs the same in a, b and bd (about 1.1 ms at 100k, 11 to 13 ms at 1M, scalar Rust). All-TypeScript (c) is about 2x slower at consume (2.2 ms and 21 to 26 ms) with similar tails.
- Copying every column in (b) costs about 0.2 ms at 100k and 3.0 to 3.4 ms at 1M per frame however little changed. Copying only the changed matrices (bd) is cheap at 1 % (0.02 ms at 100k, 0.5 ms at 1M) but my per-element loop is slower than a whole-column `set` from 10 % up (15 ms at 1M and 10 %). A real scatter copy would need a dirty list handled in Rust, which is what (a) avoids.
- Writing through a view over wasm memory (a) is as fast as writing a normal array at 1 % and 10 %. At 1M and 100 % it measured slower (9.2 vs 6.2 ms p50); cause not found [U].
- Totals at 1M for 1 / 10 / 100 % changed: a 11.4 / 12.8 / 22.1 ms, b 14.7 / 15.6 / 22.0, c 21.6 / 24.5 / 31.9. At 10k and 100k the differences are under about 0.3 ms except bd at 100 %.
- No GC spikes seen; a's max stays within about 1.3x of p99.9 at 1M except one 100 % run (23.6 ms consume max, while other builds were running).
- The consumer is scalar. Rust with simd128 (as `native/visibility` uses) would widen the gap against TypeScript; not measured (est. 2 to 4x).

**Q2. Growth.** Failure shown: after `memory.grow` (here a 256 MB allocation inside Rust) the old `memory.buffer` is detached (`byteLength` 0), the old view has length 0, reads give `undefined`, writes are silently dropped (no exception), and `new Float32Array(oldBuffer, ...)` throws. A fresh view over the new `memory.buffer` sees the old data (grow keeps contents). Patterns:
1. Re-make views when `memory.buffer !== cachedBuffer`, checked once per frame or per call: free (0.49 ns per element, same as a cached view).
2. Checking per element costs about 9 ns (the `memory.buffer` getter alone is about 9 ns); making a view per access about 25 ns. Avoid both.
3. Reserve up front: growth is cheap (1 GB in about 2 ms, 256 MB in 0.24 ms) and keeps content, so reserving the scene's arena in big steps costs nothing per frame. Combine with pattern 1.

Limits in this Edge: `WebAssembly.Memory` accepted 65536 pages = 4 GB and grew to it in 256 MB steps; 65537 was rejected. A shared memory declared with a 4 GB maximum is accepted and grew to 1 GB. A shared memory's `grow` does not detach the old buffer but returns a new, larger `SharedArrayBuffer` object; the old one keeps its old length, so views still need re-making. Whether WebView2 on a low-memory machine or Android allows 4 GB was not measured [U]. memory64 not used [U].

**Q3. Call cost** (loop overhead included; the empty baseline loop reads about 3.7 ns here, which is high and noisy, so treat differences under about 1 ns as noise):
- JS to wasm: 2 to 5 ns per call with 4 to 8 numeric args. The 0.2 ns rows are inlined away by V8. Where the call site sees two different functions (not inlined): about 6 ns.
- wasm to JS import: 3.8 ns (0 args), 4.7 (4 i32), 6.3 (8 i32), 9.2 (4 f64), 15.5 (8 f64). wasm to wasm: 0.2 to 0.35 ns.
- So the JS shim a wasm render core crosses for each WebGPU call is roughly 4 to 15 ns plus the JS function's own work and the browser's validation; 10,000 calls a frame is 0.04 to 0.15 ms of crossing.
- externref: **not measured** (no wasm-bindgen here) [U].

**Q4. Threads.** Under COOP/COEP in Edge: `crossOriginIsolated` is true; `SharedArrayBuffer` exists; `new WebAssembly.Memory({shared:true})` works, is backed by a `SharedArrayBuffer`, and can be posted to a Worker. A Worker instantiated a **Rust module importing that shared memory** (built `no_std` on stable 1.99.1; `+atomics` gave the warning "unstable feature specified" but built and linked) and ran `cull` over columns the page thread was writing; the checksum after the writer finished matched the single-threaded variants. Concurrent writing did not slow the consumer measurably (100k: 1.28 vs 1.16 ms p50; 1M: 12.7 vs 12.3 ms), and consume in the Worker equals consume on the main thread (a). The writer ran in lock step (it waits for each consume to start), so this shows read/write overlap works, not a tuned pipeline.
Caveats: the overlap is a data race by design (the consumer sees a mix of frames); real use needs a frame-boundary protocol (double buffering or an atomic generation counter). Only one Rust instance existed, in the Worker. A second instance (page thread) over the same memory would need its own stack and TLS set up by the host [U]. Building Rust with real threads (`std::thread`, a shared allocator, rayon), from the documentation: nightly with `-Zbuild-std=std,panic_abort`, `-C target-feature=+atomics,+bulk-memory,+mutable-globals`, link args `--shared-memory --import-memory --max-memory`, because the prebuilt wasm32 std has no atomics, plus `wasm-bindgen-rayon`-style worker spawning. Nightly is not installed and I did not try it [U for 1.99].

**Q5. writeBuffer.** `queue.writeBuffer` from a view over wasm memory costs the same as from an ordinary `ArrayBuffer` view: 0.2 ms for 1 and 8 MB, 2.1 ms for 64 MB (about 30 GB/s of CPU-side copy), about 11 ms until the queue reports done at 64 MB. A view over a **shared** memory is accepted too, no validation error, same cost. The data is copied once from wasm memory into the GPU process staging; writing from wasm memory saves a TS-side copy, not that one.

## Recommendation

- **Where the scene lives:** columns in wasm linear memory, owned by the core and allocated through a core export, one struct-of-arrays column each, f32/u32, addressed by pointer + length. The ECS writes through typed-array views; the core reads in place (variant a). It is never slower than copying, saves about 3 ms a frame at 1M against copying every column, and avoids the dirty-range bookkeeping bd needs. Keep dirty ranges for the GPU upload, not for hand-over.
- **Surviving growth:** reserve the scene's capacity in big steps ahead of need, never mid-frame; re-make every column view when `memory.buffer` changes, checked once per frame and after any call that may allocate; never cache views across a call into the core that can grow; never check per element.
- **Worker over shared memory:** design the layout for it (one imported memory, plain pointers, no JS objects in the ABI) but do not build it first. It works on stable for a `no_std` consumer here, but the whole consume is 0.03 ms at 10k and 1 ms at 100k; the main thread does not hurt until about 1M entities, and a worker needs cross-origin isolation in every shell plus a frame protocol.
- **Native carry-over.** Unchanged natively: the struct-of-arrays layout, `extern "C"` functions over pointers and lengths, the consumer code (`cull.rs` compiles for both), the frame-boundary protocol if threads are added, writing instance data straight into a mapped GPU buffer. Specific to wasm: typed-array views over `memory.buffer` and the re-make-on-change rule, `memory.grow` detaching views and the 4 GB cap, the JS shim cost on every WebGPU call (native wgpu calls the driver directly), COOP/COEP and `SharedArrayBuffer`, the atomics build flags, and the `writeBuffer` staging copy (native can map and write once). A native host writes columns from Rust, so the core must not assume the writer is JavaScript.

## Still unverified

- externref call cost; wasm-bindgen glue overhead in general [U].
- A simd128 consumer, and consumers with real per-instance work (batching, LOD); the 11 ms at 1M is a plain scalar loop.
- Why writing through the wasm-backed view at 1M and 100 % was slower than a JS array.
- Tauri WebView2 itself (same Chromium, not run), other browsers, Android WebView, memory limits on low-end devices.
- Native wgpu path, `std` threads on wasm (nightly), and two Rust instances over one shared memory [U].
- Numbers were taken with other builds running; re-run alone for final figures. The smoke profile checks correctness only.
- Frames ran back to back, not paced to a present; nothing was drawn (writeBuffer only).
