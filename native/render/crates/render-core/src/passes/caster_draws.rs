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
//! stage's), then the kind's buffers at bindings 8 on ([`Instances`], [`ready`]). Both passes' own entries of the
//! group are the same ([`instance_entries`]).

use alloc::vec::Vec;

use render_abi::tables::{caster_key, gpu};
use render_device::{
    shader_stage, BindGroupId, BindGroupLayoutEntry, BindingResource, BindingType, BufferId,
    Device, PassCommand, PipelineId,
};

use super::kinds::registry::{own, HOST_BUFFERS_MOST};
use super::kinds::tables::CasterTables;
use super::kinds::{
    self, data, raster, streams, Buffers, CasterPlan, DrawRecord, HostBuffer, Kinds, Range,
};
use super::CoreFrame;
use crate::gpu::{BindEntry, Label, PooledBuffer};
use crate::graph::PassId;
use crate::refused::Of;
use crate::FrameContext;

/// The most commands a record of a mesh adds to a device pass (pipeline, material group, vertex and index buffers,
/// the draw). A record with streams (the mesh's, or its kind's own) or instances of its kind's own adds more
/// ([`Ready::commands`]).
pub(super) const RECORD_COMMANDS: usize = 5;

/// The entries of a caster pass's material group: its record, its alpha texture and sampler, then a material's own
/// (`own::ENTRIES`; seam S0h), the same binding numbers as in the scene passes' group 1. **A stage's counts**
/// (`own::STAGE_MOST`, 16 of each): the fragment stage reads 9 textures and 9 samplers of this group (the alpha's
/// and the material's own eight), the vertex stage 8 and 8.
pub(super) const MATERIAL_ENTRIES: usize = 3 + own::ENTRIES;
/// A material's own entries among them ([`Own::entries`]).
pub(super) const OWN_ENTRIES: usize = own::ENTRIES;
const _: () = assert!(MATERIAL_ENTRIES <= crate::gpu::MAX_ENTRIES);
// the fragment stage: the alpha texture and the material's own eight
const _: () = assert!(1 + own::ENTRIES / 2 <= own::STAGE_MOST);
const _: () = assert!(own::VERTEX_TEXTURES_LEFT == own::STAGE_MOST - own::ENTRIES / 2);

/// A caster pass's layout entries of group 1: `first` (bindings 0 to 2), then a material's own.
pub(super) fn material_layout(
    first: [BindGroupLayoutEntry; 3],
) -> [BindGroupLayoutEntry; MATERIAL_ENTRIES] {
    let mut entries = [first[0]; MATERIAL_ENTRIES];
    entries[..3].copy_from_slice(&first);
    entries[3..].copy_from_slice(&own::layout_entries());
    entries
}

/// What a caster pass keeps to bind a material row's own block and textures (`kinds::registry::own`): the zeroes
/// of its device, the host's buffers given for the frame, and the rows it refused since its last setup.
#[derive(Debug)]
pub(super) struct Own {
    zeroes: Option<PooledBuffer>,
    given: [HostBuffer; HOST_BUFFERS_MOST],
    given_count: usize,
    refusals: u32,
    refused: Option<(u32, own::Short)>,
}

impl Default for Own {
    fn default() -> Self {
        Own {
            zeroes: None,
            given: [HostBuffer::default(); HOST_BUFFERS_MOST],
            given_count: 0,
            refusals: 0,
            refused: None,
        }
    }
}

impl Own {
    /// From the pass's setup: takes the host's buffers given for this frame, and hands the kinds what the frame
    /// before refused (named `pass`). Allocates nothing.
    pub(super) fn setup<K: Kinds>(&mut self, kinds: &mut K, pass: &str) {
        let given = kinds.host_buffers();
        self.given_count = given.len().min(HOST_BUFFERS_MOST);
        self.given[..self.given_count].copy_from_slice(&given[..self.given_count]);
        if let Some((row, short)) = self.refused.take() {
            match short {
                own::Short::DrawTexture(_) | own::Short::DrawShape(_) => kinds.refuse(
                    self.refusals,
                    format_args!("a draw of material row {row} casts no shadow in {pass}: {short}"),
                ),
                _ => kinds.refuse(
                    self.refusals,
                    format_args!("material row {row} casts no shadow in {pass}: {short}"),
                ),
            }
            self.refusals = 0;
        }
    }

    /// A new device: its buffers are gone.
    pub(super) fn attach(&mut self) {
        self.zeroes = None;
    }

    /// The zeroes on this device, made when they are not. False when the device refused.
    pub(super) fn upload<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> bool {
        self.zeroes = own::zeroes(frame, self.zeroes);
        self.zeroes.is_some()
    }

    /// The own entries of material row `row` (0: zeroes and the white fallback), with a draw's own textures `draw`
    /// in their slots (`DrawRecord::with_textures`; zeroes: the row's), in the shape `arrays` of the draw's kind
    /// (`kinds::arrays`; 0: every slot plain), and the samplers' generation `samplers`. `None` when something is
    /// short; a block or a texture the row or the draw names that is not there is kept for the next
    /// [`Self::setup`] to hand on.
    pub(super) fn entries<D: Device>(
        &mut self,
        frame: &mut CoreFrame<'_, D>,
        row: u32,
        draw: [u32; render_shader::geometry::bind::DRAW_TEXTURES],
        arrays: u8,
        samplers: u32,
    ) -> Option<[BindEntry; own::ENTRIES]> {
        let zeroes = self.zeroes?;
        let of_row = own::Row::of(frame.frame, row as usize);
        match own::entries(
            frame,
            &self.given[..self.given_count],
            zeroes,
            &of_row,
            draw,
            arrays,
            samplers,
        ) {
            Ok(entries) => Some(entries),
            Err(own::Short::Device) => None,
            Err(short) => {
                self.refusals += 1;
                self.refused = Some((row, short));
                None
            }
        }
    }
}

