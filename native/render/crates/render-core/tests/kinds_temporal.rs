//! The temporal anti-aliasing (CM4, task D10′), on the null device through the engine's own frame (`passes/temporal`):
//! which views it is for, what it reads and keeps, and what the tone map is given. The shader is
//! `render-shader/tests/temporal.rs`'.

mod fog_host;
mod gbuffer_host;
mod kinds_host;

use std::cell::Cell;

use fog_host::{groups, Frame, World, ALLOCATIONS, LEFT, RIGHT, WHOLE};
use gbuffer_host::{common, VIEWS as VIEW_ROWS};
use kinds_host::{Scene, COLOUR};
use render_abi::tables::pass_name;
use render_abi::{View, ViewParams};
use render_core::graph::names;
use render_core::Status;
use render_device::{BindGroupId, BindingResource, TextureId};
use render_null::ComputeRecord;
use render_shader::temporal::{COPY, RESOLVE, VIEW_BYTES};

const TEMPORAL: &str = "temporal/resolve/scene";
const TONEMAP: &str = "tonemap/draw/finish";
const WARM: usize = 20;

/// The move of frame `number`, in the clip space's units.
fn jitter(number: usize) -> [f32; 2] {
    [0.001 * (number % 8) as f32 - 0.003, 0.0007]
}

fn write<T>(scene: &mut Scene, column: usize, row: usize, value: T) {
    // SAFETY: `cell` checks the row; each column is written with its own cell type.
    unsafe { common::cell::<T>(&mut scene.host.core, VIEW_ROWS, column, row).write(value) };
}

/// A frame whose views `moved` have their picture moved, as `number`'s.
fn frame(world: &mut World, moved: &[usize], number: usize) -> Frame {
    frame_drawn(world, moved, number, 1.0)
}

/// The same, drawn at `scale` of the size it is shown at, as the planner says it.
fn frame_drawn(world: &mut World, moved: &[usize], number: usize, scale: f32) -> Frame {
    world.frame_with(|scene| {
        for row in 0..scene.host.views.len() {
            write(scene, View::dr_scale.index(), row, scale);
            let of = |number| if moved.contains(&row) { jitter(number) } else { [0.0; 2] };
            write(scene, View::jitter.index(), row, of(number));
            write(scene, View::prev_jitter.index(), row, of(number.max(1) - 1));
        }
    })
}

/// The frames from `first` until the pass is there and the frame before's is a view's own.
fn warm(world: &mut World, moved: &[usize]) -> (Frame, usize) {
    for number in 0..WARM {
        frame(world, moved, number);
    }
    (frame(world, moved, WARM), WARM + 1)
}

fn plain(rects: &[[f32; 4]]) -> World {
    let mut world = World::foggy(rects);
    world.scene.host.settings.fog_flags = 0;
    world.end();
    world
}

fn entries(world: &World, pass: &ComputeRecord) -> Vec<String> {
    pass.dispatches.iter().map(|d| world.scene.device.inner.compute_pipeline(d.pipeline).unwrap().entry.to_string()).collect()
}

/// View `at`'s block.
fn block(world: &World, frame: &Frame, group: BindGroupId, at: usize) -> Vec<f32> {
    let words = world.words(frame, group, 0);
    words[at * 64..][..VIEW_BYTES / 4].iter().map(|word| f32::from_bits(*word)).collect()
}

/// The textures of a frame's pass: what it reads (the picture, the frame before's two) and writes.
fn textures(world: &World, frame: &Frame) -> [TextureId; 5] {
    let group = frame.compute(TEMPORAL).dispatches[0].bind_groups[0];
    [2, 5, 6, 7, 8].map(|binding| world.bound(group, binding))
}

fn shown(world: &World, frame: &Frame) -> TextureId {
    world.bound(frame.passes(TONEMAP)[0].draws[0].bind_groups[0], 0)
}

fn scene_colour(world: &World) -> TextureId {
    world.scene.host.core.graph.texture(names::SCENE_COLOUR).unwrap().texture
}

#[test]
fn a_picture_nothing_moves_has_no_pass_and_is_toned_as_it_is() {
    let mut world = plain(&[WHOLE]);
    for number in 0..WARM {
        let frame = frame(&mut world, &[], number);
        assert!(frame.computes(TEMPORAL).is_empty());
        assert!(frame.log.made.iter().all(|made| !made.label.starts_with("temporal")), "{:?}", frame.log.made);
        if let Some(pass) = frame.passes(TONEMAP).first().filter(|pass| !pass.draws.is_empty()) {
            assert_eq!(world.bound(pass.draws[0].bind_groups[0], 0), scene_colour(&world));
        }
    }
}

