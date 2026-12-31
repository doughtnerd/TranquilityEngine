// The PBR surface template's geometry outputs (ADR 0827, task C15; core-frame.md section 3, f1): the vertex stage for
// a static mesh instance and the fragment stage that writes the geometry pass's targets for a basic opaque or cutout
// material. The geometry pass (C7b, `render-core/src/passes/gbuffer.rs`) draws with it; the colour pass (F5,
// `colour.wgsl`) uses its vertex stage and its surface evaluation (below).
//
// THE ENCODINGS ARE BABYLON'S, so the core's targets and Babylon's can be compared (core-frame.md section 10.2 (i)).
// Babylon's geometry pass draws a material's own PBR shader in its geometry configuration
// (`src/engine/render/babylon/geometryPasses.ts`, `FrameGraphGeometryRendererTask`, its targets at lines 223 to 238), so
// the formulas below are those of Babylon 9.32.0's WGSL PBR shader (`node_modules/@babylonjs/core/ShadersWGSL/`), with
// the material values `src/engine/render/babylon/builtinMaterials.ts` and `enginePbr.ts` give a built-in material. Each
// encoding cites the file and the line of the shader text (the template string in the `.js` file) it follows; "pbr.vertex
// 160" means line 160 of `ShadersWGSL/pbr.vertex.js`'s shader text, "pbrBlockPrePass 77" the include
// `ShadersWGSL/ShadersInclude/pbrBlockPrePass.js`'s. Where a line here looks as if it could be simpler, it is that way
// there.
//
// | Location | Target (render-core `graph/names.rs`) | Format | Holds | Babylon |
// |---|---|---|---|---|
// | 0 | `gbuffer.view_depth` | r32float (r16float without float32-filterable) | view-space z | pbrBlockPrePass 65; prePassVertex 2 |
// | 1 | `gbuffer.normal` | rgba16float | view-space shading normal; alpha the geometry flags | pbrBlockPrePass 77; geometryFlags.ts |
// | 2 | `gbuffer.velocity` | rg16float (rgba16float on an upscaling camera) | linear motion, NDC / 2; blue the reactive value | pbrBlockPrePass 23-24; geometryFlags.ts |
// | 3 | `gbuffer.reflectivity` | rgba8unorm | F0 colour; alpha the microsurface (1 - roughness) | pbrBlockPrePass 88 |
// | 4 | `gbuffer.albedo` | rgba8unorm | diffuse albedo | pbrBlockPrePass 27 |
// | depth | `depth` | depth32float | the clip depth, written `@invariant` so the colour pass's less-or-equal test meets it | |
//
// The motion blur's own encoding (`gbuffer.blur_velocity`, pbrBlockPrePass 21: cube-rooted and biased) is not written
// here: it is motion blur's (D11b'). `writeGeometryInfo` (pbrBlockPrePass 2-6) is 1 for every draw of this template: it
// is 1 under ALPHATEST, and for an opaque surface it is `finalColor.a > ALPHATESTVALUE` with an alpha of 1
// (builtinMaterials.ts 163: `m.alpha` is 1 unless the surface blends), which is 1 for every cutoff below 1.
//
// VARIANTS are the defines `render_shader::geometry::GeometryVariant` gives (render-shader's composer resolves them):
//   NORMAL               the mesh has normals (vertex location 1)
//   UV                   the mesh has a UV set (vertex location 2)
//   CUTOUT               the material tests alpha (Babylon's ALPHATEST, the plain test at the cutoff)
//   TWO_SIDED            the material is drawn from both sides (TWOSIDEDLIGHTING: back faces' normals turn round)
//   BASE_COLOUR_MAP      a base colour texture (sRGB format: the hardware decodes)
//   NORMAL_MAP           a tangent-space normal map
//   METAL_ROUGHNESS_MAP  a metal-roughness texture (glTF's: roughness in green, metal in blue)
//   EMISSIVE_MAP         an emissive texture (sRGB format); read by the surface evaluation only, no geometry output
//   VERTEX_COLOR         the mesh's vertex colours (vertex location 3) multiply the base colour's rgb (the material's
//                        `surface_flags::VERTEX_COLOR`)
//   NORMAL_MAP_GREEN_DOWN the normal map's green points down (DirectX's; `surface_flags::NORMAL_MAP_GREEN_DOWN`)
// A map needs UV, and the green-down convention a normal map (the variant drops one without). A variant that does not
// read a binding does not declare it, so one pipeline layout serves every variant. Each texture has its own sampler
// (the material's `sampler` column holds one choice a texture), bound after it.
//
// THE LIBRARY. A module that defines GEOMETRY_LIBRARY before it includes this one (`#define GEOMETRY_LIBRARY`, then
// `#include <geometry>`) gets the bindings, the vertex stage and `evaluate_surface` without the geometry fragment stage
// and its outputs: that is how the colour pass draws the same positions (so its less-or-equal depth test meets this
// pass's depth) and the same surface.
//
// The encodings' pure functions (`encode_*`, `surface_*`, `perturb_normal`, `world_normal`, `linear_velocity` ...) are
// each `let` statements and one `return` over their parameters, calling no other function of this file:
// `render-shader/tests/geometry_outputs.rs` evaluates them with naga's constant evaluator against oracles written in
// the test. Keep them so.
#ifdef KIND_HOOKS_CONTRACT
// (No kind defines KIND_HOOKS_CONTRACT: these lines document the hooks and never reach a composed text, so a variant
// with no kind keeps its bytes.)
//
// A KIND'S HOOKS (seam S0c; `render_shader::kind`). A kind (skinned meshes, terrain, crowds, clusters, impostors, static
// blocks with a crossfade) fills hooks with chunk files of its own and never edits this file. Each hook is a
// conditional on its define around an `#include` of its module and, where the hook is called, the call; a variant with
// no kind composes to the text it had before the hooks. What each chunk gives:
//   KIND_VERTEX_INPUTS  `kind/vertex_inputs`: members added at the end of `struct VertexIn`, the kind's vertex streams
//                       at `@location`s 8 to 15 (the built-in ones use 0 to 3; 4 to 7 are the mesh's own streams':
//                       the tangents at 4, the second UV set at 5, `passes/kinds/streams.rs`).
//   KIND_VERTEX         `kind/vertex`: module-scope declarations of the kind's vertex stage (bindings, helpers), among
//                       them `fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex` (THE VERTEX CONTRACT, below):
//                       what the kind hands this file about the vertex, once, before any slot.
//   KIND_VARYINGS       `kind/varyings`: ONLY members added at the end of `struct VertexOut`, at `@location`s from 13 on
//                       (8 is the crossfade's, FADE; 9 and 10 the second UV set's and the tangent's, 11 and 12 a
//                       shader's own: ruling R119).
//                       A kind that fills it fills KIND_VERTEX too, whose chunk declares
//                       `fn kind_varyings(in: VertexIn, instance: Instance, out: ptr<function, VertexOut>)`; `project`
//                       calls it last, after every built-in member is written from the slots' result. `in` and
//                       `instance` are the kind's own vertex (`in.position` and `in.normal` its `KindVertex`'s,
//                       `instance` its `world`, `prev_world` and `tags`). It writes the kind's own varyings; it may
//                       still give the vertex the position of `left_out()`.
//   KIND_COVERAGE       `kind/coverage`: declares `fn kind_keeps(in: VertexOut) -> bool`; `evaluate_surface` discards
//                       a pixel it does not keep (a coverage of the kind's own; the LOD crossfade is not a kind's: it
//                       is this template's FADE, which every kind has).
//   KIND_SURFACE        `kind/surface`: declares `fn kind_surface(in: VertexOut, front: bool, surface: ptr<function,
//                       Surface>)`, called at the end of `evaluate_surface`, just before `fragment.beforeLights`.
// (KIND_CASTER_VERTEX is the casters' hook: `caster.wgsl`.) A chunk may use this file's conditionals (`#ifdef NORMAL`).
//
// THE VERTEX CONTRACT (the vertex seam, CM3 wave 3; `layouts.md` section 18, "The vertex contract"; the casters' two
// templates hold the same struct word for word). A kind fills `KindVertex` once; under KIND_VERTEX this file reads it
// wherever it reads `instances[in.instance]` and the mesh's position, normal and tangent for a plain mesh, fills the
// slots' context from it, and writes every built-in varying from the slots' result.
//   - `kind_vertex` is called once, first in `project`. With `left_out` true `project` returns `left_out()` and runs
//     no slot. A member the kind does not write is 0 (`var kind: KindVertex;`).
//   - The mesh's attributes the struct has no member for are still written through the pointer, where the variant
//     declares them: `(*in).uv` (UV), `(*in).colour` (VERTEX_COLOR), `(*in).uv2` (UV2), the kind's own inputs.
//   - `kind_bound(in)` gives the struct of a vertex the bound instance places, as this file reads a plain mesh's: a
//     kind that changes a part of it starts there. A kind whose draws bind no tangent stream (it pulls its vertices)
//     writes `#define KIND_OWN_TANGENT` in its chunk: `VertexIn` then has no `tangent` at location 4 under TANGENT, and
//     the tangent is the struct's alone. One that binds no second UV stream writes `#define KIND_OWN_UV2` as well:
//     `VertexIn` then has no `uv2` at location 5 under UV2, and `kind_vertex` writes `kind_uv2`, which this file
//     declares and reads in its place.
//   - WHICH RESULT WINS is one place, in `project` straight after `slots_vertex` (ruling R132, kept by R134): a kind's
//     position, normal and motion win over a material's vertex code, which runs for its varyings. A displacement is
//     not applied. What the slots do to the UVs, the tangent and the own varyings is kept.
//   - THE HANDEDNESS of a range that is split (`vertex_plain`, `vertex_mirrored`) is tested on the kind's matrix,
//     after `kind_vertex`: the bound instance's is not the kind's.
//   - KIND_WORLD (the composer's, for a variant with vertex code whose kind fills a vertex hook): `kind_world()` is
//     the matrix of the vertex the slots are shown, for code that reads the matrix itself (a graph's
//     `mycoWorldMatrix`). This file declares it; a kind does not.
#endif
#ifdef SLOTS_CONTRACT
// (Nothing defines SLOTS_CONTRACT: these lines document the slots and never reach a composed text.)
//
// THE SLOTS (seam S0h; `render_shader::frame`, `render_shader::placed`; `layouts.md`, "Slots as placed"). A registered
// shader's or a plugin's code is placed at the `//@slot <name>` markers. The composer defines SLOTS for a variant whose
// key selects code, SLOTS_VERTEX when some of it is for a slot of the vertex context and SLOTS_SURFACE for the
// surface context; every marker but the two module-scope ones this file had before the seam, and all that copies a
// context in and out, is under those conditionals, so a variant with no code composes to the text it had without them.
//   The vertex slots (`slots_vertex`) see `vertex: VertexCtx`: `pos_local` and the mesh's `normal` and `uv` at
//   `vertex.position` (after the kind's `kind_vertex`), `pos_world` and the world normal from `vertex.world` on,
//   `prev_world` at `previousPosition`. What a slot writes is what the vertex stage goes on with.
//   The surface slots see `surface: SurfaceCtx`, copied from this file's `Surface` before the slot and back after
//   (`slots_surface`, `slots_keep`): `albedo` is the base colour until the reflectance is made and the diffuse albedo
//   from `reflectanceFactors` on; `roughness` is the material's times its texture's until then and the roughness
//   lighting reads after. The value slots change a `var` of this file: `cutoff`, `normal_alpha`, `velocity_blue`.
// A slot whose point no template has (the layers') has no marker: the composer refuses code for it by name. The lighting
// slots are the colour template's (`colour.wgsl`, "THE ORDER OF THE TERMS").
//
// THE CONTEXTS' SECOND HALF (task D3′, part A; rulings R119 to R121; `layouts.md`, "The contexts' second half"):
//   VertexCtx.uv2       the mesh's second UV set (variant UV2: vertex location 5, varying 9); `uv` without it.
//   VertexCtx.tangent   xyz the mesh's tangent in object space, w its handedness (variant TANGENT: vertex location 4);
//                       0 without it. Turned to world space after `vertex.end` (varying 10), as SurfaceCtx.tangent.
//   VertexCtx.own0/1    a shader's or plugin's own varyings, written at `vertex.end` or before, read as
//                       SurfaceCtx.own0/1 from `fragment.begin` on (varyings 11 and 12, declared under SLOTS_OWN, which
//                       the composer defines for code that names them: `render_shader::context::uses_own_varyings`).
//   VertexCtx.inst_st   the instance's lightmap rectangle, the record's `lightmap`; 0 for none.
//   view.time, view.size  the frame's seconds and the view's target in pixels (R120), declared for a variant with code;
//                       view.dither (the dither index) for one with code, FADE or ALPHA_HASHED.
// A kind's varyings are from location 13 on.
#endif
#ifdef VARIANTS_CONTRACT
// (Nothing defines VARIANTS_CONTRACT: these lines document the variants task D3′'s part B filled and never reach a
// composed text, so a variant without them keeps its bytes.)
//
//   TANGENT              the mesh has tangents (vertex location 4). A tangent-space normal map is then read in the
//                        mesh's own frame (`perturb_normal_mesh`: MikkTSpace's, the one bakers write maps for) and not
//                        in the derivatives'. Needs NORMAL for that: a mesh with tangents and no normals keeps the
//                        derivatives' frame.
//   NORMAL_MAP_OBJECT_SPACE  the normal map holds object-space normals (an HLOD proxy's atlas): no tangent frame; the
//                        texel is turned to the world as a vertex normal is (`object_space_normal`). Babylon's
//                        OBJECTSPACE_NORMALMAP (bumpFragment) likewise reads no strength. The instance's normal
//                        matrix rides varyings 13, 14 and 4 (the flags' place: they ride `object_x.w`), flat, so a
//                        kind with varyings of its own, or one that writes `flags`, cannot have it.
//   ALPHA_HASHED         with CUTOUT: the alpha is tested against a hashed threshold (Wyman and McGuire, "Hashed Alpha
//                        Testing", I3D 2017, the isotropic form; the engine's `render/hashedAlpha.ts`) centred on the
//                        cutoff: a pixel at the cutoff stays half the time, one of alpha 1 always, one of 0 never. The
//                        hash is of the object-space position (varying 15) on a grid about a pixel wide, so the noise
//                        stays on the surface as it moves. Both scene passes run the same text on the same varying: a
//                        colour pass that disagreed with the depth written here would leave a hole (its test is Equal).
// A variant has at most 15 varyings (a device's 16, less one for `front_facing`): with an object-space map the
// crossfade rides `object_y.w`, not a location of its own.
#endif

