//! The kernels' twin (task D8b′): every test and step of `shaders/kinds/clusters_*.wgsl` and `pyramid.wgsl` as a
//! pure function over the same words ([`super::layout`]), in the kernels' order. The WGSL is written from these
//! functions line for line (a function here has the same name there), and what a GPU must answer for a scene is what
//! [`cull`] answers: the null device runs no kernel, so the kinds' tests and the browser case read their counts from
//! here.
//!
//! The tests are `src/engine/render/clusters/kernels/shared.ts`' (the box through a matrix after Arvo, the planes
//! with their slack, the smallest size, the error in pixels, the pyramid test), with two differences the core's
//! frame makes, both in [`occluded`]: the pyramid is the core's (its level 0 half the view's depth, its row 0 the
//! top of the picture, device depth in it: `passes/kinds/pyramid.rs`), and an orthographic view is tested too
//! (the TypeScript's `p.w <= near` leaves every box of one in).
//!
//! Not SIMD: nothing here runs in a frame.

use alloc::vec::Vec;

use super::layout::*;

fn f(words: &[u32], at: usize) -> f32 {
    f32::from_bits(words[at])
}

fn vec3(words: &[u32], at: usize) -> [f32; 3] {
    [f(words, at), f(words, at + 1), f(words, at + 2)]
}

fn mat(words: &[u32], at: usize) -> [f32; 16] {
    core::array::from_fn(|i| f(words, at + i))
}

/// `m * (p, 1)`, column-major.
fn transform(m: &[f32; 16], p: [f32; 3]) -> [f32; 4] {
    core::array::from_fn(|r| m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r])
}

/// A box in world space.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub lo: [f32; 3],
    pub hi: [f32; 3],
}

/// The world box of a local box (`toWorld`): the centre through the matrix, the half extents through the matrix's
/// absolute axes.
pub fn to_world(m: &[f32; 16], lo: [f32; 3], hi: [f32; 3]) -> Bounds {
    let mid = core::array::from_fn(|i| (lo[i] + hi[i]) * 0.5);
    let centre = transform(m, mid);
    let e: [f32; 3] = core::array::from_fn(|i| (hi[i] - lo[i]) * 0.5);
    let extent: [f32; 3] =
        core::array::from_fn(|r| m[r].abs() * e[0] + m[4 + r].abs() * e[1] + m[8 + r].abs() * e[2]);
    Bounds {
        lo: core::array::from_fn(|i| centre[i] - extent[i]),
        hi: core::array::from_fn(|i| centre[i] + extent[i]),
    }
}

/// Whether the box reaches inside every plane of the view (`inPlanes`).
pub fn in_planes(view: &[u32], b: &Bounds) -> bool {
    let count = view[VIEW_PLANE_COUNT].min(MAX_PLANES) as usize;
    for p in 0..count {
        let at = VIEW_PLANES + p * 4;
        let mut d = f(view, at + 3) + 0.001;
        for i in 0..3 {
            let n = f(view, at + i);
            d += n * if n >= 0.0 { b.hi[i] } else { b.lo[i] };
        }
        if d < 0.0 {
            return false;
        }
    }
    true
}

/// Whether the box is at least the view's smallest size (`bigEnough`).
pub fn big_enough(view: &[u32], b: &Bounds) -> bool {
    let least = f(view, VIEW_MIN_SIZE);
    if least <= 0.0 {
        return true;
    }
    let mut half2 = 0.0;
    let mut away2 = 0.0;
    for i in 0..3 {
        let half = (b.hi[i] - b.lo[i]) * 0.5;
        let away = b.lo[i] + half - f(view, VIEW_EYE + i);
        half2 += half * half;
        away2 += away * away;
    }
    // a cascade's rule (R113a): a radius in metres, whatever the distance
    if view[VIEW_FLAGS] & VIEW_SIZE_FIXED != 0 {
        return half2 >= least * least;
    }
    half2 >= least * least * away2
}

/// An error of `error` (model units) at the sphere, in the view's pixels (`errorPixels`).
pub fn error_pixels(view: &[u32], instance: &[u32], sphere: [f32; 4], error: f32) -> f32 {
    let s = f(instance, INSTANCE_ERROR_SCALE);
    let pixels = error * s * f(view, VIEW_PIXEL_SCALE);
    if view[VIEW_FLAGS] & VIEW_ORTHOGRAPHIC != 0 {
        return pixels;
    }
    let centre = transform(&mat(instance, INSTANCE_WORLD), [sphere[0], sphere[1], sphere[2]]);
    if view[VIEW_FLAGS] & VIEW_LOCAL != 0 {
        return pixels / local_distance(view, [centre[0], centre[1], centre[2]], sphere[3] * s);
    }
    let mut d2 = 0.0;
    for i in 0..3 {
        let d = f(view, VIEW_EYE + i) - centre[i];
        d2 += d * d;
    }
    pixels / (libm::sqrtf(d2) - sphere[3] * s).max(f(view, VIEW_NEAR))
}

