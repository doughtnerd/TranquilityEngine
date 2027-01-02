//! The many lights' rays and the virtual shadow maps (CM4, K120; `passes/many_lights`, `passes/virtual_shadows`), on the
//! null device through the engine's own frame: which kernels trace, and where the samples' request for pages stands between
//! the marking and the pages; what a light's row names; the devices, the frames and the lights that have it another way.

mod fog_host;
mod gbuffer_host;
mod kinds_host;
mod many_lights_host;

use std::cell::Cell;
use std::mem::offset_of;

use fog_host::{Frame, ALLOCATIONS, SCATTER, WHOLE};
use gbuffer_host::common;
use kinds_host::{CASCADE, COLOUR, GEOMETRY, POINT as OWN_POINT, SPOT as OWN_SPOT};
use many_lights_host::*;
use render_abi::tables::{fog_flags, frame_flags, light_flags as casting, light_kind, many_lights, tier_flags};
use render_abi::{Light, View, VirtualShadows as Record, WireRecord};
use render_core::passes::kinds::{BuiltIn, Kind, Kinds, Shaders, VirtualShadows};
use render_core::kernels::lights::layout::{light, light_flags, NONE, VSM_TRACE_STEPS};
use render_device::Caps;
use render_shader::context::ShadingModel;
use render_shader::fill::Contribution;
use render_shader::frame::{Code, Shader};
use render_shader::lighting::{bind, flag, pages, LightingRow};

const MARKING: &str = "virtualShadows/compute/marking";
const PAGES: &str = "virtualShadows/compute/pages";
const MASKS: &str = "virtualShadows/draw/masks";
const ASK: &str = "manyLights/ask/chain";
/// The kernels that trace, by what their rays go on into.
const TRACES: [&str; 4] = [
    "many_lights.trace/kernel/main",
    "many_lights.trace_field/kernel/main",
    "many_lights.trace_maps/kernel/main",
    "many_lights.trace_maps_field/kernel/main",
];
const REQUESTS: &str = "many_lights.vsm_requests/kernel/main";
/// The scene's spot light that casts, its row.
const SPOT: usize = 2;
const POINT: usize = 3;
const QUARTERS: [[f32; 4]; 4] = [[0.0, 0.0, 0.5, 0.5], [0.5, 0.0, 0.5, 0.5], [0.0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]];
/// The sun's levels, whose maps stand before the local lights'.
const LEVELS: u32 = 14;
/// The most frames until every pipeline is made and the lights read the pages.
const WARM: usize = 80;

/// `VIRTUAL_SHADOW_TIERS.high`.
fn maps() -> Vec<u8> {
    let record = Record {
        static_pages: 1024,
        static_pool_width: 4096,
        static_pool_height: 4096,
        composite_pages: 512,
        composite_pool_width: 2048,
        composite_pool_height: 4096,
        pages_per_frame: 256,
        mark_stride: 2,
        slots: 16,
        first_level: 2,
        last_level: 15,
        pairs: 262_144,
        ..Record::default()
    };
    let mut bytes = record.encode().to_vec();
    // (each record of a frame starts on eight bytes)
    bytes.resize(bytes.len().next_multiple_of(8), 0);
    bytes
}

/// The scene with many lights and virtual shadow maps.
fn mapped(caps: Caps, rects: &[[f32; 4]]) -> Lit {
    let mut lit = Lit::on(caps, rects);
    lit.end();
    map(&mut lit);
    lit
}

/// Gives the World virtual shadow maps, before the records it has.
fn map(lit: &mut Lit) {
    let host = &mut lit.world.scene.host;
    host.settings.flags |= frame_flags::CASTER_FEED;
    host.settings.tier_flags |= tier_flags::VIRTUAL_SHADOWS;
    host.records.splice(0..0, maps());
}

fn until(lit: &mut Lit, done: impl Fn(&Lit, &Frame) -> bool) -> Frame {
    for _ in 0..WARM {
        let frame = lit.frame();
        if done(lit, &frame) {
            return frame;
        }
    }
    panic!("{WARM} frames, and not yet");
}

