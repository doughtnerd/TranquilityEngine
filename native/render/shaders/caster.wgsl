// The shadow casters of a cascade (ADR 0827; rulings R48 to R51; proof-layouts.md section 6): depth only, into one
// layer of the cascade map, instanced.
//
// The arithmetic is Babylon's shadow map shader's, in its order (`shadowMap.vertex`, `shadowMapVertexNormalBias`,
// `shadowMapVertexMetric`, `shadowMapFragment`, and the engine's fade dither, `lodFade.ts`), so a layer the core draws
// holds the depths Babylon's own pass would have written. Where a line looks as if it could be simpler (the bias
// added in the vertex stage and again in the fragment stage, the normal divided by the squared axis lengths), it
// is that way there.
//
// Variants are cut by the lines `#ifdef NAME`, `#else` and `#endif`, which the pass resolves before the text reaches
// the device (`passes/shader.rs`): NORMAL (the mesh has normals), CUTOUT (the material tests an alpha texture; the
// mesh has a UV set), CLAMP (the fragment stage writes the depth), FADE (the batch crossfades), TURN (with CUTOUT, the
// core frame's: the UV set turns before its scale and offset; the hybrid never defines it). One pipeline layout
// serves every variant: a variant that does not read a binding does not declare it. PAGED (the core frame's virtual
// shadow maps, never with CLAMP) draws into the pages of a pool: its notes are beside its bindings.
#ifdef KIND_HOOKS_CONTRACT
// (No kind defines KIND_HOOKS_CONTRACT: these lines document the hooks and give no line in a resolved text, so a
// variant with no kind keeps its bytes.)
//
// A KIND'S HOOKS (seam S0c; `render_shader::kind`; this file's and `local_caster.wgsl`'s). A kind fills hooks with chunk
// files of its own and never edits this file. A conditional on a `KIND_` define is a hook's: the resolver
// (`passes/shader.rs`) gives no line at all for its directive lines and for its branch not taken, and its
// `#include <kind/...>` gives the kind's chunk there. What each chunk gives:
//   KIND_VERTEX_INPUTS  `kind/vertex_inputs`: members added at the end of `struct VertexIn`, the kind's vertex streams
//                       at `@location`s 8 to 15 (the built-in ones use 0 to 2 here, 0 to 3 in the scene passes; 4 to
//                       7 are the mesh's own streams': `passes/kinds/streams.rs`).
//   KIND_CASTER_VERTEX  `kind/caster_vertex`: module-scope declarations, among them
//                       `fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex`: the scene passes' function and
//                       struct, word for word (THE VERTEX CONTRACT in `geometry.wgsl`'s head; `layouts.md` section 18).
// A chunk may use this file's conditionals (`#ifdef NORMAL`), resolved with the same defines.
//
// THE VERTEX CONTRACT HERE. `project` calls `kind_vertex` once, first; with `left_out` true it returns `left_out()`.
// It reads the struct's `position`, `normal` (NORMAL), `world`, `rest` (HASHED) and `tags.y` (FADE: the crossfade's
// bits, for `fades[in.instance]`); the slots are shown its `tangent` and its `lightmap` (`inst_st`) besides.
// A caster's kind may leave `previous`, `prev_world`, `tangent`, `lightmap` and `tags.x`, `tags.z`, `tags.w` at 0. `(*in).uv`
// (CUTOUT) is written through the pointer. `kind_bound(in)` gives the struct of a vertex the bound matrix places.
// WHICH RESULT WINS is one place in `project`, straight after `slots_vertex` (R132): the kind's position and normal.
// THE HANDEDNESS of a split range is tested on the kind's matrix, after `kind_vertex`. `kind_world()` (KIND_WORLD, the
// composer's alone) is this file's, as there. A tangent reaches the surface slots only where the draw binds the
// mesh's stream (TANGENT, with ATTRIBUTES): a kind that pulls its vertices hands the vertex slots its tangent alone.
#endif
#ifdef SLOTS_CONTRACT
// (Nothing defines SLOTS_CONTRACT: these lines document the slots and give no line in a resolved text.)
//
// THE SLOTS (seam S0h; `render_shader::frame`, `render_shader::placed`; `layouts.md`, "Slots as placed"; this file's
// and `local_caster.wgsl`'s): the ones a material needs to move its shadow as it moves its surface (ruling R100). The
// composer defines SLOTS for a variant whose key selects code, SLOTS_VERTEX and SLOTS_SURFACE when some of it is for
// a slot of that context; a conditional on a `SLOTS` name is the composer's, and the hybrid's resolver
// (`passes/shader.rs`), which never has code, gives no line at all for it, so its text is what it was.
//   The vertex slots (`slots_vertex`) see `vertex: VertexCtx` as the scene passes' do (`geometry.wgsl`): `pos_local`
//   and the mesh's `normal` (NORMAL) and `uv` (CUTOUT) at `vertex.position`, after the kind's `kind_caster_vertex`;
//   `pos_world` and the world normal from `vertex.world` on. The normal bias reads the normal the slots leave.
//   The surface slots, in a CUTOUT variant's fragment stage, see `surface: SurfaceCtx` with `alpha` (the alpha
//   texture's), `uv` and `pos_w` (the world position before the bias) alone, and the value `cutoff`; code at
//   `fragment.alpha`, after the test, moves the shadow by a `discard` of its own.
//   The contexts' second half (task D3′, part A; `geometry.wgsl`'s SLOTS_CONTRACT): with ATTRIBUTES (the key's bit
//   for a material whose code reads the mesh's streams, ruling R100; read only in a variant with code) the vertex
//   stage declares the streams the pass names, UV (its UV set without a cutout, location 2), TANGENT (4) and UV2
//   (5), and gives them as `VertexCtx.uv`, `tangent` (object space), `uv2`; a CUTOUT variant carries the second UV set
//   and the world tangent to the surface slots (varyings 9 and 10). `own0`, `own1` ride varyings 11 and 12 under
//   SLOTS_OWN. Without a stream: `uv2` is `uv`, `tangent` 0. `inst_st` is 0 here (a caster's record is its matrix
//   alone), and there is no `view` (the cascade's record is group 0's).
#endif

