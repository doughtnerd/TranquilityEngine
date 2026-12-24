Generated 2026-12-23T23:04:13.331Z, profile `full`, Edge 159.0.4402.78, AMD RYZEN AI MAX+ 395 w/ Radeon 8060S           (32 threads, 64 GB), GPU as the page sees it: {"vendor":"amd","architecture":"rdna-3","device":"","description":""}.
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
| js | 1 | - | - | 370.9 / 425.1 | 381.6 / 438.2 | 384.4 / 441 | 384.8 / 441.6 | 409 / 470.8 | 414 / 477.1 |
| js | 2 | - | - | 203.3 / 205.7 | 211.4 / 214.5 | 214.5 / 217.3 | 215 / 217.9 | 238.1 / 241.9 | 231.6 / 248.1 |
| js | 3 | - | - | 195.7 / 200.7 | 205.1 / 208.5 | 207.6 / 211.1 | 208 / 211.5 | 231.5 / 234.4 | 236.3 / 240.6 |
| raw | 1 | 34.8 / 39.8 | 45.7 / 51.9 | 375.7 / 393.2 | 384.5 / 409 | 386.2 / 411.1 | 386.9 / 411.7 | 410.1 / 437.3 | 414.7 / 435.4 |
| raw | 2 | 26.8 / 29.6 | 37.1 / 40.2 | 206 / 215.2 | 213.4 / 226.7 | 215.1 / 228.7 | 215.7 / 229.5 | 239 / 254.5 | 253.1 / 254.7 |
| raw | 3 | 26.9 / 27.9 | 36.1 / 36.7 | 204 / 205.3 | 213.2 / 213.8 | 215 / 215.7 | 215.8 / 216.6 | 239.5 / 240.9 | 238.3 / 243.1 |
| wgpu | 1 | 38 / 39.1 | 50.7 / 51.9 | 377.8 / 401 | 393.4 / 410.3 | 395.6 / 412.6 | 396.6 / 413.5 | 422.6 / 439.9 | 423.1 / 433.1 |
| wgpu | 2 | 28.5 / 31.3 | 38.1 / 41.2 | 206.1 / 214.5 | 214.9 / 223.2 | 216.9 / 225 | 218.1 / 225.9 | 240.8 / 249.6 | 252.3 / 253.5 |
| wgpu | 3 | 25.8 / 28.4 | 36.9 / 38.3 | 209.5 / 241.4 | 218.2 / 251.4 | 220.3 / 253.5 | 221.7 / 254.4 | 244.3 / 279.4 | 247.8 / 275.3 |

### 3. Pipeline creation (generated ~1,500-line WGSL, all distinct; p50 / max over runs)
"usable" = start until a pass drawing with every pipeline has finished on the GPU. "issue" = main-thread ms inside the create calls. Gaps are requestAnimationFrame gaps while the page clears a canvas every frame (baseline = same page before creation).

