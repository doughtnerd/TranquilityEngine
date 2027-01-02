//! What the tier runs (`src/engine/render/gi/giRules.ts`), as the host's `GlobalIllumination` record says it, and which
//! of the kernels' tiers (`crate::kernels::gi::TIERS`) has its sizes.

use render_abi::tables::tier_flags;
use render_abi::GlobalIllumination;

use super::world::Sizes;
use crate::kernels::gi::{self as kernels, layout};
use crate::kernels::Tier;
use crate::passes::distance_field::clipmap::CLIPMAPS;
use crate::FrameContext;

/// What a view's light is gathered by.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Gather {
    /// Probes stand closer where the surface bends.
    pub adaptive: bool,
    /// Rays of a screen probe a frame, of its 64 directions.
    pub probe_rays: u32,
    pub screen_steps: u32,
    /// How far a probe's ray goes before it reads the world's probes, metres.
    pub trace_distance: f32,
    pub reflections: Option<Reflections>,
}

/// The rays of its reflections.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Reflections {
    /// One a pixel; else one for four.
    pub full: bool,
    pub roughness_most: f32,
    pub distance: f32,
}

/// A frame's rules.
#[derive(Clone, Copy, Debug)]
pub struct Rules {
    /// The sizes the kernels' buffers have.
    pub tier: &'static Tier,
    pub world: Sizes,
    /// None where only the world is lit: its probes light the fog, no surface.
    pub gather: Option<Gather>,
}

/// The frame's rules, when it has global illumination: the host asks with the flag and writes the sizes beside it. Sizes
/// that are none of the kernels' tiers' have none.
pub fn of(frame: &FrameContext) -> Option<Rules> {
    if frame.settings.tier_flags & tier_flags::GLOBAL_ILLUMINATION == 0 {
        return None;
    }
    let gi = frame.records.one::<GlobalIllumination>()?;
    let world = Sizes {
        field_size: u32::from(gi.field_size),
        voxels_per_brick: u32::from(gi.voxels_per_brick),
        voxel_lights: u32::from(gi.voxel_lights),
        probe_grid: gi.probe_grid.map(u32::from),
        probes_per_frame: u32::from(gi.probes_per_frame),
    };
    if gi.voxel_size == 0 || world.voxels() != u32::from(gi.voxel_size) {
        return None;
    }
    let tier = kernels::TIERS.iter().find(|tier| fits(tier, &world))?;
    let gather = (gi.gather != 0).then(|| Gather {
        adaptive: gi.gather == 2,
        probe_rays: libm::roundf(layout::GI_RAY_TEXELS as f32 * gi.gather_direction_share) as u32,
        screen_steps: u32::from(gi.gather_screen_steps),
        trace_distance: gi.gather_trace_distance,
        reflections: (gi.reflection_rays != 0).then(|| Reflections {
            full: gi.reflection_rays == 2,
            roughness_most: gi.reflection_roughness_most,
            distance: gi.reflection_trace_distance,
        }),
    });
    Some(Rules { tier, world, gather })
}

/// Whether the buffers of `tier` are those of a World lit by `sizes`.
fn fits(tier: &Tier, sizes: &Sizes) -> bool {
    let words = |name: &str| tier.buffer(name).map_or(0, |made| made.bytes([1; 2]) / 4);
    let (faces, probes) = (sizes.voxels().pow(3) * layout::VOXEL_FACES, sizes.probes() * layout::PROBE_WORDS);
    // (behind the surfaces, those the field's stash keeps)
    words("gi.voxel_surface") >= u64::from(faces) * CLIPMAPS as u64
        && words("gi.voxel_radiance") == u64::from(faces) * CLIPMAPS as u64
        && words("gi.probes") == u64::from(probes) * CLIPMAPS as u64
        && words("gi.schedule") == u64::from(sizes.probes_per_frame)
}
