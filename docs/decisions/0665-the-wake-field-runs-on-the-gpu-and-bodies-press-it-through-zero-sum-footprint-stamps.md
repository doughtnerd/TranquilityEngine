# 0665. The wake field runs on the GPU; bodies press it through zero-sum stamps and hulls through footprint images

- **Status:** Proposed
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0459, 0663, 0664, 0250, 0072

## Context

The wake field (0459) is a square height grid around the camera, stepped by the damped 2D wave equation on the CPU
(`render/water/wakeField.ts`): up to four 1/60 s steps a frame, then packed into a float texture and uploaded (1 MB a
frame at 256²). 0663 added footprints: bodies are rasterised as ellipses into an occupancy, the water moves by its
change, and the displaced volume is spread into nearby open water by two normalised box blurs, so it is kept exactly.
Both records deferred a GPU field "if a profile shows the CPU field over budget".

A profile now shows it. In the Pirates sample on the 0663 branch (Island Bay, Ultra, Radeon 8060S, 2026-12-01):

- The branch runs at **24.5 FPS against master's 35.8**; with water interaction off it runs at 35.6.
- Wake work costs **3.0–3.4 ms a frame**, `substep` alone 2.2–2.6 ms, against 0663's planned 1.2 ms (on top come
  footprints, the 1 MB upload and its native cost, which isn't attributed).
- Two bit-identical CPU rewrites gained 0 % and 14 % per step. Faster CPU code (WASM SIMD) would be a large change for
  a cost that the GPU removes, and it would still grow with the extra steps a slow frame takes.

Nothing reads the field back. `WakeField.heightAt` is called only by its tests; buoyancy floats on the Gerstner sum
(`sampleSurface`), and Pirates ships stay on a plane. Splash and impact detection read footprints and the wave sum, not
the field. So the field can live on the GPU without a readback.

## Decision

**The field is GPU state.** Height, previous height and foam live in ping-pong float render targets (RGBA32F where the
device can render to it, else RGBA16F). The CPU sends only the frame's live data. Each frame the GPU runs, in one
submit:

1. **Shift** (only when the field recentres): the state and last frame's occupancy move by whole texels.
2. **Occupancy:** every footprint of the frame is drawn into an occupancy target (§ footprints).
3. **Per simulation step** (as today: 1/60 s steps, the remainder carried, at most four): a **wave pass** applies the
   step's share of the occupancy change, steps the wave equation (walls from the solid mask, sponge edges), presses the
   `WaterWake` hulls, and lays churn foam; then a **foam pass** spreads and fades the foam.
4. **Pack:** height, ∂h/∂x, ∂h/∂z and foam into the texture the water shader already reads (`mycoWakeField`, same
   layout), so `wakeShader.ts` doesn't change.

The kernels are KSL (0250) in `render/water/wakeFieldKernels.ts`, so one source runs as WGSL, GLSL and, in tests,
JavaScript. The Babylon side (`render/babylon/wakeFieldGpu.ts`) owns the targets and draws the passes with
`EffectRenderer`. `wakes.ts` keeps measuring wakes, taking footprints and laying trails; the field it steps sits behind
a small interface with the CPU `WakeField` and the GPU field as its two implementations.

**Hulls** (`WaterWake`, the tuned Kelvin press of 0459) are a list of up to 32 in a small data texture. The wave pass
loops over them per texel, skipping those whose bounds miss it, and presses them in order. Pressing a texel reads only
that texel, so the result is the CPU's.

