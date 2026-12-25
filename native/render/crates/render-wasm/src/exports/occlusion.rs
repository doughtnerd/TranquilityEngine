//! The occlusion stage's glue (task B5's inputs and B6a's reader; layout revision 7,
//! `docs/plans/2026-12-render-core-stages-rev7.md` section 2; task B25 wrote the bodies).
//!
//! - `occlusion_geometry` and `occlusion_occluder` decode an `OccluderGeometry` or `Occluder` record at `desc_ptr`,
//!   make slices of the arrays it names (addresses in this module's memory, read only during the call) and hand them
//!   to `render_core::occlusion::set_geometry` / `set_occluder`, which copy them into the stage's own store. The page
//!   writes the record and its arrays into the frame arena (`core/Occluders.ts`).
//! - `occlusion_block` writes `OcclusionOut`'s six words for the page, which reads the `occluded` bit set in place.
//!
//! **The stage's switch is `FrameSettings.flags`' `OCCLUSION`** (`render_core::frame` turns the stage on and off from
//! it). The store is kept whether the stage is on or off, so a page may declare its occluders before it first asks.

use render_abi::{Occluder, OccluderGeometry, WireRecord};
use render_core::address;
use render_core::occlusion::{self, OcclusionOut};

use crate::{with, Status};

/// The `u32` words `occlusion_block` writes.
pub(crate) const BLOCK_WORDS: usize = 6;

/// The element counts of the four arrays an `OccluderGeometry` names: positions (3 a vertex), indices (3 a triangle),
/// errors (1 a triangle), neighbours (3 a triangle); none when a count overflows what the module can address.
fn geometry_counts(desc: &OccluderGeometry) -> Option<[usize; 4]> {
    let positions = desc.vertex_count.checked_mul(3)?;
    let corners = desc.triangle_count.checked_mul(3)?;
    // each array's bytes must be addressable in a 32-bit memory
    positions.checked_mul(4)?;
    corners.checked_mul(4)?;
    Some([
        positions as usize,
        corners as usize,
        desc.triangle_count as usize,
        corners as usize,
    ])
}

/// The `n` values of `T` at address `ptr` of this module's memory: empty for `n` 0, none for a null or misaligned
/// address with values.
///
/// # Safety
/// The boundary's contract (`crate::bytes`): the host passes addresses of memory it wrote for the call, `n` values
/// long, and nothing writes them while the slice lives (it does not outlive the export).
unsafe fn values<'a, T>(ptr: u32, n: usize) -> Option<&'a [T]> {
    if n == 0 {
        return Some(&[]);
    }
    let at = ptr as usize;
    if at == 0 || at % core::mem::align_of::<T>() != 0 {
        return None;
    }
    // SAFETY: the caller's; aligned and non-null, checked above.
    Some(unsafe { core::slice::from_raw_parts(at as *const T, n) })
}

/// `occlusion_geometry(id, desc_ptr) -> u32` (A1): declares (or replaces) occluder geometry `id` (1 and up) from the
/// `OccluderGeometry` record at `desc_ptr`: model-space positions, the triangles' indices, each triangle's error (a
/// share of `diagonal`, before doubling) and edge neighbours. The arrays are copied; they need not outlive the call.
/// Returns a status: `NotInitialised` without a core; `BadArgument` for bytes that are not the record, an array at a
/// null or misaligned address, and what `set_geometry` refuses (id 0, an index past the positions); `MemoryRefused`
/// when the store cannot grow.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn occlusion_geometry(id: u32, desc_ptr: u32) -> u32 {
    with(Status::NotInitialised, |i| {
        // SAFETY: the boundary's contract (`crate::bytes`): `desc_ptr` names the record the host wrote for the call.
        let Ok(desc) =
            OccluderGeometry::decode(unsafe { crate::bytes(desc_ptr, OccluderGeometry::STRIDE) })
        else {
            return Status::BadArgument;
        };
        let Some([p, c, t, n]) = geometry_counts(&desc) else {
            return Status::BadArgument;
        };
        // SAFETY: as above, for each array the record names, `count` values long.
        let arrays = unsafe {
            (
                values::<f32>(desc.positions, p),
                values::<u32>(desc.indices, c),
                values::<f32>(desc.errors, t),
                values::<u32>(desc.neighbors, n),
            )
        };
        let (Some(positions), Some(indices), Some(errors), Some(neighbors)) = arrays else {
            return Status::BadArgument;
        };
        occlusion::set_geometry(
            &mut i.core.occlusion,
            id,
            positions,
            indices,
            errors,
            neighbors,
            desc.diagonal,
        )
    })
    .code()
}

