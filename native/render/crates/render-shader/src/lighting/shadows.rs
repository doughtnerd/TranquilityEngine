//! The `Shadows` uniform (binding 3), the cascaded suns' receiver values: the contract of seam S0a (milestone CM2),
//! written as `lighting/cascades.wgsl` reads it.

/// The cascaded lights the `Shadows` uniform holds (`FrameSettings.cascaded_lights` at most, `CASCADED_LIGHTS_MOST`).
pub const SHADOW_LIGHTS: usize = 4;
/// The cascades a light of the `Shadows` uniform holds (`CASCADES_MOST`).
pub const SHADOW_CASCADES: usize = 4;
/// Bytes of one light in the `Shadows` uniform (`struct ShadowLight`).
pub const SHADOW_LIGHT_BYTES: usize = 400;
/// Bytes of the `Shadows` uniform (`struct Shadows`: a `vec4u` of counts, then [`SHADOW_LIGHTS`] lights).
pub const SHADOWS_BYTES: usize = 16 + SHADOW_LIGHTS * SHADOW_LIGHT_BYTES;

/// Byte offsets in the `Shadows` uniform. A light's members are at [`LIGHTS`](shadows_offset::LIGHTS) plus its slot
/// times [`super::SHADOW_LIGHT_BYTES`] plus the member's offset below.
pub mod shadows_offset {
    /// `counts.x`: the cascaded lights the block holds this frame, 0 to [`super::SHADOW_LIGHTS`]; y, z, w 0.
    pub const COUNT: usize = 0;
    /// `lights`: the first light's slot. Slot 0 is the frame's main light (`light_flags::MAIN`) when it has cascades,
    /// the others follow in light row order, as the cascade view rows do.
    pub const LIGHTS: usize = 16;
    /// `matrices`: a cascade's light matrix a cascade (column-major `mat4x4f`), Babylon's `lightMatrix{X}[i]`
    /// (`CascadedShadowGenerator.getCSMTransformMatrix`): the cascade view row's `view_projection`.
    pub const MATRICES: usize = 0;
    /// `view_frustum_z`: a cascade's far split a lane, view space (Babylon's `viewFrustumZ{X}`): `CascadeView.split` y.
    pub const VIEW_FRUSTUM_Z: usize = 256;
    /// `frustum_lengths`: a cascade's far less near split a lane (Babylon's `frustumLengths{X}`).
    pub const FRUSTUM_LENGTHS: usize = 272;
    /// `light_size_uv_correction`: two `vec4f`, a cascade's `vec2` (x, y) each half (cascades 0 and 1 in the first,
    /// 2 and 3 in the second): Babylon's `lightSizeUVCorrection{X}`, PCSS's.
    pub const LIGHT_SIZE_UV_CORRECTION: usize = 288;
    /// `depth_correction`: a cascade's depth correction a lane (Babylon's `depthCorrection{X}`), PCSS's.
    pub const DEPTH_CORRECTION: usize = 320;
    /// `info`: Babylon's `shadowsInfo{X}`: PCF (darkness, map size, 1 / map size, frustum edge falloff); PCSS
    /// (darkness, 1 / map size, contact hardening light size UV ratio times the map size, frustum edge falloff).
    pub const INFO: usize = 336;
    /// `depth_values`: x Babylon's `depthValues{X}.x` (the light's near, `minZ`), y its `.y` (`minZ + maxZ`), z the
    /// cascade blend factor (`cascadeBlendFactor{X}`: 1 / the blend share, 10,000 with no blend), w the penumbra
    /// darkness (`penumbraDarkness{X}`, PCSS's).
    pub const DEPTH_VALUES: usize = 352;
    /// `params`, four `u32`: x the light's cascades (1 to [`super::SHADOW_CASCADES`]), y its first layer in
    /// `shadow_cascades`, z its filter (`shadow_filter`: 0 PCF, 1 PCSS), w PCF's kernel (0 one tap, 1 three by three, 2
    /// five by five: Babylon's `PCF1`, `PCF3`, `PCF5`, the light's softness through `lighting.ts`' `shadowKernel`).
    pub const PARAMS: usize = 368;
    /// `light`, four `u32`: x the light's row in the light table (14); y 1 for a plain directional map (task C18: one
    /// layer, `first_layer`, read as Babylon's `ShadowGenerator` receiver reads it, matrix 0 its transform), 0 for
    /// cascades; z the light's normal bias, metres (an `f32`'s bits), which the receiver takes off along the pixel's plane;
    /// w 0.
    pub const LIGHT: usize = 384;
}

