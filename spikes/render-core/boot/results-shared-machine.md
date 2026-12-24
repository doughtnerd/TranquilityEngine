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
