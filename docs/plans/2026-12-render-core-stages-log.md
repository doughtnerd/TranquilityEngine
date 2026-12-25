# Render core, the stages after the proof: the build log

The log of [the plan](2026-12-render-core-stages.md). Newest section last. Human-day equivalents are estimates.

## Owner decisions (quoted where they bind a brief)

- 2026-12-24, on the twelve decisions of ADR 0832: "I agree with your recommendations".
- 2026-12-24, model tiers: "Fable should be used for long term coordination, complex planning, or highly complicated
  implementation. Opus should be the default for most agents, and haiku or sonnet should be for simple code
  implementation, lookups, or questions".
- Standing: each milestone is merged to local `master` when its checks pass; nothing is pushed; browser specs run at
  milestone end; "unless it's a significant slowdown, we should always prefer simd"; no quality traded for speed.

## Baseline (2026-12-25, `48f9ddb28`, quiet machine)

- `npm test`: 1,940 files, 19,472 tests pass, 7 skipped, none failing, 186 s.
- Browser suite (full Chromium, DXC, 8 workers, one retry): 309 pass, 1 skipped, none flaky, 6.2 min.
- `npx tsc --noEmit`: clean.
- Known to watch: `lightingVirtualSteadyFrame` (an intermittent steady-frame allocation, not seen in the last two
  whole runs); `lod-fade.spec.ts:92` (failed once under DXC).

## Planning (2026-12-25)

The plan, its tree, ground rules and handoff were written by the coordinator and reviewed by a fresh Opus agent (ten
findings, all taken; plan section 13). Record 0833 (`Graphics.deviceState`) is Proposed.

## Wave 1, the pilot (2026-12-25)

Launched from `b7e5913f4`: A1 (Opus), B1 with seam T1 (Opus; its layout-test leaf folded into the lead for the
pilot), B22 (Sonnet).

- **B22 (`stages/b22-device-probe`, merge `b37c560ba`, Sonnet, 1 planned day, 1 human-day by its report).** A
  probe page with its own server (`tools/render-core-proof/probes/device-to-worker/`); 4 tests pass. **The answer,
  run by the coordinator** in Edge 159.0.4402.78 and in WebView2 159.0.4402.78 (the Tauri proof app, attached over
  its DevTools port), each plain and cross-origin isolated: **a `GPUDevice`, a `GPUTexture`, a `GPUBuffer`, a
  `GPUAdapter` and a canvas's current texture cannot be posted to a worker**, by clone ("object could not be
  cloned") or by transfer ("does not have a transferable type"), a `DataCloneError` in all four runs. The controls
  passed in all four: an `OffscreenCanvas` transferred to a worker, which made its own device and cleared a frame
  (`bgra8unorm`), and an `ImageBitmap` by clone and by transfer. So ADR 0832's premise holds: the worker cannot
  share Babylon's device, and it starts when Babylon leaves the game frame. Readings:
  `docs/design/0827-render-core/proof-data/b22-device-to-worker-2026-12-25.json`. The first WebView2 isolated run
  got no answer (the runner attached before the app's page was there); it passed when run again alone.

- **A1 (`stages/a1-feature-types`, merge `dd845cb05`, Opus, 4 planned days, about 4 human-days by its report; 21
  minutes of agent time, 273k tokens).** `src/engine/render/feature/` (`ids`, `view`, `drawn`, `services`,
  `passes`, `arena`, `slots`, `host`) with no backend import, and `render/babylon/featureHost.ts`: `BabylonRenderHost`
  over today's host, `buildFeature` and `buildWarm`. A factory marked with `defineRenderFeature` gets the new host; an
  unmarked one gets Babylon's as before, so plugins move one at a time. All 14 registered features build through the
  adapter in a test. A guard, `renderFeatureImports.test.ts`, follows imports transitively. **Checked by the
  coordinator after the merge:** `tsc` clean; its tests and the three guards, 21 pass; the new guard fails with a
  Babylon import added to `view.ts` (then restored). Nothing fixed at merge.
  - **For A2 (wave 2):** the product's path does not call the adapter yet. In `featureSet.ts` `pluginSlot`, wrap the
    host once as `new BabylonRenderHost(host)` and build through `buildFeature` and `buildWarm`. The hooks
    `casters`, `fit`, `fitView`, `prepareViews` and `afterPlan` are refused by the adapter until A2.
  - **For A3:** stubs that throw until it lands: drawables, meshes, materials, textures, passes, `probes.lookup`, a
    non-null screen or preview layer, `makeBuiltin`, the cloud-shadow and sky-environment textures, the `quad` and
    `meshes` drawn shapes. `slots.register` waits for A11.
  - **Choices the design left open** (to be read by A2, A3 and the plugin tasks before they build on them):
    `DrawableHost.create` returns `DrawableId | null`; the neutral sync context is `{view, viewInfo, ready}` (no
    `probeMeshes`); `WarmItem` is `WarmMesh` or an opaque backend item; `ProbeHit` and `ScreenLayer` carry
    `TextureId`; `PassPhase` is the agent's own list; `FrameArena` is lists that copy records; `makeBuiltin(key,
    options)` takes open per-key option interfaces. Not covered yet: `host.skin` (A8), `materials2D` and
    `quads.place`, terrain's builtin shape (A6).

## Lessons

(Added as waves teach them.)
