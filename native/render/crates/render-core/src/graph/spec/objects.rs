//! What the runners of a spec ([`super::SpecRun`]) and of a chain of them ([`super::ChainRun`]) share: how a binding is
//! declared in the graph and found again in its targets, the bind group, the dynamic offsets and the dispatches of a
//! repetition, the readbacks, and the device objects of a spec ([`Objects`]).

use alloc::vec::Vec;

use render_abi::Status;
use render_device::{
    buffer_usage, shader_stage, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutEntry,
    BindGroupLayoutId, BindingResource, BindingType, BufferId, ColorTarget, ComputeCommand,
    ComputePipelineDesc, ComputePipelineId, CullMode, Device, DeviceError, EncoderId, FilterMode,
    FrontFace, PipelineId, ReadbackId, ReadbackState, RenderPipelineDesc, SamplerBinding,
    SamplerDesc, SamplerId, ShaderId, TextureFormat, TextureViewId, Topology, DISPATCH_GROUPS_MOST,
};

use super::run::{Repeat, Stats};
use super::{
    Bind, Binding, Create, Dispatch, Made, PassSpec, Readback, Refusal, Source, Start, Target,
    Work, BINDINGS_MOST, GIVEN_MOST, GIVEN_TEXTURES_MOST, IN_FLIGHT_MOST, READBACKS_MOST, ROWS,
    STEPS_MOST, TARGETS_MOST,
};
use crate::gpu::{BindEntry, GpuContext, Label};
use crate::graph::{
    self, Access, BufferDecl, BufferUse, GraphState, PassBuilder, PassId, PassTargets, Subresource,
};
use crate::passes::kinds::Setup;
use crate::passes::CoreFrame;
use crate::pipeline::{keys, KeyState, Pipelines, NO_SLOT};

/// A buffer a kind gives a spec ([`Source::Given`]): its id, and a number that steps whenever the id names another
/// buffer (the bind-group cache's generation; a pooled buffer's is `PooledBuffer::generation`), and the bytes it
/// holds, by which the run checks what the spec binds of it as it checks a graph buffer ([`Refusal::Short`]).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Given {
    pub buffer: BufferId,
    pub generation: u32,
    /// The buffer's bytes.
    pub size: u64,
}

/// A texture a kind gives a spec to sample ([`Source::Given`] of a [`Bind::Texture`]; [`SpecRun::setup_given`]): a
/// view of the binding's dimension, and a number that steps whenever the id names another view. The kind keeps the
/// texture alive, and written before the pass if it writes it; the null view is one not there yet, for which the work
/// waits.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct GivenTexture {
    pub view: TextureViewId,
    pub generation: u32,
}

/// The graph access of a binding; none for a sampler.
pub(super) fn access_of(bind: Bind) -> Option<Access> {
    Some(match bind {
        Bind::Uniform => Access::Uniform,
        Bind::StorageRead => Access::StorageRead,
        Bind::StorageWrite | Bind::StorageTexture { .. } => Access::StorageWrite,
        Bind::StorageReadWrite => Access::StorageReadWrite,
        Bind::Texture { .. } => Access::Sampled,
        Bind::Sampler { .. } => return None,
    })
}

/// The part of its resource a binding uses: a texture's ([`Binding::part`]) seen as the binding's dimension, so that a
/// texture of another shape is refused by the graph, by name; the whole of a buffer.
pub(super) fn part_of(binding: &Binding) -> Subresource {
    match binding.bind {
        Bind::Texture { dimension, .. } | Bind::StorageTexture { dimension, .. } => Subresource {
            dimension: Some(dimension),
            ..binding.part
        },
        _ => Subresource::WHOLE,
    }
}

/// The view whose instance of `name` a repetition of view `view` uses: its own where it has one, else the frame's.
fn view_of(graph: &GraphState, name: &str, view: u16) -> u16 {
    if view != 0 && graph.created_in(name, view) {
        view
    } else {
        0
    }
}

