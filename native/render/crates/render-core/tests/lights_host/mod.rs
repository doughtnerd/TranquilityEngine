//! The light stage's test host: reads `native/render/testdata/lights/lights.vectors.txt` (the format is in
//! `lights.vectors.ts`' header) and writes a case's rows into a core as the host's writers write them.
#![allow(dead_code)]

#[path = "../common/mod.rs"]
pub mod common;

pub use common::*;
use render_abi::{Drawable, FogVolume, Light, Probe, View};
use render_core::lights;
use render_core::{frame, scene, Capacities, FrameSettings, Status};

const VECTORS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../testdata/lights/lights.vectors.txt"
);

const LIGHT: u32 = 14;
const PROBE: u32 = 15;
const FOG: u32 = 16;
const VIEW: u32 = 7;
const LOG_ROWS: u32 = 4096;

fn f(s: &str) -> f32 {
    f32::from_bits(u32::from_str_radix(s, 16).unwrap())
}
fn n(s: &str) -> u32 {
    s.parse().unwrap()
}
fn fs<const N: usize>(s: &[&str]) -> [f32; N] {
    core::array::from_fn(|i| f(s[i]))
}

/// A view row: near, far, view matrix, projection, planes.
pub type ViewRow = (f32, f32, [f32; 16], [f32; 16], [f32; 24]);

#[derive(Default)]
pub struct Case {
    pub name: String,
    pub views: u32,
    pub shadow_quality: u8,
    pub fog_flags: u8,
    pub view: Vec<ViewRow>,
    pub lights: Vec<Vec<String>>,
    pub fogs: Vec<Vec<String>>,
    pub probes: Vec<Vec<String>>,
    pub drawables: Vec<Vec<String>>,
    pub main: u32,
    pub list: Vec<Vec<u32>>,
    pub slices: Vec<([u32; 2], Vec<u32>)>,
    pub tiles: Vec<Vec<u32>>,
    pub volumes: Vec<Vec<u32>>,
    pub picks: Vec<[u32; 4]>,
}

pub fn cases() -> Vec<Case> {
    let text = std::fs::read_to_string(VECTORS).expect("the light vectors");
    let mut out = Vec::new();
    let mut case = Case::default();
    for line in text.lines() {
        let w: Vec<&str> = line.split_whitespace().collect();
        let Some(&head) = w.first() else { continue };
        let own = || w[1..].iter().map(|s| s.to_string()).collect::<Vec<_>>();
        match head {
            "case" => {
                case = Case {
                    name: w[1].into(),
                    views: n(w[2]),
                    shadow_quality: w[3].parse().unwrap(),
                    fog_flags: w[4].parse().unwrap(),
                    ..Case::default()
                }
            }
            "view" => case.view.push((
                f(w[2]),
                f(w[3]),
                fs(&w[4..20]),
                fs(&w[20..36]),
                fs(&w[36..60]),
            )),
            "light" => case.lights.push(own()),
            "fog" => case.fogs.push(own()),
            "probe" => case.probes.push(own()),
            "drawable" => case.drawables.push(own()),
            "main" => case.main = n(w[1]),
            "list" => case.list.push(w[3..].iter().map(|s| n(s)).collect()),
            "slices" => case.slices.push((
                [n_bits(w[2]), n_bits(w[3])],
                w[4..].iter().map(|s| n(s)).collect(),
            )),
            "tiles" => case.tiles.push(w[2..].iter().map(|s| n(s)).collect()),
            "volumes" => case.volumes.push(w[3..].iter().map(|s| n(s)).collect()),
            "probes" => case.picks.push([
                n(w[1]),
                n(w[2]),
                n(w[3]),
                u32::from_str_radix(w[4], 16).unwrap(),
            ]),
            "end" => out.push(std::mem::take(&mut case)),
            other => panic!("unknown record {other}"),
        }
    }
    out
}

fn n_bits(s: &str) -> u32 {
    u32::from_str_radix(s, 16).unwrap()
}

/// Allocates handles in `table` until row `row` is handed out (rows come in order from 1).
fn alloc_to(core: &mut render_core::Core, table: u32, row: u32) {
    for _ in 0..row {
        assert_ne!(scene::try_alloc(&mut core.scene, table), 0, "table {table}");
    }
}

/// Begins a frame for the case (number 1, capacities from its rows) and writes its rows, as the host would.
pub fn load(core: &mut render_core::Core, case: &Case) {
    load_with(core, case, 0);
}

