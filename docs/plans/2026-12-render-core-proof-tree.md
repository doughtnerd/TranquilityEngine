# Render core, proof stage: the task tree

Who does each task of [the plan](2026-12-render-core-proof.md). Task ids, days and acceptance are the source's
([`api-and-models.md` §11.2](../design/0827-render-core/api-and-models.md)). Leaf days, model shares and counts here
are **estimates** until the pilot (plan §11) reports.

## 1. Tiers

| Tier | Model | Owns |
|---|---|---|
| Coordinator | the strongest (the main session) | waves, contracts, the single-writer files, merges, wave reviews, the full checks, every timed run |
| Lead | the strongest for the source's S tasks, the mid model (Sonnet) for M tasks | the task's skeleton, its hard core, the glue, merging its leaves, its acceptance check |
| Leaf | the cheapest (Haiku) | one or two skeleton files filled to a quoted spec, with their own tests |

**Amended 2026-12-24, by the owner** ("Fable should be used for long term coordination, complex planning, or highly
complicated implementation. Opus should be the default for most agents, and haiku or sonnet should be for simple code
implementation, lookups, or questions"). From that point the table reads: the **coordinator** is the main session
(Fable); a **lead** is on **Opus** by default, whatever the task's level in the rows below ("strongest" and "mid"
both mean Opus now), and on Fable only where the piece is highly complicated and the log says why; a **leaf**, a
lookup, a read-only survey or a simple, fully specified edit is on **Sonnet or Haiku**. Every launch names its model:
an agent launched without one inherits the coordinator's. The reason given for the change: the night of 2026-12-24
used up the Fable allowance on default-model agents and three were cut off mid-task.

## 2. Collision audit

Every file two tasks would have touched in one wave (a hotspot), and every file a later task would have rewritten
(rework), with its fix. Seam ids are the plan's (§8). F14 to F22 come from
[the independent review](2026-12-render-core-proof-review.md), which opened the files the first audit had only named.

