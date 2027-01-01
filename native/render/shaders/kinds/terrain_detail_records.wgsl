// A terrain's details: the records and the place of a vertex (task D17a part 2): `render-core/src/terrain/details/
// layout.rs` in WGSL, name for name (`tests/terrain_details_wgsl.rs`), then what both vertex stages read: an
// instance, its row's record, and where the frame's camera, time and wind put a vertex of it. The first part of the
// details' `kind/vertex` and `kind/caster_vertex` chunks, so a view and a shadow map place a vertex with one function.
//
// Two buffers, which the text this one is part of declares: a draw's in its kind's group (`terrain_detail_buffers.wgsl`),
// a kernel's in its own (`virtual_shadows/details.wgsl`). `detail_frame` is the frame's: a header (the main camera's eye,
// the time and the wind, this frame's and the frame before's, and where the shadows that are kept were thinned from) and
// a record a row of table 30, at the row's index: its terrain's matrix, its kind's
// colours, distance and sway, the tier's density, its mesh's height. `detail_slots` is the host's instances, 16 words
// a slot: a draw's instance `i` is slot `i`, the plugin's matrix (in its terrain's own space) with its four `w` lanes
// holding the instance's thinning random, its colour noise and its row's index in table 30.

const DETAIL_FRAME_EYE: u32 = 0u;
const DETAIL_FRAME_TIME: u32 = 3u;
const DETAIL_FRAME_PREV_EYE: u32 = 4u;
const DETAIL_FRAME_PREV_TIME: u32 = 7u;
const DETAIL_FRAME_WIND: u32 = 8u;
const DETAIL_FRAME_PREV_WIND: u32 = 12u;
const DETAIL_FRAME_PULSE: u32 = 16u;
const DETAIL_FRAME_PREV_PULSE: u32 = 17u;
const DETAIL_FRAME_ORIGIN: u32 = 18u;
const DETAIL_FRAME_STILL_EYE: u32 = 20u;
const DETAIL_FRAME_PREV_STILL_EYE: u32 = 23u;
const DETAIL_FRAME_WORDS: u32 = 26u;
const DETAIL_ROW_WORLD: u32 = 0u;
const DETAIL_ROW_WORLD_WORDS: u32 = 12u;
const DETAIL_ROW_HEALTHY: u32 = 12u;
const DETAIL_ROW_GEOMETRY_FLAGS: u32 = 15u;
const DETAIL_ROW_DRY: u32 = 16u;
const DETAIL_ROW_DISTANCE: u32 = 19u;
const DETAIL_ROW_SWAY: u32 = 20u;
const DETAIL_ROW_DENSITY: u32 = 21u;
const DETAIL_ROW_HEIGHT: u32 = 22u;
const DETAIL_ROW_KEEPS_NORMALS: u32 = 23u;
const DETAIL_ROW_WORDS: u32 = 24u;
const DETAIL_SLOT_WORDS: u32 = 16u;
const DETAIL_INSTANCE_RANDOM: u32 = 3u;
const DETAIL_INSTANCE_NOISE: u32 = 7u;
const DETAIL_INSTANCE_ROW: u32 = 11u;

// The share of its instances a kind keeps at its far distance (the plugin's: `detailMaterial.ts`' FAR_DENSITY).
const DETAIL_FAR_DENSITY: f32 = 0.35;

fn detail_f32(at: u32) -> f32 {
    return bitcast<f32>(detail_frame[at]);
}

fn detail_vec3(at: u32) -> vec3f {
    return vec3f(detail_f32(at), detail_f32(at + 1u), detail_f32(at + 2u));
}

fn detail_vec4(at: u32) -> vec4f {
    return vec4f(detail_f32(at), detail_f32(at + 1u), detail_f32(at + 2u), detail_f32(at + 3u));
}

fn detail_slot_f32(at: u32) -> f32 {
    return bitcast<f32>(detail_slots[at]);
}

