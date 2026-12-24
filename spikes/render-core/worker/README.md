# Worker proof (render core proof stage, task P8, parts A and B)

A throwaway page that runs the render core's frame **in a worker, on a surface of its own**: the page transfers its
canvas to a worker; the worker makes the GPU device, hands it to the core, and every frame runs the core's
`frame_begin`, `plan` and `execute` and presents. The page thread only says which frame it wants.

It answers the third check of the proof stage (plan section 3, "P8"): can the core present from a worker under
Tauri's WebView2, with at most one frame of added latency, cross-origin isolated; and what does frame pacing buy
(ADR 0828). That is part A, and everything down to "Part B" below is about it.

**Part B** is the rest of the check: the worker transport's packets (T2). The page packs the rows it wrote in a frame
into one packet, the core in the worker applies it to its own tables, and the page's cost of that packet is measured
(the acceptance: at most 0.3 ms at 10,000 changed rows a frame), with the same rows through shared memory (T1) beside
it. It has its own section, "Part B: the worker transport's packets", after part A's.

## Result

**2026-12-24, on the reference machine** (LudumVitae: Radeon 8060S, adapter `amd` / `rdna-3`; Windows 11; display
3440 x 1440 at 50 Hz, which the worker measured as 20.00 ms; WebView2 and Edge 159.0.4402.78), in a maximised window
(surface 3440 x 1369 under Tauri, 3432 x 1308 in Edge).

**Every number here is under load, not a timing:** two other tasks were compiling on the machine while these ran
(the idle check read 0.3 to 4.6 busy cores before the runs; 1.0 is its warning line). They are functional checks and
a first reading. The coordinator reruns the two commands in "Run it" on the idle machine for the numbers a gate is
set from.

- **Presenting from a worker: yes**, under Tauri's WebView2 and in Edge. The core's frame runs in the worker on the
  core's wgpu backend, on a surface made from the transferred `OffscreenCanvas`; 5 of 5 runs each. With a light load
  it presents at the display's rate: a frame at every animation frame of the worker, 20.00 ms apart (median), each
  with a new stamp.
- **`crossOriginIsolated` under Tauri: true**, with `app.security.headers` in `src-tauri/tauri.proof.conf.json` and
  nothing else: it needs no WebView2 flag and no Rust or capability change. The shared-memory spike's consumer runs
  there (a Worker with a Rust module on a shared `WebAssembly.Memory` the page writes; it agrees with the TypeScript
  one).
- **Latency: one frame added, never two, by what software can see.** With a frame at every animation frame of the
  worker, the stamp it draws is 18.7 ms old (p50; max 21.0 ms under Tauri, 21.6 ms in Edge; the refresh is 20.0 ms):
  the worker's animation frame runs just before the page's stamp for that refresh arrives, so every frame draws the
  stamp before it. No stamp was drawn twice and none skipped in any phase. Drawn when the stamp arrives instead, the
  stamp is 0.05 ms old. The page's read-back of the canvas was never more than 2 stamps behind (1 when drawn at the
  stamp), which includes the read-back's own delay.
- **Pacing (load 1.5 refresh periods by the GPU's clock, 30 ms; five runs pooled, about 4,400 frames a mode):**

  | host | mode | frames/s | p50 | p99 | p99.9 | max | time in > 2 x median | stamp asked to GPU done, p50 |
  | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
  | Tauri | unpaced | 32.28 | 20.07 | 80.07 | 100.06 | 100.09 | 25.36 % | 141 to 290 ms |
  | Tauri | paced (2 in flight) | 32.51 | 39.96 | 40.17 | 40.40 | 80.07 | 0.06 % | 69 to 73 ms |
  | Edge | unpaced | 32.30 | 20.21 | 80.09 | 100.10 | 139.86 | 25.90 % | 152 to 281 ms |
  | Edge | paced (2 in flight) | 32.27 | 39.97 | 40.11 | 40.28 | 60.06 | 0.00 % | 70 to 75 ms |

  (Intervals of the worker's animation frames that drew, in ms.) Waiting on GPU completion cost no frames (the GPU
  sets the rate either way), took the long frames away (nothing over 2 refresh periods but one 80 ms and one 60 ms
  interval in 8,800 frames, against a p99 of 4 periods), halved or better the time from the page asking for a frame
  to the GPU finishing it, and left the page thread's own animation frames alone (49.98 a second; unpaced they fell
  to 40 a second with gaps of 120 ms, because up to 10 frames queued behind the GPU).
- **Other loads, and the eager mode** (two runs each under Tauri, the same day): at 1.2 periods unpaced p99 60 ms and
  max 81 ms against paced p99 40 ms and max 41 ms, both 37.6 frames a second; at 2.5 periods unpaced p99 160 ms and
  max 180 ms against paced p99 60 ms and max 61 ms, both 19.4 frames a second. "Eager" matched paced (32.5 frames a
  second, max 40.2 ms) and its stamp was 10.6 ms old at the frame's start instead of 20 ms.
- **Resize and loss:** a configure at half the size and back, and the replacement of a destroyed device attached with
  the same canvas, each presented 60 of 60 frames in every run; a frame on the destroyed device was refused
  (`Lost`).
- **Runs that failed:** in the first Tauri session (not kept) one run failed because the runner navigated while the
  app's first page was still loading (fixed: it waits and retries), and one never finished: the page stopped
  answering and the runner gave up after 300 s. Its cause was not established; a window of another task covering the
  app is the likely one. The runner now starts both hosts with the switches that keep a covered window drawing, and
  says what the page was doing when it gives up. The 11 Tauri runs after that all finished.
- **For a person to judge:** whether the bar tears, and how the two modes look. Nobody watched these runs.

## The questions

1. **Presenting from a worker.** Does the core's wgpu backend draw and present on an `OffscreenCanvas` in a worker,
   under Tauri's WebView2 and in Edge, at the display's rate?
2. **Latency.** Is the frame the page asked for on screen at most one refresh later than a page build would show it?
3. **Pacing.** Under a GPU load longer than the refresh, what are the frame intervals when the worker waits on GPU
   completion with at most two frames in flight, against submitting a frame every animation frame?
4. **Cross-origin isolation under Tauri (T1).** Is `crossOriginIsolated` true in the Tauri app, and does a Worker
   there read a shared `WebAssembly.Memory` the page writes?
5. **Resize and loss.** Does a resize work as a configure, and does the replacement of a lost device take the same
   canvas?

## Method

### Who does what

- **The page** (`web/page.js`) transfers the canvas (`transferControlToOffscreen`) and, every animation frame, posts
  a **stamp** to the worker: a frame id and the time. It never touches the GPU. *In part B's packet phase the stamp
  travels with the frame's packet of changed rows (`web/packets.js`).*
- **The worker** (`web/worker.js`) makes the `GPUDevice` on its own `navigator.gpu`, gives it and the canvas to the
  proof's module, and runs the frames. It keeps the newest stamp (a newer one replaces an unread one) and draws its id
  into the picture. *In part B's packet phase a packet is a whole frame of the core, handled when it arrives
  (`applyPacket`): the module's `packet_begin`, `packet_apply` and `packet_plan`; `frame` then only draws.*
- **The proof's module** (`proof/`, a crate of its own) holds a `render_core::Core` and the product's backend
  (`render_wgpu::WgpuDevice`, attached with the canvas). One frame is one call, one task of the worker:
  `frame::frame_begin`, `frame::plan`, then a pass with the GPU load drawn through the device interface into the
  surface's view (`surface_acquire`), `submit`, then `frame::execute`, whose `frame_end` presents.

**Why a crate of its own, and not the product module:** the product's passes are stubs until task P7b, so the product
module draws nothing; it has no export that configures a surface (see "Where the design did not fit"); a proof-only
export in a product crate is not allowed; and another task is editing `render-wasm/src/lib.rs`. The crate depends on
the product crates by path and calls nothing but their interfaces: no wgpu and no WebGPU call of its own. Everything
measured goes through `render-device`'s surface calls and `render-wgpu`'s implementation of them.

### The GPU load, and how its GPU time was checked

`proof/src/load.wgsl` draws one triangle over the whole target several times (4 draws by default); every fragment
runs a loop of `iterations` steps whose result reaches the colour. The load is `draws x iterations x pixels`.

The iterations are found at the start of each session so that the load's **GPU time** is `--load` refresh periods:

- **By the GPU's own clock** where the device has `timestamp-query` (Edge and WebView2 on the reference machine do):
  the same shader, draws, iterations, target size and format in a pass with `timestampWrites`, ten passes submitted
  back to back, the median of the last eight. This pass is made by the worker in JavaScript on the same device,
  because the core's backend has no timestamps yet (`Caps::timestamps` is false).
- **After a soak.** The GPU slows under a load that lasts: on the reference machine a pass took about a sixth longer
  after a few seconds than in the first second (its power limit). So the rounds that decide are measured after six
  seconds of the same load, and the load is measured again right after the blocks (`GPU after ms` in the tables).
- Without timestamp queries the fallback is a frame's time from its submit to `onSubmittedWorkDone` with nothing
  else in flight; the result says which was used (`load.calibratedBy`).
- Both numbers are recorded: the GPU's time of the pass, and a frame's submit-to-done time alone (which adds the
  browser's own work and the promise's delay: about 4 ms for an empty frame here).

What is on screen is for a person: a white bar that crosses the picture every four seconds at a constant speed (an
uneven frame shows as a bar that hesitates and jumps; tearing as a bar broken along a horizontal line), and a 64 x 64
block in the top left corner whose colour is the stamp's id.

