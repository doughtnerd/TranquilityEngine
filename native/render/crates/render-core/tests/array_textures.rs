//! Array textures in a draw's own slots (CM3's seam S0i; `render_core::passes::kinds::arrays`): a kind that states
//! a 2D array at slot 10 draws with one, in the four record-drawing passes. On the null device, through
//! `frame::execute_frame_with`, with the engine's kinds and two of the test's.
//!
//! - The kind's chunks declare the array where a material's own texture of slot 10 is bound (group 1, binding 22)
//!   and read a layer of it: its draws' pipelines are made against a group 1 layout that states the array there
//!   (the null device refuses a module whose binding is of another dimension than the layout's, as WebGPU does),
//!   and its draws bind the array's whole view. No other kind's draw changes.
//! - A plain texture named there is bound through an array view of its one layer, and no texture through the white
//!   array: the draw is drawn either way.
//! - An array named where the kind states a plain texture (slot 11) is left out, counted and named.
//! - Two draws that differ only in their kind (one states the array, one does not) bind a group each: the shape is
//!   a part of what a material group is made from.
//!
//! The kinds are `layered_kind`'s. The texture table's own half (a layer count, a write that names its layer) is
//! `tests/gpu_textures.rs`; that a steady frame of the kind allocates nothing, `array_textures_allocations.rs`.

mod gbuffer_host;
mod kinds_host;
mod layered_kind;

