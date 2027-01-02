//! Global illumination in a frame (CM4, task D8c3; `passes/global_illumination`), on the null device through the engine's
//! own frame: its passes and where they stand, for one view and for four, still and moving; which view is gathered and
//! what the others read; each view's history and what starts it again; that it begins with the field's every brick,
//! whenever it is switched on (fault K106); and that a frame without it has nothing of it, and a steady one makes,
//! allocates and uploads nothing but its own turn. What a surface does with the layers and the volumes is
//! `render-shader/tests/global_illumination_surface.rs`'.

mod fog_host;
mod gbuffer_host;
mod global_illumination_host;
mod kinds_host;
mod many_lights_host;

use std::cell::Cell;

use fog_host::{groups, Frame, ALLOCATIONS, INSET, LEFT, PROBE_VIEW, RIGHT, SCATTER, WHOLE};
use gbuffer_host::errors;
use global_illumination_host as gi;
use gi::{Told, BEGUN, GATHER, HIGH, KEEP, LAY, LOW, MEDIUM, WORLD};
use kinds_host::{Scene, COLOUR, GEOMETRY};
use many_lights_host::{view, Lit, LIGHTS};
use render_abi::tables::{area_shape, fog_flags, light_flags, light_kind, many_lights, material_flags, pass_name, tier_flags};
use render_abi::{AmbientOcclusion, GlobalIllumination, Light, View, WireRecord};
use render_core::kernels::gi::layout::{gi_light, gi_light_kind, gi_params, gi_view, GI_SCHEDULE_ENTERED};
use render_core::Status;
use render_device::ColorLoad;
use render_null::{MadeKind, DEFAULT_CAPS};

const QUARTERS: [[f32; 4]; 4] = [[0.0, 0.0, 0.5, 0.5], [0.5, 0.0, 0.5, 0.5], [0.0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]];
const TONEMAP: &str = "tonemap/draw/finish";
const MERGE: &str = "distance_field/merge/chain";
/// `View.kind` of a view into a texture of its own size: of a core frame, what a mirror shows.
const TEXTURE_VIEW: u8 = 1;
/// A view that goes on, at the medium quality.
const ON: Told = Told { reset: false, screen_steps: 16 };
/// The kernels of a view that goes on, in their order.
const STEADY: [&str; 10] = [
    "screen_probe_place",
    "screen_probe_trace",
    "screen_probe_filter_first",
    "screen_probe_filter_again",
    "screen_probe_filter",
    "gather_integrate",
    "reflection_trace",
    "reflection_resolve",
    "gather_history",
    "reflection_bilateral",
];

/// A view matrix like the scene's, `x` metres to the side.
fn eye_at(x: f32) -> [f32; 16] {
    [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, -x, -2.0, 10.0, 1.0]
}

/// The kernels a pass labelled `chain` ran, by their own names.
fn kernels<'a>(lit: &'a Lit, frame: &Frame, chain: &str) -> Vec<&'a str> {
    frame.computes(chain).iter().flat_map(|pass| &pass.dispatches).map(|run| gi::kernel(lit, run.pipeline)).collect()
}

/// The labels of `of` in the order they ran, each once for the passes that stand together: a view's kernels are in a pass for
/// each name they are timed under.
fn order<'a>(frame: &'a Frame, of: &[&str]) -> Vec<&'a str> {
    let mut ran = frame.order(of);
    ran.dedup();
    ran
}

/// The workgroups of every kernel of `chain`.
fn ran(frame: &Frame, chain: &str) -> Vec<[u32; 3]> {
    frame.computes(chain).into_iter().flat_map(groups).collect()
}

/// What the frame wrote into global illumination's buffers and the field's: the buffer's name and the bytes.
fn sent(lit: &Lit, frame: &Frame) -> Vec<(&'static str, usize)> {
    let names = gi::names(lit, frame);
    let mut sent: Vec<_> = frame.writes.iter().filter_map(|(to, _, bytes)| Some((*names.get(to)?, bytes.len()))).collect();
    sent.sort_unstable();
    sent
}

// --- The frame -----------------------------------------------------------------------------------------------------

