# 0664. Water surfaces draw through a "water" shader-graph target, with a shipped Ocean graph as the default

- **Status:** Proposed
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0047, 0048, 0049, 0050, 0072, 0222, 0225, 0250, 0459, 0663

## Context

Water (ADR 0072, 0459, 0663) draws through one hand-written shader: KSL functions (`render/water/gerstner.ts`,
`ripples.ts`, `wakeShader.ts`, `shoreShader.ts`) injected into Babylon's PBR material by the water plugin
(`render/babylon/water.ts`). Its look is set by `WaterSurface` fields (colours, foam amount, normal detail,
roughness, opacity, reflectivity). A game can't restyle it as toon water, lava, a swamp or a magic pool, or add its
own layers, without editing engine code.

Everything else that draws a surface can be restyled through a shader graph (0047): a material asset names a graph,
and the graph's target (`lit`, `unlit`, the sprite targets) picks the built-in material it extends and the output
ports. Nodes can be limited to some targets (`NodeDef.targets`), so sprite-only nodes already exist.

Two things make water different:
- **Buoyancy samples the waves on the CPU** (`sampleSurface`, shoaling included), and the drawn surface must match.
  A graph that moved vertices freely would float objects on a sea that isn't there.
- **The water's inputs are engine data, not material properties:** the wave set and its clock, the wake field and
  trail textures, the baked depth map, the opaque scene depth, and the tier's limits. They're bound per frame by the
  water feature.

0663 wrote its shader parts as standalone KSL functions with their own tests, so they can become nodes almost
unchanged. The owner asked for this record once 0663 was built (2026-12-01).

## Decision

**A `water` shader-graph target.** It extends the PBR material the way the water plugin does today, with the same
injection points (0222). Its vertex stage is fixed: the engine displaces each vertex by the surface's shoaled waves
and the wake field's height, exactly as now. **The water target has no Vertex Offset port**, so what is drawn is
always what `sampleSurface` returns. Its output ports are Base Color, Alpha, Roughness, Metalness, Normal (a
world-space bend added to the wave normal), Emission and **Foam** (0–1; foam whitens the colour with the surface's
foam colour and raises roughness, as today, unless the graph handles colour itself).

**Water nodes**, available only in the water target (`targets: ["water"]`). Each wraps one existing KSL function:
- **Water Waves:** displaced position, wave normal, crest foam (the Jacobian), the breaking amount, height above
  rest.
- **Water Depth:** depth at the point, shore distance, the seaward direction (the baked map; deep water without
  one).
- **Water Wake:** the wake's slope, height and foam (field near the camera, trail beyond, crossfaded).
- **Water Ripples:** the detail-ripple slope at a scale and speed.
- **White Water:** surf, swash, shore and contact foam as 0663 defines them, with inputs for the shore width and
  contact width.
- **Scene Depth Gap:** metres between the water and the opaque scene behind it (contact foam, soft edges). It reads
  the depth behind the water (`sceneDepthBehind`).
- **Water Settings:** the surface's own fields as outputs (`deepColor`, `shallowColor`, `foamColor`, `foamAmount`,
  `normalDetail`, `roughness`, `opacity`, `reflectivity`, `shoreFoam`, `contactFoam`). A graph can follow the
  inspector, or ignore it and use its own properties.

The usual library (math, noise, Fresnel, time, textures, quality branch, sub-graphs and custom functions) works in
the water target as in `lit`.

**The Ocean graph.** A shipped `builtin:water/ocean.shadergraph.json` built from those nodes and Water Settings,
reproducing today's water. A render test compares its compiled shader with today's hand-written one, sampled in
the KSL JavaScript build at many points and states (deep, shallow, wake, foam, contact). Users can duplicate it
into their project and edit the copy.

**`WaterSurface.material`** (`AssetRef`, kind `material`, default `""` = a built-in material on the Ocean graph). It
names a material asset whose graph has the water target; a graph with another target draws the Ocean and reports
the problem once. Material property overrides work as for meshes (0049). The waves, quality, wake, shore and spray
fields stay on `WaterSurface`: they are physics and simulation, not looks. Existing scenes need no migration: the
default draws through Ocean, which reads the surface's colour fields through Water Settings.

**Binding.** The water feature keeps binding the engine data (wave uniforms, the wake textures, the depth map, the
scene depth, the tier limits) under the names the water nodes read. The graph compiler emits the graph's code at the
water plugin's injection points, in WGSL and GLSL (0250). The hand-written water code goes away once Ocean matches
it, and the KSL functions stay as the nodes' bodies.

**Editor.** The shader graph editor offers the Water target. Its node search lists the water nodes only there, and
its preview draws a small animated sea with a baked slope and a hull-shaped prop, so shore and contact foam show.
Create > Shader Graph > Water starts from a copy of Ocean.

## Alternatives considered

- **Keep the hand-written shader, add more `WaterSurface` fields.** Cheap per field, but every style needs engine
  work, and there are already 20 fields.
- **Let water use any `lit` graph** with a vertex-offset wave node. More general, but nothing stops a graph from
  moving vertices away from what buoyancy samples. The water target fixes the vertex stage instead.
- **A Vertex Offset port with a warning.** It would allow small extra motion such as bobbing debris rings, but it
  breaks the 0072 invariant quietly. Left out. A graph can still fake motion in the normal and foam.
- **Water nodes in every target.** The wake and depth textures exist only on water surfaces. Elsewhere the nodes
  would read stand-ins and mislead.

## Consequences

**Positive**
- Any water look without engine changes: toon, lava, swamp, magic, or stylised foam.
- Buoyancy keeps matching by construction: no graph can change the wave shape.
- One shader path for water: the graph compiler instead of a separate hand-written plugin.
- Today's water is unchanged by default, and existing scenes need no migration.

**Negative / costs**
- The compiler must learn the water injection points and the per-frame engine bindings, which is the largest part
  of the work.
- Ocean must match today's water closely, so the hand-written path stays until the comparison test passes.
- A graph can make water expensive (heavy noise per pixel). The quality branch node is the answer, as for other
  graphs.
- New public API: the target, seven nodes, and a `WaterSurface` field.

## Deprecates

- The hand-written water shader code in `render/babylon/water.ts` (`waterCustomCode`, `waterCustomCodeGLSL`), once
  Ocean matches it. The KSL functions stay as node bodies.

## Open questions

- **Vertex detail beyond the waves**, such as bobbing debris rings. It could come as a displacement that buoyancy
  also samples, but that's a later record.
- **2D water** (a sprite-target water) is out of scope, as in 0663.
- **Could particles** (spray, splashes) read the same water nodes, to tint spray by water colour?

## References

- `src/engine/render/shaderGraph/` (`nodes.ts`: `ShaderGraphTarget`, `NodeDef.targets`; `compile.ts`)
- `src/engine/render/babylon/water.ts`; `src/engine/render/water/{gerstner,ripples,wakeShader,shoreShader}.ts`
- ADR 0047 (assets and compiler), 0048 (sub-graphs, custom functions), 0222/0225 (injection points, render tests)
