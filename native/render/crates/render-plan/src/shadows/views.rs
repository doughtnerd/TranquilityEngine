//! The shadow views' arithmetic, **as Babylon.js 9.32 computes it** for the engine's settings, operation for operation
//! over [`super::babylon`]'s `Matrix` and `Vector3` (each matrix stored as `f32`, each vector three `f64`):
//!
//! - [`splits`]: `CascadedShadowGenerator._splitFrustum` (`cascadedShadowGenerator.pure.js` 331 to 349): the breaks
//!   by `lambda` between the followed camera's near and `shadowMaxZ`, `viewFrustumZ` and `frustumLengths`;
//! - [`cascade`]: `_computeFrustumInWorldSpace`, `_computeCascadeFrustum` and `_computeMatrices` (350 to 496) with
//!   the engine's `stabilizeCascades = true` (`babylon/shadowPasses.ts`), the depth clamp Babylon defaults to, and the
//!   cascade cache's guard (`babylon/cascadeCache.ts`: each cascade's extents widened by `CASCADE_GUARD`, which every
//!   WebGPU World has): the ball around the slice (radius rounded up to 1/16 m), the light's look-at, the casters'
//!   depth range, the orthographic projection and the texel snap of the world origin;
//! - [`spot_view`] and [`point_face`]: `ShadowGenerator.getTransformMatrix` with `SpotLight` and `PointLight`'s
//!   `_setDefaultShadowProjectionMatrix` (a cube's six faces in WebGPU's order, on the world's axes: [`POINT_FACES`]);
//! - [`fit_directional_shadow`] and [`plain_view`] (task C18): a directional light's plain map, `shadowFit.ts`'
//!   `fitDirectionalShadow` and `lighting.ts`' `fitShadowArea` with `DirectionalLight`'s projection of the box it is
//!   given, **not as Babylon** in two places (task C22, R107): the map is drawn as wide as the box (no
//!   `shadowOrthoScale` widening) and the centre is snapped on that map's texels along that map's axes;
//!   [`shadowed_sides`] (ruling R92): `shadowCulling.ts`' `shadowedSides`, the camera's sides a cascade's
//!   caster lists also test.
//!
//! **Not as Babylon in a cascade's fit** (fix round 2 of CM3, ruling R107): the ball around a slice is worked out from the
//! lens and the splits, not measured on corners found by inverting an `f32` matrix ([`Followed::ball`], S4), so a
//! cascade's size, and its place to a texel or so, are Babylon's within that inversion's error and no longer to the bit;
//! and its depth range is a tenth of the radius deeper than the casters at each end (S3). The splits (but an orthographic
//! view's, and a near's that is not above 0, which are even: S7), the light's look-at, the projection and the snap
//! are still Babylon's operations. The camera is rebuilt from the view row: its view matrix is the row's `view_matrix`,
//! its projection `PerspectiveFovLH`'s from the row's scales, near and far.

