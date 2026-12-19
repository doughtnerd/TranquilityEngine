//! A bounding volume hierarchy over triangles, built with the binned surface area heuristic (Wald 2007; PBR 4th ed.
//! §7.3) as a binary tree, then collapsed into a 4-wide one (each node holds up to 4 children's boxes side by side,
//! Dammertz et al. 2008, "Shallow Bounding Volume Hierarchies"; Embree's BVH4): a ray tests 4 boxes per node in one
//! pass that the compiler vectorises, and walks half the depth. The triangles are copied in leaf order as `v0, e1, e2`
//! for Möller–Trumbore, so a leaf's triangles are contiguous.
use crate::math::Vec3;

/// SAH bins per axis.
const BINS: usize = 16;
/// Leaves never hold more than this many triangles unless their centroids coincide.
const MAX_LEAF: usize = 8;
/// Relative cost of a node traversal step against one triangle test.
const TRAVERSAL_COST: f32 = 1.0;

/// An axis-aligned box.
#[derive(Clone, Copy, Debug)]
pub struct Aabb {
    pub min: Vec3,
    pub max: Vec3,
}

impl Aabb {
    pub const EMPTY: Aabb = Aabb {
        min: Vec3 {
            x: f32::INFINITY,
            y: f32::INFINITY,
            z: f32::INFINITY,
        },
        max: Vec3 {
            x: f32::NEG_INFINITY,
            y: f32::NEG_INFINITY,
            z: f32::NEG_INFINITY,
        },
    };
    #[inline]
    pub fn grow(&mut self, p: Vec3) {
        self.min = self.min.min(p);
        self.max = self.max.max(p);
    }
    #[inline]
    pub fn union(&mut self, o: &Aabb) {
        self.min = self.min.min(o.min);
        self.max = self.max.max(o.max);
    }
    #[inline]
    pub fn area(&self) -> f32 {
        let d = self.max - self.min;
        if d.x < 0.0 {
            return 0.0;
        }
        2.0 * (d.x * d.y + d.y * d.z + d.z * d.x)
    }
    #[inline]
    pub fn diagonal(&self) -> f32 {
        let d = self.max - self.min;
        if d.x < 0.0 {
            0.0
        } else {
            d.length()
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct Node {
    min: [f32; 3],
    /// Leaf: the triangle count (> 0). Interior: 0.
    count: u32,
    max: [f32; 3],
    /// Leaf: the first triangle in leaf order. Interior: the right child's index (the left child is this + 1).
    offset: u32,
}

/// A 4-wide node: its children's boxes as structs of arrays (`min[axis][child]`) and their links: an interior
/// node's index, [`LEAF`] | an index into the leaves, or [`EMPTY`] (a lane with no child; its box is empty, so no
/// ray enters it).
#[derive(Clone, Copy, Debug)]
#[repr(C, align(16))]
struct Wide {
    min: [[f32; 4]; 3],
    max: [[f32; 4]; 3],
    link: [u32; 4],
}

/// A link to a leaf (its index in `Bvh::leaves` in the low bits).
const LEAF: u32 = 1 << 31;
/// A lane with no child.
const EMPTY: u32 = u32::MAX;
/// Entries of a walk's stack: a 4-wide walk pushes up to 3 per level.
const STACK: usize = 192;

/// `Hit::inst` of a hit on the scene's own (world-space) triangles rather than an instance's.
pub const NO_INSTANCE: u32 = u32::MAX;

/// A ray hit: distance along the (unnormalised) direction, barycentrics `(u, v)` of vertices 1 and 2, the
/// triangle's index in the input, and the instance it belongs to ([`NO_INSTANCE`]: the scene's own triangles; else
/// `tri` indexes that instance's mesh).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hit {
    pub t: f32,
    pub u: f32,
    pub v: f32,
    pub tri: u32,
    pub inst: u32,
}

/// The hierarchy. Built once per scene; read-only while tracing (shared across threads).
pub struct Bvh {
    /// The 4-wide nodes, the root first.
    wide: Vec<Wide>,
    /// Per leaf: its first triangle in leaf order and its count.
    leaves: Vec<(u32, u32)>,
    /// Per triangle in leaf order: v0, e1 = v1 - v0, e2 = v2 - v0.
    tris: Vec<[Vec3; 3]>,
    /// Per triangle in leaf order: its index in the input.
    ids: Vec<u32>,
    bounds: Aabb,
}

struct BuildTri {
    bounds: Aabb,
    centroid: Vec3,
    id: u32,
}

impl Bvh {
    /// Builds over the triangles `indices[3i..3i+3]` into `positions` (xyz per vertex). Degenerate triangles are kept
    /// (they never report hits). Indices must be in range (the scene checks them).
    pub fn build(positions: &[Vec3], indices: &[[u32; 3]]) -> Bvh {
        let items: Vec<BuildTri> = indices
            .iter()
            .enumerate()
            .map(|(i, t)| {
                let mut b = Aabb::EMPTY;
                for &k in t {
                    b.grow(positions[k as usize]);
                }
                BuildTri {
                    bounds: b,
                    centroid: (b.min + b.max) * 0.5,
                    id: i as u32,
                }
            })
            .collect();
        let (wide, leaves, items, bounds) = build_items(items);
        let tris = items
            .iter()
            .map(|it| {
                let t = indices[it.id as usize];
                let v0 = positions[t[0] as usize];
                [
                    v0,
                    positions[t[1] as usize] - v0,
                    positions[t[2] as usize] - v0,
                ]
            })
            .collect();
        let ids = items.iter().map(|it| it.id).collect();
        Bvh {
            wide,
            leaves,
            tris,
            ids,
            bounds,
        }
    }

    /// Builds over boxes (the instances of a two-level hierarchy): leaves hold box indices, walked by [`Bvh::visit`].
    pub fn build_boxes(boxes: &[Aabb]) -> Bvh {
        let items = boxes
            .iter()
            .enumerate()
            .map(|(i, b)| BuildTri {
                bounds: *b,
                centroid: (b.min + b.max) * 0.5,
                id: i as u32,
            })
            .collect();
        let (wide, leaves, items, bounds) = build_items(items);
        Bvh {
            wide,
            leaves,
            tris: Vec::new(),
            ids: items.iter().map(|it| it.id).collect(),
            bounds,
        }
    }

    /// Walks the leaves a ray `o + t·d` with `t_min < t < *t_far` reaches, nearer side first, calling `leaf` with
    /// each leaf item's id (a box index of [`Bvh::build_boxes`]); `leaf` may shorten `*t_far`, and returns true to
    /// stop the walk.
    pub(crate) fn visit(
        &self,
        o: Vec3,
        d: Vec3,
        t_min: f32,
        t_far: &mut f32,
        leaf: &mut dyn FnMut(u32, &mut f32) -> bool,
    ) {
        if self.ids.is_empty() {
            return;
        }
        self.walk(o, d, t_min, t_far, |k, t_far| leaf(self.ids[k], t_far));
    }

    /// The walk under [`Bvh::visit`] and [`Bvh::intersect`]: at each node the ray enters the children it reaches
    /// nearest first, the others kept with their entry distances, so one is skipped when a hit nearer than its entry
    /// has been found by the time it is popped. `leaf` gets each reached leaf item's index in leaf order, may shorten
    /// `*t_far`, and returns true to stop.
    #[inline(always)]
    fn walk(
        &self,
        o: Vec3,
        d: Vec3,
        t_min: f32,
        t_far: &mut f32,
        mut leaf: impl FnMut(usize, &mut f32) -> bool,
    ) {
        let inv = Vec3::new(1.0 / d.x, 1.0 / d.y, 1.0 / d.z);
        let neg = [inv.x < 0.0, inv.y < 0.0, inv.z < 0.0];
        let mut stack = [(0u32, 0.0f32); STACK];
        let mut sp = 0usize;
        let mut link = 0u32;
        'walk: loop {
            if link & LEAF != 0 {
                let (first, count) = self.leaves[(link & !LEAF) as usize];
                for k in first as usize..(first + count) as usize {
                    if leaf(k, t_far) {
                        return;
                    }
                }
            } else {
                let w = &self.wide[link as usize];
                let (t0, hit) = entries(w, o, inv, neg, t_min, *t_far);
                // The reached children, nearest first (lanes in order on ties).
                let mut near = [(0u32, 0.0f32); 4];
                let mut n = 0;
                for i in 0..4 {
                    if hit[i] {
                        let mut j = n;
                        while j > 0 && near[j - 1].1 > t0[i] {
                            near[j] = near[j - 1];
                            j -= 1;
                        }
                        near[j] = (w.link[i], t0[i]);
                        n += 1;
                    }
                }
                if n > 0 {
                    for k in (1..n).rev() {
                        debug_assert!(sp < STACK, "BVH stack overflow: a child would be skipped");
                        if sp < STACK {
                            stack[sp] = near[k];
                            sp += 1;
                        }
                    }
                    link = near[0].0;
                    continue;
                }
            }
            while sp > 0 {
                sp -= 1;
                let (next, entry) = stack[sp];
                if entry <= *t_far * 1.000_000_2 {
                    link = next;
                    continue 'walk;
                }
            }
            return;
        }
    }

    /// The scene's bounds.
    pub fn bounds(&self) -> Aabb {
        self.bounds
    }

    /// The number of (4-wide) nodes (for statistics).
    pub fn node_count(&self) -> usize {
        self.wide.len()
    }

    /// The closest hit with `t_min < t < t_max` that `accept` agrees to (alpha cutout), or none.
    pub fn intersect(
        &self,
        o: Vec3,
        d: Vec3,
        t_min: f32,
        t_max: f32,
        accept: &mut dyn FnMut(&Hit) -> bool,
    ) -> Option<Hit> {
        self.traverse(o, d, t_min, t_max, false, accept)
    }

    /// Whether any accepted hit lies with `t_min < t < t_max` (shadow rays).
    pub fn occluded(
        &self,
        o: Vec3,
        d: Vec3,
        t_min: f32,
        t_max: f32,
        accept: &mut dyn FnMut(&Hit) -> bool,
    ) -> bool {
        self.traverse(o, d, t_min, t_max, true, accept).is_some()
    }

    /// The point on the triangles nearest to `p` within `max_distance` (ADR 0784 §1: the mesh-field builder's distance
    /// query, `native/meshsdf`), or none. Children are visited nearer box first and pruned by the best so far.
    pub fn closest_point(&self, p: Vec3, max_distance: f32) -> Option<Closest> {
        if self.tris.is_empty() {
            return None;
        }
        let mut best = Closest {
            distance_squared: max_distance * max_distance,
            point: p,
            tri: u32::MAX,
        };
        let mut stack = [(0u32, 0.0f32); STACK];
        let mut sp = 0usize;
        let mut link = 0u32;
        'walk: loop {
            if link & LEAF != 0 {
                let (first, count) = self.leaves[(link & !LEAF) as usize];
                for k in first as usize..(first + count) as usize {
                    let q = closest_on_triangle(&self.tris[k], p);
                    let d = (q - p).length_squared();
                    if d < best.distance_squared {
                        best = Closest {
                            distance_squared: d,
                            point: q,
                            tri: self.ids[k],
                        };
                    }
                }
            } else {
                let w = &self.wide[link as usize];
                let mut near = [(0u32, 0.0f32); 4];
                let mut n = 0;
                for i in 0..4 {
                    if w.link[i] == EMPTY {
                        continue;
                    }
                    let d = box_distance_squared(w, i, p);
                    if d < best.distance_squared {
                        let mut j = n;
                        while j > 0 && near[j - 1].1 > d {
                            near[j] = near[j - 1];
                            j -= 1;
                        }
                        near[j] = (w.link[i], d);
                        n += 1;
                    }
                }
                if n > 0 {
                    for k in (1..n).rev() {
                        debug_assert!(sp < STACK, "BVH stack overflow: a child would be skipped");
                        if sp < STACK {
                            stack[sp] = near[k];
                            sp += 1;
                        }
                    }
                    link = near[0].0;
                    continue;
                }
            }
            // Pop the next child still nearer than the best.
            while sp > 0 {
                sp -= 1;
                let (next, d) = stack[sp];
                if d < best.distance_squared {
                    link = next;
                    continue 'walk;
                }
            }
            break;
        }
        (best.tri != u32::MAX).then_some(best)
    }