/// How many kernels of each of [`TRACES`] the frame ran.
fn traces(lit: &Lit, frame: &Frame) -> [usize; 4] {
    TRACES.map(|name| lit.runs(frame, name).len())
}

/// By the rows of the light table: the first map's row that the light's row of the pass's table names, in a frame that
/// chose samples.
fn named(lit: &Lit, frame: &Frame) -> Vec<Option<u32>> {
    let (table, count) = lit.table(frame);
    let words = lit.held(table).chunks_exact(light::WORDS as usize).take(count as usize);
    words
        .map(|row| {
            let map = (row[light::VIRTUAL_MAP as usize] != NONE).then_some(row[light::VIRTUAL_MAP as usize]);
            let flags = row[light::FLAGS as usize];
            assert_eq!(flags & light_flags::VIRTUAL_MAP != 0, map.is_some(), "the flag and the row say the same");
            map
        })
        .collect()
}

fn reads(lit: &Lit, frame: &Frame) -> bool {
    !frame.computes(ASK).is_empty() && named(lit, frame).iter().any(Option::is_some)
}

#[test]
fn the_samples_ask_for_their_pages_after_they_are_chosen_and_before_the_pages_are_drawn() {
    for (rects, views) in [(&[WHOLE][..], 1), (&QUARTERS, 4)] {
        let mut lit = mapped(DESKTOP, rects);
        until(&mut lit, reads);
        let steady = until(&mut lit, |_, frame| Lit::made(frame).is_empty());
        let moving = lit.frame_with(|lit| {
            let mut eye = gbuffer_host::at_x(0.1);
            eye[14] = 3.0;
            view(&mut lit.world.scene, View::view_matrix.index(), 0, eye);
        });
        let order = [GEOMETRY, MARKING, CHOOSE, ASK, PAGES, MASKS, LIGHT, LAY, COLOUR];
        for frame in [&steady, &moving] {
            assert_eq!(frame.turns(&order), order);
            assert_eq!(traces(&lit, frame), [0, 0, views, 0]);
            // a workgroup for 64 of the pixels that choose
            let asks = lit.runs(frame, REQUESTS);
            let chosen = lit.runs(frame, "many_lights.sampling/kernel/main");
            assert_eq!(asks.iter().map(|run| run.groups).collect::<Vec<_>>(), chosen.iter().map(|run| run.groups).collect::<Vec<_>>());
            assert_eq!(asks.len(), views);
            assert_eq!(Lit::made(frame), [""; 0], "nothing is made");
        }
        // they write the mask the pages are given out by, with the rows the marking wrote
        let ask = lit.runs(&steady, REQUESTS)[0];
        let marking = &steady.compute(MARKING).dispatches[0];
        let mark = lit.world.scene.device.inner.bind_group(marking.bind_groups[0]).unwrap().to_vec();
        for binding in [6, 7] {
            let buffer = lit.buffer(ask, binding);
            let shared = mark.iter().any(|entry| matches!(entry.resource, render_device::BindingResource::Buffer { buffer: of, .. } if of == buffer));
            assert!(shared, "binding {binding} of the samples' kernel is the marking's");
        }
    }
}

/// A light's row names its maps while its shadow is read of them, and that of a light which casts none names none. The pools
/// are as wide as the tier's.
#[test]
fn a_casting_lights_row_names_its_maps() {
    let mut lit = mapped(DESKTOP, &[WHOLE]);
    lit.begin();
    lit.point(1.0);
    lit.end();
    let frame = until(&mut lit, reads);
    // the spot light's one and the point light's six stand after the sun's levels
    let rows = named(&lit, &frame);
    assert_eq!(rows[2], None, "a light without a shadow");
    let first = [rows[0].expect("the spot light's"), rows[1].expect("the point light's")];
    assert!(first.iter().all(|&row| row >= LEVELS) && (first[1] == first[0] + 1 || first[0] == first[1] + 6), "{first:?}");
    let told = lit.held(lit.buffer(lit.runs(&frame, REQUESTS)[0], 8));
    assert_eq!(told[..4], [32, 16, 0.0f32.to_bits(), VSM_TRACE_STEPS]);
    // it casts no more
    let plain = lit.frame_with(|lit| lit.world.write(LIGHTS, Light::flags.index(), SPOT, PLAIN));
    let rows = named(&lit, &plain);
    assert_eq!((rows[0], rows[1]), (None, Some(first[1])));
}

