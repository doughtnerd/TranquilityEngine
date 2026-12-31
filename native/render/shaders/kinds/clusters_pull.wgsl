// The clusters' vertex pull (task D8b'): a bin's draw has no vertex of its own; every corner is read from the pool
// through the draw list. The first part of the clusters' `kind/vertex` and `kind/caster_vertex` chunks; its
// buffers are the kind's data (group 2, bindings 8 to 11; `passes/kinds/data.rs`). The twin:
// `render-core/src/clusters/twin.rs`' `pull`.
//
// From `src/engine/render/clusters/vertexPull.ts` (after Bevy's `visibility_buffer_hardware_raster.wesl`), which
// reads `instance_index` as a slot of the visible list (a bin's draw starts at its first slot). The core's device
// starts every indirect draw at instance 0, so here `instance_index` counts within the bin and the bin is read from
// the vertex index: a bin's draw starts at vertex `bin * DRAW_VERTICES` (`cluster_slot`). A corner of a triangle
// the cluster has not is given no area by the stage that calls this (`drawn`).

const DRAW_VERTICES: u32 = 384u;
const LIST_HEADER_WORDS: u32 = 524288u;
const LIST_FLAGS: u32 = 262144u;
const TRIANGLES_MASK: u32 = 255u;
const BLOCK_HEADER_WORDS: u32 = 9u;
const BLOCK_STREAMS: u32 = 0u;
const BLOCK_ORIGIN: u32 = 1u;
const BLOCK_STEP: u32 = 4u;
const BLOCK_UV_ORIGIN: u32 = 5u;
const BLOCK_UV_STEP: u32 = 7u;
const BLOCK_POSITION_WORDS: u32 = 2u;
const STREAM_NORMAL: u32 = 1u;
const STREAM_TANGENT: u32 = 2u;
const TANGENT_SIGN_BIT: u32 = 65536u;
const STREAM_UV: u32 = 4u;
const STREAM_LIGHTMAP_UV: u32 = 8u;
const STREAM_COLOR: u32 = 16u;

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
    caster_texel: f32,
    first_bin: u32,
    flags: u32,
    layers: u32,
    root: u32,
}

// The draw list (a header of a bin's first slot each and a bin's geometry flags each, then the slots), the
// instances, the clusters and the pool.
// In a page of the virtual shadow maps (PAGED) the pair the vertex is drawn for names the cluster and the caster: the
// list and the instances are not read.
#ifdef PAGED
#else
@group(2) @binding(8) var<storage, read> cluster_list: array<u32>;
@group(2) @binding(9) var<storage, read> cluster_instances: array<ClusterInstance>;
#endif
@group(2) @binding(10) var<storage, read> cluster_records: array<Cluster>;
@group(2) @binding(11) var<storage, read> cluster_pool: array<u32>;

struct ClusterPulled {
    position: vec3f,
    normal: vec3f,
    // The stored tangent (the review's K18): xyz the tangent, w its handedness; all 0 where the block has no tangents
    // (the mesh had none), which the scene passes read as none.
    tangent: vec4f,
    uv: vec2f,
#ifdef UV2
    // The second UV set, the lightmap's; 0 where the block has none.
    uv2: vec2f,
#endif
#ifdef VERTEX_COLOR
    // Linear; white where the block has no colours (a bin is coloured once one of its meshes is).
    colour: vec4f,
#endif
    // The cluster instance the corner is of.
    instance: u32,
    // The corner is of a triangle the cluster has.
    drawn: bool,
}

#ifdef PAGED
#else
// The word of the draw list that holds the slot a corner draws: its bin's first slot plus its instance.
fn cluster_slot(vertex_index: u32, instance_index: u32) -> u32 {
    return LIST_HEADER_WORDS + (cluster_list[vertex_index / DRAW_VERTICES] + instance_index) * 2u;
}

// The geometry flags of the bin a corner draws in (its material's: receives decals, planar receiver), which a
// mesh's draw reads from its instance's tags.
fn cluster_bin_flags(vertex_index: u32) -> u32 {
    return cluster_list[LIST_FLAGS + vertex_index / DRAW_VERTICES];
}
#endif

fn cluster_stream_count(bits: u32) -> u32 {
    return countOneBits(bits & 31u);
}

fn cluster_snorm16(bits: u32) -> f32 {
    var v = f32(bits);
    if (bits >= 32768u) {
        v = v - 65536.0;
    }
    return max(v / 32767.0, -1.0);
}

