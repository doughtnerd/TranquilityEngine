//! The layer numbers: which layer of `screen_light` and of `screen_bits` holds each term a pass worked out a pixel
//! before the lit passes, −1 for a term nothing made. The layers a frame has are packed, in the order of the enums
//! below, so the textures are as deep as the terms are many: [`ScreenLayers`] is what the makers and the row agree by.
//!
//! **Adding a term of `screen_light`** (`layouts.md` section 27, "The layers of a texel a pixel"). Its line in
//! [`TERMS`]: the layer and whether a frame asks for it, told from the frame alone. Its pass, before the colour pass,
//! begun with [`light_pass`] in **every target set the geometry pass draws**, on every frame that asks: the layer is
//! cleared to what the term is where nothing made it, so a set or a view without it, and a pipeline that is not ready,
//! need no word anywhere else. Nothing else: the first maker of a frame makes the texture for them all, and the row's
//! layers follow.

use render_device::{ColorLoad, TextureFormat};
use render_shader::lighting::{LightingRow, ABSENT_LAYER};

use super::super::kinds::{ambient_occlusion_asked, contact_shadows};
use super::super::{global_illumination, many_lights, planar};
use super::super::scene::OwnTargets;
use crate::graph::{names, GraphState, PassBuilder, PassKind, Size, Subresource, TextureDecl};
use crate::FrameContext;

/// A term in a layer of `screen_light` (`Rgba16Float`; `graph::names::SCREEN_LIGHT`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LightLayer {
    /// Ambient occlusion (D11c).
    Occlusion,
    /// Contact shadows, a light a channel, four of them (D11c; ruling R163).
    Contact,
    /// The virtual shadow maps' masks (D8b3b; `virtual_shadows/masks.rs`): the sun and the lights of a view's slots 0 to 7.
    SunMask,
    /// And its slots 8 to 15, in a frame where more than eight lights cast shadows.
    LocalMask,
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
/// one layer).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BitsLayer {
    /// The resolved decals (D15a; ADR 0785), by target set: `super::setup` puts them in.
    Decals,
}

/// The terms of `screen_light` that are built, and whether a frame asks for each.
const TERMS: [(LightLayer, fn(&FrameContext) -> bool); 9] = [
    (LightLayer::Occlusion, ambient_occlusion_asked),
    (LightLayer::Contact, contact_shadows::asked),
    (LightLayer::SunMask, |frame| frame.served.any()),
    (LightLayer::LocalMask, |frame| frame.served.any() && frame.served.wide()),
    (LightLayer::ManyDiffuse, many_lights::asked),
    (LightLayer::ManySpecular, many_lights::asked),
    (LightLayer::IndirectDiffuse, global_illumination::asked),
    (LightLayer::IndirectSpecular, global_illumination::asked),
    (LightLayer::Planar, planar::asked),
];

/// The terms of `screen_light` `frame` has.
pub(super) fn terms(frame: &FrameContext) -> ScreenLayers {
    TERMS
        .iter()
        .filter(|(_, asked)| asked(frame))
        .fold(ScreenLayers::default(), |layers, &(term, _)| layers.light(term))
}

/// What a layer holds where nothing made the term: all the light let through by what takes some away, none of what
/// adds some.
const fn absent(term: LightLayer) -> [f64; 4] {
    match term {
        LightLayer::Occlusion | LightLayer::Contact => [1.0; 4],
        // eleven bits set
        LightLayer::SunMask | LightLayer::LocalMask => [2047.0; 4],
        LightLayer::ManyDiffuse
        | LightLayer::ManySpecular
        | LightLayer::IndirectDiffuse
        | LightLayer::IndirectSpecular
        | LightLayer::Planar => [0.0; 4],
    }
}

/// Adds the pass that writes `term`, which `frame` asks for ([`TERMS`]), for target set `set` (0: the shared targets),
/// whose textures are `size`: in the set's graph view, with the term's layer of `screen_light` as its first colour
/// target, cleared to what it is where nothing is drawn. The first of a frame's makers makes the texture.
pub(in crate::passes) fn light_pass<'a>(
    graph: &'a mut GraphState,
    frame: &FrameContext,
    name: &'static str,
    kind: PassKind,
    term: LightLayer,
    set: usize,
    size: Size,
) -> PassBuilder<'a> {
    let view = if set == 0 { 0 } else { OwnTargets::view(set) };
    let layers = terms(frame);
    let made = graph.created_in(names::SCREEN_LIGHT, view);
    let mut pass = graph.add_pass(name);
    pass.view(view).kind(kind);
    if !made {
        let decl = TextureDecl::new(TextureFormat::Rgba16Float, size).layers(layers.counts()[0]);
        pass.create(names::SCREEN_LIGHT, decl);
    }
    // a term a frame does not ask for has no layer: the write is then out of range, and the graph names the pass
    let layer = Subresource::layer(layers.light_layer(term) as u32);
    pass.colour_at(names::SCREEN_LIGHT, layer, ColorLoad::Clear(absent(term)), true);
    pass
}

/// Has `pass`, begun with [`light_pass`], write `term` too, as its next colour target.
pub(in crate::passes) fn also_light(pass: &mut PassBuilder<'_>, frame: &FrameContext, term: LightLayer) {
    let layer = Subresource::layer(terms(frame).light_layer(term) as u32);
    pass.colour_at(names::SCREEN_LIGHT, layer, ColorLoad::Clear(absent(term)), true);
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

/// Writes the layers into `row`, whose other two lanes are the virtual shadow maps' (`super::setup`).
pub(super) fn pack(row: &mut LightingRow, layers: ScreenLayers) {
    use LightLayer::{
        Contact, IndirectDiffuse, IndirectSpecular, LocalMask, ManyDiffuse, ManySpecular, Occlusion, Planar, SunMask,
    };
    let light = |term| layers.light_layer(term);
    row.screen_shadow = [light(Occlusion), light(Contact), light(SunMask), ABSENT_LAYER];
    row.screen_indirect =
        [light(ManyDiffuse), light(ManySpecular), light(IndirectDiffuse), light(IndirectSpecular)];
    row.screen_other = [light(Planar), layers.bits_layer(BitsLayer::Decals), light(LocalMask), ABSENT_LAYER];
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
            .bits(BitsLayer::Decals)
            .light(LightLayer::Occlusion)
            .light(LightLayer::LocalMask)
            .light(LightLayer::IndirectDiffuse);
        pack(&mut row, layers);
        assert_eq!(row.screen_shadow, [0, -1, -1, -1]);
        assert_eq!(row.screen_indirect, [-1, -1, 2, -1]);
        assert_eq!(row.screen_other, [3, 0, 1, -1]);
        assert_eq!(layers.counts(), [4, 1]);
    }
}