/// The rays take the pages first and the field after; ten storage buffers are enough for both.
#[test]
fn rays_read_the_pages_and_then_the_field() {
    let caps = Caps { max_storage_buffers: 10, ..DESKTOP };
    let mut lit = Lit::on(caps, &[WHOLE]);
    lit.end();
    lit.fielded();
    map(&mut lit);
    let frame = until(&mut lit, reads);
    assert_eq!(traces(&lit, &frame), [0, 0, 0, 1]);
}

/// What the rays read comes into a World that is drawn: they go on as they went until the longer kernels are made, and no
/// frame between is without the pass's light. And the same when it leaves.
#[test]
fn the_pass_lights_every_frame_while_the_kernels_of_longer_rays_are_made() {
    let mut lit = Lit::new(&[WHOLE]);
    lit.warm();
    map(&mut lit);
    let mut short = 0;
    for at in 0..WARM {
        let frame = lit.frame();
        assert_eq!((laid(&frame), !frame.computes(LIGHT).is_empty()), (1, true), "frame {at} is lit");
        match traces(&lit, &frame) {
            [1, 0, 0, 0] => short += 1,
            [0, 0, 1, 0] => break,
            other => panic!("frame {at}: {other:?}"),
        }
    }
    assert!((1..WARM).contains(&short), "{short} frames");
    until(&mut lit, reads);
    lit.world.scene.host.settings.tier_flags &= !tier_flags::VIRTUAL_SHADOWS;
    for at in 0..8 {
        let frame = lit.frame();
        assert_eq!(traces(&lit, &frame), [1, 0, 0, 0], "frame {at} goes back to the kernels it has");
        assert_eq!(laid(&frame), 1);
        assert!(named(&lit, &frame).iter().all(Option::is_none), "and names no map");
    }
}

/// The fog's froxels read the pages as the surfaces do.
#[test]
fn the_volumes_rays_read_the_pages() {
    let mut lit = mapped(DESKTOP, &[WHOLE]);
    lit.world.scene.host.settings.fog_flags = fog_flags::VOLUMETRIC | fog_flags::TEMPORAL;
    until(&mut lit, reads);
    let frame = until(&mut lit, |_, frame| !frame.computes(VOLUME).is_empty());
    assert_eq!(lit.runs(&frame, "many_lights.volume_maps/kernel/main").len(), 1);
    assert_eq!(frame.order(&[PAGES, VOLUME, SCATTER]), [PAGES, VOLUME, SCATTER]);
}

// --- Which shadow a light has, and what it changes with --------------------------------------------------------------

/// How a picture reads the shadow of a light.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Shadow {
    /// It has a map of its own.
    Own,
    /// A mask of the view's pixels holds it.
    Masked,
    /// Whatever asks looks the pages up.
    Looked,
}
use Shadow::{Looked, Masked, Own};

