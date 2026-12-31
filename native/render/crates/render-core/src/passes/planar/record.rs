//! What the resolve's shader is told of a view and of a mirror (`PlanarView` and `Receiver` of
//! `shaders/planar/mirror.wgsl`), and where on a view a mirror can be. Pure functions.

use super::super::kinds::screen_pass::Lens;

/// The words of a view's block, and of a receiver.
pub const VIEW_WORDS: usize = 48;
pub const RECEIVER_WORDS: usize = 20;

/// A mirror as its row of the probe table has it, in metres from the render origin.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Mirror {
    pub centre: [f32; 3],
    /// Its turn, a unit quaternion: the rectangle lies along its x and y, the normal is its z.
    pub rotation: [f32; 4],
    /// Half the width and the height.
    pub half: [f32; 2],
    /// How far off the plane a surface may lie and still read it.
    pub depth: f32,
    pub intensity: f32,
    pub max_roughness: f32,
    /// Whether a rough surface reads a blurred level.
    pub rough: bool,
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// The columns of the turn `q`.
fn axes([x, y, z, w]: [f32; 4]) -> [[f32; 3]; 3] {
    [
        [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + z * w), 2.0 * (x * z - y * w)],
        [2.0 * (x * y - z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + x * w)],
        [2.0 * (x * z + y * w), 2.0 * (y * z - x * w), 1.0 - 2.0 * (x * x + y * y)],
    ]
}

/// `a * b`, column-major.
pub fn times(a: &[f32; 16], b: &[f32; 16]) -> [f32; 16] {
    core::array::from_fn(|at| {
        let (column, row) = (at / 4, at % 4);
        (0..4).map(|k| a[k * 4 + row] * b[column * 4 + k]).sum()
    })
}

/// `clip`, a frame's world to a clip space, of the frame after it, the render origin having moved by `shift` between them.
pub fn moved(clip: &[f32; 16], shift: [f32; 4]) -> [f32; 16] {
    let [x, y, z, _] = shift;
    times(clip, &[1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, x, y, z, 1.0])
}

impl Mirror {
    /// Its words, for a reader of picture `picture`.
    pub fn words(&self, picture: u32) -> [u32; RECEIVER_WORDS] {
        let [along, up, normal] = axes(self.rotation);
        let row = |axis: [f32; 3]| [axis[0], axis[1], axis[2], -dot(axis, self.centre)];
        let size = [self.half[0], self.half[1], self.depth, self.intensity];
        let look = [self.max_roughness, picture as f32, f32::from(u8::from(self.rough)), 0.0];
        let vectors = [row(normal), row(along), row(up), size, look];
        core::array::from_fn(|at| vectors[at / 4][at % 4].to_bits())
    }

    /// The pixels of `rect` of a view that sees by `clip` which a surface that reads the mirror can cover; `None` for none.
    pub fn covers(&self, clip: &[f32; 16], rect: [u32; 4]) -> Option<[u32; 4]> {
        let axes = axes(self.rotation);
        let half = [self.half[0], self.half[1], self.depth];
        let (mut least, mut most) = ([f32::INFINITY; 2], [f32::NEG_INFINITY; 2]);
        for corner in 0..8 {
            let side = |axis: usize| if corner >> axis & 1 == 0 { -half[axis] } else { half[axis] };
            let p: [f32; 3] =
                core::array::from_fn(|k| self.centre[k] + (0..3).map(|axis| side(axis) * axes[axis][k]).sum::<f32>());
            let at = |row: usize| clip[row] * p[0] + clip[4 + row] * p[1] + clip[8 + row] * p[2] + clip[12 + row];
            let w = at(3);
            if w <= 1.0e-3 {
                // (a corner beside or behind the eye: the box may cover any of it)
                return Some(rect);
            }
            for (axis, place) in [0.5 + 0.5 * at(0) / w, 0.5 - 0.5 * at(1) / w].into_iter().enumerate() {
                least[axis] = least[axis].min(place);
                most[axis] = most[axis].max(place);
            }
        }
        // a pixel more each way: the depth a pixel's place is made of is not exact
        let ends: [[u32; 2]; 2] = core::array::from_fn(|axis| {
            let side = rect[2 + axis] as f32;
            let end = |place: f32| place.clamp(0.0, side) as u32;
            [end((least[axis] * side).floor() - 1.0), end((most[axis] * side).ceil() + 1.0)]
        });
        joined(None, [rect[0] + ends[0][0], rect[1] + ends[1][0], ends[0][1] - ends[0][0], ends[1][1] - ends[1][0]])
    }
}

/// The least rectangle over `a` and `b`; one of no pixel is none.
pub fn joined(a: Option<[u32; 4]>, b: [u32; 4]) -> Option<[u32; 4]> {
    if b[2] == 0 || b[3] == 0 {
        return a;
    }
    let Some(a) = a else {
        return Some(b);
    };
    let low = [a[0].min(b[0]), a[1].min(b[1])];
    let high = [(a[0] + a[2]).max(b[0] + b[2]), (a[1] + a[3]).max(b[1] + b[3])];
    Some([low[0], low[1], high[0] - low[0], high[1] - low[1]])
}

