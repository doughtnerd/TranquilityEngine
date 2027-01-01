//! The pipeline manager's keys, modules and queue ([`Pipelines`]).
//!
//! **A key** is a `u32` a pass gives (its own variant bits, or a hash of them: the cascade pass's `caster_key`); the
//! pass answers for its keys through [`PipelineSource`], so the manager never knows what a key means. Each key gets a
//! **slot** once ([`Pipelines::request`]: asking again answers the same slot, so a key asked twice is made once),
//! and a draw names its slot ([`Pipelines::resolve`]): no lookup per draw.
//!
//! **A key's way** (`architecture.md` section 2.3): requested, then its module (made at most
//! [`MODULES_A_FRAME`] a frame, and found again by the hash of its resolved text, so two keys whose text is the same
//! share one), then started (at most the frame's budget, [`super::pacing`], and at most [`COMPILING_AT_ONCE`] in
//! flight), then ready or failed. Started in this order: fallbacks first, then keys a draw asked for this frame or
//! the last (the visible set), then the rest (the warm-up), each in the order they were asked for; and last of all,
//! once none of those waits, the keys that draw nothing.
//!
//! **A key that draws nothing** (task F25c, ruling R149). A pass may say of a key that the picture is whole without
//! it ([`Pipelines::defer`]): a kernel whose absence only means that nothing is culled (the GPU instance cull's,
//! and the depth pyramid's when only that cull reads the pyramid), and global illumination's, whose light comes some
//! frames after the surfaces it falls on. Such a key is started **only when no other key
//! waits to be started**, however early it was asked for and though a dispatch asks for it every frame: the frame's
//! budget and its modules go to the pipelines without which something is not drawn, so a frame draws when it would
//! have drawn without the kernel. What is said holds until it is said otherwise (a pass says it each frame it asks),
//! and a key another names as its fallback is a fallback first.
//!
//! **The fallback.** A key may name another key's slot as its fallback when it is asked for. A draw whose pipeline
//! is not ready, or failed, is drawn with the fallback's if that one is ready, and counted
//! ([`Pipelines::resolve`]); with neither it is skipped and counted. Nothing waits for a compile.
//!
//! **The warm-up** (task C4b; `architecture.md` section 3.3). The host asks for keys ahead of their first draw
//! ([`Pipelines::warm`], behind its loading screen); they are keys like any other, started after the fallbacks and the
//! visible set, and made once whoever else asks. [`Pipelines::warm_progress`] counts them (asked, ready, failed) and
//! says when the warm-up is drained: nothing of the manager's left to make, and a frame serviced after the host's last
//! ask ([`Pipelines::warm_mark`]) that found nothing to start or compiling. A failed key is done: its draws use the
//! fallback or are skipped, and nothing waits for it.
//!
//! **Compute pipelines** (CM3, seam S0b) are keys **in the same key space** as render pipelines, not a second one.
//! Why: a key is already only a number its pass answers for, and everything the manager does with one (the slot, the
//! module shared by its text, the frame's budget, the [`COMPILING_AT_ONCE`] in flight, the order of starts, the
//! warm-up's count and its drain, the `PipelineDone` and `Error` it posts, an attach's forgetting) is the same for a
//! kernel as for a draw's pipeline: a browser's compile queue is one queue, and a loading screen waits for one number.
//! A second key space would be a second manager with the same rules and a second budget to split between them. What
//! differs is small: the source says which keys are kernels ([`PipelineSource::is_compute`]) and describes them
//! ([`PipelineSource::describe_compute`]); the device makes them with its compute calls and gives ids of another
//! type, so a pass takes a kernel with [`Pipelines::resolve_compute`] and a render pass cannot be handed one. **A
//! kernel has no fallback:** a dispatch whose kernel is not ready is skipped (its pass decides what a skipped
//! dispatch means for what reads its output) and counted with the skipped draws.
//!
//! **Attaches.** Ids are the device's (`render-device`'s module notes): a device of another epoch drops every
//! pipeline and module unasked, and no id of the device before is ever drawn with on it. **A key is made again on the
//! new device only when it is asked for there** (task F7): by a pass ([`Pipelines::request`], in the frame the new
//! device is first serviced or any frame after), by a draw ([`Pipelines::resolve`] of its slot) or by the warm-up (a
//! key [`Pipelines::warm`] asked for is the host's, which does not ask again: it stays asked). Every other key is
//! [`KeyState::Forgotten`]: it keeps its slot, is never started, counts as neither pending nor failed, and posts
//! nothing. That is what a key of a dead generation is (a pass's keys carry the generation of layouts made on the old
//! device, which that pass can no longer describe): asked again, it would only fail and post an error. A key forgotten
//! and asked for later is made then, its fallback with it.
//!
//! **A key of the device before** (task F7b). The scene passes make their layouts in `execute`, after the manager is
//! serviced, so in the frame a new device is first serviced their `setup` still asks for the keys of the layouts of
//! the device before, which they would describe with those dead layouts (a real device refuses them: an error posted).
//! Such a pass asks with the epoch of the device its description's objects are of ([`Pipelines::request_on`]): a key
//! of another epoch than the device's is [`KeyState::Forgotten`] whoever asks for it (a pass, a draw, the warm-up) and
//! is never described there; the pass asks for its new generation's keys once it has made its layouts, from the next
//! frame. A key asked with [`Pipelines::request`] names no device's objects of its own, or ones its pass made before
//! it asked (the tone map's and the present's, made in their `begin`).
//!
//! **Memory.** [`Pipelines::reserve`] makes room for [`KEY_ROOM`] keys (more after a frame that ran out); asking,
//! resolving and the frame's counts allocate nothing. Making a module resolves its text into a scratch string
//! reserved for [`TEXT_ROOM`] bytes, which grows only for a longer text: that is the device's work anyway, once a key.

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::{PipelineDone, Status};
use render_device::{ComputePipelineDesc, ComputePipelineId, RenderPipelineDesc, ShaderId};
use render_device::{Device, DeviceError, DeviceResult, PipelineId, PipelineState as Made};

