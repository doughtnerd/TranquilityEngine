//! What the clusters' twin answers, for render-shader's `kernels_clusters.rs` to hold the WGSL to (task K27;
//! `kernel_cases/mod.rs` says how), a file a module of the kernels: the cull's tests, the instance's `still`, the
//! bins, the depth pyramid and the vertex pull. The model, cameras, walls and blocks are those of `clusters_twin.rs`,
//! whose tests say what each is for; added to them are an instance that is turned, scaled unevenly and skewed (its
//! tests only move one), an orthographic view, and grids of boxes and words.

mod clusters_host;
mod kernel_cases;

use clusters_host::{bin_map, depth_at, instance, local_map, translation, view, Model, FACES, FAR, IDENTITY, NEAR};
use kernel_cases::{bits, Vectors};
use render_core::clusters::layout::*;
use render_core::clusters::twin::{self, Bounds, Room, Scene};

type Block = [u32; VIEW_WORDS];
type Record = [u32; INSTANCE_WORDS];

/// Turned, scaled unevenly, skewed and moved: no two words of its columns are the same, so a row read for a column or
/// an axis for another is another answer.
const TURNED: [f32; 16] = [
    0.9, 1.08, 0.5196, 0.0, -0.4, 0.1, 0.4848, 0.0, -0.5196, 1.2, -1.5, 0.0, 0.7, -0.3, -1.25, 1.0,
];

fn turned() -> Record {
    let mut record = instance(TURNED, 1);
    record[INSTANCE_ERROR_SCALE] = 2.0f32.to_bits();
    // where it was the frame before
    record[INSTANCE_PREVIOUS..INSTANCE_PREVIOUS + 16].copy_from_slice(&bits(&translation([0.25, 0.0, -1.0])));
    record
}

/// `camera` testing a pyramid of a `width` by `height` depth from texel `first`.
fn testing(mut camera: Block, [width, height]: [u32; 2], first: u32) -> Block {
    camera[VIEW_FLAGS] |= VIEW_OCCLUSION;
    camera[VIEW_PYRAMID_WIDTH] = width;
    camera[VIEW_PYRAMID_HEIGHT] = height;
    camera[VIEW_PYRAMID_FIRST] = first;
    camera[VIEW_PYRAMID_TOP] = first + pyramid_texels(width, height) - 1;
    camera
}

/// `camera`'s late block.
fn late_of(mut camera: Block) -> Block {
    camera[VIEW_PHASE] = PHASE_LATE;
    camera[VIEW_FIRST_BIN] += camera[VIEW_BINS];
    camera
}

/// A camera at `eye` looking down -z, 8 m to each edge.
fn orthographic(eye: [f32; 3]) -> Block {
    let mut block = view(eye, 2);
    let mut clip = [0.0f32; 16];
    clip[0] = 0.125;
    clip[5] = 0.125;
    clip[10] = -1.0 / (FAR - NEAR);
    clip[12] = -eye[0] * 0.125;
    clip[13] = -eye[1] * 0.125;
    clip[14] = (eye[2] - NEAR) / (FAR - NEAR);
    clip[15] = 1.0;
    block[VIEW_CLIP..VIEW_CLIP + 16].copy_from_slice(&bits(&clip));
    block[VIEW_PYRAMID_CLIP..VIEW_PYRAMID_CLIP + 16].copy_from_slice(&bits(&clip));
    block[VIEW_FLAGS] |= VIEW_ORTHOGRAPHIC;
    block[VIEW_UNPROJECT_A] = (FAR - NEAR).to_bits();
    block[VIEW_UNPROJECT_B] = NEAR.to_bits();
    block
}

fn floats<const N: usize>(words: &[u32], at: usize) -> [f32; N] {
    core::array::from_fn(|i| f32::from_bits(words[at + i]))
}

fn corners(b: &Bounds) -> Vec<u32> {
    bits(&[b.lo, b.hi].concat())
}

