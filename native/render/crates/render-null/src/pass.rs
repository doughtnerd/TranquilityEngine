//! What a render or a compute pass is checked for before it is logged: its attachments, each command against the state
//! set before it, and what the pass does to one resource twice. A pass that breaks a rule is refused whole and logs
//! nothing but the rule ([`crate::Rule`]).
//!
//! What a check costs: a command, what it binds (a bind group's entries, looked up by id); a draw or a dispatch,
//! its pipeline's bind groups and vertex buffers, and the groups only once for each time a pipeline or a group is set.
//! Nothing here scans the device's objects, and nothing allocates but the list of draws the log keeps and, in a
//! render pass that binds a read-write storage buffer or a storage texture, the list of those.

use alloc::vec::Vec;

use render_device::{
    indirect_check, BindGroupId, BindGroupLayoutEntry, BindingResource, BindingType, BufferId,
    ColorLoad, ComputeCommand, DepthLoad, IndexFormat, PassCommand, PipelineState, RenderPassDesc,
    TextureFormat, TextureId, TextureViewId, VertexStep, DISPATCH_GROUPS_MOST,
    DISPATCH_INDIRECT_BYTES, DRAW_INDEXED_INDIRECT_BYTES, DRAW_INDIRECT_BYTES,
    DYNAMIC_OFFSET_ALIGNMENT,
};

use crate::bind::{Group, HeldCompute, HeldPipeline, SharedLayout};
use crate::rules::{color_bytes_check, inside, limits, must, Checked, Rule};
use crate::wgsl::Least;
use crate::{DispatchRecord, DrawRecord, NullDevice, ViewRecord, SLOTS, VERTEX_SLOTS};

/// What a pass knows of a view it draws into.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Target {
    pub(crate) format: TextureFormat,
    pub(crate) samples: u32,
    /// The size of the level it shows.
    pub(crate) size: [u32; 2],
    /// Whether its texture has the `RENDER_ATTACHMENT` usage.
    pub(crate) attaches: bool,
    /// The texture, level and layer it shows; `None` for a surface's frame.
    pub(crate) region: Option<Region>,
    /// Whether it shows one layer of one level of a 2D texture, every aspect of it.
    pub(crate) renderable: bool,
}

/// One layer of one level of a texture.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Region {
    pub(crate) texture: TextureId,
    pub(crate) mip: u32,
    pub(crate) layer: u32,
}

impl Region {
    /// Whether a view shows this layer of this level.
    fn shown_by(&self, view: &ViewRecord) -> bool {
        let within =
            |at: u32, base: u32, count: u32| at >= base && (count == 0 || at - base < count);
        view.texture == self.texture
            && within(self.mip, view.base_mip, view.mip_count)
            && within(self.layer, view.base_layer, view.layer_count)
    }
}

/// Whether two views show a layer of a level in common (the slices of a 3D texture's level are one, as a view of it
/// shows them all).
fn overlap(a: &ViewRecord, b: &ViewRecord) -> bool {
    let meet = |a: u32, a_count: u32, b: u32, b_count: u32| {
        (a_count == 0 || b < a.saturating_add(a_count))
            && (b_count == 0 || a < b.saturating_add(b_count))
    };
    a.texture == b.texture
        && meet(a.base_mip, a.mip_count, b.base_mip, b.mip_count)
        && meet(a.base_layer, a.layer_count, b.base_layer, b.layer_count)
}

/// A pass's attachments, checked: what its commands are checked against.
#[derive(Debug)]
pub(crate) struct Attachments {
    /// Every layer and level drawn into or resolved into (a depth attachment's last), `count` of them.
    regions: [Option<Region>; 2 * limits::MAX_COLOR_ATTACHMENTS + 1],
    /// The attachments' size; `None` where the device knows none of them.
    size: Option<[u32; 2]>,
}