#ifdef PAGED
// A PAGE OF THE VIRTUAL SHADOW MAPS (CM4, task D8b3a; the core frame's alone; `passes/virtual_shadows/raster.rs`).
// The draw's instances are the pairs of a bin: a caster and a page it stands over. The vertex goes to the light space
// of the page's map, then to the page's square of its pool. Placed so, clip x and y are linear in the page's place, so a
// local map's perspective interpolates as it is.
//
// NO BIAS IS ADDED HERE. The receiver carries it: `render/vsm/project.ts` moves it along its normal and compares a
// texel closer. `raster.ts` says why the triangle is held to its page by a `discard`.
//
// `in.instance` is the kind's own number of the caster (`CASTER.GEOMETRY`: its entry of the casters pass, counted from
// the pass's first), so a kind's chunk reads its tables as it does in a cascade.
//
// A pair of a caster drawn by its clusters names one cluster in `pool`: bit 0 the pool, bit 1 set, the cluster above.
struct Pair {
    caster: u32,
    entry: u32,
    map: u32,
    pool: u32,
}

struct Caster {
    world: mat4x4f,
    box_min: vec3f,
    bin: u32,
    box_max: vec3f,
    flags: u32,
    geometry: u32,
    // The crossfade's bits.
    fade: u32,
    version: u32,
    least_level: u32,
}

struct Bin {
    count: u32,
    start: u32,
    cursor: u32,
    index_count: u32,
    first_index: u32,
    base_vertex: u32,
    pad0: u32,
    pad1: u32,
}

struct Map {
    to_light: mat4x4f,
    kind: u32,
    level: u32,
    table: u32,
    flags: u32,
    origin: vec2i,
    previous: vec2i,
    texel: f32,
    light: u32,
    mips: u32,
    rank_base: u32,
    depth_near: f32,
    depth_far: f32,
    casters_near: f32,
    pad: u32,
}

struct Pools {
    // Texels: the pool of the still pages, then of the composed ones; and how many pages wide each is.
    still: vec2f,
    composed: vec2f,
    columns: vec2u,
    pad: vec2u,
}

// x: the bin.
@group(0) @binding(0) var<uniform> page_draw: vec4u;
@group(0) @binding(1) var<uniform> page_maps: array<Map, 110>;
@group(0) @binding(2) var<uniform> page_pools: Pools;
@group(0) @binding(3) var<storage, read> page_table: array<vec2u>;
@group(0) @binding(4) var<storage, read> page_bins: array<Bin>;
@group(2) @binding(0) var<storage, read> page_pairs: array<Pair>;
@group(2) @binding(1) var<storage, read> page_casters: array<Caster>;