/// The boxes, spheres and errors of the model's clusters and nodes.
fn parts(model: &Model) -> Vec<([f32; 4], f32, [f32; 3], [f32; 3])> {
    let slots = model.nodes.chunks_exact(NODE_SLOT_WORDS).take(3);
    let slots = slots.map(|s| (floats(s, NODE_SPHERE), floats::<1>(s, NODE_ERROR)[0], floats(s, NODE_BOX_MIN), floats(s, NODE_BOX_MAX)));
    let clusters = model.clusters.chunks_exact(CLUSTER_WORDS);
    let clusters = clusters.map(|c| {
        (floats(c, CLUSTER_SPHERE), floats::<1>(c, CLUSTER_ERROR)[0], floats(c, CLUSTER_BOX_MIN), floats(c, CLUSTER_BOX_MAX))
    });
    let own = ([0.3, -0.7, 0.2, 0.4], 0.013, [-0.1, -0.9, -0.05], [0.65, -0.5, 0.45]);
    slots.chain(clusters).chain([own]).collect()
}

#[test]
fn the_culls_tests() {
    let mut out = Vectors::new("the clusters' tests and the cut's");
    let model = Model::two_levels(2);
    let instances = [instance(IDENTITY, 0), instance(translation([0.0, 1.5, 0.0]), 1), turned()];
    let mut small = view([1.0, 0.0, 400.0], 2);
    small[VIEW_MIN_SIZE] = 0.0023f32.to_bits();
    // a quarter of the distance to a box's middle: 0.27 of it for the first group's, 0.23 of the way to its corner
    let mut large = view([1.0, 0.0, 3.0], 2);
    large[VIEW_MIN_SIZE] = 0.25f32.to_bits();
    let mut six = view([1.0, 0.0, 3.0], 2);
    six[VIEW_PLANE_COUNT] = 40;
    let mut shadow = orthographic([1.0, 0.0, 6.0]);
    shadow[VIEW_BIN_SET] = BIN_SET_SHADOW;
    shadow[VIEW_BINS] = 1;
    let views = [
        ("close", view([1.0, 0.0, 3.0], 2)),
        ("400 m away", view([1.0, 0.0, 400.0], 2)),
        ("beside the second group", view([-0.4, 0.0, 0.7], 2)),
        ("within the model", view([0.3, -0.6, 0.2], 2)),
        ("a smallest size", small),
        ("a smallest size close up", large),
        ("more planes than a block holds", six),
        ("orthographic", shadow),
        // K49: the parts on the axis, off it, past the corner, about the light and behind it
        ("a point light's face", local_map([1.0, 0.0, 3.0], FACES[5], 1.0, 256.0, 20.0)),
        ("a point light's face beside the model", local_map([4.0, 2.5, -1.5], FACES[1], 1.0, 64.0, 20.0)),
        ("a narrow spot's map", local_map([0.4, 9.0, 0.3], FACES[3], 0.3, 512.0, 30.0)),
    ];
    // both answers of each test are among the cases
    let mut seen = [[0usize; 2]; 4];
    // (a map that ends before the second instance's third surface, and names the first bin the view has not)
    let mut bins = bin_map(2);
    bins.extend([2, 1]);
    for (name, block) in &views {
        out.case(name);
        out.bind("view", block);
        out.bind("instances", &instances.concat());
        out.bind("bin_map", &bins);
        for (i, record) in (0u32..).zip(&instances) {
            let world: [f32; 16] = floats(record, INSTANCE_WORLD);
            for (sphere, error, lo, hi) in parts(&model) {
                let b = twin::to_world(&world, lo, hi);
                if name == &"close" {
                    out.call("to_world", &bits(&[&world[..], &lo, &hi].concat()), &corners(&b));
                }
                let inside = twin::in_planes(block, &b);
                let big = twin::big_enough(block, &b);
                out.call("in_planes", &corners(&b), &[u32::from(inside)]);
                out.call("big_enough", &corners(&b), &[u32::from(big)]);
                seen[0][usize::from(inside)] += 1;
                seen[1][usize::from(big)] += 1;
                // a model's last level has the largest float for its error: over f32's range once it is in pixels,
                // which naga's evaluator refuses and WGSL promises nothing of
                if error < 1e30 {
                    let pixels = twin::error_pixels(block, record, sphere, error);
                    let unseen = twin::imperceptible(block, record, sphere, error);
                    let arguments = [&[i][..], &bits(&sphere), &[error.to_bits()]].concat();
                    out.call("error_pixels", &arguments, &[pixels.to_bits()]);
                    if block[VIEW_FLAGS] & VIEW_LOCAL != 0 {
                        let centre = [b.lo, b.hi].concat();
                        let centre: [f32; 3] = core::array::from_fn(|i| (centre[i] + centre[i + 3]) * 0.5);
                        let distance = twin::local_distance(block, centre, sphere[3]);
                        out.call("local_distance", &bits(&[&centre[..], &sphere[3..]].concat()), &[distance.to_bits()]);
                    }
                    out.call("imperceptible", &arguments, &[u32::from(unseen)]);
                    seen[2][usize::from(unseen)] += 1;
                }
            }
            let scene = Scene {
                nodes: &model.nodes,
                groups: &model.groups,
                clusters: &model.clusters,
                instances: record,
                bin_map: &bins,
                late_ran: true,
            };
            for surface in 0..3u32 {
                let packed = 100 | surface << SURFACE_SHIFT | FINER_RESIDENT | 3 << LEVEL_SHIFT;
                let bin = twin::bin_of(&scene, block, record, packed);
                seen[3][usize::from(bin == NONE)] += 1;
                out.call("bin_of", &[i, packed], &[bin]);
            }
        }
        // (a local light's map has no pyramid and writes nothing to unproject one's depth by)
        let depths = [0.0, 0.25, depth_at(2.0), depth_at(400.0), 1.0];
        for depth in depths.into_iter().filter(|_| block[VIEW_FLAGS] & VIEW_LOCAL == 0) {
            out.call("metres", &[f32::to_bits(depth)], &[twin::metres(block, depth).to_bits()]);
        }
    }
    assert!(seen.iter().flatten().all(|&n| n >= 3), "{seen:?}");

    out.case("the group a drawn cluster asks for");
    for refined in [NONE, 0, 7] {
        for packed in [100, 100 | FINER_RESIDENT] {
            for fine in [false, true] {
                out.call("wants_finer", &[packed, refined, u32::from(fine)], &[u32::from(twin::wants_finer(packed, refined, fine))]);
            }
        }
    }
    out.hold("clusters_cut.txt");
}

