# CM3 wave 2, step 2: file survey after S0h and D8b′ part one (read-only, 2026-12-26)

> **The coordinator's corrections (2026-12-26).** This is a read-only agent's survey, kept as the step 2 briefs'
> source; the briefs and rulings R119 to R127 decide where it and they differ. Two findings were wrong:
> **the layout does carry an object-space normal flag** (`surface_flags::NORMAL_MAP_OBJECT_SPACE = 5`, revision 12,
> `render-abi/src/tables.rs`), so D3′ needs no revision for it; and **skinning is D14, terrain D17a** (the survey says
> so itself). `tests/e2e/render-core-d8b.spec.ts` does not exist. Line numbers are of the tree at `adb9a7c20`.

Tree: `.claude/worktrees/scripting-gaps-a49e1a`, branch `claude/zen-neumann-0c5df7` at `adb9a7c20`. Nothing was built or run.
Paths below are repository-relative. `kinds/` means `native/render/crates/render-core/src/passes/kinds/`. `frame/`
means `src/engine/render/core/frame/`.

Parts of this survey were delegated to three read-only sub-agents and were not re-read line by line: the Babylon
plugin catalogue (D5a), the shader graph's compiler (D6), and the crowds and hair/skin/eye Babylon code (D8c′, D18′).
Treat their `file:~line` references (marked "~") as approximate.

---

## 0. What S0h gives (the API every brief starts from)

- **Slots.** 22 slots have a point. Geometry holds 21, colour 20, each caster 11. 14 lighting slots are refused by
  name ("CM4 (D5b)"), and so are 11 "layer's task" slots (parallax, clearcoat, sheen, subsurface, thickness,
  refraction, iridescence, anisotropy, clearcoatNormal). Source: `docs/design/0827-render-core/layouts.md:2429-2487`.
  The contexts are `VertexCtx {pos_local,pos_world,prev_world,normal,uv,instance}` and
  `SurfaceCtx {albedo,alpha,normal_w,pos_w,uv,roughness,metallic,reflectivity,occlusion,emissive,view_dir,ndv}`
  (`layouts.md:2424-2427`). **Neither context has a UV2, a tangent, a vertex colour or a varying of the
  contribution's own** (`layouts.md:2502`: "`vertex.end` cannot write a varying").
- **A material's own block and textures.** Group 1, binding 9 is the values uniform (at most 1,024 B, offset a
  multiple of 256). Own texture slots 4 to 11 are at bindings 10, 12, … 24, with samplers at 11, 13, … 25
  (`render-shader/src/geometry.rs:78-96`; `layouts.md:2515-2524`). **No template declares them in WGSL.** A
  contribution's own module-scope code declares `@group(1) @binding(9) var<uniform> …` and the textures it reads
  (`geometry.rs:79`). They are filled through `MaterialResolver.write(source, surface, out, textures, host)`:
  `out.values` (handle, offset, bytes) via `coreBuffers(host)`, and `textures.take(slot, ref, usage)` for slots 4 to
  11 (`frame/materialResolvers.ts:7-35, 112-165`).
- **A draw's own textures.** `DrawRecord::with_textures([a,b])`, at most 2 (`kinds/mod.rs:105, 650`). They bind in
  place of own slots 10 and 11 (`geometry.rs:97-101`; `layouts.md:2653-2676`). A material whose draws bring textures
  of their own must keep to slots 4 to 9.
- **Variant bits.** 11 to 14 are reserved, not filled: `NORMAL_MAP_OBJECT_SPACE`, `UV2`, `TANGENT`, `ALPHA_HASHED`
  (`geometry.rs:181-200`; `ALL_BITS = (1<<11)-1`, `:198`). **Bit 15 is free** (`RESERVED_15`, `:145`). Scene pass
  bits 21 to 23 are reserved for the hair prepass's options (`layouts.md:2583-2588`). Caster bits: `HASHED` 11 (D3′),
  `BLENDED` 12 and `ATTRIBUTES` 13 (D5a), then `POINT` 14 and `OVER` 15 (`layouts.md:2590-2602`).
- **Registry.** Exports `material_shader_register`, `material_plugin_register`, `material_feature`,
  `material_refusals` (`render-wasm/src/exports/materials.rs:24-85`; `render-abi/src/exports.rs:108`). Limits: 256
  shaders, 64 plugins, 64 features. No unregister. A changed shader takes another id, 9 or above
  (`layouts.md:2639-2646`).
- **Host port** (`frame/shaderRegistry.ts`): `registerShader`, `registerPlugin(contribution, feature)`,
  `featureBit`, `keywordBit`, `contribute`, `refusals`. The converter `contributionCode` (`shaderRegistry.ts:115-131`)
  refuses `{before}` (`:121`), `uniforms` (`:128`), `textures` (`:129`) and `viewValues` (`:130`).
  `registerMaterialFeatures({name, claims, features?, keywords?, version?})` (`materialResolvers.ts:169-224`)
  **only turns bits on; a layer changes no other column** (`materialResolvers.ts:51-52`).
