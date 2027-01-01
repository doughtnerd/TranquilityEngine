//! What the host reads back (ADR 0827; `api-and-models.md` section 3.6, `proof-layouts.md` section 4): the results
//! ring (counters, pass times, pipelines done, frames done), the error ring (never overwritten) and the diagnostics
//! record. A stage that has something to report writes a record through [`crate::FrameContext::results`]:
//! [`Results::push`] for the results ring, [`Results::push_error`] for the error ring. Neither allocates.
//!
//! Not a stage: it has no `run`. Its [`reserve`] is called by `frame_begin` before the stages'.
//!
//! # A ring
//!
//! Each ring is one block: its header record, [`RingHeader`] (`head, tail, capacity, lost`; R45), at the address
//! `results_ptr` or `errors_ptr` returns, then the ring's data, which starts [`RING_DATA`] bytes after that address.
//! Sized by [`CoreConfig`] (`result_ring_bytes`, `error_ring_bytes`; 0: 64 KiB and 16 KiB), made by the first
//! [`reserve`], and never grown.
//!
//! **The header's units are bytes.** `capacity` is the data's size in bytes; `head` and `tail` are byte offsets into
//! the data, each a multiple of 4 and less than `capacity`. Records have different strides (their opcode gives it),
//! so a count of records would not say where the next one is. The ring is empty when `head == tail`.
//!
//! **A record is never split.** When the bytes left before the end of the data are fewer than the record's stride,
//! the core writes a zero word there (no record has opcode 0) and puts the record at offset 0. A reader at `tail`:
//! while `tail != head`, if fewer than 4 bytes are left before the end or the opcode at `tail` is 0, continue at 0;
//! else read the record and add its stride (an offset that reaches `capacity` is 0).
//!
//! **The core writes the header; the host does not.** The host reads from `tail` to `head` and then calls
//! `results_ack(n)` or `errors_ack(n)` with the number of records it read, and the core moves `tail` past them.
//!
//! **Full.** The results ring drops its oldest records to make room and counts each in `lost`. (The design drops the
//! oldest *counter* records only; with records of several strides in one byte ring that needs a compaction, and the
//! proof drops the oldest of any kind.) The error ring is never overwritten: a new error is counted in `lost` and the
//! first errors stay.

use alloc::alloc::{alloc_zeroed, dealloc, Layout};
use core::ptr;

use render_abi::{CoreConfig, Diagnostics, Error, RingHeader, Status, WireRecord, FAMILY};

use crate::{passes, scene, Capacities, Core};

/// The lists of a frame that say they were cut short ([`Results::push_short`]; `layouts.md` section 17 has every
/// list of a frame, its room and what happens past it). A list's room is counted by the host from what it asks to be
/// drawn, so none of these is said by a host whose counts are true; one that is said names which capacity was short.
/// The host's names for them are `src/engine/render/core/listShort.ts`' (no layout revision: the values are this
/// module's and that file's, held together by `coreDrawRoom.test.ts`).
pub mod short {
    /// The error record's `severity`: the frame was drawn, without what the list left out.
    pub const SEVERITY: u8 = 1;
    /// The error record's `text_id` is this plus the list: a block of its own under `Status::BadArgument`, clear of
    /// the ids the other writers of that code use (0, and a crowd's 1 to 6).
    pub const TEXT: u32 = 0x100;
    /// The batch stage's pass ranges (table 10, `Capacities.ranges`): ranges left out, with their instances.
    pub const RANGES: u32 = 0;
    /// The batch stage's instance streams (table 13, `Capacities.instances`): instances left out.
    pub const INSTANCES: u32 = 1;
    /// The cameras' draw list (`passes/scene.rs`, sized from `Capacities.ranges` and `submeshes`): draws left out.
    pub const VIEW_DRAWS: u32 = 2;
    /// The cameras' instance records (`passes/scene.rs`, sized from `Capacities.instances`): records left out.
    pub const VIEW_INSTANCES: u32 = 3;
    /// The casters stage's lists of the shadow passes (tables 10 and 13, after batching's): instances left out, those
    /// of a range that had no row among them.
    pub const SHADOW_INSTANCES: u32 = 4;
    /// The shadow plan's rows (`Capacities.cascades` and `passes`): shadowed lights left out whole.
    pub const SHADOW_LIGHTS: u32 = 5;
    /// The cascades' draw list (`passes/shadows.rs`, sized as the cameras'): draws left out.
    pub const CASCADE_DRAWS: u32 = 6;
    /// The local lights' draw list (`passes/local_shadows.rs`, sized as the cameras'): draws left out.
    pub const LOCAL_DRAWS: u32 = 7;
    /// The casters stage's caster rows (`Capacities.casters`), which the virtual shadow maps draw: rows left out, a row
    /// being a submesh of an instance. Only of a frame that asks for them.
    pub const CASTER_ROWS: u32 = 8;
    /// How many lists there are.
    pub(super) const LISTS: usize = 9;
}

