//! The hybrid frame's lists and cull are what they were before the core frame's lists (task C7b's lists half): with
//! `frame_flags::CORE_FRAME` clear, everything batching and the cull publish is the same, bit for bit, as at the
//! commit before the core frame's lists were added (`c68c8dc3d`), over a seeded scene and a script of frames that
//! takes every path of the two stages: a walk, lists made from last frame's, a frame with nothing new, a frame read
//! whole, rows freed, and each hybrid switch that decides whether the views are listed and whether the cull runs.
//! A pass row of kind 7 (`PASS_KIND_GEOMETRY`) on a hybrid frame lists nothing, as it did.
//!
//! What is compared, frame by frame, as one FNV-1a digest of the bits: the plan's range and instance counts, every
//! row of table 10 the plan counts, every entry of each instance stream it counts, each pass's span, what batching
//! says it wrote (`BatchOut::writes`, the runs of `BatchOut::written`, the left-out counts), the cull's `CullOut`
//! and every row's `vis_mask` and `world_bounds`. The digests were recorded at `c68c8dc3d`, with the SIMD backend
//! and the scalar one alike (the two stages' outputs are the same bits on both: `cull/mod.rs`, `batch/mod.rs`):
//!
//! ```text
//! cargo test --manifest-path native/render/Cargo.toml -p render-core --test batch_hybrid_frame
//! cargo test --manifest-path native/render/Cargo.toml -p render-core --test batch_hybrid_frame --features myco-simd/scalar
//! ```

mod batch_host;

use batch_host::seeded::Seeded;
use batch_host::{common, Input};
use render_abi::tables::pass_kind;
use render_abi::{Drawable, View};
use render_core::batch::Stream;
use render_core::{frame_flags, Status};

const ROWS: u32 = 400;
const VIEW_PASSES: usize = 3;
/// The view table's id.
const VIEWS: u32 = 7;

/// FNV-1a, 64 bits.
struct Digest(u64);

impl Digest {
    fn new() -> Digest {
        Digest(0xcbf2_9ce4_8422_2325)
    }

    fn bytes(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.0 ^= u64::from(byte);
            self.0 = self.0.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }

    fn u32(&mut self, value: u32) {
        self.bytes(&value.to_le_bytes());
    }

    fn f32s(&mut self, values: &[f32]) {
        for value in values {
            self.u32(value.to_bits());
        }
    }
}

/// Planes that keep every point with `lo <= x <= hi`, and four that keep everything.
fn slab_x(lo: f32, hi: f32) -> [f32; 24] {
    let mut planes = [0.0; 24];
    planes[..4].copy_from_slice(&[1.0, 0.0, 0.0, -lo]);
    planes[4..8].copy_from_slice(&[-1.0, 0.0, 0.0, hi]);
    for plane in planes[8..].as_chunks_mut::<4>().0 {
        plane.copy_from_slice(&[0.0, 0.0, 0.0, 1.0]);
    }
    planes
}

/// Each view's planes: a slab of x a view (the seeded rows are points in 0..100).
fn write_views(seeded: &mut Seeded) {
    for view in 0..VIEW_PASSES {
        let lo = view as f32 * 25.0;
        let at =
            common::cell::<[f32; 24]>(&mut seeded.host.core, VIEWS, View::planes.index(), view);
        // SAFETY: `cell` checked the row.
        unsafe { at.write(slab_x(lo, lo + 50.0)) };
    }
}

/// Everything the last plan published of batching and the cull, as one digest.
fn digest(seeded: &mut Seeded) -> u64 {
    let mut digest = Digest::new();
    let host = &mut seeded.host;
    let summary = host.core.frame.summary;
    digest.u32(summary.range_count);
    digest.u32(summary.instance_count);
    for range in host.ranges() {
        digest.u32(u32::from(range.pass) | u32::from(range.flags) << 16);
        digest.u32(range.batch);
        digest.u32(range.first);
        digest.u32(range.count);
    }
    for at in 0..summary.instance_count {
        digest.f32s(&host.inst_world(at));
        digest.f32s(&host.inst_prev(at));
        digest.u32(host.inst_row(at));
        digest.u32(host.inst_fade(at).to_bits());
        digest.f32s(&host.inst_st(at));
        digest.u32(host.inst_from(at));
        digest.u32(host.inst_run(at));
    }
    let batch = host.core.frame.batch;
    for span in batch.spans() {
        digest.u32(span.first_range);
        digest.u32(span.ranges);
        digest.u32(span.first_instance);
        digest.u32(span.instances);
    }
    digest.u32(batch.ranges);
    digest.u32(batch.instances);
    digest.u32(u32::from(batch.truncated));
    digest.u32(batch.ranges_left_out);
    digest.u32(batch.instances_left_out);
    let writes = batch.writes;
    digest.u32(writes.ranges);
    digest.u32(writes.written);
    digest.u32(writes.moved);
    digest.u32(writes.carried);
    digest.bytes(&writes.bytes.to_le_bytes());
    digest.u32(writes.asked);
    for stream in Stream::ALL {
        let runs = batch.written(stream);
        digest.u32(runs.len() as u32);
        for run in runs {
            digest.u32(run.first);
            digest.u32(run.count);
        }
    }
    let cull = host.core.frame.cull;
    digest.u32(cull.rows);
    digest.u32(cull.views);
    digest.u32(cull.live);
    digest.u32(cull.bounds_written);
    digest.u32(u32::from(cull.bounds_beyond_log));
    for row in 0..=ROWS as usize {
        let vis: u32 = common::read(&mut host.core, 1, Drawable::vis_mask.index(), row);
        let bounds: [f32; 8] = common::read(&mut host.core, 1, Drawable::world_bounds.index(), row);
        digest.u32(vis);
        digest.f32s(&bounds);
    }
    digest.0
}