/// The view that reads a picture.
pub struct Reader<'a> {
    pub lens: &'a Lens,
    pub rect: [u32; 4],
    /// The share of itself the stored view depth may be off by: its format's.
    pub depth_error: f32,
}

/// What of a picture its reader is told.
#[derive(Clone, Copy, Debug)]
pub struct Shown {
    /// The world to its clip space.
    pub into: [f32; 16],
    pub picture: u32,
    /// Its pixels a metre spans, a metre from the eye.
    pub scale: f32,
    pub levels: u32,
}

/// The pixels of a picture `height` high a metre spans, a metre from the eye that sees by `projection`.
pub fn scale(height: u32, projection: &[f32; 16]) -> f32 {
    0.5 * height as f32 * projection[5].abs()
}

/// The levels a picture has: down to the one whose shorter side is 4 pixels (`render/planarReflection.ts`'
/// `planarMipCount`).
pub fn levels([width, height]: [u32; 2]) -> u32 {
    width.min(height).max(1).ilog2().saturating_sub(1).max(1)
}

impl Reader<'_> {
    /// The words of a draw of `shown` for the receivers from `first` on, `count` of them.
    pub fn words(&self, shown: &Shown, first: u32, count: u32) -> [u32; VIEW_WORDS] {
        let p = &self.lens.projection;
        let flat = self.lens.is_orthographic();
        let (width, height) = (self.rect[2] as f32, self.rect[3] as f32);
        // the clip space's x is `p0 x + p8 z` over z in a perspective view, `p0 x + p12` in an orthographic one
        let middle = if flat { [p[12], p[13]] } else { [p[8], p[9]] };
        let place = [
            2.0 / (width * p[0]),
            -2.0 / (height * p[5]),
            (-1.0 - middle[0]) / p[0],
            (1.0 - middle[1]) / p[5],
        ];
        let chain = [shown.scale, (shown.levels - 1) as f32, self.depth_error, self.lens.far];
        let mut out = [0u32; VIEW_WORDS];
        out[..4].copy_from_slice(&self.rect);
        out[8..12].copy_from_slice(&[u32::from(flat), shown.picture, first, count]);
        let mut floats = |at: usize, values: &[f32]| {
            for (word, value) in out[at..].iter_mut().zip(values) {
                *word = value.to_bits();
            }
        };
        floats(4, &place);
        floats(12, &self.lens.world());
        floats(28, &shown.into);
        floats(44, &chain);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A camera at the origin that looks along +Z, 90 degrees each way.
    const AHEAD: [f32; 16] =
        [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, -0.1, 0.0];
    const RECT: [u32; 4] = [10, 20, 100, 50];
    const FACING: Mirror = Mirror {
        centre: [0.0, 0.0, 10.0],
        // the normal, +Z turned about Y by half a turn, towards the camera
        rotation: [0.0, 1.0, 0.0, 0.0],
        half: [5.0, 2.0],
        depth: 0.0,
        intensity: 1.0,
        max_roughness: 0.5,
        rough: true,
    };

    #[test]
    fn a_receiver_has_its_plane_and_its_rectangles_axes() {
        let words = FACING.words(3).map(f32::from_bits);
        assert_eq!(words[..4], [0.0, 0.0, -1.0, 10.0]);
        assert_eq!(words[4..8], [-1.0, 0.0, 0.0, 0.0]);
        assert_eq!(words[8..12], [0.0, 1.0, 0.0, 0.0]);
        assert_eq!(words[12..20], [5.0, 2.0, 0.0, 1.0, 0.5, 3.0, 1.0, 0.0]);
    }

    #[test]
    fn a_mirror_covers_the_pixels_its_corners_span_and_a_view_it_is_beside_whole() {
        // x from -0.5 to 0.5 of the clip space, y from -0.24 to 0.24: 25 to 75 and 19 to 31, and a pixel more
        let mirror = Mirror { half: [5.0, 2.4], ..FACING };
        assert_eq!(mirror.covers(&AHEAD, RECT), Some([34, 38, 52, 14]));
        let beside = Mirror { centre: [200.0, 0.0, 10.0], ..FACING };
        assert_eq!(beside.covers(&AHEAD, RECT), None);
        let through = Mirror { centre: [0.0, -1.0, 0.0], rotation: [-0.707_106_77, 0.0, 0.0, 0.707_106_77], ..FACING };
        assert_eq!(through.covers(&AHEAD, RECT), Some(RECT));
        assert_eq!(joined(joined(None, [4, 5, 0, 9]), [4, 5, 2, 3]), Some([4, 5, 2, 3]));
        assert_eq!(joined(Some([4, 5, 2, 3]), [1, 7, 4, 4]), Some([1, 5, 5, 6]));
    }

    #[test]
    fn a_picture_follows_the_render_origin() {
        // what stood at 3 in the frame before stands at 1 once the origin moved 2
        let clip = moved(&AHEAD, [2.0, 0.0, 0.0, 0.0]);
        let x = |m: &[f32; 16], at: f32| m[0] * at + m[12];
        assert_eq!(x(&clip, 1.0), x(&AHEAD, 3.0));
        assert_eq!([[640, 360], [8, 8], [4, 100], [1, 1]].map(levels), [7, 2, 1, 1]);
    }
}
