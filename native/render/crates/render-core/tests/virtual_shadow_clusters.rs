//! The casters the virtual shadow maps draw by their clusters (CM4, task D8b3a, the review's K78;
//! `passes/virtual_shadows/clusters.rs`): their rows, the kernels that cut them to the pages and the draws of what is
//! cut, on the null device through the engine's own table; the constants the shaders state; and the cut itself against
//! one found cluster by cluster, with no hierarchy, and against the error measured across the page.

mod clusters_frame_host;
mod clusters_host;
mod gbuffer_host;
mod kinds_host;

use clusters_frame_host::{World, AT};
use render_abi::tables::{frame_flags, tier_flags};
use render_abi::{drawable_flags, VirtualShadows as Record, WireRecord};
use render_core::clusters::layout::*;
use render_core::kernels::vsm::layout::{bin, caster, caster_flags};
use render_core::passes::kinds::{BuiltIn, VirtualShadows};
use render_device::BufferId;
use render_null::{DrawLog, MadeKind};

const ROW: usize = caster::WORDS as usize;
const BIN: usize = bin::WORDS as usize;
const PAGES: &str = "virtualShadows/compute/pages";
const STILL: &str = "virtualShadows/raster/still";
const FRAMES: usize = 60;
const CASTS: u16 = drawable_flags::VISIBLE | drawable_flags::CLUSTERED | drawable_flags::CAST_SHADOW;

/// `clusters_frame_host`'s World with the maps on, and what the device holds of their rows and bins.
struct Stand {
    world: World,
    kinds: BuiltIn,
    casters: (Option<BufferId>, Vec<u32>),
    bins: (Option<BufferId>, Vec<u32>),
}

impl Stand {
    fn new(records: bool) -> Stand {
        let mut kinds = BuiltIn::default();
        let mut world = if records { World::new(&mut kinds) } else { World::bare(&mut kinds) };
        world.flags(CASTS);
        assert_eq!(world.end(&mut VirtualShadows::paged(&mut kinds)), render_core::Status::Ok);
        world.scene.host.settings.flags |= frame_flags::LIGHTS | frame_flags::CASTER_FEED;
        world.scene.host.settings.tier_flags |= tier_flags::VIRTUAL_SHADOWS;
        let record = Record {
            static_pages: 1024,
            static_pool_width: 4096,
            static_pool_height: 4096,
            composite_pages: 512,
            composite_pool_width: 2048,
            composite_pool_height: 4096,
            pages_per_frame: 256,
            mark_stride: 2,
            slots: 16,
            first_level: 2,
            last_level: 15,
            pairs: 262144,
            ..Record::default()
        };
        world.scene.host.records = record.encode().to_vec();
        world.begin();
        Stand { world, kinds, casters: (None, Vec::new()), bins: (None, Vec::new()) }
    }

    /// The frame begun, planned and drawn; then one is begun.
    fn end(&mut self) -> DrawLog {
        self.world.scene.device.inner.take_log();
        self.world.scene.device.take_writes();
        let status = self.world.end(&mut VirtualShadows::paged(&mut self.kinds));
        assert_eq!(status, render_core::Status::Ok, "{:?}", self.world.scene.host.core.graph.error());
        assert_eq!(self.world.scene.device.inner.refusals(), [], "the device refused nothing");
        let log = self.world.scene.device.inner.take_log();
        for made in log.made_of(MadeKind::Buffer) {
            for (held, name) in [(&mut self.casters, "/vsm.casters"), (&mut self.bins, "/vsm.bins")] {
                if made.label.ends_with(name) {
                    *held = (Some(BufferId(made.id)), Vec::new());
                }
            }
        }
        for (id, at, bytes) in self.world.scene.device.take_writes() {
            for held in [&mut self.casters, &mut self.bins] {
                if held.0 == Some(id) {
                    let (first, words) = (at as usize / 4, bytes.as_chunks::<4>().0);
                    held.1.resize(held.1.len().max(first + words.len()), 0);
                    for (word, bytes) in held.1[first..].iter_mut().zip(words) {
                        *word = u32::from_le_bytes(*bytes);
                    }
                }
            }
        }
        self.world.begin();
        log
    }

    fn settle(&mut self) -> DrawLog {
        for _ in 0..FRAMES {
            self.end();
        }
        self.end()
    }