use super::babylon::{
    add, ceil, from_values, frustum_planes, look_at_lh, multiply, normalize,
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

/// `_splitFrustum` for `count` cascades (1 to 4), `minDistance` 0 and `maxDistance` 1 (no depth reduction), the share
/// `lambda` of the logarithmic split taken over the even one (0: even splits, what an orthographic view is given: its
/// pixel covers as much at every depth, and its near may be 0 or behind the camera). A near that is not above 0 has no
/// logarithmic split (Babylon's is NaN there, and so is every cascade: S7 of CM3's reviews): even splits too.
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
        let uniform = min_z + range * p;
        let log = if min_z > 0.0 {
            min_z * super::pow::pow(ratio, p)
        } else {
            uniform
        };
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

/// The casters' box Babylon's cascaded generator fits each cascade's depth range to (`_shadowCastersBoundingInfo`),
/// as the engine makes it (task C21): `instanceBounds.ts`' `InstanceBounds.take` for every casting drawable (its mesh's
/// own box under its `f32` world matrix, Arvo's centre and half-extents summed in `f64` in that order, `min = centre −
/// half`, `max = centre + half`, no rounding), the union over the casters (`_computeShadowCastersBoundingInfo`'s
/// `minimizeInPlace` and `maximizeInPlace` of each batch source's box). Not the cull's `world_bounds`: those are summed
/// in `f32` and rounded outwards (`render-core/src/cull/bounds.rs`), a few float steps wider, which moved the far
/// cascades' depth ranges and so their depth.
#[derive(Clone, Copy, Debug)]
pub struct CasterBox {
    lo: Vec3,
    hi: Vec3,
}

impl Default for CasterBox {
    fn default() -> Self {
        CasterBox {
            lo: [f64::INFINITY; 3],
            hi: [f64::NEG_INFINITY; 3],
        }
    }
}

impl CasterBox {
    /// Takes in a caster: `local` its mesh's box (min `x, y, z`, max `x, y, z`), `world` its matrix (Babylon's layout,
    /// the translation at `[12..14]`).
    pub fn take(&mut self, local: &[f32; 6], world: &[f32; 16]) {
        let l = local.map(|v| v as f64);
        let m = world.map(|v| v as f64);
        let (cx, cy, cz) = (
            (l[0] + l[3]) / 2.0,
            (l[1] + l[4]) / 2.0,
            (l[2] + l[5]) / 2.0,
        );
        let (ex, ey, ez) = (
            (l[3] - l[0]) / 2.0,
            (l[4] - l[1]) / 2.0,
            (l[5] - l[2]) / 2.0,
        );
        let centre = [
            m[0] * cx + m[4] * cy + m[8] * cz + m[12],
            m[1] * cx + m[5] * cy + m[9] * cz + m[13],
            m[2] * cx + m[6] * cy + m[10] * cz + m[14],
        ];
        let half = [
            m[0].abs() * ex + m[4].abs() * ey + m[8].abs() * ez,
            m[1].abs() * ex + m[5].abs() * ey + m[9].abs() * ez,
            m[2].abs() * ex + m[6].abs() * ey + m[10].abs() * ez,
        ];
        for a in 0..3 {
            let (lo, hi) = (centre[a] - half[a], centre[a] + half[a]);
            if lo < self.lo[a] {
                self.lo[a] = lo;
            }
            if hi > self.hi[a] {
                self.hi[a] = hi;
            }
        }
    }

    /// The union's min and max; `None` when it took no caster.
    pub fn get(&self) -> Option<(Vec3, Vec3)> {
        (self.lo[0] <= self.hi[0]).then_some((self.lo, self.hi))
    }
}

/// The camera the cascades follow: the first view row with `view_flags::MAIN`, read from its row.
#[derive(Clone, Copy, Debug)]
pub struct Followed {
    /// `View.view_matrix`: Babylon's camera view matrix (rows right, up, forward, each with minus its dot with the
    /// eye in the translation), the same `f32`s.
    pub view: Mat,
    /// Its place, origin-relative.
    pub eye: Vec3,
    /// `minZ` and `maxZ` as Babylon's camera holds them: the row's `f32` read as the shortest decimal that rounds to
    /// it (`super::decimal`), the number the engine gave both (a camera's `near` of `0.1`, not `0.100000001490116`),
    /// which the splits, the frustum's corners and a local light's camera depth are worked out from (task C21).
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
            near: super::decimal(near),
            far: super::decimal(far),
            sx: projection[0],
            sy: projection[5],
            orthographic: ortho,
        }
    }

    /// Babylon's projection of the camera (`Camera.getProjectionMatrix` on WebGPU: half-Z, forward depth, vertical
    /// field of view) as far as `far`: `PerspectiveFovLH`'s elements, its scales the row's.
    pub fn projection(&self, far: f64) -> Mat {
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

    /// **The ball a cascade is fitted to** (S4 of CM3's reviews; ruling R107): the one around slice `split` of the view,
    /// its centre in the world and its radius, centred on the view's axis half way along the slice, where the mean of
    /// the slice's eight corners is (Babylon's centre).
    ///
    /// The radius comes from the projection's scales and the split's distances alone, never from the camera's place or
    /// turn, as Unreal's `GetShadowSplitBounds` fits a cascade's sphere (from memory, not re-read; its centre is the
    /// smallest sphere's, further along the axis): the farthest corner is one of the far plane's,
    /// `half the slice` ahead of the centre and `z / sx`, `z / sy` beside the axis (`1 / sx`, `1 / sy` at every depth on
    /// an orthographic view). Babylon inverts the camera's `f32` view-projection and measures the corners it gets, whose
    /// error (a tenth of a percent at near 0.1 and far 1,000) turns with the camera: the cascade changed size from one
    /// yaw to the next, which moved every texel (shimmer) and let the cascade cache's layer go.
    pub fn ball(&self, split: &Split) -> (Vec3, f64) {
        let half = split.length / 2.0;
        let along = split.far_z - half;
        let at_far = if self.orthographic {
            1.0
        } else {
            split.far_z
        };
        let (x, y) = (at_far / self.sx as f64, at_far / self.sy as f64);
        // the view's third axis: its forward direction in the world
        let e = |i: usize| self.view[i] as f64;
        let centre = add(self.eye, scale([e(2), e(6), e(10)], along));
        (centre, sqrt(x * x + y * y + half * half))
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

/// What [`cascade`] is given beside the camera.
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
    /// The casters' own depths in the light's view, nearest then farthest, before any margin or clamp; `None` when
    /// nothing casts.
    pub casters: Option<[f64; 2]>,
}

/// `_computeCascadeFrustum` (stabilised) and `_computeMatrices` for one cascade of the camera `followed`, around the ball
/// of its slice ([`Followed::ball`]).
pub fn cascade(followed: &Followed, c: &CascadeIn) -> Cascade {
    let (centre, radius) = followed.ball(&c.split);
    let radius = ceil(radius * 16.0) / 16.0;
    let (mut min, mut max) = ([-radius; 3], [radius; 3]);
    if c.guard {
        min = scale(min, 1.0 + CASCADE_GUARD);
        max = scale(max, 1.0 + CASCADE_GUARD);
    }
    let extents = sub(max, min);
    let eye = add(centre, scale(c.light_dir, min[2]));
    let view = look_at_lh(eye, centre, UP);

    // The depth range, **a tenth of the radius deeper than the casters' at each end** (S3 of CM3's reviews, ruling
    // R107; Babylon ends it at them): the cache keeps the range while it covers the casters (`CachedCascade::place`), so
    // the highest or lowest one bobbing does not place the cascade again on every frame.
    let margin = radius * CASCADE_GUARD;
    let mut casters = None;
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
        casters = Some([cmin, cmax]);
        if cmin > view_max_z {
            // every caster is too far from the light to reach the cascade: the extents stay
        } else if c.pcss {
            // no depth clamp: every caster inside the range, which keeps its far end for PCSS's distances
            view_min_z = if cmin < 0.0 { cmin - margin } else { 0.0 };
        } else {
            // the depth clamp (Babylon's default) keeps casters before the near plane, so the range tightens
            let (near, far) = (cmin - margin, cmax + margin);
            view_max_z = if far < view_max_z { far } else { view_max_z };
            view_min_z = if near > view_min_z { near } else { view_min_z };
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
        casters,
    }
}

/// The planes a cascade's caster lists cull by (`babylon/coreCascades.ts`' `writeRows`): the cascade's six, its near
/// one replaced by one every point is in front of (the depth clamp draws a caster between the light and the box).
pub fn cascade_planes(transform: &Mat) -> [[f64; 4]; 6] {
    let mut planes = frustum_planes(transform);
    planes[0] = [0.0, 0.0, 0.0, 1.0];
    planes
}

/// What [`fit_directional_shadow`] reads: `shadowFit.ts`' `ShadowFitInput`.
#[derive(Clone, Copy, Debug)]
pub struct FitIn {
    /// The camera's place and unit forward direction.
    pub eye: Vec3,
    pub forward: Vec3,
    /// The tangent of half the camera's vertical field of view (`Math.tan(Math.max(0.01, fovY) / 2)`), and its width
    /// over height.
    pub tan_v: f64,
    pub aspect: f64,
    /// The tier's `shadowDistance`, metres.
    pub distance: f64,
    /// The light's `shadowArea` (the widest box), metres.
    pub max_width: f64,
    /// The light's direction (the way its light travels), any length.
    pub direction: Vec3,
    /// The map's width, texels.
    pub map_size: f64,
}

/// `shadowFit.ts`' `fitDirectionalShadow` (ADR 0719, the plain map of a directional light when a perspective camera
/// draws the view), in `f64`: the box centred on the bounding sphere of the camera's frustum out to `distance`, as wide
/// as the sphere and at most `max_width`, its centre snapped to whole texels across the light's view. Returns the centre
/// and half the box's width.
///
/// The snap is on the texels the map is drawn with (ADR 0719 line 37; task C22, ruling R107): [`plain_view`] draws
/// exactly this box (no widening), so a texel is `2 × half / map_size`, and the right and up axes are the ones
/// [`plain_view`]'s look-at builds from [`light_direction`] (`cross(UP, d)`, then `d × right`). A camera translation then
/// moves the centre, and so every caster's place in the map, by whole texels: the map does not shimmer. Two defects of
/// the TypeScript (and of Babylon's `shadowOrthoScale`, which it relies on) are not copied: its snap step was the fitted
/// box's texel while the map was drawn 1.2 times wider (0.833 of a drawn texel), and its axes for a light within 2.6°
/// of vertical (`|d.y| > 0.999`) took +Z as up where the view takes +Y, so they were not the map's.
pub fn fit_directional_shadow(o: &FitIn) -> (Vec3, f64) {
    let d = if o.distance > 1.0 { o.distance } else { 1.0 };
    let tan_v = o.tan_v;
    let tan_h = tan_v * if o.aspect > 0.01 { o.aspect } else { 0.01 };
    // the sphere through the far corners whose centre sits on the view axis, no further than `d`
    let k = tan_h * tan_h + tan_v * tan_v;
    let along = {
        let a = (d * (1.0 + k)) / 2.0;
        if d < a {
            d
        } else {
            a
        }
    };
    let radius = sqrt(d * d * k + (d - along) * (d - along));
    let widest = (if o.max_width > 1.0 { o.max_width } else { 1.0 }) / 2.0;
    let half = {
        let h = if radius < widest { radius } else { widest };
        if h > 0.5 {
            h
        } else {
            0.5
        }
    };
    let (eye, forward) = (o.eye, o.forward);
    let cx = eye[0] + forward[0] * along;
    let cy = eye[1] + forward[1] * along;
    let cz = eye[2] + forward[2] * along;
    // the light's right and up axes as `plain_view`'s look-at makes them, in steps of one drawn texel
    let direction = o.direction;
    let dl = {
        let l = sqrt(
            direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2],
        );
        // `|| 1`: a length of 0 (or NaN) reads 1
        if l != 0.0 && !l.is_nan() {
            l
        } else {
            1.0
        }
    };
    let (dx, dy) = (direction[0] / dl, direction[1] / dl);
    // `light_direction`'s nudge off the up axis, which the view takes too
    let dz = if dy.abs() == 1.0 {
        0.000_000_000_000_1
    } else {
        direction[2] / dl
    };
    // `cross(UP, d)`, normalised; a direction along UP (or none) takes +X as `look_at_lh` does
    let (mut rx, mut ry, mut rz) = (dz, 0.0, -dx);
    let rl = sqrt(rx * rx + ry * ry + rz * rz);
    if rl != 0.0 && !rl.is_nan() {
        rx /= rl;
        ry /= rl;
        rz /= rl;
    } else {
        (rx, ry, rz) = (1.0, 0.0, 0.0);
    }
    let (vx, vy, vz) = (dy * rz - dz * ry, dz * rx - dx * rz, dx * ry - dy * rx);
    // the map is drawn exactly as wide as the box (`plain_view`): its texel
    let texel = (half * 2.0) / if o.map_size > 1.0 { o.map_size } else { 1.0 };
    let x = round((cx * rx + cy * ry + cz * rz) / texel) * texel;
    let y = round((cx * vx + cy * vy + cz * vz) / texel) * texel;
    let z = cx * dx + cy * dy + cz * dz;
    (
        [
            rx * x + vx * y + dx * z,
            ry * x + vy * y + dy * z,
            rz * x + vz * y + dz * z,
        ],
        half,
    )
}

