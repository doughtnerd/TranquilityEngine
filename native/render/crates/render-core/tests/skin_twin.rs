//! The skin kernel's CPU twin answers what the old kernel answered (task D14 part 1): for each case of
//! `skin_vectors.txt` (the old kernel's CPU path over a small mesh, written beside the mesh's bytes as the host hands
//! them over; `src/engine/render/core/frame/skinVectors.test.ts` holds the file to both), the bytes are committed to
//! the core as a mesh, a skin instance of it is drawn for a few frames on the null device, and the twin
//! (`skin::twin`, the WGSL's steps line for line) is run over what the frame uploaded: the sources the commit wrote,
//! the runs, the work, the palette and the morph weights. Its output is the file's, to a few parts in a million
//! (the old kernel worked in doubles and rounded once; the kernel and its twin work in single floats).
//!
//! No test runs the kernel itself: a GPU must answer what the twin answers (`skin_wgsl.rs` ties the WGSL to the
//! twin's constants and words, render-shader's `kinds_skin.rs` compiles it).

mod gbuffer_host;
mod kinds_host;

use gbuffer_host::{at_x, common};
use kinds_host::Scene;
use render_abi::tables::{drawable_flags, mesh_flags, mesh_index_format, skin_flags};
use render_abi::{Batch, Drawable, Mesh, MorphWeight, SkinInstance, Submesh};
use render_core::passes::kinds::{BuiltIn, Kinds, Skin};
use render_core::skin::layout::*;
use render_core::skin::{twin, PALETTE, RUNS, WEIGHTS, WORK};
use render_core::{passes, Status};
use render_device::BufferId;
use render_null::MadeKind;

const VECTORS: &str = include_str!("skin_vectors.txt");
const MESH: u32 = 3;
const SUBMESH: u32 = 4;
const SKINS: u32 = 21;
const MORPH_WEIGHTS: u32 = 22;
const INDICES: [u32; 6] = [0, 1, 2, 1, 3, 2];
/// How far the twin's single floats may be from the old kernel's doubles, rounded once.
const CLOSE: f32 = 4e-6;

struct Case {
    name: &'static str,
    layout: u32,
    vertices: u32,
    joints: u32,
    mesh: Vec<u32>,
    palette: Vec<f32>,
    weights: Vec<f32>,
    out: Vec<f32>,
}

fn words(text: &str) -> Vec<u32> {
    text.split_whitespace().map(|word| u32::from_str_radix(word, 16).expect("a hex word")).collect()
}

fn floats(text: &str) -> Vec<f32> {
    words(text).into_iter().map(f32::from_bits).collect()
}

fn cases() -> Vec<Case> {
    VECTORS
        .split("case ")
        .skip(1)
        .map(|block| {
            let mut lines = block.lines();
            let name = lines.next().expect("a name").trim();
            let field = |key: &str| {
                let line = block.lines().find(|line| line.split(' ').next() == Some(key));
                line.unwrap_or_else(|| panic!("{name}: no {key}"))[key.len()..].trim()
            };
            Case {
                name,
                layout: u32::from_str_radix(field("layout"), 16).expect("the layout word"),
                vertices: field("vertices").parse().expect("a count"),
                joints: field("joints").parse().expect("a count"),
                mesh: words(field("mesh")),
                palette: floats(field("palette")),
                weights: floats(field("weights")),
                out: floats(field("out")),
            }
        })
        .collect()
}

fn le_words(bytes: &[u8]) -> Vec<u32> {
    bytes.chunks_exact(4).map(|word| u32::from_le_bytes([word[0], word[1], word[2], word[3]])).collect()
}