    /// The rows of the instance's place.
    fn rows(&self) -> Vec<Vec<u32>> {
        let at = AT.map(f32::to_bits);
        let first = caster::WORLD as usize + 12;
        self.casters.1.chunks_exact(ROW).filter(|row| row[first..first + 3] == at).map(<[u32]>::to_vec).collect()
    }
}

/// How often the pages' chain dispatches in a frame.
fn dispatches(log: &DrawLog) -> usize {
    let passes: Vec<_> = log.computes.iter().filter(|pass| pass.label == PAGES).collect();
    assert_eq!(passes.len(), 1, "one pass for the pages' work");
    passes[0].dispatches.len()
}

#[test]
fn a_clustered_caster_is_cut_to_the_pages_and_drawn_from_the_pool() {
    let mut stand = Stand::new(true);
    let log = stand.settle();
    let rows = stand.rows();
    assert_eq!(rows.len(), 1, "one surface: one row");
    let row = &rows[0];
    assert_eq!(
        row[caster::FLAGS as usize],
        caster_flags::LIVE | caster_flags::CASTS | caster_flags::CLUSTERS,
        "it stands, and is drawn by its clusters"
    );
    assert_eq!((row[caster::GEOMETRY as usize], row[caster::MATERIAL as usize]), (0, 0), "its root, its surface");
    let own = &stand.bins.1[row[caster::BIN as usize] as usize * BIN..];
    assert_eq!(
        [bin::INDEX_COUNT, bin::FIRST_INDEX, bin::BASE_VERTEX].map(|word| own[word as usize]),
        [DRAW_VERTICES, 0, 0],
        "an instance a cluster, from vertex 0"
    );
    let still = log.passes.iter().find(|pass| pass.label == STILL).expect("the still pages are drawn");
    let args = u64::from(row[caster::BIN as usize]) * 20;
    // (the quad's arguments are another buffer's)
    let draws: Vec<_> = still.draws[1..].iter().filter(|draw| draw.indirect.is_some_and(|(_, at)| at == args)).collect();
    assert_eq!(draws.len(), 1, "one draw for its bin: {:?}", still.draws);
    assert_eq!(draws[0].index_format, None, "its corners are pulled from the pool");
}

#[test]
fn the_cut_runs_while_a_clustered_caster_stands_and_not_without() {
    let mut stand = Stand::new(true);
    let with = dispatches(&stand.settle());
    stand.world.flags(CASTS & !drawable_flags::CAST_SHADOW);
    stand.end();
    let without = dispatches(&stand.end());
    assert_eq!(with, without + 4, "the sizes, the queue's start, the walk and the cut");
    assert_eq!(stand.rows().len(), 0);
}

#[test]
fn a_clustered_caster_casts_once_its_records_are_in_memory() {
    let mut stand = Stand::new(false);
    stand.settle();
    assert_eq!(stand.rows().len(), 0, "no camera draws it yet, and nothing casts");
    stand.world.hand(&mut stand.kinds);
    for _ in 0..FRAMES {
        stand.end();
        if stand.rows().len() == 1 {
            return;
        }
    }
    panic!("{FRAMES} frames, and it casts nothing");
}

#[test]
fn a_page_that_lacked_clusters_is_drawn_again_when_the_store_changes() {
    let mut stand = Stand::new(true);
    let still = dispatches(&stand.settle());
    let store = render_core::clusters::store_of(&mut stand.kinds);
    assert!(store.evict(stand.world.model, 1), "the finest clusters leave");
    let changed = dispatches(&stand.end());
    assert_eq!(changed, still + 1, "the refresh, in the frame of the change");
    assert_eq!(dispatches(&stand.end()), still, "and in no other");
}

// --- The cut, page by page (K78) -------------------------------------------------------------------------------------

/// The shaders' constants are the clusters' layout's.
#[test]
fn the_kernels_constants_are_the_layouts() {
    let text = include_str!("../../../shaders/virtual_shadows/clusters.wgsl");
    for (name, value) in [
        ("NODE_CHILDREN", NODE_CHILDREN as u32),
        ("CHILD_LEAF", CHILD_LEAF),
        ("CHILD_EMPTY", CHILD_EMPTY),
        ("GROUP_RESIDENT", GROUP_RESIDENT),
        ("WALK_STACK", WALK_STACK as u32),
        ("NONE", NONE),
        ("SURFACE_SHIFT", SURFACE_SHIFT),
        ("SURFACE_MASK", SURFACE_MASK),
        ("FINER_RESIDENT", FINER_RESIDENT),
        ("COUNTED_MARKS", COUNTED_MARKS as u32),
        ("MARKS_PER_32", MARKS_PER_32 as u32),
        ("MARK_WANTED", MARK_WANTED as u32),
        ("MARK_DRAWN", MARK_DRAWN as u32),
    ] {
        assert!(text.contains(&format!("const {name}: u32 = {value}u;")), "{name} is {value}");
    }
}

