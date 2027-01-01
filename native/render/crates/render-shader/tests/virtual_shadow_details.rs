//! A terrain's details in the virtual shadow maps' pages (CM4, K119; `shaders/virtual_shadows/details*.wgsl`), run on this
//! machine by naga's evaluator (`kernel_eval`): the pairs of an instance and a page that the kernels make are the ones a
//! cut of every instance against every page finds here, the pages marked before are the pages paired after, and a page is
//! drawn again for the instances that stand otherwise than before and for no others.
//!
//! The scene: 48 instances on a terrain that is turned and scaled, from under the camera to past where the kind ends; of
//! the sun's levels a fine one, one whose texel is about as wide as an instance and one whose texel is wider; a spot light's map.

mod kernel_eval;

use std::collections::BTreeSet;

use kernel_eval::{kernel_parts, kernel_text, word, Evaluator};

const KERNELS: [&str; 2] = [include_str!("../../render-core/src/kernels/vsm.rs"), include_str!("../../render-core/src/kernels/vsm.wgsl")];
const RECORDS: &str = include_str!("../../../shaders/kinds/terrain_detail_records.wgsl");
const SHARED: &str = include_str!("../../../shaders/virtual_shadows/details.wgsl");
const MARK: &str = include_str!("../../../shaders/virtual_shadows/details_mark.wgsl");
const CULL: &str = include_str!("../../../shaders/virtual_shadows/details_cull.wgsl");

const INSTANCES: usize = 48;
const FIRST: usize = 3;
const FRAME_WORDS: usize = 26;
const HEIGHT: f64 = 0.6;
const DISTANCE: f64 = 40.0;
const MESH_BOX: [[f64; 3]; 2] = [[-0.25, 0.0, -0.2], [0.3, HEIGHT, 0.25]];
const WIND: [f64; 4] = [0.6, 0.8, 3.0, 0.5];
const SWAY: f64 = 0.75;
const DENSITY: f64 = 0.9;

const MAPS: usize = 110;
const MAP: usize = 32;
const SUN: [u32; 3] = [6, 13, 14];
const SPOT: usize = 14;
const WINDOW: i64 = 128;
const PLACES: usize = 128 * 128;
const SPOT_TABLE: usize = SUN.len() * PLACES;
const MIPS: usize = 8;
const ENTRIES: usize = SPOT_TABLE + 21_845;

/// Bits of `entry_flags`.
const ALLOCATED: u32 = 0x10000;
const VALID: u32 = 0x20000;
const RENDERED: u32 = 0x40000;
const MOVER: u32 = 0x100000;

const BASE: u32 = 500;
const BINS: [u32; 2] = [4, 7];
const READY: u32 = 1;
const NEW: u32 = 2;
const MARKS: u32 = 4;

type V3 = [f64; 3];

/// The same numbers every time.
struct Random(u32);

impl Random {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(747_796_405).wrapping_add(2_891_336_453);
        let word = ((self.0 >> ((self.0 >> 28) + 4)) ^ self.0).wrapping_mul(277_803_737);
        f64::from((word >> 22) ^ word) / f64::from(u32::MAX)
    }
}

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn between(a: V3, b: V3) -> f64 {
    let d: V3 = core::array::from_fn(|k| a[k] - b[k]);
    dot(d, d).sqrt()
}

fn of_axes(axes: &[V3], v: V3) -> V3 {
    core::array::from_fn(|k| axes[0][k] * v[0] + axes[1][k] * v[1] + axes[2][k] * v[2])
}

#[derive(Clone, Copy)]
struct Instance {
    /// Three axes and a place, in the terrain's space.
    local: [V3; 4],
    random: f64,
}

/// What the kernels and the cut here are told of a frame.
#[derive(Clone)]
struct Scene {
    terrain: [V3; 4],
    instances: Vec<Instance>,
    eye: V3,
    still: V3,
    stood: V3,
    within: f64,
    within_before: f64,
    flags: u32,
    /// Three rows of the sun's basis; and the spot light's place, looking down.
    sun: [V3; 3],
    lamp: V3,
}

/// One that casts.
struct Cast {
    instance: usize,
    moving: bool,
    low: V3,
    high: V3,
}