/// How the view of row `view` reads the shadow of the light of row `row`. Never neither way: it says so and fails.
fn shadow(lit: &Lit, frame: &Frame, view: usize, row: usize) -> Shadow {
    let group = frame.passes(COLOUR)[0].draws[0].bind_groups[3];
    let word = |binding: u32, at: usize| lit.held(lit.buffer_of(group, binding))[at];
    let of_view = view * 768 / 4;
    let counts = |at: usize| word(bind::LIGHTING, of_view + offset_of!(LightingRow, counts) / 4 + at);
    let record = (0..64).map(|at| at * 20).find(|at| word(bind::LIGHTS, at + 15) >> 8 == row as u32);
    let map = word(bind::LIGHTS, record.expect("the light's record") + 18) & 0xffff;
    assert_ne!(map, 0, "light {row} casts no shadow");
    if map & pages::PAGED == 0 {
        assert_eq!(counts(0) & flag::PAGES, 0, "the lights' own maps are bound");
        return Own;
    }
    let held = pages::LIGHTS_AT / 4 + (map & !pages::PAGED) as usize * pages::LIGHT_WORDS;
    let receivers = lit.held(buffer(lit, "vsm.receivers"));
    assert_ne!(receivers[held + 5], 0, "light {row} has maps to read");
    if receivers[held + 6] >> (8 * view) & 0xff != pages::NO_SLOT {
        return Masked;
    }
    assert_ne!(counts(0) & flag::PAGES, 0, "light {row} is in no mask, and the view cannot look its pages up");
    Looked
}

/// The buffer of that name in the last frame.
fn buffer(lit: &Lit, name: &str) -> render_device::BufferId {
    lit.world.scene.host.core.graph.buffer(name).expect("in the frame").id
}

/// [`shadow`] of each of `rows` in the first view.
fn shadows(lit: &Lit, frame: &Frame, rows: &[usize]) -> Vec<Shadow> {
    rows.iter().map(|&row| shadow(lit, frame, 0, row)).collect()
}

/// The maps of the lights' own that the frame drew into.
fn own(frame: &Frame) -> usize {
    [CASCADE, OWN_SPOT, OWN_POINT].iter().map(|label| frame.passes(label).len()).sum()
}

/// A spot light that casts, in the frame begun.
fn caster(lit: &mut Lit, x: f32) -> usize {
    let row = lit.lamp(light_kind::SPOT, [x, 4.0, 0.0, 12.0]);
    lit.world.write(LIGHTS, Light::flags.index(), row, PLAIN | casting::CASTS_SHADOWS);
    row
}

/// A World of `more` spot lights beside the scene's spot and point light, and the rows of all of them, the frame before
/// whose lights all read the pages.
fn lights(more: usize, rects: &[[f32; 4]]) -> (Lit, Vec<usize>) {
    let mut lit = mapped(DESKTOP, rects);
    let mut rows = vec![SPOT, POINT];
    lit.begin();
    rows.extend((0..more).map(|at| caster(&mut lit, at as f32 * 0.2 - 2.0)));
    lit.end();
    (lit, rows)
}

fn all_looked(lit: &Lit, frame: &Frame, rows: &[usize]) -> bool {
    lit_colour(frame) && rows.iter().all(|&row| shadow(lit, frame, 0, row) == Looked)
}

fn lit_colour(frame: &Frame) -> bool {
    frame.passes(COLOUR).first().is_some_and(|pass| !pass.draws.is_empty())
}

fn traced(more: usize, rects: &[[f32; 4]]) -> (Lit, Vec<usize>) {
    let (mut lit, rows) = lights(more, rects);
    until(&mut lit, |lit, frame| all_looked(lit, frame, &rows));
    until(&mut lit, |_, frame| Lit::made(frame).is_empty());
    (lit, rows)
}

/// The change to it: in every frame each light has a shadow, its own map until the pages of all of them are there; then no
/// map of its own is drawn, its rows name its maps and no pixel marks a page for it.
#[test]
fn every_light_of_the_table_comes_to_read_the_pages_and_its_own_map_is_drawn_no_more() {
    for (more, rects) in [(1, &[WHOLE][..]), (20, &[WHOLE]), (20, &QUARTERS)] {
        let (mut lit, rows) = lights(more, rects);
        let mut frame = lit.frame();
        let mut before = 0;
        while !(lit_colour(&frame) && all_looked(&lit, &frame, &rows)) {
            if lit_colour(&frame) {
                let now = shadows(&lit, &frame, &rows);
                assert!(!now.contains(&Looked), "all of them at once: {now:?}");
                before += 1;
            }
            assert!(before < WARM);
            frame = lit.frame();
        }
        assert!(before > 1);
        for _ in 0..6 {
            assert_eq!(own(&frame), 0);
            assert_eq!(traces(&lit, &frame), [0, 0, rects.len(), 0]);
            for view in 0..rects.len() {
                assert!(rows.iter().all(|&row| shadow(&lit, &frame, view, row) == Looked));
            }
            let named = named(&lit, &frame);
            assert!(named.iter().all(Option::is_some) && named.len() == rows.len(), "{named:?}");
            frame = lit.frame();
        }
    }
}