/// Where a ring's data starts, in bytes from its header.
pub const RING_DATA: u32 = 32;
/// The results ring's size when the configuration gives none.
pub const RESULT_RING_BYTES: u32 = 64 * 1024;
/// The error ring's size when the configuration gives none.
pub const ERROR_RING_BYTES: u32 = 16 * 1024;
/// The smallest ring: room for the largest record several times over.
const SMALLEST_RING_BYTES: u32 = 256;

/// How many records the family has.
const RECORDS: usize = FAMILY.records.len();

/// Every record's opcode and stride. A table of numbers made at compile time: reading [`FAMILY`] at run time would
/// keep every field's name and documentation in the module.
const STRIDES: [(u16, u32); RECORDS] = {
    let mut strides = [(0, 0); RECORDS];
    let mut i = 0;
    while i < RECORDS {
        strides[i] = (FAMILY.records[i].opcode, FAMILY.records[i].stride);
        i += 1;
    }
    strides
};

/// One ring: the header and the data in one block.
#[derive(Debug)]
struct Ring {
    block: *mut u8,
    /// The data's bytes: what the configuration asked for, rounded up to a multiple of 64.
    capacity: u32,
    head: u32,
    tail: u32,
    lost: u32,
}

impl Ring {
    const fn new(bytes: u32) -> Self {
        Ring {
            block: ptr::null_mut(),
            capacity: bytes,
            head: 0,
            tail: 0,
            lost: 0,
        }
    }

    fn layout(&self) -> Option<Layout> {
        Layout::from_size_align(RING_DATA as usize + self.capacity as usize, 64).ok()
    }

    /// Makes the block on the first call.
    fn reserve(&mut self) -> Status {
        if !self.block.is_null() {
            return Status::Ok;
        }
        let Some(layout) = self.layout() else {
            return Status::MemoryRefused;
        };
        // SAFETY: the layout is not empty: it holds at least the header.
        let block = unsafe { alloc_zeroed(layout) };
        if block.is_null() {
            return Status::MemoryRefused;
        }
        self.block = block;
        self.publish();
        Status::Ok
    }

    fn bytes(&self) -> usize {
        if self.block.is_null() {
            0
        } else {
            RING_DATA as usize + self.capacity as usize
        }
    }

    /// Writes the header record at the start of the block.
    fn publish(&mut self) {
        if self.block.is_null() {
            return;
        }
        let header = RingHeader {
            head: self.head,
            tail: self.tail,
            capacity: self.capacity,
            lost: self.lost,
        };
        // SAFETY: the block starts with `RING_DATA` bytes for the header, which is larger than the record.
        let out = unsafe { core::slice::from_raw_parts_mut(self.block, RING_DATA as usize) };
        let written = header.encode_into(out);
        debug_assert!(written.is_ok());
    }

    /// The data.
    fn data(&mut self) -> &mut [u8] {
        if self.block.is_null() {
            return &mut [];
        }
        // SAFETY: the block is the header's bytes and then `capacity` bytes of data; the host does not read it
        // inside a call into the core.
        unsafe {
            core::slice::from_raw_parts_mut(
                self.block.add(RING_DATA as usize),
                self.capacity as usize,
            )
        }
    }