use super::index::Index;
use crate::gpu::{GpuContext, Label, LabelText};
use crate::FrameContext;

/// The slot no key has.
pub const NO_SLOT: u32 = u32::MAX;
/// The class of the keys that draw nothing ([`Pipelines::defer`]): after every other.
const LATER: u8 = 3;
/// Shader modules made a frame (`architecture.md` section 5.2: 13 ms of GPU-process work each).
pub const MODULES_A_FRAME: u32 = 2;
/// Pipelines compiling at once (`architecture.md` section 5.2, estimated: keeps the GPU process's queue short).
pub const COMPILING_AT_ONCE: u32 = 8;
/// Keys the manager holds without growing.
pub const KEY_ROOM: usize = 512;
/// Bytes of resolved shader text the scratch string holds without growing.
pub const TEXT_ROOM: usize = 64 * 1024;

/// `PipelineDone.status` of a pipeline made.
pub const DONE_READY: u32 = 0;
/// `PipelineDone.status` of a pipeline that will not be.
pub const DONE_FAILED: u32 = 1;

/// What a pass tells the manager of its keys. The manager asks only when it makes a key's module or pipeline.
pub trait PipelineSource {
    /// Which module `key`'s pipeline is made of: keys that answer the same share a module without its text being
    /// resolved again. Two keys that answer differently but resolve to the same text share one too.
    fn module_key(&self, key: u32) -> u64;
    /// Writes the WGSL of `key`'s module into `text` (empty when asked). False when there is none (the key fails).
    fn module_text(&self, key: u32, text: &mut String) -> bool;
    /// The label of `key`'s module and pipeline (`<pass>/<feature>/<asset-or-view>`).
    fn label(&self, key: u32) -> Label<'_>;
    /// Calls `make` with `key`'s pipeline, made of `shader`, and answers what it answers. The descriptor's own label
    /// is not used ([`Self::label`] is).
    fn describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R;
    /// Whether `key`'s pipeline is a compute pipeline (a kernel): made with [`Self::describe_compute`] and taken
    /// with [`Pipelines::resolve_compute`], where any other key's is made with [`Self::describe`]. The same answer
    /// for a key every time. A source with no kernels leaves this as it is.
    fn is_compute(&self, _key: u32) -> bool {
        false
    }
    /// [`Self::describe`] for a key [`Self::is_compute`] says is a kernel: calls `make` with its compute pipeline,
    /// made of `shader`, and answers what it answers; `None`, without calling it, when the source has none for the
    /// key (the key fails).
    fn describe_compute<R>(
        &self,
        _key: u32,
        _shader: ShaderId,
        _make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        None
    }
}

/// Where a key is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum KeyState {
    /// Asked for; its module or its start is still to come.
    Requested,
    /// Asked of the device; not done.
    Compiling,
    Ready,
    /// The module has no text, the device refused the pipeline, or the compile failed.
    Failed,
    /// Held for a device before this one and not asked for since it was attached (the module notes, "Attaches"):
    /// never started, counted nowhere, made again once asked for.
    Forgotten,
}

/// The frame's counts, published by [`Pipelines::begin_frame`] for the frame before.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Counts {
    /// Pipelines started on the device.
    pub started: u32,
    /// Shader modules made.
    pub modules: u32,
    /// Keys a draw asked for that were not ready (each key once a frame).
    pub missing: u32,
    /// Draws drawn with their key's fallback.
    pub fallback_draws: u32,
    /// Draws skipped: neither their pipeline nor its fallback ready. And dispatches skipped: their kernel not ready
    /// ([`Pipelines::resolve_compute`]).
    pub skipped_draws: u32,
}

/// The warm-up's progress ([`Pipelines::warm_progress`]; `warm_progress`' four words, task C4b): the keys the warm-up
/// asked for ([`Pipelines::warm`]), each once however often it was asked, those of them ready and those failed; and
/// whether it is drained.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct WarmProgress {
    pub asked: u32,
    pub ready: u32,
    pub failed: u32,
    /// Every key asked for is ready or failed, no key of the manager's (a pass's visible set either) is still to be
    /// made, and a frame was serviced since the last [`Pipelines::warm_mark`] that found nothing to start or compiling
    /// (`architecture.md` section 3.3: "a frame drew that compiled nothing").
    pub drained: bool,
}