/// `occlusion_occluder(id, desc_ptr) -> u32` (A1): declares (or replaces) occluder `id` (1 and up) from the `Occluder`
/// record at `desc_ptr`: the geometry ids of the renderer's meshes, the model-space box of every mesh it draws and
/// whether its material is opaque. A drawable names it in `Drawable.occluder`. Returns a status, as
/// `occlusion_geometry`'s.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn occlusion_occluder(id: u32, desc_ptr: u32) -> u32 {
    with(Status::NotInitialised, |i| {
        // SAFETY: the boundary's contract, as in `occlusion_geometry`.
        let Ok(desc) = Occluder::decode(unsafe { crate::bytes(desc_ptr, Occluder::STRIDE) }) else {
            return Status::BadArgument;
        };
        // SAFETY: as above.
        let Some(geometries) =
            (unsafe { values::<u32>(desc.geometries, desc.geometry_count as usize) })
        else {
            return Status::BadArgument;
        };
        occlusion::set_occluder(
            &mut i.core.occlusion,
            id,
            geometries,
            desc.local,
            desc.opaque != 0,
        )
    })
    .code()
}

/// `occlusion_block(out_ptr) -> u32` (A0): writes six `u32` at `out_ptr` (`OcclusionOut`): the views with a bit set,
/// the drawable rows a view's bits cover, the words a view takes, the address of the `occluded` bit set (`views ×
/// words` words, view-major: bit `row % 32` of word `view × words + row / 32` is drawable row `row` occluded in view
/// `view`; 0 when `views` is 0), the drawables tested and the drawables found occluded, summed over the views. Returns
/// a status: `NotInitialised` without a core, `BadArgument` for a null `out_ptr` (nothing written).
///
/// What it names holds from the `plan` that published it until the next `frame_begin`; before the first `plan`, while
/// the stage is off and on a frame that occluded in no view, `views` is 0 and no drawable is occluded.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn occlusion_block(out_ptr: u32) -> u32 {
    with(Status::NotInitialised, |i| {
        if out_ptr == 0 {
            return Status::BadArgument;
        }
        let words = encode(&i.core.frame.occlusion);
        // SAFETY: the boundary's contract (`crate::bytes`): `out_ptr` names six words the host gave for the call.
        let out = unsafe { crate::bytes_mut(out_ptr, (BLOCK_WORDS * 4) as u32) };
        for (chunk, word) in out.chunks_exact_mut(4).zip(&words) {
            chunk.copy_from_slice(&word.to_le_bytes());
        }
        Status::Ok
    })
    .code()
}

/// The six words of `occlusion_block` for `out`.
fn encode(out: &OcclusionOut) -> [u32; BLOCK_WORDS] {
    let bits = if out.views == 0 || out.occluded.is_empty() {
        0
    } else {
        // SAFETY: read inside the export, between the plan that published it and the next frame_begin (the frame
        // keeps what the stage published until then; a refused or skipped frame publishes the default, empty).
        address(unsafe { out.occluded.get() }.as_ptr())
    };
    [
        out.views,
        out.rows,
        out.words,
        bits,
        out.tested,
        out.occluded_count,
    ]
}

