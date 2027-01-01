//! The compile half of the graph: the declarations checked in order, the passes nothing reads culled, the targets
//! resolved to sizes and taken from the GPU context's texture pool (kept across frames while their description
//! holds, lent to resources whose uses do not overlap), and each pass's attachments and reads laid out for
//! `execute`. Allocates nothing on the core's heap: every column was reserved.

use render_device::{
    buffer_usage, sample_count_valid, texture_usage, textures, Caps, ColorAttachment,
    DepthAttachment, Device, TextureDesc, TextureDimension, TextureViewDimension, TextureViewId,
};

use super::declare::{Access, Lifetime, Size, Subresource, MAX_VIEWS, PASS_VIEW};
use super::kinds::{PassWork, Phase};
use super::pass_set::{PassSet, ResourceSet};
use super::{
    BoundView, BufferSpec, BufferUse, GraphError, GraphErrorKind, GraphState, Held, Object,
    PassTargets, ReadView, MAX_COLOUR_ATTACHMENTS, MAX_PASSES,
};
use crate::gpu::{GpuContext, Label, TextureSpec, ViewSpec};

/// The second part of every graph target's label: `<creating pass>/target/<resource name>`.
pub const TARGET_FEATURE: &str = "target";
/// The second part of every graph buffer's label: `<creating pass>/buffer/<resource name>` (D1b).
pub const BUFFER_FEATURE: &str = "buffer";

/// The second part of a view's targets' labels, by view: `target` for view 0 (the frame's), `target.<view>` for the
/// others ([`super::PassBuilder::view`]; D1b).
const TARGET_FEATURES: [&str; MAX_VIEWS as usize] = [
    TARGET_FEATURE,
    "target.1",
    "target.2",
    "target.3",
    "target.4",
    "target.5",
    "target.6",
    "target.7",
    "target.8",
    "target.9",
    "target.10",
    "target.11",
    "target.12",
    "target.13",
    "target.14",
    "target.15",
];

/// The second part of a view's buffers' labels, as [`TARGET_FEATURES`] is its targets'.
const BUFFER_FEATURES: [&str; MAX_VIEWS as usize] = [
    BUFFER_FEATURE,
    "buffer.1",
    "buffer.2",
    "buffer.3",
    "buffer.4",
    "buffer.5",
    "buffer.6",
    "buffer.7",
    "buffer.8",
    "buffer.9",
    "buffer.10",
    "buffer.11",
    "buffer.12",
    "buffer.13",
    "buffer.14",
    "buffer.15",
];

/// The label of a resource's object: `<creator>/<feature of its kind and view>/<name>`.
fn label(creator: &'static str, view: u16, buffer: bool, name: &'static str) -> Label<'static> {
    let features = if buffer {
        &BUFFER_FEATURES
    } else {
        &TARGET_FEATURES
    };
    Label::new(creator, features[usize::from(view) % features.len()], name)
}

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
    /// Its storage and copy uses: `bound[bound_first..bound_first + bound_count]`.
    pub bound_first: u32,
    pub bound_count: u32,
    /// Its buffers: `buffer_uses[buffers_first..buffers_first + buffers_count]`.
    pub buffers_first: u32,
    pub buffers_count: u32,
    /// The attachments' size and sample count; zero without an attachment.
    pub size: [u32; 2],
    pub samples: u32,
}

/// The width and height of level `mip` of a texture of `spec`: an attachment's size.
fn level_size(spec: &TextureSpec, mip: u32) -> [u32; 2] {
    [spec.width, spec.height].map(|side| side.checked_shr(mip).unwrap_or(0).max(1))
}

/// The layers of a texture of `spec`, as a part of it counts them: a volume has one, whatever its depth.
fn layers_of(spec: &TextureSpec) -> u32 {
    match spec.dimension {
        TextureDimension::D2 => spec.depth_or_layers,
        TextureDimension::D3 => 1,
    }
}

/// Whether a texture of `spec` can be seen as `dimension` over `layers` of its layers (`None`: as its own shape):
/// WebGPU's rules for a view, a volume's a volume and a cube's faces square.
fn shaped(spec: &TextureSpec, dimension: Option<TextureViewDimension>, layers: u32) -> bool {
    let volume = spec.dimension == TextureDimension::D3;
    let square = spec.width == spec.height;
    match dimension {
        None => true,
        Some(TextureViewDimension::D3) => volume,
        Some(_) if volume => false,
        Some(TextureViewDimension::D2) => layers == 1,
        Some(TextureViewDimension::D2Array) => true,
        Some(TextureViewDimension::Cube) => layers == 6 && square,
        Some(TextureViewDimension::CubeArray) => layers % 6 == 0 && square,
    }
}

/// A texture of `spec` as the device's rules read it (which none of them does by its label).
fn description(spec: &TextureSpec) -> TextureDesc<'static> {
    TextureDesc {
        label: "",
        width: spec.width,
        height: spec.height,
        depth_or_layers: spec.depth_or_layers,
        mip_levels: spec.mip_levels,
        samples: spec.samples,
        dimension: spec.dimension,
        format: spec.format,
        usage: spec.usage,
    }
}

/// Whether a texture made as `held` serves a resource of `spec`: the same in all but usage, and its usage holds every
/// bit `spec` needs (a history sampled but not drawn this frame keeps the texture it was drawn into before).
fn fits(held: &TextureSpec, spec: &TextureSpec) -> bool {
    held.usage & spec.usage == spec.usage
        && TextureSpec {
            usage: held.usage,
            ..*spec
        } == *held
}