| # | Found | Kind | Fix |
|---|---|---|---|
| F1 | `render-abi`'s tables: P3, P4b, P4c, P7b and P8 would each add theirs | hotspot, then rework of the generated TypeScript | S0 and S1: the layouts are written down, then P2 generates all of them; two revisions are planned through the coordinator |
| F2 | `render-core/src/lib.rs`, the frame file and `render-wasm/src/lib.rs`: P4b and P4c in wave 5 would each add a module, reserve scratch and add a step | hotspot | S2: P1 declares every module with a `reserve`/`run` pair that `frame.rs` calls in a fixed order, and the full export list |
| F3 | `myco-simd`: P4a, P4b, P4c and P7b would each add operations | hotspot across waves 4 to 6 | S3: P2b adds the whole surface |
| F4 | `native/render/Cargo.lock`: a task adding a dependency changes it | hotspot | P1 declares what exists in wave 1; the coordinator adds `myco-simd` and the `gen` feature and regenerates the lock at wave 2's merge. No task edits it after that |
| F5 | `meshes.ts` and `meshBatches.ts`: P3 must store a row on each drawable, P5 replaces the batch lists, P4c needs the map from a caster's instance slot to a row | rework, and a hotspot if P4c's feed ran beside P5 | P3 owns one named hunk in wave 3 (the `row` field); P5 builds on it in wave 6; P4c's feed runs after P5 merges and reads the order from the core's own list |
| F6 | The TypeScript host: P4c, P5 and P7b each need methods on it | hotspot on `CoreHost.ts` | S4: P3 commits the host with every method the three feeds need |
| F7 | The switch: P4c, P5, P7a and P7b each need it, and the bench must flip it in a page | hotspot, and two homes | S4a: one switch on `Graphics`, live, committed by the coordinator before wave 2 |
| F8 | P8 needs the layout and a store to apply packets to | rework: a throwaway format and store | P8 starts in wave 4, after P2 and P3 |
| F9 | The bench: station names are closed lists in `benchFlags.ts` and `run.mjs`, and the runner rejects a fixed `shadows=` on a station | rework | S5: P6 registers both stations and allows the setting; P7c fills `SeamStation.ts` only |
| F10 | `createEngine.ts` and the Babylon patch: P7a (provider) and P7b (seam, flush) | rework | S6: P7a lands the provider, the shim, the gate and the flush rule |
| F11 | The visibility workspace: P2b (moves `f4.rs`) and P4c (links `vis-cull`) | hotspot | P1 declares the path dependency; P2b is the workspace's only writer |
| F12 | `render-device` and `render-wgpu`: P7a (first draw), P8 (a surface and presenting), P7b (buffers, bind groups, layer views, asynchronous pipelines) | rework across waves | One writer a wave: P7a in 2, P8 in 4 and 5, P7b in 6. The device trait's signatures come from P1 |
| F13 | Timed runs on one machine | the same collision, not a file | Each wave's review holds its measurement; wave 7 holds nothing else |
| F14 | The animation and tween wasm go stale when `native/common/` changes (P2 and P2b, both in wave 2) | hotspot on two committed builds | The coordinator rebuilds and commits them once, at wave 2's merge |
| F15 | `src/engine/render/core/wasm/`: every Rust task changes what it should hold | hotspot | The coordinator is its only writer, from wave 1, at each wave merge |
| F16 | Adapter files placed under `render/core/` would import Babylon, which the guard test forbids | a rule, not a file | They live under `render/babylon/`: `coreBatchFeed.ts`, `coreCasterFeed.ts`, `coreCascades.ts`, `sharedDevice.ts` |
| F17 | `BabylonRenderer.ts`: something must create the host and call the frame each tick | missing from every list | P3's, in wave 3 |
| F18 | `virtualShadowTask.ts` builds and calls the caster feed | missing | P4c's |
| F19 | `frameGraph.ts` and `cascadeCache.ts`: the shadow task is added, updated and cached there | missing | P7b's |
| F20 | The stage timers for "moved code" sit in `meshes.ts`, `meshBatches.ts` and `virtualShadowCasters.ts`, other tasks' files | hotspot | The coordinator adds them, inert, before wave 2 |
| F21 | `package-lock.json`: P1 adds `binaryen` | single writer | P1, then the coordinator |
| F22 | Master changes `meshes.ts`, `frameGraph.ts`, `meshBatches.ts`, `shadowPasses.ts` and the patch weekly | rework by merge | Master is merged in at each wave's start; milestones go to master early (owner item O5) |

Checked and left as they are: `native/common/wire` (P2 only); `package.json` (P1 only); `src-tauri/` (P8 adds one file
and edits none); no navigation file is in any list; no new file name differs from an existing one by case alone.

## 3. How a task runs

1. **Skeleton.** The lead commits every file its task creates: types and signatures, a doc comment naming the design
   section each function implements, stub bodies tagged with the leaf's id, module declarations so everything
   compiles, test files with named skipped cases.
2. **Leaves, in parallel.** The coordinator starts each leaf in its own worktree, branched from the skeleton commit.
   A leaf fills the stubs in its files, un-skips its tests, runs only its own checks and makes one commit.
3. **Lead core, at the same time.** The lead writes what needs judgement.
4. **Merge.** The lead merges its leaves (disjoint files: a conflict means a boundary is wrong), writes the glue and
   runs the acceptance check. The coordinator merges the task.

**Leaf rules, in every brief:** fill, don't reshape (signatures, types and module declarations stay; if one looks
wrong, stop and report); one owner a file; a fix goes back to the leaf that owns the file or to the lead's glue.

**Project rules, in every brief:** read `CLAUDE.md` first; no test-only export, member or hook; navigation is frozen;
Babylon is imported module by module and never appears in the public API; no bare `git stash`; no commit outside your
branch; Node is at `C:\Users\chris\AppData\Roaming\fnm\aliases\default\node.exe`; commit messages carry no model name.

