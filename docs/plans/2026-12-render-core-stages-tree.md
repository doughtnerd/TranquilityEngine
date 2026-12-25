# Render core, the stages after the proof: the task tree

Who does each task of [the plan](2026-12-render-core-stages.md), for milestones SM1 to SM3. Task ids, days, classes and
acceptance are the source's ([`api-and-models.md` §11.3 to §11.5](../design/0827-render-core/api-and-models.md)). Leaf
days and model choices here are **estimates** until the pilot reports (plan §11). The tree for SM4 onward is written
with each milestone's wave plan.

## 1. Tiers (the owner's, 2026-12-24)

| Tier | Model | Owns |
|---|---|---|
| Coordinator | the main session | waves, contracts (T3, T4, T7), single-writer files, merges, wave reviews, the full checks, every timed run, records |
| Lead | **Opus** by default | the task's skeleton, its hard core, the glue, merging its leaves, its acceptance check |
| Lead, simple | Sonnet | a task whose spec is complete and whose edits are mechanical |
| Leaf | Sonnet or Haiku | one or two skeleton files filled to a quoted spec, with their own tests |

Every launch names its model. **Candidates for the strongest model as lead** are marked ◆: the coordinator decides at
launch and logs the reason. The default is Opus with the coordinator reading the diff before merge.

How a task with leaves runs, the leaf rules and the leaf brief are the proof tree's
([section 3](2026-12-render-core-proof-tree.md)), unchanged.

## 2. Collision audit

Files two tasks of one wave would touch, or that a later task rewrites, and what the plan does about each.