/// Says that the row `record` is cast with casts no shadow, when the device refused its group (the calls since the
/// caller's `GpuContext::leave_refused`); false when it refused nothing: the group is there (`made`: a refusal of
/// before is over), waits for a texture, or names what is not there ([`Own::entries`]). `name`: what the pass's
/// refusals are kept under, with the row and the draw's own textures.
pub(super) fn say_material<D: Device>(
    frame: &mut CoreFrame<'_, D>,
    name: &str,
    record: &DrawRecord,
    made: bool,
) -> bool {
    let row = if record.own != 0 {
        record.own
    } else {
        record.material
    };
    let of = Of::draw(row, record.textures);
    if made {
        frame.frame.results.made(name, of);
        return false;
    }
    super::say_material(frame, name, of, "casts no shadow")
}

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
    batch_fade: &[],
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
    material_surface_flags: &[],
    material_shader: super::kinds::tables::MaterialShader::NONE,
    inst_world: &[],
};

/// Plans shadow row `row` (of cascade view row `view`) through the kinds into `records`, after those it holds: each
/// range of the row's list offered to the kinds in table order, then each kind's casters that are not ranges. The
/// records whose instances are the casters stage's are kept only from `instance_base` on, their first instance
/// counted from it. Returns how many records the row has, and how many `records` had no room for.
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
) -> (u32, u32) {
    let before = records.len();
    let span = frame.casters.spans().get(row).copied().unwrap_or_default();
    let first_range = span.first_range.min(frame.casters.ranges);
    let last_range = first_range + span.ranges.min(frame.casters.ranges - first_range);
    let mut plan = CasterPlan {
        frame,
        tables,
        row,
        view,
        instance_base,
        records,
        buffers,
        left_out: 0,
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
    let left_out = plan.left_out;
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
    ((kept - before) as u32, left_out)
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

/// The bits of the draw `record` is on the other side of a crossfade, `None` for one that has no other side: a
/// fading draw's without `FADE` (the correctness review's C13), and a whole draw's with it where its batch has a
/// twin ([`raster::TWIN`], K60). **A shadow pass asks for this key beside the draw's own** (`scene::beside` for the
/// scene passes), so its shadow is drawn in the frame a fade ends and in the frame one starts. `bits` is the draw's.
pub(super) fn beside(record: &DrawRecord, bits: u32) -> Option<u32> {
    let fades = bits & caster_key::FADE != 0;
    (fades || record.raster & raster::TWIN != 0).then_some(bits ^ caster_key::FADE)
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

    /// The draw of the arguments in `buffer`, whose instances the pass's own kernels counted (the virtual shadow maps'
    /// pairs), whatever the record's.
    pub(super) fn with_indirect(mut self, buffer: BufferId) -> Self {
        self.indirect = buffer;
        self
    }
}

/// Group 2's own entries in both shadow passes: the world matrices and the fades, read by the vertex stage. The two
/// storage buffers the caster templates bind themselves (`kinds::data`, "The limit").
pub(super) const fn instance_entries() -> [BindGroupLayoutEntry; 2] {
    const fn storage(min_size: u64) -> BindingType {
        BindingType::StorageBuffer {
            read_only: true,
            dynamic_offset: false,
            min_size,
        }
    }
    [
        BindGroupLayoutEntry {
            binding: 0,
            visibility: shader_stage::VERTEX,
            ty: storage(gpu::INSTANCE_WORLD_BYTES as u64),
        },
        BindGroupLayoutEntry {
            binding: 1,
            visibility: shader_stage::VERTEX,
            ty: storage(gpu::INSTANCE_FADE_BYTES as u64),
        },
    ]
}
const _: () = assert!(instance_entries().len() <= data::OWN_STORAGE_MOST);

/// The pass's own instances, for [`ready`]: the group a row starts with (the pass's worlds at binding 0 and its fades
/// at binding 1), group 2's layout for each key kind (the pass's own, then the kind's data: `kinds::data`), the
/// pass's worlds and fades, which a group made for a record binds where the record names none of its kind's, and the
/// label such a group gets.
#[derive(Clone, Copy)]
pub(super) struct Instances<'a> {
    pub group: BindGroupId,
    pub layouts: &'a data::Groups,
    pub worlds: Option<PooledBuffer>,
    pub fades: Option<PooledBuffer>,
    pub label: Label<'a>,
}

/// Finds what `record` draws with in the shadow row whose graph pass is `pass`: its mesh's buffers (or its kind's
/// own), its stream, the group of its instances (with its kind's data, of its kind's layout: `own.layouts`) and its
/// indirect arguments. `None` leaves the caster out (the row is then not whole): a mesh not committed yet, of
/// another layout than the record states or without a stream the record's mask names, a record of buffers of its
/// kind's own that names a mesh stream, an index range past the mesh's, a buffer the pass does not have (one of its
/// kind's data the record does not name is one), a kind whose data layout was refused.
pub(super) fn ready<D: Device>(
    buffers: &Buffers,
    frame: &mut CoreFrame<'_, D>,
    pass: PassId,
    own: &Instances<'_>,
    record: &DrawRecord,
) -> Option<Ready> {
    // group 2 as the record's kind has it: the layout, and how many buffers of the kind's it binds
    let (layout, kind_buffers) = own.layouts.of(record.kind)?;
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
            own.worlds?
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
            // left out: counted, and the group said by its label (`GpuContext::take_refused`)
            .map_err(|_| frame.pipelines.skip())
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