/// Checks the attachments of a pass and the views its colour attachments are resolved into (`resolve`), as
/// `beginRenderPass` does. A view of a texture imported without a descriptor is taken as it is.
pub(crate) fn attachments(
    device: &NullDevice,
    desc: &RenderPassDesc<'_>,
    resolve: &[TextureViewId],
) -> Checked<Attachments> {
    let views = desc.color.iter().map(|target| target.view);
    let live = views
        .chain(desc.depth.map(|target| target.view))
        .chain(resolve.iter().copied().filter(|view| !view.is_null()))
        .all(|view| device.target_alive(view));
    must(live, Rule::DeadHandle)?;
    let memory = desc
        .color
        .iter()
        .map(|target| target.view)
        .chain(desc.depth.map(|target| target.view))
        .chain(resolve.iter().copied())
        .filter_map(|view| device.view(view))
        .all(|view| device.has_memory(view.texture.0));
    must(memory, Rule::NoMemory)?;
    must(
        !desc.color.is_empty() || desc.depth.is_some(),
        Rule::NoAttachment,
    )?;
    must(
        desc.color.len() <= limits::MAX_COLOR_ATTACHMENTS,
        Rule::ColorTargets,
    )?;
    must(resolve.len() <= desc.color.len(), Rule::ResolveTarget)?;
    let mut all = Attachments {
        regions: [None; 2 * limits::MAX_COLOR_ATTACHMENTS + 1],
        size: None,
    };
    let mut samples = None;
    let mut count = 0;
    for color in desc.color {
        if let ColorLoad::Clear(to) = color.load {
            must(
                to.iter().all(|channel| channel.is_finite()),
                Rule::ClearColor,
            )?;
        }
        let Some(target) = device.target(color.view) else {
            continue;
        };
        must(target.attaches, Rule::AttachmentUsage)?;
        must(target.renderable, Rule::AttachmentView)?;
        must(!target.format.is_depth(), Rule::AttachmentFormat)?;
        must(
            *samples.get_or_insert(target.samples) == target.samples,
            Rule::AttachmentSamples,
        )?;
        must(
            *all.size.get_or_insert(target.size) == target.size,
            Rule::AttachmentSize,
        )?;
        all.add(&mut count, target.region)?;
    }
    color_bytes_check(
        desc.color
            .iter()
            .filter_map(|color| device.target(color.view))
            .map(|target| target.format),
    )?;
    for (color, &into) in desc.color.iter().zip(resolve) {
        if into.is_null() {
            continue;
        }
        let Some(target) = device.target(into) else {
            continue;
        };
        must(target.renderable, Rule::ResolveTarget)?;
        must(target.attaches, Rule::AttachmentUsage)?;
        if let (Some(from), Some(shape)) =
            (device.resolve_shape(color.view), device.resolve_shape(into))
        {
            render_device::resolve_check(&from, &shape).map_err(|_| Rule::ResolveTarget)?;
        }
        all.add(&mut count, target.region)?;
    }
    if let Some(depth) = desc.depth {
        if let DepthLoad::Clear(to) = depth.load {
            must((0.0..=1.0).contains(&to), Rule::ClearDepth)?;
        }
        if let Some(target) = device.target(depth.view) {
            must(target.attaches, Rule::AttachmentUsage)?;
            must(target.renderable, Rule::AttachmentView)?;
            must(target.format.is_depth(), Rule::AttachmentFormat)?;
            must(
                samples.is_none_or(|samples| samples == target.samples),
                Rule::AttachmentSamples,
            )?;
            must(
                *all.size.get_or_insert(target.size) == target.size,
                Rule::AttachmentSize,
            )?;
            all.add(&mut count, target.region)?;
        }
    }
    Ok(all)
}

impl Attachments {
    fn add(&mut self, count: &mut usize, region: Option<Region>) -> Checked {
        if let Some(region) = region {
            must(
                !self.regions[..*count].contains(&Some(region)),
                Rule::AttachmentTwice,
            )?;
            self.regions[*count] = Some(region);
            *count += 1;
        }
        Ok(())
    }