const PAGE_TEXELS: f32 = 128.0;

// The pair the vertex is drawn for, and its caster's row: set by the entry point before anything reads them.
var<private> page_pair: Pair;
var<private> page_caster: Caster;

fn page_begin(instance: u32) {
    page_pair = page_pairs[page_bins[page_draw.x].start + instance];
    page_caster = page_casters[page_pair.caster];
}

// The page's square of its map: for a sun level in metres of its light space, for a local map in clip space.
fn page_square() -> vec4f {
    let slot = i32(page_pair.entry - page_maps[page_pair.map].table);
    if page_maps[page_pair.map].kind == 0u {
        let width = exp2(f32(i32(page_maps[page_pair.map].level) - 6));
        // the window's 128 pages a side are kept at their number modulo 128
        let low = page_maps[page_pair.map].origin - vec2i(64);
        let page = low + ((vec2i(slot & 127, slot >> 7u) - (low & vec2i(127))) & vec2i(127));
        return vec4f(vec2f(page) * width, vec2f(page + 1) * width);
    }
    var mip = 0u;
    var first = 0;
    var pages = 128;
    while mip < 7u && slot >= first + pages * pages {
        first += pages * pages;
        pages /= 2;
        mip++;
    }
    let step = 2.0 / f32(pages);
    let low = vec2f(f32((slot - first) % pages), f32((slot - first) / pages)) * step - 1.0;
    return vec4f(low, low + step);
}

// Where `world` is in the light space of the page, x and y from 0 to 1 over it, homogeneous.
fn page_position(world: vec4f) -> vec4f {
    let at = page_maps[page_pair.map].to_light * world;
    let square = page_square();
    let size = square.zw - square.xy;
    if page_maps[page_pair.map].kind == 0u {
        let near = page_maps[page_pair.map].depth_near;
        return vec4f((at.xy - square.xy) / size, (at.z - near) / (page_maps[page_pair.map].depth_far - near), 1.0);
    }
    return vec4f((at.xy - square.xy * at.w) / size, at.z, at.w);
}

// The page's first texel in its pool.
fn page_corner() -> vec2f {
    let of_entry = page_table[page_pair.entry];
    let composed = (page_pair.pool & 1u) == 1u;
    let page = select(of_entry.x & 0xffffu, of_entry.y, composed);
    let columns = select(page_pools.columns.x, page_pools.columns.y, composed);
    return vec2f(vec2u(page % columns, page / columns)) * PAGE_TEXELS;
}

// Clip space of the pool, of `at` in the page: up in the page is up in the pool, whose rows run down.
fn page_clip(at: vec4f) -> vec4f {
    let size = select(page_pools.still, page_pools.composed, (page_pair.pool & 1u) == 1u);
    let texel = page_corner() * at.w + vec2f(at.x, at.w - at.y) * PAGE_TEXELS;
    return vec4f(texel.x / size.x * 2.0 - at.w, at.w - texel.y / size.y * 2.0, at.z, at.w);
}
#else
struct Cascade {
    view_projection: mat4x4f,
    // xyz: the direction the light travels. w: 1, or -1 where the map is drawn upside down.
    light: vec4f,
    // Depth bias, normal bias, min z, min z + max z.
    bias: vec4f,
}
#endif

struct Material {
    // x: the alpha cutoff. z, w: with TURN, the UV rotation's cosine and sine.
    alpha: vec4f,
    // Scale x, y, then offset x, y, of the UV set.
    uv: vec4f,
}

#ifdef PAGED
#else
@group(0) @binding(0) var<uniform> cascade: Cascade;
#endif
#ifdef CUTOUT
@group(1) @binding(0) var<uniform> material: Material;
@group(1) @binding(1) var alpha_texture: texture_2d<f32>;
@group(1) @binding(2) var alpha_sampler: sampler;
#endif
#ifdef PAGED
#else
@group(2) @binding(0) var<storage, read> worlds: array<mat4x4f>;
#ifdef FADE
@group(2) @binding(1) var<storage, read> fades: array<f32>;
#endif
#endif
#ifdef SLOTS
#include <composer/contexts>
//@slot vertex.definitions
//@slot fragment.top
//@slot fragment.definitions
#endif
#ifdef KIND_WORLD
// The matrix of the vertex the slots are shown (`geometry.wgsl`'s head, on `kind_world()`), set by `project` before
// them.
var<private> kind_shown_world: mat4x4f;

