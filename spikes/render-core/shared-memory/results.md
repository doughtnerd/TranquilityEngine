Profile **full**, 2026-12-23T22:15:06.139Z. AMD RYZEN AI MAX+ 395 w/ Radeon 8060S          , 32 threads, 64 GB, Windows 10.0.26300, Edge 159.0.4402.78. 5 fresh-page run(s) per configuration. Other work may have been running on the machine: provisional unless re-run alone.

### Q1. Column storage (ms per frame; p50, p99, p99.9 are medians over runs, max is the worst of all runs; timer step observed: 5.0 µs; frames/run: 500, E=1M: 300)

**E = 10k, 1 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 0.000 | 0.010 | 0.065 | 0.075 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.010 |
|  | consume | 0.045 | 0.070 | 0.120 | 0.165 |
|  | total | 0.045 | 0.075 | 0.120 | 0.165 |
| b: JS arrays, all columns copied in each frame | write | 0.000 | 0.010 | 0.040 | 0.045 |
|  | handover | 0.015 | 0.020 | 0.030 | 0.080 |
|  | consume | 0.030 | 0.065 | 0.090 | 0.105 |
|  | total | 0.045 | 0.085 | 0.105 | 0.165 |
| bd: JS arrays, only changed matrices copied | write | 0.000 | 0.010 | 0.055 | 0.060 |
|  | handover | 0.000 | 0.005 | 0.010 | 0.010 |
|  | consume | 0.030 | 0.070 | 0.110 | 0.140 |
|  | total | 0.035 | 0.075 | 0.120 | 0.145 |
| c: all TypeScript | write | 0.000 | 0.010 | 0.065 | 0.075 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 0.100 | 0.185 | 0.215 | 0.265 |
|  | total | 0.105 | 0.190 | 0.215 | 0.270 |

**E = 10k, 10 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 0.005 | 0.025 | 0.060 | 0.085 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 0.030 | 0.080 | 0.105 | 0.120 |
|  | total | 0.035 | 0.090 | 0.115 | 0.135 |
| b: JS arrays, all columns copied in each frame | write | 0.005 | 0.025 | 0.080 | 0.100 |
|  | handover | 0.015 | 0.020 | 0.040 | 0.110 |
|  | consume | 0.030 | 0.085 | 0.100 | 0.200 |
|  | total | 0.050 | 0.115 | 0.170 | 0.260 |
| bd: JS arrays, only changed matrices copied | write | 0.005 | 0.020 | 0.065 | 0.085 |
|  | handover | 0.020 | 0.035 | 0.045 | 0.160 |
|  | consume | 0.030 | 0.080 | 0.105 | 0.110 |
|  | total | 0.055 | 0.115 | 0.145 | 0.235 |
| c: all TypeScript | write | 0.005 | 0.020 | 0.080 | 0.090 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.010 |
|  | consume | 0.105 | 0.205 | 0.245 | 0.260 |
|  | total | 0.110 | 0.215 | 0.255 | 0.260 |

**E = 10k, 100 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 0.055 | 0.160 | 0.200 | 0.215 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 0.030 | 0.085 | 0.110 | 0.225 |
|  | total | 0.085 | 0.230 | 0.275 | 0.375 |
| b: JS arrays, all columns copied in each frame | write | 0.055 | 0.165 | 0.200 | 0.220 |
|  | handover | 0.015 | 0.020 | 0.035 | 0.075 |
|  | consume | 0.030 | 0.100 | 0.105 | 0.210 |
|  | total | 0.100 | 0.260 | 0.295 | 0.405 |
| bd: JS arrays, only changed matrices copied | write | 0.055 | 0.135 | 0.190 | 0.215 |
|  | handover | 0.165 | 0.285 | 0.335 | 0.420 |
|  | consume | 0.030 | 0.120 | 0.200 | 0.240 |
|  | total | 0.255 | 0.505 | 0.590 | 0.690 |
| c: all TypeScript | write | 0.055 | 0.140 | 0.190 | 0.205 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 0.105 | 0.200 | 0.220 | 0.400 |
|  | total | 0.160 | 0.330 | 0.345 | 0.550 |

