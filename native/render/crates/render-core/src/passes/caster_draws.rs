//! What the two shadow passes share to draw the kinds' caster records (CM3's seam S0c): the cascade pass
//! (`passes/shadows.rs`) and the local maps' pass (`passes/local_shadows.rs`) plan each of their rows through the
//! frame's kinds ([`plan_row`]) and draw the records they get ([`ready`], [`draw`]), whichever kind made them. Each
//! pass keeps what is its own: its rows, its layers, its uniform and material records, its keys' bits of the view and
//! of the map, its pipelines.
//!
//! **A record's bits** ([`bits_of`]): `render_abi`'s `caster_key` bits as the caster's key has them. The kind states
//! the mesh's (`NORMAL`, `UV`, the colour bytes), the batch's (`FADE`), the material's (`CUTOUT`, `DOUBLE_SIDED`, the
//! UV set's turn) and the handedness ([`DrawRecord::raster`]); the pass adds the view's and the map's.
//!
//! **The instances.** A record whose instances are entries of the casters stage's streams
//! (`kinds::Instances::Packed`) draws from the pass's own buffers, which hold the entries from the pass's base on: a
//! record before the base is left out, and its first instance is counted from the base ([`plan_row`]). A record
//! whose instances a GPU pass wrote names its world matrices' buffer and, when its casters fade, their fades' buffer
//! (the pass's own fades are bound in its place otherwise, which a kind that does not fade never reads); the group
//! is made over them with the pass's instance layout, from the context's cache.
//!
//! **A kind's data** (`kinds::data`, ruling R111). A record of a kind with data of its own draws with a group 2 of
//! its kind's layout: the worlds and the fades (its kind's buffers, or the pass's own for instances of the casters
//! stage's), then the kind's buffers at bindings 8 on ([`KindData`], [`ready_with`]).

use alloc::vec::Vec;

use render_abi::tables::caster_key;
use render_device::{
    BindGroupId, BindGroupLayoutId, BindingResource, BufferId, Device, PassCommand, PipelineId,
};

use super::kinds::tables::CasterTables;
use super::kinds::{self, data, raster, streams, Buffers, CasterPlan, DrawRecord, Kinds, Range};
use super::CoreFrame;
use crate::gpu::{BindEntry, Label, PooledBuffer};
use crate::graph::PassId;
use crate::FrameContext;

/// The most commands a record of a mesh adds to a device pass (pipeline, material group, vertex and index buffers,
/// the draw). A record with streams (the mesh's, or its kind's own) or instances of its kind's own adds more
/// ([`Ready::commands`]).
pub(super) const RECORD_COMMANDS: usize = 5;

/// The casters' tables of a frame whose casters stage published no list: no range, no row.
pub(super) const NO_TABLES: CasterTables<'static> = CasterTables {
    range_batch: &[],
    range_first: &[],
    range_count: &[],
    batch_flags: &[],
    batch_mesh: &[],
    batch_material: &[],
    batch_submesh_first: &[],
    batch_submesh_count: &[],
    batch_material_count: &[],
    mesh_layout: &[],
    mesh_streams: &[],
    mesh_index_format: &[],
    submesh_start: &[],
    submesh_count: &[],
    submesh_slot: &[],
    material_surface: &[],
    material_flags: &[],
    material_texture: &[],
    material_rotation: &[],
    inst_world: &[],
};

/// Plans shadow row `row` (of cascade view row `view`) through the kinds into `records`, after those it holds: each
/// range of the row's list offered to the kinds in table order, then each kind's casters that are not ranges. The
/// records whose instances are the casters stage's are kept only from `instance_base` on, their first instance
/// counted from it. Returns how many records the row has.
#[allow(clippy::too_many_arguments)]
pub(super) fn plan_row<K: Kinds>(
    kinds: &mut K,
    frame: &FrameContext,
    tables: &CasterTables<'_>,
    row: usize,
    view: usize,
    instance_base: u32,
    records: &mut Vec<DrawRecord>,
    buffers: &mut Buffers,
) -> u32 {
    let before = records.len();
    let span = frame.casters.spans().get(row).copied().unwrap_or_default();
    let first_range = span.first_range.min(frame.casters.ranges);
    let last_range = first_range + span.ranges.min(frame.casters.ranges - first_range);
    let mut plan = CasterPlan {
        frame,
        tables,
        row,
        view,
        records,
        buffers,
    };
    for range in first_range..last_range {
        let at = range as usize;
        let (Some(&batch), Some(&first), Some(&count)) = (
            tables.range_batch.get(at),
            tables.range_first.get(at),
            tables.range_count.get(at),
        ) else {
            continue;
        };
        let range = Range {
            index: range,
            batch,
            flags: tables.batch_flags.get(batch as usize).copied().unwrap_or(0),
            first,
            count,
        };
        kinds.caster_range_draws(&range, &mut plan);
    }
    kinds.caster_draws(&mut plan);
    // the stage's instances are in the pass's buffers from its base on
    let mut kept = before;
    for at in before..records.len() {
        let mut record = records[at];
        if record.instance_buffers[0].is_none() {
            if record.first_instance < instance_base {
                continue;
            }
            record.first_instance -= instance_base;
        }
        records[kept] = record;
        kept += 1;
    }
    records.truncate(kept);
    (kept - before) as u32
}