/// The cases of the test against the pyramid: a view, whether the late kernels ran, and boxes.
struct Seen<'a> {
    out: &'a mut Vectors,
    hidden: [usize; 2],
}

impl Seen<'_> {
    fn ask(&mut self, name: &str, block: &Block, ran: bool, pyramid: &[f32], boxes: &[Bounds]) {
        let late = block[VIEW_PHASE] == PHASE_LATE;
        self.out.case(name);
        self.out.bind("view", block);
        self.out.bind("late_state", &[u32::from(ran), 0, 0, 0]);
        self.out.bind("pyramid", &bits(pyramid));
        self.out.bind("instances", &turned());
        self.out.call("is_late", &[], &[u32::from(late)]);
        // where the instance was when the pyramid was drawn (the twin's own is private: the record's words)
        let seen = if late { INSTANCE_WORLD } else { INSTANCE_PREVIOUS };
        self.out.call("seen_world", &[0], &turned()[seen..seen + 16]);
        for flags in [0, INSTANCE_CASTS, INSTANCE_OCCLUDABLE, INSTANCE_CASTS | INSTANCE_OCCLUDABLE] {
            self.out.call("tests_occlusion", &[flags], &[u32::from(twin::tests_occlusion(block, flags, ran, pyramid))]);
        }
        for b in boxes {
            let hidden = twin::occluded(block, b, late, pyramid);
            self.hidden[usize::from(hidden)] += 1;
            self.out.call("occluded", &corners(b), &[u32::from(hidden)]);
        }
    }
}