fn detail_slot_vec3(at: u32) -> vec3f {
    return vec3f(detail_slot_f32(at), detail_slot_f32(at + 1u), detail_slot_f32(at + 2u));
}

// One instance of a row, with what its row's record says of its kind and of its terrain.
struct DetailInstance {
    // The instance's matrix, origin-relative: its own (mesh units to metres in its terrain's own space) placed by
    // its terrain's (place, turn and scale: a detail stands in its terrain's axes).
    world: mat4x4f,
    // The two it is the product of: its terrain's matrix, and its own in its terrain's space (the wind's direction
    // is turned through each in its turn, `detail_wind`).
    terrain: mat4x4f,
    local: mat4x4f,
    // 0 to 1, fixed for the instance: under the kept share it is drawn.
    random: f32,
    // 0 to 1: how dry its tint is.
    noise: f32,
    // The kind's sway (0 to 1), the share of the instances the tier keeps near the camera, the mesh's height in
    // mesh units, and the metres of the world from the camera where the kind ends.
    sway: f32,
    density: f32,
    height: f32,
    distance: f32,
    // The word of `detail_frame` its row's record is at.
    record: u32,
}

// The matrix of the terrain of the row whose record is at word `record` (layout revision 13, `Terrain.world`): its
// three axes and then its place, three words each; affine, so its fourth row is 0, 0, 0, 1.
fn detail_terrain(record: u32) -> mat4x4f {
    let a = record + DETAIL_ROW_WORLD;
    return mat4x4f(
        vec4f(detail_vec3(a), 0.0),
        vec4f(detail_vec3(a + 3u), 0.0),
        vec4f(detail_vec3(a + 6u), 0.0),
        vec4f(detail_vec3(a + 9u), 1.0),
    );
}

// The matrix of the instance at word `at` of the slots, in its terrain's own space: the slot's sixteen words but the
// four `w` lanes, which hold the instance's own values where an affine matrix holds 0, 0, 0, 1.
fn detail_local(at: u32) -> mat4x4f {
    return mat4x4f(
        vec4f(detail_slot_vec3(at), 0.0),
        vec4f(detail_slot_vec3(at + 4u), 0.0),
        vec4f(detail_slot_vec3(at + 8u), 0.0),
        vec4f(detail_slot_vec3(at + 12u), 1.0),
    );
}

// `m * v`.
fn detail_through(m: mat4x4f, v: vec4f) -> vec4f {
    return m[0] * v.x + m[1] * v.y + m[2] * v.z + m[3] * v.w;
}

// A slot outside the buffer, or one whose row is past the frame's records, is an instance of density 0, which
// `detail_place` shrinks to nothing: a row whose range the host did not write (the core counts and says it) draws
// nothing, whatever the device answers a read past a buffer's end with.
fn detail_instance(instance: u32) -> DetailInstance {
    var out: DetailInstance;
    let at = instance * DETAIL_SLOT_WORDS;
    if (at + DETAIL_SLOT_WORDS > arrayLength(&detail_slots)) {
        return out;
    }
    let record = DETAIL_FRAME_WORDS + detail_slots[at + DETAIL_INSTANCE_ROW] * DETAIL_ROW_WORDS;
    if (record + DETAIL_ROW_WORDS > arrayLength(&detail_frame)) {
        return out;
    }
    // the terrain's matrix times the instance's, a column at a time (a sum of the terrain's columns: what the
    // product is, written so that the tests' evaluator, which multiplies no two matrices, runs it)
    let terrain = detail_terrain(record);
    let local = detail_local(at);
    out.world = mat4x4f(
        detail_through(terrain, local[0]),
        detail_through(terrain, local[1]),
        detail_through(terrain, local[2]),
        detail_through(terrain, local[3]),
    );
    out.terrain = terrain;
    out.local = local;
    out.random = detail_slot_f32(at + DETAIL_INSTANCE_RANDOM);
    out.noise = detail_slot_f32(at + DETAIL_INSTANCE_NOISE);
    out.sway = detail_f32(record + DETAIL_ROW_SWAY);
    out.density = detail_f32(record + DETAIL_ROW_DENSITY);
    out.height = detail_f32(record + DETAIL_ROW_HEIGHT);
    out.distance = detail_f32(record + DETAIL_ROW_DISTANCE);
    out.record = record;
    return out;
}

