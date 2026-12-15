# 0754. Rendering runs on its own thread, fed one frame behind through render proxies

- **Status:** Proposed
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0010, 0011 (frame order, and its rejected "physics in a worker"), 0032 (a loop per World), 0128
  (`RenderSurface`), 0130 and 0154 (render features), 0156 (cross-origin isolation, withdrawn), 0543 (occlusion on the
  main thread)

## Context

After the GPU work of 0733–0753, the tech demo on Cinematic runs 23–24 ms a frame (about 42 fps) on WebGPU, and
21–22 ms of it is main-thread JavaScript. The GPU is no longer the limit. A CPU profile (unminified, profiler on, ms a
frame):

| | Town | Harbour |
| --- | --- | --- |
| Drawing (frame graph, render passes) | 11.9 | 12.4 |
| Syncing the World into Babylon | 6.5 | 4.8 |
| Scripts, physics steps | 4.9 | 3.8 |
| Visibility (occlusion, LOD) | 2.3 | 0.9 |

Outside drawing, no single item is over ~1.8 ms (particle stepping). Cutting drawing's JavaScript further is worth an
estimated 2–4 ms, which leaves us near 19–20 ms: short of 60 fps (16.7 ms).

Everything runs on one thread. `World` (0011, 0032) runs input, scripts, physics, then `surface.sync(world)` and
`surface.render(world)` back to back. `RenderSurface` (0128) keeps Babylon out of the engine, but its `sync` reads the
World's Components directly, and so do the ~38 render features (0130, 0154) in the engine and the plugins.

Other engines split this work over threads:

- **Unreal:** the game thread runs gameplay. Each primitive component creates a *scene proxy* that lives on the render
  thread; the game thread sends it changes through queued render commands. The render thread draws frame N while the
  game thread runs N+1, and they stay at most one frame apart. An RHI thread and task workers sit under that.
  `-onethread` runs the same code on one thread.
- **Unity:** the main thread runs scripts and fills a command stream that a render thread (and graphics jobs)
  consumes. It can be turned off per platform.
- **Godot 4:** the `RenderingServer` can run on its own thread ("Separate" thread model); the scene tree sends it
  commands through a queue and never reads renderer state back synchronously.

None of them moves gameplay scripts off the main thread. They move rendering.

The web allows this: an `OffscreenCanvas` taken from the page's canvas can be drawn by a dedicated worker with WebGPU
(Chromium, WebView2, Safari 26) or WebGL2. Babylon runs in a worker (its offscreen demo); forum reports show WebGPU in a
worker works with a manual render loop and an explicit resize. Android WebView with WebGPU in a worker is unverified.
The engine is not served cross-origin isolated (0156 was withdrawn), so `SharedArrayBuffer` isn't available;
transferring `ArrayBuffer`s with `postMessage` is.

## Decision

