//! The clusters' cut in a local light's map (task K49, the review's rows K49 and K78), by the CPU twin on the block a
//! spot light's map and each of a point light's six faces has: against a cut found cluster by cluster, with no
//! hierarchy, from the light's geometry alone; and against the error itself, measured by moving points of the surface
//! and projecting them into the map.

mod clusters_host;

use clusters_host::{instance, local_map, translation, Model, FACES};
use render_core::clusters::layout::*;
use render_core::clusters::shadow::texel_error;
use render_core::clusters::twin::{self, Room, Scene};

/// The finest level's clusters along the strip, each a metre wide.
const FINEST: usize = 32;
const LEVELS: usize = 6;
const TERMINAL: f32 = clusters_host::TERMINAL_ERROR;

fn b(v: f32) -> u32 {
    v.to_bits()
}

/// A cluster of [`strip`]: its level, the metres of the strip it covers, its sphere, its error, the cluster it is
/// simplified into (`None` for the last) and its box.
#[derive(Clone, Copy, Debug)]
struct Piece {
    level: usize,
    from: f32,
    to: f32,
    sphere: [f32; 4],
    error: f32,
    parent: Option<usize>,
}

/// A strip 32 m long about the model's origin, a cluster a metre at the finest level, every two of a level simplified
/// into one of the next up to one: spheres that hold those they are made from, and errors that grow with the level.
fn pieces() -> Vec<Piece> {
    let mut out = Vec::new();
    let mut first = 0;
    for level in 0..LEVELS {
        let count = FINEST >> level;
        for i in 0..count {
            let size = (1 << level) as f32;
            let from = i as f32 * size - FINEST as f32 / 2.0;
            let parent = (level + 1 < LEVELS).then_some(first + count + i / 2);
            let error = if level == 0 { 0.0 } else { 0.004 * (1 << (2 * (level - 1))) as f32 };
            // (half the length, and the half metre of the box's other sides)
            let sphere = [from + size / 2.0, 0.0, 0.0, size / 2.0 + 0.5];
            out.push(Piece { level, from, to: from + size, sphere, error, parent });
        }
        first += count;
    }
    out
}

/// [`pieces`] as the kernels' tables: a group is the two clusters simplified into one, a leaf a group, with that one's
/// sphere and error; four leaves a node under one root.
fn strip(pieces: &[Piece]) -> Model {
    let mut model = Model::default();
    let group = |i: usize| i / 2;
    for (i, piece) in pieces.iter().enumerate() {
        let mut c = [0u32; CLUSTER_WORDS];
        c[CLUSTER_SPHERE..CLUSTER_SPHERE + 4].copy_from_slice(&piece.sphere.map(b));
        for (k, (lo, hi)) in [(piece.from, piece.to), (-0.25, 0.25), (-0.25, 0.25)].into_iter().enumerate() {
            c[CLUSTER_BOX_MIN + k] = b(lo);
            c[CLUSTER_BOX_MAX + k] = b(hi);
        }
        c[CLUSTER_ERROR] = b(piece.error);
        c[CLUSTER_PACKED] = 100 | (piece.level as u32) << LEVEL_SHIFT;
        c[CLUSTER_GROUP] = group(i) as u32;
        c[CLUSTER_REFINED] = pieces.iter().position(|finer| finer.parent == Some(i)).map_or(NONE, |finer| {
            c[CLUSTER_PACKED] |= FINER_RESIDENT;
            group(finer) as u32
        });
        model.clusters.extend_from_slice(&c);
    }
    let mut leaves = Vec::new();
    for first in (0..pieces.len()).step_by(2) {
        let count = 2.min(pieces.len() - first);
        model.groups.extend_from_slice(&[first as u32, count as u32, 0, GROUP_RESIDENT]);
        // what replaces the group; the last has nothing coarser
        let (sphere, error) = match pieces[first].parent {
            Some(parent) => (pieces[parent].sphere, pieces[parent].error),
            None => (pieces[first].sphere, TERMINAL),
        };
        let (from, to) = (pieces[first].from, pieces[first + count - 1].to);
        leaves.push((sphere, error, from, to, CHILD_LEAF | (first / 2) as u32));
    }
    let slot = |(sphere, error, from, to, child): ([f32; 4], f32, f32, f32, u32)| {
        let mut s = [0u32; NODE_SLOT_WORDS];
        s[NODE_SPHERE..NODE_SPHERE + 4].copy_from_slice(&sphere.map(b));
        for (k, (lo, hi)) in [(from, to), (-0.25, 0.25), (-0.25, 0.25)].into_iter().enumerate() {
            s[NODE_BOX_MIN + k] = b(lo);
            s[NODE_BOX_MAX + k] = b(hi);
        }
        s[NODE_ERROR] = b(error);
        s[NODE_CHILD] = child;
        s
    };
    let empty = slot(([0.0; 4], 0.0, 0.0, 0.0, CHILD_EMPTY));
    let node = |slots: Vec<[u32; NODE_SLOT_WORDS]>| {
        assert!(slots.len() <= NODE_CHILDREN as usize);
        let empties = vec![empty; NODE_CHILDREN as usize - slots.len()];
        slots.into_iter().chain(empties).flatten().collect::<Vec<u32>>()
    };
    // a node's child slot: the whole strip's sphere, the largest error under it
    let above = leaves.chunks(4).enumerate().map(|(n, under)| {
        let error = under.iter().map(|leaf| leaf.1).fold(0.0, f32::max);
        let half = FINEST as f32 / 2.0;
        slot(([0.0, 0.0, 0.0, half + 0.5], error, -half, half, 1 + n as u32))
    });
    model.nodes.extend(node(above.collect()));
    for under in leaves.chunks(4) {
        model.nodes.extend(node(under.iter().map(|&leaf| slot(leaf)).collect()));
    }
    model
}

