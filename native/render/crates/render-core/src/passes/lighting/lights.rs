//! The suns and the ambient light of a frame's row, from the light table (14) as `frame/lightRows.ts` writes it.
//!
//! **The sun** is the live, enabled directional row flagged `MAIN` (the brightest of those), else the brightest
//! (`worldSun`'s rule; `lights/mod.rs` keeps the same); its direction the row's (where the light travels), its radiance
//! the row's linear colour times its intensity. **The ambient light** is every live, enabled ambient row, their
//! radiances summed (each is a hemispheric light of equal sky and ground colours along +Y, whose diffuse and specular
//! terms are linear in its colour, so the sum is exactly Babylon's lights drawn one by one).
//!
//! **A World with no light on gets Babylon's default rig** (`render/babylon/defaultRig.ts`,
//! `lighting.ts` 645-651: the default lights are on exactly while no Light component is on): a hemispheric ambient of
//! 0.35 along +Y with a white ground colour and a white sun of intensity 1 along `(-4, -10, 6)` normalised, its specular
//! white. The rule is here, not in the host's rows: the default lights are not components, and rows for them would be
//! seen by every reader of the table (the lights stage's lists, the editor's owner column, the shadow work) as lights
//! the World has. Babylon's SPECULARTERM ([`flag::SPECULAR`]) is on while any live light but an ambient one has a colour that is not black
//! (a point, spot or directional light's specular is its colour, `lighting.ts` 1138; an ambient's is black, 1136), or
//! while the default rig lights the World. **A row whose `layer_mask` is 0 lights nothing**: it is passed over when the
//! sun is chosen, the ambients summed and the specular term judged (Babylon's light then excludes every mesh,
//! `layerMasks.ts` 44-50, `Lights/light.js` 429-430), but it still counts as a Light that is on, so the default rig
//! stays off (Babylon's `on`, `lighting.ts` 527, 566 and 645-651, reads no mask: a World whose every light is masked
//! off draws unlit). Any other mask lights every draw until the shader applies a sun's layers (`Sun::which` z).
//!
//! The row has room for four suns and holds one: the others, their maps and the layers are task D9a's.

use render_abi::tables::{light_flags, light_kind};
use render_abi::Light;
use render_shader::lighting::{flag, sun_shadow_of, LightingRow, ShadowsInputs, Sun};

use crate::FrameContext;

/// Babylon's default rig (`render/babylon/defaultRig.ts`, `DEFAULT_RIG`): the ambient light's intensity (white sky and
/// ground colours, along +Y) and the sun's (white, along [`default_sun_direction`]).
const DEFAULT_AMBIENT: f32 = 0.35;
const DEFAULT_SUN: f32 = 1.0;

/// `DEFAULT_SUN`'s direction: `new Vector3(-4, -10, 6).normalize()` as Babylon computes it (doubles, each component
/// times the reciprocal of the length, `Vector3.normalizeFromLength`), sent as 32-bit floats.
fn default_sun_direction() -> [f32; 3] {
    let (x, y, z) = (-4.0f64, -10.0f64, 6.0f64);
    let scale = 1.0 / libm::sqrt(x * x + y * y + z * z);
    [(x * scale) as f32, (y * scale) as f32, (z * scale) as f32]
}

