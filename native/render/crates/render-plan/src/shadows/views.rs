//! The shadow views' arithmetic, **as Babylon.js 9.32 computes it** for the engine's settings, operation for operation
//! over [`super::babylon`]'s `Matrix` and `Vector3` (each matrix stored as `f32`, each vector three `f64`):
//!
//! - [`splits`]: `CascadedShadowGenerator._splitFrustum` (`cascadedShadowGenerator.pure.js` 331 to 349): the breaks
//!   by `lambda` between the followed camera's near and `shadowMaxZ`, `viewFrustumZ` and `frustumLengths`;
//! - [`cascade`]: `_computeFrustumInWorldSpace`, `_computeCascadeFrustum` and `_computeMatrices` (350 to 496) with
//!   the engine's `stabilizeCascades = true` (`babylon/shadowPasses.ts`), the depth clamp Babylon defaults to, and the
//!   cascade cache's guard (`babylon/cascadeCache.ts`: each cascade's extents widened by `CASCADE_GUARD`, which every
//!   WebGPU World has): the slice's corners, its bounding sphere (radius rounded up to 1/16 m), the light's look-at, the
//!   casters' depth range, the orthographic projection and the texel snap of the world origin;
//! - [`spot_view`] and [`point_face`]: `ShadowGenerator.getTransformMatrix` with `SpotLight` and `PointLight`'s
//!   `_setDefaultShadowProjectionMatrix` (a cube's six faces by `PointLight.getShadowDirection`).
//!
//! The camera's frustum corners come from inverting its `f32` view-projection, as Babylon finds them (far from exact:
//! an `f32` perspective with near 0.1 and far 1,000 places its far plane a tenth of a percent off, which moves each
//! cascade by as much, and Babylon draws that). Babylon's camera is rebuilt from the view row: its view matrix is the
//! row's `view_matrix` and its projection `PerspectiveFovLH`'s from the row's scales, near and far.

use super::babylon::{
    add, ceil, from_values, frustum_planes, invert, look_at_lh, multiply, normalize,
    ortho_off_center_lh, perspective_fov_lh, round, scale, sub, transform_coordinates, translation,
    Mat, Vec3, HALF_Z, UP,
};
use crate::views::math::sqrt;

/// `CASCADE_GUARD` of `render/lights/cachedCascade.ts`: how much wider than Babylon would a cached cascade is drawn.
pub const CASCADE_GUARD: f64 = 0.1;

/// One cascade's place in the split (`_cascades[i]`, `_viewSpaceFrustumsZ[i]`, `_frustumLengths[i]`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Split {
    /// `prevBreakDistance`: where the cascade starts, a share of the camera's range.
    pub prev: f64,
    /// `breakDistance`: where it ends.
    pub brk: f64,
    /// `viewFrustumZ`: its far end in metres along the camera's view +Z.
    pub far_z: f64,
    /// `frustumLengths`: its length in metres.
    pub length: f64,
}

/// The camera's `shadowMaxZ` as Babylon's setter leaves it for `distance` (the tier's `shadowDistance`): taken
/// between the camera's near and far (any far for an infinite one, `far` 0); otherwise the generator keeps what it had,
/// its first value the camera's far.
pub fn shadow_max_z(distance: f64, near: f64, far: f64) -> f64 {
    if distance >= near && (distance <= far || far == 0.0) {
        distance
    } else if far != 0.0 {
        far
    } else {
        10_000.0
    }
}

