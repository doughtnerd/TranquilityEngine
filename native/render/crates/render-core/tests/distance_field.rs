//! The distance field's kind on the null device (CM4, task D8c1): what a frame writes and dispatches, and what is in the
//! field, through the tables a host writes and the frame it runs.

mod distance_field_host;
mod gbuffer_host;

use distance_field_host::{at, Seen, World};
use render_abi::tables::field_shape;

#[test]
fn a_scene_is_merged_whole_and_a_still_one_costs_nothing() {
    let mut world = World::new();
    let cube = world.mesh(field_shape::BOX);
    world.put(cube, at([1.0, 0.0, 2.0], 1.0));
    let first = world.end();
    assert!(first.dispatches.is_empty(), "the kernels are not made yet");
    assert!(world.field().clipmaps().iter().all(|map| map.is_empty()), "and nothing may be trusted");
    let frames = world.settle();
    let merged: u32 = frames.iter().map(Seen::merged).sum();
    assert_eq!(merged, 4 * 16u32.pow(3), "every brick of the four clipmaps, once");
    assert!(world.field().clipmaps().iter().all(|map| !map.is_empty()));
    for _ in 0..40 {
        assert!(world.frame().is_nothing());
    }
}
