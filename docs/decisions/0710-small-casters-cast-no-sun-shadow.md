# 0710. A caster too small to see from the camera casts no sun shadow

- **Status:** Proposed (built, as Unreal does it: awaiting acceptance); amended by 0816 (warm-up draws are never size-culled)
- **Date:** 2026-12-09
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0053, 0075, 0542, 0688, 0693

## Context

The tech demo ran at about 30 fps at Low and 18–23 fps at Ultra at its pier (headless Edge, WebGPU, Ryzen AI Max+ 395 with
Radeon 8060S). The GPU process was busy 1.3 s in 3 s while the page's main thread ran JavaScript for 2.9 s: frames are
bound by the CPU cost of drawing, about 25 µs of JavaScript per draw plus the browser's WebGPU encoding.

Sun shadows were the largest share of draws. At Low, the sun's one map drew 192 of the frame's 397 draws; at Ultra, the
farthest cascade drew 175 of 777 at the title view. Most were small props (bottles, fruit, window sills, lantern glass)
far from the camera, whose shadows are a texel or two.

Unreal culls them: `r.Shadow.RadiusThreshold` drops a caster from whole-scene (directional) shadows when its bounding
sphere's radius over its distance from the view is under the threshold, 0.06 at the Low shadow scalability level down to
0.01 at Epic. Unity's equivalent is per-object (shadow casting off on small LODs, or the cascade's culling distance).

## Decision

- **The rule.** A caster draws into a directional light's shadow map (every cascade, and the single map of tiers without
  cascades) only when its bounding sphere's radius is at least `threshold` times its centre's distance from the camera
  the shadows follow (`bigEnough`, `render/babylon/shadowCulling.ts`). A camera inside the sphere always keeps it.
- **The threshold** follows the tier's shadow quality, as Unreal's levels do: low 0.06, medium 0.04, high 0.02,
  ultra 0.01 (`SMALL_CASTER`, `render/babylon/lighting.ts`). No new tier field: it follows `shadows`.
- **Where.** Per mesh in the cascade caster list (`cascadeCasterList`, which also tests the world AABB against the cascade
  now, six plane tests rather than eight corners), per instance in a thin batch's per-cascade compaction
  (`MeshBatches.expand`, ADR 0542 §3), and for a directional light's single map, which now gets the same caster list
  (its box and the size test; before, it drew every caster).
- **Point and spot lights** are untouched: their maps draw only when something in reach changed (ADR 0702), and a prop
  next to a lamp is what its shadow is for.

## Alternatives considered

- **A per-renderer "cast shadows below size" field.** More control, but every project would have to set it; the engine-wide
  rule is what Unreal ships, and `castShadows` still turns a renderer's shadow off entirely.
- **Updating far cascades every few frames** (HDRP's shadow update modes, Unreal's cached shadow maps). Cuts the same draws
  on still frames but not while the camera moves; a later step if shadows still dominate.
- **Projected size in the shadow map** (radius over the cascade's width). Independent of the camera, but a small prop near
  the camera sits in the smallest cascade anyway; distance from the camera is what decides whether its shadow is seen.

## Consequences

**Positive**
- At Low, the sun map's draws at the title view fell from 192 to 10, and the pier went from 31 to 46 fps. At Ultra, the
  farthest cascade's draws halved (175 to 86).

**Negative / costs**
- Small props' shadows disappear with distance (sooner at lower tiers), as in Unreal; a long, thin caster (a pole, a
  mast) keeps its shadow by its bounding sphere, so a thin object's shadow may go later than its size suggests.

## Deprecates

Nothing.

## Open questions

- Whether cached far cascades are still needed at Ultra once the per-draw cost is down.

## References

- `src/engine/render/babylon/shadowCulling.ts`, `shadowPasses.ts`, `meshBatches.ts`, `lighting.ts`.
- Unreal Engine: `r.Shadow.RadiusThreshold` and the `sg.ShadowQuality` scalability groups (`BaseScalability.ini`).
- Test: `src/engine/tests/babylonShadowCulling.test.ts`.
