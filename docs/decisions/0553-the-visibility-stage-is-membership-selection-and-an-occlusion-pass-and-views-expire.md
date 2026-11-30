# 0553. The visibility stage is membership, selection and an occlusion pass, and views expire

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0135, 0503, 0542, 0543, 0546, 0547

## Context

PR #238 (ADRs 0540–0546) landed LOD levels, CPU occlusion culling and the ECS-driven render scene outside the
architecture waves. A review against the architecture skill found the dependency direction sound: `engine/core` gained
only `structureVersion` and `fnv1aWord`, the wasm modules are reached only through their adapters
(`visibility/occlusion/core.ts`, `models/lod/standInTrim.ts`), Babylon stays in `render/babylon`, no domain imports
`engine/boot`, the graphics tier fields follow the existing tier pattern, and no new cycles appeared.

The exception was `render/visibility/service.ts` (906 lines), which did three jobs with separate collaborators in one
class: keeping membership (slots, `LODGroup` lookup, bounds, the selection input: core components, models, bounds,
automatic heights), selecting views (hysteresis, fades, per-slot results, stats, editor tools), and occlusion (core
loading, candidates, budgets, back-off, scratch buffers, debug captures, material opacity, the effective-role rule).
The occlusion caches lived as fields on the membership entries, and the effective-role rule was written twice (the
service's and the no-stage fallback). Small copies: `maxScale` in `occlusion/occluders.ts` duplicated
`visibility/bounds.ts`; `models/lod/cache.ts` re-wrote `core/hash`'s `hex32`.

Bug: views were never forgotten. `forgetView` had no caller, so every removed camera, render-texture camera or probe
kept its buffers and hysteresis for the World's life, and a scene view that once asked for occlusion kept reserving
one of the tier's `occlusionViews` after it stopped being drawn (its panel closed): with the default
`occlusionViews: 1`, the editor World's main camera then never ran occlusion again.

## Decision

`VisibilityService` keeps its interface (every importer's names unchanged) and is composed of two parts:

- `render/visibility/membership.ts`: `VisibilityMembership(world, groupIndexReset)`, with `gather()`, `input`
  (`SelectionGroups`), `slots`, `groupIndices`, `memberEntries`, `groupEntries`, `memberOf`, `groupOf`, `entryAt`.
  It knows nothing of views or occlusion; `groupIndexReset` lets selection's per-index state start again.
- `render/visibility/occlusion/pass.ts`: `OcclusionPass(world, loadCore)`, with `run(view, scene, out, backoff, tier,
  frame)`, `roleOf(member, entry)`, `setCapture`, `reserveForSceneView`, `debug(preferredKey)`, `forget`. It reads
  members and groups through the narrow `OcclusionScene` shape and keeps its per-member caches in a `WeakMap`, so it
  does not depend on membership. `occlusionRoleWithout(member)` is the one copy of the no-stage rule.

The service owns views, the fade clock, the editor tools and the per-slot fold. Views expire: one that no one selected
for `VIEW_EXPIRY_GATHERS` (120) gathers is forgotten (`forgetView`), and forgetting the last scene view gives its
reserved occlusion view back. `occluders.ts` imports `maxScale` from `bounds.ts`; `cache.ts` uses `hex32`.

## Alternatives considered

- **Leave service.ts whole** — the three jobs have disjoint state and collaborators; the file was past the skill's
  ~1000-line warning sign with occlusion state on membership entries.
- **Have the renderer call `forgetView`** — it would need to track which cameras and probes disappeared across frames,
  knowledge the service already has from its generations; expiry covers headless Worlds too.

## Consequences

**Positive**
- service.ts 906 → 394 lines; membership 353 and the occlusion pass 385 lines, each with its own collaborators.
- A removed camera or probe frees its view state about a second later; a closed scene view stops starving the main
  camera of occlusion.

**Negative / costs**
- A view not drawn for 120 gathers and then drawn again starts without hysteresis or fade history (one selection as
  if new), and its occlusion back-off restarts.

## Deprecates

Nothing.

## Open questions

- `models/lod/standInTrim.ts` loads the editor wasm from `render/visibility/occlusion/wasm/editor/` (a models → render
  path, by dynamic import, so the dependency tool doesn't count it). Moving that output beside the LOD code needs
  `native/visibility/build.mjs` and the source-hash test changed together; left for a native round.

## As built

Tests: `service.test.ts` "gives the main camera its occlusion view back once the scene view stops being drawn" and
"forgets a view no one selects any more" (both fail without the expiry). The existing visibility tests pass unchanged.