**E = 100k, 1 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 0.010 | 0.020 | 0.040 | 0.055 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.020 |
|  | consume | 1.10 | 1.31 | 1.44 | 1.89 |
|  | total | 1.11 | 1.32 | 1.45 | 1.90 |
| b: JS arrays, all columns copied in each frame | write | 0.010 | 0.050 | 0.050 | 0.085 |
|  | handover | 0.205 | 0.240 | 0.260 | 0.265 |
|  | consume | 1.11 | 1.26 | 1.62 | 1.82 |
|  | total | 1.33 | 1.49 | 1.84 | 2.06 |
| bd: JS arrays, only changed matrices copied | write | 0.010 | 0.020 | 0.065 | 0.080 |
|  | handover | 0.020 | 0.040 | 0.045 | 0.055 |
|  | consume | 1.10 | 1.22 | 1.57 | 1.74 |
|  | total | 1.13 | 1.26 | 1.61 | 1.77 |
| c: all TypeScript | write | 0.010 | 0.020 | 0.095 | 0.130 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 2.09 | 2.62 | 2.98 | 3.04 |
|  | total | 2.10 | 2.63 | 2.99 | 3.04 |

**E = 100k, 10 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 0.060 | 0.135 | 0.200 | 0.210 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 1.10 | 1.41 | 1.65 | 1.75 |
|  | total | 1.16 | 1.48 | 1.75 | 1.83 |
| b: JS arrays, all columns copied in each frame | write | 0.060 | 0.140 | 0.205 | 0.210 |
|  | handover | 0.205 | 0.245 | 0.275 | 0.295 |
|  | consume | 1.11 | 1.39 | 1.67 | 1.72 |
|  | total | 1.38 | 1.66 | 1.97 | 2.04 |
| bd: JS arrays, only changed matrices copied | write | 0.060 | 0.135 | 0.195 | 0.215 |
|  | handover | 0.230 | 0.340 | 0.405 | 1.26 |
|  | consume | 1.12 | 1.22 | 1.58 | 1.74 |
|  | total | 1.40 | 1.78 | 1.99 | 2.54 |
| c: all TypeScript | write | 0.055 | 0.145 | 0.180 | 0.205 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 2.20 | 2.63 | 3.14 | 3.44 |
|  | total | 2.25 | 2.76 | 3.24 | 3.53 |

**E = 100k, 100 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 0.545 | 1.06 | 1.57 | 1.57 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 1.12 | 1.43 | 1.71 | 1.76 |
|  | total | 1.66 | 2.29 | 2.79 | 2.89 |
| b: JS arrays, all columns copied in each frame | write | 0.550 | 1.07 | 1.56 | 2.07 |
|  | handover | 0.205 | 0.240 | 0.290 | 0.325 |
|  | consume | 1.12 | 1.32 | 1.61 | 1.72 |
|  | total | 1.88 | 2.57 | 3.06 | 3.56 |
| bd: JS arrays, only changed matrices copied | write | 0.555 | 1.12 | 1.47 | 1.56 |
|  | handover | 1.64 | 3.05 | 3.20 | 3.38 |
|  | consume | 1.13 | 1.41 | 1.70 | 1.72 |
|  | total | 3.34 | 5.22 | 5.71 | 6.01 |
| c: all TypeScript | write | 0.555 | 1.03 | 1.50 | 1.66 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 2.21 | 2.72 | 2.95 | 3.41 |
|  | total | 2.76 | 3.57 | 4.16 | 4.54 |

**E = 1M, 1 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 0.125 | 0.190 | 0.245 | 0.580 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 11.25 | 12.23 | 12.51 | 12.71 |
|  | total | 11.38 | 12.35 | 12.64 | 12.88 |
| b: JS arrays, all columns copied in each frame | write | 0.135 | 0.465 | 0.485 | 0.510 |
|  | handover | 3.25 | 3.73 | 3.83 | 4.41 |
|  | consume | 11.26 | 11.91 | 12.40 | 12.55 |
|  | total | 14.67 | 15.71 | 16.04 | 17.13 |
| bd: JS arrays, only changed matrices copied | write | 0.120 | 0.180 | 0.245 | 0.560 |
|  | handover | 0.450 | 1.36 | 1.44 | 1.48 |
|  | consume | 11.25 | 11.82 | 12.30 | 12.67 |
|  | total | 11.86 | 12.91 | 13.44 | 14.12 |
| c: all TypeScript | write | 0.120 | 0.195 | 0.240 | 0.315 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 21.44 | 25.44 | 26.19 | 27.35 |
|  | total | 21.56 | 25.60 | 26.33 | 27.49 |

