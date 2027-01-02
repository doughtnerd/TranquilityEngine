//! The many lights in a frame (CM4, task D8c2; `passes/many_lights`), on the null device through the engine's own frame:
//! which lights the table holds, by name; who lights them while the kernels compile, in a view's first frames, after a
//! cut and in a view the pass does not light; the passes and where they stand, for one view and for four; each view's
//! history and what starts it again; the distance field, the fog's volume and the counts; and that a frame without it has
//! nothing of it, and a steady one makes and allocates nothing. What a surface does with the marks and the layers is
//! `render-shader/tests/many_lights_surface.rs`'.

mod fog_host;
mod gbuffer_host;
mod kinds_host;
mod many_lights_host;

use std::cell::Cell;

use fog_host::{groups, Frame, ALLOCATIONS, INSET, LEFT, PROBE_VIEW, RIGHT, SCATTER, WHOLE};
use gbuffer_host::{errors, FAR};
use kinds_host::{Scene, COLOUR, GEOMETRY};
use many_lights_host::*;
use render_abi::tables::{counters_kind, fog_flags, light_flags, light_kind, many_lights};
use render_abi::{Counters, Light, RingHeader, View, WireRecord};
use render_core::Status;
use render_device::{BindingResource, ColorLoad};
use render_null::{MadeKind, DEFAULT_CAPS};

const QUARTERS: [[f32; 4]; 4] = [[0.0, 0.0, 0.5, 0.5], [0.5, 0.0, 0.5, 0.5], [0.0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]];
/// `View.kind` of a view into a texture of its own size: of a core frame, what a mirror shows.
const TEXTURE_VIEW: u8 = 1;
/// The spot and the point light of the scene, which cast.
const SPOT: u32 = 2;
const POINT: u32 = 3;
const BEGUN: Told = Told { cut: true, frame: 0 };

// --- Which light is lit by what ------------------------------------------------------------------------------------

/// The table's lights by the one rule, said in their records. What a record says is what a surface goes by, so a light is
/// in both or in neither.
#[test]
fn a_lights_record_says_whether_the_table_holds_it_and_whether_a_map_of_its_own_shadows_it() {
    let mut lit = Lit::new(&[WHOLE]);
    let plain = lit.point(1.0) as u32;
    let spot = lit.lamp(light_kind::SPOT, [2.0, 2.0, 0.0, 6.0]) as u32;
    // one that casts where the frame has no map left for it
    let casting: Vec<u32> = (0..12).map(|x| lit.point(4.0 + x as f32) as u32).collect();
    casting.iter().for_each(|&row| lit.world.write(LIGHTS, Light::flags.index(), row as usize, PLAIN | light_flags::CASTS_SHADOWS));
    let area = lit.lamp(light_kind::AREA, [3.0, 2.0, 0.0, 0.0]) as u32;
    // of some layers alone: the pass knows no pixel's layers
    let layered = lit.point(-1.0);
    lit.world.write(LIGHTS, Light::layer_mask.index(), layered, 1u32);
    // one that is off is no light at all
    let off = lit.point(-2.0);
    lit.world.write(LIGHTS, Light::flags.index(), off, light_flags::LIVE);
    let frame = lit.warm();
    let mut wanted = vec![
        // (their maps are drawn: a surface that lights one itself reads them)
        (SPOT, true, false),
        (POINT, true, false),
        (plain, true, false),
        (spot, true, false),
        (area, true, false),
        (layered as u32, false, false),
    ];
    wanted.sort_unstable();
    let (many, marks): (Vec<_>, Vec<_>) = lit.marks(&frame).into_iter().partition(|mark| casting.contains(&mark.0));
    assert_eq!(marks, wanted);
    assert_eq!(many.len(), casting.len());
    assert!(many.iter().all(|mark| mark.1) && many.iter().any(|mark| mark.2) && many.iter().any(|mark| !mark.2), "{many:?}");
    assert_eq!(lit.table(&frame).1, 5 + casting.len() as u32, "the table has those lights and no other");
}

