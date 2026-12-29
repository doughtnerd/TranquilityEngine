// A terrain's details: the records and the place of a vertex (task D17a part 2): `render-core/src/terrain/details/
// layout.rs` in WGSL, name for name (`tests/terrain_details_wgsl.rs`), then what both vertex stages read: an
// instance, its row's record, and where the frame's camera, time and wind put a vertex of it. The first part of the
// details' `kind/vertex` and `kind/caster_vertex` chunks, so a view and a shadow map place a vertex with one function.
//
// Two buffers. `detail_frame` is the frame's: a header (the main camera's eye, the time and the wind, this frame's
// and the frame before's) and a record a row of table 30, at the row's index. `detail_slots` is the host's instances,
// 16 words a slot: a draw's instance `i` is slot `i`, the plugin's matrix with its four `w` lanes holding the
// instance's thinning random, its colour noise and the slot of its row's head (the slot before the row's first
// instance: the row's index, the kind's sway, the tier's density, the mesh's height).

const DETAIL_FRAME_EYE: u32 = 0u;
const DETAIL_FRAME_TIME: u32 = 3u;
const DETAIL_FRAME_PREV_EYE: u32 = 4u;
const DETAIL_FRAME_PREV_TIME: u32 = 7u;
const DETAIL_FRAME_WIND: u32 = 8u;
const DETAIL_FRAME_PREV_WIND: u32 = 12u;
const DETAIL_FRAME_PULSE: u32 = 16u;
const DETAIL_FRAME_PREV_PULSE: u32 = 17u;
const DETAIL_FRAME_ORIGIN: u32 = 18u;
const DETAIL_FRAME_WORDS: u32 = 20u;
const DETAIL_ROW_ORIGIN: u32 = 0u;
const DETAIL_ROW_GEOMETRY_FLAGS: u32 = 3u;
const DETAIL_ROW_DISTANCE: u32 = 4u;
const DETAIL_ROW_HEALTHY: u32 = 8u;
const DETAIL_ROW_DRY: u32 = 12u;
const DETAIL_ROW_WORDS: u32 = 16u;
const DETAIL_SLOT_WORDS: u32 = 16u;
const DETAIL_INSTANCE_RANDOM: u32 = 3u;
const DETAIL_INSTANCE_NOISE: u32 = 7u;
const DETAIL_INSTANCE_HEAD: u32 = 11u;
const DETAIL_HEAD_ROW: u32 = 0u;
const DETAIL_HEAD_WIND: u32 = 1u;
const DETAIL_HEAD_DENSITY: u32 = 2u;
const DETAIL_HEAD_HEIGHT: u32 = 3u;

// The share of its instances a kind keeps at its far distance (the plugin's: `detailMaterial.ts`' FAR_DENSITY).
const DETAIL_FAR_DENSITY: f32 = 0.35;

@group(2) @binding(8) var<storage, read> detail_frame: array<u32>;
@group(2) @binding(9) var<storage, read> detail_slots: array<u32>;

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

// One instance of a row, with what its row's head and record say of its kind.
struct DetailInstance {
    // The instance's matrix in its terrain's own space (mesh units to metres from the terrain's corner).
    local: mat4x4f,
    // The terrain's corner, origin-relative.
    corner: vec3f,
    // 0 to 1, fixed for the instance: under the kept share it is drawn.
    random: f32,
    // 0 to 1: how dry its tint is.
    noise: f32,
    // The kind's sway (0 to 1), the share of the instances the tier keeps near the camera, the mesh's height in
    // mesh units, and the metres from the camera where the kind ends.
    sway: f32,
    density: f32,
    height: f32,
    distance: f32,
    // The word of `detail_frame` its row's record is at.
    record: u32,
}

