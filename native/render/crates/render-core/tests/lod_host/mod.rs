//! A host for the LOD stage's tests: it reserves a frame, writes drawable and view rows the way the TypeScript writer
//! does (in place through `table_column_ptr`, with the dirty bit and the log), gives the stage its LOD inputs through
//! the functions the exports will call, runs `plan`, and reads `LodOut` back. Nothing here reaches inside the core.

#![allow(dead_code)]

#[path = "../common/mod.rs"]
pub mod common;

use render_abi::tables::view_flags;
use render_abi::{drawable_flags, Drawable, View};
use render_core::lod::{self, LodGroup, LodTier, LodView};
use render_core::{frame, scene, Capacities, Core, FrameSettings, Status};

pub const DRAWABLE: u32 = 1;
pub const VIEW: u32 = 7;

/// A drawable that is drawn: `live` and `visible`.
pub const DRAWN: u16 = drawable_flags::LIVE | drawable_flags::VISIBLE;

/// Capacities for `drawables` objects (and as many groups) and `views` views.
pub fn capacities(drawables: u32, views: u32) -> Capacities {
    Capacities {
        drawables: drawables + 1,
        // as many groups as drawables
        lod_groups: drawables + 1,
        views,
        log_rows: drawables + 1,
        ..Capacities::default()
    }
}

pub struct Host {
    pub core: Core,
    pub capacities: Capacities,
}

/// One drawable's values in one view, as `LodOut` holds them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Seen {
    pub level: u8,
    pub fade_level: u8,
    pub fade_bits: u32,
    pub caster: u8,
    pub fading: bool,
    pub changed: bool,
}

impl Host {
    /// A core that selects (`select`) or leaves the levels to the host.
    pub fn new(capacities: Capacities, select: bool) -> Host {
        let mut core = common::core();
        lod::set_selecting(&mut core.lod, select);
        Host { core, capacities }
    }

    /// `frame_begin` for frame `number` with `views` views at fade clock `fade`, the game's clock standing at 0.
    pub fn begin(&mut self, number: u32, views: u16, fade: f64) {
        self.begin_at(number, views, 0.0, fade);
    }

    /// `frame_begin` for frame `number` with `views` views, the game's clock at `time` and the fade clock at `fade`.
    pub fn begin_at(&mut self, number: u32, views: u16, time: f64, fade: f64) {
        let settings = FrameSettings {
            frame: number,
            view_count: views,
            time,
            fade_time: fade,
            ..FrameSettings::default()
        };
        assert_eq!(
            frame::frame_begin(&mut self.core, &self.capacities, &settings),
            Status::Ok
        );
    }

    pub fn plan(&mut self) {
        frame::plan(&mut self.core);
    }

    fn write<T>(&mut self, column: usize, handle: u32, value: T, group: &str) {
        let log_rows = self.capacities.log_rows;
        common::write(
            &mut self.core,
            DRAWABLE,
            column,
            common::row(handle),
            value,
            common::group(group),
            log_rows,
        );
    }

    /// A new drawn drawable of LOD group row `group` (0: none) that casts or not.
    pub fn drawable(&mut self, group: u32, casts: bool) -> u32 {
        let handle = scene::try_alloc(&mut self.core.scene, DRAWABLE);
        assert_ne!(handle, 0, "no drawable row left");
        self.set_flags(
            handle,
            DRAWN
                | if casts {
                    drawable_flags::CAST_SHADOW
                } else {
                    0
                },
        );
        self.set_group(handle, group);
        handle
    }

    pub fn set_flags(&mut self, handle: u32, flags: u16) {
        self.write(Drawable::flags.index(), handle, flags, "FLAGS");
    }

    pub fn set_group(&mut self, handle: u32, group: u32) {
        self.write(Drawable::lod_group.index(), handle, group, "MESH");
    }

    pub fn free(&mut self, handle: u32) {
        scene::free(&mut self.core.scene, DRAWABLE, handle);
    }

    /// View row `view`: its key, whether it carries casters, and its LOD input.
    pub fn view(&mut self, view: usize, key: u32, casters: bool, input: LodView) {
        let core = &mut self.core;
        let flags = if casters { view_flags::CASTERS } else { 0 };
        // SAFETY: `cell` checked the row.
        unsafe {
            common::cell::<u32>(core, VIEW, View::key_hash.index(), view).write(key);
            common::cell::<u16>(core, VIEW, View::flags.index(), view).write(flags);
        }
        assert_eq!(lod::set_view(&mut core.lod, view as u32, input), Status::Ok);
    }

    pub fn group(&mut self, row: u32, group: LodGroup) {
        assert_eq!(lod::set_group(&mut self.core.lod, row, &group), Status::Ok);
    }

    pub fn forget(&mut self, row: u32) {
        lod::forget_group(&mut self.core.lod, row);
    }

    pub fn tier(&mut self, tier: LodTier) {
        lod::set_tier(&mut self.core.lod, tier);
    }

    /// What the last plan published for drawable `handle` in view `view`.
    pub fn seen(&self, view: u32, handle: u32) -> Seen {
        let out = &self.core.frame.lod;
        let row = common::row(handle);
        // SAFETY: read after the plan that published them, before the next frame_begin.
        unsafe {
            Seen {
                level: out.view_block(&out.levels, view)[row],
                fade_level: out.view_block(&out.fade_levels, view)[row],
                fade_bits: out.view_block(&out.fade, view)[row].to_bits(),
                caster: out.view_block(&out.caster_levels, view)[row],
                fading: out.fades_in(view, row as u32),
                changed: out.changed_in(view, row as u32),
            }
        }
    }
}

/// A group of `heights` at `at` with radius `r` and `size`, choosing its level, with no fade.
pub fn group(at: [f32; 3], r: f32, size: f32, heights: &[f32]) -> LodGroup {
    let mut h = [0.0; lod::MAX_LEVELS];
    h[..heights.len()].copy_from_slice(heights);
    LodGroup {
        sphere: [at[0], at[1], at[2], r],
        size,
        heights: h,
        count: heights.len() as u8,
        force_level: -1,
        fade_duration: 0.0,
    }
}

/// A persistent perspective view at `at` with a vertical field of view of 90° (`tan(fovY / 2) = 1`).
pub fn camera(at: [f64; 3]) -> LodView {
    LodView {
        position: at,
        fov_y: core::f64::consts::FRAC_PI_2,
        ..LodView::default()
    }
}
