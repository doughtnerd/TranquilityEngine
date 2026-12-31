//! The lights stage in a core frame (`frame_flags::CORE_FRAME`; task D9a, ruling R161): which lights are clustered, and
//! that a cluster names every light that reaches a point in it, found without clusters, over seeded views of every kind
//! of projection; and that the clusters are made again only when a reach or a view moved.

mod lights_host;

use lights_host::*;
use render_abi::tables::{frame_flags, light_flags, light_kind};
use render_abi::{Light, View};
use render_core::lights::{self, list};
use render_core::{frame, Capacities, Core, Status};

const LIGHT: u32 = 14;
const VIEW: u32 = 7;
const ON: u16 = light_flags::LIVE | light_flags::ENABLED;

/// A light of these tests; the rest of its row is 1s and 0s.
#[derive(Clone, Copy, Debug)]
struct Lamp {
    kind: u8,
    flags: u16,
    layers: u32,
    at: [f32; 4],
    direction: [f32; 3],
    /// The whole outer and inner angles, radians.
    angles: [f32; 2],
    colour: [f32; 3],
    intensity: f32,
    cookie: u32,
    ies: u32,
}

const LAMP: Lamp = Lamp {
    kind: light_kind::POINT,
    flags: ON,
    layers: u32::MAX,
    at: [0.0, 0.0, 10.0, 3.0],
    direction: [0.0, 0.0, 1.0],
    angles: [1.0, 0.5],
    colour: [1.0; 3],
    intensity: 1.0,
    cookie: 0,
    ies: 0,
};

fn put(core: &mut Core, row: usize, lamp: &Lamp) {
    let [r, g, b] = lamp.colour;
    let [x, y, z] = lamp.direction;
    write(core, LIGHT, Light::kind.index(), row, lamp.kind, 1, 4096);
    write(core, LIGHT, Light::flags.index(), row, lamp.flags, 1, 4096);
    write(core, LIGHT, Light::layer_mask.index(), row, lamp.layers, 1, 4096);
    write(core, LIGHT, Light::position_range.index(), row, lamp.at, 1, 4096);
    write(core, LIGHT, Light::direction.index(), row, [x, y, z, 0.0], 1, 4096);
    write(core, LIGHT, Light::spot_angles.index(), row, lamp.angles, 1, 4096);
    write(core, LIGHT, Light::color.index(), row, [r, g, b, 0.0], 1, 4096);
    write(core, LIGHT, Light::intensity.index(), row, lamp.intensity, 1, 4096);
    write(core, LIGHT, Light::cookie.index(), row, lamp.cookie, 1, 4096);
    write(core, LIGHT, Light::ies.index(), row, lamp.ies, 1, 4096);
}

/// The camera of the vectors' "no-lights" case.
fn camera() -> ViewRow {
    cases().into_iter().find(|c| c.name == "no-lights").unwrap().view[0]
}

/// A core at the plan of a frame of `flags` with `views` and `lamps` (rows 1 on).
fn planned(views: &[ViewRow], lamps: &[Lamp], flags: u32) -> Core {
    let mut core = core();
    lights::set_lighting(&mut core.lights, true);
    let case = Case {
        views: views.len() as u32,
        shadow_quality: 3,
        view: views.to_vec(),
        // rows to allocate; `put` writes them
        lights: (1..=lamps.len())
            .map(|row| [row.to_string()].into_iter().chain((0..14).map(|_| "0".into())).collect())
            .collect(),
        ..Case::default()
    };
    load_with(&mut core, &case, flags);
    for (row, lamp) in (1..).zip(lamps) {
        put(&mut core, row, lamp);
    }
    frame::plan(&mut core);
    core
}

