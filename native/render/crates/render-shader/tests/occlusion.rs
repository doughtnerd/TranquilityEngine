//! The occlusion's shader (`shaders/occlusion/occlusion.wgsl`; CM4, task D11c, ruling R163) against rays marched through
//! the same scenes. The WGSL itself is run, a pixel at a time, by naga's evaluator (`kernel_eval`): each pass's function,
//! its textures answered by the scene (the geometry pass's) or by the pass before it, worked out when it is first read.
//!
//! The view stands in a corner of a larger target and in a layer of its own, and every read is held to them: a read past
//! the view's edge fails the test it happens in.

mod kernel_eval;

use std::cell::RefCell;
use std::collections::HashMap;
use std::f32::consts::PI;
use std::rc::Rc;

use kernel_eval::{word, Evaluator, Read};

const TEXT: &str = include_str!("../../../shaders/occlusion/occlusion.wgsl");

type V = [f32; 3];

fn dot(a: V, b: V) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: V, b: V) -> V {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn add(a: V, b: V, by: f32) -> V {
    [0, 1, 2].map(|i| a[i] + b[i] * by)
}
/// `v` as a half float holds it: eleven bits.
fn half(v: f32) -> f32 {
    let step = 2f32.powi(v.log2().floor() as i32 - 10);
    (v / step).round() * step
}
fn unit(v: V) -> V {
    let length = dot(v, v).sqrt();
    v.map(|axis| axis / length)
}

// ---------------------------------------------------------------------------------------------------------------------
// The scenes, and the light that reaches a point of them by rays.

/// Boxes, each its least and its greatest corner.
#[derive(Clone)]
struct Scene(Vec<[V; 2]>);

const FAR_AWAY: f32 = 1e4;

/// The floor: everything below y = 0.
const FLOOR: [V; 2] = [[-FAR_AWAY, -10.0, -FAR_AWAY], [FAR_AWAY, 0.0, FAR_AWAY]];

impl Scene {
    /// The first surface along a ray: how far, and its normal.
    fn hit(&self, from: V, way: V) -> Option<(f32, V)> {
        let mut first: Option<(f32, V)> = None;
        for [low, high] in &self.0 {
            let (mut near, mut far, mut axis) = (f32::NEG_INFINITY, f32::INFINITY, 0);
            for i in 0..3 {
                let (a, b) = ((low[i] - from[i]) / way[i], (high[i] - from[i]) / way[i]);
                if a.min(b) > near {
                    near = a.min(b);
                    axis = i;
                }
                far = far.min(a.max(b));
            }
            if near > 1e-5 && near <= far && first.is_none_or(|(held, _)| near < held) {
                let mut normal = [0.0; 3];
                normal[axis] = -way[axis].signum();
                first = Some((near, normal));
            }
        }
        first
    }

    /// How much of the light from everywhere, by the cosine, reaches a point with nothing within `radius` in its way.
    fn open(&self, at: V, normal: V, radius: f32) -> f32 {
        const RAYS: u32 = 4096;
        let side = unit(cross(normal, if normal[0].abs() < 0.5 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] }));
        let other = cross(normal, side);
        let start = add(at, normal, 1e-4);
        let free = (0..RAYS).filter(|&ray| {
            let (u, v) = ((ray as f32 + 0.5) / RAYS as f32, ray.reverse_bits() as f32 / 4_294_967_296.0);
            let (across, around) = (u.sqrt(), 2.0 * PI * v);
            let way = add(add(normal.map(|n| n * (1.0 - u).sqrt()), side, across * around.cos()), other, across * around.sin());
            self.hit(start, way).is_none_or(|(distance, _)| distance > radius)
        });
        free.count() as f32 / RAYS as f32
    }
}

#[derive(Clone, Copy)]
struct Camera {
    eye: V,
    /// Its way forward, not up or down.
    forward: V,
    /// The picture's height: at a metre away in a perspective view, and as it is in an orthographic one.
    height: f32,
    orthographic: bool,
}