**A hull presses its footprint image.** As water and wake masks usually are, the shape under a hull is a texture an
artist owns: `WaterWake.footprint`, a grayscale image, top-down in the node's frame (its top row the bow, its left
column the node's -X side). White is pressed `draft` m deep, black not at all; the press pulls the water toward
`-draft × footprint × strength` (with the 0459 pulse) where it pulled toward the ellipse, and lays its aft foam by the
footprint. Settings on the component:
- `footprint` (texture asset), `draft` (m: how deep white presses; the intensity), `feather` (m: the edge is softened
  by a Gaussian of about that width, so a sharp-sided hull doesn't throw hard ripples), `footprintSize` and
  `footprintOffset` (m, across and along: where the image lies under the node).
- **Without an image**, the hull presses the 0459 ellipse from `bow`, `stern` and `width`, as before. The CPU field
  always presses the ellipse (it would need the image's pixels on the CPU).
- **The bow ridge stays analytic**, from `bow`, `stern` and `width`: it shapes water outside the hull, not under it.

**"Bake footprint"** in the WaterWake inspector makes the starting image: the meshes on the node and under it,
projected straight down onto a Y-up plane (per pixel, the lowest surface, so a deck or an open interior isn't counted),
the depth below the node's origin (the waterline) over the deepest point, written as a PNG beside the scene
(`<scene>.water/<node>.footprint.png`), with `footprintSize`, `footprintOffset` and `draft` set from it in one undo
step. Then it's an ordinary image: paint it, blur it, replace it. Baking again over an existing footprint asks first.

**On the GPU** the footprints live in an atlas (two 512² float targets, ping-pong; 64 tiles of 64²): the first time a
footprint (image, size and feather) is used, a tile pass draws the image into a free tile, feathered; the hull presses
the ellipse until its tile is filled. The images come through the renderer's texture library, decoded as linear data.

**Body footprints are zero-sum stamps.** A body's stamp (colliders, `Buoyancy` points, `WaterDisturber`) is its
occupancy (metres of body below rest level) minus a rim of equal volume around it, so each stamp sums to zero. The
water moves by *this frame's stamps minus last frame's*: the body's own change lowers it where the body moved in, the
rim raises it around, and the wave step spreads it. This replaces 0663's runtime spreading (the open-water search and
two normalised blurs) with nothing at run time, keeps overlapping bodies additive, and is what makes the port simple.
The stamps are the ellipses 0663 rasterises (round or flat profile), with a rim of equal volume. A footprint image for
`WaterDisturber` bodies would fit the same atlas; it isn't built.

**Kept from 0663:** the tier's limits (field size and resolution, `disturbers`, the nearest bodies to the focus), the
solid mask from the baked depth map (sampled on the CPU into an R8 texture when the field moves or the map changes,
as today), foam where occupancy changes fast, and entry splash and impact detection on the CPU (they read footprints
and the wave sum, not the field).

**Fallback:** a device that can render to neither float format, or a renderer without the GPU field, keeps the CPU
`WakeField` unchanged.

**Visual physics only, still.** The field doesn't feed buoyancy or physics, as in 0459 and 0663. If floating things
should bob on wakes, that is a visual follow-up (a shader that lifts a ship's mesh by the field and the wave sum, or a
small delayed readback for a visual bob), never a physics input.

## Spike results (2026-12-01)

Built: the kernels, plan, runner and Babylon device, with analytic stamps (footprint images later). Measured on the same
machine as the Context, headless Edge with vsync off, a Pirates practice match, median of 3 runs a cell, both builds
carrying the frame graph's shadow fix; "CPU" is the same tree with `canRunWakeFieldOnGpu` forced false.

| Arena, tier | CPU field (FPS) | GPU field (FPS) |
| --- | --- | --- |
| Island Bay, Ultra | 25.9 (23.9–27.8) | **32.9** (32.1–33.9) |
| Open Ocean, Ultra | 27.2 (24.0–28.8) | **30.6** (30.4–32.6) |
| Island Bay, Low | 38.4 (38.3–43.1) | 38.6 (33.9–38.8) |
| Open Ocean, Low | 39.9 (37.3–48.7) | 38.7 (36.7–40.8) |

- **CPU time:** `substep` and `pack` took 8.4–8.6 % and 1.9–2.1 % of the Ultra profiles (2.1–2.8 % and 0.8–1.3 % on
  Low); in the GPU build they're gone and the runner is about 0.2 %. The client's render step fell from about 21 ms
  to about 15.5 ms at Island Bay Ultra.
- **Low** didn't change within noise: its 128² field was cheap on the CPU already.
- **GPU time** wasn't measured separately; the frame rates above include it.
- **Checked by eye:** the wake trails the stern on WebGPU and on WebGL2 (WebGPU switched off), no shader errors.
- **Against the CPU field** (kernels run as JavaScript, `wakeFieldKernels.test.ts`): hulls and walls match it to
  within 1e-4. A stamp at 3 m/s presses a trough of 0.59 m against the CPU's 0.45 m; at 6 m/s 1.39 m against 0.91 m.
- **The rim** is a hump, 4t(1 − t) across a ring out to `S` × the ellipse (`S` = 1 + 0.75 m / the narrower half-axis,
  within 1.25–3), not a flat ring: with a flat ring a cell passing from rim to body dropped by both at once and the
  trough at the bow ran to twice the CPU's.

## Footprint images as built (2026-12-01)

- **Code:** `render/water/footprintBake.ts` (`bakeFootprintImage`, pure); `WaterWake`'s footprint fields; the plan's
  tiles (`WakeFieldPlan.tile`, `tileJobs`, `tileFilled`); the tile kernel (`WAKE_TILE`) and the press's footprint
  branch in `WAKE_WAVE`; the Babylon device's atlas pair and image binding (`BabylonWakeField`, images from
  `host.materials.texture(..., "graphData")`); the inspector's `WakeFootprintSection.tsx` and `wakeFootprintBake.ts`
  (PNG through an OffscreenCanvas, written with `project.writeBinary`).
- **Pirates:** `samples/pirates/textures/ship_footprint.png`, the Hull mesh's 392 triangles baked with
  `bakeFootprintImage` (61 × 128 px over 2.44 × 5.15 m; the keel is 0.32 m below the waterline), pressed 0.6 m deep, as
  the ellipse it replaces was, feathered 0.3 m.
- **One filtered read each:** the footprint atlas is 8-bit (a 0–1 mask, like its source PNG) and the packed field the
  water reads is RGBA16F, both sampled bilinear, so the press reads a footprint once and the water shader reads the
  field once a pixel (both blended four reads by hand before, from 32-bit float, which isn't filterable everywhere).
  The simulation's state stays 32-bit where it can be rendered. The GPU field now needs a renderable, filterable half
  float (`textureHalfFloatRender` and `textureHalfFloatLinearFiltering`); the CPU fallback uploads its field as half
  float too. Checked close up with a low grazing view of a wake: no banding seen.
  Measured against the GPU field before it (ellipse press, four reads), Island Bay, median of 3: Ultra 42.2 FPS against
  43.8, Low 51.8 against 57.5 (48.3–64.0, noisy). No measurable gain: texture reads weren't what limited the frame.
  (The machine ran faster that evening than for the spike, so these don't compare with the spike's table.)
- **Replaced on the way:** a first build baked footprints at run time from the meshes, into four draft slices with a
  zero-sum rim, and pressed them as body displacement beside `WaterWake`'s own press. It cost nothing measurable but
  doubled up with the press (a block of churn foam ahead of the bow at full sail), and nobody could see or edit what
  it baked. It was removed for the image.

## Alternatives considered

- **Bake footprints at run time from the meshes** (the first build, above). No asset to keep, but nothing to look at
  or paint, and a shape the engine guessed at. An image is how shaders usually take a mask.
- **Derive the falloff from surface normals.** The projected underside's depth already carries the hull's slope, and
  `feather` softens the edge; normals would add little.
- **Keep the CPU field and speed it up** (row runs, WASM SIMD). Measured: 0–14 % from two rewrites. SIMD might reach
  2–4×, still plus a 1 MB upload, and still stepping more when frames are slow.
- **Port 0663's spreading as is** (a held-occupancy texture, a per-texel clamp, two normalised box blurs per frame).
  It keeps volume exactly, but it is four more passes and most of the porting risk, for a difference nobody sees.
- **Stamps without a rim** (lower the water under bodies only). Water would appear and vanish as bodies move; the
  field's settling hides some of it, but a fast body would leave a standing trough.
- **Compute shaders.** WebGPU only; the WebGL2 path would need render passes anyway, and at 256² fragment passes are
  as fast.

## Consequences

**Positive**
- About 3 ms of CPU a frame back on Ultra (Island Bay), and no 1 MB upload; the field's cost no longer grows when frames
  are slow. Larger or finer fields become affordable.
- Hulls press their real shape, from an image an artist can see and paint, with draft and feather to tune it.
- 0663's spreading code goes away from the GPU path.

**Negative / costs**
- Volume is kept nearly, not exactly: resampling a stamp, the field's edge, walls and the sponge lose a little. The
  field's settling (0.25/s) returns it to rest; nothing accumulates.
- 0663's per-cell clamp (0.5 m a step) breaks a zero sum, so it goes: a body that appears or teleports into the water
  makes its whole ring at once. Bodies are eased in by strength where that matters.
- A footprint is top-down: a hull's pitch and roll don't change it.
- The CPU field (the fallback) presses the ellipse, not the image.
- Two implementations of the field until the CPU one is only the fallback; tests compare the kernels (run as
  JavaScript) with the CPU field.
- GPU time: two passes a step and three a frame at 256², which needs measuring on low-end devices (Android is the
  movable low end) and float render targets there.

## Deprecates

Nothing yet. If the GPU field ships on every target that draws water, a later record decides whether the CPU
`WakeField` stays as the fallback.

## Open questions

- Whether RGBA16F state is accurate enough where RGBA32F can't be rendered (Android).
- Whether `WaterDisturber` bodies take a footprint image too (the atlas would hold it).
- Whether the solid mask moves to the GPU too (sampling the depth map in the wave pass) instead of an R8 upload when the
  field moves.

## References

- Profile and measurements: this record's Context; the session's headless runs (`msedge`, vsync off, 3 runs a variant).
- `src/engine/render/water/{wakeField,wakes,wakeShader,disturbances}.ts`, `src/engine/render/babylon/water.ts`.
- `src/engine/render/water/{wakeFieldKernels,wakeFieldPlan,footprintBake}.ts`, `src/engine/render/babylon/wakeFieldGpu.ts`,
  `src/plugins/water/editor/{WakeFootprintSection.tsx,wakeFootprintBake.ts}`.