/// The next frame of [`planned`]'s core, of one view and three lamps, `change` having written what it writes.
fn next(core: &mut Core, number: u32, flags: u32, change: impl FnOnce(&mut Core)) {
    let capacities = Capacities {
        drawables: 2,
        views: 1,
        vis_slots: 4,
        lights: 5,
        probes: 2,
        fog_volumes: 2,
        log_rows: 4096,
        ..Capacities::default()
    };
    let settings = render_core::FrameSettings {
        frame: number,
        flags,
        view_count: 1,
        shadow_quality: 3,
        ..render_core::FrameSettings::default()
    };
    assert_eq!(frame::frame_begin(core, &capacities, &settings), Status::Ok);
    change(core);
    frame::plan(core);
}

#[test]
fn a_core_frame_clusters_every_point_spot_and_area_light_that_lights_something() {
    let spot = Lamp { kind: light_kind::SPOT, ..LAMP };
    let lamps = [
        LAMP,                                                              // 1
        spot,                                                              // 2
        Lamp { flags: ON | light_flags::CASTS_SHADOWS, ..LAMP },                 // 3: with a map
        Lamp { layers: 0b10, ..spot },                                     // 4: of some layers
        Lamp { cookie: 7, ..spot },                                        // 5
        Lamp { ies: 9, ..LAMP },                                           // 6
        Lamp { flags: ON | light_flags::CONTACT_SHADOWS, ..LAMP },         // 7
        Lamp { flags: light_flags::LIVE, ..LAMP },                         // 8: off
        Lamp { flags: light_flags::ENABLED, ..LAMP },                      // 9: gone
        Lamp { layers: 0, ..LAMP },                                        // 10: lights nothing, as the next three
        Lamp { colour: [0.0; 3], ..LAMP },                                 // 11
        Lamp { intensity: 0.0, ..LAMP },                                   // 12
        Lamp { at: [f32::NAN, 0.0, 0.0, 3.0], ..LAMP },                    // 13
        Lamp { kind: light_kind::DIRECTIONAL, ..LAMP },                    // 14: a sun
        Lamp { kind: light_kind::AMBIENT, ..LAMP },                        // 15
        Lamp { kind: light_kind::AREA, ..LAMP },                           // 16: an area light
        Lamp { at: [0.0, 0.0, -500.0, 3.0], ..LAMP },                      // 17: in no view, a light all the same
    ];
    let core = planned(&[camera()], &lamps, frame_flags::CORE_FRAME);
    let out = &core.frame.lights;
    // SAFETY: after the plan, before the next frame_begin.
    unsafe {
        assert_eq!(out.records.get(), &[1, 2, 3, 4, 5, 6, 7, 16, 17]);
        assert_eq!(out.clustered.get(), &[8]);
        assert!(out.slices_held.get()[0][1] > 0);
    }
    assert_eq!(out.cluster_dropped, 0);

    // the hybrid frame, whose lists Babylon draws from, keeps the lights that Babylon does not cluster out
    let core = planned(&[camera()], &lamps, 0);
    let out = &core.frame.lights;
    // SAFETY: as above.
    unsafe {
        assert_eq!(out.records.get(), &[] as &[u32]);
        assert_eq!(out.slices_held.get(), &[] as &[[u32; 2]]);
        assert!(out.clustered.get()[0] < 7);
    }
    assert_eq!(out.clusters_made, 0);
}

/// A generator with a fixed sequence for a seed (xorshift64*).
struct Rng(u64);

impl Rng {
    fn unit(&mut self) -> f64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        (self.0.wrapping_mul(0x2545_f491_4f6c_dd1d) >> 11) as f64 / (1u64 << 53) as f64
    }
    fn within(&mut self, from: f64, to: f64) -> f64 {
        from + (to - from) * self.unit()
    }
    fn way(&mut self) -> [f64; 3] {
        loop {
            let v = [0; 3].map(|_| self.within(-1.0, 1.0));
            let length = dot(v, v).sqrt();
            if length > 0.1 && length < 1.0 {
                return v.map(|c| c / length);
            }
        }
    }
}

type V3 = [f64; 3];

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn add(a: V3, b: V3, by: f64) -> V3 {
    [0, 1, 2].map(|k| a[k] + b[k] * by)
}