    fn traverse(
        &self,
        o: Vec3,
        d: Vec3,
        t_min: f32,
        t_max: f32,
        any: bool,
        accept: &mut dyn FnMut(&Hit) -> bool,
    ) -> Option<Hit> {
        if self.tris.is_empty() {
            return None;
        }
        let mut best: Option<Hit> = None;
        let mut t_far = t_max;
        self.walk(o, d, t_min, &mut t_far, |k, t_far| {
            if let Some((t, u, v)) = triangle(&self.tris[k], o, d, t_min, *t_far) {
                let hit = Hit {
                    t,
                    u,
                    v,
                    tri: self.ids[k],
                    inst: NO_INSTANCE,
                };
                if accept(&hit) {
                    *t_far = t;
                    best = Some(hit);
                    return any;
                }
            }
            false
        });
        best
    }
}

/// The nearest point `closest_point` found: its squared distance, the point, and the triangle's index in the input.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Closest {
    pub distance_squared: f32,
    pub point: Vec3,
    pub tri: u32,
}

/// The squared distance from `p` to child `i`'s box of a 4-wide node (0 inside).
#[inline]
fn box_distance_squared(w: &Wide, i: usize, p: Vec3) -> f32 {
    let mut d = 0.0;
    for k in 0..3 {
        let v = p[k];
        let e = if v < w.min[k][i] {
            w.min[k][i] - v
        } else if v > w.max[k][i] {
            v - w.max[k][i]
        } else {
            0.0
        };
        d += e * e;
    }
    d
}

