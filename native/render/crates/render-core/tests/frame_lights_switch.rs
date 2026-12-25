//! `frame_flags::LIGHTS` (layout revision 7) through `frame`: for every case of the light stage's vectors, a frame
//! with the flag set lists, clusters and slices exactly what a core switched on through `lights::set_lighting` does;
//! the latter is what `lights_vectors.rs` holds to the TypeScript's output. With the flag clear nothing is lit.

mod lights_host;

use lights_host::*;
use render_abi::frame_flags;
use render_core::frame;
use render_core::lights::LightsOut;

/// Everything `LightsOut` publishes.
type Seen = (
    [u32; 5],
    [u32; 3],
    Vec<u32>,
    Vec<u32>,
    Vec<[u32; 2]>,
    Vec<u16>,
    Vec<u32>,
    Vec<u32>,
    Vec<u32>,
    Vec<u32>,
    Vec<[u32; 2]>,
    Vec<[u32; 2]>,
);

fn seen(out: &LightsOut) -> Seen {
    // SAFETY: read after the plan that published it, before the next frame_begin.
    unsafe {
        (
            [out.views, out.main, out.listed, out.cluster_dropped, 0],
            out.grid,
            out.light_first.get().to_vec(),
            out.lights.get().to_vec(),
            out.cluster_ranges.get().to_vec(),
            out.cluster_lights.get().to_vec(),
            out.fog_first.get().to_vec(),
            out.fog_volumes.get().to_vec(),
            out.probe_of.get().to_vec(),
            out.clustered.get().to_vec(),
            out.slices
                .get()
                .iter()
                .map(|s| s.map(f32::to_bits))
                .collect(),
            out.slice_ranges.get().to_vec(),
        )
    }
}

#[test]
fn set_every_case_lights_what_the_stages_own_switch_lights() {
    let cases = cases();
    assert!(!cases.is_empty());
    let mut listed = 0;
    for case in &cases {
        let direct = run(case);
        let mut layout = core();
        load_with(&mut layout, case, frame_flags::LIGHTS);
        frame::plan(&mut layout);
        let want = seen(&direct.frame.lights);
        assert_eq!(seen(&layout.frame.lights), want, "case {}", case.name);
        listed += want.0[2];
    }
    assert!(listed > 0, "the cases list lights");
}

#[test]
fn clear_nothing_is_lit_and_turned_off_again_nothing_is() {
    let case = cases().into_iter().find(|c| !c.lights.is_empty()).unwrap();
    let mut layout = core();
    load(&mut layout, &case);
    frame::plan(&mut layout);
    assert_eq!(layout.frame.lights.views, 0);

    let mut layout = core();
    load_with(&mut layout, &case, frame_flags::LIGHTS);
    frame::plan(&mut layout);
    assert!(layout.frame.lights.views > 0);
    let (capacities, mut settings) = (layout.frame.capacities, layout.frame.settings);
    settings.frame = 2;
    settings.flags = 0;
    assert_eq!(
        frame::frame_begin(&mut layout, &capacities, &settings),
        render_core::Status::Ok
    );
    frame::plan(&mut layout);
    assert_eq!(layout.frame.lights.views, 0);
}
