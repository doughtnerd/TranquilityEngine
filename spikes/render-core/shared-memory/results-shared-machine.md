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
