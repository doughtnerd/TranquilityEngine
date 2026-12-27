//! What a drawable occludes with (`visibility/occlusion/occluders.ts`): the host's geometries and occluders, kept in
//! the stage's own arenas, and the arithmetic the TypeScript does before it calls the rasteriser, operation for
//! operation, so the triangles, errors, sizes and widths are the same bits.
//!
//! - **A geometry** is one mesh's occluder geometry in model space (`OccluderGeometry`): positions, the triangles'
//!   indices into them, each triangle's error as a share of `diagonal` (before doubling), and the triangles' edge
//!   neighbours (an index into the geometry's own triangles, or [`NO_NEIGHBOR`]). An id the host chooses, 1 and up.
//! - **An occluder** is what one renderer occludes with (`OccluderInfo`): the geometries of the meshes it draws, in
//!   order, the model-space box of every mesh it draws (`RendererBounds.local`, which the TypeScript's world box and
//!   sphere are made from), and whether its material is opaque. An id the host chooses, 1 and up. A drawable names its
//!   occluder in its row input ([`super::OcclusionRow::occluder`]).
//!
//! **Numbers.** The TypeScript computes in doubles from 32-bit inputs and stores 32-bit results; so does this file
//! (no fused multiply-add: Rust never fuses unless asked). Its square root is IEEE's, correctly rounded, as
//! `Math.sqrt` is.

use alloc::vec::Vec;

use render_abi::Status;

/// "No neighbour" across an edge (`NO_NEIGHBOR` in `neighbors.ts`, `vis_raster::frame::NONE`).
pub const NO_NEIGHBOR: u32 = u32::MAX;

/// One geometry's place in the arenas.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Geometry {
    /// First float of its positions in `positions`, and how many floats.
    pos_first: u32,
    pos_len: u32,
    /// First triangle of it in `indices` (3 a triangle), `errors` and `neighbors` (3 a triangle), and how many.
    tri_first: u32,
    tri_count: u32,
    /// LOD0's bounding-box diagonal in model units (what the errors are shares of); a double, as the TypeScript's.
    diagonal: f64,
}

/// One occluder's place in the arenas.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Occluder {
    /// First entry of its geometry ids in `occluder_geometries`, and how many.
    geo_first: u32,
    geo_count: u32,
    /// The model-space box of every mesh the renderer draws: min xyz, max xyz.
    pub local: [f32; 6],
    pub opaque: bool,
    /// Set by [`Store::set_occluder`]; an id never set names no occluder.
    pub live: bool,
}

/// The host's geometries and occluders. Grown by the setters (between frames, like an asset declaration), never by a
/// stage's `run`.
///
/// **Freeing.** A geometry set with no triangles, and an occluder set with no geometries, hold no room: what they held
/// is dead, as is an old place too small for what replaced it. A setter that would grow an arena first slides its live
/// entries together when at least a quarter of it is dead, so a host that sets and frees all session holds a constant
/// times the most it had set at once. Ids are the host's to use again.
#[derive(Debug, Default)]
pub(super) struct Store {
    geometries: Vec<Geometry>,
    positions: Vec<f32>,
    indices: Vec<u32>,
    errors: Vec<f32>,
    neighbors: Vec<u32>,
    occluders: Vec<Occluder>,
    occluder_geometries: Vec<u32>,
}

/// Room for `extra` more entries in `values`, or [`Status::MemoryRefused`].
fn room<T>(values: &mut Vec<T>, extra: usize) -> Result<(), Status> {
    values
        .try_reserve(extra)
        .map_err(|_| Status::MemoryRefused)
}

/// Whether to give an arena's dead entries back before `extra` more are appended to its `len`: they do not fit in
/// `capacity`, and at least a quarter of it is dead (so the arena stays within a constant of what is live, and moving
/// the live ones is paid for by the entries freed since the last time).
fn worth_compacting(len: usize, capacity: usize, live: usize, extra: usize) -> bool {
    len + extra > capacity && (len - live) * 4 >= len
}

/// The ids of `count` entries whose place (`place(id)`: first, length) is not empty, in the arena's order; `None` when
/// there is no memory to list them (the arena then grows instead).
fn in_order(count: usize, place: impl Fn(usize) -> (u32, u32)) -> Option<Vec<u32>> {
    let mut ids = Vec::new();
    ids.try_reserve_exact(count).ok()?;
    ids.extend((0..count as u32).filter(|&id| place(id as usize).1 > 0));
    ids.sort_unstable_by_key(|&id| place(id as usize).0);
    Some(ids)
}

/// Entries `first..first + len` of `values` moved down to `to`.
fn slide<T: Copy>(values: &mut [T], first: u32, len: u32, to: usize) {
    values.copy_within(first as usize..(first + len) as usize, to);
}

