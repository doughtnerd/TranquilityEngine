//! The many lights' scene (`many_lights_host`) in a World with global illumination, and what a frame of it says of who is
//! lit by what: the kernels that ran, the words they were given, and the layers and volumes a surface reads.

#![allow(dead_code)]

use std::collections::HashMap;
use std::mem::offset_of;

use super::fog_host::Frame;
use super::kinds_host::COLOUR;
use super::many_lights_host::Lit;
use render_abi::tables::{gi_gather, gi_reflection_rays, many_lights, tier_flags};
use render_abi::{GlobalIllumination, WireRecord};
use render_core::kernels::gi::layout::{gi_view, gi_view_flags};
use render_core::graph::spec::{Binding, Source};
use render_device::{BindGroupId, BindingResource, BufferId, Caps, ComputePipelineId};
use render_shader::lighting::{bind, flag, LightRecord, LightingRow};

pub const WORLD: &str = "globalIllumination/world/chain";
pub const GATHER: &str = "globalIllumination/gather/chain";
pub const LAY: &str = "globalIllumination/draw/lay";
pub const KEEP: &str = "globalIllumination/colour/chain";
/// The most frames until every probe of the World was traced once, its pipelines made and its field merged.
pub const WARM: usize = 90;

const NONE: GlobalIllumination = GlobalIllumination {
    field_size: 0,
    field_steps: 64,
    field_atlas_bytes: 32 << 20,
    field_instances: 65536,
    field_meshes: 4096,
    voxel_size: 0,
    voxels_per_brick: 0,
    voxel_lights: 0,
    probe_grid: [0; 3],
    gather: gi_gather::WORLD_PROBES,
    probes_per_frame: 0,
    probe_rays: 32,
    gather_screen_steps: 0,
    reflection_rays: gi_reflection_rays::OFF,
    reserved: 0,
    gather_direction_share: 0.0,
    gather_trace_distance: 0.0,
    reflection_roughness_most: 0.0,
    reflection_trace_distance: 0.0,
};
/// The three tiers, as `gi/giRules.ts` has them.
pub const LOW: GlobalIllumination = GlobalIllumination {
    field_size: 128,
    field_steps: 32,
    voxel_size: 48,
    voxels_per_brick: 3,
    voxel_lights: 1,
    probe_grid: [24, 12, 24],
    probes_per_frame: 1024,
    ..NONE
};
pub const MEDIUM: GlobalIllumination = GlobalIllumination {
    field_size: 192,
    voxel_size: 48,
    voxels_per_brick: 2,
    voxel_lights: 2,
    probe_grid: [32, 16, 32],
    probes_per_frame: 2048,
    gather: gi_gather::SCREEN_PROBES,
    gather_screen_steps: 16,
    gather_direction_share: 0.5,
    gather_trace_distance: 4.0,
    reflection_rays: gi_reflection_rays::QUARTER,
    reflection_roughness_most: 0.4,
    reflection_trace_distance: 60.0,
    ..NONE
};
pub const HIGH: GlobalIllumination = GlobalIllumination {
    field_size: 256,
    voxel_size: 64,
    voxel_lights: 4,
    probes_per_frame: 4096,
    probe_rays: 64,
    gather: gi_gather::ADAPTIVE_PROBES,
    gather_screen_steps: 32,
    gather_direction_share: 1.0,
    reflection_rays: gi_reflection_rays::FULL,
    ..MEDIUM
};

/// What a view's kernels were told.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Told {
    /// Nothing of the frame before is its own.
    pub reset: bool,
    /// The steps a ray takes on the screen of the frame before: none where that is not kept.
    pub screen_steps: u32,
}

pub const BEGUN: Told = Told { reset: true, screen_steps: 0 };

/// The scene on a desktop device, lit by `gi` and no many lights; its first frame begun and not drawn.
pub fn lit(gi: GlobalIllumination, rects: &[[f32; 4]]) -> Lit {
    lit_on(super::many_lights_host::DESKTOP, gi, rects)
}

