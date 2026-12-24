# ADR 0827 technical design, round 2: the architect's review of `api-and-models.md`

Reviewed: [api-and-models.md](api-and-models.md) and [contracts-from-engineer.md](contracts-from-engineer.md) (E1 to E22), against
[architecture.md](architecture.md) and [contracts-from-architect.md](contracts-from-architect.md) (A1 to A26). I also read the four adapter
files the design replaces (`render/babylon/meshes.ts` 1,635 lines, `meshBatches.ts` 1,255, `frameGraph.ts` 955, `replayedDraws.ts` 387) and
`node_modules/@babylonjs/core/Engines/webgpuEngine.pure.js` (Babylon 9.32).

## Verdict

The design is sound, and it is compatible with mine in all but two places: the worker transport and the CPU copies of textures. Its API,
tables, shader contract and task table are more concrete than my contracts asked for. The frame calls and the change protocol differ
less than the brief suggested, and both settle quickly (below). **Blocking:** the worker design (§3.7, the worker option in §11.7) needs
shared memory, and the proof's seam pass (P7b) can't show the per-pass saving the owner asked for. **One error is mine:** A26 says
right-handed, but ADR 0164 made the engine left-handed. The engineer's E12 is right, and I will fix A26 and `architecture.md`.

### Two facts checked in Babylon's source

1. **`flushFramebuffer` recreates the encoders.** `webgpuEngine.pure.js:2382-2405` ends the current pass, finishes and submits both encoders,
   creates new upload and render encoders, restarts the timestamp query on the new upload encoder and resets the bundle list. The engine
   already calls it mid-frame (`clusteredLightCulling.ts:222`) and wraps it (`gpuDraws.ts:52`). So the seam protocol (A19, my §3.2) works:
   Babylon flushes, then the core submits, and queue order is submit order. The method is marked `@internal`, so every Babylon upgrade
   must check it, as it already must for the `_renderEncoder` reaches.
2. **`WebGPUEngine` takes no outside device.** `initAsync` (`:411-459`) always calls `navigator.gpu.requestAdapter(this._options)` and then
   `adapter.requestDevice(descriptor)`, and nothing in the options takes a device. There are two ways to hand it one: the spike's
   `requestAdapter` shim, or a few lines added to the existing `@babylonjs+core+9.32.0.patch` (an `options.device` that skips both calls).
   I recommend the patch, because it's explicit and the project already maintains that patch. P7a then shrinks from 3 days to about 1.5,
   and its acceptance becomes "the patch line, and the core draws into a Babylon texture".

## Contract status: A1 to A26 in their document

