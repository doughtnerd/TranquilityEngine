# 0676. Volumetric fog's media come from "fog" shader graphs; Fog and FogVolume only set their values

- **Status:** Accepted
- **Date:** 2026-12-03
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0047, 0048, 0081, 0110, 0250, 0664, 0672, 0675

## Context

ADR 0675's froxel grid takes its media from hand-written KSL: height fog (0110), fog volumes as smooth ellipsoids
(0672), and fog particles. Each froxel's density follows a closed formula of the component's fields. As a result the
grid draws the same smooth shapes the analytic fog draws, only lit. On a tier with volumetric fog the owner couldn't
tell it from a tier without (2026-12-03). The owner expected fog to work like water and wakes: an in-engine shader or
VFX graph creates the fog, and the component is just a way to tweak its values.

Engines that ship volumetric fog do it this way. Unity HDRP's Local Volumetric Fog takes a Shader Graph on its "Fog
Volume" target (outputs: albedo and density, per voxel). Unreal's volumetric fog runs materials whose domain is
"Volume" (albedo, extinction, emissive, per froxel). The look lives in a graph, with noise, wind, shapes and
gradients. The component places it and passes values in.

Our shader graphs compile to WGSL alone (0081) and splice into Babylon's PBR shaders. The froxel passes are our own
full-screen passes written in KSL (0250), which compiles to WGSL, GLSL and JavaScript.

## Decision

**A `fog` shader-graph target.** A fog graph describes the medium at a point: its output node has **Density**
(extinction per metre, ≥ 0; default 0), **Albedo** (the colour it scatters light with, linear; default white) and
**Emission** (light it gives off per metre, linear; default black). It has no vertex stage, no surface, no textures
and no lighting nodes. The grid lights what it returns, as 0675 does.

**Fog graphs compile to KSL**, not WGSL. They run inside the froxel media pass, which is ours, so they work on WebGPU
and WebGL2 alike. A test can also run a fog graph as JavaScript. The compiler gains a KSL language mode: node `emit`
functions already write types through `typeName`, so a node works in fog graphs unless it uses a WGSL-only construct
or helper. Those nodes are reported in fog graphs and read zero, as off-target nodes do (`NodeDef.targets`). A compiled
fog graph is one KSL function, `FN(KV4, <name>, KV3 p, KV3 l, KF t, KV4 s0, KV4 s1, KV4 s2, KV4 s3)`. It returns
(albedo, density) and sets the global `<name>Emission`. Its properties are uniforms named after the function, which
the runtime binds from the material asset and its overrides (0049).

**What a graph reads.** World Position is `p`. Object Position is `l`: for a fog volume, the point in its unit
sphere (|l| < 1 inside); for the Fog, `p`. Time is `t`. The component's values arrive as `s0`…`s3` (layout below),
through fog nodes (`targets: ["fog"]`):
- **Fog Settings:** Color (albedo for the Fog, colour for a volume), Density (a volume's), Noise, Noise Scale, Wind.
- **Height Fog:** ADR 0110's density at `p` from the Fog's height-fog fields (zero while `heightFog` is off).
- **Fog Volume Shape:** 0672's profile `max(0, 1 − falloff · r²)` inside the unit sphere, 0 outside.
- **Noise 3D** (every target): fractal value noise of a 3D position, in 0…1 with mean ½.

Settings layout. Fog: `s0` = (albedo, 0), `s1` = (heightFogDensity or 0, heightFogBase, heightFogFalloff, 0), `s2` =
(noise, noiseScale, 0, 0), `s3` = (wind, 0). FogVolume: `s0` = (colour, density), `s1` = (falloff, 0, 0, 0), `s2` and
`s3` as the Fog's.

**Built-in graphs.** `builtin:fog/fog.shadergraph.json`: Height Fog's density × (1 + noise · (2·Noise3D((p − wind·t) /
noiseScale) − 1)), albedo from Fog Settings. `builtin:fog/volume.shadergraph.json`: Density × Fog Volume Shape × the
same noise factor, colour from Fog Settings. The noise keeps its mean, so the average matches the analytic fog that
takes over beyond the grid and on tiers without it. Users can copy either graph into their project and edit the copy.