/// The lights keep their own maps until the device has said that no page is left to draw, of a frame in which all of them
/// had maps, however late it says it.
#[test]
fn the_change_waits_for_what_the_device_says_of_the_pages() {
    for latency in [1, 3, 6] {
        let (mut lit, rows) = lights(20, &[WHOLE]);
        lit.world.scene.device.inner.set_readback_latency(Some(latency));
        // (the rays read the maps of all of them meanwhile)
        until(&mut lit, |lit, frame| reads(lit, frame) && named(lit, frame).iter().all(Option::is_some));
        let frames = Cell::new(0);
        until(&mut lit, |lit, frame| {
            let now = shadows(lit, frame, &rows);
            frames.set(frames.get() + 1);
            assert!(frames.get() >= latency || !now.contains(&Looked), "{latency} polls: {now:?}");
            now.iter().all(|now| *now == Looked)
        });
        assert!(frames.get() >= latency);
    }
}

/// Every change that takes from a light the way its shadow was read: it has one in that very frame, and in each after.
#[test]
fn no_change_leaves_a_light_without_a_shadow_for_a_frame() {
    type Change = fn(&mut Lit);
    const FEW: usize = 2;
    const MANY: usize = 20;
    // (what, before its frame begins, in it; the shadow of the scene's spot light in that frame, and after)
    let changes: [(&str, Change, Change, [Option<Shadow>; 2]); 8] = [
        ("many lights is turned off", |lit| {
            let settings = &mut lit.world.scene.host.settings;
            settings.tier_flags &= !tier_flags::MANY_LIGHTS;
            settings.many_lights = many_lights::OFF;
        }, |_| {}, [Some(Looked), None]),
        ("the device is gone", |lit| lit.lose(), |_| {}, [None, None]),
        // (the kernels are others, and are made while the loop lights the surfaces)
        ("another quality", |lit| lit.world.scene.host.settings.many_lights = many_lights::HIGH, |_| {}, [Some(Looked), None]),
        ("the spot light leaves the table", |_| {}, |lit| lit.world.write(LIGHTS, Light::layer_mask.index(), SPOT, 1u32), [Some(Looked), Some(Masked)]),
        ("a second sun", |_| {}, |lit| {
            let sun = caster(lit, 0.0);
            lit.world.write(LIGHTS, Light::kind.index(), sun, light_kind::DIRECTIONAL);
            lit.world.write(LIGHTS, Light::flags.index(), sun, PLAIN | casting::CASTS_SHADOWS | casting::CASCADED);
        }, [None, None]),
        // (six maps each: with those there are, past the ninety-six)
        ("more lights than the maps are for", |_| {}, |lit| for at in 0..16 {
            let row = caster(lit, at as f32 * 0.1);
            lit.world.write(LIGHTS, Light::kind.index(), row, light_kind::POINT);
        }, [None, None]),
        // (the masks of a view have sixteen slots)
        ("all but one leave the table", |_| {}, |lit| {
            for row in (SPOT..26).filter(|&row| row != POINT) {
                lit.world.write(LIGHTS, Light::layer_mask.index(), row, 1u32);
            }
        }, [Some(Looked), None]),
        ("another light", |_| {}, |lit| {
            caster(lit, 1.0);
        }, [Some(Looked); 2]),
    ];
    for (what, before, within, [first, after]) in changes {
        for more in [FEW, MANY] {
            let (mut lit, rows) = traced(more, &[WHOLE]);
            before(&mut lit);
            for at in 0..12 {
                let frame = if at == 0 { lit.frame_with(within) } else { lit.frame() };
                // (each of them asserts that there is a shadow, and a way to read it)
                if !lit_colour(&frame) {
                    assert_eq!(what, "the device is gone");
                    continue;
                }
                let now = shadows(&lit, &frame, &rows);
                if at == 0 {
                    assert!(first.is_none_or(|first| now.iter().all(|now| *now == first)), "{what}, {more} more: {now:?}");
                }
                if at == 11 {
                    let back = what == "another quality" || what == "another light" || (what == "all but one leave the table" && more == FEW);
                    assert!(now.contains(&Looked) == (back || what == "the spot light leaves the table"), "{what}, {more} more: {now:?}");
                    assert!(after.is_none_or(|after| now[0] == after), "{what}, {more} more: {now:?}");
                }
            }
        }
    }
}

