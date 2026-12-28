// A crowd around a material's vertex code (ruling R132 as amended): the part of each crowd kind's vertex chunks between
// the tier's own and the stage's (`crowd_scene.wgsl`, `crowd_caster.wgsl`), in the modules that have such code. The
// code runs on the agent's posed vertex and is shown the agent's matrix, for the varyings it writes; where the vertex is
// drawn, in a view and in a shadow alike, is the crowd's. The calls are the composer's, around the material's own
// (`render_shader::kind`'s `SlotFrame`; the texts are `crowds::kernels`' `SLOT_FRAME`). The stage's part fills the
// variables; a corner that is not drawn leaves them 0, so its triangle is one point.
#ifdef SLOTS_VERTEX

// The agent's matrix, and the vertex's place and normal by it.
var<private> crowd_world: mat4x4f;
var<private> crowd_place: vec3f;
var<private> crowd_normal: vec3f;

fn crowd_slots_fill(world: mat4x4f, local: CrowdLocal) {
    crowd_world = world;
    crowd_place = (world * vec4f(local.position, 1.0)).xyz;
    crowd_normal = normalize((world * vec4f(local.normal, 0.0)).xyz);
}

// The matrix of the vertex the slots are shown (`SlotFrame`'s contract; a graph's `mycoWorldMatrix`).
fn kind_world() -> mat4x4f {
    return crowd_world;
}

// First at `vertex.position`: no lightmap rectangle (no agent is lightmapped), for the bound instance's.
fn crowd_slots_position(vertex: ptr<function, VertexCtx>) {
    (*vertex).inst_st = vec4f(0.0);
}

// First at `vertex.world`: the world position and normal by the agent's matrix, for the template's by the
// bound instance's. The normal is the crowd's own: one that `vertex.position` changed is not kept.
fn crowd_slots_world(vertex: ptr<function, VertexCtx>) {
    (*vertex).pos_world = (crowd_world * vec4f((*vertex).pos_local, 1.0)).xyz;
    (*vertex).normal = crowd_normal;
}

// Last at `vertex.end`: the crowd's own, whatever the code left.
fn crowd_slots_end(vertex: ptr<function, VertexCtx>) {
    (*vertex).pos_world = crowd_place;
    (*vertex).normal = crowd_normal;
}
#endif