### Pacing

Three ways to start frames, all in the worker, all with the same load:

- **unpaced**: a frame at every animation frame of the worker, whatever is still in flight.
- **paced**: at an animation frame, a frame starts only if fewer than two are in flight (submitted, and
  `GPUQueue.onSubmittedWorkDone` not yet resolved); otherwise it waits for the next animation frame.
- **eager** (`--mode all` only, an extra): as paced, but a held frame starts as soon as the GPU finishes one, not at
  the next animation frame.

A session runs the modes in **alternating blocks** (default: 3 blocks a mode, 10 s each), in one page session, after
warm-up, the latency phases and the calibration. Which mode goes first alternates from run to run. Between blocks the
worker waits until nothing is in flight; the first 30 frames of a block are not counted.

For every frame the result file keeps: the animation frame it was drawn in (`tick`, the worker's
`requestAnimationFrame` timestamp), when its call began (`start`), when the GPU finished it (`done`), and how old the
page's stamp was at its start (`age`). The tables give two interval series:

- **the animation frames that drew** (`tick`): the browser gives a worker's canvas an animation frame when it is
  ready to take a frame from it, so this is the closest a page gets to its presentation cadence;
- **GPU completions** (`done`).

**There is no presentation feedback** for a WebGPU canvas in a worker (nothing like `requestVideoFrameCallback`'s
`presentationTime`), so when a frame reached the glass is not measured. See "What is not proved".

Reported per mode: p50, p99, p99.9, max, and the share of the time spent in intervals longer than twice the median.
A second share, with the line half a refresh period higher, is beside it: an interval is a whole number of refresh
periods, so when the median is one period, an interval of two periods sits exactly on "twice the median" and a few
microseconds decide its side. The owner should set the gate on the second, or on the completions.

### Latency

Two measures, both with a light load so the GPU is not what is measured:

- **The stamp's age**: the page stamps frame *k* at its animation frame with the time; the worker records how old its
  newest stamp is when it starts the frame that draws it (the two clocks compare through `performance.timeOrigin`).
  A page build draws frame *k* in the page's animation frame *k*. If the worker draws stamp *k* within one refresh
  of it being asked, its frame goes to the compositor at most one refresh later than the page build's would.
- **The read-back**: at each of its animation frames the page copies one pixel of the stamp block from the canvas
  (`drawImage` of the placeholder canvas into a 2D canvas) and decodes the id. `lag` is how many stamps behind the
  newest one it had sent: a page build reads 0 by construction; one added frame reads 1. The copy shows the frame the
  page thread last received for the canvas, which can be a frame older than the one on screen, so it is an upper
  bound, and it cannot tell 0 from 1 reliably (below: it reads 1 for most frames even when the worker draws the
  stamp the moment it arrives).

Measured twice: with a frame at every animation frame of the worker (what the blocks do), and with a frame drawn as
soon as a stamp arrives.

### Resize and loss

After the blocks the worker configures the surface at half the size, draws, configures it back, then destroys its
device, tries a frame on it, makes a new device and attaches it with the same canvas. The page reads the stamp back
throughout. The page's `resize` event does the same in normal use: the worker configures before its next frame.

### Tauri

`src-tauri/tauri.proof.conf.json` is a patch for the editor's config, used only with `--config`:

- its own `identifier` (`com.foxfirestudios.myco.renderproof`), so its WebView2 profile is not the editor's;
- `build.frontendDist` is this spike's `dist/`, and one window, `proof`, opens `index.html`;
- `app.security.headers` sets `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy:
  require-corp` on everything Tauri's custom protocol serves.

No capability and no Rust change: the window's label is in no capability, and the page calls no Tauri command. The
editor's and the player's configs are untouched, and cross-origin isolation is on in neither.

The runner builds a debug build of the shell with that config (`tauri build --debug --no-bundle --config ...`: the
custom protocol serves the embedded `dist/`), starts `src-tauri/target/debug/myco.exe` with
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` in its environment (`--remote-debugging-port=9337`, and three switches that
keep a covered window drawing, see "Run it"; none of them has to do with isolation, and none is in the app or its
config), attaches to the WebView2 with Playwright over the DevTools protocol, navigates the window to `http://tauri.localhost/index.html?go=1&...`,
reads `window.__result` when the page is done, and stops the app (the process it started and that process's
children, nothing else). The Edge arm launches Edge with Playwright against the runner's own server, which sets the
same two headers.

The shared-memory check is the shared-memory spike's consumer (`../shared-memory/web/threads.js`, `worker.js`,
`rust/shared`), unchanged, copied into `dist/` by `build.mjs`: the page writes 20,000 entity matrices a frame into a
shared `WebAssembly.Memory` while a Worker culls them with a Rust module that imports that memory, then again in
TypeScript; the two must agree on what was visible.

### The idle check

The runner samples the machine with `tools/render-core-proof/idle.mjs` before it builds and before every run: it
warns at 1.0 busy cores and refuses at 2.0 (exit 3). `--allow-busy` runs anyway; a run whose sample was not "ok" is
marked `underLoad` in its file, and the report says "under load, not a timing".

## Results

The runner's own tables, from the result files in `results/` (`run.mjs --report`). "drew" is the worker's animation
frames in which a frame was drawn; "done" is GPU completions.

### Under Tauri's WebView2: five runs, load 1.5 refresh periods (session `tauri-2026-12-24T09-43-40`)