/// `values` replaced from `first` (an old place of `old_len` entries) with `new`: in place when it fits, else appended.
/// Returns the new place's first entry (0 for an empty one, which has no place).
fn place<T: Copy>(values: &mut Vec<T>, first: u32, old_len: u32, new: &[T]) -> Result<u32, Status> {
    if new.is_empty() {
        return Ok(0);
    }
    if new.len() <= old_len as usize {
        let at = first as usize;
        values[at..at + new.len()].copy_from_slice(new);
        return Ok(first);
    }
    let at = u32::try_from(values.len()).map_err(|_| Status::MemoryRefused)?;
    room(values, new.len())?;
    values.extend_from_slice(new);
    Ok(at)
}

impl Store {
    /// Room made for `extra` more floats of positions by sliding the live ones together, when that is worth it.
    fn compact_positions(&mut self, extra: usize) {
        let live: usize = self.geometries.iter().map(|g| g.pos_len as usize).sum();
        if !worth_compacting(self.positions.len(), self.positions.capacity(), live, extra) {
            return;
        }
        let geometries = &mut self.geometries;
        let Some(ids) = in_order(geometries.len(), |id| (geometries[id].pos_first, geometries[id].pos_len)) else {
            return;
        };
        let mut to = 0usize;
        for id in ids {
            let g = &mut geometries[id as usize];
            slide(&mut self.positions, g.pos_first, g.pos_len, to);
            g.pos_first = to as u32;
            to += g.pos_len as usize;
        }
        self.positions.truncate(to);
    }

    /// As [`Self::compact_positions`], for `extra` more triangles: the three triangle columns move together.
    fn compact_triangles(&mut self, extra: usize) {
        let live: usize = self.geometries.iter().map(|g| g.tri_count as usize).sum();
        let len = self.errors.len();
        let capacity = self
            .errors
            .capacity()
            .min(self.indices.capacity() / 3)
            .min(self.neighbors.capacity() / 3);
        if !worth_compacting(len, capacity, live, extra) {
            return;
        }
        let geometries = &mut self.geometries;
        let Some(ids) = in_order(geometries.len(), |id| (geometries[id].tri_first, geometries[id].tri_count)) else {
            return;
        };
        let mut to = 0usize;
        for id in ids {
            let g = &mut geometries[id as usize];
            slide(&mut self.errors, g.tri_first, g.tri_count, to);
            slide(&mut self.indices, g.tri_first * 3, g.tri_count * 3, to * 3);
            slide(&mut self.neighbors, g.tri_first * 3, g.tri_count * 3, to * 3);
            g.tri_first = to as u32;
            to += g.tri_count as usize;
        }
        self.errors.truncate(to);
        self.indices.truncate(to * 3);
        self.neighbors.truncate(to * 3);
    }

    /// As [`Self::compact_positions`], for `extra` more geometry ids of occluders.
    fn compact_names(&mut self, extra: usize) {
        let live: usize = self.occluders.iter().map(|o| o.geo_count as usize).sum();
        let names = &mut self.occluder_geometries;
        if !worth_compacting(names.len(), names.capacity(), live, extra) {
            return;
        }
        let occluders = &mut self.occluders;
        let Some(ids) = in_order(occluders.len(), |id| (occluders[id].geo_first, occluders[id].geo_count)) else {
            return;
        };
        let mut to = 0usize;
        for id in ids {
            let o = &mut occluders[id as usize];
            slide(names, o.geo_first, o.geo_count, to);
            o.geo_first = to as u32;
            to += o.geo_count as usize;
        }
        names.truncate(to);
    }

    /// Geometry `id`: model-space `positions` (3 floats a vertex), `indices` (3 a triangle, into the positions),
    /// `errors` (one a triangle, a share of `diagonal`, before doubling) and `neighbors` (3 a triangle: the triangle
    /// across edge a to b, b to c, c to a, an index into this geometry's triangles, or [`NO_NEIGHBOR`]).
    pub fn set_geometry(
        &mut self,
        id: u32,
        positions: &[f32],
        indices: &[u32],
        errors: &[f32],
        neighbors: &[u32],
        diagonal: f64,
    ) -> Status {
        let triangles = errors.len();
        if id == 0
            || indices.len() != triangles * 3
            || neighbors.len() != triangles * 3
            || !positions.len().is_multiple_of(3)
            || indices.iter().any(|&i| i as usize * 3 >= positions.len())
            || u32::try_from(positions.len()).is_err()
        {
            return Status::BadArgument;
        }
        match self.try_set_geometry(id, positions, indices, errors, neighbors, diagonal) {
            Ok(()) => Status::Ok,
            Err(status) => status,
        }
    }