fn kind_world() -> mat4x4f {
    return kind_shown_world;
}
#endif

struct VertexIn {
    @builtin(instance_index) instance: u32,
    @location(0) position: vec3f,
#ifdef NORMAL
    @location(1) normal: vec3f,
#endif
#ifdef CUTOUT
    @location(2) uv: vec2f,
#endif
#ifdef SLOTS
#ifdef ATTRIBUTES
#ifdef CUTOUT
#else
#ifdef UV
    @location(2) uv: vec2f,
#endif
#endif
#ifdef TANGENT
    @location(4) tangent: vec4f,
#endif
#ifdef UV2
    @location(5) uv2: vec2f,
#endif
#endif
#endif
#ifdef KIND_VERTEX_INPUTS
#include <kind/vertex_inputs>
#endif
}

struct VertexOut {
    @builtin(position) position: vec4f,
#ifdef CLAMP
    @location(0) z: f32,
#endif
#ifdef PAGED
    // The page's first texel in the pool.
    @location(0) @interpolate(flat) page: vec2f,
#endif
#ifdef CUTOUT
    @location(1) uv: vec2f,
#endif
#ifdef FADE
    @location(2) fade: f32,
#endif
#ifdef SLOTS_SURFACE
#ifdef CUTOUT
    // The world position before the bias, for the surface slots.
    @location(3) slots_world: vec3f,
#ifdef ATTRIBUTES
#ifdef UV2
    @location(9) uv2: vec2f,
#endif
#ifdef TANGENT
    @location(10) tangent: vec4f,
#endif
#endif
#endif
#endif
#ifdef SLOTS_OWN
    @location(11) own0: vec4f,
    @location(12) own1: vec4f,
#endif
#ifdef HASHED
    // The object-space position the hashed threshold is made from, as `geometry.wgsl`'s: before any slot moves it.
    @location(15) hashed_position: vec3f,
#endif
}

#ifdef NORMAL
// The world normal, `geometry.wgsl`'s `world_normal` word for word (its note is there): the normal bias moves a vertex
// along it, so one that is not a number would take the whole triangle out of the map.
fn world_normal(world: mat4x4f, normal: vec3f) -> vec3f {
    let across = cross(world[1].xyz, world[2].xyz);
    let turned = mat3x3f(across, cross(world[2].xyz, world[0].xyz), cross(world[0].xyz, world[1].xyz)) * normal;
    let length2 = dot(turned, turned);
    let mirrors = dot(world[0].xyz, across) < 0.0;
    return select(turned, -turned, mirrors) * inverseSqrt(select(length2, 1.0, length2 == 0.0));
}

#endif
#ifdef SLOTS
#ifdef ATTRIBUTES
#ifdef TANGENT
// The world tangent, as `geometry.wgsl`'s `world_tangent`.
fn world_tangent(world: mat4x4f, tangent: vec4f) -> vec4f {
    let axes = mat3x3f(world[0].xyz, world[1].xyz, world[2].xyz);
    let turned = axes * tangent.xyz;
    let length2 = dot(turned, turned);
    let mirrors = dot(axes[0], cross(axes[1], axes[2])) < 0.0;
    return vec4f(select(turned * inverseSqrt(length2), vec3f(0.0), length2 == 0.0), select(tangent.w, -tangent.w, mirrors));
}

