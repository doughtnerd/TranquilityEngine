//! **A terrain's matrix** (layout revision 13, the review's K34: `Terrain.world`): the terrain's own space (x and z
//! metres from its corner, y metres above its lowest height) to origin-relative metres. Its node's whole matrix:
//! place, turn and scale, sheared where a turned terrain hangs under a stretched parent.
//!
//! Everything the core knows of a terrain's shape is in the terrain's own space, where it is a box on the axes: the
//! quadtree's nodes ([`super::select`]), a patch's corner and span, the details' matrices. So nothing is turned but
//! what meets the world:
//!
//! - **A shadow row's planes** are brought into the terrain's space ([`Placing::plane`]): `n · (A p + t) + d` is
//!   `(Aᵀ n) · p + (n · t + d)`, exact for any matrix (no inverse is taken, so a terrain flattened along an axis is
//!   tested as the flat thing it is). The boxes tested are then the nodes' own, as tight as an upright terrain's.
//! - **The caster feed's box** is the world box of the terrain's eight corners ([`Placing::bounds`]).
//! - **A shadow map's level** is by the world distance between two vertices, which the matrix stretches
//!   ([`Placing::stretch`], [`super::select::Shape::spacing`]).
//! - **A vertex** and **a normal** are placed by the chunks, from the record's twelve words ([`Placing::words`]):
//!   the normal by the cofactors (the inverse transpose's direction), as a mesh's.
//!
//! A matrix that mirrors (a negative determinant) turns the grid's triangles round: its draws say so
//! ([`Placing::mirrors`]).

/// See the module's notes. Its three axes (the images of the terrain's x, y and z) and its place, origin-relative
/// metres.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Placing {
    pub axes: [[f32; 3]; 3],
    pub at: [f32; 3],
}

impl Default for Placing {
    /// The terrain's own space at the origin.
    fn default() -> Self {
        Placing { axes: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], at: [0.0; 3] }
    }
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

impl Placing {
    /// The placing a row's `world` gives (column-major; its fourth row is not read: a terrain's matrix is affine).
    /// `None` for a matrix that holds a value that is no number: such a terrain is nowhere.
    pub fn of(world: &[f32; 16]) -> Option<Placing> {
        let column = |c: usize| [world[c * 4], world[c * 4 + 1], world[c * 4 + 2]];
        let placing = Placing { axes: [column(0), column(1), column(2)], at: column(3) };
        let finite = placing.axes.iter().chain([&placing.at]).all(|v| v.iter().all(|x| x.is_finite()));
        finite.then_some(placing)
    }

    /// Whether the matrix mirrors: the grid's triangles wind the other way round in the world.
    pub fn mirrors(&self) -> bool {
        dot(self.axes[0], cross(self.axes[1], self.axes[2])) < 0.0
    }

    /// How long a metre along the terrain's x and along its z is in the world.
    pub fn stretch(&self) -> [f32; 2] {
        [dot(self.axes[0], self.axes[0]).sqrt(), dot(self.axes[2], self.axes[2]).sqrt()]
    }

    /// A point of the terrain's space, in the world.
    pub fn point(&self, p: [f32; 3]) -> [f32; 3] {
        core::array::from_fn(|k| self.axes[0][k] * p[0] + self.axes[1][k] * p[1] + self.axes[2][k] * p[2] + self.at[k])
    }

    /// A plane of the world (inward: a point is inside where `dot(n, p) + d >= 0`) as a plane of the terrain's
    /// space: a point of the terrain is inside the one exactly where its place in the world is inside the other.
    pub fn plane(&self, [nx, ny, nz, d]: [f32; 4]) -> [f32; 4] {
        let n = [nx, ny, nz];
        [dot(self.axes[0], n), dot(self.axes[1], n), dot(self.axes[2], n), dot(self.at, n) + d]
    }

