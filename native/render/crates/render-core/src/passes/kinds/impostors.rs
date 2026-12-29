//! A model's impostor cards (`batch_flags::IMPOSTOR`: the batch a level past a model's last mesh level draws; task
//! D14, part 2; ADR 0770): the vertex stage of their draws, a card turned to what the view looks from, and the three
//! baked views blended with parallax and dithered coverage, lit as the frame lights any surface. The maths is
//! `src/engine/render/impostorShading.ts`'s, the baker's own (`shaders/kinds/impostor_maths.wgsl`); the path it
//! replaces is Babylon's `impostorMaterial.ts`, which is not the reference where it is wrong (ruling R107: the chunks
//! say where, and what the right answer is).
//!
//! **What an impostor's draw reads**, all of its material row's own (layout revision 12): the row's block with the
//! model's bounding sphere and the atlas's shape, and its own texture slots 4 and 5 with the colour and the
//! normal-and-depth atlases (`shaders/kinds/impostor_scene.wgsl`). The host writes them
//! (`src/engine/render/core/frame/impostorRows.ts`). A row short of one is not drawn and is counted
//! (`scene::follow_bindings`), so a card never shows as a solid square. Not the draw's own textures (slots 10 and 11,
//! [`Kind::draw_textures`]): an atlas is the material's, bound once in its group, not one draw's.
//!
//! **Its ranges**: a batch flagged `IMPOSTOR`, drawn as [`super::mesh`] draws a range (the card is a mesh: its
//! vertices, its material's row, the batch's crossfade) with this kind's key, so with this kind's chunks. The kind is
//! in the table before the mesh kinds, which would draw the card as the flat square it is, and after the instances'
//! GPU cull, which claims a `GPU_CULLED` range for its own key: **an impostor batch must not be `GPU_CULLED`** (the
//! cull's draw is the mesh template's, from records the GPU writes; one kind fills a pipeline's hooks. The host makes
//! none so, as for a skinned batch, R150).
//!
//! **Its shadows**: none of its own. A model past its last mesh level casts as that last mesh level, which is what
//! Babylon's path casts (`meshes.ts`' `meshLevel`: a card turned to the light would cast a flat shape): the host
//! writes that level's batch in `Drawable.caster_batch` for the impostor's levels, and the mesh kinds cast it. So a
//! caster's batch does not change when the view's level becomes the impostor, and a shadow layer kept across frames
//! stays true through the change (R136, R137: nothing of the casters moved). An `IMPOSTOR` batch that reaches a
//! shadow row all the same is claimed here and casts nothing, rather than cast its card.
//!
//! A kind of draws alone, as the crowds' cards are (`crowd_cards.rs`): no pass, no pass name, no range of pipeline
//! keys and no buffer of its own.

use render_abi::tables::batch_flags;

use super::{key, mesh, CasterPlan, Hook, Hooks, Kind, Range, ViewPlan};

/// `kind/vertex`: the maths, then the card.
const VERTEX: &str = concat!(
    include_str!("../../../../../shaders/kinds/impostor_maths.wgsl"),
    include_str!("../../../../../shaders/kinds/impostor_scene.wgsl"),
);
const VARYINGS: &str = include_str!("../../../../../shaders/kinds/impostor_varyings.wgsl");
const COVERAGE: &str = include_str!("../../../../../shaders/kinds/impostor_coverage.wgsl");
const SURFACE: &str = include_str!("../../../../../shaders/kinds/impostor_surface.wgsl");

/// A model's impostor cards.
#[derive(Clone, Copy, Debug, Default)]
pub struct Impostors;

impl Kind for Impostors {
    const NAME: &'static str = "impostors";
    const KEY: u8 = key::IMPOSTORS;

    fn range_draws(&mut self, range: &Range, plan: &mut ViewPlan<'_>) -> bool {
        if range.flags & batch_flags::IMPOSTOR == 0 {
            return false;
        }
        mesh::view_range(Self::KEY, range, plan);
        true
    }

    /// Claimed, and nothing cast (the module's head: a model's shadows past its last mesh level are that level's).
    fn caster_range_draws(&mut self, range: &Range, _plan: &mut CasterPlan<'_>) -> bool {
        range.flags & batch_flags::IMPOSTOR != 0
    }

    fn hooks(&self) -> Hooks {
        Hooks::NONE
            .with(Hook::Vertex, VERTEX)
            .with(Hook::Varyings, VARYINGS)
            .with(Hook::Coverage, COVERAGE)
            .with(Hook::Surface, SURFACE)
    }
}
