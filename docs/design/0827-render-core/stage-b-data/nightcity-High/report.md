# Stage (b) gate report (B14)

- **Machine:** win32 10.0.26300, AMD RYZEN AI MAX+ 395 w/ Radeon 8060S          , 32 logical cores, 63.6 GB, Node v26.13.1
- **Browser:** msedge 159.0.4402.78, headed; GPU AMD Radeon(TM) 8060S Graphics (webgpu)
- **Commit:** d7c03278f3494eb8f1d83077f861f33808237b6f (clean)
- **The arms:** the TypeScript builders' lists (ts) against the core's (core): `Graphics.renderCore.extraction`, `.casterFeed` off and on, swapped every 30 frames inside one page; 1 control launch(es) a row with the TypeScript path on both sides (the row's noise floor) and 5 A/B load(s). A row whose tier draws the sun's cascades holds `cascades` on both arms.
- **Rows:** 1: 0 on, 1 off (slower), 0 not measured. Started 2026-12-26T00:21:24.962Z, last written 2026-12-26T00:35:39.102Z.

## The rule

No row slower (`api-and-models.md` §11.4, `architecture.md` §11): renderer CPU p50 lower with the core's lists; GPU p50 no more than +0.1 ms higher, on every row because (b) adds no hand-over (the table says where a row is GPU-limited, the case §11's rule names); the median drawn scale no lower; `coreSeamMs` no higher than the proof's on a row that draws the proof's cascades and 0 elsewhere; the picture the same on every view. A row slower on any measure is **off (slower)**: it ships with the TypeScript lists. A row with a measure that could not be read is **not measured**. Differences are `core − ts`, the median over the A/B loads of each load's paired difference; negative is the core faster.

## Renderer CPU p50 by row, bench ms (`architecture.md` §11.1: expected beside measured)

Expected figures are §11.1's (bands in brackets; `measured`, `est.` or `model` as it says). §11.1 carried the proof's deltas onto its baseline because a station's camera differs from the baseline's: "(b) as measured" does the same with this run's difference, onto today's figure, or onto the proof's on a row that holds the cascades. A row §11.1 does not list is measured for the first time and has no expected figure (plan finding G3).

| Sample, tier | Today | Proof | (b) expected | Expected core − ts | Measured core − ts | Control (A/A) | (b) as measured | Gate (band's upper end) | Row |
|---|---:|---|---|---|---|---:|---:|---|---|
| Night City, High | 18.3 | 17.2 (17.1–17.3) measured | 16.9 (16.8–17.0) est. | -1.40 (-1.30 to -1.50) vs today's 18.3 | +0.10 (runs -0.21 to +0.18, 5) | +0.04 | 18.4 | ≤ 17.0: not met | **off (slower)** |

## The other measures by row

| Sample, tier | GPU p50, core − ts | GPU-limited (ts GPU p50 within 1 ms of the page's busy time) | Drawn scale p50, core − ts | `coreSeamMs` p50 | Picture | `drawListsMs` p50, ts / core | Why |
|---|---|---|---|---|---|---|---|
| Night City, High | core − ts -0.01 ms (at most +0.1) (pass) | no (GPU 14.17, busy 22.85) | core − ts 0.0000 (pass) | ts 0.00 / core 0.00 ms (0 on a row without the cascades) (pass) | every view as the TypeScript path's (pass) | 4.42 / 5.27 | renderer CPU: core − ts +0.10 ms |

## Rows that are not on

- **nightcity-High** (off (slower)): renderer CPU: core − ts +0.10 ms
