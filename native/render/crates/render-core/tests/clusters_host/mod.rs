//! What the clusters' tests share (task D8b′): a small cluster model in the kernels' words, a view's block and an
//! instance record, built the way the host builds them.
//!
//! **The model** ([`Model::two_levels`]): one surface or two, three groups. Groups 0 and 1 are the finest level
//! (two clusters each, error 0, nothing finer); group 2 is the level above (one cluster, error [`COARSE_ERROR`],
//! refined by group 0) and is the model's last level. The root node has three leaves: groups 0 and 1 with the error
//! of what replaces them ([`COARSE_ERROR`]; group 1 has nothing coarser and carries the terminal error), group 2
//! with the terminal error. Every cluster's box is the unit cube around the model's origin, shifted along x by its
//! group.

#![allow(dead_code)]

use render_core::clusters::layout::*;

pub const COARSE_ERROR: f32 = 0.5;
pub const TERMINAL_ERROR: f32 = 3.402_823_5e38;

/// A model's tables, as one scene's (its records at word 0 of each).
#[derive(Clone, Debug, Default)]
pub struct Model {
    pub models: Vec<u32>,
    pub nodes: Vec<u32>,
    pub groups: Vec<u32>,
    pub clusters: Vec<u32>,
    pub pool: Vec<u32>,
}

fn b(v: f32) -> u32 {
    v.to_bits()
}

fn cluster(centre: [f32; 3], error: f32, triangles: u32, surface: u32, group: u32, refined: u32) -> [u32; CLUSTER_WORDS] {
    let mut c = [0u32; CLUSTER_WORDS];
    c[CLUSTER_SPHERE..CLUSTER_SPHERE + 4].copy_from_slice(&[b(centre[0]), b(centre[1]), b(centre[2]), b(0.9)]);
    for i in 0..3 {
        c[CLUSTER_BOX_MIN + i] = b(centre[i] - 0.5);
        c[CLUSTER_BOX_MAX + i] = b(centre[i] + 0.5);
    }
    c[CLUSTER_ERROR] = b(error);
    c[CLUSTER_PACKED] = triangles | (surface << SURFACE_SHIFT);
    c[CLUSTER_GROUP] = group;
    c[CLUSTER_REFINED] = refined;
    c
}

fn slot(centre: [f32; 3], half: f32, error: f32, child: u32) -> [u32; NODE_SLOT_WORDS] {
    let mut s = [0u32; NODE_SLOT_WORDS];
    s[NODE_SPHERE..NODE_SPHERE + 4].copy_from_slice(&[b(centre[0]), b(centre[1]), b(centre[2]), b(half * 1.8)]);
    for i in 0..3 {
        s[NODE_BOX_MIN + i] = b(centre[i] - half);
        s[NODE_BOX_MAX + i] = b(centre[i] + half);
    }
    s[NODE_ERROR] = b(error);
    s[NODE_CHILD] = child;
    s
}

impl Model {
    /// The module's model. `surfaces` 1: every cluster of surface 0; 2: group 1's clusters of surface 1.
    pub fn two_levels(surfaces: u32) -> Model {
        let mut model = Model::default();
        // clusters 0, 1 (group 0), 2, 3 (group 1), 4 (group 2: group 0 simplified)
        let second = surfaces - 1;
        let list = [
            cluster([0.0, 0.0, 0.0], 0.0, 100, 0, 0, NONE),
            cluster([0.0, 0.0, 0.0], 0.0, 28, 0, 0, NONE),
            cluster([2.0, 0.0, 0.0], 0.0, 64, second, 1, NONE),
            cluster([2.0, 0.0, 0.0], 0.0, 64, second, 1, NONE),
            cluster([0.0, 0.0, 0.0], COARSE_ERROR, 50, 0, 2, 0),
        ];
        for c in list {
            model.clusters.extend_from_slice(&c);
        }
        // the coarse cluster's finer group is in the pool
        model.clusters[4 * CLUSTER_WORDS + CLUSTER_PACKED] |= FINER_RESIDENT;
        for (first, count) in [(0, 2), (2, 2), (4, 1)] {
            model.groups.extend_from_slice(&[first, count, 0, GROUP_RESIDENT]);
        }
        let leaves = [
            slot([0.0, 0.0, 0.0], 0.5, COARSE_ERROR, CHILD_LEAF),
            slot([2.0, 0.0, 0.0], 0.5, TERMINAL_ERROR, CHILD_LEAF | 1),
            slot([0.0, 0.0, 0.0], 0.5, TERMINAL_ERROR, CHILD_LEAF | 2),
        ];
        for s in leaves {
            model.nodes.extend_from_slice(&s);
        }
        for _ in leaves.len()..NODE_CHILDREN as usize {
            model.nodes.extend_from_slice(&slot([0.0; 3], 0.0, 0.0, CHILD_EMPTY));
        }
        model.models.extend_from_slice(&[0, 0, 0, 0, 1, 3, 5, surfaces]);
        model
    }

