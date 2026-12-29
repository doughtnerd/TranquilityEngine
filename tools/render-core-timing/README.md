# The two-World timing station (task F9)

Times Babylon's frame against the render core's frame (`Graphics.renderCore.frame`, ADR 0834) by the project's balanced
in-page method, although the switch is read only when a World's surface is made. Design:
[core-frame.md §4.4](../../docs/design/0827-render-core/core-frame.md) option A; ruling R84 of
[the CM2 plan](../../docs/plans/2026-12-core-frame-cm2.md). The gate's first rows (F11) are Night City and the tech
demo at High. Like the plan says, they are **recorded, not gated**: at CM2 the core frame does not draw the whole of
Night City, and each report names what it leaves out.

## How one page holds two Worlds

One page holds the scene twice. Slot 0 is the World the player made. Slot 1 is a copy the station makes beside it, on
its own canvas at the same size. For each slot the frame switch is set before that slot's surface is made. In each
block only one slot is stepped and drawn; the other is frozen and hidden. Both replay the same camera path by frame
index. Nothing is added to the engine. The page (`page.mjs`, whose header gives every entry point) uses:

- the public `Graphics.renderCore.frame`, `engine.createWorld` and `defineSystem`;
- the Engine's `@internal` methods that the player's `window.engine` already has: `_attachView` (the editor's tiles),
  `_freezeWorld` (the game view's per-World pause), `_addFrameHook` (the debug link's), `_viewStates`, `_worldConfig`
  and `_world` (a World's clock and, once at the end, its surface's `diagnostics()`).

The core frame cannot be in both slots, because the core's module holds one core per page (`CoreSurface.ts`, "One core
a page"). So the A/A launch has Babylon in both slots. The core's own slot bias comes from the A/B launches, which run
with the slots both ways round (`ab` puts the core in slot 1, `ba` puts it in slot 0).

## Commands

The coordinator runs these on a quiet machine (see below). Build and export first:

```
npm run build
npm run export -- samples/nightcity --out test-results/timing/nightcity-build
npm run export -- samples/techdemo --out test-results/timing/techdemo-build
```

Then run the two rows. Each command runs two A/A launches, two `ab` and two `ba`: aa, ab, ba, ba, ab, aa.

```
node tools/render-core-timing/run.mjs --build test-results/timing/nightcity-build --project samples/nightcity
node tools/render-core-timing/run.mjs --build test-results/timing/techdemo-build --project samples/techdemo
```

Each command writes `test-results/render-core-timing/<sample>-High/`:
- `launch-NN-<mode>.json`: each launch's raw columns and console lines;
- `run.json`;
- `report.txt` and `report.json`.

`--report DIR` rebuilds the report from those files without a browser. Copy a run out of `test-results/` before a
browser suite runs.

Other options are listed by `--help`. The ones most often needed:
- `--loads N`, `--control N`, or `--order aa,ab,ba,aa`;
- `--frames`, `--passes`, `--block`, `--settle`;
- `--clock held` (a still scene);
- `--worker` (the core frame in a worker);
- `--no-idle-check`, which records that the check was skipped.

## Where the time goes: `--profile` (F12)

A second kind of run, for the design's F12: each stage's **share** of the core's own CPU time, and which draws only one
renderer makes. It is not a timing. It wraps WebGPU's own methods in the page, which costs time in every frame, so its
report prints shares and counts, and no millisecond; the times are F11's, from the runs above.

```
node tools/render-core-timing/run.mjs --profile --build test-results/timing/nightcity-build --project samples/nightcity
node tools/render-core-timing/run.mjs --profile --build test-results/timing/techdemo-build --project samples/techdemo
```

Each writes `test-results/render-core-profile/<sample>-High/` from two page loads, one World each: the core's frame, then
Babylon's. The report's first line starts `# Render core profile (F12): <sample>, High.` and its last is
`Problems: none.`; with problems the last line gives their number, the list stands above it, and the exit code is 1.

- **Shares.** The whole is `Graphics.frameStats.cpuMs`: the sync, the plan's twelve stages and its remainder, setup and
  compile (to the first command encoder), encoding by pass, the gaps between encoders, `queue.submit`, the remainder.
  They are ratios of means over the sampled frames, because the core's stage times are whole microseconds. The stages,
  the cascade planner's time and the counters come from the surface's diagnostics (`features.coreFrame`, ruling R156);
  a build without them is said to be without them, and the plan is given whole.
- **Draws.** At `--draw-frames` (four path frames by default) both renderers' draws are listed by pass and matched by
  index count and instance count. What is left on either side is the extra draws, each with a reading: cut into another
  number of draws, another number of instances, one side's alone, or counted by the GPU. The rows add up to the
  difference. Babylon draws indirectly from arguments the CPU wrote, so those are read; an instance count from a buffer
  a shader may write, or that a buffer copy or clear wrote, is said to be the GPU's.
- **Indirect arguments not seen.** Each path frame has a line with the indirect draws whose arguments were read, for
  every pass that has some. It is a problem when one draw or more has arguments that nothing was seen to write (either
  renderer), or when a pass of Babylon's in the table had none read at all. The second rule leaves out `vsm raster` and
  `clusterLate#`, whose arguments the GPU writes by design. A pass where only some are the GPU's (crowds) is not a problem.
- **Nothing seen.** A path frame where a renderer recorded no pass, no draw or no `queue.submit` is a problem that says which.
- **The same moment.** Both pages step their content clock to `--clock-start` (20 s) before the path begins. What moves by
  that clock is in the same place in both; what scripts place at random is not. `--clock held` keeps it at that time.

## The fallback

**Fallback (option C).** If the two-World page fails on a real run, `--method loads` interleaves page loads with one
renderer each, at least ten per arm (babylon, core, core, babylon…). The floor is the split-half spread of each arm's
loads. That report says in its header that it is **not** the in-page method.

## A quiet machine

These rules come from the stages log and the owner's balanced-run method:

- Nothing else runs: no build, test suite, agent, download, indexer or second browser. A run made with an agent
  reading files beside it "decides nothing". Before each launch the runner checks how busy the machine is
  (`render-core-proof/idle.mjs`). It warns at 1.0 busy cores, and at 2.0 it refuses (exit 3).
- Edge, headed (not `--headless`), on this machine's GPU, with the window in front and left alone. Don't change the power
  plan or the plug during a run.
- Each row has its A/A launches, which measure the slot bias. Launches run in a balanced order with a rest before each
  (`--rest`, 10 s). The first launch after a cold start is often the fastest; the balanced order spreads that across the
  arms.
- Look at what each World drew before trusting a time. The report lists the core frame's own "cannot draw yet" lines.
  Twice in the past, a "faster" build turned out to be dropping meshes.

## What it reads, and the statistics

**Per sampled frame and slot:**
- from `Graphics.frameStats`: `frameMs`, `cpuMs`, `gpuMs` (timestamp queries), `syncMs`, `prepareMs`, `passesMs`,
  `submitMs`, `drawListsMs`, `coreSeamMs`, `drawCalls`, `triangles`, `scale`, the drawn size, every `core…` stat, and
  each pass's GPU time (`passMs`);
- from the page: `pageMs` (frame to frame) and `stepMs` (the Engine's whole step on the main thread).

A frame that made a shader or pipeline is excluded and counted.

**How the statistics work:**
- A paired unit is two adjacent blocks, one per slot. Units alternate ABBA, and each pass starts with the other slot.
- The first `--settle` frames after each swap are not sampled.
- Each arm gets a median and p95.
- core − Babylon is (ab − ba) / 2 over the launches' median unit differences, with Welch's 95 % interval; the slot
  bias cancels out of it.
- β (the slot bias) is read twice: from the A/A launches (with its interval) and from the A/B launches ((ab + ba) / 2).
- A difference is claimed only when its interval excludes 0 and it is larger than the A/A floor (|β_AA| plus its
  half-width).

## How long it takes

A launch of CM2's two rows took 121 to 143 s on the owner's machine, at 20 ms a frame, so a row of six launches is about
14 minutes with the rests. By the same rate (an estimate) option C with ten loads per arm is about 45 minutes a row, and
a profile about 5 minutes: two launches, each with 1,200 warm-up frames for the content clock and 4,800 frames of path.

## What has run

The timing ran for CM2's two rows (`docs/design/0827-render-core/cm2-data/timing-*-high.txt`). The A/B launches all
finished. **The A/A launches did not:** two Babylon Worlds in one page crashed it on the tech demo every time and on Night
City once of twice. Give the tech demo `--control 0`: its report then lists "no A/A launch" as a problem and exits 1,
which is expected, and claims no difference against a floor.

**`--profile` has not run in a browser yet.** The unit tests (`node --test tools/render-core-timing/*.test.mjs`) drive it
against a stand-in WebGPU and a stand-in player.

### What the first run confirms

Each of these, when it is not so, is a problem in the report or stops the launch with its reason, unless noted:
- the browser's WebGPU objects take the wrapped prototypes, in both renderers;
- the built player's Engine has `_setTiming`, as it has the station's other underscored methods;
- the core's encoders and passes carry the labels `groups.mjs` groups, and Babylon's passes are named by their tasks;
- the World's clock has not passed `--clock-start` by the time the scene is loaded;
- the arguments of Babylon's indirect draws are written with `queue.writeBuffer`.