fn smoothstep(a: f64, b: f64, x: f64) -> f64 {
    let t = ((x - a) / (b - a)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

impl Scene {
    fn new() -> Scene {
        let (s, c) = 25f64.to_radians().sin_cos();
        let terrain = [[1.25 * c, 0.0, -1.25 * s], [0.0, 1.25, 0.0], [1.25 * s, 0.0, 1.25 * c], [-3.0, 0.5, 2.0]];
        let mut random = Random(7);
        let instances = (0..INSTANCES).map(|i| {
            // (further out the later: from under the camera to past the kind's distance)
            let out = 38.0 * i as f64 / INSTANCES as f64;
            let (s, c) = (random.next() * core::f64::consts::TAU).sin_cos();
            let (turn, wide) = (random.next() * core::f64::consts::TAU, 0.8 + 0.4 * random.next());
            let (ts, tc) = turn.sin_cos();
            Instance {
                local: [[tc * wide, 0.0, -ts * wide], [0.0, wide, 0.0], [ts * wide, 0.0, tc * wide], [out * c, 0.3 * s, out * s]],
                random: random.next(),
            }
        });
        let basis = {
            // the way the light travels, and two across it
            let length = dot([0.4, -1.0, 0.3], [0.4, -1.0, 0.3]).sqrt();
            let z = [0.4 / length, -1.0 / length, 0.3 / length];
            let flat = (z[1] * z[1] + z[0] * z[0]).sqrt();
            let x = [-z[1] / flat, z[0] / flat, 0.0];
            let y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
            [x, y, z]
        };
        let still = [-2.0, 2.0, 1.5];
        Scene {
            terrain,
            instances: instances.collect(),
            eye: [1.5, 2.05, 1.6],
            still,
            stood: still,
            within: 15.0,
            within_before: 15.0,
            flags: READY | MARKS,
            sun: basis,
            lamp: [1.0, 9.0, 4.0],
        }
    }

    fn world(&self, i: usize) -> [V3; 4] {
        let local = self.instances[i].local;
        let mut world: [V3; 4] = core::array::from_fn(|at| of_axes(&self.terrain, local[at]));
        for k in 0..3 {
            world[3][k] += self.terrain[3][k];
        }
        world
    }

    fn share(&self, i: usize, eye: V3) -> f64 {
        let d = between(self.world(i)[3], eye);
        let fade = ((DISTANCE - d) / (0.2 * DISTANCE)).clamp(0.0, 1.0);
        let keep = DENSITY * (1.0 - 0.65 * smoothstep(0.25 * DISTANCE, DISTANCE, d));
        fade * (1.0 - smoothstep(keep - 0.04, keep, self.instances[i].random))
    }

    /// The box of instance `i` at `share` of its size, with room for the wind where it moves.
    fn cast(&self, i: usize, share: f64, moving: bool) -> Cast {
        let world = self.world(i);
        let [mut low, mut high] = MESH_BOX;
        if moving {
            let bend = (0.06 * WIND[2] * (1.0 + 1.22 * WIND[3])).min(0.9) * SWAY;
            let along = [WIND[0], 0.0, WIND[1]];
            let local = self.instances[i].local;
            let scale = dot(self.terrain[0], self.terrain[0]);
            let in_terrain: V3 = core::array::from_fn(|k| dot(self.terrain[k], along) / scale);
            let up = dot(local[1], local[1]).sqrt();
            let off: V3 = core::array::from_fn(|k| (dot(local[k], in_terrain) / up).abs() * bend * HEIGHT);
            for k in 0..3 {
                low[k] -= off[k];
                high[k] += off[k];
            }
            low[1] -= 0.5 * dot(off, off) / HEIGHT;
        }
        let (mut least, mut most) = ([f64::MAX; 3], [f64::MIN; 3]);
        for corner in 0..8 {
            let p: V3 = core::array::from_fn(|k| if corner >> k & 1 == 0 { low[k] } else { high[k] } * share);
            let p = of_axes(&world, p);
            for k in 0..3 {
                least[k] = least[k].min(p[k] + world[3][k]);
                most[k] = most[k].max(p[k] + world[3][k]);
            }
        }
        Cast { instance: i, moving, low: least, high: most }
    }

    /// Every instance that casts this frame.
    fn casts(&self) -> Vec<Cast> {
        let each = (0..INSTANCES).filter_map(|i| {
            let moving = between(self.world(i)[3], self.still) < self.within;
            let share = self.share(i, if moving { self.eye } else { self.still });
            (share > 0.0).then(|| self.cast(i, share, moving))
        });
        each.collect()
    }

    /// The square a box has in a map: of the sun's in metres, of the spot light's in clip space.
    fn square(&self, map: usize, cast: &Cast) -> [f64; 4] {
        let mut out = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
        for corner in 0..8 {
            let p: V3 = core::array::from_fn(|k| if corner >> k & 1 == 0 { cast.low[k] } else { cast.high[k] });
            let at = if map == SPOT {
                // 45 degrees to each side, down
                let down = self.lamp[1] - p[1];
                assert!(down > 0.0, "nothing stands over the lamp");
                [(p[0] - self.lamp[0]) / down, (p[2] - self.lamp[2]) / down]
            } else {
                [dot(self.sun[0], p), dot(self.sun[1], p)]
            };
            for k in 0..2 {
                out[k] = out[k].min(at[k]);
                out[k + 2] = out[k + 2].max(at[k]);
            }
        }
        out
    }

    /// The sun's window over level `at`: its middle page.
    fn origin(&self, at: usize) -> [i64; 2] {
        let wide = f64::from(SUN[at] as i32 - 6).exp2();
        [0, 1].map(|k| (dot(self.sun[k], self.still) / wide + 0.5).floor() as i64)
    }

    /// The pages of every map, by entry: the map and the square. All of them.
    fn pages(&self) -> Vec<(usize, usize, [f64; 4])> {
        let mut out = Vec::new();
        for at in 0..SUN.len() {
            let (wide, origin) = (f64::from(SUN[at] as i32 - 6).exp2(), self.origin(at));
            for y in origin[1] - WINDOW / 2..origin[1] + WINDOW / 2 {
                for x in origin[0] - WINDOW / 2..origin[0] + WINDOW / 2 {
                    let entry = at * PLACES + (y & 127) as usize * 128 + (x & 127) as usize;
                    let [x, y] = [x as f64 * wide, y as f64 * wide];
                    out.push((at, entry, [x, y, x + wide, y + wide]));
                }
            }
        }
        let mut entry = SPOT_TABLE;
        for mip in 0..MIPS {
            let (pages, step) = (128 >> mip, 2.0 / f64::from(128 >> mip));
            for at in 0..pages * pages {
                let [x, y] = [at % pages, at / pages].map(|v| f64::from(v) * step - 1.0);
                out.push((SPOT, entry, [x, y, x + step, y + step]));
                entry += 1;
            }
        }
        assert_eq!((entry, out.len()), (ENTRIES, ENTRIES));
        out
    }

    /// The pages each of `casts` stands over, cut one by one: a pair of an instance and an entry; and the pairs too near
    /// a page's edge, or a texel's size, for two roundings to agree on.
    fn cut(&self, casts: &[Cast]) -> [BTreeSet<(usize, usize)>; 2] {
        let pages = self.pages();
        let mut out = [BTreeSet::new(), BTreeSet::new()];
        for cast in casts {
            let squares = [0, 1, 2, SPOT].map(|map| (map, self.square(map, cast)));
            for &(map, entry, page) in &pages {
                let square = squares.iter().find(|(of, _)| *of == map).unwrap().1;
                let wide = page[2] - page[0];
                let over = (square[2].min(page[2]) - square[0].max(page[0])).min(square[3].min(page[3]) - square[1].max(page[1]));
                let size = (square[2] - square[0]).max(square[3] - square[1]) - wide / 128.0;
                let near = 2e-5;
                let pair = (cast.instance, entry);
                if over > near && size > near {
                    out[0].insert(pair);
                } else if over > -near && size > -near {
                    out[1].insert(pair);
                }
            }
        }
        out
    }

    fn frame(&self) -> Vec<u32> {
        let mut words = vec![0f64; FRAME_WORDS + 2 * 24];
        words[..3].copy_from_slice(&self.eye);
        words[3] = 12.5;
        words[8..12].copy_from_slice(&WIND);
        words[16] = 0.2;
        words[20..23].copy_from_slice(&self.still);
        words[23..26].copy_from_slice(&self.stood);
        let record = FRAME_WORDS + 24;
        for (at, value) in self.terrain.iter().flatten().enumerate() {
            words[record + at] = *value;
        }
        words[record + 19..record + 23].copy_from_slice(&[DISTANCE, SWAY, DENSITY, HEIGHT]);
        words.into_iter().map(|v| (v as f32).to_bits()).collect()
    }

    fn slots(&self) -> Vec<u32> {
        let mut words = vec![0; (FIRST + INSTANCES) * 16];
        for (i, instance) in self.instances.iter().enumerate() {
            let out = &mut words[(FIRST + i) * 16..][..16];
            for (at, axis) in instance.local.iter().enumerate() {
                (0..3).for_each(|k| out[at * 4 + k] = (axis[k] as f32).to_bits());
            }
            out[3] = (instance.random as f32).to_bits();
            out[11] = 1;
        }
        words
    }

    fn work(&self) -> Vec<u32> {
        let float = |v: f64| (v as f32).to_bits();
        let mut words = vec![2, SUN.len() as u32, 1, BASE];
        words.extend([self.lamp[0], self.lamp[1], self.lamp[2], 30.0].map(float));
        words.extend([SPOT as u32, 1, 0, 0]);
        words.resize(4 + 96 * 8, 0);
        // an entry of another row's before it, of one workgroup
        words.extend([0, 1, 1, 0]);
        words.resize(4 + 96 * 8 + 16, 0);
        words.extend([1, FIRST as u32, INSTANCES as u32, self.flags]);
        words.extend([self.within, self.within_before].map(float));
        words.extend(BINS.map(|bin| BASE + bin));
        for corner in MESH_BOX {
            words.extend(corner.map(float));
            words.push(0);
        }
        words
    }

    fn maps(&self) -> Vec<u32> {
        let mut words = vec![0; MAPS * MAP];
        let float = |v: f64| (v as f32).to_bits();
        for at in 0..SUN.len() {
            let map = &mut words[at * MAP..][..MAP];
            for column in 0..3 {
                (0..3).for_each(|row| map[column * 4 + row] = float(self.sun[row][column]));
            }
            map[15] = float(1.0);
            map[16..20].copy_from_slice(&[0, SUN[at], (at * PLACES) as u32, 1]);
            let origin = self.origin(at);
            (map[20], map[21]) = (origin[0] as i32 as u32, origin[1] as i32 as u32);
        }
        let map = &mut words[SPOT * MAP..][..MAP];
        // x and z over the way down; a depth that falls from 1, in range
        for (at, value) in [(0, 1.0), (9, 1.0), (7, -1.0), (12, -self.lamp[0]), (13, -self.lamp[2]), (14, 0.05), (15, self.lamp[1])] {
            map[at] = float(value);
        }
        map[16..20].copy_from_slice(&[1, 0, SPOT_TABLE as u32, 1]);
        words
    }

    /// A kernel over every page of `table`, a word each, every one of them in both lists or in neither: what it leaves.
    fn run(&self, entry: &str, table: u32, room: u32) -> Run {
        let rules = kernel_parts(KERNELS[0], KERNELS[1], "CULL");
        let own = if entry == "mark" { MARK } else { CULL };
        let text = [rules[0], rules[6], RECORDS, SHARED, own].concat();
        let fresh = Evaluator::new(&text);
        let mut run = Run { table: vec![[table, 0]; ENTRIES], counters: vec![0; 12], lists: vec![0; 80], pairs: vec![0; room as usize * 4], bins: vec![0; 64] };
        run.lists[3 * 8] = 1;
        run.lists[4 * 8] = 1;
        run.lists[5 * 8 + 4] = room;
        run.lists[5 * 8 + 6] = 0;
        let flat = run.table.concat();
        let mut module = fresh.again();
        module.bind("work", self.work());
        module.bind("detail_frame", self.frame());
        module.bind("detail_slots", self.slots());
        module.bind("maps", self.maps());
        module.bind("pageTable", flat);
        if entry == "mark" {
            module.bind("counters", run.counters.clone());
        } else {
            module.bind("lists", run.lists.clone());
            module.bind("flatPairs", run.pairs.clone());
            module.bind("bins", run.bins.clone());
        }
        for lane in 0..64 {
            module.call(entry, &[1, 0, 0, lane]);
        }
        let held = |name: &str| module.held(name).into_iter().map(word).collect::<Vec<_>>();
        run.table = held("pageTable").chunks(2).map(|entry| [entry[0], entry[1]]).collect();
        if entry == "mark" {
            run.counters = held("counters");
        } else {
            (run.lists, run.pairs, run.bins) = (held("lists"), held("flatPairs"), held("bins"));
        }
        run
    }
}

struct Run {
    table: Vec<[u32; 2]>,
    counters: Vec<u32>,
    lists: Vec<u32>,
    pairs: Vec<u32>,
    bins: Vec<u32>,
}

impl Run {
    /// The pairs made: of a pool, an instance and an entry.
    fn made(&self, pool: u32) -> BTreeSet<(usize, usize)> {
        let count = self.lists[5 * 8].min(self.lists[5 * 8 + 4]) as usize;
        let pairs = self.pairs.chunks(4).take(count).filter(|pair| pair[3] & 1 == pool);
        let made: Vec<_> = pairs
            .map(|pair| {
                assert_eq!(pair[0], BASE + BINS[pool as usize], "the caster's row is its draw's");
                let map = if pair[1] as usize >= SPOT_TABLE { SPOT } else { pair[1] as usize / PLACES };
                assert_eq!(pair[2] as usize, map, "the map the entry is of");
                ((pair[3] >> 1) as usize - FIRST, pair[1] as usize)
            })
            .collect();
        let set: BTreeSet<_> = made.iter().copied().collect();
        assert_eq!(set.len(), made.len(), "no pair twice");
        set
    }

    fn with(&self, bit: u32) -> BTreeSet<usize> {
        (0..ENTRIES).filter(|&at| self.table[at][0] & bit != 0).collect()
    }
}

/// `made` is `wanted`, but for what two roundings may say either way.
fn same<T: Ord + Copy + core::fmt::Debug>(made: &BTreeSet<T>, wanted: &BTreeSet<T>, either: &BTreeSet<T>) {
    let missed: Vec<_> = wanted.difference(made).collect();
    let more: Vec<_> = made.difference(wanted).filter(|pair| !either.contains(pair)).collect();
    assert!(missed.is_empty() && more.is_empty(), "missed {missed:?}, and {more:?} are too many");
}

fn entries(pairs: &BTreeSet<(usize, usize)>) -> BTreeSet<usize> {
    pairs.iter().map(|&(_, entry)| entry).collect()
}

fn split(casts: Vec<Cast>) -> [Vec<Cast>; 2] {
    let (moving, still) = casts.into_iter().partition(|cast| cast.moving);
    [still, moving]
}

#[test]
fn the_pairs_are_those_of_every_instance_cut_against_every_page() {
    // as far as 15 m instances move, and as far as the thinning shows
    for within in [15.0, 34.0] {
        let scene = Scene { within, ..Scene::new() };
        let casts = split(scene.casts());
        let [still, moving] = [0, 1].map(|pool| casts[pool].len());
        assert!(moving > 10 && still + moving < INSTANCES - 4, "{still} and {moving}: some are thinned or past the end");
        let run = scene.run("cull", ALLOCATED | RENDERED | VALID, 8_192);
        let (mut total, mut both, mut left_out) = (0, 0, 0);
        for (pool, casts) in casts.iter().enumerate() {
            let [wanted, either] = scene.cut(casts);
            let made = run.made(pool as u32);
            // (the light stands by the camera: those that move are under it)
            assert_eq!(wanted.iter().any(|pair| pair.1 >= SPOT_TABLE), pool == 1);
            // (a texel of the coarsest level is two metres, and of the one before it one)
            let at = |level: usize| wanted.iter().filter(|pair| pair.1 / PLACES == level).map(|pair| pair.0).collect::<BTreeSet<_>>().len();
            left_out += casts.len() - at(1);
            both += at(1);
            assert_eq!(at(2), 0);
            same(&made, &wanted, &either);
            assert_eq!(run.bins[BINS[pool] as usize * 8] as usize, made.len(), "its bin counts them");
            total += made.len();
        }
        assert!(total > 100 && both > 0 && left_out > 0, "{total} pairs; {both} instances over a metre, {left_out} under");
        assert_eq!(run.lists[5 * 8..5 * 8 + 6], [total as u32, 0, 0, 0, 8_192, 0], "counted, and none dropped");
    }
}

/// What a page holds is what was drawn into it: of the kept ones the frame draws, and the ones it composes.
#[test]
fn a_page_that_is_not_drawn_gets_no_pair() {
    let scene = Scene::new();
    let run = scene.run("cull", ALLOCATED | VALID, 8_192);
    assert!(run.made(0).is_empty() && !run.made(1).is_empty(), "a kept page that is not drawn again");
    let waits = Scene { flags: MARKS, ..scene };
    let run = waits.run("cull", ALLOCATED | RENDERED | VALID, 8_192);
    assert_eq!(run.lists[5 * 8], 0, "a row whose pipeline or texture is not there");
}

#[test]
fn a_kept_page_whose_pairs_had_no_room_is_not_read_and_the_pairs_are_counted() {
    let scene = Scene { within: 0.0, ..Scene::new() };
    let all = scene.run("cull", ALLOCATED | RENDERED | VALID, 8_192);
    let run = scene.run("cull", ALLOCATED | RENDERED | VALID, 50);
    // (a page that lacks one is asked for no more: some of the rest are not counted)
    assert!(run.lists[5 * 8] > 50 && run.lists[5 * 8] <= all.lists[5 * 8]);
    assert_eq!(run.lists[5 * 8 + 5], run.lists[5 * 8] - 50);
    let [all, made] = [all.made(0), run.made(0)];
    let lacking = entries(&all.difference(&made).copied().collect());
    let unread: BTreeSet<_> = (0..ENTRIES).filter(|&at| run.table[at][0] & VALID == 0).collect();
    assert_eq!(unread, lacking);
}

#[test]
fn the_pages_a_moving_instance_marks_are_the_pages_it_is_drawn_into() {
    let scene = Scene::new();
    let run = scene.run("mark", ALLOCATED | VALID, 0);
    let drawn = scene.run("cull", ALLOCATED | RENDERED | VALID, 8_192);
    let [_, moving] = split(scene.casts());
    let [wanted, either] = scene.cut(&moving).map(|pairs| entries(&pairs));
    same(&run.with(MOVER), &wanted, &either);
    assert!(entries(&drawn.made(1)).is_subset(&run.with(MOVER)));
    // while the camera and the wind's reach stay, no kept page is drawn again
    assert_eq!((run.with(VALID).len(), run.counters[5]), (ENTRIES, 0));
}

#[test]
fn a_new_row_has_the_pages_of_its_still_instances_drawn_again_and_no_others() {
    let new = Scene { flags: READY | MARKS | NEW, ..Scene::new() };
    let run = new.run("mark", ALLOCATED | VALID, 0);
    let [still, _] = split(new.casts());
    let [wanted, either] = new.cut(&still).map(|pairs| entries(&pairs));
    let again: BTreeSet<_> = (0..ENTRIES).filter(|&at| run.table[at][0] & VALID == 0).collect();
    same(&again, &wanted, &either);
    assert_eq!(run.counters[5] as usize, again.len(), "each counted once");
    let waits = Scene { flags: MARKS | NEW, ..new };
    assert_eq!(waits.run("mark", ALLOCATED | VALID, 0).with(VALID).len(), ENTRIES, "not before it can be drawn");
}

#[test]
fn a_step_of_the_place_draws_again_the_pages_of_the_instances_it_changes() {
    let now = Scene::new();
    // the camera came a step nearer; and, apart from it, the wind rose where none was
    for before in [Scene { stood: [-2.8, 2.0, 1.5], ..now.clone() }, Scene { within_before: 0.0, ..now.clone() }] {
        let run = before.run("mark", ALLOCATED | VALID, 0);
        let was = Scene { still: before.stood, within: before.within_before, ..before.clone() };
        let share = |scene: &Scene, i: usize| {
            let moving = between(scene.world(i)[3], scene.still) < scene.within;
            if moving { 0.0 } else { scene.share(i, scene.still) }
        };
        let changed = (0..INSTANCES).map(|i| (i, share(&now, i), share(&was, i))).filter(|(_, now, was)| (now - was).abs() > 1e-9);
        let boxes: Vec<_> = changed.flat_map(|(i, now, was)| [(i, now), (i, was)]).filter(|(_, share)| *share > 0.0).map(|(i, share)| now.cast(i, share, false)).collect();
        assert!(!boxes.is_empty() && boxes.len() < 2 * INSTANCES / 3, "{} boxes", boxes.len());
        // (the level's window follows the place too: both are cut against this frame's pages)
        let [wanted, either] = before.cut(&boxes).map(|pairs| entries(&pairs));
        let again: BTreeSet<_> = (0..ENTRIES).filter(|&at| run.table[at][0] & VALID == 0).collect();
        same(&again, &wanted, &either);
    }
}

/// More pages with movers in them than a frame composes, a field of grass under a wide view: those left over are counted
/// with the pages that were not given, so that the shadows are drawn coarser until all of them fit.
#[test]
fn a_page_that_is_not_composed_is_counted() {
    let mut module = Evaluator::new(&kernel_text(KERNELS[0], KERNELS[1], "COMPOSE"));
    let (asked, room) = (5, 3);
    let mut lists = vec![0; 80];
    (lists[2 * 8], lists[2 * 8 + 4]) = (asked, 64);
    (lists[4 * 8 + 4], lists[4 * 8 + 6]) = (room, 8);
    module.bind("lists", lists);
    module.bind("items", (0..16).flat_map(|at| [at, 0]).collect());
    module.bind("pageTable", vec![ALLOCATED | VALID | MOVER; 16].into_iter().flat_map(|still| [still, u32::MAX]).collect());
    module.bind("counters", vec![0; 12]);
    for lane in 0..8 {
        module.call("main", &[lane, 0, 0, 1, 1, 1]);
    }
    let counters: Vec<u32> = module.held("counters").into_iter().map(word).collect();
    let table: Vec<u32> = module.held("pageTable").into_iter().map(word).collect();
    assert_eq!(table.chunks(2).filter(|entry| entry[1] != u32::MAX).count(), room as usize);
    assert_eq!(counters[7], asked - room, "{counters:?}");
}

/// The box an instance is cut by holds every vertex of it that is drawn.
#[test]
fn the_box_holds_what_the_wind_makes_of_the_mesh() {
    let text = [kernel_parts(KERNELS[0], KERNELS[1], "CULL")[0], kernel_parts(KERNELS[0], KERNELS[1], "CULL")[6], RECORDS, SHARED, MARK].concat()
        + "
// What is outside the box of instance `i` of the vertex `p` as it is drawn: 0 or less inside it.
fn outside(i: u32, p: vec3f, time: f32, strength: f32, moving: u32) -> f32 {
    let instance = detail_instance(i);
    var wind = detail_vec4(DETAIL_FRAME_WIND);
    var placed = detail_still(p, instance);
    if (moving != 0u) {
        placed = detail_place(p, instance, vec4f(detail_vec3(DETAIL_FRAME_EYE), time), wind, 0.2, vec2f(0.0));
    }
    let at = detail_through(instance.world, vec4f(placed.xyz, 1.0)).xyz;
    let b = box_of(1u, instance, placed.w, moving != 0u);
    let out = max(b.low - at, at - b.high);
    return max(out.x, max(out.y, out.z));
}
";
    let scene = Scene::new();
    let fresh = Evaluator::new(&text);
    let mut random = Random(3);
    let (mut reach, mut drawn) = (f32::MIN, 0);
    for i in 0..INSTANCES {
        let mut module = fresh.again();
        module.bind("detail_frame", scene.frame());
        module.bind("detail_slots", scene.slots());
        module.bind("work", scene.work());
        for round in 0..6u32 {
            let p: V3 = core::array::from_fn(|k| MESH_BOX[0][k] + (MESH_BOX[1][k] - MESH_BOX[0][k]) * if k == 1 && round < 3 { 1.0 } else { random.next().round() });
            let mut words = vec![(FIRST + i) as u32];
            words.extend(p.map(|v| (v as f32).to_bits()));
            words.extend([(random.next() * 100.0) as f32, 3.0].map(f32::to_bits));
            words.push(u32::from(round != 5));
            let out = f32::from_bits(word(module.call("outside", &words)[0]));
            assert!(out <= 1e-5, "instance {i}, {p:?}: {out} m outside");
            (reach, drawn) = (reach.max(out), drawn + 1);
        }
    }
    assert!(drawn == 6 * INSTANCES && reach > -0.05, "the box is as tight as 5 cm somewhere: {reach}");
}