/// The distance a local map's error is divided by (`local_distance`; task K49): the sphere's least depth along the
/// map's axis times the least cosine of the angles its points are seen at.
///
/// A map's texels are even on its plane, not over the angle: a small error `e` across the ray to a point `depth` metres
/// along the axis and `a` off it moves the point `e / (depth × cos a)` on the plane one metre away. So the largest
/// number of texels an error in the sphere spans is by its least depth and its widest angle, as Nanite's
/// `GetProjectedEdgeScales` bounds it (`MinZ × MinCosAngle`; from memory, not re-read). No angle counts past the map's
/// corner ([`VIEW_CORNER`]): what is outside the map has no texel. A sphere inside another has the larger distance,
/// so a cluster's error is never seen where the hierarchy's above it is not, and the cut has no crack.
pub fn local_distance(view: &[u32], centre: [f32; 3], radius: f32) -> f32 {
    let clip = mat(view, VIEW_CLIP);
    let depth = transform(&clip, centre)[3];
    let mut far2 = 0.0;
    for i in 0..3 {
        let away = centre[i] - f(view, VIEW_EYE + i);
        far2 += away * away;
    }
    let tangent2 = far2 - radius * radius;
    let mut cosine = f(view, VIEW_CORNER);
    // (the light is inside the sphere: every angle is, and the corner's is the widest the map has)
    if tangent2 > 0.0 {
        // cos(a + b): `a` the centre's angle from the axis, `b` the sphere's half angle about it
        let beside = libm::sqrtf((far2 - depth * depth).max(0.0));
        cosine = cosine.max((depth * libm::sqrtf(tangent2) - beside * radius) / far2);
    }
    (depth - radius).max(f(view, VIEW_NEAR)) * cosine
}

/// Whether the error cannot be seen in the view (`imperceptible`).
pub fn imperceptible(view: &[u32], instance: &[u32], sphere: [f32; 4], error: f32) -> bool {
    error_pixels(view, instance, sphere, error) < f(view, VIEW_PIXEL_ERROR)
}

/// A pyramid texel's depth as metres from the camera's plane.
pub fn metres(view: &[u32], depth: f32) -> f32 {
    let linear = depth * f(view, VIEW_UNPROJECT_A) + f(view, VIEW_UNPROJECT_B);
    if view[VIEW_FLAGS] & VIEW_ORTHOGRAPHIC != 0 {
        linear
    } else {
        1.0 / linear
    }
}

/// Whether the view tests the instance against the pyramid (`testsOcclusion`): the view's block says so, the
/// instance may be hidden, an early cull only when the late kernels ran the frame before (`late_ran`: what it
/// keeps back is drawn by them alone), and only against a pyramid that was written (its coarsest texel is not 0).
pub fn tests_occlusion(view: &[u32], flags: u32, late_ran: bool, pyramid: &[f32]) -> bool {
    if view[VIEW_FLAGS] & VIEW_OCCLUSION == 0
        || flags & INSTANCE_OCCLUDABLE == 0
        || view[VIEW_PYRAMID_WIDTH] == 0
    {
        return false;
    }
    if view[VIEW_PHASE] != PHASE_LATE && !late_ran {
        return false;
    }
    pyramid
        .get(view[VIEW_PYRAMID_TOP] as usize)
        .is_some_and(|&depth| depth != 0.0)
}

