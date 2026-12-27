//! The depth pyramid (ruling R114; built by task D8b′, used by it and by task F25): after the geometry pass and
//! before the colour pass, **one compute pass a frame with one dispatch a level a view inside it** (R112), which
//! reduces the depth the geometry pass laid to a chain of smaller levels a cull tests a box against with a few
//! reads.
//!
//! # The contract
//!
//! - **Where and what.** The graph buffer [`PYRAMID`]: `f32` texels, **device depth** as the geometry pass wrote it
//!   to `graph::names::DEPTH` (0 at the near plane, 1 at the far plane and where nothing was drawn). Row 0 is the
//!   top of the picture. A reader turns a texel into metres with the projection the depth was drawn with.
//! - **Sizes.** A view's source is its rectangle of the depth texture, `w` by `h` texels (its viewport, at the
//!   resolution it drew at). Level `l` (0 and up) is `max(1, w >> (l + 1))` by `max(1, h >> (l + 1))`: level 0 is
//!   half the source, and the levels go down to 1 by 1, [`PYRAMID_LEVELS_MOST`] at most
//!   (`clusters::layout::pyramid_levels`). A view's levels are stored back to back, row by row, level 0 first
//!   (`pyramid_start`), from the view's first texel: the views in `clusters::plan::cluster_views`' order, each
//!   after the texels of the one before (`pyramid_texels`). [`Pyramid::first`] and [`Pyramid::size`] give a view's
//!   place and source size for the frame.
//! - **The rule: conservative, the farthest.** A texel is the **largest** depth of the source texels it covers:
//!   the two by two under it, and for the last texel of a row or a column of an odd source, the extra texel too
//!   (`clusters::twin::pyramid_build` is the rule under test; `shaders/kinds/pyramid.wgsl` is written from it).
//!   So a box whose nearest point is farther than every texel it covers is behind what was drawn, and nothing in
//!   front of drawn depth is ever called hidden.
//! - **When it is valid.** From this kind's pass to the end of the frame it holds this frame's depth: what a
//!   late cull, or any pass declared after it, reads. The buffer is persistent, so until the next frame's pass it
//!   holds the frame before's, with the view-projection that frame drew with (`View.prev_view_projection`). It
//!   is not valid on the first frame of a device, after a resize or a change of the views (the buffer is made
//!   again, zeroed: depth 0 hides everything, so **a reader checks [`Pyramid::valid`]** before it believes it),
//!   nor for a view that drew no geometry pass.
//! - **A reader before this kind's pass** (an early cull) cannot name [`PYRAMID`]: the graph refuses a pass that
//!   uses a resource before the pass that makes it (`GraphErrorKind::CreatedAfterUse`), persistent or not. The
//!   clusters' early cull reads a copy its late kind keeps (`clusters_early::PYRAMID_BEFORE`, task D8b″), lays
//!   the frame out with [`lay_out`] as this kind does to know where a view's texels are and whether they are the
//!   frame before's, and takes a pyramid whose coarsest texel is 0 as never written (a kind sees its own state
//!   only, so it cannot ask [`Pyramid::valid`]).
//!
//! It is built for the frame's cluster views (a view pass or geometry pass flagged `pass_flags::CLUSTERS`). Task
//! F25 widens that to the views it needs (one line in [`Kind::setup`]) and reads [`PYRAMID`] by name.

use render_abi::tables::pass_name;
use render_abi::View;
use render_device::{ComputePipelineDesc, Device, ShaderId, TextureSampleType, TextureViewDimension};

use super::super::rect::view_pixels;
use super::super::scene::{own_targets, OwnTargets};
use super::{key, Kind, Run, Setup};
use crate::clusters::kernels;
use crate::clusters::layout::{pyramid_texels, PYRAMID_LEVELS_MOST};
use crate::clusters::plan::{cluster_views, VIEWS_MOST};
use crate::gpu::Label;
use crate::graph::spec::{
    Args, Bind, Binding, Create, Dispatch, Made, PassSpec, Repeat, Source, SpecRun, Step,
};
use crate::graph::{names, BufferDecl, GraphState};
use crate::passes::CoreFrame;
use crate::pipeline::keys::Pass;
use crate::{Capacities, FrameContext, Status};

/// The pyramid's texels (the contract above).
pub const PYRAMID: &str = "pyramid.depth";
/// The views' blocks the kernel reads: the source rectangle and the view's first texel, [`BLOCK_STRIDE`] apart.
pub const BLOCKS: &str = "pyramid.views";
const BLOCK_BYTES: u64 = 32;
const BLOCK_STRIDE: u64 = 256;

