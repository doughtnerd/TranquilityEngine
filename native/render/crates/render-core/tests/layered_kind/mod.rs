//! A kind of the tests' whose draws bind a 2D array in the first of their own textures (CM3's seam S0i;
//! `render_core::passes::kinds::arrays`), and a twin that states none. Shared by `array_textures.rs` (what its draws
//! bind) and `array_textures_allocations.rs` (a steady frame of it allocates nothing).

#![allow(dead_code)]

use crate::kinds_host::{variant_of, Made, CUBE_INDICES};
use render_abi::tables::caster_key;
use render_core::passes::kinds::{
    CasterPlan, DrawRecord, DrawTextures, Hook, Hooks, Instances, Kind, Range, ViewPlan,
};

/// The layered kind's fragment side: its cards are the layers of an array in the draw's slot 10.
const CARDS_SURFACE: &str = "// The layered kind's cards: a layer of the array in the draw's slot 10.
@group(1) @binding(22) var layered_cards: texture_2d_array<f32>;
@group(1) @binding(23) var layered_cards_sampler: sampler;
fn kind_surface(in: VertexOut, front: bool, surface: ptr<function, Surface>) {
    (*surface).base_colour *= textureSampleLevel(layered_cards, layered_cards_sampler, vec2f(0.5), 1, 0.0).rgb;
}
";
/// And its casters': the same array, read where the vertex is moved.
const CARDS_CASTER: &str = "// The layered kind's casters: a layer of the array in the draw's slot 10.
@group(1) @binding(22) var layered_cards: texture_2d_array<f32>;
@group(1) @binding(23) var layered_cards_sampler: sampler;
fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position *= 1.0 + 0.25 * textureSampleLevel(layered_cards, layered_cards_sampler, vec2f(0.5), 1, 0.0).r;
    return kind;
}
";
/// What tells the layered kind's modules from every other.
pub const CARDS: &str = "layered_cards";

/// The kind: it claims the scene's special batch (two still cubes) and draws it, in the views and in the shadow
/// maps, with the textures of its own it is told, the first of them an array.
#[derive(Default)]
pub struct Layered {
    pub made: Made,
    pub textures: [u32; 2],
    /// Whether each of its draws is followed by one of [`Twin`]'s: the same record under the other kind's key.
    pub twin: bool,
}

impl Layered {
    fn keys(&self) -> impl Iterator<Item = u8> {
        [Self::KEY, Twin::KEY].into_iter().take(1 + usize::from(self.twin))
    }
}

impl Kind for Layered {
    const NAME: &'static str = "layered";
    const KEY: u8 = 53;

    fn range_draws(&mut self, range: &Range, plan: &mut ViewPlan<'_>) -> bool {
        if range.batch != self.made.batch {
            return false;
        }
        let (first, count, _) = plan.pack_range(range.first, range.count, 0);
        for key in self.keys().take(if count == 0 { 0 } else { 2 }) {
            let (row, handle, layout) = self.made.first;
            plan.push(
                DrawRecord::mesh(key, row, handle)
                    .with_vertices(layout, 0, true)
                    .with_indices(0, CUBE_INDICES)
                    .with_instances(Instances::Packed { first, count })
                    .with_surface(self.made.material, variant_of(layout), 0)
                    .with_textures(self.textures),
            );
        }
        true
    }

    fn caster_range_draws(&mut self, range: &Range, plan: &mut CasterPlan<'_>) -> bool {
        if range.batch != self.made.batch {
            return false;
        }
        for key in self.keys() {
            let (row, handle, layout) = self.made.first;
            plan.push(
                DrawRecord::mesh(key, row, handle)
                    .with_vertices(layout, 0, true)
                    .with_indices(0, CUBE_INDICES)
                    .with_instances(Instances::Packed {
                        first: range.first,
                        count: range.count,
                    })
                    .with_surface(0, (caster_key::NORMAL | caster_key::UV) as u16, 0)
                    .with_textures(self.textures),
            );
        }
        true
    }

    fn hooks(&self) -> Hooks {
        Hooks::NONE
            .with(Hook::Surface, CARDS_SURFACE)
            .with(Hook::CasterVertex, CARDS_CASTER)
    }

    fn draw_textures(&self) -> DrawTextures {
        DrawTextures::PLAIN.with_array(0)
    }
}

/// The twin's fragment side: the plain texture in the draw's slot 10.
const PLAIN_SURFACE: &str = "@group(1) @binding(22) var plain_card: texture_2d<f32>;
@group(1) @binding(23) var plain_card_sampler: sampler;
fn kind_surface(in: VertexOut, front: bool, surface: ptr<function, Surface>) {
    (*surface).base_colour *= textureSampleLevel(plain_card, plain_card_sampler, vec2f(0.5), 0.0).rgb;
}
";

/// A kind that states nothing of its draws' textures: a record under its key (the layered kind pushes them) is a plain
/// mesh's, with plain textures of its own, the first of which its chunk reads.
#[derive(Default)]
pub struct Twin;

impl Kind for Twin {
    const NAME: &'static str = "twin";
    const KEY: u8 = 54;

    fn hooks(&self) -> Hooks {
        Hooks::NONE.with(Hook::Surface, PLAIN_SURFACE)
    }
}
