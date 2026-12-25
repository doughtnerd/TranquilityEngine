//! The light stage equals the TypeScript (task B9). `native/render/testdata/lights/lights.vectors.txt` holds, for
//! seeded scenes, what the real `cullClusteredLights`, `selectFogVolumes`, `blendProbes` and `worldSun` give, and the
//! tiles Babylon's light proxy shader marks (written by `lights.vectors.ts` beside it, whose header gives the format).
//! Each scene is written into the core's tables as the host's writers write them, a frame is planned with the stage on,
//! and `LightsOut` must be the vectors': the main light; each view's clustered lights in order; its slices' scale and
//! bias to the bit and their ranges; every cluster's lights, which are the places in each slice's range whose tiles
//! hold the cluster (the shader's walk, composed here from the vectors' ranges and tiles); each view's fog volumes in
//! order; each drawable's probes and weight to the bit.

mod lights_host;

use lights_host::*;
use render_core::lights::{self, LightsOut};
use render_core::{frame, Capacities, Status};

/// The clusters the shader walks, from the vectors: for each slice, the places in its range whose tiles hold the
/// cluster, ascending.
fn expected_cluster(
    count: usize,
    ranges: &[u32],
    tiles: &[u32],
    x: u32,
    y: u32,
    z: usize,
) -> Vec<u16> {
    if count == 0 {
        return Vec::new();
    }
    let (first, last) = (ranges[z * 2], ranges[z * 2 + 1].min(count as u32 - 1));
    (first..=last)
        .filter(|&j| {
            let t = &tiles[j as usize * 4..j as usize * 4 + 4];
            t[0] <= t[1] && t[2] <= t[3] && (t[0]..=t[1]).contains(&x) && (t[2]..=t[3]).contains(&y)
        })
        .map(|j| j as u16)
        .collect()
}

#[allow(clippy::needless_range_loop)]
fn check(case: &Case, out: &LightsOut) {
    let name = &case.name;
    assert_eq!(out.main, case.main, "{name}: the main light");
    assert_eq!(out.views, case.views, "{name}: views");
    assert_eq!(out.grid, [64, 64, 16], "{name}: the grid");
    // SAFETY: read after the plan that published it, before the next frame_begin.
    unsafe {
        let clustered = out.clustered.get();
        let budget = case.views.max(1) as usize * 65536 * lights::REFS_PER_CLUSTER;
        let (mut used, mut dropped) = (0usize, 0usize);
        for v in 0..case.views as usize {
            let want = &case.list[v];
            let list = out.view_lights(v as u32);
            let count = clustered[v] as usize;
            assert_eq!(
                &list[..count],
                &want[..],
                "{name}: view {v}'s clustered lights"
            );
            let [scale, bias] = out.slices.get()[v];
            assert_eq!(
                [scale.to_bits(), bias.to_bits()],
                case.slices[v].0,
                "{name}: view {v}'s slice scale and bias"
            );
            let ranges: Vec<u32> = out.slice_ranges.get()[v * 16..(v + 1) * 16]
                .iter()
                .flatten()
                .copied()
                .collect();
            assert_eq!(ranges, case.slices[v].1, "{name}: view {v}'s slice ranges");
            // Clusters take their entries in order (view, then z, y, x) while the budget lasts; a cluster past it keeps
            // its first entries, the rest are dropped and counted.
            for z in 0..16 {
                for y in 0..64 {
                    for x in 0..64 {
                        let mut want =
                            expected_cluster(count, &case.slices[v].1, &case.tiles[v], x, y, z);
                        let fits = want.len().min(budget - used);
                        dropped += want.len() - fits;
                        want.truncate(fits);
                        used += fits;
                        assert_eq!(
                            out.cluster(v as u32, x, y, z as u32),
                            &want[..],
                            "{name}: view {v}'s cluster ({x}, {y}, {z})"
                        );
                    }
                }
            }
            // The other lights follow the clustered ones, each live, enabled and not among them.
            for &row in &list[count..] {
                assert!(
                    !want.contains(&row),
                    "{name}: light {row} listed twice in view {v}"
                );
            }
            assert_eq!(
                out.view_fog_volumes(v as u32),
                &case.volumes[v][..],
                "{name}: view {v}'s fog volumes"
            );
        }
        assert_eq!(
            out.cluster_dropped as usize, dropped,
            "{name}: the entries past the cluster budget"
        );
        assert_eq!(
            out.cluster_lights.get().len(),
            used,
            "{name}: the cluster entries"
        );
        let (of, blend, weight) = (
            out.probe_of.get(),
            out.probe_blend.get(),
            out.probe_weight.get(),
        );
        for &[row, primary, secondary, w] in &case.picks {
            let r = row as usize;
            assert_eq!(
                [of[r], blend[r], weight[r].to_bits()],
                [primary, secondary, w],
                "{name}: drawable {row}'s probes"
            );
        }
    }
}

#[test]
fn the_light_lists_equal_the_typescripts() {
    let cases = cases();
    assert!(cases.len() >= 10, "the vectors hold every case");
    for case in &cases {
        let core = run(case);
        check(case, &core.frame.lights);
        let out = &core.frame.lights;
        match case.name.as_str() {
            // Forty lights in every cluster: past the cluster budget.
            "over-budget" => assert!(out.cluster_dropped > 0, "the budget is passed"),
            "one-of-each" | "several-views" | "behind-and-near" | "hundreds" => {
                assert_eq!(out.cluster_dropped, 0, "{}", case.name);
                // SAFETY: as in `check`.
                assert!(
                    !unsafe { out.cluster_lights.get() }.is_empty(),
                    "{}: clusters hold lights",
                    case.name
                );
            }
            _ => {}
        }
    }
}

#[test]
fn off_the_stage_publishes_nothing_and_reserves_nothing() {
    let case = cases().into_iter().find(|c| c.name == "hundreds").unwrap();
    let mut core = run(&case);
    assert_eq!(core.frame.lights.views, 2);
    lights::set_lighting(&mut core.lights, false);
    let capacities = Capacities {
        drawables: 4,
        views: 2,
        lights: 4,
        log_rows: 8,
        ..Capacities::default()
    };
    assert_eq!(begin(&mut core, &capacities, 2), Status::Ok);
    frame::plan(&mut core);
    let out = &core.frame.lights;
    assert_eq!(
        (out.views, out.main, out.grid, out.listed),
        (0, 0, [0; 3], 0)
    );
    // SAFETY: as above.
    unsafe {
        assert!(out.view_lights(0).is_empty());
        assert!(out.probe_of.get().is_empty());
    }
    assert_eq!(out.fog, lights::FogValues::default());
}