/// Whether the box is behind the pyramid everywhere it covers (`occluded`). `pyramid` is the whole pyramid buffer;
/// the view's levels start at its `VIEW_PYRAMID_FIRST`. A box that crosses the camera's plane or the picture's edge
/// is never occluded.
pub fn occluded(view: &[u32], b: &Bounds, late: bool, pyramid: &[f32]) -> bool {
    let clip = mat(view, if late { VIEW_CLIP } else { VIEW_PYRAMID_CLIP });
    let near = f(view, VIEW_NEAR);
    let orthographic = view[VIEW_FLAGS] & VIEW_ORTHOGRAPHIC != 0;
    let mut least = [2.0f32; 2];
    let mut most = [-2.0f32; 2];
    let mut nearest = 1e30f32;
    for c in 0..8u32 {
        let corner = [
            if c & 1 != 0 { b.hi[0] } else { b.lo[0] },
            if c & 2 != 0 { b.hi[1] } else { b.lo[1] },
            if c & 4 != 0 { b.hi[2] } else { b.lo[2] },
        ];
        let p = transform(&clip, corner);
        let distance = if orthographic {
            metres(view, p[2])
        } else {
            p[3]
        };
        if distance <= near {
            return false;
        }
        let at = [p[0] / p[3], p[1] / p[3]];
        for i in 0..2 {
            least[i] = least[i].min(at[i]);
            most[i] = most[i].max(at[i]);
        }
        nearest = nearest.min(distance);
    }
    if least[0] < -1.0 || least[1] < -1.0 || most[0] > 1.0 || most[1] > 1.0 {
        return false;
    }
    let width = view[VIEW_PYRAMID_WIDTH];
    let height = view[VIEW_PYRAMID_HEIGHT];
    // the pyramid's level 0 is half the depth; its row 0 is the top of the picture (clip y = 1). The box is put in
    // half pixels: pixel `p` is in level 0's texel `min(p >> 1, last)` and in level `l`'s `min(p >> (l + 1), last)`
    // (the last texel of a row takes an odd edge's extra pixels), so half the picture's size it is, and not the
    // level's extent, which for an odd size is half a texel short and left a box's last column unread (the
    // review's K7)
    let size = [width as f32 * 0.5, height as f32 * 0.5];
    let start = [(least[0] * 0.5 + 0.5) * size[0], (0.5 - most[1] * 0.5) * size[1]];
    let end = [(most[0] * 0.5 + 0.5) * size[0], (0.5 - least[1] * 0.5) * size[1]];
    let across = (end[0] - start[0]).max(end[1] - start[1]);
    let levels = pyramid_levels(width, height);
    let level = (libm::ceilf(libm::log2f(across.max(1.0))) as u32).min(levels - 1);
    let last = [pyramid_extent(width, level) - 1, pyramid_extent(height, level) - 1];
    let p0 = [(start[0] as u32 >> level).min(last[0]), (start[1] as u32 >> level).min(last[1])];
    let p1 = [(end[0] as u32 >> level).min(last[0]), (end[1] as u32 >> level).min(last[1])];
    let row = last[0] + 1;
    let first = view[VIEW_PYRAMID_FIRST] + pyramid_start(width, height, level);
    let mut far = 0.0f32;
    for y in p0[1]..=p1[1] {
        for x in p0[0]..=p1[0] {
            far = far.max(pyramid[(first + y * row + x) as usize]);
        }
    }
    nearest > metres(view, far) * 1.002 + 0.05
}

/// Builds the pyramid of a `width` × `height` depth (`depth`, row 0 the top, 0 near and 1 far) into `out`
/// (`pyramid_texels(width, height)` texels): the twin of `pyramid.wgsl`. Each texel is the farthest depth of the
/// texels of the level before that it covers: the four under it, and where that level's width or height is odd, the
/// column or row past them too (the last texel of a row or column takes the odd edge's extra texels), so no depth is
/// ever left out of the levels above it.
pub fn pyramid_build(depth: &[f32], width: u32, height: u32, out: &mut Vec<f32>) {
    out.clear();
    let levels = pyramid_levels(width, height);
    for level in 0..levels {
        // the level before: the depth itself for level 0
        let (sw, sh) = if level == 0 {
            (width, height)
        } else {
            (pyramid_extent(width, level - 1), pyramid_extent(height, level - 1))
        };
        let source_first = if level == 0 {
            0
        } else {
            pyramid_start(width, height, level - 1) as usize
        };
        let w = pyramid_extent(width, level);
        let h = pyramid_extent(height, level);
        for y in 0..h {
            for x in 0..w {
                let (x0, y0) = ((x * 2).min(sw - 1), (y * 2).min(sh - 1));
                let x1 = if x == w - 1 { sw - 1 } else { x0 + 1 };
                let y1 = if y == h - 1 { sh - 1 } else { y0 + 1 };
                let mut far = 0.0f32;
                for sy in y0..=y1 {
                    for sx in x0..=x1 {
                        let at = (sy * sw + sx) as usize;
                        far = far.max(if level == 0 {
                            depth[at]
                        } else {
                            out[source_first + at]
                        });
                    }
                }
                out.push(far);
            }
        }
    }
}

/// The scene's tables as the kernels bind them.
#[derive(Clone, Copy, Debug)]
pub struct Scene<'a> {
    pub nodes: &'a [u32],
    pub groups: &'a [u32],
    pub clusters: &'a [u32],
    pub instances: &'a [u32],
    pub bin_map: &'a [u32],
    /// The late state's `LATE_STATE_RAN`: whether the late kernels ran the frame before.
    pub late_ran: bool,
}

/// The room of a view's queues, in items.
#[derive(Clone, Copy, Debug)]
pub struct Room {
    pub clusters: u32,
    pub late_instances: u32,
    pub late_nodes: u32,
    pub late_clusters: u32,
}