/// `_splitFrustum` for `count` cascades (1 to 4), `minDistance` 0 and `maxDistance` 1 (no depth reduction).
pub fn splits(near: f64, camera_far: f64, max_z: f64, lambda: f64, count: usize) -> [Split; 4] {
    let far = if camera_far != 0.0 { camera_far } else { max_z };
    let camera_range = far - near;
    let (min_distance, max_distance_setting) = (0.0f64, 1.0f64);
    let max_distance = if max_z < far && max_z >= near {
        let share = (max_z - near) / (far - near);
        if share < max_distance_setting {
            share
        } else {
            max_distance_setting
        }
    } else {
        max_distance_setting
    };
    let min_z = near + min_distance * camera_range;
    let max_zz = near + max_distance * camera_range;
    let range = max_zz - min_z;
    let ratio = max_zz / min_z;
    let mut out = [Split::default(); 4];
    let n = count.clamp(1, 4);
    for i in 0..n {
        let p = (i + 1) as f64 / n as f64;
        let log = min_z * super::pow::pow(ratio, p);
        let uniform = min_z + range * p;
        let d = lambda * (log - uniform) + uniform;
        let prev = if i == 0 { min_distance } else { out[i - 1].brk };
        let brk = (d - near) / camera_range;
        out[i] = Split {
            prev,
            brk,
            far_z: d,
            length: (brk - prev) * camera_range,
        };
    }
    out
}

/// The camera the cascades follow: the first view row with `view_flags::MAIN`, read from its row.
#[derive(Clone, Copy, Debug)]
pub struct Followed {
    /// `View.view_matrix`: Babylon's camera view matrix (rows right, up, forward, each with minus its dot with the
    /// eye in the translation), the same `f32`s.
    pub view: Mat,
    /// Its place, origin-relative.
    pub eye: Vec3,
    pub near: f64,
    /// 0: an infinite far plane (Babylon's `maxZ` 0).
    pub far: f64,
    /// `View.projection[0]` and `[5]`: the x and y scales of its projection (Babylon's `m[0]` and `m[5]`).
    pub sx: f32,
    pub sy: f32,
    pub orthographic: bool,
}

impl Followed {
    /// The camera of a view row: `view_matrix`, `projection`, `near`, `far` and whether it is orthographic.
    pub fn of_row(
        view: &[f32; 16],
        projection: &[f32; 16],
        near: f32,
        far: f32,
        ortho: bool,
    ) -> Self {
        let e = |i: usize| view[i] as f64;
        // the axes are orthonormal, so the eye is minus the translation taken back through them
        let (tx, ty, tz) = (e(12), e(13), e(14));
        let eye = [
            -(tx * e(0) + ty * e(1) + tz * e(2)),
            -(tx * e(4) + ty * e(5) + tz * e(6)),
            -(tx * e(8) + ty * e(9) + tz * e(10)),
        ];
        Followed {
            view: *view,
            eye,
            near: near as f64,
            far: far as f64,
            sx: projection[0],
            sy: projection[5],
            orthographic: ortho,
        }
    }

    /// Babylon's projection of the camera (`Camera.getProjectionMatrix` on WebGPU: half-Z, forward depth, vertical
    /// field of view) as far as `far`: `PerspectiveFovLH`'s elements, its scales the row's.
    fn projection(&self, far: f64) -> Mat {
        let n = self.near;
        if self.orthographic {
            let (hx, hy) = (1.0 / self.sx as f64, 1.0 / self.sy as f64);
            return ortho_off_center_lh(-hx, hx, -hy, hy, n, far);
        }
        let c = if far != 0.0 {
            (far + n) / (far - n)
        } else {
            1.0
        };
        let d = if far != 0.0 {
            (-2.0 * far * n) / (far - n)
        } else {
            -2.0 * n
        };
        let m = from_values([
            self.sx as f64,
            0.0,
            0.0,
            0.0,
            0.0,
            self.sy as f64,
            0.0,
            0.0,
            0.0,
            0.0,
            c,
            1.0,
            0.0,
            0.0,
            d,
            0.0,
        ]);
        multiply(&m, &HALF_Z)
    }