/// While a kernel compiles nothing is laid: the layers say of every pixel that the pass did not light it, so the loop
/// lights it by every light.
#[test]
fn until_the_kernels_are_made_the_layers_are_there_and_say_that_nothing_was_lit() {
    let mut lit = Lit::new(&[WHOLE]);
    lit.point(1.0);
    let mut frame = lit.end();
    let mut waited = 0;
    while laid(&frame) == 0 {
        assert!(lit.runs(&frame, "many_lights.shade/kernel/main").is_empty());
        let lay = frame.passes(LAY);
        assert_eq!(lay.len(), 1, "and cleared");
        assert_eq!(lay[0].color_load, [ColorLoad::Clear([0.0; 4]); 2]);
        if frame.passes(COLOUR).iter().any(|pass| !pass.draws.is_empty()) {
            assert_eq!(lit.layers(&frame, 1), [[0, 1]]);
            waited += 1;
        }
        frame = lit.frame();
    }
    assert!(waited > 0, "a surface was drawn before them");
}

/// The kernels that light a surface and the fog are asked for beside those that choose, not once a choice is made, so a
/// device compiles them at the same time.
#[test]
fn the_kernels_of_every_chain_are_asked_for_together() {
    let layouts = |frame: &Frame| -> Vec<String> {
        frame.log.made_of(MadeKind::BindGroupLayout).map(|made| made.label.clone()).collect()
    };
    let named = |kernel: &str| format!("many_lights.{kernel}/layout/bindings");
    let mut lit = Lit::new(&[WHOLE]);
    let settings = &mut lit.world.scene.host.settings;
    settings.fog_flags = fog_flags::VOLUMETRIC | fog_flags::TEMPORAL;
    let on = std::mem::replace(&mut settings.tier_flags, 0);
    let first = layouts(&lit.end());
    assert!(["sampling", "shade"].iter().all(|kernel| first.contains(&named(kernel))), "{first:?}");
    // a fog that was there before the pass was on
    (0..30).for_each(|_| drop(lit.frame()));
    lit.world.scene.host.settings.tier_flags = on;
    let frame = lit.frame();
    assert!(frame.computes(CHOOSE).is_empty() && layouts(&frame).contains(&named("volume")));
}

/// The first frame of a view, and the one after a cut, is lit by the pass as any other.
#[test]
fn a_views_first_frame_and_one_after_a_cut_are_lit() {
    let mut lit = Lit::new(&[WHOLE]);
    lit.end();
    let first = lit.until_lit();
    assert_eq!((lit.told(&first), laid(&first)), (vec![BEGUN], 1));
    lit.frame();
    // the camera jumps
    let jumped = lit.frame_with(|lit| view(&mut lit.world.scene, View::view_matrix.index(), 0, eye_at(40.0)));
    assert_eq!((lit.told(&jumped), laid(&jumped)), (vec![BEGUN], 1));
}

/// A view matrix like the scene's, `x` metres to the side.
fn eye_at(x: f32) -> [f32; 16] {
    [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, -x, -2.0, 10.0, 1.0]
}

/// What makes the second view of a frame one the pass does not light.
fn second(kind: u8) -> impl Fn(&mut Scene) {
    move |scene| {
        view(scene, View::kind.index(), 1, kind);
        view(scene, View::width.index(), 1, 64u16);
        view(scene, View::height.index(), 1, 64u16);
    }
}

/// A probe's face and a view into a texture (what a mirror shows) are lit by the loop: no kernel runs for them and nothing
/// is laid in their layers. Beside them the camera's view is lit.
#[test]
fn a_face_a_mirror_and_a_view_into_a_texture_are_lit_by_the_loop() {
    let alters: [fn(&mut Scene); 2] = [|scene| second(PROBE_VIEW)(scene), |scene| second(TEXTURE_VIEW)(scene)];
    for alter in alters {
        let mut lit = Lit::new(&[WHOLE, WHOLE]);
        lit.alter = alter;
        lit.begin();
        let frame = lit.warm();
        assert_eq!((lit.params(&frame).len(), laid(&frame)), (1, 1), "the camera's alone");
        assert_eq!(lit.layers(&frame, 2), [[0, 1]; 2], "both read the layers, of which the second's say no");
    }
}