    /// The opcode of the record at `at`, or 0 where there is none (a wrap).
    fn opcode_at(&mut self, at: u32) -> u16 {
        let at = at as usize;
        if (self.capacity as usize).saturating_sub(at) < 4 {
            return 0;
        }
        match self.data().get(at..at + 2) {
            Some(bytes) => u16::from_le_bytes([bytes[0], bytes[1]]),
            None => 0,
        }
    }

    /// Moves `tail` past the record it is at. False when the ring is empty, or what is there is no record.
    fn skip_oldest(&mut self) -> bool {
        loop {
            if self.tail == self.head {
                return false;
            }
            let opcode = self.opcode_at(self.tail);
            if opcode == 0 {
                self.tail = 0;
                continue;
            }
            let Some(stride) = STRIDES
                .iter()
                .find(|record| record.0 == opcode)
                .map(|record| record.1)
            else {
                // not a record of this family: the ring's contents are not the core's any more, so it starts anew
                self.head = 0;
                self.tail = 0;
                return false;
            };
            self.tail += stride;
            if self.tail >= self.capacity {
                self.tail = 0;
            }
            return true;
        }
    }

    /// Where a record of `stride` bytes goes, when there is room: its offset, and whether the bytes before the end
    /// are skipped to get there.
    fn place(&self, stride: u32) -> Option<(u32, bool)> {
        if self.head >= self.tail {
            let left = self.capacity - self.head;
            // a head that reaches the end goes to 0, which must not be the tail: that reads as empty
            if left > stride || (left == stride && self.tail != 0) {
                Some((self.head, false))
            } else if stride < self.tail {
                Some((0, true))
            } else {
                None
            }
        } else if self.tail - self.head > stride {
            Some((self.head, false))
        } else {
            None
        }
    }

    /// Appends `record`. With `overwrite`, the oldest records make room and are counted lost; without, a record that
    /// does not fit is counted lost and false is returned.
    fn push<R: WireRecord>(&mut self, record: &R, overwrite: bool) -> bool {
        let stride = R::DESC.stride;
        if self.block.is_null() || stride == 0 || stride % 4 != 0 || stride * 2 > self.capacity {
            return false;
        }
        let (at, wrapped) = loop {
            if let Some(place) = self.place(stride) {
                break place;
            }
            if !overwrite || !self.skip_oldest() {
                self.lost = self.lost.saturating_add(1);
                self.publish();
                return false;
            }
            self.lost = self.lost.saturating_add(1);
        };
        let head = self.head as usize;
        let data = self.data();
        if wrapped {
            if let Some(word) = data.get_mut(head..head + 4) {
                word.fill(0);
            }
        }
        let written = record.encode_into(&mut data[at as usize..(at + stride) as usize]);
        debug_assert!(written.is_ok());
        self.head = at + stride;
        if self.head >= self.capacity {
            self.head = 0;
        }
        self.publish();
        true
    }

    /// The host has read `count` records.
    fn ack(&mut self, count: u32) {
        for _ in 0..count {
            if !self.skip_oldest() {
                break;
            }
        }
        self.publish();
    }

    fn header(&mut self) -> *mut u8 {
        self.block
    }
}

impl Drop for Ring {
    fn drop(&mut self) {
        if let (false, Some(layout)) = (self.block.is_null(), self.layout()) {
            // SAFETY: the block was allocated in `reserve` with this layout.
            unsafe { dealloc(self.block, layout) };
        }
    }
}

/// A ring's data bytes for what the configuration asked: the default for 0, at least the smallest ring, and a
/// multiple of 64.
fn ring_bytes(asked: u32, default: u32) -> u32 {
    let bytes = if asked == 0 { default } else { asked };
    bytes
        .clamp(SMALLEST_RING_BYTES, 1 << 30)
        .next_multiple_of(64)
}