    /// The world box (min x, y, z, max x, y, z) of the box `b` of the terrain's space: of its eight corners.
    pub fn bounds(&self, b: &[f32; 6]) -> [f32; 6] {
        let mut out = [f32::INFINITY, f32::INFINITY, f32::INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY];
        for corner in 0..8usize {
            let p = self.point(core::array::from_fn(|k| b[k + 3 * (corner >> k & 1)]));
            for k in 0..3 {
                out[k] = out[k].min(p[k]);
                out[k + 3] = out[k + 3].max(p[k]);
            }
        }
        out
    }

    /// The twelve words a record holds of it: the three axes, then its place, x, y and z each.
    pub fn words(&self) -> [u32; 12] {
        core::array::from_fn(|i| if i < 9 { self.axes[i / 3][i % 3] } else { self.at[i - 9] }.to_bits())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A quarter turn about y (x to -z, z to x), twice as long along x, a third as tall, at (10, 20, 30).
    fn turned() -> Placing {
        Placing::of(&[0.0, 0.0, -2.0, 0.0, 0.0, 1.0 / 3.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 10.0, 20.0, 30.0, 1.0]).unwrap()
    }

    #[test]
    fn a_point_goes_along_the_axes_from_the_place() {
        let m = turned();
        assert_eq!(m.point([0.0, 0.0, 0.0]), [10.0, 20.0, 30.0]);
        assert_eq!(m.point([4.0, 9.0, 5.0]), [15.0, 23.0, 22.0]);
        assert_eq!(m.stretch(), [2.0, 1.0]);
        assert!(!m.mirrors());
        // an axis turned round mirrors
        let mut mirrored = m;
        mirrored.axes[2] = [-1.0, 0.0, 0.0];
        assert!(mirrored.mirrors());
    }

    #[test]
    fn a_plane_holds_a_point_of_the_terrain_where_the_world_holds_its_place() {
        let m = Placing::of(&[0.6, 0.1, -1.9, 0.0, 0.3, 0.9, 0.2, 0.0, 1.1, -0.2, 0.4, 0.0, -7.0, 3.0, 12.0, 1.0]).unwrap();
        let planes = [[0.3f32, -0.8, 0.52, 4.0], [1.0, 0.0, 0.0, -2.5], [-0.2, 0.1, 0.97, -11.0]];
        let points = [[0.0f32, 0.0, 0.0], [5.0, 2.0, -3.0], [-40.0, 7.5, 12.0], [1.5, -0.25, 90.0]];
        for plane in planes {
            let local = m.plane(plane);
            for p in points {
                let w = m.point(p);
                let world = plane[0] * w[0] + plane[1] * w[1] + plane[2] * w[2] + plane[3];
                let own = local[0] * p[0] + local[1] * p[1] + local[2] * p[2] + local[3];
                assert!((world - own).abs() <= 1e-3 * world.abs().max(1.0), "{plane:?} {p:?}: {world} and {own}");
            }
        }
    }

    #[test]
    fn the_world_box_is_of_the_eight_corners() {
        // 8 by 3 by 6 in the terrain's space: 6 by 1 by 16 in the world, the x axis along -z
        assert_eq!(turned().bounds(&[0.0, 0.0, 0.0, 8.0, 3.0, 6.0]), [10.0, 20.0, 14.0, 16.0, 21.0, 30.0]);
        assert_eq!(Placing::default().bounds(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0]), [1.0, 2.0, 3.0, 4.0, 5.0, 6.0]);
    }

    #[test]
    fn a_matrix_that_is_no_number_places_nothing_and_a_flat_one_does() {
        let mut world = [0.0f32; 16];
        assert!(Placing::of(&world).is_some(), "flattened to a point: still a place");
        world[5] = f32::NAN;
        assert_eq!(Placing::of(&world), None);
        world[5] = f32::INFINITY;
        assert_eq!(Placing::of(&world), None);
    }

    #[test]
    fn the_words_are_the_axes_then_the_place() {
        let words = turned().words().map(f32::from_bits);
        assert_eq!(words, [0.0, 0.0, -2.0, 0.0, 1.0 / 3.0, 0.0, 1.0, 0.0, 0.0, 10.0, 20.0, 30.0]);
    }
}
