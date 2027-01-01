//! A skinned mesh in a frame (task D14 part 1; `passes/kinds/skin.rs`), on the null device through the engine's own
//! table of kinds: it draws its rest pose with the mesh kinds until the kind's outputs are made, then with the
//! kind's chunks from the range the kernel writes; the frame's uploads are what the twin reads (run over them here,
//! the twin gives the pose the palette asks); a run is seeded until the kernel wrote its range, and again on a
//! device made again; a caster reads its first vertex from the kind's table; a level's mesh (the skin's vertices
//! under other indices) draws from the skin's one range, and a level change seeds nothing (task D14b, K42); a
//! frame deforms the skins a view or a shadow map draws and no other (1,000 live with 10 drawn dispatch the 10's
//! workgroups, none drawn one workgroup of no vertex), and one drawn again after frames it was not, or seen for
//! the first time, is deformed, seeded and drawn from its range in that frame (K39); the host reads the vertices
//! the last frame deformed (K43); outputs the device has no memory for are named once and the mesh keeps its rest
//! pose; the outputs grow by a copy made after the frame's kernel; and a steady frame allocates nothing, of one
//! skin or of a thousand, drawn or not; a row freed and given to another skin inside one core frame, or of a page
//! made again, starts seeded (K65); a skin only a spot map or only a point light's faces draw is deformed, and a
//! row given another mesh of as many vertices is deformed from that mesh (K67). (No test runs the kernel:
//! `skin_twin.rs` is what a GPU must answer.)