| Found | Tasks | Fix |
|---|---|---|
| `render-abi/src/tables.rs`, one file for every layout | B1, B17, B20, C2 (later C16) | Seam T1: B1 declares revision 6 whole in wave 1. Seam T10: the coordinator declares revision 7 before C2. C19 is its tests |
| `render-core/src/results.rs` | B1, B17 (its counters) | waves 1 and 2 |
| The stage outputs in `FrameContext` that B6a reads | B4, B5, B6a, all wave 2 | Seam T3 declares `LodOut` and `OcclusionOut` first |
| `coreMeshRows.ts`, the proof's drawable writer | B2, B3, B7 (B12 by its subject) | Seam T5: one writer a wave; B12 writes through the call B2 leaves |
| `coreViewRows.ts` | B16 | its own |
| `render-device/src/lib.rs` (the trait) | C2, C3 | C2's in wave 4; C3's change after C2 merges |
| `render-wgpu/**` | B20, C4a, C25 | waves 2 and 5; C25 reads only |
| The loss path in `core/gpu/**` | C2, C8, C13 | C8 and C13 moved to wave 5 |
| `render-core/src/lib.rs`, `frame.rs`, `render-wasm/src/lib.rs`: every new module adds a line | B4, B5, B9, B17, B8, C3, C4a | Seam T3: the coordinator lands the lines and stub modules between waves |
| `render-plan/src/lib.rs` holds `query` inline | B16, B10, B18 | Seam T3 moves it to `query.rs`; B16 owns `views.rs`; B18 follows both |
| `CoreHost.ts` (it holds the handle pools and the results reader today) | B2, B8, B10, B11, B12, B15, B16, B20, C2, C8 | Seam T4: the coordinator moves the pools and the reader to their files, then signatures first, one new file a task; refreshed before wave 4 |
| `meshes.ts` | A2, B2, B3, B7 (and B8, B12 by the source's file lists) | Seam T5: one writer a wave; B2 leaves the calls B8 and B12 fill from their own files |
| A2's hook signatures, implemented or called in `meshBatches.ts`, `BabylonRenderer.ts`, `lighting.ts` and about ten implementers | A2 alone in wave 2 | two named hunks and a list A2's lead writes first |
| `featureHost.ts` | A1, A3 | sequential by dependency (waves 1 and 2) |
| `feature.ts` | A1, A2 | sequential (waves 1 and 2) |
| `plugins/animation/**` | A5 (`features/sprites2d`), A8 (`features/skinning`), B8 (the palette path) | A5 and A8 own different folders in wave 3; B8 follows A8 in wave 4 |
| `plugins/*` folders | A4 to A8 | each owns whole plugin folders; no folder in two tasks |
| The 43 material plugin files | A12, A13, A14; B3's parity list may name some (`lodFade.ts`, `lightmapPlugin.ts`, `cutout.ts`) | Seam T6's lists, disjoint; the move is wave 3 and B3 is wave 4, so B3 edits moved files, never the reverse |
| `createEngine.ts` | A9 (canvas type), C1, C2 | waves 2, 3, 4 |
| `render-wasm/src/seam.rs` | B20, C2 | waves 2 and 4 |
| `coreCascades.ts` | B20, later C17 | wave 2, then SM4 |
| `render-core/src/batch/**` | B6a, B6b | sequential by dependency |
| `render-core/src/casters/**` | C18 (wave 3); nobody else before SM4 | none needed |
| `tools/render-core-proof/**` | B22, T8's rows, later C10, C21 to C23, C28 | one writer a wave |
| `native/common/**` (hash-covered by three other wasm modules) | C14 | alone in its wave on those files; the coordinator rebuilds the wasm folders |
| `Graphics.ts` | C13, B19's default table | the coordinator applies both |

**Rework checked:** B2 and B3 change what the writer writes (waves 3 and 4), B7 what reads it (wave 5): the design's
order, not rework. B7 keeps the TypeScript builders as the off arm; they go at d4 (plan section 3). A12 to A14 move
files that d2's D5a later ports; the move is what makes the port mechanical.

## 3. The tree

Days are raw. "Keeps" is what the lead writes itself. Leaves own whole files.

### SM1 (wave 1)

| Task | Lead | Keeps | Leaves | Why no more leaves |
|---|---|---|---|---|
| A1 (S, 4) | Opus | the types, the adapter, T2's service interfaces | none | one coherent type surface; splitting it invites two shapes |
| B1 + T1 (M, 4) | Opus | every declaration, the generator run | one Sonnet leaf: the layout tests for the new tables, to the declarations' field list | the declarations are one file |
| B22 (M, 1) | Sonnet | the page | none | a day |

### SM2 (waves 2 and 3)

| Task | Lead | Keeps | Leaves |
|---|---|---|---|
| A2 (M, 4) | Opus | the hook signatures in `meshes.ts` and `feature.ts` | none: four files that must change together |
| A3 (S, 5) | Opus | the services, `makeBuiltin` | none |
| A4 (M, 3) | Sonnet | all three plugins | none: mechanical, three small folders |
| A9 (M, 3) | Sonnet | the list first, then the type | none |
| A11 (S, 5) | Opus | `SlotContribution`, the registry, the adapter, the composer lint | one Sonnet leaf: the move script and T6's lists, to the lead's rule for a file's list |
| B4 (S, 5) | Opus | selection, hysteresis, fades | one Sonnet leaf: the oracle vectors written out of the TypeScript implementation |
| B5 (S, 5) | Opus | the link, the lists | none |
| B6a (S, 3) | Opus | all | none |
| B9 (M, 5) | Opus | light lists, the cluster grid | two Sonnet leaves: fog values to `fog.ts`'s numbers; probe lookup to its TypeScript twin |
| B11 (M, 4) | Sonnet | the writers for all 28 stats | none |
| B15 (M, 2) | Sonnet | pools, the fallback | none |
| B16 (S, 3) | Opus | `plan_views`, the writers | none |
| B17 (S, 3) | Opus | the merge | none |
| B20 (S, 2, I) | Opus | all; the coordinator reads the diff | none |
| B2 (S, 5) | Opus | the writer | none |
| B6b (S, 5) | Opus | all | none |
| B13 (M, 4) | Sonnet | the harness of vectors | three Haiku or Sonnet leaves, a table's vectors each |
| A5, A6, A7 (M, 3 to 4) | Sonnet each | its plugins | none: one plugin folder is small |
| A8 (M, 4) | Opus | the palette through the host | none: it meets the animation runtime's wasm |
| A12, A13, A14 (M, 4 each) | Sonnet each | its list | none: the script does the move; the lead fixes what it leaves |
| C1 (S, 5, I) ◆ | Opus | the device's creation, the provider, loss | none |
| C5 (S, 5) | Opus | the composer | one Sonnet leaf: the 23 spike files brought under the pack loader's test |
| C14 (M, 2) | Opus | the NEON backend | one Sonnet leaf: the C header's emitter in the generator |
| C18 (S, 4) | Opus | all | none |

### SM3 (waves 4 to 6)

| Task | Lead | Keeps | Leaves |
|---|---|---|---|
| B3 (M, 8) | Opus | every parity item, a test each | none: one file |
| B8 (S, 3) | Opus | the copy, its measurement hook | none |
| B10 (S, 6) | Opus | ray, bounds, rect, `castRaysDown` | one Sonnet leaf: the CPU geometry store's tests to the design's cases |
| B12 (M, 4) | Opus | origin-relative columns | none |
| A10 (J, 2) | Sonnet | the guard | none |
| C2 (S, 8, I) ◆ | Opus or the strongest | the group call, the masks block, the failure path | none: every part meets the seam |
| C3 (S, 5) | Opus | the pools, the bind-group cache | one Sonnet leaf: labels on every object, with the test that finds one missing |
| T8 | Opus | the rows and the result columns | none |
| B7 (M, 5, I) ◆ | Opus or the strongest | the readers, the re-point after growth, the deletion | none |
| B18 (S, 2) | Sonnet | the target | none |
| C4a (S, 5) | Opus | the manager | none |
| C12 (M, 5) | Opus | the draw log | one Sonnet leaf: the first test group moved off `NullEngine` |
| C8 (M, 5) | Opus | uploads, kept-copy flags | none |
| C13 (M, 2) | Sonnet | the member to record 0833's text | none |
| C19 (M, 2) | Sonnet | the generator's tests, `layouts.md`'s text (the declarations are T10's) | none |
| C25 (S, 2) | Opus | the answer | none |
| B14, B19 | the coordinator | the runs, the table | none |

## 4. What it changes (estimates)

49 rows in SM1 to SM3 (the 14 tasks of (a), the 22 open ones of (b), 12 of c1, and T8): 31 Opus leads, 16 Sonnet
leads, 2 the coordinator's (B14, B19), 13 leaves. The strongest model coordinates and is a candidate lead for three
tasks (C1, C2, B7). No
derived saving is claimed: the pilot measures tokens by model before any is.