#[test]
fn a_moved_picture_is_resolved_from_the_frame_befores_and_the_tone_map_shows_that() {
    let mut world = plain(&[WHOLE]);
    let (first, number) = warm(&mut world, &[0]);
    let pass = first.compute(TEMPORAL);
    assert_eq!(entries(&world, pass), [RESOLVE]);
    assert_eq!(pass.timestamp.map(|tag| tag & 0xFF), Some(pass_name::TEMPORAL));
    let [width, height] = world.scene.host.core.graph.surface_size();
    assert_eq!(groups(pass), [[width.div_ceil(8), height.div_ceil(8), 1]]);
    assert_eq!(first.order(&[COLOUR, TEMPORAL, TONEMAP]), [COLOUR, TEMPORAL, TONEMAP]);
    let [seen, .., resolved, kept] = textures(&world, &first);
    assert_eq!((seen, shown(&world, &first)), (scene_colour(&world), resolved));
    let words = block(&world, &first, pass.dispatches[0].bind_groups[0], 0);
    let by = jitter(number - 1);
    assert!((words[4] - by[0] * width as f32 / 2.0).abs() < 1e-5 && (words[5] + by[1] * height as f32 / 2.0).abs() < 1e-5);
    assert_eq!((words[6], words[7]), (1.0, 1.0));

    // the next reads what this one wrote, and writes the other two
    let second = frame(&mut world, &[0], number);
    let after = block(&world, &second, second.compute(TEMPORAL).dispatches[0].bind_groups[0], 0);
    // what is left to chance turns with the frames, by the golden ratio
    assert!((0.0..1.0).contains(&words[28]) && ((after[28] - words[28]).rem_euclid(1.0) - 0.618_034).abs() < 1e-5);
    let [_, before, before_kept, now, now_kept] = textures(&world, &second);
    assert_eq!((before, before_kept), (resolved, kept));
    assert!(now != resolved && now_kept != kept);
    assert_eq!(shown(&world, &second), now);

    // a picture that stands still again is the frame's own; and begins again when it moves
    let still = frame(&mut world, &[], number + 1);
    assert!(still.computes(TEMPORAL).is_empty());
    assert_eq!(shown(&world, &still), scene_colour(&world));
    let again = frame(&mut world, &[0], number + 2);
    let group = again.compute(TEMPORAL).dispatches[0].bind_groups[0];
    assert_eq!(block(&world, &again, group, 0)[7], 0.0);
}

#[test]
fn a_camera_that_jumps_begins_again_and_one_that_zooms_or_walks_goes_on() {
    let mut world = plain(&[WHOLE]);
    let (_, mut number) = warm(&mut world, &[0]);
    // what of the lens or the place changes, for good
    let moved = Cell::new((1.0f32, 0.0f32));
    let mut step = |world: &mut World| {
        let (zoom, x) = moved.get();
        let frame = world.frame_with(|scene| {
            write(scene, View::jitter.index(), 0, jitter(number));
            write(scene, View::prev_jitter.index(), 0, jitter(number - 1));
            // SAFETY: as `write`'s.
            unsafe {
                let core = &mut scene.host.core;
                (*common::cell::<[f32; 16]>(core, VIEW_ROWS, View::projection.index(), 0))[0] *= zoom;
                (*common::cell::<[f32; 16]>(core, VIEW_ROWS, View::view_matrix.index(), 0))[12] += x;
            }
        });
        number += 1;
        let group = frame.compute(TEMPORAL).dispatches[0].bind_groups[0];
        block(world, &frame, group, 0)[7]
    };
    assert_eq!(step(&mut world), 1.0);
    for (to, goes_on) in [((1.2, 0.0), 1.0), ((1.2, 3.0), 1.0), ((1.2, 9.0), 0.0), ((1.2, 9.0), 1.0)] {
        moved.set(to);
        assert_eq!(step(&mut world), goes_on, "{to:?}");
    }
}

#[test]
fn a_view_that_is_not_moved_beside_one_that_is_is_copied() {
    let mut world = plain(&[LEFT, RIGHT]);
    let (both, _) = warm(&mut world, &[0, 1]);
    assert_eq!(entries(&world, both.compute(TEMPORAL)), [RESOLVE, RESOLVE]);
    let mut world = plain(&[LEFT, RIGHT]);
    let (one, _) = warm(&mut world, &[1]);
    let pass = one.compute(TEMPORAL);
    assert_eq!(entries(&world, pass), [COPY, RESOLVE]);
    assert_eq!(pass.dispatches.iter().map(|d| d.offsets[0]).collect::<Vec<_>>(), [0, 256]);
    assert_eq!(one.passes(TONEMAP)[0].draws.len(), 2);
}