    fn try_set_geometry(
        &mut self,
        id: u32,
        positions: &[f32],
        indices: &[u32],
        errors: &[f32],
        neighbors: &[u32],
        diagonal: f64,
    ) -> Result<(), Status> {
        let at = id as usize;
        if at >= self.geometries.len() {
            let extra = at + 1 - self.geometries.len();
            room(&mut self.geometries, extra)?;
            self.geometries.resize(at + 1, Geometry::default());
        }
        // before the old place is read: it moves with the rest
        if positions.len() > self.geometries[at].pos_len as usize {
            self.compact_positions(positions.len());
        }
        if errors.len() > self.geometries[at].tri_count as usize {
            self.compact_triangles(errors.len());
        }
        let old = self.geometries[at];
        let pos_first = place(&mut self.positions, old.pos_first, old.pos_len, positions)?;
        // the three triangle columns move together: the indices' and neighbours' places are 3 times the errors'
        let tri_first = if errors.is_empty() {
            0
        } else if errors.len() <= old.tri_count as usize {
            old.tri_first
        } else {
            u32::try_from(self.errors.len()).map_err(|_| Status::MemoryRefused)?
        };
        if errors.len() > old.tri_count as usize {
            room(&mut self.errors, errors.len())?;
            room(&mut self.indices, indices.len())?;
            room(&mut self.neighbors, neighbors.len())?;
        }
        if tri_first as usize == self.errors.len() {
            self.errors.extend_from_slice(errors);
            self.indices.extend_from_slice(indices);
            self.neighbors.extend_from_slice(neighbors);
        } else {
            let (t, i) = (tri_first as usize, tri_first as usize * 3);
            self.errors[t..t + errors.len()].copy_from_slice(errors);
            self.indices[i..i + indices.len()].copy_from_slice(indices);
            self.neighbors[i..i + neighbors.len()].copy_from_slice(neighbors);
        }
        self.geometries[at] = Geometry {
            pos_first,
            pos_len: positions.len() as u32,
            tri_first,
            tri_count: errors.len() as u32,
            diagonal,
        };
        Ok(())
    }

    /// Occluder `id`: the geometries of the renderer's meshes, in order (each an id [`Self::set_geometry`] set; one
    /// not set counts no triangles), the model-space box of every mesh it draws, and whether its material is opaque.
    pub fn set_occluder(&mut self, id: u32, geometries: &[u32], local: [f32; 6], opaque: bool) -> Status {
        if id == 0 || u32::try_from(geometries.len()).is_err() {
            return Status::BadArgument;
        }
        match self.try_set_occluder(id, geometries, local, opaque) {
            Ok(()) => Status::Ok,
            Err(status) => status,
        }
    }

    fn try_set_occluder(&mut self, id: u32, geometries: &[u32], local: [f32; 6], opaque: bool) -> Result<(), Status> {
        let at = id as usize;
        if at >= self.occluders.len() {
            let extra = at + 1 - self.occluders.len();
            room(&mut self.occluders, extra)?;
            self.occluders.resize(at + 1, Occluder::default());
        }
        if geometries.len() > self.occluders[at].geo_count as usize {
            self.compact_names(geometries.len());
        }
        let old = self.occluders[at];
        let geo_first = place(&mut self.occluder_geometries, old.geo_first, old.geo_count, geometries)?;
        self.occluders[at] = Occluder {
            geo_first,
            geo_count: geometries.len() as u32,
            local,
            opaque,
            live: true,
        };
        Ok(())
    }

    /// Occluder `id`, if it was set.
    #[inline]
    pub fn occluder(&self, id: u32) -> Option<&Occluder> {
        self.occluders.get(id as usize).filter(|o| o.live)
    }

    /// Occluder `occluder`'s triangles (the TypeScript's `info.triangles`): its geometries' as they are now.
    pub fn triangles(&self, occluder: &Occluder) -> u32 {
        let first = occluder.geo_first as usize;
        self.occluder_geometries[first..first + occluder.geo_count as usize]
            .iter()
            .map(|&g| self.geometries.get(g as usize).map_or(0, |g| g.tri_count))
            .fold(0u32, u32::saturating_add)
    }

    /// Whether occluder `occluder` has any geometry (`info.geometries.length > 0`): a geometry id that was set.
    pub fn has_geometry(&self, occluder: &Occluder) -> bool {
        let first = occluder.geo_first as usize;
        self.occluder_geometries[first..first + occluder.geo_count as usize]
            .iter()
            .any(|&g| self.geometries.get(g as usize).is_some_and(|g| g.pos_len > 0 || g.tri_count > 0))
    }