impl Camera {
    fn axes(&self) -> [V; 3] {
        let forward = unit(self.forward);
        let right = unit(cross([0.0, 1.0, 0.0], forward));
        [right, cross(forward, right), forward]
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The passes.

/// How the occlusion is asked for.
#[derive(Clone, Copy)]
struct Settings {
    size: [u32; 2],
    covers: u32,
    radius: f32,
    samples: [f32; 2],
    /// What the light let through is raised to.
    power: f32,
    /// The depth is of half floats, as where a device filters no whole ones.
    half_floats: bool,
    frame: u32,
}

const PLAIN: Settings = Settings { size: [320, 200], covers: 2, radius: 0.5, samples: [2.0, 4.0], power: 1.0, half_floats: false, frame: 0 };

/// Where the view stands in its target, and its layer.
const CORNER: [u32; 2] = [37, 21];
const LAYER: u32 = 2;
const FAR: f32 = 1000.0;

type Kept<const N: usize> = RefCell<HashMap<[u32; 3], [f32; N]>>;

/// A frame of a view.
struct Frame {
    scene: Scene,
    camera: Camera,
    settings: Settings,
    /// The frame before, when it is this view's.
    before: Option<Rc<Frame>>,
    surface: Kept<4>,
    chain: Kept<1>,
    traced: Kept<2>,
    filtered: Kept<2>,
    resolved: Kept<3>,
}

thread_local! {
    /// Evaluators not in use, each with how often it was: one keeps every value it made, so it is not used for ever.
    static IDLE: RefCell<Vec<(Evaluator, u32)>> = const { RefCell::new(Vec::new()) };
}

impl Frame {
    fn new(scene: &Scene, camera: Camera, settings: Settings, before: Option<&Rc<Frame>>) -> Rc<Frame> {
        Rc::new(Frame {
            scene: scene.clone(),
            camera,
            settings,
            before: before.map(Rc::clone),
            surface: Kept::default(),
            chain: Kept::default(),
            traced: Kept::default(),
            filtered: Kept::default(),
            resolved: Kept::default(),
        })
    }

    fn work(&self) -> [u32; 2] {
        self.settings.size.map(|side| side.div_ceil(self.settings.covers))
    }

    /// The picture's width and height as `Camera::height`.
    fn extent(&self) -> [f32; 2] {
        let [width, height] = self.settings.size.map(|side| side as f32);
        [self.camera.height * width / height, self.camera.height]
    }

    /// The view-space place of a pixel's middle, y down, at `depth`.
    fn place(&self, pixel: [f32; 2], depth: f32) -> V {
        let extent = self.extent();
        let scale = if self.camera.orthographic { 1.0 } else { depth };
        let at = |axis: usize| (pixel[axis] / self.settings.size[axis] as f32 - 0.5) * extent[axis] * scale;
        [at(0), -at(1), depth]
    }

    fn to_world(&self, p: V) -> V {
        let [right, up, forward] = self.camera.axes();
        add(add(add(self.camera.eye, right, p[0]), up, p[1]), forward, p[2])
    }

    /// The pixel a point of the world is in, by the camera alone.
    fn pixel_of(&self, world: V) -> [f32; 2] {
        let from = add(world, self.camera.eye, -1.0);
        let p = self.camera.axes().map(|axis| dot(from, axis));
        let scale = if self.camera.orthographic { 1.0 } else { p[2] };
        let extent = self.extent();
        let at = |axis: usize, v: f32| (v / (extent[axis] * scale) + 0.5) * self.settings.size[axis] as f32;
        [at(0, p[0]), at(1, -p[1])]
    }

    /// What the geometry pass lays at a pixel: the view depth, and the view-space normal.
    fn surface(&self, x: u32, y: u32) -> [f32; 4] {
        if let Some(&held) = self.surface.borrow().get(&[x, y, 0]) {
            return held;
        }
        let pixel = [x as f32 + 0.5, y as f32 + 0.5];
        let axes = self.camera.axes();
        let (from, to) = if self.camera.orthographic {
            (self.place(pixel, 0.0), self.place(pixel, 1.0))
        } else {
            ([0.0; 3], self.place(pixel, 1.0))
        };
        let from = self.to_world(from);
        let way = add(self.to_world(to), from, -1.0);
        let made = match self.scene.hit(from, way) {
            Some((depth, normal)) if depth < FAR => {
                let [x, y, z] = axes.map(|axis| dot(normal, axis));
                [if self.settings.half_floats { half(depth) } else { depth }, x, y, z]
            }
            _ => [FAR, 0.0, 0.0, 0.0],
        };
        self.surface.borrow_mut().insert([x, y, 0], made);
        made
    }

    /// The world's place and normal a pixel shows.
    fn shown(&self, x: u32, y: u32) -> Option<(V, V)> {
        let [depth, n @ ..] = self.surface(x, y);
        let [right, up, forward] = self.camera.axes();
        let normal = add(add(right.map(|v| v * n[0]), up, n[1]), forward, n[2]);
        (depth < FAR).then(|| (self.to_world(self.place([x as f32 + 0.5, y as f32 + 0.5], depth)), normal))
    }

    fn words(&self) -> Vec<u32> {
        let [width, height] = self.settings.size;
        let work = self.work();
        let extent = self.extent();
        let flat = self.camera.orthographic;
        let (radius, [slices, steps]) = (self.settings.radius, self.settings.samples);
        let mut words = vec![CORNER[0], CORNER[1], width, height, work[0], work[1], self.settings.covers, LAYER];
        let mut floats = vec![
            extent[0] / width as f32,
            -extent[1] / height as f32,
            -extent[0] / 2.0,
            extent[1] / 2.0,
            radius,
            self.settings.power,
            slices,
            steps,
            f32::from(u8::from(flat)),
            FAR,
            if self.settings.half_floats { 8e-4 } else { 1e-5 },
            12.0,
        ];
        words.extend(floats.drain(..).map(f32::to_bits));
        words.extend([self.settings.frame, u32::from(self.before.is_some()), 0, 0]);
        // this view's space to the clip space of the frame before
        let before = self.before.as_deref().unwrap_or(self);
        let (now, then) = (self.camera.axes(), before.camera.axes());
        let moved = add(self.camera.eye, before.camera.eye, -1.0);
        let extent = before.extent();
        let mut columns = [[0.0f32; 4]; 4];
        for (column, out) in columns.iter_mut().enumerate() {
            let of = |axis: V| if column < 3 { dot(now[column], axis) } else { dot(moved, axis) };
            let [x, y, z] = then.map(of);
            let one = if column == 3 { 1.0 } else { 0.0 };
            *out = [2.0 * x / extent[0], 2.0 * y / extent[1], z / FAR, if flat { one } else { z }];
        }
        words.extend(columns.iter().flatten().map(|v| v.to_bits()));
        let depth = if flat { [0.0, 0.0, FAR, 0.0] } else { [0.0, 0.0, 0.0, 1.0] };
        words.extend(depth.map(f32::to_bits));
        words
    }

    /// Runs `function` of the shader, its reads answered by this frame.
    fn call(self: &Rc<Self>, function: &'static str, arguments: &[u32]) -> Vec<f32> {
        const USES: u32 = 24;
        let idle = IDLE.with(|idle| idle.borrow_mut().pop());
        let (mut evaluator, uses) = idle.unwrap_or_else(|| (Evaluator::new(TEXT), 0));
        evaluator.bind("view", self.words());
        let frame = Rc::clone(self);
        evaluator.textures(move |read| frame.answer(function, read));
        let got = evaluator.call(function, arguments).into_iter().map(|v| f32::from_bits(word(v))).collect();
        if uses < USES {
            IDLE.with(|idle| idle.borrow_mut().push((evaluator, uses + 1)));
        }
        got
    }

    fn answer(self: &Rc<Self>, function: &str, read: &Read) -> [u32; 4] {
        let level = read.level.unwrap_or(0);
        let [x, y] = [read.at[0], read.at[1]];
        let of_target = || {
            let at = [x.wrapping_sub(CORNER[0]), y.wrapping_sub(CORNER[1])];
            assert!(at[0] < self.settings.size[0] && at[1] < self.settings.size[1], "{function} reads past the view: {read:?}");
            at
        };
        let of_work = || {
            assert_eq!(read.layer, Some(LAYER), "{function} reads another view's layer: {read:?}");
            let [w, h] = self.work().map(|side| side.div_ceil(1 << level));
            assert!(x < w && y < h, "{function} reads past the view: {read:?}");
            [x, y]
        };
        let floats = match read.binding {
            1 => {
                let [x, y] = of_target();
                [self.surface(x, y)[0], 0.0, 0.0, 0.0]
            }
            2 => {
                let [x, y] = of_target();
                let [_, n @ ..] = self.surface(x, y);
                [n[0], n[1], n[2], 1.0]
            }
            3 => {
                // of what stands still: the camera's motion, half the way in clip space
                let [x, y] = of_target();
                let motion = self.shown(x, y).map_or([0.0; 2], |(world, _)| {
                    let before = self.before.as_ref().expect("a frame before").pixel_of(world);
                    let [w, h] = self.settings.size.map(|side| side as f32);
                    [(before[0] - x as f32 - 0.5) / w, -(before[1] - y as f32 - 0.5) / h]
                });
                [motion[0], motion[1], 0.0, 0.0]
            }
            4 => {
                let [x, y] = of_work();
                [self.chain(level, x, y), 0.0, 0.0, 0.0]
            }
            5 => {
                let [x, y] = of_work();
                let [seen, depth] = if function == "filter_at" { self.traced(x, y) } else { self.filtered(x, y) };
                [seen, depth, 0.0, 0.0]
            }
            6 => {
                let [x, y] = of_target();
                let [seen, depth, frames] = self.before.as_ref().expect("a frame before").resolved(x, y);
                [seen, depth, frames, 0.0]
            }
            _ => panic!("{read:?}"),
        };
        floats.map(f32::to_bits)
    }

    fn kept<const N: usize>(kept: &Kept<N>, at: [u32; 3], make: impl FnOnce() -> Vec<f32>) -> [f32; N] {
        if let Some(&held) = kept.borrow().get(&at) {
            return held;
        }
        let made = make().try_into().expect("as many values as are kept");
        kept.borrow_mut().insert(at, made);
        made
    }

    /// A level of the depth, as `occlusion_chain` makes it: of four texels of the level before, those past the view's
    /// own being its last pixels again.
    fn chain(self: &Rc<Self>, level: u32, x: u32, y: u32) -> f32 {
        let [made] = Self::kept(&self.chain, [x, y, level], || {
            if level == 0 {
                return self.call("first_level", &[x, y]);
            }
            let four = [[0, 0], [1, 0], [0, 1], [1, 1]].map(|[i, j]| self.chain(level - 1, 2 * x + i, 2 * y + j).to_bits());
            self.call("depth_mean", &four)
        });
        made
    }

    fn traced(self: &Rc<Self>, x: u32, y: u32) -> [f32; 2] {
        Self::kept(&self.traced, [x, y, 0], || self.call("trace_at", &[x, y]))
    }

    fn filtered(self: &Rc<Self>, x: u32, y: u32) -> [f32; 2] {
        Self::kept(&self.filtered, [x, y, 0], || self.call("filter_at", &[x, y]))
    }

    /// The pixel as the resolve writes it: the light let through, the depth, the frames in it.
    fn resolved(self: &Rc<Self>, x: u32, y: u32) -> [f32; 3] {
        Self::kept(&self.resolved, [x, y, 0], || self.call("resolved_at", &[x, y]))
    }

    /// The nearest pixel to the point `world` of the scene.
    fn near(&self, world: V) -> [u32; 2] {
        self.pixel_of(world).map(|v| v as u32)
    }
}

/// `count` frames of a still camera; the last.
fn frames(scene: &Scene, camera: Camera, settings: Settings, count: u32) -> Rc<Frame> {
    let mut frame = Frame::new(scene, camera, settings, None);
    for at in 1..count {
        frame = Frame::new(scene, camera, Settings { frame: settings.frame + at, ..settings }, Some(&frame));
    }
    frame
}

// ---------------------------------------------------------------------------------------------------------------------
// What must hold.

/// The floor and a wall along x that stands on it at z = 0.
fn crease() -> Scene {
    Scene(vec![FLOOR, [[-FAR_AWAY, -1.0, 0.0], [FAR_AWAY, 50.0, 1.0]]])
}

const LOOKS_DOWN: Camera = Camera { eye: [0.0, 1.5, -3.0], forward: [0.0, -0.45, 1.0], height: 1.0, orthographic: false };
/// Near the floor and along it, to the horizon.
const LOW: Camera = Camera { eye: [0.0, 0.9, -6.0], forward: [0.0, -0.07, 1.0], height: 1.0, orthographic: false };
const FLAT: Camera = Camera { eye: [0.0, 6.0, -8.0], forward: [0.0, -0.6, 1.0], height: 4.0, orthographic: true };

/// The light by the cosine at `away` from a wall as high and as wide as the rays are long. Seen from above, the rays the
/// wall ends within their length are those that go further than `away` its way: of the unit disc the segment past
/// `away` over that length, whose share of the disc is the light it takes.
fn beside_a_wall(away: f32) -> f32 {
    let c = (away / PLAIN.radius).min(1.0);
    1.0 - (c.acos() - c * (1.0 - c * c).sqrt()) / PI
}

#[test]
fn the_reference_is_the_analytic_light_beside_a_wall() {
    let scene = crease();
    for away in [0.02, 0.1, 0.25, 0.4, 0.6] {
        let rays = scene.open([0.0, 0.0, -away], [0.0, 1.0, 0.0], PLAIN.radius);
        assert!((rays - beside_a_wall(away)).abs() < 0.01, "{away}: {rays}, {}", beside_a_wall(away));
    }
}

#[test]
fn an_open_plane_is_open_at_every_angle_and_distance() {
    let floor = Scene(vec![FLOOR]);
    for (camera, name) in [(LOOKS_DOWN, "from above"), (LOW, "along it"), (FLAT, "orthographic")] {
        for half_floats in [false, true] {
            let settings = Settings { half_floats, ..PLAIN };
            let frame = frames(&floor, camera, settings, 1);
            let mut rows = 0;
            for y in (0..settings.size[1]).step_by(9) {
                for x in [0, 113, settings.size[0] - 1] {
                    let [depth, ..] = frame.surface(x, y);
                    let [seen, held, _] = frame.resolved(x, y);
                    if depth >= FAR {
                        assert_eq!([seen, held], [1.0, 0.0], "{name}: the sky at {x} {y}");
                        continue;
                    }
                    rows += 1;
                    let slack = if half_floats { 0.01 } else { 1e-3 };
                    assert!(seen > 1.0 - slack, "{name}, half floats {half_floats}: {seen} at {x} {y}, {depth} m away");
                }
            }
            assert!(rows > 20, "{name}: {rows}");
        }
    }
    // the last rows before the horizon, 40 m away and more, each of them
    let frame = frames(&floor, LOW, PLAIN, 1);
    let horizon = (0..PLAIN.size[1]).find(|&y| frame.surface(160, y)[0] < FAR).unwrap();
    assert!(frame.surface(160, horizon)[0] > 100.0);
    for y in horizon..horizon + 6 {
        assert!(frame.resolved(160, y)[0] > 0.999, "{y}: {:?}", frame.resolved(160, y));
    }
}

/// The trace's mean over a run of texels along the wall, all as far from it, and the texel's own place.
fn mean_beside(frame: &Rc<Frame>, at: V) -> (f32, V, V) {
    let [x, y] = frame.near(at);
    let [x, y] = [x / frame.settings.covers, y / frame.settings.covers];
    const RUN: u32 = 24;
    let mean = (0..RUN).map(|i| frame.traced(x + i, y)[0]).sum::<f32>() / RUN as f32;
    let (world, normal) = frame.shown(x * frame.settings.covers, y * frame.settings.covers).expect("a surface");
    (mean, world, normal)
}

#[test]
fn a_crease_has_the_analytic_light_along_its_distance() {
    let scene = crease();
    for (samples, camera, slack) in [([2.0, 4.0], LOOKS_DOWN, 0.045), ([4.0, 6.0], LOOKS_DOWN, 0.045), ([4.0, 4.0], FLAT, 0.045)] {
        let frame = Frame::new(&scene, camera, Settings { samples, ..PLAIN }, None);
        let (mut squares, mut count) = (0.0, 0);
        for away in [0.03, 0.1, 0.2, 0.3, 0.4, 0.55, 0.8] {
            for at in [[0.1, 0.0, -away], [0.1, away, 0.0]] {
                let (mean, world, normal) = mean_beside(&frame, at);
                let from_wall = if normal[1] > 0.5 { -world[2] } else { world[1] };
                let want = beside_a_wall(from_wall);
                println!("{samples:?} {from_wall:.3} from it: {mean:.3} for {want:.3}");
                assert!((mean - want).abs() < slack, "{samples:?} {from_wall} from it: {mean} for {want}");
                squares += (mean - want) * (mean - want);
                count += 1;
            }
        }
        let error = (squares / count as f32).sqrt();
        println!("{samples:?}: {error}");
        assert!(error < 0.02, "{samples:?}: {error}");
    }
}

#[test]
fn a_thin_post_leaves_no_halo_on_the_wall_behind_it() {
    let mut scene = crease();
    scene.0.push([[-0.025, 0.0, -1.85], [0.025, 3.0, -1.8]]);
    let camera = Camera { eye: [0.0, 1.2, -6.0], forward: [0.0, 0.001, 1.0], ..LOOKS_DOWN };
    let frame = frames(&scene, camera, PLAIN, 1);
    let (mut wall, mut post) = (0, 0);
    for y in [70, 81, 92] {
        for x in 140..181 {
            let [seen, depth, _] = frame.resolved(x, y);
            if depth > 5.9 {
                wall += 1;
                assert!(seen > 0.99, "the wall at {x} {y}: {seen}");
            } else {
                post += 1;
                assert!(seen > 0.97, "the post at {x} {y}: {seen}");
            }
        }
    }
    assert!(wall > 100 && post > 5, "{wall} {post}");
}

#[test]
fn a_thing_a_pixel_wide_keeps_its_edge_before_a_dark_crease() {
    // a wire well before the crease, a pixel wide and so half a texel of the trace
    let mut scene = crease();
    let camera = LOOKS_DOWN;
    scene.0.push([[-0.001, 0.0, -1.803], [0.008, 3.0, -1.8]]);
    let frame = frames(&scene, camera, PLAIN, 1);
    let [_, y] = frame.near([0.0, 0.03, 0.0]);
    let (mut dark, mut wire) = (0, 0);
    for x in 150..171 {
        let [seen, depth, _] = frame.resolved(x, y);
        if depth < 2.0 {
            wire += 1;
            assert!(seen > 0.9, "the wire at {x}: {seen}");
        } else {
            dark += 1;
            assert!(seen < 0.75, "the crease at {x}: {seen}");
        }
    }
    assert!(dark >= 15 && wire >= 1, "{dark} {wire}");
}

/// How far `values` lie from `want`: their mean and their spread.
fn spread(values: &[f32]) -> [f32; 2] {
    let mean = values.iter().sum::<f32>() / values.len() as f32;
    [mean, (values.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / values.len() as f32).sqrt()]
}

#[test]
fn the_first_frame_is_whole_and_the_ones_after_it_settle() {
    let scene = crease();
    let pixels = |frame: &Rc<Frame>| -> Vec<f32> {
        let [x, y] = frame.near([0.0, 0.0, -0.12]);
        (0..24).map(|i| frame.resolved(x + 3 * i, y)[0]).collect()
    };
    let first = frames(&scene, LOOKS_DOWN, PLAIN, 1);
    let last = frames(&scene, LOOKS_DOWN, PLAIN, 12);
    let (whole, settled) = (spread(&pixels(&first)), spread(&pixels(&last)));
    println!("first {whole:?}, settled {settled:?}");
    let [x, y] = first.near([0.0, 0.0, -0.12]);
    let want = beside_a_wall(-first.shown(x, y).unwrap().0[2]);
    assert!((whole[0] - want).abs() < 0.08, "the first frame: {whole:?} for {want}");
    assert!((settled[0] - want).abs() < 0.06, "settled: {settled:?} for {want}");
    assert!(settled[1] < 0.6 * whole[1], "{settled:?} after {whole:?}");
    assert!(last.resolved(x, y)[2] > 6.0, "the frames in it: {:?}", last.resolved(x, y));
    // and from one frame to the next it hardly moves
    let next = Frame::new(&scene, LOOKS_DOWN, Settings { frame: 12, ..PLAIN }, Some(&last));
    let most = pixels(&last).iter().zip(pixels(&next)).map(|(a, b)| (a - b).abs()).fold(0.0, f32::max);
    assert!(most < 0.03, "{most}");
}

#[test]
fn a_moving_camera_takes_its_past_along_and_leaves_what_was_hidden() {
    // a block that hides a part of the floor and of the wall, and a camera that goes sideways past it
    let mut scene = crease();
    scene.0.push([[-0.3, 0.0, -1.6], [0.3, 0.8, -1.2]]);
    for orthographic in [false, true] {
        let camera = |x: f32| Camera { eye: [x, 1.5, -3.0], height: if orthographic { 3.0 } else { 1.0 }, orthographic, ..LOOKS_DOWN };
        let mut frame = Frame::new(&scene, camera(0.0), PLAIN, None);
        for (at, x) in [(1, 0.04), (2, 0.08), (3, 0.5)] {
            frame = Frame::new(&scene, camera(x), Settings { frame: at, ..PLAIN }, Some(&frame));
        }
        let before = Rc::clone(frame.before.as_ref().unwrap());
        let (mut kept, mut shown) = (0, 0);
        for y in [50, 60, 70, 80, 90] {
            for x in 100..230 {
                let Some((world, _)) = frame.shown(x, y) else { continue };
                let [then_x, then_y] = before.pixel_of(world);
                if then_x < 1.0 || then_x > 318.0 {
                    continue;
                }
                // whether the frame before saw the point: what the four pixels about it showed
                let near = [[0.0, 0.0], [1.0, 0.0], [0.0, 1.0], [1.0, 1.0]].map(|[i, j]| {
                    let (at, _) = before.shown((then_x - 0.5 + i) as u32, (then_y - 0.5 + j) as u32).expect("a surface");
                    dot(add(world, at, -1.0), add(world, at, -1.0)).sqrt()
                });
                let far = near.into_iter().fold(f32::MAX, f32::min);
                let [_, _, count] = frame.resolved(x, y);
                if far > 0.2 {
                    shown += 1;
                    assert!(count <= 1.0, "{x} {y}: hidden until now, with {count} frames in it");
                } else if far < 0.02 {
                    kept += usize::from(count > 1.5);
                }
            }
        }
        println!("orthographic {orthographic}: {kept} kept, {shown} new");
        // (a camera without perspective that slides along its picture shows nothing new)
        assert!(kept > 200 && if orthographic { shown == 0 } else { shown >= 10 }, "{kept} {shown}");
    }
}

#[test]
fn what_an_occluder_left_behind_is_gone_in_two_frames() {
    let mut with = Scene(vec![FLOOR]);
    with.0.push([[-1.0, 0.0, -0.3], [1.0, 0.6, 0.3]]);
    let settled = frames(&with, LOOKS_DOWN, PLAIN, 5);
    let [x, y] = settled.near([0.0, 0.0, -0.36]);
    assert!(settled.resolved(x, y)[0] < 0.75, "{:?}", settled.resolved(x, y));
    let floor = Scene(vec![FLOOR]);
    let one = Frame::new(&floor, LOOKS_DOWN, Settings { frame: 5, ..PLAIN }, Some(&settled));
    let two = Frame::new(&floor, LOOKS_DOWN, Settings { frame: 6, ..PLAIN }, Some(&one));
    assert!(two.resolved(x, y)[0] > 0.96, "{:?} then {:?}", one.resolved(x, y), two.resolved(x, y));
}

#[test]
fn far_away_it_fades_and_does_not_pop() {
    // the crease from further and further, until the radius is a texel long
    let scene = crease();
    let mut last = 0.0;
    let mut seen = Vec::new();
    for step in 0..16 {
        let distance = 8.0 * 1.25f32.powi(step);
        let camera = Camera { eye: [0.0, 0.5 * distance, -distance], forward: [0.0, -0.5, 1.0], ..LOOKS_DOWN };
        let frame = Frame::new(&scene, camera, PLAIN, None);
        let (mean, ..) = mean_beside(&frame, [0.0, 0.0, -0.02]);
        assert!(mean > last - 0.05, "{distance} m away: {mean} after {last}");
        assert!(mean - last < 0.2 || step == 0, "{distance} m away: {mean} after {last}");
        last = mean;
        seen.push(mean);
    }
    println!("{seen:?}");
    assert!(seen[0] < 0.7, "{seen:?}");
    assert_eq!(last, 1.0);
    // where the horizons are looked for a texel far, 75 m away, nothing is worked out: the light is whole before that
    let camera = Camera { eye: [0.0, 31.0, -62.0], forward: [0.0, -0.5, 1.0], ..LOOKS_DOWN };
    let frame = Frame::new(&scene, camera, PLAIN, None);
    let (mean, world, _) = mean_beside(&frame, [0.0, 0.0, -0.02]);
    let [depth, ..] = frame.surface(160, frame.near(world)[1]);
    println!("{depth} m away: {mean}");
    assert!((65.0..74.0).contains(&depth) && mean > 0.995, "{depth} m away: {mean}");
}

#[test]
fn a_view_of_an_odd_size_reads_its_own_pixels_and_no_others() {
    // `Frame::answer` refuses a read outside the view or in another's layer: the corners and edges, near and far
    let mut scene = crease();
    scene.0.push([[-0.4, 0.0, -2.0], [0.4, 0.6, -1.7]]);
    for (camera, covers) in [(LOOKS_DOWN, 2), (LOOKS_DOWN, 1), (FLAT, 2)] {
        let settings = Settings { size: [101, 67], covers, radius: 1.0, ..PLAIN };
        let first = Frame::new(&scene, camera, settings, None);
        let moved = Camera { eye: add(camera.eye, [0.1, 0.05, 0.0], 1.0), ..camera };
        let frame = Frame::new(&scene, moved, Settings { frame: 1, ..settings }, Some(&first));
        for x in [0, 1, 50, 99, 100] {
            for y in [0, 1, 33, 65, 66] {
                let [seen, ..] = frame.resolved(x, y);
                assert!((0.0..=1.0).contains(&seen), "{x} {y}: {seen}");
            }
        }
    }
}

#[test]
fn an_intensity_of_none_is_all_of_the_light_and_the_defaults_is_what_the_rays_say() {
    let floor = Scene(vec![FLOOR]);
    let darkened = |power: f32, seen: f32| {
        let frame = Frame::new(&floor, LOOKS_DOWN, Settings { power, ..PLAIN }, None);
        frame.call("darkened", &[seen.to_bits()])[0]
    };
    for seen in [0.0, 0.3, 0.9, 1.0] {
        assert_eq!(darkened(0.0, seen), 1.0, "{seen}");
        assert!((darkened(1.0, seen) - seen).abs() < 2e-4, "{seen}");
        assert!((darkened(0.5, seen) - seen.sqrt()).abs() < 0.011, "{seen}");
        assert_eq!(darkened(2.0, 1.0), 1.0);
    }
}