/// [`load`], the frame's `FrameSettings.flags` being `flags`.
pub fn load_with(core: &mut render_core::Core, case: &Case, flags: u32) {
    let max_row = |rows: &Vec<Vec<String>>| rows.iter().map(|r| n(&r[0])).max().unwrap_or(0);
    let capacities = Capacities {
        drawables: max_row(&case.drawables) + 2,
        views: case.views.max(1),
        vis_slots: 4,
        lights: max_row(&case.lights) + 2,
        probes: max_row(&case.probes) + 2,
        fog_volumes: max_row(&case.fogs) + 2,
        log_rows: LOG_ROWS,
        ..Capacities::default()
    };
    let settings = FrameSettings {
        frame: 1,
        flags,
        view_count: case.views as u16,
        shadow_quality: case.shadow_quality,
        fog_flags: case.fog_flags,
        ..FrameSettings::default()
    };
    assert_eq!(frame::frame_begin(core, &capacities, &settings), Status::Ok);
    alloc_to(core, LIGHT, max_row(&case.lights));
    alloc_to(core, PROBE, max_row(&case.probes));
    alloc_to(core, FOG, max_row(&case.fogs));
    alloc_to(core, 1, max_row(&case.drawables));
    for (v, (near, far, view, projection, planes)) in case.view.iter().enumerate() {
        // SAFETY: the view rows are inside the table and nothing reads them until the plan.
        unsafe {
            cell::<f32>(core, VIEW, View::near.index(), v).write(*near);
            cell::<f32>(core, VIEW, View::far.index(), v).write(*far);
            cell::<[f32; 16]>(core, VIEW, View::view_matrix.index(), v).write(*view);
            cell::<[f32; 16]>(core, VIEW, View::projection.index(), v).write(*projection);
            cell::<[f32; 24]>(core, VIEW, View::planes.index(), v).write(*planes);
        }
    }
    for l in &case.lights {
        let s: Vec<&str> = l.iter().map(String::as_str).collect();
        let row = n(s[0]) as usize;
        write(
            core,
            LIGHT,
            Light::kind.index(),
            row,
            s[1].parse::<u8>().unwrap(),
            1,
            LOG_ROWS,
        );
        write(
            core,
            LIGHT,
            Light::flags.index(),
            row,
            s[2].parse::<u16>().unwrap(),
            1,
            LOG_ROWS,
        );
        write(
            core,
            LIGHT,
            Light::layer_mask.index(),
            row,
            n(s[3]),
            1,
            LOG_ROWS,
        );
        write(
            core,
            LIGHT,
            Light::cookie.index(),
            row,
            n(s[4]),
            1,
            LOG_ROWS,
        );
        write(core, LIGHT, Light::ies.index(), row, n(s[5]), 1, LOG_ROWS);
        let p: [f32; 4] = fs(&s[6..10]);
        write(
            core,
            LIGHT,
            Light::position_range.index(),
            row,
            p,
            1,
            LOG_ROWS,
        );
        write(
            core,
            LIGHT,
            Light::importance.index(),
            row,
            f(s[10]),
            1,
            LOG_ROWS,
        );
        write(
            core,
            LIGHT,
            Light::intensity.index(),
            row,
            f(s[11]),
            1,
            LOG_ROWS,
        );
        let c: [f32; 3] = fs(&s[12..15]);
        write(
            core,
            LIGHT,
            Light::color.index(),
            row,
            [c[0], c[1], c[2], 0.0],
            1,
            LOG_ROWS,
        );
    }
    for fog in &case.fogs {
        let s: Vec<&str> = fog.iter().map(String::as_str).collect();
        let row = n(s[0]) as usize;
        write(
            core,
            FOG,
            FogVolume::flags.index(),
            row,
            s[1].parse::<u16>().unwrap(),
            1,
            LOG_ROWS,
        );
        write(
            core,
            FOG,
            FogVolume::color_density.index(),
            row,
            [1.0, 1.0, 1.0, f(s[2])],
            1,
            LOG_ROWS,
        );
        let world: [f32; 16] = fs(&s[3..19]);
        write(core, FOG, FogVolume::world.index(), row, world, 1, LOG_ROWS);
    }
    for p in &case.probes {
        let s: Vec<&str> = p.iter().map(String::as_str).collect();
        let row = n(s[0]) as usize;
        write(
            core,
            PROBE,
            Probe::flags.index(),
            row,
            s[1].parse::<u16>().unwrap(),
            1,
            LOG_ROWS,
        );
        write(
            core,
            PROBE,
            Probe::kind.index(),
            row,
            s[2].parse::<u8>().unwrap(),
            1,
            LOG_ROWS,
        );
        write(
            core,
            PROBE,
            Probe::texture.index(),
            row,
            n(s[3]),
            1,
            LOG_ROWS,
        );
        write(
            core,
            PROBE,
            Probe::layer_mask.index(),
            row,
            n(s[4]),
            1,
            LOG_ROWS,
        );
        write(
            core,
            PROBE,
            Probe::priority.index(),
            row,
            s[5].parse::<i32>().unwrap(),
            1,
            LOG_ROWS,
        );
        let c: [f32; 3] = fs(&s[6..9]);
        let e: [f32; 3] = fs(&s[9..12]);
        write(
            core,
            PROBE,
            Probe::position.index(),
            row,
            [c[0], c[1], c[2], 0.0],
            1,
            LOG_ROWS,
        );
        write(
            core,
            PROBE,
            Probe::extent.index(),
            row,
            [e[0], e[1], e[2], 0.0],
            1,
            LOG_ROWS,
        );
        write(
            core,
            PROBE,
            Probe::blend_distance.index(),
            row,
            f(s[12]),
            1,
            LOG_ROWS,
        );
    }
    for d in &case.drawables {
        let s: Vec<&str> = d.iter().map(String::as_str).collect();
        let row = n(s[0]) as usize;
        let p: [f32; 3] = fs(&s[2..5]);
        let mut world = [0.0f32; 16];
        world[0] = 1.0;
        world[5] = 1.0;
        world[10] = 1.0;
        world[15] = 1.0;
        world[12..15].copy_from_slice(&p);
        write(
            core,
            1,
            Drawable::flags.index(),
            row,
            render_abi::drawable_flags::LIVE,
            group("FLAGS"),
            LOG_ROWS,
        );
        write(
            core,
            1,
            Drawable::layer_mask.index(),
            row,
            n(s[1]),
            group("FLAGS"),
            LOG_ROWS,
        );
        write(
            core,
            1,
            Drawable::world.index(),
            row,
            world,
            group("TRANSFORM"),
            LOG_ROWS,
        );
    }
}

/// Plans the case with the stage on and returns the core.
pub fn run(case: &Case) -> render_core::Core {
    let mut core = core();
    lights::set_lighting(&mut core.lights, true);
    load(&mut core, case);
    frame::plan(&mut core);
    core
}
