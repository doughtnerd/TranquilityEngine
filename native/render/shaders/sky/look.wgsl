// What the frame's sky looks like (CM4, task D12b): `render-core/src/passes/sky/look.rs` writes it from `SkyValues` and
// `CloudValues` (`render-abi/src/tables.rs`), whose fields say what each number is. A chunk without a binding.

// A cloud layer as a flat sheet of noise on the dome.
struct FlatLayer {
    // How much of the sky it covers, how thick it is, the scale of its noise, how flat its dome is.
    shape: vec4f,
    // Where its noise is; z: 1 while it is on; w: 1 while it is marched, and drawn flat only where the march is not.
    drift: vec4f,
    colour: vec4f,
}

// A cloud layer as a shell that is marched.
struct Shell {
    // Its bottom and top, metres over the ground; how much of it holds cloud; the light its densest takes a metre.
    bounds: vec4f,
    // 1 over the metres of its noise's period, and of its detail's; its kind, 0 (stratus) to 1 (cumulus); 1 while on.
    shape: vec4f,
    // xy: a place of the World (origin-relative x and z) plus this is its place in the noise, metres.
    wind: vec4f,
    colour: vec4f,
}

struct SkyLook {
    // The way to the sun; w: the sunlight the air scatters.
    sun: vec4f,
    // The way to the moon; w: 1 for a sky of three colours instead of air.
    moon: vec4f,
    // The disc's colour as the air tints it; w: its brightness, 0 for none.
    sun_colour: vec4f,
    // The cosine of the disc's radius, its halo.
    sun_disc: vec4f,
    // w: what of a moon's dark side is seen.
    moon_colour: vec4f,
    // The cosine of its radius, its halo, its brightness (0 for none); w: 1 with an image.
    moon_disc: vec4f,
    // `sky/air.wgsl`'s numbers: Rayleigh's scale, the haze's, how forward that scatters; w: 1 for a physical sky, whose air
    // has ozone and scatters more than once.
    air: vec4f,
    // The light on level ground over pi times its albedo; and the albedo.
    ground: vec4f,
    ground_albedo: vec4f,
    // The sky of three colours; w: how tight its horizon is.
    zenith: vec4f,
    horizon: vec4f,
    nadir: vec4f,
    // The glow of the night.
    night: vec4f,
    // The noise a star is over, their brightness, how much they flicker, the time in seconds.
    stars: vec4f,
    // x: the Milky Way's brightness, 0 for none.
    milky_way: vec4f,
    // A direction of the World to the star field's axes.
    star_turn: mat3x4f,
    // What the horizon fades to, in the picture's own light; w: how far.
    edge: vec4f,
    // x: what the sky's light is multiplied by. y: the sine of the height the horizon's fade ends at. z: the octaves of a
    // flat layer's noise. w: 1 where the edge's colour is a fog's that the frame's lights light.
    out: vec4f,
    flat: array<FlatLayer, 2>,
    shells: array<Shell, 2>,
    // The way to what lights the clouds, the sun or the moon; w: metres of the World's origin over the ground.
    cloud_sun: vec4f,
    // The direct light on them, and that from everywhere, in the sky's units.
    cloud_light: vec4f,
    cloud_ambient: vec4f,
    // The steps of a view ray and of a light's, and the metres of the longest march.
    cloud_steps: vec4f,
    // The fog of a baked sky, whose cube no fog pass sees: its colour, w how much of the sky it covers; then the height
    // fog's density, base (over the place the bake is seen from) and falloff, w 1 with one.
    fog: vec4f,
    fog_height: vec4f,
}
