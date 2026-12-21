# 0785. The HDRP gaps: planar reflection probes render a mirrored view, cookies come from one atlas, area lights gain disc and tube shapes, lens flares, film grain and Panini run after the upscaler, subsurface materials reference diffusion profile assets, 3D decals modify the surface before lighting through a DBuffer, and transparent surfaces can draw back faces first

- **Status:** Accepted (2026-12-16, by the coordinator under the owner's standing instruction; costs provisional until the wave-0 spikes), amended by 0815 (the DBuffer follows the scene's decal batches, not the decals in view)
- **Date:** 2026-12-16
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0395: alpha and multiply projectors stop drawing as lit, blended boxes and write a DBuffer
  instead, and additive ones become emissive decals; amends 0688: area lights gain disc and tube shapes; amends 0691 §2:
  scattering is a diffusion profile asset, and a `subsurface` shader joins `skin`; answers 0779's open questions on
  decals as surface modifiers and back-then-front transparency, and closes audit findings #3 and #12)
- **Related:** 0010, 0051, 0054, 0075, 0079, 0109, 0110, 0250, 0395, 0664, 0675, 0686, 0687, 0688, 0690, 0691, 0696, 0697,
  0707, 0709, 0713, 0722, 0728, 0743, 0754, 0759, 0762, 0764, 0767, 0771, 0775, 0778, 0779, 0780, 0781, 0782, 0783, 0784

## Glossary

- **Planar reflection:** the scene rendered from a camera mirrored in a plane, sampled by surfaces on that plane at
  their screen position. Exact for flat mirrors and water, including what is off screen.
- **Oblique near plane:** a projection whose near plane is replaced by an arbitrary plane (the mirror), so nothing
  behind the mirror draws, with no clip plane in the shaders (Lengyel 2005).
- **Cookie (light projector):** a texture that multiplies a light's colour by direction: blinds, stained glass, a
  torch's ring.
- **LTC:** linearly transformed cosines (Heitz 2016). A polygon, disc or line light's integral against a GGX lobe is
  turned into an integral against a clamped cosine, which has a closed form.
- **DBuffer:** decal buffer. Screen targets that decals draw into after the depth prepass and before lighting; opaque
  materials read them and change their albedo, normal, roughness, metalness and AO before they are lit (HDRP, Unreal's
  forward renderer).
- **Diffusion profile:** how far light travels under a surface, per colour channel, plus its transmission settings.
  HDRP stores it as an asset that materials reference.
- **Panini projection:** a cylindrical remap that keeps vertical lines straight and squeezes the stretched edges of
  a wide-angle view (Sharpless 2010).
- **Screen-space lens flare:** ghosts and streaks made from the bright parts of the image (a bloom mip), not from
  lights.

## Context

M7 of the render program ([plan](../plans/2026-12-render-program.md)) builds the features HDRP has that we lack. The
audit ([render-queue-audit.md](../architecture/render-queue-audit.md), "Features HDRP has that aren't built") lists
them: planar reflections, light cookies, disc and tube area lights, lens flares, film grain, Panini projection,
per-material diffusion profiles, decals that write normal, smoothness and AO, and back-then-front double-sided
transparency. Upscaling, the tenth item, is 0780's.

They have to fit five records that are accepted and not yet built: 0779 (queues and pass order), 0780 (internal
resolution and the upscaler), 0782 (virtual shadow maps on WebGPU), 0783 (sampled local lights, a light table with an
empty cookie field) and 0784 (traced GI and reflections). Each feature below says where it meets them.

**What exists, per feature:**

- **Reflections.**
  - Reflection probes are cubes captured outside the frame graph (`babylon/probes.ts`, 0054, 0110, 0697), box-projected
    and blended. SSR is Babylon's task, patched (0687, 0752). 0784 adds traced reflections on WebGPU.
  - Water reflects its probe or the environment (`water.ts:767-770`). Glass gets probe specular over alpha (0778).
  - Nothing renders a mirrored view. Babylon has `MirrorTexture` (`Materials/Textures/mirrorTexture.pure.js`): a render
    target drawn outside the frame graph that clips with `scene.clipPlane`, which adds a define to every material.
- **Lights.**
  - `Light.type` is `directional | point | spot | ambient | area`. Area lights are Babylon `RectAreaLight`s, `width` ×
    `height`, shaded with LTC tables shipped by the engine (`areaLightTables.ts`, 0688), unshadowed, capped by the tier's
    `areaLights` (0/4/8/16).
  - IES spots use Babylon's `iesProfileTexture` and are kept out of the clustered container, which takes no light with
    a projection texture or IES (`clusteredLightContainer.pure.js:85`).
  - Babylon spot lights have `projectionTexture`: one texture and sampler per light, spot only.
  - Babylon 9.32's `RectAreaLight` has an `emissionTexture` (a textured rectangle).
  - 0783 reserves a cookie rectangle in each light-table row (§2) and multiplies by "IES and cookie" in its shade pass
    (§5).
- **Post** (`postChain.ts`, `passPlan.ts:160-181`). After 0780 the chain is: upscale → exposure → DoF → motion blur →
  bloom → chromatic aberration → finish (bloom composite, exposure, grade, LUT, vignette, tone map, sRGB) → FXAA. All of
  it after `upscale` runs at output resolution (0780 §1.1). There is no lens flare, film grain or Panini pass.
