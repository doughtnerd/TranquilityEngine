# 0657. Order in layer is a whole number

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0612)
- **Related:** 0014, 0273, 0437, 0440, 0612

## Context

ADR 0612 clamps an order in layer to Unity's 16-bit range but lets fractional orders keep their value. An offset into an order (`withinOrder`: a height in a y-sorted layer, a chunk's painter's place) can add up to 0.5. So order 1.7 plus a height's offset could sort above order 2, and an order's place stopped being "below the next whole order". Unity's `Renderer.sortingOrder` is an int (−32768..32767). The Inspector edited orders as plain numbers, and scene files could hold fractions.

## Decision

The owner decided that every order in layer is a whole number.

- `sortingOrder(layers, layer, order)` in `render/sortOrder.ts`, the one place a 2D draw order is computed, rounds `order` with `Math.round` before it clamps. Halves round up (toward +∞): 2.5 → 3, −1.5 → −1. −0 becomes 0, and NaN still reads as 0. `drawPlace` and every quad batch's `setOrder`, sprites, particles, lines and decals go through it.
- `FieldOptions.integer?: boolean` (public `myco` API, editor and loader metadata) marks a `Number` field, or the items of a `[Number]` list, as holding whole numbers:
  - the Inspector picks the `integer` field kind (ADR 0273) for it, whose widget commits whole numbers and whose scene-file form is rounded;
  - `assignField` (`scene/SceneLoader.ts`) reads a fraction rounded in scene files, prefab files and prefab overrides (`Math.round`, no −0).

  A value that code sets isn't rounded. `sortingOrder` rounds it where it matters.
- These order-in-layer fields set `integer: true`: `SpriteRenderer`, `ParticleSystem`, `LineRenderer` and `TrailRenderer` (through `RibbonRenderer`), and `Decal2D`. A tilemap layer's `orderInLayer` is read rounded by `migrateLayer`. Its palette input already stepped by 1 and rounded.
- There's no format bump. Old files load rounded, and the editor writes whole numbers on the next save of the field.

## Alternatives considered

- **Round only in `sortingOrder`**: this fixes the sorting, but the Inspector and files would keep showing 1.7 while the draw used 2.
- **Bump the scene format with a migration**: rounding on read already gives the same result, so a bump would only add a version with no other change.
- **`Math.trunc` or banker's rounding**: `Math.round` is what the editor's `integer` kind and the tile palette already use, and one rule everywhere matters more than the halfway case.

## Consequences

**Positive**
- A draw at order *n* always sorts below every draw at order *n* + 1, whatever its offset into the order.
- The Inspector shows and edits orders as integers, as Unity does.
- Any component can declare a whole-number field with one option.

**Negative / costs**
- A behaviour change: a project that used fractional orders to sort between whole orders now sorts them at the nearest whole order. Two draws at 1.2 and 1.4 now share order 1 (their y-sort or batch order decides between them).
- A field set from code to a fraction keeps the fraction on the component. Only the draw order rounds it.

## Deprecates

0612's "fractional orders keep their value". Removed.

## Open questions

`UICanvas.sortOrder` and `UIView.sortOrder` (screen canvases, not `sortOrder.ts`) are still plain numbers. Unity's Canvas sorting order is an int too, so they could take `integer: true` later.

## As built

- `src/engine/render/sortOrder.ts` `sortingOrder` rounds. `src/engine/core/registry.ts` adds `FieldOptions.integer`. `src/editor/fields/kinds.ts` `scalarKind` maps it to the `integer` kind. `src/engine/scene/SceneLoader.ts` `assignField`/`convertValue` read it rounded.
- Fields: `src/engine/render/components.ts` (`SpriteRenderer`, `ParticleSystem`), `src/plugins/lines/runtime/RibbonRenderer.ts`, `src/plugins/decals/runtime/components.ts` (`Decal2D`). `src/plugins/tilemaps/runtime/format.ts` `migrateLayer` rounds.
- Tests: `ySort.test.ts` (0612's fractional-order check now checks rounding; 1.7 or 1.4 plus any height never sorts above order 2; a guard that every registered `orderInLayer` field is `integer`), `kinds.test.ts` (the option picks the integer kind), `scene.test.ts` (files, lists and overrides read rounded, other numbers untouched) and `tilemap.test.ts` (layer order read rounded).
