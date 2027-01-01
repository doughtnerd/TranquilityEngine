// The light the fog scatters (CM4, task D12a): the first of its three kernels (Wronski 2014, "Volumetric fog: Unified,
// compute shader based solution to atmospheric scattering"; Unreal's `VolumetricFog.usf`). A froxel's medium is the mean
// of the points it is read at in its slice; it is lit once (four times where the frame before did not have it, below), by
// the lights a surface there would be lit by, through the same functions (`lighting/`): the suns with their cascades, every local light of the cluster with its falloff, its
// cone, its profile, its cookie and its own shadow, and the ambient light. So a light has one definition.
//
//   scatter    rgb: the light scattered to the camera a metre; a: the light taken a metre
//
// Unreal makes the medium in a pass of its own (`VoxelizeFogVolumePS`, for materials) and has its lights that cast a
// shadow drawn into the grid one by one, before the kernel; here both are read where they are needed.
#include <fog/view>
#include <fog/phase>
#include <lighting/group>
#include <lighting/brdf>
#include <lighting/cascades>
#include <lighting/local_shadows>
#include <lighting/pages>
#include <lighting/area>
#include <lighting/cookies>
#include <lighting/clouds>
#include <lighting/lights>
#include <lighting/ibl>
#include <lighting/captures>
#include <lighting/screen>
#include <fog/media>

// The light of the many lights' table that a froxel of two of the fog's slices turns to the camera, its slices side by
// side (`render-core/src/passes/many_lights/volume.rs`), in a view that has it: `view.ambient.w` slices a row, below 0
// where its froxels cover two of the fog's columns and rows as well.
@group(1) @binding(4) var many_volume: texture_2d<f32>;

@group(2) @binding(0) var scattered: texture_storage_3d<rgba16float, write>;

const PI: f32 = 3.14159265;

// The footprint of what is lit here, which a cookie's level is chosen by: to the froxels beside it, at its own depth.
fn pixel_steps(p: LitPoint) -> PixelSteps {
    let depth = select(view_depth(view.view, p.position), 1.0, view.eye.w == 1.0);
    let across = view.place.xy * (view.slicing.w * depth);
    return PixelSteps(view.world[0].xyz * across.x, view.world[1].xyz * across.y);
}

// The virtual shadow maps' pools and page table, of the pass's own: the maps of the lights that have theirs stand in the lighting's group.
@group(1) @binding(1) var kept_pages: texture_depth_2d_array;
@group(1) @binding(2) var composed_pages: texture_depth_2d_array;
@group(1) @binding(3) var<storage, read> page_table: array<vec2u>;

fn pool_depth(composed: bool, texel: vec2i) -> f32 {
    if (composed) {
        return textureLoad(composed_pages, texel, 0, 0);
    }
    return textureLoad(kept_pages, texel, 0, 0);
}

fn page_entry(entry: u32) -> vec2u {
    return page_table[entry];
}

// The shadow of `source` at `position`, of the virtual shadow maps' pages, as wide as a froxel there: the columns asked for
// the sun's of that width.
fn paged_shadow(source: Light, position: vec3f) -> f32 {
    let depth = select(max(view_depth(view.view, position), 0.0), 1.0, view.eye.w == 1.0);
    let footprint = abs(view.place.x) * view.slicing.w * depth;
    if (source.kind == LIGHT_SUN) {
        return paged_sun_in_air(position, footprint);
    }
    return paged_local(source.shadow & 0x7fffu, position, vec3f(0.0), footprint);
}

// The inverse square of the way `offset` to a light, as a froxel has it that is lit at one place of many: held within a
// bound by half the froxel's width, which gives back the light that it takes, and its exact mean over the froxel's
// `slice` along the view's `ray` (how far on it the slice begins before the place, ends after it, and that half width,
// metres). `src/engine/render/fog/froxelFalloff.ts` explains it and measures it against a distance widened by the froxel's size.
fn froxel_falloff(offset: vec3f, ray: vec3f, slice: vec3f) -> f32 {
    let along = dot(offset, ray);
    let off = offset - ray * along;
    let width = max(slice.z * slice.z, 1e-6);
    let q = dot(off, off) + width;
    let a = -slice.x - along;
    let b = slice.y - along;
    let angle = max(b - a, 1e-4) * sqrt(q);
    let share = width / q;
    return atan2(angle, q + a * b) / angle * (1.0 + share) + share * (q - a * b) / ((q + a * a) * (q + b * b));
}