/// What a view's kernels wrote: its queues, its bins and their arguments, its part of the draw list, its counters,
/// its dispatch sizes, and the marks it set.
#[derive(Clone, Debug, Default)]
pub struct Culled {
    /// By queue (`QUEUE_*`): the items kept, and the items there was no room for.
    pub queues: [Vec<[u32; 2]>; QUEUES_A_VIEW as usize],
    pub dropped: [u32; QUEUES_A_VIEW as usize],
    pub counters: [u32; COUNTERS_WORDS],
    /// By bin of the view: count, start (a slot of the draw list), cursor, before. The early phase's.
    pub bins: Vec<[u32; BIN_WORDS]>,
    /// By bin of the view: its indirect arguments.
    pub args: Vec<[u32; DRAW_ARGS_WORDS]>,
    /// The view's late bins and their arguments ([`cull_late`]).
    pub late_bins: Vec<[u32; BIN_WORDS]>,
    pub late_args: Vec<[u32; DRAW_ARGS_WORDS]>,
    /// The view's slots of the draw list, from its `VIEW_VISIBLE_FIRST`: the early phase's, bin after bin, then
    /// the late phase's.
    pub list: Vec<[u32; 2]>,
    /// The cut's and the scatter's workgroups (x; y and z are 1).
    pub cut_groups: u32,
    pub scatter_groups: u32,
    /// The marks, `marks_words(groups)` words.
    pub marks: Vec<u32>,
}

impl Culled {
    fn push(&mut self, queue: u32, room: u32, item: [u32; 2]) -> bool {
        let q = queue as usize;
        if self.queues[q].len() as u32 >= room {
            self.dropped[q] += 1;
            return false;
        }
        self.queues[q].push(item);
        true
    }

    /// The triangles the view's bins draw.
    pub fn triangles(&self) -> u32 {
        self.counters[COUNTER_TRIANGLES]
    }
}

fn instance_of<'a>(scene: &Scene<'a>, i: u32) -> &'a [u32] {
    &scene.instances[i as usize * INSTANCE_WORDS..][..INSTANCE_WORDS]
}

/// Whether the instance is where it was: its two matrices compared as numbers, as the kernel compares them
/// (`clusters_walk.wgsl` `still`), so a zero of either sign is the same place and a NaN is never still. (Compared as
/// words, a zero that changed its sign read "moved" here and "still" there: register K46, found by K27's tests.)
fn still(instance: &[u32]) -> bool {
    (0..16).all(|k| f32::from_bits(instance[INSTANCE_WORLD + k]) == f32::from_bits(instance[INSTANCE_PREVIOUS + k]))
}

/// The matrix a box is tested against the pyramid through (`seenWorld`): where the instance was when the pyramid
/// was drawn.
fn seen_world(instance: &[u32], late: bool) -> [f32; 16] {
    mat(instance, if late { INSTANCE_WORLD } else { INSTANCE_PREVIOUS })
}

fn push_group(scene: &Scene<'_>, view: &[u32], queue: u32, room: u32, i: u32, g: u32, out: &mut Culled) {
    let group = &scene.groups[g as usize * GROUP_WORDS..][..GROUP_WORDS];
    if group[GROUP_FLAGS] & GROUP_RESIDENT == 0 {
        return;
    }
    // by cause and phase: the walk's own queue, what the early phase keeps back, what the late walk finds
    let which = if queue != QUEUE_LATE_CLUSTERS {
        COUNTER_DROPPED_CLUSTERS
    } else if view[VIEW_PHASE] == PHASE_LATE {
        COUNTER_LATE_DROPPED_CLUSTERS
    } else {
        COUNTER_DROPPED_LATE_CLUSTERS
    };
    for k in 0..group[GROUP_CLUSTERS] {
        if !out.push(queue, room, [i, group[GROUP_FIRST_CLUSTER] + k]) {
            out.counters[which] += 1;
        }
    }
}

/// Walks the hierarchy under `node` for instance `i` (`walk_from`): a thread's loop over its own stack.
fn walk_from(scene: &Scene<'_>, view: &[u32], room: &Room, i: u32, node: u32, pyramid: &[f32], out: &mut Culled) {
    let late = view[VIEW_PHASE] == PHASE_LATE;
    let instance = instance_of(scene, i);
    let world = mat(instance, INSTANCE_WORLD);
    let occlusion = tests_occlusion(view, instance[INSTANCE_FLAGS], scene.late_ran, pyramid);
    let mut stack = [0u32; WALK_STACK as usize];
    let mut top = 1usize;
    stack[0] = node;
    while top > 0 {
        top -= 1;
        let at = stack[top];
        for c in 0..NODE_CHILDREN {
            let slot = &scene.nodes[(at * NODE_CHILDREN + c) as usize * NODE_SLOT_WORDS..][..NODE_SLOT_WORDS];
            let child = slot[NODE_CHILD];
            if child == CHILD_EMPTY {
                continue;
            }
            let sphere = [f(slot, 0), f(slot, 1), f(slot, 2), f(slot, 3)];
            if imperceptible(view, instance, sphere, f(slot, NODE_ERROR)) {
                continue;
            }
            let (lo, hi) = (vec3(slot, NODE_BOX_MIN), vec3(slot, NODE_BOX_MAX));
            if !in_planes(view, &to_world(&world, lo, hi)) {
                continue;
            }
            let leaf = child & CHILD_LEAF != 0;
            if occlusion && occluded(view, &to_world(&seen_world(instance, late), lo, hi), late, pyramid) {
                if late {
                    continue;
                }
                if leaf {
                    push_group(scene, view, QUEUE_LATE_CLUSTERS, room.late_clusters, i, child & !CHILD_LEAF, out);
                } else if !out.push(QUEUE_LATE_NODES, room.late_nodes, [i, child]) {
                    out.counters[COUNTER_DROPPED_LATE_NODES] += 1;
                }
                continue;
            }
            if leaf {
                let queue = if late { QUEUE_LATE_CLUSTERS } else { QUEUE_CLUSTERS };
                let space = if late { room.late_clusters } else { room.clusters };
                push_group(scene, view, queue, space, i, child & !CHILD_LEAF, out);
            } else if top < WALK_STACK as usize {
                stack[top] = child;
                top += 1;
            } else if late {
                out.counters[COUNTER_LATE_DROPPED_NODES] += 1;
            } else {
                out.counters[COUNTER_DROPPED_NODES] += 1;
            }
        }
    }
}

