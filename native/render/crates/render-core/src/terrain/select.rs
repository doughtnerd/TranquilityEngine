//! **Which patches a shadow map draws** (task D17a; ruling R136): chosen for the map, by the map's texel, never by
//! the camera's selection. A kept shadow layer is then a function of its box and its casters alone (ruling R113):
//! the same map of the same terrain draws the same patches whatever the camera looks at, so a layer drawn once and
//! kept is the layer that would be drawn again.
//!
//! - **One level a map** ([`level_for`]): the coarsest quadtree level whose vertices are no further apart than a
//!   shadow texel is wide (a finer mesh adds nothing a texel shows), the finest where none is. Patches of one
//!   level meet without a crack, so they draw unstitched and without skirts.
//! - **Every patch of that level the map's planes do not put wholly outside** ([`walk`]), by the patch's box over
//!   the terrain's whole height range: the core has no height range a node (the quadtree is the plugin's), so the
//!   box is the conservative one, and a patch outside it could not have cast into the map.
//! - **A cap** ([`choose`]): a map that would take more than `most` patches of its level takes the next coarser
//!   level, until they fit. Still a function of the map and the terrain alone.
//!
//! The walk is the quadtree's own shape (a node's four children halve it), top down, so a map that sees a corner of
//! a large terrain visits a few nodes a level. Nothing here allocates.
//!
//! **Everything here is in the terrain's own space** (x and z metres from its corner, y metres above its lowest
//! height), where a node is a box on the axes whatever the terrain's matrix: the caller brings the map's planes into
//! that space ([`super::placing::Placing::plane`]). The one thing of the world a shape holds is how far its matrix
//! stretches a metre along x and along z ([`Shape::stretch`]), because a texel is a width of the world.

use super::layout::TERRAIN_CELLS;

/// A terrain's shape, from its row: its size along x and z and its height range (metres of its own space), its
/// heightmap's samples a side (2ⁿ + 1, 33 at least), and how long a metre of its own x and z is in the world (its
/// matrix's: 1 and 1 for a terrain that is not scaled).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Shape {
    pub size: [f32; 2],
    pub height: f32,
    pub samples: u32,
    pub stretch: [f32; 2],
}

impl Shape {
    /// The quadtree's finest level: its patches are 32 heightmap cells a side. `None` for a heightmap that is not
    /// 2ⁿ + 1 samples a side with at least a patch's 33, or a size that is not a positive number.
    pub fn depth(&self) -> Option<u32> {
        let cells = self.samples.checked_sub(1)?;
        let sized = self.size.iter().all(|side| side.is_finite() && *side > 0.0);
        let patches = cells / TERRAIN_CELLS as u32;
        if !sized || !self.height.is_finite() || cells % TERRAIN_CELLS as u32 != 0 || !patches.is_power_of_two() {
            return None;
        }
        Some(patches.trailing_zeros())
    }

    /// Metres of the world between two vertices of a patch of `level`, along the axis whose cells are wider there:
    /// the terrain's own spacing, as its matrix stretches it. (Along a row of vertices the height changes too, by
    /// the matrix's y axis: a map's level is by the grid's spacing on the ground, as an unscaled terrain's is.)
    pub fn spacing(&self, level: u32) -> f32 {
        let wide = (self.size[0] * self.stretch[0]).max(self.size[1] * self.stretch[1]);
        wide / (TERRAIN_CELLS as f32 * (1u32 << level) as f32)
    }

    /// The terrain's box in its own space: min x, y, z, max x, y, z.
    pub fn bounds(&self) -> [f32; 6] {
        [0.0, 0.0, 0.0, self.size[0], self.height.max(0.0), self.size[1]]
    }
}

/// A patch of the walk: its level and its place among its level's patches.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Node {
    pub level: u32,
    pub ix: u32,
    pub iz: u32,
}

impl Node {
    /// The node's corner in the terrain's own space (x, z metres from the terrain's corner) and its span along x
    /// and z.
    pub fn place(&self, shape: &Shape) -> ([f32; 2], [f32; 2]) {
        let side = (1u32 << self.level) as f32;
        let span = [shape.size[0] / side, shape.size[1] / side];
        ([self.ix as f32 * span[0], self.iz as f32 * span[1]], span)
    }

    fn bounds(&self, shape: &Shape) -> [f32; 6] {
        let (at, span) = self.place(shape);
        [at[0], 0.0, at[1], at[0] + span[0], shape.height.max(0.0), at[1] + span[1]]
    }
}