/// A piece of a strip 64 m long along x: a cluster, the metres it covers, its error, and what it is simplified into.
#[derive(Clone, Copy, Debug)]
struct Piece {
    level: usize,
    from: f32,
    to: f32,
    sphere: [f32; 4],
    error: f32,
    parent: Option<usize>,
}

const FINEST: usize = 64;
const LEVELS: usize = 7;
const NEAR: f64 = 0.05;
const PAGE_TEXELS: f64 = 128.0;

/// Clusters a metre long at the finest level, two of a level simplified into one of the next.
fn pieces() -> Vec<Piece> {
    let (mut out, mut first) = (Vec::new(), 0);
    for level in 0..LEVELS {
        let (count, size) = (FINEST >> level, (1 << level) as f32);
        for i in 0..count {
            let from = i as f32 * size - FINEST as f32 / 2.0;
            out.push(Piece {
                level,
                from,
                to: from + size,
                sphere: [from + size / 2.0, 0.0, 0.0, size / 2.0 + 0.5],
                error: if level == 0 { 0.0 } else { 0.003 * (1 << (2 * (level - 1))) as f32 },
                parent: (level + 1 < LEVELS).then_some(first + count + i / 2),
            });
        }
        first += count;
    }
    out
}

/// A page as the kernels have it: its map's matrix (columns), whether a sun level's, its texel and mip, and its square.
#[derive(Clone, Copy, Debug)]
struct Page {
    to_light: [[f32; 4]; 4],
    sun: bool,
    texel: f32,
    mip: i32,
    square: [f32; 4],
}

impl Page {
    fn light(&self, p: [f32; 3]) -> [f32; 4] {
        let m = &self.to_light;
        std::array::from_fn(|k| m[0][k] * p[0] + m[1][k] * p[1] + m[2][k] * p[2] + m[3][k])
    }

    /// `vsmErrorTexels` (`render/vsm/rules.ts`, whose own test runs the rule the kernels compile).
    fn error_texels(&self, sphere: [f32; 4], error: f32) -> f32 {
        if self.sun {
            return error / self.texel;
        }
        let m = &self.to_light;
        let p = self.light([sphere[0], sphere[1], sphere[2]]);
        let scale2 = m[0][0] * m[0][0] + m[1][0] * m[1][0] + m[2][0] * m[2][0];
        let beside2 = (p[0] * p[0] + p[1] * p[1]) / scale2;
        let far2 = p[3] * p[3] + beside2;
        let tangent2 = far2 - sphere[3] * sphere[3];
        let mut cosine = 1.0 / (1.0 + 2.0 / scale2).sqrt();
        if tangent2 > 0.0 {
            cosine = cosine.max((p[3] * tangent2.sqrt() - beside2.sqrt() * sphere[3]) / far2);
        }
        error / (self.texel * (self.mip as f32).exp2() * (p[3] - sphere[3]).max(NEAR as f32) * cosine)
    }

    /// The same by angles, in f64: how far an error of the sphere may be off, from the light's geometry.
    fn off_by(&self, sphere: [f32; 4], error: f32) -> f64 {
        let error = f64::from(error);
        if self.sun {
            return error / f64::from(self.texel);
        }
        let half = (f64::from(self.texel) * 16384.0 / 2.0).atan();
        let p = self.light([sphere[0], sphere[1], sphere[2]]).map(f64::from);
        let (beside, radius) = (p[0].hypot(p[1]) * half.tan(), f64::from(sphere[3]));
        let far = p[3].hypot(beside);
        let corner = (2.0f64.sqrt() * half.tan()).atan();
        let widest = if far <= radius { corner } else { (beside.atan2(p[3]) + (radius / far).asin()).min(corner) };
        let texel = f64::from(self.texel) * f64::from(1 << self.mip);
        error / (texel * (p[3] - radius).max(NEAR) * widest.cos())
    }