- **Kind stubs** (all in `BuiltIn`, `kinds/mod.rs:1342-1359`): `crowd_animated.rs` (13) and `crowd_cards.rs` (14),
  no pass. `crowds.rs` (8, before Gbuffer) and `crowd_shadow_cull.rs` (3, before Shadows). `hair_prepass.rs` (11,
  **a pass before Colour already exists as a stub**). `skin.rs` (D14). `terrain*.rs` (D17a). `clusters_late.rs` and
  `cluster_shadow_cull.rs` (stubs with D8b′'s notes).

---

## 1. Per task

### D3′ — vertex colours, the reserved variants, the HLOD object-space atlas

**Vertex colours already draw on the core path:**
- `meshBytes.ts:21-22, 104, 135` sends a `COLOR` stream.
- `materialRows.ts:1186` writes `SURFACE_FLAGS.VERTEX_COLOR` from `s.vertexColors`.
- `kinds/mesh.rs:58, 69-72, 119-122` sets `GeometryVariant::VERTEX_COLOR` and binds the stream.
- `mesh.rs:213-214`: the casters set `CASTER_COLOUR`.
- `geometry.wgsl:205-206, 229-230, 361`: the template reads it.
- **The stale comment is `worldScan.ts:211-214`** ("`meshBytes.ts` sends the core no colour stream").
- The row text itself is also stale: `cannotDraw.ts:88` says "(the core is sent none)".

**Removing the `vertexColours` row needs:**
- In `worldScan.ts` (D3′):
  - drop `"vertexColours"` from `KEYS` (`:61`);
  - drop its doc bullet (`:211-214`);
  - drop the early-out term `said.hasSaid("vertexColours")` (`:231`);
  - drop the scan block (`:264-270`).
- In `cannotDraw.ts:88` (coordinator, R96): drop the row.
- In the tests: `worldScan.test.ts` and `cannotDraw.test.ts` if they name it (not checked).
- No GPU proof of vertex colour exists yet: no fixture has a mesh with colours (§3).

**Edits:**

| File | What |
|---|---|
| `native/render/crates/render-shader/src/geometry.rs` | Add bits 11 to 14 to `ALL_BITS` (`:198`), with their canonicalisation in `new` (`:208`): UV2 and TANGENT need the stream, `NORMAL_MAP_OBJECT_SPACE` needs `NORMAL_MAP`. Add `location::TANGENT = 4` and `UV2 = 5` beside `:110-120`. Update `material_bindings` if object space changes the bindings (it should not: same binding 3). |
| `native/render/shaders/geometry.wgsl` | The `#ifdef`s: `VertexIn` @location 4 and 5 (`:197-210`). New `VertexOut` varyings for uv2 and tangent (**see the blocker below**). The perturbation under `NORMAL_MAP` with `TANGENT` (mesh frame) and `NORMAL_MAP_OBJECT_SPACE` (`:631-640`, no TBN: the object-to-world normal matrix). `ALPHA_HASHED` in the cutout test (`:694-711`). |
| `native/render/shaders/caster.wgsl`, `local_caster.wgsl` | `HASHED` caster variant (bit 11): the same hash as the scene's. |
| `native/render/shaders/colour.wgsl` | Nothing, if colour takes geometry's vertex stage and `evaluate_surface` as a library (`LIBRARY_DEFINE`, `geometry.rs:35`). To check: does colour declare its own `VertexOut`? It includes geometry; not verified. |
| `kinds/mesh.rs` | `view_range` (`:51-140`): set `UV2` and `TANGENT` from `c.mesh_streams[mesh_row]` (the streams are already bound, `:69`), `ALPHA_HASHED` from `surface_flags::HASHED_ALPHA` (`render-abi/src/tables.rs:350`), and `NORMAL_MAP_OBJECT_SPACE` from a material flag (**none exists**, see below). `caster_range` (`:190-313`): set the caster's `HASHED`. |
| `passes/shadows/caster.rs` | Only if the `HASHED` bit's define has to be added there (S0h reserved the bit: `layouts.md:2595`). Not opened. |
| `frame/hlodRows.ts` | Remove `withoutNormalAtlas` (`:50-55, 190-191`) and instead flag the row object-space. |
| `frame/materialRows.ts` or `hlodRows.ts` | Write the object-space flag. The HLOD proxy's material is written through the shared rows; who writes its `surface_flags` was not determined. |
| `frame/worldScan.ts` | As above. |
| `frame/meshBytes.ts` | Nothing (COLOR, UV2 and TANGENT are already sent: `:21, 97-135`). |

**New files:** a fixture, `tools/render-core-frame/fixtures/vertexcolour3d` (name free) with `.mjs` and `.test.mjs`,
plus its line in `fixtures/index.mjs`.

**What D3′ lacks:**
1. **No varying location for UV2 or the tangent.** `VertexOut` uses @location 0 to 8 (8 is FADE). The kind contract
   reserves "from 9 on" for `KIND_VARYINGS` (`geometry.wgsl:71-72`). No kind uses a varying today: a grep for
   `location(9..15)` in `native/render/shaders` found none. So the smallest change is to rewrite the contract
   comment (`geometry.wgsl:71-72`) and `render-shader/src/kind.rs`'s doc to "uv2 at 9, tangent at 10, a kind's from
   11". That is D3′'s own file, as single writer, but the frozen kind-hook doc moves, so the coordinator should rule
   it first. The default inter-stage limit is 16 locations, which leaves 5 for kinds.
2. **No object-space normal flag in the layout.** `surface_flags` has VERTEX_COLOR=1, NORMAL_MAP_GREEN_DOWN,
   HASHED_ALPHA=4 (`tables.rs:342-350`); there is no object-space flag. The HLOD proxy's material needs one:
   `hlodRows.ts:26-28` says "until the layout carries an object-space normal flag". That is a layout column change
   (revision 13), or a ruling that the proxy's rows carry it another way, for example the HLOD drawable's batch
   flag. **Flag this to the coordinator first.**
3. **Hashed alpha on the Babylon side is a per-view choice, not a material's.** `babylon/cutout.ts:57-63`: "hashed"
   only under TAA, "coverage" under MSAA, else "plain". Only hair's shading model says "always hashed"
   (`tables.rs:1333`), and even hair is hashed only with TAA (`scene/material.ts:240`). The core frame has no TAA
   until D10′ (`cannotDraw.ts:99`). So in CM3 no Babylon control draws hashed. D3′ can only judge `ALPHA_HASHED`
   against a unit oracle or the scene (R107). The salt can be the view's dither index (`geometry.wgsl:120-125`,
   R109), which is 0 without a temporal resolve.
4. Vertex colours on the casters: only the layout colour is set (`mesh.rs:213`); the stream colour is not. That only
   matters if a caster ever reads colour, which none does.

### D6 — shader graph

**The compiler already emits WGSL and a `SlotContribution`.**
- `src/engine/scene/shaderGraph.ts:40-48` declares 12 targets: lit, unlit, physical, hair, skin, eye,
  **subsurface**, decal, sprite-lit, sprite-unlit, sprite-custom-lit, fog. **The brief's list lacks subsurface.**
- `src/engine/render/shaderGraph/compile.ts:294` (`compileShaderGraph` → `CompiledShaderGraph`, `:29`) produces
  WGSL text. Fog is KSL (`compile.ts:228-247`).
- `babylon/graphMaterial.ts:219` (`graphSlotTexts`) puts the text at engine slot names.
- `babylon/graphMaterial.ts:697-717` (`graphContribution`) builds the `SlotContribution`.
- The "builtin tables" R115 means are, as far as can be told:
  - `shaderGraph/wgsl.ts:30-55` (`BUILTINS_WGSL`, `SHARED_UNIFORM_EXPR`: `fragmentInputs.vPositionW`, `scene.view`,
    `finalWorld` …);
  - `VARYINGS_WGSL`, `GRAPH_SAMPLE_WGSL` (`compile.ts:195`);
  - `wgslHelpers.ts`;
  - the Babylon names in `graphMaterial.ts:185-283`.
  - Design reference: `api-and-models.md:1440, 1459` (§6.7, "87 Babylon-tied lines").

