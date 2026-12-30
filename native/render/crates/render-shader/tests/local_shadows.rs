//! The local lights' shadow receiver (`shaders/lighting/local_shadows.wgsl`, task D9s), run on this machine: the lit
//! module's own text by naga's evaluator (`kernel_eval`), on the records and matrices the local shadow pass gives two
//! of `localshadows3d`'s lights (`render-core/tests/kernel_cases/local_shadows.txt`, which `local_shadows_pass.rs` holds
//! to the pass), over maps cast here: a ray through each texel's centre, by the matrix the map is drawn with. So what
//! is held is the whole way: which texel a direction reads, the depth it holds, the plane it is compared with, the bias.
//!
//! What this cannot see is what a GPU adds: its rounding, and how its sampler weighs four texels.

mod kernel_eval;

use std::cell::Cell;
use std::rc::Rc;

use kernel_eval::{cases, word, Evaluator, Read};
use render_shader::geometry::GeometryVariant;
use render_shader::lighting::bind;

const VECTORS: &str = include_str!("../../render-core/tests/kernel_cases/local_shadows.txt");

type V3 = [f64; 3];

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn add(a: V3, b: V3, scale: f64) -> V3 {
    core::array::from_fn(|i| a[i] + b[i] * scale)
}
fn unit(a: V3) -> V3 {
    let length = dot(a, a).sqrt();
    a.map(|v| v / length)
}
/// Two directions across `a`.
fn across(a: V3) -> [V3; 2] {
    let axis = if a[1].abs() < 0.9 { [0.0, 1.0, 0.0] } else { [1.0, 0.0, 0.0] };
    let u = unit(cross(axis, a));
    [u, cross(a, u)]
}

// ---------------------------------------------------------------------------------------------------------------------
// The scene a ray meets.

#[derive(Clone, Debug)]
enum Shape {
    /// The centre, the half sizes, and its axes.
    Box(V3, V3, [V3; 3]),
    Sphere(V3, f64),
    /// Everything on the plane through a point with a normal: a receiver.
    Plane(V3, V3),
}

impl Shape {
    /// The least distance past `from` (in lengths of `along`) at which the ray meets the shape.
    fn hit(&self, from: V3, along: V3) -> Option<f64> {
        match *self {
            Shape::Box(centre, half, axes) => {
                let to = add(from, centre, -1.0);
                let (mut near, mut far) = (f64::NEG_INFINITY, f64::INFINITY);
                for (axis, half) in axes.into_iter().zip(half) {
                    let (at, speed) = (dot(axis, to), dot(axis, along));
                    if speed.abs() < 1e-12 {
                        if at.abs() > half {
                            return None;
                        }
                        continue;
                    }
                    let (a, b) = ((-half - at) / speed, (half - at) / speed);
                    near = near.max(a.min(b));
                    far = far.min(a.max(b));
                }
                (near <= far && near > 0.0).then_some(near)
            }
            Shape::Sphere(centre, radius) => {
                let to = add(from, centre, -1.0);
                let (a, b, c) = (dot(along, along), dot(to, along), dot(to, to) - radius * radius);
                let root = b * b - a * c;
                (root >= 0.0).then(|| (-b - root.sqrt()) / a).filter(|&t| t > 0.0)
            }
            Shape::Plane(at, normal) => {
                let speed = dot(normal, along);
                (speed.abs() > 1e-12).then(|| dot(normal, add(at, from, -1.0)) / speed).filter(|&t| t > 0.0)
            }
        }
    }
}

/// A box's axes turned by a yaw and a pitch, in degrees.
fn turned([yaw, pitch]: [f64; 2]) -> [V3; 3] {
    let (sy, cy) = yaw.to_radians().sin_cos();
    let (sp, cp) = pitch.to_radians().sin_cos();
    [[cy, 0.0, -sy], [sy * sp, cp, cy * sp], [sy * cp, -sp, cy * cp]]
}

fn first_hit(shapes: &[Shape], from: V3, along: V3) -> f64 {
    shapes.iter().filter_map(|shape| shape.hit(from, along)).fold(f64::INFINITY, f64::min)
}

