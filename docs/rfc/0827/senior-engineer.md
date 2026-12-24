# ADR 0827: senior engine engineer review

## Verdict: rework (the direction is defensible; the record is not yet a decision)

Top 3 concerns:
1. **The gains are promised against a baseline the record's own data doesn't support.** The page-thread gate (p50 ≤ 8 ms) can't be met by removing Babylon and the adapter alone, and GPU time, not the page thread, limits the tiers on the owner's own hardware.
2. **The estimate is stale and probably 2–3× low.** 25–40 person-weeks was set before the adapter (75,963 lines), the 33-slot PBR template, 40 plugins and WebGPU-only were counted.
3. **Premises that don't exist in code.** The "render scene as flat arrays (stage 2)" was rejected by ADR 0738. The device-sharing path relies on a shim around `requestDevice`. The 8 ms gate and the "Android floor" are unpriced.

## Issues

1. **Blocking: the 8 ms page-thread gate is unreachable on the record's own profile.** `profile-split.md` (nightcity-High): adapter 10.02 + Babylon 6.02 of 27.21 ms non-idle. Removing both entirely leaves 11.2 ms profile-time. The profile's all-but-idle total (27.2) exceeds the benchmark's CPU p50 (18.3), so scaling by 0.67 gives about 7.5 ms before the new core costs anything. Techdemo-Ultra: 27.79 total, 12.6 removed, 15.2 left, scaled by 17.2/27.79 about 9.4 ms. Neutral render code (3.9 ms), plugins, ECS, browser and native calls all stay. Change: re-derive the gates from that table. Either the neutral render code and extraction also move (item 3 says so, so price it) or the gate is about 10–12 ms. Say which profile figures are inflated by profiling, and run Babylon's profile with the profiler off.
2. **Blocking: the GPU is not addressed.** Night City High GPU p50 is 13.9 ms and techdemo High 13.4 ms against a 16.7 ms target (record table). ADR 0824 says every tier above Low is GPU-limited on the owner's 860M laptop, Ultra at 38 ms of GPU even at the resolution floor (0824:118-121). A faster CPU path does nothing there. Change: state the expected benefit per machine class (LudumVitae, laptop, Android) and what stays GPU-bound; ADR 0821 gaps 30, 31, 35 and 36 are the work that moves the GPU numbers, and they don't need a new renderer.
3. **Blocking: the "render scene in flat arrays" doesn't exist.** The Glossary says it is the output of stage 2. ADR 0738 chose a JS `Synced` map and explicitly rejected ECS typed arrays (0738:22; `meshes.ts:164`). Flat arrays exist only for shadow casters (`visibility/casterCulling.ts:1-6`). Item 2 and the "half the cost" claim (shared-memory spike: 11.4 vs 21.6 ms at 1M) measure a design that must first be built, including change signals "components don't have" (0738:22). Change: add it as the first milestone, with its own estimate, and say that 0738's decision is superseded.
4. **Major: the estimate.** See Milestones: 80–115 person-weeks to remove Babylon, 0545 said 25–40. Path (b) in 0545 assumed a Bevy-derived design, WebGL2 through wgpu's GL backend, and no native host; item 3's per-frame move of culling, matrices, batching, sorting and the frame graph is what 0545 stage 3 and 4 already partly built in TS and wasm. Change: put the task-table estimate in the record as a range before acceptance, and a go/no-go check at the end of the first stage.
5. **Major: dropping WebGL2 breaks an accepted floor and two accepted rules.** ADR 0169 supports Android 14 with Chrome 113 (0169:1,13); Android Chrome has WebGPU only from 121, and the Tauri Android WebView's WebGPU support wasn't found (record, "Not verified"). ADR 0545 says "No stage removes a feature" and requires WebGL2 parity; 0740:22 keeps a CPU path for WebGL2; 0075:68 keeps Babylon's WebGL2 engine. The record defers this to a future "amending record". Change: write that record first and have the owner accept it before stage 1, because it decides whether Android ships at all during the build. Also decide what happens to Babylon until then: it must stay as the WebGL2 fallback, which means maintaining two renderers for the whole 80+ weeks, not just until "the last stage".
6. **Major: the device-sharing path is a hack with no owner.** Survey §2 says wgpu has no way to adopt a JS device (`survey.md:21`); the boot spike hands the device to wgpu through a shim around `requestDevice` and says "[U] whether the `custom` backend could provide one" (`boot/README.md:133-134`). Stage 7 (Rust draws into Babylon's textures) depends on both the shim and on texture usage flags that are unverified ("Not verified", pipelines). Change: make a one-pass proof (a Rust shadow pass into a Babylon `RenderTargetTexture`, in the real engine) the gate for stage 1.
7. **Major: the wgpu patch.** The core builds against wgpu 31.0.1 plus an unmerged PR (#10438/#11548); wgpu breaks every 3–5 months. The committed wasm is built from a fork. Change: vendor the fork (git dependency pinned to a commit in a repo we control), record the rebase cost per wgpu major, and decide up front: if upstream doesn't merge, is the fallback the raw bindings (half the size, no native)? Because on the web wgpu is a thin wrapper over the browser's API, its web benefit is nil per the draw spike; only the native path pays for it.
8. **Major: the 33 injection points are a regex contract, not a slot system.** `pbrInjection.ts` (511 lines) matches regexes over Babylon's expanded text; 40 plugin files depend on it (`shader-carryover.md` §3). The record says "keeping the 33 injection points". It has to say whether the plugin material API (`mycoMaterialPlugin.ts`, `keptValues`, `bindKept`, `owns`) survives or is replaced, because 0735/0737 (1,762 lines: `replayedDraws.ts`, `drawStamps.ts`, `steadyDraws`, `steadyMaterials`, `drawBundles`) read Babylon privates (`replayedDraws.ts:13-14,36-60`) and would be deleted, not ported. Change: list those records as to be superseded.
9. **Major: ongoing renderer work is not frozen.** ADR 0821's gaps (35, 37, 30, 31, 36) are still being built into the adapter. Change: a rule for which gap work continues during the migration and which waits, and a dual-maintenance budget.
10. **Minor: "world matrices ... of what is drawn" in Rust** (item 3) duplicates the ECS transform hierarchy (ADR 0012) that scripts and physics read synchronously. Two implementations of matrix propagation drift. Change: Rust receives world matrices from the ECS; it only derives bounds and instance data.
11. **Minor: committed wasm.** CLAUDE.md commits built wasm so the engine builds without Rust. A renderer under daily change makes binary churn in git. Change: say when it is committed (at stage gates), and what the CI size gate is.
12. **Minor: the record's "Consequences" claim one renderer for every target.** wgpu has no console backend (0540:19-22). Say consoles still need a second device layer behind a trait, or leave consoles out.

## API and data (the technical design must pin)

- **Buffer ownership and versioning.** Who allocates: the core (as in the shared-memory spike: TS views over wasm memory, re-made when `memory.buffer` changes). A single `abi_version` constant in the core and the TS side, checked at boot, plus a layout table generated from one Rust definition (not hand-written on both sides). Memory growth detaches views (the spike's Q2): fix the pattern, once per frame.
- **Handles.** Mesh, material, texture, light and view ids: generational u32 (index + generation) like the ECS entities, with a free list; who frees, and what happens to a draw referencing a freed id. Handles must be stable between wasm and a native host.
- **Command and change protocol.** Is it columns plus a per-frame dirty list, or a command ring? State the per-field write rules (matrix: 16 f32 per entity; material uniforms: a table keyed by plugin and field).
- **Asset upload.** Meshes (vertex and index buffers, clusters, morph targets), textures (KTX/DDS/HDR/mips, `ImageBitmap` from decode), environment filtering, all from TS-side decoders (three.js loaders stay, 0088). Say who decodes on a native host.
- **The plugin-facing interface that replaces `BabylonFeatureHost.scene`** (`feature.ts:246`; 11 of 14 plugin features use it; 25 non-test plugin files import `render/babylon`). Needs: view/camera access, mesh and material registration, quad batches, dynamic meshes, decals, warm-up, lighting contributions, diagnostics. Hook signatures with `AbstractMesh` and `TargetCamera` (`feature.ts:51,64-66,203,212`) must become engine types.
- **Shader injection points.** Named slots with typed arguments in a Rust module resolver (naga-oil or own), not regexes; define and variant keys (116 `MYCO_*` names, ADR 0106 `KW_*`); the view/material/draw bind-group layout (`shader-carryover.md` §6), and the TS-side `${}` expansion (4,572 lines of plain WGSL) moved to build time.
- **Surface.** `RenderSurface.canvas: HTMLCanvasElement` (`RenderSurface.ts:202`) becomes an opaque surface handle; UI textures come from the host (canvas 2D), with a defined texture-upload call.

## Milestones (person-weeks, solo with agents, as 0545's basis)

| # | Stage | Weeks | Notes |
|---|---|---:|---|
| 0 | Seam first: engine interface replacing `BabylonFeatureHost.scene`, 25 plugin files, 3,353 lines | 3–5 | Valuable without the core; ships behind no flag |
| 1 | Crate, build and CI, wgpu fork, device shim, golden-image harness, headless adapter | 5–7 | |
| 2 | Real render scene (new), Rust extraction: cull, levels, batch, sort, per-pass lists | 8–12 | New feature, not parity |
| 3 | First pass drawn by Rust into Babylon's device: shadow casters and depth prepass | 4–6 | First user benefit; behind a flag |
| 4 | Frame graph and resource pools in Rust, pass declaration from TS | 6–8 | |
| 5 | Materials: PBR template port (10,008 Babylon lines, 61 % entangled), preprocessor, slots, bind groups, async pipelines, 40 plugins, shader graph | 14–20 | The core of the risk |
| 6 | Lights and shadows (cascades, local, VSM, clustered, many-lights, cookies) | 8–12 | |
| 7 | Post and effects (about 35 passes; engine WGSL carries, Babylon's SSAO2, SSR2, DoF, motion blur, FXAA are ports) | 8–12 | |
| 8 | Content kinds: skin, crowds, clusters, decals, particles, sprites, tilemaps, terrain, water, sky, hair, eye, probes, GI, planar | 12–18 | The adapter's size is here |
| 9 | UI and text path, editor (picking, gizmos, previews, thumbnails second surface) | 7–10 | |
| 10 | Tests: replace 177 NullEngine and 157 `new Scene` tests, e2e baselines | 6–10 | Partly overlaps stages |
| 11 | Cutover, patch and Babylon removal, floor, docs | 2–4 | |
| | **Total** | **75–114** | About 2× to 3× the 25–40 in 0545 |

Plus a native host (windowing, input, TS runtime per 0541): not included, 10–20 more. Stages 2, 3 and 4 as "parity" are really new features: stage 2 (typed render scene), the frame graph executor, the shadow pass in Rust, pipeline pacing and the view-uniform model. Only 5–8 are port work, with 95 % of the engine's shader text carrying (carry-over estimate).

**Flag and benefit.** From stage 3, `renderCore: "babylon" | "rust"` per pass, default off. The first user-visible benefit is at about stage 3, roughly 20–30 weeks in, only for shadow-heavy scenes (Night City Low has 1,036 draws and 4 cascades of casters). A complete page-thread win for the lit colour pass can't ship before stage 5 (about 40–50 weeks).

## Conflicts

- ADR 0545: stage 5 "spike chooses" and "no stage removes a feature"; WebGL2 parity (0545:97-101,110-113). Needs superseding, not amending.
- ADR 0738: typed arrays rejected (0738:22). ADR 0735 and 0737 (1,762 lines, `replayedDraws.ts`) become obsolete.
- ADR 0540 (Proposed): wgpu "WebGL2" backends; consoles not served by wgpu.
- ADR 0075, 0081: dependency, patch and three.js loader rules; 0088 stays as it is.
- ADR 0169 and 0155: Chrome 113 floor and Android export.
- ADR 0779 and 0783 (Forward+, per-pixel lights): the record leaves it open; the frame graph port depends on it (record open question 1).
- ADR 0821: living gaps in flight; ADR 0824: no reference machine named, laptop is GPU-bound.
- CLAUDE.md: the Babylon rule and the committed-wasm rule; navigation is not touched (`src/plugins/navigation` and `native/nav` don't import Babylon).

## Testing and tooling

- **Rust core:** `cargo test` for extraction, culling, packing, with the TS implementation as an oracle (as 0739 does on 2,000 boxes). Property tests for the layout definition.
- **Images:** a headless adapter: native wgpu (DX12 or software) renders golden frames; web run in Edge. Compare in a fixed colour space with a per-pass tolerance measured as Babylon against itself; the spike found native and browser disagree in 53–260 bytes of 3.7 million (draw-path). Stored goldens need the same GPU class in CI.
- **CI:** a Rust toolchain and wasm-bindgen pin, a GPU runner for goldens, naga validation of every WGSL file (including the Tint-versus-naga uniformity risk), and the size gate.
- **NullEngine's replacement:** a recorded-draw interface on `RenderSurface.diagnostics()` before stage 5; otherwise 177 tests are blocked.
- Profiling tools: stage timing in wasm (timestamps) and the 0825 pass list.

## Cheaper alternatives

1. **Adapter diet first (2–4 months).** The adapter is 38 % of Night City's page thread. ADR 0735/0737/0738 already cut some of it. Target the 10 ms self time (`meshes.ts` 1,635, `meshBatches.ts` 1,255) with a Babylon-free draw path for steady draws through raw WebGPU (the 14,134 lines already doing it). Gate: page thread p50 on Night City High from 18.3 to 12 ms.
2. **Path (a) of 0545** (10–18 weeks): own the scene, shaders and materials, keep Babylon's device layer.
3. **Rust computes, TS issues the calls.** A Rust wasm module does extraction and writes a packed draw stream; a ~600-line TS executor makes the WebGPU calls. The spike shows a draw costs the same from either; this gives the data-processing gain, no wgpu on the web, no pipeline patch. The native path needs a second executor.
4. **Pipeline hitches only:** the frame p99 (40–100 ms) may be pipeline compilation and GC, not the per-frame work; trace the p99 frames before spending 80 weeks.

## Questions for the author

1. What is the page-thread p50 you predict per sample and tier after stage 5, with the profile arithmetic? What do you do if it is 11 ms?
2. Is the item 3 move of world matrices and sorting a hard requirement, given ADR 0012's TS transforms?
3. Who maintains the wgpu fork, and what is the plan if upstream rejects PR 10438?
4. What does the owner want for Android before the WebGL2 path goes: is dropping Chrome 113 acceptable?
5. Why not take the cheapest alternative 1 first and measure again?
6. How does a native host get decoded textures, fonts and UI text with no browser?
7. Which of ADR 0821's open gaps stop while the migration runs?