/// Writes the suns and the ambient light into `row` from the frame's light table (14): see the module's notes. The
/// suns' maps are those of `shadows`, what the cascade pass gives this frame. No allocation.
pub(super) fn pack(row: &mut LightingRow, shadows: &ShadowsInputs, frame: &FrameContext) {
    let scene = &frame.scene;
    let rows = scene.rows(Light::DESC.id) as usize;
    let lights = scene.lights();
    // SAFETY: inside `execute_frame`, after the `plan` that published the scene's tables; the light rows are the host's
    // and nothing writes them before the next `frame_begin`.
    let (flags, kinds, masks, directions, colours, intensities) = unsafe {
        (
            lights.column(Light::flags),
            lights.column(Light::kind),
            lights.column(Light::layer_mask),
            lights.column(Light::direction),
            lights.column(Light::color),
            lights.column(Light::intensity),
        )
    };
    let rows = rows
        .min(flags.len())
        .min(kinds.len())
        .min(masks.len())
        .min(directions.len())
        .min(colours.len())
        .min(intensities.len());
    let (mut any, mut specular) = (false, false);
    // the sun: (row, brightness) of the brightest flagged `MAIN`, and of the brightest
    let (mut flagged, mut brightest): (Option<(usize, f32)>, Option<(usize, f32)>) = (None, None);
    let mut ambient = [0.0f32; 3];
    let mut ambient_direction: Option<[f32; 3]> = None;
    for light in 1..rows {
        let bits = flags[light];
        if bits & light_flags::LIVE == 0 {
            continue;
        }
        // a light whose layer mask is 0 lights no mesh (Babylon excludes every layer, `layerMasks.ts` 46-47, so
        // `canAffectMesh` is false, `Lights/light.js` 429-430, and no material counts it, its specular included); it
        // is still a Light that is on, so the default rig stays off (`lighting.ts` 527 and 566: `on` reads no mask)
        if masks[light] == 0 {
            any |= bits & light_flags::ENABLED != 0;
            continue;
        }
        let kind = kinds[light];
        let colour = colours[light];
        // Babylon keeps a Light that is off at zero intensity: its specular colour still turns the term on
        if kind != light_kind::AMBIENT && (colour[0] != 0.0 || colour[1] != 0.0 || colour[2] != 0.0)
        {
            specular = true;
        }
        if bits & light_flags::ENABLED == 0 {
            continue;
        }
        any = true;
        let intensity = intensities[light].max(0.0);
        match kind {
            light_kind::DIRECTIONAL => {
                // the row's colour is linear: its luminance times the intensity (`frame/lightRows.ts`' importance)
                let bright =
                    intensity * (0.2126 * colour[0] + 0.7152 * colour[1] + 0.0722 * colour[2]);
                if brightest.is_none_or(|(_, b)| bright > b) {
                    brightest = Some((light, bright));
                }
                if bits & light_flags::MAIN != 0 && flagged.is_none_or(|(_, b)| bright > b) {
                    flagged = Some((light, bright));
                }
            }
            light_kind::AMBIENT => {
                for (sum, c) in ambient.iter_mut().zip(colour) {
                    *sum += c * intensity;
                }
                if ambient_direction.is_none() {
                    ambient_direction =
                        Some([directions[light][0], directions[light][1], directions[light][2]]);
                }
            }
            _ => {}
        }
    }
    if !any {
        let [x, y, z] = default_sun_direction();
        row.suns[0] = Sun {
            direction: [x, y, z, Sun::RADIUS],
            radiance: [DEFAULT_SUN, DEFAULT_SUN, DEFAULT_SUN, 0.0],
            which: [0, 0, u32::MAX, 0],
        };
        row.counts[0] |= flag::SPECULAR;
        row.counts[1] = 1;
        row.ambient_direction = [0.0, 1.0, 0.0, 0.0];
        row.ambient_radiance = [DEFAULT_AMBIENT, DEFAULT_AMBIENT, DEFAULT_AMBIENT, 0.0];
        return;
    }
    let sun = flagged.or(brightest);
    if let Some((light, _)) = sun {
        let d = directions[light];
        let c = colours[light];
        let i = intensities[light].max(0.0);
        let length = libm::sqrtf(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
        let [x, y, z] = if length > 0.0 && length.is_finite() {
            [d[0], d[1], d[2]]
        } else {
            [0.0, -1.0, 0.0]
        };
        let slot = sun_shadow_of(shadows, Some(light as u32));
        row.suns[0] = Sun {
            direction: [x, y, z, Sun::RADIUS],
            radiance: [c[0] * i, c[1] * i, c[2] * i, 0.0],
            which: [light as u32, slot, masks[light], 0],
        };
        row.counts[1] = 1;
    }
    if specular {
        row.counts[0] |= flag::SPECULAR;
    }
    // the shader reads the ambient direction as it is: of length 1 (+Y where the row has none)
    let [x, y, z] = ambient_direction
        .and_then(|d| {
            let length = libm::sqrtf(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
            (length > 0.0 && length.is_finite())
                .then(|| [d[0] / length, d[1] / length, d[2] / length])
        })
        .unwrap_or([0.0, 1.0, 0.0]);
    row.ambient_direction = [x, y, z, 0.0];
    row.ambient_radiance = [ambient[0], ambient[1], ambient[2], 0.0];
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_sun_is_babylons_normalised_vector() {
        // (-4, -10, 6) / √152: √152 = 12.328828005937952
        let d = default_sun_direction();
        assert_eq!(
            d,
            [
                (-4.0 / 12.328828005937952f64) as f32,
                (-10.0 / 12.328828005937952f64) as f32,
                (6.0 / 12.328828005937952f64) as f32
            ]
        );
    }
}
