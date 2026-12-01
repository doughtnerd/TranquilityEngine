# 0662. Canvas sort orders and decal batches are whole, and the lobby watches its arena load

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0657, 0616)
- **Related:** 0068, 0612, 0615, 0616, 0619, 0657

## Context

ADR 0657 made every order in layer a whole number, rounded in `sortingOrder`. Three gaps remained:

1. `UICanvas.sortOrder` and `UIView.sortOrder` were plain numbers (0657's open question). Unity's `Canvas.sortingOrder` is an int. A canvas at 1.4 drew above one at 1.2.
2. The 2D decal batch key was `layer|orderInLayer` with the raw order. Spawned decals at 1.2 and 1.4 drew at one place (order 1) but landed in two batches.
3. The lobby client noticed a failed arena load from a loading-flag edge: `loadBegan` was set when a change said `loading` while a holding load was in flight. If another load (a game script's) was already in flight when the arena load began, no flag changed, so nothing was emitted. If the arena then failed, the lobby never knew, and the player stayed in "starting" with the match World loading forever.

## Decision

- **One whole-order rule.** `core/wholeOrder.ts` holds `wholeOrder(order)` (`Math.round`, clamped to `MIN_ORDER_IN_LAYER`..`MAX_ORDER_IN_LAYER`, NaN as 0, no −0) and the two range constants. `render/sortOrder.ts` `sortingOrder` uses it and re-exports the constants, so its importers stay unchanged.
- **Canvases.** `UICanvas.sortOrder` and `UIView.sortOrder` set `FieldOptions.integer: true`. The Inspector edits them as integers, and scene and prefab files read them rounded (0657's `assignField`). `UICore` sorts canvases by `wholeOrder(sortOrder)`. The sort is stable, so canvases that tie keep their order. `UILaidOutCanvas.sortOrder`, which the Babylon UI layer uses as its `zIndex`, is published rounded. A value set from code keeps its fraction on the component, as 0657 says.
- **Decals.** `DecalRenderer.addQuad` keys spawned 2D decal batches by `wholeOrder(orderInLayer)` and gives that order to the batch.
- **Lobby.** `WorldLifecycle.lastHoldingLoad` is the newest holding load begun, whether in flight or settled. It's kept after the load settles. The lobby client checks `arenaFailed(match)` on every match-World change and on every lobby frame (`watchMatch`). If that ticket's `error` is set and the World never got held (not bringing or shown, still alive), the client says so and leaves the match World. A replacing load that replaces the arena becomes the newest holding load, so it's the one followed. The `loadBegan` flag is removed.

## Consequences

**Positive**
- Canvases, sprites and decals follow one rounding rule, defined in one place.
- A failed arena load is noticed whatever other loads are in flight, because the ticket stays readable after it settles and polling can't miss it.

**Negative / costs**
- Behaviour change: canvases with fractional `sortOrder`s that differ by less than rounding now tie, and the earlier-registered canvas draws below. Old files load rounded.
- A failed arena may now be noticed on the lobby's next frame instead of at the match World's frame end. Either way it's within one frame.

## Deprecates

0657's open question about canvas sort orders, now done. The lobby's `loadBegan` flag-edge detection is removed.

## As built

- `src/engine/core/wholeOrder.ts` (new), `src/engine/render/sortOrder.ts`, `src/engine/ui/UICore.ts`, `src/engine/ui/coreResults.ts`, `src/engine/ui/components.ts`, `src/plugins/ui/runtime/UIView.ts`, `src/plugins/decals/runtime/decalRenderer.ts`, `src/engine/core/worldLifecycle.ts` (`lastHoldingLoad`), `src/engine/net/lobby/client.ts` (`arenaFailed`).
- Tests: `uiCore.test.ts` (whole sortOrders, ties keep their order, the field is `integer`), `uiView.test.ts` (the field is `integer`), `decals.test.ts` (1.2 and 1.4 share order 1's batch), `lobby.test.ts` (an arena that fails while an additive load is in flight is noticed). Each failed before its fix.