**Under load, not a timing:** the machine was busy while these ran (the idle check's readings are in the first table).

| run |   first | isolated | shared memory |   surface | refresh ms |         load by | GPU ms | = periods | GPU after ms | = periods | frame alone ms | after ms | busy cores |        engine |
| --- | ------: | -------: | ------------: | --------: | ---------: | --------------: | -----: | --------: | -----------: | --------: | -------------: | -------: | ---------: | ------------: |
| 1   | unpaced |     true |        agrees | 3440x1369 |      20.00 | timestamp-query |  30.25 |      1.51 |        31.16 |      1.56 |          28.05 |    27.34 |       1.72 | Edg/159.0.0.0 |
| 2   |   paced |     true |        agrees | 3440x1369 |      20.01 | timestamp-query |  29.95 |      1.50 |        30.47 |      1.52 |          25.54 |    29.13 |       1.56 | Edg/159.0.0.0 |
| 3   | unpaced |     true |        agrees | 3440x1369 |      20.00 | timestamp-query |  30.57 |      1.53 |        31.03 |      1.55 |          29.43 |    29.13 |       0.51 | Edg/159.0.0.0 |
| 4   |   paced |     true |        agrees | 3440x1369 |      20.00 | timestamp-query |  30.57 |      1.53 |        28.18 |      1.41 |          27.27 |    25.86 |       0.34 | Edg/159.0.0.0 |
| 5   | unpaced |     true |        agrees | 3440x1369 |      20.00 | timestamp-query |  29.39 |      1.47 |        29.82 |      1.49 |          26.72 |    30.26 |       1.65 | Edg/159.0.0.0 |

Frame intervals, the worker's animation frames that drew (ms), 5 runs pooled:

| mode    | runs | intervals | frames/s |   p50 |   p99 |  p99.9 |    max | time in > 2 x median | in > 2 x median + half a refresh |
| ------- | ---: | --------: | -------: | ----: | ----: | -----: | -----: | -------------------: | -------------------------------: |
| unpaced |    5 |      4466 |    32.28 | 20.07 | 80.07 | 100.06 | 100.09 |              25.36 % |                          21.58 % |
| paced   |    5 |      4436 |    32.51 | 39.96 | 40.17 |  40.40 |  80.07 |               0.06 % |                           0.00 % |

Frame intervals, GPU completions (ms), 5 runs pooled:

| mode    | runs | intervals | frames/s |   p50 |   p99 |  p99.9 |    max | time in > 2 x median | in > 2 x median + half a refresh |
| ------- | ---: | --------: | -------: | ----: | ----: | -----: | -----: | -------------------: | -------------------------------: |
| unpaced |    5 |      4466 |    32.37 | 30.17 | 99.86 | 102.33 | 124.68 |              29.09 % |                          14.50 % |
| paced   |    5 |      4436 |    32.50 | 30.84 | 34.39 |  38.99 |  90.00 |               0.07 % |                           0.07 % |

Each run: the intervals of the animation frames that drew and of the GPU completions, and what the pacing did: the worker's animation frames, those in which a frame was held back, the most frames in flight, and how old the page's stamp was when its frame started and when the GPU finished it (ms):

| run |    mode | intervals | frames/s | drew p50 |   p99 |    max | > 2 x median | done p50 |    p99 |    max | ticks | held | in flight | stamp age p50 | asked to done p50 |    p99 |
| --- | ------: | --------: | -------: | -------: | ----: | -----: | -----------: | -------: | -----: | -----: | ----: | ---: | --------: | ------------: | ----------------: | -----: |
| 1   | unpaced |       880 |    32.01 |    20.08 | 80.06 | 100.07 |      22.74 % |    39.44 |  80.59 | 100.81 |   973 |    0 |         7 |         20.18 |            160.70 | 221.35 |
| 1   |   paced |       870 |    31.90 |    39.97 | 40.14 |  40.22 |       0.00 % |    31.23 |  33.97 |  35.25 |  1505 |  542 |         2 |         20.01 |             72.56 |  83.63 |
| 2   | unpaced |       895 |    32.07 |    20.11 | 80.09 | 100.05 |      22.81 % |    19.16 | 100.43 | 120.26 |   988 |    0 |        10 |         19.98 |            290.18 | 341.58 |
| 2   |   paced |       873 |    32.06 |    39.97 | 40.17 |  40.40 |       0.00 % |    31.11 |  33.90 |  56.53 |  1504 |  538 |         2 |         20.02 |             72.32 |  82.96 |
| 3   | unpaced |       880 |    31.64 |    20.15 | 80.17 | 100.05 |      32.59 % |    19.02 | 100.44 | 120.23 |   973 |    0 |        10 |         20.02 |            282.03 | 361.26 |
| 3   |   paced |       869 |    31.94 |    39.97 | 40.11 |  40.26 |       0.00 % |    31.27 |  34.24 |  36.06 |  1504 |  542 |         2 |         20.02 |             72.61 |  83.22 |
| 4   | unpaced |       910 |    32.89 |    20.05 | 80.06 | 100.09 |      27.20 % |    20.33 |  80.96 | 100.82 |  1003 |    0 |         7 |         20.30 |            159.98 | 320.97 |
| 4   |   paced |       925 |    33.72 |    20.10 | 40.21 |  80.07 |       2.50 % |    29.30 |  35.64 |  90.00 |  1504 |  486 |         2 |         19.98 |             69.38 |  85.90 |
| 5   | unpaced |       901 |    32.78 |    20.07 | 60.40 | 100.06 |      19.91 % |    30.93 |  62.76 | 124.68 |   994 |    0 |         7 |         20.21 |            141.24 | 221.48 |
| 5   |   paced |       899 |    32.90 |    39.95 | 40.11 |  40.17 |       0.00 % |    30.28 |  34.47 |  36.52 |  1506 |  514 |         2 |         20.02 |             70.69 |  81.48 |

The page thread's own animation frames while each mode's blocks ran (ms):

| mode    | intervals | frames/s |   p50 |   p99 | p99.9 |    max | time in > 2 x median |
| ------- | --------: | -------: | ----: | ----: | ----: | -----: | -------------------: |
| unpaced |      6056 |    40.30 | 20.01 | 79.63 | 80.49 | 120.09 |              26.74 % |
| paced   |      7495 |    49.98 | 20.00 | 20.43 | 20.85 |  21.23 |               0.00 % |

Latency phases (a light load): the age of the page's newest stamp when the worker starts the frame that draws it, and how many stamps behind the newest the page's read-back of the canvas was. "tick": a frame at every animation frame of the worker; "stamp": a frame as soon as a stamp arrives:

| run | frame at | frames | age p50 ms | age p99 ms | age max ms | refresh ms | stamps drawn twice | skipped | read-backs | lag 0 | lag 1 | lag 2 | lag > 2 | unreadable |
| --- | -------: | -----: | ---------: | ---------: | ---------: | ---------: | -----------------: | ------: | ---------: | ----: | ----: | ----: | ------: | ---------: |
| 1   |     tick |    240 |      18.53 |      20.14 |      20.21 |      20.00 |                  0 |       0 |        240 |    63 |   177 |     0 |       0 |          0 |
| 1   |    stamp |    240 |       0.04 |       0.17 |       0.17 |      20.00 |                  0 |       0 |        240 |    78 |   162 |     0 |       0 |          0 |
| 2   |     tick |    240 |      18.73 |      19.13 |      19.87 |      20.01 |                  0 |       0 |        240 |     7 |   233 |     0 |       0 |          0 |
| 2   |    stamp |    240 |       0.06 |       0.10 |       0.16 |      20.01 |                  0 |       0 |        240 |     7 |   233 |     0 |       0 |          0 |
| 3   |     tick |    240 |      18.91 |      20.16 |      20.59 |      20.00 |                  0 |       0 |        240 |    58 |   182 |     0 |       0 |          0 |
| 3   |    stamp |    240 |       0.05 |       0.15 |       0.17 |      20.00 |                  0 |       0 |        240 |    74 |   166 |     0 |       0 |          0 |
| 4   |     tick |    240 |      18.68 |      20.91 |      21.02 |      20.00 |                  0 |       0 |        240 |     0 |    77 |   163 |       0 |          0 |
| 4   |    stamp |    240 |       0.06 |       0.16 |       0.34 |      20.00 |                  0 |       0 |        240 |    72 |   168 |     0 |       0 |          0 |
| 5   |     tick |    240 |      18.73 |      19.20 |      19.35 |      20.00 |                  0 |       0 |        240 |     5 |   235 |     0 |       0 |          0 |
| 5   |    stamp |    240 |       0.07 |       0.10 |       0.12 |      20.00 |                  0 |       0 |        240 |     5 |   235 |     0 |       0 |          0 |

Resize and device loss (light frames, read back by the page): a configure at half the size, back at the first size, and the replacement of a destroyed device attached with the same canvas:

| run |      check |   surface | frames | presented | read-backs | lag max | unreadable |                    a frame on the lost device |
| --- | ---------: | --------: | -----: | --------: | ---------: | ------: | ---------: | --------------------------------------------: |
| 1   |    resized |  1720x684 |     60 |        60 |         60 |       2 |          0 |                                               |
| 1   |   restored | 3440x1369 |     60 |        60 |         60 |       2 |          0 |                                               |
| 1   | reattached | 3440x1369 |     60 |        60 |         60 |       2 |          0 | surface_acquire: the device refused with Lost |
| 2   |    resized |  1720x684 |     60 |        60 |         61 |       1 |          0 |                                               |
| 2   |   restored | 3440x1369 |     60 |        60 |         60 |       1 |          0 |                                               |
| 2   | reattached | 3440x1369 |     60 |        60 |         60 |       1 |          0 | surface_acquire: the device refused with Lost |
| 3   |    resized |  1720x684 |     60 |        60 |         61 |       1 |          0 |                                               |
| 3   |   restored | 3440x1369 |     60 |        60 |         61 |       1 |          0 |                                               |
| 3   | reattached | 3440x1369 |     60 |        60 |         60 |       1 |          0 | surface_acquire: the device refused with Lost |
| 4   |    resized |  1720x684 |     60 |        60 |         60 |       2 |          0 |                                               |
| 4   |   restored | 3440x1369 |     60 |        60 |         60 |       2 |          0 |                                               |
| 4   | reattached | 3440x1369 |     60 |        60 |         60 |       2 |          0 | surface_acquire: the device refused with Lost |
| 5   |    resized |  1720x684 |     60 |        60 |         60 |       2 |          0 |                                               |
| 5   |   restored | 3440x1369 |     60 |        60 |         61 |       2 |          0 |                                               |
| 5   | reattached | 3440x1369 |     60 |        60 |         60 |       2 |          0 | surface_acquire: the device refused with Lost |

### In Edge: five runs, load 1.5 refresh periods (session `msedge-2026-12-24T09-34-58`)

| run |   first | isolated | shared memory |   surface | refresh ms |         load by | GPU ms | = periods | GPU after ms | = periods | frame alone ms | after ms | busy cores |        engine |
| --- | ------: | -------: | ------------: | --------: | ---------: | --------------: | -----: | --------: | -----------: | --------: | -------------: | -------: | ---------: | ------------: |
| 1   | unpaced |     true |        agrees | 3432x1308 |      20.00 | timestamp-query |  31.65 |      1.58 |        32.18 |      1.61 |          30.83 |    26.46 |       0.40 | Edg/159.0.0.0 |
| 2   |   paced |     true |        agrees | 3432x1308 |      20.00 | timestamp-query |  29.95 |      1.50 |        30.47 |      1.52 |          26.56 |    29.19 |       0.92 | Edg/159.0.0.0 |
| 3   | unpaced |     true |        agrees | 3432x1308 |      20.01 | timestamp-query |  31.03 |      1.55 |        31.33 |      1.57 |          26.18 |    31.02 |       0.41 | Edg/159.0.0.0 |
| 4   |   paced |     true |        agrees | 3432x1308 |      20.00 | timestamp-query |  32.77 |      1.64 |        29.39 |      1.47 |          25.64 |    25.86 |       0.89 | Edg/159.0.0.0 |
| 5   | unpaced |     true |        agrees | 3432x1308 |      20.00 | timestamp-query |  29.00 |      1.45 |        29.62 |      1.48 |          26.36 |    26.68 |       0.98 | Edg/159.0.0.0 |

Frame intervals, the worker's animation frames that drew (ms), 5 runs pooled:

| mode    | runs | intervals | frames/s |   p50 |   p99 |  p99.9 |    max | time in > 2 x median | in > 2 x median + half a refresh |
| ------- | ---: | --------: | -------: | ----: | ----: | -----: | -----: | -------------------: | -------------------------------: |
| unpaced |    5 |      4462 |    32.30 | 20.21 | 80.09 | 100.10 | 139.86 |              25.90 % |                          23.03 % |
| paced   |    5 |      4395 |    32.27 | 39.97 | 40.11 |  40.28 |  60.06 |               0.00 % |                           0.00 % |

Frame intervals, GPU completions (ms), 5 runs pooled:

| mode    | runs | intervals | frames/s |   p50 |   p99 |  p99.9 |    max | time in > 2 x median | in > 2 x median + half a refresh |
| ------- | ---: | --------: | -------: | ----: | ----: | -----: | -----: | -------------------: | -------------------------------: |
| unpaced |    5 |      4462 |    32.44 | 34.17 | 90.54 | 120.28 | 126.85 |               9.14 % |                           9.09 % |
| paced   |    5 |      4395 |    32.26 | 30.97 | 34.30 |  41.47 |  44.83 |               0.00 % |                           0.00 % |

Each run: the intervals of the animation frames that drew and of the GPU completions, and what the pacing did: the worker's animation frames, those in which a frame was held back, the most frames in flight, and how old the page's stamp was when its frame started and when the GPU finished it (ms):

| run |    mode | intervals | frames/s | drew p50 |   p99 |    max | > 2 x median | done p50 |    p99 |    max | ticks | held | in flight | stamp age p50 | asked to done p50 |    p99 |
| --- | ------: | --------: | -------: | -------: | ----: | -----: | -----------: | -------: | -----: | -----: | ----: | ---: | --------: | ------------: | ----------------: | -----: |
| 1   | unpaced |       855 |    30.97 |    20.33 | 80.33 | 100.60 |      31.54 % |    39.13 |  96.14 | 101.44 |   948 |    0 |         7 |         19.75 |            171.64 | 241.45 |
| 1   |   paced |       838 |    30.87 |    39.99 | 40.09 |  40.13 |       0.00 % |    32.34 |  35.15 |  36.49 |  1504 |  573 |         2 |         20.02 |             74.90 |  85.55 |
| 2   | unpaced |       890 |    32.33 |    20.18 | 80.10 | 100.06 |      26.46 % |    39.26 |  81.09 | 101.54 |   983 |    0 |         7 |         19.82 |            160.89 | 240.69 |
| 2   |   paced |       884 |    32.44 |    39.96 | 40.13 |  60.06 |       0.00 % |    30.79 |  33.35 |  44.83 |  1505 |  528 |         2 |         20.01 |             71.45 |  83.01 |
| 3   | unpaced |       869 |    31.54 |    20.40 | 80.15 | 120.29 |      31.05 % |    38.28 |  92.09 | 126.85 |   962 |    0 |         8 |         19.75 |            169.00 | 242.05 |
| 3   |   paced |       857 |    31.50 |    39.99 | 40.10 |  40.51 |       0.00 % |    31.69 |  34.18 |  36.06 |  1505 |  555 |         2 |         20.02 |             73.63 |  83.68 |
| 4   | unpaced |       932 |    33.39 |    20.15 | 80.03 | 100.08 |      15.08 % |    19.16 | 100.10 | 120.86 |  1025 |    0 |        10 |         20.00 |            281.46 | 340.71 |
| 4   |   paced |       906 |    33.27 |    39.70 | 40.13 |  40.28 |       0.00 % |    30.08 |  32.63 |  42.43 |  1505 |  506 |         2 |         20.00 |             69.98 |  81.04 |
| 5   | unpaced |       916 |    33.28 |    20.07 | 61.54 | 139.86 |      27.25 % |    29.02 |  88.61 | 120.76 |  1009 |    0 |         7 |         19.98 |            152.40 | 222.26 |
| 5   |   paced |       910 |    33.25 |    39.61 | 40.11 |  40.17 |       0.00 % |    30.05 |  32.56 |  33.27 |  1505 |  502 |         2 |         20.01 |             69.84 |  80.34 |

The page thread's own animation frames while each mode's blocks ran (ms):

| mode    | intervals | frames/s |   p50 |   p99 | p99.9 |    max | time in > 2 x median |
| ------- | --------: | -------: | ----: | ----: | ----: | -----: | -------------------: |
| unpaced |      6334 |    42.18 | 20.01 | 60.31 | 80.94 | 120.01 |              21.95 % |
| paced   |      7496 |    49.98 | 20.00 | 20.32 | 20.73 |  20.96 |               0.00 % |

Latency phases (a light load): the age of the page's newest stamp when the worker starts the frame that draws it, and how many stamps behind the newest the page's read-back of the canvas was. "tick": a frame at every animation frame of the worker; "stamp": a frame as soon as a stamp arrives:

| run | frame at | frames | age p50 ms | age p99 ms | age max ms | refresh ms | stamps drawn twice | skipped | read-backs | lag 0 | lag 1 | lag 2 | lag > 2 | unreadable |
| --- | -------: | -----: | ---------: | ---------: | ---------: | ---------: | -----------------: | ------: | ---------: | ----: | ----: | ----: | ------: | ---------: |
| 1   |     tick |    240 |      19.02 |      20.75 |      21.59 |      20.00 |                  0 |       0 |        240 |     0 |    51 |   189 |       0 |          0 |
| 1   |    stamp |    240 |       0.04 |       0.14 |       0.16 |      20.00 |                  0 |       0 |        240 |    74 |   166 |     0 |       0 |          0 |
| 2   |     tick |    240 |      18.71 |      20.45 |      20.51 |      20.00 |                  0 |       0 |        241 |     0 |    64 |   177 |       0 |          0 |
| 2   |    stamp |    240 |       0.04 |       0.14 |       0.18 |      20.00 |                  0 |       0 |        240 |    67 |   173 |     0 |       0 |          0 |
| 3   |     tick |    240 |      18.70 |      20.50 |      20.94 |      20.01 |                  0 |       0 |        240 |     0 |    70 |   170 |       0 |          0 |
| 3   |    stamp |    240 |       0.04 |       0.17 |       0.21 |      20.01 |                  0 |       0 |        240 |    81 |   159 |     0 |       0 |          0 |
| 4   |     tick |    240 |      18.51 |      19.00 |      19.95 |      20.00 |                  0 |       0 |        240 |     4 |   236 |     0 |       0 |          0 |
| 4   |    stamp |    240 |       0.07 |       0.10 |       0.10 |      20.00 |                  0 |       0 |        240 |     4 |   236 |     0 |       0 |          0 |
| 5   |     tick |    240 |      18.75 |      20.74 |      21.38 |      20.00 |                  0 |       0 |        240 |     0 |    65 |   175 |       0 |          0 |
| 5   |    stamp |    240 |       0.06 |       0.09 |       0.10 |      20.00 |                  0 |       0 |        240 |    45 |   195 |     0 |       0 |          0 |

Resize and device loss (light frames, read back by the page): a configure at half the size, back at the first size, and the replacement of a destroyed device attached with the same canvas:

| run |      check |   surface | frames | presented | read-backs | lag max | unreadable |                    a frame on the lost device |
| --- | ---------: | --------: | -----: | --------: | ---------: | ------: | ---------: | --------------------------------------------: |
| 1   |    resized |  1716x654 |     60 |        60 |         60 |       2 |          0 |                                               |
| 1   |   restored | 3432x1308 |     60 |        60 |         60 |       2 |          0 |                                               |
| 1   | reattached | 3432x1308 |     60 |        60 |         61 |       2 |          0 | surface_acquire: the device refused with Lost |
| 2   |    resized |  1716x654 |     60 |        60 |         60 |       2 |          0 |                                               |
| 2   |   restored | 3432x1308 |     60 |        60 |         61 |       2 |          0 |                                               |
| 2   | reattached | 3432x1308 |     60 |        60 |         60 |       2 |          0 | surface_acquire: the device refused with Lost |
| 3   |    resized |  1716x654 |     60 |        60 |         60 |       2 |          0 |                                               |
| 3   |   restored | 3432x1308 |     60 |        60 |         60 |       2 |          0 |                                               |
| 3   | reattached | 3432x1308 |     60 |        60 |         60 |       2 |          0 | surface_acquire: the device refused with Lost |
| 4   |    resized |  1716x654 |     60 |        60 |         60 |       1 |          0 |                                               |
| 4   |   restored | 3432x1308 |     60 |        60 |         60 |       1 |          0 |                                               |
| 4   | reattached | 3432x1308 |     60 |        60 |         60 |       1 |          0 | surface_acquire: the device refused with Lost |
| 5   |    resized |  1716x654 |     60 |        60 |         61 |       2 |          0 |                                               |
| 5   |   restored | 3432x1308 |     60 |        60 |         60 |       2 |          0 |                                               |
| 5   | reattached | 3432x1308 |     60 |        60 |         60 |       2 |          0 | surface_acquire: the device refused with Lost |

### Other loads, and the eager mode (under Tauri, two runs each)

Intervals of the worker's animation frames that drew (ms). Sessions `tauri-2026-12-24T09-53-00` (load 1.2),
`tauri-2026-12-24T09-56-19` (load 2.5) and `tauri-2026-12-24T09-59-42` (`--mode all`); the idle check read 0.8 to
4.6 busy cores before these runs.

| load (GPU ms) | mode | intervals | frames/s | p50 | p99 | p99.9 | max | time in > 2 x median | in > 2 x median + half a refresh | asked to done p50 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1.2 (25.7) | unpaced | 2095 | 37.64 | 20.10 | 60.11 | 79.82 | 80.88 | 13.72 % | 7.17 % | 120 |
| 1.2 (25.7) | paced | 2072 | 37.56 | 20.02 | 40.11 | 40.18 | 40.62 | 15.48 % | 0.00 % | 63 |
| 2.5 (50.3) | unpaced | 1013 | 19.42 | 40.04 | 159.79 | 160.10 | 179.62 | 42.93 % | 41.08 % | 309 to 321 |
| 2.5 (50.3) | paced | 990 | 19.43 | 59.83 | 60.41 | 60.70 | 60.70 | 0.00 % | 0.00 % | 113 |
| 1.5 (30.6) | unpaced | 1798 | 32.55 | 20.07 | 80.01 | 100.04 | 100.30 | 27.52 % | 24.82 % | 161 to 180 |
| 1.5 (30.6) | paced | 1778 | 32.55 | 39.95 | 40.16 | 60.06 | 80.05 | 0.15 % | 0.00 % | 71 to 72 |
| 1.5 (30.6) | eager | 1779 | 32.49 | 39.96 | 40.15 | 40.22 | 40.23 | 0.00 % | 0.00 % | 72 to 73 |

The paced row at load 1.2 is the edge "twice the median" sits on: its median is one refresh period (20.02 ms), so
its ordinary two-period intervals (40.1 ms) count as "over twice the median" and read 15 %, though no interval was
longer than 40.62 ms. `node spikes/render-core/worker/run.mjs --report tauri-2026-12-24T09-5` prints these sessions'
full tables.

## What is not proved

- **What the eye sees.** Tearing, visible stutter and judder of the moving bar need a person at the screen (or a
  camera). Nothing here measures when a frame reached the glass: a worker has no presentation feedback for a WebGPU
  canvas. The interval series are the browser's animation frames and the GPU's completions.
- **Latency to the glass.** The stamp's age shows when the worker *starts* the frame. How the browser's compositor
  schedules a worker's canvas against the page's own frame, and the desktop compositor after it, is not seen.
- **The core's own passes.** `passes::execute` is a stub until P7b; the load is the proof's pass. The frame's CPU
  side in the worker (`callMs` in the result files) is therefore close to nothing.
- **The product module on a canvas.** `device_attach_web` with a canvas makes the surface (tested in Node with
  stand-ins), but the product has no export to configure it, so the product module was not run on this page.
- **Fullscreen.** The window is maximised, not fullscreen: the desktop compositor is in the path. Exclusive or
  borderless fullscreen (independent flip) may pace differently.
- **Other machines.** One GPU (Radeon 8060S), one display (50 Hz), Windows 11, Edge and WebView2 of one version. No
  Android WebView, no WebKit.
- **A release build of the shell.** The Tauri app is a debug build; the WebView2 and the page are the same either
  way, and the shell does nothing while the page runs.
- **Loss with frames in flight, and a surface lost on its own.** The device is destroyed between frames. `SurfaceLost`
  and `SurfaceOutdated` never came back from a real browser here; the module's answer to them (configure again) ran
  only in the null backend's tests.
- **The packets**: part B, below.

## Where the design did not fit

- **Resize in the product has no export.** The device interface has `surface_configure`, and this page uses it; the
  product module (`render-wasm`) has nothing that gives the core the canvas's size (`api-and-models.md` section 5.1
  has `device_attach_web(device, queue, canvas)` and nothing after it for the surface). It needs one export, or a
  size in the frame's settings. `render-wasm/src/lib.rs` was another task's during this one, so it was not added.
