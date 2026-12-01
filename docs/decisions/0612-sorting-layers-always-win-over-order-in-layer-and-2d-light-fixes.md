# 0612. Sorting layers always win over order in layer, and 2D light fixes

- **Status:** Accepted, amended by 0657
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0014, 0399, 0413, 0415, 0437, 0440, 0445

## Context

Wave 25 reviewed 2D sprites and 2D lights. `sortingOrder` placed a 2D draw at `layer index × 10000 + orderInLayer`, with the order unclamped. ADR 0014 says the sorting layer comes first. But a negative order reached into the layer below: order −1 in layer 1 sat at 9999, the same place as order 9999 in layer 0. Orders of 10000 or more reached into the layer above. Unity keeps order in layer to a 16-bit range and the layer always wins. The light volumes copied the 10000 span as their own `TOP_OF_LAYER = 9999`.

The review also found three 2D light bugs:
- `Light2D.sampleAt` (`shadowFactor`) let light through a caster when the ray passed exactly through two of its corners. Every edge touched the ray only at an end, and "touching doesn't count" missed all of them. The GPU shadow covers that point.
- The light rig (`BabylonLights2D.buildLights`) never disposed the vertex and index buffers of a blend style that a layer batch stopped using.
- The scene view's light radius handles snapped after clamping. A snapped outer radius could end up below the inner radius or at 0.

## Decision

`render/sortOrder.ts` owns the order-in-layer range:
- `ORDERS_PER_LAYER = 65536`, `MIN_ORDER_IN_LAYER = -32768`, `MAX_ORDER_IN_LAYER = 32767`.
- `sortingOrder(layers, layer, order)` returns `index × ORDERS_PER_LAYER + clamp(order, MIN, MAX)`, with NaN read as 0.
- Fractional orders keep their value. The offsets added inside an order (`withinOrder` < 0.5, sprite run steps) stay inside the layer.
- The light volumes draw at `MAX_ORDER_IN_LAYER`, the top of their layer.

`shadowFactor`'s crossing test splits caster edges half-open. The light and the point must still sit strictly on opposite sides of the edge, so a point on a caster's surface stays lit. An edge end lying exactly on the ray counts as being on the non-positive side. A ray through a corner shared by two edges is then caught by exactly one of them.

`buildLights` disposes every previous texture draw it doesn't reuse: a whole batch that's gone, or one style of a batch.

`dragLight(fields, handle, p, snap?)` snaps a dragged radius first and then clamps it. The outer radius is at least the inner radius and at least 0.01. The inner radius stays between 0 and the outer radius. The tool passes `view.snap`.

## Alternatives considered

- **Keep 10000 and clamp to ±4999**: this would collapse the orders 5000–9999 that projects use today. The wider span keeps every order below 32768 in place.
- **Count a ray touching a corner as blocked**: a ray grazing a convex corner from outside would then cast a shadow line the GPU doesn't draw.

## Consequences

**Positive**
- A draw on a higher sorting layer is always drawn over a draw on a lower one, whatever their orders in layer.
- `sampleAt` agrees with the drawn shadow at caster corners.
- No GPU buffers leak when lights change blend style.
- A snapped radius drag can't invert the light's radii.

**Negative / costs**
- Orders beyond ±32767 now sort with the end of the range. Before, they jumped into another layer.
- `alphaIndex` values grow by about 6.5×. That's still far inside float64 precision for the sprite run steps (1e-9 at 40 layers is several ulps).

## Deprecates

The 10000 span and the volumes' `TOP_OF_LAYER` copy, both removed.

## Open questions

None.

## As built

- `src/engine/render/sortOrder.ts`: the range constants and the clamp. `src/plugins/lights2d/runtime/volumeRenderer.ts` uses `MAX_ORDER_IN_LAYER`. Comments updated in `layeredQuads.ts` and `feature.ts`.
- `src/engine/render/lights2D/shadowGeometry.ts` `segmentsCross`, `src/engine/render/babylon/lights2D.ts` `buildLights`, and `src/plugins/lights2d/editor/lightGizmoModel.ts` `dragLight`.
- Tests: `ySort.test.ts` (a layer wins over any order), `lights2D.test.ts` (a ray through corners), `babylonLights2D.test.ts` (buffers freed) and `lights2dEditor.test.ts` (snap then clamp). Tests that hard-coded the 10000 span now use `sortingOrder`.
