//! The `Lighting` uniform (binding 0), written as `lighting/group.wgsl` reads it.

use super::SHADOW_LIGHTS;

/// Bytes of the `Lighting` uniform (`struct Lighting`: four `vec4f`).
pub const LIGHTING_BYTES: usize = 64;

/// Byte offsets in the `Lighting` uniform: the four members (`vec4f` each) and the scalars packed in their `w`.
pub mod lighting_offset {
    /// `sun_direction.xyz`: the direction the sun's light travels, world space, as given (not normalised: the shader
    /// normalises it and reads its length as the light's distance, as Babylon does).
    pub const SUN_DIRECTION: usize = 0;
    /// `sun_direction.w`: the sun's radius (Babylon's `Light.radius`).
    pub const SUN_RADIUS: usize = 12;
    /// `sun_radiance.rgb`: the sun's linear colour times its intensity.
    pub const SUN_RADIANCE: usize = 16;
    /// `sun_radiance.w`: 1 when the lights have a specular term (Babylon's SPECULARTERM), 0 otherwise.
    pub const SUN_SPECULAR: usize = 28;
    /// `ambient_direction.xyz`: the ambient light's direction, of length 1.
    pub const AMBIENT_DIRECTION: usize = 32;
    /// `ambient_direction.w`: the sun's slot in the `Shadows` block plus one, 0 when the sun has no cascades
    /// ([`super::LightingInputs::sun_shadow`]), as an `f32` (exact: at most [`super::SHADOW_LIGHTS`]).
    pub const SUN_SHADOW: usize = 44;
    /// `ambient_radiance.rgb`: the ambient light's linear colour times its intensity (sky and ground alike). w: 0.
    pub const AMBIENT_RADIANCE: usize = 48;
}

/// The inputs of the `Lighting` uniform: plain values, as the frame's light rows give them.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LightingInputs {
    /// The direction the sun's light travels (minus the direction to the sun), world space; any length but 0.
    pub sun_direction: [f32; 3],
    /// The sun's radius (Babylon's `Light.radius`: [`Self::BABYLON_SUN_RADIUS`] by default).
    pub sun_radius: f32,
    /// The sun's linear colour times its intensity; black when there is no sun.
    pub sun_radiance: [f32; 3],
    /// Whether the sun's specular colour is not black (Babylon's SPECULARTERM: without it no light has a specular
    /// term, the ambient light's included).
    pub sun_specular: bool,
    /// The ambient light's direction, of length 1 (Babylon normalises a hemispheric light's, hemisphericLight.pure.js
    /// 87-88; the engine's is +Y).
    pub ambient_direction: [f32; 3],
    /// The ambient light's linear colour times its intensity; black when there is none.
    pub ambient_radiance: [f32; 3],
    /// The sun's slot in the `Shadows` block plus one (its cascades' light: [`sun_shadow_of`]), 0 when the sun has no
    /// cascades: the light whose shadow multiplies the sun's terms.
    pub sun_shadow: u32,
}

impl LightingInputs {
    /// Babylon's default `Light.radius` (light.js 252), which the engine never sets.
    pub const BABYLON_SUN_RADIUS: f32 = 0.00001;
}

fn put(out: &mut [u8; LIGHTING_BYTES], offset: usize, value: f32) {
    out[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
}

fn put3(out: &mut [u8; LIGHTING_BYTES], offset: usize, value: [f32; 3]) {
    for (i, v) in value.iter().enumerate() {
        put(out, offset + 4 * i, *v);
    }
}

/// Writes the `Lighting` uniform's bytes (little-endian f32, WebGPU's) for `inputs` into `out`, every byte of it (the
/// unused `w` word 0; the sun's shadow slot at most [`SHADOW_LIGHTS`]). No allocation. Both directions are written as given: the sun's may have any length (the
/// shader normalises it), the ambient light's must have length 1 (the shader's wrapped NdotL reads it as it is).
pub fn pack_lighting(inputs: &LightingInputs, out: &mut [u8; LIGHTING_BYTES]) {
    put3(out, lighting_offset::SUN_DIRECTION, inputs.sun_direction);
    put(out, lighting_offset::SUN_RADIUS, inputs.sun_radius);
    put3(out, lighting_offset::SUN_RADIANCE, inputs.sun_radiance);
    put(
        out,
        lighting_offset::SUN_SPECULAR,
        if inputs.sun_specular { 1.0 } else { 0.0 },
    );
    put3(
        out,
        lighting_offset::AMBIENT_DIRECTION,
        inputs.ambient_direction,
    );
    put(
        out,
        lighting_offset::SUN_SHADOW,
        inputs.sun_shadow.min(SHADOW_LIGHTS as u32) as f32,
    );
    put3(
        out,
        lighting_offset::AMBIENT_RADIANCE,
        inputs.ambient_radiance,
    );
    put(out, lighting_offset::AMBIENT_RADIANCE + 12, 0.0);
}