    /// `worldOccluder` then `copyOccluder`: occluder `occluder`'s triangles through the column-major matrix `m` into
    /// `triangles` (9 floats each), `errors` and `neighbors` (3 each) from triangle `n` on, neighbours rebased to this
    /// list. Returns the triangles written. The caller made room for [`Self::triangles`] of them.
    pub fn write_world(
        &self,
        occluder: &Occluder,
        m: &[f32; 16],
        n: usize,
        triangles: &mut [f32],
        errors: &mut [f32],
        neighbors: &mut [u32],
    ) -> usize {
        let scale = max_scale(m);
        let f = |i: usize| f64::from(m[i]);
        let mut t = n;
        let first = occluder.geo_first as usize;
        for &id in &self.occluder_geometries[first..first + occluder.geo_count as usize] {
            let Some(g) = self.geometries.get(id as usize) else {
                continue;
            };
            let base = (t - n) as u32;
            let factor = 2.0 * g.diagonal * scale;
            let p = &self.positions[g.pos_first as usize..(g.pos_first + g.pos_len) as usize];
            let tri = g.tri_first as usize;
            for i in 0..g.tri_count as usize {
                for k in 0..3 {
                    let v = self.indices[(tri + i) * 3 + k] as usize * 3;
                    let (x, y, z) = (f64::from(p[v]), f64::from(p[v + 1]), f64::from(p[v + 2]));
                    let out = &mut triangles[t * 9 + k * 3..t * 9 + k * 3 + 3];
                    out[0] = (f(0) * x + f(4) * y + f(8) * z + f(12)) as f32;
                    out[1] = (f(1) * x + f(5) * y + f(9) * z + f(13)) as f32;
                    out[2] = (f(2) * x + f(6) * y + f(10) * z + f(14)) as f32;
                }
                errors[t] = (f64::from(self.errors[tri + i]) * factor) as f32;
                for k in 0..3 {
                    let e = self.neighbors[(tri + i) * 3 + k];
                    // rebased within the renderer's list, then within the view's (`copyOccluder`)
                    neighbors[t * 3 + k] = if e == NO_NEIGHBOR {
                        NO_NEIGHBOR
                    } else {
                        base.wrapping_add(e).wrapping_add(n as u32)
                    };
                }
                t += 1;
            }
        }
        t - n
    }
}

/// A vector's length in doubles (`length` in `bounds.ts`).
#[inline]
fn length(x: f64, y: f64, z: f64) -> f64 {
    libm::sqrt(x * x + y * y + z * z)
}

/// The largest axis scale of the column-major matrix `m` (`maxScale` in `bounds.ts`).
pub(super) fn max_scale(m: &[f32; 16]) -> f64 {
    let f = |i: usize| f64::from(m[i]);
    let a = length(f(0), f(1), f(2));
    let b = length(f(4), f(5), f(6));
    let c = length(f(8), f(9), f(10));
    // `Math.max` of three: none is NaN for a finite matrix
    a.max(b).max(c)
}

/// A renderer's world box and sphere as `RendererBounds.update` makes them from its model-space box `local` and its
/// matrix `m`: the box by `transformAabb` (Arvo, in doubles), the sphere's centre the box's centre through `m`, its
/// radius half the local diagonal times the largest scale; each stored as 32 bits, as the TypeScript's arrays do.
pub(super) fn renderer_bounds(local: &[f32; 6], m: &[f32; 16]) -> ([f32; 6], [f32; 4]) {
    let f = |i: usize| f64::from(m[i]);
    let l = |i: usize| f64::from(local[i]);
    let (cx, cy, cz) = ((l(0) + l(3)) / 2.0, (l(1) + l(4)) / 2.0, (l(2) + l(5)) / 2.0);
    let (ex, ey, ez) = ((l(3) - l(0)) / 2.0, (l(4) - l(1)) / 2.0, (l(5) - l(2)) / 2.0);
    let mut world = [0f32; 6];
    for r in 0..3 {
        let c = f(r) * cx + f(4 + r) * cy + f(8 + r) * cz + f(12 + r);
        let e = f(r).abs() * ex + f(4 + r).abs() * ey + f(8 + r).abs() * ez;
        world[r] = (c - e) as f32;
        world[3 + r] = (c + e) as f32;
    }
    let sphere = [
        (f(0) * cx + f(4) * cy + f(8) * cz + f(12)) as f32,
        (f(1) * cx + f(5) * cy + f(9) * cz + f(13)) as f32,
        (f(2) * cx + f(6) * cy + f(10) * cz + f(14)) as f32,
        (length(l(3) - l(0), l(4) - l(1), l(5) - l(2)) / 2.0 * max_scale(m)) as f32,
    ];
    (world, sphere)
}