/// A camera and its row.
struct Camera {
    eye: V3,
    /// Right, up, ahead.
    axes: [V3; 3],
    near: f64,
    far: f64,
    /// Half the picture's width and height at depth 1, or (orthographic) at any.
    half: [f64; 2],
    /// Where the axis is in the picture (an off-centre projection).
    centre: [f64; 2],
    ortho: bool,
    row: ViewRow,
}

impl Camera {
    fn random(rng: &mut Rng, kind: usize) -> Camera {
        let ahead = rng.way();
        let right = {
            let c = cross([0.0, 1.0, 0.0], ahead);
            let length = dot(c, c).sqrt().max(1e-3);
            c.map(|v| v / length)
        };
        let axes = [right, cross(ahead, right), ahead];
        let eye = [0; 3].map(|_| rng.within(-20.0, 20.0));
        // a narrow field, a wide one, one off its centre, orthographic from ahead and from behind the camera
        let (half, centre, near, far) = match kind {
            0 => ([0.1, 0.06], [0.0; 2], 0.3, 400.0),
            1 => ([2.5, 1.4], [0.0; 2], 0.05, 60.0),
            2 => ([0.8, 0.5], [0.6, -0.4], 0.1, 100.0),
            3 => ([12.0, 7.0], [0.0; 2], 0.5, 80.0),
            _ => ([12.0, 7.0], [0.1, 0.0], -30.0, 40.0),
        };
        let ortho = kind >= 3;
        let mut view = [0.0f32; 16];
        for (k, axis) in axes.iter().enumerate() {
            for (c, v) in axis.iter().enumerate() {
                view[c * 4 + k] = *v as f32;
            }
            view[12 + k] = -dot(*axis, eye) as f32;
        }
        view[15] = 1.0;
        let mut projection = [0.0f64; 16];
        projection[0] = 1.0 / half[0];
        projection[5] = 1.0 / half[1];
        if ortho {
            projection[10] = 1.0 / (far - near);
            projection[14] = -near / (far - near);
            projection[12] = centre[0];
            projection[13] = centre[1];
            projection[15] = 1.0;
        } else {
            projection[10] = far / (far - near);
            projection[14] = -near * far / (far - near);
            projection[8] = centre[0];
            projection[9] = centre[1];
            projection[11] = 1.0;
        }
        // near, far, left, right, bottom, top: a point is inside where the value is at least 0
        let mut planes = [0.0f32; 24];
        let mut plane = |at: usize, normal: V3, from: f64| {
            let length = dot(normal, normal).sqrt();
            for (k, v) in normal.iter().enumerate() {
                planes[at * 4 + k] = (v / length) as f32;
            }
            planes[at * 4 + 3] = (from / length) as f32;
        };
        plane(0, ahead, -dot(ahead, eye) - near);
        plane(1, ahead.map(|v| -v), dot(ahead, eye) + far);
        for axis in 0..2 {
            for (side, sign) in [1.0, -1.0].into_iter().enumerate() {
                // sign · (x / half + centre · w) + w >= 0
                let (n, from) = if ortho {
                    (axes[axis].map(|v| sign * v), half[axis] * (1.0 + sign * centre[axis]))
                } else {
                    (add(axes[axis].map(|v| sign * v), ahead, half[axis] * (1.0 + sign * centre[axis])), 0.0)
                };
                plane(2 + axis * 2 + side, n, from - dot(n, eye));
            }
        }
        let row = (near as f32, far as f32, view, projection.map(|v| v as f32), planes);
        Camera { eye, axes, near, far, half, centre, ortho, row }
    }

    /// The point at `ndc` and `depth` ahead of the eye.
    fn point(&self, ndc: [f64; 2], depth: f64) -> V3 {
        let across = if self.ortho { 1.0 } else { depth };
        let mut p = add(self.eye, self.axes[2], depth);
        for axis in 0..2 {
            p = add(p, self.axes[axis], (ndc[axis] - self.centre[axis]) * self.half[axis] * across);
        }
        p
    }