/// A directional light's plain map as `lighting.ts`' `fitShadowArea` sets the light and `ShadowGenerator.
/// getTransformMatrix` builds it: the light placed `reach` behind the box's `centre` along its `direction` (the
/// light's own, as it shines), `orthoLeft` to `orthoTop` ±`half`, `shadowMinZ` 0 and `shadowMaxZ` twice the reach.
///
/// The map is drawn exactly as wide as the fitted box (task C22, ruling R107). Babylon's
/// `DirectionalLight._setDefaultAutoExtendShadowProjectionMatrix` widens it by `shadowOrthoScale` (0.1) of its width on
/// every side, a margin made for its auto-extended box (the casters' own bounds, whose filter taps at the edge would
/// fall off the map); here the box is fitted to the receivers instead. The square ±`half` holds the disc the bounding
/// sphere of the camera's frustum out to the shadow distance casts across the light's view, so every receiver ADR 0719
/// shadows is inside it, and a caster that shadows one lies in the same square, toward the light (an orthographic
/// light's shadow falls straight along its direction). The widening bought nothing but 1.2 times coarser texels, a map wider
/// than ADR 0719's "at most `shadowArea`", and a snap off the drawn texels.
///
/// The depth range begins `near` metres ahead of the light's place: 0 as Babylon's, below it where the map holds casters
/// nearer the sun than the box ([`plain_near`]).
pub fn plain_view(centre: Vec3, half: f64, area: f64, direction: Vec3, near: f64) -> LocalView {
    let reach = if half * 2.0 > area / 2.0 {
        half * 2.0
    } else {
        area / 2.0
    };
    let position = [
        centre[0] - direction[0] * reach,
        centre[1] - direction[1] * reach,
        centre[2] - direction[2] * reach,
    ];
    let shadow_direction = light_direction(direction);
    let view = look_at_lh(position, add(position, shadow_direction), UP);
    let projection = ortho_off_center_lh(-half, half, -half, half, near, reach * 2.0);
    LocalView {
        view,
        projection,
        transform: multiply(&view, &projection),
        direction: shadow_direction,
    }
}