/// Neither is a view along parallel lines, or through a lens that looks aside: the kernels do not know its rays.
#[test]
fn a_view_whose_rays_the_kernels_do_not_know_is_lit_by_the_loop() {
    let lenses: [fn(&mut Scene); 2] = [
        |scene| {
            let mut p = [0.0f32; 16];
            [p[0], p[5], p[10], p[15]] = [0.1, 0.2, 0.01, 1.0];
            view(scene, View::projection.index(), 1, p);
        },
        |scene| {
            let mut p = [0.0f32; 16];
            [p[0], p[5], p[8]] = [1.0, 1.8, 0.2];
            view(scene, View::projection.index(), 1, p);
        },
    ];
    for alter in lenses {
        let mut lit = Lit::new(&[LEFT, RIGHT]);
        lit.alter = alter;
        lit.begin();
        let frame = lit.warm();
        assert_eq!(lit.blocks(&frame), [[0, 0, 320, 360, 0, 0, FAR.to_bits()]], "the first alone");
        // one with targets of its own has layers of its own, and they are cleared: no pixel of them says that it was lit
        let mut lit = Lit::new(&[WHOLE, INSET]);
        lit.alter = alter;
        lit.begin();
        let frame = lit.warm();
        let lay = frame.passes(LAY);
        assert_eq!(lay.iter().map(|pass| pass.draws.len()).collect::<Vec<_>>(), [1, 0]);
        assert_eq!(lay[1].color_load, [ColorLoad::Clear([0.0; 4]); 2]);
    }
}

/// Four views are lit; a fifth is the loop's.
#[test]
fn a_fifth_view_is_lit_by_the_loop() {
    let fifth = [0.0, 0.0, 0.25, 0.25];
    let mut lit = Lit::new(&[QUARTERS[1], QUARTERS[2], QUARTERS[3], [0.25, 0.0, 0.25, 0.5], fifth]);
    let frame = lit.warm();
    let corners: Vec<[u32; 2]> = lit.blocks(&frame).iter().map(|block| [block[0], block[1]]).collect();
    assert_eq!(corners, [[320, 180], [0, 0], [320, 0], [160, 180]]);
}

// --- The frame -----------------------------------------------------------------------------------------------------

/// What a frame of the medium quality runs for one view of 640 by 360, in its order: after the geometry pass, before the
/// first surface that is lit.
#[test]
fn a_frame_chooses_traces_lights_and_filters_before_the_first_lit_surface() {
    let mut lit = Lit::new(&[WHOLE]);
    lit.point(1.0);
    let frame = lit.warm();
    assert_eq!(frame.turns(&[GEOMETRY, CHOOSE, LIGHT, VOLUME, LAY, COLOUR]), [GEOMETRY, CHOOSE, LIGHT, LAY, COLOUR]);
    // the depth chain's six levels, the coarse grid, the grid in four, the tiles' lists, the samples
    let over = |count: u32| [count, 1, 1];
    let chosen: Vec<_> = [3840, 960, 240, 60, 15, 4, 24, 1920, 1920, 1920, 1920, 3600, 920].map(over).into();
    assert_eq!(groups(frame.compute(CHOOSE)), chosen);
    // (in groups of 8 by 8: 40 by 23 of the 320 by 180 samples) a ray a sample, then each pixel's light and the filter's two steps
    assert_eq!(frame.groups_of(LIGHT), [920, 3600, 3600, 3600].map(over));
    assert_eq!(lit.blocks(&frame), [[0, 0, 640, 360, 0, 0, FAR.to_bits()]]);
}

