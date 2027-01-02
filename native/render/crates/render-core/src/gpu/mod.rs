//! The GPU context (task C3, `GpuContext`; design row C3, ruling R24): what the core's passes make GPU objects
//! through. It keeps a **buffer pool** and a **texture pool** (an object freed is handed to the next asker of the same
//! description and label, from the next frame on; a live one is never handed out twice), a **bind-group cache** (the
//! same layout and entries answer the same group; an entry whose resource's generation changed answers a new one),
//! and **a label on every object** it makes ([`Label`], `<pass>/<feature>/<asset-or-view>`; an object without one is
//! refused, not made).
//!
//! **The stage.** [`GpuState`] holds the context across frames. [`reserve`] (in `frame_begin`) makes room in its
//! columns; [`run`] (in `plan`, after the skin stage, timed as [`crate::frame::Stage::Gpu`]) moves the context to the
//! next frame and publishes its counts in [`GpuOut`]. The device-taking calls ([`GpuContext::buffer`],
//! [`GpuContext::texture`], [`GpuContext::bind_group`], [`GpuContext::collect`]) belong to `execute`, where the core
//! is handed its device.
//!
//! **Memory**, the frame's rule: [`reserve`] makes room for [`BUFFER_SLOTS`], [`TEXTURE_SLOTS`] and the groups a frame
//! can ask for ([`reserve`]: [`GROUP_SLOTS`] and one a material row); [`run`] allocates nothing. A pool grows past its room only when every slot is live or was freed
//! this frame, so a frame that asks for what the last one freed allocates nothing either.
//!
//! **Views of parts** (CM2, seam S0b): [`GpuContext::texture_view`] makes a view of one layer and level, a range of
//! layers or a cube of a pooled texture ([`ViewSpec`]) once, and keeps it with the texture.
//!
//! **Attaches.** Ids are the device's that made them (`render-device`'s module notes). Every device-taking call first
//! compares the device's [`Device::epoch`] with the one the context's ids were made in; on a new one it drops every
//! id unasked (they are dead, and the new device may use the same numbers), steps every slot's generation, counts the
//! attach ([`GpuOut::attaches`]) and makes what is asked for again on the new device. A handle from before is dead:
//! releasing it does nothing.

mod bind;
pub mod harmonics;
mod label;
mod pipelines;
mod pool;
mod textures;

use render_abi::{Capacities, Status};
use render_device::{
    BindGroupDesc, BindGroupEntry, BindGroupId, BindGroupLayoutId, BindingResource, BufferDesc,
    BufferId, Device, DeviceError, DeviceResult, TextureAspect, TextureDesc, TextureDimension,
    TextureFormat, TextureId, TextureViewDesc, TextureViewDimension, TextureViewId,
};

use crate::refused::{why, Refused};
use crate::results::Results;
use crate::FrameContext;

pub use bind::{BindEntry, MAX_ENTRIES};
pub(crate) use label::Fnv;
pub use label::{Label, LabelText, LABEL_BYTES};
pub use textures::{
    full_chain, texture_answer, texture_format, MaterialBinding, Radiance, GENERATE_MIPS, MAX_LAYERS, MAX_TEXTURES,
};

use bind::{Groups, Resource};
use pool::Slots;