**Edits:**
- **New:** `src/engine/render/core/frame/graphShaders.ts` (or under `render/shaderGraph/core/`). It is the
  resolver: `registerMaterialResolver({claims: s => s.kind === "graph", write})`. It compiles the graph against
  core builtin tables, registers it with `registerShader` under an id from the graph's `compiled.key`
  (`compile.ts:459`), packs the property uniforms into a values buffer (`coreBuffers(host)`), and takes texture
  slots 4 to 9.
- **New:** a builtin table for the core, e.g. `shaderGraph/coreBuiltins.ts`, beside `wgsl.ts`.
- **Edit:** a refactor of `graphSlotTexts` out of `babylon/graphMaterial.ts` if the slot placement is to be shared.
  That is the Babylon backend; briefs usually forbid it, so give D6 a copy, or rule the move.
- **Edit:** `cannotDraw.ts` (coordinator) to drop the `graphMaterials` row at merge (`cannotDraw.ts:64`).
- **Edit:** `materialRows.ts` — none. The resolver port exists. The graph is drawn "as the default surface" until
  claimed (`materialRows.ts:80-83`).
- **Golden tests:** a new `src/engine/tests/coreShaderGraph*.test.ts`. There are no text goldens today, only the
  text tests `shaderGraphWgsl.test.ts` and `*Graph.test.ts`.

**What S0h already gives D6:** a registered **shader** (not a plugin) gets the values block and own textures through
the row, and `registerShader`'s `ShaderCode` has no `uniforms` or `textures` field to refuse. So a graph's
parameters reach `Material.values` through the resolver's `out.values` (a buffer of at most 1,024 B, which a graph's
few vec4s fit easily). A struct the graph's code declares at `@group(1) @binding(9)` replaces `uniforms.uP<n>_…`.
Textures go to slots 4 to 9 via `textures.take` (keep off 10 and 11 when draws bring their own). Each texture
already has its own sampler, `<name>Sampler`, which matches one sampler per slot.

**What it lacks:**
1. **`{before}` on `worldPosition`.** `graphMaterial.ts:225-241` uses `{before, after}` for vertex displacement.
   `ShaderCode.wgsl` is a string. The fix is in D6's own code: flatten to `vertex.position` (local displacement) or
   `worldPosition` after-text. It needs no seam change.
2. **Graph varyings.** The graph passes `vMycoUv`, `vMycoObjPos`, `vMycoObjNormal` from vertex to fragment
   (`shaderGraph/wgsl.ts:26`). **The slot contexts carry no varyings and a contribution cannot declare one**
   (`layouts.md:2502`). The fragment has `pos_w`, `normal_w` and `uv`, but no object-space position or normal. The
   smallest change is a reserved varying of a shader's own, e.g. `vec4f` ×2 at @location 11 and 12 written by
   `vertex.end` and read by `fragment.begin`, named in the contexts (`render-shader/src/context.rs`,
   `placed.rs`) and the templates. **That is D3′'s files, the template varyings.** Alternatively, recompute
   object space in the fragment from `instance.world`'s inverse; the fragment's context does not hold `instance`.
   **This is a real seam gap. Rule it with D3′'s varying allocation (D3′ blocker 1).**