    /// Where the page has a point, in its texels; none beside it.
    fn texel_of(&self, p: [f64; 3]) -> Option<[f64; 2]> {
        let m = self.to_light.map(|column| column.map(f64::from));
        let at: [f64; 4] = std::array::from_fn(|k| m[0][k] * p[0] + m[1][k] * p[1] + m[2][k] * p[2] + m[3][k]);
        let w = if self.sun { 1.0 } else { at[3] };
        let s = self.square.map(f64::from);
        let on = [0, 1].map(|k| (at[k] / w - s[k]) / (s[k + 2] - s[k]));
        (w >= NEAR && on.iter().all(|on| (0.0..=1.0).contains(on))).then(|| on.map(|on| on * PAGE_TEXELS))
    }

    /// Whether a box may reach over it: not all of it past one side.
    fn over(&self, lo: [f32; 3], hi: [f32; 3]) -> bool {
        let corners: Vec<[f32; 4]> =
            (0..8).map(|c| self.light(std::array::from_fn(|k| if c >> k & 1 == 0 { lo[k] } else { hi[k] }))).collect();
        let w = |at: &[f32; 4]| if self.sun { 1.0 } else { at[3] };
        let s = self.square;
        let past: [&dyn Fn(&[f32; 4]) -> bool; 5] = [
            &|at| at[0] <= s[0] * w(at),
            &|at| at[1] <= s[1] * w(at),
            &|at| at[0] >= s[2] * w(at),
            &|at| at[1] >= s[3] * w(at),
            &|at| w(at) < NEAR as f32,
        ];
        !past.iter().any(|past| corners.iter().all(past))
    }
}

/// The number `clusters.wgsl` calls `name`.
fn shared_constant(name: &str) -> f32 {
    let text = include_str!("../../../shaders/virtual_shadows/clusters.wgsl");
    let value = text.split(&format!("const {name}: f32 = ")).nth(1).and_then(|rest| rest.split(';').next());
    value.expect(name).parse().expect(name)
}

/// `clusters_walk.wgsl` and `clusters_cut.wgsl` for one page: a group is the two clusters simplified into one, reached
/// where that one stands off; a cluster is drawn where it does not, or where nothing finer is in memory.
fn cut(pieces: &[Piece], page: &Page, resident: impl Fn(usize) -> bool) -> Vec<usize> {
    let texels_off = shared_constant("TEXELS_OFF");
    let stands_off = |sphere: [f32; 4], error: f32| page.error_texels(sphere, error) >= texels_off;
    let mut drawn = Vec::new();
    for first in (0..pieces.len()).step_by(2) {
        let group = first..(first + 2).min(pieces.len());
        let over = |i: usize| page.over([pieces[i].from, -0.25, -0.25], [pieces[i].to, 0.25, 0.25]);
        // (the coarsest clusters' group has the terminal error)
        let reached = pieces[first].parent.is_none_or(|parent| stands_off(pieces[parent].sphere, pieces[parent].error));
        if !resident(pieces[first].level) || !reached || !group.clone().any(over) {
            continue;
        }
        for i in group {
            let piece = &pieces[i];
            let finer = piece.level > 0 && resident(piece.level - 1);
            if !(finer && stands_off(piece.sphere, piece.error)) && over(i) {
                drawn.push(i);
            }
        }
    }
    drawn
}