/// The two rings.
#[derive(Debug)]
pub struct Results {
    results: Ring,
    errors: Ring,
    /// Errors reported since the core started, kept or lost (`Diagnostics.errors_reported`); wraps.
    errors_reported: u32,
    /// The most entries each list of [`short`] was said to be short of ([`Results::push_short`]).
    short_said: [u32; short::LISTS],
    /// What the device refused, in words, for the host to read by an error's `text_id` ([`crate::refused`]).
    pub(crate) names: crate::refused::Names,
    /// The host's World, counted: one more at each [`Results::forget_said`] ([`SaidIn`]).
    world: u32,
    /// The indirect draws the last frame recorded, every pass (`Diagnostics.indirect_draws`; [`Results::drew`]).
    indirect_draws: u32,
    /// The frame the terrain kind last drew in, the cameras' patches it drew and the terrains with one
    /// (`Diagnostics.terrain_patches`, `terrain_tiles`; [`Results::terrain_drew`]).
    terrain: (u32, u32, u32),
}

/// Which World of the host's a memo of what was said is of: whoever keeps one beside [`Results`] (a full key table, a
/// crowd's limits, the clusters' drops) asks it before it reads the memo, and starts it anew when the World is another.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SaidIn(u32);

impl SaidIn {
    /// Whether the host's World went since the last call (or since the core started).
    pub fn moved(&mut self, results: &Results) -> bool {
        let moved = self.0 != results.world;
        self.0 = results.world;
        moved
    }
}

impl Default for Results {
    /// Rings of the default sizes, not yet made.
    fn default() -> Self {
        Results::new(&CoreConfig::default())
    }
}

impl Results {
    /// Rings of the sizes `config` asks for (`result_ring_bytes`, `error_ring_bytes`; 0: the defaults), not yet
    /// made: the first [`reserve`] makes them.
    pub fn new(config: &CoreConfig) -> Self {
        Results {
            results: Ring::new(ring_bytes(config.result_ring_bytes, RESULT_RING_BYTES)),
            errors: Ring::new(ring_bytes(config.error_ring_bytes, ERROR_RING_BYTES)),
            errors_reported: 0,
            short_said: [0; short::LISTS],
            names: Default::default(),
            world: 0,
            indirect_draws: 0,
            terrain: (0, 0, 0),
        }
    }

    /// Keeps what frame `frame` drew of the terrains (the review's K37; `terrain::plan::Plan::drawn`): the patches
    /// of the cameras' list it drew and the terrains with one. Told by the terrain's kind in each frame its pass
    /// runs; a frame it does not run in reads 0 (the diagnostics compare the frame).
    pub(crate) fn terrain_drew(&mut self, frame: u32, patches: u32, tiles: u32) {
        self.terrain = (frame, patches, tiles);
    }

    /// Keeps what the frame's passes recorded of indirect draws (task F25b; `passes::Drawn::indirect_calls`): told
    /// once the frame is planned (none yet, so a frame whose passes the core does not draw reads 0) and again when
    /// the core frame's passes have run.
    pub(crate) fn drew(&mut self, indirect_draws: u32) {
        self.indirect_draws = indirect_draws;
    }

    /// Appends `record` to the results ring. When the ring is full its oldest records make room and are counted
    /// lost. False before the first `frame_begin` (there is no ring yet), where nothing is written. Allocates
    /// nothing.
    pub fn push<R: WireRecord>(&mut self, record: &R) -> bool {
        self.results.push(record, true)
    }

    /// Appends `error` to the error ring, which is never overwritten: when it is full the error is counted lost and
    /// false is returned. Either way it is counted reported (`Diagnostics.errors_reported`, layout revision 12): the
    /// host shows a code once and reads there how many errors there were. Allocates nothing.
    pub fn push_error(&mut self, error: &Error) -> bool {
        self.errors_reported = self.errors_reported.wrapping_add(1);
        self.errors.push(error, false)
    }

