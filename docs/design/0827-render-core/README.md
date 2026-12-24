# ADR 0827 technical design: the render core

The technical design for [ADR 0827](../../decisions/0827-stage-5-takes-path-b-a-rust-render-core-on-wgpu-webgpu-only-that-also-runs-on-a-native-gpu.md)
(a Rust render core on wgpu, WebGPU only, that replaces Babylon.js in stages). Two authors wrote it, reviewed each
other and revised under the coordinator's rulings. Status: **verified by the coordinator and accepted by the owner on
2026-12-23** ([ADR 0828](../../decisions/0828-adr-0827s-technical-design-is-accepted-and-frame-pacing-is-part-of-the-render-core.md));
the proof stage is next.

## Read in this order

1. This page: the summary and the owner's decisions.
2. [architecture.md](architecture.md): components, the data-layout rule and SIMD (§1.2), lifecycles, a frame, threading,
   budgets (§5.1), memory, the performance model (§7), work removed rather than sped up (§7.7), the proof stage (§8),
   failure modes, and the per-stage cost table (§11.1).
3. [api-and-models.md](api-and-models.md): the public API (unchanged), the plugin render interface, the tables field by
   field, byte layouts, the wasm and native ABI, the shader contract, crates, tests, and the task table (§11).
4. [rulings.md](rulings.md): R1 to R33, where the two documents differed and what was decided.
5. Reference: the contracts each author asked of the other ([architect's](contracts-from-architect.md),
   [engineer's](contracts-from-engineer.md)) and the cross-reviews ([architect's](review-round2-architect.md),
   [engineer's](review-round2-engineer.md)).

## Summary

- **Shape.** One core per page, in Rust, owning the device. The render scene is struct-of-arrays columns in the core's
  memory, written in place by TypeScript and read in place by Rust; a log of written rows says what changed. A frame
  is `beginFrame` → `plan` → plugin features write a frame arena → `execute`. The wasm build always has SIMD.
- **Data layout is a rule, not a detail** (architecture §1.2): data read together is stored together, hot fields are
  split from cold ones (a culling loop reads 43 of a row's 296 bytes), and the per-frame path has no heap object and no
  hash lookup per drawable.
- **The public API does not change.** Projects, scenes, materials and user shaders keep loading (api §1, §6.7).
- **Where the gain comes.** Renderer CPU on Night City High, p50, bench ms. Only today's figure is measured; the rest
  are a model that assumes moved code runs twice as fast (unmeasured on engine code):

  | Today | Proof, in place | Proof, both tracks | (b) | (c) | End of (d) |
  |---:|---:|---:|---:|---:|---:|
  | 18.3 | 17.1 | 16.4 | 16.1 | 15.0 | 8.9 |

  The "both tracks" figure assumes the frame draws shadow cascades. Night City High draws virtual shadow maps by
  default, so on its default settings it stays at 17.1 after the proof, and (b) and (c) are up to 0.7 ms higher than
  shown (R32). The large step is (d): most of Babylon's cost goes only when Babylon stops drawing the lit colour pass. At the end
  the page thread is about 13.4 ms on Night City High (budget 15), or about 7.5 ms with the worker build.
- **Size.** 128.1 person-weeks in the task table (proof 9.4; (a) 10.6; (b) 15.4; (c) 14.2; (d) 62.5; (e) 16.0), plus a
  named reserve of 21: about 149. With the worker build and frame pacing it is about 136 before the reserve. The longest
  chain is about 48 weeks however many tracks run in parallel.
- **First commitment.** The proof stage: 47 days of effort, just under 6 calendar weeks in two tracks. Its first gate
  (Night City High at least 1.0 ms lower) has a thin margin in the model: 1.0 to 1.2 ms.

## The owner's decisions (2026-12-23, ADR 0828)

| # | Question | Decision | Net effect |
|---|---|---|---|
| 1 | Accept this design and plan the proof stage | **Accepted.** The proof stage goes first; go or no-go after it | 9.4 person-weeks, then a decision on the remaining 118.7 |
| 2 | The worker build | **Decided after the proof,** whose third check shows whether WebGPU in a worker runs under Tauri's web view | +5.6 person-weeks if taken; page thread on Night City High about 7.5 ms, against 13.4 without |
| 3 | The ECS's transform arrays in the core's memory | **Not taken;** the design keeps it open | none (it would cost 5.0 person-weeks for under 0.01 ms on the samples) |
| 4 | A deferred base pass in place of Forward+ | **Decided when stage (d) starts,** with GPU numbers from the core's first passes | +8 person-weeks (6 to 10) if taken |
| 5 | Frame pacing (ADR 0821 gap 30) | **In scope.** The design had recommended it only as an option of the worker build; the owner's answer is that not having it greatly harms frame-rate stability. The proof's worker check measures paced against unpaced frame intervals, and the stability gate's numbers are set from that | +1 day in the proof; +1.5 to 2 person-weeks with the worker build, which pacing as designed needs |
| 6 | The device floor without WebGL2 | **Its record is written during stage (d);** WebGL2 stays until it is accepted | none on this plan |
| 7 | Gate numbers | **The per-sample budgets of architecture §5.1, provisional;** derived again once the proof measures the real speed-up | none |

Still open, each at a named point: go or no-go and the worker build (after the proof); the pacing gate's numbers (from
the proof's measurement); deferred (start of stage (d)); how long the wgpu fork is carried (end of stage (c); upstream
review of gfx-rs/wgpu#11548 is pending).

## Coordinator's verification

Checked before this page was written. Each problem is listed with its fix.

| Check | Result |
|---|---|
| Code citations (18 opened) | All hold: `World.ts` transform arrays and `grow`; `renderOrigin.ts:64`; `webgpuEngine.pure.js` (`initAsync` at 416 and 454, re-run after a loss at 491, `flushFramebuffer` at 2382); `clusteredLightCulling.ts:222`; `gpuDraws.ts:52`; `record.rs` (4-byte header); `f4.rs` (266 lines, 14 operations, three backends); `native/visibility/.cargo/config.toml`; `pbrInjection.ts:50` (`PBR_POINTS`); the shared `uMyco*` uniforms; line counts of the adapter files; the 1,426-line Babylon patch; `tools/depmap/graph.mjs` `CONTRACTS`; ADR 0164 (left-handed). `materialResolution.ts` (485 lines) is `src/engine/render/materialResolution.ts`, not under `render/babylon/` |
| Diagrams | 11 Mermaid blocks rendered in headless Chromium. 5 sequence diagrams failed on semicolons in message text; fixed (8 lines), all 11 render |
| Arithmetic | Every stage's task sum, the grand total and the model's Night City High rows recomputed by hand: they agree |
| Critical path | The proof's longest chain was given as 27 days; it is 29 (the seam check waits for the harness). Fixed |
| Row size | The architecture used 160 bytes a drawable, the API document 296. The API document owns layouts: the architecture's memory table and prose recomputed (R28) |
| Names | The architecture named components `rc-*`, the API document crates `render-*`; a mapping is now in architecture §1 (R26). The shared vector crate is `myco-simd` in both (R27) |
| A missing task | The architecture found the proof misses its 1.0 ms gate unless the caster lists also feed the virtual shadow maps; the task table had no such work. Task P4c now carries it (2 days more, R29), and the thin margin is stated |
| The raw profile | By function, four per-row loops are 70 % of `virtualShadowCasters.ts`'s self time (`multiply`, `write`, `hashWorld`, `resize`), which supports moving it but narrows the model's margin; recorded in architecture §8 |
| Stale decisions | Searched for the replaced terms (`abi_table!`, right-handed, "retry next frame", a single ring, the 8.0 ms gate, the 0.67 factor): none remain as decisions |
| Pass counts | One recorded Night City High frame: 56 raster passes (20 mip generation, 11 bloom) and about 20 compute kernels (architecture §7.7) |

**Not verified:** the speed-up of moved code on engine code (the proof measures it, scalar and with SIMD); the CPU cost
of each pass (recorded pass times are GPU time); Night City's drawable count and geometry size (estimates); whether
wgpu's web backend can hand out a `GPUBuffer`; cross-origin isolation and WebGPU in a worker under Tauri's web view;
low-end Android. No benchmark was re-run for this design: its measured numbers are the spikes' (`spikes/render-core/`).