#[cfg(test)]
mod tests {
    use render_abi::{drawable_flags, frame_flags, Drawable, Mesh, View, ViewInputs, ViewParams};
    use render_core::{frame, scene, Capacities, FrameSettings};

    use super::*;

    const DRAWABLE: u32 = 1;
    const MESH: u32 = 3;
    const VIEW_INPUTS: u32 = 6;
    const VIEW: u32 = 7;
    const VIEW_PARAMS: u32 = 20;

    /// Writes `value` into row `row` of `table`'s column `column`.
    fn put<T: Copy>(table: u32, column: usize, row: usize, value: T) {
        with((), |i| {
            let at = scene::column_ptr(&mut i.core.scene, table, column as u32).cast::<T>();
            assert!(!at.is_null(), "table {table} column {column}");
            // SAFETY: the column holds the frame's capacity of rows, more than `row`.
            unsafe { at.add(row).write(value) };
        });
    }

    fn begin(frame: u32, flags: u32) -> Status {
        let capacities = Capacities {
            drawables: 8,
            meshes: 8,
            views: 1,
            vis_slots: 4,
            log_rows: 16,
            ..Capacities::default()
        };
        let settings = FrameSettings {
            frame,
            flags,
            view_count: 1,
            occlusion_buffer: 1,
            occluder_budget: 1000,
            occlusion_views: 1,
            ..FrameSettings::default()
        };
        with(Status::NotInitialised, |i| {
            frame::frame_begin(&mut i.core, &capacities, &settings)
        })
    }

    /// A drawn drawable with a mesh of its own (a unit box), at `t` scaled by `s`, in slot `slot`, occluding with
    /// occluder `occluder`. Returns its row.
    fn drawable(t: [f32; 3], s: [f32; 3], slot: u32, occluder: u32) -> usize {
        let (mesh, handle) = with((0, 0), |i| {
            (
                scene::try_alloc(&mut i.core.scene, MESH),
                scene::try_alloc(&mut i.core.scene, DRAWABLE),
            )
        });
        assert!(mesh != 0 && handle != 0);
        let (m, row) = ((mesh & 0xFFFFF) as usize, (handle & 0xFFFFF) as usize);
        put(
            MESH,
            Mesh::local_bounds.index(),
            m,
            [-0.5f32, -0.5, -0.5, 0.5, 0.5, 0.5],
        );
        put(
            DRAWABLE,
            Drawable::flags.index(),
            row,
            drawable_flags::LIVE | drawable_flags::VISIBLE,
        );
        put(DRAWABLE, Drawable::mesh.index(), row, mesh);
        put(DRAWABLE, Drawable::vis_slot.index(), row, slot);
        put(DRAWABLE, Drawable::occluder.index(), row, occluder);
        let mut world = [0f32; 16];
        world[0] = s[0];
        world[5] = s[1];
        world[10] = s[2];
        world[15] = 1.0;
        world[12..15].copy_from_slice(&t);
        put(DRAWABLE, Drawable::world.index(), row, world);
        mark(MESH, m, 1);
        mark(
            DRAWABLE,
            row,
            ((1u32 << Drawable::DESC.groups.len()) - 1) as u8,
        );
        row
    }

    /// Row `row` of `table` written in `groups`, as the page's writer marks it: the dirty byte, and the log once.
    fn mark(table: u32, row: usize, groups: u8) {
        with((), |i| {
            let dirty = scene::column_ptr(&mut i.core.scene, table, 0);
            let log = scene::log_ptr(&mut i.core.scene, table).cast::<u32>();
            assert!(!dirty.is_null() && !log.is_null(), "table {table}");
            // SAFETY: the row is inside the table, and the log holds `log_rows` (16) rows beside its count.
            unsafe {
                let old = dirty.add(row).read();
                dirty.add(row).write(old | groups);
                if old == 0 {
                    let count = log.read();
                    log.add(1 + count as usize).write(row as u32);
                    log.write(count + 1);
                }
            }
        });
    }