use kinds_host::{Scene, CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use layered_kind::{Layered, Twin, CARDS};
use render_abi::tables::{material_surface, texture_format};
use render_core::passes::kinds::{And, BuiltIn, Kinds, Registry};
use render_core::Status;
use render_device::{BindingResource, BindingType, TextureViewDimension, TextureViewId};
use render_shader::geometry::bind;

/// Frames before the ones asserted on: the pipelines are ready.
const WARM: usize = 8;

/// The four passes that draw records, by the label of their draws' device passes (the local maps' twice).
const PASSES: [&str; 5] = [GEOMETRY, COLOUR, CASCADE, SPOT, POINT];

type Table = And<Layered, And<Twin, BuiltIn>>;

fn registry(kinds: &mut Table) -> &mut Registry {
    &mut kinds.1 .1 .0
}

/// One draw: whether its module is the layered kind's, and the views of its draw's two slots.
#[derive(Clone, Copy, Debug)]
struct Drawn {
    layered: bool,
    slots: [TextureViewId; 2],
    /// The view of slot 4: the white fallback where a row names no texture of its own.
    white: TextureViewId,
}

/// `frames` more frames, and every draw of them by pass (a still caster is in a shadow map's first drawing only).
fn frames_of(scene: &mut Scene, kinds: &mut Table, frames: usize) -> Vec<Vec<Drawn>> {
    let mut by_pass: Vec<Vec<Drawn>> = PASSES.iter().map(|_| Vec::new()).collect();
    for _ in 0..frames {
        scene.device.inner.take_log();
        scene.frame(kinds);
        let log = scene.device.inner.log();
        for (label, drawn) in PASSES.iter().zip(&mut by_pass) {
            for draw in log
                .passes
                .iter()
                .filter(|pass| pass.label == *label)
                .flat_map(|pass| pass.draws.iter())
            {
                let entries = scene
                    .device
                    .inner
                    .bind_group(draw.bind_groups[1])
                    .expect("the draw's group 1");
                let view = |slot: u32| {
                    match entries.iter().find(|entry| entry.binding == bind::own_texture(slot)).map(|e| e.resource) {
                        Some(BindingResource::TextureView(view)) => view,
                        Some(other) => panic!("slot {slot}: {other:?}"),
                        None => TextureViewId::NULL,
                    }
                };
                drawn.push(Drawn {
                    layered: scene.device.module_text(draw.pipeline).contains(CARDS),
                    slots: [view(10), view(11)],
                    white: view(bind::OWN_TEXTURE_FIRST),
                });
            }
        }
    }
    by_pass
}

/// How `view` reads its texture, and that texture's layers.
fn shape_of(scene: &Scene, view: TextureViewId) -> (TextureViewDimension, u32) {
    let record = scene.device.inner.view(view).expect("a live view");
    let texture = scene.device.inner.texture(record.texture).expect("its texture");
    (record.dimension, texture.depth_or_layers)
}

/// The width of the texture `view` shows.
fn width_of(scene: &Scene, view: TextureViewId) -> u32 {
    let record = scene.device.inner.view(view).expect("a live view");
    scene.device.inner.texture(record.texture).expect("its texture").width
}

/// A 4 × 4 data texture of `layers` layers in the core's table, every layer written.
fn texture(scene: &mut Scene, layers: u32) -> u32 {
    let context = &mut scene.host.core.gpu.context;
    let handle = context.texture_alloc(Some(&mut scene.device), [4, 4, layers], texture_format::RGBA8, 1);
    assert_ne!(handle, 0);
    for layer in 0..layers {
        assert_eq!(
            context.texture_write_layer(&mut scene.device, handle, 0, layer, &[200u8; 64]),
            Status::Ok
        );
    }
    handle
}

/// The scene with a material of its own on the mover, and the test's kinds with `textures` (and the twin's draws
/// when `twin`).
fn start(twin: bool, textures: impl FnOnce(&mut Scene) -> [u32; 2]) -> (Scene, Table) {
    let mut scene = Scene::new();
    scene.shaded_as(material_surface::OPAQUE);
    let textures = textures(&mut scene);
    let mut kinds: Table = And(
        Layered {
            made: scene.made,
            textures,
            twin,
        },
        And(Twin, BuiltIn::default()),
    );
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    (scene, kinds)
}

#[test]
fn a_kind_that_states_an_array_draws_with_one_in_slot_10_in_all_four_passes() {
    let mut array = 0;
    let (mut scene, mut kinds) = start(false, |scene| {
        array = texture(scene, 3);
        [array, 0]
    });
    assert_eq!(scene.host.core.gpu.context.texture_layers(array), 3);
    // from the first frame: the kind's casters stand still, so each shadow map draws them once
    let drawn = frames_of(&mut scene, &mut kinds, 2 * WARM);
    for (label, drawn) in PASSES.iter().zip(&drawn) {
        let own: Vec<&Drawn> = drawn.iter().filter(|draw| draw.layered).collect();
        assert!(!own.is_empty(), "{label}: no draw of the kind that states the array");
        for draw in &own {
            // slot 10: the array's whole view; slot 11, which the kind states plain and the draw leaves: the white, or
            // nothing in a scene pass (the kind's chunk reads no texture there)
            assert_eq!(
                shape_of(&scene, draw.slots[0]),
                (TextureViewDimension::D2Array, 3),
                "{label}"
            );
            assert_eq!(draw.slots[0], own[0].slots[0], "{label}: one view of the array");
            assert_eq!(draw.slots[1], draw.white, "{label}: slot 11");
        }
        // and every other kind's draws bind the plain white fallback there, as before the seam, or nothing where no
        // code of theirs reads one
        let others: Vec<&Drawn> = drawn.iter().filter(|draw| !draw.layered).collect();
        assert!(!others.is_empty(), "{label}");
        for draw in others {
            assert_eq!(draw.slots, [draw.white; 2], "{label}");
            assert_eq!(draw.white.is_null(), *label == GEOMETRY || *label == COLOUR, "{label}");
            if draw.white.is_null() {
                continue;
            }
            assert_eq!(
                shape_of(&scene, draw.white),
                (TextureViewDimension::D2, 1),
                "{label}"
            );
        }
    }
    assert_eq!(registry(&mut kinds).refusals().count(), 0);
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);

    // the scene passes made one layout for the kind's shape: the material's block and slot 10's array with its sampler
    let made: Vec<_> = scene
        .device
        .layouts
        .iter()
        .filter(|(_, label, entries)| {
            *label == "gbuffer/layout/material" && entries.iter().any(|entry| entry.binding == bind::own_texture(10))
        })
        .collect();
    assert_eq!(made.len(), 1);
    let bindings: Vec<u32> = made[0].2.iter().map(|entry| entry.binding).collect();
    assert_eq!(bindings, [0, bind::own_texture(10), bind::own_sampler(10)]);
    assert!(matches!(
        made[0].2[1].ty,
        BindingType::Texture { dimension: TextureViewDimension::D2Array, .. }
    ));

    // each shadow family made one more layout of group 1: its own entries, with slot 10's texture as an array and no
    // other entry changed
    for family in ["shadows", "localShadows"] {
        let name = format!("{family}/layout/material-arrays");
        // (a layout a statement: the terrain's kind states slots 10 and 11 both, a layout of its own under the same
        // label, task D17a; this kind's is the one whose slot 11 is a plain texture)
        let made: Vec<_> = scene
            .device
            .layouts
            .iter()
            .filter(|(_, label, entries)| {
                *label == name
                    && entries.iter().any(|entry| {
                        entry.binding == bind::own_texture(11)
                            && matches!(
                                entry.ty,
                                BindingType::Texture {
                                    dimension: TextureViewDimension::D2,
                                    ..
                                }
                            )
                    })
            })
            .collect();
        assert_eq!(made.len(), 1, "{name}");
        let dimension = |binding: u32| {
            let entry = made[0].2.iter().find(|entry| entry.binding == binding);
            match entry.map(|entry| entry.ty) {
                Some(BindingType::Texture { dimension, .. }) => dimension,
                other => panic!("{name}: binding {binding} is {other:?}"),
            }
        };
        assert_eq!(dimension(bind::own_texture(10)), TextureViewDimension::D2Array, "{name}");
        for slot in (bind::OWN_TEXTURE_FIRST..12).filter(|slot| *slot != 10) {
            assert_eq!(dimension(bind::own_texture(slot)), TextureViewDimension::D2, "{name}: slot {slot}");
        }
    }
}