/// The twin's output for `case`, drawn by a skin instance in a scene of its own: 12 floats a vertex.
fn deformed(case: &Case) -> Vec<f32> {
    let mut scene = Scene::new();
    scene.host.capacities.skin_instances = 4;
    scene.host.capacities.morph_weights = 8;
    scene.host.capacities.palette_joints = 16;
    let mut kinds = BuiltIn::default();
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    scene.device.take_writes();

    scene.begin();
    let log_rows = scene.host.capacities.log_rows;
    let streams = (case.layout >> 16 & 0xFF) as u16;
    let mesh = render_core::scene::try_alloc(&mut scene.host.core.scene, MESH);
    assert_ne!(mesh, 0);
    let row = common::row(mesh);
    let core = &mut scene.host.core;
    common::write(core, MESH, Mesh::streams.index(), row, streams, 1, log_rows);
    common::write(core, MESH, Mesh::flags.index(), row, mesh_flags::LIVE | mesh_flags::SKINNED, 1, log_rows);
    common::write(core, MESH, Mesh::local_bounds.index(), row, [-2.0f32, -2.0, -2.0, 2.0, 2.0, 2.0], 1, log_rows);
    common::write(core, MESH, Mesh::vertex_layout.index(), row, case.layout as u16, 1, log_rows);
    common::write(core, MESH, Mesh::index_format.index(), row, mesh_index_format::U32, 1, log_rows);
    common::write(core, MESH, Mesh::vertex_count.index(), row, case.vertices, 1, log_rows);
    common::write(core, MESH, Mesh::index_count.index(), row, INDICES.len() as u32, 1, log_rows);
    // the bytes, as the host hands them over: the file's words, then the indices
    let vertex_bytes = case.mesh.len() * 4;
    let room = passes::mesh_alloc(&mut core.passes, mesh, vertex_bytes as u32, (INDICES.len() * 4) as u32, case.layout);
    assert!(!room.is_null(), "{}: room for the mesh", case.name);
    // SAFETY: the core made room for the vertex bytes and, from the next 4-byte boundary, the index bytes.
    unsafe {
        let at = room.cast::<u32>();
        for (i, &word) in case.mesh.iter().chain(&INDICES).enumerate() {
            at.add(i).write(word);
        }
    }
    passes::mesh_commit(&mut core.passes, &mut core.frame.results, &mut scene.device, mesh);
    let made = scene.device.inner.log().made_of(MadeKind::Buffer);
    let sources: Vec<u32> = made.filter(|made| made.label == render_core::skin::sources::LABEL).map(|made| made.id).collect();
    assert_eq!(sources.len(), 1, "{}: the skin sources", case.name);
    let mut source_words = Vec::new();
    for (buffer, offset, bytes) in scene.device.take_writes() {
        if buffer.0 == sources[0] {
            let at = offset as usize / 4;
            let written = le_words(&bytes);
            source_words.resize(source_words.len().max(at + written.len()), 0);
            source_words[at..at + written.len()].copy_from_slice(&written);
        }
    }

    // the palette, from joint 1 of the arena (joint 0 is its header), and the skin instance that names it
    let arena = render_core::skin::arena_ptr(&mut core.skin);
    assert!(!arena.is_null());
    // SAFETY: the arena holds sixteen joints of twelve floats, and a case's palette is five at most.
    unsafe {
        for (i, &value) in case.palette.iter().enumerate() {
            arena.add(PALETTE_FLOATS + i).write(value);
        }
    }
    let skin = render_core::scene::try_alloc(&mut core.scene, SKINS);
    assert_ne!(skin, 0);
    let skin_row = common::row(skin);
    common::write(core, SKINS, SkinInstance::flags.index(), skin_row, skin_flags::LIVE, 1, log_rows);
    common::write(core, SKINS, SkinInstance::mesh.index(), skin_row, mesh, 1, log_rows);
    common::write(core, SKINS, SkinInstance::palette.index(), skin_row, 1u32, 1, log_rows);
    common::write(core, SKINS, SkinInstance::joints.index(), skin_row, case.joints as u16, 1, log_rows);
    common::write(core, SKINS, SkinInstance::morph_first.index(), skin_row, 0u32, 1, log_rows);
    common::write(core, SKINS, SkinInstance::morph_count.index(), skin_row, case.weights.len() as u16, 1, log_rows);
    let material = scene.made.material_handle;
    let batch = scene.host.batch(mesh, material);
    let core = &mut scene.host.core;
    let submesh: u32 = common::read(core, 2, Batch::submesh_first.index(), common::row(batch));
    // SAFETY: `cell` checks the row; the column is a `u32`'s.
    unsafe {
        common::cell::<u32>(core, SUBMESH, Submesh::index_count.index(), submesh as usize).write(INDICES.len() as u32);
    }
    let drawable = scene.host.drawable(batch, at_x(0.1));
    let core = &mut scene.host.core;
    let flags = drawable_flags::LIVE | drawable_flags::VISIBLE;
    common::write(core, 1, Drawable::flags.index(), common::row(drawable), flags, common::group("FLAGS"), log_rows);
    let instance = skin_row as u32;
    common::write(core, 1, Drawable::skin_mesh_instance.index(), common::row(drawable), instance, common::group("IDENTITY"), log_rows);
    scene.end(&mut kinds);

    // frames until the kernel ran twice (so the run is no longer seeded), the morph weights written each frame
    let kind = |kinds: &BuiltIn| -> u32 {
        let skin: &Skin = &kinds.1 .0;
        skin.kernel_frames()
    };
    let mut uploads = Vec::new();
    for _ in 0..16 {
        scene.device.take_writes();
        scene.begin_moved();
        let core = &mut scene.host.core;
        core.frame.settings.morph_weight_count = case.weights.len() as u32;
        for (row, &weight) in case.weights.iter().enumerate() {
            // SAFETY: `cell` checks the row; the column is an `f32`'s.
            unsafe { common::cell::<f32>(core, MORPH_WEIGHTS, MorphWeight::weight.index(), row).write(weight) };
        }
        assert_eq!(scene.execute(&mut kinds), Status::Ok, "{}", case.name);
        if kind(&kinds) >= 2 {
            uploads = scene.device.take_writes();
            break;
        }
    }
    assert!(!uploads.is_empty(), "{}: the kernel ran", case.name);
    let uploaded = |name: &str| -> Vec<u32> {
        let id: BufferId = scene.host.core.graph.buffer(name).unwrap_or_else(|| panic!("no buffer {name}")).id;
        let write = uploads.iter().find(|(buffer, offset, _)| *buffer == id && *offset == 0);
        le_words(&write.unwrap_or_else(|| panic!("{}: {name} was not written", case.name)).2)
    };
    let runs = uploaded(RUNS);
    let work = uploaded(WORK);
    let palette: Vec<f32> = uploaded(PALETTE).into_iter().map(f32::from_bits).collect();
    // (a frame with no morph weight uploads none)
    let weights: Vec<f32> = if case.weights.is_empty() {
        Vec::new()
    } else {
        uploaded(WEIGHTS).into_iter().map(f32::from_bits).collect()
    };
    assert_eq!(runs[RUN_VERTICES], case.vertices, "{}", case.name);
    assert_eq!(runs[RUN_OUT], 1, "{}", case.name);
    assert_eq!(runs[RUN_FLAGS], 0, "{}: not seeded", case.name);
    assert_eq!(runs[RUN_TARGETS], case.layout >> 24, "{}", case.name);
    assert_eq!(runs[RUN_PALETTE_JOINTS], case.joints, "{}", case.name);

    let vertices = case.vertices as usize;
    let mut now = vec![0.0f32; (1 + vertices) * OUT_VECTORS * 4];
    let mut previous = vec![0.0f32; (1 + vertices) * 4];
    twin::run(&work[..WORK_WORDS], &runs[..RUN_WORDS], &source_words, &palette, &weights, &mut now, &mut previous);
    now[OUT_VECTORS * 4..].to_vec()
}

#[test]
fn the_twin_answers_what_the_old_kernels_cpu_path_answered() {
    let cases = cases();
    let names: Vec<&str> = cases.iter().map(|case| case.name).collect();
    assert_eq!(names, ["four", "eight", "morphs"]);
    for case in &cases {
        let out = deformed(case);
        assert_eq!(out.len(), case.out.len(), "{}", case.name);
        for (at, (&twin, &old)) in out.iter().zip(&case.out).enumerate() {
            let (vertex, member) = (at / 12, ["position", "normal", "tangent"][at % 12 / 4]);
            assert!(
                (twin - old).abs() <= CLOSE,
                "{} vertex {vertex} {member}[{}]: the twin's {twin} is not the old kernel's {old}",
                case.name,
                at % 4
            );
        }
    }
}

#[test]
fn the_cases_are_ones_a_wrong_kernel_would_not_pass() {
    // each case moves its vertices: an output that is the rest pose is not the file's
    for case in cases() {
        let rest: Vec<f32> = case.mesh[..3].iter().map(|&word| f32::from_bits(word)).collect();
        let moved = case.out[..3].iter().zip(&rest).any(|(out, rest)| (out - rest).abs() > 0.1);
        assert!(moved, "{}", case.name);
    }
}
