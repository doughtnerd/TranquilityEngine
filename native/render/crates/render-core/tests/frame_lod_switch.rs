//! `frame_flags::LOD_SELECT` (layout revision 7) through `frame`: a core given its LOD inputs in the layout (the tier
//! in `FrameSettings`, the groups in table 19, the views in tables 7 and 20) selects exactly what a core given the
//! same inputs through the stage's own functions selects, frame after frame; the latter is what `lod_vectors.rs` holds
//! to the TypeScript's vectors. With the flag clear the layout's LOD inputs change nothing, and a stage turned on
//! through its own switch stays on (the switch is edge-triggered).

mod lod_host;

use lod_host::common;
use lod_host::{camera, capacities, group, Host, Seen, VIEW};
use render_abi::tables::{lod_group_flags, tier_flags, view_flags};
use render_abi::{frame_flags, LodGroup as Row, View, ViewParams};
use render_core::lod::{self, LevelSource, LodGroup, LodTier, LodView, NO_PARENT};
use render_core::{frame, scene, FrameSettings, Status};

const LOD_GROUP: u32 = 19;
const VIEW_PARAMS: u32 = 20;
/// Table 19's one dirty group, `ALL`.
const ALL: u8 = 1;

const TIER: LodTier = LodTier {
    lod_bias: 1.25,
    first_level: 0,
    shadow_distance: 40.0,
    crossfade: true,
};

/// The frame's views: key, casters, the stage's input.
fn views(number: u32) -> Vec<(u32, bool, LodView)> {
    let z = -2.0 - 3.0 * f64::from(number);
    vec![
        (11, true, camera([0.5, 0.0, z])),
        (
            12,
            false,
            LodView {
                orthographic: true,
                ortho_half_height: 6.0 + f64::from(number),
                persistent: false,
                level_offset: 1,
                ..camera([0.0, 1.0, z * 0.5])
            },
        ),
        (
            13,
            false,
            LodView {
                parent: 0,
                preview_group: 2,
                preview_level: 1,
                ..camera([0.0, 0.0, 0.0])
            },
        ),
    ]
}

fn groups() -> Vec<LodGroup> {
    let mut fading = group([0.0, 0.0, 4.0], 1.0, 2.0, &[0.5, 0.25, 0.1]);
    fading.fade_duration = 0.25;
    let mut forced = group([2.0, 0.0, 8.0], 1.5, 3.0, &[0.3, 0.05]);
    forced.force_level = 1;
    vec![
        fading,
        group([-3.0, 1.0, 12.0], 2.0, 4.0, &[0.4, 0.2, 0.1, 0.05]),
        forced,
        group([1.0, -1.0, 20.0], 0.5, 1.0, &[0.6]),
    ]
}

/// The layout's host: the inputs go into the tables and `FrameSettings`, never to the stage.
struct Layout {
    host: Host,
    groups: Vec<u32>,
}

impl Layout {
    fn begin(&mut self, number: u32, views: u16, flags: u32) {
        let settings = FrameSettings {
            frame: number,
            flags,
            view_count: views,
            // the crossfades' clock (layout revision 14: `time`, the game's, is not read by the LOD stage)
            fade_time: f64::from(number) * 0.1,
            lod_bias: TIER.lod_bias,
            lod_first_level: TIER.first_level,
            shadow_distance: TIER.shadow_distance,
            tier_flags: tier_flags::LOD_CROSSFADE,
            ..FrameSettings::default()
        };
        let host = &mut self.host;
        assert_eq!(
            frame::frame_begin(&mut host.core, &host.capacities, &settings),
            Status::Ok
        );
    }

    fn write<T>(&mut self, column: usize, row: u32, value: T) {
        let log_rows = self.host.capacities.log_rows;
        common::write(
            &mut self.host.core,
            LOD_GROUP,
            column,
            row as usize,
            value,
            ALL,
            log_rows,
        );
    }

    /// A new row of table 19 holding `g`; its row.
    fn add_group(&mut self, g: &LodGroup) -> u32 {
        let handle = scene::try_alloc(&mut self.host.core.scene, LOD_GROUP);
        assert_ne!(handle, 0);
        self.groups.push(handle);
        let row = common::row(handle) as u32;
        self.set_group(row, g);
        row
    }

    fn set_group(&mut self, row: u32, g: &LodGroup) {
        self.write(Row::flags.index(), row, lod_group_flags::LIVE);
        self.write(Row::sphere.index(), row, g.sphere);
        self.write(Row::size.index(), row, g.size);
        self.write(Row::heights.index(), row, g.heights);
        self.write(Row::count.index(), row, g.count);
        self.write(Row::force_level.index(), row, g.force_level);
        self.write(Row::fade_duration.index(), row, g.fade_duration);
    }