#[test]
fn a_view_put_together_is_sharpened_as_its_camera_asks_and_within_its_own_rectangle() {
    let mut world = plain(&[LEFT, RIGHT]);
    // the exposure, the sharpness, the scale and the rectangle's first pixel and last of each view
    let values = |world: &mut World, moved: &[usize], asked: [f32; 2]| {
        for (row, asked) in asked.into_iter().enumerate() {
            // SAFETY: `cell` checks the row; the column is written with its own cell type.
            let cell = unsafe { common::cell::<f32>(&mut world.scene.host.core, ViewParams::DESC.id, ViewParams::sharpening.index(), row) };
            unsafe { cell.write(asked) };
        }
        let (frame, _) = warm(world, moved);
        let pass = frame.passes(TONEMAP)[0];
        let BindingResource::Buffer { buffer, .. } = world.entry(pass.draws[0].bind_groups[0], 1) else {
            panic!("the values are a buffer's");
        };
        [0, 256].map(|at| {
            let (.., bytes) = frame.writes.iter().find(|(id, offset, _)| *id == buffer && *offset == at).expect("written");
            bytes.as_chunks::<4>().0.iter().map(|word| f32::from_le_bytes(*word)).collect::<Vec<_>>()
        })
    };
    let [width, height] = world.scene.host.core.graph.surface_size().map(|pixels| pixels as f32);
    let left = [1.0, 1.0, 0.0, 0.0, width / 2.0 - 1.0, height - 1.0];
    let right = [1.0, 1.0, width / 2.0, 0.0, width - 1.0, height - 1.0];
    // the left view's picture is its own frame's alone: as it is
    let [a, b] = values(&mut world, &[1], [1.0, 1.0]);
    assert_eq!((a[1], &a[2..], b[1], &b[2..]), (0.0, &left[..], 1.0, &right[..]));
    let [a, b] = values(&mut world, &[0, 1], [0.0, 0.5]);
    assert_eq!((a[1], b[1]), (0.0, 0.5));
    // past the range: as much as there is; no number: none
    let [a, b] = values(&mut world, &[0, 1], [9.0, f32::NAN]);
    assert_eq!((a[1], b[1]), (1.0, 0.0));
}

/// The size of a texture of the device.
fn size(world: &World, texture: TextureId) -> [u32; 2] {
    let size = world.scene.device.inner.texture(texture).unwrap();
    [size.width, size.height]
}

#[test]
fn a_picture_drawn_smaller_is_resolved_at_the_surfaces_size() {
    let mut world = plain(&[WHOLE]);
    for number in 0..WARM {
        frame_drawn(&mut world, &[0], number, 0.5);
    }
    let first = frame_drawn(&mut world, &[0], WARM, 0.5);
    let surface = world.scene.host.core.graph.surface_size();
    let pass = first.compute(TEMPORAL);
    let [seen, .., resolved, kept] = textures(&world, &first);
    assert_eq!(size(&world, seen), surface.map(|side| side / 2), "all that is drawn");
    assert_eq!((size(&world, resolved), size(&world, kept)), (surface, surface));
    assert_eq!(groups(pass), [[surface[0].div_ceil(8), surface[1].div_ceil(8), 1]]);
    let whole = |[w, h]: [u32; 2]| [0.0, 0.0, w as f32, h as f32];
    let words = block(&world, &first, pass.dispatches[0].bind_groups[0], 0);
    assert_eq!((&words[..4], &words[32..]), (&whole(surface.map(|side| side / 2))[..], &whole(surface)[..]));
    // the finish is the surface's size, and reads the whole picture
    let tone = |world: &World, frame: &Frame| -> Vec<f32> {
        let group = frame.passes(TONEMAP)[0].draws[0].bind_groups[0];
        world.words(frame, group, 1)[2..4].iter().map(|word| f32::from_bits(*word)).collect()
    };
    assert_eq!(shown(&world, &first), resolved);
    assert_eq!(tone(&world, &first), [1.0, 1.0]);

    // another size drawn goes on from what is kept, which has the size shown
    let second = frame_drawn(&mut world, &[0], WARM + 1, 0.75);
    let group = second.compute(TEMPORAL).dispatches[0].bind_groups[0];
    let words = block(&world, &second, group, 0);
    assert_eq!(words[..4], whole(surface.map(|side| side * 3 / 4)));
    assert_eq!(words[7], 1.0, "it goes on");
    assert_eq!(textures(&world, &second)[1], resolved);

    // a picture that nothing puts together is stretched over the finish
    let still = frame_drawn(&mut world, &[], WARM + 2, 0.75);
    assert_eq!(shown(&world, &still), scene_colour(&world));
    assert_eq!(tone(&world, &still), [0.75, 0.75]);
}

#[test]
fn a_warm_frame_allocates_nothing() {
    let mut world = plain(&[LEFT, RIGHT]);
    let (_, number) = warm(&mut world, &[0, 1]);
    for number in number..number + 8 {
        world.scene.begin();
        for row in [0, 1] {
            write(&mut world.scene, View::jitter.index(), row, jitter(number));
            write(&mut world.scene, View::prev_jitter.index(), row, jitter(number - 1));
        }
        world.scene.host.plan();
        let before = ALLOCATIONS.with(Cell::get);
        let status = world.scene.execute(&mut world.kinds);
        let counted = ALLOCATIONS.with(Cell::get) - before;
        assert_eq!((status, counted), (Status::Ok, 0));
    }
}
