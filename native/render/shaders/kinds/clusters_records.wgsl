// The clusters' records and constants (task D8b'): `render-core/src/clusters/layout.rs` in WGSL, name for name.
// Every clusters kernel starts with this text (`clusters/kernels.rs` puts the parts together), and
// `render-core/tests/clusters_wgsl.rs` compares each constant here with the layout's.

const NONE: u32 = 4294967295u;
const NODE_CHILDREN: u32 = 8u;
const CHILD_LEAF: u32 = 2147483648u;
const CHILD_EMPTY: u32 = 4294967295u;
const GROUP_RESIDENT: u32 = 1u;
const TRIANGLES_MASK: u32 = 255u;
const SURFACE_SHIFT: u32 = 8u;
const SURFACE_MASK: u32 = 65535u;
const FINER_RESIDENT: u32 = 2147483648u;
const INSTANCE_CASTS: u32 = 1u;
const INSTANCE_OCCLUDABLE: u32 = 2u;
const INSTANCE_HIDDEN: u32 = 4u;
const INSTANCE_MIRRORED: u32 = 8u;
// A moving caster, by the casters stage's rule: what a shadow view's `casters` splits by (task D8b4).
const INSTANCE_MOVING: u32 = 16u;
// The same by the local maps' rule: what a local light's view splits by (task K49).
const INSTANCE_LOCAL_MOVING: u32 = 32u;
const BIN_MAP_WORDS: u32 = 2u;
const BIN_SET_SHADOW: u32 = 1u;
const MAX_PLANES: u32 = 12u;
const VIEW_ORTHOGRAPHIC: u32 = 1u;
const VIEW_OCCLUSION: u32 = 2u;
// `min_size` is a radius in metres, whatever the distance: a cascade's small-caster rule (R113a).
const VIEW_SIZE_FIXED: u32 = 4u;
// A local light's map or face (task K49): the local maps' mover rule, and an error in the map's own texels.
const VIEW_LOCAL: u32 = 8u;
// A view's `casters`: every instance, or only the still ones, or only the moving ones.
const CASTERS_STILL: u32 = 1u;
const CASTERS_MOVING: u32 = 2u;
const PHASE_LATE: u32 = 1u;
const QUEUES_A_VIEW: u32 = 5u;
const QUEUE_CLUSTERS: u32 = 0u;
const QUEUE_VISIBLE: u32 = 1u;
const QUEUE_LATE_INSTANCES: u32 = 2u;
const QUEUE_LATE_NODES: u32 = 3u;
const QUEUE_LATE_CLUSTERS: u32 = 4u;
const COUNTERS_WORDS: u32 = 16u;
const COUNTER_VISIBLE_INSTANCES: u32 = 0u;
const COUNTER_VISIBLE_CLUSTERS: u32 = 1u;
const COUNTER_TRIANGLES: u32 = 2u;
const COUNTER_TESTED_CLUSTERS: u32 = 3u;
// What a view's kernels had no room for, a word a cause and a phase: the early phase's, then the late phase's.
const COUNTER_DROPPED_NODES: u32 = 4u;
const COUNTER_DROPPED_CLUSTERS: u32 = 5u;
const COUNTER_DROPPED_VISIBLE: u32 = 6u;
const COUNTER_DROPPED_LATE_INSTANCES: u32 = 7u;
const COUNTER_DROPPED_LATE_NODES: u32 = 8u;
const COUNTER_DROPPED_LATE_CLUSTERS: u32 = 9u;
const COUNTER_LATE_DROPPED_NODES: u32 = 10u;
const COUNTER_LATE_DROPPED_CLUSTERS: u32 = 11u;
const COUNTER_LATE_DROPPED_VISIBLE: u32 = 12u;
// Clusters drawn while the group that refines them was wanted and out of the pool (R137).
const COUNTER_WANTED: u32 = 13u;
const DISPATCH_WORDS: u32 = 4u;
// What the cuts count is one buffer (`counted`): the views' counters from word 0, the scatter's sizes from
// `COUNTED_SIZES`, the streaming marks from `COUNTED_MARKS`.
const COUNTED_SIZES: u32 = 2304u;
const COUNTED_MARKS: u32 = 2880u;
const DRAW_ARGS_WORDS: u32 = 4u;
const MARKS_PER_32: u32 = 2u;
const MARK_WANTED: u32 = 0u;
const MARK_DRAWN: u32 = 1u;
const DRAW_VERTICES: u32 = 384u;
const WORKGROUP: u32 = 64u;
const WALK_STACK: u32 = 64u;
// The draw list's header is two planes of `LIST_BINS_MOST` words, a word a bin of the frame in each: a bin's first
// slot from word 0, its material's geometry flags from `LIST_FLAGS`.
const LIST_BINS_MOST: u32 = 262144u;
const LIST_HEADER_WORDS: u32 = 524288u;
const LIST_FLAGS: u32 = 262144u;
const PYRAMID_LEVELS_MOST: u32 = 12u;

// A view's block: its record and the kernels' parameters for it (`VIEW_*`, 112 words).
struct View {
    planes: array<vec4f, 12>,
    clip: mat4x4f,
    pyramid_clip: mat4x4f,
    eye: vec4f,
    pixel_scale: f32,
    pixel_error: f32,
    near: f32,
    min_size: f32,
    plane_count: u32,
    flags: u32,
    bin_set: u32,
    layers: u32,
    visible_first: u32,
    visible_capacity: u32,
    first_bin: u32,
    first_queue: u32,
    index: u32,
    instances: u32,
    bins: u32,
    phase: u32,
    pyramid_width: u32,
    pyramid_height: u32,
    unproject_a: f32,
    unproject_b: f32,
    pyramid_first: u32,
    pyramid_top: u32,
    // Which casters a shadow view takes (`CASTERS_*`; 0: every instance).
    casters: u32,
    // A cascade's texel in metres, which a proxy's `caster_texel` is held against (0: nothing is held back).
    texel: f32,
    // A local light's view: the cosine from its axis to its corner.
    corner: f32,
    pad0: u32,
    pad1: u32,
    pad2: u32,
}

// What the late phase tells the next frame's early phase (`LATE_STATE_*`, 4 words): whether its kernels ran.
struct LateState {
    ran: u32,
    pad0: u32,
    pad1: u32,
    pad2: u32,
}

struct NodeSlot {
    sphere: vec4f,
    box_min: vec3f,
    error: f32,
    box_max: vec3f,
    child: u32,
}

struct Group {
    first_cluster: u32,
    clusters: u32,
    page: u32,
    flags: u32,
}

struct Cluster {
    sphere: vec4f,
    box_min: vec3f,
    error: f32,
    box_max: vec3f,
    packed: u32,
    vertex: u32,
    index: u32,
    group: u32,
    refined: u32,
}

struct ClusterInstance {
    world: mat4x4f,
    previous: mat4x4f,
    scale_offset: vec4f,
    box_min: vec3f,
    error_scale: f32,
    box_max: vec3f,
    // The least texel, in metres, of a cascade it casts into (an HLOD proxy's; 0: every map).
    caster_texel: f32,
    first_bin: u32,
    flags: u32,
    layers: u32,
    // The first node of its model's hierarchy (`NONE`: the store has not the model).
    root: u32,
}

// An item of a queue, and a slot of the draw list: an instance, and a node or a cluster.
struct Item {
    instance: u32,
    index: u32,
}

struct Bounds {
    lo: vec3f,
    hi: vec3f,
}
