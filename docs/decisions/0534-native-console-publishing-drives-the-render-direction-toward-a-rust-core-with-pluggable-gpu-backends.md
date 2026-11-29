# 0534. Native console publishing drives the render direction toward a Rust core with pluggable GPU backends

- **Status:** Proposed
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0462 (amended), 0535, 0003, 0010, 0041, 0155, 0370, 0460

## Context

0462 sets the render direction: the engine owns an ECS-driven render scene, and Babylon becomes the GPU layer, with
stage 5 choosing between (a) keeping Babylon's low-level layer and (b) a Rust render core on wgpu. It chose by web
measurements only: JS CPU, start-up bytes, WebGL2 parity.

The owner has a further goal: games published as native applications that don't run in a webview, on Xbox,
PlayStation, Switch and PC. That changes the comparison:
- **Consoles run native code** built with each platform's SDK. They ship no browser engine to host WebGL or WebGPU, so
  Babylon has no direct route there.
- **PlayStation and Switch don't allow JIT compilation** by games, which every fast JavaScript engine relies on.
  JavaScript there runs interpreted (0535), so a renderer in JavaScript would be slow on top of being unsupported.
- **Each console has its own graphics API.** Xbox uses DirectX 12 (through Microsoft's GDK). PlayStation and Switch
  use proprietary APIs under NDA, available only to registered developers. wgpu, the likely device layer for (b), has
  public backends for Vulkan, DirectX 12, Metal, OpenGL and WebGPU, and none for those two consoles.
- **Native code already exists:** navigation (0065), the occlusion core (0460) and animation (0370) are Rust compiled to
  wasm, and Rapier is a Rust library. They compile natively from the same crates.

## Decision

We amend 0462 with native publishing as a driver of its direction:

- **Render data stays language-neutral.** From stage 2 on, the render scene's draw lists, instance data, bounds and
  level state are flat typed buffers with a documented layout (no JavaScript objects in the draw path), so a Rust core
  can read them natively as well as from wasm memory.
- **Stage 5 leans to path (b), the Rust core.** Path (a) still gets its spike, but the choice weighs native reach
  alongside the web measurements. Path (a) is chosen only if (b) can't reach web parity at an acceptable cost, and then
  native targets get a separate Rust renderer later.
- **GPU backends are pluggable.** The Rust core draws through one device interface: wgpu for web, desktop and mobile
  (WebGPU, WebGL2, Vulkan, DirectX 12, Metal). A console backend that wgpu lacks is written behind the same interface.
- **Console backends live outside the public repository.** NDA code (PlayStation and Switch APIs, their SDKs and
  toolchains) is kept in private repositories that build against the public engine. The public engine never names or
  imports it.
- **The native player is a Rust host.** For console targets (and optionally PC), the exported game runs in a Rust host
  application that links the render core, the native cores, physics and audio, and runs the engine's TypeScript layer
  and the game's scripts through 0535. It isn't a Tauri webview (0003, 0041). Web and the current Tauri desktop and
  Android exports (0155) stay as they are.

## Alternatives considered

- **Keep path (a) as the default, and add a separate native renderer for consoles.** This means two renderers with
  separate materials, shadows and post effects that drift apart. Path (b) is one renderer for every target.
- **Ship a browser engine on consoles.** Consoles don't ship one for games, and embedding one (a WebKit or Chromium
  port) still runs JavaScript without JIT, and costs memory and certification work.
- **A C++ render core (Filament, bgfx, Diligent).** These are console-capable in practice, but bring a second native
  language beside the existing Rust crates. Filament stays a fallback for the stage 5 spike, as 0462 says.

## Consequences

**Positive**
- One renderer for web, desktop, mobile and consoles, and one shader and material model.
- The existing Rust cores, Rapier and native audio carry over without a rewrite.
- 0462's later stages (worker culling, GPU-driven drawing) already belong in Rust, so the work isn't wasted on web.

**Negative / costs**
- Path (b) is the more expensive stage 5: 25–40 against 10–18 person-weeks (0462's estimate).
- Each console backend is extra work that wgpu doesn't share, and needs that platform's developer programme, dev kits,
  and certification.
- Private repositories for NDA code complicate builds and tests: the public CI can't run console backends.
- The native host is a new application to build: windowing, input (SDL3 already exists for gamepads, 0335), file
  access and audio output per platform.

## Deprecates

Nothing. 0462's rules and stages stay; this adds a driver, a data-layout rule, and a lean for stage 5.

## Open questions

- Whether PC native ships beside the Tauri desktop export or replaces it.
- Whether the stage 5 spike also builds the native host for one desktop platform, to measure native reach directly.
- The console developer programmes' terms for the engine's licensing.

## References

- 0462 (render direction, stage 5 paths); 0535 (how scripts run natively).
- wgpu backends: https://github.com/gfx-rs/wgpu (README, supported platforms).
