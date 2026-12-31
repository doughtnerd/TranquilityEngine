//! The procedural sky's text (CM4, task D12b; `shaders/sky/`), run on this machine by naga's evaluator (`kernel_eval`)
//! against numbers worked out beside it in doubles: the air's tables against its integrals summed finely and against
//! today's table (`src/engine/sky/atmosphereLut.ts`), the clouds' march and their shadow against the shells they are in,
//! the picture of a sky from its parts, and what a view keeps of its clouds from frame to frame.

mod kernel_eval;

use std::f64::consts::PI;

use kernel_eval::{word, Evaluator, Read};
use render_shader::lighting::{table, LightingRow, Sun};
use render_shader::sky::{compose, Module, AROUND_SIZE, LOOK_BYTES, SCATTERING_SIZE, TRANSMITTANCE_SIZE, VIEW_BYTES};

type V3 = [f64; 3];

const MODULES: [Module; 9] = [
    Module::Tables,
    Module::Noise,
    Module::Bake,
    Module::Levels,
    Module::Shade,
    Module::March,
    Module::Resolve,
    Module::Draw,
    Module::Skybox,
];

fn module(which: Module) -> Evaluator {
    Evaluator::new(&compose(which).unwrap_or_else(|e| panic!("{which:?}: {e}")).into_text())
}
fn floats(values: &[f64]) -> Vec<u32> {
    values.iter().map(|&v| (v as f32).to_bits()).collect()
}
fn number(word: u32) -> f64 {
    f64::from(f32::from_bits(word))
}
fn ask(module: &mut Evaluator, name: &str, arguments: &[f64]) -> Vec<f64> {
    module.call(name, &floats(arguments)).iter().map(|&v| number(word(v))).collect()
}
fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn unit(a: V3) -> V3 {
    let length = dot(a, a).sqrt();
    a.map(|v| v / length)
}
/// `got` within a share `part` of `want`, or that much of `scale` where it is near nothing.
#[track_caller]
fn near(got: &[f64], want: &[f64], part: f64, scale: f64, what: &str) {
    assert_eq!(got.len(), want.len(), "{what}");
    for (g, w) in got.iter().zip(want) {
        assert!((g - w).abs() <= part * w.abs().max(scale), "{what}: {got:?}, not {want:?}");
    }
}

