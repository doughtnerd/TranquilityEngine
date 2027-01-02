//! What a view's kernels run and are told a frame, of what its rules and the frame before say
//! (`src/engine/render/gi/viewPass.ts`). Vectors hold it to the TypeScript (`testdata/global_illumination/`).

use super::rules::Gather;
use crate::kernels::gi::layout::{self, gi_view, gi_view_flags};

/// The roughness the gather's own lobe answers to where no reflection is traced (`viewPass.ts`).
const UNTRACED_ROUGHNESS: f32 = 0.4;
/// The levels of a view's colour of the frame before, the first included.
pub const COLOUR_LEVELS: u32 = 6;
/// Pixels along a side of a group of the kernels that go over the pixels, or over the probes' grid.
const GROUP: u32 = 8;

/// The words of `GiViewParams`.
pub const WORDS: usize = gi_view::WORDS as usize;

/// The kernels of a view, in the order they run (`kernels::gi::ORDER`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(usize)]
pub enum Step {
    Place,
    Adaptive,
    Trace,
    FilterFirst,
    FilterAgain,
    Filter,
    Integrate,
    Reflect,
    Resolve,
    History,
    Bilateral,
    ReflectionBilateral,
}

impl Step {
    pub const ALL: [Step; STEPS] = [
        Step::Place,
        Step::Adaptive,
        Step::Trace,
        Step::FilterFirst,
        Step::FilterAgain,
        Step::Filter,
        Step::Integrate,
        Step::Reflect,
        Step::Resolve,
        Step::History,
        Step::Bilateral,
        Step::ReflectionBilateral,
    ];
}

/// How many kernels a view has.
pub const STEPS: usize = Step::ReflectionBilateral as usize + 1;

/// The screen probes of a view (`viewLayout.ts`' `screenProbeGrid`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Probes {
    pub grid: [u32; 2],
    /// The room for probes beside the grid's.
    pub adaptive: u32,
}

impl Probes {
    pub fn of(size: [u32; 2], adaptive: bool) -> Probes {
        let grid = size.map(|side| side.div_ceil(layout::SCREEN_PROBE_PIXELS).max(1));
        Probes { grid, adaptive: if adaptive { (grid[0] * grid[1]).div_ceil(2) } else { 0 } }
    }

    fn count(&self) -> u32 {
        self.grid[0] * self.grid[1] + self.adaptive
    }
}

/// A view's turn: what of the frame before it goes on from.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Turn {
    /// Its histories begin.
    pub reset: bool,
    /// They are so new that the diffuse light is filtered over the pixels beside.
    pub bilateral: bool,
    parity: u32,
    /// The frames after this one that it is so for.
    fresh: u32,
}

impl Turn {
    /// The one after `self`.
    pub fn next(&self, reset: bool) -> Turn {
        let fresh = if reset { layout::GI_BILATERAL_FRAMES - 1 } else { self.fresh };
        Turn { reset, bilateral: fresh > 0, parity: self.parity ^ 1, fresh: fresh.saturating_sub(1) }
    }

    /// The same turn, its histories lost after the frame's kernels were chosen: the light is filtered from the next on.
    pub fn begun(&self) -> Turn {
        Turn { reset: true, fresh: layout::GI_BILATERAL_FRAMES - 2, ..*self }
    }

    /// The workgroups of `step` for a view of `size` pixels; none where the view has no such step this frame.
    pub fn groups(&self, step: Step, size: [u32; 2], gather: &Gather) -> [u32; 2] {
        let probes = Probes::of(size, gather.adaptive);
        let over = |sides: [u32; 2]| sides.map(|side| side.div_ceil(GROUP));
        let runs = match step {
            Step::Adaptive => gather.adaptive,
            Step::Bilateral => self.bilateral,
            Step::Reflect | Step::Resolve | Step::ReflectionBilateral => gather.reflections.is_some(),
            _ => true,
        };
        match step {
            _ if !runs => [0; 2],
            Step::Place => over(probes.grid),
            Step::Adaptive => over(probes.grid.map(|side| 2 * side)),
            Step::Trace | Step::FilterFirst | Step::FilterAgain | Step::Filter => {
                [probes.count().min(layout::GI_DISPATCH_FOLD), probes.count().div_ceil(layout::GI_DISPATCH_FOLD)]
            }
            // (an invocation a ray: one for each two by two pixels)
            Step::Reflect if gather.reflections.is_some_and(|rays| !rays.full) => over(size.map(|side| side.div_ceil(2))),
            _ => over(size),
        }
    }

    /// The part of `GiViewParams` the rules and the turn say. `coloured`: the view's colour of the frame before is kept.
    pub fn write(&self, size: [u32; 2], gather: &Gather, coloured: bool, number: u32, out: &mut [u32; WORDS]) {
        let probes = Probes::of(size, gather.adaptive);
        let traced = gather.reflections;
        let flag = |on: bool, bit: u32| if on { bit } else { 0 };
        let flags = flag(self.reset, gi_view_flags::RESET)
            | flag(gather.adaptive, gi_view_flags::ADAPTIVE)
            | flag(traced.is_some(), gi_view_flags::REFLECTIONS)
            | flag(traced.is_some_and(|rays| rays.full), gi_view_flags::REFLECTIONS_FULL);
        // (on a reset the colour is another picture's, and the clip space it was seen in another's too)
        let steps = if coloured && !self.reset { gather.screen_steps } else { 0 };
        for (at, word) in [
            (gi_view::FRAME, number),
            (gi_view::GRID, probes.grid[0]),
            (gi_view::GRID + 1, probes.grid[1]),
            (gi_view::ADAPTIVE_CAPACITY, probes.adaptive),
            (gi_view::FLAGS, flags),
            (gi_view::PROBE_RAYS, gather.probe_rays),
            (gi_view::SCREEN_STEPS, steps),
            (gi_view::PARITY, self.parity),
            (gi_view::PROBE_TRACE_DISTANCE, gather.trace_distance.to_bits()),
            (gi_view::MAX_ROUGHNESS, traced.map_or(UNTRACED_ROUGHNESS, |rays| rays.roughness_most).to_bits()),
            (gi_view::REFLECTION_DISTANCE, traced.map_or(0.0, |rays| rays.distance).to_bits()),
            // (no exposure is in the colour that is kept)
            (gi_view::EXPOSURE_RATIO, 1.0f32.to_bits()),
            (gi_view::HISTORY_FRAMES, (layout::GI_HISTORY_FRAMES as f32).to_bits()),
            (gi_view::COLOR_MIPS, ((COLOUR_LEVELS - 1) as f32).to_bits()),
        ] {
            out[at as usize] = word;
        }
    }
}
