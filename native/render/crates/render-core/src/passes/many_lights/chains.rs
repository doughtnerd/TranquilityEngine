//! The kernels as chains (`crate::kernels::lights`), each one pass whatever the views:
//!
//! | Chain | Its kernels, for each view | It writes |
//! |---|---|---|
//! | `manyLightsChoose` | the depth chain, the grid of lights, the choice of a sample's lights | `samples` |
//! | `manyLightsAsk` | the samples' pages of the virtual shadow maps | `vsm.requests` |
//! | `manyLights` | the samples' rays, their light, the filter over the frames and the pixels | `diffuse`, `specular` |
//! | `manyLightsVolume` | the grid and the light of the fog's froxels | `volume` |
//!
//! The first stands alone because the choice says which pages of a virtual shadow map the rays read: the samples ask for
//! them, and they are drawn between it and the third (`passes/virtual_shadows`). The last two are there by what their rays
//! go on into behind the screen ([`Rays`]), another text each, so a run of its own each, and a frame declares the one it
//! can have. A chain runs whole or not at all.

use render_abi::tables::pass_name;
use render_device::{buffer_usage, texture_usage, TextureFormat};

use super::rules::TIERS;
use super::views::CHAIN_WORDS;
use crate::graph::spec::{Bind, Binding, ChainSpec, Create, Dispatch, Link, Made, PassSpec, Place, Source, Step};
use crate::graph::{names, BufferDecl, PassKind, TextureDecl};
use crate::kernels::lights as kernels;
use crate::kernels::lights::layout::vsm_trace_params;
use crate::kernels::{Buffer, Kernel, Tier as Quality};
use crate::passes::kinds::decals;
use crate::pipeline::keys::Pass;

/// The range of the kernels' pipeline keys.
pub const KEYS: u8 = Pass::ManyLights.id();

/// The resources by name: the frame's, then each view's.
pub const TABLE: &str = "many_lights.table";
/// The lights that went and came since the frame before (`changes::Changes`).
pub const CHANGES: &str = "many_lights.changes";
pub const BLUE_NOISE: &str = "many_lights.blue_noise";
pub const LTC_TABLES: &str = "many_lights.ltc_tables";
/// The cookies' atlas in a frame that has none: a texel nobody reads, no light having a cookie then.
pub const NO_COOKIES: &str = "many_lights.no_cookies";
pub const RESOLVE: &str = "many_lights.resolve";
pub const PARAMS: &str = "many_lights.params";
pub const CHAIN_PARAMS: &str = "many_lights.depth_chain_params";
pub const COUNTERS: &str = "many_lights.counters";
pub const SAMPLES: &str = "many_lights.samples";
pub const POOL: &str = "many_lights.pool";
pub const HISTORY: [&str; 2] = ["many_lights.history", "many_lights.history_geometry"];
pub const DIFFUSE: &str = "many_lights.diffuse";
pub const SPECULAR: &str = "many_lights.specular";
pub const VOLUME_PARAMS: &str = "many_lights.volume_params";
const VOLUME_GRID: &str = "many_lights.volume_grid";
pub const VOLUME: &str = "many_lights.volume";
/// What the kernels that read the virtual shadow maps are told of them, the same of every view.
pub const VSM_PARAMS: &str = "many_lights.vsm_params";

/// What a ray that the screen does not answer goes on into: the pages of its light's virtual shadow map, then the distance
/// field. An answer of the first is the ray's; where it has none the second is asked, and a ray nothing stopped is lit.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rays {
    pub maps: bool,
    pub field: bool,
}

impl Rays {
    /// Every kind, the first that a frame can have being its own. (A device that has room for one of the two alone goes
    /// into the field, which knows every light's shadows.)
    pub const ALL: [Rays; 4] = [
        Rays { maps: true, field: true },
        Rays { maps: false, field: true },
        Rays { maps: true, field: false },
        Rays { maps: false, field: false },
    ];

    /// Its place in [`LIGHT`] and [`FOG`].
    pub const fn at(self) -> usize {
        self.field as usize + 2 * self.maps as usize
    }
}

