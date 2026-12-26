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

These are estimates; nothing has been timed yet. One launch is about 3 to 4 minutes on the owner's machine: loading
two Worlds, then a warm-up and 5 × 960 frames at roughly 40 to 60 fps. The estimate comes from stage (b)'s Night City
row, 854 s for six one-World loads of 4,500 frames. A row of six launches takes 20 to 25 minutes, so both rows take
40 to 50 minutes. Option C with ten loads per arm takes 50 to 70 minutes per row.

## Not yet run

The station has not run once in a browser. Its unit tests (`node --test tools/render-core-timing/`) drive the
schedule, the path, the statistics, the report and the page against a stand-in player. The first real run is where
these are confirmed:
- the built player keeps the Engine's underscored method names;
- a CoreSurface starts in an attached tile;
- freezing a World and hiding its canvas leave the other World's timings clean;
- the samples' scripts tolerate a second copy of their scene in the page.
