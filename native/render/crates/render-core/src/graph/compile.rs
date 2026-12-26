//! The compile half of the graph: the declarations checked in order, the targets resolved to sizes, taken from the
//! GPU context's texture pool (kept across frames while their description holds), and each pass's attachments and
//! reads laid out for `execute`. Allocates nothing on the core's heap: every column was reserved.

use render_device::{
    texture_usage, ColorAttachment, DepthAttachment, Device, TextureDimension, TextureFormat,
};

use super::declare::{Access, Size};
use super::{GraphError, GraphErrorKind, GraphState, Held, PassTargets, ReadView};
use crate::gpu::{GpuContext, Label, TextureSpec};

/// The second part of every graph target's label: `<creating pass>/target/<resource name>`.
pub const TARGET_FEATURE: &str = "target";

/// What a pass's targets resolve to, laid out by `compile`.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Compiled {
    /// Its colour attachments: `colour[colour_first..colour_first + colour_count]`.
    pub colour_first: u32,
    pub colour_count: u32,
    pub depth: Option<DepthAttachment>,
    /// What it samples: `reads[reads_first..reads_first + reads_count]`.
    pub reads_first: u32,
    pub reads_count: u32,
    /// The attachments' size and sample count; zero without an attachment.
    pub size: [u32; 2],
    pub samples: u32,
}

/// Whether `format` is a depth format (a depth attachment's; a colour attachment's otherwise).
pub(crate) const fn is_depth(format: TextureFormat) -> bool {
    matches!(
        format,
        TextureFormat::Depth16Unorm
            | TextureFormat::Depth24Plus
            | TextureFormat::Depth24PlusStencil8
            | TextureFormat::Depth32Float
    )
}

/// Not a resource index.
const NONE: u16 = u16::MAX;

impl GraphState {
    /// `size` resolved against the surface, or the error it is.
    fn extent(&self, size: Size) -> Result<[u32; 2], GraphErrorKind> {
        let [width, height] = self.surface;
        match size {
            Size::Fixed { width, height } if width > 0 && height > 0 => Ok([width, height]),
            Size::Fixed { .. } => Err(GraphErrorKind::BadDescription),
            _ if width == 0 || height == 0 => Err(GraphErrorKind::NoSurfaceSize),
            Size::Surface => Ok([width, height]),
            Size::Scaled(factor) if factor.is_finite() && factor > 0.0 => {
                let scale = |side: u32| ((side as f32 * factor) as u32).max(1);
                Ok([scale(width), scale(height)])
            }
            Size::Scaled(_) => Err(GraphErrorKind::BadDescription),
        }
    }

    /// Checks the declarations in pass order: every name used was created, by this pass or an earlier one; every
    /// read and every load is of what an earlier pass wrote; an attachment's format suits it; each description is
    /// whole. Fills each resource's spec (`specs`, by resource) and each access's resource index.
    fn check(&mut self) -> Result<(), GraphError> {
        self.specs.clear();
        self.written.clear();
        for resource in &self.resources {
            let fail = |kind| GraphError {
                kind,
                pass: self.passes[usize::from(resource.creator)].name,
                resource: resource.name,
            };
            let decl = &resource.decl;
            if decl.samples == 0 || decl.mips == 0 || decl.layers == 0 {
                return Err(fail(GraphErrorKind::BadDescription));
            }
            let [width, height] = self.extent(decl.size).map_err(fail)?;
            self.specs.push(TextureSpec {
                width,
                height,
                depth_or_layers: decl.layers,
                mip_levels: decl.mips,
                samples: decl.samples,
                dimension: TextureDimension::D2,
                format: decl.format,
                usage: decl.usage,
            });
            self.written.push(NONE);
        }
        self.resolved.clear();
        for (index, pass) in self.passes.iter().enumerate() {
            let index = index as u16;
            let range = pass.first as usize..(pass.first + pass.count) as usize;
            for access in &self.accesses[range] {
                let fail = |kind| GraphError {
                    kind,
                    pass: pass.name,
                    resource: access.name,
                };
                let Some(at) = self.resources.iter().position(|r| r.name == access.name) else {
                    return Err(fail(GraphErrorKind::NeverCreated));
                };
                if self.resources[at].creator > index {
                    return Err(fail(GraphErrorKind::CreatedAfterUse));
                }
                let written = self.written[at];
                if access.access.needs_earlier_write() && (written == NONE || written >= index) {
                    return Err(fail(GraphErrorKind::ReadBeforeWrite));
                }
                let spec = &mut self.specs[at];
                match access.access {
                    Access::Sampled => spec.usage |= texture_usage::TEXTURE_BINDING,
                    Access::Colour { .. } if is_depth(spec.format) => {
                        return Err(fail(GraphErrorKind::WrongFormatForAttachment))
                    }
                    Access::Depth { .. } if !is_depth(spec.format) => {
                        return Err(fail(GraphErrorKind::WrongFormatForAttachment))
                    }
                    Access::Colour { .. } | Access::Depth { .. } => {
                        spec.usage |= texture_usage::RENDER_ATTACHMENT;
                    }
                }
                if access.access.writes() && written == NONE {
                    self.written[at] = index;
                }
                self.resolved.push(at as u16);
            }
        }
        Ok(())
    }

