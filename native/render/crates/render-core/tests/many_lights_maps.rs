//! The many lights' rays and the virtual shadow maps (CM4, K120; `passes/many_lights`, `passes/virtual_shadows`), on the
//! null device through the engine's own frame: which kernels trace, and where the samples' request for pages stands between
//! the marking and the pages; what a light's row names; the devices, the frames and the lights that have it another way.

mod fog_host;
mod gbuffer_host;
mod kinds_host;
mod many_lights_host;

use fog_host::{Frame, SCATTER, WHOLE};
use kinds_host::{COLOUR, GEOMETRY};
use many_lights_host::*;
use render_abi::tables::{fog_flags, frame_flags, tier_flags};
use render_abi::{Light, View, VirtualShadows as Record, WireRecord};
use render_core::kernels::lights::layout::{light, light_flags, NONE, VSM_TRACE_STEPS};
use render_device::Caps;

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
            assert_eq!(frame.order(&order), order);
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
        assert_eq!((laid(&frame), frame.computes(LIGHT).len()), (1, 1), "frame {at} is lit");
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
