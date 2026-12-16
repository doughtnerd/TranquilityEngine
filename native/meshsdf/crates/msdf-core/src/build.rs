//! The build (`lib.rs` says what each step decides).
use crate::sign::{self, Side};
use crate::{
    encode_distance, BuildError, MeshField, Settings, BAND_VOXELS, FLAG_OPEN, FLAG_TWO_SIDED,
    MIN_VOXEL, PADDING, RESOLUTION_MAX, RESOLUTION_MIN, VIRTUAL_SURFACE_VOXELS,
};
use lb_core::bvh::Bvh;
use lb_core::math::Vec3;

/// The mesh, checked and oriented, with its BVH.
struct Mesh {
    bvh: Bvh,
    /// Outward normals by input triangle (unnormalised is fine: only their sign against a ray is read).
    normals: Vec<Vec3>,
    triangles: u32,
}

fn mesh(positions: &[f32], indices: &[u32]) -> Result<Mesh, BuildError> {
    if !positions.len().is_multiple_of(3) || !indices.len().is_multiple_of(3) {
        return Err(BuildError::BadLengths);
    }
    let vertices: Vec<Vec3> = positions
        .chunks_exact(3)
        .map(|c| Vec3::new(c[0], c[1], c[2]))
        .collect();
    if vertices.iter().any(|v| !v.is_finite()) {
        return Err(BuildError::NoSurface);
    }
    let mut tris: Vec<[u32; 3]> = Vec::with_capacity(indices.len() / 3);
    for t in indices.chunks_exact(3) {
        if t.iter().any(|&i| i as usize >= vertices.len()) {
            return Err(BuildError::IndexOutOfRange);
        }
        tris.push([t[0], t[1], t[2]]);
    }
    // Engine triangles as they are (ADR 0546): a front face's outward normal is (c - a) × (b - a).
    let normals: Vec<Vec3> = tris
        .iter()
        .map(|t| {
            let [a, b, c] = t.map(|i| vertices[i as usize]);
            (c - a).cross(b - a)
        })
        .collect();
    if !normals.iter().any(|n| n.length_squared() > 0.0) {
        return Err(BuildError::NoSurface);
    }
    Ok(Mesh {
        bvh: Bvh::build(&vertices, &tris),
        normals,
        triangles: tris.len() as u32,
    })
}

/// The field of the triangles `indices` over `positions` (xyz per vertex), in mesh space.
pub fn build(
    positions: &[f32],
    indices: &[u32],
    settings: &Settings,
) -> Result<MeshField, BuildError> {
    let mesh = mesh(positions, indices)?;
    let bounds = mesh.bvh.bounds();
    let resolution = settings.resolution.clamp(RESOLUTION_MIN, RESOLUTION_MAX);
    let size = bounds.max - bounds.min;
    let longest = size.max_element().max(0.0);
    let voxel = (longest / (resolution - 2 * PADDING) as f32).max(MIN_VOXEL);
    let mut dims = [0u32; 3];
    for a in 0..3 {
        dims[a] = (((size[a] / voxel).ceil() as u32).max(1) + 2 * PADDING).min(resolution);
    }
    let centre = (bounds.min + bounds.max) * 0.5;
    let min = [
        centre.x - dims[0] as f32 * voxel * 0.5,
        centre.y - dims[1] as f32 * voxel * 0.5,
        centre.z - dims[2] as f32 * voxel * 0.5,
    ];
    let mip_dims = dims.map(|d| d.div_ceil(2));
    let max_t = bounds.diagonal() * 2.0 + 4.0 * voxel;
    let dirs = sign::directions();
    let level = Level {
        mesh: &mesh,
        dirs: &dirs,
        min,
        max_t,
        two_sided: settings.two_sided,
    };
    let (voxels, open0) = level.distances(dims, voxel);
    let (mip, open1) = level.distances(mip_dims, voxel * 2.0);
    let mut flags = 0;
    if open0 || open1 {
        flags |= FLAG_OPEN;
    }
    if settings.two_sided {
        flags |= FLAG_TWO_SIDED;
    }
    Ok(MeshField {
        dims,
        mip_dims,
        min,
        voxel,
        flags,
        triangles: mesh.triangles,
        voxels,
        mip,
    })
}

/// A voxel this close to a face (in voxels) is on it: no sign rays.
const ON_SURFACE: f32 = 1e-3;

/// What one level's voxels are computed from.
struct Level<'a> {
    mesh: &'a Mesh,
    dirs: &'a [Vec3],
    min: [f32; 3],
    max_t: f32,
    two_sided: bool,
}

