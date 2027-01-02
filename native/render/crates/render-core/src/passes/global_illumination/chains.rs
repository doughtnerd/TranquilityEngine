//! The kernels as chains (`crate::kernels::gi`), each one pass whatever the views:
//!
//! | Chain | Its kernels | It writes |
//! |---|---|---|
//! | [`world`] | the grid of lights, what the merged bricks' voxels are of, their light, the probes' rays, the probes' volumes | `gi.volume0` to `3`, and what every ray that hits reads |
//! | [`view`] | for each view the probes on the screen, their rays and filter, the light on a pixel, the reflections' rays, both with the frames before | `gi.diffuse`, `gi.specular` and what is filtered of them |
//! | [`keep`] | for each view its finished light and the levels under it | `gi.color_history`, for the next frame |
//!
//! A chain runs whole or not at all. A kernel with no work this frame is left out of it ([`Link`]), though it is compiled
//! with the others, so that none is waited for when it has some.

use render_abi::tables::pass_name;
use render_device::{buffer_usage, texture_usage, TextureFormat};

use super::turn::{COLOUR_LEVELS, STEPS};
use super::views::VIEWS;
use crate::graph::spec::{
    Bind, Binding, ChainSpec, Create, Dispatch, Link, Made, PassSpec, Place, Repeat, Source, Start, Step,
};
use crate::graph::{names, Lifetime, PassKind, TextureDecl};
use crate::kernels::gi as kernels;
use crate::kernels::{Kernel, Tier};
use crate::passes::distance_field::clipmap::CLIPMAPS;
use crate::passes::kinds::decals;
use crate::pipeline::keys::Pass;
use crate::pipeline::Pipelines;

/// The range of the kernels' pipeline keys.
pub const KEYS: u8 = Pass::GlobalIllumination.id();

/// The World's resources by name.
pub const PARAMS: &str = "gi.params";
pub const MATERIALS: &str = "gi.materials";
pub const LIGHTS: &str = "gi.lights";
pub const SCHEDULE: &str = "gi.schedule";
const COUNTERS: &str = "gi.counters";
/// What a voxel's faces are of: it holds only what the chain saw merge.
pub const SURFACE: &str = "gi.voxel_surface";
/// The probes' light and where each stands.
pub const PROBES: &str = "gi.probes";
pub const VOLUMES: [&str; CLIPMAPS] = ["gi.volume0", "gi.volume1", "gi.volume2", "gi.volume3"];
/// The cookies' atlas in a frame that has none: a texel nobody reads, no light having a cookie then.
const NO_COOKIES: &str = "gi.no_cookies";
/// A view's.
pub const VIEW: &str = "gi.view";
pub const DIFFUSE: &str = "gi.diffuse";
pub const SPECULAR: &str = "gi.specular";
const STATE: &str = "gi.state";
/// What the last filters make of them, where they ran.
pub const DIFFUSE_FILTERED: &str = "gi.diffuse_out";
pub const SPECULAR_FILTERED: &str = "gi.filtered";
const RESOLVED: &str = "gi.resolved";
/// What a view goes on from: its histories, and what else it reads of the frame before.
pub const HISTORY: [&str; 3] = [DIFFUSE, SPECULAR, STATE];
pub const KEPT: [&str; 3] = ["gi.records", "gi.maps", COLOUR];
/// What a reflection alone needs.
const OF_REFLECTIONS: [&str; 4] = ["gi.reflection", "gi.reflection_ray", RESOLVED, SPECULAR_FILTERED];
/// The view's light of the frame before, and the blocks of its copy and levels: every view's, a slot a level.
pub const COLOUR: &str = "gi.color_history";
pub const LEVELS: &str = "gi.color_history_levels";
/// The lay pass' blocks (`lay.rs`).
pub const LAY: &str = "gi.lay";

/// The given textures' place of the sky's cube (`crate::kernels`' rules).
pub const SKY: usize = 9;
/// Bytes of a level's slot.
pub const LEVEL_SLOT: usize = 256;

/// A repetition is a kernel, which says its groups.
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
/// any, the lights' atlas for the one the kernels are given, and the gather's own lobe where no reflection is resolved
/// over it.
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
            (Source::GraphOfView(name), Bind::Texture { .. }) if same(name, RESOLVED) => {
                Source::GraphOfViewElse(RESOLVED, "gi.gather_specular")
            }
            (Source::Given(8), Bind::Texture { .. }) => Source::GraphOfViewElse(names::LIGHT_ATLAS, NO_COOKIES),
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

