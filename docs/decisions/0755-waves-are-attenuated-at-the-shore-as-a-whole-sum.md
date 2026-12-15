# 0755. Waves are attenuated at the shore as a whole sum

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0072, 0663 (§2, which this amends), 0664, 0742

## Context

0663 §2 shoals each Gerstner wave over the baked depth under its rest point: Green's law growth, then a breaking cap of
`0.39 d` per wave. On the tech demo's beach the waves cut through the sand: in a trough the surface dropped below the
ground, and crests passed through terrain. Three causes:

- the cap is per wave, so four waves each under `0.39 d` sum to about 2–3 × the depth, crest to trough;
- the horizontal Gerstner motion (up to twice the vertical once shoaled) was never limited by the shore, so wet
  vertices slid sideways over land;
- the baked map is coarse (4 m a texel in the demo), so the shore line itself is blurred.

Unreal's Water plugin attenuates the whole wave set near shore by a "wave attenuation" (water depth mask) factor; Crest
and HDRP's water do the same with a depth-driven attenuation of the summed spectrum. None caps waves one at a time.

## Decision

We will shoal the wave sum as a whole, in two passes, written once in KSL (`GERSTNER_SHOAL_SHADER`) with its CPU twin
(`gerstner`) step for step:

1. Each wave that feels the bottom (depth under half its wavelength) grows by Green's law (at most 2×); the grown
   amplitudes are summed, `A`.
2. Every wave is scaled by `s = min(1, 0.39 d / A) × smoothstep(0, maskDepth, d)`: the sum never passes breaking
   (`H ≤ 0.78 d`, so a trough never goes below `-0.39 d`) and fades to nothing at the shore line. Each wave then sharpens
   as before (its steepness rises toward `1 / count` by `1 − d/d₀`, horizontal at most twice vertical).
3. The horizontal amplitudes are scaled so their sum is at most the shore distance under the rest point (the depth
   map's second channel). The disc of that radius around a wet point holds no shore, so a wet vertex never moves past
   the shore line.

The breaking amount (surf foam, `sampleSurface().breaking`) is the grown sum's excess over `0.39 d`, as a fraction of
it; the mask's fade doesn't count as breaking.

- `WaterSurface.waveMaskDepth` (m, default 1.5; 0: the cap alone) is the fade's depth, like Unreal's attenuation depth.
  It is a plain number field, saved with the component; older scenes load the default.
- `PackedWaves.maskDepth` carries it to the CPU sampler; the shader reads it from `mycoWaterB.y`.
- `mycoGerstnerShoaled(px, pz, count, depth, shore, mask)` takes the shore distance and the mask; the vertex passes the
  depth map's (depth, shore) read at the rest position. `sampleWaves` takes a `shoreAt` beside `depthAt`, and
  `sampleSurface` reads both from the map, so buoyancy floats on the surface that is drawn.
- Deep water far from shore (depth at least every half wavelength and `maskDepth`, sum under the cap, shore further
  than the waves move, or no map) gives exactly the plain sum, on both backends.

## Alternatives considered

- **Keep the per-wave cap, lower the index** — still sums past the depth with more waves, and flattens single-wave
  shores that were right.
- **Clamp the final vertex height to the ground** — a hard crease that sticks to the sand, wrong normals and breaking,
  and buoyancy would need the same clamp.
- **A finer bake alone** — helps the shore line's sharpness, not the sum past the depth or the sideways slide.
- **Run-up geometry (swash moving the water edge up the beach)** — `mycoSwash` is a foam band, not geometry; moving
  rest points on land needs a mesh that extends past the shore. Left for later.

## Consequences

**Positive**
- Troughs stay over the ground and crests don't cut through it; shores read the same on WebGPU and WebGL2 and on the
  CPU (the parity test covers shore distance and mask).
- One more property, with a default that suits metre-scale beaches.

**Negative / costs**
- The vertex shader loops over the waves three times (sum, horizontal reach, displacement). Green's law's `pow` runs
  only where a wave feels the bottom.
- Waves near shore are smaller than before; scenes tuned against the old per-wave sum may want a larger `waveScale`.
- The demo's 4 m texels still blur the shore line: raising `shoreResolution` needs a rebake.

## Deprecates

The per-wave breaking cap and per-wave excess of 0663 §2 (`mycoShoalWave`), replaced by `mycoShoalGrowth`,
`mycoShoalSum`, `mycoShoalScale` and `mycoShoalReach`.

## Open questions

- Whether to rebake the tech demo's sea at a finer `shoreResolution` (needs the editor's bake).
- Geometric run-up past the rest shore line.

## References

- Unreal Engine Water plugin: water body "wave attenuation" by water depth; Crest's depth-based wave attenuation.
- McCowan's breaking index `H ≤ 0.78 d`.