// A shadow pass's full key of a caster's bits is put together in `shader_key` (`shader_key::caster`).

/// `record`'s `caster_key` bits (the module's notes): its variant's and its handedness.
pub(super) fn bits_of(record: &DrawRecord) -> u32 {
    let mut bits = u32::from(record.variant);
    if record.raster & raster::MIRRORED != 0 {
        bits |= caster_key::MIRRORED;
    }
    if record.raster & raster::SPLIT != 0 {
        bits |= caster_key::SPLIT;
    }
    bits
}

/// What a device pass has set, of what a caster's draw sets: a draw sets only what differs.
#[derive(Clone, Copy, Debug)]
pub(super) struct Bound {
    pipeline: PipelineId,
    material: BindGroupId,
    /// The vertex buffers, each at its slot, and the index buffer with its format (`kinds::streams`).
    buffers: streams::Bound,
    instances: BindGroupId,
}

impl Bound {
    /// A device pass that has set the instances' group `instances` (a row's start) and nothing of a draw.
    pub(super) fn new(instances: BindGroupId) -> Self {
        Bound {
            pipeline: PipelineId::NULL,
            material: BindGroupId::NULL,
            buffers: streams::Bound::new(),
            instances,
        }
    }
}

/// A caster record with everything of the device it draws with found ([`ready`]).
#[derive(Clone, Copy, Debug)]
pub(super) struct Ready {
    /// Its vertices, its indices (none: not indexed), the mesh's streams its mask names, and its kind's own stream.
    buffers: streams::Sources,
    /// The record's stream mask (`DrawRecord::streams`): which of the mesh's streams the draw binds.
    mask: u16,
    instances: BindGroupId,
    /// Null: a direct draw.
    indirect: BufferId,
}

impl Ready {
    /// The commands the record adds at most to a device pass that has set `bound`.
    pub(super) fn commands(&self, bound: &Bound) -> usize {
        RECORD_COMMANDS
            + self.buffers.more_commands(self.mask)
            + usize::from(self.instances != bound.instances)
    }
}

/// The pass's own instances, for [`ready`]: the group a row starts with, the layout it was made with (binding 0 the
/// world matrices, binding 1 the fades), the pass's fades, and the label a group over a kind's buffers gets.
#[derive(Clone, Copy)]
pub(super) struct Instances<'a> {
    pub group: BindGroupId,
    pub layout: BindGroupLayoutId,
    pub fades: Option<PooledBuffer>,
    pub label: Label<'a>,
}

/// A shadow pass's own of the kinds' data (`kinds::data`), for [`ready_with`]: its group 2 layout for each key kind,
/// and its own world matrices, which a record with data whose instances are the casters stage's draws from.
#[derive(Clone, Copy)]
pub(super) struct KindData<'a> {
    pub groups: &'a data::Groups,
    pub worlds: Option<PooledBuffer>,
}

/// [`ready_with`] for a pass that binds no kind's data: a record that names data is left out.
pub(super) fn ready<D: Device>(
    buffers: &Buffers,
    frame: &mut CoreFrame<'_, D>,
    pass: PassId,
    own: &Instances<'_>,
    record: &DrawRecord,
) -> Option<Ready> {
    ready_of(buffers, frame, pass, own, None, record)
}

/// Finds what `record` draws with in the shadow row whose graph pass is `pass`: its mesh's buffers (or its kind's
/// own), its stream, the group of its instances (with its kind's data, of its kind's layout: `kinds`) and its
/// indirect arguments. `None` leaves the caster out (the row is then not whole): a mesh not committed yet, of
/// another layout than the record states or without a stream the record's mask names, a record of buffers of its
/// kind's own that names a mesh stream, an index range past the mesh's, a buffer the pass does not have (one of its
/// kind's data the record does not name is one), a kind whose data layout was refused.
pub(super) fn ready_with<D: Device>(
    buffers: &Buffers,
    frame: &mut CoreFrame<'_, D>,
    pass: PassId,
    own: &Instances<'_>,
    kinds: &KindData<'_>,
    record: &DrawRecord,
) -> Option<Ready> {
    ready_of(buffers, frame, pass, own, Some(kinds), record)
}