/// A local light's map: where the light is, its axes (right, up, forward), the tangent of its half angle, its texels.
#[derive(Clone, Copy, Debug)]
struct Map {
    eye: [f64; 3],
    axes: [[f64; 3]; 3],
    tangent: f64,
    texels: f64,
}

const RANGE: f32 = 60.0;
const NEAR: f64 = 0.1;

fn dot(a: [f64; 3], c: [f64; 3]) -> f64 {
    a[0] * c[0] + a[1] * c[1] + a[2] * c[2]
}

impl Map {
    fn block(&self) -> [u32; VIEW_WORDS] {
        let eye = self.eye.map(|v| v as f32);
        let axes = self.axes.map(|axis| axis.map(|v| v as f32));
        let mut block = local_map(eye, axes, self.tangent as f32, self.texels as f32, RANGE);
        block[VIEW_VISIBLE_CAPACITY] = 1024;
        block
    }

    /// A point along the map's axes, from the light.
    fn seen(&self, p: [f64; 3]) -> [f64; 3] {
        let away = [p[0] - self.eye[0], p[1] - self.eye[1], p[2] - self.eye[2]];
        self.axes.map(|axis| dot(axis, away))
    }

    /// Where the map has a point, in texels from its middle: `None` outside it.
    fn texel(&self, p: [f64; 3]) -> Option<[f64; 2]> {
        let [x, y, depth] = self.seen(p);
        let edge = depth * self.tangent;
        (depth >= NEAR && x.abs() <= edge && y.abs() <= edge)
            .then(|| [x / edge * self.texels * 0.5, y / edge * self.texels * 0.5])
    }

    /// The most texels an error of a sphere may span: by angles, where the kernel has it by lengths.
    fn bound(&self, sphere: [f64; 4], error: f64) -> f64 {
        let [x, y, depth] = self.seen([sphere[0], sphere[1], sphere[2]]);
        let far = (x * x + y * y + depth * depth).sqrt();
        let corner = (2.0f64.sqrt() * self.tangent).atan();
        let widest = if far <= sphere[3] {
            corner
        } else {
            ((depth / far).acos() + (sphere[3] / far).asin()).min(corner)
        };
        error * self.texels * 0.5 / self.tangent / ((depth - sphere[3]).max(NEAR) * widest.cos())
    }

