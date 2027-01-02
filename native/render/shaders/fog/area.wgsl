// The light an area light gives a place in the air (CM4, task D12a). Air faces nowhere: it takes light from all round, each
// way alike, so what counts is the whole of the sky the shape fills, its solid angle. `lighting/area.wgsl`'s integrals are a
// surface's, whose cosine dims what comes from the side and whose horizon cuts it off: of a tube close by they gave the fog
// too little, and took six times the work (24 neon tubes were 18 of the 29 ms a city's fog took).

// What the two triangles of a rectangle fill of the sky, steradians (Van Oosterom and Strackee 1983, "The solid angle of a
// plane triangle"). `c`: to its centre; `x`, `y`: its half axes.
fn rectangle_angle(c: vec3f, x: vec3f, y: vec3f) -> f32 {
    let q0 = c - x - y;
    let q1 = c + x - y;
    let q2 = c + x + y;
    let q3 = c - x + y;
    let l = vec4f(length(q0), length(q1), length(q2), length(q3));
    // (six times each triangle's volume with the place, which its plane's height gives without a difference of like numbers)
    let volume = 4.0 * abs(dot(c, cross(x, y)));
    let across = dot(q0, q2);
    let first = atan2(volume, l.x * l.y * l.z + dot(q0, q1) * l.z + dot(q1, q2) * l.x + across * l.y);
    let second = atan2(volume, l.x * l.z * l.w + across * l.w + dot(q2, q3) * l.x + dot(q3, q0) * l.z);
    return 2.0 * (first + second);
}

// What of `light`'s colour reaches `place`: the steradians its shape fills there, and what its cookie lets through. A disc is
// the square of its area. A tube is its side, as wide as an endless one's and as long as its two ends stand apart as seen
// from there, and the end that faces the place, as a square too.
fn area_in_air(light: Light, place: vec3f) -> vec3f {
    var c = light.position - place;
    var x = light.tangent * (light.size.x * 0.5);
    var y = cross(light.direction, light.tangent) * (light.size.y * 0.5);
    // (half a side of the square of a circle of radius 1)
    let squared = 0.886226925;
    var side = 0.0;
    var has_face = true;
    if (light.shape == AREA_DISC) {
        x *= squared;
        y *= squared;
    } else if (light.shape == AREA_TUBE) {
        let half_length = light.size.x * 0.5;
        let radius = light.size.y * 0.5;
        let along = dot(c, light.tangent);
        let off = c - light.tangent * along;
        let apart = dot(off, off);
        let begins = along - half_length;
        let ends = along + half_length;
        // (the side that is seen is nearer than the axis: by this on average)
        let to_side = max(sqrt(apart), radius) - radius * 0.785398163;
        let near = max(to_side * to_side, 1e-12);
        let length_seen = ends / sqrt(ends * ends + near) - begins / sqrt(begins * begins + near);
        side = 2.0 * atan2(radius, sqrt(max(apart - radius * radius, 0.0))) * length_seen;
        // past an end, that end
        let past = max(begins, -ends);
        c = off + light.tangent * past;
        x = y * squared;
        y = light.direction * (radius * squared);
        has_face = past > 0.0;
    }
    var through = vec3f(1.0);
    if (light.cookie != 0u && light.shape == AREA_RECTANGLE) {
        through = rectangle_cookie(light.cookie, c, x, y);
    }
    return through * (side + select(0.0, rectangle_angle(c, x, y), has_face));
}