// ---------------------------------------------------------------------------------------------------------------------
// Bindings. Group 0: the view. Group 1: the material. Group 2: the instances.

// The view's values (C7b writes them from the view row, layout revision 8).
struct View {
    // `View.view_projection`: this frame's projection times view, depth 0 to 1, with this frame's jitter.
    view_projection: mat4x4f,
    // Revision 8's `prev_view_projection`: the previous frame's `view_projection`, with the previous frame's jitter.
    prev_view_projection: mat4x4f,
    // `View.view_matrix`: world (origin-relative) to view; left-handed, +Z forward.
    view: mat4x4f,
    // xy: this frame's jitter; zw: the previous frame's (`prev_jitter`). In NDC: the offset the projection's jitter adds
    // to x/w and y/w, as Babylon's TAA plugin adds `taa_jitter * w` to the clip position (taaMaterialManager.js 80;
    // temporalAA.ts 128-129: `2 * pixel / size`). Zero for a view drawn unjittered.
    jitter: vec4f,
    // xyz: the camera's position, origin-relative; w: Babylon's `vEyePosition.w`, -1 for a left-handed view that is
    // not a mirror (scene.pure.js 401-403). The colour pass reads xyz; a mesh without normals reads w.
    eye: vec4f,
#if defined(FADE) || defined(ALPHA_HASHED) || defined(SLOTS)
    // The crossfade's and the hashed alpha's dither index for this view this frame, 0 to 15
    // (`render_shader::geometry::dither_index`: it moves each frame only while a temporal resolve accumulates the
    // view's frames, and is 0 otherwise). The view's record holds it for every variant; a FADE or ALPHA_HASHED
    // variant declares it, and so does one with code (a slot may salt by it), where it is the place before `time`.
    dither: u32,
#endif
#ifdef SLOTS
    // A shader's view values (ruling R120), declared for a variant with code: the frame's time in seconds
    // (`FrameSettings.time`) and the view's target in pixels (its texture's size).
    time: f32,
    size: vec2f,
#endif
}

// A material's values (the host half, `frame/materialRows.ts`, writes them from layout revision 8's material columns).
struct Material {
    // rgb: the base colour, linear; a: its alpha (1 unless the surface blends).
    base_colour: vec4f,
    // rgb: the emissive colour, linear, times its intensity; w: 0.
    emissive: vec4f,
    // x: metal; y: roughness; z: the normal map's strength; w: the alpha cutoff (CUTOUT).
    surface: vec4f,
    // x: the reactive value (the upscaler's mask, geometryFlags.ts); y: the dielectric F0, 0.04 for Babylon's IOR of 1.5
    // times the material's F0 factor (the material's `f0_factor` column, Babylon's `metallicF0Factor`, the material's
    // specular intensity: builtinMaterials.ts 115; pbrBaseMaterial.pure.js 1653-1662); zw: the
    // cosine and sine of the UV rotation (the material's `uv_rotation` column, Babylon's `wAng`), both 0 for none
    // (`transform_uv`).
    extra: vec4f,
    // The UV transform of every texture (the material's `uv_transform` column): xy the scale, zw the offset, a zero
    // scale read as 1 (`transform_uv`).
    uv_transform: vec4f,
}