    /// The most texels the map shows a point of the sphere moved by, when it moves `error` across the way the light
    /// sees it: over points of the sphere's surface and its middle, in a movement short enough that the map is even.
    fn measured(&self, sphere: [f64; 4], error: f64) -> Option<f64> {
        const POINTS: usize = 4000;
        const SHORT: f64 = 1e-4;
        let mut most: Option<f64> = None;
        for i in 0..POINTS {
            let up = 1.0 - 2.0 * (i as f64 + 0.5) / POINTS as f64;
            let turn = i as f64 * 2.399_963_229_728_653;
            let round = (1.0 - up * up).sqrt();
            let radius = if i % 2 == 0 { sphere[3] } else { sphere[3] * 0.5 };
            let p = [
                sphere[0] + radius * round * turn.cos(),
                sphere[1] + radius * up,
                sphere[2] + radius * round * turn.sin(),
            ];
            let (Some(at), [x, y, depth]) = (self.texel(p), self.seen(p)) else { continue };
            // away from the axis, across the ray: the way the map stretches most
            let (beside, far) = ((x * x + y * y).sqrt().max(1e-9), (x * x + y * y + depth * depth).sqrt());
            let across = [x / beside * depth / far, y / beside * depth / far, -beside / far];
            let moved: [f64; 3] =
                core::array::from_fn(|k| p[k] + SHORT * (0..3).map(|a| self.axes[a][k] * across[a]).sum::<f64>());
            let Some(to) = self.texel(moved) else { continue };
            let texels = ((to[0] - at[0]).powi(2) + (to[1] - at[1]).powi(2)).sqrt() / SHORT * error;
            most = Some(most.map_or(texels, |most| most.max(texels)));
        }
        most
    }

    /// Whether any of the box from `lo` to `hi` may be in the map: not all of it outside one side.
    fn reaches(&self, lo: [f64; 3], hi: [f64; 3]) -> bool {
        let corners: Vec<[f64; 3]> = (0..8)
            .map(|c| self.seen(core::array::from_fn(|k| if c >> k & 1 == 0 { lo[k] } else { hi[k] })))
            .collect();
        let sides: [&dyn Fn(&[f64; 3]) -> bool; 6] = [
            &|p| p[0] < -p[2] * self.tangent,
            &|p| p[0] > p[2] * self.tangent,
            &|p| p[1] < -p[2] * self.tangent,
            &|p| p[1] > p[2] * self.tangent,
            &|p| p[2] < NEAR,
            &|p| p[2] > f64::from(RANGE),
        ];
        !sides.iter().any(|outside| corners.iter().all(outside))
    }
}

/// The lights the cut is looked at from: a point light's six faces at several places about the strip (one inside its
/// finest spheres), and spot lights near, far and narrow.
fn maps() -> Vec<Map> {
    let axes = FACES.map(|axes| axes.map(|axis| axis.map(f64::from)));
    let mut maps = Vec::new();
    for eye in [[0.3, 2.0, 0.4], [-14.6, 0.9, 3.0], [7.3, 11.0, -6.0], [2.2, 0.42, 0.1]] {
        for texels in [128.0, 512.0] {
            maps.extend(axes.map(|axes| Map { eye, axes, tangent: 1.0, texels }));
        }
    }
    for (eye, tangent) in [([-3.0, 6.0, 0.0], 0.6), ([10.0, 30.0, 1.0], 0.25), ([0.0, 45.0, 0.0], 0.5)] {
        maps.push(Map { eye, axes: axes[3], tangent, texels: 1024.0 });
    }
    // (a map so coarse that the last level is fine enough)
    maps.push(Map { eye: [0.0, 50.0, 0.0], axes: axes[3], tangent: 0.4, texels: 32.0 });
    maps
}

/// The clusters the twin draws of the strip in a map: the walk, the queues and the cut, as the kernels run them.
fn drawn(model: &Model, instance: &[u32], block: &[u32]) -> Vec<usize> {
    let scene = Scene {
        nodes: &model.nodes,
        groups: &model.groups,
        clusters: &model.clusters,
        instances: instance,
        bin_map: &[0, 0],
        late_ran: true,
    };
    let room = Room { clusters: 1024, late_instances: 0, late_nodes: 0, late_clusters: 0 };
    let culled = twin::cull(&scene, block, &room, model.group_count(), &[]);
    let mut drawn: Vec<usize> = culled.list.iter().map(|item| item[1] as usize).collect();
    drawn.sort_unstable();
    drawn
}

/// The strip's instance, a caster, `at` metres from the origin.
fn placed(at: [f32; 3]) -> [u32; INSTANCE_WORDS] {
    let mut record = instance(translation(at), 0);
    record[INSTANCE_FLAGS] |= INSTANCE_CASTS;
    let half = FINEST as f32 / 2.0;
    for (k, half) in [half, 0.25, 0.25].into_iter().enumerate() {
        record[INSTANCE_BOX_MIN + k] = b(at[k] - half);
        record[INSTANCE_BOX_MAX + k] = b(at[k] + half);
    }
    record
}