#[test]
fn the_test_against_the_pyramid() {
    let mut out = Vectors::new("the clusters' test against the depth pyramid");
    let mut seen = Seen { out: &mut out, hidden: [0; 2] };
    let pyramid_of = |[width, height]: [u32; 2], metres: &dyn Fn(u32) -> f32| {
        let depth: Vec<f32> = (0..width * height).map(|texel| depth_at(metres(texel))).collect();
        let mut pyramid = Vec::new();
        twin::pyramid_build(&depth, width, height, &mut pyramid);
        pyramid
    };

    // the review's K7: a picture 21 wide, open in one column
    let size = [21u32, 8];
    let camera = testing(view([0.0; 3], 1), size, 0);
    let boxed = |from: f32, to: f32| Bounds {
        lo: [(from * 2.0 - 1.0) * 10.0, -0.5, -10.001],
        hi: [(to * 2.0 - 1.0) * 10.0, 0.5, -10.0],
    };
    let spans = [(0.11, 0.195), (0.9, 0.99), (0.11, 0.3), (0.11, 0.62), (0.3, 0.97), (0.2, 0.3)];
    let boxes: Vec<Bounds> = spans.iter().map(|&(from, to)| boxed(from, to)).collect();
    for column in [0, 1, 4, 6, 12, 16, 20] {
        let open = pyramid_of(size, &|texel| if texel % size[0] == column { 50.0 } else { 2.0 });
        seen.ask(&format!("open in column {column} of 21"), &camera, true, &open, &boxes);
    }

    // a deep box over or under the middle, whose near corners alone reach the open row
    let size = [64u32, 32];
    let camera = testing(view([0.0; 3], 1), size, 0);
    let deep = [-10.0f32, 4.0].map(|y| Bounds { lo: [-1.0, y, -60.0], hi: [1.0, y + 6.0, -20.0] });
    for (row, name) in [(8, "above"), (23, "below")] {
        let open = pyramid_of(size, &|texel| if texel / size[0] == row { 900.0 } else { 10.0 });
        seen.ask(&format!("an open row {name} the middle"), &camera, true, &open, &deep);
    }

    // when a view tests at all
    let size = [64, 64];
    let camera = testing(view([1.0, 0.0, 6.0], 1), size, 0);
    let wall = pyramid_of(size, &|_| 2.0);
    // behind the wall; and just behind it, inside the test's margin (0.2 % and 5 cm: seen) and past it
    let before = |metres: f32| Bounds { lo: [0.9, -0.1, 3.0], hi: [1.1, 0.1, 6.0 - metres] };
    let ahead = [Bounds { lo: [-0.5; 3], hi: [2.5, 0.5, 0.5] }, before(2.03), before(2.06), before(2.5)];
    seen.ask("a wall", &camera, true, &wall, &ahead);
    seen.ask("the late kernels did not run", &camera, false, &wall, &[]);
    seen.ask("a pyramid never written", &camera, true, &vec![0.0; wall.len()], &[]);
    seen.ask("the late phase, whose kernels did not run before", &late_of(camera), false, &wall, &ahead);
    seen.ask("a view that does not ask", &view([1.0, 0.0, 6.0], 1), true, &wall, &[]);
    let mut none = camera;
    none[VIEW_PYRAMID_WIDTH] = 0;
    seen.ask("a view with no pyramid", &none, true, &wall, &[]);

    // boxes of many sizes and distances over a picture of an odd size with its own distance in every pixel, the
    // pyramid after another view's; the early phase through the frame before's camera, the late through this frame's
    let size = [37u32, 19];
    let of = |orthographic: bool| {
        let metres = |texel: u32| if texel % 97 == 0 { 90.0 } else { 6.0 + (texel * 7 % 23) as f32 * 0.25 };
        let mut pyramid = vec![0.5; 5];
        pyramid.extend(if orthographic {
            let depth: Vec<f32> = (0..size[0] * size[1]).map(|t| (metres(t) - NEAR) / (FAR - NEAR)).collect();
            let mut pyramid = Vec::new();
            twin::pyramid_build(&depth, size[0], size[1], &mut pyramid);
            pyramid
        } else {
            pyramid_of(size, &metres)
        });
        pyramid
    };
    let eye = [0.5, -0.25, 2.0];
    let mut moved = view(eye, 1);
    let before = view([0.0, 0.25, 2.5], 1);
    moved[VIEW_PYRAMID_CLIP..VIEW_PYRAMID_CLIP + 16].copy_from_slice(&before[VIEW_PYRAMID_CLIP..VIEW_PYRAMID_CLIP + 16]);
    for (name, camera, across) in [("perspective", moved, 1.0f32), ("orthographic", orthographic(eye), 0.0)] {
        let camera = testing(camera, size, 5);
        let boxes: Vec<Bounds> = (0..72u32)
            .map(|k| {
                let away = [6.5, 9.0, 12.5, 14.0, 30.0, 95.0][k as usize % 6];
                let wide = if across > 0.0 { away } else { 8.0 };
                let part = |step: u32, of: u32| (k * step % of) as f32 / of as f32 * 1.9 - 0.95;
                let half = [0.01, 0.04, 0.12, 0.4][k as usize / 6 % 4];
                let centre = [part(5, 17), part(7, 13)];
                // (every third one deep: its far corners are elsewhere in the picture)
                let deep = if k % 3 == 0 { 20.0 } else { 0.5 };
                Bounds {
                    lo: [eye[0] + (centre[0] - half) * wide, eye[1] + (centre[1] - half) * wide, eye[2] - away - deep],
                    hi: [eye[0] + (centre[0] + half) * wide, eye[1] + (centre[1] + half) * wide, eye[2] - away],
                }
            })
            // across the camera's plane, and behind it
            .chain([-1.0, 3.0].map(|z| Bounds { lo: [0.0, -0.5, z], hi: [0.5, 0.0, z + 4.0] }))
            .collect();
        let pyramid = of(across == 0.0);
        seen.hidden = [0; 2];
        seen.ask(&format!("{name}, early"), &camera, true, &pyramid, &boxes);
        seen.ask(&format!("{name}, late"), &late_of(camera), true, &pyramid, &boxes);
        assert!(seen.hidden.iter().all(|&n| n >= 20), "{name}: {:?} seen and hidden", seen.hidden);
    }

    out.case("a pyramid's levels");
    for (width, height) in [(1, 1), (5, 3), (64, 64), (37, 19), (1920, 1080), (8191, 3)] {
        let levels = pyramid_levels(width, height);
        out.call("pyramid_levels", &[width, height], &[levels]);
        for level in 0..=levels {
            out.call("pyramid_extent", &[width, level], &[pyramid_extent(width, level)]);
            out.call("pyramid_start", &[width, height, level], &[pyramid_start(width, height, level)]);
        }
    }
    out.hold("clusters_occlusion.txt");
}