// One drawn instance (C7b packs them per draw, as the cascades' pass packs its worlds).
struct Instance {
    // `Drawable.world`: local to world, origin-relative.
    world: mat4x4f,
    // `Drawable.prev_world`: the previous frame's `world` (velocity).
    prev_world: mat4x4f,
    // x: the draw's geometry flags (`src/engine/render/geometryFlags.ts`: bit 0 receives decals, bit 1 planar receiver),
    // the mesh's through the material's mask. y: the instance's crossfade as a float's bits (`inst_fade`: its size the
    // progress in sixteenths, negative for the level coming in, 0 for none), read under FADE. z: the layers it is on,
    // which a light's and a probe's mask is met with. w: `LIT_*` bits.
    tags: vec4u,
    // The instance's rectangle of its lightmap: xy the scale, zw the offset; 0 for none.
    lightmap: vec4f,
}

// The layers of what no light passes over: a kind's whose rows name none.
const LIT_LAYERS_ALL: u32 = 0xffffffffu;
// Bits of `Instance.tags.w` (`render_shader::geometry::lit`): how the instance takes the light. The renderer takes
// shadows; it shows its lightmap alone (a debug view); its draw binds a lightmap that is there; that lightmap has
// directions. From `LIT_LIGHTMAP_SCALE_SHIFT` on, five bits: the power of two its lightmap's light is multiplied by.
const LIT_RECEIVES_SHADOWS: u32 = 1u;
const LIT_LIGHTMAP_ALONE: u32 = 2u;
const LIT_LIGHTMAP: u32 = 4u;
const LIT_LIGHTMAP_DIRECTIONS: u32 = 8u;
const LIT_LIGHTMAP_SCALE_SHIFT: u32 = 8u;

@group(0) @binding(0) var<uniform> view: View;

// Read by the vertex stage (the UV transform) and the fragment stage.
@group(1) @binding(0) var<uniform> material: Material;
#ifdef BASE_COLOUR_MAP
@group(1) @binding(1) var base_colour_texture: texture_2d<f32>;
@group(1) @binding(2) var base_colour_sampler: sampler;
#endif
#ifdef NORMAL_MAP
@group(1) @binding(3) var normal_texture: texture_2d<f32>;
@group(1) @binding(4) var normal_sampler: sampler;
#endif
#ifdef METAL_ROUGHNESS_MAP
@group(1) @binding(5) var metal_roughness_texture: texture_2d<f32>;
@group(1) @binding(6) var metal_roughness_sampler: sampler;
#endif
#ifdef EMISSIVE_MAP
@group(1) @binding(7) var emissive_texture: texture_2d<f32>;
@group(1) @binding(8) var emissive_sampler: sampler;
#endif
#ifdef LIGHTMAP
// A baked light's two textures (`lighting/lightmap.wgsl` says what they hold), in a draw's own slots 10 and 11.
@group(1) @binding(22) var lightmap_light: texture_2d<f32>;
@group(1) @binding(23) var lightmap_light_sampler: sampler;
@group(1) @binding(24) var lightmap_direction: texture_2d<f32>;
@group(1) @binding(25) var lightmap_direction_sampler: sampler;
#endif

@group(2) @binding(0) var<storage, read> instances: array<Instance>;

#ifdef SLOTS
#include <composer/contexts>
#endif
//@slot vertex.definitions
#ifdef KIND_VERTEX
// What a kind hands the templates about a vertex (the head's notes: THE VERTEX CONTRACT).
struct KindVertex {
    // Object space, after the pose or the pull: what `vertex.position` receives.
    position: vec3f,
    // Object space; read under NORMAL.
    normal: vec3f,
    // xyz the tangent in object space, w its handedness; w 0: none. Read under TANGENT, and by the slots.
    tangent: vec4f,
    // Object space, the frame before, before the slots.
    previous: vec3f,
    // Before the pose: what a hashed cutout hashes.
    rest: vec3f,
    // Local to world, origin-relative.
    world: mat4x4f,
    // The frame before's `world`.
    prev_world: mat4x4f,
    // As `Instance.tags`: x the geometry flags, y the crossfade's bits, z the layers, w the `LIT_*` bits.
    tags: vec4u,
    // As `Instance.lightmap`: the lightmap rectangle.
    lightmap: vec4f,
    // Nothing is drawn of this vertex's instance: the template returns its empty triangle.
    left_out: bool,
}

#include <kind/vertex>

#ifdef UV2
#ifdef KIND_OWN_UV2
// The second UV set of a kind that binds none (the head's notes: THE VERTEX CONTRACT), which `kind_vertex` writes.
var<private> kind_uv2: vec2f;

#endif
#endif
// The struct of a vertex the bound instance places: what this file reads for a plain mesh.
fn kind_bound(in: VertexIn) -> KindVertex {
    let instance = instances[in.instance];
    var kind: KindVertex;
    kind.position = in.position;
#ifdef NORMAL
    kind.normal = in.normal;
#endif
#ifdef TANGENT
#ifndef KIND_OWN_TANGENT
    kind.tangent = in.tangent;
#endif
#endif
    kind.previous = in.position;
    kind.rest = in.position;
    kind.world = instance.world;
    kind.prev_world = instance.prev_world;
    kind.tags = instance.tags;
    kind.lightmap = instance.lightmap;
    return kind;
}
#endif
#ifdef KIND_WORLD
// The matrix of the vertex the slots are shown (the head's notes on `kind_world()`), set by `project` before them.
var<private> kind_shown_world: mat4x4f;

fn kind_world() -> mat4x4f {
    return kind_shown_world;
}
#endif

// ---------------------------------------------------------------------------------------------------------------------
// The vertex stage.

struct VertexIn {
    @builtin(instance_index) instance: u32,
    @location(0) position: vec3f,
#ifdef NORMAL
    @location(1) normal: vec3f,
#endif
#ifdef UV
    @location(2) uv: vec2f,
#endif
#ifdef VERTEX_COLOR
    @location(3) colour: vec4f,
#endif
#ifdef TANGENT
#ifndef KIND_OWN_TANGENT
    // xyz the tangent, w its handedness (the `TANGENT` stream).
    @location(4) tangent: vec4f,
#endif
#endif
#ifdef UV2
#ifndef KIND_OWN_UV2
    @location(5) uv2: vec2f,
#endif
#endif
#ifdef KIND_VERTEX_INPUTS
#include <kind/vertex_inputs>
#endif
}

struct VertexOut {
    // `@invariant`: the colour pass computes the same position from the same inputs and tests less-or-equal against it.
    @builtin(position) @invariant position: vec4f,
    @location(0) world_position: vec3f,
    @location(1) view_z: f32,
#ifdef GEOMETRY_LIBRARY
    // The colour pass has no motion to write: what the lighting reads of the instance is in the clip positions' place.
    // x: its layers; y: its `LIT_*` bits.
    @location(2) @interpolate(flat) lit: vec2u,
#ifdef LIGHTMAP
    // Where the vertex is in the lightmap: the second UV set in the instance's rectangle.
    @location(3) lightmap: vec2f,
#endif
#else
    // This frame's and the previous frame's clip positions, each with its frame's jitter (pbr.vertex 144).
    @location(2) current: vec4f,
    @location(3) previous: vec4f,
#endif
#ifdef NORMAL_MAP_OBJECT_SPACE
    // The third column of the instance's normal matrix, in the flags' place (the flags ride `object_x.w`).
    @location(4) @interpolate(flat) object_z: vec3f,
#else
    @location(4) @interpolate(flat) flags: u32,
#endif
#ifdef NORMAL
    @location(5) normal: vec3f,
#endif
#ifdef UV
    // The UV after the material's transform (`transform_uv`): what every texture is read at.
    @location(6) uv: vec2f,
#endif
#ifdef VERTEX_COLOR
    @location(7) colour: vec4f,
#endif
#ifdef FADE
#ifndef NORMAL_MAP_OBJECT_SPACE
    // The instance's crossfade (`Instance.tags.y`).
    @location(8) @interpolate(flat) fade: f32,
#endif
#endif
#ifdef UV2
    // The second UV set as given (no material transform).
    @location(9) uv2: vec2f,
#endif
#ifdef TANGENT
    // The tangent in world space (unit length; 0 for a mesh's zero tangent) and its handedness.
    @location(10) tangent: vec4f,
#endif
#ifdef SLOTS_OWN
    // A shader's or plugin's own varyings (`VertexCtx.own0`, `own1`).
    @location(11) own0: vec4f,
    @location(12) own1: vec4f,
#endif
#ifdef NORMAL_MAP_OBJECT_SPACE
    // The instance's normal matrix (`object_frame`), its first two columns; `object_x.w` the draw's geometry flags as
    // a number (a small whole one, held exactly), `object_y.w` the instance's crossfade.
    @location(13) @interpolate(flat) object_x: vec4f,
    @location(14) @interpolate(flat) object_y: vec4f,
#endif
#ifdef ALPHA_HASHED
    // The object-space position the hashed threshold is made from: the kind's vertex, before any slot moves it.
    @location(15) hashed_position: vec3f,
#endif
#ifdef KIND_VARYINGS
#include <kind/varyings>
#endif
}