- **`architecture.md` section 9 has no row for a resize or a lost surface.** What was built: a resize is
  `surface_configure` again (a frame under way is given up); `SurfaceOutdated` from `surface_acquire` means configure
  and draw the next frame; `SurfaceLost` means destroy, create on the same canvas, configure; `NoFrame` means skip
  the frame; a lost device is replaced by the host attaching the new one with the same canvas (run on a real device
  here, see the last table).
- **`FrameDone` and "frames in flight" are not in the device interface.** The pacing wait is the worker's own
  `GPUQueue.onSubmittedWorkDone` on the device it made. For the core to pace itself the backend has to turn wgpu's
  `Queue::on_submitted_work_done` into the design's record; the proof says what that buys, not how the core gets it.
- **A frame is one task.** A browser takes a canvas's texture back when the task that asked for it ends, so
  `surface_acquire`, the passes, `submit` and `frame_end` happen in one call, and a pacing wait can only sit between
  frames. On the web `frame_end`'s present is a mark: the browser shows the frame after the task, at its own time.
- **A browser's canvas has one present mode.** `PresentMode::Mailbox` and `Immediate` are refused as `Unsupported`,
  and a surface is opaque.
- **A frame at the worker's animation frame is always one stamp behind.** The worker's animation frame runs about a
  millisecond before the page's stamp for the same refresh arrives, so it draws the stamp before it: 18.7 ms old of
  a 20 ms refresh, every frame. That is inside "at most one frame", but it is the whole frame every time. Drawing
  when the stamp arrives (the second latency phase) draws it 0.05 ms old. Which of the two the product does is a
  design choice the plan does not make.
