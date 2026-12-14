# 0741. The sun's cascades keep what their still casters drew

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0075, 0688, 0702, 0710, 0711, 0733, 0739, 0740

## Context

A cascaded shadow map drew all its casters every frame. In the tech demo's town that was 345 draws, 3.6 ms of the GPU and the largest share of the draws that still ran Babylon's code, for four maps that were nearly the same as the frame before. Point and spot lights have kept their maps since 0702 and 0711. Unreal caches a movable light's cascades the same way, and Unity HDRP can cache a directional light's.

## Decision

On WebGPU, each cascade keeps what its still casters drew (`lights/cachedCascade.ts` decides, `babylon/cascadeCache.ts` and `cascadeCopy.ts` draw).

- **Still casters are drawn once**, and again when one of them in that cascade comes, goes or changes, or the cascade has to move. Every 240 frames they are drawn again anyway, because some changes aren't seen (a cutout edited in a material).
- **Movers are drawn over them each frame.** A mover is a caster with a skeleton or morph targets, one whose material moves its vertices by the time, or one that moved in the last 30 frames. Each time a caster moves again after settling, it has to stand still twice as long (480 frames at most), so one that fidgets stays a mover.
- **Last frame's movers are taken away by rectangle.** A cascade is copied whole before movers first cover it. After that only the rectangles they drew in are restored.
- **A cascade nothing moves in has no render pass.**
- **A cascade is drawn 10 % wider than it needs to be** and stays where it is until the view leaves it. All still casters in it are drawn, not just those the camera can see the shadows of (0733).
- **A cascade that can't stay is drawn whole**, as before: a fast camera, or a light that turns every frame.
- **A cascade isn't kept while something in it couldn't be drawn yet** (a shader or a cutout texture still loading).
- **WebGL2 draws cascades whole**, as before.

## Alternatives considered

- **Scrolling the map as the camera moves**, as Unreal does. It redraws only the new edge, but needs a clipped draw of two strips for each step. The wider box was simpler; scrolling could come later.
- **Far cascades drawn every few frames.** Shadows of things that move would lag behind them.
- **Restoring by copying the whole cascade each frame.** WebGPU can't copy part of a depth texture, and a whole one takes 0.75 ms a cascade.

## Consequences

**Positive**
- Town, camera still: 43.4 → 40.7 ms (paired: −2.7 ± 0.4), with 3 ms less JavaScript.
- The harbour's shadow pass went from 2.0 ms of the GPU to under 0.1 ms.
- With the world stopped, every texel of all four cascades was the same as when drawn whole.

**Negative / costs**
- **Nothing gained while the camera circles the town at 8 m/s** (+1.0 ± 2.5 ms): the cascades move every few frames, and each move costs a copy.
- Shadows have 9 % fewer texels a metre.
- A cascade with movers takes 96 MB more at 4096².
- A shadow can be up to 240 frames late after a change that isn't seen.

## Deprecates

Nothing.

## Open questions

- Should cascades scroll, to gain with a moving camera?

## References

- Build log, "Cached sun shadows" (2026-12-14).
