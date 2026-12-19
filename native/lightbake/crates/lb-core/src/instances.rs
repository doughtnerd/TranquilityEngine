//! Instanced geometry (ADR 0807 §6): meshes stored once in their own space, each placed any number of times by an
//! affine transform, traced through a two-level hierarchy (a BVH over the instances' world boxes, each leaf a ray
//! moved into its mesh's space and that mesh's own BVH). It holds the geometry that only shadows and bounces light
//! (no lightmap texels of its own): a forest of one tree is one tree's triangles, not a forest's.
//!
//! The input ([`InstancesInput`]):
//! - each mesh: positions and normals (3 floats per vertex), UV0 (2 floats per vertex, or empty), indices (3 per
//!   triangle) and a material slot per triangle;
//! - each instance: its mesh, its object-to-world transform as 12 floats (a 3 × 4 matrix, rows `x`, `y`, `z`, the
//!   translation in the last column), and its first slot and slot count in the slot table;
//! - the slot table: material indices, so instances of one mesh may draw it in different materials.
use crate::bvh::{Aabb, Bvh, Hit};
use crate::math::Vec3;
use crate::scene::BakeError;

/// One mesh's borrowed buffers.
#[derive(Clone, Copy, Debug)]
pub struct MeshInput<'a> {
    pub positions: &'a [f32],
    pub normals: &'a [f32],
    pub uv0: &'a [f32],
    pub indices: &'a [u32],
    pub slots: &'a [u32],
}

/// One instance: its mesh, its 3 × 4 object-to-world matrix (row major), its slots in the slot table.
#[derive(Clone, Copy, Debug)]
pub struct InstanceInput {
    pub mesh: u32,
    pub matrix: [f32; 12],
    pub first_slot: u32,
    pub slot_count: u32,
}

/// The instanced geometry's input.
#[derive(Clone, Copy, Debug)]
pub struct InstancesInput<'a> {
    pub meshes: &'a [MeshInput<'a>],
    pub instances: &'a [InstanceInput],
    pub slots: &'a [u32],
}

pub(crate) struct Mesh {
    pub normals: Vec<Vec3>,
    pub uv0: Option<Vec<[f32; 2]>>,
    pub indices: Vec<[u32; 3]>,
    pub tri_slot: Vec<u32>,
    /// Per triangle: the unit geometric normal in mesh space, facing the side its vertex normals point to.
    pub tri_normal: Vec<Vec3>,
    pub bvh: Bvh,
}

/// An affine map: `m · p + t`.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Affine {
    m: [[f32; 3]; 3],
    t: Vec3,
}

impl Affine {
    #[inline]
    fn row(&self, r: usize, v: Vec3) -> f32 {
        self.m[r][0] * v.x + self.m[r][1] * v.y + self.m[r][2] * v.z
    }
    #[inline]
    pub fn vector(&self, v: Vec3) -> Vec3 {
        Vec3::new(self.row(0, v), self.row(1, v), self.row(2, v))
    }
    #[inline]
    pub fn point(&self, p: Vec3) -> Vec3 {
        self.vector(p) + self.t
    }
}

pub(crate) struct Instance {
    pub mesh: u32,
    pub first_slot: u32,
    /// World to mesh space.
    pub to_mesh: Affine,
    /// The normal matrix (the inverse transpose of the object-to-world matrix's 3 × 3 part).
    pub normal: [[f32; 3]; 3],
}

impl Instance {
    /// A mesh-space normal in world space, unit length.
    #[inline]
    pub fn world_normal(&self, n: Vec3) -> Vec3 {
        let m = &self.normal;
        Vec3::new(
            m[0][0] * n.x + m[0][1] * n.y + m[0][2] * n.z,
            m[1][0] * n.x + m[1][1] * n.y + m[1][2] * n.z,
            m[2][0] * n.x + m[2][1] * n.y + m[2][2] * n.z,
        )
        .normalize()
    }
}