/// The kernels of [`world`], in the order of `world::Groups`.
pub static WORLD: [PassSpec<'static>; 5] =
    specs![LIGHT_GRID = 1; VOXEL_SURFACE = 2; VOXEL_LIGHT = 3; PROBE_TRACE = 4; PROBE_PUBLISH = 5];

/// The kernels of [`view`], in the order of `turn::Step`.
pub static OF_VIEW: [PassSpec<'static>; STEPS] = specs![
    SCREEN_PROBE_PLACE = 16, timed SCREEN_PROBES;
    SCREEN_PROBE_ADAPTIVE = 17, timed SCREEN_PROBES;
    SCREEN_PROBE_TRACE = 18, timed SCREEN_PROBES;
    SCREEN_PROBE_FILTER_FIRST = 26, timed SCREEN_PROBE_FILTER;
    SCREEN_PROBE_FILTER_AGAIN = 27, timed SCREEN_PROBE_FILTER;
    SCREEN_PROBE_FILTER = 19, timed SCREEN_PROBE_FILTER;
    GATHER_INTEGRATE = 20, timed GATHER;
    REFLECTION_TRACE = 21, timed REFLECTION_RAYS;
    REFLECTION_RESOLVE = 22, timed REFLECTION_FILTER;
    GATHER_HISTORY = 23, timed GATHER_HISTORY;
    DIFFUSE_BILATERAL = 24, timed GATHER_HISTORY;
    REFLECTION_BILATERAL = 25, timed REFLECTION_BLUR;
];

/// The kernels of [`keep`]: the copy, then a level each.
pub static COLOURS: [PassSpec<'static>; COLOUR_LEVELS as usize] = specs![
    COLOR_COPY = 32;
    COLOR_DOWN_0 = 33;
    COLOR_DOWN_1 = 34;
    COLOR_DOWN_2 = 35;
    COLOR_DOWN_3 = 36;
    COLOR_DOWN_4 = 37;
];

/// The most kernels a chain runs in a frame.
pub const RUNS: usize = VIEWS * STEPS;

const STORAGE: u32 = buffer_usage::STORAGE | buffer_usage::COPY_DST;
const UNIFORM: u32 = buffer_usage::UNIFORM | buffer_usage::COPY_DST;
const IMAGE: u32 = texture_usage::STORAGE_BINDING | texture_usage::TEXTURE_BINDING;

/// What the chains make at `tier`. Every use a reader makes of a thing is said where it is made: one the graph met later
/// would make it anew, empty.
#[derive(Clone, Copy, Debug)]
pub struct Creates {
    world: [Create; 16],
    /// Those of a view, with what only a reflection needs last.
    view: [Create; 15],
    reflections: bool,
    /// The levels' blocks of every view, and the lay pass'.
    frame: [Create; 2],
    starts: [Start<'static>; 2],
}

impl Creates {
    /// `rows` of the field's instances and `lights` rows of lights; views of `size` pixels, whose mirrors are traced or
    /// not (`reflections`).
    pub fn of(tier: &'static Tier, rows: u32, lights: u32, size: [u32; 2], reflections: bool) -> Creates {
        let buffer = |name: &'static str, rows: Option<(u32, usize)>, usage: u32| {
            // (a tier that only lights the World makes none of a view's: its chain is then never declared)
            let bytes = match rows {
                Some((rows, words)) => u64::from(rows) * words as u64 * 4,
                None => tier.buffer(name).map_or(16, |made| made.bytes(size)),
            };
            kept(name, bytes, usage)
        };
        let image = |name: &'static str, usage: u32| {
            let side = |made: &crate::kernels::Texture| {
                let [width, height] = made.size.unwrap_or(size);
                let decl = TextureDecl::fixed(made.format, width, height).mips(made.mips).usage(usage);
                let decl = if made.slices != 0 { decl.volume(made.slices) } else { decl };
                if made.lifetime == Lifetime::History { decl.history() } else { decl.persistent() }
            };
            let none = TextureDecl::fixed(TextureFormat::Rgba16Float, 1, 1).usage(usage).persistent();
            Create { name, made: Made::Texture(tier.texture(name).map_or(none, side)) }
        };
        let world = |name| buffer(name, None, STORAGE);
        let volume = |k: usize| image(VOLUMES[k], IMAGE | texture_usage::COPY_SRC);
        let of_view = |name| image(name, IMAGE);
        let none = TextureDecl::fixed(TextureFormat::Rgba8Unorm, 1, 1).usage(texture_usage::TEXTURE_BINDING);
        Creates {
            world: [
                buffer(PARAMS, None, UNIFORM),
                buffer(MATERIALS, Some((rows, super::rows::COLOUR_WORDS)), STORAGE),
                buffer(LIGHTS, Some((lights, super::rows::LIGHT_WORDS)), STORAGE),
                world("gi.cells"),
                world(SURFACE),
                world("gi.voxel_radiance"),
                world(PROBES),
                world(SCHEDULE),
                world(COUNTERS),
                world("gi.stamps"),
                world("gi.solid_angles"),
                volume(0),
                volume(1),
                volume(2),
                volume(3),
                Create { name: NO_COOKIES, made: Made::Texture(none.persistent()) },
            ],
            view: [
                buffer(VIEW, None, UNIFORM),
                world("gi.records"),
                world("gi.maps"),
                world("gi.adaptive"),
                of_view("gi.gather_diffuse"),
                of_view("gi.gather_specular"),
                of_view(DIFFUSE),
                of_view(SPECULAR),
                of_view(STATE),
                of_view(DIFFUSE_FILTERED),
                of_view(COLOUR),
                of_view(OF_REFLECTIONS[0]),
                of_view(OF_REFLECTIONS[1]),
                of_view(OF_REFLECTIONS[2]),
                of_view(OF_REFLECTIONS[3]),
            ],
            reflections,
            frame: [
                kept(LEVELS, (VIEWS * COLOURS.len() * LEVEL_SLOT) as u64, UNIFORM),
                kept(LAY, super::lay::BYTES, UNIFORM),
            ],
            starts: [SURFACE, "gi.solid_angles"].map(|name| {
                let start = tier.buffer(name).and_then(crate::kernels::Buffer::start);
                start.unwrap_or(Start { name, words: &[] })
            }),
        }
    }

    fn of_view(&self) -> &[Create] {
        &self.view[..self.view.len() - if self.reflections { 0 } else { OF_REFLECTIONS.len() }]
    }
}

