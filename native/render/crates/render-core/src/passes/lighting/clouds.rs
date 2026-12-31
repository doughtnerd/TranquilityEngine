//! The clouds' part of the row: where their shadow map lies on the ground, and which of the row's suns it is of
//! (`lighting/clouds.wgsl`). The sky's module draws the map (`passes/sky/`, task D12b) and says where ([`CloudShadow`]).

use render_shader::lighting::LightingRow;

/// The clouds' shadow of a frame.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CloudShadow {
    /// The middle of its map, x and z, origin-relative, and its side in metres.
    pub middle: [f32; 2],
    pub extent: f32,
    /// The way to the light that it is of, of length 1, above the horizon.
    pub toward: [f32; 3],
    /// The height of the World's origin over the ground the map lies on.
    pub ground: f32,
}

/// The cosine of the angle within which a sun of the row is the light the shadow is of: two degrees. The host gives a
/// sky's sun as a light of the World, whose direction may be a frame older than the sky's.
const SAME: f32 = 0.9994;

/// Writes the clouds' shadow into `row`, after its suns. A World lit by none that the sky's is has none.
pub(super) fn pack(row: &mut LightingRow, shadow: Option<&CloudShadow>) {
    let Some(shadow) = shadow.filter(|shadow| shadow.toward[1] > 0.0) else {
        return;
    };
    let along = |[x, y, z, _]: [f32; 4]| {
        let [sx, sy, sz] = shadow.toward;
        -(x * sx + y * sy + z * sz) / libm::sqrtf(x * x + y * y + z * z).max(f32::MIN_POSITIVE)
    };
    let Some(sun) = row.suns[..row.counts[1] as usize].iter().position(|sun| along(sun.direction) > SAME) else {
        return;
    };
    let [x, y, z] = shadow.toward;
    row.clouds = [shadow.middle[0], shadow.middle[1], 1.0 / shadow.extent, sun as f32];
    row.cloud_sun = [x / y, z / y, shadow.ground, 0.0];
}

#[cfg(test)]
mod tests {
    use super::*;
    use render_shader::lighting::Sun;

    #[test]
    fn the_shadow_is_of_the_sun_the_sky_has_whichever_it_is() {
        let shadow = CloudShadow { middle: [3.0, 4.0], extent: 100.0, toward: [0.6, 0.8, 0.0], ground: 7.0 };
        let mut row = LightingRow::NONE;
        row.suns[1] = Sun { direction: [-1.2, -1.6, 0.01, 0.0], ..Sun::NONE };
        row.counts[1] = 2;
        pack(&mut row, Some(&shadow));
        assert_eq!((row.clouds, row.cloud_sun), ([3.0, 4.0, 0.01, 1.0], [0.75, 0.0, 7.0, 0.0]));

        // no light of the World is the sky's, or it is one the row no longer has
        for count in [1, 0] {
            let mut row = LightingRow { clouds: [0.0; 4], cloud_sun: [0.0; 4], ..row };
            row.counts[1] = count;
            pack(&mut row, Some(&shadow));
            assert_eq!((row.clouds, row.cloud_sun), ([0.0; 4], [0.0; 4]));
        }
    }
}
