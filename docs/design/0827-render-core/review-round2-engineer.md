# Round 2A: senior engineer's review of `architecture.md` and `contracts-from-architect.md`

Read first, as asked: `meshes.ts`, `meshBatches.ts` (headers and member lists), `frameGraph.ts`, `materialLibrary.ts`, `replayedDraws.ts` (headers), `draw-path/README.md` findings, ADR 0821 rows 30 to 38, `boot/README.md` pipelines and device sharing, `native/common/wire`, and `node_modules/@babylonjs/core/Engines/webgpuEngine.pure.js`.

## Verdict

Approve with changes. The architecture answers every blocking point of the first round (return paths, seam order, failure, staging, worker without shared memory) and I would build from it. I found two blocking problems it does not see (Babylon cannot be handed a device; the proof's seam pass cannot show a per-pass saving) and a gate that its own model misses. Most differences between our documents are small. I give way on frame calls, change protocol, result rings, surfaces, the layout mechanism and pacing; I keep my position on the slot count, the proof's size and the estimate.

## 1. Contract status

**My E1 to E22 against `architecture.md`**

| | Status | Change needed in `architecture.md` |
|---|---|---|
| E1 threading, worker | met (§4) | none. Their page-side `rc-plan` is better than my "plan in the worker". I change my §3.7 and §11.7. |
| E2 query staleness | met (§1.1 row 9, §3.5) | none. Queries read the staging rows, so they are live; render-derived data is at most 1 frame old. My "latched at `plan`" goes. |
| E3 late columns | partly | §3.1: say that features write only arena records and the store is read-only after `beginFrame`. |
| E4 plan summary fields | partly | fields are only in A7; list them in §3.1 (I will define them). |
| E5 memory budget | met (§5.2, §6) | none. Their 160 B row equals my 224 B minus the 64 B `prevWorld` the core keeps itself. I take their picking-geometry basis (18 MB per 1M triangles). |
| E6 device, seam, loss | partly | §2.2 and §3.4 assume a shim hands Babylon the device. It can't (issue 1). Add the Babylon patch. |
| E7 pass declaration format | not met | §10 names plugin passes, but there is no `PassSpec` record (name, kind, reads, writes, queues, size source, culled when unread). Add it. |
| E8 bind groups and limits | not met | nothing on group layout or per-stage limits. Add my §6.5's four groups and a limits table, or state a different layout. |
| E9 pipelines | met (§2.3, §3.3, §5.2) | none |
| E10 gates | partly | the 8.0 ms gate fails the document's own model (issue 3). |
| E11 panic, restart | met (§2.1, §9) | none |
| E12 conventions | not met | A26 is wrong (issue 4). |
| E13 linking | met (§1) | none. Copy palettes and measure first; I take that over my "link anim". |
| E14 native host | partly | A12 lists imports; `HostVTable` fields come later. Acceptable. |
| E15 result queue | met (A8) | see difference 4 |
| E16 deferred seam | met (A14, §7.5) | their 4 to 8 pw; I make it 6 to 10 (the PBR template split). |
| E17 pacing | met (§7.4) | none. I drop `maxFramesInFlight` for the page build: the reverted attempt lost fps (0821 row 30). |
| E18 instances | met (§2.5) | none |
| E19 dynamic resolution | partly | A7 says `rc-plan` needs no render results, but the controller needs last frames' GPU time. Say it enters through the result ring and that in the worker build it arrives a frame late. |
| E20 GPU features and limits | partly | "union of features and limits" is not a list. Add one. |
| E21 shader pack | partly | add pack format, version check, dev reload. |
| E22 debug | met (§10) | none |

**Their A1 to A26 against `api-and-models.md`**

| | Defined? | What I add or change |
|---|---|---|
| A1 layout | §4.1, different mechanism | difference 2 |
| A2 handles | §3.2 | add scene, surface, pass, pipeline, light handles; keep 22+10 bits |
| A3 calls | §5.1, §5.2 | adopt `beginFrame(capacities)`, add `executeSeam`; difference 1 |
| A4 store tables | §3.3 | add probe, decal, tier settings, palette rows; adopt their "core keeps last matrices" |
| A5 change protocol | §3.1, §3.2 | difference 3 |
| A6 frame arena | no | add: quad batches, dynamic meshes, decal volumes, per-view values, screen layers as `myco-wire` records |
| A7 view plan table | §3.3, §3.5 | add the field list |
| A8 rings | §3.6, one ring | difference 4 |
| A9 queries | §5.1 | return submesh and distance; read the staging rows |
| A10 assets | §5.1 | add residency states, keep-for-picking flag, re-fetch handle, format list |
| A11 device trait | §7.1 | add async pipeline poll, readback poll, raw handle import and export |
| A12 host interface | §5.3 | add clock, log, 4 KiB panic buffer |
| A13 pipeline requests | §3.4 | add priority, progress, 2 modules and 2 pipelines a frame, adaptive |
| A14 slots | §6.3 | split: 20 surface slots, 13 lighting slots (33), plus the 10 `CUSTOM_*`; a shading-model id for hair, skin, eye. Lighting-slot code may read only what a G-buffer holds. Keep a compatibility prelude (`uniforms`, `fragmentInputs`) for one release, with the rename script. |
| A15 plugin interface | §2.2 | rename my three hooks to their `afterPlan`; `drawables` writes only in `sync`; hooks after `plan` write the arena only |
| A16 plugin passes | §2.2 `PassHost` | add queue membership, size source, "culled when unread" (gap 32) |
| A17 stats | §1 | adopt their seven new fields, with a record. I had said none. |
| A18 device state | §5.4 | change `Graphics.deviceLost` to `Graphics.deviceState` plus an event |
| A19 seam | P7, C2 | add their protocol and identity check |
| A20 worker transport | no | difference 8 |
| A21 to A24 | §7.5, §10.3, §4.4 | add the diagnostics field list; a constants table generated from the layout crate |
| A25 palettes | §3.3 | copy, measure, link only above 0.1 ms |
| A26 conventions | §3.3 | mine is right and theirs is wrong (issue 4) |

## 2. Issues

1. **Blocking: Babylon can't be given an outside device.** `WebGPUEngine.initAsync` calls `navigator.gpu.requestAdapter(this._options)` and `adapter.requestDevice(...)` itself (`webgpuEngine.pure.js:416,454`); there is no device option. After a loss it runs `initAsync` again (`:491`). A shim on `navigator.gpu` leaves a second, Babylon-made device after any loss, which breaks "one device" and §3.4. Change: add an `externalDevice` provider to the engine's existing patch hunk in that file (about 20 lines, est.); the provider returns the host's current device and awaits its recovery. wgpu still needs the shim (no adopt constructor, `survey.md` §2). This answers P7a: it is not a hack but a patch we already have the mechanism for.
2. **Blocking: the proof's seam pass shows no per-pass saving.** The VSM raster already uses the raw device (SURF §4). Replace it (my P7b, their P2) with a shadow cascade or the depth prepass drawn by the core in place of Babylon's task, with renderer CPU measured before and after, plus picture and GPU time. It needs caster geometry uploaded to the core, a depth shader, and one async pipeline. This also proves the seam order.
3. **Major: the 8.0 ms gate misses the document's own model.** §5.1 gates every 60 fps tier at 8.0 ms, taken from the tech demo's High (8.2). §7.1 predicts 8.7 ms on Night City High at *s* = 2, whose budget is 10.5. Change: per sample-and-tier budgets, or say Night City needs *s* ≥ 2.3.
4. **Major: A26 is wrong.** ADR 0164 replaced ADR 0014: the engine is left-handed, +Y up, +Z forward (`useRightHandedSystem` dropped, ADR 0075 header). A wrong handedness constant is a silent image error. Change A26 and cite 0164.
5. **Major: the model has no per-draw cost for the core.** §7.1 puts 0.76 profile ms on device work and models only High. Night City Low is 1,036 draws with bridging at 3.4 ms (PS). Replay machinery (`replayedDraws.ts` exists to avoid Babylon's per-draw material walk) is a per-draw-per-pass cost the core also has: version compare, bind group lookup, uniform write. Change: add Low, Ultra and tech-demo rows and a ±1.5 ms band; label *s* = 2 as scalar and unmeasured on engine code.
6. **Major: (b) is wider than it looks.** `meshes.ts` (1,635 lines) and `meshBatches.ts` (1,255) keep three modes: `auto` (Babylon `InstancedMesh`, thin only while the visibility stage runs, ADR 0544), `thin` and `off`, plus crossfade, tints, lightmaps and debug keys. The editor's per-object policy keeps Babylon objects. So (b) removes the per-object cost only for steady thin batches, and Babylon's thin-instance buffers hold references to the arrays given to them, so they must be re-pointed after memory growth. Change §11 (b) from "every content kind" to meshes, casters and light lists; others follow in (d). I add 5 days.
7. **Major: the material library is in nobody's plan.** `materialLibrary.ts` (467 lines) composes seven parts (assets, copies, texture copies, script materials, renderer overrides, probe copies, textures) over `materialResolution.ts` (485); SURF §5 sizes it M. I add a 3-week package to stage (d); name it in §11.
8. **Minor: `myco-wire` records carry a 4-byte header per row** (record.rs:8) and align to 4. Right for rings and arenas; wrong for the hot store (difference 2).
9. **Minor: §4 says worker `rc-plan` reads GPU-dependent sizes** (issue E19 above). Covered by that change.
10. **Minor: §7.1's "WebGPU and DOM calls unchanged"** is right (0.55 µs a draw, `draw-path` finding 3), but it is also the floor: after (d) it is 1.92 profile ms of the 10.5.

## 3. The ten differences

1. **Frame calls: theirs.** `beginFrame` as the only allocator and a reserved arena is stricter than my "refill pools, then `plan` may use scratch". I adopt it, add `executeSeam`.
2. **Layout: reuse `myco-wire`, extended.** It is fixed-stride, versioned, little-endian, no dependencies, with a TS generator pattern (`anim-wire` `gen`). Use it for every record (rings, arena, packet, requests, settings, lights). It doesn't express columns; add `wire_columns!` to it for the hot store (additive; `anim` and `tween` unaffected). `abi_table!` goes. `ABI_VERSION` = hash of the family versions.
3. **Change protocol: theirs, with a mask.** One log of written rows, read only in `plan`, plus a per-row dirty-mask byte (transform, mesh, material, flags, params). The writer appends only on 0→non-zero, so the log has no duplicates and a packet merge is a mask OR. Cost to the writer: an OR and a compare (unmeasured; P3 measures).
4. **Results: theirs.** Two rings; an error ring that is never overwritten is a real gain over my single ring. Variable-size records at 8 bytes of header beat my 64-byte slots.
5. **Surfaces: theirs.** One core per page, scenes and surfaces; same as my "shared device", with clearer naming. My `core_create_scene(kind)` becomes scene and surface handles.
6. **Slots: split now.** 33 = 20 surface + 13 lighting (counted from `pbrInjection.ts`). Hair, skin, eye and many-lights plugins write lighting slots against `SurfaceCtx`, so they port once.
7. **Proof size.** Smallest proof that answers the three checks, 44 days (8.8 pw of effort; about 5 weeks for two people in two tracks, which is the ADR's calendar). In place: P1 3 d (reuse `myco-wire`), store and writer 5, cull 3, batching 5 (Night City main view and four cascades only; no fade, lightmap or tint keys), link `vis-cull` 2, feed Babylon 4, harness 3 = 25. Seam: device patch 3, core-drawn cascade 6, measure 3 = 12. Worker page 3. Report 1. **Cut:** the VSM raster (5 d), the generator task (2 d), the parity list, aux hooks. I don't think it goes below about 40 days honestly.
8. **Worker packet.** Yes, my ABI supports it: per-row dirty groups already say which columns changed. Missing: `packet_pack` and `packet_apply` exports, generated from the column descriptors, a dirty bitmap beside the log, and the page-side store module. Cost about 1.5 pw (est.); it adds to the worker option's 4.6 pw.
9. **Renderer CPU at the end of each stage, Night City High, bench ms** (today 18.3; estimates, none measured on engine code): proof and (b) **about 16** (15.5 to 16.7; the adapter logic that moves is 5.4 profile ms; at *s* = 2 and 60 % moved, 2.6 bench ms is the ceiling); (c) **about 14** (13 to 15: Babylon's per-draw walk and bridging leave for the moved passes, less about 0.1 ms a seam); (d) **8.5 to 10** (theirs 8.7); (e) the same plus UI. Tech demo High, today 14.7: (b) about 14, (c) about 13, (d) about 7 (theirs 6.9). The two documents agree at the end; the middle points are mine alone.
10. **Estimate re-check.** Up: B3 +3 d (three modes, issue 6), B7 +2 d (re-pointing buffers), C2 +2 d (injecting core tasks into `BabylonFrame`, 81 task references), a 3-week material library package (issue 7); down: P2 and B1 save 3 d by reuse. Total **about 124 pw** (was 120.4) plus 19 reserve. I keep it above both reviewers: I counted packages, they didn't.

## 4. The owner's additions, in my document

- **SIMD:** the core builds with `simd128` on, as `native/visibility` does (ADR 0543). The proof measures the moved code scalar and SIMD. My §7.2 gets this; check whether `vis-raster` has a vector type to reuse for SSE/NEON. SIMD helps loops over bounds and matrices, not hash lookups or pointer-chasing bookkeeping; most of the gain at stage (b) comes from data layout and no per-object allocation, which no SIMD supplies.
- **Proof pass:** issue 2.
- **Stage table of Babylon costs** (to add to my §11): *proof, (b)*: removes the per-object-per-frame cost (sync, bounds, culling, batching, caster lists) for steady thin batches; per-draw and per-pass costs stay. *(c)*: removes the per-draw and per-pass cost for the moved passes (cascades, prepass), and their bridging; others stay. *(d)*: removes per-draw and per-pass for all passes, the bridging files and Babylon's bookkeeping; what remains is the WebGPU call per draw, the TS writer, plugin features and UI. *(e)*: removes the GUI and editor per-object path.

## 5. Agreements

Staging store with a log read only in `plan`; one core per page; `rc-plan` and `rc-query` GPU-free; two rings; asynchronous pipelines at most two a frame with module de-duplication; the one recovery path; the failure table; shader pack as data; benchmark method (§7.6); the Babylon guest seam order; the worker proof check P3.