// The instance's matrix, origin-relative.
fn detail_world(instance: DetailInstance) -> mat4x4f {
    return instance.world;
}

// A lattice point's value, 0 to 1: an integer hash (PCG's output step over the two coordinates), so the gusts are
// the same on every device and at any distance from the origin. (The plugin's Babylon shader hashed with the
// fraction of a large multiple of a sine, whose value depends on the device's `sin` and loses its bits as the
// lattice point grows with the time: not the reference here, ruling R107.)
fn detail_hash(p: vec2i) -> f32 {
    var h = bitcast<u32>(p.x) * 747796405u + 2891336453u;
    h = (h ^ bitcast<u32>(p.y)) * 277803737u;
    h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
    h = (h >> 22u) ^ h;
    return f32(h >> 8u) / 16777216.0;
}

// Value noise over the lattice, smoothed: 0 to 1.
fn detail_noise(p: vec2f) -> f32 {
    let cell = floor(p);
    let f = p - cell;
    let u = f * f * (3.0 - 2.0 * f);
    let i = vec2i(cell);
    let low = mix(detail_hash(i), detail_hash(i + vec2i(1, 0)), u.x);
    let high = mix(detail_hash(i + vec2i(0, 1)), detail_hash(i + vec2i(1, 1)), u.x);
    return mix(low, high, u.y);
}

// The wind's direction `along` (the world's, a unit) in an instance's mesh space, as the plugin's own shader turns
// it (`detailMaterial.ts`' `mycoDirT` and `mycoDirM`): into the terrain's space through the terrain's axes over the
// square of its x axis' length (the inverse of the matrix of a terrain scaled alike along its axes), then into mesh
// space through the instance's axes over its up axis' length. So a blade leans by a share of its height as it stands
// in its terrain's own metres, and a terrain scaled up does not lean its blades further in the world. A terrain
// scaled by axis leans them a little off the wind, as on the plugin's own path.
fn detail_wind(terrain: mat4x4f, local: mat4x4f, along: vec3f) -> vec3f {
    let tx = terrain[0].xyz;
    let in_terrain = vec3f(dot(tx, along), dot(terrain[1].xyz, along), dot(terrain[2].xyz, along)) / max(dot(tx, tx), 1e-8);
    let up = local[1].xyz;
    return vec3f(dot(local[0].xyz, in_terrain), dot(up, in_terrain), dot(local[2].xyz, in_terrain)) / max(sqrt(dot(up, up)), 1e-4);
}

// The share of its size an instance is drawn at, seen from `eye` (origin-relative): 0 where it is not drawn.
//
// The distance fade runs over the last fifth of the kind's distance. The thinning keeps the instances whose random
// is under a share that falls from the tier's density at a quarter of the distance to `DETAIL_FAR_DENSITY` of it at
// the end, each over a band of 0.04, so an instance shrinks away and never pops.
fn detail_share(instance: DetailInstance, eye: vec3f) -> f32 {
    let far = max(instance.distance, 1e-3);
    let d = distance(instance.world[3].xyz, eye);
    let fade = clamp((far - d) / (0.2 * far), 0.0, 1.0);
    let keep = instance.density * mix(1.0, DETAIL_FAR_DENSITY, smoothstep(0.25 * far, far, d));
    let thin = 1.0 - smoothstep(keep - 0.04, keep, instance.random);
    return fade * thin;
}