/// Four views are the same two passes, each view's kernels among each other's: a pass's barriers do not grow with the
/// views. The same while they move.
#[test]
fn four_views_are_lit_in_the_passes_of_one() {
    let mut lit = Lit::new(&QUARTERS);
    lit.point(1.0);
    let steady = lit.warm();
    let moving = lit.frame_with(|lit| (0..4).for_each(|row| view(&mut lit.world.scene, View::view_matrix.index(), row, eye_at(0.1))));
    for frame in [&steady, &moving] {
        assert_eq!(frame.turns(&[GEOMETRY, CHOOSE, LIGHT, VOLUME, LAY, COLOUR]), [GEOMETRY, CHOOSE, LIGHT, LAY, COLOUR]);
        assert_eq!([CHOOSE, LIGHT].map(|label| frame.groups_of(label).len()), [13 * 4, 4 * 4]);
        let blocks = [[0, 180], [320, 180], [0, 0], [320, 0]].map(|[x, y]| [x, y, 320, 180, 0, 0, FAR.to_bits()]);
        assert_eq!(lit.blocks(frame), blocks, "one draw a view, in the shared targets");
        assert_eq!(frame.passes(LAY).len(), 1);
        assert_eq!(Lit::made(frame), [""; 0], "nothing is made");
    }
    let told = |frame| lit.told(frame);
    let next = told(&steady)[0].frame + 1;
    assert_eq!(told(&moving), [Told { cut: false, frame: next }; 4]);
}

/// An inset over the picture has targets of its own: its light is laid in them.
#[test]
fn a_view_over_another_is_lit_in_its_own_targets() {
    let mut lit = Lit::new(&[WHOLE, INSET]);
    let frame = lit.warm();
    let far = FAR.to_bits();
    let lay = frame.passes(LAY);
    assert_eq!(lay.iter().map(|pass| pass.draws.len()).collect::<Vec<_>>(), [1, 1]);
    let targets = lay.iter().map(|pass| pass.color_views[0].unwrap().texture);
    assert_ne!(targets.clone().next(), targets.last());
    assert_eq!(lit.blocks(&frame), [[0, 0, 640, 360, 0, 0, far], [0, 0, 160, 90, 0, 0, far]]);
}

/// The table's rows are written when a light changed, and only its own words.
#[test]
fn a_light_is_written_into_the_table_when_it_changed() {
    let mut lit = Lit::new(&[WHOLE]);
    let lamp = lit.point(1.0);
    let steady = lit.warm();
    let (table, count) = lit.table(&steady);
    assert_eq!((lit.written(&steady, table), count), (vec![], 3));
    let changed = lit.frame_with(|lit| lit.world.write(LIGHTS, Light::intensity.index(), lamp, 4.0f32));
    let bytes: usize = changed.writes.iter().filter(|write| write.0 == table).map(|write| write.2.len()).sum();
    assert!((4..=24 * 4).contains(&bytes), "{bytes} bytes, of a row of 96");
    let one = lit.frame_with(|lit| lit.world.write(LIGHTS, Light::flags.index(), lamp, light_flags::LIVE));
    assert_eq!(lit.table(&one).1, 2, "one that went out is in the table no more");
}