/// Between the geometry pass and the first surface that is lit the World's light, its probes' copy and the view's; over the
/// finished light and before the tone map what the next frame reads of it.
#[test]
fn a_frame_lights_the_world_gathers_the_view_and_keeps_its_colour() {
    let mut lit = gi::lit(MEDIUM, &[WHOLE]);
    let frame = gi::warm(&mut lit);
    let all = [GEOMETRY, WORLD, GATHER, LAY, COLOUR, KEEP, TONEMAP];
    assert_eq!(order(&frame, &all), all);
    assert_eq!(kernels(&lit, &frame, WORLD), ["voxel_light", "probe_trace", "probe_publish"]);
    assert_eq!(kernels(&lit, &frame, GATHER), STEADY);
    // 640 by 360: 40 by 23 probes on the screen, and the pixels in groups of 8; a ray of a
    // reflection for each two by two of them
    let [probes, pixels, rays] = [[5, 3, 1], [80, 45, 1], [40, 23, 1]];
    assert_eq!(ran(&frame, GATHER), [probes, [920, 1, 1], [920, 1, 1], [920, 1, 1], [920, 1, 1], pixels, rays, pixels, pixels, pixels]);
    // the rays of the reflections, and what makes a picture of them, are timed apart
    let timed: Vec<_> = frame.computes(GATHER).iter().map(|pass| pass.timestamp.unwrap() & 0xFF).collect();
    use pass_name::{GLOBAL_ILLUMINATION, REFLECTION_FILTER, REFLECTION_RAYS};
    assert_eq!(timed, [GLOBAL_ILLUMINATION, REFLECTION_RAYS, REFLECTION_FILTER, GLOBAL_ILLUMINATION, REFLECTION_FILTER]);
    let levels = [[80, 45, 1], [40, 23, 1], [20, 12, 1], [10, 6, 1], [5, 3, 1], [3, 2, 1]];
    assert_eq!(groups(frame.compute(KEEP)), levels);
    assert_eq!((gi::laid(&frame), gi::layers(&lit, &frame, 1)), (1, vec![[0, 1]]));
    // the copies stand between the World's kernels and the first lit surface
    let copies = &frame.log.region_copies;
    let at = |label: &str| frame.log.passes.iter().position(|pass| pass.label == label).unwrap();
    assert!(copies.len() == 4 && copies.iter().all(|copy| copy.computes >= 1 && copy.passes <= at(COLOUR)), "{copies:?}");
}

/// The high quality has probes of its own where a surface bends, and no more of a view's kernels; the low one lights the
/// World alone.
#[test]
fn a_tier_runs_what_it_is_for() {
    let mut lit = gi::lit(HIGH, &[WHOLE]);
    let frame = gi::warm(&mut lit);
    let mut all = STEADY.to_vec();
    all.insert(1, "screen_probe_adaptive");
    assert_eq!(kernels(&lit, &frame, GATHER), all);
    let mut lit = gi::lit(LOW, &[WHOLE]);
    let frame = gi::warm(&mut lit);
    assert_eq!((frame.computes(WORLD).len(), frame.computes(GATHER).len(), frame.passes(LAY).len()), (1, 0, 0));
    assert_eq!((gi::volumes(&lit, &frame, 0), gi::layers(&lit, &frame, 1)), (4, vec![[-1; 2]]));
    // one without rays for what it mirrors gathers the mirrored light with the other
    let mut lit = gi::lit(GlobalIllumination { reflection_rays: 0, ..MEDIUM }, &[WHOLE]);
    let frame = gi::warm(&mut lit);
    let without: Vec<_> = STEADY.into_iter().filter(|name| !name.starts_with("reflection")).collect();
    assert_eq!((kernels(&lit, &frame, GATHER), gi::laid(&frame)), (without, 1));
}

/// The many lights, the ambient occlusion and the contact shadows have layers of the one texture: whichever of them a frame
/// has too, it is drawn, and the gathered light is in its own two.
#[test]
fn the_gathered_light_is_laid_beside_every_other_term_of_the_screen() {
    for others in 0..8 {
        let has = |other: u32| others >> other & 1 != 0;
        let mut lit = gi::lit(MEDIUM, &[WHOLE]);
        let settings = &mut lit.world.scene.host.settings;
        if has(0) {
            settings.tier_flags |= tier_flags::MANY_LIGHTS;
            settings.many_lights = many_lights::MEDIUM;
        }
        if has(1) {
            let asks = AmbientOcclusion { intensity: 2.0, radius: 1.0, ratio: 0.5, samples: 32, ..AmbientOcclusion::default() };
            let records = &mut lit.world.scene.host.records;
            records.resize(records.len().next_multiple_of(8), 0);
            records.extend(asks.encode());
        }
        if has(2) {
            lit.world.scene.host.settings.tier_flags |= tier_flags::CONTACT_SHADOWS;
            let sun = light_flags::LIVE | light_flags::ENABLED | light_flags::MAIN | light_flags::CONTACT_SHADOWS;
            lit.world.write(LIGHTS, Light::flags.index(), 1, sun);
            lit.world.write(LIGHTS, Light::contact_shadow_length.index(), 1, 0.3f32);
        }
        lit.begin();
        let frame = gi::warm(&mut lit);
        assert_eq!(order(&frame, &[GATHER, LAY, COLOUR]), [GATHER, LAY, COLOUR], "{others:03b}");
        // (the occlusion and the contact shadows have a layer each before it, the many lights two)
        let first = i32::from(has(1)) + i32::from(has(2)) + 2 * i32::from(has(0));
        assert_eq!((gi::laid(&frame), gi::layers(&lit, &frame, 1)), (1, vec![[first, first + 1]]), "{others:03b}");
    }
}

