//! `frame_flags::LOCAL_CASTERS` (layout revision 7) through `frame::plan`, nothing stubbed: with the flag (and
//! `LIGHTS`) set, each light row's `SHADOW_*` flags and `shadow_caster_budget` reach the local face lists exactly as
//! the same words given through `casters::set_local_light` to a core switched on through the stages' own functions;
//! the latter is what `casters_local_vectors.rs` holds to the TypeScript's output. With the flag clear the columns
//! change nothing.

mod casters_host;

use casters_host::cull_host::common::{self, row};
use casters_host::cull_host::{cube, translation};
use casters_host::{capacities, Host, CASCADE, DRAWABLE, PASS};
use render_abi::tables::{light_flags, light_kind, pass_which, shadow_quality, view_flags};
use render_abi::{frame_flags, CascadeView, Drawable, Light, Pass, View};
use render_core::casters::{self, LocalFace, LocalRange};
use render_core::{frame, lights, FrameSettings, Status};

const CASTING: u16 = light_flags::LIVE | light_flags::ENABLED | light_flags::CASTS_SHADOWS;
const LIGHT: u32 = 14;
const VIEW: u32 = 7;
const LIGHT_ALL: u8 = 1;
const NO_SLOT: u32 = u32::MAX;

/// The scene's host and its frame count: the frame is begun here, with the views and passes a whole plan reads.
struct World {
    host: Host,
    flags: u32,
    frame: u32,
}

impl World {
    fn new(flags: u32) -> World {
        let mut caps = capacities(64, 4, 64, 256, 1024);
        caps.lights = 8;
        caps.views = 2;
        caps.vis_slots = 4;
        World {
            host: Host::new(caps),
            flags: frame_flags::CASTER_FEED | flags,
            frame: 0,
        }
    }

    fn put<T>(&mut self, table: u32, column: usize, at: usize, value: T) {
        // SAFETY: `cell` checked the row.
        unsafe { common::cell::<T>(&mut self.host.core, table, column, at).write(value) };
    }

    /// `frame_begin`; then the main view and the casters view, a view pass, the casters pass and a cascade pass.
    fn begin(&mut self) {
        self.frame += 1;
        let settings = FrameSettings {
            frame: self.frame,
            flags: self.flags,
            view_count: 2,
            pass_count: 3,
            cascade_count: 1,
            settle_frames: 3,
            shadow_quality: shadow_quality::HIGH,
            ..FrameSettings::default()
        };
        let host = &mut self.host;
        assert_eq!(
            frame::frame_begin(&mut host.core, &host.capacities, &settings),
            Status::Ok
        );
        self.put(VIEW, View::flags.index(), 0, view_flags::MAIN);
        self.put(VIEW, View::flags.index(), 1, view_flags::CASTERS);
        for (at, (kind, view)) in [(0u8, 0u16), (1, 1), (2, 0)].into_iter().enumerate() {
            self.put(PASS, Pass::kind.index(), at, kind);
            self.put(PASS, Pass::which.index(), at, pass_which::ALL);
            self.put(PASS, Pass::view.index(), at, view);
            self.put(PASS, Pass::layer_mask_lo.index(), at, u16::MAX);
            self.put(PASS, Pass::layer_mask_hi.index(), at, u16::MAX);
        }
        let mut planes = [0.0f32; 64];
        planes[..4].copy_from_slice(&[-1.0, 0.0, 0.0, 4.6]);
        self.put(CASCADE, CascadeView::plane_count.index(), 0, 1u8);
        self.put(CASCADE, CascadeView::planes.index(), 0, planes);
    }

    fn drawable<T>(&mut self, column: usize, handle: u32, value: T, group: &str) {
        let log_rows = self.host.capacities.log_rows;
        common::write(
            &mut self.host.core,
            DRAWABLE,
            column,
            row(handle),
            value,
            common::group(group),
            log_rows,
        );
    }

    fn light<T>(&mut self, column: usize, light: u32, value: T) {
        let log_rows = self.host.capacities.log_rows;
        common::write(
            &mut self.host.core,
            LIGHT,
            column,
            row(light),
            value,
            LIGHT_ALL,
            log_rows,
        );
    }