**1. Two threads in the player: a game thread and a render thread.**
- **Game thread** (the page's main thread): input, scripts, physics, animation, audio control, the DOM UI, transform
  propagation, and *gathering* what changed for rendering.
- **Render thread** (one dedicated worker per Engine, holding every World's surface): Babylon, the frame graph, every
  render feature's drawing half, visibility and occlusion (0543), particle stepping, shader warm-up and texture loading.
- The render thread draws frame N while the game thread runs N+1, as in Unreal. They are never more than one frame
  apart: if the render thread is still busy with N when the game thread finishes N+1, the game thread waits. This adds
  one frame of latency, as Unreal and Unity do.

**2. Render proxies, as in Unreal.** Each render feature splits into two halves:
- a **gather** half (renderer-neutral, under `src/engine/render/`, no Babylon): reads its Components on the game thread
  and writes plain data — a proxy's creation, a change, a removal;
- an **apply** half (under `render/babylon/` or the plugin's Babylon folder): keeps its own proxies on the render
  thread and turns those changes into Babylon objects.

The render thread never reads a Component. `RenderFeatureSpec` gains the two halves; the sync phases (0130) keep their
order, now applied on the render thread.

**3. One frame packet a frame.** The game thread writes:
- a **transform block**: a `Float32Array` of world matrices for render proxies whose transform changed, with their
  proxy ids in an `Int32Array`;
- a **command list**: proxy creations, changes and removals as plain, structured-clonable data;
- the frame's cameras, time, quality tier and viewport size.

It is sent with `postMessage`, its buffers *transferred* (no copy), and the render thread sends them back for reuse
(two or three packets in flight). No `SharedArrayBuffer`, so no cross-origin isolation is needed.

**4. One code path, two transports.** `RenderSurface` stays the engine's port. Its new implementation is a game-thread
`ProxySurface` that gathers and sends packets. The packet goes either to a worker (`WorkerTransport`) or to a render host
on the same thread (`LocalTransport`), which applies it at once. Tests, the editor and the fallback use the local
transport and run exactly the same gather and apply code, as Unreal's `-onethread` does.

**5. Choosing the mode.** A project setting `render.thread`: `auto` (default), `worker` or `main`.
- `auto` uses the worker when the platform can transfer the canvas and draw in a worker with the chosen backend, and
  every loaded render feature has both halves; otherwise it uses the local transport and logs why.
- The editor (gizmos, picking and previews work on Babylon directly) keeps the local transport for now. Exported games
  and the player get the worker.

**6. Nothing reads the renderer synchronously.** Anything that needs an answer from the render thread (diagnostics,
GPU readbacks, screenshots, GPU picking, readiness) is asynchronous and answers a frame or more later. Queries that can
be answered from game-thread data stay there: camera maths, physics raycasts, the CPU wave sum for buoyancy. Before
building, every synchronous read of render state reachable from the public API is listed; each one either moves to the
game thread or becomes asynchronous through a new record.

**7. The order of the work.**
1. **Spike (gate).** Babylon's WebGPU engine draws the harbour in a worker from a transferred canvas in Chromium and
   WebView2; a synthetic packet of 5,000 transforms and 500 commands costs under 0.3 ms to write, send and apply;
   the worker's frames pace at 60 Hz; and WebKit (Tauri on macOS) and Android WebView are checked. If the gate fails,
   this record is revised before anything else is built.
2. **Packets on one thread.** `ProxySurface`, the packet and `LocalTransport`; the core features split into halves (meshes,
   lights, cameras, sky, shadows) and then the rest, one at a time. No change in behaviour; the existing unit tests
   keep passing.
3. **The worker transport** in the player and exports, with `render.thread`, the canvas transfer, resizing and input
   staying on the page.
4. **Measure** on the tech demo with paired benchmarks, and record the result in the build log.

## Alternatives considered

- **Scripts and physics in a worker, rendering on the page.** Scripts use the DOM UI, audio, input and the whole
  public API synchronously; moving them breaks that. It frees only ~4–5 ms, leaving ~19 ms on the page. No major engine
  does it.
- **A pool of job workers for particles, occlusion, animation and waves.** Each is under 2 ms; without shared memory,
  each job is a message round trip inside one frame. At best ~3 ms. A later record can add it on either thread.
- **`SharedArrayBuffer` rings under cross-origin isolation.** Zero-copy, but every host must send COOP/COEP headers
  (why 0156 was withdrawn), and transferred buffers already cost little. Revisit if packets measure heavy.
- **Recording Babylon calls on the page and replaying them in a worker.** Babylon's API surface is huge and stateful;
  every call that returns something breaks it.
- **Stay single-threaded and cut JavaScript only.** Worth doing anyway, but it reaches ~19–20 ms, not 16.7 ms.

## Consequences

**Positive**
- The frame costs the longer of the two threads, not their sum. Estimated from the profile: game thread ~8–9 ms
  (scripts, physics, gathering, UI), render thread ~18–19 ms (drawing, visibility, applying). That's ~53 fps before
  any other cut, and with the 2–4 ms drawing cuts, near 60.
- Scripts get the game thread's spare time: more game logic doesn't slow drawing, and drawing doesn't slow scripts.
- The render thread's long frames (shader compiles, texture uploads) no longer stall input and scripts.
- Proxies are the boundary Unreal and Godot have. It makes features' Babylon halves independent of the World.

**Negative / costs**
- The largest refactor since 0081: ~38 render features and most of `render/babylon/` (195 files) split into halves.
  Features are moved one at a time, and the worker is off until all loaded features have both halves.
- One frame of latency between input and the picture (~17 ms at 60 fps).
- Two copies of render state (Components and proxies), and more memory for packets.
- Debugging spans two threads; a profile needs both.
- Babylon's WebGPU engine in a worker is little used; we may hit bugs upstream. Platforms without it (possibly Android
  WebView, Firefox Android) use the local transport and gain nothing.
- Synchronous render queries in the public API, if any are found, change (6).

## Deprecates

- `RenderSurface.sync(world)` reading Components directly: replaced by gathering into packets.
- Render features that read Components in their Babylon code: each is split into gather and apply halves.

## Open questions

- How the render thread loads assets in Tauri, where some reads go through the IPC, which workers can't reach: fetch
  through the asset protocol, or have the page read the bytes and transfer them.
- Whether the editor's play mode should use the worker too, once gizmos and picking work through the proxies.
- Whether the frame packet should later carry interpolated physics poses (0010) or the render thread interpolates.
- Where the DOM UI's measurements that depend on the rendered frame (world-space labels) are computed.

## References

- `src/engine/render/RenderSurface.ts`, `src/engine/render/renderFeatures.ts`, `src/engine/core/World.ts` (the frame).
- `docs/design/techdemo/build-log.md`, "JavaScript after the GPU work (2026-12-14)" (the profile above).
- Unreal Engine, "Threaded Rendering" and "Parallel Rendering Overview" (game thread, render thread, scene proxies).
- Unity, "Multithreaded rendering and graphics jobs".
- Godot, `rendering/driver/threads/thread_model` and the `RenderingServer` command queue.
- Babylon.js offscreen canvas demo; forum thread "Issues initializing WebGPU engine from a web worker".
- MDN, `HTMLCanvasElement.transferControlToOffscreen`; caniuse, OffscreenCanvas `webgpu` context.