**Leaf brief:**

```
Leaf <ID>: <one line>
Read first: CLAUDE.md; <skeleton file(s)>; <the design section or upstream file, path and commit>.
You own: <files>. Fill only the stubs tagged <ID> and the skipped tests in <test file>.
Leave every other file, signature, type and module declaration as it is; if one looks wrong, stop and report.
Rules: <the project rules above that apply to these files>.
Check: <exact command: cargo test -p <crate> <filter>, or npx vitest run <file>>.
The coordinator runs the full suite, the e2e specs, the build and every timed run.
Done: every <ID> stub filled, its tests un-skipped and passing, one commit on your branch.
Report (at most 150 words): what you did, files touched, anything in the spec you had to interpret, what you
couldn't verify.
Spec:
<the pasted excerpt>
```

## 4. The tree

Days in brackets are the source's. Leaf days are estimates. A leaf marked **after** starts only once the named thing
exists, so it depends on its lead's core and not on the skeleton alone.

### PM1 Foundations

| Task | Lead | The lead keeps | Leaves (id: files; spec) | Leaf days |
|---|---|---|---|---:|
| P1 (3) | strongest | everything: the workspace, every crate's skeleton and stub interfaces (S2), `frame.rs`, the export list, the wgpu pin, `build.mjs` (with `wasm-opt`, the revision check and the hash check), `binaryen` | none: `build.mjs` is not a port of the visibility one (the review's finding 15) | 0 |
| P2 (3) | mid | the `wire_columns!` macro, the two `Scalar` additions, the `gen` feature and generator, the version hash, the layout and property tests | **P2-L1:** `render-abi/src/tables.rs`; `proof-layouts.md` (S0) and `api-and-models.md` §3.3 transcribed column by column. **P2-L3:** not run as a leaf (build log, wave 2): the lead wrote the version-check and offset tests, the coordinator added the committed module's version check, and the column round trip through the module moved to P3, which gives `table_column_ptr` its tables | 1.0 |
| P2b (2) | mid | the move across workspaces, one file a backend, **the `scalar` feature and the backend-equality harness (neither exists today)**, the signatures of every new operation, `vis-raster`'s imports, the wasm test runner's setup | **P2b-L1:** `native/common/simd/src/scalar.rs`; the new operations, the reference. **P2b-L2:** `…/wasm.rs`; the same with `simd128` intrinsics. **P2b-L3:** `…/sse.rs`; the same with SSE. All three **after** the lead's signatures and harness; spec: the operation list of `architecture.md` §1.2 | 2.0 |
| P7a (2) | strongest | everything: the patch, the device's lifecycle, the gate, the shim, the flush rule | none | 0 |

P2b's leaves carry the 2 to 3 days the design gives to extending the vector type and the source gives no task.

### PM2 Check 1: extraction in place

