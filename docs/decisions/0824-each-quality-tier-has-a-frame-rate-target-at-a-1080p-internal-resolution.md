# 0824. Each quality tier has a frame-rate target at a 1080p internal resolution, as Unreal's scalability levels have

- **Status:** Proposed
- **Date:** 2026-12-22
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0055, 0322, 0730, 0780, 0784, 0821

## Context

The owner's instruction (2026-12-22): follow Unreal's guidelines on resolution and frame rate at each quality level;
for example, Ultra should reach 30 frames a second at 1080p. Until now the renderer's work (ADR 0821) was steered by
whatever a profile showed, with no number a tier had to reach.

**What Unreal states** (its documentation, read 2026-12-22; links under References):

- Lumen "targets 30 and 60 frames per second (fps) on consoles with 8ms and 4ms frame budgets at 1080p".
- Epic "targets a 30 fps console budget". High "targets a 60 fps console budget". Medium "targets 60 fps on Switch 2
  and medium spec PC". Low "disables Lumen features". Cinematic "targets Movie Render Queue", its offline renderer.
- "Each lower level costs approximately half of the level above it."
- The resolution those are stated at is internal: "Lumen and other features use a lower internal resolution (1080p)
  that is upsampled by TSR", which gives frames that "approach the quality of native 4K with input resolutions as low
  as 1080p". A screen percentage under 50 % is for displays above 4K or "exceptional occasions with dynamic
  resolution on console platforms".
- Dynamic resolution "adjusts the primary screen percentage according to the previous frames' GPU workload" to hold
  a frame budget (default 33.3 ms), between a minimum (default 50 %) and a maximum (100 %) screen percentage.
- Not stated by those pages: a screen percentage per level, or a frame rate for Low.

**What exists here:**

- One target for the whole project, `GraphicsSettings.targetFrameRate` (60 by default, `core/graphics.ts`).
  Automatic quality (ADR 0322) and the dynamic resolution controller (ADR 0780 §2.3, built on Unreal's heuristic)
  both read it. A tier has no target of its own.
- A tier has `renderScale`, an `upscaling` mode (the internal resolution the temporal upscaler reconstructs from)
  and `dynamicResolution` with a floor, `dynamicResolutionMin` (0.5). The default tiers are Low, Medium, High and
  Ultra, with dynamic resolution on for the top two.
- The tech demo has five tiers (Low, Medium, High, Ultra, Cinematic). All five have dynamic resolution off, and all
  but High shade every output pixel (`nativeAA`); Low draws at a render scale of 0.75.

**Where the tiers stand.** The tech demo's title view in Edge against the dev build, on the owner's laptop (an
integrated Radeon 860M), the game's canvas 1920×1080, 20 s each:

| Tier | Drawn at | Frames a second | Median frame, ms | 95th percentile, ms | Target proposed below |
|---|---|---|---|---|---|
| Low | 1440×810 | 54.7 | 16.7 | 33.4 | 60 |
| Medium | 1920×1080 | 28.9 | 33.3 | 83.4 | 60 |
| High | 1920×1080 | 22.9 | 33.4 | 133.5 | 60 |
| Ultra | 1920×1080 | 10.9 | 33.7 | 350.3 | 30 |
| Cinematic | 1920×1080 | 11.0 | 49.9 | 367.0 | none |

At a 955×537 canvas the same view runs at 30.5 frames a second on Cinematic and 59.7 on Low, and at 2547×1433
Cinematic runs at 7.2: the frame rate follows the pixels drawn, so at 1080p these tiers are limited by the GPU on
this machine. Cinematic's page thread is also busy 30 ms of each frame at the small canvas (ADR 0821's profiles),
which alone is nearly all of a 30 fps budget and twice a 60 fps one. Ultra and Cinematic have stalls of a third of
a second that these runs don't explain.

## Decision

**1. A tier has a frame-rate target, and the targets are Unreal's.** We will give `QualityTier` an optional
`targetFrameRate` (20–240). A tier without one uses the project's `GraphicsSettings.targetFrameRate`, as today.

