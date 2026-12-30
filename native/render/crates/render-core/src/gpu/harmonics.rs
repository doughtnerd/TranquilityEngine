//! The spherical harmonics of light from everywhere (CM4, task D13a): what an environment or a probe gives a rough
//! surface, as nine colours. The texture table projects a radiance texture as its level 0 is written
//! ([`super::Radiance::harmonics`]); the studio room is projected from its function.
//!
//! **What they hold: irradiance ÷ π**, which is the light a white Lambert surface sends back. A diffuse colour times
//! [`Harmonics::evaluate`] is the reflected light, with no other factor of π. That is what Babylon's
//! `CubeMapToSphericalPolynomialTools` hands its shaders today (incident radiance → irradiance → Lambertian radiance),
//! so an environment's intensity means what it meant.
//!
//! **The basis**, bands 0 to 2, each with its constants folded into the coefficient, so a reader multiplies and adds
//! (`n` the direction, a unit vector):
//!
//! ```text
//! h[0] + h[1]·y + h[2]·z + h[3]·x + h[4]·xy + h[5]·yz + h[6]·(3z² − 1) + h[7]·xz + h[8]·(x² − y²)
//! ```
//!
//! **The directions** are the texture's own: a cube's face order and layout ([`face_direction`]), a panorama's
//! ([`panorama_direction`]). An environment's rotation turns the direction before it is looked up, never the numbers.
//!
//! **A bright texel is held at 4,096** a channel before it is added ([`LIGHT_MOST`]), as Babylon holds it
//! (`cubemapToSphericalPolynomial.js`, `MAX_HDRI_VALUE`): nine numbers can't hold a sun of a few texels, and its share
//! rings negative on the side away from it. Not a number reads as no light, and so does a negative texel.

use core::f64::consts::PI;

/// The most light a texel adds to the harmonics, a channel.
pub const LIGHT_MOST: f32 = 4096.0;

/// Nine linear RGB coefficients of irradiance ÷ π (the module's notes).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Harmonics(pub [[f32; 3]; 9]);

/// What each basis function's coefficient is of the integral of radiance × basis: the band's share of a cosine lobe
/// over π (1, 2/3, 1/4) × the square of the function's normalisation, by the order of [`Harmonics`].
const FOLDED: [f64; 9] = [
    1.0 / (4.0 * PI),
    2.0 / (4.0 * PI),
    2.0 / (4.0 * PI),
    2.0 / (4.0 * PI),
    15.0 / (16.0 * PI),
    15.0 / (16.0 * PI),
    5.0 / (64.0 * PI),
    15.0 / (16.0 * PI),
    15.0 / (64.0 * PI),
];

fn basis([x, y, z]: [f64; 3]) -> [f64; 9] {
    [
        1.0,
        y,
        z,
        x,
        x * y,
        y * z,
        3.0 * z * z - 1.0,
        x * z,
        x * x - y * y,
    ]
}

impl Harmonics {
    /// The sum of a texture's layers' projections.
    pub fn sum(layers: &[Harmonics]) -> Harmonics {
        let mut sum = Harmonics::default();
        for layer in layers {
            for (into, from) in sum.0.iter_mut().zip(&layer.0) {
                for (into, from) in into.iter_mut().zip(from) {
                    *into += from;
                }
            }
        }
        sum
    }

    /// Irradiance ÷ π on a surface facing the unit vector `direction`.
    pub fn evaluate(&self, direction: [f32; 3]) -> [f32; 3] {
        let basis = basis(direction.map(f64::from));
        let mut out = [0.0f64; 3];
        for (coefficient, basis) in self.0.iter().zip(basis) {
            for (out, coefficient) in out.iter_mut().zip(coefficient) {
                *out += f64::from(*coefficient) * basis;
            }
        }
        out.map(|value| value as f32)
    }

    fn of(integral: &[[f64; 3]; 9]) -> Harmonics {
        let mut out = Harmonics::default();
        for ((out, integral), folded) in out.0.iter_mut().zip(integral).zip(FOLDED) {
            *out = integral.map(|value| (value * folded) as f32);
        }
        out
    }
}

/// The direction face `face` (+X, -X, +Y, -Y, +Z, -Z) of a cube is looked up in at `s` right and `t` down from its
/// middle, each -1 to 1 at its edges. Not a unit vector: the face is one away.
pub fn face_direction(face: u32, s: f64, t: f64) -> [f64; 3] {
    match face {
        0 => [1.0, -t, -s],
        1 => [-1.0, -t, s],
        2 => [s, 1.0, t],
        3 => [s, -1.0, -t],
        4 => [s, -t, 1.0],
        _ => [-s, -t, -1.0],
    }
}