/// The pipeline manager.
#[derive(Debug, Default)]
pub struct Pipelines {
    // One entry a slot.
    keys: Vec<u32>,
    states: Vec<KeyState>,
    pipelines: Vec<PipelineId>,
    /// The key's compute pipeline, for a key that is a kernel ([`PipelineSource::is_compute`], asked when the key is
    /// started): such a key's entry in `pipelines` stays null, and any other key's entry here does.
    kernels: Vec<ComputePipelineId>,
    /// The module's entry, or [`NO_SLOT`] until it is known.
    modules: Vec<u32>,
    fallbacks: Vec<u32>,
    /// Whether another key names this one as its fallback: started first.
    is_fallback: Vec<bool>,
    /// The host's clock when the device was asked (microseconds).
    asked: Vec<u64>,
    /// The frame a draw last asked for the key while it was not ready; 0: never.
    needed: Vec<u32>,
    /// Whether the warm-up asked for the key ([`Self::warm`]).
    warm: Vec<bool>,
    /// The frame a pass or the warm-up last asked for the key ([`Self::request`]): a key asked for in the frame a new
    /// device is first serviced is that device's, whatever it was before (unless [`Self::epochs`] says otherwise).
    seen: Vec<u32>,
    /// The epoch of the device whose objects the key's description names, as the pass said when it last asked
    /// ([`Self::request_on`]); 0: the device's the manager is serviced on (the pass made what it describes with
    /// before it asked). A key of another epoch than the device's is never described on it (the module notes).
    epochs: Vec<u32>,
    /// Whether the picture is whole without the key ([`Self::defer`]): started once no other key waits.
    later: Vec<bool>,
    index: Index,

    // One entry a module.
    shaders: Vec<ShaderId>,
    /// `PipelineSource::module_key` to module entry.
    module_index: Index,
    /// The resolved text's hash to module entry.
    text_index: Index,
    text: String,

    /// The epoch of the device the ids are of; 0 before the first.
    epoch: u32,
    /// The frame, counted by [`Self::begin_frame`]; 0 before the first.
    frame: u32,
    budget: u32,
    waiting: u32,
    compiling: u32,
    ready: u32,
    failed: u32,
    counts: Counts,
    /// Keys refused for want of room since the last [`Self::reserve`].
    refused: u32,
    /// A key was refused for want of room since the last [`Self::begin_frame`]: something is asked for and has no
    /// slot, which counts as a key pending. Not [`Self::refused`], which the room made ends while the key waits to be
    /// asked for again.
    short: bool,
    /// Pipelines pending, done and failed: `pipeline_stats`' shape.
    stats: [u32; 3],
    /// Shader modules made since start, on every device (wrapping): `Diagnostics.shaders_made`.
    shaders_made: u32,

    // The warm-up (task C4b).
    /// Keys the warm-up asked for, and those of them ready and failed.
    warm_asked: u32,
    warm_ready: u32,
    warm_failed: u32,
    /// Those of them [`KeyState::Forgotten`] because their description names another device's objects
    /// ([`Self::request_on`]): never made on this device, so done for the drain.
    warm_gone: u32,
    /// A [`Self::service`] ran since the frame began (or since the last [`Self::warm_mark`]).
    serviced: bool,
    /// One of those services found a key to start or compiling.
    busy: bool,
    /// The last frame serviced before this one found nothing to start or compiling, and no [`Self::warm_mark`]
    /// came after it.
    quiet: bool,
}