| # | Status | Change needed in `api-and-models.md` |
|---|---|---|
| A1 | partly | Build `abi_table!` as an extension of `myco-wire` (difference 2), not a separate mechanism. The hashed `ABI_VERSION` is better than a bumped number: I adopt it. |
| A2 | partly | §3.2: list every handle kind with its owner (light, view, pass, pipeline, scene, surface). Make the free list FIFO and retire a slot when its generation wraps (difference 5). |
| A3 | partly | §5.1: `plan` becomes A0. Its scratch is reserved by `frame_begin` from capacities the host passes. Add `execute_seam(seam)` for stage (c). See issue 3 for `execute`. |
| A4 | partly | 224 B a drawable against my 160 B is fine, but say so: my §6 scales by 1.4. Add the decal and probe tables and the submesh ranges by name. |
| A5 | partly | Add a `fullResync` flag in `FrameSettings` (the recovery path after a new instance). State that dirty lists travel as packets in the worker build. |
| A6 | **not met** | Define the frame arena: quad batches, dynamic meshes, decal volumes, per-view values, screen layers. Hooks after `plan` write arena records and per-view rows only (difference 1). |
| A7 | partly | Split view planning out of `plan` (`plan_views`, in an `rc-plan`-style crate that needs no culling results), so the page can run it in the worker build. |
| A8 | partly | Keep a separate error ring (difference 4). Panic text goes in the 4 KiB buffer, because the 48-byte payload can't hold it. |
| A9 | met | Only the staleness rule changes (E2 below). |
| A10 | partly | §5.4 keeps CPU copies of texture bytes in core memory. That conflicts with my memory model (issue 2). Add per-asset flags: kept for picking, kept because generated, or re-fetchable through a host handle. |
| A11 | partly | `render-device` is listed but not specified. Specify asynchronous pipelines polled to Ready or Err, readback by poll, texture import and buffer/texture export, and no `Promise` in the trait. |
| A12 | partly | Waits on E14. Add the clock, log, panic buffer and external-image import to the `HostVTable` list. |
| A13 | met | Add: modules de-duplicated by the hash of their resolved text; my §5.2 watchdog (drop to 1 a frame after a rAF gap over 100 ms). |
| A14 | partly | Add a "half" column to §6.3 (vertex, surface, lighting, output) and a shading-model declaration for hair, skin and eye (difference 6). |
| A15 | partly | Mark `prepareViews` and `fitView` as stage (a) to (b) only. After (b) no plugin feature reads culling results, so the worker build holds. Rename the hook phase `afterPlan`, as mine is named. |
| A16 | partly | Define `PassSpec` (E7). |
| A17 | met | I accept "no new public field before (c)". My `coreMs` and the other new fields become optional, and each needs a record when added. |
| A18 | partly | Make it a public field `Graphics.deviceState` with a record, not only a `diagnostics()` value. |
| A19 | partly | Add seam ids, the call order, shared-texture usage flags, the identity check, and what the two checks above found. |
| A20 | **not met** | Difference 8. |
| A21 | partly | Use one label scheme: `<pass>/<feature>/<asset-or-view>`. Three parts name more in PIX than `<scope>/<name>`. |
| A22 | not met | Generate my §5.2 constants from `render-abi` into the TS file. |
| A23 | met | `render-null` and `diagnostics().draws`. |
| A24 | met | `CoreMemory.acquire`. |
| A25 | conflict | Difference: copy the palette, and link the anim crate only if the copy costs over 0.1 ms p50. Linking would make the animation system's module the render core's, which is a cross-domain dependency the architecture skill forbids without measured need. Change B8 to match. |
| A26 | theirs is right | I change mine to ADR 0164: left-handed, +Y up, +Z forward. |

## E1 to E22: where `architecture.md` answers, or what I will add