/// Where the depth range of a plain map ±`half` wide has to begin for every caster in the map to be inside it (S5 of
/// CM3's reviews): 0, or a tenth of a metre before the depth at which the casters' box `casters` (min, max) can first be
/// met inside the map, when that is nearer the sun. `view`: the map's, [`plain_view`]'s.
///
/// The box's part beside the map does not count: a wide ground under a slanting sun has corners hundreds of metres up
/// the light, and a range as deep would coarsen the depths. A ray of the map enters the box no earlier than it enters
/// each of its three slabs, so the latest of the three slabs' first entries over the map's square bounds it.
pub fn plain_near(view: &LocalView, half: f64, casters: Option<(Vec3, Vec3)>) -> f64 {
    let Some((lo, hi)) = casters else { return 0.0 };
    let e = |i: usize| view.view[i] as f64;
    let mut enters = f64::NEG_INFINITY;
    for a in 0..3 {
        let (right, up, ahead) = (e(a * 4), e(a * 4 + 1), e(a * 4 + 2));
        if ahead.abs() < 1e-6 {
            continue;
        }
        // the light's place along this axis, and how far beside it the map's rays begin
        let place = -(e(12) * right + e(13) * up + e(14) * ahead);
        let beside = half * (right.abs() + up.abs());
        let to_slab = if ahead > 0.0 {
            lo[a] - place
        } else {
            place - hi[a]
        };
        enters = enters.max((to_slab - beside) / ahead.abs());
    }
    (enters - 0.1).min(0.0)
}

