//! What a bind-group layout, a bind group and a pipeline keep so that passes can be checked against them, and what a
//! bind group is checked for when it is made (`createBindGroup`'s validation).

use alloc::string::String;
use alloc::sync::Arc;
use alloc::vec::Vec;

use render_device::groups::{group_check, Bound, BoundTexture, GroupLimits};
use render_device::{
    BindGroupDesc, BindGroupEntry, BindGroupLayoutEntry, BindingResource, BufferId, TextureId,
    Topology, VertexBufferLayout, VertexStep, DYNAMIC_OFFSET_ALIGNMENT,
};

use crate::pass::writes;
use crate::rules::{limits, vertex_bytes, Checked, Rule};
use crate::wgsl::Least;
use crate::{ComputePipelineRecord, NullDevice, PipelineRecord};

/// A bind-group layout: its entries, by binding number.
#[derive(Debug)]
pub(crate) struct Layout {
    pub(crate) entries: Vec<BindGroupLayoutEntry>,
    /// Whether a binding of it is one a shader writes.
    pub(crate) writes: bool,
}

/// A layout as its groups and pipelines hold it: they outlive its id, as WebGPU's do.
pub(crate) type SharedLayout = Arc<Layout>;

impl Layout {
    /// The layout of `entries`, sorted by binding number.
    pub(crate) fn of(entries: Vec<BindGroupLayoutEntry>) -> SharedLayout {
        Arc::new(Layout {
            writes: entries.iter().any(|entry| writes(&entry.ty)),
            entries,
        })
    }

    /// Whether two layouts are "group-equivalent": the same bindings, each of the same visibility and type.
    pub(crate) fn equals(&self, other: &Layout) -> bool {
        core::ptr::eq(self, other)
            || (self.entries.len() == other.entries.len()
                && self.entries.iter().zip(&other.entries).all(|(a, b)| {
                    a.binding == b.binding && a.visibility == b.visibility && a.ty == b.ty
                }))
    }
}

/// A bind group.
#[derive(Debug)]
pub(crate) struct Group {
    pub(crate) layout: SharedLayout,
    /// Its entries as it was asked for.
    pub(crate) entries: Vec<BindGroupEntry>,
    /// Its entries in the order of its layout's.
    pub(crate) bound: Vec<BindGroupEntry>,
    /// The textures its views show, but for imported ones, which the device never destroys.
    textures: Vec<TextureId>,
}

impl Group {
    /// The buffers it binds.
    fn buffers(&self) -> impl Iterator<Item = BufferId> + '_ {
        self.bound.iter().filter_map(|entry| match entry.resource {
            BindingResource::Buffer { buffer, .. } => Some(buffer),
            _ => None,
        })
    }

    /// Whether nothing it binds was destroyed: what a submit asks of each group its passes set.
    pub(crate) fn intact(&self, device: &NullDevice) -> bool {
        self.buffers().all(|buffer| device.buffer_alive(buffer))
            && self
                .textures
                .iter()
                .all(|&texture| device.texture_alive(texture))
    }

    /// Whether there was memory for everything it binds.
    pub(crate) fn has_memory(&self, device: &NullDevice) -> bool {
        self.buffers().all(|buffer| device.has_memory(buffer.0))
            && self
                .textures
                .iter()
                .all(|&texture| device.has_memory(texture.0))
    }

    /// Whether it can be set: every buffer and every view it binds is alive.
    pub(crate) fn usable(&self, device: &NullDevice) -> bool {
        self.bound.iter().all(|entry| match entry.resource {
            BindingResource::Buffer { buffer, .. } => device.buffer_alive(buffer),
            BindingResource::TextureView(view) => device.view(view).is_some(),
            BindingResource::Sampler(_) => true,
        })
    }
}

/// What a draw needs of one vertex buffer slot.
#[derive(Clone, Copy, Debug)]
pub(crate) struct VertexNeed {
    pub(crate) step: VertexStep,
    pub(crate) stride: u32,
    /// Where its last attribute ends: the bytes the last vertex or instance needs.
    pub(crate) last: u32,
}

impl VertexNeed {
    pub(crate) fn of(buffer: &VertexBufferLayout<'_>) -> Self {
        VertexNeed {
            step: buffer.step,
            stride: buffer.stride,
            last: buffer
                .attributes
                .iter()
                .map(|attribute| {
                    attribute
                        .offset
                        .saturating_add(vertex_bytes(attribute.format))
                })
                .max()
                .unwrap_or(0),
        }
    }
}

/// A render pipeline: what it was asked for, and what a pass is checked against.
#[derive(Debug)]
pub(crate) struct HeldPipeline {
    pub(crate) record: PipelineRecord,
    pub(crate) layouts: Vec<SharedLayout>,
    /// What its draws' buffer bindings are held to.
    pub(crate) least: Vec<Least>,
    pub(crate) vertex: Vec<VertexNeed>,
    pub(crate) strip: bool,
    /// The rule its descriptor broke, in words: it fails at the next poll, as a browser answers a pipeline asked for.
    pub(crate) broken: Option<String>,
}

pub(crate) const fn is_strip(topology: Topology) -> bool {
    matches!(topology, Topology::TriangleStrip)
}

/// A compute pipeline, likewise.
#[derive(Debug)]
pub(crate) struct HeldCompute {
    pub(crate) record: ComputePipelineRecord,
    pub(crate) layouts: Vec<SharedLayout>,
    pub(crate) least: Vec<Least>,
    pub(crate) broken: Option<String>,
}

/// Checks a bind group and makes what is kept of it.
pub(crate) fn group(device: &NullDevice, desc: &BindGroupDesc<'_>) -> Checked<Group> {
    let layout = device.layout(desc.layout).ok_or(Rule::DeadHandle)?;
    let mut bound = desc.entries.to_vec();
    bound.sort_by_key(|entry| entry.binding);
    let mut textures = Vec::new();
    let mut held = Vec::with_capacity(bound.len());
    for entry in &bound {
        let what = match entry.resource {
            BindingResource::Buffer {
                buffer,
                offset,
                size,
            } => device.buffer(buffer).map(|of| Bound::Buffer {
                usage: of.usage,
                whole: of.size,
                offset,
                size,
            }),
            BindingResource::TextureView(view) => device.view_aspect(view).map(|(shown, aspect)| {
                if !device.texture_is_imported(shown.texture) {
                    textures.push(shown.texture);
                }
                Bound::View {
                    dimension: shown.dimension,
                    aspect,
                    texture: device.texture(shown.texture).map(|of| BoundTexture {
                        format: of.format,
                        usage: of.usage,
                        samples: of.samples,
                        levels: match shown.mip_count {
                            0 => of.mip_levels.saturating_sub(shown.base_mip),
                            count => count,
                        },
                    }),
                }
            }),
            BindingResource::Sampler(sampler) => device.sampler(sampler).map(Bound::Sampler),
        };
        held.push((entry.binding, what.ok_or(Rule::DeadHandle)?));
    }
    let limits = GroupLimits {
        uniform_size: limits::MAX_UNIFORM_BUFFER_BINDING_SIZE,
        storage_size: limits::MAX_STORAGE_BUFFER_BINDING_SIZE,
        uniform_alignment: DYNAMIC_OFFSET_ALIGNMENT,
        storage_alignment: DYNAMIC_OFFSET_ALIGNMENT,
        float32_filterable: device.caps.float32_filterable,
    };
    group_check(&layout.entries, &held, &limits)?;
    Ok(Group {
        layout,
        entries: desc.entries.to_vec(),
        bound,
        textures,
    })
}