/// Each view that goes on is told how many lights went and came since the frame before, and their rows are written (K129);
/// one that begins anew is told of none, nor is any as the World's origin moves.
#[test]
fn lights_that_went_and_came_are_told_to_the_views_that_go_on() {
    use render_core::kernels::lights::layout::{params, MAX_CHANGES};
    let mut lit = Lit::new(&[LEFT, RIGHT]);
    let lamp = lit.point(1.0);
    let frame = lit.warm();
    let filter = lit.runs(&frame, "many_lights.denoise_medium_temporal/kernel/temporal")[0];
    let changes = lit.buffer(filter, 13);
    let changed = |lit: &Lit, frame: &_| -> Vec<[u32; 2]> {
        lit.params(frame).iter().map(|words| [params::GONE, params::CAME].map(|at| words[at as usize])).collect()
    };
    assert_eq!((changed(&lit, &frame), lit.written(&frame, changes)), (vec![[0; 2]; 2], vec![]));

    // one that grew stronger is another light: the one it was went
    let frame = lit.frame_with(|lit| lit.world.write(LIGHTS, Light::intensity.index(), lamp, 4.0f32));
    assert_eq!(changed(&lit, &frame), [[1, 1]; 2]);
    let held = lit.held(changes);
    let strength = |row: u32| f32::from_bits(held[row as usize * 24 + 4]);
    assert_eq!(strength(MAX_CHANGES), 4.0 * strength(0));
    let frame = lit.frame();
    assert_eq!((changed(&lit, &frame), lit.written(&frame, changes)), (vec![[0; 2]; 2], vec![]), "once");

    // one goes as a view jumps
    let frame = lit.frame_with(|lit| {
        lit.world.write(LIGHTS, Light::flags.index(), lamp, light_flags::LIVE);
        view(&mut lit.world.scene, View::view_matrix.index(), 1, eye_at(40.0));
    });
    assert_eq!(changed(&lit, &frame), [[1, 0], [0, 0]]);

    // one comes as the origin moves, and every light with it
    lit.frame();
    let frame = lit.frame_with(|lit| {
        lit.world.write(LIGHTS, Light::flags.index(), lamp, PLAIN);
        (0..2).for_each(|row| {
            view(&mut lit.world.scene, View::view_matrix.index(), row, eye_at(-1024.0));
            view(&mut lit.world.scene, View::origin_shift.index(), row, [1024.0f32, 0.0, 0.0, 0.0]);
        });
    });
    assert!(lit.told(&frame).iter().all(|told| !told.cut));
    assert_eq!(changed(&lit, &frame), [[0; 2]; 2]);
}

/// The tables the kernels read beside the lights are written once, whole: an area light's two, a row of texels after
/// the other, each number a float, then the word that says they are there.
#[test]
fn the_kernels_tables_are_written_whole_and_once() {
    use render_shader::lighting::area_tables::{DATA, HEIGHT};
    let mut lit = Lit::new(&[WHOLE]);
    let first = lit.until_lit();
    let shade = lit.runs(&first, "many_lights.shade/kernel/main")[0];
    let floats = 2 * (HEIGHT * HEIGHT * 4) as usize;
    let groups = shade.bind_groups[0];
    let tables = lit.world.scene.device.inner.bind_group(groups).expect("a group").iter().filter_map(|entry| match entry.resource {
        BindingResource::Buffer { buffer, .. } if lit.held(buffer).len() == floats + 1 => Some(buffer),
        _ => None,
    });
    let tables: Vec<_> = tables.collect();
    assert_eq!(tables.len(), 1, "the one buffer of that size");
    let held = lit.held(tables[0]);
    assert_eq!(f32::from_bits(held[floats]), 1.0);
    // (a row of the picture is one of each table)
    let side = HEIGHT as usize * 4;
    let texel = |table: usize, row: usize, at: usize| {
        let from = (row * 2 + table) * side + at;
        u16::from_le_bytes([DATA[from * 2], DATA[from * 2 + 1]])
    };
    for (table, row, at) in [(0, 0, 0), (0, 63, side - 1), (1, 0, 0), (1, 30, 7), (1, 63, side - 1), (0, 1, 2)] {
        let half = texel(table, row, at);
        let float = f32::from_bits(held[(table * HEIGHT as usize + row) * side + at]);
        assert!(half & 0x7c00 != 0 || half & 0x7fff == 0, "a whole number of the test's");
        let of_half = f32::from(half & 1023 | u16::from(half & 0x7c00 != 0) << 10) * 2.0f32.powi(i32::from(half >> 10 & 31) - 25);
        assert_eq!(float, if half >> 15 == 1 { -of_half } else { of_half }, "table {table}, row {row}, {at}");
    }
    let next = lit.frame();
    assert_eq!(lit.written(&next, tables[0]), [0u32; 0], "once");
    // (nor the noise, 16 KiB)
    let most = next.writes.iter().map(|write| write.2.len()).max();
    assert!(most < Some(16384), "{most:?} bytes in a write");
}

