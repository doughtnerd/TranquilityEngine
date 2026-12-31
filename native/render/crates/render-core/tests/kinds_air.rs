//! What the World's air lays over a frame (CM4, task D12b), on the null device through the engine's own frame: the fog
//! over the opaque surfaces and the sky (`passes/fog`). Its shader is `render-shader/tests/fog_over.rs`'.

mod fog_host;
mod gbuffer_host;
mod kinds_host;

use std::cell::Cell;
use std::mem::offset_of;

use fog_host::{Frame, World, ALLOCATIONS, INSET, LEFT, PROBE_VIEW, RIGHT, WALK, WARM, WHOLE};
use gbuffer_host::{common, VIEWS as VIEW_ROWS};
use kinds_host::{Scene, COLOUR};
use render_abi::tables::{fog_flags, fog_mode, pass_name};
use render_abi::View;
use render_core::Status;
use render_null::{MadeKind, PassRecord};
use render_shader::fog::OVER_BYTES;
use render_shader::lighting::{bind, flag, LightingRow};

const FOG: &str = "fogOver/draw/scene";
const TONEMAP: &str = "tonemap/draw/finish";

/// A foggy World whose fog is `flags` of `fog_flags` and the distance fog `mode`.
fn fogged(rects: &[[f32; 4]], mode: u8, flags: u8) -> World {
    let mut world = World::foggy(rects);
    let settings = &mut world.scene.host.settings;
    settings.fog_mode = mode;
    settings.fog_flags = flags;
    settings.fog_distance = [10.0, 60.0, 0.02, 0.5];
    world
}

/// The frame begun has its views clear to a colour of their own.
fn cleared(scene: &mut Scene) {
    for row in 0..scene.host.views.len() {
        // SAFETY: `cell` checks the row; the column is written with its own cell type.
        unsafe { common::cell::<[f32; 4]>(&mut scene.host.core, VIEW_ROWS, View::clear.index(), row).write([0.2, 0.3, 0.4, 1.0]) };
    }
}

/// Frames until the fog is over the picture.
fn until_over(world: &mut World) -> Frame {
    for _ in 0..WARM {
        let frame = world.frame();
        if !frame.passes(FOG).is_empty() {
            return frame;
        }
    }
    panic!("{WARM} frames, and no fog over them");
}

/// What `pass` was told of the frame's fogged view `at`: its block, and its row of the lighting.
fn told(world: &World, frame: &Frame, pass: &PassRecord, at: usize) -> (Vec<u32>, Vec<u32>) {
    let groups = pass.draws[0].bind_groups;
    let part = |group, binding, bytes: usize| {
        let from = at * bytes.next_multiple_of(256) / 4;
        world.words(frame, group, binding)[from..from + bytes / 4].to_vec()
    };
    (part(groups[0], 0, OVER_BYTES), part(groups[3], bind::LIGHTING, size_of::<LightingRow>()))
}

fn floats(words: &[u32]) -> Vec<f32> {
    words.iter().map(|word| f32::from_bits(*word)).collect()
}

#[test]
fn a_world_without_fog_has_no_pass_of_it() {
    let mut world = fogged(&[WHOLE], fog_mode::NONE, 0);
    world.end();
    for _ in 0..WARM {
        let frame = world.frame();
        assert!(frame.passes(FOG).is_empty());
        assert!(frame.log.made.iter().all(|made| !made.label.starts_with("fogOver")), "{:?}", frame.log.made);
    }
}

/// Every fog there is, each alone, is laid by the one pass.
#[test]
fn each_fog_alone_is_laid_over_the_lit_picture_before_the_tone_map() {
    let fogs: [(u8, u8, bool); 5] = [
        (fog_mode::LINEAR, 0, false),
        (fog_mode::NONE, fog_flags::HEIGHT, false),
        (fog_mode::NONE, fog_flags::AFFECTS_SKYBOX, false),
        (fog_mode::NONE, fog_flags::VOLUMETRIC, false),
        (fog_mode::NONE, 0, true),
    ];
    for (mode, flags, volume) in fogs {
        let mut world = fogged(&[WHOLE], mode, flags);
        if volume {
            world.volume(0.0, 1.0);
        }
        world.end();
        until_over(&mut world);
        let frame = world.frame();
        assert_eq!(frame.order(&[COLOUR, FOG, TONEMAP]), [COLOUR, FOG, TONEMAP], "{mode} {flags} {volume}");
        let fog = frame.passes(FOG)[0];
        let colour = frame.passes(COLOUR)[0];
        assert_eq!(fog.color, colour.color, "it is drawn on what the colour pass lit");
        assert_eq!(fog.draws.len(), 1);
        // the lights are the surfaces' own
        assert_eq!(world.bound(fog.draws[0].bind_groups[3], bind::SKY_CUBE), world.bound(colour.draws[0].bind_groups[3], bind::SKY_CUBE));
        assert_eq!(fog.timestamp.map(|tag| tag & 0xFF), Some(pass_name::FOG));
    }
}