/// Whether the object `held` holds serves a resource of `texture`'s spec (or `buffer`'s, for a buffer): of the same
/// kind, and [`fits`] (a buffer: the same size, its usage holding every bit needed).
fn object_fits(held: &Object, buffer: Option<&BufferSpec>, texture: &TextureSpec) -> bool {
    match (held, buffer) {
        (Object::Texture { spec, .. }, None) => fits(spec, texture),
        (Object::Buffer { spec, .. }, Some(buffer)) => {
            spec.size == buffer.size && spec.usage & buffer.usage == buffer.usage
        }
        _ => false,
    }
}

/// What a persistent buffer is made for beside what its first frame does with it. An object's uses are fixed when it is
/// made, so a pass that joins in a later frame and reads it another way (copies it, draws by it) would have it made anew,
/// empty, under the passes that count on what it holds.
const KEPT_BUFFER_USES: u32 =
    buffer_usage::STORAGE | buffer_usage::INDIRECT | buffer_usage::COPY_SRC | buffer_usage::COPY_DST;
/// The same of a persistent texture, whose every format can be read and copied.
const KEPT_TEXTURE_USES: u32 = texture_usage::TEXTURE_BINDING | texture_usage::COPY_SRC;

/// Not a resource or pass index.
const NONE: u16 = u16::MAX;

impl GraphState {
    /// `size` resolved against the surface, the internal size and the resources before this one (whose specs are
    /// `specs`), or the error it is.
    fn extent(&self, size: Size, view: u16) -> Result<[u32; 2], GraphErrorKind> {
        let scaled = |[width, height]: [u32; 2], factor: f32| {
            if !(factor.is_finite() && factor > 0.0) {
                return Err(GraphErrorKind::BadDescription);
            }
            let scale = |side: u32| ((side as f32 * factor) as u32).max(1);
            Ok([scale(width), scale(height)])
        };
        match size {
            Size::Fixed { width, height } if width > 0 && height > 0 => Ok([width, height]),
            Size::Fixed { .. } => Err(GraphErrorKind::BadDescription),
            Size::Like(name) => {
                // the same view's instance, else the frame's; a buffer has no size of a texture
                let earlier = &self.resources[..self.specs.len()];
                let of = |view: u16| {
                    earlier
                        .iter()
                        .position(|r| r.name == name && r.view == view)
                };
                match of(view).or_else(|| of(0)) {
                    Some(at) if earlier[at].buffer.is_some() => {
                        Err(GraphErrorKind::WrongResourceKind)
                    }
                    Some(at) => Ok([self.specs[at].width, self.specs[at].height]),
                    None => Err(GraphErrorKind::NeverCreated),
                }
            }
            _ if self.surface.contains(&0) => Err(GraphErrorKind::NoSurfaceSize),
            Size::Surface => Ok(self.surface),
            Size::Scaled(factor) => scaled(self.surface, factor),
            Size::Internal => Ok(self.internal_size()),
            Size::InternalScaled(factor) => scaled(self.internal_size(), factor),
        }
    }