/// As many lights as there are rows for their maps read the pages, and another has the rows of one that went a frame before.
#[test]
fn the_maps_hold_ninety_six_rows_of_lights() {
    let mut lit = mapped(DESKTOP, &[WHOLE]);
    lit.begin();
    let mut rows = vec![SPOT, POINT];
    // a row and six, then fourteen of six and five
    for at in 0..19 {
        let row = caster(&mut lit, at as f32 * 0.2 - 2.0);
        lit.world.write(LIGHTS, Light::kind.index(), row, if at < 14 { light_kind::POINT } else { light_kind::SPOT });
        rows.push(row);
    }
    lit.end();
    until(&mut lit, |lit, frame| all_looked(lit, frame, &rows));
    let went = rows.pop().unwrap();
    let frame = lit.frame_with(|lit| lit.world.write(LIGHTS, Light::flags.index(), went, PLAIN));
    assert!(all_looked(&lit, &frame, &rows));
    let frame = lit.frame_with(|lit| rows.push(caster(lit, 1.0)));
    // (nothing has said yet that it is of the table: it has a slot of the masks for a frame)
    let now = shadows(&lit, &frame, &rows);
    assert!(!now.contains(&Own) && now.last() == Some(&Masked), "the row was free: {now:?}");
    let frame = lit.frame_with(|lit| rows.push(caster(lit, 1.2)));
    // (as many as the World without virtual maps has: there are fewer of those than of these)
    assert!(own(&frame) > 0, "none is");
}

/// A view that joins is shadowed in its first frame, before it has marked a page.
#[test]
fn a_view_that_joins_reads_the_pages_from_its_first_frame() {
    let (mut lit, rows) = traced(20, &[WHOLE]);
    lit.world.scene.host.views = fog_host::cameras(&QUARTERS);
    lit.ids = vec![1, 2, 3, 4];
    for _ in 0..8 {
        let frame = lit.frame();
        for view in 0..4 {
            assert!(rows.iter().all(|&row| shadow(&lit, &frame, view, row) == Looked), "view {view}");
        }
    }
}

/// A view the pass does not light is a picture whose pixels read the lights themselves: they have their masks and maps.
#[test]
fn a_view_the_rays_do_not_light_keeps_the_lights_their_masks() {
    for flat in [[true, false], [true, true]] {
        let (mut lit, rows) = traced(2, &QUARTERS[..2]);
        let mut flatten = |lit: &mut Lit| {
            let mut projection = [0.0f32; 16];
            [projection[0], projection[5], projection[10], projection[15]] = [0.1, 0.1, 0.01, 1.0];
            for row in (0..2).filter(|&row| flat[row]) {
                view(&mut lit.world.scene, View::projection.index(), row, projection);
            }
        };
        for at in 0..8 {
            let frame = lit.frame_with(&mut flatten);
            assert_eq!(laid(&frame), flat.iter().filter(|flat| !**flat).count(), "the other is lit still");
            for view in 0..2 {
                let want = if at == 0 { Looked } else { Masked };
                assert!(rows.iter().all(|&row| shadow(&lit, &frame, view, row) == want), "frame {at}, view {view}");
            }
        }
    }
}

