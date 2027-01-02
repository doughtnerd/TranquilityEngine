//! The volumetric fog's text (CM4, task D12a; `shaders/fog/`, `shaders/lighting/volumes.wgsl`), run on this machine by
//! naga's evaluator (`kernel_eval`): the kernels one after another as a frame runs them, and a surface's read of what
//! they made, against the closed form of a medium that is the same everywhere; what the fog is made of; the light a
//! froxel meets, of a sun and of lamps with their shadows; and what it keeps of the frame before.
//!
//! What this cannot see is what a GPU adds: its rounding, half floats, and how its sampler weighs eight texels.

mod kernel_eval;

use std::cell::Cell;
use std::collections::HashMap;
use std::f64::consts::PI;
use std::rc::Rc;

use kernel_eval::{cases, kernel_text, word, Evaluator, Read};
use naga::Literal;
use render_shader::fog::{compose, Module, VIEW_BYTES};
use render_shader::geometry::GeometryVariant;
use render_shader::lighting::{bind, flag, LightRecord, LightingRow, Sun};

type V3 = [f64; 3];

/// `Light.kind` (`render_abi::tables::light_kind`).
const POINT: u8 = 1;
const SPOT: u8 = 2;
const AREA: u8 = 4;

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn add(a: V3, b: V3, by: f64) -> V3 {
    [0, 1, 2].map(|k| a[k] + b[k] * by)
}
fn unit(a: V3) -> V3 {
    let length = dot(a, a).sqrt();
    a.map(|v| v / length)
}
fn floats(values: &[f64]) -> Vec<u32> {
    values.iter().map(|&v| (v as f32).to_bits()).collect()
}
fn numbers(answer: &[Literal]) -> Vec<f64> {
    answer.iter().map(|&v| f64::from(f32::from_bits(word(v)))).collect()
}
fn words(bytes: &[u8]) -> Vec<u32> {
    bytes.as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect()
}

fn text(module: Module) -> String {
    compose(module).unwrap_or_else(|e| panic!("{e}")).text().to_owned()
}

/// `got` within a share `part` of `want`, or that much of `scale` where it is near nothing.
#[track_caller]
fn near(got: &[f64], want: &[f64], part: f64, scale: f64, what: &str) {
    assert_eq!(got.len(), want.len());
    for (g, w) in got.iter().zip(want) {
        assert!((g - w).abs() <= part * w.abs().max(scale), "{what}: {got:?}, not {want:?}");
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The view, as `render-core/src/passes/froxels/look.rs` writes it.

const IDENTITY: [f64; 16] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];

/// A camera at the origin looking along +Z, half a metre wide and high each way a metre off, and its grid: eight by six
/// froxels of 16 pixels, from column 2 of the volumes.
#[derive(Clone)]
struct View {
    slices: u32,
    start: f64,
    end: f64,
    to_previous: [f64; 16],
    /// Points a slice; where the first is; another place in every froxel; lit at the point.
    points: [f64; 4],
    remembers: bool,
    /// Density, base, falloff, noise's amount.
    height: [f64; 4],
    noise: [f64; 4],
    albedo: V3,
    forward: f64,
    /// First volume, how many, first particle, first tile's list.
    media: [u32; 4],
    ambient: f64,
    particles: bool,
    /// Where a froxel the frame before did not have is lit; one place, its usual one, with none.
    misses: Vec<V3>,
}

const COLUMNS: [u32; 2] = [8, 6];
const FIRST: u32 = 2;
const PIXELS: f64 = 16.0;
/// The view's rectangle of its target.
const RECT: [f64; 4] = [100.0, 50.0, 128.0, 96.0];
/// The volumes: other views' froxels on both sides.
const VOLUME: [u32; 2] = [13, 6];

/// A perspective projection's words for the view: x and y are the view's by twice the depth.
fn projection() -> [f64; 16] {
    let mut p = IDENTITY;
    (p[0], p[5], p[11], p[15]) = (2.0, 2.0, 1.0, 0.0);
    p
}

impl View {
    fn new() -> View {
        View {
            slices: 24,
            start: 0.5,
            end: 40.0,
            to_previous: projection(),
            points: [1.0, 0.5, 0.0, 0.0],
            remembers: false,
            height: [0.0; 4],
            noise: [0.0, 0.0, 0.0, 1.0],
            albedo: [1.0; 3],
            forward: 0.0,
            media: [0; 4],
            ambient: 0.0,
            particles: false,
            misses: Vec::new(),
        }
    }
    /// The scale of the slices' logarithm: `log2` of 1 plus it times the depth past the start is the slice over 32.
    fn scale(&self) -> f64 {
        ((f64::from(self.slices) / 32.0).exp2() - 1.0) / (self.end - self.start)
    }
    fn depth(&self, slice: f64) -> f64 {
        self.start + ((slice / 32.0).exp2() - 1.0) / self.scale()
    }
    fn block(&self) -> Vec<u32> {
        let mut out = floats(&IDENTITY);
        out.extend(floats(&IDENTITY));
        out.extend(floats(&self.to_previous));
        // the frame before's view depth is its clip space's w
        out.extend(floats(&[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0]));
        out.extend(floats(&[1.0 / RECT[2], -1.0 / RECT[3], -0.5, 0.5]));
        out.extend([COLUMNS[0], COLUMNS[1], self.slices, FIRST]);
        out.extend(floats(&[self.start, self.scale(), self.end, PIXELS]));
        out.extend(floats(&RECT));
        out.extend(floats(&self.points));
        out.extend(floats(&[0.5, 0.5, f64::from(u8::from(self.remembers)), 0.9]));
        out.extend(floats(&self.height));
        out.extend(floats(&self.noise));
        let [r, g, b] = self.albedo;
        out.extend(floats(&[r, g, b, self.forward]));
        out.extend(self.media);
        let places = self.misses.len().max(1) as f64;
        out.extend(floats(&[self.ambient, f64::from(u8::from(self.particles)), places, 0.0]));
        for at in 0..4 {
            let [x, y, z] = self.misses.get(at).copied().unwrap_or_default();
            out.extend(floats(&[x, y, z, 0.0]));
        }
        assert_eq!(out.len() * 4, VIEW_BYTES);
        out
    }
    /// The way of the middle of column `[x, y]`, a metre deep.
    fn way(&self, [x, y]: [f64; 2]) -> V3 {
        [(x + 0.5) * PIXELS / RECT[2] - 0.5, 0.5 - (y + 0.5) * PIXELS / RECT[3], 1.0]
    }
}

/// A row of a frame with one sun, whose light goes along `direction`.
fn sunny(direction: V3, radiance: V3) -> LightingRow {
    let mut row = LightingRow::NONE;
    let [x, y, z] = direction.map(|v| v as f32);
    let [r, g, b] = radiance.map(|v| v as f32);
    // (a sun of row 0, with no map)
    row.suns[0] = Sun { direction: [x, y, z, Sun::RADIUS], radiance: [r, g, b, 0.0], which: [0, 0, 1, 0] };
    row.counts[1] = 1;
    row
}

/// Henyey and Greenstein's phase function.
fn phase(forward: f64, cosine: f64) -> f64 {
    let g2 = forward * forward;
    (1.0 - g2) / (4.0 * PI * (1.0 + g2 - 2.0 * forward * cosine).powf(1.5))
}

/// A function's body is in the kernel once a call, to the compiler that makes it for the device: what lights a froxel has
/// one call the whole way down, whatever the light and however many places it is lit at.
#[test]
fn what_lights_a_froxel_is_in_the_kernel_once() {
    let text = text(Module::Scatter);
    for (call, defined) in [("light_in(", 1), ("light_at(", 1), ("turned(", 1), ("light_about(", 1), ("local_light(", 1), ("sun_light(", 1)] {
        let found = text.lines().filter(|line| !line.trim_start().starts_with("//")).map(|line| line.matches(call).count()).sum::<usize>();
        // (`direct_light` is in the lights' chunk too, and is not called here)
        let elsewhere = usize::from(call == "light_about(");
        assert_eq!(found, defined + 1 + elsewhere, "{call}");
    }
}

/// The kernel that scatters, over `view` and `row`, with `media`.
fn scatterer(view: &View, row: &LightingRow, media: Vec<u32>) -> Evaluator {
    let mut kernel = Evaluator::new(&text(Module::Scatter));
    kernel.bind("view", view.block());
    kernel.bind("lighting", words(row.bytes()));
    kernel.bind("media", media);
    kernel
}

/// A row of lights' shares, all of them whole.
fn whole_shares() -> Vec<u32> {
    floats(&[1.0; 4])
}

type Texels = HashMap<[u32; 3], [f64; 4]>;

fn texels(stored: Vec<([u32; 3], [u32; 4])>) -> Texels {
    let mut out = HashMap::new();
    for (at, value) in stored {
        let value = value.map(|v| f64::from(f32::from_bits(v)));
        assert!(out.insert(at, value).is_none(), "{at:?} is written twice");
    }
    out
}

/// What a linear sampler gives of `held` at `at`, 0 to 1 each way.
fn filtered(held: &Texels, size: [u32; 3], at: [f64; 3]) -> [f64; 4] {
    let place: [f64; 3] = core::array::from_fn(|k| at[k] * f64::from(size[k]) - 0.5);
    let mut sum = [0.0; 4];
    for corner in 0..8 {
        let mut weight = 1.0;
        let texel: [u32; 3] = core::array::from_fn(|k| {
            let (low, side) = (place[k].floor(), corner >> k & 1);
            // (a place is a float's: within a hair of a texel's middle it is that middle)
            let share = place[k] - low;
            let share = if share < 1e-4 { 0.0 } else if share > 1.0 - 1e-4 { 1.0 } else { share };
            weight *= if side == 1 { share } else { 1.0 - share };
            (low + f64::from(side)).clamp(0.0, f64::from(size[k] - 1)) as u32
        });
        if weight > 0.0 {
            let value = held.get(&texel).unwrap_or_else(|| panic!("{texel:?} is not the view's"));
            sum = core::array::from_fn(|k| sum[k] + value[k] * weight);
        }
    }
    sum
}

fn read_at(read: &Read) -> [f64; 3] {
    let at: Vec<f64> = read.at.iter().map(|&w| f64::from(f32::from_bits(w))).collect();
    at.try_into().expect("a place in a volume")
}

fn bits(value: [f64; 4]) -> [u32; 4] {
    value.map(|v| (v as f32).to_bits())
}

// ---------------------------------------------------------------------------------------------------------------------

#[test]
fn the_modules_are_whole_with_the_one_capability_the_devices_have() {
    for module in [Module::Scatter, Module::Walk, Module::Over] {
        let text = text(module);
        let parsed = naga::front::wgsl::parse_str(&text).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&text)));
        naga::valid::Validator::new(
            naga::valid::ValidationFlags::all(),
            naga::valid::Capabilities::CUBE_ARRAY_TEXTURES,
        )
        .validate(&parsed)
        .unwrap_or_else(|e| panic!("{}", e.emit_to_string(&text)));
    }
}