// A unit vector from two snorm16 halves, octahedral (Cigolle et al. 2014, listing 1); 0 is +z.
fn cluster_octahedral(word: u32) -> vec3f {
    var x = cluster_snorm16(word & 65535u);
    var y = cluster_snorm16(word >> 16u);
    let z = 1.0 - abs(x) - abs(y);
    if (z < 0.0) {
        let sx = select(1.0, -1.0, x < 0.0);
        let sy = select(1.0, -1.0, y < 0.0);
        let fx = (1.0 - abs(y)) * sx;
        y = (1.0 - abs(x)) * sy;
        x = fx;
    }
    return normalize(vec3f(x, y, z));
}

fn cluster_pool_f32(word: u32) -> f32 {
    return bitcast<f32>(cluster_pool[word]);
}

fn cluster_field(v: u32, streams: u32, stream: u32) -> u32 {
    if ((streams & stream) == 0u) {
        return 0u;
    }
    return cluster_pool[v + BLOCK_POSITION_WORDS + cluster_stream_count(streams & (stream - 1u))];
}

fn cluster_pull(vertex_index: u32, instance_index: u32) -> ClusterPulled {
    var out: ClusterPulled;
#ifdef PAGED
    out.instance = page_pair.caster;
    let cluster = cluster_records[page_pair.pool >> 2u];
#else
    let slot = cluster_slot(vertex_index, instance_index);
    out.instance = cluster_list[slot];
    let cluster = cluster_records[cluster_list[slot + 1u]];
#endif
    let corner = vertex_index % DRAW_VERTICES;
    out.drawn = (corner / 3u) < (cluster.packed & TRIANGLES_MASK);
    out.normal = vec3f(0.0, 0.0, 1.0);
    if (!out.drawn) {
        return out;
    }
    let byte = cluster.index + corner;
    let local = (cluster_pool[byte >> 2u] >> ((byte & 3u) * 8u)) & 255u;
    let block = cluster.vertex;
    let streams = cluster_pool[block + BLOCK_STREAMS];
    let v = block + BLOCK_HEADER_WORDS + local * (BLOCK_POSITION_WORDS + cluster_stream_count(streams));
    let w0 = cluster_pool[v];
    let w1 = cluster_pool[v + 1u];
    let origin = vec3f(cluster_pool_f32(block + BLOCK_ORIGIN), cluster_pool_f32(block + BLOCK_ORIGIN + 1u), cluster_pool_f32(block + BLOCK_ORIGIN + 2u));
    let grid = vec3f(f32(w0 & 2097151u), f32((w0 >> 21u) | ((w1 & 1023u) << 11u)), f32(w1 >> 10u));
    out.position = origin + grid * cluster_pool_f32(block + BLOCK_STEP);
    out.normal = cluster_octahedral(cluster_field(v, streams, STREAM_NORMAL));
    // octahedral as the normal, the bitangent's sign in the y half's lowest bit (set: -1), as the pages' writer
    // (`models/clusters/pages.ts`) packs it and the old renderer's pull (`render/clusters/vertexPull.ts`) reads it
    if ((streams & STREAM_TANGENT) != 0u) {
        let tangent = cluster_field(v, streams, STREAM_TANGENT);
        out.tangent = vec4f(cluster_octahedral(tangent), select(1.0, -1.0, (tangent & TANGENT_SIGN_BIT) != 0u));
    }
    let uv = cluster_field(v, streams, STREAM_UV);
    let uv_origin = vec2f(cluster_pool_f32(block + BLOCK_UV_ORIGIN), cluster_pool_f32(block + BLOCK_UV_ORIGIN + 1u));
    let uv_step = vec2f(cluster_pool_f32(block + BLOCK_UV_STEP), cluster_pool_f32(block + BLOCK_UV_STEP + 1u));
    out.uv = uv_origin + vec2f(f32(uv & 65535u), f32(uv >> 16u)) * uv_step;
#ifdef UV2
    out.uv2 = unpack2x16unorm(cluster_field(v, streams, STREAM_LIGHTMAP_UV));
#endif
#ifdef VERTEX_COLOR
    let colour = unpack4x8unorm(cluster_field(v, streams, STREAM_COLOR));
    out.colour = select(colour, vec4f(1.0), (streams & STREAM_COLOR) == 0u);
#endif
    return out;
}
