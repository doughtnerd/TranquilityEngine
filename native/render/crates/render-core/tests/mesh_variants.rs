//! What a mesh's streams and its material's flags make the mesh kinds draw with (task D3′), on the null device through
//! the frame's own `execute_frame_with` with the engine's table of kinds: read from the module each draw's pipeline was
//! made of and the vertex buffers it was asked with.
//!
//! - A colour, a second UV set and a tangent in the mesh's **streams** are the variant's, bound at their slots; the
//!   colour only for a material that multiplies by it.
//! - A normal map is read in the mesh's own frame where it has tangents, in object space where the material says so,
//!   else in the frame of the derivatives.
//! - A hashed cutout is one in the geometry pass, the colour pass, the cascades and both local maps; an opaque
//!   material with the flag is not.
//!
//! Each for a plain batch and an instanced one (`batch_flags::THIN`): what a static block's group and an HLOD proxy
//! draw as too (`src/engine/render/core/frame/coreMeshStreams.test.ts` draws those from a World).

mod gbuffer_host;
mod kinds_host;

use gbuffer_host::common;
use kinds_host::{cube_at, Scene, CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use render_abi::tables::{
    batch_flags, material_surface, mesh_streams, mesh_vertex_layout, surface_flags, texture_format,
};
use render_abi::Batch;
use render_core::passes::kinds::{BuiltIn, Kinds};
use render_core::Status;

/// Frames before the ones asserted on: the pipelines are ready.
const WARM: usize = 8;

const COMPOSES: u16 = surface_flags::CORE_COMPOSES;

/// A draw's module, and the strides of the vertex buffers its pipeline reads.
type Drawn = (String, Vec<u64>);

/// A whole 4 × 4 texture in the core's table.
fn texture(scene: &mut Scene) -> u32 {
    let context = &mut scene.host.core.gpu.context;
    let handle = context.texture_alloc(Some(&mut scene.device), [4, 4, 1], texture_format::RGBA8, 1);
    assert_ne!(handle, 0);
    let written = context.texture_write(&mut scene.device, handle, 0, &[200u8; 64]);
    assert_eq!(written, Status::Ok);
    handle
}

/// The draws of `label`'s passes in the next `frames` frames.
fn drawn(scene: &mut Scene, kinds: &mut BuiltIn, label: &str, frames: usize) -> Vec<Drawn> {
    let mut out = Vec::new();
    for _ in 0..frames {
        scene.device.inner.take_log();
        scene.frame(kinds);
        let log = scene.device.inner.log();
        for draw in log.passes.iter().filter(|pass| pass.label == label).flat_map(|pass| pass.draws.iter()) {
            let strides = scene.device.inner.pipeline(draw.pipeline).unwrap().vertex_strides.clone();
            let strides = strides.iter().map(|&stride| u64::from(stride)).collect();
            out.push((scene.device.module_text(draw.pipeline).to_owned(), strides));
        }
    }
    out
}

/// The scene with one cube more, with the streams `streams`, in a batch of its own (instanced when `thin`) whose
/// opaque material has a normal map and the flags `flags`: the scene, and the draws of that cube in the geometry pass
/// and in the colour pass of one frame (those no frame of the scene without it has).
fn of_mesh(streams: u16, flags: u16, thin: bool) -> [Drawn; 2] {
    let mut scene = Scene::new();
    let mut kinds = BuiltIn::default();
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    let before = [GEOMETRY, COLOUR].map(|label| drawn(&mut scene, &mut kinds, label, 1));

    scene.begin();
    let map = texture(&mut scene);
    let mesh = scene.host.cube_streams(&mut scene.device, mesh_vertex_layout::POSITION_NORMAL_UV, streams);
    let material = scene.host.material(material_surface::OPAQUE, 0);
    scene.host.material_texture(material, 1, map);
    scene.host.material_surface_flags(material, COMPOSES | flags);
    let batch = scene.host.batch(mesh, material);
    if thin {
        let log_rows = scene.host.capacities.log_rows;
        let (row, column) = (common::row(batch), Batch::flags.index());
        let bits = batch_flags::LIVE | batch_flags::THIN;
        common::write(&mut scene.host.core, Batch::DESC.id, column, row, bits, 1, log_rows);
    }
    scene.host.drawable(batch, cube_at([0.0, 0.0, 2.0], 1.0));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    [(GEOMETRY, 0), (COLOUR, 1)].map(|(label, at)| {
        let now = drawn(&mut scene, &mut kinds, label, 1);
        assert_eq!(now.len(), before[at].len() + 1, "{label}: the cube's one draw");
        let mut new = now.into_iter().filter(|draw| !before[at].contains(draw));
        let of_cube = new.next().unwrap_or_else(|| panic!("{label}: a module of the cube's own"));
        assert!(new.next().is_none(), "{label}");
        of_cube
    })
}

/// The call of the shading normal's function in `text`, by name.
fn frame_of(text: &str) -> &'static str {
    let called: Vec<&'static str> = ["object_space_normal(", "perturb_normal_mesh(", "perturb_normal("]
        .into_iter()
        .filter(|name| text.contains(&format!("normal = {name}")))
        .collect();
    assert_eq!(called.len(), 1, "{called:?}: one frame a variant");
    called[0]
}

