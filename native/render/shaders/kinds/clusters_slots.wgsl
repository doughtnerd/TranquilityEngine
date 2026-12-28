// A cluster around a material's vertex code (ruling R132 as amended; the review's K-b): the part of the clusters'
// vertex chunks between the pull and the stage's (`clusters_scene.wgsl`, `clusters_caster.wgsl`), in the modules that
// have such code. The code runs on the pulled vertex and is shown the cluster's own instance's matrix (not the bound
// instance's, which is not the cluster's), for the varyings it writes; where the vertex is drawn, in a view and in a
// shadow alike, is the cluster's. The calls are the composer's, around the material's own (`render_shader::kind`'s
// `SlotFrame`; the texts are `clusters::kernels`' `SLOT_FRAME`). The stage's part fills the variables; a corner that is
// not drawn leaves them 0, so its triangle is one point.
#ifdef SLOTS_VERTEX

// The cluster's instance's matrix, now and the frame before, and the vertex's place and normal by it.
var<private> cluster_slots_matrix: mat4x4f;
var<private> cluster_slots_before: mat4x4f;
var<private> cluster_slots_place: vec3f;
var<private> cluster_slots_normal: vec3f;

fn cluster_slots_fill(pulled: ClusterPulled) {
    cluster_slots_matrix = cluster_instances[pulled.instance].world;
    cluster_slots_before = cluster_instances[pulled.instance].previous;
    cluster_slots_place = (cluster_slots_matrix * vec4f(pulled.position, 1.0)).xyz;
#ifdef NORMAL
    cluster_slots_normal = world_normal(cluster_slots_matrix, pulled.normal);
#endif
}

// The matrix of the vertex the slots are shown (`SlotFrame`'s contract; a graph's `mycoWorldMatrix`).
fn kind_world() -> mat4x4f {
    return cluster_slots_matrix;
}

// First at `vertex.position`: no lightmap rectangle (a lightmapped mesh draws plain), for the bound instance's.
fn cluster_slots_position(vertex: ptr<function, VertexCtx>) {
    (*vertex).inst_st = vec4f(0.0);
}

// First at `vertex.world`: the world position and normal by the cluster's instance's matrix, for the template's by
// the bound instance's. The normal is the cluster's own: one that `vertex.position` changed is not kept.
fn cluster_slots_world(vertex: ptr<function, VertexCtx>) {
    (*vertex).pos_world = (cluster_slots_matrix * vec4f((*vertex).pos_local, 1.0)).xyz;
    (*vertex).normal = cluster_slots_normal;
}

// Last at `vertex.end`: the cluster's own, whatever the code left.
fn cluster_slots_end(vertex: ptr<function, VertexCtx>) {
    (*vertex).pos_world = cluster_slots_place;
    (*vertex).normal = cluster_slots_normal;
}
#endif