/// Whether the view takes an instance with these flags and this caster texel (`takes`): every one in a camera's view,
/// and in a shadow view one that casts there.
pub fn takes(view: &[u32], flags: u32, caster_texel: f32) -> bool {
    if view[VIEW_BIN_SET] != BIN_SET_SHADOW {
        return true;
    }
    if flags & INSTANCE_CASTS == 0 {
        return false;
    }
    // a map's still view and its moving view split the casters as its passes split the plain ones: a local light's by
    // the local maps' mover rule, a cascade's by its own
    let local = view[VIEW_FLAGS] & VIEW_LOCAL != 0;
    let moving = flags & if local { INSTANCE_LOCAL_MOVING } else { INSTANCE_MOVING } != 0;
    let casters = view[VIEW_CASTERS];
    if (casters == CASTERS_STILL && moving) || (casters == CASTERS_MOVING && !moving) {
        return false;
    }
    // an HLOD proxy casts into the cascades whose texel is at least its own (`casters/cascades.rs`' rule)
    let texel = f(view, VIEW_TEXEL);
    !(texel > 0.0 && texel < caster_texel)
}

/// The walk's thread for instance `i` (`walk`): the instance's tests, then its hierarchy.
fn walk(scene: &Scene<'_>, view: &[u32], room: &Room, i: u32, pyramid: &[f32], out: &mut Culled) {
    let late = view[VIEW_PHASE] == PHASE_LATE;
    let instance = instance_of(scene, i);
    let flags = instance[INSTANCE_FLAGS];
    if flags & INSTANCE_HIDDEN != 0 || instance[INSTANCE_LAYERS] & view[VIEW_LAYERS] == 0 {
        return;
    }
    if !takes(view, flags, f(instance, INSTANCE_CASTER_TEXEL)) {
        return;
    }
    // its model's root, which the frame's upload wrote from the store: none for a model the store has not
    let root = instance[INSTANCE_ROOT];
    if root == NONE {
        return;
    }
    let b = Bounds {
        lo: vec3(instance, INSTANCE_BOX_MIN),
        hi: vec3(instance, INSTANCE_BOX_MAX),
    };
    if !in_planes(view, &b) || !big_enough(view, &b) {
        return;
    }
    if tests_occlusion(view, flags, scene.late_ran, pyramid)
        && (late || still(instance))
        && occluded(view, &b, late, pyramid)
    {
        if !late && !out.push(QUEUE_LATE_INSTANCES, room.late_instances, [i, root]) {
            out.counters[COUNTER_DROPPED_LATE_INSTANCES] += 1;
        }
        return;
    }
    out.counters[COUNTER_VISIBLE_INSTANCES] += 1;
    walk_from(scene, view, room, i, root, pyramid, out);
}

/// The late walk's thread for an instance the early walk kept back whole (`walk_late_instances`): its box
/// against this frame's pyramid, then its hierarchy from the root the item names.
fn walk_late_instance(scene: &Scene<'_>, view: &[u32], room: &Room, item: [u32; 2], pyramid: &[f32], out: &mut Culled) {
    let instance = instance_of(scene, item[0]);
    let b = Bounds {
        lo: vec3(instance, INSTANCE_BOX_MIN),
        hi: vec3(instance, INSTANCE_BOX_MAX),
    };
    if tests_occlusion(view, instance[INSTANCE_FLAGS], scene.late_ran, pyramid)
        && occluded(view, &b, true, pyramid)
    {
        return;
    }
    out.counters[COUNTER_VISIBLE_INSTANCES] += 1;
    walk_from(scene, view, room, item[0], item[1], pyramid, out);
}

/// The late walk's thread for a node the early walk kept back (`walk_late_nodes`): its children again.
fn walk_late_node(scene: &Scene<'_>, view: &[u32], room: &Room, item: [u32; 2], pyramid: &[f32], out: &mut Culled) {
    walk_from(scene, view, room, item[0], item[1], pyramid, out);
}

