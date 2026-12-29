//! A terrain's details: grass cards and scattered meshes (task D17a part 2; `crate::terrain::details` says who does
//! what, where the instances are and what table 30 has no column for).
//!
//! **One pass of its own**, [`FRAME_PASS`], before the shadow passes: it uploads the frame's records ([`FRAME`]) and
//! keeps the instances' buffer ([`SLOTS`]) a copy of the host's, device to device: whole when the copy is new or
//! the host's buffer is another, else the ranges of the rows written this frame and of the rows that draw for the
//! first time. A steady frame copies nothing and uploads the records alone.
//!
//! **The draws.** In a view, one instanced draw a row of table 30 and submesh of its mesh, of the rows the view's
//! planes and the kind's distance do not rule out: the row's mesh from the mesh table (its streams bound as a mesh
//! draw's), the row's slots as its instances, the material row the submesh's slot is at in the row's run. In a
//! shadow row that draws movers, the same of the rows that cast (`details::feed` says why the movers' passes).
//! A material is read as a mesh draw reads it: opaque or cut out, one- or two-sided, its maps, its vertex colours
//! where it says so, its own shader's code (which moves nothing of a detail, ruling R132; in a shadow map it is
//! shown no tangent and no second UV set).
//!
//! **The template's instance.** The chunks say where a vertex is from the details' buffers alone; the instance
//! buffer the templates bind ([`INSTANCE`], the casters' [`WORLDS`]) is one record nobody reads, there because a
//! draw's instance index is its instance's slot, not a packed instance's.

use alloc::vec::Vec;

use render_abi::tables::{
    caster_key, material_flags, material_surface, mesh_streams, mesh_vertex_layout, pass_name, surface_flags,
};
use render_abi::TerrainDetail;
use render_device::{BufferCopy, BufferId, Device};
use render_shader::geometry::GeometryVariant;

use super::mesh::{brings_code, CASTER_HASHED};
use super::registry::HOST_BUFFERS_MOST;
use super::streams::VERTEX_BUFFERS;
use super::{
    key, Buffer, BufferSlot, CasterPlan, DataLayout, DrawRecord, Hook, Hooks, HostBuffer, Instances, Kind, Run,
    Setup, ShaderWords, ViewPlan, BASE_MAP, CASTER_COLOUR, CASTER_TURN,
};
use crate::graph::spec::Given;
use crate::graph::{BufferDecl, GraphState, PassId};
use crate::passes::CoreFrame;
use crate::pipeline::keys::Pass;
use crate::results::SaidIn;
use crate::terrain::details::chunks::{CASTER_VERTEX, SURFACE, VARYINGS, VERTEX};
use crate::terrain::details::layout::{DETAIL_FRAME_WORDS, DETAIL_SLOT_BYTES};
use crate::terrain::details::names::{FRAME, FRAME_PASS, INSTANCE, SLOTS, WORLDS};
use crate::terrain::details::plan::{LeftOut, Plan, Row};
use crate::{Capacities, FrameContext, Status};

const INSTANCE_BYTES: u64 = render_shader::geometry::INSTANCE_STRIDE as u64;
const WORLD_BYTES: u64 = 64;
const ERROR_SEVERITY_PASS: u8 = 1;
/// The ranges one frame copies at most; past them the whole buffer is copied once.
const COPIES_MOST: usize = 64;

/// The error record's `text_id` of the details' first reason ("td"); the reasons follow in [`LeftOut`]'s order
/// (rows, buffers), with the count as `arg`.
pub const LEFT_OUT_TEXT: u32 = 0x7464_0001;

/// The host's buffers as the last frame's setup had them: a camera's draws are planned before any setup
/// (`passes/scene.rs`' `plan`), where the frame's own list is not to be had, so the plan is built from these, and a
/// buffer that is new draws from the frame after its first.
#[derive(Debug)]
struct Seen {
    list: [HostBuffer; HOST_BUFFERS_MOST],
    count: usize,
}