    /// Two lights over ten casters along x (a point light at 4.5, a spot over 3 looking down); the lights.
    fn scene(&mut self) -> [u32; 2] {
        self.begin();
        let point = self.host.light(
            light_kind::POINT,
            CASTING,
            u32::MAX,
            [4.5, 0.0, 0.0, 20.0],
            [0.0, 0.0, 1.0, 0.0],
            0.0,
        );
        let spot = self.host.light(
            light_kind::SPOT,
            CASTING,
            u32::MAX,
            [3.0, 3.0, 0.0, 6.0],
            [0.0, -1.0, 0.0, 0.0],
            1.2,
        );
        let batches = [
            self.host.plain_batch(cube(0.25)),
            self.host.plain_batch(cube(0.25)),
        ];
        for i in 0..10u32 {
            let batch = batches[i as usize / 5];
            let handle = self.host.caster(batch, translation(i as f32, 0.0, 0.0), 0);
            let rows = [row(batch) as u32; 8];
            self.drawable(Drawable::layer_mask.index(), handle, u32::MAX, "FLAGS");
            self.drawable(Drawable::vis_slot.index(), handle, NO_SLOT, "FLAGS");
            self.drawable(Drawable::sort_id.index(), handle, i + 1, "FLAGS");
            self.drawable(Drawable::level_batch.index(), handle, rows, "MESH");
            self.drawable(Drawable::caster_batch.index(), handle, rows, "MESH");
        }
        [point, spot]
    }

    fn plan(&mut self) -> Lists {
        frame::plan(&mut self.host.core);
        let out = self.host.core.frame.casters.local;
        (
            self.host.local(),
            [
                out.lights,
                out.faces_left_out,
                out.entries_left_out,
                out.ranges_left_out,
            ],
        )
    }
}

type Lists = (Vec<(LocalFace, Vec<LocalRange>, Vec<u32>)>, [u32; 4]);

/// The frames of the comparison: each light's `SHADOW_*` flags and budget, frame by frame.
const FRAMES: [[(u16, u32); 2]; 4] = [
    [(0, 0), (0, 0)],
    [(0, 3), (light_flags::SHADOW_LEFT, 0)],
    [(light_flags::SHADOW_SPLIT, 2), (0, 1)],
    [
        (light_flags::SHADOW_CLUSTERS | light_flags::SHADOW_LEFT, 0),
        (0, 0),
    ],
];

fn word(flags: u16) -> u8 {
    let mut word = 0;
    if flags & light_flags::SHADOW_SPLIT != 0 {
        word |= casters::local::SPLIT;
    }
    if flags & light_flags::SHADOW_CLUSTERS != 0 {
        word |= casters::local::CLUSTERS;
    }
    if flags & light_flags::SHADOW_LEFT != 0 {
        word |= casters::local::LEFT;
    }
    word
}

#[test]
fn set_the_columns_reach_the_face_lists_as_the_stages_own_functions_do() {
    let mut direct = World::new(0);
    lights::set_lighting(&mut direct.host.core.lights, true);
    casters::set_local_casters(&mut direct.host.core.casters, true);
    let mut layout = World::new(frame_flags::LIGHTS | frame_flags::LOCAL_CASTERS);
    let lights = direct.scene();
    assert_eq!(layout.scene(), lights);
    let (mut entries, mut cut) = (0, 0);
    for (number, words) in FRAMES.iter().enumerate() {
        if number > 0 {
            direct.begin();
            layout.begin();
        }
        for (&light, &(flags, budget)) in lights.iter().zip(words) {
            assert!(casters::set_local_light(
                &mut direct.host.core.casters,
                row(light) as u32,
                word(flags),
                budget
            ));
            layout.light(Light::flags.index(), light, CASTING | flags);
            layout.light(Light::shadow_caster_budget.index(), light, budget);
        }
        let want = direct.plan();
        assert_eq!(layout.plan(), want, "frame {number}");
        entries += want.0.iter().map(|f| f.2.len()).sum::<usize>();
        cut += want.1[2];
    }
    assert!(entries > 10, "the lights list casters ({entries})");
    assert!(cut > 0, "a budget leaves casters out");
}

#[test]
fn clear_the_columns_change_nothing() {
    // budgets written, the flag clear: no local lists
    let mut layout = World::new(frame_flags::LIGHTS);
    let lights = layout.scene();
    for &light in &lights {
        layout.light(Light::shadow_caster_budget.index(), light, 2u32);
    }
    let (faces, counts) = layout.plan();
    assert!(faces.is_empty());
    assert_eq!(counts, [0; 4]);

    // a core switched on through the stage's own function, frames without the flag: the budgets are not read
    let mut direct = World::new(frame_flags::LIGHTS);
    casters::set_local_casters(&mut direct.host.core.casters, true);
    let lights = direct.scene();
    let whole = direct.plan();
    direct.begin();
    for &light in &lights {
        direct.light(Light::shadow_caster_budget.index(), light, 2u32);
    }
    assert_eq!(direct.plan(), whole);
    assert!(whole.0.iter().any(|f| !f.2.is_empty()));
}