pub const LABEL: &str = "pyramid/kernel/depth";

/// Level `level`'s step: enough workgroups of 8 by 8 for its texels (`size >> (level + 1)` an axis, rounded up).
const fn level(entry: &'static str, level: u32) -> Step<'static> {
    Step {
        entry,
        dispatch: Dispatch::Size {
            divisor: [16 << level, 16 << level],
        },
    }
}

pub static SPEC: PassSpec<'static> = PassSpec {
    first_key: 0,
    timing: pass_name::PYRAMID,
    creates: &[
        Create {
            name: BLOCKS,
            made: Made::Rows {
                each: BufferDecl::new(BLOCK_STRIDE),
                rows: 0,
            },
        },
        Create {
            name: PYRAMID,
            made: Made::Rows {
                each: BufferDecl::new(4).persistent(),
                rows: 1,
            },
        },
    ],
    uploads: &[BLOCKS],
    bindings: &[
        Binding::new(0, Source::Graph(BLOCKS), Bind::Uniform).each(BLOCK_BYTES, BLOCK_STRIDE),
        Binding::new(
            1,
            Source::GraphOfView(names::DEPTH),
            Bind::Texture {
                sample: TextureSampleType::Depth,
                dimension: TextureViewDimension::D2,
            },
        ),
        Binding::new(2, Source::Graph(PYRAMID), Bind::StorageWrite),
    ],
    steps: &[
        level(kernels::PYRAMID_ENTRIES[0], 0),
        level(kernels::PYRAMID_ENTRIES[1], 1),
        level(kernels::PYRAMID_ENTRIES[2], 2),
        level(kernels::PYRAMID_ENTRIES[3], 3),
        level(kernels::PYRAMID_ENTRIES[4], 4),
        level(kernels::PYRAMID_ENTRIES[5], 5),
        level(kernels::PYRAMID_ENTRIES[6], 6),
        level(kernels::PYRAMID_ENTRIES[7], 7),
        level(kernels::PYRAMID_ENTRIES[8], 8),
        level(kernels::PYRAMID_ENTRIES[9], 9),
        level(kernels::PYRAMID_ENTRIES[10], 10),
        level(kernels::PYRAMID_ENTRIES[11], 11),
    ],
    module: kernels::PYRAMID,
    ..PassSpec::compute("pyramid", LABEL, Pass::Pyramid.id())
};

const _: () = assert!(SPEC.steps.len() == PYRAMID_LEVELS_MOST as usize);

/// A view's place in the pyramid this frame.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Place {
    /// Its view row.
    pub view: u32,
    /// The graph's view its depth is an instance of.
    pub graph_view: u16,
    /// Its rectangle of the depth texture, in texels: x, y, width, height.
    pub rect: [u32; 4],
    /// Its first texel in [`PYRAMID`].
    pub first: u32,
}

/// The frame's places (the contract's sizes): each cluster view's rectangle of its depth texture, and its texels
/// after the view before's; a view with no pixel is left out. Returns how many, and the texels of them all. A pure
/// function of the frame's rows and the surface's size: a reader in another kind (the clusters' culls) lays the
/// frame out with it and finds the places this kind writes ([`Pyramid::first`], [`Pyramid::size`]).
pub fn lay_out(
    graph: &GraphState,
    frame: &FrameContext,
    places: &mut [Place; VIEWS_MOST],
) -> (usize, u64) {
    let mut rows = [0u32; VIEWS_MOST];
    let views = cluster_views(frame, &mut rows);
    if views == 0 {
        return (0, 0);
    }
    let surface = graph.surface_size();
    let targets = own_targets(frame, surface);
    let table = frame.scene.views();
    // SAFETY: read between the plan that published the views and the frame's last pass; nothing writes them.
    let rects = unsafe { table.column(View::rect) };
    let mut count = 0;
    let mut texels = 0u32;
    for &view in &rows[..views] {
        let set = targets.of(view);
        let (graph_view, rect) = if set == 0 {
            (0, view_pixels(rects[view as usize], surface))
        } else {
            let [width, height] = targets.size(set);
            (OwnTargets::view(set), Some([0, 0, width, height]))
        };
        let Some(rect) = rect.filter(|rect| rect[2] != 0 && rect[3] != 0) else {
            continue;
        };
        places[count] = Place {
            view,
            graph_view,
            rect,
            first: texels,
        };
        count += 1;
        texels += pyramid_texels(rect[2], rect[3]);
    }
    (count, u64::from(texels))
}

