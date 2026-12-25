//! The light lists' glue (task B9: light lists, cluster grid, fog values, probe lookup; `render_core::lights`; task
//! B24: the page's reader).
//!
//! The host writes the light, probe and fog volume tables (14 to 16) through `table_column_ptr`, `table_try_alloc` and
//! `log_ptr` like the first five, and reads the core's lists (`render_core::lights::LightsOut`) through `lights_block`:
//! the page fills Babylon's clustered light buffers from them while `extraction` is on (`clusteredLightCulling.ts`),
//! and the core's own passes read them in stage (c).
//!
//! **The stage's switch is `FrameSettings.flags`' `LIGHTS`** (layout revision 7): `render_core::frame` turns the
//! stage on and off from it. While it is off every column is empty and the counts are zero.

use render_abi::tables::lights_block as block;
use render_core::address;
use render_core::lights::LightsOut;
use render_core::published::Published;

use crate::{with, Status};

/// The `u32` words `LIGHTS_BLOCK_COUNTS` writes.
const COUNT_WORDS: usize = 8;

/// `lights_block(which, out_ptr) -> u32` (A0; layout revision 7): writes one block of the light lists at `out_ptr`:
/// `LIGHTS_BLOCK_COUNTS` eight `u32` (views, the main light, the grid's x, y and z, lights listed, cluster entries
/// dropped, 0), any other `LIGHTS_BLOCK_*` two `u32`, the address and the entry count of one column of `LightsOut`
/// (`docs/plans/2026-12-render-core-stages-rev7.md` section 2). An empty column is address 0 and count 0. Returns a
/// status: `BadArgument` for another `which` or a null `out_ptr`, and nothing is written then.
///
/// What it names holds from the `plan` that published it until the next `frame_begin`; before the first `plan`, and
/// while the stage is off, every column is empty.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn lights_block(which: u32, out_ptr: u32) -> u32 {
    with(Status::NotInitialised, |i| {
        if out_ptr == 0 {
            return Status::BadArgument;
        }
        let Some((words, n)) = encode(&i.core.frame.lights, which) else {
            return Status::BadArgument;
        };
        // SAFETY: the boundary's contract (`crate::bytes`): `out_ptr` names `n` words the host gave for the call.
        let out = unsafe { crate::bytes_mut(out_ptr, (n * 4) as u32) };
        for (chunk, word) in out.chunks_exact_mut(4).zip(&words[..n]) {
            chunk.copy_from_slice(&word.to_le_bytes());
        }
        Status::Ok
    })
    .code()
}

/// `which`'s words of `lights` (see [`lights_block`]) and how many of them are the block's; `None` for another
/// `which`.
fn encode(lights: &LightsOut, which: u32) -> Option<([u32; COUNT_WORDS], usize)> {
    let mut words = [0u32; COUNT_WORDS];
    let n = if which == block::COUNTS {
        words = [
            lights.views,
            lights.main,
            lights.grid[0],
            lights.grid[1],
            lights.grid[2],
            lights.listed,
            lights.cluster_dropped,
            0,
        ];
        COUNT_WORDS
    } else {
        let [at, count] = match which {
            block::LIGHT_FIRST => column(&lights.light_first),
            block::LIGHTS => column(&lights.lights),
            block::CLUSTERED => column(&lights.clustered),
            block::SLICES => column(&lights.slices),
            block::SLICE_RANGES => column(&lights.slice_ranges),
            block::CLUSTER_RANGES => column(&lights.cluster_ranges),
            block::CLUSTER_LIGHTS => column(&lights.cluster_lights),
            block::FOG_FIRST => column(&lights.fog_first),
            block::FOG_VOLUMES => column(&lights.fog_volumes),
            block::PROBE_OF => column(&lights.probe_of),
            block::PROBE_BLEND => column(&lights.probe_blend),
            block::PROBE_WEIGHT => column(&lights.probe_weight),
            _ => return None,
        };
        words[0] = at;
        words[1] = count;
        2
    };
    Some((words, n))
}

/// A published column's address and entry count; `[0, 0]` for an empty one.
fn column<T>(values: &Published<T>) -> [u32; 2] {
    if values.is_empty() {
        return [0, 0];
    }
    // SAFETY: read inside the export, between the plan that published it and the next frame_begin (the frame keeps
    // what the stage published until then; a frame that was refused or skipped publishes the default, empty).
    let slice = unsafe { values.get() };
    [address(slice.as_ptr()), values.len()]
}

#[cfg(test)]
mod tests {
    use render_abi::frame_flags;
    use render_abi::tables::{light_flags, light_kind};
    use render_abi::{Light, View};
    use render_core::{frame, scene, Capacities, FrameSettings};

    use super::*;

    const LIGHT: u32 = 14;
    const VIEW: u32 = 7;

    /// The words the export writes for `which` from the instance's frame, past the block's own zero. (A host test
    /// cannot hand the export an address: the host's pointers are wider than the module's.)
    fn block_of(which: u32) -> [u32; COUNT_WORDS] {
        with(None, |i| encode(&i.core.frame.lights, which))
            .map(|(mut words, n)| {
                words[n..].fill(0);
                words
            })
            .expect("a block")
    }

    /// Writes `value` into row `row` of `table`'s column `column`.
    fn put<T: Copy>(table: u32, column: usize, row: usize, value: T) {
        with((), |i| {
            let at = scene::column_ptr(&mut i.core.scene, table, column as u32).cast::<T>();
            assert!(!at.is_null(), "table {table} column {column}");
            // SAFETY: the column holds the frame's capacity of rows, more than `row`.
            unsafe { at.add(row).write(value) };
        });
    }