/// The frames' hybrid flags, in order.
const FLAGS: [u32; 14] = [
    0,
    0,
    frame_flags::EXTRACTION,
    frame_flags::EXTRACTION,
    frame_flags::CASCADES,
    frame_flags::CASCADES | frame_flags::CASTER_FEED,
    frame_flags::CASCADES,
    frame_flags::EXTRACTION | frame_flags::CASTER_FEED | frame_flags::CASCADES,
    frame_flags::FULL_RESYNC,
    0,
    frame_flags::CASTER_FEED,
    frame_flags::CASCADES,
    0,
    0,
];

/// The digests at `c68c8dc3d`, by frame.
const RECORDED: [u64; 14] = [
    18427811184287414975,
    15540725238918142838,
    8261373252179082009,
    16863868775696018629,
    2412737772530428610,
    16334412847936874387,
    17045035778619923540,
    4000783975904391345,
    14468572891623172028,
    9539442776115501375,
    1489983866944218849,
    1001874018572278211,
    379608641787516008,
    405119668280792053,
];

#[test]
fn with_the_core_frame_flag_clear_the_lists_and_the_cull_publish_what_they_did() {
    let mut seeded = Seeded::new(1234, ROWS, 6, VIEW_PASSES);
    write_views(&mut seeded);
    let mut digests = Vec::new();
    for (frame, &flags) in FLAGS.iter().enumerate() {
        if frame > 0 {
            assert_eq!(seeded.host.begin_with(flags), Status::Ok, "frame {frame}");
            write_views(&mut seeded);
        } else {
            assert_eq!(flags, 0, "the first frame_begin was the host's");
        }
        match frame {
            // new inputs and moved rows: a walk
            1 | 5 | 9 => {
                seeded.new_inputs(0.3);
                seeded.move_rows(frame, 9);
            }
            // a few slots' inputs: lists made from last frame's
            2 | 6 | 10 => {
                for at in 0..8usize {
                    let (view, slot) = (at % VIEW_PASSES, at * 37 + frame);
                    let input = Input::at((at % 3) as u8).hidden((at % 2) as u8);
                    seeded.inputs[view][slot] = input;
                    seeded.host.input(view, slot as u32, input);
                }
                seeded.move_rows(frame + 1, 97);
            }
            // a few rows freed
            4 => {
                for spec in seeded.specs.drain(..3) {
                    seeded.host.free(spec.handle);
                }
            }
            // view pass 1 becomes a geometry pass (kind 7), which a hybrid frame does not list
            11 => {
                let spec = seeded.passes[1];
                seeded.host.pass(
                    1,
                    pass_kind::GEOMETRY,
                    spec.flags,
                    spec.view as u16,
                    spec.layers,
                );
                seeded.new_inputs(0.1);
            }
            // and back
            13 => {
                let spec = seeded.passes[1];
                seeded
                    .host
                    .pass(1, spec.kind, spec.flags, spec.view as u16, spec.layers);
            }
            // nothing new
            _ => {}
        }
        seeded.host.plan();
        if frame == 12 {
            // the geometry pass row lists nothing on a hybrid frame
            let span = seeded.host.core.frame.batch.spans()[1];
            assert_eq!(
                (span.ranges, span.instances),
                (0, 0),
                "a kind 7 pass row on a hybrid frame"
            );
        }
        digests.push(digest(&mut seeded));
    }
    assert_eq!(
        digests, RECORDED,
        "the hybrid frame's published lists and cull, by frame (recorded at c68c8dc3d)"
    );
}
