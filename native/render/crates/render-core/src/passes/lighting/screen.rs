//! The layer numbers: which layer of `screen_light` and of `screen_bits` holds each term a pass worked out a pixel
//! before the lit passes, −1 for a term nothing made. The layers a frame has are packed, in the order of the enums
//! below, so the textures are as deep as the terms are many: [`ScreenLayers`] is what the makers and the row agree by.

use render_shader::lighting::{LightingRow, ABSENT_LAYER};

/// A term in a layer of `screen_light` (`Rgba16Float`; `graph::names::SCREEN_LIGHT`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LightLayer {
    /// Ambient occlusion (D11c).
    Occlusion,
    /// Contact shadows, a light a channel, four of them (D11c; ruling R163).
    Contact,
    /// The suns' mask of the virtual shadow map (D8b).
    SunMask,
    /// The many lights' diffuse and specular (D8c).
    ManyDiffuse,
    ManySpecular,
    /// Global illumination's irradiance and radiance (D8c).
    IndirectDiffuse,
    IndirectSpecular,
    /// Planar reflections (D13c).
    Planar,
}

/// A term in a layer of `screen_bits` (`Rgba32Uint`; `kinds::decals::PACKED`, which the decals' resolve makes with
/// one layer. The task that brings the local mask makes it with [`ScreenLayers::counts`]' second number of layers).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BitsLayer {
    /// The resolved decals (D15a; ADR 0785), by target set: `super::setup` puts them in.
    Decals,
    /// The local lights' mask of the virtual shadow map (D8b).
    LocalMask,
}

/// The terms a frame has. [`Default`]: none.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ScreenLayers {
    light: u32,
    bits: u32,
}

/// The layer of the term at place `at` among the terms `held`.
const fn layer(held: u32, at: u32) -> i32 {
    if held & 1 << at == 0 {
        ABSENT_LAYER
    } else {
        (held & ((1 << at) - 1)).count_ones() as i32
    }
}

impl ScreenLayers {
    /// The terms with `term` too.
    pub const fn light(self, term: LightLayer) -> Self {
        ScreenLayers { light: self.light | 1 << term as u32, ..self }
    }

    /// The terms with `term` too.
    pub const fn bits(self, term: BitsLayer) -> Self {
        ScreenLayers { bits: self.bits | 1 << term as u32, ..self }
    }

    /// The layer of `screen_light` `term` is written to and read from, [`ABSENT_LAYER`] for one the frame has not.
    pub const fn light_layer(self, term: LightLayer) -> i32 {
        layer(self.light, term as u32)
    }

    /// The same of `screen_bits`.
    pub const fn bits_layer(self, term: BitsLayer) -> i32 {
        layer(self.bits, term as u32)
    }

    /// The layers `screen_light` and `screen_bits` have.
    pub const fn counts(self) -> [u32; 2] {
        [self.light.count_ones(), self.bits.count_ones()]
    }
}

/// Writes the layers into `row`.
pub(super) fn pack(row: &mut LightingRow, layers: ScreenLayers) {
    use LightLayer::{
        Contact, IndirectDiffuse, IndirectSpecular, ManyDiffuse, ManySpecular, Occlusion, Planar, SunMask,
    };
    let light = |term| layers.light_layer(term);
    row.screen_shadow = [light(Occlusion), light(Contact), light(SunMask), ABSENT_LAYER];
    row.screen_indirect =
        [light(ManyDiffuse), light(ManySpecular), light(IndirectDiffuse), light(IndirectSpecular)];
    let (decals, mask) = (layers.bits_layer(BitsLayer::Decals), layers.bits_layer(BitsLayer::LocalMask));
    row.screen_other = [light(Planar), decals, mask, ABSENT_LAYER];
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_layers_a_frame_has_are_packed_in_the_terms_order_and_the_rest_are_absent() {
        let mut row = LightingRow::NONE;
        pack(&mut row, ScreenLayers::default());
        assert_eq!(row, LightingRow::NONE);
        // asked for in another order than they stand in
        let layers = ScreenLayers::default()
            .light(LightLayer::Planar)
            .bits(BitsLayer::LocalMask)
            .light(LightLayer::Occlusion)
            .light(LightLayer::IndirectDiffuse);
        pack(&mut row, layers);
        assert_eq!(row.screen_shadow, [0, -1, -1, -1]);
        assert_eq!(row.screen_indirect, [-1, -1, 1, -1]);
        assert_eq!(row.screen_other, [2, -1, 0, -1]);
        assert_eq!(layers.counts(), [3, 1]);
    }
}