// The world normal of an instance: the matrix's cofactors (the cross products of its axes) times the normal, turned
// round where the matrix mirrors, made unit length. The cofactor matrix is the inverse transpose times the determinant,
// so this is the inverse transpose's direction for every matrix: a sheared one (a turned child of a stretched parent),
// and one with an axis of no scale, where the inverse does not exist and the normal is the flattened surface's. A
// normal nothing is left of (a face that kept no area) stays 0. Not Babylon's form (pbr.vertex 160, each axis divided
// by its squared length: the same for orthogonal axes, up to 62 degrees off under shear, not a number without scale;
// ruling R107). The casters' `world_normal` is this one word for word.
fn world_normal(world: mat4x4f, normal: vec3f) -> vec3f {
    let across = cross(world[1].xyz, world[2].xyz);
    let turned = mat3x3f(across, cross(world[2].xyz, world[0].xyz), cross(world[0].xyz, world[1].xyz)) * normal;
    let length2 = dot(turned, turned);
    let mirrors = dot(world[0].xyz, across) < 0.0;
    return select(turned, -turned, mirrors) * inverseSqrt(select(length2, 1.0, length2 == 0.0));
}

#ifdef TANGENT
// The world tangent of an instance (TANGENT): a tangent lies in the surface, so it moves with the matrix's axes (not
// their inverse transpose, as the normal does), made unit length; a zero tangent stays 0. w, the handedness, turns round
// where the matrix mirrors: the bitangent is `cross(normal, tangent) * w` of the world's two, and a cross product of
// mirrored vectors is the mirrored one negated.
fn world_tangent(world: mat4x4f, tangent: vec4f) -> vec4f {
    let axes = mat3x3f(world[0].xyz, world[1].xyz, world[2].xyz);
    let turned = axes * tangent.xyz;
    let length2 = dot(turned, turned);
    let mirrors = dot(axes[0], cross(axes[1], axes[2])) < 0.0;
    return vec4f(select(turned * inverseSqrt(length2), vec3f(0.0), length2 == 0.0), select(tangent.w, -tangent.w, mirrors));
}

#endif
#ifdef NORMAL_MAP_OBJECT_SPACE
// The normal matrix of an instance up to a scale: `world_normal`'s cofactors, turned round where the matrix mirrors.
// All three columns: under shear, or with an axis of no scale, the third does not follow from the other two.
fn object_frame(world: mat4x4f) -> mat3x3f {
    let across = cross(world[1].xyz, world[2].xyz);
    let side = select(1.0, -1.0, dot(world[0].xyz, across) < 0.0);
    return mat3x3f(across * side, cross(world[2].xyz, world[0].xyz) * side, cross(world[0].xyz, world[1].xyz) * side);
}

#endif
// The view-space depth the view depth target holds (prePassVertex 2: `vViewPos = (view * worldPos).xyz`, of which
// pbrBlockPrePass 65 writes z).
fn view_depth(view_matrix: mat4x4f, world_position: vec3f) -> f32 {
    return (view_matrix * vec4f(world_position, 1.0)).z;
}

// A clip position: a projection times view, times a local-to-world matrix, times the vertex (pbr.vertex 144, 153, 183).
fn clip_position(view_projection: mat4x4f, world: mat4x4f, position: vec3f) -> vec4f {
    return view_projection * (world * vec4f(position, 1.0));
}

// The UV a texture is read at: Babylon's texture matrix times the UV (samplerVertexImplementation 3: `(matrix *
// vec4f(uv, 1, 0)).xy`, made in the vertex stage), `transform` xy the scale and zw the offset, `turn` the cosine and
// sine of the rotation. With no rotation that is `getTextureMatrix`'s rows (texture.pure.js 482-487: `u * uScale +
// uOffset`, `v * vScale + vOffset`, no V flip); with one it is the matrix the engine's textures are given for a live
// transform (`babylon/liveTextureTransforms.ts`: `homogeneousRotationInUVTransform`, the rotation centre at 0;
// texture.pure.js 468-479: rotation about Z by `wAng`, then the scale, then the offset):
//   u' = uScale * (cos * u - sin * v) + uOffset,   v' = vScale * (sin * u + cos * v) + vOffset.
// The host writes the offsets for that order (`frame/materialRows.ts`, as `babylon/textureTransform.ts`'s `babylonUv`).
// A zero scale is read as 1 and a zero `turn` as no rotation (the columns' rule for a row the host has not given
// them); a rotation of 0 (`turn` (1, 0)) gives the unrotated UV exactly.
fn transform_uv(uv: vec2f, transform: vec4f, turn: vec2f) -> vec2f {
    let scale = select(transform.xy, vec2f(1.0), transform.xy == vec2f(0.0));
    let cs = select(turn, vec2f(1.0, 0.0), all(turn == vec2f(0.0)));
    let turned = vec2f(uv.x * cs.x - uv.y * cs.y, uv.x * cs.y + uv.y * cs.x);
    return turned * scale + transform.zw;
}