/// Declares `access` of `part` of `source` in `pass`: the frame's instance, or each repetition's view's once.
pub(super) fn declare(
    pass: &mut PassBuilder<'_>,
    repeats: &[Repeat],
    source: Source,
    access: Access,
    part: Subresource,
) {
    match source {
        Source::Graph(name) => {
            pass.access_at(name, access, part);
        }
        Source::GraphOfViewElse(name, other) => {
            for repeat in repeats {
                // the view's own of either name, then the frame's of either
                let own = [name, other].into_iter().find(|name| pass.graph.created_in(name, repeat.view));
                let frames = || if pass.graph.created_in(name, 0) { name } else { other };
                let (name, view) = own.map_or_else(|| (frames(), 0), |name| (name, repeat.view));
                pass.access_view(name, view, access, part);
            }
        }
        Source::GraphOfView(name) | Source::Before(name) => {
            for (at, repeat) in repeats.iter().enumerate() {
                let view = view_of(pass.graph, name, repeat.view);
                let before = repeats[..at]
                    .iter()
                    .any(|other| view_of(pass.graph, name, other.view) == view);
                if before {
                    continue;
                }
                if matches!(source, Source::Before(_)) {
                    pass.access_before(name, view, access, part);
                } else {
                    pass.access_view(name, view, access, part);
                }
            }
        }
        Source::Given(_) => {}
    }
}

/// Declares `creates` in `pass`, in view `view`, those with a start able to take it.
pub(super) fn create(
    creates: &[Create],
    starts: &[Start<'_>],
    pass: &mut PassBuilder<'_>,
    view: u16,
    counts: &[u64; ROWS],
) {
    for made in creates {
        let started = starts.iter().any(|start| start.name == made.name);
        let usage = if started { buffer_usage::COPY_DST } else { 0 };
        match made.made {
            Made::Buffer(decl) => pass.create_buffer_in(view, made.name, decl.usage(usage)),
            Made::Rows { each, rows } => {
                let count = counts[usize::from(rows).min(ROWS - 1)].max(1);
                let decl = BufferDecl {
                    size: each.size.saturating_mul(count),
                    ..each
                };
                pass.create_buffer_in(view, made.name, decl.usage(usage))
            }
            Made::Texture(decl) => pass.create_in(view, made.name, decl),
        };
    }
}

/// The use of the buffer `source` as `access` a repetition's binding names: the repetition's view's instance where the
/// pass uses one, else the frame's (what `declare` declared, whichever pass made the instances). `None` for one the
/// pass does not use, and for a buffer the kind gives.
fn used<'a>(
    targets: &PassTargets<'a>,
    repeat: &Repeat,
    source: Source,
    access: Access,
) -> Option<&'a BufferUse> {
    let (name, view, before) = match source {
        Source::Given(_) => return None,
        Source::Graph(name) => (name, 0, false),
        Source::GraphOfView(name) | Source::GraphOfViewElse(name, _) => (name, repeat.view, false),
        Source::Before(name) => (name, repeat.view, true),
    };
    let of = |view: u16| {
        targets.buffers.iter().find(|used| {
            used.access == access && used.view == view && used.before == before && used.name == name
        })
    };
    of(view).or_else(|| of(0))
}

/// The buffer a repetition's use of `source` as `access` names, and its generation ([`used`]; a given one's own).
pub(super) fn buffer_of(
    targets: &PassTargets<'_>,
    repeat: &Repeat,
    given: &[Given; GIVEN_MOST],
    source: Source,
    access: Access,
) -> Option<(BufferId, u32)> {
    if let Source::Given(at) = source {
        let given = given.get(usize::from(at))?;
        return (!given.buffer.is_null()).then_some((given.buffer, given.generation));
    }
    let used = used(targets, repeat, source, access)?;
    Some((used.buffer.id, used.buffer.generation))
}

/// The dynamic offsets a spec's bind group takes.
pub(super) fn dynamic_count(spec: &PassSpec<'_>) -> usize {
    spec.bindings.iter().filter(|b| b.stride != 0).count()
}

/// What a repetition's bind group is made from: the frame's targets and what the kind gave.
pub(super) struct Bound<'a> {
    pub targets: &'a PassTargets<'a>,
    pub given: &'a [Given; GIVEN_MOST],
    pub textures: &'a [GivenTexture; GIVEN_TEXTURES_MOST],
}

