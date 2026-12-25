# Render core stages: what seam T10 left, in two tasks before wave 4

Layout revision 7 is declared and merged ([its specification](2026-12-render-core-stages-rev7.md)); the committed
module is built from it. Two tasks run side by side on disjoint files, each one agent in its own worktree. Both read
`CLAUDE.md`, both ground-rules files, and the "First", "Rules", "Checks you run" and "Report" sections of
[the wave 3 page](2026-12-render-core-stages-wave3.md), which bind them except where this page says otherwise:

- A worktree with no `node_modules` resolves the parent checkout's: **do not stop for it**, and do not make a link or
  junction to another checkout's `node_modules`. Tests that construct a `BabylonRenderer` may fail there for the
  missing Babylon patch: report them, they are the coordinator's.
- Never `git stash`. To show a test fails without your change: `git checkout <base> -- <files>`, run, restore.
- `native/render/crates/render-abi/**` and `src/engine/render/core/abi.generated.ts` are **frozen at revision 7**. If
  you need a field, flag or export that is not there, say exactly what in your report.
- Never commit `src/engine/render/core/wasm/**`.

## T10b: the stages' follow-ups (Opus; Rust)

Branch `stages/t10b-stages`. Yours: `native/render/crates/render-core/src/{occlusion,lod,scene,skin}/**`,
`render-core/src/frame.rs`, and `render-core/tests/**`.

1. **A damaged packet changes a core column.** `cargo test -p render-core --test packet` fails:
   `truncated_and_corrupted_packets_are_refused_or_applied_inside_the_tables`, "round 1178: a core column". The test's
   seed is fixed (99); revision 7 grew the frame section by 8 bytes, so the same seed now draws other damage, and it
   found a packet that `packet::apply` takes and that writes a column only the core writes. T10's lead also saw it
   with other seeds on the commit before, and named two causes: header flags with unknown bits are accepted, and a
   resync leaves live rows the page never handed out. Find each cause by reading what the failing round did (do not
   guess from this page), fix it in `scene/packet.rs`, and make the test hold for several seeds, not one. The rule
   the test states stands: a packet is refused whole, or applied inside the tables' page-written columns.
2. **Occlusion reads the core's LOD levels** when `frame.lod.source == LevelSource::Core` (by drawable row, from
   `LodOut`), and the host's (table 6) otherwise, as today. The order is already LOD then occlusion. A test through
   `frame` with both flags set: a group the core's LOD hid does not occlude. The occlusion oracle vectors stay equal.
3. **`lod` reserves its group rows from `Capacities.lod_groups`,** not `capacities.drawables`.
4. **The worker's packet carries revision 7's tables:** in `packet.rs` `frame_rows`, the overlay tables' rows are
   `FrameSettings.overlay_vertex_count` and `overlay_range_count` (tables 17 and 18), table 20 (`ViewParams`) is a list
   of `view_count` rows, and table 19 (`LodGroup`) travels as a row table. Tests: a page's frame with rows in each
   reaches a worker's tables.
5. **`plan` allocates nothing with the four stage flags set** (`LOD_SELECT`, `OCCLUSION`, `LIGHTS`,
   `LOCAL_CASTERS`): the existing allocation tests run with none set. Add the test; fix what it finds.
6. `skin/mod.rs`'s doc still says nothing is declared: revision 7 declares `Capacities.palette_joints` and
   `skin_palette_ptr` (B8 fills them in wave 4; leave the body to B8).

Checks: `cargo test --workspace --no-fail-fast` in `native/render` (414 pass, 1 fail, 1 ignored at the base: the one
failure is item 1); the six vectors checks; `node native/render/build.mjs`, then `node --test native/render/tests/`
(37 pass), then `git checkout -- src/engine/render/core/wasm`.

## T4r: the page host's surface for wave 4 (Opus; TypeScript)

Branch `stages/t4-refresh`. The second half of seam T4 (plan §8): the files wave 4's tasks fill, as signatures with
stub bodies, so none of them edits `CoreHost.ts`, `CoreMemory.ts` or `feeds.ts`. Read the design's §5.1 (the export
table), §5.2 (`executeGroup`), and the rows of B8, B10, B12 and C2 in §11; `render-core-stages-rev7.md` §2 for the new
exports; and how the first half of T4 left `ViewRequests.ts`, `ImportSlots.ts` and `DrawableWriter.ts` (one file a
task, the method on `CoreHost`, a line in `hostSurface.test.ts` that fails by naming the task until it is built).

Yours: `src/engine/render/core/{CoreHost,CoreMemory,feeds,abi}.ts`, the new files below, `hostSurface.test.ts`,
`CoreHost.test.ts`.

1. **`Transforms.ts`** (B12: the origin-relative transform columns), **`Palettes.ts`** (B8: the skin palette arena,
   over `Capacities.palette_joints` and `skin_palette_ptr`), **`Queries.ts`** (B10: ray, bounds, rect and
   `castRaysDown` over the query exports): each with the signatures the design gives, stub bodies that throw naming
   the task, and its line in `hostSurface.test.ts`.
2. **`CoreHost.executeGroup(group, leave)`** as §5.2 gives it, over `execute_group` and the masks block at
   `seam_masks_ptr` (sized from `Capacities.passes`, `leave` then `done`: the specification's §2). The core's body is
   a stub until C2: the host's method is real, tested against the built module (it returns the stub's status), and
   `CoreMemory` re-reads the block's address after any call that may grow memory.
3. **The glue for every revision 7 export** in `CoreMemory.ts` (typed, one line each), and the two new capacities
   (`lod_groups`, `palette_joints`) written with the rest: zero unless a caller reserves them, so nothing changes
   for a game.
4. `feeds.ts` gains the `DepthGroupFeed` interface the design names (§4.5, "Revision 7"), as a type only.

Behaviour unchanged: every `Graphics.renderCore` switch is off by default, and with one on the picture is the same
(no frame flag of revision 7 is set by this task). Checks: `NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit`;
`npm run check:filenames`; `npx vitest run src/engine/render/core src/engine/render/babylon/core`; the guards
`src/engine/tests/coreImports.test.ts` and `babylonImports.test.ts`.

## Report (each, at most 400 words)

As the wave 3 page's. T10b adds: each cause found in item 1, with the round that showed it. T4r adds: each signature
where the design was silent and what you chose, so B8, B10, B12 and C2 can be told.