/// The level a map whose texel is `texel` metres wide draws `shape` at (the module's first rule): the coarsest
/// level whose vertex spacing is no more than the texel, the finest when even that is wider. A texel that is not a
/// positive number (a map with no size) takes the finest.
pub fn level_for(shape: &Shape, texel: f32) -> u32 {
    let Some(depth) = shape.depth() else {
        return 0;
    };
    if !(texel > 0.0) {
        return depth;
    }
    (0..=depth).find(|&level| shape.spacing(level) <= texel).unwrap_or(depth)
}

/// Whether `b` (min xyz, max xyz) is wholly behind one of `planes` (inward: a point is inside where
/// `dot(n, p) + d >= 0`), box and planes in one space.
pub fn outside(b: &[f32; 6], planes: &[[f32; 4]]) -> bool {
    planes.iter().any(|&[nx, ny, nz, d]| {
        // the box's corner furthest along the plane's normal
        let x = if nx >= 0.0 { b[3] } else { b[0] };
        let y = if ny >= 0.0 { b[4] } else { b[1] };
        let z = if nz >= 0.0 { b[5] } else { b[2] };
        nx * x + ny * y + nz * z + d < 0.0
    })
}

/// The nodes the walk holds at most: three siblings a level below the root's, and the node in hand.
const STACK: usize = 3 * 24 + 4;

/// Hands `take` every patch of `level` of `shape` that `planes` (in the terrain's own space) do not put wholly
/// outside, in the quadtree's order (so the same map gives the same list). Returns how many. A shape with no
/// quadtree gives none.
pub fn walk(shape: &Shape, level: u32, planes: &[[f32; 4]], take: &mut dyn FnMut(Node)) -> u32 {
    let Some(depth) = shape.depth() else {
        return 0;
    };
    let level = level.min(depth);
    let mut stack = [Node::default(); STACK];
    let mut held = 1;
    let mut count = 0;
    while held != 0 {
        held -= 1;
        let node = stack[held];
        if outside(&node.bounds(shape), planes) {
            continue;
        }
        if node.level == level {
            take(node);
            count += 1;
            continue;
        }
        for child in (0..4u32).rev() {
            stack[held] = Node {
                level: node.level + 1,
                ix: node.ix * 2 + (child & 1),
                iz: node.iz * 2 + (child >> 1),
            };
            held += 1;
        }
    }
    count
}

/// The level a map of texel `texel` and `planes` draws `shape` at when it may take `most` patches of it: the
/// texel's level ([`level_for`]), then coarser while the map would take more (the module's cap). `None` for a
/// shape with no quadtree.
pub fn choose(shape: &Shape, texel: f32, planes: &[[f32; 4]], most: u32) -> Option<u32> {
    shape.depth()?;
    let mut level = level_for(shape, texel);
    while level != 0 && walk(shape, level, planes, &mut |_| {}) > most {
        level -= 1;
    }
    Some(level)
}

#[cfg(test)]
mod tests {
    use alloc::vec::Vec;

    use super::*;

    /// A 1,024 m terrain of 1,025 samples a side: levels 0 to 5, a metre a cell.
    fn terrain() -> Shape {
        Shape { size: [1024.0, 1024.0], height: 100.0, samples: 1025, stretch: [1.0, 1.0] }
    }

    /// The planes of the box `min`..`max`, inward.
    fn box_planes(min: [f32; 3], max: [f32; 3]) -> [[f32; 4]; 6] {
        [
            [1.0, 0.0, 0.0, -min[0]],
            [-1.0, 0.0, 0.0, max[0]],
            [0.0, 1.0, 0.0, -min[1]],
            [0.0, -1.0, 0.0, max[1]],
            [0.0, 0.0, 1.0, -min[2]],
            [0.0, 0.0, -1.0, max[2]],
        ]
    }

    fn patches(shape: &Shape, level: u32, planes: &[[f32; 4]]) -> Vec<Node> {
        let mut out = Vec::new();
        walk(shape, level, planes, &mut |node| out.push(node));
        out
    }

    #[test]
    fn the_depth_is_of_a_power_of_two_of_patches_and_nothing_else() {
        assert_eq!(terrain().depth(), Some(5));
        assert_eq!(Shape { samples: 33, ..terrain() }.depth(), Some(0));
        for samples in [0, 1, 32, 34, 97, 1024] {
            assert_eq!(Shape { samples, ..terrain() }.depth(), None, "{samples}");
        }
        assert_eq!(Shape { size: [0.0, 8.0], ..terrain() }.depth(), None);
        assert_eq!(Shape { size: [f32::NAN, 8.0], ..terrain() }.depth(), None);
    }