// --- Histories -----------------------------------------------------------------------------------------------------

/// A view goes on from its own last frame, wherever it stands among the views; every end of that is a history of its
/// own.
#[test]
fn a_history_is_a_views_own_until_a_cut_another_size_another_lens_or_another_device() {
    let mut lit = Lit::new(&[LEFT, RIGHT]);
    let frame = lit.warm();
    let at = lit.told(&frame)[0].frame;
    let on = |more: u32| Told { cut: false, frame: at + more };
    assert_eq!(lit.told(&frame), [on(0); 2]);

    // the views change places in the table and keep what they had
    lit.ids.swap(0, 1);
    lit.world.scene.host.views.swap(0, 1);
    let frame = lit.frame();
    assert_eq!(lit.told(&frame), [on(1); 2]);

    // the origin moves, and the camera with it: the eye is where it was
    let frame = lit.frame_with(|lit| {
        (0..2).for_each(|row| {
            view(&mut lit.world.scene, View::view_matrix.index(), row, eye_at(-1024.0));
            view(&mut lit.world.scene, View::origin_shift.index(), row, [1024.0f32, 0.0, 0.0, 0.0]);
        });
    });
    assert_eq!(lit.told(&frame), [on(2); 2]);
    // and what was seen is where it was: the frame before's clip space, for a place seen from this frame's origin
    let clip = |frame, at: usize| f32::from_bits(lit.params(frame)[0][render_core::kernels::lights::layout::params::PREVIOUS_CLIP as usize + at]);
    assert_eq!(clip(&frame, 12), 1024.0);
    // the origin goes back with no word of it: a jump
    assert_eq!(lit.frame_with(|_| {}).passes(LAY).len(), 1);
    let frame = lit.frame();
    let at = lit.told(&frame)[0].frame;
    assert_eq!(at, 1, "a jump begins anew");

    // one of them cuts
    let frame = lit.frame_with(|lit| view(&mut lit.world.scene, View::view_matrix.index(), 1, eye_at(40.0)));
    assert_eq!(lit.told(&frame), [Told { cut: false, frame: at + 1 }, BEGUN]);

    // another lens
    let frame = lit.frame_with(|lit| {
        let mut p = [0.0f32; 16];
        [p[0], p[5]] = [2.0, 3.0];
        view(&mut lit.world.scene, View::projection.index(), 0, p);
    });
    assert_eq!(lit.told(&frame)[0], BEGUN);

    // another size
    lit.frame();
    let frame = lit.frame();
    assert!(lit.told(&frame).iter().all(|told| !told.cut));
    lit.world.resize(800, 400);
    let frame = lit.frame();
    assert_eq!(lit.told(&frame), [BEGUN; 2]);

    // another device: every kernel is made again, and every history begins again
    lit.frame();
    lit.lose();
    let frame = lit.until_lit();
    assert!(lit.told(&frame).iter().all(|told| told.cut));
    let (table, count) = lit.table(&frame);
    assert_eq!(count, 2);
    assert_eq!(lit.held(table).len(), 2 * 24, "the new table is written whole");
    let frame = lit.frame();
    assert!(lit.told(&frame).iter().all(|told| !told.cut));
}

/// A view that leaves takes nothing of another's, and one that comes takes nothing of one that left.
#[test]
fn a_view_that_leaves_and_one_that_comes_have_nothing_of_each_others() {
    let mut lit = Lit::new(&[LEFT, RIGHT]);
    let frame = lit.warm();
    let at = lit.told(&frame)[1].frame;
    // the first leaves
    let views = std::mem::take(&mut lit.world.scene.host.views);
    lit.world.scene.host.views = vec![views.into_iter().nth(1).unwrap()];
    lit.ids = vec![2];
    let frame = lit.frame();
    assert_eq!(lit.told(&frame), [Told { cut: false, frame: at + 1 }]);
    // another comes, in its place on the canvas and in the table
    lit.world.scene.host.views = fog_host::cameras(&[LEFT, RIGHT]);
    lit.ids = vec![7, 2];
    let frame = lit.frame();
    assert_eq!(lit.told(&frame), [BEGUN, Told { cut: false, frame: at + 2 }]);
    // and the one that left comes back: it was not kept
    lit.ids = vec![1, 2];
    let frame = lit.frame();
    assert_eq!(lit.told(&frame), [BEGUN, Told { cut: false, frame: at + 3 }]);
}

