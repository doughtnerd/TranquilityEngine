//! The passes that read the generated kernels' text themselves, in the browser's arrangement: the texts are files that
//! come some frames after they are first asked for (CM4, task KT; `render_core::kernels::texts`). Every other test of
//! these passes links the texts, so a module made of a text that is not there shows here alone. Built with the feature
//! `kernel-texts-beside`: `cargo test -p render-core --features kernel-texts-beside --test kernel_texts_beside`.
//!
//! One test, for the texts are the process's.

mod clusters_frame_host;
mod clusters_host;
mod gbuffer_host;
mod kinds_host;

use clusters_frame_host::World;
use render_abi::tables::{frame_flags, tier_flags};
use render_abi::{drawable_flags, VirtualShadows as Record, WireRecord};
use render_core::kernels::texts;
use render_core::passes::kinds::{BuiltIn, VirtualShadows};
use render_null::DrawLog;

const FRAMES: usize = 60;
const VSM: u32 = 0;
const PAGES: &str = "virtualShadows/compute/pages";
const STILL: &str = "virtualShadows/raster/still";

/// A frame of `world`, which the device refuses nothing of: it reads every shader it is given.
fn frame(world: &mut World, kinds: &mut BuiltIn) -> DrawLog {
    world.scene.device.inner.take_log();
    let status = world.end(&mut VirtualShadows::paged(kinds));
    assert_eq!(status, render_core::Status::Ok, "{:?}", world.scene.host.core.graph.error());
    assert_eq!(world.scene.device.inner.refusals(), []);
    assert_eq!(world.scene.host.core.pipeline.pipelines.stats()[2], 0, "no pipeline failed");
    world.begin();
    world.scene.device.inner.take_log()
}

#[test]
fn the_virtual_shadow_maps_wait_for_their_kernels_text_and_then_draw_a_clustered_caster() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.flags(drawable_flags::VISIBLE | drawable_flags::CLUSTERED | drawable_flags::CAST_SHADOW);
    assert_eq!(world.end(&mut VirtualShadows::paged(&mut kinds)), render_core::Status::Ok);
    let settings = &mut world.scene.host.settings;
    settings.flags |= frame_flags::LIGHTS | frame_flags::CASTER_FEED;
    settings.tier_flags |= tier_flags::VIRTUAL_SHADOWS;
    let record = Record {
        static_pages: 1024,
        static_pool_width: 4096,
        static_pool_height: 4096,
        composite_pages: 256,
        composite_pool_width: 2048,
        composite_pool_height: 2048,
        pages_per_frame: 256,
        mark_stride: 2,
        slots: 16,
        first_level: 2,
        last_level: 15,
        pairs: 65536,
        ..Record::default()
    };
    world.scene.host.records = record.encode().to_vec();
    world.begin();

    let of_pages = |log: &DrawLog| {
        let worked = log.computes.iter().any(|pass| pass.label == PAGES);
        let drawn = log.passes.iter().find(|pass| pass.label == STILL).map_or(0, |pass| pass.draws.len());
        (worked, drawn)
    };
    for _ in 0..FRAMES {
        let log = frame(&mut world, &mut kinds);
        assert_eq!(of_pages(&log), (false, 0), "nothing of them runs");
        assert!(!log.passes.is_empty(), "the rest of the frame is drawn");
    }
    assert_eq!(texts::wanted() & 1 << VSM, 1 << VSM, "their text is asked for");

    assert!(texts::give(VSM, Some(include_bytes!("../src/kernels/vsm.wgsl"))));
    let mut log = frame(&mut world, &mut kinds);
    for _ in 0..FRAMES {
        log = frame(&mut world, &mut kinds);
    }
    let (worked, drawn) = of_pages(&log);
    assert!(worked && drawn > 1, "the clear's quad and the clustered caster: {drawn} draws");
}