fn ready_of<D: Device>(
    buffers: &Buffers,
    frame: &mut CoreFrame<'_, D>,
    pass: PassId,
    own: &Instances<'_>,
    kinds: Option<&KindData<'_>>,
    record: &DrawRecord,
) -> Option<Ready> {
    // group 2 as the record's kind has it: the layout, and how many buffers of the kind's it binds
    let (layout, kind_buffers) = match kinds {
        Some(kinds) => kinds.groups.of(record.kind)?,
        None if record.data[0].is_none() => (own.layout, 0),
        None => return None,
    };
    let (vertex, index, mesh_streams) = match record.geometry() {
        kinds::Geometry::Mesh { row, handle } => {
            let mesh = frame.geometry.get(row, handle)?;
            let index_bytes = if record.index_u32 { 4 } else { 2 };
            let end = (u64::from(record.index_start) + u64::from(record.index_count)) * index_bytes;
            if mesh.layout != record.layout || end > u64::from(mesh.index_bytes) {
                return None;
            }
            (
                mesh.vertex,
                mesh.index,
                mesh.streams_of(record.streams)?,
            )
        }
        kinds::Geometry::Own { vertex, index } => {
            if record.streams & streams::VERTEX_BUFFERS != 0 {
                return None;
            }
            let targets = frame.graph.targets(pass)?;
            (
                buffers.resolve(vertex, &targets)?.id,
                buffers
                    .resolve(index, &targets)
                    .map_or(BufferId::NULL, |index| index.id),
                [streams::At::NONE; streams::MESH_STREAMS],
            )
        }
    };
    let mut ready = Ready {
        buffers: streams::Sources {
            vertex: streams::At::whole(vertex),
            index: streams::At::whole(index),
            mesh: mesh_streams,
            own: streams::At::NONE,
        },
        mask: record.streams,
        instances: own.group,
        indirect: BufferId::NULL,
    };
    if record.stream.is_none()
        && record.instance_buffers[0].is_none()
        && record.indirect.is_none()
        && kind_buffers == 0
    {
        return Some(ready);
    }
    let targets = frame.graph.targets(pass)?;
    if !record.stream.is_none() {
        ready.buffers.own = streams::At::whole(buffers.resolve(record.stream, &targets)?.id);
    }
    if !record.indirect.is_none() {
        ready.indirect = buffers.resolve(record.indirect, &targets)?.id;
    }
    if !record.instance_buffers[0].is_none() || kind_buffers != 0 {
        // the worlds: the kind's own buffer, or the pass's beside the kind's data
        let worlds = if record.instance_buffers[0].is_none() {
            kinds?.worlds?
        } else {
            buffers.resolve(record.instance_buffers[0], &targets)?
        };
        let fades = buffers
            .resolve(record.instance_buffers[1], &targets)
            .or(own.fades)?;
        let whole = |buffer: PooledBuffer, binding| BindEntry {
            binding,
            resource: BindingResource::Buffer {
                buffer: buffer.id,
                offset: 0,
                size: 0,
            },
            generation: buffer.generation,
        };
        let mut entries = [BindEntry::default(); 2 + data::MOST];
        entries[0] = whole(worlds, 0);
        entries[1] = whole(fades, 1);
        for (at, slot) in record.data[..kind_buffers].iter().enumerate() {
            let buffer = buffers.resolve(*slot, &targets)?;
            entries[2 + at] = whole(buffer, data::FIRST + at as u32);
        }
        ready.instances = frame
            .gpu
            .bind_group(
                frame.device,
                own.label,
                layout,
                &entries[..2 + kind_buffers],
            )
            .ok()?;
    }
    Some(ready)
}

/// Adds `record`'s draw with `pipeline` and the material group `material` (group 1) to a device pass's commands,
/// setting only what differs from `bound`. Returns the triangles an indirect draw states (0 for a direct one), for
/// the pass to count once the device recorded it (`passes::Drawn::indirect`).
pub(super) fn draw(
    commands: &mut Vec<PassCommand>,
    bound: &mut Bound,
    pipeline: PipelineId,
    material: BindGroupId,
    record: &DrawRecord,
    ready: &Ready,
) -> u32 {
    if bound.pipeline != pipeline {
        commands.push(PassCommand::SetPipeline(pipeline));
        bound.pipeline = pipeline;
    }
    if bound.material != material {
        commands.push(PassCommand::SetBindGroup {
            index: 1,
            group: material,
            offset_first: 0,
            offset_count: 0,
        });
        bound.material = material;
    }
    if bound.instances != ready.instances {
        commands.push(PassCommand::SetBindGroup {
            index: 2,
            group: ready.instances,
            offset_first: 0,
            offset_count: 0,
        });
        bound.instances = ready.instances;
    }
    streams::bind(
        commands,
        &mut bound.buffers,
        &ready.buffers,
        ready.mask,
        record.index_u32,
    );
    let indexed = !ready.buffers.index.is_none();
    commands.push(match (ready.indirect.is_null(), indexed) {
        (true, true) => PassCommand::DrawIndexed {
            first_index: record.index_start,
            index_count: record.index_count,
            base_vertex: record.base_vertex,
            first_instance: record.first_instance,
            instance_count: record.instances,
        },
        (true, false) => PassCommand::Draw {
            first_vertex: record.index_start,
            vertex_count: record.index_count,
            first_instance: record.first_instance,
            instance_count: record.instances,
        },
        (false, true) => PassCommand::DrawIndexedIndirect {
            buffer: ready.indirect,
            offset: u64::from(record.indirect_offset),
        },
        (false, false) => PassCommand::DrawIndirect {
            buffer: ready.indirect,
            offset: u64::from(record.indirect_offset),
        },
    });
    if ready.indirect.is_null() {
        0
    } else {
        record.triangles
    }
}