    /// A depth of the view: as often near as far.
    fn depth(&self, rng: &mut Rng) -> f64 {
        if self.near > 0.0 && rng.unit() < 0.8 {
            self.near * (self.far / self.near).powf(rng.unit())
        } else {
            rng.within(self.near, self.far)
        }
    }
}

/// Whether `lamp` gives the point `p` light: inside its range (0: without end) and its cone.
fn reaches(lamp: &Lamp, p: V3) -> bool {
    let [x, y, z, range] = lamp.at.map(f64::from);
    let way = add(p, [x, y, z], -1.0);
    let distance = dot(way, way).sqrt();
    if range > 0.0 && distance >= range {
        return false;
    }
    if lamp.kind != light_kind::SPOT || lamp.ies != 0 {
        return true;
    }
    let axis = lamp.direction.map(f64::from);
    dot(way, axis) > distance * dot(axis, axis).sqrt() * (f64::from(lamp.angles[0]) * 0.5).cos()
}

/// The records a cluster of view `view` names.
fn cluster(core: &Core, view: usize, tile: [usize; 2], slice: usize) -> Vec<u32> {
    let out = &core.frame.lights;
    // SAFETY: after the plan, before the next frame_begin.
    unsafe {
        let at = ((view * list::SLICES + slice) * list::TILES + tile[1]) * list::TILES + tile[0];
        let [first, count] = out.cluster_ranges.get()[at];
        out.cluster_lights.get()[first as usize..][..count as usize]
            .iter()
            .map(|&record| out.records.get()[usize::from(record)])
            .collect()
    }
}

/// The records of the lights without end, which no cluster names.
fn endless(core: &Core) -> Vec<u32> {
    let out = &core.frame.lights;
    // SAFETY: as `cluster`.
    unsafe {
        let named = &out.cluster_lights.get()[..out.endless as usize];
        named.iter().map(|&record| out.records.get()[usize::from(record)]).collect()
    }
}

/// The slice of a depth, by the view's published numbers, as the shader takes it.
fn slice_of(core: &Core, view: usize, depth: f64) -> usize {
    // SAFETY: as `cluster`.
    let [scale, bias] = unsafe { core.frame.lights.slices.get()[view] };
    let slice = (depth.max(1e-30).ln() as f32 * scale + bias).floor();
    slice.clamp(0.0, (list::SLICES - 1) as f32) as usize
}

