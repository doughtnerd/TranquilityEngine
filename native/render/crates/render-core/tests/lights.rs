//! The light stage's own rules, where no TypeScript decides (task B9; the module head of `lights/mod.rs`): the lights a
//! view lists after its clustered ones, by falling importance; which lights cluster (shadow maps only while shadows
//! are on); the probes' priority and layer mask; the 65,535 clustered lights a view can name; the fog volumes' bounds.

mod lights_host;

use lights_host::*;
use render_abi::FogVolume;
use render_core::lights::list;

const ON: u32 = 0x3; // light_flags LIVE | ENABLED
const SHADOWS: u32 = 0x4;

fn hex(v: f32) -> String {
    format!("{:x}", v.to_bits())
}

/// A light record of the vectors' format.
fn light(row: u32, kind: u8, flags: u32, p: [f32; 4], importance: f32) -> Vec<String> {
    let mut s = vec![
        row.to_string(),
        kind.to_string(),
        flags.to_string(),
        u32::MAX.to_string(),
        "0".into(),
        "0".into(),
    ];
    s.extend(p.iter().map(|&v| hex(v)));
    s.extend([importance, 1.0, 1.0, 1.0, 1.0].iter().map(|&v| hex(v)));
    s
}

/// A case with the "no-lights" case's one view and nothing else.
fn scene(name: &str) -> Case {
    let base = cases().into_iter().find(|c| c.name == "no-lights").unwrap();
    Case {
        name: name.into(),
        views: 1,
        shadow_quality: 3,
        view: base.view,
        ..Case::default()
    }
}

#[test]
fn a_view_lists_its_other_lights_after_its_clustered_ones_by_falling_importance() {
    let mut case = scene("others");
    case.lights = vec![
        light(1, 0, ON, [0.0, 0.0, 0.0, 0.0], 1.0), // directional: every view
        light(2, 3, ON, [0.0, 0.0, 0.0, 0.0], 5.0), // ambient: every view
        light(3, 4, ON, [0.0, 1.0, 10.0, 3.0], 3.0), // area light ahead
        light(4, 4, ON, [0.0, 1.0, -50.0, 3.0], 9.0), // area light behind, out of reach
        light(5, 1, ON | SHADOWS, [1.0, 1.0, 8.0, 2.0], 3.0), // casts shadows: not clustered while shadows are on
        light(6, 1, ON, [0.0, 1.0, 12.0, 2.0], 0.0),          // clustered
        light(7, 1, 0x1, [0.0, 1.0, 12.0, 2.0], 99.0),        // disabled
    ];
    let core = run(&case);
    let out = &core.frame.lights;
    // SAFETY: after the plan, before the next frame_begin.
    unsafe {
        assert_eq!(out.view_lights(0), &[6, 2, 3, 5, 1]);
        assert_eq!(out.clustered.get(), &[1]);
    }
    assert_eq!(out.listed, 5);
    assert_eq!(out.main, 1);

    // Shadows off: the shadow-casting point light clusters, nearer than light 6.
    case.shadow_quality = 0;
    let core = run(&case);
    // SAFETY: as above.
    unsafe {
        assert_eq!(core.frame.lights.view_lights(0), &[5, 6, 2, 3, 1]);
        assert_eq!(core.frame.lights.clustered.get(), &[2]);
    }
}

#[test]
fn the_main_light_is_the_one_that_looks_brightest_by_its_rows_linear_colour() {
    // A row's colour is linear, as the host writes it. The second light's luminance is 0.2126 + 0.7152 × 0.25 = 0.3914,
    // under the first's 0.5; decoded once more, by a 2.2 power or by the sRGB curve, the second would pass it.
    let mut case = scene("main");
    case.lights = [[0.5, 0.5, 0.5], [1.0, 0.25, 0.0]]
        .iter()
        .zip(1..)
        .map(|(colour, row)| {
            let mut s = light(row, 0, ON, [0.0; 4], 1.0);
            s.truncate(s.len() - 3);
            s.extend(colour.iter().map(|&v: &f32| hex(v)));
            s
        })
        .collect();
    assert_eq!(run(&case).frame.lights.main, 1);
}

