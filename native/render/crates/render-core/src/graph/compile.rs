//! The compile half of the graph: the declarations checked in order, the passes nothing reads culled, the targets
//! resolved to sizes and taken from the GPU context's texture pool (kept across frames while their description
//! holds, lent to resources whose uses do not overlap), and each pass's attachments and reads laid out for
//! `execute`. Allocates nothing on the core's heap: every column was reserved.

use render_device::{
    texture_usage, ColorAttachment, DepthAttachment, Device, TextureDimension, TextureFormat,
    TextureViewDimension,
};

use super::declare::{Access, Lifetime, Size, Subresource};
use super::kinds::{PassWork, Phase};
use super::{
    BoundView, GraphError, GraphErrorKind, GraphState, Held, PassTargets, ReadView,
    MAX_COLOUR_ATTACHMENTS,
};
use crate::gpu::{GpuContext, Label, TextureSpec, ViewSpec};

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
    /// Its storage and copy uses: `bound[bound_first..bound_first + bound_count]`.
    pub bound_first: u32,
    pub bound_count: u32,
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

/// Whether a texture made as `held` serves a resource of `spec`: the same in all but usage, and its usage holds every
/// bit `spec` needs (a history sampled but not drawn this frame keeps the texture it was drawn into before).
fn fits(held: &TextureSpec, spec: &TextureSpec) -> bool {
    held.usage & spec.usage == spec.usage && TextureSpec { usage: held.usage, ..*spec } == *held
}

/// Not a resource or pass index.
const NONE: u16 = u16::MAX;

/// The bit of pass or resource `at`.
const fn bit(at: usize) -> u64 {
    1 << at
}

/// The bits `first..=last` (`last` at most 63).
const fn bits(first: u32, last: u32) -> u64 {
    let below_last = if last >= 63 {
        u64::MAX
    } else {
        (1 << (last + 1)) - 1
    };
    below_last & !((1 << first) - 1)
}

