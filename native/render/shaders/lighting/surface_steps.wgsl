// The footprint of a pixel on a surface (task D9b), which a cookie's level is chosen by (`lighting/cookies.wgsl`).

// How far `p` moves along its surface's plane for a pixel to the right, and for one down.
fn pixel_steps(p: LitPoint) -> PixelSteps {
    let m = view.view_projection;
    let clip = m * vec4f(p.position, 1.0);
    let ahead = vec3f(m[0].w, m[1].w, m[2].w);
    // how a pixel's place changes with the world's: these two and the plane are the step's three equations
    let scale = lighting.rect.zw * 0.5 / clip.w;
    let across = (vec3f(m[0].x, m[1].x, m[2].x) - ahead * (clip.x / clip.w)) * scale.x;
    let along = (vec3f(m[0].y, m[1].y, m[2].y) - ahead * (clip.y / clip.w)) * scale.y;
    let right = cross(along, p.geometric_normal);
    let down = cross(p.geometric_normal, across);
    // (a surface seen edge on has a step without end: the last level)
    let whole = max(abs(dot(across, right)), 1e-20);
    return PixelSteps(right / whole, down / whole);
}