/// `sphere` where the instance at `at` has it.
fn at_place(sphere: [f32; 4], at: [f32; 3]) -> [f64; 4] {
    let sphere = sphere.map(f64::from);
    [sphere[0] + f64::from(at[0]), sphere[1] + f64::from(at[1]), sphere[2] + f64::from(at[2]), sphere[3]]
}

#[test]
fn every_maps_and_every_faces_cut_is_the_one_found_cluster_by_cluster() {
    let pieces = pieces();
    let model = strip(&pieces);
    let at = [0.0, 0.5, 0.0];
    let record = placed(at);
    let (mut sizes, mut levels) = (Vec::new(), [0usize; LEVELS]);
    for map in maps() {
        for lod_bias in [0.6f32, 1.0, 1.5] {
            let mut block = map.block();
            block[VIEW_PIXEL_ERROR] = b(texel_error(lod_bias));
            let threshold = 1.0 / f64::from(lod_bias);
            let texels = |piece: &Piece| map.bound(at_place(piece.sphere, at), f64::from(piece.error));
            // (no cluster is on the threshold to f32's places, where the two may part)
            assert!(pieces.iter().all(|piece| (texels(piece) / threshold - 1.0).abs() > 1e-5), "{map:?}");
            // drawn: fine enough itself, what it is simplified into not, and in the map
            let brute: Vec<usize> = (0..pieces.len())
                .filter(|&i| {
                    let piece = &pieces[i];
                    let coarser = piece.parent.is_none_or(|parent| texels(&pieces[parent]) >= threshold);
                    let sides = [f64::from(at[1]) - 0.25, f64::from(at[1]) + 0.25];
                    let lo = [f64::from(piece.from), sides[0], -0.25];
                    let hi = [f64::from(piece.to), sides[1], 0.25];
                    texels(piece) < threshold && coarser && map.reaches(lo, hi)
                })
                .collect();
            assert_eq!(drawn(&model, &record, &block), brute, "at a bias of {lod_bias}: {map:?}");
            sizes.push(brute.len());
            brute.iter().for_each(|&i| levels[pieces[i].level] += 1);
        }
    }
    // the maps' cuts differ: maps that see none of it, and clusters of every level drawn
    assert!(sizes.contains(&0) && sizes.iter().any(|&size| size > 8), "{sizes:?}");
    assert!(levels.iter().all(|&count| count > 0), "{levels:?}");
}

#[test]
fn what_a_map_draws_is_off_by_less_than_the_tiers_texels_wherever_the_map_shows_it() {
    let pieces = pieces();
    let model = strip(&pieces);
    let at = [0.0, 0.5, 0.0];
    let record = placed(at);
    let mut coarse = 0;
    let mut tight = 0;
    for map in maps() {
        // the tiers' biases (`TIER_BUDGETS.lodBias`), and what each lets an error be, in texels
        for (lod_bias, texels) in [(0.6f32, 1.0 / 0.6), (0.8, 1.25), (1.0, 1.0), (1.5, 1.0 / 1.5)] {
            let mut block = map.block();
            block[VIEW_PIXEL_ERROR] = b(texel_error(lod_bias));
            let cut = drawn(&model, &record, &block);
            // no crack and nothing twice: the clusters drawn follow one another along the strip
            let mut along: Vec<(f32, f32)> = cut.iter().map(|&i| (pieces[i].from, pieces[i].to)).collect();
            along.sort_by(|a, c| a.0.total_cmp(&c.0));
            assert!(along.windows(2).all(|pair| pair[1].0 >= pair[0].1), "drawn twice: {along:?} by {map:?}");
            for &i in &cut {
                let sphere = at_place(pieces[i].sphere, at);
                let Some(measured) = map.measured(sphere, f64::from(pieces[i].error)) else { continue };
                assert!(measured < texels, "{measured} texels of {texels}, cluster {i} by {map:?}");
                coarse += usize::from(pieces[i].level > 0);
                // the bound is no loose one: where the map shows a small sphere whole, it is the error it shows
                let away = map.seen([sphere[0], sphere[1], sphere[2]]);
                if pieces[i].level == 1 && dot(away, away).sqrt() > 20.0 * sphere[3] {
                    let bound = map.bound(sphere, f64::from(pieces[i].error));
                    assert!(bound < measured * 1.2, "{bound} against {measured}, cluster {i} by {map:?}");
                    tight += 1;
                }
            }
        }
    }
    assert!(coarse > 100 && tight > 0, "{coarse} coarse clusters looked at, {tight} of them small in their map");
}