/// Which instances a view takes: a cascade's and a local light's by their own mover rules, a proxy by its texel.
#[test]
fn the_instances_a_view_takes() {
    let mut out = Vectors::new("the walk's `takes`");
    let mut answers = [0usize; 2];
    for (name, set, local, texel) in [
        ("a camera", BIN_SET_CAMERA, 0, 0.0),
        ("a cascade", BIN_SET_SHADOW, 0, 0.25),
        ("a cascade of no texel", BIN_SET_SHADOW, 0, 0.0f32),
        ("a local light's", BIN_SET_SHADOW, VIEW_LOCAL, 0.0),
    ] {
        for casters in [CASTERS_ALL, CASTERS_STILL, CASTERS_MOVING] {
            let mut block = orthographic([1.0, 0.0, 6.0]);
            block[VIEW_FLAGS] |= local;
            block[VIEW_BIN_SET] = set;
            block[VIEW_CASTERS] = if set == BIN_SET_CAMERA { CASTERS_ALL } else { casters };
            block[VIEW_TEXEL] = texel.to_bits();
            out.case(&format!("{name}, casters {casters}"));
            out.bind("view", &block);
            for casts in [0, INSTANCE_CASTS] {
                for moves in [0, INSTANCE_MOVING, INSTANCE_LOCAL_MOVING, INSTANCE_MOVING | INSTANCE_LOCAL_MOVING] {
                    for least in [0.0f32, 0.2, 0.25, 0.3] {
                        let takes = twin::takes(&block, casts | moves, least);
                        answers[usize::from(takes)] += 1;
                        out.call("takes", &[casts | moves, least.to_bits()], &[u32::from(takes)]);
                    }
                }
            }
        }
    }
    assert!(answers.iter().all(|&n| n > 50), "{answers:?}");
    out.hold("clusters_takes.txt");
}

