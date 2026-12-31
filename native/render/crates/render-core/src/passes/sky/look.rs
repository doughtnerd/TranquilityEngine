//! The sky's numbers for its shaders (`SkyLook` of `shaders/sky/look.wgsl`; CM4, task D12b), from the frame's records.
//! Pure functions. The rules are today's (`src/engine/render/sky/skyUniforms.ts`, `src/engine/render/clouds/cloudFrame.ts`).

use render_abi::tables::{cloud_layer_flags, sky_flags};
use render_abi::{CloudValues, SkyValues};

/// The words of the block, and the places of its members, in `vec4`s.
pub const WORDS: usize = render_shader::sky::LOOK_BYTES / 4;
mod at {
    pub const SUN: usize = 0;
    pub const MOON: usize = 1;
    pub const SUN_COLOUR: usize = 2;
    pub const SUN_DISC: usize = 3;
    pub const MOON_COLOUR: usize = 4;
    pub const MOON_DISC: usize = 5;
    pub const AIR: usize = 6;
    pub const GROUND: usize = 7;
    pub const GROUND_ALBEDO: usize = 8;
    pub const ZENITH: usize = 9;
    pub const HORIZON: usize = 10;
    pub const NADIR: usize = 11;
    pub const NIGHT: usize = 12;
    pub const STARS: usize = 13;
    pub const MILKY_WAY: usize = 14;
    pub const STAR_TURN: usize = 15;
    pub const EDGE: usize = 18;
    pub const OUT: usize = 19;
    pub const FLAT: usize = 20;
    pub const SHELLS: usize = 26;
    pub const CLOUD_SUN: usize = 34;
    pub const CLOUD_LIGHT: usize = 35;
    pub const CLOUD_AMBIENT: usize = 36;
    pub const CLOUD_STEPS: usize = 37;
    pub const FOG: usize = 38;
    pub const FOG_HEIGHT: usize = 39;
}

/// Metres one period of a volumetric layer's noise spans at a `scale` of 1, and the periods of its detail in one.
const PERIOD: f64 = 12_000.0;
const DETAIL: f64 = 8.0;
/// The light a metre of the densest cloud takes at a layer's `density` of 1.
const EXTINCTION: f32 = 0.02;
/// Metres a second of wind a unit of a volumetric layer's `speed`.
const WIND: f64 = 10.0;
/// Metres of the longest march. Clouds fade into the sky over its second half.
const REACH: f32 = 50_000.0;
/// The steps from a place of a march toward the light.
const LIGHT_STEPS: f32 = 6.0;
/// The steps of a baked sky's march, and of its light's.
const BAKED_STEPS: [f32; 2] = [24.0, 3.0];
/// The sine of the height at which the moon takes the sun's place on the clouds: a degree and a half under the horizon,
/// where a full moon is the brighter of the two.
const NIGHTFALL: f32 = -0.0262;

/// What the World's `Fog` is of the sky.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SkyFog {
    /// Whether the World has a `Fog`, whose colour (linear) then is the horizon's.
    pub is_on: bool,
    pub colour: [f32; 3],
    /// How much of the sky it covers.
    pub covers: f32,
    /// Its height fog, if it has one: density, base (origin-relative), falloff.
    pub height: Option<[f32; 3]>,
    /// The frame's lights light it (`fog_flags::LIT`): its colour is what it is under a light of 1.
    pub is_lit: bool,
}

/// The settings a sky is drawn with besides its records.
#[derive(Clone, Copy, Debug)]
pub struct Frame {
    pub origin: [f64; 3],
    /// The Environment's `skyboxIntensity`.
    pub intensity: f32,
    pub fog: SkyFog,
    pub moon_image: bool,
    pub milky_way_image: bool,
    /// The light on the clouds from everywhere as the baked sky has it, in the picture's own light; none before a bake.
    pub sky_light: Option<[f32; 3]>,
}