/// A probe record of the vectors' format, blending over 100 m (so a drawable inside two takes both).
fn probe(row: u32, layers: u32, priority: i32, c: [f32; 3], e: [f32; 3]) -> Vec<String> {
    let mut s = vec![
        row.to_string(),
        "3".into(),
        "0".into(),
        "1".into(),
        layers.to_string(),
        priority.to_string(),
    ];
    s.extend(c.iter().chain(&e).chain(&[100.0]).map(|&v| hex(v)));
    s
}

fn drawable(row: u32, layers: u32, p: [f32; 3]) -> Vec<String> {
    let mut s = vec![row.to_string(), layers.to_string()];
    s.extend(p.iter().map(|&v| hex(v)));
    s
}

#[test]
fn a_higher_priority_probe_wins_and_a_probe_reflects_only_its_layers() {
    let mut case = scene("probes");
    case.probes = vec![
        probe(1, u32::MAX, 1, [0.0; 3], [10.0; 3]), // large, priority 1
        probe(2, u32::MAX, 0, [0.0; 3], [2.0; 3]),  // small, priority 0
        probe(3, 0b01, 5, [20.0, 0.0, 0.0], [2.0; 3]), // layer 0 only, highest priority
        probe(4, u32::MAX, 0, [20.0, 0.0, 0.0], [3.0; 3]),
    ];
    case.drawables = vec![
        drawable(1, u32::MAX, [0.5, 0.0, 0.0]),
        drawable(2, 0b10, [20.0, 0.0, 0.0]),
        drawable(3, 0b01, [20.0, 0.0, 0.0]),
        drawable(4, u32::MAX, [50.0, 0.0, 0.0]),
    ];
    let core = run(&case);
    let out = &core.frame.lights;
    // SAFETY: as above.
    let (of, blend, weight) = unsafe {
        (
            out.probe_of.get(),
            out.probe_blend.get(),
            out.probe_weight.get(),
        )
    };
    // 9.5 m inside probe 1 of 100: round(0.095 × 8) / 8
    assert_eq!(
        (of[1], blend[1], weight[1]),
        (1, 2, 0.125),
        "the higher priority first, the next below it"
    );
    assert_eq!(
        (of[2], blend[2]),
        (4, 0),
        "probe 3 does not reflect layer 1"
    );
    assert_eq!((of[3], blend[3]), (3, 4), "layer 0 takes probe 3 first");
    assert_eq!(
        (of[4], blend[4], weight[4]),
        (0, 0, 0.0),
        "outside every probe"
    );
}

#[test]
fn a_view_names_at_most_65535_clustered_lights() {
    let case = scene("cap");
    let (near, far, view, projection, planes) = case.view[0];
    let input = list::ViewIn {
        planes: &planes,
        view: &view,
        projection: &projection,
        near: f64::from(near),
        far: f64::from(far),
    };
    let lights = list::MAX_LISTED + 7;
    // all ahead of the camera, nearer ones later
    let spheres: Vec<[f64; 4]> = (0..lights)
        .map(|i| [0.0, 1.0, 400.0 - i as f64 * 0.005, 1.0])
        .collect();
    let mut keyed = vec![(0.0f32, 0u32); lights];
    let count = list::cull(&input, &spheres, &mut keyed);
    assert_eq!(count, 65535);
    // the nearest 65,535 are kept, in depth order
    assert!(keyed[..count].windows(2).all(|w| w[0].0 <= w[1].0));
    assert_eq!(keyed[0].1 as usize, lights - 1);
}

#[test]
fn the_stage_writes_each_fog_volumes_bounds() {
    let mut case = scene("bounds");
    let world = [
        2.0f32, 0.0, 0.0, 0.0, 0.0, 3.0, 0.0, 0.0, 0.0, 0.0, 4.0, 0.0, 1.0, 2.0, 3.0, 1.0,
    ];
    let mut s = vec!["1".to_string(), "3".into(), hex(0.1)];
    s.extend(world.iter().map(|&v| hex(v)));
    case.fogs = vec![s];
    let mut core = run(&case);
    let bounds: [f32; 8] = read(&mut core, 16, FogVolume::world_bounds.index(), 1);
    assert_eq!(bounds, [-1.0, -1.0, -1.0, 0.0, 3.0, 5.0, 7.0, 0.0]);
    // SAFETY: as above.
    assert_eq!(unsafe { core.frame.lights.view_fog_volumes(0) }, &[1]);
}
