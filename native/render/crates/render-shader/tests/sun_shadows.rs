//! The suns' shadows, drawn and read on this machine (task K126): a scene's triangles go through the vertex and fragment
//! stages of the cascades' caster shader (`shaders/caster.wgsl`) into a map, and the lit module's own shadow lookup
//! (`light_shadow`, so `shaders/lighting/cascades.wgsl`) reads it, both by naga's evaluator (`kernel_eval`), with the
//! records and the block the core frame's passes wrote (`render-core/tests/kernel_cases/sun_shadows.txt`, which
//! `shadows_pass.rs` holds to them). So what is held is the whole way: where the plan and the shader put a caster, what
//! a texel keeps, what a pixel compares it with. What is right is said by rays through the triangles as they were given.
//!
//! What this cannot see is what a GPU adds: its rounding, and the steps of its sampler's weights.

mod kernel_eval;

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use kernel_eval::{cases, word, Evaluator, Read};
use render_shader::geometry::GeometryVariant;
use render_shader::lighting::bind;
use render_shader::{compose, Define, NoIncludes};

const VECTORS: &str = include_str!("../../render-core/tests/kernel_cases/sun_shadows.txt");
const CASTER: &str = include_str!("../../../shaders/caster.wgsl");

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
// The maps.

/// One layer of a case: a cascade, or the plain map.
struct Map {
    name: String,
    kernel: String,
    size: f64,
    /// The pass writes the clamped depth in the fragment stage.
    clamped: bool,
    cascade: u32,
    /// The caster shader's record.
    record: Vec<u32>,
    /// The receiver's block.
    block: Vec<u32>,
    /// A distance between the cascades' splits, before the camera.
    view_z: f32,
}

fn floats(words: &[u32]) -> Vec<f64> {
    words.iter().map(|&w| f64::from(f32::from_bits(w))).collect()
}

fn maps() -> Vec<Map> {
    let mut out = Vec::new();
    for case in cases(VECTORS) {
        let of = |name: &str| case.bound.iter().find(|(n, _)| n == name).expect("bound").1.clone();
        let (map, records, block) = (of("map"), of("cascade"), of("shadows"));
        let (layout, kernel) = case.name.split_once(' ').expect("the map's kind, then the kernel");
        for cascade in 0..map[2] {
            // `view_frustum_z` and `frustum_lengths` of slot 0 (after the counts and the four matrices)
            let split = |at: usize| f32::from_bits(block[4 + at + cascade as usize]);
            let (far, length) = (split(64), split(68));
            out.push(Map {
                name: format!("{layout} {cascade} {kernel}"),
                kernel: kernel.to_string(),
                size: f64::from(map[0]),
                clamped: map[1] != 0,
                cascade,
                record: records[24 * cascade as usize..][..24].to_vec(),
                block: block.clone(),
                view_z: far - 0.5 * length,
            });
        }
    }
    assert_eq!(out.len(), 18);
    out
}

