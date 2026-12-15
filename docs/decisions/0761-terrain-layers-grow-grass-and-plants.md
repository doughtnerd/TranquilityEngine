# 0761. Terrain layers grow grass and plants, swayed by a wind zone

- **Status:** Proposed
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0689 (terrain; its open question "foliage/detail scattering"), 0760 (cutouts), 0108 (instancing)

## Context

The terrain (ADR 0689) draws heights and up to eight splat layers, nothing on them. Its open questions list
foliage and detail scattering. In the tech demo the meadow, the slopes around the village and the headland are a
grass texture with trees standing in it; the demo plan lists `grass_medium_01` and `flower_gazania` for the meadow
and a wind shader for it, neither built. The engine has no wind source: fog has its own drift vectors.

Unreal grows grass from landscape layers: a Landscape Grass Type on a layer scatters meshes by that layer's weight,
deterministically, near the camera, with cull distances. Unity's terrain has detail layers (grass and meshes) painted as
density maps, swayed by the terrain's grass wind settings and a WindZone.

## Decision

**1. Data: details on terrain layers** (as Unreal's grass types). Each layer in `myco.terrain@1` gains an optional
`details` list, read leniently (absent: none):

| Field | Meaning (default) |
| --- | --- |
| `mesh` | `builtin:grass` (below) or a model `asset:` |
| `material` | a material asset; empty: the mesh's own (or the built-in grass look) |
| `density` | instances per m² where the layer weighs 1; scaled by the weight (10) |
| `minWeight` | weight below which nothing grows (0.3) |
| `scale` | `[min, max]` random uniform scale (`[0.8, 1.2]`) |
| `maxSlope` | degrees; steeper ground grows nothing (35) |
| `alignToGround` | 0 upright … 1 along the ground normal (0.3) |
| `distance` | metres from the camera where it ends, faded over the last fifth (60) |
| `colors` | `[healthy, dry]` sRGB tints mixed by a large-scale noise (white, white) |
| `castShadows` | (false) |
| `wind` | how much it sways, 0–1 (1) |

**2. Placement** is pure and renderer-neutral (`plugins/terrain/runtime/details.ts`): the terrain is split into 16 m
cells; a cell's candidates are a jittered grid at the detail's density, seeded by a hash of the cell and the detail, so
the same plant is always in the same place in every view and run. A candidate stays when the layer's weight there
(bilinear from the CPU splat) times a per-instance random passes `minWeight` and the slope test; its height and normal
come from the CPU heightmap. Painting (weights or heights) regenerates the cells it touched.

**3. Drawing.** Cells within a detail's `distance × tier scale` of the main camera are built on demand, a few a frame,
and kept in a cache. Cells are grouped into 64 m chunks; each chunk draws each detail mesh as one thin-instanced mesh
(per-instance matrix and a random 0–1), so Babylon culls chunks to the frustum and a view has a few dozen draws.
In the vertex shader an instance shrinks to nothing over the last fifth of its distance and drops out by its random
value as the tier's density falls with distance (Unreal's cull distance, Unity's detail distance). Details receive
shadows and cast none by default; they write depth and velocity like any mesh, so TAA, SSR and fog see them.

**4. `builtin:grass`.** A generated clump of 7 curved, tapered blades (3 segments, 42 triangles, no texture, so no
cutout), two-sided, its normals bent towards up so a field lights evenly (as most game grass), its colour a root-to-tip
gradient tinted by `colors`. Model details (ferns, flowers, shrubs) use their own materials; their cut-out leaves get
ADR 0760's coverage mips.

**5. Wind.** A new `WindZone` component (Unity's): directional, `strength` (m/s, 3), `turbulence` (0.5),
`pulseFrequency` (0.2 Hz); the direction is the node's forward. One per scene is used (the strongest when several). A
`MycoWind` vertex plugin bends a detail instance by its height in the mesh squared × (strength + gusts from a scrolling
noise in world space) along the wind, times the detail's `wind`. Materials can opt in later (trees' leaves).

**6. Tier.** `detailDensity` (Low 0.25, Medium 0.5, High 1, Ultra 1) and `detailDistance` (0.5, 0.75, 1, 1.25),
Project settings > Graphics.

**7. Editor.** The Terrain section's layer rows gain a Details list (add, remove, the fields above; mesh and material
pickers); the scene view redraws as they change. No separate paint tool: paint the layer.

**8. Tech demo.** The grass layer (`Grass004`) grows `builtin:grass` and sparse `grass_medium_01` tufts and
`flower_gazania`; the mossy layer (`Ground037`) grows `fern_02` and `shrub_03`; the scene gets a `WindZone` from the sea.
The splat already keeps grass off the streets and beaches; the village tool clears it under houses where it doesn't.

## Alternatives considered

- **Density maps painted per detail (Unity)** — more control, more maps to paint and store; deriving from layers means
  the demo's existing splat grows grass at once, and a layer can still be painted where grass should be.
- **GPU-generated placement (compute)** — faster for huge fields, but WebGL2 has no compute; the CPU cell cache does the
  work once per cell, not per frame.
- **Grass as alpha-tested cards** — the classic; geometry blades cost little more at this density, need no cutout and
  look right up close (as Ghost of Tsushima and recent Unreal content).
- **One instance buffer per detail for the whole field** — fewest draws, but no frustum culling and a full rebuild as the
  camera moves.

## Consequences

**Positive**
- Terrain looks grown; any project's terrain gets grass by adding a detail to a layer.
- Placement is deterministic and testable without a GPU.
- A wind source other features can read.

**Negative / costs**
- GPU time: a 60 m field at 10 per m² is about 110 000 clumps, 4.6 M triangles before the tier and distance thinning. The
  build measures it in the demo and sets the demo's densities and the tier values to fit the frame budget.
- Building cells costs main-thread time as the camera moves (budgeted per frame).
- `myco.terrain@1` gains a field (read leniently, so old files load unchanged).

## Deprecates

Nothing.

## Open questions

- Blocking volumes (Unreal's) to clear grass without repainting.
- Characters and boats bending grass.
- Billboard impostors beyond the mesh distance.
- Wind on trees and other materials.

## References

- Unreal Engine, Landscape Grass Type; Unity, Terrain details and WindZone.
- `src/plugins/terrain/runtime/` (`terrainData.ts`, `splat.ts`, `terrainRenderer.ts`), `docs/design/techdemo/plan.md` §4.1.