| Tier | Unreal's level | Target | Stated at |
|---|---|---|---|
| Low | Low | 60 | 1080p output, drawn at the tier's render scale |
| Medium | Medium | 60 | 1080p internal |
| High | High | 60 | 1080p internal |
| Ultra | Epic | 30 | 1080p internal |
| Cinematic (a project's own tier above Ultra) | Cinematic | none | quality first: captures and stills |

The default tiers (`defaultGraphics`) get 60, 60, 60 and 30. The tech demo's five tiers get the table's values.

**2. The resolution is internal, and it is what gives.** A target is met at a 1080p internal resolution. A larger
output is reached by the temporal upscaler (ADR 0780), not by shading more pixels. A tier with a target runs dynamic
resolution with the tier's own budget (`1000 / targetFrameRate`), between its floor (0.5, Unreal's default
minimum) and its upscaling mode's scale. Automatic quality steps a tier down only when resolution is at its floor
and the target is still missed (ADR 0780's rule, with the tier's target in place of the project's).

**3. A target is stated for a named machine.** Unreal's are for consoles. A frame rate without a machine can't be
checked, so each target names its reference hardware in this record. Which machines those are is the owner's to
say (open questions). The measurements above are of the owner's laptop only.

**4. The page thread has a budget too.** Dynamic resolution can't help a frame the CPU limits (the controller holds
its scale then). A tier's script time per frame must fit its budget less the controller's 10 % headroom: 15 ms for
a 60 fps tier, 30 ms for a 30 fps one. ADR 0821's CPU gaps are ordered by which tier's budget they threaten, High's
first.

**5. A report says whether a tier meets its target.** One run per tier of a fixed view at a 1920×1080 output
reports frames a second, the median and 95th percentile frame time, script ms, GPU ms and the internal resolution
held. ADR 0780's benchmark sample and the tech demo's title and tour are the views. A tier meets its target when
the report says so on the reference machine; the pass rule is an open question.

**6. What a tier turns on follows its target.** Where a tier misses its target at the resolution floor, its settings
are lowered until it holds (Unreal: each level costs about half of the one above), rather than the target being
lowered.

## Alternatives considered

- **One target for the project** (today). Every tier aims for 60, so Ultra can never be a 30 fps tier with more
  turned on, and nothing says how far a tier may fall.
- **Targets at output resolution.** A 4K display would quadruple each tier's cost. Unreal states its targets at a
  1080p internal resolution and upsamples; so does this.
- **A fixed render scale per tier, no dynamic resolution.** Simple, and the tech demo's tiers are that today. A
  scale tuned on one GPU is wrong on the next; a budget isn't.
- **Targets for the owner's laptop on every tier.** An integrated GPU would need Ultra to turn off most of what
  makes it Ultra. Unreal's Medium is its level for lower-end machines.

## Consequences

**Positive**
- Each tier has a number to reach, and work is chosen by which target is missed and by how much.
- A GPU-limited tier holds its frame rate by resolution before anything is turned off.
- Ultra can spend a 33 ms frame; High and below are held to 16.7.

**Negative / costs**
- A public addition (`QualityTier.targetFrameRate`), and projects' existing tiers keep the project-wide target until
  they set one.
- With dynamic resolution on, a tier's picture is softer on a slow GPU instead of slower: on the owner's laptop
  Ultra at the floor draws 960×540 and upscales.
- On the measured machine every tier above Low misses its proposed target today, Ultra by a factor of three.
- The report needs a GPU, so it isn't part of `npm test`.

## Deprecates

Nothing. `GraphicsSettings.targetFrameRate` stays as the default for a tier without a target.

## Open questions

- **The reference machines.** Which hardware each target is stated for: for example a desktop with a discrete GPU of
  current console class for all four targets, and the owner's laptop (integrated Radeon 860M) expected to hold Low
  and Medium only.
- **The pass rule.** Proposed: the median frame within the budget and the 95th percentile within 1.5 budgets.
- **Cinematic.** No target (as Unreal's is for offline renders), or 30 as Ultra.
- **A cap on internal resolution.** Whether a tier's internal height is capped at 1080 lines on outputs above 1080p
  (so 4K is always upscaled), or left to dynamic resolution.
- Ultra's and Cinematic's third-of-a-second stalls at 1080p aren't explained.
- These numbers are from Edge against the dev build. The installed editor ran Low at 13 frames a second in the
  owner's run of 2026-12-22 (ADR 0821); the owner thinks that build was out of date, and its window size wasn't
  recorded.

## References

- [Lumen Performance Guide](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-performance-guide-for-unreal-engine)
- [Temporal Super Resolution](https://dev.epicgames.com/documentation/en-us/unreal-engine/temporal-super-resolution-in-unreal-engine)
- [Dynamic Resolution](https://dev.epicgames.com/documentation/en-us/unreal-engine/dynamic-resolution-in-unreal-engine)
- [Scalability Reference](https://dev.epicgames.com/documentation/en-us/unreal-engine/scalability-reference-for-unreal-engine)
- `src/engine/core/graphics.ts` (`GraphicsSettings`, `QualityTier`, `defaultGraphics`), `src/engine/render/dynamicResolution.ts`,
  `src/engine/render/autoQuality.ts`, `samples/techdemo/project.json`