#endif
#endif
#endif
#ifdef SLOTS_VERTEX
// The vertex slots (the head's notes): the vertex `in` of the instance whose matrix is `world`, as the slots leave it.
#ifdef KIND_CASTER_VERTEX
// (Under a kind, `in` and `world` are the kind's own; `kind` gives what they have no member for.)
fn slots_vertex(in: VertexIn, world: mat4x4f, kind: KindVertex) -> VertexCtx {
#else
fn slots_vertex(in: VertexIn, world: mat4x4f) -> VertexCtx {
#endif
    var vertex: VertexCtx;
    vertex.pos_local = in.position;
#ifdef NORMAL
    vertex.normal = in.normal;
#endif
#ifdef CUTOUT
    vertex.uv = in.uv;
#endif
    vertex.instance = in.instance;
#ifdef ATTRIBUTES
#ifdef CUTOUT
#else
#ifdef UV
    vertex.uv = in.uv;
#endif
#endif
#ifdef UV2
    vertex.uv2 = in.uv2;
#else
    vertex.uv2 = vertex.uv;
#endif
#ifdef TANGENT
    vertex.tangent = in.tangent;
#endif
#else
    vertex.uv2 = vertex.uv;
#endif
#ifdef KIND_CASTER_VERTEX
    vertex.tangent = kind.tangent;
    vertex.inst_st = kind.lightmap;
#endif
    //@slot vertex.position
    vertex.pos_world = (world * vec4f(vertex.pos_local, 1.0)).xyz;
#ifdef NORMAL
    vertex.normal = world_normal(world, vertex.normal);
#endif
    //@slot vertex.world
    //@slot worldPosition
    //@slot vertex.end
    return vertex;
}

#endif
#ifdef KIND_CASTER_VERTEX
// What a kind hands the templates about a vertex (the head's notes; `geometry.wgsl`'s struct word for word).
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

#include <kind/caster_vertex>

// The struct of a vertex the bound matrix places: what this file reads for a plain mesh.
fn kind_bound(in: VertexIn) -> KindVertex {
    var kind: KindVertex;
    kind.position = in.position;
#ifdef NORMAL
    kind.normal = in.normal;
#endif
#ifdef SLOTS
#ifdef ATTRIBUTES
#ifdef TANGENT
    kind.tangent = in.tangent;
#endif
#endif
#endif
    kind.rest = in.position;
#ifdef PAGED
    kind.world = page_caster.world;
    kind.tags.y = page_caster.fade;
#else
    kind.world = worlds[in.instance];
#ifdef FADE
    kind.tags.y = bitcast<u32>(fades[in.instance]);
#endif
#endif
    return kind;
}

// Which of a range's instances an entry point draws (`project`'s `side`), as `geometry.wgsl`'s.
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
    let world = kind.world;
#else
fn project(in: VertexIn, world: mat4x4f) -> VertexOut {
#endif
#ifdef KIND_WORLD
    kind_shown_world = world;
#endif
#ifdef SLOTS_VERTEX
#ifdef KIND_CASTER_VERTEX
    var slots = slots_vertex(in, world, kind);
    // WHICH RESULT WINS (ruling R132, kept through wave 3 by R134): the kind's position and normal, over what a
    // material's vertex code left of them. The code ran for its varyings; a displacement is not applied. This is the
    // one place: without these lines the slots' result is drawn.
    slots.pos_world = (kind.world * vec4f(kind.position, 1.0)).xyz;
#ifdef NORMAL
    slots.normal = world_normal(kind.world, kind.normal);
#endif
#else
    let slots = slots_vertex(in, world);
#endif
    var at = vec4f(slots.pos_world, 1.0);
#else
    var at = world * vec4f(in.position, 1.0);
#endif
#ifdef SLOTS_SURFACE
#ifdef CUTOUT
    let slots_world = at.xyz;
#endif
#endif
#ifdef PAGED
    var out: VertexOut;
    out.position = page_clip(page_position(at));
    out.page = page_corner();
#else
#ifdef NORMAL
    if (cascade.bias.y != 0.0) {
#ifdef SLOTS_VERTEX
        let normal = slots.normal;
#else
        let normal = world_normal(world, in.normal);
#endif
        let to_light = normalize(-cascade.light.xyz);
        let n_dot_l = dot(normal, to_light);
        // Babylon takes the root of `1 - n_dot_l * n_dot_l` as it is; rounding can put that a hair under 0 for a
        // face that looks straight at the light, and the root of a negative number is no number at all.
        let sine = sqrt(max(1.0 - n_dot_l * n_dot_l, 0.0));
        at = vec4f(at.xyz - normal * (cascade.bias.y * sine), at.w);
    }
#endif
    var out: VertexOut;
    out.position = cascade.view_projection * at;
    out.position.z += cascade.bias.x * out.position.w * 0.5;
#ifdef CLAMP
    out.z = out.position.z;
    out.position.z = 0.0;
#endif
    out.position.y *= cascade.light.w;
#endif
#ifdef CUTOUT
#ifdef SLOTS_VERTEX
    // The UV set as the vertex slots leave it, transformed as below.
#ifdef TURN
    let turn = material.alpha.zw;
    let turned = vec2f(slots.uv.x * turn.x - slots.uv.y * turn.y, slots.uv.x * turn.y + slots.uv.y * turn.x);
    out.uv = turned * material.uv.xy + material.uv.zw;
#else
    out.uv = slots.uv * material.uv.xy + material.uv.zw;
#endif
#else
#ifdef TURN
    // The core frame's cutout (task C17): the UV set turned by the material's rotation (cosine, sine in alpha z, w)
    // before its scale and offset, as the geometry pass's `transform_uv` turns it (Babylon's `wAng`).
    let turn = material.alpha.zw;
    let turned = vec2f(in.uv.x * turn.x - in.uv.y * turn.y, in.uv.x * turn.y + in.uv.y * turn.x);
    out.uv = turned * material.uv.xy + material.uv.zw;
#else
    out.uv = in.uv * material.uv.xy + material.uv.zw;
#endif
#endif
#ifdef SLOTS_SURFACE
    out.slots_world = slots_world;
#ifdef ATTRIBUTES
#ifdef UV2
#ifdef SLOTS_VERTEX
    out.uv2 = slots.uv2;
#else
    out.uv2 = in.uv2;
#endif
#endif
#ifdef TANGENT
#ifdef SLOTS_VERTEX
    out.tangent = world_tangent(world, slots.tangent);
#else
#ifdef KIND_CASTER_VERTEX
    out.tangent = world_tangent(world, kind.tangent);
#else
    out.tangent = world_tangent(world, in.tangent);
#endif
#endif
#endif
#endif
#endif
#endif
#ifdef SLOTS_OWN
#ifdef SLOTS_VERTEX
    out.own0 = slots.own0;
    out.own1 = slots.own1;
#endif
#endif
#ifdef FADE
#ifdef KIND_CASTER_VERTEX
    out.fade = bitcast<f32>(kind.tags.y);
#else
#ifdef PAGED
    out.fade = bitcast<f32>(page_caster.fade);
#else
    out.fade = fades[in.instance];
#endif
#endif
#endif
#ifdef HASHED
#ifdef KIND_CASTER_VERTEX
    out.hashed_position = kind.rest;
#else
    out.hashed_position = in.position;
#endif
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

#ifdef PAGED
// A pair's caster in its page. (A bin holds casters of one handedness, so there is no split range.)
@vertex
fn vertex_all(vertex: VertexIn) -> VertexOut {
    var in = vertex;
    page_begin(in.instance);
    in.instance = page_caster.geometry;
#ifdef KIND_CASTER_VERTEX
    return project(in, SIDE_ALL);
#else
    return project(in, page_caster.world);
#endif
}

#else
// Every instance of the range.
@vertex
fn vertex_all(in: VertexIn) -> VertexOut {
#ifdef KIND_CASTER_VERTEX
    return project(in, SIDE_ALL);
#else
    return project(in, worlds[in.instance]);
#endif
}

// Of a range with both kinds, the instances whose matrix does not mirror.
@vertex
fn vertex_plain(in: VertexIn) -> VertexOut {
#ifdef KIND_CASTER_VERTEX
    return project(in, SIDE_PLAIN);
#else
    let world = worlds[in.instance];
    if (handedness(world) < 0.0) {
        return left_out();
    }
    return project(in, world);
#endif
}

// Of a range with both kinds, the instances whose matrix mirrors.
@vertex
fn vertex_mirrored(in: VertexIn) -> VertexOut {
#ifdef KIND_CASTER_VERTEX
    return project(in, SIDE_MIRRORED);
#else
    let world = worlds[in.instance];
    if (handedness(world) < 0.0) {
        return project(in, world);
    }
    return left_out();
#endif
}
#endif

#ifdef FADE
fn bayer2(p: vec2f) -> f32 {
    return (2.0 * p.y + p.x + 1.0) % 4.0;
}

fn bayer4(p: vec2f) -> f32 {
    return 4.0 * bayer2(p % 2.0) + bayer2(floor(0.5 * (p % 4.0)));
}
#endif

#ifdef HASHED
// THE HASHED CUTOUT (with CUTOUT; task D3′; the hybrid never defines it): the scene passes' test, `geometry.wgsl`'s
// three functions word for word (their notes are there), so a hashed surface casts the coverage it shows. A map has
// no dither index and may be kept from frame to frame, so the salt is 0: its noise holds still.
fn hashed_cell(position: vec3f, level: f32, salt: u32) -> f32 {
    let cell = vec3u(vec3i(floor(position * exp2(level) + vec3f(0.3711, 0.5693, 0.2207)))) + vec3u(salt * 2654435769u);
    let a = cell * 1664525u + 1013904223u;
    let x1 = a.x + a.y * a.z;
    let y1 = a.y + a.z * x1;
    let z1 = a.z + x1 * y1;
    let b = vec3u(x1, y1, z1) ^ (vec3u(x1, y1, z1) >> vec3u(16u));
    return f32((b.x + b.y * b.z) >> 8u) / 16777216.0;
}

fn hashed_threshold(coarse: f32, fine: f32, blend: f32) -> f32 {
    let x = (1.0 - blend) * coarse + blend * fine;
    let a = max(min(blend, 1.0 - blend), 0.0001);
    let low = x * x / (2.0 * a * (1.0 - a));
    let middle = (x - 0.5 * a) / (1.0 - a);
    let high = 1.0 - (1.0 - x) * (1.0 - x) / (2.0 * a * (1.0 - a));
    return clamp(select(select(high, middle, x < 1.0 - a), low, x < a), 0.000001, 1.0);
}

fn hashed_cut(threshold: f32, cutoff: f32) -> f32 {
    return select(cutoff + (2.0 * threshold - 1.0) * (1.0 - cutoff), 2.0 * threshold * cutoff, threshold < 0.5);
}
#endif

#ifdef FRAGMENT
@fragment
#ifdef CLAMP
fn fragment(in: VertexOut) -> @builtin(frag_depth) f32 {
#else
fn fragment(in: VertexOut) {
#endif
#ifdef PAGED
    if (any(in.position.xy < in.page) || any(in.position.xy >= in.page + PAGE_TEXELS)) {
        discard;
    }
#endif
#ifdef FADE
    {
        let threshold = floor(abs(in.fade) * 16.0 + 0.5);
        let rank = bayer4(floor(in.position.xy));
        if (select((rank < threshold), (rank >= threshold), in.fade < 0.0)) {
            discard;
        }
    }
#endif
#ifdef CUTOUT
#ifdef HASHED
    let hashed_width = max(length(dpdx(in.hashed_position)), length(dpdy(in.hashed_position)));
    let hashed_level = clamp(-log2(max(hashed_width, 0.00000001)), -24.0, 24.0);
    let hashed = hashed_threshold(hashed_cell(in.hashed_position, floor(hashed_level), 0u),
        hashed_cell(in.hashed_position, floor(hashed_level) + 1.0, 0u), fract(hashed_level));
#endif
#ifdef SLOTS_SURFACE
    {
        var surface: SurfaceCtx;
        surface.alpha = textureSample(alpha_texture, alpha_sampler, in.uv).a;
        // what a mesh without vertex colours has: a graph's Vertex Color node reads it
        surface.albedo = vec3f(1.0);
        surface.uv = in.uv;
        surface.pos_w = in.slots_world;
        surface.uv2 = in.uv;
#ifdef ATTRIBUTES
#ifdef UV2
        surface.uv2 = in.uv2;
#endif
#ifdef TANGENT
        {
            let tangent_length2 = dot(in.tangent.xyz, in.tangent.xyz);
            surface.tangent = vec4f(select(in.tangent.xyz * inverseSqrt(tangent_length2), vec3f(0.0),
                tangent_length2 == 0.0), select(1.0, -1.0, in.tangent.w < 0.0));
        }
#endif
#endif
#ifdef SLOTS_OWN
        surface.own0 = in.own0;
        surface.own1 = in.own1;
#endif
        var cutoff = material.alpha.x;
        //@slot fragment.begin
        //@slot albedoBlock
        //@slot alphaTestCutoff
#ifdef HASHED
        cutoff = hashed_cut(hashed, cutoff);
#endif
        if (surface.alpha < cutoff) {
            discard;
        }
        //@slot fragment.alpha
    }
#else
#ifdef HASHED
    if (textureSample(alpha_texture, alpha_sampler, in.uv).a < hashed_cut(hashed, material.alpha.x)) {
#else
    if (textureSample(alpha_texture, alpha_sampler, in.uv).a < material.alpha.x) {
#endif
        discard;
    }
#endif
#endif
#ifdef CLAMP
    let depth = (in.z + cascade.bias.z) / cascade.bias.w + cascade.bias.x;
    return clamp(depth, 0.0, 1.0);
#endif
}
#endif