    #[test]
    fn the_level_is_the_coarsest_whose_vertices_are_within_a_texel() {
        let shape = terrain();
        // spacings: 32, 16, 8, 4, 2, 1 metres
        assert_eq!(level_for(&shape, 40.0), 0);
        assert_eq!(level_for(&shape, 32.0), 0);
        assert_eq!(level_for(&shape, 31.0), 1);
        assert_eq!(level_for(&shape, 2.5), 4);
        assert_eq!(level_for(&shape, 1.0), 5);
        // finer than the heightmap: the finest there is
        assert_eq!(level_for(&shape, 0.03), 5);
        assert_eq!(level_for(&shape, 0.0), 5);
        assert_eq!(level_for(&shape, f32::NAN), 5);
    }

    #[test]
    fn a_stretched_terrain_takes_a_finer_level_of_the_same_texel() {
        // three times as long along x in the world: its vertices are 96, 48, 24, 12, 6, 3 metres apart there
        let wide = Shape { stretch: [3.0, 1.0], ..terrain() };
        assert_eq!(wide.spacing(0), 96.0);
        assert_eq!(level_for(&wide, 32.0), 2);
        assert_eq!(level_for(&terrain(), 32.0), 0);
        assert_eq!(level_for(&wide, 3.0), 5);
        // shrunk to a quarter along both: a coarser level is enough
        let small = Shape { stretch: [0.25, 0.25], ..terrain() };
        assert_eq!(level_for(&small, 2.5), 2);
        assert_eq!(level_for(&terrain(), 2.5), 4);
        // the wider-celled axis in the world, not in the terrain's space
        let other = Shape { size: [1024.0, 512.0], stretch: [1.0, 4.0], ..terrain() };
        assert_eq!(other.spacing(0), 64.0);
    }

    #[test]
    fn a_map_takes_the_patches_its_box_meets_and_no_other() {
        let shape = terrain();
        // a 40 m box about the terrain's middle, where four finest patches (32 m) meet
        let planes = box_planes([492.0, -10.0, 492.0], [532.0, 200.0, 532.0]);
        let got = patches(&shape, 5, &planes);
        assert_eq!(got.len(), 4);
        for node in &got {
            assert!((15..=16).contains(&node.ix) && (15..=16).contains(&node.iz), "{node:?}");
        }
        // above the terrain's height range: nothing
        assert!(patches(&shape, 5, &box_planes([492.0, 150.0, 492.0], [532.0, 200.0, 532.0])).is_empty());
        // the whole terrain at level 2: its 16 patches, each once
        let all = patches(&shape, 2, &[]);
        assert_eq!(all.len(), 16);
        let mut seen = all.iter().map(|node| node.iz * 4 + node.ix).collect::<Vec<_>>();
        seen.sort_unstable();
        seen.dedup();
        assert_eq!(seen.len(), 16);
    }

    #[test]
    fn the_same_map_gives_the_same_patches_in_the_same_order() {
        let shape = terrain();
        let planes = box_planes([442.0, -10.0, 515.0], [553.0, 200.0, 602.0]);
        assert_eq!(patches(&shape, 5, &planes), patches(&shape, 5, &planes));
        assert!(!patches(&shape, 5, &planes).is_empty());
    }

    #[test]
    fn a_map_past_its_cap_takes_the_next_coarser_level() {
        let shape = terrain();
        let planes = box_planes([412.0, -10.0, 412.0], [612.0, 200.0, 612.0]);
        // 412 to 612 m at 32 m a patch: it reaches eight of the finest a side
        let finest = patches(&shape, 5, &planes).len() as u32;
        assert_eq!(finest, 64);
        assert_eq!(choose(&shape, 0.05, &planes, 64), Some(5));
        assert_eq!(choose(&shape, 0.05, &planes, 63), Some(4));
        assert_eq!(choose(&shape, 0.05, &planes, 1), Some(0));
        assert_eq!(choose(&Shape { samples: 100, ..shape }, 0.05, &planes, 64), None);
    }

    #[test]
    fn a_node_is_placed_in_the_terrains_own_space() {
        let shape = Shape { size: [1024.0, 512.0], ..terrain() };
        let (at, span) = Node { level: 2, ix: 3, iz: 1 }.place(&shape);
        assert_eq!((at, span), ([768.0, 128.0], [256.0, 128.0]));
    }
}