/// The bin of the view an instance's cluster draws in ([`NONE`]: none).
pub fn bin_of(scene: &Scene<'_>, view: &[u32], instance: &[u32], packed: u32) -> u32 {
    let surface = (packed >> SURFACE_SHIFT) & SURFACE_MASK;
    let entry = (instance[INSTANCE_FIRST_BIN] + surface) as usize * BIN_MAP_WORDS + view[VIEW_BIN_SET] as usize;
    match scene.bin_map.get(entry) {
        Some(&bin) if bin < view[VIEW_BINS] => bin,
        _ => NONE,
    }
}

/// Whether a drawn cluster asks for the group that refines it (`wants_finer`): it has one, the group is not in the
/// pool, and the cluster's own error can be seen.
pub fn wants_finer(packed: u32, refined: u32, fine_enough: bool) -> bool {
    refined != NONE && packed & FINER_RESIDENT == 0 && !fine_enough
}

/// The cut's thread for one item of the cluster queue (`cut`): the cluster is drawn when its own error cannot be
/// seen or nothing finer is in the pool, it reaches inside the planes, and it is not behind the pyramid.
fn cut(scene: &Scene<'_>, view: &[u32], room: &Room, item: [u32; 2], pyramid: &[f32], out: &mut Culled) {
    out.counters[COUNTER_TESTED_CLUSTERS] += 1;
    let late = view[VIEW_PHASE] == PHASE_LATE;
    let instance = instance_of(scene, item[0]);
    let cluster = &scene.clusters[item[1] as usize * CLUSTER_WORDS..][..CLUSTER_WORDS];
    let packed = cluster[CLUSTER_PACKED];
    let refined = cluster[CLUSTER_REFINED];
    let finer = packed & FINER_RESIDENT != 0;
    let mut fine_enough = true;
    if finer || refined != NONE {
        let sphere = [f(cluster, 0), f(cluster, 1), f(cluster, 2), f(cluster, 3)];
        fine_enough = imperceptible(view, instance, sphere, f(cluster, CLUSTER_ERROR));
    }
    if finer && !fine_enough {
        return;
    }
    let (lo, hi) = (vec3(cluster, CLUSTER_BOX_MIN), vec3(cluster, CLUSTER_BOX_MAX));
    if !in_planes(view, &to_world(&mat(instance, INSTANCE_WORLD), lo, hi)) {
        return;
    }
    if tests_occlusion(view, instance[INSTANCE_FLAGS], scene.late_ran, pyramid)
        && occluded(view, &to_world(&seen_world(instance, late), lo, hi), late, pyramid)
    {
        if !late && !out.push(QUEUE_LATE_CLUSTERS, room.late_clusters, item) {
            out.counters[COUNTER_DROPPED_LATE_CLUSTERS] += 1;
        }
        return;
    }
    let bin = bin_of(scene, view, instance, packed);
    if bin == NONE {
        return;
    }
    if !out.push(QUEUE_VISIBLE, view[VIEW_VISIBLE_CAPACITY], item) {
        let which = if late { COUNTER_LATE_DROPPED_VISIBLE } else { COUNTER_DROPPED_VISIBLE };
        out.counters[which] += 1;
        return;
    }
    // the phase's bins: the view's block names the late ones for the late phase
    let bins = if late { &mut out.late_bins } else { &mut out.bins };
    bins[bin as usize][BIN_COUNT] += 1;
    let group = cluster[CLUSTER_GROUP];
    out.marks[mark_word(0, group, MARK_DRAWN) as usize] |= mark_bit(group);
    if wants_finer(packed, refined, fine_enough) {
        out.marks[mark_word(0, refined, MARK_WANTED) as usize] |= mark_bit(refined);
        out.counters[COUNTER_WANTED] += 1;
    }
    out.counters[COUNTER_VISIBLE_CLUSTERS] += 1;
    out.counters[COUNTER_TRIANGLES] += packed & TRIANGLES_MASK;
}

/// The bins' starts and arguments (`prefix`): bin after bin from the view's first slot; a bin's draw is
/// [`DRAW_VERTICES`] vertices an instance, its first vertex the bin's place in the frame times that (the vertex
/// stage finds its bin by it: the device draws an indirect draw from instance 0).
///
/// The late phase's bins (the view's late block) start after the early phase's clusters, which are the first of
/// the visible queue ([`drawn_before`]).
fn prefix(view: &[u32], out: &mut Culled) {
    let late = view[VIEW_PHASE] == PHASE_LATE;
    let before = drawn_before(view, out);
    let mut running = view[VIEW_VISIBLE_FIRST] + before;
    let (bins, args) = if late {
        (&mut out.late_bins, &mut out.late_args)
    } else {
        (&mut out.bins, &mut out.args)
    };
    for (b, bin) in bins.iter_mut().enumerate() {
        bin[BIN_START] = running;
        bin[BIN_BEFORE] = before;
        bin[BIN_CURSOR] = 0;
        args[b] = [
            DRAW_VERTICES,
            bin[BIN_COUNT],
            (view[VIEW_FIRST_BIN] + b as u32) * DRAW_VERTICES,
            0,
        ];
        running += bin[BIN_COUNT];
    }
}

