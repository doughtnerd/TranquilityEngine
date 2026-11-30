# 0610. Wasm boundary reads copy before calling back, and committed modules load through one source

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0157, 0358, 0370, 0424, 0470

## Context

Wave 24 reviewed the TypeScript side of the engine's WebAssembly cores: `src/engine/wasm/` (the meter pass, `simd128` detection, the wire record codec), the animation core's host (`plugins/animation/runtime/core/`) and the tween backends (`engine/tween/`). What it found:

- **Views held across a call that can grow memory.** The host's rule (0370, "Memory and the boundary") is that every view over the core's memory dies at the next call into the core. The two readers of the `tracks` family's per-frame records (an Animator's notifies, audio and control keys in `features/events/deliver.ts`; the timelines' in `features/timeline.ts`) kept one `DataView` while resolving each record through `clipData`, whose first read of a clip calls `clipColumns`, whose wasm-bindgen glue `malloc`s an out-buffer in the core's memory. When that `malloc` grows the memory, the kept view is detached and the next record's read throws a `TypeError`, losing the rest of the frame's notifies. The two readers also each held their own copy of the family's stride table.
- **Commands applied twice after a trap.** A World's `CommandWriter.flush` left the copied commands queued until `write_inputs` returned. A `write_inputs` that threw (a trap part-way through) kept them, so the next frame applied the ones already applied again, and the queue grew behind them every frame.
- **Signed word counts.** The sequence output views (both backends) sized their typed arrays with `(byteLength - ptr) >> 2`. A wasm32 memory may grow to 4 GiB; past 2 GiB the signed shift goes negative and every read throws. The two backends held the same code.
- **Fuel mode with no page.** The fuel check loads byte 0 of memory 0 while fuel is left. A module whose memory starts with no pages instrumented without complaint and then trapped on every call, fuel or not.
- **A leaked profile.** `AnimationCore.guessBoneMap` decoded a profile into a handle and released it only when `guess_bone_map` returned; a trap leaked it.
- **One rule copied seven times.** Every loader of a committed wasm-bindgen module (the animation core and its editor compiler, the tween module, the layout, visibility, visibility-editor and input modules) carried the same dozen lines: a URL in browsers, the file's bytes from `node:fs` behind a variable specifier in Node. (Navigation's is frozen; the offline audio module instantiates its bytes itself.)
- **An invisible library.** The dependency map left out every path with a `wasm/` folder (to skip committed glue), so `engine/wasm/` and its incoming edges were not measured.

## Decision

We will copy boundary records out of a module's memory before resolving them, consume a command batch before applying it, and load every committed module through one function.

- `plugins/animation/runtime/core/trackRecords.ts`: `readTrackRecords(data, at, bytes, out, count?)` appends the event, notify-state, audio and control records of a byte range as plain `{ kind, fields }` copies (`TrackRecord`), steps over markers, activation edges and subclip states, and stops at an unknown opcode or a record that would run past the range. Both readers call it first and resolve the copies after; the stride table lives only there.
- `CommandWriter.flush` copies what fits into the core's command buffer, removes it from the queue, then calls `write_inputs`. A throw drops that batch (it may be partly applied; replaying it would apply the first part twice).
- `engine/tween/backend.ts`: `sequenceOutputViews(buffer, values, weights)` builds the sequence outputs with unsigned shifts; `AnimationCore.timelineOutputs` and the standalone backend both return it.
- `meter(…, { mode: "fuel" })` refuses a first memory with a minimum of 0 pages ("needs a memory of at least one page").
- `guessBoneMap` releases its profile handle in a `finally`.
- `engine/wasm/moduleSource.ts`: `wasmModuleSource(url): Promise<URL | Uint8Array>`, what a glue's `module_or_path` takes: the URL itself, or the file's bytes for a `file:` URL. The caller still writes `new URL("./wasm/<name>_bg.wasm", import.meta.url)`, the literal Vite bundles from.
- `tools/depmap/graph.mjs` treats `engine/wasm/` as source (other `wasm/` folders stay excluded as generated glue).

## Alternatives considered

- **Re-read the view on each record** — fixes the throw but leaves the hazard to every future reader; a copy taken before any callback can't be got wrong.
- **Keep commands queued and skip them on retry** — needs to know how far the core got, which a trap doesn't say.
- **Raise a 0-page memory's minimum to 1 in fuel mode** — changes what the module sees (`memory.size`); refusing says why instead.

## Consequences

**Positive**
- Notifies, audio and control keys can't be lost to a memory growth during their own decoding; timelines likewise.
- A trapping `write_inputs` costs one frame's commands, not every later frame's.
- Sequence outputs work in memories up to 4 GiB.
- One place decides how a committed module is fetched or read; `engine/wasm` shows on the dependency map (I = 0.00, 5 incoming domains).

**Negative / costs**
- One small array of copied records per Animator with records each frame (the decoded results were already allocated per record).
- After a trap, the batch's commands that hadn't run yet are lost rather than retried.

## Deprecates

The stride tables in `features/events/deliver.ts` and `features/timeline.ts`, the two inline sequence-output builders and the seven inline module-source blocks: removed.

## Open questions

- Node modules bound in `features/nodes/host.ts` are never unbound when their core handle is released; a reloaded module's old instance stays referenced until the page closes (a small leak, editor-only in practice).
- After a Rust panic the core's own state may be inconsistent (borrowed cells, half-written tables); the host has no "core poisoned" state and keeps calling it.

## References

- `plugins/animation/runtime/core/trackRecords.test.ts`, `records.test.ts` (trap), `loader.test.ts` (profile release); `engine/tween/standalone.test.ts` (2 GiB memory); `engine/wasm/meter.test.ts` (0-page memory), `moduleSource.test.ts`.

## As built

As above, base `9e6e8b9d`. Callers of `wasmModuleSource`: `plugins/animation/runtime/core/loader.ts`, `plugins/animation/editor/compile/compiler.ts`, `engine/tween/standalone.ts`, `engine/ui/taffy/layoutTree.ts`, `engine/render/visibility/occlusion/core.ts`, `engine/input/mapping.ts`, `engine/models/lod/standInTrim.ts`.