    /// Whether `group` binds no view of what the pass draws into: the whole pass is one usage scope, so a group that
    /// is set and never drawn with counts.
    fn apart_from(&self, device: &NullDevice, group: &Group) -> Checked {
        for entry in &group.bound {
            let BindingResource::TextureView(view) = entry.resource else {
                continue;
            };
            let Some(view) = device.view(view) else {
                continue;
            };
            let attached = self
                .regions
                .iter()
                .map_while(|region| *region)
                .any(|region| region.shown_by(&view));
            must(!attached, Rule::AttachmentSampled)?;
        }
        Ok(())
    }
}

/// One buffer binding in force at a draw or a dispatch: its layout's entry and the bytes it shows.
#[derive(Clone, Copy)]
struct BoundBuffer<'a> {
    /// Its place among the bindings of every group.
    at: (usize, usize),
    entry: &'a BindGroupLayoutEntry,
    buffer: BufferId,
    range: (u64, u64),
}

impl BoundBuffer<'_> {
    fn writes(&self) -> bool {
        writes(&self.entry.ty)
    }
}

/// One texture binding in force at a draw or a dispatch: its layout's entry and what its view shows.
#[derive(Clone, Copy)]
struct BoundView<'a> {
    at: (usize, usize),
    entry: &'a BindGroupLayoutEntry,
    view: ViewRecord,
}

impl BoundView<'_> {
    fn writes(&self) -> bool {
        writes(&self.entry.ty)
    }
}

/// Whether a binding of type `ty` is one a shader writes: a read-write storage buffer or a storage texture.
pub(crate) fn writes(ty: &BindingType) -> bool {
    matches!(
        ty,
        BindingType::StorageBuffer {
            read_only: false,
            ..
        } | BindingType::StorageTexture { .. }
    )
}

fn dynamic(ty: &BindingType) -> bool {
    matches!(
        ty,
        BindingType::UniformBuffer {
            dynamic_offset: true,
            ..
        } | BindingType::StorageBuffer {
            dynamic_offset: true,
            ..
        }
    )
}

/// The bind groups set so far, each with its dynamic offsets.
#[derive(Clone, Copy, Default)]
struct Bound<'a> {
    groups: [Option<(&'a Group, &'a [u32])>; SLOTS],
}

impl<'a> Bound<'a> {
    /// Sets `group` at `index` with `count` of the pass's `offsets` from `first`, and says what it set.
    fn set(
        &mut self,
        device: &'a NullDevice,
        index: u32,
        group: BindGroupId,
        (first, count): (u32, u32),
        offsets: &'a [u32],
    ) -> Checked<(&'a Group, &'a [u32])> {
        let group = device.live_group(group).ok_or(Rule::DeadBindGroup)?;
        must(group.has_memory(device), Rule::NoMemory)?;
        let given = (first as usize)
            .checked_add(count as usize)
            .and_then(|end| offsets.get(first as usize..end))
            .ok_or(Rule::DynamicOffsets)?;
        offsets_check(device, group, given)?;
        *self.groups.get_mut(index as usize).ok_or(Rule::GroupSlot)? = Some((group, given));
        Ok((group, given))
    }

    /// Whether every group a pipeline of `layouts` uses is set, and of an equal layout ("validate encoder bind
    /// groups"). A layout with no entries asks for none.
    fn fit(&self, layouts: &[SharedLayout]) -> Checked {
        for (index, layout) in layouts.iter().enumerate() {
            if layout.entries.is_empty() {
                continue;
            }
            let (group, _) = self
                .groups
                .get(index)
                .copied()
                .flatten()
                .ok_or(Rule::GroupMissing)?;
            must(layout.equals(&group.layout), Rule::GroupLayout)?;
        }
        Ok(())
    }

    /// Whether each buffer binding a pipeline holds to its shader's variable has bytes enough. The groups [`Self::fit`]
    /// the pipeline's layouts, so an entry's place in the layout is its place in the group.
    fn holds(&self, device: &NullDevice, least: &[Least]) -> Checked {
        for need in least {
            let bound = self.groups.get(need.group).copied().flatten();
            let Some(BindingResource::Buffer {
                buffer,
                offset,
                size,
            }) = bound.map(|(group, _)| group.bound[need.entry].resource)
            else {
                continue;
            };
            let bytes = if size == 0 {
                let whole = device.buffer(buffer).ok_or(Rule::DeadBindGroup)?.size;
                whole.saturating_sub(offset)
            } else {
                size
            };
            must(bytes >= need.bytes, Rule::DrawnBufferSize)?;
        }
        Ok(())
    }