/// The sides of the followed camera's view that a light shining along `direction` does not shine in through, moved out
/// by [`VIEW_MARGIN`] (`shadowCulling.ts`' `shadowedSides`): of `Frustum.GetPlanesToRef(view × projection)`'s left,
/// right, top and bottom planes, each whose normal's dot with the direction is not above 0, its `d` grown by the margin
/// times the normal's length. Written into `out` from its start; returns how many.
pub fn shadowed_sides(camera: &Followed, direction: Vec3, out: &mut [[f64; 4]; 4]) -> usize {
    // the camera's own projection (the one the cascades are fitted to), far plane as it is: the sides do not depend on it
    let transform = multiply(&camera.view, &camera.projection(camera.far));
    let planes = frustum_planes(&transform);
    let mut count = 0;
    for plane in &planes[2..6] {
        let n = [plane[0], plane[1], plane[2]];
        let len = sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
        if !(len > 0.0) || n[0] * direction[0] + n[1] * direction[1] + n[2] * direction[2] > 0.0 {
            continue;
        }
        out[count] = [n[0], n[1], n[2], plane[3] + VIEW_MARGIN * len];
        count += 1;
    }
    count
}

/// `shadowCulling.ts`' `VIEW_MARGIN`: how far outside the view (metres) a shadow still counts.
pub const VIEW_MARGIN: f64 = 2.0;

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