- **Subsurface** (0691 §2, 0767; `render/subsurface.ts`, `subsurfacePasses.ts`, `subsurfaceShaders.ts`).
  - Burley's normalised diffusion is sampled on a disk, as HDRP does. The diffuse light is split into a second
    attachment of the render pass, and the profile id is stored in that target's alpha.
  - Each skin material's `scatteringColor` × `scatteringRadius` is its profile, inline. A frame holds up to 8 profiles
    (`SUBSURFACE_MAX_PROFILES`). Only the `skin` shader (and the eye's sclera) scatters.
  - There is no profile asset, no world scale, no transmission mode, and no scattering for wax, marble, jade or leaves.
- **Decals** (0395, 0759, 0775; `babylon/decals.ts`, `src/plugins/decals/`).
  - A projector is a box of thin instances whose material carries `MycoDecalPlugin`. The plugin rebuilds the surface
    from the scene depth and lets Babylon's PBR light the decal's colour where it lands.
  - It blends `alpha` (lit), `multiply` or `additive` (both unlit) over the lit image.
  - Consequences:
    - Decals don't change the surface's normal, roughness or AO.
    - They take no shadow maps (0395: Babylon computes shadow coordinates per vertex, from the box).
    - They are lit a second time on top of the surface: every decal fragment runs the full light loop.
    - SSR, SSGI, 0783's light pre-pass and 0784's gather see the surface without them.
  - The fog problem (audit #3): `multiply` and `additive` decals are left out of fog (`decals.ts:410-413`, after
    0779 T2). A multiply decal darkens the fog over the surface as well as the surface. An additive decal glows through
    fog at full strength.
  - Pass order: 0779 moves decals to step 5, after the opaque pass and before the finishing passes.
- **Double-sided transparency.** Babylon's `Material.separateCullingPass` draws a mesh's back faces, then its front
  faces, in one draw call (`mesh.pure.js:2254-2260`, only when `backFaceCulling` is off). Nothing sets it. The replayed
  draws already stamp it (`drawStamps.ts:295`, `replayedDraws.ts:160`).

**References read for this record** (2026-12-16):

- **HDRP documentation** (docs.unity3d.com, `com.unity.render-pipelines.high-definition`):
  - *Planar Reflection Probe* (17.0): Realtime Mode (Every Frame, On Enable, On Demand), Influence Volume, Proxy
    Volume, Capture Settings (Clipping Planes, Culling Mask, Resolution, Rough Reflections, Mirror Position, Range
    Compression Factor), Importance, Multiplier, Fade Distance.
  - *HDRP Asset* (17.0):
    - Decals: Draw Distance, Atlas Width/Height (for decals on transparent surfaces), Metal and Ambient Occlusion
      properties, Maximum Clustered Decals on Screen, Layers.
    - Cookies: 2D Atlas Size, Cookie Format (R11G11B10 or R16G16B16A16), 2D Atlas Last Valid Mip.
    - Reflections: Max Planar Reflection On Screen, Planar Resolution Tiers.
    - Lights: Maximum Area On Screen.
  - *Understand execution order* (17.4):
    - DBuffer in the prepass ("no emissive decal").
    - Emissive decals after forward opaques, before subsurface scattering.
    - Post: … TAA → DoF → motion blur → Panini projection → Lens Flare (SRP) → Bloom → uber (grading, lens
      distortion, chromatic aberration, vignette) → final (grain, dithering, FXAA).
  - *Light component*: area shapes Rectangle and Tube are real-time; Disc was "baked only" (12.1 API,
    `HDLightTypeAndShape`).
  - *Diffusion Profile* (15.0): Scattering Color, Multiplier, Max Radius, Index of Refraction, World Scale, Texturing
    Mode (post-scatter, pre- and post-scatter), Dual Lobe Multipliers, Lobe Mix, Diffuse Shading Power, Transmission
    Mode (thick, thin), Transmission Tint, Thickness Remap. Profiles are found through a Diffusion Profile List
    (`DiffusionProfileSettings` API 17.1: border attenuation colour, used where a sample lands on another profile).
  - *Lens Flare (SRP)* component: Intensity, Scale, Attenuation by Light Shape, Attenuation Distance and its curve,
    Scale Distance and its curve, Screen Attenuation Curve, Occlusion (Enable, Occlusion Radius, Sample Count,
    Occlusion Offset, Occlusion Remap Curve, Allow Off Screen), with occlusion "based on the depth buffer".
  - *Screen Space Lens Flare* (17.1): Intensity, Tint Color, Bloom Mip Bias (1); Regular, Reversed and Warped flare
    multipliers, Samples (1–3), Vignette Effect, Starting Position (1.25), Scale (1.5); Streaks Multiplier, Length (0.5),
    Orientation, Threshold (0.25), Resolution (half, quarter, eighth); Chromatic Aberration (Spectral LUT, Samples 3–8).
    It reads the area bloom brightens and is written into the bloom texture.
  - *Film Grain*: Type (presets or Custom texture), Intensity, Response (less grain in bright areas).
  - *Panini Projection*: Distance (strength), Crop to Fit (1 crops to the screen's edge).
- **Godot 4** (MIT), `master` at `06540d0`, `servers/rendering/renderer_rd/`:
  - **Clustered decals in the material shader.** `shaders/forward_clustered/scene_forward_clustered.glsl:1539-1656`:
    per pixel, the decal bits of the cluster are looped. Each decal moves the pixel into box space, fades by height and
    normal, then mixes albedo (`:1614`), normal (`:1616-1628`) and ORM (`:1631-1640`) by the decal's alpha before
    lighting, and adds emission (`:1644-1650`).
  - Decal data is `shaders/decal_data_inc.glsl:1-17`: a box transform, rectangles in one decal atlas, modulate, fades
    and a layer mask.
  - Decals are a cluster element type beside omni, spot and area lights and probes (`cluster_builder_rd.h:152-157`).
    The cap is the cluster's `max_cluster_elements` (`renderer_scene_render_rd.cpp:1798-1822`).
  - **Light projectors** (cookies) live in the same decal atlas:
    - Spot: through the cone's projection (`shaders/scene_forward_lights_inc.glsl:909-935`).
    - Omni: dual-paraboloid halves (`:669-728`).
    - Directional lights take none (`storage_rd/light_storage.cpp:264-290`, `:275`). Rects are set at `:1128-1146`.
  - **Rectangular area lights with LTC** (`scene_forward_lights_inc.glsl:957-1230`, `shaders/area_lights_inc.glsl`):
    `ltc_evaluate` (`:261`), specular (`:325`), diffuse (`:343`). Textured area lights use a prefiltered lookup by
    form factor (`fetch_ltc_filtered_texture_with_form_factor`, `:96-133`). Volumetric fog evaluates area lights with
    the diffuse form (`shaders/environment/volumetric_fog_process.glsl:660`). No disc or tube.
  - **Subsurface scattering** is Jimenez's separable 13-tap kernel (`shaders/effects/subsurface_scattering.glsl:10-27`).
  - **No** planar reflections, lens flares, film grain or Panini.
- **Papers:**
  - Heitz, Dupuy, Hill, Neubelt, "Real-Time Polygonal-Light Shading with Linearly Transformed Cosines", SIGGRAPH 2016.
  - Heitz, Hill, "Real-Time Line- and Disk-Light Shading with Linearly Transformed Cosines", SIGGRAPH 2017 course.
  - Lengyel, "Oblique View Frustum Depth Projection and Clipping", *Journal of Game Development* 1(2), 2005.
  - Sharpless, Postle, German, "Pannini: A New Projection for Rendering Wide Angle Perspective Images",
    Computational Aesthetics 2010.
  - Christensen, Burley, "Approximate Reflectance Profiles for Efficient Subsurface Scattering", Pixar 2015.
  - Golubev, "Efficient Screen-Space Subsurface Scattering Using Burley's Normalized Diffusion in Real-Time",
    SIGGRAPH 2018 *Advances in Real-Time Rendering* (HDRP's diffusion profiles).
  - Jimenez, Zsolnai, Jarabo et al., "Separable Subsurface Scattering", *Computer Graphics Forum* 34(6), 2015.
  - Chapman, "Pseudo Lens Flare", 2013 (ghosts and halo from a downsampled bright pass).
  - Cichocki, "Optimized Pixel-Projected Reflections for Planar Reflectors", SIGGRAPH 2017 *Advances*.
  - Shirley, Chiu, "A Low Distortion Map Between Disk and Square", *JGT* 1997.
- **Unreal Engine documentation:** *Forward Shading Renderer* (forward shading supports DBuffer decals only), *Decal
  Materials* (DBuffer: base colour, normal, roughness/specular/metallic). Its source was not read (0779 §6).

HDRP's and Unreal's code is not open source. Their behaviour is taken from their documentation; the shader code here
is written from the papers and ported from Godot with attribution.

## Decision

We will build the nine features as follows. Each feature:
- is renderer-neutral where it can be (`render/…`, no Babylon), with its maths mirrored in JavaScript and tested;
- runs on WebGL2 unless it says otherwise;
- puts nothing Babylon in the public API (0010).

New public API is marked **[API]**.

### 1. Planar reflection probes

**1.1 The component [API].** `PlanarReflectionProbe` (`engine.PlanarReflectionProbe`, `render/components.ts`):

| Field | Default | Meaning |
|---|---|---|
| `size` | (10, 10) | The mirror's rectangle in the node's XY plane, metres; the mirror's normal is the node's +Z |
| `influenceDepth` | 0.5 | How far off the plane, in metres, a surface may lie and still take the probe (HDRP's influence volume, as a slab) |
| `intensity` | 1 | Multiplier (HDRP's Multiplier) |
| `refresh` | `everyFrame` | `everyFrame`, `onEnable` or `onDemand` (`capture()`), HDRP's Realtime Mode |
| `resolution` | `tier` | `tier`, or a fixed fraction of the viewing camera's internal size: `quarter`, `half`, `full` |
| `clipOffset` | 0.02 | Metres the clip plane sits below the mirror, so contact seams don't show |
| `far` | 0 | Far distance of the mirrored view; 0 uses the camera's |
| `cullingMask` | everything | Layers the mirrored view draws (HDRP's Culling Mask): leave out small props to save draws |
| `roughReflections` | true | Builds the mip chain rough receivers read; off is a pure mirror, cheaper (HDRP's Rough Reflections) |
| `maxRoughness` | 0.5 | Receivers rougher than this ignore the probe and use reflection probes |

**1.2 How it renders.** Per viewing camera, each frame, for each visible planar probe that the tier allows (1.5):
- **A mirrored view.** The viewing camera is reflected in the plane. Its projection gets an **oblique near plane**
  (Lengyel 2005) on the mirror, moved down by `clipOffset`, so geometry behind the mirror is clipped by the projection
  itself.
  - No `clipPlane`, no material variant. Babylon's `MirrorTexture` clips through a scene clip plane, which adds a
    define to every material it draws.
  - The mirrored view flips the front-face winding, as `MirrorTexture` does.
  - The view is drawn as an **extra view in the camera's frame graph**, before the camera's own passes, not as a render
    target drawn outside the graph. It reuses the render-texture camera path (0109): the same object renderer, its own
    selection (0542 §3, at its resolution, with `lodBias` +1).
- **A reduced pass plan** (`planPlanarView`, `render/passPlan.ts`). It keeps:
  - the render pass with the opaque, cutout, sky, transmissive and transparent queues (0779);
  - shadows through the forward lookups (0782 §5 lists other-size targets);
  - clustered local lights (0783 §1, other-size targets) and GI through the clipmaps' forward lookup (0784 §8);
  - reflection probes, and distance and height fog in the material (no froxel apply).

  It has none of these: geometry pass, SSAO, contact shadows, SSR, SSGI, traced passes, subsurface, DBuffer decals
  (§6), volumetric apply, upscaler, post. The oblique projection breaks every pass that rebuilds view position from
  depth, so the plan leaves them all out.
- **Antialiasing:** 4× MSAA where the tier is High or Ultra, none below. The view has no history to accumulate.
- **Target:** `rgba16float`, pre-exposed with the viewing camera's exposure (0707), sized as 1.5 says.
- **Mips** (`roughReflections`): a mip chain built by a separable Gaussian per level, as Godot's SSR blur pyramid
  (`effects/screen_space_reflection_*`). No GGX convolution: receivers pick a mip from roughness and their distance to
  the plane (1.3).
- **No recursion.** In the mirrored view, a receiver of the same or another planar probe reads reflection probes.

**1.3 Receivers.** A surface takes a planar probe when:
- its draw's bounds meet the probe's slab (`size` × `influenceDepth`);
- its roughness is at most `maxRoughness`;
- its normal faces the probe's (dot > 0).

The planar texture is sampled where the reflected point projects in the mirrored view: the pixel's world position,
offset along the reflected ray by the normal's deviation from the plane normal (as water's ripples distort it). The
mip is `log2(1 + roughness² × distanceToPlane × k)`, with `k` from the mirrored view's pixel size.
- **Where the sample has no data** (off the view, or `far` exceeded), the receiver falls back to its probe, weighted by
  the distance to the view's edge.
- **Which surfaces:** every material that reads reflections. Opaque and cutout built-ins, graphs and models; water (a
  `planarReflection` input on the water target, 0664) and glass (0764), which are the main reason for the feature;
  transmissive surfaces.
- **The receiver plugin** (`babylon/planarReceiver.ts`) replaces the probe read at `pbrInjection.ts`'s
  `probeReflection` point. Only meshes inside a probe's slab get the plugin, chosen per mesh as `pickProbe` chooses a
  cube (`probes.ts`). One planar texture per draw; overlapping probes take the nearest plane.

**1.4 How it composes with the other reflection sources.** Per pixel, in order:

1. **Planar, where the pixel takes a probe (1.3).** It replaces SSR and 0784's traced reflections for that pixel.
   - The geometry pass marks receivers with a bit in the normal target's alpha (the bit field of 6.6).
   - SSR's resolve and 0784's ray classification (`gi/reflectionRays.ts`) skip marked pixels, as they skip pixels above
     `maxRoughnessToTrace`.
   - This differs from HDRP, which ranks SSR above planar. SSR and the field trace only see the screen and the coarse
     voxel field. The planar view is exact and complete, so a mirror stays a mirror when what it shows is off screen,
     and those pixels cost no rays.
2. **Traced reflections (0784 §7), or SSR (0687)**, by tier.
3. **Reflection probes** (normalised by world probes under 0784).
4. **The environment.**

Blended surfaces have no step 2 (0779 §4). For water and glass, planar is the reflection, added over alpha as 0778
adds probes.

**1.5 Cost controls and settings.**
- **Tier fields [API]:** `QualityTier.planarReflections` (most probes rendered per camera: Low 0, Medium 1, High 2,
  Ultra 4) and `QualityTier.planarResolution` (fraction of the internal size: Medium 0.25, High 0.5, Ultra 0.75). A
  stored tier reads 0, so projects look as they do; both migrate through `RENDERING_KEYS`.
- **Which probes render:** those whose rectangle is in the view and faces the camera, ranked by screen area × the
  share of their receivers' pixels (from last frame), largest first (`render/planarReflection.ts`, pure). The rest of
  the receivers fall back to probes.
- **Refresh:** `onEnable` and `onDemand` keep their texture until asked. `everyFrame` probes past the second render
  every other frame, alternating (their texture is a frame old).
- **The mirrored view's draws** go through 0781's GPU culling where that is built: the view is one more culling view,
  its frustum the oblique one.
- **Cost, estimated:** the night city's wet avenue at High (1707 × 960 internal; the view at 853 × 480, 4× MSAA):
  - GPU: about 25 % of the main opaque pass's pixels, plus a third of its vertices after the mask and LOD bias. About
    1.2–2 ms.
  - Render thread: one more view's draw submission. Up to 1.5 ms without 0781, about 0.3 ms with it.
  - Memory: 853 × 480 × 8 B × 1.33 = 4.4 MB a probe, plus 13 MB of MSAA colour and depth.
  - This is the costliest feature here. The tier caps the count, `cullingMask` and `far` cap the content, and spike S2
    measures it.
- **WebGL2:** the same path; it is one more view. MSAA render targets exist in WebGL2.

**1.6 Split.**
- **Renderer-neutral** (`render/planarReflection.ts`): mirror matrix, oblique projection, the slab test, mip from
  roughness, probe ranking.
- **Babylon:** `babylon/planarReflections.ts` (views, targets, mips) and `babylon/planarReceiver.ts`.
- `frameGraph.ts` adds the views; `passPlan.ts` gets `planPlanarView` and a `planar` pass kind.

### 2. Light cookies

**2.1 Fields [API]** on `Light`:
- `cookie`: an asset reference, a texture or a render texture (0109).
- `cookieSize` (Vector2, metres, default 10 × 10) and `cookieOffset` (Vector2): for directional lights only. HDRP's
  directional cookie is a tiled projection, for cloud shadows and foliage dapple.

Which lights take one:
- Spot and directional lights: a 2D texture.
- Point lights: a cube texture.
- Area lights: rectangle only, a 2D texture that the rectangle emits (Godot's textured area light, Babylon's
  `emissionTexture`).
- Ambient lights: none.

**2.2 One atlas** (`render/lights/cookieAtlas.ts`, the allocator, pure; `babylon/cookieAtlas.ts`, the GPU side):
- **Format and size:** one `rgba8unorm-srgb` texture with mips. 2048² by default; Ultra 4096²
  (`QualityTier.cookieAtlas` **[API]**: Low 1024, Medium and High 2048, Ultra 4096). HDRP's 2D Atlas Size and its
  R11G11B10 format. We take 8-bit sRGB: cookies are reflectances, not light, and it halves the bytes.
- **Layout:** power-of-two rectangles, as HDRP's power-of-two atlas, with a border of 4 texels so mips don't bleed.
  A cookie wider than 512 texels is scaled to 512. Mips stop at HDRP's "last valid mip", where a rectangle is 4 texels.
- **Point cookies** are octahedral maps in one square. Godot uses dual-paraboloid halves (`:669-728`). Octahedral
  needs one rectangle, not two, and spreads texels more evenly.
- **Area cookies** get a prefiltered mip chain: a Gaussian per level, which LTC's filtered fetch needs (Heitz 2016 §6,
  Godot's `fetch_ltc_filtered_texture_with_form_factor`).
- **Uploads:** when a cookie loads, it is drawn into its rectangle (a cube is drawn as octahedral), then the
  rectangle's mips are built. A render-texture cookie is copied each frame its texture changed.
- **Full atlas:** the least recently visible cookie is evicted, and the renderer warns once.
- **Memory:** 2048² with mips is 22 MB; 4096² is 89 MB.

**2.3 Projection** (`render/lights/cookies.ts`, pure, with a KSL twin):
- **Spot:** through the cone's projection, Godot's `splane` (`:909-935`).
- **Point:** octahedral on the light-space direction.
- **Directional:** world position projected on the light's plane, divided by `cookieSize`, plus `cookieOffset`,
  wrapped. The atlas rectangle repeats by wrapping inside it (manual `fract`, so mips use the gradient of the
  unwrapped UV).
- **The value:** `rgb × a`, Godot's (`:726`). It multiplies the light's colour.
- **Composition:** with IES the two multiply. With shadows they multiply: a cookie never changes what casts a shadow.

**2.4 Consumers.** Every place a light's colour is evaluated multiplies by the cookie:

| Consumer | How |
|---|---|
| Forward light loop (0079, Babylon PBR): transparent, transmissive and water surfaces, other-size targets, WebGL2, the tiers without 0783 | A light with a cookie is a **scene light**, not a clustered one: the clustered container can't carry per-light textures, so 0688 keeps IES spots out of it for the same reason. Its contribution is multiplied at `pbrInjection.ts`'s `lightShadow` point. The atlas is **one texture and sampler for every cookie light**, and the light's rectangle and matrix come from a uniform table indexed by light, written per draw as contact shadows' table is (`contactShadowMaterial.ts`). Babylon's `projectionTexture` is never set. The tier's **`cookieLights` [API]** caps forward cookie lights per camera, nearest first: Low 4, Medium 8, High 16, Ultra 32. A cookie light past the cap draws without its cookie, with a warning once. |
| 0783's light pre-pass (WebGPU, `manyLights`) | The light table row's cookie rectangle (0783 §2) is filled. The shade pass multiplies by the cookie (0783 §5). Sampling weights take the cookie's 4 × 4 mip at the pixel's direction, so dark parts of a cookie draw few samples. |
| 0782's virtual shadow maps | Unchanged: the cookie multiplies light, not visibility. |
| Volumetric fog | The fog's light loop (`fog.ts` packs the nearest point and spot lights, `volumetricFog.ts` lights the froxels) and 0783 §7's sampled froxels multiply by the cookie at the froxel's centre, at the mip whose texel matches the froxel's footprint, so beams take the cookie's shape. Godot doesn't; HDRP does. |
| 0784's voxel and hit lighting | The cookie at the voxel, coarse mip. |
| Lightmap baker (0690) | Not in this record: a `baked` or `mixed` light bakes without its cookie, with a warning in the bake log (open question). |

- **Area lights:** the forward path uses Babylon's `emissionTexture`, pointed at an atlas view, if spike S3 shows it
  can sample a sub-rectangle with the filtered lookup. Otherwise our area plugin (§3) does the textured fetch, ported
  from Godot's `area_lights_inc.glsl:96-133`.
- **Cost:** one filtered tap per cookie light per pixel. Atlas building is per load. Forward cookie lights lose
  clustering, so the cap matters.
- **WebGL2:** identical, forward path.

### 3. Disc and tube area lights

**3.1 Fields [API].** `Light.areaShape: "rectangle" | "disc" | "tube"`, default `rectangle`. The existing `width` and
`height` give the size:
- **Rectangle:** as now.
- **Disc:** an ellipse with axes `width` and `height` (a disc when equal) facing +Z, one-sided like the rectangle.
- **Tube:** a capsule along the node's X, `width` long and `height` in diameter. It emits all around; HDRP's tube has
  length only.

HDRP renders discs only in bakes. We render all three in real time, because Heitz and Hill 2017 give discs and lines
the same LTC treatment as polygons.

**3.2 Shading** (`render/lights/areaShapes.ts`, KSL with a JavaScript mirror, tested against numeric integration of
GGX and Lambert over each shape):
- **Rectangle:** unchanged. It is Babylon's LTC, with tables from `areaLightTables.ts`.
- **Disc:** Heitz and Hill 2017's disk method.
  - The ellipse is transformed by the LTC's inverse matrix into another ellipse.
  - Its form factor is evaluated as an equivalent sphere cap, with the horizon handled by the sphere form-factor table
    they publish. If Babylon's `LTC2` table lacks that term (spike S3), the build bakes a 64² table from their
    formula into `ltc/`, beside Babylon's file.
- **Tube:** Heitz and Hill 2017's line integral, in closed form against the transformed cosine. The width is
  approximated as a cylinder: the line's integral times the diameter projected on the view, which they give for thin
  cylinders. The caps are added as two discs only where the tube is wider than a tenth of its length.
- **Babylon side.** Every area light stays a Babylon `RectAreaLight`, so it keeps its light slot, uniform block and
  the tier's `areaLights` cap. The light's shape goes in a per-light uniform. A new point in Babylon's area evaluation,
  `areaLighting` in `pbrInjection.ts`, replaces the rectangle's result when the shape isn't a rectangle. The branch is
  on a uniform, so there is no define and no variant per shape.
- **Fog:** a froxel lights from a disc or tube as from a point at its centre with the shape's power (cosine-weighted
  for the disc, isotropic for the tube). Godot evaluates LTC diffuse in fog (`volumetric_fog_process.glsl:660`), but a
  froxel is too coarse to show the difference.

**3.3 In 0783's sampler.**
- **Light grid test:**
  - Disc: the front half-space and its bounding sphere.
  - Tube: its capsule.
- **Sample points:**
  - Disc: concentric map (Shirley and Chiu 1997). The 2 × 2 visibility bitmask (0783 p. 28–29) maps to the disc's
    quadrants.
  - Tube: a point on the segment and a random angle on its circle. The bitmask maps to four lengthwise quarters.
- **Shading:** the LTC integral times the visible share, as 0783 §5 does for rectangles. Discs and tubes get soft
  traced shadows there, as rectangles do.

**3.4 The lightmap baker** (`native/lightbake/crates/lb-core/src/scene.rs`, `trace.rs`) gains disc and tube emitters,
area-sampled as its rectangles are (`sceneInputs.ts:115` maps the shape).

**3.5 Cost.** A disc costs about a rectangle (the same matrix and one table read, no polygon clipping). A tube costs
about 60 % of one. WebGL2 runs the same code.

### 4. Lens flares, film grain and Panini projection

**4.1 Placement.** Following HDRP's execution order (17.4), at output resolution, after 0780's upscaler:

> upscale → exposure → DoF → motion blur → **Panini** → **lens flares (data-driven)** → bloom (+ **screen-space lens
> flare**, written into bloom) → chromatic aberration → finish (… tone map, **film grain**, sRGB) → FXAA

- **Panini runs after the upscaler, and after DoF and motion blur.** The upscaler's history, its velocity, and the
  depth and velocity guides DoF and motion blur read (0780 §1.6) are all in the rectilinear projection. Warping before
  them would make the motion vectors wrong. Running at output resolution also means the warp resamples the
  reconstructed image, not the internal one.
- **Flares draw after Panini**, so a flare's position goes through the same warp (4.3).
- **Grain runs in the finish pass, after tone mapping.** Grain is a property of the display image, and the upscaler
  would smear it if it came earlier.

New pass kinds: `panini`, `lensFlareOcclusion`, `lensFlare` and `sslf` (`render/passPlan.ts`).

**4.2 Lens flares, data-driven (HDRP's Lens Flare (SRP)).**
- **Asset [API]:** `*.lensflare.json` (new asset kind `lensflare`; `scene/lensFlare.ts` parses and writes it). It is a
  list of elements:
  - `type`: `image` (a texture), `circle`, `polygon` (sides, roundness) or `ring`
  - `tint`, `intensity`, `scale`, `aspect`, `rotation`, `autoRotate`
  - `position`: along the axis from the light through the screen centre; 0 at the light, 1 at the centre, 2 mirrored
  - `count` with `spread` and `distribution` (`uniform`, `random` with a seed, or `curve`)
  - `edgeFalloff` for procedural shapes
  - `modulateByLightColor`

  Procedural shapes are signed-distance fields in the shader, so they need no textures.
- **Component [API]:** `LensFlare` (`engine.LensFlare`), on a node, usually a light:
  - `flare` (the asset), `intensity`, `scale`
  - `attenuationByLightShape` (a spot seen from behind gives none)
  - `distanceFade` (metres to start and end), `scaleByDistance`, `screenEdgeFade` (fraction)
  - `occlusion`: `enabled`, `radius` (metres), `samples` (default 16), `offset` (metres toward the camera)
  - `allowOffScreen`

  HDRP's curves are a start and end pair here. Animation curves (0611) can drive them at run time.
- **Occlusion on the GPU** (`babylon/lensFlareOcclusion.ts`). After the render pass, one small pass, one texel per
  flare (at most 64 flares per camera) in an `r16float` row texture:
  - It projects `samples` points of a disk of `radius` around the light, moved `offset` toward the camera.
  - It tests them against the geometry pass's depth at internal resolution, and multiplies by the froxel transmittance
    where volumetric fog runs, so fog dims a flare.
  - Off-screen samples count as visible when `allowOffScreen` is on, otherwise as hidden.
  - The value is blended with last frame's over about 0.1 s, so flares don't pop.
  - There is no CPU readback: the flare draw reads the texel in its vertex shader and collapses its quads when the
    value is 0.
  - Blended surfaces don't occlude, as in HDRP, whose test reads depth only.
- **Brightness.** An element's colour is `tint × intensity × occlusion × fades`, times the light's colour when
  `modulateByLightColor` is on. It is scaled by `min(1, the light's exposed luminance at its position)` (pre-exposed,
  0707), so a dim light doesn't flare and no flare is brighter than authored.
  - Lights are in physical units (0686), so the sun's raw value would be thousands. HDRP's flares aren't physically
    based either.
- **Drawing** (`babylon/lensFlarePass.ts`): one instanced draw of quads per camera, additive into the HDR image before
  bloom, so flares bloom. Positions go through Panini's forward map (4.4) when Panini is on. The sun's flare (a
  directional light) sits at infinity along the light.
- **Cost:** occlusion is 64 × 16 depth reads, nothing to measure. The draw is fill-bound: about 0.05–0.3 ms at 1440p
  for a dozen large ghosts.

**4.3 Screen-space lens flare (HDRP's).**
- **Fields [API]** on `PostProcessing`:
  - `screenSpaceLensFlare` (Boolean), `sslfIntensity`, `sslfTint`
  - `sslfRegular`, `sslfReversed`, `sslfWarped` (multipliers, 1)
  - `sslfStreaks` (multiplier, 1), `sslfStreakLength` (0.5), `sslfStreakAngle` (0°), `sslfStreakThreshold` (0.25)
  - `sslfChromaticAberration` (0–1)
  - Advanced settings keep HDRP's defaults inside the effect (bloom mip bias 1, start 1.25, scale 1.5, one sample) and
    aren't fields.
- **The pass** (`babylon/screenSpaceLensFlare.ts`, inside bloom's chain, `bloomPass.ts`): it reads bloom's mip at
  bias 1 (0722's chain).
  - Ghosts: the image flipped through the centre, at Chapman's sample positions.
  - Halo: warped.
  - Streaks: a separable blur along the angle at quarter resolution.
  - Chromatic aberration: three offset reads.
  - It writes into a quarter-resolution target that the finish pass adds with bloom, as HDRP writes into bloom.
- **Tier [API]:** `QualityTier.screenSpaceLensFlare: boolean`: Low and Medium false, High and Ultra true. It takes
  part only where the camera asks and bloom runs.
- **Cost:** about 0.15 ms at 1440p output (quarter resolution, 4–8 taps a pixel).

**4.4 Panini projection** (HDRP's; Sharpless 2010).
- **Fields [API]** on `PostProcessing`: `panini` (Boolean), `paniniDistance` (0–1, default 1, the strength),
  `paniniCropToFit` (0–1, default 1).
- **Maths** (`render/panini.ts`, pure, tested):
  - Inverse map from a screen point to the rectilinear point, from the camera's horizontal field of view and the
    distance `d`. This is the paper's cylindrical stereographic form.
  - Forward map, for flares.
  - Crop scale: how much the warp shrinks the edges, so `cropToFit` 1 fills the screen.
- **The pass** (`babylon/paniniPass.ts`): one full-screen pass at output resolution. A Catmull-Rom read of the input
  at the inverse-mapped point, so the centre, which is magnified by up to the crop scale, doesn't go soft as it would
  with bilinear.
- **It is skipped when `paniniDistance` is 0, or below a 60° horizontal field of view,** where the effect is under a
  pixel at 1080p.
- **Cost:** about 0.1 ms at 1440p.
- **Interaction with dynamic resolution:** none; it runs on the output.

**4.5 Film grain** (HDRP's).
- **Fields [API]** on `PostProcessing`:
  - `filmGrain`: `off`, `fine`, `medium`, `large` or `custom`
  - `filmGrainTexture` (custom; a tileable greyscale texture)
  - `filmGrainIntensity` (0–1, 0.3)
  - `filmGrainResponse` (0–1, 0.8)
- **The grain** (`render/filmGrain.ts`, KSL):
  - **Built-in grain:** procedural value noise hashed per frame, at three sizes (1, 1.5 and 2.5 output pixels at
    1080p, scaled with output height so 4K looks the same). It needs no texture assets.
  - **Custom grain:** the texture, tiled at 1:1 with a random offset per frame.
  - **Added in the finish pass after tone mapping, before sRGB encoding:**
    `c += c × (grain − 0.5) × 2 × intensity × lerp(1, 1 − √luma, response)`, so bright areas get less (HDRP's
    Response).
  - **Determinism:** grain is seeded from the frame index, and the test captures freeze it with the frame clock.
- **Cost:** a few ALU per output pixel, inside an existing pass.

### 5. Diffusion profiles

**5.1 The asset [API].** `*.diffusion.json` (asset kind `diffusion`; `scene/diffusionProfile.ts`), HDRP's fields:

| Field | Default (skin) | Use |
|---|---|---|
| `scatteringColor` | `#d1593a` | Per-channel shape (0691's colour) |
| `multiplier` | 3 (mm) | Scattering distance scale (0691's `scatteringRadius`) |
| `worldScale` | 1 | Metres per world unit, for the profile only (HDRP's World Scale) |
| `ior` | 1.4 | Sets the dielectric F0 of materials using it, unless the material overrides `specularIntensity` |
| `texturingMode` | `postScatter` | `postScatter`: albedo only after the blur (sharp texture); `prePostScatter`: √albedo before and after (softer) |
| `diffuseShadingPower` | 1 | Exponent on N·L for strongly scattering surfaces |
| `borderColor` | black | What a sample landing on another profile contributes (HDRP's border attenuation colour; black occludes) |
| `transmission` | `thick` | `thick`: thickness from the shadow map where there is one, else the map; `thin`: thickness map only, for leaves and ears; `none` |
| `transmissionTint` | white | Tints transmitted light |
| `thicknessRange` | (0.2, 5) mm | What the thickness map's 0–1 means (HDRP's Thickness Remap) |

- **Specular lobes stay on the material** (`secondaryRoughness`, `lobeMix`, 0691). HDRP keeps them in the profile,
  but they don't touch the subsurface pass, and moving them would break every skin material for no visual gain.
- The engine ships three profiles in its built-in assets: `Skin` (0691's defaults), `Foliage` (thin transmission,
  short green scattering) and `Wax`.

**5.2 Materials [API].**
- **`skin`** gains `diffusionProfile` (an asset reference). Empty keeps the material's inline `scatteringColor` and
  `scatteringRadius`, as an anonymous profile, so every existing skin material renders as now. The inspector offers
  "Save as profile".
- **A new built-in shader, `subsurface`:** `lit` plus `diffusionProfile`, `subsurfaceMask` (a map and a 0–1 value),
  `thicknessMap` and `subsurfaceMode` (`scatter` or `transmission`; the latter is HDRP's Translucent material: profile
  transmission, no blur). For marble, wax, jade, leaves, ears and candles. It runs `MycoSkinPlugin`'s subsurface
  output and translucency, without the dual lobe.
- **Shader graphs:** a `subsurface` target with Diffusion Profile (an inline asset field), Subsurface Mask, Thickness
  and Mode. The `skin` target gains Diffusion Profile.
- The eye's sclera (0691) takes `diffusionProfile` too.

**5.3 Rendering.**
- **More profiles a frame.** The profile table (`render/subsurface.ts`, `SubsurfaceScene` replacing `SkinScene`) holds
  up to **16** (HDRP's 15 plus a default), up from 8.
  - The id stays in the diffuse target's alpha (`2 + id`): half floats hold whole numbers to 2048 exactly.
  - Past 16, the nearest profile is used, with the warning.
  - Each row holds: shape distances per channel × multiplier ÷ world scale, filter radius, border colour, texturing
    mode, transmission tint and thickness range.
- **Golubev's sampling.**
  - Sample count follows the projected filter radius in pixels: a pixel whose radius is under one pixel skips the
    blur (HDRP's Max Radius rule), and the tier's count (11/21/32) is the ceiling.
  - Samples are drawn by the widest channel's CDF, as now.
  - Distant characters and foliage then cost almost nothing.
- **Border:** a sample on another profile's pixel contributes `borderColor × its weight`, not nothing. A cheek against
  a sleeve doesn't brighten, and black keeps the current rule.
- **Texturing mode** applies at the composite. `prePostScatter` divides by `√albedo` at the split and multiplies by
  `√albedo` after.
- **Transmission:**
  - `thin` uses the thickness map remapped by `thicknessRange`, through Babylon's translucency.
  - `thick` adds shadow-map thickness where 0688's maps exist, 0691's "not built" item. Under 0782 it uses the virtual
    map's forward lookup depth, and otherwise the thickness map.
- **GI:** under 0784, `giDiffuse` joins the diffuse target with the direct light, so indirect light is blurred too.
  0691's "not built" note on lightmaps stays for the WebGL2 path.
- **The pass** keeps its place: internal resolution, before the upscaler, 0780.
- **The Penner fallback** (Low, WebGL2 without float targets) reads the profile's distances, as now.
- **Jimenez's separable filter stays rejected** (0691's alternative): the two passes show as a cross with wide
  profiles, and Golubev's adaptive count removes the cost argument. Godot uses it.
- **Cost:** with skin alone, as now. A forest of `subsurface` leaves in `transmission` mode costs no blur. In `scatter`
  mode, the blur's cost is its pixels, falling with distance by the radius rule: about 0.4 ms for a full screen of
  near marble at High.

### 6. Decals modify the surface before lighting (DBuffer)

**6.1 The choice: a DBuffer pre-pass, not clustered decals in the material shader.** Godot loops a cluster's decals in
every material's shader (`scene_forward_clustered.glsl:1539-1656`). HDRP and Unreal's forward renderer draw decals into
a DBuffer after the depth prepass, and materials read it. We take the DBuffer, for five reasons:

1. **Decal materials keep working.** 0395 lets a projector use any material asset or shader graph. Clustered decals
   are texture rectangles in an atlas; Godot's decals have no shader. A DBuffer decal is a draw, so its material can
   compute anything. Our edge fade's value noise (0775) is shader code.
2. **Cost doesn't multiply.** A clustered decal is evaluated by every material pixel in its cluster cell, and by every
   draw at that pixel: overdraw, and cells that are bigger than the decal. A DBuffer decal is evaluated once per
   covered pixel. The material reads one texel.
3. **We have the prepass it needs.** The geometry pass (0109, 0743) writes depth and normals before the opaque pass.
   Decals already need it for the scene depth.
4. **No cluster structure on every path.** Babylon's clustered container is private and lights-only (0783 §2), and
   0783's grid is WebGPU compute. Clustered decals would need a third cluster build, and one for WebGL2.
5. **The lighting passes see decals.** 0783's light pre-pass and 0784's gather shade from the geometry pass's normal
   and roughness, and SSR and SSAO read them. A resolve pass patches those targets (6.4), so a decal's normal map
   catches the sampled lights, its roughness changes the traced reflection, and its AO darkens GI. Clustered decals
   change the surface only inside the material's own shader, after those passes ran.

What clustered decals do better, we give up:
- **Transparent receivers.** HDRP keeps an atlas and clusters for "decals on transparent surfaces". Transparent
  surfaces don't receive 3D decals today (0395), and keep not receiving them.
- **One fewer pass.**

**6.2 The DBuffer** (`babylon/decalBuffer.ts`, at internal resolution, viewport-aware per 0780 §2.2). Four targets,
cleared per frame, HDRP's layout plus a tint plane:

| Target | Format | RGB | A |
|---|---|---|---|
| `db0` albedo | `rgba8unorm-srgb` | premultiplied decal albedo | remaining weight of the surface's albedo |
| `db1` normal | `rgba8unorm` | premultiplied world normal (× 0.5 + 0.5) | remaining weight of the surface's normal |
| `db2` mask | `rgba8unorm` | premultiplied metallic, AO, roughness | remaining weight of the surface's mask |
| `db3` tint | `rgba8unorm` | product of multiply decals' colours (cleared white) | unused |

- **Blending:**
  - `db0`–`db2` blend `ONE, ONE_MINUS_SRC_ALPHA` on colour and `ZERO, ONE_MINUS_SRC_ALPHA` on alpha, so stacked
    decals compose in draw order.
  - `db3` blends `DST_COLOR, ZERO`.
  - This needs per-target blend states. WebGPU has them in core. Babylon has `Material.alphaModes` per target
    (`material.pure.js:343-355`). On WebGL2 they need `OES_draw_buffers_indexed`.
  - **WebGL2 without the extension:** multiply decals put their tint's luminance into `db0`'s weight. They darken in
    grey, the renderer warns once, and `db3` isn't allocated.
- **A channel a decal doesn't affect** writes 0 with alpha 0 to that target, which leaves it unchanged. So the affects
  flags (6.5) need no write masks, which WebGL2 would also need the extension for.
- **The decal draw** is today's box (back faces, no depth test or write, thin instances, 0775's edge fade). It rebuilds
  the surface position from the geometry pass's view depth.
  - Its material is compiled in Babylon's geometry-rendering configuration (`MaterialHelperGeometryRendering`, as the
    subsurface split uses, 0691 as built). That configuration already makes a PBR or graph material write albedo,
    normal and reflectivity to attachments. The decal plugin maps them to the DBuffer's premultiplied form and runs no
    lights.
  - Spike S1 confirms that the configuration and `alphaModes` work together in a frame-graph object renderer. The
    fallback is a raw pipeline, as 0782's raster.
- **Receivers.** The geometry pass writes a receive bit in the normal target's alpha (6.6). The decal draw discards
  pixels without it.

**6.3 Where it runs.** 0779 §2 gains a step **2a, decals**, after the geometry pass and before contact shadows, SSAO,
froxels, 0782's marking and projection, 0783's pre-pass and 0784's gather:

> 2. geometry pass → **2a. DBuffer decals, then the resolve** → 3. contact shadows, SSAO, froxels, light and GI pre-passes
> → 4. opaque pass (materials read the packed DBuffer) → **5. emissive decals** → 6. subsurface, SSR, volumetric apply …

HDRP's order is the same: DBuffer in the prepass stage, emissive decals after forward opaques and before subsurface
scattering.

**6.4 The resolve pass** (`babylon/decalBuffer.ts`, one full-screen pass, only on frames with a visible decal):
- **Patch:** it writes new versions of the geometry pass's normal, reflectivity (roughness, specular colour from
  metalness) and albedo targets (the last where the plan has it). The frame graph's later readers take the patched
  handles. Every screen pass and 0783 and 0784 see the decal for free.
- **Pack:** it writes the four planes into one **`rgba32uint`** texture:
  - word 0: albedo and its weight
  - word 1: tint and the normal's weight
  - word 2: the normal, octahedral 2 × 16 bits
  - word 3: metallic, AO, roughness and the mask's weight

  Materials load one texel with `textureLoad`/`texelFetch`, with no sampler.
  - **Why pack:** WebGPU's default is 16 sampled textures per stage, and the PBR material is already near it (0709,
    0713). Four more textures could break compiling. One is affordable.
  - `rgba32uint` is renderable in WebGL2 and WebGPU.
- **Without visible decals:** materials compiled with the read bind a 1 × 1 zero texel (weights 1, tint white). The
  read is compiled in whenever the World has the decals feature (0395's lazy feature), so toggling decals never
  recompiles.

**6.5 What the material does with it** (`babylon/decalSurface.ts`, a plugin at `pbrInjection.ts`'s `albedoBlock` and
`reflectivity` points, plus a new `surfaceNormal` point after the normal map):
- `albedo = albedo × tint × w₀ + A`
- `N = normalize(N × w₁ + Nd)`
- `(metallic, AO, roughness) = (…) × w₂ + Md`

These are Godot's mixes (`:1614`, `:1628`, `:1638-1640`), in premultiplied form. Then the surface is lit as usual, so a
decal takes:
- shadows (0395's open shadow question is gone)
- SSAO and contact shadows
- 0783's sampled lights
- GI, SSR and traced reflections
- fog

It is lit once, with the surface, not a second time over it.
- **Who reads it:** opaque and cutout built-ins, graphs, models, terrain, skin, hair and the `subsurface` shader.
  Particles, water and the transmissive and transparent queues don't (no geometry-pass depth, 0779 §4).
- **Normal blend:** a lerp of world normals, Godot's. HDRP's surface-gradient blend is an open question.

**6.6 The geometry pass's flag bits.** The normal target's alpha (half float) carries flags as a small integer:
- bit 0: receives decals
- bit 1: planar receiver (1.4)

The bits are written by the geometry configuration from the draw's material and `MeshRenderer`. Spike S1 confirms that
the alpha is free in the configuration Babylon uses. The depth attachment is `depth32float` with no stencil, which
rules out the stencil.

**6.7 Settings [API].**
- **`DecalProjector`:**
  - `affectsAlbedo` (true), `affectsNormal` (true), `affectsMask` (true)
  - `normalBlend` (0–1, 1)
  - `blend` keeps `alpha | multiply | additive`, with new meanings:
    - `alpha`: the DBuffer, over the surface.
    - `multiply`: the DBuffer's tint plane; it darkens albedo before light, so lit and shadowed parts darken alike,
      as now.
    - `additive`: an **emissive decal** (6.8).
- **The built-in decal material** (empty `material`): gains `normalMap`, `maskMap` (glTF order: R occlusion,
  G roughness, B metallic), `roughness` (default 1, so posters stay matte as today) and `metallic` (0).
- **Material assets and graphs on projectors** feed their albedo and alpha, normal, metallic, roughness and AO
  outputs. A graph target `decal` adds per-output opacities (HDRP's Affect BaseColor, Normal, Metal, AO, Smoothness and
  Emission) and an Emission output.
- **`MeshRenderer.receiveDecals`** (Boolean, default true): 0395's open per-mesh opt-out, for characters, held props
  and vehicles.
- `drawDistance`, `fadeRange`, `angleFade`, `edgeFade` and `order` keep their meanings. `order` is the draw order
  inside the DBuffer.

**6.8 Emissive decals and the fog problem (audit #3).**
- **Alpha and multiply decals:** the surface's own fog (in-material distance and height fog, or the volumetric apply)
  covers them exactly, because they are part of the surface. The `applyFog = blend === "alpha"` rule
  (`decals.ts:410-413`) goes.
- **Additive decals and graph Emission outputs** draw at step 5, as 0779 moved decals:
  - The same box, adding emitted light with `ONE, ONE`, no lighting (HDRP's emissive decal pass).
  - Fog is only a factor:
    - Without volumetric fog: the material's fog multiplies by the fog's transmittance and adds no fog colour
      (`mycoFogTransmittanceOnly`, a define on the emissive decal copy).
    - With volumetric fog: step 5 is before the apply (step 6), so the apply attenuates the emission and adds
      in-scatter once.

  So an additive decal fades into fog like a lit sign, and no decal darkens fog.
- **WebGL2:** the same.

**6.9 2D decals stay as they are** (`Decal2D`, 0395: layered quads on sorting layers).

**6.10 Cost** (estimated, night city at High, 1707 × 960 internal, about 600 decals in view, a third of the screen
covered with an average overlap of 2):
- DBuffer draw: 1.1 M fragments × 4 targets × 4 B, plus a depth and normal read, no lighting: about 0.25 ms.
- Resolve: one full-screen pass reading 4 planes and 3 geometry targets and writing 4: about 0.15 ms.
- Material read: 16 B per opaque pixel: about 0.05 ms.
- Total: about 0.45 ms, against today's boxes, each fragment of which runs Babylon's full PBR and the light loop.
- Memory: 4 × 6.5 MB + 26 MB packed + 3 patched copies (up to 26 MB): about 80 MB at High. Allocated only while the
  World has decals.

### 7. Back-then-front double-sided transparency

- **Surface [API]:** ADR 0779's description gains `backThenFront: boolean` (default false), HDRP's "Back Then Front
  Rendering", for `transparent` and `transmissive` surfaces that are double-sided.
  - It is authored on built-in, graph, shader-asset and model materials, beside `blend` and `depthPrepass`, and
    resolved in `render/renderQueue.ts`.
- **Babylon:** `stampSurface` sets `separateCullingPass = true`, `backFaceCulling = false` and `twoSidedLighting =
  true`. Babylon draws the mesh's back faces, then its front faces, in one draw call (`mesh.pure.js:2254-2260`).
  - Sorting stays per object (0779 §5), and both halves draw where the object sorts. HDRP's back-face pass also draws
    each object's back faces just before its front faces.
  - The replayed draws carry it already (`drawStamps.ts:295`, `replayedDraws.ts:160`). A guard test pins that a
    replayed draw issues both halves.
- **With `depthPrepass`:** the prepass writes the front faces' depth, which would hide the back faces. So
  `backThenFront` is cleared at resolve when `depthPrepass` is on, with a warning once, and the inspector hides it.
- **Cost:** that mesh's draw twice (vertices twice, the overlap's fragments twice). WebGL2 runs the same.

### 8. What else changes

- **Pass plan** (`render/passPlan.ts`, one writer): pass kinds `planar`, `dbuffer`, `decalResolve`, `decalEmissive`,
  `lensFlareOcclusion`, `lensFlare`, `sslf` and `panini`, with their key rules:
  - planar view count and size, never which probes
  - DBuffer on or off and the tint plane
  - SSLF on or off
  - Panini on or off
- **Tier fields [API]** (`core/graphics.ts`, migrated through `RENDERING_KEYS`; a stored tier reads off or 0):

  | Field | Low | Medium | High | Ultra |
  |---|---|---|---|---|
  | `planarReflections` | 0 | 1 | 2 | 4 |
  | `planarResolution` | — | 0.25 | 0.5 | 0.75 |
  | `cookieAtlas` | 1024 | 2048 | 2048 | 4096 |
  | `cookieLights` | 4 | 8 | 16 | 32 |
  | `screenSpaceLensFlare` | false | false | true | true |

  The existing `areaLights` cap covers all three shapes. The existing `subsurface` sets the sample ceiling.
- **Warm-up (0698, 0769):**
  - Planar views, DBuffer and emissive decal copies, and the post passes join the warm-up list.
  - The DBuffer read is compiled into opaque materials once the decals feature loads, which recompiles them once at
    that load.
- **Debug views** (`renderPolicy.ts`, one writer): `dbufferAlbedo`, `dbufferNormal`, `dbufferMask`, `planarProbes`
  (each view's target), `cookieAtlas`, `lensFlareOcclusion`, and `subsurfaceProfiles` (the profile id map).
- **Night city (0780 Part 3):**
  - A planar probe on the wet avenue's shop windows and one mirror in the station 8 interior.
  - Cookies on the floodlight poles and fan-blade lights.
  - Tube lights in the signs.
  - Decal normals on the street.
  - The bench gains flags for each feature, so each one's cost is an A/B in the build log.

## Alternatives considered

- **Planar: Babylon's `MirrorTexture`.** It renders outside the frame graph, which 0075 found leaves the graph's state
  wrong, and it clips through `scene.clipPlane`, which compiles a variant of every material it draws. The frame-graph
  view with an oblique near plane has neither problem.
- **Planar: screen-space planar reflections** (Cichocki 2017; one compute pass projecting the screen into the
  mirror with 32-bit atomics, which core WebGPU has). About 0.3 ms, but it only reflects what is on screen: the same
  limit as SSR and 0784's screen trace, which we already have. Mirrors and water need what is off screen. It remains a
  candidate for a cheap "wet floor" mode; see Open questions.
- **Planar: rely on 0784's traced reflections.** Field hits are voxel-coarse (0784 §7: "wrong for mirrors").
- **Cookies: Babylon's `projectionTexture`.** One sampler per light, spot only, and it keeps the light out of the
  clustered container. That doesn't scale past a few lights, and it doesn't reach 0783 or the fog.
- **Cookies: dual-paraboloid point cookies (Godot).** Two rectangles and uneven texels; octahedral uses one and is
  what HDRP does.
- **Cookies: clustered cookie lights.** Babylon's container can't carry an atlas rectangle per light. On WebGPU, 0783
  makes it unnecessary for opaque surfaces; forward cookie lights are capped instead.
- **Area shapes: representative-point disc and tube** (Karis 2013). Cheaper, but energy and highlight shape are
  wrong at grazing angles and on rough surfaces. LTC matches the rectangle we already ship, and the cost difference is
  a few ALU.
- **Area shapes: tube as a chain of rectangles.** Several LTC polygon integrals; Heitz and Hill's line form is one.
- **Post: Panini before the upscaler**, at internal resolution, to save its pass. It breaks motion vectors and the
  history, as 4.1 says.
- **Post: film grain from HDRP-style texture presets.** Ten textures to ship and load. Procedural grain matches the
  look, and `custom` takes a texture.
- **Post: lens flare occlusion on the CPU** (HDRP's documentation describes random samples "the CPU uses"). It needs a
  depth readback, which stalls WebGPU or lags frames. The GPU pass needs none.
- **Subsurface: profiles inline on every material, as now.** It can't share a profile across a character's materials,
  and has no world scale or transmission mode. HDRP moved to assets for these reasons.
- **Subsurface: Jimenez's separable filter** (Godot's). See 5.3.
- **Decals: Godot's clustered decals in the material shader.** See 6.1: atlas-only materials, cost per material pixel
  and draw, a cluster build per path, and the lighting passes don't see them.
- **Decals: keep blended boxes, and fix fog per blend mode.** It fixes audit #3, but decals still can't change
  normals, roughness or AO, are lit twice, and take no shadows.
- **Decals: write straight into the geometry pass's targets** (Unreal's deferred decals, no DBuffer). Forward
  materials need the albedo and mask changes in their own shader, which the geometry pass doesn't hold. Unreal's
  forward renderer is DBuffer-only for this reason.
- **Back then front: a global back-face pass for all transparents, then the front faces.** Wrong between objects:
  one object's back faces would draw after another, nearer object's front faces. Per-object, as Babylon and HDRP do,
  keeps the sort.

## Consequences

**Positive**
- Mirrors, shop windows and water reflect what is off screen, and pixels that take a planar probe cost no traced rays.
- Lights get shapes and patterns: blinds, stained glass, signs as tubes, round softboxes. Cookies reach the sampled
  lights, the fog and GI, not only the forward loop.
- Decals change normals, roughness, metalness and AO, take shadows and every lighting pass, and are lit once, more
  cheaply than today. Audit #3 (fog) is fixed at its cause.
- Subsurface scattering works on more than skin, profiles are shared assets, and distant subsurface pixels stop
  costing samples.
- The post chain gains HDRP's lens effects in HDRP's order, at output resolution after the upscaler.
- Double-sided glass and foliage-card volumes can sort their own faces.

**Negative / costs**
- **Planar reflections are expensive:** one more view of the scene per probe (about 1.2–2 ms GPU and up to 1.5 ms of
  render thread each at High before 0781). The tier caps them, and Low has none.
- **Decals change look:**
  - Alpha decals were lit with roughness 1 and their own normal from depth. Now they take the surface's normal unless
    they affect it, and the built-in material's mask unless they don't.
  - Posters stay matte through the built-in default of roughness 1. Content that relied on decals ignoring shadows
    changes.
  - The tech demo's eave stains and posters need a capture review.
- **Decals cost memory:** about 80 MB at High while decals exist. The opaque materials compile one more texture
  read once the decals feature loads.
- **Multiply decals darken in grey** on WebGL2 devices without `OES_draw_buffers_indexed`.
- **Forward cookie lights aren't clustered.** On the forward path, scenes with many cookie lights hit the cap; on
  WebGPU at High and up, 0783 removes it for opaque surfaces.
- **Public API grows:**
  - Components: `PlanarReflectionProbe`, `LensFlare`.
  - Asset kinds: `lensflare`, `diffusion`.
  - Shaders: `subsurface`, plus the graph targets `subsurface` and `decal`.
  - Fields on `Light`, `PostProcessing`, `DecalProjector`, `MeshRenderer` and the surface description.
  - Five tier fields.
- **More passes to keep viewport-aware:** DBuffer, resolve, flare occlusion (0780 §2.2).

## Deprecates

- **0395's alpha and multiply decals as lit, blended boxes over the image:** replaced by the DBuffer. The box draw
  remains as the DBuffer's and the emissive pass's draw.
- **`decals.ts`'s fog rule** (`applyFog = blend === "alpha"`): removed.
- **0691's eight-profile table:** replaced by sixteen, and by profile assets. Inline `scatteringColor` and
  `scatteringRadius` stay as the anonymous profile; they are not removed.
- **0779's open questions on decals and back-then-front:** answered. Audit findings #3 and #12 are closed by this
  record's build.
- Nothing is removed from the public API.

## Open questions

- **Baked cookies.** Should the lightmap baker (0690) project cookies? HDRP offers it. It needs the atlas, or the
  cookie texture, in the Rust baker.
- **Decal layers.** HDRP has eight decal layers, and Godot has a mask per decal against the instance's layers. We
  have one receive bit. More bits fit in the flags, but each layer costs a test per decal pixel.
- **Surface-gradient normal blending** for decals (HDRP's additive normal blending), instead of the lerp.
- **Decals on transparent surfaces**, through clustered decals in an atlas (HDRP's "Maximum Clustered Decals on
  Screen"). Glass and water would take them.
- **Decals in planar views.** The oblique projection breaks the DBuffer's position rebuild. The planar view could
  reconstruct from a linear depth target instead.
- **A cheap wet-floor mode:** screen-space planar reflections (Cichocki 2017) for tiers that can't afford a mirrored
  view.
- **Panini and resolution.** The crop magnifies the centre by up to the crop scale. Should the upscaler's output be
  enlarged by that factor while Panini is on?
- **Lens flare occlusion by blended surfaces** (glass, smoke): HDRP ignores them, and so do we.

## References

- HDRP documentation, docs.unity3d.com, `com.unity.render-pipelines.high-definition`:
  - Planar Reflection Probe (17.0)
  - HDRP Asset (17.0): Decals, Cookies, Reflections, Lights
  - Understand execution order (17.4)
  - Light component (17.2), `HDLightTypeAndShape` (12.1 API)
  - Diffusion Profile (15.0), `DiffusionProfileSettings` (17.1 API)
  - Screen Space Lens Flare reference (17.1)
  - Lens Flare (SRP) component reference (Unity 6 manual)
  - Film Grain (17.0)
  - Panini Projection (15.0; Crop to Fit in 7.1)
- Unreal Engine documentation (dev.epicgames.com): Forward Shading Renderer; Decal Materials.
- Godot 4 (MIT), `master` at `06540d0`, `servers/rendering/renderer_rd/`:
  - `shaders/forward_clustered/scene_forward_clustered.glsl:1539-1656` (decals)
  - `shaders/decal_data_inc.glsl:1-17`
  - `cluster_builder_rd.h:152-157`, `renderer_scene_render_rd.cpp:1798-1822`
  - `shaders/scene_forward_lights_inc.glsl:669-728` (omni projector), `:909-935` (spot projector), `:957-1230` (area
    lights)
  - `shaders/area_lights_inc.glsl:13-133` (textured LTC fetch), `:261-392` (LTC evaluation)
  - `storage_rd/light_storage.cpp:264-290`, `:1128-1146`
  - `shaders/environment/volumetric_fog_process.glsl:660`
  - `shaders/effects/subsurface_scattering.glsl:10-27`
- Papers: Heitz et al. 2016 (LTC); Heitz and Hill 2017 (line and disk LTC); Lengyel 2005 (oblique frustum); Sharpless
  et al. 2010 (Pannini); Christensen and Burley 2015; Golubev 2018; Jimenez et al. 2015; Chapman 2013; Cichocki 2017;
  Shirley and Chiu 1997.
- Babylon.js 9.32.0:
  - `Materials/Textures/mirrorTexture.pure.js`
  - `Lights/rectAreaLight.pure.js` (`emissionTexture`)
  - `Lights/spotLight.pure.js` (`projectionTexture`)
  - `Lights/Clustered/clusteredLightContainer.pure.js:85`
  - `Materials/material.pure.js:343-355` (`alphaModes`)
  - `Meshes/mesh.pure.js:2254-2260` (`separateCullingPass`)
- Engine:
  - `render/babylon/decals.ts`, `render/decals.ts`
  - `render/babylon/areaLightTables.ts`, `render/babylon/ltc/`
  - `render/subsurface.ts`, `render/babylon/subsurfacePasses.ts`, `subsurfaceShaders.ts`, `skinMaterial.ts`
  - `render/babylon/postChain.ts`, `render/passPlan.ts`, `render/postEffects.ts`
  - `render/babylon/probes.ts`, `render/babylon/water.ts`, `render/babylon/pbrInjection.ts`,
    `render/babylon/geometryPasses.ts`
  - `render/components.ts`, `core/graphics.ts`

## Build plan

**Needs:**
- 0779 wave 2 (decal step 5, the scene copy).
- 0780 wave 2 (the upscaler in the plan, viewport-aware passes, output-size post).

0783 and 0784 integration is a later wave that waits for their writers. Every other wave depends on 0779 and 0780
alone, so M7 can run alongside M4–M6.

**Wave 0: spikes** (parallel, in `spikes/`, nothing in `src/`; numbers to the build log):
- **S1, DBuffer on Babylon:** in a frame-graph object renderer:
  - the geometry configuration writing four targets with per-target `alphaModes`, on WebGPU and on WebGL2 with and
    without `OES_draw_buffers_indexed`;
  - the normal target's alpha free for flags;
  - the PBR fragment shader's sampled-texture count with the packed read, against the 16 limit;
  - the resolve's cost.
- **S2, the planar view:**
  - an oblique projection through `freezeProjectionMatrix` with the winding flip in the object renderer;
  - GPU and render-thread ms on the night city's wet avenue at 0.25, 0.5 and 0.75 scale, with and without 4× MSAA.
- **S3, LTC shapes:** whether Babylon's `LTC2` table carries the sphere form factor; disc and tube against a numeric
  reference; whether `emissionTexture` can sample an atlas rectangle.
- **S4, post:** flare occlusion and draw cost at 1440p output, SSLF at quarter and half resolution, Panini with
  Catmull-Rom against bilinear captures.
- **Gate G0:** the coordinator corrects 1.5's and 6.10's costs and the tier table, and picks S1's and S3's fallbacks.

**Contracts** (the lead commits these before wave 1, each with its unit test):

| File | Contract |
|---|---|
| `render/planarReflection.ts` | `PlanarView`, `mirrorMatrix`, `obliqueProjection`, `takesProbe`, `planarMip`, `rankProbes` signatures |
| `render/lights/cookies.ts`, `render/lights/cookieAtlas.ts` | `CookieRect`, projections per type, `CookieAtlas` (`place`, `evict`, `rectOf`) |
| `render/lights/areaShapes.ts` | `AreaShape`, KSL function names, `samplePoint` signature for 0783 |
| `render/lensFlare.ts`, `scene/lensFlare.ts` | Element and asset types, parse and write signatures |
| `render/panini.ts`, `render/filmGrain.ts` | Map signatures, presets |
| `render/subsurface.ts` | `DiffusionProfile` row type, `SUBSURFACE_MAX_PROFILES = 16`, `SubsurfaceScene` signature |
| `scene/diffusionProfile.ts` | Asset type, parse and write |
| `render/decals.ts` | `DecalLook` gains `affects`, `normalMap`, `maskMap`; `DBUFFER_LAYOUT` and the pack format |
| `render/renderQueue.ts` | `Surface.backThenFront` (default false), the resolve rule with `depthPrepass` |
| `render/passPlan.ts` | The eight pass kinds and `planPlanarView` (types; bodies in W2) |
| `core/graphics.ts` | The five tier fields' types |

**Wave 1: renderer-neutral pieces** (parallel; no file shared):

| Task | Files | Model |
|---|---|---|
| T1 Planar maths: mirror, Lengyel's oblique projection, slab test, mip, ranking | `render/planarReflection.ts`, test | **Small** |
| T2 Cookie atlas allocator: power-of-two rectangles, borders, eviction | `render/lights/cookieAtlas.ts`, test | Large |
| T3 Cookie projections and octahedral maps, KSL with mirror | `render/lights/cookies.ts`, test | **Small** |
| T4 Disc and tube LTC, KSL with mirror, tested against numeric integrals | `render/lights/areaShapes.ts`, test | Lead |
| T5 Lens flare asset: format, parser, writer, defaults | `scene/lensFlare.ts`, `render/lensFlare.ts`, tests | **Small** |
| T6 Panini maps and crop scale | `render/panini.ts`, test | **Small** |
| T7 Film grain presets, response, KSL | `render/filmGrain.ts`, test | **Small** |
| T8 Diffusion profile asset and table rows | `scene/diffusionProfile.ts`, `render/subsurface.ts`, tests | Large |
| T9 DBuffer pack and unpack, KSL with mirror | `render/decals.ts` (layout), `render/decalPacking.ts`, test | **Small** |
| T10 Tier fields, parsing, migration, tier inspector | `core/graphics.ts` (one writer), tier inspector | **Small** |
| T11 Components and fields, inspector text: `PlanarReflectionProbe`, `LensFlare`, `Light` and `PostProcessing` fields | `render/components.ts` (one writer) | **Small** |
| T12 `MeshRenderer.receiveDecals` | `render/meshRenderer.ts` (one writer) | **Small** |
| T13 Back-then-front: the surface field, `stampSurface`, every source's field, inspector | `render/renderQueue.ts`, `babylon/queues.ts`, `scene/material.ts`, `scene/shaderGraph.ts`, `scene/shaderAsset.ts`, `scene/models.ts`, the material inspector | **Small** |
| T14 Disc and tube emitters in the baker | `native/lightbake/crates/lb-core/src/scene.rs`, `trace.rs`, `plugins/lightmaps/editor/sceneInputs.ts` | Large |

**Wave 2: the forward renderer** (parallel; each Babylon file has one writer):

| Task | Files | Model |
|---|---|---|
| W2-A DBuffer decals (lead) | `babylon/decals.ts`, `babylon/decalBuffer.ts`, `babylon/decalSurface.ts`, `plugins/decals/runtime/*`, decal inspector | Lead |
| W2-B Cookies and area shapes, forward | `babylon/cookieAtlas.ts`, `babylon/cookieLights.ts`, `babylon/areaLightShapes.ts`, `babylon/lighting.ts` (one writer), `babylon/contactShadowMaterial.ts` (the cookie multiply beside the `lightShadow` code), `babylon/fog.ts`, `babylon/volumetricFog.ts` | Lead |
| W2-C Planar reflections | `babylon/planarReflections.ts`, `babylon/planarReceiver.ts`, `babylon/water.ts`, the water graph target in `shaderGraph/compile.ts` (one writer, W2-E waits) | Lead |
| W2-D Post: Panini, flares, SSLF, grain | `babylon/paniniPass.ts`, `babylon/lensFlarePass.ts`, `babylon/lensFlareOcclusion.ts`, `babylon/screenSpaceLensFlare.ts`, `babylon/bloomPass.ts`, `babylon/finishShader.ts`, `babylon/postChain.ts` (one writer), `render/postEffects.ts` | Large, with T-leaves: occlusion pass and finish grain **Small** |
| W2-E Diffusion profiles | `babylon/subsurfacePasses.ts`, `babylon/subsurfaceShaders.ts`, `babylon/skinMaterial.ts`, `babylon/subsurfaceMaterial.ts` (new), `babylon/builtinMaterials.ts`, `shaderGraph/compile.ts` (after W2-C), the skin and subsurface inspectors | Large |
| W2-F Frame integration (lead) | `babylon/frameGraph.ts`, `render/passPlan.ts` (bodies), `babylon/geometryPasses.ts` (flag bits, patched handles), `babylon/pbrInjection.ts` (`surfaceNormal`, `areaLighting` points) | Lead |
| W2-G Editor: probe gizmo, flare and profile asset editors, Create menu entries | `src/editor/…` new files, `editor/sceneTools.ts` | **Small** |

W2-F lands its points and the plan first, at the start of the wave; the others build against the contracts and wire
into W2-F's plan in their last commit.

**Wave 3: the WebGPU systems** (after 0783's wave 3 and 0784's wave 5; parallel):

| Task | Files | Model |
|---|---|---|
| T20 Cookies in the light table, the shade pass, sampling weights | `manyLights/lightTable.ts`, `manyLights/lightEval.ts`, `babylon/manyLightsFeed.ts` (0783's files, after its writers) | Large |
| T21 Disc and tube in 0783's grid and sampler | `manyLights/lightGrid.ts`, `manyLights/sampling.ts` | Large |
| T22 Cookies in froxels (sampled and forward) | `manyLights/volume.ts`, `babylon/froxelPasses.ts` | Large |
| T23 Cookies in voxel and hit lighting | `gi/hitLighting.ts` | **Small** |
| T24 Planar pixels skip traced and SSR rays | `gi/reflectionRays.ts`, `babylon/ssrShaders.ts` | **Small** |
| T25 Planar views as 0781 culling views; 0782 forward lookups in planar views | `babylon/meshBatches.ts` (or 0781's view list), `babylon/planarReflections.ts` | Large |

**Wave 4: finish (coordinator):**
- Warm-up entries and debug views (`renderPolicy.ts`, one writer).
- Night-city content and bench flags.
- Tech-demo capture review of the decals.
- E2e captures, run once on the merged result:
  - a mirror and a window
  - a cookie spot, point and directional light, and a cookie in fog
  - disc and tube highlights
  - DBuffer decal normals and fog
  - flares occluded, Panini, grain frozen
  - a subsurface marble and leaf
  - back-then-front glass
- Implementation status, and the amendments in 0395, 0688, 0691 and 0779.

**Hotspots (one writer each):** `frameGraph.ts`, `passPlan.ts`, `core/graphics.ts`, `render/components.ts`,
`render/meshRenderer.ts`, `render/renderQueue.ts`, `pbrInjection.ts`, `lighting.ts`, `geometryPasses.ts`,
`postChain.ts`, `shaderGraph/compile.ts`, `builtinMaterials.ts`, `renderPolicy.ts`, `contactShadowMaterial.ts`.
- **Shared with 0780–0784:**
  - `frameGraph.ts`, `passPlan.ts`, `core/graphics.ts`, `renderPolicy.ts` (all of them)
  - `render/renderQueue.ts` (0779, 0780)
  - `postChain.ts`, `geometryPasses.ts`, `shaderGraph/compile.ts`, `builtinMaterials.ts` (0780)
  - `pbrInjection.ts`, `lighting.ts`, `contactShadowMaterial.ts` (0782, 0783, 0784)
  - `render/components.ts` (0783, 0784)
  - `render/meshRenderer.ts` (0784)

  M7's edits to them wait until those records' writers have merged, and the build log names the writer of each.
- **Owned by 0783 and 0784, extended here only in wave 3:** `manyLights/*`, `gi/*`.

**Small-model tasks** are those whose contract fixes the answer: T1, T3, T5, T6, T7, T9, T10, T11, T12, T13, T23,
T24, W2-G, and W2-D's occlusion and grain leaves. The LTC shapes, the DBuffer and frame integration, cookies on the
forward path, planar views and the profile pass stay with leads or large models.

**Guards:**
- `render/planarReflection.ts`, `render/lights/*`, `render/lensFlare.ts`, `render/panini.ts`, `render/filmGrain.ts`
  and `render/decalPacking.ts` import no Babylon (the `babylonImports` guard).
- A guard test pins that no material sets Babylon's `projectionTexture` or `clipPlane`.

## As built: wave-2 leftovers, T23 and T24

Built without a GPU: kernel decisions are KSL rules tested as JavaScript (both languages' text checked, WGSL and GLSL
validated with naga where a module is standalone), wiring tested on NullEngine.

- **T24, planar pixels skip traced and SSR rays.** `render/geometryFlags.ts`'s `GEOMETRY_FLAG_RULES`
  (`mycoPlanarReceiverPixel`, bit 1 of the normal target's alpha); `gi/reflectionRays.ts`'s `giReflectionTraces` takes a
  `planar` argument; GI reads the flag per pixel (`GiPixel.planar`). SSR's trace and combiner keep the surface's colour
  on a planar pixel (`babylon/ssrShaders.ts`, `notPlanar`).
- **T23, cookies in voxel and hit lighting.** The row maths moved to `render/lights/cookieRows.ts` (renderer-neutral);
  GI's light record carries a cookie row (`GI_LIGHT.WORDS` 36) and its params the sun's (`GI_PARAMS.SUN_COOKIE`); the
  voxel light reads the atlas at the voxel's footprint (`giCookieVoxelLookup`). The atlas is bound to the voxel-light
  group.
- **Transmittance-only fog for additive decals (§6.8):** `mycoFogTransmitOnly` in `heightFog.ts`, the define
  `MYCO_FOG_TRANSMITTANCE_ONLY`, set by `setFogTransmittanceOnly` on additive decal materials.
- **The replayed-draw both-halves guard (§7):** `tests/replayedBackThenFront.test.ts` pins that a back-then-front draw
  is never replayed and issues both halves every frame.
- **Area-light cookies (§2.2, §2.4).** A rectangle's cookie is placed with the `area` projection (clamped border) and
  a prefiltered chain: each level the binomial [1 3 3 1] / 8 of the one before. Babylon's `emissionTexture` can't
  read an atlas rectangle, so the forward cookie statement does the textured fetch itself (`AREA_COOKIE_LOOKUP`,
  Heitz and Hill 2016 §6): per lobe (diffuse at the identity, specular at LTC1's matrix), the rectangle's point nearest
  the shading point in the lobe's frame and the footprint `distance / √area`, read at that level. The fog and GI read
  an area row (kind 4) as the cookie's mean (its last level at the centre).
- **Cube cookies (§2.1, §2.2).** The `cookie` field takes 2D textures, so a point light's cube comes laid out in one
  image, told apart by aspect ratio as Unity's importer does: 6 : 1 and 1 : 6 strips, 4 : 3 and 3 : 4 crosses (the
  vertical cross's −Z turned), anything else an equirectangular panorama. Each face is read as seen from inside, +Y up,
  and drawn into the octahedral square, which is twice a face (decoded in whole faces, at most 512 a face).
- **Planar Gaussian (§1.2)** is applied at the read, not built into the chain: the atlas keeps the GPU's box mips (a
  pass can't sample one level of the texture it renders another of, on WebGPU without a view per level, on WebGL2
  without a feedback loop), and receivers take four bilinear taps on the level under the one asked for, 0.75 of its
  texels off on each axis, which is the binomial kernel over its 4 × 4 texels (`mycoPlanarTap`). Four reads a
  receiver pixel instead of one.
- **The receiver share (§1.5)** is measured on the CPU each frame: the share of the probe's screen box its visible
  receivers' bounding boxes cover. It needs no read-back or pass, and it doesn't see occlusion. The planar visibility
  view and the `planarProbes` debug view aren't built.
- **The graph `decal` target (§6.7):** the lit ports (no vertex offset or refraction), Ambient Occlusion, and Base
  Color, Normal, Mask and Emission Opacity. Metal, AO and smoothness share the DBuffer mask plane's one weight, so they
  share one opacity (HDRP's three Affect toggles need per-channel weights the packed word 3 doesn't hold). In the DBuffer
  the opacities scale each plane's weight; an additive decal graph emits Emission × its opacity. An alpha decal's
  Emission (a second, emissive copy at step 5) isn't drawn yet.
- **Not built:** render-texture cookies (a GPU copy into the rectangle and its levels each frame the texture changed:
  the atlas would need rendering per level, clamped to the slot); thick transmission from shadow-map thickness (a
  per-light depth read at `lightShadow`, WGSL only: WebGL2's comparison samplers can't read depth); the alpha decal's
  emissive copy; the planar visibility and `planarProbes` views.

## As built: wave 3, the leftovers and wave 4's content

Built without a GPU, the same way as wave 2: kernel decisions in KSL tested as JavaScript, WGSL checked with naga,
wiring on NullEngine or a fake WebGPU device. This section updates the "Not built" list above: render-texture cookies
and the alpha decal's emissive copy are now built, and the planar views have menu entries only.

- **T20, cookies with many lights.** A point or spot light's atlas rectangle is packed into one light-table word
  (`manyLights/layout.ts`' `LIGHT.COOKIE`, `COOKIE_PACKED`: x and y, with log₂ sides 4–512). Its cookie axes go in
  the half-axes a point or spot light doesn't use. `manyLights/lightEval.ts`' `LIGHT_COOKIES`
  (`mlCookieLookupAt`, `mlAreaCookieAt`, `mlCookieCoarse`) calls the forward path's own `mycoCookieLookup` and
  `mycoAreaCookieLookup`, so a cookie lands on the same texel whichever path lights the pixel. Sampling weighs a light
  by its cookie's last level, the coarse mean around the direction, so the dark parts of a cookie draw few samples.
  Shade multiplies the cookie in. The atlas adds a texture and a sampler (`ManyLights.setCookieAtlas`) and no
  storage buffer: sampling stays at 8, shade at 5. The container can't carry a cookie, so a point or spot light with a
  cookie stays a scene light and is fed to the pass as well (`manyLightsFeed.ts`). Opaque draws with the pass compile
  that light's forward body out (`MYCO_ML_FED0` … `MYCO_ML_FED7`, `manyLightsMaterial.ts`). Blended draws keep it,
  with its forward cookie. A fed cookie light past the cookie cap still gets its rectangle in the pass.
- **T21, disc and tube lights in the grid and the sampler**, were already built by ADR 0783 T23. Nothing was added.
- **T22, cookies in the froxels.** The many-lights volume variants read the cookie at the froxel's footprint (its
  step at that depth, clamped to 1/8–8 times). The forward froxel media loop reads the scene lights' cookie rows
  (`froxelPasses.ts`). KSL gains `KTEXLOD`, a texture read at an explicit level, for compute kernels.
- **T25, planar views.** Each planar probe's mirrored camera is a view of its own (`planar:<id>:<k>`): selected and
  culled by `viewVisibility.ts`, GPU culling views included (`PlanarFramePasses.views`). The ADR 0782 forward lookups
  needed no change in a planar view. The probe's lodBias +1 (§1.3) isn't applied to the view yet.
- **Planar debug views.** `DebugView` gains `planarVisibility` and `planarProbes`. The editor's Draw modes menu lists
  them ("Planar reflection culling", "Planar reflection probes"), always disabled with "Planar reflection views aren't
  drawn yet." Picking one through the API keeps the view at "none".
- **Render-texture cookies (§2.1), WebGPU only.** A cookie path that names a render texture is copied into its atlas
  slot on the GPU once a frame, every level. There is one raw render pass per level onto that level's view, with the
  viewport on the level's texels wholly inside the slot (`cookieTexels.ts`' `cookieLevelRange`). The copy's maths
  (`lights/cookieCopy.ts`, KSL `COOKIE_COPY`) is the same projection as the CPU path (`cookieLevels`): area, spot,
  repeating directional, or a point light's cube from a strip, a cross or a panorama, into the octahedral square. It
  is tested against the CPU path to within 3 bytes. The pass lives in `babylon/cookieCopy.ts`. The copy reads the
  texture as it was the frame before. Each level is a box filter of up to 4 × 4 taps from the source, not the area
  light's binomial chain. A render texture without mips aliases at coarse levels. On WebGL2 the light draws without
  its cookie, with one warning.
- **The alpha decal's emissive copy (§6.8).** A compiled decal graph reports `decal.emits` when its Emission is wired
  or not black and its Emission Opacity is wired or above 0. An alpha decal whose graph emits draws a second box at
  step 5 with the same buffers, blended additively, with transmittance-only fog (`babylon/decals.ts`). This is decided
  at compile time: an inline Emission that is black when the graph compiles isn't drawn, even if it changes at runtime.
- **Warm-up (ADR 0698).** The many-lights pipelines (every trace variant, the request kernel and the volume variants)
  were already compiled up front (`manyLights/create.ts`). The material variants these features add (cookies, fed
  lights, planar receivers, decal looks) warm through the existing pass draws. The warm set has no decal, planar probe
  or cookie items, so a decal or planar probe that first appears mid-play still compiles then.
- **The night city (§8).** Planar probes on four shop windows and a mirror (**Planar Probes**). A grille cookie on the
  floodlights. Eight turning fan-blade cookies on spot lights (**Fan Lights**, `FanLight.ts`). 24 tube lights by the
  signs (**Sign Tubes**). 24 manhole decals with colour and normal (**Street Decals**). The bench flags `planar=`,
  `cookies=`, `tubes=` and `decals=` (`on` or `off`) turn each off for an A/B. The flags go into the report, and
  `compare.mjs` refuses to compare runs whose flags differ.
- **Still to check on a GPU:** cluster draws in mirrored views; the cookie footprint and sampling weights in the
  many-lights pass; the planar GPU cull; the render-texture copy (the encoder at sync time, row order, sRGB detection);
  the emissive copy's look; and the night city's tube lights and planar content.

## As built: thick transmission from shadow-map thickness (render leftovers 2)

- **The rules** (`render/thickTransmission.ts`, KSL tested as JavaScript): the thickness between a pixel and the
  shadow map's nearest surface toward the light, for a perspective map (the depth back-projected along the light's
  ray, any of Babylon's depth conventions), an orthographic one (depth difference × units per depth) and a point light's
  distance metric (Jimenez et al. 2010, "Real-Time Realistic Skin Translucency"; Unity HDRP's thick-object mode).
- **The wiring** (`babylon/skinMaterial.ts`, `MYCO_SSS_THICK`): a diffusion profile whose transmission is `thick`, with
  translucency on and WebGPU, adds `skinThickTransmissionPerLight()` first at the `lightShadow` point (before the
  cookie, VSM, cloud and many-lights statements). Per light it reads the map's depth (a cascade's layer, a spot's or
  the sun's 2D map, a point's distance cube; under `MYCO_VSM_DIRECT` the sun's virtual map, `vsm/receiver.ts`'
  `mycoVsmSunDepths`), adds Babylon's transmitted lighting at that thickness, scaled by the clouds' shadow for the sun,
  and zeroes the light's thin transmission. WebGL2 keeps thin transmission (its comparison samplers can't read depth).
  WGSL validated with naga (ten variants).
- **Not built:** local lights' virtual maps (their thickness is thin), a GLSL path, a point light's depth cube without
  the distance metric, Poisson-filtered 2D maps on WebGL-style samplers; cookies and contact shadows don't shade the
  thick transmission.

**Check on GPU:** an ear and fingers against the sun, a spot and a point light (light through thin parts, none through
the head); the thickness's sign and scale per map kind; cascade seams.

## As built: render finish (debug views, planar LOD, warm set, thick transmission on WebGL2 and local virtual maps)

- **Planar debug views (T25).** `planarVisibility` and `planarProbes` now draw, like the GI and many-lights views:
  WebGPU only, on the scene view's camera, after the frame (`babylon/planarDebugView.ts`; the slot data and vertex
  packing are renderer-neutral in `render/planarDebug.ts`). Each probe the camera ranks has an outline of its mirror,
  coloured by slot. `planarProbes` also fills the mirror with the slot's atlas rectangle (a checker where nothing was
  drawn, Reinhard then gamma 2.2). `planarVisibility` adds the world box of every mesh the slot's cull kept. The feature
  gives the data through `PlanarFramePasses.debug` (the kept list comes from `FrameGraphPlanarCullTask.kept`). The views
  aren't offered on WebGL2 or on a tier with `planarReflections` 0; the Draw Mode menu gives the reason
  (`EditorViewport.planarViewsUnavailable`). The overlay has no depth test. Vertices are packed into a kept buffer, so
  nothing is allocated per frame.
- **Planar views select coarser LODs (§1.2, lodBias +1).** `VisibilityView.levelOffset`: a view draws that many levels
  coarser than its screen height picks, clamped to the last level and never culling. Each planar view sets 1
  (`PLANAR_LEVEL_OFFSET`), as UE's planar reflections bias LOD down for the mirrored pass. The tier's `lodFirstLevel`
  stays a floor and isn't added to the offset.
- **Warm set (ADR 0698).** `WarmSet.decals` holds the saved data of each distinct `engine.DecalProjector` in the scene,
  its prefabs and the files it names. The scene reads no decal fields: the Decals plugin turns the data into looks.
  `WarmSet.planar` records whether the content has an `engine.PlanarReflectionProbe`, and live content sets it too
  (`liveWarmContent`, for probes made in `start()`). The plugin's spec `warms` when the content has decals, so a
  warm-up loads it. It warms one hidden decal per look: a 1 mm box just past the near plane with zero opacity, through
  `DecalHost.createBatch`. That draws a DBuffer decal's, a graph decal's and an additive decal's pipelines. The batch is
  handed over again until its look loads, so an alpha graph decal's emissive copy is made and drawn too. While a
  warm-up draws content with a planar probe, the renderer keeps the planar receivers on
  (`warmPlanarReceivers`; they read the placeholder, so nothing shows). The first time per tier it warms everything
  again (`PipelineReadiness.planarReceiversRun`), like the subsurface and hair prepass re-warms. This follows UE's PSO
  precaching of the permutations a level's content selects. **Not covered:** the mirrored views' own pipelines (front
  face flipped), and decals a script spawns that no projector in a file names. Recorded warm files don't list decals.
- **Thick transmission on WebGL2 (§5.3).** `skinThickTransmissionPerLight("glsl", ubo)` runs at the same point. It
  reads Babylon's depth metric (`shadowMapVertexMetric`: `(±clip z + depthValues.x) / depthValues.y`), which is affine
  along the light's ray:
  - a cascade's or a plain directional map's thickness is the metric difference × `depthValues.y` over the light
    matrix's z gradient along the light, with the sign of `USE_REVERSE_DEPTHBUFFER`;
  - a spot's map uses the perspective rule with w 1, starting from the light's own metric;
  - a point light's cube reads the distance metric, as in WGSL.

  The maps it reads are PCSS maps (`depthTexture{X}`, the colour target holding the metric) and cubes. **PCF maps stay
  thin on WebGL2.** Babylon binds them only as `sampler2DShadow`/`sampler2DArrayShadow`, the depth attachment with
  its compare mode on. In WebGL2 the compare mode is texture state, and sampling such a texture through a non-shadow
  sampler is undefined (OpenGL ES 3.0.6 §3.8.16). The colour target that holds the metric isn't bound for PCF. Binding
  it costs a texture unit per shadowed light, in skin materials that are already near WebGL2's 16. The engine's 2D maps
  are PCF, or PCSS on tiers with soft shadows, so WebGL2 gets shadow-map thickness only where shadows are soft.
- **Local lights' virtual maps (§5.3, ADR 0782).** `vsm/receiver.ts`' `mycoVsmLocalDepths(record, …)` returns a spot
  or point light's map depth at the nearest texel of the first mip from the footprint's that has a page. It returns
  the light's and the pixel's clip z and w, divided by the pixel's w, which leaves `mycoThickPerspective` unchanged.
  The skin plugin binds each of the mesh's first eight lights' forward record (`mycoThickRecords0/1`,
  `VsmMaterialState.forwardLight`), because the virtual shadows' slot uniforms hold mask slots when the mask fits. The
  sun's virtual map now gives thickness whether the draw reads the mask or the lookup: before, only the lookup did,
  which left opaque skin in the main view thin. WGSL validated with naga (12 variants). The GLSL statement was
  validated with naga's GLSL front end (Vulkan GLSL 450 with separate samplers, 12 variants, uniform buffers on and
  off). That approximates WebGL2's GLSL ES 3.00; it doesn't stand in for compiling ES 3.00.

**Check on a GPU (laptop):** both planar debug views (outline on the mirror, the atlas fill's orientation, kept boxes
after a render-origin rebase); a planar view's coarser LOD; that no pipeline compiles on the first frame a decal or
planar probe shows after a load (the variant report); thick transmission on WebGL2 with soft shadows (a PCSS sun and
spot) and with PCF (thin); and thick transmission from a spot and point light on virtual shadow maps, in the main view
and in a probe.