/// Pages of a sun's levels and of a lamp's mips, turned, near and far, with the strip over some of them.
fn pages() -> Vec<Page> {
    let mut pages = Vec::new();
    let (sin, cos) = 0.5f32.sin_cos();
    for level in 5..17 {
        // `pageMath.ts`: a texel of 2^(level - 13) metres
        let texel = (level as f32 - 13.0).exp2();
        let width = texel * PAGE_TEXELS as f32;
        for (x, y) in [(0, 0), (-1, 0), (2, -1), (0, -1)] {
            let low = [x as f32 * width, y as f32 * width];
            pages.push(Page {
                to_light: [[cos, sin, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [-sin, cos, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0]],
                sun: true,
                texel,
                mip: 0,
                square: [low[0], low[1], low[0] + width, low[1] + width],
            });
        }
    }
    for (eye, tangent) in [([3.0f32, 4.0, 0.3], 1.0f32), ([-20.0, 1.5, 0.2], 0.7), ([0.0, 50.0, 2.0], 0.8)] {
        // the light looks down: right is x, up is z
        let f = 1.0 / tangent;
        let to_light =
            [[f, 0.0, 0.0, 0.0], [0.0, 0.0, 0.0, -1.0], [0.0, f, 0.0, 0.0], [-f * eye[0], -f * eye[2], 0.0, eye[1]]];
        for mip in 0..8 {
            let count = 128 >> mip;
            let step = 2.0 / count as f32;
            for place in [[0, 0], [count / 2, count / 2], [count / 3, count / 2], [count - 1, count / 2 - 1]] {
                let low = place.map(|at: i32| at.clamp(0, count - 1) as f32 * step - 1.0);
                let square = [low[0], low[1], low[0] + step, low[1] + step];
                pages.push(Page { to_light, sun: false, texel: 2.0 * tangent / 16384.0, mip, square });
            }
        }
    }
    pages
}

#[test]
fn a_pages_cut_is_the_one_found_cluster_by_cluster() {
    let pieces = pieces();
    let mut levels = [0; LEVELS];
    for page in pages() {
        let off = |i: usize| page.off_by(pieces[i].sphere, pieces[i].error);
        if (0..pieces.len()).any(|i| (off(i) - 1.0).abs() < 1e-4) {
            continue; // (on the threshold to f32's places, where the two may part)
        }
        let brute: Vec<usize> = (0..pieces.len())
            .filter(|&i| {
                let piece = &pieces[i];
                let coarser = piece.parent.is_none_or(|parent| off(parent) >= 1.0);
                off(i) < 1.0 && coarser && page.over([piece.from, -0.25, -0.25], [piece.to, 0.25, 0.25])
            })
            .collect();
        assert_eq!(cut(&pieces, &page, |_| true), brute, "{page:?}");
        brute.iter().for_each(|&i| levels[pieces[i].level] += 1);
    }
    assert!(levels.iter().all(|&count| count > 0), "clusters of every level are drawn: {levels:?}");
}

/// K78: the errors of what a page draws, measured across the page by moving points of the clusters.
#[test]
fn no_pair_of_a_page_stands_off_by_more_than_a_texel() {
    let pieces = pieces();
    let (mut coarse, mut most) = (0, 0.0f64);
    for page in pages() {
        let drawn = cut(&pieces, &page, |_| true);
        // no crack and nothing twice, where the page has the strip
        let mut along: Vec<(f32, f32)> = drawn.iter().map(|&i| (pieces[i].from, pieces[i].to)).collect();
        along.sort_by(|a, b| a.0.total_cmp(&b.0));
        assert!(along.windows(2).all(|pair| pair[1].0 >= pair[0].1), "drawn twice in {page:?}: {along:?}");
        for step in 0..=6400 {
            let x = step as f32 / 100.0 - 32.0;
            if page.texel_of([x.into(), 0.0, 0.0]).is_some() {
                assert!(along.iter().any(|&(from, to)| from <= x && x <= to), "a hole at {x} in {page:?}");
            }
        }
        for &i in &drawn {
            let ([x, y, z, radius], error) = (pieces[i].sphere.map(f64::from), f64::from(pieces[i].error));
            coarse += usize::from(error > 0.0);
            for n in 0..2000 {
                let up = 1.0 - (2.0 * n as f64 + 1.0) / 2000.0;
                let (sin, cos) = (n as f64 * 2.399_963_229_728_653).sin_cos();
                let reach = radius * f64::from(1 + n % 4) / 4.0;
                let round = (1.0 - up * up).sqrt() * reach;
                let at = [x + round * cos, y + up * reach, z + round * sin];
                let Some(was) = page.texel_of(at) else { continue };
                for axis in 0..3 {
                    const SHORT: f64 = 1e-6;
                    let mut to = at;
                    to[axis] += SHORT;
                    let Some(is) = page.texel_of(to) else { continue };
                    let off = (is[0] - was[0]).hypot(is[1] - was[1]) / SHORT * error;
                    assert!(off <= 1.0 + 1e-6, "{off} texels, cluster {i} in {page:?}");
                    most = most.max(off);
                }
            }
        }
    }
    assert!(coarse > 100, "simplified clusters are drawn: {coarse}");
    assert!(most > 0.5, "and as coarse as the page allows: {most}");
}

/// Without its finer levels in memory a page draws the finest there is, whole.
#[test]
fn a_page_whose_finer_clusters_are_not_in_memory_has_the_next_ones() {
    let pieces = pieces();
    for page in pages() {
        let there = cut(&pieces, &page, |level| level >= 3);
        let all = cut(&pieces, &page, |_| true);
        // (a coarse box may reach where no finer one does)
        assert!(all.is_empty() || !there.is_empty(), "{page:?}");
        assert!(there.iter().all(|&i| pieces[i].level >= 3), "{page:?}");
    }
}
