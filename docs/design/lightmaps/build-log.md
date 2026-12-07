# Build log: lightmaps (0690)

Log of builds, measurements and findings. Newest last.

## 2026-12-07 — L1, the bake core (`native/lightbake/`)

- **Built:** `lb-core` (SAH-binned BVH, conservative texel rasterisation into UV2, path tracer with next-event
  estimation for directional, point, spot and rectangle lights, equirectangular sky, alpha cutout, L1 SH probes with
  validity, À-trous denoise with an SVGF luminance term, seams, dilation, packed blobs; `threads` adds rayon),
  `lb-wasm` (the browser editor's module), the Tauri commands (`src-tauri/src/lightbake.rs`) and
  `src/plugins/lightmaps/editor/bakeCore.ts`. As-built choices are in ADR 0690 §3.
- **wasm size:** 114,108 bytes (111.4 KB) with simd128. The tripwire in `native/lightbake/build.mjs` was set from the
  first build, 111,776 bytes, plus 20%: 131 KB.
- **Throughput** on this container (4 cores, shared: load average 9–12 from other agents' builds the whole time, so
  each process got about one core however many threads it ran). Scene: `crates/lb-core/examples/throughput.rs`, a room
  of 2,908 triangles (64 boxes, a perforated cloth, walls), a 256² atlas with 62,496 covered texels, 32–64 samples,
  3 bounces, a sun and a point light (one shadow ray each per path vertex), sky as the miss.

  | Build | Rays/s | Notes |
  |---|---|---|
  | native, one thread (`cargo run --release --example throughput`) | 3.0–3.4 M | 16.8 M rays in 5.1–5.4 s of CPU |
  | native, `threads` (rayon, 4 workers) | 3.4–3.8 M wall | user time ≈ wall time: the 4 workers ran at ~25% each under the load, so scaling wasn't measurable here |
  | wasm in Node 22 (one thread) | 1.5 M | 16.8 M rays in 11.2 s; about 48% of native |

  Denoise, seams and dilation of the 256² atlas: 0.2–0.3 s. At 3.2 M rays/s per core, the ADR's 1 G-ray estimate
  (1 M texels × 256 samples × 3 bounces) is about 5 min per core natively, so the "20–60 s on 8–16 cores" estimate
  holds only with good scaling; the multi-core figure needs re-measuring on an idle machine.
- **Tests:** `cargo test` in `native/lightbake/`: 28 (BVH vs brute force, open and closed furnaces, point, range
  window, spot cone, directional, rectangle form factor, hard and soft shadows, padding, determinism, conservative
  rasterisation, denoise edges, dilation, seams, probes, packed blobs, cancellation, input checks), also passing with
  `--features threads`. Vitest: `bakeCore.test.ts` (the committed wasm under Node: a lit quad against the analytic
  value, probes, abort, input checks, the source hash).
- **Not verified:** the Tauri commands are not compiled here (no GTK/WebKit development libraries in the container);
  `lb-core` with `threads` builds and passes natively, and `src-tauri/Cargo.lock` was resolved with `cargo metadata`.
