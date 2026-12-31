//! What each quality of the tier's `manyLights` runs and which lights the pass holds
//! (`src/engine/render/lights/manyLightRules.ts`).

use render_abi::tables::{light_kind, many_lights, tier_flags};

use crate::kernels::lights::layout::{cookie_packed, MAX_LIGHTS};
use crate::passes::lighting::Local;
use crate::FrameContext;

/// What one quality runs (`MANY_LIGHTS_TIERS`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tier {
    /// Its place in the kernels' tiers.
    pub at: usize,
    /// One pixel of each `stride * stride` picks `samples` lights.
    pub stride: u32,
    pub samples: u32,
    /// The steps of a ray across the screen: the whole ray's, whether or not the distance field goes on from it.
    pub steps: u32,
    /// The lights a tile's list keeps, and those of the pixel's grid cell weighed beside them.
    pub list_lights: u32,
    pub grid_lights: u32,
    /// The samples a froxel of the volume picks; 0: there is no volume.
    pub volume_samples: u32,
    /// The most lights a grid cell keeps, and the pool's places a cell.
    pub cell_lights: u32,
    pub pool_per_cell: u32,
}

pub const TIERS: [Tier; 3] = [
    Tier {
        at: 0,
        stride: 2,
        samples: 2,
        steps: 12,
        list_lights: 8,
        grid_lights: 8,
        volume_samples: 0,
        cell_lights: 32,
        pool_per_cell: 16,
    },
    Tier {
        at: 1,
        stride: 2,
        samples: 4,
        steps: 16,
        list_lights: 16,
        grid_lights: 16,
        volume_samples: 1,
        cell_lights: 64,
        pool_per_cell: 24,
    },
    Tier {
        at: 2,
        stride: 2,
        samples: 4,
        steps: 24,
        list_lights: 16,
        grid_lights: 32,
        volume_samples: 2,
        cell_lights: 128,
        pool_per_cell: 48,
    },
];

/// The frame's, `None` on a tier without: the host asks with the flag and names the quality beside it.
pub fn tier(frame: &FrameContext) -> Option<&'static Tier> {
    if frame.settings.tier_flags & tier_flags::MANY_LIGHTS == 0 {
        return None;
    }
    let at = usize::from(frame.settings.many_lights.checked_sub(many_lights::LOW)?);
    TIERS.get(at)
}

/// Whether the pass's table holds `light` (`manyLightRules.ts`' `holdsLight` and `manyLightsFeed.ts`' `feedsLight`). The one
/// rule of it: the table is made by it, and the light's record says it to the loop, which leaves the light out where
/// the pass lit the pixel. The host sends a baked light whose lightmaps are loaded with no intensity. Not in it, so the
/// loop's everywhere: a light of some layers alone (the pass knows no pixel's layers), a spot with a photometric profile,
/// and one whose cookie is of a size the table has no words for.
pub fn holds(light: &Local) -> bool {
    matches!(light.kind, light_kind::POINT | light_kind::SPOT | light_kind::AREA)
        && light.layers == u32::MAX
        && !light.profiled
        && light.row <= MAX_LIGHTS
        && light.cookie.is_none_or(|place| packed(place).is_some())
}

/// A cookie's place in a word of the table (`layout::cookie_packed`); `None` for one that does not fit: a side that is no
/// power of two from 4 to 512, or a corner past the word's reach.
pub fn packed([x, y, width, height]: [u16; 4]) -> Option<u32> {
    let side = |side: u16| {
        let log2 = side.is_power_of_two().then(|| side.trailing_zeros())?.checked_sub(cookie_packed::MIN_LOG2)?;
        (log2 <= cookie_packed::SIDE_MASK).then_some(log2)
    };
    let (x, y) = (u32::from(x), u32::from(y));
    let whole = x <= cookie_packed::X_MASK && y <= cookie_packed::X_MASK;
    let sides = side(width)? << cookie_packed::WIDTH_SHIFT | side(height)? << cookie_packed::HEIGHT_SHIFT;
    whole.then_some(x | y << cookie_packed::Y_SHIFT | sides)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `COOKIE_PACKED`: x in 13 bits, y in 13, then log2 of each side less 2 in 3 bits.
    #[test]
    fn a_cookie_is_packed_where_the_word_holds_it() {
        assert_eq!(packed([0, 0, 4, 4]), Some(0));
        assert_eq!(packed([5, 9, 512, 8]), Some(5 | 9 << 13 | 7 << 26 | 1 << 29));
        for place in [[0, 0, 2, 4], [0, 0, 4, 1024], [0, 0, 96, 64], [8192, 0, 4, 4], [0, 8192, 4, 4], [0, 0, 0, 4]] {
            assert_eq!(packed(place), None, "{place:?}");
        }
    }
}