/// The picture does not wait for its kernels, of which there are more than twenty: a surface first seen while they are made
/// is drawn in the frame it is drawn in without it.
#[test]
fn a_surface_is_drawn_before_its_kernels_are_made() {
    let drawn = |mut lit: Lit| {
        lit.end();
        (0..8).for_each(|_| drop(lit.frame()));
        // both its faces are seen from here on, by pipelines nothing had
        lit.begin();
        let material = lit.world.scene.made.material as usize;
        lit.world.scene.material_flags(material, material_flags::CASTS | material_flags::DOUBLE_SIDED);
        let mut frame = lit.end();
        let label = |frame: &Frame| frame.log.made.iter().filter(|made| made.label.contains("/all/scene")).count();
        let mut made = vec![label(&frame)];
        for _ in 0..6 {
            frame = lit.frame();
            made.push(label(&frame));
        }
        made
    };
    let mut without = gi::lit(MEDIUM, &[WHOLE]);
    without.world.scene.host.settings.tier_flags = 0;
    without.begin();
    let without = drawn(without);
    assert!(without.iter().sum::<usize>() > 0);
    assert_eq!(drawn(gi::lit(MEDIUM, &[WHOLE])), without);
}

/// Until every probe of the World was traced once nothing of it is read, and no lightmap either: the lights a lightmap
/// stands for shine from the first frame.
#[test]
fn until_the_worlds_probes_are_traced_a_surface_is_told_of_none() {
    let mut lit = gi::lit(MEDIUM, &[WHOLE]);
    let (mut frame, mut traced, mut waited) = (lit.end(), 0, 0);
    while gi::volumes(&lit, &frame, 0) == 0 {
        if frame.passes(COLOUR).iter().any(|pass| !pass.draws.is_empty()) {
            assert_eq!(gi::layers(&lit, &frame, 1), [[-1; 2]]);
            assert!(gi::no_lightmaps(&lit, &frame, 0));
            waited += 1;
            assert!(waited < gi::WARM, "never told of any");
        }
        // (since the field was merged for it, and in the frame it was: a probe traced before found nothing)
        let merged = !frame.computes(MERGE).is_empty();
        traced = if merged { 0 } else { traced } + frame.computes(WORLD).len();
        frame = lit.frame();
    }
    // 4 clipmaps of 32 by 16 by 32 probes, 2048 a frame
    assert!(waited > 32 && traced >= 32, "{waited} frames, {traced} of them traced");
}

/// Four views are the same passes as one, still and moving, and nothing is made in either.
#[test]
fn four_views_are_gathered_in_the_passes_of_one() {
    let mut lit = gi::lit(MEDIUM, &QUARTERS);
    let still = gi::warm(&mut lit);
    let moving = lit.frame_with(|lit| (0..4).for_each(|row| view(&mut lit.world.scene, View::view_matrix.index(), row, eye_at(0.1))));
    let all = [GEOMETRY, WORLD, GATHER, LAY, COLOUR, KEEP, TONEMAP];
    for frame in [&still, &moving] {
        assert_eq!(order(frame, &all), all);
        assert_eq!([WORLD, GATHER, KEEP].map(|label| ran(frame, label).len()), [3, 4 * STEADY.len(), 4 * 6]);
        assert_eq!((frame.passes(LAY).len(), gi::laid(frame)), (1, 4), "one draw a view, in the shared targets");
        assert_eq!(Lit::made(frame), [""; 0], "nothing is made");
        assert_eq!(gi::told(&lit, frame), [ON; 4]);
        // each reads the pictures in its own rectangle
        let corners: Vec<_> = gi::views(&lit, frame).iter().map(|words| {
            let at = gi_view::ORIGIN as usize;
            [words[at], words[at + 1]]
        }).collect();
        assert_eq!(corners, [[0, 180], [320, 180], [0, 0], [320, 0]]);
    }
}

// --- Which view ----------------------------------------------------------------------------------------------------

/// What makes the second view of a frame one that is not gathered.
fn second(scene: &mut Scene, kind: u8) {
    view(scene, View::kind.index(), 1, kind);
    view(scene, View::width.index(), 1, 64u16);
    view(scene, View::height.index(), 1, 64u16);
}

/// A probe's face, a mirror's picture and a view along parallel lines read the World's probes and no layer.
#[test]
fn a_view_that_is_not_gathered_reads_the_probes_of_the_world() {
    let alters: [fn(&mut Scene); 3] = [
        |scene| second(scene, PROBE_VIEW),
        |scene| second(scene, TEXTURE_VIEW),
        |scene| {
            let mut p = [0.0f32; 16];
            [p[0], p[5], p[10], p[15]] = [0.1, 0.2, 0.01, 1.0];
            view(scene, View::projection.index(), 1, p);
        },
    ];
    for (at, alter) in alters.into_iter().enumerate() {
        // (the last beside the first in the frame's own targets)
        let rects = if at == 2 { [LEFT, RIGHT] } else { [WHOLE, WHOLE] };
        let mut lit = gi::lit(MEDIUM, &rects);
        lit.alter = alter;
        lit.begin();
        let frame = gi::warm(&mut lit);
        assert_eq!((gi::views(&lit, &frame).len(), gi::laid(&frame)), (1, 1), "the camera's alone");
        assert_eq!(gi::layers(&lit, &frame, 2), [[0, 1], [-1; 2]]);
        assert_eq!([0, 1].map(|row| gi::volumes(&lit, &frame, row)), [4, 4]);
        assert!([0, 1].iter().all(|&row| gi::no_lightmaps(&lit, &frame, row)));
    }
}

