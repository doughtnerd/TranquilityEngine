//! The page rules the CPU's half runs, `render/vsm/pageMath.ts`' in doubles (the kernels run the rest of that file):
//! levels and where their windows stand, when a turned sun redraws a level, a local map's frustum. Pure functions.

use libm::{acos, ceil, floor, log2, scalbn, sqrt, tan};

/// Page-table entries of a sun level, and of a local map (a spot light's, or one face of a point light's).
pub const SUN_ENTRIES: u32 = 128 * 128;
pub const LOCAL_ENTRIES: u32 = 21845;
/// Mips of a local map: 128 pages a side down to one.
pub const LOCAL_MIPS: u32 = 8;
/// A local map's mip `m` is drawn in rank `LOCAL_RANK_BASE + m`, as sun level `k` is in rank `k`.
pub const LOCAL_RANK_BASE: u32 = 8;
/// A point light's faces: +X, -X, -Y, +Y, +Z, -Z (`vsmCubeFace`'s order).
pub const POINT_FACES: usize = 6;
/// Frames a page nothing asks for stays before it may be given away.
pub const EVICT_FRAMES: u32 = 30;
/// A local map's near plane, metres from the light.
pub const LOCAL_NEAR: f64 = 0.05;

/// Texels a map has a side, and the powers of two of a level's texel and page: level `k` has texels `2^(k - 13)` metres
/// wide and pages `2^(k - 6)`.
const VIRTUAL_TEXELS: f64 = 16384.0;
const LEVEL_TEXEL_SHIFT: i32 = 13;
const LEVEL_PAGE_SHIFT: i32 = 6;
/// The coarse pages reach this many of their widths from the camera.
const COARSE_REACH: f64 = 3.5;
/// The finest level keeps its basis until the light turns past this many degrees; doubled each level.
const BAND_DEGREES: f64 = 0.05;

/// A sun level's texel, metres.
pub fn level_texel(level: u32) -> f64 {
    scalbn(1.0, level as i32 - LEVEL_TEXEL_SHIFT)
}

/// The page a level's window is centred on for a camera at light-space `coordinate`, on one axis.
pub fn level_origin(coordinate: f64, level: u32) -> i32 {
    let width = scalbn(1.0, level as i32 - LEVEL_PAGE_SHIFT);
    floor(coordinate / width + 0.5) as i32
}

/// The level whose pages every frame asks for around the camera, so that they reach `shadow_distance`.
pub fn coarse_level(shadow_distance: f64, first: u32, last: u32) -> u32 {
    let level = ceil(f64::from(LEVEL_PAGE_SHIFT) + log2(shadow_distance.max(1e-6) / COARSE_REACH));
    level.clamp(f64::from(first), f64::from(last)) as u32
}

/// The angle between two unit vectors, radians.
pub fn angle(a: [f64; 3], b: [f64; 3]) -> f64 {
    acos((a[0] * b[0] + a[1] * b[1] + a[2] * b[2]).clamp(-1.0, 1.0))
}

/// Which level to draw in a new basis this frame, by its place: the one furthest past its band (its turn over the angle
/// it may turn), the finest where two are as far. `turned`: each level's turn since it was drawn, radians.
pub fn band_level(turned: &[f64]) -> Option<usize> {
    let (mut pick, mut most) = (None, 1.0);
    for (at, turn) in turned.iter().enumerate() {
        let over = turn / (BAND_DEGREES.to_radians() * scalbn(1.0, at as i32));
        if over > most {
            (pick, most) = (Some(at), over);
        }
    }
    pick
}

/// A local light's pose, as its maps are made from it. A point light's direction and angle are 0.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Pose {
    pub position: [f64; 3],
    pub direction: [f64; 3],
    /// A spot light's full cone angle, radians.
    pub angle: f64,
    pub range: f64,
}

/// A local map's texel at its finest, for a metre of distance along the light.
pub fn local_texel(angle: f64) -> f64 {
    2.0 * tan(angle / 2.0) / VIRTUAL_TEXELS
}

/// The full angle of a point light's face.
pub const FACE_ANGLE: f64 = core::f64::consts::FRAC_PI_2;

/// Each point face's forward and up, in [`POINT_FACES`]' order.
const FACES: [[[f64; 3]; 2]; POINT_FACES] = [
    [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
    [[-1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
    [[0.0, -1.0, 0.0], [0.0, 0.0, 1.0]],
    [[0.0, 1.0, 0.0], [0.0, 0.0, -1.0]],
    [[0.0, 0.0, 1.0], [0.0, 1.0, 0.0]],
    [[0.0, 0.0, -1.0], [0.0, 1.0, 0.0]],
];

pub fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// `v` made a unit long; itself where it has no length.
pub fn unit(v: [f64; 3]) -> [f64; 3] {
    let length = sqrt(dot(v, v));
    if length > 0.0 {
        v.map(|x| x / length)
    } else {
        v
    }
}

/// The up a light looks with: the world's, or z when it looks straight up or down.
pub fn up_of(forward: [f64; 3]) -> [f64; 3] {
    if forward[1].abs() > 0.999 {
        [0.0, 0.0, 1.0]
    } else {
        [0.0, 1.0, 0.0]
    }
}

/// The world to a square frustum of `angle` from the pose's position along `forward`, column-major: x right and y up as
/// the light sees, z from 0 at [`LOCAL_NEAR`] to 1 at the range, w the distance along `forward`.
fn clip(pose: &Pose, forward: [f64; 3], up: [f64; 3], angle: f64) -> [f32; 16] {
    let right = cross(up, forward);
    let scale = 1.0 / tan(angle / 2.0);
    let deep = pose.range / (pose.range - LOCAL_NEAR).max(1e-6);
    let along = -dot(forward, pose.position);
    let rows = [
        [scale * right[0], scale * right[1], scale * right[2], scale * -dot(right, pose.position)],
        [scale * up[0], scale * up[1], scale * up[2], scale * -dot(up, pose.position)],
        [deep * forward[0], deep * forward[1], deep * forward[2], deep * (along - LOCAL_NEAR)],
        [forward[0], forward[1], forward[2], along],
    ];
    core::array::from_fn(|at| rows[at % 4][at / 4] as f32)
}

/// A spot light's map: its cone's square.
pub fn spot_clip(pose: &Pose) -> [f32; 16] {
    let forward = unit(pose.direction);
    let up = up_of(forward);
    let along = dot(up, forward);
    let up = unit(core::array::from_fn(|k| up[k] - along * forward[k]));
    clip(pose, forward, up, pose.angle)
}

/// A point light's maps, a face each.
pub fn point_clips(pose: &Pose) -> [[f32; 16]; POINT_FACES] {
    FACES.map(|[forward, up]| clip(pose, forward, up, FACE_ANGLE))
}