impl Bound<'_> {
    /// The bind group of one repetition (the cache's, when an earlier repetition or frame made the same), or the
    /// null group for a spec with no binding. `None` when a binding's resource is not there; `Err` for the device's
    /// refusal.
    pub(super) fn group<D: Device>(
        &self,
        spec: &PassSpec<'_>,
        objects: &Objects,
        repeat: &Repeat,
        gpu: &mut GpuContext,
        device: &mut D,
    ) -> Result<Option<BindGroupId>, DeviceError> {
        if spec.bindings.is_empty() {
            return Ok(Some(BindGroupId::NULL));
        }
        let mut entries = [BindEntry::default(); BINDINGS_MOST];
        for (at, binding) in spec.bindings.iter().enumerate() {
            let Some(entry) = self.entry(objects.samplers[at], binding, repeat) else {
                return Ok(None);
            };
            entries[at] = entry;
        }
        gpu.bind_group(
            device,
            Label::new(spec.name, "group", "bindings"),
            objects.layout,
            &entries[..spec.bindings.len()],
        )
        .map(Some)
    }

    fn entry(&self, sampler: SamplerId, binding: &Binding, repeat: &Repeat) -> Option<BindEntry> {
        let targets = self.targets;
        let (resource, generation) = match binding.bind {
            Bind::Sampler { .. } => (BindingResource::Sampler(sampler), 0),
            Bind::Texture { .. } | Bind::StorageTexture { .. } => {
                let (name, other, view, before) = match binding.source {
                    Source::Graph(name) => (name, name, 0, false),
                    Source::GraphOfView(name) => (name, name, repeat.view, false),
                    Source::GraphOfViewElse(name, other) => (name, other, repeat.view, false),
                    Source::Before(name) => (name, name, repeat.view, true),
                    Source::Given(given) => {
                        let given = self.textures.get(usize::from(given))?;
                        return (!given.view.is_null()).then_some(BindEntry {
                            binding: binding.binding,
                            resource: BindingResource::TextureView(given.view),
                            generation: given.generation,
                        });
                    }
                };
                let part = part_of(binding);
                let stored = matches!(binding.bind, Bind::StorageTexture { .. });
                let of = |name: &str, view: u16| {
                    if stored {
                        // a pass writes no texel through two parts, so its first layer and level name one
                        let mut bound = targets.bound.iter();
                        let bound = bound.find(|bound| {
                            bound.name == name
                                && bound.access.writes()
                                && bound.view == view
                                && bound.sub.base_layer == part.base_layer
                                && bound.sub.base_mip == part.base_mip
                        });
                        bound.map(|bound| bound.texture)
                    } else {
                        let mut reads = targets.reads.iter();
                        let read = reads.find(|read| {
                            read.name == name
                                && read.view == view
                                && read.before == before
                                && read.sub == part
                        });
                        read.map(|read| read.texture)
                    }
                };
                let own = of(name, view).or_else(|| of(other, view));
                let texture = own.or_else(|| of(name, 0)).or_else(|| of(other, 0))?;
                (
                    BindingResource::TextureView(texture.view),
                    texture.generation,
                )
            }
            bind => {
                let access = access_of(bind)?;
                let (buffer, generation) =
                    buffer_of(targets, repeat, self.given, binding.source, access)?;
                (
                    BindingResource::Buffer {
                        buffer,
                        offset: 0,
                        size: binding.size,
                    },
                    generation,
                )
            }
        };
        Some(BindEntry {
            binding: binding.binding,
            resource,
            generation,
        })
    }
}

/// Pushes repetition `index`'s dynamic offsets and answers where they start; `None` when one does not fit a `u32`
/// or `offsets` has no room. `index` is the repetition's number ([`super::Args::first`] and its place).
pub(super) fn push_offsets(
    spec: &PassSpec<'_>,
    index: usize,
    offsets: &mut Vec<u32>,
) -> Option<u32> {
    let first = offsets.len();
    if offsets.capacity() - first < dynamic_count(spec) {
        return None;
    }
    for binding in spec.bindings.iter().filter(|b| b.stride != 0) {
        let offset = binding.stride.checked_mul(index as u64)?;
        offsets.push(u32::try_from(offset).ok()?);
    }
    Some(first as u32)
}