/// Buffers the pool holds without allocating ([`reserve`]): the frame's own 76, the mirrors' two, and what the kernel modules make for
/// four views (`kernels::room`; `passes/lighting/room.rs` holds the sum when this compiles).
pub const BUFFER_SLOTS: usize = 227;
/// Textures the pool holds without allocating: seven target sets' (`passes/scene.rs` holds the sum when this compiles),
/// the shadow maps, the lighting group's, the environment's cubes, the captures' eight, the mirrors' eight pictures
/// (`passes/planar`), and the kernel modules' for four views with the distance field's atlas; and the sky's tables, noises
/// and cubes. (Four of each set's are its fog's volumes, four its clouds, and four its picture over the frames.)
pub const TEXTURE_SLOTS: usize = 388;
/// Bind groups the cache holds without allocating for the passes' own groups (views, instances, targets, the finish),
/// beside the material rows' ([`GpuContext::reserve`]): 128, and the kernel modules', one a kernel and view, and two
/// where a history swaps; and 96 for the mirrors: one a level of each picture, and one a picture and target set.
pub const GROUP_SLOTS: usize = 576;
/// Views of part of a pooled texture ([`GpuContext::texture_view`]) the context keeps without allocating: a layer
/// of each of 4 cascades of 4 suns, their saved copies, and the faces of a few point lights, with room; and 80 for the
/// levels of the mirrors' pictures.
pub const VIEW_SLOTS: usize = 336;
/// The frames a free object or an unasked group waits before `execute`'s [`GpuContext::collect`] destroys it: enough
/// for a pass that skips a frame (a cascade updated every other frame) to find its objects again.
pub const KEEP_FRAMES: u32 = 3;

/// What a buffer must match to be handed out again.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct BufferKey {
    size: u64,
    usage: u32,
    label: u64,
}

/// A texture's description, without its label ([`TextureDesc`] less `label`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TextureSpec {
    pub width: u32,
    pub height: u32,
    /// Depth of a `D3` texture; layers of a `D2` one.
    pub depth_or_layers: u32,
    pub mip_levels: u32,
    pub samples: u32,
    pub dimension: TextureDimension,
    pub format: TextureFormat,
    /// Bits of `render_device::texture_usage`.
    pub usage: u32,
}

impl Default for TextureSpec {
    fn default() -> Self {
        TextureSpec {
            width: 0,
            height: 0,
            depth_or_layers: 1,
            mip_levels: 1,
            samples: 1,
            dimension: TextureDimension::D2,
            format: TextureFormat::Rgba8Unorm,
            usage: 0,
        }
    }
}

impl TextureSpec {
    /// The dimension of the view the pool makes of the whole texture: `D3`, a `D2Array` of a layered `D2`, else
    /// `D2`. A cube view is the caller's to make.
    pub fn whole_view(&self) -> TextureViewDimension {
        match self.dimension {
            TextureDimension::D3 => TextureViewDimension::D3,
            TextureDimension::D2 if self.depth_or_layers > 1 => TextureViewDimension::D2Array,
            TextureDimension::D2 => TextureViewDimension::D2,
        }
    }
}

/// Which part of a pooled texture a view shows ([`GpuContext::texture_view`]; CM2, seam S0b): one layer of one level
/// (a render pass's attachment, a cube's face), a range of layers (a `D2Array` a shader samples), a cube.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ViewSpec {
    pub dimension: TextureViewDimension,
    pub base_layer: u32,
    /// At least 1.
    pub layer_count: u32,
    pub base_mip: u32,
    /// At least 1.
    pub mip_count: u32,
}

impl ViewSpec {
    /// Whether this is the view the pool already made of a texture of `spec`: every layer and level, as
    /// [`TextureSpec::whole_view`] reads them.
    pub fn is_whole(&self, spec: &TextureSpec) -> bool {
        let layers = match spec.dimension {
            TextureDimension::D2 => spec.depth_or_layers.max(1),
            TextureDimension::D3 => 1,
        };
        self.dimension == spec.whole_view()
            && self.base_layer == 0
            && self.layer_count == layers
            && self.base_mip == 0
            && self.mip_count == spec.mip_levels.max(1)
    }
}

/// A view the context made of part of a pooled texture: the slot it is of, what it shows, and the device's id.
#[derive(Clone, Copy, Debug)]
struct SubView {
    slot: u32,
    spec: ViewSpec,
    view: u32,
}

/// What a texture must match to be handed out again.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct TextureKey {
    spec: TextureSpec,
    label: u64,
}