#[test]
fn a_cluster_names_every_light_that_reaches_a_point_in_it() {
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    let (mut lit, mut named, mut alone) = (0usize, 0usize, 0usize);
    for turn in 0..60 {
        let cameras = [turn % 5, (turn + 2) % 5].map(|kind| Camera::random(&mut rng, kind));
        let lamps: Vec<Lamp> = (0..48)
            .map(|k| {
                // about a point one of the views sees, about an eye, or anywhere
                let camera = &cameras[k % 2];
                let (about, spread) = match k % 6 {
                    0 | 1 => (camera.eye, 4.0),
                    2 => (camera.eye, 30.0),
                    _ => {
                        let ndc = [0; 2].map(|_| rng.within(-1.2, 1.2));
                        (camera.point(ndc, camera.depth(&mut rng)), 0.0)
                    }
                };
                let at = add(about, rng.way(), spread * rng.unit());
                let range = if k == 47 { 0.0 } else { rng.within(0.3, 12.0) };
                let outer = rng.within(0.02, 3.1);
                Lamp {
                    kind: if k % 3 == 0 { light_kind::SPOT } else { light_kind::POINT },
                    at: [at[0] as f32, at[1] as f32, at[2] as f32, range as f32],
                    direction: rng.way().map(|v| (v * 2.0) as f32),
                    angles: [outer as f32, outer as f32 * 0.5],
                    ies: u32::from(k == 3),
                    ..LAMP
                }
            })
            .collect();
        let core = planned(&[cameras[0].row, cameras[1].row], &lamps, frame_flags::CORE_FRAME);
        assert_eq!(core.frame.lights.cluster_dropped, 0);
        for (view, camera) in cameras.iter().enumerate() {
            for sample in 0..400 {
                // some within a hair of a tile's border and of a slice's
                let mut ndc = [0; 2].map(|_| rng.within(-1.0, 1.0));
                let mut depth = camera.depth(&mut rng);
                if sample % 4 == 0 {
                    let border = |v: f64, by: f64| ((v * 32.0).round() / 32.0 + by).clamp(-0.99999, 0.99999);
                    ndc = ndc.map(|v| border(v, if sample % 8 == 0 { 1e-5 } else { -1e-5 }));
                    // SAFETY: as `cluster`.
                    let [scale, bias] = unsafe { core.frame.lights.slices.get()[view] }.map(f64::from);
                    if depth > 0.0 {
                        let edge = (((depth.ln() * scale + bias).round() - bias) / scale).exp();
                        depth = (edge * if sample % 8 == 0 { 1.0001 } else { 0.9999 }).clamp(camera.near, camera.far);
                    }
                }
                let p = camera.point(ndc, depth);
                let tile = ndc.map(|v| ((v + 1.0) * 32.0) as usize);
                let slice = slice_of(&core, view, depth);
                let clustered = cluster(&core, view, tile, slice);
                named += clustered.len();
                assert!(!clustered.contains(&48), "the light without end is in no cluster");
                let got = [endless(&core), clustered].concat();
                for (row, lamp) in (1..).zip(&lamps) {
                    if reaches(lamp, p) {
                        lit += 1;
                        assert!(
                            got.contains(&row),
                            "turn {turn}, view {view}: light {row} reaches {p:?} (ndc {ndc:?}, depth {depth}, slice \
                             {slice}) and its cluster has {got:?}: {lamp:?}"
                        );
                    } else {
                        alone += 1;
                    }
                }
            }
        }
    }
    // the points are lit, most lights do not reach most of them, and a cluster names few that do not
    assert!(lit > 60_000 && alone > 10 * lit, "{lit} {alone}");
    assert!(5 * named < 7 * lit, "{named} named for {lit} that reach");
}

#[test]
fn a_world_with_no_camera_names_no_light_without_end_and_the_next_frames_view_has_them() {
    let endless_ones = [
        Lamp { kind: light_kind::AREA, at: [0.0, 0.0, 10.0, 0.0], ..LAMP },
        Lamp { at: [1.0, 0.0, 10.0, 0.0], ..LAMP },
    ];
    let mut core = planned(&[], &endless_ones, frame_flags::CORE_FRAME);
    assert_eq!((core.frame.lights.endless, core.frame.lights.cluster_dropped), (0, 0));
    // SAFETY: after the plan, before the next frame_begin.
    unsafe {
        assert_eq!(core.frame.lights.cluster_lights.get(), &[]);
        assert_eq!(core.frame.lights.records.get(), &[1, 2], "lights all the same");
    }
    next(&mut core, 2, frame_flags::CORE_FRAME, |core| {
        let (near, far, view, projection, planes) = camera();
        // SAFETY: the row is inside the table and nothing reads it until the plan.
        unsafe {
            cell::<f32>(core, VIEW, View::near.index(), 0).write(near);
            cell::<f32>(core, VIEW, View::far.index(), 0).write(far);
            cell::<[f32; 16]>(core, VIEW, View::view_matrix.index(), 0).write(view);
            cell::<[f32; 16]>(core, VIEW, View::projection.index(), 0).write(projection);
            cell::<[f32; 24]>(core, VIEW, View::planes.index(), 0).write(planes);
        }
    });
    assert_eq!(endless(&core), [1, 2]);
}

