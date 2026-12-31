//! What the clusters' shadow tests share: `clusters_frame_host`'s world with its instance a caster, a frame of it with what
//! the device recorded and was written, and the shadow kernels' passes, draws and bound buffers found in them.

#![allow(dead_code)]

use crate::clusters_frame_host::{World, AT};
use crate::gbuffer_host::common;
use render_abi::{drawable_flags, Drawable};
use render_core::passes::kinds::BuiltIn;
use render_core::Status;
use render_device::{BindingResource, BufferId};
use render_null::{ComputeRecord, DrawLog, DrawRecord};

pub const SHADOW_WALK: &str = "clustersShadowWalk/kernel/hierarchy";
pub const SHADOW_CUT: &str = "clustersShadowCut/kernel/clusters";
pub const SHADOW_BIN: &str = "clustersShadowBin/kernel/draws";

pub type Writes = Vec<(BufferId, u64, Vec<u8>)>;

pub fn computes<'a>(log: &'a DrawLog, label: &str) -> Vec<&'a ComputeRecord> {
    log.computes.iter().filter(|pass| pass.label == label).collect()
}

/// The draws of the passes labelled `label`: the indirect ones, or the others.
pub fn draws<'a>(log: &'a DrawLog, label: &str, indirect: bool) -> Vec<&'a DrawRecord> {
    let all = log.passes.iter().filter(|pass| pass.label == label).flat_map(|pass| pass.draws.iter());
    all.filter(|draw| draw.indirect.is_some() == indirect).collect()
}

/// The buffer bound at `binding` of a kernel's group.
pub fn bound(world: &World, pass: &ComputeRecord, binding: u32) -> BufferId {
    let group = pass.dispatches[0].bind_groups[0];
    let entries = world.scene.device.inner.bind_group(group).expect("a bind group");
    let entry = entries.iter().find(|entry| entry.binding == binding).unwrap_or_else(|| panic!("no binding {binding}"));
    match entry.resource {
        BindingResource::Buffer { buffer, .. } => buffer,
        other => panic!("binding {binding} is {other:?}"),
    }
}

/// The words written at byte `at` of `buffer` in `writes`.
pub fn written(writes: &Writes, buffer: BufferId, at: u64) -> Vec<u32> {
    let (_, _, bytes) = writes
        .iter()
        .find(|(id, offset, _)| *id == buffer && *offset == at)
        .unwrap_or_else(|| panic!("no write of the buffer at {at}"));
    bytes.chunks_exact(4).map(|word| u32::from_le_bytes([word[0], word[1], word[2], word[3]])).collect()
}

pub fn early(kinds: &BuiltIn) -> &render_core::passes::kinds::ClustersEarly {
    &kinds.1 .1 .1 .1 .1 .0
}

pub const CASTER: u16 = drawable_flags::VISIBLE | drawable_flags::CLUSTERED | drawable_flags::OCCLUDABLE | drawable_flags::CAST_SHADOW;

/// The cluster world, its instance a caster, the frame it was made in still begun.
pub fn casting(kinds: &mut BuiltIn) -> World {
    let mut world = World::new(kinds);
    world.flags(CASTER);
    world
}

/// The frame begun, or one more: what the device recorded in it and what it wrote.
pub fn run(world: &mut World, kinds: &mut BuiltIn, begun: bool) -> (DrawLog, Writes) {
    world.scene.device.inner.take_log();
    world.scene.device.take_writes();
    if !begun {
        world.begin();
    }
    assert_eq!(world.end(kinds), Status::Ok, "{:?}", world.scene.host.core.graph.error());
    (world.scene.device.inner.take_log(), world.scene.device.take_writes())
}

/// Moves the cluster instance `step` hundredths of a metre along x in the frame begun.
pub fn move_instance(world: &mut World, step: u32) {
    let mut at = [0.0f32; 16];
    at[0] = 1.0;
    at[5] = 1.0;
    at[10] = 1.0;
    at[15] = 1.0;
    at[12] = AT[0] + 0.01 * step as f32;
    at[13] = AT[1];
    at[14] = AT[2];
    let log_rows = world.scene.host.capacities.log_rows;
    common::write(
        &mut world.scene.host.core,
        Drawable::DESC.id,
        Drawable::world.index(),
        world.drawable,
        at,
        common::group("TRANSFORM"),
        log_rows,
    );
}