/// A buffer the pool handed out. Give it back with [`GpuContext::buffer_release`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PooledBuffer {
    pub id: BufferId,
    /// The pool's slot.
    pub slot: u32,
    /// Steps whenever the slot's buffer changes: what a [`BindEntry`] of it carries.
    pub generation: u32,
    lease: u32,
}

/// A texture the pool handed out, with the view of the whole of it. Give it back with
/// [`GpuContext::texture_release`]; the view is the pool's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PooledTexture {
    pub texture: TextureId,
    /// The whole texture ([`TextureSpec::whole_view`]), mip 0 up.
    pub view: TextureViewId,
    pub slot: u32,
    /// Steps whenever the slot's texture changes: what a [`BindEntry`] of its view carries.
    pub generation: u32,
    lease: u32,
}

/// The pools, the bind-group cache and the frame they are in.
#[derive(Debug, Default)]
pub struct GpuContext {
    /// The epoch of the device the context's ids are of; 0 before the first device-taking call.
    epoch: u32,
    frame: u32,
    buffers: Slots<BufferKey>,
    textures: Slots<TextureKey>,
    /// The views of parts of pooled textures, each kept until its texture is destroyed.
    views: alloc::vec::Vec<SubView>,
    groups: Groups,
    /// The material textures the host sends (`textures.rs`, C15's texture half).
    table: textures::TextureTable,
    /// Objects made since the last [`run`].
    made: u32,
    attaches: u32,
    /// The last refusal, until its caller takes it ([`Self::take_refused`]).
    refused: Option<Refused>,
    /// This frame's refusals no caller took, one a label and reason: said by [`run`].
    unsaid: alloc::vec::Vec<Refused>,
}

impl GpuContext {
    /// What the call that just answered an error was refused for: whoever names it better than its label does (a
    /// material's row, a pipeline's key) takes it here and says it ([`crate::results::Results::push_refused`]). One
    /// nobody takes is said by its label when the next frame begins.
    pub fn take_refused(&mut self) -> Option<Refused> {
        self.refused.take()
    }

    /// Leaves a refusal no caller took to be said by its label, so that [`Self::take_refused`] answers only for the
    /// calls after this one.
    pub fn leave_refused(&mut self) {
        if let Some(untaken) = self.refused.take() {
            self.leave(untaken);
        }
    }