| mode | n | runs | usable ms | issue ms | longest rAF gap ms | baseline gap ms | long tasks | longest long task ms |
|---|---|---|---|---|---|---|---|---|
| js-sync | 50 | 5 | 14368.9 / 14714.1 | 13.3 / 14 | 14304.6 / 14664.6 | 20.2 / 20.6 | 0 | 0 / 0 |
| js-async | 50 | 5 | 2270.9 / 2285.6 | 12.6 / 13.8 | 1620.7 / 1640.7 | 20.4 / 20.6 | 0 | 0 / 0 |
| js-modules | 50 | 5 | 651.4 / 657.4 | 12.7 / 14 | 600.2 / 600.2 | 20.6 / 20.6 | 0 | 0 / 0 |
| js-async-paced | 50 | 5 | 2258.8 / 2289.3 | 1524 / 1557.6 | 100 / 138.3 | 20.3 / 20.6 | 0 | 0 / 0 |
| wgpu-sync | 50 | 5 | 14701.1 / 15525 | 13.2 / 13.7 | 14624.7 / 15484.9 | 20.6 / 20.8 | 0 | 0 / 0 |
| wgpu-sync-paced | 50 | 5 | 14551.3 / 16154.9 | 13964.9 / 15424.7 | 580.2 / 700.3 | 20.6 / 20.8 | 0 | 0 / 0 |
| raw-sync | 50 | 5 | 14471 / 19231.6 | 12.4 / 13.7 | 14384.5 / 19146 | 20.3 / 21 | 0 | 0 / 0 |
| raw-async | 50 | 5 | 2283.6 / 2329.1 | 13.2 / 14.5 | 1620.5 / 1620.7 | 20.5 / 20.7 | 0 | 0 / 0 |
| hybrid | 50 | 5 | 2417.9 / 2449.4 | 9.9 / 10.7 | 1620.6 / 1640.6 | 20.7 / 20.8 | 0 | 0 / 0 |
| wgpu-async | 50 | 5 | 2473.8 / 2485 | 18.8 / 19.1 | 1780.5 / 1780.7 | 20.1 / 20.3 | 0 | 0 / 0 |
| wgpu-async-2 | 50 | 5 | 2445.8 / 2554.4 | 1638.7 / 1737.4 | 100.1 / 100.2 | 20.2 / 20.7 | 0 | 0 / 0 |
| js-async-2 | 50 | 5 | 2435.1 / 2445.4 | 1653.3 / 1743.5 | 100.2 / 120.1 | 20.6 / 20.8 | 0 | 0 / 0 |
| js-sync | 200 | 5 | 57610.2 / 59034 | 41.6 / 42.8 | 57398.4 / 58959 | 20.6 / 21 | 0 | 0 / 0 |
| js-async | 200 | 5 | 8571.2 / 8622.6 | 41.1 / 42.2 | 7802.4 / 7822.5 | 20.5 / 21.2 | 0 | 0 / 0 |
| js-modules | 200 | 5 | 2479 / 2566 | 40.9 / 41.2 | 2420.7 / 2500.7 | 20.5 / 20.9 | 0 | 0 / 0 |
| js-async-paced | 200 | 5 | 8727.6 / 8859.6 | 7952 / 8034.2 | 180.1 / 200.1 | 20.5 / 20.8 | 0 | 0 / 0 |
| wgpu-sync | 200 | 5 | 57733.6 / 58844.1 | 43.8 / 44.9 | 57478.4 / 58738.8 | 20.3 / 21 | 1 | 67 / 70 |
| wgpu-sync-paced | 200 | 5 | 57521.7 / 57720 | 56948.2 / 57060.3 | 600.2 / 620.2 | 20.8 / 21.1 | 0 | 0 / 0 |
| raw-async | 200 | 5 | 8715.9 / 8780.3 | 44.4 / 45.6 | 7882.5 / 7902.7 | 20.5 / 20.6 | 1 | 66 / 67 |
| hybrid | 200 | 5 | 42781.6 / 43280 | 39.3 / 40.3 | 32210.4 / 33750.7 | 20.5 / 20.7 | 1 | 59 / 60 |
| wgpu-async | 200 | 5 | 8671.8 / 8710.5 | 58.7 / 60 | 7782.5 / 7882.5 | 20.5 / 20.9 | 1 | 63 / 64 |
| wgpu-async-2 | 200 | 5 | 9036.5 / 9197.8 | 8240.2 / 8395.6 | 220.1 / 220.2 | 20.6 / 20.6 | 0 | 0 / 0 |
| js-async-2 | 200 | 5 | 9097.9 / 9157.3 | 8304.8 / 8345.8 | 200.1 / 220.2 | 20.4 / 21 | 0 | 0 / 0 |
| js-async repeat1 | 50 | 5 | 2491.1 / 2505.2 | 12.9 / 13.6 | 1800.6 / 1840.8 | 20.6 / 40 | 0 | 0 / 0 |
| js-async repeat2 | 50 | 5 | 1730.6 / 1748.4 | 13.2 / 13.5 | 1400.4 / 1420.6 | 20.2 / 20.5 | 0 | 0 / 0 |
| wgpu-sync repeat1 | 50 | 5 | 14786 / 15058.7 | 13.3 / 14.3 | 14744.7 / 14984.7 | 20.7 / 20.8 | 0 | 0 / 0 |
| wgpu-sync repeat2 | 50 | 5 | 8900.9 / 9904.9 | 13.2 / 14 | 8822.9 / 9823.1 | 20.6 / 21 | 0 | 0 / 0 |

Shader size: 1518 lines, 53978 bytes each.
- hybrid|50: JS async warm 2321.4 / 2355.2 ms, then wgpu blocking creation of the same pipelines 18.6 / 20 ms.
- hybrid|200: JS async warm 8975 / 9077 ms, then wgpu blocking creation of the same pipelines 58.5 / 59 ms.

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
- default Edge flags, scene pass ms by repetitions (p50, range): x1: 0.0655 (0.0000..0.1311, 3 distinct); x100: 0.8520 (0.7864..1.5729, 7 distinct); x1000: 9.0440 (8.7818..9.5027, 10 distinct)
- with --enable-webgpu-developer-features: x1: 0.0685 (0.0138..0.0747, 15 distinct); x100: 0.8026 (0.8004..1.4477, 15 distinct); x1000: 9.0364 (8.7881..9.5767, 15 distinct)

### WGSL: Edge (Tint) vs naga
23 files checked; naga accepted 21, Edge accepted 21; disagreements: 0.

### Native pipeline creation (wgpu on Windows, offscreen, blocking create_render_pipeline)
| backend | n | runs | 1 thread total ms (p50 / max) | per pipeline p50 ms | 8 threads total ms (p50 / max) |
|---|---|---|---|---|---|
| dx12 (AMD Radeon(TM) 8060S Graphics) | 50 | 5 | 34796.9 / 34863.1 | 694.4 / 704 | 9373 / 10290.6 |
| dx12 (AMD Radeon(TM) 8060S Graphics) | 200 | 5 | 131874 / 151541 | 661 / 678.4 | 33151.6 / 36736.8 |
| vulkan (AMD Radeon(TM) 8060S Graphics) | 50 | 5 | 6699.6 / 6747.8 | 132.4 / 133.6 | 1590.6 / 1601 |
| vulkan (AMD Radeon(TM) 8060S Graphics) | 200 | 5 | 20320.1 / 20470.6 | 130.7 / 131.3 | 4403.3 / 4655.8 |