/// 64-bit FNV-1a of a resolved text: the module's identity.
fn text_hash(text: &str) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for &byte in text.as_bytes() {
        hash = (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

impl Pipelines {
    /// Makes room for [`KEY_ROOM`] keys, or twice what it holds when a key was refused since the last call, and for
    /// [`TEXT_ROOM`] bytes of text. The only place the manager allocates, but for a text longer than that.
    pub fn reserve(&mut self) -> Status {
        let held = self.keys.capacity();
        let want = if held < KEY_ROOM {
            KEY_ROOM
        } else if self.refused > 0 {
            held * 2
        } else {
            held
        };
        let fits = (|| -> Result<(), ()> {
            let more = want.saturating_sub(self.keys.len());
            self.keys.try_reserve_exact(more).map_err(drop)?;
            self.states.try_reserve_exact(more).map_err(drop)?;
            self.pipelines.try_reserve_exact(more).map_err(drop)?;
            self.kernels.try_reserve_exact(more).map_err(drop)?;
            self.modules.try_reserve_exact(more).map_err(drop)?;
            self.fallbacks.try_reserve_exact(more).map_err(drop)?;
            self.is_fallback.try_reserve_exact(more).map_err(drop)?;
            self.asked.try_reserve_exact(more).map_err(drop)?;
            self.needed.try_reserve_exact(more).map_err(drop)?;
            self.warm.try_reserve_exact(more).map_err(drop)?;
            self.seen.try_reserve_exact(more).map_err(drop)?;
            self.epochs.try_reserve_exact(more).map_err(drop)?;
            self.later.try_reserve_exact(more).map_err(drop)?;
            let more = want.saturating_sub(self.shaders.len());
            self.shaders.try_reserve_exact(more).map_err(drop)?;
            self.index.reserve(want)?;
            self.module_index.reserve(want)?;
            self.text_index.reserve(want)?;
            self.text
                .try_reserve_exact(TEXT_ROOM.saturating_sub(self.text.len()))
                .map_err(drop)
        })();
        match fits {
            Ok(()) => {
                self.refused = 0;
                Status::Ok
            }
            Err(()) => Status::MemoryRefused,
        }
    }

    /// The slot of `key`, asking for it if it is new. `fallback` is the slot of the key whose pipeline draws in its
    /// place until it is ready (or after it failed), or [`NO_SLOT`]; a key asked again keeps its slot, and takes
    /// `fallback` only if it had none. A key [`KeyState::Forgotten`] is asked for again, its fallback with it.
    /// [`NO_SLOT`] when there is no room (the next [`Self::reserve`] makes more). Allocates nothing; calls no device.
    pub fn request(&mut self, key: u32, fallback: u32) -> u32 {
        self.ask(key, fallback, None)
    }

    /// [`Self::request`] for a key whose description names objects the pass made on the device of `epoch` (its
    /// layouts; 0: none of a device's own). On a device of another epoch the key is [`KeyState::Forgotten`] and never
    /// described, whoever asks for it there (a draw, the warm-up, a pass again with the same epoch): its objects are
    /// dead with their device, and the device would refuse it. A pass whose objects are made only in its `execute`,
    /// after the manager is serviced, asks with theirs, so the keys it asks for in the frame a new device is first
    /// serviced, of the device before, are not made there; it asks for its new keys once its new objects are made.
    pub fn request_on(&mut self, key: u32, fallback: u32, epoch: u32) -> u32 {
        self.ask(key, fallback, Some(epoch))
    }

    fn ask(&mut self, key: u32, fallback: u32, epoch: Option<u32>) -> u32 {
        let fallback = if (fallback as usize) < self.keys.len() {
            fallback
        } else {
            NO_SLOT
        };
        if let Some(slot) = self.index.get(u64::from(key)) {
            let at = slot as usize;
            self.seen[at] = self.frame;
            if let Some(epoch) = epoch {
                self.epochs[at] = epoch;
            }
            if self.fallbacks[at] == NO_SLOT && fallback != NO_SLOT && fallback != slot {
                self.fallbacks[at] = fallback;
                self.is_fallback[fallback as usize] = true;
            }
            self.revive(at);
            return slot;
        }
        if self.keys.len() == self.keys.capacity() || !self.index.has_room() {
            self.refused = self.refused.saturating_add(1);
            self.short = true;
            self.count(); // asked for and not made: pending, though it has no slot
            return NO_SLOT;
        }
        let slot = self.keys.len() as u32;
        let epoch = epoch.unwrap_or(0);
        let stale = self.stale_epoch(epoch);
        self.keys.push(key);
        self.states.push(if stale {
            KeyState::Forgotten
        } else {
            KeyState::Requested
        });
        self.pipelines.push(PipelineId::NULL);
        self.kernels.push(ComputePipelineId::NULL);
        self.modules.push(NO_SLOT);
        self.fallbacks.push(fallback);
        self.is_fallback.push(false);
        self.asked.push(0);
        self.needed.push(0);
        self.warm.push(false);
        self.seen.push(self.frame);
        self.epochs.push(epoch);
        self.later.push(false);
        self.index.insert(u64::from(key), slot);
        if fallback != NO_SLOT {
            self.is_fallback[fallback as usize] = true;
        }
        if !stale {
            self.waiting += 1;
            // counted pending from now, not from the next service (the review's K45: the diagnostics' counts are
            // read between frames too, and a key just asked for is not "nothing left to make")
            self.count();
        }
        slot
    }

    /// Says whether the picture is whole without `key` (the module notes, "A key that draws nothing"): with `later`
    /// the key is started only when no other key waits to be started; without, as any key. For a key asked for
    /// ([`Self::request`]); of one that was not, nothing is kept. Allocates nothing; calls no device.
    pub fn defer(&mut self, key: u32, later: bool) {
        if let Some(slot) = self.index.get(u64::from(key)) {
            self.later[slot as usize] = later;
        }
    }

    /// The pipeline a draw of `slot` is drawn with this frame: its own when ready, else its fallback's when that is
    /// ready (counted in [`Counts::fallback_draws`]), else none ([`PipelineId::NULL`]: skip the draw, counted in
    /// [`Counts::skipped_draws`]). A key not ready is started ahead of the warm-up; a key [`KeyState::Forgotten`] is
    /// asked for again (a draw needs it on this device). Allocates nothing.
    pub fn resolve(&mut self, slot: u32) -> PipelineId {
        self.resolve_key(slot)
            .map_or(PipelineId::NULL, |(pipeline, _)| pipeline)
    }

    /// [`Self::resolve`], and the key of the pipeline it gave (`slot`'s, or its fallback's): what a draw whose bind
    /// groups follow the pipeline's layouts reads them from. `None` where that gives no pipeline.
    pub fn resolve_key(&mut self, slot: u32) -> Option<(PipelineId, u32)> {
        let at = slot as usize;
        let Some(&state) = self.states.get(at) else {
            self.counts.skipped_draws = self.counts.skipped_draws.saturating_add(1);
            return None;
        };
        if state == KeyState::Ready {
            // (null for a kernel's key, which draws nothing)
            return (!self.pipelines[at].is_null()).then_some((self.pipelines[at], self.keys[at]));
        }
        if state == KeyState::Forgotten {
            self.revive(at);
        }
        if self.needed[at] != self.frame {
            self.needed[at] = self.frame;
            self.counts.missing += 1;
        }
        let fallback = self.fallbacks[at] as usize;
        if self.states.get(fallback) == Some(&KeyState::Ready) {
            self.counts.fallback_draws = self.counts.fallback_draws.saturating_add(1);
            Some((self.pipelines[fallback], self.keys[fallback]))
        } else {
            self.counts.skipped_draws = self.counts.skipped_draws.saturating_add(1);
            None
        }
    }

    /// The compute pipeline a dispatch of `slot` runs this frame: its own when it is ready, else none
    /// ([`ComputePipelineId::NULL`]: skip the dispatch, counted in [`Counts::skipped_draws`]; a kernel has no
    /// fallback). Null for a key that is not a kernel, as [`Self::resolve`] is for one that is. A key not ready is
    /// started ahead of the warm-up; a key [`KeyState::Forgotten`] is asked for again. Allocates nothing.
    pub fn resolve_compute(&mut self, slot: u32) -> ComputePipelineId {
        let at = slot as usize;
        let Some(&state) = self.states.get(at) else {
            self.counts.skipped_draws = self.counts.skipped_draws.saturating_add(1);
            return ComputePipelineId::NULL;
        };
        if state == KeyState::Ready {
            if self.kernels[at].is_null() {
                self.counts.skipped_draws = self.counts.skipped_draws.saturating_add(1);
            }
            return self.kernels[at];
        }
        if state == KeyState::Forgotten {
            self.revive(at);
        }
        if self.needed[at] != self.frame {
            self.needed[at] = self.frame;
            self.counts.missing += 1;
        }
        self.counts.skipped_draws = self.counts.skipped_draws.saturating_add(1);
        ComputePipelineId::NULL
    }

    /// Asks for `key` for the warm-up (`warm_request`, task C4b): [`Self::request`] with no fallback, and the key
    /// counted in [`WarmProgress::asked`] once however often it is asked, here or by a pass. Started behind the
    /// fallbacks and the visible set, as any key no draw asked for. Returns the slot, or [`NO_SLOT`] when there is no
    /// room (nothing counted; the next [`Self::reserve`] makes more). Allocates nothing; calls no device.
    pub fn warm(&mut self, key: u32) -> u32 {
        let slot = self.request(key, NO_SLOT);
        let Some(warm) = self.warm.get_mut(slot as usize) else {
            return NO_SLOT;
        };
        if !*warm {
            *warm = true;
            self.warm_asked += 1;
            match self.states[slot as usize] {
                KeyState::Ready => self.warm_ready += 1,
                KeyState::Failed => self.warm_failed += 1,
                // still forgotten after the ask: its description names another device's objects
                KeyState::Forgotten => self.warm_gone += 1,
                KeyState::Requested | KeyState::Compiling => {}
            }
        }
        slot
    }

    /// Starts a new wait for the warm-up to drain: [`WarmProgress::drained`] is false until a frame serviced after
    /// this finds nothing to start or compiling. What `warm_request` does on every call, so a host that asks (for
    /// keys, or for none, as a load's readiness does) waits for a frame drawn after its ask.
    pub fn warm_mark(&mut self) {
        self.quiet = false;
        self.serviced = false;
        self.busy = false;
    }

    /// The warm-up's progress. Allocates nothing.
    pub fn warm_progress(&self) -> WarmProgress {
        // a key that will not be made on this device (`request_on`) holds the drain no more than a failed one
        let done = self.warm_ready + self.warm_failed + self.warm_gone == self.warm_asked;
        let idle = self.waiting == 0 && self.compiling == 0 && !self.short;
        WarmProgress {
            asked: self.warm_asked,
            ready: self.warm_ready,
            failed: self.warm_failed,
            drained: done && idle && (self.quiet || (self.serviced && !self.busy)),
        }
    }

    /// Where `slot`'s key is; `None` for no slot.
    pub fn state(&self, slot: u32) -> Option<KeyState> {
        self.states.get(slot as usize).copied()
    }

    /// Keys held.
    pub fn len(&self) -> usize {
        self.keys.len()
    }

    /// Whether no key is held.
    pub fn is_empty(&self) -> bool {
        self.keys.is_empty()
    }

    /// Pipelines pending (requested or compiling), ready and failed, as they stand: a key is pending from the call
    /// that first asks for it. What `Diagnostics.pipelines_*` shows of a core frame (`results::diagnostics`).
    ///
    /// **None pending is everything asked for.** A host that lists rows, has them drawn and reads this after the frame
    /// (`corePipelines.ts`) may take 0 for "nothing left to make" of what that frame asked for:
    /// - a key asked for in the frame's `setup` or its `execute` is counted by the ask, not by the next service, so
    ///   none waits uncounted for a service that has already run;
    /// - a key refused for want of room is counted too, one for all of them, until the frame that makes the room has
    ///   asked again (its last count stands until a key is asked for or serviced);
    /// - what counts for nothing is never to be made on this device: a key failed, or [`KeyState::Forgotten`].
    ///
    /// It says nothing of a key no pass asked for yet: a pass that makes its layouts in the `execute` of the first
    /// frame it draws in asks for its keys in the next one, so a reader whose rows may be such a pass's first waits a
    /// frame more (as `clusterRows.ts` does). [`WarmProgress::drained`] says no more of it: that frame's service may
    /// have found nothing to do.
    pub fn stats(&self) -> &[u32; 3] {
        &self.stats
    }

    /// Shader modules the manager made since start, on every device it was given (a module of one text is made once a
    /// device; a new device makes its modules again, each counted), wrapping: what `Diagnostics.shaders_made` shows,
    /// whose difference between two frames is the host's `FrameStats.shadersMade`. Allocates nothing.
    pub fn shaders_made(&self) -> u32 {
        self.shaders_made
    }

    /// The key `pipeline` was asked for under ([`Self::request`]), when it is a render pipeline the manager made on
    /// the current device and holds; `None` for [`PipelineId::NULL`] and any other id. A look along the keys (at most the
    /// keys held): for a log of draws, not a frame's hot path. Allocates nothing.
    pub fn key_of(&self, pipeline: PipelineId) -> Option<u32> {
        if pipeline.is_null() {
            return None;
        }
        self.pipelines
            .iter()
            .position(|&made| made == pipeline)
            .map(|at| self.keys[at])
    }

    /// Starts frame `budget`'s count: what it may start ([`super::pacing`]). Returns the frame before's counts and
    /// clears them. Allocates nothing.
    pub fn begin_frame(&mut self, budget: u32) -> Counts {
        // a frame that was serviced and found nothing to do is the warm-up's quiet frame (a frame with no service,
        // the hybrid frame's, says nothing either way)
        // (one that left a key without a slot was not quiet)
        if self.serviced || self.short {
            self.quiet = !self.busy && !self.short;
        }
        self.serviced = false;
        self.busy = false;
        self.short = false; // the frame's passes ask again; what was counted stands until they do
        self.frame = self.frame.wrapping_add(1).max(1);
        self.budget = budget;
        core::mem::take(&mut self.counts)
    }

    /// The frame's budget, as [`Self::begin_frame`] set it.
    pub fn budget(&self) -> u32 {
        self.budget
    }

    /// Forgets every id when `device` is another attach than the one they were made on: nothing is destroyed (the
    /// ids are dead with their device). On the first device every key is asked for; on a replacement only those asked
    /// for this frame and the warm-up's, the rest [`KeyState::Forgotten`] (the module notes, "Attaches").
    fn sync<D: Device>(&mut self, device: &D) {
        let epoch = device.epoch();
        if epoch == self.epoch {
            return;
        }
        let replaced = self.epoch != 0;
        self.epoch = epoch;
        self.requeue(replaced);
    }

    /// Whether a key whose description names objects of the device of `epoch` ([`Self::request_on`]; 0: none) can be
    /// described on the device the manager was last serviced on: not when they are another device's.
    fn stale_epoch(&self, epoch: u32) -> bool {
        epoch != 0 && self.epoch != 0 && epoch != self.epoch
    }

    /// Asks for `at`'s key again when it is [`KeyState::Forgotten`], and for its fallback's when that one is; neither
    /// when its description names another device's objects ([`Self::request_on`]).
    fn revive(&mut self, at: usize) {
        self.unforget(at);
        let fallback = self.fallbacks[at] as usize;
        if fallback < self.keys.len() {
            self.unforget(fallback);
        }
        self.count();
    }

    /// `at`'s key requested again when it is [`KeyState::Forgotten`] and its description names no other device's
    /// objects.
    fn unforget(&mut self, at: usize) {
        if self.states[at] == KeyState::Forgotten && !self.stale_epoch(self.epochs[at]) {
            self.states[at] = KeyState::Requested;
            self.waiting += 1;
            if self.warm[at] {
                self.warm_gone = self.warm_gone.saturating_sub(1);
            }
        }
    }

    /// Every key back to requested, with no module and no pipeline; with `forget`, but those asked for this frame or
    /// by the warm-up, which are [`KeyState::Forgotten`]. A key forgotten before stays so, and so is a key whose
    /// description names another device's objects than the current one's ([`Self::request_on`]: a pass asked for it
    /// this frame with what it held of the device before).
    fn requeue(&mut self, forget: bool) {
        let mut waiting = 0;
        for at in 0..self.keys.len() {
            let kept = self.states[at] != KeyState::Forgotten
                && !self.stale_epoch(self.epochs[at])
                && (!forget || self.warm[at] || self.seen[at] == self.frame);
            self.states[at] = if kept {
                waiting += 1;
                KeyState::Requested
            } else {
                KeyState::Forgotten
            };
        }
        // a fallback of a key still asked for is asked for too
        for at in 0..self.keys.len() {
            let fallback = self.fallbacks[at] as usize;
            if self.states[at] == KeyState::Requested
                && self.states.get(fallback) == Some(&KeyState::Forgotten)
                && !self.stale_epoch(self.epochs[fallback])
            {
                self.states[fallback] = KeyState::Requested;
                waiting += 1;
            }
        }
        self.pipelines.fill(PipelineId::NULL);
        self.kernels.fill(ComputePipelineId::NULL);
        self.modules.fill(NO_SLOT);
        self.shaders.clear();
        self.module_index.clear();
        self.text_index.clear();
        self.waiting = waiting;
        self.compiling = 0;
        self.ready = 0;
        self.failed = 0;
        // the warm-up's keys are asked again with the rest: still asked, none ready or failed (but those that will
        // not be made on this device)
        self.warm_ready = 0;
        self.warm_failed = 0;
        self.warm_gone = (0..self.keys.len())
            .filter(|&at| self.warm[at] && self.states[at] == KeyState::Forgotten)
            .count() as u32;
        self.quiet = false;
        self.count();
    }

    /// Destroys every pipeline and module on `device` and asks for every key again: the passes' shader text changed
    /// (`shader_register`). Ids of another device are only forgotten.
    pub fn remake<D: Device>(&mut self, device: &mut D) {
        if device.epoch() == self.epoch {
            self.destroy(device);
        }
        self.epoch = device.epoch();
        self.requeue(false);
    }

    /// Destroys every pipeline and module on `device` and forgets every key (the core's teardown).
    pub fn clear<D: Device>(&mut self, device: &mut D) {
        if device.epoch() == self.epoch {
            self.destroy(device);
        }
        self.keys.clear();
        self.states.clear();
        self.pipelines.clear();
        self.kernels.clear();
        self.modules.clear();
        self.fallbacks.clear();
        self.is_fallback.clear();
        self.asked.clear();
        self.needed.clear();
        self.warm.clear();
        self.seen.clear();
        self.epochs.clear();
        self.later.clear();
        self.warm_asked = 0;
        self.index.clear();
        self.requeue(false);
    }

    fn destroy<D: Device>(&mut self, device: &mut D) {
        for pipeline in &mut self.pipelines {
            if !pipeline.is_null() {
                device.render_pipeline_destroy(core::mem::take(pipeline));
            }
        }
        for kernel in &mut self.kernels {
            if !kernel.is_null() {
                device.compute_pipeline_destroy(core::mem::take(kernel));
            }
        }
        for shader in &self.shaders {
            if !shader.is_null() {
                device.shader_destroy(*shader);
            }
        }
    }

    fn count(&mut self) {
        let pending = self.waiting + self.compiling + u32::from(self.short);
        self.stats = [pending, self.ready, self.failed];
    }

    /// Moves the keys along on `device` (from `execute`, after `Device::poll`): reads what became of the compiling
    /// ones, then makes modules and starts pipelines within the frame's budget, through `gpu` with `source`'s labels.
    /// `frame`'s rings take a `PipelineDone` for each pipeline that finished, and an `Error` for each that failed.
    /// Called more than once a frame (each seam), it starts no more than the budget over the frame.
    ///
    /// Refused with [`DeviceError::Lost`] when the device is lost; any other refusal fails the key it was for.
    pub fn service<D: Device, S: PipelineSource>(
        &mut self,
        device: &mut D,
        gpu: &mut GpuContext,
        frame: &mut FrameContext,
        source: &S,
    ) -> DeviceResult<()> {
        self.sync(device);
        // the warm-up's quiet frame: one whose services find nothing to start and nothing compiling
        self.serviced = true;
        if self.waiting > 0 || self.compiling > 0 {
            self.busy = true;
        }
        let now = frame.now_micros();
        if self.compiling > 0 {
            for at in 0..self.keys.len() {
                if self.states[at] != KeyState::Compiling {
                    continue;
                }
                let micros = u32::try_from(now.saturating_sub(self.asked[at])).unwrap_or(u32::MAX);
                let made = if self.kernels[at].is_null() {
                    device.render_pipeline_state(self.pipelines[at])
                } else {
                    device.compute_pipeline_state(self.kernels[at])
                };
                match made {
                    Made::Pending => {}
                    Made::Ready => {
                        self.states[at] = KeyState::Ready;
                        self.compiling -= 1;
                        self.ready += 1;
                        if self.warm[at] {
                            self.warm_ready += 1;
                        }
                        frame.results.push(&PipelineDone {
                            key_hash: self.keys[at],
                            status: DONE_READY,
                            micros,
                        });
                    }
                    Made::Failed => {
                        self.compiling -= 1;
                        let said = if self.kernels[at].is_null() {
                            device.pipeline_error(self.pipelines[at])
                        } else {
                            device.compute_pipeline_error(self.kernels[at])
                        };
                        let why = said.unwrap_or("the device gave no reason");
                        self.fail(at, frame, micros, source.label(self.keys[at]), why);
                    }
                }
            }
        }
        // fallbacks, then the visible set, then the warm-up; then the keys that draw nothing, once none of those
        // waits (one that waited for its module this frame still waits)
        for class in 0..=LATER {
            if self.waiting == 0 || self.counts.started >= self.budget {
                break;
            }
            if class == LATER && self.picture_waits() {
                break;
            }
            let mut at = 0;
            while at < self.keys.len()
                && self.counts.started < self.budget
                && self.compiling < COMPILING_AT_ONCE
            {
                if self.states[at] == KeyState::Requested && self.class(at) == class {
                    self.start(at, device, gpu, frame, source, now)?;
                }
                at += 1;
            }
        }
        self.count();
        Ok(())
    }

    /// 0: a fallback; 1: asked for by a draw this frame or the last; 2: the warm-up; [`LATER`]: a key that draws
    /// nothing ([`Self::defer`]), whoever asks for it.
    fn class(&self, at: usize) -> u8 {
        if self.is_fallback[at] {
            0
        } else if self.later[at] {
            LATER
        } else if self.needed[at] != 0 && self.frame.wrapping_sub(self.needed[at]) <= 1 {
            1
        } else {
            2
        }
    }

    /// Whether a key without which something is not drawn still waits to be started.
    fn picture_waits(&self) -> bool {
        (0..self.keys.len()).any(|at| self.states[at] == KeyState::Requested && self.class(at) != LATER)
    }

    /// Makes `at`'s module if it has none and the frame may make one, then starts its pipeline.
    fn start<D: Device, S: PipelineSource>(
        &mut self,
        at: usize,
        device: &mut D,
        gpu: &mut GpuContext,
        frame: &mut FrameContext,
        source: &S,
        now: u64,
    ) -> DeviceResult<()> {
        let key = self.keys[at];
        if self.modules[at] == NO_SLOT {
            let module_key = source.module_key(key);
            match self.module_index.get(module_key) {
                Some(module) => self.modules[at] = module,
                None => {
                    if self.counts.modules >= MODULES_A_FRAME {
                        return Ok(());
                    }
                    let mut text = core::mem::take(&mut self.text);
                    text.clear();
                    let found = source.module_text(key, &mut text);
                    let made = if found {
                        self.module(&text, module_key, device, gpu, source.label(key))
                    } else {
                        Err(DeviceError::BadDescriptor)
                    };
                    self.text = text;
                    match made {
                        Ok(module) => self.modules[at] = module,
                        Err(DeviceError::Lost) => return Err(DeviceError::Lost),
                        Err(error) => {
                            let why = if found {
                                gpu.take_why(error)
                            } else {
                                "its pass has no shader text for it"
                            };
                            self.waiting -= 1;
                            self.fail(at, frame, 0, source.label(key), why);
                            return Ok(());
                        }
                    }
                }
            }
        }
        let shader = self.shaders[self.modules[at] as usize];
        let label = source.label(key);
        // A kernel's id is kept beside the render pipelines' (their types differ); which a key is, its source says.
        let made = if source.is_compute(key) {
            source
                .describe_compute(key, shader, |desc| {
                    gpu.compute_pipeline(device, label, desc)
                })
                .unwrap_or(Err(DeviceError::BadDescriptor))
                .map(|kernel| self.kernels[at] = kernel)
        } else {
            source
                .describe(key, shader, |desc| gpu.render_pipeline(device, label, desc))
                .map(|pipeline| self.pipelines[at] = pipeline)
        };
        if made == Err(DeviceError::Lost) {
            // the key stays requested: the next device's attach asks for it again
            return Err(DeviceError::Lost);
        }
        self.waiting -= 1;
        self.counts.started += 1;
        self.asked[at] = now;
        match made {
            Ok(()) => {
                self.states[at] = KeyState::Compiling;
                self.compiling += 1;
                Ok(())
            }
            Err(error) => {
                self.fail(at, frame, 0, label, gpu.take_why(error));
                Ok(())
            }
        }
    }

    /// The module of `text`: the one made of the same text if there is one, else a new one. Counted in
    /// [`Counts::modules`] when made.
    fn module<D: Device>(
        &mut self,
        text: &str,
        module_key: u64,
        device: &mut D,
        gpu: &mut GpuContext,
        label: Label<'_>,
    ) -> DeviceResult<u32> {
        let hash = text_hash(text);
        let module = match self.text_index.get(hash) {
            Some(module) => module,
            None => {
                if self.shaders.len() == self.shaders.capacity() || !self.text_index.has_room() {
                    return Err(DeviceError::OutOfMemory);
                }
                let shader = gpu.shader(device, label, text)?;
                self.counts.modules += 1;
                self.shaders_made = self.shaders_made.wrapping_add(1);
                let module = self.shaders.len() as u32;
                self.shaders.push(shader);
                self.text_index.insert(hash, module);
                module
            }
        };
        if self.module_index.has_room() {
            self.module_index.insert(module_key, module);
        }
        Ok(module)
    }

    /// A draw or a dispatch left out for want of something other than its pipeline (a bind group the device
    /// refused): counted with those [`Self::resolve`] leaves out ([`Counts::skipped_draws`]).
    pub fn skip(&mut self) {
        self.counts.skipped_draws = self.counts.skipped_draws.saturating_add(1);
    }

    /// `at`'s key will not be: a `PipelineDone` and an `Error` in the rings, once, the error with the pipeline's
    /// label and `why` in words ([`crate::refused`]).
    fn fail(
        &mut self,
        at: usize,
        frame: &mut FrameContext,
        micros: u32,
        label: Label<'_>,
        why: &str,
    ) {
        self.states[at] = KeyState::Failed;
        self.failed += 1;
        if self.warm[at] {
            self.warm_failed += 1;
        }
        let key = self.keys[at];
        frame.results.push(&PipelineDone {
            key_hash: key,
            status: DONE_FAILED,
            micros,
        });
        let text = label.text();
        let name = text.as_ref().map_or("(no label)", LabelText::as_str);
        frame.results.push_refused(
            name,
            key,
            format_args!("the pipeline {name} was not made: {why}"),
        );
    }
}