/// The first binding whose buffer holds fewer bytes than repetition `index` reads from it, as [`Refusal::Short`];
/// `None` when every one holds them. A binding with a stride reads `index × stride + size` bytes of a graph buffer
/// or of a buffer the kind gives; a binding of a stated size and no stride is checked against a given buffer's bytes
/// too (the graph sizes its own buffers by their declarations). The module's notes of [`super`].
pub(super) fn short(
    spec: &PassSpec<'_>,
    targets: &PassTargets<'_>,
    repeat: &Repeat,
    given: &[Given; GIVEN_MOST],
    index: usize,
) -> Option<Refusal> {
    for binding in spec.bindings.iter().filter(|b| b.bind.is_buffer()) {
        let held = match binding.source {
            Source::Given(at) => {
                let Some(given) = given.get(usize::from(at)).filter(|g| !g.buffer.is_null()) else {
                    continue; // not there: the bind group waits for it
                };
                if binding.size == 0 {
                    continue; // the whole buffer
                }
                given.size
            }
            _ if binding.stride == 0 => continue,
            source => {
                let access = access_of(binding.bind);
                let Some(used) = access.and_then(|access| used(targets, repeat, source, access))
                else {
                    continue; // not there: the bind group waits for it
                };
                used.size
            }
        };
        let needed = binding
            .stride
            .checked_mul(index as u64)
            .and_then(|start| start.checked_add(binding.size))
            .unwrap_or(u64::MAX);
        if needed > held {
            return Some(Refusal::Short {
                pass: spec.name,
                binding: binding.binding,
                needed,
                size: held,
            });
        }
    }
    None
}

/// What a step's dispatch comes to for one repetition.
pub(super) enum Sized {
    Run(ComputeCommand),
    /// It has no workgroup: the step is left out.
    Nothing,
    /// It has more than a device takes ([`DISPATCH_GROUPS_MOST`] an axis): the step is left out and counted.
    TooLarge,
    /// The buffer its size is in is not there: the work waits.
    Missing,
}

/// `dispatch` for `repeat`, repetition number `number`; `indirect` finds the buffer an indirect one reads.
pub(super) fn sized(
    dispatch: Dispatch,
    repeat: &Repeat,
    number: usize,
    indirect: impl FnOnce(Source) -> Option<BufferId>,
) -> Sized {
    let [x, y, z] = match dispatch {
        Dispatch::Fixed(groups) => groups,
        Dispatch::Count { counter, per_group } => [
            repeat.counts[usize::from(counter)].div_ceil(per_group),
            1,
            1,
        ],
        Dispatch::Size { divisor } => [
            repeat.size[0].div_ceil(divisor[0]),
            repeat.size[1].div_ceil(divisor[1]),
            1,
        ],
        Dispatch::Indirect {
            source,
            offset,
            stride,
        } => {
            return match indirect(source) {
                Some(buffer) => Sized::Run(ComputeCommand::DispatchIndirect {
                    buffer,
                    offset: offset + stride * number as u64,
                }),
                None => Sized::Missing,
            }
        }
        Dispatch::Draw => return Sized::Nothing,
    };
    if x == 0 || y == 0 || z == 0 {
        Sized::Nothing
    } else if x.max(y).max(z) > DISPATCH_GROUPS_MOST {
        Sized::TooLarge
    } else {
        Sized::Run(ComputeCommand::Dispatch { x, y, z })
    }
}

/// The readbacks of a run: the requests on their way and room for an answer.
#[derive(Debug)]
pub(super) struct Readbacks {
    in_flight: [[ReadbackId; IN_FLIGHT_MOST]; READBACKS_MOST],
    answer: Vec<u8>,
}

impl Default for Readbacks {
    fn default() -> Self {
        Readbacks {
            in_flight: [[ReadbackId::NULL; IN_FLIGHT_MOST]; READBACKS_MOST],
            answer: Vec::new(),
        }
    }
}

impl Readbacks {
    /// Room for answers of `bytes` bytes at most; false when there is no memory.
    pub(super) fn reserve(&mut self, bytes: usize) -> bool {
        grow(&mut self.answer, bytes)
    }