/// Four views are gathered; a fifth reads the World's probes.
#[test]
fn a_fifth_view_reads_the_probes_of_the_world() {
    let fifth = [0.0, 0.0, 0.25, 0.25];
    let mut lit = gi::lit(MEDIUM, &[QUARTERS[1], QUARTERS[2], QUARTERS[3], [0.25, 0.0, 0.25, 0.5], fifth]);
    let frame = gi::warm(&mut lit);
    assert_eq!((gi::views(&lit, &frame).len(), gi::laid(&frame)), (4, 4));
    assert_eq!(gi::layers(&lit, &frame, 5), [[0, 1], [0, 1], [0, 1], [0, 1], [-1; 2]]);
}

/// An inset over the picture has targets of its own: its light is laid in them, and a target set none of whose views is
/// gathered is cleared.
#[test]
fn a_view_over_another_is_laid_in_its_own_targets() {
    let mut lit = gi::lit(MEDIUM, &[WHOLE, INSET]);
    let frame = gi::warm(&mut lit);
    let lay = frame.passes(LAY);
    assert_eq!(lay.iter().map(|pass| pass.draws.len()).collect::<Vec<_>>(), [1, 1]);
    assert!(lay.iter().all(|pass| pass.color_load == [ColorLoad::Clear([0.0; 4]); 2]));
    let targets = lay.iter().map(|pass| pass.color_views[0].unwrap().texture);
    assert_ne!(targets.clone().next(), targets.last());
}

// --- Histories -----------------------------------------------------------------------------------------------------

/// A view goes on from its own last frame, wherever it stands among the views; every end of that is a history of its own.
#[test]
fn a_history_is_a_views_own_until_a_cut_another_size_another_lens_or_another_device() {
    let mut lit = gi::lit(MEDIUM, &[LEFT, RIGHT]);
    let frame = gi::warm(&mut lit);
    assert_eq!(gi::told(&lit, &frame), [ON; 2]);

    // the views change places in the table and keep what they had: the state each reads is that which it wrote
    let state = |lit: &Lit, frame: &Frame| gi::runs(lit, frame, "gather_history").iter().map(|group| lit.world.bound(*group, 230)).collect::<Vec<_>>();
    let before = state(&lit, &frame);
    let frame = lit.frame();
    let [left, right]: [_; 2] = state(&lit, &frame).try_into().unwrap();
    assert!(left != right && before != [left, right], "a texture kept one frame, each view its own");
    lit.ids.swap(0, 1);
    lit.world.scene.host.views.swap(0, 1);
    let frame = lit.frame();
    assert_eq!((gi::told(&lit, &frame), state(&lit, &frame)), (vec![ON; 2], vec![before[1], before[0]]));

    // one of them cuts; the next frame it goes on
    let frame = lit.frame_with(|lit| view(&mut lit.world.scene, View::view_matrix.index(), 1, eye_at(40.0)));
    assert_eq!(gi::told(&lit, &frame), [ON, BEGUN]);
    // (it is filtered over the pixels beside while it is new)
    assert_eq!(gi::runs(&lit, &frame, "diffuse_bilateral").len(), 1);
    let frame = lit.frame_with(|lit| view(&mut lit.world.scene, View::view_matrix.index(), 1, eye_at(40.0)));
    assert_eq!(gi::told(&lit, &frame), [ON; 2]);

    // another lens
    let frame = lit.frame_with(|lit| {
        let mut p = [0.0f32; 16];
        [p[0], p[5]] = [2.0, 3.0];
        view(&mut lit.world.scene, View::projection.index(), 0, p);
        view(&mut lit.world.scene, View::view_matrix.index(), 1, eye_at(40.0));
    });
    assert_eq!(gi::told(&lit, &frame), [BEGUN, ON]);

    // another size
    lit.frame();
    let frame = lit.frame();
    assert_eq!(gi::told(&lit, &frame), [ON; 2]);
    lit.world.resize(800, 400);
    let frame = lit.frame();
    assert_eq!(gi::told(&lit, &frame), [BEGUN; 2]);
    let frame = lit.frame();
    assert_eq!(gi::told(&lit, &frame), [ON; 2]);

    // another device: the World is traced again from nothing before a surface is told of it, and every view begins
    lit.lose();
    let mut frame = lit.end();
    assert_eq!(gi::layers(&lit, &frame, 2), [[0i32; 2]; 0], "no pipeline yet");
    let mut waited = 0;
    while gi::volumes(&lit, &frame, 0) == 0 && waited < gi::WARM {
        frame = lit.frame();
        waited += 1;
    }
    assert!((32..gi::WARM).contains(&waited), "{waited}");
    lit.frame();
    let frame = lit.frame();
    assert_eq!(gi::told(&lit, &frame), [ON; 2]);
}