    /// Says on the error ring that list `list` (one of [`short`]'s) was cut short by `count` entries this frame:
    /// one record, `severity` [`short::SEVERITY`], `code` `Status::BadArgument` (the frame's capacities count less than
    /// its rows ask to be drawn), `text_id` [`short::TEXT`]` + list`, `arg` the count. **Said once** a World
    /// ([`Results::forget_said`]): a count that is not more than the list was said to be short of says nothing, so a
    /// list short every frame fills no ring. Allocates nothing.
    pub fn push_short(&mut self, list: u32, count: u32) {
        let said = &mut self.short_said[list as usize];
        if count <= *said {
            return;
        }
        *said = count;
        self.push_error(&Error {
            severity: short::SEVERITY,
            code: Status::BadArgument as u16,
            text_id: short::TEXT + list,
            arg: count,
        });
    }

    /// The host's World went (`errors_forget`, class A0): what is said once is said again for the next one, a list cut
    /// short ([`Results::push_short`]) and what the device refused, by name ([`Results::push_refused`]: a material's
    /// row is another's then), and what a stage or a pass keeps a memo of beside this ([`SaidIn`]). The refusals'
    /// `text_id`s start again, so the host has read the ring first. The records and the counts stay.
    pub fn forget_said(&mut self) {
        self.short_said = [0; short::LISTS];
        self.names = Default::default();
        self.world = self.world.wrapping_add(1);
    }

    /// The bytes the rings hold.
    pub fn bytes(&self) -> usize {
        self.results.bytes() + self.errors.bytes()
    }
}

/// Makes the rings on the first call; they do not grow.
pub fn reserve(state: &mut Results, _capacities: &Capacities) -> Status {
    let status = state.results.reserve();
    if !status.is_ok() {
        return status;
    }
    state.errors.reserve()
}

/// `results_ptr` (class A0): the results ring's header (the `RingHeader` record), or null before the first
/// `frame_begin`. The address does not change once it is not null.
pub fn results_ptr(state: &mut Results) -> *mut u8 {
    state.results.header()
}

/// `results_ack` (class A0): the host has read `count` records of the results ring.
pub fn results_ack(state: &mut Results, count: u32) {
    state.results.ack(count);
}

/// `errors_ptr` (class A0): the error ring's header, or null before the first `frame_begin`.
pub fn errors_ptr(state: &mut Results) -> *mut u8 {
    state.errors.header()
}

/// `errors_ack` (class A0): the host has read `count` records of the error ring.
pub fn errors_ack(state: &mut Results, count: u32) {
    state.errors.ack(count);
}