    /// The frustum's eight corners in the world as `_computeFrustumInWorldSpace` finds them: Babylon's NDC corners
    /// (`_FrustumCornersNdcSpace`: the near plane's top left, top right, bottom right, bottom left, then the far
    /// plane's; near depth 0 on half-Z) through the inverse of the camera's `f32` view-projection, to `far` (the
    /// camera's far plane, or `shadowMaxZ` for an infinite one).
    pub fn corners(&self, far: f64) -> [Vec3; 8] {
        let transform = multiply(&self.view, &self.projection(far));
        let inverse = invert(&transform);
        let ndc = [(-1.0, 1.0), (1.0, 1.0), (1.0, -1.0), (-1.0, -1.0)];
        let mut out = [[0.0; 3]; 8];
        for (plane, z) in [0.0, 1.0].into_iter().enumerate() {
            for (k, &(x, y)) in ndc.iter().enumerate() {
                out[plane * 4 + k] = transform_coordinates([x, y, z], &inverse);
            }
        }
        out
    }
}

/// The light's direction as the generators take it: `Vector3.NormalizeToRef(getShadowDirection())`, and a direction
/// straight up or down given a z of 1e-13 ("required to avoid perfectly perpendicular light").
pub fn light_direction(direction: Vec3) -> Vec3 {
    let mut d = normalize(direction);
    if d[1].abs() == 1.0 {
        d[2] = 0.000_000_000_000_1;
    }
    d
}

/// What [`cascade`] is given beside the corners.
#[derive(Clone, Copy, Debug)]
pub struct CascadeIn {
    /// The cascade's slice of the camera's range.
    pub split: Split,
    /// [`light_direction`]'s.
    pub light_dir: Vec3,
    /// The map's width in texels (`_mapSize`).
    pub map_size: f64,
    /// The casters' box in the world, min then max (`_shadowCastersBoundingInfo`); `None` when nothing casts.
    pub casters: Option<([f64; 3], [f64; 3])>,
    /// The light's filter is PCSS (`FILTER_PCSS`), which turns the depth clamp off.
    pub pcss: bool,
    /// The cascade cache's guard ([`CASCADE_GUARD`]) widens the extents.
    pub guard: bool,
}

/// One cascade as `_computeMatrices` leaves it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Cascade {
    /// `_viewMatrices[i]`.
    pub view: Mat,
    /// `_projectionMatrices[i]`, snapped.
    pub projection: Mat,
    /// `_transformMatrices[i]`: `view × projection`, what the cascade view row's `view_projection` holds.
    pub transform: Mat,
    /// `_cascadeMinExtents[i]` and `_cascadeMaxExtents[i]` (z: the depth range in the light's view).
    pub min: Vec3,
    pub max: Vec3,
    /// `_frustumCenter[i]`.
    pub centre: Vec3,
}

