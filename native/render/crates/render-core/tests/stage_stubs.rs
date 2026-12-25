//! Seam T3's stage stubs (occlusion, LOD, lights, skin) through the frame a host runs: `frame_begin` reserves them,
//! `plan` runs them in their place, and what they publish leaves the batch stage on the host's levels and hidden
//! flags, as before they existed. Their tasks (B5, B4, B9, B8) replace these expectations with their own.

mod common;

use common::*;
use render_core::lod::{LevelSource, NO_LEVEL};
use render_core::{frame, Capacities, Status};

#[test]
fn the_stubs_publish_the_host_levels_and_nothing_occluded_lit_or_skinned() {
    let mut core = core();
    let capacities = Capacities {
        drawables: 16,
        views: 2,
        vis_slots: 16,
        lights: 4,
        log_rows: 8,
        ..Capacities::default()
    };
    assert_eq!(begin(&mut core, &capacities, 1), Status::Ok);
    frame::plan(&mut core);
    let out = &core.frame;

    assert_eq!(out.lod.source, LevelSource::Host);
    assert_eq!((out.lod.views, out.lod.rows, out.lod.words), (0, 0, 0));
    assert_eq!(NO_LEVEL, 255, "the view inputs' value for no level");
    // SAFETY: read after the plan that published them, before the next frame_begin.
    unsafe {
        assert!(out.lod.levels.get().is_empty());
        assert!(out.lod.view_block(&out.lod.levels, 0).is_empty());
        assert!(!out.lod.fades_in(0, 1));
        assert!(!out.lod.changed_in(1, 3));

        assert_eq!(out.occlusion.views, 0);
        assert!(!out.occlusion.is_occluded(0, 1));
        assert!(out.occlusion.view_occluders(0).is_empty());

        assert_eq!(
            (out.lights.views, out.lights.main, out.lights.grid),
            (0, 0, [0; 3])
        );
        assert!(out.lights.view_lights(0).is_empty());
        assert!(out.lights.view_fog_volumes(1).is_empty());
        assert!(out.lights.probe_of.get().is_empty());

        assert_eq!((out.skin.joints, out.skin.copied_bytes), (0, 0));
        assert!(out.skin.palette(0, 1).is_empty());
    }
}