/// A steady frame of it makes nothing, sends the pages' parameters and allocates nothing.
#[test]
fn a_steady_frame_makes_nothing_and_allocates_nothing() {
    for rects in [&[WHOLE][..], &QUARTERS] {
        let (mut lit, rows) = traced(20, rects);
        lit.world.scene.host.settings.fog_flags = fog_flags::VOLUMETRIC | fog_flags::TEMPORAL;
        until(&mut lit, |_, frame| !frame.computes(VOLUME).is_empty() && Lit::made(frame).is_empty());
        let frame = lit.frame();
        assert!(all_looked(&lit, &frame, &rows) && Lit::made(&frame).is_empty());
        lit.begin();
        let world = &mut lit.world;
        world.scene.host.plan();
        let mut kinds = VirtualShadows::paged(&mut world.kinds);
        let before = ALLOCATIONS.with(Cell::get);
        let status = world.scene.execute(&mut kinds);
        let counted = ALLOCATIONS.with(Cell::get) - before;
        assert_eq!((status, counted), (render_core::Status::Ok, 0));
    }
}

// --- Surfaces with lobes of their own --------------------------------------------------------------------------------

/// A registered shader that shapes the light, and the kind that holds it. It draws nothing.
const COAT: u32 = 0x636f_6174;
static COATS: [Code<'static>; 1] =
    [Code::new(Contribution::new("coat", "directSpecular", "    totals.specular = totals.specular * 1.0;\n", &["specular"]))];
static SHADERS: [Shader<'static>; 1] =
    [Shader { id: COAT, name: "shaders/coat", model: ShadingModel::Default, keywords: &[], code: &COATS }];

#[derive(Default)]
struct Registered;

impl Kind for Registered {
    const NAME: &'static str = "registered";

    fn shaders(&self) -> Option<Shaders<'_>> {
        Some(Shaders { shaders: &SHADERS, features: &[], plugins: &[] })
    }
}

type Table = render_core::kinds![Registered; BuiltIn];

/// The rays light no surface whose shader shapes the light: while one is drawn the lights have the masks' slots, as many as
/// there are, and the others are looked up. Without it they have none.
#[test]
fn a_surface_with_lobes_of_its_own_gives_the_lights_the_masks() {
    let mut lit = mapped(DESKTOP, &[WHOLE]);
    let mut table = Box::<Table>::default();
    assert!(table.reserve(&lit.world.scene.host.capacities));
    let mut frame = |lit: &mut Lit, change: &mut dyn FnMut(&mut Lit)| {
        lit.begin();
        change(lit);
        lit.end_with(|scene, _| scene.end(&mut VirtualShadows::paged(&mut *table)))
    };
    let mut rows = vec![SPOT, POINT];
    frame(&mut lit, &mut |lit| rows.extend((0..18).map(|at| caster(lit, at as f32 * 0.2 - 2.0))));
    let masked = |lit: &Lit, drawn: &Frame| shadows(lit, drawn, &rows).iter().filter(|now| **now == Masked).count();
    let mut settle = |lit: &mut Lit, want: usize, mut change: Option<&mut dyn FnMut(&mut Lit)>| {
        for _ in 0..WARM {
            let drawn = frame(lit, &mut |lit| if let Some(change) = change.take() { change(lit) });
            let all_paged = lit_colour(&drawn) && !shadows(lit, &drawn, &rows).contains(&Own);
            if all_paged && own(&drawn) == 0 && masked(lit, &drawn) == want {
                return;
            }
        }
        panic!("{WARM} frames, and not {want} in the masks");
    };
    settle(&mut lit, 0, None);
    let material = common::row(lit.world.scene.made.material_handle);
    settle(&mut lit, 16, Some(&mut |lit| lit.world.scene.material_shader(material, COAT, [0; 2], 0)));
    settle(&mut lit, 0, Some(&mut |lit| lit.world.scene.material_shader(material, 0, [0; 2], 0)));
}