    /// A left-handed camera at the origin looking down +z: near 0.1, far 100, a 90 degree cone.
    fn view_row() {
        let view: [f32; 16] = [
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
        ];
        let projection: [f32; 16] = [
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.001, 1., 0., 0., -0.1001, 0.,
        ];
        let s = core::f32::consts::FRAC_1_SQRT_2;
        let planes: [f32; 24] = [
            0., 0., 1., -0.1, 0., 0., -1., 100., s, 0., s, 0., -s, 0., s, 0., 0., s, s, 0., 0., -s,
            s, 0.,
        ];
        put(VIEW, View::near.index(), 0, 0.1f32);
        put(VIEW, View::far.index(), 0, 100f32);
        put(VIEW, View::view_matrix.index(), 0, view);
        put(VIEW, View::projection.index(), 0, projection);
        put(VIEW, View::planes.index(), 0, planes);
    }

    /// Light row `row`: a live, enabled point light at `p` reaching `range`.
    fn light_row(row: usize, p: [f32; 3], range: f32) {
        put(
            LIGHT,
            Light::flags.index(),
            row,
            light_flags::LIVE | light_flags::ENABLED,
        );
        put(LIGHT, Light::kind.index(), row, light_kind::POINT);
        put(
            LIGHT,
            Light::position_range.index(),
            row,
            [p[0], p[1], p[2], range],
        );
        put(LIGHT, Light::layer_mask.index(), row, u32::MAX);
    }

    fn begin(flags: u32) -> Status {
        let capacities = Capacities {
            views: 1,
            lights: 8,
            vis_slots: 4,
            log_rows: 64,
            ..Capacities::default()
        };
        let settings = FrameSettings {
            frame: 1,
            flags,
            view_count: 1,
            ..FrameSettings::default()
        };
        with(Status::NotInitialised, |i| {
            frame::frame_begin(&mut i.core, &capacities, &settings)
        })
    }

    #[test]
    fn each_block_names_the_column_the_frame_published_and_the_counts_are_its_own() {
        assert_eq!(
            lights_block(block::COUNTS, 4),
            Status::NotInitialised.code(),
            "no core"
        );
        assert_eq!(crate::core_init(0, 0), Status::Ok.code());

        // Before any plan: every column empty, every count 0.
        assert_eq!(block_of(block::COUNTS), [0; COUNT_WORDS]);
        assert_eq!(block_of(block::LIGHTS), [0; COUNT_WORDS]);

        assert_eq!(begin(frame_flags::LIGHTS), Status::Ok);
        with((), |i| {
            for _ in 0..3 {
                assert_ne!(scene::try_alloc(&mut i.core.scene, LIGHT), 0);
            }
        });
        view_row();
        light_row(1, [0., 0., 10.], 2.);
        light_row(2, [0., 0., -10.], 2.); // behind the camera
        light_row(3, [1., 0., 5.], 1.);
        with((), |i| {
            frame::plan(&mut i.core);
        });

        let lights = with(LightsOut::default(), |i| i.core.frame.lights);
        assert_eq!(lights.views, 1);
        assert_eq!(
            block_of(block::COUNTS),
            [1, lights.main, 64, 64, 16, 2, lights.cluster_dropped, 0],
            "one view, two lights reach it"
        );

        let cases: [(u32, [u32; 2]); 12] = [
            (block::LIGHT_FIRST, column(&lights.light_first)),
            (block::LIGHTS, column(&lights.lights)),
            (block::CLUSTERED, column(&lights.clustered)),
            (block::SLICES, column(&lights.slices)),
            (block::SLICE_RANGES, column(&lights.slice_ranges)),
            (block::CLUSTER_RANGES, column(&lights.cluster_ranges)),
            (block::CLUSTER_LIGHTS, column(&lights.cluster_lights)),
            (block::FOG_FIRST, column(&lights.fog_first)),
            (block::FOG_VOLUMES, column(&lights.fog_volumes)),
            (block::PROBE_OF, column(&lights.probe_of)),
            (block::PROBE_BLEND, column(&lights.probe_blend)),
            (block::PROBE_WEIGHT, column(&lights.probe_weight)),
        ];
        for (which, [at, count]) in cases {
            let words = with(None, |i| encode(&i.core.frame.lights, which)).expect("a block");
            assert_eq!(words.1, 2, "which {which}: two words");
            assert_eq!(words.0[..2], [at, count], "which {which}");
        }
        assert_eq!(column(&lights.lights)[1], 2);
        assert_ne!(
            column(&lights.lights)[0],
            0,
            "a listed column has an address"
        );
        // SAFETY: read before the next frame_begin.
        assert_eq!(
            unsafe { lights.lights.get() },
            [3, 1],
            "the view's list, nearest first"
        );
        assert_eq!(unsafe { lights.clustered.get() }, [2]);
        assert_eq!(
            column(&lights.fog_volumes),
            [0, 0],
            "an empty column is address 0"
        );

        // Another `which` or no address: refused before anything is written.
        assert_eq!(lights_block(13, 4), Status::BadArgument.code());
        assert_eq!(lights_block(block::COUNTS, 0), Status::BadArgument.code());
        assert!(with(None, |i| encode(&i.core.frame.lights, 13)).is_none());

        // The stage turned off: the next frame publishes nothing.
        assert_eq!(begin(0), Status::Ok);
        with((), |i| {
            frame::plan(&mut i.core);
        });
        assert_eq!(block_of(block::COUNTS), [0; COUNT_WORDS]);
        assert_eq!(block_of(block::LIGHTS), [0; COUNT_WORDS]);
        crate::core_dispose();
    }
}