/// The frame's kernels one after another for a column, and the surface's read: in a medium that is the same everywhere,
/// lit by one sun, the light that is scattered to the camera up to a depth is what the medium takes that far, times the
/// share it scatters, times the light turned this way; and what is let through is Beer's law.
#[test]
fn a_uniform_medium_in_one_sun_is_the_closed_form_at_every_depth() {
    let (taken, albedo, radiance) = (0.09, [0.9, 0.6, 0.3], [2.0, 3.0, 5.0]);
    let direction = unit([0.4, -0.8, 0.5]);
    for forward in [0.0, 0.6, -0.4] {
        let view = View {
            height: [taken, 1e6, 0.0, 0.0],
            albedo,
            forward,
            points: [4.0, 0.5, 0.0, 0.0],
            ..View::new()
        };
        for column in [[1u32, 4], [7, 0]] {
            let mut scatter = scatterer(&view, &sunny(direction, radiance), whole_shares());
            for slice in 0..view.slices {
                scatter.call("scatter", &[column[0], column[1], slice]);
            }
            // (nothing outside of the view's box, whatever the workgroup covers)
            scatter.call("scatter", &[COLUMNS[0], column[1], 0]);
            scatter.call("scatter", &[column[0], column[1], view.slices]);
            let scattered = texels(scatter.stored());
            assert_eq!(scattered.len(), view.slices as usize);

            let mut walk = Evaluator::new(&text(Module::Walk));
            walk.bind("view", view.block());
            walk.textures(move |read| {
                assert_eq!((read.group, read.binding), (1, 0));
                bits(scattered[&[read.at[0], read.at[1], read.at[2]]])
            });
            walk.call("walk", &[column[0], column[1], 0]);
            walk.call("walk", &[COLUMNS[0], column[1], 0]);
            let walked = Rc::new(texels(walk.stored()));
            assert_eq!(walked.len(), view.slices as usize);

            let way = view.way(column.map(f64::from));
            let slant = dot(way, way).sqrt();
            // light that goes along `direction` is turned to minus the way: by the angle between the two
            let turned = phase(forward, -dot(direction, unit(way)));
            let closed = |depth: f64| {
                let through = (-taken * (depth - view.start).max(0.0) * slant).exp();
                let [r, g, b] = [0, 1, 2].map(|k| albedo[k] * radiance[k] * turned * (1.0 - through));
                [r, g, b, through]
            };
            let light = closed(1e9)[2];

            let mut row = LightingRow::NONE;
            row.counts[0] = flag::FROXELS;
            row.froxels = [
                view.start as f32,
                view.scale() as f32,
                view.end as f32,
                (FIRST * 256) as f32 + PIXELS as f32,
            ];
            row.rect = RECT.map(|v| v as f32);
            let mut surface = Evaluator::new(&lit());
            surface.bind("lighting", words(row.bytes()));
            let size = [VOLUME[0], VOLUME[1], view.slices];
            surface.volume_sizes(move |group, binding| {
                assert_eq!((group, binding), (3, bind::FROXELS));
                size
            });
            // (the columns beside it, which the curve across takes in, answer as it does: what is asked here is the way in)
            let own = [0, 1].map(|k| f64::from(column[k] + [FIRST, 0][k]) + 0.5);
            surface.textures(move |read| {
                let [x, y, z] = read_at(read);
                for (at, k) in [(x, 0), (y, 1)] {
                    assert!((at * f64::from(size[k]) - own[k]).abs() < 1.0, "a column next to it at the most");
                }
                bits(filtered(&walked, size, [own[0] / f64::from(size[0]), own[1] / f64::from(size[1]), z]))
            });
            let pixel = [0, 1].map(|k| RECT[k] + (f64::from(column[k]) + 0.5) * PIXELS);
            let mut seen = |depth: f64| numbers(&surface.call("froxels_before", &floats(&[pixel[0], pixel[1], depth])));
            for slice in [1.0, 2.0, 7.0, 16.0, 23.0, 24.0] {
                let depth = view.depth(slice);
                near(&seen(depth), &closed(depth), 1e-4, light, &format!("{forward} {column:?}, the end of slice {slice}"));
            }
            // between two slices' ends the walk is read as a line: within a hundredth of the most there is
            for depth in [0.7, 1.9, 5.3, 12.0, 26.5, 39.0] {
                near(&seen(depth), &closed(depth), 1e-2, light, &format!("{forward} {column:?}, {depth} m"));
            }
            // none before the first slice, and all of it for whatever is past the last: the sky
            near(&seen(0.2), &[0.0, 0.0, 0.0, 1.0], 1e-6, 1.0, "at the camera");
            near(&seen(1e8), &closed(view.end), 1e-4, light, "the sky");
        }
    }
}

/// A lit module of the colour pass, which has the surface's chunk.
fn lit() -> String {
    render_shader::colour::compose(GeometryVariant::new(GeometryVariant::NORMAL)).unwrap().into_text()
}

#[test]
fn a_surface_reads_its_own_views_froxels_alone_and_none_where_there_are_none() {
    let view = View::new();
    // the view's own froxels hold their column, and the views' beside it are not there
    let mut held = Texels::new();
    for z in 0..view.slices {
        for y in 0..COLUMNS[1] {
            for x in 0..COLUMNS[0] {
                held.insert([x + FIRST, y, z], [f64::from(x), f64::from(y), f64::from(z), 0.5]);
            }
        }
    }
    let size = [VOLUME[0], VOLUME[1], view.slices];
    let mut row = LightingRow::NONE;
    row.froxels = [view.start as f32, view.scale() as f32, view.end as f32, (FIRST * 256) as f32 + PIXELS as f32];
    row.rect = RECT.map(|v| v as f32);
    let mut surface = Evaluator::new(&lit());
    surface.volume_sizes(move |_, _| size);
    surface.textures(move |read| bits(filtered(&held, size, read_at(read))));
    let mut read = |row: &LightingRow, pixel: [f64; 2], depth: f64| {
        surface.bind("lighting", words(row.bytes()));
        numbers(&surface.call("froxels_before", &floats(&[pixel[0], pixel[1], depth])))
    };
    let corner = [RECT[0] + 0.5, RECT[1] + 0.5];
    near(&read(&row, corner, 40.0), &[0.0, 0.0, 0.0, 1.0], 0.0, 0.0, "no fog");
    row.counts[0] = flag::FROXELS;
    // (across, the fog is a smooth curve through the columns: one that goes up by 1 a column goes on as it is between them, and
    // takes an eighth of the next at the view's edge)
    near(&read(&row, corner, 40.0), &[0.125, 0.125, 23.0, 0.5], 1e-5, 1.0, "the first pixel");
    let last = [RECT[0] + RECT[2] - 0.5, RECT[1] + RECT[3] - 0.5];
    near(&read(&row, last, 40.0), &[6.875, 4.875, 23.0, 0.5], 1e-5, 1.0, "the last pixel");
    let between = [RECT[0] + 2.0 * PIXELS, RECT[1] + 3.25 * PIXELS];
    near(&read(&row, between, view.depth(10.0)), &[1.5, 2.75, 9.0, 0.5], 1e-3, 1.0, "between four columns");
}

// ---------------------------------------------------------------------------------------------------------------------
// What the fog is made of.

/// `mycoVNoise3`, `mycoVFbm3` and the factor of `src/engine/render/fog/froxelMedia.ts`, in this machine's doubles but the
/// hash, whose numbers are a float's.
fn noise_factor(p: V3, amount: f64) -> f64 {
    fn hash(p: V3) -> f64 {
        let fract = |v: f32| v - v.floor();
        let mut q = p.map(|v| fract(v as f32 * 0.1031));
        let d = q[0] * (q[2] + 31.32) + q[1] * (q[1] + 31.32) + q[2] * (q[0] + 31.32);
        q = q.map(|v| v + d);
        f64::from(fract((q[0] + q[1]) * q[2]))
    }
    fn value(p: V3) -> f64 {
        let i = p.map(f64::floor);
        let u = [0, 1, 2].map(|k| {
            let f = p[k] - i[k];
            f * f * (3.0 - 2.0 * f)
        });
        (0..8)
            .map(|corner| {
                let side = [corner & 1, corner >> 1 & 1, corner >> 2 & 1].map(f64::from);
                let weight = |k: usize| if side[k] == 1.0 { u[k] } else { 1.0 - u[k] };
                hash(add(i, side, 1.0)) * weight(0) * weight(1) * weight(2)
            })
            .sum()
    }
    let next = |p: V3| [p[0] * 2.0 + 17.31, p[1] * 2.0 + 5.17, p[2] * 2.0 + 11.73];
    let (second, third) = (next(p), next(next(p)));
    let noise = (value(p) + 0.5 * value(second) + 0.25 * value(third)) / 1.75;
    (1.0 + amount * (2.0 * noise - 1.0)).max(0.0)
}

