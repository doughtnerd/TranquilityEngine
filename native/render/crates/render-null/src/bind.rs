//! What a bind-group layout, a bind group and a pipeline keep so that passes can be checked against them, and what a
//! bind group is checked for when it is made (`createBindGroup`'s validation).

use alloc::sync::Arc;
use alloc::vec::Vec;

use render_device::{
    buffer_usage, texture_usage, BindGroupDesc, BindGroupEntry, BindGroupLayoutEntry,
    BindingResource, BindingType, BufferId, TextureId, Topology, VertexBufferLayout, VertexStep,
    DYNAMIC_OFFSET_ALIGNMENT,
};

use crate::pass::writes;
use crate::rules::{inside, limits, must, sample_type_fits, vertex_bytes, Checked, Rule};
use crate::{ComputePipelineRecord, NullDevice, PipelineRecord};

/// A bind-group layout: its entries, by binding number.
#[derive(Debug)]
pub(crate) struct Layout {
    pub(crate) entries: Vec<BindGroupLayoutEntry>,
    /// Whether a binding of it is read-write storage.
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
    pub(crate) vertex: Vec<VertexNeed>,
    pub(crate) strip: bool,
    /// The rule its descriptor broke: it fails at the next poll, as a browser answers a pipeline asked for.
    pub(crate) broken: Option<Rule>,
}

pub(crate) const fn is_strip(topology: Topology) -> bool {
    matches!(topology, Topology::TriangleStrip)
}

/// A compute pipeline, likewise.
#[derive(Debug)]
pub(crate) struct HeldCompute {
    pub(crate) record: ComputePipelineRecord,
    pub(crate) layouts: Vec<SharedLayout>,
    pub(crate) broken: Option<Rule>,
}

/// Checks a bind group and makes what is kept of it.
pub(crate) fn group(device: &NullDevice, desc: &BindGroupDesc<'_>) -> Checked<Group> {
    let layout = device.layout(desc.layout).ok_or(Rule::DeadHandle)?;
    let alive = desc.entries.iter().all(|entry| match entry.resource {
        BindingResource::Buffer { buffer, .. } => device.buffer_alive(buffer),
        BindingResource::TextureView(view) => device.view(view).is_some(),
        BindingResource::Sampler(sampler) => !sampler.is_null(),
    });
    must(alive, Rule::DeadHandle)?;
    let mut bound = desc.entries.to_vec();
    bound.sort_by_key(|entry| entry.binding);
    let same = bound.len() == layout.entries.len()
        && bound
            .iter()
            .zip(&layout.entries)
            .all(|(entry, asked)| entry.binding == asked.binding);
    if !same {
        // of other bindings than its layout: nothing more is checked of it
        return Ok(Group {
            layout,
            entries: desc.entries.to_vec(),
            bound: Vec::new(),
            textures: Vec::new(),
        });
    }
    let mut textures = Vec::new();
    for (entry, asked) in bound.iter().zip(&layout.entries) {
        match (entry.resource, asked.ty) {
            (
                BindingResource::Buffer {
                    buffer,
                    offset,
                    size,
                },
                BindingType::UniformBuffer { min_size, .. }
                | BindingType::StorageBuffer { min_size, .. },
            ) => {
                let uniform = matches!(asked.ty, BindingType::UniformBuffer { .. });
                let held = device.buffer(buffer).ok_or(Rule::DeadHandle)?;
                let usage = if uniform {
                    buffer_usage::UNIFORM
                } else {
                    buffer_usage::STORAGE
                };
                must(held.usage & usage != 0, Rule::GroupBufferUsage)?;
                must(
                    offset.is_multiple_of(DYNAMIC_OFFSET_ALIGNMENT),
                    Rule::GroupBufferAlignment,
                )?;
                let size = if size == 0 {
                    held.size.saturating_sub(offset)
                } else {
                    size
                };
                must(
                    size > 0 && inside(offset, size, held.size),
                    Rule::GroupBufferRange,
                )?;
                must(size >= min_size, Rule::GroupBufferMinSize)?;
                if uniform {
                    must(
                        size <= limits::MAX_UNIFORM_BUFFER_BINDING_SIZE,
                        Rule::GroupUniformSize,
                    )?;
                } else {
                    must(
                        size.is_multiple_of(4) && size <= limits::MAX_STORAGE_BUFFER_BINDING_SIZE,
                        Rule::GroupStorageSize,
                    )?;
                }
            }
            (
                BindingResource::TextureView(view),
                BindingType::Texture {
                    sample,
                    dimension,
                    multisampled,
                },
            ) => {
                let (shown, aspect) = device.view_aspect(view).ok_or(Rule::DeadHandle)?;
                must(shown.dimension == dimension, Rule::GroupViewDimension)?;
                if let Some(of) = device.texture(shown.texture) {
                    must(
                        of.usage & texture_usage::TEXTURE_BINDING != 0,
                        Rule::GroupTextureUsage,
                    )?;
                    must((of.samples > 1) == multisampled, Rule::GroupSamples)?;
                    must(
                        sample_type_fits(of.format, aspect, sample, device.caps.float32_filterable),
                        Rule::GroupSampleType,
                    )?;
                }
                if !device.texture_is_imported(shown.texture) {
                    textures.push(shown.texture);
                }
            }
            (BindingResource::Sampler(sampler), BindingType::Sampler(kind)) => {
                let held = device.sampler(sampler).ok_or(Rule::DeadHandle)?;
                must(held.fits(kind), Rule::GroupSampler)?;
            }
            _ => return Err(Rule::GroupResourceKind),
        }
    }
    Ok(Group {
        layout,
        entries: desc.entries.to_vec(),
        bound,
        textures,
    })
}