/// The first frame a view is gathered holds nothing of another's, and one that left is not kept.
#[test]
fn a_view_that_leaves_and_one_that_comes_have_nothing_of_each_others() {
    let mut lit = gi::lit(MEDIUM, &[LEFT, RIGHT]);
    gi::warm(&mut lit);
    // the first leaves
    let views = std::mem::take(&mut lit.world.scene.host.views);
    lit.world.scene.host.views = vec![views.into_iter().nth(1).unwrap()];
    lit.ids = vec![2];
    let frame = lit.frame();
    assert_eq!(gi::told(&lit, &frame), [ON]);
    // another comes, in its place on the canvas and in the table
    lit.world.scene.host.views = fog_host::cameras(&[LEFT, RIGHT]);
    lit.ids = vec![7, 2];
    let frame = lit.frame();
    assert_eq!(gi::told(&lit, &frame), [BEGUN, ON]);
    // and the one that left comes back
    lit.ids = vec![1, 2];
    let frame = lit.frame();
    assert_eq!(gi::told(&lit, &frame), [BEGUN, ON]);
    // so does one whose place nobody took: what it kept is frames old
    lit.world.scene.host.views = fog_host::cameras(&[LEFT]);
    lit.ids = vec![1];
    lit.frame();
    lit.world.scene.host.views = fog_host::cameras(&[LEFT, RIGHT]);
    lit.ids = vec![1, 2];
    let frame = lit.frame();
    assert_eq!(gi::told(&lit, &frame), [ON, BEGUN]);
}

/// The origin moves by the renderer's step and the camera with it: the eye is where it was. No view begins, what was seen is
/// read where it was, and every probe of the World keeps its slot and what it holds.
#[test]
fn a_shift_of_the_origin_loses_nothing() {
    const BY: f32 = 1024.0;
    for tier in [LOW, MEDIUM, HIGH] {
        let mut lit = gi::lit(tier, &[WHOLE]);
        let before = gi::warm(&mut lit);
        lit.world.scene.host.settings.render_origin[0] += f64::from(BY);
        let frame = lit.frame_with(|lit| {
            view(&mut lit.world.scene, View::view_matrix.index(), 0, eye_at(-BY));
            view(&mut lit.world.scene, View::origin_shift.index(), 0, [BY, 0.0, 0.0, 0.0]);
        });
        if tier.gather_screen_steps > 0 {
            assert_eq!(gi::told(&lit, &frame), [Told { screen_steps: u32::from(tier.gather_screen_steps), ..ON }]);
            let clip = |frame| f32::from_bits(gi::views(&lit, frame)[0][gi_view::PREVIOUS_CLIP as usize + 12]);
            assert_eq!(clip(&frame) - clip(&before), BY);
        }
        let schedule = gi::buffer(&lit, &frame, "gi.schedule");
        assert!(lit.written(&frame, schedule).iter().all(|&word| word & GI_SCHEDULE_ENTERED == 0), "a probe came in");
        assert_eq!(gi::volumes(&lit, &frame, 0), 4);
        // each probe has the number it had, and stands as far from the eye
        let words = |frame| gi::world(&lit, frame)[gi_params::PROBE_CLIPMAPS as usize..][..48].to_vec();
        for (was, is) in words(&before).chunks(12).zip(words(&frame).chunks(12)) {
            assert_eq!(was[4..], [&is[4..11], &was[11..]].concat());
            assert!((f32::from_bits(was[0]) - BY - f32::from_bits(is[0])).abs() < 1e-3);
        }
    }
}

// --- It follows the field ------------------------------------------------------------------------------------------

/// The bricks' merges the frame's field ran.
fn merges(frame: &Frame) -> usize {
    frame.computes(MERGE).len()
}