3. **View values.** The graph reads `uMycoTime`, `uMycoResolution`, `uMycoMainLightDir` and `uMycoMainLightColor`
   (`compile.ts:27`; `graphMaterial.ts:112, 707-711`). Neither the core's `View` struct (`geometry.wgsl:106-126`)
   nor `VIEW_RECORD_BYTES` 240 (`geometry.rs:375`) has time or resolution, and the sun's direction is the colour
   pass's alone. A registered shader cannot declare view values. The smallest change is to add `time` and the
   target size to the view record's spare bytes after byte 224, written by the core from `FrameSettings`. That is
   layout or the view-record writer (`geometry.rs` `ViewValues::write`, `:426`), which is D3′'s file plus a core
   writer (`scene.rs`, coordinator's). A graph without these nodes compiles without it.
4. **Recompiles leak ids.** There is no unregister, so each edit of a graph registers a new shader, up to the cap of
   256 (`layouts.md:2639`). An editor session that recompiles a graph often will hit the cap. Worth a ruling: raise
   it, or allow unregister when no row names the id.
5. **Captures.** Only `lit` captures in CM3 (R115). unlit (F5), physical (D4, layer slots refused), hair, skin, eye
   and subsurface (D18′ and lighting), decal (D15a), the sprites (D16) and fog (KSL, D12b) compile only. hair, skin,
   eye and subsurface graphs write `fragment.beforeLights` plus lighting slots: their lighting halves are refused
   until CM4.
6. Physical targets use `subSurfaceIntensity` and `thicknessParam` (`graphMaterial.ts:265-283`), which are "the
   layer's task" and refused. Their compile golden must expect the refusal or omit those entries.

### D5a — plugin shaders, R100's casters, lightmap inputs

**Plugin catalogue** (`src/engine/render/babylon/`; every one is a `MycoMaterialPlugin` subclass with
`slotContribution()`, `mycoMaterialPlugin.ts:35`):

| Plugin | file:line | Slots | Uniforms / textures | Lighting slot | CM3 verdict |
|---|---|---|---|---|---|
| Lightmap | `lightmapPlugin.ts:216` | vertex.definitions, vertex.end, fragment.definitions, **irradiance** | 2 tex (`mycoLightmap`, `mycoLightmapDir`); terrain uniform; varying `vMycoLightmapUV`; per-instance attr `mycoLightmapST`; uv2 | yes (irradiance) | Bind and carry only; decode is CM4 |
| Probe volumes | `probeVolumePlugin.ts:261` | fragment.definitions, irradiance | 3D tex | yes | CM4 |
| GI | `giMaterial.ts:184` | irradiance, probeReflection, clearcoatRadiance | tex | yes | CM4 |
| Probe blend | `probeBlend.ts:106` | probeReflection | uni + cube | yes | CM4 |
| SSAO | `ambientOcclusionMaterial.ts:117` | finalDiffuse | uni + tex | yes | CM4 (D11c) |
| Cloud shadow | `cloudShadowMaterial.ts:141` | fragment.beforeLights | uni + tex | shadow term | Refused (uni/tex) |
| Contact shadow | `contactShadowMaterial.ts:128` | fragment.beforeLights | tex | shadow term | Refused (tex), D11c |
| Cookie lights | `cookieLights.ts:207` | fragment.beforeLights | tex | light | CM4 (D9″) |
| Many lights | `manyLightsMaterial.ts:382` | lightSkip, lightTotals | uni + tex | yes | CM4 |
| Area shapes | `areaLightShapes.ts:159` | areaSpecularFresnel, areaLighting (raw) | — | yes | CM4 |
| Cutout | `cutout.ts:176` | begin, beforeOutput, alphaTestCutoff | uni `mycoCutoutParams` | no | Refused (uni); the core has CUTOUT natively |
| Depth prepass alpha | `depthPrepassAlpha.ts:37` | fragment.alpha | none | no | Portable, but blended surfaces are CM5 (R100's blended caster) |
| Decals | `decals.ts:357` | many | uni + 2 tex + 5 instance attrs | no | D15a, not D5a |
| Decal surface | `decalSurface.ts:106` | begin, alpha, metallicRoughness, surfaceNormal | 1 tex | no | Refused (tex) |
| Geometry flags | `geometryFlags.ts:82` | geometryNormalAlpha, linearVelocityBlue | uni vec2 | no | Refused (uni); the core writes them from instance tags already |
| Height fog | `heightFog.ts:388` | beforeFog / beforeOutput | tex | no | D12b |
| LOD fade | `lodFade.ts:133` | vertex/fragment | attr | no | Native (FADE, R109) |
| Planar receiver | `planarReceiver.ts:197` | fragment.definitions | tex | no | D13 |
| Parallax | `parallax.ts:156` | parallaxMaxSamples, parallaxIterations | none | no | Refused ("layer's task") |
| Refraction | `refraction.ts:113` | beforeOutput | uni + tex | no | CM5 (transmissive) |
| Ribbon | `ribbonPlugin.ts:81` | vertex.definitions, vertex.world | attrs | no | D15b |
| Soft particles | `softParticles.ts:33` | beforeOutput | uni + tex | no | D15b |
| Overdraw view | `overdrawView.ts:73` | beforeOutput | uni | no | Debug |
| Quad mask / sprite UV | `layeredQuads.ts:150, 229` | vertex/alpha | uni + tex / attr | no | D16 |
| Kernel particles | `kernelMaterial.ts:73` | vertex | uni + tex | no | D15b |
| Wind (grass) | `terrain/detailMaterial.ts:196` | vertex.position, previousPosition, fragment.alpha | 9 vec4 uni; attr | no | D17a (terrain details); moves the shadow (R100) |
| Terrain / water / impostor / hair / skin / eye / graph | — | — | — | — | Material kinds of their own (D17a, D17b, D14, D18′, D6), not D5a's |

Not through slots: `mipBias.ts:107`, `babylonShaderFixes.ts:118`, `lights2DMaterial.ts:219`,
`clusterVertexPull.ts:133`, `crowdVertexPull.ts:108`, `shadowBudget.ts:72`. No "dissolve" plugin exists; "wind" is
the grass detail's.

**Conclusion: every plugin a CM3 core could draw declares uniforms or textures, or targets a refused slot.** The
only plugin text with neither is `depthPrepassAlpha.ts`, and its surfaces are blended (CM5). **As S0h stands, D5a has
no plugin it can prove except a stand-in.** The `shaderSlots` row (`cannotDraw.ts:68`) can only go with that proof.

**What D5a lacks:**
1. **A plugin's own block and textures.** `contributionCode` refuses them (`shaderRegistry.ts:128-130`). A features
   layer cannot write `values` or textures (`materialResolvers.ts:51-52`). The smallest change, D5a's own given S0h's
   files are now free:
   - (a) The registry assigns each plugin a fixed byte range of the material's own block, after the shader's. For
     example, a plugin declares its uniforms, the record's reserved words 10 and 11 carry its offset and size, and
     the composer emits `struct plugin_<owner>` at that offset.
   - (b) `MaterialFeatures` grows an optional `write(source, out: {values, textures})` that fills its range and takes
     slots.
   - Files: `kinds/registry.rs`, `render-shader/src/frame.rs`, `shaderRegistry.ts` (`contributionCode`),
     `materialResolvers.ts`, and `materialRows.ts` (call the layer's write, and allocate the block when the resolver
     wrote none).
   - Bindings cost nothing: the block and slots exist. The colour fragment keeps 2 textures and 1 sampler for the
     template.
   - The catch: the block is per row and there is one buffer, so a resolver's values and a layer's values must
     share one allocation. `materialRows.ts` would have to own the block when layers write.
2. **`inst_st` does not reach the shader.** The core's instance table has `inst_st` (`tables.rs:2276`; batch copies
   it, `batch/mod.rs:106, 1481`). The shader's instance record is 144 B: world, prev_world, tags, with words 34 and 35
   zero (`geometry.rs:525-545`; `scene.rs:617`).
   - Smallest change: pack `inst_st` as `pack2x16unorm(st.xy)`, `pack2x16unorm(st.zw)` into words 34 and 35
     (precision 1/65535, enough for atlas rectangles in [0,1]).
   - Files: `write_instance`'s signature (`geometry.rs`, D3′'s), its call (`passes/scene.rs:617`, coordinator's),
     the caster packer (`casters/cascades.rs:24` copies `inst_st`; the shader record writer was not checked), and
     `Instance.tags` doc in `geometry.wgsl:147-160`.
   - Alternative: stride 160 (a vec4), which moves every record and the pinned draw log.
   - **D3′ (template owner) and the coordinator must grant this line.**
3. **UV2 in the contexts.** The lightmap's vertex code reads uv2. The `VertexCtx` has no `uv2` field
   (`layouts.md:2424`). D3′'s `UV2` variant gives the stream and a varying (blocker 1 of D3′). Then `VertexCtx`
   and `SurfaceCtx` need `uv2` (`render-shader/src/context.rs`, `placed.rs`): a field add that no existing
   contribution reads. **D3′ must add it, or grant it to D5a by name.**
4. **The host has no lightmap writer.** Nothing on the core path writes `Batch.lightmap`, the lightmap table (31),
   or `Drawable` params. A grep of `frame/*.ts` for lightmap finds only `worldScan.ts` and `cannotDraw.ts`;
   `MeshWriter.setParams` exists (`MeshWriter.ts:320-329`) but no core-path caller was found.
   - **New:** `frame/lightmapRows.ts` (table 31 rows: an atlas texture and directional texture handle each).
   - **Edits:** `worldRows.ts`, to set `batch_flags::LIGHTMAP`, `Batch.lightmap` and `setParams(lightmapST)` per
     renderer from `worldLightmaps` (`render/lightmaps/worldLightmaps.ts`), and `kinds/mesh.rs view_range`, to add
     `.with_textures([atlas, dir])` for a `LIGHTMAP` batch.
   - The **atlas plus the directional atlas take both draw textures**, so a lightmapped material keeps to own
     slots 4 to 9.
5. **R100's casters:**
   - `kinds/mesh.rs caster_range` is granted. Today it skips `SHADOW_MOVES` and non-opaque surfaces (`:258-264`); the
     `BLENDED` and `ATTRIBUTES` bits are reserved.
   - With `ATTRIBUTES` the caster vertex stage needs every stream: the templates' caster `VertexIn` (D3′'s files).
   - A caster whose material moves the shadow needs the material's code in the caster: S0h composes the shader into
     all four templates, so this works for a registered shader. A plugin's code is in every caster where its feature
     is on.