- **wgpu's attach makes a canvas of its own.** The fork probes at every attach whether a canvas can be `rgba16float`
  by configuring a throwaway 1 x 1 `OffscreenCanvas`. Found because a stand-in `OffscreenCanvas` in the Node test
  made the attach hang: an exception inside wgpu's request leaves `device_attach_web`'s promise unsettled for ever.
  The stand-in was fixed; the hang on an exception is wgpu's and is worth knowing about.
- **An attach with something that is not a canvas** now answers `BadArgument` (it answered `NotImplemented` for
  any canvas argument before).
- **"Twice the median" sits on an edge** for intervals that are whole refresh periods (see Method, Pacing).
- **The GPU slows under a lasting load** (see Method): a gate's numbers must come from a soaked GPU, and a run on a
  machine whose CPU is busy shares the GPU's power budget on this processor.

## Run it

Needs: Node 22 or newer with the repository's `node_modules`; the Rust toolchain `npm run build:render` needs
(wasm32 target, `wasm-bindgen-cli` 0.2.130); for the Tauri arm, what `npm run tauri:build` needs; Edge, and the
WebView2 runtime. From the repository root:

```
node spikes/render-core/worker/run.mjs                    # 5 runs under Tauri's WebView2
node spikes/render-core/worker/run.mjs --browser msedge   # 5 runs in Edge
node spikes/render-core/worker/run.mjs --report           # the tables again, from results/
```

About 100 s a run (the set-up phases, 60 s of blocks, the checks, the launch), so about 9 minutes for five; part B's
packet phase, which is now the last phase of every run, adds about 30 s a run (`--packets 0` leaves it out). The
first Tauri build adds the shell's compile (a minute and a half here with the dependencies already downloaded;
4.1 GB in `src-tauri/target`, which this task deleted from its worktree when it was done) and later ones a few
seconds.

- `--runs N` (5), `--mode paced|unpaced|both|all` (both; `all` adds "eager"), `--load X` (1.5 refresh periods),
  `--blocks N` (3 a mode), `--block-seconds S` (10), `--in-flight N` (2), `--skip-build`, `--allow-busy`,
  `--no-idle-check`, `--idle-warn X`, `--idle-refuse X`, `--port N`, `--debug-port N`; and part B's `--packets N`,
  `--packet-rows A,B,C` and `--only-packets` ("Run it (part B)" below).
- One result file a run in `results/` (`<host>-<time>-run<N>.json`, raw per-frame times included), then the tables on
  the console. The files of the runs reported above are committed.
- Both hosts are started with `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding` and
  `--disable-background-timer-throttling` (for WebView2 through `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`): without
  them a window that another program covers stops getting animation frames and the run never ends. Leave the
  window alone and uncovered all the same; a result records how often the page was hidden.
- By hand: `node spikes/render-core/worker/build.mjs`, serve `dist/` with the two headers, open `index.html` and
  follow its link; or build the Tauri app as above and run `src-tauri/target/debug/myco.exe`.
- The page's parameters are in the head of `web/page.js`.

