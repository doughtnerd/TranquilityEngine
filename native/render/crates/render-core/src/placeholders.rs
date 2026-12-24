//! Placeholder records of the boundary, local to `render-core` so the skeleton compiles before `render-abi` has them.
//!
//! // replaced by render-abi's generated types in P2
//!
//! The fields and their order are `proof-layouts.md`'s (sections 2.8 and 3.1), so code written against these names
//! keeps compiling when the generated types take their place. The **byte layout here is not the final one**: fields
//! sit in declaration order, little-endian, each aligned to its own size, with no record header. Only this file reads
//! or writes it.

/// `Capacities` (proof-layouts.md section 2.8): how many rows of each kind the frame may hold. `frame_begin` grows
/// the tables, the frame arena and `plan`'s scratch to at least these.
// replaced by render-abi's generated types in P2
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(C)]
pub struct Capacities {
    pub drawables: u32,
    pub batches: u32,
    pub meshes: u32,
    pub submeshes: u32,
    pub materials: u32,
    pub views: u32,
    pub passes: u32,
    pub cascades: u32,
    pub vis_slots: u32,
    pub instances: u32,
    pub ranges: u32,
    pub casters: u32,
    pub arena_bytes: u32,
    pub log_rows: u32,
    pub reserved: [u32; 2],
}

impl Capacities {
    /// The record's size.
    pub const BYTES: usize = 64;

    /// Reads the record from its bytes, or `None` when there are too few.
    pub fn read(bytes: &[u8]) -> Option<Capacities> {
        let bytes = bytes.get(..Self::BYTES)?;
        let at = |i: usize| u32_at(bytes, i * 4);
        Some(Capacities {
            drawables: at(0),
            batches: at(1),
            meshes: at(2),
            submeshes: at(3),
            materials: at(4),
            views: at(5),
            passes: at(6),
            cascades: at(7),
            vis_slots: at(8),
            instances: at(9),
            ranges: at(10),
            casters: at(11),
            arena_bytes: at(12),
            log_rows: at(13),
            reserved: [at(14), at(15)],
        })
    }
}

/// Bits of [`FrameSettings::flags`].
pub mod frame_flags {
    /// Treat every live row as written (recovery after a new instance).
    pub const FULL_RESYNC: u32 = 1 << 0;
    /// `Graphics.renderCore.extraction` (ADR 0829).
    pub const EXTRACTION: u32 = 1 << 1;
    /// `Graphics.renderCore.casterFeed`.
    pub const CASTER_FEED: u32 = 1 << 2;
    /// `Graphics.renderCore.cascades`.
    pub const CASCADES: u32 = 1 << 3;
}

/// `FrameSettings` (proof-layouts.md section 2.8): written once a frame, latched by `frame_begin`.
// replaced by render-abi's generated types in P2
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct FrameSettings {
    pub frame: u32,
    /// Bits of [`frame_flags`].
    pub flags: u32,
    pub dt: f32,
    /// Rows written this frame.
    pub view_count: u16,
    pub pass_count: u16,
    pub cascade_count: u16,
    pub time: f64,
    /// The writer has already subtracted it; the core keeps it for queries.
    pub render_origin: [f64; 3],
    /// How many frames a moved caster stays "moving".
    pub settle_frames: u16,
}

impl FrameSettings {
    /// The record's size; what follows the fields is reserved.
    pub const BYTES: usize = 512;

    /// Reads the record from its bytes, or `None` when there are too few.
    pub fn read(bytes: &[u8]) -> Option<FrameSettings> {
        let bytes = bytes.get(..Self::BYTES)?;
        Some(FrameSettings {
            frame: u32_at(bytes, 0),
            flags: u32_at(bytes, 4),
            dt: f32::from_bits(u32_at(bytes, 8)),
            view_count: u16_at(bytes, 12),
            pass_count: u16_at(bytes, 14),
            cascade_count: u16_at(bytes, 16),
            time: f64_at(bytes, 24),
            render_origin: [f64_at(bytes, 32), f64_at(bytes, 40), f64_at(bytes, 48)],
            settle_frames: u16_at(bytes, 56),
        })
    }
}

/// Bits of [`PlanSummary::flags`].
pub mod plan_flags {
    /// A reserve of this frame's `frame_begin` was refused; the lists hold what fitted.
    pub const MEMORY_REFUSED: u32 = 1 << 0;
    /// This plan treated every live row as written, as [`super::frame_flags::FULL_RESYNC`] asked.
    pub const FULL_RESYNC_DONE: u32 = 1 << 1;
}

/// `PlanSummary` (proof-layouts.md section 3.1): what `plan()` writes for the host, which reads it at the address
/// `plan()` returns. The counts, then the addresses of the lists and streams (see [`crate::address`]), then the stage
/// timers. 24 `u32`, 96 bytes.
// replaced by render-abi's generated types in P2
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(C)]
pub struct PlanSummary {
    pub frame: u32,
    /// Bits of [`plan_flags`].
    pub flags: u32,
    pub view_count: u32,
    pub pass_count: u32,
    pub range_count: u32,
    pub instance_count: u32,
    pub caster_count: u32,
    pub moved_count: u32,
    pub draw_calls: u32,
    pub triangles: u32,
    pub ranges_ptr: u32,
    pub inst_world_ptr: u32,
    pub inst_prev_ptr: u32,
    pub inst_fade_ptr: u32,
    pub inst_st_ptr: u32,
    pub inst_row_ptr: u32,
    pub casters_ptr: u32,
    pub moved_ptr: u32,
    /// Microseconds of each [`crate::Stage`], by its index.
    pub stage_us: [u32; 6],
}

fn u16_at(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

fn f64_at(bytes: &[u8], at: usize) -> f64 {
    let mut raw = [0u8; 8];
    raw.copy_from_slice(&bytes[at..at + 8]);
    f64::from_le_bytes(raw)
}