#ifdef SLOTS_VERTEX
// The vertex slots (the head's notes): the vertex `in` of `instance` as the slots leave it. `previous` is the previous
// frame's local position before the slots (the kind's, or the vertex's own): what `vertex.position` adds to the local
// position it adds to the previous one too, as Babylon's previous clip position is made from the updated position
// (pbr.vertex 183: `positionUpdated`), so a displacement that does not change over time gives no motion; one that
// does writes `prev_world` at `previousPosition`.
#ifdef KIND_VERTEX
// (Under a kind, `in` and `instance` are the kind's own: its vertex written into `in`, its matrices and tags as an
// instance record. `kind` gives what `in` has no member for: the tangent, the place before.)
fn slots_vertex(in: VertexIn, kind: KindVertex, instance: Instance) -> VertexCtx {
#else
fn slots_vertex(in: VertexIn, previous: vec3f, instance: Instance) -> VertexCtx {
#endif
    var vertex: VertexCtx;
    vertex.pos_local = in.position;
#ifdef NORMAL
    vertex.normal = in.normal;
#endif
#ifdef UV
    vertex.uv = in.uv;
#endif
    vertex.instance = in.instance;
#ifdef UV2
#ifdef KIND_OWN_UV2
    vertex.uv2 = kind_uv2;
#else
    vertex.uv2 = in.uv2;
#endif
#else
    vertex.uv2 = vertex.uv;
#endif
#ifdef KIND_VERTEX
    vertex.tangent = kind.tangent;
#else
#ifdef TANGENT
    vertex.tangent = in.tangent;
#endif
#endif
    vertex.inst_st = instance.lightmap;
    //@slot vertex.position
    vertex.pos_world = (instance.world * vec4f(vertex.pos_local, 1.0)).xyz;
#ifdef NORMAL
    vertex.normal = world_normal(instance.world, vertex.normal);
#endif
    //@slot vertex.world
    //@slot worldPosition
#ifdef KIND_VERTEX
    vertex.prev_world = (instance.prev_world * vec4f(kind.previous + (vertex.pos_local - in.position), 1.0)).xyz;
#else
    vertex.prev_world = (instance.prev_world * vec4f(vertex.pos_local, 1.0)).xyz;
#endif
    //@slot previousPosition
    //@slot vertex.end
    return vertex;
}

#endif
#ifdef KIND_VERTEX
// Which of a range's instances an entry point draws (`project`'s `side`): all of them, those whose matrix does not
// mirror, those whose matrix mirrors. The matrix is the kind's, so the test is here, after `kind_vertex`.
const SIDE_ALL: u32 = 0u;
const SIDE_PLAIN: u32 = 1u;
const SIDE_MIRRORED: u32 = 2u;

fn project(vertex: VertexIn, side: u32) -> VertexOut {
    var in = vertex;
    let kind = kind_vertex(&in);
    if (kind.left_out || (side != SIDE_ALL && (handedness(kind.world) < 0.0) != (side == SIDE_MIRRORED))) {
        return left_out();
    }
    // the kind's vertex in the places this file reads a plain mesh's
    in.position = kind.position;
#ifdef NORMAL
    in.normal = kind.normal;
#endif
    let instance = Instance(kind.world, kind.prev_world, kind.tags, kind.lightmap);
#else
fn project(in: VertexIn, instance: Instance) -> VertexOut {
#endif
    var out: VertexOut;
#ifdef KIND_WORLD
    kind_shown_world = instance.world;
#endif
#ifdef SLOTS_VERTEX
#ifdef KIND_VERTEX
    var slots = slots_vertex(in, kind, instance);
    // WHICH RESULT WINS (ruling R132, kept through wave 3 by R134): the kind's position, normal and motion, over
    // what a material's vertex code left of them. The code ran for its varyings; a displacement is not applied.
    // This is the one place: without these lines the slots' result is drawn.
    slots.pos_world = (kind.world * vec4f(kind.position, 1.0)).xyz;
#ifdef NORMAL
    slots.normal = world_normal(kind.world, kind.normal);
#endif
    slots.prev_world = (kind.prev_world * vec4f(kind.previous, 1.0)).xyz;
#else
    let slots = slots_vertex(in, in.position, instance);
#endif
    let world_position = vec4f(slots.pos_world, 1.0);
#else
    let world_position = instance.world * vec4f(in.position, 1.0);
#endif
    out.position = view.view_projection * world_position;
    out.world_position = world_position.xyz;
    out.view_z = view_depth(view.view, world_position.xyz);
#ifdef GEOMETRY_LIBRARY
    out.lit = instance.tags.zw;
#ifdef LIGHTMAP
#ifdef SLOTS_VERTEX
    out.lightmap = slots.uv2 * instance.lightmap.xy + instance.lightmap.zw;
#else
#ifdef KIND_OWN_UV2
    out.lightmap = kind_uv2 * instance.lightmap.xy + instance.lightmap.zw;
#else
    out.lightmap = in.uv2 * instance.lightmap.xy + instance.lightmap.zw;
#endif
#endif
#endif
#else
#ifdef SLOTS_VERTEX
    out.current = out.position;
    out.previous = view.prev_view_projection * vec4f(slots.prev_world, 1.0);
#else
    out.current = clip_position(view.view_projection, instance.world, in.position);
#ifdef KIND_VERTEX
    out.previous = clip_position(view.prev_view_projection, instance.prev_world, kind.previous);
#else
    out.previous = clip_position(view.prev_view_projection, instance.prev_world, in.position);
#endif
#endif
#endif
#ifndef NORMAL_MAP_OBJECT_SPACE
    out.flags = instance.tags.x;
#endif
#ifdef FADE
#ifndef NORMAL_MAP_OBJECT_SPACE
    out.fade = bitcast<f32>(instance.tags.y);
#endif
#endif
#ifdef NORMAL_MAP_OBJECT_SPACE
    let object = object_frame(instance.world);
    out.object_x = vec4f(object[0], f32(instance.tags.x));
    out.object_y = vec4f(object[1], bitcast<f32>(instance.tags.y));
    out.object_z = object[2];
#endif
#ifdef ALPHA_HASHED
#ifdef KIND_VERTEX
    out.hashed_position = kind.rest;
#else
    out.hashed_position = in.position;
#endif
#endif
#ifdef NORMAL
#ifdef SLOTS_VERTEX
    out.normal = slots.normal;
#else
    out.normal = world_normal(instance.world, in.normal);
#endif
#endif
#ifdef UV
#ifdef SLOTS_VERTEX
    out.uv = transform_uv(slots.uv, material.uv_transform, material.extra.zw);
#else
    out.uv = transform_uv(in.uv, material.uv_transform, material.extra.zw);
#endif
#endif
#ifdef VERTEX_COLOR
    out.colour = in.colour;
#endif
#ifdef UV2
#ifdef SLOTS_VERTEX
    out.uv2 = slots.uv2;
#else
#ifdef KIND_OWN_UV2
    out.uv2 = kind_uv2;
#else
    out.uv2 = in.uv2;
#endif
#endif
#endif
#ifdef TANGENT
#ifdef SLOTS_VERTEX
    out.tangent = world_tangent(instance.world, slots.tangent);
#else
#ifdef KIND_VERTEX
    out.tangent = world_tangent(instance.world, kind.tangent);
#else
    out.tangent = world_tangent(instance.world, in.tangent);
#endif
#endif
#endif
#ifdef SLOTS_OWN
#ifdef SLOTS_VERTEX
    out.own0 = slots.own0;
    out.own1 = slots.own1;
#endif
#endif
#ifdef KIND_VARYINGS
    kind_varyings(in, instance, &out);
#endif
    return out;
}

// A position no triangle is drawn from: every vertex of an instance the draw leaves out lands on it.
fn left_out() -> VertexOut {
    var out: VertexOut;
    out.position = vec4f(0.0, 0.0, 0.0, 0.0);
    return out;
}

fn handedness(world: mat4x4f) -> f32 {
    return determinant(mat3x3f(world[0].xyz, world[1].xyz, world[2].xyz));
}

// Every instance of the range. A range whose instances all mirror draws with the pipeline whose front face is turned
// round, as Babylon turns a mirrored mesh's side orientation round, so `front_facing` holds for the faces seen.
@vertex
fn vertex_all(in: VertexIn) -> VertexOut {
#ifdef KIND_VERTEX
    return project(in, SIDE_ALL);
#else
    return project(in, instances[in.instance]);
#endif
}

// Of a range with both kinds, the instances whose matrix does not mirror.
@vertex
fn vertex_plain(in: VertexIn) -> VertexOut {
#ifdef KIND_VERTEX
    return project(in, SIDE_PLAIN);
#else
    let instance = instances[in.instance];
    if (handedness(instance.world) < 0.0) {
        return left_out();
    }
    return project(in, instance);
#endif
}

// Of a range with both kinds, the instances whose matrix mirrors (drawn with the turned-round front face).
@vertex
fn vertex_mirrored(in: VertexIn) -> VertexOut {
#ifdef KIND_VERTEX
    return project(in, SIDE_MIRRORED);
#else
    let instance = instances[in.instance];
    if (handedness(instance.world) < 0.0) {
        return project(in, instance);
    }
    return left_out();
#endif
}

// ---------------------------------------------------------------------------------------------------------------------
// The surface: the encodings' pure functions, then `evaluate_surface`, which the colour pass calls too.

// The base colour: the material's times the texture's (pbrBlockAlbedoOpacity 29, 37; its line 39 multiplies by the
// texture's level, which is 1 for a built-in material's base texture). A texture in an sRGB format is decoded by the
// hardware, as Babylon's `decode: "srgb"` textures are (materialTextures.ts 109); without a texture the texel is 1.
fn surface_base_colour(base_colour: vec4f, base_texel: vec4f) -> vec3f {
    return base_colour.rgb * base_texel.rgb;
}

// The alpha: the material's times the texture's (pbrBlockAlbedoOpacity 29, 32; ALPHAFROMALBEDO or ALPHATEST: a cutout
// reads its texture's alpha, builtinMaterials.ts 165).
fn surface_alpha(base_colour: vec4f, base_texel: vec4f) -> f32 {
    return base_colour.a * base_texel.a;
}

// The base colour times the mesh's vertex colour (VERTEX_COLOR: pbrBlockAlbedoOpacity 44-45 `surfaceAlbedo *=
// vColor.rgb`, linear, no decode; vertexColorMixing 7 keeps the alpha 1, the engine's meshes having no vertex alpha).
fn vertex_coloured(base: vec3f, colour: vec4f) -> vec3f {
    return base * colour.rgb;
}

// The cutout's plain test (pbrBlockAlbedoOpacity 72: `if (alpha < ALPHATESTVALUE) { discard; }`): whether the pixel
// stays. The hashed (TAA) and alpha-to-coverage (MSAA) edges of `cutout.ts` (ADR 0760 section 2) come with those modes.
fn cutout_keeps(alpha: f32, cutoff: f32) -> bool {
    return !(alpha < cutoff);
}

// Metal and roughness: the material's times the texture's blue and green (pbrBlockReflectivity 60, 69, 77: the engine's
// metal-roughness map sets METALLNESSSTOREINMETALMAPBLUE and ROUGHNESSSTOREINMETALMAPGREEN, pbrLayers.ts 52-56; the
// material's values from builtinMaterials.ts 173-174, sent as `vReflectivityColor`'s r and g, pbrBaseMaterial.pure.js
// 1651-1652). Without a texture the texel is 1.
fn surface_metal_roughness(metal: f32, roughness: f32, metal_roughness_texel: vec4f) -> vec2f {
    return vec2f(metal * metal_roughness_texel.b, roughness * metal_roughness_texel.g);
}

// The microsurface (pbrBlockReflectivity 88: `1 - roughness`, then saturated at 156); the roughness lighting reads is
// `1 - microsurface` (156).
fn surface_micro_surface(roughness: f32) -> f32 {
    return saturate(1.0 - roughness);
}

// The diffuse albedo, with Babylon's legacy specular energy conservation (on by default: pbrBRDFConfiguration.js 235;
// pbrBlockReflectivity 93, kept as `surfaceAlbedo` by pbr.fragment 172): the base colour less the dielectric F0 (the
// metal-reflectance colour is white, pbrBaseMaterial.pure.js 395), and none of it for metal.
fn surface_albedo(base: vec3f, metal: f32, dielectric_f0: f32) -> vec3f {
    return base * (vec3f(1.0) - vec3f(dielectric_f0) * vec3f(1.0)) * (1.0 - metal);
}

// The F0 colour (pbrBlockReflectivity 112: `mix(dielectricF0 * reflectanceColour, baseColour, metal)`; read as
// `specularEnvironmentR0` by pbrBlockReflectance0 1). `mix` written as WGSL defines it, `a * (1 - t) + b * t`.
fn surface_f0(base: vec3f, metal: f32, dielectric_f0: f32) -> vec3f {
    let dielectric = vec3f(dielectric_f0) * vec3f(1.0);
    return dielectric * (1.0 - metal) + base * metal;
}

// F90, the reflectance at a grazing angle (pbrBlockReflectivity 110, LEGACY_SPECULAR_ENERGY_CONSERVATION, on by
// default: `specularWeight`, the material's F0 factor, whatever the metal; `colorReflectanceF90` is the same): the
// dielectric F0 less its 0.04. Exactly 1 for a basic material, 0 for a specular intensity of 0.
fn surface_f90(dielectric_f0: f32) -> vec3f {
    return vec3f(dielectric_f0 * 25.0);
}

// The shading normal with a tangent-space normal map (bumpFragment 13, 40 and bumpFragmentMainFunctions 34-43:
// Babylon's cotangent frame from screen derivatives, the engine's meshes having no tangents, and NORMALXYSCALE, on for
// every PBR material, pbrBaseMaterial.pure.js 114, so the strength scales the map's xy). `dp1`, `dp2` are the world
// position's `dpdx` and `dpdy`, `duv1`, `duv2` those of the UV the frame takes (turned round on a back face,
// bumpFragment 13); `tangent_space` is `vTangentSpaceParams`, (-1, -1) for the engine's normal maps (enginePbr.ts 58-59,
// pbrBaseMaterial.pure.js 1640). `mat3x3f(t, b, n) * v` written out as the sum of its columns.
fn perturb_normal(normal: vec3f, normal_texel: vec3f, strength: f32, dp1: vec3f, dp2: vec3f, duv1: vec2f, duv2: vec2f, tangent_space: vec2f) -> vec3f {
    let dp2perp = cross(dp2, normal);
    let dp1perp = cross(normal, dp1);
    let tangent = (dp2perp * duv1.x + dp1perp * duv2.x) * tangent_space.x;
    let bitangent = (dp2perp * duv1.y + dp1perp * duv2.y) * tangent_space.y;
    let det = max(dot(tangent, tangent), dot(bitangent, bitangent));
    let invmax = select(inverseSqrt(det), 0.0, det == 0.0);
    let mapped = normalize((normal_texel * 2.0 - 1.0) * vec3f(strength, strength, 1.0));
    return normalize(tangent * invmax * mapped.x + bitangent * invmax * mapped.y + normal * mapped.z);
}

// A normal map whose green points down (DirectX's convention, NORMAL_MAP_GREEN_DOWN): its green turned round, so the
// tangent-space y `g * 2 - 1` is negated before `perturb_normal` reads it.
fn green_up(normal_texel: vec3f) -> vec3f {
    return vec3f(normal_texel.x, 1.0 - normal_texel.y, normal_texel.z);
}

#ifdef NORMAL_MAP_OBJECT_SPACE
// The shading normal of an object-space normal map: the texel's normal turned to the world by the instance's normal
// matrix (`object_frame`'s columns), 0 where the matrix leaves nothing of it (as `world_normal`).
fn object_space_normal(normal_texel: vec3f, x: vec3f, y: vec3f, z: vec3f) -> vec3f {
    let held = normal_texel * 2.0 - 1.0;
    let turned = x * held.x + y * held.y + z * held.z;
    let length2 = dot(turned, turned);
    return turned * inverseSqrt(select(length2, 1.0, length2 == 0.0));
}

#endif
#if defined(TANGENT) && defined(NORMAL)
// The shading normal with a tangent-space normal map in the mesh's own frame (TANGENT), as MikkTSpace says to rebuild it:
// the vertex normal and tangent as interpolated, not made unit length again, and the bitangent their cross product times
// the handedness, which runs along +v as the derivatives' frame does. The strength scales the map's xy as in
// `perturb_normal`. The frame is the surface's from either side, so a back face needs no turn of its own before
// `two_sided_normal`. A zero tangent leaves the vertex normal.
fn perturb_normal_mesh(normal: vec3f, tangent: vec4f, normal_texel: vec3f, strength: f32) -> vec3f {
    let bitangent = cross(normal, tangent.xyz) * tangent.w;
    let mapped = (normal_texel * 2.0 - 1.0) * vec3f(strength, strength, 1.0);
    return normalize(tangent.xyz * mapped.x + bitangent * mapped.y + normal * mapped.z);
}

#endif
#ifdef ALPHA_HASHED
// THE HASHED CUTOUT. One value in [0, 1) for the cell `position` lies in on the grid of 2^level cells a unit: PCG3D's
// first word (Jarzynski and Olano, "Hash Functions for GPU Rendering", JCGT 9(3), 2020) of the cell and `salt`, whole
// numbers throughout, so every device gives the same one (a sine hash's digits are each device's own). The cells are
// moved off the origin by a fixed part of a cell: a flat face at a round coordinate (a card at z = 0 or 0.5) would lie
// on a boundary of every level, and the last bit of its interpolated position choose its cell.
fn hashed_cell(position: vec3f, level: f32, salt: u32) -> f32 {
    let cell = vec3u(vec3i(floor(position * exp2(level) + vec3f(0.3711, 0.5693, 0.2207)))) + vec3u(salt * 2654435769u);
    let a = cell * 1664525u + 1013904223u;
    let x1 = a.x + a.y * a.z;
    let y1 = a.y + a.z * x1;
    let z1 = a.z + x1 * y1;
    let b = vec3u(x1, y1, z1) ^ (vec3u(x1, y1, z1) >> vec3u(16u));
    return f32((b.x + b.y * b.z) >> 8u) / 16777216.0;
}

// The threshold of two levels' values: blended by where the pixel's width lies between the levels (`blend`, 0 at the
// coarser), so the noise neither swims nor pops, then the blend's distribution undone so it is uniform over (0, 1]
// (Wyman and McGuire, listing 1; `mycoHashedThreshold`).
fn hashed_threshold(coarse: f32, fine: f32, blend: f32) -> f32 {
    let x = (1.0 - blend) * coarse + blend * fine;
    let a = max(min(blend, 1.0 - blend), 0.0001);
    let low = x * x / (2.0 * a * (1.0 - a));
    let middle = (x - 0.5 * a) / (1.0 - a);
    let high = 1.0 - (1.0 - x) * (1.0 - x) / (2.0 * a * (1.0 - a));
    return clamp(select(select(high, middle, x < 1.0 - a), low, x < a), 0.000001, 1.0);
}

// The threshold centred on the material's cutoff (`mycoHashedCut`): half of it below the cutoff, half above.
fn hashed_cut(threshold: f32, cutoff: f32) -> f32 {
    return select(cutoff + (2.0 * threshold - 1.0) * (1.0 - cutoff), 2.0 * threshold * cutoff, threshold < 0.5);
}

#endif
// A two-sided material's normal on a back face turns round (pbrBlockNormalFinal 8-12, not mirrored).
fn two_sided_normal(normal: vec3f, front: bool) -> vec3f {
    return select(-normal, normal, front);
}

// A mesh without normals: the face's normal from screen derivatives (pbrBlockNormalGeometric 5), `eye_w` being
// `vEyePosition.w`.
fn face_normal(dp1: vec3f, dp2: vec3f, eye_w: f32) -> vec3f {
    return normalize(cross(dp1, dp2)) * eye_w;
}

// What the shading surface is: what `evaluate_surface` gives the geometry outputs and the colour pass.
struct Surface {
    // The base colour (pbr.fragment 89: `surfaceAlbedo` before the reflectivity block).
    base_colour: vec3f,
    // The diffuse albedo (pbr.fragment 172).
    albedo: vec3f,
    // The alpha (1 after a cutout's test passes: pbrBlockAlbedoOpacity 75).
    alpha: f32,
    // The world shading normal, after the normal map and a back face's turn (pbr.fragment 50-52's `normalW`).
    normal: vec3f,
    // The world geometric normal (pbrBlockNormalGeometric 7-10's `geometricNormalW`).
    geometric_normal: vec3f,
    metal: f32,
    // The roughness lighting reads, `1 - micro_surface` (pbrBlockReflectivity 156).
    roughness: f32,
    micro_surface: f32,
    // F0 (pbrBlockReflectance0 1's `specularEnvironmentR0`) and F90 (`surface_f90`).
    f0: vec3f,
    f90: vec3f,
    // The emissive colour, linear (the material's times its texture's).
    emissive: vec3f,
}

#ifdef SLOTS
//@slot fragment.top
#endif
//@slot fragment.definitions
#ifdef SLOTS_SURFACE
// The surface slots (the head's notes). The surface `made` as a slot sees it at the pixel `in`: `lit` once the
// reflectance is made (`albedo` the diffuse albedo, not the base colour). The occlusion is 1: no map reads it yet.
fn slots_surface(made: Surface, lit: bool, in: VertexOut) -> SurfaceCtx {
    var s: SurfaceCtx;
    s.albedo = select(made.base_colour, made.albedo, lit);
    s.alpha = made.alpha;
    s.normal_w = made.normal;
    s.pos_w = in.world_position;
#ifdef UV
    s.uv = in.uv;
#endif
#ifdef UV2
    s.uv2 = in.uv2;
#else
    s.uv2 = s.uv;
#endif
#ifdef TANGENT
    // the interpolated tangent made unit length again (0 stays 0), its handedness a sign
    let tangent_length2 = dot(in.tangent.xyz, in.tangent.xyz);
    s.tangent = vec4f(select(in.tangent.xyz * inverseSqrt(tangent_length2), vec3f(0.0), tangent_length2 == 0.0),
        select(1.0, -1.0, in.tangent.w < 0.0));
#endif
#ifdef SLOTS_OWN
    s.own0 = in.own0;
    s.own1 = in.own1;
#endif
    s.roughness = made.roughness;
    s.metallic = made.metal;
    s.reflectivity = made.f0;
    s.occlusion = 1.0;
    s.emissive = made.emissive;
    s.view_dir = normalize(view.eye.xyz - in.world_position);
    s.ndv = abs(dot(made.normal, s.view_dir)) + 0.0000001;
    return s;
}

// What a slot left in `s`, kept in `made`. Once `lit`, a roughness the slot changed is the roughness lighting reads,
// and the microsurface follows it; one it left alone keeps its microsurface to the bit.
fn slots_keep(s: SurfaceCtx, lit: bool, made: ptr<function, Surface>) {
    if (lit) {
        (*made).albedo = s.albedo;
        if (s.roughness != (*made).roughness) {
            (*made).micro_surface = saturate(1.0 - s.roughness);
            (*made).roughness = 1.0 - (*made).micro_surface;
        }
    } else {
        (*made).base_colour = s.albedo;
        (*made).roughness = s.roughness;
    }
    (*made).alpha = s.alpha;
    (*made).normal = s.normal_w;
    (*made).metal = s.metallic;
    (*made).f0 = s.reflectivity;
    (*made).emissive = s.emissive;
}
#endif
#ifdef FADE
// THE LOD CROSSFADE (the batch's `batch_flags::FADE`): a feature of this template, so a draw of any kind has it. The
// engine's dither (`src/engine/render/babylon/lodFade.ts`, `MycoLodFadePlugin`), which the shadow casters share
// (`caster.wgsl`): Babylon's 4x4 Bayer rank of the pixel (`bayerDitherFunctions`), 0 to 15, against the fade's
// threshold in sixteenths; the level going out (a fade above 0) loses the ranks below the threshold, the level coming
// in (below 0) keeps exactly those, so the two levels' pixels are each other's complement.
fn bayer2(p: vec2f) -> f32 {
    return (2.0 * p.y + p.x + 1.0) % 4.0;
}

fn bayer4(p: vec2f) -> f32 {
    return 4.0 * bayer2(p % 2.0) + bayer2(floor(0.5 * (p % 4.0)));
}

// Whether the crossfade keeps the pixel at `pixel` (the fragment's position) for an instance whose fade is `fade`,
// with the view's dither index `index` (0 to 15): the pattern is moved `index % 4` pixels along x and `index / 4`
// along y, so over the sixteen indices a pixel has each rank once, and index 0 is the engine's still pattern.
fn fade_keeps(pixel: vec2f, fade: f32, index: u32) -> bool {
    let threshold = floor(abs(fade) * 16.0 + 0.5);
    let rank = bayer4(floor(pixel) + vec2f(f32(index % 4u), f32(index / 4u)));
    return !select((rank < threshold), (rank >= threshold), fade < 0.0);
}
#endif
#ifdef KIND_COVERAGE
#include <kind/coverage>
#endif
#ifdef KIND_SURFACE
#include <kind/surface>
#endif

// The surface of the pixel `in` (pbr.fragment 50-187 for a basic material): reads the material and its textures,
// discards a cutout's pixel that fails the test. Fragment stage only (screen derivatives, `discard`).
fn evaluate_surface(in: VertexOut, front: bool) -> Surface {
#ifdef FADE
#ifdef NORMAL_MAP_OBJECT_SPACE
    if (!fade_keeps(in.position.xy, in.object_y.w, view.dither)) {
#else
    if (!fade_keeps(in.position.xy, in.fade, view.dither)) {
#endif
        discard;
    }
#endif
#ifdef KIND_COVERAGE
    if (!kind_keeps(in)) {
        discard;
    }
#endif
    var surface: Surface;
    let dp1 = dpdx(in.world_position);
    // Babylon draws its targets the other way up (its rows are turned round before a comparison), so its `dFdy` runs
    // against this frame's: the derivative along y is negated wherever its direction is read (the face normal and the
    // normal map's frame), so both come out as Babylon's. Measured on a GPU, 2026-12-26: a flat normal-map texel gave
    // the tangent-space x and y negated without it.
    let dp2 = -dpdy(in.world_position);
#ifdef UV
    let uv = in.uv;
#endif

#ifdef BASE_COLOUR_MAP
    let base_texel = textureSample(base_colour_texture, base_colour_sampler, uv);
#else
    let base_texel = vec4f(1.0);
#endif
#ifdef METAL_ROUGHNESS_MAP
    let metal_roughness_texel = textureSample(metal_roughness_texture, metal_roughness_sampler, uv);
#else
    let metal_roughness_texel = vec4f(1.0);
#endif
#ifdef NORMAL_MAP
#ifdef NORMAL_MAP_GREEN_DOWN
    let normal_texel = green_up(textureSample(normal_texture, normal_sampler, uv).xyz);
#else
    let normal_texel = textureSample(normal_texture, normal_sampler, uv).xyz;
#endif
#if !defined(NORMAL_MAP_OBJECT_SPACE) && (!(defined(TANGENT) && defined(NORMAL)) || defined(KIND_OWN_TANGENT))
    let tbn_uv = select(-uv, uv, front);
    let duv1 = dpdx(tbn_uv);
    let duv2 = -dpdy(tbn_uv); // as `dp2`: along Babylon's y
#endif
#endif
#ifdef ALPHA_HASHED
    // How wide a pixel is on the surface in object space, and the two levels of cells about that wide.
    let hashed_width = max(length(dpdx(in.hashed_position)), length(dpdy(in.hashed_position)));
    let hashed_level = clamp(-log2(max(hashed_width, 0.00000001)), -24.0, 24.0);
    let hashed = hashed_threshold(hashed_cell(in.hashed_position, floor(hashed_level), view.dither),
        hashed_cell(in.hashed_position, floor(hashed_level) + 1.0, view.dither), fract(hashed_level));
#endif
#ifdef EMISSIVE_MAP
    let emissive_texel = textureSample(emissive_texture, emissive_sampler, uv);
#else
    let emissive_texel = vec4f(1.0);
#endif

#ifdef SLOTS_SURFACE
    {
        let made = &surface;
        var surface = slots_surface(*made, false, in);
        //@slot fragment.begin
    }
#endif
    // The normal (pbrBlockNormalGeometric, bumpFragment, pbrBlockNormalFinal).
#ifdef NORMAL
    var normal = normalize(in.normal);
#else
    var normal = face_normal(dp1, dp2, view.eye.w);
#endif
    surface.geometric_normal = normal;
#if defined(TWO_SIDED) && defined(NORMAL)
    surface.geometric_normal = two_sided_normal(surface.geometric_normal, front);
#endif
#ifdef NORMAL_MAP
#if defined(NORMAL_MAP_OBJECT_SPACE)
    normal = object_space_normal(normal_texel, in.object_x.xyz, in.object_y.xyz, in.object_z);
#elif defined(TANGENT) && defined(NORMAL)
#ifdef KIND_OWN_TANGENT
    // A kind that hands its own tangents hands none for a vertex whose mesh had none (`KindVertex.tangent`, w 0):
    // those are shaded in the derivatives' frame, as a mesh with no tangent stream is.
    if (dot(in.tangent.xyz, in.tangent.xyz) == 0.0) {
        normal = perturb_normal(normal, normal_texel, material.surface.z, dp1, dp2, duv1, duv2, vec2f(-1.0, -1.0));
    } else {
        normal = perturb_normal_mesh(in.normal, in.tangent, normal_texel, material.surface.z);
    }
#else
    normal = perturb_normal_mesh(in.normal, in.tangent, normal_texel, material.surface.z);
#endif
#else
    normal = perturb_normal(normal, normal_texel, material.surface.z, dp1, dp2, duv1, duv2, vec2f(-1.0, -1.0));
#endif
#endif
#if defined(TWO_SIDED) && defined(NORMAL)
    normal = two_sided_normal(normal, front);
#endif
    surface.normal = normal;
#ifdef SLOTS_SURFACE
    {
        let made = &surface;
        var surface = slots_surface(*made, false, in);
        //@slot surfaceNormal
        slots_keep(surface, false, made);
    }
#endif

    // The base colour and alpha (pbrBlockAlbedoOpacity).
    surface.base_colour = surface_base_colour(material.base_colour, base_texel);
#ifdef VERTEX_COLOR
    surface.base_colour = vertex_coloured(surface.base_colour, in.colour);
#endif
    surface.alpha = surface_alpha(material.base_colour, base_texel);
#ifdef SLOTS_SURFACE
    {
        let made = &surface;
        var surface = slots_surface(*made, false, in);
        //@slot albedoBlock
        slots_keep(surface, false, made);
    }
#endif
#ifdef CUTOUT
#ifdef SLOTS_SURFACE
    var cutoff = material.surface.w;
    {
        let made = &surface;
        var surface = slots_surface(*made, false, in);
        //@slot alphaTestCutoff
    }
#ifdef ALPHA_HASHED
    cutoff = hashed_cut(hashed, cutoff);
#endif
    if (!cutout_keeps(surface.alpha, cutoff)) {
        discard;
    }
#else
#ifdef ALPHA_HASHED
    if (!cutout_keeps(surface.alpha, hashed_cut(hashed, material.surface.w))) {
#else
    if (!cutout_keeps(surface.alpha, material.surface.w)) {
#endif
        discard;
    }
#endif
    surface.alpha = 1.0;
#endif
#ifdef SLOTS_SURFACE
    {
        let made = &surface;
        var surface = slots_surface(*made, false, in);
        //@slot fragment.alpha
        slots_keep(surface, false, made);
    }
#endif

    // Metal, roughness and reflectance (pbrBlockReflectivity, pbrBlockReflectance0).
    let metal_roughness = surface_metal_roughness(material.surface.x, material.surface.y, metal_roughness_texel);
#ifdef SLOTS_SURFACE
    surface.metal = metal_roughness.x;
    surface.roughness = metal_roughness.y;
    {
        let made = &surface;
        var surface = slots_surface(*made, false, in);
        //@slot fragment.metallicRoughness
        //@slot reflectivity
        slots_keep(surface, false, made);
    }
    surface.micro_surface = surface_micro_surface(surface.roughness);
#else
    surface.metal = metal_roughness.x;
    surface.micro_surface = surface_micro_surface(metal_roughness.y);
#endif
    surface.roughness = 1.0 - surface.micro_surface;
    surface.albedo = surface_albedo(surface.base_colour, surface.metal, material.extra.y);
    surface.f0 = surface_f0(surface.base_colour, surface.metal, material.extra.y);
    surface.f90 = surface_f90(material.extra.y);
    surface.emissive = material.emissive.rgb * emissive_texel.rgb;
#ifdef SLOTS_SURFACE
    {
        let made = &surface;
        var surface = slots_surface(*made, true, in);
        //@slot reflectanceFactors
        slots_keep(surface, true, made);
    }
#endif
#ifdef KIND_SURFACE
    kind_surface(in, front, &surface);
#endif
#ifdef SLOTS_SURFACE
    {
        let made = &surface;
        var surface = slots_surface(*made, true, in);
        //@slot fragment.beforeLights
        slots_keep(surface, true, made);
    }
#endif
    return surface;
}

#ifndef GEOMETRY_LIBRARY
// ---------------------------------------------------------------------------------------------------------------------
// The geometry outputs.

// The view-space shading normal (pbrBlockPrePass 77: `normalize((scene.view * vec4f(normalW, 0.0)).rgb)`).
fn view_normal(view_matrix: mat4x4f, normal: vec3f) -> vec3f {
    return normalize((view_matrix * vec4f(normal, 0.0)).xyz);
}

// The view depth target's texel (pbrBlockPrePass 65).
fn encode_view_depth(view_z: f32, write: f32) -> vec4f {
    return vec4f(view_z, 0.0, 0.0, write);
}

// The normal target's texel: the view-space normal, the geometry flags in alpha (pbrBlockPrePass 77; the engine's
// `geometryNormalAlpha` slot, geometryFlags.ts 116: `writeGeometryInfo * flags`). The flags are a small whole number a
// half float holds exactly (render/geometryFlags.ts).
fn encode_normal(normal: vec3f, flags: u32, write: f32) -> vec4f {
    return vec4f(normal, write * f32(flags));
}

// The linear motion, from this frame's and the previous frame's clip positions with each frame's jitter taken out
// (pbrBlockPrePass 23-24: `0.5 * (previous.xy / previous.w - current.xy / current.w)`; Babylon's clip positions are
// unjittered, its jitter added after them, taaMaterialManager.js 80, so "its motion vectors don't hold the offset",
// temporalAA.ts 9). `jitter` is the view's: xy this frame's, zw the previous frame's.
fn linear_velocity(current: vec4f, previous: vec4f, jitter: vec4f) -> vec2f {
    let now = current.xy / current.w - jitter.xy;
    let before = previous.xy / previous.w - jitter.zw;
    return vec2f(0.5) * (before - now);
}

// The velocity target's texel: the motion, the reactive value in blue (the engine's `linearVelocityBlue` slot,
// geometryFlags.ts 117: `writeGeometryInfo * reactive`), alpha `writeGeometryInfo` (pbrBlockPrePass 24).
fn encode_velocity(velocity: vec2f, reactive: f32, write: f32) -> vec4f {
    return vec4f(velocity, write * reactive, write);
}

// The reflectivity target's texel: F0 and the microsurface (pbrBlockPrePass 88).
fn encode_reflectivity(f0: vec3f, micro_surface: f32, write: f32) -> vec4f {
    return vec4f(f0, micro_surface) * write;
}

// The albedo target's texel (pbrBlockPrePass 27).
fn encode_albedo(albedo: vec3f, write: f32) -> vec4f {
    return vec4f(albedo, write);
}

struct GeometryOut {
    @location(0) view_depth: vec4f,
    @location(1) normal: vec4f,
    @location(2) velocity: vec4f,
    @location(3) reflectivity: vec4f,
    @location(4) albedo: vec4f,
}

@fragment
fn fragment(in: VertexOut, @builtin(front_facing) front: bool) -> GeometryOut {
#ifdef SLOTS_SURFACE
    var surface = evaluate_surface(in, front);
#else
    let surface = evaluate_surface(in, front);
#endif
    // pbrBlockPrePass 2-6 (above): 1 for every draw this template makes.
    let write = 1.0;
#ifdef NORMAL_MAP_OBJECT_SPACE
    let flags = u32(in.object_x.w);
#else
    let flags = in.flags;
#endif
    var out: GeometryOut;
    out.view_depth = encode_view_depth(in.view_z, write);
#ifdef SLOTS_SURFACE
    // The two values the slots may change: the normal target's alpha and the velocity target's blue, as
    // `encode_normal` and `encode_velocity` write them.
    var normal_alpha = write * f32(flags);
    var velocity_blue = write * material.extra.x;
    {
        let made = &surface;
        var surface = slots_surface(*made, true, in);
        //@slot fragment.beforeOutput
        slots_keep(surface, true, made);
        //@slot geometryNormalAlpha
        //@slot linearVelocityBlue
    }
    out.normal = vec4f(view_normal(view.view, surface.normal), normal_alpha);
    out.velocity = vec4f(linear_velocity(in.current, in.previous, view.jitter), velocity_blue, write);
#else
    out.normal = encode_normal(view_normal(view.view, surface.normal), flags, write);
    out.velocity = encode_velocity(linear_velocity(in.current, in.previous, view.jitter), material.extra.x, write);
#endif
    out.reflectivity = encode_reflectivity(surface.f0, surface.micro_surface, write);
    out.albedo = encode_albedo(surface.albedo, write);
#ifdef SLOTS_SURFACE
    {
        let made = &surface;
        var surface = slots_surface(*made, true, in);
        //@slot fragment.end
    }
#endif
    return out;
}
#endif