    /// The buffers bound at the indices `layouts` use.
    fn buffers<'b>(
        &'b self,
        device: &'b NullDevice,
        layouts: &'b [SharedLayout],
    ) -> impl Iterator<Item = BoundBuffer<'b>> + Clone {
        self.groups
            .iter()
            .zip(layouts)
            .enumerate()
            .filter_map(|(at, (group, _))| group.map(|(group, given)| (at, group, given)))
            .flat_map(move |(at, group, given)| {
                let mut given = given.iter();
                let entries = group.layout.entries.iter().zip(&group.bound).enumerate();
                entries.filter_map(move |(binding, (entry, bound))| {
                    let offset = if dynamic(&entry.ty) {
                        given.next().copied().unwrap_or(0)
                    } else {
                        0
                    };
                    let BindingResource::Buffer {
                        buffer,
                        offset: start,
                        size,
                    } = bound.resource
                    else {
                        return None;
                    };
                    let whole = device.buffer(buffer)?.size;
                    let start = start + u64::from(offset);
                    let end = if size == 0 { whole } else { start + size };
                    Some(BoundBuffer {
                        at: (at, binding),
                        entry,
                        buffer,
                        range: (start, end),
                    })
                })
            })
    }

    /// The texture views bound at the indices `layouts` use.
    fn views<'b>(
        &'b self,
        device: &'b NullDevice,
        layouts: &'b [SharedLayout],
    ) -> impl Iterator<Item = BoundView<'b>> + Clone {
        self.groups
            .iter()
            .zip(layouts)
            .enumerate()
            .filter_map(|(at, (group, _))| group.map(|(group, _)| (at, group)))
            .flat_map(move |(at, group)| {
                let entries = group.layout.entries.iter().zip(&group.bound).enumerate();
                entries.filter_map(move |(binding, (entry, bound))| match bound.resource {
                    BindingResource::TextureView(view) => Some(BoundView {
                        at: (at, binding),
                        entry,
                        view: device.view(view)?,
                    }),
                    _ => None,
                })
            })
    }

    /// Whether no buffer a stage writes through one of these groups is seen by the same stage through another
    /// binding of the same bytes, and no layer and level of a texture written through two ("encoder bind groups alias
    /// a writable resource"; a texture written and sampled is the usage scope's to refuse, whatever the stages).
    fn unaliased(&self, device: &NullDevice, layouts: &[SharedLayout]) -> Checked {
        if !layouts.iter().any(|layout| layout.writes) {
            return Ok(());
        }
        let all = self.buffers(device, layouts);
        for written in all.clone().filter(BoundBuffer::writes) {
            let aliased = all.clone().any(|other| {
                other.at != written.at
                    && other.buffer == written.buffer
                    && other.entry.visibility & written.entry.visibility != 0
                    && other.range.0 < written.range.1
                    && written.range.0 < other.range.1
            });
            must(!aliased, Rule::StorageAliased)?;
        }
        let written = self.views(device, layouts).filter(BoundView::writes);
        for one in written.clone() {
            let aliased = written.clone().any(|other| {
                other.at != one.at
                    && other.entry.visibility & one.entry.visibility != 0
                    && overlap(&other.view, &one.view)
            });
            must(!aliased, Rule::StorageTextureAliased)?;
        }
        Ok(())
    }
}

