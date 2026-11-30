# 0596. Collider point handles use the shared point-editing rule, and the centre handle comes first

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0039, 0288, 0414, 0439

## Context

ADR 0439 moved point editing for polygons (`editor/polygonEdit.ts`: `pointHandles`, `pressPoints`, `hitHandle`) into the editor SDK so every outline editor shares one rule. The Lights 2D plugin's Outline tool and gizmo and the tile collision editor use it. The Physics plugin's collider shape table (ADR 0288) didn't: its polygon and edge entries had their own copy of the rule, with handle ids `vertex:i` where the others use `p:i`.

The viewport picks the nearest overlay handle and, on a tie, the last one listed. The 2D entries listed `center` last, so a polygon or edge vertex on the collider's centre couldn't be pressed at all. The collider tool's own test pressed around that ("vertex 0 sits under the centre handle"). The 3D entries already listed `center` first.

## Decision

- Polygon and edge collider entries take their handles from `pointHandles` and their presses from `pressPoints` (with each collider's minimum point count: 3 for a polygon, 2 for an edge). Point handles are now `p:i`, as in the other outline editors. The labels and the refusal wording stay the collider's own ("Move collider vertex", "Add collider vertex", "Remove collider vertex", "A polygon collider needs at least 3 points.").
- Every collider entry, 2D and 3D, lists `center` first among its handles (now part of `ColliderShape2D.handles`' contract). So a size or point handle at the centre's spot wins, and the centre then moves through the Inspector.

## Alternatives considered

- **Make the viewport prefer non-centre handles.** That needs an engine change (`editorViewport.pickOverlayHandle`) and a notion of which handle is the "centre". Listing order already decides ties, so the table is the place to fix it.
- **Keep `vertex:i` and map it to `p:i`.** That would keep a second spelling for the same handle. Only tests and one e2e spec read the ids.

## Consequences

**Positive**
- One point-editing rule across colliders, light outlines and tile shapes. A change to it (hit preference, insert rules) reaches all of them.
- A vertex on a collider's centre can be dragged or Ctrl+clicked away.

**Negative / costs**
- Handle ids changed from `vertex:i` to `p:i`. Unit tests and `tests/e2e/scene-tools.spec.ts` were updated.

## Deprecates

The collider table's own vertex and insert handle code (removed).

## As built

`src/plugins/physics/editor/colliderShapes.ts` (`pointsShape`, the box and character-controller 2D entries). Tests: `colliderShapes.test.ts` (centre first for every entry; point handles and presses), `colliderTool.test.ts` (a Ctrl+click on vertex 0 at the centre removes it; it failed before the fix), `colliderGizmo.test.ts`.

## Open questions

None.