#[test]
fn a_view_with_more_lights_than_its_clusters_have_room_for_gets_the_room_in_the_next_frames() {
    // about the eye, each reaching everything the view shows: every cluster names them all
    let about = |lights: usize| -> Vec<Lamp> {
        (0..lights).map(|k| Lamp { at: [k as f32, 0.0, 0.0, 2e4], ..LAMP }).collect()
    };
    let named = |core: &Core| {
        // SAFETY: as `cluster`.
        unsafe { core.frame.lights.cluster_ranges.get() }.iter().map(|&[_, count]| count).min()
    };
    let mut core = planned(&[camera()], &about(40), frame_flags::CORE_FRAME);
    assert_eq!((named(&core), core.frame.lights.cluster_dropped), (Some(0), 0), "too small, and about to grow");
    next(&mut core, 2, frame_flags::CORE_FRAME, |_| {});
    next(&mut core, 3, frame_flags::CORE_FRAME, |_| {});
    assert_eq!((named(&core), core.frame.lights.cluster_dropped), (Some(40), 0));
    let made = core.frame.lights.clusters_made;
    next(&mut core, 4, frame_flags::CORE_FRAME, |_| {});
    assert_eq!((named(&core), core.frame.lights.clusters_made), (Some(40), made));

    // to a point: what is left out then is counted, each frame
    let mut core = planned(&[camera()], &about(70), frame_flags::CORE_FRAME);
    for number in 2..6 {
        next(&mut core, number, frame_flags::CORE_FRAME, |_| {});
    }
    assert_eq!((named(&core), core.frame.lights.cluster_dropped), (Some(0), 6 * list::CLUSTERS as u32));
}

#[test]
fn the_clusters_are_made_again_when_a_reach_or_a_view_moves_and_only_then() {
    let mut lamps = [LAMP; 3];
    lamps[1].at[0] = 2.0;
    lamps[2].at[2] = 20.0;
    let mut core = planned(&[camera()], &lamps, frame_flags::CORE_FRAME);
    // SAFETY: as `cluster`.
    let held = |core: &Core| unsafe {
        let out = &core.frame.lights;
        (
            out.clusters_made,
            out.cluster_ranges.get().to_vec(),
            out.cluster_lights.get().to_vec(),
            out.slices_held.get().to_vec(),
            out.slices.get().to_vec(),
        )
    };
    let first = held(&core);
    assert_ne!(first.0, 0);
    assert_eq!(first.2.len() % 2, 0, "whole words");
    next(&mut core, 2, frame_flags::CORE_FRAME, |_| {});
    assert!(held(&core) == first, "nothing moved");
    next(&mut core, 3, frame_flags::CORE_FRAME, |core| put(core, 2, &Lamp { colour: [0.5; 3], layers: 1, ..lamps[1] }));
    assert!(held(&core) == first, "a colour is not a reach");
    next(&mut core, 4, frame_flags::CORE_FRAME, |core| put(core, 2, &Lamp { at: [9.0, 0.0, 10.0, 3.0], ..lamps[1] }));
    let moved = held(&core);
    assert!(moved.0 != first.0 && moved.2 != first.2);
    next(&mut core, 5, frame_flags::CORE_FRAME, |core| {
        // SAFETY: the row is inside the table and nothing reads it until the plan.
        unsafe {
            let mut projection = camera().3;
            projection[0] *= 0.5;
            cell::<[f32; 16]>(core, VIEW, View::projection.index(), 0).write(projection);
        }
    });
    let turned = held(&core);
    assert!(turned.0 != moved.0 && turned.1 != moved.1);
    // the hybrid frame's lists are others: a core frame after one makes its own again
    next(&mut core, 6, 0, |_| {});
    assert_eq!(held(&core).0, 0);
    next(&mut core, 7, frame_flags::CORE_FRAME, |_| {});
    let back = held(&core);
    assert!(back.0 != 0 && back.0 != turned.0);
    assert!((back.1, back.2, back.3) == (turned.1, turned.2, turned.3));
}