// --- What it reads and who reads it --------------------------------------------------------------------------------

/// A World with a distance field sends the rays on into it; without one they end at the screen.
#[test]
fn rays_go_on_into_the_distance_field_of_a_world_that_has_one() {
    let mut lit = Lit::new(&[WHOLE]);
    let frame = lit.warm();
    let traces = |lit: &Lit, frame: &_| ["many_lights.trace/kernel/main", "many_lights.trace_field/kernel/main"].map(|name| lit.runs(frame, name).len());
    assert_eq!(traces(&lit, &frame), [1, 0]);
    let mut lit = Lit::new(&[WHOLE]);
    lit.end();
    lit.fielded();
    lit.until_lit();
    let frame = lit.frame();
    assert_eq!(traces(&lit, &frame), [0, 1]);
    assert_eq!(laid(&frame), 1);
}

/// The fog takes the volume where its own frames are blended, after it is made; it walks the lights itself where they are
/// not.
#[test]
fn a_fog_that_goes_on_from_frame_to_frame_reads_the_lights_volume() {
    for (flags, has) in [(fog_flags::VOLUMETRIC | fog_flags::TEMPORAL, true), (fog_flags::VOLUMETRIC, false)] {
        let mut lit = Lit::new(&[WHOLE]);
        lit.world.scene.host.settings.fog_flags = flags;
        lit.warm();
        for _ in 0..8 {
            lit.frame();
        }
        let frame = lit.frame();
        assert_eq!(frame.computes(VOLUME).len(), usize::from(has));
        assert_eq!(lit.blocks(&frame)[0][4] != 0, has, "a blended surface is told of it in the same layers");
        if has {
            assert_eq!(frame.turns(&[CHOOSE, LIGHT, VOLUME, LAY, SCATTER, COLOUR]), [CHOOSE, LIGHT, VOLUME, LAY, SCATTER, COLOUR]);
            let slices = lit.volume_told(&frame);
            assert!(slices > 1.0, "{slices} slices a row");
            // the volume's own light table is the surfaces'
            assert_eq!(lit.runs(&frame, "many_lights.volume/kernel/main").len(), 1);
        } else {
            assert_eq!(lit.volume_told(&frame), 0.0);
        }
    }
}

/// The main view's counts reach the host by the ring, with how many lights the table held.
#[test]
fn the_host_is_told_how_many_lights_there_were() {
    let mut lit = Lit::new(&[WHOLE]);
    lit.point(1.0);
    lit.warm();
    for _ in 0..6 {
        lit.frame();
    }
    let told = counters(&mut lit);
    assert!(!told.is_empty());
    assert!(told.iter().all(|values| values[0] == 3), "{told:?}");
}

/// The many lights' records on the results ring.
fn counters(lit: &mut Lit) -> Vec<[u32; 8]> {
    let at = render_core::results::results_ptr(&mut lit.world.scene.host.core.frame.results);
    // SAFETY: a ring starts with its header record, and its data is `capacity` bytes, `RING_DATA` after it.
    let (header, data) = unsafe {
        let header = RingHeader::decode(std::slice::from_raw_parts(at, RingHeader::STRIDE as usize)).unwrap();
        let from = at.add(render_core::results::RING_DATA as usize);
        (header, std::slice::from_raw_parts(from, header.head as usize))
    };
    assert_eq!((header.tail, header.lost), (0, 0), "nobody took any");
    let (mut at, mut out) = (0, Vec::new());
    while at < data.len() {
        let opcode = u16::from_le_bytes([data[at], data[at + 1]]);
        let kind = render_abi::FAMILY.records.iter().find(|r| r.opcode == opcode).unwrap();
        if opcode == Counters::OPCODE {
            let record = Counters::decode(&data[at..][..kind.stride as usize]).unwrap();
            if record.kind == counters_kind::MANY_LIGHTS {
                out.push(record.values);
            }
        }
        at += kind.stride as usize;
    }
    out
}