impl Default for Seen {
    fn default() -> Self {
        Seen { list: [HostBuffer::default(); HOST_BUFFERS_MOST], count: 0 }
    }
}

/// The buffer of `handle` among `host`, when it is there.
fn given(host: &[HostBuffer], handle: u32) -> Option<Given> {
    host.iter().find(|buffer| buffer.handle == handle && handle != 0).map(|buffer| buffer.given)
}

impl Seen {
    fn take(&mut self, host: &[HostBuffer]) {
        self.count = host.len().min(self.list.len());
        self.list[..self.count].copy_from_slice(&host[..self.count]);
    }

    fn given(&self, handle: u32) -> Option<Given> {
        given(&self.list[..self.count], handle)
    }
}

/// A terrain's details.
#[derive(Debug, Default)]
pub struct TerrainDetails {
    plan: Plan,
    seen: Seen,
    frame_pass: PassId,
    /// The host's buffer of the frame's instances as this frame's setup was given it; `None`: the host took it
    /// back, and [`SLOTS`]' copy is all there is.
    source: Option<Given>,
    /// The host's buffer [`SLOTS`] is a copy of.
    copied: Given,
    /// Bit `row`: [`SLOTS`] holds the row's range as the host last wrote it.
    held: Vec<u32>,
    /// Whole copies and ranges copied since the core started.
    copies: [u32; 2],
    /// What was left out when it was last reported, in the host's World `world`.
    said: LeftOut,
    world: SaidIn,
}

/// Words as the bytes a buffer holds (the targets are little-endian: wasm, and the hosts the tests run on).
fn bytes<T: Copy>(words: &[T]) -> &[u8] {
    // SAFETY: `T` is a `u32` or an `f32` here: no padding, and `u8` has no alignment to meet.
    unsafe { core::slice::from_raw_parts(words.as_ptr().cast(), core::mem::size_of_val(words)) }
}

/// What a view draws of a material row, as a mesh's draw reads it (`super::mesh`): its geometry variant bits beside
/// the mesh's, the maps it is planned with and whether it cannot draw without its base colour's. `None`: left out
/// (a blended or transmissive surface, or one the core frame cannot compose).
fn view_surface(plan: &ViewPlan<'_>, material: u32, of_mesh: u16, has_colour: bool) -> Option<(u16, u8, bool)> {
    let c = plan.tables;
    if material == 0 {
        return Some((of_mesh, 0, false));
    }
    let at = material as usize;
    let surface = c.material_surface[at];
    let bits = c.material_surface_flags[at];
    if (surface != material_surface::OPAQUE && surface != material_surface::CUTOUT)
        || bits & surface_flags::CORE_COMPOSES == 0
    {
        return None;
    }
    let mut variant = of_mesh;
    if surface == material_surface::CUTOUT {
        variant |= GeometryVariant::CUTOUT;
    }
    if c.material_flags[at] & material_flags::DOUBLE_SIDED != 0 {
        variant |= GeometryVariant::TWO_SIDED;
    }
    if bits & surface_flags::NORMAL_MAP_GREEN_DOWN != 0 {
        variant |= GeometryVariant::NORMAL_MAP_GREEN_DOWN;
    }
    if bits & surface_flags::NORMAL_MAP_OBJECT_SPACE != 0 {
        variant |= GeometryVariant::NORMAL_MAP_OBJECT_SPACE;
    }
    // read with a cutout alone (the variant drops it otherwise)
    if bits & surface_flags::HASHED_ALPHA != 0 {
        variant |= GeometryVariant::ALPHA_HASHED;
    }
    // the mesh's colours multiply the base colour where the material says so
    if has_colour && bits & surface_flags::VERTEX_COLOR != 0 {
        variant |= GeometryVariant::VERTEX_COLOR;
    }
    // the maps the row's last binding bound, of the textures it still names
    let mut maps = plan.maps(material);
    for (texture, handles) in c.material_textures.iter().enumerate() {
        if handles.get(at).is_none_or(|&handle| handle == 0) {
            maps &= !(1 << texture);
        }
    }
    // a cutout reads its alpha from its base colour texture: planned with it, drawn only when it is bound
    let needs_base = surface == material_surface::CUTOUT
        && variant & GeometryVariant::UV != 0
        && c.material_textures[0].get(at).is_some_and(|&handle| handle != 0);
    if needs_base {
        maps |= BASE_MAP;
    }
    Some((variant, maps, needs_base))
}