    /// The model's records as they cross to the core (`clusters::store`): the header, the nodes, the groups, the
    /// clusters, and `pages` (each a first group and a group count). No page is in; cluster `i`'s vertex block starts
    /// [`within`]`(i)[0]` words into its page and its index bytes `within(i)[1]` bytes.
    pub fn block(&self, pages: &[[u32; 2]]) -> Vec<u32> {
        use render_core::clusters::store::*;
        let clusters = (self.clusters.len() / CLUSTER_WORDS) as u32;
        let mut block = vec![0u32; HEADER_WORDS];
        block[0] = RECORDS_MAGIC;
        block[HEADER_NODES] = (self.nodes.len() / RECORD_WORDS[TABLE_NODES]) as u32;
        block[HEADER_GROUPS] = self.group_count();
        block[HEADER_CLUSTERS] = clusters;
        block[HEADER_PAGES] = pages.len() as u32;
        block[HEADER_SURFACES] = self.models[MODEL_SURFACES];
        block.extend_from_slice(&self.nodes);
        for (g, group) in self.groups.chunks_exact(GROUP_WORDS).enumerate() {
            let page = pages
                .iter()
                .position(|page| (page[0]..page[0] + page[1]).contains(&(g as u32)))
                .expect("every group has a page");
            block.extend_from_slice(&[group[GROUP_FIRST_CLUSTER], group[GROUP_CLUSTERS], page as u32, 0]);
        }
        for (i, cluster) in self.clusters.chunks_exact(CLUSTER_WORDS).enumerate() {
            let mut cluster: [u32; CLUSTER_WORDS] = cluster.try_into().expect("a cluster");
            cluster[CLUSTER_PACKED] &= !FINER_RESIDENT;
            [cluster[CLUSTER_VERTEX], cluster[CLUSTER_INDEX]] = within(i as u32);
            block.extend_from_slice(&cluster);
        }
        for page in pages {
            block.extend_from_slice(page);
        }
        block
    }

    /// Takes group 0's page out of the pool: the group is not resident, and the cluster it refines says so.
    pub fn evict_finest(&mut self) {
        self.groups[GROUP_FLAGS] &= !GROUP_RESIDENT;
        self.clusters[4 * CLUSTER_WORDS + CLUSTER_PACKED] &= !FINER_RESIDENT;
    }

    pub fn group_count(&self) -> u32 {
        (self.groups.len() / GROUP_WORDS) as u32
    }
}

/// Where cluster `i` of [`Model::block`]'s model starts in its page: its vertex block in words, its index bytes.
pub fn within(i: u32) -> [u32; 2] {
    [16 * i, 1024 + 8 * i]
}

/// The pages of [`Model::two_levels`] as the host cuts them: the coarse level's group (pinned), then the two finest.
pub const PAGES: [[u32; 2]; 2] = [[2, 1], [0, 2]];
/// A page's bytes in the tests.
pub const PAGE_BYTES: usize = 4096;