// Where the vertex `p` (mesh units) of `instance` is drawn with one frame's camera, time and wind: xyz the vertex in
// mesh units, bent by the wind and shrunk towards the instance's origin; w the share it is shrunk to, 0 where the
// instance is not drawn (past the kind's distance, or thinned away).
//
// `eye_time`: the camera's eye (origin-relative) and the time in seconds. `wind`: its direction (x, z, unit), its
// strength and its turbulence. `pulse`: hertz. `origin`: the render origin's x and z, so the gusts are read at the
// instance's place in the world and do not move with the render origin.
//
// The bend grows with the square of the height along the mesh, by the wind's strength, a gust (noise that travels with
// the wind, and a pulse) and a flutter of the instance's own, and the tip is lowered by what the arc takes.
// (`detail_bend_most` is the most it comes to.)
fn detail_place(p: vec3f, instance: DetailInstance, eye_time: vec4f, wind: vec4f, pulse: f32, origin: vec2f) -> vec4f {
    // the instance's root in the world, where the camera and the gusts are
    let root = instance.world[3].xyz;
    let height = max(instance.height, 1e-3);
    let t = clamp(p.y / height, 0.0, 1.0);
    let dir = wind.xy;
    let time = eye_time.w;
    let at = root.xz + origin;
    let gust_noise = detail_noise(at * 0.045 - dir * time * (0.6 + 0.12 * wind.z));
    let beat = 0.5 + 0.5 * sin(6.2831853 * pulse * time - dot(at, dir) * 0.06);
    let gust = wind.z * wind.w * ((gust_noise * 2.0 - 1.0) * 0.8 + (beat - 0.5) * 0.6);
    let flutter = sin(time * (5.0 + 3.0 * instance.random) + instance.random * 40.0) * 0.12 * wind.z * wind.w;
    let bend = clamp((wind.z + gust + flutter) * 0.06, -0.3, 0.9) * instance.sway;
    let dir_mesh = detail_wind(instance.terrain, instance.local, vec3f(dir.x, 0.0, dir.y));
    let off = dir_mesh * (t * t * bend * height);
    var q = p + off;
    q.y -= 0.5 * dot(off, off) / height;
    let share = detail_share(instance, eye_time.xyz);
    return vec4f(q * share, share);
}

// The most `detail_place` bends by, either way, in a wind: the strength, 0.8 and 0.3 of its turbulence in gusts and 0.12
// in the flutter.
fn detail_bend_most(wind: vec4f, sway: f32) -> f32 {
    return min(0.06 * abs(wind.z) * (1.0 + 1.22 * abs(wind.w)), 0.9) * abs(sway);
}

// The vertex this frame, and the frame before (the header's `PREV` values: the frame before's camera, time and
// wind, with that frame's eye in this frame's render space; they are this frame's own after a gap).
fn detail_now(p: vec3f, instance: DetailInstance) -> vec4f {
    let origin = vec2f(detail_f32(DETAIL_FRAME_ORIGIN), detail_f32(DETAIL_FRAME_ORIGIN + 1u));
    return detail_place(p, instance, detail_vec4(DETAIL_FRAME_EYE), detail_vec4(DETAIL_FRAME_WIND), detail_f32(DETAIL_FRAME_PULSE), origin);
}

fn detail_before(p: vec3f, instance: DetailInstance) -> vec4f {
    let origin = vec2f(detail_f32(DETAIL_FRAME_ORIGIN), detail_f32(DETAIL_FRAME_ORIGIN + 1u));
    return detail_place(p, instance, detail_vec4(DETAIL_FRAME_PREV_EYE), detail_vec4(DETAIL_FRAME_PREV_WIND), detail_f32(DETAIL_FRAME_PREV_PULSE), origin);
}

// The vertex in a shadow that is kept over frames: as it stands without a wind, shrunk as from the place such shadows
// are thinned from, which follows the camera in steps.
fn detail_still(p: vec3f, instance: DetailInstance) -> vec4f {
    let share = detail_share(instance, detail_vec3(DETAIL_FRAME_STILL_EYE));
    return vec4f(p * share, share);
}