impl TerrainDetails {
    /// The module of the core frame its pass is declared before: the shadow passes, which draw its casters.
    pub const BEFORE: Pass = Pass::Shadows;

    /// The frame's details, and what was left out.
    pub fn plan(&self) -> &Plan {
        &self.plan
    }

    /// The whole copies of the host's buffer and the ranges copied since the core started.
    pub fn copies(&self) -> [u32; 2] {
        self.copies
    }

    fn build(&mut self, frame: &FrameContext) {
        let seen = &self.seen;
        self.plan.build(frame, |handle| seen.given(handle));
    }

    /// Reports what the frame left out on the error ring, once a World for each set of counts: `text_id`
    /// [`LEFT_OUT_TEXT`] plus the reason, `arg` how many.
    fn say<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) {
        let left = self.plan.left_out;
        if self.world.moved(&frame.frame.results) {
            self.said = LeftOut::default();
        }
        if left == self.said {
            return;
        }
        let counts = |l: LeftOut| [l.rows, l.buffers];
        for (reason, (now, said)) in counts(left).into_iter().zip(counts(self.said)).enumerate() {
            if now != said && now != 0 {
                frame.frame.results.push_error(&render_abi::Error {
                    severity: ERROR_SEVERITY_PASS,
                    code: Status::BadArgument as u16,
                    text_id: LEFT_OUT_TEXT + reason as u32,
                    arg: now,
                });
            }
        }
        self.said = left;
    }

    fn holds(&self, row: u32) -> bool {
        self.held.get(row as usize / 32).is_some_and(|word| word >> (row % 32) & 1 != 0)
    }

    fn hold(&mut self, row: u32, on: bool) {
        if let Some(word) = self.held.get_mut(row as usize / 32) {
            *word = if on { *word | 1 << (row % 32) } else { *word & !(1 << (row % 32)) };
        }
    }

    /// Keeps [`SLOTS`] a copy of the host's buffer (the module's notes). True unless the device refused.
    fn copy<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>, slots: BufferId, fresh: bool) -> bool {
        // a row written this frame may hold other instances: the copy's range is not the host's any more
        let written = frame.frame.scene.written(TerrainDetail::DESC.id);
        let mut whole = fresh || written.whole;
        if !written.whole {
            // SAFETY: inside the frame that published the scene's written rows.
            for &row in unsafe { written.rows() } {
                self.hold(row, false);
            }
        }
        let Some(source) = self.source else {
            // the host took its buffer back: the copy holds what it held. A new copy holds zeros, which draw
            // nothing (a head of density 0)
            if fresh {
                self.copied = Given::default();
                self.held.fill(0);
            }
            return true;
        };
        whole |= self.copied != source;
        let mut ranges = [(0u32, 0u32); COPIES_MOST];
        let mut count = 0;
        if !whole {
            for at in 0..self.plan.rows().len() {
                let row = self.plan.rows()[at];
                if self.holds(row.row) {
                    continue;
                }
                if count == COPIES_MOST {
                    whole = true;
                    break;
                }
                // the row's head, then its instances
                ranges[count] = (row.first - 1, row.count + 1);
                count += 1;
            }
        }
        if !whole && count == 0 {
            return true;
        }
        let device = &mut *frame.device;
        let size = source.size & !3;
        let copied = device.encoder_begin("terrainDetailsFrame/copy/slots").is_ok_and(|encoder| {
            let mut copied = true;
            let mut one = |offset: u64, size: u64| {
                let copy =
                    BufferCopy { source: source.buffer, source_offset: offset, destination: slots, destination_offset: offset, size };
                copied &= device.buffer_copy(encoder, &copy).is_ok();
            };
            if whole {
                one(0, size);
            } else {
                for &(first, slots) in &ranges[..count] {
                    one(u64::from(first) * DETAIL_SLOT_BYTES, u64::from(slots) * DETAIL_SLOT_BYTES);
                }
            }
            device.submit(encoder).is_ok() && copied
        });
        if !copied {
            // tried again next frame, whole
            self.copied = Given::default();
            self.held.fill(0);
            return false;
        }
        if whole {
            self.copied = source;
            self.held.fill(0);
            self.copies[0] += 1;
        } else {
            self.copies[1] += count as u32;
        }
        for at in 0..self.plan.rows().len() {
            let row = self.plan.rows()[at].row;
            self.hold(row, true);
        }
        true
    }

    /// [`FRAME_PASS`]'s work: the frame's records each frame, the instances' copy, the casters' matrix when its
    /// buffer is new.
    fn upload<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> Status {
        let Some(targets) = frame.graph.targets(self.frame_pass) else {
            return Status::Ok;
        };
        let id = |name| targets.buffer(name).map(|buffer| buffer.id);
        let (records, slots, worlds) = (id(FRAME), id(SLOTS), id(WORLDS));
        let (fresh_slots, fresh_worlds) = (!frame.graph.history_valid(SLOTS), !frame.graph.history_valid(WORLDS));
        let mut ok = true;
        if let Some(records) = records {
            let words = self.plan.words();
            let words = if words.is_empty() { &[0u32; DETAIL_FRAME_WORDS][..] } else { words };
            ok &= frame.device.buffer_write(records, 0, bytes(words)).is_ok();
        }
        if let (Some(worlds), true) = (worlds, fresh_worlds) {
            let identity: [f32; 16] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
            ok &= frame.device.buffer_write(worlds, 0, bytes(&identity)).is_ok();
        }
        if let Some(slots) = slots {
            ok &= self.copy(frame, slots, fresh_slots);
        }
        self.say(frame);
        if ok {
            Status::Ok
        } else {
            Status::Device
        }
    }

    /// A record of `row`'s mesh over its slots, but for its index range, its instance buffer and its surface.
    fn record(row: &Row, streams: u16, slots: &mut dyn FnMut(Buffer) -> BufferSlot) -> DrawRecord {
        let data = [slots(Buffer::Graph(FRAME)), slots(Buffer::Graph(SLOTS))];
        DrawRecord::mesh(key::TERRAIN_DETAILS, row.mesh_row, row.mesh_handle)
            .with_vertices(row.layout, streams, row.index_u32)
            .with_data(&data)
    }
}