| Task | Lead | The lead keeps | Leaves | Leaf days |
|---|---|---|---|---:|
| P3 (4) | strongest | `CoreMemory` and the memory-growth rule, the writer's hot path, the host and its feed methods (S4), the TypeScript handle pool, the `row` hunk, the call site | **P3-L1:** `render-core/src/scene/handles.rs` and its tests; ruling R6 (22-bit index, 10-bit generation, first-in-first-out free list, retirement) | 0.5 |
| P4a (3) | strongest | the loop over columns, the oracle test (both paths in one Vitest file) and **its equality rule** (TypeScript computes in doubles, the core in 32-bit floats), scalar and SIMD parity | **P4a-L2:** `render-core/src/cull/bounds.rs`; world bounds from a local box and a matrix. **P4a-L3:** `render-core/src/cull/frustum.rs`; the box-against-planes test. Both **after** the lead's rule and vectors | 0.75 |
| P4b (4) | strongest | what a batch is (the key's fields, from `meshBatches.ts`), per-pass lists, the oracle test against `MeshBatches` under Babylon's `NullEngine` | **P4b-L1:** `render-core/src/batch/key.rs`; packing the key into 64 bits, **after** the lead's field table. **P4b-L2:** `render-core/src/batch/sort.rs`; a radix sort over 64-bit keys with a permutation out | 0.75 |
| P4c (4) | strongest | everything: movers from the dirty log, the caster table's kinds on Night City, the feed and its test, which kinds stay on the old path | none: its test is the acceptance of the hardest task of this check | 0 |
| P5 (4) | mid | everything | none: every edit is in `meshBatches.ts` and `meshes.ts`, with lifecycle in each | 0 |
| P6 (4) | mid | the runner's interleaving, the two stations' registration, the two exports of the player, per-pass CPU attribution from the profile's call tree, the idle check | **P6-L1:** `tools/render-core-proof/report.mjs` and its test; the result file's schema (S5) to the report's tables, **after** the lead writes the schema | 0.5 |

### PM3 Check 2: the seam

| Task | Lead | The lead keeps | Leaves | Leaf days |
|---|---|---|---|---:|
| P7b (5) | strongest | the three choices of the skeleton review, the pass, the caster shaders, geometry upload, the asynchronous pipeline, the shared texture, the device interface's growth | **P7b-L1:** `tools/render-core-proof/depthCompare.mjs` and its test; two depth images of a stated format equal within one depth step, with the count and place of differences | 0.5 |
| P7c (2) | mid | everything: a station and a judgement on the result | none | 0 |

### PM4 Check 3: the worker, and pacing

| Task | Lead | The lead keeps | Leaves | Leaf days |
|---|---|---|---|---:|
| P8 (5) | strongest | the worker, `OffscreenCanvas`, the surface and presenting, the generated packer, the shared-memory consumer, the Tauri configuration, pacing by GPU completion | **P8-L2:** `spikes/render-core/worker/intervals.mjs` and its test; p50, p99, p99.9 and the share of time in frames over twice the median, from a list of frame times | 0.5 |

### PM5 The report

| Task | Lead | The lead keeps | Leaves | Leaf days |
|---|---|---|---|---:|
| P9 (2) | mid, drafting; the coordinator checks every number against its raw file | the report | none: prose the owner reads | 0 |

## 5. What it changes (estimates)

| | Source | With the tree (est.) |
|---|---:|---:|
| Strongest-model lead days | 30 (S tasks) | about 27 |
| Mid-model lead days | 17 (M tasks) | about 15.5 |
| Cheapest-model leaf days | 0 | about 6.5: 4.5 taken from the leads' days, and 2 for the vector type's extension, which the source has no days for |
| Leaves | | 13, six of which start only after their lead's signatures, rule or field table |
| Coordinator days outside the source | 0 | about 7: wave 0, the layouts (S0), the hunks before wave 2, the wave reviews and early measurements |
| Pure critical path | 29 days | about 27 days, by starting P6's harness in wave 2 (plan §5) |

**Dropped after the review** (eight of the first draft's 21): the build script (not a port), the Rust layout tests
(they read back through the built wasm), the TypeScript handle rule (the core owns the free list), two generators
written as Node scripts that can't import the engine's TypeScript, the caster feed's acceptance test, per-pass CPU
attribution (a design problem), and a JavaScript packet packer (the design's is generated Rust).

**Unsplit, and why:** P1 and P7a (design choices throughout); P4c (its test is its acceptance); P5 (two shared files,
lifecycle throughout); P7c (a measurement and a judgement); P9 (prose the owner reads).

**The pilot's measures** (plan §11): leaf first-pass success, lead overhead, tokens by model, and the Rust build loop
in a worktree. A kind of leaf that needs more than one re-run goes back to its lead.

**Not verified:** that a subagent can start its own subagents here (the plan assumes it can't); that the cheapest
model writes correct SIMD intrinsics for three backends (P2b's leaves are the pilot's test of it, with the scalar
backend and the equality harness as the check).