Files: `proof/` (the module: `src/lib.rs`, `src/load.wgsl`), `web/` (`index.html`, `page.js`, `worker.js`,
`stats.js`, and part B's `packets.js`), `shared-core/` (part B), `build.mjs` (makes `dist/`, not committed),
`run.mjs`, `results/`.

## Part B: the worker transport's packets (T2), and T1 beside them

### Result (part B)

**2026-12-24, on the reference machine** (as part A: Radeon 8060S, Windows 11, a 50 Hz display, WebView2 and Edge
159), five runs in each host, 600 measured frames a configuration after 30 of warm-up: 3,000 frames a number.

**Every number here is under load, not a timing.** Two other tasks were compiling on the machine while these ran:
the idle check read 0.35 to 8.5 busy cores before the runs under Tauri and 1.1 to 5.3 before the runs in Edge
(1.0 is its warning line), and a reading before a run says little about the two minutes after it. They are
functional checks and a first reading; the commands for the idle rerun are in "Run it (part B)".

- **The transport works, in both hosts.** The page's core (the product module) packs, the worker's core applies and
  plans. In every one of 3,950 checked frames the worker's checksum of `world` equalled the page's; every packet was
  applied (31,750), every plan read exactly the rows the page wrote, no write was refused on either side, and the
  page never had to skip a frame for the worker. The worker went on presenting at the display's rate.
- **The page's cost of a 10,000-row packet: 0.145 ms at the median in both hosts** (`packet_pack` 0.08, the copy out
  of the module's memory 0.02, the `postMessage` 0.035 to 0.04), for 710,664 bytes. **0.3 ms holds at the median with
  half to spare; it did not hold at p99 on this busy machine:** 0.39 ms under Tauri and 0.47 ms in Edge (longest
  0.72 and 0.60), with 4.6 % of the frames under Tauri over 0.3 ms. Run by run under Tauri the median was 0.14 to
  0.15 ms and p99 0.29 to 0.58 ms. Whether p99 holds is the idle rerun's to say; the median leaves room for it.
- **Where the time goes:** the pack is about 60 % of the packet's cost (a gather of 64 bytes a row, 8 ns a row), the
  post a quarter (it does not grow with the packet: 0.035 to 0.05 ms from 72 KB to 7.1 MB), the copy the rest. At
  100,000 rows the packet costs 0.72 to 0.73 ms (7.1 MB); at 1,000 rows 0.07 ms, most of it the post.
- **The writes cost more than the packet.** 10,000 matrices through the generated views are 0.185 ms at the median
  (0.36 to 0.45 ms in a shuffled order), in either transport. Writes and packet together are 0.33 ms at 10,000 rows.
- **The worker's side** of a 10,000-row packet: 0.025 ms to copy it in, 0.04 ms `frame_begin`, **0.11 ms
  `packet_apply`**, 0.035 ms `plan` (the proof's plan has nothing to cull).
- **T1 beside it** (the same loop into a core on a shared memory, cross-origin isolated, both hosts): the page's
  cost is the writes and the post of the stamp, 0.205 to 0.21 ms at 10,000 rows against T2's 0.33. **What T1 saves
  the page is the packet: 0.12 to 0.13 ms a frame at 10,000 rows**, and on the worker the apply (0.11 ms) and the
  copy. Writing into a shared memory costs what writing into the page's own does. T1 here is the core alone and a
  handoff by message; see "What part B does not prove".

### Method (part B)

**What it asks.** The design's worker transport T2: the page thread writes its rows into a core of its own and sends
the worker one packet a frame; the worker's core applies it and plans. The acceptance is the page's cost of that
packet: at most 0.3 ms at 10,000 changed rows a frame.

**The page** (`web/packets.js`) holds an instance of the **product's render module** as it is committed
(`src/engine/render/core/wasm/`, copied into `dist/core/` with the generated layouts), not a proof module. It calls
`core_init`, and every frame `frame_begin` with capacities for the largest row count (drawables, `log_rows` and an
arena of the size `packet_pack`'s rule gives). It fills the table first, 4,096 created rows a frame, each frame's
packet applied before the next. Then, for each configuration, 30 frames of warm-up and N measured frames, one in
each animation frame of the page:

1. `frame_begin` on the page's core (timed, reported apart: any transport has it).
2. **The writes** (timed): N drawables' world matrices through the generated views (`makeViews`), with the loop of
   the product's `MeshWriter.setWorld` copied into the page: the handle's generation check, 16 floats, the dirty byte
   (`TRANSFORM`), the log. The values change every frame; computing them is outside the timed part.
3. **`packet_pack`** (timed) into the page core's frame arena.
4. **The copy** (timed) of the packet's bytes out of the module's memory into an `ArrayBuffer`.
5. **The `postMessage`** (timed) of that buffer, transferred, with the frame's stamp (id and time).

"The page's cost of a packet" in the tables is 3 + 4 + 5, summed frame by frame. Times are `performance.now()`
differences; in these hosts, cross-origin isolated, the clock steps 5 microseconds.

**Buffers.** A WebAssembly memory cannot be transferred, so the packet is copied once into a buffer the page owns.
The buffers are pooled: the worker sends each back (transferred) with its answer, and the page takes one from the
pool for the next packet, making a new one only when the pool is empty or its buffer is too short. A session here
made two (the first, and a longer one for the 100,000-row packets), because the worker answered every packet before
the page's next frame. The page lets the worker hold three unanswered packets and then skips an animation frame
(counted: "page frames skipped").

**The worker** (`web/worker.js`, `applyPacket`) handles a packet when it arrives, each a whole frame of its core, in
four timed steps: the copy into the proof module's memory, `frame_begin` with the packet's own `Capacities` and
`FrameSettings`, `packet_apply`, `plan`. It answers with the times, how many drawable rows its plan read as written,
and for every eighth frame a checksum of rows 1 to N of its `world` column. Meanwhile it goes on presenting: a light
frame at every animation frame, with the newest packet's stamp drawn in it. Once a packet has arrived the proof
module's `frame` begins no frame of its own.

**The checks.** The page computes the same checksum over its own `world` right after its writes and compares
(the matrices change every frame, so a packet that was not applied, or was applied to other rows, does not match).
Every frame the plan's count of written rows must be N, every packet must be applied, and neither side may count a
stale write.

**Configurations.** 1,000, 10,000 and 100,000 rows a frame, in ascending row order, group `TRANSFORM`; and beside
the 10,000: the rows in a fixed shuffled order (the cache-unfriendly case), and with `flags` written too (groups
`TRANSFORM` and `FLAGS`, so the packet carries a second column). Every row of a frame has the same mask, which is the
packer's one-section path.

**T1 as measured.** Where the page is cross-origin isolated, the same configurations run again with no packet: the
worker makes a shared `WebAssembly.Memory`, instantiates **the render core alone** on it (`shared-core/`: `frame_begin`
and `plan`, no device, no `wasm-bindgen`), takes the handles, and sends the page the memory and the addresses of the
drawables' columns and log. The page writes through the same loop, now into views of the shared memory, and posts
the frame's stamp; the worker runs `plan`, then the next `frame_begin`, and answers with the same checks. The page
writes a frame only when the worker has answered the one before, so that its writes fall between a `frame_begin` and
a `plan` as on one thread. That handoff by message is the proof's, not the design's (see below).

### Results (part B)

The runner's tables (`run.mjs --report`), every run's frames of a configuration pooled; times in milliseconds. The
result files are in `results/`. The whole proof (part A's phases, then the packet phase in its short form) also
ran once in each host after the change, without a failure: sessions `tauri-2026-12-24T11-20-36` and
`msedge-2026-12-24T11-24-39`.

#### Under Tauri's WebView2: five runs, 600 measured frames a configuration (session `tauri-2026-12-24T11-27-02`)

**T2, the packets: 5 runs pooled.**

| run | isolated | refresh ms | packets | frames the worker drew | buffers made | stale writes (worker) | busy cores |        engine |
| --- | -------: | ---------: | ------: | ---------------------: | -----------: | --------------------: | ---------: | ------------: |
| 1   |     true |      20.01 |    3175 |                   6328 |            2 |                     0 |       8.53 | Edg/159.0.0.0 |
| 2   |     true |      20.00 |    3175 |                   6328 |            2 |                     0 |       0.36 | Edg/159.0.0.0 |
| 3   |     true |      20.00 |    3175 |                   6327 |            2 |                     0 |       2.12 | Edg/159.0.0.0 |
| 4   |     true |      20.00 |    3175 |                   6327 |            2 |                     0 |       0.35 | Edg/159.0.0.0 |
| 5   |     true |      20.00 |    3175 |                   6327 |            2 |                     0 |       0.42 | Edg/159.0.0.0 |

The page's cost of a packet (ms): `packet_pack`, the copy out of the module's memory, the `postMessage`; and their sum, frame by frame, which is what the acceptance of 0.3 ms at 10,000 rows is about. The writes are beside it: they are the same in any transport.

| rows a frame |     order |          groups | frames |   bytes | pack p50 |   p99 |   max | copy p50 |   p99 |   max | post p50 |   p99 |   max | packet p50 |   p99 |   max | writes p50 |   p99 |   max | writes + packet p50 |   p99 |   max |
| ------------ | --------: | --------------: | -----: | ------: | -------: | ----: | ----: | -------: | ----: | ----: | -------: | ----: | ----: | ---------: | ----: | ----: | ---------: | ----: | ----: | ------------------: | ----: | ----: |
| 1000         | ascending |       TRANSFORM |   3000 |   71664 |    0.015 | 0.050 | 0.455 |    0.005 | 0.025 | 0.380 |    0.040 | 0.170 | 0.500 |      0.065 | 0.240 | 0.535 |      0.025 | 0.065 | 0.475 |               0.090 | 0.285 | 0.560 |
| 10000        | ascending |       TRANSFORM |   3000 |  710664 |    0.085 | 0.195 | 0.640 |    0.020 | 0.075 | 0.305 |    0.035 | 0.135 | 0.295 |      0.145 | 0.390 | 0.720 |      0.185 | 0.270 | 0.650 |               0.335 | 0.700 | 0.910 |
| 100000       | ascending |       TRANSFORM |   3000 | 7100664 |    0.495 | 1.010 | 1.555 |    0.180 | 0.600 | 0.960 |    0.050 | 0.080 | 0.170 |      0.730 | 1.565 | 2.395 |      1.385 | 1.975 | 2.440 |               2.115 | 3.215 | 3.805 |
| 10000        |  shuffled |       TRANSFORM |   3000 |  710664 |    0.085 | 0.405 | 0.575 |    0.020 | 0.070 | 0.135 |    0.035 | 0.105 | 0.405 |      0.140 | 0.490 | 0.660 |      0.360 | 1.355 | 1.560 |               0.515 | 1.650 | 1.910 |
| 10000        | ascending | TRANSFORM+FLAGS |   3000 |  900664 |    0.120 | 0.265 | 0.610 |    0.025 | 0.085 | 0.220 |    0.040 | 0.115 | 0.315 |      0.190 | 0.440 | 0.715 |      0.205 | 0.315 | 0.650 |               0.390 | 0.710 | 1.040 |

The worker's side of the same packets (ms): the copy into its module's memory, `frame_begin` with the packet's records, `packet_apply`, `plan`; and the page's own `frame_begin`:

| rows a frame |     order |          groups | copy in p50 |   p99 |   max | frame_begin p50 |   p99 |   max | apply p50 |   p99 |   max | plan p50 |   p99 |   max | page frame_begin p50 |   p99 |   max |
| ------------ | --------: | --------------: | ----------: | ----: | ----: | --------------: | ----: | ----: | --------: | ----: | ----: | -------: | ----: | ----: | -------------------: | ----: | ----: |
| 1000         | ascending |       TRANSFORM |       0.010 | 0.040 | 0.195 |           0.010 | 0.055 | 0.180 |     0.015 | 0.055 | 0.255 |    0.010 | 0.045 | 0.925 |                0.015 | 0.055 | 0.140 |
| 10000        | ascending |       TRANSFORM |       0.025 | 0.095 | 0.335 |           0.040 | 0.410 | 0.505 |     0.110 | 0.160 | 0.240 |    0.035 | 0.060 | 0.220 |                0.010 | 0.045 | 0.715 |
| 100000       | ascending |       TRANSFORM |       0.265 | 0.385 | 1.105 |           0.390 | 0.520 | 1.095 |     0.870 | 1.340 | 1.535 |    0.200 | 0.325 | 0.495 |                0.015 | 0.040 | 0.140 |
| 10000        |  shuffled |       TRANSFORM |       0.025 | 0.075 | 0.170 |           0.135 | 0.535 | 0.695 |     0.120 | 0.240 | 0.380 |    0.035 | 0.070 | 0.145 |                0.010 | 0.040 | 0.395 |
| 10000        | ascending | TRANSFORM+FLAGS |       0.030 | 0.090 | 0.210 |           0.040 | 0.340 | 0.455 |     0.135 | 0.210 | 0.330 |    0.035 | 0.065 | 0.135 |                0.010 | 0.040 | 0.525 |

Checks: frames whose `world` checksum the worker returned and that matched the page's; packets not applied; frames in which the worker's plan read another number of rows than the page wrote; writes refused for a stale handle; animation frames the page skipped because the worker held 3 unanswered packets; whether a configuration's packets were all the same length:

| rows a frame |     order |          groups | checked | matched | not applied | other row count | stale (page) | stale (worker) | page frames skipped | same length |
| ------------ | --------: | --------------: | ------: | ------: | ----------: | --------------: | -----------: | -------------: | ------------------: | ----------: |
| 1000         | ascending |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |        true |
| 10000        | ascending |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |        true |
| 100000       | ascending |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |        true |
| 10000        |  shuffled |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |        true |
| 10000        | ascending | TRANSFORM+FLAGS |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |        true |

**T1 beside it: the same rows written in place in a core on a shared memory.**

The page's cost (ms) is the writes and the post of the frame's stamp: there is no packet. The worker's is `plan` and the next `frame_begin`. The page wrote a frame only when the worker had answered the one before (README, "T1 as measured"); the last column counts the animation frames it skipped for that.

| rows a frame |     order |          groups | frames | writes p50 |   p99 |   max | post p50 |   p99 |   max | writes + post p50 |   p99 |   max | worker plan p50 |   p99 |   max | worker frame_begin p50 |   p99 |   max |
| ------------ | --------: | --------------: | -----: | ---------: | ----: | ----: | -------: | ----: | ----: | ----------------: | ----: | ----: | --------------: | ----: | ----: | ---------------------: | ----: | ----: |
| 1000         | ascending |       TRANSFORM |   3000 |      0.025 | 0.045 | 0.185 |    0.020 | 0.075 | 0.475 |             0.045 | 0.115 | 0.510 |           0.010 | 0.030 | 0.190 |                  0.010 | 0.045 | 0.185 |
| 10000        | ascending |       TRANSFORM |   3000 |      0.185 | 0.260 | 0.545 |    0.020 | 0.085 | 0.285 |             0.205 | 0.300 | 0.565 |           0.040 | 0.100 | 0.310 |                  0.030 | 0.310 | 0.670 |
| 100000       | ascending |       TRANSFORM |   3000 |      1.400 | 1.970 | 3.095 |    0.025 | 0.065 | 0.210 |             1.420 | 2.000 | 3.120 |           0.210 | 0.435 | 0.815 |                  0.240 | 0.560 | 1.075 |
| 10000        |  shuffled |       TRANSFORM |   3000 |      0.345 | 1.350 | 1.505 |    0.020 | 0.110 | 0.305 |             0.370 | 1.410 | 1.555 |           0.040 | 0.075 | 0.340 |                  0.085 | 0.265 | 0.500 |
| 10000        | ascending | TRANSFORM+FLAGS |   3000 |      0.200 | 0.295 | 0.660 |    0.020 | 0.080 | 0.335 |             0.220 | 0.345 | 0.690 |           0.035 | 0.085 | 0.360 |                  0.030 | 0.310 | 0.470 |

| rows a frame |     order |          groups | checked | matched | not applied | other row count | stale (page) | stale (worker) | page frames skipped |
| ------------ | --------: | --------------: | ------: | ------: | ----------: | --------------: | -----------: | -------------: | ------------------: |
| 1000         | ascending |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |
| 10000        | ascending |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |
| 100000       | ascending |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |
| 10000        |  shuffled |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |
| 10000        | ascending | TRANSFORM+FLAGS |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |

#### In Edge: five runs, 600 measured frames a configuration (session `msedge-2026-12-24T11-39-06`)

**T2, the packets: 5 runs pooled.**

| run | isolated | refresh ms | packets | frames the worker drew | buffers made | stale writes (worker) | busy cores |        engine |
| --- | -------: | ---------: | ------: | ---------------------: | -----------: | --------------------: | ---------: | ------------: |
| 1   |     true |      20.00 |    3175 |                   6327 |            2 |                     0 |       1.12 | Edg/159.0.0.0 |
| 2   |     true |      20.00 |    3175 |                   6327 |            2 |                     0 |       4.48 | Edg/159.0.0.0 |
| 3   |     true |      20.01 |    3175 |                   6327 |            2 |                     0 |       2.19 | Edg/159.0.0.0 |
| 4   |     true |      20.00 |    3175 |                   6327 |            2 |                     0 |       5.27 | Edg/159.0.0.0 |
| 5   |     true |      20.00 |    3175 |                   6327 |            2 |                     0 |       2.36 | Edg/159.0.0.0 |

The page's cost of a packet (ms): `packet_pack`, the copy out of the module's memory, the `postMessage`; and their sum, frame by frame, which is what the acceptance of 0.3 ms at 10,000 rows is about. The writes are beside it: they are the same in any transport.

| rows a frame |     order |          groups | frames |   bytes | pack p50 |   p99 |   max | copy p50 |   p99 |   max | post p50 |   p99 |   max | packet p50 |   p99 |   max | writes p50 |   p99 |   max | writes + packet p50 |   p99 |   max |
| ------------ | --------: | --------------: | -----: | ------: | -------: | ----: | ----: | -------: | ----: | ----: | -------: | ----: | ----: | ---------: | ----: | ----: | ---------: | ----: | ----: | ------------------: | ----: | ----: |
| 1000         | ascending |       TRANSFORM |   3000 |   71664 |    0.020 | 0.045 | 0.115 |    0.005 | 0.025 | 0.040 |    0.050 | 0.125 | 0.195 |      0.075 | 0.190 | 0.250 |      0.025 | 0.060 | 0.315 |               0.100 | 0.230 | 0.510 |
| 10000        | ascending |       TRANSFORM |   3000 |  710664 |    0.080 | 0.390 | 0.530 |    0.020 | 0.070 | 0.110 |    0.040 | 0.115 | 0.185 |      0.145 | 0.470 | 0.595 |      0.185 | 0.265 | 0.485 |               0.330 | 0.680 | 0.790 |
| 100000       | ascending |       TRANSFORM |   3000 | 7100664 |    0.490 | 0.990 | 1.505 |    0.175 | 0.410 | 0.835 |    0.050 | 0.080 | 0.125 |      0.720 | 1.545 | 2.210 |      1.390 | 1.950 | 2.310 |               2.125 | 3.200 | 3.735 |
| 10000        |  shuffled |       TRANSFORM |   3000 |  710664 |    0.090 | 0.235 | 0.385 |    0.020 | 0.045 | 0.150 |    0.045 | 0.085 | 0.230 |      0.155 | 0.325 | 0.540 |      0.445 | 0.725 | 1.525 |               0.605 | 1.040 | 1.965 |
| 10000        | ascending | TRANSFORM+FLAGS |   3000 |  900664 |    0.120 | 0.220 | 0.565 |    0.030 | 0.075 | 0.130 |    0.045 | 0.100 | 0.225 |      0.190 | 0.410 | 0.640 |      0.205 | 0.305 | 0.745 |               0.395 | 0.685 | 0.985 |

The worker's side of the same packets (ms): the copy into its module's memory, `frame_begin` with the packet's records, `packet_apply`, `plan`; and the page's own `frame_begin`:

| rows a frame |     order |          groups | copy in p50 |   p99 |   max | frame_begin p50 |   p99 |   max | apply p50 |   p99 |   max | plan p50 |   p99 |   max | page frame_begin p50 |   p99 |   max |
| ------------ | --------: | --------------: | ----------: | ----: | ----: | --------------: | ----: | ----: | --------: | ----: | ----: | -------: | ----: | ----: | -------------------: | ----: | ----: |
| 1000         | ascending |       TRANSFORM |       0.010 | 0.035 | 0.195 |           0.010 | 0.045 | 0.270 |     0.015 | 0.055 | 0.205 |    0.010 | 0.035 | 0.930 |                0.020 | 0.060 | 0.165 |
| 10000        | ascending |       TRANSFORM |       0.025 | 0.080 | 0.305 |           0.045 | 0.380 | 0.505 |     0.110 | 0.170 | 0.230 |    0.035 | 0.065 | 0.135 |                0.015 | 0.045 | 0.530 |
| 100000       | ascending |       TRANSFORM |       0.270 | 0.360 | 1.165 |           0.390 | 0.510 | 0.995 |     0.895 | 1.400 | 1.580 |    0.210 | 0.335 | 0.545 |                0.015 | 0.045 | 0.080 |
| 10000        |  shuffled |       TRANSFORM |       0.030 | 0.060 | 0.125 |           0.160 | 0.250 | 0.600 |     0.135 | 0.250 | 0.335 |    0.035 | 0.070 | 0.130 |                0.010 | 0.035 | 0.565 |
| 10000        | ascending | TRANSFORM+FLAGS |       0.030 | 0.095 | 0.210 |           0.045 | 0.155 | 0.525 |     0.145 | 0.215 | 0.475 |    0.040 | 0.070 | 0.195 |                0.015 | 0.035 | 0.125 |

Checks: frames whose `world` checksum the worker returned and that matched the page's; packets not applied; frames in which the worker's plan read another number of rows than the page wrote; writes refused for a stale handle; animation frames the page skipped because the worker held 3 unanswered packets; whether a configuration's packets were all the same length:

| rows a frame |     order |          groups | checked | matched | not applied | other row count | stale (page) | stale (worker) | page frames skipped | same length |
| ------------ | --------: | --------------: | ------: | ------: | ----------: | --------------: | -----------: | -------------: | ------------------: | ----------: |
| 1000         | ascending |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |        true |
| 10000        | ascending |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |        true |
| 100000       | ascending |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |        true |
| 10000        |  shuffled |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |        true |
| 10000        | ascending | TRANSFORM+FLAGS |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |        true |

**T1 beside it: the same rows written in place in a core on a shared memory.**

The page's cost (ms) is the writes and the post of the frame's stamp: there is no packet. The worker's is `plan` and the next `frame_begin`. The page wrote a frame only when the worker had answered the one before (README, "T1 as measured"); the last column counts the animation frames it skipped for that.

| rows a frame |     order |          groups | frames | writes p50 |   p99 |   max | post p50 |   p99 |   max | writes + post p50 |   p99 |   max | worker plan p50 |   p99 |   max | worker frame_begin p50 |   p99 |   max |
| ------------ | --------: | --------------: | -----: | ---------: | ----: | ----: | -------: | ----: | ----: | ----------------: | ----: | ----: | --------------: | ----: | ----: | ---------------------: | ----: | ----: |
| 1000         | ascending |       TRANSFORM |   3000 |      0.025 | 0.050 | 0.570 |    0.025 | 0.075 | 1.205 |             0.050 | 0.165 | 1.320 |           0.010 | 0.025 | 0.515 |                  0.015 | 0.035 | 0.250 |
| 10000        | ascending |       TRANSFORM |   3000 |      0.190 | 0.585 | 1.060 |    0.025 | 0.060 | 0.125 |             0.210 | 0.615 | 1.100 |           0.045 | 0.095 | 0.185 |                  0.040 | 0.155 | 0.650 |
| 100000       | ascending |       TRANSFORM |   3000 |      1.465 | 2.030 | 3.195 |    0.025 | 0.055 | 0.160 |             1.495 | 2.065 | 3.240 |           0.245 | 0.485 | 1.045 |                  0.330 | 0.510 | 0.805 |
| 10000        |  shuffled |       TRANSFORM |   3000 |      0.430 | 1.260 | 1.475 |    0.025 | 0.070 | 0.255 |             0.455 | 1.310 | 1.530 |           0.050 | 0.075 | 0.265 |                  0.100 | 0.215 | 0.385 |
| 10000        | ascending | TRANSFORM+FLAGS |   3000 |      0.210 | 0.525 | 0.930 |    0.025 | 0.055 | 0.320 |             0.235 | 0.555 | 0.965 |           0.045 | 0.065 | 0.165 |                  0.040 | 0.085 | 0.235 |

| rows a frame |     order |          groups | checked | matched | not applied | other row count | stale (page) | stale (worker) | page frames skipped |
| ------------ | --------: | --------------: | ------: | ------: | ----------: | --------------: | -----------: | -------------: | ------------------: |
| 1000         | ascending |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |
| 10000        | ascending |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |
| 100000       | ascending |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |
| 10000        |  shuffled |       TRANSFORM |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |
| 10000        | ascending | TRANSFORM+FLAGS |     395 |     395 |           0 |               0 |            0 |              0 |                   0 |

### What part B does not prove

- **A timing.** See the note at the head of the results: the machine was busy. The coordinator's idle rerun is in
  "Run it".
- **T1 with the module that presents.** The proof's own module (`proof/`: the standard library, `wasm-bindgen`, the
  wgpu backend) was not built for a shared memory, so the T1 arm has the core's frame and draws nothing from it.
  What that build needs, and was not tried: the `atomics` target feature through wgpu and `wasm-bindgen` (wgpu's web
  types stop being `Send` and `Sync` under it, and `wasm-bindgen`'s glue must take an imported shared memory), and
  either a standard library built with atomics (nightly `-Z build-std`) or the decision that one thread only ever
  calls into the module, which is what `shared-core/` relies on with the toolchain's standard library.
- **T1's handoff.** The design has the worker read "behind an atomic generation counter at the frame boundary".
  Here the page waits for the worker's answer before it writes the next frame. What the page does while the worker is
  inside `plan` (wait, write a second copy, or write under a rule that makes the race harmless) is not designed in
  the plan and decides T1's real cost; the writes themselves cost what the table says.
- **Frames that are not all one mask.** Created rows, freed rows and several masks in one table take the packer's
  grouping path. The Rust tests check that path; the page did not time it, apart from the setup's frames of created
  rows.
- **The view inputs.** They travel whole in every packet (`view_count * vis_slots * 8` bytes). The proof has one
  view and no visibility slots, so they cost nothing here.
- **A worker that falls behind.** The worker answered every packet before the page's next frame. Merging an unread
  packet into the next (`api-and-models.md` section 3.7) is not built: a worker that falls behind plans once for
  every packet. A packet that does not fit, or is dropped, costs a `FULL_RESYNC` packet (every row of every table);
  that packet's cost was not measured.
- **The product's writers.** The write loop is a copy of `MeshWriter.setWorld` over the generated views, not the
  writer classes themselves, and only the drawables' `world` (and `flags`) are written.
- **The page's side of the rest of T2.** A page under T2 has no plan of its own, so whatever reads the plan on the
  page today (queries, picking) is not covered; the design counts that work in the worker build.
- **Other refresh rates and machines.** One packet every 20 ms on this display.

### Where the design did not fit (part B)

- **The worker's order is `frame_begin`, `packet_apply`, `plan`**, not "apply before `frame_begin`": `frame_begin`
  makes the `prev_world` copy (R36), which must happen before the frame's values arrive, and it may move the memory
  a packet is copied to. The packet carries the page's `Capacities` and `FrameSettings` for that call.
- **`packet_pack` is the page's end of frame, in place of `plan`.** It reads the logs as `plan`'s first stage does,
  so the page runs no cull and no batching. A page that also wanted a plan of its own would read the logs twice.
- **A packet that does not fit loses the frame's log**, so the page must send a `FULL_RESYNC` next. The host sizes
  the buffer from its capacities (the rule is in `proof-layouts.md` section 5).
- **`Diagnostics` has no field for a dropped packet.** A dropped packet and a refused row add to `stale_writes`. A
  field of its own is a layout change (`render-abi`), which was another task's.
- **Several sections a table**, one for each dirty mask (`proof-layouts.md` section 5 has the reason).
- **The generated export classes say `packet_apply` is A1** (may allocate). As built it allocates nothing (tested);
  the table is `render-abi`'s.
- **The module grew by 21.7 KB** (117,762 to 139,463 bytes): `packet_apply`'s checks and its three paths are 9.5 KB
  of it before `wasm-opt`. The column lists are constant tables read from the descriptors when the core compiles,
  about 0.8 KB of data.
- **A WebAssembly memory cannot be transferred**, so T2 has a copy the design's sentence does not mention: out of the
  page module's memory into the posted buffer, and into the worker module's memory on the other side.

### Run it (part B)

The packet phase is the last phase of every run (120 measured frames a configuration by default: about 30 s more a
run). For the numbers a decision is made from, on the idle machine, run it alone and longer, from the repository
root with Node 22:

```
node spikes/render-core/worker/run.mjs --only-packets --packets 600                    # 5 runs under Tauri's WebView2
node spikes/render-core/worker/run.mjs --only-packets --packets 600 --browser msedge   # 5 runs in Edge
node spikes/render-core/worker/run.mjs --report                                        # the tables again, from results/
```

A run is ten series (five configurations, T2 then T1) of 630 frames, one a refresh: 126 s on this 50 Hz display, and
about 2 min 20 s with the launch and the setup: five runs in a host took 11 min 30 s here. The Tauri command
builds the shell first when `src-tauri/target` is not there (a minute and a half here with the dependencies
downloaded; several minutes cold). The runner refuses to start on a busy machine (exit 3); the sessions reported
here were run with `--allow-busy`.

- `--packets N`: measured frames a configuration (120; 0 leaves the phase out). `--packet-rows A,B,C`: the row
  counts (1000,10000,100000). `--only-packets`: no latency phase, no pacing blocks, no resize or loss checks.
- The result file's `packets` holds every frame's times (`configs[].page`, `configs[].worker`, and the same under
  `t1.configs`), rounded to the microsecond.

Files added by part B: `web/packets.js` (the page's half), `shared-core/` (the core for a shared memory), the packet
exports at the end of `proof/src/lib.rs`, and `dist/core/` in the build (the product module and its layouts).
