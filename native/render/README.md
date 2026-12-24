# native/render: the render core

Myco's render core (ADR 0827): Rust on wgpu, compiled to WebAssembly. This workspace is the proof stage's skeleton
(`docs/plans/2026-12-render-core-proof.md`, task P1); the design is `docs/design/0827-render-core/`.

## The wgpu pin

| | |
|---|---|
| Base | wgpu **v31.0.1** (the upstream tag) |
| Patch | one: the backport of [gfx-rs/wgpu#10438](https://github.com/gfx-rs/wgpu/pull/10438), asynchronous pipeline creation (`Device::create_render_pipeline_async`) |
| Repository | `https://github.com/doughtnerd/wgpu.git` |
| Branch | `myco/v31-async-pipelines` |
| Revision | `572386141d498821ceefde9d134a6e3cc5ba49a7` |
| Pinned on | 2026-12-23 |

The pin is `[patch.crates-io]` in `Cargo.toml`, by revision, for `wgpu` and `wgpu-types`; the other wgpu crates in
`Cargo.lock` come from the same revision because `wgpu` names them by path. `build.mjs` asks `cargo metadata` and stops
when any wgpu or naga crate resolves to something else. Moving the pin is the owner's decision; when it moves, change
the revision in `Cargo.toml` and in `build.mjs` (`WGPU_REV`), update this table, and rebuild.

The web build uses wgpu's `webgpu` backend only: no WebGL, and no wgpu-core or naga in the module (WGSL goes to the
browser as text).

## Layout

| Crate | What it is | Design section |
|---|---|---|
| `render-abi` | the boundary's layouts: tables, records, the status codes | api-and-models.md 3 and 4; proof-layouts.md |
| `render-core` | the scene's tables and a frame's stages (`scene`, `cull`, `batch`, `casters`, `passes`), run by `frame.rs` | api-and-models.md 3 and 5.2; architecture.md 1 and 3.1 |
| `render-plan` | views and queries without a GPU | api-and-models.md 3.5 and 7.1 |
| `render-device` | the device interface the passes draw through | api-and-models.md 7.1 (ADR 0540's shape) |
| `render-wgpu` | that interface on wgpu | api-and-models.md 7.1 and 7.3 |
| `render-null` | that interface with no GPU: it records passes and draws | api-and-models.md 7.1 and 11.2 |
| `render-wasm` | the module: the exports and the composition root | api-and-models.md 5.1 |

Path dependencies outside this workspace: `../common/wire` (`myco-wire`), `../visibility/crates/vis-cull` and
`../visibility/crates/vis-raster`. Their sources are part of this module's source hash.

## Building

Needs the toolchain pinned in `rust-toolchain.toml` (1.99.1 with `wasm32-unknown-unknown`) and `wasm-bindgen-cli` at
the version pinned in `Cargo.toml`. From the repository root:

| Command | Does |
|---|---|
| `npm run build:render` | builds `render-wasm` for wasm32 (release, `+simd128`), runs `wasm-bindgen` and `wasm-opt -O3`, and writes `myco_render.wasm`, its glue and `hash.json` to `src/engine/render/core/wasm/` (committed, so the engine builds without Rust) |
| `node native/render/build.mjs --scalar` | the same module without `+simd128`, into `test-results/render-core/scalar/` (never committed) |
| `npm run check:render-hash` | exits non-zero when the committed `hash.json` no longer matches these sources (needs no Rust) |
| `npm run test:render` | `cargo test` here, then the smoke test of the built module in Node (`tests/smoke.test.mjs`) |

Rebuild and commit the output with any change to a hashed source: every `*.rs`, `*.wgsl`, `Cargo.toml`, `Cargo.lock`,
`rust-toolchain.toml` and `.cargo/config.toml` here and in the path dependencies (the rule is in
`crates/render-wasm/source_hash.rs`).
