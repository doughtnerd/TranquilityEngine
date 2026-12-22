# 0691. Materials get skin (screen-space subsurface scattering), hair and eye shaders, and parallax occlusion mapping

- **Status:** Accepted, amended by 0699 (§2: the subsurface targets while the scene has skin; the blur while it's in view) and 0767 (skin's translucency adds only light from behind; hair's prepass turns depth writes off on the engine, not the material) and 0816 (the subsurface and hair prepass warm-up calls became one rule: the mesh passes changed)
- **Date:** 2026-12-07
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0043, 0047, 0050, 0052, 0222, 0225, 0274, 0685, 0687, 0688

## Context

Built-in material shaders are `lit`, `unlit` and `physical` (0052: clear coat, sheen, transmission, iridescence,
anisotropy), plus the 2D sprite shaders. Shader graphs have matching targets, plus `water` and `fog`. All 3D lit
shading is Babylon's PBR material. Engine code reaches it through named injection points (`pbrInjection.ts`, 0222) and
material plugins that share one base (0225).

What HDRP and Unreal have and we don't:

- **Skin.** Light enters skin and leaves a few millimetres away, with red travelling furthest. Without that, faces look
  like plastic or wax. HDRP and Unreal blur diffuse lighting in screen space with a diffusion profile, and add
  transmission through thin parts (ears, nostrils).
  - Babylon's PBR has `subSurface.isTranslucencyEnabled` (thickness-based transmission). Its screen-space scattering
    (`isScatteringEnabled`) runs on Babylon's `PrePassRenderer`, which the engine's frame graph (0274) doesn't use.
- **Hair.** Hair cards lit by a GGX lobe look like plastic sheets. Hair has two specular highlights shifted along the
  strand (Marschner's R and TRT) and glows when backlit (TT). Babylon has no hair model; 0052's anisotropy gets
  partway.
- **Eyes.** An iris seen through a curved cornea refracts as the view moves, and the cornea reflects separately from the
  iris. A flat textured sphere reads as dead.
- **Height detail.** Bricks, cobbles and bark need parallax to stop looking painted on. Babylon's PBR has parallax and
  parallax occlusion (`useParallax`, `useParallaxOcclusion`), reading height from the normal map's alpha; the engine
  doesn't expose it. Tessellated displacement isn't possible: WebGPU and WebGL2 have no tessellation stages.

## Decision

**1. Parallax occlusion mapping on `lit` and `physical`.**
- **Fields:** `heightMap` (texture), `heightScale` (0.05, in UV units), `parallax: "off" | "offset" | "occlusion"`
  (default `occlusion` when a height map is set).
- **Drawing:** Babylon's own parallax, so no new shader code. The material library writes the height map into the
  normal map's alpha when it builds the material (a one-off GPU compose, cached by the pair). Without a normal map it
  makes a flat one.
- **Quality:** the tier picks the step count (`parallaxSteps`: Low off → offset, Medium 8, High 16, Ultra 32).
- **Shader graphs:** a **Parallax Occlusion** node (Height texture, Scale, Steps; outputs UV) for every lit target.
- Self-shadowing from height is an open question.
- **As built (2026-12-07):**
  - **The default:** `parallax` is stored as `"occlusion"` by default and written only when it differs; it applies only
    with a `heightMap` (`parallaxMode(settings)`, `off` otherwise, and for every shader but `lit` and `physical`).
    `heightScale` is 0–1 UV units. `heightMap` is a `MATERIAL_MAPS` entry (group Parallax, linear), height in red.
  - **Babylon's step count is hard-coded** (`minSamples` 4, `maxSamples` and `iMaxSamples` 15 in
    `bumpFragmentFunctions`), with no define. Two new `pbrInjection.ts` points of kind `value`,
    `parallaxMaxSamples` and `parallaxIterations`, replace the 15s with the tier's count (at least 4); `minSamples`
    (head-on) stays 4. `MYCO_PARALLAX_STEPS` carries the count in the defines so each is its own program.
  - **The plugin** (`render/babylon/parallax.ts`, `MycoParallax`) sets Babylon's `PARALLAX`, `PARALLAX_RHS` and
    `PARALLAXOCCLUSION` itself whenever there is a bump texture: Babylon's own rule also asks for an albedo texture,
    which a height-mapped surface need not have. Occlusion at tier steps 0 (Low) draws offset parallax. A tier change
    marks the material dirty at its next bind. The material still gets `useParallax`, `useParallaxOcclusion` and
    `parallaxScaleBias`. The pipeline key includes `parallaxSteps`.
  - **Composed maps** (`ParallaxMaps`, one per material library): an `EffectRenderer` draw in the engine's language,
    RGBA8, mipmapped, as large as the larger input. They're cached by the (normal, height) pair, not by tiling:
    each user gets its own `Texture` on the shared image with its tiling (a reference on the image), released with
    its build. The last release frees the image. Inputs are sampled untransformed, so a KTX2 normal map whose flip is in
    its matrix would compose upside down.
  - **Overrides:** `setMaterialProperty` takes `heightScale` always and `parallax` on a material whose asset draws
    parallax. Only that material's normal map holds height: `parallax: "off"` in the asset composes nothing, so an
    override can't turn it on.
  - **Graph node:** `parallaxOcclusion` (Height texture, UV, Scale 0.05, Steps 16; output UV), for `lit`, `physical`
    and `hair`. It's the helper `mycoParallaxOcclusion` (WGSL): screen-derivative tangent frame, up to 64 steps of
    `textureSampleGrad` with gradients taken before the loop, then a linear crossing.

**2. Skin: a `skin` shader and graph target.**
- **Fields:** everything `lit` has, plus `scatteringColor` (how far each of R, G and B travels, as a tint; skin default
  about `#d1593a`), `scatteringRadius` (mm, 3), `thicknessMap` and `translucency` (0–1, light through thin parts),
  `curvatureMap` (optional, for the fallback).
- **Specular:** skin is a dielectric with reflectance about F0 0.028 (`specularIntensity` default 0.7 of the usual
  0.04). `specularMap` (strength in red, times `specularIntensity`) lets oily areas (nose, forehead) shine more than
  cheeks. Specular is dual-lobe, as in Unreal's skin: the material's roughness and a second, rougher lobe
  (`secondaryRoughness`, 0.6; `lobeMix`, 0.15 for the second), averaged. Both lobes stay out of the scattering blur.
  The second lobe goes in at the `directSpecular` point of §3 and in the IBL as a second prefiltered read.
- **Diffusion profile:** Christensen–Burley normalised diffusion, the model HDRP uses. The profile is computed from
  colour and radius on the CPU (`render/subsurface.ts`, renderer-neutral: the profile, sample offsets and weights, the
  per-frame rotation, unit-tested).
- **Profiles per frame:** up to 8 distinct ones, kept as a uniform table; a 3-bit id goes in a geometry-pass target.
  More than 8 draw as the nearest match, with a warning.
- **Splitting the light:**
  - The render pass writes skin pixels' **diffuse** lighting (direct, IBL, probe volumes and lightmaps of 0690, before
    albedo) to a second colour attachment.
  - Specular stays in the main image. Babylon's PBR exposes diffuse and specular apart through the existing
    `reflectivity` / `irradiance` points, and a new `finalDiffuse` point.
  - If Babylon 9.32's frame-graph render task can't write a second attachment, skin meshes draw their diffuse a second
    time in a pass that can. Decide when building, and record which (owner, 2026-12-07: either is fine; the look is
    the same, only the cost differs).