/// Checks the dynamic offsets `given` a `SetBindGroup` of `group` is set with: one for each binding of its layout with
/// a dynamic offset (in binding order), each a multiple of [`DYNAMIC_OFFSET_ALIGNMENT`], and each binding's bytes
/// from its offset inside its buffer.
fn offsets_check(device: &NullDevice, group: &Group, given: &[u32]) -> Checked {
    let mut left = given.iter();
    for (entry, bound) in group.layout.entries.iter().zip(&group.bound) {
        if !dynamic(&entry.ty) {
            continue;
        }
        let offset = u64::from(*left.next().ok_or(Rule::DynamicOffsets)?);
        let BindingResource::Buffer {
            buffer,
            offset: start,
            size,
        } = bound.resource
        else {
            return Err(Rule::DynamicOffsets);
        };
        let whole = device.buffer(buffer).ok_or(Rule::DeadBindGroup)?.size;
        // a size of 0 binds to the buffer's end from the entry's offset
        let bytes = if size == 0 {
            whole.saturating_sub(start)
        } else {
            size
        };
        must(
            offset.is_multiple_of(DYNAMIC_OFFSET_ALIGNMENT) && inside(start + offset, bytes, whole),
            Rule::DynamicOffsets,
        )?;
    }
    must(left.next().is_none(), Rule::DynamicOffsets)
}

/// The state of a render pass as its commands run.
#[derive(Default)]
struct Render<'a> {
    record: DrawRecord,
    pipeline: Option<&'a HeldPipeline>,
    bound: Bound<'a>,
    /// Whether the groups set now were checked against the pipeline set now.
    groups_fit: bool,
    /// The bytes each vertex buffer slot was set with.
    vertex: [Option<u64>; VERTEX_SLOTS],
    /// The bytes the index buffer was set with, and its indices' format.
    index: Option<(u64, IndexFormat)>,
}

/// The vertices and the instances a draw reads up to, where the draw says them (an indirect one's are the GPU's).
#[derive(Clone, Copy, Default)]
struct Reads {
    vertices: Option<u64>,
    instances: Option<u64>,
}

fn index_bytes(format: IndexFormat) -> u64 {
    match format {
        IndexFormat::Uint16 => 2,
        IndexFormat::Uint32 => 4,
    }
}

impl Render<'_> {
    /// "Valid to draw", and that what the draw reads is inside its vertex buffers.
    fn draws(&mut self, device: &NullDevice, reads: Reads) -> Checked {
        let pipeline = self.pipeline.ok_or(Rule::NoPipeline)?;
        if !self.groups_fit {
            self.bound.fit(&pipeline.layouts)?;
            self.bound.holds(device, &pipeline.least)?;
            self.bound.unaliased(device, &pipeline.layouts)?;
            self.groups_fit = true;
        }
        for (slot, need) in pipeline.vertex.iter().enumerate() {
            let held = self
                .vertex
                .get(slot)
                .copied()
                .flatten()
                .ok_or(Rule::VertexBufferMissing)?;
            let count = match need.step {
                VertexStep::Vertex => reads.vertices,
                VertexStep::Instance => reads.instances,
            };
            if let Some(count @ 1..) = count {
                let bytes = (count - 1) * u64::from(need.stride) + u64::from(need.last);
                must(bytes <= held, Rule::VertexBufferTooSmall)?;
            }
        }
        Ok(())
    }

    /// "Valid to draw indexed", and that the indices a direct draw reads (`end` of them from the first) are inside
    /// the index buffer.
    fn draws_indexed(&mut self, device: &NullDevice, end: Option<u64>, reads: Reads) -> Checked {
        let pipeline = self.pipeline.ok_or(Rule::NoPipeline)?;
        let (held, format) = self.index.ok_or(Rule::NoIndexBuffer)?;
        self.draws(device, reads)?;
        must(!pipeline.strip, Rule::StripIndexFormat)?;
        must(
            end.is_none_or(|end| end * index_bytes(format) <= held),
            Rule::IndexBufferTooSmall,
        )
    }
}

/// The part of a buffer of `whole` bytes set with `offset` and `size` (0: to its end), or `rule`.
fn set_range(whole: u64, offset: u64, size: u64, rule: Rule) -> Checked<u64> {
    let size = if size == 0 {
        whole.saturating_sub(offset)
    } else {
        size
    };
    must(inside(offset, size, whole), rule)?;
    Ok(size)
}