/// The clusters of the view the phase before this one put in the visible queue (`drawn_before`): none for the
/// early phase; for the late phase the queue's items less the late bins' own.
fn drawn_before(view: &[u32], out: &Culled) -> u32 {
    if view[VIEW_PHASE] != PHASE_LATE {
        return 0;
    }
    let own: u32 = out.late_bins.iter().map(|bin| bin[BIN_COUNT]).sum();
    let queued = out.queues[QUEUE_VISIBLE as usize].len() as u32;
    queued.max(own) - own
}

/// The scatter (`scatter`): each cluster to draw into its bin's next slot. The late phase's leaves the early
/// phase's clusters, the first of the queue, where they are.
fn scatter(scene: &Scene<'_>, view: &[u32], out: &mut Culled) {
    let late = view[VIEW_PHASE] == PHASE_LATE;
    let total = out.queues[QUEUE_VISIBLE as usize].len();
    out.list.resize(total, [NONE, NONE]);
    let bins = if late { &mut out.late_bins } else { &mut out.bins };
    let Some(before) = bins.first().map(|bin| bin[BIN_BEFORE] as usize) else {
        return;
    };
    for t in before..total {
        let item = out.queues[QUEUE_VISIBLE as usize][t];
        let instance = instance_of(scene, item[0]);
        let packed = scene.clusters[item[1] as usize * CLUSTER_WORDS + CLUSTER_PACKED];
        let bin = bin_of(scene, view, instance, packed) as usize;
        let at = bins[bin][BIN_START] + bins[bin][BIN_CURSOR];
        bins[bin][BIN_CURSOR] += 1;
        out.list[(at - view[VIEW_VISIBLE_FIRST]) as usize] = item;
    }
}

/// A view's early phase, in the kernels' order: clear, walk, cut, prefix, scatter. `groups` is the scene's group
/// count (the marks' size); `pyramid` the pyramid buffer (empty where the view tests none).
pub fn cull(scene: &Scene<'_>, view: &[u32], room: &Room, groups: u32, pyramid: &[f32]) -> Culled {
    let mut out = Culled::default();
    let bins = view[VIEW_BINS] as usize;
    out.bins.resize(bins, [0; BIN_WORDS]);
    out.args.resize(bins, [0; DRAW_ARGS_WORDS]);
    out.marks.resize(marks_words(groups), 0);
    let instances = (view[VIEW_INSTANCES] as usize).min(scene.instances.len() / INSTANCE_WORDS);
    for i in 0..instances as u32 {
        walk(scene, view, room, i, pyramid, &mut out);
    }
    out.cut_groups = (out.queues[QUEUE_CLUSTERS as usize].len() as u32).div_ceil(WORKGROUP);
    for t in 0..out.queues[QUEUE_CLUSTERS as usize].len() {
        let item = out.queues[QUEUE_CLUSTERS as usize][t];
        cut(scene, view, room, item, pyramid, &mut out);
    }
    out.scatter_groups = (out.queues[QUEUE_VISIBLE as usize].len() as u32).div_ceil(WORKGROUP);
    prefix(view, &mut out);
    scatter(scene, view, &mut out);
    out
}

/// A view's late phase, in the late kernels' order: the instances and the nodes the early walk kept back, the
/// late queue's clusters (what the early cut kept back and what those walks reached), the late bins' prefix and
/// scatter. `view` is the view's **late** block and `pyramid` this frame's pyramid: the depth the early phase's
/// draws laid. `out` is what [`cull`] answered for the view, and is added to: the counters, the marks, the
/// visible queue and the draw list are both phases', the bins and their arguments the late phase's own
/// ([`Culled::late_bins`]).
pub fn cull_late(scene: &Scene<'_>, view: &[u32], room: &Room, pyramid: &[f32], out: &mut Culled) {
    let bins = view[VIEW_BINS] as usize;
    out.late_bins.clear();
    out.late_bins.resize(bins, [0; BIN_WORDS]);
    out.late_args.clear();
    out.late_args.resize(bins, [0; DRAW_ARGS_WORDS]);
    if view[VIEW_PHASE] != PHASE_LATE {
        return;
    }
    for t in 0..out.queues[QUEUE_LATE_INSTANCES as usize].len() {
        let item = out.queues[QUEUE_LATE_INSTANCES as usize][t];
        walk_late_instance(scene, view, room, item, pyramid, out);
    }
    for t in 0..out.queues[QUEUE_LATE_NODES as usize].len() {
        let item = out.queues[QUEUE_LATE_NODES as usize][t];
        walk_late_node(scene, view, room, item, pyramid, out);
    }
    for t in 0..out.queues[QUEUE_LATE_CLUSTERS as usize].len() {
        let item = out.queues[QUEUE_LATE_CLUSTERS as usize][t];
        cut(scene, view, room, item, pyramid, out);
    }
    out.scatter_groups = (out.queues[QUEUE_VISIBLE as usize].len() as u32).div_ceil(WORKGROUP);
    prefix(view, out);
    scatter(scene, view, out);
}