    /// Why the call that just answered `error` was refused, in words, taken as [`Self::take_refused`] takes it.
    pub fn take_why(&mut self, error: DeviceError) -> &'static str {
        self.take_refused()
            .and_then(|refused| refused.rule)
            .unwrap_or(why(error))
    }

    /// Keeps that `what` named `label` was refused, and answers `error`. `rule`: the device's words, for a refusal
    /// of the device's own.
    fn refuse(
        &mut self,
        what: &'static str,
        label: &LabelText,
        error: DeviceError,
        rule: Option<&'static str>,
    ) -> DeviceError {
        let refused = Refused {
            what,
            label: *label,
            error,
            rule,
        };
        if let Some(untaken) = self.refused.replace(refused) {
            self.leave(untaken);
        }
        error
    }

    /// Keeps `refused` for [`run`] to say, unless one of its label and reason is kept.
    fn leave(&mut self, refused: Refused) {
        let known = |held: &Refused| {
            (held.what, held.error, held.rule, held.label.as_str())
                == (refused.what, refused.error, refused.rule, refused.label.as_str())
        };
        if self.unsaid.len() < crate::refused::MOST && !self.unsaid.iter().any(known) {
            self.unsaid.push(refused);
        }
    }

    /// Says the refusals nobody took. A lost device's are not refusals of what was asked: they are dropped.
    fn say_refused(&mut self, results: &mut Results) {
        self.leave_refused();
        for refused in self.unsaid.drain(..) {
            if refused.error != DeviceError::Lost {
                results.push_refused(refused.label.as_str(), 0, format_args!("{refused}"));
            }
        }
    }

    /// Room for the default slots ([`BUFFER_SLOTS`], [`TEXTURE_SLOTS`], [`GROUP_SLOTS`]) without allocating; the
    /// stage's [`reserve`] adds the groups of its capacities' material rows.
    pub fn reserve(&mut self) {
        self.buffers.reserve(BUFFER_SLOTS);
        self.textures.reserve(TEXTURE_SLOTS);
        self.views
            .reserve(VIEW_SLOTS.saturating_sub(self.views.len()));
        self.groups.reserve(GROUP_SLOTS);
    }

    /// Moves to the next frame: what was freed until now may be handed out again.
    pub fn next_frame(&mut self) {
        self.frame = self.frame.wrapping_add(1);
    }

    /// Drops every id when `device` is another attach than the one they were made on.
    fn sync<D: Device>(&mut self, device: &D) {
        let epoch = device.epoch();
        if epoch == self.epoch {
            return;
        }
        if self.epoch != 0 {
            self.attaches += 1;
        }
        self.epoch = epoch;
        // the ids are dead with their device: forget them, destroy nothing
        for slot in 0..self.buffers.len() {
            self.buffers.empty(slot);
        }
        for slot in 0..self.textures.len() {
            self.textures.empty(slot);
        }
        self.views.clear();
        for slot in 0..self.groups.len() {
            self.groups.empty(slot);
        }
        self.table.forget_device();
    }

    /// Destroys every cached group that binds `resource`, before the pool destroys it.
    fn forget<D: Device>(&mut self, device: &mut D, resource: Resource) {
        for slot in 0..self.groups.len() {
            if self.groups.binds(slot, resource) {
                device.bind_group_destroy(self.groups.empty(slot));
            }
        }
    }

    fn destroy_buffer<D: Device>(&mut self, device: &mut D, slot: usize) {
        let (id, _) = self.buffers.empty(slot);
        if id != 0 {
            self.forget(device, Resource::Buffer(id));
            device.buffer_destroy(BufferId(id));
        }
    }

    fn destroy_texture<D: Device>(&mut self, device: &mut D, slot: usize) {
        // the views of its parts go first, with the groups that bind them
        let mut at = 0;
        while at < self.views.len() {
            if self.views[at].slot as usize == slot {
                let view = self.views.swap_remove(at).view;
                self.forget(device, Resource::View(view));
                device.texture_view_destroy(TextureViewId(view));
            } else {
                at += 1;
            }
        }
        let (id, view) = self.textures.empty(slot);
        if view != 0 {
            self.forget(device, Resource::View(view));
            device.texture_view_destroy(TextureViewId(view));
        }
        if id != 0 {
            device.texture_destroy(TextureId(id));
        }
    }

    /// A buffer of `size` bytes and `usage` (bits of `render_device::buffer_usage`) named `label`: a free one made
    /// with the same size, usage and label if there is one freed before this frame, else a new one. Refused with
    /// [`DeviceError::BadDescriptor`] for a label that is not three parts, and with the device's refusal.
    pub fn buffer<D: Device>(
        &mut self,
        device: &mut D,
        label: Label<'_>,
        size: u64,
        usage: u32,
    ) -> DeviceResult<PooledBuffer> {
        self.buffer_from(device, label, size, usage, true)
    }

    /// [`Self::buffer`], but always a new object, never one given back: its bytes are zero, as WebGPU makes them. For
    /// a buffer whose holder relies on what it starts with (the graph's persistent resources).
    pub fn buffer_new<D: Device>(
        &mut self,
        device: &mut D,
        label: Label<'_>,
        size: u64,
        usage: u32,
    ) -> DeviceResult<PooledBuffer> {
        self.buffer_from(device, label, size, usage, false)
    }

    fn buffer_from<D: Device>(
        &mut self,
        device: &mut D,
        label: Label<'_>,
        size: u64,
        usage: u32,
        reuse: bool,
    ) -> DeviceResult<PooledBuffer> {
        self.sync(device);
        let text = label.text()?;
        let key = BufferKey {
            size,
            usage,
            label: label.key(),
        };
        let free = reuse.then(|| self.buffers.find_free(&key, self.frame));
        let slot = match free.flatten() {
            Some(slot) => {
                self.buffers.hand_out(slot);
                slot
            }
            None => {
                let slot = match self.buffers.find_empty() {
                    Some(slot) => slot,
                    None => match self.buffers.oldest_free(self.frame) {
                        Some(slot) => {
                            self.destroy_buffer(device, slot);
                            slot
                        }
                        None => self.buffers.push(),
                    },
                };
                let id = device.buffer_create(&BufferDesc {
                    label: text.as_str(),
                    size,
                    usage,
                })?;
                self.made += 1;
                self.buffers.fill(slot, key, id.0, 0);
                slot
            }
        };
        Ok(PooledBuffer {
            id: BufferId(self.buffers.ids[slot]),
            slot: slot as u32,
            generation: self.buffers.generations[slot],
            lease: self.buffers.leases[slot],
        })
    }

    /// Gives `buffer` back to the pool: it is handed out again from the next frame. Whether it was live; a handle
    /// already given back, or of a device since replaced, does nothing.
    pub fn buffer_release(&mut self, buffer: PooledBuffer) -> bool {
        self.buffers
            .take_back(buffer.slot as usize, buffer.lease, self.frame)
    }

    /// A texture of `spec` named `label`, with a view of the whole of it under the same label: a free one made with
    /// the same spec and label if there is one freed before this frame, else a new one. Refusals as
    /// [`Self::buffer`]'s.
    pub fn texture<D: Device>(
        &mut self,
        device: &mut D,
        label: Label<'_>,
        spec: &TextureSpec,
    ) -> DeviceResult<PooledTexture> {
        self.texture_from(device, label, spec, true)
    }

    /// [`Self::texture`], but always a new object, as [`Self::buffer_new`]: its texels are zero.
    pub fn texture_new<D: Device>(
        &mut self,
        device: &mut D,
        label: Label<'_>,
        spec: &TextureSpec,
    ) -> DeviceResult<PooledTexture> {
        self.texture_from(device, label, spec, false)
    }

    fn texture_from<D: Device>(
        &mut self,
        device: &mut D,
        label: Label<'_>,
        spec: &TextureSpec,
        reuse: bool,
    ) -> DeviceResult<PooledTexture> {
        self.sync(device);
        let text = label.text()?;
        let key = TextureKey {
            spec: *spec,
            label: label.key(),
        };
        let free = reuse.then(|| self.textures.find_free(&key, self.frame));
        let slot = match free.flatten() {
            Some(slot) => {
                self.textures.hand_out(slot);
                slot
            }
            None => {
                let slot = match self.textures.find_empty() {
                    Some(slot) => slot,
                    None => match self.textures.oldest_free(self.frame) {
                        Some(slot) => {
                            self.destroy_texture(device, slot);
                            slot
                        }
                        None => self.textures.push(),
                    },
                };
                let texture = device.texture_create(&TextureDesc {
                    label: text.as_str(),
                    width: spec.width,
                    height: spec.height,
                    depth_or_layers: spec.depth_or_layers,
                    mip_levels: spec.mip_levels,
                    samples: spec.samples,
                    dimension: spec.dimension,
                    format: spec.format,
                    usage: spec.usage,
                })?;
                let view = device.texture_view_create(
                    texture,
                    &TextureViewDesc {
                        label: text.as_str(),
                        dimension: spec.whole_view(),
                        aspect: TextureAspect::All,
                        base_mip: 0,
                        mip_count: 0,
                        base_layer: 0,
                        layer_count: 0,
                    },
                );
                let view = match view {
                    Ok(view) => view,
                    Err(error) => {
                        device.texture_destroy(texture);
                        return Err(error);
                    }
                };
                self.made += 2;
                self.textures.fill(slot, key, texture.0, view.0);
                slot
            }
        };
        Ok(PooledTexture {
            texture: TextureId(self.textures.ids[slot]),
            view: TextureViewId(self.textures.extras[slot]),
            slot: slot as u32,
            generation: self.textures.generations[slot],
            lease: self.textures.leases[slot],
        })
    }

    /// `texture` with `view` in place of its whole view: a view of one layer and level, of a range of layers or of a
    /// cube, labelled `label` (CM2, seam S0b). Made once and kept with the texture: asked again while the texture is
    /// the slot's (its generation unchanged), the same view answers, so a steady frame makes nothing; destroyed with
    /// the texture, and the bind groups that bind it with it. The whole view ([`ViewSpec::is_whole`]) is the one the
    /// pool made. Refused with [`DeviceError::BadHandle`] for a texture the pool no longer holds (released and
    /// destroyed, or of a device since replaced), with [`DeviceError::BadDescriptor`] for a bad label, and with the
    /// device's refusal (a part the texture has not). The context keeps [`VIEW_SLOTS`] such views without allocating.
    pub fn texture_view<D: Device>(
        &mut self,
        device: &mut D,
        texture: &PooledTexture,
        label: Label<'_>,
        view: &ViewSpec,
    ) -> DeviceResult<PooledTexture> {
        self.sync(device);
        let slot = texture.slot as usize;
        let held = slot < self.textures.len()
            && self.textures.ids[slot] == texture.texture.0
            && self.textures.generations[slot] == texture.generation
            && texture.texture.0 != 0;
        if !held {
            return Err(DeviceError::BadHandle);
        }
        if view.is_whole(&self.textures.keys[slot].spec) {
            return Ok(*texture);
        }
        let found = self
            .views
            .iter()
            .find(|sub| sub.slot == texture.slot && sub.spec == *view)
            .map(|sub| sub.view);
        let id = match found {
            Some(id) => id,
            None => {
                let text = label.text()?;
                let id = device.texture_view_create(
                    texture.texture,
                    &TextureViewDesc {
                        label: text.as_str(),
                        dimension: view.dimension,
                        aspect: TextureAspect::All,
                        base_mip: view.base_mip,
                        mip_count: view.mip_count,
                        base_layer: view.base_layer,
                        layer_count: view.layer_count,
                    },
                )?;
                self.made += 1;
                self.views.push(SubView {
                    slot: texture.slot,
                    spec: *view,
                    view: id.0,
                });
                id.0
            }
        };
        Ok(PooledTexture {
            view: TextureViewId(id),
            ..*texture
        })
    }

    /// Gives `texture` back to the pool, as [`Self::buffer_release`] does a buffer.
    pub fn texture_release(&mut self, texture: PooledTexture) -> bool {
        self.textures
            .take_back(texture.slot as usize, texture.lease, self.frame)
    }

    /// The group of `entries` under `layout`: the cached one made with the same layout, entries and generations, else
    /// a new one named `label` (a cached group keeps the label it was made with). Refused with
    /// [`DeviceError::BadDescriptor`] for a label that is not three parts or more than [`MAX_ENTRIES`] entries, and
    /// with the device's refusal.
    pub fn bind_group<D: Device>(
        &mut self,
        device: &mut D,
        label: Label<'_>,
        layout: BindGroupLayoutId,
        entries: &[BindEntry],
    ) -> DeviceResult<BindGroupId> {
        self.group(device, label, layout, entries, false)
    }

    /// [`Self::bind_group`] for a group to keep **while what it binds lives**: [`Self::collect`] does not destroy
    /// it for not being asked for. It goes when a pool buffer or texture it binds is destroyed, with its device,
    /// and at [`Self::clear`]; and, as any group, it gives its slot when the cache has no room and it is the one
    /// asked for longest ago.
    ///
    /// For a group one of many over parts of one buffer, which a frame asks for or not as its data falls (task
    /// F25c, ruling R148: an indirect draw's region of the GPU instance cull's records, `passes/scene.rs`): the
    /// parts a buffer has are bounded, the frames come back to them, and a group dropped after [`KEEP_FRAMES`]
    /// frames would be made again a few frames later. The caller's share of the cache is its bound
    /// ([`reserve`]).
    pub fn bind_group_kept<D: Device>(
        &mut self,
        device: &mut D,
        label: Label<'_>,
        layout: BindGroupLayoutId,
        entries: &[BindEntry],
    ) -> DeviceResult<BindGroupId> {
        self.group(device, label, layout, entries, true)
    }

    fn group<D: Device>(
        &mut self,
        device: &mut D,
        label: Label<'_>,
        layout: BindGroupLayoutId,
        entries: &[BindEntry],
        kept: bool,
    ) -> DeviceResult<BindGroupId> {
        const WHAT: &str = "bind group";
        self.sync(device);
        let text = label
            .text()
            .map_err(|error| self.refuse(WHAT, &LabelText::NONE, error, None))?;
        if entries.len() > MAX_ENTRIES {
            return Err(self.refuse(WHAT, &text, DeviceError::BadDescriptor, None));
        }
        let hash = bind::key(layout, entries);
        if let Some(slot) = self.groups.find(hash, layout, entries) {
            self.groups.used[slot] = self.frame;
            // (kept once asked for so: the same group asked for both ways is one group)
            self.groups.kept[slot] |= kept;
            return Ok(self.groups.groups[slot]);
        }
        let mut made = [BindGroupEntry {
            binding: 0,
            resource: BindingResource::Sampler(render_device::SamplerId::NULL),
        }; MAX_ENTRIES];
        for (out, entry) in made.iter_mut().zip(entries) {
            *out = BindGroupEntry {
                binding: entry.binding,
                resource: entry.resource,
            };
        }
        let group = device
            .bind_group_create(&BindGroupDesc {
                label: text.as_str(),
                layout,
                entries: &made[..entries.len()],
            })
            .map_err(|error| self.refuse(WHAT, &text, error, device.refusal()))?;
        self.made += 1;
        let slot = match self.groups.room(self.frame) {
            Some(slot) => {
                let old = self.groups.empty(slot);
                if !old.is_null() {
                    device.bind_group_destroy(old);
                }
                slot
            }
            None => self.groups.push(),
        };
        self.groups
            .fill(slot, hash, layout, entries, group, self.frame);
        self.groups.kept[slot] = kept;
        Ok(group)
    }

    /// Destroys what has waited more than `keep` frames: free buffers and textures freed that long ago, and cached
    /// groups not asked for since (but those to keep, [`Self::bind_group_kept`], which go with what they bind).
    /// Called once a frame from `execute`; allocates nothing.
    pub fn collect<D: Device>(&mut self, device: &mut D, keep: u32) {
        self.sync(device);
        // the material textures' chains that wait, drawn once their pipeline is ready (`textures.rs`)
        self.make_chains(device);
        let frame = self.frame;
        for slot in 0..self.buffers.len() {
            if self.buffers.stale(slot, frame, keep) {
                self.destroy_buffer(device, slot);
            }
        }
        for slot in 0..self.textures.len() {
            if self.textures.stale(slot, frame, keep) {
                self.destroy_texture(device, slot);
            }
        }
        for slot in 0..self.groups.len() {
            if !self.groups.groups[slot].is_null()
                && !self.groups.kept[slot]
                && frame.wrapping_sub(self.groups.used[slot]) > keep
            {
                device.bind_group_destroy(self.groups.empty(slot));
            }
        }
    }

    /// Destroys everything the context made, live or not (the core's teardown). Handles handed out are dead.
    pub fn clear<D: Device>(&mut self, device: &mut D) {
        self.sync(device);
        for slot in 0..self.groups.len() {
            let group = self.groups.empty(slot);
            if !group.is_null() {
                device.bind_group_destroy(group);
            }
        }
        for slot in 0..self.buffers.len() {
            self.destroy_buffer(device, slot);
        }
        for slot in 0..self.textures.len() {
            self.destroy_texture(device, slot);
        }
        self.clear_textures(device);
    }

    /// The counts [`run`] publishes, and clears what counts a frame.
    fn publish(&mut self) -> GpuOut {
        GpuOut {
            uniform_bytes: 0,
            frame: self.frame,
            buffers_live: self.buffers.live,
            textures_live: self.textures.live,
            bind_groups: self.groups.held,
            made: core::mem::take(&mut self.made),
            attaches: self.attaches,
        }
    }
}