**Components.** `Fog.material` and `FogVolume.material` (`AssetRef`, kind `material`; `""` means the built-in graph)
name a material whose graph has the fog target. A graph with another target draws the built-in one and reports the
problem once. New fields on both: `noise` (0–1, default 0.5), `noiseScale` (metres; Fog 12, FogVolume 4) and `wind`
(metres per second; default (1, 0, 0.4)). They are values the built-in graphs read through Fog Settings. The analytic
fog ignores them.

**The media pass** compiles the Fog's graph and each distinct fog-volume graph (at most `FOG_GRAPH_MAX` = 4 a frame;
volumes beyond those take the built-in) into one KSL variant per set of graphs. Per froxel it adds the Fog's
(density, albedo × density) and each volume's whose unit sphere holds the point, plus 0675's particles. Emission adds
to the light scattered. The analytic fog (beyond the grid, transparent surfaces' far term, tiers without volumetric
fog) keeps 0110 and 0672's formulas and ignores graphs.

**Editor.** The Shader Graph editor offers the Fog target. Node search lists only the nodes that work in it. Its
preview draws nothing and says that fog graphs show in the scene. The listing shows the KSL. Create > Shader Graph >
Fog starts from a copy of the built-in fog graph.

**Fixed with it:** with volumetric fog on, every instanced mesh disappeared. The transparent pass sorted opaque
meshes without drawing them, which left Babylon's per-pass "active" mark on each instance's source mesh, so later
passes skipped them. Each split pass now clears the mark on what it sorts but doesn't draw.

**Also fixed with it:** height fog's density no longer grows below its base: `d · e^(−falloff · max(0, y − base))`, the
same in `heightFog.ts` and the Height Fog node. Unclamped, froxels far below the base (under the sea, about 250 m down)
overflowed to infinity and the frame went black. Height fog had never been on in a volumetric scene before.

## Alternatives considered

- **More fields on the components** (noise, gradients, shapes). Each look needs engine work, and the grid stays a
  lit copy of the analytic fog.
- **A VFX (particle) graph that emits fog spheres** (the Volumetric Fog particle output, 0675). It stays for moving
  puffs such as smoke and clouds, but a field of particles is a poor fit for a fog bank, which a density function
  describes directly.
- **Fog graphs in WGSL**, like other graphs. They would work only on WebGPU and couldn't run in a test. The media
  pass is ours, so KSL costs nothing.
- **A per-froxel 3D density texture baked from the graph.** It's a cache with the same graph behind it, and a later
  step if graphs grow costly.

## Consequences

**Positive**
- Fog looks without engine changes: drifting banks, wind, swirls, gradients, glowing mist.
- Volumetric fog now looks different from analytic fog by default: it drifts and breaks up.
- Fog graphs run on WebGL2 and in tests, through KSL.
- The compiler's KSL mode can later bring other graphs to WebGL2.

**Negative / costs**
- Each set of fog graphs is a media-pass variant to compile (warm-up), and a graph's cost is paid per froxel per
  frame (about 160k froxels on High).
- Graph look and analytic look drift apart where a graph does more than the built-in. Beyond the grid the fog
  is the analytic one.
- New public API: the target, four nodes, three fields and `material` on each component.

## Deprecates

Nothing. The hand-written media functions stay for the analytic fog.

## Notes from the build

- Fog under a transparent surface is fogged too: the apply pass fogs the opaque scene, sea floor included, before the
  water draws over it. Pirates' sea mist is a fog graph of its own (`samples/pirates/shaders/seamist.shadergraph.json`):
  the built-in graph with no density below sea level. This is a case graphs handle without engine changes.
- The fog's colour is the light it scatters (ambient, sun, lamps) times its albedo, not the Fog's `color`. A density
  that reads as a light haze in the analytic fog reads thicker lit. The Pirates scenes set `albedo` to their fog colour
  and use 0.004 per metre.

## Open questions

- Fog graphs reading textures (3D noise textures, painted density maps).
- Shadows inside fog volumes' own density (self-shadowing) beyond the sun's shadow map.
- A graph for the analytic fog on tiers without the grid.

## References

- `src/engine/render/shaderGraph/` (`compile.ts`, `nodes.ts`), `src/engine/scene/shaderGraph.ts`
- `src/engine/render/babylon/froxelPasses.ts`, `volumetricFog.ts`, `fog.ts`, `heightFog.ts`
- Unity HDRP Local Volumetric Fog with Shader Graph (Fog Volume target); Unreal Engine volumetric fog (Volume material
  domain)