// --- Off -----------------------------------------------------------------------------------------------------------

/// Whether `label` is of the many lights.
fn ours(label: &&str) -> bool {
    label.contains("manyLights") || label.contains("many_lights")
}

/// A World whose tier has it off pays nothing: no pass, nothing made, no light marked, no layer named.
#[test]
fn a_world_whose_tier_has_it_off_has_nothing_of_it() {
    let mut lit = Lit::new(&[WHOLE]);
    lit.point(1.0);
    lit.world.scene.host.settings.many_lights = many_lights::OFF;
    lit.begin();
    let mut frame = lit.end();
    for _ in 0..12 {
        let labels = frame.log.computes.iter().map(|pass| pass.label.as_str()).chain(frame.log.passes.iter().map(|pass| pass.label.as_str()));
        assert_eq!(labels.chain(Lit::made(&frame)).filter(ours).count(), 0);
        frame = lit.frame();
    }
    assert!(lit.marks(&frame).iter().all(|mark| !mark.1 && !mark.2), "the loop's, all of them");
    assert_eq!(lit.layers(&frame, 1), [[-1; 2]]);
}

/// A device that has too few bindings for the kernels lights everything in the loop, and says why, once.
#[test]
fn a_device_with_too_few_storage_buffers_lights_everything_in_the_loop_and_says_so_once() {
    let mut lit = Lit::on(DEFAULT_CAPS, &[WHOLE]);
    lit.point(1.0);
    let mut frame = lit.end();
    for _ in 0..12 {
        frame = lit.frame();
        assert_eq!((laid(&frame), frame.computes(CHOOSE).len(), frame.computes(LIGHT).len()), (0, 0, 0));
    }
    // the layers are there, and say that the pass lit nothing
    assert_eq!((lit.layers(&frame, 1), frame.passes(LAY).len()), (vec![[0, 1]], 1));
    let results = &mut lit.world.scene.host.core.frame.results;
    let ids: Vec<u32> = errors(results).iter().map(|error| error.text_id).collect();
    let said: Vec<&str> = ids.iter().filter_map(|&id| results.refused(id)).filter(ours).collect();
    assert_eq!(said, ["many_lights.grid_coarse is left out: it needs 10 storage buffers a stage, and the device allows 8"]);
}

// --- A steady frame ------------------------------------------------------------------------------------------------

#[test]
fn a_steady_frame_makes_nothing_and_allocates_nothing() {
    let mut lit = Lit::new(&[WHOLE, INSET]);
    lit.world.scene.host.settings.fog_flags = fog_flags::VOLUMETRIC | fog_flags::TEMPORAL;
    for x in 0..40 {
        lit.point(x as f32 * 0.1);
    }
    lit.warm();
    for _ in 0..8 {
        lit.frame();
    }
    let frame = lit.frame();
    for kind in [MadeKind::Pipeline, MadeKind::Buffer, MadeKind::Texture, MadeKind::BindGroup] {
        let made: Vec<_> = frame.log.made_of(kind).collect();
        assert!(made.is_empty(), "{made:?}");
    }
    lit.begin();
    let world = &mut lit.world;
    world.scene.host.plan();
    let before = ALLOCATIONS.with(Cell::get);
    let status = world.scene.execute(&mut world.kinds);
    let counted = ALLOCATIONS.with(Cell::get) - before;
    assert_eq!((status, counted), (Status::Ok, 0));
    assert!(world.scene.device.inner.log().computes.iter().any(|pass| pass.label == VOLUME), "it lit the views");
}
