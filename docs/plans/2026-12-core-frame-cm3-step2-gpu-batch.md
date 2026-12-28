# CM3, wave 2, step 2: the GPU batch

Everything of step 2 and its fix rounds was built in a cloud session with no GPU: unit tests on the null device,
naga, `cargo test`, `tsc`. **No draw of it has been seen.** This is the one batch that runs on a machine with a
GPU (the owner's backup laptop), once, after the fix rounds are merged. The coordinator keeps it true as tasks
merge; [the register](2026-12-core-frame-cm3-review-findings.md) says what each item is about.

**First pass run 2026-12-28** on the owner's laptop (AMD Radeon 860M): results in the build log ("Step 2's GPU
batch, first pass"), the six fixed specs and the two shadow fixtures' second comparison included. Still to run
there, when the owner chooses: the editor checks by hand (FX26, FX27, FX30); Q17's and D37's questions.
**D19's frame times are not measured** (the owner, 2026-12-28: no older build on the laptop; continue building).
**Step 2 is closed** with that: wave 3 runs.

## Before anything

1. A clone on `claude/quirky-bell-s3hug7` at the integration branch's head; `npm ci`; `npm run test:e2e:install`.
2. `NODE_OPTIONS=--max-old-space-size=8192 npm run build` (typecheck, player, editor, engine).
3. `node native/render/build.mjs --check` prints `hash ok` (the committed modules are the sources').
4. The harness's default browser is `msedge`; `--browser chromium` elsewhere. Copy the harness's output out of
   `test-results/` before any Playwright run (Playwright clears the folder).

## Fixtures, each: export, then run

`npm run export -- tools/render-core-frame/fixtures/<name> --out test-results/<name>-export`, then
`node tools/render-core-frame/run.mjs --project <name>`.

| Fixture | What to read | Expected |
|---|---|---|
| `basic3d` | the regression | unchanged within tolerance (FX6) |
| `shadows3d` | the regression | pictures as before; `shadow.cascades` rows differ from Babylon's (FX3: the fit, the texel grid, the depth range), `shadow.plain` only where a caster is nearer the sun than the box |
| `shadowplane3d` | the hand-computed depths (recomputed by FX3) | its own proof rows pass |
| `cameras3d` | split views | inset at 845,29, 409×245 (Babylon 844,30, 409×244); overlay at 26,446, 384×245 (Babylon 25,448, 384×244); own-target rows say `sizes differ`; borders differ by up to two pixels (FX6: edges rounded once) |
| `static3d` | static blocks, HLOD | unchanged after FX7 |
| `lightmap3d` | D5a | lightmapped surfaces as Babylon's |
| `vertexcolour3d` | D3′ part B | as Babylon's |
| `graph3d` | D6, FX2 | as Babylon's; a graph's normal in the mesh's tangent frame |
| `hairskineye3d` | D18′, FX2, FX6 | skin highlights closer to Babylon (F90 follows the factor) |
| `straightalpha3d` | FX8 | geometry matches Babylon; only the two unlit cards differ in colour |
| `crowds3d` | D8c′, FX1, FX1b, FX4 | 42 agents, tiers 8/8/10/16, no `NOT IDLE`; the cascade's depth range holds the crowd |
| `clusters3d` | D8b″ (and FX12 when merged) | `node tools/render-core-frame/run.mjs --project clusters3d --stations scene,yaw15,low` prints `station low:` and `ok frame.clusterTriangles … > 0`; images agree with Babylon, the cluster counters differ by design |

**Differences from Babylon that are right (R107), to be written as not-the-reference entries from this run's
evidence, not before:** every fixture's `shadow.cascades` rows (Babylon measures a cascade's ball through an
inverted f32 matrix, so its size changes as the camera turns, and ends the depth range at the casters: S3, S4);
`cameras3d`'s rectangles (P6); the clusters' counters (Babylon: a 512 × 256 linear pyramid and level queues; the
core: a view-sized pyramid and two phases); normals under shear, HLOD fades and occluders where a fixture shows
them.

## Browser specs

`npx playwright test --project=chromium <spec>` for `render-core-d18`, `render-core-d3`, `render-core-d5a`,
`render-core-d6`, `render-core-d8c`, `render-core-d8b` (prints `[render-core-d8b] clusters3d: core against
Babylon: …`; never run before), `render-core-fx8` (1 passed; four `[render-core-fx8] Babylon:` and four `the
core frame:` lines; twins within 16; `emission hidden` within 24 of 200,100,50; `unlit hidden` not black), and
the core frame's smoke spec (`render-core-frame`). D3′ part A's "changes no picture" check.

**Earlier specs whose code the fix rounds changed, run once as regressions:** `render-core-c20` (local shadow
maps: FX4's failure handling), `render-core-d24` and `render-core-d24b` (static blocks, HLOD fades: FX7),
`render-core-o1` (occlusion: FX7), `render-core-device` (device loss: FX10), `render-core-w12a` (the worker's
uploads: FX10), `render-core-lists` (the draw lists: FX5 when merged), `render-core-d2` and `render-core-s0f`
(the shader key and group 2: FX1, FX6). The fixture `instances3d` as a regression for the instance room.

**A core call that throws (FX13 and FX17; D10, D12, D19; never run in a browser).** In
`render-core-frame.spec.ts`'s page, beside the device-loss case.
- **Page path:** patch `GPUQueue.prototype.submit` to throw once. Expect, once each:
  `[myco] the render core threw or trapped (a call into the module threw TypeError: <text>): its module instance is
  dead. The core frame starts again on a new instance and a new GPU device, and draws this World again from its
  rows after a few frames not drawn (restart 1 of 3 in a row).` and `[myco] the graphics device was lost:
  <browser's text>; asking for another.`; `Graphics.deviceState` ready, lost, ready; the scene back.
- **Worker path** (patch `submit` inside the worker): `[myco] Graphics.renderCore.worker is on, and the core
  frame's worker failed once it presented (the render core threw or trapped (…)): a new worker takes its place
  (restart 1 of 3 in a row).`; no "graphics device was lost" line; the state still ready, lost, ready.
- If wgpu panics instead of the browser throwing, the reason reads `the module panicked: …`.
- **No `RangeError` from a synchronous `WebAssembly.Instance`** (D12: if there is one, the restart must
  instantiate asynchronously; a fix task before the step closes), no unhandled "closure from previous WASM
  instance", no unhandled rejection from a lost or map callback of the dead instance (D19).
- Three throws in a row: one final error, `Graphics.deviceState` `"unavailable"`.
- **D19's cost:** frame times of `basic3d` and `shadows3d` at the commit before `Merge FX13` and at the head
  (every export now goes through one wrapper).

**After fix round 3:** `graph3d` and `hairskineye3d` again (FX15 moved their value blocks: no picture change
expected); `clusters3d` (FX12: no storage-buffer validation error, `frame.clusterTriangles > 0`, no
`MemoryRefused`, no "cut short"; a clamp warning only where the device's binding limit is under the tier's
`clusterMemory`; the real device's `limits` path in `CoreHost.deviceLimit` has never run); `static3d` and
`impostor3d` (FX5's C10: more pipelines made ahead, no hitch at a fade's end).

**After fix round 3, continued (FX9, FX14, FX16, FX18 to FX30).**
- **FX9 (the host's rows):** `static3d`, `crowds3d`, `lightmap3d`, `basic3d`, `instances3d`, `shadows3d` as
  regressions; specs `render-core-lists`, `render-core-o1`, `render-core-d24`, `render-core-d24b`,
  `render-core-d8c`, `render-core-c20` once more (their row writers changed).
- **FX14:** `crowds3d`: a crowd with no other caster in the scene now casts (if a station shows one).
- **FX16:** `clusters3d`: vertex colours on clusters (a coloured cluster mesh reads its colour); `crowds3d`: the
  normal target's alpha carries the crowd's flags (no change in the picture; the hair, skin and eye lobes on an
  agent if the fixture has one).
- **FX18 (refusals by name):** no line starting `[myco] the render core reported an error:` in any fixture's
  console (**any such line is a finding: copy it whole**, it names the pipeline or the material and the
  rule). The browser's own validation errors (uncaptured): note each with its fixture; until FX22 a refused
  bind group on a real device invalidates the frame's commands without a named line (Q4, V8). `static3d`:
  a cell reads drawn only after its pipelines are made: no frame with neither proxy nor cell during streaming
  (step the camera across a cell boundary; on the worker path this hole is still open until FX23: Q2).
- **FX19:** `graph3d`, `hairskineye3d`, `crowds3d` as regressions (shader ids of assets moved; no picture
  change expected). No fixture has a hashed cutout on a crowd.
- **FX20:** the restart cases above: with one surface, ready, lost, ready unchanged; a start that throws during
  a loss prints `…and the start threw <error>`. In the editor: a tile whose core fails to start does not turn
  the played game's `Graphics.deviceState` to `"unavailable"`.
- **FX21:** `clusters3d` (`--stations scene,yaw15,low`): `frame.clusterTriangles` > 0, no validation error, the
  picture unchanged; the buffer `clusters.corners` is 48 bytes (was a vertex a corner); **stride 0 with one
  vertex has never run on a real driver** (K26: if a driver refuses or misdraws it, that is a finding for the
  seam, not for the fixture); `crowds3d` again (its pipelines took the same change), and `render-core-d8b`.
- **FX22 (the device's rules in the built module):** the first runs of `render-device/src/groups.rs` on a real
  device: a bind group the module refuses reads `material row N is not drawn: the device refused the bind
  group …: <rule>` (the page puts the material's file for the row). **Any such line in a fixture that drew
  before is a finding against the rule, not the fixture** (a rule stricter than the browser's stops a material
  the browser would draw): copy it whole. What stays the browser's alone (a frame lost, no named line): layout
  limits, a group against its pipeline, minimum sizes a shader derives, dynamic offsets, read and write
  conflicts, out of memory. A mesh the device refuses is said by row and tried again each frame.
- **FX23 (the worker path):** with the project's `Graphics.renderCore.worker` on (as `render-core-w12a` runs it): `static3d`: a streamed cell's
  proxy stays until the worker's pipelines are made (no frame with neither); a refusal's line names the
  material's file, on the page's console; after a page half's restart no object draws at another's LOD level
  or mid-fade. A re-attach that throws: `the render core could not be attached to the replacement GPU
  device: the attach threw <error>`, then a restart.
- **FX24:** after `npm run build`, for each `F` of `crowds3d`, `graph3d`, `lightmap3d`:
  `npm run export -- tools/render-core-frame/fixtures/F --out test-results/F-export`, then
  `node tools/render-core-frame/run.mjs --project F`: exit 0, no refusals, the report's rows as the last
  run's. `clusters3d`: no page refused (a refused root draws the mesh plain, with a warning). No fixture has
  a hashed cutout on a crowd: K30 (the dither holds still on a moving limb) is judged by eye on one made
  there, or left to wave 3's D14.
- **FX25 (the worker path again):** the same picture as the page path; meshes and static cells appear one or two
  frames later than before (a mesh is sent once the worker's core took it). A mesh part past the device's
  `maxBufferSize` gives one named warning and its cell is named after 60 frames (no fixture has one). The
  restart cases: a device the core does not take is said, counted, and never given twice.
- **FX26:** `static3d`, `crowds3d`, `lightmap3d`, `graph3d` unchanged, with no new refusal line. In the editor:
  bake a scene's lighting again while it is drawn (no frame with new atlases under the old rectangles); bake a
  running crowd again (no mixed tiers; one encode a bake). **`npm run build` first**: the engine library's
  typecheck (`tsconfig.engine.json`) was failing until FX25's batch (T-j).
- **FX27 (bakes read whole):** in the editor, with the scene drawn: Bake lighting again (the old lighting stays
  until every file is written, then one switch, on the core frame and on Babylon alike); Clear lighting (the
  lightmaps go at once); Bake crowd on a running crowd (the old bake until all three files are written, then
  one switch). Outside the editor: overwrite one atlas PNG of a baked scene by hand: it is taken up about half
  a second later (30 frames).
- **FX28:** pictures unchanged on both paths. With `Graphics.renderCore.worker` on and the World paused
  (on demand): a newly shown cell is finished, then the frames stop (the frame counter holds still). Device
  loss (`render-core-device-loss`): recovery without a "could not be attached" line. **D37's question:**
  whether Chrome answers the attach before `device.lost` settles: a "could not be attached" after an ordinary
  loss is a finding.
- **FX29 (worker path, a paused World):** after an edit the World goes idle again (the frame counter holds
  still within two seconds) with **no** "stops asking for frames" line; after a device loss it redraws once.
  No "can never make a buffer" line in any fixture. Either line is a finding: read it whole (it names what
  the worker answered).
- **FX30:** in the editor on the core frame, bake a scene's lighting again, then lose the device
  (`render-core-device-loss`'s way) while the new bake is written or refused: the lightmap rows get the old
  atlases back, with no "couldn't be made on the new device" line. (Nothing of it is on screen before CM4's
  decode: the rows and the console are what is read.) A texture past the device's largest side gives one
  named warning and its fallback.
- **T-i:** `npx vitest run src/plugins/crowds/runtime/sim.test.ts src/engine/scene/partition/recycle.test.ts`
  (two sampled allocation tests that fail in the container).
- **K27:** the clusters' WGSL kernels are executed for the first time by these runs (no test executes them: only
  constants, struct words and compilation tie them to the CPU twin): a wrong cut, a missing cluster or a
  flicker at `yaw15` or `low` is read against the twin's formula first.

## Vitest files to run again there (they fail or flake in the container)

- `npx vitest run src/engine/render/babylon/coreBatchFeed src/engine/render/babylon/coreCascades src/engine/render/babylon/coreCasterFeed`
  (T-g: five sampled allocation tests).
- `npx vitest run src/engine/render/core/frame/coreFrameWorld.test.ts` five times (T-d: a flake in the container).
- Babylon's `materialPluginCode` eye snapshot (T-e: a double's last digit).
- `MYCO_WORKER_BUILD=<a web export's folder> node --test native/render/tests/*.mjs` (two cases are skipped
  without it).

## What no fixture shows (a picture nobody has seen even after this batch)

Shear and a flat axis (P2), specular 0 (P5), an overflowing texel (P4), an odd-width split other than
`cameras3d`'s, a mid-fade capture between two HLOD layers (C2), a graph with a normal map on a mesh with
tangents (X11), a multi-material caster (S1), a crowd under a material with vertex code (R132), device loss on
a real device (D1 to D5), an adapter with 8 storage buffers a stage (K1), Dawn's handling of `first_vertex` on
an indirect draw (R126). Each is pinned by a unit test or by naga; the survey before wave 3 says which of them
get a fixture.