pub fn lit_on(caps: Caps, gi: GlobalIllumination, rects: &[[f32; 4]]) -> Lit {
    let mut lit = Lit::on(caps, rects);
    let settings = &mut lit.world.scene.host.settings;
    settings.many_lights = many_lights::OFF;
    settings.tier_flags &= !tier_flags::MANY_LIGHTS;
    set(&mut lit, gi);
    lit
}

/// The tier's from the next frame on.
pub fn set(lit: &mut Lit, gi: GlobalIllumination) {
    lit.world.scene.host.settings.tier_flags |= tier_flags::GLOBAL_ILLUMINATION;
    lit.world.scene.host.records = gi.encode().to_vec();
    lit.begin();
}

/// Frames until the World's probes are where the surfaces read them, and the views are gathered where they are.
pub fn until_shown(lit: &mut Lit) -> Frame {
    for _ in 0..WARM {
        let frame = lit.frame();
        if volumes(lit, &frame, 0) != 0 {
            return frame;
        }
    }
    panic!("{WARM} frames, and no light yet");
}

/// The scene drawn until its views go on from frame to frame.
pub fn warm(lit: &mut Lit) -> Frame {
    lit.end();
    until_shown(lit);
    (0..12).for_each(|_| drop(lit.frame()));
    lit.frame()
}

/// What each gathered view's kernels were told, in the order they ran.
pub fn told(lit: &Lit, frame: &Frame) -> Vec<Told> {
    views(lit, frame)
        .iter()
        .map(|words| Told {
            reset: words[gi_view::FLAGS as usize] & gi_view_flags::RESET != 0,
            screen_steps: words[gi_view::SCREEN_STEPS as usize],
        })
        .collect()
}

/// `GiViewParams` of each gathered view.
pub fn views(lit: &Lit, frame: &Frame) -> Vec<Vec<u32>> {
    let kernel = &render_core::kernels::gi::GATHER_INTEGRATE;
    let of_view = |binding: &&Binding| binding.source == Source::GraphOfView("gi.view");
    let at = kernel.bindings.iter().find(of_view).expect("the view's parameters").binding;
    runs(lit, frame, "gather_integrate").iter().map(|group| lit.written(frame, lit.buffer_of(*group, at))).collect()
}

/// `GiWorldParams`, in a frame that lit the World.
pub fn world(lit: &Lit, frame: &Frame) -> Vec<u32> {
    let group = runs(lit, frame, "probe_trace")[0];
    lit.written(frame, lit.buffer_of(group, 0))
}

/// The groups global illumination's kernel `name` ran with.
pub fn runs(lit: &Lit, frame: &Frame, name: &str) -> Vec<BindGroupId> {
    let runs = frame.log.computes.iter().flat_map(|pass| &pass.dispatches);
    runs.filter(|run| kernel(lit, run.pipeline) == name).map(|run| run.bind_groups[0]).collect()
}

/// The own name of the kernel that `pipeline` is of (`gi.probe_trace/kernel/probeTrace`).
pub fn kernel(lit: &Lit, pipeline: ComputePipelineId) -> &str {
    let label = &lit.world.scene.device.inner.compute_pipeline(pipeline).unwrap().label;
    label.split('/').next().unwrap().trim_start_matches("gi.")
}

/// The rows of light of the frame's first colour pass: of each view.
fn rows(lit: &Lit, frame: &Frame) -> Vec<Vec<u32>> {
    let passes = frame.passes(COLOUR);
    let Some(draw) = passes.iter().flat_map(|pass| &pass.draws).next() else { return Vec::new() };
    let BindingResource::Buffer { buffer, size, .. } = lit.world.entry(draw.bind_groups[3], bind::LIGHTING) else {
        panic!("a uniform")
    };
    lit.written(frame, buffer).chunks(size.next_multiple_of(256) as usize / 4).map(<[u32]>::to_vec).collect()
}