/// One cascaded light of the `Shadows` uniform: plain values, as the shadow pass (task C17) gives them from the cascade
/// view rows task F8 wrote. Every field is written as given.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ShadowLightInputs {
    /// A cascade's light matrix, column-major, a cascade ([`shadows_offset::MATRICES`]).
    pub matrices: [[f32; 16]; SHADOW_CASCADES],
    /// A cascade's far split in view space ([`shadows_offset::VIEW_FRUSTUM_Z`]).
    pub view_frustum_z: [f32; SHADOW_CASCADES],
    /// A cascade's far less near split ([`shadows_offset::FRUSTUM_LENGTHS`]).
    pub frustum_lengths: [f32; SHADOW_CASCADES],
    /// A cascade's PCSS light size correction ([`shadows_offset::LIGHT_SIZE_UV_CORRECTION`]).
    pub light_size_uv_correction: [[f32; 2]; SHADOW_CASCADES],
    /// A cascade's PCSS depth correction ([`shadows_offset::DEPTH_CORRECTION`]).
    pub depth_correction: [f32; SHADOW_CASCADES],
    /// Babylon's `shadowsInfo` ([`shadows_offset::INFO`]).
    pub info: [f32; 4],
    /// The light's near and near plus far ([`shadows_offset::DEPTH_VALUES`] x and y).
    pub depth_values: [f32; 2],
    /// The cascade blend factor ([`shadows_offset::DEPTH_VALUES`] z).
    pub cascade_blend_factor: f32,
    /// PCSS's penumbra darkness ([`shadows_offset::DEPTH_VALUES`] w).
    pub penumbra_darkness: f32,
    /// The light's cascades, first layer, filter and PCF kernel ([`shadows_offset::PARAMS`]).
    pub cascade_count: u32,
    pub first_layer: u32,
    pub filter: u32,
    pub kernel: u32,
    /// The light's row in the light table ([`shadows_offset::LIGHT`] x).
    pub light: u32,
    /// 1: a plain directional map, not cascades ([`shadows_offset::LIGHT`] y).
    pub plain: u32,
    /// `Light.shadowNormalBias`, metres ([`shadows_offset::LIGHT`] z).
    pub normal_bias: f32,
}

/// The `Shadows` uniform's inputs. [`Default`]: no cascaded light, every value 0, what the colour pass writes until
/// the shadow pass gives it lights.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ShadowsInputs {
    /// The lights in use, 0 to [`SHADOW_LIGHTS`]; the slots after them are written as given (zero by default) and
    /// never read.
    pub count: u32,
    pub lights: [ShadowLightInputs; SHADOW_LIGHTS],
}

fn put_at(out: &mut [u8], offset: usize, value: [u8; 4]) {
    out[offset..offset + 4].copy_from_slice(&value);
}

/// Writes the `Shadows` uniform's bytes (little-endian, WebGPU's) for `inputs` into `out`, every byte of it (the
/// unused lanes 0). No allocation.
pub fn pack_shadows(inputs: &ShadowsInputs, out: &mut [u8; SHADOWS_BYTES]) {
    out[..shadows_offset::LIGHTS].fill(0);
    put_at(out, shadows_offset::COUNT, inputs.count.to_le_bytes());
    for (slot, light) in inputs.lights.iter().enumerate() {
        let base = shadows_offset::LIGHTS + slot * SHADOW_LIGHT_BYTES;
        let at = |member: usize, lane: usize| base + member + 4 * lane;
        for (cascade, matrix) in light.matrices.iter().enumerate() {
            for (k, v) in matrix.iter().enumerate() {
                put_at(
                    out,
                    at(shadows_offset::MATRICES, 16 * cascade + k),
                    v.to_le_bytes(),
                );
            }
        }
        for cascade in 0..SHADOW_CASCADES {
            put_at(
                out,
                at(shadows_offset::VIEW_FRUSTUM_Z, cascade),
                light.view_frustum_z[cascade].to_le_bytes(),
            );
            put_at(
                out,
                at(shadows_offset::FRUSTUM_LENGTHS, cascade),
                light.frustum_lengths[cascade].to_le_bytes(),
            );
            put_at(
                out,
                at(shadows_offset::DEPTH_CORRECTION, cascade),
                light.depth_correction[cascade].to_le_bytes(),
            );
            for (k, v) in light.light_size_uv_correction[cascade].iter().enumerate() {
                put_at(
                    out,
                    at(shadows_offset::LIGHT_SIZE_UV_CORRECTION, 2 * cascade + k),
                    v.to_le_bytes(),
                );
            }
        }
        for (k, v) in light.info.iter().enumerate() {
            put_at(out, at(shadows_offset::INFO, k), v.to_le_bytes());
        }
        let depth_values = [
            light.depth_values[0],
            light.depth_values[1],
            light.cascade_blend_factor,
            light.penumbra_darkness,
        ];
        for (k, v) in depth_values.iter().enumerate() {
            put_at(out, at(shadows_offset::DEPTH_VALUES, k), v.to_le_bytes());
        }
        let params = [
            light.cascade_count,
            light.first_layer,
            light.filter,
            light.kernel,
        ];
        for (k, v) in params.iter().enumerate() {
            put_at(out, at(shadows_offset::PARAMS, k), v.to_le_bytes());
        }
        let ids = [light.light, light.plain, light.normal_bias.to_bits(), 0];
        for (k, v) in ids.iter().enumerate() {
            put_at(out, at(shadows_offset::LIGHT, k), v.to_le_bytes());
        }
    }
}

/// What [`super::Sun::which`] y holds for the sun of the light table's row `sun_row`: the slot of
/// `inputs` (the shadowed suns in use: cascades, or a plain map, which has one) whose light is that row, plus one; 0
/// when the sun has no map (or there is no sun row: the default rig's).
pub fn sun_shadow_of(inputs: &ShadowsInputs, sun_row: Option<u32>) -> u32 {
    let Some(row) = sun_row else {
        return 0;
    };
    let count = (inputs.count as usize).min(SHADOW_LIGHTS);
    inputs.lights[..count]
        .iter()
        .position(|light| light.cascade_count > 0 && light.light == row)
        .map_or(0, |slot| slot as u32 + 1)
}
