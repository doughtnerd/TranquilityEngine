//! The lookups in the virtual shadow maps' pages (`shaders/lighting/pages.wgsl`) and the masks' two layers
//! (`shaders/virtual_shadows/masks.wgsl`, read back by `lighting/screen.wgsl`), task D8b3b, run on this machine by naga's
//! evaluator (`kernel_eval`) on pages drawn here: every texel of a page holds the depth of the scene where the page's map
//! puts it, pages stand in the pool in no order, and which level holds a place is scattered. So a tap that leaves its page, a
//! level taken for another, a face's neighbour or a page that is not whole shows as light where a caster is, or as shadow
//! where none is.

mod kernel_eval;

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

use kernel_eval::{word, Evaluator, Read};
use render_shader::geometry::GeometryVariant;
use render_shader::lighting::{bind, pages};

const PAGES: &str = include_str!("../../../shaders/lighting/pages.wgsl");
const KERNELS: &str = include_str!("../../render-core/src/kernels/vsm.wgsl");
const MASKS: &str = include_str!("../../../shaders/virtual_shadows/masks.wgsl");

const PAGE: i64 = 128;
/// The pools' columns of these tests.
const COLUMNS: [u32; 2] = [64, 16];
/// `entry_flags`: a page that has a place, one that may be read, one drawn while finer clusters were still to come.
const ALLOCATED: u32 = 0x10000;
const READABLE: u32 = 0x30000;
const COARSE: u32 = 0x400000;
const NONE: u32 = 0xffff;

// --- The text --------------------------------------------------------------------------------------------------------

/// The functions of `text` whose names begin with `vsm`, each from its `fn` to its closing brace.
fn functions(text: &str) -> HashMap<&str, &str> {
    let mut found = HashMap::new();
    for (at, _) in text.match_indices("\nfn vsm") {
        let from = &text[at + 1..];
        let body = &from[..from.find("\n}").expect("a function ends") + 2];
        found.insert(&body[3..body.find('(').unwrap()], body);
    }
    found
}

/// A lookup finds a texel by the rules the kernels asked for it, placed it and drew it by.
#[test]
fn the_lookups_rules_are_the_kernels_own_text() {
    let (own, theirs) = (functions(PAGES), functions(KERNELS));
    assert_eq!(own.len(), 17);
    for (name, body) in own {
        assert_eq!(Some(&body), theirs.get(name), "{name}");
    }
}

fn composed() -> String {
    let lit = render_shader::colour::compose(GeometryVariant::new(GeometryVariant::NORMAL)).unwrap().into_text();
    lit + "
fn mask_at(pixel: vec2f, kind: u32, shadow: u32) -> f32 {
    var p: LitPoint;
    p.frag = vec4f(pixel, 0.0, 1.0);
    var light: Light;
    light.kind = kind;
    light.shadow = shadow;
    return masked_shadow(p, light);
}
"
}

#[test]
fn the_uniform_is_laid_out_as_the_core_fills_it() {
    let text = composed();
    let module = naga::front::wgsl::parse_str(&text).unwrap();
    let (_, variable) = module.global_variables.iter().find(|(_, v)| v.name.as_deref() == Some("shadow_pages")).unwrap();
    let naga::TypeInner::Struct { members, span } = &module.types[variable.ty].inner else {
        panic!("a struct");
    };
    let at = |name: &str| members.iter().find(|m| m.name.as_deref() == Some(name)).unwrap().offset as usize;
    assert_eq!(*span as usize, pages::BYTES);
    let parts = [at("lights"), at("maps"), at("composed"), at("composed_pages")];
    assert_eq!(parts, [pages::LIGHTS_AT, pages::MAPS_AT, pages::COMPOSED_AT, pages::ITEMS_AT]);
    // a uniform's most, of every device
    assert!(pages::BYTES <= 65536);
}

// --- The pages ---------------------------------------------------------------------------------------------------------