#[test]
fn a_meshs_streams_are_its_variants_bound_beside_its_vertices() {
    let (tangent, uv2, colour) = (mesh_streams::TANGENT, mesh_streams::UV2, mesh_streams::COLOR);
    let reads = surface_flags::VERTEX_COLOR;
    for thin in [false, true] {
        for (streams, flags, attributes, strides) in [
            (0, reads, [false, false, false], vec![32]),
            (tangent, 0, [true, false, false], vec![32, 16]),
            (uv2, 0, [false, true, false], vec![32, 8]),
            (colour, reads, [false, false, true], vec![32, 16]),
            // the material does not multiply by the colours: they are not read
            (colour, 0, [false, false, false], vec![32]),
            (tangent | uv2 | colour, reads, [true, true, true], vec![32, 16, 8, 16]),
        ] {
            for (text, bound) in of_mesh(streams, flags, thin) {
                let has = ["@location(4) tangent: vec4f", "@location(5) uv2: vec2f", "@location(3) colour: vec4f"]
                    .map(|attribute| text.contains(attribute));
                assert_eq!(has, attributes, "streams {streams:#x}, flags {flags:#x}, instanced {thin}");
                // a stream's buffer is bound whether or not the material reads it; what it reads is there
                let bound: Vec<u64> = bound.into_iter().filter(|&stride| stride != 0).collect();
                assert!(bound.starts_with(&strides[..1]) && strides.iter().all(|s| bound.contains(s)), "{bound:?}");
            }
        }
    }
}

#[test]
fn a_normal_map_is_read_in_object_space_in_the_meshs_frame_or_in_the_derivatives() {
    let object = surface_flags::NORMAL_MAP_OBJECT_SPACE;
    for thin in [false, true] {
        for (streams, flags, frame) in [
            (0, 0, "perturb_normal("),
            (mesh_streams::TANGENT, 0, "perturb_normal_mesh("),
            (0, object, "object_space_normal("),
            (mesh_streams::TANGENT, object, "object_space_normal("),
            // the green channel's turn is a tangent-space map's
            (0, object | surface_flags::NORMAL_MAP_GREEN_DOWN, "object_space_normal("),
        ] {
            for (text, _) in of_mesh(streams, flags, thin) {
                assert_eq!(frame_of(&text), frame, "streams {streams:#x}, flags {flags:#x}, instanced {thin}");
            }
        }
    }
}

#[test]
fn a_hashed_cutout_is_hashed_in_every_pass_and_an_opaque_surface_in_none() {
    for (surface, flags, hashed) in [
        (material_surface::CUTOUT, surface_flags::HASHED_ALPHA, true),
        (material_surface::CUTOUT, 0, false),
        (material_surface::OPAQUE, surface_flags::HASHED_ALPHA, false),
    ] {
        let mut scene = Scene::new();
        let mut kinds = BuiltIn::default();
        assert!(kinds.reserve(&scene.host.capacities));
        // the scene's mover: every pass draws it again in every frame
        let material = scene.shaded_as(surface);
        scene.host.material_surface_flags(material, COMPOSES | flags);
        let base = texture(&mut scene);
        scene.host.material_texture(material, 0, base);
        scene.end(&mut kinds);
        for _ in 0..2 * WARM {
            scene.frame(&mut kinds);
        }
        for label in [GEOMETRY, COLOUR, CASCADE, SPOT, POINT] {
            let draws = drawn(&mut scene, &mut kinds, label, 2);
            assert!(!draws.is_empty(), "{label}");
            let some = draws.iter().any(|(text, _)| text.contains("fn hashed_threshold("));
            assert_eq!(some, hashed, "{label}: surface {surface}, flags {flags:#x}");
            // nothing else of the scene is hashed
            assert!(draws.iter().any(|(text, _)| !text.contains("hashed_")) || label != GEOMETRY, "{label}");
        }
        assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
    }
}