impl GraphState {
    /// `size` resolved against the surface, the internal size and the resources before this one (whose specs are
    /// `specs`), or the error it is.
    fn extent(&self, size: Size) -> Result<[u32; 2], GraphErrorKind> {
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
                let earlier = &self.resources[..self.specs.len()];
                match earlier.iter().position(|r| r.name == name) {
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
    /// description is whole. Fills each resource's spec (`specs`), its first writer (`written`) and each access's
    /// resource index (`resolved`).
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
                let Some(at) = self.resources.iter().position(|r| r.name == access.name) else {
                    return Err(fail(GraphErrorKind::NeverCreated));
                };
                if self.rank[usize::from(self.resources[at].creator)] > index {
                    return Err(fail(GraphErrorKind::CreatedAfterUse));
                }
                let resolves = matches!(access.access, Access::Resolve { .. });
                let wrong_for_work = match pass.work {
                    PassWork::Raster | PassWork::Fullscreen => access.access.copies(),
                    PassWork::Compute => {
                        access.access.attaches() || access.access.copies() || resolves
                    }
                    PassWork::Copy => !access.access.copies(),
                };
                if wrong_for_work {
                    return Err(fail(GraphErrorKind::WrongAccessForWork));
                }
                let lifetime = self.resources[at].decl.lifetime;
                let written = self.written[at];
                // the part it uses: inside the texture, of a shape its view can have, one layer of one level for an
                // attachment, one level for a copy
                let part = &access.sub;
                if !part.is_whole() {
                    let spec = &self.specs[at];
                    let Some([_, layers, _, mips]) =
                        part.resolve(spec.depth_or_layers, spec.mip_levels)
                    else {
                        return Err(fail(GraphErrorKind::BadSubresource));
                    };
                    let shaped = match part.dimension {
                        Some(TextureViewDimension::D2) => layers == 1,
                        Some(TextureViewDimension::Cube) => layers == 6,
                        Some(TextureViewDimension::CubeArray) => layers % 6 == 0,
                        _ => true,
                    };
                    let attached = access.access.attaches() || resolves;
                    if !shaped || (attached && (layers != 1 || mips != 1)) {
                        return Err(fail(GraphErrorKind::BadSubresource));
                    }
                }
                // a second use in the pass of a part the first one shares (the builder let only a read beside a
                // write through): a history resource's read of the frame before, in the pass that first writes it
                // this frame
                let twice = self.accesses[start..start + offset]
                    .iter()
                    .any(|other| other.name == access.name && other.sub.overlaps(part));
                if twice && (lifetime != Lifetime::History || (written != NONE && written != index))
                {
                    return Err(fail(GraphErrorKind::UsedTwice));
                }
                if access.access.needs_earlier_write() && (written == NONE || written >= index) {
                    let from_an_earlier_frame = match lifetime {
                        Lifetime::Frame => false,
                        Lifetime::History => access.access.reads_only(),
                        Lifetime::Persistent => true,
                    };
                    if !from_an_earlier_frame {
                        return Err(fail(GraphErrorKind::ReadBeforeWrite));
                    }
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
                    Access::StorageRead | Access::StorageWrite | Access::StorageReadWrite => {
                        spec.usage |= texture_usage::STORAGE_BINDING;
                    }
                    Access::CopySource => spec.usage |= texture_usage::COPY_SRC,
                    Access::CopyDestination => spec.usage |= texture_usage::COPY_DST,
                    Access::Resolve { .. } => spec.usage |= texture_usage::RENDER_ATTACHMENT,
                }
                let spec = self.specs[at];
                if let Access::Resolve { from } = access.access {
                    // `from`: a colour attachment of this pass, multisampled, of this texture's format and size
                    let into = spec;
                    let attached = self.accesses[start..start + pass.count as usize]
                        .iter()
                        .any(|a| a.name == from && matches!(a.access, Access::Colour { .. }));
                    let source = self.resources.iter().position(|r| r.name == from);
                    let fits = source.is_some_and(|source| {
                        let source = &self.specs[source];
                        source.samples > 1
                            && into.samples == 1
                            && source.format == into.format
                            && [source.width, source.height] == [into.width, into.height]
                    });
                    if !attached || !fits {
                        return Err(fail(GraphErrorKind::BadResolve));
                    }
                }
                if access.access.attaches() {
                    let this = ([spec.width, spec.height], spec.samples);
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
        Ok(())
    }

    /// Whether copy pass `index`'s copies pair (CM2, seam S0b): as many sources as destinations, and each n-th pair of
    /// one format, one level size and as many layers, one level each, not overlapping within one resource.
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
            let (source_spec, destination_spec) = (&self.specs[from], &self.specs[to]);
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
        // a stable insertion sort of the indices by key (at most 64)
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
        let mut roots = 0u64;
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
                    keeps |=
                        self.resources[usize::from(resource)].decl.lifetime != Lifetime::Frame;
                }
            }
            if !writes || keeps {
                roots |= bit(index);
            }
        }
        let rooted = roots != 0;
        self.live = if count == 0 {
            0
        } else if !rooted {
            bits(0, count as u32 - 1)
        } else {
            let mut needed = 0u64;
            let mut live = 0u64;
            for &index in self.order.iter().rev() {
                let index = usize::from(index);
                let pass = &self.passes[index];
                let range = pass.first as usize..(pass.first + pass.count) as usize;
                // each use: the access, the resource's bit, and whether it covers the whole resource (a cleared
                // attachment of one layer ends no need of the layers it does not draw)
                let uses = || {
                    self.accesses[range.clone()]
                        .iter()
                        .zip(&self.resolved[range.clone()])
                        .map(|(access, &resource)| {
                            let decl = &self.resources[usize::from(resource)].decl;
                            let whole =
                                access.sub.is_whole() || access.sub.covers(decl.layers, decl.mips);
                            (access.access, bit(usize::from(resource)), whole)
                        })
                };
                let runs = roots & bit(index) != 0
                    || uses()
                        .any(|(access, resource, _)| access.writes() && needed & resource != 0);
                if runs {
                    live |= bit(index);
                    for (access, resource, whole) in uses() {
                        if access.overwrites() && whole {
                            needed &= !resource;
                        }
                    }
                    for (access, resource, _) in uses() {
                        if access.needs_earlier_write() {
                            needed |= resource;
                        }
                    }
                }
            }
            live
        };

        self.spans.clear();
        self.spans.extend(self.resources.iter().map(|_| 0));
        // spans count positions in the order the passes run
        for (position, &index) in self.order.iter().enumerate() {
            let index = usize::from(index);
            if self.live & bit(index) == 0 {
                continue;
            }
            let pass = &self.passes[index];
            let range = pass.first as usize..(pass.first + pass.count) as usize;
            for &resource in &self.resolved[range] {
                self.spans[usize::from(resource)] |= bit(position);
            }
        }
        for (span, resource) in self.spans.iter_mut().zip(&self.resources) {
            if *span == 0 {
                continue;
            }
            *span = if resource.decl.lifetime != Lifetime::Frame {
                u64::MAX
            } else {
                let last = if rooted { 63 - span.leading_zeros() } else { 63 };
                bits(span.trailing_zeros(), last)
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
            held.busy = 0;
        }
        let frames = self.frames;
        // each resource takes back the texture it made
        self.slots.clear();
        for (at, resource) in self.resources.iter().enumerate() {
            let span = self.spans[at];
            let spec = self.specs[at];
            let creator = self.passes[usize::from(resource.creator)].name;
            let lifetime = resource.decl.lifetime;
            let mut slot = NONE;
            // a persistent resource still declared keeps its texture in a frame no running pass uses it (a cache no
            // pass draws or reads this frame); a frame or history one is given back
            if span != 0 || lifetime == Lifetime::Persistent {
                if let Some(at) = self.held.iter().position(|held| {
                    !held.used
                        && held.name == resource.name
                        && held.creator == creator
                        && fits(&held.spec, &spec)
                        && held.lifetime == lifetime
                }) {
                    let held = &mut self.held[at];
                    held.used = true;
                    held.busy = span;
                    held.valid = match lifetime {
                        Lifetime::Frame => false,
                        Lifetime::History => {
                            core::mem::swap(&mut held.texture, &mut held.previous);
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
                gpu.texture_release(held.texture);
                if held.lifetime == Lifetime::History {
                    gpu.texture_release(held.previous);
                }
                held.name = "";
            }
        }
        // the rest: lent, or made
        for (at, resource) in self.resources.iter().enumerate() {
            let span = self.spans[at];
            if self.slots[at] != NONE || span == 0 {
                continue;
            }
            let spec = self.specs[at];
            let lifetime = resource.decl.lifetime;
            if lifetime == Lifetime::Frame {
                if let Some(lender) = self.held.iter().position(|held| {
                    held.used
                        && held.lifetime == Lifetime::Frame
                        && fits(&held.spec, &spec)
                        && held.busy & span == 0
                }) {
                    self.held[lender].busy |= span;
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
            let label = Label::new(creator, TARGET_FEATURE, resource.name);
            let texture = gpu.texture(device, label, &spec).map_err(refused)?;
            let previous = if lifetime == Lifetime::History {
                match gpu.texture(device, label, &spec) {
                    Ok(previous) => previous,
                    Err(error) => {
                        gpu.texture_release(texture);
                        return Err(refused(error));
                    }
                }
            } else {
                texture
            };
            let entry = Held {
                name: resource.name,
                creator,
                spec,
                lifetime,
                texture,
                previous,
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
        self.reads.clear();
        self.bound.clear();
        self.compiled.clear();
        let frames = self.frames;
        for (index, pass) in self.passes.iter().enumerate() {
            let mut out = Compiled {
                colour_first: self.colour.len() as u32,
                reads_first: self.reads.len() as u32,
                bound_first: self.bound.len() as u32,
                ..Compiled::default()
            };
            if self.live & bit(index) == 0 {
                self.compiled.push(out);
                continue;
            }
            let position = usize::from(self.rank[index]);
            let mut attached = false;
            let range = pass.first as usize..(pass.first + pass.count) as usize;
            for (access, &resource) in self.accesses[range.clone()]
                .iter()
                .zip(&self.resolved[range])
            {
                let resource = usize::from(resource);
                let held = &mut self.held[usize::from(self.slots[resource])];
                let first_write = self.written[resource];
                let before_first_write =
                    first_write == NONE || usize::from(first_write) >= position;
                let whole = if access.access.reads_only() && before_first_write {
                    held.previous
                } else {
                    held.texture
                };
                // the part it uses, resolved (`check` found it inside the texture), and the view of it
                let spec = held.spec;
                let [base_layer, layer_count, base_mip, mip_count] = access
                    .sub
                    .resolve(spec.depth_or_layers, spec.mip_levels)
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
                    let label = Label::new(held.creator, TARGET_FEATURE, held.name);
                    gpu.texture_view(device, &whole, label, &view)
                        .map_err(|error| GraphError {
                            kind: GraphErrorKind::Device(error),
                            pass: pass.name,
                            resource: access.name,
                        })?
                };
                // the size: the first attachment's, else the first texture written
                let first_attachment = access.access.attaches() && !attached;
                if first_attachment || (access.access.writes() && out.samples == 0) {
                    out.size = [held.spec.width, held.spec.height];
                    out.samples = held.spec.samples;
                    attached |= first_attachment;
                }
                if access.access.writes() && held.lifetime != Lifetime::Frame {
                    held.written = frames;
                }
                match access.access {
                    Access::Sampled => {
                        self.reads.push(ReadView {
                            name: access.name,
                            texture,
                            sub: access.sub,
                        });
                        out.reads_count += 1;
                    }
                    Access::Colour { load, store } => {
                        self.colour.push(ColorAttachment {
                            view: texture.view,
                            load,
                            store,
                        });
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
                        });
                        out.bound_count += 1;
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
        self.frames = self.frames.wrapping_add(1).max(1);
        if let Some(error) = self.error {
            return Err(error);
        }
        self.arrange()?;
        self.check()?;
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
        let pass = &self.passes[index];
        Some(PassTargets {
            name: pass.name,
            colour: &self.colour[colour],
            depth: out.depth,
            reads: &self.reads[reads],
            size: out.size,
            samples: out.samples,
            bound: &self.bound[bound],
            kind: pass.kind,
            work: pass.work,
        })
    }
}