/// The instanced geometry: meshes, instances, slot table and the top-level hierarchy.
pub(crate) struct Instances {
    pub meshes: Vec<Mesh>,
    pub instances: Vec<Instance>,
    pub slots: Vec<u32>,
    pub top: Bvh,
}

fn finite(data: &[f32], name: &'static str) -> Result<(), BakeError> {
    if data.iter().all(|v| v.is_finite()) {
        Ok(())
    } else {
        Err(BakeError::NotFinite(name))
    }
}

impl Instances {
    /// Checks the input against `material_count` and builds every mesh's hierarchy and the top one.
    pub fn new(input: &InstancesInput, material_count: usize) -> Result<Instances, BakeError> {
        if input.slots.iter().any(|&m| m as usize >= material_count) {
            return Err(BakeError::Index("instance slots"));
        }
        let mut meshes = Vec::with_capacity(input.meshes.len());
        let mut boxes = Vec::with_capacity(input.meshes.len());
        let mut max_slot = Vec::with_capacity(input.meshes.len());
        for m in input.meshes {
            if !m.positions.len().is_multiple_of(3) {
                return Err(BakeError::Length("mesh positions"));
            }
            let vertex_count = m.positions.len() / 3;
            if m.normals.len() != vertex_count * 3 {
                return Err(BakeError::Length("mesh normals"));
            }
            if !m.uv0.is_empty() && m.uv0.len() != vertex_count * 2 {
                return Err(BakeError::Length("mesh uv0"));
            }
            if !m.indices.len().is_multiple_of(3) || m.slots.len() != m.indices.len() / 3 {
                return Err(BakeError::Length("mesh indices"));
            }
            finite(m.positions, "mesh positions")?;
            finite(m.normals, "mesh normals")?;
            finite(m.uv0, "mesh uv0")?;
            if m.indices.iter().any(|&i| i as usize >= vertex_count) {
                return Err(BakeError::Index("mesh indices"));
            }
            let positions: Vec<Vec3> = (0..vertex_count)
                .map(|i| Vec3::at(m.positions, i))
                .collect();
            let normals: Vec<Vec3> = (0..vertex_count).map(|i| Vec3::at(m.normals, i)).collect();
            let indices: Vec<[u32; 3]> = m
                .indices
                .chunks_exact(3)
                .map(|c| [c[0], c[1], c[2]])
                .collect();
            let tri_normal = indices
                .iter()
                .map(|t| {
                    let [a, b, c] = t.map(|k| positions[k as usize]);
                    let g = (b - a).cross(c - a).normalize();
                    let s =
                        normals[t[0] as usize] + normals[t[1] as usize] + normals[t[2] as usize];
                    if g.dot(s) < 0.0 {
                        -g
                    } else {
                        g
                    }
                })
                .collect();
            let bvh = Bvh::build(&positions, &indices);
            boxes.push(bvh.bounds());
            max_slot.push(m.slots.iter().copied().max().map_or(0, |s| s as usize + 1));
            meshes.push(Mesh {
                normals,
                uv0: (!m.uv0.is_empty())
                    .then(|| m.uv0.chunks_exact(2).map(|c| [c[0], c[1]]).collect()),
                indices,
                tri_slot: m.slots.to_vec(),
                tri_normal,
                bvh,
            });
        }
        let mut instances = Vec::with_capacity(input.instances.len());
        let mut world_boxes = Vec::with_capacity(input.instances.len());
        for i in input.instances {
            let mesh = i.mesh as usize;
            if mesh >= meshes.len() {
                return Err(BakeError::Index("instance mesh"));
            }
            if (i.slot_count as usize) < max_slot[mesh]
                || i.first_slot as usize + i.slot_count as usize > input.slots.len()
            {
                return Err(BakeError::Index("instance slots"));
            }
            finite(&i.matrix, "instance matrix")?;
            let x = &i.matrix;
            let m = [[x[0], x[1], x[2]], [x[4], x[5], x[6]], [x[8], x[9], x[10]]];
            let t = Vec3::new(x[3], x[7], x[11]);
            let Some(inv) = invert(&m) else {
                return Err(BakeError::Setting("instance matrix (singular)"));
            };
            let to_world = Affine { m, t };
            let back = Affine {
                m: inv,
                t: Vec3::ZERO,
            };
            let to_mesh = Affine {
                m: inv,
                t: -back.vector(t),
            };
            let normal = [
                [inv[0][0], inv[1][0], inv[2][0]],
                [inv[0][1], inv[1][1], inv[2][1]],
                [inv[0][2], inv[1][2], inv[2][2]],
            ];
            let b = boxes[mesh];
            let mut wb = Aabb::EMPTY;
            if b.min.x <= b.max.x {
                for k in 0..8 {
                    let p = Vec3::new(
                        if k & 1 == 0 { b.min.x } else { b.max.x },
                        if k & 2 == 0 { b.min.y } else { b.max.y },
                        if k & 4 == 0 { b.min.z } else { b.max.z },
                    );
                    wb.grow(to_world.point(p));
                }
            }
            world_boxes.push(wb);
            instances.push(Instance {
                mesh: i.mesh,
                first_slot: i.first_slot,
                to_mesh,
                normal,
            });
        }
        Ok(Instances {
            meshes,
            instances,
            slots: input.slots.to_vec(),
            top: Bvh::build_boxes(&world_boxes),
        })
    }

