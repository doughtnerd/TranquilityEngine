# Worker proof (render core proof stage, task P8, part A)

A throwaway page that runs the render core's frame **in a worker, on a surface of its own**: the page transfers its
canvas to a worker; the worker makes the GPU device, hands it to the core, and every frame runs the core's
`frame_begin`, `plan` and `execute` and presents. The page thread only says which frame it wants.

It answers the third check of the proof stage (plan section 3, "P8"): can the core present from a worker under
Tauri's WebView2, with at most one frame of added latency, cross-origin isolated; and what does frame pacing buy
(ADR 0828). Part B (the page's packets of changed rows, and their cost) is a separate task; where it plugs in is
marked below.

## Result

RESULT_SUMMARY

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
  a **stamp** to the worker: a frame id and the time. It never touches the GPU. *Part B: the frame's packet of changed
  rows is posted with the stamp, at the line marked in `page.js`.*
- **The worker** (`web/worker.js`) makes the `GPUDevice` on its own `navigator.gpu`, gives it and the canvas to the
  proof's module, and runs the frames. It keeps the newest stamp (a newer one replaces an unread one) and draws its id
  into the picture. *Part B: the packet arrives in the same `onmessage` branch, and is applied in the module's
  `frame`, before `frame_begin`, at the line marked in `proof/src/lib.rs`.*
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
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9337` in its environment, attaches to the WebView2
with Playwright over the DevTools protocol, navigates the window to `http://tauri.localhost/index.html?go=1&...`,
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

RESULT_TABLES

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
- **The packets (part B)**, and anything about the scene tables.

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

About 2 minutes a run (20 s of set-up phases, 60 s of blocks, 10 s of checks, the launch), so about 10 minutes for
five; the first Tauri build adds many minutes (it compiles the shell: about 6 GB in `src-tauri/target`, which this
task deleted from its worktree when it was done) and later ones a few seconds.

- `--runs N` (5), `--mode paced|unpaced|both|all` (both; `all` adds "eager"), `--load X` (1.5 refresh periods),
  `--blocks N` (3 a mode), `--block-seconds S` (10), `--in-flight N` (2), `--skip-build`, `--allow-busy`,
  `--no-idle-check`, `--idle-warn X`, `--idle-refuse X`, `--port N`, `--debug-port N`.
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
`stats.js`), `build.mjs` (makes `dist/`, not committed), `run.mjs`, `results/`.