/// `diagnostics` (class A0): the [`Diagnostics`] record into `out`. Returns the bytes written, 0 when `out` is too
/// short for the record.
///
/// - `stale_writes`: writes the host skipped (`table_stale`) and frees through stale handles;
/// - `create_refused`: `table_try_alloc` calls that found no reserved row;
/// - `log_overflows`: logs that overflowed, a table a frame;
/// - `memory_bytes`: the bytes the tables, logs, handle lists and rings hold (a stage's scratch and the frame arena
///   are not in it);
/// - `grow_count`: how many times one of those blocks was made or grew;
/// - `rows_live`, by table id: the live rows of the row tables (1 to 5, the light table 14 and the probe table 15);
///   for the others the rows the last frame used (views, passes and cascades from the frame's settings, the view
///   inputs `view_count × vis_slots`, the lists from the plan summary);
/// - `pipelines_pending`, `pipelines_done`, `pipelines_failed`: the pipelines being made, made and refused. The
///   core frame's own, the pipeline manager's as they stand ([`crate::pipeline::Pipelines::stats`]: a key is pending
///   from the call that asks for it; the review's K45), added to the hybrid frame's cascade cache's, as
///   `pipeline_stats` gives them (the cascade pass's pipelines, as the last `execute` or `execute_seam` found them;
///   layout revision 6, task B1). A frame is of one kind, so one of the two is empty;
/// - `results_lost`, `errors_lost`: each ring's `lost`;
/// - `errors_reported` (layout revision 12): every error [`Results::push_error`] was given since the core started,
///   kept in the ring or lost;
/// - `packets_dropped` (layout revision 6, task B17): packets `packet_apply` refused whole, and two for each
///   `packet_merge` that could not be made (`scene::packet`'s doc says exactly when);
/// - `packets_merged` (layout revision 6, task B17): unread packets `packet_merge` folded into a later one;
/// - `shaders_made` (layout revision 7's word, filled from revision 9): the shader modules the pipeline manager made
///   since start ([`crate::pipeline::Pipelines::shaders_made`]: the core frame's passes; the hybrid frame's cascade
///   pass makes its own, not counted);
/// - `gpu_culled_instances` (layout revision 11's word, filled by task F25b): the instances the GPU instance cull's
///   kernel left out, every culled view summed, as last read back ([`crate::instance_cull::counted`]: a frame or
///   more late); 0 before the first answer and after a frame the GPU culled nothing in;
/// - `indirect_draws` (layout revision 11's word, filled by task F25b): the indirect draws the last frame's passes
///   recorded, whichever kind made them (`passes::Drawn::indirect_calls`: the cull's, the clusters', the crowds');
///   0 for a frame the core did not draw the passes of;
/// - `cluster_shadow_instances`, `cluster_shadow_layers` (layout revision 15's names for `reserved_kinds`' words 0 and
///   1; ruling R141, task D8b4): the cluster instances drawn into cascades, every shadow view summed, as last read
///   back, and the cascade layers the clusters drew into in the last frame ([`crate::clusters::shadow_counted`]);
///   both 0 for a frame with no cluster shadow view;
/// - `meshes_held`, `textures_live` (layout revision 14's names for what were words 2 and 3 of `reserved_kinds`;
///   the review's K63): the meshes the core holds anything for (`mesh_alloc`'s that `mesh_free` has not given back:
///   `passes::PassesState::meshes_held`) and the textures live (`texture_alloc`'s not freed:
///   `gpu::GpuContext::textures_live`): a host that frees what it loaded reads what it read before;
/// - `buffers_live` (layout revision 14): left 0 here. The host's buffers are the boundary's, which writes the word
///   after this call (`render-wasm`'s `diagnostics`);
/// - `skinned_vertices` (layout revision 11's word, filled by task D14b): the vertices the last frame's skin kernel
///   deformed, those of the instances a view or a shadow map drew (`passes::kinds::Skin::skinned_in`); 0 for a frame
///   the kernel did not run in;
/// - `terrain_patches`, `terrain_tiles` (layout revision 11's words, filled by task D17a): the patches of the
///   cameras' list the last frame drew and the terrains with one (`terrain::plan::Plan::drawn`); 0 for a frame the
///   terrain's pass did not run in (no terrain, or the core did not draw the passes);
/// - `rows_live_high`, by table id less 16: the live rows of the fog volume table (16); 0 for the overlay's two lists
///   (17 and 18), whose filled rows the layout gives the core no count of;
/// - `rows_live_top` (layout revision 15), by table id less 32: the live rows of the decal table (32);
/// - `environment_settled` (layout revision 15): the version of the last environment image that a frame was lit by, or
///   that the device refused for good (`passes::environment`);
/// - `probe_capture` (layout revision 15): how far the reflection probe's picture is that the core last worked on
///   (`passes::captures`).
pub fn diagnostics(core: &mut Core, out: &mut [u8]) -> u32 {
    let gpu_culled_instances = crate::instance_cull::counted(core).culled;
    let cluster_shadows = crate::clusters::shadow_counted(core);
    let counts = scene::counts(&core.scene);
    let packets = scene::packet::counts(&core.scene);
    let frame = &core.frame;
    let (settings, summary) = (&frame.settings, &frame.summary);
    // the row tables' live handles, by id: 0 to 15 in `rows_live`, 16 to 31 in `rows_live_high`, then `rows_live_top`
    let [mut rows_live, mut rows_live_high, mut rows_live_top] = [[0u32; 16]; 3];
    for (id, &live) in counts.live.iter().enumerate() {
        match id {
            0..=15 => rows_live[id] = live,
            16..=31 => rows_live_high[id - 16] = live,
            _ => rows_live_top[id - 32] = live,
        }
    }
    rows_live[6] = u32::from(settings.view_count).saturating_mul(frame.capacities.vis_slots);
    rows_live[7] = u32::from(settings.view_count);
    rows_live[8] = u32::from(settings.pass_count);
    rows_live[9] = u32::from(settings.cascade_count);
    rows_live[10] = summary.range_count;
    rows_live[11] = summary.caster_count;
    rows_live[12] = summary.moved_count;
    rows_live[13] = summary.instance_count;
    let rings = &frame.results;
    let made = u32::from(!rings.results.block.is_null()) + u32::from(!rings.errors.block.is_null());
    // SAFETY: `pipeline_stats` answers the address of the pass state's three counters, which `core.passes` owns and
    // nothing writes while this reads them.
    let cascade = unsafe {
        passes::pipeline_stats(&mut core.passes)
            .cast::<[u32; 3]>()
            .read()
    };
    // The review's K45: the core frame's own pipelines (the manager's) with the hybrid frame's cascade cache. A frame
    // is one or the other, so one of the two is empty; a core that ran both kinds of frame has made both.
    let managed = *core.pipeline.pipelines.stats();
    let [pipelines_pending, pipelines_done, pipelines_failed] =
        [0, 1, 2].map(|at| cascade[at].saturating_add(managed[at]));
    let record = Diagnostics {
        stale_writes: counts.stale_writes,
        create_refused: counts.create_refused,
        log_overflows: counts.log_overflows,
        memory_bytes: u32::try_from(counts.bytes + rings.bytes()).unwrap_or(u32::MAX),
        grow_count: counts.grow_count + made,
        rows_live,
        rows_live_high,
        rows_live_top,
        pipelines_pending,
        pipelines_done,
        pipelines_failed,
        results_lost: rings.results.lost,
        errors_lost: rings.errors.lost,
        // layout revision 12: every error reported since start, in the ring or lost
        errors_reported: rings.errors_reported,
        packets_dropped: packets.dropped,
        packets_merged: packets.merged,
        // The hand-overs since `frame_begin` and the rows the last group call left to the host (C2, R63).
        seams_last_frame: frame.masks.seams(),
        group_passes_left_last_frame: frame.masks.left(),
        // layout revision 7's word, filled from revision 9: the modules the pipeline manager made since start
        shaders_made: core.pipeline.pipelines.shaders_made(),
        // layout revision 11's words, filled by task F25b: the instance cull's last count read back, and the indirect
        // draws of the last frame
        gpu_culled_instances,
        indirect_draws: rings.indirect_draws,
        // R141, task D8b4: the clusters' shadow counters, named by layout revision 15 (`clusters::shadow_counted`)
        cluster_shadow_instances: cluster_shadows[0],
        cluster_shadow_layers: cluster_shadows[1],
        // the review's K63, named by layout revision 14: what the core holds for the host, the meshes allocated and
        // not freed and the textures live. (`buffers_live` is the boundary's to write: `render-wasm`'s `diagnostics`.)
        meshes_held: core.passes.meshes_held(),
        textures_live: core.gpu.context.textures_live(),
        environment_settled: core.passes.environment_settled(),
        probe_capture: core.passes.probe_capture(),
        // (task D14b, K43) the vertices the last frame's skin kernel deformed: those of the instances it drew
        skinned_vertices: passes::kinds::Skin::skinned_in(core),
        // layout revision 11's words, filled by task D17a (the review's K37): what the last frame drew of the
        // terrains; 0 for a frame the terrain's pass did not run in
        terrain_patches: if rings.terrain.0 == settings.frame { rings.terrain.1 } else { 0 },
        terrain_tiles: if rings.terrain.0 == settings.frame { rings.terrain.2 } else { 0 },
        ..Diagnostics::default()
    };
    match record.encode_into(out) {
        Ok(()) => Diagnostics::STRIDE,
        Err(_) => 0,
    }
}