    /// Keeps every held texture whose resource is declared again with the same spec and label; gives the rest back
    /// to the pool (the context destroys them after its keep-frames, unless asked for again); takes what is missing.
    fn allocate<D: Device>(
        &mut self,
        gpu: &mut GpuContext,
        device: &mut D,
    ) -> Result<(), GraphError> {
        // Another device: every held id is dead with the one it came from (the context forgets them too).
        let epoch = device.epoch();
        if epoch != self.epoch {
            self.held.clear();
            self.epoch = epoch;
        }
        for held in &mut self.held {
            held.used = false;
        }
        for (resource, spec) in self.resources.iter().zip(&self.specs) {
            let creator = self.passes[usize::from(resource.creator)].name;
            if let Some(held) = self.held.iter_mut().find(|held| {
                held.name == resource.name && held.creator == creator && held.spec == *spec
            }) {
                held.used = true;
            }
        }
        self.held.retain(|held| {
            if !held.used {
                gpu.texture_release(held.texture);
            }
            held.used
        });
        self.slots.clear();
        for (resource, spec) in self.resources.iter().zip(&self.specs) {
            let creator = self.passes[usize::from(resource.creator)].name;
            let slot = match self.held.iter().position(|held| held.name == resource.name) {
                Some(slot) => slot,
                None => {
                    let label = Label::new(creator, TARGET_FEATURE, resource.name);
                    let texture = gpu
                        .texture(device, label, spec)
                        .map_err(|error| GraphError {
                            kind: GraphErrorKind::Device(error),
                            pass: creator,
                            resource: resource.name,
                        })?;
                    // room for every resource was reserved, and the held are a subset of this frame's
                    self.held.push(Held {
                        name: resource.name,
                        creator,
                        spec: *spec,
                        texture,
                        used: true,
                    });
                    self.held.len() - 1
                }
            };
            self.slots.push(slot as u16);
        }
        Ok(())
    }

    /// Lays out each pass's attachments and reads, and checks a pass's attachments share a size and sample count.
    fn lay_out(&mut self) -> Result<(), GraphError> {
        self.colour.clear();
        self.reads.clear();
        self.compiled.clear();
        for pass in &self.passes {
            let mut out = Compiled {
                colour_first: self.colour.len() as u32,
                reads_first: self.reads.len() as u32,
                ..Compiled::default()
            };
            let range = pass.first as usize..(pass.first + pass.count) as usize;
            for (access, &resource) in self.accesses[range.clone()]
                .iter()
                .zip(&self.resolved[range])
            {
                let fail = |kind| GraphError {
                    kind,
                    pass: pass.name,
                    resource: access.name,
                };
                let held = &self.held[usize::from(self.slots[usize::from(resource)])];
                let texture = held.texture;
                if access.access.writes() {
                    let size = [held.spec.width, held.spec.height];
                    if out.samples == 0 {
                        out.size = size;
                        out.samples = held.spec.samples;
                    } else if out.size != size || out.samples != held.spec.samples {
                        return Err(fail(GraphErrorKind::AttachmentsDiffer));
                    }
                }
                match access.access {
                    Access::Sampled => {
                        self.reads.push(ReadView {
                            name: access.name,
                            texture,
                        });
                        out.reads_count += 1;
                    }
                    Access::Colour { load, store } => {
                        if out.colour_count as usize >= super::MAX_COLOUR_ATTACHMENTS {
                            return Err(fail(GraphErrorKind::TooManyColourAttachments));
                        }
                        self.colour.push(ColorAttachment {
                            view: texture.view,
                            load,
                            store,
                        });
                        out.colour_count += 1;
                    }
                    Access::Depth { load, store } => {
                        if out.depth.is_some() {
                            return Err(fail(GraphErrorKind::UsedTwice));
                        }
                        out.depth = Some(DepthAttachment {
                            view: texture.view,
                            load,
                            store,
                        });
                    }
                }
            }
            self.compiled.push(out);
        }
        Ok(())
    }

    /// The frame's compile: see [`super::compile`].
    pub(crate) fn compile_frame<D: Device>(
        &mut self,
        gpu: &mut GpuContext,
        device: &mut D,
    ) -> Result<(), GraphError> {
        if let Some(error) = self.error {
            return Err(error);
        }
        self.check()?;
        self.allocate(gpu, device)?;
        self.lay_out()
    }

    /// The compiled targets of pass `index`.
    pub(crate) fn targets_of(&self, index: usize) -> Option<PassTargets<'_>> {
        let out = self.compiled.get(index)?;
        let colour = out.colour_first as usize..(out.colour_first + out.colour_count) as usize;
        let reads = out.reads_first as usize..(out.reads_first + out.reads_count) as usize;
        Some(PassTargets {
            name: self.passes[index].name,
            colour: &self.colour[colour],
            depth: out.depth,
            reads: &self.reads[reads],
            size: out.size,
            samples: out.samples,
        })
    }
}