/// `_computeFrustumInWorldSpace`, `_computeCascadeFrustum` (stabilised) and `_computeMatrices` for one cascade, from
/// the camera's corners ([`Followed::corners`]).
pub fn cascade(corners: &[Vec3; 8], c: &CascadeIn) -> Cascade {
    // the slice's corners: each near corner moved along its ray to the cascade's start, each far one to its end
    let mut slice = *corners;
    for k in 0..4 {
        let ray = sub(corners[k + 4], corners[k]);
        let near_ray = scale(ray, c.split.prev);
        slice[k + 4] = add(scale(ray, c.split.brk), corners[k]);
        slice[k] = add(corners[k], near_ray);
    }
    let mut centre = [0.0; 3];
    for p in &slice {
        centre = add(centre, *p);
    }
    let centre = scale(centre, 1.0 / 8.0);
    let mut radius = 0.0f64;
    for p in &slice {
        let d = sub(*p, centre);
        let dist = sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
        radius = if dist > radius { dist } else { radius };
    }
    let radius = ceil(radius * 16.0) / 16.0;
    let (mut min, mut max) = ([-radius; 3], [radius; 3]);
    if c.guard {
        min = scale(min, 1.0 + CASCADE_GUARD);
        max = scale(max, 1.0 + CASCADE_GUARD);
    }
    let extents = sub(max, min);
    let eye = add(centre, scale(c.light_dir, min[2]));
    let view = look_at_lh(eye, centre, UP);

    let (mut view_min_z, mut view_max_z) = (0.0f64, extents[2]);
    if let Some((lo, hi)) = c.casters {
        let (mut cmin, mut cmax) = (f64::MAX, -f64::MAX);
        for k in 0..8 {
            let p = [
                if k & 1 == 0 { lo[0] } else { hi[0] },
                if k & 2 == 0 { lo[1] } else { hi[1] },
                if k & 4 == 0 { lo[2] } else { hi[2] },
            ];
            let z = transform_coordinates(p, &view)[2];
            cmin = if z < cmin { z } else { cmin };
            cmax = if z > cmax { z } else { cmax };
        }
        if cmin > view_max_z {
            // every caster is too far from the light to reach the cascade: the extents stay
        } else if c.pcss {
            // no depth clamp: every caster inside the range, which keeps its far end for PCSS's distances
            view_min_z = if cmin < view_min_z { cmin } else { view_min_z };
        } else {
            // the depth clamp (Babylon's default) keeps casters before the near plane, so the range tightens
            view_max_z = if cmax < view_max_z { cmax } else { view_max_z };
            view_min_z = if cmin > view_min_z { cmin } else { view_min_z };
            view_max_z = if view_min_z + 1.0 > view_max_z {
                view_min_z + 1.0
            } else {
                view_max_z
            };
        }
    }
    let projection = ortho_off_center_lh(min[0], max[0], min[1], max[1], view_min_z, view_max_z);
    min[2] = view_min_z;
    max[2] = view_max_z;
    let transform = multiply(&view, &projection);

    // the texel snap: the world origin moved onto a texel of the map
    let origin = scale(
        transform_coordinates([0.0; 3], &transform),
        c.map_size / 2.0,
    );
    let rounded = [round(origin[0]), round(origin[1]), round(origin[2])];
    let offset = scale(sub(rounded, origin), 2.0 / c.map_size);
    let projection = multiply(&projection, &translation(offset[0], offset[1], 0.0));
    let transform = multiply(&view, &projection);
    Cascade {
        view,
        projection,
        transform,
        min,
        max,
        centre,
    }
}

/// The planes a cascade's caster lists cull by (`babylon/coreCascades.ts`' `writeRows`): the cascade's six, its near
/// one replaced by one every point is in front of (the depth clamp draws a caster between the light and the box).
pub fn cascade_planes(transform: &Mat) -> [[f64; 4]; 6] {
    let mut planes = frustum_planes(transform);
    planes[0] = [0.0, 0.0, 0.0, 1.0];
    planes
}

/// A local shadow view's matrices (`ShadowGenerator.getTransformMatrix`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LocalView {
    pub view: Mat,
    pub projection: Mat,
    pub transform: Mat,
    /// The direction the view looks along ([`light_direction`]'s).
    pub direction: Vec3,
}

/// A view from `position` along `direction` with a square perspective of `fov` from `min_z` to `max_z`.
fn local_view(position: Vec3, direction: Vec3, fov: f64, min_z: f64, max_z: f64) -> LocalView {
    let direction = light_direction(direction);
    let view = look_at_lh(position, add(position, direction), UP);
    let projection = perspective_fov_lh(fov, 1.0, min_z, max_z);
    LocalView {
        view,
        projection,
        transform: multiply(&view, &projection),
        direction,
    }
}

/// A spot light's view: its cone's whole angle (`shadowAngleScale` 1 times `angle`) as the field of view.
pub fn spot_view(position: Vec3, direction: Vec3, angle: f64, min_z: f64, max_z: f64) -> LocalView {
    local_view(position, direction, angle, min_z, max_z)
}

/// `PointLight.getShadowDirection(face)` of a point light with no direction (a cube): +X, -X, -Y, +Y, +Z, -Z.
pub const POINT_FACES: [Vec3; 6] = [
    [1.0, 0.0, 0.0],
    [-1.0, 0.0, 0.0],
    [0.0, -1.0, 0.0],
    [0.0, 1.0, 0.0],
    [0.0, 0.0, 1.0],
    [0.0, 0.0, -1.0],
];

