# Render core: handoff from design to the proof stage's build plan

Written 2026-12-23, when the owner accepted the technical design. The next step is a build plan for the **proof
stage** only (`plan-milestone-build` on `api-and-models.md` §11.2). Nothing after the proof is planned until the owner
decides on its results.

## Where things are

- Branch `claude/zen-neumann-0c5df7`, in the worktree `.claude/worktrees/scripting-gaps-a49e1a`. `master` was at
  `af6b14e42` when this was written and the branch is ahead of it, not behind.
- Commit `58841b8b3`: ADR 0827, the review round (`docs/rfc/0827/`) and the spikes (`spikes/render-core/`).
- After it (check `git log` for whether they are committed yet): `docs/design/0827-render-core/`, ADR 0828, this file,
  and the rows for 0827 and 0828 in `docs/README.md`, `docs/architecture/implementation-status.md` and ADR 0821 row 30.
- Record numbers: 0827 (direction, accepted), 0828 (design accepted, the owner's answers). 0826 is taken by a record on
  the branch `worktree-agent-a67f925a2479726e3` (gap 37, not merged). The next free number is 0829.
- wgpu: asynchronous pipeline creation is the upstream pull request gfx-rs/wgpu#11548, not merged. The v31 backport is
  the branch `myco/v31-async-pipelines` of the local clone `C:\Users\chris\git\wgpu`.

## Read, in this order

1. `docs/design/0827-render-core/README.md`: the summary, the owner's decisions, what verification found.
2. `docs/decisions/0828-…md`, then `docs/decisions/0827-…md` (the "Proof stage" and "Gates" sections).
3. `docs/design/0827-render-core/api-and-models.md` §11.2 (the proof's tasks P1 to P9), then §3 (tables), §4 (layouts),
   §5 (the ABI) and §7 (crates) as each task needs them.
4. `docs/design/0827-render-core/architecture.md` §1.2 (the data-layout rule and SIMD), §3.2 (a staged frame, with
   Babylon as guest), §8 (the proof's three checks and their pass and fail rules), §11.1 (expected renderer CPU).
5. `docs/design/0827-render-core/rulings.md` (R1 to R31): where the two documents differed and what was decided.
6. `spikes/render-core/README.md` for every measured number, and `spikes/render-core/baseline/` for the Babylon
   baseline and CPU profiles.

## Settled: don't reopen

- Path (b): a Rust core on wgpu in `native/render/`, WebGPU only, one crate for wasm and a native GPU (ADR 0827).
- The proof stage is the first commitment, and the owner decides after it (0827, 0828).
- The render scene is struct-of-arrays columns in the core's memory with a log of written rows; `myco-wire` gains
  `wire_columns!`; one generator emits the TypeScript layout and the C header (R3, R4).
- The frame is `beginFrame` → `plan` → features write the frame arena → `execute`; views are re-acquired after every
  call that can grow memory (R1, R2).
- `simd128` is always on; the shared 4-wide vector moves to `native/common/simd` (`myco-simd`); every measurement of
  moved code is reported scalar and with SIMD (R16, R27).
- The proof's seam pass is the main light's shadow cascades, a pass Babylon draws today (R15). The virtual shadow maps'
  raster moves in stage (c).
- Babylon gets the host's device through an external-device provider added to `patches/@babylonjs+core+9.32.0.patch`;
  wgpu gets it through the shim the boot spike used (R14).
- Frame pacing is in scope, and the proof's worker check measures it (0828, R31).
- The engine is left-handed, +Y up, +Z forward (ADR 0164). The comment at `render/babylon/meshes.ts:94` is stale.
- No quality is traded for speed, and WebGL2 stays until its own floor record is accepted.

## Gotchas found on the way

- `Graphics.frameStats.cpuMs` is renderer CPU only (`BabylonRenderer.ts:555` to about `849`), not the page thread. ADR
  0824's page-thread budget is 15 ms for a 60 fps tier.
- LudumVitae's display runs at 50 Hz: measure with the frame limit off. Use the built player in Edge and interleaved
  A/B runs. The bench's exported player may still be a profiling build (`MYCO_PLAYER_PROFILE=1`): rebuild the release
  player before a timed baseline. The bench's `--dynamic` switch has no effect.
- The proof's first gate has a thin margin: the model gives 1.0 to 1.2 ms against a gate of 1.0 ms on Night City High.
  It is reached only if the caster lists also feed the virtual shadow maps (task P4c).
- The proof's longest chain is 29 days: the seam check (P7c) waits for the measurement harness (P6).
- Recorded `passMs` values are GPU time. The proof's harness (P6) must attribute renderer CPU per pass.
- wgpu can import only textures. Whether its web backend can hand out a `GPUBuffer` is unverified, and matters from
  stage (c), not in the proof.
- Navigation is frozen: `native/nav/`, `src/engine/nav/`, `src/plugins/navigation/` are not touched. `native/render/`
  is its own Cargo workspace.
- Parallel worktree agents run `npm run typecheck` and Vitest only. The coordinator runs the e2e specs once on the
  merged result. Master's e2e was red on LudumVitae before this work (cause not investigated): take a baseline first.
- Node isn't on PATH in agent shells: `C:\Users\chris\AppData\Roaming\fnm\aliases\default\node.exe` (Node 22 for e2e is
  under `…\fnm\node-versions\v22.24.0\installation`).
- wgpu's contributing guide asks that issue and pull-request text be written by the author, so anything posted
  upstream is drafted as facts for the owner to word.

## Open

- Go or no-go after the proof, and the worker build with it (the owner).
- The frame-time stability gate's numbers (the owner, from the proof's pacing measurement).
- Forward+ or a deferred base pass (the owner, when stage (d) starts).
- The device floor record without WebGL2 (written during stage (d)).
- The two candidates of `architecture.md` §7.7 (culling groups before objects; mip chains in one compute pass): ranked
  from the proof's per-pass CPU figures, not scheduled.
- Night City's drawable count and geometry size are estimates until task P3 counts them.
- ADR 0821: gap 37 (a lighting fix that costs 0.4 to 0.8 ms of GPU time) and gap 35's terrain part wait on the owner.

## Next step

**Done 2026-12-23:** the proof stage's build plan is [`2026-12-render-core-proof.md`](2026-12-render-core-proof.md), with its [handoff](2026-12-render-core-proof-handoff.md). Start there.

Run `plan-milestone-build` on the proof stage: `api-and-models.md` §11.2, tasks P1 to P9, 47 days in two tracks (in
place: P1, P2, P2b, P3, P4a to P4c, P5, P6; seam: P7a to P7c; worker: P8; report: P9). The plan goes in `docs/plans/`.
The proof ends with `docs/design/0827-render-core/proof.md`, which carries the three checks' numbers to the owner.