/// The places of `SkyLook`'s members, in `vec4`s.
mod at {
    pub const SUN: usize = 0;
    pub const MOON: usize = 1;
    pub const SUN_COLOUR: usize = 2;
    pub const SUN_DISC: usize = 3;
    pub const MOON_DISC: usize = 5;
    pub const AIR: usize = 6;
    pub const GROUND: usize = 7;
    pub const ALBEDO: usize = 8;
    pub const ZENITH: usize = 9;
    pub const NADIR: usize = 11;
    pub const HORIZON: usize = 10;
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

#[derive(Clone)]
struct Look(Vec<f64>);

impl Look {
    fn new(members: &[(usize, [f64; 4])]) -> Self {
        let mut words = vec![0.0; LOOK_BYTES / 4];
        words[at::OUT * 4] = 1.0;
        // turned by nothing
        for k in 0..3 {
            words[(15 + k) * 4 + k] = 1.0;
        }
        Look(words).with(members)
    }
    fn with(&self, members: &[(usize, [f64; 4])]) -> Self {
        let mut out = self.clone();
        for (at, value) in members {
            out.0[at * 4..at * 4 + 4].copy_from_slice(value);
        }
        out
    }
    fn bind(&self, module: &mut Evaluator) {
        module.bind("look", floats(&self.0));
    }
}

#[test]
fn every_module_of_the_sky_is_whole() {
    for which in MODULES {
        let module = module(which);
        for (name, bytes) in [("look", LOOK_BYTES), ("view", VIEW_BYTES)] {
            if let Some(words) = module.words_of(name) {
                assert_eq!(words * 4, bytes, "{which:?}'s {name}");
            }
        }
    }
}

const GROUND: f64 = 6_371_000.0;
const TOP: f64 = 6_471_000.0;

/// Earth's air: Rayleigh's scale, the haze's, how forward that scatters.
const AIR: [f64; 3] = [1.0, 1.0, 0.76];

struct Medium {
    air: V3,
    haze: f64,
    taken: V3,
}
fn medium(height: f64, ozone: f64) -> Medium {
    let air = [5.5e-6, 13.0e-6, 22.4e-6].map(|c| c * AIR[0] * (-height / 8000.0).exp());
    let haze = 21e-6 * AIR[1] * (-height / 1200.0).exp();
    let layer = (1.0 - (height - 25_000.0).abs() / 15_000.0).max(0.0) * ozone;
    let absorbed = [0.65e-6, 1.881e-6, 0.085e-6].map(|c| c * layer);
    Medium { air, haze, taken: [0, 1, 2].map(|k| air[k] + 1.1 * haze + absorbed[k]) }
}
/// How far from radius `r` along `mu` the sphere of radius `sphere` is; none where it is not ahead.
fn to_sphere(r: f64, mu: f64, sphere: f64) -> Option<f64> {
    let square = r * r * mu * mu - (r * r - sphere * sphere);
    if square < 0.0 {
        return None;
    }
    let root = square.sqrt();
    [-r * mu - root, -r * mu + root].into_iter().find(|&way| way > 0.01)
}
/// What of a light above the air reaches `height` along `mu`, none through the planet.
fn transmitted(height: f64, mu: f64, ozone: f64, steps: u32) -> V3 {
    let r = GROUND + height;
    if to_sphere(r, mu, GROUND).is_some() {
        return [0.0; 3];
    }
    let way = to_sphere(r, mu, TOP).unwrap_or(0.0);
    let mut depth = [0.0; 3];
    for k in 0..steps {
        let [a, b] = [k, k + 1].map(|k| f64::from(k) / f64::from(steps));
        let t = way * (a * a + b * b) / 2.0;
        let taken = medium((r * r + t * t + 2.0 * r * mu * t).sqrt() - GROUND, ozone).taken;
        depth = [0, 1, 2].map(|c| depth[c] + taken[c] * way * (b * b - a * a));
    }
    depth.map(|d| (-d).exp())
}
/// Where a table's texel coordinate is between the middles of its first and last texels.
fn unit_of(uv: f64, size: u32) -> f64 {
    ((uv * f64::from(size) - 0.5) / f64::from(size - 1)).clamp(0.0, 1.0)
}
/// The height and angle the transmittance table has at `uv` (Bruneton 2008, as Unreal's `UvToLutTransmittanceParams`).
fn transmittance_place(u: f64, v: f64) -> [f64; 2] {
    let level = (TOP * TOP - GROUND * GROUND).sqrt();
    let rho = level * unit_of(v, TRANSMITTANCE_SIZE[1]);
    let r = (rho * rho + GROUND * GROUND).sqrt();
    let least = TOP - r;
    let way = least + unit_of(u, TRANSMITTANCE_SIZE[0]) * (rho + level - least);
    let mu = if way == 0.0 { 1.0 } else { (level * level - rho * rho - way * way) / (2.0 * r * way) };
    [r - GROUND, mu.clamp(-1.0, 1.0)]
}

fn table_look(sun_up: f64, ozone: f64) -> Look {
    let side = (1.0 - sun_up * sun_up).sqrt();
    Look::new(&[(at::SUN, [side, sun_up, 0.0, 1.0]), (at::AIR, [AIR[0], AIR[1], AIR[2], ozone]), (at::ALBEDO, [0.3, 0.2, 0.1, 0.0])])
}

#[test]
fn what_the_air_lets_through_is_its_integral_where_the_table_has_it() {
    let mut tables = module(Module::Tables);
    table_look(0.5, 1.0).bind(&mut tables);
    for (height, mu) in [(1.0, 1.0), (1000.0, 0.3), (1000.0, 0.01), (12_000.0, -0.02), (60_000.0, 0.7), (90_000.0, -0.1)] {
        let uv = ask(&mut tables, "transmittance_uv", &[height, mu]);
        assert!(uv.iter().all(|v| (0.0..=1.0).contains(v)));
        let [there, along] = transmittance_place(uv[0], uv[1]);
        near(&[there, along], &[height, mu], 2e-3, 100.0, "the place the table has it at");
        let back = ask(&mut tables, "transmittance_place", &uv);
        near(&back, &[there, along], 1e-3, 100.0, "and the place it writes there");
        let got = ask(&mut tables, "transmitted", &[height, mu]);
        near(&got, &transmitted(height, mu, 1.0, 20_000), 0.01, 0.3, &format!("{height} m, {mu}"));
    }
}

/// The scattering of every order above the first, against `multipleScatteringTable` of today's sky, whose texels these are
/// (`rayleigh`, `mie` and `ozone` 1, a ground of 0.3, 0.2, 0.1).
#[test]
fn the_light_of_every_order_is_todays_table() {
    let mut tables = module(Module::Tables);
    table_look(0.5, 1.0).bind(&mut tables);
    tables.textures(|read| {
        assert_eq!((read.group, read.binding), (0, 2));
        let [height, mu] = transmittance_place(number(read.at[0]), number(read.at[1]));
        let [r, g, b] = transmitted(height, mu, 1.0, 64);
        [r, g, b, 1.0].map(|v| (v as f32).to_bits())
    });
    for ([x, y], want) in [
        ([31, 0], [0.0536172, 0.0460538, 0.0404362]),
        ([20, 0], [0.0202045, 0.0200227, 0.0226048]),
        ([24, 4], [0.0267204, 0.0241281, 0.0270314]),
        ([31, 12], [0.0413344, 0.0291623, 0.0267037]),
        ([17, 31], [0.00623976, 0.00590201, 0.00988848]),
        ([10, 3], [0.0; 3]),
    ] {
        let place = [x, y].map(|v| (f64::from(v) + 0.5) / f64::from(SCATTERING_SIZE[0]));
        let got = ask(&mut tables, "every_order", &[place[1] * 100_000.0, place[0] * 2.0 - 1.0]);
        near(&got, &want, 0.01, 0.003, &format!("texel {x}, {y}"));
    }
}

/// The light of a sun of 1 the air turns to a viewer 1 km up, of the first order, summed finely; and `orders` from
/// everywhere at each place.
fn seen_air(ray: V3, sun: V3, orders: f64) -> V3 {
    let start = GROUND + 1000.0;
    let mu = dot(ray, sun);
    let g = AIR[2];
    let by_air = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
    let by_haze = 3.0 / (8.0 * PI) * (1.0 - g * g) * (1.0 + mu * mu) / ((2.0 + g * g) * (1.0 + g * g - 2.0 * g * mu).powf(1.5));
    let way = to_sphere(start, ray[1], TOP).unwrap();
    let steps = 4000;
    let mut depth = [0.0; 3];
    let mut sum = [0.0; 3];
    for k in 0..steps {
        let (a, b) = (f64::from(k) / f64::from(steps), f64::from(k + 1) / f64::from(steps));
        let (t, step) = (way * (a * a + b * b) / 2.0, way * (b * b - a * a));
        let place = [ray[0] * t, start + ray[1] * t, ray[2] * t];
        let r = dot(place, place).sqrt();
        let here = medium(r - GROUND, 1.0);
        let light = transmitted(r - GROUND, dot(place, sun) / r, 1.0, 60);
        for c in 0..3 {
            let half = depth[c] + here.taken[c] * step / 2.0;
            sum[c] += (-half).exp() * step * (light[c] * (here.air[c] * by_air + here.haze * by_haze) + orders * (here.air[c] + here.haze));
            depth[c] += here.taken[c] * step;
        }
    }
    sum
}

#[test]
fn the_sky_around_a_viewer_is_the_light_its_air_turns_there() {
    for (sun_up, orders) in [(0.8, 0.0), (0.05, 0.0), (0.5, 0.03)] {
        let look = table_look(sun_up, 1.0);
        let sun: V3 = [look.0[0], look.0[1], look.0[2]];
        let mut tables = module(Module::Tables);
        look.bind(&mut tables);
        tables.textures(move |read| {
            if read.binding == 3 {
                return [(orders as f32).to_bits(); 4];
            }
            let [height, mu] = transmittance_place(number(read.at[0]), number(read.at[1]));
            let [r, g, b] = transmitted(height, mu, 1.0, 64);
            [r, g, b, 1.0].map(|v| (v as f32).to_bits())
        });
        for uv in [[0.02, 0.3], [0.4, 0.15], [0.75, 0.6], [0.98, 0.98]] {
            let ray = ask(&mut tables, "around_direction", &uv);
            let ray = [ray[0], ray[1], ray[2]];
            near(&[dot(ray, ray)], &[1.0], 1e-5, 0.0, "a direction");
            // the picture finds it where it was made, on either side of the sun
            for side in [1.0, -1.0] {
                let back = ask(&mut tables, "around_uv", &[ray[0], ray[1], side * ray[2], sun[0], sun[1], sun[2]]);
                near(&back, &uv, 1e-3, 1.0, "its place in the table");
            }
            let got = ask(&mut tables, "air_light", &[ray[0], ray[1], ray[2], sun[0], sun[1], sun[2]]);
            let want = seen_air(ray, sun, orders);
            near(&got, &want, 0.03, 0.02, &format!("the sun at {sun_up}, {uv:?}"));
        }
    }
    // (the rows are closest at the horizon: a texel there is under a hundredth of a degree)
    let mut tables = module(Module::Tables);
    let first = ask(&mut tables, "around_direction", &[0.0, 1.5 / f64::from(AROUND_SIZE[1])]);
    assert!(first[1].asin().to_degrees() < 0.01, "{first:?}");
}

/// A sky of one shell of cumulus from 1,500 to 4,000 m, whose noise is the same everywhere: `cloud` of its densest where the
/// profile is whole.
fn shell_look(sun: V3, ground: f64) -> Look {
    Look::new(&[
        (at::SHELLS, [1500.0, 4000.0, 1.0, 0.002]),
        (at::SHELLS + 1, [1.0 / 12_000.0, 8.0 / 12_000.0, 1.0, 1.0]),
        (at::SHELLS + 3, [1.0, 0.9, 0.8, 0.0]),
        (at::CLOUD_SUN, [sun[0], sun[1], sun[2], ground]),
        (at::CLOUD_LIGHT, [2.0, 3.0, 4.0, 0.0]),
        (at::CLOUD_AMBIENT, [0.5, 0.25, 0.125, 0.0]),
        (at::CLOUD_STEPS, [128.0, 8.0, 50_000.0, 0.0]),
    ])
}
/// The noises of [`shell_look`]: whole shapes that no detail eats.
fn even_noise(read: &Read) -> [u32; 4] {
    match (read.group, read.binding) {
        (0, 5) => [1.0f32, 1.0, 1.0, 1.0].map(f32::to_bits),
        (0, 6) => [1.0f32, 1.0, 1.0, 1.0].map(f32::to_bits),
        other => panic!("read {other:?}"),
    }
}
fn smooth(a: f64, b: f64, x: f64) -> f64 {
    let t = ((x - a) / (b - a)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}
/// The light that shell takes a metre at `height` over the ground, for the march (whose detail eats at the foot of a cloud)
/// and for a light's way (which has none).
fn shell_density(height: f64, detailed: bool) -> f64 {
    let h = (height - 1500.0) / 2500.0;
    if !(0.0..=1.0).contains(&h) {
        return 0.0;
    }
    let cloud = smooth(0.0, 0.1, h) * (1.0 - smooth(0.6, 0.95, h));
    let eaten = if detailed { (1.0 - (h * 10.0).min(1.0)) * 0.35 } else { 0.0 };
    ((cloud - eaten) / (1.0 - eaten)).clamp(0.0, 1.0) * 0.002
}
fn height_after(height: f64, mu: f64, way: f64) -> f64 {
    let r = GROUND + height;
    (r * r + 2.0 * r * mu * way + way * way).sqrt() - GROUND
}
fn through_cloud(depth: f64) -> f64 {
    (-depth).exp().max(0.7 * (-0.25 * depth).exp())
}

#[test]
fn a_view_ray_finds_the_light_the_way_and_the_depth_of_the_shell_it_crosses() {
    let sun = unit([0.5, 0.6, -0.2]);
    let lobe = |mu: f64, g: f64| (1.0 - g * g) / (1.0 + g * g - 2.0 * g * mu).powf(1.5);
    // from the ground, from inside and from over the shell; the World's origin 40 m up
    for (eye, ray) in [
        ([120.0, 5.0, -30.0], [0.1, 0.9, 0.3]),
        ([0.0, 5.0, 0.0], [0.8, 0.35, 0.1]),
        ([0.0, 2000.0, 0.0], [0.6, 0.2, 0.7]),
        ([0.0, 2500.0, 0.0], [0.9, -0.5, 0.2]),
        ([0.0, 6000.0, 0.0], [0.5, -0.6, -0.2]),
    ] {
        let ray = unit(ray);
        let mut march = module(Module::March);
        shell_look(sun, 40.0).bind(&mut march);
        march.textures(even_noise);
        let height: f64 = eye[1] + 40.0;
        let toward = 0.3 * lobe(dot(ray, sun), -0.3) + 0.7 * lobe(dot(ray, sun), 0.8);
        // the ray summed finely
        let (step, mut through, mut ways) = (2.0, 1.0f64, 0.0);
        let mut light = [0.0; 3];
        for k in 0..25_000 {
            let way = (f64::from(k) + 0.5) * step;
            let there = height_after(height, ray[1], way);
            let density = shell_density(there, true);
            // (what is behind a hundredth is not looked for)
            if there < 0.0 || through < 0.01 {
                break;
            }
            if density == 0.0 {
                continue;
            }
            let metres = ((4000.0 - there) / sun[1]).min(3000.0);
            let depth: f64 = (0..8).map(|i| shell_density(there + sun[1] * metres * (f64::from(i) + 0.5) / 8.0, false) * metres / 8.0).sum();
            let direct = toward * through_cloud(depth) * (1.0 - 0.5 * (-2.0 * depth).exp());
            let h = (there - 1500.0) / 2500.0;
            let share = through * (1.0 - (-density * step).exp());
            for c in 0..3 {
                light[c] += share * [1.0, 0.9, 0.8][c] * ([2.0, 3.0, 4.0][c] * direct + [0.5, 0.25, 0.125][c] * (0.4 + 0.6 * h));
            }
            ways += share * way;
            through *= (-density * step).exp();
        }
        let got = ask(&mut march, "march_clouds", &[eye[0], eye[1], eye[2], ray[0], ray[1], ray[2], 128.0, 8.0, 0.5]);
        let what = format!("from {eye:?} along {ray:?}");
        assert!(through < 0.9, "{what}: a cloud is there");
        near(&got[0..3], &light, 0.04, 0.0, &what);
        near(&[got[3]], &[through], 0.03, 1.0, &what);
        near(&[got[4]], &[ways / (1.0 - through)], 0.03, 0.0, &what);
    }
    // a ray that looks away from the shell, and one into the ground under it, find none
    let mut march = module(Module::March);
    shell_look(sun, 40.0).bind(&mut march);
    march.textures(even_noise);
    for (up, down) in [(6000.0, 0.4), (5.0, -0.4)] {
        let ray = unit([0.8, down, 0.0]);
        let got = ask(&mut march, "march_clouds", &[0.0, up, 0.0, ray[0], ray[1], ray[2], 64.0, 6.0, 0.5]);
        assert_eq!(got, [0.0, 0.0, 0.0, 1.0, 50_000.0]);
    }
}

#[test]
fn the_ground_is_in_the_shade_of_the_shell_between_it_and_the_sun() {
    for (sun, reach) in [(unit([0.3, 0.8, 0.1]), 15_000.0), (unit([1.0, 0.1, 0.0]), 15_000.0)] {
        let mut shade = module(Module::Shade);
        shell_look(sun, 0.0).bind(&mut shade);
        shade.bind("shade", floats(&[100.0, -50.0, 16_000.0, reach]));
        shade.textures(even_noise);
        let (mut depth, mut start) = (0.0, None);
        for k in 0..200_000 {
            let way = (f64::from(k) + 0.5) * 0.5;
            let there = height_after(0.0, sun[1], way);
            if there >= 1500.0 {
                let first = *start.get_or_insert(way);
                depth += if way - first < reach { shell_density(there, false) * 0.5 } else { 0.0 };
            }
        }
        near(&ask(&mut shade, "shade_at", &[0.3, 0.6]), &[through_cloud(depth)], 0.03, 0.0, "the shade");
    }
}

/// The clouds' noises repeat, so that a layer has no seam, and are not flat.
#[test]
fn the_clouds_noises_repeat_and_vary() {
    let mut noise = module(Module::Noise);
    let mut least = [1.0f64; 4];
    let mut most = [0.0f64; 4];
    for k in 0..24 {
        let p = [0.137, 0.311, 0.593].map(|step: f64| (f64::from(k) * step).fract());
        let here = ask(&mut noise, "shape_at", &p);
        let there = ask(&mut noise, "shape_at", &[p[0] + 1.0, p[1] - 1.0, p[2] + 2.0]);
        near(&there, &here, 2e-3, 1.0, "a period on");
        for c in 0..4 {
            assert!((0.0..=1.0).contains(&here[c]));
            least[c] = least[c].min(here[c]);
            most[c] = most[c].max(here[c]);
        }
    }
    assert!((0..4).all(|c| most[c] - least[c] > 0.1), "{least:?} to {most:?}");
}

/// The view's block of a camera at the origin that looks along +Z, two across and one up a metre deep, over `size` pixels.
fn view(size: [f64; 2], to_previous: &[f64; 16], marched: [f64; 4]) -> Vec<u32> {
    let mut out = Vec::new();
    for _ in 0..2 {
        out.extend([1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0]);
    }
    out.extend(to_previous);
    out.extend([0.0; 4]);
    out.extend([2.0 / size[0], -1.0 / size[1], -1.0, 0.5]);
    out.extend([0.0, 0.0, size[0] / 2.0, size[1] / 2.0]);
    out.extend(marched);
    floats(&out)
}
/// The clip space of a camera at `eye` that looks as [`view`]'s does.
fn clip_from(eye: V3) -> [f64; 16] {
    // x over 1, y over a half: x' = x, y' = 2 y, w = z
    [1.0, 0.0, 0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, -eye[0], -2.0 * eye[1], -eye[2], -eye[2]]
}

#[test]
fn what_is_kept_of_the_clouds_is_where_the_cloud_was_not_where_the_sky_is() {
    let size = [200.0, 100.0];
    // the camera went 300 m to the right; the cloud is 3 km away: it stood a tenth further right, 5 of 100 texels
    let moved = clip_from([-300.0, 0.0, 0.0]);
    let kept = |metres: f64, marched: [f64; 4], to_previous: &[f64; 16], before: f32| {
        let mut resolve = module(Module::Resolve);
        resolve.bind("view", view(size, to_previous, marched));
        let asked = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        let seen = std::rc::Rc::clone(&asked);
        resolve.texture_sizes(|_, _| [100, 50]);
        resolve.textures(move |read| match read.binding {
            // (a chequer of 0.4 and 0.6: what is kept is held between them)
            2 => [if (read.at[0] + read.at[1]) % 2 == 0 { 0.4f32 } else { 0.6 }; 4].map(f32::to_bits),
            3 => [(metres as f32).to_bits(); 4],
            4 => {
                seen.borrow_mut().push([number(read.at[0]) * 100.0, number(read.at[1]) * 50.0]);
                [before.to_bits(); 4]
            }
            other => panic!("read {other}"),
        });
        let got = resolve.call("resolved", &[50, 25]).iter().map(|&v| number(word(v))).collect::<Vec<_>>();
        let asked = asked.borrow().clone();
        (got[0], asked)
    };
    let on = [1.0, 1.0, 0.0, 0.0];
    let (light, asked) = kept(3000.0, on, &moved, 0.5);
    near(&asked[0], &[55.5, 25.5], 2e-3, 1.0, "where the cloud was");
    // texel 50, 25 is of the odd ones; 88 of 100 are what was kept
    near(&[light], &[0.88 * 0.5 + 0.12 * 0.6], 1e-5, 0.0, "the mean over the frames");
    let (_, asked) = kept(50_000.0, on, &moved, 0.5);
    near(&asked[0], &[50.8, 25.5], 2e-3, 1.0, "the sky hardly moves");
    // what was there is held to what is around now, and a quarter more
    near(&[kept(3000.0, on, &moved, 9.0).0], &[0.88 * 0.65 + 0.12 * 0.6], 1e-5, 0.0, "held");
    // a cut, and a cloud that was outside the view: the new march alone
    for (marched, from) in [([1.0, 0.0, 0.0, 0.0], moved), (on, clip_from([-3100.0, 0.0, 0.0]))] {
        let (light, asked) = kept(3000.0, marched, &from, 0.5);
        assert!(asked.is_empty());
        near(&[light], &[0.6], 1e-6, 0.0, "new");
    }
}

/// What the picture's textures hold where a test says nothing else: the air's table one colour, no cloud.
fn plain_sky(read: &Read) -> [u32; 4] {
    match (read.group, read.binding) {
        (0, 4) => [0.1f32, 0.2, 0.3, 1.0].map(f32::to_bits),
        other => panic!("read {other:?}"),
    }
}

#[test]
fn the_sky_is_its_air_its_ground_its_discs_and_its_clouds_and_a_cube_that_lights_has_no_disc() {
    let sun = unit([0.0, 0.5, 0.8]);
    let look = Look::new(&[
        (at::SUN, [sun[0], sun[1], sun[2], 10.0]),
        (at::MOON, [0.0, -1.0, 0.0, 0.0]),
        (at::SUN_COLOUR, [1.0, 0.8, 0.6, 5.0]),
        (at::SUN_DISC, [0.27f64.to_radians().cos(), 0.0, 0.0, 0.0]),
        (at::MOON_DISC, [2.0, 0.0, 0.0, 0.0]),
        (at::GROUND, [0.5, 0.4, 0.3, 0.0]),
        (at::ALBEDO, [0.2, 0.2, 0.2, 0.0]),
        (at::OUT, [2.0, 0.1, 4.0, 0.0]),
    ]);
    let mut sky = module(Module::Draw);
    look.bind(&mut sky);
    sky.textures(plain_sky);
    let from = |sky: &mut Evaluator, direction: V3, seen: bool, clouds: [f64; 4], marched: bool| {
        let direction = unit(direction);
        let mut arguments = floats(&[direction[0], direction[1], direction[2], 0.001]);
        arguments.push(u32::from(seen));
        arguments.extend(floats(&clouds));
        arguments.push(u32::from(marched));
        sky.call("sky_from", &arguments).iter().map(|&v| number(word(v))).collect::<Vec<_>>()
    };
    let clear = [0.0, 0.0, 0.0, 1.0];
    let air = [1.0, 2.0, 3.0];
    let up = [-0.4, 0.8, 0.0];
    near(&from(&mut sky, up, true, clear, false), &air.map(|c| 2.0 * c), 1e-5, 0.0, "the air");
    // the ground, lit by the sun's light on it and the zenith's
    let ground = [0.5 + 0.2, 0.4 + 0.4, 0.3 + 0.6];
    near(&from(&mut sky, [1.0, -0.5, 0.0], true, clear, false), &ground.map(|c| 2.0 * c), 1e-5, 0.0, "the ground");
    // the disc at its middle: 40 times its brightness, tinted; and none of it in a cube
    let disc = [1.0 + 200.0, 2.0 + 160.0, 3.0 + 120.0];
    near(&from(&mut sky, sun, true, clear, false), &disc.map(|c| 2.0 * c), 1e-3, 0.0, "the disc");
    near(&from(&mut sky, sun, false, clear, false), &air.map(|c| 2.0 * c), 1e-5, 0.0, "a cube's sky");
    // the picture's pixel that looks at it, and a probe's: its picture lights the World as well, which has the sun's light
    look.with(&[(at::SUN, [0.0, 0.0, 1.0, 10.0])]).bind(&mut sky);
    sky.bind("lighting", LightingRow::NONE.bytes().as_chunks::<4>().0.iter().map(|w| u32::from_le_bytes(*w)).collect());
    for (lights, want) in [(0.0, disc), (1.0, air)] {
        sky.bind("view", view([200.0, 100.0], &clip_from([0.0; 3]), [0.0, 0.0, 0.0, lights]));
        let got = ask(&mut sky, "sky", &[100.0, 50.0, 1.0, 1.0]);
        near(&got[..3], &want.map(|c| 2.0 * c), 1e-3, 0.0, "a pixel at the sun");
    }
    look.bind(&mut sky);
    // what the march found lies over it, the disc too
    let cloud = [0.3, 0.2, 0.1, 0.25];
    let covered = [0, 1, 2].map(|c| 2.0 * (disc[c] * 0.25 + cloud[c]));
    near(&from(&mut sky, sun, true, cloud, true), &covered, 1e-3, 0.0, "a cloud before the disc");
    // three colours: the halfway of a sky as sharp as 1 is halfway
    look.with(&[
        (at::MOON, [0.0, -1.0, 0.0, 1.0]),
        (at::ZENITH, [1.0, 0.0, 0.0, 1.0]),
        (at::HORIZON, [0.0, 1.0, 0.0, 0.0]),
        (at::NADIR, [0.0, 0.0, 1.0, 0.0]),
        (at::SUN_COLOUR, [0.0; 4]),
    ])
    .bind(&mut sky);
    near(&from(&mut sky, [0.75f64.sqrt(), 0.5, 0.0], true, clear, false), &[1.0, 1.0, 0.0], 1e-5, 1.0, "the gradient");
    near(&from(&mut sky, [0.75f64.sqrt(), -0.5, 0.0], true, clear, false), &[0.0, 1.0, 1.0], 1e-5, 1.0, "its ground");
    // a flat layer covers it; a marched one is drawn flat only where nothing is marched
    let layer = |marched: f64| look.with(&[(at::FLAT, [1.0, 1.0, 1.0, 0.1]), (at::FLAT + 1, [0.0, 0.0, 1.0, marched]), (at::FLAT + 2, [1.0; 4])]);
    layer(1.0).bind(&mut sky);
    near(&from(&mut sky, up, true, clear, true), &air.map(|c| 2.0 * c), 1e-5, 0.0, "marched, not flat");
    assert!(from(&mut sky, up, true, clear, false)[2] < 5.0, "no march: drawn flat");
    layer(0.0).bind(&mut sky);
    assert!(from(&mut sky, up, true, clear, true)[2] < 5.0, "a flat layer");
}

/// The baked sky's fog (its cube no fog pass sees), its fade at the horizon, and its ground clear of both.
#[test]
fn a_baked_sky_holds_its_fog_and_its_ground_is_clear_of_it() {
    let base = [
        (at::SUN, [0.0, 1.0, 0.0, 10.0]),
        (at::MOON, [0.0, -1.0, 0.0, 0.0]),
        (at::SUN_DISC, [2.0, 0.0, 0.0, 0.0]),
        (at::MOON_DISC, [2.0, 0.0, 0.0, 0.0]),
        (at::EDGE, [7.0, 7.0, 7.0, 1.0]),
        (at::OUT, [1.0, 0.2, 4.0, 0.0]),
    ];
    let mut bake = module(Module::Bake);
    bake.textures(plain_sky);
    let mut from = |look: &Look, direction: V3| {
        look.bind(&mut bake);
        let [x, y, z] = unit(direction);
        ask(&mut bake, "baked_sky", &[x, y, z, 0.01])
    };
    let look = Look::new(&base);
    near(&from(&look, [1.0, 0.0, 0.0]), &[7.0; 3], 1e-5, 0.0, "the horizon's colour at the horizon");
    near(&from(&look, [1.0, 1.0, 0.0]), &[1.0, 2.0, 3.0], 1e-5, 0.0, "and none of it above");
    let fogged = look.with(&[(at::FOG, [4.0, 5.0, 6.0, 0.5])]);
    near(&from(&fogged, [1.0, 1.0, 0.0]), &[2.5, 3.5, 4.5], 1e-5, 0.0, "half of it fog");
    let ground = from(&look, [1.0, -1.0, 0.0]);
    near(&from(&fogged, [1.0, -1.0, 0.0]), &ground, 0.0, 0.0, "the ground");
    // height fog: up to 100 m of one density, over twenty kilometres of way
    let high = fogged.with(&[(at::FOG, [4.0, 5.0, 6.0, 1.0]), (at::FOG_HEIGHT, [0.001, 100.0, 0.01, 1.0])]);
    let sine: f64 = 0.5f64.sqrt();
    let depth = 0.001 * (100.0 / sine + (1.0 - (-0.01 * (20_000.0 * sine - 100.0)).exp()) / 0.01 / sine);
    let through = (-depth).exp();
    let want = [0, 1, 2].map(|c| [1.0, 2.0, 3.0][c] * through + [4.0, 5.0, 6.0][c] * (1.0 - through));
    near(&from(&high, [1.0, 1.0, 0.0]), &want, 1e-4, 0.0, "the height fog");
}

/// The clouds' shadow is the sun's own: a surface and a froxel are given it by `sun_light`.
#[test]
fn the_sun_shines_through_the_clouds_on_the_ray_of_each_place() {
    let text = render_shader::fog::compose(render_shader::fog::Module::Scatter).unwrap().into_text();
    let mut scatter = Evaluator::new(&text);
    let mut row = LightingRow::NONE;
    for k in 0..2 {
        row.suns[k] = Sun { direction: [-0.6, -0.8, 0.0, Sun::RADIUS], radiance: [2.0, 3.0, 4.0, 0.0], which: [0, 0, 1, 0] };
    }
    row.counts[1] = 2;
    // the second sun's; the map 1 km a side about (100, 200), the World's origin 30 m up
    row.clouds = [100.0, 200.0, 0.001, 1.0];
    row.cloud_sun = [0.75, 0.0, 30.0, 0.0];
    scatter.bind("lighting", row.bytes().as_chunks::<4>().0.iter().map(|w| u32::from_le_bytes(*w)).collect());
    scatter.textures(|read| {
        assert_eq!((read.group, read.binding), (3, render_shader::lighting::bind::LUTS));
        assert_eq!(number(read.level.unwrap()), f64::from(table::CLOUD_SHADOW));
        // what is let through is told by the place: a ramp along x
        [(number(read.at[0]) as f32).to_bits(); 4]
    });
    let mut shadow = |sun: u32, place: V3| {
        let mut arguments = vec![sun];
        arguments.extend(floats(&place));
        number(word(scatter.call("cloud_shadow", &arguments)[0]))
    };
    near(&[shadow(1, [200.0, -30.0, 200.0])], &[0.6], 1e-5, 0.0, "on the ground");
    // 100 m up it is on the ray of a place 75 m on, away from the sun
    near(&[shadow(1, [200.0, 70.0, 200.0])], &[0.525], 1e-5, 0.0, "over the ground");
    near(&[shadow(1, [5000.0, 0.0, 200.0])], &[0.5], 1e-5, 0.0, "outside the map: its middle's");
    assert_eq!(shadow(0, [200.0, -30.0, 200.0]), 1.0, "another sun");
    let lit = scatter.call("sun_light", &{
        let mut arguments = vec![1];
        arguments.extend(floats(&[200.0, -30.0, 200.0]));
        arguments
    });
    let lit: Vec<f64> = lit.iter().map(|&v| number(word(v))).collect();
    assert!(lit.windows(3).any(|v| (v[0] - 1.2).abs() < 1e-5 && (v[1] - 1.8).abs() < 1e-5 && (v[2] - 2.4).abs() < 1e-5), "{lit:?}");
}