/// The unit vector a panorama is looked up in at `u` from its left edge and `v` from its top, each 0 to 1: its middle
/// is +Z (forward), a quarter of its width right of that +X, its top row +Y. Babylon's `panoramaToCubemap.js` as its
/// faces are then bound, whose `PI` over the image's halves gives the same.
pub fn panorama_direction(u: f64, v: f64) -> [f64; 3] {
    let (phi, theta) = ((u - 0.5) * 2.0 * PI, v * PI);
    let across = libm::sin(theta);
    [
        across * libm::sin(phi),
        libm::cos(theta),
        across * libm::cos(phi),
    ]
}

/// The light of half `bits` as the harmonics take it.
fn light(bits: u16) -> f64 {
    let magnitude = bits & 0x7fff;
    if bits & 0x8000 != 0 || magnitude > 0x7c00 {
        return 0.0;
    }
    // the half's exponent and mantissa in a float's places, and the difference of the two biases
    let value = f32::from_bits(u32::from(magnitude) << 13) * f32::from_bits((127 + 112) << 23);
    f64::from(value.min(LIGHT_MOST))
}

/// The light of texel `at` of `data`, `rgba16float` texels.
fn texel(data: &[u8], at: usize) -> [f64; 3] {
    let Some(texel) = data.get(at * 8..at * 8 + 6) else {
        return [0.0; 3];
    };
    [0, 2, 4].map(|c| light(u16::from_le_bytes([texel[c], texel[c + 1]])))
}

/// What layer `face` of a cube adds, its `side` × `side` texels in `data` (`rgba16float`, rows from the top).
pub fn face(face: u32, side: u32, data: &[u8]) -> Harmonics {
    face_of(face, side, |at, _| texel(data, at))
}

/// What face `face` of a cube of `side` texels adds, the light of each given by `light` of its index and its
/// direction (a unit vector). A texel weighs what it covers of the sphere, a face exactly a sixth.
pub fn face_of(face: u32, side: u32, light: impl Fn(usize, [f64; 3]) -> [f64; 3]) -> Harmonics {
    let mut integral = [[0.0f64; 3]; 9];
    let mut covered = 0.0;
    let step = 2.0 / f64::from(side.max(1));
    for y in 0..side {
        let t = (f64::from(y) + 0.5) * step - 1.0;
        for x in 0..side {
            let s = (f64::from(x) + 0.5) * step - 1.0;
            let near = 1.0 / libm::sqrt(1.0 + s * s + t * t);
            let weight = near * near * near;
            covered += weight;
            let direction = face_direction(face, s, t).map(|axis| axis * near);
            let light = light(y as usize * side as usize + x as usize, direction);
            for (sum, basis) in integral.iter_mut().zip(basis(direction)) {
                for (sum, light) in sum.iter_mut().zip(light) {
                    *sum += light * basis * weight;
                }
            }
        }
    }
    let scale = if covered > 0.0 { 2.0 * PI / 3.0 / covered } else { 0.0 };
    for sum in integral.iter_mut().flatten() {
        *sum *= scale;
    }
    Harmonics::of(&integral)
}

/// What a panorama of `width` × `height` texels in `data` (`rgba16float`, the top row first) projects to. A row is
/// summed against the sine and cosine of its longitudes, then weighed by its band of the sphere.
pub fn panorama(width: u32, height: u32, data: &[u8]) -> Harmonics {
    let mut integral = [[0.0f64; 3]; 9];
    let around = 2.0 * PI / f64::from(width.max(1));
    let (turn_sin, turn_cos) = (libm::sin(around), libm::cos(around));
    let first = around * 0.5 - PI;
    let start = (libm::sin(first), libm::cos(first));
    for row in 0..height {
        let edge = |row: u32| libm::cos(PI * f64::from(row) / f64::from(height));
        let weight = around * (edge(row) - edge(row + 1));
        let [_, y, _] = panorama_direction(0.5, (f64::from(row) + 0.5) / f64::from(height));
        let across = libm::sqrt((1.0 - y * y).max(0.0));
        // the row's light against 1, sin, cos, sin·cos and cos²
        let mut sums = [[0.0f64; 3]; 5];
        let (mut sin, mut cos) = start;
        for column in 0..width {
            let light = texel(data, row as usize * width as usize + column as usize);
            for (c, light) in light.into_iter().enumerate() {
                sums[0][c] += light;
                sums[1][c] += light * sin;
                sums[2][c] += light * cos;
                sums[3][c] += light * sin * cos;
                sums[4][c] += light * cos * cos;
            }
            (sin, cos) = (
                sin * turn_cos + cos * turn_sin,
                cos * turn_cos - sin * turn_sin,
            );
        }
        for c in 0..3 {
            let [one, sin, cos, sin_cos, cos_cos] = sums.map(|sum| sum[c] * weight);
            let square = across * across;
            let row = [
                one,
                y * one,
                across * cos,
                across * sin,
                across * y * sin,
                across * y * cos,
                3.0 * square * cos_cos - one,
                square * sin_cos,
                square * (one - cos_cos) - y * y * one,
            ];
            for (sum, row) in integral.iter_mut().zip(row) {
                sum[c] += row;
            }
        }
    }
    Harmonics::of(&integral)
}