/// A repetition is a kernel of a view, which says its groups.
const EACH: Dispatch = Dispatch::Size { divisor: [1, 1] };

const fn same(a: &str, b: &str) -> bool {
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

/// The kernels' own bindings with the frame's textures in them: the geometry pass's with the decals where a view has
/// any, and the lights' atlas for the texture the kernels are given.
const fn wired<const N: usize>(from: &[Binding]) -> [Binding; N] {
    let mut out = [from[0]; N];
    let mut at = 0;
    while at < N {
        out[at] = from[at];
        out[at].source = match (from[at].source, from[at].bind) {
            (Source::GraphOfView(name), _) if same(name, names::GBUFFER_NORMAL) => {
                Source::GraphOfViewElse(decals::NORMAL, names::GBUFFER_NORMAL)
            }
            (Source::GraphOfView(name), _) if same(name, names::GBUFFER_REFLECTIVITY) => {
                Source::GraphOfViewElse(decals::REFLECTIVITY, names::GBUFFER_REFLECTIVITY)
            }
            (Source::GraphOfView(name), _) if same(name, VSM_PARAMS) => Source::Graph(VSM_PARAMS),
            (Source::Given(_), Bind::Texture { .. }) => Source::GraphOfViewElse(names::LIGHT_ATLAS, NO_COOKIES),
            (source, _) => source,
        };
        at += 1;
    }
    out
}

macro_rules! specs {
    ($($kernel:ident = $key:expr $(, timed $timing:ident)?);* $(;)?) => {
        [$({
            const KERNEL: Kernel = kernels::$kernel;
            const STEPS: [Step<'static>; 1] = [Step { entry: KERNEL.entry, dispatch: EACH }];
            const WIRED: [Binding; KERNEL.bindings.len()] = wired(KERNEL.bindings);
            let spec: PassSpec<'static> = KERNEL.spec(KEYS, $key, &STEPS);
            PassSpec { bindings: &WIRED, $(timing: pass_name::$timing,)? ..spec }
        }),*]
    };
}

/// The kernels of `manyLightsChoose`.
pub static CHOOSE: [PassSpec<'static>; 13] = specs![
    DEPTH_CHAIN = 1;
    DEPTH_CHAIN_REDUCE1 = 2;
    DEPTH_CHAIN_REDUCE2 = 3;
    DEPTH_CHAIN_REDUCE3 = 4;
    DEPTH_CHAIN_REDUCE4 = 5;
    DEPTH_CHAIN_REDUCE5 = 6;
    GRID_COARSE = 7;
    GRID_GRID0 = 8;
    GRID_GRID1 = 9;
    GRID_GRID2 = 10;
    GRID_GRID3 = 11;
    GRID_LISTS = 12;
    SAMPLING = 13;
];
/// The levels of the depth chain are its first kernels, in order.
pub const LEVELS: usize = 6;

/// The kernel of `manyLightsAsk`.
pub static ASK: [PassSpec<'static>; 1] = specs![VSM_REQUESTS = 14];

/// The kernels of `manyLights`, whose first traces, by quality.
macro_rules! light {
    ($trace:ident from $first:expr) => {
        [
            specs![
                $trace = $first, timed MANY_LIGHTS_RAYS;
                SHADE = $first + 1, timed MANY_LIGHTS_SHADE;
                DENOISE_LOW_TEMPORAL = $first + 2, timed MANY_LIGHTS_FILTER;
                DENOISE_LOW_SPATIAL = $first + 3, timed MANY_LIGHTS_FILTER
            ],
            specs![
                $trace = $first, timed MANY_LIGHTS_RAYS;
                SHADE = $first + 1, timed MANY_LIGHTS_SHADE;
                DENOISE_MEDIUM_TEMPORAL = $first + 4, timed MANY_LIGHTS_FILTER;
                DENOISE_MEDIUM_SPATIAL = $first + 5, timed MANY_LIGHTS_FILTER
            ],
            specs![
                $trace = $first, timed MANY_LIGHTS_RAYS;
                SHADE = $first + 1, timed MANY_LIGHTS_SHADE;
                DENOISE_HIGH_TEMPORAL = $first + 6, timed MANY_LIGHTS_FILTER;
                DENOISE_HIGH_SPATIAL = $first + 7, timed MANY_LIGHTS_FILTER
            ],
        ]
    };
}

/// The kernels of `manyLights` by [`Rays::at`], then by quality.
pub static LIGHT: [[[PassSpec<'static>; 4]; TIERS.len()]; Rays::ALL.len()] =
    [light![TRACE from 32], light![TRACE_FIELD from 64], light![TRACE_MAPS from 96], light![TRACE_MAPS_FIELD from 128]];

/// The kernels of `manyLightsVolume`, as [`LIGHT`]'s first.
pub static FOG: [[PassSpec<'static>; 2]; Rays::ALL.len()] = [
    specs![VOLUME_GRID = 40; VOLUME = 41],
    specs![VOLUME_GRID_FIELD = 72; VOLUME_FIELD = 73],
    specs![VOLUME_GRID_MAPS = 104; VOLUME_MAPS = 105],
    specs![VOLUME_GRID_MAPS_FIELD = 136; VOLUME_MAPS_FIELD = 137],
];

/// The most repetitions of a chain for one view.
pub const RUNS: usize = CHOOSE.len();

/// The links that run kernel `k` for repetition `n` of a chain of `kernels` kernels a view: one a repetition.
pub fn links<'a>(kernels: usize, out: &'a mut [Link<'static>]) -> &'a [Link<'static>] {
    static ONE: [[u8; 1]; RUNS] = [[0], [1], [2], [3], [4], [5], [6], [7], [8], [9], [10], [11], [12]];
    for (at, link) in out.iter_mut().enumerate() {
        *link = Link { kernels: &ONE[at % kernels], repeat: at as u16 };
    }
    out
}

const STORAGE: u32 = buffer_usage::STORAGE | buffer_usage::COPY_DST;

/// What the chains make, of `tier`'s sizes: `rooms` a view's pixels, `lights` the table's rows.
#[derive(Clone, Copy, Debug)]
pub struct Creates {
    pub frame: [Create; 6],
    pub choose: [Create; 10],
    pub ask: [Create; 1],
    pub light: [Create; 5],
    pub volume: [Create; 3],
}

/// The volume's rooms: its atlas' texels, and the cells of its grid.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct VolumeRoom {
    pub atlas: [u32; 2],
    pub cells: u32,
}

/// Bytes of a cell of the volume's grid (`volume.ts`' `VOLUME_CELL_LIGHTS` and their count).
const CELL_BYTES: u64 = 512 * 4;

impl Creates {
    pub fn of(tier: usize, size: [u32; 2], lights: u32, volume: VolumeRoom) -> Creates {
        let made = &kernels::TIERS[tier];
        let buffer = |name: &str| sized(made, name, size, STORAGE);
        let kept = |name: &'static str, bytes: u64, usage: u32| Create {
            name,
            made: Made::Buffer(BufferDecl::new(bytes).usage(usage).persistent()),
        };
        let texture = |name: &'static str, [width, height]: [u32; 2]| {
            let usage = texture_usage::STORAGE_BINDING | texture_usage::TEXTURE_BINDING;
            let decl = TextureDecl::fixed(TextureFormat::Rgba16Float, width.max(1), height.max(1)).usage(usage);
            Create { name, made: Made::Texture(decl.persistent()) }
        };
        let none = TextureDecl::fixed(TextureFormat::Rgba8Unorm, 1, 1).usage(texture_usage::TEXTURE_BINDING);
        Creates {
            frame: [
                kept(TABLE, u64::from(lights) * super::table::WORDS as u64 * 4, STORAGE),
                buffer(CHANGES),
                buffer(BLUE_NOISE),
                buffer(LTC_TABLES),
                kept(RESOLVE, super::resolve::BYTES, buffer_usage::UNIFORM | buffer_usage::COPY_DST),
                Create { name: NO_COOKIES, made: Made::Texture(none.persistent()) },
            ],
            choose: [
                buffer(PARAMS),
                kept(CHAIN_PARAMS, CHAIN_WORDS as u64 * 4, STORAGE),
                buffer("many_lights.depth_chain"),
                buffer("many_lights.coarse_counts"),
                buffer("many_lights.coarse_lists"),
                buffer("many_lights.cells"),
                buffer(POOL),
                buffer("many_lights.lists"),
                sized(made, COUNTERS, size, STORAGE | buffer_usage::COPY_SRC),
                buffer(SAMPLES),
            ],
            ask: [kept(VSM_PARAMS, u64::from(vsm_trace_params::WORDS) * 4, buffer_usage::UNIFORM | buffer_usage::COPY_DST)],
            light: [
                buffer("many_lights.raw_lighting"),
                buffer(HISTORY[0]),
                buffer(HISTORY[1]),
                texture(DIFFUSE, size),
                texture(SPECULAR, size),
            ],
            volume: [
                kept(VOLUME_PARAMS, 64, STORAGE),
                kept(VOLUME_GRID, u64::from(volume.cells.max(1)) * CELL_BYTES, STORAGE),
                texture(VOLUME, volume.atlas),
            ],
        }
    }
}

/// The quality's own buffer `name` for a view of `size` pixels, used as `usage` says.
fn sized(made: &'static Quality, name: &str, size: [u32; 2], usage: u32) -> Create {
    let buffer: &Buffer = made.buffer(name).expect("a buffer of every quality");
    let mut create = buffer.create(size);
    if let Made::Buffer(decl) = &mut create.made {
        *decl = decl.usage(usage);
    }
    create
}

const fn chain(name: &'static str, label: &'static str, kind: PassKind) -> ChainSpec<'static> {
    ChainSpec { timing: pass_name::MANY_LIGHTS, place: Place::Kind(kind), ..ChainSpec::new(name, label) }
}

pub fn choose(creates: Option<&Creates>) -> ChainSpec<'_> {
    ChainSpec {
        creates: creates.map_or(&[], |creates| &creates.frame),
        creates_of_view: creates.map_or(&[], |creates| &creates.choose),
        uploads: &[TABLE, CHANGES, BLUE_NOISE, LTC_TABLES, RESOLVE],
        kernels: &CHOOSE,
        ..chain("manyLightsChoose", "manyLights/choose/chain", PassKind::ManyLights)
    }
}

/// (After the marking, which writes the maps' rows, and before the pages: `passes/virtual_shadows`.)
pub fn ask(creates: Option<&Creates>) -> ChainSpec<'_> {
    ChainSpec {
        creates: creates.map_or(&[], |creates| &creates.ask),
        uploads: &[VSM_PARAMS],
        kernels: &ASK,
        ..chain("manyLightsAsk", "manyLights/ask/chain", PassKind::ManyLights)
    }
}

/// (After every pass that may draw a page of a shadow map the rays read, and with the last makers of `screen_light`.)
pub fn light(rays: Rays, tier: usize, creates: Option<&Creates>) -> ChainSpec<'_> {
    ChainSpec {
        creates_of_view: creates.map_or(&[], |creates| &creates.light),
        kernels: &LIGHT[rays.at()][tier],
        ..chain("manyLights", "manyLights/light/chain", PassKind::Volumetric)
    }
}

pub fn volume(rays: Rays, creates: Option<&Creates>) -> ChainSpec<'_> {
    ChainSpec {
        creates_of_view: creates.map_or(&[], |creates| &creates.volume),
        kernels: &FOG[rays.at()],
        ..chain("manyLightsVolume", "manyLights/volume/chain", PassKind::Volumetric)
    }
}

/// The groups of `count` workgroups, spread over a second side past what one may have: the kernels take their number from
/// `x + y * groups.x`.
pub fn groups(count: u32) -> [u32; 2] {
    let across = count.min(render_device::DISPATCH_GROUPS_MOST);
    [across, if across == 0 { 0 } else { count.div_ceil(across) }]
}