/// The depth pyramid.
#[derive(Debug, Default)]
pub struct Pyramid {
    run: SpecRun,
    places: [Place; VIEWS_MOST],
    count: usize,
    /// The places the buffer was last written with, and how many frames in a row it was.
    written: [Place; VIEWS_MOST],
    written_count: usize,
    frames: u32,
}

impl Pyramid {
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Colour;

    /// View row `view`'s first texel in [`PYRAMID`] this frame; `None` for a view the pyramid is not built for.
    pub fn first(&self, view: u32) -> Option<u32> {
        self.place(view).map(|place| place.first)
    }

    /// View row `view`'s source size in texels this frame (the contract's `w` and `h`).
    pub fn size(&self, view: u32) -> Option<[u32; 2]> {
        self.place(view).map(|place| [place.rect[2], place.rect[3]])
    }

    /// Whether [`PYRAMID`] holds the frame before's depth of view row `view` where this frame's places say: it was
    /// written last frame with the same places. What an early cull asks before it tests against it.
    pub fn valid(&self, view: u32) -> bool {
        self.frames != 0
            && self.count == self.written_count
            && self.places[..self.count] == self.written[..self.count]
            && self.place(view).is_some()
    }

    fn place(&self, view: u32) -> Option<&Place> {
        self.places[..self.count].iter().find(|place| place.view == view)
    }

    /// The frame's places ([`lay_out`]).
    fn lay_out(&mut self, graph: &GraphState, frame: &FrameContext) -> u64 {
        let (count, texels) = lay_out(graph, frame, &mut self.places);
        self.count = count;
        texels
    }
}

impl Kind for Pyramid {
    const NAME: &'static str = Pass::Pyramid.name();
    const KEY: u8 = key::PYRAMID;
    const PASS_NAME: u32 = pass_name::PYRAMID;
    const KEYS: Option<u8> = Some(Pass::Pyramid.id());

    fn reserve(&mut self, _capacities: &Capacities) -> bool {
        self.run.reserve(&SPEC, VIEWS_MOST, 0)
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, frame: &FrameContext) -> usize {
        let mut rows = [0u32; VIEWS_MOST];
        if before == Self::BEFORE && cluster_views(frame, &mut rows) != 0 {
            SPEC.passes()
        } else {
            0
        }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Self::BEFORE {
            return;
        }
        let texels = self.lay_out(setup.graph, setup.frame);
        if self.count == 0 {
            self.run.idle();
            self.frames = 0;
            return;
        }
        let mut repeats = [Repeat::ONCE; VIEWS_MOST];
        for (repeat, place) in repeats.iter_mut().zip(&self.places[..self.count]) {
            repeat.view = place.graph_view;
            repeat.size = [place.rect[2], place.rect[3]];
        }
        self.run.setup(
            &SPEC,
            setup,
            &Args {
                repeats: &repeats[..self.count],
                rows: [self.count as u64, texels, 0, 0],
                given: &[],
            },
        );
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        if self.run.uploads_in(run) {
            for (at, place) in self.places[..self.count].iter().enumerate() {
                let words = [
                    place.rect[0],
                    place.rect[1],
                    place.rect[2],
                    place.rect[3],
                    place.first,
                    0,
                    0,
                    0,
                ];
                let mut block = [0u8; BLOCK_BYTES as usize];
                for (bytes, word) in block.chunks_exact_mut(4).zip(words) {
                    bytes.copy_from_slice(&word.to_le_bytes());
                }
                let status = self.run.write(frame, BLOCKS, at as u64 * BLOCK_STRIDE, &block);
                if status != Status::Ok {
                    return status;
                }
            }
        }
        let was = self.run.stats().ran;
        let status = self.run.execute(&SPEC, run, frame);
        if run.has(self.run.pass()) {
            // what the buffer holds from here to the next frame's pass
            if self.run.stats().ran != was {
                let same = self.count == self.written_count
                    && self.places[..self.count] == self.written[..self.count];
                self.frames = if same { self.frames.saturating_add(1) } else { 1 };
                self.written = self.places;
                self.written_count = self.count;
            } else {
                self.frames = 0;
            }
        }
        status
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        SPEC.module_key(key).unwrap_or(0)
    }

    fn pipeline_module_text(&self, key: u32, text: &mut alloc::string::String) -> bool {
        SPEC.module_text(key, text)
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        SPEC.label(key)
            .unwrap_or(Label::new(Self::NAME, "none", "none"))
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        SPEC.is_compute(key)
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        self.run.describe_compute(&SPEC, key, shader, make)
    }
}