/// Fault K106: switched off and on again, over a field that the many lights kept or one that began with it, it has every
/// brick merged again, and its surfaces are found as they are.
#[test]
fn it_comes_back_whenever_it_is_switched_on() {
    for field_stays in [false, true] {
        let mut lit = gi::lit(MEDIUM, &[WHOLE]);
        if field_stays {
            lit.world.scene.host.settings.tier_flags |= tier_flags::MANY_LIGHTS;
            lit.begin();
        }
        gi::warm(&mut lit);
        let (flags, off) = (lit.world.scene.host.settings.tier_flags, tier_flags::GLOBAL_ILLUMINATION);
        lit.world.scene.host.settings.tier_flags = flags & !off;
        for _ in 0..20 {
            let frame = lit.frame();
            assert_eq!((merges(&frame), frame.computes(WORLD).len(), gi::volumes(&lit, &frame, 0)), (0, 0, 0));
            assert!(!gi::no_lightmaps(&lit, &frame, 0));
        }
        lit.world.scene.host.settings.tier_flags = flags;
        let (mut found, mut merged, mut waited) = (0, 0, 0);
        let frame = loop {
            let frame = lit.frame();
            waited += 1;
            assert!(waited < gi::WARM, "it did not come back");
            merged += merges(&frame);
            // the voxels' surfaces are found in the bricks of the merge that runs before them
            found += gi::runs(&lit, &frame, "voxel_surface").len();
            if gi::volumes(&lit, &frame, 0) != 0 {
                break frame;
            }
        };
        assert!(merged >= 2 && found >= 2, "the field stayed {field_stays}: {merged} merges, {found} followed");
        assert_eq!(gi::volumes(&lit, &frame, 0), 4);
        let frame = lit.frame();
        assert_eq!(gi::layers(&lit, &frame, 1), [[0, 1]]);
    }
}

/// What the blocks of the buffer `name` hold that a pass of this frame reads: the pass that lays the light, or the keeping.
fn blocks(lit: &Lit, frame: &Frame, name: &str) -> Vec<u32> {
    let buffer = gi::names(lit, frame).into_iter().find(|(_, held)| *held == name).expect("a pass reads it").0;
    lit.held(buffer).to_vec()
}

/// Where a view's light is laid and its colour kept is said again to buffers that are new, though it is what it was: after
/// it was switched off and on, and after the views alone went without (as temporal antialiasing off and on has it, with
/// which the World's own light stays, so they are gathered in the very frame their buffers are made).
#[test]
fn a_view_that_is_gathered_again_is_laid_where_it_was() {
    let world_alone = GlobalIllumination { gather: LOW.gather, reflection_rays: LOW.reflection_rays, ..MEDIUM };
    for all_of_it in [true, false] {
        let mut lit = gi::lit(MEDIUM, &[WHOLE]);
        let frame = gi::warm(&mut lit);
        let said = ["gi.lay", "gi.color_history_levels"].map(|name| blocks(&lit, &frame, name));
        assert!(said.iter().all(|words| words.iter().any(|&word| word != 0)));
        if all_of_it {
            lit.world.scene.host.settings.tier_flags &= !tier_flags::GLOBAL_ILLUMINATION;
        } else {
            gi::set(&mut lit, world_alone);
            lit.end();
        }
        (0..20).for_each(|_| drop(lit.frame()));
        gi::set(&mut lit, MEDIUM);
        let mut frame = lit.end();
        let mut waited = 0;
        while gi::runs(&lit, &frame, "gather_integrate").is_empty() {
            frame = lit.frame();
            waited += 1;
            assert!(waited < gi::WARM, "no view was gathered");
        }
        assert_eq!(waited == 0, !all_of_it);
        for (name, said) in ["gi.lay", "gi.color_history_levels"].iter().zip(&said) {
            assert_eq!(&blocks(&lit, &frame, name), said, "{name}, all of it off: {all_of_it}");
        }
    }
}

/// Another quality is another World: it begins again.
#[test]
fn another_tier_begins_again() {
    let mut lit = gi::lit(MEDIUM, &[WHOLE]);
    gi::warm(&mut lit);
    gi::set(&mut lit, HIGH);
    let frame = lit.end();
    assert_eq!((gi::volumes(&lit, &frame, 0), gi::layers(&lit, &frame, 1)), (0, vec![[-1; 2]]));
    let frame = gi::until_shown(&mut lit);
    assert_eq!(gi::volumes(&lit, &frame, 0), 4);
    // a change of how a view is gathered alone leaves the World as it is, and the view begins
    gi::warm(&mut lit);
    gi::set(&mut lit, GlobalIllumination { gather_direction_share: 0.5, ..HIGH });
    let frame = lit.end();
    assert_eq!((gi::volumes(&lit, &frame, 0), gi::told(&lit, &frame)), (4, vec![BEGUN]));
}

// --- What it is lit by ---------------------------------------------------------------------------------------------