/// Face `face` of a point light's cube: a quarter turn (`shadowAngle`, π/2) along [`POINT_FACES`]`[face]`.
pub fn point_face(position: Vec3, face: usize, min_z: f64, max_z: f64) -> LocalView {
    local_view(
        position,
        POINT_FACES[face % 6],
        core::f64::consts::FRAC_PI_2,
        min_z,
        max_z,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn camera() -> Followed {
        // at the origin looking along +Z, 60° vertical, 16:9
        let sy = 1.0 / libm_tan(30f64.to_radians());
        let mut view = [0.0f32; 16];
        for i in [0, 5, 10, 15] {
            view[i] = 1.0;
        }
        let mut projection = [0.0f32; 16];
        projection[0] = (sy / (16.0 / 9.0)) as f32;
        projection[5] = sy as f32;
        Followed::of_row(&view, &projection, 0.1, 1000.0, false)
    }

    fn libm_tan(x: f64) -> f64 {
        crate::views::math::tan(x)
    }

    #[test]
    fn the_splits_cover_near_to_the_shadow_distance() {
        let s = splits(0.1, 1000.0, 100.0, 0.8, 4);
        assert_eq!(s[0].prev, 0.0);
        let last = s[3];
        assert!((last.far_z - 100.0).abs() < 1e-9, "{}", last.far_z);
        for i in 1..4 {
            assert_eq!(s[i].prev, s[i - 1].brk);
            assert!(s[i].far_z > s[i - 1].far_z);
        }
        let total: f64 = s.iter().map(|c| c.length).sum();
        assert!((total - (100.0 - 0.1)).abs() < 1e-9);
    }

    #[test]
    fn a_shadow_distance_past_the_far_plane_is_not_taken() {
        assert_eq!(shadow_max_z(5000.0, 0.1, 1000.0), 1000.0);
        assert_eq!(shadow_max_z(50.0, 0.1, 1000.0), 50.0);
        assert_eq!(shadow_max_z(0.01, 0.1, 1000.0), 1000.0);
        assert_eq!(shadow_max_z(5000.0, 0.1, 0.0), 5000.0);
    }

    #[test]
    fn a_stabilised_cascade_is_square_and_snapped_to_texels() {
        let cam = camera();
        let s = splits(cam.near, cam.far, 100.0, 0.8, 4);
        let corners = cam.corners(cam.far);
        let c = cascade(
            &corners,
            &CascadeIn {
                split: s[1],
                light_dir: light_direction([0.3, -1.0, 0.2]),
                map_size: 2048.0,
                casters: Some(([-50.0, 0.0, -50.0], [50.0, 10.0, 50.0])),
                pcss: false,
                guard: true,
            },
        );
        assert_eq!(c.max[0], -c.min[0]);
        assert_eq!(c.max[0], c.max[1]);
        // the world origin lands on a whole texel: its x and y, times half the map, are integers
        let o = transform_coordinates([0.0; 3], &c.transform);
        for v in [o[0] * 1024.0, o[1] * 1024.0] {
            assert!((v - round(v)).abs() < 1e-2, "{v}");
        }
        // the depth clamp keeps the range at least a metre
        assert!(c.max[2] - c.min[2] >= 1.0);
    }

    #[test]
    fn a_straight_down_light_is_nudged_off_the_up_axis() {
        let d = light_direction([0.0, -2.0, 0.0]);
        assert_eq!(d, [0.0, -1.0, 0.000_000_000_000_1]);
    }

    #[test]
    fn a_point_light_has_six_faces_along_the_axes() {
        for face in 0..6 {
            let v = point_face([1.0, 2.0, 3.0], face, 0.05, 10.0);
            let ahead = add([1.0, 2.0, 3.0], POINT_FACES[face]);
            let p = transform_coordinates(ahead, &v.transform);
            assert!(p[0].abs() < 1e-5 && p[1].abs() < 1e-5, "face {face}: {p:?}");
        }
    }
}