mod gbuffer_host;
mod kinds_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::{at_x, common, cube_in, errors, IN_DEVICE};
use kinds_host::{Scene, CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use render_abi::tables::{
    drawable_flags, frame_flags, light_flags, mesh_flags, mesh_index_format, mesh_streams, mesh_vertex_layout, packet_flags,
    skin_flags, tier_flags,
};
use render_abi::{Batch, Capacities, Drawable, Light, Mesh, PacketHeader, SkinInstance, Submesh, WireRecord};
use render_core::passes::kinds::{BuiltIn, Kinds, Skin};
use render_core::scene::{self, packet};
use render_core::skin::layout::*;
use render_core::skin::{twin, LABEL, PALETTE, RUNS, WORK};
use render_core::{passes, Core, Status};
use render_device::BufferId;
use render_null::{DrawLog, DrawRecord, MadeKind};

thread_local! {
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
}

struct Counting;

fn count() {
    if !IN_DEVICE.try_with(Cell::get).unwrap_or(true) {
        let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
    }
}

// SAFETY: every call goes to the system allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc(layout)
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc_zeroed(layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        count();
        System.realloc(ptr, layout, new_size)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

const MESH: u32 = 3;
const SUBMESH: u32 = 4;
const SKINS: u32 = 21;
const LAYOUT: u16 = mesh_vertex_layout::POSITION_NORMAL_UV;
/// Words of one interleaved vertex, and of one vertex's joints (two words of 16-bit pairs, four weights).
const VERTEX_WORDS: usize = 8;
const JOINT_WORDS: usize = 6;
/// The indices the skinned meshes' draws have, which no other draw of the scene has.
const INDICES: u32 = 30;
/// The indices a level's mesh draws (the skinned mesh's vertices under fewer triangles), and those of a mesh of
/// other vertices: no other draw of the scene has either.
const LEVEL: u32 = 12;
const FOREIGN: u32 = 18;
/// Where the palette moves joint 1's vertices, along x.
const MOVED: f32 = 0.25;
/// A skinned drawable's flags as the host writes them (`frame/skinDrawer.ts`): drawn, casting, and a caster that
/// moves every frame (its pose does).
const SHOWN: u16 =
    drawable_flags::LIVE | drawable_flags::VISIBLE | drawable_flags::CAST_SHADOW | drawable_flags::SKINNED;
/// Frames enough for every pipeline of the scene, the kind's and the kernel's.
const WARM: usize = 12;

struct World {
    scene: Scene,
    kinds: BuiltIn,
    /// Every buffer the device made since the scene was: its id and its label.
    made: Vec<(u32, String)>,
    /// Every write to the skin sources, in order.
    sources: Vec<(u64, Vec<u8>)>,
}

/// What a frame did on the device.
struct Frame {
    log: DrawLog,
    writes: Vec<(BufferId, u64, Vec<u8>)>,
    /// The buffers of the views' instance records.
    instances: Vec<u32>,
}

fn words(bytes: &[u8]) -> Vec<u32> {
    bytes
        .chunks_exact(4)
        .map(|word| u32::from_le_bytes([word[0], word[1], word[2], word[3]]))
        .collect()
}

fn draws_of<'a>(log: &'a DrawLog, label: &'a str) -> Vec<&'a DrawRecord> {
    draws_with(log, label, INDICES)
}

/// The draws of `count` indices in the passes labelled `label`.
fn draws_with<'a>(log: &'a DrawLog, label: &'a str, count: u32) -> Vec<&'a DrawRecord> {
    log.passes
        .iter()
        .filter(|pass| pass.label == label)
        .flat_map(|pass| pass.draws.iter())
        .filter(|draw| draw.count == count)
        .collect()
}

impl World {
    /// The scene with room for skin instances, its first frame drawn.
    fn new() -> World {
        let mut scene = Scene::new();
        scene.host.capacities.skin_instances = 8;
        scene.host.capacities.morph_weights = 8;
        scene.host.capacities.palette_joints = 8;
        let mut kinds = BuiltIn::default();
        assert!(kinds.reserve(&scene.host.capacities));
        scene.end(&mut kinds);
        let mut world = World {
            scene,
            kinds,
            made: Vec::new(),
            sources: Vec::new(),
        };
        world.note();
        world.scene.device.inner.take_log();
        world.scene.device.take_writes();
        world
    }

    fn kind(&self) -> &Skin {
        // Registry, then the skin kind
        &self.kinds.1 .0
    }

    /// Keeps what the device's log says it made, and the writes to the skin sources.
    fn note(&mut self) {
        let log = self.scene.device.inner.log();
        for made in log.made_of(MadeKind::Buffer) {
            if !self.made.iter().any(|(id, _)| *id == made.id) {
                self.made.push((made.id, made.label.clone()));
            }
        }
        let sources = self.labelled(render_core::skin::sources::LABEL);
        for (buffer, offset, bytes) in &self.scene.device.writes {
            if sources.contains(&buffer.0) {
                self.sources.push((*offset, bytes.clone()));
            }
        }
    }

    /// The ids of the buffers made with `label`, oldest first.
    fn labelled(&self, label: &str) -> Vec<u32> {
        self.made.iter().filter(|(_, made)| made == label).map(|(id, _)| *id).collect()
    }

    fn write<T>(&mut self, table: u32, column: usize, handle: u32, value: T, group: u8) {
        let log_rows = self.scene.host.capacities.log_rows;
        common::write(&mut self.scene.host.core, table, column, common::row(handle), value, group, log_rows);
    }

    /// A mesh row of `vertices` vertices with four influences a vertex, its first 24 the cube's, every vertex
    /// weighing joint 1 alone; committed. Call in a frame begun.
    fn mesh(&mut self, vertices: u32) -> u32 {
        self.mesh_of(vertices, INDICES)
    }

    /// [`World::mesh`] with `indices` indices: a level's mesh, the same vertices under fewer triangles.
    fn mesh_of(&mut self, vertices: u32, indices: u32) -> u32 {
        let mesh = render_core::scene::try_alloc(&mut self.scene.host.core.scene, MESH);
        assert_ne!(mesh, 0);
        self.write(MESH, Mesh::streams.index(), mesh, mesh_streams::JOINTS, 1);
        self.write(MESH, Mesh::flags.index(), mesh, mesh_flags::LIVE | mesh_flags::SKINNED, 1);
        self.write(MESH, Mesh::local_bounds.index(), mesh, [-0.5f32, -0.5, -0.5, 0.5, 0.5, 0.5], 1);
        self.write(MESH, Mesh::vertex_layout.index(), mesh, LAYOUT, 1);
        self.write(MESH, Mesh::index_format.index(), mesh, mesh_index_format::U32, 1);
        self.write(MESH, Mesh::vertex_count.index(), mesh, vertices, 1);
        self.write(MESH, Mesh::index_count.index(), mesh, indices, 1);
        self.commit_of(mesh, vertices, indices);
        mesh
    }

    /// Commits `mesh`'s bytes on the scene's device.
    fn commit(&mut self, mesh: u32, vertices: u32) {
        self.commit_of(mesh, vertices, INDICES);
    }

    fn commit_of(&mut self, mesh: u32, vertices: u32, count: u32) {
        let (cube, indices) = cube_in(LAYOUT);
        let mut bytes: Vec<u32> = cube.iter().map(|value| value.to_bits()).collect();
        bytes.resize(vertices as usize * VERTEX_WORDS, 0);
        for _ in 0..vertices {
            // joints 1, 0, 0, 0 as 16-bit pairs, then the weights
            bytes.extend_from_slice(&[1, 0, 1.0f32.to_bits(), 0, 0, 0]);
        }
        let indices = &indices[..count as usize];
        let vertex_bytes = bytes.len() * 4;
        let core = &mut self.scene.host.core;
        let layout = u32::from(LAYOUT) | u32::from(mesh_streams::JOINTS) << 16;
        let room = passes::mesh_alloc(&mut core.passes, mesh, vertex_bytes as u32, (indices.len() * 4) as u32, layout);
        assert!(!room.is_null(), "room for the mesh");
        // SAFETY: the core made room for the vertex bytes and, from the next 4-byte boundary, the index bytes.
        unsafe {
            let at = room.cast::<u32>();
            for (i, &word) in bytes.iter().enumerate() {
                at.add(i).write(word);
            }
            let at = room.add(vertex_bytes).cast::<u32>();
            for (i, &index) in indices.iter().enumerate() {
                at.add(i).write(index);
            }
        }
        passes::mesh_commit(&mut core.passes, &mut core.frame.results, &mut self.scene.device, mesh);
        self.note();
    }

    /// A skin instance of `mesh` whose palette is joints 1 and 2 of the arena, and a drawable of it at `x`; the
    /// skin instance's row. Joint 2 of the arena (the palette's joint 1) moves by [`MOVED`] along x.
    fn skinned(&mut self, mesh: u32, x: f32) -> u32 {
        self.skinned_at(mesh, x).0
    }

    /// A batch of `mesh` that draws its `indices` indices, with the scene's material.
    fn batch_of(&mut self, mesh: u32, indices: u32) -> u32 {
        let material = self.scene.made.material_handle;
        let batch = self.scene.host.batch(mesh, material);
        let submesh: u32 =
            common::read(&mut self.scene.host.core, 2, Batch::submesh_first.index(), common::row(batch));
        // SAFETY: `cell` checks the row; the column is a `u32`'s.
        unsafe {
            common::cell::<u32>(&mut self.scene.host.core, SUBMESH, Submesh::index_count.index(), submesh as usize)
                .write(indices);
        }
        batch
    }

    /// Drawable `drawable` draws `batch` at every level, and casts in it.
    fn levels(&mut self, drawable: u32, batch: u32) {
        let rows = [common::row(batch) as u32; 8];
        let group = common::group("MESH");
        self.write(1, Drawable::level_batch.index(), drawable, rows, group);
        self.write(1, Drawable::caster_batch.index(), drawable, rows, group);
    }

    /// [`World::skinned`], and the drawable's handle.
    fn skinned_at(&mut self, mesh: u32, x: f32) -> (u32, u32) {
        let batch = self.batch_of(mesh, INDICES);
        self.skinned_in(batch, mesh, x)
    }

    /// Room for `count` more skin instances and their drawables, from the next frame begun.
    fn room(&mut self, count: u32) {
        let capacities = &mut self.scene.host.capacities;
        capacities.skin_instances += count;
        capacities.drawables += count;
        capacities.casters += 2 * count;
        capacities.instances += 8 * count;
        capacities.ranges += 256;
        capacities.log_rows += 32 * count;
        assert!(self.kinds.reserve(&self.scene.host.capacities));
    }

    /// Shows drawable `drawable` (drawn and casting, as [`World::skinned_in`] makes it), or hides it: no view and
    /// no shadow map draws it.
    fn show(&mut self, drawable: u32, shown: bool) {
        let flags = if shown { SHOWN } else { drawable_flags::LIVE };
        self.write(1, Drawable::flags.index(), drawable, flags, common::group("FLAGS"));
    }

    /// [`World::skinned_at`] in batch `batch` of `mesh`.
    fn skinned_in(&mut self, batch: u32, mesh: u32, x: f32) -> (u32, u32) {
        let core = &mut self.scene.host.core;
        let arena = render_core::skin::arena_ptr(&mut core.skin);
        assert!(!arena.is_null());
        // SAFETY: the arena holds eight joints of twelve floats; joint 2's translation along x is its fourth float.
        unsafe { arena.add(2 * PALETTE_FLOATS + 3).write(MOVED) };
        let skin = render_core::scene::try_alloc(&mut core.scene, SKINS);
        assert_ne!(skin, 0);
        self.write(SKINS, SkinInstance::flags.index(), skin, skin_flags::LIVE, 1);
        self.write(SKINS, SkinInstance::mesh.index(), skin, mesh, 1);
        self.write(SKINS, SkinInstance::palette.index(), skin, 1u32, 1);
        self.write(SKINS, SkinInstance::joints.index(), skin, 2u16, 1);
        let drawable = self.scene.host.drawable(batch, at_x(x));
        self.write(1, Drawable::flags.index(), drawable, SHOWN, common::group("FLAGS"));
        let row = common::row(skin) as u32;
        self.write(1, Drawable::skin_mesh_instance.index(), drawable, row, common::group("IDENTITY"));
        (row, drawable)
    }

    /// Begins a frame to write rows in; [`World::end`] plans and draws it.
    fn begin(&mut self) {
        self.scene.device.inner.take_log();
        self.scene.device.take_writes();
        self.scene.begin();
    }

    /// Plans and draws the frame [`World::begin`] began: what it did on the device.
    fn end(&mut self) -> Frame {
        self.scene.end(&mut self.kinds);
        self.note();
        Frame {
            log: self.scene.device.inner.take_log(),
            writes: self.scene.device.take_writes(),
            instances: self.labelled("gbuffer/instances/scene"),
        }
    }

    /// The first output vertices the instance records the frame uploaded name (a record is 160 bytes, its
    /// ninth vector's first word the geometry flags with the first vertex above them), those that name one.
    fn tagged(frame: &Frame) -> Vec<u32> {
        let mut out = Vec::new();
        for (_, _, bytes) in frame.writes.iter().filter(|(to, ..)| frame.instances.contains(&to.0)) {
            assert_eq!(bytes.len() % 160, 0);
            for record in words(bytes).chunks_exact(40) {
                if record[32] >> FIRST_SHIFT != 0 {
                    out.push(record[32] >> FIRST_SHIFT);
                }
            }
        }
        out
    }

    /// Makes skin instance row `skin` live, or not.
    fn live(&mut self, skin: u32, live: bool) {
        let log_rows = self.scene.host.capacities.log_rows;
        let flags = if live { skin_flags::LIVE } else { 0 };
        common::write(&mut self.scene.host.core, SKINS, SkinInstance::flags.index(), skin as usize, flags, 1, log_rows);
    }

    /// One frame, in which the per-object caster moves (so the shadow maps are drawn again).
    fn frame(&mut self) -> Frame {
        self.scene.device.inner.take_log();
        self.scene.device.take_writes();
        self.scene.begin_moved();
        let status = self.scene.execute(&mut self.kinds);
        assert_eq!(status, Status::Ok, "{:?}", self.scene.host.core.graph.error());
        self.note();
        Frame {
            log: self.scene.device.inner.take_log(),
            writes: self.scene.device.take_writes(),
            instances: self.labelled("gbuffer/instances/scene"),
        }
    }

    /// A skinned mesh of 24 vertices and its instance, added in a frame of their own, and the frames until the
    /// kernel has run `runs` times: the skin instance's row, and the last frame.
    fn warm(&mut self, runs: u32) -> (u32, Frame) {
        self.scene.begin();
        let mesh = self.mesh(24);
        let skin = self.skinned(mesh, 0.1);
        self.scene.end(&mut self.kinds);
        self.note();
        (skin, self.until_ran(runs))
    }

    /// Frames until the kernel ran `runs` times more.
    fn until_ran(&mut self, runs: u32) -> Frame {
        let before = self.kind().kernel_frames();
        for _ in 0..WARM {
            let frame = self.frame();
            if self.kind().kernel_frames() >= before + runs {
                return frame;
            }
        }
        panic!("the kernel did not run {runs} times in {WARM} frames");
    }

    fn graph_buffer(&self, name: &str) -> BufferId {
        self.scene.host.core.graph.buffer(name).unwrap_or_else(|| panic!("no buffer {name}")).id
    }

    /// The words the frame wrote into graph buffer `name` at byte 0.
    fn uploaded(&self, frame: &Frame, name: &str) -> Vec<u32> {
        let id = self.graph_buffer(name);
        let write = frame.writes.iter().find(|(buffer, offset, _)| *buffer == id && *offset == 0);
        words(&write.unwrap_or_else(|| panic!("{name} was not written")).2)
    }

    /// The skin sources' words, as the commits wrote them.
    fn source_words(&self) -> Vec<u32> {
        let mut out = Vec::new();
        for (offset, bytes) in &self.sources {
            let at = *offset as usize / 4;
            let written = words(bytes);
            if out.len() < at + written.len() {
                out.resize(at + written.len(), 0);
            }
            out[at..at + written.len()].copy_from_slice(&written);
        }
        out
    }

    /// Whether the module of `draw`'s pipeline has `text`.
    fn module_has(&self, draw: &DrawRecord, text: &str) -> bool {
        self.scene.device.module_text(draw.pipeline).contains(text)
    }

    /// The words of every refusal said.
    fn said(&mut self) -> Vec<String> {
        let results = &mut self.scene.host.core.frame.results;
        let errors = errors(results);
        errors.iter().map(|error| results.refused(error.text_id).unwrap().to_owned()).collect()
    }
}

#[test]
fn a_skinned_mesh_draws_its_rest_pose_until_the_outputs_are_made_then_from_the_kernels_range() {
    let mut world = World::new();
    world.scene.begin();
    let mesh = world.mesh(24);
    let skin = world.skinned(mesh, 0.1);
    // a skin instance that is not live deforms nothing: the mesh kinds draw the mesh, and nothing is asked for
    world.live(skin, false);
    world.scene.end(&mut world.kinds);
    world.note();
    for _ in 0..WARM {
        let frame = world.frame();
        assert!(draws_of(&frame.log, GEOMETRY).iter().all(|draw| !world.module_has(draw, "skin_now")));
    }
    assert!(world.labelled("skin/kernel/now").is_empty());
    world.scene.begin();
    world.live(skin, true);
    world.scene.end(&mut world.kinds);
    world.note();
    // no outputs yet: the mesh kinds draw it, with the plain template (and the kind asked for its outputs)
    assert_eq!(world.kind().capacity(), 0);
    assert_eq!(world.kind().range_of(skin), None);
    assert_eq!(world.labelled("skin/kernel/now").len(), 1, "asked for");
    let mut rest = 0;
    for _ in 0..WARM {
        if world.kind().capacity() != 0 {
            break;
        }
        // (a frame planned before the outputs were there)
        let frame = world.frame();
        let draws = draws_of(&frame.log, GEOMETRY);
        rest += draws.len();
        assert!(draws.iter().all(|draw| !world.module_has(draw, "skin_now")), "the mesh kinds'");
        assert!(!frame.log.computes.iter().any(|compute| compute.label == LABEL));
    }
    assert_ne!(rest, 0, "drawn in its rest pose while the outputs are made");
    // the outputs: the least size, and the buffers once: the two outputs, and the casters' two tables of first
    // vertices, a word an instance each
    assert_eq!(world.kind().capacity(), 4096);
    for (label, bytes) in [
        ("skin/kernel/now", 4096 * 48),
        ("skin/kernel/previous", 4096 * 16),
        ("skin/kernel/firsts", u64::from(world.scene.host.capacities.instances) * 4),
        ("skin/kernel/firstsSecond", u64::from(world.scene.host.capacities.instances) * 4),
    ] {
        let made = world.labelled(label);
        assert_eq!(made.len(), 1, "{label}");
        assert_eq!(world.scene.device.inner.buffer(BufferId(made[0])).expect("alive").size, bytes, "{label}");
    }
    // and no copy of the casters stage's matrices and fades (K41: 68 bytes an instance of capacity)
    let own: Vec<&String> = world.made.iter().map(|(_, label)| label).filter(|label| label.starts_with("skin/")).collect();
    assert!(!own.iter().any(|label| label.ends_with("/worlds") || label.ends_with("/fades")), "{own:?}");
    // the kernel: one compute pass a frame, a workgroup for the mesh's 24 vertices, before every render pass
    let frame = world.until_ran(2);
    let kernel: Vec<_> = frame.log.computes.iter().filter(|compute| compute.label == LABEL).collect();
    assert_eq!(kernel.len(), 1);
    assert_eq!(kernel[0].dispatches.len(), 1);
    assert_eq!(kernel[0].dispatches[0].groups, [1, 1, 1]);
    assert!(kernel[0].submitted);
    let shadows = frame.log.passes.iter().position(|pass| pass.label == CASCADE).expect("the shadow maps");
    assert!(kernel[0].passes <= shadows, "before the shadow maps");
    assert_eq!(world.kind().skinned(), 24);
    // its range: from vertex 1 (vertex 0 is no instance's), written
    assert_eq!(world.kind().range_of(skin), Some((1, true)));
    // drawn by the kind in both scene passes: the kind's chunk, the three buffers at bindings 8 to 10 of group 2,
    // the mesh's own vertex buffer still at slot 0, and the instance's record carrying its first vertex
    let frame = world.until_ran(WARM as u32 / 2);
    let now = world.labelled("skin/kernel/now")[0];
    for label in [GEOMETRY, COLOUR] {
        let draws = draws_of(&frame.log, label);
        assert!(!draws.is_empty(), "{label}");
        for draw in draws {
            assert!(world.module_has(draw, "skin_now"), "{label}: the kind's chunk");
            assert!(world.module_has(draw, "kind_vertex_index"), "{label}");
            assert!(!draw.vertex_buffers[0].is_null());
            let group = world.scene.device.inner.bind_group(draw.bind_groups[2]).expect("group 2");
            let bound = |binding: u32| {
                group.iter().find(|entry| entry.binding == binding).map(|entry| match entry.resource {
                    render_device::BindingResource::Buffer { buffer, .. } => buffer.0,
                    _ => 0,
                })
            };
            assert_eq!(bound(8), Some(now), "{label}");
            assert_eq!(bound(9), Some(world.labelled("skin/kernel/previous")[0]), "{label}");
            assert_eq!(bound(10), Some(world.labelled("skin/kernel/firsts")[0]), "{label}");
        }
    }
    assert!(World::tagged(&frame).contains(&1), "an instance record names vertex 1");
}

#[test]
fn the_frames_uploads_are_what_the_twin_reads_and_a_run_is_seeded_until_the_kernel_wrote_it() {
    let mut world = World::new();
    let (skin, first) = world.warm(1);
    // the first run: seeded, so the previous position is the one deformed now (R138)
    let runs = world.uploaded(&first, RUNS);
    assert_eq!(runs[RUN_VERTICES], 24);
    assert_eq!(runs[RUN_FLAGS], RUN_SEED);
    let second = world.until_ran(1);
    let runs = world.uploaded(&second, RUNS);
    let expected = {
        let mut run = [0u32; RUN_WORDS];
        run[RUN_VERTICES] = 24;
        run[RUN_AT] = 0;
        run[RUN_STRIDE] = VERTEX_WORDS as u32;
        run[RUN_NORMAL] = 3;
        run[RUN_TANGENT] = NONE;
        run[RUN_JOINTS] = (24 * VERTEX_WORDS) as u32;
        run[RUN_INFLUENCES] = 4;
        run[RUN_MORPHS] = NONE;
        run[RUN_PALETTE] = 1;
        run[RUN_PALETTE_JOINTS] = 2;
        run[RUN_OUT] = 1;
        run
    };
    assert_eq!(runs[..RUN_WORDS], expected);
    assert_eq!(world.kind().runs(), &runs[..RUN_WORDS]);
    let work = world.uploaded(&second, WORK);
    assert_eq!(work[..WORK_WORDS], [0, 0]);
    assert_eq!(world.kind().work(), [0, 0]);
    assert_eq!(world.kind().range_of(skin), Some((1, true)));
    // the twin over what was uploaded: every vertex of the cube moved as the palette's joint says, its normal
    // kept, and the previous position the one before (here: none was written, so zeros)
    let palette: Vec<f32> = world.uploaded(&second, PALETTE).iter().map(|&word| f32::from_bits(word)).collect();
    let sources = world.source_words();
    assert_eq!(sources.len(), 24 * (VERTEX_WORDS + JOINT_WORDS));
    let mut now = vec![0.0f32; 32 * OUT_VECTORS * 4];
    let mut previous = vec![0.0f32; 32 * 4];
    twin::run(&work[..WORK_WORDS], &runs[..RUN_WORDS], &sources, &palette, &[], &mut now, &mut previous);
    let (cube, _) = cube_in(LAYOUT);
    for vertex in 0..24 {
        let rest = &cube[vertex * VERTEX_WORDS..];
        let out = &now[(1 + vertex) * OUT_VECTORS * 4..];
        assert_eq!(out[..4], [rest[0] + MOVED, rest[1], rest[2], 1.0], "vertex {vertex}");
        assert_eq!(out[4..8], [rest[3], rest[4], rest[5], 0.0], "vertex {vertex}");
        assert_eq!(out[8..12], [0.0; 4], "no tangents");
        assert_eq!(previous[(1 + vertex) * 4..(2 + vertex) * 4], [0.0; 4]);
    }
    assert_eq!(now[..OUT_VECTORS * 4], [0.0; 12], "vertex 0 is no instance's");
    // seeded, the same run writes the position as the previous one too
    let mut seeded = runs[..RUN_WORDS].to_vec();
    seeded[RUN_FLAGS] = RUN_SEED;
    twin::run(&work[..WORK_WORDS], &seeded, &sources, &palette, &[], &mut now, &mut previous);
    assert_eq!(previous[4..8], now[OUT_VECTORS * 4..OUT_VECTORS * 4 + 4]);
}

#[test]
fn a_caster_draws_the_shadow_passs_own_instances_and_reads_its_first_vertex_by_them() {
    let mut world = World::new();
    let (skin, _) = world.warm(2);
    assert_eq!(world.kind().range_of(skin), Some((1, true)));
    let frame = world.until_ran(WARM as u32 / 2);
    // the kind keeps no copy of the casters stage's matrices and fades (the review's K41): its own are the outputs
    // and two tables of first vertices, one a base the frame's shadow passes count their instances from
    assert_eq!(world.labelled("skin/kernel/worlds"), [0u32; 0]);
    assert_eq!(world.labelled("skin/kernel/fades"), [0u32; 0]);
    let tables = ["firsts", "firstsSecond"].map(|name| world.labelled(&format!("skin/kernel/{name}"))[0]);
    let now = world.labelled("skin/kernel/now")[0];
    let bases: Vec<u32> = world.kind().caster_bases().collect();
    let written = |id: u32| frame.writes.iter().find(|(buffer, ..)| buffer.0 == id);
    let label_of = |id: u32| world.made.iter().find(|(made, _)| *made == id).map(|(_, label)| label.as_str());
    let mut cast = Vec::new();
    for label in [CASCADE, SPOT, POINT] {
        for draw in draws_of(&frame.log, label) {
            assert!(world.module_has(draw, "skin_firsts"), "{label}: the kind's caster chunk");
            let group = world.scene.device.inner.bind_group(draw.bind_groups[2]).expect("group 2");
            let bound = |binding: u32| {
                group.iter().find(|entry| entry.binding == binding).map(|entry| match entry.resource {
                    render_device::BindingResource::Buffer { buffer, .. } => buffer.0,
                    _ => 0,
                })
            };
            // its instances are the pass's own buffers (bindings 0 and 1), as a mesh's caster's: no buffer of the
            // kind's
            let (worlds, fades) = (bound(0).expect("the worlds"), bound(1).expect("the fades"));
            let pass = label.split('/').next().expect("the pass's module");
            for (buffer, name) in [(worlds, "worlds"), (fades, "fades")] {
                let made = label_of(buffer).expect("a buffer the device made");
                assert!(made.starts_with(&format!("{pass}/{name}/")), "{label}: {made}");
            }
            assert_eq!(bound(8), Some(now), "{label}");
            // the table of first vertices (binding 10) is the one of the pass's base, written from the lowest
            // instance a skinned range drew
            let which = tables.iter().position(|&table| Some(table) == bound(10)).expect("a table of the kind's");
            let base = bases[which];
            let (_, at, table) = written(tables[which]).expect("the table is written");
            let low = (*at / 4) as usize;
            let table = words(table);
            assert_eq!(table, world.kind().caster_firsts(base), "{label}");
            // the pass's bytes, which the kind changed nothing of: its instances uploaded from its base, where each
            // of the draw's instances is the skinned instance's own matrix; and the kind's table names vertex 1 at
            // the same instance
            let (_, at, matrices) = written(worlds).expect("the pass uploads its instances");
            assert_eq!(*at, 0, "{label}: from the pass's base");
            let first = draw.first_instance as usize;
            assert!(first >= low, "{label}");
            for instance in first..first + draw.instance_count as usize {
                assert_eq!(table[instance - low], 1, "{label}: instance {instance}");
                let matrix = &matrices[instance * 64..(instance + 1) * 64];
                let floats: Vec<f32> = words(matrix).into_iter().map(f32::from_bits).collect();
                assert_eq!(floats, at_x(0.1), "{label}: instance {instance}");
            }
            cast.push((label, base));
        }
    }
    assert!(cast.iter().any(|(label, _)| *label == CASCADE), "the skinned mesh casts in the cascades: {cast:?}");
    // a pass whose base is not entry 0 drew it: the table is by the pass's instance, not by the entry
    assert!(cast.iter().any(|(_, base)| *base != 0), "a pass that counts from a base of its own: {cast:?}");
}

#[test]
fn a_levels_mesh_draws_from_the_skins_one_range_and_a_level_change_keeps_the_previous_position() {
    let mut world = World::new();
    world.scene.begin();
    let mesh = world.mesh(24);
    // a level's mesh: the same 24 vertices under fewer indices; and a mesh of other vertices, which is no level
    let level = world.mesh_of(24, LEVEL);
    let foreign = world.mesh_of(20, FOREIGN);
    let (skin, drawable) = world.skinned_at(mesh, 0.1);
    let fine = world.batch_of(mesh, INDICES);
    let coarse = world.batch_of(level, LEVEL);
    let other = world.batch_of(foreign, FOREIGN);
    world.scene.end(&mut world.kinds);
    world.note();
    world.until_ran(3);
    assert_eq!(world.kind().range_of(skin), Some((1, true)));

    // the drawable's level changes: every pass draws the level's batch from this frame on
    world.begin();
    world.levels(drawable, coarse);
    let changed = world.end();
    // the skin's one range, and not seeded: the previous position is the one the frame before drew, whatever the
    // level it was drawn at (R138), read from level 0's sources
    let runs = world.uploaded(&changed, RUNS);
    assert_eq!((runs[RUN_OUT], runs[RUN_FLAGS], runs[RUN_VERTICES], runs[RUN_AT]), (1, 0, 24, 0));
    assert_eq!(world.kind().runs().len(), RUN_WORDS, "one run: one deform serves every level");
    assert_eq!(world.kind().range_of(skin), Some((1, true)));
    let frame = world.until_ran(WARM as u32 / 2);
    for (label, chunk) in [(GEOMETRY, "skin_now"), (COLOUR, "skin_now"), (CASCADE, "skin_firsts")] {
        let draws = draws_with(&frame.log, label, LEVEL);
        assert!(!draws.is_empty(), "{label}: the level's indices");
        assert!(draws.iter().all(|draw| world.module_has(draw, chunk)), "{label}: the kind's chunk");
        assert!(draws_of(&frame.log, label).is_empty(), "{label}: level 0 is not drawn");
    }
    let tagged = World::tagged(&frame);
    assert!(!tagged.is_empty() && tagged.iter().all(|&first| first == 1), "{tagged:?}");
    let cast = |world: &World| -> Vec<u32> {
        let kind = world.kind();
        kind.caster_bases().flat_map(|base| kind.caster_firsts(base).to_vec()).collect()
    };
    assert!(cast(&world).contains(&1));
    let kernel: Vec<_> = frame.log.computes.iter().filter(|compute| compute.label == LABEL).collect();
    assert_eq!(kernel.len(), 1);
    assert_eq!(kernel[0].dispatches[0].groups, [1, 1, 1]);
    assert_eq!(world.uploaded(&frame, RUNS)[RUN_FLAGS], 0);

    // back at level 0: the same range, still not seeded
    world.begin();
    world.levels(drawable, fine);
    let back = world.end();
    let runs = world.uploaded(&back, RUNS);
    assert_eq!((runs[RUN_OUT], runs[RUN_FLAGS]), (1, 0));
    let frame = world.until_ran(2);
    assert!(!draws_of(&frame.log, GEOMETRY).is_empty());
    assert!(draws_with(&frame.log, GEOMETRY, LEVEL).is_empty());

    // a mesh of other vertices is no level of the skin: the kind draws it (it has joints), from its own vertices
    world.begin();
    world.levels(drawable, other);
    world.end();
    let mut frame = world.frame();
    for _ in 0..WARM {
        frame = world.frame();
    }
    let draws = draws_with(&frame.log, GEOMETRY, FOREIGN);
    assert!(!draws.is_empty());
    assert!(draws.iter().all(|draw| world.module_has(draw, "skin_now")));
    assert_eq!(World::tagged(&frame), [0u32; 0], "no record names an output vertex");
    assert!(cast(&world).iter().all(|&first| first == 0));
}

/// The workgroups of each dispatch of the frame's kernel.
fn dispatched(frame: &Frame) -> Vec<[u32; 3]> {
    frame
        .log
        .computes
        .iter()
        .filter(|compute| compute.label == LABEL)
        .flat_map(|compute| compute.dispatches.iter().map(|dispatch| dispatch.groups))
        .collect()
}

/// Each run of `runs`: the first output vertex it writes, and its flags.
fn runs_of(runs: &[u32]) -> Vec<(u32, u32)> {
    runs.chunks_exact(RUN_WORDS).map(|run| (run[RUN_OUT], run[RUN_FLAGS])).collect()
}

/// A thousand live skins of 100 vertices in one batch, ten of them by the scene's lights and in the view, the
/// others a kilometre and more off along x, where the view (which sees what is left of x = 100) and the scene's
/// shadow maps do not reach; the frames until the outputs hold them all and the kernel runs. Each skin's row and
/// drawable. The last one is of a mesh of its own (the same shape), which no other skin deforms.
fn thousand(world: &mut World) -> Vec<(u32, u32)> {
    world.room(1000);
    world.scene.host.views[0].planes[..4].copy_from_slice(&[-1.0, 0.0, 0.0, 100.0]);
    world.scene.begin();
    let mesh = world.mesh(100);
    let own = world.mesh(100);
    let batch = world.batch_of(mesh, INDICES);
    let skins: Vec<_> = (0..1000)
        .map(|at| {
            let x = if at < 10 { 0.1 * at as f32 } else { 1000.0 + 2.0 * at as f32 };
            if at == 999 {
                world.skinned_at(own, x)
            } else {
                world.skinned_in(batch, mesh, x)
            }
        })
        .collect();
    world.scene.end(&mut world.kinds);
    world.note();
    for _ in 0..2 * WARM {
        world.frame();
    }
    skins
}

#[test]
fn a_frame_of_a_thousand_live_skins_deforms_the_ten_a_view_or_a_shadow_map_draws() {
    let mut world = World::new();
    let skins = thousand(&mut world);
    let first_of = |world: &World, at: usize| world.kind().range_of(skins[at].0).expect("a range").0;
    // every live instance keeps a range of the outputs (100,000 vertices and vertex 0) ...
    assert_eq!(world.kind().capacity(), 131_072);
    assert!(skins.iter().all(|(skin, _)| world.kind().range_of(*skin).is_some()));
    // ... and the frame's kernel deforms the ten drawn: two workgroups for each one's 100 vertices, in one dispatch
    let frame = world.frame();
    assert_eq!(dispatched(&frame), [[20, 1, 1]]);
    assert_eq!(world.kind().skinned(), 10 * 100);
    assert_eq!(world.kind().work().len(), 20 * WORK_WORDS);
    let ten: Vec<(u32, u32)> = (0..10).map(|at| (first_of(&world, at), 0)).collect();
    assert_eq!(runs_of(world.kind().runs()), ten, "the ten's runs, their previous position the frame before's");
    assert_eq!(world.uploaded(&frame, RUNS).len(), 10 * RUN_WORDS);
    // the others were never deformed
    let written = |world: &World| skins.iter().filter(|(skin, _)| world.kind().range_of(*skin).unwrap().1).count();
    assert_eq!(written(&world), 10);
    let mut drawn = World::tagged(&frame);
    drawn.sort_unstable();
    drawn.dedup();
    assert_eq!(drawn, ten.iter().map(|(first, _)| *first).collect::<Vec<_>>(), "and the ten are drawn from theirs");

    // no view sees them: the shadow maps still draw the ten, so they are still deformed
    world.scene.host.views[0].planes[..4].copy_from_slice(&[-1.0, 0.0, 0.0, -100.0]);
    for _ in 0..3 {
        let frame = world.frame();
        assert!(World::tagged(&frame).is_empty(), "no view draws one");
        assert!(!draws_of(&frame.log, CASCADE).is_empty(), "the cascades draw them");
        assert_eq!(dispatched(&frame), [[20, 1, 1]]);
        assert_eq!(runs_of(world.kind().runs()), ten);
    }
    world.scene.host.views[0].planes[..4].copy_from_slice(&[-1.0, 0.0, 0.0, 100.0]);
    world.frame();

    // one of the ten is hidden (no view, no map): nine are deformed
    world.begin();
    world.show(skins[3].1, false);
    let frame = world.end();
    assert_eq!(dispatched(&frame), [[18, 1, 1]]);
    assert_eq!(world.kind().skinned(), 9 * 100);
    world.frame();
    world.frame();
    // shown again after frames it was not deformed in: deformed in that frame, drawn from its range in that frame,
    // and its previous position is its current one (R138), not the pose it was hidden in
    world.begin();
    world.show(skins[3].1, true);
    let frame = world.end();
    assert_eq!(dispatched(&frame), [[20, 1, 1]]);
    let back = first_of(&world, 3);
    let seeded: Vec<(u32, u32)> =
        ten.iter().map(|&(first, _)| (first, if first == back { RUN_SEED } else { 0 })).collect();
    assert_eq!(runs_of(world.kind().runs()), seeded);
    assert!(World::tagged(&frame).contains(&back), "drawn deformed in the frame it is back in");
    let frame = world.frame();
    assert_eq!(runs_of(world.kind().runs()), ten, "the frame after, its previous position is true again");
    assert!(World::tagged(&frame).contains(&back));

    // nothing drawn: one workgroup of a run of no vertex, which writes nothing and keeps the kernel ready
    world.begin();
    for at in 0..10 {
        world.show(skins[at].1, false);
    }
    world.end();
    for _ in 0..3 {
        let ran = world.kind().kernel_frames();
        let frame = world.frame();
        assert_eq!(dispatched(&frame), [[1, 1, 1]]);
        assert_eq!(world.kind().runs(), [0; RUN_WORDS]);
        assert_eq!(world.kind().work(), [0; WORK_WORDS]);
        assert_eq!(world.kind().skinned(), 0);
        assert_eq!(world.kind().kernel_frames(), ran + 1);
    }
    // all ten back at once: each deformed and drawn from its range in that frame, each seeded
    world.begin();
    for at in 0..10 {
        world.show(skins[at].1, true);
    }
    let frame = world.end();
    assert_eq!(dispatched(&frame), [[20, 1, 1]]);
    let all_seeded: Vec<(u32, u32)> = ten.iter().map(|&(first, _)| (first, RUN_SEED)).collect();
    assert_eq!(runs_of(world.kind().runs()), all_seeded);
    let mut drawn = World::tagged(&frame);
    drawn.sort_unstable();
    drawn.dedup();
    assert_eq!(drawn, ten.iter().map(|(first, _)| *first).collect::<Vec<_>>());
    world.frame();
    assert_eq!(runs_of(world.kind().runs()), ten);

    // a skin never drawn since it was made, of a mesh no other skin deforms, walks into the view: deformed, seeded
    // and drawn from its range in the frame it is first seen in (its mesh's words were found where the kernel
    // reads while it waited)
    assert!(!world.kind().range_of(skins[999].0).unwrap().1);
    world.begin();
    world.write(1, Drawable::world.index(), skins[999].1, at_x(1.5), common::group("TRANSFORM"));
    let frame = world.end();
    assert_eq!(dispatched(&frame), [[22, 1, 1]]);
    let walked = first_of(&world, 999);
    assert!(runs_of(world.kind().runs()).contains(&(walked, RUN_SEED)));
    assert!(World::tagged(&frame).contains(&walked));
    assert_eq!(written(&world), 11);
    world.frame();
    assert!(runs_of(world.kind().runs()).contains(&(walked, 0)));
}

#[test]
fn a_frame_of_a_thousand_live_skins_allocates_nothing_drawn_or_not() {
    let mut world = World::new();
    let skins = thousand(&mut world);
    // sampled, each counted over the frame's execution (the plan of its views, the kinds' setup with the walk of
    // the shadow rows' lists, every pass): steady frames of ten drawn; then the frames one is hidden in, stays
    // hidden in, and is back in; then frames of none drawn
    let counted = |world: &mut World, groups: u32| {
        world.scene.host.plan();
        let before = ALLOCATIONS.with(Cell::get);
        let status = world.scene.execute(&mut world.kinds);
        let allocated = ALLOCATIONS.with(Cell::get) - before;
        assert_eq!(status, Status::Ok);
        let frame = Frame {
            log: world.scene.device.inner.take_log(),
            writes: world.scene.device.take_writes(),
            instances: Vec::new(),
        };
        assert_eq!(dispatched(&frame), [[groups, 1, 1]]);
        assert_eq!(allocated, 0);
    };
    for _ in 0..3 {
        world.begin();
        counted(&mut world, 20);
    }
    for (shown, groups) in [(false, 18), (false, 18), (true, 20), (true, 20)] {
        world.begin();
        world.show(skins[3].1, shown);
        counted(&mut world, groups);
    }
    world.begin();
    for at in 0..10 {
        world.show(skins[at].1, false);
    }
    world.scene.end(&mut world.kinds);
    for _ in 0..3 {
        world.begin();
        counted(&mut world, 1);
    }
}

#[test]
fn the_host_reads_the_vertices_the_last_frames_kernel_deformed() {
    // (task D14b, K43: `Diagnostics.skinned_vertices`, `results::diagnostics`.) Frames drawn through the engine's
    // own table of kinds (`frame::execute_frame`, as `render-wasm` draws them), on a surface of their own.
    let mut world = World::new();
    let core = &mut world.scene.host.core;
    let surface = passes::present_surface_attach(&mut core.passes, &mut world.scene.device, Box::new(()));
    assert_ne!(surface, 0);
    let configured =
        passes::present_surface_configure(&mut core.passes, &mut core.graph, Some(&mut world.scene.device), surface, 640, 360);
    assert_eq!(configured, Status::Ok);
    let frame = |world: &mut World| {
        world.scene.host.plan();
        let core = &mut world.scene.host.core;
        let status = render_core::frame::execute_frame(core, &mut world.scene.device, surface);
        assert_eq!(status, Status::Ok, "{:?}", core.graph.error());
        common::diagnostics(core).skinned_vertices
    };
    // three live skins of 100 vertices: two in the view, one where nothing draws it
    world.scene.host.views[0].planes[..4].copy_from_slice(&[-1.0, 0.0, 0.0, 100.0]);
    world.scene.begin();
    let mesh = world.mesh(100);
    let near = [world.skinned_at(mesh, 0.1), world.skinned_at(mesh, 0.6)];
    world.skinned_at(mesh, 2000.0);
    // nothing until the kernel runs, then the vertices of the two the frames draw
    let mut read = vec![frame(&mut world)];
    for _ in 0..2 * WARM {
        world.scene.begin();
        read.push(frame(&mut world));
    }
    assert_eq!(read[0], 0);
    assert!(read.iter().all(|&vertices| vertices == 0 || vertices == 200), "{read:?}");
    assert_eq!(read[read.len() - 3..], [200; 3]);
    // one hidden: the other's; both: none, though the kernel's pass still runs
    world.scene.begin();
    world.show(near[0].1, false);
    assert_eq!(frame(&mut world), 100);
    world.scene.begin();
    world.show(near[1].1, false);
    assert_eq!(frame(&mut world), 0);
    world.scene.begin();
    world.show(near[1].1, true);
    assert_eq!(frame(&mut world), 100);
}

#[test]
fn a_device_made_again_seeds_every_run_again() {
    let mut world = World::new();
    world.scene.begin();
    let mesh = world.mesh(24);
    let skin = world.skinned(mesh, 0.1);
    world.scene.end(&mut world.kinds);
    world.note();
    world.until_ran(3);
    assert_eq!(world.kind().range_of(skin), Some((1, true)));
    world.scene.restore();
    world.scene.commit_meshes();
    world.made.clear();
    world.sources.clear();
    world.commit(mesh, 24);
    // nothing of the device before: no outputs, no range, until they are made on this one
    world.frame();
    assert_eq!(world.kind().capacity(), 0);
    assert_eq!(world.kind().range_of(skin), None);
    let frame = world.until_ran(1);
    assert_eq!(world.uploaded(&frame, RUNS)[RUN_FLAGS], RUN_SEED, "its previous is its current");
    let frame = world.until_ran(1);
    assert_eq!(world.uploaded(&frame, RUNS)[RUN_FLAGS], 0);
    assert_eq!(world.kind().range_of(skin), Some((1, true)));
}

#[test]
fn outputs_the_device_has_no_memory_for_are_named_once_and_the_mesh_keeps_its_rest_pose() {
    let mut world = World::new();
    world.scene.begin();
    let mesh = world.mesh(24);
    world.scene.end(&mut world.kinds);
    world.note();
    // (the mesh's own buffers are answered for before the device runs out)
    world.frame();
    world.frame();
    world.scene.begin();
    let skin = world.skinned(mesh, 0.1);
    world.scene.device.inner.set_memory(Some(0));
    world.scene.end(&mut world.kinds);
    world.note();
    let mut rest = 0;
    for _ in 0..WARM {
        let frame = world.frame();
        let draws = draws_of(&frame.log, GEOMETRY);
        rest += draws.len();
        assert!(draws.iter().all(|draw| !world.module_has(draw, "skin_now")));
        assert!(!frame.log.computes.iter().any(|compute| compute.label == LABEL));
    }
    assert_ne!(rest, 0, "drawn in its rest pose");
    assert_eq!(world.kind().capacity(), 0);
    assert_eq!(world.kind().range_of(skin), None);
    let said: Vec<String> = world.said().into_iter().filter(|words| words.contains("skin output")).collect();
    let bytes = 4096 * (48 + 16);
    assert_eq!(
        said,
        [format!(
            "skinned meshes draw their rest pose: the device has no memory for {bytes} bytes of skin output (4096 vertices)"
        )]
    );
    assert_eq!(world.labelled("skin/kernel/now").len(), 1, "asked once while the need is the same");
    // room again, and another skin to deform: asked again, made, and both are deformed
    world.scene.device.inner.set_memory(None);
    world.scene.begin();
    let other = world.skinned(mesh, 0.3);
    world.scene.end(&mut world.kinds);
    world.note();
    world.until_ran(2);
    assert_eq!(world.kind().capacity(), 4096);
    assert_eq!(world.kind().range_of(skin), Some((1, true)));
    assert_eq!(world.kind().range_of(other), Some((25, true)));
}

#[test]
fn the_outputs_grow_by_a_copy_after_the_frames_kernel_and_each_range_keeps_its_place() {
    let mut world = World::new();
    let (skin, _) = world.warm(2);
    // a mesh of 5000 vertices does not fit the 4096 the outputs hold
    world.scene.begin();
    let large = world.mesh(5000);
    let other = world.skinned(large, 0.3);
    world.scene.end(&mut world.kinds);
    world.note();
    let old = world.labelled("skin/kernel/now")[0];
    let old_previous = world.labelled("skin/kernel/previous")[0];
    let mut copies = Vec::new();
    for _ in 0..WARM {
        let frame = world.frame();
        if world.kind().capacity() == 4096 {
            // not made yet: the first is deformed as before, the other has no range
            assert_eq!(world.kind().range_of(skin), Some((1, true)));
            assert_eq!(world.kind().range_of(other), None);
        }
        let kernel = frame.log.computes.iter().position(|compute| compute.label == LABEL);
        for copy in &frame.log.buffer_copies {
            copies.push((copy.copy, kernel.is_some_and(|kernel| copy.computes > kernel)));
        }
    }
    assert_eq!(world.kind().capacity(), 8192);
    let now = *world.labelled("skin/kernel/now").last().unwrap();
    let previous = *world.labelled("skin/kernel/previous").last().unwrap();
    assert_ne!(now, old);
    // what the old outputs held, the 25 vertices up to the first range's end, copied after the frame's kernel
    let moved: Vec<_> = copies
        .iter()
        .map(|(copy, after)| (copy.source.0, copy.destination.0, copy.size, *after))
        .collect();
    assert_eq!(moved, [(old, now, 25 * 48, true), (old_previous, previous, 25 * 16, true)]);
    for table in ["firsts", "firstsSecond"] {
        assert_eq!(world.labelled(&format!("skin/kernel/{table}")).len(), 1, "the casters' tables are kept");
    }
    // the first keeps its range and stays written (its previous position came across); the other has its own
    assert_eq!(world.kind().range_of(skin), Some((1, true)));
    assert_eq!(world.kind().range_of(other), Some((25, true)));
    let frame = world.until_ran(1);
    let runs = world.uploaded(&frame, RUNS);
    assert_eq!((runs[RUN_OUT], runs[RUN_FLAGS]), (1, 0));
    assert_eq!((runs[RUN_WORDS + RUN_OUT], runs[RUN_WORDS + RUN_VERTICES]), (25, 5000));
    assert_eq!(world.kind().work().len(), (1 + 5000usize.div_ceil(64)) * WORK_WORDS);
}

/// The instances' capacity grows while skins are drawn (shadows are switched on in play: every caster is an instance a
/// cascade more), and the vertices with it need no more: the casters' tables take their new length by themselves. Run
/// 1 on a GPU: the tables were written past the end of the buffers made for the old length, and every frame failed.
#[test]
fn the_casters_tables_grow_with_the_instances_and_the_outputs_are_kept() {
    let mut world = World::new();
    let (skin, _) = world.warm(2);
    let now = world.labelled("skin/kernel/now");
    let before = world.scene.host.capacities.instances;
    world.room(before);
    // enough drawables before the skinned one for its instances to be past the old tables' end
    world.scene.begin();
    let batch = world.batch_of(world.scene.made.first.1, 36);
    for _ in 0..before {
        let drawable = world.scene.host.drawable(batch, at_x(0.0));
        let flags = drawable_flags::LIVE | drawable_flags::VISIBLE | drawable_flags::CAST_SHADOW;
        world.write(1, Drawable::flags.index(), drawable, flags, common::group("FLAGS"));
    }
    world.scene.end(&mut world.kinds);
    world.note();
    // (every frame's status is Ok: `World::frame` asserts it)
    for _ in 0..WARM {
        world.frame();
    }
    for table in ["firsts", "firstsSecond"] {
        assert_eq!(world.labelled(&format!("skin/kernel/{table}")).len(), 2, "{table}: made again, once");
    }
    assert_eq!(world.labelled("skin/kernel/now"), now, "the outputs are the ones they were");
    assert_eq!(world.kind().range_of(skin), Some((1, true)));
    let frame = world.until_ran(1);
    let cast = draws_of(&frame.log, CASCADE);
    assert!(!cast.is_empty(), "the skinned mesh casts");
    assert!(cast.iter().all(|draw| world.module_has(draw, "skin_firsts")), "posed, not in its rest pose");
}

/// The device has no memory for the longer tables: said once, the ones there are stay (with the outputs), and the frame
/// is drawn: what is within them is cast posed.
#[test]
fn longer_casters_tables_the_device_has_no_memory_for_are_named_once_and_the_ones_there_are_stay() {
    let mut world = World::new();
    let (skin, _) = world.warm(2);
    let tables = ["skin/kernel/firsts", "skin/kernel/firstsSecond"];
    let before = tables.map(|table| world.labelled(table)[0]);
    // (the kind's room alone grows: no other pass has a buffer to make once the device has no memory left)
    let mut wider = world.scene.host.capacities;
    wider.instances *= 2;
    assert!(world.kinds.reserve(&wider));
    world.scene.device.inner.set_memory(Some(0));
    let mut last = world.frame();
    for _ in 0..WARM {
        last = world.frame();
    }
    let said: Vec<String> = world.said().into_iter().filter(|words| words.contains("caster tables")).collect();
    let bytes = 3 * 4 * wider.instances;
    assert_eq!(
        said,
        [format!("some skinned meshes cast their rest pose: the device has no memory for {bytes} bytes of caster tables")]
    );
    assert_eq!(world.kind().range_of(skin), Some((1, true)));
    let cast = draws_of(&last.log, CASCADE);
    assert!(!cast.is_empty() && cast.iter().all(|draw| world.module_has(draw, "skin_firsts")));
    for table in before {
        assert!(last.writes.iter().any(|(buffer, ..)| buffer.0 == table), "the tables there are, written");
    }
}

/// The packet of a page that frees the first skin instance row it handed out in one frame and gives it to a new
/// instance of `mesh` in the next, frame `number`: the two frames as one merged packet, as a core that took neither
/// apart is given them. The page has no other row.
fn skin_row_used_again(capacities: &Capacities, mesh: u32, number: u32) -> Vec<u8> {
    let mut page = common::core();
    fn packed(page: &mut Core) -> Vec<u8> {
        let mut out = vec![0u8; 1 << 16];
        let length = packet::pack(page, &mut out) as usize;
        assert_ne!(length, 0, "the packet did not fit");
        out.truncate(length);
        out
    }
    let log_rows = capacities.log_rows;
    let instance = |page: &mut Core| {
        let skin = scene::try_alloc(&mut page.scene, SKINS);
        assert_ne!(skin, 0);
        let row = common::row(skin);
        common::write(page, SKINS, SkinInstance::flags.index(), row, skin_flags::LIVE, 1, log_rows);
        common::write(page, SKINS, SkinInstance::mesh.index(), row, mesh, 1, log_rows);
        common::write(page, SKINS, SkinInstance::palette.index(), row, 1u32, 1, log_rows);
        common::write(page, SKINS, SkinInstance::joints.index(), row, 2u16, 1, log_rows);
        skin
    };
    assert_eq!(common::begin(&mut page, capacities, number - 2), Status::Ok);
    let first = instance(&mut page);
    packed(&mut page);
    assert_eq!(common::begin(&mut page, capacities, number - 1), Status::Ok);
    scene::free(&mut page.scene, SKINS, first);
    let older = packed(&mut page);
    assert_eq!(common::begin(&mut page, capacities, number), Status::Ok);
    let second = instance(&mut page);
    assert_eq!(common::row(second), common::row(first), "the page hands the row out again");
    assert_ne!(second, first, "to another skin");
    let newer = packed(&mut page);
    let mut merged = vec![0u8; 1 << 16];
    let length = packet::merge(&mut page, &older, &newer, &mut merged) as usize;
    assert_ne!(length, 0, "the merge failed");
    merged.truncate(length);
    merged
}

#[test]
fn a_skin_row_freed_and_given_to_a_new_skin_in_one_core_frame_starts_seeded() {
    // (the review's K65: the kind's slot is the row's, and the row was another skin's a frame ago)
    let mut world = World::new();
    let (skin, _) = world.warm(2);
    let steady = world.until_ran(1);
    assert_eq!(world.uploaded(&steady, RUNS)[RUN_FLAGS], 0, "the kernel wrote its range the frame before");
    assert_eq!(skin, 1, "the test's ground: the page's first row is this one");
    // the free and the new skin of the same mesh reach the core in one frame: the row is live before and after
    world.begin();
    let number = world.scene.host.core.frame.settings.frame;
    let mesh: u32 = common::read(&mut world.scene.host.core, SKINS, SkinInstance::mesh.index(), skin as usize);
    let packet = skin_row_used_again(&world.scene.host.capacities, mesh, number);
    assert!(packet::apply(&mut world.scene.host.core, &packet));
    let frame = world.end();
    let runs = world.uploaded(&frame, RUNS);
    assert_eq!(runs[RUN_VERTICES], 24);
    assert_eq!(runs[RUN_FLAGS], RUN_SEED, "the skin before's pose is no previous position of this one");
    // from the next frame the range holds its own pose
    let next = world.until_ran(1);
    assert_eq!(world.uploaded(&next, RUNS)[RUN_FLAGS], 0);
    assert_eq!(world.kind().range_of(skin).map(|(_, written)| written), Some(true));
}

/// The scene's light rows, in the order `kinds_host` makes them: the cascaded sun, the spot light, the point light.
const LIGHTS: u32 = 14;
const SUN: usize = 1;
const SPOT_LIGHT: usize = 2;
const POINT_LIGHT: usize = 3;

#[test]
fn a_skin_that_only_a_spot_map_or_only_a_point_lights_faces_draw_is_deformed() {
    // (the review's K67: the kind's walk of the shadow rows, `Skin::mark_cast`, a kind of local row at a time)
    for (only, label) in [(SPOT_LIGHT, SPOT), (POINT_LIGHT, POINT)] {
        let mut world = World::new();
        let (skin, _) = world.warm(2);
        // no view sees it, and one light alone casts
        world.scene.host.views[0].planes[..4].copy_from_slice(&[-1.0, 0.0, 0.0, -100.0]);
        world.begin();
        let log_rows = world.scene.host.capacities.log_rows;
        for light in [SUN, SPOT_LIGHT, POINT_LIGHT] {
            let mut flags = light_flags::LIVE | light_flags::ENABLED;
            if light == SUN {
                flags |= light_flags::CASCADED | light_flags::MAIN;
            }
            if light == only {
                flags |= light_flags::CASTS_SHADOWS;
            }
            common::write(&mut world.scene.host.core, LIGHTS, Light::flags.index(), light, flags, 1, log_rows);
        }
        world.end();
        world.frame();
        for _ in 0..3 {
            let frame = world.frame();
            assert!(World::tagged(&frame).is_empty(), "{label}: no view draws it");
            for other in [CASCADE, SPOT, POINT] {
                assert_eq!(draws_of(&frame.log, other).is_empty(), other != label, "{label}: {other}");
            }
            // its 24 vertices, deformed for the map: not the run of no vertex of a frame that draws no skin
            assert_eq!(world.kind().skinned(), 24, "{label}");
            let first = world.kind().range_of(skin).expect("a range").0;
            assert_eq!(runs_of(world.kind().runs()), [(first, 0)], "{label}");
            assert_eq!(world.uploaded(&frame, RUNS)[RUN_VERTICES], 24, "{label}");
        }
    }
}

#[test]
fn a_skin_row_given_another_mesh_of_as_many_vertices_is_deformed_from_that_mesh_seeded() {
    // (the review's K67: `Skin::hold` of a row whose range was another mesh's)
    let mut world = World::new();
    world.scene.begin();
    let mesh = world.mesh(24);
    let (skin, drawable) = world.skinned_at(mesh, 0.1);
    world.scene.end(&mut world.kinds);
    world.note();
    world.until_ran(2);
    let steady = world.until_ran(1);
    let runs = world.uploaded(&steady, RUNS);
    assert_eq!((runs[RUN_AT], runs[RUN_FLAGS]), (0, 0), "the first mesh's words, a pose of the frame before");
    // the instance becomes one of another mesh, of as many vertices: the same row, live before and after
    world.begin();
    let other = world.mesh(24);
    let batch = world.batch_of(other, INDICES);
    world.levels(drawable, batch);
    let log_rows = world.scene.host.capacities.log_rows;
    common::write(&mut world.scene.host.core, SKINS, SkinInstance::mesh.index(), skin as usize, other, 1, log_rows);
    let mut frame = world.end();
    // the frames until its run reads the other mesh's words, which follow the first's in the sources: that run is
    // seeded (what the range held was the first mesh's pose), and no run before it read the first mesh's for it
    let others = (24 * (VERTEX_WORDS + JOINT_WORDS)) as u32;
    for _ in 0..WARM {
        let runs = world.kind().runs().to_vec();
        if runs[RUN_VERTICES] != 0 {
            assert_eq!(runs.len(), RUN_WORDS, "one skin");
            assert_eq!(runs[RUN_AT], others, "the other mesh's words");
            assert_eq!(runs[RUN_FLAGS], RUN_SEED);
            break;
        }
        frame = world.frame();
    }
    assert_eq!(world.uploaded(&frame, RUNS)[RUN_AT], others, "a run of the other mesh, in {WARM} frames");
    let next = world.until_ran(1);
    let runs = world.uploaded(&next, RUNS);
    assert_eq!((runs[RUN_AT], runs[RUN_FLAGS]), (others, 0));
}

/// The first packet of a page made again, frame `number`: its first skin instance row is an instance of `mesh`,
/// of the generation a page's first row has (the one the row before had on the page before).
fn skin_row_of_a_new_page(capacities: &Capacities, mesh: u32, number: u32) -> Vec<u8> {
    let mut page = common::core();
    assert_eq!(common::begin(&mut page, capacities, number), Status::Ok);
    let skin = scene::try_alloc(&mut page.scene, SKINS);
    let (row, log_rows) = (common::row(skin), capacities.log_rows);
    common::write(&mut page, SKINS, SkinInstance::flags.index(), row, skin_flags::LIVE, 1, log_rows);
    common::write(&mut page, SKINS, SkinInstance::mesh.index(), row, mesh, 1, log_rows);
    common::write(&mut page, SKINS, SkinInstance::palette.index(), row, 1u32, 1, log_rows);
    common::write(&mut page, SKINS, SkinInstance::joints.index(), row, 2u16, 1, log_rows);
    let mut out = vec![0u8; 1 << 16];
    let length = packet::pack(&mut page, &mut out) as usize;
    assert_ne!(length, 0, "the packet did not fit");
    out.truncate(length);
    let mut header = PacketHeader::decode(&out).unwrap();
    header.flags |= packet_flags::NEW_PAGE;
    header.encode_into(&mut out).unwrap();
    out
}

#[test]
fn a_skin_row_of_a_page_made_again_starts_seeded_though_its_generation_is_the_one_before() {
    // (K65's other door: `SceneOut::new_page`, whose rows are neither freed nor renewed)
    let mut world = World::new();
    let (skin, _) = world.warm(2);
    let steady = world.until_ran(1);
    assert_eq!(world.uploaded(&steady, RUNS)[RUN_FLAGS], 0);
    assert_eq!(skin, 1, "the test's ground: the page's first row is this one");
    world.begin();
    let number = world.scene.host.core.frame.settings.frame;
    let mesh: u32 = common::read(&mut world.scene.host.core, SKINS, SkinInstance::mesh.index(), skin as usize);
    let generation: u16 = common::read(&mut world.scene.host.core, SKINS, SkinInstance::gen.index(), skin as usize);
    let packet = skin_row_of_a_new_page(&world.scene.host.capacities, mesh, number);
    assert!(packet::apply(&mut world.scene.host.core, &packet));
    let after: u16 = common::read(&mut world.scene.host.core, SKINS, SkinInstance::gen.index(), skin as usize);
    assert_eq!(after, generation, "the test's ground: the row's generation says nothing");
    let frame = world.end();
    let runs = world.uploaded(&frame, RUNS);
    assert_eq!(runs[RUN_VERTICES], 24);
    assert_eq!(runs[RUN_FLAGS], RUN_SEED, "the page before's skin is no previous position of this one");
    let next = world.until_ran(1);
    assert_eq!(world.uploaded(&next, RUNS)[RUN_FLAGS], 0);
}

#[test]
fn a_steady_frame_of_a_skinned_mesh_allocates_nothing() {
    let mut world = World::new();
    world.warm(2);
    for _ in 0..WARM {
        world.frame();
    }
    // sampled: three steady frames, each counted over the frame's execution (the plan of its views, the kinds'
    // setup, every pass)
    for _ in 0..3 {
        world.scene.begin_moved();
        let before = ALLOCATIONS.with(Cell::get);
        let status = world.scene.execute(&mut world.kinds);
        let allocated = ALLOCATIONS.with(Cell::get) - before;
        assert_eq!(status, Status::Ok);
        assert_eq!(allocated, 0);
        assert_eq!(world.kind().skinned(), 24, "the kernel ran");
    }
}

/// The pass of the virtual shadow maps' pages that draws the casters that move.
const PAGES: &str = "virtualShadows/raster/moving";

#[test]
fn a_skin_the_virtual_shadow_maps_pages_draw_is_deformed_and_drawn_by_a_table_of_its_own() {
    let mut world = World::new();
    world.scene.begin();
    let mesh = world.mesh(24);
    let (skin, drawable) = world.skinned_at(mesh, 0.1);
    world.scene.end(&mut world.kinds);
    world.note();
    world.until_ran(2);
    world.scene.host.settings.flags |= frame_flags::LIGHTS | frame_flags::CASTER_FEED;
    world.scene.host.settings.tier_flags |= tier_flags::VIRTUAL_SHADOWS;
    let maps = render_abi::VirtualShadows {
        static_pages: 1024,
        static_pool_width: 4096,
        static_pool_height: 4096,
        composite_pages: 512,
        composite_pool_width: 2048,
        composite_pool_height: 4096,
        pages_per_frame: 256,
        mark_stride: 2,
        slots: 16,
        first_level: 2,
        last_level: 15,
        pairs: 262144,
        ..Default::default()
    };
    world.scene.host.records = maps.encode().to_vec();
    let draw = |world: &mut World| {
        world.scene.device.inner.take_log();
        let status = world.scene.execute(&mut render_core::passes::kinds::VirtualShadows::paged(&mut world.kinds));
        assert_eq!(status, Status::Ok, "{:?}", world.scene.host.core.graph.error());
        world.note();
        world.scene.device.inner.take_log()
    };
    let paged = |world: &mut World| {
        world.scene.begin_moved();
        draw(world)
    };
    let posed = |world: &World, log: &DrawLog, label: &str| {
        let pass = log.passes.iter().filter(|pass| pass.label == label);
        pass.flat_map(|pass| pass.draws.iter()).filter(|draw| world.module_has(draw, "skin_firsts")).count()
    };
    // until the lights read the pages: beside the cascades' and the local maps', each by a table of its own
    let mut beside = 0;
    let mut log = paged(&mut world);
    for _ in 0..4 * WARM {
        if [CASCADE, PAGES].map(|label| posed(&world, &log, label) > 0) == [true, true] {
            beside += 1;
            assert_eq!(world.kind().caster_bases().count(), 3);
        }
        log = paged(&mut world);
    }
    assert!(beside > 0);
    // and then in theirs alone
    assert_eq!(world.kind().caster_bases().count(), 1);
    assert_eq!([CASCADE, PAGES].map(|label| posed(&world, &log, label) > 0), [false, true]);
    // far past the local lights and the view: the pages' list alone has it deformed
    world.scene.host.views[0].planes[..4].copy_from_slice(&[-1.0, 0.0, 0.0, 100.0]);
    world.scene.begin();
    world.write(1, Drawable::world.index(), drawable, at_x(900.0), common::group("TRANSFORM"));
    world.scene.host.plan();
    draw(&mut world);
    for _ in 0..3 {
        log = paged(&mut world);
    }
    assert_eq!(posed(&world, &log, CASCADE), 0);
    assert_eq!(posed(&world, &log, CASCADE), 0);
    assert_eq!(world.kind().skinned(), 24);
    assert_eq!(world.kind().range_of(skin), Some((1, true)));
    assert!(posed(&world, &log, PAGES) > 0);
}