/// How many probe volumes the surfaces of view `at` read.
pub fn volumes(lit: &Lit, frame: &Frame, at: usize) -> u32 {
    let rows = rows(lit, frame);
    let Some(row) = rows.get(at) else { return 0 };
    let (counts, captures) = (offset_of!(LightingRow, counts) / 4, offset_of!(LightingRow, captures) / 4);
    if row[counts] & flag::PROBE_VOLUMES == 0 { 0 } else { row[captures + 2] }
}

/// Whether the surfaces of view `at` leave their lightmaps.
pub fn no_lightmaps(lit: &Lit, frame: &Frame, at: usize) -> bool {
    rows(lit, frame)[at][offset_of!(LightingRow, counts) / 4] & flag::GLOBAL_ILLUMINATION != 0
}

/// `lighting.screen_indirect.zw` of each of `views` views: the layers the gathered light is read from.
pub fn layers(lit: &Lit, frame: &Frame, views: usize) -> Vec<[i32; 2]> {
    let at = offset_of!(LightingRow, screen_indirect) / 4 + 2;
    rows(lit, frame).iter().take(views).map(|row| [row[at] as i32, row[at + 1] as i32]).collect()
}

/// The rectangles the frame laid light into its layers in.
pub fn laid(frame: &Frame) -> usize {
    frame.passes(LAY).iter().map(|pass| pass.draws.len()).sum()
}

/// The graph's name of each buffer the frame's kernels of the chains bound, and of the lay pass' blocks.
pub fn names(lit: &Lit, frame: &Frame) -> HashMap<BufferId, &'static str> {
    use render_core::kernels::gi as kernels;
    let all = [
        &kernels::LIGHT_GRID,
        &kernels::VOXEL_SURFACE,
        &kernels::VOXEL_LIGHT,
        &kernels::PROBE_TRACE,
        &kernels::PROBE_PUBLISH,
        &kernels::SCREEN_PROBE_PLACE,
        &kernels::SCREEN_PROBE_ADAPTIVE,
        &kernels::SCREEN_PROBE_TRACE,
        &kernels::GATHER_INTEGRATE,
        &kernels::REFLECTION_TRACE,
        &kernels::COLOR_COPY,
    ];
    let mut out = HashMap::new();
    for kernel in all {
        for group in runs(lit, frame, kernel.name.trim_start_matches("gi.")) {
            for binding in kernel.bindings {
                let (Source::Graph(name) | Source::GraphOfView(name)) = binding.source else { continue };
                if let BindingResource::Buffer { buffer, .. } = lit.world.entry(group, binding.binding) {
                    out.insert(buffer, name);
                }
            }
        }
    }
    for draw in frame.passes(LAY).iter().flat_map(|pass| &pass.draws) {
        out.insert(lit.buffer_of(draw.bind_groups[0], 0), "gi.lay");
    }
    out
}

/// The buffer the graph calls `name`, which a kernel of the World's bound this frame.
pub fn buffer(lit: &Lit, frame: &Frame, name: &str) -> BufferId {
    let names = names(lit, frame);
    *names.iter().find(|(_, held)| **held == name).unwrap_or_else(|| panic!("no kernel bound {name}")).0
}

/// The local lights' records a surface reads: where each stands and its colour.
pub fn records(lit: &Lit, frame: &Frame) -> Vec<([f32; 3], [f32; 3])> {
    let group = frame.passes(COLOUR)[0].draws[0].bind_groups[3];
    let words = lit.held(lit.buffer_of(group, bind::LIGHTS));
    let three = |words: &[u32]| [0, 1, 2].map(|at| f32::from_bits(words[at]));
    let colour = offset_of!(LightRecord, colour) / 4;
    let place = offset_of!(LightRecord, position) / 4;
    let records = words.chunks_exact(size_of::<LightRecord>() / 4).filter(|record| record[15] >> 8 != 0);
    records.map(|record| (three(&record[place..]), three(&record[colour..]))).collect()
}

/// The main sun's light in the first view's row.
pub fn sun(lit: &Lit, frame: &Frame) -> [f32; 3] {
    let at = offset_of!(LightingRow, suns) / 4 + 4;
    let row = &rows(lit, frame)[0];
    [0, 1, 2].map(|channel| f32::from_bits(row[at + channel]))
}
