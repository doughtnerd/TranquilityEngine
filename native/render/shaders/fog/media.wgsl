// What the fog is made of (CM4, task D12a): the height fog, the fog volumes and the fog's particles, as Babylon's froxels
// have them (`src/engine/render/fog/`), written from the World's own numbers. Each gives a density, the light it takes a
// metre (its extinction), and a colour, the share of that it scatters.
//
// `media` holds what the frame's grids share (`render-core/src/passes/froxels/media.rs`), four words a row:
//
//   the lights' shares     a number a light row: how strongly it lights the fog (`Light.volumetric`)
//   then a volume, 6       three rows, the world to its unit sphere; its colour and density; its falloff and noise's
//                          amount; its noise's place and scale
//   then a particle, 3     its centre and radius; its colour and density; its falloff
//   then a tile's list, 8  particles' numbers plus one, a word each, the nearest first, up to the first 0
//
// Of a view the volumes, the particles and the lists are its own (`view.media`).

@group(1) @binding(0) var<storage, read> media: array<vec4u>;

const VOLUME_ROWS: u32 = 6u;
const PARTICLE_ROWS: u32 = 3u;
const TILE_ROWS: u32 = 8u;
// The froxels a tile covers each way.
const TILE_FROXELS: u32 = 8u;

fn media_row(row: u32) -> vec4f {
    return bitcast<vec4f>(media[row]);
}

// How strongly the light of row `row` of the light table lights the fog; 0: not at all.
fn light_share(row: u32) -> f32 {
    return media_row(row / 4u)[row % 4u];
}

// Three numbers to one in 0 to 1, that looks like chance (Hoskins, "Hash without Sine").
fn hash13(p: vec3f) -> f32 {
    var q = fract(p * 0.1031);
    q += dot(q, q.zyx + 31.32);
    return fract((q.x + q.y) * q.z);
}

fn value_noise(p: vec3f) -> f32 {
    let i = floor(p);
    let f = p - i;
    let u = f * f * (3.0 - 2.0 * f);
    let near = mix(
        mix(hash13(i), hash13(i + vec3f(1.0, 0.0, 0.0)), u.x),
        mix(hash13(i + vec3f(0.0, 1.0, 0.0)), hash13(i + vec3f(1.0, 1.0, 0.0)), u.x),
        u.y,
    );
    let far = mix(
        mix(hash13(i + vec3f(0.0, 0.0, 1.0)), hash13(i + vec3f(1.0, 0.0, 1.0)), u.x),
        mix(hash13(i + vec3f(0.0, 1.0, 1.0)), hash13(i + vec3f(1.0, 1.0, 1.0)), u.x),
        u.y,
    );
    return mix(near, far, u.z);
}

// What noise of `amount` makes of a density at `p`, a place in the noise: 1 on average, never less than nothing. Three
// octaves, as the shader graphs' Noise3D.
fn noise_factor(p: vec3f, amount: f32) -> f32 {
    if (amount <= 0.0) {
        return 1.0;
    }
    let first = value_noise(p);
    let q = p * 2.0 + vec3f(17.31, 5.17, 11.73);
    let second = value_noise(q);
    let third = value_noise(q * 2.0 + vec3f(17.31, 5.17, 11.73));
    let noise = (first + second * 0.5 + third * 0.25) / 1.75;
    return max(0.0, 1.0 + amount * (2.0 * noise - 1.0));
}

// The height fog's density at `position`.
fn height_density(position: vec3f) -> f32 {
    if (view.height.x <= 0.0) {
        return 0.0;
    }
    let thinned = exp(-view.height.z * max(0.0, position.y - view.height.y));
    return view.height.x * thinned * noise_factor(position * view.noise.w + view.noise.xyz, view.height.w);
}

// The medium of the volume whose record begins at `row`: its colour times its density, and its density.
fn volume_medium(position: vec3f, row: u32) -> vec4f {
    let at = vec4f(position, 1.0);
    let place = vec3f(dot(media_row(row), at), dot(media_row(row + 1u), at), dot(media_row(row + 2u), at));
    let squared = dot(place, place);
    if (squared >= 1.0) {
        return vec4f(0.0);
    }
    let look = media_row(row + 3u);
    let shape = media_row(row + 4u);
    let drift = media_row(row + 5u);
    let density = look.w * max(0.0, 1.0 - shape.x * squared) * noise_factor(position * drift.w + drift.xyz, shape.y);
    return vec4f(look.rgb * density, density);
}

// The medium of the particle whose record begins at `row`, which the fog's own colour tints.
fn particle_medium(position: vec3f, row: u32) -> vec4f {
    let place = media_row(row);
    let offset = position - place.xyz;
    let share = dot(offset, offset) / (place.w * place.w);
    if (share >= 1.0) {
        return vec4f(0.0);
    }
    let look = media_row(row + 1u);
    let density = look.w * pow(max(1.0 - share, 1e-6), media_row(row + 2u).x);
    return vec4f(look.rgb * view.albedo.rgb * density, density);
}

// Everything the fog is made of at `position`, in the grid's column `column`: rgb the light it scatters a metre, of a
// light of 1 from everywhere; w what it takes.
fn medium_at(position: vec3f, column: vec2u) -> vec4f {
    let density = height_density(position);
    var sum = vec4f(view.albedo.rgb * density, density);
    for (var at = 0u; at < view.media.y; at++) {
        sum += volume_medium(position, view.media.x + at * VOLUME_ROWS);
    }
    if (view.ambient.y > 0.0) {
        let across = (view.grid.x + TILE_FROXELS - 1u) / TILE_FROXELS;
        let tile = column / TILE_FROXELS;
        let list = view.media.w + (tile.y * across + tile.x) * TILE_ROWS;
        for (var at = 0u; at < TILE_ROWS * 4u; at++) {
            let named = media[list + at / 4u][at % 4u];
            if (named == 0u) {
                break;
            }
            sum += particle_medium(position, view.media.z + (named - 1u) * PARTICLE_ROWS);
        }
    }
    return sum;
}