impl Kind for TerrainDetails {
    const NAME: &'static str = Pass::TerrainDetails.name();
    const KEY: u8 = key::TERRAIN_DETAILS;
    const PASS_NAME: u32 = pass_name::TERRAIN_DETAILS;
    const KEYS: Option<u8> = Some(Pass::TerrainDetails.id());

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        // a World with no detail keeps nothing
        if capacities.terrain_details == 0 {
            return true;
        }
        let words = (capacities.terrain_details as usize + 1).div_ceil(32);
        if !self.plan.reserve(capacities)
            || self.held.try_reserve_exact(words.saturating_sub(self.held.len())).is_err()
        {
            return false;
        }
        if self.held.len() < words {
            self.held.resize(words, 0);
        }
        true
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, frame: &FrameContext) -> usize {
        usize::from(before == Self::BEFORE && Plan::wanted(frame))
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Self::BEFORE {
            return;
        }
        self.frame_pass = PassId::NONE;
        // built already where a camera's draws were planned
        self.build(setup.frame);
        // this frame's buffers: the copy's source now, and what the next frame's plan is built from
        self.source = self.plan.buffer().and_then(|(handle, _)| given(setup.host, handle));
        self.seen.take(setup.host);
        // (a frame that draws no detail and left one out still has the pass, which says so)
        let left_out = self.plan.left_out != LeftOut::default();
        if !(self.plan.draws() || left_out) {
            return;
        }
        // a size that follows the rows by powers of two, so that one row more makes no buffer anew
        let words = (self.plan.words().len().max(DETAIL_FRAME_WORDS) as u64).next_power_of_two();
        let slots = self
            .plan
            .buffer()
            .map_or(DETAIL_SLOT_BYTES, |(_, given)| given.size.next_multiple_of(4).max(DETAIL_SLOT_BYTES));
        let mut pass = setup.graph.add_pass(FRAME_PASS);
        pass.create_buffer(FRAME, BufferDecl::array(4, words))
            .create_buffer(SLOTS, BufferDecl::new(slots).persistent())
            .create_buffer(INSTANCE, BufferDecl::new(INSTANCE_BYTES).persistent())
            .create_buffer(WORLDS, BufferDecl::new(WORLD_BYTES).persistent());
        for name in [FRAME, SLOTS, WORLDS] {
            pass.upload(name);
        }
        self.frame_pass = pass.id();
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        if run.has(self.frame_pass) {
            self.upload(frame)
        } else {
            Status::Ok
        }
    }

    fn view_draws(&mut self, plan: &mut ViewPlan<'_>) {
        self.build(plan.frame);
        if !self.plan.draws() {
            return;
        }
        let Some(planes) = Plan::view_planes(plan.frame, plan.view) else {
            return;
        };
        let c = plan.tables;
        for row in self.plan.rows() {
            if !self.plan.seen(row, &planes) {
                continue;
            }
            let mut of_mesh = 0u16;
            if mesh_vertex_layout::has_normal(row.layout) {
                of_mesh |= GeometryVariant::NORMAL;
            }
            if mesh_vertex_layout::has_uv(row.layout) {
                of_mesh |= GeometryVariant::UV;
            }
            // the mesh's streams a vertex stage reads, each bound at its slot: the tangents, the second UV set,
            // and the colours unless the layout holds them
            let in_layout = mesh_vertex_layout::has_color(row.layout);
            let mut streams = row.streams & VERTEX_BUFFERS;
            if in_layout {
                streams &= !mesh_streams::COLOR;
            }
            if streams & mesh_streams::TANGENT != 0 {
                of_mesh |= GeometryVariant::TANGENT;
            }
            if streams & mesh_streams::UV2 != 0 {
                of_mesh |= GeometryVariant::UV2;
            }
            let has_colour = in_layout || streams & mesh_streams::COLOR != 0;
            for submesh in row.submesh_first as usize..(row.submesh_first + row.submesh_count) as usize {
                let (Some(&index_start), Some(&index_count), Some(&slot)) =
                    (c.submesh_start.get(submesh), c.submesh_count.get(submesh), c.submesh_slot.get(submesh))
                else {
                    continue;
                };
                // the row of the submesh's slot in the row's run; a row with no material draws the default
                let material = if row.material == 0 { 0 } else { row.material + u32::from(slot) };
                if index_count == 0 || material as usize >= c.material_flags.len() {
                    continue;
                }
                let Some((variant, maps, needs_base)) = view_surface(plan, material, of_mesh, has_colour) else {
                    continue;
                };
                if plan.is_full() {
                    plan.leave_out();
                    continue;
                }
                let instance = plan.buffer(Buffer::Graph(INSTANCE));
                let record = Self::record(row, streams, &mut |buffer| plan.buffer(buffer))
                    .with_indices(index_start, index_count)
                    .with_instances(Instances::Buffers {
                        buffers: [instance, BufferSlot::NONE],
                        first: row.first,
                        count: row.count,
                    })
                    .with_shader(c.material_shader.words(material as usize))
                    .with_maps(maps, if needs_base { BASE_MAP } else { 0 })
                    .with_surface(material, variant, 0);
                plan.push(record);
            }
        }
    }

    fn caster_draws(&mut self, plan: &mut CasterPlan<'_>) {
        if !self.plan.draws() {
            return;
        }
        let Some((planes, count)) = Plan::shadow_planes(plan.frame, plan.row) else {
            return;
        };
        let planes = &planes[..count];
        let c = plan.tables;
        for row in self.plan.rows() {
            if !row.casts || !self.plan.seen(row, planes) {
                continue;
            }
            let mut of_mesh = 0u32;
            if mesh_vertex_layout::has_normal(row.layout) {
                of_mesh |= caster_key::NORMAL;
            }
            if mesh_vertex_layout::has_uv(row.layout) {
                of_mesh |= caster_key::UV;
            }
            if mesh_vertex_layout::has_color(row.layout) {
                of_mesh |= u32::from(CASTER_COLOUR);
            }
            for submesh in row.submesh_first as usize..(row.submesh_first + row.submesh_count) as usize {
                let (Some(&index_start), Some(&index_count), Some(&slot)) =
                    (c.submesh_start.get(submesh), c.submesh_count.get(submesh), c.submesh_slot.get(submesh))
                else {
                    continue;
                };
                let material = if row.material == 0 { 0 } else { (row.material + u32::from(slot)) as usize };
                if index_count == 0 || material >= c.material_flags.len() {
                    continue;
                }
                // the row it is cast with, tested or solid: its shader or a plugin may cut it
                let shader = c.material_shader.words(material);
                let coded = brings_code(&shader);
                let mut of_material = 0u32;
                let mut tested = 0u32;
                if material != 0 {
                    let bits = c.material_flags[material];
                    let surface = c.material_surface[material];
                    if bits & material_flags::CASTS == 0
                        || (surface != material_surface::OPAQUE && surface != material_surface::CUTOUT)
                        || (bits & material_flags::SHADOW_MOVES != 0 && !coded)
                    {
                        // not a caster here, as a mesh of the material is not (`super::mesh`)
                        continue;
                    }
                    if bits & material_flags::DOUBLE_SIDED != 0 {
                        of_material |= caster_key::DOUBLE_SIDED;
                    }
                    // a cutout tests its texture, or runs its own code over the white fallback's alpha
                    if surface == material_surface::CUTOUT
                        && (c.material_texture[material] != 0 || coded)
                        && of_mesh & caster_key::UV != 0
                    {
                        of_material |= caster_key::CUTOUT;
                        let radians = c.material_rotation[material];
                        if radians != 0.0 && radians.is_finite() {
                            of_material |= u32::from(CASTER_TURN);
                        }
                        if c.material_surface_flags[material] & surface_flags::HASHED_ALPHA != 0 {
                            of_material |= CASTER_HASHED;
                        }
                        tested = material as u32;
                    }
                }
                let worlds = plan.buffer(Buffer::Graph(WORLDS));
                let mut record = Self::record(row, 0, &mut |buffer| plan.buffer(buffer))
                    .with_indices(index_start, index_count)
                    .with_instances(Instances::Buffers {
                        buffers: [worlds, BufferSlot::NONE],
                        first: row.first,
                        count: row.count,
                    })
                    .with_shader(shader)
                    .with_surface(tested, (of_mesh | of_material) as u16, 0);
                // a shader that is not the built-in reads the row's own block and textures (seam S0h)
                if shader != ShaderWords::default() {
                    record = record.with_own(material as u32);
                }
                // (a caster the list is full for is left out and counted there)
                plan.push(record);
            }
        }
    }

    fn hooks(&self) -> Hooks {
        Hooks::NONE
            .with(Hook::Vertex, VERTEX)
            .with(Hook::Varyings, VARYINGS)
            .with(Hook::Surface, SURFACE)
            .with(Hook::CasterVertex, CASTER_VERTEX)
    }

    /// The frame's records and the instances.
    fn data_layout(&self) -> DataLayout {
        DataLayout::buffers(2)
    }
}