/// Runs `commands` as a render pass begun with `desc` would, and returns its draws or the rule it breaks.
pub(crate) fn render(
    device: &NullDevice,
    desc: &RenderPassDesc<'_>,
    targets: &Attachments,
    commands: &[PassCommand],
    offsets: &[u32],
) -> Checked<Vec<DrawRecord>> {
    let mut state = Render::default();
    let mut draws = Vec::new();
    let mut writes = false;
    for command in commands {
        match *command {
            PassCommand::SetPipeline(id) => {
                let pipeline = device
                    .held_pipeline(id)
                    .filter(|held| held.record.state == PipelineState::Ready)
                    .ok_or(Rule::PipelineNotReady)?;
                must(
                    device.pipeline_fits(&pipeline.record, desc),
                    Rule::PipelineTargets,
                )?;
                state.record.pipeline = id;
                state.pipeline = Some(pipeline);
                state.groups_fit = false;
            }
            PassCommand::SetBindGroup {
                index,
                group,
                offset_first,
                offset_count,
            } => {
                let (held, _) =
                    state
                        .bound
                        .set(device, index, group, (offset_first, offset_count), offsets)?;
                targets.apart_from(device, held)?;
                writes |= held.layout.writes;
                state.record.bind_groups[index as usize] = group;
                state.groups_fit = false;
            }
            PassCommand::SetVertexBuffer {
                slot,
                buffer,
                offset,
                size,
            } => {
                let shape = device.buffer(buffer).ok_or(Rule::DeadHandle)?;
                must(device.has_memory(buffer.0), Rule::NoMemory)?;
                must((slot as usize) < VERTEX_SLOTS, Rule::VertexBufferSlot)?;
                must(
                    shape.usage & render_device::buffer_usage::VERTEX != 0,
                    Rule::VertexBufferUsage,
                )?;
                must(offset.is_multiple_of(4), Rule::VertexBufferAlignment)?;
                let size = set_range(shape.size, offset, size, Rule::VertexBufferRange)?;
                state.vertex[slot as usize] = Some(size);
                state.record.vertex_buffers[slot as usize] = buffer;
            }
            PassCommand::SetIndexBuffer {
                buffer,
                format,
                offset,
                size,
            } => {
                let shape = device.buffer(buffer).ok_or(Rule::DeadHandle)?;
                must(device.has_memory(buffer.0), Rule::NoMemory)?;
                must(
                    shape.usage & render_device::buffer_usage::INDEX != 0,
                    Rule::IndexBufferUsage,
                )?;
                must(
                    offset.is_multiple_of(index_bytes(format)),
                    Rule::IndexBufferAlignment,
                )?;
                let size = set_range(shape.size, offset, size, Rule::IndexBufferRange)?;
                state.index = Some((size, format));
                state.record.index_buffer = buffer;
                state.record.index_format = Some(format);
            }
            PassCommand::SetViewport {
                x,
                y,
                width,
                height,
                min_depth,
                max_depth,
            } => {
                let most = device.caps.max_texture_size as f32;
                let range = most * 2.0;
                let side = |from: f32, size: f32| {
                    from >= -range && (0.0..=most).contains(&size) && from + size <= range - 1.0
                };
                must(
                    side(x, width)
                        && side(y, height)
                        && (0.0..=1.0).contains(&min_depth)
                        && (0.0..=1.0).contains(&max_depth)
                        && min_depth <= max_depth,
                    Rule::Viewport,
                )?;
                state.record.viewport = Some([x, y, width, height, min_depth, max_depth]);
            }
            PassCommand::SetScissor {
                x,
                y,
                width,
                height,
            } => {
                let fits = |from: u32, size: u32, whole: u32| {
                    inside(u64::from(from), u64::from(size), u64::from(whole))
                };
                must(
                    targets
                        .size
                        .is_none_or(|[w, h]| fits(x, width, w) && fits(y, height, h)),
                    Rule::Scissor,
                )?;
                state.record.scissor = Some([x, y, width, height]);
            }
            PassCommand::Draw {
                first_vertex,
                vertex_count,
                first_instance,
                instance_count,
            } => {
                state.draws(
                    device,
                    Reads {
                        vertices: Some(u64::from(first_vertex) + u64::from(vertex_count)),
                        instances: Some(u64::from(first_instance) + u64::from(instance_count)),
                    },
                )?;
                draws.push(DrawRecord {
                    index_buffer: BufferId::NULL,
                    index_format: None,
                    first: first_vertex,
                    count: vertex_count,
                    base_vertex: 0,
                    first_instance,
                    instance_count,
                    ..state.record
                });
            }
            PassCommand::DrawIndexed {
                first_index,
                index_count,
                base_vertex,
                first_instance,
                instance_count,
            } => {
                state.draws_indexed(
                    device,
                    Some(u64::from(first_index) + u64::from(index_count)),
                    Reads {
                        vertices: None,
                        instances: Some(u64::from(first_instance) + u64::from(instance_count)),
                    },
                )?;
                draws.push(DrawRecord {
                    first: first_index,
                    count: index_count,
                    base_vertex,
                    first_instance,
                    instance_count,
                    ..state.record
                });
            }
            PassCommand::DrawIndirect { buffer, offset } => {
                state.draws(device, Reads::default())?;
                let shape = device.buffer_shape(buffer).ok_or(Rule::DeadHandle)?;
                indirect_check(&shape, offset, DRAW_INDIRECT_BYTES)
                    .map_err(|_| Rule::IndirectArguments)?;
                draws.push(DrawRecord {
                    index_buffer: BufferId::NULL,
                    index_format: None,
                    indirect: Some((buffer, offset)),
                    ..state.record
                });
            }
            PassCommand::DrawIndexedIndirect { buffer, offset } => {
                state.draws_indexed(device, None, Reads::default())?;
                let shape = device.buffer_shape(buffer).ok_or(Rule::DeadHandle)?;
                indirect_check(&shape, offset, DRAW_INDEXED_INDIRECT_BYTES)
                    .map_err(|_| Rule::IndirectArguments)?;
                draws.push(DrawRecord {
                    indirect: Some((buffer, offset)),
                    ..state.record
                });
            }
        }
    }
    if writes {
        written_and_read(device, commands)?;
    }
    Ok(draws)
}