/// Whether an instance stands still, asked of the twin as a frame asks it: behind a wall, an early walk keeps a still
/// instance back whole, and walks one that moved.
#[test]
fn whether_an_instance_is_still() {
    let mut out = Vectors::new("the walk's `still`");
    let model = Model::two_levels(1);
    let size = [64, 64];
    let camera = testing(view([1.0, 0.0, 6.0], 1), size, 0);
    let wall = vec![depth_at(2.0); pyramid_texels(size[0], size[1]) as usize];
    let mut ask = |name: &str, record: &Record| {
        let bins = bin_map(1);
        let scene = Scene {
            nodes: &model.nodes,
            groups: &model.groups,
            clusters: &model.clusters,
            instances: record,
            bin_map: &bins,
            late_ran: true,
        };
        let room = Room { clusters: 64, late_instances: 8, late_nodes: 8, late_clusters: 64 };
        let culled = twin::cull(&scene, &camera, &room, model.group_count(), &wall);
        let still = culled.queues[QUEUE_LATE_INSTANCES as usize].len() as u32;
        assert_eq!(still + culled.counters[COUNTER_VISIBLE_INSTANCES], 1, "kept back or walked");
        out.case(name);
        out.bind("instances", record);
        out.call("still", &[0], &[still]);
        still
    };
    let still = instance(IDENTITY, 0);
    assert_eq!(ask("as it was", &still), 1);
    for k in 0..16 {
        let mut moved = still;
        moved[INSTANCE_PREVIOUS + k] = (f32::from_bits(still[INSTANCE_PREVIOUS + k]) + 0.001).to_bits();
        assert_eq!(ask(&format!("moved in word {k}"), &moved), 0);
    }
    // the same number with the other sign of zero: still to both, which compare numbers (the twin compared the words
    // once, and K27's tests found it: register K46)
    let mut zero = still;
    zero[INSTANCE_PREVIOUS + 1] = (-0.0f32).to_bits();
    assert_eq!(ask("differs: a zero that changed its sign", &zero), 1);
    out.hold("clusters_still.txt");
}

/// The bins' starts and arguments, asked of the twin's whole cull: the counts its cut left are what `prefix` is given.
#[test]
fn the_bins_starts_and_arguments() {
    let mut out = Vectors::new("the bins' prefix");
    let model = Model::two_levels(2);
    let instances = [instance(IDENTITY, 0), instance(translation([0.0, 1.5, 0.0]), 0)].concat();
    let map = bin_map(2);
    let scene = Scene {
        nodes: &model.nodes,
        groups: &model.groups,
        clusters: &model.clusters,
        instances: &instances,
        bin_map: &map,
        late_ran: true,
    };
    let room = Room { clusters: 64, late_instances: 8, late_nodes: 8, late_clusters: 64 };
    let size = [64, 64];
    let mut camera = testing(view([1.0, 0.0, 6.0], 2), size, 0);
    camera[VIEW_VISIBLE_FIRST] = 10;
    camera[VIEW_FIRST_BIN] = 3;
    camera[VIEW_FIRST_QUEUE] = 1;
    // a wall over the left half, which hides the first group; gone in the late phase
    let half = |metres: f32| {
        let depth: Vec<f32> = (0..64 * 64).map(|t| depth_at(if t % 64 < 32 { metres } else { 50.0 })).collect();
        let mut pyramid = Vec::new();
        twin::pyramid_build(&depth, size[0], size[1], &mut pyramid);
        pyramid
    };
    let early = twin::cull(&scene, &camera, &room, model.group_count(), &half(2.0));
    let late_block = late_of(camera);
    let mut late = early.clone();
    twin::cull_late(&scene, &late_block, &room, &half(50.0), &mut late);
    let mut open = camera;
    open[VIEW_FLAGS] &= !VIEW_OCCLUSION;
    let whole = twin::cull(&scene, &open, &room, model.group_count(), &[]);
    assert!(early.bins[1][BIN_COUNT] > 0 && late.late_bins[0][BIN_COUNT] > 0 && whole.bins[0][BIN_COUNT] > 0);

    let phases = [
        ("the early phase", camera, &early, &early.bins, &early.args),
        ("the late phase", late_block, &late, &late.late_bins, &late.late_args),
        ("a view that tests nothing", open, &whole, &whole.bins, &whole.args),
    ];
    for (name, block, culled, bins, args) in phases {
        let first = block[VIEW_FIRST_BIN] as usize;
        let frame_bins = first + bins.len() + 1;
        // the frame's bins and arguments: another view's before and after, which stay as they are
        let mut before = vec![[9u32; BIN_WORDS]; frame_bins];
        let mut after = before.clone();
        let mut arguments = vec![8u32; frame_bins * DRAW_ARGS_WORDS];
        let mut queues = vec![0u32; (1 + QUEUES_A_VIEW) as usize * QUEUE_WORDS];
        let visible = (block[VIEW_FIRST_QUEUE] + QUEUE_VISIBLE) as usize * QUEUE_WORDS;
        queues[visible + QUEUE_COUNT] = culled.queues[QUEUE_VISIBLE as usize].len() as u32;
        queues[visible + QUEUE_CAPACITY] = block[VIEW_VISIBLE_CAPACITY];
        // what `prefix` finds: the counts alone; what it leaves: the starts, and the cursors the scatter then moves
        let mut starts = vec![0u32; LIST_HEADER_WORDS as usize];
        let list = starts.clone();
        out.case(name);
        out.bind("view", &block);
        out.bind("queues", &queues);
        out.bind("args", &arguments);
        out.bind("list", &list);
        for (b, bin) in bins.iter().enumerate() {
            before[first + b] = [bin[BIN_COUNT], 5, 5, 5];
            after[first + b] = [bin[BIN_COUNT], bin[BIN_START], 0, bin[BIN_BEFORE]];
            arguments[(first + b) * DRAW_ARGS_WORDS..][..DRAW_ARGS_WORDS].copy_from_slice(&args[b]);
            starts[first + b] = bin[BIN_START];
        }
        out.bind("bins", &before.concat());
        out.call("prefix", &[], &[]);
        out.after("bins", &after.concat());
        out.after("args", &arguments);
        out.after("list", &starts);
    }
    out.hold("clusters_bin.txt");
}

