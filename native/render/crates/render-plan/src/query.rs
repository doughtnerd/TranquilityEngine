//! The live queries (api-and-models.md section 5.1, R10): each sees every write made before it.

/// `query_ray`: the hits of the ray at `ray` among drawables whose layers meet `mask`, nearest first, into the
/// `cap` hit records at `out`. Returns how many it wrote.
pub fn ray(_ray: *const u8, _mask: u32, _out: *mut u8, _cap: u32) -> u32 {
    0
}

/// `query_bounds`: writes `drawable`'s world box at `out`. Returns 1 when it did, 0 for a handle that is not
/// live.
pub fn bounds(_drawable: u32, _out: *mut u8) -> u32 {
    0
}

/// `query_rect`: the drawables inside the screen rectangle at `rect` (box select), into the `cap` records at
/// `out`. Returns how many it wrote.
pub fn rect(_rect: *const u8, _mask: u32, _out: *mut u8, _cap: u32) -> u32 {
    0
}

/// `query_probe_ray_down`: one downward ray for each cell of the grid at `grid` (the editor's `castRaysDown`),
/// heights into `out`. Returns how many cells hit.
pub fn probe_ray_down(_grid: *const u8, _out: *mut u8) -> u32 {
    0
}