/// A light has one value in the World's rows and in the records a lit surface reads: what bounces is of the light that is
/// seen. So has the sun.
#[test]
fn a_light_is_as_bright_in_the_worlds_light_as_on_a_surface() {
    let mut lit = gi::lit(MEDIUM, &[WHOLE]);
    let lamp = lit.point(1.0);
    lit.world.write(LIGHTS, Light::color.index(), lamp, [0.5f32, 0.25, 1.0, 1.0]);
    lit.world.write(LIGHTS, Light::intensity.index(), lamp, 7.0f32);
    let frame = gi::warm(&mut lit);
    let rows = lit.held(gi::buffer(&lit, &frame, "gi.lights")).to_vec();
    let words = gi_light::WORDS as usize;
    let row = |word: &[u32]| [0, 1, 2].map(|at| f32::from_bits(word[at]));
    let count = gi::world(&lit, &frame)[gi_params::LIGHT_COUNT as usize] as usize;
    let colours: Vec<_> = rows.chunks(words).take(count).map(|light| row(&light[gi_light::COLOR as usize..])).collect();
    let records = gi::records(&lit, &frame);
    assert_eq!((count, records.len()), (3, 3), "a spot and two point lights");
    for (_, colour) in &records {
        assert!(colours.contains(colour), "{colour:?} is not in {colours:?}");
    }
    assert!(records.iter().any(|(place, _)| place[0] == 1.0));
    let sun = row(&gi::world(&lit, &frame)[gi_params::SUN_COLOR as usize..]);
    assert_eq!((sun, sun[0] > 0.0), (gi::sun(&lit, &frame), true));
}

/// Each kind of light lights the World as it lights a surface from afar: a second sun from so far that it falls alike
/// everywhere, and before the lamps, which a full cell may leave out; a panel as the disc of its area, before it alone; a
/// tube all round.
#[test]
fn every_kind_of_light_lights_the_world() {
    let mut lit = gi::lit(LOW, &[WHOLE]);
    for kind in [light_kind::DIRECTIONAL, light_kind::AREA, light_kind::AREA] {
        let lamp = lit.lamp(kind, [2.5, 3.0, 0.0, 9.0]);
        lit.world.write(LIGHTS, Light::color.index(), lamp, [1.0f32, 0.5, 0.25, 1.0]);
        lit.world.write(LIGHTS, Light::intensity.index(), lamp, 2.0f32);
        lit.world.write(LIGHTS, Light::area_size.index(), lamp, [2.0f32, 0.5]);
    }
    let tubes = lit.lamp(light_kind::AREA, [5.0, 3.0, 0.0, 9.0]);
    lit.world.write(LIGHTS, Light::area_shape.index(), tubes, area_shape::TUBE);
    lit.world.write(LIGHTS, Light::area_size.index(), tubes, [1.0f32, 0.1]);
    let frame = gi::warm(&mut lit);
    let count = gi::world(&lit, &frame)[gi_params::LIGHT_COUNT as usize] as usize;
    let held = lit.held(gi::buffer(&lit, &frame, "gi.lights")).to_vec();
    let rows: Vec<&[u32]> = held.chunks(gi_light::WORDS as usize).take(count).collect();
    let float = |row: &[u32], at: u32| f32::from_bits(row[at as usize]);
    let three = |row: &[u32], at: u32| [0, 1, 2].map(|a| float(row, at + a));
    // the second sun
    let sun = rows[0];
    let way = three(sun, gi_light::POSITION);
    let far = way.iter().map(|metres| metres * metres).sum::<f32>();
    assert_eq!((sun[gi_light::KIND as usize], float(sun, gi_light::RANGE)), (gi_light_kind::POINT, 0.0));
    assert!(far.sqrt() > 50_000.0);
    let arrives = three(sun, gi_light::COLOR).map(|channel| channel / far);
    assert!(arrives.iter().zip([2.0, 1.0, 0.5]).all(|(is, was)| (is / was - 1.0).abs() < 1e-3), "{arrives:?}");
    assert!(rows[1..].iter().all(|row| float(row, gi_light::POSITION).abs() < 100.0), "suns come first");
    // the panels: 1 square metre of its brightness, on the side it faces, and no further than its own size near by
    let sized: Vec<&&[u32]> = rows.iter().filter(|row| float(row, gi_light::SOURCE) > 0.0).collect();
    let [panel, _, tube] = sized[..] else { panic!("{} lights have a size", sized.len()) };
    assert_eq!(panel[gi_light::KIND as usize], gi_light_kind::SPOT);
    assert_eq!([float(panel, gi_light::COS_OUTER), float(panel, gi_light::COS_INNER)], [0.0, 1.0]);
    assert!((float(panel, gi_light::SOURCE) * std::f32::consts::PI - 1.0).abs() < 1e-5);
    let records = gi::records(&lit, &frame);
    let (_, bright) = records.iter().find(|(place, _)| *place == [2.5, 3.0, 0.0]).unwrap();
    assert_eq!(three(panel, gi_light::COLOR), *bright, "a square metre of what its own surfaces are lit by");
    assert_eq!(tube[gi_light::KIND as usize], gi_light_kind::POINT);
}