**E = 1M, 10 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 1.02 | 1.46 | 1.78 | 1.84 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 11.29 | 11.95 | 12.27 | 12.59 |
|  | total | 12.33 | 13.27 | 13.68 | 14.27 |
| b: JS arrays, all columns copied in each frame | write | 0.930 | 1.24 | 1.67 | 1.73 |
|  | handover | 3.37 | 3.78 | 4.12 | 4.45 |
|  | consume | 11.27 | 12.12 | 12.25 | 12.56 |
|  | total | 15.55 | 16.68 | 17.30 | 18.49 |
| bd: JS arrays, only changed matrices copied | write | 0.905 | 1.29 | 1.67 | 2.30 |
|  | handover | 14.35 | 16.07 | 16.25 | 16.73 |
|  | consume | 11.30 | 11.93 | 12.24 | 12.61 |
|  | total | 26.89 | 28.62 | 29.23 | 29.52 |
| c: all TypeScript | write | 0.910 | 1.37 | 1.70 | 1.74 |
|  | handover | 0.000 | 0.005 | 0.005 | 0.005 |
|  | consume | 22.85 | 25.17 | 25.96 | 26.65 |
|  | total | 23.77 | 26.50 | 27.37 | 27.88 |

**E = 1M, 100 % of matrices change per frame**

| variant | stage | p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| a: views over wasm memory, Rust reads in place | write | 5.55 | 10.04 | 10.91 | 12.13 |
|  | handover | 0.005 | 0.010 | 0.010 | 0.010 |
|  | consume | 11.32 | 12.00 | 12.33 | 12.62 |
|  | total | 16.89 | 21.78 | 22.25 | 23.73 |
| b: JS arrays, all columns copied in each frame | write | 5.62 | 10.86 | 11.42 | 12.20 |
|  | handover | 3.32 | 3.81 | 3.99 | 4.20 |
|  | consume | 11.30 | 12.00 | 12.14 | 12.45 |
|  | total | 20.25 | 25.50 | 26.38 | 27.77 |
| bd: JS arrays, only changed matrices copied | write | 5.64 | 10.28 | 11.49 | 11.63 |
|  | handover | 6.99 | 11.43 | 12.99 | 13.75 |
|  | consume | 11.36 | 12.25 | 12.51 | 12.69 |
|  | total | 24.00 | 31.82 | 36.08 | 37.15 |
| c: all TypeScript | write | 5.60 | 10.99 | 11.19 | 11.61 |
|  | handover | 0.005 | 0.010 | 0.050 | 0.055 |
|  | consume | 22.88 | 26.08 | 26.63 | 26.99 |
|  | total | 28.50 | 35.13 | 36.18 | 38.11 |

Visible set identical across variants (and worker runs) in every configuration and run: **true** (45 groups).

### Q2. Memory growth

Failure (a view made before `memory.grow`): `{"pagesBefore":18,"pagesAfter":4115,"bufferReplaced":true,"oldBufferByteLength":0,"oldBufferDetached":true,"viewLength":0,"viewByteLength":0,"writeThrows":false,"constructOnDetachedThrows":"Cannot perform Construct on a detached ArrayBuffer","freshViewRead":42}`

Per-element access cost (ns; min over 5 timings, median over runs):

| pattern | ns / access |
|---|---|
| cached view (valid until growth) | 0.446 |
| check buffer per frame, then cached view | 0.445 |
| check buffer on every element (cols.view()[i]) | 8.56 |
| check mem.buffer identity on every element, inline | 7.72 |
| new Float32Array(memory.buffer, ptr, n) per access | 29.80 |
| memory.buffer getter alone | 8.83 |

Pattern survives growth: `{"viewReplaced":true,"rawLength":0,"newLength":4194304,"dataKept":232,"expected":232,"allocAfterGrowMs":1.5800000429153442}`

| grow a bare memory by | ms (median of runs) | data kept |
|---|---|---|
| 16 MB | 0.020 | true |
| 64 MB | 0.060 | true |
| 256 MB | 0.220 | true |
| 1024 MB | 1.86 | true |

| create a memory of | ms |
|---|---|
| 256 MB | 0.595 |
| 1024 MB | 1.00 |
| 2048 MB | 2.37 |

Limits: `{"maxPagesReached":65536,"maxBytes":4294967296,"byteLengthMaxOfArrayBuffer":4294967296,"shared4GBMaxDeclared":true,"sharedGrewTo":1073807360,"sharedBufferIsSAB":true,"sharedOldBufferLenAfterGrow":65536,"sharedNewBufferLen":131072,"sharedBufferSameObject":false,"over4GB":"WebAssembly.Memory(): Property 'initial': value 65537 is above the upper bound 65536"}`

### Q3. Call cost (ns per call, includes the loop; min of two 20000000-call timings, median over runs)

