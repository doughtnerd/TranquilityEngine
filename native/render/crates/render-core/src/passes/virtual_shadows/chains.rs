//! The kernels as three chains (`kernels::vsm`; `render/vsm/shadows.ts`' `encodeFrame`, `markView` and `encodeView`):
//!
//! | Chain | Kernels | Runs |
//! |---|---|---|
//! | [`marking`] | `MARK`, `MARK_FROXELS` | a view each: what its pixels, and its fog's columns, ask for |
//! | [`pages`] | `FRAME_ENTRIES` to `FINISH` | once a frame, for all the views together |
//! | [`min_max`] | `MIN_MAX`, `PROJECT` | after the pages are drawn, when something made their pools: once a frame, then a view each |
//!
//! **The pages' work is the frame's, not a view's** (ruling R112). The TypeScript runs it once a camera, each camera
//! allocating what it asked for alone; here every view has marked before, so a page two of them see is allocated, culled
//! and drawn once, and the budgets (`pages_per_frame`, the composite pages, the pairs) are the frame's, as Unreal's are.
//!
//! **A tier is chains of its own names.** The page table is as long at every tier and the graph keeps a buffer by its
//! name, its maker and its size, so under one name a table of the medium tier's pages would be the high tier's.

use crate::graph::spec::{
    Bind, Binding, ChainSpec, Create, Dispatch, Made, PassSpec, Place, Readback, Source, Start, Step,
};
use crate::graph::{names, BufferDecl, BufferRange, PassKind, Size, TextureDecl};
use crate::kernels::vsm::{self, layout, TIERS};
use crate::kernels::{Buffer, Tier};
use crate::pipeline::keys::Pass;

use super::clusters;
use super::casters::{BIN_ROWS, CASTER_ROWS, DIRTY_BOXES, MOVER_IDS};
use super::maps::MAPS;
use super::page_math::LOCAL_ENTRIES;
use super::rows::{PARAM_SLOTS, TILES_MOST};
use super::{crowds, details, terrain};

pub const PARAMS: &str = "vsm.params";
pub const MAP_ROWS: &str = "vsm.maps";
pub const LIGHT_ROWS: &str = "vsm.lights";
pub const PAGE_TABLE: &str = "vsm.page_table";
pub const PROJECT: &str = "vsm.project";
/// What a view's projection writes, its sun's mask and its lights' (`masks.rs`).
pub const MASKS: [&str; 2] = ["vsm.mask", "vsm.local_mask"];
/// The textures the pages are drawn into.
pub const POOLS: [&str; 2] = ["vsm.static_pool", "vsm.composite_pool"];
/// The buffers a kernel of another module's asks for pages with and finds them by.
pub const SHARED: [&str; 5] = ["vsm.requests", MAP_ROWS, PAGE_TABLE, "vsm.lists", "vsm.items"];

/// The depth bounds of the still pages.
pub const STILL_BOUNDS: &str = "vsm.static_min_max";

/// Where a slot of `vsm.project` holds how many pages wide the two pools are (`project.ts`' `staticColumns`,
/// `compositeColumns`): all that [`min_max`] reads of it.
pub const POOL_COLUMNS_AT: u64 = 36 * 4;
/// A page's texels a side.
pub const PAGE_TEXELS: u32 = 128;

const KEYS: u8 = Pass::VirtualShadows.id();
const TIER_COUNT: usize = TIERS.len();
/// The bytes of a view's tile masks.
const TILE_MASKS: u64 = TILES_MOST as u64 * 4;

pub const fn same(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut at = 0;
    while at < a.len() {
        if a[at] != b[at] {
            return false;
        }
        at += 1;
    }
    true
}