    /// Forgets the requests of the device before: dead with it.
    pub(super) fn forget(&mut self) {
        self.in_flight = [[ReadbackId::NULL; IN_FLIGHT_MOST]; READBACKS_MOST];
    }

    /// [`super::SpecRun::answers`], of `count` readbacks whose channels start at `first`.
    pub(super) fn answers<D: Device>(
        &mut self,
        first: u32,
        count: usize,
        stats: &mut Stats,
        device: &mut D,
        mut each: impl FnMut(usize, u32, &[u8]),
    ) {
        if count == 0 {
            return;
        }
        let last = first + count as u32 - 1;
        for _ in 0..READBACKS_MOST * IN_FLIGHT_MOST {
            let Some(answer) = device.readback_next_in(first, last) else {
                break;
            };
            let size = answer.size as usize;
            if size > self.answer.capacity() {
                device.readback_cancel(answer.id);
                stats.answers_dropped += 1;
                continue;
            }
            self.answer.clear();
            self.answer.resize(size, 0);
            match device.readback_take(answer.id, &mut self.answer) {
                Ok(taken) => {
                    stats.answers += 1;
                    let taken = &self.answer[..taken.min(size)];
                    each((answer.channel - first) as usize, answer.frame, taken);
                }
                Err(_) => device.readback_cancel(answer.id),
            }
        }
    }

    /// Asks for `readbacks`, declared in `pass`, into `encoder`: each one unless as many of it as it allows are still
    /// on their way. Their channels start at `first`.
    pub(super) fn ask<D: Device>(
        &mut self,
        readbacks: &[Readback],
        first: u32,
        pass: PassId,
        stats: &mut Stats,
        frame: &mut CoreFrame<'_, D>,
        encoder: EncoderId,
    ) -> Status {
        let now = frame.frame.settings.frame;
        for (index, readback) in readbacks.iter().enumerate() {
            // a request taken, dropped or cancelled gives its place back
            let mut free = None;
            let places = usize::from(readback.in_flight).min(IN_FLIGHT_MOST);
            for (place, id) in self.in_flight[index][..places].iter_mut().enumerate() {
                if !id.is_null() && frame.device.readback_state(*id) == ReadbackState::Gone {
                    *id = ReadbackId::NULL;
                }
                if id.is_null() && free.is_none() {
                    free = Some(place);
                }
            }
            let Some(place) = free else {
                continue;
            };
            let channel = first + index as u32;
            let (graph, device) = (&*frame.graph, &mut *frame.device);
            match graph::readback(graph, pass, readback.name, device, encoder, channel, now) {
                Ok(Some(id)) => {
                    self.in_flight[index][place] = id;
                    stats.readbacks_asked += 1;
                }
                Ok(None) => {}
                Err(DeviceError::OutOfMemory) => stats.readbacks_refused += 1,
                Err(_) => return Status::Device,
            }
        }
        Status::Ok
    }
}

/// Room for `room` elements in `list` without allocating again; false when there is no memory.
pub(super) fn grow<T>(list: &mut Vec<T>, room: usize) -> bool {
    list.try_reserve_exact(room.saturating_sub(list.len()))
        .is_ok()
}

/// The device objects of one spec: its layout and samplers, and the pipelines asked for with them. Made once a device
/// ([`Self::attach`]), so the keys are asked for from the frame after.
#[derive(Clone, Copy, Debug)]
pub(super) struct Objects {
    /// The epoch of the device they are of; 0: none made yet.
    epoch: u32,
    layout: BindGroupLayoutId,
    samplers: [SamplerId; BINDINGS_MOST],
    /// The manager's slot of each step's key this frame.
    slots: [u32; STEPS_MOST],
    /// What the device has not that the spec needs: no layout was made on it, and none is until another comes.
    lacks: Option<Refusal>,
}

impl Default for Objects {
    fn default() -> Self {
        Objects {
            epoch: 0,
            layout: BindGroupLayoutId::NULL,
            samplers: [SamplerId::NULL; BINDINGS_MOST],
            slots: [NO_SLOT; STEPS_MOST],
            lacks: None,
        }
    }
}

impl Objects {
    /// Whether they are of the device of `epoch`.
    pub(super) fn on(&self, epoch: u32) -> bool {
        self.epoch != 0 && self.epoch == epoch
    }

