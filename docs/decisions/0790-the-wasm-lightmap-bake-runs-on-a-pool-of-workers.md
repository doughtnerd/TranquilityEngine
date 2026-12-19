# 0790. The wasm lightmap bake runs on a pool of workers

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-17
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0695's browser worker)
- **Related:** 0690, 0695

## Context

The lightmap tracer (ADR 0690) runs natively and threaded (rayon) in the desktop editor, but the committed wasm build
is single-threaded. ADR 0695 put it in one Web Worker in a browser page, and `tools/bake-lightmaps.mjs` ran it inline:
the tech demo's 2048×1024 atlas at 256 samples took about 44 minutes on one core of a 32-thread machine. The owner wants
every bake fast, including the command, so agents can rebake without the desktop editor.

Wasm threads (shared memory, `wasm-bindgen-rayon`) need cross-origin isolation headers in the browser, a nightly
toolchain and a second build; the bake's work is already split into tiles traced independently and deterministically
(each texel's paths are seeded by seed, atlas and texel), so tiles can be traced anywhere and merged.

## Decision

We will run the wasm bake on a pool of workers, each with its own copy of the scene and wasm module:

- **Core (Rust):** `AtlasBake::trace_tile` already traces one tile read-only. A traced tile becomes bytes
  (`TileResult::to_bytes`, `ProbeTile::to_bytes`) and `store_bytes` takes them back, checking magic, length, index and
  every texel's place, so a tile traced by one bake is stored in another. The wasm jobs expose `trace_tile(scene, tile)
  -> bytes` and `store_tile(bytes)`.
- **Protocol (`plugins/lightmaps/editor/bakePool.ts`):** `serveBakeTiles(port, glue)` on each worker (load, atlas,
  probes, trace, store, finish, drop, in order); `pooledBakeCore(start, threads)` on the page or command, a `BakeCore`
  of kind `"wasm"`. Every worker makes the job; the next free worker traces the next tile; the first worker (the owner)
  stores every tile and finishes the atlas (denoise, seams, dilation). Progress is per tile; an abort stops each worker
  at its current tile; a failed worker fails the bake and halts the others.
- **Threads:** `bakeThreads(cores, sceneBytes, memory)`: one a core, no more than half the memory holds at
  four blobs' worth each (measured 3.4 on the tech demo; a quarter at three was 14 of 32 cores there, amended
  2026-12-19 with ADR 0808), at least one. The browser takes `hardwareConcurrency − 1` and `deviceMemory`; the command
  takes `availableParallelism()` and `freemem()`, and `--threads N` overrides.
- **Hosts:** the browser editor starts module Workers on `bakePoolWorker.ts` (`bakeBackend.ts` picks native, the pool
  or inline wasm); `tools/bake-lightmaps.mjs` starts Node worker threads on `tools/bake-lightmaps-worker.mjs` and passes
  the pool through `LightmapBakeOptions.core`.

The pooled bake's texels and probes are byte-identical to one thread's (tested, and the tech demo's probe file compared).

## Alternatives considered

- **Wasm threads (shared memory, rayon in wasm)** — one scene in memory and no tile copies, but cross-origin isolation
  in every page that bakes, a nightly toolchain and a second wasm build. The pool needs none and reaches the same speed
  where memory allows.
- **A native Node addon or calling the Tauri binary from the command** — native speed, but a compiled artefact per
  platform for the command, and the browser editor gains nothing.
- **Split atlases across workers instead of tiles** — simpler, but a scene usually has one large atlas.

## Consequences

**Positive**
- The tech demo bakes in about 2 minutes on 32 threads instead of 44 (29 M rays/s against 1.4).
- Agents and CI can rebake with `node tools/bake-lightmaps.mjs <project>`.
- The browser editor bakes on every core but one; the page stays responsive as before.

**Negative / costs**
- Each worker holds its own scene and BVH (memory grows with the thread count; capped by `bakeThreads`).
- Every traced tile is copied once to the owner (36 bytes a texel).

## Deprecates

`bakeWorkerCore.ts` and `bakeWorker.ts` (ADR 0695's single worker): removed; the pool replaces them. Their test became
`bakePool.test.ts`.

## Open questions

- Wasm threads, if the memory of many scene copies becomes the limit.

## References

- `native/lightbake/crates/lb-core/src/atlas.rs`, `probes.rs`; `crates/lb-wasm/src/lib.rs`
- `src/plugins/lightmaps/editor/bakePool.ts`, `bakePoolWorker.ts`, `bakeBackend.ts`
- `tools/bake-lightmaps.mjs`, `tools/bake-lightmaps-worker.mjs`