/// The stage's state across frames.
#[derive(Debug, Default)]
pub struct GpuState {
    /// What the passes make GPU objects through.
    pub context: GpuContext,
}

/// What [`run`] publishes for the pipeline manager and the passes. Valid until the next `frame_begin`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct GpuOut {
    /// Bytes of per-frame uniforms written this frame. 0: the uniform ring is not built yet.
    pub uniform_bytes: u32,
    /// The context's frame, counted by [`run`].
    pub frame: u32,
    /// Pool buffers handed out and not given back.
    pub buffers_live: u32,
    /// Pool textures handed out and not given back.
    pub textures_live: u32,
    /// Bind groups the cache holds.
    pub bind_groups: u32,
    /// Objects the context made between the last [`run`] and this one (a texture and its view are two).
    pub made: u32,
    /// Devices attached after the first, as the context found them.
    pub attaches: u32,
}

/// Makes room in the context's columns, the bind-group cache's for every group a frame of `capacities` can ask for:
/// [`GROUP_SLOTS`] for the passes' own, one a material row (the geometry pass binds each row it draws with a group
/// of its own textures, `passes/gbuffer.rs`; a pass that adds groups a row or a view adds its share here), and one
/// a place a region of the GPU instance cull's records can start at (`region_groups`). The only place the stage
/// allocates.
pub fn reserve(state: &mut GpuState, capacities: &Capacities) -> Status {
    state.context.reserve();
    state
        .context
        .groups
        .reserve(GROUP_SLOTS + capacities.materials as usize + region_groups(capacities));
    Status::Ok
}

