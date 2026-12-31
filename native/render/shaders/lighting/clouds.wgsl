// The shadow of the sky's clouds on the sun that shines through them (task D12b's chunk). Absent: `lighting.clouds.z` is 0.
// It is of the sun's own light (`sun_light`), so a surface, the froxels and the analytic fog are dimmed by one definition.
//
// THE MAP is level 0 of `lighting_luts` (`render_shader::lighting::table`): what the clouds let through to each place of
// the ground in a square about the camera (`sky/shade.wgsl`). A place over the ground is on the ray of another place of
// the ground, on which it is looked up; one outside the square has the shadow at its middle, over its last tenth.

const CLOUD_SHADOW_LEVEL: f32 = 0.0;

fn clouds_over(uv: vec2f) -> f32 {
    return textureSampleLevel(lighting_luts, linear_clamp, uv, CLOUD_SHADOW_LEVEL).r;
}

// What the clouds let through of sun `at` of the view's row to `position`, world space, origin-relative.
fn cloud_shadow(at: u32, position: vec3f) -> f32 {
    if (lighting.clouds.z == 0.0 || f32(at) != lighting.clouds.w) {
        return 1.0;
    }
    let ground = position.xz - lighting.cloud_sun.xy * max(position.y + lighting.cloud_sun.z, 0.0);
    let from_middle = (ground - lighting.clouds.xy) * lighting.clouds.z;
    let inside = clamp((0.5 - max(abs(from_middle.x), abs(from_middle.y))) * 10.0, 0.0, 1.0);
    if (inside == 0.0) {
        return clouds_over(vec2f(0.5));
    }
    return mix(clouds_over(vec2f(0.5)), clouds_over(from_middle + 0.5), inside);
}