    /// The instances' world bounds.
    pub fn bounds(&self) -> Aabb {
        self.top.bounds()
    }

    /// The closest accepted hit with `t_min < t < t_max`, or (`any`) the first accepted one.
    pub fn trace(
        &self,
        o: Vec3,
        d: Vec3,
        t_min: f32,
        t_max: f32,
        any: bool,
        accept: &mut dyn FnMut(&Hit) -> bool,
    ) -> Option<Hit> {
        let mut best: Option<Hit> = None;
        let mut t_far = t_max;
        self.top.visit(o, d, t_min, &mut t_far, &mut |id, t_far| {
            let inst = &self.instances[id as usize];
            let mesh = &self.meshes[inst.mesh as usize];
            // The direction is moved unnormalised, so `t` means the same in both spaces.
            let (mo, md) = (inst.to_mesh.point(o), inst.to_mesh.vector(d));
            let mut wrapped = |h: &Hit| accept(&Hit { inst: id, ..*h });
            let found = if any {
                mesh.bvh
                    .occluded(mo, md, t_min, *t_far, &mut wrapped)
                    .then_some(Hit {
                        t: *t_far,
                        u: 0.0,
                        v: 0.0,
                        tri: 0,
                        inst: id,
                    })
            } else {
                mesh.bvh.intersect(mo, md, t_min, *t_far, &mut wrapped)
            };
            if let Some(h) = found {
                *t_far = h.t;
                best = Some(Hit { inst: id, ..h });
                return any;
            }
            false
        });
        best
    }
}

/// The inverse of a 3 × 3 matrix, or none when it is singular.
fn invert(m: &[[f32; 3]; 3]) -> Option<[[f32; 3]; 3]> {
    let [[a, b, c], [d, e, f], [g, h, i]] = *m;
    let co0 = e * i - f * h;
    let co1 = f * g - d * i;
    let co2 = d * h - e * g;
    let det = a * co0 + b * co1 + c * co2;
    if det.abs() < 1e-30 || !det.is_finite() {
        return None;
    }
    let s = 1.0 / det;
    Some([
        [co0 * s, (c * h - b * i) * s, (b * f - c * e) * s],
        [co1 * s, (a * i - c * g) * s, (c * d - a * f) * s],
        [co2 * s, (b * g - a * h) * s, (a * e - b * d) * s],
    ])
}