    /// View row 0: a camera at the origin looking down +z, a 90° cone, near 0.1, far 100, asking for occlusion; every
    /// slot drawn at level 0.
    fn view() {
        let (n, f) = (0.1f64, 100.0f64);
        let (a, b) = (f / (f - n), -f * n / (f - n));
        let m: [f32; 16] = [
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., a as f32, 1., 0., 0., b as f32, 0.,
        ];
        let s = core::f32::consts::FRAC_1_SQRT_2;
        let planes: [f32; 24] = [
            0., 0., 1., -0.1, 0., 0., -1., 100., s, 0., s, 0., -s, 0., s, 0., 0., s, s, 0., 0., -s,
            s, 0.,
        ];
        put(VIEW, View::view_projection.index(), 0, m);
        put(VIEW, View::planes.index(), 0, planes);
        put(VIEW, View::near.index(), 0, 0.1f32);
        put(VIEW, View::far.index(), 0, 100f32);
        put(VIEW, View::key_hash.index(), 0, 7u32);
        put(
            VIEW,
            View::flags.index(),
            0,
            render_abi::tables::view_flags::OCCLUDE,
        );
        put(VIEW_PARAMS, ViewParams::eye.index(), 0, [0f64; 3]);
        put(VIEW_PARAMS, ViewParams::near.index(), 0, n);
        put(VIEW_PARAMS, ViewParams::far.index(), 0, f);
        put(VIEW_PARAMS, ViewParams::sx.index(), 0, 1f64);
        put(VIEW_PARAMS, ViewParams::sy.index(), 0, 1f64);
        for slot in 0..4 {
            put(VIEW_INPUTS, ViewInputs::levels.index(), slot, 0u8);
            put(VIEW_INPUTS, ViewInputs::hidden.index(), slot, 0u8);
        }
    }

    /// The block the export writes, from the instance's frame. (A host test cannot hand the export an address: the
    /// host's pointers are wider than the module's.)
    fn block() -> [u32; BLOCK_WORDS] {
        with([0; BLOCK_WORDS], |i| encode(&i.core.frame.occlusion))
    }

    #[test]
    fn the_declarations_reach_the_store_and_the_block_names_what_the_stage_occluded() {
        assert_eq!(
            occlusion_geometry(1, 0),
            Status::NotInitialised.code(),
            "no core"
        );
        assert_eq!(occlusion_occluder(1, 0), Status::NotInitialised.code());
        assert_eq!(occlusion_block(4), Status::NotInitialised.code());
        assert_eq!(crate::core_init(0, 0), Status::Ok.code());

        // No record at the address: refused.
        assert_eq!(occlusion_geometry(1, 0), Status::BadArgument.code());
        assert_eq!(occlusion_occluder(1, 0), Status::BadArgument.code());
        assert_eq!(occlusion_block(0), Status::BadArgument.code());
        // Before any plan: nothing occluded.
        assert_eq!(block(), [0; BLOCK_WORDS]);

        // A wall's geometry (a unit box) and two occluders: the wall's, opaque, and the box behind's.
        let (positions, indices, neighbors) = cube();
        let errors = [0f32; 12];
        with((), |i| {
            assert_eq!(
                occlusion::set_geometry(
                    &mut i.core.occlusion,
                    1,
                    &positions,
                    &indices,
                    &errors,
                    &neighbors,
                    0.0
                ),
                Status::Ok
            );
            assert_eq!(
                occlusion::set_occluder(
                    &mut i.core.occlusion,
                    1,
                    &[1],
                    [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5],
                    true
                ),
                Status::Ok
            );
        });

        assert_eq!(begin(1, frame_flags::OCCLUSION), Status::Ok);
        let wall = drawable([0., 0., 5.], [20., 20., 1.], 0, 1);
        let hidden = drawable([0., 0., 20.], [1., 1., 1.], 1, 0);
        let shown = drawable([0., 0., 2.], [0.2, 0.2, 0.2], 2, 0);
        view();
        with((), |i| {
            frame::plan(&mut i.core);
        });
        let out = with(OcclusionOut::default(), |i| i.core.frame.occlusion);
        assert_eq!(out.views, 1, "the view ran occlusion");
        // SAFETY: read before the next frame_begin.
        unsafe {
            assert!(out.is_occluded(0, hidden as u32), "the box behind the wall");
            assert!(!out.is_occluded(0, shown as u32), "the box before it");
            assert!(!out.is_occluded(0, wall as u32), "the wall");
        }
        let words = block();
        assert_eq!(words[..3], [1, out.rows, out.words]);
        assert_ne!(words[3], 0, "the bit set has an address");
        // SAFETY: as above.
        assert_eq!(words[3], address(unsafe { out.occluded.get() }.as_ptr()));
        assert_eq!(words[4..], [out.tested, out.occluded_count]);
        assert_eq!(out.occluded_count, 1);

        // The stage turned off: the next frame publishes nothing, and the store is kept.
        assert_eq!(begin(2, 0), Status::Ok);
        with((), |i| {
            frame::plan(&mut i.core);
        });
        assert_eq!(block(), [0; BLOCK_WORDS]);
        crate::core_dispose();
    }