/// Each level of a pyramid but the first from the one before, a texel a thread, asked of the twin's whole build.
#[test]
fn the_pyramids_levels_above_the_first() {
    let mut out = Vectors::new("the depth pyramid");
    for (width, height) in [(1u32, 1u32), (5, 3), (7, 5), (16, 9), (37, 19)] {
        let depth: Vec<f32> = (0..width * height).map(|i| (i * 37 % 101) as f32 / 101.0).collect();
        let mut built = Vec::new();
        twin::pyramid_build(&depth, width, height, &mut built);
        // two texels of another view before it and three after
        let mut whole = vec![0.5; 2];
        whole.extend(&built);
        whole.extend([0.5; 3]);
        let mut given = whole.clone();
        let above = pyramid_start(width, height, 1) as usize;
        let levels = pyramid_levels(width, height);
        if levels > 1 {
            given[2 + above..2 + built.len()].fill(9.0);
        }
        out.case(&format!("a picture of {width} by {height}"));
        out.bind("params", &[4, 6, width, height, 2, 0, 0, 0]);
        out.bind("pyramid", &bits(&given));
        // a dispatch may have more threads than a level has texels, and a view fewer levels than the pass has steps
        for level in 1..=levels {
            for y in 0..=pyramid_extent(height, level) {
                for x in 0..=pyramid_extent(width, level) {
                    out.call(&format!("level{level}"), &[x, y, 0], &[]);
                }
            }
        }
        out.after("pyramid", &bits(&whole));
    }
    out.hold("pyramid.txt");
}

/// A block's words: normals and UVs, or more; the positions from (1, 2, 3) by a step of 0.5.
fn block_header(streams: u32) -> Vec<u32> {
    let mut words = vec![streams];
    words.extend(bits(&[1.0, 2.0, 3.0, 0.5, 0.25, 0.5, 1.0 / 65536.0, 2.0 / 65536.0]));
    words
}