fn kept(name: &'static str, bytes: u64, usage: u32) -> Create {
    Create { name, made: Made::Buffer(crate::graph::BufferDecl::new(bytes).usage(usage).persistent()) }
}

const fn chain(name: &'static str, label: &'static str, kind: PassKind) -> ChainSpec<'static> {
    ChainSpec { timing: pass_name::GLOBAL_ILLUMINATION, place: Place::Kind(kind), ..ChainSpec::new(name, label) }
}

pub fn world(creates: Option<&Creates>) -> ChainSpec<'_> {
    ChainSpec {
        creates: creates.map_or(&[], |creates| &creates.world),
        starts: creates.map_or(&[], |creates| &creates.starts),
        uploads: &[PARAMS, MATERIALS, LIGHTS, SCHEDULE],
        kernels: &WORLD,
        ..chain("giWorld", "globalIllumination/world/chain", PassKind::Gi)
    }
}

pub fn view(creates: Option<&Creates>) -> ChainSpec<'_> {
    ChainSpec {
        creates: creates.map_or(&[], |creates| &creates.frame),
        creates_of_view: creates.map_or(&[], Creates::of_view),
        uploads: &[LEVELS, LAY],
        kernels: &OF_VIEW,
        ..chain("giGather", "globalIllumination/gather/chain", PassKind::GiReflections)
    }
}

/// (Over the finished light and before the fog, which is between the eye and a surface, not on it.)
pub fn keep() -> ChainSpec<'static> {
    ChainSpec { kernels: &COLOURS, ..chain("giColour", "globalIllumination/colour/chain", PassKind::VolumetricApply) }
}

/// The picture is drawn without `kernels`, and lit by what it has: they are made once no pipeline of it waits.
pub fn defer(kernels: &[PassSpec<'_>], pipelines: &mut Pipelines) {
    for key in kernels.iter().filter_map(|kernel| kernel.key(0)) {
        pipelines.defer(key, true);
    }
}

/// The links of `repeats`, whose kernels are `kernels` of a chain over and over: those with something to do, into `out`.
pub fn links<'a>(repeats: &[Repeat], kernels: usize, out: &'a mut [Link<'static>; RUNS]) -> &'a [Link<'static>] {
    static ONE: [[u8; 1]; STEPS] = [[0], [1], [2], [3], [4], [5], [6], [7], [8], [9], [10], [11]];
    let mut count = 0;
    for (at, _) in repeats.iter().enumerate().filter(|(_, repeat)| !repeat.size.contains(&0)) {
        out[count] = Link { kernels: &ONE[at % kernels], repeat: at as u16 };
        count += 1;
    }
    &out[..count]
}

/// The groups of `count` workgroups, spread over a second side past what one may have: the kernels of the World take
/// their number from `x + y * 65535`.
pub fn fold(count: u32) -> [u32; 2] {
    let across = count.min(render_device::DISPATCH_GROUPS_MOST);
    [across, if across == 0 { 0 } else { count.div_ceil(across) }]
}