// A slot outside the buffer, a head outside it, or a row past the frame's records, is an instance of density 0,
// which `detail_place` shrinks to nothing: a row whose range the host did not write (the core counts and says it)
// draws nothing, whatever the device answers a read past a buffer's end with.
fn detail_instance(instance: u32) -> DetailInstance {
    var out: DetailInstance;
    let slots = arrayLength(&detail_slots);
    let at = instance * DETAIL_SLOT_WORDS;
    if (at + DETAIL_SLOT_WORDS > slots) {
        return out;
    }
    let head = detail_slots[at + DETAIL_INSTANCE_HEAD] * DETAIL_SLOT_WORDS;
    if (head + DETAIL_SLOT_WORDS > slots) {
        return out;
    }
    let record = DETAIL_FRAME_WORDS + detail_slots[head + DETAIL_HEAD_ROW] * DETAIL_ROW_WORDS;
    if (record + DETAIL_ROW_WORDS > arrayLength(&detail_frame)) {
        return out;
    }
    out.local = mat4x4f(
        vec4f(detail_slot_vec3(at), 0.0),
        vec4f(detail_slot_vec3(at + 4u), 0.0),
        vec4f(detail_slot_vec3(at + 8u), 0.0),
        vec4f(detail_slot_vec3(at + 12u), 1.0),
    );
    out.corner = detail_vec3(record + DETAIL_ROW_ORIGIN);
    out.random = detail_slot_f32(at + DETAIL_INSTANCE_RANDOM);
    out.noise = detail_slot_f32(at + DETAIL_INSTANCE_NOISE);
    out.sway = detail_slot_f32(head + DETAIL_HEAD_WIND);
    out.density = detail_slot_f32(head + DETAIL_HEAD_DENSITY);
    out.height = detail_slot_f32(head + DETAIL_HEAD_HEIGHT);
    out.distance = detail_f32(record + DETAIL_ROW_DISTANCE);
    out.record = record;
    return out;
}

// The instance's matrix, origin-relative: its terrain stands upright at its corner (table 28 holds no turn).
fn detail_world(instance: DetailInstance) -> mat4x4f {
    var world = instance.local;
    world[3] = vec4f(world[3].xyz + instance.corner, 1.0);
    return world;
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

// Where the vertex `p` (mesh units) of `instance` is drawn with one frame's camera, time and wind: xyz the vertex in
// mesh units, bent by the wind and shrunk towards the instance's origin; w the share it is shrunk to, 0 where the
// instance is not drawn (past the kind's distance, or thinned away).
//
// `eye_time`: the camera's eye (origin-relative) and the time in seconds. `wind`: its direction (x, z, unit), its
// strength and its turbulence. `pulse`: hertz. `origin`: the render origin's x and z, so the gusts are read at the
// instance's place in the world and do not move with the render origin.
//
// The distance fade runs over the last fifth of the kind's distance. The thinning keeps the instances whose random
// is under a share that falls from the tier's density at a quarter of the distance to `DETAIL_FAR_DENSITY` of it at
// the end, each over a band of 0.04, so an instance shrinks away and never pops. The bend grows with the square of
// the height along the mesh, by the wind's strength, a gust (noise that travels with the wind, and a pulse) and a
// flutter of the instance's own, and the tip is lowered by what the arc takes.
fn detail_place(p: vec3f, instance: DetailInstance, eye_time: vec4f, wind: vec4f, pulse: f32, origin: vec2f) -> vec4f {
    let far = max(instance.distance, 1e-3);
    let root = instance.local[3].xyz + instance.corner;
    let d = distance(root, eye_time.xyz);
    let fade = clamp((far - d) / (0.2 * far), 0.0, 1.0);
    let keep = instance.density * mix(1.0, DETAIL_FAR_DENSITY, smoothstep(0.25 * far, far, d));
    let thin = 1.0 - smoothstep(keep - 0.04, keep, instance.random);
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
    // the wind's direction in mesh space, a unit for an instance scaled alike along its axes
    let x = instance.local[0].xyz;
    let y = instance.local[1].xyz;
    let z = instance.local[2].xyz;
    let along = vec3f(dir.x, 0.0, dir.y);
    let dir_mesh = vec3f(dot(x, along), dot(y, along), dot(z, along)) / max(length(y), 1e-4);
    let off = dir_mesh * (t * t * bend * height);
    var q = p + off;
    q.y -= 0.5 * dot(off, off) / height;
    let share = fade * thin;
    return vec4f(q * share, share);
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