pub const IDENTITY: [f32; 16] = [
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

pub fn translation(at: [f32; 3]) -> [f32; 16] {
    let mut m = IDENTITY;
    m[12..15].copy_from_slice(&at);
    m
}

/// An instance of model 0 at `world` (a translation), still, occludable, casting, on layer 1, its surfaces' bins
/// from entry `first_bin` of the bin map. Its box is the model's (x from -0.5 to 2.5) at its place.
pub fn instance(world: [f32; 16], first_bin: u32) -> [u32; INSTANCE_WORDS] {
    let mut i = [0u32; INSTANCE_WORDS];
    for k in 0..16 {
        i[INSTANCE_WORLD + k] = b(world[k]);
        i[INSTANCE_PREVIOUS + k] = b(world[k]);
    }
    let lo = [-0.5, -0.5, -0.5];
    let hi = [2.5, 0.5, 0.5];
    for k in 0..3 {
        i[INSTANCE_BOX_MIN + k] = b(lo[k] + world[12 + k]);
        i[INSTANCE_BOX_MAX + k] = b(hi[k] + world[12 + k]);
    }
    i[INSTANCE_ERROR_SCALE] = b(1.0);
    i[INSTANCE_FIRST_BIN] = first_bin;
    i[INSTANCE_FLAGS] = INSTANCE_CASTS | INSTANCE_OCCLUDABLE;
    i[INSTANCE_LAYERS] = 1;
    i
}

fn multiply(a: &[f32; 16], c: &[f32; 16]) -> [f32; 16] {
    let mut out = [0.0; 16];
    for col in 0..4 {
        for row in 0..4 {
            out[col * 4 + row] = (0..4).map(|k| a[k * 4 + row] * c[col * 4 + k]).sum();
        }
    }
    out
}

/// A local light's map as `clusters::shadow` writes its block (task K49): from `eye` along `forward` (`right` and `up`
/// across it, unit and square to it), the tangent of its half angle `tangent` (1: a cube's face), `map` texels wide,
/// from 0.1 m to `range`; errors under a texel are not seen; one shadow bin; a draw list of 64 slots.
pub fn local_map(eye: [f32; 3], [right, up, forward]: [[f32; 3]; 3], tangent: f32, map: f32, range: f32) -> [u32; VIEW_WORDS] {
    let dot = |a: [f32; 3], c: [f32; 3]| a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
    let near = 0.1f32;
    // a row of the matrix: an axis over the tangent, and the eye's place along it
    let row = |axis: [f32; 3], scale: f32| [axis[0] * scale, axis[1] * scale, axis[2] * scale, -dot(axis, eye) * scale];
    let (x, y, w) = (row(right, 1.0 / tangent), row(up, 1.0 / tangent), row(forward, 1.0));
    let deep = range / (range - near);
    let z = [w[0] * deep, w[1] * deep, w[2] * deep, (w[3] - near) * deep];
    let mut v = [0u32; VIEW_WORDS];
    let planes: [[f32; 4]; 6] = [
        core::array::from_fn(|i| w[i] + x[i]),
        core::array::from_fn(|i| w[i] - x[i]),
        core::array::from_fn(|i| w[i] + y[i]),
        core::array::from_fn(|i| w[i] - y[i]),
        z,
        core::array::from_fn(|i| w[i] - z[i]),
    ];
    for (p, plane) in planes.iter().enumerate() {
        for i in 0..4 {
            v[VIEW_PLANES + p * 4 + i] = b(plane[i]);
        }
    }
    v[VIEW_PLANE_COUNT] = 6;
    for (r, row) in [x, y, z, w].iter().enumerate() {
        for i in 0..4 {
            v[VIEW_CLIP + i * 4 + r] = b(row[i]);
        }
    }
    for i in 0..3 {
        v[VIEW_EYE + i] = b(eye[i]);
    }
    v[VIEW_PIXEL_SCALE] = b(map * 0.5 / tangent);
    v[VIEW_PIXEL_ERROR] = b(1.0);
    v[VIEW_NEAR] = b(near);
    v[VIEW_CORNER] = b(1.0 / (1.0 + 2.0 * tangent * tangent).sqrt());
    v[VIEW_FLAGS] = VIEW_LOCAL;
    v[VIEW_BIN_SET] = BIN_SET_SHADOW;
    v[VIEW_LAYERS] = u32::MAX;
    v[VIEW_VISIBLE_CAPACITY] = 64;
    v[VIEW_INSTANCES] = u32::MAX;
    v[VIEW_BINS] = 1;
    v[VIEW_CASTERS] = CASTERS_ALL;
    v
}

/// The axes of a cube's face, as [`local_map`] takes them: right, up, forward.
pub const FACES: [[[f32; 3]; 3]; 6] = [
    [[0.0, 0.0, -1.0], [0.0, 1.0, 0.0], [1.0, 0.0, 0.0]],
    [[0.0, 0.0, 1.0], [0.0, 1.0, 0.0], [-1.0, 0.0, 0.0]],
    [[1.0, 0.0, 0.0], [0.0, 0.0, -1.0], [0.0, 1.0, 0.0]],
    [[1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, -1.0, 0.0]],
    [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
    [[-1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, -1.0]],
];

pub const NEAR: f32 = 0.1;
pub const FAR: f32 = 1000.0;
/// The view's height in pixels and its vertical field of view (90 degrees: a pixel scale of half the height).
pub const HEIGHT: f32 = 720.0;

/// A camera's view block: at `eye`, looking down -z, 90 degrees high and wide, depth 0 at [`NEAR`] and 1 at
/// [`FAR`]; errors under a pixel are not seen; `bins` bins from the frame's bin `first_bin`; a draw list of 64 slots.
pub fn view(eye: [f32; 3], bins: u32) -> [u32; VIEW_WORDS] {
    let mut projection = [0.0f32; 16];
    projection[0] = 1.0;
    projection[5] = 1.0;
    projection[10] = FAR / (NEAR - FAR);
    projection[11] = -1.0;
    projection[14] = NEAR * FAR / (NEAR - FAR);
    let clip = multiply(&projection, &translation([-eye[0], -eye[1], -eye[2]]));
    let mut v = [0u32; VIEW_WORDS];
    let row = |r: usize| [clip[r], clip[4 + r], clip[8 + r], clip[12 + r]];
    let (r0, r1, r2, r3) = (row(0), row(1), row(2), row(3));
    let planes: [[f32; 4]; 6] = [
        core::array::from_fn(|i| r3[i] + r0[i]),
        core::array::from_fn(|i| r3[i] - r0[i]),
        core::array::from_fn(|i| r3[i] + r1[i]),
        core::array::from_fn(|i| r3[i] - r1[i]),
        r2,
        core::array::from_fn(|i| r3[i] - r2[i]),
    ];
    for (p, plane) in planes.iter().enumerate() {
        let len = (plane[0] * plane[0] + plane[1] * plane[1] + plane[2] * plane[2]).sqrt();
        for i in 0..4 {
            v[VIEW_PLANES + p * 4 + i] = b(plane[i] / len);
        }
    }
    for k in 0..16 {
        v[VIEW_CLIP + k] = b(clip[k]);
        v[VIEW_PYRAMID_CLIP + k] = b(clip[k]);
    }
    for k in 0..3 {
        v[VIEW_EYE + k] = b(eye[k]);
    }
    v[VIEW_PIXEL_SCALE] = b(HEIGHT * 0.5);
    v[VIEW_PIXEL_ERROR] = b(1.0);
    v[VIEW_NEAR] = b(NEAR);
    v[VIEW_PLANE_COUNT] = 6;
    v[VIEW_LAYERS] = 1;
    v[VIEW_VISIBLE_CAPACITY] = 64;
    v[VIEW_INSTANCES] = u32::MAX;
    v[VIEW_BINS] = bins;
    // depth d is 1 / (d * a + b) metres: 1 / NEAR at 0, 1 / FAR at 1
    v[VIEW_UNPROJECT_A] = b(1.0 / FAR - 1.0 / NEAR);
    v[VIEW_UNPROJECT_B] = b(1.0 / NEAR);
    v
}

/// The depth a surface `metres` from the camera's plane has in [`view`]'s projection.
pub fn depth_at(metres: f32) -> f32 {
    (1.0 / metres - 1.0 / NEAR) / (1.0 / FAR - 1.0 / NEAR)
}

/// A bin map for one instance of a model with `surfaces` surfaces: surface `s` in the camera's bin `s` and the
/// shadow maps' bin 0.
pub fn bin_map(surfaces: u32) -> Vec<u32> {
    (0..surfaces).flat_map(|s| [s, 0]).collect()
}