/// `localshadows3d`'s casters (its boxes and spheres; `tools/render-core-frame/fixtures/localshadows3d.mjs`), one over the
/// point light, which it has none of, and one half a metre from each light on every side.
fn casters(light: V3) -> Vec<Shape> {
    let cube = |at: V3, turn: [f64; 2], size: V3| Shape::Box(at, size.map(|v| v / 2.0), turned(turn));
    let mut out = vec![
        cube([1.65, 1.5, 3.0], [0.0; 2], [0.1, 3.0, 6.0]),
        cube([0.3, 1.8, 2.3], [20.0, 0.0], [0.35; 3]),
        Shape::Sphere([-2.4, 1.5, 2.3], 0.3),
        cube([-1.5, 1.7, 3.6], [30.0, 15.0], [0.45; 3]),
        cube([-0.7, 0.85, 1.8], [15.0, 0.0], [0.42, 0.3, 0.42]),
        Shape::Sphere([-1.3, 1.05, 0.95], 0.175),
        cube([0.4, 1.0, 1.2], [0.0; 2], [0.3; 3]),
        cube([2.7, 1.0, 0.9], [35.0, 0.0], [0.6; 3]),
        Shape::Sphere([3.7, 0.9, 0.4], 0.25),
        cube([-1.2, 2.7, 2.3], [25.0, 10.0], [0.5, 0.3, 0.4]),
    ];
    for face in FACE_AXES {
        let [u, v] = across(face);
        let at = add(add(add(light, face, 0.5), u, 0.12), v, -0.09);
        out.push(cube(at, [20.0, 30.0], [0.14; 3]));
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------------
// A light's map.

/// A cube's faces as WebGPU numbers its layers ("Texture view", `cube`: +X, -X, +Y, -Y, +Z, -Z).
const FACE_AXES: [V3; 6] = [
    [1.0, 0.0, 0.0],
    [-1.0, 0.0, 0.0],
    [0.0, 1.0, 0.0],
    [0.0, -1.0, 0.0],
    [0.0, 0.0, 1.0],
    [0.0, 0.0, -1.0],
];

/// WebGPU's cube lookup (the specification's table of `sc`, `tc` and `ma` a face, which every API shares): the face
/// `q` falls on, and where on it, 0 to 1 each way, `v` down.
fn cube_lookup(q: V3) -> (usize, [f64; 2]) {
    let [x, y, z] = q;
    let size = q.map(f64::abs);
    let (face, sc, tc, ma) = if size[0] >= size[1] && size[0] >= size[2] {
        if x > 0.0 { (0, -z, -y, x) } else { (1, z, -y, -x) }
    } else if size[1] >= size[2] {
        if y > 0.0 { (2, x, z, y) } else { (3, x, -z, -y) }
    } else if z > 0.0 {
        (4, x, -y, z)
    } else {
        (5, -x, -y, -z)
    };
    (face, [(sc / ma + 1.0) / 2.0, (tc / ma + 1.0) / 2.0])
}

/// The way back: the direction of `[u, v]` of `face`.
fn cube_direction(face: usize, [u, v]: [f64; 2]) -> V3 {
    let (s, t) = (2.0 * u - 1.0, 2.0 * v - 1.0);
    match face {
        0 => [1.0, -t, -s],
        1 => [-1.0, -t, s],
        2 => [s, 1.0, t],
        3 => [s, -1.0, -t],
        4 => [s, -t, 1.0],
        _ => [-s, -t, -1.0],
    }
}

#[derive(Clone, Copy, Debug)]
struct Matrix([f64; 16]);

impl Matrix {
    fn clip(&self, p: V3) -> [f64; 4] {
        core::array::from_fn(|row| {
            (0..3).map(|col| self.0[col * 4 + row] * p[col]).sum::<f64>() + self.0[12 + row]
        })
    }
    fn row(&self, row: usize) -> V3 {
        core::array::from_fn(|col| self.0[col * 4 + row])
    }
    /// Where the vertex stage puts `p` in the map: `u` and `v` (0 to 1, down), and the depth. `flipped`: the map is
    /// drawn upside down (`cascade_flags::FLIP_Y`).
    fn drawn(&self, p: V3, flipped: bool) -> [f64; 3] {
        let [x, y, z, w] = self.clip(p);
        let y = if flipped { -y } else { y };
        [(x / w + 1.0) / 2.0, (1.0 - y / w) / 2.0, z / w]
    }
    /// The direction from the light that is drawn at `[u, v]`, its length along the view's axis 1.
    fn towards(&self, [u, v]: [f64; 2], flipped: bool) -> V3 {
        let (x, y) = (2.0 * u - 1.0, if flipped { 2.0 * v - 1.0 } else { 1.0 - 2.0 * v });
        let [right, up, forward] = [self.row(0), self.row(1), self.row(3)];
        // the rows of x and y are the axes times the cotangent of half the angle
        let q = add(forward, right, x / dot(right, right));
        add(q, up, y / dot(up, up))
    }
}

/// A case of the file: a light's map.
#[derive(Clone, Debug)]
struct Map {
    name: String,
    size: u32,
    flipped: bool,
    matrices: Vec<Matrix>,
    records: Vec<u32>,
}

/// The second record is the light's (the first is a light's before it), so its `Light.shadow` is 2 and its layer or
/// cube 1.
const SHADOW: u32 = 2;
const PLACE: u32 = 1;

const SPOT_AT: V3 = [3.1, 3.8, 0.6];
const POINT_AT: V3 = [-1.0, 1.6, 2.0];

impl Map {
    fn spot(&self) -> bool {
        self.matrices.len() == 1
    }
    fn light(&self) -> V3 {
        if self.spot() { SPOT_AT } else { POINT_AT }
    }
    fn range(&self) -> f64 {
        if self.spot() { 6.0 } else { 5.5 }
    }
    /// A texel's width a metre from the light.
    fn texel(&self) -> f64 {
        let x = self.matrices[0].row(0);
        2.0 / dot(x, x).sqrt() / f64::from(self.size)
    }
    /// The depth texel `(x, y)` of `layer` (a face, or the spot light's one) holds.
    fn held(&self, shapes: &[Shape], layer: usize, x: i64, y: i64) -> f32 {
        let size = f64::from(self.size);
        let at = [(x as f64 + 0.5) / size, (y as f64 + 0.5) / size];
        let q = self.matrices[layer].towards(at, self.flipped);
        let metres = first_hit(shapes, self.light(), q);
        // nothing nearer than the view's near distance, nothing past the range
        if metres < 0.05 || metres > self.range() {
            return 1.0;
        }
        self.matrices[layer].drawn(add(self.light(), q, metres), self.flipped)[2] as f32
    }
    /// What the map's texel at `(x, y)` of `layer` is where that is outside the face: a cube's lookup takes the texel
    /// beside it on the next face (WebGPU filters cubes seamlessly); a spot light's stops at the edge.
    fn around(&self, layer: usize, x: i64, y: i64) -> (usize, i64, i64) {
        let size = i64::from(self.size);
        let edge = |v: i64| v.clamp(0, size - 1);
        if self.spot() || (x == edge(x) && y == edge(y)) {
            return (layer, edge(x), edge(y));
        }
        let at = [x, y].map(|v| (v as f64 + 0.5) / size as f64);
        let (face, at) = cube_lookup(cube_direction(layer, at));
        let [x, y] = at.map(|v| edge((v * size as f64).floor() as i64));
        (face, x, y)
    }
    /// What the sampler answers `read`.
    fn answer(&self, shapes: &[Shape], read: &Read) -> f32 {
        assert_eq!((read.group, read.layer), (3, Some(PLACE)), "{}: the light's own map", self.name);
        assert_eq!(read.level.unwrap_or(0), 0);
        let at: Vec<f64> = read.at.iter().map(|&w| f64::from(f32::from_bits(w))).collect();
        let (layer, [u, v]) = if self.spot() {
            assert_eq!((read.binding, at.len()), (bind::SPOT_SHADOWS, 2));
            (0, [at[0], at[1]])
        } else {
            assert_eq!((read.binding, at.len()), (bind::POINT_SHADOWS, 3));
            cube_lookup([at[0], at[1], at[2]])
        };
        let size = f64::from(self.size);
        let texel = |x: i64, y: i64| {
            let (layer, x, y) = self.around(layer, x, y);
            self.held(shapes, layer, x, y)
        };
        let Some(compared) = read.compared.map(f32::from_bits) else {
            return texel((u * size).floor() as i64, (v * size).floor() as i64);
        };
        // four comparisons (`Less`), weighed by the place between their centres
        let (x, y) = (u * size - 0.5, v * size - 0.5);
        let (s, t) = (x - x.floor(), y - y.floor());
        let lit = |dx: i64, dy: i64| f64::from(u8::from(compared < texel(x.floor() as i64 + dx, y.floor() as i64 + dy)));
        let row = |dy| lit(0, dy) * (1.0 - s) + lit(1, dy) * s;
        (row(0) * (1.0 - t) + row(1) * t) as f32
    }
}

fn maps() -> Vec<Map> {
    let maps: Vec<Map> = cases(VECTORS)
        .into_iter()
        .map(|case| {
            let of = |name: &str| case.bound.iter().find(|(n, _)| n == name).expect("bound").1.clone();
            let matrices: Vec<f64> = of("matrices").iter().map(|&w| f64::from(f32::from_bits(w))).collect();
            let map = of("map");
            Map {
                size: map[0],
                flipped: map[1] != 0,
                matrices: matrices.chunks_exact(16).map(|m| Matrix(m.try_into().unwrap())).collect(),
                records: of("light_shadows"),
                name: case.name,
            }
        })
        .collect();
    assert_eq!(maps.len(), 16);
    maps
}

// ---------------------------------------------------------------------------------------------------------------------
// The receiver.

/// The lit module, with a way in that takes what the receiver reads of a pixel and a light.
fn module() -> String {
    let lit = render_shader::colour::compose(GeometryVariant::new(GeometryVariant::NORMAL)).unwrap().into_text();
    lit + "
fn shadow_at(position: vec3f, normal: vec3f, light_at: vec3f, shadow: u32) -> f32 {
    var p: LitPoint;
    p.position = position;
    p.geometric_normal = normal;
    var light: Light;
    light.position = light_at;
    light.shadow = shadow;
    return local_shadow(p, light, Toward());
}
"
}

/// The receiver over a map. A module of its own every few pixels: the evaluator keeps every value it made.
struct Receiver {
    map: Rc<Map>,
    shapes: Rc<Vec<Shape>>,
    reads: Rc<Cell<usize>>,
    ran: Cell<usize>,
    module: std::cell::RefCell<Evaluator>,
}

impl Receiver {
    fn new(text: &str, map: &Map, shapes: Vec<Shape>) -> Self {
        let (map, shapes, reads) = (Rc::new(map.clone()), Rc::new(shapes), Rc::new(Cell::new(0)));
        let module = Evaluator::new(text).into();
        let made = Self { map, shapes, reads, ran: Cell::new(0), module };
        made.fresh();
        made
    }
    fn fresh(&self) {
        let mut module = self.module.borrow().again();
        module.bind("light_shadows", self.map.records.clone());
        let (map, shapes, reads) = (self.map.clone(), self.shapes.clone(), self.reads.clone());
        module.textures(move |read| {
            reads.set(reads.get() + 1);
            [map.answer(&shapes, read).to_bits(), 0, 0, 0]
        });
        *self.module.borrow_mut() = module;
    }
    /// What the light's shadow lets through to a surface at `position` with `normal`.
    fn lit(&self, position: V3, normal: V3) -> f32 {
        if self.ran.get() == 16 {
            self.fresh();
            self.ran.set(0);
        }
        self.ran.set(self.ran.get() + 1);
        let mut arguments: Vec<u32> =
            [position, normal, self.map.light()].concat().iter().map(|&v| (v as f32).to_bits()).collect();
        arguments.push(SHADOW);
        f32::from_bits(word(self.module.borrow_mut().call("shadow_at", &arguments)[0]))
    }
}

/// How far from a pixel's direction its filter reads, texels at the middle of the map: the taps' reach, a bilinear
/// tap's own texel and the texel's half width.
fn reach(name: &str) -> f64 {
    match name.rsplit(' ').next().unwrap() {
        "pcf1" => 1.5,
        "pcf3" => 2.5,
        "pcf5" => 3.5,
        other => panic!("{other}"),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Says {
    Lit,
    Shadowed,
    Band,
}

/// What rays say of the pixel at `position`: `Lit` or `Shadowed` where every ray within `wide` (a tangent from the
/// light) of its direction, to its own plane, agrees. A caster nearer the plane than the bias takes off is neither.
fn ray_says(map: &Map, casters: &[Shape], position: V3, normal: V3, wide: f64) -> Says {
    let light = map.light();
    let direction = unit(add(position, light, -1.0));
    let [u, v] = across(direction);
    // the greatest the rule takes off along the normal (`slope_bias` 1) and towards the light, and rounding
    let metres = dot(add(position, light, -1.0), direction) * 3f64.sqrt();
    let bias = map.texel() * metres * (2f64.sqrt() + 0.5) + 0.002;
    let (mut lit, mut shadowed) = (true, true);
    const RINGS: i32 = 6;
    for i in -RINGS..=RINGS {
        for j in -RINGS..=RINGS {
            let step = |k: i32| f64::from(k) / f64::from(RINGS) * wide;
            let q = add(add(direction, u, step(i)), v, step(j));
            let plane = Shape::Plane(position, normal).hit(light, q);
            let caster = first_hit(casters, light, q);
            let Some(plane) = plane else {
                return Says::Band;
            };
            // the plane's distance along its normal is what the bias is in
            let clear = (plane - caster) * -dot(normal, q);
            lit &= clear <= 0.0;
            shadowed &= clear > bias;
        }
    }
    match (lit, shadowed) {
        (true, _) => Says::Lit,
        (_, true) => Says::Shadowed,
        _ => Says::Band,
    }
}

/// The receivers' planes before `axis`: facing the light, sloped 60 degrees one way, and 50 the way of both.
fn tilts(axis: V3) -> [V3; 3] {
    let [u, v] = across(axis);
    let back = axis.map(|x| -x);
    let sloped = |along: V3, degrees: f64| {
        let (s, c) = degrees.to_radians().sin_cos();
        unit(add(back.map(|x| x * c), along, s))
    };
    [back, sloped(u, 60.0), sloped(unit(add(u, v, 0.8)), 50.0)]
}

/// **The oracle.** A grid of receivers on planes 1 m from each light and near the end of its range, over the spot light's
/// map and each face of the point light's, at 256 and 2048 texels, by each kernel: lit where every ray in the filter's
/// width is clear, shadowed where every one meets a caster, by the rays alone.
#[test]
fn a_receiver_is_lit_or_shadowed_as_the_rays_through_its_filter_say() {
    let text = module();
    let mut said = std::collections::BTreeMap::<String, [usize; 3]>::new();
    let mut wrong = Vec::new();
    for map in maps().iter().filter(|map| !map.name.ends_with("pcss")) {
        let light = map.light();
        // every view by the widest kernel, the others over one
        let widest = map.name.ends_with("pcf5");
        for (view, matrix) in map.matrices.iter().enumerate().filter(|&(view, _)| widest || view == 0) {
            let axis = unit(matrix.row(3));
            let half = 1.0 / dot(matrix.row(0), matrix.row(0)).sqrt();
            let [u, v] = across(axis);
            for metres in [1.0, 0.93 * map.range() / (1.0 + 2.0 * half * half).sqrt()] {
                for normal in tilts(axis) {
                    let plane = Shape::Plane(add(light, axis, metres), normal);
                    let alone = casters(light);
                    let mut all = alone.clone();
                    all.push(plane.clone());
                    let receiver = Receiver::new(&text, map, all);
                    const GRID: i32 = 7;
                    for i in -GRID..=GRID {
                        for j in -GRID..=GRID {
                            // across the whole face, borders included; a spot light's cone
                            let step = |k: i32| f64::from(k) / f64::from(GRID) * half * 0.995 + 0.0003;
                            let q = add(add(axis, u, step(i)), v, step(j));
                            let inside = step(i).hypot(step(j)) < half * 0.98;
                            let Some(at) = plane.hit(light, q).map(|t| add(light, q, t)) else {
                                continue;
                            };
                            let away = add(at, light, -1.0);
                            if (map.spot() && !inside) || dot(away, away).sqrt() > 0.98 * map.range() {
                                continue;
                            }
                            let wide = reach(&map.name) * map.texel();
                            let rays = ray_says(map, &alone, at, normal, wide);
                            let got = receiver.lit(at, normal);
                            said.entry(format!("{} view {view}", map.name)).or_default()[rays as usize] += 1;
                            let agrees = match rays {
                                Says::Lit => got > 0.9999,
                                Says::Shadowed => got < 0.0001,
                                Says::Band => (0.0..=1.0001).contains(&got),
                            };
                            if !agrees {
                                wrong.push(format!(
                                    "{} view {view}, {metres:.2} m, normal {normal:.2?}, ({i}, {j}): the rays say {rays:?}, the receiver {got}",
                                    map.name
                                ));
                            }
                        }
                    }
                }
            }
        }
    }
    for (view, counts) in &said {
        println!("{view}: lit, shadowed, in the band {counts:?}");
        assert!(counts[0] >= 40 && counts[1] >= 12, "{view}: the grid sees both: {counts:?}");
        assert!(counts[2] < counts[0] + counts[1], "{view}: more than its band: {counts:?}");
    }
    assert_eq!(said.len(), 2 * (1 + 6) + 2 * 2 * 2);
    assert!(wrong.is_empty(), "{} of {said:?}:\n{}", wrong.len(), wrong[..wrong.len().min(40)].join("\n"));
}

/// The texel a cube lookup reads for a direction is the texel the face's matrix draws that direction to: thousands of
/// directions, the borders and corners of the faces among them.
#[test]
fn a_cube_lookup_reads_the_texel_the_faces_matrix_drew() {
    for map in maps().iter().filter(|map| !map.spot() && map.name.ends_with("pcf1")) {
        let size = f64::from(map.size);
        let mut directions = Vec::new();
        // over the whole sphere (a spiral of equal areas)
        for k in 0..20_000 {
            let y = 1.0 - (2.0 * f64::from(k) + 1.0) / 20_000.0;
            let turn = f64::from(k) * 2.399_963_229_728_653;
            let r = (1.0 - y * y).sqrt();
            directions.push([r * turn.cos(), y, r * turn.sin()]);
        }
        // and on each face's outermost texels, at their centres and a hair within the border
        for face in 0..6 {
            for k in 0..map.size.min(256) {
                let along = (f64::from(k) * (size / 256.0).max(1.0) + 0.5) / size;
                for edge in [0.5 / size, 1e-5, 1.0 - 1e-5, 1.0 - 0.5 / size] {
                    directions.push(cube_direction(face, [along, edge]));
                    directions.push(cube_direction(face, [edge, along]));
                }
            }
        }
        let mut faces = [0; 6];
        for q in directions {
            let (face, at) = cube_lookup(q);
            faces[face] += 1;
            let [u, v, depth] = map.matrices[face].drawn(add(map.light(), unit(q), 2.0), map.flipped);
            assert!((0.0..1.0).contains(&depth), "{q:?}: before face {face}: {depth}");
            // the same place, to the matrix's own rounding (a hundredth of a texel)
            for (read, drawn) in at.iter().zip([u, v]) {
                assert!((read - drawn).abs() * size < 0.01, "{q:?} on face {face}: read at {at:?}, drawn at {:?}", [u, v]);
            }
        }
        assert!(faces.iter().all(|&n| n > 3000), "{faces:?}");
    }
}

/// Across the border of two faces the filter goes on as within one: a shadow's edge that crosses it has the value a map
/// whose border is elsewhere gives it, so no line shows. Here: over a flat receiver with nothing between it is lit on both
/// sides and on the border itself, and a straight edge through the border fades alike along it.
#[test]
fn a_shadow_crosses_the_faces_borders_without_a_seam() {
    let text = module();
    for map in maps().iter().filter(|map| map.name.starts_with("point 256") && !map.name.ends_with("pcss")) {
        let light = map.light();
        // the floor under the light, 1.6 m down: faces -Y and +X meet on it 1.6 m along +x
        let floor = Shape::Plane([0.0, 0.0, 0.0], [0.0, 1.0, 0.0]);
        // a slab whose edge runs across that border, half way down
        let slab = Shape::Box([light[0] + 1.0, 0.8, light[2] + 5.0], [3.0, 0.01, 5.0], turned([0.0; 2]));
        let receiver = Receiver::new(&text, map, vec![floor, slab]);
        let texel = map.texel() * 1.6;
        let mut fades = Vec::new();
        for k in -12..=12 {
            // half a texel a step, along x through the border
            let x = light[0] + 1.6 + f64::from(k) * 0.5 * texel;
            let row: Vec<f32> = (-12..=12)
                .map(|j| receiver.lit([x, 0.0, light[2] + f64::from(j) * 0.5 * texel], [0.0, 1.0, 0.0]))
                .collect();
            assert!(row[0] > 0.9999 && row[24] < 0.0001, "{} at {k}: {row:?}", map.name);
            fades.push(row);
        }
        // how much of the light each column across the edge lets through, a width in half texels: beside the border and on
        // it what it is six texels off, to the texel grid's own unevenness
        let width = |row: &Vec<f32>| row.iter().sum::<f32>();
        let widths: Vec<f32> = fades.iter().map(width).collect();
        let (low, high) = widths.iter().fold((f32::MAX, f32::MIN), |(l, h), &w| (l.min(w), h.max(w)));
        assert!(high - low < 2.2, "{}: {widths:?}", map.name);
    }
}

/// A light with no map, a pixel outside a spot light's cone or behind it, and one past the range: 1, and no map read.
#[test]
fn no_map_is_read_outside_the_cone_past_the_range_or_with_no_map() {
    let text = module();
    for map in maps().iter().filter(|map| map.name.contains(" 256 ")) {
        let light = map.light();
        let axis = unit(map.matrices[0].row(3));
        let [u, _] = across(axis);
        let half = 1.0 / dot(map.matrices[0].row(0), map.matrices[0].row(0)).sqrt();
        // everything is in shadow, where a map is read
        let near: Vec<Shape> = FACE_AXES.iter().map(|&a| Shape::Plane(add(light, a, 0.3), a)).collect();
        let receiver = Receiver::new(&text, map, near);
        let back = axis.map(|v| -v);
        let read = |at: V3| {
            receiver.reads.set(0);
            (receiver.lit(at, back), receiver.reads.get() > 0)
        };
        assert_eq!(read(add(light, axis, 2.0)), (0.0, true), "{}: in the light's reach", map.name);
        assert_eq!(read(add(light, axis, map.range() * 1.001)), (1.0, false), "{}: past the range", map.name);
        if map.spot() {
            let beside = |tangent: f64| add(add(light, axis, 2.0), u, 2.0 * tangent);
            assert_eq!(read(beside(half * 0.97)), (0.0, true), "{}: in the cone", map.name);
            assert_eq!(read(beside(half * 1.01)), (1.0, false), "{}: outside the cone", map.name);
            assert_eq!(read(add(light, axis, -2.0)), (1.0, false), "{}: behind it", map.name);
        }
        let mut module = Evaluator::new(&text);
        module.bind("light_shadows", map.records.clone());
        module.textures(|read| panic!("read: {read:?}"));
        let at: Vec<u32> = [add(light, axis, 2.0), back, light].concat().iter().map(|&v| (v as f32).to_bits()).collect();
        assert_eq!(module.call("shadow_at", &[at, vec![0]].concat()).into_iter().map(word).collect::<Vec<_>>(), [1f32.to_bits()]);
    }
}

/// PCSS: a flat receiver never shadows itself, a point deep in a shadow is dark, and the penumbra of an edge is as wide
/// as the light's disc makes it: `2 r (receiver - blocker) / blocker` metres (r the light's radius).
#[test]
fn a_soft_lights_penumbra_is_as_wide_as_its_disc_makes_it() {
    let text = module();
    // (the radius of the fixture's `Soft`, whose softness is the physical one, 0.3)
    const RADIUS: f64 = 0.12;
    for map in maps().iter().filter(|map| map.name.ends_with("2048 pcss")) {
        let light = map.light();
        let axis = if map.spot() { unit(map.matrices[0].row(3)) } else { FACE_AXES[3] };
        let [u, v] = across(axis);
        let back = axis.map(|x| -x);
        let metres = 3.0;
        let plane = Shape::Plane(add(light, axis, metres), back);
        for blocker in [1.5, 2.4] {
            // a sheet `blocker` metres off whose edge is on the axis: it shadows the side u > 0
            let sheet = Shape::Box(add(add(light, axis, blocker), u, 3.0), [3.0, 3.0, 0.0005], [u, v, axis]);
            let receiver = Receiver::new(&text, map, vec![plane.clone(), sheet]);
            let want = 2.0 * RADIUS * (metres - blocker) / blocker;
            let lit = |x: f64| receiver.lit(add(add(light, axis, metres), u, x), back);
            assert!(lit(-want) > 0.9999, "{}: beyond the penumbra", map.name);
            assert!(lit(want) < 0.0001, "{}: in the shadow", map.name);
            // the width from the slope of the light across it: the light's share summed over the way across
            let steps = 60;
            let shares: Vec<f64> = (0..=steps)
                .map(|k| f64::from(lit((f64::from(k) / f64::from(steps) * 2.0 - 1.0) * want)))
                .collect();
            let spread = shares.iter().enumerate().filter(|(_, &s)| s > 0.05 && s < 0.95).count() as f64
                / f64::from(steps) * 2.0;
            println!("{} blocker {blocker}: {spread:.2} of the disc's {want:.3} m", map.name);
            assert!((0.55..1.25).contains(&spread), "{} blocker {blocker}: {spread}", map.name);
        }
    }
}