pub fn smoothstep(from: f32, to: f32, x: f32) -> f32 {
    let t = ((x - from) / (to - from)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// How much of a day it is with the sun at `up`, the sine of its height: 0 at night, 1 by day.
fn day(up: f32) -> f32 {
    smoothstep(-6.0, 10.0, libm::asinf(up.clamp(-1.0, 1.0)).to_degrees())
}

/// What the sky's own units are multiplied by to be the picture's light.
pub fn units(sky: &SkyValues) -> f32 {
    libm::exp2f(sky.exposure) * sky.unit_scale
}

/// The way to what lights the clouds.
pub fn cloud_light(sky: &SkyValues) -> [f32; 3] {
    let moon = sky.moon_light > 0.0 && sky.moon_disc_intensity > 0.0 && sky.moon_direction[1] > 0.0;
    if sky.sun_direction[1] < NIGHTFALL && moon {
        sky.moon_direction
    } else {
        sky.sun_direction
    }
}

/// Whether layer `layer` is a shell of cloud, which shades the World whether or not a view marches it (ADR 0713).
fn is_shell(clouds: &CloudValues, layer: usize) -> bool {
    let flags = clouds.layer_flags[layer];
    let volumetric = cloud_layer_flags::ENABLED | cloud_layer_flags::VOLUMETRIC;
    flags & volumetric == volumetric && clouds.coverage[layer] > 0.0
}

/// Whether there is any shell of cloud.
pub fn has_shells(clouds: Option<&CloudValues>) -> bool {
    clouds.is_some_and(|clouds| (0..2).any(|layer| is_shell(clouds, layer)))
}

fn wrapped(value: f64, period: f64) -> f32 {
    (value - period * libm::floor(value / period)) as f32
}

/// The block.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Look(pub [f32; WORDS]);

impl Look {
    pub fn of(sky: &SkyValues, clouds: Option<&CloudValues>, frame: &Frame) -> Look {
        let mut look = Look([0.0; WORDS]);
        let has = |flag: u16| sky.flags & flag != 0;
        let one = |yes: bool| f32::from(u8::from(yes));
        let three = |[x, y, z]: [f32; 3], w: f32| [x, y, z, w];
        let scaled = |colour: [f32; 3], by: f32| colour.map(|c| c * by);
        let product = |a: [f32; 3], b: [f32; 3]| [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
        let radius = |degrees: f32| libm::cosf(degrees.max(0.01).to_radians() / 2.0);
        let day = day(sky.sun_direction[1]);
        let units = units(sky);

        look.set(at::SUN, three(sky.sun_direction, sky.sun_radiance));
        look.set(at::MOON, three(sky.moon_direction, one(has(sky_flags::GRADIENT))));
        look.set(at::SUN_COLOUR, three(product(sky.sun_disc_color, sky.sun_tint), sky.sun_disc_intensity));
        look.set(at::SUN_DISC, [radius(sky.sun_disc_size), sky.sun_disc_glow, 0.0, 0.0]);
        look.set(at::MOON_COLOUR, three(sky.moon_color, 0.03));
        look.set(
            at::MOON_DISC,
            [radius(sky.moon_disc_size), sky.moon_disc_glow, sky.moon_disc_intensity, one(frame.moon_image)],
        );
        let physical = one(has(sky_flags::PHYSICAL) && !has(sky_flags::GRADIENT));
        look.set(at::AIR, [sky.rayleigh, sky.mie, sky.mie_anisotropy, physical]);
        look.set(at::GROUND, three(product(sky.ground_light, sky.ground_albedo), 0.0));
        look.set(at::GROUND_ALBEDO, three(sky.ground_albedo, 0.0));
        look.set(at::ZENITH, three(sky.gradient_zenith, sky.gradient_sharpness));
        look.set(at::HORIZON, three(sky.gradient_horizon, 0.0));
        look.set(at::NADIR, three(sky.gradient_ground, 0.0));
        let night = (1.0 - day) * (1.0 + 2.0 * sky.moon_light);
        look.set(at::NIGHT, [0.004 * night, 0.006 * night, 0.012 * night, 0.0]);
        // (a time that repeats: a large one has no digits left for a flicker)
        let twinkle = wrapped(sky.seconds, 10_000.0);
        look.set(at::STARS, [1.0 - 0.06 * sky.star_density, sky.star_brightness, sky.star_twinkle, twinkle]);
        let milky_way = one(frame.milky_way_image && sky.star_brightness > 0.0) * sky.milky_way_intensity;
        look.set(at::MILKY_WAY, [milky_way, 0.0, 0.0, 0.0]);
        for (column, turn) in sky.star_rotation.as_chunks::<3>().0.iter().enumerate() {
            look.set(at::STAR_TURN + column, three(*turn, 0.0));
        }

        let fog = &frame.fog;
        // (a lit fog's colour is what its light makes of it, which has the picture's units already)
        let edge = if !fog.is_on {
            scaled(sky.horizon_color, day.max(0.03) * sky.unit_scale)
        } else {
            scaled(fog.colour, if fog.is_lit { 1.0 } else { sky.unit_scale })
        };
        look.set(at::EDGE, three(edge, sky.horizon_blend));
        look.set(
            at::OUT,
            [
                units * frame.intensity,
                libm::sinf(sky.horizon_height.max(0.5).to_radians()),
                f32::from(sky.cloud_octaves),
                one(fog.is_on && fog.is_lit),
            ],
        );
        look.set(at::CLOUD_SUN, three(cloud_light(sky), frame.origin[1] as f32));
        if let Some(clouds) = clouds {
            look.clouds(sky, clouds, frame, units);
        }
        look
    }

    fn set(&mut self, at: usize, value: [f32; 4]) {
        self.0[at * 4..at * 4 + 4].copy_from_slice(&value);
    }

    fn clouds(&mut self, sky: &SkyValues, clouds: &CloudValues, frame: &Frame, units: f32) {
        // ADR 0725: with physical units a cloud's light from everywhere is the sky's own, as Unreal lights its clouds
        let physical = sky.flags & sky_flags::PHYSICAL != 0;
        let ambient = match frame.sky_light {
            Some(light) if physical && units > 0.0 => light.map(|c| (c / units).max(0.0)),
            _ => clouds.ambient,
        };
        let four = |[x, y, z]: [f32; 3]| [x, y, z, 0.0];
        self.set(at::CLOUD_LIGHT, four(clouds.light));
        self.set(at::CLOUD_AMBIENT, four(ambient));
        let colour = |layer: usize| [clouds.color[3 * layer], clouds.color[3 * layer + 1], clouds.color[3 * layer + 2], 0.0];
        for layer in 0..2 {
            if clouds.layer_flags[layer] & cloud_layer_flags::ENABLED == 0 {
                continue;
            }
            let (sine, cosine) = libm::sincos(f64::from(clouds.direction[layer]));
            let travel = f64::from(clouds.speed[layer]) * sky.seconds / 60.0;
            let seed = layer as f64;
            let (coverage, density) = (clouds.coverage[layer], clouds.density[layer]);
            let scale = 1.2 / clouds.scale[layer].max(0.05);
            let first = at::FLAT + 3 * layer;
            self.set(first, [coverage, density, scale, 0.08 + 0.04 * clouds.altitude[layer]]);
            let drift = [seed * 37.3 - sine * travel, seed * 11.7 + cosine * travel];
            let marched = f32::from(u8::from(is_shell(clouds, layer) && clouds.view_steps > 0));
            self.set(first + 1, [drift[0] as f32, drift[1] as f32, 1.0, marched]);
            self.set(first + 2, colour(layer));
        }
        // the lower shell first: a ray from the ground meets it first
        let order = if clouds.bottom[1] < clouds.bottom[0] { [1, 0] } else { [0, 1] };
        for (rank, layer) in order.into_iter().filter(|&layer| is_shell(clouds, layer)).enumerate() {
            let period = PERIOD * f64::from(clouds.scale[layer].max(0.05));
            let (sine, cosine) = libm::sincos(f64::from(clouds.direction[layer]));
            let travel = f64::from(clouds.speed[layer]) * WIND * sky.seconds;
            let bottom = clouds.bottom[layer];
            let first = at::SHELLS + 4 * rank;
            let extinction = clouds.density[layer] * EXTINCTION;
            self.set(first, [bottom, clouds.top[layer].max(bottom + 1.0), clouds.coverage[layer], extinction]);
            self.set(first + 1, [(1.0 / period) as f32, (DETAIL / period) as f32, clouds.cloud_type[layer], 1.0]);
            // each shell has noise of its own. A shell is numbered among the shells, as `clouds/cloudFrame.ts` does: a flat
            // layer before one in the sky's settings does not move its clouds
            let seed = rank as f64;
            let place = [
                wrapped(frame.origin[0] - sine * travel + seed * 3517.0, period),
                wrapped(frame.origin[2] - cosine * travel + seed * 1723.0, period),
            ];
            self.set(first + 2, [place[0], place[1], 0.0, 0.0]);
            self.set(first + 3, colour(layer));
        }
        let steps = if has_shells(Some(clouds)) { f32::from(clouds.view_steps) } else { 0.0 };
        self.set(at::CLOUD_STEPS, [steps, LIGHT_STEPS, REACH, 0.0]);
    }

    /// The same sky as a cube that lights a scene has it: no part of the picture's own strength, the fog of it in the cube,
    /// for no fog pass sees it. `light`: what a lit fog's colour is multiplied by.
    pub fn baked(&self, sky: &SkyValues, frame: &Frame, light: [f32; 3]) -> Look {
        let mut look = *self;
        look.0[at::OUT * 4] = units(sky);
        if self.0[at::CLOUD_STEPS * 4] > 0.0 {
            look.0[at::CLOUD_STEPS * 4..at::CLOUD_STEPS * 4 + 2].copy_from_slice(&BAKED_STEPS);
        }
        let fog = &frame.fog;
        if fog.is_on {
            let edge: [f32; 3] = core::array::from_fn(|c| self.0[at::EDGE * 4 + c] * if fog.is_lit { light[c] } else { 1.0 });
            look.0[at::EDGE * 4..at::EDGE * 4 + 3].copy_from_slice(&edge);
            look.set(at::FOG, [edge[0], edge[1], edge[2], fog.covers.clamp(0.0, 1.0)]);
            if let Some([density, base, falloff]) = fog.height {
                // (the cube is seen from the ground, whose height is the World's 0)
                look.set(at::FOG_HEIGHT, [density, base + frame.origin[1] as f32, falloff, 1.0]);
            }
        }
        look
    }

    /// What the air's tables are made of but for the sun's height: its scattering, and the ground it is over.
    pub fn air(&self) -> [f32; 7] {
        let [air, albedo] = [at::AIR, at::GROUND_ALBEDO].map(|at| at * 4);
        let a = &self.0;
        [a[air], a[air + 1], a[air + 2], a[air + 3], a[albedo], a[albedo + 1], a[albedo + 2]]
    }

    /// The sine of the sun's height.
    pub fn sun_up(&self) -> f32 {
        self.0[at::SUN * 4 + 1]
    }

    pub fn bytes(&self) -> &[u8] {
        crate::passes::scene::bytes_of(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOON: f32 = 1.0;

    fn sky() -> SkyValues {
        SkyValues {
            sun_direction: [0.0, 1.0, 0.0],
            sun_radiance: 30.0,
            moon_direction: [0.0, -1.0, 0.0],
            unit_scale: 1.0,
            sun_disc_color: [1.0, 0.5, 0.25],
            sun_tint: [1.0, 0.5, 0.5],
            sun_disc_intensity: 2.0,
            sun_disc_size: 0.54,
            horizon_color: [0.5, 0.6, 0.7],
            horizon_blend: 0.4,
            horizon_height: 5.0,
            ..SkyValues::default()
        }
    }
    fn clouds() -> CloudValues {
        CloudValues {
            layer_flags: [3, 3],
            view_steps: 64,
            light: [1.0, 2.0, 3.0],
            ambient: [0.1, 0.2, 0.3],
            coverage: [0.5, 0.6],
            density: [1.0, 0.5],
            scale: [1.0, 2.0],
            speed: [1.0, 0.0],
            direction: [core::f32::consts::FRAC_PI_2, 0.0],
            bottom: [4000.0, 1500.0],
            top: [5000.0, 3000.0],
            ..CloudValues::default()
        }
    }
    const FRAME: Frame = Frame {
        origin: [0.0; 3],
        intensity: 0.5,
        fog: SkyFog { is_on: false, colour: [0.0; 3], covers: 0.0, height: None, is_lit: false },
        moon_image: false,
        milky_way_image: false,
        sky_light: None,
    };
    fn at(look: &Look, at: usize) -> [f32; 4] {
        core::array::from_fn(|k| look.0[at * 4 + k])
    }

    #[test]
    fn the_sky_has_its_strength_and_the_cube_of_it_has_not() {
        let sky = SkyValues { exposure: 1.0, unit_scale: 3.0, ..sky() };
        let look = Look::of(&sky, None, &FRAME);
        assert_eq!(at(&look, at::OUT)[0], 3.0);
        assert_eq!(at(&look.baked(&sky, &FRAME, [1.0; 3]), at::OUT)[0], 6.0);
        assert_eq!(at(&look, at::SUN_COLOUR), [1.0, 0.25, 0.125, 2.0]);
        assert!((libm::acosf(at(&look, at::SUN_DISC)[0]).to_degrees() - 0.27).abs() < 0.01);
    }

    #[test]
    fn the_horizon_is_the_fogs_colour_where_there_is_a_fog() {
        let sky = SkyValues { unit_scale: 10.0, ..sky() };
        let near = |got: [f32; 4], want: [f32; 4]| got.iter().zip(want).for_each(|(g, w)| assert!((g - w).abs() < 1e-4, "{got:?}"));
        near(at(&Look::of(&sky, None, &FRAME), at::EDGE), [5.0, 6.0, 7.0, 0.4]);
        // at night its own colour is dim, a fog's as it is
        let night = SkyValues { sun_direction: [0.0, -1.0, 0.0], ..sky };
        near(at(&Look::of(&night, None, &FRAME), at::EDGE), [0.15, 0.18, 0.21, 0.4]);
        let fog = SkyFog { is_on: true, colour: [0.1, 0.2, 0.3], covers: 0.5, height: Some([0.1, 2.0, 0.3]), is_lit: false };
        let frame = Frame { fog, origin: [0.0, 30.0, 0.0], ..FRAME };
        let look = Look::of(&night, None, &frame);
        near(at(&look, at::EDGE), [1.0, 2.0, 3.0, 0.4]);
        // the cube has the fog in it, from the ground
        let baked = look.baked(&night, &frame, [9.0; 3]);
        near(at(&baked, at::FOG), [1.0, 2.0, 3.0, 0.5]);
        near(at(&baked, at::FOG_HEIGHT), [0.1, 32.0, 0.3, 1.0]);
        // a lit one's is its light's, which has the picture's units
        let frame = Frame { fog: SkyFog { is_lit: true, ..fog }, ..frame };
        let look = Look::of(&night, None, &frame);
        assert_eq!(at(&look, at::OUT)[3], 1.0);
        near(at(&look, at::EDGE), [0.1, 0.2, 0.3, 0.4]);
        near(at(&look.baked(&night, &frame, [2.0, 3.0, 4.0]), at::FOG), [0.2, 0.6, 1.2, 0.5]);
    }

    #[test]
    fn the_shells_stand_lowest_first_and_blow_with_the_wind_on_the_worlds_own_ground() {
        let sky = SkyValues { seconds: 100.0, ..sky() };
        let look = Look::of(&sky, Some(&clouds()), &FRAME);
        assert_eq!(at(&look, at::SHELLS), [1500.0, 3000.0, 0.6, 0.01]);
        assert_eq!(at(&look, at::SHELLS + 4), [4000.0, 5000.0, 0.5, 0.02]);
        assert_eq!(at(&look, at::SHELLS + 1)[..2], [1.0 / 24_000.0, 8.0 / 24_000.0]);
        // the wind blows toward +X, 10 m/s: the noise at a place is that of a kilometre upwind
        let blown = at(&look, at::SHELLS + 6);
        // (the second shell's noise is 3517 and 1723 m further on)
        assert!((blown[0] - 2_517.0).abs() < 0.01 && (blown[1] - 1_723.0).abs() < 0.01, "{blown:?}");
        assert_eq!(at(&look, at::SHELLS + 2)[..2], [0.0, 0.0]);
        // the origin that moved with the camera leaves the World's clouds where they are
        let moved = Look::of(&sky, Some(&clouds()), &Frame { origin: [500.0, 0.0, 0.0], ..FRAME });
        assert!((at(&moved, at::SHELLS + 6)[0] - 3_017.0).abs() < 0.01);
        assert_eq!(at(&look, at::CLOUD_STEPS), [64.0, 6.0, 50_000.0, 0.0]);
        assert_eq!(at(&look.baked(&sky, &FRAME, [1.0; 3]), at::CLOUD_STEPS)[..2], [24.0, 3.0]);
        // a tier that marches nothing draws them flat, and they shade the World as they do on any other
        let flat = CloudValues { view_steps: 0, ..clouds() };
        let look = Look::of(&sky, Some(&flat), &FRAME);
        assert_eq!(at(&look, at::SHELLS + 1)[3], 1.0);
        assert_eq!(at(&look, at::FLAT + 1)[2..], [1.0, 0.0]);
        assert_eq!(at(&look, at::CLOUD_STEPS)[0], 0.0);
    }

    #[test]
    fn a_flat_layer_before_a_shell_leaves_the_shells_clouds_where_they_are() {
        // the second layer is a shell, the first one flat: this shell is the only one, and the first
        let clouds = CloudValues { layer_flags: [cloud_layer_flags::ENABLED, 3], ..clouds() };
        let look = Look::of(&sky(), Some(&clouds), &FRAME);
        assert_eq!(at(&look, at::SHELLS), [1500.0, 3000.0, 0.6, 0.01]);
        assert_eq!(at(&look, at::SHELLS + 2)[..2], [0.0, 0.0]);
    }

    #[test]
    fn a_physical_skys_clouds_have_the_baked_skys_light() {
        let sky = SkyValues { flags: 4, unit_scale: 10.0, exposure: 1.0, ..sky() };
        assert_eq!(sky_flags::PHYSICAL, 4);
        let frame = Frame { sky_light: Some([20.0, 40.0, 60.0]), ..FRAME };
        assert_eq!(at(&Look::of(&sky, Some(&clouds()), &frame), at::CLOUD_AMBIENT), [1.0, 2.0, 3.0, 0.0]);
        assert_eq!(at(&Look::of(&sky, Some(&clouds()), &FRAME), at::CLOUD_AMBIENT), [0.1, 0.2, 0.3, 0.0]);
        let artistic = SkyValues { flags: 0, ..sky };
        assert_eq!(at(&Look::of(&artistic, Some(&clouds()), &frame), at::CLOUD_AMBIENT), [0.1, 0.2, 0.3, 0.0]);
    }

    #[test]
    fn the_moon_lights_the_clouds_once_the_sun_is_down() {
        let up = [0.6, 0.8, 0.0];
        let moon = SkyValues { moon_direction: up, moon_light: 1.0, moon_disc_intensity: 1.0, ..sky() };
        assert_eq!(cloud_light(&moon), [0.0, NOON, 0.0]);
        let night = SkyValues { sun_direction: [0.0, -1.0, 0.0], ..moon };
        assert_eq!(cloud_light(&night), up);
        assert_eq!(cloud_light(&SkyValues { moon_light: 0.0, ..night }), [0.0, -1.0, 0.0]);
    }
}