/// The point of the triangle `v0, v0 + e1, v0 + e2` nearest to `p` (Ericson, "Real-Time Collision Detection", §5.1.5:
/// the Voronoi regions of the vertices, then the edges, then the face).
#[inline]
fn closest_on_triangle(tri: &[Vec3; 3], p: Vec3) -> Vec3 {
    let [a, ab, ac] = *tri;
    let ap = p - a;
    let d1 = ab.dot(ap);
    let d2 = ac.dot(ap);
    if d1 <= 0.0 && d2 <= 0.0 {
        return a;
    }
    let b = a + ab;
    let bp = p - b;
    let d3 = ab.dot(bp);
    let d4 = ac.dot(bp);
    if d3 >= 0.0 && d4 <= d3 {
        return b;
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        let v = d1 / (d1 - d3);
        return a + ab * v;
    }
    let c = a + ac;
    let cp = p - c;
    let d5 = ab.dot(cp);
    let d6 = ac.dot(cp);
    if d6 >= 0.0 && d5 <= d6 {
        return c;
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        let w = d2 / (d2 - d6);
        return a + ac * w;
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0 {
        let w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        return b + (c - b) * w;
    }
    let denom = 1.0 / (va + vb + vc);
    let v = vb * denom;
    let w = vc * denom;
    a + ab * v + ac * w
}

/// Where the ray enters each of a 4-wide node's child boxes within `(t_min, t_max)`, and whether it does. The slab
/// planes are taken near then far by the ray's direction signs (`neg`), so the 4 lanes run the same instructions.
#[inline(always)]
fn entries(
    w: &Wide,
    o: Vec3,
    inv: Vec3,
    neg: [bool; 3],
    t_min: f32,
    t_max: f32,
) -> ([f32; 4], [bool; 4]) {
    let mut t0 = [t_min; 4];
    let mut t1 = [t_max; 4];
    for a in 0..3 {
        let (near, far) = if neg[a] {
            (&w.max[a], &w.min[a])
        } else {
            (&w.min[a], &w.max[a])
        };
        let (oa, ia) = (o[a], inv[a]);
        for i in 0..4 {
            let lo = (near[i] - oa) * ia;
            let hi = (far[i] - oa) * ia;
            // NaN (0 * inf, a ray in a slab's plane) compares false and leaves the interval unchanged.
            if lo > t0[i] {
                t0[i] = lo;
            }
            if hi < t1[i] {
                t1[i] = hi;
            }
        }
    }
    let mut hit = [false; 4];
    for i in 0..4 {
        hit[i] = t0[i] <= t1[i] * 1.000_000_2;
    }
    (t0, hit)
}

/// Möller–Trumbore, both faces.
#[inline]
fn triangle(tri: &[Vec3; 3], o: Vec3, d: Vec3, t_min: f32, t_max: f32) -> Option<(f32, f32, f32)> {
    let [v0, e1, e2] = *tri;
    let p = d.cross(e2);
    let det = e1.dot(p);
    if det.abs() < 1e-20 {
        return None;
    }
    let inv_det = 1.0 / det;
    let s = o - v0;
    let u = s.dot(p) * inv_det;
    if !(0.0..=1.0).contains(&u) {
        return None;
    }
    let q = s.cross(e1);
    let v = d.dot(q) * inv_det;
    if v < 0.0 || u + v > 1.0 {
        return None;
    }
    let t = e2.dot(q) * inv_det;
    if t > t_min && t < t_max {
        Some((t, u, v))
    } else {
        None
    }
}

fn node_from(b: &Aabb, count: u32, offset: u32) -> Node {
    Node {
        min: [b.min.x, b.min.y, b.min.z],
        count,
        max: [b.max.x, b.max.y, b.max.z],
        offset,
    }
}

/// The nodes over `items` (reordered into leaf order) and their bounds. The node list holds no spare capacity.
#[allow(clippy::type_complexity)]
fn build_items(mut items: Vec<BuildTri>) -> (Vec<Wide>, Vec<(u32, u32)>, Vec<BuildTri>, Aabb) {
    let mut nodes = Vec::new();
    let mut bounds = Aabb::EMPTY;
    for it in &items {
        bounds.union(&it.bounds);
    }
    if items.is_empty() {
        nodes.push(Node {
            min: [0.0; 3],
            count: 0,
            max: [0.0; 3],
            offset: 0,
        });
    } else {
        let n = items.len();
        build_range(&mut items, 0, n, &mut nodes);
    }
    let mut wide = Vec::with_capacity(nodes.len() / 3 + 1);
    let mut leaves = Vec::with_capacity(nodes.len() / 2 + 1);
    if items.is_empty() {
        // No items: one node with no children, which no ray enters.
        wide.push(Wide {
            min: [[f32::INFINITY; 4]; 3],
            max: [[f32::NEG_INFINITY; 4]; 3],
            link: [EMPTY; 4],
        });
    } else {
        collapse(&nodes, 0, &mut wide, &mut leaves);
    }
    drop(nodes);
    wide.shrink_to_fit();
    leaves.shrink_to_fit();
    (wide, leaves, items, bounds)
}

/// The 4-wide node over binary node `root` (pushed at the end of `wide`, then its subtrees): its children are the
/// binary tree's nodes up to two levels down, a child opened while there is room, the largest by surface area first,
/// as it is the likeliest to be entered.
fn collapse(
    nodes: &[Node],
    root: usize,
    wide: &mut Vec<Wide>,
    leaves: &mut Vec<(u32, u32)>,
) -> u32 {
    let area = |n: &Node| {
        let d = [
            n.max[0] - n.min[0],
            n.max[1] - n.min[1],
            n.max[2] - n.min[2],
        ];
        d[0] * d[1] + d[1] * d[2] + d[2] * d[0]
    };
    let mut kids = [0usize; 4];
    let mut n;
    if nodes[root].count > 0 {
        kids[0] = root;
        n = 1;
    } else {
        kids[0] = root + 1;
        kids[1] = nodes[root].offset as usize;
        n = 2;
        while n < 4 {
            let open = (0..n)
                .filter(|&i| nodes[kids[i]].count == 0)
                .max_by(|&a, &b| area(&nodes[kids[a]]).total_cmp(&area(&nodes[kids[b]])));
            let Some(i) = open else {
                break;
            };
            let k = kids[i];
            kids[i] = k + 1;
            kids[n] = nodes[k].offset as usize;
            n += 1;
        }
    }
    let index = wide.len();
    wide.push(Wide {
        min: [[f32::INFINITY; 4]; 3],
        max: [[f32::NEG_INFINITY; 4]; 3],
        link: [EMPTY; 4],
    });
    for (i, &k) in kids[..n].iter().enumerate() {
        let node = &nodes[k];
        let link = if node.count > 0 {
            leaves.push((node.offset, node.count));
            LEAF | (leaves.len() - 1) as u32
        } else {
            collapse(nodes, k, wide, leaves)
        };
        let w = &mut wide[index];
        for a in 0..3 {
            w.min[a][i] = node.min[a];
            w.max[a][i] = node.max[a];
        }
        w.link[i] = link;
    }
    index as u32
}

/// Builds the node for `items[start..end]` at the end of `nodes`, then its subtree.
fn build_range(items: &mut [BuildTri], start: usize, end: usize, nodes: &mut Vec<Node>) {
    let mut bounds = Aabb::EMPTY;
    let mut cb = Aabb::EMPTY;
    for it in &items[start..end] {
        bounds.union(&it.bounds);
        cb.grow(it.centroid);
    }
    let index = nodes.len();
    let count = end - start;
    nodes.push(node_from(&bounds, count as u32, start as u32));
    if count <= 2 {
        return;
    }
    // Binned SAH over the axis of largest centroid extent first, then the others.
    let extent = cb.max - cb.min;
    let mut best: Option<(usize, usize, f32)> = None; // (axis, split bin, cost)
    for axis in 0..3 {
        let size = extent[axis];
        if size.is_nan() || size <= 0.0 {
            continue;
        }
        let mut bin_bounds = [Aabb::EMPTY; BINS];
        let mut bin_count = [0usize; BINS];
        let scale = BINS as f32 / size;
        for it in &items[start..end] {
            let b = (((it.centroid[axis] - cb.min[axis]) * scale) as usize).min(BINS - 1);
            bin_count[b] += 1;
            bin_bounds[b].union(&it.bounds);
        }
        let mut left_area = [0.0f32; BINS];
        let mut left_count = [0usize; BINS];
        let mut acc = Aabb::EMPTY;
        let mut c = 0;
        for i in 0..BINS - 1 {
            acc.union(&bin_bounds[i]);
            c += bin_count[i];
            left_area[i] = acc.area();
            left_count[i] = c;
        }
        let mut acc = Aabb::EMPTY;
        let mut c = 0;
        for i in (1..BINS).rev() {
            acc.union(&bin_bounds[i]);
            c += bin_count[i];
            let lc = left_count[i - 1];
            if lc == 0 || c == 0 {
                continue;
            }
            let cost = left_area[i - 1] * lc as f32 + acc.area() * c as f32;
            if best.is_none_or(|(_, _, b)| cost < b) {
                best = Some((axis, i, cost));
            }
        }
    }
    let parent_area = bounds.area().max(1e-30);
    let leaf_cost = count as f32;
    let Some((axis, split, cost)) = best else {
        // Every centroid coincides: keep as a leaf (MAX_LEAF can't be honoured).
        return;
    };
    let split_cost = TRAVERSAL_COST + cost / parent_area;
    if split_cost >= leaf_cost && count <= MAX_LEAF {
        return;
    }
    let size = extent[axis];
    let scale = BINS as f32 / size;
    let min = cb.min[axis];
    let bin_of = |it: &BuildTri| (((it.centroid[axis] - min) * scale) as usize).min(BINS - 1);
    // Partition in place.
    let mut i = start;
    let mut j = end;
    while i < j {
        if bin_of(&items[i]) < split {
            i += 1;
        } else {
            j -= 1;
            items.swap(i, j);
        }
    }
    let mid = if i == start || i == end {
        start + count / 2
    } else {
        i
    };
    nodes[index].count = 0;
    build_range(items, start, mid, nodes);
    let right = nodes.len() as u32;
    nodes[index].offset = right;
    build_range(items, mid, end, nodes);
}