    /// Why the frame's device never runs the spec ([`Refusal::Lacks`]); `None` for one that does.
    pub(super) fn lacks(&self, spec: &PassSpec<'_>, setup: &Setup<'_>) -> Option<Refusal> {
        match self.on(setup.frame.device_epoch) {
            true => self.lacks,
            false => spec.check_on(&setup.caps).err(),
        }
    }

    /// Forgets the slots of the frame before: a step nothing asked for resolves to no pipeline.
    pub(super) fn forget_slots(&mut self) {
        self.slots = [NO_SLOT; STEPS_MOST];
    }

    /// Asks for the pipelines of the spec's steps, when the layout to describe them with is this device's. Whether it
    /// asked.
    pub(super) fn request(&mut self, spec: &PassSpec<'_>, setup: &mut Setup<'_>) -> bool {
        if !self.on(setup.frame.device_epoch) || self.lacks.is_some() {
            return false;
        }
        // a key asked for before its text is there would fail for good: not asked, the work waits as for a pipeline
        if !crate::kernels::texts::there(spec.module) {
            return false;
        }
        for step in 0..spec.steps.len() {
            if let Some(key) = spec.key(step) {
                self.slots[step] = setup.pipelines.request_on(key, NO_SLOT, self.epoch);
            }
        }
        true
    }

    /// Whether the pipelines [`Self::request`] asked for are made.
    pub(super) fn are_ready(&self, spec: &PassSpec<'_>, pipelines: &Pipelines) -> bool {
        self.slots[..spec.steps.len()].iter().all(|&slot| pipelines.state(slot) == Some(KeyState::Ready))
    }

    /// The compute pipelines of the spec's steps, or `None` until all are ready. Every one is asked for, also after
    /// one that is not ready: the manager starts what a frame asked for first.
    pub(super) fn compute(
        &self,
        spec: &PassSpec<'_>,
        pipelines: &mut Pipelines,
    ) -> Option<[ComputePipelineId; STEPS_MOST]> {
        let (mut out, mut ready) = ([ComputePipelineId::NULL; STEPS_MOST], true);
        for (step, pipeline) in out[..spec.steps.len()].iter_mut().enumerate() {
            *pipeline = pipelines.resolve_compute(self.slots[step]);
            ready &= !pipeline.is_null();
        }
        ready.then_some(out)
    }

    /// [`Self::compute`] of a full-screen spec's steps.
    pub(super) fn draws(
        &self,
        spec: &PassSpec<'_>,
        pipelines: &mut Pipelines,
    ) -> Option<[PipelineId; STEPS_MOST]> {
        let (mut out, mut ready) = ([PipelineId::NULL; STEPS_MOST], true);
        for (step, pipeline) in out[..spec.steps.len()].iter_mut().enumerate() {
            *pipeline = pipelines.resolve(self.slots[step]);
            ready &= !pipeline.is_null();
        }
        ready.then_some(out)
    }