#[test]
fn the_medium_is_the_height_fogs_the_volumes_and_the_particles_of_the_froxels_tile() {
    let shares = 1;
    let mut media = whole_shares();
    // two volumes: a ball of 2 m about (1, 0, 5), and a box of a ball that thins, in noise
    let mut volume = |rows: [f64; 12], look: [f64; 4], shape: [f64; 2], drift: [f64; 4]| {
        media.extend(floats(&rows));
        media.extend(floats(&look));
        media.extend(floats(&[shape[0], shape[1], 0.0, 0.0]));
        media.extend(floats(&drift));
    };
    volume(
        [0.5, 0.0, 0.0, -0.5, 0.0, 0.5, 0.0, 0.0, 0.0, 0.0, 0.5, -2.5],
        [1.0, 0.5, 0.25, 0.8],
        [0.0, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    );
    volume(
        [1.0, 0.0, 0.0, 0.0, 0.0, 0.25, 0.0, 0.0, 0.0, 0.0, 1.0, -5.0],
        [0.2, 0.4, 0.6, 0.5],
        [0.75, 0.6],
        [3.0, 9999.5, 7.25, 0.5],
    );
    // the grid is one tile: its list names the second particle, then the first; the third is on no list
    let lists = shares + 12;
    let mut list = vec![2, 1, 0, 3];
    list.resize(32, 0);
    media.extend(list);
    let particles = lists + 8;
    let particle = |media: &mut Vec<u32>, at: V3, look: [f64; 4], falloff: f64| {
        media.extend(floats(&[at[0], at[1], at[2], 1.5]));
        media.extend(floats(&look));
        media.extend(floats(&[falloff, 0.0, 0.0, 0.0]));
    };
    particle(&mut media, [0.0, 0.0, 5.0], [0.5, 0.5, 1.0, 0.3], 2.0);
    particle(&mut media, [0.5, 0.0, 5.0], [1.0, 1.0, 1.0, 0.7], 1.0);
    particle(&mut media, [0.0, 0.0, 5.0], [9.0, 9.0, 9.0, 9.0], 1.0);
    let view = View {
        height: [0.2, -1.0, 0.7, 0.5],
        noise: [120.5, 33.0, 4.75, 0.1],
        albedo: [0.9, 0.8, 0.7],
        media: [shares as u32, 2, particles as u32, lists as u32],
        particles: true,
        ..View::new()
    };
    let by_hand = |p: V3, tiles: bool| {
        let mut sum = [0.0; 4];
        let mut put = |colour: V3, density: f64| {
            let [r, g, b] = colour.map(|c| c * density);
            sum = [sum[0] + r, sum[1] + g, sum[2] + b, sum[3] + density];
        };
        let thinned = (-0.7 * (p[1] + 1.0).max(0.0)).exp();
        put(view.albedo, 0.2 * thinned * noise_factor(add([120.5, 33.0, 4.75], p, 0.1), 0.5));
        let ball = add(p, [1.0, 0.0, 5.0], -1.0);
        if dot(ball, ball) < 4.0 {
            put([1.0, 0.5, 0.25], 0.8);
        }
        let place = [p[0], p[1] * 0.25, p[2] - 5.0];
        let squared = dot(place, place);
        if squared < 1.0 {
            let noise = noise_factor(add([3.0, 9999.5, 7.25], p, 0.5), 0.6);
            put([0.2, 0.4, 0.6], 0.5 * (1.0 - 0.75 * squared) * noise);
        }
        if tiles {
            // a particle is of the fog's own colour, and a volume is not
            for (at, colour, density, falloff) in
                [([0.0, 0.0, 5.0], [0.5, 0.5, 1.0], 0.3, 2), ([0.5, 0.0, 5.0], [1.0; 3], 0.7, 1)]
            {
                let offset = add(p, at, -1.0);
                let share = dot(offset, offset) / 2.25;
                if share < 1.0 {
                    let tinted = [0, 1, 2].map(|k| colour[k] * view.albedo[k]);
                    put(tinted, density * (1.0f64 - share).powi(falloff));
                }
            }
        }
        sum
    };
    let mut kernel = scatterer(&view, &LightingRow::NONE, media.clone());
    for p in [
        [0.0, 0.0, 5.0],
        [0.4, -0.3, 5.2],
        [0.7, 2.2, 5.4],
        [2.9, 0.1, 5.1],
        [-0.9, -3.0, 4.9],
        [30.0, -20.0, 80.0],
    ] {
        let mut arguments = floats(&p);
        arguments.extend([3, 2]);
        let got = numbers(&kernel.call("medium_at", &arguments));
        near(&got, &by_hand(p, true), 2e-4, 0.01, &format!("{p:?}"));
    }
    // a frame without particles reads no list
    let mut kernel = scatterer(&View { particles: false, ..view.clone() }, &LightingRow::NONE, media);
    let mut arguments = floats(&[0.4, -0.3, 5.2]);
    arguments.extend([3, 2]);
    near(&numbers(&kernel.call("medium_at", &arguments)), &by_hand([0.4, -0.3, 5.2], false), 2e-4, 0.01, "none");
}

/// A froxel's medium is the mean of its points in the slice, in every way they are taken.
#[test]
fn a_froxels_medium_is_the_mean_of_its_points_through_the_slice() {
    let slices = [0.0, 5.0, 17.0];
    for points in [[4.0, 0.5, 0.0, 0.0], [1.0, 0.25, 0.0, 1.0], [2.0, 0.75, 0.0, 1.0]] {
        // thinning with height: the points of a column that rises have densities of their own
        let view = View { height: [0.5, 0.0, 0.8, 0.0], points, ambient: 1.0, ..View::new() };
        let mut row = LightingRow::NONE;
        row.ambient_radiance = [1.0, 2.0, 4.0, 0.0];
        let mut kernel = scatterer(&view, &row, whole_shares());
        for slice in slices {
            let mean = (0..points[0] as u32)
                .map(|i| {
                    let depth = view.depth(slice + (f64::from(i) + points[1]) / points[0]);
                    0.5 * (-0.8 * view.way([3.0, 0.0])[1] * depth).exp()
                })
                .sum::<f64>()
                / points[0];
            let got = numbers(&kernel.call("scattering", &[3, 0, slice as u32]));
            // ambient light is turned to the camera from everywhere, whatever the phase
            near(&got, &[mean, 2.0 * mean, 4.0 * mean, mean], 1e-4, 0.0, &format!("{points:?}, slice {slice}"));
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The light a froxel meets.

/// The records of the light file's cases, one after another, with a cluster's references in the place of its lists: the
/// last light without end, and the others in the one cluster there is.
fn lamps(row: &mut LightingRow, lamps: &[LightRecord]) -> [Vec<u32>; 2] {
    let within = lamps.len() as u32 - 1;
    row.counts[0] |= flag::CLUSTERED;
    // a cluster of 1 by 1 by 1; its first reference's place, then where the next would begin
    row.clusters = [1, 1, 1, 0];
    row.cluster_refs = [4, 0, 1, 1];
    row.rect = RECT.map(|v| v as f32);
    let mut references: Vec<u32> = vec![within];
    references.extend(0..within);
    references.resize(references.len().next_multiple_of(2), 0);
    let mut clusters = vec![1, 1 + within];
    clusters.extend(references.chunks(2).map(|two| two[0] | two[1] << 16));
    let records = lamps.iter().flat_map(|lamp| *lamp.words()).collect();
    [records, clusters]
}

/// What the shape `shape` of an area light fills of the sky at `place`, steradians: each small piece of what shines there,
/// its size by the cosine of its slant over its distance squared. The light is at the origin, shines along -Z, `size` wide
/// along X and high along Y.
fn sky_filled(shape: u8, size: [f64; 2], place: V3) -> f64 {
    const STEPS: usize = 400;
    let middle = |i: usize| (i as f64 + 0.5) / STEPS as f64;
    let piece = |at: V3, normal: V3, area: f64| {
        let way = add(place, at, -1.0);
        let squared = dot(way, way);
        (dot(way, normal) / squared.sqrt()).max(0.0) * area / squared
    };
    let steps = || (0..STEPS).flat_map(|i| (0..STEPS).map(move |j| (i, j)));
    let pieces = (STEPS * STEPS) as f64;
    let round = |(i, j): (usize, usize)| {
        let (radius, turn) = (middle(i).sqrt(), middle(j) * std::f64::consts::TAU);
        [radius * turn.cos(), radius * turn.sin()]
    };
    match shape {
        0 => {
            let of = |(i, j)| [(middle(i) - 0.5) * size[0], (middle(j) - 0.5) * size[1], 0.0];
            steps().map(|at| piece(of(at), [0.0, 0.0, -1.0], size[0] * size[1] / pieces)).sum()
        }
        1 => {
            let area = std::f64::consts::PI * size[0] * size[1] / 4.0 / pieces;
            steps().map(round).map(|[x, y]| piece([x * size[0] / 2.0, y * size[1] / 2.0, 0.0], [0.0, 0.0, -1.0], area)).sum()
        }
        _ => {
            let (length, radius) = (size[0], size[1] / 2.0);
            let side: f64 = steps()
                .map(|(i, j)| {
                    let turn = middle(j) * std::f64::consts::TAU;
                    let out = [0.0, turn.cos(), turn.sin()];
                    let at = [(middle(i) - 0.5) * length, out[1] * radius, out[2] * radius];
                    piece(at, out, length * std::f64::consts::TAU * radius / pieces)
                })
                .sum();
            let end = |way: f64| -> f64 {
                let area = std::f64::consts::PI * radius * radius / pieces;
                steps().map(round).map(|[y, z]| piece([way * length / 2.0, y * radius, z * radius], [way, 0.0, 0.0], area)).sum()
            };
            side + end(1.0) + end(-1.0)
        }
    }
}

/// The air takes an area light's light from all round: what its shape fills of the sky, a rectangle's exactly and a disc's
/// and a tube's within a few parts in a hundred, near and far.
#[test]
fn an_area_light_gives_the_air_what_its_shape_fills_of_the_sky() {
    let mut kernel = scatterer(&View::new(), &LightingRow::NONE, whole_shares());
    // the shape, its size, where it is seen from and how far off it may be
    for (shape, size, place, off) in [
        (0u8, [2.0, 1.0], [0.3, -0.2, -0.05], 1e-3),
        (0, [2.0, 1.0], [0.3, -0.2, -0.8], 1e-3),
        (0, [2.0, 1.0], [3.0, 1.0, -0.6], 1e-3),
        (0, [0.2, 0.1], [4.0, -3.0, -8.0], 2e-3),
        (1, [1.0, 1.0], [0.1, 0.2, -0.3], 0.03),
        (1, [1.0, 0.4], [0.5, 0.2, -1.5], 0.03),
        (1, [0.2, 0.2], [2.0, -3.0, -6.0], 0.01),
        (2, [2.0, 0.1], [0.3, 0.06, 0.0], 0.05),
        (2, [2.0, 0.1], [0.7, -0.3, 0.4], 0.02),
        (2, [2.0, 0.1], [3.0, 1.0, 2.0], 0.02),
        (2, [2.0, 0.1], [1.6, 0.0, 0.01], 0.05),
        (2, [0.3, 0.2], [0.5, 2.0, 0.7], 0.03),
    ] {
        let record = LightRecord {
            kind: LightRecord::kind(AREA, shape, 0),
            tangent: [1.0, 0.0, 0.0],
            direction: [0.0, 0.0, -1.0],
            size: size.map(|side| side as f32),
            ..LightRecord::default()
        };
        kernel.bind("lights", record.words().to_vec());
        kernel.bind("clusters", vec![0, 0]);
        let light: Vec<u32> = kernel.call("local_light", &[0]).into_iter().map(word).collect();
        let got = numbers(&kernel.call("area_in_air", &[light, floats(&place)].concat()));
        let want = sky_filled(shape, size, place);
        near(&got, &[want; 3], off, 0.0, &format!("{shape} {size:?} from {place:?}"));
    }
}

/// The inverse square of a froxel lit at `p`, whose slice begins and ends and whose half width is `slice`: the mean, in
/// small steps along the slice, of the bounded one (`src/engine/render/fog/froxelFalloff.ts`).
fn falloff(to: V3, ray: V3, slice: V3) -> f64 {
    const STEPS: usize = 4000;
    let width = slice[2] * slice[2];
    let at = |i: usize| -slice[0] + (slice[0] + slice[1]) * (i as f64 + 0.5) / STEPS as f64;
    let of = |along: f64| {
        let way = add(to, ray, -along);
        let squared = dot(way, way);
        (squared + 3.0 * width) / (squared + width).powi(2)
    };
    (0..STEPS).map(|i| of(at(i))).sum::<f64>() / STEPS as f64
}

/// What a froxel lit at a place has of the spot `to` it, which shines `direction` in `cone` (the scale and the bias of its
/// falloff), and the way from the lamp to where it is asked for the rest: by small steps along the slice, whose width is the
/// least the beam is spread to (`src/engine/render/fog/froxelFalloff.ts`). `None` where the slice misses the beam.
fn beam(to: V3, ray: V3, slice: V3, direction: V3, cone: [f64; 2]) -> Option<(f64, V3)> {
    const STEPS: usize = 200_000;
    let [whole, width] = [slice[0] + slice[1], slice[2]];
    let tan2 = (cone[0] / -cone[1]).powi(2) - 1.0;
    let at = |i: usize| -slice[0] + whole * (i as f64 + 0.5) / STEPS as f64;
    // under the lamp, beside its axis, and the beam's radius there squared
    let placed = |along: f64| {
        let from = add(ray.map(|v| v * along), to, -1.0);
        let under = dot(from, direction);
        (under, add(from, direction, -under), under * under * tan2 + width * width)
    };
    let inside = |&along: &f64| {
        let (under, side, radius) = placed(along);
        under > -width && dot(side, side) <= radius
    };
    let first = (0..STEPS).map(at).find(inside)?;
    let last = (0..STEPS).rev().map(at).find(inside)?;
    let light = (0..STEPS).map(at).filter(inside).map(|along| {
        let (under, side, radius) = placed(along);
        // the cone's, at the same share of its radius
        let cosine = (dot(side, side) / radius * tan2).sqrt().atan().cos();
        let falls = (cosine * cone[0] + cone[1]).clamp(0.0, 1.0).powi(2);
        falls * cosine.powi(2) * tan2 / radius * (0.5 + 0.5 * under / width).clamp(0.0, 1.0)
    });
    let light = light.sum::<f64>() / STEPS as f64;
    let (under, side, _) = placed(first + (last - first) * slice[0] / whole);
    let under = under.max(width / 4.0);
    let pull = (0.95 * under * tan2.sqrt() / dot(side, side).sqrt().max(1e-6)).min(1.0);
    Some((light, add(direction.map(|v| v * under), side, pull)))
}

/// A lamp's inverse square is the froxel's mean of it, wherever in the froxel or beside it the lamp stands.
#[test]
fn a_lamps_inverse_square_is_the_mean_of_its_froxels_slice() {
    let mut kernel = scatterer(&View::new(), &LightingRow::NONE, whole_shares());
    let ray = unit([0.3, -0.2, 1.0]);
    for (to, slice) in [
        ([0.0, 0.0, 0.0], [0.2, 0.3, 0.12]),
        ([0.05, 0.02, 0.2], [0.2, 0.3, 0.12]),
        ([0.4, 0.1, -0.3], [0.5, 0.1, 0.2]),
        ([1.0, 2.0, 3.0], [0.0, 1.5, 0.4]),
        ([-3.0, 4.0, -12.0], [0.3, 0.3, 0.1]),
    ] {
        let arguments = floats(&[to, ray, slice].concat());
        let want = falloff(to, ray, slice);
        near(&numbers(&kernel.call("froxel_falloff", &arguments)), &[want], 1e-3, 1e-3, &format!("{to:?} {slice:?}"));
    }
}

#[test]
fn every_lamp_lights_the_fog_by_its_falloff_and_its_share() {
    let view = View { forward: 0.5, height: [1.0, 1e6, 0.0, 0.0], ..View::new() };
    let mut row = LightingRow::NONE;
    let base = LightRecord { layers: 2, radius: Sun::RADIUS, ..LightRecord::default() };
    // (`LightRecord::kind`: the light's row; its share is that row's)
    let point = LightRecord {
        position: [1.0, 2.0, 6.0],
        range: 8.0,
        colour: [40.0, 20.0, 10.0],
        kind: LightRecord::kind(POINT, 0, 1),
        ..base
    };
    let away = LightRecord { position: [40.0, 2.0, 6.0], ..point };
    let silent = LightRecord { kind: LightRecord::kind(POINT, 0, 3), ..point };
    // a cone of 40 degrees, 20 of them whole, straight down
    let edge = 20f64.to_radians().cos();
    let scale = 1.0 / (10f64.to_radians().cos() - edge);
    let spot = LightRecord {
        position: [0.0, 5.0, 6.0],
        range: 0.0,
        colour: [0.0, 0.0, 90.0],
        direction: [0.0, -1.0, 0.0],
        kind: LightRecord::kind(SPOT, 0, 2),
        size: [scale as f32, (-edge * scale) as f32],
        ..base
    };
    let [records, clusters] = lamps(&mut row, &[point, away, silent, spot]);
    let shares = [9.0, 1.0, 2.5, 0.0];
    let mut kernel = scatterer(&view, &row, floats(&shares));
    kernel.bind("lights", records);
    kernel.bind("clusters", clusters);
    let slice = [0.4, 0.3, 0.2];
    let mut met = 0;
    for p in [[0.2, 0.0, 6.0], [1.1, 1.8, 6.1], [-3.0, 1.0, 5.0]] {
        let mut want = [0.0; 3];
        for (lamp, share, cone) in [(&point, 1.0, None), (&spot, 2.5, Some([scale, -edge * scale]))] {
            let (ray, mut to) = (unit(p), add(lamp.position.map(f64::from), p, -1.0));
            let mut light = share;
            if let Some(cone) = cone {
                let Some((inside, asked)) = beam(to, ray, slice, [0.0, -1.0, 0.0], cone) else { continue };
                met += 1;
                to = asked.map(|v| -v);
                light *= inside;
            } else {
                light *= falloff(to, ray, slice);
            }
            if lamp.range > 0.0 {
                let part: f64 = dot(to, to) / f64::from(lamp.range).powi(2);
                light *= (1.0 - part * part).clamp(0.0, 1.0).powi(2);
            }
            light *= phase(0.5, dot(ray, unit(to)));
            want = [0, 1, 2].map(|k| want[k] + f64::from(lamp.colour[k]) * light);
        }
        let mut arguments = floats(&p);
        arguments.extend(floats(&[RECT[0] + 64.0, RECT[1] + 48.0]));
        arguments.extend(floats(&slice));
        near(&numbers(&kernel.call("light_at", &arguments)), &want, 2e-4, 0.01, &format!("{p:?}"));
    }
    assert!((1..3).contains(&met), "a place in the cone and one beside it");
}

/// Light from everywhere is the mean the probes about the froxel hold where there are any (the World's own, in one with
/// global illumination), read at the froxel itself, and the environment's for what they leave: never both.
#[test]
fn the_light_from_everywhere_is_the_probes_where_there_are_any() {
    const SKY: f32 = 3.0;
    // a volume of 2 m round the eye's height, left over its last half metre
    let corner = [-1.0f64, -1.0, 5.0, 0.5];
    let record = [corner, [2.0, 2.0, 2.0, 0.25], [2.0, 2.0, 2.0, 1.0], [0.0, 1.0 / 6.0, 0.5, 0.5]];
    let view = View { height: [1.0, 1e6, 0.0, 0.0], ambient: 1.0, ..View::new() };
    let mut row = LightingRow::NONE;
    row.counts[0] |= flag::ENVIRONMENT | flag::PROBE_VOLUMES;
    row.environment.harmonics[0] = [SKY; 4];
    row.environment.turn[2] = 1.0;
    row.captures[2] = 1;
    for (place, share) in [([0.0f64, 0.0, 6.0], 1.0f64), ([0.75, 0.0, 6.0], 0.5), ([1.5, 0.0, 6.0], 0.0)] {
        let mut kernel = scatterer(&view, &row, whole_shares());
        let mut held = floats(&record.concat());
        held[12] = 0;
        kernel.bind("captures", held);
        kernel.textures(move |read| {
            assert_eq!((read.group, read.binding), (3, bind::IRRADIANCE_VOLUME));
            // (a froxel has no side it faces: no bias moves it)
            let across = (place[0] as f32 + 1.0) / 2.0 + 0.5;
            let at = [0, 1, 2].map(|a| f32::from_bits(read.at[a]));
            let channel = (at[0] * 3.0).floor();
            assert!((at[0] * 6.0 - 2.0 * channel - across).abs() < 1e-5 && (at[1] - 0.5).abs() < 1e-6, "{at:?}");
            // the mean, and what of it comes from a side, which the fog does not ask
            [5.0 + channel, 100.0, 100.0, 100.0].map(f32::to_bits)
        });
        let mut arguments = floats(&place);
        arguments.extend(floats(&[RECT[0] + 64.0, RECT[1] + 48.0, 0.1, 0.1, 0.1]));
        let got = numbers(&kernel.call("light_at", &arguments));
        let want: Vec<f64> = (0..3).map(|channel| f64::from(5 + channel) * share + f64::from(SKY) * (1.0 - share)).collect();
        near(&got, &want, 1e-5, 1.0, &format!("{place:?}"));
    }
}

/// Where the many lights' pass made a volume of the air, the lamps of its table are left to it, and what the volume holds
/// at a froxel is added: read at the froxel's place in slices of its grid, or of half of it, that stand side by side.
#[test]
fn the_lamps_of_the_many_lights_table_reach_the_fog_through_their_volume_alone() {
    const ACROSS: usize = 4;
    const P: V3 = [0.2, 0.3, 6.0];
    let lamp = |kind, marks| LightRecord {
        position: [1.0, 2.0, 6.0],
        range: 8.0,
        colour: [40.0, 20.0, 10.0],
        layers: 1,
        direction: [0.0, -1.0, 0.0],
        tangent: [1.0, 0.0, 0.0],
        size: [1.0, 1.0],
        kind: LightRecord::kind(kind, 0, 0) | marks,
        radius: Sun::RADIUS,
        ..LightRecord::default()
    };
    let view = View { height: [1.0, 1e6, 0.0, 0.0], ..View::new() };
    let across_word = VIEW_BYTES / 4 - 16 - 1;
    let scatterer = |across: f32| {
        let mut row = LightingRow::NONE;
        row.counts[0] |= flag::AREA;
        let mut kernel = scatterer(&view, &row, whole_shares());
        let mut block = view.block();
        block[across_word] = across.to_bits();
        kernel.bind("view", block);
        (kernel, row)
    };
    for (kind, marks, by_the_loop) in
        [(POINT, 0, true), (POINT, LightRecord::SAMPLED, false), (SPOT, LightRecord::SAMPLED | LightRecord::UNMAPPED, false), (AREA, LightRecord::SAMPLED, true)]
    {
        for across in [0.0, ACROSS as f32, -(ACROSS as f32)] {
            let (mut kernel, mut row) = scatterer(across);
            let [records, clusters] = lamps(&mut row, &[lamp(kind, marks), LightRecord { layers: 0, ..lamp(kind, 0) }]);
            kernel.bind("lighting", words(row.bytes()));
            kernel.bind("lights", records);
            kernel.bind("clusters", clusters);
            kernel.bind("area_lobe_held", floats(&[-1.0; 12]));
            kernel.textures(|_| [0.5f32.to_bits(); 4]);
            let mut arguments = floats(&P);
            arguments.extend(floats(&[RECT[0] + 64.0, RECT[1] + 48.0, 0.1, 0.1, 0.1]));
            let lit = numbers(&kernel.call("light_at", &arguments))[0] > 0.0;
            assert_eq!(lit, by_the_loop || across == 0.0, "{kind} {marks} {across}");
        }
    }

    // the volume: as wide as the fog's grid or half of it, and half as deep, each texel its own place in it
    for covers in [1, 2] {
        let wide = f64::from(covers);
        let across = ACROSS as f32 * if covers == 1 { 1.0 } else { -1.0 };
        let [x, y, z] = [COLUMNS[0] / covers, COLUMNS[1] / covers, view.slices / 2].map(|side| side as usize);
        let size = [x * ACROSS, y * z.div_ceil(ACROSS)];
        let (mut kernel, _) = scatterer(across);
        kernel.texture_sizes(move |group, binding| {
            assert_eq!((group, binding), (1, 4));
            size.map(|side| side as u32)
        });
        kernel.textures(move |read| {
            assert_eq!((read.group, read.binding), (1, 4));
            let at: [f64; 2] = core::array::from_fn(|a| f64::from(f32::from_bits(read.at[a])) * size[a] as f64);
            let square = [at[0] / x as f64, at[1] / y as f64].map(f64::floor);
            // (as a sampler answers a picture whose texels hold their own middles)
            let place = [at[0] - square[0] * x as f64, at[1] - square[1] * y as f64];
            [place[0], place[1], square[1] * ACROSS as f64 + square[0], 0.0].map(|v| (v as f32).to_bits())
        });
        for froxel in [[3.0, 2.0, 7.0], [0.2, 0.1, 0.3], [7.9, 5.9, 23.9], [4.5, 1.0, 12.0]] {
            let got = numbers(&kernel.call("many_light", &floats(&froxel)));
            // the middle of its froxels to the middle of the last, a slice between its two
            // (one as wide as the fog's is read at its middle)
            let place = [0, 1].map(|a| if covers == 1 { f64::floor(froxel[a]) + 0.5 } else { froxel[a] / wide });
            let want = [place[0].clamp(0.5, x as f64 - 0.5), place[1].clamp(0.5, y as f64 - 0.5), (froxel[2] / 2.0 - 0.5).clamp(0.0, z as f64 - 1.0)];
            near(&got, &want, 1e-4, 1.0, &format!("{froxel:?}, {covers} wide"));
        }
        // and with no lamp of the loop's, that is the light in the froxel
        let mut arguments = vec![3, 2, 7];
        arguments.extend(floats(&[0.0; 3]));
        near(&numbers(&kernel.call("light_in", &arguments)), &[if covers == 1 { 3.5 } else { 1.5 }, if covers == 1 { 2.5 } else { 1.0 }, 3.0], 1e-4, 1.0, "the froxel's light");
    }
    let (mut kernel, _) = scatterer(0.0);
    assert_eq!(numbers(&kernel.call("many_light", &floats(&[3.0, 2.0, 7.0]))), [0.0; 3], "no volume is read where there is none");
}

/// A grid of the many lights' volume, the coarser of its two: half the fog's.
fn half_grid(view: &View) -> [u32; 3] {
    [COLUMNS[0] / 2, COLUMNS[1] / 2, view.slices / 2]
}

/// The view's row of the volume's kernel, whose depth chain is `tiles` tiles a side and is walked in `steps` steps.
fn volume_params(tiles: u32, steps: u32) -> Vec<u32> {
    let mut params: Vec<f64> = [IDENTITY; 3].concat();
    params.extend([RECT[2], RECT[3], 1.0 / RECT[2], 1.0 / RECT[3], 0.1, 100.0, 0.5, -0.5, 0.0, 0.0, 1.0, 0.001]);
    let mut params = floats(&params);
    params.extend([tiles, tiles]);
    params.resize(72, 0);
    params.extend([steps, 1]);
    params.resize(84, 0);
    params
}

/// The volume's block in frame `frame`: where it lights its froxels then, and the frame.
fn volume_in(block: &[f64], frame: u32) -> Vec<u32> {
    let halton = |base: u32| {
        let (mut index, mut part, mut value) = (frame % 8 + 1, 1.0, 0.0);
        while index > 0 {
            part /= f64::from(base);
            value += f64::from(index % base) * part;
            index /= base;
        }
        value
    };
    floats(&[&block[..12], &[halton(2), halton(3), halton(5), f64::from(frame)]].concat())
}

/// The kernel of the many lights' volume in `view`, where each of `lamps`, `share` of whose light (a half float's bits) is
/// the fog's and which casts a shadow where the second says so, is on every list; and its block, whose last four
/// `volume_in` puts a frame's in.
fn volume_of(view: &View, lamps: &[(LightRecord, bool)], share: u32) -> (Evaluator, Vec<f64>) {
    const KERNELS: [&str; 2] = [include_str!("../../render-core/src/kernels/lights.rs"), include_str!("../../render-core/src/kernels/lights.wgsl")];
    let mut kernel = Evaluator::new(&kernel_text(KERNELS[0], KERNELS[1], "VOLUME"));
    let half = half_grid(view);
    kernel.bind("params", volume_params(0, 0));
    let mut block = vec![f64::from(COLUMNS[0]), f64::from(COLUMNS[1]), f64::from(view.slices), view.start, view.end, view.forward, 1.0, 64.0];
    block.extend(half.map(f64::from));
    block.extend([4.0, 0.25, 0.5, 0.75, 0.0]);
    let mut table = Vec::new();
    for (lamp, casts) in lamps {
        let cone = if lamp.kind & 7 == u32::from(SPOT) { lamp.size.map(f64::from) } else { [0.0, 1.0] };
        table.extend(lamp.position.map(f32::to_bits));
        table.push(lamp.range.to_bits());
        table.extend(lamp.colour.map(f32::to_bits));
        table.push(u32::from(lamp.kind & 7) - 1);
        table.extend(floats(&[0.0, -1.0, 0.0, 0.0, 0.0, 0.0, 0.0, cone[0], 0.0, 0.0, 0.0, cone[1]]));
        // no profile, no cookie; its share of the fog, a half float, above its flags
        table.extend([u32::MAX, u32::MAX, share << 16 | u32::from(*casts), u32::MAX]);
    }
    kernel.bind("lights", table);
    kernel.bind("froxelStep", vec![0; 8]);
    kernel.bind("froxelSlice", vec![0; 3]);
    kernel.bind("froxelAsked", vec![0; 3]);
    // every cell of the volume's own grid names them
    let list = (0..65).map(|at| if at == 0 { lamps.len() as u32 } else { at - 1 });
    kernel.bind("volumeCells", list.cycle().take(65 * 4).collect());
    (kernel, block)
}

/// A froxel of the volume that holds a lamp is about as bright in each frame, wherever in it the frame lights it (K130),
/// and has the light of the lamp that it should.
#[test]
fn a_froxel_that_holds_a_lamp_is_as_bright_in_every_frame() {
    const FRAMES: u32 = 8;
    let view = View { height: [1.0, 1e6, 0.0, 0.0], ..View::new() };
    let half = half_grid(&view);
    let froxel = [2u32, 1, 3];
    let depths = [0.0, 1.0].map(|end| view.depth((f64::from(froxel[2]) + end) * 2.0));
    let place = |[u, v, w]: V3| {
        let depth = depths[0] + (depths[1] - depths[0]) * w;
        [((f64::from(froxel[0]) + u) / f64::from(half[0]) - 0.5) * depth, (0.5 - (f64::from(froxel[1]) + v) / f64::from(half[1])) * depth, depth]
    };
    for lamp_at in [[0.5, 0.5, 0.5], [0.3, 0.6, 0.2]] {
        let position = place(lamp_at);
        let lamp = LightRecord {
            position: position.map(|v| v as f32),
            range: 90.0,
            colour: [1.0; 3],
            layers: 1,
            direction: [0.0, -1.0, 0.0],
            radius: Sun::RADIUS,
            kind: LightRecord::kind(POINT, 0, 0),
            ..LightRecord::default()
        };
        // (1, a half float)
        let (mut kernel, block) = volume_of(&view, &[(lamp, false)], 0x3c00);
        let i = froxel[0] + half[0] * (froxel[1] + half[1] * froxel[2]);
        let frames = (0..FRAMES).map(|frame| {
            kernel.bind("vparams", volume_in(&block, frame));
            kernel.call("main", &[i, 0, 0, 2, 1, 1]);
            f64::from(f32::from_bits(kernel.stored()[0].1[0]))
        });
        let frames: Vec<f64> = frames.collect();
        let mean = frames.iter().sum::<f64>() / f64::from(FRAMES);
        let most = frames.iter().copied().fold(0.0, f64::max);
        assert!(most < 2.5 * mean, "a frame of {most}, the mean {mean}: {frames:?}");

        // the mean of the inverse square over the froxel, at the middles of many small ones
        const N: usize = 48;
        let middle = |k: usize| (k as f64 + 0.5) / N as f64;
        let all = (0..N * N * N).map(|k| {
            let to = add(place([middle(k % N), middle(k / N % N), middle(k / N / N)]), position, -1.0);
            1.0 / dot(to, to).max(1e-9)
        });
        let should = all.sum::<f64>() / (N * N * N) as f64 / (4.0 * PI);
        // (the rest of it is in the froxels beside it: the light is spread over one and a half froxels)
        assert!((0.4..1.05).contains(&(mean / should)), "{mean} of {should}");
    }
}

/// The froxels under a spot, where its cone is thinner than they are, have the light in them that they should, and about as
/// much in each frame (K134): a place anywhere in them would meet the cone in few.
#[test]
fn the_froxels_under_a_spot_keep_its_narrow_beam_in_every_frame() {
    const FRAMES: u32 = 8;
    let view = View { height: [1.0, 1e6, 0.0, 0.0], ..View::new() };
    let half = half_grid(&view);
    let [column, row, slice] = [2u32, 1, 3];
    let depths = [0.0, 1.0].map(|end| view.depth((f64::from(slice) + end) * 2.0));
    let middle = (depths[0] + depths[1]) / 2.0;
    let width = middle / f64::from(half[0]);
    // the lamp: over the column's middle, a froxel's height above the rows, and a cone of 12 degrees to each side
    let position = [((f64::from(column) + 0.5) / f64::from(half[0]) - 0.5) * middle, (0.5 - (f64::from(row) - 0.5) / f64::from(half[1])) * middle, middle];
    let edge = 12f64.to_radians().cos();
    let scale = 1.0 / (6f64.to_radians().cos() - edge);
    let lamp = LightRecord {
        position: position.map(|v| v as f32),
        range: 90.0,
        colour: [1.0; 3],
        layers: 1,
        direction: [0.0, -1.0, 0.0],
        size: [scale as f32, (-edge * scale) as f32],
        radius: Sun::RADIUS,
        kind: LightRecord::kind(SPOT, 0, 0),
        ..LightRecord::default()
    };
    let (mut kernel, block) = volume_of(&view, &[(lamp, false)], 0x3c00);
    let i = column + half[0] * (row + half[1] * slice);
    let frames = (0..FRAMES).map(|frame| {
        kernel.bind("vparams", volume_in(&block, frame));
        kernel.call("main", &[i, 0, 0, 2, 1, 1]);
        f64::from(f32::from_bits(kernel.stored()[0].1[0]))
    });
    let frames: Vec<f64> = frames.collect();
    let mean = frames.iter().sum::<f64>() / f64::from(FRAMES);
    let lit = frames.iter().filter(|&&light| light > 0.1 * mean).count();

    // the mean over the froxel at the middles of many small ones
    const N: usize = 96;
    let share = |k: usize| (k as f64 + 0.5) / N as f64;
    let all = (0..N * N * N).map(|k| {
        let depth = depths[0] + (depths[1] - depths[0]) * share(k / N / N);
        let p = [
            ((f64::from(column) + share(k % N)) / f64::from(half[0]) - 0.5) * depth,
            (0.5 - (f64::from(row) + share(k / N % N)) / f64::from(half[1])) * depth,
            depth,
        ];
        let to = add(position, p, -1.0);
        (unit(to)[1] * scale - edge * scale).clamp(0.0, 1.0).powi(2) / dot(to, to)
    });
    let should = all.sum::<f64>() / (N * N * N) as f64 / (4.0 * PI);
    assert!((0.7..1.2).contains(&(mean / should)), "{mean} of {should}; a froxel is {width} wide, {depths:?} deep");
    assert_eq!(lit, frames.len(), "the frames that met the beam: {frames:?}");
    let most = frames.iter().copied().fold(0.0, f64::max);
    assert!(most < 2.0 * mean, "a frame of {most}, the mean {mean}: {frames:?}");
}

/// What is in a lamp's way takes its light from the volume and no other lamp's, and a froxel where nothing is in the way has
/// the same light whatever the picks: with no noise from them at all (K134).
#[test]
fn only_what_is_in_a_lamps_way_is_taken_from_the_volume() {
    let view = View { height: [1.0, 1e6, 0.0, 0.0], ..View::new() };
    let half = half_grid(&view);
    let froxel = [2u32, 1, 3];
    let i = froxel[0] + half[0] * (froxel[1] + half[1] * froxel[2]);
    let depth = view.depth((f64::from(froxel[2]) + 0.5) * 2.0);
    let lamp = |across: f64, colour| LightRecord {
        position: [across, 0.3, depth].map(|v| v as f32),
        range: 90.0,
        colour,
        layers: 1,
        direction: [0.0, -1.0, 0.0],
        radius: Sun::RADIUS,
        kind: LightRecord::kind(POINT, 0, 0),
        ..LightRecord::default()
    };
    let [plain, casting] = [lamp(depth * 0.4, [3.0, 2.0, 1.0]), lamp(-depth * 0.4, [1.0, 4.0, 2.0])];
    // the texel in frame `frame`, where the picture's surfaces are `surfaces` metres away
    let lit = |lamps: &[(LightRecord, bool)], surfaces: f64, frame: u32| {
        let (mut kernel, block) = volume_of(&view, lamps, 0x3c00);
        kernel.bind("params", volume_params(4, 64));
        kernel.bind("screenChain", [(surfaces as f32).to_bits(); 2].repeat(1 << 15));
        kernel.bind("vparams", volume_in(&block, frame));
        kernel.call("main", &[i, 0, 0, 2, 1, 1]);
        kernel.stored()[0].1.map(|v| f64::from(f32::from_bits(v)))
    };
    for frame in [0, 3] {
        let [first, second] = [plain, casting].map(|lamp| lit(&[(lamp, false)], 90.0, frame));
        let both: V3 = core::array::from_fn(|c| first[c] + second[c]);
        let clear = lit(&[(plain, false), (casting, true)], 90.0, frame);
        near(&clear[..3], &both, 1e-5, 0.0, "nothing in the way");
        assert_eq!(clear[3], 1.0);
        // (a wall just before the lamps, which every way to them ends behind)
        let dark = lit(&[(plain, false), (casting, true)], depth - 0.05, frame);
        near(&dark[..3], &first[..3], 1e-4, 0.0, "the one that casts is blocked");
        let weight = |light: [f64; 4]| dot([light[0], light[1], light[2]], [0.2126, 0.7152, 0.0722]);
        near(&dark[3..], &[weight(first) / (weight(first) + weight(second))], 1e-3, 0.0, "the share nothing blocks");
    }
}

/// One lamp is as bright in the pass's volume as in the fog's own loop, in number: by its falloff, its cone, its share of
/// the fog, and the phase toward the eye.
#[test]
fn one_lamp_is_as_bright_in_the_volume_as_in_the_fogs_loop() {
    let view = View { forward: 0.4, height: [1.0, 1e6, 0.0, 0.0], ..View::new() };
    let share = 0.5;
    let edge = 70f64.to_radians().cos();
    let scale = 1.0 / (15f64.to_radians().cos() - edge);
    let base = LightRecord {
        position: [0.3, 1.2, 6.0],
        range: 9.0,
        colour: [40.0, 20.0, 10.0],
        layers: 1,
        direction: [0.0, -1.0, 0.0],
        radius: Sun::RADIUS,
        ..LightRecord::default()
    };
    let point = LightRecord { kind: LightRecord::kind(POINT, 0, 0), ..base };
    let spot = LightRecord { kind: LightRecord::kind(SPOT, 0, 0), size: [scale as f32, (-edge * scale) as f32], ..base };
    let mut lit = 0;
    for lamp in [point, spot] {
        let mut row = LightingRow::NONE;
        let [records, clusters] = lamps(&mut row, &[lamp, LightRecord { layers: 0, ..lamp }]);
        let mut fog = scatterer(&view, &row, floats(&[share; 4]));
        fog.bind("lights", records);
        fog.bind("clusters", clusters);

        let (mut kernel, block) = volume_of(&view, &[(lamp, false)], 0x3800);
        kernel.bind("vparams", volume_in(&block, 6));
        let half = half_grid(&view);
        for froxel in [[1u32, 1, 2], [2, 1, 2], [2, 2, 2]] {
            let i = froxel[0] + half[0] * (froxel[1] + half[1] * froxel[2]);
            kernel.call("main", &[i, 0, 0, 2, 1, 1]);
            let stored = kernel.stored();
            let [(at, texel)] = stored[..] else { panic!("{stored:?}") };
            assert_eq!(at[..2], [froxel[2] % 4 * half[0] + froxel[0], froxel[2] / 4 * half[1] + froxel[1]]);
            let texel = texel.map(|v| f64::from(f32::from_bits(v)));
            assert_eq!(texel[3], 1.0, "nothing is in its way");

            // where in the froxel it was lit, the same in all of them: the seventh of Halton's points
            let dice: V3 = [7.0 / 8.0, 5.0 / 9.0, 11.0 / 25.0];
            let [u, v] = [0, 1].map(|k| (f64::from(froxel[k]) + dice[k]) / f64::from(half[k]));
            let depth = view.depth((f64::from(froxel[2]) + dice[2]) * 2.0);
            let p = [(u - 0.5) * depth, (0.5 - v) * depth, depth];
            // the same froxel, twice as wide and deep as the fog's own
            let steep = dot(p, p).sqrt() / depth;
            let [begins, ends] = [0.0, 1.0].map(|end| (view.depth((f64::from(froxel[2]) + end) * 2.0) - depth).abs() * steep);
            let mut arguments = floats(&p);
            arguments.extend(floats(&[RECT[0] + 64.0, RECT[1] + 48.0, begins, ends, depth / f64::from(half[0]) * 0.75]));
            let by_loop = numbers(&fog.call("light_at", &arguments));
            lit += usize::from(by_loop[0] > 0.0);
            near(&texel[..3], &by_loop, 2e-3, 1e-3, &format!("{froxel:?}"));
        }
    }
    assert!(lit >= 5, "{lit}");
}

/// A spot's cookie falls on the fog: read where the froxel is in the cone, at the level whose texel is as wide as the
/// froxel on the picture, so a picture finer than the grid is its mean there and does not flicker as the grid moves.
#[test]
fn a_spots_cookie_falls_on_the_fog_at_the_froxels_own_size() {
    // the cookie's square of the atlas, its last level (four texels a side), and the atlas's side
    let (corner, side, last, atlas) = (8.0, 128.0, 5.0, 256.0);
    let half = 20f64.to_radians();
    let lens = 0.5 / half.tan();
    let view = View { height: [1.0, 1e6, 0.0, 0.0], ..View::new() };
    let mut row = LightingRow::NONE;
    row.counts[0] |= flag::COOKIES;
    // one record, after two of another kind
    row.captures = [0, 0, 0, 1];
    row.capture_first = [0, 0, 0, 2];
    let mut record = vec![0; 8];
    record.extend(floats(&[corner, corner, side, side, 1.0, 0.0, 0.0, last, 0.0, 0.0, 1.0, 0.0, lens, 0.0, 0.0, 0.0]));
    let spot = |cookie| LightRecord {
        position: [0.0, 5.0, 6.0],
        colour: [50.0; 3],
        direction: [0.0, -1.0, 0.0],
        kind: LightRecord::kind(SPOT, 0, 0),
        // (whole all over its cone: the cookie's edge is the cone's)
        size: [0.0, 1.0],
        layers: 1,
        radius: Sun::RADIUS,
        cookie_profile: LightRecord::pair(cookie, 0),
        ..LightRecord::default()
    };
    let mut lit = |p: V3, cookie: u32| {
        let [records, clusters] = lamps(&mut row, &[spot(cookie)]);
        let mut kernel = scatterer(&view, &row, whole_shares());
        kernel.bind("lights", records);
        kernel.bind("clusters", clusters);
        kernel.bind("captures", record.clone());
        kernel.texture_sizes(move |group, binding| {
            assert_eq!((group, binding), (3, bind::LIGHT_ATLAS));
            [atlas as u32; 2]
        });
        kernel.textures(|read| {
            assert_eq!((read.group, read.binding, read.layer), (3, bind::LIGHT_ATLAS, Some(0)));
            let [x, y] = [0, 1].map(|c| f32::from_bits(read.at[c]));
            [x, y, f32::from_bits(read.level.expect("a level")) / 8.0, 0.0].map(f32::to_bits)
        });
        let mut arguments = floats(&p);
        arguments.extend(floats(&[RECT[0] + 64.0, RECT[1] + 48.0, 0.1, 0.1, 0.1]));
        numbers(&kernel.call("light_at", &arguments))
    };
    let mut levels = Vec::new();
    for p in [[0.3, 1.0, 5.5], [-0.4, -2.0, 5.0], [0.02, 4.0, 6.1]] {
        let plain = lit(p, 0);
        let through = lit(p, 1);
        assert!(plain[0] > 0.0);
        let ahead = 5.0 - p[1];
        // to the next froxel at its depth: across the cone, and up along it, which moves it by perspective
        let across = [p[0] / ahead, (p[2] - 6.0) / ahead];
        let wide = PIXELS / RECT[2] * p[2];
        let high = PIXELS / RECT[3] * p[2] * dot([across[0], across[1], 0.0], [across[0], across[1], 0.0]).sqrt();
        let level = (wide.max(high) * lens / ahead * side).log2().clamp(0.0, last);
        let texel = level.ceil().exp2();
        let kept = across.map(|v| {
            let [first, end] = [((corner - 4.0) / texel).ceil(), ((corner + side + 4.0) / texel).floor()];
            (corner + (0.5 + v * lens) * side).clamp((first + 0.5) * texel, (end - 0.5) * texel) / atlas
        });
        let got: Vec<f64> = (0..3).map(|c| through[c] / plain[c]).collect();
        near(&got, &[kept[0], kept[1], level / 8.0], 1e-3, 0.1, &format!("{p:?}"));
        levels.push(level);
    }
    assert!(levels.iter().all(|&level| level > 3.0) && levels[1] < levels[0] && levels[0] < last, "{levels:?}");
    assert_eq!(lit([2.5, 2.0, 6.0], 1), [0.0; 3], "outside the cone");
}

/// A lamp's shadow falls on the fog (Babylon's volumetric fog has none of a lamp's): the map is asked, the lamp's own,
/// and what it lets through lights the fog.
#[test]
fn a_lamps_shadow_falls_on_the_fog() {
    let maps = include_str!("../../render-core/tests/kernel_cases/local_shadows.txt");
    let (mut spots, mut points) = (0, 0);
    for case in cases(maps) {
        let of = |name: &str| case.bound.iter().find(|(n, _)| n == name).expect("bound").1.clone();
        let spot = of("matrices").len() == 16;
        *(if spot { &mut spots } else { &mut points }) += 1;
        // the lights of `render-shader/tests/local_shadows.rs`, and a place in the first map of each: three metres along
        // its axis, which is the matrix's last row
        let (at, binding) = if spot {
            ([3.1f32, 3.8, 0.6], bind::SPOT_SHADOWS)
        } else {
            ([-1.0f32, 1.6, 2.0], bind::POINT_SHADOWS)
        };
        let matrix = of("matrices");
        let axis = [3, 7, 11].map(|word: usize| f64::from(f32::from_bits(matrix[word])));
        let p = add(at.map(f64::from), unit(axis), 3.0);
        let view = View { height: [1.0, 1e6, 0.0, 0.0], ..View::new() };
        let mut row = LightingRow::NONE;
        row.counts[0] |= flag::LOCAL_SHADOWS;
        let lamp = |shadow| LightRecord {
            position: at,
            range: 6.0,
            colour: [10.0; 3],
            layers: 1,
            radius: Sun::RADIUS,
            kind: LightRecord::kind(POINT, 0, 1),
            shadow_contact: LightRecord::pair(shadow, 0),
            ..LightRecord::default()
        };
        let mut lit = |shadow: u32, through: f32| {
            let [records, clusters] = lamps(&mut row, &[lamp(shadow)]);
            let asked = Rc::new(Cell::new(0));
            let mut kernel = scatterer(&view, &row, whole_shares());
            kernel.bind("lights", records);
            kernel.bind("clusters", clusters);
            kernel.bind("light_shadows", of("light_shadows"));
            let count = Rc::clone(&asked);
            kernel.textures(move |read| {
                assert_eq!((read.group, read.binding, read.layer), (3, binding, Some(1)), "the light's own map");
                count.set(count.get() + 1);
                // a comparison answers what it lets through; a depth is nearer than anything
                [read.compared.map_or(0.0, |_| through).to_bits(), 0, 0, 0]
            });
            let mut arguments = floats(&p);
            arguments.extend(floats(&[RECT[0] + 64.0, RECT[1] + 48.0, 0.1, 0.1, 0.1]));
            let light = numbers(&kernel.call("light_at", &arguments));
            (light[0], asked.get())
        };
        let (open, none) = lit(0, 0.0);
        assert!(open > 0.0 && none == 0, "{}: a lamp without a map", case.name);
        let (dark, asked) = lit(2, 0.0);
        assert!(asked > 0, "{}", case.name);
        assert_eq!(dark, 0.0, "{}: all of it is kept from the fog", case.name);
        let (whole, _) = lit(2, 1.0);
        near(&[whole], &[open], 1e-5, 0.0, &format!("{}: and nothing", case.name));
    }
    assert!(spots > 0 && points > 0);
}

// ---------------------------------------------------------------------------------------------------------------------
// What a froxel keeps of the frame before.

/// The module that remembers, over `now` (by froxel of the view) and `before` (one value everywhere, and where it was
/// read).
fn remembering(view: &View, now: impl Fn([u32; 3]) -> [f64; 4] + 'static, before: [f64; 4]) -> (Evaluator, Rc<Cell<[f64; 3]>>) {
    let mut kernel = Evaluator::new(&text(Module::Walk));
    kernel.bind("view", view.block());
    let size = [VOLUME[0], VOLUME[1], view.slices];
    kernel.volume_sizes(move |_, _| size);
    let place = Rc::new(Cell::new([-1.0; 3]));
    let read_from = Rc::clone(&place);
    kernel.textures(move |read| {
        if read.binding == 0 {
            let [x, y, z] = [read.at[0], read.at[1], read.at[2]];
            assert!((FIRST..FIRST + COLUMNS[0]).contains(&x), "another view's froxel");
            return bits(now([x - FIRST, y, z]));
        }
        let at = read_at(read);
        read_from.set([0, 1, 2].map(|k| at[k] * f64::from(size[k])));
        bits(before)
    });
    (kernel, place)
}

#[test]
fn a_froxel_keeps_nine_tenths_of_what_it_was_within_four_times_what_it_and_its_neighbours_are() {
    let view = View { remembers: true, ..View::new() };
    // its own, and one brighter to the right and one darker above
    let now = |at: [u32; 3]| match at {
        [4, 2, 9] => [2.0; 4],
        [3, 1, 9] => [0.5; 4],
        [2, 2, 9] | [4, 3, 9] => [100.0; 4], // (a corner away is no neighbour)
        _ => [1.0; 4],
    };
    let own = [3, 2, 9];
    let keep = |was: f64| {
        let (mut kernel, place) = remembering(&view, now, [was; 4]);
        kernel.call("remember", &own);
        let stored = kernel.stored();
        assert_eq!((stored.len(), stored[0].0), (1, [own[0] + FIRST, own[1], own[2]]));
        near(&place.get(), &[5.5, 2.5, 9.5], 1e-4, 1.0, "a camera that stands still reads the froxel it was");
        f64::from(f32::from_bits(stored[0].1[0]))
    };
    // (the neighbour at [2, 2, 9] is 100: the most is that)
    near(&[keep(1.4)], &[0.1 + 0.9 * 1.4], 1e-5, 0.0, "within");
    near(&[keep(350.0)], &[0.1 + 0.9 * 350.0], 1e-5, 0.0, "a beam that this frame's places missed is not lost");
    near(&[keep(1e4)], &[0.1 + 0.9 * 400.0], 1e-5, 0.0, "a light that is out leaves little of a trail");
    near(&[keep(0.0)], &[0.1 + 0.9 * 0.125], 1e-5, 0.0, "nor does a shadow");
}

#[test]
fn a_froxel_that_is_new_is_its_own_alone() {
    let own = [3, 2, 9];
    let value = |view: &View| {
        let (mut kernel, place) = remembering(view, |at| [f64::from(at[0]); 4], [3.4; 4]);
        kernel.call("remember", &own);
        (f64::from(f32::from_bits(kernel.stored()[0].1[0])), place.get())
    };
    // a cut, or the first frame: nothing of the frame before is read
    assert_eq!(value(&View::new()), (3.0, [-1.0; 3]));
    // the camera moved: half a metre to the right at the froxel's depth is a place to the left
    let view = View { remembers: true, ..View::new() };
    let depth = view.depth(9.5);
    let mut moved = projection();
    moved[12] = 2.0 * 0.25 * depth; // the view's x, 0.25 of a metre for each metre of depth, before the camera moved
    let (got, place) = value(&View { to_previous: moved, ..view.clone() });
    // a quarter of the depth is a quarter of the view's width, which is two froxels
    near(&place, &[7.5, 2.5, 9.5], 1e-4, 1.0, "two froxels to the side");
    near(&[got], &[0.3 + 0.9 * 3.4], 1e-5, 0.0, "it goes on from there");
    moved[12] = 2.0 * depth;
    let (got, place) = value(&View { to_previous: moved, ..view.clone() });
    assert_eq!((got, place), (3.0, [-1.0; 3]), "that was out of sight");
    // the camera went back so far that this was behind it
    let mut behind = projection();
    (behind[14], behind[15]) = (0.0, -2.0 * depth);
    let (got, place) = value(&View { to_previous: behind, ..view });
    assert_eq!((got, place), (3.0, [-1.0; 3]), "that was behind it");
}

/// K95: such a froxel is lit at several places, whose mean it takes; one that goes on from the frame before, at one.
#[test]
fn a_froxel_that_is_new_is_lit_at_several_places_and_one_that_goes_on_at_one() {
    // a lamp half a metre or so from the froxel it lights, and another there
    let lamp = LightRecord {
        position: add(View::new().way([6.0, 1.0]).map(|v| v * View::new().depth(12.5)), [0.6, 0.4, -0.3], 1.0)
            .map(|v| v as f32),
        range: 8.0,
        colour: [40.0, 20.0, 10.0],
        layers: 1,
        radius: Sun::RADIUS,
        kind: LightRecord::kind(POINT, 0, 1),
        ..LightRecord::default()
    };
    let mut row = LightingRow::NONE;
    let [records, clusters] = lamps(&mut row, &[lamp, lamp]);
    let own = [6, 1, 12];
    let misses = vec![[0.1, 0.9, 0.125], [0.6, 0.2, 0.375], [0.85, 0.45, 0.625], [0.35, 0.7, 0.875]];
    let light = |view: &View| {
        let mut kernel = scatterer(view, &row, whole_shares());
        kernel.bind("lights", records.clone());
        kernel.bind("clusters", clusters.clone());
        numbers(&kernel.call("scattering", &own))[0]
    };
    let steady = View { height: [1.0, 1e6, 0.0, 0.0], remembers: true, misses, ..View::new() };
    // the one place a froxel is usually lit at, and the mean of the four: each by a lamp close by, whose light is another
    // at each of them
    let at = |inside: V3| {
        let reach = |z: f64| {
            let depth = steady.depth(12.0 + z);
            steady.way([6.0 + inside[0] - 0.5, 1.0 + inside[1] - 0.5]).map(|v| v * depth)
        };
        let place = reach(inside[2]);
        let to = add(lamp.position.map(f64::from), place, -1.0);
        let [begins, ends] = [0.0, 1.0].map(|end| add(reach(end), place, -1.0)).map(|way| dot(way, way).sqrt());
        let slice = [begins, ends, place[2] * PIXELS / RECT[2] * 0.75];
        let squared = dot(to, to);
        let window: f64 = 1.0 - (squared / f64::from(lamp.range).powi(2)).powi(2);
        // (two lamps, the same)
        2.0 * f64::from(lamp.colour[0]) * window.max(0.0).powi(2) * falloff(to, unit(place), slice) / (4.0 * PI)
    };
    let one = at([0.5, 0.5, 0.5]);
    let four = steady.misses.iter().map(|&inside| at(inside)).sum::<f64>() / 4.0;
    assert!((one - four).abs() > 0.02 * one, "the places differ: {one}, {four}");
    near(&[light(&steady)], &[one], 1e-3, 0.0, "it goes on");
    near(&[light(&View { remembers: false, ..steady.clone() })], &[four], 1e-3, 0.0, "a cut");
    let mut away = projection();
    away[12] = 4.0 * steady.depth(12.5);
    near(&[light(&View { to_previous: away, ..steady.clone() })], &[four], 1e-3, 0.0, "it was out of sight");
    let single = View { remembers: false, misses: Vec::new(), ..steady };
    near(&[light(&single)], &[one], 1e-3, 0.0, "no frames are blended");
}