/// Whether no buffer a render pass binds as read-write storage is read by it another way, and no layer and level of a
/// texture it writes is sampled: the whole pass is one usage scope, whatever was drawn with. Runs only for a pass that
/// binds something it writes.
fn written_and_read(device: &NullDevice, commands: &[PassCommand]) -> Checked {
    let resources = |write: bool| {
        commands
            .iter()
            .filter_map(|command| match *command {
                PassCommand::SetBindGroup { group, .. } => device.live_group(group),
                _ => None,
            })
            .flat_map(move |group| {
                group
                    .layout
                    .entries
                    .iter()
                    .zip(&group.bound)
                    .filter(move |(entry, _)| writes(&entry.ty) == write)
                    .map(|(_, bound)| bound.resource)
            })
    };
    let bound = |write: bool| {
        resources(write).filter_map(|resource| match resource {
            BindingResource::Buffer { buffer, .. } => Some(buffer),
            _ => None,
        })
    };
    let views = |write: bool| {
        resources(write).filter_map(|resource| match resource {
            BindingResource::TextureView(view) => device.view(view),
            _ => None,
        })
    };
    let mut written: Vec<BufferId> = bound(true).collect();
    written.sort_unstable_by_key(|buffer| buffer.0);
    written.dedup();
    let read = commands.iter().filter_map(|command| match *command {
        PassCommand::SetVertexBuffer { buffer, .. }
        | PassCommand::SetIndexBuffer { buffer, .. }
        | PassCommand::DrawIndirect { buffer, .. }
        | PassCommand::DrawIndexedIndirect { buffer, .. } => Some(buffer),
        _ => None,
    });
    let clash = bound(false).chain(read).any(|buffer| {
        written
            .binary_search_by_key(&buffer.0, |written| written.0)
            .is_ok()
    });
    must(!clash, Rule::StorageAndRead)?;
    let stored: Vec<ViewRecord> = views(true).collect();
    let sampled = !stored.is_empty()
        && views(false).any(|read| stored.iter().any(|written| overlap(written, &read)));
    must(!sampled, Rule::StorageTextureAndRead)
}