/// `tier`'s buffer `name`; one it has not does not compile.
const fn buffer(tier: &'static Tier, name: &str) -> &'static Buffer {
    let mut at = 0;
    while !same(tier.buffers[at].name, name) {
        at += 1;
    }
    &tier.buffers[at]
}

const fn creates<const N: usize>(tier: &'static Tier, names: [&str; N]) -> [Create; N] {
    let mut out = [buffer(tier, PARAMS).create([0; 2]); N];
    let mut at = 0;
    while at < N {
        out[at] = buffer(tier, names[at]).create([0; 2]);
        at += 1;
    }
    out
}

const fn starts<const N: usize>(tier: &'static Tier, names: [&str; N]) -> [Start<'static>; N] {
    let mut out = [Start { name: "", words: &[] }; N];
    let mut at = 0;
    while at < N {
        out[at] = Start { name: buffer(tier, names[at]).name, words: buffer(tier, names[at]).start };
        at += 1;
    }
    out
}

/// A spec of one kernel, its key its place in `vsm::KERNELS` plus one.
macro_rules! kernel {
    ($kernel:ident, $at:literal, $dispatch:expr) => {{
        const _: () = assert!(same(vsm::KERNELS[$at].name, vsm::$kernel.name));
        vsm::$kernel.spec(KEYS, 1 + $at, &[Step { entry: vsm::$kernel.entry, dispatch: $dispatch }])
    }};
}

// --- Marking ------------------------------------------------------------------------------------------------------

/// `bindings`, with the tile masks as `bind`, a part of them a repetition: views that share a set of targets share its
/// graph view.
const fn with_masks<const N: usize>(bindings: &'static [Binding], bind: Bind) -> [Binding; N] {
    let mut out = [bindings[0]; N];
    let mut at = 0;
    while at < N {
        let binding = bindings[at];
        out[at] = match binding.source {
            Source::Graph(name) if same(name, "vsm.tile_masks") => {
                Binding::new(binding.binding, binding.source, bind).each(TILE_MASKS, TILE_MASKS)
            }
            _ => binding,
        };
        at += 1;
    }
    out
}

const MARK_BINDINGS: [Binding; vsm::MARK.bindings.len()] = with_masks(vsm::MARK.bindings, Bind::StorageReadWrite);

/// By [`MARK`] and [`MARK_FROXELS`]. A repetition's size is its view's, in pixels, no higher than it has tiles for. The
/// fog's columns are 8 pixels wide or more and 8 make a workgroup, so 64 pixels a workgroup reach all of them; the kernel
/// leaves the columns past the grid's.
const MARKING: &[PassSpec<'static>] = &[
    PassSpec {
        bindings: &MARK_BINDINGS,
        ..kernel!(MARK, 3, Dispatch::Size { divisor: [layout::TILE; 2] })
    },
    kernel!(MARK_FROXELS, 4, Dispatch::Size { divisor: [64; 2] }),
];
pub const MARK: u8 = 0;
pub const MARK_FROXELS: u8 = 1;

const fn marking_creates(tier: &'static Tier) -> [Create; 5] {
    let mut out = creates(tier, [PARAMS, MAP_ROWS, LIGHT_ROWS, "vsm.requests", "vsm.tile_masks"]);
    // a row a slot of the parameters
    out[4].made = Made::Rows { each: BufferDecl::new(TILE_MASKS).persistent(), rows: 0 };
    out
}

const MARKING_CREATES: [[Create; 5]; TIER_COUNT] =
    [marking_creates(&TIERS[0]), marking_creates(&TIERS[1]), marking_creates(&TIERS[2])];

/// The tiers' marking. Its row count 0 is the slots of the parameters.
pub fn marking(tier: usize) -> ChainSpec<'static> {
    ChainSpec {
        timing: super::PASS_NAME,
        place: Place::Kind(PassKind::ManyLights),
        creates: &MARKING_CREATES[tier],
        uploads: &[PARAMS, MAP_ROWS, LIGHT_ROWS],
        kernels: MARKING,
        ..ChainSpec::new(["vsm.marking.medium", "vsm.marking.high", "vsm.marking.ultra"][tier], super::MARKING)
    }
}

// --- The pages ----------------------------------------------------------------------------------------------------

/// Workgroups over every entry of every map.
const ENTRIES: Dispatch = Dispatch::Fixed([LOCAL_ENTRIES.div_ceil(64), MAPS as u32, 1]);
/// Workgroups over the static pool's pages, a repetition's count 0.
const POOL: Dispatch = Dispatch::Count { counter: 0, per_group: 64 };
const ONE: Dispatch = Dispatch::Fixed([1, 1, 1]);

/// Each kernel once. A repetition's size is the dirty boxes, by the maps.
const PAGES: &[PassSpec<'static>] = &[
    kernel!(FRAME_ENTRIES, 0, ENTRIES),
    kernel!(INVALIDATE, 1, Dispatch::Size { divisor: [64, 1] }),
    kernel!(COARSE, 2, Dispatch::Fixed([MAPS as u32, 1, 1])),
    kernel!(RESET, 5, ONE),
    kernel!(VIEW_ENTRIES, 6, ENTRIES),
    kernel!(AGE_COUNT, 7, POOL),
    kernel!(AGE_PREFIX, 8, ONE),
    kernel!(AGE_SCATTER, 9, POOL),
    kernel!(ARM, 10, ONE),
    kernel!(ALLOCATE, 11, vsm::ALLOCATE.sized()),
    kernel!(RENDER_COUNT, 12, vsm::RENDER_COUNT.sized()),
    kernel!(RENDER_PREFIX, 13, ONE),
    kernel!(RENDER_SCATTER, 14, vsm::RENDER_SCATTER.sized()),
    kernel!(COMPOSE, 15, vsm::COMPOSE.sized()),
    kernel!(CULL, 16, vsm::CULL.sized()),
    kernel!(CULL_MOVERS, 17, vsm::CULL_MOVERS.sized()),
    kernel!(BIN_PREFIX, 18, ONE),
    kernel!(BIN_SCATTER, 19, vsm::BIN_SCATTER.sized()),
    kernel!(FINISH, 20, ONE),
    clusters::REFRESH,
    clusters::WALK,
    clusters::CUT,
    crowds::PLACE,
    details::MARK,
    details::CULL,
];