    #[test]
    fn a_record_with_arrays_at_no_address_is_refused_and_one_with_none_is_taken() {
        let geometry = |vertex_count: u32, triangle_count: u32| OccluderGeometry {
            positions: 0,
            vertex_count,
            indices: 0,
            triangle_count,
            errors: 0,
            neighbors: 0,
            diagonal: 1.0,
        };
        assert_eq!(
            geometry_counts(&geometry(4, 2)),
            Some([12, 6, 2, 6]),
            "3 floats a vertex, 3 indices and 3 neighbours a triangle"
        );
        assert_eq!(
            geometry_counts(&geometry(u32::MAX / 2, 0)),
            None,
            "past a 32-bit memory"
        );
        // SAFETY: no value is read.
        unsafe {
            assert_eq!(values::<f32>(0, 0), Some(&[][..]), "nothing at no address");
            assert!(values::<f32>(0, 3).is_none(), "values at no address");
            assert!(values::<u32>(2, 1).is_none(), "misaligned");
        }
    }

    /// A unit cube around the origin: positions, indices (outward, counter-clockwise seen from outside) and each
    /// triangle's neighbour across its three edges.
    fn cube() -> (Vec<f32>, Vec<u32>, Vec<u32>) {
        let mut positions = Vec::new();
        for k in 0..8u32 {
            for bit in [1, 2, 4] {
                positions.push(if k & bit != 0 { 0.5 } else { -0.5 });
            }
        }
        let quads: [[u32; 4]; 6] = [
            [0, 2, 3, 1],
            [4, 5, 7, 6],
            [0, 1, 5, 4],
            [2, 6, 7, 3],
            [0, 4, 6, 2],
            [1, 3, 7, 5],
        ];
        let mut indices = Vec::new();
        for q in quads {
            indices.extend_from_slice(&[q[0], q[1], q[2], q[0], q[2], q[3]]);
        }
        let n = indices.len() / 3;
        let mut neighbors = vec![u32::MAX; n * 3];
        for t in 0..n {
            for e in 0..3 {
                let (a, b) = (indices[t * 3 + e], indices[t * 3 + (e + 1) % 3]);
                for u in (0..n).filter(|&u| u != t) {
                    for f in 0..3 {
                        if indices[u * 3 + f] == b && indices[u * 3 + (f + 1) % 3] == a {
                            neighbors[t * 3 + e] = u as u32;
                        }
                    }
                }
            }
        }
        (positions, indices, neighbors)
    }
}