// The part of a froxel's `slice` that is inside the cone of a spot which shines `direction`, `outer` the cosine of half of
// it: how far along the `ray` from the lit place to one in that part, as far into it as the place was into the slice, then
// how far the part began before it and ends after it; the last two 0 where the ray misses the cone. Near its lamp a cone is
// thinner than a froxel is deep, so that a place anywhere in the slice would meet it in few frames.
// `src/engine/render/fog/froxelFalloff.ts` has the same.
fn froxel_beam(offset: vec3f, ray: vec3f, slice: vec3f, direction: vec3f, outer: f32) -> vec3f {
    if (outer < 0.02) {
        return vec3f(0.0, slice.xy);
    }
    let k = outer * outer;
    let turn = dot(ray, direction);
    let down = -dot(offset, direction);
    let exact = turn * turn - k;
    let a = select(exact, -1e-6, abs(exact) < 1e-6);
    let b = down * turn + k * dot(offset, ray);
    let c = down * down - k * dot(offset, offset);
    let d = b * b - a * c;
    if (a < 0.0 && d <= 0.0) {
        return vec3f(0.0);
    }
    // (the two places the ray meets the cone, each without the difference of two like numbers)
    let sum = -b - select(-1.0, 1.0, b >= 0.0) * sqrt(max(d, 0.0));
    let q = select(sum, 1e-12, abs(sum) < 1e-12);
    let first = min(q / a, c / q);
    let last = max(q / a, c / q);
    var begins = -slice.x;
    var ends = slice.y;
    if (a < 0.0) {
        // (in the cone's other half, behind the lamp)
        if (down + turn * (first + last) * 0.5 <= 0.0) {
            return vec3f(0.0);
        }
        begins = max(begins, first);
        ends = min(ends, last);
    } else if (turn > 0.0) {
        begins = max(begins, last);
    } else {
        ends = min(ends, first);
    }
    if (ends <= begins) {
        return vec3f(0.0);
    }
    let on = begins + (ends - begins) * slice.x / max(slice.x + slice.y, 1e-6);
    return vec3f(on, on - begins, ends - on);
}

// What of `source` the fog of the froxel lit at `place` turns to the camera. `ray`: from the camera to there; `slice`: of
// `froxel_falloff`.
fn turned(place: LitPoint, source: Light, ray: vec3f, slice: vec3f) -> vec3f {
    // (an area light is in no volume: its shape is read here)
    let is_taken = view.ambient.w != 0.0 && (source.marks & LIGHT_SAMPLED) != 0u && source.kind != LIGHT_AREA;
    if (source.layers == 0u || is_taken) {
        return vec3f(0.0);
    }
    let share = light_share(source.row);
    if (share <= 0.0) {
        return vec3f(0.0);
    }
    var p = place;
    var part = vec3f(0.0, slice.xy);
    if (source.kind == LIGHT_SPOT && source.profile == 0u) {
        let outer = select(0.0, -source.cone.y / max(source.cone.x, 1e-4), source.cone.x > 1e-4);
        part = froxel_beam(source.position - place.position, ray, slice, source.direction, outer);
        if (part.y + part.z <= 0.0) {
            return vec3f(0.0);
        }
        p.position += ray * part.x;
    }
    let toward = toward_light(p, source);
    var attenuation = toward.attenuation * light_profile(source, toward);
    if (attenuation == 0.0) {
        return vec3f(0.0);
    }
    // the fog has no surface: it faces each light
    var at = p;
    at.normal = toward.direction;
    at.geometric_normal = toward.direction;
    var shadow = 1.0;
    if ((source.shadow & SHADOW_PAGED) != 0u) {
        shadow = paged_shadow(source, p.position);
    } else if (source.kind == LIGHT_SUN) {
        shadow = sun_shadow(source.shadow, p.position, at.geometric_normal);
    } else {
        shadow = local_shadow(at, source, toward);
    }
    if (shadow == 0.0) {
        return vec3f(0.0);
    }
    var colour = source.colour * light_cookie(at, source, toward);
    if (source.kind == LIGHT_AREA) {
        // what a surface facing it would be given: a lobe is that over pi
        colour = area_lobes(at, area_form(at, source), colour).diffuse * PI;
    } else if (source.kind != LIGHT_SUN) {
        // A froxel is not a point. Near a light the inverse square would be that of the one place it is lit at, and
        // flicker as that moves: it is the froxel's mean.
        let squared = max(toward.distance * toward.distance, 1e-7);
        let share_of_slice = (part.y + part.z) / max(slice.x + slice.y, 1e-6);
        attenuation *= squared * share_of_slice * froxel_falloff(toward.direction * toward.distance, ray, vec3f(part.yz, slice.z));
    }
    return colour * (attenuation * shadow * share * phase(view.albedo.w, dot(ray, toward.direction)));
}

// What the many lights turn to the camera at `lit`, columns, rows and slices from the view's corner; each light's own share
// and the phase are in it.
fn many_light(lit: vec3f) -> vec3f {
    let across = abs(view.ambient.w);
    if (across == 0.0) {
        return vec3f(0.0);
    }
    let covers = vec3f(vec2f(select(1.0, 2.0, view.ambient.w < 0.0)), 2.0);
    let size = max(ceil(vec3f(view.grid.xyz) / covers), vec3f(1.0));
    let place = clamp(lit.xy * view.slicing.w / view.rect.zw * size.xy, vec2f(0.5), size.xy - 0.5);
    let slice = clamp(lit.z * size.z / f32(view.grid.z) - 0.5, 0.0, size.z - 1.0);
    let near = many_slice_light(floor(slice), across, size.xy, place);
    let far = many_slice_light(min(floor(slice) + 1.0, size.z - 1.0), across, size.xy, place);
    return mix(near, far, fract(slice));
}