- **`subsurface` pass:** in the pass plan after the render pass and before SSGI/SSR. A 2D disk blur of the diffuse
  target weighted by the profile, depth-aware (it scales with distance, and stops where depth jumps), with
  `sssSamples` per pixel by tier (Medium 11, High 21, Ultra 32), rotated each frame so TAA (0685) resolves the noise.
  The result is multiplied by albedo and composited.
- **Translucency:** Babylon's `isTranslucencyEnabled`, with `thicknessMap`, tinted by the profile. It uses the shadow
  map's depth for thickness where 0688's lights have one.
- **Low tier:** no pass. The fallback is pre-integrated skin (Penner): a small lookup by curvature and N·L, which also
  stands in on WebGL2 without float targets.
- **Shader graphs:** `skin` target with outputs Scattering Color, Scattering Radius, Thickness, Translucency, Specular
  Intensity, Secondary Roughness, Lobe Mix.
- **As built (groundwork, 2026-12-07):**
  - **The diffuse split is a second attachment of the render pass (MRT), not a second draw.** Babylon 9.32's
    `FrameGraphObjectRendererTask` takes an array of target textures, and its materials already know how to write
    several: a `MaterialHelperGeometryRendering` configuration registered for a render pass id makes PBR (and standard)
    materials compile with `PREPASS`, writing the lit colour at `PREPASS_COLOR_INDEX` and Babylon's irradiance (diffuse
    light) at `PREPASS_IRRADIANCE_INDEX`; per draw, Babylon binds every attachment for a multi-target effect and the
    image alone for any other (shader materials, sprites, the sky), so nothing writes undefined values. The camera's
    opaque render pass registers that configuration for itself (`scenePasses.ts`), with the image at 0 and the diffuse
    target (half-float RGBA, cleared each frame) at 1. It costs one extra target's bandwidth for opaque PBR surfaces in
    scenes with visible skin, against re-drawing every skin mesh.
  - **The skin material's hook** (`render/babylon/subsurfaceOutput.ts`): its plugin sets `MYCO_SUBSURFACE` and returns
    `subsurfaceFragmentOutput(language, diffuse, profile)` at Babylon's `CUSTOM_FRAGMENT_MAIN_END`, which overwrites
    the irradiance Babylon wrote (after albedo) with `vec4(diffuse before albedo, 2 + profile id)`. The **profile id
    lives in the diffuse target's alpha**: Babylon writes 0 or 1 there for every other surface, so alpha ≥ 1.5 marks
    skin and no geometry-pass channel is needed. The renderer sets `BabylonFrame.subsurface` (`{ samples, profiles }`)
    each frame while a skin draw is visible and the tier runs the pass, else null.
  - **Where the pass runs.** With the pass, the render pass is split as volumetric fog splits it (ADR 0675): opaque
    surfaces, then `subsurface`, then volumetric fog's apply, then the transparent pass. So neither fog nor
    transparent surfaces are blurred into skin, and transparent surfaces never reach the diffuse target. In the pass
    plan it follows `render`, before `volumetricApply`, `lowres`, SSGI, SSR and TAA. It also asks the geometry pass for
    albedo and turns multisampling off for the camera.
  - **Composite:** the pass adds `(blurred − diffuse) × albedo` to the opaque image with additive blending (one, one),
    so the image keeps its specular and needs no copy. Weights are Burley's profile at each sample's true distance
    (offset and depth difference) over the density it was drawn with, normalised per channel; samples that aren't skin
    are dropped. Shape distance per channel is `scatteringRadius × scatteringColor` (HDRP's parameterisation).
  - **Tiers:** `subsurface` `"off"` (Low: the pre-integrated lookup, no pass), `"low"` 11 samples (Medium), `"medium"`
    21 (High), `"high"` 32 (Ultra). The pipeline key changes only between off and on.
  - **Pre-integrated lookup:** Burley's profile has a 1/r peak, which has no finite integral along Penner's ring, so the
    table lays the profile's radial energy (its CDF over the chord distance) along the ring instead.
- **As built (skin, 2026-12-07):**
  - **The plugin** (`render/babylon/skinMaterial.ts`, `MycoSkinPlugin` on the PBR material, registered in
    `BUILTIN_SHADER_DRAWS` as `skin`: `lit` and `Skin` maps plus `thicknessMap`) sets `MYCO_SKIN`, and with the pass on
    `MYCO_SUBSURFACE`, whose `subsurfaceFragmentOutput` writes `irradiance / max(albedo, ε)` (diffuse before albedo)
    and `2 + profile id`, from the diffuse light Babylon's `PREPASS` configuration writes at the irradiance index.
  - **Profiles:** each live skin material's `{ colour, radius }` goes in a per-scene table (`SkinScene`), rebuilt only
    when membership or a profile changes (equal profiles share an id; past 8 the nearest, with the table's warning).
    The table holds every live skin material's profile, not only the ones visible this frame.
  - **When the pass runs:** each skin draw records `scene.getFrameId()` in `hardBindForSubMesh` (which needs
    `registerForExtraEvents`); before rendering, the renderer turns the pass on when a skin material drew in the last
    rendered frame, or while the pipeline warm-up is busy and the scene has skin. `subsurfaceFrame` returns null with
    no allocation for scenes that never had skin and reuses its frame object otherwise. A probe capture that draws skin
    also counts as a draw.
  - **Warm-up:** `PipelineReadiness.subsurfaceRuns()` re-warms once per tier the first time the pass runs, so the
    `PREPASS` variants compile before they're seen.
  - **Dual-lobe specular** is a factor on each light's specular, `(1 − mix) + mix · D₂V₂ / D₁V₁` (GGX with
    height-correlated Smith visibility, KSL in `render/skinShading.ts`), at `directSpecular` in both the unrolled and
    clustered loops. The IBL second lobe is a second read of the environment at `secondaryRoughness`, mixed in at
    `finalDiffuse`; it reads the scene environment only, not blended probes.
  - **`specularMap`** (red) and `specularIntensity` scale F0 through Babylon's `metallicF0Factor` and the
    `reflectanceFactors` point.
  - **Translucency** is Babylon's `isTranslucencyEnabled` with `translucencyIntensity = translucency`, tint and
    diffusion distance from the scattering colour, and `thicknessMap` as Babylon's thickness texture (green, 0–1).
    Thickness from shadow-map depth isn't built.
  - **Low tier (pass off):** pre-integrated lookup. Because Penner's integral depends only on curvature × distance,
    one 64×32 table baked once per engine (unit profile) serves every profile, looked up at `curvature × d / 0.5`
    per channel. Curvature comes from `curvatureMap` (red) or `fwidth(N) / fwidth(P)`. The table is sampled at level 0
    since the clustered loop isn't uniform control flow. It replaces N·L in the diffuse term, so wrap past the
    terminator is lost where a shadow map already darkens it.
  - **Shader graphs:** the `skin` target has the seven outputs (`scatteringColor`, `scatteringRadius`,
    `skinThickness`, `translucency`, `skinSpecular`, `skinSecondaryRoughness`, `lobeMix`) beside the lit ones. The
    graph's values overwrite the plugin's before the lights; the profile comes from the output node's inline scattering
    values (a wired colour or radius shades per pixel but the pass's profile keeps the inline values).
  - **Not built:** baked lightmaps (0690) are added after Babylon's irradiance, so they stay in the main image and
    aren't blurred; the skin maps (`specularMap`, `curvatureMap`) ignore the material's tiling.

**3. Hair: a `hair` shader and graph target.**
- **Fields:** `color`, `texture` (with alpha), `alphaCutoff` (0.5), `flowMap` (optional strand direction; otherwise
  the mesh tangent), `primaryShift` (−0.1), `secondaryShift` (0.1), `primaryRoughness` (0.3), `secondaryRoughness`
  (0.5), `transmission` (0.5), `rimTint`.
- **Shading:** a Marschner-style model like HDRP's "physical" hair, written as code at named points:
  - **R lobe:** shifted, untinted.
  - **TRT lobe:** shifted the other way, tinted by colour, wider.
  - **TT:** transmission, for backlit glow.
  - **Diffuse:** a Kajiya-style wrap term.
- **New per-light points in `pbrInjection.ts`:** `directDiffuse` and `directSpecular`, covering the per-light include
  and the clustered-light loop (0079). A per-material define selects the model, so lit materials compile unchanged.
  `pbrInjection.test.ts` pins the new points to Babylon's shader source.
- **IBL:** the environment and probes sampled along the shifted reflection direction at the lobe's roughness.
- **Coverage:** hashed (stochastic) alpha test, which TAA resolves into soft edges. A depth prepass keeps overdraw down
  on dense cards. Without TAA it's a plain alpha test.
- **Shadows:** the alpha-clipped cards cast into the shadow maps. Contact shadows (0688) add the self-shadowing that
  deep opacity maps would give.
- **Shader graphs:** `hair` target with outputs Tangent, Shift, Roughness ×2, Transmission.
- **As built (2026-12-07):**
  - **Points are regular expressions, not Babylon's `CUSTOMUSERLIGHTING`.** That hook exists only in the unrolled
    include, sees no `preInfo`, replaces the whole accumulation and is one material-wide define, so it can't reach the
    clustered loop. `directDiffuse` / `directSpecular` (kind `lighting`) each make two entries: one on the unrolled
    statement (`diffuseBase += info.diffuse * shadow` behind `SHADOWCSMDEBUG{X}`, `specularBase += info.specular *
    shadow`), whose code is guarded `#if !defined(CLUSTLIGHT{X}) && !defined(AREALIGHT{X})`, and one on the clustered
    loop's `result.diffuse += info.diffuse` / `result.specular += info.specular` (one function per light in WGSL, one
    shared function in GLSL). The code runs just before Babylon's sum, inside a block that names `N`, `V`,
    `lightColor` and `shadow` (1 in the clustered loop, which has none), may assign `info.diffuse` / `info.specular`,
    and must not contain `$` or `{X}`. Also new: `finalDiffuse` (after the AO multiply) and `alphaTestCutoff` (kind
    `replace`: the `ALPHATESTVALUE` in every `alpha < ALPHATESTVALUE`).
  - **The plugin lives only on hair materials** (`setHair`); Babylon can't remove a plugin, so leaving hair sets its
    own flag off and the `MYCO_HAIR` define goes with it. Its class is registered so material clones carry it.
  - **Strand tangent:** hair turns on Babylon's anisotropy at intensity 0 to get its `TBN` (and UV1 on meshes without
    tangents); the tangent is `TBN[0]`, or the flow map's RG through `TBN`, kept across the shaded normal.
  - **IBL:** at `finalDiffuse`, under `REFLECTION`, two reads through Babylon's `createReflectionCoords` /
    `sampleReflectionTexture` along each lobe's tilted normal at its roughness replace `finalRadianceScaled`. Probe
    blending (0690) isn't applied to those reads yet.
  - **Coverage:** hashed alpha uses world position plus a per-frame salt (`frameId % 256`), selected by `MYCO_HAIR_HASHED`
    when the tier's antialiasing is TAA (the warm-up already keys on it). No depth prepass yet; shadow and geometry
    passes use the plain cutoff.
  - **`transmission`** is shared with `physical`; hair's default 0.5 comes from `defaultMaterialSettings("hair")`, and
    `withShader` (the Inspector's shader switch) moves fields still at the old shader's default to the new one's.
    `flowMap` is a `MATERIAL_MAPS` entry (group Hair). `rimTint` tints TT.
  - **Graphs:** the hair output ports are `hairTangent` (tangent space, default +X), `hairShift` (added to both lobes'
    shifts), `primaryRoughness`, `secondaryRoughness`, `hairTransmission`; hair graphs also take colour, alpha,
    emission and the normal. A hair graph material is a hair material whose graph plugin overrides the hair values
    just before the lights; its alpha clip runs after the graph's alpha against the hair threshold.
- **As built (hair depth prepass, 2026-12-07):**
  - **In the frame graph, not Babylon's `needDepthPrePass`.** Babylon's flag draws a submesh twice in the same render
    pass: depth only (its `DEPTHPREPASS` variant), then lit with depth writes on and the alpha test's `discard`, which
    stops the hardware rejecting hidden layers before shading them, so alpha-tested cards save nothing. Both draws share
    the pass's draw wrapper, so the variant flips on every draw (it sets `checkReadyOnEveryCall`: the defines rebuilt
    each draw).
  - **The pass:** `hairPrepass` in the pass plan, right before `render` (after contact shadows and volumetric fog's
    grid, which the render pass reads). A `FrameGraphObjectRendererTask` (`render/babylon/hairPrepass.ts`) draws the
    alpha-tested submeshes of the culled meshes that use a hair material into the camera's cleared colour and depth
    targets with colour writes off. It has its own render pass id, so Babylon compiles hair's `DEPTHPREPASS` variant for
    it once: the material up to its alpha test (the hashed threshold at `CUSTOM_FRAGMENT_MAIN_BEGIN`, a hair graph's
    clip at `CUSTOM_FRAGMENT_UPDATE_ALPHA`) and nothing lit. Same code, same uniforms, same per-frame salt: the same
    coverage as the render pass. TAA (0685) jitters the prepass as it jitters the render pass (`FrameGraphMycoTAATask.prepass`),
    so both draw at the same sub-pixel offset.
  - **The render pass** draws each hair submesh the prepass drew this frame without writing depth (the plugin sets
    `disableDepthWrite` per draw in `hardBindForSubMesh`; Babylon applies it after binding and restores it after the
    draw), with Babylon's less-or-equal test and the alpha test kept, so only the nearest kept layer is shaded, once.
    Less-or-equal rather than equal because the two are different programs (the depth-only variant, and with skin's
    pass the two-target one): a last-bit difference in position would drop the pixel under an equal test. Keeping the
    alpha test makes less-or-equal exact: a fragment the test dropped in front of the nearest kept layer is dropped
    again.
  - **When:** the task is built while the scene has a hair material and the tier's `shaderLevel` is above low (Medium,
    High, Ultra; no new tier field), for views with a depth buffer, not the overdraw view. Each frame it's `disabled`
    (an empty pass: nothing bound or drawn) unless hair drew in the last rendered frame or the warm-up is busy, so hair
    going in and out of view never rebuilds the graph (unlike the subsurface pass, whose plan key follows visibility).
    No per-frame allocation: a reused mesh list, counters and a `WeakMap` keyed by submesh.
  - **Which draws skip depth:** each prepass run bumps a count and marks the submeshes it draws; a hair draw skips depth
    only in the render pass that follows, in the same engine frame, for a submesh marked in that run. Everywhere else
    (a frame whose prepass skipped, another camera, the geometry pass, probe captures, Babylon's readiness checks) hair
    writes depth as before.
  - **Shadows and the geometry pass** are unchanged: they draw hair once with its own alpha test, and the prepass
    doesn't touch the geometry pass's depth buffer. The prepass takes the render pass's shadow maps so lights'
    `shadowEnabled` doesn't flip between the two passes (which would mark every material dirty).
  - **Warm-up:** `PipelineReadiness.hairPrepassRuns()` warms everything again once per tier the first time the prepass
    runs; the warm draws then compile the depth-only variant and the no-depth-write pipeline state.
  - **Own tier setting (2026-12-07, owner's decision):** the prepass follows the tier's `hairQuality` (`"low"` | `"high"`),
    not `shaderLevel`: low draws hair with the alpha test alone, high adds the prepass (`HairScene.frame`,
    `hairPrepassFrame`). Two levels because nothing else about hair is tier-dependent: hashed alpha still follows TAA.
    Defaults Low low, Medium to Ultra high; a tier without it takes low at shader level low, else high (what the prepass
    did before). In the pipeline key (the warm-up re-runs on a change) and in Project settings > Graphics.

**4. Eyes: an `eye` shader and graph target.**
- **Fields:** `irisTexture`, `scleraTexture`, `irisRadius` (0.15 of the UV), `irisDepth` (mm, 2.5), `pupilScale` (1),
  `corneaIOR` (1.376), `limbalRingWidth` and `limbalRingColor`, `corneaRoughness` (0.02).
- **Shading:**
  - The view ray refracts at the cornea (Snell's law with `corneaIOR`) and travels to an iris plane `irisDepth` behind
    it, so the iris's UV shifts as the eye turns.
  - The cornea is a separate smooth specular layer: Babylon's clear coat, driven by the shader.
  - The sclera uses the skin pass with a lighter profile, so the eyeball isn't a matte white.
  - The iris darkens towards its edge (the limbal ring) and gets a caustic brightening on the side away from the
    light.
- **Mesh:** one convex eyeball mesh whose UV centre is the pupil, as Unreal's and HDRP's eye samples use. No separate
  cornea mesh.
- **Shader graphs:** `eye` target with outputs Iris UV, Iris Depth, Cornea IOR, Limbal Ring, and the `skin` outputs for
  the sclera.
- **As built (eye, 2026-12-07):**
  - **Three parts on one PBR material:** the skin plugin with the sclera's profile, the eye plugin
    (`render/babylon/eyeMaterial.ts`, `MycoEyePlugin`, priority 195: after skin's 190, before a graph's 200) and
    Babylon's clear coat as the cornea (intensity 1, `corneaRoughness`, `corneaIOR`; over the whole eye, as the tear
    film covers the sclera). `BUILTIN_SHADER_DRAWS.eye` is `lit` and `Eye` maps, applying skin then eye. Because the
    eye carries the skin plugin, it joins `SkinScene`: its profile goes in the frame's table and its draws count as skin
    drawn, so the subsurface pass runs for eyes alone. Without the pass (Low) the sclera is pre-integrated, as skin.
  - **Fields:** `irisTexture` and `scleraTexture` are `MATERIAL_MAPS` entries (group Eye, colour). `limbalRingWidth`
    is in iris radii either side of the limbus (default 0.1), `limbalRingColor` `#1f1712`. The eye's own defaults for
    the skin fields it shares: `scatteringColor` `#e6b0a0` and `scatteringRadius` 1 mm (the lighter profile; skin is
    `#d1593a`, 3), `specularIntensity` 0.7 and `secondaryRoughness` 0.6 as skin. `scatteringRadius` joined the
    shader-dependent defaults, and `withShader` and the parser treat `scatteringColor` the same way.
  - **Refraction** (`render/eyeShading.ts`, KSL, tested as JS): Snell at the cornea onto an iris plane `irisDepth`
    behind the apex, the anterior chamber a paraboloid (depth `irisDepth · (1 − ρ²)` under a point `ρ` iris radii from
    the pupil). The plane is taken parallel to the cornea's tangent plane at the pixel: exact at the pupil, and the
    error goes with the depth to 0 at the limbus, so no eye-forward axis is needed (instancing and skinning work as
    is). The surface offset becomes a UV offset through the cotangent frame of the screen derivatives of position and
    UV, so `irisDepth` is in real millimetres for an eye modelled in metres; a scaled eye refracts in proportion.
  - **The iris:** its texture covers the iris, its edge the limbus; `pupilScale` remaps the radius
    `ρ' = ρ / (s + (1 − s)ρ)` (the centre scales by 1/s, the limbus stays). The albedo (Babylon's colour × base
    texture) is multiplied by the sclera map (mesh UV) or the iris map (refracted), by the iris mask (the cornea's
    footprint, soft over 0.04 iris radii), then mixed to the ring colour by a band around the limbus, at
    `CUSTOM_FRAGMENT_BEFORE_LIGHTS` (after a graph's base colour, before the reflectivity block reads the albedo).
  - **Caustic:** each light's diffuse times `1 + 1.5 · max(−d·Lₜ, 0)`, `d` the pupil-to-pixel direction on the iris
    scaled by its radius and the mask, `Lₜ` the light's component along the surface (grazing light focuses most). An
    approximation, not fitted to a reference (the open question stands).
  - **Two plugins at one lighting point:** Babylon joins the code of every plugin giving the same injection key and
    replaces each match once, so the eye's `directDiffuse` beside skin's would have restated Babylon's sum twice.
    `pbrInjections(…, { layer })` gives a second plugin keys of its own for "lighting" points (the same pattern behind
    empty groups), applied after the first, matching its restated statement again; the eye is layer 1.
  - **The iris stays out of the subsurface blur:** at `CUSTOM_FRAGMENT_MAIN_END`, after skin's output, pixels with mask
    > 0.5 write `vec4(0)` (no profile) to the diffuse target.
  - **Graphs:** the `eye` target takes the lit and skin ports (skin's at the eye's defaults, through `outputPorts`) and
    `eyeIrisUv` (Iris UV, bound to the mesh UV when unconnected), `irisDepth`, `corneaIOR` and `limbalRing` (width).
    The compiler emits the eye outputs first (`fragment.eye.prelude`); the graph material then resolves the eye from
    them (`eyeResolveCode`, per pixel, with the material's iris radius and pupil scale) and every UV read in the rest of
    the graph reads the refracted UV (`mycoEyeUv`), so the graph's own textures refract. Nodes the eye outputs already
    computed are shared unrefracted. The cornea's clear coat and the plugin's start values use the inline values.
  - **Overrides and Inspector:** `setMaterialProperty` takes `irisRadius`, `irisDepth`, `pupilScale`, `corneaIOR`,
    `corneaRoughness`, `limbalRingWidth`, `limbalRingColor` (and skin's, for the sclera). The Inspector has an Eye
    section (maps, the iris, cornea and ring) and a Sclera one (scattering colour and radius).
  - **Not built / not checked:** nothing has been drawn on a GPU (the tests read the generated WGSL and GLSL on a
    NullEngine). The iris has no own normal (a concave iris normal for its lighting); the clear coat's IOR doesn't
    follow a graph's per-pixel Cornea IOR; graphs have no iris-radius or ring-colour output; the eye maps ignore the
    material's tiling. The skin pre-integrated lookup (Low) still applies to the iris.

**5. Where the code goes.**
- **Formats, defaults and lenient parsing:** `scene/material.ts`.
- **Renderer-neutral maths:** `render/subsurface.ts`, `render/hairShading.ts` (lobe parameters), `render/eyeShading.ts`
  (refraction offset). Each is written in KSL where the shader uses it, and tested as JS against reference numbers, as
  0672 tests fog volumes.
- **Babylon:** material plugins on the shared base (0225) in `render/babylon/`: `skinMaterial.ts`, `hairMaterial.ts`,
  `eyeMaterial.ts`, `parallax.ts`. The `subsurface` pass is `subsurfacePasses.ts`.
- **Pass plan:** `subsurface` joins it, keyed on whether any skin draw is visible, so scenes without skin pay nothing.
- **Tiers:** `subsurface: "off" | "low" | "medium" | "high"` and `parallaxSteps`, edited in Project settings > Graphics.
- **Inspector:** shows each shader's fields as it shows `physical`'s. `setMaterialProperty` (0049) takes the new names.

## Alternatives considered

- **Babylon's PrePassRenderer for subsurface scattering.** Already written, but it's a second rendering path beside the
  frame graph (0274): one that the pass plan, TAA and the warm-up don't know about. 0687 wrote SSGI as our own pass for
  the same reason.
- **Separable SSS (Jimenez 2015) instead of a Burley disk.** Two 1D passes, cheaper, but the two directions show as a
  cross on strong profiles. HDRP moved to the disk. Kept as the Low path if Penner's lookup proves too flat.
- **Texture-space diffusion.** The highest quality (offline renders, early real-time), but it costs an unwrap pass and
  a texture per character.
- **Kajiya–Kay hair only.** Cheaper, one lobe pair, no TT. HDRP still offers it, but backlit hair looks dead without
  TT, and the cost difference is a few ALU per light.
- **Strand-based hair (Unreal Groom).** Needs compute rasterisation of millions of segments and its own LOD. Out of
  reach for this round.
- **Separate cornea mesh with real transmission (0052).** Physically literal, but it renders the scene behind each eye
  into the transmission target. Refraction done in the shader gives the same look for a few instructions.
- **Our own height-map sampler instead of Babylon's parallax.** Separate textures without packing, but it duplicates
  Babylon's code. Packing once at build is cheaper.

## Consequences

**Positive**
- Characters stop looking plastic: skin scatters, hair has two highlights and backlit glow, eyes refract.
- Walls and floors get depth from one height map.
- Each feature costs only where it's used. The subsurface pass runs only with skin on screen, and every model is behind
  a define.

**Negative / costs**
- Three new shaders and graph targets, more material variants to warm (0080), and two new kinds of PBR injection point
  (per-light diffuse and specular) that each Babylon upgrade must re-check.
- The subsurface pass adds a full-resolution target and 11–32 samples per skin pixel. A full-screen face close-up is
  the worst case: no measurement yet.
- Hashed alpha needs TAA to look right. Tiers without TAA get hard-edged hair.
- Parallax packs a texture per height/normal pair: memory for the alpha channel, and a compose on first use.

## Deprecates

Nothing.

## Open questions

- Parallax self-shadowing, and depth offset (writing parallax depth so contact shadows and decals match).
- Skin wrinkle maps blended by animation, and sharing profiles across materials as profile assets.
- Deep opacity maps or a strand-based path for hair.
- Eye wetness (the tear line) and caustic accuracy against a reference.
- Whether `physical`'s sheen should move to the new per-light points too.

## References

- Christensen & Burley, "Approximate Reflectance Profiles for Efficient Subsurface Scattering", 2015; Golubev, "Efficient
  Screen-Space Subsurface Scattering Using Burley's Normalized Diffusion in Real-Time" (HDRP), SIGGRAPH 2018
- Jimenez et al., "Separable Subsurface Scattering", 2015; Penner, "Pre-Integrated Skin Shading", GPU Pro 2, 2011
- Marschner et al., "Light Scattering from Human Hair Fibers", 2003; Karis, "Physically Based Hair Shading in Unreal",
  SIGGRAPH 2016; Wyman & McGuire, "Hashed Alpha Testing", 2017
- Jimenez, "Next-Generation Character Rendering" (eyes), GDC 2013; Unity HDRP Eye and Hair shader documentation
- Tatarchuk, "Practical Parallax Occlusion Mapping", 2006; Babylon `PBRMaterial` parallax and `PBRSubSurfaceConfiguration`
- `src/engine/render/babylon/pbrInjection.ts`, `mycoMaterialPlugin.ts`, `materials.ts`, `frameGraph.ts`;
  `src/engine/render/passPlan.ts`; `src/engine/scene/material.ts`