impl Map {
    /// Row `row` of the light's matrix, and its last column's.
    fn row(&self, row: usize) -> (V3, f64) {
        let m = floats(&self.record[..16]);
        (core::array::from_fn(|column| m[4 * column + row]), m[12 + row])
    }
    /// The way the light travels.
    fn light(&self) -> V3 {
        unit(floats(&self.record[16..19]).try_into().unwrap())
    }
    /// A texel's width, metres.
    fn texel(&self) -> f64 {
        let (x, _) = self.row(0);
        2.0 / dot(x, x).sqrt() / self.size
    }
    /// The depth range, metres.
    fn range(&self) -> f64 {
        let (z, _) = self.row(2);
        1.0 / dot(z, z).sqrt()
    }
    /// The constant part of the map's depth bias, metres: the vertex stage's half, and the fragment stage's whole where
    /// it writes the depth.
    fn constant(&self) -> f64 {
        f64::from(f32::from_bits(self.record[20])) * self.range() * if self.clamped { 1.5 } else { 0.5 }
    }
    /// A place near the middle of the map, half way down its depth range.
    fn middle(&self) -> V3 {
        [0.101, 0.053, 0.5].iter().enumerate().fold([0.0; 3], |at, (k, want)| {
            let (row, offset) = self.row(k);
            add(at, row, (want - offset) / dot(row, row))
        })
    }
    /// How far from a pixel its filter reads, texels: the taps' reach, a bilinear tap's own texel and the half width;
    /// for PCSS the widest its disc is over the scenes here.
    fn reach(&self) -> f64 {
        match self.kernel.split(' ').next().unwrap() {
            "pcf1" => 1.5,
            "pcf3" => 2.5,
            "pcf5" => 3.5,
            "pcss" => 5.5,
            other => panic!("{other}"),
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The casters.

/// A triangle: its corners, and the normal of each. Wound so that `cross` of its edges is outward.
#[derive(Clone, Copy, Debug)]
struct Triangle {
    at: [V3; 3],
    normal: [V3; 3],
}

impl Triangle {
    fn flat(at: [V3; 3]) -> Self {
        let face = unit(cross(add(at[1], at[0], -1.0), add(at[2], at[0], -1.0)));
        Self { at, normal: [face; 3] }
    }
    fn face(&self) -> V3 {
        cross(add(self.at[1], self.at[0], -1.0), add(self.at[2], self.at[0], -1.0))
    }
}

/// A rectangle about `at`, `u` and `v` its half sides, seen from `cross(u, v)`.
fn sheet(at: V3, u: V3, v: V3) -> Vec<Triangle> {
    let corner = |a: f64, b: f64| add(add(at, u, a), v, b);
    let [a, b, c, d] = [corner(-1.0, -1.0), corner(1.0, -1.0), corner(1.0, 1.0), corner(-1.0, 1.0)];
    vec![Triangle::flat([a, b, c]), Triangle::flat([a, c, d])]
}

/// The reference harness's `lodfade3d` ball (`tools/render-core-frame/fixtures/lodfade3d.mjs`): 48 segments, 24 rings,
/// its radius 0.8 m times `1 + bump sin 3a sin^3 b cos 2b`. Flat shaded, a normal a triangle as the fixture's, or
/// smooth, each corner's the mean of its faces'.
fn ball(centre: V3, bump: f64, smooth: bool) -> Vec<Triangle> {
    const SEGMENTS: usize = 48;
    const RINGS: usize = 24;
    let place = |segment: usize, ring: usize| {
        let (a, b) = (
            (segment % SEGMENTS) as f64 / SEGMENTS as f64 * std::f64::consts::TAU,
            ring as f64 / RINGS as f64 * std::f64::consts::PI,
        );
        let radius = 0.8 * (1.0 + bump * (3.0 * a).sin() * b.sin().powi(3) * (2.0 * b).cos());
        let sine = if ring % RINGS == 0 { 0.0 } else { b.sin() };
        add(centre, [sine * a.cos(), b.cos(), sine * a.sin()], radius)
    };
    let mut out = Vec::new();
    for ring in 0..RINGS {
        for segment in 0..SEGMENTS {
            let [a, b, c, d] =
                [(0, 0), (1, 0), (1, 1), (0, 1)].map(|(s, r)| (segment + s, ring + r)).map(|(s, r)| place(s, r));
            if ring > 0 {
                out.push(Triangle::flat([a, b, c]));
            }
            if ring + 1 < RINGS {
                out.push(Triangle::flat([a, c, d]));
            }
        }
    }
    for triangle in &mut out {
        if dot(triangle.normal[0], add(triangle.at[0], centre, -1.0)) < 0.0 {
            triangle.at.swap(1, 2);
            *triangle = Triangle::flat(triangle.at);
        }
    }
    if smooth {
        let key = |at: V3| at.map(|v| (v * 1e6).round() as i64);
        let mut sums = std::collections::HashMap::<[i64; 3], V3>::new();
        for triangle in &out {
            for at in triangle.at {
                let sum = sums.entry(key(at)).or_default();
                *sum = add(*sum, triangle.face(), 1.0);
            }
        }
        for triangle in &mut out {
            triangle.normal = triangle.at.map(|at| unit(sums[&key(at)]));
        }
    }
    out
}

/// The caster shader as the pass asks for it.
fn caster_module(clamped: bool) -> Evaluator {
    let names: &[&str] = if clamped { &["NORMAL", "CLAMP", "FRAGMENT"] } else { &["NORMAL"] };
    let defines: Vec<Define<'_>> = names.iter().map(|name| Define::on(name)).collect();
    Evaluator::new(&compose("caster", CASTER, &defines, &NoIncludes).unwrap().into_text())
}

/// The map of `triangles`: the texels drawn, each with the least depth any triangle's plane has at its centre. Back
/// faces are culled, as the pass culls them.
fn draw(map: &Map, triangles: &[Triangle]) -> std::collections::HashMap<(i64, i64), f32> {
    let module = caster_module(map.clamped);
    let (light, mut ran) = (map.light(), usize::MAX);
    let mut running = module.again();
    let mut seen = std::collections::HashMap::<[u32; 6], V3>::new();
    let mut drawn = |at: V3, normal: V3| -> V3 {
        let words: Vec<u32> = [at, normal].concat().iter().map(|&v| (v as f32).to_bits()).collect();
        *seen.entry(words.clone().try_into().unwrap()).or_insert_with(|| {
            if ran >= 64 {
                running = module.again();
                running.bind("cascade", map.record.clone());
                // one instance, where its vertices are
                running.bind("worlds", (0..16).map(|k| if k % 5 == 0 { 1f32.to_bits() } else { 0 }).collect());
                ran = 0;
            }
            ran += 1;
            let out: Vec<u32> = running.call("vertex_all", &[&[0], &words[..]].concat()).into_iter().map(word).collect();
            // the position and, clamped, the depth the fragment stage is given
            let depth = if map.clamped { word(running.call("fragment", &out)[0]) } else { out[2] };
            let [x, y, z] = [out[0], out[1], depth].map(|w| f64::from(f32::from_bits(w)));
            [(x + 1.0) / 2.0 * map.size, (1.0 - y) / 2.0 * map.size, z]
        })
    };
    let mut held = std::collections::HashMap::new();
    for triangle in triangles {
        if dot(triangle.face(), light) >= 0.0 {
            continue;
        }
        let [a, b, c]: [V3; 3] = core::array::from_fn(|k| drawn(triangle.at[k], triangle.normal[k]));
        let area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        if area == 0.0 {
            continue;
        }
        let range = |k: usize| {
            let (low, high) = (a[k].min(b[k]).min(c[k]), a[k].max(b[k]).max(c[k]));
            (low - 0.5).ceil() as i64..=(high - 0.5).floor() as i64
        };
        for y in range(1) {
            for x in range(0) {
                let at = [x as f64 + 0.5, y as f64 + 0.5];
                let edge = |p: V3, q: V3| ((q[0] - p[0]) * (at[1] - p[1]) - (q[1] - p[1]) * (at[0] - p[0])) / area;
                let [wa, wb, wc] = [edge(b, c), edge(c, a), edge(a, b)];
                // (a centre on an edge belongs to both its triangles here, where a GPU gives it to one: the same depth)
                if wa >= -1e-9 && wb >= -1e-9 && wc >= -1e-9 {
                    let depth = ((wa * a[2] + wb * b[2] + wc * c[2]) as f32).clamp(0.0, 1.0);
                    let least = held.entry((x, y)).or_insert(1.0f32);
                    *least = least.min(depth);
                }
            }
        }
    }
    held
}

/// How deep under the nearest of `triangles` `at` is, along the light: 0 or less where none is before it.
fn buried(triangles: &[Triangle], light: V3, [u, v]: [V3; 2], at: V3) -> f64 {
    let flat = |p: V3| [dot(u, p), dot(v, p), dot(light, p)];
    let p = flat(at);
    triangles.iter().fold(0.0, |deepest: f64, triangle| {
        let [a, b, c] = triangle.at.map(flat);
        let area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        if area.abs() < 1e-14 {
            return deepest;
        }
        let edge = |q: V3, r: V3| ((r[0] - q[0]) * (p[1] - q[1]) - (r[1] - q[1]) * (p[0] - q[0])) / area;
        let [wa, wb, wc] = [edge(b, c), edge(c, a), edge(a, b)];
        if wa < 0.0 || wb < 0.0 || wc < 0.0 {
            return deepest;
        }
        deepest.max(p[2] - (wa * a[2] + wb * b[2] + wc * c[2]))
    })
}

// ---------------------------------------------------------------------------------------------------------------------
// The receiver.

/// The lit module, with a way in that takes what the lookup reads of a pixel lit by the sun of slot 0.
fn lit_module() -> Evaluator {
    let lit = render_shader::colour::compose(GeometryVariant::new(GeometryVariant::NORMAL)).unwrap().into_text();
    Evaluator::new(
        &(lit + "
fn shadow_at(position: vec3f, normal: vec3f) -> f32 {
    var p: LitPoint;
    p.position = position;
    p.normal = normal;
    p.geometric_normal = normal;
    p.lit = LIT_RECEIVES_SHADOWS;
    var light: Light;
    light.kind = LIGHT_SUN;
    light.shadow = 1u;
    return light_shadow(p, light, Toward());
}
"),
    )
}

/// The word of `View.view` (`geometry.wgsl`): after two matrices.
const VIEW_MATRIX: usize = 32;

/// A scene's map, and the pixels read from it. An evaluator of its own every few pixels: one keeps every value it made.
struct Shadow<'a> {
    map: &'a Map,
    module: &'a Evaluator,
    held: Rc<std::collections::HashMap<(i64, i64), f32>>,
    running: RefCell<Evaluator>,
    ran: Cell<usize>,
}

impl<'a> Shadow<'a> {
    fn of(module: &'a Evaluator, map: &'a Map, triangles: &[Triangle]) -> Self {
        let held = Rc::new(draw(map, triangles));
        assert!(!held.is_empty(), "{}: nothing drawn", map.name);
        Self { map, module, held, running: module.again().into(), ran: Cell::new(usize::MAX) }
    }

    fn fresh(&self) {
        let mut module = self.module.again();
        module.bind("shadows", self.map.block.clone());
        module.bind("lighting", vec![0; module.words_of("lighting").expect("the lighting block")]);
        // the view matrix alone is read: whatever the place, this cascade's distance from the camera
        let mut view = vec![0; module.words_of("view").expect("the view block")];
        view[VIEW_MATRIX + 14] = self.map.view_z.to_bits();
        view[VIEW_MATRIX + 15] = 1f32.to_bits();
        module.bind("view", view);
        let (held, size, layer) = (self.held.clone(), self.map.size, self.map.cascade);
        module.textures(move |read: &Read| {
            assert_eq!((read.group, read.binding, read.layer), (3, bind::SHADOW_CASCADES, Some(layer)));
            let at = [0, 1].map(|k| f64::from(f32::from_bits(read.at[k])) * size);
            let texel = |x: i64, y: i64| {
                let edge = |v: i64| v.clamp(0, size as i64 - 1);
                held.get(&(edge(x), edge(y))).copied().unwrap_or(1.0)
            };
            let Some(compared) = read.compared.map(f32::from_bits) else {
                return [texel(at[0].floor() as i64, at[1].floor() as i64).to_bits(), 0, 0, 0];
            };
            // four comparisons (`Less`), weighed by the place between their centres
            let (x, y) = (at[0] - 0.5, at[1] - 0.5);
            let (s, t) = (x - x.floor(), y - y.floor());
            let lit = |dx: i64, dy: i64| f64::from(u8::from(compared < texel(x.floor() as i64 + dx, y.floor() as i64 + dy)));
            let row = |dy| lit(0, dy) * (1.0 - s) + lit(1, dy) * s;
            [((row(0) * (1.0 - t) + row(1) * t) as f32).to_bits(), 0, 0, 0]
        });
        *self.running.borrow_mut() = module;
    }

    /// What the sun's shadow lets through to a surface at `position` with `normal`.
    fn lit(&self, position: V3, normal: V3) -> f64 {
        if self.ran.get() >= 16 {
            self.fresh();
            self.ran.set(0);
        }
        self.ran.set(self.ran.get() + 1);
        let arguments: Vec<u32> = [position, normal].concat().iter().map(|&v| (v as f32).to_bits()).collect();
        f64::from(f32::from_bits(word(self.running.borrow_mut().call("shadow_at", &arguments)[0])))
    }
}

/// Places that fall anywhere in a texel, the same each run.
struct Places(u64);

impl Places {
    /// -1 to 1.
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as f64 / (1u64 << 52) as f64 - 1.0
    }
}

/// A surface's normal `slope` degrees from the light, leaning `turn` degrees around it.
fn sloped(light: V3, slope: f64, turn: f64) -> V3 {
    let [u, v] = across(light);
    let ((s, c), (ts, tc)) = (slope.to_radians().sin_cos(), turn.to_radians().sin_cos());
    unit(add(add(light.map(|x| -x * c), u, s * tc), v, s * ts))
}

// ---------------------------------------------------------------------------------------------------------------------
// What is held.

/// **No hole.** Under a closed caster a floor is dark wherever every ray in the filter's reach meets the caster, however
/// the caster is shaded: `lodfade3d`'s ball, whose flat faces have a normal each, and the same ball smooth. (Drawn with
/// each corner moved along its normal, as Babylon's map shader does, the flat ball's faces part, and a sharp dent of
/// the smooth one opens.)
#[test]
fn no_light_comes_through_a_closed_caster_flat_shaded_or_smooth() {
    let module = lit_module();
    let mut wrong = Vec::new();
    for map in &maps() {
        let (light, middle, texel) = (map.light(), map.middle(), map.texel());
        let sides = across(light);
        for smooth in [false, true] {
            let caster = ball(middle, 0.14, smooth);
            let normal = sloped(light, 35.0, 20.0);
            let floor = add(middle, light, 1.6);
            let [u, v] = across(normal);
            let mut all = caster.clone();
            all.extend(sheet(floor, u.map(|x| 2.0 * x), v.map(|x| 2.0 * x)));
            let shadow = Shadow::of(&module, map, &all);
            let mut places = Places(0x2545_f491_4f6c_dd1d);
            let (mut seen, mut lit, mut most) = (0, 0, 0.0f64);
            while seen < 120 {
                let at = add(add(floor, u, places.next()), v, places.next());
                let step = |k: i32| f64::from(k) / 3.0 * map.reach() * texel;
                let mut depths = (0..49).map(|k| {
                    // the rays of the filter meet the floor's plane, not the pixel's depth
                    let q = add(add(at, sides[0], step(k % 7 - 3)), sides[1], step(k / 7 - 3));
                    let down = dot(normal, add(at, q, -1.0)) / dot(normal, light);
                    buried(&caster, light, sides, add(q, light, down))
                });
                if depths.any(|depth| depth < 0.3) {
                    continue;
                }
                seen += 1;
                // Babylon's PCSS lets through the share of the depth range between the pixel and what shadows it, on a
                // cascade times its range over the first's
                let pale = if map.kernel == "pcss" { 3.2 / maps()[0].range().min(map.range()) } else { 0.0 };
                let got = shadow.lit(at, normal);
                lit += usize::from(got > pale + 0.0001);
                most = most.max(got - pale);
            }
            println!("{}, {}: {lit} of {seen} lit, the most {most:.3}", map.name, if smooth { "smooth" } else { "flat" });
            if lit > 0 {
                wrong.push(format!("{}, smooth {smooth}: {lit} of {seen} places lit, up to {most:.3}", map.name));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// **No acne.** A plane alone is lit wherever it is looked at, from facing the sun to 87 degrees off it and whichever way
/// it leans, by every filter, over a near cascade's texels (under a centimetre) and a far one's (nearly seven), with the
/// light's normal bias or without.
#[test]
fn a_lit_plane_never_shadows_itself_whatever_its_slope() {
    let module = lit_module();
    let mut wrong = Vec::new();
    for map in &maps() {
        let (light, middle) = (map.light(), map.middle());
        let (mut seen, mut dark, mut sum, mut most) = (0, 0, 0.0, 0.0f64);
        for slope in [0.0, 12.0, 35.0, 60.0, 75.0, 83.0, 87.0] {
            for turn in [0.0, 45.0, 160.0, 251.0] {
                let normal = sloped(light, slope, turn);
                let [u, v] = across(normal);
                // as wide as the filter reads from the places below, the widest (PCSS looks 40 texels about)
                let wide = 48.0 * map.texel();
                let shadow = Shadow::of(&module, map, &sheet(middle, u.map(|x| x * wide), v.map(|x| x * wide)));
                let mut places = Places(0x9e37_79b9_7f4a_7c15);
                for _ in 0..8 {
                    let at = [u, v].iter().fold(middle, |at, &way| add(at, way, 2.0 * map.texel() * places.next()));
                    let got = 1.0 - shadow.lit(at, normal);
                    seen += 1;
                    dark += usize::from(got > 0.0001);
                    sum += got;
                    most = most.max(got);
                }
            }
        }
        let mean = 100.0 * sum / seen as f64;
        println!("{}: {dark} of {seen} darkened, {mean:.2} % on average, the most {most:.3}", map.name);
        if dark > 0 {
            wrong.push(format!("{}: {dark} of {seen} places darkened, {mean:.2} % on average, up to {most:.3}", map.name));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// The lit side of a ball (no dents: nothing of it is before another part) is lit, flat shaded and smooth, where a
/// pixel's normal is its corners' and not its triangle's.
#[test]
fn the_lit_side_of_a_ball_is_lit() {
    let module = lit_module();
    for map in maps().iter().filter(|map| !map.name.ends_with("none") && !map.name.ends_with("twice")) {
        let light = map.light();
        for smooth in [false, true] {
            let caster = ball(map.middle(), 0.0, smooth);
            let shadow = Shadow::of(&module, map, &caster);
            let mut places = Places(0xd1b5_4a32_d192_ed03);
            let (mut seen, mut sum, mut most) = (0, 0.0, 0.0f64);
            for triangle in caster.iter().step_by(13) {
                let (a, b) = (0.5 + 0.49 * places.next(), 0.5 + 0.49 * places.next());
                let share = if a + b > 1.0 { [a + b - 1.0, 1.0 - a, 1.0 - b] } else { [1.0 - a - b, a, b] };
                let mix = |of: [V3; 3]| (0..3).fold([0.0; 3], |sum, k| add(sum, of[k], share[k]));
                let normal = unit(mix(triangle.normal));
                if -dot(normal, light) < 0.2 || -dot(unit(triangle.face()), light) < 0.2 {
                    continue;
                }
                let got = 1.0 - shadow.lit(mix(triangle.at), normal);
                (seen, sum, most) = (seen + 1, sum + got, most.max(got));
            }
            let mean = 100.0 * sum / f64::from(seen);
            println!("{}, smooth {smooth}: {seen} places, {mean:.2} % dark on average, the most {most:.3}", map.name);
            assert!(seen > 50 && mean < 0.1 && most < 0.1, "{}, smooth {smooth}: {mean:.2} %, {most:.3}", map.name);
        }
    }
}

/// How far over a floor at `slope` a wide thin sheet must be, metres along the sun's rays, before the floor under its
/// middle is dark: 95 % of the light gone, on average over a texel's places.
fn detached(module: &Evaluator, map: &Map, slope: f64) -> f64 {
    let (light, middle, texel) = (map.light(), map.middle(), map.texel());
    let normal = sloped(light, slope, 20.0);
    let [u, v] = across(normal);
    let wide = [u, v].map(|way| way.map(|x| x * 30.0 * texel));
    let (mut low, mut high) = (0.0, 12.0 * texel + 0.3);
    for _ in 0..9 {
        let over = 0.5 * (low + high);
        let mut all = sheet(middle, wide[0], wide[1]);
        all.extend(sheet(add(middle, light, -over), wide[0], wide[1]));
        let shadow = Shadow::of(module, map, &all);
        let mut places = Places(0xa076_1d64_78bd_642f);
        let lit: f64 = (0..12)
            .map(|_| shadow.lit(add(add(middle, u, texel * places.next()), v, texel * places.next()), normal))
            .sum();
        if lit / 12.0 < 0.05 {
            high = over;
        } else {
            low = over;
        }
    }
    high
}

/// [`detached`] while the casters were moved (this test on the shaders and the plan before task K126), metres, by the
/// floor's slope: a near and a far cascade's PCF1, PCF3, PCF5, PCF3 with no normal bias and with twice the default, then
/// the plain map's five.
const BEFORE: [(f64, [f64; 15]); 3] = [
    (20.0, [
        0.0274, 0.0780, 0.0314, 0.1083, 0.0354, 0.1364, 0.0241, 0.1018, 0.0386, 0.1148, //
        0.0865, 0.1090, 0.1280, 0.1004, 0.1159,
    ]),
    (45.0, [
        0.0499, 0.1581, 0.0603, 0.2382, 0.0716, 0.3162, 0.0410, 0.2187, 0.0805, 0.2599, //
        0.1488, 0.2076, 0.2630, 0.1869, 0.2267,
    ]),
    (70.0, [
        0.1127, 0.3942, 0.1416, 0.6064, 0.1698, 0.8078, 0.0869, 0.5523, 0.1963, 0.6627, //
        0.3288, 0.4828, 0.6281, 0.4274, 0.5381,
    ]),
];

/// **Contact.** A shadow begins as near what casts it as when the casters were moved: nearer under the wide filters, and
/// within a quarter of a texel off the floor under the narrowest. The light's normal bias is metres along the floor's
/// normal, whatever the texel: twice the default detaches a shadow by that much more, none by that much less.
#[test]
fn a_shadow_begins_as_near_its_caster_as_it_did() {
    let module = lit_module();
    let maps = maps();
    for (slope, before) in BEFORE {
        let mut by_kernel = std::collections::HashMap::new();
        for (map, before) in maps.iter().filter(|map| map.kernel != "pcss").zip(before) {
            let got = detached(&module, map, slope);
            let texels = |metres: f64| (metres - map.constant()) / map.texel();
            println!("{} at {slope}: {got:.4} m, {:.2} texels; before {before:.4} m, {:.2}", map.name, texels(got), texels(before));
            // off the floor, along its normal; the wider filters' no more at all
            let room = if map.kernel == "pcf1" { 0.25 * map.texel() } else { 0.02 * map.texel() };
            let more = (got - before) * slope.to_radians().cos();
            assert!(more <= room, "{} at {slope}: {got} m, before {before}", map.name);
            by_kernel.insert(map.name.clone(), (got, map.texel()));
        }
        for map in ["cascades 0", "cascades 1", "plain 0"] {
            let of = |kernel: &str| by_kernel[&format!("{map} {kernel}")];
            let ((none, texel), (one, _), (twice, _)) = (of("pcf3 none"), of("pcf3"), of("pcf3 twice"));
            let want = 0.02 * slope.to_radians().tan();
            for step in [one - none, twice - one] {
                assert!((step - want).abs() < 0.1 * texel + 0.002, "{map} at {slope}: {step} m more, {want} asked for");
            }
        }
    }
}

/// A lit wall on a lit floor: past the filter's reach of the corner both are lit, and in the corner itself, where a
/// tap's texels are of the other surface, nearer the sun than the first one's plane, what darkens is under a texel and a
/// half wide.
#[test]
fn a_lit_corner_is_lit_but_for_a_line_under_two_texels() {
    let module = lit_module();
    for map in maps().iter().filter(|map| !map.kernel.contains(' ')) {
        let (light, middle, texel) = (map.light(), map.middle(), map.texel());
        for slope in [30.0, 50.0] {
            let (floor, wall) = (sloped(light, slope, 20.0), sloped(light, 90.0 - slope, 200.0));
            let corner = unit(cross(floor, wall));
            let wide = 50.0 * texel;
            // each goes from the corner along the other's normal
            let side = |normal: V3, along: V3| {
                let at = add(middle, along, wide);
                let (u, v) = (corner.map(|x| x * wide), along.map(|x| x * wide));
                if dot(cross(u, v), normal) > 0.0 { sheet(at, u, v) } else { sheet(at, v, u) }
            };
            let all = [side(floor, wall), side(wall, floor)].concat();
            let shadow = Shadow::of(&module, map, &all);
            for (name, normal, along) in [("floor", floor, wall), ("wall", wall, floor)] {
                // how far along the surface a texel of the map is
                let step = texel / (1.0 - dot(along, light).powi(2)).sqrt();
                let mut places = Places(0xbf58_476d_1ce4_e5b9);
                let dark = [0.25, 0.75, 1.5, map.reach() + 0.5].map(|texels| {
                    let sum: f64 = (0..24)
                        .map(|_| 1.0 - shadow.lit(add(add(middle, along, texels * step), corner, 4.0 * texel * places.next()), normal))
                        .sum();
                    sum / 24.0
                });
                println!(
                    "{} {slope} {name}: {:.1} {:.1} {:.1} {:.1} % dark at 0.25, 0.75, 1.5 texels and past the reach",
                    map.name, 100.0 * dark[0], 100.0 * dark[1], 100.0 * dark[2], 100.0 * dark[3]
                );
                assert!(dark[0] < 0.25 && dark[1] < 0.1 && dark[2] < 0.01 && dark[3] < 0.0001, "{} {slope} {name}: {dark:?}", map.name);
            }
        }
    }
}

/// A thin sheet's far side is not in its near side's shadow: a surface light shines through is lit from behind.
#[test]
fn the_far_side_of_a_thin_sheet_is_not_its_own_shadow() {
    let module = lit_module();
    for map in &maps() {
        for slope in [0.0, 30.0, 70.0] {
            let near = sloped(map.light(), slope, 130.0);
            let [u, v] = across(near).map(|way| way.map(|x| x * 48.0 * map.texel()));
            let shadow = Shadow::of(&module, map, &sheet(map.middle(), u, v));
            let mut places = Places(0x94d0_49bb_1331_11eb);
            for _ in 0..8 {
                let at = add(add(map.middle(), u, 0.04 * places.next()), v, 0.04 * places.next());
                assert!(shadow.lit(at, near.map(|x| -x)) > 0.9999, "{} at {slope}", map.name);
            }
        }
    }
}