fn many_slice_light(slice: f32, across: f32, size: vec2f, place: vec2f) -> vec3f {
    let row = floor((slice + 0.5) / across);
    let texel = vec2f(slice - row * across, row) * size + place;
    return textureSampleLevel(many_volume, linear_clamp, texel / vec2f(textureDimensions(many_volume)), 0.0).rgb;
}

// The light the fog at `position` turns to the camera, of what reaches it. `pixel`: where that is in the view's target;
// `slice`: its froxel's (`froxel_falloff`). Without the many lights'.
fn light_at(position: vec3f, pixel: vec2f, slice: vec3f) -> vec3f {
    var p: LitPoint;
    p.position = position;
    p.layers = LIT_LAYERS_ALL;
    p.lit = LIT_RECEIVES_SHADOWS;
    p.frag = vec4f(pixel, 0.0, 1.0);
    let ray = select(normalize(position - view.eye.xyz), view.world[2].xyz, view.eye.w == 1.0);
    // Light from everywhere is turned to the camera from everywhere: its mean, whatever the phase. That is the probe
    // volumes' where the froxel is in one (the world's probes, in a World with global illumination), and the
    // environment's for what they leave.
    let volumes = volumes_along(p, vec3f(0.0));
    var sum = ambient_irradiance(p) + volumes.rgb;
    if ((lighting.counts.x & LIGHTING_ENVIRONMENT) != 0u) {
        sum += max(lighting.environment.harmonics[0].rgb, vec3f(0.0)) * (lighting.environment.turn.z * volumes.w);
    }
    sum *= view.ambient.x;
    let walk = lights_about(p);
    for (var at = 0u; at < walk.count; at++) {
        sum += turned(p, light_about(p, walk, at, 0u), ray, slice);
    }
    return sum;
}

// The light that froxel `at` turns to the camera, lit at `inside` it: shares of its square and of its slice.
fn light_in(at: vec3u, inside: vec3f) -> vec3f {
    let lit = vec3f(at) + inside;
    let position = froxel_world(lit);
    let begins = distance(froxel_world(vec3f(lit.xy, f32(at.z))), position);
    let ends = distance(froxel_world(vec3f(lit.xy, f32(at.z) + 1.0)), position);
    let depth = select(froxel_depth(lit.z, view.slicing), 1.0, view.eye.w == 1.0);
    let slice = vec3f(begins, ends, abs(view.place.x) * view.slicing.w * depth * 0.5);
    return light_at(position, view.rect.xy + lit.xy * view.slicing.w, slice) + many_light(lit);
}

// What froxel `at` of the view's grid scatters to the camera, and what it takes, a metre.
fn scattering(at: vec3u) -> vec4f {
    let froxel = vec3f(at);
    var turned_by = 0.0;
    var first = view.points.y;
    if (view.points.z != 0.0) {
        turned_by = hash13(vec3f(froxel.xy, froxel.x + 7.0 * froxel.z));
        first = fract(first + turned_by);
    }
    let count = max(view.points.x, 1.0);
    var medium = vec4f(0.0);
    for (var i = 0.0; i < count; i += 1.0) {
        medium += medium_at(froxel_world(vec3f(froxel.xy + view.turn.xy, froxel.z + (i + first) / count)), at.xy);
    }
    medium /= count;
    if (medium.w <= 1e-7) {
        return vec4f(0.0);
    }
    // One place a frame, for what is kept of the frames before is the mean of theirs. A froxel they did not have (a cut,
    // the picture's edge as the camera turns) has none to smooth its one with, and would show a shadow's border in
    // squares: it is lit at several now (Unreal's `r.VolumetricFog.HistoryMissSupersampleCount`, 4).
    let is_missed = view.ambient.z > 1.0 && (view.turn.z == 0.0 || place_before(at).x < 0.0);
    let places = select(1u, u32(view.ambient.z), is_missed);
    var light = vec3f(0.0);
    for (var i = 0u; i < places; i++) {
        var inside = vec3f(view.turn.xy, mix(0.5, first, view.points.w));
        if (is_missed) {
            let miss = view.misses[i].xyz;
            inside = vec3f(miss.xy, fract(miss.z + turned_by));
        }
        light += light_in(at, inside);
    }
    return vec4f(medium.rgb * light / f32(places), medium.w);
}

@compute @workgroup_size(4, 4, 4)
fn scatter(@builtin(global_invocation_id) at: vec3u) {
    if (all(at < view.grid.xyz)) {
        textureStore(scattered, froxel_texel(at), scattering(at));
    }
}