    fn view(&mut self, v: usize, key: u32, casters: bool, input: LodView) {
        let mut flags = if casters { view_flags::CASTERS } else { 0 };
        if input.orthographic {
            flags |= view_flags::ORTHOGRAPHIC;
        }
        if !input.persistent {
            flags |= view_flags::TRANSIENT;
        }
        let parent = if input.parent == NO_PARENT {
            0
        } else {
            input.parent + 1
        };
        let core = &mut self.host.core;
        // SAFETY (each write): `cell` checked the row.
        unsafe {
            common::cell::<u32>(core, VIEW, View::key_hash.index(), v).write(key);
            common::cell::<u16>(core, VIEW, View::flags.index(), v).write(flags);
            common::cell::<[f64; 3]>(core, VIEW_PARAMS, ViewParams::eye.index(), v)
                .write(input.position);
            common::cell::<f64>(core, VIEW_PARAMS, ViewParams::fov_y.index(), v).write(input.fov_y);
            common::cell::<f64>(core, VIEW_PARAMS, ViewParams::ortho_half_height.index(), v)
                .write(input.ortho_half_height);
            common::cell::<u8>(core, VIEW_PARAMS, ViewParams::level_offset.index(), v)
                .write(input.level_offset);
            common::cell::<u8>(core, VIEW_PARAMS, ViewParams::lod_parent.index(), v).write(parent);
            common::cell::<u32>(core, VIEW_PARAMS, ViewParams::preview_group.index(), v)
                .write(input.preview_group);
            common::cell::<i16>(core, VIEW_PARAMS, ViewParams::preview_level.index(), v)
                .write(input.preview_level);
        }
    }
}

fn caps() -> render_core::Capacities {
    let mut caps = capacities(10, 3);
    caps.lod_groups = 8;
    caps
}

/// What `LodOut` holds for every drawable in every view, and its counts.
fn seen(host: &Host, handles: &[u32]) -> (LevelSource, [u32; 5], Vec<Seen>) {
    let out = host.core.frame.lod;
    let all = (0..out.views)
        .flat_map(|v| handles.iter().map(move |&h| (v, h)))
        .map(|(v, h)| host.seen(v, h))
        .collect();
    (
        out.source,
        [out.views, out.rows, out.words, out.lod_culled, out.fades],
        all,
    )
}

#[test]
fn set_the_core_selects_what_the_stage_given_the_same_inputs_directly_selects() {
    let mut direct = Host::new(caps(), true);
    direct.tier(TIER);
    let mut layout = Layout {
        host: Host::new(caps(), false),
        groups: Vec::new(),
    };
    let groups = groups();
    let (mut handles, mut changed) = (Vec::new(), 0);
    for number in 1..=8u32 {
        let views = views(number);
        direct.begin(number, views.len() as u16, f64::from(number) * 0.1);
        layout.begin(number, views.len() as u16, frame_flags::LOD_SELECT);
        if number == 1 {
            for g in &groups {
                let row = layout.add_group(g);
                direct.group(row, *g);
            }
            for i in 0..10u32 {
                let (g, casts) = (i % 5, i % 3 == 0);
                let a = direct.drawable(g, casts);
                let b = layout.host.drawable(g, casts);
                assert_eq!(a, b);
                handles.push(a);
            }
        }
        if number == 4 {
            // a group edited
            let mut g = groups[1];
            g.heights[0] = 0.15;
            direct.group(2, g);
            layout.set_group(2, &g);
        }
        if number == 6 {
            // a group freed: its state is forgotten in every view
            direct.forget(4);
            scene::free(&mut layout.host.core.scene, LOD_GROUP, layout.groups[3]);
        }
        for (v, &(key, casters, input)) in views.iter().enumerate() {
            direct.view(v, key, casters, input);
            layout.view(v, key, casters, input);
        }
        direct.plan();
        layout.host.plan();
        let want = seen(&direct, &handles);
        assert_eq!(want.0, LevelSource::Core);
        assert_eq!(seen(&layout.host, &handles), want, "frame {number}");
        changed += want.2.iter().filter(|s| s.changed || s.fading).count();
    }
    assert!(
        changed > 10,
        "the scene changes levels and fades ({changed})"
    );
}

#[test]
fn clear_the_layouts_inputs_change_nothing_and_the_stages_own_switch_holds() {
    let groups = groups();
    // the layout's inputs written, the flag clear: the host's levels, as without them
    let mut layout = Layout {
        host: Host::new(caps(), false),
        groups: Vec::new(),
    };
    layout.begin(1, 1, 0);
    for g in &groups {
        layout.add_group(g);
    }
    let h = layout.host.drawable(1, true);
    let (key, casters, input) = views(1)[0];
    layout.view(0, key, casters, input);
    layout.host.plan();
    let out = layout.host.core.frame.lod;
    assert_eq!((out.source, out.views, out.rows), (LevelSource::Host, 0, 0));

    // set, then clear again: the core stops selecting
    layout.begin(2, 1, frame_flags::LOD_SELECT);
    layout.view(0, key, casters, input);
    layout.host.plan();
    assert_eq!(layout.host.core.frame.lod.source, LevelSource::Core);
    layout.begin(3, 1, 0);
    layout.host.plan();
    assert_eq!(layout.host.core.frame.lod.source, LevelSource::Host);

    // a stage turned on through its own switch, frames without the flag: it selects as it did before revision 7
    let mut direct = Host::new(caps(), true);
    direct.begin(1, 1, 0.1);
    direct.group(1, groups[0]);
    let d = direct.drawable(1, true);
    direct.view(0, key, casters, input);
    direct.plan();
    assert_eq!(direct.core.frame.lod.source, LevelSource::Core);
    assert_eq!(lod::NO_LEVEL, 255);
    let _ = (h, d);
}
