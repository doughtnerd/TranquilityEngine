//! What a frame drew of the terrains, in the diagnostics record (task D17a; the review's K37):
//! `Diagnostics.terrain_patches` is the patches of the cameras' list the last frame drew and `terrain_tiles` the
//! terrains with one, as the terrain's plan counts them; both read 0 for a frame the terrain's pass did not run
//! in.

mod gbuffer_host;
mod kinds_host;
mod terrain_host;

use gbuffer_host::common;
use render_abi::tables::terrain_flags;
use render_core::passes::kinds::BuiltIn;
use terrain_host::{patch, terrain, World};

const LIVE: u16 = terrain_flags::LIVE | terrain_flags::CASTS | terrain_flags::HAS_ALBEDO | terrain_flags::HAS_NORMAL;

#[test]
fn the_diagnostics_say_the_patches_and_the_terrains_the_last_frame_drew() {
    let mut kinds = BuiltIn::default();
    let patches = vec![patch(0, 0, 0), patch(1, 0, 5), patch(2, 0, 0), patch(1, 1, 5), patch(3, 3, 0)];
    let mut world = World::new(&mut kinds, patches);
    world.warm(&mut kinds);
    let said = |world: &mut World| {
        let record = common::diagnostics(&mut world.scene.host.core);
        (record.terrain_patches, record.terrain_tiles)
    };
    assert_eq!(said(&mut world), (5, 1), "five patches of one terrain");
    assert_eq!(terrain(&kinds).plan().drawn(), (5, 1), "the plan's own count");

    // the camera's list is another: the next frame's numbers
    world.patches.truncate(2);
    world.frame(&mut kinds);
    assert_eq!(said(&mut world), (2, 1));
    // a patch the terrain's shape has no place for is not drawn, and not counted
    world.patches.push(terrain_host::Patch { stitch: 16, ..patch(2, 2, 0) });
    world.frame(&mut kinds);
    assert_eq!(said(&mut world), (2, 1));

    // the terrain goes: its pass does not run, and the numbers are not the last frame's that drew one
    world.begin();
    world.flags(0);
    world.end(&mut kinds);
    assert_eq!(said(&mut world), (0, 0));
    world.frame(&mut kinds);
    assert_eq!(said(&mut world), (0, 0));
    // and it comes back
    world.begin();
    world.flags(LIVE);
    world.end(&mut kinds);
    assert_eq!(said(&mut world), (2, 1));
}