/// The cache's share for the groups kept over the regions of the GPU instance cull's records
/// ([`GpuContext::bind_group_kept`], task F25c): a group a place a region can start at
/// (`instance_cull::plan::starts_most`: one each 16 records the frame's lists can hold, and nearly one a range for
/// the regions' padding), under the one layout the culled draws bind their instances with. With it a frame whose
/// regions move asks for a slot the cache has, and no frame grows the cache.
///
/// **What it costs:** a slot is [`MAX_ENTRIES`] entries of 32 bytes and about 70 bytes of its other columns and
/// the index, so about 1.1 KB a place, which is 69 bytes a record of `Capacities.instances` (every list's room, the
/// shadow lists' too) and of the regions' padding: 0.5 MB for 4,096 instances and 256 ranges, 3.2 MB for 16,384
/// and 2,048, 8.7 MB for 65,536 and 4,096 ranges or more. Held whether the frames cull on the GPU or not, as the
/// cull's own records are (160 bytes a record, `instance_cull::plan`). A table of its own for these groups (a
/// buffer, an offset and a group: 24 bytes a place) would cost a fortieth; it is not built.
fn region_groups(capacities: &Capacities) -> usize {
    crate::instance_cull::plan::starts_most(capacities)
}

/// Moves the context to the next frame, says what the device refused in the last one that no pass said itself, and
/// publishes its counts. Allocates nothing but the words of a refusal said the first time.
pub fn run(state: &mut GpuState, frame: &mut FrameContext) {
    state.context.next_frame();
    frame.results.next_refusals();
    state.context.say_refused(&mut frame.results);
    frame.gpu = state.context.publish();
}