#[test]
fn the_vertex_pull() {
    let mut out = Vectors::new("the vertex pull");
    // two vertices of each field, the second of a mirrored tangent
    let grid = [[0, 0], [2 | (4 << 21), 6 << 10], [0x1f_ffff | 5 << 21, 0x3ff | 0x12_3456 << 10]];
    let normals = [0u32, 32767, 0x9234_c321];
    let tangents = [32767, (32766 << 16) | TANGENT_SIGN_BIT, 0x4321_8000];
    let uvs = [0, 32768 | (16384 << 16), 0xffff_ffff];
    let lightmap = [1, 65535 | 32768 << 16, 0x1234_abcd];
    let colours = [0xff00_00ff, 0x33ff_6600, 0x0180_7ffe];
    let streams = [
        ("normals and UVs", STREAM_NORMAL | STREAM_UV),
        ("tangents", STREAM_NORMAL | STREAM_TANGENT | STREAM_UV),
        ("every stream", STREAM_NORMAL | STREAM_TANGENT | STREAM_UV | STREAM_LIGHTMAP_UV | STREAM_COLOR),
        ("positions alone", 0),
        ("colours alone", STREAM_COLOR),
    ];
    // (what a bin's module reads beside the rest, by its variant: nothing, its colours, its second UV set)
    for which in ["plain", "coloured", "lightmapped"] {
        for (name, streams) in streams {
            let mut pool = vec![77u32; 3];
            pool.extend(block_header(streams));
            for v in 0..3 {
                pool.extend(grid[v]);
                let fields = [
                    (STREAM_NORMAL, normals[v]),
                    (STREAM_TANGENT, tangents[v]),
                    (STREAM_UV, uvs[v]),
                    (STREAM_LIGHTMAP_UV, lightmap[v]),
                    (STREAM_COLOR, colours[v]),
                ];
                pool.extend(fields.iter().filter(|(stream, _)| streams & stream != 0).map(|(_, word)| *word));
            }
            // two triangles' index bytes, from the second byte of a word: vertices 0 1 2 and 2 1 0
            let index = pool.len() as u32 * 4 + 1;
            pool.extend([0x0201_0000, 0x0000_0102]);
            let mut cluster = [0u32; CLUSTER_WORDS];
            cluster[CLUSTER_PACKED] = 2 | 6 << SURFACE_SHIFT | FINER_RESIDENT;
            cluster[CLUSTER_VERTEX] = 3;
            cluster[CLUSTER_INDEX] = index;
            // the draw list: bin 2's slots start at the list's second, and hold the instance and the cluster
            let mut list = vec![0u32; LIST_HEADER_WORDS as usize];
            list[2] = 1;
            list[LIST_FLAGS as usize + 2] = 3;
            list.extend([0, 0, 4, 1, 6, 0]);

            out.case(&format!("{which}: {name}"));
            out.bind("cluster_list", &list);
            out.bind("cluster_records", &[cluster, cluster].concat());
            out.bind("cluster_pool", &pool);
            for corner in 0..7 {
                let vertex_index = 2 * DRAW_VERTICES + corner;
                let drawn = twin::pull(&pool, &cluster, corner);
                assert_eq!(drawn.is_some(), corner < 6);
                let mut answer = match drawn {
                    Some(p) => [&p.position[..], &p.normal, &p.tangent, &p.uv].concat(),
                    None => vec![0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                };
                match which {
                    "coloured" => answer.extend(drawn.map_or([0.0; 4], |p| p.colour)),
                    "lightmapped" => answer.extend(drawn.map_or([0.0; 2], |p| p.uv2)),
                    _ => {}
                }
                for (slot, instance) in [(0, 4), (1, 6)] {
                    let answer = [bits(&answer), vec![instance, u32::from(drawn.is_some())]].concat();
                    out.call("cluster_pull", &[vertex_index, slot], &answer);
                }
                out.call("cluster_bin_flags", &[vertex_index], &[twin::bin_flags(&list, vertex_index)]);
            }
        }
    }
    out.case("plain: directions of every octant");
    for k in 0..64u32 {
        let word = k.wrapping_mul(0x9e37_79b9) ^ k << 7;
        out.call("cluster_octahedral", &[word], &bits(&twin::octahedral(word)));
    }
    for word in [0x8000_8000, 0x7fff_7fff, 0x8000_0000, 0x0000_8000, 0x8001_7fff, 0x4000_4000, 0xc000_bfff] {
        out.call("cluster_octahedral", &[word], &bits(&twin::octahedral(word)));
    }
    out.hold("clusters_pull.txt");
}