#[test]
fn a_view_is_told_how_it_sees_and_what_its_fog_is() {
    let mut world = fogged(&[LEFT, RIGHT], fog_mode::EXPONENTIAL, fog_flags::HEIGHT | fog_flags::LIT);
    world.scene.host.settings.volumetric_fog[1] = 0.4;
    world.end();
    until_over(&mut world);
    world.scene.begin();
    world.volume(0.0, 0.7);
    cleared(&mut world.scene);
    let frame = world.end();
    let fog = frame.passes(FOG)[0];
    assert_eq!(fog.draws.len(), 2);
    let sent: Vec<_> = (0..2).map(|at| told(&world, &frame, fog, at)).collect();
    for (at, (view, row)) in sent.iter().enumerate() {
        let lens: [f32; 16] = common::read(&mut world.scene.host.core, VIEW_ROWS, View::projection.index(), at);
        let seen: [f32; 16] = common::read(&mut world.scene.host.core, VIEW_ROWS, View::view_matrix.index(), at);
        assert_eq!(floats(&view[..16]), seen);
        // the pixels at the view's edges are at the lens's
        let place = floats(&view[36..40]);
        for (pixel, clip) in [(320.0 * at as f32, -1.0), (320.0 * (at + 1) as f32, 1.0)] {
            assert!(((pixel * place[0] + place[2]) * lens[0] + lens[8] - clip).abs() < 1e-4, "view {at}");
        }
        assert_eq!(floats(&view[40..43]), [lens[10], lens[14], 1.0], "and it has a background to cover");
        let of = |field: usize, count: usize| floats(&row[field / 4..field / 4 + count]);
        let flags = row[offset_of!(LightingRow, counts) / 4];
        assert_eq!(flags & (flag::FOG_DISTANCE | flag::FOG_HEIGHT), flag::FOG_DISTANCE | flag::FOG_HEIGHT);
        let light = of(offset_of!(LightingRow, fog_light), 4);
        assert_eq!([light[0], light[1], light[3]], [1.0, 0.4, 1.0], "lit, forward, one volume");
        assert_eq!(of(offset_of!(LightingRow, rect), 4)[0], 320.0 * at as f32);
        // the volume's record
        let records = world.words(&frame, fog.draws[at].bind_groups[3], bind::CAPTURES);
        let first = light[2] as usize * 4;
        let record = floats(&records[first..first + 20]);
        assert_eq!(record[..12], [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
        assert_eq!([record[12], record[14], record[15], record[16]], [1.0, 0.0, 0.7, 0.25]);
    }
}

#[test]
fn a_view_with_targets_of_its_own_is_fogged_in_them() {
    let mut world = fogged(&[WHOLE, INSET], fog_mode::LINEAR, 0);
    world.end();
    until_over(&mut world);
    let frame = world.frame();
    let (fogs, colours) = (frame.passes(FOG), frame.passes(COLOUR));
    assert_eq!([fogs.len(), colours.len()], [2; 2]);
    for (fog, colour) in fogs.iter().zip(&colours) {
        assert_eq!(fog.color, colour.color);
        assert_eq!(fog.draws.len(), 1);
    }
    assert_ne!(fogs[0].color, fogs[1].color);
}

/// What a view leaves clear stays so: a face of a probe shows the World alone, a view over an editor's backdrop too.
#[test]
fn a_view_with_nothing_behind_its_world_has_no_fog_there() {
    let mut world = fogged(&[WHOLE, WHOLE], fog_mode::LINEAR, fog_flags::AFFECTS_SKYBOX);
    let face = |scene: &mut Scene| {
        cleared(scene);
        let core = &mut scene.host.core;
        // SAFETY: the frame is begun, and the view table has two rows.
        unsafe {
            common::cell::<u8>(core, VIEW_ROWS, View::kind.index(), 1).write(PROBE_VIEW);
            common::cell::<u16>(core, VIEW_ROWS, View::width.index(), 1).write(64);
            common::cell::<u16>(core, VIEW_ROWS, View::height.index(), 1).write(64);
            common::cell::<[f32; 4]>(core, VIEW_ROWS, View::clear.index(), 1).write([0.0; 4]);
        }
    };
    face(&mut world.scene);
    world.end();
    let frame = (0..WARM)
        .map(|_| world.frame_with(face))
        .find(|frame| !frame.passes(FOG).is_empty())
        .expect("the fog");
    let covers = [0, 1].map(|at| f32::from_bits(told(&world, &frame, frame.passes(FOG)[0], at).0[42]));
    assert_eq!(covers, [1.0, 0.0]);

    let mut world = fogged(&[WHOLE], fog_mode::LINEAR, fog_flags::AFFECTS_SKYBOX);
    world.end();
    until_over(&mut world);
    let over_a_backdrop = world.frame_with(|scene| {
        cleared(scene);
        // SAFETY: as above.
        unsafe { common::cell::<[f32; 4]>(&mut scene.host.core, VIEW_ROWS, View::backdrop.index(), 0).write([0.1, 0.1, 0.1, 1.0]) };
    });
    assert_eq!(f32::from_bits(told(&world, &over_a_backdrop, over_a_backdrop.passes(FOG)[0], 0).0[42]), 0.0);
}

/// Each of an orthographic view's ways through the air begins at the plane of its camera.
#[test]
fn an_orthographic_view_says_so_to_its_fog() {
    let mut world = fogged(&[WHOLE], fog_mode::NONE, fog_flags::HEIGHT);
    world.end();
    until_over(&mut world);
    let mut said = |flat: bool| {
        let frame = world.frame_with(|scene| {
            cleared(scene);
            let ends = if flat { [0.0, 1.0] } else { [1.0, 0.0] };
            let mut lens = [0.1f32, 0.0, 0.0, 0.0, 0.0, 0.2, 0.0, 0.0, 0.0, 0.0, 0.01, 0.0, 0.0, 0.0, -0.001, 0.0];
            [lens[11], lens[15]] = ends;
            // SAFETY: as above.
            unsafe { common::cell::<[f32; 16]>(&mut scene.host.core, VIEW_ROWS, View::projection.index(), 0).write(lens) };
        });
        let (view, row) = told(&world, &frame, frame.passes(FOG)[0], 0);
        [view[35], row[offset_of!(LightingRow, height_fog) / 4 + 3]].map(f32::from_bits)
    };
    assert_eq!([said(true), said(false)], [[1.0; 2], [0.0; 2]]);
}

#[test]
fn a_steady_frame_of_air_makes_nothing_and_allocates_nothing() {
    let all = fog_flags::HEIGHT | fog_flags::VOLUMETRIC | fog_flags::TEMPORAL | fog_flags::LIT;
    let mut world = fogged(&[LEFT, RIGHT, INSET], fog_mode::EXPONENTIAL, all);
    for at in 0..10 {
        world.volume(at as f32 * 0.5 - 2.0, 0.5);
    }
    world.warm();
    until_over(&mut world);
    for _ in 0..4 {
        world.frame();
    }
    let frame = world.frame();
    for kind in [MadeKind::Pipeline, MadeKind::Buffer, MadeKind::Texture, MadeKind::BindGroup] {
        let made: Vec<_> = frame.log.made_of(kind).collect();
        assert!(made.is_empty(), "{made:?}");
    }
    world.scene.begin();
    world.scene.host.plan();
    let before = ALLOCATIONS.with(Cell::get);
    let status = world.scene.execute(&mut world.kinds);
    let counted = ALLOCATIONS.with(Cell::get) - before;
    assert_eq!((status, counted), (Status::Ok, 0));
    let log = world.scene.device.inner.log();
    assert!(log.passes.iter().any(|pass| pass.label == FOG) && log.computes.iter().any(|pass| pass.label == WALK));
}
