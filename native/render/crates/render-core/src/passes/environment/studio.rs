//! The studio room (ADR 0043, 0075): the light of a World whose environment has no map, by direction. `src/engine/
//! render/studioRoom.ts` is where it is written; the shader draws its cube from the same numbers
//! (`shaders/environment/filter.wgsl`, `studio_radiance`), and this is what its harmonics are projected from.
//!
//! **Its x is turned about** against `studioRadiance`: `babylon/studioEnvironment.ts` writes the picture so, and what
//! Babylon shows has the key light above, in front and to the **left**. The core shows what players see today.

use crate::gpu::harmonics::{self, Harmonics};

/// What the studio's light is of an environment's intensity: `DEFAULT_RIG.studio` (`babylon/defaultRig.ts`). It
/// stands in for a map, dimmer than one.
pub const INTENSITY: f32 = 0.4;

/// A soft box: towards it, its light, and how wide it is.
const BOXES: [([f64; 3], f64, f64); 3] = [
    ([0.5, 0.75, 0.43], 6.0, 0.08),
    ([-0.8, 0.35, 0.5], 2.5, 0.12),
    ([0.1, 0.5, -0.86], 3.0, 0.1),
];

/// The room's light from `direction`, a unit vector its cube is looked up by.
pub fn radiance([x, y, z]: [f64; 3]) -> [f64; 3] {
    let to = [-x, y, z];
    let up = y.max(0.0);
    let mut light = 0.18 + 0.32 * up * up + 0.06 * (-y).max(0.0);
    for (middle, power, width) in BOXES {
        let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        let cosine = dot(to, middle) / libm::sqrt(dot(middle, middle));
        light += power * libm::exp((cosine - 1.0) / width);
    }
    [light, light, light * 0.97]
}

/// The room's harmonics. Its narrowest box is some twenty degrees across: 32 texels a face hold it.
pub fn light() -> Harmonics {
    let mut faces = [Harmonics::default(); 6];
    for (face, made) in faces.iter_mut().enumerate() {
        *made = harmonics::face_of(face as u32, 32, |_, direction| radiance(direction));
    }
    Harmonics::sum(&faces)
}