/// [`PAGES`] in the order they run, in parts ([`pages_order`]): `ARM` (8) before each kernel a list sizes, whose size it
/// writes. First what changes the pages that are kept; where clusters came into memory, the pages that lacked them too.
const CHANGE: &[u8] = &[0, 1];
const CHANGE_STREAMED: &[u8] = &[0, 1, 19];
/// Then which pages are given out and drawn, and the casters' pairs with them.
const GIVE: &[u8] = &[2, 3, 4, 5, 6, 7, 8, 9, 8, 10, 11, 12, 8, 13, 8, 14, 8, 15];
/// With casters drawn by their clusters: the walk and the cut of the culls' pairs (`clusters.rs`).
const CUT_CLUSTERS: &[u8] = &[8, 20, 21];
/// Last the bins are counted up.
const FILL: &[u8] = &[16, 8, 17, 18];
/// Before any of them, in a frame with crowds: their rows.
const PLACE_CROWDS: &[u8] = &[22];
/// In a frame with a terrain's details, the pages they change and their pairs: after every other caster's, for they are
/// what the frame does without where it has not room for all.
const MARK_DETAILS: &[u8] = &[23];
const CULL_DETAILS: &[u8] = &[24];

/// What a frame's casters need of the pages' work.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Work {
    pub crowds: bool,
    pub clustered: bool,
    pub streamed: bool,
    pub details: bool,
}

/// The parts a frame's work has at most.
pub const PARTS: usize = 7;

/// The parts of the pages' work, in the order they run; those the frame has no use for are empty.
pub fn pages_order(work: Work) -> [&'static [u8]; PARTS] {
    let when = |wanted: bool, part| if wanted { part } else { &[][..] };
    [
        when(work.crowds, PLACE_CROWDS),
        if work.clustered && work.streamed { CHANGE_STREAMED } else { CHANGE },
        when(work.details, MARK_DETAILS),
        GIVE,
        when(work.clustered, CUT_CLUSTERS),
        when(work.details, CULL_DETAILS),
        FILL,
    ]
}

/// The buffers the pages' work keeps, and those of them that do not start with zeros.
const KEPT: [&str; 17] = [
    PAGE_TABLE,
    "vsm.physical",
    "vsm.lists",
    "vsm.dispatch",
    "vsm.items",
    "vsm.pages",
    "vsm.buckets",
    "vsm.casters",
    "vsm.dirty",
    "vsm.bins",
    "vsm.flat_pairs",
    "vsm.pairs",
    "vsm.draw_args",
    "vsm.quad_args",
    "vsm.counters",
    "vsm.map_work",
    "vsm.mover_ids",
];
const STARTED: [&str; 4] = [PAGE_TABLE, "vsm.physical", "vsm.lists", "vsm.pages"];

/// The terrains' records are kept in a buffer of so many bytes or of twice as many, and twice again: its row count 1.
pub const TERRAIN_STEP: u64 = 1_024;

/// [`KEPT`], then what the clusters' kernels hand each other, and what the terrains, the crowds and the details send.
const fn pages_creates(tier: &'static Tier) -> [Create; 22] {
    let of_clusters = clusters::creates(buffer(tier, "vsm.pairs").bytes([0; 2]));
    let mut out = [of_clusters[1]; 22];
    let kept = creates(tier, KEPT);
    let mut at = 0;
    while at < kept.len() {
        out[at] = kept[at];
        at += 1;
    }
    out[at] = of_clusters[0];
    let each = BufferDecl::new(TERRAIN_STEP).persistent();
    out[at + 1] = Create { name: terrain::FRAME, made: Made::Rows { each, rows: 1 } };
    let of_crowds = BufferDecl::new(crowds::PARAMS_BYTES).persistent();
    out[at + 2] = Create { name: crowds::PARAMS, made: Made::Buffer(of_crowds) };
    let each = BufferDecl::new(details::WORK_STEP).persistent();
    out[at + 3] = Create { name: details::WORK, made: Made::Rows { each, rows: 2 } };
    out
}