/// A voxel's state while its level is built.
#[derive(Clone, Copy, PartialEq)]
enum State {
    /// In the band: its signed distance in voxels is known.
    Band(f32),
    /// Past the band: its sign comes from the band around it.
    Far,
}

impl Level<'_> {
    /// The bytes of a level of `dims` voxels of `voxel`, and whether it made virtual surfaces.
    fn distances(&self, dims: [u32; 3], voxel: f32) -> (Vec<u8>, bool) {
        let [nx, ny, nz] = dims.map(|d| d as usize);
        let n = nx * ny * nz;
        // Searched a voxel past the band, so a voxel just outside it is still Far, never wrongly in.
        let reach = (BAND_VOXELS + 1.0) * voxel;
        let mut states = vec![State::Far; n];
        let mut inside = vec![false; n];
        let mut open = false;
        for z in 0..nz {
            for y in 0..ny {
                for x in 0..nx {
                    let i = x + nx * (y + ny * z);
                    let p = Vec3::new(
                        self.min[0] + (x as f32 + 0.5) * voxel,
                        self.min[1] + (y as f32 + 0.5) * voxel,
                        self.min[2] + (z as f32 + 0.5) * voxel,
                    );
                    let Some(hit) = self.mesh.bvh.closest_point(p, reach) else {
                        continue;
                    };
                    let u = hit.distance_squared.sqrt() / voxel;
                    if u >= BAND_VOXELS {
                        continue;
                    }
                    if self.two_sided {
                        // A sheet a voxel thick: negative within half a voxel of a face.
                        states[i] = State::Band(u - 0.5);
                        inside[i] = u < 0.5;
                        continue;
                    }
                    if u < ON_SURFACE {
                        // On a face (a centre in its plane): the distance is 0 either way, and rays along the plane
                        // would only graze it.
                        states[i] = State::Band(0.0);
                        continue;
                    }
                    let s = match sign::classify(
                        &self.mesh.bvh,
                        &self.mesh.normals,
                        self.dirs,
                        p,
                        self.max_t,
                    ) {
                        Side::Inside => {
                            inside[i] = true;
                            -u
                        }
                        Side::Behind => {
                            open = true;
                            let t = VIRTUAL_SURFACE_VOXELS;
                            if u < t {
                                -u.min(t - u)
                            } else {
                                u - t
                            }
                        }
                        Side::Outside => u,
                    };
                    states[i] = State::Band(s);
                }
            }
        }
        let far_inside = fill_far(&states, &inside, dims);
        let bytes = states
            .iter()
            .zip(far_inside.iter())
            .map(|(s, &neg)| match *s {
                State::Band(d) => encode_distance(d),
                State::Far => encode_distance(if neg { -BAND_VOXELS } else { BAND_VOXELS }),
            })
            .collect();
        (bytes, open)
    }
}

/// For each voxel past the band, whether it is inside: each connected region of Far voxels (6-neighbours) takes the
/// majority of the band voxels bordering it, inside or not (a region with no band neighbour is outside).
fn fill_far(states: &[State], inside: &[bool], dims: [u32; 3]) -> Vec<bool> {
    let [nx, ny, nz] = dims.map(|d| d as usize);
    let n = states.len();
    let mut out = vec![false; n];
    let mut seen = vec![false; n];
    let mut region: Vec<usize> = Vec::new();
    let mut queue: Vec<usize> = Vec::new();
    for start in 0..n {
        if seen[start] || states[start] != State::Far {
            continue;
        }
        region.clear();
        queue.clear();
        queue.push(start);
        seen[start] = true;
        let (mut votes_in, mut votes_out) = (0u32, 0u32);
        while let Some(i) = queue.pop() {
            region.push(i);
            let (x, y, z) = (i % nx, (i / nx) % ny, i / (nx * ny));
            let mut visit = |j: usize| {
                if states[j] == State::Far {
                    if !seen[j] {
                        seen[j] = true;
                        queue.push(j);
                    }
                } else if inside[j] {
                    votes_in += 1;
                } else {
                    votes_out += 1;
                }
            };
            if x > 0 {
                visit(i - 1);
            }
            if x + 1 < nx {
                visit(i + 1);
            }
            if y > 0 {
                visit(i - nx);
            }
            if y + 1 < ny {
                visit(i + nx);
            }
            if z > 0 {
                visit(i - nx * ny);
            }
            if z + 1 < nz {
                visit(i + nx * ny);
            }
        }
        let neg = votes_in > votes_out;
        for &i in &region {
            out[i] = neg;
        }
    }
    out
}