/// A vertex of a cluster's draw as the vertex pull decodes it (`clusters_pull.wgsl`): position, normal, the stored
/// tangent (xyz, then its handedness; all 0 for a block with none), UV, second UV and (in a coloured bin) the linear colour,
/// white for a block with none.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pulled {
    pub position: [f32; 3],
    pub normal: [f32; 3],
    pub tangent: [f32; 4],
    pub uv: [f32; 2],
    /// The second UV set, the lightmap's; 0 for a block with none.
    pub uv2: [f32; 2],
    pub colour: [f32; 4],
}

fn stream_count(bits: u32) -> u32 {
    (bits & 31).count_ones()
}

fn snorm16(bits: u32) -> f32 {
    let v = if bits >= 32768 { bits as f32 - 65536.0 } else { bits as f32 };
    (v / 32767.0).max(-1.0)
}

/// A unit vector from two snorm16 halves, octahedral (Cigolle et al. 2014, listing 1); 0 is +z.
pub fn octahedral(word: u32) -> [f32; 3] {
    let mut x = snorm16(word & 65535);
    let mut y = snorm16(word >> 16);
    let z = 1.0 - x.abs() - y.abs();
    if z < 0.0 {
        let sx = if x < 0.0 { -1.0 } else { 1.0 };
        let sy = if y < 0.0 { -1.0 } else { 1.0 };
        let fx = (1.0 - y.abs()) * sx;
        y = (1.0 - x.abs()) * sy;
        x = fx;
    }
    let len = libm::sqrtf(x * x + y * y + z * z);
    [x / len, y / len, z / len]
}

/// The geometry flags a corner of a bin's draw carries (`cluster_bin_flags`): the word of the draw list's header
/// for the bin its vertex index is in (a bin's draw starts at vertex `bin * DRAW_VERTICES`), which holds the bin's
/// material's `geometry_flags`.
pub fn bin_flags(list: &[u32], vertex_index: u32) -> u32 {
    list[(LIST_FLAGS + vertex_index / DRAW_VERTICES) as usize]
}

/// Corner `corner` (0 to [`DRAW_VERTICES`] less 1) of cluster `cluster` (its record's words) from the pool
/// (`cluster_pull`); `None` for a corner of a triangle the cluster has not (the vertex stage gives it no area).
pub fn pull(pool: &[u32], cluster: &[u32], corner: u32) -> Option<Pulled> {
    if corner / 3 >= cluster[CLUSTER_PACKED] & TRIANGLES_MASK {
        return None;
    }
    let byte = cluster[CLUSTER_INDEX] + corner;
    let local = (pool[(byte >> 2) as usize] >> ((byte & 3) * 8)) & 255;
    let block = cluster[CLUSTER_VERTEX];
    let word = |at: u32| pool[(block + at) as usize];
    let streams = word(BLOCK_STREAMS);
    let v = BLOCK_HEADER_WORDS + local * (BLOCK_POSITION_WORDS + stream_count(streams));
    let field = |stream: u32| {
        if streams & stream == 0 {
            0
        } else {
            word(v + BLOCK_POSITION_WORDS + stream_count(streams & (stream - 1)))
        }
    };
    let (w0, w1) = (word(v), word(v + 1));
    let cell = f32::from_bits(word(BLOCK_STEP));
    let grid = [
        (w0 & 0x1f_ffff) as f32,
        ((w0 >> 21) | ((w1 & 1023) << 11)) as f32,
        (w1 >> 10) as f32,
    ];
    let uv = field(STREAM_UV);
    let uv2 = field(STREAM_LIGHTMAP_UV);
    let tangent = if streams & STREAM_TANGENT == 0 {
        [0.0; 4]
    } else {
        let word = field(STREAM_TANGENT);
        let [x, y, z] = octahedral(word);
        [x, y, z, if word & TANGENT_SIGN_BIT != 0 { -1.0 } else { 1.0 }]
    };
    Some(Pulled {
        position: core::array::from_fn(|i| f32::from_bits(word(BLOCK_ORIGIN + i as u32)) + grid[i] * cell),
        normal: octahedral(field(STREAM_NORMAL)),
        tangent,
        uv: [
            f32::from_bits(word(BLOCK_UV_ORIGIN)) + (uv & 65535) as f32 * f32::from_bits(word(BLOCK_UV_STEP)),
            f32::from_bits(word(BLOCK_UV_ORIGIN + 1))
                + (uv >> 16) as f32 * f32::from_bits(word(BLOCK_UV_STEP + 1)),
        ],
        uv2: [uv2 & 65535, uv2 >> 16].map(|half| half as f32 / 65535.0),
        colour: if streams & STREAM_COLOR == 0 {
            [1.0; 4]
        } else {
            field(STREAM_COLOR).to_le_bytes().map(|byte| f32::from(byte) / 255.0)
        },
    })
}