| call | ns |
|---|---|
| empty JS loop | 3.15 |
| JS->JS 0 args | 0.195 |
| JS->JS 4 i32 | 3.14 |
| JS->JS 8 i32 | 3.14 |
| JS->wasm 0 args | 0.195 |
| JS->wasm 0 args, call site sees two functions | 5.08 |
| JS->wasm 4 i32, call site sees two functions | 5.52 |
| JS->wasm 4 i32 | 1.84 |
| JS->wasm 8 i32 | 4.38 |
| JS->wasm 4 f64 | 2.42 |
| JS->wasm 8 f64 | 2.42 |
| wasm->wasm 0 args (loop in wasm) | 0.196 |
| wasm->wasm 4 i32 (loop in wasm) | 0.309 |
| wasm->wasm 8 i32 (loop in wasm) | 0.309 |
| wasm->JS 0 args | 3.30 |
| wasm->JS 4 i32 | 3.95 |
| wasm->JS 8 i32 | 5.56 |
| wasm->JS 4 f64 | 8.00 |
| wasm->JS 8 f64 | 13.34 |

### Q4. Worker over shared memory (consume stage in the Worker, ms per frame)

crossOriginIsolated: true, SharedArrayBuffer: function, hardwareConcurrency: 32. Shared WebAssembly.Memory backed by a SharedArrayBuffer: true. Rust module exports in the Worker: checksum, cull, __heap_base.

| E | changed | consumer | page thread writing meanwhile | consume p50 | p99 | p99.9 | max | writer p50 (page thread) |
|---|---|---|---|---|---|---|---|---|
| 100k | 10 % | Rust (wasm in Worker) | true | 1.19 | 1.25 | 1.56 | 1.82 | 0.065 |
| 100k | 10 % | TypeScript (Worker) | true | 2.50 | 2.68 | 2.88 | 3.22 | 0.070 |
| 100k | 10 % | Rust (wasm in Worker) | false | 1.07 | 1.18 | 1.41 | 1.80 | 0.040 |
| 100k | 100 % | Rust (wasm in Worker) | true | 1.21 | 1.28 | 1.78 | 1.91 | 0.605 |
| 100k | 100 % | TypeScript (Worker) | true | 2.55 | 2.73 | 2.89 | 3.10 | 0.670 |
| 100k | 100 % | Rust (wasm in Worker) | false | 1.07 | 1.18 | 1.50 | 1.82 | 0.375 |
| 1M | 10 % | Rust (wasm in Worker) | true | 12.43 | 12.88 | 13.18 | 13.31 | 0.970 |
| 1M | 10 % | TypeScript (Worker) | true | 25.45 | 27.27 | 27.45 | 27.54 | 0.945 |
| 1M | 10 % | Rust (wasm in Worker) | false | 11.14 | 12.09 | 12.44 | 12.91 | 0.630 |
| 1M | 100 % | Rust (wasm in Worker) | true | 12.81 | 13.14 | 13.47 | 13.65 | 6.15 |
| 1M | 100 % | TypeScript (Worker) | true | 25.72 | 27.55 | 27.77 | 27.89 | 6.66 |
| 1M | 100 % | Rust (wasm in Worker) | false | 11.14 | 11.99 | 12.21 | 12.30 | 4.07 |

### Q5. `GPUQueue.writeBuffer` from views

Adapter: `{"vendor":"amd","architecture":"rdna-3","device":"","description":"","isFallbackAdapter":null,"maxBufferSize":2147483648}`

| source | size | call p50 (ms) | call p99 | call max | until GPU queue done p50 | GB/s (to done) |
|---|---|---|---|---|---|---|
| view over wasm memory | 1 MB | 0.210 | 0.375 | 0.415 | 0.310 | 3.15 |
| view over wasm memory | 8 MB | 0.160 | 0.220 | 0.235 | 3.37 | 2.32 |
| view over wasm memory | 64 MB | 1.93 | 2.09 | 2.36 | 10.51 | 5.95 |
| plain ArrayBuffer view (baseline) | 1 MB | 0.225 | 0.420 | 0.515 | 0.325 | 3.00 |
| plain ArrayBuffer view (baseline) | 8 MB | 0.190 | 0.220 | 0.290 | 3.46 | 2.26 |
| plain ArrayBuffer view (baseline) | 64 MB | 1.96 | 2.25 | 2.53 | 10.50 | 5.95 |
| view over shared WebAssembly.Memory | 1 MB | 0.225 | 0.405 | 0.430 | 0.320 | 3.05 |
| view over shared WebAssembly.Memory | 8 MB | 0.180 | 0.215 | 0.235 | 3.43 | 2.28 |
| view over shared WebAssembly.Memory | 64 MB | 1.93 | 2.09 | 2.15 | 10.50 | 5.95 |