const PAGES_CREATES: [[Create; 22]; TIER_COUNT] =
    [pages_creates(&TIERS[0]), pages_creates(&TIERS[1]), pages_creates(&TIERS[2])];
const PAGES_STARTS: [[Start<'static>; 4]; TIER_COUNT] =
    [starts(&TIERS[0], STARTED), starts(&TIERS[1], STARTED), starts(&TIERS[2], STARTED)];

/// The bytes of the counters.
pub const COUNTERS_BYTES: usize = layout::counters::WORDS as usize * 4;
const COUNTERS: Readback =
    Readback { name: "vsm.counters", range: BufferRange { offset: 0, size: COUNTERS_BYTES as u64 }, in_flight: 3 };

/// The tiers' pages, frame entries to finish.
pub fn pages(tier: usize) -> ChainSpec<'static> {
    ChainSpec {
        timing: super::PASS_NAME,
        place: Place::Kind(PassKind::ManyLights),
        creates: &PAGES_CREATES[tier],
        uploads: &[CASTER_ROWS, BIN_ROWS, MOVER_IDS, DIRTY_BOXES, terrain::FRAME, crowds::PARAMS, details::WORK],
        starts: &PAGES_STARTS[tier],
        kernels: PAGES,
        readbacks: &[COUNTERS],
        ..ChainSpec::new(["vsm.pages.medium", "vsm.pages.high", "vsm.pages.ultra"][tier], super::PAGES)
    }
}

// --- What the drawn pages are read through ------------------------------------------------------------------------

const PROJECT_BINDINGS: [Binding; vsm::PROJECT.bindings.len()] = with_masks(vsm::PROJECT.bindings, Bind::StorageRead);

/// By [`BOUNDS`] and [`PROJECT_VIEW`]. A repetition's size: of the bounds the most pages either list holds, by the two
/// lists; of a view's projection its pixels.
const READING: &[PassSpec<'static>] = &[
    kernel!(MIN_MAX, 24, Dispatch::Size { divisor: [1, 1] }),
    PassSpec { bindings: &PROJECT_BINDINGS, ..kernel!(PROJECT, 25, Dispatch::Size { divisor: [8, 8] }) },
];
pub const BOUNDS: u8 = 0;
pub const PROJECT_VIEW: u8 = 1;

const fn min_max_creates(tier: &'static Tier) -> [Create; 3] {
    let mut out = creates(tier, [PROJECT, STILL_BOUNDS, "vsm.composite_min_max"]);
    // a slot a repetition: the bounds', then a view's each
    out[0].made = Made::Buffer(BufferDecl::new((PARAM_SLOTS * super::masks::STRIDE) as u64).persistent());
    out
}
const MIN_MAX_CREATES: [[Create; 3]; TIER_COUNT] =
    [min_max_creates(&TIERS[0]), min_max_creates(&TIERS[1]), min_max_creates(&TIERS[2])];

/// The masks, of the size of the view's targets: written whole where they are read, so they live for the frame.
const fn mask(name: &'static str) -> Create {
    let mut format = None;
    let mut at = 0;
    while at < TIERS[0].textures.len() {
        if same(TIERS[0].textures[at].name, name) {
            format = Some(TIERS[0].textures[at].format);
        }
        at += 1;
    }
    match format {
        Some(format) => Create { name, made: Made::Texture(TextureDecl::new(format, Size::Like(names::GBUFFER_VIEW_DEPTH))) },
        None => panic!("the tiers have no such mask"),
    }
}
const MASK_CREATES: [Create; 2] = [mask(MASKS[0]), mask(MASKS[1])];

/// The tiers' depth bounds of the pages drawn this frame, a mip chain a page, which the shadow rays skip by; then each
/// view's masks.
pub fn min_max(tier: usize) -> ChainSpec<'static> {
    ChainSpec {
        timing: super::PASS_NAME,
        place: Place::Kind(PassKind::ManyLights),
        creates: &MIN_MAX_CREATES[tier],
        creates_of_view: &MASK_CREATES,
        uploads: &[PROJECT],
        kernels: READING,
        ..ChainSpec::new(["vsm.min_max.medium", "vsm.min_max.high", "vsm.min_max.ultra"][tier], super::MIN_MAX)
    }
}

/// The most slots and kernels a frame of the chains runs.
pub const REPEATS: usize = PARAM_SLOTS;
pub const RUNS: usize = PLACE_CROWDS.len()
    + CHANGE_STREAMED.len()
    + MARK_DETAILS.len()
    + GIVE.len()
    + CUT_CLUSTERS.len()
    + CULL_DETAILS.len()
    + FILL.len();
const _: () = assert!(RUNS >= 1 + super::rows::VIEWS, "the bounds and a projection a view");
