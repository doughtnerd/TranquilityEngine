// The fog a blended surface has over it (task D12b's chunk; ruling R165: over an opaque surface it is one pass of its own,
// after the reflections, so an opaque variant calls neither). Absent: `LIGHTING_FOG_DISTANCE` and `LIGHTING_FOG_HEIGHT`
// are clear.

// `colour` at `p` behind the World's distance fog (`lighting.fog_colour`, `lighting.fog`).
fn distance_fog(colour: vec3f, p: LitPoint) -> vec3f {
    return colour;
}

// `colour` at `p` behind its height fog (`lighting.height_fog`, `lighting.height_fog_colour`).
fn height_fog(colour: vec3f, p: LitPoint) -> vec3f {
    return colour;
}