    /// Makes the layout and the samplers on `device`, unless they are its already; on a device that lacks what the
    /// spec needs it makes nothing and keeps why ([`Self::lacks`]).
    pub(super) fn attach<D: Device>(&mut self, spec: &PassSpec<'_>, device: &mut D) -> Status {
        if self.on(device.epoch()) {
            return Status::Ok;
        }
        // what was held was the device before's: dead with it, never given to this one
        *self = Objects::default();
        if let Err(lacks) = spec.check_on(&device.caps()) {
            self.epoch = device.epoch();
            self.lacks = Some(lacks);
            return Status::Ok;
        }
        let visibility = match spec.work {
            Work::Compute => shader_stage::COMPUTE,
            Work::Fullscreen => shader_stage::FRAGMENT,
        };
        let mut entries = [BindGroupLayoutEntry {
            binding: 0,
            visibility,
            ty: BindingType::Sampler(SamplerBinding::NonFiltering),
        }; BINDINGS_MOST];
        let mut status = Status::Ok;
        for (at, binding) in spec.bindings.iter().enumerate() {
            let dynamic_offset = binding.stride != 0;
            let min_size = binding.size;
            let ty = match binding.bind {
                Bind::Uniform => BindingType::UniformBuffer {
                    dynamic_offset,
                    min_size,
                },
                Bind::StorageRead => BindingType::StorageBuffer {
                    read_only: true,
                    dynamic_offset,
                    min_size,
                },
                Bind::StorageWrite | Bind::StorageReadWrite => BindingType::StorageBuffer {
                    read_only: false,
                    dynamic_offset,
                    min_size,
                },
                Bind::Texture { sample, dimension } => BindingType::Texture {
                    sample,
                    dimension,
                    multisampled: false,
                },
                Bind::StorageTexture { format, dimension } => {
                    BindingType::StorageTexture { format, dimension }
                }
                Bind::Sampler {
                    filter,
                    mips,
                    address,
                    compare,
                } => {
                    let label = Label::new(spec.name, "sampler", "bindings").text();
                    let made = label.and_then(|label| {
                        device.sampler_create(&SamplerDesc {
                            label: label.as_str(),
                            address: [address; 3],
                            mag: filter,
                            min: filter,
                            mip: mips,
                            compare,
                            lod_min: 0.0,
                            lod_max: 32.0,
                            anisotropy: 1,
                        })
                    });
                    match made {
                        Ok(sampler) => self.samplers[at] = sampler,
                        Err(_) => status = Status::Device,
                    }
                    let filters = [filter, mips].contains(&FilterMode::Linear);
                    BindingType::Sampler(match compare {
                        Some(_) => SamplerBinding::Comparison,
                        None if filters => SamplerBinding::Filtering,
                        None => SamplerBinding::NonFiltering,
                    })
                }
            };
            entries[at] = BindGroupLayoutEntry {
                binding: binding.binding,
                visibility,
                ty,
            };
        }
        if status == Status::Ok && !spec.bindings.is_empty() {
            let label = Label::new(spec.name, "layout", "bindings").text();
            let made = label.and_then(|label| {
                device.bind_group_layout_create(&BindGroupLayoutDesc {
                    label: label.as_str(),
                    entries: &entries[..spec.bindings.len()],
                })
            });
            match made {
                Ok(layout) => self.layout = layout,
                Err(_) => status = Status::Device,
            }
        }
        if status != Status::Ok {
            // nothing half made is kept: the next frame tries again
            for sampler in &mut self.samplers {
                if !sampler.is_null() {
                    device.sampler_destroy(*sampler);
                    *sampler = SamplerId::NULL;
                }
            }
            return status;
        }
        self.epoch = device.epoch();
        Status::Ok
    }

    /// Calls `make` with the compute pipeline of the kernel `entry`; `None` before the layout is made.
    pub(super) fn describe_compute<R>(
        &self,
        entry: &str,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        if self.epoch == 0 || self.lacks.is_some() {
            return None;
        }
        let layouts = [self.layout];
        Some(make(&ComputePipelineDesc {
            label: "",
            shader,
            entry,
            layouts: if self.layout.is_null() { &[] } else { &layouts },
        }))
    }

    /// Calls `make` with the full-screen pipeline of the fragment stage `entry` into `into`; with one no device makes
    /// before the layout is made.
    pub(super) fn describe<R>(
        &self,
        entry: &str,
        into: &[Target],
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        if self.epoch == 0 || self.lacks.is_some() {
            return make(&keys::unmade(shader));
        }
        let mut targets = [ColorTarget {
            format: TextureFormat::Rgba8Unorm,
            blend: None,
            write_mask: 0xf,
        }; TARGETS_MOST];
        for (out, target) in targets.iter_mut().zip(into) {
            out.format = target.format;
            out.blend = target.blend;
        }
        let layouts = [self.layout];
        make(&RenderPipelineDesc {
            label: "",
            shader,
            vertex_entry: "vs_fullscreen",
            fragment_entry: Some(entry),
            layouts: if self.layout.is_null() { &[] } else { &layouts },
            vertex_buffers: &[],
            topology: Topology::TriangleList,
            cull: CullMode::None,
            front_face: FrontFace::Ccw,
            depth: None,
            color_targets: &targets[..into.len().min(TARGETS_MOST)],
            samples: 1,
        })
    }
}