/// Runs `commands` as a compute pass would, and returns its dispatches or the rule it breaks.
pub(crate) fn compute(
    device: &NullDevice,
    commands: &[ComputeCommand],
    offsets: &[u32],
) -> Checked<Vec<DispatchRecord>> {
    let mut state = DispatchRecord::default();
    let mut set: Option<&HeldCompute> = None;
    let mut bound = Bound::default();
    let mut fit = false;
    let mut dispatches = Vec::new();
    for command in commands {
        match *command {
            ComputeCommand::SetPipeline(id) => {
                let pipeline = device
                    .held_compute(id)
                    .filter(|held| held.record.state == PipelineState::Ready)
                    .ok_or(Rule::PipelineNotReady)?;
                state.pipeline = id;
                set = Some(pipeline);
                fit = false;
            }
            ComputeCommand::SetBindGroup {
                index,
                group,
                offset_first,
                offset_count,
            } => {
                let (_, given) =
                    bound.set(device, index, group, (offset_first, offset_count), offsets)?;
                state.bind_groups[index as usize] = group;
                if index == 0 {
                    state.offsets = [0; SLOTS];
                    for (kept, &offset) in state.offsets.iter_mut().zip(given) {
                        *kept = offset;
                    }
                    state.offset_count = offset_count;
                }
                fit = false;
            }
            ComputeCommand::Dispatch { x, y, z } => {
                let pipeline = set.ok_or(Rule::NoPipeline)?;
                dispatches_with(device, &bound, pipeline, &mut fit)?;
                must(
                    [x, y, z].iter().all(|&count| count <= DISPATCH_GROUPS_MOST),
                    Rule::DispatchSize,
                )?;
                dispatches.push(DispatchRecord {
                    groups: [x, y, z],
                    indirect: None,
                    ..state
                });
            }
            ComputeCommand::DispatchIndirect { buffer, offset } => {
                let pipeline = set.ok_or(Rule::NoPipeline)?;
                dispatches_with(device, &bound, pipeline, &mut fit)?;
                let layouts = &pipeline.layouts;
                let shape = device.buffer_shape(buffer).ok_or(Rule::DeadHandle)?;
                indirect_check(&shape, offset, DISPATCH_INDIRECT_BYTES)
                    .map_err(|_| Rule::IndirectArguments)?;
                let written = layouts.iter().any(|layout| layout.writes)
                    && bound
                        .buffers(device, layouts)
                        .any(|held| held.writes() && held.buffer == buffer);
                must(!written, Rule::IndirectWritten)?;
                dispatches.push(DispatchRecord {
                    groups: [0; 3],
                    indirect: Some((buffer, offset)),
                    ..state
                });
            }
        }
    }
    Ok(dispatches)
}

/// Whether a dispatch can run with the groups set: each one its pipeline's, and no buffer or texture written through
/// one and read through another (one dispatch is one usage scope). Checked once for each time a pipeline or a group is set.
fn dispatches_with(
    device: &NullDevice,
    bound: &Bound<'_>,
    pipeline: &HeldCompute,
    fit: &mut bool,
) -> Checked {
    if *fit {
        return Ok(());
    }
    let layouts = &pipeline.layouts;
    bound.fit(layouts)?;
    bound.holds(device, &pipeline.least)?;
    if layouts.iter().any(|layout| layout.writes) {
        let all = bound.buffers(device, layouts);
        for written in all.clone().filter(BoundBuffer::writes) {
            let read = all
                .clone()
                .any(|other| !other.writes() && other.buffer == written.buffer);
            must(!read, Rule::StorageAndRead)?;
        }
        let views = bound.views(device, layouts);
        for written in views.clone().filter(BoundView::writes) {
            let read = views
                .clone()
                .any(|other| !other.writes() && overlap(&other.view, &written.view));
            must(!read, Rule::StorageTextureAndRead)?;
        }
        bound.unaliased(device, layouts)?;
    }
    *fit = true;
    Ok(())
}