- **Already answered (I'll add the cross-reference):**
  - E5: §5.2 and §6 (start at 64 MiB, grow in 64 MiB steps, ceiling 1 GiB desktop and 256 MiB Android est.; their 24 MB per 1M vertices agrees with my 18 MB per 1M triangles).
  - E9: §2.3, §3.3, §5.2.
  - E11: §9, A12, and the device-loss path with a new instance plus `fullResync`; nothing survives in the core.
  - E15: §1.1 rows 7 and 8, §3.6, §5.2. Picking has both forms: CPU `query_ray`, and GPU ids as late readbacks.
  - E16: §7.5, which agrees with them.
  - E17: §7.4.
  - E18: §2.5. Handles are per page; their per-scene column regions fit.
  - E22: §10.
- **Answered differently (theirs changes):**
  - E1: §4. View planning and queries run on the page, everything else in the worker, over T2 packets. Plugin inputs don't arrive a frame late.
  - E2: §4. Queries see every write made before the call. `rc-query` recomputes bounds for dirty rows when asked, as Babylon computes world matrices on demand today. Their rule, "latched at the last `plan()`", would make editor picking lag a moved selection.
  - E13: A25.
- **I will add:**
  - E3: the phase list, and a dev assert that drawable and light dirty lists are empty after `plan`.
  - E4: the fields of the view plan table. Drawn size comes from `rc-plan`, using `drawnSize.ts`'s rule and the dynamic-resolution controller.
  - E6: the two checks above, written into §3.2.
  - E7: pass order as data, from ADR 0779's queue table.
  - E8 and E20: a features and limits table in §10. I accept their four bind groups.
  - E10: budgets for `plan` (≤ 1.0 ms) and `execute` (≤ 1.5 ms) on Night City High (est.).
  - E14: I defer it to ADR 0541 and say so.
  - E19: the controller reads `FrameDone` GPU time from the result ring, with 10 % headroom.
  - E21: I accept their §6.1 and cite it.

## The ten differences

1. **Frame calls.** They match: their `CoreHost.beginFrame` is mine. What differs is that their `plan` may allocate (A1, "scratch"). Theirs changes: `plan` becomes A0. I change too: my rule that `execute` "never allocates" can't hold, because wgpu allocates in linear memory while it encodes. The rule becomes: `acquire()` after every export that calls wgpu or allocates, at 0.45 ns a check. No view is written between `execute` and the next `beginFrame`, so this is safe.
2. **One layout definition.** Theirs is right for tables, because `myco-wire` describes row records (AoS) with opcodes, not columns. But a second macro family makes two mechanisms. The fix: add a `wire_table!` struct-of-arrays declaration to `myco-wire` beside `wire_record!`. Results, errors and T2 packet headers stay `wire_record!`, and one generator emits `abi.generated.ts` and `render.h`.
3. **Change protocol.** I adopt theirs: struct-of-arrays columns with per-group dirty lists. My staging store becomes their columns, and my dirty log becomes their lists. I keep my constraints: the core reads only inside `frame_begin`/`plan`; `fullResync`; packets.
4. **Results.** I adopt their 64-byte record format, but in two rings. "Drop the oldest non-critical record" isn't a ring operation: it needs compaction under overflow, exactly when it is least affordable. An error ring that is never overwritten does the same job with no scan.
5. **Handles.** 22 bits give 4.19M rows, 42 times my 100,000-entity design point: enough. Ten generation bits are not, with a LIFO free list. A slot reused every frame (pooled drawables, decals) wraps in 17 s at 60 fps, and a stale handle then writes into another live object without being counted. Keep 22/10, but use a FIFO free list and retire a slot whose generation reaches 1,023. That costs about one row per 17 s of worst-case churn (est.), and makes this kind of aliasing impossible.
6. **Shader slots.** Their 43 slots are fine. My split is a column, not a renaming (A14 above). Their E16 assumption already isolates the per-light slots. The column makes that checkable.
7. **Proof size.** There is no contradiction: 9.6 pw is about 4.8 calendar weeks for two people, inside the ADR's 4 to 6. The smallest proof that still answers the three checks:
   - P4b narrowed to per-pass lists for thin batches (4 days, not 5);
   - P7a done by patch (1.5, not 3);
   - P7b draws the main light's cascades instead of VSM pages (same 5 days);
   - P8 reuses the shared-memory spike page (3, not 4);
   - add 2 days to P6 for the scalar-against-SIMD arm.

   Total about 44.5 days = 8.9 pw.
8. **Worker transport.** Their ABI can support T2, because dirty lists are per row and handles are plain integers. But §3.7 assumes one shared memory, which needs cross-origin isolation on every host. Change §3.7 and the worker option: T2 packets by default, T1 when `crossOriginIsolated`, `plan_views` and queries in a page-side module. Price: their 4.6 pw plus about 1 pw for the page-side module (est.).
9. **Budgets.** Their 18.3 → 16.5 ms result at (b) holds, but by the wrong factor. 0.67 is the premise reviewer's; Night City High's inflation is f = 1.21 (factor 0.83). Corrected:
   - What moves at (b): 60 % of `meshes` and `meshBatches` (1.76), `virtualShadowCasters` 1.62, light culling 0.41 and fog 0.40, so 4.19 profile ms. The `Synced` comparison stays in TS.
   - Saving at s = 2: 2.10 profile = 1.73 bench ms.
   - Plus LOD (part of the neutral 3.87, about 0.3, est.), less the cost of feeding the core's lists into Babylon's thin-instance buffers (0.1 to 0.3, est.).
   - Result: about 16.5 ms. Their arithmetic should be replaced with this.

   The trajectory both documents should print:

   | Point | Renderer CPU, Night City High |
   |---|---|
   | Today | 18.3 |
   | Proof | ≤ 17.3 (gate) |
   | (b) | about 16.5 |
   | (c) | about 15 |
   | End of (d) | 8.7 at s = 2 |

   The (c) figure comes from removing Babylon's per-pass and per-draw work for the cascades, prepass and VSM: about 25 to 35 % of 7.34 profile ms, less the core's cost for those passes (est.). The large step at (d) is real, and the gates must say so.
10. **Totals.**
    - Too low:
      - B3, the parity list: 5 → 8 days. `meshes.ts` alone carries crossfades, debug tints, lightmap batches and debug views, pools and per-pass sources.
      - D8, 14,134 lines of raw-GPU kernels: 6 → 8 to 10 pw if their dispatch logic moves to Rust. Or keep them as data-declared compute passes (A16) and say so.
      - The stage cost tables (owner addition) and the SIMD arm: about 0.5 pw.
    - Too high: P7a and P8, as above.
    - Net change: about +3 to +5 pw, which still sits inside their 19 pw reserve.

## Issues

1. **Blocking. The worker needs shared memory** (§3.7). Change as in difference 8.
2. **Major. CPU copies of texture bytes** (§5.4). Keeping them would put hundreds of MB in wasm memory, against a 1 GiB desktop ceiling and 256 MiB on Android (est.). Drop textures after upload and re-fetch them through the host after device loss. Keep generated content only. (My §6.)
3. **Major. Memory growth inside `execute`.** Both documents need the corrected rule from difference 1. Their `MAY_GROW` list must include `execute` and every A2 export.
4. **Major. Handle pool starvation.** With 256 pre-allocated handles and "retry next frame", a level load of 20,000 drawables takes 79 frames to appear. `create` must fall back to `table_try_alloc` (A0, which succeeds while reserved capacity remains), and loaders call `scene_reserve` with the scene's count before `acquire()`.
5. **Major. The proof's seam pass can't show the per-pass saving** (owner addition). `replayedDraws.ts` already replays steady draws as bundles, so the Babylon cost that remains is the first full draw of each pass, each pass's render-target and render-list work, and the per-object `_evaluateActiveMeshes`. P7b should draw the main light's cascades, with renderer CPU and `passMs` measured interleaved before and after. Cascades beat the depth prepass because they use the same caster lists P1 builds and need only depth and cutout shaders, and their result is sampled by Babylon's materials, which tests the shared-texture direction the seam needs. VSM pages move in (c).
6. **Minor.** `MaterialHost.setValue(name)` looks up a string on every call. Cache name to offset per shader in TS, as `shader_layout` allows.
7. **Minor.** §7.2 should state the owner's SIMD rule outright: simd128 always on (ADR 0543); the same portable vector type maps to SSE and NEON natively; P6 and P9 report scalar and SIMD builds of the moved code, so the spike's "2 to 4 times" becomes a number.

## What my document must add (owner additions, plus my own errors)

- §1 Build and §8 P1: simd128 always on, the same portable vector type for SSE and NEON, and the proof measuring scalar against SIMD.
- §8 P2: cascades in place of VSM pages, with renderer CPU before and after; VSM moves to (c).
- §11: columns for each stage's removed costs (per draw in a pass, per pass, per object per frame), the costs that remain, and the expected renderer CPU. Removed costs by stage:
  - (b) removes TS per-object work only.
  - (c) removes Babylon's per-pass and per-draw work for the moved passes only.
  - (d) removes Babylon's per-object work, because Babylon walks its scene for any pass it still draws.
- A3, A26, §4 (queries), and the two Babylon checks in §3.2.

## Agreements

- Columns written in place.
- The hashed ABI version.
- The `CoreMemory.acquire` shape.
- Four bind groups by change rate.
- Draws skipped while their pipeline is pending.
- The 43 slots as a function per contributor, with no regex.
- The shader pack outside the wasm.
- `render-null` with `diagnostics().draws` in place of NullEngine.
- The committed wasm at gates only.
- Stage (a) first.
- The fork gate at the end of (c).
- The critical path of about 48 weeks.