    /// Checks the declarations in pass order: every name used was created, by this pass or an earlier one; every
    /// read and every load is of what an earlier pass wrote (or, for a history or persistent resource, of what an
    /// earlier frame wrote); a pass uses a name once (but a history resource's previous-frame read beside its first
    /// write); an attachment's format suits it; a pass's attachments share their size and sample count; each
    /// description is whole and one a device of `caps` takes. Fills each resource's spec (`specs`), its first writer (`written`) and each access's
    /// resource index (`resolved`).
    fn check(&mut self, caps: &Caps) -> Result<(), GraphError> {
        self.specs.clear();
        self.buffer_specs.clear();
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
            let buffer = resource
                .buffer
                .map_or(BufferSpec::default(), |buffer| BufferSpec {
                    size: buffer.size,
                    usage: buffer.usage,
                });
            if resource.buffer.is_some() && buffer.size == 0 {
                return Err(fail(GraphErrorKind::BadDescription));
            }
            let kept = resource.lifetime() == Lifetime::Persistent;
            self.buffer_specs.push(BufferSpec {
                usage: buffer.usage | if kept && resource.buffer.is_some() { KEPT_BUFFER_USES } else { 0 },
                ..buffer
            });
            let [width, height] = self.extent(decl.size, resource.view).map_err(fail)?;
            self.specs.push(TextureSpec {
                width,
                height,
                depth_or_layers: decl.layers,
                mip_levels: decl.mips,
                samples: decl.samples,
                dimension: decl.dimension,
                format: decl.format,
                usage: decl.usage | if kept && resource.buffer.is_none() { KEPT_TEXTURE_USES } else { 0 },
            });
            self.written.push(NONE);
        }
        self.resolved.clear();
        self.resolved.extend(self.accesses.iter().map(|_| NONE));
        // in the order the passes run: `index` is a position in it
        for (index, &pass_index) in self.order.iter().enumerate() {
            let index = index as u16;
            let pass = &self.passes[usize::from(pass_index)];
            let start = pass.first as usize;
            let range = start..start + pass.count as usize;
            // the pass's attachments: their size and sample count, and how many
            let mut extent: Option<([u32; 2], u32)> = None;
            let mut colours = 0;
            let mut depths = 0;
            for (offset, access) in self.accesses[range].iter().enumerate() {
                let fail = |kind| GraphError {
                    kind,
                    pass: pass.name,
                    resource: access.name,
                };
                let Some(at) = self.find(access.name, access.view, pass.view) else {
                    return Err(fail(GraphErrorKind::NeverCreated));
                };
                if self.rank[usize::from(self.resources[at].creator)] > index {
                    return Err(fail(GraphErrorKind::CreatedAfterUse));
                }
                let resolves = matches!(access.access, Access::Resolve { .. });
                let wrong_for_work = match pass.work {
                    PassWork::Raster | PassWork::Fullscreen => access.access.copies(),
                    PassWork::Compute => {
                        access.access.attaches()
                            || access.access.copies()
                            || resolves
                            || matches!(access.access, Access::Vertex | Access::Index)
                    }
                    PassWork::Copy => {
                        !(access.access.copies() || access.access == Access::Readback)
                    }
                };
                if wrong_for_work {
                    return Err(fail(GraphErrorKind::WrongAccessForWork));
                }
                let part = &access.sub;
                // a buffer has no layers or levels and is used by a buffer's access or a copy's; a texture has no
                // byte range and is used by a texture's or a copy's
                let is_buffer = self.resources[at].buffer.is_some();
                let wrong_kind = if is_buffer {
                    access.access.texture_only() || !part.is_whole()
                } else {
                    access.access.buffer_only() || !access.range.is_whole()
                };
                if wrong_kind {
                    return Err(fail(GraphErrorKind::WrongResourceKind));
                }
                // the bytes a copy or a readback uses: inside the buffer, on 4-byte boundaries
                let ranged = access.access.copies() || access.access == Access::Readback;
                if is_buffer
                    && ranged
                    && access
                        .range
                        .resolve(self.buffer_specs[at].size)
                        .is_none()
                {
                    return Err(fail(GraphErrorKind::BadSubresource));
                }
                let lifetime = self.resources[at].lifetime();
                let written = self.written[at];
                // the part it uses: inside the texture, of a shape its view can have, one layer of one level for an
                // attachment (so not the whole of an array or a mip chain either, and no slice of a volume), one level
                // that is no cube for a storage texture, one level for a copy
                let stored = !is_buffer && access.access.stores();
                if !part.is_whole() || access.access.attaches() || stored {
                    let spec = &self.specs[at];
                    let Some([_, layers, _, mips]) =
                        part.resolve(layers_of(spec), spec.mip_levels)
                    else {
                        return Err(fail(GraphErrorKind::BadSubresource));
                    };
                    let attached = access.access.attaches() || resolves;
                    let volume = spec.dimension == TextureDimension::D3;
                    let cube = matches!(
                        part.dimension,
                        Some(TextureViewDimension::Cube | TextureViewDimension::CubeArray)
                    );
                    if !shaped(spec, part.dimension, layers)
                        || (attached && (layers != 1 || mips != 1 || volume))
                        || (stored && (mips != 1 || cube))
                    {
                        return Err(fail(GraphErrorKind::BadSubresource));
                    }
                }
                // a second use in the pass of a part the first one shares (the builder let only a read beside a
                // write through): a history resource's read of the frame before, in the pass that first writes it
                // this frame
                let twice = self.accesses[start..start + offset]
                    .iter()
                    .zip(&self.resolved[start..start + offset])
                    .any(|(other, &resource)| {
                        let apart = pass.chained || other.before != access.before;
                        let two_reads = other.access.reads_only()
                            && access.access.reads_only()
                            && other.access != access.access;
                        usize::from(resource) == at
                            && other.sub.overlaps(part)
                            && other.range.overlaps(&access.range)
                            && !two_reads
                            && !apart
                    });
                if twice && (lifetime != Lifetime::History || (written != NONE && written != index))
                {
                    return Err(fail(GraphErrorKind::UsedTwice));
                }
                if access.before && lifetime != Lifetime::History {
                    return Err(fail(GraphErrorKind::ReadBeforeWrite));
                }
                // in a chain an access sees what one declared before it in the same pass wrote
                let unwritten =
                    written == NONE || written > index || (written == index && !pass.chained);
                if access.access.needs_earlier_write() && unwritten && !access.before {
                    let from_an_earlier_frame = match lifetime {
                        Lifetime::Frame => false,
                        Lifetime::History => access.access.reads_only() && !pass.chained,
                        Lifetime::Persistent => true,
                    };
                    if !from_an_earlier_frame {
                        return Err(fail(GraphErrorKind::ReadBeforeWrite));
                    }
                }
                if is_buffer {
                    let usage = match access.access {
                        Access::Uniform => buffer_usage::UNIFORM,
                        Access::Vertex => buffer_usage::VERTEX,
                        Access::Index => buffer_usage::INDEX,
                        Access::Indirect => buffer_usage::INDIRECT,
                        Access::Upload | Access::CopyDestination => buffer_usage::COPY_DST,
                        Access::CopySource | Access::Readback => buffer_usage::COPY_SRC,
                        Access::StorageRead | Access::StorageWrite | Access::StorageReadWrite => {
                            buffer_usage::STORAGE
                        }
                        _ => 0,
                    };
                    self.buffer_specs[at].usage |= usage;
                    if access.access.writes() && written == NONE {
                        self.written[at] = index;
                    }
                    self.resolved[start + offset] = at as u16;
                    continue;
                }
                let spec = &mut self.specs[at];
                match access.access {
                    Access::Uniform
                    | Access::Vertex
                    | Access::Index
                    | Access::Indirect
                    | Access::Upload
                    | Access::Readback => {}
                    Access::Sampled => spec.usage |= texture_usage::TEXTURE_BINDING,
                    Access::Colour { .. } if spec.format.is_depth() => {
                        return Err(fail(GraphErrorKind::WrongFormatForAttachment))
                    }
                    Access::Depth { .. } if !spec.format.is_depth() => {
                        return Err(fail(GraphErrorKind::WrongFormatForAttachment))
                    }
                    Access::Colour { .. } | Access::Depth { .. } => {
                        spec.usage |= texture_usage::RENDER_ATTACHMENT;
                    }
                    Access::StorageRead | Access::StorageWrite | Access::StorageReadWrite
                        if !spec.format.stores_on(caps) =>
                    {
                        return Err(fail(GraphErrorKind::WrongFormatForStorage))
                    }
                    Access::StorageRead | Access::StorageWrite | Access::StorageReadWrite => {
                        spec.usage |= texture_usage::STORAGE_BINDING;
                    }
                    Access::CopySource => spec.usage |= texture_usage::COPY_SRC,
                    Access::CopyDestination => spec.usage |= texture_usage::COPY_DST,
                    Access::Resolve { .. } => spec.usage |= texture_usage::RENDER_ATTACHMENT,
                }
                let spec = self.specs[at];
                if let Access::Resolve { from } = access.access {
                    // `from`: a colour attachment of this pass, multisampled, of a format that resolves (not
                    // `R32Float`, WebGPU's core table), of this texture's format and size; into one level of one layer
                    let into = spec;
                    let source = self.find(from, PASS_VIEW, pass.view);
                    let attached = source.is_some_and(|source| {
                        self.accesses[start..start + pass.count as usize]
                            .iter()
                            .any(|a| {
                                matches!(a.access, Access::Colour { .. })
                                    && self.find(a.name, a.view, pass.view) == Some(source)
                            })
                    });
                    let one = part.is_whole() && into.depth_or_layers == 1 && into.mip_levels == 1
                        || !part.is_whole();
                    let fits = source.is_some_and(|source| {
                        let source = &self.specs[source];
                        source.samples > 1
                            && into.samples == 1
                            && into.dimension == TextureDimension::D2
                            && source.format == into.format
                            && source.format.resolves()
                            && [source.width, source.height] == [into.width, into.height]
                    });
                    if !attached || !fits || !one {
                        return Err(fail(GraphErrorKind::BadResolve));
                    }
                }
                if access.access.attaches() {
                    let this = (level_size(&spec, part.base_mip), spec.samples);
                    match extent {
                        None => extent = Some(this),
                        Some(first) if first != this => {
                            return Err(fail(GraphErrorKind::AttachmentsDiffer))
                        }
                        Some(_) => {}
                    }
                }
                match access.access {
                    Access::Colour { .. } => {
                        colours += 1;
                        if colours > MAX_COLOUR_ATTACHMENTS {
                            return Err(fail(GraphErrorKind::TooManyColourAttachments));
                        }
                    }
                    Access::Depth { .. } => {
                        depths += 1;
                        if depths > 1 {
                            return Err(fail(GraphErrorKind::UsedTwice));
                        }
                    }
                    _ => {}
                }
                if access.access.writes() && written == NONE {
                    self.written[at] = index;
                }
                self.resolved[start + offset] = at as u16;
            }
            if pass.work == PassWork::Copy {
                self.check_copies(usize::from(pass_index))?;
            }
        }
        // what WebGPU asks of a multisampled texture (D1b): 4 samples (1 is single-sampled), one level and one layer,
        // a format that multisamples, no storage use; after the passes, so a pass whose attachments differ in samples
        // says so first
        for (resource, spec) in self.resources.iter().zip(&self.specs) {
            if resource.buffer.is_some() || spec.samples == 1 {
                continue;
            }
            let fits = sample_count_valid(spec.samples)
                && spec.mip_levels == 1
                && spec.depth_or_layers == 1
                && spec.dimension == TextureDimension::D2
                && spec.format.multisamples()
                && spec.usage & texture_usage::STORAGE_BINDING == 0;
            if !fits {
                return Err(GraphError {
                    kind: GraphErrorKind::BadSamples,
                    pass: self.passes[usize::from(resource.creator)].name,
                    resource: resource.name,
                });
            }
        }
        Ok(())
    }

    /// Whether copy pass `index`'s copies pair (CM2, seam S0b): as many sources as destinations, and each n-th pair of
    /// one format, one level size and as many layers, one level each, not overlapping within one resource. A pair of
    /// buffers (CM3, seam S0b): two different buffers, the source's bytes inside the destination from its offset. A
    /// texture paired with a buffer is no copy the device has.
    fn check_copies(&self, index: usize) -> Result<(), GraphError> {
        let pass = &self.passes[index];
        let range = pass.first as usize..(pass.first + pass.count) as usize;
        let accesses = &self.accesses[range.clone()];
        let resources = &self.resolved[range];
        let fail = |resource: &'static str| GraphError {
            kind: GraphErrorKind::BadCopy,
            pass: pass.name,
            resource,
        };
        // the n-th access of a kind: its resource index and its access
        let nth = |wanted: fn(&Access) -> bool, n: usize| {
            accesses
                .iter()
                .zip(resources)
                .filter(move |(access, _)| wanted(&access.access))
                .nth(n)
                .map(|(access, &resource)| (usize::from(resource), access))
        };
        let source = |access: &Access| matches!(access, Access::CopySource);
        let destination = |access: &Access| matches!(access, Access::CopyDestination);
        let mut n = 0;
        loop {
            let (from, to) = match (nth(source, n), nth(destination, n)) {
                (None, None) => return Ok(()),
                (Some((_, access)), None) | (None, Some((_, access))) => {
                    return Err(fail(access.name))
                }
                (Some(from), Some(to)) => (from, to),
            };
            let ((from, from_access), (to, to_access)) = (from, to);
            let buffer = |at: usize| self.resources[at].buffer.is_some();
            match (buffer(from), buffer(to)) {
                (false, false) => {}
                (true, true) => {
                    // each range was found inside its buffer by `check`; the destination's is its room
                    let bytes = from_access.range.resolve(self.buffer_specs[from].size);
                    let room = to_access.range.resolve(self.buffer_specs[to].size);
                    let fits = matches!((bytes, room), (Some([_, bytes]), Some([_, room])) if bytes <= room);
                    if from == to || !fits {
                        return Err(fail(to_access.name));
                    }
                    n += 1;
                    continue;
                }
                _ => return Err(fail(to_access.name)),
            }
            let (source_spec, destination_spec) = (&self.specs[from], &self.specs[to]);
            // whole layers are copied, and a volume has none (the device's rule for `texture_copy`)
            let volume = |spec: &TextureSpec| spec.dimension == TextureDimension::D3;
            if volume(source_spec) || volume(destination_spec) {
                return Err(fail(to_access.name));
            }
            let part = |spec: &TextureSpec, sub: &Subresource| {
                sub.resolve(spec.depth_or_layers, spec.mip_levels)
            };
            let (Some([first, layers, mip, mips]), Some([to_first, to_layers, to_mip, to_mips])) = (
                part(source_spec, &from_access.sub),
                part(destination_spec, &to_access.sub),
            ) else {
                return Err(fail(from_access.name));
            };
            let level = |spec: &TextureSpec, mip: u32| {
                [(spec.width >> mip).max(1), (spec.height >> mip).max(1)]
            };
            let overlaps = from == to
                && mip == to_mip
                && first < to_first + to_layers
                && to_first < first + layers;
            if mips != 1
                || to_mips != 1
                || layers != to_layers
                || source_spec.format != destination_spec.format
                || source_spec.samples != destination_spec.samples
                || level(source_spec, mip) != level(destination_spec, to_mip)
                || overlaps
            {
                return Err(fail(to_access.name));
            }
            n += 1;
        }
    }

    /// Lays the passes out in the order they run (`order`, `rank`): by phase, then the kinds in their order, then
    /// the passes that name only a phase; a pass that names neither runs where the pass declared before it does;
    /// ties keep declaration order. Then each `after` moves its pass behind the one it names, within a phase.
    fn arrange(&mut self) -> Result<(), GraphError> {
        // a pass's key: its phase, then its kind's place (after every kind for a pass naming only a phase)
        const PHASE_ONLY: u16 = 0xff;
        let key = |phase: Phase, place: u16| (phase as u16) << 8 | place;
        self.order.clear();
        self.rank.clear();
        let mut inherited = key(Phase::Shadows, 0);
        // the keys go in `rank` for the sort, by index
        for pass in &self.passes {
            let own = match (pass.kind, pass.phase) {
                (Some(kind), phase) => key(phase.unwrap_or(kind.phase()), u16::from(kind.index())),
                (None, Some(phase)) => key(phase, PHASE_ONLY),
                (None, None) => inherited,
            };
            inherited = own;
            self.rank.push(own);
        }
        // a stable insertion sort of the indices by key (at most `MAX_PASSES`; a pass is placed behind the passes
        // whose key is above its own, so passes declared in their order cost one step each)
        for index in 0..self.passes.len() {
            let own = self.rank[index];
            let mut at = self.order.len();
            while at > 0 && self.rank[usize::from(self.order[at - 1])] > own {
                at -= 1;
            }
            self.order.insert(at, index as u16);
        }
        // each `after`, until none moves a pass (a cycle never settles)
        for _ in 0..=self.passes.len() {
            let mut moved = false;
            for index in 0..self.passes.len() {
                let pass = &self.passes[index];
                if pass.after.is_empty() {
                    continue;
                }
                let Some(before) = self.passes.iter().position(|p| p.name == pass.after) else {
                    continue;
                };
                let fail = GraphError {
                    kind: GraphErrorKind::BadOrder,
                    pass: pass.name,
                    resource: "",
                };
                if self.rank[before] >> 8 > self.rank[index] >> 8 {
                    return Err(fail);
                }
                let from = self.order.iter().position(|&p| usize::from(p) == index);
                let to = self.order.iter().position(|&p| usize::from(p) == before);
                if let (Some(from), Some(to)) = (from, to) {
                    if from < to {
                        // behind the pass it names: everything between moves up one
                        self.order[from..=to].rotate_left(1);
                        moved = true;
                    }
                }
            }
            if !moved {
                // `rank` held the keys; now each pass's position
                for (position, &index) in self.order.iter().enumerate() {
                    self.rank[usize::from(index)] = position as u16;
                }
                return Ok(());
            }
        }
        let pass = self
            .passes
            .iter()
            .find(|p| !p.after.is_empty())
            .map_or("", |p| p.name);
        Err(GraphError {
            kind: GraphErrorKind::BadOrder,
            pass,
            resource: "",
        })
    }

    /// Culls the passes nothing reads, and spans each resource over the passes that run.
    ///
    /// The roots are the passes that write no graph resource (present; a readback) and those that write a history or
    /// persistent resource (a later frame reads it). From the last pass back, a pass runs when it is a root or it
    /// writes a resource a pass that runs reads after it; a cleared attachment ends that need for the passes before.
    /// A frame with no root keeps every pass, and every resource to the frame's end: what it makes is read outside
    /// the graph.
    fn cull(&mut self) {
        let count = self.passes.len();
        let mut roots = PassSet::EMPTY;
        for (index, pass) in self.passes.iter().enumerate() {
            let range = pass.first as usize..(pass.first + pass.count) as usize;
            let mut writes = false;
            let mut keeps = false;
            for (access, &resource) in self.accesses[range.clone()]
                .iter()
                .zip(&self.resolved[range])
            {
                if access.access.writes() {
                    writes = true;
                    keeps |= self.resources[usize::from(resource)].lifetime() != Lifetime::Frame;
                }
            }
            if !writes || keeps {
                roots.insert(index);
            }
        }
        let rooted = !roots.is_empty();
        self.live = if count == 0 {
            PassSet::EMPTY
        } else if !rooted {
            PassSet::range(0, count - 1)
        } else {
            // the resources (by index) a pass that runs, after this one, reads
            let mut needed = ResourceSet::EMPTY;
            let mut live = PassSet::EMPTY;
            for &index in self.order.iter().rev() {
                let index = usize::from(index);
                let pass = &self.passes[index];
                let range = pass.first as usize..(pass.first + pass.count) as usize;
                // each use: the access, the resource's index, and whether it covers the whole resource (a cleared
                // attachment of one layer ends no need of the layers it does not draw)
                let uses = || {
                    self.accesses[range.clone()]
                        .iter()
                        .zip(&self.resolved[range.clone()])
                        .map(|(access, &resource)| {
                            let spec = &self.specs[usize::from(resource)];
                            let whole = access.sub.is_whole()
                                || access.sub.covers(layers_of(spec), spec.mip_levels);
                            (access.access, usize::from(resource), whole)
                        })
                };
                let runs = roots.contains(index)
                    || uses().any(|(access, resource, _)| {
                        access.writes() && needed.contains(resource)
                    });
                if runs {
                    live.insert(index);
                    for (access, resource, whole) in uses() {
                        if access.overwrites() && whole {
                            needed.remove(resource);
                        }
                    }
                    for (access, resource, _) in uses() {
                        if access.needs_earlier_write() {
                            needed.insert(resource);
                        }
                    }
                }
            }
            live
        };

        self.spans.clear();
        self.spans
            .extend(self.resources.iter().map(|_| PassSet::EMPTY));
        // spans count positions in the order the passes run
        for (position, &index) in self.order.iter().enumerate() {
            let index = usize::from(index);
            if !self.live.contains(index) {
                continue;
            }
            let pass = &self.passes[index];
            let range = pass.first as usize..(pass.first + pass.count) as usize;
            for &resource in &self.resolved[range] {
                self.spans[usize::from(resource)].insert(position);
            }
        }
        for (span, resource) in self.spans.iter_mut().zip(&self.resources) {
            let (Some(first), Some(last)) = (span.first(), span.last()) else {
                continue;
            };
            *span = if resource.lifetime() != Lifetime::Frame {
                PassSet::FULL
            } else {
                // with no root, to the frame's end: what it makes is read outside the graph
                PassSet::range(first, if rooted { last } else { MAX_PASSES - 1 })
            };
        }
    }

    /// Gives each resource a pass that runs uses its texture: the one it made, while its description holds (a
    /// history's two swapped); else one of the same description lent by a frame resource whose uses do not overlap
    /// its own (both frame resources); else a new one from the pool. Gives back to the pool what no resource took
    /// (the context destroys it after its keep-frames, unless asked for again).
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
            held.busy = PassSet::EMPTY;
        }
        let frames = self.frames;
        // each resource takes back the object it made
        self.slots.clear();
        for (at, resource) in self.resources.iter().enumerate() {
            let span = self.spans[at];
            let spec = self.specs[at];
            let buffer = resource.buffer.map(|_| self.buffer_specs[at]);
            let creator = self.passes[usize::from(resource.creator)].name;
            let lifetime = resource.lifetime();
            let mut slot = NONE;
            // a persistent resource still declared keeps its object in a frame no running pass uses it (a cache no
            // pass draws or reads this frame); a frame or history one is given back
            if !span.is_empty() || lifetime == Lifetime::Persistent {
                if let Some(at) = self.held.iter().position(|held| {
                    !held.used
                        && held.name == resource.name
                        && held.view == resource.view
                        && held.creator == creator
                        && object_fits(&held.object, buffer.as_ref(), &spec)
                        && held.lifetime == lifetime
                }) {
                    let held = &mut self.held[at];
                    held.used = true;
                    held.busy = span;
                    held.valid = match lifetime {
                        Lifetime::Frame => false,
                        Lifetime::History => {
                            held.swap();
                            held.written != 0 && held.written == frames.wrapping_sub(1)
                        }
                        Lifetime::Persistent => held.written != 0,
                    };
                    slot = at as u16;
                }
            }
            self.slots.push(slot);
        }
        // what no resource took goes back
        for held in &mut self.held {
            if !held.used && !held.is_empty() {
                held.release(gpu);
                held.name = "";
            }
        }
        // the rest: lent, or made
        for (at, resource) in self.resources.iter().enumerate() {
            let span = self.spans[at];
            if self.slots[at] != NONE || span.is_empty() {
                continue;
            }
            let spec = self.specs[at];
            let buffer = resource.buffer.map(|_| self.buffer_specs[at]);
            let lifetime = resource.lifetime();
            if lifetime == Lifetime::Frame {
                if let Some(lender) = self.held.iter().position(|held| {
                    held.used
                        && held.lifetime == Lifetime::Frame
                        && object_fits(&held.object, buffer.as_ref(), &spec)
                        && !held.busy.intersects(&span)
                }) {
                    self.held[lender].busy.union_with(&span);
                    self.slots[at] = lender as u16;
                    continue;
                }
            }
            let creator = self.passes[usize::from(resource.creator)].name;
            let refused = |error| GraphError {
                kind: GraphErrorKind::Device(error),
                pass: creator,
                resource: resource.name,
            };
            let label = label(creator, resource.view, buffer.is_some(), resource.name);
            let history = lifetime == Lifetime::History;
            let object = match buffer {
                Some(buffer) => {
                    // a persistent resource starts with zeros: never an object another held (`spec::First`)
                    let now = match lifetime {
                        Lifetime::Persistent => {
                            gpu.buffer_new(device, label, buffer.size, buffer.usage)
                        }
                        _ => gpu.buffer(device, label, buffer.size, buffer.usage),
                    }
                    .map_err(refused)?;
                    let previous = if history {
                        match gpu.buffer(device, label, buffer.size, buffer.usage) {
                            Ok(previous) => previous,
                            Err(error) => {
                                gpu.buffer_release(now);
                                return Err(refused(error));
                            }
                        }
                    } else {
                        now
                    };
                    Object::Buffer {
                        spec: buffer,
                        now,
                        previous,
                    }
                }
                None => {
                    // WebGPU's rules for a texture, and this device's limits, said by name before the device is asked
                    textures::texture_check(&description(&spec), &device.caps()).map_err(|rule| {
                        GraphError {
                            kind: GraphErrorKind::Texture(rule),
                            pass: creator,
                            resource: resource.name,
                        }
                    })?;
                    let now = match lifetime {
                        Lifetime::Persistent => gpu.texture_new(device, label, &spec),
                        _ => gpu.texture(device, label, &spec),
                    }
                    .map_err(refused)?;
                    let previous = if history {
                        match gpu.texture(device, label, &spec) {
                            Ok(previous) => previous,
                            Err(error) => {
                                gpu.texture_release(now);
                                return Err(refused(error));
                            }
                        }
                    } else {
                        now
                    };
                    Object::Texture {
                        spec,
                        now,
                        previous,
                    }
                }
            };
            let entry = Held {
                name: resource.name,
                creator,
                view: resource.view,
                lifetime,
                object,
                used: true,
                busy: span,
                written: 0,
                valid: false,
            };
            // room for every resource was reserved, and the entries that hold a texture are this frame's
            let slot = match self.held.iter().position(Held::is_empty) {
                Some(slot) => {
                    self.held[slot] = entry;
                    slot
                }
                None => {
                    self.held.push(entry);
                    self.held.len() - 1
                }
            };
            self.slots[at] = slot as u16;
        }
        Ok(())
    }

    /// Lays out each running pass's attachments and reads (a culled pass gets none), and marks the history and
    /// persistent resources a running pass writes as written this frame. An access of a part of a resource gets the
    /// view of that part from `gpu` ([`GpuContext::texture_view`]: made once, kept with the texture).
    fn lay_out<D: Device>(
        &mut self,
        gpu: &mut GpuContext,
        device: &mut D,
    ) -> Result<(), GraphError> {
        self.colour.clear();
        self.resolve.clear();
        self.reads.clear();
        self.bound.clear();
        self.buffer_uses.clear();
        self.compiled.clear();
        let frames = self.frames;
        for (index, pass) in self.passes.iter().enumerate() {
            let mut out = Compiled {
                colour_first: self.colour.len() as u32,
                reads_first: self.reads.len() as u32,
                bound_first: self.bound.len() as u32,
                buffers_first: self.buffer_uses.len() as u32,
                ..Compiled::default()
            };
            if !self.live.contains(index) {
                self.compiled.push(out);
                continue;
            }
            let position = usize::from(self.rank[index]);
            let mut attached = false;
            let range = pass.first as usize..(pass.first + pass.count) as usize;
            for (access, &resource) in self.accesses[range.clone()]
                .iter()
                .zip(&self.resolved[range.clone()])
            {
                let resource = usize::from(resource);
                let view = self.resources[resource].view;
                let held = &mut self.held[usize::from(self.slots[resource])];
                let first_write = self.written[resource];
                let before_first_write =
                    first_write == NONE || usize::from(first_write) >= position;
                let sees_previous = access.before
                    || (access.access.reads_only() && before_first_write && !pass.chained);
                if access.access.writes() && held.lifetime != Lifetime::Frame {
                    held.written = frames;
                }
                let (spec, now, previous) = match held.object {
                    Object::Texture {
                        spec,
                        now,
                        previous,
                    } => (spec, now, previous),
                    Object::Buffer {
                        spec,
                        now,
                        previous,
                    } => {
                        // the bytes a copy or a readback uses (`check` found them inside the buffer); the whole
                        // buffer for any other access
                        let [offset, bytes] =
                            access.range.resolve(spec.size).unwrap_or([0, spec.size]);
                        self.buffer_uses.push(BufferUse {
                            name: access.name,
                            access: access.access,
                            buffer: if sees_previous { previous } else { now },
                            size: spec.size,
                            offset,
                            bytes,
                            view,
                            before: access.before,
                        });
                        out.buffers_count += 1;
                        continue;
                    }
                };
                let whole = if sees_previous { previous } else { now };
                // the part it uses, resolved (`check` found it inside the texture), and the view of it
                let [base_layer, layer_count, base_mip, mip_count] = access
                    .sub
                    .resolve(layers_of(&spec), spec.mip_levels)
                    .unwrap_or([0, 1, 0, 1]);
                let sub = Subresource {
                    base_layer,
                    layer_count,
                    base_mip,
                    mip_count,
                    dimension: access.sub.dimension,
                };
                let texture = if access.sub.is_whole() {
                    whole
                } else {
                    let view = ViewSpec {
                        dimension: access.sub.dimension.unwrap_or(
                            match (spec.dimension, layer_count) {
                                (TextureDimension::D3, _) => TextureViewDimension::D3,
                                (_, 1) => TextureViewDimension::D2,
                                _ => TextureViewDimension::D2Array,
                            },
                        ),
                        base_layer,
                        layer_count,
                        base_mip,
                        mip_count,
                    };
                    let label = label(held.creator, held.view, false, held.name);
                    gpu.texture_view(device, &whole, label, &view)
                        .map_err(|error| GraphError {
                            kind: GraphErrorKind::Device(error),
                            pass: pass.name,
                            resource: access.name,
                        })?
                };
                // the size: the first attachment's level's, else the first texture written's (a storage write's level,
                // which a dispatch is sized by)
                let first_attachment = access.access.attaches() && !attached;
                if first_attachment || (access.access.writes() && out.samples == 0) {
                    let level = first_attachment || access.access.stores();
                    out.size = level_size(&spec, if level { base_mip } else { 0 });
                    out.samples = spec.samples;
                    attached |= first_attachment;
                }
                match access.access {
                    Access::Sampled => {
                        self.reads.push(ReadView {
                            name: access.name,
                            texture,
                            sub: access.sub,
                            view,
                            before: access.before,
                        });
                        out.reads_count += 1;
                    }
                    Access::Colour { load, store } => {
                        self.colour.push(ColorAttachment {
                            view: texture.view,
                            load,
                            store,
                        });
                        self.resolve.push(TextureViewId::NULL);
                        out.colour_count += 1;
                    }
                    Access::Depth { load, store } => {
                        out.depth = Some(DepthAttachment {
                            view: texture.view,
                            load,
                            store,
                        });
                    }
                    other => {
                        self.bound.push(BoundView {
                            name: access.name,
                            access: other,
                            texture,
                            sub,
                            view,
                        });
                        out.bound_count += 1;
                    }
                }
            }
            // each resolve's target beside the colour attachment it resolves (`check` found that attachment)
            let colours = || {
                self.accesses[range.clone()]
                    .iter()
                    .zip(&self.resolved[range.clone()])
                    .filter(|(access, _)| matches!(access.access, Access::Colour { .. }))
                    .map(|(_, &resource)| usize::from(resource))
            };
            let bound = out.bound_first as usize..(out.bound_first + out.bound_count) as usize;
            for into in &self.bound[bound] {
                let Access::Resolve { from } = into.access else {
                    continue;
                };
                let source = self.find(from, PASS_VIEW, pass.view);
                if let Some(nth) = colours().position(|resource| Some(resource) == source) {
                    self.resolve[out.colour_first as usize + nth] = into.texture.view;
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
        self.frames = self.frames.wrapping_add(1).max(1);
        if let Some(error) = self.error {
            return Err(error);
        }
        self.arrange()?;
        self.check(&device.caps())?;
        self.cull();
        self.allocate(gpu, device)?;
        self.lay_out(gpu, device)
    }

    /// The compiled targets of pass `index`.
    pub(crate) fn targets_of(&self, index: usize) -> Option<PassTargets<'_>> {
        let out = self.compiled.get(index)?;
        let colour = out.colour_first as usize..(out.colour_first + out.colour_count) as usize;
        let reads = out.reads_first as usize..(out.reads_first + out.reads_count) as usize;
        let bound = out.bound_first as usize..(out.bound_first + out.bound_count) as usize;
        let buffers = out.buffers_first as usize..(out.buffers_first + out.buffers_count) as usize;
        let pass = &self.passes[index];
        Some(PassTargets {
            name: pass.name,
            colour: &self.colour[colour.clone()],
            depth: out.depth,
            reads: &self.reads[reads],
            size: out.size,
            samples: out.samples,
            bound: &self.bound[bound],
            kind: pass.kind,
            work: pass.work,
            resolve: &self.resolve[colour],
            buffers: &self.buffer_uses[buffers],
            view: pass.view,
        })
    }
}