**New files:** `frame/lightmapRows.ts`, the plugin ports (e.g. `src/engine/render/core/plugins/*.ts`), and a
fixture (§3).

### D8c′ — crowds

- **Tiers** (`src/engine/render/crowds/rules.ts:28`; `tables.rs:1469-1484`): `crowd_lod` 0, 1 and 2 are skinned
  (LOD0, LOD1, far skeleton), 3 is vertex-animated (VAT), 4 is impostor cards.
- **Babylon** (`babylon/crowdDraws.ts`):
  - The skinned bin skins in the vertex stage from the crowd's own palettes (`crowds/palette.ts`), with one indirect
    draw per carrier.
  - The VAT bin reads baked RGBA32F positions and normals **from a storage buffer, not a texture**
    (`crowdDraws.ts:496-502`; `models/crowd/vat.ts:49`).
  - The impostor bin is a quad with an RGBA8 colour atlas (`crowds/impostor.ts:106`), alpha-tested at 0.5
    (`crowdDraws.ts:629-640`). A baked normal atlas exists but is not bound (could not confirm).
  - Only the skinned bin casts (`crowdDraws.ts:540`). That is R107 item 3's not-the-reference entry: the core casts
    for VAT and cards.
- **The skinned tier does not depend on general skinning.** It has its own palettes from baked clips and bones
  (`crowds/palette.ts:46-51`, `fill.ts:158-177`), not `SkinInstance` or the skin kernel. It reuses only
  `packSkinVertices` and `skinnedSourceOf` for joint and weight data (`crowdDraws.ts:81-82`). (The brief calls
  skinning "D17a"; in the code skinning is **D14** (`cannotDraw.ts:42`, `kinds/skin.rs`) and D17a is terrain
  (`kinds/mod.rs:1355`).) A crowd draw also needs the mesh's joints and weights. Per R108, JOINTS are storage reads
  (D14's convention), so D8c′ reads them as its kind data (group 2 bindings 8 to 11), not D14's code.
- **Layout:**
  - `CrowdArchetype` (26): `flags`, `meshes[5]`, `material`, `impostor_material`, `lod1`, `max_distance`, `size[2]`,
    `clips` (`tables.rs:2688-2708`).
  - `CrowdAgent` (27): position, heading, clips, phases, look, archetype, flags (`tables.rs:2715`).
  - **`clips` is "reserved for D8c′": no record layout for baked clips or bones, no VAT and no impostor atlas
    column.** So D8c′ needs a route for the bakes, as D8b″ does for cluster records (R118 A):
    - **New export** (e.g. `render-wasm/src/exports/crowds.rs`, `crowd_bake(ptr,len)`), a line in
      `render-wasm/src/lib.rs:75-90, 122`, in `render-abi/src/exports.rs`, in `layouts.md` §6, and in
      `native/render/tests/smoke.test.mjs`, plus a `CoreMemory.ts` method.
    - Or put the bakes in host buffers given to the core (`coreBuffers(host).alloc` → a handle in `clips`; the core
      looks the handle up as it does the material block's, `layouts.md:2540-2542`). This route needs no new export:
      the VAT and clips go in host storage buffers, the impostor atlas is a core texture handle through
      `with_textures`.
    - **Recommend the host-buffer route** and rule that the `clips` column holds a host buffer handle. Where the
      impostor atlas's handle lives (no column) is open: put it in `impostor_material`'s row as own slot 10, or
      rule a column (revision 13).
- **Host:**
  - No `frame/crowd*.ts` exists. `CoreHost.ts:167-170, 246-251, 340` already has `crowdAgents` and
    `crowdAgentCount`.
  - **New:** `frame/crowdRows.ts` (archetypes, the agent list each frame from `crowds/frames.ts`, the bakes'
    buffers).
  - **Edit:** `worldRows.ts`, to construct and call it beside `HlodRows` and `StaticBlockRows`
    (`worldRows.ts:173-176, 240`: about 3 lines).
  - **Edit:** `worldScan.ts:60, 204`, to drop `"crowds"`.
  - **Edit:** `cannotDraw.ts:87` (coordinator).
- **Native:** fill `crowds.rs`, `crowd_shadow_cull.rs`, `crowd_animated.rs`, `crowd_cards.rs` (only these in
  `passes/`); chunks under `native/render/shaders/kinds/crowd*.wgsl` (new); a twin under `render-plan` or
  `render-core` (new modules); and `src/engine/tests` or `render-core/tests/` for proofs.
- **Fixture:** `tools/render-core-frame/fixtures/crowds3d/` exists: 33 agents, 11 on tier 1 and 22 on tier 4, **no
  agent on tiers 2 or 3**. VAT and far-skinned are not exercised. The station `tools/render-core-frame/kinds/
  crowds3d.mjs` exists (28 lines; `fixtures/index.mjs:13, 42`). D8c′ needs **VAT agents** added: edit
  `fixtures/crowds3d.mjs` and the README. The fixture's own generator is D8c′'s file.
- **Buildable in CM3:**
  - All three tiers. Skinned is the crowd's own palette, so it is buildable.
  - Lit draws are colour with `Equal` (R104); lighting is the sun and ambient as today.
  - Shadows for all tiers.
  - Not in CM3: the worker (W12b).

### D18′ — hair, skin, eye geometry outputs

**Babylon hair prepass** (`babylon/hairPrepass.ts:1-26, 87-114`; `hairMaterial.ts:410-434`):
- It runs before the camera pass and draws only the hair submeshes (alpha-tested), with colour writes off, depth
  only, through the alpha test (hashed under TAA).
- The hair colour draw then turns depth write off and tests **less-or-equal**, not equal, because the two programs
  differ (`hairPrepass.ts:11-14`).
- Purpose: shade dense cards once a pixel (overdraw and shading cost), not sorting. Hair is always a cutout.

**In the core frame this role is already filled:**
- The geometry pass writes depth for every opaque or cutout draw, hair included.
- The colour pass tests `Equal` without writing, from the same vertex stage, and re-evaluates the surface
  (`passes/colour.rs:1-40`; `colour.wgsl:690-692`).
- So every pixel is shaded once in colour. The hair prepass adds nothing for depth or overdraw.

**What is left for it:**
- (a) Nothing: `hair_prepass.rs` stays a stub declaring 0 passes, and the scene bits 21 to 23 reserved for it stay
  unused. A ruling, as R116 asks.
- (b) **Equal-safety of a hashed test.** The colour pass re-runs `evaluate_surface` and its cutout discard. With a
  hashed threshold the hash must be bit-identical in both passes: the same world position, derivatives and salt. The
  salt is the view's dither index (constant in a frame), so it is equal by construction. This is D3′'s template
  work, not a pass.
- **Recommend (a)**, and record "the core's G-buffer is the hair prepass" as a not-the-reference note: Babylon
  `LEQUAL` against the core `Equal`.

**Material code** (`hairMaterial.ts:231-489`; `skinMaterial.ts:619-630, 1023`; `eyeMaterial.ts:196-202, 339-340`):

| | Geometry-output half (CM3: D18′) | Slot | Lighting half (CM4, refused) |
|---|---|---|---|
| Hair | the alpha test or hash (`mycoHairCut`), the strand tangent from the flow map (1 texture) or the mesh tangent | `alphaTestCutoff`, `fragment.begin`, `fragment.beforeLights` (tangent and lobe parameters into a value the colour pass reads) | `directDiffuse`, `directSpecular`, `finalDiffuse` (Marschner R/TT/TRT, Kajiya wrap) |
| Skin | specular map, F0 factor, curvature (map or `fwidth`), the profile id | `reflectanceFactors`, `fragment.begin`, `fragment.end` | `directDiffuse`, `translucencyFront`, `translucencyIrradiance`, `directSpecular`, `finalDiffuse` (pre-integrated LUT, dual lobe, thick transmission) |
| Eye | the iris UV refraction, iris mask, limbal ring, albedo from the iris and sclera maps (2 textures) | `fragment.begin`, `fragment.beforeLights`, `fragment.end` | `directDiffuse` (caustic, layer 1), the cornea's clear coat (`clearcoat*` slots: layer's task / CM4) |

**What S0h gives:**
- `MODEL_HAIR`, `MODEL_SKIN`, `MODEL_EYE` defines from the key's model word (`render-shader/src/frame.rs:123-125`).
- `Material.shading_model` and `shading_params[8]` (`tables.rs:1949, 1329-1350`), read in
  `composer/lit.wgsl:92-93`.
- A resolver writes them: `materialRows.ts:60-61` says "its values zero (D18′'s resolver fills them)".
- Own textures 4 to 9 for flow, iris and sclera maps; the values block for lobe and shape uniforms.

**What D18′ lacks:**
1. **No G-buffer target for the shading model, its parameters, a strand tangent or a subsurface profile.** The
   targets are view_depth, normal, velocity, reflectivity and albedo (`geometry.wgsl:812-818`). The colour pass
   re-evaluates the surface from the row, so CM3's colour pass does not need them. **The "geometry outputs" of hair,
   skin and eye reduce to the five existing targets** (normal from the tangent frame, albedo, reflectivity and
   roughness) plus correct cutout depth. A profile target for skin's screen-space subsurface is CM4 or a later
   lighting task (`api-and-models.md:1532`, D18″).
2. **Hair's tangent** needs D3′'s `TANGENT` variant and a tangent varying (D3′ blocker 1), plus a `tangent` field in
   `SurfaceCtx` (`render-shader/src/context.rs`), or the flow map read in the fragment from `uv` with a derivative
   TBN, as Babylon's anisotropy does.
3. **`mycoHairTick`** (a per-frame salt, a view value) must be the view's dither index, which hair code reads from
   `view.dither`. That is declared only under `FADE` (`geometry.wgsl:120-125`); D3′ declares it under `ALPHA_HASHED`
   as well.
4. Skin's `subsurfaceFragmentOutput` in `fragment.end` writes a target the core does not have: CM4.

**New files:**
- `frame/hairSkinEye.ts`: the resolver for `shadingModelOf` hair, skin and eye (`materialRows.ts:385-390`) that
  registers each model's geometry half with `registerShader` and fills `shading_params` and values.
- WGSL text modules (TS strings), proofs, and a fixture (§3).

**Edits:** `cannotDraw.ts:66` (coordinator) at merge. The row covers "subsurface" too, which is CM4 for its
lighting: split the row or keep it until CM4.

### D8b″ — clusters, second part

What exists (R118, `docs/plans/2026-12-core-frame-cm3.md:198-216`):
- `kinds/clusters_early.rs` (627 lines, inert) and `kinds/pyramid.rs`.
- Kernels in `native/render/shaders/kinds/clusters_{bin,caster,cut,pull,records,scene,tests,walk}.wgsl` and
  `pyramid.wgsl`.
- `frame/clusterRows.ts` (218 lines, read by nothing; `NO_CLUSTER_BYTES` refuses, `clusterRows.ts:40-45`).
- Station `tools/render-core-frame/kinds/clusters3d.mjs` **exists**, as does the fixture
  `tools/render-core-frame/fixtures/clusters3d/` (with its `.mjs` and `.test.mjs`). The browser case
  `tests/e2e/render-core-d8b.spec.ts` was not checked.

**(A) Bytes route.**
- **New** `native/render/crates/render-wasm/src/exports/clusters.rs` (`cluster_records(model, ptr, len)`,
  `cluster_page(page, ptr, len)`).
- **One line each** in `render-wasm/src/lib.rs`: `mod exports {…}` (`:75-90`) and the re-export list (`:122`).
- In `render-abi/src/exports.rs` (beside `:108`), in `layouts.md` §6 (`:1765-1852`), and in
  `native/render/tests/smoke.test.mjs` (beside `:81`).
- **`CoreMemory.ts`:** a `ClusterCalls` interface beside `MaterialCalls` (`:133-141`).
- A `ClusterBytes` implementation in `clusterRows.ts` that replaces `NO_CLUSTER_BYTES`.
- Whether the model row's reserved `data` column is enough or a revision is needed is D8b″'s first report line
  (R95). Alternatively, reuse the host-buffer route (`coreBuffers` + `Registry::give`, at most 64 buffers,
  `layouts.md:2540-2542`). That is likely too few for pages, so a real export is right.

**(B) Per-draw word.**
- The workaround: `DRAW_VERTICES = 384` (`shaders/kinds/clusters_pull.wgsl:12`), with
  `first_vertex = bin × 384` over a zero vertex buffer.
- A real fix is `first_instance` as the per-draw word: it needs `indirect-first-instance`, which Babylon's crowd
  path already requires (`crowdVertexPull.ts:23`), with the shader reading `instance_index`. It lives in
  `kinds/mod.rs` (`Call::Indirect`, `:410`) and in the device's indirect draw.
- **No shared file needs changing if the workaround is kept.** Ruling R118(B) "kept" costs nothing; "replaced"
  touches `kinds/mod.rs` (coordinator or D8b″ by grant) and `render-device`.

**(C) Late geometry pass.**
- `passes/gbuffer.rs`: `declare` (`:368-401`) clears once, and `passes_wanted` (`:403`). A second pass after the
  pyramid with `ColorLoad::Load` and depth load, drawing only records a kind marks late (a flag on `DrawRecord`, or
  a second `ViewPlan` hook).
- That is **`gbuffer.rs` (granted by name), plus `kinds/mod.rs`** (a late hook or flag) **plus `passes/mod.rs`**
  (the dispatcher's order; coordinator's).
- Does D3′ need `gbuffer.rs`? From this survey it does not (variants are template and `mesh.rs` work; stream slots
  already bound, `gbuffer.rs:717`). So gbuffer.rs can be D8b″'s alone this step.

**Rest of D8b″:**
- `cluster_shadow_cull.rs` and `clusters_late.rs` (own files).
- `clusters_early.rs`: move its uploads to the shadow cull (`cluster_shadow_cull.rs:7-14`).
- Streaming read-back (own modules).
- Wiring: `worldRows.ts` (construct `ClusterRows`, and flag drawables `CLUSTERED` when `drawn`) and `viewRows.ts`
  (`VIEW_OCCLUSION` once the late pass exists).
- `casters/**` lines, if any (D8b′ was told to report them).
- `cannotDraw.ts:94` (coordinator) at merge.

---

## 2. Hotspots: files two or more tasks must edit

| File | Tasks | Smallest edit each | Assign |
|---|---|---|---|
| `native/render/shaders/geometry.wgsl` | D3′, D5a, D6, D18′ | **D3′**: VertexIn 4/5, varyings (uv2, tangent, and the shader-own varyings D6 needs), the four `#ifdef`s, `view.dither` under ALPHA_HASHED, `Instance.tags` doc for packed `inst_st`. D5a, D6, D18′: no edits if D3′ delivers those | **D3′ sole writer.** Rule the varying map first (uv2 @9, tangent @10, shader-own vec4 ×2 @11-12, kinds from 13) |
| `caster.wgsl`, `local_caster.wgsl` | D3′, D5a | D3′: HASHED; caster VertexIn streams for `ATTRIBUTES` (D5a's bit) | D3′; D5a's `ATTRIBUTES` stream inputs written by D3′, or the region granted |
| `render-shader/src/geometry.rs` | D3′, D5a, D6 | D3′: `ALL_BITS`, `new`, locations. D5a: `write_instance` packs `inst_st` (one fn). D6: `ViewValues::write` time and size (only if ruled) | D3′; grant `write_instance` (`:529-545`) to D5a by name |
| `render-shader/src/context.rs`, `placed.rs`, `slots.rs`, `frame.rs` | D3′ (uv2, tangent, varyings in contexts), D5a (plugin block offset in the composer), D6 (varyings) | context fields: one struct each | D3′ for context fields; D5a for `frame.rs`'s plugin block (if (a) is chosen) |
| `kinds/mesh.rs` | D3′, D5a | D3′: `view_range` variant bits (`:51-122`), caster HASHED (`:253-279`). D5a: `caster_range` BLENDED and ATTRIBUTES (`:255-264`, granted), `view_range` `.with_textures` for LIGHTMAP (`:173-184`) | D3′ owner; D5a gets `caster_range` whole plus the one `.with_textures` line in `view_range` |
| `kinds/mod.rs` | D8b″ (late hook or flag; maybe `Call::Indirect`), D8c′ (none: only its stubs) | one hook or flag | D8b″ by grant |
| `passes/gbuffer.rs` | D8b″ | the late pass | D8b″ (R118 grant); D3′ stays out |
| `passes/scene.rs` | D5a (`:617` call of `write_instance`), D8b″ (maybe a dispatcher order in `passes/mod.rs`) | one line / one region | Coordinator; name the lines |
| `frame/worldRows.ts` | D8b″ (ClusterRows wiring, CLUSTERED flag), D8c′ (CrowdRows construct and call), D5a (Batch.lightmap, `setParams`, LightmapRows) | about 3 lines each for constructing and calling a sub-writer; D5a's per-renderer lightmap write sits in the renderer loop | **D8b″ owner** (it was D8b′'s). D8c′ and D5a get named lines: the constructor block at `:173-176, :240` and one call each in `write` |
| `frame/viewRows.ts` | D8b″ only (VIEW_OCCLUSION) | — | D8b″ |
| `frame/worldScan.ts` | D3′ (vertexColours), D8c′ (crowds `:60, :204`), D8b″ (none: the clusters row is cannotDraw's) | the key, scan block and early-out term | D3′ owner; D8c′ granted `:60, :204` and the `:231` term if it adds one |
| `frame/cannotDraw.ts` | all six at merge (rows 64, 66, 68, 87, 88, 94) | one row each | Coordinator (R96) |
| `frame/materialRows.ts` | D5a (call a layer's `write` / own the block if (a)), D3′ (object-space flag for HLOD, if via materialRows), D6, D18′ (none: the resolver port) | D5a: the layers' loop near the features overlay (`:90-95`, `:606-614`) | D5a; D3′ only if the object-space flag goes there |
| `frame/materialResolvers.ts`, `frame/shaderRegistry.ts` | D5a (plugin values/textures) | `contributionCode` `:128-130`, a `MaterialFeatures.write?` | D5a |
| `render-wasm/src/lib.rs`, `render-abi/src/exports.rs`, `layouts.md` §6, `tests/smoke.test.mjs` | D8b″ (cluster exports), D8c′ (only if it takes a new export instead of host buffers) | one line each per export | D8b″; D8c′ gets named lines if needed |
| `CoreMemory.ts` | D8b″ (ClusterCalls), D8c′ (if an export) | one interface | D8b″ |
| `layouts.md` (other sections) | D3′ (bits filled, varyings), D5a (plugin block), D8b″ (exports, possible revision 13), D8c′ (clips handle) | a subsection each | Coordinator merges; each task appends its own new subsection under §15 (new headings at the end avoid line conflicts) |
| `tools/render-core-frame/fixtures/index.mjs` | D3′, D5a, D6, D18′ (new fixtures), D8c′ (existing fixture edited, no index change) | one line each | Coordinator, or each appends one line (trivial merge) |
| `tools/render-core-frame/kinds/*` | D8b″ (`clusters3d.mjs`), D8c′ (`crowds3d.mjs`) | own files | Disjoint |

---

## 3. Binding and bit budget (after S0h)

| Stage | Textures used / 16 | Samplers used / 16 | Left for the template |
|---|---|---|---|
| Geometry fragment | 12 | 12 | 4 / 4 |
| **Colour fragment** | **14** | **15** | **2 / 1** |
| Cascades fragment | 9 | 9 | 7 / 7 |
| Local maps fragment | 10 | 9 | 6 / 7 |
| Every vertex stage | 8 | 8 | 8 / 8 |

Source: `layouts.md:2547-2558`.

- **Variant bits:** 11 to 14 are reserved for D3′; **bit 15 is free**; scene pass bits 21 to 23 are reserved for the
  hair prepass.
- **Caster bits:** 11 to 15 are all taken (HASHED, BLENDED, ATTRIBUTES, POINT, OVER). Whether the caster's local
  value has room above 15 could not be determined.

**Who needs more than is left:**
- **No task needs a new binding** if each uses S0h's own slots:
  - D6 uses slots 4 to 9 plus the block.
  - D18′ uses at most 2 textures (eye) plus the block.
  - D5a's lightmap uses 2 draw textures (slots 10 and 11).
  - D8c′'s cards use 1 draw texture; the VAT is in kind storage buffers (group 2 bindings 8 to 11, R111a).
  - A plugin-own block per option (a) reuses binding 9.
- **The colour pass's 2 textures and 1 sampler** are spoken for in CM4, not CM3.
- **Inter-stage varyings** (not a binding, but the real budget): @0 to 8 are used of 16. D3′ (uv2, tangent) plus
  D6/D18′ (shader-own 2) take 4, leaving kinds 13 to 15 (3 locations). Check the clusters' and crowds' kind
  varyings against that: none use any today.
- **Variant bits:** none of the six needs bit 15 by this survey. D18′ needs no bit (models are defines).

---

## 4. Fixtures

Existing, in `tools/render-core-frame/fixtures/`: basic3d, cameras3d, clusters3d, crowds3d, impostor3d,
instances3d, shadowplane3d, shadows3d, skinned3d, static3d, terrain3d.

| Task | Exercised by today | Needs |
|---|---|---|
| D3′ | static3d (HLOD proxies, for the object-space atlas). Nothing for vertex colours: only terrain3d's `.terrain.json` mention colours. No hashed cutout | **New** `vertexcolour3d`: a glTF with COLOR_0 and a material using it, tangents plus a tangent-space normal map, a UV2 set, and a cutout. Hashed has no Babylon control without TAA, so it is judged against the scene or a unit test |
| D6 | none (no graph under fixtures; samples: `samples/playground3d/shaders/pulse.shadergraph.json`, `water.shadergraph.json`, `samples/pirates/shaders/seamist.shadergraph.json`) | **New** `graph3d`: a lit graph with a property, a texture and vertex displacement (pulse-like) |
| D5a | none | **New** `lightmap3d` (a baked lightmap atlas, uv2, instances with scale and offset): binding and carrying only, since decode is CM4. Plus a plugin material once (a) lands (e.g. a stand-in plugin with one uniform) |
| D8c′ | crowds3d (tiers 1 and 4 only; station exists) | Edit crowds3d to add VAT (tier 3) and far-skinned (tier 2) agents; impostor and VAT shadows judged against the scene (R107) |
| D18′ | none (`skinned3d` "skin" means skeletons) | **New** `hairskineye3d`: hair cards (cutout, flow map, tangents), a skin material, an eye |
| D8b″ | clusters3d (fixture and station exist) | None new; the station extended for late and shadow layers |

---

## 5. Cut from the briefs (cannot be done in CM3)

- **D5a:**
  - The lightmap decode (`irradiance`, CM4; `lightmapPlugin.ts:~345`).
  - Probe volumes, GI, probe blend, SSAO, cookie lights, many lights and area shapes (lighting slots, CM4).
  - Refraction (CM5).
  - Decals (D15a), height fog (D12b), planar receiver (D13), particles and ribbons (D15b), sprite quads (D16), the
    grass wind (D17a).
  - Parallax ("layer's task").
  - What is left: the lightmap's inputs, R100's casters, and the plugin block mechanism with one proven plugin.
    **Without the plugin block, no real plugin is portable.**
- **D6:** captures for every target but lit (R115). The lighting halves of the hair, skin, eye and subsurface
  graphs (CM4). The physical layers' slots ("layer's task"). Fog (KSL, D12b).
- **D18′:** every lighting lobe (Marschner/Kajiya, pre-integrated skin, translucency, thick transmission, eye
  caustic, cornea clear coat): CM4 (D18″). Skin's profile target: CM4. The hair prepass as a pass: nothing left to
  do (recommend ruling it a 0-pass stub).
- **D8c′:** nothing waits on skinning (D14): the crowd's skinned tier is self-contained. The worker is W12b.
- **D3′:** a GPU-judged hashed alpha against Babylon (no TAA until D10′).
- **D8b″:** cluster pages in a worker (W12b); F25's use of the pyramid.

## 6. Could not determine

- Whether `colour.wgsl` declares its own `VertexOut` or `VertexIn` (it includes geometry as a library; not read).
- Who writes an HLOD proxy's material `surface_flags` on the core path.
- The caster key's room above bit 15.
- `passes/shadows/caster.rs` contents.
- Whether the browser case `tests/e2e/render-core-d8b.spec.ts` exists.
- The exact uniform lists of several plugins (probe volume, GI, cookie, ribbon, planar).
- Whether the Babylon impostor normal atlas is bound.
- Whether the tests `worldScan.test.ts` and `cannotDraw.test.ts` name `vertexColours`.
