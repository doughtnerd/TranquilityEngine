# 0677. Volumetric fog's sampling is a choice on the Fog component: stable, jittered or jittered ×4

- **Status:** Accepted
- **Date:** 2026-12-02
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0675, 0676, 0672

## Context

ADR 0675 reads each froxel's media at one point a frame, moved through the slice by an 8-step Halton jitter, and lets
the temporal blend (0.9 history) average the points: the method of Wronski (Assassin's Creed IV, 2014) and Hillaire
(Frostbite, 2015). It assumes media that change gently within a slice.

The King of Pirates sample breaks that assumption. On the high tier (160 × 90 × 64 froxels to 100 m) a slice 40 m from
the camera is about 3–4 m deep, and a fog cloud (`prefabs/fogcloud.prefab.json`: a FogVolume of radius 18, scaled 0.35
in height, density 0.15 / m) is about 12 m tall with an edge that goes from empty to dense within a slice. One jittered
point then reads the edge as wholly in on one frame and out on the next; the 10% of each frame the blend keeps showed
as flicker (one jitter for the grid) or crawling lines (a jitter per froxel). Playtests on 2026-12-02 confirmed it: the
lines went when the jitter was frozen with the blend still on.

The fix built that day reads four fixed points through each slice (the centres of its quarters) with no jitter, and
clamps the history to the current frame's neighbourhood. It is steady for any content, but departs from 0675: a very
thin, dense feature can show faint, steady banding at slice boundaries that jitter would have hidden. Which one looks
better depends on the content, and comparing them in a scene needs a switch.

## Decision

We will add a choice of sampling method to the Fog component, read by the media pass each frame.

- **The field.** `Fog.volumetricSampling: "stable" | "jittered" | "jitteredSupersampled"`, default `"stable"`, a
  dropdown in the inspector (`@field(String, { choices })`), shown while `volumetric` is on, beside `temporal`. Saved in
  scene files; scenes without it read `"stable"`.
  - **`stable`:** four fixed points per slice, the centres of its quarters; no jitter. Steady; may band faintly on very
    thin dense features.
  - **`jittered`:** ADR 0675's method: one point per froxel a frame, at the 8-step Halton jitter turned per froxel by a
    hash of the froxel (Hoskins; not interleaved gradient noise, whose structure shows as lines once a froxel spans
    several pixels). The hash has no frame term, so each froxel still walks all 8 evenly spaced points every 8 frames,
    only starting at a different one. Cheapest; relies on the blend; flickers on dense, sharp-edged media like the
    pirate clouds.
  - **`jitteredSupersampled`:** four points per slice, each jittered within its quarter. No banding, with a quarter of
    `jittered`'s swing from frame to frame.
- **Without `temporal`,** both jittered methods read the slice's middle (and `jitteredSupersampled` its quarters'
  centres, as `stable` does): there is no blend to average a jitter.
- **No recompile.** The method reaches the shader as a uniform (`mycoVolSampling`: point count, the frame's jitter,
  how far the froxel hash turns it, and whether the lighting is read at the point), packed each frame by
  `slicePoints` in `render/volumetricGrid.ts`; point i of n is at (i + j) / n of the slice, and the media loop stops at
  the point count (at most `MEDIA_SAMPLES`, 4). Switching it in the inspector or from a script changes no shader.
- **Lighting** (the sun's shadow, local lights) is read once per froxel: at the jittered point in `jittered`, at the
  slice's middle otherwise.
- **The blend** stays 0.9 history, clamped to the current frame's neighbourhood (six neighbours and the froxel), for
  every method.
- **Code.** `render/components.ts` (the field), `render/babylon/fog.ts` (passes it on with the other settings),
  `render/babylon/volumetricFog.ts` (packs the uniform; `sliceJitter` and `halton` return to `render/volumetricGrid.ts`),
  `render/babylon/froxelPasses.ts` (the media loop).

## Alternatives considered

- **A fog graph node** — a fog graph (0676) gives the media at one point; how many points a froxel reads, where, and how
  frames blend are the grid's, shared by every graph in it (several volumes overlap one froxel). A node could ask for
  something the pass can't honour per graph.
- **A tier setting (`Graphics.volumetricFog`)** — the right method depends on the content (thin dense clouds vs wide
  thin fog), not the device; tiers already choose the grid's size.
- **Only `stable`** — what is built; loses 0675's method for content where it looks better, with no way to compare.
- **A define per method** — recompiles the media pass on every switch; a uniform and a loop bound cost nothing measurable.

## Consequences

**Positive**
- A scene can use the method that suits its fog, and an author can compare them live.
- 0675's published method stays available and tested.
- `stable` keeps the playtested result as the default.

**Negative / costs**
- One more setting to explain; the descriptions say what each trades.
- The media loop has a uniform bound instead of a constant one (`jittered` reads one point, not four: cheaper).
- Three methods to test instead of one.

## Deprecates

Nothing. It amends 0675's sampling (one jittered point a frame) into one of three choices; 0675 becomes "Accepted,
amended by 0676 (media from fog graphs) and 0677 (sampling choice)".

## Open questions

- Whether `jitteredSupersampled` should become the default once compared in more scenes.
- A blend weight per method (0.95 for the jittered ones), if comparisons show it helps.

## References

- Wronski, *Volumetric Fog: Unified compute shader based solution to atmospheric scattering*, SIGGRAPH 2014.
- Hillaire, *Physically Based and Unified Volumetric Rendering in Frostbite*, SIGGRAPH 2015.
- Karis, *High Quality Temporal Supersampling*, SIGGRAPH 2014 (the neighbourhood clamp).
- `src/engine/render/babylon/froxelPasses.ts` (media and temporal passes), `src/engine/tests/volumetricFog.test.ts`.