/// The fog's light from everywhere is the World's probes', and a fog beside it is no worse a frame.
#[test]
fn the_fog_reads_the_worlds_probes() {
    let mut lit = gi::lit(LOW, &[WHOLE]);
    lit.world.scene.host.settings.fog_flags = fog_flags::VOLUMETRIC | fog_flags::TEMPORAL;
    let frame = gi::warm(&mut lit);
    assert_eq!(frame.order(&[WORLD, SCATTER, COLOUR]), [WORLD, SCATTER, COLOUR]);
    let volume = frame.log.region_copies[0].copy.destination.texture;
    let scatter = frame.compute(SCATTER).dispatches[0].bind_groups.iter();
    let bound = scatter.flat_map(|group| lit.world.scene.device.inner.bind_group(*group).unwrap());
    let views = bound.filter_map(|entry| match entry.resource {
        render_device::BindingResource::TextureView(view) => lit.world.scene.device.inner.view(view),
        _ => None,
    });
    assert!(views.into_iter().any(|view| view.texture == volume), "the texture the probes are copied into");
}

// --- Off -----------------------------------------------------------------------------------------------------------

/// A World whose tier has it off pays nothing: no pass, nothing made, no layer and no volume named.
#[test]
fn a_world_whose_tier_has_it_off_has_nothing_of_it() {
    let mut lit = gi::lit(MEDIUM, &[WHOLE]);
    lit.world.scene.host.settings.tier_flags = 0;
    lit.begin();
    let mut frame = lit.end();
    let ours = |label: &&str| ["lobalIllumination", "gi.", "gi/", "distance_field", "field."].iter().any(|name| label.contains(name));
    for _ in 0..12 {
        let labels = frame.log.computes.iter().map(|pass| pass.label.as_str()).chain(frame.log.passes.iter().map(|pass| pass.label.as_str()));
        let found: Vec<_> = labels.chain(Lit::made(&frame)).filter(ours).collect();
        assert_eq!(found, [""; 0], "the field has no reader either (K123)");
        frame = lit.frame();
    }
    assert_eq!((gi::layers(&lit, &frame, 1), gi::volumes(&lit, &frame, 0)), (vec![[-1; 2]], 0));
    assert!(!gi::no_lightmaps(&lit, &frame, 0));
}

/// A device that has too few bindings for the kernels lights its surfaces as one without it, and says why, once.
#[test]
fn a_device_with_too_few_storage_buffers_says_so_once() {
    let caps = render_device::Caps { texture_formats_tier1: true, ..DEFAULT_CAPS };
    let mut lit = gi::lit_on(caps, MEDIUM, &[WHOLE]);
    let mut frame = lit.end();
    for _ in 0..30 {
        frame = lit.frame();
        assert_eq!((frame.computes(WORLD).len(), frame.computes(GATHER).len(), gi::laid(&frame)), (0, 0, 0));
    }
    assert_eq!((gi::layers(&lit, &frame, 1), gi::volumes(&lit, &frame, 0)), (vec![[-1; 2]], 0));
    let results = &mut lit.world.scene.host.core.frame.results;
    let ids: Vec<u32> = errors(results).iter().map(|error| error.text_id).collect();
    let said: Vec<&str> = ids.iter().filter_map(|&id| results.refused(id)).filter(|text| text.starts_with("gi.")).collect();
    assert_eq!(said, ["gi.voxel_light is left out: it needs 9 storage buffers a stage, and the device allows 8"]);
}

// --- A steady frame ------------------------------------------------------------------------------------------------

/// Where nothing moves a frame makes and allocates nothing, and is sent its turn alone: the World's parameters and its
/// probes' turn, and each view's parameters, which hold the frame's number.
#[test]
fn a_still_frame_makes_allocates_and_uploads_nothing() {
    for (tier, schedule) in [(LOW, 4096), (MEDIUM, 8192), (HIGH, 16384)] {
        let mut lit = gi::lit(tier, &[WHOLE, INSET]);
        lit.world.scene.host.settings.fog_flags = fog_flags::VOLUMETRIC | fog_flags::TEMPORAL;
        gi::warm(&mut lit);
        (0..8).for_each(|_| drop(lit.frame()));
        let frame = lit.frame();
        for kind in [MadeKind::Pipeline, MadeKind::Buffer, MadeKind::Texture, MadeKind::BindGroup] {
            let made: Vec<_> = frame.log.made_of(kind).collect();
            assert!(made.is_empty(), "{made:?}");
        }
        let mut wanted = vec![("gi.params", 1120), ("gi.schedule", schedule)];
        wanted.extend([("gi.view", 448); 2].iter().filter(|_| tier != LOW));
        assert_eq!(sent(&lit, &frame), wanted);
        for moved in [0.0, 0.3] {
            lit.begin();
            view(&mut lit.world.scene, View::view_matrix.index(), 0, eye_at(moved));
            let world = &mut lit.world;
            world.scene.host.plan();
            let before = ALLOCATIONS.with(Cell::get);
            let status = world.scene.execute(&mut world.kinds);
            let counted = ALLOCATIONS.with(Cell::get) - before;
            assert_eq!((status, counted), (Status::Ok, 0), "moved by {moved}");
            assert!(world.scene.device.inner.log().computes.iter().any(|pass| pass.label == WORLD), "it ran");
        }
    }
}