#[test]
fn an_array_slot_binds_a_plain_texture_through_an_array_view_and_the_white_array_where_the_draw_names_none() {
    // a 4 × 4 texture of one layer: a plain texture, which an array slot takes all the same
    let (mut scene, mut kinds) = start(false, |scene| [texture(scene, 1), 0]);
    let drawn = frames_of(&mut scene, &mut kinds, 2 * WARM);
    for (label, drawn) in PASSES.iter().zip(&drawn) {
        let own: Vec<&Drawn> = drawn.iter().filter(|draw| draw.layered).collect();
        assert!(!own.is_empty(), "{label}");
        for draw in &own {
            assert_eq!(
                shape_of(&scene, draw.slots[0]),
                (TextureViewDimension::D2Array, 1),
                "{label}"
            );
            assert_eq!(width_of(&scene, draw.slots[0]), 4, "{label}: the draw's texture, not a fallback");
        }
    }
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);

    // the draw names none: the white array (one white texel, read as an array), and it is drawn all the same.
    // (The kind's casters stand still: their maps are not drawn again, so the scene passes are the ones read.)
    kinds.0.textures = [0, 0];
    let none = frames_of(&mut scene, &mut kinds, 3);
    for (at, label) in [GEOMETRY, COLOUR].iter().enumerate() {
        let own: Vec<&Drawn> = none[at].iter().filter(|draw| draw.layered).collect();
        assert_eq!(own.len(), 3, "{label}: drawn in each frame");
        for draw in &own {
            assert_eq!(
                shape_of(&scene, draw.slots[0]),
                (TextureViewDimension::D2Array, 1),
                "{label}"
            );
            assert_eq!(width_of(&scene, draw.slots[0]), 1, "{label}: the white array");
            assert_ne!(draw.slots[0], draw.white, "{label}: not the plain white");
        }
    }
    assert_eq!(registry(&mut kinds).refusals().count(), 0);
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
}

#[test]
fn an_array_named_where_the_kind_states_a_plain_texture_is_left_out_counted_and_named() {
    let (mut scene, mut kinds) = start(false, |_| [0, 0]);
    frames_of(&mut scene, &mut kinds, 2 * WARM);
    let plain = frames_of(&mut scene, &mut kinds, 3);
    let scene_draws = [plain[0].len() / 3, plain[1].len() / 3];
    assert!(scene_draws[0] > 1 && scene_draws[1] > 1);

    // slot 11 is plain for this kind: an array there is never bound
    let array = texture(&mut scene, 2);
    kinds.0.textures = [0, array];
    let short = frames_of(&mut scene, &mut kinds, 3);
    for (at, label) in [GEOMETRY, COLOUR].iter().enumerate() {
        assert_eq!(short[at].len() / 3, scene_draws[at] - 1, "{label}: the draw is left out, the others drawn");
        assert!(short[at].iter().all(|draw| !draw.layered), "{label}");
    }
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 2, "one in each scene pass");
    let refusals = *registry(&mut kinds).refusals();
    assert!(refusals.count() > 0);
    assert!(
        refusals
            .last()
            .contains("a draw's own texture 1 is a 2D array and its kind states a plain texture there"),
        "{}",
        refusals.last()
    );

    // the same array in the slot the kind states it for: drawn from the next frame
    kinds.0.textures = [array, 0];
    let whole = frames_of(&mut scene, &mut kinds, 3);
    for (at, label) in [GEOMETRY, COLOUR].iter().enumerate() {
        assert_eq!(whole[at].len() / 3, scene_draws[at], "{label}");
        assert!(
            whole[at]
                .iter()
                .any(|draw| draw.layered && shape_of(&scene, draw.slots[0]) == (TextureViewDimension::D2Array, 2)),
            "{label}"
        );
    }
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
}

#[test]
fn two_draws_that_differ_only_in_their_kind_bind_a_group_of_their_own_shape_each() {
    // the same material row and the same texture of the draws' own, one after the other: the kind that states the
    // array binds it through an array view, the kind that states none as the plain texture it is
    let (mut scene, mut kinds) = start(true, |scene| [texture(scene, 1), 0]);
    let drawn = frames_of(&mut scene, &mut kinds, 2 * WARM);
    for (label, drawn) in PASSES.iter().zip(&drawn) {
        let own: Vec<&Drawn> = drawn.iter().filter(|draw| draw.slots[0] != draw.white).collect();
        let shapes = |layered: bool| -> Vec<TextureViewDimension> {
            own.iter()
                .filter(|draw| draw.layered == layered)
                .map(|draw| shape_of(&scene, draw.slots[0]).0)
                .collect()
        };
        let (arrays, plains) = (shapes(true), shapes(false));
        // (how many of each: a pipeline is ready a frame after it is asked for, each kind's in its own frame)
        assert!(!arrays.is_empty() && !plains.is_empty(), "{label}: {arrays:?} {plains:?}");
        assert!(arrays.iter().all(|shape| *shape == TextureViewDimension::D2Array), "{label}: {arrays:?}");
        assert!(plains.iter().all(|shape| *shape == TextureViewDimension::D2), "{label}: {plains:?}");
    }
    assert_eq!(registry(&mut kinds).refusals().count(), 0);
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
}