/// What a cube's faces look along, in WebGPU's order of a cube's layers: +X, -X, +Y, -Y, +Z, -Z.
pub const POINT_FACES: [Vec3; 6] = [
    [1.0, 0.0, 0.0],
    [-1.0, 0.0, 0.0],
    [0.0, 1.0, 0.0],
    [0.0, -1.0, 0.0],
    [0.0, 0.0, 1.0],
    [0.0, 0.0, -1.0],
];
/// The world axis up each of [`POINT_FACES`], against WebGPU's `t` (its table of a cube lookup's `sc` and `tc`). To
/// the right is `up × face`, along `s`: a left-handed view, as every camera's here.
const POINT_UPS: [Vec3; 6] = [
    [0.0, 1.0, 0.0],
    [0.0, 1.0, 0.0],
    [0.0, 0.0, -1.0],
    [0.0, 0.0, 1.0],
    [0.0, 1.0, 0.0],
    [0.0, 1.0, 0.0],
];

/// Face `face` of a point light's cube: a quarter turn along [`POINT_FACES`]`[face]`, its axes the world's own.
pub fn point_face(position: Vec3, face: usize, min_z: f64, max_z: f64) -> LocalView {
    let direction = POINT_FACES[face % 6];
    let view = look_at_lh(position, add(position, direction), POINT_UPS[face % 6]);
    let projection = perspective_fov_lh(core::f64::consts::FRAC_PI_2, 1.0, min_z, max_z);
    LocalView {
        view,
        projection,
        transform: multiply(&view, &projection),
        direction,
    }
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
        let c = cascade(
            &cam,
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
            // the axes are the world's to the bit: no nudge off the up axis leans a face
            assert!(v.view[..12].iter().all(|m| [-1.0, 0.0, 1.0].contains(m)), "face {face}: {:?}", v.view);
        }
    }

    // The reference numbers below are what `shadowFit.ts`' `fitDirectionalShadow` and Babylon.js 9.32's
    // `ShadowGenerator.getTransformMatrix` give for the same inputs (a `DirectionalLight` set as `lighting.ts`'
    // `fitShadowArea` sets it, half-Z, on the NullEngine), run once under Node (task C18), changed where task C22 left
    // Babylon (R107): the map drawn as wide as the box, the snap on the view's axes.

    #[test]
    fn the_plain_fit_is_the_typescripts_on_the_views_axes() {
        let cases: [(FitIn, Vec3, f64); 4] = [
            (
                FitIn {
                    eye: [0.0, 2.0, 0.0],
                    forward: [0.0, 0.0, 1.0],
                    tan_v: 0.5773502691896257,
                    aspect: 16.0 / 9.0,
                    distance: 30.0,
                    max_width: 250.0,
                    direction: [0.9945, -0.1045, 0.0],
                    map_size: 1024.0,
                },
                [
                    0.0012556354413980897,
                    2.0119495640810565,
                    30.015968735153301,
                ],
                35.329140212410323,
            ),
            (
                FitIn {
                    eye: [10.5, 3.25, -7.0],
                    forward: [0.6, -0.2, 0.7745966692414834],
                    tan_v: 0.4830550656165784,
                    aspect: 1.6,
                    distance: 80.0,
                    max_width: 40.0,
                    direction: [0.3, -0.9, 0.316],
                    map_size: 2048.0,
                },
                [54.446524662991543, -11.393251926626718, 49.719483848156656],
                20.0,
            ),
            (
                // straight down: the view's axes (right +X, up +Z by the nudge), within 4e-12 of the TypeScript's
                // (-119.99628326847129, 40, 432.92776708624933), which took +Z as up without the nudge
                FitIn {
                    eye: [-120.0, 40.0, 33.0],
                    forward: [0.0, 0.0, 1.0],
                    tan_v: 0.6841368083416923,
                    aspect: 1.25,
                    distance: 400.0,
                    max_width: 1000.0,
                    direction: [0.0, -1.0, 0.0],
                    map_size: 4096.0,
                },
                [-119.99628326847129, 39.99999999999999, 432.92776708624535],
                438.06129792126416,
            ),
            (
                // a zero direction and the smallest box: the look-at's fallback right axis, +X, keeps the eye's x
                // snapped to the texel (1 m); the TypeScript had no axis at all and gave the origin
                FitIn {
                    eye: [1.0, 1.0, 1.0],
                    forward: [0.0, 0.0, 1.0],
                    tan_v: 0.4227932187381618,
                    aspect: 1.0,
                    distance: 0.5,
                    max_width: 0.25,
                    direction: [0.0, 0.0, 0.0],
                    map_size: 1.0,
                },
                [1.0, 0.0, 0.0],
                0.5,
            ),
        ];
        for (i, (input, centre, half)) in cases.iter().enumerate() {
            let (c, h) = fit_directional_shadow(input);
            assert_eq!(h, *half, "case {i}");
            assert_eq!(c, *centre, "case {i}");
        }
    }

    /// Babylon's matrix `want` with its `shadowOrthoScale` widening taken out: the map's x and y (the first two of each
    /// four) 1.2 times larger, depth as it was.
    fn close_to(m: &Mat, want: [f64; 16]) {
        let want: [f64; 16] = core::array::from_fn(|k| {
            want[k] * if k % 4 < 2 { 1.0 + 2.0 * 0.1 } else { 1.0 }
        });
        for k in 0..16 {
            let tolerance = 1e-6 * want[k].abs().max(1.0);
            assert!(
                (m[k] as f64 - want[k]).abs() <= tolerance,
                "element {k}: {} against {}\n{m:?}",
                m[k],
                want[k]
            );
        }
    }

    #[test]
    fn the_plain_view_is_babylons_drawn_as_wide_as_the_box() {
        let v = plain_view(
            [0.0012556354413980897, 2.0119495640810565, 30.0159687351533],
            35.32914021241032,
            250.0,
            [0.9945, -0.1045, 0.0],
            0.0,
        );
        close_to(
            &v.transform,
            [
                0.0,
                0.00246497639,
                0.00397809874,
                0.0,
                0.0,
                0.0234585535,
                -0.000418010372,
                0.0,
                -0.0235877056,
                0.0,
                0.0,
                0.0,
                0.708007813,
                -0.0472005196,
                0.500823677,
                1.0,
            ],
        );
        let v = plain_view([3.0, 0.0, -4.0], 12.5, 25.0, [0.0, -1.0, 0.0], 0.0);
        close_to(
            &v.transform,
            [
                0.0666666701,
                0.0,
                0.0,
                0.0,
                0.0,
                6.66133857e-15,
                -0.0199999996,
                0.0,
                0.0,
                0.0666666701,
                1.99840144e-15,
                0.0,
                -0.200000018,
                0.266666681,
                0.5,
                1.0,
            ],
        );
        let v = plain_view([100.0, 5.0, 200.0], 20.0, 200.0, [-0.5, -0.7, 0.2], 0.0);
        close_to(
            &v.transform,
            [
                0.0154746119,
                -0.0306627080,
                -0.00283069257,
                0.0,
                0.0,
                0.0254062451,
                -0.00396296941,
                0.0,
                0.0386865288,
                0.0122650824,
                0.00113227696,
                0.0,
                -9.28476715,
                0.486222953,
                0.518016756,
                1.0,
            ],
        );
    }

    /// Babylon's `FreeCamera` at (5, 10, -20) turned (0.3, 0.4, 0), fov 0.8, near 0.1, far 500 on a 16:9 view.
    fn turned_camera() -> Followed {
        let view = [
            0.921060979f32,
            0.115080997,
            0.372025549,
            0.0,
            0.0,
            0.955336511,
            -0.295520216,
            0.0,
            -0.389418334,
            0.272192150,
            0.879923165,
            0.0,
            -12.3936720,
            -4.68492699,
            18.6935387,
            1.0,
        ];
        let mut projection = [0.0f32; 16];
        projection[0] = 1.33043766;
        projection[5] = 2.36522245;
        Followed::of_row(&view, &projection, 0.1, 500.0, false)
    }

    #[test]
    fn the_shadowed_sides_are_babylons() {
        let cam = turned_camera();
        let mut out = [[0.0; 4]; 4];
        let bottom = [0.250870171, 0.764842205, 0.593363766, 4.96450308];
        let want: [(Vec3, &[[f64; 4]]); 3] = [
            ([0.3, -0.9, 0.316], &[bottom]),
            ([0.0, -1.0, 0.0], &[bottom]),
            (
                [-0.6, -0.3, -0.74],
                &[
                    [0.959797388, -0.177558834, 0.217397874, 3.32455880],
                    [-0.512745583, -0.177558833, 0.839979064, 23.1388987],
                    bottom,
                ],
            ),
        ];
        for (direction, sides) in want {
            let count = shadowed_sides(&cam, direction, &mut out);
            assert_eq!(count, sides.len(), "{direction:?}");
            for (got, want) in out[..count].iter().zip(sides) {
                for k in 0..4 {
                    assert!(
                        (got[k] - want[k]).abs() < 1e-5,
                        "{direction:?}: {got:?} against {want:?}"
                    );
                }
            }
        }
    }
}