/// A number from 0 to 1 of three whole ones, the same every time.
fn scatter(a: i64, b: i64, c: i64) -> f64 {
    let mut x = (a as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ (b as u64).wrapping_mul(0xc2b2_ae3d_27d4_eb4f) ^ (c as u64 + 7).wrapping_mul(0x1656_67b1_9e37_79f9);
    x ^= x >> 29;
    x = x.wrapping_mul(0xbf58_476d_1ce4_e5b9);
    ((x ^ (x >> 32)) % 10_000) as f64 / 10_000.0
}

/// Which page of which map a place of a pool holds: what draws its texels.
#[derive(Clone, Copy, Debug)]
struct Held {
    map: usize,
    mip: i32,
    square: [i64; 2],
    /// Whether the texels are the scene's, or those of a page that was drawn before the caster came.
    whole: bool,
}

#[derive(Default)]
struct Pool {
    table: Vec<[u32; 2]>,
    /// By place, of the still casters' pages and of the composed ones.
    held: [Vec<Held>; 2],
    /// The composed pages' entries, by place.
    entries: Vec<u32>,
}

impl Pool {
    /// Gives `entry` a page. One in five is composed, its still page without the caster; one in five has a composed place
    /// that is another's by now, and one is not whole.
    fn give(&mut self, entry: usize, mut held: Held, dice: f64) {
        let page = self.held[0].len() as u32;
        let mut second = NONE;
        if dice < 0.2 && self.entries.len() < pages::COMPOSED {
            second = self.entries.len() as u32;
            self.entries.push(entry as u32);
            self.held[1].push(held);
            held.whole = false;
        } else if dice < 0.4 && !self.entries.is_empty() {
            second = (self.entries.len() - 1) as u32;
        }
        self.held[0].push(held);
        // (a page with coarse clusters is read until they have come: it is cleared then, and drawn again)
        let coarse = if dice > 0.8 { COARSE } else { 0 };
        self.table[entry] = [READABLE | coarse | page, second];
    }

    /// A page of `entry` that was cleared and not drawn, for want of room or because finer clusters came (K78): it has a
    /// place, and may not be read.
    fn give_empty(&mut self, entry: usize, held: Held) {
        self.table[entry] = [ALLOCATED | self.held[0].len() as u32, NONE];
        self.held[0].push(Held { whole: false, ..held });
    }
}

type Depth = dyn Fn(&Held, [f64; 2]) -> f32;

/// The lit module over a uniform and a pool. One of its own every few lookups: the evaluator keeps every value it made.
struct Lookup {
    words: Vec<u32>,
    table: Vec<u32>,
    pool: Rc<Pool>,
    depth: Rc<Depth>,
    module: RefCell<Evaluator>,
    ran: Cell<u32>,
}

impl Lookup {
    fn new(mut words: Vec<u32>, pool: Pool, depth: Rc<Depth>) -> Self {
        words[4..6].copy_from_slice(&COLUMNS);
        words[pages::COMPOSED_AT / 4] = pool.entries.len() as u32;
        for (at, &entry) in pool.entries.iter().enumerate() {
            words[pages::ITEMS_AT / 4 + 2 * at] = entry;
        }
        let table = pool.table.iter().flatten().copied().collect();
        let module = RefCell::new(Evaluator::new(&composed()));
        Lookup { words, table, pool: Rc::new(pool), depth, module, ran: Cell::new(0) }
    }

    fn call(&self, name: &str, arguments: &[f64], first: Option<u32>) -> f32 {
        if self.ran.get() % 24 == 0 {
            let mut module = self.module.borrow().again();
            module.bind("shadow_pages", self.words.clone());
            module.bind("light_shadows", self.table.clone());
            let (pool, depth) = (self.pool.clone(), self.depth.clone());
            module.textures(move |read| [texel(&pool, &*depth, read).to_bits(), 0, 0, 0]);
            *self.module.borrow_mut() = module;
        }
        self.ran.set(self.ran.get() + 1);
        let floats = arguments.iter().map(|&v| (v as f32).to_bits());
        let words: Vec<u32> = first.into_iter().chain(floats).collect();
        f32::from_bits(word(self.module.borrow_mut().call(name, &words)[0]))
    }
}

/// What the pools hold at the texel `read` asks for.
fn texel(pool: &Pool, depth: &Depth, read: &Read) -> f32 {
    let which = match read.binding {
        bind::SHADOW_CASCADES => 0,
        bind::SPOT_SHADOWS => 1,
        other => panic!("binding {other}"),
    };
    assert_eq!((read.group, read.layer, read.level), (3, Some(0), Some(0)));
    let [x, y] = [read.at[0] as i32 as i64, read.at[1] as i32 as i64];
    let columns = i64::from(COLUMNS[which]);
    assert!(x >= 0 && y >= 0 && x < columns * PAGE, "a texel of the pool: {x}, {y}");
    let held = pool.held[which].get((y / PAGE * columns + x / PAGE) as usize);
    // a place nothing was drawn to: nothing is in front of anything there
    held.map_or(1.0, |held| depth(held, [(x % PAGE) as f64 + 0.5, (y % PAGE) as f64 + 0.5]))
}

fn uniform() -> Vec<u32> {
    let mut words = vec![0; pages::BYTES / 4];
    // the receiver's moves off its surface are nothing here but where a test says
    words[10] = 0f32.to_bits();
    words
}

/// Map `at`: its matrix (column by column), its first entry.
fn put_map(words: &mut [u32], at: usize, to_light: [f64; 16], level: i32, first: usize) -> &mut [u32] {
    let row = &mut words[pages::MAPS_AT / 4 + at * pages::MAP_WORDS..][..pages::MAP_WORDS];
    for (word, value) in row.iter_mut().zip(to_light) {
        *word = (value as f32).to_bits();
    }
    row[17] = level as u32;
    row[18] = first as u32;
    row
}

// --- The sun -----------------------------------------------------------------------------------------------------------

const LEVELS: [i32; 4] = [2, 3, 4, 5];
const DEPTHS: [f64; 2] = [-50.0, 50.0];

fn page_width(level: i32) -> f64 {
    2f64.powi(level - 6)
}

/// The slab over the floor lets the sun through on one side of a line that runs along no page's edge.
fn past_edge(x: f64, z: f64) -> f64 {
    (x + 0.37 * z - 0.011) / (1.0f64 + 0.37 * 0.37).sqrt()
}

/// A sun straight down on a floor, a slab 2 m over it: which level holds a place is scattered, the last has every place.
fn sun() -> Lookup {
    let mut words = uniform();
    words[0] = LEVELS.len() as u32;
    words[1] = LEVELS[0] as u32;
    words[2] = 2;
    // across: the World's x and z; the way of the light: down
    let to_light = [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    let mut pool = Pool { table: vec![[0, NONE]; LEVELS.len() * 128 * 128], ..Pool::default() };
    for (map, level) in LEVELS.into_iter().enumerate() {
        let row = put_map(&mut words, map, to_light, level, map * 128 * 128);
        (row[20], row[21]) = (0, 0);
        (row[28], row[29]) = ((DEPTHS[0] as f32).to_bits(), (DEPTHS[1] as f32).to_bits());
        let most = (2.6 / page_width(level)).ceil() as i64;
        for y in -most..most {
            for x in -most..most {
                let held = Held { map, mip: level, square: [x, y], whole: true };
                let entry = map * 128 * 128 + ((y & 127) * 128 + (x & 127)) as usize;
                let dice = scatter(x, y, map as i64);
                if level == LEVELS[3] || dice > 0.35 {
                    pool.give(entry, held, scatter(y, x, 90 + map as i64));
                } else if dice > 0.2 {
                    pool.give_empty(entry, held);
                }
            }
        }
    }
    let depth = |held: &Held, [x, y]: [f64; 2]| {
        let width = page_width(held.mip);
        let at = [held.square[0] as f64 + x / 128.0, held.square[1] as f64 + 1.0 - y / 128.0].map(|v| v * width);
        let covered = held.whole && past_edge(at[0], at[1]) < 0.0;
        let along = if covered { -2.0 } else { 0.0 };
        ((along - DEPTHS[0]) / (DEPTHS[1] - DEPTHS[0])) as f32
    };
    Lookup::new(words, pool, Rc::new(depth))
}

/// The most a lookup may be off along the floor: the taps and the texel's own half, of the coarsest level.
fn sun_band(level: i32) -> f64 {
    1.6 * 2f64.powi(level - 13)
}

#[test]
fn a_suns_lookup_leaks_at_no_pages_edge_and_at_no_levels() {
    let lookup = sun();
    let mut seen = [0; 2];
    let mut hold = |name: &str, x: f64, z: f64, footprint: f64| {
        let mut arguments = vec![x, 0.0, z];
        if name == "paged_sun" {
            arguments.extend([0.0, 1.0, 0.0]);
        }
        arguments.push(footprint);
        let got = lookup.call(name, &arguments, None);
        let past = past_edge(x, z);
        if past.abs() < sun_band(LEVELS[3]) {
            assert!((0.0..=1.0).contains(&got));
            return;
        }
        assert_eq!(got, if past > 0.0 { 1.0 } else { 0.0 }, "{name} at {x}, {z}, {footprint} m a pixel");
        seen[usize::from(past > 0.0)] += 1;
    };
    // the edges of the pages of each level, a fraction of a texel to either side, along a line in the shadow and one out
    for (at, level) in LEVELS.into_iter().enumerate() {
        let (width, texel) = (page_width(level), 2f64.powi(level - 13));
        let footprint = texel * 1.3;
        for page in -4..4i64 {
            for k in [-0.75, -0.25, 0.0, 0.25, 0.75] {
                let edge = page as f64 * width + k * texel;
                for along in [-0.43, 0.29] {
                    let along = along + 0.01 * at as f64;
                    hold("paged_sun", edge, along, footprint);
                    hold("paged_sun", along, edge, footprint);
                    hold("paged_sun_in_air", edge, along, footprint);
                }
            }
        }
    }
    // where the footprint asks for another level, on either side of the line between them
    for level in 3..=5 {
        for k in 0..24 {
            let x = -0.6 + 0.05 * f64::from(k);
            for footprint in [2f64.powi(level - 13) * 0.999, 2f64.powi(level - 13) * 1.001] {
                hold("paged_sun", x, 0.21, footprint);
            }
        }
    }
    assert!(seen[0] > 200 && seen[1] > 200, "{seen:?}");
}

#[test]
fn a_place_no_level_holds_is_lit_and_so_is_everything_when_the_sun_has_none() {
    let lookup = sun();
    // past the last level's window, 64 pages of half a metre
    assert_eq!(lookup.call("paged_sun", &[-40.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.001], None), 1.0);
    let mut without = sun();
    without.words[0] = 0;
    assert_eq!(without.call("paged_sun", &[-0.9, 0.0, 0.0, 0.0, 1.0, 0.0, 0.001], None), 1.0);
    assert_eq!(lookup.call("paged_sun", &[-0.9, 0.0, 0.0, 0.0, 1.0, 0.0, 0.001], None), 0.0);
}

// --- A point light -------------------------------------------------------------------------------------------------------

type V3 = [f64; 3];

const LAMP: V3 = [0.3, 2.0, -0.2];
const NEAR: f64 = 0.05;
const RANGE: f64 = 12.0;
/// The maps before the light's own.
const FIRST: usize = 14;
/// The first entry of a mip, and the entries of a map.
fn mip_start(mip: i32) -> usize {
    (65536 - (1 << (2 * (8 - mip)))) / 3
}
const MAP_ENTRIES: usize = 21845;

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// A face's axis and the two across it: +X, -X, -Y, +Y, +Z, -Z (`vsmCubeFace`).
fn face(at: usize) -> [V3; 3] {
    let sign = if (at % 2 == 0) == (at / 2 != 1) { 1.0 } else { -1.0 };
    let axis = |k: usize, v: f64| core::array::from_fn(|i| if i == k { v } else { 0.0 });
    let k = at / 2;
    [axis(k, sign), axis((k + 1) % 3, 1.0), axis((k + 2) % 3, sign)]
}

fn clip_of(at: usize) -> [f64; 16] {
    let [axis, u, v] = face(at);
    let (scale, near) = (RANGE / (RANGE - NEAR), -NEAR * RANGE / (RANGE - NEAR));
    let rows = [u, v, axis.map(|c| c * scale), axis];
    let moved = [0.0, 0.0, near, 0.0];
    let mut out = [0.0; 16];
    for row in 0..4 {
        for col in 0..3 {
            out[col * 4 + row] = rows[row][col];
        }
        out[12 + row] = moved[row] - dot(rows[row], LAMP);
    }
    out
}

/// Metres along `d` from the lamp, in lengths of `d`, to the floor or to the slab 1 m over it whose edge runs across the
/// border of two faces.
fn reach(d: V3, slab: bool) -> f64 {
    let floor = if d[1] < 0.0 { -LAMP[1] / d[1] } else { f64::INFINITY };
    let over = floor / 2.0;
    if slab && over.is_finite() && slab_covers(LAMP[0] + d[0] * over, LAMP[2] + d[2] * over) {
        return over;
    }
    floor
}
fn slab_covers(x: f64, z: f64) -> bool {
    0.21 * x + z > 0.1
}

fn lamp() -> Lookup {
    let mut words = uniform();
    let texel = 2.0 / (128.0 * 128.0);
    let row = &mut words[pages::LIGHTS_AT / 4 + 3 * pages::LIGHT_WORDS..][..pages::LIGHT_WORDS];
    for (word, value) in row.iter_mut().zip([LAMP[0], LAMP[1], LAMP[2], RANGE]) {
        *word = (value as f32).to_bits();
    }
    (row[4], row[5]) = (FIRST as u32, 2);
    let mut pool = Pool { table: vec![[0, NONE]; 6 * MAP_ENTRIES], ..Pool::default() };
    for at in 0..6 {
        put_map(&mut words, FIRST + at, clip_of(at), 0, at * MAP_ENTRIES)[24] = (texel as f32).to_bits();
        // (the finest mips of 16,384 pages a face are not drawn: nothing here asks for them)
        for mip in 3..8 {
            let pages = 128i64 >> mip;
            for y in 0..pages {
                for x in 0..pages {
                    let held = Held { map: at, mip, square: [x, y], whole: true };
                    let entry = at * MAP_ENTRIES + mip_start(mip) + (y * pages + x) as usize;
                    let dice = scatter(x, y, i64::from(mip) * 8 + at as i64);
                    if mip == 7 || dice > 0.3 {
                        pool.give(entry, held, scatter(y, x, 500 + at as i64));
                    } else if dice > 0.15 {
                        pool.give_empty(entry, held);
                    }
                }
            }
        }
    }
    let depth = |held: &Held, [x, y]: [f64; 2]| {
        let pages = f64::from(128 >> held.mip);
        let ndc = [held.square[0] as f64 + x / 128.0, held.square[1] as f64 + 1.0 - y / 128.0].map(|v| v / pages * 2.0 - 1.0);
        let [axis, u, v] = face(held.map);
        let d: V3 = core::array::from_fn(|k| axis[k] + u[k] * ndc[0] + v[k] * ndc[1]);
        let along = reach(d, held.whole);
        if along > RANGE {
            return 1.0;
        }
        ((RANGE - NEAR * RANGE / along) / (RANGE - NEAR)) as f32
    };
    Lookup::new(words, pool, Rc::new(depth))
}

#[test]
fn a_point_lights_lookup_leaks_at_no_seam_of_its_faces() {
    let lookup = lamp();
    let mut seen = [0; 2];
    // on the floor, the border of the face down and each face around is where the way is as long as the drop
    let texel = 2.0 / 16384.0 * 8.0;
    for mip in [3, 4, 6] {
        let footprint = 2f64.powi(mip) * 2.0 / 16384.0 * 2.0 * 1.2;
        for side in [-1.0, 1.0] {
            for k in [-1.7, -0.6, -0.2, 0.0, 0.2, 0.6, 1.7] {
                for step in -12..12 {
                    let along = f64::from(step) * 0.157 + 0.03;
                    let edge = side * (2.0 + k * texel * 2.0);
                    for [x, z] in [[LAMP[0] + edge, LAMP[2] + along], [LAMP[0] + along, LAMP[2] + edge]] {
                        let got = lookup.call("paged_local", &[x, 0.0, z, 0.0, 1.0, 0.0, footprint], Some(3));
                        let half = [(x + LAMP[0]) / 2.0, (z + LAMP[2]) / 2.0];
                        let past = (0.21 * half[0] + half[1] - 0.1) / 1.0218;
                        // three texels of the coarsest page, whose ray meets the slab at half the way; on a slope
                        if past.abs() < 0.12 {
                            continue;
                        }
                        let lit = past < 0.0;
                        assert_eq!(got, if lit { 1.0 } else { 0.0 }, "mip {mip}, {k} texels off the seam at {x}, {z}");
                        seen[usize::from(lit)] += 1;
                    }
                }
            }
        }
    }
    assert!(seen[0] > 200 && seen[1] > 200, "{seen:?}");
}

#[test]
fn nothing_past_a_lights_range_is_in_its_shadow() {
    let lookup = lamp();
    assert_eq!(lookup.call("paged_local", &[0.4, 0.0, 1.9, 0.0, 1.0, 0.0, 0.01], Some(3)), 0.0);
    assert_eq!(lookup.call("paged_local", &[0.4, 0.0, 11.99, 0.0, 1.0, 0.0, 0.01], Some(3)), 1.0);
}

// --- The masks -----------------------------------------------------------------------------------------------------------

/// What the packing writes for a sun's share and sixteen lights' bits is what the lit passes read of it, through half
/// floats: 4,096 steps of the sun, 16 of each light, no term touching another.
#[test]
fn the_masks_two_layers_give_back_what_was_packed() {
    let mut packing = Evaluator::new(MASKS);
    let lit = Evaluator::new(&composed());
    let cases: [(f32, [u32; 2]); 6] = [
        (1.0, [u32::MAX; 2]),
        (0.0, [0; 2]),
        (1.0, [0; 2]),
        (0.0, [u32::MAX; 2]),
        (0.123, [0x1234_5678, 0x9abc_def0]),
        (2731.0 / 4095.0, [0xf0e1_d2c3, 0x0f1e_2d3c]),
    ];
    for (sun, bits) in cases {
        let first = packing.call("first_layer", &[sun.to_bits(), bits[0]]);
        let second = packing.call("second_layer", &[bits[1]]);
        let layers: Vec<[u32; 4]> = [first, second].iter().map(|layer| core::array::from_fn(|c| word(layer[c]))).collect();
        for value in layers.iter().flatten().map(|&bits| f32::from_bits(bits)) {
            // a half float holds every whole number up to 2048
            assert!(value.fract() == 0.0 && (0.0..=2047.0).contains(&value), "{value}");
        }
        for view in 0..4u32 {
            let mut module = lit.again();
            // the layers behind two other terms'
            let mut row = render_shader::lighting::LightingRow::NONE;
            (row.screen_shadow[2], row.screen_shadow[3], row.screen_other[2]) = (2, view as i32, 3);
            let words = row.bytes().as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect();
            module.bind("lighting", words);
            // the light of place `slot` has that slot in this view, and none in the others
            let mut held = uniform();
            for slot in 0..17usize {
                let of = if slot == 16 { pages::NO_SLOT } else { slot as u32 };
                held[pages::LIGHTS_AT / 4 + slot * pages::LIGHT_WORDS + 6] = !(pages::NO_SLOT << (8 * view)) | of << (8 * view);
            }
            module.bind("shadow_pages", held);
            let texels = layers.clone();
            module.textures(move |read| {
                assert_eq!((read.binding, &read.at[..]), (bind::SCREEN_LIGHT, &[7, 9][..]));
                texels[read.layer.unwrap() as usize - 2]
            });
            let mut read = |kind: u32, shadow: u32| {
                let words = [7.5f32.to_bits(), 9.5f32.to_bits(), kind, shadow];
                f32::from_bits(word(module.call("mask_at", &words)[0]))
            };
            assert!((read(0, pages::PAGED) - sun).abs() <= 0.5 / 4095.0 + 1e-6, "the sun's {sun}");
            for slot in 0..16u32 {
                let four = bits[slot as usize / 8] >> (slot % 8 * 4) & 15;
                assert_eq!(read(1, pages::PAGED | slot), four as f32 / 15.0, "slot {slot} of view {view}");
            }
            assert_eq!(read(1, pages::PAGED | 16), -1.0, "a light without a slot in the view");
        }
    }
}
