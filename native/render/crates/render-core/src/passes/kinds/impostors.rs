//! A model's impostor cards (`batch_flags::IMPOSTOR`: the batch a level past a model's last mesh level draws; task
//! D14, part 2): the vertex stage of their draws, a card turned to what the view looks from, and the three baked views
//! blended with parallax and dithered coverage (Babylon's `impostorMaterial.ts`; the shading is
//! `src/engine/render/impostorShading.ts`). **A stub** (CM3's seam S0i): it holds the module's place in the table
//! (`super::BuiltIn`, before the mesh kinds, whose ranges it will claim) and its key kind (`key::IMPOSTORS`), and
//! claims and draws nothing: an impostor batch is drawn by the mesh kinds as it is today, as the mesh it carries.
//!
//! A kind of draws alone, as the crowds' cards are (`crowd_cards.rs`, the nearest kind): no pass, no pass name and no
//! range of pipeline keys; its draws go to the frame's record-drawing passes. Task D14 fills this file and no other in
//! `passes/`: [`Kind::range_draws`] and [`Kind::caster_range_draws`] for the impostor batches' ranges, its chunks
//! ([`Kind::hooks`], `shaders/kinds/impostor*.wgsl`), and its atlas as the draw's own textures (a 2D array in slot 10
//! where it states one: [`Kind::draw_textures`], the same seam).

use super::{key, Kind};

/// A model's impostor cards.
#[derive(Clone, Copy, Debug, Default)]
pub struct Impostors;

impl Kind for Impostors {
    const NAME: &'static str = "impostors";
    const KEY: u8 = key::IMPOSTORS;
}
